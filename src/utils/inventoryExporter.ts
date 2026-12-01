/**
 * 100 % Offline & In-Memory Callflow Asset Inventory & Multi-Format Exporter
 *
 * Extracts a deterministic, secret-redacted workspace inventory across all loaded
 * Avaya AACC (OCL) scripts and Visio callflows:
 *   - Prompts & WAV/Audio files
 *   - Skillsets, Queues, Overflow targets & Agents
 *   - Phone numbers, Inbound DNIS, Script CDNs & Outbound Transfers
 *   - Declared, Assigned & System Variables (Read/Write & Unused/Unproven)
 *   - External DB, History (Hist), SQL/ODBC, HDX, FlixCheck, Oracle & API calls
 *   - Subflows & Common Modules (Resolved, External, Missing)
 *   - Schedules, SondZeit profiles & Holiday rules
 *   - Anomalies (Unused, Deactivated / Commented-out, Missing / Deprecated)
 *
 * Zero network I/O, zero filesystem I/O, and automatic API secret redaction.
 */
import JSZip from 'jszip';
import { ScriptModule, ScriptWorkspace } from '../types/mermaidStudio';
import {
  buildWorkspaceScheduleOverview,
  canonicalScriptMatchKey,
  classifyAvayaWaypointTarget,
  extractOclDeclaredVariables,
  extractWorkspaceResourceRegistry,
  isDeactivatedSentinelTarget,
  isDynamicAvayaVariableTarget,
  splitOclStatementsOutsideQuotes,
} from './scriptCallflowParser';
import { runCallflowAudit } from './auditCallflows';
import {
  FolderAutoResolveSummary,
  FolderClassificationCounts,
  FolderClassificationReport,
  FolderRootSetEntry,
  FolderScriptClassificationEntry,
  FolderScriptClassificationStatus,
  formatConnectedImportNotLoadedSummary,
  formatFolderAmbiguityDetail,
  formatFolderImportModeLabel,
  formatFolderReferenceKindLabel,
} from './callflowFileImporter';
import {
  AudioBindingMode,
  GenesysAdminChecklistItem,
  GenesysAdminObjectType,
  PriorityMappingPolicy,
  GenesysAdminProvisioningBundle,
  GenesysProjectOverrides,
  GenesysReadinessLevel,
  GenesysTargetFlowType,
  GenesysWorkspaceTranslation,
  GenesysWorkspaceUatAndReportingBundle,
  ResolvedTargetConfig,
  TargetClassificationOverrideKind,
  buildGenesysAdminProvisioningBundleFromChecklist,
  buildGenesysUatAndReportingExport,
  countActiveGenesysProjectOverrides,
  formatGenesysEffortLevel,
  toArchySlug,
  translateAvayaWorkspaceToGenesys,
} from './genesysMigrationAnalyzer';
import {
  isHardcodedApiSecretAssignment,
  redactPotentialSecrets,
} from './flixcheckSpec';
import {
  XL_STYLE_INDEX as S,
  XlsxRowSpec,
  XlsxSheetSpec,
  assembleXlsxPackageFiles,
  excelColLetter,
  exportXlsxSheetsBlob,
  exportXlsxSheetsUint8Array,
  makeXlsxBannerRows,
} from './openingHoursExporter';

export const INVENTORY_SCHEMA_VERSION = '1.8.0';

/** Microsoft Excel OOXML physical hard cell text limit (32,767 chars). */
const EXCEL_MAX_CELL_CHARS = 32767;

export function safeExcelCellValue(raw: string | number | undefined | null): string {
  const str = String(raw ?? '');
  if (str.length <= EXCEL_MAX_CELL_CHARS) return str;
  const suffix = ' [… Excel-Zelllimit 32.767 Zeichen]';
  return str.slice(0, EXCEL_MAX_CELL_CHARS - suffix.length) + suffix;
}

export type InventoryCategory =
  | 'prompts_wavs'
  | 'skillsets_queues'
  | 'numbers_dnis_cdn'
  | 'variables'
  | 'external_db_hist_api'
  | 'subflows_modules'
  | 'schedules_holidays'
  | 'dtmf_timers_logic'
  | 'anomalies_references';

export type InventoryStatus =
  | 'active'
  | 'unused'
  | 'deactivated'
  | 'missing'
  | 'deprecated';

export type InventorySubType =
  | 'wav-file'
  | 'prompt-ran'
  | 'music-treatment'
  | 'skillset'
  | 'overflow-skillset'
  | 'agent-target'
  | 'dnis'
  | 'cdn'
  | 'transfer-number'
  | 'global-var'
  | 'local-var'
  | 'system-var'
  | 'db-hist-call'
  | 'flixcheck-api'
  | 'oracle-api'
  | 'http-api'
  | 'subflow-internal'
  | 'common-module'
  | 'dynamic-subflow'
  | 'missing-subflow'
  | 'schedule-window'
  | 'sondzeit-profile'
  | 'holiday-rule'
  | 'dtmf-menu'
  | 'wait-timer'
  | 'branch-condition'
  | 'terminal-action'
  | 'unused-variable'
  | 'unused-script'
  | 'deactivated-target'
  | 'missing-reference';

export interface InventoryOccurrence {
  id: string;
  category: InventoryCategory;
  categoryLabel: string;
  subType: InventorySubType;
  subTypeLabel: string;
  itemId: string;
  itemName: string;
  status: InventoryStatus;
  statusLabel: string;
  scriptNumber: string;
  scriptName: string;
  fileName: string;
  sectionName: string;
  lineNumber: number;
  command: string;
  contextSnippet: string;
  conditionContext?: string;
  extractedValue?: string;
  genesysMappingHint?: string;
}

export interface InventoryItem {
  id: string;
  category: InventoryCategory;
  categoryLabel: string;
  subType: InventorySubType;
  subTypeLabel: string;
  name: string;
  normalizedKey: string;
  status: InventoryStatus;
  statusLabel: string;
  details: string;
  occurrenceCount: number;
  scriptCount: number;
  scriptNumbers: string[];
  /** Vollständige, ungekürzte Liste aller Skripte (kein "+N" Abschneiden). */
  scriptsSummary: string;
  scriptLabelsList?: string[];
  sourceFiles?: string[];
  sections?: string[];
  lineNumbers?: number[];
  occurrences: InventoryOccurrence[];
  readCount?: number;
  writeCount?: number;
  priority?: number;
  endpointPath?: string;
  apiVersion?: string;
  scheduleSummary?: string;
  /** Alle erkannten Initial-/Zuweisungswerte (redaktiert, ungekürzt). */
  assignedValues?: string[];
  /** Alle zugehörigen IF/WHERE/SELECT-Bedingungskontexte. */
  conditions?: string[];
  /** Alle erkannten DTMF-Menü-Ziffern / Optionen. */
  dtmfOptions?: string[];
  /** Erkannte WAIT/DELAY/Treatment-Dauer in Sekunden. */
  timerSeconds?: number;
  /** true wenn Subflow von >= 3 Skripten aufgerufen wird. */
  isCommonModuleCandidate?: boolean;
  /** Zugeordneter Genesys Cloud Zieltyp / Hinweis. */
  genesysTargetHint?: string;
  /** Normalisierter Genesys Cloud User-Prompt-Slug (nur für prompts_wavs). */
  promptSlug?: string;
  /** Konkrete Archy-Prompt-Binding-Referenz `Prompt.<Slug>` (nur für prompts_wavs). */
  audioBindingRef?: string;
}

export interface InventoryCategorySummary {
  category: InventoryCategory;
  label: string;
  itemCount: number;
  occurrenceCount: number;
  issueCount: number;
}

export interface InventoryScriptCatalogEntry {
  scriptNumber: string;
  scriptName: string;
  fileName: string;
  cdnAlias?: string;
  entryDnisNumbers: string[];
  entryOrganizationName?: string;
  isMaster: boolean;
  isInActiveRootSet: boolean;
  rootSource?: string;
  ruleCount: number;
  lineCount: number;
  sections: string[];
  incomingCallers: string[];
  outgoingTargets: string[];
  missingTargets: string[];
  promptCount: number;
  skillsetCount: number;
  variableCount: number;
  apiCount: number;
  dtmfTimerCount: number;
  scheduleSummary: string;
  genesysReadiness?: GenesysReadinessLevel;
  genesysArchyFilename?: string;
  genesysYamlValid?: boolean;
  genesysWarningCount?: number;
  genesysIrFindingCount?: number;
  isCommonModuleTarget?: boolean;
}

export interface InventoryFolderClassificationEntry extends FolderScriptClassificationEntry {
  statusLabel: string;
  confidenceLabel: string;
}

export interface InventoryFolderClassificationSummary {
  folderName?: string;
  mode?: 'all' | 'connected';
  activeRootSet: FolderRootSetEntry[];
  counts: FolderClassificationCounts;
  entries: InventoryFolderClassificationEntry[];
}

export interface InventoryGenesysScriptEntry {
  scriptNumber: string;
  scriptName: string;
  fileName: string;
  cleanName: string;
  archyFilename: string;
  isEntryPoint: boolean;
  incomingCallCount: number;
  isCommonModuleTarget: boolean;
  targetFlowType?: GenesysTargetFlowType;
  flowTypeOverridden?: boolean;
  isManuallyEditedYaml?: boolean;
  readiness: GenesysReadinessLevel;
  readinessReasons: string[];
  yamlValid: boolean;
  yamlErrorCount: number;
  yamlWarningCount: number;
  inQueueArchyFilename?: string;
  inQueueYamlValid?: boolean;
  inQueueYamlErrorCount?: number;
  irValid: boolean;
  irFindingCount: number;
  warningCount: number;
  actionCount: number;
  subscriptCallCount: number;
  commonModuleCallCount: number;
  skillsetCount: number;
  hasMultiSkillset: boolean;
  backwardGotoCount: number;
  externalApiCount: number;
  oracleApiCount: number;
  flixcheckApiCount: number;
  brokenLinkCount: number;
  prunedDeadPathCount: number;
  normalizedTargetCount: number;
}

export interface InventoryMigrationFinding {
  id: string;
  source: 'genesys-warning' | 'flow-ir' | 'yaml-validation';
  sourceLabel: string;
  severity: 'blocker' | 'error' | 'warning' | 'info';
  severityLabel: string;
  code: string;
  category: string;
  scriptNumber: string;
  scriptName: string;
  fileName: string;
  lineNumber?: number;
  message: string;
  suggestion?: string;
}

export interface InventoryHolidayDbRecord {
  id: string;
  scriptNumber: string;
  scriptName: string;
  fileName: string;
  variableName: string;
  booleanVarName: string;
  lookupTarget: 'dataAction' | 'dataTable' | 'review';
  lookupTargetLabel: string;
  targetName: string;
  status: 'resolved' | 'review';
  statusLabel: string;
  section: string;
  lineNumber: number;
  originalExpression: string;
  replacedSubflow?: string;
}

export interface InventoryScheduleOverviewRow {
  scriptNumber: string;
  scriptName: string;
  stepName: string;
  openingHours: string;
  scheduleSource: string;
  hasHoliday: boolean;
  holidayAndSpecial: string;
  closedOrOverflowAction: string;
}

export interface InventoryGenesysMigrationSummary {
  modeLabel: string;
  compatibilityStubMode: boolean;
  resolvedTargetMode: boolean;
  overallReadiness: GenesysReadinessLevel;
  summary: {
    totalScripts: number;
    lowCount: number;
    mediumCount: number;
    highCount: number;
    commonModuleCount: number;
    yamlValidScriptCount: number;
    yamlErrorCount: number;
    totalWarnings: number;
    totalIrFindings: number;
    totalFindings: number;
    blockerCount: number;
    holidayResolvedCount: number;
    holidayReviewCount: number;
    manuallyEditedScriptCount?: number;
    flowTypeOverrideCount?: number;
    targetOverrideCount?: number;
    hasProjectOverrides?: boolean;
    /** GEN-18: Zusammenfassung der aus FlowIR abgeleiteten UAT-Pfadmatrix & optionalen Reporting-Hinweise. */
    uatTotalPaths?: number;
    uatGenericFallbackPaths?: number;
    uatPathsWithFindings?: number;
    reportingMilestoneHintCount?: number;
    reportingOutcomeHintCount?: number;
  };
  scripts: InventoryGenesysScriptEntry[];
  findings: InventoryMigrationFinding[];
}

export interface BuildWorkspaceInventoryOptions {
  diagramTitle?: string;
  folderClassification?: FolderClassificationReport | null;
  folderSummary?: FolderAutoResolveSummary | null;
  genesysTranslation?: GenesysWorkspaceTranslation | null;
  genesysCompatibilityStubMode?: boolean;
  genesysResolvedTargetConfig?: ResolvedTargetConfig;
  genesysPriorityMappingPolicy?: PriorityMappingPolicy;
  genesysDefaultLanguage?: string;
  genesysDefaultCountryCallingCode?: string;
  genesysTargetDivision?: string;
  genesysAudioBindingMode?: AudioBindingMode;
  genesysTargetClassificationOverrides?: Record<string, TargetClassificationOverrideKind>;
  genesysProjectOverrides?: Partial<GenesysProjectOverrides>;
  includeGenesysAnalysis?: boolean;
}

export interface WorkspaceInventoryBundle {
  schemaVersion: string;
  generatedAt: string;
  diagramTitle?: string;
  scriptCount: number;
  stats: {
    totalItems: number;
    totalOccurrences: number;
    issuesCount: number;
    scriptCatalogCount: number;
    folderTotalFiles: number;
    folderLoadedCount: number;
    folderIndexedOnlyCount: number;
    migrationFindingsCount: number;
    migrationBlockerCount: number;
    holidayDbCount: number;
    dtmfTimerLogicCount: number;
    byCategory: Record<InventoryCategory, number>;
  };
  categorySummaries: InventoryCategorySummary[];
  items: InventoryItem[];
  occurrences: InventoryOccurrence[];
  scriptCatalog: InventoryScriptCatalogEntry[];
  folderClassification: InventoryFolderClassificationSummary | null;
  genesysMigration: InventoryGenesysMigrationSummary | null;
  holidayDbRecords: InventoryHolidayDbRecord[];
  scheduleOverviewRows: InventoryScheduleOverviewRow[];
}

export const INVENTORY_CATEGORY_ORDER: readonly InventoryCategory[] = [
  'prompts_wavs',
  'skillsets_queues',
  'numbers_dnis_cdn',
  'variables',
  'external_db_hist_api',
  'subflows_modules',
  'schedules_holidays',
  'dtmf_timers_logic',
  'anomalies_references',
] as const;

export const INVENTORY_CATEGORY_LABELS: Record<InventoryCategory, string> = {
  prompts_wavs: 'Prompts & WAVs',
  skillsets_queues: 'Skillsets, Queues & Agents',
  numbers_dnis_cdn: 'Rufnummern, DNIS & CDNs',
  variables: 'Variablen',
  external_db_hist_api: 'Externe DB, Hist & APIs',
  subflows_modules: 'Subflows & Module',
  schedules_holidays: 'Zeitpläne & Feiertage',
  dtmf_timers_logic: 'DTMF, Timer & Logik',
  anomalies_references: 'Auffälligkeiten & Sonderfälle',
};

export const INVENTORY_SUBTYPE_LABELS: Record<InventorySubType, string> = {
  'wav-file': 'WAV / Audio-Datei',
  'prompt-ran': 'Prompt / RAN / Ansage',
  'music-treatment': 'Wartemusik / Treatment',
  skillset: 'Skillset / Queue',
  'overflow-skillset': 'Überlauf-Skillset',
  'agent-target': 'Agent-Ziel',
  dnis: 'Inbound DNIS',
  cdn: 'Skript-CDN / Kurznummer',
  'transfer-number': 'Transfer- / PSTN-Nummer',
  'global-var': 'Globale / System-Variable',
  'local-var': 'Lokale / Skript-Variable',
  'system-var': 'Avaya System-Kontext',
  'db-hist-call': 'DB / Hist / HDX / Host',
  'flixcheck-api': 'FlixCheck API',
  'oracle-api': 'Oracle / DB-Connector',
  'http-api': 'REST / HTTP / Webhook',
  'subflow-internal': 'Interner Subflow',
  'common-module': 'Externes / Common Module',
  'dynamic-subflow': 'Dynamischer Subflow (Variable)',
  'missing-subflow': 'Fehlender Subflow',
  'schedule-window': 'Zeitplan / Dienstzeit',
  'sondzeit-profile': 'SondZeit-Profil',
  'holiday-rule': 'Feiertags- / Sonderregel',
  'dtmf-menu': 'DTMF / IVR-Menü',
  'wait-timer': 'WAIT / Timer / Pause',
  'branch-condition': 'Bedingung (IF / WHERE / SELECT)',
  'terminal-action': 'Endpunkt (DISCONNECT / RETURN / BUSY)',
  'unused-variable': 'Unbenutzte Variable',
  'unused-script': 'Verwaistes / Unaufgerufenes Skript',
  'deactivated-target': 'Deaktiviert / Auskommentiert',
  'missing-reference': 'Fehlende / Abgekündigte Referenz',
};

export const INVENTORY_STATUS_LABELS: Record<InventoryStatus, string> = {
  active: 'Aktiv',
  unused: 'Unbenutzt',
  deactivated: 'Deaktiviert',
  missing: 'Fehlend',
  deprecated: 'Review / Veraltet',
};

const FOLDER_STATUS_LABELS: Record<FolderScriptClassificationStatus, string> = {
  loaded_from_active_root_set: 'Geladen (Aktives Root-Set)',
  referenced_but_not_reachable_from_active_root_set: 'Referenziert (nicht vom Root-Set erreichbar)',
  likely_external_entry: 'Wahrscheinlicher externer Einstieg',
  dynamically_or_indirectly_referenced: 'Dynamisch / indirekt referenziert',
  unreferenced_or_orphan_candidate: 'Ohne erkennbare Referenz (Orphan-Kandidat)',
};

const FOLDER_CONFIDENCE_LABELS: Record<'high' | 'medium' | 'low', string> = {
  high: 'Hoch',
  medium: 'Mittel',
  low: 'Niedrig',
};

function inferGenesysTargetHint(category: InventoryCategory, subType: InventorySubType): string {
  switch (subType) {
    case 'wav-file':
    case 'prompt-ran':
      return 'Genesys Prompt / Play Audio';
    case 'music-treatment':
      return 'In-Queue Flow / Play Hold Music';
    case 'skillset':
    case 'overflow-skillset':
      return 'Transfer to ACD (Queue / Bullseye Skill)';
    case 'agent-target':
      return 'Transfer to User / Agent';
    case 'dnis':
      return 'Inbound Call Route (DID / DNIS)';
    case 'cdn':
      return 'Inbound Flow Entry / Transfer';
    case 'transfer-number':
      return 'Transfer to Number (External)';
    case 'global-var':
      return 'Flow.* / Participant Data';
    case 'local-var':
      return 'Task.* Variable';
    case 'system-var':
      return 'Architect Built-In (Call.* / Flow.*)';
    case 'db-hist-call':
    case 'flixcheck-api':
    case 'oracle-api':
    case 'http-api':
      return 'Call Data Action (Integration)';
    case 'subflow-internal':
      return 'Call Task / Reusable Task';
    case 'common-module':
      return 'Call Common Module';
    case 'dynamic-subflow':
      return 'Switch / Dynamic Dispatch Review';
    case 'missing-subflow':
      return 'Fehlende Ziel-Flow-Referenz (Review)';
    case 'schedule-window':
    case 'sondzeit-profile':
      return 'Evaluate Schedule Group';
    case 'holiday-rule':
      return 'Holiday Data Action / Data Table';
    case 'dtmf-menu':
      return 'Collect Input / Menu';
    case 'wait-timer':
      return 'Delay / In-Queue Wait';
    case 'branch-condition':
      return 'Decision / Switch';
    case 'terminal-action':
      return 'Disconnect / End Task';
    default:
      return category === 'anomalies_references' ? 'Migrations-Review erforderlich' : 'Architect Action';
  }
}

const OCL_KEYWORDS_NON_VAR = new Set([
  'if',
  'then',
  'else',
  'elsif',
  'elseif',
  'end',
  'endif',
  'section',
  'event',
  'where',
  'select',
  'case',
  'value',
  'default',
  'otherwise',
  'var',
  'const',
  'global',
  'local',
  'string',
  'integer',
  'number',
  'boolean',
  'float',
  'char',
  'date',
  'time',
  'and',
  'or',
  'not',
  'equals',
  'equal',
  'to',
  'from',
  'with',
  'priority',
  'into',
  'set',
  'assign',
  'give',
  'ran',
  'music',
  'announcement',
  'play',
  'prompt',
  'voice',
  'segment',
  'ivr',
  'queue',
  'skillset',
  'network',
  'agent',
  'cdn',
  'vdn',
  'transfer',
  'route',
  'call',
  'execute',
  'subscript',
  'goto',
  'wait',
  'disconnect',
  'drop',
  'collect',
  'digits',
  'send',
  'request',
  'info',
  'get',
  'response',
  'readvar',
  'dayofweek',
  'day',
  'of',
  'week',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'montag',
  'dienstag',
  'mittwoch',
  'donnerstag',
  'freitag',
  'samstag',
  'sonntag',
  'true',
  'false',
  'null',
  'empty',
  'in',
  'is',
  'on',
  'off',
  'for',
  'next',
  'return',
  'exit',
  'stop',
  'break',
  'continue',
  'script',
  'faxrouting',
  'fax',
  'ringback',
  'open',
  'closed',
  'holiday',
]);

const SYSTEM_INTRINSIC_PATTERNS: Array<{ pattern: RegExp; canonical: string; label: string }> = [
  { pattern: /\b(?:current_date|date)\b/i, canonical: 'date', label: 'date / current_date (Systemdatum)' },
  { pattern: /\b(?:current_time|time\s+of\s+day|time)\b/i, canonical: 'time', label: 'time / TIME OF DAY (Systemzeit)' },
  { pattern: /\bdayofweek|day\s+of\s+week\b/i, canonical: 'dayofweek', label: 'dayofweek / DAY OF WEEK' },
  { pattern: /\b(?:clid|ani|calling[\s_]*number|call\.ani)\b/i, canonical: 'CLID / ANI', label: 'CLID / ANI (Anrufernummer)' },
  { pattern: /\b(?:dnis|dialed[\s_]*number|call\.dnis)\b/i, canonical: 'DNIS', label: 'DNIS (Gewählte Rufnummer)' },
  { pattern: /\b(?:expected\s+wait\s+time|ewt)\b/i, canonical: 'EWT', label: 'EWT (Expected Wait Time)' },
  {
    pattern: /\b(?:logged\s+agents|available\s+agents|staffed\s+agents|agents\s+total|queue\s+agents)\b/i,
    canonical: 'Queue / Agent Intrinsics',
    label: 'Logged / Available Agents',
  },
];

function cleanToken(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/[;,\s]+$/g, '')
    .trim();
}

function redactInventorySnippet(
  raw: string,
  secretVarName?: string,
  secretRawExpr?: string
): string {
  let out = redactPotentialSecrets(String(raw || ''));
  out = out.replace(
    /\b(?:sk|pk|flx|fc|api)[_-]?live[_-]?[A-Za-z0-9_-]{8,}\b/gi,
    '***redacted***'
  );
  if (secretVarName && secretRawExpr && isHardcodedApiSecretAssignment(secretVarName, secretRawExpr)) {
    const bare = cleanToken(secretRawExpr);
    if (bare) {
      out = out.split(bare).join('***redacted***');
    }
  }
  return out;
}

function escapeCsvCell(val: string | number): string {
  const str = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/[;,"\t]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function statusPriority(status: InventoryStatus): number {
  switch (status) {
    case 'missing':
      return 4;
    case 'deprecated':
      return 3;
    case 'unused':
      return 2;
    case 'deactivated':
      return 1;
    default:
      return 0;
  }
}

interface ParsedSourceLine {
  lineNumber: number;
  rawText: string;
  codeText: string;
  commentText: string;
  sectionName: string;
}

function splitModuleSourceLines(rawText: string | undefined): ParsedSourceLine[] {
  if (!rawText) return [];
  const rawLines = rawText.split(/\r?\n/);
  const result: ParsedSourceLine[] = [];
  let inBlockComment = false;
  let currentSection = 'Init / Hauptebene';

  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx] ?? '';
    let codeChars = '';
    let commentChars = '';
    let inSingle = false;
    let inDouble = false;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      const next = raw[i + 1] ?? '';

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          commentChars += '*/';
          inBlockComment = false;
          i++;
        } else {
          commentChars += ch;
        }
        continue;
      }

      if (!inSingle && !inDouble) {
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          commentChars += '/*';
          i++;
          continue;
        }
        if (ch === '/' && next === '/') {
          commentChars += raw.slice(i);
          break;
        }
        if (ch === '!' && (i === 0 || /\s/.test(raw[i - 1]))) {
          commentChars += raw.slice(i);
          break;
        }
      }

      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;

      codeChars += ch;
    }

    const codeTrimmed = codeChars.trim();
    const secMatch = codeTrimmed.match(
      /^(?:SECTION|EVENT)\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9ÄÖÜäöüß_.-]+))/i
    );
    if (secMatch) {
      currentSection = (secMatch[1] || secMatch[2] || secMatch[3] || currentSection).trim();
    } else if (/^WHERE\s+(.+)/i.test(codeTrimmed)) {
      const wMatch = codeTrimmed.match(/^WHERE\s+(.+)/i);
      if (wMatch) currentSection = `WHERE ${wMatch[1].trim()}`;
    }

    result.push({
      lineNumber: idx + 1,
      rawText: raw.trim(),
      codeText: codeTrimmed,
      commentText: commentChars.trim(),
      sectionName: currentSection,
    });
  }

  return result;
}

function isLikelyPhoneOrDnisNumber(token: string): boolean {
  const clean = cleanToken(token);
  if (!clean) return false;
  if (/^\+\d{5,18}$/.test(clean)) return true;
  if (/^0\d{3,16}$/.test(clean)) return true;
  if (/^\d{4,16}$/.test(clean)) return true;
  return false;
}

function inferDbHistType(stmt: string): { command: string; target: string; subType: InventorySubType } | null {
  const clean = stmt.trim();
  if (!clean) return null;

  // 1. Explicit FlixCheck / API / HTTP / REST / Webhook
  if (/\b(?:flixcheck|flix[\s_-]*check)\b/i.test(clean)) {
    return { command: 'FlixCheck API', target: 'FlixCheck', subType: 'flixcheck-api' };
  }
  if (/\boracle\b/i.test(clean)) {
    return { command: 'Oracle Integration', target: 'Oracle', subType: 'oracle-api' };
  }

  // 2. Host Data Exchange (HDX) / SEND REQUEST / GET RESPONSE / HOST CALL
  const sendReq = clean.match(
    /\b(?:SEND\s+REQUEST|CALL\s+HOST|HOST_CALL|HDX(?:_CALL)?)\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))?/i
  );
  if (sendReq) {
    const t = cleanToken(sendReq[1] || sendReq[2] || sendReq[3] || '');
    return {
      command: 'SEND REQUEST / HDX',
      target: t && !/^with$/i.test(t) ? t : 'HDX Host Request',
      subType: 'db-hist-call',
    };
  }

  if (/\bGET\s+RESPONSE\b/i.test(clean)) {
    const m = clean.match(/\bGET\s+RESPONSE(?:\s+(?:FROM|INTO)\s+([A-Za-z0-9_.-]+))?/i);
    return {
      command: 'GET RESPONSE (HDX)',
      target: cleanToken(m?.[1] || 'HDX Response'),
      subType: 'db-hist-call',
    };
  }

  if (/\bREADVAR\b/i.test(clean)) {
    const m = clean.match(/\bREADVAR\s+([A-Za-z0-9_.-]+)/i);
    return {
      command: 'READVAR (HDX)',
      target: cleanToken(m?.[1] || 'HDX Variable Read'),
      subType: 'db-hist-call',
    };
  }

  // 3. Explicit DB / HIST / SQL / ODBC calls
  const dbHistMatch = clean.match(
    /\b(DB(?:_[A-Za-z0-9]+)?|DATABASE|HIST(?:ORY)?(?:_[A-Za-z0-9]+)?|CALL_HIST|LOG_HIST|GET\s+HISTORY|WRITE\s+HISTORY|LOG\s+HISTORY|SQL|ODBC|EXEC\s+SQL|DB_QUERY|DB_LOOKUP|DB_READ|DB_WRITE|CALLPROC|STORED[\s_]*PROC)\b(?:\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_./:-]+)))?/i
  );
  if (dbHistMatch) {
    const cmd = dbHistMatch[1].toUpperCase();
    const arg = cleanToken(dbHistMatch[2] || dbHistMatch[3] || dbHistMatch[4] || '');
    const label = arg && !/^(?:to|from|into|with|where)$/i.test(arg) ? `${cmd}: ${arg}` : cmd;
    return {
      command: cmd,
      target: label,
      subType: 'db-hist-call',
    };
  }

  // 4. SEND INFO / HTTP / REST / WEBHOOK
  const sendInfo = clean.match(/\bSEND\s+INFO\b\s*(.*)/i);
  if (sendInfo) {
    const rawArg = redactPotentialSecrets(cleanToken(sendInfo[1] || 'SEND INFO'));
    return {
      command: 'SEND INFO',
      target: rawArg ? `SEND INFO (${rawArg})` : 'SEND INFO',
      subType: 'http-api',
    };
  }

  const httpMatch = clean.match(
    /(https?:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9_./{}-]*)?|\b(?:HTTP_POST|HTTP_GET|HTTP_PUT|HTTP_REQUEST|REST_API|WEBHOOK)\b)/i
  );
  if (httpMatch) {
    const target = redactPotentialSecrets(cleanToken(httpMatch[1]));
    return {
      command: 'HTTP / REST API',
      target,
      subType: 'http-api',
    };
  }

  return null;
}

/**
 * Builds the full, deduplicated, secret-redacted Asset & Dependency Inventory
 * across all modules, rules, schedules, variables, and audit findings in the workspace.
 */
