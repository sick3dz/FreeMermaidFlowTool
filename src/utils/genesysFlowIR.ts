/**
 * KANONISCHES FLOW-IR v1.2 (Single Source of Truth: Avaya -> IR -> Avaya / Genesys)
 *
 * 100 % Offline & In-Memory. Verändert keinerlei Avaya-Parser oder Avaya-Audit-Dateien.
 *
 * Architektur:
 *  1. Avaya-Skripte (Read-Only) -> Neutrale FlowIR v1.2 (meta, variables, tasks, nodes, transitions, dependencies, findings, renderingHints)
 *  2. validateIR(ir) -> Harte Graph-Integrität + verbindliche Findings-Codes
 *  3. Dual-Renderer auf Basis derselben IR:
 *       - renderAvayaView(ir)   (modus = "avaya")
 *       - renderGenesysView(ir) (modus = "genesys")
 */
import type {
  MigrationFlowGraph,
  MigrationStep,
  MigrationTaskGraph,
  MigrationVariableDataType,
} from './genesysMigrationGraph';
import {
  isHardcodedApiSecretAssignment,
  redactTextWithSecretLiterals,
} from './flixcheckSpec';
import {
  AudioBindingMode,
  BackwardGotoLoopClass,
  COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS,
  DEFAULT_ARCHY_LANGUAGE,
  DEFAULT_AUDIO_BINDING_MODE,
  DEFAULT_COUNTRY_CALLING_CODE,
  FINDING_CODES,
  FlowIRFindingCode,
  GenesysTargetFlowType,
  PriorityMappingMode,
  PriorityMappingPolicy,
  TargetClassificationOverrideKind,
  normalizeAvayaLanguageCode,
  normalizeCountryCallingCode,
} from './genesysArchyRules';

export type {
  AudioBindingMode,
  BackwardGotoLoopClass,
  FlowIRFindingCode,
  PriorityMappingMode,
  PriorityMappingPolicy,
  TargetClassificationOverrideKind,
};
export {
  DEFAULT_ARCHY_LANGUAGE,
  DEFAULT_AUDIO_BINDING_MODE,
  DEFAULT_COUNTRY_CALLING_CODE,
  FINDING_CODES,
  normalizeAvayaLanguageCode,
  normalizeCountryCallingCode,
};

// ============================================================================
// FLOW-IR v1.1 SCHEMA-TYPEN
// ============================================================================

export interface FlowIRSourceTrace {
  script: string;
  section?: string;
  lineStart: number;
  lineEnd: number;
}

export type FlowIRVariableScope = 'flow' | 'task';
export type FlowIRVariableCategory = 'flow' | 'task' | 'participant' | 'metadata';
export type FlowIRVariableType = 'string' | 'integer' | 'boolean';

export type FlowIRVariableProvenance =
  | 'avaya_assigned'
  | 'avaya_literal'
  | 'system_context'
  | 'resolved_external_lookup'
  | 'unproven'
  | 'stub_synthesized';

export interface FlowIRVariable {
  id: string;
  /** Strikt scope-freier Rohname (ohne "Flow." / "Task."). */
  name: string;
  scope: FlowIRVariableScope;
  category: FlowIRVariableCategory;
  owner?: string;
  type: FlowIRVariableType;
  initialValue: string | number | boolean;
  source: {
    origin: 'avaya' | 'derived' | 'system';
    originalName: string;
  };
  /** v1.1-Herkunftsklassifizierung fuer ehrliche Migration ohne erfundene Quellen. */
  provenance?: FlowIRVariableProvenance;
  /** Optionaler Hinweis, wenn ein Task-Name zugunsten einer vorhandenen Flow-Variable vereinheitlicht wurde. */
  compatibilityScopeAlias?: string;
  sourceTrace: FlowIRSourceTrace;
  derivedFrom?: string;
  usedByNodes: string[];
  isInput?: boolean;
  isOutput?: boolean;
}

export type FlowIRNodeKind =
  | 'entry'
  | 'action'
  | 'decision'
  | 'switch'
  | 'collectInput'
  | 'transfer'
  | 'disconnect'
  | 'invokeSubflow'
  | 'invokeCommonModule'
  | 'dataAction'
  | 'scheduleCheck'
  | 'terminal';

export type FlowIRTransferTargetType =
  | 'queue'
  | 'user'
  | 'externalNumber'
  | 'extension'
  | 'flow'
  | 'unresolved';

export interface FlowIRIntegrationSpec {
  type: 'dbLookup' | 'webservice' | 'api';
  sourceSystem: 'avaya';
  targetAction: string;
  category?: string;
}

export interface FlowIRInputBinding {
  name: string;
  /** Scope-freier Ausdruck in der IR (z. B. "callerId" oder "Call.Ani"). */
  expr: string;
}

export interface FlowIROutputBinding {
  name: string;
  /** Scope-freier Zielvariablenname in der IR (z. B. "customerStatus"). */
  targetVariable: string;
}

export interface FlowIRErrorHandling {
  onError?: string;
  onTimeout?: string;
}

export type FlowIRTerminalityEvidence =
  | 'proven_source'
  | 'explicit_command'
  | 'resolved_business_policy'
  | 'unproven_external'
  | 'non_terminal';

export interface FlowIRMigrationAnnotation {
  findingCode: FlowIRFindingCode;
  prefix:
    | 'OFFENE MIGRATIONSFRAGE'
    | 'KOMPATIBILITAETS-STUB (OPT-IN)'
    | 'RESOLVED TARGET'
    | 'CONSOLIDATION REVIEW'
    | 'SICHERHEITSHINWEIS'
    | 'INTEGRATIONSHINWEIS';
  lines: string[];
  mode: 'strict' | 'stub' | 'resolved';
}

export interface FlowIRExpressionReview {
  kind: 'datetime_vs_string_or_list';
  preservedExpression: string;
  reason: string;
}

export interface FlowIRNode {
  id: string;
  kind: FlowIRNodeKind;
  actionType?: string;
  name: string;
  /** Zugehoeriger Task-RefId im FlowIR-v1.2-Modell. */
  taskId?: string;
  /** Explizites v1.1/v1.2-Flag: Validator und Renderer müssen Terminalität nicht erraten. */
  terminal: boolean;
  /** Evidenzquelle fuer Terminalitaet (kein erratener Disconnect). */
  terminalityEvidence?: FlowIRTerminalityEvidence;
  parameters: Record<string, unknown>;
  /** v1.1/v1.2-Herkunftsnachweis je Node (Skript, Abschnitt, Zeilenbereich). */
  sourceTrace: FlowIRSourceTrace;
  condition?: {
    /** Scope-freier Ausdruck in der IR (z. B. `blacklistFlag == "1"`). */
    expr: string;
    sourceExpr?: string;
  };
  expression?: {
    /** Scope-freier Ausdruck in der IR (z. B. `responseCode`). */
    expr: string;
    sourceExpr?: string;
  };
  integration?: FlowIRIntegrationSpec;
  inputs?: FlowIRInputBinding[];
  outputs?: FlowIROutputBinding[];
  errorHandling?: FlowIRErrorHandling;
  /** v1.1/v1.2-Zieltypisierung für Transfers (queue | user | externalNumber | extension | flow | unresolved). */
  resolvedTargetType?: FlowIRTransferTargetType;
  /** v1.2: Propagierte Pre-Queue-Startpriorität am transferToAcd-Knoten. */
  carriedPriority?: number;
  /** v1.2: Extrahiertes Post-Queue-Wartesegment direkt am transferToAcd-Knoten. */
  inQueueSegment?: FlowIRInQueueSegment;
  /** v1.2: IDs der im Loop-Körper enthaltenen FlowIR-Knoten. */
  bodyNodes?: string[];
  /** v1.2: Strukturierte Schritte des Loop-Körpers für YAML- und Mermaid-Rendering. */
  bodySteps?: MigrationStep[];
  /** Optionaler Hinweis für offene Migrationsfragen. */
  migrationNote?: string;
  /** Mehrzeilige # OFFENE MIGRATIONSFRAGE Kommentare synchron zu findings. */
  migrationComments?: string[];
  /** Strukturierte 1:1 Kommentar-Annotationen verknuepft mit Finding-Codes. */
  migrationAnnotations?: FlowIRMigrationAnnotation[];
  /** Hinweis auf absichtlich unveraendert belassene Ausdruecke mit Semantik-Pruefbedarf. */
  expressionReview?: FlowIRExpressionReview;
}

export type FlowIRTransitionType =
  | 'unconditional'
  | 'whenTrue'
  | 'whenFalse'
  | 'case'
  | 'default'
  | 'success'
  | 'failure'
  | 'timeout'
  | 'noMatch'
  | 'open'
  | 'closed'
  | 'holiday'
  | 'loopBody'
  | 'terminal';

export interface FlowIRTransition {
  from: string;
  to: string;
  type: FlowIRTransitionType;
  matchValue?: string;
}

export type FlowIRFindingSeverity = 'INFO' | 'WARN' | 'ERROR';

export type FlowIRWarningClass =
  | 'actionable_migration'
  | 'semantic_review'
  | 'source_hint'
  | 'source_only_hint'
  | 'informational_cleanup';

export function normalizeWarningClass(cls?: FlowIRWarningClass): FlowIRWarningClass {
  if (cls === 'source_only_hint') return 'source_hint';
  return cls || 'actionable_migration';
}

export type FlowIRFindingCategory =
  | 'security'
  | 'integration'
  | 'provenance'
  | 'terminality'
  | 'holiday_logic'
  | 'expression_review'
  | 'wait_hint'
  | 'cleanup'
  | 'reachability'
  | 'scope'
  | 'reference'
  | 'subflow';

export interface FlowIRFinding {
  severity: FlowIRFindingSeverity;
  code: FlowIRFindingCode;
  message: string;
  warningClass?: FlowIRWarningClass;
  category?: FlowIRFindingCategory;
  requiresBusinessReview?: boolean;
  nodeId?: string;
  variableName?: string;
  sourceTrace?: FlowIRSourceTrace;
}

export interface FlowIRPrunedTaskInfo {
  refId: string;
  originalTarget: string;
  reason: string;
}

export interface FlowIRInQueueSegment {
  sourceQueueTarget: string;
  sourceSection: string;
  sourceLineNumber: number;
  hasComplexLogicReview: boolean;
  reviewReason?: string;
  followedSections?: string[];
  steps: Array<{
    kind: string;
    avayaCommand: string;
    label: string;
    lineNumber: number;
    target?: string;
    targetSlug?: string;
    ttsText?: string;
    delaySeconds?: number;
    priorityValue?: number;
    originalPriorityValue?: number;
    priorityMappingMode?: PriorityMappingMode;
    maxLoopCount?: number;
  }>;
}

export interface FlowIRTaskVariableDecl {
  name: string;
  dataType: MigrationVariableDataType;
  initialValue: string | number | boolean;
}

export interface FlowIRTask {
  id: string;
  name: string;
  refId: string;
  kind: 'entry' | 'section' | 'subscript' | 'fallback';
  originalTarget: string;
  yamlComment?: string;
  entryNodeId?: string | null;
  nodeIds: string[];
  variableIds: string[];
  taskVariables: FlowIRTaskVariableDecl[];
  steps: MigrationStep[];
}

export interface FlowIR {
  meta: {
    flowId: string;
    sourceSystem: 'Avaya';
    targetSystem: 'Genesys';
    sourceScript: string;
    entryNodeId: string;
    entryTaskRefId?: string;
    description?: string;
    language: string;
    defaultLanguage?: string;
    version: '1.1' | '1.2';
    compatibilityStubMode?: boolean;
    resolvedTargetMode?: boolean;
    holidayLookupTarget?: 'dataAction' | 'dataTable';
    targetFlowType?: GenesysTargetFlowType;
    priorityMappingPolicy?: PriorityMappingPolicy;
    supportedLanguages?: string[];
    targetDivision?: string;
    defaultCountryCallingCode?: string;
    audioBindingMode?: AudioBindingMode;
    targetClassificationOverrides?: Record<string, TargetClassificationOverrideKind>;
    prunedUnreachableTasks?: FlowIRPrunedTaskInfo[];
    inQueueSegments?: FlowIRInQueueSegment[];
  };
  variables: FlowIRVariable[];
  tasks?: FlowIRTask[];
  nodes: FlowIRNode[];
  transitions: FlowIRTransition[];
  dependencies: {
    subflows: string[];
    commonModules: string[];
    dataActions: string[];
  };
  findings: FlowIRFinding[];
  renderingHints: {
    genesys: {
      preferReusableTasks: boolean;
      preferDecisionNodes: boolean;
      avoidGotoStyleSections: boolean;
    };
  };
}

export interface FlowIRDocument {
  flowIR: FlowIR;
}

export interface FlowIRValidationResult {
  isValid: boolean;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  commentParityOk?: boolean;
  findings: FlowIRFinding[];
  stats: {
    nodeCount: number;
    transitionCount: number;
    variableCount: number;
    terminalNodeCount: number;
    decisionCount: number;
    switchCount: number;
    integrationCount: number;
  };
}

export interface RenderedModeReport {
  mode: 'avaya' | 'genesys';
  kurzfazit: string;
  annahmenUndOffenePunkte: string[];
  ergebnisText: string;
  migrationshinweise: string[];
  markdownReport: string;
}

// ============================================================================
// SCOPE-HILFSFUNKTIONEN (IR = strikt scope-frei; Genesys = Flow.* / Task.*)
// ============================================================================

const SYSTEM_IDENTIFIERS = new Set<string>([
  'Call',
  'Call.Ani',
  'Call.Dnis',
  'Call.EstimatedWaitTime',
  'Call.UserToUserInformation',
  'Call.CalledAddressOriginal',
  'Call.Language',
  'Flow.StartDateTimeUtc',
  'StartDateTimeUtc',
  'GetCurrentDateTimeUtc',
  'DayOfWeek',
  'Hour',
  'Minute',
  'Day',
  'Month',
  'Year',
  'DateTime',
  'MakeDateTime',
  'ToString',
  'true',
  'false',
  'and',
  'or',
  'not',
  'Length',
  'Contains',
  'IsNotSetOrEmpty',
  'MakeDuration',
  'ToInt',
  'Append',
]);

/**
 * Entfernt "Flow." und "Task." aus Ausdrücken, damit die IR vollständig scope-frei bleibt.
 * Systemreferenzen wie Call.Dnis / Call.Ani bleiben unangetastet.
 */
export function stripScopesFromExpr(expr: string): string {
  if (!expr) return '';
  return expr.replace(/\b(?:Flow|Task)\.(?!StartDateTimeUtc\b)([A-Za-z_][A-Za-z0-9_]*)\b/g, '$1');
}

/**
 * Extrahiert alle nicht-systemischen Variablenbezeichner aus einem scope-freien IR-Ausdruck.
 */
export function extractReferencedVarNamesFromExpr(expr: string): string[] {
  if (!expr) return [];
  // Strip quoted string literals first
  const withoutStrings = expr.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  // Remove system Call.* and Flow.StartDateTimeUtc dotted chains
  const withoutSystem = withoutStrings
    .replace(/\bCall\.[A-Za-z0-9_.]+\b/g, ' ')
    .replace(/\bFlow\.StartDateTimeUtc\b/g, ' ');
  // Remove function call names (Identifier followed by "(")
  const withoutFn = withoutSystem.replace(/\b[A-Za-z_][A-Za-z0-9_]*\s*(?=\()/g, ' ');
  const found = new Set<string>();
  const matches = withoutFn.matchAll(/\b(?:Flow\.|Task\.)?([A-Za-z_][A-Za-z0-9_]*)\b/g);
  for (const m of matches) {
    const token = m[1];
    if (!token || SYSTEM_IDENTIFIERS.has(token)) continue;
    if (/^(?:true|false|and|or|not|null|undefined)$/i.test(token)) continue;
    found.add(token);
  }
  return Array.from(found);
}

/**
 * Wendet beim Rendern nach Genesys die Scopes "Flow." / "Task." anhand der IR-Variablen-Definition an.
 */
export function applyGenesysScopesToExpr(
  rawExpr: string,
  variables: FlowIRVariable[]
): string {
  if (!rawExpr) return '';
  const scopeByLower = new Map<string, FlowIRVariable>();
  for (const v of variables) {
    scopeByLower.set(v.name.toLowerCase(), v);
  }

  // Split by string literals to avoid mutating quoted text
  const segments = rawExpr.split(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg; // Quoted literal
      return seg.replace(
        /(?<![.\w])([A-Za-z_][A-Za-z0-9_]*)(?!\s*\()/g,
        (full, ident: string, offset: number, whole: string) => {
          // Do not rewrite if already preceded by Call. / Flow. / Task.
          const prevChar = offset > 0 ? whole[offset - 1] : '';
          if (prevChar === '.') return full;
          if (SYSTEM_IDENTIFIERS.has(ident)) return full;
          const decl = scopeByLower.get(ident.toLowerCase());
          if (!decl) return full;
          return decl.scope === 'task' ? `Task.${decl.name}` : `Flow.${decl.name}`;
        }
      );
    })
    .join('');
}

function cleanSlug(raw: string, fallback = 'Item'): string {
  const s = String(raw || '')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!s) return fallback;
  return /^[0-9]/.test(s) ? `S_${s}` : s;
}

function escYaml(raw: string): string {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ')
    .trim();
}

const ANNOTATION_ORDER: Partial<Record<FlowIRFindingCode, number>> = {
  FLIXCHECK_HARDCODED_SECRET: 0,
  UNSTRUCTURED_GOTO_CYCLE: 1,
  VAR_USED_BEFORE_SET: 2,
  SWITCH_WITHOUT_SOURCE: 3,
  DUPLICATE_HOLIDAY_LOGIC: 4,
  DATE_COMPARISON_SEMANTIC_REVIEW: 5,
  POTENTIAL_BRANCH_FALLTHROUGH: 6,
  WAIT_UNMAPPED_ACTIVE_PATH: 7,
  HOLIDAY_LOOKUP_RESOLVED: 8,
  FLIXCHECK_API_V1_DEPRECATED: 9,
  INTEGRATION_NO_RESPONSE_HANDLER: 10,
  INTEGRATION_NO_ERROR_FALLBACK: 11,
  FLIXCHECK_MISSING_CONTRACT_FIELDS: 12,
  COMMON_MODULE_TRANSFER_FORBIDDEN: 13,
  IN_QUEUE_COMPLEX_LOGIC_REVIEW: 14,
  PRIORITY_SCALE_REVIEW: 15,
  UNMAPPED_LANGUAGE_CODE: 16,
  CALLBACK_NUMBER_REVIEW: 17,
};

