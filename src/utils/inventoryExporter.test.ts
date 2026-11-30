import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  buildScriptWorkspace,
  parseCallflowTextWithFallback,
} from './scriptCallflowParser';
import { ScriptModule } from '../types/mermaidStudio';
import { FolderAutoResolveSummary } from './callflowFileImporter';
import {
  INVENTORY_SCHEMA_VERSION,
  buildWorkspaceInventory,
  exportInventoryCsv,
  exportInventoryJson,
  exportInventoryXlsxUint8Array,
  filterWorkspaceInventoryBundle,
  getEmbeddedInventoryAndGenesysZipRuntimeJs,
} from './inventoryExporter';
import { getEmbeddedOpeningHoursExportRuntimeJs } from './openingHoursExporter';
import { generateInteractiveCallflowHtmlParts, parseCallflowGraph } from './callflowEngine';

function makeModule(scriptNumber: string, rawText: string, fileName?: string): ScriptModule {
  const parsed = parseCallflowTextWithFallback(`=== ${scriptNumber} ===\n${rawText}`);
  const base = parsed[0] || {
    scriptNumber,
    scriptName: scriptNumber,
    isMaster: false,
    rawText,
    rules: [],
    outgoingNumbers: [],
  };
  return {
    ...base,
    scriptNumber,
    scriptName: base.scriptName || scriptNumber,
    isMaster: scriptNumber === 'Main',
    sourceFilename: fileName || `${scriptNumber}.s`,
    rawText,
  };
}