export function buildWorkspaceInventory(
  workspace: ScriptWorkspace | null | undefined,
  options?: BuildWorkspaceInventoryOptions
): WorkspaceInventoryBundle {
  const safeWorkspace: ScriptWorkspace = workspace || {
    modules: [],
    missingTargets: [],
    manualLinks: [],
    externalEndpoints: [],
    avayaWaypoints: [],
    ignoredChecklistTargets: [],
    issues: [],
    resolvedIssues: {},
    updatedAt: 0,
  };
  const modules = safeWorkspace.modules || [];
  const registry = extractWorkspaceResourceRegistry(safeWorkspace);
  const scheduleRows = buildWorkspaceScheduleOverview(safeWorkspace);
  const auditReport = modules.length > 0 ? runCallflowAudit(safeWorkspace) : null;

  let genesysTranslation: GenesysWorkspaceTranslation | null = options?.genesysTranslation || null;
  if (!genesysTranslation && modules.length > 0 && options?.includeGenesysAnalysis !== false) {
    try {
      genesysTranslation = translateAvayaWorkspaceToGenesys(safeWorkspace, {
        compatibilityStubMode: Boolean(options?.genesysCompatibilityStubMode),
        resolvedTargetConfig: options?.genesysResolvedTargetConfig,
        priorityMappingPolicy: options?.genesysPriorityMappingPolicy,
        defaultLanguage: options?.genesysDefaultLanguage,
        defaultCountryCallingCode: options?.genesysDefaultCountryCallingCode,
        targetDivision: options?.genesysTargetDivision,
        audioBindingMode: options?.genesysAudioBindingMode,
        targetClassificationOverrides: options?.genesysTargetClassificationOverrides,
        projectOverrides: options?.genesysProjectOverrides,
      });
    } catch {
      genesysTranslation = null;
    }
  }

  const moduleByKey = new Map<string, ScriptModule>();
  modules.forEach((m) => {
    moduleByKey.set(canonicalScriptMatchKey(m.scriptNumber), m);
  });

  const externalKeys = new Set(
    (safeWorkspace.externalEndpoints || []).map(canonicalScriptMatchKey)
  );
  const waypointKeys = new Set(
    (safeWorkspace.avayaWaypoints || []).map(canonicalScriptMatchKey)
  );

  interface MutableItem {
    id: string;
    category: InventoryCategory;
    subType: InventorySubType;
    name: string;
    normalizedKey: string;
    status: InventoryStatus;
    detailsParts: Set<string>;
    scriptNumbers: Set<string>;
    scriptLabels: Map<string, string>;
    sourceFiles: Set<string>;
    sections: Set<string>;
    lineNumbers: Set<number>;
    occurrences: InventoryOccurrence[];
    seenOccurrenceKeys: Set<string>;
    readCount?: number;
    writeCount?: number;
    priority?: number;
    endpointPath?: string;
    apiVersion?: string;
    scheduleSummary?: string;
    assignedValues: Set<string>;
    conditions: Set<string>;
    dtmfOptions: Set<string>;
    timerSeconds?: number;
    genesysTargetHint?: string;
  }

  const itemMap = new Map<string, MutableItem>();
  let activeConditionContext = '';

  const registerAsset = (params: {
    category: InventoryCategory;
    subType: InventorySubType;
    name: string;
    normalizedKey?: string;
    status?: InventoryStatus;
    detail?: string;
    priority?: number;
    endpointPath?: string;
    apiVersion?: string;
    scheduleSummary?: string;
    assignedValue?: string;
    condition?: string;
    dtmfOption?: string;
    timerSeconds?: number;
    genesysTargetHint?: string;
    occurrence?: {
      scriptNumber: string;
      scriptName: string;
      fileName?: string;
      sectionName?: string;
      lineNumber?: number;
      command: string;
      contextSnippet: string;
      conditionContext?: string;
      extractedValue?: string;
      genesysMappingHint?: string;
    };
  }): MutableItem | null => {
    const cleanName = redactInventorySnippet(cleanToken(params.name));
    if (!cleanName || cleanName === '-1' || cleanName === '0') return null;

    const normKey = (params.normalizedKey || cleanName).toLowerCase().trim();
    const mapKey = `${params.category}::${params.subType}::${normKey}`;
    const desiredStatus: InventoryStatus = params.status || 'active';
    const defaultHint = params.genesysTargetHint || inferGenesysTargetHint(params.category, params.subType);

    let item = itemMap.get(mapKey);
    if (!item) {
      item = {
        id: mapKey,
        category: params.category,
        subType: params.subType,
        name: cleanName,
        normalizedKey: normKey,
        status: desiredStatus,
        detailsParts: new Set(),
        scriptNumbers: new Set(),
        scriptLabels: new Map(),
        sourceFiles: new Set(),
        sections: new Set(),
        lineNumbers: new Set(),
        occurrences: [],
        seenOccurrenceKeys: new Set(),
        priority: params.priority,
        endpointPath: params.endpointPath
          ? redactInventorySnippet(params.endpointPath)
          : undefined,
        apiVersion: params.apiVersion,
        scheduleSummary: params.scheduleSummary,
        assignedValues: new Set(),
        conditions: new Set(),
        dtmfOptions: new Set(),
        timerSeconds: params.timerSeconds,
        genesysTargetHint: defaultHint,
      };
      itemMap.set(mapKey, item);
    } else {
      if (statusPriority(desiredStatus) > statusPriority(item.status)) {
        item.status = desiredStatus;
      }
      if (params.priority !== undefined && item.priority === undefined) {
        item.priority = params.priority;
      }
      if (params.endpointPath && !item.endpointPath) {
        item.endpointPath = redactInventorySnippet(params.endpointPath);
      }
      if (params.apiVersion && !item.apiVersion) {
        item.apiVersion = params.apiVersion;
      }
      if (params.scheduleSummary && !item.scheduleSummary) {
        item.scheduleSummary = params.scheduleSummary;
      }
      if (params.timerSeconds !== undefined && item.timerSeconds === undefined) {
        item.timerSeconds = params.timerSeconds;
      }
      if (params.genesysTargetHint && !item.genesysTargetHint) {
        item.genesysTargetHint = params.genesysTargetHint;
      }
    }

    if (params.detail) {
      item.detailsParts.add(redactInventorySnippet(params.detail));
    }
    if (params.assignedValue) {
      const safeVal = redactInventorySnippet(params.assignedValue).trim();
      if (safeVal) item.assignedValues.add(safeVal);
    }
    const effectiveCond = params.condition || params.occurrence?.conditionContext || activeConditionContext;
    if (effectiveCond) {
      const safeCond = redactInventorySnippet(effectiveCond).trim();
      if (safeCond) item.conditions.add(safeCond);
    }
    if (params.dtmfOption) {
      const safeOpt = redactInventorySnippet(params.dtmfOption).trim();
      if (safeOpt) item.dtmfOptions.add(safeOpt);
    }

    if (params.occurrence) {
      const occ = params.occurrence;
      const lineNum = Math.max(1, occ.lineNumber || 1);
      const section = (occ.sectionName || 'Init / Hauptebene').trim();
      const fileName = occ.fileName || `${occ.scriptNumber}.s`;
      const snippet = redactInventorySnippet(occ.contextSnippet || '').trim();
      const condCtx = redactInventorySnippet(occ.conditionContext ?? activeConditionContext ?? '').trim() || undefined;
      const extractedVal = occ.extractedValue
        ? redactInventorySnippet(occ.extractedValue).trim()
        : params.assignedValue
        ? redactInventorySnippet(params.assignedValue).trim()
        : params.timerSeconds !== undefined
        ? `${params.timerSeconds}s`
        : params.priority !== undefined
        ? `Prio ${params.priority}`
        : undefined;
      const mappingHint = occ.genesysMappingHint || defaultHint;
      const occKey = `${occ.scriptNumber}::${section}::${lineNum}::${occ.command}::${snippet.slice(0, 120)}`;

      item.scriptNumbers.add(occ.scriptNumber);
      item.sourceFiles.add(fileName);
      item.sections.add(section);
      item.lineNumbers.add(lineNum);
      item.scriptLabels.set(
        occ.scriptNumber,
        occ.scriptName && occ.scriptName !== occ.scriptNumber
          ? `${occ.scriptNumber} (${occ.scriptName})`
          : occ.scriptNumber
      );

      if (!item.seenOccurrenceKeys.has(occKey)) {
        item.seenOccurrenceKeys.add(occKey);
        item.occurrences.push({
          id: `${mapKey}::${occKey}`,
          category: item.category,
          categoryLabel: INVENTORY_CATEGORY_LABELS[item.category],
          subType: item.subType,
          subTypeLabel: INVENTORY_SUBTYPE_LABELS[item.subType],
          itemId: item.id,
          itemName: item.name,
          status: item.status,
          statusLabel: INVENTORY_STATUS_LABELS[item.status],
          scriptNumber: occ.scriptNumber,
          scriptName: occ.scriptName || occ.scriptNumber,
          fileName,
          sectionName: section,
          lineNumber: lineNum,
          command: occ.command,
          contextSnippet: snippet,
          conditionContext: condCtx,
          extractedValue: extractedVal,
          genesysMappingHint: mappingHint,
        });
      }
    }

    return item;
  };

  // Track variable reads/writes/declarations globally & per-script for unused detection
  interface VarTracker {
    name: string;
    subType: InventorySubType;
    declared: boolean;
    writeCount: number;
    readCount: number;
    initialValues: Set<string>;
    lastWriteOcc?: {
      scriptNumber: string;
      scriptName: string;
      fileName: string;
      sectionName: string;
      lineNumber: number;
      command: string;
      contextSnippet: string;
    };
  }
  const varTrackers = new Map<string, VarTracker>();

  const ensureVarTracker = (varName: string, subTypeHint?: InventorySubType): VarTracker | null => {
    const clean = cleanToken(varName);
    if (!clean || /^\d+$/.test(clean)) return null;
    const low = clean.toLowerCase();
    if (OCL_KEYWORDS_NON_VAR.has(low)) return null;
    const inferredSubType: InventorySubType =
      subTypeHint ||
      (/^(?:gv_|sys_)/i.test(clean) ? 'global-var' : 'local-var');

    let t = varTrackers.get(low);
    if (!t) {
      t = {
        name: clean,
        subType: inferredSubType,
        declared: false,
        writeCount: 0,
        readCount: 0,
        initialValues: new Set(),
      };
      varTrackers.set(low, t);
    } else if (inferredSubType === 'global-var' && t.subType === 'local-var') {
      t.subType = 'global-var';
    }
    return t;
  };

  // Scan each module's raw lines AND parsed rules
  for (const mod of modules) {
    const fileName = mod.sourceFilename || `${mod.scriptNumber}.s`;
    const sourceLines = splitModuleSourceLines(mod.rawText);

    // Script-level CDN & Entry DNIS
    if (mod.cdnAlias) {
      registerAsset({
        category: 'numbers_dnis_cdn',
        subType: 'cdn',
        name: mod.cdnAlias,
        detail: `Skript-CDN Alias für ${mod.scriptNumber} (${mod.scriptName})`,
        occurrence: {
          scriptNumber: mod.scriptNumber,
          scriptName: mod.scriptName,
          fileName,
          sectionName: 'Header / Init',
          lineNumber: 1,
          command: 'CDN Header',
          contextSnippet: `CDN ${mod.cdnAlias} (${mod.scriptName})`,
        },
      });
    }

    (mod.entryDnisNumbers || []).forEach((dnis) => {
      const cleanDnis = cleanToken(dnis);
      if (!cleanDnis) return;
      registerAsset({
        category: 'numbers_dnis_cdn',
        subType: 'dnis',
        name: cleanDnis,
        detail: mod.entryOrganizationName
          ? `Eingehende DNIS · Orga: ${mod.entryOrganizationName}`
          : 'Eingehende DNIS / Routing-Nummer',
        occurrence: {
          scriptNumber: mod.scriptNumber,
          scriptName: mod.scriptName,
          fileName,
          sectionName: 'Einstieg / DNIS',
          lineNumber: 1,
          command: 'DNIS Entry',
          contextSnippet: `DNIS ${cleanDnis} -> ${mod.scriptNumber}`,
        },
      });
    });

    // OCL declarations helper
    const rawDecl = mod.rawText ? extractOclDeclaredVariables(mod.rawText.split(/\r?\n/)) : null;
    if (rawDecl) {
      rawDecl.declaredVars.forEach((vKey) => {
        const t = ensureVarTracker(vKey);
        if (t) {
          t.declared = true;
          const lit = rawDecl.staticStringLiterals.get(vKey);
          if (lit) {
            const safeLit = isHardcodedApiSecretAssignment(t.name, lit)
              ? '***redacted***'
              : redactInventorySnippet(lit, t.name, lit);
            if (safeLit) t.initialValues.add(safeLit);
          }
        }
      });
    }

    // Line-by-line deterministic OCL inspection
    let inVarDeclBlock = false;
    const conditionStack: string[] = [];
    const declaredVarsInModule = new Set<string>(
      Array.from(rawDecl?.declaredVars || []).map((v) => v.toLowerCase())
    );
    activeConditionContext = '';

    for (const srcLine of sourceLines) {
      const { lineNumber, codeText, commentText, sectionName } = srcLine;
      activeConditionContext = conditionStack.join(' && ');

      // Check commented-out active commands -> Deactivated / Commented anomalies
      if (!codeText && commentText) {
        const deactivatedCmd = commentText.match(
          /\b(EXECUTE|SUBSCRIPT|CALL\s+SCRIPT|GIVE\s+RAN|PLAY\s+PROMPT|QUEUE\s+TO\s+(?:SKILLSET|AGENT)|TRANSFER\s+TO|SEND\s+REQUEST)\s+([^\r\n*!/]+)/i
        );
        if (deactivatedCmd) {
          const targetName = cleanToken(deactivatedCmd[2]);
          registerAsset({
            category: 'anomalies_references',
            subType: 'deactivated-target',
            name: `${deactivatedCmd[1].toUpperCase()} ${targetName}`.trim(),
            status: 'deactivated',
            detail: 'Auskommentierte / deaktivierte Anweisung im Quelltext',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: 'Auskommentiert',
              contextSnippet: commentText,
            },
          });
        }
        // Check commented .wav mentions too
        const commentWavs = commentText.match(/[A-Za-z0-9ÄÖÜäöüß_.-]+\.(?:wav|vox|ulaw|mp3)\b/gi);
        if (commentWavs) {
          for (const wav of commentWavs) {
            registerAsset({
              category: 'prompts_wavs',
              subType: 'wav-file',
              name: wav,
              status: 'deactivated',
              detail: 'Audio-Datei im Kommentar referenziert',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: 'Kommentar (Audio)',
                contextSnippet: commentText,
              },
            });
          }
        }
        continue;
      }

      if (!codeText) continue;

      // Track VAR / CONST / GLOBAL declaration blocks
      if (/^end\s+(?:const|var|global)\b/i.test(codeText)) {
        inVarDeclBlock = false;
        continue;
      }
      if (/^(?:const|var|global)(?:\s+(?:var|const))?(?:\s+.*)?$/i.test(codeText) && !/\b(?:execute|queue|route)\b/i.test(codeText)) {
        const rest = codeText
          .replace(/^(?:const|var|global)(?:\s+(?:var|const))?\s*/i, '')
          .replace(/\bend\s+(?:const|var|global)\b/gi, '')
          .trim();
        if (!rest) {
          inVarDeclBlock = true;
          continue;
        }
        const declVars = rest.split(/\s*,\s*/).map((part) => part.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)/)?.[1]).filter(Boolean) as string[];
        for (const dv of declVars) {
          const tracker = ensureVarTracker(dv, /^global\b/i.test(codeText) ? 'global-var' : 'local-var');
          if (tracker) {
            tracker.declared = true;
            const eqLit = rest.match(/=\s*(?:"([^"]+)"|'([^']+)')/);
            if (eqLit) {
              const rawEqVal = eqLit[1] || eqLit[2] || '';
              const safeEqVal = isHardcodedApiSecretAssignment(dv, rawEqVal)
                ? '***redacted***'
                : redactInventorySnippet(rawEqVal, dv, rawEqVal);
              if (safeEqVal) tracker.initialValues.add(safeEqVal);
            }
            registerAsset({
              category: 'variables',
              subType: tracker.subType,
              name: dv,
              normalizedKey: dv.toLowerCase(),
              detail: /^global\b/i.test(codeText) ? 'GLOBAL Deklaration' : 'VAR / CONST Deklaration',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: codeText.split(/\s+/)[0].toUpperCase(),
                contextSnippet: codeText,
              },
            });
          }
        }
        continue;
      }
      if (inVarDeclBlock) {
        const dvMatch = codeText.match(/^([A-Za-z_][A-Za-z0-9_]*)\b/);
        if (dvMatch) {
          const dv = dvMatch[1];
          const tracker = ensureVarTracker(dv);
          if (tracker) {
            tracker.declared = true;
            registerAsset({
              category: 'variables',
              subType: tracker.subType,
              name: dv,
              normalizedKey: dv.toLowerCase(),
              detail: 'Deklarationsblock',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: 'VAR',
                contextSnippet: codeText,
              },
            });
          }
        }
        continue;
      }

      // Split inline semicolon-separated statements cleanly
      const statements = splitOclStatementsOutsideQuotes(codeText);
      for (const stmt of statements) {
        const sTrim = stmt.trim();
        if (!sTrim) continue;

        // A. GIVE RAN / PLAY PROMPT / GIVE ANNOUNCEMENT / PLAY VOICE SEGMENT / GIVE IVR
        const ranMatch = sTrim.match(
          /\b(GIVE\s+(?:RAN|ANNOUNCEMENT|IVR)|PLAY\s+(?:PROMPT|AUDIO|ANNOUNCEMENT)(?:\s+VOICE\s+SEGMENT)?)\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9ÄÖÜäöüß_.-]+))/i
        );
        const ranTarget = ranMatch
          ? cleanToken(ranMatch[2] || ranMatch[3] || ranMatch[4] || '')
          : '';
        if (ranMatch && ranTarget) {
          const cmd = ranMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const isWav = /\.(?:wav|vox|ulaw|mp3)$/i.test(ranTarget);
          registerAsset({
            category: 'prompts_wavs',
            subType: isWav ? 'wav-file' : 'prompt-ran',
            name: ranTarget,
            detail: isWav ? `Audio über ${cmd}` : `Ansage / RAN via ${cmd}`,
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: cmd,
              contextSnippet: sTrim,
            },
          });
        }

        // B. Direct .wav / .vox / .ulaw / .mp3 filenames anywhere else in active statement
        const wavMatches = sTrim.match(/[A-Za-z0-9ÄÖÜäöüß_.-]+\.(?:wav|vox|ulaw|mp3)\b/gi);
        if (wavMatches) {
          for (const wav of wavMatches) {
            if (ranTarget && wav.toLowerCase() === ranTarget.toLowerCase()) continue;
            registerAsset({
              category: 'prompts_wavs',
              subType: 'wav-file',
              name: wav,
              detail: 'Audio-Dateiname im Callflow',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: sTrim.split(/\s+/)[0].toUpperCase(),
                contextSnippet: sTrim,
              },
            });
          }
        }

        // C. GIVE MUSIC / GIVE RINGBACK
        const musicMatch = sTrim.match(
          /\b(GIVE\s+MUSIC|GIVE\s+RINGBACK)\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9ÄÖÜäöüß_.-]+))?/i
        );
        if (musicMatch) {
          const cmd = musicMatch[1].toUpperCase();
          const target = cleanToken(musicMatch[2] || musicMatch[3] || musicMatch[4] || cmd);
          registerAsset({
            category: 'prompts_wavs',
            subType: 'music-treatment',
            name: target || cmd,
            detail: 'Wartemusik / Ringback-Treatment',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: cmd,
              contextSnippet: sTrim,
            },
          });
        }

        // D. QUEUE TO SKILLSET / NETWORK SKILLSET / AGENT
        const queueMatch = sTrim.match(
          /\bQUEUE\s+TO\s+(?:(NETWORK)\s+)?(SKILLSET|AGENT)\s+(.+?)(?:\s+(?:WITH\s+)?PRIORITY\s+(\d{1,5}))?$/i
        );
        if (queueMatch) {
          const isNet = Boolean(queueMatch[1]);
          const kind = queueMatch[2].toUpperCase();
          const rawTargets = queueMatch[3].trim();
          const prioNum = queueMatch[4] ? Number(queueMatch[4]) : undefined;
          const parts = rawTargets
            .split(/\s*,\s*/)
            .map((p) => cleanToken(p))
            .filter(Boolean);

          for (const part of parts) {
            const isOverflow = /[uü]berlauf|overflow/i.test(sectionName) || /[uü]berlauf|overflow/i.test(part);
            const subType: InventorySubType =
              kind === 'AGENT'
                ? 'agent-target'
                : isOverflow
                ? 'overflow-skillset'
                : 'skillset';
            registerAsset({
              category: 'skillsets_queues',
              subType,
              name: part,
              priority: prioNum,
              detail: [
                isNet ? 'Network Skillset' : kind === 'AGENT' ? 'Direct Agent Queue' : 'Skillset Queue',
                prioNum !== undefined ? `Priorität ${prioNum}` : null,
                isOverflow ? 'Überlauf-Kontext' : null,
              ]
                .filter(Boolean)
                .join(' · '),
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: isNet ? `QUEUE TO NETWORK ${kind}` : `QUEUE TO ${kind}`,
                contextSnippet: sTrim,
              },
            });
          }
        }

        // E. GIVE CDN / TRANSFER TO / ROUTE CALL / FAXROUTING / DNIS
        const transferMatch = sTrim.match(
          /\b(GIVE\s+CDN|TRANSFER\s+TO|ROUTE\s+CALL(?:\s+TO)?|FAXROUTING)\s+(?:CDN\s+|VDN\s+|SCRIPT\s+)?(?:"([^"]+)"|'([^']+)'|(\+?\d{2,18}|[A-Za-zÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß_.-]*))/i
        );
        if (transferMatch) {
          const cmd = transferMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const target = cleanToken(transferMatch[2] || transferMatch[3] || transferMatch[4] || '');
          if (target) {
            if (isDeactivatedSentinelTarget(target)) {
              registerAsset({
                category: 'anomalies_references',
                subType: 'deactivated-target',
                name: target,
                status: 'deactivated',
                detail: `Deaktivierter Sentinel-Zielwert bei ${cmd}`,
                occurrence: {
                  scriptNumber: mod.scriptNumber,
                  scriptName: mod.scriptName,
                  fileName,
                  sectionName,
                  lineNumber,
                  command: cmd,
                  contextSnippet: sTrim,
                },
              });
            } else {
              const isCdn = /CDN/i.test(cmd);
              registerAsset({
                category: 'numbers_dnis_cdn',
                subType: isCdn ? 'cdn' : 'transfer-number',
                name: target,
                detail: isCdn ? `Routing auf CDN via ${cmd}` : `Weiterleitung / Zielrufnummer via ${cmd}`,
                occurrence: {
                  scriptNumber: mod.scriptNumber,
                  scriptName: mod.scriptName,
                  fileName,
                  sectionName,
                  lineNumber,
                  command: cmd,
                  contextSnippet: sTrim,
                },
              });
            }
          }
        }

        // VALUE <number> : ... (DNIS_Range / Dispatcher lines)
        const valueNumMatch = sTrim.match(/^\s*VALUE\s+([+\d]{3,18})\s*:/i);
        if (valueNumMatch && isLikelyPhoneOrDnisNumber(valueNumMatch[1])) {
          registerAsset({
            category: 'numbers_dnis_cdn',
            subType: 'dnis',
            name: valueNumMatch[1],
            detail: 'Eingehende DNIS / VALUE-Zuordnung',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: 'VALUE (DNIS)',
              contextSnippet: sTrim,
            },
          });
        }

        // Explicit DNIS = "...", DNIS: <num>, DNIS <num>, or CDN <id>
        const dnisCompMatch = sTrim.match(
          /(?:\bDNIS\s*={1,2}\s*|^\s*DNIS(?:\s*[:=]\s*|\s+))(?:"([+\d-]+)"|'([+\d-]+)'|([+\d]{3,18}))/i
        );
        if (dnisCompMatch) {
          const num = cleanToken(dnisCompMatch[1] || dnisCompMatch[2] || dnisCompMatch[3] || '');
          if (num) {
            registerAsset({
              category: 'numbers_dnis_cdn',
              subType: 'dnis',
              name: num,
              detail: /^\s*DNIS\b/i.test(sTrim) ? 'Eingehende DNIS-Deklaration' : 'DNIS-Abfrage im Callflow',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: /^\s*DNIS\b/i.test(sTrim) ? 'DNIS' : 'IF DNIS',
                contextSnippet: sTrim,
              },
            });
          }
        }

        const cdnDeclMatch = sTrim.match(
          /^\s*CDN(?:\s*[:=]\s*|\s+)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))/i
        );
        if (cdnDeclMatch) {
          const cdnVal = cleanToken(cdnDeclMatch[1] || cdnDeclMatch[2] || cdnDeclMatch[3] || '');
          if (cdnVal) {
            registerAsset({
              category: 'numbers_dnis_cdn',
              subType: 'cdn',
              name: cdnVal,
              detail: 'Skript-CDN Deklaration',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: 'CDN',
                contextSnippet: sTrim,
              },
            });
          }
        }

        // F. Variable Assignments: ASSIGN <val> TO <var> | ASSIGN <var> = <val> | SET <var> = <val> | INPUT / COLLECT DIGITS INTO <var>
        const assignToM = sTrim.match(
          /\bASSIGN\s+([\s\S]+?)\s+TO\s+([A-Za-z_][A-Za-z0-9_]*)\b/i
        );
        const assignEqM = !assignToM
          ? sTrim.match(/\b(?:ASSIGN|SET)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|:=)\s*([^\r\n]+)/i)
          : null;
        const collectIntoM = sTrim.match(
          /\b(?:COLLECT\s+DIGITS(?:\s+\d+)?(?:\s+INTO)?|INPUT(?:\s+INTO)?|GET\s+RESPONSE(?:\s+INTO)?|READVAR)\s+([A-Za-z_][A-Za-z0-9_]*)\b/i
        );

        let writeVarName: string | null = null;
        let rawWriteExpr = '';
        let writeCmd = 'ASSIGN';

        if (assignToM) {
          rawWriteExpr = assignToM[1].trim();
          writeVarName = assignToM[2].trim();
          writeCmd = 'ASSIGN TO';
        } else if (assignEqM) {
          writeVarName = assignEqM[1].trim();
          rawWriteExpr = assignEqM[2].trim();
          writeCmd = /^set\b/i.test(sTrim) ? 'SET' : 'ASSIGN =';
        } else if (collectIntoM) {
          writeVarName = collectIntoM[1].trim();
          rawWriteExpr = '(Runtime Input / Response)';
          writeCmd = sTrim.split(/\s+/).slice(0, 2).join(' ').toUpperCase();
        }

        if (writeVarName) {
          const isSecret = isHardcodedApiSecretAssignment(writeVarName, rawWriteExpr);
          const redactedVal = isSecret
            ? '***redacted***'
            : redactInventorySnippet(cleanToken(rawWriteExpr));
          const safeSnippet = redactInventorySnippet(sTrim, writeVarName, rawWriteExpr);
          const tracker = ensureVarTracker(writeVarName);
          if (tracker) {
            tracker.writeCount++;
            if (redactedVal) tracker.initialValues.add(redactedVal);
            tracker.lastWriteOcc = {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: writeCmd,
              contextSnippet: safeSnippet,
            };

            registerAsset({
              category: 'variables',
              subType: tracker.subType,
              name: tracker.name,
              normalizedKey: tracker.name.toLowerCase(),
              detail: redactedVal ? `Zuweisung: ${redactedVal}` : 'Zuweisung',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: writeCmd,
                contextSnippet: safeSnippet,
              },
            });
          }

          // Cross-register special Sys_* semantic resources
          if (/^Sys_Team_Skillset$/i.test(writeVarName) && redactedVal) {
            registerAsset({
              category: 'skillsets_queues',
              subType: 'skillset',
              name: redactedVal,
              detail: 'Primäres Team-Skillset via Sys_Team_Skillset',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: 'Sys_Team_Skillset',
                contextSnippet: sTrim,
              },
            });
          } else if (/^Sys_Ueberlauf_Skillset$/i.test(writeVarName) && redactedVal) {
            registerAsset({
              category: 'skillsets_queues',
              subType: 'overflow-skillset',
              name: redactedVal,
              detail: 'Überlauf-Skillset via Sys_Ueberlauf_Skillset',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: 'Sys_Ueberlauf_Skillset',
                contextSnippet: sTrim,
              },
            });
          } else if (/^Sys_Musik$/i.test(writeVarName) && redactedVal) {
            registerAsset({
              category: 'prompts_wavs',
              subType: 'music-treatment',
              name: `Musik-ID ${redactedVal}`,
              detail: 'Wartemusik-ID via Sys_Musik',
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: 'Sys_Musik',
                contextSnippet: sTrim,
              },
            });
          } else if (/^Sys_Ansage/i.test(writeVarName) && redactedVal) {
            registerAsset({
              category: 'prompts_wavs',
              subType: /\.(?:wav|vox|ulaw|mp3)$/i.test(redactedVal) ? 'wav-file' : 'prompt-ran',
              name: redactedVal,
              detail: `Ansage-Parameter via ${writeVarName}`,
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: writeVarName,
                contextSnippet: sTrim,
              },
            });
          }

          // RHS phone number literal assigned to routing variable
          if (isLikelyPhoneOrDnisNumber(redactedVal) && /route|ziel|number|rufnummer|cdn|dnis|transfer/i.test(writeVarName)) {
            registerAsset({
              category: 'numbers_dnis_cdn',
              subType: 'transfer-number',
              name: redactedVal,
              detail: `Rufnummer zugewiesen an ${writeVarName}`,
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: writeCmd,
                contextSnippet: sTrim,
              },
            });
          }
        }

        // G. Variable Reads, System Intrinsics & Branch Conditions in IF / WHERE / SELECT
        if (/^(?:END\s+(?:IF|WHERE|SELECT)|ENDIF)\b/i.test(sTrim)) {
          if (conditionStack.length > 0) conditionStack.pop();
          activeConditionContext = conditionStack.join(' && ');
        } else if (/^ELSE\b(?!\s*IF\b)/i.test(sTrim)) {
          if (conditionStack.length > 0) {
            const top = conditionStack.pop()!;
            conditionStack.push(`ELSE (NICHT ${top})`);
          }
          activeConditionContext = conditionStack.join(' && ');
        }

        const condMatch = sTrim.match(/^(IF|ELSE\s*IF|ELSIF|WHERE|SELECT)\s+(.+?)(?:\s+THEN\b|$)/i);
        if (condMatch) {
          const condKeyword = condMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const condExpr = condMatch[2].trim();
          const safeCondExpr = redactInventorySnippet(condExpr);
          if (/^(?:ELSE\s*IF|ELSIF)$/i.test(condKeyword)) {
            if (conditionStack.length > 0) conditionStack.pop();
            conditionStack.push(safeCondExpr);
          } else {
            conditionStack.push(safeCondExpr);
          }
          activeConditionContext = conditionStack.join(' && ');

          // Register the full branch condition as a structured Logic asset
          if (safeCondExpr && safeCondExpr.length >= 2) {
            registerAsset({
              category: 'dtmf_timers_logic',
              subType: 'branch-condition',
              name: `${condKeyword} ${safeCondExpr}`,
              normalizedKey: `cond::${safeCondExpr.toLowerCase()}`,
              condition: safeCondExpr,
              detail: `Verzweigungsbedingung (${condKeyword}) in Section ${sectionName}`,
              occurrence: {
                scriptNumber: mod.scriptNumber,
                scriptName: mod.scriptName,
                fileName,
                sectionName,
                lineNumber,
                command: condKeyword,
                contextSnippet: sTrim,
                conditionContext: safeCondExpr,
                extractedValue: safeCondExpr,
              },
            });
          }

          // Check System Intrinsics first
          for (const sys of SYSTEM_INTRINSIC_PATTERNS) {
            if (sys.pattern.test(condExpr)) {
              registerAsset({
                category: 'variables',
                subType: 'system-var',
                name: sys.canonical,
                normalizedKey: `sys::${sys.canonical.toLowerCase()}`,
                detail: sys.label,
                condition: safeCondExpr,
                occurrence: {
                  scriptNumber: mod.scriptNumber,
                  scriptName: mod.scriptName,
                  fileName,
                  sectionName,
                  lineNumber,
                  command: 'System-Kontext',
                  contextSnippet: sTrim,
                  conditionContext: safeCondExpr,
                },
              });
            }
          }

          // Extract identifier tokens outside quotes as variable reads
          const exprWithoutQuotes = condExpr.replace(/"[^"]*"|'[^']*'/g, ' ');
          const tokens = exprWithoutQuotes.match(/\b[A-Za-z_][A-Za-z0-9_]{1,}\b/g) || [];
          for (const tok of tokens) {
            const low = tok.toLowerCase();
            if (
              OCL_KEYWORDS_NON_VAR.has(low) ||
              /^(?:clid|ani|dnis|ewt|date|time|dayofweek|current_date|current_time)$/i.test(low)
            ) {
              continue;
            }
            const tracker = ensureVarTracker(tok);
            if (tracker) {
              tracker.readCount++;
              registerAsset({
                category: 'variables',
                subType: tracker.subType,
                name: tracker.name,
                normalizedKey: tracker.name.toLowerCase(),
                detail: 'Gelesen in Bedingung / Verzweigung',
                condition: safeCondExpr,
                occurrence: {
                  scriptNumber: mod.scriptNumber,
                  scriptName: mod.scriptName,
                  fileName,
                  sectionName,
                  lineNumber,
                  command: 'IF / Bedingung',
                  contextSnippet: sTrim,
                  conditionContext: safeCondExpr,
                },
              });
            }
          }
        }

        // H. External DB, Hist, SQL, ODBC, HDX, FlixCheck, Oracle, HTTP Calls
        const dbHist = inferDbHistType(sTrim);
        if (dbHist) {
          registerAsset({
            category: 'external_db_hist_api',
            subType: dbHist.subType,
            name: dbHist.target,
            detail: `Befehl: ${dbHist.command}`,
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: dbHist.command,
              contextSnippet: sTrim,
            },
          });
        }

        // I. Subflows: EXECUTE / SUBSCRIPT / CALL SCRIPT / GOTO SCRIPT
        const execMatch = sTrim.match(
          /\b(EXECUTE|SUBSCRIPT|CALL\s+SCRIPT|GOTO\s+SCRIPT)\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9ÄÖÜäöüß_.-]+))/i
        );
        if (execMatch) {
          const cmd = execMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const target = cleanToken(execMatch[2] || execMatch[3] || execMatch[4] || '');
          if (target) {
            if (isDeactivatedSentinelTarget(target)) {
              registerAsset({
                category: 'anomalies_references',
                subType: 'deactivated-target',
                name: target,
                status: 'deactivated',
                detail: `Deaktiviertes Sentinel-Ziel bei ${cmd}`,
                occurrence: {
                  scriptNumber: mod.scriptNumber,
                  scriptName: mod.scriptName,
                  fileName,
                  sectionName,
                  lineNumber,
                  command: cmd,
                  contextSnippet: sTrim,
                },
              });
            } else {
              const targetKey = canonicalScriptMatchKey(target);
              const matchedMod = moduleByKey.get(targetKey);
              const isWaypoint = waypointKeys.has(targetKey) || Boolean(classifyAvayaWaypointTarget(target));
              const isExternal = externalKeys.has(targetKey);
              const isDynamicVar =
                !matchedMod &&
                (declaredVarsInModule.has(target.toLowerCase()) ||
                  isDynamicAvayaVariableTarget(target));
              const subType: InventorySubType = matchedMod
                ? 'subflow-internal'
                : isDynamicVar
                ? 'dynamic-subflow'
                : isWaypoint || isExternal
                ? 'common-module'
                : 'missing-subflow';
              const status: InventoryStatus = matchedMod
                ? 'active'
                : isDynamicVar
                ? 'deprecated'
                : isWaypoint || isExternal
                ? 'active'
                : 'missing';

              registerAsset({
                category: 'subflows_modules',
                subType,
                name: matchedMod ? matchedMod.scriptNumber : target,
                normalizedKey: targetKey || target.toLowerCase(),
                status,
                detail: matchedMod
                  ? `Geladenes Skript (${matchedMod.scriptName})`
                  : isDynamicVar
                  ? `Dynamisches Ziel über Variable ${target} (Laufzeit-Dispatch)`
                  : isWaypoint || isExternal
                  ? 'Externer / Avaya Common Module Endpunkt'
                  : 'Keine geladene Quelldatei im Workspace',
                occurrence: {
                  scriptNumber: mod.scriptNumber,
                  scriptName: mod.scriptName,
                  fileName,
                  sectionName,
                  lineNumber,
                  command: cmd,
                  contextSnippet: sTrim,
                },
              });
            }
          }
        }

        // J. Schedules, SondZeit & Holiday rules (line-level provenance)
        const todMatch = sTrim.match(
          /\bTIME\s+OF\s+DAY\s+([0-2]?\d:[0-5]\d\s*(?:\.\.|-|bis|to)\s*[0-2]?\d:[0-5]\d)/i
        );
        if (todMatch) {
          const windowText = todMatch[1].replace(/\s+/g, '');
          registerAsset({
            category: 'schedules_holidays',
            subType: 'schedule-window',
            name: `TIME OF DAY ${windowText}`,
            scheduleSummary: windowText,
            detail: 'Zeitfenster-Bedingung im Skript',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: 'TIME OF DAY',
              contextSnippet: sTrim,
            },
          });
        }

        const dowMatch = sTrim.match(
          /\bDAY\s+OF\s+WEEK\s+([A-Za-zÄÖÜäöüß]+(?:\s*(?:\.\.|-|,)\s*[A-Za-zÄÖÜäöüß]+)*)/i
        );
        if (dowMatch) {
          const daysText = dowMatch[1].trim();
          registerAsset({
            category: 'schedules_holidays',
            subType: 'schedule-window',
            name: `DAY OF WEEK ${daysText}`,
            scheduleSummary: daysText,
            detail: 'Wochentags-Bedingung im Skript',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: 'DAY OF WEEK',
              contextSnippet: sTrim,
            },
          });
        }

        const sondZeitMatch = sTrim.match(/\b([A-Za-z0-9_]*SondZeit[A-Za-z0-9_]*)\b/i);
        if (sondZeitMatch) {
          registerAsset({
            category: 'schedules_holidays',
            subType: 'sondzeit-profile',
            name: sondZeitMatch[1],
            detail: 'SondZeit-Profil / Sonderöffnungszeit',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: 'SondZeit',
              contextSnippet: sTrim,
            },
          });
        }

        if (/\b(?:Sys_?Holiday[A-Za-z0-9_]*|Feiertag[A-Za-z0-9_]*|Holiday[A-Za-z0-9_]*)\b/i.test(sTrim)) {
          const holMatch = sTrim.match(
            /\b(Sys_?Holiday[A-Za-z0-9_]*|Feiertag[A-Za-z0-9_]*|Holiday[A-Za-z0-9_]*)\b/i
          );
          const holName = holMatch ? holMatch[1] : 'Feiertagsprüfung';
          registerAsset({
            category: 'schedules_holidays',
            subType: 'holiday-rule',
            name: holName,
            detail: 'Feiertags- / Sonderstatusprüfung im Callflow',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: 'Feiertagsprüfung',
              contextSnippet: sTrim,
            },
          });
        }

        // K. DTMF / IVR Menu & COLLECT DIGITS
        const collectMatch = sTrim.match(
          /\b(COLLECT\s+(?:(\d+)\s+)?DIGITS|GIVE\s+IVR|MENU)\b\s*(.*)/i
        );
        if (collectMatch) {
          const cmd = collectMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const digitCount = collectMatch[2] ? `${collectMatch[2]} Ziffern` : '';
          const restArg = cleanToken(collectMatch[3] || '');
          const menuName = restArg
            ? `${cmd} (${restArg})`
            : `${cmd} [${mod.scriptNumber} · ${sectionName}]`;
          registerAsset({
            category: 'dtmf_timers_logic',
            subType: 'dtmf-menu',
            name: menuName,
            normalizedKey: `dtmf::${mod.scriptNumber.toLowerCase()}::${sectionName.toLowerCase()}::${cmd.toLowerCase()}`,
            dtmfOption: [digitCount, restArg].filter(Boolean).join(' · ') || 'DTMF Eingabe',
            detail: [
              'IVR / DTMF Eingabeabfrage',
              digitCount || null,
              restArg ? `Parameter: ${restArg}` : null,
            ]
              .filter(Boolean)
              .join(' · '),
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: cmd,
              contextSnippet: sTrim,
              extractedValue: [digitCount, restArg].filter(Boolean).join(' ') || cmd,
            },
          });
        }

        // DTMF Menu choice lines: VALUE '1' : ... / CASE 1 : ... / WHEN '1' : ...
        const dtmfChoiceMatch = sTrim.match(
          /^\s*(VALUE|CASE|WHEN)\s+["']?([0-9*#])["']?\s*(?::|THEN|->)?\s*(.*)$/i
        );
        if (dtmfChoiceMatch) {
          const digit = dtmfChoiceMatch[2];
          const actionText = cleanToken(dtmfChoiceMatch[3] || '');
          const optLabel = actionText ? `Taste ${digit} -> ${actionText}` : `Taste ${digit}`;
          registerAsset({
            category: 'dtmf_timers_logic',
            subType: 'dtmf-menu',
            name: `DTMF Menü [${mod.scriptNumber} · ${sectionName}]`,
            normalizedKey: `dtmf-choice::${mod.scriptNumber.toLowerCase()}::${sectionName.toLowerCase()}`,
            dtmfOption: optLabel,
            detail: `Menüauswahl: ${optLabel}`,
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: `${dtmfChoiceMatch[1].toUpperCase()} ${digit}`,
              contextSnippet: sTrim,
              extractedValue: optLabel,
            },
          });
        }

        // L. WAIT / DELAY / PAUSE / GIVE TREATMENT Timers
        const waitMatch = sTrim.match(
          /\b(WAIT(?:\s+FOR)?|DELAY|PAUSE|GIVE\s+TREATMENT)\s+(\d+(?:\.\d+)?)\s*(sec(?:onds?)?|sek(?:unden?)?|min(?:uten?)?|ms)?\b/i
        );
        if (waitMatch) {
          const cmd = waitMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const rawNum = Number(waitMatch[2]);
          const unitRaw = (waitMatch[3] || 's').toLowerCase();
          const seconds = unitRaw.startsWith('min')
            ? rawNum * 60
            : unitRaw === 'ms'
            ? rawNum / 1000
            : rawNum;
          registerAsset({
            category: 'dtmf_timers_logic',
            subType: 'wait-timer',
            name: `${cmd} ${rawNum}${unitRaw.startsWith('min') ? ' min' : unitRaw === 'ms' ? ' ms' : ' s'}`,
            timerSeconds: Number.isFinite(seconds) ? seconds : undefined,
            detail: `Timer / Wartezeit (${Number.isFinite(seconds) ? `${seconds} Sekunden` : waitMatch[2]})`,
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: cmd,
              contextSnippet: sTrim,
              extractedValue: `${Number.isFinite(seconds) ? seconds : rawNum}s`,
            },
          });
        }

        // M. Terminal Endpoints: DISCONNECT / DROP / GIVE BUSY / RETURN / EXIT
        const termMatch = sTrim.match(/^\s*(DISCONNECT|DROP|GIVE\s+BUSY|RETURN|EXIT)\b(.*)$/i);
        if (termMatch) {
          const cmd = termMatch[1].toUpperCase().replace(/\s+/g, ' ');
          const extra = cleanToken(termMatch[2] || '');
          registerAsset({
            category: 'dtmf_timers_logic',
            subType: 'terminal-action',
            name: extra ? `${cmd} (${extra})` : cmd,
            detail: `Abschluss- / Endpunktaktion (${cmd})`,
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName,
              lineNumber,
              command: cmd,
              contextSnippet: sTrim,
              extractedValue: extra || cmd,
            },
          });
        }
      }
    }
    activeConditionContext = '';

    // Also inspect parsed ScriptRule objects (captures Visio & synthetic structures!)
    for (const rule of mod.rules) {
      const section = rule.sectionName || rule.eventName || `Prio ${rule.prio}`;
      const lineNumber = Math.max(1, rule.prio || 1);

      if (rule.announcement) {
        const cleanAnn = cleanToken(rule.announcement.replace(/^(?:RAN|Musik:)\s+/i, ''));
        const isWav = /\.(?:wav|vox|ulaw|mp3)$/i.test(cleanAnn);
        const isMusic = /^Musik:/i.test(rule.announcement);
        registerAsset({
          category: 'prompts_wavs',
          subType: isWav ? 'wav-file' : isMusic ? 'music-treatment' : 'prompt-ran',
          name: cleanAnn || rule.announcement,
          detail: rule.treatmentInfo ? `Treatment: ${rule.treatmentInfo}` : 'Regel-Ansage / RAN',
          occurrence: {
            scriptNumber: mod.scriptNumber,
            scriptName: mod.scriptName,
            fileName,
            sectionName: section,
            lineNumber,
            command: 'Rule Announcement',
            contextSnippet: rule.rawLine || rule.stepName,
          },
        });
      }

      if (rule.queueTarget) {
        const isOverflow = /[uü]berlauf|overflow/i.test(rule.stepName) || /[uü]berlauf|overflow/i.test(section);
        const subType: InventorySubType =
          rule.queueKind === 'agent'
            ? 'agent-target'
            : isOverflow
            ? 'overflow-skillset'
            : 'skillset';
        if (rule.queueKind === 'cdn') {
          registerAsset({
            category: 'numbers_dnis_cdn',
            subType: 'cdn',
            name: rule.queueTarget,
            detail: 'CDN-Ziel aus Callflow-Regel',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName: section,
              lineNumber,
              command: 'CDN Target',
              contextSnippet: rule.rawLine || rule.stepName,
            },
          });
        } else {
          registerAsset({
            category: 'skillsets_queues',
            subType,
            name: rule.queueTarget,
            priority: rule.skillsetPriority,
            detail: rule.skillsetPriority !== undefined ? `Priorität ${rule.skillsetPriority}` : 'Regel-Queue / Skillset',
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName: section,
              lineNumber,
              command: rule.queueKind === 'agent' ? 'Queue Agent' : 'Queue Skillset',
              contextSnippet: rule.rawLine || rule.stepName,
            },
          });
        }
      }

      if (rule.srcRouteNumber) {
        registerAsset({
          category: 'numbers_dnis_cdn',
          subType: 'dnis',
          name: rule.srcRouteNumber,
          detail: rule.organizationName ? `Orga: ${rule.organizationName}` : 'Route / DNIS Nummer',
          occurrence: {
            scriptNumber: mod.scriptNumber,
            scriptName: mod.scriptName,
            fileName,
            sectionName: section,
            lineNumber,
            command: 'Route Number',
            contextSnippet: rule.rawLine || rule.stepName,
          },
        });
      }

      if (rule.externalIntegration) {
        const ext = rule.externalIntegration;
        const apiName = ext.isFlixcheck
          ? `FlixCheck (${ext.actionLabel}${ext.templateId ? ` · ${ext.templateId}` : ''})`
          : `${ext.providerId || 'HDX'} (${ext.actionLabel})`;
        const isDeprecated = ext.isFlixcheck && ext.apiVersion === 'v1-legacy';
        const missingFallback =
          (ext.commandKind === 'send-request' || ext.commandKind === 'host-call') &&
          (ext.hasResponseHandler === false || ext.hasErrorFallback === false);

        registerAsset({
          category: 'external_db_hist_api',
          subType: ext.isFlixcheck ? 'flixcheck-api' : 'db-hist-call',
          name: apiName,
          status: isDeprecated || ext.hasHardcodedSecret ? 'deprecated' : 'active',
          endpointPath: ext.endpointPath,
          apiVersion: ext.apiVersion,
          detail: [
            ext.channelLabel ? `Kanal: ${ext.channelLabel}` : null,
            ext.endpointPath ? `Endpunkt: ${redactPotentialSecrets(ext.endpointPath)}` : null,
            `API: ${ext.apiVersion}`,
            isDeprecated ? 'v1 abgekündigt' : null,
            missingFallback ? 'Kein Error-/Timeout-Fallback' : null,
            ext.hasHardcodedSecret ? 'Klartext-Secret erkannt (maskiert)' : null,
          ]
            .filter(Boolean)
            .join(' · '),
          occurrence: {
            scriptNumber: mod.scriptNumber,
            scriptName: mod.scriptName,
            fileName,
            sectionName: section,
            lineNumber,
            command: ext.commandKind.toUpperCase(),
            contextSnippet: rule.rawLine || rule.stepName,
          },
        });

        if (isDeprecated || ext.hasHardcodedSecret || missingFallback) {
          registerAsset({
            category: 'anomalies_references',
            subType: 'missing-reference',
            name: `${apiName} [${mod.scriptNumber}]`,
            status: 'deprecated',
            detail: [
              isDeprecated ? 'FlixCheck API v1 veraltet' : null,
              missingFallback ? 'Fehlender GET RESPONSE / Fehler-Fallback' : null,
              ext.hasHardcodedSecret ? 'Möglicher API-Key maskiert' : null,
            ]
              .filter(Boolean)
              .join(' · '),
            occurrence: {
              scriptNumber: mod.scriptNumber,
              scriptName: mod.scriptName,
              fileName,
              sectionName: section,
              lineNumber,
              command: 'API Review',
              contextSnippet: rule.rawLine || rule.stepName,
            },
          });
        }
      }
    }
  }

  // Merge Registry variables (ensures any ASSIGN variables caught by stripScriptCommentsAndNoise are included)
  for (const regVar of registry.variables) {
    const tracker = ensureVarTracker(regVar.variableName);
    for (const vEntry of regVar.valuesByScript) {
      const isSecretReg = isHardcodedApiSecretAssignment(regVar.variableName, vEntry.value);
      const safeVal = isSecretReg
        ? '***redacted***'
        : redactInventorySnippet(cleanToken(vEntry.value), regVar.variableName, vEntry.value);
      if (tracker) {
        tracker.writeCount = Math.max(1, tracker.writeCount);
        if (safeVal) tracker.initialValues.add(safeVal);
      }
      registerAsset({
        category: 'variables',
        subType: tracker ? tracker.subType : 'local-var',
        name: regVar.variableName,
        normalizedKey: regVar.variableName.toLowerCase(),
        detail: `Initialwert: ${safeVal}`,
        occurrence: {
          scriptNumber: vEntry.scriptNumber,
          scriptName: vEntry.scriptName,
          fileName: `${vEntry.scriptNumber}.s`,
          sectionName: 'Variablen / ASSIGN',
          lineNumber: 1,
          command: 'ASSIGN',
          contextSnippet: `${regVar.variableName} = ${safeVal}`,
        },
      });
    }
  }

  // Enrich Variables with Read/Write counts & flag unused non-system variables
  for (const [lowKey, tracker] of varTrackers.entries()) {
    const itemKey = `variables::${tracker.subType}::${lowKey}`;
    const item = itemMap.get(itemKey);
    if (item) {
      item.readCount = tracker.readCount;
      item.writeCount = tracker.writeCount;
      const isSysOut = /^sys_/i.test(tracker.name);
      const isUnused = !isSysOut && (tracker.declared || tracker.writeCount > 0) && tracker.readCount === 0;
      const isUnproven = tracker.readCount > 0 && tracker.writeCount === 0 && !tracker.declared;

      if (isUnused) {
        item.status = 'unused';
        item.detailsParts.add('Deklariert/gesetzt, aber im Workspace nie gelesen');
        if (tracker.lastWriteOcc) {
          registerAsset({
            category: 'anomalies_references',
            subType: 'unused-variable',
            name: tracker.name,
            normalizedKey: `unused-var::${lowKey}`,
            status: 'unused',
            detail: `Variable deklariert/gesetzt (${tracker.writeCount}x), aber 0x gelesen`,
            occurrence: tracker.lastWriteOcc,
          });
        }
      } else if (isUnproven) {
        item.status = 'deprecated';
        item.detailsParts.add('Im Callflow gelesen ohne lokale Quelle (Provenance prüfen)');
      }

      if (tracker.initialValues.size > 0) {
        const safeVals: string[] = [];
        for (const rawVal of tracker.initialValues) {
          const safeVal = isHardcodedApiSecretAssignment(tracker.name, rawVal)
            ? '***redacted***'
            : redactInventorySnippet(rawVal, tracker.name, rawVal);
          if (safeVal) {
            item.assignedValues.add(safeVal);
            if (!safeVals.includes(safeVal)) safeVals.push(safeVal);
          }
        }
        if (safeVals.length > 0) {
          item.detailsParts.add(`Werte: ${safeVals.join(', ')}`);
        }
      }
      item.detailsParts.add(`Schreibzugriffe: ${tracker.writeCount} · Lesezugriffe: ${tracker.readCount}`);
    }
  }

  // Schedules, SondZeit Profiles & Holiday Rules
  for (const sRow of scheduleRows) {
    if (sRow.openingHours && !/24\/7|ohne zeitbeschränkung|ganztägig/i.test(sRow.openingHours)) {
      const isSondZeit = /sondzeit/i.test(sRow.scheduleSource || sRow.openingHours);
      registerAsset({
        category: 'schedules_holidays',
        subType: isSondZeit ? 'sondzeit-profile' : 'schedule-window',
        name: isSondZeit && sRow.scheduleSource ? sRow.scheduleSource : sRow.openingHours,
        scheduleSummary: sRow.openingHours,
        detail: [
          isSondZeit ? 'SondZeit-Profil' : 'Reguläre Öffnungszeit',
          sRow.closedOrOverflowAction && sRow.closedOrOverflowAction !== '—'
            ? `Überlauf: ${sRow.closedOrOverflowAction}`
            : null,
        ]
          .filter(Boolean)
          .join(' · '),
        occurrence: {
          scriptNumber: sRow.scriptNumber,
          scriptName: sRow.scriptName,
          fileName: moduleByKey.get(canonicalScriptMatchKey(sRow.scriptNumber))?.sourceFilename || `${sRow.scriptNumber}.s`,
          sectionName: sRow.stepName || 'Zeitplan',
          lineNumber: Math.max(1, sRow.prio || 1),
          command: isSondZeit ? 'SondZeit' : 'TIME / DAY',
          contextSnippet: `${sRow.openingHours}${sRow.scheduleSource ? ` (${sRow.scheduleSource})` : ''}`,
        },
      });
    }

    if (sRow.hasHoliday && sRow.holidayAndSpecial) {
      registerAsset({
        category: 'schedules_holidays',
        subType: 'holiday-rule',
        name: sRow.holidayAndSpecial,
        scheduleSummary: sRow.openingHours,
        detail: sRow.closedOrOverflowAction && sRow.closedOrOverflowAction !== '—'
          ? `Aktion: ${sRow.closedOrOverflowAction}`
          : 'Feiertags- / Sonderstatusprüfung',
        occurrence: {
          scriptNumber: sRow.scriptNumber,
          scriptName: sRow.scriptName,
          fileName: moduleByKey.get(canonicalScriptMatchKey(sRow.scriptNumber))?.sourceFilename || `${sRow.scriptNumber}.s`,
          sectionName: sRow.stepName || 'Feiertag',
          lineNumber: Math.max(1, sRow.prio || 1),
          command: 'Feiertagsprüfung',
          contextSnippet: sRow.holidayAndSpecial,
        },
      });
    }
  }

  // Merge Audit Findings: External Integrations (Oracle/FlixCheck), Broken Links & Orphan Scripts
  if (auditReport) {
    for (const ext of auditReport.externalIntegrations) {
      registerAsset({
        category: 'external_db_hist_api',
        subType: ext.system === 'Oracle' ? 'oracle-api' : 'flixcheck-api',
        name: `${ext.system}: ${ext.targetRaw}`,
        detail: `Kategorie: ${ext.category}`,
        occurrence: {
          scriptNumber: ext.sourceScriptKey,
          scriptName: ext.sourceFileName,
          fileName: ext.sourceFileName,
          sectionName: 'Integration',
          lineNumber: ext.lineNumber,
          command: ext.command,
          contextSnippet: `${ext.command} ${ext.targetRaw}`,
        },
      });
    }

    for (const brk of auditReport.brokenLinks) {
      registerAsset({
        category: 'anomalies_references',
        subType: 'missing-reference',
        name: brk.targetRaw,
        normalizedKey: `missing::${canonicalScriptMatchKey(brk.targetRaw)}`,
        status: 'missing',
        detail: brk.reason || `Fehlende Ziel-Referenz (${brk.command})`,
        occurrence: {
          scriptNumber: brk.sourceScriptKey,
          scriptName: brk.sourceFileName,
          fileName: brk.sourceFileName,
          sectionName: 'Referenzprüfung',
          lineNumber: brk.lineNumber,
          command: brk.command,
          contextSnippet: `Fehlendes Ziel: ${brk.targetRaw}`,
        },
      });
    }

    for (const orphan of auditReport.orphanScripts) {
      registerAsset({
        category: 'anomalies_references',
        subType: 'unused-script',
        name: `${orphan.scriptNumber} (${orphan.scriptName})`,
        normalizedKey: `orphan::${orphan.scriptKey}`,
        status: 'unused',
        detail: `Nicht aufgerufenes Skript (${orphan.outgoingEdgeCount} ausgehende Kanten)`,
        occurrence: {
          scriptNumber: orphan.scriptNumber,
          scriptName: orphan.scriptName,
          fileName: orphan.fileName,
          sectionName: 'Skript-Graph',
          lineNumber: 1,
          command: 'Orphan Script',
          contextSnippet: `${orphan.fileName} hat keine eingehenden Referenzen`,
        },
      });
    }
  }

  // Finalize InventoryItem & Occurrence sorting (UNGEKÜRZT — kein "+N" Abschneiden!)
  const finalItems: InventoryItem[] = Array.from(itemMap.values()).map((it) => {
    const sortedScripts = Array.from(it.scriptNumbers).sort((a, b) =>
      a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' })
    );
    const sortedScriptLabels = sortedScripts.map((sn) => it.scriptLabels.get(sn) || sn);
    const sortedSourceFiles = Array.from(it.sourceFiles).sort((a, b) =>
      a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' })
    );
    const sortedSections = Array.from(it.sections).sort((a, b) =>
      a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' })
    );
    const sortedLineNumbers = Array.from(it.lineNumbers).sort((a, b) => a - b);
    const assignedValuesList = Array.from(it.assignedValues);
    const conditionsList = Array.from(it.conditions);
    const dtmfOptionsList = Array.from(it.dtmfOptions);

    const sortedOccs = it.occurrences
      .map((o) => ({
        ...o,
        status: it.status,
        statusLabel: INVENTORY_STATUS_LABELS[it.status],
      }))
      .sort((a, b) => {
        const sCmp = a.scriptNumber.localeCompare(b.scriptNumber, 'de', {
          numeric: true,
          sensitivity: 'base',
        });
        if (sCmp !== 0) return sCmp;
        return a.lineNumber - b.lineNumber;
      });

    // Vollständige Skriptliste ohne "+N" Kürzung!
    const scriptsSummary = sortedScripts.length > 0 ? sortedScripts.join(', ') : '—';
    const isCommonModuleCandidate =
      it.category === 'subflows_modules' && sortedScripts.length >= 3;

    const isPromptItem = it.category === 'prompts_wavs';
    const promptSlug = isPromptItem
      ? toArchySlug(it.name.replace(/\.(?:wav|vox|ulaw|mp3)$/i, ''), 'Prompt')
      : undefined;
    const audioBindingRef = promptSlug ? `Prompt.${promptSlug}` : undefined;

    return {
      id: it.id,
      category: it.category,
      categoryLabel: INVENTORY_CATEGORY_LABELS[it.category],
      subType: it.subType,
      subTypeLabel: INVENTORY_SUBTYPE_LABELS[it.subType],
      name: it.name,
      normalizedKey: it.normalizedKey,
      status: it.status,
      statusLabel: INVENTORY_STATUS_LABELS[it.status],
      details:
        redactInventorySnippet(Array.from(it.detailsParts).join(' · ')) ||
        INVENTORY_SUBTYPE_LABELS[it.subType],
      occurrenceCount: sortedOccs.length,
      scriptCount: sortedScripts.length,
      scriptNumbers: sortedScripts,
      scriptsSummary,
      scriptLabelsList: sortedScriptLabels,
      sourceFiles: sortedSourceFiles,
      sections: sortedSections,
      lineNumbers: sortedLineNumbers,
      occurrences: sortedOccs,
      readCount: it.readCount,
      writeCount: it.writeCount,
      priority: it.priority,
      endpointPath: it.endpointPath,
      apiVersion: it.apiVersion,
      scheduleSummary: it.scheduleSummary,
      assignedValues: assignedValuesList.length > 0 ? assignedValuesList : undefined,
      conditions: conditionsList.length > 0 ? conditionsList : undefined,
      dtmfOptions: dtmfOptionsList.length > 0 ? dtmfOptionsList : undefined,
      timerSeconds: it.timerSeconds,
      isCommonModuleCandidate: isCommonModuleCandidate || undefined,
      genesysTargetHint: it.genesysTargetHint,
      promptSlug,
      audioBindingRef,
    };
  });

  finalItems.sort((a, b) => {
    const catIdxA = INVENTORY_CATEGORY_ORDER.indexOf(a.category);
    const catIdxB = INVENTORY_CATEGORY_ORDER.indexOf(b.category);
    if (catIdxA !== catIdxB) return catIdxA - catIdxB;
    const stCmp = statusPriority(b.status) - statusPriority(a.status);
    if (stCmp !== 0) return stCmp;
    return a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' });
  });

  // Build Folder Classification Summary (if provided)
  const rawFolderReport: FolderClassificationReport | null =
    options?.folderClassification || options?.folderSummary?.classificationReport || null;
  const folderClassification: InventoryFolderClassificationSummary | null = rawFolderReport
    ? {
        folderName: options?.folderSummary?.folderName,
        mode:
          options?.folderSummary?.mode ||
          (rawFolderReport.counts.indexedOnlyCount > 0 ? 'connected' : 'all'),
        activeRootSet: rawFolderReport.activeRootSet || [],
        counts: rawFolderReport.counts,
        entries: (rawFolderReport.entries || []).map((entry) => ({
          ...entry,
          statusLabel: FOLDER_STATUS_LABELS[entry.status] || entry.status,
          confidenceLabel: FOLDER_CONFIDENCE_LABELS[entry.confidence] || entry.confidence,
        })),
      }
    : null;

  // Build Genesys Migration Summary, Findings & Holiday-DB Records
  const holidayDbRecords: InventoryHolidayDbRecord[] = [];
  const seenHolidayIds = new Set<string>();
  const migrationFindings: InventoryMigrationFinding[] = [];
  const genesysScripts: InventoryGenesysScriptEntry[] = [];
  const genesysByKey = new Map<string, InventoryGenesysScriptEntry>();

  if (genesysTranslation) {
    for (const gs of genesysTranslation.scripts) {
      const mod = moduleByKey.get(gs.scriptKey);
      const scriptName = mod?.scriptName || gs.cleanName || gs.scriptNumber;
      const entry: InventoryGenesysScriptEntry = {
        scriptNumber: gs.scriptNumber,
        scriptName,
        fileName: gs.fileName,
        cleanName: gs.cleanName,
        archyFilename: gs.archyFilename,
        isEntryPoint: gs.isEntryPoint,
        incomingCallCount: gs.incomingCallCount,
        isCommonModuleTarget: gs.isCommonModuleTarget,
        targetFlowType: gs.targetFlowType,
        ...(gs.flowTypeOverridden ? { flowTypeOverridden: true } : {}),
        ...(gs.isManuallyEditedYaml ? { isManuallyEditedYaml: true } : {}),
        readiness: gs.readiness,
        readinessReasons: [...(gs.readinessReasons || [])],
        yamlValid:
          Boolean(gs.yamlValidation?.isValid) &&
          (!gs.inQueueYamlValidation || gs.inQueueYamlValidation.isValid),
        yamlErrorCount:
          (gs.yamlValidation?.errors?.length || 0) +
          (gs.inQueueYamlValidation?.errors?.length || 0),
        yamlWarningCount:
          (gs.yamlValidation?.warnings?.length || 0) +
          (gs.inQueueYamlValidation?.warnings?.length || 0),
        ...(gs.inQueueArchyFilename
          ? {
              inQueueArchyFilename: gs.inQueueArchyFilename,
              inQueueYamlValid: gs.inQueueYamlValidation?.isValid ?? true,
              inQueueYamlErrorCount: gs.inQueueYamlValidation?.errors?.length || 0,
            }
          : {}),
        irValid: Boolean(gs.irValidation?.isValid),
        irFindingCount: gs.irValidation?.findings?.length || 0,
        warningCount: gs.warnings?.length || 0,
        actionCount: gs.metrics?.actionCount || 0,
        subscriptCallCount: gs.metrics?.subscriptCallCount || 0,
        commonModuleCallCount: gs.metrics?.commonModuleCallCount || 0,
        skillsetCount: gs.metrics?.skillsetCount || 0,
        hasMultiSkillset: Boolean(gs.metrics?.hasMultiSkillset),
        backwardGotoCount: gs.metrics?.backwardGotoCount || 0,
        externalApiCount: gs.metrics?.externalApiCount || 0,
        oracleApiCount: gs.metrics?.oracleApiCount || 0,
        flixcheckApiCount: gs.metrics?.flixcheckApiCount || 0,
        brokenLinkCount: gs.metrics?.brokenLinkCount || 0,
        prunedDeadPathCount: gs.metrics?.prunedDeadPathCount || 0,
        normalizedTargetCount: gs.metrics?.normalizedTargetCount || 0,
      };
      genesysScripts.push(entry);
      genesysByKey.set(gs.scriptKey, entry);

      // Genesys script warnings
      (gs.warnings || []).forEach((w, idx) => {
        const sev = w.severity === 'blocker' ? 'blocker' : 'warning';
        migrationFindings.push({
          id: `gw::${gs.scriptKey}::${w.code}::${w.lineNumber || 0}::${idx}`,
          source: 'genesys-warning',
          sourceLabel: 'Genesys-Warnung',
          severity: sev,
          severityLabel: sev === 'blocker' ? 'Blocker' : 'Warnung',
          code: w.code,
          category: 'Genesys-Migration',
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.fileName,
          lineNumber: w.lineNumber,
          message: redactInventorySnippet(w.message),
        });
      });

      // FlowIR v1.2 findings
      (gs.irValidation?.findings || []).forEach((f, idx) => {
        const rawSev = String(f.severity || 'WARN').toUpperCase();
        const sev: InventoryMigrationFinding['severity'] =
          rawSev === 'ERROR' || rawSev === 'BLOCKER'
            ? 'error'
            : rawSev === 'INFO'
            ? 'info'
            : 'warning';
        const lineNum = f.sourceTrace?.lineStart;
        const hintParts = [
          f.variableName ? `Variable: ${f.variableName}` : null,
          f.requiresBusinessReview ? 'Fachliche Klärung erforderlich' : null,
        ].filter(Boolean);
        migrationFindings.push({
          id: `ir::${gs.scriptKey}::${f.code}::${lineNum || 0}::${idx}`,
          source: 'flow-ir',
          sourceLabel: 'FlowIR v1.2',
          severity: sev,
          severityLabel: sev === 'error' ? 'Fehler' : sev === 'info' ? 'Hinweis' : 'Warnung',
          code: f.code,
          category: f.category || 'FlowIR',
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.fileName,
          lineNumber: lineNum,
          message: redactInventorySnippet(f.message),
          suggestion: hintParts.length > 0 ? hintParts.join(' · ') : undefined,
        });
      });

      // Archy YAML validation errors & warnings
      (gs.yamlValidation?.errors || []).forEach((ye, idx) => {
        migrationFindings.push({
          id: `ye::${gs.scriptKey}::${ye.code}::${ye.lineNumber}::${idx}`,
          source: 'yaml-validation',
          sourceLabel: 'Archy YAML',
          severity: 'blocker',
          severityLabel: 'YAML-Fehler',
          code: ye.code,
          category: ye.field || 'YAML-Schema',
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.fileName,
          lineNumber: ye.lineNumber,
          message: redactInventorySnippet(ye.message),
          suggestion: ye.suggestion ? redactInventorySnippet(ye.suggestion) : undefined,
        });
      });
      (gs.yamlValidation?.warnings || []).forEach((yw, idx) => {
        migrationFindings.push({
          id: `yw::${gs.scriptKey}::${yw.code}::${yw.lineNumber}::${idx}`,
          source: 'yaml-validation',
          sourceLabel: 'Archy YAML',
          severity: 'warning',
          severityLabel: 'YAML-Warnung',
          code: yw.code,
          category: yw.field || 'YAML-Schema',
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.fileName,
          lineNumber: yw.lineNumber,
          message: redactInventorySnippet(yw.message),
          suggestion: yw.suggestion ? redactInventorySnippet(yw.suggestion) : undefined,
        });
      });

      // In-Queue companion Archy YAML validation errors & warnings
      (gs.inQueueYamlValidation?.errors || []).forEach((ye, idx) => {
        migrationFindings.push({
          id: `inq-ye::${gs.scriptKey}::${ye.code}::${ye.lineNumber}::${idx}`,
          source: 'yaml-validation',
          sourceLabel: 'Archy YAML (In-Queue)',
          severity: 'blocker',
          severityLabel: 'In-Queue YAML-Fehler',
          code: ye.code,
          category: ye.field || 'YAML-Schema',
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.inQueueArchyFilename || gs.fileName,
          lineNumber: ye.lineNumber,
          message: redactInventorySnippet(ye.message),
          suggestion: ye.suggestion ? redactInventorySnippet(ye.suggestion) : undefined,
        });
      });
      (gs.inQueueYamlValidation?.warnings || []).forEach((yw, idx) => {
        migrationFindings.push({
          id: `inq-yw::${gs.scriptKey}::${yw.code}::${yw.lineNumber}::${idx}`,
          source: 'yaml-validation',
          sourceLabel: 'Archy YAML (In-Queue)',
          severity: 'warning',
          severityLabel: 'In-Queue YAML-Warnung',
          code: yw.code,
          category: yw.field || 'YAML-Schema',
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.inQueueArchyFilename || gs.fileName,
          lineNumber: yw.lineNumber,
          message: redactInventorySnippet(yw.message),
          suggestion: yw.suggestion ? redactInventorySnippet(yw.suggestion) : undefined,
        });
      });

      // Holiday-DB lookups (resolved Data Action / Data Table)
      const resolvedLookups = gs.migrationGraph?.diagnostics?.resolvedHolidayLookups || [];
      resolvedLookups.forEach((hl, idx) => {
        const recId = `hl::${gs.scriptKey}::${hl.variableName}::${hl.lineNumber}::${idx}`;
        if (seenHolidayIds.has(recId)) return;
        seenHolidayIds.add(recId);
        holidayDbRecords.push({
          id: recId,
          scriptNumber: gs.scriptNumber,
          scriptName,
          fileName: gs.fileName,
          variableName: hl.variableName,
          booleanVarName: hl.booleanVarName,
          lookupTarget: hl.lookupTarget,
          lookupTargetLabel: hl.lookupTarget === 'dataTable' ? 'Data Table Lookup' : 'Data Action',
          targetName: hl.targetName,
          status: 'resolved',
          statusLabel: 'Aufgelöst (Holiday-DB)',
          section: hl.section || 'Init',
          lineNumber: hl.lineNumber || 1,
          originalExpression: redactInventorySnippet(hl.originalExpression || ''),
          replacedSubflow: hl.replacedSubflow,
        });
      });
    }
  }

  // Also add any detected Avaya holiday items that are NOT covered by a resolved Holiday-DB lookup as Review records
  const resolvedHolidayVarKeys = new Set(
    holidayDbRecords.map((r) => `${canonicalScriptMatchKey(r.scriptNumber)}::${r.variableName.toLowerCase()}`)
  );
  for (const hItem of finalItems.filter((i) => i.subType === 'holiday-rule')) {
    for (const occ of hItem.occurrences) {
      const checkKey = `${canonicalScriptMatchKey(occ.scriptNumber)}::${hItem.name.toLowerCase()}`;
      if (resolvedHolidayVarKeys.has(checkKey)) continue;
      const recId = `hl-rev::${occ.scriptNumber}::${hItem.name}::${occ.lineNumber}`;
      if (seenHolidayIds.has(recId)) continue;
      seenHolidayIds.add(recId);
      holidayDbRecords.push({
        id: recId,
        scriptNumber: occ.scriptNumber,
        scriptName: occ.scriptName,
        fileName: occ.fileName,
        variableName: hItem.name,
        booleanVarName: 'Flow.IsExternalHolidayToday (Review)',
        lookupTarget: 'review',
        lookupTargetLabel: 'Manuelles Review',
        targetName: 'Offene Feiertagszuordnung',
        status: 'review',
        statusLabel: 'Review erforderlich',
        section: occ.sectionName,
        lineNumber: occ.lineNumber,
        originalExpression: occ.contextSnippet,
      });
    }
  }

  const holidayResolvedCount = holidayDbRecords.filter((r) => r.status === 'resolved').length;
  const holidayReviewCount = holidayDbRecords.filter((r) => r.status === 'review').length;

  const genesysOverrideCounts = genesysTranslation
    ? countActiveGenesysProjectOverrides(genesysTranslation.projectOverrides)
    : null;
  const genesysUatReporting = genesysTranslation
    ? buildGenesysUatAndReportingExport(genesysTranslation)
    : null;

  const genesysMigration: InventoryGenesysMigrationSummary | null = genesysTranslation
    ? {
        modeLabel: genesysTranslation.compatibilityStubMode
          ? 'Platzhalter-Modus (Stubs aktiv)'
          : 'Quelltreu (Strikt)',
        compatibilityStubMode: genesysTranslation.compatibilityStubMode,
        resolvedTargetMode: genesysTranslation.resolvedTargetMode,
        overallReadiness: genesysTranslation.overallReadiness,
        summary: {
          totalScripts: genesysTranslation.summary.totalScripts,
          lowCount: genesysTranslation.summary.lowCount,
          mediumCount: genesysTranslation.summary.mediumCount,
          highCount: genesysTranslation.summary.highCount,
          commonModuleCount: genesysTranslation.summary.commonModuleCount,
          yamlValidScriptCount: genesysTranslation.summary.yamlValidScriptCount,
          yamlErrorCount: genesysTranslation.summary.yamlErrorCount,
          totalWarnings: genesysTranslation.summary.totalWarnings,
          totalIrFindings: genesysTranslation.summary.totalIrFindings,
          totalFindings: migrationFindings.length,
          blockerCount: migrationFindings.filter(
            (f) => f.severity === 'blocker' || f.severity === 'error'
          ).length,
          holidayResolvedCount,
          holidayReviewCount,
          manuallyEditedScriptCount: genesysTranslation.summary.manuallyEditedScriptCount || 0,
          flowTypeOverrideCount: genesysTranslation.summary.flowTypeOverrideCount || 0,
          targetOverrideCount: genesysOverrideCounts?.targetClassificationOverrideCount || 0,
          hasProjectOverrides: Boolean(
            (genesysOverrideCounts && genesysOverrideCounts.totalCount > 0) ||
              (genesysTranslation.summary.manuallyEditedScriptCount || 0) > 0 ||
              (genesysTranslation.summary.flowTypeOverrideCount || 0) > 0
          ),
          uatTotalPaths: genesysUatReporting?.counts.totalUatPaths || 0,
          uatGenericFallbackPaths: genesysUatReporting?.counts.genericFallbackPaths || 0,
          uatPathsWithFindings: genesysUatReporting?.counts.pathsWithFindings || 0,
          reportingMilestoneHintCount: genesysUatReporting?.counts.milestoneHintCount || 0,
          reportingOutcomeHintCount: genesysUatReporting?.counts.outcomeHintCount || 0,
        },
        scripts: genesysScripts,
        findings: migrationFindings,
      }
    : null;

  // Build Script Catalog (one comprehensive row per loaded module)
  const incomingByScript = new Map<string, Set<string>>();
  const outgoingByScript = new Map<string, Set<string>>();
  const missingByScript = new Map<string, Set<string>>();

  for (const mod of modules) {
    const srcKey = canonicalScriptMatchKey(mod.scriptNumber);
    if (!outgoingByScript.has(srcKey)) outgoingByScript.set(srcKey, new Set());
    if (!missingByScript.has(srcKey)) missingByScript.set(srcKey, new Set());
    for (const outNum of mod.outgoingNumbers || []) {
      const targetKey = canonicalScriptMatchKey(outNum);
      if (!targetKey) continue;
      outgoingByScript.get(srcKey)!.add(outNum);
      if (moduleByKey.has(targetKey)) {
        if (!incomingByScript.has(targetKey)) incomingByScript.set(targetKey, new Set());
        incomingByScript.get(targetKey)!.add(mod.scriptNumber);
      } else if (!externalKeys.has(targetKey) && !waypointKeys.has(targetKey)) {
        missingByScript.get(srcKey)!.add(outNum);
      }
    }
  }
  if (auditReport) {
    for (const brk of auditReport.brokenLinks) {
      const k = canonicalScriptMatchKey(brk.sourceScriptKey);
      if (!missingByScript.has(k)) missingByScript.set(k, new Set());
      missingByScript.get(k)!.add(brk.targetRaw);
    }
  }

  const rootSetByKey = new Map<string, FolderRootSetEntry>();
  if (folderClassification) {
    for (const rs of folderClassification.activeRootSet) {
      rootSetByKey.set(rs.canonicalKey, rs);
    }
  }

  const scheduleSummaryByScript = new Map<string, Set<string>>();
  for (const sRow of scheduleRows) {
    const k = canonicalScriptMatchKey(sRow.scriptNumber);
    if (!scheduleSummaryByScript.has(k)) scheduleSummaryByScript.set(k, new Set());
    if (sRow.openingHours) {
      scheduleSummaryByScript.get(k)!.add(
        sRow.scheduleSource ? `${sRow.openingHours} (${sRow.scheduleSource})` : sRow.openingHours
      );
    }
  }

  const assetCountsByScript = new Map<
    string,
    {
      prompts: Set<string>;
      skillsets: Set<string>;
      vars: Set<string>;
      apis: Set<string>;
      dtmfTimers: Set<string>;
      dnisNumbers: Set<string>;
      cdns: Set<string>;
    }
  >();
  for (const it of finalItems) {
    for (const sn of it.scriptNumbers) {
      const k = canonicalScriptMatchKey(sn);
      if (!assetCountsByScript.has(k)) {
        assetCountsByScript.set(k, {
          prompts: new Set(),
          skillsets: new Set(),
          vars: new Set(),
          apis: new Set(),
          dtmfTimers: new Set(),
          dnisNumbers: new Set(),
          cdns: new Set(),
        });
      }
      const bucket = assetCountsByScript.get(k)!;
      if (it.category === 'prompts_wavs') bucket.prompts.add(it.id);
      else if (it.category === 'skillsets_queues') bucket.skillsets.add(it.id);
      else if (it.category === 'variables') bucket.vars.add(it.id);
      else if (it.category === 'external_db_hist_api') bucket.apis.add(it.id);
      else if (it.category === 'dtmf_timers_logic') bucket.dtmfTimers.add(it.id);
      else if (it.subType === 'dnis') bucket.dnisNumbers.add(it.name);
      else if (it.subType === 'cdn') bucket.cdns.add(it.name);
    }
  }

  const scriptCatalog: InventoryScriptCatalogEntry[] = modules
    .map((mod) => {
      const key = canonicalScriptMatchKey(mod.scriptNumber);
      const srcLines = splitModuleSourceLines(mod.rawText);
      const uniqueSections = Array.from(
        new Set(
          srcLines
            .map((l) => l.sectionName)
            .filter((s) => Boolean(s) && s !== 'Init / Hauptebene')
        )
      );
      const rootEntry = rootSetByKey.get(key);
      const isMaster = Boolean(
        mod.isMaster ||
          (safeWorkspace.masterScriptNumber &&
            canonicalScriptMatchKey(safeWorkspace.masterScriptNumber) === key)
      );
      const gs = genesysByKey.get(key);
      const counts = assetCountsByScript.get(key);
      const incoming = Array.from(incomingByScript.get(key) || []).sort((a, b) =>
        a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' })
      );
      const outgoing = Array.from(outgoingByScript.get(key) || []).sort((a, b) =>
        a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' })
      );
      const missing = Array.from(missingByScript.get(key) || []).sort((a, b) =>
        a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' })
      );
      const schedList = Array.from(scheduleSummaryByScript.get(key) || []);
      const combinedDnis = Array.from(
        new Set([...(mod.entryDnisNumbers || []), ...(counts ? Array.from(counts.dnisNumbers) : [])])
      );
      const effectiveCdn =
        mod.cdnAlias || (counts && counts.cdns.size > 0 ? Array.from(counts.cdns)[0] : undefined);

      return {
        scriptNumber: mod.scriptNumber,
        scriptName: mod.scriptName || mod.scriptNumber,
        fileName: mod.sourceFilename || `${mod.scriptNumber}.s`,
        cdnAlias: effectiveCdn,
        entryDnisNumbers: combinedDnis,
        entryOrganizationName: mod.entryOrganizationName,
        isMaster,
        isInActiveRootSet: Boolean(rootEntry?.isActiveTraversalRoot || isMaster),
        rootSource: rootEntry?.source || (isMaster ? 'master_candidate' : 'loaded_module'),
        ruleCount: mod.rules?.length || 0,
        lineCount: srcLines.length,
        sections: uniqueSections,
        incomingCallers: incoming,
        outgoingTargets: outgoing,
        missingTargets: missing,
        promptCount: counts?.prompts.size || 0,
        skillsetCount: counts?.skillsets.size || 0,
        variableCount: counts?.vars.size || 0,
        apiCount: counts?.apis.size || 0,
        dtmfTimerCount: counts?.dtmfTimers.size || 0,
        scheduleSummary: schedList.length > 0 ? schedList.join(' | ') : '—',
        genesysReadiness: gs?.readiness,
        genesysArchyFilename: gs?.archyFilename,
        genesysYamlValid: gs?.yamlValid,
        genesysWarningCount: gs?.warningCount,
        genesysIrFindingCount: gs?.irFindingCount,
        isCommonModuleTarget: gs?.isCommonModuleTarget,
      };
    })
    .sort((a, b) => {
      if (a.isMaster !== b.isMaster) return a.isMaster ? -1 : 1;
      return a.scriptNumber.localeCompare(b.scriptNumber, 'de', {
        numeric: true,
        sensitivity: 'base',
      });
    });

  const scheduleOverviewRows: InventoryScheduleOverviewRow[] = scheduleRows.map((s) => ({
    scriptNumber: s.scriptNumber,
    scriptName: s.scriptName,
    stepName: s.stepName || '—',
    openingHours: s.openingHours || '—',
    scheduleSource: s.scheduleSource || '—',
    hasHoliday: Boolean(s.hasHoliday),
    holidayAndSpecial: s.holidayAndSpecial || '—',
    closedOrOverflowAction: s.closedOrOverflowAction || '—',
  }));

  return rebuildBundleMetrics(finalItems, {
    diagramTitle: options?.diagramTitle,
    scriptCount: modules.length,
    scriptCatalog,
    folderClassification,
    genesysMigration,
    holidayDbRecords,
    scheduleOverviewRows,
  });
}

