import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  buildMasterOverviewMermaid,
  buildScriptDetailMermaid,
  buildScriptWorkspace,
  parseCallflowTextWithFallback,
} from './scriptCallflowParser';
import { ScriptModule } from '../types/mermaidStudio';
import {
  ARCHY_ACTION_SCHEMA,
  ARCHY_CALIBRATION_HOTSPOTS,
  ARCHY_VERIFICATION_STATUSES,
  COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS,
  DEFAULT_GENESYS_PROJECT_OVERRIDES,
  DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS,
  FINDING_CODES,
  FlowIR,
  GENESYS_FEASIBILITY_CATALOG,
  GENESYS_FLOW_TYPE_RULES,
  GenesysProjectOverrides,
  VALIDATOR_ISSUE_CODES,
  WARNING_CODES,
  buildArchyCalibrationReferenceCases,
  buildArchyCliVerifyCommandHint,
  buildGenesysAdminPrerequisitesExport,
  buildGenesysAdminProvisioningExport,
  buildGenesysFeasibilityReportForScript,
  buildGenesysFeasibilityReportForWorkspace,
  PROVISIONING_TEMPLATE_PLACEHOLDERS,
  REPORTING_INSTRUMENTATION_PLACEHOLDERS,
  buildGenesysUatAndReportingExport,
  buildReportingInstrumentationHintsFromFlowIR,
  buildUatPathMatrixFromFlowIR,
  classifyFlowIRFinding,
  computeMigrationEffort,
  countActiveGenesysProjectOverrides,
  exportAllArchyYamlsZipBlob,
  formatUatPathMatrixCsv,
  generateArchyYaml,
  generateInQueueCompanionArchyYaml,
  normalizeGenesysProjectOverrides,
  normalizeGenesysTranslateUiSettings,
  normalizeWarningClass,
  renderArchyYamlFromFlowIR,
  renderAvayaView,
  renderGenesysView,
  runArchyCalibrationVerifyGate,
  toArchySlug,
  translateAvayaWorkspaceToGenesys,
  validateArchyYaml,
  validateIR,
  validateScriptArchyYamls,
  verifyFlowIRCommentParity,
} from './genesysMigrationAnalyzer';
import {
  generateInteractiveCallflowHtml,
  parseCallflowGraph,
} from './callflowEngine';
import { buildWorkspaceInventory } from './inventoryExporter';
import { extractSeedFromRecoveryFile } from './offlineAppExporter';
import { extractModuleIntegrationRiskSummary } from './flixcheckSpec';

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
    sourceFilename: fileName || `${scriptNumber}.s`,
    rawText,
  };
}

