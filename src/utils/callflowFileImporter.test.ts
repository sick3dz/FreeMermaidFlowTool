import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP,
  autoResolveConnectedScriptsFromFolder,
  buildFolderMetadataIndex,
  findEntryMainFileInFolderPool,
  findSafeAliasMatchInFolderIndex,
  formatConnectedImportNotLoadedSummary,
  formatFolderAmbiguityDetail,
  formatFolderImportModeLabel,
  formatFolderReferenceKindLabel,
  importCallflowFile,
  indexScriptFolderFiles,
  loadAllScriptsFromFolder,
} from './callflowFileImporter';
import {
  analyzeWorkspaceLogicHealth,
  buildScriptWorkspace,
  canonicalScriptMatchKey,
  promoteEntryModuleToMain,
} from './scriptCallflowParser';
import { runCallflowAudit } from './auditCallflows';

function makeVirtualFile(name: string, content: string, folder = 'AvayaExport'): File {
  return {
    name,
    webkitRelativePath: `${folder}/${name}`,
    arrayBuffer: async () => new TextEncoder().encode(content).buffer,
  } as unknown as File;
}

describe('callflowFileImporter — Main-connected folder resolution (skipping legacy Altlasten)', () => {
  it('locates Main/Master entry files cleanly via findEntryMainFileInFolderPool', () => {
    const poolWithMain = indexScriptFolderFiles([
      makeVirtualFile('Altlast_2019.s', 'SECTION Init\nDISCONNECT\n'),
      makeVirtualFile('Main.s', 'SECTION Init\nEXECUTE Sub_Active\n'),
      makeVirtualFile('Sub_Active.s', 'SECTION Init\nQUEUE TO SKILLSET Sales_DE\n'),
    ]);
    expect(findEntryMainFileInFolderPool(poolWithMain)?.filename).toBe('Main.s');

    const poolWithoutMain = indexScriptFolderFiles([
      makeVirtualFile('Vertrieb_A.s', 'SECTION Init\nDISCONNECT\n'),
      makeVirtualFile('Service_B.s', 'SECTION Init\nDISCONNECT\n'),
    ]);
    expect(findEntryMainFileInFolderPool(poolWithoutMain)).toBeNull();
  });

  it('loads only the active Main chain and skips unreferenced legacy scripts so dead Altlast refs produce 0 offen', async () => {
    const mainFile = makeVirtualFile(
      'Main.s',
      `
SECTION Init
  WHERE DNIS EQUALS
    VALUE 491001: EXECUTE Ebene1_Aktiv
  END WHERE
`
    );
    const ebene1File = makeVirtualFile(
      'Ebene1_Aktiv.s',
      `
SECTION Start
  GIVE RAN 1001
  EXECUTE Ebene2_Team
`
    );
    const ebene2File = makeVirtualFile(
      'Ebene2_Team.s',
      `
SECTION Start
  QUEUE TO SKILLSET Sales_DE
  DISCONNECT
`
    );

    // 20 unreferenced legacy scripts containing references to non-existent targets
    const legacyFiles: File[] = [];
    for (let i = 1; i <= 20; i++) {
      legacyFiles.push(
        makeVirtualFile(
          `Altlast_Legacy_${i}.s`,
          `
SECTION Legacy
  EXECUTE Check_Response
  EXECUTE blacklist_vip
  EXECUTE servicenummern
  EXECUTE besetzt
  EXECUTE Totes_AltSkript_${i}
`
        )
      );
    }

    const pool = indexScriptFolderFiles([mainFile, ebene1File, ebene2File, ...legacyFiles]);
    const entry = findEntryMainFileInFolderPool(pool);
    expect(entry?.filename).toBe('Main.s');

    const startRes = await importCallflowFile(entry!.file, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const progressUpdates: Array<{ loaded: number; total: number }> = [];
    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      onProgress: (loaded, total) => progressUpdates.push({ loaded, total }),
    });

    expect(summary.mode).toBe('connected');
    expect(progressUpdates.length).toBeGreaterThan(0);
    expect(summary.skippedLegacyFilesCount).toBe(20);
    expect(summary.unusedFolderFiles).toHaveLength(20);

    const ws = buildScriptWorkspace(summary.modules, {
      masterScriptNumber: 'Main',
      treatUnresolvedAsEndpoint: false,
    });

    // Only Main + Ebene1_Aktiv + Ebene2_Team loaded — zero legacy scripts, zero missing targets!
    expect(ws.modules).toHaveLength(3);
    expect(ws.missingTargets).toHaveLength(0);
    expect(ws.openIssueCount).toBe(0);
    const missingChecklist = (ws.masterChecklist || []).filter((c) => c.status === 'missing');
    expect(missingChecklist).toHaveLength(0);
  });

  it('classifies internal Avaya blocks without .s files in the active Main chain as 0 offen after complete folder scan while keeping real .s files 1:1 present', async () => {
    const mainFile = makeVirtualFile(
      'Main.s',
      `
SECTION Init
  EXECUTE Check_Response
  EXECUTE blacklist_vip
  EXECUTE Ebene1_Aktiv
`
    );
    const ebene1File = makeVirtualFile(
      'Ebene1_Aktiv.s',
      `
SECTION Start
  EXECUTE servicenummern
  EXECUTE besetzt
  EXECUTE Ebene2_Team
`
    );
    const ebene2File = makeVirtualFile(
      'Ebene2_Team.s',
      `
SECTION Start
  QUEUE TO SKILLSET Sales_DE
  DISCONNECT
`
    );

    const pool = indexScriptFolderFiles([mainFile, ebene1File, ebene2File]);
    const startRes = await importCallflowFile(mainFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      treatUnresolvedAsEndpoint: true,
    });

    const ws = buildScriptWorkspace(summary.modules, {
      masterScriptNumber: 'Main',
      treatUnresolvedAsEndpoint: true,
    });

    // Real .s files MUST stay loaded 1:1 with status 'present'
    expect(ws.modules).toHaveLength(3);
    for (const presentRef of ['ebene1_aktiv', 'ebene2_team']) {
      const item = (ws.masterChecklist || []).find(
        (c) => canonicalScriptMatchKey(c.refKey) === presentRef
      );
      expect(item?.status).toBe('present');
    }

    // Internal Avaya blocks without .s files MUST produce 0 missing / 0 offen across checklist, health & graph audit
    expect(ws.missingTargets).toHaveLength(0);
    expect(ws.openIssueCount).toBe(0);
    expect((ws.masterChecklist || []).filter((c) => c.status === 'missing')).toHaveLength(0);
    expect(
      analyzeWorkspaceLogicHealth(ws).filter((f) => f.category === 'missing-script')
    ).toHaveLength(0);
    expect(runCallflowAudit(ws).brokenLinks).toHaveLength(0);

    // Toggling back to strict mode cleanly surfaces the 4 targets without .s files
    const strictWs = buildScriptWorkspace(ws.modules, {
      ...ws,
      externalEndpoints: [],
      treatUnresolvedAsEndpoint: false,
    });
    expect(strictWs.missingTargets.map(canonicalScriptMatchKey).sort()).toEqual([
      'besetzt',
      'blacklist_vip',
      'check_response',
      'servicenummern',
    ]);
  });
});