function rebuildBundleMetrics(
  items: InventoryItem[],
  meta: {
    diagramTitle?: string;
    scriptCount: number;
    scriptCatalog?: InventoryScriptCatalogEntry[];
    folderClassification?: InventoryFolderClassificationSummary | null;
    genesysMigration?: InventoryGenesysMigrationSummary | null;
    holidayDbRecords?: InventoryHolidayDbRecord[];
    scheduleOverviewRows?: InventoryScheduleOverviewRow[];
  }
): WorkspaceInventoryBundle {
  const byCategory: Record<InventoryCategory, number> = {
    prompts_wavs: 0,
    skillsets_queues: 0,
    numbers_dnis_cdn: 0,
    variables: 0,
    external_db_hist_api: 0,
    subflows_modules: 0,
    schedules_holidays: 0,
    dtmf_timers_logic: 0,
    anomalies_references: 0,
  };
  const occByCategory: Record<InventoryCategory, number> = { ...byCategory };
  const issuesByCategory: Record<InventoryCategory, number> = { ...byCategory };

  const allOccurrences: InventoryOccurrence[] = [];
  let issuesCount = 0;

  for (const item of items) {
    byCategory[item.category]++;
    occByCategory[item.category] += item.occurrenceCount;
    if (item.status !== 'active') {
      issuesByCategory[item.category]++;
      issuesCount++;
    }
    allOccurrences.push(...item.occurrences);
  }

  const categorySummaries: InventoryCategorySummary[] = INVENTORY_CATEGORY_ORDER.map((cat) => ({
    category: cat,
    label: INVENTORY_CATEGORY_LABELS[cat],
    itemCount: byCategory[cat],
    occurrenceCount: occByCategory[cat],
    issueCount: issuesByCategory[cat],
  }));

  const scriptCatalog = meta.scriptCatalog || [];
  const folderClassification = meta.folderClassification || null;
  const genesysMigration = meta.genesysMigration || null;
  const holidayDbRecords = meta.holidayDbRecords || [];
  const scheduleOverviewRows = meta.scheduleOverviewRows || [];

  return {
    schemaVersion: INVENTORY_SCHEMA_VERSION,
    generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
    diagramTitle: meta.diagramTitle,
    scriptCount: meta.scriptCount,
    stats: {
      totalItems: items.length,
      totalOccurrences: allOccurrences.length,
      issuesCount,
      scriptCatalogCount: scriptCatalog.length,
      folderTotalFiles: folderClassification?.counts.totalFiles || 0,
      folderLoadedCount: folderClassification?.counts.loadedCount || 0,
      folderIndexedOnlyCount: folderClassification?.counts.indexedOnlyCount || 0,
      migrationFindingsCount: genesysMigration?.findings.length || 0,
      migrationBlockerCount: genesysMigration?.summary.blockerCount || 0,
      holidayDbCount: holidayDbRecords.length,
      dtmfTimerLogicCount: byCategory.dtmf_timers_logic,
      byCategory,
    },
    categorySummaries,
    items,
    occurrences: allOccurrences,
    scriptCatalog,
    folderClassification,
    genesysMigration,
    holidayDbRecords,
    scheduleOverviewRows,
  };
}

