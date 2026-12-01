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
  buildInventoryProvisioningExport,
  buildWorkspaceInventory,
  exportInventoryCsv,
  exportInventoryJson,
  exportInventoryProvisioningZipBlob,
  exportInventoryXlsxUint8Array,
  exportUatAndReportingZipBlob,
  filterWorkspaceInventoryBundle,
  getEmbeddedInventoryAndGenesysZipRuntimeJs,
} from './inventoryExporter';
import { getEmbeddedOpeningHoursExportRuntimeJs } from './openingHoursExporter';
import { generateInteractiveCallflowHtmlParts, parseCallflowGraph } from './callflowEngine';
import {
  buildGenesysAdminPrerequisitesExport,
  translateAvayaWorkspaceToGenesys,
} from './genesysMigrationAnalyzer';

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

  it('GEN-08: Studio/HTML CSV+XLSX expose In-Queue status and offline HTML ZIP aligns admin-prerequisites.json and 10-column README', async () => {
    const queueMod = makeModule(
      'QueueParity',
      `
SECTION Start
  GIVE MUSIC Hold_DE
  WAIT 15
  QUEUE TO SKILLSET Sales_Queue
`
    );
    const ws = buildScriptWorkspace([queueMod]);
    const tr = translateAvayaWorkspaceToGenesys(ws);
    const script = tr.scripts[0];
    const prereq = buildGenesysAdminPrerequisitesExport(tr);
    const bundle = buildWorkspaceInventory(ws, { genesysTranslation: tr });

    // Studio CSV genesys mode includes In-Queue filename and validation status
    const csvGenesys = exportInventoryCsv(bundle, { mode: 'genesys' });
    expect(csvGenesys).toContain(script.inQueueArchyFilename!);
    expect(csvGenesys).toContain('In-Queue: Valide');

    // Studio XLSX sheet 12 includes In-Queue filename and validation status
    const xlsxBytes = exportInventoryXlsxUint8Array(bundle);
    const xlsxZip = await JSZip.loadAsync(xlsxBytes);
    const sheet12Xml = await xlsxZip.file('xl/worksheets/sheet12.xml')!.async('string');
    expect(sheet12Xml).toContain(script.inQueueArchyFilename!);
    expect(sheet12Xml).toContain('In-Queue: Valide');

    // Execute embedded offline runtime in isolation to verify offline XLSX & HTML ZIP parity
    const combinedRuntime = `
      let capturedZipBytes = null;
      const Blob = function(parts) {
        if (parts && parts[0] instanceof Uint8Array) capturedZipBytes = parts[0];
        this.parts = parts;
      };
      const URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
      const document = {
        body: { appendChild: () => {}, removeChild: () => {} },
        createElement: () => ({ click: () => {} }),
      };
      ${getEmbeddedOpeningHoursExportRuntimeJs()}
      ${getEmbeddedInventoryAndGenesysZipRuntimeJs()}
      return {
        invBuildXlsxFileMap,
        downloadGenesysAllYamlsZipFromProfile,
        getCapturedZipBytes: () => capturedZipBytes,
      };
    `;
    const rt = new Function(combinedRuntime)() as {
      invBuildXlsxFileMap: (b: unknown) => Record<string, string>;
      downloadGenesysAllYamlsZipFromProfile: (p: unknown, fname?: string) => void;
      getCapturedZipBytes: () => Uint8Array | null;
    };

    const offlineXlsx = rt.invBuildXlsxFileMap(bundle);
    expect(offlineXlsx['xl/worksheets/sheet12.xml']).toContain(script.inQueueArchyFilename!);
    expect(offlineXlsx['xl/worksheets/sheet12.xml']).toContain('In-Queue: Valide');

    rt.downloadGenesysAllYamlsZipFromProfile(
      {
        profileKey: 'strict-review',
        modeLabel: 'Strict Holiday Review',
        generatedAt: tr.generatedAt,
        overallReadiness: tr.overallReadiness,
        summary: tr.summary,
        masterGenesysMermaid: tr.masterGenesysMermaid,
        adminPrerequisites: prereq,
        scripts: [
          {
            cleanName: script.cleanName,
            scriptNumber: script.scriptNumber,
            fileName: script.fileName,
            targetFlowType: script.targetFlowType,
            archyFilename: script.archyFilename,
            archyYaml: script.archyYaml,
            inQueueArchyFilename: script.inQueueArchyFilename,
            inQueueArchyYaml: script.inQueueArchyYaml,
            inQueueYamlValid: script.inQueueYamlValidation?.isValid ?? true,
            inQueueYamlErrorCount: script.inQueueYamlValidation?.errors.length ?? 0,
            flowIrJson: JSON.stringify(script.flowIR),
            readiness: script.readiness,
            readinessReasons: script.readinessReasons,
            yamlValid: script.yamlValidation.isValid,
            yamlErrorCount: script.yamlValidation.errors.length,
            branchNodeCount: script.migrationGraph.diagnostics.branchNodeCount,
            prunedDeadPathCount: script.metrics.prunedDeadPathCount,
          },
        ],
      },
      'test-parity.zip'
    );

    const zipBytes = rt.getCapturedZipBytes();
    expect(zipBytes).toBeInstanceOf(Uint8Array);
    const offlineZip = await JSZip.loadAsync(zipBytes!);

    expect(offlineZip.file(`archy-flows/${script.cleanName}.yaml`)).toBeTruthy();
    expect(offlineZip.file(`archy-flows/${script.cleanName}_InQueue.yaml`)).toBeTruthy();
    expect(offlineZip.file(`migration-graphs/${script.cleanName}.graph.json`)).toBeTruthy();
    expect(offlineZip.file('admin-prerequisites.json')).toBeTruthy();

    const offlinePrereq = JSON.parse(
      await offlineZip.file('admin-prerequisites.json')!.async('string')
    );
    expect(offlinePrereq.schemaVersion).toBe('1.0');
    expect(offlinePrereq.counts.inQueueCompanionFlows).toBe(1);

    const offlineReadme = await offlineZip.file('README.md')!.async('string');
    expect(offlineReadme).toContain(
      '| Avaya Datei | Ziel-Flow-Typ | Archy YAML | In-Queue Begleit-Flow | Migrations-Graph (IR) | Migrationsaufwand | YAML-Status | Branches | Dead Paths | Gründe |'
    );
    expect(offlineReadme).toContain('- **In-Queue Begleit-Flows (`*_InQueue.yaml`):** 1');
    expect(offlineReadme).toContain('- **Admin-Voraussetzungen:** `admin-prerequisites.json`');
    expect(offlineReadme).toContain('- **Admin-Provisioning-Vorlagen (vorbereitend):** `provisioning/provisioning-manifest.json`');
  });

  it('GEN-17: derives inventory provisioning templates/ZIP and aligns offline Callflow.html ZIP provisioning artifacts', async () => {
    const mod = makeModule(
      'ProvisioningParity',
      `
SECTION Start
  IF TIME OF DAY = 09:00..17:00 THEN
    IF date = Sys_HolidayList_Region THEN
      GIVE RAN Holiday_Notice_DE
      DISCONNECT
    END IF
    GIVE RAN Welcome_Prov_DE
    GIVE MUSIC Hold_Prov_DE
    WAIT 15
    QUEUE TO SKILLSET Sales_Prov_Queue
  ELSE
    DISCONNECT
  END IF
`
    );
    const ws = buildScriptWorkspace([mod]);
    const tr = translateAvayaWorkspaceToGenesys(ws, {
      targetDivision: 'Retail_DE',
      resolvedTargetConfig: {
        enabled: true,
        holidayLookupTarget: 'dataTable',
        variableMappings: {
          Sys_HolidayList_Region: {
            enabled: true,
            lookupTarget: 'dataTable',
            dataTableName: 'DT_Retail_Holidays',
          },
        },
      },
    });
    const script = tr.scripts[0];
    const prereq = buildGenesysAdminPrerequisitesExport(tr);
    const bundle = buildWorkspaceInventory(ws, {
      genesysTranslation: tr,
      genesysTargetDivision: 'Retail_DE',
    });

    // 1. Inventory-based provisioning export + ZIP
    const invProv = buildInventoryProvisioningExport(bundle, { targetDivision: 'Retail_DE' });
    expect(invProv).not.toBeNull();
    expect(invProv!.manifest.productionProvisioningReady).toBe(false);
    expect(invProv!.manifest.targetDivision).toBe('Retail_DE');
    expect(invProv!.promptUploadManifest?.prompts.length).toBeGreaterThanOrEqual(1);
    expect(invProv!.queuesSkillsTemplate?.queues.length).toBeGreaterThanOrEqual(1);
    expect(invProv!.dataTableCsvTemplates.some((d) => d.tableName === 'DT_Retail_Holidays')).toBe(true);

    const invZipBlob = await exportInventoryProvisioningZipBlob(bundle, {
      targetDivision: 'Retail_DE',
    });
    const invZip = await JSZip.loadAsync(await invZipBlob.arrayBuffer());
    expect(invZip.file('provisioning/provisioning-manifest.json')).toBeTruthy();
    expect(invZip.file('provisioning/prompt-upload-manifest.json')).toBeTruthy();
    expect(invZip.file('provisioning/queues-skills-template.json')).toBeTruthy();
    expect(invZip.file('provisioning/data-tables/DT_Retail_Holidays.template.csv')).toBeTruthy();
    expect(invZip.file('README.md')).toBeTruthy();

    // 2. Offline Callflow.html ZIP runtime emits matching provisioning/* templates
    const combinedRuntime = `
      let capturedZipBytes = null;
      const Blob = function(parts) {
        if (parts && parts[0] instanceof Uint8Array) capturedZipBytes = parts[0];
        this.parts = parts;
      };
      const URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
      const document = {
        body: { appendChild: () => {}, removeChild: () => {} },
        createElement: () => ({ click: () => {} }),
      };
      ${getEmbeddedOpeningHoursExportRuntimeJs()}
      ${getEmbeddedInventoryAndGenesysZipRuntimeJs()}
      return {
        downloadGenesysAllYamlsZipFromProfile,
        getCapturedZipBytes: () => capturedZipBytes,
      };
    `;
    const rt = new Function(combinedRuntime)() as {
      downloadGenesysAllYamlsZipFromProfile: (p: unknown, fname?: string) => void;
      getCapturedZipBytes: () => Uint8Array | null;
    };

    rt.downloadGenesysAllYamlsZipFromProfile(
      {
        profileKey: 'strict-dataTable',
        modeLabel: 'Strict Holiday Data Table',
        generatedAt: tr.generatedAt,
        overallReadiness: tr.overallReadiness,
        summary: tr.summary,
        adminPrerequisites: prereq,
        scripts: [
          {
            cleanName: script.cleanName,
            scriptNumber: script.scriptNumber,
            fileName: script.fileName,
            targetFlowType: script.targetFlowType,
            archyFilename: script.archyFilename,
            archyYaml: script.archyYaml,
            inQueueArchyFilename: script.inQueueArchyFilename,
            inQueueArchyYaml: script.inQueueArchyYaml,
            readiness: script.readiness,
            readinessReasons: script.readinessReasons,
            yamlValid: script.yamlValidation.isValid,
            yamlErrorCount: script.yamlValidation.errors.length,
          },
        ],
      },
      'offline-gen17.zip'
    );

    const zipBytes = rt.getCapturedZipBytes();
    expect(zipBytes).toBeInstanceOf(Uint8Array);
    const offlineZip = await JSZip.loadAsync(zipBytes!);
    expect(offlineZip.file('provisioning/provisioning-manifest.json')).toBeTruthy();
    expect(offlineZip.file('provisioning/queues-skills-template.json')).toBeTruthy();
    expect(offlineZip.file('provisioning/prompt-upload-manifest.json')).toBeTruthy();
    expect(offlineZip.file('provisioning/data-tables/DT_Retail_Holidays.template.csv')).toBeTruthy();

    const offlineManifest = JSON.parse(
      await offlineZip.file('provisioning/provisioning-manifest.json')!.async('string')
    );
    expect(offlineManifest.artifactKind).toBe('preparatory_provisioning_template');
    expect(offlineManifest.productionProvisioningReady).toBe(false);
    expect(offlineManifest.targetDivision).toBe('Retail_DE');

    const offlineCsv = await offlineZip
      .file('provisioning/data-tables/DT_Retail_Holidays.template.csv')!
      .async('string');
    expect(offlineCsv).toContain('key,is_holiday,description,avaya_source_variable');
    expect(offlineCsv).toContain('<YYYY-MM-DD>');
  });

  it('GEN-18: exposes UAT/reporting counts in inventory JSON, exports UAT/reporting ZIP, and aligns offline Callflow.html ZIP uat-reporting/* artifacts', async () => {
    const mod = makeModule(
      'UatReportingParity',
      `
SECTION Start
  IF TIME OF DAY = 09:00..17:00 THEN
    GIVE RAN Welcome_Uat_DE
    QUEUE TO SKILLSET Sales_Uat_Queue
  ELSE
    GIVE RAN Closed_Uat_DE
    DISCONNECT
  END IF
`
    );
    const ws = buildScriptWorkspace([mod]);
    const tr = translateAvayaWorkspaceToGenesys(ws);
    const script = tr.scripts[0];
    const prereq = buildGenesysAdminPrerequisitesExport(tr);
    const bundle = buildWorkspaceInventory(ws, { genesysTranslation: tr });

    // 1. Inventory summary + JSON export expose UAT/reporting counters
    expect(bundle.genesysMigration?.summary.uatTotalPaths).toBeGreaterThanOrEqual(2);
    expect(bundle.genesysMigration?.summary.reportingMilestoneHintCount).toBeGreaterThanOrEqual(2);
    expect(bundle.genesysMigration?.summary.reportingOutcomeHintCount).toBeGreaterThanOrEqual(2);
    const invJson = JSON.parse(exportInventoryJson(bundle));
    expect(invJson.genesysMigration.summary.uatTotalPaths).toBe(
      bundle.genesysMigration?.summary.uatTotalPaths
    );
    expect(invJson.genesysMigration.summary.reportingMilestoneHintCount).toBe(
      bundle.genesysMigration?.summary.reportingMilestoneHintCount
    );

    // 2. Standalone UAT & Reporting ZIP export
    const uatZipBlob = await exportUatAndReportingZipBlob(tr);
    const uatZip = await JSZip.loadAsync(await uatZipBlob.arrayBuffer());
    expect(uatZip.file('uat-reporting/uat-path-matrix.json')).toBeTruthy();
    expect(uatZip.file('uat-reporting/uat-path-matrix.csv')).toBeTruthy();
    expect(uatZip.file('uat-reporting/reporting-instrumentation-hints.json')).toBeTruthy();
    expect(uatZip.file('README.md')).toBeTruthy();

    // 3. Offline Callflow.html ZIP runtime emits matching uat-reporting/* artifacts from embedded flowIrJson
    const combinedRuntime = `
      let capturedZipBytes = null;
      const Blob = function(parts) {
        if (parts && parts[0] instanceof Uint8Array) capturedZipBytes = parts[0];
        this.parts = parts;
      };
      const URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
      const document = {
        body: { appendChild: () => {}, removeChild: () => {} },
        createElement: () => ({ click: () => {} }),
      };
      ${getEmbeddedOpeningHoursExportRuntimeJs()}
      ${getEmbeddedInventoryAndGenesysZipRuntimeJs()}
      return {
        downloadGenesysAllYamlsZipFromProfile,
        getCapturedZipBytes: () => capturedZipBytes,
      };
    `;
    const rt = new Function(combinedRuntime)() as {
      downloadGenesysAllYamlsZipFromProfile: (p: unknown, fname?: string) => void;
      getCapturedZipBytes: () => Uint8Array | null;
    };

    rt.downloadGenesysAllYamlsZipFromProfile(
      {
        profileKey: 'strict-dataAction',
        modeLabel: 'Holiday DB: Guarded Standard',
        generatedAt: tr.generatedAt,
        overallReadiness: tr.overallReadiness,
        summary: tr.summary,
        adminPrerequisites: prereq,
        scripts: [
          {
            cleanName: script.cleanName,
            scriptNumber: script.scriptNumber,
            fileName: script.fileName,
            targetFlowType: script.targetFlowType,
            archyFilename: script.archyFilename,
            archyYaml: script.archyYaml,
            flowIrJson: JSON.stringify(script.flowIR),
            readiness: script.readiness,
            readinessReasons: script.readinessReasons,
            yamlValid: script.yamlValidation.isValid,
            yamlErrorCount: script.yamlValidation.errors.length,
          },
        ],
      },
      'offline-gen18.zip'
    );

    const zipBytes = rt.getCapturedZipBytes();
    expect(zipBytes).toBeInstanceOf(Uint8Array);
    const offlineZip = await JSZip.loadAsync(zipBytes!);
    expect(offlineZip.file('uat-reporting/uat-path-matrix.json')).toBeTruthy();
    expect(offlineZip.file('uat-reporting/uat-path-matrix.csv')).toBeTruthy();
    expect(offlineZip.file('uat-reporting/reporting-instrumentation-hints.json')).toBeTruthy();

    const offlineMatrix = JSON.parse(
      await offlineZip.file('uat-reporting/uat-path-matrix.json')!.async('string')
    );
    expect(offlineMatrix.artifactKind).toBe('workspace_flowir_uat_path_matrix');
    expect(offlineMatrix.counts.totalUatPaths).toBeGreaterThanOrEqual(2);

    const offlineHints = JSON.parse(
      await offlineZip.file('uat-reporting/reporting-instrumentation-hints.json')!.async('string')
    );
    expect(offlineHints.productionKpiConfigured).toBe(false);
    expect(offlineHints.autoEmittedInArchyYaml).toBe(false);
    expect(offlineHints.counts.milestoneHintCount).toBeGreaterThanOrEqual(2);
    expect(offlineHints.counts.outcomeHintCount).toBeGreaterThanOrEqual(2);

    const offlineReadme = await offlineZip.file('README.md')!.async('string');
    expect(offlineReadme).toContain('UAT-Pfadmatrix & optionale Reporting-Hinweise');
  });
});