describe('callflowFileImporter — Root-set & all-folder reachability classification model', () => {
  it('1. preserves single-root connected import for simple static graphs and backward-compatible summary fields', async () => {
    const rootFile = makeVirtualFile(
      'generic_root_flow.s',
      `
SECTION Init
  EXECUTE generic_service_flow
`,
      'GenericExport'
    );
    const serviceFile = makeVirtualFile(
      'generic_service_flow.s',
      `
SECTION Start
  QUEUE TO SKILLSET SERVICE_QUEUE
  DISCONNECT
`,
      'GenericExport'
    );
    const orphanFile = makeVirtualFile(
      'generic_orphan_flow.s',
      `
SECTION Idle
  DISCONNECT
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([rootFile, serviceFile, orphanFile]);
    const startRes = await importCallflowFile(rootFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
    });

    expect(summary.mode).toBe('connected');
    expect(summary.modules).toHaveLength(2);
    expect(summary.unusedFolderFiles.map((f) => f.filename)).toEqual(['generic_orphan_flow.s']);
    expect(summary.skippedLegacyFilesCount).toBe(1);
    expect(summary.classificationCounts?.loadedFromActiveRootSet).toBe(2);
    expect(summary.classificationCounts?.unreferencedOrOrphanCandidate).toBe(1);
    expect(summary.classificationCounts?.loadedCount).toBe(2);
    expect(summary.classificationCounts?.indexedOnlyCount).toBe(1);

    const rootEntry = summary.classificationReport?.byCanonicalKey['generic_root_flow'];
    const orphanEntry = summary.classificationReport?.byCanonicalKey['generic_orphan_flow'];
    expect(rootEntry?.isLoaded).toBe(true);
    expect(rootEntry?.analysisDepth).toBe('parsed');
    expect(rootEntry?.status).toBe('loaded_from_active_root_set');
    expect(orphanEntry?.isLoaded).toBe(false);
    expect(orphanEntry?.analysisDepth).toBe('indexed');
    expect(orphanEntry?.status).toBe('unreferenced_or_orphan_candidate');
    expect(orphanEntry?.notLoadedReason).toBeTruthy();
  });

  it('2. improves multi-root classification so secondary roots and their callees are not lumped into orphan/unused', async () => {
    const primaryRoot = makeVirtualFile(
      'generic_root_flow.s',
      `
SECTION Init
  EXECUTE generic_service_flow
`,
      'GenericExport'
    );
    const primaryService = makeVirtualFile(
      'generic_service_flow.s',
      `
SECTION Start
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );
    const secondaryEntry = makeVirtualFile(
      'generic_secondary_root.s',
      `
SECTION Start
  EXECUTE generic_after_hours_flow
`,
      'GenericExport'
    );
    const secondaryCallee = makeVirtualFile(
      'generic_after_hours_flow.s',
      `
SECTION Closed
  GIVE RAN 1002
  DISCONNECT
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([
      primaryRoot,
      primaryService,
      secondaryEntry,
      secondaryCallee,
    ]);
    const startRes = await importCallflowFile(primaryRoot, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
      entryScriptKeys: ['generic_secondary_root'],
    });

    const secondaryRootCls = summary.classificationReport?.byCanonicalKey['generic_secondary_root'];
    const secondaryCalleeCls =
      summary.classificationReport?.byCanonicalKey['generic_after_hours_flow'];

    expect(secondaryRootCls?.status).toBe('likely_external_entry');
    expect(secondaryRootCls?.confidence).toBe('high');
    expect(secondaryRootCls?.isLoaded).toBe(false);
    expect(secondaryRootCls?.analysisDepth).toBe('indexed');

    expect(secondaryCalleeCls?.status).toBe('referenced_but_not_reachable_from_active_root_set');
    expect(secondaryCalleeCls?.confidence).toBe('high');
    expect(secondaryCalleeCls?.referencedBy).toContain('generic_secondary_root.s');
    expect(summary.classificationCounts?.unreferencedOrOrphanCandidate).toBe(0);
    expect(
      summary.activeRootSet?.some(
        (r) => r.canonicalKey === 'generic_secondary_root' && r.source === 'configured_entry'
      )
    ).toBe(true);
  });

  it('3. classifies external-entry candidates (CDN/DNIS/inbound metadata) as likely_external_entry rather than orphan', async () => {
    const rootFile = makeVirtualFile(
      'generic_root_flow.s',
      `
SECTION Init
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );
    const externalEntry = makeVirtualFile(
      'generic_entry_flow.s',
      `
/*
 * Script Name: generic_entry_flow
 * DNIS: 4100
 * Entry Point: Direct inbound hotline
 */
SECTION Inbound
  WHERE DNIS EQUALS
    VALUE 4100: EXECUTE generic_holiday_check
  END WHERE
`,
      'GenericExport'
    );
    const holidayCheck = makeVirtualFile(
      'generic_holiday_check.s',
      `
SECTION Holiday
  IF regional_holiday_list THEN
    DISCONNECT
  END IF
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([rootFile, externalEntry, holidayCheck]);
    const startRes = await importCallflowFile(rootFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
    });

    const entryCls = summary.classificationReport?.byCanonicalKey['generic_entry_flow'];
    const holidayCls = summary.classificationReport?.byCanonicalKey['generic_holiday_check'];

    expect(entryCls?.status).toBe('likely_external_entry');
    expect(entryCls?.confidence).toBe('high');
    expect(entryCls?.cdnAliases).toContain('4100');
    expect(entryCls?.entryPointHints.length).toBeGreaterThan(0);

    expect(holidayCls?.status).toBe('referenced_but_not_reachable_from_active_root_set');
    expect(holidayCls?.referencedBy).toContain('generic_entry_flow.s');
    expect(summary.classificationCounts?.likelyExternalEntry).toBe(1);
    expect(summary.classificationCounts?.referencedButNotReachable).toBe(1);
    expect(summary.classificationCounts?.unreferencedOrOrphanCandidate).toBe(0);
  });

  it('4. classifies dynamic variable-based targets as dynamically_or_indirectly_referenced instead of unused', async () => {
    const rootFile = makeVirtualFile(
      'generic_root_flow.s',
      `
VAR
  STRING target_var
  STRING gv_prefix_dest
END VAR
SECTION Init
  IF is_after_hours THEN
    ASSIGN "generic_after_hours_flow" TO target_var
  ELSE
    ASSIGN lv_runtime_dest TO target_var
  END IF
  EXECUTE target_var
  ASSIGN "generic_team_" + lv_code TO gv_prefix_dest
  ROUTE CALL gv_prefix_dest
`,
      'GenericExport'
    );
    const afterHoursFile = makeVirtualFile(
      'generic_after_hours_flow.s',
      `
SECTION Closed
  DISCONNECT
`,
      'GenericExport'
    );
    const teamAFile = makeVirtualFile(
      'generic_team_alpha.s',
      `
SECTION TeamA
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );
    const unrelatedOrphan = makeVirtualFile(
      'unrelated_archive_flow.s',
      `
SECTION End
  DISCONNECT
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([rootFile, afterHoursFile, teamAFile, unrelatedOrphan]);
    const startRes = await importCallflowFile(rootFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
    });

    const afterHoursCls =
      summary.classificationReport?.byCanonicalKey['generic_after_hours_flow'];
    const teamACls = summary.classificationReport?.byCanonicalKey['generic_team_alpha'];
    const orphanCls = summary.classificationReport?.byCanonicalKey['unrelated_archive_flow'];

    expect(afterHoursCls?.status).toBe('dynamically_or_indirectly_referenced');
    expect(afterHoursCls?.referenceKinds).toContain('dynamic_variable');
    expect(afterHoursCls?.referencedBy).toContain('generic_root_flow.s');

    expect(teamACls?.status).toBe('dynamically_or_indirectly_referenced');
    expect(teamACls?.referenceKinds).toContain('dynamic_variable');

    expect(orphanCls?.status).toBe('unreferenced_or_orphan_candidate');
  });

  it('5. retains 4-digit numeric dispatch and route/CDN references for classification', async () => {
    const rootFile = makeVirtualFile(
      'generic_root_flow.s',
      `
SECTION Dispatch
  WHERE fax_dispatch_code EQUALS
    VALUE 4100: GIVE RAN 1004
    VALUE 4200: ROUTE CALL 4200
  END WHERE
`,
      'GenericExport'
    );
    const numericBasenameTarget = makeVirtualFile(
      '4100.s',
      `
SECTION Handle4100
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );
    const cdnAliasTarget = makeVirtualFile(
      'generic_route_target.s',
      `
/*
 * CDN: 4200
 */
SECTION Handle4200
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([rootFile, numericBasenameTarget, cdnAliasTarget]);
    const index = await buildFolderMetadataIndex(pool);
    const rootRecord = index.byCanonicalKey.get('generic_root_flow');
    expect(rootRecord?.outgoingHints.some((h) => h.canonicalKey === '4100' && h.isNumericDispatch)).toBe(
      true
    );
    expect(rootRecord?.outgoingHints.some((h) => h.canonicalKey === '4200' && h.isNumericDispatch)).toBe(
      true
    );

    const startRes = await importCallflowFile(rootFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);
    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
      metadataIndex: index,
    });

    const cls4100 = summary.classificationReport?.byCanonicalKey['4100'];
    const cls4200 = summary.classificationReport?.byCanonicalKey['generic_route_target'];
    expect(cls4100?.status).toBe('dynamically_or_indirectly_referenced');
    expect(cls4100?.referenceKinds).toContain('config_or_external');
    expect(cls4200?.status).not.toBe('unreferenced_or_orphan_candidate');
    expect([
      'loaded_from_active_root_set',
      'likely_external_entry',
      'dynamically_or_indirectly_referenced',
    ]).toContain(cls4200?.status);
  });

  it('6. does not silently suppress stopword-named script files when a matching folder file exists', async () => {
    const rootFile = makeVirtualFile(
      'generic_root_flow.s',
      `
SECTION Init
  EXECUTE Pause
  DISCONNECT
`,
      'GenericExport'
    );
    const stopwordNamedFile = makeVirtualFile(
      'Pause.s',
      `
SECTION Hold
  GIVE RAN 1005
  DISCONNECT
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([rootFile, stopwordNamedFile]);
    const startRes = await importCallflowFile(rootFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
    });

    const pauseCls = summary.classificationReport?.byCanonicalKey['pause'];
    expect(pauseCls?.status).toBe('loaded_from_active_root_set');
    expect(pauseCls?.isLoaded).toBe(true);
    expect(summary.classificationCounts?.unreferencedOrOrphanCandidate).toBe(0);
  });

  it('7. matches unambiguous metadata aliases safely while flagging ambiguous alias collisions with low confidence and never auto-loading them unsafely', async () => {
    const rootFile = makeVirtualFile(
      'generic_root_flow.s',
      `
SECTION Init
  EXECUTE generic_service_alias
  EXECUTE ambiguous_shared_alias
`,
      'GenericExport'
    );
    const uniqueAliasFile = makeVirtualFile(
      'flow_4200.s',
      `
/*
 * Script Name: generic_service_alias
 */
SECTION Service
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );
    const collidingA = makeVirtualFile(
      'variant_alpha.s',
      `
/*
 * Script Name: ambiguous_shared_alias
 */
SECTION Alpha
  DISCONNECT
`,
      'GenericExport'
    );
    const collidingB = makeVirtualFile(
      'variant_beta.s',
      `
/*
 * Script Name: ambiguous_shared_alias
 */
SECTION Beta
  DISCONNECT
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([rootFile, uniqueAliasFile, collidingA, collidingB]);
    const index = await buildFolderMetadataIndex(pool);

    const safeUnique = findSafeAliasMatchInFolderIndex(pool, index, 'generic_service_alias');
    expect(safeUnique.entry?.filename).toBe('flow_4200.s');
    expect(safeUnique.matchedVia).toBe('metadata_alias');
    expect(safeUnique.isAmbiguous).toBe(false);

    const safeAmbiguous = findSafeAliasMatchInFolderIndex(pool, index, 'ambiguous_shared_alias');
    expect(safeAmbiguous.entry).toBeNull();
    expect(safeAmbiguous.isAmbiguous).toBe(true);
    expect(safeAmbiguous.candidateFilenames.sort()).toEqual(['variant_alpha.s', 'variant_beta.s']);

    const startRes = await importCallflowFile(rootFile, { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);
    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['generic_root_flow'],
      metadataIndex: index,
    });

    // Unambiguous alias file is safely loaded
    const uniqueCls = summary.classificationReport?.byCanonicalKey['flow_4200'];
    expect(uniqueCls?.isLoaded).toBe(true);
    expect(uniqueCls?.status).toBe('loaded_from_active_root_set');

    // Ambiguous colliding files are NOT auto-loaded and are classified as low-confidence ambiguous
    const alphaCls = summary.classificationReport?.byCanonicalKey['variant_alpha'];
    const betaCls = summary.classificationReport?.byCanonicalKey['variant_beta'];
    expect(alphaCls?.isLoaded).toBe(false);
    expect(betaCls?.isLoaded).toBe(false);
    expect(alphaCls?.isAmbiguous).toBe(true);
    expect(betaCls?.isAmbiguous).toBe(true);
    expect(alphaCls?.confidence).toBe('low');
    expect(betaCls?.confidence).toBe('low');
    expect(alphaCls?.status).toBe('referenced_but_not_reachable_from_active_root_set');
    expect(betaCls?.status).toBe('referenced_but_not_reachable_from_active_root_set');
  });

  it('8. verifies active UI components no longer contain misleading master-only or 1:1 wording and wire full-folder analysis', () => {
    const rootDir = path.resolve(__dirname, '../..');
    const inspectorSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/CallflowInspector.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    const modalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/NewCallflowModal.tsx'),
      'utf8'
    );

    // Misleading copy must be gone
    expect(inspectorSrc).not.toContain('nicht vom Master aufgerufen');
    expect(inspectorSrc).not.toContain('1:1 per Dateiname');
    expect(inspectorSrc).not.toContain('alle .s komplett laden');
    expect(appSrc).not.toContain('Altlasten übersprungen');
    expect(modalSrc).not.toContain('nicht aufgerufene Altlast-Dateien');

    // Precise reachability & mode wording must be present
    expect(inspectorSrc).toContain('Verbundener Skriptgraph');
    expect(inspectorSrc).toContain('Alle Skripte analysieren und klassifizieren');
    expect(inspectorSrc).toContain('Vom aktiven Root-Set geladen');
    expect(inspectorSrc).toContain('Wahrscheinlicher externer Einstieg');
    expect(inspectorSrc).toContain('Dynamisch oder indirekt referenziert');
    expect(inspectorSrc).toContain('Ohne erkennbare Referenz');

    // Dormant full-folder path is now actively wired in App.tsx
    expect(appSrc).toContain('loadAllScriptsFromFolder');
    expect(appSrc).toContain('handleAnalyzeAllFolderScripts');
  });

  it('9. supports explicit full-folder analysis via loadAllScriptsFromFolder while preserving root-set classification separation', async () => {
    const rootFile = makeVirtualFile(
      'Main.s',
      `
SECTION Init
  EXECUTE generic_service_flow
`,
      'GenericExport'
    );
    const serviceFile = makeVirtualFile(
      'generic_service_flow.s',
      `
SECTION Start
  QUEUE TO SKILLSET SERVICE_QUEUE
`,
      'GenericExport'
    );
    const externalEntry = makeVirtualFile(
      'generic_entry_flow.s',
      `
/*
 * DNIS: 4300
 */
SECTION Inbound
  WHERE DNIS EQUALS
    VALUE 4300: EXECUTE generic_after_hours_flow
  END WHERE
`,
      'GenericExport'
    );
    const externalCallee = makeVirtualFile(
      'generic_after_hours_flow.s',
      `
SECTION Closed
  DISCONNECT
`,
      'GenericExport'
    );
    const orphanFile = makeVirtualFile(
      'generic_unreferenced_flow.s',
      `
SECTION End
  DISCONNECT
`,
      'GenericExport'
    );

    const pool = indexScriptFolderFiles([
      rootFile,
      serviceFile,
      externalEntry,
      externalCallee,
      orphanFile,
    ]);

    const summary = await loadAllScriptsFromFolder([], pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['main'],
    });

    expect(summary.mode).toBe('all');
    expect(summary.modules).toHaveLength(5);
    expect(summary.classificationCounts?.loadedCount).toBe(5);
    expect(summary.classificationCounts?.indexedOnlyCount).toBe(0);
    expect(summary.classificationCounts?.loadedFromActiveRootSet).toBe(2);
    expect(summary.classificationCounts?.likelyExternalEntry).toBe(1);
    expect(summary.classificationCounts?.referencedButNotReachable).toBe(1);
    expect(summary.classificationCounts?.unreferencedOrOrphanCandidate).toBe(1);

    // Every file in mode === 'all' is parsed (isLoaded: true), yet classification still distinguishes reachability
    for (const entry of summary.classificationEntries || []) {
      expect(entry.isLoaded).toBe(true);
      expect(entry.analysisDepth).toBe('parsed');
    }
  });

  it('10. guarantees classification counts partition total folder files cleanly across all 5 statuses', async () => {
    const files = [
      makeVirtualFile(
        'Main.s',
        `
VAR
  STRING target_var
END VAR
SECTION Init
  EXECUTE generic_service_flow
  IF dynamic_flag THEN
    ASSIGN "generic_dynamic_target" TO target_var
  ELSE
    ASSIGN lv_runtime_dest TO target_var
  END IF
  EXECUTE target_var
`,
        'GenericExport'
      ),
      makeVirtualFile('generic_service_flow.s', 'SECTION S\nQUEUE TO SKILLSET SERVICE_QUEUE\n', 'GenericExport'),
      makeVirtualFile('generic_dynamic_target.s', 'SECTION D\nDISCONNECT\n', 'GenericExport'),
      makeVirtualFile(
        'generic_entry_flow.s',
        '/* DNIS: 4400 */\nSECTION E\nEXECUTE generic_sub_unreachable\n',
        'GenericExport'
      ),
      makeVirtualFile('generic_sub_unreachable.s', 'SECTION U\nDISCONNECT\n', 'GenericExport'),
      makeVirtualFile('generic_orphan_candidate.s', 'SECTION O\nDISCONNECT\n', 'GenericExport'),
    ];

    const pool = indexScriptFolderFiles(files);
    const startRes = await importCallflowFile(files[0], { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['main'],
    });

    const counts = summary.classificationCounts!;
    expect(counts.totalFiles).toBe(6);
    expect(counts.loadedFromActiveRootSet).toBe(2);
    expect(counts.likelyExternalEntry).toBe(1);
    expect(counts.referencedButNotReachable).toBe(1);
    expect(counts.dynamicallyOrIndirectlyReferenced).toBe(1);
    expect(counts.unreferencedOrOrphanCandidate).toBe(1);
    expect(
      counts.loadedFromActiveRootSet +
        counts.referencedButNotReachable +
        counts.likelyExternalEntry +
        counts.dynamicallyOrIndirectlyReferenced +
        counts.unreferencedOrOrphanCandidate
    ).toBe(counts.totalFiles);
    expect(counts.loadedCount + counts.indexedOnlyCount).toBe(counts.totalFiles);
    expect(formatConnectedImportNotLoadedSummary(counts.indexedOnlyCount)).toBe(
      '4 Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
  });

  it('11. formats dynamic connected-import not-loaded summaries with exact required wording and tooltip clarity', () => {
    expect(formatConnectedImportNotLoadedSummary(85)).toBe(
      '85 Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
    expect(formatConnectedImportNotLoadedSummary(12)).toBe(
      '12 Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
    expect(formatConnectedImportNotLoadedSummary(1)).toBe(
      '1 Datei ist im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt ist — sie wurde separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
    expect(formatConnectedImportNotLoadedSummary(85, { moduleVariant: true })).toBe(
      '85 Dateien wurden im aktuellen connected Import nicht als Module geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
    expect(formatConnectedImportNotLoadedSummary(1, { moduleVariant: true })).toBe(
      '1 Datei wurde im aktuellen connected Import nicht als Modul geladen. Das bedeutet nicht automatisch, dass sie unbenutzt ist — sie wurde separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );

    expect(CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP).toContain('Nicht geladen bedeutet nicht automatisch unbenutzt');
    expect(CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP).toContain('separat nach Referenztyp und Erreichbarkeit klassifiziert');
    expect(CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP).toContain('Alle Skripte analysieren und klassifizieren');
  });

  it('12. wires the updated connected-import summary wording and tooltips across all active UI and export surfaces without hardcoding counts', () => {
    const rootDir = path.resolve(__dirname, '../..');
    const inspectorSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/CallflowInspector.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    const newModalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/NewCallflowModal.tsx'),
      'utf8'
    );
    const invModalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/InventoryModal.tsx'),
      'utf8'
    );
    const exporterSrc = fs.readFileSync(
      path.join(rootDir, 'src/utils/inventoryExporter.ts'),
      'utf8'
    );
    const engineSrc = fs.readFileSync(
      path.join(rootDir, 'src/utils/callflowEngine.ts'),
      'utf8'
    );

    // Connected-import summary tile must no longer show bare misleading "Nicht geladen" label
    expect(inspectorSrc).not.toContain(": 'Nicht geladen'");
    expect(inspectorSrc).not.toContain('85 Dateien sind im aktuellen connected Import');

    // All primary connected-import React surfaces use the dynamic formatter & tooltip
    expect(inspectorSrc).toContain('formatConnectedImportNotLoadedSummary');
    expect(inspectorSrc).toContain('CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP');
    expect(appSrc).toContain('formatConnectedImportNotLoadedSummary');
    expect(newModalSrc).toContain('formatConnectedImportNotLoadedSummary');
    expect(newModalSrc).toContain('CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP');
    expect(invModalSrc).toContain('formatConnectedImportNotLoadedSummary');
    expect(invModalSrc).toContain('CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP');

    // Excel export & offline Callflow.html also include the exact wording pattern dynamically
    expect(exporterSrc).toContain('formatConnectedImportNotLoadedSummary');
    expect(exporterSrc).toContain(
      'Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
    expect(engineSrc).toContain(
      'Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.'
    );
  });

  it('13. produces specific confidenceReason, ambiguousAliases, and formatted evidence helpers for representative classified files', async () => {
    const files = [
      makeVirtualFile(
        'Main.s',
        `
SECTION Init
  ASSIGN "generic_prefix_" + lv_suffix TO lv_prefix_target
  EXECUTE lv_prefix_target
  READVAR lv_runtime_dispatch
  EXECUTE lv_runtime_dispatch
  EXECUTE 5500
  ROUTE CALL 4100
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_external_entry_high.s',
        `
/* CDN: 4200 */
SECTION Start
  WHERE DNIS EQUALS 4200
  EXECUTE generic_nested_sub
  ASSIGN "generic_exact_dynamic" TO lv_known_target
  EXECUTE lv_known_target
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_session_starter.s',
        `
SECTION Start
  OPEN VOICE SESSION
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_nested_sub.s',
        `
SECTION Sub
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_exact_dynamic.s',
        `
SECTION Dyn
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_prefix_handler.s',
        `
SECTION Pref
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_numeric_route.s',
        `
/* CDN: 4100 */
SECTION Route
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_variant_alpha.s',
        `
/* CDN: 5500 */
SECTION A
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_variant_beta.s',
        `
/* CDN: 5500 */
SECTION B
  DISCONNECT
`,
        'GenericSuite'
      ),
      makeVirtualFile(
        'generic_unreferenced_sample.s',
        `
SECTION Idle
  DISCONNECT
`,
        'GenericSuite'
      ),
    ];

    const pool = indexScriptFolderFiles(files);
    const startRes = await importCallflowFile(files[0], { isMasterHint: true });
    const seedModules = promoteEntryModuleToMain(startRes.modules, startRes.modules[0].scriptNumber);

    const summary = await autoResolveConnectedScriptsFromFolder(seedModules, pool, {
      masterScriptNumber: 'Main',
      selectedStartKeys: ['main'],
    });

    const byKey = summary.classificationReport!.byCanonicalKey;

    // 1. Loaded root-set file -> high confidence with explicit traversal reason
    expect(byKey['main']?.confidence).toBe('high');
    expect(byKey['main']?.confidenceReason).toContain('Root-Set-Traversierung');

    // 2. High-confidence external entry (CDN + DNIS signals)
    expect(byKey['generic_external_entry_high']?.status).toBe('likely_external_entry');
    expect(byKey['generic_external_entry_high']?.confidence).toBe('high');
    expect(byKey['generic_external_entry_high']?.confidenceReason).toContain('CDN/DNIS');

    // 3. Medium-confidence external entry (single inbound session hint without CDN/DNIS)
    expect(byKey['generic_session_starter']?.status).toBe('likely_external_entry');
    expect(byKey['generic_session_starter']?.confidence).toBe('medium');
    expect(byKey['generic_session_starter']?.confidenceReason).toContain('ohne CDN/DNIS');

    // 4. Static reference outside active root set -> high confidence citing caller
    expect(byKey['generic_nested_sub']?.status).toBe(
      'referenced_but_not_reachable_from_active_root_set'
    );
    expect(byKey['generic_nested_sub']?.confidence).toBe('high');
    expect(byKey['generic_nested_sub']?.confidenceReason).toContain('Exakter statischer Basisnamen-Treffer');
    expect(byKey['generic_nested_sub']?.confidenceReason).toContain('generic_external_entry_high.s');

    // 5. Ambiguous alias collision -> low confidence + ambiguousAliases + competing candidates
    const alpha = byKey['generic_variant_alpha'];
    expect(alpha?.status).toBe('referenced_but_not_reachable_from_active_root_set');
    expect(alpha?.confidence).toBe('low');
    expect(alpha?.isAmbiguous).toBe(true);
    expect(alpha?.ambiguousAliases).toContain('5500');
    expect(alpha?.ambiguousCandidates).toContain('generic_variant_beta.s');
    expect(alpha?.confidenceReason).toContain('Alias-Kollision');
    expect(formatFolderAmbiguityDetail(alpha!)).toContain('Alias-Kollision (5500)');
    expect(formatFolderAmbiguityDetail(alpha!)).toContain('generic_variant_beta.s');

    // 6. Dynamic variable with exact literal -> high confidence naming variable & caller
    expect(byKey['generic_exact_dynamic']?.status).toBe('dynamically_or_indirectly_referenced');
    expect(byKey['generic_exact_dynamic']?.confidence).toBe('high');
    expect(byKey['generic_exact_dynamic']?.confidenceReason).toContain('lv_known_target');

    // 7. Dynamic prefix variable -> medium confidence naming variable & caller
    expect(byKey['generic_prefix_handler']?.status).toBe('dynamically_or_indirectly_referenced');
    expect(byKey['generic_prefix_handler']?.confidence).toBe('medium');
    expect(byKey['generic_prefix_handler']?.confidenceReason).toContain('lv_prefix_target');

    // 8. Numeric CDN/route dispatch -> explicit confidence reason
    expect(byKey['generic_numeric_route']?.confidenceReason).toBeTruthy();

    // 9. Unreferenced file under unresolved dynamic dispatch -> low confidence explaining dynamic uncertainty
    expect(byKey['generic_unreferenced_sample']?.status).toBe('unreferenced_or_orphan_candidate');
    expect(byKey['generic_unreferenced_sample']?.confidence).toBe('low');
    expect(byKey['generic_unreferenced_sample']?.confidenceReason).toContain(
      'Unaufgelöster dynamischer Aufruf'
    );

    // 8. Reference kind & mode label formatters
    expect(formatFolderReferenceKindLabel('static_direct')).toBe('Direkter Aufruf');
    expect(formatFolderReferenceKindLabel('dynamic_variable')).toBe('Dynamische Variable');
    expect(formatFolderImportModeLabel('connected')).toBe('Modus: Verbundener Import');
    expect(formatFolderImportModeLabel('all')).toBe('Modus: Vollanalyse');
  });

  it('14. verifies renamed KPI tile, full-folder filter-state reset/controls, per-file evidence, ambiguity details, and persistent mode indicators in UI', () => {
    const rootDir = path.resolve(__dirname, '../..');
    const inspectorSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/CallflowInspector.tsx'),
      'utf8'
    );
    const newModalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/NewCallflowModal.tsx'),
      'utf8'
    );
    const invModalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/InventoryModal.tsx'),
      'utf8'
    );
    const exporterSrc = fs.readFileSync(
      path.join(rootDir, 'src/utils/inventoryExporter.ts'),
      'utf8'
    );
    const engineSrc = fs.readFileSync(
      path.join(rootDir, 'src/utils/callflowEngine.ts'),
      'utf8'
    );

    // B. Connected KPI tile uses explicit non-ambiguous label instead of bare 'Klassifiziert'
    expect(inspectorSrc).toContain("'Nicht geladen, aber klassifiziert'");
    expect(inspectorSrc).toContain("'Vollständig klassifiziert'");
    expect(inspectorSrc).not.toContain(": 'Klassifiziert'");

    // C. Full-folder mode resets filter on mode change AND renders visible filter controls + reset button
    expect(inspectorSrc).toContain("setClassificationFilter('all')");
    expect(inspectorSrc).toContain('[lastFolderResolveSummary?.mode, lastFolderResolveSummary?.folderName]');
    expect(inspectorSrc).toContain('Filter zurücksetzen');

    // A & D. Per-file evidence & ambiguity details in main inspector and secondary views
    expect(inspectorSrc).toContain('confidenceReason');
    expect(inspectorSrc).toContain('Konfidenz-Begründung:');
    expect(inspectorSrc).toContain('Referenzarten:');
    expect(inspectorSrc).toContain('Referenziert von:');
    expect(inspectorSrc).toContain('Einstiegshinweise:');
    expect(inspectorSrc).toContain('formatFolderAmbiguityDetail');
    expect(inspectorSrc).toContain('formatFolderReferenceKindLabel');
    expect(invModalSrc).toContain('confidenceReason');
    expect(invModalSrc).toContain('formatFolderAmbiguityDetail');
    expect(invModalSrc).toContain('formatFolderReferenceKindLabel');
    expect(exporterSrc).toContain('Konfidenz-Begründung');
    expect(engineSrc).toContain('confidenceReason');
    expect(engineSrc).toContain('Alias-Kollision');

    // F. Persistent mode indicators & corrected NewCallflowModal onboarding copy
    expect(inspectorSrc).toContain('formatFolderImportModeLabel');
    expect(newModalSrc).toContain('formatFolderImportModeLabel');
    expect(newModalSrc).not.toContain('Master-Gesamtkarte</strong> aller Skripte');
    expect(invModalSrc).toContain('formatFolderImportModeLabel');
    expect(exporterSrc).toContain('formatFolderImportModeLabel');
    expect(engineSrc).toContain('Modus: Vollanalyse');
    expect(engineSrc).toContain('Modus: Verbundener Import');
  });
});