/**
 * Creates a filtered WorkspaceInventoryBundle from a subset of InventoryItems
 * (preserving or optionally filtering Script Catalog, Folder Classification, Genesys & Holiday-DB)
 * so users can export either the full workspace inventory or only currently filtered items.
 */
export function filterWorkspaceInventoryBundle(
  bundle: WorkspaceInventoryBundle,
  filteredItems: InventoryItem[],
  options?: {
    scriptCatalog?: InventoryScriptCatalogEntry[];
    folderClassification?: InventoryFolderClassificationSummary | null;
    genesysMigration?: InventoryGenesysMigrationSummary | null;
    holidayDbRecords?: InventoryHolidayDbRecord[];
    scheduleOverviewRows?: InventoryScheduleOverviewRow[];
  }
): WorkspaceInventoryBundle {
  return rebuildBundleMetrics(filteredItems, {
    diagramTitle: bundle.diagramTitle,
    scriptCount: bundle.scriptCount,
    scriptCatalog: options?.scriptCatalog ?? bundle.scriptCatalog,
    folderClassification:
      options?.folderClassification !== undefined
        ? options.folderClassification
        : bundle.folderClassification,
    genesysMigration:
      options?.genesysMigration !== undefined
        ? options.genesysMigration
        : bundle.genesysMigration,
    holidayDbRecords: options?.holidayDbRecords ?? bundle.holidayDbRecords,
    scheduleOverviewRows: options?.scheduleOverviewRows ?? bundle.scheduleOverviewRows,
  });
}

// ============================================================================
// EXPORTERS: CSV (6 Modi), FULL JSON & 14-SHEET OOXML EXCEL (.xlsx)
// ============================================================================

export type InventoryCsvExportMode =
  | 'summary'
  | 'occurrences'
  | 'scripts'
  | 'folder'
  | 'genesys'
  | 'findings';