describe('genesysMigrationAnalyzer — Avaya AACC (OCL) -> Genesys Cloud Architect', () => {
  it('maps linear LOW-readiness flow with GIVE RAN, single QUEUE TO SKILLSET and DISCONNECT to valid Archy YAML & flowchart TD', () => {
    const mainMod = makeModule(
      'Main_Welcome',
      `
SECTION Start
  GIVE RAN 1001
  QUEUE TO SKILLSET Sales_DE
  DISCONNECT
`
    );

    const ws = buildScriptWorkspace([mainMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);

    expect(res.scripts).toHaveLength(1);
    const script = res.scripts[0];
    expect(script.readiness).toBe('LOW');
    expect(script.warnings).toHaveLength(0);
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);

    // Archy YAML strict schema check (clean unscoped declaration name, terminal pruning after transferToAcd)
    expect(script.archyYaml).toContain('inboundCall:');
    expect(script.archyYaml).toContain('defaultLanguage: de-de');
    expect(script.archyYaml).toContain('startUpRef: "/inboundCall/tasks/task[Main_Task]"');
    expect(script.archyYaml).toContain('name: avayaOriginScript');
    expect(script.archyYaml).not.toContain('name: Flow.avayaOriginScript');
    expect(script.archyYaml).toContain('playAudio:');
    expect(script.archyYaml).toContain('Prompt.S_1001');
    expect(script.archyYaml).toContain('transferToAcd:');
    expect(script.archyYaml).toContain('targetQueue:');
    expect(script.archyYaml).toContain('Sales_DE');
    // Unreachable DISCONNECT after terminal transferToAcd is cleanly pruned
    expect(script.metrics.prunedDeadPathCount).toBe(1);
    expect(script.archyYaml).not.toContain('- disconnect:');

    // Genesys Mermaid flowchart TD check
    expect(script.genesysMermaid).toMatch(/^flowchart TD/);
    expect(script.genesysMermaid).toContain('Play Audio');
    expect(script.genesysMermaid).toContain('ACD Queue: Sales_DE');
    expect(script.genesysMermaid).toContain('classDef ');
  });

  it('distinguishes EXECUTE (< 3 callers -> callTask) vs EXECUTE (>= 3 callers -> callCommonModule)', () => {
    const helperRare = makeModule('Helper_Rare', `SECTION S1\nGIVE RAN 2001\nROUTE END\n`);
    const helperCommon = makeModule('Feiertag_Check', `SECTION S1\nGIVE RAN 2002\nROUTE END\n`);

    const caller1 = makeModule(
      'Entry_A',
      `SECTION Start\nEXECUTE Helper_Rare\nEXECUTE Feiertag_Check\nDISCONNECT\n`
    );
    const caller2 = makeModule(
      'Entry_B',
      `SECTION Start\nEXECUTE Feiertag_Check\nDISCONNECT\n`
    );
    const caller3 = makeModule(
      'Entry_C',
      `SECTION Start\nEXECUTE Feiertag_Check\nDISCONNECT\n`
    );

    const ws = buildScriptWorkspace([caller1, caller2, caller3, helperRare, helperCommon]);
    const res = translateAvayaWorkspaceToGenesys(ws);

    const entryA = res.scriptsByKey['entry_a'];
    const commonMod = res.scriptsByKey['feiertag_check'];
    const rareMod = res.scriptsByKey['helper_rare'];

    expect(commonMod.incomingCallCount).toBeGreaterThanOrEqual(3);
    expect(commonMod.isCommonModuleTarget).toBe(true);
    expect(rareMod.incomingCallCount).toBeLessThan(3);
    expect(rareMod.isCommonModuleTarget).toBe(false);

    // Entry_A should emit callTask for Helper_Rare and callCommonModule for Feiertag_Check
    expect(entryA.actions.some((a) => a.kind === 'callTask')).toBe(true);
    expect(entryA.actions.some((a) => a.kind === 'callCommonModule')).toBe(true);
    expect(entryA.archyYaml).toContain('callTask:');
    expect(entryA.archyYaml).toContain('targetTaskRef:');
    expect(entryA.archyYaml).toContain('callCommonModule:');
    expect(entryA.genesysMermaid).toContain('Common Module');
    expect(entryA.yamlValidation.isValid).toBe(true);
    expect(res.summary.yamlErrorCount).toBe(0);
  });

  it('detects backward GOTO loops -> Loop action + explicit warning + HIGH readiness', () => {
    const loopMod = makeModule(
      'Retry_Menu',
      `
SECTION Menu_Start
  GIVE RAN 3001
  COLLECT 1 DIGITS
  IF DIGITS = 9 THEN GOTO Menu_Start
  DISCONNECT
`
    );

    const ws = buildScriptWorkspace([loopMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script.readiness).toBe('HIGH');
    expect(script.metrics.backwardGotoCount).toBeGreaterThanOrEqual(1);
    expect(script.actions.some((a) => a.kind === 'loop')).toBe(true);
    expect(script.actions.some((a) => a.kind === 'collectInput')).toBe(true);
    expect(
      script.warnings.some(
        (w) =>
          w.code === 'BACKWARD_GOTO_LOOP' &&
          w.message.includes('Unstrukturiertes Rückwärts-GOTO in Loop umbauen')
      )
    ).toBe(true);
    expect(script.archyYaml).toContain('loop:');
    expect(script.archyYaml).toContain('maxLoopCount:');
    expect(script.archyYaml).toContain('collectInput:');
    expect(script.archyYaml).toContain('Task.collectedDigits');
    expect(script.yamlValidation.isValid).toBe(true);
  });

  it('detects multi-skillset QUEUE TO SKILLSET A, B, C -> Transfer to ACD + Bullseye skills + warning + HIGH readiness', () => {
    const multiQueueMod = makeModule(
      'Multi_Queue_Script',
      `
SECTION Start
  QUEUE TO SKILLSET Sales_DE, Support_DE, VIP_DE
  DISCONNECT
`
    );

    const ws = buildScriptWorkspace([multiQueueMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script.readiness).toBe('HIGH');
    expect(script.metrics.hasMultiSkillset).toBe(true);
    expect(script.warnings.some((w) => w.code === 'MULTI_SKILLSET_BULLSEYE')).toBe(true);
    expect(script.archyYaml).toContain('transferToAcd:');
    expect(script.archyYaml).toContain('skills:');
    expect(script.archyYaml).toContain('Sales_DE');
    expect(script.archyYaml).toContain('Support_DE');
    expect(script.archyYaml).toContain('VIP_DE');
    expect(script.yamlValidation.isValid).toBe(true);
  });

  it('maps Oracle HOST/SEND REQUEST, FlixCheck, CV_* Participant Data, GV_*/LV_* updateData, and GIVE CDN transferToNumber', () => {
    const apiMod = makeModule(
      'Api_Router',
      `
GLOBAL GV_Region
VAR LV_Retry
SET CV_Kundennummer = "12345"
SET GV_Region = "Nord"
SET LV_Retry = "1"
SECTION Check_Api
  SEND REQUEST Oracle_Check_Customer
  EXECUTE FlixCheck_Deflection
  GIVE CDN 4711
`
    );

    const ws = buildScriptWorkspace([apiMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script.readiness).toBe('MEDIUM');
    expect(script.metrics.oracleApiCount).toBeGreaterThanOrEqual(1);
    expect(script.metrics.flixcheckApiCount).toBeGreaterThanOrEqual(1);
    expect(script.metrics.callVariableCount).toBeGreaterThanOrEqual(1);

    expect(script.archyYaml).toContain('callDataAction:');
    expect(script.archyYaml).toContain('category: "Oracle_Integration"');
    expect(script.archyYaml).toContain('category: "FlixCheck_API"');
    expect(script.archyYaml).toContain('setParticipantData:');
    expect(script.archyYaml).toContain('updateData:');
    expect(script.archyYaml).toContain('Flow.GV_Region');
    expect(script.archyYaml).toContain('Task.LV_Retry');
    // Short internal Avaya CDN 4711 is normalized to ACD Queue target CDN_4711 (not raw PSTN transferToNumber)
    expect(script.archyYaml).toContain('transferToAcd:');
    expect(script.archyYaml).toContain('CDN_4711');

    expect(script.genesysMermaid).toContain('Data Action: Oracle');
    expect(script.genesysMermaid).toContain('Data Action: FlixCheck');
    expect(script.yamlValidation.isValid).toBe(true);
  });

  it('translates all 6 extended Avaya telephony blocks into strict valid Archy YAML & Genesys Mermaid', () => {
    const telephonyMod = makeModule(
      'Telephony_Full_Suite',
      `
SECTION Opening_Check
  IF DAY OF WEEK = MONDAY AND TIME OF DAY 08:00..18:00 THEN
    GIVE MUSIC 501
    WAIT 15
  END IF
  IF HOLIDAY THEN
    GIVE BUSY
  END IF
SECTION Routing_And_Control
  IF EMERGENCY THEN
    DISCONNECT
  END IF
  LOOKUP Routing_Table_DE
  SET LANGUAGE en-us
  ASSIGN 5 TO PRIORITY
  IF EXPECTED WAIT TIME > 120 THEN
    OFFER CALLBACK Sales_Queue
  END IF
  IF LOGGED AGENTS Sales_Queue = 0 THEN
    VOICEMAIL Support_Box
  END IF
  SET GV_Caller = CLID
  SET GV_Called = DNIS
  SET UUI = "CUST-9988"
  QUEUE TO SKILLSET Sales_Queue WITH PRIORITY 3
`
    );

    const ws = buildScriptWorkspace([telephonyMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    // Block 1: Schedule Group
    expect(script.actions.some((a) => a.kind === 'evaluateScheduleGroup')).toBe(true);
    expect(script.archyYaml).toContain('evaluateScheduleGroup:');
    expect(script.archyYaml).toContain('scheduleGroup:');
    expect(script.archyYaml).toContain('holiday:');

    // Block 2: Hold Music, Delay & Busy — ausgelagert in In-Queue Begleit-Flow (nicht als invalide Inbound-Actions)
    expect(script.actions.some((a) => a.kind === 'playHoldMusic')).toBe(true);
    expect(script.actions.some((a) => a.kind === 'delay')).toBe(true);
    expect(script.archyYaml).not.toMatch(/^\s*-\s+playHoldMusic:/m);
    expect(script.archyYaml).not.toMatch(/^\s*-\s+delay:/m);
    expect(script.archyYaml).toContain('# GENESYS-REGEL');
    expect(script.inQueueArchyYaml).toBeDefined();
    expect(script.inQueueArchyYaml).toContain('inqueueCall:');
    expect(script.inQueueArchyYaml).toContain('holdMusic:');
    expect(validateArchyYaml(script.inQueueArchyYaml || '').isValid).toBe(true);
    expect(script.warnings.some((w) => w.code === 'IN_QUEUE_FLOW_REQUIRED')).toBe(true);

    // Block 3: Pre-Queue Priority (im Inbound an transferToAcd.priority konsumiert, nicht doppelt im In-Queue-Flow), EWT & Logged Agents
    expect(script.actions.some((a) => a.kind === 'setPriority')).toBe(true);
    expect(script.archyYaml).not.toMatch(/^\s*-\s+setPriority:/m);
    expect(script.archyYaml).toContain('priority:');
    expect(script.inQueueArchyYaml).not.toContain('setPriority:');
    expect(script.archyYaml).toContain('Call.EstimatedWaitTime');
    expect(script.archyYaml).toContain('category: "Genesys_Cloud_Data_Actions"');
    expect(script.archyYaml).toContain('dataAction: "Get_Queue_Observations"');
    expect(script.warnings.some((w) => w.code === 'QUEUE_OBSERVATIONS_API')).toBe(true);

    // Block 4: Callback, Voicemail & Language
    expect(script.actions.some((a) => a.kind === 'createCallback')).toBe(true);
    expect(script.actions.some((a) => a.kind === 'transferToVoicemail')).toBe(true);
    expect(script.actions.some((a) => a.kind === 'setLanguage')).toBe(true);
    expect(script.archyYaml).toContain('createCallback:');
    expect(script.archyYaml).toContain('transferToVoicemail:');
    expect(script.archyYaml).toContain('setLanguage:');
    expect(script.archyYaml).toContain('lit: "en-us"');

    // Block 5: Emergency & Data Table Lookup
    expect(script.actions.some((a) => a.isEmergencyCheck)).toBe(true);
    expect(script.actions.some((a) => a.kind === 'callDataTableLookup')).toBe(true);
    expect(script.archyYaml).toContain('Flow.emergencyOverride == true');
    expect(script.archyYaml).toContain('callDataTableLookup:');
    expect(script.warnings.some((w) => w.code === 'EMERGENCY_GROUP_REQUIRED')).toBe(true);

    // Block 6: System variables CLID / DNIS / UUI
    expect(script.archyYaml).toContain('Call.Ani');
    expect(script.archyYaml).toContain('Call.Dnis');
    expect(script.actions.some((a) => a.kind === 'setUuiData')).toBe(true);
    expect(script.archyYaml).toContain('setUuiData:');
    expect(script.archyYaml).toContain('Call.UserToUserInformation');

    // Mermaid classes present
    expect(script.genesysMermaid).toContain('classDef gcSchedule');
    expect(script.genesysMermaid).toContain('classDef gcCallback');
    expect(script.genesysMermaid).toContain('classDef gcDataTable');

    // Generated Archy YAML must pass full schema validation with 0 errors
    const validation = validateArchyYaml(script.archyYaml);
    expect(validation.isValid).toBe(true);
    expect(validation.errors).toHaveLength(0);
    expect(script.yamlValidation.isValid).toBe(true);
  });

  it('produces YAML-safe Archy slugs and builds an in-memory ZIP bundle of all Archy YAMLs', async () => {
    expect(toArchySlug('Öffnungszeiten / Prüfung 01.s')).toBe('Oeffnungszeiten_Pruefung_01');
    expect(toArchySlug('4711_Main.s')).toBe('S_4711_Main');

    const modA = makeModule('Main_Entry', `SECTION S1\nGIVE RAN 100\nQUEUE TO SKILLSET Team_A\nDISCONNECT\n`);
    const modB = makeModule('Sub_Info', `SECTION S1\nGIVE RAN 200\nROUTE END\n`);
    const ws = buildScriptWorkspace([modA, modB]);
    const res = translateAvayaWorkspaceToGenesys(ws);

    expect(res.summary.yamlValidScriptCount).toBe(2);
    expect(res.summary.yamlErrorCount).toBe(0);

    const zipBlob = await exportAllArchyYamlsZipBlob(res);
    expect(zipBlob.size).toBeGreaterThan(100);

    const arrayBuf = await zipBlob.arrayBuffer();
    const loadedZip = await JSZip.loadAsync(arrayBuf);
    const fileNames = Object.keys(loadedZip.files);
    expect(fileNames.some((n) => n.endsWith('.yaml'))).toBe(true);
    expect(fileNames.some((n) => n.startsWith('migration-graphs/') && n.endsWith('.graph.json'))).toBe(true);
    expect(fileNames).toContain('genesys-overview.mmd');
    expect(fileNames).toContain('README.md');
  });

  it('embeds Avaya <-> Genesys toggle & YAML validation payload cleanly in exported Callflow.html with valid executable JS', () => {
    const avayaGraph = parseCallflowGraph('flowchart LR\n  A["Avaya Start"] --> B["Queue"]\n');
    const genesysGraph = parseCallflowGraph('flowchart TD\n  G1(["Inbound Call Flow"]) --> G2[("ACD Queue: Sales")]\n');

    const html = generateInteractiveCallflowHtml(
      'Test Callflow',
      '<svg viewBox="0 0 200 100"><g class="node" id="flowchart-A-0"><rect width="80" height="40"/></g></svg>',
      avayaGraph,
      'dark',
      {
        views: [
          {
            key: 'master',
            label: 'Ebene 1: Master',
            svg: '<svg viewBox="0 0 200 100"><g class="node" id="flowchart-A-0"><rect width="80" height="40"/></g></svg>',
            graph: avayaGraph,
            genesysSvg:
              '<svg viewBox="0 0 200 100"><g class="node" id="flowchart-G1-0"><rect width="80" height="40"/></g></svg>',
            genesysGraph,
            genesysReadiness: 'MEDIUM',
            genesysReadinessReasons: ['Oracle Data Action'],
            genesysWarnings: [
              {
                code: 'BACKWARD_GOTO_LOOP',
                severity: 'warning',
                message: 'Unstrukturiertes Rückwärts-GOTO in Loop umbauen',
              },
            ],
            genesysArchyYaml: 'inboundCall:\n  name: Test_Flow\n  defaultLanguage: de-de\n',
            genesysArchyFilename: 'Test_Flow.yaml',
            genesysYamlValidation: {
              isValid: true,
              errorCount: 0,
              warningCount: 0,
              validScriptCount: 1,
              totalScriptCount: 1,
              errors: [],
              warnings: [],
            },
          },
        ],
        activeViewKey: 'master',
      }
    );

    expect(html).toContain('id="platform-mode-group"');
    expect(html).toContain('data-platform="genesys"');
    expect(html).toContain('id="genesys-subbar"');
    expect(html).toContain('id="btn-genesys-yaml-status"');
    expect(html).toContain('id="genesys-validation-drawer"');
    expect(html).toContain('Test_Flow.yaml');

    // Verify embedded JS parses without any syntax error
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).toBeTruthy();
    expect(() => new Function(scriptMatch![1])).not.toThrow();
  });
});

describe('validateArchyYaml — Strict Archy YAML Schema Validator', () => {
  it('rejects empty YAML content', () => {
    const res = validateArchyYaml('   \n# nur kommentar\n');
    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.code === 'EMPTY_YAML')).toBe(true);
  });

  it('detects TAB indentation, odd indentation, and unclosed quotes', () => {
    const badYaml = [
      'inboundCall:',
      '\tname: Bad_Tab_Flow',
      '   description: "Unclosed quote',
      '  defaultLanguage: de-de',
      '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
      '  tasks:',
      '    - task:',
      '        name: Main_Task',
      '        refId: Main_Task',
      '        actions:',
      '          - disconnect:',
      '              name: "End"',
    ].join('\n');

    const res = validateArchyYaml(badYaml);
    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.code === 'TAB_INDENTATION')).toBe(true);
    expect(res.errors.some((e) => e.code === 'ODD_INDENTATION')).toBe(true);
    expect(res.errors.some((e) => e.code === 'UNCLOSED_QUOTE')).toBe(true);
  });

  it('detects missing inboundCall root, unknown top-level keys, and invalid language/name', () => {
    const missingRoot = validateArchyYaml('outboundCall:\n  name: Foo\n');
    expect(missingRoot.isValid).toBe(false);
    expect(missingRoot.errors.some((e) => e.code === 'UNKNOWN_ROOT_KEY')).toBe(true);
    expect(missingRoot.errors.some((e) => e.code === 'MISSING_ROOT_INBOUND_CALL')).toBe(true);

    const badTopLevel = [
      'inboundCall:',
      '  name: 123 Bad Flow!',
      '  defaultLanguage: deutsch',
      '  startUpRef: "Main_Task"',
      '  inventedKey: true',
      '  tasks:',
      '    - task:',
      '        name: Main_Task',
      '        refId: Main_Task',
      '        actions:',
      '          - disconnect:',
      '              name: "End"',
    ].join('\n');

    const res = validateArchyYaml(badTopLevel);
    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_FLOW_NAME')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_LANGUAGE_CODE')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_REF_SYNTAX')).toBe(true);
    expect(res.errors.some((e) => e.code === 'UNKNOWN_TOP_LEVEL_KEY')).toBe(true);
  });

  it('rejects invented action types, unknown action properties, missing required properties, and invalid maxLoopCount', () => {
    const invalidActionsYaml = [
      'inboundCall:',
      '  name: Invalid_Actions_Flow',
      '  description: "Test"',
      '  defaultLanguage: de-de',
      '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
      '  tasks:',
      '    - task:',
      '        name: Main_Task',
      '        refId: Main_Task',
      '        actions:',
      '          - customAvayaMagicAction:',
      '              name: "Invented"',
      '          - transferToAcd:',
      '              name: "Queue without targetQueue"',
      '              unknownProp: "nope"',
      '          - loop:',
      '              name: "Bad Loop"',
      '              maxLoopCount:',
      '                lit: 0',
      '              outputs:',
      '                loop:',
      '                  actions: []',
    ].join('\n');

    const res = validateArchyYaml(invalidActionsYaml);
    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.code === 'UNKNOWN_ACTION_TYPE')).toBe(true);
    expect(res.errors.some((e) => e.code === 'UNKNOWN_ACTION_PROPERTY')).toBe(true);
    expect(res.errors.some((e) => e.code === 'MISSING_ACTION_PROPERTY')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_ACTION_VALUE')).toBe(true);
  });

  it('catches unresolved startUpRef, unresolved callTask.targetTaskRef, duplicate refIds, and invalid variable scopes', () => {
    const brokenRefsYaml = [
      'inboundCall:',
      '  name: Broken_Refs_Flow',
      '  description: "Test"',
      '  defaultLanguage: de-de',
      '  startUpRef: "/inboundCall/tasks/task[Missing_Main]"',
      '  variables:',
      '    - stringVariable:',
      '        name: Global.notAllowedScope',
      '        initialValue:',
      '          lit: "x"',
      '    - stringVariable:',
      '        name: Flow.dupVar',
      '        initialValue:',
      '          lit: "a"',
      '    - stringVariable:',
      '        name: Flow.dupVar',
      '        initialValue:',
      '          lit: "b"',
      '  tasks:',
      '    - task:',
      '        name: Task_A',
      '        refId: Task_A',
      '        actions:',
      '          - callTask:',
      '              name: "Call Ghost Task"',
      '              targetTaskRef: "/inboundCall/tasks/task[Ghost_Task]"',
      '    - task:',
      '        name: Task_A_Copy',
      '        refId: Task_A',
      '        actions:',
      '          - disconnect:',
      '              name: "End"',
    ].join('\n');

    const res = validateArchyYaml(brokenRefsYaml);
    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.code === 'UNRESOLVED_STARTUP_REF')).toBe(true);
    expect(res.errors.some((e) => e.code === 'UNRESOLVED_TASK_REF')).toBe(true);
    expect(res.errors.some((e) => e.code === 'DUPLICATE_TASK_REF_ID')).toBe(true);
    expect(res.errors.some((e) => e.code === 'INVALID_VARIABLE_SCOPE')).toBe(true);
    expect(res.errors.some((e) => e.code === 'DUPLICATE_VARIABLE')).toBe(true);
  });

  it('keeps Avaya AACC core parsing (Skillsets/CDN, Zeitplaene, EXECUTE/SECTION/GOTO, Ansagen/Menues/Variablen/Oracle/FlixCheck) 100% intact and unmutated by Genesys translation', () => {
    const mainRaw = `
/* Einstiegsskript 514200 — Hauptrouting */
ASSIGN "Kunde" TO CV_Segment
ASSIGN "Aktiv" TO GV_HotlineStatus
ASSIGN "0" TO LV_RetryCount

IF DAY OF WEEK = MONDAY..FRIDAY AND TIME OF DAY = 08:00..18:00 THEN
  EXECUTE Sys_SondZeit
  GIVE RAN 1001
  OPEN VOICE SESSION
    PLAY PROMPT VOICE SEGMENT 2001
    COLLECT 1 DIGITS INTO LV_MenuChoice
  END VOICE SESSION
  WHERE LV_MenuChoice EQUALS
    VALUE "1":
      EXECUTE Sub_OracleCheck
    VALUE "2":
      QUEUE TO SKILLSET Sales_DE
    DEFAULT:
      ROUTE CALL 520100
  END WHERE
ELSE
  GIVE RAN 1099
  DISCONNECT
END IF

SECTION Fallback_Sec
  GIVE MUSIC 501
  WAIT 10
  GOTO Fallback_Sec
`;
    const subRaw = `
/* Sub_OracleCheck — Oracle + FlixCheck + Skillset */
ASSIGN "https://oracle.local/v1/customer" TO CV_OracleUrl
EXECUTE FlixCheck_Webhook
QUEUE TO SKILLSET Support_VIP
`;

    const mainMods = parseCallflowTextWithFallback(mainRaw, {
      defaultScriptNumber: '514200',
      defaultScriptName: 'Main_Hotline',
      origin: 'legacy-text',
      isMasterHint: true,
    });
    const subMods = parseCallflowTextWithFallback(subRaw, {
      defaultScriptNumber: 'Sub_OracleCheck',
      defaultScriptName: 'Sub_OracleCheck',
      origin: 'legacy-text',
    });

    expect(mainMods.length).toBeGreaterThan(0);
    expect(subMods.length).toBeGreaterThan(0);

    const ws = buildScriptWorkspace([...mainMods, ...subMods]);
    const wsSnapshotBefore = JSON.stringify(ws);

    // Avaya Master + Detail diagrams must cleanly recognize all core Avaya elements
    const masterMermaid = buildMasterOverviewMermaid(ws, 'LR');
    const detailMermaid = buildScriptDetailMermaid(ws, '514200', 'LR');
    expect(masterMermaid).toContain('flowchart LR');
    expect(masterMermaid).toContain('514200');
    expect(detailMermaid).toContain('flowchart LR');
    expect(detailMermaid).toMatch(/Sales_DE|1001|520100|Sub_OracleCheck/);

    // Genesys translation must be 100% read-only and never mutate the Avaya ScriptWorkspace
    const genesys = translateAvayaWorkspaceToGenesys(ws);
    expect(JSON.stringify(ws)).toBe(wsSnapshotBefore);
    expect(genesys.scripts.length).toBe(ws.modules.length);
    expect(genesys.summary.yamlErrorCount).toBe(0);
  });

  it('ignores keywords inside comments (/* */, //, --, leading #) without breaking inline DTMF #', () => {
    const commentedMod = makeModule(
      'Comment_Isolation',
      `
/* HOLIDAY EMERGENCY WAIT 30 ORACLE CLID DNIS CALLBACK VOICEMAIL QUEUE TO SKILLSET Fake1 */
// QUEUE TO SKILLSET Fake2
-- TRANSFER TO VOICEMAIL Fake3
# SCHEDULE GROUP Fake4
SECTION Start
  GIVE RAN 1005
  IF LV_Digit = # THEN
    QUEUE TO SKILLSET Real_Queue_DE
  END IF
  DISCONNECT
`
    );

    const ws = buildScriptWorkspace([commentedMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.archyYaml).toContain('Real_Queue_DE');
    expect(script.archyYaml).not.toContain('Fake1');
    expect(script.archyYaml).not.toContain('Fake2');
    expect(script.archyYaml).not.toContain('Fake3');
    expect(script.archyYaml).not.toContain('Fake4');
    expect(script.metrics.oracleApiCount).toBe(0);
    expect(script.metrics.externalApiCount).toBe(0);
    expect(script.warnings).toHaveLength(0);
    expect(
      script.actions.some((a) =>
        [
          'evaluateScheduleGroup',
          'dataTableLookup',
          'createCallback',
          'transferToVoicemail',
          'callDataAction',
          'holdMusic',
          'wait',
        ].includes(a.kind)
      )
    ).toBe(false);
  });

  it('v2 Level-1 Graph -> Level-2 Renderer: real branching expressions, terminal dead-path pruning, clean Flow/Task variable scoping, E.164 vs CDN normalization, populated schedule/input/dataAction branches, hydrated subtasks, and unique action names', () => {
    const mainMod = makeModule(
      'Claim_Service_RegionA',
      `
SECTION Start
  IF DAY OF WEEK = MONDAY..FRIDAY AND TIME OF DAY = 08:00..18:00 THEN
    IF CDN = 7401 THEN
      EXECUTE Menu
      IF NOT FLIXCHECK_Case_RegionA THEN
        TRANSFER TO 00493000001234
        TRANSFER TO 2510
        EXECUTE MobilNummerEingeben
      ELSE
        EXECUTE MobilNummerEingeben
        SEND REQUEST FlixCheck_Service_Request
        QUEUE TO SKILLSET Service_Team_A
      END IF
    ELSE
      GIVE CDN 2510
    END IF
  ELSE
    GIVE RAN 9001
    DISCONNECT
    DISCONNECT
    IF COUNTER >= 3 THEN
      GIVE RAN 9999
    END IF
  END IF
`
    );

    const menuMod = makeModule(
      'Menu',
      `
SECTION Menu_Main
  GIVE RAN 3010
  COLLECT 1 DIGITS INTO LV_Choice
  WHERE LV_Choice EQUALS
    VALUE "1":
      QUEUE TO SKILLSET KFZ_Team
    VALUE "2":
      QUEUE TO SKILLSET Sach_Team
    DEFAULT:
      DISCONNECT
  END WHERE
`
    );

    const mobileMod = makeModule(
      'MobilNummerEingeben',
      `
SECTION Mobile_Entry
  GIVE RAN 3020
  COLLECT DIGITS INTO LV_MobileNr
  IF LV_MobileNr <> "" THEN
    SET CV_Mobilnummer = "OK"
  ELSE
    DISCONNECT
  END IF
`
    );

    const ws = buildScriptWorkspace([mainMod, menuMod, mobileMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const main = res.scriptsByKey['claim_service_regiona'];

    expect(main).toBeDefined();
    expect(main.yamlValidation.isValid).toBe(true);
    expect(main.yamlValidation.errors).toHaveLength(0);

    // 1. ZERO dummy Flow.avayaCondition == "true" placeholders!
    expect(main.archyYaml).not.toContain('Flow.avayaCondition');
    // Real Architect expressions compiled from Avaya OCL
    expect(main.archyYaml).toContain('Call.Dnis == \\"7401\\"');
    expect(main.archyYaml).toContain('!Flow.FLIXCHECK_Case_RegionA');

    // 2. Schedule Group has populated open, closed, holiday branches (never empty actions: [])
    expect(main.archyYaml).toContain('evaluateScheduleGroup:');
    expect(main.archyYaml).not.toMatch(/open:\s*\n\s*actions: \[\]/);
    expect(main.archyYaml).not.toMatch(/closed:\s*\n\s*actions: \[\]/);
    expect(main.archyYaml).not.toMatch(/holiday:\s*\n\s*actions: \[\]/);

    // 3. Terminal cutoff & dead-path pruning:
    //    - After TRANSFER TO 00493000001234 -> trailing TRANSFER TO 2510 & EXECUTE MobilNummerEingeben pruned
    //    - After first DISCONNECT in ELSE -> second DISCONNECT & trailing IF COUNTER >= 3 pruned
    expect(main.metrics.prunedDeadPathCount).toBeGreaterThanOrEqual(3);
    expect(main.archyYaml).not.toContain('Prompt.S_9999');

    // 4. Target normalization:
    //    - 00493000001234 -> canonical E.164 "+493000001234" in transferToNumber
    //    - 2510 -> internal ACD Queue "CDN_2510" in transferToAcd (NOT raw PSTN transferToNumber)
    expect(main.archyYaml).toContain('lit: "+493000001234"');
    expect(main.archyYaml).not.toContain('lit: "00493000001234"');
    expect(main.archyYaml).toContain('name: "CDN_2510"');
    expect(main.archyYaml).not.toContain('lit: "2510"');

    // 5. Clean Variable Scoping (Flow vs Task separated; NO Flow./Task. in declaration names)
    expect(main.archyYaml).toContain('name: avayaOriginScript');
    expect(main.archyYaml).toContain('name: FLIXCHECK_Case_RegionA');
    expect(main.archyYaml).not.toMatch(/^\s+name:\s+(?:Flow|Task)\./m);
    // Task variables (LV_Choice, LV_MobileNr) live inside their respective tasks, NOT in inboundCall.variables
    const inboundVarsSection = main.archyYaml.split('  tasks:')[0];
    expect(inboundVarsSection).not.toContain('LV_Choice');
    expect(inboundVarsSection).not.toContain('LV_MobileNr');
    expect(inboundVarsSection).not.toContain('collectedDigits');

    // 6. Data Action has full inputs, successOutputs, and success/failure/timeout branches
    expect(main.archyYaml).toContain('category: "FlixCheck_API"');
    expect(main.archyYaml).toContain('inputs:');
    expect(main.archyYaml).toContain('successOutputs:');
    expect(main.archyYaml).toContain('timeout:');

    // 7. Hydrated Reusable Tasks (Menu & MobilNummerEingeben contain REAL translated logic, not dummy stubs!)
    expect(main.archyYaml).not.toContain('Subtask Placeholder');
    expect(main.archyYaml).toContain('refId: Menu');
    expect(main.archyYaml).toContain('refId: MobilNummerEingeben');
    expect(main.archyYaml).toContain('numberOfDigits:');
    expect(main.archyYaml).toContain('noEntryTimeout:');
    expect(main.archyYaml).toContain('terminatingCharacter:');
    expect(main.archyYaml).toContain('KFZ_Team');
    expect(main.archyYaml).toContain('Sach_Team');

    // 8. Unique action names (0 DUPLICATE_ACTION_NAME warnings!)
    expect(main.yamlValidation.warnings.some((w) => w.code === 'DUPLICATE_ACTION_NAME')).toBe(false);
    expect(main.yamlValidation.warnings.some((w) => w.code === 'PLACEHOLDER_CONDITION')).toBe(false);
    expect(main.yamlValidation.warnings.some((w) => w.code === 'EMPTY_DECISION_BRANCHES')).toBe(false);

    // 9. Graph-based Genesys Mermaid has real branch labels
    expect(main.genesysMermaid).toContain('|"Offen"|');
    expect(main.genesysMermaid).toContain('|"Geschlossen"|');
    expect(main.genesysMermaid).toContain('|"Feiertag"|');
    expect(main.genesysMermaid).toContain('|"Ja"|');
    expect(main.genesysMermaid).toContain('|"Nein"|');
  });

  it('recursive validator catches unreachable actions after terminal, scope prefixes in declarations, duplicate action names, and placeholder conditions inside nested branches', () => {
    const badNestedYaml = [
      'inboundCall:',
      '  name: Bad_Nested_Flow',
      '  defaultLanguage: de-de',
      '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
      '  variables:',
      '    - stringVariable:',
      '        name: Task.wrongScopeInFlow',
      '        initialValue:',
      '          lit: ""',
      '  tasks:',
      '    - task:',
      '        name: Main_Task',
      '        refId: Main_Task',
      '        actions:',
      '          - decision:',
      '              name: "Dummy Check"',
      '              condition:',
      '                exp: "Flow.avayaCondition == \\"true\\""',
      '              outputs:',
      '                yes:',
      '                  actions:',
      '                    - disconnect:',
      '                        name: "Disconnect Call"',
      '                    - disconnect:',
      '                        name: "Disconnect Call"',
      '                no:',
      '                  actions: []',
    ].join('\n');

    const res = validateArchyYaml(badNestedYaml);
    expect(res.isValid).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_VARIABLE_SCOPE')).toBe(true);
    expect(res.errors.some((e) => e.code === 'UNREACHABLE_AFTER_TERMINAL')).toBe(true);
    expect(res.warnings.some((w) => w.code === 'DUPLICATE_ACTION_NAME')).toBe(true);
    expect(res.warnings.some((w) => w.code === 'PLACEHOLDER_CONDITION')).toBe(true);
  });

  it('Partner_Service_Flow pattern: populates Caller_Blacklist_Flag_cv & HDX_Resp_cv, blocks blind Section_BESETZT fall-through, inlines single-use sections, and produces scope-free flowIR v1.1', () => {
    const partnerMod = makeModule(
      'Partner_Service_Flow',
      `
SECTION Start
  IF Caller_Blacklist_Flag_cv = "1" THEN
    GOTO BESETZT
  ELSE
    GOSUB GET_SCHALTER
    GOTO CHECK_RESPONSE
  END IF

SECTION BESETZT
  GIVE RAN 9001
  DISCONNECT

SECTION CHECK_RESPONSE
  WHERE HDX_Resp_cv EQUALS
    VALUE "OK":
      QUEUE TO SKILLSET Partner_Service_Queue
    VALUE "VIP":
      QUEUE TO SKILLSET Partner_Priority_Queue
    DEFAULT:
      TRANSFER TO 0049300000100
  END WHERE
`
    );

    const ws = buildScriptWorkspace([partnerMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script).toBeDefined();
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);

    // 1. No dummy checkResult or placeholder conditions anywhere
    expect(script.archyYaml).not.toContain('checkResult');
    expect(script.archyYaml).not.toContain('Flow.avayaCondition');

    // 2. Caller_Blacklist_Flag_cv & HDX_Resp_cv recognized as Flow variables (suffix *_cv)
    expect(script.archyYaml).toContain('name: Caller_Blacklist_Flag_cv');
    expect(script.archyYaml).toContain('name: HDX_Resp_cv');
    expect(script.archyYaml).not.toMatch(/^\s+name:\s+(?:Flow|Task)\./m);

    // 3. Variable provenance (strict honest default): NO invented callDataTableLookup/getParticipantData,
    //    transparent OFFENE MIGRATIONSFRAGE comment + VAR_USED_BEFORE_SET finding; lookup only in opt-in stub mode!
    expect(script.archyYaml).not.toContain('callDataTableLookup:');
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(script.archyYaml).toContain('OFFENE MIGRATIONSFRAGE:');
    expect(script.archyYaml).toContain('Flow.Caller_Blacklist_Flag_cv == \\"1\\"');
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Caller_Blacklist_Flag_cv'
      )
    ).toBe(true);
    const stubPartner = translateAvayaWorkspaceToGenesys(ws, { compatibilityStubMode: true }).scripts[0];
    expect(stubPartner.archyYaml).toContain('callDataTableLookup:');

    // 4. Single-use sections BESETZT and CHECK_RESPONSE are inlined directly (no goto-style Section_BESETZT task)
    expect(script.migrationGraph.diagnostics.inlinedSectionCount).toBeGreaterThanOrEqual(2);
    expect(script.archyYaml).not.toContain('refId: Section_BESETZT');
    expect(script.archyYaml).not.toContain('refId: Section_CHECK_RESPONSE');
    // Positive blacklist path disconnects cleanly (no accidental fallthrough from normal path into BESETZT)
    expect(script.archyYaml).toContain('Prompt.S_9001');
    expect(script.archyYaml).toContain('Partner_Service_Queue');
    expect(script.archyYaml).toContain('lit: "+49300000100"');

    // 5. Canonical flowIR v1.2 checks: scope-free expressions, sourceTrace & explicit terminal on every node
    expect(script.flowIR.meta.version).toBe('1.2');
    expect(script.flowIR.meta.sourceSystem).toBe('Avaya');
    expect(script.flowIR.meta.targetSystem).toBe('Genesys');
    for (const v of script.flowIR.variables) {
      expect(v.name).not.toMatch(/^(?:Flow|Task)\./);
      expect(v.sourceTrace).toBeDefined();
      expect(v.sourceTrace.script).toBe('Partner_Service_Flow.s');
    }
    for (const n of script.flowIR.nodes) {
      expect(typeof n.terminal).toBe('boolean');
      expect(n.sourceTrace).toBeDefined();
      expect(n.sourceTrace.script).toBe('Partner_Service_Flow.s');
      if (n.condition?.expr) {
        expect(n.condition.expr).not.toMatch(/\b(?:Flow|Task)\./);
      }
      if (n.kind === 'transfer') {
        expect(n.resolvedTargetType).toBeDefined();
      }
    }
    // Missing subflow GET_SCHALTER reported cleanly in flowIR findings
    expect(
      script.flowIR.findings.some((f) => f.code === 'MISSING_SUBFLOW_SOURCE')
    ).toBe(true);
  });

  it('unloaded domain subtasks (blacklist_vip, Check_Response, Custom_Helper) emit zero checkResult/DataTable stubs in strict default mode and gate stubs behind compatibilityStubMode', () => {
    const callerMod = makeModule(
      'Main_Subflow_Caller',
      `
SECTION Entry
  EXECUTE blacklist_vip
  EXECUTE Check_Response
  EXECUTE Custom_Helper
  QUEUE TO SKILLSET Support_DE
`
    );

    const ws = buildScriptWorkspace([callerMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);
    expect(script.archyYaml).not.toContain('checkResult');
    expect(script.archyYaml).not.toContain('callDataTableLookup:');
    expect(script.archyYaml).not.toContain('disconnect:');
    expect(script.archyYaml).toContain('callCommonModule:');
    expect(script.archyYaml).toContain('OFFENE MIGRATIONSFRAGE:');
    expect(
      script.yamlValidation.warnings.some((w) => w.code === 'DIAGNOSIS_ONLY_BRANCH')
    ).toBe(false);
    expect(
      script.yamlValidation.warnings.some((w) => w.code === 'PLACEHOLDER_CONDITION')
    ).toBe(false);
    expect(
      script.flowIR.findings.filter((f) => f.code === 'MISSING_SUBFLOW_SOURCE').length
    ).toBeGreaterThanOrEqual(3);

    const stubRes = translateAvayaWorkspaceToGenesys(ws, { compatibilityStubMode: true });
    const stubScript = stubRes.scripts[0];
    expect(stubScript.yamlValidation.isValid).toBe(true);
    expect(stubScript.archyYaml).toContain('callDataTableLookup:');
    expect(stubScript.archyYaml).toContain('KOMPATIBILITAETS-STUB (OPT-IN)');
  });

  it('keeps reused sections (>= 2 callers) as Reusable Tasks while inlining single-use sections', () => {
    const mod = makeModule(
      'Section_Reuse_Test',
      `
SECTION Entry
  IF DNIS = "1000" THEN
    GOTO Shared_Busy
  ELSE
    IF DNIS = "2000" THEN
      GOTO Shared_Busy
    ELSE
      GOTO Single_Only
    END IF
  END IF

SECTION Shared_Busy
  GIVE RAN 5001
  DISCONNECT

SECTION Single_Only
  GIVE RAN 5002
  QUEUE TO SKILLSET Sales_DE
`
    );

    const ws = buildScriptWorkspace([mod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    // Shared_Busy has 2 callers -> remains a Reusable Task
    expect(script.archyYaml).toContain('refId: Section_Shared_Busy');
    // Single_Only has 1 caller -> inlined directly into caller branch
    expect(script.archyYaml).not.toContain('refId: Section_Single_Only');
    expect(script.archyYaml).toContain('Prompt.S_5002');
    expect(script.archyYaml).toContain('Sales_DE');
    expect(script.migrationGraph.diagnostics.inlinedSectionCount).toBe(1);
  });

  it('validateIR catches all 10 binding v1.1 Findings-Codes plus structural graph errors', () => {
    const brokenIR: FlowIR = {
      meta: {
        flowId: 'Broken_IR_Test',
        sourceSystem: 'Avaya',
        targetSystem: 'Genesys',
        sourceScript: 'Broken_IR_Test.s',
        entryNodeId: 'n_start',
        language: 'de-de',
        version: '1.1',
      },
      variables: [
        {
          id: 'v_flag',
          name: 'uninitializedFlag',
          scope: 'flow',
          category: 'flow',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: 'uninitializedFlag' },
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 1, lineEnd: 1 },
          usedByNodes: ['n_dec_uninit'],
        },
        {
          id: 'v_switch',
          name: 'respCode',
          scope: 'flow',
          category: 'flow',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: 'respCode' },
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 2, lineEnd: 2 },
          usedByNodes: ['n_switch_nosrc'],
        },
      ],
      nodes: [
        {
          id: 'n_start',
          kind: 'entry',
          name: 'Start',
          terminal: false,
          parameters: {},
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 1, lineEnd: 1 },
        },
        {
          id: 'n_dec_dummy',
          kind: 'decision',
          name: 'Dummy Decision',
          terminal: false,
          parameters: {},
          condition: { expr: 'avayaCondition == "true"' },
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 5, lineEnd: 5 },
        },
        {
          id: 'n_dec_uninit',
          kind: 'decision',
          name: 'Uninit Check',
          terminal: false,
          parameters: {},
          condition: { expr: 'uninitializedFlag == "1"' },
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 8, lineEnd: 8 },
        },
        {
          id: 'n_switch_nosrc',
          kind: 'switch',
          name: 'Switch Without Source',
          terminal: false,
          parameters: {},
          expression: { expr: 'respCode' },
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 12, lineEnd: 12 },
        },
        {
          id: 'n_data_incomplete',
          kind: 'dataAction',
          name: 'Incomplete Data Action',
          terminal: false,
          parameters: {},
          integration: {
            type: 'webservice',
            sourceSystem: 'avaya',
            targetAction: 'CheckCustomer',
          },
          inputs: [{ name: 'ani', expr: 'Call.Ani' }],
          outputs: [],
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 15, lineEnd: 15 },
        },
        {
          id: 'n_transfer_unresolved',
          kind: 'transfer',
          name: 'Unresolved Transfer',
          terminal: true,
          parameters: { target: '99999' },
          resolvedTargetType: 'unresolved',
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 20, lineEnd: 20 },
        },
        {
          id: 'n_blind_section',
          kind: 'invokeSubflow',
          name: 'Jump Section_BESETZT',
          terminal: false,
          parameters: { target: 'Section_BESETZT' },
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 25, lineEnd: 25 },
        },
        {
          id: 'n_end',
          kind: 'terminal',
          name: 'End',
          terminal: true,
          parameters: {},
          sourceTrace: { script: 'Broken_IR_Test.s', lineStart: 30, lineEnd: 30 },
        },
      ],
      transitions: [
        { from: 'n_start', to: 'n_dec_dummy', type: 'unconditional' },
        { from: 'n_dec_dummy', to: 'n_dec_uninit', type: 'whenTrue' },
        // Missing 'whenFalse' transition on n_dec_dummy -> EMPTY_BRANCH
        { from: 'n_dec_uninit', to: 'n_switch_nosrc', type: 'whenTrue' },
        { from: 'n_dec_uninit', to: 'n_data_incomplete', type: 'whenFalse' },
        { from: 'n_switch_nosrc', to: 'n_transfer_unresolved', type: 'default' },
        { from: 'n_data_incomplete', to: 'n_blind_section', type: 'success' },
        // Terminal transfer continues into non-terminal node -> TERMINAL_PATH_CONTINUES
        { from: 'n_transfer_unresolved', to: 'n_blind_section', type: 'unconditional' },
        { from: 'n_blind_section', to: 'n_end', type: 'unconditional' },
        // Terminal node has outgoing transition -> TERMINAL_HAS_OUTGOING
        { from: 'n_end', to: 'n_blind_section', type: 'unconditional' },
        // Broken target ref -> BROKEN_TRANSITION_REF
        { from: 'n_blind_section', to: 'n_does_not_exist', type: 'failure' },
      ],
      dependencies: {
        subflows: ['Section_BESETZT'],
        commonModules: [],
        dataActions: ['CheckCustomer'],
      },
      findings: [],
      renderingHints: {
        genesys: {
          preferReusableTasks: true,
          preferDecisionNodes: true,
          avoidGotoStyleSections: true,
        },
      },
    };

    const result = validateIR(brokenIR);
    const codes = new Set(result.findings.map((f) => f.code));

    expect(result.isValid).toBe(false);
    expect(codes.has('DUMMY_CONDITION')).toBe(true);
    expect(codes.has('MISSING_CONDITION_SOURCE')).toBe(true);
    expect(codes.has('EMPTY_BRANCH')).toBe(true);
    expect(codes.has('VAR_USED_BEFORE_SET')).toBe(true);
    expect(codes.has('SWITCH_WITHOUT_SOURCE')).toBe(true);
    expect(codes.has('UNRESOLVED_INTEGRATION_OUTPUT')).toBe(true);
    expect(codes.has('MISSING_ERROR_PATH')).toBe(true);
    expect(codes.has('MISSING_TIMEOUT_PATH')).toBe(true);
    expect(codes.has('UNRESOLVED_TRANSFER_TARGET')).toBe(true);
    expect(codes.has('TERMINAL_PATH_CONTINUES')).toBe(true);
    expect(codes.has('TERMINAL_HAS_OUTGOING')).toBe(true);
    expect(codes.has('SECTION_RENDERED_BLINDLY')).toBe(true);
    expect(codes.has('BROKEN_TRANSITION_REF')).toBe(true);
  });

  it('dual-mode renderAvayaView & renderGenesysView render a scope-free flowIR v1.1 with 4 structured report sections and scoped Genesys Archy YAML', () => {
    const cleanIR: FlowIR = {
      meta: {
        flowId: 'Customer_Lookup_Flow',
        sourceSystem: 'Avaya',
        targetSystem: 'Genesys',
        sourceScript: 'Customer_Lookup_Flow.s',
        entryNodeId: 'n_start',
        language: 'de-de',
        version: '1.1',
      },
      variables: [
        {
          id: 'v_caller',
          name: 'callerId',
          scope: 'flow',
          category: 'flow',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: 'callerId' },
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 1, lineEnd: 1 },
          usedByNodes: ['n_lookup'],
        },
        {
          id: 'v_status',
          name: 'customerStatus',
          scope: 'task',
          category: 'task',
          owner: 'Main_Task',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: 'customerStatus' },
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 2, lineEnd: 2 },
          usedByNodes: ['n_lookup', 'n_check'],
        },
      ],
      nodes: [
        {
          id: 'n_start',
          kind: 'entry',
          name: 'Start',
          terminal: false,
          parameters: {},
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 1, lineEnd: 1 },
        },
        {
          id: 'n_lookup',
          kind: 'dataAction',
          name: 'Customer Lookup',
          terminal: false,
          parameters: {},
          integration: {
            type: 'dbLookup',
            sourceSystem: 'avaya',
            targetAction: 'CustomerLookup',
            category: 'CRM_Integration',
          },
          inputs: [{ name: 'callerId', expr: 'callerId' }],
          outputs: [{ name: 'customerStatus', targetVariable: 'customerStatus' }],
          errorHandling: {
            onError: 'n_error_disc',
            onTimeout: 'n_timeout_disc',
          },
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 5, lineEnd: 8 },
        },
        {
          id: 'n_check',
          kind: 'decision',
          name: 'Check VIP Status',
          terminal: false,
          parameters: {},
          condition: { expr: 'customerStatus == "VIP"' },
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 10, lineEnd: 10 },
        },
        {
          id: 'n_vip_queue',
          kind: 'transfer',
          name: 'Transfer VIP Queue',
          terminal: true,
          parameters: { target: 'VIP_Queue_DE' },
          resolvedTargetType: 'queue',
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 11, lineEnd: 11 },
        },
        {
          id: 'n_std_ext',
          kind: 'transfer',
          name: 'Transfer Standard PSTN',
          terminal: true,
          parameters: { target: '+4989123456' },
          resolvedTargetType: 'externalNumber',
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 13, lineEnd: 13 },
        },
        {
          id: 'n_error_disc',
          kind: 'disconnect',
          name: 'Lookup Error Disconnect',
          terminal: true,
          parameters: {},
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 15, lineEnd: 15 },
        },
        {
          id: 'n_timeout_disc',
          kind: 'disconnect',
          name: 'Lookup Timeout Disconnect',
          terminal: true,
          parameters: {},
          sourceTrace: { script: 'Customer_Lookup_Flow.s', lineStart: 16, lineEnd: 16 },
        },
      ],
      transitions: [
        { from: 'n_start', to: 'n_lookup', type: 'unconditional' },
        { from: 'n_lookup', to: 'n_check', type: 'success' },
        { from: 'n_lookup', to: 'n_error_disc', type: 'failure' },
        { from: 'n_lookup', to: 'n_timeout_disc', type: 'timeout' },
        { from: 'n_check', to: 'n_vip_queue', type: 'whenTrue' },
        { from: 'n_check', to: 'n_std_ext', type: 'whenFalse' },
      ],
      dependencies: {
        subflows: [],
        commonModules: [],
        dataActions: ['CustomerLookup'],
      },
      findings: [],
      renderingHints: {
        genesys: {
          preferReusableTasks: true,
          preferDecisionNodes: true,
          avoidGotoStyleSections: true,
        },
      },
    };

    // 1. modus=avaya view
    const avayaView = renderAvayaView(cleanIR);
    expect(avayaView.mode).toBe('avaya');
    expect(avayaView.kurzfazit.length).toBeGreaterThan(10);
    expect(avayaView.annahmenUndOffenePunkte.length).toBeGreaterThan(0);
    expect(avayaView.migrationshinweise.length).toBeGreaterThan(0);
    expect(avayaView.markdownReport).toContain('## 1. Kurzfazit');
    expect(avayaView.ergebnisText).toContain('flowIR:');
    expect(avayaView.ergebnisText).toContain('version: "1.1"');
    expect(avayaView.ergebnisText).toContain('sourceTrace:');
    // Scope-free in Avaya IR view
    expect(avayaView.ergebnisText).toContain('expr: "customerStatus == \\"VIP\\""');

    // 2. modus=genesys direct IR rendering -> scopes applied ONLY during Genesys render
    const archyYaml = renderArchyYamlFromFlowIR(cleanIR);
    const genesysView = renderGenesysView(cleanIR, archyYaml);
    expect(genesysView.mode).toBe('genesys');
    expect(genesysView.markdownReport).toContain('## 1. Kurzfazit');
    expect(genesysView.ergebnisText).toContain('inboundCall:');
    expect(genesysView.ergebnisText).toContain('exp: "Flow.callerId"');
    expect(genesysView.ergebnisText).toContain('variable: Task.customerStatus');
    expect(genesysView.ergebnisText).toContain('exp: "Task.customerStatus == \\"VIP\\""');
    expect(genesysView.ergebnisText).toContain('transferToAcd:');
    expect(genesysView.ergebnisText).toContain('name: "VIP_Queue_DE"');
    expect(genesysView.ergebnisText).toContain('transferToNumber:');
    expect(genesysView.ergebnisText).toContain('lit: "+4989123456"');

    const yamlVal = validateArchyYaml(archyYaml);
    expect(yamlVal.isValid).toBe(true);
    expect(yamlVal.errors).toHaveLength(0);
  });

  it('ZIP export writes canonical flowIR v1.2 JSON into migration-graphs/*.graph.json', async () => {
    const mod = makeModule(
      'Zip_IR_Test',
      `
SECTION Start
  GIVE RAN 4001
  QUEUE TO SKILLSET Sales_DE
`
    );
    const ws = buildScriptWorkspace([mod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const blob = await exportAllArchyYamlsZipBlob(res);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());

    const graphFile = zip.file('migration-graphs/Zip_IR_Test.graph.json');
    expect(graphFile).toBeTruthy();
    const parsed = JSON.parse(await graphFile!.async('string'));
    expect(parsed.flowIR).toBeDefined();
    expect(parsed.flowIR.meta.version).toBe('1.2');
    expect(Array.isArray(parsed.flowIR.nodes)).toBe(true);
    expect(Array.isArray(parsed.flowIR.transitions)).toBe(true);
    expect(Array.isArray(parsed.flowIR.findings)).toBe(true);
  });

  it('Legacy_Chained_Flow pattern: transitively inlines chained sections with 0 UNRESOLVED_TASK_REF, uses Flow.HDX_Resp_cv directly without Task/getParticipantData, omits fabricated DataTable in strict default, and documents pruned uncalled BESETZT/GET_SCHALTER tasks', () => {
    const chainedMod = makeModule(
      'Legacy_Chained_Flow',
      `
SECTION Start
  EXECUTE BLACKLIST_VIP
  GOTO STEP_QUERY

SECTION STEP_QUERY
  ASSIGN "25" TO HDX_QueryNum_cv
  GOTO STEP_CHECK

SECTION STEP_CHECK
  EXECUTE CHECK_RESPONSE

SECTION BESETZT
  EXECUTE BESETZT
  DISCONNECT

SECTION UNUSED_SCHALTER
  EXECUTE GET_SCHALTER
  DISCONNECT
`
    );

    const ws = buildScriptWorkspace([chainedMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    expect(script).toBeDefined();
    // 1. 0 schema errors and 0 UNRESOLVED_TASK_REF (chained sections STEP_QUERY -> STEP_CHECK cleanly inlined!)
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);
    expect(script.yamlValidation.errors.some((e) => e.code === 'UNRESOLVED_TASK_REF')).toBe(false);
    expect(script.archyYaml).not.toContain('Section_STEP_QUERY');
    expect(script.archyYaml).not.toContain('Section_STEP_CHECK');
    expect(script.archyYaml).not.toContain('Section_CHECK_RESPONSE');

    // 2. Uncalled subtasks BESETZT & GET_SCHALTER removed from productive YAML & documented in FlowIR
    expect(script.archyYaml).not.toContain('refId: BESETZT');
    expect(script.archyYaml).not.toContain('refId: GET_SCHALTER');
    expect(script.localReusableTasks.map((t) => t.refId)).toEqual(['BLACKLIST_VIP', 'CHECK_RESPONSE']);
    expect((script.flowIR.meta.prunedUnreachableTasks || []).length).toBeGreaterThanOrEqual(2);
    expect(script.flowIR.findings.some((f) => f.code === 'UNREACHABLE_TASK_PRUNED')).toBe(true);

    // 3. CHECK_RESPONSE directly evaluates Flow.HDX_Resp_cv (NO Task.HDX_Resp_cv, NO getParticipantData, NO invented callDataAction!)
    expect(script.archyYaml).toContain('refId: CHECK_RESPONSE');
    expect(script.archyYaml).toContain('Flow.HDX_Resp_cv == \\"SUCCESS\\"');
    expect(script.archyYaml).not.toContain('Task.HDX_Resp_cv');
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(script.archyYaml).not.toContain('callDataAction:');
    expect(script.archyYaml).toContain(
      'OFFENE MIGRATIONSFRAGE: Flow.HDX_Resp_cv muss aus vorgeschaltetem Modul, Lookup oder externer Integration befuellt werden.'
    );

    // 4. Strict honest default delegates unloaded BLACKLIST_VIP cleanly without fabricating BLACKLIST_VIP_Table
    expect(script.archyYaml).toContain('refId: BLACKLIST_VIP');
    expect(script.archyYaml).not.toContain('BLACKLIST_VIP_Table');
    expect(script.archyYaml).not.toContain('Flow.Caller_Blacklist_Flag_cv');

    // 5. Opt-in compatibilityStubMode enables Blacklist Data Table Lookup stub explicitly
    const stubRes = translateAvayaWorkspaceToGenesys(ws, { compatibilityStubMode: true });
    const stubScript = stubRes.scripts[0];
    expect(stubScript.archyYaml).toContain('BLACKLIST_VIP_Table');
    expect(stubScript.archyYaml).toContain('variable: Flow.Caller_Blacklist_Flag_cv');
    expect(stubScript.archyYaml).toContain('KOMPATIBILITAETS-STUB (OPT-IN)');

    // 6. flowIR records transparent SWITCH_WITHOUT_SOURCE finding
    expect(script.flowIR.findings.some((f) => f.code === 'SWITCH_WITHOUT_SOURCE')).toBe(true);
  });

  it('Honest Migration default: maps Avaya date natively to GetCurrentDateTimeUtc(), omits getParticipantData for unproven Sys_HolidayList_RegionA, flags POTENTIAL_BRANCH_FALLTHROUGH without inventing disconnect, and warns on parallel holiday logic', () => {
    const mainMod = makeModule(
      'Main_Holiday_Flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    GIVE RAN Begruessung
  ELSE
    GIVE RAN Geschlossen
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_RegionA THEN
    EXECUTE Feiertag
  END IF
  EXECUTE Callflow_1
  EXECUTE Nacht
  QUEUE TO SKILLSET Support_DE
`
    );

    const ws = buildScriptWorkspace([mainMod]);
    const strictRes = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false },
    });
    const script = strictRes.scripts[0];

    expect(strictRes.compatibilityStubMode).toBe(false);
    expect(script).toBeDefined();
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);

    // 1. Differentiated provenance: `date` -> native GetCurrentDateTimeUtc(), NO Flow.date, NO getParticipantData!
    expect(script.archyYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_RegionA');
    expect(script.archyYaml).not.toContain('Flow.date');
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(script.archyYaml).toContain('OFFENE MIGRATIONSFRAGE: Source for "Flow.Sys_HolidayList_RegionA"');
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_RegionA'
      )
    ).toBe(true);
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName?.toLowerCase() === 'date'
      )
    ).toBe(false);

    // 2. Evidence-based terminality: Feiertag is unloaded -> NO invented disconnect in Feiertag task or yes branch,
    //    fallthrough stays intact and emits POTENTIAL_BRANCH_FALLTHROUGH!
    const feiertagTask = script.migrationGraph.tasks.find((t) => t.refId === 'Feiertag');
    expect(feiertagTask).toBeDefined();
    expect(feiertagTask!.steps.some((s) => s.kind === 'disconnect')).toBe(false);
    expect(script.flowIR.findings.some((f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH')).toBe(true);
    expect(script.warnings.some((w) => w.code === 'POTENTIAL_BRANCH_FALLTHROUGH')).toBe(true);
    expect(script.archyYaml).toContain('Kein disconnect erfunden');

    // 3. Parallel holiday logic: BOTH evaluateScheduleGroup.holiday AND explicit holiday decision preserved + DUPLICATE_HOLIDAY_LOGIC warning
    expect(script.archyYaml).toContain('evaluateScheduleGroup:');
    expect(script.archyYaml).toContain('holiday:');
    expect(script.archyYaml).toContain('Sys_HolidayList_RegionA');
    expect(script.flowIR.findings.some((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC')).toBe(true);
    expect(script.warnings.some((w) => w.code === 'DUPLICATE_HOLIDAY_LOGIC')).toBe(true);
    expect(script.archyYaml).toContain('Moegliche doppelte Feiertagslogik');

    // 4. Opt-in Compatibility / Stub Mode synthesizes getParticipantData ONLY for unproven external var (still NOT for native date!)
    const stubRes = translateAvayaWorkspaceToGenesys(ws, { compatibilityStubMode: true });
    const stubScript = stubRes.scripts[0];
    expect(stubRes.compatibilityStubMode).toBe(true);
    expect(stubScript.yamlValidation.isValid).toBe(true);
    expect(stubScript.archyYaml).toContain('getParticipantData:');
    expect(stubScript.archyYaml).toContain('Get Participant Data Sys_HolidayList_RegionA');
    expect(stubScript.archyYaml).not.toContain('Get Participant Data date');
    expect(stubScript.archyYaml).toContain('KOMPATIBILITAETS-STUB (OPT-IN)');
  });

  it('Evidence-based terminality: loaded Feiertag.s ending in DISCONNECT is recognized as provably terminal without false POTENTIAL_BRANCH_FALLTHROUGH', () => {
    const mainMod = makeModule(
      'Main_With_Terminal_Feiertag',
      `
SECTION Start
  IF date = Sys_HolidayList_RegionA THEN
    EXECUTE Feiertag
  END IF
  QUEUE TO SKILLSET Support_DE
`
    );
    const feiertagMod = makeModule(
      'Feiertag',
      `
SECTION Start
  GIVE RAN Feiertag_Ansage
  DISCONNECT
`
    );

    const ws = buildScriptWorkspace([mainMod, feiertagMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const mainScript = res.scripts.find((s) => s.cleanName === 'Main_With_Terminal_Feiertag')!;

    expect(mainScript).toBeDefined();
    expect(mainScript.yamlValidation.isValid).toBe(true);
    // Hydrated Feiertag task contains the real proven DISCONNECT from Feiertag.s
    const feiertagTask = mainScript.migrationGraph.tasks.find((t) => t.refId === 'Feiertag');
    expect(feiertagTask).toBeDefined();
    expect(feiertagTask!.steps.some((s) => s.kind === 'disconnect')).toBe(true);
    // Because terminality is proven from loaded Avaya source, NO false fallthrough finding!
    expect(
      mainScript.flowIR.findings.some((f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH')
    ).toBe(false);
    expect(mainScript.warnings.some((w) => w.code === 'POTENTIAL_BRANCH_FALLTHROUGH')).toBe(false);
  });

  it('Evidence-based terminality: loaded non-terminal Feiertag.s (audio only, no DISCONNECT) keeps fallthrough and emits POTENTIAL_BRANCH_FALLTHROUGH', () => {
    const mainMod = makeModule(
      'Main_With_NonTerminal_Feiertag',
      `
SECTION Start
  IF date = Sys_HolidayList_RegionA THEN
    EXECUTE Feiertag
  END IF
  QUEUE TO SKILLSET Support_DE
`
    );
    const feiertagMod = makeModule(
      'Feiertag',
      `
SECTION Start
  GIVE RAN Feiertag_Ansage
`
    );

    const ws = buildScriptWorkspace([mainMod, feiertagMod]);
    const res = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false },
    });
    const mainScript = res.scripts.find((s) => s.cleanName === 'Main_With_NonTerminal_Feiertag')!;

    expect(mainScript).toBeDefined();
    expect(mainScript.yamlValidation.isValid).toBe(true);
    const feiertagTask = mainScript.migrationGraph.tasks.find((t) => t.refId === 'Feiertag');
    expect(feiertagTask).toBeDefined();
    expect(feiertagTask!.steps.some((s) => s.kind === 'disconnect')).toBe(false);
    expect(
      mainScript.flowIR.findings.some((f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH')
    ).toBe(true);
    expect(mainScript.warnings.some((w) => w.code === 'POTENTIAL_BRANCH_FALLTHROUGH')).toBe(true);
    expect(mainScript.archyYaml).toContain('OFFENE MIGRATIONSFRAGE:');
    expect(mainScript.archyYaml).toContain('Kein disconnect erfunden');
  });

  it('sample_holiday_flow pattern: keeps schedule holiday + Sys_HolidayList_Region decision separate, omits getParticipantData, syncs multi-line comments between generateArchyYaml and renderArchyYamlFromFlowIR', () => {
    const sampleHolidayMod = makeModule(
      'sample_holiday_flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    GIVE RAN Begruessung
  ELSE
    GIVE RAN Geschlossen
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Subflow
  END IF
  EXECUTE Night_Check
  QUEUE TO SKILLSET Support_DE
`
    );

    const ws = buildScriptWorkspace([sampleHolidayMod]);
    const res = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false },
    });
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.archyYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(script.archyYaml).toContain('evaluateScheduleGroup:');
    expect(script.archyYaml).toContain('holiday:');
    expect(script.flowIR.findings.some((f) => f.code === 'VAR_USED_BEFORE_SET')).toBe(true);
    expect(script.flowIR.findings.some((f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH')).toBe(true);
    expect(script.flowIR.findings.some((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC')).toBe(true);

    // Direct FlowIR Archy renderer parity: keeps multi-line # OFFENE MIGRATIONSFRAGE comments and passes validateArchyYaml
    const directIrYaml = renderArchyYamlFromFlowIR(script.flowIR);
    expect(directIrYaml).toContain('# OFFENE MIGRATIONSFRAGE:');
    expect(directIrYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
    expect(directIrYaml).not.toContain('getParticipantData:');
    const directVal = validateArchyYaml(directIrYaml);
    expect(directVal.isValid).toBe(true);
    expect(directVal.errors).toHaveLength(0);
  });

  it('validateIR and validateArchyYaml detect DUPLICATE_VARIABLE_SCOPE, UNRESOLVED_TASK_REF, and DUPLICATE_HOLIDAY_LOGIC', () => {
    const irWithHardenedErrors: FlowIR = {
      meta: {
        flowId: 'Hardened_Check_Flow',
        sourceSystem: 'Avaya',
        targetSystem: 'Genesys',
        sourceScript: 'Hardened_Check_Flow.s',
        entryNodeId: 'n_start',
        language: 'de-de',
        version: '1.1',
      },
      variables: [
        {
          id: 'v_flow_hdx',
          name: 'HDX_Resp_cv',
          scope: 'flow',
          category: 'flow',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: 'HDX_Resp_cv' },
          sourceTrace: { script: 'Hardened_Check_Flow.s', lineStart: 1, lineEnd: 1 },
          usedByNodes: [],
        },
        {
          id: 'v_task_hdx',
          name: 'HDX_Resp_cv',
          scope: 'task',
          category: 'task',
          owner: 'CHECK_RESPONSE',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: 'HDX_Resp_cv' },
          sourceTrace: { script: 'Hardened_Check_Flow.s', lineStart: 2, lineEnd: 2 },
          usedByNodes: [],
        },
      ],
      nodes: [
        {
          id: 'n_start',
          kind: 'entry',
          name: 'Start',
          terminal: false,
          parameters: {},
          sourceTrace: { script: 'Hardened_Check_Flow.s', lineStart: 1, lineEnd: 1 },
        },
        {
          id: 'n_sched',
          kind: 'scheduleCheck',
          name: 'Schedule Check',
          terminal: false,
          parameters: { target: 'Main_Schedule_Group' },
          sourceTrace: { script: 'Hardened_Check_Flow.s', lineStart: 3, lineEnd: 3 },
        },
        {
          id: 'n_dec_hol',
          kind: 'decision',
          name: 'Holiday List Check',
          terminal: false,
          parameters: {},
          condition: { expr: 'GetCurrentDateTimeUtc() == Sys_HolidayList_RegionA' },
          sourceTrace: { script: 'Hardened_Check_Flow.s', lineStart: 5, lineEnd: 5 },
        },
        {
          id: 'n_broken_call',
          kind: 'invokeSubflow',
          name: 'Call Missing Task',
          terminal: false,
          parameters: { target: 'Missing_Task', targetTaskRefId: 'Missing_Task', unresolvedTaskRef: true },
          sourceTrace: { script: 'Hardened_Check_Flow.s', lineStart: 6, lineEnd: 6 },
        },
      ],
      transitions: [
        { from: 'n_start', to: 'n_sched', type: 'unconditional' },
        { from: 'n_sched', to: 'n_dec_hol', type: 'holiday' },
        { from: 'n_dec_hol', to: 'n_broken_call', type: 'whenTrue' },
        { from: 'n_dec_hol', to: 'n_broken_call', type: 'whenFalse' },
      ],
      dependencies: { subflows: [], commonModules: [], dataActions: [] },
      findings: [],
      renderingHints: {
        genesys: { preferReusableTasks: true, preferDecisionNodes: true, avoidGotoStyleSections: true },
      },
    };

    const irRes = validateIR(irWithHardenedErrors);
    const irCodes = new Set(irRes.findings.map((f) => f.code));
    expect(irCodes.has('DUPLICATE_VARIABLE_SCOPE')).toBe(true);
    expect(irCodes.has('UNRESOLVED_TASK_REF')).toBe(true);
    expect(irCodes.has('DUPLICATE_HOLIDAY_LOGIC')).toBe(true);

    const dupScopeYaml = [
      'inboundCall:',
      '  name: Dup_Scope_Flow',
      '  defaultLanguage: de-de',
      '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
      '  variables:',
      '    - stringVariable:',
      '        name: HDX_Resp_cv',
      '        initialValue:',
      '          lit: ""',
      '  tasks:',
      '    - task:',
      '        name: Main_Task',
      '        refId: Main_Task',
      '        variables:',
      '          - stringVariable:',
      '              name: HDX_Resp_cv',
      '              initialValue:',
      '                lit: ""',
      '        actions:',
      '          - disconnect:',
      '              name: "End Call"',
    ].join('\n');

    const yamlRes = validateArchyYaml(dupScopeYaml);
    expect(yamlRes.isValid).toBe(true);
    expect(yamlRes.warnings.some((w) => w.code === 'DUPLICATE_VARIABLE_SCOPE')).toBe(true);
  });

  it('insurance_service_hotline golden regression (strict honest default): 0 schema errors, verbatim date comparison, stacked ordered comments, scoped fallthrough on Holiday_Service_Message only, and clean unloaded subtasks', () => {
    const hotlineMod = makeModule(
      'insurance_service_hotline',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Notice
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  EXECUTE Core_Service_Routing
  EXECUTE Night_Service_Check
  GIVE RAN Welcome_Message
  GIVE RAN Transfer_Message
  QUEUE TO SKILLSET INSURANCE_SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([hotlineMod]);
    const strictRes = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false },
    });
    const script = strictRes.scripts[0];

    expect(strictRes.compatibilityStubMode).toBe(false);
    expect(script).toBeDefined();
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);

    // 1. Verbatim temporal expression & zero fabricated getParticipantData
    expect(script.archyYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
    expect(script.archyYaml).not.toContain('getParticipantData:');

    // 2. Stacked deterministic # OFFENE MIGRATIONSFRAGE comments on the holiday decision
    const idxVar = script.archyYaml.indexOf('Source for "Flow.Sys_HolidayList_Region"');
    const idxDup = script.archyYaml.indexOf('Moegliche doppelte Feiertagslogik');
    const idxDate = script.archyYaml.indexOf(
      'Expression "GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region"'
    );
    expect(idxVar).toBeGreaterThan(-1);
    expect(idxDup).toBeGreaterThan(idxVar);
    expect(idxDate).toBeGreaterThan(idxDup);
    expect(script.archyYaml).toContain('manual normalization');

    // 3. FlowIR findings & category metadata
    const varFinding = script.flowIR.findings.find(
      (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_Region'
    );
    const dupFinding = script.flowIR.findings.find((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC');
    const dateFinding = script.flowIR.findings.find(
      (f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW'
    );
    expect(varFinding?.category).toBe('provenance');
    expect(varFinding?.requiresBusinessReview).toBe(true);
    expect(dupFinding?.category).toBe('holiday_logic');
    expect(dupFinding?.requiresBusinessReview).toBe(true);
    expect(dateFinding?.category).toBe('expression_review');
    expect(dateFinding?.requiresBusinessReview).toBe(true);

    // 4. Scoped fallthrough: ONLY Holiday_Service_Message triggers POTENTIAL_BRANCH_FALLTHROUGH
    const fallthroughFindings = script.flowIR.findings.filter(
      (f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH'
    );
    expect(fallthroughFindings).toHaveLength(1);
    expect(fallthroughFindings[0].message).toContain('nach "Holiday_Service_Message"');
    expect(fallthroughFindings[0].message).not.toContain('nach "Special_Event_Handling"');
    expect(fallthroughFindings[0].message).not.toContain('nach "Night_Service_Check"');

    // 5. Minimal honest unloaded-task rendering (no comment above - task:, single Legacy source comment, no disconnect)
    for (const taskRef of [
      'Special_Event_Handling',
      'Holiday_Service_Message',
      'Night_Service_Check',
    ]) {
      const taskObj = script.migrationGraph.tasks.find((t) => t.refId === taskRef);
      expect(taskObj).toBeDefined();
      expect(taskObj!.yamlComment).toBeUndefined();
      expect(taskObj!.steps).toHaveLength(1);
      expect(taskObj!.steps[0].kind).toBe('callCommonModule');
      expect(taskObj!.steps.some((s) => s.kind === 'disconnect')).toBe(false);
    }
    expect(script.archyYaml).toContain(
      '# OFFENE MIGRATIONSFRAGE: Legacy source for this module is not loaded.'
    );
    expect(script.archyYaml).not.toMatch(/# OFFENE MIGRATIONSFRAGE:[^\n]*\n\s+- task:/);
  });

  it('insurance_service_hotline in compatibilityStubMode: synthesizes getParticipantData ONLY for Sys_HolidayList_Region and preserves DATE_COMPARISON_SEMANTIC_REVIEW and parallel holiday logic', () => {
    const hotlineMod = makeModule(
      'insurance_service_hotline',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Notice
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  EXECUTE Night_Service_Check
  QUEUE TO SKILLSET INSURANCE_SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([hotlineMod]);
    const stubRes = translateAvayaWorkspaceToGenesys(ws, { compatibilityStubMode: true });
    const script = stubRes.scripts[0];

    expect(stubRes.compatibilityStubMode).toBe(true);
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.archyYaml).toContain('getParticipantData:');
    expect(script.archyYaml).toContain('Get Participant Data Sys_HolidayList_Region');
    expect(script.archyYaml).not.toContain('Get Participant Data date');
    expect(script.archyYaml).toContain('KOMPATIBILITAETS-STUB (OPT-IN)');
    expect(script.archyYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
    expect(
      script.flowIR.findings.some((f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW')
    ).toBe(true);
    expect(script.flowIR.findings.some((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC')).toBe(true);
  });

  it('Dual-renderer parity: generateArchyYaml and renderArchyYamlFromFlowIR produce consistent comments, verbatim date expressions, and valid Archy YAML for insurance_service_hotline', () => {
    const hotlineMod = makeModule(
      'insurance_service_hotline',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Notice
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  EXECUTE Night_Service_Check
  QUEUE TO SKILLSET INSURANCE_SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([hotlineMod]);
    const script = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false },
    }).scripts[0];
    const directIrYaml = renderArchyYamlFromFlowIR(script.flowIR);

    expect(validateArchyYaml(script.archyYaml).isValid).toBe(true);
    expect(validateArchyYaml(directIrYaml).isValid).toBe(true);

    for (const yamlText of [script.archyYaml, directIrYaml]) {
      expect(yamlText).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
      expect(yamlText).not.toContain('getParticipantData:');
      expect(yamlText).toContain('evaluateScheduleGroup:');
      expect(yamlText).toContain('holiday:');
      expect(yamlText).toContain(
        '# OFFENE MIGRATIONSFRAGE: Legacy source for this module is not loaded.'
      );
      const iVar = yamlText.indexOf('Source for "Flow.Sys_HolidayList_Region"');
      const iDup = yamlText.indexOf('Moegliche doppelte Feiertagslogik');
      const iDate = yamlText.indexOf(
        'Expression "GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region"'
      );
      expect(iVar).toBeGreaterThan(-1);
      expect(iDup).toBeGreaterThan(iVar);
      expect(iDate).toBeGreaterThan(iDup);
    }
  });

  it('evaluateScheduleGroup closed branch non-terminal subtask emits POTENTIAL_BRANCH_FALLTHROUGH without inventing disconnect, while open branch does not', () => {
    const schedMod = makeModule(
      'Schedule_Closed_Fallthrough',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Open_Sub
  ELSE
    EXECUTE Closed_Sub
  END IF
  QUEUE TO SKILLSET Main_Queue
`
    );

    const ws = buildScriptWorkspace([schedMod]);
    const script = translateAvayaWorkspaceToGenesys(ws).scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    const fallthroughs = script.flowIR.findings.filter(
      (f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH'
    );
    expect(fallthroughs.some((f) => f.message.includes('Closed_Sub'))).toBe(true);
    expect(fallthroughs.some((f) => f.message.includes('Open_Sub'))).toBe(false);

    const closedTask = script.migrationGraph.tasks.find((t) => t.refId === 'Closed_Sub');
    expect(closedTask).toBeDefined();
    expect(closedTask!.steps.some((s) => s.kind === 'disconnect')).toBe(false);
  });

  it('verifyFlowIRCommentParity enforces 1:1 synchronization between node findings and YAML annotations in both strict and stub modes', () => {
    const hotlineMod = makeModule(
      'insurance_service_hotline',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Notice
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  EXECUTE Night_Service_Check
  QUEUE TO SKILLSET INSURANCE_SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([hotlineMod]);
    const strictScript = translateAvayaWorkspaceToGenesys(ws, {
      compatibilityStubMode: false,
    }).scripts[0];
    const stubScript = translateAvayaWorkspaceToGenesys(ws, {
      compatibilityStubMode: true,
    }).scripts[0];

    const strictParity = verifyFlowIRCommentParity(strictScript.flowIR);
    expect(strictParity.isSynchronized).toBe(true);
    expect(strictParity.missingNodeFindings).toHaveLength(0);
    expect(strictScript.irValidation.commentParityOk).toBe(true);

    const stubParity = verifyFlowIRCommentParity(stubScript.flowIR);
    expect(stubParity.isSynchronized).toBe(true);
    expect(stubParity.missingNodeFindings).toHaveLength(0);
    expect(stubScript.irValidation.commentParityOk).toBe(true);
  });

  it('validateIR directly detects DATE_COMPARISON_SEMANTIC_REVIEW on temporal vs list comparison and ignores ordinary string comparisons', () => {
    const makeDecisionIr = (expr: string, varName: string): FlowIR => ({
      meta: {
        flowId: 'Date_Review_Check',
        sourceSystem: 'Avaya',
        targetSystem: 'Genesys',
        sourceScript: 'Date_Review_Check.s',
        entryNodeId: 'n_start',
        language: 'de-de',
        version: '1.1',
      },
      variables: [
        {
          id: `v_${varName}`,
          name: varName,
          scope: 'flow',
          category: 'flow',
          type: 'string',
          initialValue: '',
          source: { origin: 'avaya', originalName: varName },
          sourceTrace: { script: 'Date_Review_Check.s', lineStart: 1, lineEnd: 1 },
          usedByNodes: ['n_dec'],
        },
      ],
      nodes: [
        {
          id: 'n_start',
          kind: 'entry',
          name: 'Start',
          terminal: false,
          parameters: {},
          sourceTrace: { script: 'Date_Review_Check.s', lineStart: 1, lineEnd: 1 },
        },
        {
          id: 'n_dec',
          kind: 'decision',
          name: 'Check Condition',
          terminal: false,
          parameters: {},
          condition: { expr },
          sourceTrace: { script: 'Date_Review_Check.s', lineStart: 2, lineEnd: 2 },
        },
        {
          id: 'n_yes',
          kind: 'disconnect',
          name: 'End Yes',
          terminal: true,
          parameters: {},
          sourceTrace: { script: 'Date_Review_Check.s', lineStart: 3, lineEnd: 3 },
        },
        {
          id: 'n_no',
          kind: 'disconnect',
          name: 'End No',
          terminal: true,
          parameters: {},
          sourceTrace: { script: 'Date_Review_Check.s', lineStart: 4, lineEnd: 4 },
        },
      ],
      transitions: [
        { from: 'n_start', to: 'n_dec', type: 'unconditional' },
        { from: 'n_dec', to: 'n_yes', type: 'whenTrue' },
        { from: 'n_dec', to: 'n_no', type: 'whenFalse' },
      ],
      dependencies: { subflows: [], commonModules: [], dataActions: [] },
      findings: [],
      renderingHints: {
        genesys: { preferReusableTasks: true, preferDecisionNodes: true, avoidGotoStyleSections: true },
      },
    });

    const temporalVal = validateIR(
      makeDecisionIr('GetCurrentDateTimeUtc() == Sys_HolidayList_Region', 'Sys_HolidayList_Region')
    );
    const temporalFinding = temporalVal.findings.find(
      (f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW'
    );
    expect(temporalFinding).toBeDefined();
    expect(temporalFinding?.severity).toBe('WARN');
    expect(temporalFinding?.category).toBe('expression_review');
    expect(temporalFinding?.requiresBusinessReview).toBe(true);

    const normalVal = validateIR(makeDecisionIr('regionCode == "REG_A"', 'regionCode'));
    expect(
      normalVal.findings.some((f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW')
    ).toBe(false);
  });

  it('generic_service_flow golden regression (Strict Honest Mode): validates warningClass separation, verbatim date expression, scoped fallthrough, and clean subtasks', () => {
    const genericFlow = makeModule(
      'generic_service_flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Message
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  EXECUTE Core_Service_Routing
  EXECUTE Night_Service_Check
  GIVE RAN Service_Welcome
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([genericFlow]);
    const strictRes = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false },
    });
    const script = strictRes.scripts[0];

    expect(strictRes.compatibilityStubMode).toBe(false);
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);
    expect(script.archyYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(script.archyYaml).toContain(
      'Preserved verbatim for auditability, but likely requires manual normalization (date format, timezone, or Data Table lookup) before productive Architect import.'
    );

    // Tiered warningClass verification
    const varFinding = script.flowIR.findings.find(
      (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_Region'
    );
    const dupFinding = script.flowIR.findings.find((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC');
    const dateFinding = script.flowIR.findings.find(
      (f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW'
    );
    const fallthroughFindings = script.flowIR.findings.filter(
      (f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH'
    );

    expect(varFinding?.warningClass).toBe('actionable_migration');
    expect(dupFinding?.warningClass).toBe('semantic_review');
    expect(dateFinding?.warningClass).toBe('semantic_review');
    expect(fallthroughFindings).toHaveLength(1);
    expect(fallthroughFindings[0].warningClass).toBe('actionable_migration');
    expect(fallthroughFindings[0].message).toContain('nach "Holiday_Service_Message"');
    expect(fallthroughFindings[0].message).not.toContain('nach "Special_Event_Handling"');
    expect(fallthroughFindings[0].message).not.toContain('nach "Night_Service_Check"');
  });

  it('Two-phase WAIT audit classifies active reachable WAIT as WAIT_UNMAPPED_ACTIVE_PATH and pruned/unreachable WAIT as WAIT_SOURCE_ONLY_HINT', () => {
    const activeWaitMod = makeModule(
      'Active_Wait_Flow',
      `
SECTION Start
  GIVE RAN Greeting_Prompt
  WAIT 15
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const activeScript = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([activeWaitMod])).scripts[0];
    expect(activeScript.yamlValidation.isValid).toBe(true);
    expect(activeScript.archyYaml).not.toMatch(/^\s*-\s+delay:/m);
    expect(activeScript.archyYaml).toContain('# GENESYS-REGEL');
    expect(activeScript.inQueueArchyYaml).toContain('inqueueCall:');
    expect(activeScript.inQueueArchyYaml).toContain('holdMusic:');
    expect(activeScript.warnings.some((w) => w.code === 'WAIT_UNMAPPED_ACTIVE_PATH')).toBe(true);
    const activeWaitIr = activeScript.flowIR.findings.find(
      (f) => f.code === 'WAIT_UNMAPPED_ACTIVE_PATH'
    );
    expect(activeWaitIr?.severity).toBe('WARN');
    expect(activeWaitIr?.warningClass).toBe('actionable_migration');
    expect(activeWaitIr?.category).toBe('wait_hint');
    expect(activeScript.irValidation.commentParityOk).toBe(true);

    // Dead-path WAIT (after DISCONNECT) + unreachable orphan section WAIT -> source_hint only (no YAML comments)!
    const deadWaitMod = makeModule(
      'Pruned_Wait_Flow',
      `
SECTION Start
  GIVE RAN Service_Welcome
  DISCONNECT
  WAIT 15
SECTION Legacy_Orphan_Section
  WAIT 20
  DISCONNECT
`
    );

    const deadScript = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([deadWaitMod])).scripts[0];
    expect(deadScript.yamlValidation.isValid).toBe(true);
    expect(deadScript.archyYaml).not.toContain('delay:');
    expect(deadScript.archyYaml).not.toContain('WAIT');
    expect(deadScript.warnings.some((w) => w.code === 'WAIT_UNMAPPED_ACTIVE_PATH')).toBe(false);
    expect(deadScript.warnings.some((w) => w.code === 'IN_QUEUE_FLOW_REQUIRED')).toBe(false);

    const sourceOnlyHints = deadScript.flowIR.findings.filter(
      (f) => f.code === 'WAIT_SOURCE_ONLY_HINT'
    );
    expect(sourceOnlyHints.length).toBe(2);
    for (const sh of sourceOnlyHints) {
      expect(sh.severity).toBe('INFO');
      expect(sh.warningClass).toBe('source_hint');
      expect(sh.category).toBe('wait_hint');
      expect(sh.requiresBusinessReview).toBe(false);
    }

    // Active non-numeric unmapped WAIT emits WAIT_UNMAPPED_ACTIVE_PATH without inventing delay node
    const unmappedActiveMod = makeModule(
      'Unmapped_Active_Wait_Flow',
      `
SECTION Start
  GIVE RAN Service_Welcome
  WAIT LV_CustomDelay
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );
    const unmappedActiveScript = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([unmappedActiveMod])
    ).scripts[0];
    expect(unmappedActiveScript.archyYaml).not.toContain('delay:');
    expect(
      unmappedActiveScript.flowIR.findings.some((f) => f.code === 'WAIT_UNMAPPED_ACTIVE_PATH')
    ).toBe(true);

    // Dead unmapped WAIT inside a terminated sub-branch of an otherwise ACTIVE surviving section -> source_hint (not active!)
    const deadSubBranchMod = makeModule(
      'Dead_SubBranch_Wait_Flow',
      `
ASSIGN "1" TO gv_flag
SECTION Start
  IF gv_flag = "1" THEN
    DISCONNECT
    WAIT LV_DeadMultiBranchWait
  ELSE
    IF gv_flag = "2" THEN DISCONNECT; WAIT LV_DeadInlineWait
    QUEUE TO SKILLSET SERVICE_QUEUE
  END IF
`
    );
    const deadSubBranchScript = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([deadSubBranchMod])
    ).scripts[0];
    expect(deadSubBranchScript.archyYaml).not.toContain('delay:');
    expect(deadSubBranchScript.archyYaml).not.toContain('OFFENE MIGRATIONSFRAGE');
    expect(
      deadSubBranchScript.warnings.some((w) => w.code === 'WAIT_UNMAPPED_ACTIVE_PATH')
    ).toBe(false);
    const deadBranchHints = deadSubBranchScript.flowIR.findings.filter(
      (f) => f.code === 'WAIT_SOURCE_ONLY_HINT'
    );
    expect(deadBranchHints.length).toBe(2);
    expect(deadBranchHints.every((f) => f.warningClass === 'source_hint')).toBe(true);
    expect(
      deadSubBranchScript.genesysView.annahmenUndOffenePunkte.some((l) =>
        l.includes('WAIT_SOURCE_ONLY_HINT · source_hint')
      )
    ).toBe(true);

    // Active unmapped WAIT inside an empty branch (no delay node rendered, yet branch survives in reachable Genesys graph) -> WAIT_UNMAPPED_ACTIVE_PATH
    const activeEmptyBranchMod = makeModule(
      'Active_Empty_Branch_Wait_Flow',
      `
ASSIGN "1" TO gv_flag
SECTION Start
  IF gv_flag = "1" THEN
    WAIT LV_HoldBranchWait
  ELSE
    QUEUE TO SKILLSET SERVICE_QUEUE
  END IF
`
    );
    const activeEmptyBranchScript = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([activeEmptyBranchMod])
    ).scripts[0];
    expect(activeEmptyBranchScript.archyYaml).not.toContain('delay:');
    expect(
      activeEmptyBranchScript.flowIR.findings.some(
        (f) => f.code === 'WAIT_UNMAPPED_ACTIVE_PATH' && f.warningClass === 'actionable_migration'
      )
    ).toBe(true);
  });

  it('Genesys Mermaid renders dashed Fallthrough rejoin edge ONLY for unproven branch calls (Holiday_Service_Message -> Core_Service_Routing)', () => {
    const genericFlow = makeModule(
      'generic_service_flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Message
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  EXECUTE Core_Service_Routing
  EXECUTE Night_Service_Check
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const script = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([genericFlow]), {
      resolvedTargetConfig: { enabled: false },
    }).scripts[0];
    const mmd = script.genesysMermaid;

    expect(mmd).toContain('-.->|"Fallthrough (unproven terminality)"|');
    expect(mmd).toContain('Call Task: Holiday_Service_Message | Unproven Terminality -> Continues');
    expect(mmd).toContain('classDef gcFallthrough');
    expect(mmd).toContain('[Unproven Var / Duplicate Holiday / Date Review]');

    // Special_Event_Handling & Night_Service_Check must NOT get fallthrough markers
    expect(mmd).not.toContain(
      'Call Task: Special_Event_Handling | Unproven Terminality -> Continues'
    );
    expect(mmd).not.toContain(
      'Call Task: Night_Service_Check | Unproven Terminality -> Continues'
    );
  });

  it('classifyFlowIRFinding and dual-mode reports separate all four warningClass tiers consistently', () => {
    expect(classifyFlowIRFinding('VAR_USED_BEFORE_SET').warningClass).toBe('actionable_migration');
    expect(classifyFlowIRFinding('POTENTIAL_BRANCH_FALLTHROUGH').warningClass).toBe(
      'actionable_migration'
    );
    expect(classifyFlowIRFinding('WAIT_UNMAPPED_ACTIVE_PATH').warningClass).toBe(
      'actionable_migration'
    );
    expect(classifyFlowIRFinding('DATE_COMPARISON_SEMANTIC_REVIEW').warningClass).toBe(
      'semantic_review'
    );
    expect(classifyFlowIRFinding('DUPLICATE_HOLIDAY_LOGIC').warningClass).toBe('semantic_review');
    expect(classifyFlowIRFinding('WAIT_SOURCE_ONLY_HINT').warningClass).toBe('source_hint');
    expect(normalizeWarningClass('source_only_hint')).toBe('source_hint');
    expect(classifyFlowIRFinding('UNREACHABLE_TASK_PRUNED').warningClass).toBe(
      'informational_cleanup'
    );
    expect(classifyFlowIRFinding('DUPLICATE_VARIABLE_SCOPE').warningClass).toBe(
      'informational_cleanup'
    );

    const mod = makeModule(
      'Triage_Flow',
      `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Service_Message
  END IF
  QUEUE TO SKILLSET SERVICE_QUEUE
SECTION Unused_Section
  WAIT 15
  DISCONNECT
`
    );
    const script = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([mod])).scripts[0];
    expect(script.genesysView.kurzfazit).toContain('Open Review Signals');
    expect(script.genesysView.kurzfazit).toContain('Hints/Cleanup');
    expect(script.avayaView.kurzfazit).toContain('Open Review Signals');
    expect(script.avayaView.annahmenUndOffenePunkte.some((l) => l.includes('WAIT_SOURCE_ONLY_HINT'))).toBe(true);
  });

  it('v1.7.0 Strict Holiday Review: preserves verbatim comparison and review findings when resolvedTargetConfig.enabled is false', () => {
    const genericFlow = makeModule(
      'generic_service_flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Message
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Subflow
  END IF
  EXECUTE Core_Routing
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([genericFlow]);
    const disabledRes = translateAvayaWorkspaceToGenesys(ws, {
      resolvedTargetConfig: { enabled: false, holidayLookupTarget: 'dataAction' },
    });

    expect(disabledRes.schemaVersion).toBe('1.7.1');
    expect(disabledRes.resolvedTargetMode).toBe(false);
    const script = disabledRes.scripts[0];
    expect(script.archyYaml).toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');
    expect(script.archyYaml).not.toContain('IsExternalHolidayToday');
    expect(script.archyYaml).not.toContain('CheckHolidayByDate');
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_Region'
      )
    ).toBe(true);
    expect(
      script.flowIR.findings.some((f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW')
    ).toBe(true);
    expect(
      script.flowIR.findings.some((f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH')
    ).toBe(true);
    expect(script.flowIR.findings.some((f) => f.code === 'HOLIDAY_LOOKUP_RESOLVED')).toBe(false);
  });

  it('v1.7.0 Holiday DB: Guarded Standard (default Data Action): activates automatically when config is omitted, renders Holiday_Service / CheckHolidayByDate -> Flow.IsExternalHolidayToday, explicit fail-open false on failure/timeout, terminal holiday branch, zero provenance review comments, and conditional pruning of unreachable Holiday_Subflow', () => {
    const genericFlow = makeModule(
      'generic_service_flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Message
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Subflow
  END IF
  EXECUTE Core_Routing
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    // Omitting resolvedTargetConfig activates Holiday DB: Guarded Standard automatically
    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([genericFlow]));
    const script = res.scripts[0];

    expect(res.schemaVersion).toBe('1.7.1');
    expect(res.resolvedTargetMode).toBe(true);
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);
    expect(script.irValidation.isValid).toBe(true);
    expect(script.irValidation.commentParityOk).toBe(true);

    // Data Action default: Holiday_Service / CheckHolidayByDate -> typed boolean Flow.IsExternalHolidayToday
    expect(script.archyYaml).toContain('- callDataAction:');
    expect(script.archyYaml).toContain('category: "Holiday_Service"');
    expect(script.archyYaml).toContain('dataAction: "CheckHolidayByDate"');
    expect(script.archyYaml).toContain('name: "currentDate"');
    expect(script.archyYaml).toContain('SubString(ToString(GetCurrentDateTimeUtc()), 0, 10)');
    expect(script.archyYaml).toContain('name: "holidayListKey"');
    expect(script.archyYaml).toContain('name: "isHoliday"');
    expect(script.archyYaml).toContain('variable: Flow.IsExternalHolidayToday');
    expect(script.archyYaml).toContain('exp: "Flow.IsExternalHolidayToday == true"');
    expect(script.archyYaml).not.toContain('GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region');

    // Explicit fail-open on failure & timeout: updateData setting Flow.IsExternalHolidayToday = false, no error disconnect
    expect(script.archyYaml).toMatch(
      /failure:\s*\n\s*actions:\s*\n\s*- updateData:[\s\S]*?variable: Flow\.IsExternalHolidayToday[\s\S]*?lit: false/
    );
    expect(script.archyYaml).toMatch(
      /timeout:\s*\n\s*actions:\s*\n\s*- updateData:[\s\S]*?variable: Flow\.IsExternalHolidayToday[\s\S]*?lit: false/
    );
    expect(script.archyYaml).not.toContain('Disconnect (ExternalHoliday Failure)');
    expect(script.archyYaml).not.toContain('Disconnect (ExternalHoliday Timeout)');

    // Resolved holiday-DB cases emit zero source-provenance review comments in final YAML
    expect(script.archyYaml).not.toContain('Source for "Flow.Sys_HolidayList_Region"');
    expect(script.archyYaml).not.toContain('DATE_COMPARISON_SEMANTIC_REVIEW');

    // Superseded Sys_HolidayList_Region pruned from flow variables; IsExternalHolidayToday declared boolean
    const boolVar = script.flowIR.variables.find((v) => v.name === 'IsExternalHolidayToday');
    expect(boolVar).toBeDefined();
    expect(boolVar?.type).toBe('boolean');
    expect(boolVar?.provenance).toBe('resolved_external_lookup');
    expect(script.flowIR.variables.some((v) => v.name === 'Sys_HolidayList_Region')).toBe(false);

    // Unloaded Holiday_Subflow replaced by terminal playAudio + disconnect and pruned because unreachable
    expect(script.archyYaml).not.toContain('refId: Holiday_Subflow');
    expect(script.migrationGraph.diagnostics.replacedHolidaySubflows).toContain('Holiday_Subflow');
    const resolvedDisconnect = script.flowIR.nodes.find(
      (n) => n.kind === 'disconnect' && n.terminalityEvidence === 'resolved_business_policy'
    );
    expect(resolvedDisconnect).toBeDefined();

    // Interim warnings retired for resolved pattern; HOLIDAY_LOOKUP_RESOLVED INFO + DUPLICATE_HOLIDAY_LOGIC consolidation guidance active
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_Region'
      )
    ).toBe(false);
    expect(
      script.flowIR.findings.some((f) => f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW')
    ).toBe(false);
    expect(
      script.flowIR.findings.some((f) => f.code === 'POTENTIAL_BRANCH_FALLTHROUGH')
    ).toBe(false);

    const resolvedFinding = script.flowIR.findings.find(
      (f) => f.code === 'HOLIDAY_LOOKUP_RESOLVED'
    );
    expect(resolvedFinding).toBeDefined();
    expect(resolvedFinding?.severity).toBe('INFO');
    expect(resolvedFinding?.warningClass).toBe('informational_cleanup');
    expect(resolvedFinding?.requiresBusinessReview).toBe(false);

    // Parallel schedule-group holiday + resolved external holiday DB both preserved & consolidation-first guidance emitted
    const dupFinding = script.flowIR.findings.find((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC');
    expect(dupFinding).toBeDefined();
    expect(dupFinding?.warningClass).toBe('semantic_review');
    expect(dupFinding?.message).toContain('Single Source of Truth');
    expect(script.archyYaml).toContain('CONSOLIDATION REVIEW:');

    // Mermaid reflects resolved lookup, External Holiday DB / Consolidation Review badges, and zero fallthrough edge
    expect(script.genesysMermaid).toContain('Data Action: External Holiday DB');
    expect(script.genesysMermaid).toContain('[External Holiday DB / Consolidation Review]');
    expect(script.genesysMermaid).not.toContain('Fallthrough (unproven terminality)');
    expect(script.genesysMermaid).not.toContain('Call Task: Holiday_Subflow');

    // Dual-renderer parity: renderArchyYamlFromFlowIR must also produce schema-valid Archy YAML
    const irYaml = renderArchyYamlFromFlowIR(script.flowIR);
    const irYamlVal = validateArchyYaml(irYaml);
    expect(irYamlVal.isValid).toBe(true);
    expect(irYamlVal.errors).toHaveLength(0);
    expect(irYaml).toContain('- callDataAction:');
    expect(irYaml).toContain('category: "Holiday_Service"');
    expect(irYaml).toContain('dataAction: "CheckHolidayByDate"');
    expect(irYaml).toContain('Flow.IsExternalHolidayToday == true');
  });

  it('v1.7.0 Data Table override: renders callDataTableLookup with boolean found/notFound branches and valid dual-renderer parity', () => {
    const flowMod = makeModule(
      'regional_holiday_datatable_flow',
      `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Subflow
  END IF
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([flowMod]), {
      resolvedTargetConfig: {
        enabled: true,
        holidayLookupTarget: 'dataTable',
        defaultHolidayDataTableName: 'Regional_Holiday_Calendar',
      },
    });
    const script = res.scripts[0];

    expect(res.resolvedTargetMode).toBe(true);
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);
    expect(script.irValidation.isValid).toBe(true);
    expect(script.irValidation.commentParityOk).toBe(true);
    expect(script.flowIR.meta.holidayLookupTarget).toBe('dataTable');

    expect(script.archyYaml).toContain('- callDataTableLookup:');
    expect(script.archyYaml).toContain('name: "Regional_Holiday_Calendar"');
    expect(script.archyYaml).toContain('lit: true');
    expect(script.archyYaml).toContain('lit: false');
    expect(script.archyYaml).toContain('exp: "Flow.IsExternalHolidayToday == true"');
    expect(script.archyYaml).not.toContain('- callDataAction:');
    expect(script.flowIR.findings.some((f) => f.code === 'DUPLICATE_HOLIDAY_LOGIC')).toBe(false);
    expect(script.flowIR.findings.some((f) => f.code === 'HOLIDAY_LOOKUP_RESOLVED')).toBe(true);

    const irYaml = renderArchyYamlFromFlowIR(script.flowIR);
    const irYamlVal = validateArchyYaml(irYaml);
    expect(irYamlVal.isValid).toBe(true);
    expect(irYamlVal.errors).toHaveLength(0);
    expect(irYaml).toContain('- callDataTableLookup:');
    expect(irYaml).toContain('- boolean:');
  });

  it('v1.7.0 Per-Variable Mapping Override: resolves ONLY mapped holiday variable while keeping unproven non-holiday variables in Strict Holiday Review', () => {
    const mixedMod = makeModule(
      'mixed_strict_and_mapped_flow',
      `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Subflow
  END IF
  IF Unproven_VipFlag = "1" THEN
    QUEUE TO SKILLSET VIP_QUEUE
  END IF
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([mixedMod]), {
      resolvedTargetConfig: {
        enabled: false,
        variableMappings: {
          Sys_HolidayList_Region: {
            enabled: true,
            lookupTarget: 'dataAction',
            actionName: 'Lookup_Regional_Holiday_DB',
          },
        },
      },
    });
    const script = res.scripts[0];

    expect(res.resolvedTargetMode).toBe(true);
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.irValidation.isValid).toBe(true);
    expect(script.irValidation.commentParityOk).toBe(true);

    // Mapped holiday variable resolved via Data Action -> boolean flag
    expect(script.archyYaml).toContain('dataAction: "Lookup_Regional_Holiday_DB"');
    expect(script.archyYaml).toContain('Flow.IsExternalHolidayToday == true');
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_Region'
      )
    ).toBe(false);
    expect(script.flowIR.findings.some((f) => f.code === 'HOLIDAY_LOOKUP_RESOLVED')).toBe(true);

    // Unproven non-holiday variable stays strictly honest (no invented getParticipantData / lookup)
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Unproven_VipFlag'
      )
    ).toBe(true);
  });

  it('v1.7.0 Negative Regression Guard: under Holiday DB: Guarded Standard default, non-holiday unresolved variables and non-temporal holiday flags are NEVER auto-converted into lookups', () => {
    const nonHolidayMod = makeModule(
      'non_holiday_guard_flow',
      `
SECTION Start
  IF Unproven_VipFlag = "1" THEN
    QUEUE TO SKILLSET VIP_QUEUE
  END IF
  IF Caller_Blacklist_Flag_cv = "1" THEN
    DISCONNECT
  END IF
  IF Sys_HolidayList_Region = "ACTIVE" THEN
    GIVE RAN Holiday_Info
  END IF
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    // Default call = Holiday DB: Guarded Standard active
    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([nonHolidayMod]));
    const script = res.scripts[0];

    expect(res.schemaVersion).toBe('1.7.1');
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.yamlValidation.errors).toHaveLength(0);

    // Zero synthetic Data Action, zero Data Table Lookup, zero getParticipantData, zero IsExternalHolidayToday!
    expect(script.archyYaml).not.toContain('- callDataAction:');
    expect(script.archyYaml).not.toContain('- callDataTableLookup:');
    expect(script.archyYaml).not.toContain('getParticipantData:');
    expect(script.archyYaml).not.toContain('IsExternalHolidayToday');
    expect(script.flowIR.findings.some((f) => f.code === 'HOLIDAY_LOOKUP_RESOLVED')).toBe(false);

    // All three unresolved variables remain in honest review (VAR_USED_BEFORE_SET)
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Unproven_VipFlag'
      )
    ).toBe(true);
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Caller_Blacklist_Flag_cv'
      )
    ).toBe(true);
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'VAR_USED_BEFORE_SET' && f.variableName === 'Sys_HolidayList_Region'
      )
    ).toBe(true);
  });

  it('v1.7.0 Reachability Cleanup Guard: retains legacy Feiertag task when still called from another active branch, removes it only when fully unreachable', () => {
    const sharedFeiertagMod = makeModule(
      'shared_feiertag_flow',
      `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Feiertag
  END IF
  IF Manual_Holiday_Override = "1" THEN
    EXECUTE Feiertag
  END IF
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const sharedScript = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([sharedFeiertagMod])
    ).scripts[0];

    expect(sharedScript.yamlValidation.isValid).toBe(true);
    expect(sharedScript.archyYaml).toContain('category: "Holiday_Service"');
    expect(sharedScript.archyYaml).toContain('dataAction: "CheckHolidayByDate"');
    // Still referenced by Manual_Holiday_Override branch -> Feiertag task MUST be retained!
    expect(sharedScript.archyYaml).toContain('refId: Feiertag');

    const exclusiveFeiertagMod = makeModule(
      'exclusive_feiertag_flow',
      `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Feiertag
  END IF
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const exclusiveScript = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([exclusiveFeiertagMod])
    ).scripts[0];

    expect(exclusiveScript.yamlValidation.isValid).toBe(true);
    expect(exclusiveScript.archyYaml).toContain('category: "Holiday_Service"');
    expect(exclusiveScript.archyYaml).toContain('dataAction: "CheckHolidayByDate"');
    // Zero remaining incoming callers -> Feiertag task MUST be removed!
    expect(exclusiveScript.archyYaml).not.toContain('refId: Feiertag');
  });

  it('Version-Free YAML Comment Guard: generated Archy YAML comments never contain app or release version numbers across all modes and both renderers', () => {
    const flowMod = makeModule(
      'generic_service_flow',
      `
SECTION Start
  IF TIME OF DAY 08:00..18:00 THEN
    EXECUTE Special_Event_Handling
  ELSE
    GIVE RAN Closed_Message
    DISCONNECT
  END IF
  IF date = Sys_HolidayList_Region THEN
    EXECUTE Holiday_Subflow
  END IF
  EXECUTE Core_Routing
  QUEUE TO SKILLSET SERVICE_QUEUE
`
    );

    const ws = buildScriptWorkspace([flowMod]);
    const modes = [
      translateAvayaWorkspaceToGenesys(ws).scripts[0],
      translateAvayaWorkspaceToGenesys(ws, {
        resolvedTargetConfig: { enabled: true, holidayLookupTarget: 'dataTable' },
      }).scripts[0],
      translateAvayaWorkspaceToGenesys(ws, {
        resolvedTargetConfig: { enabled: false },
      }).scripts[0],
      translateAvayaWorkspaceToGenesys(ws, {
        compatibilityStubMode: true,
      }).scripts[0],
    ];

    const versionInCommentRe = /\bv?\d+\.\d+(?:\.\d+)?\b/i;

    for (const script of modes) {
      const directYaml = script.archyYaml;
      const irYaml = renderArchyYamlFromFlowIR(script.flowIR);
      expect(script.irValidation.commentParityOk).toBe(true);

      for (const yaml of [directYaml, irYaml]) {
        const commentLines = yaml
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.startsWith('#'));
        for (const commentLine of commentLines) {
          expect(commentLine).not.toMatch(versionInCommentRe);
        }
      }
    }

    // Resolved modes emit neutral # RESOLVED TARGET: without version number
    expect(modes[0].archyYaml).toContain('# RESOLVED TARGET:');
    expect(modes[0].archyYaml).not.toContain('RESOLVED TARGET (v');
  });

  it('Enforces Genesys Architect flow-type rules: commonModule root + endTask, In-Queue companion YAML, priority attachment, and strict validation matrix', async () => {
    const sharedMod = makeModule(
      'Shared_Greeting',
      `
SECTION Start
  GIVE RAN Welcome_Shared
`
    );
    const caller1 = makeModule('Caller_1', `SECTION Start\n  EXECUTE Shared_Greeting\n  DISCONNECT\n`);
    const caller2 = makeModule('Caller_2', `SECTION Start\n  EXECUTE Shared_Greeting\n  DISCONNECT\n`);
    const caller3 = makeModule('Caller_3', `SECTION Start\n  EXECUTE Shared_Greeting\n  DISCONNECT\n`);
    const queueFlow = makeModule(
      'Queue_With_Hold',
      `
SECTION Start
  GIVE MUSIC Hold_Track
  WAIT 15
  QUEUE TO SKILLSET Support_Queue WITH PRIORITY 3
`
    );

    const ws = buildScriptWorkspace([caller1, caller2, caller3, sharedMod, queueFlow]);
    const res = translateAvayaWorkspaceToGenesys(ws);

    // >=3 callers non-entry script emits valid commonModule: YAML with endTask:
    const cmScript = res.scripts.find((s) => s.cleanName.includes('Shared_Greeting'))!;
    expect(cmScript.targetFlowType).toBe('commonModule');
    expect(cmScript.archyYaml).toMatch(/^commonModule:/m);
    expect(cmScript.archyYaml).toContain('endTask:');
    expect(cmScript.yamlValidation.isValid).toBe(true);
    expect(cmScript.yamlValidation.detectedFlowType).toBe('commonModule');

    // Dual emitter parity: renderArchyYamlFromFlowIR also emits commonModule: and passes validation
    const cmIrYaml = renderArchyYamlFromFlowIR(cmScript.flowIR);
    expect(cmIrYaml).toMatch(/^commonModule:/m);
    expect(cmIrYaml).toContain('endTask:');
    expect(validateArchyYaml(cmIrYaml).isValid).toBe(true);

    // Queue flow attaches start priority onto transferToAcd and generates valid In-Queue companion YAML
    const qScript = res.scripts.find((s) => s.cleanName.includes('Queue_With_Hold'))!;
    expect(qScript.targetFlowType).toBe('inboundCall');
    expect(qScript.archyYaml).toMatch(/^inboundCall:/m);
    expect(qScript.archyYaml).toContain('transferToAcd:');
    expect(qScript.archyYaml).toContain('priority:');
    expect(qScript.archyYaml).not.toMatch(/^\s*-\s+playHoldMusic:/m);
    expect(qScript.archyYaml).not.toMatch(/^\s*-\s+delay:/m);
    expect(qScript.archyYaml).not.toMatch(/^\s*-\s+setPriority:/m);
    expect(qScript.yamlValidation.isValid).toBe(true);

    expect(qScript.inQueueArchyFilename).toBe(`${qScript.cleanName}_InQueue.yaml`);
    expect(qScript.inQueueArchyYaml).toMatch(/^inqueueCall:/m);
    expect(qScript.inQueueArchyYaml).toContain('holdMusic:');
    expect(validateArchyYaml(qScript.inQueueArchyYaml || '').isValid).toBe(true);
    expect(validateArchyYaml(qScript.inQueueArchyYaml || '').detectedFlowType).toBe('inqueueCall');

    // Mermaid visually separates In-Queue companion subgraph and populates genesysNodeMetaById
    expect(qScript.genesysMermaid).toContain('GC_INQUEUE_COMPANION');
    expect(qScript.genesysMermaid).toContain('GC_INQ_FLOW');
    expect(qScript.genesysNodeMetaById?.GC_START?.flowType).toBe('inboundCall');
    expect(qScript.genesysNodeMetaById?.GC_INQ_FLOW?.flowType).toBe('inqueueCall');
    expect(qScript.genesysNodeMetaById?.GC_INQ_FLOW?.ruleStatus).toBe('flow_split');
    expect(Object.keys(res.masterGenesysNodeMetaById || {}).length).toBeGreaterThan(0);

    // Validation matrix rejects forbidden actions in inboundCall
    const invalidInbound = [
      'inboundCall:',
      '  name: "Bad_Inbound"',
      '  defaultLanguage: "de-de"',
      '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
      '  tasks:',
      '    - task:',
      '        name: "Main_Task"',
      '        refId: "Main_Task"',
      '        actions:',
      '          - delay:',
      '              name: "Invalid_Delay"',
      '          - playHoldMusic:',
      '              name: "Invalid_Hold"',
      '          - setPriority:',
      '              name: "Invalid_Prio"',
      '          - disconnect:',
      '              name: "End"',
    ].join('\n');
    const badVal = validateArchyYaml(invalidInbound);
    expect(badVal.isValid).toBe(false);
    expect(badVal.errors.some((e) => e.code === 'UNSUPPORTED_ARCHY_ACTION')).toBe(true);
    expect(badVal.errors.filter((e) => e.code === 'ACTION_NOT_ALLOWED_IN_FLOW_TYPE').length).toBeGreaterThanOrEqual(2);

    // ZIP export includes *_InQueue.yaml companion file
    const zipBlob = await exportAllArchyYamlsZipBlob(res);
    const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    expect(zip.file(`archy-flows/${qScript.cleanName}_InQueue.yaml`)).toBeTruthy();
    const readme = await zip.file('README.md')?.async('string');
    expect(readme).toContain('In-Queue Begleit-Flows');
    expect(readme).toContain('Common Module Flow');
  });

  it('Generates context-aware feasibility reports, admin checklists, and embeds full Genesys guide + node metadata in Callflow.html', () => {
    const mod = makeModule(
      'Feasibility_Test_Flow',
      `
SECTION Start
  GIVE MUSIC Wait_Music
  WAIT 20
  QUEUE TO SKILLSET Sales_DE, Sales_EN WITH PRIORITY 5
`
    );
    const ws = buildScriptWorkspace([mod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    const scriptReport = buildGenesysFeasibilityReportForScript(script);
    expect(scriptReport.counts.totalDetected).toBeGreaterThanOrEqual(2);
    expect(scriptReport.detectedItems.some((d) => d.patternId === 'inqueue_hold_music')).toBe(true);
    expect(scriptReport.detectedItems.some((d) => d.patternId === 'multi_skillset_bullseye')).toBe(true);
    expect(scriptReport.adminChecklist.some((c) => c.objectType === 'Queue')).toBe(true);
    expect(scriptReport.adminChecklist.some((c) => c.objectType === 'In-Queue Call Flow')).toBe(true);

    const wsReport = buildGenesysFeasibilityReportForWorkspace(res);
    expect(wsReport.scope).toBe('workspace');
    expect(wsReport.counts.totalDetected).toBeGreaterThanOrEqual(2);
    expect(GENESYS_FEASIBILITY_CATALOG.length).toBe(12);

    // Standalone Callflow.html embeds feasibility button, modal, catalog, In-Queue YAML, and nodeMetaById
    const dummySvg = '<svg viewBox="0 0 100 100"><g class="node" id="flowchart-GC_START-0"></g></svg>';
    const html = generateInteractiveCallflowHtml(
      'Genesys Test Export',
      dummySvg,
      parseCallflowGraph(script.genesysMermaid),
      'dark',
      {
        views: [
          {
            key: `script:${script.scriptNumber}`,
            label: script.cleanName,
            scriptNumber: script.scriptNumber,
            svg: dummySvg,
            graph: parseCallflowGraph(script.genesysMermaid),
            genesysVariantRefs: { 'strict-dataAction': 'v0' },
          },
        ],
        activeViewKey: `script:${script.scriptNumber}`,
        genesysSvgPool: {
          s0: { svg: dummySvg, graph: parseCallflowGraph(script.genesysMermaid) },
        },
        genesysTextPool: {
          t0: script.archyYaml,
          t1: script.inQueueArchyYaml || '',
        },
        genesysVariantPool: {
          v0: {
            svgKey: 's0',
            targetFlowType: script.targetFlowType,
            archyYamlKey: 't0',
            archyFilename: script.archyFilename,
            inQueueArchyYamlKey: 't1',
            inQueueArchyFilename: script.inQueueArchyFilename,
            nodeMetaById: script.genesysNodeMetaById,
            feasibilityReport: scriptReport,
            readiness: script.readiness,
            readinessReasons: script.readinessReasons,
          },
        },
        genesysFeasibilityCatalog: GENESYS_FEASIBILITY_CATALOG,
      }
    );

    expect(html).toContain('id="btn-genesys-feasibility"');
    expect(html).toContain('Wie in Genesys möglich?');
    expect(html).toContain('id="genesys-feasibility-overlay"');
    expect(html).toContain('inqueue_hold_music');
    expect(html).toContain('GC_INQ_FLOW');
    expect(html).toContain('In-Queue Begleit-Flow');
  });

  it('GEN-01: extractModuleIntegrationRiskSummary recognizes hardcoded secrets, v1 deprecation, missing response/error fallback, and missing contract fields', () => {
    const mod = makeModule(
      'Flix_Risk_Extract',
      `
SECTION Start
  SET CV_api_key = "sk_live_9876543210secret"
  ASSIGN "Bearer tok_secret_alpha_999" TO gv_auth_token
  SEND REQUEST FlixCheck_HDX, "https://api.flixcheck.com/api/v1/checks"
  DISCONNECT
`
    );
    const summary = extractModuleIntegrationRiskSummary(mod);
    expect(summary.hasExternalApi).toBe(true);
    expect(summary.hasFlixcheck).toBe(true);
    expect(summary.hasHardcodedSecret).toBe(true);
    expect(summary.secretValues).toContain('sk_live_9876543210secret');
    expect(summary.secretValues).toContain('tok_secret_alpha_999');
    expect(summary.hasDeprecatedV1).toBe(true);
    expect(summary.deprecatedEndpoints).toContain('/api/v1/checks');
    expect(summary.hasMissingResponseHandler).toBe(true);
    expect(summary.hasMissingErrorFallback).toBe(true);
    expect(summary.hasMissingContractFields).toBe(true);
    expect(summary.missingContractFields).toEqual(['templateId', 'channel']);
  });

  it('GEN-01: redacts plaintext secrets across Archy YAML, FlowIR, Mermaid, Inspector metadata, ZIP, and Callflow.html while propagating all 5 integration/security findings', async () => {
    const secretA = 'sk_live_9876543210secret';
    const secretB = 'tok_secret_alpha_999';
    const bearerB = `Bearer ${secretB}`;
    const secretUui = 'superSecretTokenValueXYZ123';

    const leakyMod = makeModule(
      'FlixCheck_Leaky_Legacy',
      `
SECTION Start
  SET CV_api_key = "${secretA}"
  ASSIGN "${bearerB}" TO gv_auth_token
  SET CV_uui_header = "api_key=${secretUui}"
  SEND REQUEST FlixCheck_HDX, "https://api.flixcheck.com/api/v1/checks"
  QUEUE TO SKILLSET Flix_Support
`
    );

    const ws = buildScriptWorkspace([leakyMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const script = res.scripts[0];

    // 1. All 5 security & integration finding/warning codes must surface
    const warningCodes = new Set(script.warnings.map((w) => w.code));
    expect(warningCodes.has('FLIXCHECK_HARDCODED_SECRET')).toBe(true);
    expect(warningCodes.has('FLIXCHECK_API_V1_DEPRECATED')).toBe(true);
    expect(warningCodes.has('INTEGRATION_NO_RESPONSE_HANDLER')).toBe(true);
    expect(warningCodes.has('INTEGRATION_NO_ERROR_FALLBACK')).toBe(true);
    expect(warningCodes.has('FLIXCHECK_MISSING_CONTRACT_FIELDS')).toBe(true);

    const secretWarn = script.warnings.find((w) => w.code === 'FLIXCHECK_HARDCODED_SECRET');
    expect(secretWarn?.severity).toBe('blocker');

    const v1Warn = script.warnings.find((w) => w.code === 'FLIXCHECK_API_V1_DEPRECATED');
    expect(v1Warn?.message).toContain('31.12.2026');
    expect(v1Warn?.message).toContain('v7');

    // 2. FlowIR findings & classification categories
    const irFindingCodes = new Set(script.flowIR.findings.map((f) => f.code));
    expect(irFindingCodes.has('FLIXCHECK_HARDCODED_SECRET')).toBe(true);
    expect(irFindingCodes.has('FLIXCHECK_API_V1_DEPRECATED')).toBe(true);
    expect(irFindingCodes.has('INTEGRATION_NO_RESPONSE_HANDLER')).toBe(true);
    expect(irFindingCodes.has('INTEGRATION_NO_ERROR_FALLBACK')).toBe(true);
    expect(irFindingCodes.has('FLIXCHECK_MISSING_CONTRACT_FIELDS')).toBe(true);

    const secretIrFinding = script.flowIR.findings.find(
      (f) => f.code === 'FLIXCHECK_HARDCODED_SECRET'
    );
    expect(secretIrFinding?.severity).toBe('ERROR');
    expect(secretIrFinding?.category).toBe('security');

    expect(classifyFlowIRFinding('FLIXCHECK_HARDCODED_SECRET').category).toBe('security');
    expect(classifyFlowIRFinding('FLIXCHECK_API_V1_DEPRECATED').category).toBe('integration');
    expect(verifyFlowIRCommentParity(script.flowIR).isSynchronized).toBe(true);

    // 3. Version-Free YAML Comment Guard still passes on both YAML renderers
    const irYaml = renderArchyYamlFromFlowIR(script.flowIR);
    const versionInCommentRe = /\bv?\d+\.\d+(?:\.\d+)?\b/i;
    for (const yaml of [script.archyYaml, irYaml]) {
      for (const commentLine of yaml
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('#'))) {
        expect(commentLine).not.toMatch(versionInCommentRe);
      }
    }

    // 4. Export ZIP & Callflow.html
    const zipBlob = await exportAllArchyYamlsZipBlob(res);
    const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const zipYaml = (await zip.file(`archy-flows/${script.archyFilename}`)?.async('string')) || '';
    const zipGraphJson =
      (await zip.file(`migration-graphs/${script.cleanName}.graph.json`)?.async('string')) || '';
    const zipReadme = (await zip.file('README.md')?.async('string')) || '';
    const zipOverviewMmd = (await zip.file('genesys-overview.mmd')?.async('string')) || '';

    const dummySvg = '<svg viewBox="0 0 100 100"><g class="node" id="flowchart-GC_START-0"></g></svg>';
    const html = generateInteractiveCallflowHtml(
      'GEN-01 Redaction Test',
      dummySvg,
      parseCallflowGraph(script.genesysMermaid),
      'dark',
      {
        views: [
          {
            key: `script:${script.scriptNumber}`,
            label: script.cleanName,
            scriptNumber: script.scriptNumber,
            svg: dummySvg,
            graph: parseCallflowGraph(script.genesysMermaid),
            genesysVariantRefs: { 'strict-dataAction': 'v0' },
          },
        ],
        activeViewKey: `script:${script.scriptNumber}`,
        genesysSvgPool: {
          s0: { svg: dummySvg, graph: parseCallflowGraph(script.genesysMermaid) },
        },
        genesysTextPool: {
          t0: script.archyYaml,
          t1: JSON.stringify(script.flowIR),
        },
        genesysVariantPool: {
          v0: {
            svgKey: 's0',
            targetFlowType: script.targetFlowType,
            archyYamlKey: 't0',
            archyFilename: script.archyFilename,
            flowIrKey: 't1',
            nodeMetaById: script.genesysNodeMetaById,
            warnings: script.warnings,
            irFindings: script.flowIR.findings.map((f) => {
              const cls = classifyFlowIRFinding(f.code);
              return {
                severity:
                  f.severity === 'ERROR'
                    ? 'error'
                    : f.severity === 'WARN'
                    ? 'warning'
                    : 'info',
                code: f.code,
                message: f.message,
                category: f.category || cls.category,
                warningClass: f.warningClass || cls.warningClass,
                requiresBusinessReview:
                  f.requiresBusinessReview ?? cls.requiresBusinessReview,
              };
            }),
            avayaReport: {
              mode: 'avaya',
              summary: [script.avayaView.kurzfazit],
              assumptionsAndOpenPoints: script.avayaView.annahmenUndOffenePunkte,
              migrationHints: script.avayaView.migrationshinweise,
            },
            genesysReport: {
              mode: 'genesys',
              summary: [script.genesysView.kurzfazit],
              assumptionsAndOpenPoints: script.genesysView.annahmenUndOffenePunkte,
              migrationHints: script.genesysView.migrationshinweise,
            },
          },
        },
      }
    );

    // 5. ZERO plaintext secrets allowed in ANY Genesys output artifact
    const allArtifacts = [
      script.archyYaml,
      irYaml,
      JSON.stringify(script.flowIR),
      script.avayaView.markdownReport,
      script.genesysView.markdownReport,
      script.genesysMermaid,
      res.masterGenesysMermaid,
      JSON.stringify(script.genesysNodeMetaById || {}),
      JSON.stringify(res.masterGenesysNodeMetaById || {}),
      JSON.stringify(script.variables),
      JSON.stringify(script.actions),
      JSON.stringify(script.warnings),
      zipYaml,
      zipGraphJson,
      zipReadme,
      zipOverviewMmd,
      html,
    ];

    for (const secret of [secretA, secretB, bearerB, secretUui]) {
      for (const artifact of allArtifacts) {
        expect(artifact).not.toContain(secret);
      }
    }
    expect(script.archyYaml).toContain('***redacted***');
    expect(JSON.stringify(script.flowIR)).toContain('***redacted***');
  });

  it('GEN-01: clean FlixCheck v7 script enriches callDataAction inputs without emitting false-positive risk findings', () => {
    const cleanMod = makeModule(
      'FlixCheck_Clean_v7',
      `
SECTION Start
  ASSIGN "TPL_KFZ_2026" TO gv_templateId
  ASSIGN "whatsapp" TO gv_channel
  SEND REQUEST FlixCheck_HDX, "https://api.flixcheck.com/user/v7/checks"
  GET RESPONSE FlixCheck_HDX, CV_flix_resp
  IF CV_flix_resp = "ERROR" THEN
    QUEUE TO SKILLSET Fallback_Queue
  END IF
  QUEUE TO SKILLSET Sales_Queue
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([cleanMod]));
    const script = res.scripts[0];

    const codes = new Set([
      ...script.warnings.map((w) => w.code),
      ...script.flowIR.findings.map((f) => f.code),
    ]);
    expect(codes.has('FLIXCHECK_HARDCODED_SECRET')).toBe(false);
    expect(codes.has('FLIXCHECK_API_V1_DEPRECATED')).toBe(false);
    expect(codes.has('INTEGRATION_NO_RESPONSE_HANDLER')).toBe(false);
    expect(codes.has('INTEGRATION_NO_ERROR_FALLBACK')).toBe(false);
    expect(codes.has('FLIXCHECK_MISSING_CONTRACT_FIELDS')).toBe(false);

    expect(script.archyYaml).toContain('name: "templateId"');
    expect(script.archyYaml).toContain('TPL_KFZ_2026');
    expect(script.archyYaml).toContain('name: "channel"');
    expect(script.archyYaml).toContain('whatsapp');
    expect(script.archyYaml).toContain('name: "endpointPath"');
    expect(script.archyYaml).toContain('/user/v7/checks');
  });

  it('GEN-01: ordinary internal HDX SEND REQUEST without external API context does not trigger FlixCheck/integration false positives', () => {
    const internalHdxMod = makeModule(
      'Internal_Host_Flow',
      `
SECTION Start
  SEND REQUEST Host_CRM, CV_cust_id
  GET RESPONSE Host_CRM, CV_crm_data
  QUEUE TO SKILLSET Service_Queue
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([internalHdxMod]));
    const script = res.scripts[0];
    const codes = new Set([
      ...script.warnings.map((w) => w.code),
      ...script.flowIR.findings.map((f) => f.code),
    ]);
    expect(codes.has('FLIXCHECK_HARDCODED_SECRET')).toBe(false);
    expect(codes.has('FLIXCHECK_API_V1_DEPRECATED')).toBe(false);
    expect(codes.has('INTEGRATION_NO_RESPONSE_HANDLER')).toBe(false);
    expect(codes.has('INTEGRATION_NO_ERROR_FALLBACK')).toBe(false);
    expect(codes.has('FLIXCHECK_MISSING_CONTRACT_FIELDS')).toBe(false);
  });

  it('GEN-02: feasibility guide triggers common_module_split on FlowIR MISSING_SUBFLOW_SOURCE findings', () => {
    const callerMod = makeModule(
      'Caller_With_Unloaded_Subflow',
      `
SECTION Start
  EXECUTE Unloaded_Legacy_Sub
  DISCONNECT
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([callerMod]));
    const script = res.scripts[0];

    expect(script.flowIR.findings.some((f) => f.code === 'MISSING_SUBFLOW_SOURCE')).toBe(true);
    const report = buildGenesysFeasibilityReportForScript(script);
    const cmItem = report.detectedItems.find((d) => d.patternId === 'common_module_split');
    expect(cmItem).toBeDefined();
    expect(cmItem!.occurrences).toBeGreaterThanOrEqual(1);

    // Direct minimal input test ensuring MISSING_SUBFLOW_SOURCE alone triggers common_module_split
    const minimalReport = buildGenesysFeasibilityReportForScript({
      scriptNumber: '9001',
      cleanName: 'Direct_Subflow_Check',
      fileName: 'Direct_Subflow_Check.s',
      isEntryPoint: true,
      isCommonModuleTarget: false,
      warnings: [],
      actions: [],
      flowIR: {
        findings: [
          {
            code: 'MISSING_SUBFLOW_SOURCE',
            severity: 'WARN',
            message: 'Subflow Quelle fehlt',
            sourceTrace: { lineStart: 4 },
          },
        ],
      },
    });
    const minimalCm = minimalReport.detectedItems.find((d) => d.patternId === 'common_module_split');
    expect(minimalCm).toBeDefined();
    expect(minimalCm?.affectedScripts[0]?.lines).toContain(4);
  });

  it('GEN-03: Master Mermaid separates Oracle, FlixCheck, Holiday_Service, and Genesys_Cloud_Data_Actions without routing Holiday/QueueObs into GC_DA_ORACLE', () => {
    const holidayAndQueueObsMod = makeModule(
      'Holiday_And_QueueObs_Flow',
      `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    DISCONNECT
  END IF
  IF LOGGED AGENTS Skill_Sales = 0 THEN
    GIVE RAN No_Agents
    DISCONNECT
  END IF
  QUEUE TO SKILLSET Skill_Sales
`
    );

    const onlyHolidayAndQueueObsWs = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([holidayAndQueueObsMod])
    );
    expect(onlyHolidayAndQueueObsWs.masterGenesysMermaid).toContain('GC_DA_HOLIDAY');
    expect(onlyHolidayAndQueueObsWs.masterGenesysMermaid).toContain('GC_DA_QUEUE_OBS');
    expect(onlyHolidayAndQueueObsWs.masterGenesysMermaid).not.toContain('GC_DA_ORACLE');
    expect(onlyHolidayAndQueueObsWs.masterGenesysNodeMetaById?.GC_DA_HOLIDAY).toBeDefined();
    expect(onlyHolidayAndQueueObsWs.masterGenesysNodeMetaById?.GC_DA_QUEUE_OBS).toBeDefined();
    expect(onlyHolidayAndQueueObsWs.masterGenesysNodeMetaById?.GC_DA_ORACLE).toBeUndefined();
    expect(onlyHolidayAndQueueObsWs.masterGenesysMermaid).not.toContain('GC_TRUNCATED');

    const oracleMod = makeModule(
      'Oracle_Lookup_Flow',
      `
SECTION Start
  SEND REQUEST Oracle_CRM, CV_cust_id
  GET RESPONSE Oracle_CRM, CV_cust_status
  QUEUE TO SKILLSET Support_Queue
`
    );
    const flixMod = makeModule(
      'Flix_Service_Flow',
      `
SECTION Start
  SEND REQUEST FlixCheck_HDX, "https://api.flixcheck.com/user/v7/checks"
  GET RESPONSE FlixCheck_HDX, CV_flix_resp
  QUEUE TO SKILLSET Flix_Queue
`
    );

    const allFourWs = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([holidayAndQueueObsMod, oracleMod, flixMod])
    );
    expect(allFourWs.masterGenesysMermaid).toContain('GC_DA_ORACLE');
    expect(allFourWs.masterGenesysMermaid).toContain('GC_DA_FLIX');
    expect(allFourWs.masterGenesysMermaid).toContain('GC_DA_HOLIDAY');
    expect(allFourWs.masterGenesysMermaid).toContain('GC_DA_QUEUE_OBS');
    expect(allFourWs.masterGenesysNodeMetaById?.GC_DA_ORACLE).toBeDefined();
    expect(allFourWs.masterGenesysNodeMetaById?.GC_DA_FLIX).toBeDefined();
    expect(allFourWs.masterGenesysNodeMetaById?.GC_DA_HOLIDAY).toBeDefined();
    expect(allFourWs.masterGenesysNodeMetaById?.GC_DA_QUEUE_OBS).toBeDefined();
  });

  it('GEN-03: Master Mermaid emits GC_TRUNCATED notice node and metadata when workspace exceeds overview cap', () => {
    const manyModules: ScriptModule[] = [];
    for (let i = 1; i <= 32; i += 1) {
      manyModules.push(
        makeModule(
          `Simple_Flow_${String(i).padStart(2, '0')}`,
          `
SECTION Start
  GIVE RAN Prompt_${i}
  QUEUE TO SKILLSET Queue_${i}
`
        )
      );
    }

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace(manyModules));
    expect(res.summary.totalScripts).toBe(32);
    expect(res.masterGenesysMermaid).toContain('GC_TRUNCATED');
    expect(res.masterGenesysMermaid).toContain('+4 weitere Skripte nicht dargestellt (28/32 gezeigt)');
    expect(res.masterGenesysNodeMetaById?.GC_TRUNCATED).toBeDefined();
    expect(res.masterGenesysNodeMetaById?.GC_TRUNCATED?.kind).toBe('truncationNotice');
    expect(res.masterGenesysNodeMetaById?.GC_TRUNCATED?.ruleStatus).toBe('warning');
  });

  it('GEN-04: validates inQueueArchyYaml automatically and mirrors YAML validation errors via ARCHY_YAML_VALIDATION_ERROR', async () => {
    const queueMod = makeModule(
      'Queue_Validation_Flow',
      `
SECTION Start
  GIVE MUSIC Wait_Music_DE
  WAIT 15
  QUEUE TO SKILLSET Service_Queue
`
    );
    const linearMod = makeModule(
      'Linear_No_InQueue',
      `
SECTION Start
  GIVE RAN Welcome_Prompt
  QUEUE TO SKILLSET Sales_Queue
`
    );

    const ws = buildScriptWorkspace([queueMod, linearMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const qScript = res.scripts.find((s) => s.cleanName.includes('Queue_Validation_Flow'))!;
    const lScript = res.scripts.find((s) => s.cleanName.includes('Linear_No_InQueue'))!;

    // 1. Valid companion In-Queue YAML is stored as inQueueYamlValidation on script model
    expect(qScript.inQueueArchyYaml).toBeDefined();
    expect(qScript.inQueueYamlValidation).toBeDefined();
    expect(qScript.inQueueYamlValidation?.isValid).toBe(true);
    expect(qScript.inQueueYamlValidation?.detectedFlowType).toBe('inqueueCall');
    expect(qScript.inQueueYamlValidation?.errors).toHaveLength(0);
    expect(qScript.warnings.some((w) => w.code === 'ARCHY_YAML_VALIDATION_ERROR')).toBe(false);

    expect(lScript.inQueueArchyYaml).toBeUndefined();
    expect(lScript.inQueueYamlValidation).toBeUndefined();
    expect(res.summary.yamlValidScriptCount).toBe(2);
    expect(res.summary.yamlErrorCount).toBe(0);

    // 2. Invalid inQueueArchyYaml triggers inQueueYamlValidation error + ARCHY_YAML_VALIDATION_ERROR blocker warning
    qScript.inQueueArchyYaml = [
      'inqueueCall:',
      '  name: "Broken_InQueue"',
      '  defaultLanguage: "de-de"',
      '  startUpRef: "/inqueueCall/tasks/task[InQueue_Hold_Task]"',
      '  tasks:',
      '    - task:',
      '        name: "InQueue_Hold_Task"',
      '        refId: "InQueue_Hold_Task"',
      '        actions:',
      '          - delay:',
      '              name: "Forbidden_Delay"',
    ].join('\n');

    validateScriptArchyYamls(qScript);
    // Calling twice must not duplicate ARCHY_YAML_VALIDATION_ERROR warnings
    validateScriptArchyYamls(qScript);

    expect(qScript.inQueueYamlValidation?.isValid).toBe(false);
    expect(qScript.inQueueYamlValidation?.errors.length).toBeGreaterThanOrEqual(1);
    const yamlWarn = qScript.warnings.filter((w) => w.code === 'ARCHY_YAML_VALIDATION_ERROR');
    expect(yamlWarn.length).toBe(qScript.inQueueYamlValidation!.errors.length);
    expect(yamlWarn[0].severity).toBe('blocker');
    expect(yamlWarn[0].message).toContain(qScript.inQueueArchyFilename!);
    expect(yamlWarn[0].lineNumber).toBeGreaterThan(0);

    // 3. Invalid primary YAML also mirrors ARCHY_YAML_VALIDATION_ERROR
    lScript.archyYaml = 'inboundCall:\n  name: "Broken Main"\n';
    validateScriptArchyYamls(lScript);
    expect(lScript.yamlValidation.isValid).toBe(false);
    expect(
      lScript.warnings.some(
        (w) =>
          w.code === 'ARCHY_YAML_VALIDATION_ERROR' &&
          w.severity === 'blocker' &&
          w.message.includes(lScript.archyFilename)
      )
    ).toBe(true);

    // 4. Export ZIP README & Inventory reflect In-Queue validation failure
    const invBundle = buildWorkspaceInventory(ws, {
      genesysTranslation: {
        ...res,
        summary: {
          ...res.summary,
          yamlValidScriptCount: res.scripts.filter(
            (s) =>
              s.yamlValidation.isValid &&
              (!s.inQueueYamlValidation || s.inQueueYamlValidation.isValid)
          ).length,
          yamlErrorCount: res.scripts.reduce(
            (acc, s) =>
              acc + s.yamlValidation.errors.length + (s.inQueueYamlValidation?.errors.length || 0),
            0
          ),
        },
      },
    });
    const invScript = invBundle.genesysMigration?.scripts.find((s) =>
      s.cleanName.includes('Queue_Validation_Flow')
    );
    expect(invScript?.yamlValid).toBe(false);
    expect(invScript?.inQueueYamlValid).toBe(false);
    expect(invScript?.inQueueYamlErrorCount).toBeGreaterThanOrEqual(1);
    expect(
      invBundle.genesysMigration?.findings.some(
        (f) => f.source === 'yaml-validation' && f.sourceLabel === 'Archy YAML (In-Queue)'
      )
    ).toBe(true);

    const zipBlob = await exportAllArchyYamlsZipBlob(res);
    const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const readme = (await zip.file('README.md')?.async('string')) || '';
    expect(readme).toContain(
      `${qScript.inQueueArchyFilename}\` (${qScript.inQueueYamlValidation!.errors.length} Fehler)`
    );

    // 5. Callflow.html embeds inQueueYamlValidation status and errors
    const dummySvg = '<svg viewBox="0 0 100 100"><g class="node" id="flowchart-GC_START-0"></g></svg>';
    const html = generateInteractiveCallflowHtml(
      'GEN-04 In-Queue Validation Test',
      dummySvg,
      parseCallflowGraph(qScript.genesysMermaid),
      'dark',
      {
        views: [
          {
            key: `script:${qScript.scriptNumber}`,
            label: qScript.cleanName,
            scriptNumber: qScript.scriptNumber,
            svg: dummySvg,
            graph: parseCallflowGraph(qScript.genesysMermaid),
            genesysVariantRefs: { 'strict-dataAction': 'v0' },
          },
        ],
        activeViewKey: `script:${qScript.scriptNumber}`,
        genesysSvgPool: {
          s0: { svg: dummySvg, graph: parseCallflowGraph(qScript.genesysMermaid) },
        },
        genesysTextPool: {
          t0: qScript.archyYaml,
          t1: qScript.inQueueArchyYaml || '',
        },
        genesysVariantPool: {
          v0: {
            svgKey: 's0',
            targetFlowType: qScript.targetFlowType,
            archyYamlKey: 't0',
            archyFilename: qScript.archyFilename,
            inQueueArchyYamlKey: 't1',
            inQueueArchyFilename: qScript.inQueueArchyFilename,
            yamlValidation: {
              isValid: qScript.yamlValidation.isValid,
              errorCount: qScript.yamlValidation.errors.length,
              warningCount: qScript.yamlValidation.warnings.length,
              errors: qScript.yamlValidation.errors,
              warnings: qScript.yamlValidation.warnings,
            },
            inQueueYamlValidation: {
              isValid: qScript.inQueueYamlValidation!.isValid,
              errorCount: qScript.inQueueYamlValidation!.errors.length,
              warningCount: qScript.inQueueYamlValidation!.warnings.length,
              errors: qScript.inQueueYamlValidation!.errors.map((e) => ({
                ...e,
                fileName: qScript.inQueueArchyFilename,
              })),
              warnings: qScript.inQueueYamlValidation!.warnings,
            },
            warnings: qScript.warnings,
          },
        },
      }
    );
    expect(html).toContain('inQueueYamlValidation');
    expect(html).toContain('In-Queue Begleit-Flow (');
  });

  it('GEN-05: central genesysArchyRules registry exposes canonical codes, flow-type rules and excludes delay/playHoldMusic from ARCHY_ACTION_SCHEMA', () => {
    expect(FINDING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN).toBe('COMMON_MODULE_TRANSFER_FORBIDDEN');
    expect(WARNING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN).toBe('COMMON_MODULE_TRANSFER_FORBIDDEN');
    expect(VALIDATOR_ISSUE_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN).toBe('COMMON_MODULE_TRANSFER_FORBIDDEN');
    expect(VALIDATOR_ISSUE_CODES.UNSUPPORTED_VARIABLE_FLAG).toBe('UNSUPPORTED_VARIABLE_FLAG');
    expect(VALIDATOR_ISSUE_CODES.INVALID_VARIABLE_FLAG).toBe('INVALID_VARIABLE_FLAG');
    expect(VALIDATOR_ISSUE_CODES.UNKNOWN_VARIABLE_PROPERTY).toBe('UNKNOWN_VARIABLE_PROPERTY');

    expect(ARCHY_ACTION_SCHEMA.delay).toBeUndefined();
    expect(ARCHY_ACTION_SCHEMA.playHoldMusic).toBeUndefined();
    expect(ARCHY_ACTION_SCHEMA.holdMusic).toBeDefined();

    expect(GENESYS_FLOW_TYPE_RULES.inboundCall.supportsVariableInputOutputFlags).toBe(false);
    expect(GENESYS_FLOW_TYPE_RULES.inqueueCall.supportsVariableInputOutputFlags).toBe(false);
    expect(GENESYS_FLOW_TYPE_RULES.commonModule.supportsVariableInputOutputFlags).toBe(true);

    for (const action of ['transferToAcd', 'transferToNumber', 'transferToVoicemail', 'disconnect', 'createCallback']) {
      expect(COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS.has(action)).toBe(true);
      expect(GENESYS_FLOW_TYPE_RULES.commonModule.forbiddenActions.has(action)).toBe(true);
      expect(GENESYS_FLOW_TYPE_RULES.commonModule.allowedActions.has(action)).toBe(false);
    }
  });

  it('GEN-06: 4-stage validator validates isInput/isOutput flags in commonModule vs inboundCall/task scopes and rejects playHoldMusic in inqueueCall', () => {
    const validCommonModuleYaml = `commonModule:
  name: "Shared_Param_Check"
  defaultLanguage: de-de
  startUpRef: /commonModule/tasks/task[t_start]
  variables:
    - stringVariable:
        name: CV_Input
        initialValue:
          noValue: true
        isInput: true
    - stringVariable:
        name: CV_Output
        initialValue:
          noValue: true
        isOutput: true
  tasks:
    - task:
        name: "Start"
        refId: t_start
        actions:
          - endTask:
              name: "Return"
`;
    const validRes = validateArchyYaml(validCommonModuleYaml);
    expect(validRes.isValid).toBe(true);
    expect(validRes.errors).toEqual([]);

    const inboundWithFlagsYaml = validCommonModuleYaml
      .replace('commonModule:', 'inboundCall:')
      .replace('/commonModule/tasks/task[t_start]', '/inboundCall/tasks/task[t_start]')
      .replace('          - endTask:\n              name: "Return"', '          - disconnect:\n              name: "Done"');
    const inboundFlagRes = validateArchyYaml(inboundWithFlagsYaml);
    expect(inboundFlagRes.isValid).toBe(false);
    expect(inboundFlagRes.errors.some((e) => e.code === 'UNSUPPORTED_VARIABLE_FLAG')).toBe(true);

    const taskScopeWithFlagsYaml = `commonModule:
  name: "Task_Flag_Invalid"
  defaultLanguage: de-de
  startUpRef: /commonModule/tasks/task[t_start]
  tasks:
    - task:
        name: "Start"
        refId: t_start
        variables:
          - stringVariable:
              name: LocalVar
              initialValue:
                noValue: true
              isInput: true
        actions:
          - endTask:
              name: "Return"
`;
    const taskFlagRes = validateArchyYaml(taskScopeWithFlagsYaml);
    expect(taskFlagRes.isValid).toBe(false);
    expect(taskFlagRes.errors.some((e) => e.code === 'UNSUPPORTED_VARIABLE_FLAG')).toBe(true);

    const invalidFlagTypeYaml = `commonModule:
  name: "Bad_Flag_Value"
  defaultLanguage: de-de
  startUpRef: /commonModule/tasks/task[t_start]
  variables:
    - stringVariable:
        name: CV_Bad
        initialValue:
          noValue: true
        isInput: "yes"
        extraProp: foo
  tasks:
    - task:
        name: "Start"
        refId: t_start
        actions:
          - endTask:
              name: "Return"
`;
    const badFlagRes = validateArchyYaml(invalidFlagTypeYaml);
    expect(badFlagRes.isValid).toBe(false);
    expect(badFlagRes.errors.some((e) => e.code === 'INVALID_VARIABLE_FLAG')).toBe(true);
    expect(badFlagRes.errors.some((e) => e.code === 'UNKNOWN_VARIABLE_PROPERTY')).toBe(true);

    const legacyInqueuePlayHoldMusicYaml = `inqueueCall:
  name: "Legacy_Hold"
  defaultLanguage: de-de
  startUpRef: /inqueueCall/tasks/task[t_start]
  tasks:
    - task:
        name: "Start"
        refId: t_start
        actions:
          - playHoldMusic:
              name: "Legacy Hold"
              audio:
                tts: "Bitte warten"
`;
    const holdRes = validateArchyYaml(legacyInqueuePlayHoldMusicYaml);
    expect(holdRes.isValid).toBe(false);
    expect(holdRes.errors.some((e) => e.code === 'UNSUPPORTED_ARCHY_ACTION')).toBe(true);
  });

  it('GEN-06: validator blocks transferToAcd, transferToNumber, transferToVoicemail, disconnect, and createCallback in commonModule', () => {
    const commonWithForbiddenYaml = `commonModule:
  name: "Forbidden_Common_Actions"
  defaultLanguage: de-de
  startUpRef: /commonModule/tasks/task[t_start]
  tasks:
    - task:
        name: "Start"
        refId: t_start
        actions:
          - transferToAcd:
              name: "Bad Queue"
              targetQueue:
                lit:
                  name: "Q_Main"
    - task:
        name: "T2"
        refId: t_two
        actions:
          - transferToNumber:
              name: "Bad Number"
              targetNumber:
                lit: "+4930123456"
    - task:
        name: "T3"
        refId: t_three
        actions:
          - transferToVoicemail:
              name: "Bad VM"
              targetQueue:
                lit:
                  name: "Q_VM"
    - task:
        name: "T4"
        refId: t_four
        actions:
          - createCallback:
              name: "Bad CB"
              queue:
                lit:
                  name: "Q_CB"
              callbackNumber:
                exp: "Call.Ani"
    - task:
        name: "T5"
        refId: t_five
        actions:
          - disconnect:
              name: "Bad Disconnect"
`;
    const res = validateArchyYaml(commonWithForbiddenYaml);
    expect(res.isValid).toBe(false);
    const forbiddenIssues = res.errors.filter((e) => e.code === 'COMMON_MODULE_TRANSFER_FORBIDDEN');
    expect(forbiddenIssues.length).toBe(5);
  });

  it('GEN-06: commonModule pipeline infers isInput/isOutput flags and guards forbidden transfer actions end-to-end', () => {
    const entryA = makeModule('Entry_A', 'SECTION Start\n  EXECUTE Shared_Router\n  DISCONNECT\n');
    const entryB = makeModule('Entry_B', 'SECTION Start\n  EXECUTE Shared_Router\n  DISCONNECT\n');
    const entryC = makeModule('Entry_C', 'SECTION Start\n  EXECUTE Shared_Router\n  DISCONNECT\n');
    const sharedRouter = makeModule(
      'Shared_Router',
      `
SECTION Start
  IF CV_Tier = "VIP" THEN
    ASSIGN "GOLD" TO CV_Result
  ELSE
    ASSIGN "STD" TO CV_Result
  END IF
  QUEUE TO SKILLSET SK_VIP
`
    );

    const ws = buildScriptWorkspace([entryA, entryB, entryC, sharedRouter]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const commonScript = res.scripts.find((s) => s.scriptNumber === 'Shared_Router');
    expect(commonScript).toBeDefined();
    expect(commonScript!.targetFlowType).toBe('commonModule');

    // Variable input/output flags inferred & emitted in Archy YAML and FlowIR YAML
    const tierVar = commonScript!.flowIR?.variables.find((v) => v.name === 'CV_Tier');
    const resultVar = commonScript!.flowIR?.variables.find((v) => v.name === 'CV_Result');
    expect(tierVar?.isInput).toBe(true);
    expect(resultVar?.isOutput).toBe(true);
    expect(commonScript!.archyYaml).toContain('isInput: true');
    expect(commonScript!.archyYaml).toContain('isOutput: true');
    const irYaml = renderArchyYamlFromFlowIR(commonScript!.flowIR!);
    expect(irYaml).toContain('isInput: true');
    expect(irYaml).toContain('isOutput: true');

    // Forbidden transfer inside commonModule is surfaced as blocker warning & FlowIR error, while YAML stays guarded with endTask
    expect(
      commonScript!.warnings.some(
        (w) => w.code === 'COMMON_MODULE_TRANSFER_FORBIDDEN' && w.severity === 'blocker'
      )
    ).toBe(true);
    expect(
      commonScript!.flowIR?.findings.some(
        (f) => f.code === 'COMMON_MODULE_TRANSFER_FORBIDDEN' && f.severity === 'ERROR'
      )
    ).toBe(true);
    expect(commonScript!.archyYaml).toContain('GENESYS-REGEL (commonModule)');
    expect(commonScript!.archyYaml).toContain('- endTask:');
    expect(commonScript!.archyYaml).not.toContain('- transferToAcd:');
    expect(commonScript!.yamlValidation.isValid).toBe(true);
    expect(validateArchyYaml(irYaml).isValid).toBe(true);
    expect(commonScript!.readiness).toBe('HIGH');
  });

  it('GEN-07: computeMigrationEffort evaluates post-validation YAML/IR errors and keeps single/dual review risks at MEDIUM instead of inflating to HIGH', () => {
    const baseMetrics = {
      actionCount: 2,
      subscriptCallCount: 0,
      commonModuleCallCount: 0,
      callTaskCount: 0,
      skillsetCount: 1,
      hasMultiSkillset: false,
      backwardGotoCount: 0,
      externalApiCount: 0,
      oracleApiCount: 0,
      flixcheckApiCount: 0,
      callVariableCount: 0,
      brokenLinkCount: 0,
      prunedDeadPathCount: 0,
      realExpressionCount: 0,
      normalizedTargetCount: 0,
    };
    const validYaml = {
      isValid: true,
      verificationStatus: 'offline_heuristic_validated' as const,
      requiresArchyCliVerification: false,
      cliVerifyCommandHint: 'archy validate --file <flow>.yaml',
      calibratedHotspots: [],
      orgDependencies: [],
      errors: [],
      warnings: [],
      stats: { lineCount: 10, taskCount: 1, actionCount: 2, variableCount: 0 },
    };
    const baseIrStats = {
      nodeCount: 1,
      transitionCount: 0,
      variableCount: 0,
      terminalNodeCount: 1,
      decisionCount: 0,
      switchCount: 0,
      integrationCount: 0,
    };
    const emptyIrValidation = {
      isValid: true,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      findings: [],
      commentParityOk: true,
      stats: baseIrStats,
    };

    // 1. Clean linear script -> LOW
    const lowRes = computeMigrationEffort({
      metrics: baseMetrics,
      warnings: [],
      irValidation: emptyIrValidation,
      flowIR: { flowName: 'Linear', flowType: 'inboundCall', entryNodeId: 'n1', defaultLanguage: 'de-de', supportedLanguages: [], variables: [], nodes: [], transitions: [], findings: [] } as unknown as FlowIR,
      yamlValidation: validYaml,
    });
    expect(lowRes.readiness).toBe('LOW');

    // 2. Two review findings (VAR_USED_BEFORE_SET + DATE_COMPARISON_SEMANTIC_REVIEW) + IN_QUEUE_FLOW_REQUIRED -> MEDIUM (no inflation)
    const medRes = computeMigrationEffort({
      metrics: baseMetrics,
      warnings: [
        { code: 'IN_QUEUE_FLOW_REQUIRED', severity: 'warning', message: 'In-Queue erforderlich' },
        { code: 'UNPROVEN_VARIABLE_SOURCE', severity: 'warning', message: 'Ungeprüfte Quelle' },
      ],
      irValidation: {
        isValid: true,
        errorCount: 0,
        warningCount: 2,
        infoCount: 0,
        findings: [],
        commentParityOk: true,
        stats: baseIrStats,
      },
      flowIR: {
        flowName: 'ReviewFlow',
        flowType: 'inboundCall',
        entryNodeId: 'n1',
        defaultLanguage: 'de-de',
        supportedLanguages: [],
        variables: [],
        nodes: [],
        transitions: [],
        findings: [
          { id: 'f1', severity: 'WARN', code: 'VAR_USED_BEFORE_SET', message: 'Unproven var' },
          { id: 'f2', severity: 'WARN', code: 'DATE_COMPARISON_SEMANTIC_REVIEW', message: 'Date check' },
        ],
      } as unknown as FlowIR,
      yamlValidation: validYaml,
      inQueueArchyYaml: 'inqueueCall:\n  name: "IQ"\n',
      inQueueYamlValidation: validYaml,
    });
    expect(medRes.readiness).toBe('MEDIUM');
    expect(medRes.readinessReasons.some((r) => r.includes('VAR_USED_BEFORE_SET'))).toBe(true);
    expect(medRes.readinessReasons.some((r) => r.includes('DATE_COMPARISON_SEMANTIC_REVIEW'))).toBe(true);
    expect(medRes.readinessReasons.some((r) => r.includes('IN_QUEUE_FLOW_REQUIRED'))).toBe(true);

    // 3. Cumulative >= 4 distinct review findings -> HIGH
    const cumulativeHighRes = computeMigrationEffort({
      metrics: baseMetrics,
      warnings: [
        { code: 'POTENTIAL_BRANCH_FALLTHROUGH', severity: 'warning', message: 'Fallthrough' },
        { code: 'WAIT_UNMAPPED_ACTIVE_PATH', severity: 'warning', message: 'Active wait' },
      ],
      irValidation: {
        isValid: true,
        errorCount: 0,
        warningCount: 4,
        infoCount: 0,
        findings: [],
        commentParityOk: true,
        stats: baseIrStats,
      },
      flowIR: {
        flowName: 'CumulativeFlow',
        flowType: 'inboundCall',
        entryNodeId: 'n1',
        defaultLanguage: 'de-de',
        supportedLanguages: [],
        variables: [],
        nodes: [],
        transitions: [],
        findings: [
          { id: 'f1', severity: 'WARN', code: 'VAR_USED_BEFORE_SET', message: 'Unproven var' },
          { id: 'f2', severity: 'WARN', code: 'DUPLICATE_HOLIDAY_LOGIC', message: 'Duplicate holiday' },
          { id: 'f3', severity: 'WARN', code: 'MISSING_SUBFLOW_SOURCE', message: 'Missing subflow' },
        ],
      } as unknown as FlowIR,
      yamlValidation: validYaml,
    });
    expect(cumulativeHighRes.readiness).toBe('HIGH');
    expect(cumulativeHighRes.readinessReasons[0]).toContain('Kumulierte Review-/Redesign-Risiken');

    // 4. In-Queue YAML validation error -> HIGH
    const inQueueErrRes = computeMigrationEffort({
      metrics: baseMetrics,
      warnings: [{ code: 'IN_QUEUE_FLOW_REQUIRED', severity: 'warning', message: 'In-Queue' }],
      irValidation: emptyIrValidation,
      flowIR: { flowName: 'IQErr', flowType: 'inboundCall', entryNodeId: 'n1', defaultLanguage: 'de-de', supportedLanguages: [], variables: [], nodes: [], transitions: [], findings: [] } as unknown as FlowIR,
      yamlValidation: validYaml,
      inQueueArchyYaml: 'inqueueCall:\n  name: "Broken"\n',
      inQueueYamlValidation: {
        isValid: false,
        verificationStatus: 'offline_validation_failed' as const,
        requiresArchyCliVerification: false,
        cliVerifyCommandHint: 'archy validate --file <flow>.yaml',
        calibratedHotspots: [],
        orgDependencies: [],
        errors: [{ lineNumber: 2, code: 'MISSING_REQUIRED_FIELD', severity: 'error', message: 'Fehlt' }],
        warnings: [],
        stats: { lineCount: 2, taskCount: 0, actionCount: 0, variableCount: 0 },
      },
    });
    expect(inQueueErrRes.readiness).toBe('HIGH');
    expect(inQueueErrRes.readinessReasons.some((r) => r.includes('In-Queue-YAML-Validierungsfehler'))).toBe(true);
  });

  it('GEN-07: post-validation readiness updates dynamically on main & In-Queue YAML validation errors and reflects review findings end-to-end', () => {
    const queueMod = makeModule(
      'Queue_Effort_Flow',
      `
SECTION Start
  GIVE MUSIC Hold_Music
  WAIT 15
  QUEUE TO SKILLSET Sales_Queue
`
    );
    const linearMod = makeModule(
      'Linear_Effort_Flow',
      `
SECTION Start
  GIVE RAN Welcome_Prompt
  QUEUE TO SKILLSET Sales_Queue
`
    );
    const reviewMod = makeModule(
      'Review_Medium_Flow',
      `
SECTION Start
  IF CV_CustomerTier = "VIP" THEN
    GIVE RAN Vip_Prompt
  ELSE
    GIVE RAN Std_Prompt
  END IF
  QUEUE TO SKILLSET Support_Queue
`
    );

    const ws = buildScriptWorkspace([queueMod, linearMod, reviewMod]);
    const res = translateAvayaWorkspaceToGenesys(ws);
    const qScript = res.scripts.find((s) => s.cleanName.includes('Queue_Effort_Flow'))!;
    const lScript = res.scripts.find((s) => s.cleanName.includes('Linear_Effort_Flow'))!;
    const rScript = res.scripts.find((s) => s.cleanName.includes('Review_Medium_Flow'))!;

    // Initially valid In-Queue flow -> MEDIUM (not HIGH), linear -> LOW, review flow -> MEDIUM
    expect(qScript.readiness).toBe('MEDIUM');
    expect(qScript.readinessReasons.some((r) => r.includes('IN_QUEUE_FLOW_REQUIRED'))).toBe(true);
    expect(lScript.readiness).toBe('LOW');
    expect(rScript.readiness).toBe('MEDIUM');

    // Invalidate In-Queue YAML -> validateScriptArchyYamls escalates qScript readiness to HIGH
    qScript.inQueueArchyYaml = 'inqueueCall:\n  name: "Broken_IQ"\n';
    validateScriptArchyYamls(qScript);
    expect(qScript.readiness).toBe('HIGH');
    expect(qScript.readinessReasons.some((r) => r.includes('In-Queue-YAML-Validierungsfehler'))).toBe(true);

    // Invalidate main YAML on linear script -> validateScriptArchyYamls escalates lScript readiness to HIGH
    lScript.archyYaml = 'inboundCall:\n  name: "Broken_Main"\n';
    validateScriptArchyYamls(lScript);
    expect(lScript.readiness).toBe('HIGH');
    expect(lScript.readinessReasons.some((r) => r.includes('Haupt-YAML-Validierungsfehler'))).toBe(true);
  });

  it('GEN-08: exportAllArchyYamlsZipBlob includes secret-redacted admin-prerequisites.json and references it in README.md', async () => {
    const mod = makeModule(
      'Prereq_Flow',
      `
SECTION Start
  ASSIGN "flix-secret-live-999" TO gv_api_key
  SEND REQUEST FlixCheck_HDX, "https://api.flixcheck.com/user/v7/checks"
  GET RESPONSE FlixCheck_HDX, CV_resp
  IF CV_resp = "ERR" THEN
    DISCONNECT
  END IF
  GIVE MUSIC Hold_Music_DE
  WAIT 15
  QUEUE TO SKILLSET Sales_Queue
`
    );
    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([mod]));
    const prereqDoc = buildGenesysAdminPrerequisitesExport(res);

    expect(prereqDoc.schemaVersion).toBe('1.0');
    expect(prereqDoc.counts.inQueueCompanionFlows).toBe(1);
    expect(prereqDoc.counts.adminObjects).toBeGreaterThan(0);
    expect(prereqDoc.adminChecklist.some((item) => item.objectType === 'Queue')).toBe(true);
    expect(prereqDoc.adminChecklist.some((item) => item.objectType === 'In-Queue Call Flow')).toBe(true);
    expect(prereqDoc.detectedPatterns.some((p) => p.patternId === 'inqueue_hold_music')).toBe(true);
    expect(JSON.stringify(prereqDoc)).not.toContain('flix-secret-live-999');

    const zipBlob = await exportAllArchyYamlsZipBlob(res);
    const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const prereqEntry = zip.file('admin-prerequisites.json');
    expect(prereqEntry).toBeTruthy();

    const prereqJsonText = await prereqEntry!.async('string');
    expect(prereqJsonText).not.toContain('flix-secret-live-999');
    const parsedZipPrereq = JSON.parse(prereqJsonText);
    expect(parsedZipPrereq.schemaVersion).toBe('1.0');
    expect(parsedZipPrereq.counts.adminObjects).toBe(prereqDoc.counts.adminObjects);

    const readmeText = await zip.file('README.md')!.async('string');
    expect(readmeText).toContain('admin-prerequisites.json');
    expect(readmeText).toContain('In-Queue Begleit-Flows');
    expect(readmeText).not.toContain('flix-secret-live-999');
  });

  it('GEN-08: generateInteractiveCallflowHtml includes Read-Only Holiday notice, In-Queue validation status, and { flowIR } wrapper', () => {
    const mod = makeModule(
      'Html_Parity_Flow',
      `
SECTION Start
  GIVE MUSIC Wait_Music
  WAIT 10
  QUEUE TO SKILLSET Support_Queue
`
    );
    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([mod]));
    const script = res.scripts[0];
    const prereq = buildGenesysAdminPrerequisitesExport(res);
    const graph = parseCallflowGraph('flowchart TD\nA[Start] --> B[End]');

    const html = generateInteractiveCallflowHtml('GEN-08 Parity', '<svg></svg>', graph, 'dark', {
      genesysProfiles: {
        'strict-review': {
          profileKey: 'strict-review',
          modeLabel: 'Strict Holiday Review',
          generatedAt: res.generatedAt,
          overallReadiness: res.overallReadiness,
          compatibilityStubMode: false,
          resolvedTargetEnabled: false,
          holidayLookupTarget: 'dataAction',
          summary: {
            totalScripts: res.summary.totalScripts,
            lowCount: res.summary.lowCount,
            mediumCount: res.summary.mediumCount,
            highCount: res.summary.highCount,
            commonModuleCount: res.summary.commonModuleCount,
            yamlValidScriptCount: res.summary.yamlValidScriptCount,
            yamlErrorCount: res.summary.yamlErrorCount,
            totalIrFindings: res.summary.totalIrFindings,
            totalWarnings: res.summary.totalWarnings,
            backwardGotoScripts: res.summary.backwardGotoScripts,
            multiSkillsetScripts: res.summary.multiSkillsetScripts,
            brokenLinks: res.summary.brokenLinks,
            totalPrunedDeadPaths: res.summary.totalPrunedDeadPaths,
            totalNormalizedTargets: res.summary.totalNormalizedTargets,
          },
          masterGenesysMermaid: res.masterGenesysMermaid,
          adminPrerequisites: prereq,
          scripts: [
            {
              viewKey: `script:${script.scriptNumber}`,
              cleanName: script.cleanName,
              scriptNumber: script.scriptNumber,
              fileName: script.fileName,
              targetFlowType: script.targetFlowType,
              archyFilename: script.archyFilename,
              readiness: script.readiness,
              readinessReasons: script.readinessReasons,
              yamlValid: script.yamlValidation.isValid,
              yamlErrorCount: script.yamlValidation.errors.length,
              branchNodeCount: script.migrationGraph.diagnostics.branchNodeCount,
              prunedDeadPathCount: script.metrics.prunedDeadPathCount,
              inQueueArchyFilename: script.inQueueArchyFilename,
              inQueueYamlValid: script.inQueueYamlValidation?.isValid ?? true,
              inQueueYamlErrorCount: script.inQueueYamlValidation?.errors.length ?? 0,
            },
          ],
        },
      },
    });

    expect(html).toContain('Read-Only-Ansicht (HTML-Snapshot)');
    expect(html).toContain('In-Queue Begleit-Flow (');
    expect(html).toContain('In-Queue Begleit-Flows:');
    expect(html).toContain('JSON.stringify({ flowIR: parsedIr }, null, 2)');
    expect(html).toContain('admin-prerequisites.json');
  });

  it('GEN-09: extracts sequential post-QUEUE TO SKILLSET wait steps before pruneDeadPaths without losing them', () => {
    const postQueueMod = makeModule(
      'Post_Queue_Linear',
      `
SECTION Start
  GIVE RAN Greeting_1001
  QUEUE TO SKILLSET Sales_DE
  GIVE MUSIC Hold_DE
  WAIT 15
  GIVE RAN Still_Waiting_1002
  ASSIGN 80 TO PRIORITY
  OFFER CALLBACK Sales_Callback
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([postQueueMod]));
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.inQueueYamlValidation?.isValid).toBe(true);
    expect(script.metrics.prunedDeadPathCount).toBe(0);

    const segments = script.migrationGraph.diagnostics.inQueueSegments || [];
    expect(segments).toHaveLength(1);
    expect(segments[0].hasComplexLogicReview).toBe(false);
    expect(segments[0].steps.map((s) => s.kind)).toEqual([
      'playHoldMusic',
      'delay',
      'playAudio',
      'setPriority',
      'createCallback',
    ]);

    const mainQueueStep = script.migrationGraph.tasks[0].steps.find(
      (s) => s.kind === 'transferToAcd'
    );
    expect(mainQueueStep?.inQueueSegment?.steps).toHaveLength(5);
    expect(script.flowIR.meta.inQueueSegments?.[0]?.steps).toHaveLength(5);

    expect(script.warnings.some((w) => w.code === 'IN_QUEUE_FLOW_REQUIRED')).toBe(true);
    expect(script.warnings.some((w) => w.code === 'IN_QUEUE_COMPLEX_LOGIC_REVIEW')).toBe(false);
    expect(script.flowIR.findings.some((f) => f.code === 'WAIT_SOURCE_ONLY_HINT')).toBe(false);

    expect(script.inQueueArchyYaml).toBeDefined();
    expect(script.inQueueArchyYaml).toContain('holdMusic:');
    expect(script.inQueueArchyYaml).toContain('playAudio:');
    expect(script.inQueueArchyYaml).toContain('Prompt.Still_Waiting_1002');
    expect(script.inQueueArchyYaml).toContain('setPriority:');
    expect(script.inQueueArchyYaml).toContain('lit: 80');
    expect(script.inQueueArchyYaml).toContain('createCallback:');
    expect(script.inQueueArchyYaml).toContain('Sales_Callback');
    expect(validateArchyYaml(script.inQueueArchyYaml || '').isValid).toBe(true);
  });

  it('GEN-09: follows queue-related GOTO wait-loop continuations after QUEUE TO SKILLSET safely', () => {
    const gotoWaitLoopMod = makeModule(
      'Post_Queue_Goto_Loop',
      `
SECTION Start
  GIVE RAN Welcome_1001
  QUEUE TO SKILLSET Support_DE
  GOTO Wait_Loop
SECTION Wait_Loop
  GIVE MUSIC Hold_Support
  WAIT 20
  GIVE RAN Queue_Update
  GOTO Wait_Loop
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([gotoWaitLoopMod]));
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.inQueueYamlValidation?.isValid).toBe(true);
    expect(script.metrics.prunedDeadPathCount).toBe(0);
    // Followed Wait_Loop must NOT be reported as a discarded dead unreachable task
    expect(script.flowIR.findings.some((f) => f.code === 'UNREACHABLE_TASK_PRUNED')).toBe(false);
    expect(script.flowIR.findings.some((f) => f.code === 'WAIT_SOURCE_ONLY_HINT')).toBe(false);

    const segments = script.migrationGraph.diagnostics.inQueueSegments || [];
    expect(segments).toHaveLength(1);
    expect(segments[0].hasComplexLogicReview).toBe(false);
    expect(segments[0].followedSections).toEqual(['Wait_Loop']);
    expect(segments[0].steps.map((s) => s.kind)).toEqual([
      'playHoldMusic',
      'delay',
      'playAudio',
      'loop',
    ]);
    expect(script.inQueueArchyYaml).toContain('holdMusic:');
    expect(script.inQueueArchyYaml).toContain('Prompt.Queue_Update');
    expect(script.inQueueArchyYaml).toContain('loop:');
    expect(validateArchyYaml(script.inQueueArchyYaml || '').isValid).toBe(true);
  });

  it('GEN-09: flags ambiguous/complex post-queue branching conservatively with IN_QUEUE_COMPLEX_LOGIC_REVIEW instead of false automation', () => {
    const complexPostQueueMod = makeModule(
      'Post_Queue_Complex_Review',
      `
ASSIGN "0" TO LV_RetryCount
SECTION Start
  QUEUE TO SKILLSET Sales_DE
  GIVE MUSIC Hold_DE
  WAIT 15
  IF LV_RetryCount = "2" THEN
    TRANSFER TO +4930123456
  ELSE
    SEND REQUEST Oracle_Check_Wait
  END IF
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([complexPostQueueMod]));
    const script = res.scripts[0];

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.inQueueYamlValidation?.isValid).toBe(true);

    const segments = script.migrationGraph.diagnostics.inQueueSegments || [];
    expect(segments).toHaveLength(1);
    expect(segments[0].hasComplexLogicReview).toBe(true);
    // Preceding safe wait steps are preserved, complex IF/TRANSFER/Oracle branch is NOT auto-converted
    expect(segments[0].steps.map((s) => s.kind)).toEqual(['playHoldMusic', 'delay']);
    expect(script.warnings.some((w) => w.code === 'IN_QUEUE_COMPLEX_LOGIC_REVIEW')).toBe(true);
    expect(
      script.flowIR.findings.some((f) => f.code === 'IN_QUEUE_COMPLEX_LOGIC_REVIEW')
    ).toBe(true);
    expect(script.irValidation.commentParityOk).toBe(true);
    expect(script.archyYaml).toContain('OFFENE MIGRATIONSFRAGE');
    expect(script.inQueueArchyYaml).toContain('IN_QUEUE_COMPLEX_LOGIC_REVIEW');
    expect(script.inQueueArchyYaml).not.toContain('transferToNumber:');
    expect(script.inQueueArchyYaml).not.toContain('callDataAction:');
    expect(script.readiness).toBe('MEDIUM');

    // Unmapped dynamic WAIT after QUEUE TO SKILLSET also triggers review instead of silent dead-path hint
    const dynamicWaitMod = makeModule(
      'Post_Queue_Dynamic_Wait',
      `
SECTION Start
  QUEUE TO SKILLSET Support_DE
  WAIT LV_CustomWaitSec
`
    );
    const dynScript = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([dynamicWaitMod])
    ).scripts[0];
    expect(
      dynScript.flowIR.findings.some((f) => f.code === 'IN_QUEUE_COMPLEX_LOGIC_REVIEW')
    ).toBe(true);
    expect(dynScript.flowIR.findings.some((f) => f.code === 'WAIT_SOURCE_ONLY_HINT')).toBe(false);
  });

  it('GEN-09: continues pruning defensive DISCONNECT after QUEUE TO SKILLSET and dead code after DISCONNECT', () => {
    const deadAfterDisconnectMod = makeModule(
      'Dead_After_Disconnect',
      `
SECTION Start
  GIVE RAN Welcome_1001
  DISCONNECT
  GIVE MUSIC Dead_Hold_Music
  WAIT 30
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([deadAfterDisconnectMod]));
    const script = res.scripts[0];

    expect(script.metrics.prunedDeadPathCount).toBe(2);
    expect(script.migrationGraph.diagnostics.inQueueSegments).toBeUndefined();
    expect(script.warnings.some((w) => w.code === 'IN_QUEUE_COMPLEX_LOGIC_REVIEW')).toBe(false);
    expect(script.flowIR.findings.some((f) => f.code === 'WAIT_SOURCE_ONLY_HINT')).toBe(true);
  });

  it('GEN-10: generates structured loop-based inqueueCall YAML with paired WAIT duration, playAudio, setPriority, and post-loop createCallback exit', () => {
    const postQueueMod = makeModule(
      'GEN10_Structured_Loop',
      `
SECTION Start
  GIVE RAN Greeting_1001
  QUEUE TO SKILLSET Sales_DE
  GIVE MUSIC Hold_DE
  WAIT 15
  GIVE RAN Still_Waiting_1002
  ASSIGN 80 TO PRIORITY
  OFFER CALLBACK Sales_Callback
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([postQueueMod]));
    const script = res.scripts[0];
    const inqYaml = script.inQueueArchyYaml || '';

    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.inQueueYamlValidation?.isValid).toBe(true);
    expect(validateArchyYaml(inqYaml).isValid).toBe(true);

    // Loop wrapper with maxLoopCount and paired WAIT duration inside holdMusic
    expect(inqYaml).toContain('- loop:');
    expect(inqYaml).toContain('maxLoopCount: 5');
    expect(inqYaml).toContain('# WAIT-Takt: Avaya WAIT 15s');
    expect(inqYaml).toContain('- holdMusic:');
    expect(inqYaml).toContain('seconds: 15');
    expect(inqYaml).toContain('- playAudio:');
    expect(inqYaml).toContain('Prompt.Still_Waiting_1002');
    expect(inqYaml).toContain('- setPriority:');
    expect(inqYaml).toContain('lit: 80');

    // Trailing createCallback is placed as post-loop exit after loop.actions with success->disconnect
    const loopIdx = inqYaml.indexOf('          - loop:');
    const exitCommentIdx = inqYaml.indexOf('# Post-Loop Exit');
    const cbIdx = inqYaml.indexOf('          - createCallback:');
    expect(loopIdx).toBeGreaterThan(-1);
    expect(exitCommentIdx).toBeGreaterThan(loopIdx);
    expect(cbIdx).toBeGreaterThan(exitCommentIdx);
    expect(inqYaml).toContain('name: "Sales_Callback"');
    expect(inqYaml).toContain('- disconnect:');
    // Set Priority remains inside In-Queue flow, not emitted as standalone action in Inbound flow
    expect(script.archyYaml).not.toContain('setPriority:');
  });

  it('GEN-10: places GOTO wait-loop steps inside loop without inventing synthetic exits on complex review flows', () => {
    const gotoWaitLoopMod = makeModule(
      'GEN10_Goto_Loop',
      `
SECTION Start
  QUEUE TO SKILLSET Support_DE
  GOTO Wait_Loop
SECTION Wait_Loop
  GIVE MUSIC Hold_Support
  WAIT 20
  GIVE RAN Queue_Update
  GOTO Wait_Loop
`
    );

    const gotoRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([gotoWaitLoopMod]));
    const gotoYaml = gotoRes.scripts[0].inQueueArchyYaml || '';
    expect(gotoRes.scripts[0].inQueueYamlValidation?.isValid).toBe(true);
    expect(gotoYaml).toContain('          - loop:');
    expect(gotoYaml).toContain('                - holdMusic:');
    expect(gotoYaml).toContain('seconds: 20');
    expect(gotoYaml).toContain('                - playAudio:');
    expect(gotoYaml).toContain('Prompt.Queue_Update');
    // No synthetic disconnect or callback invented when none exists in Avaya source
    expect(gotoYaml).not.toContain('- disconnect:');
    expect(gotoYaml).not.toContain('- createCallback:');

    const complexPostQueueMod = makeModule(
      'GEN10_Complex_Review',
      `
ASSIGN "0" TO LV_RetryCount
SECTION Start
  QUEUE TO SKILLSET Sales_DE
  GIVE MUSIC Hold_DE
  WAIT 15
  IF LV_RetryCount = "2" THEN
    TRANSFER TO +4930123456
  END IF
`
    );

    const complexRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([complexPostQueueMod]));
    const complexYaml = complexRes.scripts[0].inQueueArchyYaml || '';
    expect(complexRes.scripts[0].inQueueYamlValidation?.isValid).toBe(true);
    expect(complexYaml).toContain('# OFFENE MIGRATIONSFRAGE (IN_QUEUE_COMPLEX_LOGIC_REVIEW)');
    expect(complexYaml).toContain('          - loop:');
    expect(complexYaml).toContain('seconds: 15');
    expect(complexYaml).not.toContain('- disconnect:');
    expect(complexYaml).not.toContain('transferToNumber:');
  });

  it('GEN-10: removes inline wait nodes from Inbound Mermaid main path and renders structured GC_INQUEUE_COMPANION subgraph', () => {
    const preAndPostHoldMod = makeModule(
      'GEN10_Mermaid_Clean',
      `
SECTION Start
  GIVE RAN Welcome_1001
  GIVE MUSIC Pre_Hold_Music
  WAIT 10
  QUEUE TO SKILLSET Sales_DE
  GIVE MUSIC Post_Hold_Music
  WAIT 15
  GIVE RAN Still_Waiting_1002
  ASSIGN 75 TO PRIORITY
  OFFER CALLBACK Sales_Callback
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([preAndPostHoldMod]));
    const script = res.scripts[0];
    const mmd = script.genesysMermaid;

    // Inbound main path must NOT contain inline playHoldMusic or delay nodes
    expect(mmd).not.toContain('Hold Music (In-Queue):');
    expect(mmd).not.toContain('Delay (In-Queue):');

    // Companion In-Queue subgraph must render structured loop, steps, and post-loop callback exit
    expect(mmd).toContain('subgraph GC_INQUEUE_COMPANION["Begleit-Flow: In-Queue Call Flow"]');
    expect(mmd).toContain('GC_INQ_FLOW(["In-Queue Call Flow:');
    expect(mmd).toContain('GC_INQ_LOOP_');
    expect(mmd).toContain('Hold Music: Pre_Hold_Music (WAIT 10s)');
    expect(mmd).toContain('Hold Music: Post_Hold_Music (WAIT 15s)');
    expect(mmd).toContain('Play Audio: Prompt.Still_Waiting_1002');
    expect(mmd).toContain('Set Priority: 75');
    expect(mmd).toContain('Create Callback: Sales_Callback (Call.Ani)');
    expect(mmd).toContain('Disconnect (Callback Created)');

    // Graph parser compatibility + metadata integrity
    const parsed = parseCallflowGraph(mmd);
    expect(parsed.nodes.size).toBeGreaterThan(0);
    expect(parsed.edges.length).toBeGreaterThan(0);
    expect(script.genesysNodeMetaById?.GC_INQ_FLOW?.flowType).toBe('inqueueCall');
    expect(script.genesysNodeMetaById?.GC_INQ_FLOW?.inQueuePhase).toBe(true);
    const mainHoldMeta = Object.values(script.genesysNodeMetaById || {}).filter(
      (m) => (m.kind === 'playHoldMusic' || m.kind === 'delay') && !m.nodeId.startsWith('GC_INQ_')
    );
    expect(mainHoldMeta).toHaveLength(0);
  });
});

describe('GEN-11 & GEN-12: 4-Class Backward GOTO Loops & PriorityMappingPolicy', () => {
  it('GEN-11: lifts real body statements into structured_single_entry_loop and dtmf_retry_loop without dummy LOOP_RETRY_STEP and renders loop body in Mermaid', () => {
    const structuredMod = makeModule(
      'GEN11_Structured_And_Dtmf_Loop',
      `
SECTION Pin_Entry
  GIVE RAN Enter_Pin_Prompt
  COLLECT 4 DIGITS INTO LV_Pin
  IF LV_Pin = "0000" THEN
    GIVE RAN Invalid_Pin_Prompt
    GOTO Pin_Entry
  END IF
  QUEUE TO SKILLSET VIP_Service
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([structuredMod]));
    const script = res.scripts[0];

    // No dummy LOOP_RETRY_STEP or "Wiederhole Abschnitt" anywhere
    expect(script.archyYaml).not.toContain('Wiederhole Abschnitt');
    expect(script.actions.some((a) => a.avayaCommand === 'LOOP_RETRY_STEP')).toBe(false);

    // Classified as dtmf_retry_loop with real body statements
    const loopAct = script.actions.find((a) => a.kind === 'loop');
    expect(loopAct).toBeDefined();
    expect(loopAct?.loopClass).toBe('dtmf_retry_loop');
    expect(loopAct?.hasUnstructuredCycle).toBeFalsy();

    // YAML contains loop with real playAudio & collectInput inside loop.actions and transferToAcd after loop
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.archyYaml).toContain('- loop:');
    expect(script.archyYaml).toContain('collectInput:');
    expect(script.archyYaml).toContain('transferToAcd:');

    // FlowIR renderArchyYamlFromFlowIR also renders real loop.actions and passes comment parity
    const irRendered = renderArchyYamlFromFlowIR(script.flowIR);
    expect(irRendered).toContain('- loop:');
    expect(irRendered).toContain('collectInput:');
    expect(verifyFlowIRCommentParity(script.flowIR).isSynchronized).toBe(true);

    // Mermaid renders loop node + Schleifenkoerper + dashed repeat edge + Nach Loop / Exit
    expect(script.genesysMermaid).toContain('dtmf_retry_loop');
    expect(script.genesysMermaid).toContain('Schleifenkoerper');
    expect(script.genesysMermaid).toContain('Wiederholen (max 5)');
    expect(script.genesysMermaid).toContain('Nach Loop / Exit');
  });

  it('GEN-11: flags cross-section or multi-entry backward GOTO cycles as unstructured_cycle with UNSTRUCTURED_GOTO_CYCLE error/blocker and empty body', () => {
    const unstructuredMod = makeModule(
      'GEN11_Unstructured_CrossSection_Cycle',
      `
SECTION Entry_A
  GIVE RAN Welcome_100
  GOTO Step_B
SECTION Step_B
  GIVE RAN Info_200
  GOTO Entry_A
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([unstructuredMod]));
    const script = res.scripts[0];

    // Classified as unstructured_cycle with UNSTRUCTURED_GOTO_CYCLE finding (ERROR) & blocker warning
    expect(
      script.warnings.some(
        (w) => w.code === 'UNSTRUCTURED_GOTO_CYCLE' && w.severity === 'blocker'
      )
    ).toBe(true);
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'UNSTRUCTURED_GOTO_CYCLE' && f.severity === 'ERROR'
      )
    ).toBe(true);
    expect(script.irValidation.errorCount).toBeGreaterThan(0);
    expect(script.readiness).toBe('HIGH');
    expect(
      script.readinessReasons.some((r) => r.includes('UNSTRUCTURED_GOTO_CYCLE'))
    ).toBe(true);

    // Loop has empty actions: [] instead of fake dummy playAudio
    expect(script.archyYaml).toContain('UNSTRUCTURED_GOTO_CYCLE');
    expect(script.archyYaml).not.toContain('Wiederhole Abschnitt');
    expect(script.yamlValidation.isValid).toBe(true);
    expect(script.genesysMermaid).toContain('Loop (UNSTRUCTURED CYCLE)');
  });

  it('GEN-12: supports raw_with_mandatory_review (default with PRIORITY_SCALE_REVIEW) and inverted_linear priority mapping policies', () => {
    const prioMod = makeModule(
      'GEN12_Priority_Policy',
      `
SECTION Main
  IF CLID = "+4989123456" THEN
    ASSIGN 2 TO PRIORITY
  ELSE
    ASSIGN 10 TO PRIORITY
  END IF
  GOTO Route_Target
SECTION Route_Target
  QUEUE TO SKILLSET Premium_Service
  GIVE MUSIC Hold_100
  WAIT 20
  ASSIGN 1 TO PRIORITY
`
    );

    // 1. Default policy: raw_with_mandatory_review
    const rawRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([prioMod]));
    const rawScript = rawRes.scripts[0];

    expect(rawRes.priorityMappingPolicy?.mode).toBe('raw_with_mandatory_review');
    expect(rawScript.warnings.some((w) => w.code === 'PRIORITY_SCALE_REVIEW')).toBe(true);
    expect(
      rawScript.flowIR.findings.some(
        (f) => f.code === 'PRIORITY_SCALE_REVIEW' && f.severity === 'WARN'
      )
    ).toBe(true);
    expect(
      rawScript.readinessReasons.some((r) => r.includes('PRIORITY_SCALE_REVIEW'))
    ).toBe(true);

    // Pre-queue priority (2 from IF branch) propagated across SECTION fallthrough/GOTO to transferToAcd.priority
    expect(rawScript.archyYaml).toContain('transferToAcd:');
    expect(rawScript.archyYaml).toMatch(/priority:\s+lit:\s+2/);
    expect(rawScript.archyYaml).toContain('PRIORITY_SCALE_REVIEW');

    // Post-queue priority (1 after QUEUE TO SKILLSET) is ONLY in inQueueArchyYaml loop, without duplicate pre-queue initialPriority
    expect(rawScript.inQueueArchyYaml).toBeDefined();
    const inQueueSetPrioMatches =
      rawScript.inQueueArchyYaml?.match(/^\s*-\s+setPriority:/gm) || [];
    expect(inQueueSetPrioMatches).toHaveLength(1);
    expect(rawScript.inQueueArchyYaml).toMatch(/priority:\s+lit:\s+1/);
    expect(rawScript.yamlValidation.isValid).toBe(true);
    expect(rawScript.inQueueYamlValidation?.isValid).toBe(true);

    // 2. Opt-in policy: inverted_linear (Avaya 1..100 -> Genesys 100..1)
    const invRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([prioMod]), {
      priorityMappingPolicy: {
        mode: 'inverted_linear',
        avayaScaleMax: 100,
        genesysScaleMax: 100,
      },
    });
    const invScript = invRes.scripts[0];

    expect(invRes.priorityMappingPolicy?.mode).toBe('inverted_linear');
    expect(invScript.warnings.some((w) => w.code === 'PRIORITY_SCALE_REVIEW')).toBe(false);
    expect(
      invScript.flowIR.findings.some((f) => f.code === 'PRIORITY_SCALE_REVIEW')
    ).toBe(false);

    // Avaya 2 -> Genesys 99 on Inbound transferToAcd.priority; Avaya 1 -> Genesys 100 in In-Queue loop
    expect(invScript.archyYaml).toMatch(/priority:\s+lit:\s+99/);
    expect(invScript.archyYaml).toContain('[inverted_linear: Avaya 2 -> Genesys 99]');
    expect(invScript.inQueueArchyYaml).toMatch(/priority:\s+lit:\s+100/);
    expect(invScript.inQueueArchyYaml).toContain('[inverted_linear: Avaya 1 -> Genesys 100]');
    expect(invScript.yamlValidation.isValid).toBe(true);
    expect(invScript.inQueueYamlValidation?.isValid).toBe(true);
  });
});