describe('inventoryExporter — Complete Workspace Asset Inventory & 14-Sheet Export (v1.8.0)', () => {
  const mainMod = makeModule(
    'Main',
    `
CDN 4711
DNIS 0800123456
VAR lv_unused_flag STRING
VAR lv_menu_digit STRING
VAR lv_dyn_target STRING
GLOBAL gv_customer_tier STRING
SECTION Entry_Checks
  ASSIGN "sk_live_secret_token_998877665544" TO gv_api_token
  ASSIGN "VIP" TO gv_customer_tier
  ASSIGN "unused_val" TO lv_unused_flag
  ASSIGN "Sub_Dynamic_Route" TO lv_dyn_target
  IF TIME OF DAY 08:00..18:00 AND gv_customer_tier = "VIP" THEN
    GIVE RAN "welcome_vip.wav"
    COLLECT DIGITS 1 INTO lv_menu_digit
    WHERE lv_menu_digit EQUALS
      VALUE 1 : EXECUTE Sub_Service_Flow
      VALUE 2 : EXECUTE lv_dyn_target
    END WHERE
    WAIT 15
  ELSE
    GIVE RAN Closed_Prompt
    DISCONNECT
  END IF
SECTION External_Lookup
  DB_QUERY "SELECT * FROM CUST_HIST"
  HIST_CALL CustHistoryLookup
  SEND REQUEST "https://api.flixcheck.com/user/v7/checks"
  GET RESPONSE INTO lv_hdx_resp
  QUEUE TO SKILLSET Service_VIP_Skill WITH PRIORITY 10
  QUEUE TO AGENT Agent_007
  TRANSFER TO +49301234567
  /* EXECUTE Legacy_Disabled_Flow */
`
  );

  const subMod = makeModule(
    'Sub_Service_Flow',
    `
SECTION Sub_Routing
  GIVE MUSIC 42
  IF date = Sys_Holiday_List THEN
    GIVE RAN holiday_notice.wav
    TRANSFER TO 0000
  END IF
  EXECUTE Missing_Subflow_Ref
  QUEUE TO SKILLSET Overflow_General
  RETURN
`
  );

  const orphanMod = makeModule(
    'Orphan_Legacy',
    `
SECTION Legacy_Only
  GIVE RAN legacy_only.wav
  DISCONNECT
`
  );

  const sampleFolderSummary: FolderAutoResolveSummary = {
    mode: 'connected',
    folderName: 'sample-scripts',
    modules: [mainMod, subMod, orphanMod],
    loadedScriptNumbers: ['Main', 'Sub_Service_Flow', 'Orphan_Legacy'],
    loadedFilenames: ['Main.s', 'Sub_Service_Flow.s', 'Orphan_Legacy.s'],
    matchedEntries: [],
    unmatchedTargetRefs: ['Missing_Subflow_Ref'],
    unusedFolderFiles: [],
    totalPoolFiles: 4,
    skippedLegacyFilesCount: 1,
    classificationReport: {
      activeRootSet: [
        {
          canonicalKey: 'main',
          label: 'Main',
          source: 'master_candidate',
          isActiveTraversalRoot: true,
        },
      ],
      counts: {
        totalFiles: 2,
        loadedFromActiveRootSet: 1,
        referencedButNotReachable: 0,
        likelyExternalEntry: 1,
        dynamicallyOrIndirectlyReferenced: 0,
        unreferencedOrOrphanCandidate: 0,
        loadedCount: 1,
        indexedOnlyCount: 1,
        ambiguousCount: 0,
      },
      byCanonicalKey: {},
      entries: [
        {
          filename: 'Main.s',
          baseName: 'Main',
          relativePath: 'Main.s',
          canonicalKey: 'main',
          status: 'loaded_from_active_root_set',
          confidence: 'high',
          confidenceReason: 'Direkt über die aktive Root-Set-Traversierung geladen und vollständig geparst.',
          isLoaded: true,
          analysisDepth: 'parsed',
          aliases: ['main'],
          cdnAliases: ['4711'],
          entryPointHints: ['CDN 4711', 'DNIS 0800123456'],
          referencedBy: [],
          referenceKinds: ['external_entry_hint'],
          isAmbiguous: false,
          ambiguousCandidates: [],
          classificationSource: 'active_root_set',
        },
        {
          filename: 'Standalone_Entry.s',
          baseName: 'Standalone_Entry',
          relativePath: 'entry/Standalone_Entry.s',
          canonicalKey: 'standalone_entry',
          status: 'likely_external_entry',
          confidence: 'medium',
          confidenceReason: 'Einzelner externer Einstiegshinweis erkannt (CDN 9900).',
          isLoaded: false,
          analysisDepth: 'indexed',
          aliases: ['standalone_entry'],
          cdnAliases: ['9900'],
          entryPointHints: ['CDN 9900'],
          referencedBy: [],
          referenceKinds: ['external_entry_hint'],
          isAmbiguous: false,
          ambiguousCandidates: [],
          classificationSource: 'metadata_header_scan',
          notLoadedReason: 'Not reachable from Main; detected independent CDN entry point.',
        },
      ],
    },
  };

  it('extracts all 9 asset domains, DTMF/Timer/Conditions/Terminal/Dynamic-Subflows, Script Catalog, Folder Classification, Genesys Migration & Holiday-DB with secret redaction', () => {
    const ws = buildScriptWorkspace([mainMod, subMod, orphanMod]);
    const bundle = buildWorkspaceInventory(ws, {
      diagramTitle: 'Neutral Reference Callflow',
      folderSummary: sampleFolderSummary,
    });

    expect(bundle.schemaVersion).toBe('1.8.0');
    expect(INVENTORY_SCHEMA_VERSION).toBe('1.8.0');
    expect(bundle.scriptCount).toBe(3);

    // Prompts & WAVs with conditionContext provenance
    const wavItems = bundle.items.filter((i) => i.category === 'prompts_wavs');
    const welcomeItem = wavItems.find((i) => i.name === 'welcome_vip.wav' && i.subType === 'wav-file');
    expect(welcomeItem).toBeDefined();
    expect(welcomeItem!.occurrences[0].scriptNumber).toBe('Main');
    expect(welcomeItem!.occurrences[0].sectionName).toBe('Entry_Checks');
    expect(welcomeItem!.occurrences[0].conditionContext).toContain('gv_customer_tier');
    expect(welcomeItem!.sourceFiles).toContain('Main.s');

    expect(wavItems.some((i) => i.name === 'holiday_notice.wav' && i.subType === 'wav-file')).toBe(true);
    expect(wavItems.some((i) => i.name === 'Closed_Prompt' && i.subType === 'prompt-ran')).toBe(true);
    expect(wavItems.some((i) => i.subType === 'music-treatment')).toBe(true);

    // Skillsets & Agents
    const skillItems = bundle.items.filter((i) => i.category === 'skillsets_queues');
    expect(skillItems.some((i) => i.name === 'Service_VIP_Skill' && i.priority === 10)).toBe(true);
    expect(skillItems.some((i) => i.name === 'Agent_007' && i.subType === 'agent-target')).toBe(true);
    expect(skillItems.some((i) => i.name === 'Overflow_General')).toBe(true);

    // Numbers, DNIS, CDNs & Transfers
    const numItems = bundle.items.filter((i) => i.category === 'numbers_dnis_cdn');
    expect(numItems.some((i) => i.name === '4711' && i.subType === 'cdn')).toBe(true);
    expect(numItems.some((i) => i.name === '0800123456' && i.subType === 'dnis')).toBe(true);
    expect(numItems.some((i) => i.name === '+49301234567' && i.subType === 'transfer-number')).toBe(true);

    // Variables + Secret Redaction + Unused Variable detection
    const varItems = bundle.items.filter((i) => i.category === 'variables');
    const unusedFlagVar = varItems.find((i) => i.name === 'lv_unused_flag');
    expect(unusedFlagVar?.status).toBe('unused');
    expect(unusedFlagVar?.readCount).toBe(0);
    expect(unusedFlagVar?.writeCount).toBeGreaterThanOrEqual(1);

    const tierVar = varItems.find((i) => i.name === 'gv_customer_tier');
    expect(tierVar?.subType).toBe('global-var');
    expect(tierVar?.readCount).toBeGreaterThanOrEqual(1);
    expect(tierVar?.status).toBe('active');
    expect(tierVar?.assignedValues).toContain('VIP');

    // Secret must NEVER appear unredacted anywhere in JSON/CSV/Items
    const rawJson = exportInventoryJson(bundle);
    expect(rawJson).not.toContain('sk_live_secret_token_998877665544');

    // External DB, Hist & API calls
    const extItems = bundle.items.filter((i) => i.category === 'external_db_hist_api');
    expect(extItems.some((i) => i.name.includes('DB_QUERY') && i.subType === 'db-hist-call')).toBe(true);
    expect(extItems.some((i) => i.name.includes('HIST_CALL') && i.subType === 'db-hist-call')).toBe(true);
    expect(extItems.some((i) => i.subType === 'flixcheck-api')).toBe(true);

    // Subflows: internal, dynamic variable, and missing
    const subItems = bundle.items.filter((i) => i.category === 'subflows_modules');
    expect(subItems.some((i) => i.name === 'Sub_Service_Flow' && i.status === 'active')).toBe(true);
    expect(subItems.some((i) => i.name === 'Missing_Subflow_Ref' && i.status === 'missing')).toBe(true);
    expect(subItems.some((i) => i.name === 'lv_dyn_target' && i.subType === 'dynamic-subflow')).toBe(true);

    // 9th Category: DTMF, Timers, Branch Conditions & Terminal Actions
    const logicItems = bundle.items.filter((i) => i.category === 'dtmf_timers_logic');
    expect(logicItems.some((i) => i.subType === 'dtmf-menu')).toBe(true);
    expect(logicItems.some((i) => i.subType === 'wait-timer' && i.timerSeconds === 15)).toBe(true);
    expect(logicItems.some((i) => i.subType === 'branch-condition')).toBe(true);
    expect(logicItems.some((i) => i.subType === 'terminal-action')).toBe(true);
    expect(bundle.stats.dtmfTimerLogicCount).toBeGreaterThanOrEqual(4);

    // Script Catalog
    expect(bundle.scriptCatalog.length).toBe(3);
    const mainCatalog = bundle.scriptCatalog.find((s) => s.scriptNumber === 'Main');
    expect(mainCatalog?.isMaster).toBe(true);
    expect(mainCatalog?.isInActiveRootSet).toBe(true);
    expect(mainCatalog?.cdnAlias).toBe('4711');
    expect(mainCatalog?.entryDnisNumbers).toContain('0800123456');
    expect(mainCatalog?.genesysReadiness).toBeDefined();
    expect(mainCatalog?.genesysArchyFilename).toContain('.yaml');

    // Folder Classification
    expect(bundle.folderClassification).not.toBeNull();
    expect(bundle.folderClassification!.folderName).toBe('sample-scripts');
    expect(bundle.folderClassification!.entries.length).toBe(2);
    expect(bundle.stats.folderTotalFiles).toBe(2);
    expect(bundle.stats.folderLoadedCount).toBe(1);
    expect(bundle.stats.folderIndexedOnlyCount).toBe(1);

    // Genesys Migration & Holiday-DB
    expect(bundle.genesysMigration).not.toBeNull();
    expect(bundle.genesysMigration!.scripts.length).toBe(3);
    expect(Array.isArray(bundle.genesysMigration!.findings)).toBe(true);
    expect(bundle.holidayDbRecords.length).toBeGreaterThanOrEqual(1);
    expect(bundle.stats.holidayDbCount).toBeGreaterThanOrEqual(1);

    // Anomalies
    const anomalies = bundle.items.filter((i) => i.category === 'anomalies_references');
    expect(anomalies.some((i) => i.subType === 'unused-variable' && i.name === 'lv_unused_flag')).toBe(true);
    expect(anomalies.some((i) => i.subType === 'deactivated-target' && i.name === '0000')).toBe(true);
    expect(
      anomalies.some((i) => i.subType === 'deactivated-target' && i.name.includes('Legacy_Disabled_Flow'))
    ).toBe(true);
    expect(anomalies.some((i) => i.subType === 'unused-script' && i.name.includes('Orphan_Legacy'))).toBe(true);
  });

  it('writes out all scripts and variable values completely without any (+N) truncation', () => {
    // 12 scripts all referencing the same prompt and skillset + 1 script assigning 6 values to a variable
    const mods: ScriptModule[] = [];
    for (let i = 1; i <= 12; i++) {
      const num = `Script_${String(i).padStart(2, '0')}`;
      mods.push(
        makeModule(
          num,
          `
SECTION Shared_Flow
  GIVE RAN "shared_greeting.wav"
  QUEUE TO SKILLSET Shared_Support_Queue
  ${
    i === 1
      ? `
  ASSIGN "val_alpha" TO lv_multi_val
  ASSIGN "val_beta" TO lv_multi_val
  ASSIGN "val_gamma" TO lv_multi_val
  ASSIGN "val_delta" TO lv_multi_val
  ASSIGN "val_epsilon" TO lv_multi_val
  ASSIGN "val_zeta" TO lv_multi_val
  IF lv_multi_val = "val_alpha" THEN
    DISCONNECT
  END IF
  `
      : 'DISCONNECT'
  }
`
        )
      );
    }
    mods[0].isMaster = true;
    const ws = buildScriptWorkspace(mods);
    const bundle = buildWorkspaceInventory(ws, { includeGenesysAnalysis: false });

    const sharedPrompt = bundle.items.find((i) => i.name === 'shared_greeting.wav');
    expect(sharedPrompt).toBeDefined();
    expect(sharedPrompt!.scriptCount).toBe(12);
    expect(sharedPrompt!.scriptsSummary).not.toContain('(+');
    for (let i = 1; i <= 12; i++) {
      expect(sharedPrompt!.scriptsSummary).toContain(`Script_${String(i).padStart(2, '0')}`);
    }

    const multiVar = bundle.items.find((i) => i.name === 'lv_multi_val');
    expect(multiVar).toBeDefined();
    expect(multiVar!.assignedValues).toEqual(
      expect.arrayContaining(['val_alpha', 'val_beta', 'val_gamma', 'val_delta', 'val_epsilon', 'val_zeta'])
    );
    expect(multiVar!.details).not.toContain('(+');
    expect(multiVar!.details).toContain('val_zeta');
  });

  it('exports all 6 UTF-8 BOM CSV modes, complete structured JSON, filtered subsets, and 14-sheet OOXML .xlsx workbook', async () => {
    const ws = buildScriptWorkspace([mainMod, subMod]);
    const bundle = buildWorkspaceInventory(ws, {
      diagramTitle: 'Export Test',
      folderSummary: sampleFolderSummary,
    });

    // All 6 CSV Modes
    const csvOcc = exportInventoryCsv(bundle, { mode: 'occurrences' });
    expect(csvOcc.startsWith('\uFEFF')).toBe(true);
    expect(csvOcc).toContain('Skript-Nr.;Skript-Name;Quelldatei;Section / Bereich;Zeile;Befehl;Bedingungskontext;Extrahierter Wert;Genesys-Hinweis');
    expect(csvOcc).toContain('welcome_vip.wav');
    expect(csvOcc).not.toContain('sk_live_secret_token_998877665544');

    const csvSum = exportInventoryCsv(bundle, { mode: 'summary' });
    expect(csvSum).toContain('Kategorie;Typ;Element / Name;Status;Fundstellen;Skripte;Skript-Liste;Quelldateien;Sections;Zeilen');

    const csvScripts = exportInventoryCsv(bundle, { mode: 'scripts' });
    expect(csvScripts).toContain('Skript-Nr.;Skript-Name;Quelldatei;CDN-Alias;Einstiegs-DNIS');
    expect(csvScripts).toContain('Main.s');

    const csvFolder = exportInventoryCsv(bundle, { mode: 'folder' });
    expect(csvFolder).toContain('Dateiname;Basisname;Relativer Pfad;Klassifikation;Status-Code;Konfidenz');
    expect(csvFolder).toContain('Standalone_Entry.s');

    const csvGenesys = exportInventoryCsv(bundle, { mode: 'genesys' });
    expect(csvGenesys).toContain('Bereich;Skript-Nr.;Skript-Name;Quelldatei;Migrationsaufwand / Zieltyp');
    expect(csvGenesys).toContain('Holiday-DB');

    const csvFindings = exportInventoryCsv(bundle, { mode: 'findings' });
    expect(csvFindings).toContain('Quelle;Schweregrad / Status;Code / Typ;Element / Kategorie');

    // Filtered subset bundle preserves catalogs cleanly
    const filteredOnlyWav = filterWorkspaceInventoryBundle(
      bundle,
      bundle.items.filter((i) => i.subType === 'wav-file')
    );
    expect(filteredOnlyWav.items.every((i) => i.subType === 'wav-file')).toBe(true);
    expect(filteredOnlyWav.stats.totalItems).toBeLessThan(bundle.stats.totalItems);
    expect(filteredOnlyWav.scriptCatalog.length).toBe(2);

    // Complete JSON export
    const parsedJson = JSON.parse(exportInventoryJson(bundle));
    expect(parsedJson.schemaVersion).toBe('1.8.0');
    expect(Array.isArray(parsedJson.items)).toBe(true);
    expect(Array.isArray(parsedJson.occurrences)).toBe(true);
    expect(Array.isArray(parsedJson.scriptCatalog)).toBe(true);
    expect(parsedJson.folderClassification.entries.length).toBe(2);
    expect(parsedJson.genesysMigration.scripts.length).toBe(2);
    expect(Array.isArray(parsedJson.holidayDbRecords)).toBe(true);
    expect(parsedJson.items[0].occurrences.length).toBeGreaterThan(0);

    // Native 14-sheet .xlsx OOXML ZIP validation
    const xlsxBytes = await exportInventoryXlsxUint8Array(bundle);
    const zip = await JSZip.loadAsync(xlsxBytes);
    const workbookXml = await zip.file('xl/workbook.xml')!.async('string');
    const expectedSheets = [
      'Übersicht',
      'Skript-Katalog',
      'Ordner-Klassifikation',
      'Prompts &amp; WAVs',
      'Skillsets &amp; Agents',
      'Rufnummern &amp; CDNs',
      'Variablen',
      'Externe DB &amp; APIs',
      'Subflows &amp; Module',
      'Zeitpläne &amp; Feiertage',
      'DTMF, Timer &amp; Logik',
      'Genesys &amp; Holiday-DB',
      'Befunde &amp; Auffälligkeiten',
      'Fundstellen-Details',
    ];
    for (const sheet of expectedSheets) {
      expect(workbookXml).toContain(sheet);
    }
    const sheetCount = (workbookXml.match(/<sheet /g) || []).length;
    expect(sheetCount).toBe(14);
  });

  it('keeps Callflow.html embedded runtime & chunked HTML export at 100% 14-sheet parity without summary-vs-stats bug', () => {
    const ws = buildScriptWorkspace([mainMod, subMod]);
    const bundle = buildWorkspaceInventory(ws, {
      diagramTitle: 'Standalone Parity Test',
      folderSummary: sampleFolderSummary,
    });

    // Execute embedded opening-hours + inventory runtime JS in isolation to verify syntax and 14-sheet output
    const combinedRuntime = `
      ${getEmbeddedOpeningHoursExportRuntimeJs()}
      ${getEmbeddedInventoryAndGenesysZipRuntimeJs()}
      return { invFilterBundle, invBuildXlsxFileMap, INV_CAT_ORDER };
    `;
    const runtimeExports = new Function(combinedRuntime)() as {
      invFilterBundle: (b: unknown, opts: unknown) => unknown;
      invBuildXlsxFileMap: (b: unknown) => Record<string, string>;
      INV_CAT_ORDER: string[];
    };

    expect(runtimeExports.INV_CAT_ORDER).toHaveLength(9);
    const offlineXlsxMap = runtimeExports.invBuildXlsxFileMap(bundle);
    const offlineWorkbookXml = offlineXlsxMap['xl/workbook.xml'];
    expect(offlineWorkbookXml).toContain('Skript-Katalog');
    expect(offlineWorkbookXml).toContain('Ordner-Klassifikation');
    expect(offlineWorkbookXml).toContain('DTMF, Timer &amp; Logik');
    expect(offlineWorkbookXml).toContain('Genesys &amp; Holiday-DB');
    expect((offlineWorkbookXml.match(/<sheet /g) || []).length).toBe(14);

    // Verify chunked Callflow.html generation uses __CF_PUSH_INV_NESTED__ and reads stats cleanly
    const graph = parseCallflowGraph('flowchart TD\nA[Start] --> B[End]');
    const htmlParts = generateInteractiveCallflowHtmlParts('Parity Test', '<svg></svg>', graph, 'dark', {
      analysis: {
        openIssues: [],
        healthFindings: [],
        scheduleRows: [],
        registry: {
          skillsets: [],
          announcements: [],
          variables: [],
          specialParameters: [],
          crossRefs: [],
          externalApis: [],
          parametersByScript: {},
        },
        routingMatrixRows: [],
        inventoryBundle: bundle,
      },
    });
    const html = htmlParts.join('');
    expect(html).toContain('__CF_PUSH_INV_NESTED__("folderClassification","entries",');
    expect(html).toContain('__CF_PUSH_INV_NESTED__("genesysMigration","scripts",');
    expect(html).toContain('__CF_PUSH_INV__("scriptCatalog",');
    expect(html).toContain('__CF_PUSH_INV__("holidayDbRecords",');
    expect(html).toContain('data-iview="scripts"');
    expect(html).toContain('data-iview="genesys"');
    expect(html).toContain('data-iview="issues"');
    expect(html).toContain('sel-inv-csv-mode');
  });
});