export function exportInventoryCsv(
  bundle: WorkspaceInventoryBundle,
  options?: { mode?: InventoryCsvExportMode }
): string {
  const mode = options?.mode || 'occurrences';

  if (mode === 'summary') {
    const header = [
      'Kategorie',
      'Typ',
      'Element / Name',
      'Status',
      'Fundstellen',
      'Skripte',
      'Skript-Liste',
      'Quelldateien',
      'Sections',
      'Zeilen',
      'Schreiben',
      'Lesen',
      'Priorität',
      'Timer (Sek.)',
      'Endpunkt / Pfad',
      'API-Version',
      'Zeitplan',
      'Initial- / Zuweisungswerte',
      'DTMF-Optionen',
      'Bedingungen',
      'Common Module (>=3)',
      'Genesys-Zielhinweis',
      'Details / Kontext',
    ];
    const lines = [
      header.map(escapeCsvCell).join(';'),
      ...bundle.items.map((it) =>
        [
          it.categoryLabel,
          it.subTypeLabel,
          it.name,
          it.statusLabel,
          it.occurrenceCount,
          it.scriptCount,
          it.scriptsSummary,
          (it.sourceFiles || []).join(', '),
          (it.sections || []).join(', '),
          (it.lineNumbers || []).join(', '),
          it.writeCount ?? '',
          it.readCount ?? '',
          it.priority ?? '',
          it.timerSeconds ?? '',
          it.endpointPath ?? '',
          it.apiVersion ?? '',
          it.scheduleSummary ?? '',
          (it.assignedValues || []).join(' | '),
          (it.dtmfOptions || []).join(' | '),
          (it.conditions || []).join(' | '),
          it.isCommonModuleCandidate ? 'Ja' : '',
          it.genesysTargetHint ?? '',
          it.details,
        ]
          .map(escapeCsvCell)
          .join(';')
      ),
    ];
    return `\uFEFF${lines.join('\r\n')}`;
  }

  if (mode === 'scripts') {
    const header = [
      'Skript-Nr.',
      'Skript-Name',
      'Quelldatei',
      'CDN-Alias',
      'Einstiegs-DNIS',
      'Organisation',
      'Master / Root-Set',
      'Root-Quelle',
      'Regeln',
      'Zeilen',
      'Sections',
      'Eingehende Aufrufer',
      'Ausgehende Ziele',
      'Fehlende Ziele',
      'Prompts',
      'Skillsets',
      'Variablen',
      'DB/APIs',
      'DTMF/Timer',
      'Öffnungszeiten',
      'Genesys-Migrationsaufwand',
      'Archy-YAML',
      'YAML-Status',
      'Warnungen / IR-Befunde',
    ];
    const lines = [
      header.map(escapeCsvCell).join(';'),
      ...(bundle.scriptCatalog || []).map((s) =>
        [
          s.scriptNumber,
          s.scriptName,
          s.fileName,
          s.cdnAlias || '',
          (s.entryDnisNumbers || []).join(', '),
          s.entryOrganizationName || '',
          s.isMaster ? 'Master (Root-Set)' : s.isInActiveRootSet ? 'Aktives Root-Set' : 'Verbunden',
          s.rootSource || '',
          s.ruleCount,
          s.lineCount,
          (s.sections || []).join(', '),
          (s.incomingCallers || []).join(', '),
          (s.outgoingTargets || []).join(', '),
          (s.missingTargets || []).join(', '),
          s.promptCount,
          s.skillsetCount,
          s.variableCount,
          s.apiCount,
          s.dtmfTimerCount,
          s.scheduleSummary,
          s.genesysReadiness ? formatGenesysEffortLevel(s.genesysReadiness) : '',
          s.genesysArchyFilename || '',
          s.genesysYamlValid === undefined ? '' : s.genesysYamlValid ? 'Valide' : 'Fehlerhaft',
          `${s.genesysWarningCount || 0} / ${s.genesysIrFindingCount || 0}`,
        ]
          .map(escapeCsvCell)
          .join(';')
      ),
    ];
    return `\uFEFF${lines.join('\r\n')}`;
  }

  if (mode === 'folder') {
    const header = [
      'Dateiname',
      'Basisname',
      'Relativer Pfad',
      'Klassifikation',
      'Status-Code',
      'Konfidenz',
      'Konfidenz-Begründung',
      'Geladen',
      'Analysetiefe',
      'Aliase',
      'CDN-Aliase',
      'Einstiegshinweise',
      'Referenziert von',
      'Referenzarten',
      'Mehrdeutig',
      'Begründung / Nicht-Lade-Grund',
    ];
    const entries = bundle.folderClassification?.entries || [];
    const lines = [
      header.map(escapeCsvCell).join(';'),
      ...entries.map((e) =>
        [
          e.filename,
          e.baseName,
          e.relativePath,
          e.statusLabel,
          e.status,
          e.confidenceLabel,
          e.confidenceReason || '',
          e.isLoaded ? 'Ja' : 'Nein',
          e.analysisDepth === 'parsed' ? 'Vollständig geparst' : 'Metadaten-Index',
          (e.aliases || []).join(', '),
          (e.cdnAliases || []).join(', '),
          (e.entryPointHints || []).join(', '),
          (e.referencedBy || []).join(', '),
          (e.referenceKinds || []).map((k) => formatFolderReferenceKindLabel(k)).join(', '),
          e.isAmbiguous ? `Ja (${formatFolderAmbiguityDetail(e) || ''})` : 'Nein',
          e.notLoadedReason || e.classificationSource || '',
        ]
          .map(escapeCsvCell)
          .join(';')
      ),
    ];
    return `\uFEFF${lines.join('\r\n')}`;
  }

  if (mode === 'genesys') {
    const header = [
      'Bereich',
      'Skript-Nr.',
      'Skript-Name',
      'Quelldatei',
      'Migrationsaufwand / Zieltyp',
      'Archy-YAML / Zielname',
      'YAML-Status / Variable',
      'Befunde / Boolean-Var',
      'Aktionen / Section',
      'Zeile',
      'Gründe / Ausdruck / Ersetzter Subflow',
    ];
    const rows: Array<Array<string | number>> = [];
    for (const gs of bundle.genesysMigration?.scripts || []) {
      const yamlCol = gs.inQueueArchyFilename
        ? `${gs.archyFilename} (+ ${gs.inQueueArchyFilename})`
        : gs.archyFilename;
      const yamlStatusCol =
        (gs.yamlValid ? 'Valide' : `${gs.yamlErrorCount} YAML-Fehler`) +
        (gs.inQueueArchyFilename
          ? ` (In-Queue: ${gs.inQueueYamlValid === false ? `${gs.inQueueYamlErrorCount || 0} Fehler` : 'Valide'})`
          : '');
      rows.push([
        'Genesys Skript-Migrationsaufwand',
        gs.scriptNumber,
        gs.scriptName,
        gs.fileName,
        formatGenesysEffortLevel(gs.readiness),
        yamlCol,
        yamlStatusCol,
        `${gs.warningCount} Warnungen · ${gs.irFindingCount} IR-Befunde`,
        `${gs.actionCount} Aktionen · ${gs.skillsetCount} Skillsets`,
        '',
        (gs.readinessReasons || []).join(' | '),
      ]);
    }
    for (const hl of bundle.holidayDbRecords || []) {
      rows.push([
        'Holiday-DB',
        hl.scriptNumber,
        hl.scriptName,
        hl.fileName,
        `${hl.lookupTargetLabel} (${hl.statusLabel})`,
        hl.targetName,
        hl.variableName,
        hl.booleanVarName,
        hl.section,
        hl.lineNumber,
        [hl.originalExpression, hl.replacedSubflow ? `Ersetzt: ${hl.replacedSubflow}` : null]
          .filter(Boolean)
          .join(' | '),
      ]);
    }
    const lines = [
      header.map(escapeCsvCell).join(';'),
      ...rows.map((r) => r.map(escapeCsvCell).join(';')),
    ];
    return `\uFEFF${lines.join('\r\n')}`;
  }

  if (mode === 'findings') {
    const header = [
      'Quelle',
      'Schweregrad / Status',
      'Code / Typ',
      'Element / Kategorie',
      'Skript-Nr.',
      'Skript-Name',
      'Quelldatei',
      'Zeile',
      'Beschreibung / Befund',
      'Empfehlung / Kontext',
    ];
    const rows: Array<Array<string | number>> = [];
    for (const f of bundle.genesysMigration?.findings || []) {
      rows.push([
        f.sourceLabel,
        f.severityLabel,
        f.code,
        f.category,
        f.scriptNumber,
        f.scriptName,
        f.fileName,
        f.lineNumber ?? '',
        f.message,
        f.suggestion || '',
      ]);
    }
    for (const a of bundle.items.filter((i) => i.category === 'anomalies_references')) {
      rows.push([
        'Avaya-Inventar',
        a.statusLabel,
        a.subTypeLabel,
        a.name,
        a.scriptsSummary,
        (a.scriptLabelsList || []).join(', '),
        (a.sourceFiles || []).join(', '),
        (a.lineNumbers || []).join(', '),
        a.details,
        a.genesysTargetHint || '',
      ]);
    }
    const lines = [
      header.map(escapeCsvCell).join(';'),
      ...rows.map((r) => r.map(escapeCsvCell).join(';')),
    ];
    return `\uFEFF${lines.join('\r\n')}`;
  }

  const header = [
    'Kategorie',
    'Typ',
    'Element / Name',
    'Status',
    'Skript-Nr.',
    'Skript-Name',
    'Quelldatei',
    'Section / Bereich',
    'Zeile',
    'Befehl',
    'Bedingungskontext',
    'Extrahierter Wert',
    'Genesys-Hinweis',
    'Quelltext-Auszug (bereinigt)',
  ];
  const lines = [
    header.map(escapeCsvCell).join(';'),
    ...bundle.occurrences.map((occ) =>
      [
        occ.categoryLabel,
        occ.subTypeLabel,
        occ.itemName,
        occ.statusLabel,
        occ.scriptNumber,
        occ.scriptName,
        occ.fileName,
        occ.sectionName,
        occ.lineNumber,
        occ.command,
        occ.conditionContext || '',
        occ.extractedValue || '',
        occ.genesysMappingHint || '',
        occ.contextSnippet,
      ]
        .map(escapeCsvCell)
        .join(';')
    ),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

export function exportInventoryJson(bundle: WorkspaceInventoryBundle): string {
  return JSON.stringify(
    {
      schemaVersion: bundle.schemaVersion,
      generatedAt: bundle.generatedAt,
      diagramTitle: bundle.diagramTitle || null,
      scriptCount: bundle.scriptCount,
      stats: bundle.stats,
      categorySummaries: bundle.categorySummaries,
      items: bundle.items.map((item) => ({
        id: item.id,
        category: item.category,
        categoryLabel: item.categoryLabel,
        subType: item.subType,
        subTypeLabel: item.subTypeLabel,
        name: item.name,
        normalizedKey: item.normalizedKey,
        status: item.status,
        statusLabel: item.statusLabel,
        details: item.details,
        occurrenceCount: item.occurrenceCount,
        scriptCount: item.scriptCount,
        scriptNumbers: item.scriptNumbers,
        scriptsSummary: item.scriptsSummary,
        scriptLabelsList: item.scriptLabelsList || [],
        sourceFiles: item.sourceFiles || [],
        sections: item.sections || [],
        lineNumbers: item.lineNumbers || [],
        readCount: item.readCount,
        writeCount: item.writeCount,
        priority: item.priority,
        endpointPath: item.endpointPath,
        apiVersion: item.apiVersion,
        scheduleSummary: item.scheduleSummary,
        assignedValues: item.assignedValues || [],
        conditions: item.conditions || [],
        dtmfOptions: item.dtmfOptions || [],
        timerSeconds: item.timerSeconds,
        isCommonModuleCandidate: item.isCommonModuleCandidate,
        genesysTargetHint: item.genesysTargetHint,
        occurrences: item.occurrences.map((occ) => ({
          id: occ.id,
          scriptNumber: occ.scriptNumber,
          scriptName: occ.scriptName,
          fileName: occ.fileName,
          sectionName: occ.sectionName,
          lineNumber: occ.lineNumber,
          command: occ.command,
          conditionContext: occ.conditionContext,
          extractedValue: occ.extractedValue,
          genesysMappingHint: occ.genesysMappingHint,
          contextSnippet: occ.contextSnippet,
        })),
      })),
      occurrences: bundle.occurrences,
      scriptCatalog: bundle.scriptCatalog || [],
      folderClassification: bundle.folderClassification || null,
      genesysMigration: bundle.genesysMigration || null,
      holidayDbRecords: bundle.holidayDbRecords || [],
      scheduleOverviewRows: bundle.scheduleOverviewRows || [],
    },
    null,
    2
  );
}

function statusToExcelStyle(status: InventoryStatus): number {
  switch (status) {
    case 'missing':
      return S.CAT_HOLIDAY;
    case 'deprecated':
    case 'unused':
      return S.CAT_SONDZEIT;
    case 'deactivated':
      return S.DAY_CLOSED;
    default:
      return S.CAT_247;
  }
}

function readinessToExcelStyle(readiness?: string): number {
  if (readiness === 'HIGH' || readiness === 'Hoch') return S.CAT_HOLIDAY;
  if (readiness === 'MEDIUM' || readiness === 'Mittel') return S.CAT_SONDZEIT;
  if (readiness === 'LOW' || readiness === 'Gering') return S.CAT_247;
  return S.BODY_EVEN;
}

function severityToExcelStyle(severity: string): number {
  if (severity === 'blocker' || severity === 'error' || severity === 'missing') return S.CAT_HOLIDAY;
  if (severity === 'warning' || severity === 'deprecated' || severity === 'unused') return S.CAT_SONDZEIT;
  if (severity === 'deactivated') return S.DAY_CLOSED;
  return S.CAT_247;
}

function estimateRowHeight(texts: string[], minH = 22, maxH = 120): number {
  const maxLen = texts.reduce((m, t) => Math.max(m, String(t || '').length), 0);
  return Math.min(maxH, Math.max(minH, Math.ceil(maxLen / 46) * 15 + 7));
}

function buildDomainInventorySheet(params: {
  sheetName: string;
  tabColorHex: string;
  title: string;
  subtitle: string;
  items: InventoryItem[];
  emptyMessage: string;
  extraColumns?: Array<{
    header: string;
    width: number;
    type?: 'str' | 'num';
    getValue: (item: InventoryItem) => string | number;
  }>;
}): XlsxSheetSpec {
  const extra = params.extraColumns || [];
  const colWidths = [
    22,
    34,
    16,
    ...extra.map((e) => e.width),
    12,
    11,
    38,
    28,
    26,
    48,
  ];
  const banner = makeXlsxBannerRows(colWidths.length, params.title, params.subtitle);
  const rows: XlsxRowSpec[] = [...banner.rows];
  rows.push({
    height: 24,
    cells: [
      'Typ',
      'Element / Name',
      'Status',
      ...extra.map((e) => e.header),
      'Fundstellen',
      'Skripte',
      'Verwendet in Skripten (alle)',
      'Quelldateien (alle)',
      'Genesys-Zielhinweis',
      'Details & Hinweise',
    ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
  });

  if (params.items.length === 0) {
    rows.push({
      height: 24,
      cells: Array.from({ length: colWidths.length }, (_, i) => ({
        value: i === 0 ? params.emptyMessage : '',
        style: S.BODY_EVEN,
      })),
    });
  } else {
    params.items.forEach((item, idx) => {
      const isOdd = idx % 2 === 1;
      const bodyStyle = isOdd ? S.BODY_ODD : S.BODY_EVEN;
      const numStyle = isOdd ? S.NUM_ODD : S.NUM_EVEN;
      const filesText = (item.sourceFiles || []).join(', ') || '—';
      const extraCells = extra.map((col) => {
        const val = col.getValue(item);
        if (col.type === 'num' && typeof val === 'number') {
          return { value: val, style: numStyle, type: 'num' as const };
        }
        return { value: safeExcelCellValue(val), style: bodyStyle };
      });

      rows.push({
        height: estimateRowHeight([item.name, item.scriptsSummary, filesText, item.details]),
        cells: [
          { value: safeExcelCellValue(item.subTypeLabel), style: bodyStyle },
          { value: safeExcelCellValue(item.name), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
          { value: safeExcelCellValue(item.statusLabel), style: statusToExcelStyle(item.status) },
          ...extraCells,
          { value: item.occurrenceCount, style: numStyle, type: 'num' },
          { value: item.scriptCount, style: numStyle, type: 'num' },
          { value: safeExcelCellValue(item.scriptsSummary), style: bodyStyle },
          { value: safeExcelCellValue(filesText), style: bodyStyle },
          { value: safeExcelCellValue(item.genesysTargetHint || '—'), style: bodyStyle },
          { value: safeExcelCellValue(item.details), style: bodyStyle },
        ],
      });
    });
  }

  const lastRowNum = Math.max(4, rows.length);
  return {
    name: params.sheetName,
    tabColorHex: params.tabColorHex,
    colWidths,
    rows,
    merges: banner.merges,
    freezeRows: 4,
    autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${lastRowNum}`,
  };
}

export function buildInventoryXlsxFileMap(
  bundle: WorkspaceInventoryBundle
): Record<string, string> {
  const titleSuffix = bundle.diagramTitle ? ` — ${bundle.diagramTitle}` : '';
  const kpiLine =
    `Export: ${bundle.generatedAt}  |  Version: ${bundle.schemaVersion}  |  Skripte: ${bundle.scriptCount}` +
    `  |  Elemente: ${bundle.stats.totalItems}  |  Fundstellen: ${bundle.stats.totalOccurrences}` +
    `  |  Auffälligkeiten: ${bundle.stats.issuesCount}` +
    (bundle.stats.migrationFindingsCount ? `  |  Migrationsbefunde: ${bundle.stats.migrationFindingsCount}` : '') +
    (bundle.stats.holidayDbCount ? `  |  Holiday-DB: ${bundle.stats.holidayDbCount}` : '');

  const sheets: XlsxSheetSpec[] = [];

  // 1. Übersicht (Asset-Kategorien + Workspace/Ordner/Genesys KPI-Block)
  {
    const colWidths = [34, 18, 18, 18, 52];
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Callflow Asset-Inventar Übersicht${titleSuffix}`,
      kpiLine
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Inventar-Kategorie / Kennzahl',
        'Eindeutige Elemente',
        'Fundstellen / Wert',
        'Auffälligkeiten / Blocker',
        'Abgedeckte Inhalte & Hinweise',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });

    const descriptions: Record<InventoryCategory, string> = {
      prompts_wavs: 'Prompts, RAN-IDs, .wav/.vox/.mp3 Audiodateien & Wartemusik',
      skillsets_queues: 'Skillsets, Network Skillsets, Überlauf-Queues, Prioritäten & Agent-Ziele',
      numbers_dnis_cdn: 'Eingehende DNIS, Skript-CDNs, PSTN & Transfer-Rufnummern',
      variables: 'Globale, lokale & System-Variablen inkl. Lese-/Schreibzugriffen & aller Werte',
      external_db_hist_api: 'HDX Host-Calls, DB/SQL/ODBC/Hist-Abfragen, FlixCheck & Oracle APIs',
      subflows_modules: 'Interne EXECUTE/SUBSCRIPT-Aufrufe, Common Modules, dynamische & fehlende Ziele',
      schedules_holidays: 'Dienstzeiten, SondZeit-Profile & Feiertagsregeln',
      dtmf_timers_logic: 'DTMF/IVR-Menüs (COLLECT DIGITS), WAIT/Treatment-Timer, IF/WHERE-Bedingungen & Endpunkte',
      anomalies_references: 'Unbenutzte Variablen/Skripte, deaktivierte Ziele & fehlende Links',
    };

    bundle.categorySummaries.forEach((summary, idx) => {
      const isOdd = idx % 2 === 1;
      const bodyStyle = isOdd ? S.BODY_ODD : S.BODY_EVEN;
      rows.push({
        height: 22,
        cells: [
          { value: summary.label, style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
          { value: summary.itemCount, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
          { value: summary.occurrenceCount, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
          {
            value: summary.issueCount,
            style: summary.issueCount > 0 ? S.CAT_SONDZEIT : isOdd ? S.NUM_ODD : S.NUM_EVEN,
            type: 'num',
          },
          { value: descriptions[summary.category], style: bodyStyle },
        ],
      });
    });

    // Additional Workspace / Folder / Genesys KPI summary rows
    const extraKpis: Array<[string, number, number, number, string]> = [
      [
        'Skript-Katalog (geladene Module)',
        bundle.scriptCatalog.length,
        bundle.scriptCatalog.reduce((acc, s) => acc + s.ruleCount, 0),
        bundle.scriptCatalog.filter((s) => s.missingTargets.length > 0).length,
        'Vollständiger Katalog aller geladenen Skripte inkl. Ein-/Ausgängen, Root-Set & Genesys-Migrationsaufwand',
      ],
      [
        'Ordner-Klassifikation (Gesamt-Scan)',
        bundle.stats.folderTotalFiles,
        bundle.stats.folderLoadedCount,
        bundle.stats.folderIndexedOnlyCount,
        bundle.folderClassification
          ? `Ordner: ${bundle.folderClassification.folderName || 'Scan'} · Root-Set: ${bundle.folderClassification.activeRootSet.length}${
              bundle.stats.folderIndexedOnlyCount > 0
                ? ` · ${formatConnectedImportNotLoadedSummary(bundle.stats.folderIndexedOnlyCount)}`
                : ' · Alle Ordnerdateien vom aktiven Root-Set geladen'
            }`
          : 'Kein Ordner-Scan aktiv (wird beim Ordner-Import automatisch erfasst)',
      ],
      [
        'Genesys-Migration & Befunde',
        bundle.genesysMigration?.summary.totalScripts || 0,
        bundle.stats.migrationFindingsCount,
        bundle.stats.migrationBlockerCount,
        bundle.genesysMigration
          ? `Modus: ${bundle.genesysMigration.modeLabel} · Gesamt-Migrationsaufwand: ${formatGenesysEffortLevel(bundle.genesysMigration.overallReadiness)} · Valide YAMLs: ${bundle.genesysMigration.summary.yamlValidScriptCount}/${bundle.genesysMigration.summary.totalScripts}`
          : 'Keine Genesys-Migrationsanalyse im Paket enthalten',
      ],
      [
        'Holiday-DB & Feiertags-Zuordnungen',
        bundle.holidayDbRecords.length,
        bundle.genesysMigration?.summary.holidayResolvedCount || 0,
        bundle.genesysMigration?.summary.holidayReviewCount || 0,
        'Aufgelöste Data Action / Data Table Holiday-Lookups sowie offene Feiertags-Reviews',
      ],
    ];

    extraKpis.forEach(([label, c1, c2, c3, desc], i) => {
      const idx = bundle.categorySummaries.length + i;
      const isOdd = idx % 2 === 1;
      const bodyStyle = isOdd ? S.BODY_ODD : S.BODY_EVEN;
      rows.push({
        height: 23,
        cells: [
          { value: label, style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
          { value: c1, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
          { value: c2, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
          {
            value: c3,
            style: c3 > 0 ? S.CAT_SONDZEIT : isOdd ? S.NUM_ODD : S.NUM_EVEN,
            type: 'num',
          },
          { value: safeExcelCellValue(desc), style: bodyStyle },
        ],
      });
    });

    sheets.push({
      name: 'Übersicht',
      tabColorHex: '0F172A',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  // 2. Skript-Katalog
  {
    const colWidths = [18, 26, 26, 14, 22, 20, 18, 16, 10, 10, 26, 30, 30, 24, 10, 10, 10, 10, 10, 30, 14, 26, 14, 14];
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Skript-Katalog (Alle geladenen Skripte & Aufrufbeziehungen)${titleSuffix}`,
      `${bundle.scriptCatalog.length} geladene Skripte im Workspace`
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Skript-Nr.',
        'Skript-Name',
        'Quelldatei',
        'CDN-Alias',
        'Einstiegs-DNIS',
        'Organisation',
        'Root-Set Status',
        'Root-Quelle',
        'Regeln',
        'Zeilen',
        'Sections (alle)',
        'Eingehende Aufrufer (alle)',
        'Ausgehende Ziele (alle)',
        'Fehlende Ziele (alle)',
        'Prompts',
        'Skillsets',
        'Variablen',
        'DB/APIs',
        'DTMF/Timer',
        'Öffnungszeiten',
        'Genesys-Migrationsaufwand',
        'Archy YAML Datei',
        'YAML Status',
        'Befunde (W/IR)',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });
    if (bundle.scriptCatalog.length === 0) {
      rows.push({
        height: 24,
        cells: Array.from({ length: colWidths.length }, (_, i) => ({
          value: i === 0 ? 'Keine geladenen Skripte vorhanden.' : '',
          style: S.BODY_EVEN,
        })),
      });
    } else {
      bundle.scriptCatalog.forEach((sc, idx) => {
        const isOdd = idx % 2 === 1;
        const bs = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        const ns = isOdd ? S.NUM_ODD : S.NUM_EVEN;
        const incText = sc.incomingCallers.join(', ') || '—';
        const outText = sc.outgoingTargets.join(', ') || '—';
        const missText = sc.missingTargets.join(', ') || '—';
        const secText = sc.sections.join(', ') || '—';
        rows.push({
          height: estimateRowHeight([incText, outText, secText, sc.scheduleSummary]),
          cells: [
            { value: safeExcelCellValue(sc.scriptNumber), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(sc.scriptName), style: bs },
            { value: safeExcelCellValue(sc.fileName), style: bs },
            { value: safeExcelCellValue(sc.cdnAlias || '—'), style: bs },
            { value: safeExcelCellValue(sc.entryDnisNumbers.join(', ') || '—'), style: bs },
            { value: safeExcelCellValue(sc.entryOrganizationName || '—'), style: bs },
            {
              value: sc.isMaster ? 'Master (Root-Set)' : sc.isInActiveRootSet ? 'Aktives Root-Set' : 'Verbunden',
              style: sc.isInActiveRootSet ? S.CAT_247 : bs,
            },
            { value: safeExcelCellValue(sc.rootSource || '—'), style: bs },
            { value: sc.ruleCount, style: ns, type: 'num' },
            { value: sc.lineCount, style: ns, type: 'num' },
            { value: safeExcelCellValue(secText), style: bs },
            { value: safeExcelCellValue(incText), style: bs },
            { value: safeExcelCellValue(outText), style: bs },
            { value: safeExcelCellValue(missText), style: sc.missingTargets.length > 0 ? S.CAT_HOLIDAY : bs },
            { value: sc.promptCount, style: ns, type: 'num' },
            { value: sc.skillsetCount, style: ns, type: 'num' },
            { value: sc.variableCount, style: ns, type: 'num' },
            { value: sc.apiCount, style: ns, type: 'num' },
            { value: sc.dtmfTimerCount, style: ns, type: 'num' },
            { value: safeExcelCellValue(sc.scheduleSummary), style: bs },
            {
              value: safeExcelCellValue(
                sc.genesysReadiness ? formatGenesysEffortLevel(sc.genesysReadiness) : '—'
              ),
              style: readinessToExcelStyle(sc.genesysReadiness),
            },
            { value: safeExcelCellValue(sc.genesysArchyFilename || '—'), style: bs },
            {
              value: sc.genesysYamlValid === undefined ? '—' : sc.genesysYamlValid ? 'Valide' : 'Fehler',
              style: sc.genesysYamlValid === false ? S.CAT_HOLIDAY : sc.genesysYamlValid ? S.CAT_247 : bs,
            },
            {
              value: `${sc.genesysWarningCount || 0} / ${sc.genesysIrFindingCount || 0}`,
              style: bs,
            },
          ],
        });
      });
    }
    sheets.push({
      name: 'Skript-Katalog',
      tabColorHex: '1E40AF',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  // 3. Ordner-Klassifikation
  {
    const colWidths = [26, 22, 32, 34, 12, 38, 11, 18, 28, 18, 28, 30, 26, 28, 44];
    const fc = bundle.folderClassification;
    const entries = fc?.entries || [];
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Ordner-Klassifikation & Root-Set Analyse${titleSuffix}`,
      fc
        ? `${formatFolderImportModeLabel(fc.mode)}  |  Ordner: ${fc.folderName || 'Scan'}  |  Dateien: ${fc.counts.totalFiles}  |  Geladen: ${fc.counts.loadedCount}  |  Root-Set: ${fc.activeRootSet.length}${
            fc.counts.indexedOnlyCount > 0
              ? `  |  ${formatConnectedImportNotLoadedSummary(fc.counts.indexedOnlyCount)}`
              : ''
          }`
        : 'Kein Ordner-Scan im aktuellen Workspace vorhanden (wird beim Ordner-Import automatisch erfasst).'
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Dateiname',
        'Basisname',
        'Relativer Pfad',
        'Klassifikation',
        'Konfidenz',
        'Konfidenz-Begründung',
        'Geladen',
        'Analysetiefe',
        'Aliase (alle)',
        'CDN-Aliase',
        'Einstiegshinweise',
        'Referenziert von (alle)',
        'Referenzarten',
        'Mehrdeutig',
        'Begründung / Nicht-Lade-Grund',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });
    if (entries.length === 0) {
      rows.push({
        height: 24,
        cells: Array.from({ length: colWidths.length }, (_, i) => ({
          value: i === 0 ? 'Keine Ordner-Klassifikation vorhanden — importieren Sie einen Skript-Ordner für die vollständige Datei-Klassifikation.' : '',
          style: S.BODY_EVEN,
        })),
      });
    } else {
      entries.forEach((e, idx) => {
        const isOdd = idx % 2 === 1;
        const bs = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        const reason = e.notLoadedReason || e.classificationSource || '—';
        const refBy = (e.referencedBy || []).join(', ') || '—';
        const refKindsLabel =
          (e.referenceKinds || []).map((k) => formatFolderReferenceKindLabel(k)).join(', ') || '—';
        const ambiguityText = e.isAmbiguous
          ? `Ja (${formatFolderAmbiguityDetail(e) || ''})`
          : 'Nein';
        const statusStyle =
          e.status === 'loaded_from_active_root_set'
            ? S.CAT_247
            : e.status === 'unreferenced_or_orphan_candidate'
            ? S.DAY_CLOSED
            : S.CAT_SONDZEIT;
        rows.push({
          height: estimateRowHeight([e.filename, refBy, reason, e.confidenceReason || '']),
          cells: [
            { value: safeExcelCellValue(e.filename), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(e.baseName), style: bs },
            { value: safeExcelCellValue(e.relativePath), style: bs },
            { value: safeExcelCellValue(e.statusLabel), style: statusStyle },
            { value: safeExcelCellValue(e.confidenceLabel), style: bs },
            { value: safeExcelCellValue(e.confidenceReason || '—'), style: bs },
            { value: e.isLoaded ? 'Ja' : 'Nein', style: e.isLoaded ? S.CAT_247 : bs },
            { value: e.analysisDepth === 'parsed' ? 'Vollständig geparst' : 'Metadaten-Index', style: bs },
            { value: safeExcelCellValue((e.aliases || []).join(', ') || '—'), style: bs },
            { value: safeExcelCellValue((e.cdnAliases || []).join(', ') || '—'), style: bs },
            { value: safeExcelCellValue((e.entryPointHints || []).join(', ') || '—'), style: bs },
            { value: safeExcelCellValue(refBy), style: bs },
            { value: safeExcelCellValue(refKindsLabel), style: bs },
            {
              value: safeExcelCellValue(ambiguityText),
              style: e.isAmbiguous ? S.CAT_SONDZEIT : bs,
            },
            { value: safeExcelCellValue(reason), style: bs },
          ],
        });
      });
    }
    sheets.push({
      name: 'Ordner-Klassifikation',
      tabColorHex: '4338CA',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  const byCat = (cat: InventoryCategory) => bundle.items.filter((i) => i.category === cat);

  // 4. Prompts & WAVs
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'Prompts & WAVs',
      tabColorHex: '0284C7',
      title: `Prompts, RAN-IDs & Audio-Dateien (.wav)${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('prompts_wavs'),
      emptyMessage: 'Keine Prompts, RAN-IDs oder Audio-Dateien erkannt.',
      extraColumns: [
        {
          header: 'Genesys Prompt-Slug',
          width: 28,
          getValue: (i) => i.audioBindingRef || (i.promptSlug ? `Prompt.${i.promptSlug}` : '—'),
        },
        {
          header: 'Sections (alle)',
          width: 26,
          getValue: (i) => (i.sections || []).join(', ') || '—',
        },
      ],
    })
  );

  // 5. Skillsets & Agents
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'Skillsets & Agents',
      tabColorHex: '059669',
      title: `Skillsets, Warteschlangen, Überläufe & Agents${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('skillsets_queues'),
      emptyMessage: 'Keine Skillsets, Queues oder Agent-Ziele erkannt.',
      extraColumns: [
        {
          header: 'Priorität',
          width: 12,
          type: 'num',
          getValue: (i) => (i.priority !== undefined ? i.priority : '—'),
        },
      ],
    })
  );

  // 6. Rufnummern & CDNs
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'Rufnummern & CDNs',
      tabColorHex: '4F46E5',
      title: `Rufnummern, DNIS, CDNs & Transfer-Ziele${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('numbers_dnis_cdn'),
      emptyMessage: 'Keine Rufnummern, DNIS oder CDNs erkannt.',
    })
  );

  // 7. Variablen (alle Zuweisungswerte & Bedingungen ungekürzt)
  {
    const vars = byCat('variables');
    const colWidths = [22, 28, 16, 11, 11, 11, 36, 36, 36, 26, 44];
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Variablen & System-Kontext (Lese-/Schreibzugriffe & alle Werte)${titleSuffix}`,
      kpiLine
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Typ',
        'Variablenname',
        'Status',
        'Schreiben',
        'Lesen',
        'Skripte',
        'Verwendet in Skripten (alle)',
        'Alle Initial- / Zuweisungswerte',
        'Bedingungskontexte (alle)',
        'Genesys-Zielhinweis',
        'Details & Hinweise',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });
    if (vars.length === 0) {
      rows.push({
        height: 24,
        cells: Array.from({ length: colWidths.length }, (_, i) => ({
          value: i === 0 ? 'Keine Variablen oder System-Kontextwerte erkannt.' : '',
          style: S.BODY_EVEN,
        })),
      });
    } else {
      vars.forEach((v, idx) => {
        const isOdd = idx % 2 === 1;
        const bodyStyle = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        const valsText = (v.assignedValues || []).join(' | ') || '—';
        const condsText = (v.conditions || []).join(' | ') || '—';
        rows.push({
          height: estimateRowHeight([v.scriptsSummary, valsText, condsText, v.details]),
          cells: [
            { value: safeExcelCellValue(v.subTypeLabel), style: bodyStyle },
            { value: safeExcelCellValue(v.name), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(v.statusLabel), style: statusToExcelStyle(v.status) },
            { value: v.writeCount ?? 0, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
            { value: v.readCount ?? 0, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
            { value: v.scriptCount, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
            { value: safeExcelCellValue(v.scriptsSummary), style: bodyStyle },
            { value: safeExcelCellValue(valsText), style: bodyStyle },
            { value: safeExcelCellValue(condsText), style: bodyStyle },
            { value: safeExcelCellValue(v.genesysTargetHint || '—'), style: bodyStyle },
            { value: safeExcelCellValue(v.details), style: bodyStyle },
          ],
        });
      });
    }
    sheets.push({
      name: 'Variablen',
      tabColorHex: '7C3AED',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  // 8. Externe DB & APIs (inkl. Endpunkt & API-Version)
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'Externe DB & APIs',
      tabColorHex: 'D97706',
      title: `Externe DB-, History-, HDX- & API-Aufrufe${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('external_db_hist_api'),
      emptyMessage: 'Keine externen DB-, Hist-, HDX- oder API-Aufrufe erkannt.',
      extraColumns: [
        {
          header: 'Endpunkt / Pfad',
          width: 32,
          getValue: (i) => i.endpointPath || '—',
        },
        {
          header: 'API-Version',
          width: 15,
          getValue: (i) => i.apiVersion || '—',
        },
      ],
    })
  );

  // 9. Subflows & Module (eigenständiges Blatt!)
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'Subflows & Module',
      tabColorHex: '0D9488',
      title: `Subflows, Common Modules & dynamische Aufrufe${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('subflows_modules'),
      emptyMessage: 'Keine Subflows oder Module erkannt.',
      extraColumns: [
        {
          header: 'Common Module (>=3)',
          width: 18,
          getValue: (i) => (i.isCommonModuleCandidate ? 'Ja (>=3 Aufrufer)' : 'Nein'),
        },
      ],
    })
  );

  // 10. Zeitpläne & Feiertage (eigenständiges Blatt!)
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'Zeitpläne & Feiertage',
      tabColorHex: '0891B2',
      title: `Zeitpläne, SondZeit-Profile & Feiertagsregeln${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('schedules_holidays'),
      emptyMessage: 'Keine Zeitpläne, SondZeit-Profile oder Feiertagsregeln erkannt.',
      extraColumns: [
        {
          header: 'Zeitplan / Öffnungszeiten',
          width: 34,
          getValue: (i) => i.scheduleSummary || '—',
        },
      ],
    })
  );

  // 11. DTMF, Timer & Logik (neues dediziertes Blatt!)
  sheets.push(
    buildDomainInventorySheet({
      sheetName: 'DTMF, Timer & Logik',
      tabColorHex: '9333EA',
      title: `DTMF-Menüs, WAIT/Treatment-Timer, Bedingungen & Endpunkte${titleSuffix}`,
      subtitle: kpiLine,
      items: byCat('dtmf_timers_logic'),
      emptyMessage: 'Keine DTMF-Menüs, Timer, Bedingungen oder Endpunkte erkannt.',
      extraColumns: [
        {
          header: 'Timer (Sek.)',
          width: 13,
          type: 'num',
          getValue: (i) => (i.timerSeconds !== undefined ? i.timerSeconds : '—'),
        },
        {
          header: 'DTMF-Optionen / Tasten',
          width: 32,
          getValue: (i) => (i.dtmfOptions || []).join(' | ') || '—',
        },
      ],
    })
  );

  // 12. Genesys & Holiday-DB
  {
    const colWidths = [22, 16, 24, 24, 22, 28, 24, 26, 22, 10, 48];
    const gm = bundle.genesysMigration;
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Genesys-Migrationsstatus & Holiday-DB Zuordnungen${titleSuffix}`,
      gm
        ? `Modus: ${gm.modeLabel}  |  Gesamt-Migrationsaufwand: ${formatGenesysEffortLevel(gm.overallReadiness)}  |  Skripte: ${gm.summary.totalScripts} (Gering ${gm.summary.lowCount} / Mittel ${gm.summary.mediumCount} / Hoch ${gm.summary.highCount})  |  Holiday-DB: ${bundle.holidayDbRecords.length}`
        : `Holiday-DB Einträge: ${bundle.holidayDbRecords.length}`
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Bereich',
        'Skript-Nr.',
        'Skript-Name',
        'Quelldatei',
        'Migrationsaufwand / Zieltyp',
        'Archy-YAML / Zielname',
        'YAML-Status / Variable',
        'Befunde / Boolean-Var',
        'Aktionen / Section',
        'Zeile',
        'Gründe / Original-Ausdruck / Ersetzter Subflow',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });

    const totalRows = (gm?.scripts.length || 0) + bundle.holidayDbRecords.length;
    if (totalRows === 0) {
      rows.push({
        height: 24,
        cells: Array.from({ length: colWidths.length }, (_, i) => ({
          value: i === 0 ? 'Keine Genesys-Migrations- oder Holiday-DB-Daten vorhanden.' : '',
          style: S.BODY_EVEN,
        })),
      });
    } else {
      let rowIdx = 0;
      for (const gs of gm?.scripts || []) {
        const isOdd = rowIdx++ % 2 === 1;
        const bs = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        const reasons = (gs.readinessReasons || []).join(' | ') || '—';
        const yamlCol = gs.inQueueArchyFilename
          ? `${gs.archyFilename} (+ ${gs.inQueueArchyFilename})`
          : gs.archyFilename;
        const yamlStatusCol =
          (gs.yamlValid ? 'Valide' : `${gs.yamlErrorCount} YAML-Fehler`) +
          (gs.inQueueArchyFilename
            ? ` (In-Queue: ${gs.inQueueYamlValid === false ? `${gs.inQueueYamlErrorCount || 0} Fehler` : 'Valide'})`
            : '');
        rows.push({
          height: estimateRowHeight([reasons, yamlCol]),
          cells: [
            { value: 'Genesys Skript-Migrationsaufwand', style: bs },
            { value: safeExcelCellValue(gs.scriptNumber), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(gs.scriptName), style: bs },
            { value: safeExcelCellValue(gs.fileName), style: bs },
            { value: formatGenesysEffortLevel(gs.readiness), style: readinessToExcelStyle(gs.readiness) },
            { value: safeExcelCellValue(yamlCol), style: bs },
            {
              value: yamlStatusCol,
              style: gs.yamlValid ? S.CAT_247 : S.CAT_HOLIDAY,
            },
            {
              value: `${gs.warningCount} Warnungen · ${gs.irFindingCount} IR-Befunde`,
              style: bs,
            },
            {
              value: `${gs.actionCount} Aktionen · ${gs.skillsetCount} Skillsets${gs.hasMultiSkillset ? ' (Multi)' : ''}`,
              style: bs,
            },
            { value: '', style: bs },
            { value: safeExcelCellValue(reasons), style: bs },
          ],
        });
      }
      for (const hl of bundle.holidayDbRecords) {
        const isOdd = rowIdx++ % 2 === 1;
        const bs = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        const detail = [
          hl.originalExpression,
          hl.replacedSubflow ? `Ersetzter Subflow: ${hl.replacedSubflow}` : null,
        ]
          .filter(Boolean)
          .join(' | ');
        rows.push({
          height: estimateRowHeight([detail, hl.targetName]),
          cells: [
            { value: 'Holiday-DB', style: bs },
            { value: safeExcelCellValue(hl.scriptNumber), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(hl.scriptName), style: bs },
            { value: safeExcelCellValue(hl.fileName), style: bs },
            {
              value: `${hl.lookupTargetLabel} (${hl.statusLabel})`,
              style: hl.status === 'resolved' ? S.CAT_247 : S.CAT_SONDZEIT,
            },
            { value: safeExcelCellValue(hl.targetName), style: bs },
            { value: safeExcelCellValue(hl.variableName), style: bs },
            { value: safeExcelCellValue(hl.booleanVarName), style: bs },
            { value: safeExcelCellValue(hl.section), style: bs },
            { value: hl.lineNumber, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
            { value: safeExcelCellValue(detail || '—'), style: bs },
          ],
        });
      }
    }
    sheets.push({
      name: 'Genesys & Holiday-DB',
      tabColorHex: 'EA580C',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  // 13. Befunde & Auffälligkeiten (Avaya Anomalies + Genesys Warnings + FlowIR + YAML Validation)
  {
    const colWidths = [18, 16, 26, 26, 22, 24, 24, 10, 48, 36];
    const anomalies = byCat('anomalies_references');
    const findings = bundle.genesysMigration?.findings || [];
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Befunde & Auffälligkeiten (Avaya-Inventar · Genesys · FlowIR · YAML)${titleSuffix}`,
      `${anomalies.length} Avaya-Auffälligkeiten  |  ${findings.length} Genesys-/FlowIR-/YAML-Befunde`
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Quelle',
        'Schweregrad / Status',
        'Code / Typ',
        'Element / Kategorie',
        'Skript-Nr.',
        'Skript-Name',
        'Quelldatei',
        'Zeile',
        'Beschreibung / Befund',
        'Empfehlung / Hinweis',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });
    if (anomalies.length === 0 && findings.length === 0) {
      rows.push({
        height: 24,
        cells: Array.from({ length: colWidths.length }, (_, i) => ({
          value: i === 0 ? 'Keine Auffälligkeiten oder Migrationsbefunde vorhanden.' : '',
          style: S.BODY_EVEN,
        })),
      });
    } else {
      let rowIdx = 0;
      for (const f of findings) {
        const isOdd = rowIdx++ % 2 === 1;
        const bs = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        rows.push({
          height: estimateRowHeight([f.message, f.suggestion || '']),
          cells: [
            { value: safeExcelCellValue(f.sourceLabel), style: bs },
            { value: safeExcelCellValue(f.severityLabel), style: severityToExcelStyle(f.severity) },
            { value: safeExcelCellValue(f.code), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(f.category), style: bs },
            { value: safeExcelCellValue(f.scriptNumber), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(f.scriptName), style: bs },
            { value: safeExcelCellValue(f.fileName), style: bs },
            { value: f.lineNumber ?? '', style: f.lineNumber ? (isOdd ? S.NUM_ODD : S.NUM_EVEN) : bs, type: f.lineNumber ? 'num' : 'str' },
            { value: safeExcelCellValue(f.message), style: bs },
            { value: safeExcelCellValue(f.suggestion || '—'), style: bs },
          ],
        });
      }
      for (const a of anomalies) {
        const isOdd = rowIdx++ % 2 === 1;
        const bs = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        rows.push({
          height: estimateRowHeight([a.name, a.details, a.scriptsSummary]),
          cells: [
            { value: 'Avaya-Inventar', style: bs },
            { value: safeExcelCellValue(a.statusLabel), style: statusToExcelStyle(a.status) },
            { value: safeExcelCellValue(a.subTypeLabel), style: bs },
            { value: safeExcelCellValue(a.name), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(a.scriptsSummary), style: bs },
            { value: safeExcelCellValue((a.scriptLabelsList || []).join(', ') || '—'), style: bs },
            { value: safeExcelCellValue((a.sourceFiles || []).join(', ') || '—'), style: bs },
            { value: safeExcelCellValue((a.lineNumbers || []).join(', ') || '—'), style: bs },
            { value: safeExcelCellValue(a.details), style: bs },
            { value: safeExcelCellValue(a.genesysTargetHint || '—'), style: bs },
          ],
        });
      }
    }
    sheets.push({
      name: 'Befunde & Auffälligkeiten',
      tabColorHex: 'DC2626',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  // 14. Fundstellen-Details (vollständig inkl. Quelldatei, Bedingungskontext, Wert & Genesys-Hinweis)
  {
    const colWidths = [22, 22, 28, 14, 15, 24, 24, 22, 9, 18, 30, 22, 24, 50];
    const banner = makeXlsxBannerRows(
      colWidths.length,
      `Fundstellen-Details (Skript · Quelldatei · Section · Zeile · Bedingung)${titleSuffix}`,
      `${bundle.occurrences.length} exakte Vorkommen über ${bundle.scriptCount} geladene Skripte`
    );
    const rows: XlsxRowSpec[] = [...banner.rows];
    rows.push({
      height: 24,
      cells: [
        'Kategorie',
        'Typ',
        'Element / Name',
        'Status',
        'Skript-Nr.',
        'Skript-Name',
        'Quelldatei',
        'Section / Bereich',
        'Zeile',
        'Befehl',
        'Bedingungskontext',
        'Extrahierter Wert',
        'Genesys-Hinweis',
        'Quelltext-Auszug (bereinigt)',
      ].map((h) => ({ value: h, style: S.TABLE_HEADER })),
    });

    if (bundle.occurrences.length === 0) {
      rows.push({
        height: 24,
        cells: Array.from({ length: colWidths.length }, (_, i) => ({
          value: i === 0 ? 'Keine Fundstellen im aktuellen Workspace vorhanden.' : '',
          style: S.BODY_EVEN,
        })),
      });
    } else {
      bundle.occurrences.forEach((occ, idx) => {
        const isOdd = idx % 2 === 1;
        const bodyStyle = isOdd ? S.BODY_ODD : S.BODY_EVEN;
        rows.push({
          height: estimateRowHeight([occ.contextSnippet, occ.conditionContext || ''], 21, 96),
          cells: [
            { value: safeExcelCellValue(occ.categoryLabel), style: bodyStyle },
            { value: safeExcelCellValue(occ.subTypeLabel), style: bodyStyle },
            { value: safeExcelCellValue(occ.itemName), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(occ.statusLabel), style: statusToExcelStyle(occ.status) },
            { value: safeExcelCellValue(occ.scriptNumber), style: isOdd ? S.SCRIPT_ODD : S.SCRIPT_EVEN },
            { value: safeExcelCellValue(occ.scriptName), style: bodyStyle },
            { value: safeExcelCellValue(occ.fileName), style: bodyStyle },
            { value: safeExcelCellValue(occ.sectionName), style: bodyStyle },
            { value: occ.lineNumber, style: isOdd ? S.NUM_ODD : S.NUM_EVEN, type: 'num' },
            { value: safeExcelCellValue(occ.command), style: bodyStyle },
            { value: safeExcelCellValue(occ.conditionContext || '—'), style: bodyStyle },
            { value: safeExcelCellValue(occ.extractedValue || '—'), style: bodyStyle },
            { value: safeExcelCellValue(occ.genesysMappingHint || '—'), style: bodyStyle },
            { value: safeExcelCellValue(occ.contextSnippet), style: bodyStyle },
          ],
        });
      });
    }

    sheets.push({
      name: 'Fundstellen-Details',
      tabColorHex: '334155',
      colWidths,
      rows,
      merges: banner.merges,
      freezeRows: 4,
      autoFilterRef: `A4:${excelColLetter(colWidths.length - 1)}${Math.max(4, rows.length)}`,
    });
  }

  return assembleXlsxPackageFiles(sheets);
}

export async function exportInventoryXlsxUint8Array(
  bundle: WorkspaceInventoryBundle
): Promise<Uint8Array> {
  const fileMap = buildInventoryXlsxFileMap(bundle);
  const zip = new JSZip();
  for (const [zipPath, content] of Object.entries(fileMap)) {
    zip.file(zipPath, content);
  }
  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export async function exportInventoryXlsxBlob(
  bundle: WorkspaceInventoryBundle
): Promise<Blob> {
  const bytes = await exportInventoryXlsxUint8Array(bundle);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/**
 * GEN-17: Leitet maschinenlesbare, vorbereitende Admin-Provisioning-Vorlagen
 * (Prompt-Manifest, Queues/Skills-Skeleton, Schedules/Emergency-Skeleton, Data Actions,
 * Data-Table-CSV-Vorlagen) direkt aus einem WorkspaceInventoryBundle ab.
 */
export function buildInventoryProvisioningExport(
  bundle: WorkspaceInventoryBundle,
  options?: {
    defaultLanguage?: string;
    targetDivision?: string;
    audioBindingMode?: AudioBindingMode;
  }
): GenesysAdminProvisioningBundle | null {
  const checklistMap = new Map<string, GenesysAdminChecklistItem>();
  const addItem = (
    objectType: GenesysAdminObjectType,
    rawName: string,
    scripts: string[],
    actionNote: string,
    requiredBeforePublish = true
  ) => {
    const name = redactPotentialSecrets(String(rawName || '').trim());
    if (!name) return;
    const key = `${objectType}::${name.toLowerCase()}`;
    const cleanScripts = scripts
      .map((s) => redactPotentialSecrets(String(s || '').trim()))
      .filter(Boolean);
    const existing = checklistMap.get(key);
    if (!existing) {
      checklistMap.set(key, {
        objectType,
        name,
        usedByScripts: Array.from(new Set(cleanScripts)),
        actionNote: redactPotentialSecrets(actionNote),
        requiredBeforePublish,
      });
    } else {
      for (const sc of cleanScripts) {
        if (!existing.usedByScripts.includes(sc)) existing.usedByScripts.push(sc);
      }
      if (requiredBeforePublish) existing.requiredBeforePublish = true;
    }
  };

  const promptHints: Array<{ promptSlug: string; avayaName: string; audioBindingRef?: string }> = [];

  for (const item of bundle.items || []) {
    if (item.status === 'deactivated' || item.status === 'unused') continue;
    const scripts =
      item.scriptLabelsList && item.scriptLabelsList.length > 0
        ? item.scriptLabelsList
        : item.scriptNumbers || [];

    if (item.category === 'prompts_wavs') {
      const slug = item.promptSlug || toArchySlug(item.name, 'prompt');
      promptHints.push({
        promptSlug: slug,
        avayaName: redactPotentialSecrets(item.name),
        audioBindingRef: item.audioBindingRef,
      });
      addItem(
        'Audio Prompt',
        slug,
        scripts,
        item.genesysTargetHint ||
          'User Prompt in Architect anlegen und WAV-Aufnahme (inkl. Sprachvariante) hochladen.',
        false
      );
    } else if (
      item.category === 'skillsets_queues' &&
      (item.subType === 'skillset' || item.subType === 'overflow-skillset')
    ) {
      const qName = toArchySlug(item.name, 'Queue');
      const isOverflow = item.subType === 'overflow-skillset';
      addItem(
        'Queue',
        qName,
        scripts,
        isOverflow
          ? 'ACD-Queue / Überlauf-Queue in Genesys Admin anlegen (ggf. Bullseye-Routing prüfen).'
          : 'ACD-Queue in Genesys Admin anlegen und Agenten/In-Queue-Flow zuordnen.',
        true
      );
      if (isOverflow) {
        addItem(
          'Skill & Bullseye',
          qName,
          scripts,
          'Überlauf-Skill / Bullseye-Ring in Genesys Admin konfigurieren.',
          true
        );
      }
    } else if (
      item.category === 'schedules_holidays' &&
      (item.subType === 'schedule-window' || item.subType === 'sondzeit-profile')
    ) {
      const sgName = toArchySlug(item.name, 'ScheduleGroup');
      addItem(
        'Schedule Group',
        sgName,
        scripts,
        'Schedule Group inkl. Open/Closed/Holiday Schedules in Genesys Admin anlegen.',
        true
      );
    } else if (item.category === 'external_db_hist_api') {
      addItem(
        'Data Action',
        item.name,
        scripts,
        item.genesysTargetHint ||
          'Data Action (REST/Integration) in Genesys Admin konfigurieren (Credentials ausschließlich über Integration).',
        true
      );
    }
  }

  for (const rec of bundle.holidayDbRecords || []) {
    const scriptLabel = rec.scriptName
      ? `${rec.scriptNumber} (${rec.scriptName})`
      : rec.scriptNumber;
    if (rec.lookupTarget === 'dataTable') {
      addItem(
        'Data Table',
        rec.targetName,
        [scriptLabel],
        `Externe Feiertags-DB für ${rec.variableName} (Guarded Standard, Fail-Open false)`,
        true
      );
    } else if (rec.lookupTarget === 'dataAction') {
      addItem(
        'Data Action',
        rec.targetName,
        [scriptLabel],
        `Externe Feiertags-DB für ${rec.variableName} (Guarded Standard, Fail-Open false)`,
        true
      );
    }
  }

  for (const sc of bundle.genesysMigration?.scripts || []) {
    const label = `${sc.scriptNumber} (${sc.cleanName})`;
    if (sc.inQueueArchyFilename) {
      addItem(
        'In-Queue Call Flow',
        `${sc.cleanName}_InQueue`,
        [label],
        'Separaten In-Queue Call Flow importieren und an ACD-Queue binden.',
        true
      );
    }
    if (sc.isCommonModuleTarget || sc.targetFlowType === 'commonModule') {
      addItem(
        'Common Module',
        sc.cleanName,
        [label],
        'Common Module Flow vor aufrufenden Inbound-Flows publizieren.',
        true
      );
    }
  }

  const adminChecklist = Array.from(checklistMap.values());
  if (adminChecklist.length === 0) return null;

  return buildGenesysAdminProvisioningBundleFromChecklist({
    adminChecklist,
    generatedAt: bundle.generatedAt,
    sourceMode: bundle.genesysMigration?.modeLabel || 'workspace-inventory',
    defaultLanguage: options?.defaultLanguage,
    targetDivision: options?.targetDivision,
    audioBindingMode: options?.audioBindingMode,
    scheduleHints: (bundle.scheduleOverviewRows || []).map((row) => ({
      scriptName: row.scriptName,
      stepName: row.stepName,
      openingHours: row.openingHours,
      holidayAndSpecial: row.holidayAndSpecial,
    })),
    holidayRecords: (bundle.holidayDbRecords || []).map((rec) => ({
      variableName: rec.variableName,
      targetName: rec.targetName,
      lookupTarget: rec.lookupTarget,
      booleanVarName: rec.booleanVarName,
    })),
    promptHints,
  });
}

/**
 * GEN-17: Verpackt die aus einem WorkspaceInventoryBundle abgeleiteten maschinenlesbaren
 * Admin-Provisioning-Vorlagen (`provisioning/*`) als 100 % In-Memory-ZIP-Blob.
 */
export async function exportInventoryProvisioningZipBlob(
  bundle: WorkspaceInventoryBundle,
  options?: {
    defaultLanguage?: string;
    targetDivision?: string;
    audioBindingMode?: AudioBindingMode;
  }
): Promise<Blob> {
  const zip = new JSZip();
  const provisioning = buildInventoryProvisioningExport(bundle, options);
  if (provisioning && provisioning.manifest.artifacts.length > 0) {
    for (const [relPath, content] of Object.entries(provisioning.files)) {
      zip.file(relPath, redactPotentialSecrets(content));
    }
    zip.file(
      'README.md',
      [
        '# Genesys Cloud Admin-Provisioning-Vorlagen (Vorbereitend)',
        '',
        `- **Erzeugt am:** ${provisioning.manifest.generatedAt}`,
        `- **Quelle:** ${provisioning.manifest.sourceMode}`,
        `- **Artefakte:** ${provisioning.manifest.counts.totalArtifacts} Dateien (Index: \`provisioning/provisioning-manifest.json\`)`,
        '',
        '> **Hinweis:** Alle enthaltenen JSON- und CSV-Dateien sind vorbereitende Vorlagen/Skeletons (`productionProvisioningReady: false`). Sämtliche `<PLACEHOLDER>`-Werte und Zielorg-IDs müssen vor dem Import in Genesys Cloud Admin gepflegt und geprüft werden.',
      ].join('\n')
    );
  } else {
    zip.file(
      'README.md',
      '# Genesys Cloud Admin-Provisioning-Vorlagen\n\nKeine Admin-Objekte im Inventar erkannt.'
    );
  }
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

/**
 * GEN-18: Verpackt die aus FlowIR abgeleitete UAT-Pfadmatrix (JSON + CSV) sowie
 * optionale vorbereitende Reporting-Hinweise (`addFlowMilestone` / `setFlowOutcome`)
 * als 100 % In-Memory-ZIP-Blob.
 */
export async function exportUatAndReportingZipBlob(
  translation: GenesysWorkspaceTranslation,
  options?: { maxPathsPerFlow?: number }
): Promise<Blob> {
  const zip = new JSZip();
  const uatBundle: GenesysWorkspaceUatAndReportingBundle = buildGenesysUatAndReportingExport(
    translation,
    options
  );
  for (const [relPath, content] of Object.entries(uatBundle.files)) {
    zip.file(relPath, redactPotentialSecrets(content));
  }
  zip.file(
    'README.md',
    [
      '# Genesys Cloud UAT-Pfadmatrix & optionale IVR-Reporting-Hinweise',
      '',
      `- **Erzeugt am:** ${uatBundle.generatedAt}`,
      `- **Flows:** ${uatBundle.counts.totalFlows}`,
      `- **UAT-Testpfade:** ${uatBundle.counts.totalUatPaths} (davon generische technische Fallbacks: ${uatBundle.counts.genericFallbackPaths} · Pfade mit Findings: ${uatBundle.counts.pathsWithFindings})`,
      `- **Optionale Reporting-Hinweise:** ${uatBundle.counts.milestoneHintCount} Milestone-Kandidaten (\`addFlowMilestone\`) · ${uatBundle.counts.outcomeHintCount} Outcome-Kandidaten (\`setFlowOutcome\`)`,
      '',
      '> **Hinweis:** Alle Dateien sind optionale technische Vorbereitungs- und Abnahmehilfen (`productionKpiConfigured: false`). Fachliche KPI-Bezeichnungen und Success/Failure-Bewertungen müssen vor einer Aktivierung in Genesys Cloud Admin festgelegt werden.',
    ].join('\n')
  );
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

// Re-export sheet blob helper if callers build custom sheets
export { exportXlsxSheetsBlob, exportXlsxSheetsUint8Array };

/**
 * Self-contained browser JS runtime embedded into standalone Callflow.html
 * (reuses ohBuildStoreZip, ohXmlEsc, ohColLetter, ohRenderSheetXml, ohMakeBanner,
 * OH_S, and OH_XL_STYLES_XML from openingHoursExporter) so the offline HTML viewer
 * exports the identical 14-sheet Asset Inventory .xlsx, 6-mode UTF-8-BOM .csv,
 * complete .json (with re-hydrated item occurrences), and full Genesys Archy YAML .zip
 * packages with 0 bytes network traffic.
 */
export function getEmbeddedInventoryAndGenesysZipRuntimeJs(): string {
  return `
    const INV_CAT_ORDER = [
      'prompts_wavs', 'skillsets_queues', 'numbers_dnis_cdn', 'variables',
      'external_db_hist_api', 'subflows_modules', 'schedules_holidays',
      'dtmf_timers_logic', 'anomalies_references'
    ];
    const INV_CAT_LABELS = {
      prompts_wavs: 'Prompts & WAVs',
      skillsets_queues: 'Skillsets & Agents',
      numbers_dnis_cdn: 'Rufnummern & CDNs',
      variables: 'Variablen',
      external_db_hist_api: 'Externe DB & APIs',
      subflows_modules: 'Subflows & Module',
      schedules_holidays: 'Zeitpläne & Feiertage',
      dtmf_timers_logic: 'DTMF, Timer & Logik',
      anomalies_references: 'Auffälligkeiten'
    };
    const INV_CAT_DESCS = {
      prompts_wavs: 'Prompts, RAN-IDs, .wav/.vox/.mp3 Audiodateien & Wartemusik',
      skillsets_queues: 'Skillsets, Network Skillsets, Überlauf-Queues, Prioritäten & Agent-Ziele',
      numbers_dnis_cdn: 'Eingehende DNIS, Skript-CDNs, PSTN & Transfer-Rufnummern',
      variables: 'Globale, lokale & System-Variablen inkl. Lese-/Schreibzugriffen & aller Werte',
      external_db_hist_api: 'HDX Host-Calls, DB/SQL/ODBC/Hist-Abfragen, FlixCheck & Oracle APIs',
      subflows_modules: 'Interne EXECUTE/SUBSCRIPT-Aufrufe, Common Modules, dynamische & fehlende Ziele',
      schedules_holidays: 'Dienstzeiten, SondZeit-Profile & Feiertagsregeln',
      dtmf_timers_logic: 'DTMF/IVR-Menüs (COLLECT DIGITS), WAIT/Treatment-Timer, IF/WHERE-Bedingungen & Endpunkte',
      anomalies_references: 'Unbenutzte Variablen/Skripte, deaktivierte Ziele & fehlende Links'
    };

    function invSafeCell(v) {
      const s = String(v == null ? '' : v);
      if (s.length <= 32767) return s;
      const suffix = ' [… Excel-Zelllimit 32.767 Zeichen]';
      return s.slice(0, 32767 - suffix.length) + suffix;
    }

    function invFormatEffortLevel(lvl) {
      const up = String(lvl || '').toUpperCase();
      if (up === 'HIGH' || up === 'HOCH') return 'Hoch';
      if (up === 'MEDIUM' || up === 'MITTEL') return 'Mittel';
      if (up === 'LOW' || up === 'GERING') return 'Gering';
      return lvl ? String(lvl) : '';
    }

    function invStatusStyle(st) {
      if (st === 'missing' || st === 'blocker' || st === 'error' || st === 'HIGH' || st === 'Hoch') return OH_S.DAY_CLOSED;
      if (st === 'deprecated' || st === 'unused' || st === 'warning' || st === 'MEDIUM' || st === 'Mittel' || st === 'review') return OH_S.CAT_SONDZEIT;
      if (st === 'deactivated') return OH_S.DAY_UNKNOWN;
      return OH_S.DAY_OPEN;
    }

    function invFilterBundle(bundle, opts) {
      if (!bundle) return null;
      const cat = (opts && opts.category) || 'all';
      const status = (opts && opts.status) || 'all';
      const q = String((opts && opts.searchQuery) || '').trim().toLowerCase();
      const occByItemAll = new Map();
      (bundle.occurrences || []).forEach(function(o) {
        if (!occByItemAll.has(o.itemId)) occByItemAll.set(o.itemId, []);
        occByItemAll.get(o.itemId).push(o);
      });
      const items = (bundle.items || []).filter(function(item) {
        if (cat !== 'all' && item.category !== cat) return false;
        if (status === 'issues' && item.status === 'active') return false;
        if (q) {
          const hay = [
            item.name, item.categoryLabel, item.subTypeLabel, item.statusLabel,
            item.details, item.scriptsSummary, item.endpointPath || '',
            (item.sourceFiles || []).join(' '), (item.assignedValues || []).join(' '),
            (item.conditions || []).join(' '), (item.dtmfOptions || []).join(' '),
            item.genesysTargetHint || ''
          ].join(' ').toLowerCase();
          if (hay.includes(q)) return true;
          const itemOccs = occByItemAll.get(item.id) || [];
          return itemOccs.some(function(o) {
            return [o.scriptNumber, o.scriptName, o.fileName, o.sectionName, o.command, o.conditionContext, o.contextSnippet]
              .join(' ').toLowerCase().includes(q);
          });
        }
        return true;
      });
      const allowedIds = new Set(items.map(function(i) { return i.id; }));
      const occurrences = (bundle.occurrences || []).filter(function(occ) {
        if (!allowedIds.has(occ.itemId)) return false;
        if (q) {
          const hay = [
            occ.itemName, occ.categoryLabel, occ.subTypeLabel, occ.statusLabel,
            occ.scriptNumber, occ.scriptName, occ.fileName || '', occ.sectionName,
            occ.command, occ.conditionContext || '', occ.extractedValue || '', occ.contextSnippet
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const scriptCatalog = (bundle.scriptCatalog || []).filter(function(sc) {
        if (!q) return true;
        return [
          sc.scriptNumber, sc.scriptName, sc.fileName, sc.cdnAlias || '',
          (sc.entryDnisNumbers || []).join(' '), sc.entryOrganizationName || '',
          (sc.incomingCallers || []).join(' '), (sc.outgoingTargets || []).join(' '),
          (sc.missingTargets || []).join(' '), sc.scheduleSummary || '', sc.genesysReadiness || '', invFormatEffortLevel(sc.genesysReadiness)
        ].join(' ').toLowerCase().includes(q);
      });
      const fcRaw = bundle.folderClassification || null;
      const folderClassification = fcRaw ? {
        folderName: fcRaw.folderName,
        activeRootSet: fcRaw.activeRootSet || [],
        counts: fcRaw.counts,
        entries: (fcRaw.entries || []).filter(function(e) {
          if (!q) return true;
          return [
            e.filename, e.baseName, e.relativePath, e.statusLabel || e.status,
            (e.aliases || []).join(' '), (e.referencedBy || []).join(' '),
            e.notLoadedReason || e.classificationSource || ''
          ].join(' ').toLowerCase().includes(q);
        })
      } : null;
      const gmRaw = bundle.genesysMigration || null;
      const genesysMigration = gmRaw ? {
        modeLabel: gmRaw.modeLabel,
        compatibilityStubMode: gmRaw.compatibilityStubMode,
        resolvedTargetMode: gmRaw.resolvedTargetMode,
        overallReadiness: gmRaw.overallReadiness,
        summary: gmRaw.summary,
        scripts: (gmRaw.scripts || []).filter(function(gs) {
          if (!q) return true;
          return [gs.scriptNumber, gs.scriptName, gs.fileName, gs.archyFilename, gs.readiness, invFormatEffortLevel(gs.readiness), (gs.readinessReasons || []).join(' ')]
            .join(' ').toLowerCase().includes(q);
        }),
        findings: (gmRaw.findings || []).filter(function(f) {
          if (status === 'issues' && f.severity === 'info') return false;
          if (!q) return true;
          return [f.sourceLabel, f.severityLabel, f.code, f.category, f.scriptNumber, f.scriptName, f.fileName, f.message, f.suggestion || '']
            .join(' ').toLowerCase().includes(q);
        })
      } : null;
      const holidayDbRecords = (bundle.holidayDbRecords || []).filter(function(hl) {
        if (status === 'issues' && hl.status === 'resolved') return false;
        if (!q) return true;
        return [hl.scriptNumber, hl.scriptName, hl.variableName, hl.targetName, hl.lookupTargetLabel, hl.statusLabel, hl.originalExpression]
          .join(' ').toLowerCase().includes(q);
      });
      const categorySummaries = INV_CAT_ORDER.map(function(c) {
        const ci = items.filter(function(i) { return i.category === c; });
        const co = occurrences.filter(function(o) { return o.category === c; });
        return {
          category: c,
          label: INV_CAT_LABELS[c] || c,
          itemCount: ci.length,
          occurrenceCount: co.length,
          issueCount: ci.filter(function(i) { return i.status !== 'active'; }).length
        };
      });
      const statsObj = {
        totalItems: items.length,
        totalOccurrences: occurrences.length,
        issuesCount: items.filter(function(i) { return i.status !== 'active'; }).length,
        scriptCatalogCount: scriptCatalog.length,
        folderTotalFiles: folderClassification ? folderClassification.entries.length : 0,
        folderLoadedCount: folderClassification ? folderClassification.entries.filter(function(e) { return e.isLoaded; }).length : 0,
        folderIndexedOnlyCount: folderClassification ? folderClassification.entries.filter(function(e) { return !e.isLoaded; }).length : 0,
        migrationFindingsCount: genesysMigration ? genesysMigration.findings.length : 0,
        migrationBlockerCount: genesysMigration ? genesysMigration.findings.filter(function(f) { return f.severity === 'blocker' || f.severity === 'error'; }).length : 0,
        holidayDbCount: holidayDbRecords.length,
        dtmfTimerLogicCount: items.filter(function(i) { return i.category === 'dtmf_timers_logic'; }).length
      };
      return {
        schemaVersion: bundle.schemaVersion,
        generatedAt: bundle.generatedAt,
        diagramTitle: bundle.diagramTitle,
        scriptCount: bundle.scriptCount,
        stats: statsObj,
        categorySummaries: categorySummaries,
        items: items,
        occurrences: occurrences,
        scriptCatalog: scriptCatalog,
        folderClassification: folderClassification,
        genesysMigration: genesysMigration,
        holidayDbRecords: holidayDbRecords,
        scheduleOverviewRows: bundle.scheduleOverviewRows || []
      };
    }

    function invBuildDomainSheet(cfg) {
      const extra = cfg.extraColumns || [];
      const w = [22, 32, 16].concat(extra.map(function(e) { return e.width; })).concat([12, 11, 36, 26, 24, 46]);
      const b = ohMakeBanner(w.length, cfg.title, cfg.subtitle);
      const rows = b.rows.slice();
      rows.push({
        height: 24,
        cells: ['Typ', 'Element / Name', 'Status']
          .concat(extra.map(function(e) { return e.header; }))
          .concat(['Fundstellen', 'Skripte', 'Verwendet in Skripten (alle)', 'Quelldateien (alle)', 'Genesys-Zielhinweis', 'Details & Hinweise'])
          .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
      });
      if (!cfg.items || !cfg.items.length) {
        rows.push({
          height: 24,
          cells: w.map(function(_, i) { return { value: i === 0 ? cfg.emptyMessage : '', style: OH_S.BODY_EVEN }; })
        });
      } else {
        cfg.items.forEach(function(item, idx) {
          const odd = idx % 2 === 1;
          const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
          const ns = odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN;
          const extraCells = extra.map(function(col) {
            const val = col.getValue(item);
            if (col.type === 'num' && typeof val === 'number') return { value: val, style: ns, type: 'num' };
            return { value: invSafeCell(val), style: bs };
          });
          rows.push({
            height: 24,
            cells: [
              { value: invSafeCell(item.subTypeLabel || ''), style: bs },
              { value: invSafeCell(item.name || ''), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
              { value: invSafeCell(item.statusLabel || ''), style: invStatusStyle(item.status) }
            ].concat(extraCells).concat([
              { value: Number(item.occurrenceCount || 0), style: ns, type: 'num' },
              { value: Number(item.scriptCount || 0), style: ns, type: 'num' },
              { value: invSafeCell(item.scriptsSummary || ''), style: bs },
              { value: invSafeCell((item.sourceFiles || []).join(', ') || '—'), style: bs },
              { value: invSafeCell(item.genesysTargetHint || '—'), style: bs },
              { value: invSafeCell(item.details || ''), style: bs }
            ])
          });
        });
      }
      return {
        name: cfg.sheetName, tabColorHex: cfg.tabColorHex, colWidths: w, rows: rows, merges: b.merges,
        freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
      };
    }

    function invBuildXlsxFileMap(bundle) {
      if (!bundle) return {};
      const st = bundle.stats || { totalItems: 0, totalOccurrences: 0, issuesCount: 0 };
      const titleSuffix = bundle.diagramTitle ? (' — ' + bundle.diagramTitle) : '';
      const kpi = 'Export: ' + (bundle.generatedAt || '') + '  |  Version: ' + (bundle.schemaVersion || '1.8.0') +
        '  |  Skripte: ' + (bundle.scriptCount || 0) + '  |  Elemente: ' + st.totalItems +
        '  |  Fundstellen: ' + st.totalOccurrences + '  |  Auffälligkeiten: ' + st.issuesCount +
        (st.migrationFindingsCount ? ('  |  Migrationsbefunde: ' + st.migrationFindingsCount) : '') +
        (st.holidayDbCount ? ('  |  Holiday-DB: ' + st.holidayDbCount) : '');
      const byCat = function(c) { return (bundle.items || []).filter(function(i) { return i.category === c; }); };
      const sheets = [];

      // 1. Übersicht
      (function() {
        const w = [34, 18, 18, 18, 52];
        const b = ohMakeBanner(w.length, 'Callflow Asset-Inventar Übersicht' + titleSuffix, kpi);
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Inventar-Kategorie / Kennzahl', 'Eindeutige Elemente', 'Fundstellen / Wert', 'Auffälligkeiten / Blocker', 'Abgedeckte Inhalte']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        (bundle.categorySummaries || []).forEach(function(s, idx) {
          const odd = idx % 2 === 1;
          const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
          rows.push({
            height: 22,
            cells: [
              { value: s.label || s.category, style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
              { value: Number(s.itemCount || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
              { value: Number(s.occurrenceCount || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
              { value: Number(s.issueCount || 0), style: s.issueCount > 0 ? OH_S.CAT_SONDZEIT : (odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN), type: 'num' },
              { value: INV_CAT_DESCS[s.category] || '', style: bs }
            ]
          });
        });
        const scList = bundle.scriptCatalog || [];
        const fc = bundle.folderClassification || null;
        const gm = bundle.genesysMigration || null;
        const hls = bundle.holidayDbRecords || [];
        const invNotLoadedText = function(n) {
          const c = Math.max(0, Math.floor(Number(n) || 0));
          return c === 1
            ? '1 Datei ist im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt ist — sie wurde separat nach Referenztyp und Erreichbarkeit klassifiziert.'
            : c + ' Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.';
        };
        const fcIndexed = (fc && fc.counts && fc.counts.indexedOnlyCount) ? fc.counts.indexedOnlyCount : 0;
        [
          ['Skript-Katalog (geladene Module)', scList.length, scList.reduce(function(a, s) { return a + (s.ruleCount || 0); }, 0), scList.filter(function(s) { return (s.missingTargets || []).length > 0; }).length, 'Geladene Skripte inkl. Ein-/Ausgängen, Root-Set & Genesys-Migrationsaufwand'],
          ['Ordner-Klassifikation', (fc && fc.entries ? fc.entries.length : 0), (fc && fc.counts ? fc.counts.loadedCount : 0), fcIndexed, fc ? ('Ordner: ' + (fc.folderName || 'Scan') + (fcIndexed > 0 ? ' · ' + invNotLoadedText(fcIndexed) : ' · Alle Ordnerdateien geladen')) : 'Kein Ordner-Scan enthalten'],
          ['Genesys-Migration & Befunde', (gm && gm.summary ? gm.summary.totalScripts : 0), (gm && gm.findings ? gm.findings.length : 0), (gm && gm.summary ? gm.summary.blockerCount : 0), gm ? ('Modus: ' + gm.modeLabel + ' · Gesamt-Migrationsaufwand: ' + invFormatEffortLevel(gm.overallReadiness)) : 'Keine Genesys-Analyse enthalten'],
          ['Holiday-DB & Feiertage', hls.length, hls.filter(function(h) { return h.status === 'resolved'; }).length, hls.filter(function(h) { return h.status === 'review'; }).length, 'Aufgelöste Data Action / Data Table Lookups & offene Reviews']
        ].forEach(function(r, i) {
          const odd = ((bundle.categorySummaries || []).length + i) % 2 === 1;
          const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
          rows.push({
            height: 22,
            cells: [
              { value: r[0], style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
              { value: Number(r[1] || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
              { value: Number(r[2] || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
              { value: Number(r[3] || 0), style: r[3] > 0 ? OH_S.CAT_SONDZEIT : (odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN), type: 'num' },
              { value: invSafeCell(r[4]), style: bs }
            ]
          });
        });
        sheets.push({
          name: 'Übersicht', tabColorHex: '0F172A', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      // 2. Skript-Katalog
      (function() {
        const list = bundle.scriptCatalog || [];
        const w = [18, 26, 26, 14, 22, 20, 18, 16, 10, 10, 26, 30, 30, 24, 10, 10, 10, 10, 10, 30, 14, 26, 14, 14];
        const b = ohMakeBanner(w.length, 'Skript-Katalog (Alle geladenen Skripte)' + titleSuffix, list.length + ' Skripte');
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Skript-Nr.', 'Skript-Name', 'Quelldatei', 'CDN-Alias', 'Einstiegs-DNIS', 'Organisation', 'Root-Set Status', 'Root-Quelle', 'Regeln', 'Zeilen', 'Sections (alle)', 'Eingehende Aufrufer', 'Ausgehende Ziele', 'Fehlende Ziele', 'Prompts', 'Skillsets', 'Variablen', 'DB/APIs', 'DTMF/Timer', 'Öffnungszeiten', 'Genesys-Migrationsaufwand', 'Archy YAML', 'YAML Status', 'Befunde (W/IR)']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        if (!list.length) {
          rows.push({ height: 24, cells: w.map(function(_, i) { return { value: i === 0 ? 'Keine geladenen Skripte vorhanden.' : '', style: OH_S.BODY_EVEN }; }) });
        } else {
          list.forEach(function(sc, idx) {
            const odd = idx % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            const ns = odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN;
            rows.push({
              height: 23,
              cells: [
                { value: invSafeCell(sc.scriptNumber), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(sc.scriptName), style: bs },
                { value: invSafeCell(sc.fileName), style: bs },
                { value: invSafeCell(sc.cdnAlias || '—'), style: bs },
                { value: invSafeCell((sc.entryDnisNumbers || []).join(', ') || '—'), style: bs },
                { value: invSafeCell(sc.entryOrganizationName || '—'), style: bs },
                { value: sc.isMaster ? 'Master (Root-Set)' : sc.isInActiveRootSet ? 'Aktives Root-Set' : 'Verbunden', style: sc.isInActiveRootSet ? OH_S.DAY_OPEN : bs },
                { value: invSafeCell(sc.rootSource || '—'), style: bs },
                { value: Number(sc.ruleCount || 0), style: ns, type: 'num' },
                { value: Number(sc.lineCount || 0), style: ns, type: 'num' },
                { value: invSafeCell((sc.sections || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((sc.incomingCallers || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((sc.outgoingTargets || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((sc.missingTargets || []).join(', ') || '—'), style: (sc.missingTargets || []).length ? OH_S.DAY_CLOSED : bs },
                { value: Number(sc.promptCount || 0), style: ns, type: 'num' },
                { value: Number(sc.skillsetCount || 0), style: ns, type: 'num' },
                { value: Number(sc.variableCount || 0), style: ns, type: 'num' },
                { value: Number(sc.apiCount || 0), style: ns, type: 'num' },
                { value: Number(sc.dtmfTimerCount || 0), style: ns, type: 'num' },
                { value: invSafeCell(sc.scheduleSummary || '—'), style: bs },
                { value: invSafeCell(sc.genesysReadiness ? invFormatEffortLevel(sc.genesysReadiness) : '—'), style: invStatusStyle(sc.genesysReadiness) },
                { value: invSafeCell(sc.genesysArchyFilename || '—'), style: bs },
                { value: sc.genesysYamlValid === undefined ? '—' : sc.genesysYamlValid ? 'Valide' : 'Fehler', style: sc.genesysYamlValid === false ? OH_S.DAY_CLOSED : OH_S.DAY_OPEN },
                { value: (sc.genesysWarningCount || 0) + ' / ' + (sc.genesysIrFindingCount || 0), style: bs }
              ]
            });
          });
        }
        sheets.push({
          name: 'Skript-Katalog', tabColorHex: '1E40AF', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      // 3. Ordner-Klassifikation
      (function() {
        const fc = bundle.folderClassification || null;
        const entries = (fc && fc.entries) || [];
        const w = [26, 22, 32, 34, 12, 38, 11, 18, 28, 18, 28, 30, 26, 28, 44];
        const fcIndexedSheet = (fc && fc.counts && fc.counts.indexedOnlyCount) ? fc.counts.indexedOnlyCount : 0;
        const fcModeLabel = (fc && fc.mode === 'all') ? 'Modus: Vollanalyse' : 'Modus: Verbundener Import';
        const fcNotLoadedSheetText = fcIndexedSheet === 1
          ? '1 Datei ist im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt ist — sie wurde separat nach Referenztyp und Erreichbarkeit klassifiziert.'
          : fcIndexedSheet + ' Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.';
        const refKindLabels = {
          static_direct: 'Direkter Aufruf',
          conditional_static: 'Bedingter Aufruf',
          dynamic_variable: 'Dynamische Variable',
          config_or_external: 'Konfigurations- / Nummern-Dispatch',
          external_entry_hint: 'Externer Einstiegshinweis'
        };
        const b = ohMakeBanner(w.length, 'Ordner-Klassifikation & Root-Set Analyse' + titleSuffix, fc ? (fcModeLabel + ' · Ordner: ' + (fc.folderName || 'Scan') + ' · Dateien: ' + entries.length + (fcIndexedSheet > 0 ? ' · ' + fcNotLoadedSheetText : '')) : 'Kein Ordner-Scan vorhanden');
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Dateiname', 'Basisname', 'Relativer Pfad', 'Klassifikation', 'Konfidenz', 'Konfidenz-Begründung', 'Geladen', 'Analysetiefe', 'Aliase (alle)', 'CDN-Aliase', 'Einstiegshinweise', 'Referenziert von', 'Referenzarten', 'Mehrdeutig', 'Begründung']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        if (!entries.length) {
          rows.push({ height: 24, cells: w.map(function(_, i) { return { value: i === 0 ? 'Keine Ordner-Klassifikation vorhanden.' : '', style: OH_S.BODY_EVEN }; }) });
        } else {
          entries.forEach(function(e, idx) {
            const odd = idx % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            const ambAliases = (e.ambiguousAliases || []).filter(Boolean);
            const ambCands = (e.ambiguousCandidates || []).filter(Boolean);
            const ambDetail = ambAliases.length && ambCands.length
              ? ('Alias-Kollision (' + ambAliases.join(', ') + ') mit: ' + ambCands.join(', '))
              : ambCands.length
              ? ('Konkurrierende Kandidaten: ' + ambCands.join(', '))
              : ambAliases.length
              ? ('Alias-Kollision (' + ambAliases.join(', ') + ')')
              : 'Mehrdeutige Zuordnung';
            rows.push({
              height: 23,
              cells: [
                { value: invSafeCell(e.filename), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(e.baseName), style: bs },
                { value: invSafeCell(e.relativePath), style: bs },
                { value: invSafeCell(e.statusLabel || e.status), style: e.isLoaded ? OH_S.DAY_OPEN : OH_S.CAT_SONDZEIT },
                { value: invSafeCell(e.confidenceLabel || e.confidence), style: bs },
                { value: invSafeCell(e.confidenceReason || '—'), style: bs },
                { value: e.isLoaded ? 'Ja' : 'Nein', style: e.isLoaded ? OH_S.DAY_OPEN : bs },
                { value: e.analysisDepth === 'parsed' ? 'Vollständig geparst' : 'Metadaten-Index', style: bs },
                { value: invSafeCell((e.aliases || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((e.cdnAliases || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((e.entryPointHints || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((e.referencedBy || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((e.referenceKinds || []).map(function(k) { return refKindLabels[k] || k; }).join(', ') || '—'), style: bs },
                { value: e.isAmbiguous ? invSafeCell('Ja (' + ambDetail + ')') : 'Nein', style: e.isAmbiguous ? OH_S.CAT_SONDZEIT : bs },
                { value: invSafeCell(e.notLoadedReason || e.classificationSource || '—'), style: bs }
              ]
            });
          });
        }
        sheets.push({
          name: 'Ordner-Klassifikation', tabColorHex: '4338CA', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      // 4..6 Domain Sheets
      sheets.push(invBuildDomainSheet({
        sheetName: 'Prompts & WAVs', tabColorHex: '0284C7',
        title: 'Prompts, RAN-IDs & Audio-Dateien (.wav)' + titleSuffix, subtitle: kpi,
        items: byCat('prompts_wavs'), emptyMessage: 'Keine Prompts, RAN-IDs oder Audio-Dateien erkannt.',
        extraColumns: [{ header: 'Sections (alle)', width: 26, getValue: function(i) { return (i.sections || []).join(', ') || '—'; } }]
      }));
      sheets.push(invBuildDomainSheet({
        sheetName: 'Skillsets & Agents', tabColorHex: '059669',
        title: 'Skillsets, Warteschlangen, Überläufe & Agents' + titleSuffix, subtitle: kpi,
        items: byCat('skillsets_queues'), emptyMessage: 'Keine Skillsets, Queues oder Agent-Ziele erkannt.',
        extraColumns: [{ header: 'Priorität', width: 12, type: 'num', getValue: function(i) { return i.priority != null ? i.priority : '—'; } }]
      }));
      sheets.push(invBuildDomainSheet({
        sheetName: 'Rufnummern & CDNs', tabColorHex: '4F46E5',
        title: 'Rufnummern, DNIS, CDNs & Transfer-Ziele' + titleSuffix, subtitle: kpi,
        items: byCat('numbers_dnis_cdn'), emptyMessage: 'Keine Rufnummern, DNIS oder CDNs erkannt.'
      }));

      // 7. Variablen
      (function() {
        const vars = byCat('variables');
        const w = [22, 28, 16, 11, 11, 11, 36, 36, 36, 26, 44];
        const b = ohMakeBanner(w.length, 'Variablen & System-Kontext (Lese-/Schreibzugriffe & alle Werte)' + titleSuffix, kpi);
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Typ', 'Variablenname', 'Status', 'Schreiben', 'Lesen', 'Skripte', 'Verwendet in Skripten (alle)', 'Alle Initial- / Zuweisungswerte', 'Bedingungskontexte (alle)', 'Genesys-Zielhinweis', 'Details & Hinweise']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        if (!vars.length) {
          rows.push({ height: 24, cells: w.map(function(_, i) { return { value: i === 0 ? 'Keine Variablen erkannt.' : '', style: OH_S.BODY_EVEN }; }) });
        } else {
          vars.forEach(function(v, idx) {
            const odd = idx % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            rows.push({
              height: 23,
              cells: [
                { value: invSafeCell(v.subTypeLabel || ''), style: bs },
                { value: invSafeCell(v.name || ''), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(v.statusLabel || ''), style: invStatusStyle(v.status) },
                { value: Number(v.writeCount || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
                { value: Number(v.readCount || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
                { value: Number(v.scriptCount || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
                { value: invSafeCell(v.scriptsSummary || ''), style: bs },
                { value: invSafeCell((v.assignedValues || []).join(' | ') || '—'), style: bs },
                { value: invSafeCell((v.conditions || []).join(' | ') || '—'), style: bs },
                { value: invSafeCell(v.genesysTargetHint || '—'), style: bs },
                { value: invSafeCell(v.details || ''), style: bs }
              ]
            });
          });
        }
        sheets.push({
          name: 'Variablen', tabColorHex: '7C3AED', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      // 8..11 Domain Sheets
      sheets.push(invBuildDomainSheet({
        sheetName: 'Externe DB & APIs', tabColorHex: 'D97706',
        title: 'Externe DB-, History-, HDX- & API-Aufrufe' + titleSuffix, subtitle: kpi,
        items: byCat('external_db_hist_api'), emptyMessage: 'Keine externen DB-, Hist-, HDX- oder API-Aufrufe erkannt.',
        extraColumns: [
          { header: 'Endpunkt / Pfad', width: 30, getValue: function(i) { return i.endpointPath || '—'; } },
          { header: 'API-Version', width: 15, getValue: function(i) { return i.apiVersion || '—'; } }
        ]
      }));
      sheets.push(invBuildDomainSheet({
        sheetName: 'Subflows & Module', tabColorHex: '0D9488',
        title: 'Subflows, Common Modules & dynamische Aufrufe' + titleSuffix, subtitle: kpi,
        items: byCat('subflows_modules'), emptyMessage: 'Keine Subflows oder Module erkannt.',
        extraColumns: [{ header: 'Common Module (>=3)', width: 18, getValue: function(i) { return i.isCommonModuleCandidate ? 'Ja (>=3 Aufrufer)' : 'Nein'; } }]
      }));
      sheets.push(invBuildDomainSheet({
        sheetName: 'Zeitpläne & Feiertage', tabColorHex: '0891B2',
        title: 'Zeitpläne, SondZeit-Profile & Feiertagsregeln' + titleSuffix, subtitle: kpi,
        items: byCat('schedules_holidays'), emptyMessage: 'Keine Zeitpläne oder Feiertagsregeln erkannt.',
        extraColumns: [{ header: 'Zeitplan / Öffnungszeiten', width: 32, getValue: function(i) { return i.scheduleSummary || '—'; } }]
      }));
      sheets.push(invBuildDomainSheet({
        sheetName: 'DTMF, Timer & Logik', tabColorHex: '9333EA',
        title: 'DTMF-Menüs, WAIT/Treatment-Timer, Bedingungen & Endpunkte' + titleSuffix, subtitle: kpi,
        items: byCat('dtmf_timers_logic'), emptyMessage: 'Keine DTMF-Menüs, Timer, Bedingungen oder Endpunkte erkannt.',
        extraColumns: [
          { header: 'Timer (Sek.)', width: 13, type: 'num', getValue: function(i) { return i.timerSeconds != null ? i.timerSeconds : '—'; } },
          { header: 'DTMF-Optionen / Tasten', width: 30, getValue: function(i) { return (i.dtmfOptions || []).join(' | ') || '—'; } }
        ]
      }));

      // 12. Genesys & Holiday-DB
      (function() {
        const gm = bundle.genesysMigration || null;
        const gScripts = (gm && gm.scripts) || [];
        const hls = bundle.holidayDbRecords || [];
        const w = [22, 16, 24, 24, 22, 28, 24, 26, 22, 10, 48];
        const b = ohMakeBanner(w.length, 'Genesys-Migrationsstatus & Holiday-DB' + titleSuffix, gm ? ('Modus: ' + gm.modeLabel + ' · Gesamt-Migrationsaufwand: ' + invFormatEffortLevel(gm.overallReadiness) + ' · Holiday-DB: ' + hls.length) : ('Holiday-DB: ' + hls.length));
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Bereich', 'Skript-Nr.', 'Skript-Name', 'Quelldatei', 'Migrationsaufwand / Zieltyp', 'Archy-YAML / Zielname', 'YAML-Status / Variable', 'Befunde / Boolean-Var', 'Aktionen / Section', 'Zeile', 'Gründe / Ausdruck / Ersetzter Subflow']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        if (!gScripts.length && !hls.length) {
          rows.push({ height: 24, cells: w.map(function(_, i) { return { value: i === 0 ? 'Keine Genesys- oder Holiday-DB-Daten vorhanden.' : '', style: OH_S.BODY_EVEN }; }) });
        } else {
          let rIdx = 0;
          gScripts.forEach(function(gs) {
            const odd = (rIdx++) % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            const yamlCol = gs.inQueueArchyFilename ? (gs.archyFilename + ' (+ ' + gs.inQueueArchyFilename + ')') : gs.archyFilename;
            const yamlStCol = (gs.yamlValid ? 'Valide' : ((gs.yamlErrorCount || 0) + ' YAML-Fehler')) + (gs.inQueueArchyFilename ? (' (In-Queue: ' + (gs.inQueueYamlValid === false ? ((gs.inQueueYamlErrorCount || 0) + ' Fehler') : 'Valide') + ')') : '');
            rows.push({
              height: 23,
              cells: [
                { value: 'Genesys Skript-Migrationsaufwand', style: bs },
                { value: invSafeCell(gs.scriptNumber), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(gs.scriptName), style: bs },
                { value: invSafeCell(gs.fileName), style: bs },
                { value: invFormatEffortLevel(gs.readiness), style: invStatusStyle(gs.readiness) },
                { value: invSafeCell(yamlCol), style: bs },
                { value: yamlStCol, style: gs.yamlValid ? OH_S.DAY_OPEN : OH_S.DAY_CLOSED },
                { value: (gs.warningCount || 0) + ' Warnungen · ' + (gs.irFindingCount || 0) + ' IR-Befunde', style: bs },
                { value: (gs.actionCount || 0) + ' Aktionen · ' + (gs.skillsetCount || 0) + ' Skillsets', style: bs },
                { value: '', style: bs },
                { value: invSafeCell((gs.readinessReasons || []).join(' | ') || '—'), style: bs }
              ]
            });
          });
          hls.forEach(function(hl) {
            const odd = (rIdx++) % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            rows.push({
              height: 23,
              cells: [
                { value: 'Holiday-DB', style: bs },
                { value: invSafeCell(hl.scriptNumber), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(hl.scriptName), style: bs },
                { value: invSafeCell(hl.fileName), style: bs },
                { value: invSafeCell((hl.lookupTargetLabel || hl.lookupTarget) + ' (' + (hl.statusLabel || hl.status) + ')'), style: invStatusStyle(hl.status) },
                { value: invSafeCell(hl.targetName), style: bs },
                { value: invSafeCell(hl.variableName), style: bs },
                { value: invSafeCell(hl.booleanVarName), style: bs },
                { value: invSafeCell(hl.section), style: bs },
                { value: Number(hl.lineNumber || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
                { value: invSafeCell([hl.originalExpression, hl.replacedSubflow ? ('Ersetzt: ' + hl.replacedSubflow) : ''].filter(Boolean).join(' | ') || '—'), style: bs }
              ]
            });
          });
        }
        sheets.push({
          name: 'Genesys & Holiday-DB', tabColorHex: 'EA580C', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      // 13. Befunde & Auffälligkeiten
      (function() {
        const anomalies = byCat('anomalies_references');
        const findings = (bundle.genesysMigration && bundle.genesysMigration.findings) || [];
        const w = [18, 16, 26, 26, 22, 24, 24, 10, 48, 36];
        const b = ohMakeBanner(w.length, 'Befunde & Auffälligkeiten (Avaya · Genesys · FlowIR · YAML)' + titleSuffix, anomalies.length + ' Avaya-Auffälligkeiten · ' + findings.length + ' Migrationsbefunde');
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Quelle', 'Schweregrad / Status', 'Code / Typ', 'Element / Kategorie', 'Skript-Nr.', 'Skript-Name', 'Quelldatei', 'Zeile', 'Beschreibung / Befund', 'Empfehlung / Hinweis']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        if (!anomalies.length && !findings.length) {
          rows.push({ height: 24, cells: w.map(function(_, i) { return { value: i === 0 ? 'Keine Auffälligkeiten oder Migrationsbefunde vorhanden.' : '', style: OH_S.BODY_EVEN }; }) });
        } else {
          let rIdx = 0;
          findings.forEach(function(f) {
            const odd = (rIdx++) % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            rows.push({
              height: 23,
              cells: [
                { value: invSafeCell(f.sourceLabel), style: bs },
                { value: invSafeCell(f.severityLabel), style: invStatusStyle(f.severity) },
                { value: invSafeCell(f.code), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(f.category), style: bs },
                { value: invSafeCell(f.scriptNumber), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(f.scriptName), style: bs },
                { value: invSafeCell(f.fileName), style: bs },
                { value: f.lineNumber ? Number(f.lineNumber) : '', style: f.lineNumber ? (odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN) : bs, type: f.lineNumber ? 'num' : 'str' },
                { value: invSafeCell(f.message), style: bs },
                { value: invSafeCell(f.suggestion || '—'), style: bs }
              ]
            });
          });
          anomalies.forEach(function(a) {
            const odd = (rIdx++) % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            rows.push({
              height: 23,
              cells: [
                { value: 'Avaya-Inventar', style: bs },
                { value: invSafeCell(a.statusLabel), style: invStatusStyle(a.status) },
                { value: invSafeCell(a.subTypeLabel), style: bs },
                { value: invSafeCell(a.name), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(a.scriptsSummary), style: bs },
                { value: invSafeCell((a.scriptLabelsList || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((a.sourceFiles || []).join(', ') || '—'), style: bs },
                { value: invSafeCell((a.lineNumbers || []).join(', ') || '—'), style: bs },
                { value: invSafeCell(a.details), style: bs },
                { value: invSafeCell(a.genesysTargetHint || '—'), style: bs }
              ]
            });
          });
        }
        sheets.push({
          name: 'Befunde & Auffälligkeiten', tabColorHex: 'DC2626', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      // 14. Fundstellen-Details (inkl. Quelldatei, Bedingungskontext, Wert & Genesys-Hinweis)
      (function() {
        const occs = bundle.occurrences || [];
        const w = [22, 22, 28, 14, 15, 24, 24, 22, 9, 18, 30, 22, 24, 50];
        const b = ohMakeBanner(
          w.length,
          'Fundstellen-Details (Skript · Quelldatei · Section · Zeile · Bedingung)' + titleSuffix,
          occs.length + ' exakte Vorkommen über ' + (bundle.scriptCount || 0) + ' geladene Skripte'
        );
        const rows = b.rows.slice();
        rows.push({
          height: 24,
          cells: ['Kategorie', 'Typ', 'Element / Name', 'Status', 'Skript-Nr.', 'Skript-Name', 'Quelldatei', 'Section / Bereich', 'Zeile', 'Befehl', 'Bedingungskontext', 'Extrahierter Wert', 'Genesys-Hinweis', 'Quelltext-Auszug (bereinigt)']
            .map(function(h) { return { value: h, style: OH_S.TABLE_HEADER }; })
        });
        if (!occs.length) {
          rows.push({ height: 24, cells: w.map(function(_, i) { return { value: i === 0 ? 'Keine Fundstellen vorhanden.' : '', style: OH_S.BODY_EVEN }; }) });
        } else {
          occs.forEach(function(occ, idx) {
            const odd = idx % 2 === 1;
            const bs = odd ? OH_S.BODY_ODD : OH_S.BODY_EVEN;
            rows.push({
              height: 21,
              cells: [
                { value: invSafeCell(occ.categoryLabel || ''), style: bs },
                { value: invSafeCell(occ.subTypeLabel || ''), style: bs },
                { value: invSafeCell(occ.itemName || ''), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(occ.statusLabel || ''), style: invStatusStyle(occ.status) },
                { value: invSafeCell(occ.scriptNumber || ''), style: odd ? OH_S.SCRIPT_ODD : OH_S.SCRIPT_EVEN },
                { value: invSafeCell(occ.scriptName || ''), style: bs },
                { value: invSafeCell(occ.fileName || ''), style: bs },
                { value: invSafeCell(occ.sectionName || ''), style: bs },
                { value: Number(occ.lineNumber || 0), style: odd ? OH_S.NUM_ODD : OH_S.NUM_EVEN, type: 'num' },
                { value: invSafeCell(occ.command || ''), style: bs },
                { value: invSafeCell(occ.conditionContext || '—'), style: bs },
                { value: invSafeCell(occ.extractedValue || '—'), style: bs },
                { value: invSafeCell(occ.genesysMappingHint || '—'), style: bs },
                { value: invSafeCell(occ.contextSnippet || ''), style: bs }
              ]
            });
          });
        }
        sheets.push({
          name: 'Fundstellen-Details', tabColorHex: '334155', colWidths: w, rows: rows, merges: b.merges,
          freezeRows: 4, autoFilterRef: 'A4:' + ohColLetter(w.length - 1) + Math.max(4, rows.length)
        });
      })();

      const files = {};
      files['[Content_Types].xml'] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets.map(function(_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
        '</Types>';
      files['_rels/.rels'] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
      files['xl/workbook.xml'] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        sheets.map(function(s, i) { return '<sheet name="' + ohXmlEsc(s.name.slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') +
        '</sheets></workbook>';
      files['xl/_rels/workbook.xml.rels'] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map(function(_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
        '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
      files['xl/styles.xml'] = OH_XL_STYLES_XML;
      sheets.forEach(function(s, i) { files['xl/worksheets/sheet' + (i + 1) + '.xml'] = ohRenderSheetXml(s); });
      return files;
    }

    function downloadInventoryXlsxFromBundle(bundle, filename) {
      if (!bundle) return;
      const files = invBuildXlsxFileMap(bundle);
      const zipBytes = ohBuildStoreZip(files);
      const blob = new Blob([zipBytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'Callflow-Inventar.xlsx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    }

    function downloadInventoryCsvFromBundle(bundle, mode, filename) {
      if (!bundle) return;
      const csvCell = function(v) {
        const s = String(v == null ? '' : v).replace(/\\r?\\n/g, ' ');
        return (s.includes(';') || s.includes('"') || s.includes(',')) ? ('"' + s.replace(/"/g, '""') + '"') : s;
      };
      const lines = [];
      if (mode === 'summary') {
        lines.push(['Kategorie', 'Typ', 'Element / Name', 'Status', 'Fundstellen', 'Skripte', 'Skript-Liste', 'Quelldateien', 'Sections', 'Zeilen', 'Schreiben', 'Lesen', 'Priorität', 'Timer (Sek.)', 'Endpunkt / Pfad', 'API-Version', 'Zeitplan', 'Initial- / Zuweisungswerte', 'DTMF-Optionen', 'Bedingungen', 'Common Module (>=3)', 'Genesys-Zielhinweis', 'Details / Kontext'].map(csvCell).join(';'));
        (bundle.items || []).forEach(function(i) {
          lines.push([
            i.categoryLabel, i.subTypeLabel, i.name, i.statusLabel, i.occurrenceCount, i.scriptCount,
            i.scriptsSummary, (i.sourceFiles || []).join(', '), (i.sections || []).join(', '), (i.lineNumbers || []).join(', '),
            i.writeCount != null ? i.writeCount : '', i.readCount != null ? i.readCount : '',
            i.priority != null ? i.priority : '', i.timerSeconds != null ? i.timerSeconds : '',
            i.endpointPath || '', i.apiVersion || '', i.scheduleSummary || '',
            (i.assignedValues || []).join(' | '), (i.dtmfOptions || []).join(' | '), (i.conditions || []).join(' | '),
            i.isCommonModuleCandidate ? 'Ja' : '', i.genesysTargetHint || '', i.details
          ].map(csvCell).join(';'));
        });
      } else if (mode === 'scripts') {
        lines.push(['Skript-Nr.', 'Skript-Name', 'Quelldatei', 'CDN-Alias', 'Einstiegs-DNIS', 'Organisation', 'Root-Set', 'Regeln', 'Zeilen', 'Sections', 'Eingehende Aufrufer', 'Ausgehende Ziele', 'Fehlende Ziele', 'Öffnungszeiten', 'Genesys-Migrationsaufwand', 'Archy-YAML', 'YAML-Status'].map(csvCell).join(';'));
        (bundle.scriptCatalog || []).forEach(function(s) {
          lines.push([
            s.scriptNumber, s.scriptName, s.fileName, s.cdnAlias || '', (s.entryDnisNumbers || []).join(', '),
            s.entryOrganizationName || '', s.isMaster ? 'Master (Root-Set)' : s.isInActiveRootSet ? 'Aktives Root-Set' : 'Verbunden',
            s.ruleCount, s.lineCount, (s.sections || []).join(', '),
            (s.incomingCallers || []).join(', '), (s.outgoingTargets || []).join(', '), (s.missingTargets || []).join(', '),
            s.scheduleSummary || '', s.genesysReadiness ? invFormatEffortLevel(s.genesysReadiness) : '', s.genesysArchyFilename || '',
            s.genesysYamlValid === undefined ? '' : s.genesysYamlValid ? 'Valide' : 'Fehlerhaft'
          ].map(csvCell).join(';'));
        });
      } else if (mode === 'folder') {
        lines.push(['Dateiname', 'Basisname', 'Relativer Pfad', 'Klassifikation', 'Status-Code', 'Konfidenz', 'Geladen', 'Analysetiefe', 'Aliase', 'CDN-Aliase', 'Einstiegshinweise', 'Referenziert von', 'Referenzarten', 'Mehrdeutig', 'Begründung / Nicht-Lade-Grund'].map(csvCell).join(';'));
        ((bundle.folderClassification && bundle.folderClassification.entries) || []).forEach(function(e) {
          lines.push([
            e.filename, e.baseName, e.relativePath, e.statusLabel || e.status, e.status, e.confidenceLabel || e.confidence || '',
            e.isLoaded ? 'Ja' : 'Nein', e.analysisDepth === 'parsed' ? 'Vollständig geparst' : 'Metadaten-Index',
            (e.aliases || []).join(', '), (e.cdnAliases || []).join(', '), (e.entryPointHints || []).join(', '),
            (e.referencedBy || []).join(', '), (e.referenceKinds || []).join(', '),
            e.isAmbiguous ? ('Ja (' + (e.ambiguousCandidates || []).join(', ') + ')') : 'Nein',
            e.notLoadedReason || e.classificationSource || ''
          ].map(csvCell).join(';'));
        });
      } else if (mode === 'genesys') {
        lines.push(['Bereich', 'Skript-Nr.', 'Skript-Name', 'Quelldatei', 'Migrationsaufwand / Zieltyp', 'Archy-YAML / Zielname', 'YAML-Status / Variable', 'Befunde / Boolean-Var', 'Aktionen / Section', 'Zeile', 'Gründe / Ausdruck'].map(csvCell).join(';'));
        ((bundle.genesysMigration && bundle.genesysMigration.scripts) || []).forEach(function(gs) {
          const yamlCol = gs.inQueueArchyFilename ? (gs.archyFilename + ' (+ ' + gs.inQueueArchyFilename + ')') : gs.archyFilename;
          const yamlStCol = (gs.yamlValid ? 'Valide' : ((gs.yamlErrorCount || 0) + ' Fehler')) + (gs.inQueueArchyFilename ? (' (In-Queue: ' + (gs.inQueueYamlValid === false ? ((gs.inQueueYamlErrorCount || 0) + ' Fehler') : 'Valide') + ')') : '');
          lines.push(['Genesys Skript-Migrationsaufwand', gs.scriptNumber, gs.scriptName, gs.fileName, invFormatEffortLevel(gs.readiness), yamlCol, yamlStCol, (gs.warningCount || 0) + ' Warnungen · ' + (gs.irFindingCount || 0) + ' IR', (gs.actionCount || 0) + ' Aktionen', '', (gs.readinessReasons || []).join(' | ')].map(csvCell).join(';'));
        });
        (bundle.holidayDbRecords || []).forEach(function(hl) {
          lines.push(['Holiday-DB', hl.scriptNumber, hl.scriptName, hl.fileName, (hl.lookupTargetLabel || hl.lookupTarget) + ' (' + (hl.statusLabel || hl.status) + ')', hl.targetName, hl.variableName, hl.booleanVarName, hl.section, hl.lineNumber, hl.originalExpression].map(csvCell).join(';'));
        });
      } else if (mode === 'findings') {
        lines.push(['Quelle', 'Schweregrad / Status', 'Code / Typ', 'Element / Kategorie', 'Skript-Nr.', 'Skript-Name', 'Quelldatei', 'Zeile', 'Beschreibung / Befund', 'Empfehlung / Kontext'].map(csvCell).join(';'));
        ((bundle.genesysMigration && bundle.genesysMigration.findings) || []).forEach(function(f) {
          lines.push([f.sourceLabel, f.severityLabel, f.code, f.category, f.scriptNumber, f.scriptName, f.fileName, f.lineNumber || '', f.message, f.suggestion || ''].map(csvCell).join(';'));
        });
        (bundle.items || []).filter(function(i) { return i.category === 'anomalies_references'; }).forEach(function(a) {
          lines.push(['Avaya-Inventar', a.statusLabel, a.subTypeLabel, a.name, a.scriptsSummary, (a.scriptLabelsList || []).join(', '), (a.sourceFiles || []).join(', '), (a.lineNumbers || []).join(', '), a.details, a.genesysTargetHint || ''].map(csvCell).join(';'));
        });
      } else {
        lines.push(['Kategorie', 'Typ', 'Element / Name', 'Status', 'Skript-Nr.', 'Skript-Name', 'Quelldatei', 'Section / Bereich', 'Zeile', 'Befehl', 'Bedingungskontext', 'Extrahierter Wert', 'Genesys-Hinweis', 'Quelltext-Auszug (bereinigt)'].map(csvCell).join(';'));
        (bundle.occurrences || []).forEach(function(o) {
          lines.push([o.categoryLabel, o.subTypeLabel, o.itemName, o.statusLabel, o.scriptNumber, o.scriptName, o.fileName || '', o.sectionName, o.lineNumber, o.command, o.conditionContext || '', o.extractedValue || '', o.genesysMappingHint || '', o.contextSnippet].map(csvCell).join(';'));
        });
      }
      const blob = new Blob(['\\uFEFF' + lines.join('\\r\\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'Callflow-Inventar.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    }

    function downloadInventoryJsonFromBundle(bundle, filename) {
      if (!bundle) return;
      // Re-hydrate item.occurrences cleanly from top-level bundle.occurrences so JSON matches Studio 1:1
      const occByItem = new Map();
      (bundle.occurrences || []).forEach(function(o) {
        if (!occByItem.has(o.itemId)) occByItem.set(o.itemId, []);
        occByItem.get(o.itemId).push(o);
      });
      const hydrated = Object.assign({}, bundle, {
        items: (bundle.items || []).map(function(it) {
          return Object.assign({}, it, { occurrences: occByItem.get(it.id) || it.occurrences || [] });
        })
      });
      const blob = new Blob([JSON.stringify(hydrated, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'Callflow-Inventar.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    }

    function buildOfflineProvisioningFilesFromAdminPrereq(adminPrereq, generatedAt) {
      if (!adminPrereq || !Array.isArray(adminPrereq.adminChecklist) || !adminPrereq.adminChecklist.length) {
        return { files: {}, artifactCount: 0, counts: null };
      }
      const PLACEHOLDERS = {
        DIVISION: '<TARGET_DIVISION>',
        QUEUE_ID: '<QUEUE_UUID>',
        INTEGRATION_ID: '<INTEGRATION_NAME_OR_ID>',
        CREDENTIAL_REF: '<SECRET_REF_IN_GENESYS_ADMIN>',
        TIMEZONE: '<IANA_TIMEZONE_E_G_EUROPE_BERLIN>',
        HOLIDAY_DATE: '<YYYY-MM-DD>',
        HOLIDAY_LABEL: '<HOLIDAY_LABEL_PLACEHOLDER>',
        LOOKUP_KEY: '<LOOKUP_KEY_PLACEHOLDER>',
        LOOKUP_VALUE: '<VALUE_PLACEHOLDER>',
        DEFAULT_INQUEUE_FLOW: '<DEFAULT_INQUEUE_CALL_FLOW>',
        EMERGENCY_FLOW: '<EMERGENCY_CALL_FLOW_NAME>',
        AUDIO_FILE_PATTERN: 'audio/<PROMPT_SLUG>.wav'
      };
      const toSlug = function(raw, fallback) {
        const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '');
        return cleaned || fallback || 'item';
      };
      const escCsv = function(raw) {
        const str = String(raw == null ? '' : raw);
        return /[",\\r\\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
      };
      const splitDa = function(raw) {
        const t = String(raw || '').trim();
        const idx = t.indexOf('/');
        if (idx > 0 && idx < t.length - 1) {
          return { category: t.slice(0, idx).trim(), actionName: t.slice(idx + 1).trim() };
        }
        return { category: '<DATA_ACTION_CATEGORY>', actionName: t || '<DATA_ACTION_NAME>' };
      };
      const defaultLanguage = (adminPrereq.defaultLanguage || 'de-de').trim() || 'de-de';
      const targetDivision = (adminPrereq.targetDivision || '').trim() || PLACEHOLDERS.DIVISION;
      const audioBindingMode = adminPrereq.audioBindingMode || 'tts_placeholder';
      const checklist = adminPrereq.adminChecklist;
      const baseHeader = {
        schemaVersion: '1.0',
        artifactKind: 'preparatory_provisioning_template',
        productionProvisioningReady: false,
        generatedAt: generatedAt || adminPrereq.generatedAt || '',
        disclaimer: 'Vorbereitende Provisioning-Vorlage (Template/Skeleton) aus statischer Avaya-Analyse. Keine direkte Produktivprovisionierung — alle <PLACEHOLDER>-Werte und Zielorg-IDs muessen vor dem Import gegen die Genesys-Cloud-Zielorganisation gepflegt und geprueft werden.'
      };
      const byType = function(t) { return checklist.filter(function(c) { return c && c.objectType === t; }); };
      const queueItems = byType('Queue');
      const skillItems = byType('Skill & Bullseye');
      const promptItems = byType('Audio Prompt');
      const scheduleGroupItems = byType('Schedule Group');
      const emergencyGroupItems = byType('Emergency Group');
      const dataActionItems = byType('Data Action');
      const dataTableItems = byType('Data Table');
      const inQueueItems = byType('In-Queue Call Flow');
      const commonModuleItems = byType('Common Module');
      const outFiles = {};
      const artifacts = [];

      if (promptItems.length > 0) {
        const p = 'provisioning/prompt-upload-manifest.json';
        outFiles[p] = JSON.stringify(Object.assign({}, baseHeader, {
          manifestType: 'prompt_upload_manifest',
          defaultLanguage: defaultLanguage,
          prompts: promptItems.map(function(item) {
            const slug = toSlug(item.name, 'prompt');
            return {
              promptSlug: item.name,
              avayaSourceNames: [item.name],
              languages: [defaultLanguage],
              audioBindingMode: audioBindingMode,
              audioFilePlaceholder: 'audio/' + slug + '.wav',
              ttsFallbackPlaceholder: 'Prompt: ' + item.name,
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              status: 'template_placeholder',
              actionNote: item.actionNote || ''
            };
          })
        }), null, 2);
        artifacts.push({ path: p, format: 'json', category: 'prompts', itemCount: promptItems.length, description: 'Maschinenlesbares Prompt-Upload-Manifest (Slugs, Sprachen, Audio-Dateipfad-Platzhalter)' });
      }
      if (queueItems.length > 0 || skillItems.length > 0 || inQueueItems.length > 0 || commonModuleItems.length > 0) {
        const p = 'provisioning/queues-skills-template.json';
        outFiles[p] = JSON.stringify(Object.assign({}, baseHeader, {
          templateType: 'queues_skills_skeleton',
          division: targetDivision,
          queues: queueItems.map(function(item) {
            const pf = [];
            if (targetDivision === PLACEHOLDERS.DIVISION) pf.push('division');
            pf.push('inQueueFlowRef');
            return {
              queueName: item.name,
              division: targetDivision,
              inQueueFlowRef: PLACEHOLDERS.DEFAULT_INQUEUE_FLOW,
              bullseyeEnabled: /bullseye/i.test(item.actionNote || ''),
              associatedSkills: [],
              supportsCallback: /callback/i.test(item.actionNote || ''),
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || '',
              placeholderFields: pf
            };
          }),
          skills: skillItems.map(function(item) {
            return {
              skillName: item.name,
              usedByQueues: [],
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || ''
            };
          }),
          inQueueCompanionFlows: inQueueItems.map(function(item) {
            return {
              flowName: item.name,
              archyFilename: item.name + '.yaml',
              flowType: 'inqueueCall',
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || ''
            };
          }),
          commonModules: commonModuleItems.map(function(item) {
            return {
              flowName: item.name,
              archyFilename: item.name + '.yaml',
              flowType: 'commonModule',
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || ''
            };
          })
        }), null, 2);
        artifacts.push({ path: p, format: 'json', category: 'queues_skills', itemCount: queueItems.length + skillItems.length + inQueueItems.length + commonModuleItems.length, description: 'Vorbereitendes Skeleton fuer ACD-Queues, Skills/Bullseye, In-Queue Begleit-Flows und Common Modules' });
      }
      if (scheduleGroupItems.length > 0 || emergencyGroupItems.length > 0) {
        const p = 'provisioning/schedules-emergency-template.json';
        outFiles[p] = JSON.stringify(Object.assign({}, baseHeader, {
          templateType: 'schedules_emergency_skeleton',
          division: targetDivision,
          scheduleGroups: scheduleGroupItems.map(function(item) {
            const slug = toSlug(item.name, 'ScheduleGroup');
            const pf = ['timezone', 'openSchedules', 'closedSchedules', 'holidaySchedules'];
            if (targetDivision === PLACEHOLDERS.DIVISION) pf.unshift('division');
            return {
              scheduleGroupName: item.name,
              division: targetDivision,
              timezone: PLACEHOLDERS.TIMEZONE,
              openSchedules: [slug + '_Open_Schedule'],
              closedSchedules: [slug + '_Closed_Schedule'],
              holidaySchedules: [slug + '_Holiday_Schedule'],
              avayaScheduleHints: [],
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || '',
              placeholderFields: pf
            };
          }),
          emergencyGroups: emergencyGroupItems.map(function(item) {
            const pf = ['emergencyCallFlowRef'];
            if (targetDivision === PLACEHOLDERS.DIVISION) pf.unshift('division');
            return {
              emergencyGroupName: item.name,
              division: targetDivision,
              enabledByDefault: false,
              emergencyCallFlowRef: PLACEHOLDERS.EMERGENCY_FLOW,
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || '',
              placeholderFields: pf
            };
          })
        }), null, 2);
        artifacts.push({ path: p, format: 'json', category: 'schedules_emergency', itemCount: scheduleGroupItems.length + emergencyGroupItems.length, description: 'Vorbereitendes Skeleton fuer Schedule Groups und Emergency Groups' });
      }
      if (dataActionItems.length > 0) {
        const p = 'provisioning/data-actions-template.json';
        outFiles[p] = JSON.stringify(Object.assign({}, baseHeader, {
          templateType: 'data_actions_skeleton',
          dataActions: dataActionItems.map(function(item) {
            const sp = splitDa(item.name);
            const isHoliday = /holiday|feiertag/i.test(sp.category) || /holiday|feiertag/i.test(sp.actionName);
            const isQueueObs = sp.category === 'Genesys_Cloud_Data_Actions' || /queue_observation|estimated_wait/i.test(sp.actionName);
            return {
              category: sp.category,
              actionName: sp.actionName,
              integrationPlaceholder: PLACEHOLDERS.INTEGRATION_ID,
              credentialPlaceholder: PLACEHOLDERS.CREDENTIAL_REF,
              failOpenRecommended: isHoliday,
              contractSkeleton: {
                inputProperties: isHoliday
                  ? [{ name: 'date', type: 'string', placeholder: PLACEHOLDERS.HOLIDAY_DATE }]
                  : isQueueObs
                    ? [{ name: 'queueId', type: 'string', placeholder: PLACEHOLDERS.QUEUE_ID }]
                    : [{ name: '<INPUT_PARAM_NAME>', type: 'string', placeholder: '<INPUT_VALUE_OR_EXPRESSION>' }],
                outputProperties: isHoliday
                  ? [{ name: 'isHoliday', type: 'boolean', placeholder: 'Flow.IsExternalHolidayToday' }]
                  : isQueueObs
                    ? [{ name: 'oOnQueueUsers', type: 'integer', placeholder: 'Task.OnQueueAgents' }]
                    : [{ name: '<OUTPUT_FIELD_NAME>', type: 'string', placeholder: '<FLOW_OR_TASK_VARIABLE>' }]
              },
              usedByScripts: Array.isArray(item.usedByScripts) ? item.usedByScripts.slice() : [],
              requiredBeforePublish: Boolean(item.requiredBeforePublish),
              actionNote: item.actionNote || '',
              securityNote: 'Keine Zugangsdaten/API-Keys im Flow oder Template hinterlegen — Authentifizierung ausschliesslich ueber Genesys Cloud Integration Credentials.',
              placeholderFields: ['integrationPlaceholder', 'credentialPlaceholder']
            };
          })
        }), null, 2);
        artifacts.push({ path: p, format: 'json', category: 'data_actions', itemCount: dataActionItems.length, description: 'Vorbereitendes Data-Action-Contract-Skeleton (ohne Secrets, mit Integrations-Platzhaltern)' });
      }
      const usedDtSlugs = {};
      dataTableItems.forEach(function(item) {
        let dtSlug = toSlug(item.name, 'DataTable');
        let n = 2;
        while (usedDtSlugs[dtSlug.toLowerCase()]) {
          dtSlug = toSlug(item.name, 'DataTable') + '_' + n;
          n += 1;
        }
        usedDtSlugs[dtSlug.toLowerCase()] = true;
        const isHoliday = /holiday|feiertag/i.test(item.name) || /feiertag/i.test(item.actionNote || '');
        const rows = isHoliday
          ? [
              ['key', 'is_holiday', 'description', 'avaya_source_variable'],
              [PLACEHOLDERS.HOLIDAY_DATE, 'true', PLACEHOLDERS.HOLIDAY_LABEL, '<AVAYA_HOLIDAY_VAR>']
            ]
          : [
              ['key', 'value', 'notes'],
              [PLACEHOLDERS.LOOKUP_KEY, PLACEHOLDERS.LOOKUP_VALUE, 'Template-Eintrag — vor Genesys Data-Table-Import durch produktive Werte ersetzen']
            ];
        const p = 'provisioning/data-tables/' + dtSlug + '.template.csv';
        outFiles[p] = rows.map(function(r) { return r.map(escCsv).join(','); }).join('\\n');
        artifacts.push({ path: p, format: 'csv', category: 'data_table_csv', itemCount: 1, description: 'Data-Table-CSV-Vorlage fuer "' + item.name + '"' });
      });

      const counts = {
        totalArtifacts: artifacts.length > 0 ? artifacts.length + 1 : 0,
        queues: queueItems.length,
        skills: skillItems.length,
        prompts: promptItems.length,
        scheduleGroups: scheduleGroupItems.length,
        emergencyGroups: emergencyGroupItems.length,
        dataActions: dataActionItems.length,
        dataTables: dataTableItems.length,
        inQueueFlows: inQueueItems.length,
        commonModules: commonModuleItems.length
      };
      if (artifacts.length > 0) {
        outFiles['provisioning/provisioning-manifest.json'] = JSON.stringify(Object.assign({}, baseHeader, {
          manifestType: 'admin_provisioning_bundle_index',
          sourceMode: adminPrereq.mode || 'strict-review',
          defaultLanguage: defaultLanguage,
          targetDivision: targetDivision,
          audioBindingMode: audioBindingMode,
          placeholders: PLACEHOLDERS,
          counts: counts,
          artifacts: [
            { path: 'provisioning/provisioning-manifest.json', format: 'json', category: 'manifest', itemCount: artifacts.length, description: 'Index aller erzeugten vorbereitenden Admin-Provisioning-Vorlagen' }
          ].concat(artifacts)
        }), null, 2);
      }
      return { files: outFiles, artifactCount: counts.totalArtifacts, counts: counts };
    }

    function buildOfflineUatAndReportingFilesFromScripts(scripts, generatedAt) {
      const parsedIrs = [];
      (scripts || []).forEach(function(s) {
        if (!s) return;
        let ir = s.flowIR || null;
        if (!ir && s.flowIrJson) {
          try { ir = JSON.parse(s.flowIrJson); } catch (e) { ir = null; }
        }
        if (ir && ir.meta && Array.isArray(ir.nodes)) parsedIrs.push(ir);
      });
      if (!parsedIrs.length) {
        return { files: {}, counts: { totalFlows: 0, totalUatPaths: 0, genericFallbackPaths: 0, pathsWithFindings: 0, milestoneHintCount: 0, outcomeHintCount: 0 } };
      }
      const PLACEHOLDERS = {
        MILESTONE_KPI_NAME: '<BUSINESS_MILESTONE_NAME_TBD>',
        OUTCOME_KPI_NAME: '<BUSINESS_OUTCOME_NAME_TBD>',
        OUTCOME_VALUE: '<SUCCESS_OR_FAILURE_PER_KPI_SPEC>'
      };
      const UNCERTAIN_CODES = {
        DUMMY_CONDITION: true,
        MISSING_CONDITION_SOURCE: true,
        SWITCH_WITHOUT_SOURCE: true,
        UNRESOLVED_TRANSFER_TARGET: true,
        UNSTRUCTURED_GOTO_CYCLE: true,
        EMPTY_BRANCH: true
      };
      const toSlug = function(raw, fallback) {
        const c = String(raw || '').trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
        return c || fallback || 'Flow';
      };
      const escCsv = function(raw) {
        const str = String(raw == null ? '' : raw);
        return /[",\\r\\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
      };
      const matrices = [];
      const reportingPlans = [];
      const csvRows = [[
        'path_id', 'flow_id', 'source_script', 'target_flow_type', 'trigger',
        'conditions_and_inputs', 'expected_outcome_kind', 'expected_target',
        'expected_outcome_summary', 'relevant_findings', 'generic_technical_fallback', 'test_status'
      ]];

      parsedIrs.forEach(function(ir) {
        const flowId = (ir.meta && ir.meta.flowId) || 'Flow';
        const flowSlug = toSlug(flowId, 'Flow');
        const sourceScript = (ir.meta && ir.meta.sourceScript) || flowId;
        const targetFlowType = (ir.meta && ir.meta.targetFlowType) || 'inboundCall';
        const nodeById = {};
        (ir.nodes || []).forEach(function(n) { nodeById[n.id] = n; });
        const outById = {};
        (ir.transitions || []).forEach(function(tr) {
          if (!outById[tr.from]) outById[tr.from] = [];
          outById[tr.from].push(tr);
        });
        const findingsByNode = {};
        const globalFindings = [];
        (ir.findings || []).forEach(function(f) {
          if (f.nodeId) {
            if (!findingsByNode[f.nodeId]) findingsByNode[f.nodeId] = [];
            findingsByNode[f.nodeId].push(f);
          } else if (f.severity === 'ERROR' || f.requiresBusinessReview) {
            globalFindings.push(f);
          }
        });
        const entryNode = nodeById[ir.meta.entryNodeId] || (ir.nodes || []).find(function(n) { return n.kind === 'entry'; }) || ir.nodes[0];
        const trigger = (targetFlowType === 'commonModule' ? 'Common Module Aufruf (' : targetFlowType === 'inqueueCall' ? 'In-Queue Call Entry (' : 'Inbound Call Entry (') + ((entryNode && entryNode.name) || 'Entry') + ')';
        const maxPaths = 64;
        const paths = [];
        let truncated = false;

        const describeCond = function(node, tr) {
          const t = tr.type;
          if (t === 'unconditional' || t === 'terminal') return null;
          if (node.kind === 'decision') {
            const expr = (node.condition && (node.condition.expr || node.condition.sourceExpr)) || node.name;
            return { nodeId: node.id, nodeKind: node.kind, nodeName: node.name, transitionType: t, expression: expr, expectedBranch: (t === 'whenTrue' ? 'Bedingung erfuellt (Yes): ' : 'Bedingung nicht erfuellt (No): ') + expr };
          }
          if (node.kind === 'switch') {
            const expr = (node.expression && node.expression.expr) || (node.parameters && node.parameters.variable) || node.name;
            return { nodeId: node.id, nodeKind: node.kind, nodeName: node.name, transitionType: t, expression: expr, matchValue: tr.matchValue, expectedBranch: t === 'case' ? ('Switch (' + expr + ') == "' + (tr.matchValue || '') + '"') : ('Switch (' + expr + ') -> Default-Zweig') };
          }
          if (node.kind === 'scheduleCheck') {
            const sg = (node.parameters && node.parameters.scheduleGroup) || node.name;
            const st = t === 'open' ? 'Open (Geoeffnet)' : t === 'holiday' ? 'Holiday (Feiertag)' : 'Closed (Geschlossen)';
            return { nodeId: node.id, nodeKind: node.kind, nodeName: node.name, transitionType: t, expression: sg, expectedBranch: 'Schedule Group "' + sg + '": ' + st };
          }
          if (node.kind === 'collectInput') {
            const v = (node.parameters && node.parameters.targetVariable) || 'collectedDigits';
            const st = t === 'success' ? 'Gueltige Eingabe (Success)' : t === 'timeout' ? 'Keine Eingabe (Timeout)' : 'Ungueltige Eingabe (NoMatch/Failure)';
            return { nodeId: node.id, nodeKind: node.kind, nodeName: node.name, transitionType: t, expression: v, expectedBranch: 'DTMF-Eingabe (' + v + '): ' + st };
          }
          if (node.kind === 'dataAction') {
            const act = (node.integration && node.integration.targetAction) || node.name;
            return { nodeId: node.id, nodeKind: node.kind, nodeName: node.name, transitionType: t, expression: act, expectedBranch: 'Data Action "' + act + '": ' + t };
          }
          return { nodeId: node.id, nodeKind: node.kind, nodeName: node.name, transitionType: t, expectedBranch: node.name + ': ' + t };
        };

        const finalize = function(nodeIds, conds, forcedLoop) {
          if (paths.length >= maxPaths) { truncated = true; return; }
          const eff = nodeIds.map(function(id) { return nodeById[id]; }).filter(function(n) { return n && n.kind !== 'entry' && n.kind !== 'terminal'; });
          const last = eff[eff.length - 1];
          let kind = 'openEnd';
          let target = last ? last.name : 'Unbekannter Endpunkt';
          let summary = 'Pfad endet technisch offen';
          let uncertain = false;
          if (forcedLoop) {
            kind = 'loopTruncated';
            summary = 'Zyklus-/Schleifen-Ruecksprung begrenzt';
            uncertain = true;
          } else if (last && last.kind === 'transfer') {
            kind = last.actionType === 'transferToNumber' ? 'transferToNumber' : last.actionType === 'transferToVoicemail' ? 'transferToVoicemail' : 'transferToAcd';
            target = (last.parameters && last.parameters.target) || last.name;
            summary = 'Transfer (' + kind + ') -> "' + target + '"';
            if (last.resolvedTargetType === 'unresolved') uncertain = true;
          } else if (last && last.kind === 'disconnect') {
            kind = 'disconnect';
            target = 'Disconnect (' + ((last.parameters && last.parameters.reason) || 'normal') + ')';
            summary = 'Anruf beenden (' + target + ')';
          } else if (last && last.kind === 'action' && last.actionType === 'createCallback') {
            kind = 'createCallback';
            target = (last.parameters && last.parameters.target) || last.name;
            summary = 'Callback -> "' + target + '"';
          } else if (last && last.kind === 'invokeCommonModule') {
            kind = 'invokeCommonModule';
            target = (last.parameters && last.parameters.moduleName) || last.name;
            summary = 'Common Module -> "' + target + '"';
          } else if (last && last.kind === 'invokeSubflow') {
            kind = 'invokeSubflow';
            target = (last.parameters && last.parameters.target) || last.name;
            summary = 'Subflow -> "' + target + '"';
          } else if (targetFlowType === 'commonModule') {
            kind = 'endTask';
            target = 'Return (' + flowId + ')';
            summary = 'Common Module Return (endTask)';
          } else {
            uncertain = true;
          }
          const fCodesMap = {};
          const fList = [];
          nodeIds.forEach(function(nid) {
            (findingsByNode[nid] || []).forEach(function(f) {
              if (!fCodesMap[f.code]) { fCodesMap[f.code] = true; fList.push({ code: f.code, severity: f.severity, message: f.message, nodeId: f.nodeId }); }
              if (UNCERTAIN_CODES[f.code]) uncertain = true;
            });
          });
          globalFindings.forEach(function(gf) {
            if (!fCodesMap[gf.code]) { fCodesMap[gf.code] = true; fList.push({ code: gf.code, severity: gf.severity, message: gf.message }); }
            if (UNCERTAIN_CODES[gf.code]) uncertain = true;
          });
          const fCodes = Object.keys(fCodesMap);
          const condSummary = conds.length ? conds.map(function(c) { return c.expectedBranch; }).join(' ; ') : 'Direkter Standardpfad ohne Verzweigung (generischer technischer Smoke-Test)';
          const idxStr = String(paths.length + 1).padStart(2, '0');
          const tc = {
            pathId: 'UAT-' + flowSlug + '-' + idxStr,
            flowId: flowId,
            sourceScript: sourceScript,
            targetFlowType: targetFlowType,
            trigger: trigger,
            entryNodeId: (entryNode && entryNode.id) || 'entry',
            conditionsAndInputs: conds,
            conditionsSummary: condSummary,
            traversedNodeIds: nodeIds.slice(),
            expectedOutcomeKind: kind,
            expectedTarget: target,
            expectedOutcomeSummary: summary,
            relevantFindingCodes: fCodes,
            relevantFindings: fList,
            isGenericTechnicalFallback: uncertain,
            testStatus: (uncertain || fList.some(function(x) { return x.severity === 'ERROR'; })) ? 'requires_finding_clarification' : 'ready_for_uat_review'
          };
          paths.push(tc);
          csvRows.push([
            tc.pathId, tc.flowId, tc.sourceScript, tc.targetFlowType, tc.trigger,
            tc.conditionsSummary, tc.expectedOutcomeKind, tc.expectedTarget,
            tc.expectedOutcomeSummary, tc.relevantFindingCodes.join(' | '),
            tc.isGenericTechnicalFallback ? 'true' : 'false', tc.testStatus
          ]);
        };

        const dfs = function(curId, visited, pNodes, conds, depth) {
          if (paths.length >= maxPaths) { truncated = true; return; }
          const node = nodeById[curId];
          if (!node) { finalize(pNodes, conds, false); return; }
          if (depth > 80) { finalize(pNodes, conds, true); return; }
          const nextNodes = pNodes.concat([curId]);
          const outs = outById[curId] || [];
          if (node.kind === 'terminal' || node.terminal || !outs.length) {
            finalize(nextNodes, conds, false);
            return;
          }
          const nextVisited = Object.assign({}, visited);
          nextVisited[curId] = true;
          outs.forEach(function(tr) {
            if (paths.length >= maxPaths) { truncated = true; return; }
            const cs = describeCond(node, tr);
            const nextConds = cs ? conds.concat([cs]) : conds;
            if (nextVisited[tr.to]) { finalize(nextNodes, nextConds, true); return; }
            dfs(tr.to, nextVisited, nextNodes, nextConds, depth + 1);
          });
        };
        if (entryNode) dfs(entryNode.id, {}, [], [], 0); else finalize([], [], false);

        matrices.push({
          schemaVersion: '1.0',
          artifactKind: 'flowir_uat_path_matrix',
          flowId: flowId,
          sourceScript: sourceScript,
          targetFlowType: targetFlowType,
          maxPathsLimit: maxPaths,
          truncatedByPathLimit: truncated,
          totalPaths: paths.length,
          genericFallbackCount: paths.filter(function(p) { return p.isGenericTechnicalFallback; }).length,
          pathsWithFindingsCount: paths.filter(function(p) { return p.relevantFindings.length > 0; }).length,
          paths: paths
        });

        const milestoneHints = [];
        const outcomeHints = [];
        (ir.nodes || []).forEach(function(n, idx) {
          if (n.kind === 'entry' || n.kind === 'scheduleCheck' || n.kind === 'collectInput' || n.kind === 'dataAction' || n.kind === 'transfer') {
            milestoneHints.push({
              milestoneSlug: 'MS_' + flowSlug + '_' + toSlug(n.kind, 'Node') + '_' + (idx + 1),
              archyAction: 'addFlowMilestone',
              optionalPreparatoryHint: true,
              anchorNodeId: n.id,
              anchorNodeKind: n.kind,
              anchorNodeName: n.name,
              placement: (n.kind === 'scheduleCheck' || n.kind === 'transfer') ? 'before_node' : 'after_node',
              kpiPlaceholder: PLACEHOLDERS.MILESTONE_KPI_NAME
            });
          }
          if (n.kind === 'transfer' || n.kind === 'disconnect' || (n.kind === 'action' && n.actionType === 'createCallback')) {
            outcomeHints.push({
              outcomeSlug: 'OUT_' + flowSlug + '_' + toSlug(n.actionType || n.kind, 'Exit') + '_' + (idx + 1),
              archyAction: 'setFlowOutcome',
              optionalPreparatoryHint: true,
              terminalNodeId: n.id,
              terminalNodeName: n.name,
              expectedOutcomeKind: n.actionType || n.kind,
              suggestedValuePlaceholder: PLACEHOLDERS.OUTCOME_VALUE,
              kpiPlaceholder: PLACEHOLDERS.OUTCOME_KPI_NAME
            });
          }
        });
        reportingPlans.push({
          schemaVersion: '1.0',
          artifactKind: 'optional_preparatory_reporting_hints',
          productionKpiConfigured: false,
          autoEmittedInArchyYaml: false,
          flowId: flowId,
          sourceScript: sourceScript,
          targetFlowType: targetFlowType,
          supportedInTargetFlowType: targetFlowType === 'inboundCall',
          milestoneHints: milestoneHints,
          outcomeHints: outcomeHints
        });
      });

      const counts = {
        totalFlows: matrices.length,
        totalUatPaths: matrices.reduce(function(a, m) { return a + m.totalPaths; }, 0),
        genericFallbackPaths: matrices.reduce(function(a, m) { return a + m.genericFallbackCount; }, 0),
        pathsWithFindings: matrices.reduce(function(a, m) { return a + m.pathsWithFindingsCount; }, 0),
        milestoneHintCount: reportingPlans.reduce(function(a, r) { return a + r.milestoneHints.length; }, 0),
        outcomeHintCount: reportingPlans.reduce(function(a, r) { return a + r.outcomeHints.length; }, 0)
      };
      const outFiles = {};
      outFiles['uat-reporting/uat-path-matrix.json'] = JSON.stringify({
        schemaVersion: '1.0',
        artifactKind: 'workspace_flowir_uat_path_matrix',
        generatedAt: generatedAt || '',
        optionalPreparatoryOnly: true,
        counts: { totalFlows: counts.totalFlows, totalUatPaths: counts.totalUatPaths, genericFallbackPaths: counts.genericFallbackPaths, pathsWithFindings: counts.pathsWithFindings },
        flows: matrices
      }, null, 2);
      outFiles['uat-reporting/uat-path-matrix.csv'] = csvRows.map(function(r) { return r.map(escCsv).join(','); }).join('\\n');
      outFiles['uat-reporting/reporting-instrumentation-hints.json'] = JSON.stringify({
        schemaVersion: '1.0',
        artifactKind: 'workspace_optional_reporting_hints',
        generatedAt: generatedAt || '',
        productionKpiConfigured: false,
        autoEmittedInArchyYaml: false,
        placeholders: PLACEHOLDERS,
        counts: { totalFlows: counts.totalFlows, milestoneHintCount: counts.milestoneHintCount, outcomeHintCount: counts.outcomeHintCount },
        flows: reportingPlans
      }, null, 2);
      return { files: outFiles, counts: counts };
    }

    function downloadGenesysAllYamlsZipFromProfile(profileData, filename) {
      if (!profileData || !Array.isArray(profileData.scripts) || !profileData.scripts.length) return;
      const files = {};
      const usedNames = new Set();
      let inQueueCompanionCount = 0;
      const invFormatFlowTypeLabel = function(ft) {
        if (ft === 'commonModule') return 'Common Module Flow';
        if (ft === 'inqueueCall') return 'In-Queue Call Flow';
        return 'Inbound Call Flow';
      };
      profileData.scripts.forEach(function(s) {
        let baseName = s.cleanName || s.scriptNumber || 'flow';
        let counter = 2;
        while (usedNames.has(baseName.toLowerCase())) {
          baseName = (s.cleanName || 'flow') + '_' + counter;
          counter += 1;
        }
        usedNames.add(baseName.toLowerCase());
        files['archy-flows/' + baseName + '.yaml'] = s.archyYaml || '';
        if (s.inQueueArchyYaml) {
          files['archy-flows/' + baseName + '_InQueue.yaml'] = s.inQueueArchyYaml;
          inQueueCompanionCount += 1;
        } else if (s.inQueueArchyFilename) {
          inQueueCompanionCount += 1;
        }
        if (s.flowIrJson) {
          files['migration-graphs/' + baseName + '.graph.json'] = '{"flowIR":' + s.flowIrJson + '}';
        } else if (s.flowIR) {
          files['migration-graphs/' + baseName + '.graph.json'] = JSON.stringify({ flowIR: s.flowIR }, null, 2);
        }
      });
      const sum = profileData.summary || {};
      const adminPrereq = profileData.adminPrerequisites || null;
      const offlineProvisioning = buildOfflineProvisioningFilesFromAdminPrereq(adminPrereq, profileData.generatedAt || '');
      const offlineUatReporting = buildOfflineUatAndReportingFilesFromScripts(profileData.scripts, profileData.generatedAt || '');
      const projOv = profileData.projectOverrides || null;
      const manualEditCount = profileData.scripts.filter(function(s) { return Boolean(s && s.isManuallyEditedYaml); }).length;
      const flowTypeOvCount = profileData.scripts.filter(function(s) { return Boolean(s && s.flowTypeOverridden); }).length;
      const targetOvCount = projOv && projOv.targetClassificationOverrides ? Object.keys(projOv.targetClassificationOverrides).length : 0;
      const holidayVarOvCount = projOv && projOv.holidayMappingOverrides && projOv.holidayMappingOverrides.variableMappings
        ? Object.keys(projOv.holidayMappingOverrides.variableMappings).length
        : 0;
      const hasAnyOverrides = manualEditCount > 0 || flowTypeOvCount > 0 || targetOvCount > 0 || holidayVarOvCount > 0;
      const readme = [
        '# Genesys Cloud Architect (Archy YAML) Migrations-Paket',
        '',
        '- **Profil:** ' + (profileData.modeLabel || profileData.profileKey || ''),
        '- **Erzeugt am:** ' + (profileData.generatedAt || ''),
        '- **Gesamt-Migrationsaufwand:** ' + invFormatEffortLevel(profileData.overallReadiness || 'LOW'),
        '- **Skripte gesamt:** ' + (sum.totalScripts || profileData.scripts.length) +
          ' (Gering: ' + (sum.lowCount || 0) + ' · Mittel: ' + (sum.mediumCount || 0) + ' · Hoch: ' + (sum.highCount || 0) + ')',
        '- **Common Module Kandidaten (>= 3 Aufrufe):** ' + (sum.commonModuleCount || 0),
        '- **In-Queue Begleit-Flows (\`*_InQueue.yaml\`):** ' + inQueueCompanionCount,
        '- **Bereinigte Dead Paths (nach terminalen Aktionen):** ' + (sum.totalPrunedDeadPaths || 0),
        '- **Normalisierte Rufnummern-/CDN-Ziele:** ' + (sum.totalNormalizedTargets || 0),
        '- **Warnungen:** ' + (sum.totalWarnings || 0) + ' (Rückwärts-GOTO: ' + (sum.backwardGotoScripts || 0) + ' · Multi-Skillset: ' + (sum.multiSkillsetScripts || 0) + ' · Broken Links: ' + (sum.brokenLinks || 0) + ')',
        '- **Archy-YAML-Validierung:** ' + (sum.yamlValidScriptCount || 0) + '/' + (sum.totalScripts || profileData.scripts.length) +
          ' valide (' + (sum.yamlErrorCount || 0) + ' Schema-Fehler)'
      ];
      if (hasAnyOverrides) {
        readme.push('- **Manuelle Projekt-Overrides:** \`project-overrides.json\` (Manuell bearbeitete YAMLs: ' + manualEditCount + ' · Flow-Typ-Overrides: ' + flowTypeOvCount + ' · Target-Overrides: ' + targetOvCount + ' · Holiday-Variablen-Overrides: ' + holidayVarOvCount + ')');
      }
      if (adminPrereq) {
        const ac = adminPrereq.counts || {};
        readme.push('- **Admin-Voraussetzungen:** \`admin-prerequisites.json\` (' + (ac.adminObjects || (adminPrereq.adminChecklist ? adminPrereq.adminChecklist.length : 0)) + ' Admin-Objekte · ' + (ac.totalDetected || (adminPrereq.detectedPatterns ? adminPrereq.detectedPatterns.length : 0)) + ' erkannte Architektur-Muster)');
      }
      if (offlineProvisioning.artifactCount > 0 && offlineProvisioning.counts) {
        const pc = offlineProvisioning.counts;
        readme.push('- **Admin-Provisioning-Vorlagen (vorbereitend):** \`provisioning/provisioning-manifest.json\` (' + pc.totalArtifacts + ' Dateien · Queues: ' + pc.queues + ' · Skills: ' + pc.skills + ' · Prompts: ' + pc.prompts + ' · Schedules/Emergency: ' + (pc.scheduleGroups + pc.emergencyGroups) + ' · Data Actions: ' + pc.dataActions + ' · Data Tables CSV: ' + pc.dataTables + ')');
      }
      if (offlineUatReporting.counts.totalFlows > 0) {
        const uc = offlineUatReporting.counts;
        readme.push('- **UAT-Pfadmatrix & optionale Reporting-Hinweise:** \`uat-reporting/uat-path-matrix.csv\`, \`uat-reporting/uat-path-matrix.json\`, \`uat-reporting/reporting-instrumentation-hints.json\` (' + uc.totalUatPaths + ' UAT-Pfade · ' + uc.genericFallbackPaths + ' generische technische Fallbacks · ' + uc.milestoneHintCount + ' Milestone-Hinweise · ' + uc.outcomeHintCount + ' Outcome-Hinweise)');
      }
      readme.push('');
      readme.push('| Avaya Datei | Ziel-Flow-Typ | Archy YAML | In-Queue Begleit-Flow | Migrations-Graph (IR) | Migrationsaufwand | YAML-Status | Branches | Dead Paths | Gründe |');
      readme.push('| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- |');
      profileData.scripts.forEach(function(s) {
        const totalErrs = s.yamlErrorCount || 0;
        const baseYSt = (s.yamlValid && totalErrs === 0) ? 'Valide' : (totalErrs + ' Fehler');
        const ySt = s.isManuallyEditedYaml ? (baseYSt + ' (**Manuell bearbeitet**)') : baseYSt;
        const baseFlowTypeLabel = invFormatFlowTypeLabel(s.targetFlowType);
        const flowTypeLabel = s.flowTypeOverridden ? (baseFlowTypeLabel + ' (Override)') : baseFlowTypeLabel;
        const inqSt = s.inQueueArchyFilename
          ? ('\`archy-flows/' + s.inQueueArchyFilename + '\` (' + (s.inQueueYamlValid === false ? ((s.inQueueYamlErrorCount || 0) + ' Fehler') : 'Valide') + ')')
          : '—';
        const branchesCell = s.branchNodeCount != null ? String(s.branchNodeCount) : '—';
        const deadPathsCell = s.prunedDeadPathCount != null ? String(s.prunedDeadPathCount) : '—';
        readme.push('| \`' + (s.fileName || '') + '\` | ' + flowTypeLabel + ' | \`archy-flows/' + (s.archyFilename || '') + '\` | ' + inqSt + ' | \`migration-graphs/' + (s.cleanName || '') + '.graph.json\` | **' + invFormatEffortLevel(s.readiness || 'LOW') + '** | ' + ySt + ' | ' + branchesCell + ' | ' + deadPathsCell + ' | ' + ((s.readinessReasons || []).join('; ')) + ' |');
      });
      files['README.md'] = readme.join('\\n');
      if (profileData.masterGenesysMermaid) {
        files['genesys-overview.mmd'] = profileData.masterGenesysMermaid;
      }
      if (adminPrereq) {
        files['admin-prerequisites.json'] = JSON.stringify(adminPrereq, null, 2);
      }
      Object.keys(offlineProvisioning.files).forEach(function(relPath) {
        files[relPath] = offlineProvisioning.files[relPath];
      });
      Object.keys(offlineUatReporting.files).forEach(function(relPath) {
        files[relPath] = offlineUatReporting.files[relPath];
      });
      if (hasAnyOverrides && projOv) {
        files['project-overrides.json'] = JSON.stringify({
          schemaVersion: '1.0',
          generatedAt: profileData.generatedAt || '',
          overrides: projOv,
        }, null, 2);
      }
      const zipBytes = ohBuildStoreZip(files);
      const blob = new Blob([zipBytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'genesys-archy-flows.zip';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    }
  `;
}