describe('GEN-13: Parameterized Language, Prompt, Telephony & Division Model', () => {
  it('GEN-13: maps SET LANGUAGE aliases, emits supportedLanguages block, and raises UNMAPPED_LANGUAGE_CODE on unknown languages', () => {
    const langMod = makeModule(
      'GEN13_Lang_Flow',
      `
SECTION Start
  SET LANGUAGE "FRENCH"
  GIVE RAN Welcome_FR
  SET LANGUAGE "klingon"
  GIVE RAN Welcome_Fallback
  QUEUE TO SKILLSET International_Desk
`
    );

    const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([langMod]), {
      defaultLanguage: 'en-us',
    });
    const script = res.scripts[0];

    expect(res.defaultLanguage).toBe('en-us');
    expect(script.flowIR.meta.defaultLanguage).toBe('en-us');
    expect(script.flowIR.meta.supportedLanguages).toContain('en-us');
    expect(script.flowIR.meta.supportedLanguages).toContain('fr-fr');

    // Main YAML and FlowIR YAML contain defaultLanguage and supportedLanguages block
    expect(script.archyYaml).toContain('defaultLanguage: en-us');
    expect(script.archyYaml).toContain('supportedLanguages:');
    expect(script.archyYaml).toContain('en-us:\n      defaultLanguageSkill:\n        noValue: true');
    expect(script.archyYaml).toContain('fr-fr:\n      defaultLanguageSkill:\n        noValue: true');
    expect(script.yamlValidation.isValid).toBe(true);

    const irYaml = renderArchyYamlFromFlowIR(script.flowIR);
    expect(irYaml).toContain('defaultLanguage: en-us');
    expect(irYaml).toContain('supportedLanguages:');
    expect(irYaml).toContain('fr-fr:');
    expect(validateArchyYaml(irYaml).isValid).toBe(true);

    // Unknown language "klingon" triggers UNMAPPED_LANGUAGE_CODE warning + FlowIR finding + fallback to defaultLanguage (en-us)
    expect(
      script.warnings.some((w) => w.code === 'UNMAPPED_LANGUAGE_CODE' && w.severity === 'warning')
    ).toBe(true);
    expect(
      script.flowIR.findings.some(
        (f) => f.code === 'UNMAPPED_LANGUAGE_CODE' && f.severity === 'WARN'
      )
    ).toBe(true);
    expect(script.archyYaml).toContain('UNMAPPED_LANGUAGE_CODE');
    expect(script.archyYaml).toContain('lit: "en-us"');
    expect(verifyFlowIRCommentParity(script.flowIR).isSynchronized).toBe(true);
    expect(
      script.readinessReasons.some((r) => r.includes('UNMAPPED_LANGUAGE_CODE'))
    ).toBe(true);
  });

  it('GEN-13: emits division when targetDivision is configured and omits it by default', () => {
    const divMod = makeModule(
      'GEN13_Division_Flow',
      `
SECTION Start
  GIVE RAN Welcome_1001
  QUEUE TO SKILLSET Sales_DE
  GIVE MUSIC Hold_DE
  WAIT 15
`
    );

    // 1. Default: no division emitted
    const defaultRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([divMod]));
    const defaultScript = defaultRes.scripts[0];
    expect(defaultScript.archyYaml).not.toContain('  division:');
    expect(defaultScript.inQueueArchyYaml).not.toContain('  division:');

    // 2. Configured targetDivision: emitted in main YAML, In-Queue YAML, and FlowIR YAML
    const divRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([divMod]), {
      targetDivision: 'DACH_Production',
    });
    const divScript = divRes.scripts[0];
    expect(divRes.targetDivision).toBe('DACH_Production');
    expect(divScript.archyYaml).toContain('  division: "DACH_Production"');
    expect(divScript.inQueueArchyYaml).toContain('  division: "DACH_Production"');
    expect(divScript.yamlValidation.isValid).toBe(true);
    expect(divScript.inQueueYamlValidation?.isValid).toBe(true);

    const irYaml = renderArchyYamlFromFlowIR(divScript.flowIR);
    expect(irYaml).toContain('  division: "DACH_Production"');
    expect(validateArchyYaml(irYaml).isValid).toBe(true);
  });

  it('GEN-13: supports audioBindingMode user_prompt_ref and tts_placeholder across playAudio, collectInput, and holdMusic', () => {
    const audioMod = makeModule(
      'GEN13_Audio_Binding',
      `
SECTION Start
  GIVE RAN Welcome_Greeting_DE
  GIVE MUSIC Hold_Music_Main
  WAIT 15
  COLLECT 4 DIGITS INTO LV_Pin
  QUEUE TO SKILLSET Service_DE
`
    );

    // 1. Default tts_placeholder
    const ttsRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([audioMod]));
    const ttsScript = ttsRes.scripts[0];
    expect(ttsRes.audioBindingMode).toBe('tts_placeholder');
    expect(ttsScript.archyYaml).toContain('tts: "Ansage Prompt.Welcome_Greeting_DE"');
    expect(ttsScript.inQueueArchyYaml).toContain(
      'tts: "Wartemusik Hold_Music_Main — Bitte haben Sie einen Moment Geduld."'
    );
    expect(ttsScript.yamlValidation.isValid).toBe(true);
    expect(ttsScript.inQueueYamlValidation?.isValid).toBe(true);

    // 2. Opt-in user_prompt_ref
    const promptRefRes = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([audioMod]), {
      audioBindingMode: 'user_prompt_ref',
    });
    const promptRefScript = promptRefRes.scripts[0];
    expect(promptRefRes.audioBindingMode).toBe('user_prompt_ref');
    expect(promptRefScript.archyYaml).toContain(
      'exp: "AudioPlaybackOptions(Prompt.Welcome_Greeting_DE, true)"'
    );
    expect(promptRefScript.archyYaml).toContain(
      'exp: "AudioPlaybackOptions(Prompt.DTMF_Input, true)"'
    );
    expect(promptRefScript.inQueueArchyYaml).toContain(
      'exp: "AudioPlaybackOptions(Prompt.Hold_Music_Main, true)"'
    );
    expect(promptRefScript.yamlValidation.isValid).toBe(true);
    expect(promptRefScript.inQueueYamlValidation?.isValid).toBe(true);

    const irYaml = renderArchyYamlFromFlowIR(promptRefScript.flowIR);
    expect(irYaml).toContain('exp: "AudioPlaybackOptions(Prompt.Welcome_Greeting_DE, true)"');
    expect(validateArchyYaml(irYaml).isValid).toBe(true);
  });

  it('GEN-13: applies defaultCountryCallingCode, targetClassificationOverrides, and emits CALLBACK_NUMBER_REVIEW on createCallback', () => {
    const telMod = makeModule(
      'GEN13_Telephony_Callback',
      `
SECTION Start
  IF CLID = "VIP" THEN
    OFFER CALLBACK Service_Callback
  ELSE
    ROUTE TO 0123456789
  END IF
`
    );
    const overrideQueueMod = makeModule(
      'GEN13_Override_Queue',
      `
SECTION Start
  ROUTE TO 0800999888
`
    );

    // 1. Custom defaultCountryCallingCode (+43) & CALLBACK_NUMBER_REVIEW & targetClassificationOverrides
    const atRes = translateAvayaWorkspaceToGenesys(
      buildScriptWorkspace([telMod, overrideQueueMod]),
      {
        defaultCountryCallingCode: '+43',
        targetClassificationOverrides: {
          '0800999888': 'internal-queue',
        },
      }
    );

    const telScript = atRes.scripts.find((s) => s.cleanName.includes('GEN13_Telephony_Callback'))!;
    const ovrScript = atRes.scripts.find((s) => s.cleanName.includes('GEN13_Override_Queue'))!;

    // 0123456789 normalized with +43 instead of +49
    expect(telScript.archyYaml).toContain('lit: "+43123456789"');
    expect(telScript.yamlValidation.isValid).toBe(true);

    // CALLBACK_NUMBER_REVIEW emitted for OFFER CALLBACK
    expect(
      telScript.warnings.some(
        (w) => w.code === 'CALLBACK_NUMBER_REVIEW' && w.severity === 'warning'
      )
    ).toBe(true);
    expect(
      telScript.flowIR.findings.some(
        (f) => f.code === 'CALLBACK_NUMBER_REVIEW' && f.severity === 'WARN'
      )
    ).toBe(true);
    expect(telScript.archyYaml).toContain('CALLBACK_NUMBER_REVIEW');
    expect(verifyFlowIRCommentParity(telScript.flowIR).isSynchronized).toBe(true);
    expect(
      telScript.readinessReasons.some((r) => r.includes('CALLBACK_NUMBER_REVIEW'))
    ).toBe(true);

    // 0800999888 overridden to internal-queue -> transferToAcd instead of external-e164 transferToNumber
    expect(ovrScript.archyYaml).toContain('- transferToAcd:');
    expect(ovrScript.archyYaml).toContain('name: "S_0800999888"');
    expect(ovrScript.archyYaml).not.toContain('transferToNumber:');
    expect(ovrScript.yamlValidation.isValid).toBe(true);
  });

  it('GEN-13: enriches inventory prompts_wavs items with promptSlug and audioBindingRef and forwards GEN-13 options', () => {
    const invMod = makeModule(
      'GEN13_Inventory_Prompts',
      `
SECTION Start
  PLAY PROMPT "Welcome_Customer_2026.wav"
  GIVE RAN RAN_9010
  QUEUE TO SKILLSET Billing_Queue
`
    );

    const ws = buildScriptWorkspace([invMod]);
    const bundle = buildWorkspaceInventory(ws, {
      genesysDefaultLanguage: 'en-gb',
      genesysDefaultCountryCallingCode: '+44',
      genesysTargetDivision: 'UK_Division',
      genesysAudioBindingMode: 'user_prompt_ref',
    });

    const promptItems = bundle.items.filter((it) => it.category === 'prompts_wavs');
    expect(promptItems.length).toBeGreaterThanOrEqual(2);

    const wavItem = promptItems.find((it) => it.name.includes('Welcome_Customer_2026'));
    expect(wavItem).toBeDefined();
    expect(wavItem?.promptSlug).toBe('Welcome_Customer_2026');
    expect(wavItem?.audioBindingRef).toBe('Prompt.Welcome_Customer_2026');

    const ranItem = promptItems.find((it) => it.name.includes('RAN_9010'));
    expect(ranItem).toBeDefined();
    expect(ranItem?.promptSlug).toBe('RAN_9010');
    expect(ranItem?.audioBindingRef).toBe('Prompt.RAN_9010');
  });

  describe('GEN-14: FlowIR v1.2 & Single Productive YAML Emitter', () => {
    it('GEN-14: populates FlowIR v1.2 with tasks, taskId, carriedPriority, inQueueSegment, loop.bodyNodes/bodySteps, collectInput details, isInput/isOutput, and division/language metadata', () => {
      const mainMod = makeModule(
        'GEN14_Main_Router',
        `
SECTION Start
  SET LANGUAGE "ENGLISH"
  GIVE RAN Welcome_Prompt
  COLLECT 4 DIGITS INTO CustomerPin_mv
  IF (CustomerPin_mv = "0000") THEN
    GOTO Retry_Section
  END IF
  EXECUTE Shared_Auth_Subflow
  EXECUTE Sub_Helper
  GOTO VIP_Entry

SECTION Retry_Section
  GIVE RAN Retry_Prompt
  ASSIGN RetryCount_mv + 1 TO RetryCount_mv
  IF (RetryCount_mv < 3) THEN
    GOTO Retry_Section
  END IF
  GOTO VIP_Entry

SECTION VIP_Entry
  ASSIGN 2 TO PRIORITY
  QUEUE TO SKILLSET VIP_Support_Queue
  GIVE MUSIC Hold_Theme_1
  WAIT 20
  GIVE RAN Still_Busy_Prompt
`
      );
      const subMod = makeModule(
        'Sub_Helper',
        `
SECTION Start
  ASSIGN "VERIFIED" TO SubStatus_cv
  GIVE RAN Helper_Done
`
      );
      const commonCallerA = makeModule(
        'Caller_A',
        `
SECTION Start
  EXECUTE Shared_Auth_Subflow
  QUEUE TO SKILLSET Default_Q
`
      );
      const commonCallerB = makeModule(
        'Caller_B',
        `
SECTION Start
  EXECUTE Shared_Auth_Subflow
  QUEUE TO SKILLSET Default_Q
`
      );
      const sharedCommon = makeModule(
        'Shared_Auth_Subflow',
        `
SECTION Start
  IF (CallerToken_cv = "VALID") THEN
    ASSIGN "OK" TO AuthResult_cv
  ELSE
    ASSIGN "DENIED" TO AuthResult_cv
  END IF
`
      );

      const ws = buildScriptWorkspace([
        mainMod,
        subMod,
        commonCallerA,
        commonCallerB,
        sharedCommon,
      ]);
      const res = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'de-de',
        targetDivision: 'DACH_Routing',
        defaultCountryCallingCode: '+43',
        audioBindingMode: 'user_prompt_ref',
      });

      const mainScript = res.scripts.find((s) => s.cleanName === 'GEN14_Main_Router')!;
      expect(mainScript).toBeDefined();
      const ir = mainScript.flowIR;

      // 1. FlowIR v1.2 metadata & tasks array
      expect(ir.meta.version).toBe('1.2');
      expect(ir.meta.entryTaskRefId).toBe('Main_Task');
      expect(ir.meta.defaultLanguage).toBe('de-de');
      expect(ir.meta.targetDivision).toBe('DACH_Routing');
      expect(ir.meta.defaultCountryCallingCode).toBe('+43');
      expect(ir.meta.audioBindingMode).toBe('user_prompt_ref');
      expect(ir.meta.supportedLanguages).toContain('de-de');
      expect(ir.meta.supportedLanguages).toContain('en-us');
      expect(Array.isArray(ir.tasks)).toBe(true);
      expect(ir.tasks!.length).toBeGreaterThanOrEqual(2);
      expect(ir.tasks!.some((t) => t.refId === 'Main_Task' && t.kind === 'entry')).toBe(true);
      expect(ir.tasks!.some((t) => t.kind === 'section' || t.kind === 'subscript')).toBe(true);

      // 2. Every node carries taskId
      for (const node of ir.nodes) {
        expect(typeof node.taskId).toBe('string');
        expect(node.taskId!.length).toBeGreaterThan(0);
      }

      // 3. collectInput node carries full DTMF parameters
      const collectNode = ir.nodes.find((n) => n.kind === 'collectInput');
      expect(collectNode).toBeDefined();
      expect(collectNode?.parameters?.targetVariable).toBeDefined();
      expect(collectNode?.parameters?.digitSpec).toBeDefined();
      expect(collectNode?.parameters?.noEntryTimeoutSec).toBeDefined();
      expect(collectNode?.parameters?.interDigitTimeoutSec).toBeDefined();
      expect(collectNode?.parameters?.noEntryTts).toBeDefined();
      expect(collectNode?.parameters?.noMatchTts).toBeDefined();

      // 4. loop node carries bodyNodes & bodySteps
      const loopNode = ir.nodes.find((n) => n.actionType === 'loop');
      expect(loopNode).toBeDefined();
      expect(Array.isArray(loopNode?.bodySteps)).toBe(true);
      expect(loopNode!.bodySteps!.length).toBeGreaterThan(0);
      expect(Array.isArray(loopNode?.bodyNodes)).toBe(true);
      expect(loopNode!.bodyNodes!.length).toBeGreaterThan(0);

      // 5. transferToAcd node carries carriedPriority and attached inQueueSegment
      const acdNode = ir.nodes.find((n) => n.actionType === 'transferToAcd');
      expect(acdNode).toBeDefined();
      expect(typeof acdNode?.carriedPriority).toBe('number');
      expect(acdNode?.parameters?.carriedPriority).toBe(acdNode?.carriedPriority);
      expect(acdNode?.inQueueSegment).toBeDefined();
      expect(acdNode?.inQueueSegment?.sourceQueueTarget).toContain('VIP_Support_Queue');
      expect(acdNode?.inQueueSegment?.steps.length).toBeGreaterThan(0);

      // 6. Common Module variables carry isInput / isOutput flags in FlowIR v1.2
      const commonScript = res.scripts.find((s) => s.cleanName === 'Shared_Auth_Subflow')!;
      expect(commonScript.targetFlowType).toBe('commonModule');
      const tokenVar = commonScript.flowIR.variables.find((v) =>
        v.name.toLowerCase().includes('callertoken')
      );
      const resultVar = commonScript.flowIR.variables.find((v) =>
        v.name.toLowerCase().includes('authresult')
      );
      expect(tokenVar?.isInput).toBe(true);
      expect(resultVar?.isOutput).toBe(true);
    });

    it('GEN-14: uses renderArchyYamlFromFlowIR as the single productive YAML emitter with 100% parity to script.archyYaml and generateArchyYaml', () => {
      const modA = makeModule(
        'GEN14_SingleEmitter_Inbound',
        `
SECTION Start
  GIVE RAN 1001
  COLLECT 1 DIGITS INTO Choice_mv
  IF (Choice_mv = "1") THEN
    GOTO Sub_Sales
  ELSE
    GOTO Sub_Support
  END IF

SECTION Sub_Sales
  ASSIGN 1 TO PRIORITY
  QUEUE TO SKILLSET Sales_DE

SECTION Sub_Support
  GIVE RAN 1002
  IF (Choice_mv = "2") THEN
    GOTO Sub_Sales
  END IF
  TRANSFER TO 0800123456
`
      );

      const ws = buildScriptWorkspace([modA]);
      const res = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'en-gb',
        targetDivision: 'EU_West',
        audioBindingMode: 'user_prompt_ref',
      });
      const script = res.scripts[0];

      const fromFlowIR = renderArchyYamlFromFlowIR(script.flowIR);
      const fromDeprecatedWrapper = generateArchyYaml(script);

      expect(script.archyYaml).toBe(fromFlowIR);
      expect(fromDeprecatedWrapper).toBe(fromFlowIR);
      expect(script.yamlValidation.isValid).toBe(true);
      expect(script.yamlValidation.errors).toHaveLength(0);
      expect(script.avayaView.ergebnisText).toContain('version: "1.2"');
      expect(script.avayaView.ergebnisText).toContain('tasks:');
      expect(script.genesysView.ergebnisText).toBe(fromFlowIR);
    });
  });

  describe('GEN-15: Archy-CLI-Schema-Kalibrierung (archy validate-Gate)', () => {
    it('enforces the 4-state verificationStatus model honestly without fabricating CLI verification', () => {
      expect(ARCHY_VERIFICATION_STATUSES).toEqual([
        'offline_validation_failed',
        'offline_heuristic_validated',
        'pending_archy_cli_verify',
        'archy_cli_verified',
      ]);
      expect(ARCHY_CALIBRATION_HOTSPOTS.length).toBeGreaterThanOrEqual(9);
      expect(buildArchyCliVerifyCommandHint('Sales_Flow.yaml')).toBe(
        'archy validate --file Sales_Flow.yaml'
      );

      // 1. Invalid YAML -> offline_validation_failed (even if cliVerified: true is passed)
      const invalidRes = validateArchyYaml('outboundCall:\n  name: Bad\n', {
        fileName: 'Bad.yaml',
        cliVerified: true,
      });
      expect(invalidRes.isValid).toBe(false);
      expect(invalidRes.verificationStatus).toBe('offline_validation_failed');
      expect(invalidRes.requiresArchyCliVerification).toBe(false);
      expect(invalidRes.cliVerifyCommandHint).toBe('archy validate --file Bad.yaml');

      // 2. Self-contained YAML without target-org dependencies -> offline_heuristic_validated
      const selfContainedYaml = [
        'inboundCall:',
        '  name: Self_Contained_Flow',
        '  defaultLanguage: de-de',
        '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
        '  tasks:',
        '    - task:',
        '        name: Main_Task',
        '        refId: Main_Task',
        '        actions:',
        '          - playAudio:',
        '              name: "Play TTS"',
        '              audio:',
        '                tts: "Guten Tag"',
        '          - disconnect:',
        '              name: "Disconnect"',
      ].join('\n');
      const heuristicRes = validateArchyYaml(selfContainedYaml, {
        fileName: 'Self_Contained_Flow.yaml',
      });
      expect(heuristicRes.isValid).toBe(true);
      expect(heuristicRes.verificationStatus).toBe('offline_heuristic_validated');
      expect(heuristicRes.requiresArchyCliVerification).toBe(false);
      expect(heuristicRes.orgDependencies).toEqual([]);
      expect(heuristicRes.calibratedHotspots).toContain('flowRoot:inboundCall');
      expect(heuristicRes.calibratedHotspots).toContain('audio:tts_placeholder');

      // 3. YAML with org-dependent object (Queue) -> pending_archy_cli_verify
      const orgDepYaml = [
        'inboundCall:',
        '  name: Org_Dep_Flow',
        '  defaultLanguage: de-de',
        '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
        '  tasks:',
        '    - task:',
        '        name: Main_Task',
        '        refId: Main_Task',
        '        actions:',
        '          - transferToAcd:',
        '              name: "Route Sales"',
        '              targetQueue:',
        '                lit:',
        '                  name: "Sales_DE"',
      ].join('\n');
      const pendingRes = validateArchyYaml(orgDepYaml, {
        fileName: 'Org_Dep_Flow.yaml',
      });
      expect(pendingRes.isValid).toBe(true);
      expect(pendingRes.verificationStatus).toBe('pending_archy_cli_verify');
      expect(pendingRes.requiresArchyCliVerification).toBe(true);
      expect(pendingRes.orgDependencies).toContain('queue:Sales_DE');
      expect(pendingRes.cliVerifyCommandHint).toBe('archy validate --file Org_Dep_Flow.yaml');

      // 4. External CLI verification hook confirms CLI run -> archy_cli_verified
      const cliVerifiedRes = validateArchyYaml(orgDepYaml, {
        fileName: 'Org_Dep_Flow.yaml',
        cliVerified: true,
      });
      expect(cliVerifiedRes.isValid).toBe(true);
      expect(cliVerifiedRes.verificationStatus).toBe('archy_cli_verified');
    });

    it('passes all 6 calibration reference cases through the productive FlowIR emitter and verify gate', () => {
      const report = runArchyCalibrationVerifyGate();
      expect(report.totalCases).toBe(6);
      expect(report.allOfflineValid).toBe(true);
      expect(report.passedOfflineCount).toBe(6);
      expect(report.cliVerifiedCount).toBe(0);
      expect(report.offlineHeuristicOnlyCount).toBe(1); // commonModule without org deps
      expect(report.pendingCliVerifyCount).toBe(5);

      const byId = new Map(report.cases.map((c) => [c.id, c]));
      expect(Array.from(byId.keys())).toEqual([
        'inboundCall',
        'commonModule',
        'inqueueCall',
        'switch',
        'callDataAction',
        'supportedLanguages_user_prompt_ref',
      ]);

      for (const refCase of report.cases) {
        expect(refCase.validation.isValid, `Case ${refCase.id} errors: ${JSON.stringify(refCase.validation.errors)}`).toBe(true);
        expect(refCase.validation.detectedFlowType).toBe(refCase.targetFlowType);
        expect(refCase.validation.cliVerifyCommandHint).toBe(
          `archy validate --file ${refCase.fileName}`
        );
        for (const hs of refCase.expectedHotspots) {
          expect(refCase.validation.calibratedHotspots).toContain(hs);
        }
        if (refCase.requiresOrgVerification) {
          expect(refCase.validation.verificationStatus).toBe('pending_archy_cli_verify');
          expect(refCase.validation.requiresArchyCliVerification).toBe(true);
        } else {
          expect(refCase.validation.verificationStatus).toBe('offline_heuristic_validated');
          expect(refCase.validation.requiresArchyCliVerification).toBe(false);
        }
      }

      // Verify specific reference-case details
      const langPromptCase = byId.get('supportedLanguages_user_prompt_ref')!;
      expect(langPromptCase.archyYaml).toContain('division: "Europe_Service_Div"');
      expect(langPromptCase.archyYaml).toContain('supportedLanguages:');
      expect(langPromptCase.archyYaml).toContain('AudioPlaybackOptions(Prompt.');
      expect(langPromptCase.validation.orgDependencies).toContain('division:Europe_Service_Div');
      expect(langPromptCase.validation.orgDependencies).toContain('supportedLanguage:de-de');
      expect(langPromptCase.validation.orgDependencies).toContain('supportedLanguage:en-us');
      expect(
        langPromptCase.validation.orgDependencies.some((d) => d.startsWith('prompt:Prompt.'))
      ).toBe(true);

      // Verify external CLI hook propagates cleanly via buildArchyCalibrationReferenceCases
      const cliConfirmedCases = buildArchyCalibrationReferenceCases({ cliVerified: true });
      expect(
        cliConfirmedCases.every((c) => c.validation.verificationStatus === 'archy_cli_verified')
      ).toBe(true);
    });

    it('detects calibrated schema hotspot violations (supportedLanguages, switch, callDataAction, holdMusic.duration, user_prompt_ref)', () => {
      // 1. Malformed supportedLanguages (invalid tag + missing defaultLanguageSkill + missing defaultLanguage)
      const badSupportedLangsYaml = [
        'inboundCall:',
        '  name: Bad_Langs_Flow',
        '  division: ""',
        '  defaultLanguage: de-de',
        '  supportedLanguages:',
        '    german:',
        '      otherKey: true',
        '    en-us:',
        '      defaultLanguageSkill:',
        '        wrongWrapper: true',
        '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
        '  tasks:',
        '    - task:',
        '        name: Main_Task',
        '        refId: Main_Task',
        '        actions:',
        '          - playAudio:',
        '              name: "Bad Prompt Ref"',
        '              audio:',
        '                exp: "AudioPlaybackOptions(Prompt.123-Bad, maybe)"',
        '          - disconnect:',
        '              name: "End"',
      ].join('\n');
      const badLangRes = validateArchyYaml(badSupportedLangsYaml);
      expect(badLangRes.isValid).toBe(false);
      expect(badLangRes.verificationStatus).toBe('offline_validation_failed');
      expect(
        badLangRes.errors.some((e) => e.field === 'inboundCall.division')
      ).toBe(true);
      expect(
        badLangRes.errors.some(
          (e) =>
            e.code === VALIDATOR_ISSUE_CODES.INVALID_LANGUAGE_CODE &&
            e.field?.includes('supportedLanguages.german')
        )
      ).toBe(true);
      expect(
        badLangRes.errors.some((e) => e.field?.includes('defaultLanguageSkill'))
      ).toBe(true);
      expect(
        badLangRes.errors.some(
          (e) =>
            e.code === VALIDATOR_ISSUE_CODES.INVALID_LANGUAGE_CODE &&
            e.message.includes('defaultLanguage "de-de" fehlt')
        )
      ).toBe(true);
      expect(
        badLangRes.errors.some((e) => e.field === 'playAudio.audio.exp')
      ).toBe(true);

      // 2. Malformed switch + callDataAction (missing value/actions/default.actions, invalid output scope, missing timeout output)
      const badSwitchAndDataActionYaml = [
        'inboundCall:',
        '  name: Bad_Hotspots_Flow',
        '  defaultLanguage: de-de',
        '  startUpRef: "/inboundCall/tasks/task[Main_Task]"',
        '  tasks:',
        '    - task:',
        '        name: Main_Task',
        '        refId: Main_Task',
        '        actions:',
        '          - callDataAction:',
        '              name: "Broken DA"',
        '              dataAction:',
        '                category: "Oracle_Integration"',
        '                dataAction: "LookupCustomer"',
        '              inputs:',
        '                - input:',
        '                    name: "ani"',
        '                    value:',
        '                      wrong: "x"',
        '              successOutputs:',
        '                - output:',
        '                    name: "status"',
        '                    variable: UnscopedVar',
        '              outputs:',
        '                success:',
        '                  actions: []',
        '                failure:',
        '                  actions: []',
        '          - switch:',
        '              name: "Broken Switch"',
        '              evaluate:',
        '                firstTrue: maybe',
        '              cases:',
        '                - case:',
        '                    value:',
        '                      wrong: "1"',
        '              default:',
        '                empty: true',
      ].join('\n');
      const badHsRes = validateArchyYaml(badSwitchAndDataActionYaml);
      expect(badHsRes.isValid).toBe(false);
      expect(
        badHsRes.errors.some((e) => e.field === 'callDataAction.inputs[].input.value')
      ).toBe(true);
      expect(
        badHsRes.errors.some(
          (e) =>
            e.field === 'callDataAction.successOutputs[].output.variable' &&
            e.code === VALIDATOR_ISSUE_CODES.INVALID_VARIABLE_SCOPE
        )
      ).toBe(true);
      expect(
        badHsRes.errors.some((e) => e.field === 'callDataAction.outputs.timeout')
      ).toBe(true);
      expect(badHsRes.errors.some((e) => e.field === 'switch.evaluate')).toBe(true);
      expect(badHsRes.errors.some((e) => e.field === 'switch.cases[].case.value')).toBe(true);
      expect(badHsRes.errors.some((e) => e.field === 'switch.cases[].case.actions')).toBe(true);
      expect(badHsRes.errors.some((e) => e.field === 'switch.default.actions')).toBe(true);

      // 3. Malformed holdMusic.duration (seconds <= 0)
      const badHoldMusicYaml = [
        'inqueueCall:',
        '  name: Bad_Hold_Flow',
        '  defaultLanguage: de-de',
        '  startUpRef: "/inqueueCall/tasks/task[InQueue_Hold_Task]"',
        '  tasks:',
        '    - task:',
        '        name: InQueue_Hold_Task',
        '        refId: InQueue_Hold_Task',
        '        actions:',
        '          - holdMusic:',
        '              name: "Zero Duration Hold"',
        '              audio:',
        '                tts: "Bitte warten"',
        '              duration:',
        '                lit:',
        '                  seconds: 0',
      ].join('\n');
      const badHoldRes = validateArchyYaml(badHoldMusicYaml);
      expect(badHoldRes.isValid).toBe(false);
      expect(
        badHoldRes.errors.some(
          (e) =>
            e.field === 'holdMusic.duration.lit.seconds' &&
            e.code === VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE
        )
      ).toBe(true);
    });

    it('surfaces verificationGate and honest pending_archy_cli_verify status in admin-prerequisites.json and ZIP README', async () => {
      const mod = makeModule(
        'GEN15_Gate_Flow',
        `
SECTION Start
  GIVE MUSIC Hold_DE
  WAIT 15
  QUEUE TO SKILLSET Support_DE
`
      );
      const res = translateAvayaWorkspaceToGenesys(buildScriptWorkspace([mod]));
      const script = res.scripts[0];
      expect(script.yamlValidation.verificationStatus).toBe('pending_archy_cli_verify');
      expect(script.inQueueYamlValidation?.verificationStatus).toBe('pending_archy_cli_verify');

      const prereq = buildGenesysAdminPrerequisitesExport(res);
      expect(prereq.verificationGate.archyCliAvailableInBrowser).toBe(false);
      expect(prereq.verificationGate.verificationMode).toBe('offline_heuristic_calibrated');
      expect(prereq.verificationGate.pendingCliVerifyScriptCount).toBe(1);
      expect(prereq.counts.pendingArchyCliVerifyCount).toBe(1);
      expect(prereq.scripts[0].yamlVerificationStatus).toBe('pending_archy_cli_verify');
      expect(prereq.scripts[0].inQueueYamlVerificationStatus).toBe('pending_archy_cli_verify');
      expect(prereq.scripts[0].requiresArchyCliVerification).toBe(true);
      expect(prereq.scripts[0].cliVerifyCommandHint).toContain('archy validate --file ');
      expect(prereq.scripts[0].inQueueCliVerifyCommandHint).toContain('archy validate --file ');

      const zipBlob = await exportAllArchyYamlsZipBlob(res);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      const readme = await zip.file('README.md')!.async('string');
      expect(readme).toContain('Offline-4-Stufen-Schema');
      expect(readme).toContain('`archy validate`-CLI-Gate gegen Zielorg');

      const zipPrereq = JSON.parse(await zip.file('admin-prerequisites.json')!.async('string'));
      expect(zipPrereq.verificationGate.archyCliAvailableInBrowser).toBe(false);
      expect(zipPrereq.scripts[0].yamlVerificationStatus).toBe('pending_archy_cli_verify');
    });
  });

  describe('GEN-16: Persistenter Projekt-Override-Store (Studio <-> ZIP <-> Callflow.html)', () => {
    it('normalizes and counts all 4 override types while keeping clean backward-compatible defaults', () => {
      const defaults = normalizeGenesysProjectOverrides(undefined);
      expect(defaults).toEqual(DEFAULT_GENESYS_PROJECT_OVERRIDES);
      expect(countActiveGenesysProjectOverrides(defaults).totalCount).toBe(0);

      const normalized = normalizeGenesysProjectOverrides({
        customYamlByScriptKey: {
          ' 1001 ': 'inboundCall:\n  name: "Manual"\n',
          emptyKey: '   ',
        },
        flowTypeOverridesByScriptKey: {
          '1002': 'commonModule',
          '1003': 'invalidFlowType' as unknown as 'inboundCall',
        },
        targetClassificationOverrides: {
          '4711': 'internal-queue',
          '030123456': 'external-e164',
          bad: 'invalidKind' as unknown as 'internal-queue',
        },
        holidayMappingOverrides: {
          enabled: true,
          holidayLookupTarget: 'dataTable',
          variableMappings: {
            Feiertag_GV: { enabled: true, lookupTarget: 'dataTable' },
          },
        },
      });

      expect(Object.keys(normalized.customYamlByScriptKey)).toEqual(['1001']);
      expect(normalized.flowTypeOverridesByScriptKey).toEqual({ '1002': 'commonModule' });
      expect(normalized.targetClassificationOverrides).toEqual({
        '4711': 'internal-queue',
        '030123456': 'external-e164',
      });
      expect(normalized.holidayMappingOverrides.holidayLookupTarget).toBe('dataTable');
      expect(normalized.holidayMappingOverrides.variableMappings?.Feiertag_GV?.lookupTarget).toBe(
        'dataTable'
      );

      const counts = countActiveGenesysProjectOverrides(normalized);
      expect(counts.customYamlCount).toBe(1);
      expect(counts.flowTypeOverrideCount).toBe(1);
      expect(counts.targetClassificationOverrideCount).toBe(2);
      expect(counts.holidayVariableOverrideCount).toBe(1);
      expect(counts.totalCount).toBe(5);
    });

    it('applies customYaml, flowType, targetClassification, and holidayMapping overrides consistently across Analyzer, ZIP, Callflow.html, and Inventory', async () => {
      const mainMod = makeModule(
        'Main_Override_Flow',
        `
SECTION Start
  IF date = Sys_HolidayList_Region THEN
    GIVE RAN Holiday_Closed
    DISCONNECT
  END IF
  GIVE RAN Welcome_Main
  ROUTE CALL 4711
  DISCONNECT
`
      );
      const helperMod = makeModule(
        'Helper_Override_Flow',
        `
SECTION Start
  GIVE RAN Helper_Prompt
  DISCONNECT
`
      );
      const ws = buildScriptWorkspace([mainMod, helperMod]);
      const baseline = translateAvayaWorkspaceToGenesys(ws);
      const mainKey = baseline.scripts.find((s) => s.scriptNumber === 'Main_Override_Flow')!
        .scriptKey;
      const helperKey = baseline.scripts.find((s) => s.scriptNumber === 'Helper_Override_Flow')!
        .scriptKey;

      const manualYaml = [
        'inboundCall:',
        '  name: "Main_Override_Flow_Manual"',
        '  defaultLanguage: "de-de"',
        '  startUpRef: "/inboundCall/tasks/task[Manual_Task]"',
        '  tasks:',
        '    - task:',
        '        name: "Manual_Task"',
        '        refId: "Manual_Task"',
        '        actions:',
        '          - playAudio:',
        '              name: "Manual_Prompt"',
        '              audio:',
        '                tts: "Manuell bearbeitete Ansage"',
        '          - disconnect:',
        '              name: "End_Manual"',
      ].join('\n');

      const overrides: GenesysProjectOverrides = normalizeGenesysProjectOverrides({
        customYamlByScriptKey: {
          [mainKey]: manualYaml,
        },
        flowTypeOverridesByScriptKey: {
          [helperKey]: 'commonModule',
        },
        targetClassificationOverrides: {
          '4711': 'internal-queue',
        },
        holidayMappingOverrides: {
          enabled: true,
          holidayLookupTarget: 'dataTable',
          variableMappings: {
            Sys_HolidayList_Region: { enabled: true, lookupTarget: 'dataTable' },
          },
        },
      });

      const translated = translateAvayaWorkspaceToGenesys(ws, {
        projectOverrides: overrides,
      });

      const mainScript = translated.scriptsByKey[mainKey];
      const helperScript = translated.scriptsByKey[helperKey];

      // 1. Custom YAML override + manual edit marker + preserved generated baseline
      expect(mainScript.isManuallyEditedYaml).toBe(true);
      expect(mainScript.archyYaml).toBe(manualYaml);
      expect(mainScript.generatedArchyYaml).toBeTruthy();
      expect(mainScript.generatedArchyYaml).not.toBe(manualYaml);
      expect(mainScript.yamlValidation.isValid).toBe(true);
      expect(translated.summary.manuallyEditedScriptCount).toBe(1);

      // 2. Target classification override + Holiday DB Data Table override reflected in generated baseline & graph
      expect(mainScript.generatedArchyYaml).toContain('transferToAcd:');
      expect(
        mainScript.migrationGraph.diagnostics.resolvedHolidayLookups?.some(
          (hl) => hl.variableName === 'Sys_HolidayList_Region' && hl.lookupTarget === 'dataTable'
        )
      ).toBe(true);

      // 3. Flow-Type override forces helper script to commonModule
      expect(helperScript.targetFlowType).toBe('commonModule');
      expect(helperScript.flowTypeOverridden).toBe(true);
      expect(helperScript.autoDetectedTargetFlowType).toBe('inboundCall');
      expect(helperScript.archyYaml).toMatch(/^commonModule:/m);
      expect(translated.summary.flowTypeOverrideCount).toBe(1);

      // 4. admin-prerequisites.json carries override flags & summary
      const prereq = buildGenesysAdminPrerequisitesExport(translated);
      expect(prereq.counts.manuallyEditedScriptCount).toBe(1);
      expect(prereq.counts.flowTypeOverrideCount).toBe(1);
      expect(prereq.projectOverrides?.customYamlScriptKeys).toContain(mainKey);
      expect(prereq.scripts.find((s) => s.scriptNumber === 'Main_Override_Flow')?.isManuallyEditedYaml).toBe(
        true
      );
      expect(
        prereq.scripts.find((s) => s.scriptNumber === 'Helper_Override_Flow')?.flowTypeOverridden
      ).toBe(true);

      // 5. ZIP export carries edited YAML, project-overrides.json, and README markers
      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      const exportedMainYaml = await zip.file(`archy-flows/${mainScript.archyFilename}`)!.async('string');
      expect(exportedMainYaml).toBe(manualYaml);
      const exportedOverridesRaw = await zip.file('project-overrides.json')!.async('string');
      const exportedOverrides = JSON.parse(exportedOverridesRaw);
      expect(exportedOverrides.overrides.flowTypeOverridesByScriptKey[helperKey]).toBe('commonModule');
      expect(exportedOverrides.overrides.targetClassificationOverrides['4711']).toBe('internal-queue');
      const readme = await zip.file('README.md')!.async('string');
      expect(readme).toContain('Manuell bearbeitet');
      expect(readme).toContain('(Override)');
      expect(readme).toContain('project-overrides.json');

      // 6. Inventory reflects project overrides
      const inv = buildWorkspaceInventory(ws, {
        genesysProjectOverrides: overrides,
      });
      expect(inv.genesysMigration?.summary.manuallyEditedScriptCount).toBe(1);
      expect(inv.genesysMigration?.summary.flowTypeOverrideCount).toBe(1);
      expect(inv.genesysMigration?.summary.targetOverrideCount).toBe(1);
      expect(inv.genesysMigration?.summary.hasProjectOverrides).toBe(true);
      expect(
        inv.genesysMigration?.scripts.find((s) => s.scriptNumber === 'Main_Override_Flow')
          ?.isManuallyEditedYaml
      ).toBe(true);
      expect(
        inv.genesysMigration?.scripts.find((s) => s.scriptNumber === 'Helper_Override_Flow')
          ?.flowTypeOverridden
      ).toBe(true);

      // 7. Callflow.html embeds manual YAML, override markers, and projectOverrides for HTML ZIP export
      const detailMermaid = buildScriptDetailMermaid(ws, mainScript.scriptNumber, 'LR');
      const detailGraph = parseCallflowGraph(detailMermaid);
      const html = generateInteractiveCallflowHtml(
        'GEN-16 Override Parity',
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        detailGraph,
        'dark',
        {
          views: [
            {
              key: `script:${mainScript.scriptNumber}`,
              label: mainScript.cleanName,
              scriptNumber: mainScript.scriptNumber,
              svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
              graph: detailGraph,
              genesysVariants: {
                'strict-dataTable': {
                  targetFlowType: mainScript.targetFlowType,
                  isManuallyEditedYaml: mainScript.isManuallyEditedYaml,
                  archyYaml: mainScript.archyYaml,
                  archyFilename: mainScript.archyFilename,
                  readiness: mainScript.readiness,
                  readinessReasons: mainScript.readinessReasons,
                },
              },
            },
          ],
          activeViewKey: `script:${mainScript.scriptNumber}`,
          initialGenesysProfile: 'strict-dataTable',
          genesysProfiles: {
            'strict-dataTable': {
              profileKey: 'strict-dataTable',
              modeLabel: 'Quelltreu (Strikt) · Holiday DB (Data Table)',
              generatedAt: translated.generatedAt,
              overallReadiness: translated.overallReadiness,
              compatibilityStubMode: false,
              resolvedTargetEnabled: true,
              holidayLookupTarget: 'dataTable',
              projectOverrides: translated.projectOverrides,
              summary: {
                totalScripts: translated.summary.totalScripts,
                lowCount: translated.summary.lowCount,
                mediumCount: translated.summary.mediumCount,
                highCount: translated.summary.highCount,
                commonModuleCount: translated.summary.commonModuleCount,
                yamlValidScriptCount: translated.summary.yamlValidScriptCount,
                yamlErrorCount: translated.summary.yamlErrorCount,
                totalIrFindings: translated.summary.totalIrFindings,
                manuallyEditedScriptCount: translated.summary.manuallyEditedScriptCount,
                flowTypeOverrideCount: translated.summary.flowTypeOverrideCount,
              },
              scripts: [
                {
                  viewKey: `script:${mainScript.scriptNumber}`,
                  cleanName: mainScript.cleanName,
                  scriptNumber: mainScript.scriptNumber,
                  fileName: mainScript.fileName,
                  targetFlowType: mainScript.targetFlowType,
                  isManuallyEditedYaml: true,
                  archyFilename: mainScript.archyFilename,
                  archyYaml: mainScript.archyYaml,
                  readiness: mainScript.readiness,
                  readinessReasons: mainScript.readinessReasons,
                  yamlValid: true,
                  yamlErrorCount: 0,
                },
              ],
            },
          },
        }
      );
      expect(html).toContain('Main_Override_Flow_Manual');
      expect(html).toContain('"isManuallyEditedYaml":true');
      expect(html).toContain('"targetClassificationOverrides"');
      expect(html).toContain('Manuell bearbeitet');
      expect(html).toContain('project-overrides.json');
    });

    it('preserves full backward compatibility when no manual overrides are configured', async () => {
      const mod = makeModule(
        'GEN16_NoOverride_Flow',
        `
SECTION Start
  GIVE RAN Welcome_NoOverride
  DISCONNECT
`
      );
      const ws = buildScriptWorkspace([mod]);
      const res = translateAvayaWorkspaceToGenesys(ws);
      const script = res.scripts[0];

      expect(script.isManuallyEditedYaml).toBeUndefined();
      expect(script.flowTypeOverridden).toBeUndefined();
      expect(res.summary.manuallyEditedScriptCount).toBe(0);
      expect(res.summary.flowTypeOverrideCount).toBe(0);

      const zipBlob = await exportAllArchyYamlsZipBlob(res);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      expect(zip.file('project-overrides.json')).toBeNull();
      const readme = await zip.file('README.md')!.async('string');
      expect(readme).not.toContain('Manuell bearbeitet');
      expect(readme).not.toContain('(Override)');

      const inv = buildWorkspaceInventory(ws);
      expect(inv.genesysMigration?.summary.hasProjectOverrides).toBe(false);
    });
  });

  describe('GEN-17: Maschinenlesbare Admin-Provisioning-Exporte', () => {
    it('builds preparatory JSON manifests, domain templates, and Holiday Data-Table CSVs with explicit placeholders and ZIP integration', async () => {
      const mainMod = makeModule(
        'GEN17_Full_Flow',
        `
SECTION Start
  IF TIME OF DAY = 08:00..18:00 THEN
    IF date = Sys_HolidayList_Region THEN
      GIVE RAN Holiday_Closed_DE
      DISCONNECT
    END IF
    IF Emergency_Flag = 1 THEN
      GIVE RAN Emergency_Notice_DE
      DISCONNECT
    END IF
    GIVE RAN Welcome_Main_DE
    GIVE MUSIC Hold_Theme_DE
    WAIT 12
    QUEUE TO SKILLSET Support_Primary, Support_Secondary
  ELSE
    GIVE RAN Closed_Hours_DE
    DISCONNECT
  END IF
`
      );

      const ws = buildScriptWorkspace([mainMod]);
      const translated = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'de-de',
        targetDivision: 'DACH_Service',
        audioBindingMode: 'user_prompt_ref',
        resolvedTargetConfig: {
          enabled: true,
          holidayLookupTarget: 'dataTable',
          variableMappings: {
            Sys_HolidayList_Region: {
              enabled: true,
              lookupTarget: 'dataTable',
              dataTableName: 'DT_Holiday_Region_DE',
            },
          },
        },
      });

      const provisioning = buildGenesysAdminProvisioningExport(translated);

      // 1. Honest preparatory metadata (no fabricated production CX-as-Code / Terraform)
      expect(provisioning.manifest.schemaVersion).toBe('1.0');
      expect(provisioning.manifest.artifactKind).toBe('preparatory_provisioning_template');
      expect(provisioning.manifest.productionProvisioningReady).toBe(false);
      expect(provisioning.manifest.targetDivision).toBe('DACH_Service');
      expect(provisioning.manifest.defaultLanguage).toBe('de-de');
      expect(provisioning.manifest.audioBindingMode).toBe('user_prompt_ref');
      expect(provisioning.manifest.counts.totalArtifacts).toBeGreaterThanOrEqual(5);

      // 2. Prompt upload manifest
      expect(provisioning.promptUploadManifest).not.toBeNull();
      expect(provisioning.promptUploadManifest?.artifactKind).toBe('preparatory_provisioning_template');
      expect(provisioning.promptUploadManifest?.productionProvisioningReady).toBe(false);
      expect(
        provisioning.promptUploadManifest?.prompts.some((p) => p.promptSlug.includes('Welcome_Main_DE'))
      ).toBe(true);
      const welcomePrompt = provisioning.promptUploadManifest!.prompts.find((p) =>
        p.promptSlug.includes('Welcome_Main_DE')
      )!;
      expect(welcomePrompt.audioFilePlaceholder).toMatch(/^audio\/.*\.wav$/);
      expect(welcomePrompt.audioBindingMode).toBe('user_prompt_ref');
      expect(welcomePrompt.status).toBe('template_placeholder');

      // 3. Queues, Skills & In-Queue Companion Flow skeleton
      expect(provisioning.queuesSkillsTemplate).not.toBeNull();
      expect(provisioning.queuesSkillsTemplate?.division).toBe('DACH_Service');
      const primaryQueue = provisioning.queuesSkillsTemplate!.queues.find((q) =>
        q.queueName.includes('Support_Primary')
      );
      expect(primaryQueue).toBeDefined();
      expect(primaryQueue?.bullseyeEnabled).toBe(true);
      expect(primaryQueue?.inQueueFlowRef).toContain('_InQueue');
      expect(provisioning.queuesSkillsTemplate!.inQueueCompanionFlows.length).toBeGreaterThanOrEqual(1);

      // 4. Schedules & Emergency template with explicit timezone/schedule placeholders
      expect(provisioning.schedulesEmergencyTemplate).not.toBeNull();
      expect(provisioning.schedulesEmergencyTemplate!.scheduleGroups.length).toBeGreaterThanOrEqual(1);
      expect(provisioning.schedulesEmergencyTemplate!.scheduleGroups[0].timezone).toBe(
        PROVISIONING_TEMPLATE_PLACEHOLDERS.TIMEZONE
      );

      // 5. Data Table CSV template for resolved Holiday Data Table
      expect(provisioning.dataTableCsvTemplates.length).toBeGreaterThanOrEqual(1);
      const holidayCsv = provisioning.dataTableCsvTemplates.find(
        (dt) => dt.tableName === 'DT_Holiday_Region_DE'
      );
      expect(holidayCsv).toBeDefined();
      expect(holidayCsv?.tableKind).toBe('holiday_calendar');
      expect(holidayCsv?.filePath).toBe('provisioning/data-tables/DT_Holiday_Region_DE.template.csv');
      expect(holidayCsv?.csvContent).toContain('key,is_holiday,description,avaya_source_variable');
      expect(holidayCsv?.csvContent).toContain(PROVISIONING_TEMPLATE_PLACEHOLDERS.HOLIDAY_DATE);
      expect(holidayCsv?.csvContent).toContain('Sys_HolidayList_Region');

      // 6. admin-prerequisites.json references provisioning templates
      const prereq = buildGenesysAdminPrerequisitesExport(translated);
      expect(prereq.provisioningTemplates?.preparatoryTemplateOnly).toBe(true);
      expect(prereq.provisioningTemplates?.manifestPath).toBe(
        'provisioning/provisioning-manifest.json'
      );
      expect(prereq.provisioningTemplates?.artifactPaths).toContain(
        'provisioning/prompt-upload-manifest.json'
      );
      expect(prereq.provisioningTemplates?.artifactPaths).toContain(
        'provisioning/queues-skills-template.json'
      );
      expect(prereq.provisioningTemplates?.artifactPaths).toContain(
        'provisioning/data-tables/DT_Holiday_Region_DE.template.csv'
      );

      // 7. exportAllArchyYamlsZipBlob packages provisioning/* + README reference
      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      expect(zip.file('provisioning/provisioning-manifest.json')).toBeTruthy();
      expect(zip.file('provisioning/prompt-upload-manifest.json')).toBeTruthy();
      expect(zip.file('provisioning/queues-skills-template.json')).toBeTruthy();
      expect(zip.file('provisioning/schedules-emergency-template.json')).toBeTruthy();
      expect(zip.file('provisioning/data-tables/DT_Holiday_Region_DE.template.csv')).toBeTruthy();
      const manifestFromZip = JSON.parse(
        await zip.file('provisioning/provisioning-manifest.json')!.async('string')
      );
      expect(manifestFromZip.productionProvisioningReady).toBe(false);
      const readme = await zip.file('README.md')!.async('string');
      expect(readme).toContain('Admin-Provisioning-Vorlagen (vorbereitend)');
      expect(readme).toContain('provisioning/provisioning-manifest.json');
    });

    it('redacts hardcoded API secrets across all generated provisioning artifacts and Data Action skeletons', async () => {
      const secretMod = makeModule(
        'GEN17_Secret_Api',
        `
SECTION Start
  ASSIGN "sk_live_SUPER_SECRET_TOKEN_999" TO FlixCheck_Api_Key
  SEND REQUEST FlixCheck_Service_Request
  DISCONNECT
`
      );
      const ws = buildScriptWorkspace([secretMod]);
      const translated = translateAvayaWorkspaceToGenesys(ws);
      const provisioning = buildGenesysAdminProvisioningExport(translated);

      expect(provisioning.dataActionsTemplate).not.toBeNull();
      expect(provisioning.dataActionsTemplate!.dataActions[0].integrationPlaceholder).toBe(
        PROVISIONING_TEMPLATE_PLACEHOLDERS.INTEGRATION_ID
      );
      expect(provisioning.dataActionsTemplate!.dataActions[0].credentialPlaceholder).toBe(
        PROVISIONING_TEMPLATE_PLACEHOLDERS.CREDENTIAL_REF
      );

      for (const content of Object.values(provisioning.files)) {
        expect(content).not.toContain('sk_live_SUPER_SECRET_TOKEN_999');
      }

      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      const daJson = await zip.file('provisioning/data-actions-template.json')!.async('string');
      expect(daJson).not.toContain('sk_live_SUPER_SECRET_TOKEN_999');
      expect(daJson).toContain(PROVISIONING_TEMPLATE_PLACEHOLDERS.CREDENTIAL_REF);
    });

    it('emits zero provisioning files for a minimal disconnect-only flow with no admin objects', async () => {
      const minimalMod = makeModule(
        'GEN17_Minimal_Empty',
        `
SECTION Start
  DISCONNECT
`
      );
      const ws = buildScriptWorkspace([minimalMod]);
      const translated = translateAvayaWorkspaceToGenesys(ws);
      const provisioning = buildGenesysAdminProvisioningExport(translated);

      expect(provisioning.manifest.counts.totalArtifacts).toBe(0);
      expect(provisioning.manifest.artifacts).toEqual([]);
      expect(Object.keys(provisioning.files)).toEqual([]);

      const prereq = buildGenesysAdminPrerequisitesExport(translated);
      expect(prereq.provisioningTemplates).toBeUndefined();

      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      expect(zip.file('provisioning/provisioning-manifest.json')).toBeNull();
    });
  });

  describe('GEN-18: IVR-Reporting-Instrumentierung & UAT-Pfadmatrix aus FlowIR', () => {
    it('derives deterministic UAT path matrix (JSON + CSV) and optional preparatory reporting hints without mutating productive Archy YAML', async () => {
      const branchingMod = makeModule(
        'GEN18_Branching_IVR',
        `
SECTION Start
  IF TIME OF DAY = 08:00..18:00 THEN
    IF date = Sys_HolidayList_Region THEN
      GIVE RAN Holiday_Notice_DE
      DISCONNECT
    END IF
    GIVE RAN Welcome_Main_DE
    COLLECT DIGITS 1 INTO lv_choice
    WHERE lv_choice EQUALS
      VALUE 1 : QUEUE TO SKILLSET Sales_DE WITH PRIORITY 3
      VALUE 2 : QUEUE TO SKILLSET Support_DE
    END WHERE
    DISCONNECT
  ELSE
    GIVE RAN Closed_Notice_DE
    DISCONNECT
  END IF
`
      );

      const ws = buildScriptWorkspace([branchingMod]);
      const translated = translateAvayaWorkspaceToGenesys(ws, {
        resolvedTargetConfig: {
          enabled: true,
          holidayLookupTarget: 'dataTable',
          variableMappings: {
            Sys_HolidayList_Region: {
              enabled: true,
              lookupTarget: 'dataTable',
              dataTableName: 'DT_Holiday_DE',
            },
          },
        },
      });
      const script = translated.scripts[0];

      // 1. Direct FlowIR -> UAT path matrix
      const matrix = buildUatPathMatrixFromFlowIR(script.flowIR);
      expect(matrix.schemaVersion).toBe('1.0');
      expect(matrix.artifactKind).toBe('flowir_uat_path_matrix');
      expect(matrix.totalPaths).toBeGreaterThanOrEqual(3);
      expect(matrix.paths.every((p) => p.pathId.startsWith('UAT-'))).toBe(true);
      expect(matrix.paths.every((p) => p.trigger.includes('Inbound Call Entry'))).toBe(true);
      expect(matrix.paths.some((p) => p.expectedOutcomeKind === 'transferToAcd')).toBe(true);
      expect(matrix.paths.some((p) => p.expectedOutcomeKind === 'disconnect')).toBe(true);
      expect(
        matrix.paths.some(
          (p) =>
            p.expectedOutcomeKind === 'transferToAcd' &&
            p.expectedTarget.includes('Sales_DE')
        )
      ).toBe(true);
      expect(
        matrix.paths.some((p) => p.conditionsAndInputs.length > 0 && p.conditionsSummary.length > 0)
      ).toBe(true);

      // 2. CSV serialization
      const csv = formatUatPathMatrixCsv([matrix]);
      expect(csv).toContain(
        'path_id,flow_id,source_script,target_flow_type,trigger,conditions_and_inputs,expected_outcome_kind,expected_target,expected_outcome_summary,relevant_findings,generic_technical_fallback,test_status'
      );
      expect(csv).toContain('UAT-');
      expect(csv).toContain('transferToAcd');

      // 3. Optional preparatory reporting hints (NO forced KPIs, NO productive YAML injection)
      const reportingPlan = buildReportingInstrumentationHintsFromFlowIR(script.flowIR);
      expect(reportingPlan.schemaVersion).toBe('1.0');
      expect(reportingPlan.artifactKind).toBe('optional_preparatory_reporting_hints');
      expect(reportingPlan.productionKpiConfigured).toBe(false);
      expect(reportingPlan.autoEmittedInArchyYaml).toBe(false);
      expect(reportingPlan.supportedInTargetFlowType).toBe(true);
      expect(reportingPlan.milestoneHints.length).toBeGreaterThanOrEqual(2);
      expect(reportingPlan.milestoneHints.every((h) => h.archyAction === 'addFlowMilestone')).toBe(true);
      expect(
        reportingPlan.milestoneHints.every(
          (h) =>
            h.optionalPreparatoryHint === true &&
            h.kpiPlaceholder === REPORTING_INSTRUMENTATION_PLACEHOLDERS.MILESTONE_KPI_NAME
        )
      ).toBe(true);
      expect(reportingPlan.outcomeHints.length).toBeGreaterThanOrEqual(2);
      expect(reportingPlan.outcomeHints.every((h) => h.archyAction === 'setFlowOutcome')).toBe(true);
      expect(
        reportingPlan.outcomeHints.every(
          (h) =>
            h.optionalPreparatoryHint === true &&
            h.kpiPlaceholder === REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_KPI_NAME &&
            h.suggestedValuePlaceholder === REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_VALUE
        )
      ).toBe(true);

      // Productive Archy YAML must remain untouched and schema-valid
      expect(script.archyYaml).not.toContain('addFlowMilestone');
      expect(script.archyYaml).not.toContain('setFlowOutcome');
      expect(script.yamlValidation.isValid).toBe(true);

      // 4. Workspace export + admin-prerequisites.json + ZIP packaging
      const uatExport = buildGenesysUatAndReportingExport(translated);
      expect(uatExport.optionalPreparatoryOnly).toBe(true);
      expect(uatExport.productionKpiConfigured).toBe(false);
      expect(uatExport.counts.totalFlows).toBe(1);
      expect(uatExport.counts.totalUatPaths).toBe(matrix.totalPaths);
      expect(uatExport.counts.milestoneHintCount).toBe(reportingPlan.milestoneHints.length);
      expect(uatExport.counts.outcomeHintCount).toBe(reportingPlan.outcomeHints.length);
      expect(Object.keys(uatExport.files).sort()).toEqual([
        'uat-reporting/reporting-instrumentation-hints.json',
        'uat-reporting/uat-path-matrix.csv',
        'uat-reporting/uat-path-matrix.json',
      ]);

      const prereq = buildGenesysAdminPrerequisitesExport(translated);
      expect(prereq.uatAndReporting?.optionalPreparatoryOnly).toBe(true);
      expect(prereq.uatAndReporting?.productionKpiConfigured).toBe(false);
      expect(prereq.uatAndReporting?.artifactPaths).toContain('uat-reporting/uat-path-matrix.json');
      expect(prereq.uatAndReporting?.artifactPaths).toContain('uat-reporting/uat-path-matrix.csv');
      expect(prereq.uatAndReporting?.artifactPaths).toContain(
        'uat-reporting/reporting-instrumentation-hints.json'
      );
      expect(prereq.uatAndReporting?.totalUatPaths).toBe(matrix.totalPaths);

      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      expect(zip.file('uat-reporting/uat-path-matrix.json')).toBeTruthy();
      expect(zip.file('uat-reporting/uat-path-matrix.csv')).toBeTruthy();
      expect(zip.file('uat-reporting/reporting-instrumentation-hints.json')).toBeTruthy();
      const readme = await zip.file('README.md')!.async('string');
      expect(readme).toContain('UAT-Pfadmatrix & optionale Reporting-Hinweise');
      expect(readme).toContain('uat-reporting/uat-path-matrix.json');
      expect(readme).toContain('uat-reporting/reporting-instrumentation-hints.json');
    });

    it('emits transparent generic technical fallback test cases for uncertain conditions, open ends, or cyclic FlowIR paths', () => {
      const uncertainIr: FlowIR = {
        meta: {
          flowId: 'GEN18_Uncertain_Flow',
          version: '1.2',
          sourceSystem: 'Avaya',
          targetSystem: 'Genesys',
          sourceScript: 'GEN18_Uncertain_Flow.s',
          entryNodeId: 'N_ENTRY',
          language: 'de-de',
          targetFlowType: 'inboundCall',
        },
        variables: [],
        nodes: [
          {
            id: 'N_ENTRY',
            kind: 'entry',
            name: 'Start',
            terminal: false,
            parameters: {},
            sourceTrace: { script: 'GEN18_Uncertain_Flow.s', lineStart: 1, lineEnd: 1 },
          },
          {
            id: 'N_DEC',
            kind: 'decision',
            name: 'Uncertain_Decision',
            terminal: false,
            parameters: {},
            sourceTrace: { script: 'GEN18_Uncertain_Flow.s', lineStart: 2, lineEnd: 2 },
            condition: { expr: 'true == true', sourceExpr: '' },
          },
          {
            id: 'N_LOOP_STEP',
            kind: 'action',
            name: 'Cyclic_Step',
            actionType: 'updateData',
            terminal: false,
            parameters: {},
            sourceTrace: { script: 'GEN18_Uncertain_Flow.s', lineStart: 4, lineEnd: 4 },
          },
          {
            id: 'N_OPEN',
            kind: 'action',
            name: 'Open_End_Action',
            actionType: 'playAudio',
            terminal: false,
            parameters: {},
            sourceTrace: { script: 'GEN18_Uncertain_Flow.s', lineStart: 7, lineEnd: 7 },
          },
        ],
        transitions: [
          { from: 'N_ENTRY', to: 'N_DEC', type: 'unconditional' },
          { from: 'N_DEC', to: 'N_LOOP_STEP', type: 'whenTrue' },
          { from: 'N_LOOP_STEP', to: 'N_DEC', type: 'unconditional' },
          { from: 'N_DEC', to: 'N_OPEN', type: 'whenFalse' },
        ],
        dependencies: {
          subflows: [],
          commonModules: [],
          dataActions: [],
        },
        findings: [
          {
            code: FINDING_CODES.DUMMY_CONDITION,
            severity: 'WARN',
            nodeId: 'N_DEC',
            message: 'Dummy condition detected.',
          },
          {
            code: FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE,
            severity: 'ERROR',
            nodeId: 'N_LOOP_STEP',
            message: 'Unstructured backward GOTO cycle.',
          },
        ],
        renderingHints: {
          genesys: {
            preferReusableTasks: true,
            preferDecisionNodes: true,
            avoidGotoStyleSections: true,
          },
        },
      };

      const matrix = buildUatPathMatrixFromFlowIR(uncertainIr);
      expect(matrix.totalPaths).toBe(2);
      expect(matrix.genericFallbackCount).toBe(2);
      expect(matrix.pathsWithFindingsCount).toBe(2);

      const cyclicPath = matrix.paths.find((p) => p.expectedOutcomeKind === 'loopTruncated');
      expect(cyclicPath).toBeDefined();
      expect(cyclicPath!.isGenericTechnicalFallback).toBe(true);
      expect(cyclicPath!.testStatus).toBe('requires_finding_clarification');
      expect(cyclicPath!.relevantFindingCodes).toContain(FINDING_CODES.DUMMY_CONDITION);
      expect(cyclicPath!.relevantFindingCodes).toContain(FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE);
      expect(cyclicPath!.genericFallbackReason).toBeTruthy();

      const openEndPath = matrix.paths.find((p) => p.expectedOutcomeKind === 'openEnd');
      expect(openEndPath).toBeDefined();
      expect(openEndPath!.isGenericTechnicalFallback).toBe(true);
      expect(openEndPath!.testStatus).toBe('requires_finding_clarification');
      expect(openEndPath!.relevantFindingCodes).toContain(FINDING_CODES.DUMMY_CONDITION);
    });

    it('redacts hardcoded secrets across all generated UAT matrix and reporting hint files', async () => {
      const secretMod = makeModule(
        'GEN18_Secret_UAT',
        `
SECTION Start
  ASSIGN "sk_live_UAT_SECRET_777" TO FlixCheck_Api_Key
  SEND REQUEST FlixCheck_Service_Request
  QUEUE TO SKILLSET Flix_Support
`
      );
      const ws = buildScriptWorkspace([secretMod]);
      const translated = translateAvayaWorkspaceToGenesys(ws);

      const uatExport = buildGenesysUatAndReportingExport(translated);
      for (const content of Object.values(uatExport.files)) {
        expect(content).not.toContain('sk_live_UAT_SECRET_777');
      }

      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      for (const path of [
        'uat-reporting/uat-path-matrix.json',
        'uat-reporting/uat-path-matrix.csv',
        'uat-reporting/reporting-instrumentation-hints.json',
      ]) {
        const txt = await zip.file(path)!.async('string');
        expect(txt).not.toContain('sk_live_UAT_SECRET_777');
      }
    });
  });

  describe('Finishing: Legacy-Konsolidierung, GEN-12/13 Settings & GEN-15 Verify-UI', () => {
    it('generateArchyYaml delegates 1:1 to renderArchyYamlFromFlowIR without a second YAML emitter', () => {
      const mainMod = makeModule(
        'FIN_Main_Flow',
        `
SECTION Start
  SET LANGUAGE ENGLISH
  GIVE RAN 1234
  QUEUE TO SKILLSET Sales_DE WITH PRIORITY 2
  GIVE MUSIC Hold_Song
  WAIT 30
  EXECUTE FIN_Sub_Helper
`
      );
      const subMod = makeModule(
        'FIN_Sub_Helper',
        `
SECTION Start
  GIVE RAN 9999
  RETURN
`
      );
      const ws = buildScriptWorkspace([mainMod, subMod]);
      const translated = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'en-gb',
        defaultCountryCallingCode: '+44',
        targetDivision: 'EMEA_Support',
        audioBindingMode: 'user_prompt_ref',
        priorityMappingPolicy: {
          mode: 'inverted_linear',
          avayaScaleMax: 10,
          genesysScaleMax: 100,
        },
        resolvedTargetConfig: {
          enabled: true,
          holidayLookupTarget: 'dataTable',
        },
      });

      expect(translated.scripts.length).toBe(2);
      for (const script of translated.scripts) {
        expect(script.flowIR.meta.version).toBe('1.2');
        expect(generateArchyYaml(script)).toBe(renderArchyYamlFromFlowIR(script.flowIR));
        expect(script.generatedArchyYaml).toBe(renderArchyYamlFromFlowIR(script.flowIR));
        expect(script.yamlValidation.isValid).toBe(true);
      }
      const mainScript = translated.scripts.find((s) => s.cleanName.includes('FIN_Main_Flow'))!;
      expect(mainScript.archyYaml).toContain('division: "EMEA_Support"');
      expect(mainScript.archyYaml).toContain('defaultLanguage: en-gb');
      expect(mainScript.archyYaml).toContain('supportedLanguages:');
      expect(mainScript.archyYaml).toContain('Prompt.S_1234');
      expect(mainScript.archyYaml).toContain('lit: 89');
    });

    it('generateInQueueCompanionArchyYaml prefers FlowIR v1.2 metadata over MigrationFlowGraph diagnostics', () => {
      const mod = makeModule(
        'FIN_InQueue_Meta',
        `
SECTION Start
  QUEUE TO SKILLSET Support_Queue
  GIVE MUSIC Hold_Music_Main
  WAIT 25
`
      );
      const ws = buildScriptWorkspace([mod]);
      const translated = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'de-de',
        targetDivision: 'Old_Div',
        audioBindingMode: 'tts_placeholder',
      });
      const script = translated.scripts[0];
      expect(script.flowIR.meta.inQueueSegments?.length).toBeGreaterThan(0);

      // Mutate FlowIR v1.2 metadata independently from migrationGraph.diagnostics to prove FlowIR v1.2 wins
      const mutatedScript = {
        ...script,
        flowIR: {
          ...script.flowIR,
          meta: {
            ...script.flowIR.meta,
            defaultLanguage: 'fr-fr',
            language: 'fr-fr',
            targetDivision: 'FlowIR_Primary_Div',
            audioBindingMode: 'user_prompt_ref' as const,
          },
        },
      };

      const inQueueYaml = generateInQueueCompanionArchyYaml(mutatedScript);
      expect(inQueueYaml).toBeDefined();
      expect(inQueueYaml!).toContain('division: "FlowIR_Primary_Div"');
      expect(inQueueYaml!).toContain('defaultLanguage: fr-fr');
      expect(inQueueYaml!).toContain('Prompt.');
    });

    it('normalizeGenesysTranslateUiSettings sanitizes GEN-12/GEN-13 UI settings with safe defaults', () => {
      expect(normalizeGenesysTranslateUiSettings(undefined)).toEqual(
        DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS
      );

      const normalized = normalizeGenesysTranslateUiSettings({
        priorityMappingPolicy: {
          mode: 'inverted_linear',
          avayaScaleMax: 20,
          genesysScaleMax: 500,
        },
        defaultLanguage: ' EN_GB ',
        defaultCountryCallingCode: '43',
        targetDivision: '  Austria_CX  ',
        audioBindingMode: 'user_prompt_ref',
      });

      expect(normalized.priorityMappingPolicy).toEqual({
        mode: 'inverted_linear',
        avayaScaleMax: 20,
        genesysScaleMax: 500,
      });
      expect(normalized.defaultLanguage).toBe('en-gb');
      expect(normalized.defaultCountryCallingCode).toBe('+43');
      expect(normalized.targetDivision).toBe('Austria_CX');
      expect(normalized.audioBindingMode).toBe('user_prompt_ref');
    });

    it('Callflow.html and Inventory use FlowIR v1.2 labels and surface GEN-15 pending_archy_cli_verify honestly', () => {
      const mod = makeModule(
        'FIN_Verify_Html',
        `
SECTION Start
  GIVE RAN 5001
  QUEUE TO SKILLSET Service_Line
`
      );
      const ws = buildScriptWorkspace([mod]);
      const translated = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'de-de',
        targetDivision: 'Home',
      });
      const script = translated.scripts[0];

      // Inventory findings carry FlowIR v1.2 label (never stale FlowIR v1.1)
      const inv = buildWorkspaceInventory(ws, {
        genesysTranslation: translated,
        genesysDefaultLanguage: 'de-de',
        genesysTargetDivision: 'Home',
      });
      for (const f of inv.genesysMigration?.findings || []) {
        expect(f.sourceLabel).not.toBe('FlowIR v1.1');
      }

      // Callflow.html exposes FlowIR v1.2 labels + honest GEN-15 CLI-Verify status & command hint
      const mermaidCode = buildScriptDetailMermaid(ws, mod.scriptNumber);
      const graph = parseCallflowGraph(mermaidCode);
      const html = generateInteractiveCallflowHtml(
        'FIN_Verify_Html',
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        graph,
        'dark',
        {
          views: [
            {
              key: `script:${script.scriptNumber}`,
              label: script.cleanName,
              scriptNumber: script.scriptNumber,
              svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
              graph,
              genesysYamlValidation: {
                isValid: script.yamlValidation.isValid,
                errorCount: script.yamlValidation.errors.length,
                warningCount: script.yamlValidation.warnings.length,
                validScriptCount: 1,
                totalScriptCount: 1,
                verificationStatus: script.yamlValidation.verificationStatus,
                requiresArchyCliVerification: script.yamlValidation.requiresArchyCliVerification,
                cliVerifyCommandHint: script.yamlValidation.cliVerifyCommandHint,
                orgDependencies: script.yamlValidation.orgDependencies,
                errors: [],
                warnings: [],
              },
            },
          ],
          activeViewKey: `script:${script.scriptNumber}`,
        }
      );

      expect(html).not.toContain('flowIR v1.1');
      expect(html).not.toContain('FlowIR v1.1');
      expect(html).toContain('Avaya Mapping (flowIR v1.2)');
      expect(html).toContain('CLI-Verify ausstehend');
      expect(html).toContain('pending_archy_cli_verify');
      expect(html).toContain('archy validate --file');
      // 4-state ArchyVerificationStatus mapping includes explicit archy_cli_verified label without fabricating it
      expect(html).toContain('Extern per Archy-CLI verifiziert (archy_cli_verified)');
      expect(script.yamlValidation.verificationStatus).toBe('pending_archy_cli_verify');
    });

    it('Inventory fallback translation forwards GEN-12 priorityMappingPolicy alongside GEN-13 options', () => {
      const mod = makeModule(
        'FIN_Inv_Priority',
        `
SECTION Start
  ASSIGN 1 TO PRIORITY
  QUEUE TO SKILLSET Priority_Desk
`
      );
      const ws = buildScriptWorkspace([mod]);

      const directInv = buildWorkspaceInventory(ws, {
        genesysPriorityMappingPolicy: {
          mode: 'raw_with_mandatory_review',
          avayaScaleMax: 6,
          genesysScaleMax: 100,
        },
        genesysDefaultLanguage: 'en-gb',
        genesysTargetDivision: 'UK_Div',
      });
      const invertedInv = buildWorkspaceInventory(ws, {
        genesysPriorityMappingPolicy: {
          mode: 'inverted_linear',
          avayaScaleMax: 6,
          genesysScaleMax: 100,
        },
        genesysDefaultLanguage: 'en-gb',
        genesysTargetDivision: 'UK_Div',
      });

      const directWarnings = directInv.genesysMigration?.findings || [];
      const invertedWarnings = invertedInv.genesysMigration?.findings || [];
      expect(directInv.genesysMigration?.scripts).toHaveLength(1);
      expect(invertedInv.genesysMigration?.scripts).toHaveLength(1);
      // Direct mode keeps warning / raw priority mapping; inverted_linear emits explicit inversion note
      const directCombined = directWarnings.map((f) => f.message).join(' ');
      const invertedCombined = invertedWarnings.map((f) => f.message).join(' ');
      expect(invertedCombined).not.toEqual(directCombined);
    });

    it('ZIP README documents active GEN-12/GEN-13 configuration alongside GEN-15 CLI-Verify status', async () => {
      const mod = makeModule(
        'FIN_Zip_Config',
        `
SECTION Start
  GIVE RAN Welcome_Config
  QUEUE TO SKILLSET Support_DACH
`
      );
      const ws = buildScriptWorkspace([mod]);
      const translated = translateAvayaWorkspaceToGenesys(ws, {
        defaultLanguage: 'en-gb',
        defaultCountryCallingCode: '+44',
        targetDivision: 'UK_Service',
        audioBindingMode: 'user_prompt_ref',
        priorityMappingPolicy: {
          mode: 'inverted_linear',
          avayaScaleMax: 10,
          genesysScaleMax: 500,
        },
      });

      const zipBlob = await exportAllArchyYamlsZipBlob(translated);
      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      const readme = await zip.file('README.md')!.async('string');

      expect(readme).toContain('Übersetzungs-Konfiguration (GEN-12/13)');
      expect(readme).toContain('Sprache `en-gb`');
      expect(readme).toContain('Landesvorwahl `+44`');
      expect(readme).toContain('Division `UK_Service`');
      expect(readme).toContain('Audio `user_prompt_ref`');
      expect(readme).toContain('Prioritäts-Mapping `inverted_linear`');
      expect(readme).toContain('Avaya 1..10 → Genesys max 500');
    });

    it('Offline-App recovery seed extraction preserves genesysTranslateSettings for JSON and HTML snapshots', async () => {
      const mod = makeModule('FIN_Seed_Mod', 'SECTION Start\n  DISCONNECT\n');
      const ws = buildScriptWorkspace([mod]);
      const sampleTranslateSettings = {
        priorityMappingPolicy: {
          mode: 'inverted_linear',
          avayaScaleMax: 6,
          genesysScaleMax: 100,
        },
        defaultLanguage: 'fr-fr',
        defaultCountryCallingCode: '+33',
        targetDivision: 'France_CX',
        audioBindingMode: 'user_prompt_ref',
      };
      const sampleOverrides = {
        version: '1.0',
        customYamlByScriptKey: {},
        flowTypeOverridesByScriptKey: { fin_seed_mod: 'commonModule' },
        targetClassificationOverrides: {},
        holidayMappingOverrides: { enabled: true, holidayLookupTarget: 'dataAction', variableMappings: {} },
      };

      const seedPayload = {
        diagramTitle: 'Seed Parity Test',
        code: 'flowchart LR\n  A --> B',
        scriptWorkspace: ws,
        savedDiagrams: [],
        genesysProjectOverrides: sampleOverrides,
        genesysTranslateSettings: sampleTranslateSettings,
      };

      const jsonFile = new File([JSON.stringify(seedPayload)], 'Studio_Cache_Sicherung.json', {
        type: 'application/json',
      });
      const extractedFromJson = await extractSeedFromRecoveryFile(jsonFile);
      expect(extractedFromJson).not.toBeNull();
      expect(extractedFromJson?.genesysProjectOverrides).toEqual(sampleOverrides);
      expect(extractedFromJson?.genesysTranslateSettings).toEqual(sampleTranslateSettings);

      const htmlSnapshot = `<!doctype html><html><head><script id="mermaid-offline-seed">window.__MERMAID_OFFLINE_SEED__ = ${JSON.stringify(seedPayload)};</script></head><body></body></html>`;
      const htmlFile = new File([htmlSnapshot], 'Studio_Offline.html', { type: 'text/html' });
      const extractedFromHtml = await extractSeedFromRecoveryFile(htmlFile);
      expect(extractedFromHtml).not.toBeNull();
      expect(extractedFromHtml?.genesysProjectOverrides).toEqual(sampleOverrides);
      expect(extractedFromHtml?.genesysTranslateSettings).toEqual(sampleTranslateSettings);
    });
  });
});