export function classifyFlowIRFinding(code: FlowIRFindingCode): {
  category: FlowIRFindingCategory;
  warningClass: FlowIRWarningClass;
  requiresBusinessReview: boolean;
} {
  switch (code) {
    case 'FLIXCHECK_HARDCODED_SECRET':
      return {
        category: 'security',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'FLIXCHECK_API_V1_DEPRECATED':
    case 'INTEGRATION_NO_RESPONSE_HANDLER':
    case 'INTEGRATION_NO_ERROR_FALLBACK':
    case 'FLIXCHECK_MISSING_CONTRACT_FIELDS':
      return {
        category: 'integration',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'VAR_USED_BEFORE_SET':
    case 'SWITCH_WITHOUT_SOURCE':
    case 'MISSING_CONDITION_SOURCE':
    case 'VARIABLE_UNDECLARED':
      return {
        category: 'provenance',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'POTENTIAL_BRANCH_FALLTHROUGH':
    case 'TERMINAL_PATH_CONTINUES':
    case 'TERMINAL_HAS_OUTGOING':
      return {
        category: 'terminality',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'DUPLICATE_HOLIDAY_LOGIC':
      return {
        category: 'holiday_logic',
        warningClass: 'semantic_review',
        requiresBusinessReview: true,
      };
    case 'HOLIDAY_LOOKUP_RESOLVED':
      return {
        category: 'holiday_logic',
        warningClass: 'informational_cleanup',
        requiresBusinessReview: false,
      };
    case 'DATE_COMPARISON_SEMANTIC_REVIEW':
      return {
        category: 'expression_review',
        warningClass: 'semantic_review',
        requiresBusinessReview: true,
      };
    case 'WAIT_UNMAPPED_ACTIVE_PATH':
      return {
        category: 'wait_hint',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'IN_QUEUE_COMPLEX_LOGIC_REVIEW':
      return {
        category: 'wait_hint',
        warningClass: 'semantic_review',
        requiresBusinessReview: true,
      };
    case 'PRIORITY_SCALE_REVIEW':
    case 'UNMAPPED_LANGUAGE_CODE':
    case 'CALLBACK_NUMBER_REVIEW':
      return {
        category: 'expression_review',
        warningClass: 'semantic_review',
        requiresBusinessReview: true,
      };
    case 'UNSTRUCTURED_GOTO_CYCLE':
      return {
        category: 'reachability',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'WAIT_SOURCE_ONLY_HINT':
      return {
        category: 'wait_hint',
        warningClass: 'source_hint',
        requiresBusinessReview: false,
      };
    case 'UNREACHABLE_TASK_PRUNED':
    case 'UNREACHABLE_NODE':
      return {
        category: 'reachability',
        warningClass: 'informational_cleanup',
        requiresBusinessReview: false,
      };
    case 'DUPLICATE_VARIABLE_SCOPE':
      return {
        category: 'scope',
        warningClass: 'informational_cleanup',
        requiresBusinessReview: false,
      };
    case 'UNRESOLVED_INTEGRATION_OUTPUT':
      return {
        category: 'cleanup',
        warningClass: 'informational_cleanup',
        requiresBusinessReview: false,
      };
    case 'UNRESOLVED_TASK_REF':
    case 'BROKEN_TRANSITION_REF':
    case 'INVALID_ENTRY_NODE':
    case 'UNRESOLVED_TRANSFER_TARGET':
      return {
        category: 'reference',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
    case 'MISSING_SUBFLOW_SOURCE':
    case 'SECTION_RENDERED_BLINDLY':
    case 'MISSING_ERROR_PATH':
    case 'MISSING_TIMEOUT_PATH':
    case 'EMPTY_BRANCH':
    case 'DUMMY_CONDITION':
    case 'COMMON_MODULE_TRANSFER_FORBIDDEN':
    default:
      return {
        category: 'subflow',
        warningClass: 'actionable_migration',
        requiresBusinessReview: true,
      };
  }
}

/**
 * Shared comment-block synthesizer used by BOTH the primary Archy YAML renderer
 * and renderArchyYamlFromFlowIR so multi-line # OFFENE MIGRATIONSFRAGE blocks
 * follow deterministic ordering and stay 1:1 synchronized with FlowIR findings.
 */
export function formatOrderedMigrationAnnotations(
  annotations?: FlowIRMigrationAnnotation[],
  fallbackNote?: string,
  fallbackComments?: string[]
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const pushLine = (line: string) => {
    const clean = line.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  };

  if (annotations && annotations.length > 0) {
    const sorted = [...annotations].sort((a, b) => {
      const pa = ANNOTATION_ORDER[a.findingCode] ?? 99;
      const pb = ANNOTATION_ORDER[b.findingCode] ?? 99;
      return pa - pb;
    });
    for (const ann of sorted) {
      ann.lines.forEach((rawLine, idx) => {
        const t = rawLine.trim();
        if (!t) return;
        if (
          idx === 0 &&
          !/^(?:OFFENE MIGRATIONSFRAGE|KOMPATIBILITAETS-STUB \(OPT-IN\)|RESOLVED TARGET|CONSOLIDATION REVIEW|SICHERHEITSHINWEIS|INTEGRATIONSHINWEIS|HINWEIS)\s*:/i.test(t)
        ) {
          pushLine(`${ann.prefix}: ${t}`);
        } else {
          pushLine(t);
        }
      });
    }
    return result;
  }

  const rawList =
    fallbackComments && fallbackComments.length > 0
      ? fallbackComments
      : fallbackNote
      ? fallbackNote
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  for (const line of rawList) {
    pushLine(line);
  }
  return result;
}

const NODE_COMMENT_PARITY_CODES = new Set<FlowIRFindingCode>([
  'VAR_USED_BEFORE_SET',
  'POTENTIAL_BRANCH_FALLTHROUGH',
  'DUPLICATE_HOLIDAY_LOGIC',
  'DATE_COMPARISON_SEMANTIC_REVIEW',
  'WAIT_UNMAPPED_ACTIVE_PATH',
  'FLIXCHECK_HARDCODED_SECRET',
  'FLIXCHECK_API_V1_DEPRECATED',
  'INTEGRATION_NO_RESPONSE_HANDLER',
  'INTEGRATION_NO_ERROR_FALLBACK',
  'FLIXCHECK_MISSING_CONTRACT_FIELDS',
  'COMMON_MODULE_TRANSFER_FORBIDDEN',
  'IN_QUEUE_COMPLEX_LOGIC_REVIEW',
  'UNSTRUCTURED_GOTO_CYCLE',
  'PRIORITY_SCALE_REVIEW',
  'UNMAPPED_LANGUAGE_CODE',
  'CALLBACK_NUMBER_REVIEW',
]);

export function verifyFlowIRCommentParity(ir: FlowIR): {
  isSynchronized: boolean;
  missingNodeFindings: Array<{ nodeId: string; code: FlowIRFindingCode }>;
} {
  const nodeMap = new Map<string, FlowIRNode>((ir.nodes || []).map((n) => [n.id, n]));
  const missingNodeFindings: Array<{ nodeId: string; code: FlowIRFindingCode }> = [];
  for (const f of ir.findings || []) {
    if (!f.nodeId || (f.severity !== 'WARN' && f.severity !== 'ERROR')) continue;
    if (!NODE_COMMENT_PARITY_CODES.has(f.code)) continue;
    const node = nodeMap.get(f.nodeId);
    if (!node) continue;
    const hasAnn = (node.migrationAnnotations || []).some((a) => a.findingCode === f.code);
    const hasLegacyComment =
      Boolean(node.migrationComments && node.migrationComments.length > 0) ||
      Boolean(
        node.migrationNote &&
          /OFFENE MIGRATIONSFRAGE|KOMPATIBILITAETS-STUB|CONSOLIDATION REVIEW|RESOLVED TARGET|SICHERHEITSHINWEIS|INTEGRATIONSHINWEIS/i.test(
            node.migrationNote
          )
      );
    if (!hasAnn && !hasLegacyComment) {
      missingNodeFindings.push({ nodeId: f.nodeId, code: f.code });
    }
  }
  return {
    isSynchronized: missingNodeFindings.length === 0,
    missingNodeFindings,
  };
}

// ============================================================================
// BUILDER: MigrationFlowGraph (Level 1) -> Kanonisches FlowIR v1.2
// ============================================================================

export function buildFlowIRFromMigrationGraph(
  graph: MigrationFlowGraph,
  options?: {
    missingSubflows?: string[];
    compatibilityStubMode?: boolean;
    resolvedTargetMode?: boolean;
    holidayLookupTarget?: 'dataAction' | 'dataTable';
    targetFlowType?: GenesysTargetFlowType;
    priorityMappingPolicy?: PriorityMappingPolicy;
    defaultLanguage?: string;
    supportedLanguages?: string[];
    targetDivision?: string;
    defaultCountryCallingCode?: string;
    audioBindingMode?: AudioBindingMode;
    targetClassificationOverrides?: Record<string, TargetClassificationOverrideKind>;
    prunedUnreachableTasks?: FlowIRPrunedTaskInfo[];
  }
): FlowIR {
  const scriptName = graph.fileName || `${graph.cleanName}.s`;
  const variables: FlowIRVariable[] = [];
  const varByLower = new Map<string, FlowIRVariable>();
  const compatibilityStubMode =
    options?.compatibilityStubMode ?? Boolean(graph.diagnostics.compatibilityStubMode);
  const resolvedTargetMode =
    options?.resolvedTargetMode ?? Boolean(graph.diagnostics.resolvedTargetMode);
  const holidayLookupTarget =
    options?.holidayLookupTarget ?? graph.diagnostics.holidayLookupTarget;
  const targetFlowType: GenesysTargetFlowType = options?.targetFlowType || 'inboundCall';
  const activeDefaultLanguage = normalizeAvayaLanguageCode(
    options?.defaultLanguage || graph.diagnostics.defaultLanguage || DEFAULT_ARCHY_LANGUAGE,
    DEFAULT_ARCHY_LANGUAGE
  ).languageCode;
  const activeSupportedLanguages = Array.from(
    new Set<string>([
      activeDefaultLanguage,
      ...(options?.supportedLanguages || graph.diagnostics.supportedLanguages || []),
    ])
  );
  const activeTargetDivision =
    (options?.targetDivision ?? graph.diagnostics.targetDivision ?? '').trim() || undefined;
  const activeCountryCallingCode = normalizeCountryCallingCode(
    options?.defaultCountryCallingCode || graph.diagnostics.defaultCountryCallingCode
  );
  const activeAudioBindingMode: AudioBindingMode =
    (options?.audioBindingMode ?? graph.diagnostics.audioBindingMode) === 'user_prompt_ref'
      ? 'user_prompt_ref'
      : DEFAULT_AUDIO_BINDING_MODE;
  const activeTargetClassificationOverrides =
    options?.targetClassificationOverrides || graph.diagnostics.targetClassificationOverrides;
  const prunedUnreachableTasks: FlowIRPrunedTaskInfo[] =
    options?.prunedUnreachableTasks || graph.diagnostics.prunedUnreachableTasks || [];
  const missingSubflowsSet = new Set(
    (options?.missingSubflows || []).map((s) => s.toLowerCase())
  );
  const knownSecrets = graph.diagnostics.integrationRisks?.secretValues || [];
  const redactIrStr = (text: string): string =>
    redactTextWithSecretLiterals(text, knownSecrets);

  const splitStepComments = (raw?: string): string[] | undefined => {
    if (!raw) return undefined;
    const arr = raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return arr.length > 0 ? arr : undefined;
  };

  const registerVar = (
    name: string,
    originalName: string,
    scope: FlowIRVariableScope,
    category: FlowIRVariableCategory,
    type: FlowIRVariableType,
    initialValue: string | number | boolean,
    owner: string | undefined,
    line: number,
    section?: string,
    origin: 'avaya' | 'derived' | 'system' = 'avaya',
    derivedFrom?: string
  ): FlowIRVariable => {
    const cleanName = name.replace(/^(?:Flow|Task)\./i, '');
    const key = cleanName.toLowerCase();
    const existing = varByLower.get(key);
    if (existing) {
      if (derivedFrom && !existing.derivedFrom) existing.derivedFrom = derivedFrom;
      if (scope === 'task' && existing.scope === 'flow' && !existing.compatibilityScopeAlias) {
        existing.compatibilityScopeAlias = `Task.${cleanName}`;
      }
      return existing;
    }
    const safeInitialValue =
      typeof initialValue === 'string'
        ? isHardcodedApiSecretAssignment(cleanName, initialValue)
          ? '***redacted***'
          : redactIrStr(initialValue)
        : initialValue;
    const defaultProvenance: FlowIRVariableProvenance =
      origin === 'system' || category === 'metadata'
        ? 'system_context'
        : type === 'string' && typeof safeInitialValue === 'string' && safeInitialValue.trim().length > 0
        ? 'avaya_literal'
        : 'unproven';
    const v: FlowIRVariable = {
      id: `v_${cleanSlug(cleanName, 'var').toLowerCase()}`,
      name: cleanName,
      scope,
      category,
      ...(owner ? { owner } : {}),
      type,
      initialValue: safeInitialValue,
      source: {
        origin,
        originalName: originalName || cleanName,
      },
      provenance: defaultProvenance,
      sourceTrace: {
        script: scriptName,
        ...(section ? { section } : {}),
        lineStart: Math.max(1, line || 1),
        lineEnd: Math.max(1, line || 1),
      },
      ...(derivedFrom ? { derivedFrom } : {}),
      usedByNodes: [],
    };
    varByLower.set(key, v);
    variables.push(v);
    return v;
  };

  // Register Flow-level variables (strictly unscoped names)
  for (const fv of graph.flowVariables) {
    if (fv.name === 'avayaOriginScript') {
      registerVar(
        fv.name,
        fv.originalName,
        'flow',
        'metadata',
        fv.dataType,
        fv.initialValue,
        undefined,
        1,
        'Header',
        'derived',
        'scriptMetadata'
      );
      continue;
    }
    const isParticipant =
      fv.isParticipantData || /^CV_/i.test(fv.originalName) || /_cv$/i.test(fv.originalName);
    const registeredFlowVar = registerVar(
      fv.name,
      fv.originalName,
      'flow',
      isParticipant ? 'participant' : 'flow',
      fv.dataType,
      fv.initialValue,
      undefined,
      1,
      undefined,
      'avaya'
    );
    if (typeof fv.isInput === 'boolean') registeredFlowVar.isInput = fv.isInput;
    if (typeof fv.isOutput === 'boolean') registeredFlowVar.isOutput = fv.isOutput;
  }

  // Register Task-level variables (strictly unscoped names)
  for (const task of graph.tasks) {
    for (const tv of task.taskVariables) {
      registerVar(
        tv.name,
        tv.originalName,
        'task',
        'task',
        tv.dataType,
        tv.initialValue,
        task.refId,
        1,
        task.originalTarget || task.refId,
        'avaya'
      );
    }
  }

  const nodes: FlowIRNode[] = [];
  const transitions: FlowIRTransition[] = [];
  const subflowsSet = new Set<string>();
  const commonModulesSet = new Set<string>();
  const dataActionsSet = new Set<string>();
  const preFindings: FlowIRFinding[] = [];

  const markVarUsed = (varName: string, nodeId: string) => {
    const clean = varName.replace(/^(?:Flow|Task)\./i, '').toLowerCase();
    const v = varByLower.get(clean);
    if (v && !v.usedByNodes.includes(nodeId)) {
      v.usedByNodes.push(nodeId);
    }
  };

  let seq = 0;
  const nextNodeId = (prefix: string, hint?: string): string => {
    seq += 1;
    const slug = hint ? `_${cleanSlug(hint, '').toLowerCase().slice(0, 24)}` : '';
    return `n_${prefix}${slug}_${seq}`;
  };

  // Canonical Entry & Terminal Nodes
  const entryNodeId = 'n_start';
  const endNodeId = 'n_end';

  nodes.push({
    id: entryNodeId,
    kind: 'entry',
    name: 'Start',
    taskId: graph.entryTaskRefId || 'Main_Task',
    terminal: false,
    parameters: { flowId: graph.cleanName, entryTask: graph.entryTaskRefId },
    sourceTrace: {
      script: scriptName,
      section: graph.tasks[0]?.originalTarget || 'Main_Task',
      lineStart: 1,
      lineEnd: 1,
    },
  });

  // Pre-create entry node IDs for secondary tasks (reusable sections / fallback) so jumpToReusableTask resolves cleanly
  const taskEntryIdMap = new Map<string, string>();
  const taskNodeIdsByRefId = new Map<string, string[]>();
  const taskMap = new Map<string, MigrationTaskGraph>();
  for (const t of graph.tasks) {
    taskMap.set(t.refId, t);
    taskNodeIdsByRefId.set(t.refId, []);
  }

  const recordTaskNode = (taskRefId: string, nodeId: string) => {
    const list = taskNodeIdsByRefId.get(taskRefId);
    if (list) {
      list.push(nodeId);
    } else {
      taskNodeIdsByRefId.set(taskRefId, [nodeId]);
    }
  };

  const toFlowIRInQueueSegment = (
    seg: NonNullable<MigrationStep['inQueueSegment']>
  ): FlowIRInQueueSegment => ({
    sourceQueueTarget: redactIrStr(seg.sourceQueueTarget),
    sourceSection: redactIrStr(seg.sourceSection),
    sourceLineNumber: seg.sourceLineNumber,
    hasComplexLogicReview: seg.hasComplexLogicReview,
    ...(seg.reviewReason ? { reviewReason: redactIrStr(seg.reviewReason) } : {}),
    ...(seg.followedSections ? { followedSections: [...seg.followedSections] } : {}),
    steps: seg.steps.map((st) => ({
      kind: st.kind,
      avayaCommand: redactIrStr(st.avayaCommand),
      label: redactIrStr(st.label),
      lineNumber: st.lineNumber,
      ...(st.target ? { target: redactIrStr(st.target) } : {}),
      ...(st.targetSlug ? { targetSlug: redactIrStr(st.targetSlug) } : {}),
      ...(st.ttsText ? { ttsText: redactIrStr(st.ttsText) } : {}),
      ...(st.delaySeconds !== undefined ? { delaySeconds: st.delaySeconds } : {}),
      ...(st.priorityValue !== undefined ? { priorityValue: st.priorityValue } : {}),
      ...(st.originalPriorityValue !== undefined
        ? { originalPriorityValue: st.originalPriorityValue }
        : {}),
      ...(st.priorityMappingMode ? { priorityMappingMode: st.priorityMappingMode } : {}),
      ...(st.maxLoopCount !== undefined ? { maxLoopCount: st.maxLoopCount } : {}),
    })),
  });

  // Helper to ensure every terminal node connects cleanly to n_end
  let endNodeUsed = false;
  const connectToTerminalEnd = (fromId: string) => {
    endNodeUsed = true;
    transitions.push({ from: fromId, to: endNodeId, type: 'terminal' });
  };

  // Recursive converter for a list of MigrationSteps -> returns { firstId, openExitIds }
  const convertStepList = (
    steps: MigrationStep[],
    sectionName: string,
    ownerTaskRefId: string,
    initialCarriedPriority?: number
  ): {
    firstId: string | null;
    openExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }>;
  } => {
    let firstId: string | null = null;
    let pendingExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }> = [];
    let currentCarriedPriority = initialCarriedPriority;

    const linkFromPending = (targetId: string) => {
      if (!firstId) firstId = targetId;
      for (const ex of pendingExits) {
        transitions.push({
          from: ex.nodeId,
          to: targetId,
          type: ex.type,
          ...(ex.matchValue !== undefined ? { matchValue: ex.matchValue } : {}),
        });
      }
      pendingExits = [];
    };

    for (const step of steps) {
      const trace: FlowIRSourceTrace = {
        script: scriptName,
        section: step.sectionHint || sectionName,
        lineStart: Math.max(1, step.lineNumber || 1),
        lineEnd: Math.max(1, step.lineNumber || 1),
      };

      const pushStepFindings = (nodeId?: string) => {
        const stepFindings = [
          ...(step.provenanceFinding ? [step.provenanceFinding] : []),
          ...(step.additionalFindings || []),
        ];
        for (const sf of stepFindings) {
          const meta = classifyFlowIRFinding(sf.code);
          preFindings.push({
            severity: sf.severity,
            code: sf.code,
            message: sf.message,
            category: meta.category,
            requiresBusinessReview: meta.requiresBusinessReview,
            ...(nodeId ? { nodeId } : {}),
            variableName: sf.variableName,
            sourceTrace: trace,
          });
        }
      };

      const buildCommentFields = () => {
        const formatted = formatOrderedMigrationAnnotations(
          step.migrationAnnotations,
          step.yamlComment
        );
        return {
          ...(step.yamlComment ? { migrationNote: step.yamlComment } : {}),
          ...(formatted.length > 0 ? { migrationComments: formatted } : {}),
          ...(step.migrationAnnotations && step.migrationAnnotations.length > 0
            ? {
                migrationAnnotations: step.migrationAnnotations.map((a) => ({
                  ...a,
                  lines: [...a.lines],
                })),
              }
            : {}),
          ...(step.expressionReview ? { expressionReview: { ...step.expressionReview } } : {}),
        };
      };

      // Handle jumpToReusableTask -> link directly to target task's entry node
      if (step.kind === 'jumpToReusableTask' && step.targetTaskRefId) {
        const targetRef = step.targetTaskRefId;
        const targetNodeId = taskEntryIdMap.get(targetRef);
        if (targetNodeId) {
          pushStepFindings(targetNodeId);
          linkFromPending(targetNodeId);
          // Jump is terminal for the current sequential chain
          return { firstId, openExits: [] };
        }
        // Fallback if target task wasn't built yet: record as invokeSubflow
        const id = nextNodeId('sub', targetRef);
        subflowsSet.add(targetRef);
        pushStepFindings(id);
        recordTaskNode(ownerTaskRefId, id);
        nodes.push({
          id,
          kind: 'invokeSubflow',
          name: targetRef,
          taskId: ownerTaskRefId,
          terminal: true,
          parameters: { target: targetRef, mode: 'jump' },
          sourceTrace: trace,
          ...buildCommentFields(),
        });
        linkFromPending(id);
        connectToTerminalEnd(id);
        return { firstId, openExits: [] };
      }

      switch (step.kind) {
        case 'decision': {
          const id = nextNodeId('dec', step.conditionLabel || step.target);
          const unscopedExpr = stripScopesFromExpr(step.expression || '');
          const referencedVars = extractReferencedVarNamesFromExpr(unscopedExpr);
          referencedVars.forEach((vn) => markVarUsed(vn, id));
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);

          nodes.push({
            id,
            kind: 'decision',
            name: step.label || `Check ${step.conditionLabel || 'Condition'}`,
            taskId: ownerTaskRefId,
            terminal: false,
            terminalityEvidence: 'non_terminal',
            parameters: {
              ...(step.isEmergencyCheck ? { isEmergencyCheck: true } : {}),
              ...(step.isFallbackFlag ? { isFallbackFlag: true } : {}),
              ...(step.resolvedHolidayMetadata
                ? { resolvedHolidayMetadata: { ...step.resolvedHolidayMetadata } }
                : {}),
            },
            sourceTrace: trace,
            condition: {
              expr: unscopedExpr,
              ...(step.rawCondition ? { sourceExpr: step.rawCondition } : {}),
            },
            ...buildCommentFields(),
          });
          linkFromPending(id);

          const yesRes = convertStepList(
            step.yesSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          const noRes = convertStepList(
            step.noSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );

          const nextExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }> = [];
          if (yesRes.firstId) {
            transitions.push({ from: id, to: yesRes.firstId, type: 'whenTrue' });
            nextExits.push(...yesRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'whenTrue' });
          }
          if (noRes.firstId) {
            transitions.push({ from: id, to: noRes.firstId, type: 'whenFalse' });
            nextExits.push(...noRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'whenFalse' });
          }
          pendingExits = nextExits;
          break;
        }

        case 'switch': {
          const id = nextNodeId('sw', step.variableName || 'switch');
          const unscopedExpr = stripScopesFromExpr(step.variableRef || step.expression || '');
          extractReferencedVarNamesFromExpr(unscopedExpr).forEach((vn) => markVarUsed(vn, id));
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);

          nodes.push({
            id,
            kind: 'switch',
            name: step.label || `Switch ${unscopedExpr}`,
            taskId: ownerTaskRefId,
            terminal: false,
            parameters: {
              variable: unscopedExpr,
              caseCount: (step.cases || []).length,
            },
            sourceTrace: trace,
            expression: {
              expr: unscopedExpr,
              sourceExpr: step.variableName || unscopedExpr,
            },
            ...buildCommentFields(),
          });
          linkFromPending(id);

          const nextExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }> = [];
          for (const c of step.cases || []) {
            const cRes = convertStepList(
              c.steps,
              trace.section || sectionName,
              ownerTaskRefId,
              currentCarriedPriority
            );
            if (cRes.firstId) {
              transitions.push({ from: id, to: cRes.firstId, type: 'case', matchValue: c.value });
              nextExits.push(...cRes.openExits);
            } else {
              nextExits.push({ nodeId: id, type: 'case', matchValue: c.value });
            }
          }
          const defRes = convertStepList(
            step.defaultSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          if (defRes.firstId) {
            transitions.push({ from: id, to: defRes.firstId, type: 'default' });
            nextExits.push(...defRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'default' });
          }
          pendingExits = nextExits;
          break;
        }

        case 'evaluateScheduleGroup': {
          const id = nextNodeId('sched', step.targetSlug || step.target);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          nodes.push({
            id,
            kind: 'scheduleCheck',
            name: step.label || `Schedule ${step.targetSlug || 'Default'}`,
            taskId: ownerTaskRefId,
            terminal: false,
            parameters: {
              scheduleGroup: step.targetSlug || step.target || 'Default_ScheduleGroup',
            },
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);

          const openRes = convertStepList(
            step.openSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          const closedRes = convertStepList(
            step.closedSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          const holRes = convertStepList(
            step.holidaySteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );

          const nextExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }> = [];
          if (openRes.firstId) {
            transitions.push({ from: id, to: openRes.firstId, type: 'open' });
            nextExits.push(...openRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'open' });
          }
          if (closedRes.firstId) {
            transitions.push({ from: id, to: closedRes.firstId, type: 'closed' });
            nextExits.push(...closedRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'closed' });
          }
          if (holRes.firstId) {
            transitions.push({ from: id, to: holRes.firstId, type: 'holiday' });
            nextExits.push(...holRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'holiday' });
          }
          pendingExits = nextExits;
          break;
        }

        case 'collectInput': {
          const id = nextNodeId('input', step.inputVarName || step.target);
          const targetVar = (step.inputVarName || 'collectedDigits').replace(/^(?:Flow|Task)\./i, '');
          markVarUsed(targetVar, id);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);

          const retryVarName = `retryCount_${cleanSlug(targetVar, 'input')}`;
          registerVar(
            retryVarName,
            retryVarName,
            'task',
            'task',
            'integer',
            0,
            ownerTaskRefId,
            step.lineNumber || 1,
            trace.section,
            'derived',
            'collectInputRetryLimit'
          );

          nodes.push({
            id,
            kind: 'collectInput',
            name: step.label || `Collect Input ${targetVar}`,
            taskId: ownerTaskRefId,
            terminal: false,
            parameters: {
              prompt: step.targetSlug || step.target || 'DTMF_Input',
              ttsText: step.ttsText,
              targetVariable: targetVar,
              digitSpec: step.digitSpec || { mode: 'exact', exact: 1 },
              noEntryTimeoutSec: step.noEntryTimeoutSec ?? 5,
              interDigitTimeoutSec: step.interDigitTimeoutSec ?? 3,
              terminatingCharacter: step.terminatingCharacter,
              noEntryTts: step.noEntryTts || 'Es wurde keine Eingabe erkannt.',
              noMatchTts: step.noMatchTts || 'Ungueltige Eingabe.',
              retryCounterVariable: retryVarName,
              maxRetries: 3,
            },
            outputs: [{ name: 'collectedDigits', targetVariable: targetVar }],
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);

          const succRes = convertStepList(
            step.successSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          const failRes = convertStepList(
            step.failureSteps || [],
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );

          const nextExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }> = [];
          if (succRes.firstId) {
            transitions.push({ from: id, to: succRes.firstId, type: 'success' });
            nextExits.push(...succRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'success' });
          }
          if (failRes.firstId) {
            transitions.push({ from: id, to: failRes.firstId, type: 'timeout' });
            transitions.push({ from: id, to: failRes.firstId, type: 'noMatch' });
            const curNode = nodes[nodes.length - 1];
            if (curNode && curNode.id === id) {
              curNode.errorHandling = { onError: failRes.firstId, onTimeout: failRes.firstId };
            }
            nextExits.push(...failRes.openExits);
          }
          pendingExits = nextExits;
          break;
        }

        case 'callDataAction':
        case 'callDataTableLookup': {
          const isTable = step.kind === 'callDataTableLookup';
          const actionSlug = step.targetSlug || cleanSlug(step.target || 'DataAction', 'DataAction');
          dataActionsSet.add(actionSlug);
          const id = nextNodeId('da', actionSlug);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);

          const inputs: FlowIRInputBinding[] = isTable
            ? [{ name: 'lookupKey', expr: stripScopesFromExpr(step.dataTableKey || 'Call.Dnis') }]
            : (step.dataActionInputs || [{ name: 'callerAni', expr: 'Call.Ani' }]).map((inp) => ({
                name: inp.name,
                expr: stripScopesFromExpr(inp.expr),
              }));

          inputs.forEach((inp) =>
            extractReferencedVarNamesFromExpr(inp.expr).forEach((vn) => markVarUsed(vn, id))
          );

          const outputs: FlowIROutputBinding[] = (step.dataActionOutputs || []).map((om) => {
            const cleanTarget = om.targetVarName.replace(/^(?:Flow|Task)\./i, '');
            markVarUsed(cleanTarget, id);
            if (step.avayaCommand === 'RESOLVED_HOLIDAY_DB_LOOKUP') {
              const tv = varByLower.get(cleanTarget.toLowerCase());
              if (tv && tv.provenance !== 'system_context') {
                tv.provenance = 'resolved_external_lookup';
              }
            }
            return {
              name: om.field,
              targetVariable: cleanTarget,
            };
          });

          const integrationType: FlowIRIntegrationSpec['type'] =
            isTable ||
            step.dataActionCategory === 'Oracle_Integration' ||
            step.dataActionCategory === 'Holiday_Service' ||
            step.dataActionCategory === 'External_Holiday_Integration'
              ? 'dbLookup'
              : step.dataActionCategory === 'FlixCheck_API'
              ? 'webservice'
              : 'api';

          const daNode: FlowIRNode = {
            id,
            kind: 'dataAction',
            name: step.label || actionSlug,
            taskId: ownerTaskRefId,
            terminal: false,
            parameters: {
              isDataTable: isTable,
              ...(step.dataTableKey ? { lookupKey: stripScopesFromExpr(step.dataTableKey) } : {}),
            },
            sourceTrace: trace,
            integration: {
              type: integrationType,
              sourceSystem: 'avaya',
              targetAction: actionSlug,
              category: isTable ? 'Genesys_Data_Tables' : step.dataActionCategory || 'Oracle_Integration',
            },
            inputs,
            outputs,
            errorHandling: {},
            ...buildCommentFields(),
          };
          nodes.push(daNode);
          linkFromPending(id);

          const okSteps = isTable ? step.foundSteps || [] : step.successSteps || [];
          const errSteps = isTable ? step.notFoundSteps || [] : step.failureSteps || [];
          const toSteps = isTable ? [] : step.timeoutSteps || [];

          const okRes = convertStepList(
            okSteps,
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          const errRes = convertStepList(
            errSteps,
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );
          const toRes = convertStepList(
            toSteps,
            trace.section || sectionName,
            ownerTaskRefId,
            currentCarriedPriority
          );

          const nextExits: Array<{ nodeId: string; type: FlowIRTransitionType; matchValue?: string }> = [];
          if (okRes.firstId) {
            transitions.push({ from: id, to: okRes.firstId, type: 'success' });
            nextExits.push(...okRes.openExits);
          } else {
            nextExits.push({ nodeId: id, type: 'success' });
          }
          if (errRes.firstId) {
            transitions.push({ from: id, to: errRes.firstId, type: 'failure' });
            daNode.errorHandling!.onError = errRes.firstId;
            if (isTable) {
              // DataTable lookup has no separate timeout output in Architect; notFound handles miss cleanly
              daNode.errorHandling!.onTimeout = errRes.firstId;
            }
            nextExits.push(...errRes.openExits);
          } else if (isTable) {
            nextExits.push({ nodeId: id, type: 'failure' });
          }
          if (toRes.firstId) {
            transitions.push({ from: id, to: toRes.firstId, type: 'timeout' });
            daNode.errorHandling!.onTimeout = toRes.firstId;
            nextExits.push(...toRes.openExits);
          } else if (!isTable && errRes.firstId) {
            transitions.push({ from: id, to: errRes.firstId, type: 'timeout' });
            daNode.errorHandling!.onTimeout = errRes.firstId;
          }
          pendingExits = nextExits;
          break;
        }

        case 'callTask': {
          const targetName = step.targetTaskRefId || step.targetSlug || step.target || 'SubTask';
          subflowsSet.add(targetName);
          const id = nextNodeId('sub', targetName);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          const isUnloaded =
            missingSubflowsSet.has(targetName.toLowerCase()) ||
            missingSubflowsSet.has((step.target || '').toLowerCase());
          const targetTaskObj = taskMap.get(targetName);
          const hasDeclaredTarget = Boolean(targetTaskObj);
          const isProvablyTerm = Boolean(
            targetTaskObj &&
              !isUnloaded &&
              targetTaskObj.steps.length > 0 &&
              targetTaskObj.steps[targetTaskObj.steps.length - 1]?.isTerminal
          );
          nodes.push({
            id,
            kind: 'invokeSubflow',
            name: targetName,
            taskId: ownerTaskRefId,
            terminal: false,
            terminalityEvidence: isUnloaded
              ? 'unproven_external'
              : isProvablyTerm
              ? 'proven_source'
              : 'non_terminal',
            parameters: {
              target: targetName,
              originalTarget: step.target || targetName,
              ...(step.targetTaskRefId && !hasDeclaredTarget ? { unresolvedTaskRef: true } : {}),
            },
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);
          pendingExits = [{ nodeId: id, type: 'unconditional' }];
          break;
        }

        case 'callCommonModule': {
          const modName = step.targetSlug || step.target || 'CommonModule';
          commonModulesSet.add(modName);
          const id = nextNodeId('cm', modName);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          nodes.push({
            id,
            kind: 'invokeCommonModule',
            name: modName,
            taskId: ownerTaskRefId,
            terminal: false,
            terminalityEvidence: 'unproven_external',
            parameters: {
              moduleName: modName,
              originalTarget: step.target || modName,
            },
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);
          pendingExits = [{ nodeId: id, type: 'unconditional' }];
          break;
        }

        case 'transferToAcd':
        case 'transferToNumber':
        case 'transferToVoicemail': {
          const id = nextNodeId('xfer', step.targetSlug || step.target);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          const resolvedType: FlowIRTransferTargetType =
            step.resolvedTargetType ||
            (step.kind === 'transferToNumber'
              ? step.normalizedE164
                ? 'externalNumber'
                : 'unresolved'
              : 'queue');
          const effectiveCarriedPriority =
            step.kind === 'transferToAcd'
              ? step.priorityValue !== undefined
                ? Math.round(step.priorityValue)
                : currentCarriedPriority
              : undefined;
          const inQueueSeg = step.inQueueSegment
            ? toFlowIRInQueueSegment(step.inQueueSegment)
            : undefined;

          nodes.push({
            id,
            kind: 'transfer',
            actionType: step.kind,
            name: step.label || `Transfer ${step.target || ''}`,
            taskId: ownerTaskRefId,
            terminal: true,
            resolvedTargetType: resolvedType,
            ...(effectiveCarriedPriority !== undefined
              ? { carriedPriority: effectiveCarriedPriority }
              : {}),
            ...(inQueueSeg ? { inQueueSegment: inQueueSeg } : {}),
            parameters: {
              target: step.normalizedE164 || step.targetSlug || step.target || '',
              ...(step.originalTransferTarget ? { originalTarget: step.originalTransferTarget } : {}),
              ...(step.skills && step.skills.length > 0 ? { skills: step.skills } : {}),
              ...(step.isMultiSkillset ? { isMultiSkillset: true } : {}),
              ...(step.priorityValue !== undefined ? { priority: step.priorityValue } : {}),
              ...(effectiveCarriedPriority !== undefined
                ? { carriedPriority: effectiveCarriedPriority }
                : {}),
              ...(step.originalPriorityValue !== undefined
                ? { originalPriority: step.originalPriorityValue }
                : {}),
              ...(step.priorityMappingMode ? { priorityMappingMode: step.priorityMappingMode } : {}),
              ...(step.normalizationNote ? { normalizationNote: step.normalizationNote } : {}),
              ...(step.inQueueSegment
                ? {
                    inQueueStepCount: step.inQueueSegment.steps.length,
                    ...(step.inQueueSegment.hasComplexLogicReview
                      ? { hasInQueueComplexLogicReview: true }
                      : {}),
                  }
                : {}),
            },
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);
          connectToTerminalEnd(id);
          return { firstId, openExits: [] };
        }

        case 'disconnect': {
          const id = nextNodeId('disc', step.target || 'disconnect');
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          nodes.push({
            id,
            kind: 'disconnect',
            actionType: 'disconnect',
            name: step.label || 'Disconnect Call',
            taskId: ownerTaskRefId,
            terminal: true,
            terminalityEvidence: step.terminalityEvidence || 'explicit_command',
            parameters: {
              reason: step.target || (step.avayaCommand === 'GIVE BUSY' ? 'busy' : 'normal'),
            },
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);
          connectToTerminalEnd(id);
          return { firstId, openExits: [] };
        }

        case 'loop': {
          const id = nextNodeId('loop', step.targetSlug || step.target);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          if (step.currentIndexVarName) markVarUsed(step.currentIndexVarName, id);
          const loopBodySteps =
            step.loopClass !== 'unstructured_cycle' && step.bodySteps ? step.bodySteps : [];
          const loopNode: FlowIRNode = {
            id,
            kind: 'action',
            actionType: 'loop',
            name: step.label || `Loop ${step.target || ''}`,
            taskId: ownerTaskRefId,
            terminal: false,
            bodyNodes: [],
            bodySteps: loopBodySteps,
            parameters: {
              maxLoopCount: step.maxLoopCount ?? 5,
              currentIndexVariable: step.currentIndexVarName,
              isBackwardGoto: Boolean(step.isBackwardGoto),
              ...(step.loopClass ? { loopClass: step.loopClass } : {}),
              ...(step.hasUnstructuredCycle ? { hasUnstructuredCycle: true } : {}),
              bodyStepCount: loopBodySteps.length,
            },
            sourceTrace: trace,
            ...buildCommentFields(),
          };
          nodes.push(loopNode);
          linkFromPending(id);
          if (loopBodySteps.length > 0) {
            const beforeBodyLen = nodes.length;
            const bodyRes = convertStepList(
              loopBodySteps,
              trace.section || sectionName,
              ownerTaskRefId,
              currentCarriedPriority
            );
            const createdBodyNodeIds = nodes.slice(beforeBodyLen).map((bn) => bn.id);
            loopNode.bodyNodes = createdBodyNodeIds;
            loopNode.parameters.bodyNodes = createdBodyNodeIds;
            if (bodyRes.firstId) {
              transitions.push({ from: id, to: bodyRes.firstId, type: 'loopBody' });
              for (const ex of bodyRes.openExits) {
                endNodeUsed = true;
                transitions.push({
                  from: ex.nodeId,
                  to: endNodeId,
                  type: ex.type === 'unconditional' ? 'terminal' : ex.type,
                  ...(ex.matchValue !== undefined ? { matchValue: ex.matchValue } : {}),
                });
              }
            }
          }
          pendingExits = [{ nodeId: id, type: 'unconditional' }];
          break;
        }

        default: {
          // playAudio, updateData, setParticipantData, getParticipantData, playHoldMusic, delay, setPriority, setLanguage, setUuiData, createCallback, menu
          const id = nextNodeId('act', step.targetSlug || step.variableName || step.kind);
          pushStepFindings(id);
          recordTaskNode(ownerTaskRefId, id);
          const unscopedVar = step.variableName?.replace(/^(?:Flow|Task)\./i, '');
          const unscopedExpr = step.expressionValue ? stripScopesFromExpr(step.expressionValue) : undefined;
          if (unscopedVar) markVarUsed(unscopedVar, id);
          if (unscopedExpr) {
            extractReferencedVarNamesFromExpr(unscopedExpr).forEach((vn) => markVarUsed(vn, id));
          }

          if (step.kind === 'setPriority' && targetFlowType !== 'inqueueCall') {
            currentCarriedPriority = Number.isFinite(step.priorityValue)
              ? Math.round(step.priorityValue!)
              : 50;
          }

          const actionType =
            step.kind === 'updateData'
              ? 'assignment'
              : step.kind === 'playAudio'
              ? 'playAudio'
              : step.kind;

          if (step.kind === 'updateData' && unscopedVar) {
            const tv = varByLower.get(unscopedVar.toLowerCase());
            if (tv && tv.provenance !== 'system_context') {
              if (
                step.avayaCommand === 'SET_HOLIDAY_FLAG_TRUE' ||
                step.avayaCommand === 'SET_HOLIDAY_FLAG_FALSE' ||
                step.avayaCommand === 'HOLIDAY_LOOKUP_FAIL_OPEN' ||
                step.avayaCommand === 'HOLIDAY_LOOKUP_TIMEOUT_OPEN'
              ) {
                tv.provenance = 'resolved_external_lookup';
              } else if (tv.provenance !== 'resolved_external_lookup') {
                tv.provenance =
                  step.avayaCommand === 'SET_LOOKUP_MATCH' || step.avayaCommand === 'SET_LOOKUP_NOMATCH'
                    ? 'stub_synthesized'
                    : 'avaya_assigned';
              }
            }
          } else if (step.kind === 'getParticipantData' && unscopedVar) {
            const tv = varByLower.get(unscopedVar.toLowerCase());
            if (tv && tv.provenance === 'unproven') {
              tv.provenance =
                step.avayaCommand === 'DATA_PROVENANCE_READ' ? 'stub_synthesized' : 'avaya_assigned';
            }
          }

          nodes.push({
            id,
            kind: 'action',
            actionType,
            name: step.label || step.kind,
            taskId: ownerTaskRefId,
            terminal: Boolean(step.isTerminal),
            terminalityEvidence: step.isTerminal ? 'explicit_command' : 'non_terminal',
            parameters: {
              ...(unscopedVar ? { targetVariable: unscopedVar } : {}),
              ...(unscopedExpr !== undefined ? { expr: unscopedExpr } : {}),
              ...(step.literalValue !== undefined ? { literalValue: step.literalValue } : {}),
              ...(step.ttsText ? { ttsText: step.ttsText } : {}),
              ...(step.targetSlug ? { target: step.targetSlug } : step.target ? { target: step.target } : {}),
              ...(step.priorityValue !== undefined ? { priority: step.priorityValue } : {}),
              ...(step.originalPriorityValue !== undefined
                ? { originalPriority: step.originalPriorityValue }
                : {}),
              ...(step.priorityMappingMode ? { priorityMappingMode: step.priorityMappingMode } : {}),
              ...(step.priorityScope ? { priorityScope: step.priorityScope } : {}),
              ...(step.delaySeconds !== undefined ? { delaySeconds: step.delaySeconds } : {}),
              ...(step.languageCode ? { language: step.languageCode } : {}),
              ...(step.rawLanguageCode ? { rawLanguage: step.rawLanguageCode } : {}),
              ...(step.isUnmappedLanguage ? { isUnmappedLanguage: true } : {}),
              ...(step.choices && step.choices.length > 0
                ? { choices: step.choices.map((ch) => ({ digit: ch.digit, target: ch.target })) }
                : {}),
            },
            ...(step.kind === 'updateData' || step.kind === 'getParticipantData'
              ? {
                  outputs: unscopedVar
                    ? [{ name: step.kind === 'getParticipantData' ? unscopedVar : 'value', targetVariable: unscopedVar }]
                    : undefined,
                }
              : {}),
            sourceTrace: trace,
            ...buildCommentFields(),
          });
          linkFromPending(id);
          if (step.isTerminal) {
            connectToTerminalEnd(id);
            return { firstId, openExits: [] };
          }
          pendingExits = [{ nodeId: id, type: 'unconditional' }];
          break;
        }
      }
    }

    return { firstId, openExits: pendingExits };
  };

  // Build secondary/reusable tasks first so jumpToReusableTask can target their entry nodes
  const entryTask =
    graph.tasks.find((t) => t.refId === graph.entryTaskRefId) || graph.tasks[0];

  const collectSubscriptProvenanceFindings = (list: MigrationStep[], sectionLabel: string) => {
    for (const st of list) {
      const subFindings = [
        ...(st.provenanceFinding ? [st.provenanceFinding] : []),
        ...(st.additionalFindings || []),
      ];
      for (const sf of subFindings) {
        preFindings.push({
          severity: sf.severity,
          code: sf.code,
          message: sf.message,
          variableName: sf.variableName,
          sourceTrace: {
            script: scriptName,
            section: st.sectionHint || sectionLabel,
            lineStart: Math.max(1, st.lineNumber || 1),
            lineEnd: Math.max(1, st.lineNumber || 1),
          },
        });
      }
      if (st.yesSteps) collectSubscriptProvenanceFindings(st.yesSteps, sectionLabel);
      if (st.noSteps) collectSubscriptProvenanceFindings(st.noSteps, sectionLabel);
      if (st.openSteps) collectSubscriptProvenanceFindings(st.openSteps, sectionLabel);
      if (st.closedSteps) collectSubscriptProvenanceFindings(st.closedSteps, sectionLabel);
      if (st.holidaySteps) collectSubscriptProvenanceFindings(st.holidaySteps, sectionLabel);
      if (st.successSteps) collectSubscriptProvenanceFindings(st.successSteps, sectionLabel);
      if (st.failureSteps) collectSubscriptProvenanceFindings(st.failureSteps, sectionLabel);
      if (st.timeoutSteps) collectSubscriptProvenanceFindings(st.timeoutSteps, sectionLabel);
      if (st.foundSteps) collectSubscriptProvenanceFindings(st.foundSteps, sectionLabel);
      if (st.notFoundSteps) collectSubscriptProvenanceFindings(st.notFoundSteps, sectionLabel);
      if (st.bodySteps) collectSubscriptProvenanceFindings(st.bodySteps, sectionLabel);
      if (st.defaultSteps) collectSubscriptProvenanceFindings(st.defaultSteps, sectionLabel);
      if (st.cases) st.cases.forEach((c) => collectSubscriptProvenanceFindings(c.steps, sectionLabel));
    }
  };

  for (const t of graph.tasks) {
    if (!entryTask || t.refId === entryTask.refId) continue;
    // Skip subscript tasks in main flow graph transitions (they are represented via invokeSubflow dependencies),
    // but still surface any provenance findings (e.g. SWITCH_WITHOUT_SOURCE in CHECK_RESPONSE) into flowIR.findings!
    if (t.kind === 'subscript') {
      collectSubscriptProvenanceFindings(t.steps, t.originalTarget || t.refId);
      continue;
    }
    const subRes = convertStepList(t.steps, t.originalTarget || t.refId, t.refId);
    if (subRes.firstId) {
      taskEntryIdMap.set(t.refId, subRes.firstId);
      for (const ex of subRes.openExits) {
        endNodeUsed = true;
        transitions.push({
          from: ex.nodeId,
          to: endNodeId,
          type: ex.type === 'unconditional' ? 'terminal' : ex.type,
          ...(ex.matchValue !== undefined ? { matchValue: ex.matchValue } : {}),
        });
      }
    }
  }

  // Build Entry Task
  if (entryTask) {
    const mainRes = convertStepList(
      entryTask.steps,
      entryTask.originalTarget || entryTask.refId,
      entryTask.refId
    );
    if (mainRes.firstId) {
      taskEntryIdMap.set(entryTask.refId, mainRes.firstId);
      transitions.push({ from: entryNodeId, to: mainRes.firstId, type: 'unconditional' });
    } else {
      endNodeUsed = true;
      transitions.push({ from: entryNodeId, to: endNodeId, type: 'terminal' });
    }
    for (const ex of mainRes.openExits) {
      endNodeUsed = true;
      transitions.push({
        from: ex.nodeId,
        to: endNodeId,
        type: ex.type === 'unconditional' ? 'terminal' : ex.type,
        ...(ex.matchValue !== undefined ? { matchValue: ex.matchValue } : {}),
      });
    }
  } else {
    endNodeUsed = true;
    transitions.push({ from: entryNodeId, to: endNodeId, type: 'terminal' });
  }

  if (endNodeUsed) {
    nodes.push({
      id: endNodeId,
      kind: 'terminal',
      name: 'End',
      taskId: entryTask?.refId || graph.entryTaskRefId || 'Main_Task',
      terminal: true,
      parameters: {},
      sourceTrace: {
        script: scriptName,
        section: entryTask?.originalTarget || 'Main_Task',
        lineStart: 1,
        lineEnd: 1,
      },
    });
  }

  // Missing subflow source findings (transparently flag unloaded Avaya sub-blocks)
  for (const missingSub of options?.missingSubflows || []) {
    preFindings.push({
      severity: 'WARN',
      code: 'MISSING_SUBFLOW_SOURCE',
      message: `Aufgerufener Baustein "${missingSub}" hat keine geladene .s-Quelldatei im Workspace — als offene Migrationsfrage markiert statt Logik zu erfinden.`,
      sourceTrace: { script: scriptName, lineStart: 1, lineEnd: 1 },
    });
  }

  // Pruned unreachable task audit trail (removed from productive Genesys YAML, documented in report/IR)
  for (const pruned of prunedUnreachableTasks) {
    preFindings.push({
      severity: 'INFO',
      code: 'UNREACHABLE_TASK_PRUNED',
      message: `Unerreichbarer Task "${pruned.refId}" (Quelle: "${pruned.originalTarget}") wurde durch Reachability-GC aus dem produktiven Genesys-YAML entfernt.`,
      sourceTrace: { script: scriptName, section: pruned.originalTarget, lineStart: 1, lineEnd: 1 },
    });
  }

  // Pass-2 WAIT classification diagnostics: source_hint WAITs & any standalone unmapped active WAIT findings
  for (const wh of graph.diagnostics.waitSourceOnlyHints || []) {
    preFindings.push({
      severity: 'INFO',
      code: 'WAIT_SOURCE_ONLY_HINT',
      warningClass: 'source_hint',
      category: 'wait_hint',
      requiresBusinessReview: false,
      message: wh.message,
      sourceTrace: {
        script: scriptName,
        section: wh.section,
        lineStart: Math.max(1, wh.lineNumber || 1),
        lineEnd: Math.max(1, wh.lineNumber || 1),
      },
    });
  }
  for (const aw of graph.diagnostics.activeWaitFindings || []) {
    preFindings.push({
      severity: 'WARN',
      code: 'WAIT_UNMAPPED_ACTIVE_PATH',
      warningClass: 'actionable_migration',
      category: 'wait_hint',
      requiresBusinessReview: true,
      message: aw.message,
      sourceTrace: {
        script: scriptName,
        section: aw.section,
        lineStart: Math.max(1, aw.lineNumber || 1),
        lineEnd: Math.max(1, aw.lineNumber || 1),
      },
    });
  }

  // Merge graph-level FlixCheck & integration risk findings if not already anchored on a step
  const existingPreFindingCodes = new Set(preFindings.map((f) => f.code));
  for (const igf of graph.diagnostics.integrationFindings || []) {
    if (existingPreFindingCodes.has(igf.code)) continue;
    const meta = classifyFlowIRFinding(igf.code);
    preFindings.push({
      severity: igf.severity,
      code: igf.code,
      category: meta.category,
      warningClass: meta.warningClass,
      requiresBusinessReview: meta.requiresBusinessReview,
      message: redactIrStr(igf.message),
      ...(igf.variableName ? { variableName: igf.variableName } : {}),
      sourceTrace: {
        script: scriptName,
        lineStart: Math.max(1, igf.lineNumber || 1),
        lineEnd: Math.max(1, igf.lineNumber || 1),
      },
    });
  }

  const redactParamValue = (val: unknown): unknown => {
    if (typeof val === 'string') return redactIrStr(val);
    if (Array.isArray(val)) return val.map(redactParamValue);
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] =
          typeof v === 'string' && isHardcodedApiSecretAssignment(k, v)
            ? '***redacted***'
            : redactParamValue(v);
      }
      return out;
    }
    return val;
  };

  for (const v of variables) {
    if (typeof v.initialValue === 'string') {
      v.initialValue = isHardcodedApiSecretAssignment(v.name, v.initialValue)
        ? '***redacted***'
        : redactIrStr(v.initialValue);
    }
  }
  for (const n of nodes) {
    n.name = redactIrStr(n.name);
    n.parameters = redactParamValue(n.parameters) as Record<string, unknown>;
    if (n.bodySteps) {
      n.bodySteps = redactParamValue(n.bodySteps) as MigrationStep[];
    }
    if (n.condition) {
      n.condition.expr = redactIrStr(n.condition.expr);
      if (n.condition.sourceExpr) n.condition.sourceExpr = redactIrStr(n.condition.sourceExpr);
    }
    if (n.expression) {
      n.expression.expr = redactIrStr(n.expression.expr);
      if (n.expression.sourceExpr) n.expression.sourceExpr = redactIrStr(n.expression.sourceExpr);
    }
    if (n.inputs) {
      n.inputs = n.inputs.map((inp) => ({
        name: inp.name,
        expr: isHardcodedApiSecretAssignment(inp.name, inp.expr)
          ? '"***redacted***"'
          : redactIrStr(inp.expr),
      }));
    }
    if (n.migrationNote) n.migrationNote = redactIrStr(n.migrationNote);
    if (n.migrationComments) n.migrationComments = n.migrationComments.map(redactIrStr);
    if (n.migrationAnnotations) {
      n.migrationAnnotations = n.migrationAnnotations.map((a) => ({
        ...a,
        lines: a.lines.map(redactIrStr),
      }));
    }
  }

  if (targetFlowType === 'commonModule') {
    const writtenInModule = new Set<string>();
    const readBeforeWriteInModule = new Set<string>();
    for (const n of nodes) {
      const nodeReads = new Set<string>();
      if (n.condition?.expr) {
        extractReferencedVarNamesFromExpr(n.condition.expr).forEach((vn) =>
          nodeReads.add(vn.toLowerCase())
        );
      }
      if (n.expression?.expr) {
        extractReferencedVarNamesFromExpr(n.expression.expr).forEach((vn) =>
          nodeReads.add(vn.toLowerCase())
        );
      }
      if (n.inputs) {
        for (const inp of n.inputs) {
          extractReferencedVarNamesFromExpr(inp.expr).forEach((vn) =>
            nodeReads.add(vn.toLowerCase())
          );
        }
      }
      if (typeof n.parameters?.expr === 'string') {
        extractReferencedVarNamesFromExpr(n.parameters.expr).forEach((vn) =>
          nodeReads.add(vn.toLowerCase())
        );
      }
      for (const rn of nodeReads) {
        if (!writtenInModule.has(rn)) {
          readBeforeWriteInModule.add(rn);
        }
      }
      if (n.outputs) {
        for (const o of n.outputs) {
          if (o.targetVariable) {
            writtenInModule.add(o.targetVariable.replace(/^(?:Flow|Task)\./i, '').toLowerCase());
          }
        }
      }
      const paramTarget = n.parameters?.targetVariable;
      if (
        typeof paramTarget === 'string' &&
        (n.kind === 'collectInput' ||
          n.actionType === 'assignment' ||
          n.actionType === 'getParticipantData' ||
          n.actionType === 'updateData')
      ) {
        writtenInModule.add(paramTarget.replace(/^(?:Flow|Task)\./i, '').toLowerCase());
      }
    }

    for (const v of variables) {
      if (v.scope !== 'flow' || v.category === 'metadata') continue;
      const lower = v.name.toLowerCase();
      if (v.isInput === undefined && readBeforeWriteInModule.has(lower)) {
        v.isInput = true;
      }
      if (
        v.isOutput === undefined &&
        (writtenInModule.has(lower) || v.provenance === 'avaya_assigned')
      ) {
        v.isOutput = true;
      }
    }
  }

  const flowIRTasks: FlowIRTask[] = graph.tasks.map((t) => {
    const taskVarIds: string[] = [];
    for (const tv of t.taskVariables) {
      const cleanTv = tv.name.replace(/^(?:Flow|Task)\./i, '').toLowerCase();
      const irVar = varByLower.get(cleanTv);
      if (irVar && !taskVarIds.includes(irVar.id)) {
        taskVarIds.push(irVar.id);
      }
    }
    return {
      id: `task_${cleanSlug(t.refId, 'task').toLowerCase()}`,
      name: redactIrStr(t.name),
      refId: redactIrStr(t.refId),
      kind: t.kind,
      originalTarget: redactIrStr(t.originalTarget || t.refId),
      ...(t.yamlComment ? { yamlComment: redactIrStr(t.yamlComment) } : {}),
      entryNodeId: taskEntryIdMap.get(t.refId) || null,
      nodeIds: taskNodeIdsByRefId.get(t.refId) || [],
      variableIds: taskVarIds,
      taskVariables: t.taskVariables.map((tv) => ({
        name: redactIrStr(tv.name.replace(/^(?:Flow|Task)\./i, '')),
        dataType: tv.dataType,
        initialValue:
          typeof tv.initialValue === 'string'
            ? isHardcodedApiSecretAssignment(tv.name, tv.initialValue)
              ? '***redacted***'
              : redactIrStr(tv.initialValue)
            : tv.initialValue,
      })),
      steps: redactParamValue(t.steps) as MigrationStep[],
    };
  });

  const flowTypeLabel =
    targetFlowType === 'commonModule'
      ? 'Common Module Flow'
      : targetFlowType === 'inqueueCall'
      ? 'In-Queue Call Flow'
      : 'Inbound Call Flow';

  const ir: FlowIR = {
    meta: {
      flowId: redactIrStr(graph.cleanName),
      sourceSystem: 'Avaya',
      targetSystem: 'Genesys',
      sourceScript: redactIrStr(scriptName),
      entryNodeId,
      entryTaskRefId: redactIrStr(graph.entryTaskRefId || entryTask?.refId || 'Main_Task'),
      description: `Auto-generiert aus Avaya AACC Skript ${redactIrStr(scriptName)} (${flowTypeLabel})`,
      language: activeDefaultLanguage,
      defaultLanguage: activeDefaultLanguage,
      version: '1.2',
      compatibilityStubMode,
      ...(resolvedTargetMode ? { resolvedTargetMode: true } : {}),
      ...(resolvedTargetMode && holidayLookupTarget ? { holidayLookupTarget } : {}),
      targetFlowType,
      ...((options?.priorityMappingPolicy || graph.diagnostics.priorityMappingPolicy)
        ? {
            priorityMappingPolicy:
              options?.priorityMappingPolicy || graph.diagnostics.priorityMappingPolicy,
          }
        : {}),
      supportedLanguages: activeSupportedLanguages,
      ...(activeTargetDivision ? { targetDivision: activeTargetDivision } : {}),
      defaultCountryCallingCode: activeCountryCallingCode,
      audioBindingMode: activeAudioBindingMode,
      ...(activeTargetClassificationOverrides
        ? { targetClassificationOverrides: { ...activeTargetClassificationOverrides } }
        : {}),
      ...(prunedUnreachableTasks.length > 0 ? { prunedUnreachableTasks } : {}),
      ...(graph.diagnostics.inQueueSegments && graph.diagnostics.inQueueSegments.length > 0
        ? {
            inQueueSegments: graph.diagnostics.inQueueSegments.map(toFlowIRInQueueSegment),
          }
        : {}),
    },
    variables,
    tasks: flowIRTasks,
    nodes,
    transitions,
    dependencies: {
      subflows: Array.from(subflowsSet).sort(),
      commonModules: Array.from(commonModulesSet).sort(),
      dataActions: Array.from(dataActionsSet).sort(),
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

  // Run hard validateIR(ir) and merge preFindings cleanly (deduplicated)
  const validation = validateIR(ir);
  const seenKey = new Set<string>();
  const seenVarBeforeSet = new Set<string>();
  const seenDupHoliday = new Set<string>();
  const seenDateReview = new Set<string>();
  const combined: FlowIRFinding[] = [];
  for (const f of [...preFindings, ...validation.findings]) {
    if (f.code === 'VAR_USED_BEFORE_SET' && f.variableName) {
      const varKey = `${f.variableName.toLowerCase()}:${f.sourceTrace?.lineStart || 0}`;
      if (seenVarBeforeSet.has(varKey)) continue;
      seenVarBeforeSet.add(varKey);
    }
    if (f.code === 'DUPLICATE_HOLIDAY_LOGIC') {
      const holKey = `${f.sourceTrace?.lineStart || 0}`;
      if (seenDupHoliday.has(holKey)) continue;
      seenDupHoliday.add(holKey);
    }
    if (f.code === 'DATE_COMPARISON_SEMANTIC_REVIEW') {
      const dateKey = `${f.variableName?.toLowerCase() || ''}:${f.sourceTrace?.lineStart || 0}`;
      if (seenDateReview.has(dateKey)) continue;
      seenDateReview.add(dateKey);
    }
    const safeMsg = redactIrStr(f.message);
    const key = `${f.code}:${f.nodeId || ''}:${f.variableName || ''}:${safeMsg}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    const meta = classifyFlowIRFinding(f.code);
    combined.push({
      ...f,
      message: safeMsg,
      warningClass: normalizeWarningClass(f.warningClass || meta.warningClass),
      category: f.category || meta.category,
      requiresBusinessReview: f.requiresBusinessReview ?? meta.requiresBusinessReview,
    });
  }
  ir.findings = combined;
  return ir;
}

// ============================================================================
// HARTER IR-VALIDATOR: validateIR(ir) — alle 10 verbindlichen Findings-Codes
// ============================================================================

const DUMMY_EXPR_RE =
  /\b(?:Flow\.avayaCondition|avayaCondition|checkResult|cond_check)\s*==\s*(?:true|"true"|'true')/i;

export function validateIR(ir: FlowIR): FlowIRValidationResult {
  const findings: FlowIRFinding[] = [];
  const nodeMap = new Map<string, FlowIRNode>();
  const varMap = new Map<string, FlowIRVariable>();

  const flowVarNames = new Set<string>();
  const taskVarNames = new Set<string>();
  for (const v of ir.variables || []) {
    const lower = v.name.toLowerCase();
    varMap.set(lower, v);
    if (v.scope === 'flow') {
      flowVarNames.add(lower);
    } else if (v.scope === 'task') {
      taskVarNames.add(lower);
    }
  }

  // Scope uniqueness invariant: detect shadow declarations across Flow and Task scopes
  for (const tVarName of taskVarNames) {
    if (flowVarNames.has(tVarName)) {
      const vObj = varMap.get(tVarName);
      findings.push({
        severity: 'WARN',
        code: 'DUPLICATE_VARIABLE_SCOPE',
        variableName: vObj?.name || tVarName,
        message: `Variable "${vObj?.name || tVarName}" ist sowohl im Flow- als auch im Task-Scope modelliert — direkte Flow.*-Wiederverwendung ohne Task-Kopie bevorzugen.`,
        sourceTrace: vObj?.sourceTrace,
      });
    }
  }

  // 1. Entry Node Check (exact 1 entry node)
  const entryNodes: FlowIRNode[] = [];
  for (const n of ir.nodes || []) {
    nodeMap.set(n.id, n);
    if (n.kind === 'entry') entryNodes.push(n);
  }

  if (entryNodes.length !== 1 || !nodeMap.has(ir.meta?.entryNodeId)) {
    findings.push({
      severity: 'ERROR',
      code: 'INVALID_ENTRY_NODE',
      message: `FlowIR benötigt exakt einen Entry-Knoten (gefunden: ${entryNodes.length}, meta.entryNodeId="${ir.meta?.entryNodeId || ''}").`,
    });
  }

  // Build adjacency lists & check broken transition refs
  const outgoing = new Map<string, FlowIRTransition[]>();
  const incoming = new Map<string, FlowIRTransition[]>();
  for (const n of ir.nodes || []) {
    outgoing.set(n.id, []);
    incoming.set(n.id, []);
  }

  for (const tr of ir.transitions || []) {
    const fromNode = nodeMap.get(tr.from);
    const toNode = nodeMap.get(tr.to);
    if (!fromNode || !toNode) {
      findings.push({
        severity: 'ERROR',
        code: 'BROKEN_TRANSITION_REF',
        message: `Transition referenziert unbekannten Knoten (from="${tr.from}", to="${tr.to}").`,
        nodeId: fromNode ? tr.from : undefined,
        sourceTrace: fromNode?.sourceTrace,
      });
      continue;
    }
    outgoing.get(tr.from)!.push(tr);
    incoming.get(tr.to)!.push(tr);
  }

  // 2. Reachability & Path-Sensitive Variable-Write Analysis from Entry
  const reachable = new Set<string>();
  // Track variables guaranteed to be written before reaching node (via BFS union of writes on paths)
  const writtenBeforeNode = new Map<string, Set<string>>();

  const getWritesOfNode = (n: FlowIRNode): string[] => {
    const writes: string[] = [];
    if (n.outputs) {
      for (const o of n.outputs) {
        if (o.targetVariable) writes.push(o.targetVariable.replace(/^(?:Flow|Task)\./i, '').toLowerCase());
      }
    }
    const paramTarget = n.parameters?.targetVariable;
    if (
      typeof paramTarget === 'string' &&
      (n.kind === 'collectInput' ||
        n.actionType === 'assignment' ||
        n.actionType === 'getParticipantData' ||
        n.actionType === 'updateData')
    ) {
      writes.push(paramTarget.replace(/^(?:Flow|Task)\./i, '').toLowerCase());
    }
    return writes;
  };

  if (ir.meta?.entryNodeId && nodeMap.has(ir.meta.entryNodeId)) {
    const initialWritten = new Set<string>();
    // Pre-seeded metadata/system variables or variables with explicit non-empty Avaya initial values
    for (const v of ir.variables || []) {
      if (v.source?.origin === 'system' || v.category === 'metadata') {
        initialWritten.add(v.name.toLowerCase());
      } else if (
        v.type === 'string' &&
        typeof v.initialValue === 'string' &&
        v.initialValue.trim().length > 0
      ) {
        initialWritten.add(v.name.toLowerCase());
      }
    }

    const queue: Array<{ nodeId: string; written: Set<string> }> = [
      { nodeId: ir.meta.entryNodeId, written: initialWritten },
    ];
    let guardSteps = 0;

    while (queue.length > 0 && guardSteps < 5000) {
      guardSteps += 1;
      const { nodeId, written } = queue.shift()!;
      reachable.add(nodeId);

      const prevSet = writtenBeforeNode.get(nodeId);
      if (!prevSet) {
        writtenBeforeNode.set(nodeId, new Set(written));
      } else {
        // Check if any new written vars arrived
        let changed = false;
        for (const w of written) {
          if (!prevSet.has(w)) {
            prevSet.add(w);
            changed = true;
          }
        }
        if (!changed) continue;
      }

      const node = nodeMap.get(nodeId)!;
      const afterNode = new Set(written);
      for (const w of getWritesOfNode(node)) {
        afterNode.add(w);
      }

      for (const tr of outgoing.get(nodeId) || []) {
        queue.push({ nodeId: tr.to, written: afterNode });
      }
    }
  }

  // Track which variables are actually read downstream (for UNRESOLVED_INTEGRATION_OUTPUT)
  const allReadVars = new Set<string>();
  for (const n of ir.nodes || []) {
    if (n.condition?.expr) {
      extractReferencedVarNamesFromExpr(n.condition.expr).forEach((v) =>
        allReadVars.add(v.toLowerCase())
      );
    }
    if (n.expression?.expr) {
      extractReferencedVarNamesFromExpr(n.expression.expr).forEach((v) =>
        allReadVars.add(v.toLowerCase())
      );
    }
    if (n.inputs) {
      for (const inp of n.inputs) {
        extractReferencedVarNamesFromExpr(inp.expr).forEach((v) =>
          allReadVars.add(v.toLowerCase())
        );
      }
    }
    if (typeof n.parameters?.expr === 'string') {
      extractReferencedVarNamesFromExpr(n.parameters.expr).forEach((v) =>
        allReadVars.add(v.toLowerCase())
      );
    }
  }

  // 3. Per-Node Validation Rules (all 10 binding Findings-Codes + structural invariants)
  let terminalNodeCount = 0;
  let decisionCount = 0;
  let switchCount = 0;
  let integrationCount = 0;

  for (const node of ir.nodes || []) {
    const outs = outgoing.get(node.id) || [];
    const writtenSet = writtenBeforeNode.get(node.id) || new Set<string>();

    if (node.terminal || node.kind === 'terminal') {
      terminalNodeCount += 1;
    }

    // Reachability check
    if (reachable.size > 0 && !reachable.has(node.id)) {
      findings.push({
        severity: 'WARN',
        code: 'UNREACHABLE_NODE',
        message: `Knoten "${node.name}" (${node.id}) ist ab "${ir.meta.entryNodeId}" nicht erreichbar.`,
        nodeId: node.id,
        sourceTrace: node.sourceTrace,
      });
    }

    // Rule: SECTION_RENDERED_BLINDLY (Avaya Section_* blindly kept as invokeSubflow/action target)
    if (
      (node.kind === 'invokeSubflow' || node.kind === 'action') &&
      /^Section_/i.test(String(node.parameters?.target || node.name || ''))
    ) {
      findings.push({
        severity: 'WARN',
        code: 'SECTION_RENDERED_BLINDLY',
        message: `Avaya-Abschnitt "${node.parameters?.target || node.name}" wurde 1:1 als Zielsprung übernommen statt graphbasiert aufgelöst.`,
        nodeId: node.id,
        sourceTrace: node.sourceTrace,
      });
    }

    // Rule: terminal node must have 0 outgoing transitions
    if (node.kind === 'terminal' && outs.length > 0) {
      findings.push({
        severity: 'ERROR',
        code: 'TERMINAL_HAS_OUTGOING',
        message: `Terminal-Knoten "${node.name}" (${node.id}) besitzt ${outs.length} ausgehende Kante(n).`,
        nodeId: node.id,
        sourceTrace: node.sourceTrace,
      });
    }

    // Rule: TERMINAL_PATH_CONTINUES (disconnect / terminal transfer must not continue into non-terminal business nodes)
    if (node.terminal && node.kind !== 'terminal') {
      const invalidContinuations = outs.filter((tr) => {
        const target = nodeMap.get(tr.to);
        return tr.type !== 'terminal' || (target && target.kind !== 'terminal');
      });
      if (invalidContinuations.length > 0) {
        findings.push({
          severity: 'ERROR',
          code: 'TERMINAL_PATH_CONTINUES',
          message: `Nach terminalem Knoten "${node.name}" (${node.kind}) folgt ein weiterer fachlicher Pfad (${invalidContinuations.map((c) => c.to).join(', ')}).`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }
    }

    // Rule: Decision checks
    if (node.kind === 'decision') {
      decisionCount += 1;
      const expr = (node.condition?.expr || '').trim();
      const hasTrue = outs.some((tr) => tr.type === 'whenTrue');
      const hasFalse = outs.some((tr) => tr.type === 'whenFalse');

      if (!hasTrue && !hasFalse) {
        findings.push({
          severity: 'ERROR',
          code: 'EMPTY_BRANCH',
          message: `Decision "${node.name}" besitzt weder whenTrue- noch whenFalse-Transition.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      } else if (!hasTrue || !hasFalse) {
        findings.push({
          severity: 'WARN',
          code: 'EMPTY_BRANCH',
          message: `Decision "${node.name}" hat einen leeren Branch (${!hasTrue ? 'whenTrue' : 'whenFalse'} fehlt).`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }

      if (!expr || DUMMY_EXPR_RE.test(expr) || node.parameters?.isFallbackFlag === true) {
        findings.push({
          severity: 'WARN',
          code: 'DUMMY_CONDITION',
          message: `Decision "${node.name}" nutzt eine Platzhalterbedingung ("${expr || 'leer'}") ohne belastbare Quelle.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
        findings.push({
          severity: 'WARN',
          code: 'MISSING_CONDITION_SOURCE',
          message: `Fehlende fachliche Bedingungsquelle in Decision "${node.name}".`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      } else {
        const vars = extractReferencedVarNamesFromExpr(expr);
        for (const vName of vars) {
          const lower = vName.toLowerCase();
          if (!varMap.has(lower)) {
            findings.push({
              severity: 'WARN',
              code: 'VARIABLE_UNDECLARED',
              message: `Variable "${vName}" wird in Decision "${node.name}" geprüft, ist aber nicht in flowIR.variables definiert.`,
              nodeId: node.id,
              variableName: vName,
              sourceTrace: node.sourceTrace,
            });
          } else if (!writtenSet.has(lower)) {
            findings.push({
              severity: 'WARN',
              code: 'VAR_USED_BEFORE_SET',
              message: `Variable "${vName}" wird in Decision "${node.name}" geprüft, aber vorher im Pfad nicht gesetzt.`,
              nodeId: node.id,
              variableName: vName,
              sourceTrace: node.sourceTrace,
            });
          }
        }

        // Semantic DateTime vs. String/List review check (preserved verbatim, flagged for review)
        if (
          /\b(?:GetCurrentDateTimeUtc|DayOfWeek)\s*\(/.test(expr) &&
          /(?:==|!=)/.test(expr)
        ) {
          for (const vName of vars) {
            const vDecl = varMap.get(vName.toLowerCase());
            const isStringOrList =
              vDecl?.type === 'string' ||
              /(?:list|liste|table|tabelle|holiday|feiertag)/i.test(vName);
            if (isStringOrList) {
              findings.push({
                severity: 'WARN',
                code: 'DATE_COMPARISON_SEMANTIC_REVIEW',
                category: 'expression_review',
                requiresBusinessReview: true,
                variableName: vName,
                nodeId: node.id,
                sourceTrace: node.sourceTrace,
                message: `Semantische Datumsprüfung erforderlich (Zeile ${node.sourceTrace?.lineStart || 1}): Decision "${node.name}" vergleicht Zeit-/Datumswert mit "${vName}" ("${expr}"). Für Auditierbarkeit unverändert übernommen; erfordert vor produktivem Architect-Import manuelle Normalisierung.`,
              });
            }
          }
        }
      }
    }

    // Rule: Switch checks
    if (node.kind === 'switch') {
      switchCount += 1;
      const expr = (node.expression?.expr || '').trim();
      const hasCase = outs.some((tr) => tr.type === 'case');
      const hasDefault = outs.some((tr) => tr.type === 'default');

      if (!hasCase && !hasDefault) {
        findings.push({
          severity: 'ERROR',
          code: 'EMPTY_BRANCH',
          message: `Switch "${node.name}" besitzt weder Case- noch Default-Transition.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }

      if (!expr) {
        findings.push({
          severity: 'ERROR',
          code: 'SWITCH_WITHOUT_SOURCE',
          message: `Switch "${node.name}" besitzt keine Eingangsvariable.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      } else {
        const vars = extractReferencedVarNamesFromExpr(expr);
        for (const vName of vars) {
          const lower = vName.toLowerCase();
          if (!varMap.has(lower)) {
            findings.push({
              severity: 'WARN',
              code: 'SWITCH_WITHOUT_SOURCE',
              message: `Switch "${node.name}" wertet undeklarierte Variable "${vName}" ohne Herkunft aus.`,
              nodeId: node.id,
              variableName: vName,
              sourceTrace: node.sourceTrace,
            });
          } else if (!writtenSet.has(lower)) {
            findings.push({
              severity: 'WARN',
              code: 'SWITCH_WITHOUT_SOURCE',
              message: `Switch "${node.name}" wertet Variable "${vName}" aus, deren Quelle vorher im Pfad nicht gesetzt wurde.`,
              nodeId: node.id,
              variableName: vName,
              sourceTrace: node.sourceTrace,
            });
            findings.push({
              severity: 'WARN',
              code: 'VAR_USED_BEFORE_SET',
              message: `Variable "${vName}" wird im Switch "${node.name}" verwendet, bevor sie befüllt wurde.`,
              nodeId: node.id,
              variableName: vName,
              sourceTrace: node.sourceTrace,
            });
          }
        }
      }
    }

    // Rule: DataAction / Integration checks
    if (node.kind === 'dataAction') {
      integrationCount += 1;
      const isDataTable = node.parameters?.isDataTable === true;
      const hasFailure =
        Boolean(node.errorHandling?.onError) || outs.some((tr) => tr.type === 'failure');
      const hasTimeout =
        Boolean(node.errorHandling?.onTimeout) || outs.some((tr) => tr.type === 'timeout');

      if (!hasFailure) {
        findings.push({
          severity: 'WARN',
          code: 'MISSING_ERROR_PATH',
          message: `Integrationsknoten "${node.name}" besitzt keinen Fehlerpfad (onError / failure-Transition).`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }

      if (!isDataTable && !hasTimeout) {
        findings.push({
          severity: 'WARN',
          code: 'MISSING_TIMEOUT_PATH',
          message: `Integrationsknoten "${node.name}" besitzt keinen Timeout-/Fallback-Pfad (onTimeout / timeout-Transition).`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }

      if (!node.outputs || node.outputs.length === 0) {
        findings.push({
          severity: 'WARN',
          code: 'UNRESOLVED_INTEGRATION_OUTPUT',
          message: `Integrationsknoten "${node.name}" mappt keinen Rückgabewert (outputs leer).`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      } else {
        const anyUsed = node.outputs.some((o) =>
          allReadVars.has(o.targetVariable.replace(/^(?:Flow|Task)\./i, '').toLowerCase())
        );
        if (!anyUsed) {
          findings.push({
            severity: 'INFO',
            code: 'UNRESOLVED_INTEGRATION_OUTPUT',
            message: `Output(s) von "${node.name}" (${node.outputs.map((o) => o.targetVariable).join(', ')}) werden im Flow nicht weiter ausgewertet.`,
            nodeId: node.id,
            sourceTrace: node.sourceTrace,
          });
        }
      }
    }

    // Rule: CollectInput checks
    if (node.kind === 'collectInput') {
      const hasTimeoutOrFail =
        Boolean(node.errorHandling?.onTimeout) ||
        outs.some((tr) => tr.type === 'timeout' || tr.type === 'failure');
      if (!hasTimeoutOrFail) {
        findings.push({
          severity: 'WARN',
          code: 'MISSING_TIMEOUT_PATH',
          message: `CollectInput "${node.name}" besitzt keinen Timeout-/Fallback-Pfad.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }
    }

    // Rule: ScheduleCheck empty branch check
    if (node.kind === 'scheduleCheck') {
      const hasOpen = outs.some((tr) => tr.type === 'open');
      const hasClosed = outs.some((tr) => tr.type === 'closed');
      if (!hasOpen || !hasClosed) {
        findings.push({
          severity: 'WARN',
          code: 'EMPTY_BRANCH',
          message: `ScheduleCheck "${node.name}" fehlt ein expliziter ${!hasOpen ? 'open' : 'closed'}-Pfad.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }
    }

    // Rule: invokeSubflow unresolved task reference check
    if (node.kind === 'invokeSubflow' && node.parameters?.unresolvedTaskRef === true) {
      findings.push({
        severity: 'ERROR',
        code: 'UNRESOLVED_TASK_REF',
        message: `Subflow-Aufruf "${node.name}" verweist auf eine fehlende Task-refId.`,
        nodeId: node.id,
        sourceTrace: node.sourceTrace,
      });
    }

    // Rule: VAR_USED_BEFORE_SET in action expressions & dataAction inputs
    if (node.kind === 'action' && typeof node.parameters?.expr === 'string') {
      for (const vName of extractReferencedVarNamesFromExpr(node.parameters.expr)) {
        const lower = vName.toLowerCase();
        if (varMap.has(lower) && !writtenSet.has(lower)) {
          findings.push({
            severity: 'WARN',
            code: 'VAR_USED_BEFORE_SET',
            message: `Variable "${vName}" wird in Aktion "${node.name}" gelesen, aber vorher im Pfad nicht gesetzt.`,
            nodeId: node.id,
            variableName: vName,
            sourceTrace: node.sourceTrace,
          });
        }
      }
    }

    // Rule: Transfer resolvedTargetType check
    if (node.kind === 'transfer') {
      if (!node.resolvedTargetType || node.resolvedTargetType === 'unresolved') {
        findings.push({
          severity: 'WARN',
          code: 'UNRESOLVED_TRANSFER_TARGET',
          message: `Transfer "${node.name}" hat keinen eindeutig auflösbaren Zieltyp (resolvedTargetType="${node.resolvedTargetType || 'unresolved'}").`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        });
      }
    }

    // Rule: commonModule must not contain transfers or createCallback
    if (
      ir.meta?.targetFlowType === 'commonModule' &&
      (node.kind === 'transfer' ||
        (node.kind === 'action' && node.actionType === 'createCallback') ||
        (node.kind !== 'disconnect' &&
          COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS.has(node.actionType || '')))
    ) {
      findings.push({
        severity: 'ERROR',
        code: FINDING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN,
        message: `Common Module "${ir.meta.flowId}" enthält unzulässige Transfer-/Callback-Aktion "${node.actionType || node.name}" (in commonModule verboten).`,
        nodeId: node.id,
        sourceTrace: node.sourceTrace,
      });
    }

    // Rule: GEN-11 unstructured backward GOTO cycle check
    if (
      node.parameters?.hasUnstructuredCycle === true ||
      node.parameters?.loopClass === 'unstructured_cycle'
    ) {
      const existingCycleFinding = (ir.findings || []).find(
        (f) => f.code === FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE && f.nodeId === node.id
      );
      findings.push(
        existingCycleFinding || {
          severity: 'ERROR',
          code: FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE,
          message: `Unstrukturierter Rückwärts-GOTO-Zyklus an Knoten "${node.name}" (${node.id}) kann nicht verlustfrei in eine gültige Architect-Loop-Action gehoben werden.`,
          nodeId: node.id,
          sourceTrace: node.sourceTrace,
        }
      );
    }
  }
  for (const preErr of ir.findings || []) {
    if (
      preErr.code === FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE &&
      !findings.some(
        (f) => f.code === FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE && f.message === preErr.message
      )
    ) {
      findings.push(preErr);
    }
  }

  // Rule: Parallel Holiday Logic check at FlowIR v1.2 level
  const HOLIDAY_SIGNAL_RE = /(?:feiertag|holiday|sonderfeiertag|feiertags?liste)/i;
  const hasScheduleHoliday = (ir.nodes || []).some(
    (n) =>
      n.kind === 'scheduleCheck' &&
      (outgoing.get(n.id) || []).some(
        (tr) => tr.type === 'holiday' && nodeMap.get(tr.to)?.kind !== 'terminal'
      )
  );
  if (hasScheduleHoliday) {
    for (const n of ir.nodes || []) {
      if (n.kind !== 'decision') continue;
      const condText = `${n.condition?.expr || ''} ${n.condition?.sourceExpr || ''} ${n.name}`;
      if (HOLIDAY_SIGNAL_RE.test(condText)) {
        const resolvedMeta = n.parameters?.resolvedHolidayMetadata as
          | {
              originalVariable?: string;
              booleanVarName?: string;
              lookupTarget?: 'dataAction' | 'dataTable';
              targetName?: string;
            }
          | undefined;
        const msg = resolvedMeta
          ? `Parallele Feiertagsquellen (Zeile ${n.sourceTrace?.lineStart || 1}): Neben evaluateScheduleGroup.holiday (Basis-Feiertage der Schedule Group) prüft Decision "${n.name}" die externe Feiertags-DB via ${
              resolvedMeta.lookupTarget === 'dataTable' ? 'Data Table' : 'Data Action'
            } "${resolvedMeta.targetName || 'CheckHolidayByDate'}" -> Flow.${
              resolvedMeta.booleanVarName || 'IsExternalHolidayToday'
            } (Quelle: ${resolvedMeta.originalVariable || 'HolidayDB'}). Sofern beide dieselbe fachliche Feiertags-Bedeutung haben, ist eine Konsolidierung auf eine Single Source of Truth das bevorzugte Zielbild; parallele Beibehaltung nur bei bewusst getrennten Feiertagsarten.`
          : `Mögliche doppelte Feiertagslogik (Zeile ${n.sourceTrace?.lineStart || 1}): Neben evaluateScheduleGroup.holiday existiert Decision "${n.name}" (${n.condition?.expr || ''}). Sofern identisch gemeint, Konsolidierung auf eine Single Source of Truth bevorzugt; sonst beide Pfade fachlich differenziert beibehalten.`;
        findings.push({
          severity: 'WARN',
          code: 'DUPLICATE_HOLIDAY_LOGIC',
          message: msg,
          nodeId: n.id,
          sourceTrace: n.sourceTrace,
        });
      }
    }
  }

  const enrichedFindings: FlowIRFinding[] = findings.map((f) => {
    const meta = classifyFlowIRFinding(f.code);
    return {
      ...f,
      warningClass: normalizeWarningClass(f.warningClass || meta.warningClass),
      category: f.category || meta.category,
      requiresBusinessReview: f.requiresBusinessReview ?? meta.requiresBusinessReview,
    };
  });

  const parity = verifyFlowIRCommentParity({ ...ir, findings: enrichedFindings });
  const errorCount = enrichedFindings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = enrichedFindings.filter((f) => f.severity === 'WARN').length;
  const infoCount = enrichedFindings.filter((f) => f.severity === 'INFO').length;

  return {
    isValid: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
    commentParityOk: parity.isSynchronized,
    findings: enrichedFindings,
    stats: {
      nodeCount: (ir.nodes || []).length,
      transitionCount: (ir.transitions || []).length,
      variableCount: (ir.variables || []).length,
      terminalNodeCount,
      decisionCount,
      switchCount,
      integrationCount,
    },
  };
}

// ============================================================================
// RENDERER 1: renderAvayaView(ir) [modus = "avaya"]
// ============================================================================

export function renderAvayaView(ir: FlowIR): RenderedModeReport {
  const validation = validateIR(ir);
  const allFindings = ir.findings.length > 0 ? ir.findings : validation.findings;
  const modeLabel = ir.meta.compatibilityStubMode
    ? 'Platzhalter-Modus (Opt-In)'
    : ir.meta.resolvedTargetMode
    ? `Quelltreu (Strikt) · Holiday DB (${
        ir.meta.holidayLookupTarget === 'dataTable' ? 'Data Table' : 'Data Action'
      })`
    : 'Quelltreu (Strikt) · Strict Holiday Review';

  const avayaOpenReviewItems = allFindings.filter((f) => {
    const cls = normalizeWarningClass(f.warningClass || classifyFlowIRFinding(f.code).warningClass);
    return cls === 'actionable_migration' || cls === 'semantic_review';
  });
  const avayaHintCleanupItems = allFindings.filter((f) => {
    const cls = normalizeWarningClass(f.warningClass || classifyFlowIRFinding(f.code).warningClass);
    return cls === 'source_hint' || cls === 'informational_cleanup';
  });

  const kurzfazit = `Normalisiertes Avaya-Mapping (${modeLabel}) für "${ir.meta.sourceScript}" (${ir.nodes.length} IR-Knoten, ${ir.transitions.length} Transitionen, ${ir.variables.length} scope-freie Variablen, ${avayaOpenReviewItems.length} Open Review Signals, ${avayaHintCleanupItems.length} Hints/Cleanup).`;

  const annahmenUndOffenePunkte: string[] =
    allFindings.length > 0
      ? allFindings.map((f) => {
          const cls = normalizeWarningClass(
            f.warningClass || classifyFlowIRFinding(f.code).warningClass
          );
          const traceStr = f.sourceTrace
            ? ` [${f.sourceTrace.script}${f.sourceTrace.section ? ` · ${f.sourceTrace.section}` : ''} · Z.${f.sourceTrace.lineStart}]`
            : '';
          return `[${f.severity} · ${f.code} · ${cls}] ${f.message}${traceStr}`;
        })
      : ['Keine offenen Migrationsfragen oder Struktur-Findings im Avaya-IR erkannt.'];

  const lines: string[] = [];
  lines.push('flowIR:');
  lines.push('  meta:');
  lines.push(`    flowId: "${escYaml(ir.meta.flowId)}"`);
  lines.push(`    sourceSystem: "${ir.meta.sourceSystem}"`);
  lines.push(`    targetSystem: "${ir.meta.targetSystem}"`);
  lines.push(`    sourceScript: "${escYaml(ir.meta.sourceScript)}"`);
  lines.push(`    entryNodeId: "${escYaml(ir.meta.entryNodeId)}"`);
  lines.push(`    language: "${escYaml(ir.meta.language)}"`);
  lines.push(`    version: "${ir.meta.version}"`);
  lines.push(`    compatibilityStubMode: ${ir.meta.compatibilityStubMode ? 'true' : 'false'}`);
  if (ir.meta.resolvedTargetMode) {
    lines.push('    resolvedTargetMode: true');
    if (ir.meta.holidayLookupTarget) {
      lines.push(`    holidayLookupTarget: "${ir.meta.holidayLookupTarget}"`);
    }
  }
  if (ir.meta.prunedUnreachableTasks && ir.meta.prunedUnreachableTasks.length > 0) {
    lines.push('    prunedUnreachableTasks:');
    for (const pt of ir.meta.prunedUnreachableTasks) {
      lines.push(`      - refId: "${escYaml(pt.refId)}"`);
      lines.push(`        originalTarget: "${escYaml(pt.originalTarget)}"`);
      lines.push(`        reason: "${escYaml(pt.reason)}"`);
    }
  }
  lines.push('');

  lines.push('  variables:');
  if (ir.variables.length === 0) {
    lines.push('    []');
  } else {
    for (const v of ir.variables) {
      lines.push(`    - id: "${escYaml(v.id)}"`);
      lines.push(`      name: "${escYaml(v.name)}"`);
      lines.push(`      scope: "${v.scope}"`);
      lines.push(`      category: "${v.category}"`);
      if (v.owner) lines.push(`      owner: "${escYaml(v.owner)}"`);
      lines.push(`      type: "${v.type}"`);
      lines.push(
        `      initialValue: ${
          typeof v.initialValue === 'string' ? `"${escYaml(v.initialValue)}"` : String(v.initialValue)
        }`
      );
      if (typeof v.isInput === 'boolean') lines.push(`      isInput: ${v.isInput ? 'true' : 'false'}`);
      if (typeof v.isOutput === 'boolean') lines.push(`      isOutput: ${v.isOutput ? 'true' : 'false'}`);
      lines.push('      source:');
      lines.push(`        origin: "${v.source.origin}"`);
      lines.push(`        originalName: "${escYaml(v.source.originalName)}"`);
      lines.push('      sourceTrace:');
      lines.push(`        script: "${escYaml(v.sourceTrace.script)}"`);
      if (v.sourceTrace.section) lines.push(`        section: "${escYaml(v.sourceTrace.section)}"`);
      lines.push(`        lineStart: ${v.sourceTrace.lineStart}`);
      lines.push(`        lineEnd: ${v.sourceTrace.lineEnd}`);
    }
  }
  lines.push('');

  if (ir.tasks && ir.tasks.length > 0) {
    lines.push('  tasks:');
    for (const t of ir.tasks) {
      lines.push(`    - id: "${escYaml(t.id)}"`);
      lines.push(`      name: "${escYaml(t.name)}"`);
      lines.push(`      refId: "${escYaml(t.refId)}"`);
      lines.push(`      kind: "${t.kind}"`);
      lines.push(`      originalTarget: "${escYaml(t.originalTarget)}"`);
      if (t.entryNodeId) {
        lines.push(`      entryNodeId: "${escYaml(t.entryNodeId)}"`);
      }
      lines.push(`      nodeIds: [${t.nodeIds.map((nid) => `"${escYaml(nid)}"`).join(', ')}]`);
      lines.push(`      variableIds: [${t.variableIds.map((vid) => `"${escYaml(vid)}"`).join(', ')}]`);
    }
    lines.push('');
  }

  lines.push('  nodes:');
  for (const n of ir.nodes) {
    lines.push(`    - id: "${escYaml(n.id)}"`);
    lines.push(`      kind: "${n.kind}"`);
    if (n.actionType) lines.push(`      actionType: "${escYaml(n.actionType)}"`);
    if (n.taskId) lines.push(`      taskId: "${escYaml(n.taskId)}"`);
    lines.push(`      name: "${escYaml(n.name)}"`);
    lines.push(`      terminal: ${n.terminal ? 'true' : 'false'}`);
    if (n.resolvedTargetType) {
      lines.push(`      resolvedTargetType: "${n.resolvedTargetType}"`);
    }
    if (n.carriedPriority !== undefined) {
      lines.push(`      carriedPriority: ${n.carriedPriority}`);
    }
    if (n.bodyNodes && n.bodyNodes.length > 0) {
      lines.push(`      bodyNodes: [${n.bodyNodes.map((bn) => `"${escYaml(bn)}"`).join(', ')}]`);
    }
    if (n.inQueueSegment) {
      lines.push('      inQueueSegment:');
      lines.push(`        sourceQueueTarget: "${escYaml(n.inQueueSegment.sourceQueueTarget)}"`);
      lines.push(`        sourceLineNumber: ${n.inQueueSegment.sourceLineNumber}`);
      lines.push(`        stepCount: ${n.inQueueSegment.steps.length}`);
    }
    if (n.condition) {
      lines.push('      condition:');
      lines.push(`        expr: "${escYaml(n.condition.expr)}"`);
      if (n.condition.sourceExpr) {
        lines.push(`        sourceExpr: "${escYaml(n.condition.sourceExpr)}"`);
      }
    }
    if (n.expression) {
      lines.push('      expression:');
      lines.push(`        expr: "${escYaml(n.expression.expr)}"`);
      if (n.expression.sourceExpr) {
        lines.push(`        sourceExpr: "${escYaml(n.expression.sourceExpr)}"`);
      }
    }
    if (n.integration) {
      lines.push('      integration:');
      lines.push(`        type: "${n.integration.type}"`);
      lines.push(`        sourceSystem: "${n.integration.sourceSystem}"`);
      lines.push(`        targetAction: "${escYaml(n.integration.targetAction)}"`);
    }
    if (n.inputs && n.inputs.length > 0) {
      lines.push('      inputs:');
      for (const inp of n.inputs) {
        lines.push(`        - name: "${escYaml(inp.name)}"`);
        lines.push(`          expr: "${escYaml(inp.expr)}"`);
      }
    }
    if (n.outputs && n.outputs.length > 0) {
      lines.push('      outputs:');
      for (const out of n.outputs) {
        lines.push(`        - name: "${escYaml(out.name)}"`);
        lines.push(`          targetVariable: "${escYaml(out.targetVariable)}"`);
      }
    }
    if (n.errorHandling && (n.errorHandling.onError || n.errorHandling.onTimeout)) {
      lines.push('      errorHandling:');
      if (n.errorHandling.onError) lines.push(`        onError: "${escYaml(n.errorHandling.onError)}"`);
      if (n.errorHandling.onTimeout) lines.push(`        onTimeout: "${escYaml(n.errorHandling.onTimeout)}"`);
    }
    lines.push('      sourceTrace:');
    lines.push(`        script: "${escYaml(n.sourceTrace.script)}"`);
    if (n.sourceTrace.section) lines.push(`        section: "${escYaml(n.sourceTrace.section)}"`);
    lines.push(`        lineStart: ${n.sourceTrace.lineStart}`);
    lines.push(`        lineEnd: ${n.sourceTrace.lineEnd}`);
  }
  lines.push('');

  lines.push('  transitions:');
  for (const tr of ir.transitions) {
    lines.push(`    - from: "${escYaml(tr.from)}"`);
    lines.push(`      to: "${escYaml(tr.to)}"`);
    lines.push(`      type: "${tr.type}"`);
    if (tr.matchValue !== undefined) {
      lines.push(`      matchValue: "${escYaml(tr.matchValue)}"`);
    }
  }
  lines.push('');

  lines.push('  dependencies:');
  lines.push(`    subflows: [${ir.dependencies.subflows.map((s) => `"${escYaml(s)}"`).join(', ')}]`);
  lines.push(`    commonModules: [${ir.dependencies.commonModules.map((s) => `"${escYaml(s)}"`).join(', ')}]`);
  lines.push(`    dataActions: [${ir.dependencies.dataActions.map((s) => `"${escYaml(s)}"`).join(', ')}]`);

  const ergebnisText = lines.join('\n');

  const migrationshinweise: string[] = [];
  if (ir.dependencies.subflows.length > 0) {
    migrationshinweise.push(
      `Aufgerufene Subflows (${ir.dependencies.subflows.join(', ')}): Prüfen, ob als Reusable Task oder Common Module bereitgestellt.`
    );
  }
  if (ir.dependencies.commonModules.length > 0) {
    migrationshinweise.push(
      `Common Modules (${ir.dependencies.commonModules.join(', ')}): In Genesys Cloud Architect vorab anlegen und Input-/Output-Vertrag abstimmen.`
    );
  }
  if (ir.dependencies.dataActions.length > 0) {
    migrationshinweise.push(
      `Externe Integrationen / Data Tables (${ir.dependencies.dataActions.join(', ')}): Input-/Output-Contracts sowie Fehler- und Timeout-Pfade testen.`
    );
  }
  if (migrationshinweise.length === 0) {
    migrationshinweise.push(
      'Keine externen Subflow- oder API-Abhängigkeiten — direkt als kompakter Inbound Call Flow migrierbar.'
    );
  }

  const safeErgebnisText = redactTextWithSecretLiterals(ergebnisText);
  const safeKurzfazit = redactTextWithSecretLiterals(kurzfazit);
  const safeAnnahmen = annahmenUndOffenePunkte.map((x) => redactTextWithSecretLiterals(x));
  const safeHinweise = migrationshinweise.map((x) => redactTextWithSecretLiterals(x));
  const markdownReport = redactTextWithSecretLiterals(
    [
      '## 1. Kurzfazit',
      safeKurzfazit,
      '',
      '## 2. Annahmen / offene Punkte',
      ...safeAnnahmen.map((x) => `- ${x}`),
      '',
      `## 3. Ergebnis (modus=avaya · kanonisches flowIR v${ir.meta.version})`,
      '```yaml',
      safeErgebnisText,
      '```',
      '',
      '## 4. Wichtigste Migrationshinweise',
      ...safeHinweise.map((x) => `- ${x}`),
    ].join('\n')
  );

  return {
    mode: 'avaya',
    kurzfazit: safeKurzfazit,
    annahmenUndOffenePunkte: safeAnnahmen,
    ergebnisText: safeErgebnisText,
    migrationshinweise: safeHinweise,
    markdownReport,
  };
}

// ============================================================================
// RENDERER 2: renderGenesysView(ir) [modus = "genesys"] & EINZIGER ARCHY-EMITTER
// ============================================================================

interface FlowIRArchyEmitContext {
  flowType: GenesysTargetFlowType;
  cleanFlowName: string;
  pendingPriority?: number;
  audioBindingMode?: AudioBindingMode;
}

function flowIRStepListProducesArchyActions(
  steps: MigrationStep[],
  flowType: GenesysTargetFlowType
): boolean {
  return steps.some((st) => {
    if (st.kind === 'delay') return false;
    if ((st.kind === 'playHoldMusic' || st.kind === 'setPriority') && flowType !== 'inqueueCall') {
      return false;
    }
    return true;
  });
}

function emitFlowIRStepList(
  lines: string[],
  steps: MigrationStep[],
  listIndent: number,
  uniqueName: (base: string) => string,
  ctx: FlowIRArchyEmitContext
): void {
  if (steps.length === 0) {
    return;
  }

  let localPendingPriority = ctx.pendingPriority;

  for (const step of steps) {
    const childCtx: FlowIRArchyEmitContext = {
      flowType: ctx.flowType,
      cleanFlowName: ctx.cleanFlowName,
      pendingPriority: localPendingPriority,
      audioBindingMode: ctx.audioBindingMode,
    };
    const propIndent = listIndent + 4;
    const p = ' '.repeat(propIndent);
    const li = ' '.repeat(listIndent);

    const commentLines = formatOrderedMigrationAnnotations(
      step.migrationAnnotations,
      step.yamlComment
    );
    for (const cl of commentLines) {
      lines.push(`${li}# ${cl}`);
    }

    switch (step.kind) {
      case 'playAudio': {
        const promptSlug = step.targetSlug || cleanSlug(step.target || 'Prompt', 'Prompt');
        const actName = uniqueName(`Play Prompt.${promptSlug}`);
        const tts = escYaml(step.ttsText || `Ansage Prompt.${promptSlug}`);
        const bindMode = step.audioBindingMode || childCtx.audioBindingMode || DEFAULT_AUDIO_BINDING_MODE;
        lines.push(`${li}- playAudio:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}audio:`);
        if (bindMode === 'user_prompt_ref') {
          lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escYaml(promptSlug)}, true)"`);
        } else {
          lines.push(`${p}  tts: "${tts}"`);
        }
        break;
      }

      case 'collectInput': {
        const promptSlug = step.targetSlug || cleanSlug(step.target || 'DTMF_Input', 'DTMF_Input');
        const actName = uniqueName(`Collect Input ${promptSlug}`);
        const inputVarRef = step.inputVarRef || 'Task.collectedDigits';
        const spec = step.digitSpec || { mode: 'exact', exact: 1 };
        const noEntrySec = step.noEntryTimeoutSec ?? 5;
        const interDigitSec = step.interDigitTimeoutSec ?? 3;
        const bindMode = step.audioBindingMode || childCtx.audioBindingMode || DEFAULT_AUDIO_BINDING_MODE;

        lines.push(`${li}- collectInput:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}inputAudio:`);
        if (bindMode === 'user_prompt_ref') {
          lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escYaml(promptSlug)}, true)"`);
        } else {
          lines.push(
            `${p}  tts: "${escYaml(step.ttsText || `Bitte Eingabe fuer ${promptSlug} vornehmen.`)}"`
          );
        }
        lines.push(`${p}inputData:`);
        lines.push(`${p}  var: ${inputVarRef}`);
        lines.push(`${p}numberOfDigits:`);
        if (spec.mode === 'exact' && spec.exact) {
          lines.push(`${p}  exact:`);
          lines.push(`${p}    lit: ${spec.exact}`);
        } else {
          lines.push(`${p}  min:`);
          lines.push(`${p}    lit: ${spec.min ?? 1}`);
          lines.push(`${p}  max:`);
          lines.push(`${p}    lit: ${spec.max ?? 16}`);
        }
        lines.push(`${p}noEntryTimeout:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    seconds: ${noEntrySec}`);
        lines.push(`${p}interDigitTimeout:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    seconds: ${interDigitSec}`);
        if (step.terminatingCharacter) {
          lines.push(`${p}terminatingCharacter:`);
          lines.push(`${p}  lit: "${escYaml(step.terminatingCharacter)}"`);
        }
        lines.push(`${p}noEntryAudio:`);
        lines.push(`${p}  tts: "${escYaml(step.noEntryTts || 'Es wurde keine Eingabe erkannt.')}"`);
        lines.push(`${p}noMatchAudio:`);
        lines.push(`${p}  tts: "${escYaml(step.noMatchTts || 'Ungueltige Eingabe.')}"`);

        const successSteps = step.successSteps || [];
        const failureSteps =
          step.failureSteps && step.failureSteps.length > 0
            ? step.failureSteps
            : [
                {
                  id: `${step.id}_fail`,
                  kind: 'disconnect' as const,
                  lineNumber: step.lineNumber,
                  avayaCommand: 'COLLECT_FAILURE',
                  label: 'Disconnect (Input Timeout)',
                  target: 'Input_Timeout',
                  isTerminal: true,
                },
              ];

        lines.push(`${p}outputs:`);
        lines.push(`${p}  success:`);
        if (flowIRStepListProducesArchyActions(successSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, successSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (successSteps.length > 0) {
            emitFlowIRStepList(lines, successSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    # HINWEIS: Eingabe steht in ${inputVarRef} fuer Folgeaktionen bereit.`);
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  failure:`);
        lines.push(`${p}    actions:`);
        emitFlowIRStepList(lines, failureSteps, propIndent + 6, uniqueName, childCtx);
        break;
      }

      case 'menu': {
        const menuSlug = step.targetSlug || cleanSlug(step.target || 'IVR_Menu', 'IVR_Menu');
        const actName = uniqueName(`Menu ${menuSlug}`);
        const bindMode = step.audioBindingMode || childCtx.audioBindingMode || DEFAULT_AUDIO_BINDING_MODE;
        lines.push(`${li}- menu:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}audio:`);
        if (bindMode === 'user_prompt_ref') {
          lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escYaml(menuSlug)}, true)"`);
        } else {
          lines.push(`${p}  tts: "${escYaml(step.ttsText || `Auswahlmenue ${menuSlug}`)}"`);
        }
        if (step.choices && step.choices.length > 0) {
          lines.push(`${p}choices:`);
          for (const ch of step.choices) {
            lines.push(`${p}  - choice:`);
            lines.push(`${p}      dtmf: "${escYaml(String(ch.digit || '1'))}"`);
            lines.push(`${p}      name: "${escYaml(String(ch.target || 'Option'))}"`);
          }
        }
        break;
      }

      case 'callDataAction': {
        const category = step.dataActionCategory || 'Oracle_Integration';
        const targetSlug = step.targetSlug || cleanSlug(step.target || category, 'ExternalAction');
        const prefixLabel =
          category === 'FlixCheck_API'
            ? 'FlixCheck'
            : category === 'Genesys_Cloud_Data_Actions'
            ? 'QueueObs'
            : category === 'Holiday_Service' || category === 'External_Holiday_Integration'
            ? 'ExternalHoliday'
            : 'Oracle';
        const actName = uniqueName(`${prefixLabel} ${targetSlug}`);

        lines.push(`${li}- callDataAction:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}dataAction:`);
        lines.push(`${p}  category: "${category}"`);
        lines.push(`${p}  dataAction: "${escYaml(targetSlug)}"`);

        const inputs =
          step.dataActionInputs && step.dataActionInputs.length > 0
            ? step.dataActionInputs
            : [{ name: 'callerAni', expr: 'Call.Ani' }];
        lines.push(`${p}inputs:`);
        for (const inp of inputs) {
          lines.push(`${p}  - input:`);
          lines.push(`${p}      name: "${escYaml(inp.name)}"`);
          lines.push(`${p}      value:`);
          lines.push(`${p}        exp: "${escYaml(inp.expr)}"`);
        }

        const outMappings = step.dataActionOutputs || [];
        if (outMappings.length > 0) {
          lines.push(`${p}successOutputs:`);
          for (const om of outMappings) {
            lines.push(`${p}  - output:`);
            lines.push(`${p}      name: "${escYaml(om.field)}"`);
            lines.push(`${p}      variable: ${om.targetVarRef}`);
          }
        }

        const successSteps = step.successSteps || [];
        const failureSteps =
          step.failureSteps && step.failureSteps.length > 0
            ? step.failureSteps
            : [
                {
                  id: `${step.id}_err`,
                  kind: 'disconnect' as const,
                  lineNumber: step.lineNumber,
                  avayaCommand: 'API_FAILURE',
                  label: `Disconnect (${prefixLabel} Failure)`,
                  target: `${prefixLabel}_Failure`,
                  isTerminal: true,
                },
              ];
        const timeoutSteps =
          step.timeoutSteps && step.timeoutSteps.length > 0
            ? step.timeoutSteps
            : [
                {
                  id: `${step.id}_to`,
                  kind: 'disconnect' as const,
                  lineNumber: step.lineNumber,
                  avayaCommand: 'API_TIMEOUT',
                  label: `Disconnect (${prefixLabel} Timeout)`,
                  target: `${prefixLabel}_Timeout`,
                  isTerminal: true,
                },
              ];

        lines.push(`${p}outputs:`);
        lines.push(`${p}  success:`);
        if (flowIRStepListProducesArchyActions(successSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, successSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (successSteps.length > 0) {
            emitFlowIRStepList(lines, successSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(
            `${p}    # HINWEIS: Rueckgabewerte stehen ueber successOutputs fuer nachfolgende Entscheidungen bereit.`
          );
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  failure:`);
        lines.push(`${p}    actions:`);
        emitFlowIRStepList(lines, failureSteps, propIndent + 6, uniqueName, childCtx);
        lines.push(`${p}  timeout:`);
        lines.push(`${p}    actions:`);
        emitFlowIRStepList(lines, timeoutSteps, propIndent + 6, uniqueName, childCtx);
        break;
      }

      case 'callCommonModule': {
        const modSlug = step.targetSlug || cleanSlug(step.target || 'CommonModule', 'CommonModule');
        const actName = uniqueName(`Call CommonModule ${modSlug}`);
        lines.push(`${li}- callCommonModule:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}commonModule:`);
        lines.push(`${p}  name: "${escYaml(modSlug)}"`);
        break;
      }

      case 'callTask': {
        const taskRef =
          step.targetTaskRefId || step.targetSlug || cleanSlug(step.target || 'SubTask', 'SubTask');
        const actName = uniqueName(`Call Task ${taskRef}`);
        lines.push(`${li}- callTask:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}targetTaskRef: "/${childCtx.flowType}/tasks/task[${escYaml(taskRef)}]"`);
        break;
      }

      case 'jumpToReusableTask': {
        const taskRef =
          step.targetTaskRefId ||
          step.targetSlug ||
          cleanSlug(step.target || 'TargetTask', 'TargetTask');
        const actName = uniqueName(`Jump to ${taskRef}`);
        lines.push(`${li}- jumpToReusableTask:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}targetTaskRef: "/${childCtx.flowType}/tasks/task[${escYaml(taskRef)}]"`);
        break;
      }

      case 'decision': {
        const condName = escYaml(step.conditionLabel || step.target || 'Branch');
        const actName = uniqueName(`Check ${condName}`);
        const condExp = escYaml(
          step.expression ||
            (step.isEmergencyCheck ? 'Flow.emergencyOverride == true' : 'Flow.cond_check == true')
        );
        const yesSteps = step.yesSteps || [];
        const noSteps = step.noSteps || [];

        lines.push(`${li}- decision:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}condition:`);
        lines.push(`${p}  exp: "${condExp}"`);
        lines.push(`${p}outputs:`);
        lines.push(`${p}  yes:`);
        if (flowIRStepListProducesArchyActions(yesSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, yesSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (yesSteps.length > 0) {
            emitFlowIRStepList(lines, yesSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  no:`);
        if (flowIRStepListProducesArchyActions(noSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, noSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (noSteps.length > 0) {
            emitFlowIRStepList(lines, noSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        break;
      }

      case 'switch': {
        const switchVarRef = step.variableRef || step.expression || 'Task.collectedDigits';
        const actName = uniqueName(`Switch ${step.variableName || 'Selection'}`);
        const cases = step.cases || [];
        const defaultSteps = step.defaultSteps || [];

        lines.push(`${li}- switch:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}evaluate:`);
        lines.push(`${p}  firstTrue: true`);
        if (cases.length > 0) {
          lines.push(`${p}cases:`);
          for (const c of cases) {
            const valEsc = escYaml(c.value);
            lines.push(`${p}  - case:`);
            lines.push(`${p}      value:`);
            lines.push(`${p}        exp: "${escYaml(switchVarRef)} == \\"${valEsc}\\""`);
            if (flowIRStepListProducesArchyActions(c.steps, childCtx.flowType)) {
              lines.push(`${p}      actions:`);
              emitFlowIRStepList(lines, c.steps, propIndent + 8, uniqueName, childCtx);
            } else {
              if (c.steps.length > 0) {
                emitFlowIRStepList(lines, c.steps, propIndent + 6, uniqueName, childCtx);
              }
              lines.push(`${p}      actions: []`);
            }
          }
        }
        lines.push(`${p}default:`);
        if (flowIRStepListProducesArchyActions(defaultSteps, childCtx.flowType)) {
          lines.push(`${p}  actions:`);
          emitFlowIRStepList(lines, defaultSteps, propIndent + 4, uniqueName, childCtx);
        } else {
          if (defaultSteps.length > 0) {
            emitFlowIRStepList(lines, defaultSteps, propIndent + 2, uniqueName, childCtx);
          }
          lines.push(`${p}  actions: []`);
        }
        break;
      }

      case 'loop': {
        const loopSlug = step.targetSlug || cleanSlug(step.target || 'SectionLoop', 'SectionLoop');
        const actName = uniqueName(`Loop ${loopSlug}`);
        const bodySteps = step.bodySteps || [];
        lines.push(`${li}- loop:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}maxLoopCount: ${step.maxLoopCount ?? 5}`);
        if (step.currentIndexVarName) {
          lines.push(`${p}currentIndexDataName: "Task.${escYaml(step.currentIndexVarName)}"`);
        }
        if (flowIRStepListProducesArchyActions(bodySteps, childCtx.flowType)) {
          lines.push(`${p}actions:`);
          emitFlowIRStepList(lines, bodySteps, propIndent + 2, uniqueName, childCtx);
        } else {
          if (bodySteps.length > 0) {
            emitFlowIRStepList(lines, bodySteps, propIndent, uniqueName, childCtx);
          }
          lines.push(`${p}actions: []`);
        }
        break;
      }

      case 'setParticipantData': {
        const cvName = cleanSlug(step.variableName || 'CV_Data', 'CV_Data');
        const valExpr = step.expressionValue || step.variableRef || `Flow.${cvName}`;
        const actName = uniqueName(`Set Participant Data ${cvName}`);
        lines.push(`${li}- setParticipantData:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}attributes:`);
        lines.push(`${p}  - attribute:`);
        lines.push(`${p}      name: "${escYaml(cvName)}"`);
        lines.push(`${p}      value:`);
        lines.push(`${p}        exp: "${escYaml(valExpr)}"`);
        break;
      }

      case 'getParticipantData': {
        const cvName = cleanSlug(step.variableName || 'CV_Data', 'CV_Data');
        const targetVar = step.variableRef || `Flow.${cvName}`;
        const actName = uniqueName(`Get Participant Data ${cvName}`);
        lines.push(`${li}- getParticipantData:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}attributes:`);
        lines.push(`${p}  - attribute:`);
        lines.push(`${p}      name: "${escYaml(cvName)}"`);
        lines.push(`${p}      variable: ${escYaml(targetVar)}`);
        break;
      }

      case 'updateData': {
        const varRef = step.variableRef || 'Flow.avayaOriginScript';
        const stmtType =
          step.variableDataType === 'integer'
            ? 'integer'
            : step.variableDataType === 'boolean'
            ? 'boolean'
            : 'string';
        const actName = uniqueName(`Update ${step.variableName || varRef}`);
        lines.push(`${li}- updateData:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}statements:`);
        lines.push(`${p}  - ${stmtType}:`);
        lines.push(`${p}      variable: ${escYaml(varRef)}`);
        lines.push(`${p}      value:`);
        if (step.expressionValue) {
          lines.push(`${p}        exp: "${escYaml(step.expressionValue)}"`);
        } else if (stmtType === 'integer') {
          lines.push(`${p}        lit: ${Number(step.literalValue) || 0}`);
        } else if (stmtType === 'boolean') {
          lines.push(`${p}        lit: ${step.literalValue === true ? 'true' : 'false'}`);
        } else {
          lines.push(`${p}        lit: "${escYaml(String(step.literalValue ?? ''))}"`);
        }
        break;
      }

      case 'transferToAcd': {
        if (childCtx.flowType === 'commonModule') {
          lines.push(
            `${li}# GENESYS-REGEL (commonModule): "transferToAcd" ist in Common Modules verboten — Weiterleitung in aufrufenden Flow verlagern.`
          );
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqueName(`End Task (${step.target || 'Transfer'})`)}"`);
          break;
        }
        const queueName = step.targetSlug || cleanSlug(step.target || 'Default_Queue', 'Default_Queue');
        const actName = uniqueName(
          step.isMultiSkillset ? `Queue + Bullseye ${queueName}` : `Transfer to ACD ${queueName}`
        );
        const effectivePriority = Number.isFinite(step.priorityValue)
          ? Math.round(step.priorityValue!)
          : localPendingPriority;
        lines.push(`${li}- transferToAcd:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}targetQueue:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escYaml(queueName)}"`);
        if (effectivePriority !== undefined && Number.isFinite(effectivePriority)) {
          lines.push(`${p}priority:`);
          lines.push(`${p}  lit: ${effectivePriority}`);
        }
        if (step.isMultiSkillset && step.skills && step.skills.length > 0) {
          lines.push(`${p}skills:`);
          for (const skill of step.skills) {
            const skillSlug = cleanSlug(skill, 'Skill');
            lines.push(`${p}  - lit:`);
            lines.push(`${p}      name: "${escYaml(skillSlug)}"`);
          }
        }
        lines.push(`${p}failureTransferAudio:`);
        lines.push(
          `${p}  tts: "Die Weiterleitung an die Warteschlange ${escYaml(queueName)} ist fehlgeschlagen."`
        );
        break;
      }

      case 'transferToNumber': {
        if (childCtx.flowType === 'commonModule') {
          lines.push(
            `${li}# GENESYS-REGEL (commonModule): "transferToNumber" ist in Common Modules verboten — Weiterleitung in aufrufenden Flow verlagern.`
          );
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqueName(`End Task (${step.target || 'Transfer'})`)}"`);
          break;
        }
        const e164 = escYaml(step.normalizedE164 || step.target || '+490000000');
        const actName = uniqueName(`Transfer to External ${e164}`);
        lines.push(`${li}- transferToNumber:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}targetNumber:`);
        lines.push(`${p}  lit: "${e164}"`);
        lines.push(`${p}failureTransferAudio:`);
        lines.push(`${p}  tts: "Die externe Weiterleitung konnte nicht aufgebaut werden."`);
        break;
      }

      case 'disconnect': {
        if (childCtx.flowType === 'commonModule') {
          const label = step.target ? `End Task (${step.target})` : 'End Common Module Task';
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqueName(label)}"`);
        } else {
          const label = step.target ? `Disconnect (${step.target})` : 'Disconnect Call';
          const actName = uniqueName(label);
          lines.push(`${li}- disconnect:`);
          lines.push(`${p}name: "${actName}"`);
        }
        break;
      }

      case 'evaluateScheduleGroup': {
        const sgSlug =
          step.targetSlug || cleanSlug(step.target || 'Default_ScheduleGroup', 'Default_ScheduleGroup');
        const actName = uniqueName(`Evaluate ${sgSlug}`);
        const openSteps = step.openSteps || [];
        const closedSteps = step.closedSteps || [];
        const holidaySteps = step.holidaySteps || [];

        lines.push(`${li}- evaluateScheduleGroup:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}scheduleGroup:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escYaml(sgSlug)}"`);
        lines.push(`${p}outputs:`);
        lines.push(`${p}  open:`);
        if (flowIRStepListProducesArchyActions(openSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, openSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (openSteps.length > 0) {
            emitFlowIRStepList(lines, openSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  closed:`);
        if (flowIRStepListProducesArchyActions(closedSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, closedSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (closedSteps.length > 0) {
            emitFlowIRStepList(lines, closedSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  holiday:`);
        if (flowIRStepListProducesArchyActions(holidaySteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, holidaySteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (holidaySteps.length > 0) {
            emitFlowIRStepList(lines, holidaySteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        break;
      }

      case 'playHoldMusic': {
        const musicSlug = step.targetSlug || cleanSlug(step.target || 'Hold_Music', 'Hold_Music');
        if (childCtx.flowType === 'inqueueCall') {
          const actName = uniqueName(`Hold Music ${musicSlug}`);
          lines.push(`${li}- holdMusic:`);
          lines.push(`${p}name: "${actName}"`);
          lines.push(`${p}audio:`);
          lines.push(`${p}  tts: "Wartemusik ${escYaml(musicSlug)} (In-Queue Flow)"`);
        } else {
          lines.push(
            `${li}# GENESYS-REGEL (In-Queue Flow erforderlich): Wartemusik "${escYaml(musicSlug)}" (Avaya ${escYaml(step.avayaCommand || 'GIVE MUSIC')}, Z.${step.lineNumber}) ist im ${childCtx.flowType} nicht zulaessig und wurde in den Begleit-Flow "${childCtx.cleanFlowName}_InQueue.yaml" ausgelagert.`
          );
        }
        break;
      }

      case 'delay': {
        const secs = Math.max(1, Math.round(step.delaySeconds || 10));
        lines.push(
          `${li}# GENESYS-REGEL (Kein natives delay in Architect): Avaya WAIT ${secs}s (Z.${step.lineNumber}) -> kurze Pause ueber AddAudioBlank(${secs * 1000}) oder Warteschleife im Begleit-Flow "${childCtx.cleanFlowName}_InQueue.yaml" umsetzen.`
        );
        break;
      }

      case 'setPriority': {
        const prio = Number.isFinite(step.priorityValue) ? Math.round(step.priorityValue!) : 50;
        const rawPrioNote =
          step.originalPriorityValue !== undefined && step.originalPriorityValue !== prio
            ? ` [inverted_linear: Avaya ${step.originalPriorityValue} -> Genesys ${prio}]`
            : '';
        if (childCtx.flowType === 'inqueueCall') {
          const actName = uniqueName(`Set Priority ${prio}`);
          lines.push(`${li}- setPriority:`);
          lines.push(`${p}name: "${actName}"`);
          lines.push(`${p}priority:`);
          lines.push(`${p}  lit: ${prio}`);
        } else {
          localPendingPriority = prio;
          lines.push(
            `${li}# GENESYS-REGEL (Prioritaet): Start-Prioritaet ${prio}${rawPrioNote} (Z.${step.lineNumber}) wird im Inbound-Flow direkt an transferToAcd.priority uebergeben (eigenstaendiges setPriority existiert nur im In-Queue Flow).`
          );
        }
        break;
      }

      case 'createCallback': {
        if (childCtx.flowType === 'commonModule') {
          lines.push(
            `${li}# GENESYS-REGEL (commonModule): "createCallback" ist in Common Modules verboten — Callback-Erstellung in aufrufenden Flow verlagern.`
          );
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqueName(`End Task (${step.target || 'Callback'})`)}"`);
          break;
        }
        const cbQueue = step.targetSlug || cleanSlug(step.target || 'Callback_Queue', 'Callback_Queue');
        const actName = uniqueName(`Offer Callback ${cbQueue}`);
        lines.push(`${li}- createCallback:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}queue:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escYaml(cbQueue)}"`);
        lines.push(`${p}callbackNumber:`);
        lines.push(`${p}  exp: "Call.Ani"`);
        lines.push(`${p}outputs:`);
        lines.push(`${p}  success:`);
        if (
          step.successSteps &&
          flowIRStepListProducesArchyActions(step.successSteps, childCtx.flowType)
        ) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, step.successSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  failure:`);
        if (
          step.failureSteps &&
          flowIRStepListProducesArchyActions(step.failureSteps, childCtx.flowType)
        ) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, step.failureSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          lines.push(`${p}    actions: []`);
        }
        break;
      }

      case 'transferToVoicemail': {
        if (childCtx.flowType === 'commonModule') {
          lines.push(
            `${li}# GENESYS-REGEL (commonModule): "transferToVoicemail" ist in Common Modules verboten — Weiterleitung in aufrufenden Flow verlagern.`
          );
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqueName(`End Task (${step.target || 'Voicemail'})`)}"`);
          break;
        }
        const vmQueue = step.targetSlug || cleanSlug(step.target || 'Voicemail_Queue', 'Voicemail_Queue');
        const actName = uniqueName(`Transfer to Voicemail ${vmQueue}`);
        lines.push(`${li}- transferToVoicemail:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}targetQueue:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escYaml(vmQueue)}"`);
        break;
      }

      case 'setLanguage': {
        const langCode = escYaml(step.languageCode || 'de-de');
        const actName = uniqueName(`Set Language ${langCode}`);
        lines.push(`${li}- setLanguage:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}language:`);
        lines.push(`${p}  lit: "${langCode}"`);
        break;
      }

      case 'callDataTableLookup': {
        const dtSlug =
          step.targetSlug || cleanSlug(step.target || 'Routing_DataTable', 'Routing_DataTable');
        const keyExp = escYaml(step.dataTableKey || 'Call.Dnis');
        const actName = uniqueName(`Lookup ${dtSlug}`);
        const foundSteps = step.foundSteps || [];
        const notFoundSteps = step.notFoundSteps || [];
        lines.push(`${li}- callDataTableLookup:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}dataTable:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escYaml(dtSlug)}"`);
        lines.push(`${p}lookupKey:`);
        lines.push(`${p}  exp: "${keyExp}"`);
        lines.push(`${p}outputs:`);
        lines.push(`${p}  found:`);
        if (flowIRStepListProducesArchyActions(foundSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, foundSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (foundSteps.length > 0) {
            emitFlowIRStepList(lines, foundSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  notFound:`);
        if (flowIRStepListProducesArchyActions(notFoundSteps, childCtx.flowType)) {
          lines.push(`${p}    actions:`);
          emitFlowIRStepList(lines, notFoundSteps, propIndent + 6, uniqueName, childCtx);
        } else {
          if (notFoundSteps.length > 0) {
            emitFlowIRStepList(lines, notFoundSteps, propIndent + 4, uniqueName, childCtx);
          }
          lines.push(`${p}    actions: []`);
        }
        break;
      }

      case 'setUuiData': {
        const uuiExp = escYaml(step.expressionValue || 'Call.UserToUserInformation');
        const actName = uniqueName(`Set UUI ${step.target || 'SIP_UUI'}`);
        lines.push(`${li}- setUuiData:`);
        lines.push(`${p}name: "${actName}"`);
        lines.push(`${p}uuiData:`);
        lines.push(`${p}  exp: "${uuiExp}"`);
        break;
      }
    }
  }
}

/**
 * Einziger produktiver Archy-YAML-Emitter auf Basis von FlowIR v1.2 (bzw. abwärtskompatibel mit v1.1).
 * Rendert direkt aus einem beliebigen (auch manuell erzeugten) FlowIR ein
 * strikt regelkonformes Genesys Cloud Architect Archy YAML.
 * Wendet Flow./Task.-Scopes erst beim Rendern an und erzwingt alle harten Render-Regeln.
 */
export function renderArchyYamlFromFlowIR(ir: FlowIR): string {
  const nodeMap = new Map<string, FlowIRNode>();
  const outgoing = new Map<string, FlowIRTransition[]>();
  for (const n of ir.nodes) {
    nodeMap.set(n.id, n);
    outgoing.set(n.id, []);
  }
  for (const tr of ir.transitions) {
    if (outgoing.has(tr.from)) {
      outgoing.get(tr.from)!.push(tr);
    }
  }

  const nameCounts = new Map<string, number>();
  const uniqName = (base: string): string => {
    const clean = escYaml(base || 'Action').slice(0, 80) || 'Action';
    const key = clean.toLowerCase();
    const prev = nameCounts.get(key) || 0;
    nameCounts.set(key, prev + 1);
    return prev === 0 ? clean : `${clean} (${prev + 1})`;
  };

  const flowVars = ir.variables.filter((v) => v.scope === 'flow');
  const taskVars = ir.variables.filter((v) => v.scope === 'task');
  const rootFlowType: GenesysTargetFlowType =
    ir.meta.targetFlowType === 'commonModule' || ir.meta.targetFlowType === 'inqueueCall'
      ? ir.meta.targetFlowType
      : 'inboundCall';
  const cleanFlowName = cleanSlug(ir.meta.flowId, 'Genesys_Flow');
  const defaultLang = normalizeAvayaLanguageCode(
    ir.meta.defaultLanguage || ir.meta.language || DEFAULT_ARCHY_LANGUAGE,
    DEFAULT_ARCHY_LANGUAGE
  ).languageCode;
  const audioBindingMode: AudioBindingMode =
    ir.meta.audioBindingMode === 'user_prompt_ref'
      ? 'user_prompt_ref'
      : DEFAULT_AUDIO_BINDING_MODE;
  const hasSetLanguageNode = ir.nodes.some(
    (n) => n.kind === 'action' && n.actionType === 'setLanguage'
  );
  const supportedLangSet = new Set<string>([
    defaultLang,
    ...(ir.meta.supportedLanguages || []),
  ]);
  for (const n of ir.nodes) {
    if (n.kind === 'action' && n.actionType === 'setLanguage' && typeof n.parameters?.language === 'string') {
      const norm = normalizeAvayaLanguageCode(n.parameters.language, defaultLang);
      supportedLangSet.add(norm.languageCode);
    }
  }
  const entryTaskRefId = cleanSlug(ir.meta.entryTaskRefId || 'Main_Task', 'Main_Task');
  const lines: string[] = [];

  lines.push(`${rootFlowType}:`);
  lines.push(`  name: ${cleanFlowName}`);
  if (ir.meta.targetDivision && ir.meta.targetDivision.trim()) {
    lines.push(`  division: "${escYaml(ir.meta.targetDivision.trim())}"`);
  }
  lines.push(
    `  description: "${escYaml(
      ir.meta.description || `Generiert aus flowIR v${ir.meta.version} (${ir.meta.sourceScript})`
    )}"`
  );
  lines.push(`  defaultLanguage: ${defaultLang}`);
  if (hasSetLanguageNode || supportedLangSet.size > 1) {
    lines.push(`  supportedLanguages:`);
    for (const langTag of Array.from(supportedLangSet)) {
      lines.push(`    ${langTag}:`);
      lines.push(`      defaultLanguageSkill:`);
      lines.push(`        noValue: true`);
    }
  }
  lines.push(`  startUpRef: "/${rootFlowType}/tasks/task[${entryTaskRefId}]"`);

  const emitVars = (
    vars: FlowIRVariable[],
    indent: number,
    allowInputOutputFlags = false
  ) => {
    if (vars.length === 0) return;
    const seen = new Set<string>();
    const sp = ' '.repeat(indent);
    lines.push(`${sp}variables:`);
    for (const v of vars) {
      const cleanVarName = cleanSlug(v.name.replace(/^(?:Flow|Task)\./i, ''), 'varItem');
      const key = cleanVarName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const typeKey =
        v.type === 'integer'
          ? 'integerVariable'
          : v.type === 'boolean'
          ? 'booleanVariable'
          : 'stringVariable';
      const litVal =
        v.type === 'integer'
          ? String(Math.round(Number(v.initialValue) || 0))
          : v.type === 'boolean'
          ? v.initialValue === true || v.initialValue === 'true'
            ? 'true'
            : 'false'
          : `"${escYaml(String(v.initialValue ?? ''))}"`;
      lines.push(`${sp}  - ${typeKey}:`);
      lines.push(`${sp}      name: ${cleanVarName}`);
      lines.push(`${sp}      initialValue:`);
      lines.push(`${sp}        lit: ${litVal}`);
      if (allowInputOutputFlags) {
        if (typeof v.isInput === 'boolean') {
          lines.push(`${sp}      isInput: ${v.isInput ? 'true' : 'false'}`);
        }
        if (typeof v.isOutput === 'boolean') {
          lines.push(`${sp}      isOutput: ${v.isOutput ? 'true' : 'false'}`);
        }
      }
    }
  };

  emitVars(flowVars, 2, rootFlowType === 'commonModule');

  // Productive FlowIR v1.2 Multi-Task Emitter (Main_Task + reusable SECTION tasks + hydrated subscript tasks + Fallback_Error_Task)
  if (ir.tasks && ir.tasks.length > 0) {
    lines.push('  tasks:');
    for (const task of ir.tasks) {
      if (task.yamlComment) {
        lines.push(`    # ${task.yamlComment.replace(/\r?\n/g, ' ')}`);
      }
      lines.push('    - task:');
      lines.push(`        name: ${cleanSlug(task.name, 'Task')}`);
      lines.push(`        refId: ${cleanSlug(task.refId, 'Task')}`);

      if (task.taskVariables && task.taskVariables.length > 0) {
        const seenTaskVars = new Set<string>();
        lines.push('        variables:');
        for (const tv of task.taskVariables) {
          const cleanName = cleanSlug(tv.name.replace(/^(?:Flow|Task)\./i, ''), 'varItem');
          const key = cleanName.toLowerCase();
          if (seenTaskVars.has(key)) continue;
          seenTaskVars.add(key);

          const typeKey =
            tv.dataType === 'integer'
              ? 'integerVariable'
              : tv.dataType === 'boolean'
              ? 'booleanVariable'
              : 'stringVariable';
          const litVal =
            tv.dataType === 'integer'
              ? String(Math.round(Number(tv.initialValue) || 0))
              : tv.dataType === 'boolean'
              ? tv.initialValue === true || tv.initialValue === 'true'
                ? 'true'
                : 'false'
              : `"${escYaml(String(tv.initialValue ?? ''))}"`;
          lines.push(`          - ${typeKey}:`);
          lines.push(`              name: ${cleanName}`);
          lines.push(`              initialValue:`);
          lines.push(`                lit: ${litVal}`);
        }
      }

      lines.push('        actions:');
      if (
        task.steps.length === 0 ||
        !flowIRStepListProducesArchyActions(task.steps, rootFlowType)
      ) {
        if (task.steps.length > 0) {
          emitFlowIRStepList(lines, task.steps, 10, uniqName, {
            flowType: rootFlowType,
            cleanFlowName,
            audioBindingMode,
          });
        }
        if (rootFlowType === 'commonModule') {
          lines.push('          - endTask:');
          lines.push(`              name: "${uniqName(`End Task (${task.refId})`)}"`);
        } else {
          lines.push('          - disconnect:');
          lines.push(`              name: "${uniqName(`Disconnect (${task.refId})`)}"`);
        }
      } else {
        emitFlowIRStepList(lines, task.steps, 10, uniqName, {
          flowType: rootFlowType,
          cleanFlowName,
          audioBindingMode,
        });
        const lastStep = task.steps[task.steps.length - 1];
        if (rootFlowType === 'commonModule' && task.kind !== 'fallback' && !lastStep?.isTerminal) {
          lines.push('          - endTask:');
          lines.push(`              name: "${uniqName(`End Task (${task.refId})`)}"`);
        }
      }
    }

    return redactTextWithSecretLiterals(lines.join('\n'));
  }

  // Fallback node/transition graph walker for manually constructed FlowIR v1.1/v1.2 objects without ir.tasks
  const subflowTasksToEmit = new Set<string>();

  const emitPathFrom = (
    nodeId: string,
    indent: number,
    visited: Set<string>,
    pendingPriority?: number
  ): void => {
    if (!nodeId || visited.has(nodeId)) return;
    const node = nodeMap.get(nodeId);
    if (!node || node.kind === 'terminal') return;

    const nextVisited = new Set(visited);
    nextVisited.add(nodeId);
    let carriedPriority = pendingPriority;

    const li = ' '.repeat(indent);
    const p = ' '.repeat(indent + 4);
    const outs = outgoing.get(nodeId) || [];

    if (node.kind === 'entry') {
      const firstNext = outs[0]?.to;
      if (firstNext) emitPathFrom(firstNext, indent, nextVisited, carriedPriority);
      return;
    }

    const commentList = formatOrderedMigrationAnnotations(
      node.migrationAnnotations,
      node.migrationNote,
      node.migrationComments
    );
    for (const cl of commentList) {
      lines.push(`${li}# ${cl}`);
    }

    switch (node.kind) {
      case 'decision': {
        const scopedExpr = applyGenesysScopesToExpr(node.condition?.expr || '', ir.variables);
        const trueEdge = outs.find((tr) => tr.type === 'whenTrue');
        const falseEdge = outs.find((tr) => tr.type === 'whenFalse');
        lines.push(`${li}- decision:`);
        lines.push(`${p}name: "${uniqName(node.name)}"`);
        lines.push(`${p}condition:`);
        lines.push(`${p}  exp: "${escYaml(scopedExpr || 'Flow.conditionMissing == true')}"`);
        lines.push(`${p}outputs:`);
        lines.push(`${p}  yes:`);
        if (trueEdge && nodeMap.get(trueEdge.to)?.kind !== 'terminal') {
          lines.push(`${p}    actions:`);
          emitPathFrom(trueEdge.to, indent + 10, nextVisited, carriedPriority);
        } else {
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  no:`);
        if (falseEdge && nodeMap.get(falseEdge.to)?.kind !== 'terminal') {
          lines.push(`${p}    actions:`);
          emitPathFrom(falseEdge.to, indent + 10, nextVisited, carriedPriority);
        } else {
          lines.push(`${p}    actions: []`);
        }
        return; // Branches own continuation
      }

      case 'switch': {
        const scopedExpr = applyGenesysScopesToExpr(node.expression?.expr || '', ir.variables);
        const caseEdges = outs.filter((tr) => tr.type === 'case');
        const defEdge = outs.find((tr) => tr.type === 'default');
        lines.push(`${li}- switch:`);
        lines.push(`${p}name: "${uniqName(node.name)}"`);
        lines.push(`${p}evaluate:`);
        lines.push(`${p}  firstTrue: true`);
        if (caseEdges.length > 0) {
          lines.push(`${p}cases:`);
          for (const ce of caseEdges) {
            lines.push(`${p}  - case:`);
            lines.push(`${p}      value:`);
            lines.push(`${p}        exp: "${escYaml(scopedExpr)} == \\"${escYaml(ce.matchValue || '')}\\""`);
            if (nodeMap.get(ce.to)?.kind !== 'terminal') {
              lines.push(`${p}      actions:`);
              emitPathFrom(ce.to, indent + 12, nextVisited, carriedPriority);
            } else {
              lines.push(`${p}      actions: []`);
            }
          }
        }
        lines.push(`${p}default:`);
        if (defEdge && nodeMap.get(defEdge.to)?.kind !== 'terminal') {
          lines.push(`${p}  actions:`);
          emitPathFrom(defEdge.to, indent + 8, nextVisited, carriedPriority);
        } else {
          lines.push(`${p}  actions: []`);
        }
        return;
      }

      case 'scheduleCheck': {
        const sgName = String(node.parameters?.scheduleGroup || 'Default_ScheduleGroup');
        const openEdge = outs.find((tr) => tr.type === 'open');
        const closedEdge = outs.find((tr) => tr.type === 'closed');
        const holEdge = outs.find((tr) => tr.type === 'holiday');
        lines.push(`${li}- evaluateScheduleGroup:`);
        lines.push(`${p}name: "${uniqName(node.name)}"`);
        lines.push(`${p}scheduleGroup:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escYaml(sgName)}"`);
        lines.push(`${p}outputs:`);
        for (const [branchKey, edge] of [
          ['open', openEdge],
          ['closed', closedEdge],
          ['holiday', holEdge],
        ] as const) {
          lines.push(`${p}  ${branchKey}:`);
          if (edge && nodeMap.get(edge.to)?.kind !== 'terminal') {
            lines.push(`${p}    actions:`);
            emitPathFrom(edge.to, indent + 10, nextVisited, carriedPriority);
          } else {
            lines.push(`${p}    actions: []`);
          }
        }
        return;
      }

      case 'dataAction': {
        const isTable = node.parameters?.isDataTable === true;
        const targetAction = node.integration?.targetAction || cleanSlug(node.name, 'DataAction');
        if (isTable) {
          const foundEdge = outs.find((tr) => tr.type === 'success');
          const notFoundEdge = outs.find((tr) => tr.type === 'failure');
          const keyExpr = applyGenesysScopesToExpr(
            String(node.inputs?.[0]?.expr || 'Call.Dnis'),
            ir.variables
          );
          lines.push(`${li}- callDataTableLookup:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}dataTable:`);
          lines.push(`${p}  lit:`);
          lines.push(`${p}    name: "${escYaml(targetAction)}"`);
          lines.push(`${p}lookupKey:`);
          lines.push(`${p}  exp: "${escYaml(keyExpr)}"`);
          lines.push(`${p}outputs:`);
          lines.push(`${p}  found:`);
          if (foundEdge && nodeMap.get(foundEdge.to)?.kind !== 'terminal') {
            lines.push(`${p}    actions:`);
            emitPathFrom(foundEdge.to, indent + 10, nextVisited, carriedPriority);
          } else {
            lines.push(`${p}    actions: []`);
          }
          lines.push(`${p}  notFound:`);
          if (notFoundEdge && nodeMap.get(notFoundEdge.to)?.kind !== 'terminal') {
            lines.push(`${p}    actions:`);
            emitPathFrom(notFoundEdge.to, indent + 10, nextVisited, carriedPriority);
          } else {
            lines.push(`${p}    actions: []`);
          }
          return;
        }

        const succEdge = outs.find((tr) => tr.type === 'success');
        const failEdge = outs.find((tr) => tr.type === 'failure');
        const toEdge = outs.find((tr) => tr.type === 'timeout');
        lines.push(`${li}- callDataAction:`);
        lines.push(`${p}name: "${uniqName(node.name)}"`);
        lines.push(`${p}dataAction:`);
        lines.push(`${p}  category: "${escYaml(node.integration?.category || 'Oracle_Integration')}"`);
        lines.push(`${p}  dataAction: "${escYaml(targetAction)}"`);
        if (node.inputs && node.inputs.length > 0) {
          lines.push(`${p}inputs:`);
          for (const inp of node.inputs) {
            lines.push(`${p}  - input:`);
            lines.push(`${p}      name: "${escYaml(inp.name)}"`);
            lines.push(`${p}      value:`);
            lines.push(`${p}        exp: "${escYaml(applyGenesysScopesToExpr(inp.expr, ir.variables))}"`);
          }
        }
        if (node.outputs && node.outputs.length > 0) {
          lines.push(`${p}successOutputs:`);
          for (const out of node.outputs) {
            lines.push(`${p}  - output:`);
            lines.push(`${p}      name: "${escYaml(out.name)}"`);
            lines.push(`${p}      variable: ${applyGenesysScopesToExpr(out.targetVariable, ir.variables)}`);
          }
        }
        lines.push(`${p}outputs:`);
        for (const [branchKey, edge] of [
          ['success', succEdge],
          ['failure', failEdge],
          ['timeout', toEdge],
        ] as const) {
          lines.push(`${p}  ${branchKey}:`);
          if (edge && nodeMap.get(edge.to)?.kind !== 'terminal') {
            lines.push(`${p}    actions:`);
            emitPathFrom(edge.to, indent + 10, nextVisited, carriedPriority);
          } else {
            lines.push(`${p}    actions: []`);
          }
        }
        return;
      }

      case 'collectInput': {
        const targetVar = applyGenesysScopesToExpr(
          String(node.parameters?.targetVariable || 'collectedDigits'),
          ir.variables
        );
        const succEdge = outs.find((tr) => tr.type === 'success');
        const failEdge = outs.find((tr) => tr.type === 'timeout' || tr.type === 'failure');
        const promptSlug = cleanSlug(
          String(node.parameters?.prompt || node.name || 'DTMF_Input'),
          'DTMF_Input'
        );
        const digitSpec = (node.parameters?.digitSpec as
          | { mode?: 'exact' | 'range'; exact?: number; min?: number; max?: number }
          | undefined) || { mode: 'exact', exact: 1 };
        const noEntrySec = Number(node.parameters?.noEntryTimeoutSec ?? 5) || 5;
        const interDigitSec = Number(node.parameters?.interDigitTimeoutSec ?? 3) || 3;
        const termChar =
          typeof node.parameters?.terminatingCharacter === 'string'
            ? node.parameters.terminatingCharacter
            : undefined;
        lines.push(`${li}- collectInput:`);
        lines.push(`${p}name: "${uniqName(node.name)}"`);
        lines.push(`${p}inputAudio:`);
        if (audioBindingMode === 'user_prompt_ref') {
          lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escYaml(promptSlug)}, true)"`);
        } else {
          lines.push(`${p}  tts: "${escYaml(String(node.parameters?.ttsText || 'Bitte Eingabe vornehmen.'))}"`);
        }
        lines.push(`${p}inputData:`);
        lines.push(`${p}  var: ${targetVar}`);
        lines.push(`${p}numberOfDigits:`);
        if (digitSpec.mode === 'exact' && digitSpec.exact) {
          lines.push(`${p}  exact:`);
          lines.push(`${p}    lit: ${digitSpec.exact}`);
        } else {
          lines.push(`${p}  min:`);
          lines.push(`${p}    lit: ${digitSpec.min ?? 1}`);
          lines.push(`${p}  max:`);
          lines.push(`${p}    lit: ${digitSpec.max ?? 16}`);
        }
        lines.push(`${p}noEntryTimeout:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    seconds: ${noEntrySec}`);
        lines.push(`${p}interDigitTimeout:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    seconds: ${interDigitSec}`);
        if (termChar) {
          lines.push(`${p}terminatingCharacter:`);
          lines.push(`${p}  lit: "${escYaml(termChar)}"`);
        }
        lines.push(`${p}noEntryAudio:`);
        lines.push(
          `${p}  tts: "${escYaml(String(node.parameters?.noEntryTts || 'Es wurde keine Eingabe erkannt.'))}"`
        );
        lines.push(`${p}noMatchAudio:`);
        lines.push(
          `${p}  tts: "${escYaml(String(node.parameters?.noMatchTts || 'Ungueltige Eingabe.'))}"`
        );
        lines.push(`${p}outputs:`);
        lines.push(`${p}  success:`);
        if (succEdge && nodeMap.get(succEdge.to)?.kind !== 'terminal') {
          lines.push(`${p}    actions:`);
          emitPathFrom(succEdge.to, indent + 10, nextVisited, carriedPriority);
        } else {
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  failure:`);
        if (failEdge && nodeMap.get(failEdge.to)?.kind !== 'terminal') {
          lines.push(`${p}    actions:`);
          emitPathFrom(failEdge.to, indent + 10, nextVisited, carriedPriority);
        } else {
          lines.push(`${p}    actions: []`);
        }
        return;
      }

      case 'invokeSubflow': {
        const taskSlug = cleanSlug(String(node.parameters?.target || node.name), 'SubTask');
        subflowTasksToEmit.add(taskSlug);
        lines.push(`${li}- callTask:`);
        lines.push(`${p}name: "${uniqName(`Call Task ${taskSlug}`)}"`);
        lines.push(`${p}targetTaskRef: "/${rootFlowType}/tasks/task[${taskSlug}]"`);
        break;
      }

      case 'invokeCommonModule': {
        const modSlug = cleanSlug(String(node.parameters?.moduleName || node.name), 'CommonModule');
        lines.push(`${li}- callCommonModule:`);
        lines.push(`${p}name: "${uniqName(`Call CommonModule ${modSlug}`)}"`);
        lines.push(`${p}commonModule:`);
        lines.push(`${p}  name: "${escYaml(modSlug)}"`);
        break;
      }

      case 'transfer': {
        if (rootFlowType === 'commonModule') {
          lines.push(
            `${li}# GENESYS-REGEL (commonModule): "${node.actionType || 'transfer'}" ist in Common Modules verboten — Weiterleitung in aufrufenden Flow verlagern.`
          );
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqName(node.name || 'End Common Module Task')}"`);
          return;
        }
        const target = String(node.parameters?.target || 'Default_Queue');
        if (node.actionType === 'transferToVoicemail') {
          lines.push(`${li}- transferToVoicemail:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}targetQueue:`);
          lines.push(`${p}  lit:`);
          lines.push(`${p}    name: "${escYaml(cleanSlug(target, 'Voicemail_Queue'))}"`);
        } else if (node.resolvedTargetType === 'externalNumber') {
          lines.push(`${li}- transferToNumber:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}targetNumber:`);
          lines.push(`${p}  lit: "${escYaml(target)}"`);
          lines.push(`${p}failureTransferAudio:`);
          lines.push(`${p}  tts: "Die externe Weiterleitung konnte nicht aufgebaut werden."`);
        } else {
          const explicitPriority =
            typeof node.carriedPriority === 'number'
              ? Math.round(node.carriedPriority)
              : typeof node.parameters?.priority === 'number'
              ? Math.round(node.parameters.priority)
              : typeof node.parameters?.carriedPriority === 'number'
              ? Math.round(node.parameters.carriedPriority)
              : carriedPriority;
          const skillsList = Array.isArray(node.parameters?.skills)
            ? (node.parameters.skills as unknown[]).map((s) => String(s)).filter(Boolean)
            : [];
          const queueSlug = cleanSlug(target, 'Default_Queue');
          lines.push(`${li}- transferToAcd:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}targetQueue:`);
          lines.push(`${p}  lit:`);
          lines.push(`${p}    name: "${escYaml(queueSlug)}"`);
          if (explicitPriority !== undefined && Number.isFinite(explicitPriority)) {
            lines.push(`${p}priority:`);
            lines.push(`${p}  lit: ${explicitPriority}`);
          }
          if (skillsList.length > 0) {
            lines.push(`${p}skills:`);
            for (const sk of skillsList) {
              lines.push(`${p}  - lit:`);
              lines.push(`${p}      name: "${escYaml(cleanSlug(sk, 'Skill'))}"`);
            }
          }
          lines.push(`${p}failureTransferAudio:`);
          lines.push(
            `${p}  tts: "Die Weiterleitung an die Warteschlange ${escYaml(queueSlug)} ist fehlgeschlagen."`
          );
        }
        return; // Hard rule 4.1: terminal stops sequential path
      }

      case 'disconnect': {
        if (rootFlowType === 'commonModule') {
          lines.push(`${li}- endTask:`);
          lines.push(`${p}name: "${uniqName(node.name || 'End Common Module Task')}"`);
        } else {
          lines.push(`${li}- disconnect:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
        }
        return; // Hard rule 4.1: terminal stops sequential path
      }

      case 'action':
      default: {
        if (node.actionType === 'playAudio') {
          const promptSlug = cleanSlug(
            String(node.parameters?.target || node.name || 'Prompt'),
            'Prompt'
          );
          lines.push(`${li}- playAudio:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}audio:`);
          if (audioBindingMode === 'user_prompt_ref') {
            lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escYaml(promptSlug)}, true)"`);
          } else {
            lines.push(`${p}  tts: "${escYaml(String(node.parameters?.ttsText || node.name))}"`);
          }
        } else if (node.actionType === 'getParticipantData') {
          const vName = String(node.parameters?.targetVariable || 'Attribute');
          lines.push(`${li}- getParticipantData:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}attributes:`);
          lines.push(`${p}  - attribute:`);
          lines.push(`${p}      name: "${escYaml(vName)}"`);
          lines.push(`${p}      variable: ${applyGenesysScopesToExpr(vName, ir.variables)}`);
        } else if (node.actionType === 'setParticipantData') {
          const vName = String(node.parameters?.targetVariable || node.parameters?.target || 'CV_Data');
          const exprRaw =
            typeof node.parameters?.expr === 'string' && node.parameters.expr
              ? applyGenesysScopesToExpr(node.parameters.expr, ir.variables)
              : applyGenesysScopesToExpr(vName, ir.variables);
          lines.push(`${li}- setParticipantData:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}attributes:`);
          lines.push(`${p}  - attribute:`);
          lines.push(`${p}      name: "${escYaml(cleanSlug(vName, 'CV_Data'))}"`);
          lines.push(`${p}      value:`);
          lines.push(`${p}        exp: "${escYaml(exprRaw)}"`);
        } else if (node.actionType === 'setUuiData') {
          const uuiExpr =
            typeof node.parameters?.expr === 'string' && node.parameters.expr
              ? applyGenesysScopesToExpr(node.parameters.expr, ir.variables)
              : 'Call.UserToUserInformation';
          lines.push(`${li}- setUuiData:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}uuiData:`);
          lines.push(`${p}  exp: "${escYaml(uuiExpr)}"`);
        } else if (node.actionType === 'setLanguage') {
          const langCode = String(node.parameters?.language || 'de-de');
          lines.push(`${li}- setLanguage:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}language:`);
          lines.push(`${p}  lit: "${escYaml(langCode)}"`);
        } else if (node.actionType === 'createCallback') {
          if (rootFlowType === 'commonModule') {
            lines.push(
              `${li}# GENESYS-REGEL (commonModule): "createCallback" ist in Common Modules verboten — Callback-Erstellung in aufrufenden Flow verlagern.`
            );
            lines.push(`${li}- endTask:`);
            lines.push(`${p}name: "${uniqName(node.name || 'End Common Module Task')}"`);
            return;
          }
          const cbQueue = cleanSlug(String(node.parameters?.target || 'Callback_Queue'), 'Callback_Queue');
          lines.push(`${li}- createCallback:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}queue:`);
          lines.push(`${p}  lit:`);
          lines.push(`${p}    name: "${escYaml(cbQueue)}"`);
          lines.push(`${p}callbackNumber:`);
          lines.push(`${p}  exp: "Call.Ani"`);
          lines.push(`${p}outputs:`);
          lines.push(`${p}  success:`);
          lines.push(`${p}    actions: []`);
          lines.push(`${p}  failure:`);
          lines.push(`${p}    actions: []`);
        } else if (node.actionType === 'loop') {
          const maxCount = Math.max(1, Number(node.parameters?.maxLoopCount) || 5);
          const bodyEdge = outs.find((tr) => tr.type === 'loopBody');
          lines.push(`${li}- loop:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}maxLoopCount: ${maxCount}`);
          if (typeof node.parameters?.currentIndexVariable === 'string' && node.parameters.currentIndexVariable) {
            lines.push(
              `${p}currentIndexDataName: "Task.${escYaml(node.parameters.currentIndexVariable)}"`
            );
          }
          if (bodyEdge && nodeMap.get(bodyEdge.to)?.kind !== 'terminal') {
            const bodyMark = lines.length;
            lines.push(`${p}actions:`);
            emitPathFrom(bodyEdge.to, indent + 6, nextVisited, carriedPriority);
            const hasEmittedBodyAction = lines
              .slice(bodyMark + 1)
              .some((l) => /^\s+-\s+[A-Za-z_]/.test(l));
            if (!hasEmittedBodyAction) {
              lines[bodyMark] = `${p}actions: []`;
            }
          } else {
            lines.push(`${p}actions: []`);
          }
        } else if (node.actionType === 'menu') {
          const menuSlug = cleanSlug(
            String(node.parameters?.target || node.name || 'IVR_Menu'),
            'IVR_Menu'
          );
          lines.push(`${li}- menu:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}audio:`);
          if (audioBindingMode === 'user_prompt_ref') {
            lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escYaml(menuSlug)}, true)"`);
          } else {
            lines.push(`${p}  tts: "${escYaml(String(node.parameters?.ttsText || node.name))}"`);
          }
          const menuChoices = Array.isArray(node.parameters?.choices)
            ? (node.parameters.choices as Array<{ digit?: string; target?: string }>)
            : [];
          if (menuChoices.length > 0) {
            lines.push(`${p}choices:`);
            for (const ch of menuChoices) {
              lines.push(`${p}  - choice:`);
              lines.push(`${p}      dtmf: "${escYaml(String(ch.digit || '1'))}"`);
              lines.push(`${p}      name: "${escYaml(String(ch.target || 'Option'))}"`);
            }
          }
        } else if (node.actionType === 'playHoldMusic') {
          const musicSlug = cleanSlug(String(node.parameters?.target || 'Hold_Music'), 'Hold_Music');
          if (rootFlowType === 'inqueueCall') {
            lines.push(`${li}- holdMusic:`);
            lines.push(`${p}name: "${uniqName(`Hold Music ${musicSlug}`)}"`);
            lines.push(`${p}audio:`);
            lines.push(`${p}  tts: "Wartemusik ${escYaml(musicSlug)}"`);
          } else {
            lines.push(
              `${li}# GENESYS-REGEL (In-Queue Flow erforderlich): Wartemusik "${musicSlug}" ist im ${rootFlowType} nicht zulaessig und wird im Begleit-In-Queue-Flow (${cleanFlowName}_InQueue.yaml) konfiguriert.`
            );
          }
        } else if (node.actionType === 'delay') {
          const secs = Math.max(1, Math.round(Number(node.parameters?.delaySeconds) || 10));
          lines.push(
            `${li}# GENESYS-REGEL (Kein natives delay in Architect): Avaya WAIT ${secs}s -> kurze Pause per AddAudioBlank(${secs * 1000}) oder Warteschleife im In-Queue Flow (${cleanFlowName}_InQueue.yaml).`
          );
        } else if (node.actionType === 'setPriority') {
          const prio = Number.isFinite(Number(node.parameters?.priority))
            ? Math.round(Number(node.parameters?.priority))
            : 50;
          const origPrio =
            typeof node.parameters?.originalPriority === 'number'
              ? Math.round(node.parameters.originalPriority)
              : prio;
          const mappingMode = String(
            node.parameters?.priorityMappingMode ||
              ir.meta.priorityMappingPolicy?.mode ||
              'raw_with_mandatory_review'
          );
          if (rootFlowType === 'inqueueCall') {
            lines.push(`${li}- setPriority:`);
            lines.push(`${p}name: "${uniqName(`Set Priority ${prio}`)}"`);
            lines.push(`${p}priority:`);
            lines.push(`${p}  lit: ${prio}`);
          } else {
            carriedPriority = prio;
            const mappingHint =
              mappingMode === 'inverted_linear'
                ? ` (Avaya ${origPrio} -> Genesys ${prio} via inverted_linear)`
                : ` (Avaya ${origPrio} -> Genesys ${prio}, Policy: raw_with_mandatory_review)`;
            lines.push(
              `${li}# GENESYS-REGEL (Prioritaet): Start-Prioritaet ${prio}${mappingHint} wird im Inbound-Flow direkt an transferToAcd.priority uebergeben (eigenstaendiges setPriority existiert nur im In-Queue Flow).`
            );
          }
        } else {
          const vName = String(node.parameters?.targetVariable || 'avayaOriginScript');
          const scopedVar = applyGenesysScopesToExpr(vName, ir.variables);
          const cleanVName = vName.replace(/^(?:Flow|Task)\./i, '').toLowerCase();
          const varDecl = ir.variables.find((v) => v.name.toLowerCase() === cleanVName);
          const litVal = node.parameters?.literalValue;
          const stmtType: 'boolean' | 'integer' | 'string' =
            varDecl?.type === 'boolean' || typeof litVal === 'boolean'
              ? 'boolean'
              : varDecl?.type === 'integer' || typeof litVal === 'number'
              ? 'integer'
              : 'string';
          lines.push(`${li}- updateData:`);
          lines.push(`${p}name: "${uniqName(node.name)}"`);
          lines.push(`${p}statements:`);
          lines.push(`${p}  - ${stmtType}:`);
          lines.push(`${p}      variable: ${scopedVar}`);
          lines.push(`${p}      value:`);
          if (typeof node.parameters?.expr === 'string') {
            lines.push(
              `${p}        exp: "${escYaml(applyGenesysScopesToExpr(node.parameters.expr, ir.variables))}"`
            );
          } else if (stmtType === 'boolean') {
            const boolLit =
              typeof litVal === 'boolean'
                ? litVal
                : String(litVal ?? 'false').toLowerCase() === 'true';
            lines.push(`${p}        lit: ${boolLit ? 'true' : 'false'}`);
          } else if (stmtType === 'integer') {
            const numLit = Number(litVal ?? 0);
            lines.push(`${p}        lit: ${Number.isFinite(numLit) ? numLit : 0}`);
          } else {
            lines.push(`${p}        lit: "${escYaml(String(litVal ?? ''))}"`);
          }
        }
        break;
      }
    }

    // Continue along unconditional transition if non-terminal
    if (!node.terminal) {
      const nextEdge = outs.find((tr) => tr.type === 'unconditional');
      if (nextEdge && nodeMap.get(nextEdge.to)?.kind !== 'terminal') {
        emitPathFrom(nextEdge.to, indent, nextVisited, carriedPriority);
      }
    }
  };

  lines.push('  tasks:');
  lines.push('    - task:');
  lines.push(`        name: ${entryTaskRefId}`);
  lines.push(`        refId: ${entryTaskRefId}`);
  emitVars(taskVars, 8);
  lines.push('        actions:');
  const beforeLen = lines.length;
  emitPathFrom(ir.meta.entryNodeId, 10, new Set<string>());
  const hasRealActionLine = lines
    .slice(beforeLen)
    .some((l) => /^\s+-\s+[A-Za-z_]/.test(l));
  if (!hasRealActionLine) {
    if (rootFlowType === 'commonModule') {
      lines.push('          - endTask:');
      lines.push(`              name: "${uniqName('End Common Module Task')}"`);
    } else {
      lines.push('          - disconnect:');
      lines.push(`              name: "${uniqName('Disconnect Call')}"`);
    }
  } else if (rootFlowType === 'commonModule') {
    const topLevelActions = lines
      .slice(beforeLen)
      .filter((l) => /^          - [A-Za-z_][A-Za-z0-9_]*:/.test(l));
    const lastActionLine = topLevelActions[topLevelActions.length - 1] || '';
    if (
      !/^          - (endTask|disconnect|transferToAcd|transferToNumber|transferToVoicemail|jumpToReusableTask):/.test(
        lastActionLine
      )
    ) {
      lines.push('          - endTask:');
      lines.push(`              name: "${uniqName('End Common Module Task')}"`);
    }
  }

  // Emit referenced Reusable Subflow Tasks cleanly
  for (const subTask of subflowTasksToEmit) {
    lines.push('    - task:');
    lines.push(`        name: ${subTask}`);
    lines.push(`        refId: ${subTask}`);
    lines.push('        actions:');
    lines.push(`          # OFFENE MIGRATIONSFRAGE: Legacy source for this module is not loaded.`);
    lines.push('          - callCommonModule:');
    lines.push(`              name: "${uniqName(`Invoke ${subTask}`)}"`);
    lines.push('              commonModule:');
    lines.push(`                name: "${subTask}"`);
  }

  return redactTextWithSecretLiterals(lines.join('\n'));
}

export function renderGenesysView(ir: FlowIR, preRenderedArchyYaml?: string): RenderedModeReport {
  const validation = validateIR(ir);
  const allFindings = ir.findings.length > 0 ? ir.findings : validation.findings;
  const yaml = redactTextWithSecretLiterals(preRenderedArchyYaml || renderArchyYamlFromFlowIR(ir));
  const modeLabel = ir.meta.compatibilityStubMode
    ? 'Platzhalter-Modus (Opt-In)'
    : ir.meta.resolvedTargetMode
    ? `Quelltreu (Strikt) · Holiday DB (${
        ir.meta.holidayLookupTarget === 'dataTable' ? 'Data Table' : 'Data Action'
      })`
    : 'Quelltreu (Strikt) · Strict Holiday Review';

  const openReviewItems = allFindings.filter((f) => {
    const cls = normalizeWarningClass(f.warningClass || classifyFlowIRFinding(f.code).warningClass);
    return cls === 'actionable_migration' || cls === 'semantic_review';
  });
  const sourceAndCleanupItems = allFindings.filter((f) => {
    const cls = normalizeWarningClass(f.warningClass || classifyFlowIRFinding(f.code).warningClass);
    return cls === 'source_hint' || cls === 'informational_cleanup';
  });
  const kurzfazit = `Genesys Cloud Architect Zielstruktur (${modeLabel}) für "${ir.meta.flowId}" (${validation.stats.decisionCount} Decisions, ${validation.stats.switchCount} Switches, ${validation.stats.integrationCount} Integrationen, ${validation.errorCount} IR-Fehler, ${openReviewItems.length} Open Review Signals, ${sourceAndCleanupItems.length} Hints/Cleanup).`;

  const annahmenUndOffenePunkte: string[] =
    allFindings.length > 0
      ? allFindings.map((f) => {
          const cls = normalizeWarningClass(
            f.warningClass || classifyFlowIRFinding(f.code).warningClass
          );
          const traceStr = f.sourceTrace
            ? ` [${f.sourceTrace.script}${f.sourceTrace.section ? ` · ${f.sourceTrace.section}` : ''} · Z.${f.sourceTrace.lineStart}]`
            : '';
          return `[${f.severity} · ${f.code} · ${cls}] ${f.message}${traceStr}`;
        })
      : ['Alle IR-Regeln erfüllt — keine offenen Migrationsfragen oder ungefüllten Variablen erkannt.'];

  const migrationshinweise: string[] = [
    `Migrationsmodus: ${modeLabel}.`,
    `Review-Triage: ${openReviewItems.length} Open Review Signal(s) (actionable_migration / semantic_review) getrennt von ${sourceAndCleanupItems.length} Hint-/Cleanup-Meldung(en) (source_hint / informational_cleanup).`,
    'Variablen-Scopes: Alle Variablen sind in der IR scope-frei gehalten und erst im Genesys-YAML als Flow.* bzw. Task.* gerendert.',
    'Kontrollfluss: Avaya-Sections und GOTO-Sprünge wurden graphbasiert in echte Architect-Verzweigungen aufgelöst; geschützte Besetzt-/Fehler-Pfade sind nur bedingt erreichbar.',
  ];
  if (ir.dependencies.commonModules.length > 0) {
    migrationshinweise.push(
      `Common Modules (${ir.dependencies.commonModules.join(', ')}): In Ziel-Org vor dem Flow-Import anlegen.`
    );
  }
  if (ir.dependencies.dataActions.length > 0) {
    migrationshinweise.push(
      `Data Actions / Data Tables (${ir.dependencies.dataActions.join(', ')}): Input-/Output-Mappings sowie Failure-/Timeout-Pfade in Genesys Cloud abnehmen.`
    );
  }

  const safeKurzfazit = redactTextWithSecretLiterals(kurzfazit);
  const safeAnnahmen = annahmenUndOffenePunkte.map((x) => redactTextWithSecretLiterals(x));
  const safeHinweise = migrationshinweise.map((x) => redactTextWithSecretLiterals(x));
  const markdownReport = redactTextWithSecretLiterals(
    [
      '## 1. Kurzfazit',
      safeKurzfazit,
      '',
      '## 2. Annahmen / offene Punkte',
      ...safeAnnahmen.map((x) => `- ${x}`),
      '',
      '## 3. Ergebnis (modus=genesys · Archy YAML)',
      '```yaml',
      yaml,
      '```',
      '',
      '## 4. Wichtigste Migrationshinweise',
      ...safeHinweise.map((x) => `- ${x}`),
    ].join('\n')
  );

  return {
    mode: 'genesys',
    kurzfazit: safeKurzfazit,
    annahmenUndOffenePunkte: safeAnnahmen,
    ergebnisText: yaml,
    migrationshinweise: safeHinweise,
    markdownReport,
  };
}

// ============================================================================
// GEN-18: IVR-REPORTING-INSTRUMENTIERUNG (OPTIONAL) & UAT-PFADMATRIX AUS FLOWIR
// ============================================================================

export const REPORTING_INSTRUMENTATION_PLACEHOLDERS = {
  MILESTONE_KPI_NAME: '<BUSINESS_MILESTONE_NAME_TBD>',
  OUTCOME_KPI_NAME: '<BUSINESS_OUTCOME_NAME_TBD>',
  OUTCOME_VALUE: '<SUCCESS_OR_FAILURE_PER_KPI_SPEC>',
} as const;

export type FlowIRUatOutcomeKind =
  | 'transferToAcd'
  | 'transferToNumber'
  | 'transferToVoicemail'
  | 'createCallback'
  | 'disconnect'
  | 'invokeSubflow'
  | 'invokeCommonModule'
  | 'endTask'
  | 'loopTruncated'
  | 'openEnd';

export interface FlowIRUatConditionStep {
  nodeId: string;
  nodeKind: FlowIRNodeKind;
  nodeName: string;
  transitionType: FlowIRTransitionType;
  expression?: string;
  matchValue?: string;
  expectedBranch: string;
  lineNumber?: number;
}

export interface FlowIRUatPathTestCase {
  pathId: string;
  flowId: string;
  sourceScript: string;
  targetFlowType: GenesysTargetFlowType;
  trigger: string;
  entryNodeId: string;
  conditionsAndInputs: FlowIRUatConditionStep[];
  conditionsSummary: string;
  traversedNodeIds: string[];
  traversedActions: string[];
  expectedOutcomeKind: FlowIRUatOutcomeKind;
  expectedTarget: string;
  expectedOutcomeSummary: string;
  hasInQueueCompanion: boolean;
  carriedPriority?: number;
  relevantFindingCodes: FlowIRFindingCode[];
  relevantFindings: Array<{
    code: FlowIRFindingCode;
    severity: FlowIRFindingSeverity;
    message: string;
    nodeId?: string;
  }>;
  /** true wenn Fachlogik unvollständig/unsicher ist und bewusst ein generischer technischer Testfall erzeugt wurde. */
  isGenericTechnicalFallback: boolean;
  genericFallbackReason?: string;
  testStatus: 'ready_for_uat_review' | 'requires_finding_clarification';
}

export interface FlowIRUatPathMatrix {
  schemaVersion: '1.0';
  artifactKind: 'flowir_uat_path_matrix';
  flowId: string;
  sourceScript: string;
  targetFlowType: GenesysTargetFlowType;
  maxPathsLimit: number;
  truncatedByPathLimit: boolean;
  totalPaths: number;
  genericFallbackCount: number;
  pathsWithFindingsCount: number;
  paths: FlowIRUatPathTestCase[];
}

export interface FlowIRReportingMilestoneSuggestion {
  milestoneSlug: string;
  archyAction: 'addFlowMilestone';
  optionalPreparatoryHint: true;
  anchorNodeId: string;
  anchorNodeKind: FlowIRNodeKind;
  anchorNodeName: string;
  placement: 'before_node' | 'after_node';
  sourceLine?: number;
  technicalRationale: string;
  kpiPlaceholder: string;
}

export interface FlowIRReportingOutcomeSuggestion {
  outcomeSlug: string;
  archyAction: 'setFlowOutcome';
  optionalPreparatoryHint: true;
  terminalNodeId: string;
  terminalNodeName: string;
  expectedOutcomeKind: FlowIRUatOutcomeKind;
  suggestedValuePlaceholder: string;
  sourceLine?: number;
  technicalRationale: string;
  kpiPlaceholder: string;
}

export interface FlowIRReportingInstrumentationPlan {
  schemaVersion: '1.0';
  artifactKind: 'optional_preparatory_reporting_hints';
  productionKpiConfigured: false;
  autoEmittedInArchyYaml: false;
  disclaimer: string;
  flowId: string;
  sourceScript: string;
  targetFlowType: GenesysTargetFlowType;
  supportedInTargetFlowType: boolean;
  flowTypeSupportNote: string;
  milestoneHints: FlowIRReportingMilestoneSuggestion[];
  outcomeHints: FlowIRReportingOutcomeSuggestion[];
}

const UNCERTAIN_UAT_FINDING_CODES = new Set<FlowIRFindingCode>([
  FINDING_CODES.DUMMY_CONDITION,
  FINDING_CODES.MISSING_CONDITION_SOURCE,
  FINDING_CODES.SWITCH_WITHOUT_SOURCE,
  FINDING_CODES.UNRESOLVED_TRANSFER_TARGET,
  FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE,
  FINDING_CODES.EMPTY_BRANCH,
]);

function toUatSlug(raw: string, fallback = 'Flow'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function escapeUatCsvCell(raw: string): string {
  const str = String(raw ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function describeUatTrigger(ir: FlowIR, entryNode?: FlowIRNode): string {
  const ft: GenesysTargetFlowType = ir.meta.targetFlowType || 'inboundCall';
  const entryName = entryNode?.name || ir.meta.entryNodeId || 'Entry';
  if (ft === 'commonModule') return `Common Module Aufruf (${entryName})`;
  if (ft === 'inqueueCall') return `In-Queue Call Entry (${entryName})`;
  return `Inbound Call Entry (${entryName})`;
}

function describeUatConditionStep(
  node: FlowIRNode,
  transition: FlowIRTransition
): FlowIRUatConditionStep | null {
  const t = transition.type;
  if (t === 'unconditional' || t === 'terminal') return null;

  const lineNumber = node.sourceTrace?.lineStart;
  if (node.kind === 'decision') {
    const expr = (node.condition?.expr || node.condition?.sourceExpr || node.name || '').trim();
    const branchLabel =
      t === 'whenTrue'
        ? `Bedingung erfuellt (Yes): ${expr || node.name}`
        : `Bedingung nicht erfuellt (No): ${expr || node.name}`;
    return {
      nodeId: node.id,
      nodeKind: node.kind,
      nodeName: node.name,
      transitionType: t,
      ...(expr ? { expression: expr } : {}),
      expectedBranch: branchLabel,
      lineNumber,
    };
  }
  if (node.kind === 'switch') {
    const expr = (
      node.expression?.expr ||
      String(node.parameters?.variable || '') ||
      node.name
    ).trim();
    const branchLabel =
      t === 'case'
        ? `Switch (${expr}) == "${transition.matchValue ?? ''}"`
        : `Switch (${expr}) -> Default-Zweig`;
    return {
      nodeId: node.id,
      nodeKind: node.kind,
      nodeName: node.name,
      transitionType: t,
      ...(expr ? { expression: expr } : {}),
      ...(transition.matchValue !== undefined ? { matchValue: transition.matchValue } : {}),
      expectedBranch: branchLabel,
      lineNumber,
    };
  }
  if (node.kind === 'scheduleCheck') {
    const sg = String(node.parameters?.scheduleGroup || node.name || 'ScheduleGroup');
    const stateLabel =
      t === 'open' ? 'Open (Geoeffnet)' : t === 'holiday' ? 'Holiday (Feiertag)' : 'Closed (Geschlossen)';
    return {
      nodeId: node.id,
      nodeKind: node.kind,
      nodeName: node.name,
      transitionType: t,
      expression: sg,
      expectedBranch: `Schedule Group "${sg}": ${stateLabel}`,
      lineNumber,
    };
  }
  if (node.kind === 'collectInput') {
    const targetVar = String(node.parameters?.targetVariable || 'collectedDigits');
    const branchLabel =
      t === 'success'
        ? `DTMF-Eingabe (${targetVar}): Gueltige Eingabe (Success)`
        : t === 'timeout'
        ? `DTMF-Eingabe (${targetVar}): Keine Eingabe (Timeout)`
        : `DTMF-Eingabe (${targetVar}): Ungueltige Eingabe (NoMatch/Failure)`;
    return {
      nodeId: node.id,
      nodeKind: node.kind,
      nodeName: node.name,
      transitionType: t,
      expression: targetVar,
      expectedBranch: branchLabel,
      lineNumber,
    };
  }
  if (node.kind === 'dataAction') {
    const act = node.integration?.targetAction || node.name;
    const isTable = Boolean(node.parameters?.isDataTable);
    const kindLabel = isTable ? 'Data Table Lookup' : 'Data Action';
    const branchLabel =
      t === 'success'
        ? `${kindLabel} "${act}": ${isTable ? 'Found (Treffer)' : 'Success'}`
        : t === 'timeout'
        ? `${kindLabel} "${act}": Timeout`
        : `${kindLabel} "${act}": ${isTable ? 'Not Found / Failure' : 'Failure'}`;
    return {
      nodeId: node.id,
      nodeKind: node.kind,
      nodeName: node.name,
      transitionType: t,
      expression: act,
      expectedBranch: branchLabel,
      lineNumber,
    };
  }
  if (t === 'loopBody') {
    const maxCount = Number(node.parameters?.maxLoopCount ?? 5);
    return {
      nodeId: node.id,
      nodeKind: node.kind,
      nodeName: node.name,
      transitionType: t,
      expectedBranch: `Schleifen-Iteration "${node.name}" (maxLoopCount=${maxCount})`,
      lineNumber,
    };
  }
  return {
    nodeId: node.id,
    nodeKind: node.kind,
    nodeName: node.name,
    transitionType: t,
    ...(transition.matchValue !== undefined ? { matchValue: transition.matchValue } : {}),
    expectedBranch: `${node.name}: ${t}${transition.matchValue ? ` (${transition.matchValue})` : ''}`,
    lineNumber,
  };
}

function classifyUatTerminalOutcome(
  lastEffectiveNode: FlowIRNode | undefined,
  ir: FlowIR,
  forcedLoopTruncated = false
): {
  kind: FlowIRUatOutcomeKind;
  target: string;
  summary: string;
  hasInQueueCompanion: boolean;
  carriedPriority?: number;
  uncertainReason?: string;
} {
  if (forcedLoopTruncated) {
    return {
      kind: 'loopTruncated',
      target: lastEffectiveNode?.name || 'Zyklus-Knoten',
      summary: `Zyklus-/Schleifen-Ruecksprung an "${lastEffectiveNode?.name || 'Knoten'}" begrenzt (technischer Abbruch-Testfall)`,
      hasInQueueCompanion: false,
      uncertainReason: 'Zyklischer Pfad im FlowIR erkannt und nach einmaligem Durchlauf begrenzt.',
    };
  }

  if (!lastEffectiveNode) {
    return {
      kind: 'openEnd',
      target: 'Unbekannter Endpunkt',
      summary: 'Kein expliziter Endknoten erreichbar (generischer technischer Smoke-Test)',
      hasInQueueCompanion: false,
      uncertainReason: 'Keine erreichbaren Aktions- oder Endknoten im FlowIR-Graph.',
    };
  }

  const targetFlowType: GenesysTargetFlowType = ir.meta.targetFlowType || 'inboundCall';
  if (lastEffectiveNode.kind === 'transfer') {
    const target = String(lastEffectiveNode.parameters?.target || lastEffectiveNode.name || 'Ziel');
    const isUnresolved = lastEffectiveNode.resolvedTargetType === 'unresolved';
    if (lastEffectiveNode.actionType === 'transferToNumber') {
      return {
        kind: 'transferToNumber',
        target,
        summary: `Transfer an Rufnummer "${target}" (${lastEffectiveNode.resolvedTargetType || 'externalNumber'})`,
        hasInQueueCompanion: false,
        ...(isUnresolved
          ? { uncertainReason: 'Transfer-Zielnummer ist im FlowIR als unresolved markiert.' }
          : {}),
      };
    }
    if (lastEffectiveNode.actionType === 'transferToVoicemail') {
      return {
        kind: 'transferToVoicemail',
        target,
        summary: `Transfer an Voicemail "${target}"`,
        hasInQueueCompanion: false,
      };
    }
    const hasInq = Boolean(
      lastEffectiveNode.inQueueSegment || (ir.meta.inQueueSegments && ir.meta.inQueueSegments.length > 0)
    );
    const prio = lastEffectiveNode.carriedPriority;
    return {
      kind: 'transferToAcd',
      target,
      summary: `Transfer an ACD-Queue "${target}"${prio !== undefined ? ` (Prioritaet ${prio})` : ''}${hasInq ? ' + In-Queue Begleit-Flow' : ''}`,
      hasInQueueCompanion: hasInq,
      ...(prio !== undefined ? { carriedPriority: prio } : {}),
      ...(isUnresolved
        ? { uncertainReason: 'ACD-Transfer-Ziel ist im FlowIR als unresolved markiert.' }
        : {}),
    };
  }

  if (lastEffectiveNode.kind === 'disconnect') {
    const reason = String(lastEffectiveNode.parameters?.reason || 'normal');
    return {
      kind: 'disconnect',
      target: `Disconnect (${reason})`,
      summary: `Anruf beenden (${lastEffectiveNode.name} · Grund: ${reason})`,
      hasInQueueCompanion: false,
    };
  }

  if (lastEffectiveNode.kind === 'action' && lastEffectiveNode.actionType === 'createCallback') {
    const target = String(lastEffectiveNode.parameters?.target || lastEffectiveNode.name || 'Callback_Queue');
    return {
      kind: 'createCallback',
      target,
      summary: `Rueckruf-Anforderung (Callback) an Queue "${target}"`,
      hasInQueueCompanion: false,
    };
  }

  if (lastEffectiveNode.kind === 'invokeCommonModule') {
    const modName = String(lastEffectiveNode.parameters?.moduleName || lastEffectiveNode.name);
    return {
      kind: 'invokeCommonModule',
      target: modName,
      summary: `Aufruf Common Module "${modName}"`,
      hasInQueueCompanion: false,
    };
  }

  if (lastEffectiveNode.kind === 'invokeSubflow') {
    const subName = String(lastEffectiveNode.parameters?.target || lastEffectiveNode.name);
    return {
      kind: 'invokeSubflow',
      target: subName,
      summary: `Uebergabe an Subflow "${subName}"`,
      hasInQueueCompanion: false,
    };
  }

  if (targetFlowType === 'commonModule') {
    return {
      kind: 'endTask',
      target: `Return (${ir.meta.flowId})`,
      summary: `Common Module endet regulaer mit Rueckgabe an aufrufenden Flow (endTask nach "${lastEffectiveNode.name}")`,
      hasInQueueCompanion: false,
    };
  }

  return {
    kind: 'openEnd',
    target: lastEffectiveNode.name,
    summary: `Pfad endet nach nicht-terminalem Knoten "${lastEffectiveNode.name}" (${lastEffectiveNode.kind}) — technisches Endverhalten pruefen`,
    hasInQueueCompanion: false,
    uncertainReason: `Pfad erreicht kein explizites Terminal-Kommando nach "${lastEffectiveNode.name}".`,
  };
}

/**
 * GEN-18: Leitet deterministisch eine UAT-Testfall-Matrix direkt aus FlowIR-Knoten,
 * Transitionen und Findings ab (begrenzte DFS gegen kombinatorische Explosion).
 * Bei unsicheren/unvollständigen Zweigen wird transparent ein generischer technischer
 * Testfall ausgegeben statt Fachlogik zu erfinden.
 */
export function buildUatPathMatrixFromFlowIR(
  ir: FlowIR,
  options?: { maxPaths?: number; maxDepth?: number }
): FlowIRUatPathMatrix {
  const maxPaths = Math.max(1, Math.min(256, Math.round(options?.maxPaths ?? 64)));
  const maxDepth = Math.max(8, Math.min(200, Math.round(options?.maxDepth ?? 80)));
  const flowId = ir.meta.flowId || 'Flow';
  const flowSlug = toUatSlug(flowId, 'Flow');
  const sourceScript = ir.meta.sourceScript || flowId;
  const targetFlowType: GenesysTargetFlowType = ir.meta.targetFlowType || 'inboundCall';

  const nodeById = new Map<string, FlowIRNode>();
  for (const n of ir.nodes || []) {
    nodeById.set(n.id, n);
  }

  const outgoingById = new Map<string, FlowIRTransition[]>();
  for (const tr of ir.transitions || []) {
    if (!outgoingById.has(tr.from)) outgoingById.set(tr.from, []);
    outgoingById.get(tr.from)!.push(tr);
  }

  const findingsByNodeId = new Map<string, FlowIRFinding[]>();
  const globalFindings: FlowIRFinding[] = [];
  for (const f of ir.findings || []) {
    if (f.nodeId) {
      if (!findingsByNodeId.has(f.nodeId)) findingsByNodeId.set(f.nodeId, []);
      findingsByNodeId.get(f.nodeId)!.push(f);
    } else if (f.severity === 'ERROR' || f.requiresBusinessReview) {
      globalFindings.push(f);
    }
  }

  const entryNode =
    nodeById.get(ir.meta.entryNodeId) || (ir.nodes || []).find((n) => n.kind === 'entry') || ir.nodes?.[0];
  const trigger = redactTextWithSecretLiterals(describeUatTrigger(ir, entryNode));

  const collectedPaths: FlowIRUatPathTestCase[] = [];
  let truncatedByPathLimit = false;

  const finalizePath = (
    traversedNodeIds: string[],
    conditions: FlowIRUatConditionStep[],
    forcedLoopTruncated = false
  ) => {
    if (collectedPaths.length >= maxPaths) {
      truncatedByPathLimit = true;
      return;
    }

    const traversedNodes = traversedNodeIds
      .map((id) => nodeById.get(id))
      .filter((n): n is FlowIRNode => Boolean(n));
    const effectiveNodes = traversedNodes.filter((n) => n.kind !== 'entry' && n.kind !== 'terminal');
    const lastEffective = effectiveNodes[effectiveNodes.length - 1];
    const outcome = classifyUatTerminalOutcome(lastEffective, ir, forcedLoopTruncated);

    const pathFindingsMap = new Map<string, FlowIRFinding>();
    for (const nid of traversedNodeIds) {
      for (const f of findingsByNodeId.get(nid) || []) {
        const key = `${f.code}::${f.nodeId || ''}::${f.message}`;
        if (!pathFindingsMap.has(key)) pathFindingsMap.set(key, f);
      }
    }
    for (const gf of globalFindings) {
      const key = `${gf.code}::global::${gf.message}`;
      if (!pathFindingsMap.has(key)) pathFindingsMap.set(key, gf);
    }

    const relevantFindings = Array.from(pathFindingsMap.values()).map((f) => ({
      code: f.code,
      severity: f.severity,
      message: redactTextWithSecretLiterals(f.message),
      ...(f.nodeId ? { nodeId: f.nodeId } : {}),
    }));
    const relevantFindingCodes = Array.from(new Set(relevantFindings.map((f) => f.code)));

    const uncertainFindings = relevantFindingCodes.filter((code) =>
      UNCERTAIN_UAT_FINDING_CODES.has(code)
    );
    const hasLoopUnstructured = traversedNodes.some(
      (n) => Boolean(n.parameters?.hasUnstructuredCycle)
    );
    const isGenericTechnicalFallback = Boolean(
      outcome.uncertainReason || uncertainFindings.length > 0 || hasLoopUnstructured
    );
    const fallbackReasons: string[] = [];
    if (outcome.uncertainReason) fallbackReasons.push(outcome.uncertainReason);
    if (uncertainFindings.length > 0) {
      fallbackReasons.push(
        `Offene technische Findings entlang des Pfads (${uncertainFindings.join(', ')}) — keine fachliche Interpretation erfunden.`
      );
    }
    if (hasLoopUnstructured && !uncertainFindings.includes(FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE)) {
      fallbackReasons.push('Unstrukturierter Ruecksprung-Zyklus entlang des Pfads erkannt.');
    }

    const traversedActions = effectiveNodes
      .filter((n) => n.kind !== 'decision' && n.kind !== 'switch' && n.kind !== 'scheduleCheck')
      .map((n) => redactTextWithSecretLiterals(`${n.actionType || n.kind}:${n.name}`));

    const sanitizedConditions = conditions.map((c) => ({
      ...c,
      nodeName: redactTextWithSecretLiterals(c.nodeName),
      ...(c.expression ? { expression: redactTextWithSecretLiterals(c.expression) } : {}),
      ...(c.matchValue !== undefined
        ? { matchValue: redactTextWithSecretLiterals(c.matchValue) }
        : {}),
      expectedBranch: redactTextWithSecretLiterals(c.expectedBranch),
    }));

    const conditionsSummary =
      sanitizedConditions.length > 0
        ? sanitizedConditions.map((c) => c.expectedBranch).join(' ; ')
        : 'Direkter Standardpfad ohne Verzweigung (generischer technischer Smoke-Test)';

    const indexNum = String(collectedPaths.length + 1).padStart(2, '0');
    collectedPaths.push({
      pathId: `UAT-${flowSlug}-${indexNum}`,
      flowId,
      sourceScript,
      targetFlowType,
      trigger,
      entryNodeId: entryNode?.id || ir.meta.entryNodeId || 'entry',
      conditionsAndInputs: sanitizedConditions,
      conditionsSummary,
      traversedNodeIds: [...traversedNodeIds],
      traversedActions,
      expectedOutcomeKind: outcome.kind,
      expectedTarget: redactTextWithSecretLiterals(outcome.target),
      expectedOutcomeSummary: redactTextWithSecretLiterals(outcome.summary),
      hasInQueueCompanion: outcome.hasInQueueCompanion,
      ...(outcome.carriedPriority !== undefined ? { carriedPriority: outcome.carriedPriority } : {}),
      relevantFindingCodes,
      relevantFindings,
      isGenericTechnicalFallback,
      ...(fallbackReasons.length > 0
        ? { genericFallbackReason: redactTextWithSecretLiterals(fallbackReasons.join(' ')) }
        : {}),
      testStatus:
        relevantFindings.some((f) => f.severity === 'ERROR') || isGenericTechnicalFallback
          ? 'requires_finding_clarification'
          : 'ready_for_uat_review',
    });
  };

  if (!entryNode) {
    finalizePath([], [], false);
  } else {
    const dfs = (
      currentId: string,
      visited: Set<string>,
      pathNodes: string[],
      conditions: FlowIRUatConditionStep[],
      depth: number
    ) => {
      if (collectedPaths.length >= maxPaths) {
        truncatedByPathLimit = true;
        return;
      }
      const node = nodeById.get(currentId);
      if (!node) {
        finalizePath(pathNodes, conditions, false);
        return;
      }
      if (depth > maxDepth) {
        finalizePath(pathNodes, conditions, true);
        return;
      }

      const nextPathNodes = [...pathNodes, currentId];
      if (node.kind === 'terminal') {
        finalizePath(nextPathNodes, conditions, false);
        return;
      }

      const outs = outgoingById.get(currentId) || [];
      if (node.terminal || outs.length === 0) {
        finalizePath(nextPathNodes, conditions, false);
        return;
      }

      const nextVisited = new Set(visited);
      nextVisited.add(currentId);

      // Deduplicate identical (to, type, matchValue) edges (e.g. timeout & noMatch to same fallback)
      // while preserving distinct branch semantics for UAT coverage
      for (const tr of outs) {
        if (collectedPaths.length >= maxPaths) {
          truncatedByPathLimit = true;
          return;
        }
        const condStep = describeUatConditionStep(node, tr);
        const nextConds = condStep ? [...conditions, condStep] : conditions;

        if (nextVisited.has(tr.to)) {
          finalizePath(nextPathNodes, nextConds, true);
          continue;
        }

        dfs(tr.to, nextVisited, nextPathNodes, nextConds, depth + 1);
      }
    };

    dfs(entryNode.id, new Set<string>(), [], [], 0);
  }

  return {
    schemaVersion: '1.0',
    artifactKind: 'flowir_uat_path_matrix',
    flowId,
    sourceScript,
    targetFlowType,
    maxPathsLimit: maxPaths,
    truncatedByPathLimit,
    totalPaths: collectedPaths.length,
    genericFallbackCount: collectedPaths.filter((p) => p.isGenericTechnicalFallback).length,
    pathsWithFindingsCount: collectedPaths.filter((p) => p.relevantFindings.length > 0).length,
    paths: collectedPaths,
  };
}

/**
 * GEN-18: Erzeugt optionale, vorbereitende Reporting-Instrumentierungs-Hinweise
 * (`addFlowMilestone`, `setFlowOutcome`) direkt aus FlowIR-Knoten.
 * Erfindet ausdrücklich KEINE produktiven Fach-KPIs und verändert das erzeugte Archy-YAML nicht.
 */
export function buildReportingInstrumentationHintsFromFlowIR(
  ir: FlowIR
): FlowIRReportingInstrumentationPlan {
  const flowId = ir.meta.flowId || 'Flow';
  const flowSlug = toUatSlug(flowId, 'Flow');
  const sourceScript = ir.meta.sourceScript || flowId;
  const targetFlowType: GenesysTargetFlowType = ir.meta.targetFlowType || 'inboundCall';
  const supportedInTargetFlowType = targetFlowType === 'inboundCall';

  const milestoneHints: FlowIRReportingMilestoneSuggestion[] = [];
  const outcomeHints: FlowIRReportingOutcomeSuggestion[] = [];
  const seenMilestoneSlugs = new Set<string>();
  const seenOutcomeSlugs = new Set<string>();

  const uniqueSlug = (base: string, registry: Set<string>): string => {
    let candidate = base;
    let idx = 2;
    while (registry.has(candidate.toLowerCase())) {
      candidate = `${base}_${idx}`;
      idx += 1;
    }
    registry.add(candidate.toLowerCase());
    return candidate;
  };

  for (const node of ir.nodes || []) {
    const line = node.sourceTrace?.lineStart;
    if (node.kind === 'entry') {
      milestoneHints.push({
        milestoneSlug: uniqueSlug(`MS_${flowSlug}_Entry`, seenMilestoneSlugs),
        archyAction: 'addFlowMilestone',
        optionalPreparatoryHint: true,
        anchorNodeId: node.id,
        anchorNodeKind: node.kind,
        anchorNodeName: redactTextWithSecretLiterals(node.name),
        placement: 'after_node',
        sourceLine: line,
        technicalRationale:
          'Optionaler technischer Einstiegs-Meilenstein unmittelbar nach Flow-Start zur Erfassung von Flow-Eintritten.',
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.MILESTONE_KPI_NAME,
      });
    } else if (node.kind === 'scheduleCheck') {
      const sg = toUatSlug(String(node.parameters?.scheduleGroup || node.name), 'Schedule');
      milestoneHints.push({
        milestoneSlug: uniqueSlug(`MS_${flowSlug}_Schedule_${sg}`, seenMilestoneSlugs),
        archyAction: 'addFlowMilestone',
        optionalPreparatoryHint: true,
        anchorNodeId: node.id,
        anchorNodeKind: node.kind,
        anchorNodeName: redactTextWithSecretLiterals(node.name),
        placement: 'before_node',
        sourceLine: line,
        technicalRationale:
          'Optionaler technischer Meilenstein an Zeitplan-/Feiertagspruefung (Open/Closed/Holiday-Verteilung).',
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.MILESTONE_KPI_NAME,
      });
    } else if (node.kind === 'collectInput') {
      const varSlug = toUatSlug(String(node.parameters?.targetVariable || node.name), 'Input');
      milestoneHints.push({
        milestoneSlug: uniqueSlug(`MS_${flowSlug}_Input_${varSlug}`, seenMilestoneSlugs),
        archyAction: 'addFlowMilestone',
        optionalPreparatoryHint: true,
        anchorNodeId: node.id,
        anchorNodeKind: node.kind,
        anchorNodeName: redactTextWithSecretLiterals(node.name),
        placement: 'after_node',
        sourceLine: line,
        technicalRationale:
          'Optionaler technischer Meilenstein nach DTMF-Eingabeerfassung (Success vs. Timeout/NoMatch).',
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.MILESTONE_KPI_NAME,
      });
    } else if (node.kind === 'dataAction') {
      const actSlug = toUatSlug(node.integration?.targetAction || node.name, 'DataAction');
      milestoneHints.push({
        milestoneSlug: uniqueSlug(`MS_${flowSlug}_Integration_${actSlug}`, seenMilestoneSlugs),
        archyAction: 'addFlowMilestone',
        optionalPreparatoryHint: true,
        anchorNodeId: node.id,
        anchorNodeKind: node.kind,
        anchorNodeName: redactTextWithSecretLiterals(node.name),
        placement: 'after_node',
        sourceLine: line,
        technicalRationale:
          'Optionaler technischer Meilenstein nach externer Data Action / Data-Table-Abfrage (Erfolg vs. Fehler/Timeout).',
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.MILESTONE_KPI_NAME,
      });
    } else if (node.kind === 'transfer') {
      const targetSlug = toUatSlug(String(node.parameters?.target || node.name), 'Transfer');
      const kind: FlowIRUatOutcomeKind =
        node.actionType === 'transferToNumber'
          ? 'transferToNumber'
          : node.actionType === 'transferToVoicemail'
          ? 'transferToVoicemail'
          : 'transferToAcd';
      milestoneHints.push({
        milestoneSlug: uniqueSlug(`MS_${flowSlug}_Transfer_${targetSlug}`, seenMilestoneSlugs),
        archyAction: 'addFlowMilestone',
        optionalPreparatoryHint: true,
        anchorNodeId: node.id,
        anchorNodeKind: node.kind,
        anchorNodeName: redactTextWithSecretLiterals(node.name),
        placement: 'before_node',
        sourceLine: line,
        technicalRationale: `Optionaler technischer Meilenstein unmittelbar vor ${kind} ("${redactTextWithSecretLiterals(String(node.parameters?.target || node.name))}").`,
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.MILESTONE_KPI_NAME,
      });
      outcomeHints.push({
        outcomeSlug: uniqueSlug(`OUT_${flowSlug}_${kind}_${targetSlug}`, seenOutcomeSlugs),
        archyAction: 'setFlowOutcome',
        optionalPreparatoryHint: true,
        terminalNodeId: node.id,
        terminalNodeName: redactTextWithSecretLiterals(node.name),
        expectedOutcomeKind: kind,
        suggestedValuePlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_VALUE,
        sourceLine: line,
        technicalRationale: `Optionaler technischer Flow-Outcome-Kandidat vor ${kind} — Bewertung (Success/Failure) erst nach fachlicher KPI-Vorgabe festlegen.`,
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_KPI_NAME,
      });
    } else if (node.kind === 'action' && node.actionType === 'createCallback') {
      const targetSlug = toUatSlug(String(node.parameters?.target || node.name), 'Callback');
      outcomeHints.push({
        outcomeSlug: uniqueSlug(`OUT_${flowSlug}_Callback_${targetSlug}`, seenOutcomeSlugs),
        archyAction: 'setFlowOutcome',
        optionalPreparatoryHint: true,
        terminalNodeId: node.id,
        terminalNodeName: redactTextWithSecretLiterals(node.name),
        expectedOutcomeKind: 'createCallback',
        suggestedValuePlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_VALUE,
        sourceLine: line,
        technicalRationale:
          'Optionaler technischer Flow-Outcome-Kandidat nach Callback-Erstellung — Bewertung nach KPI-Vorgabe definieren.',
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_KPI_NAME,
      });
    } else if (node.kind === 'disconnect') {
      const reasonSlug = toUatSlug(String(node.parameters?.reason || 'Normal'), 'Normal');
      outcomeHints.push({
        outcomeSlug: uniqueSlug(`OUT_${flowSlug}_Disconnect_${reasonSlug}`, seenOutcomeSlugs),
        archyAction: 'setFlowOutcome',
        optionalPreparatoryHint: true,
        terminalNodeId: node.id,
        terminalNodeName: redactTextWithSecretLiterals(node.name),
        expectedOutcomeKind: 'disconnect',
        suggestedValuePlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_VALUE,
        sourceLine: line,
        technicalRationale:
          'Optionaler technischer Flow-Outcome-Kandidat vor Anrufbeendigung (Disconnect) — ob gewuenschte Self-Service-Beendigung oder Abbruch, muss fachlich festgelegt werden.',
        kpiPlaceholder: REPORTING_INSTRUMENTATION_PLACEHOLDERS.OUTCOME_KPI_NAME,
      });
    }
  }

  return {
    schemaVersion: '1.0',
    artifactKind: 'optional_preparatory_reporting_hints',
    productionKpiConfigured: false,
    autoEmittedInArchyYaml: false,
    disclaimer:
      'Optionale, rein technische Vorbereitungs-Hinweise fuer Genesys Cloud Flow Milestones (addFlowMilestone) und Flow Outcomes (setFlowOutcome). Keine produktiven Fach-KPIs vorbelegt — Namen, Zielobjekte in Genesys Admin und Success/Failure-Semantik muessen vor Aktivierung fachlich abgestimmt werden.',
    flowId,
    sourceScript,
    targetFlowType,
    supportedInTargetFlowType,
    flowTypeSupportNote: supportedInTargetFlowType
      ? 'Inbound Call Flows unterstuetzen addFlowMilestone und setFlowOutcome nativ nach Anlage der Objekte in Genesys Cloud Admin.'
      : `Ziel-Flow-Typ "${targetFlowType}": Einsatz von Flow Milestones / Outcomes gegen Architect-Flow-Typ-Regeln pruefen (typischerweise primär im aufrufenden Inbound Call Flow verankert).`,
    milestoneHints,
    outcomeHints,
  };
}

/**
 * GEN-18: Serialisiert eine oder mehrere FlowIR-UAT-Pfadmatrizen deterministisch als UTF-8 CSV
 * fuer Excel- oder Testmanagement-Import.
 */
export function formatUatPathMatrixCsv(matrices: FlowIRUatPathMatrix[]): string {
  const header = [
    'path_id',
    'flow_id',
    'source_script',
    'target_flow_type',
    'trigger',
    'conditions_and_inputs',
    'expected_outcome_kind',
    'expected_target',
    'expected_outcome_summary',
    'relevant_findings',
    'generic_technical_fallback',
    'test_status',
  ];
  const rows: string[][] = [header];
  for (const matrix of matrices) {
    for (const tc of matrix.paths) {
      rows.push([
        tc.pathId,
        tc.flowId,
        tc.sourceScript,
        tc.targetFlowType,
        tc.trigger,
        tc.conditionsSummary,
        tc.expectedOutcomeKind,
        tc.expectedTarget,
        tc.expectedOutcomeSummary,
        tc.relevantFindingCodes.join(' | '),
        tc.isGenericTechnicalFallback ? 'true' : 'false',
        tc.testStatus,
      ]);
    }
  }
  return rows.map((row) => row.map((cell) => escapeUatCsvCell(cell)).join(',')).join('\n');
}

