/**
 * 100 % Offline & In-Memory Avaya AACC (OCL) -> Genesys Cloud Architect (Archy YAML)
 * Zweistufiger deterministischer Konverter:
 *   - EBENE 1 (genesysMigrationGraph.ts): Plattformneutraler Migrations-Graph (IR)
 *   - EBENE 2 (diese Datei): Genesys Archy YAML Renderer, Graph-Mermaid Renderer & Rekursiver Validator
 *
 * Strikte Datenschutz- & Isolations-Vorgabe:
 * - KEIN Dateisystem-I/O (`fs`, `path`) und KEINE Netzwerk-Aufrufe (`fetch`, `XMLHttpRequest`).
 * - Reine, seiteneffektfreie In-Memory-Verarbeitung (Read-Only auf Avaya ScriptWorkspace / AuditReport).
 * - Keinerlei Änderungen an Avaya-Parsern oder Avaya-Erkennungsregeln.
 */
import JSZip from 'jszip';
import { ScriptModule, ScriptWorkspace } from '../types/mermaidStudio';
import {
  buildScriptWorkspace,
  canonicalScriptMatchKey,
  parseCallflowTextWithFallback,
  stripKnownScriptExtension,
} from './scriptCallflowParser';
import {
  AuditReport,
  ParsedScriptNode,
  runCallflowAudit,
} from './auditCallflows';
import {
  BuildMigrationGraphResult,
  HolidayLookupTargetKind,
  MigrationFlowGraph,
  MigrationGraphWarning,
  MigrationStep,
  MigrationTaskGraph,
  MigrationVariableDataType,
  MigrationVariableDecl,
  NormalizeTransferTargetOptions,
  ResolvedHolidayLookupRecord,
  ResolvedHolidayMapping,
  ResolvedTargetConfig,
  StepExpressionReview,
  StepMigrationAnnotation,
  StepProvenanceFinding,
  buildMigrationFlowGraph,
  flattenMigrationSteps,
  isRecognizedHolidayDbVarName,
  isStepListTerminal,
  matchResolvedHolidayMapping,
  normalizeTransferTarget,
  toCleanGraphSlug,
} from './genesysMigrationGraph';
import {
  FlowIR,
  FlowIRDocument,
  FlowIRExpressionReview,
  FlowIRFinding,
  FlowIRFindingCategory,
  FlowIRFindingCode,
  FlowIRMigrationAnnotation,
  FlowIRReportingInstrumentationPlan,
  FlowIRReportingMilestoneSuggestion,
  FlowIRReportingOutcomeSuggestion,
  FlowIRTask,
  FlowIRTaskVariableDecl,
  FlowIRUatConditionStep,
  FlowIRUatOutcomeKind,
  FlowIRUatPathMatrix,
  FlowIRUatPathTestCase,
  FlowIRValidationResult,
  FlowIRVariable,
  FlowIRWarningClass,
  REPORTING_INSTRUMENTATION_PLACEHOLDERS,
  RenderedModeReport,
  buildFlowIRFromMigrationGraph,
  buildReportingInstrumentationHintsFromFlowIR,
  buildUatPathMatrixFromFlowIR,
  classifyFlowIRFinding,
  formatOrderedMigrationAnnotations,
  formatUatPathMatrixCsv,
  normalizeWarningClass,
  renderArchyYamlFromFlowIR,
  renderAvayaView,
  renderGenesysView,
  validateIR,
  verifyFlowIRCommentParity,
} from './genesysFlowIR';
import {
  BuildProvisioningBundleInput,
  GenesysAdminChecklistItem,
  GenesysAdminObjectType,
  GenesysAdminProvisioningBundle,
  GenesysAdminProvisioningManifest,
  GenesysCompanionFlowTemplateEntry,
  GenesysDataActionsTemplate,
  GenesysDataActionTemplateEntry,
  GenesysDataTableCsvTemplate,
  GenesysDetectedFeasibilityItem,
  GenesysDiagramNodeMeta,
  GenesysEmergencyGroupTemplateEntry,
  GenesysFeasibilityCategory,
  GenesysFeasibilityLevel,
  GenesysFeasibilityPattern,
  GenesysFlowFeasibilityReport,
  GenesysPromptUploadEntry,
  GenesysPromptUploadManifest,
  GenesysProvisioningArtifactDescriptor,
  GenesysProvisioningTemplateHeader,
  GenesysQueuesSkillsTemplate,
  GenesysQueueTemplateEntry,
  GenesysScheduleGroupTemplateEntry,
  GenesysSchedulesEmergencyTemplate,
  GenesysSkillTemplateEntry,
  GENESYS_FEASIBILITY_BY_ID,
  GENESYS_FEASIBILITY_CATALOG,
  GENESYS_FEASIBILITY_CATEGORIES,
  PROVISIONING_TEMPLATE_PLACEHOLDERS,
  buildGenesysAdminProvisioningBundleFromChecklist,
  buildGenesysFeasibilityReportForScript,
  buildGenesysFeasibilityReportForWorkspace,
} from './genesysFeasibilityGuide';
import {
  ALL_KNOWN_VARIABLE_PROPS,
  ARCHY_ACTION_SCHEMA,
  ARCHY_CALIBRATION_HOTSPOTS,
  ARCHY_ORG_DEPENDENT_ACTIONS,
  ARCHY_SUPPORTED_ROOTS,
  ARCHY_TASK_ALLOWED_KEYS,
  ARCHY_VARIABLE_TYPES,
  ARCHY_VERIFICATION_STATUSES,
  ArchyActionRule,
  ArchyCalibrationHotspotId,
  ArchyVerificationStatus,
  ArchyYamlValidationIssueCode,
  AudioBindingMode,
  BACKWARD_GOTO_LOOP_CLASSES,
  BackwardGotoLoopClass,
  COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS,
  DEFAULT_ARCHY_LANGUAGE,
  DEFAULT_AUDIO_BINDING_MODE,
  DEFAULT_COUNTRY_CALLING_CODE,
  DEFAULT_PRIORITY_MAPPING_POLICY,
  FINDING_CODES,
  GENESYS_FLOW_TYPE_LABELS,
  GENESYS_FLOW_TYPE_RULES,
  GenesysTargetFlowType,
  GenesysWarningCode,
  MappedPriorityResult,
  NormalizedAvayaLanguageResult,
  PriorityMappingMode,
  PriorityMappingPolicy,
  TERMINAL_ACTION_TYPES,
  TargetClassificationOverrideKind,
  VALIDATOR_ISSUE_CODES,
  WARNING_CODES,
  buildArchyCliVerifyCommandHint,
  checkActionForFlowType,
  getFlowTypeRuleSpec,
  getVariableAllowedProperties,
  mapAvayaPriorityToGenesys,
  normalizeAvayaLanguageCode,
  normalizeCountryCallingCode,
} from './genesysArchyRules';
import {
  isHardcodedApiSecretAssignment,
  redactTextWithSecretLiterals,
} from './flixcheckSpec';

export type {
  HolidayLookupTargetKind,
  MigrationFlowGraph,
  MigrationStep,
  MigrationTaskGraph,
  MigrationVariableDataType,
  MigrationVariableDecl,
  NormalizeTransferTargetOptions,
  NormalizedTransferTarget,
  ResolvedHolidayLookupRecord,
  ResolvedHolidayMapping,
  ResolvedTargetConfig,
  StepExpressionReview,
  StepMigrationAnnotation,
} from './genesysMigrationGraph';
export {
  isRecognizedHolidayDbVarName,
  matchResolvedHolidayMapping,
  normalizeTransferTarget,
};
export type {
  FlowIR,
  FlowIRDocument,
  FlowIRExpressionReview,
  FlowIRFinding,
  FlowIRFindingCategory,
  FlowIRFindingCode,
  FlowIRMigrationAnnotation,
  FlowIRNode,
  FlowIRNodeKind,
  FlowIRReportingInstrumentationPlan,
  FlowIRReportingMilestoneSuggestion,
  FlowIRReportingOutcomeSuggestion,
  FlowIRSourceTrace,
  FlowIRTask,
  FlowIRTaskVariableDecl,
  FlowIRTransferTargetType,
  FlowIRTransition,
  FlowIRTransitionType,
  FlowIRUatConditionStep,
  FlowIRUatOutcomeKind,
  FlowIRUatPathMatrix,
  FlowIRUatPathTestCase,
  FlowIRValidationResult,
  FlowIRVariable,
  FlowIRWarningClass,
  RenderedModeReport,
} from './genesysFlowIR';
export {
  REPORTING_INSTRUMENTATION_PLACEHOLDERS,
  buildFlowIRFromMigrationGraph,
  buildReportingInstrumentationHintsFromFlowIR,
  buildUatPathMatrixFromFlowIR,
  classifyFlowIRFinding,
  formatOrderedMigrationAnnotations,
  formatUatPathMatrixCsv,
  normalizeWarningClass,
  renderArchyYamlFromFlowIR,
  renderAvayaView,
  renderGenesysView,
  validateIR,
  verifyFlowIRCommentParity,
};
export type {
  ArchyActionRule,
  ArchyCalibrationHotspotId,
  ArchyVerificationStatus,
  ArchyYamlValidationIssueCode,
  AudioBindingMode,
  BackwardGotoLoopClass,
  BuildProvisioningBundleInput,
  GenesysAdminChecklistItem,
  GenesysAdminObjectType,
  GenesysAdminProvisioningBundle,
  GenesysAdminProvisioningManifest,
  GenesysCompanionFlowTemplateEntry,
  GenesysDataActionsTemplate,
  GenesysDataActionTemplateEntry,
  GenesysDataTableCsvTemplate,
  GenesysDetectedFeasibilityItem,
  GenesysDiagramNodeMeta,
  GenesysEmergencyGroupTemplateEntry,
  GenesysFeasibilityCategory,
  GenesysFeasibilityLevel,
  GenesysFeasibilityPattern,
  GenesysFlowFeasibilityReport,
  GenesysPromptUploadEntry,
  GenesysPromptUploadManifest,
  GenesysProvisioningArtifactDescriptor,
  GenesysProvisioningTemplateHeader,
  GenesysQueuesSkillsTemplate,
  GenesysQueueTemplateEntry,
  GenesysScheduleGroupTemplateEntry,
  GenesysSchedulesEmergencyTemplate,
  GenesysSkillTemplateEntry,
  GenesysTargetFlowType,
  GenesysWarningCode,
  MappedPriorityResult,
  NormalizedAvayaLanguageResult,
  PriorityMappingMode,
  PriorityMappingPolicy,
  TargetClassificationOverrideKind,
};
export {
  ARCHY_ACTION_SCHEMA,
  ARCHY_CALIBRATION_HOTSPOTS,
  ARCHY_ORG_DEPENDENT_ACTIONS,
  ARCHY_SUPPORTED_ROOTS,
  ARCHY_TASK_ALLOWED_KEYS,
  ARCHY_VARIABLE_TYPES,
  ARCHY_VERIFICATION_STATUSES,
  BACKWARD_GOTO_LOOP_CLASSES,
  COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS,
  DEFAULT_ARCHY_LANGUAGE,
  DEFAULT_AUDIO_BINDING_MODE,
  DEFAULT_COUNTRY_CALLING_CODE,
  DEFAULT_PRIORITY_MAPPING_POLICY,
  FINDING_CODES,
  GENESYS_FEASIBILITY_BY_ID,
  GENESYS_FEASIBILITY_CATALOG,
  GENESYS_FEASIBILITY_CATEGORIES,
  GENESYS_FLOW_TYPE_LABELS,
  GENESYS_FLOW_TYPE_RULES,
  PROVISIONING_TEMPLATE_PLACEHOLDERS,
  TERMINAL_ACTION_TYPES,
  VALIDATOR_ISSUE_CODES,
  WARNING_CODES,
  buildArchyCliVerifyCommandHint,
  buildGenesysAdminProvisioningBundleFromChecklist,
  buildGenesysFeasibilityReportForScript,
  buildGenesysFeasibilityReportForWorkspace,
  checkActionForFlowType,
  getFlowTypeRuleSpec,
  getVariableAllowedProperties,
  mapAvayaPriorityToGenesys,
  normalizeAvayaLanguageCode,
  normalizeCountryCallingCode,
};

export type GenesysReadinessLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export function formatGenesysEffortLevel(
  level?: GenesysReadinessLevel | string | null
): string {
  switch (String(level || '').toUpperCase()) {
    case 'HIGH':
    case 'HOCH':
      return 'Hoch';
    case 'MEDIUM':
    case 'MITTEL':
      return 'Mittel';
    case 'LOW':
    case 'GERING':
      return 'Gering';
    default:
      return level ? String(level) : '';
  }
}

export type GenesysActionKind =
  | 'playAudio'
  | 'collectInput'
  | 'menu'
  | 'callDataAction'
  | 'callCommonModule'
  | 'callTask'
  | 'jumpToReusableTask'
  | 'decision'
  | 'switch'
  | 'loop'
  | 'setParticipantData'
  | 'getParticipantData'
  | 'updateData'
  | 'transferToAcd'
  | 'transferToNumber'
  | 'disconnect'
  | 'evaluateScheduleGroup'
  | 'playHoldMusic'
  | 'delay'
  | 'setPriority'
  | 'createCallback'
  | 'transferToVoicemail'
  | 'setLanguage'
  | 'callDataTableLookup'
  | 'setUuiData';

export interface ArchyYamlValidationIssue {
  lineNumber: number;
  code: string;
  severity: 'error' | 'warning';
  field?: string;
  message: string;
  suggestion?: string;
}

export interface ArchyYamlValidationOptions {
  /** Optionaler Dateiname für den generierten CLI-Verify-Hinweis (`archy validate --file <fileName>`). */
  fileName?: string;
  /**
   * Optionaler Testhaken / externes Bestätigungsflag eines echten `archy validate`-CLI-Laufs (GEN-15).
   * Wird niemals intern erfunden oder simuliert: nur wenn ein externer CLI-Runner `cliVerified: true`
   * übergibt und die Offline-Validierung fehlerfrei ist, wird `archy_cli_verified` gesetzt.
   */
  cliVerified?: boolean;
}

export interface ArchyYamlValidationResult {
  isValid: boolean;
  detectedFlowType?: GenesysTargetFlowType;
  /**
   * GEN-15: Ehrlicher Verifikationsstatus des Archy-YAML-Artefakts:
   * - `offline_validation_failed`: Offline-4-Stufen-Validator meldet Schema-/Syntaxfehler
   * - `offline_heuristic_validated`: Offline-Schema valide, keine externen Zielorg-Abhängigkeiten, keine echte CLI ausgeführt
   * - `pending_archy_cli_verify`: Offline-Schema valide, aber Zielorg-Objekte / CLI-abhängige Hotspots erfordern `archy validate`
   * - `archy_cli_verified`: Offline-Schema valide UND externer `archy validate`-CLI-Lauf bestätigt
   */
  verificationStatus: ArchyVerificationStatus;
  /** GEN-15: Gibt an, ob ein nachgelagerter `archy validate`-Lauf gegen eine Zielorg erforderlich ist. */
  requiresArchyCliVerification: boolean;
  /** GEN-15: Kanonischer CLI-Befehl (`archy validate --file <archyFilename>`). */
  cliVerifyCommandHint: string;
  /** GEN-15: Liste der in diesem YAML erkannten und gegen das kalibrierte Schema geprüften Hotspots. */
  calibratedHotspots: ArchyCalibrationHotspotId[];
  /** GEN-15: Erkannte Zielorg-Objektabhängigkeiten (Queues, Data Actions, Prompts, Division, Supported Languages etc.). */
  orgDependencies: string[];
  errors: ArchyYamlValidationIssue[];
  warnings: ArchyYamlValidationIssue[];
  stats: {
    lineCount: number;
    taskCount: number;
    actionCount: number;
    variableCount: number;
  };
}

export interface GenesysVariableDecl {
  /** Clean unscoped variable declaration name (e.g. "avayaOriginScript", "GV_Region", "collectedDigits"). */
  name: string;
  originalName: string;
  /** Architect reference syntax (e.g. "Flow.avayaOriginScript", "Task.collectedDigits"). */
  archyName: string;
  scope: 'participantData' | 'flow' | 'task';
  dataType: MigrationVariableDataType;
  initialValue: string;
  isInput?: boolean;
  isOutput?: boolean;
}

export interface GenesysMappedAction {
  id: string;
  kind: GenesysActionKind;
  avayaCommand: string;
  genesysLabel: string;
  lineNumber: number;
  target?: string;
  targetSlug?: string;
  dataActionCategory?:
    | 'Oracle_Integration'
    | 'FlixCheck_API'
    | 'Genesys_Cloud_Data_Actions'
    | 'Holiday_Service'
    | 'External_Holiday_Integration';
  skills?: string[];
  isMultiSkillset?: boolean;
  isBackwardGoto?: boolean;
  loopClass?: BackwardGotoLoopClass;
  hasUnstructuredCycle?: boolean;
  maxLoopCount?: number;
  priorityValue?: number;
  originalPriorityValue?: number;
  priorityMappingMode?: PriorityMappingMode;
  priorityScope?: 'pre_queue_consumed' | 'post_queue_inqueue' | 'pre_queue_unconsumed';
  delaySeconds?: number;
  languageCode?: string;
  rawLanguageCode?: string;
  isUnmappedLanguage?: boolean;
  expressionValue?: string;
  dataTableKey?: string;
  isEmergencyCheck?: boolean;
  variableName?: string;
  archyVariableName?: string;
  conditionLabel?: string;
  choices?: Array<{ digit: string; target: string }>;
  isBrokenTarget?: boolean;
  warning?: string;
}

export interface GenesysProjectOverrides {
  /** GEN-16: Manuell bearbeitete Archy-YAML-Inhalte pro kanonischem scriptKey. */
  customYamlByScriptKey: Record<string, string>;
  /** GEN-16: Manuelle Flow-Typ-Overrides pro kanonischem scriptKey ('inboundCall' | 'commonModule' | 'inqueueCall'). */
  flowTypeOverridesByScriptKey: Record<string, GenesysTargetFlowType>;
  /** GEN-16: Manuelle Ziel-/Klassifikations-Overrides pro Avaya-Ziel-Token (Queue vs. E.164 vs. Skript). */
  targetClassificationOverrides: Record<string, TargetClassificationOverrideKind>;
  /** GEN-16: Manuelle Holiday-Mapping-Konfiguration & Per-Variable-Overrides. */
  holidayMappingOverrides: ResolvedTargetConfig;
}

export const DEFAULT_GENESYS_PROJECT_OVERRIDES: GenesysProjectOverrides = {
  customYamlByScriptKey: {},
  flowTypeOverridesByScriptKey: {},
  targetClassificationOverrides: {},
  holidayMappingOverrides: {
    enabled: true,
    holidayLookupTarget: 'dataAction',
    variableMappings: {},
  },
};

const VALID_TARGET_FLOW_TYPES: ReadonlySet<GenesysTargetFlowType> = new Set([
  'inboundCall',
  'commonModule',
  'inqueueCall',
]);

const VALID_TARGET_CLASSIFICATION_KINDS: ReadonlySet<TargetClassificationOverrideKind> = new Set([
  'internal-script',
  'internal-queue',
  'external-e164',
]);

/**
 * GEN-16: Normalisiert und bereinigt einen Projekt-Override-Store für sichere
 * lokale Persistenz (localStorage / Offline-Seed / JSON-Export) und Übersetzung.
 */
export function normalizeGenesysProjectOverrides(
  raw?: Partial<GenesysProjectOverrides> | null
): GenesysProjectOverrides {
  const customYamlByScriptKey: Record<string, string> = {};
  if (raw?.customYamlByScriptKey && typeof raw.customYamlByScriptKey === 'object') {
    for (const [rawKey, val] of Object.entries(raw.customYamlByScriptKey)) {
      if (typeof val !== 'string' || !val.trim()) continue;
      const key = canonicalScriptMatchKey(rawKey) || rawKey.trim().toLowerCase();
      if (!key) continue;
      customYamlByScriptKey[key] = val;
    }
  }

  const flowTypeOverridesByScriptKey: Record<string, GenesysTargetFlowType> = {};
  if (raw?.flowTypeOverridesByScriptKey && typeof raw.flowTypeOverridesByScriptKey === 'object') {
    for (const [rawKey, val] of Object.entries(raw.flowTypeOverridesByScriptKey)) {
      if (!VALID_TARGET_FLOW_TYPES.has(val as GenesysTargetFlowType)) continue;
      const key = canonicalScriptMatchKey(rawKey) || rawKey.trim().toLowerCase();
      if (!key) continue;
      flowTypeOverridesByScriptKey[key] = val as GenesysTargetFlowType;
    }
  }

  const targetClassificationOverrides: Record<string, TargetClassificationOverrideKind> = {};
  if (raw?.targetClassificationOverrides && typeof raw.targetClassificationOverrides === 'object') {
    for (const [rawKey, val] of Object.entries(raw.targetClassificationOverrides)) {
      const cleanKey = String(rawKey || '').trim();
      if (!cleanKey || !VALID_TARGET_CLASSIFICATION_KINDS.has(val as TargetClassificationOverrideKind)) {
        continue;
      }
      targetClassificationOverrides[cleanKey] = val as TargetClassificationOverrideKind;
    }
  }

  const VALID_HOLIDAY_ACTION_CATEGORIES = new Set<
    NonNullable<ResolvedTargetConfig['defaultHolidayActionCategory']>
  >([
    'Holiday_Service',
    'External_Holiday_Integration',
    'Oracle_Integration',
    'FlixCheck_API',
    'Genesys_Cloud_Data_Actions',
  ]);

  const rawHoliday = raw?.holidayMappingOverrides;
  const holidayVariableMappings: Record<string, ResolvedHolidayMapping> = {};
  if (rawHoliday?.variableMappings && typeof rawHoliday.variableMappings === 'object') {
    for (const [varName, entry] of Object.entries(rawHoliday.variableMappings)) {
      const cleanVar = String(varName || '').trim();
      if (!cleanVar || !entry || typeof entry !== 'object') continue;
      const trimmedActionCat =
        typeof entry.actionCategory === 'string' ? entry.actionCategory.trim() : '';
      const validActionCat = VALID_HOLIDAY_ACTION_CATEGORIES.has(
        trimmedActionCat as NonNullable<ResolvedTargetConfig['defaultHolidayActionCategory']>
      )
        ? (trimmedActionCat as NonNullable<ResolvedTargetConfig['defaultHolidayActionCategory']>)
        : undefined;
      const sanitizedEntry: ResolvedHolidayMapping = {
        ...(typeof entry.enabled === 'boolean' ? { enabled: entry.enabled } : {}),
        ...(entry.lookupTarget === 'dataAction' || entry.lookupTarget === 'dataTable'
          ? { lookupTarget: entry.lookupTarget }
          : {}),
        ...(validActionCat ? { actionCategory: validActionCat } : {}),
        ...(typeof entry.actionName === 'string' && entry.actionName.trim()
          ? { actionName: entry.actionName.trim() }
          : {}),
        ...(typeof entry.dataTableName === 'string' && entry.dataTableName.trim()
          ? { dataTableName: entry.dataTableName.trim() }
          : {}),
        ...(typeof entry.booleanVarName === 'string' && entry.booleanVarName.trim()
          ? { booleanVarName: entry.booleanVarName.trim() }
          : {}),
        ...(typeof entry.dateExpression === 'string' && entry.dateExpression.trim()
          ? { dateExpression: entry.dateExpression.trim() }
          : {}),
        ...(typeof entry.holidayPromptSlug === 'string' && entry.holidayPromptSlug.trim()
          ? { holidayPromptSlug: entry.holidayPromptSlug.trim() }
          : {}),
        ...(typeof entry.holidayTtsText === 'string' && entry.holidayTtsText.trim()
          ? { holidayTtsText: entry.holidayTtsText.trim() }
          : {}),
      };
      holidayVariableMappings[cleanVar] = sanitizedEntry;
    }
  }

  const trimmedDefaultActionCat =
    typeof rawHoliday?.defaultHolidayActionCategory === 'string'
      ? rawHoliday.defaultHolidayActionCategory.trim()
      : '';
  const validDefaultActionCat = VALID_HOLIDAY_ACTION_CATEGORIES.has(
    trimmedDefaultActionCat as NonNullable<ResolvedTargetConfig['defaultHolidayActionCategory']>
  )
    ? (trimmedDefaultActionCat as NonNullable<ResolvedTargetConfig['defaultHolidayActionCategory']>)
    : undefined;

  const holidayMappingOverrides: ResolvedTargetConfig = {
    enabled:
      typeof rawHoliday?.enabled === 'boolean'
        ? rawHoliday.enabled
        : DEFAULT_GENESYS_PROJECT_OVERRIDES.holidayMappingOverrides.enabled,
    holidayLookupTarget:
      rawHoliday?.holidayLookupTarget === 'dataTable' ? 'dataTable' : 'dataAction',
    ...(validDefaultActionCat ? { defaultHolidayActionCategory: validDefaultActionCat } : {}),
    ...(typeof rawHoliday?.defaultHolidayActionName === 'string' &&
    rawHoliday.defaultHolidayActionName.trim()
      ? { defaultHolidayActionName: rawHoliday.defaultHolidayActionName.trim() }
      : {}),
    ...(typeof rawHoliday?.defaultHolidayDataTableName === 'string' &&
    rawHoliday.defaultHolidayDataTableName.trim()
      ? { defaultHolidayDataTableName: rawHoliday.defaultHolidayDataTableName.trim() }
      : {}),
    ...(typeof rawHoliday?.defaultBooleanVarName === 'string' &&
    rawHoliday.defaultBooleanVarName.trim()
      ? { defaultBooleanVarName: rawHoliday.defaultBooleanVarName.trim() }
      : {}),
    ...(typeof rawHoliday?.defaultDateExpression === 'string' &&
    rawHoliday.defaultDateExpression.trim()
      ? { defaultDateExpression: rawHoliday.defaultDateExpression.trim() }
      : {}),
    variableMappings: holidayVariableMappings,
  };

  return {
    customYamlByScriptKey,
    flowTypeOverridesByScriptKey,
    targetClassificationOverrides,
    holidayMappingOverrides,
  };
}

export interface GenesysProjectOverrideCounts {
  customYamlCount: number;
  flowTypeOverrideCount: number;
  targetClassificationOverrideCount: number;
  holidayVariableOverrideCount: number;
  totalCount: number;
}

export function countActiveGenesysProjectOverrides(
  overrides?: Partial<GenesysProjectOverrides> | null
): GenesysProjectOverrideCounts {
  const norm = normalizeGenesysProjectOverrides(overrides);
  const customYamlCount = Object.keys(norm.customYamlByScriptKey).length;
  const flowTypeOverrideCount = Object.keys(norm.flowTypeOverridesByScriptKey).length;
  const targetClassificationOverrideCount = Object.keys(norm.targetClassificationOverrides).length;
  const holidayVariableOverrideCount = Object.keys(
    norm.holidayMappingOverrides.variableMappings || {}
  ).length;
  return {
    customYamlCount,
    flowTypeOverrideCount,
    targetClassificationOverrideCount,
    holidayVariableOverrideCount,
    totalCount:
      customYamlCount +
      flowTypeOverrideCount +
      targetClassificationOverrideCount +
      holidayVariableOverrideCount,
  };
}

export interface GenesysTranslateOptions {
  precomputedAuditReport?: AuditReport;
  generatedAt?: string;
  /** Optionaler Kompatibilitäts-/Stub-Modus (Opt-In, Standard = false = Ehrliche Migration). */
  compatibilityStubMode?: boolean;
  /** Holiday DB: Guarded Standard Konfiguration (Standard = aktiv fuer erkannte Holiday-DB-Muster + Zeitpruefung; enabled: false = Strict Holiday Review). */
  resolvedTargetConfig?: ResolvedTargetConfig;
  /** GEN-12: Priority-Mapping-Policy (Standard = { mode: 'raw_with_mandatory_review' }). */
  priorityMappingPolicy?: PriorityMappingPolicy;
  /** GEN-13: Konfigurierbare Standardsprache für Archy-Flows (Standard = 'de-de'). */
  defaultLanguage?: string;
  /** GEN-13: Konfigurierbare Standard-Ländervorwahl für nationale Rufnummern (Standard = '+49'). */
  defaultCountryCallingCode?: string;
  /** GEN-13: Optionale Ziel-Division in Genesys Cloud (wird bei Nichtangabe im YAML weggelassen). */
  targetDivision?: string;
  /** GEN-13: Audio-/Prompt-Bindungsmodus ('tts_placeholder' = Default, 'user_prompt_ref' = Prompt.<Slug> Expression). */
  audioBindingMode?: AudioBindingMode;
  /** GEN-13: Optionale explizite Ziel-Klassifikations-Overrides für Transfer-/CDN-Ziele. */
  targetClassificationOverrides?: Record<string, TargetClassificationOverrideKind>;
  /** GEN-16: Manuelle Flow-Typ-Overrides pro scriptKey. */
  flowTypeOverridesByScriptKey?: Record<string, GenesysTargetFlowType>;
  /** GEN-16: Manuell bearbeitete Archy-YAML-Texte pro scriptKey. */
  customYamlByScriptKey?: Record<string, string>;
  /** GEN-16: Zentraler Projekt-Override-Store (Studio <-> ZIP <-> Callflow.html). */
  projectOverrides?: Partial<GenesysProjectOverrides>;
}

export type TranslateOptions = GenesysTranslateOptions;

/**
 * GEN-12 / GEN-13 Studio-UI-Konfiguration für parametrisierbare Sprach-, Prompt-,
 * Telefonie-, Divisions- und Priority-Mapping-Optionen.
 */
export interface GenesysTranslateUiSettings {
  priorityMappingPolicy: Required<PriorityMappingPolicy>;
  defaultLanguage: string;
  defaultCountryCallingCode: string;
  targetDivision: string;
  audioBindingMode: AudioBindingMode;
}

export const DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS: GenesysTranslateUiSettings = {
  priorityMappingPolicy: {
    mode: DEFAULT_PRIORITY_MAPPING_POLICY.mode,
    avayaScaleMax: DEFAULT_PRIORITY_MAPPING_POLICY.avayaScaleMax,
    genesysScaleMax: DEFAULT_PRIORITY_MAPPING_POLICY.genesysScaleMax,
  },
  defaultLanguage: DEFAULT_ARCHY_LANGUAGE,
  defaultCountryCallingCode: '+49',
  targetDivision: '',
  audioBindingMode: DEFAULT_AUDIO_BINDING_MODE,
};

export function normalizeGenesysTranslateUiSettings(
  raw?:
    | (Partial<Omit<GenesysTranslateUiSettings, 'priorityMappingPolicy'>> & {
        priorityMappingPolicy?: Partial<PriorityMappingPolicy>;
      })
    | null
): GenesysTranslateUiSettings {
  const mode: PriorityMappingMode =
    raw?.priorityMappingPolicy?.mode === 'inverted_linear'
      ? 'inverted_linear'
      : 'raw_with_mandatory_review';
  const avayaScaleMax = Number.isFinite(raw?.priorityMappingPolicy?.avayaScaleMax)
    ? Math.max(1, Math.min(1000, Math.round(raw!.priorityMappingPolicy!.avayaScaleMax!)))
    : DEFAULT_PRIORITY_MAPPING_POLICY.avayaScaleMax;
  const genesysScaleMax = Number.isFinite(raw?.priorityMappingPolicy?.genesysScaleMax)
    ? Math.max(1, Math.min(10000000, Math.round(raw!.priorityMappingPolicy!.genesysScaleMax!)))
    : DEFAULT_PRIORITY_MAPPING_POLICY.genesysScaleMax;
  const langCandidate = String(raw?.defaultLanguage || '').trim();
  const normalizedLang = langCandidate
    ? normalizeAvayaLanguageCode(langCandidate, DEFAULT_ARCHY_LANGUAGE).languageCode
    : DEFAULT_ARCHY_LANGUAGE;
  const normalizedCc = normalizeCountryCallingCode(raw?.defaultCountryCallingCode);
  const targetDivision = String(raw?.targetDivision || '').trim();
  const audioBindingMode: AudioBindingMode =
    raw?.audioBindingMode === 'user_prompt_ref' ? 'user_prompt_ref' : DEFAULT_AUDIO_BINDING_MODE;
  return {
    priorityMappingPolicy: {
      mode,
      avayaScaleMax,
      genesysScaleMax,
    },
    defaultLanguage: normalizedLang,
    defaultCountryCallingCode: normalizedCc,
    targetDivision,
    audioBindingMode,
  };
}

export interface GenesysScriptWarning {
  code: GenesysWarningCode;
  severity: 'warning' | 'blocker';
  message: string;
  lineNumber?: number;
}

export interface GenesysScriptTranslation {
  scriptKey: string;
  scriptNumber: string;
  fileName: string;
  cleanName: string;
  archyFilename: string;
  isEntryPoint: boolean;
  incomingCallCount: number;
  isCommonModuleTarget: boolean;
  targetFlowType: GenesysTargetFlowType;
  /** GEN-16: true wenn targetFlowType manuell im Projekt-Override-Store überschrieben wurde. */
  flowTypeOverridden?: boolean;
  /** GEN-16: Automatisch erkannter Ziel-Flow-Typ vor manuellem Override. */
  autoDetectedTargetFlowType?: GenesysTargetFlowType;
  readiness: GenesysReadinessLevel;
  readinessReasons: string[];
  metrics: {
    actionCount: number;
    subscriptCallCount: number;
    commonModuleCallCount: number;
    callTaskCount: number;
    skillsetCount: number;
    hasMultiSkillset: boolean;
    backwardGotoCount: number;
    externalApiCount: number;
    oracleApiCount: number;
    flixcheckApiCount: number;
    callVariableCount: number;
    brokenLinkCount: number;
    prunedDeadPathCount: number;
    realExpressionCount: number;
    normalizedTargetCount: number;
  };
  variables: GenesysVariableDecl[];
  actions: GenesysMappedAction[];
  localReusableTasks: Array<{ name: string; refId: string; originalTarget: string }>;
  /** Level 1 Neutral Control-Flow Migration Graph (IR) powering FlowIR construction and Detail Mermaid. */
  migrationGraph: MigrationFlowGraph;
  /** Kanonisches FlowIR v1.2 (Single Source of Truth für produktives Archy-YAML, Views & UAT/Reporting). */
  flowIR: FlowIR;
  /** Harte IR-Validierung (validateIR) inkl. aller 10 verbindlichen Findings-Codes. */
  irValidation: FlowIRValidationResult;
  /** modus=avaya: Normalisiertes Avaya-Mapping & 4-Teile-Bericht. */
  avayaView: RenderedModeReport;
  /** modus=genesys: Genesys Zielstruktur & 4-Teile-Bericht. */
  genesysView: RenderedModeReport;
  warnings: GenesysScriptWarning[];
  archyYaml: string;
  /** GEN-16: Unverändertes automatisch generiertes Archy-YAML (Basis für Reset bei manuellem Override). */
  generatedArchyYaml?: string;
  /** GEN-16: true wenn archyYaml aus customYamlByScriptKey manuell überschrieben wurde. */
  isManuallyEditedYaml?: boolean;
  /** Optionaler Begleit-Flow (inqueueCall:) wenn Wartemusik / Warteschleifen-Logik erkannt wurde. */
  inQueueArchyYaml?: string;
  inQueueArchyFilename?: string;
  yamlValidation: ArchyYamlValidationResult;
  inQueueYamlValidation?: ArchyYamlValidationResult;
  genesysMermaid: string;
  /** Metadaten-Index für jeden erzeugten Mermaid-Knoten (GC_*) zur Anzeige im Studio- & HTML-Inspector. */
  genesysNodeMetaById?: Record<string, GenesysDiagramNodeMeta>;
}

export interface GenesysWorkspaceTranslation {
  schemaVersion: string;
  generatedAt: string;
  privacyMode: '100%-in-memory-metadata-only';
  /** false = Ehrliche Migration (Standard), true = Optionaler Kompatibilitäts-/Stub-Modus. */
  compatibilityStubMode: boolean;
  /** true = Guarded Resolved-Target-Modus (v1.6.5) global oder per Variablen-Mapping aktiviert. */
  resolvedTargetMode: boolean;
  resolvedTargetConfig?: ResolvedTargetConfig;
  /** GEN-12: Aktive Priority-Mapping-Policy (Standard: raw_with_mandatory_review). */
  priorityMappingPolicy?: PriorityMappingPolicy;
  /** GEN-13: Konfigurierte Standardsprache (Standard = 'de-de'). */
  defaultLanguage?: string;
  /** GEN-13: Konfigurierte Standard-Ländervorwahl (Standard = '+49'). */
  defaultCountryCallingCode?: string;
  /** GEN-13: Optionale Ziel-Division in Genesys Cloud. */
  targetDivision?: string;
  /** GEN-13: Aktiver Audio-/Prompt-Bindungsmodus ('tts_placeholder' | 'user_prompt_ref'). */
  audioBindingMode?: AudioBindingMode;
  /** GEN-13: Optionale explizite Ziel-Klassifikations-Overrides. */
  targetClassificationOverrides?: Record<string, TargetClassificationOverrideKind>;
  /** GEN-16: Normalisierter Projekt-Override-Store (sofern Overrides konfiguriert wurden). */
  projectOverrides?: GenesysProjectOverrides;
  overallReadiness: GenesysReadinessLevel;
  summary: {
    totalScripts: number;
    lowCount: number;
    mediumCount: number;
    highCount: number;
    commonModuleCount: number;
    totalWarnings: number;
    backwardGotoScripts: number;
    multiSkillsetScripts: number;
    oracleCalls: number;
    flixcheckCalls: number;
    brokenLinks: number;
    yamlValidScriptCount: number;
    yamlErrorCount: number;
    totalPrunedDeadPaths: number;
    totalNormalizedTargets: number;
    totalInlinedSections: number;
    totalIrFindings: number;
    /** GEN-16: Anzahl Skripte mit manuell bearbeitetem Archy-YAML. */
    manuallyEditedScriptCount?: number;
    /** GEN-16: Anzahl Skripte mit manuellem Flow-Typ-Override. */
    flowTypeOverrideCount?: number;
  };
  scripts: GenesysScriptTranslation[];
  scriptsByKey: Record<string, GenesysScriptTranslation>;
  masterGenesysMermaid: string;
  masterGenesysNodeMetaById?: Record<string, GenesysDiagramNodeMeta>;
  auditReport: AuditReport;
}

function isScriptWorkspace(input: ScriptWorkspace | ScriptModule[]): input is ScriptWorkspace {
  return !Array.isArray(input) && Array.isArray(input.modules);
}

/**
 * Formats any script/variable/prompt identifier into a strict YAML-safe Archy slug.
 */
export function toArchySlug(raw: string, fallback = 'Unnamed'): string {
  return toCleanGraphSlug(raw, fallback);
}

function escapeYamlString(raw: string): string {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function escapeMermaidLabel(raw: string): string {
  return String(raw || '')
    .replace(/"/g, "'")
    .replace(/[<>]/g, '')
    .replace(/\|/g, '/')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function toSafeMermaidId(prefix: string, raw: string, index?: number): string {
  const slug = toArchySlug(raw, 'Node');
  return index !== undefined ? `${prefix}_${slug}_${index}` : `${prefix}_${slug}`;
}

function spaces(count: number): string {
  return ' '.repeat(count);
}

// ============================================================================
// EBENE 2A: GENESYS CLOUD ARCHITECT (ARCHY YAML) RENDERER (DELEGIERT AN FLOWIR v1.2)
// ============================================================================

function createUniqueNameFactory() {
  const counts = new Map<string, number>();
  return (rawBase: string): string => {
    const base = escapeYamlString(rawBase || 'Action').slice(0, 80) || 'Action';
    const key = base.toLowerCase();
    const prev = counts.get(key) || 0;
    counts.set(key, prev + 1);
    return prev === 0 ? base : `${base} (${prev + 1})`;
  };
}

function getScriptSecretLiterals(script: GenesysScriptTranslation): string[] {
  return script.migrationGraph?.diagnostics?.integrationRisks?.secretValues || [];
}

/**
 * @deprecated GEN-14 Finishing: Produktiver Einzel-Emitter ist ausschließlich
 * `renderArchyYamlFromFlowIR(script.flowIR)`. Diese Funktion ist nur noch ein
 * dünner Rückwärtskompatibilitäts-Wrapper ohne eigenen Graph-YAML-Emitter.
 */
export function generateArchyYaml(script: GenesysScriptTranslation): string {
  return redactTextWithSecretLiterals(
    renderArchyYamlFromFlowIR(script.flowIR),
    getScriptSecretLiterals(script)
  );
}

interface InQueueLoopActionItem {
  kind: 'holdMusic' | 'playAudio' | 'setPriority' | 'createCallback';
  lineNumber: number;
  avayaCommand: string;
  targetSlug?: string;
  ttsText?: string;
  waitSeconds?: number;
  waitLineNumber?: number;
  priorityValue?: number;
  originalPriorityValue?: number;
  priorityMappingMode?: PriorityMappingMode;
  callbackQueue?: string;
}

interface InQueueLoopBlockPlan {
  loopName: string;
  maxLoopCount: number;
  sourceQueueTarget?: string;
  sourceLineNumber?: number;
  followedSections?: string[];
  hasComplexLogicReview: boolean;
  reviewReason?: string;
  loopActions: InQueueLoopActionItem[];
  postLoopExitCallbacks: InQueueLoopActionItem[];
}

interface InQueueCompanionPlan {
  initialPriority?: {
    priorityValue: number;
    originalPriorityValue?: number;
    priorityMappingMode?: PriorityMappingMode;
    lineNumber: number;
    avayaCommand: string;
  };
  loops: InQueueLoopBlockPlan[];
}

function buildInQueueCompanionPlan(
  script: GenesysScriptTranslation
): InQueueCompanionPlan | undefined {
  const holdSteps = script.actions.filter((a) => a.kind === 'playHoldMusic');
  const delaySteps = script.actions.filter((a) => a.kind === 'delay');
  // GEN-12: Only emit top-level initialPriority in *_InQueue.yaml when a pre-queue setPriority
  // was NOT already consumed into Inbound transferToAcd.priority and is not part of a post-queue segment.
  const unconsumedPrioritySteps = script.actions.filter(
    (a) =>
      a.kind === 'setPriority' &&
      a.priorityScope !== 'pre_queue_consumed' &&
      a.priorityScope !== 'post_queue_inqueue'
  );
  // GEN-14 Finishing: Bevorzugt FlowIR v1.2 (`flowIR.meta.inQueueSegments`) als primäre Quelle;
  // fällt nur bei fehlendem FlowIR-Segment auf `migrationGraph.diagnostics.inQueueSegments` zurück.
  const inQueueSegments =
    script.flowIR?.meta?.inQueueSegments && script.flowIR.meta.inQueueSegments.length > 0
      ? script.flowIR.meta.inQueueSegments
      : script.migrationGraph?.diagnostics?.inQueueSegments || [];
  const extractedSteps = inQueueSegments.flatMap((s) => s.steps);
  const hasInQueueWarning = script.warnings.some((w) => w.code === 'IN_QUEUE_FLOW_REQUIRED');

  if (
    holdSteps.length === 0 &&
    delaySteps.length === 0 &&
    extractedSteps.length === 0 &&
    !hasInQueueWarning
  ) {
    return undefined;
  }

  const convertStepsToLoopActions = (
    steps: Array<{
      kind: string;
      avayaCommand: string;
      lineNumber: number;
      target?: string;
      targetSlug?: string;
      ttsText?: string;
      delaySeconds?: number;
      priorityValue?: number;
      originalPriorityValue?: number;
      priorityMappingMode?: PriorityMappingMode;
      maxLoopCount?: number;
    }>,
    defaultMusicSlug: string
  ): InQueueLoopActionItem[] => {
    const out: InQueueLoopActionItem[] = [];
    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i];
      switch (st.kind) {
        case 'playHoldMusic': {
          const musicSlug =
            st.targetSlug || toArchySlug(st.target || defaultMusicSlug, 'Hold_Music');
          const next = steps[i + 1];
          let waitSeconds: number | undefined;
          let waitLineNumber: number | undefined;
          if (next && next.kind === 'delay') {
            waitSeconds = Math.max(1, Math.round(next.delaySeconds || 10));
            waitLineNumber = next.lineNumber;
            i += 1;
          }
          out.push({
            kind: 'holdMusic',
            lineNumber: st.lineNumber,
            avayaCommand: st.avayaCommand || 'GIVE MUSIC',
            targetSlug: musicSlug,
            ttsText: `Wartemusik ${escapeYamlString(musicSlug)} — Bitte haben Sie einen Moment Geduld.`,
            ...(waitSeconds !== undefined ? { waitSeconds, waitLineNumber } : {}),
          });
          break;
        }
        case 'delay': {
          const secs = Math.max(1, Math.round(st.delaySeconds || 10));
          out.push({
            kind: 'holdMusic',
            lineNumber: st.lineNumber,
            avayaCommand: st.avayaCommand || `WAIT ${secs}`,
            targetSlug: `Wait_${secs}s`,
            ttsText: 'Alle Mitarbeiter befinden sich derzeit im Gespraech. Bitte warten Sie.',
            waitSeconds: secs,
            waitLineNumber: st.lineNumber,
          });
          break;
        }
        case 'playAudio': {
          const promptSlug = st.targetSlug || toArchySlug(st.target || 'Prompt', 'Prompt');
          out.push({
            kind: 'playAudio',
            lineNumber: st.lineNumber,
            avayaCommand: st.avayaCommand || 'GIVE RAN',
            targetSlug: promptSlug,
            ttsText: st.ttsText || `Ansage Prompt.${promptSlug}`,
          });
          break;
        }
        case 'setPriority': {
          const prio = Number.isFinite(st.priorityValue) ? Math.round(st.priorityValue!) : 50;
          out.push({
            kind: 'setPriority',
            lineNumber: st.lineNumber,
            avayaCommand: st.avayaCommand || 'ASSIGN TO PRIORITY',
            priorityValue: prio,
            ...(st.originalPriorityValue !== undefined
              ? { originalPriorityValue: st.originalPriorityValue }
              : {}),
            ...(st.priorityMappingMode ? { priorityMappingMode: st.priorityMappingMode } : {}),
          });
          break;
        }
        case 'createCallback': {
          const cbQueue =
            st.targetSlug || toArchySlug(st.target || 'Callback_Queue', 'Callback_Queue');
          out.push({
            kind: 'createCallback',
            lineNumber: st.lineNumber,
            avayaCommand: st.avayaCommand || 'OFFER CALLBACK',
            callbackQueue: cbQueue,
          });
          break;
        }
        case 'loop': {
          const loopSlug =
            st.targetSlug || toArchySlug(st.target || 'InQueue_Wait_Loop', 'InQueue_Wait_Loop');
          if (out.length === 0) {
            out.push({
              kind: 'holdMusic',
              lineNumber: st.lineNumber,
              avayaCommand: st.avayaCommand || 'GOTO_LOOP',
              targetSlug: loopSlug,
              ttsText:
                'Bitte bleiben Sie in der Leitung. Der naechste freie Mitarbeiter ist gleich fuer Sie da.',
            });
          }
          break;
        }
      }
    }
    return out;
  };

  const loops: InQueueLoopBlockPlan[] = [];

  // Pre-queue hold / delay steps (extracted from Inbound main path into In-Queue loop)
  if (holdSteps.length > 0 || delaySteps.length > 0) {
    const preLoopActions: InQueueLoopActionItem[] = [];
    if (holdSteps.length > 0) {
      holdSteps.forEach((hs, idx) => {
        const musicSlug = hs.targetSlug || toArchySlug(hs.target || 'Hold_Music', 'Hold_Music');
        const pairedDelay =
          delaySteps[idx] || (holdSteps.length === 1 ? delaySteps[0] : undefined);
        const waitSecs = pairedDelay
          ? Math.max(1, Math.round(pairedDelay.delaySeconds || 10))
          : undefined;
        preLoopActions.push({
          kind: 'holdMusic',
          lineNumber: hs.lineNumber,
          avayaCommand: hs.avayaCommand || 'GIVE MUSIC',
          targetSlug: musicSlug,
          ttsText: `Wartemusik ${escapeYamlString(musicSlug)} — Bitte haben Sie einen Moment Geduld.`,
          ...(waitSecs !== undefined
            ? { waitSeconds: waitSecs, waitLineNumber: pairedDelay?.lineNumber }
            : {}),
        });
      });
      if (delaySteps.length > holdSteps.length) {
        for (let dIdx = holdSteps.length; dIdx < delaySteps.length; dIdx += 1) {
          const ds = delaySteps[dIdx];
          const secs = Math.max(1, Math.round(ds.delaySeconds || 10));
          preLoopActions.push({
            kind: 'holdMusic',
            lineNumber: ds.lineNumber,
            avayaCommand: ds.avayaCommand || `WAIT ${secs}`,
            targetSlug: `Wait_${secs}s`,
            ttsText: 'Alle Mitarbeiter befinden sich derzeit im Gespraech. Bitte warten Sie.',
            waitSeconds: secs,
            waitLineNumber: ds.lineNumber,
          });
        }
      }
    } else {
      for (const ds of delaySteps) {
        const secs = Math.max(1, Math.round(ds.delaySeconds || 10));
        preLoopActions.push({
          kind: 'holdMusic',
          lineNumber: ds.lineNumber,
          avayaCommand: ds.avayaCommand || `WAIT ${secs}`,
          targetSlug: `Wait_${secs}s`,
          ttsText: 'Alle Mitarbeiter befinden sich derzeit im Gespraech. Bitte warten Sie.',
          waitSeconds: secs,
          waitLineNumber: ds.lineNumber,
        });
      }
    }
    loops.push({
      loopName: 'InQueue_Wait_Loop',
      maxLoopCount: 5,
      hasComplexLogicReview: false,
      loopActions: preLoopActions,
      postLoopExitCallbacks: [],
    });
  }

  // Post-queue segments extracted before pruneDeadPaths (GEN-09)
  for (const seg of inQueueSegments) {
    if (seg.steps.length === 0 && !seg.hasComplexLogicReview) continue;

    const lastStep = seg.steps[seg.steps.length - 1];
    const trailingLoopMarker = lastStep?.kind === 'loop' ? lastStep : undefined;
    const rawSteps = trailingLoopMarker ? seg.steps.slice(0, -1) : seg.steps;
    const maxLoopCount = Math.max(1, trailingLoopMarker?.maxLoopCount ?? 5);
    const loopName =
      trailingLoopMarker?.targetSlug ||
      trailingLoopMarker?.target ||
      seg.sourceQueueTarget ||
      'InQueue_Wait_Loop';

    let splitIdx = rawSteps.length;
    if (!trailingLoopMarker) {
      while (splitIdx > 0 && rawSteps[splitIdx - 1].kind === 'createCallback') {
        splitIdx -= 1;
      }
    }
    const loopInputSteps = rawSteps.slice(0, splitIdx);
    const exitInputSteps = rawSteps.slice(splitIdx);

    const firstMusicStep = seg.steps.find((st) => st.kind === 'playHoldMusic');
    const defaultMusicSlug =
      firstMusicStep?.targetSlug ||
      toArchySlug(firstMusicStep?.target || 'Hold_Music', 'Hold_Music');

    const loopActions = convertStepsToLoopActions(loopInputSteps, defaultMusicSlug);
    const postLoopExitCallbacks = convertStepsToLoopActions(exitInputSteps, defaultMusicSlug);

    if (
      loopActions.length === 0 &&
      postLoopExitCallbacks.length === 0 &&
      seg.hasComplexLogicReview &&
      loops.length === 0
    ) {
      const maxWait = Math.max(5, ...delaySteps.map((d) => Math.round(d.delaySeconds || 10)));
      loopActions.push({
        kind: 'holdMusic',
        lineNumber: seg.sourceLineNumber,
        avayaCommand: `WAIT ${maxWait}`,
        targetSlug: `Wait_${maxWait}s`,
        ttsText: 'Alle Mitarbeiter befinden sich derzeit im Gespraech. Bitte warten Sie.',
        waitSeconds: maxWait,
      });
    }

    loops.push({
      loopName,
      maxLoopCount,
      sourceQueueTarget: seg.sourceQueueTarget,
      sourceLineNumber: seg.sourceLineNumber,
      followedSections: seg.followedSections,
      hasComplexLogicReview: seg.hasComplexLogicReview,
      reviewReason: seg.reviewReason,
      loopActions,
      postLoopExitCallbacks,
    });
  }

  const hasAnyEmittedAction = loops.some(
    (l) => l.loopActions.length > 0 || l.postLoopExitCallbacks.length > 0
  );
  if (!hasAnyEmittedAction) {
    const maxWait = Math.max(5, ...delaySteps.map((d) => Math.round(d.delaySeconds || 10)));
    const fallbackAction: InQueueLoopActionItem = {
      kind: 'holdMusic',
      lineNumber: 0,
      avayaCommand: `WAIT ${maxWait}`,
      targetSlug: `Wait_${maxWait}s`,
      ttsText: 'Alle Mitarbeiter befinden sich derzeit im Gespraech. Bitte warten Sie.',
      waitSeconds: maxWait,
    };
    if (loops.length > 0) {
      loops[0].loopActions.push(fallbackAction);
    } else {
      loops.push({
        loopName: 'InQueue_Wait_Loop',
        maxLoopCount: 5,
        hasComplexLogicReview: false,
        loopActions: [fallbackAction],
        postLoopExitCallbacks: [],
      });
    }
  }

  const initialPriority =
    unconsumedPrioritySteps.length > 0
      ? {
          priorityValue: Number.isFinite(unconsumedPrioritySteps[0].priorityValue)
            ? Math.round(unconsumedPrioritySteps[0].priorityValue!)
            : 50,
          ...(unconsumedPrioritySteps[0].originalPriorityValue !== undefined
            ? { originalPriorityValue: unconsumedPrioritySteps[0].originalPriorityValue }
            : {}),
          ...(unconsumedPrioritySteps[0].priorityMappingMode
            ? { priorityMappingMode: unconsumedPrioritySteps[0].priorityMappingMode }
            : {}),
          lineNumber: unconsumedPrioritySteps[0].lineNumber,
          avayaCommand: unconsumedPrioritySteps[0].avayaCommand || 'ASSIGN TO PRIORITY',
        }
      : undefined;

  return {
    ...(initialPriority ? { initialPriority } : {}),
    loops,
  };
}

/**
 * Generates an optional companion Genesys Cloud In-Queue Call Flow (`inqueueCall:`) YAML
 * whenever an Avaya script contains hold music (`GIVE MUSIC`) or active queue wait (`WAIT`) steps,
 * structuring the wait logic into an explicit Archy `loop:` template (GEN-10).
 *
 * Technische Restgrenze (GEN-14 Finishing): Liest Flow-Metadaten (`defaultLanguage`, `targetDivision`,
 * `audioBindingMode`) und In-Queue-Segmente (`buildInQueueCompanionPlan`) primär aus `FlowIR v1.2`
 * (mit Fallback auf `migrationGraph`), nutzt aber bewusst einen separaten Companion-YAML-Serializer
 * außerhalb von `renderArchyYamlFromFlowIR`, um den `inqueueCall:`-Sonderpfad stabil und isoliert zu halten.
 */
export function generateInQueueCompanionArchyYaml(
  script: GenesysScriptTranslation
): string | undefined {
  const plan = buildInQueueCompanionPlan(script);
  if (!plan) return undefined;

  const uniqueName = createUniqueNameFactory();
  const baseName = toArchySlug(script.cleanName, 'Avaya_Flow');
  const inQueueName = `${baseName}_InQueue`;
  const defaultLang = normalizeAvayaLanguageCode(
    script.flowIR?.meta?.defaultLanguage ||
      script.flowIR?.meta?.language ||
      script.migrationGraph?.diagnostics?.defaultLanguage ||
      DEFAULT_ARCHY_LANGUAGE,
    DEFAULT_ARCHY_LANGUAGE
  ).languageCode;
  const targetDivision = (
    script.flowIR?.meta?.targetDivision ||
    script.migrationGraph?.diagnostics?.targetDivision ||
    ''
  ).trim();
  const audioBindingMode: AudioBindingMode =
    (script.flowIR?.meta?.audioBindingMode ||
      script.migrationGraph?.diagnostics?.audioBindingMode) === 'user_prompt_ref'
      ? 'user_prompt_ref'
      : DEFAULT_AUDIO_BINDING_MODE;
  const lines: string[] = [];

  lines.push('inqueueCall:');
  lines.push(`  name: ${inQueueName}`);
  if (targetDivision) {
    lines.push(`  division: "${escapeYamlString(targetDivision)}"`);
  }
  lines.push(
    `  description: "Begleitender In-Queue Call Flow fuer Wartemusik/Wartelogik aus ${escapeYamlString(script.fileName)}"`
  );
  lines.push(`  defaultLanguage: ${defaultLang}`);
  lines.push('  startUpRef: "/inqueueCall/tasks/task[InQueue_Hold_Task]"');
  lines.push('  tasks:');
  lines.push('    - task:');
  lines.push('        name: InQueue_Hold_Task');
  lines.push('        refId: InQueue_Hold_Task');
  lines.push('        actions:');
  lines.push(
    '          # GENESYS ADMIN: Diesen In-Queue Call Flow in der jeweiligen ACD-Queue unter Voice -> In-Queue Flow zuweisen.'
  );

  const emitInQueueAction = (
    act: InQueueLoopActionItem,
    listIndent: number,
    options?: { includeCallbackExitDisconnect?: boolean }
  ) => {
    const li = spaces(listIndent);
    const p = spaces(listIndent + 4);
    switch (act.kind) {
      case 'holdMusic': {
        const musicSlug = act.targetSlug || 'Hold_Music';
        if (act.lineNumber > 0) {
          lines.push(
            `${li}# Quelle: Avaya ${escapeYamlString(act.avayaCommand)} (Zeile ${act.lineNumber})`
          );
        }
        if (act.waitSeconds !== undefined) {
          const waitLineHint = act.waitLineNumber ? ` (Zeile ${act.waitLineNumber})` : '';
          lines.push(
            `${li}# WAIT-Takt: Avaya WAIT ${act.waitSeconds}s${waitLineHint} -> als Hold-Music-Dauer in der Warteschleife abgebildet (kein natives delay in Architect).`
          );
        }
        lines.push(`${li}- holdMusic:`);
        lines.push(`${p}name: "${uniqueName(`Hold Music ${musicSlug}`)}"`);
        lines.push(`${p}audio:`);
        if (audioBindingMode === 'user_prompt_ref') {
          lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escapeYamlString(musicSlug)}, true)"`);
        } else {
          lines.push(
            `${p}  tts: "${escapeYamlString(act.ttsText || `Wartemusik ${musicSlug} — Bitte haben Sie einen Moment Geduld.`)}"`
          );
        }
        if (act.waitSeconds !== undefined) {
          lines.push(`${p}duration:`);
          lines.push(`${p}  lit:`);
          lines.push(`${p}    seconds: ${act.waitSeconds}`);
        }
        break;
      }
      case 'playAudio': {
        const promptSlug = act.targetSlug || 'Prompt';
        lines.push(
          `${li}# Quelle: Avaya ${escapeYamlString(act.avayaCommand)} (Zeile ${act.lineNumber})`
        );
        lines.push(`${li}- playAudio:`);
        lines.push(`${p}name: "${uniqueName(`Play In-Queue Prompt.${promptSlug}`)}"`);
        lines.push(`${p}audio:`);
        if (audioBindingMode === 'user_prompt_ref') {
          lines.push(`${p}  exp: "AudioPlaybackOptions(Prompt.${escapeYamlString(promptSlug)}, true)"`);
        } else {
          lines.push(`${p}  tts: "${escapeYamlString(act.ttsText || `Ansage Prompt.${promptSlug}`)}"`);
        }
        break;
      }
      case 'setPriority': {
        const prio = act.priorityValue ?? 50;
        const prioNote =
          act.originalPriorityValue !== undefined && act.originalPriorityValue !== prio
            ? ` [inverted_linear: Avaya ${act.originalPriorityValue} -> Genesys ${prio}]`
            : act.priorityMappingMode === 'raw_with_mandatory_review'
            ? ` [PRIORITY_SCALE_REVIEW: Avaya ${act.originalPriorityValue ?? prio} (1 = hoechste) -> Genesys ${prio} (hoeher = hoeher)]`
            : '';
        lines.push(
          `${li}# Quelle: Avaya ${escapeYamlString(act.avayaCommand)} (Zeile ${act.lineNumber})${prioNote}`
        );
        lines.push(`${li}- setPriority:`);
        lines.push(`${p}name: "${uniqueName(`Set In-Queue Priority ${prio}`)}"`);
        lines.push(`${p}priority:`);
        lines.push(`${p}  lit: ${prio}`);
        break;
      }
      case 'createCallback': {
        const cbQueue = act.callbackQueue || 'Callback_Queue';
        lines.push(
          `${li}# Quelle: Avaya ${escapeYamlString(act.avayaCommand)} (Zeile ${act.lineNumber})`
        );
        lines.push(`${li}- createCallback:`);
        lines.push(`${p}name: "${uniqueName(`Offer In-Queue Callback ${cbQueue}`)}"`);
        lines.push(`${p}queue:`);
        lines.push(`${p}  lit:`);
        lines.push(`${p}    name: "${escapeYamlString(cbQueue)}"`);
        lines.push(`${p}callbackNumber:`);
        lines.push(`${p}  exp: "Call.Ani"`);
        lines.push(`${p}outputs:`);
        lines.push(`${p}  success:`);
        if (options?.includeCallbackExitDisconnect !== false) {
          lines.push(`${p}    actions:`);
          lines.push(`${p}      - disconnect:`);
          lines.push(`${p}          name: "${uniqueName('Disconnect (Callback Created)')}"`);
        } else {
          lines.push(`${p}    actions: []`);
        }
        lines.push(`${p}  failure:`);
        lines.push(`${p}    actions: []`);
        break;
      }
    }
  };

  if (plan.initialPriority) {
    const initPrio = plan.initialPriority.priorityValue;
    const initNote =
      plan.initialPriority.originalPriorityValue !== undefined &&
      plan.initialPriority.originalPriorityValue !== initPrio
        ? ` [inverted_linear: Avaya ${plan.initialPriority.originalPriorityValue} -> Genesys ${initPrio}]`
        : '';
    lines.push(
      `          # Start-Prioritaet vor Warteschleife (Avaya ${escapeYamlString(plan.initialPriority.avayaCommand)}, Zeile ${plan.initialPriority.lineNumber})${initNote}`
    );
    lines.push('          - setPriority:');
    lines.push(`              name: "${uniqueName(`Set In-Queue Priority ${initPrio}`)}"`);
    lines.push('              priority:');
    lines.push(`                lit: ${initPrio}`);
  }

  for (const blk of plan.loops) {
    if (blk.sourceQueueTarget) {
      const followedInfo =
        blk.followedSections && blk.followedSections.length > 0
          ? ` (inkl. Section ${blk.followedSections.join(', ')})`
          : '';
      lines.push(
        `          # Post-Queue-Segment aus QUEUE TO SKILLSET ${escapeYamlString(blk.sourceQueueTarget)} (Zeile ${blk.sourceLineNumber ?? 1})${escapeYamlString(followedInfo)}`
      );
    }
    if (blk.hasComplexLogicReview && blk.reviewReason) {
      lines.push(
        `          # OFFENE MIGRATIONSFRAGE (IN_QUEUE_COMPLEX_LOGIC_REVIEW): ${escapeYamlString(blk.reviewReason)}`
      );
    }

    if (blk.loopActions.length > 0) {
      const loopSlug = toArchySlug(blk.loopName, 'InQueue_Wait_Loop');
      lines.push('          - loop:');
      lines.push(`              name: "${uniqueName(`In-Queue Loop ${loopSlug}`)}"`);
      lines.push(`              maxLoopCount: ${blk.maxLoopCount}`);
      lines.push('              actions:');
      for (const act of blk.loopActions) {
        emitInQueueAction(act, 16, { includeCallbackExitDisconnect: true });
      }
    }

    for (const cbExit of blk.postLoopExitCallbacks) {
      lines.push(
        '          # Post-Loop Exit (aus Avaya Post-Queue-Struktur): Callback-Angebot nach Warteschleife'
      );
      emitInQueueAction(cbExit, 10, { includeCallbackExitDisconnect: true });
    }
  }

  return redactTextWithSecretLiterals(lines.join('\n'), getScriptSecretLiterals(script));
}

// ============================================================================
// 4-STUFEN ARCHY YAML VALIDATOR (gestützt auf genesysArchyRules.ts)
//   Stufe 1: Lexikalische Syntax, Einrückung & Quotes
//   Stufe 2: Flow-Root & Flow-Typ-spezifische Top-Level-Keys
//   Stufe 3: Variablen, Scopes & commonModule isInput/isOutput Flags
//   Stufe 4: Tasks, Action-Schema, Flow-Typ-Regelmatrix & Cross-References
// ============================================================================

interface ParsedYamlLine {
  lineNumber: number;
  indent: number;
  isListItem: boolean;
  key: string | null;
  rawValue: string;
  unquotedValue: string;
  rawLine: string;
}

function hasUnclosedQuote(str: string): boolean {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < str.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(str[i - 1]))) {
      break;
    }
  }
  return quote !== null;
}

function stripInlineYamlComment(val: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < val.length; i += 1) {
    const ch = val[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < val.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(val[i - 1]))) {
      return val.slice(0, i).trim();
    }
  }
  return val.trim();
}

function unquoteYamlScalar(raw: string): string {
  const cleaned = stripInlineYamlComment(raw);
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    return cleaned.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return cleaned;
}

function collectIndentedBlock(lines: ParsedYamlLine[], parentIndex: number): ParsedYamlLine[] {
  const parent = lines[parentIndex];
  const block: ParsedYamlLine[] = [];
  for (let i = parentIndex + 1; i < lines.length; i += 1) {
    if (lines[i].indent <= parent.indent) break;
    block.push(lines[i]);
  }
  return block;
}

/**
 * Stufe 1: Lexikalische Syntax-, Einrückungs- und Quote-Prüfung.
 */
function runStage1LexicalYamlCheck(
  rawLines: string[],
  errors: ArchyYamlValidationIssue[]
): ParsedYamlLine[] {
  const parsed: ParsedYamlLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const lineNumber = i + 1;
    const rawLine = rawLines[i];
    if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;

    const leadingWsMatch = rawLine.match(/^([ \t]*)/);
    const leadingWs = leadingWsMatch ? leadingWsMatch[1] : '';
    if (leadingWs.includes('\t')) {
      errors.push({
        lineNumber,
        code: VALIDATOR_ISSUE_CODES.TAB_INDENTATION,
        severity: 'error',
        message: `Zeile ${lineNumber}: Tabulator-Einrückung ist in Archy YAML nicht erlaubt.`,
        suggestion: 'Ersetze Tabs durch exakt 2 Leerzeichen pro Ebene.',
      });
    }

    const indent = leadingWs.replace(/\t/g, '  ').length;
    if (indent % 2 !== 0) {
      errors.push({
        lineNumber,
        code: VALIDATOR_ISSUE_CODES.ODD_INDENTATION,
        severity: 'error',
        message: `Zeile ${lineNumber}: Ungerade Einrückung (${indent} Leerzeichen). Archy YAML erfordert 2-Space-Stufen.`,
        suggestion: 'Richte die Einrückung an einer geraden Anzahl Leerzeichen (2, 4, 6, …) aus.',
      });
    }

    const trimmed = rawLine.trim();
    if (hasUnclosedQuote(trimmed)) {
      errors.push({
        lineNumber,
        code: VALIDATOR_ISSUE_CODES.UNCLOSED_QUOTE,
        severity: 'error',
        message: `Zeile ${lineNumber}: Nicht geschlossenes Anführungszeichen erkannt.`,
        suggestion: 'Schließe den String mit passendem " oder \' ab.',
      });
    }

    const isListItem = trimmed.startsWith('- ') || trimmed === '-';
    const body = isListItem ? trimmed.slice(1).trim() : trimmed;
    const kvMatch = body.match(/^([A-Za-z_][A-Za-z0-9_.-]*)\s*:(?:\s*(.*))?$/);

    if (!kvMatch) {
      if (!isListItem) {
        errors.push({
          lineNumber,
          code: VALIDATOR_ISSUE_CODES.INVALID_YAML_SYNTAX,
          severity: 'error',
          message: `Zeile ${lineNumber}: Ungültige YAML-Syntax ("${trimmed.slice(0, 48)}").`,
          suggestion: 'Verwende gültige "key: value"-Paare oder "- item"-Listen.',
        });
      }
      parsed.push({
        lineNumber,
        indent,
        isListItem,
        key: null,
        rawValue: body,
        unquotedValue: unquoteYamlScalar(body),
        rawLine,
      });
      continue;
    }

    const key = kvMatch[1];
    const rawValue = (kvMatch[2] || '').trim();
    parsed.push({
      lineNumber,
      indent,
      isListItem,
      key,
      rawValue,
      unquotedValue: unquoteYamlScalar(rawValue),
      rawLine,
    });
  }
  return parsed;
}

interface Stage2RootResult {
  rootFlowType: GenesysTargetFlowType;
  topLevelEntries: ParsedYamlLine[];
  startUpRefEntry?: ParsedYamlLine;
  expectedStartupRefId: string | null;
  taskRefRegex: RegExp;
}

/**
 * Stufe 2: Flow-Root (`inboundCall` | `commonModule` | `inqueueCall`) & Top-Level-Keys gemäß Registry
 * inkl. Kalibrierungs-Prüfung für `supportedLanguages` und `division` (GEN-15).
 */
function runStage2FlowRootAndTopLevelCheck(
  parsed: ParsedYamlLine[],
  errors: ArchyYamlValidationIssue[],
  calibratedHotspots: Set<ArchyCalibrationHotspotId>,
  orgDependencies: Set<string>
): Stage2RootResult | null {
  const rootEntries = parsed.filter((p) => p.indent === 0);
  const flowRoot = rootEntries.find(
    (p) => p.key && ARCHY_SUPPORTED_ROOTS.has(p.key as GenesysTargetFlowType)
  );

  for (const r of rootEntries) {
    if (r.key && !ARCHY_SUPPORTED_ROOTS.has(r.key as GenesysTargetFlowType)) {
      errors.push({
        lineNumber: r.lineNumber,
        code: VALIDATOR_ISSUE_CODES.UNKNOWN_ROOT_KEY,
        severity: 'error',
        field: r.key,
        message: `Zeile ${r.lineNumber}: Unbekannter Root-Key "${r.key}". Erlaubt sind "inboundCall:", "commonModule:" oder "inqueueCall:".`,
        suggestion: 'Nutze einen offiziellen Genesys-Archy-Flow-Root wie "inboundCall:", "commonModule:" oder "inqueueCall:".',
      });
    }
  }

  if (!flowRoot || !flowRoot.key) {
    errors.push({
      lineNumber: parsed[0]?.lineNumber || 1,
      code: VALIDATOR_ISSUE_CODES.MISSING_ROOT_INBOUND_CALL,
      severity: 'error',
      field: 'inboundCall',
      message: 'Pflicht-Root-Knoten ("inboundCall:", "commonModule:" oder "inqueueCall:") fehlt.',
      suggestion: 'Beginne das Archy YAML mit "inboundCall:", "commonModule:" oder "inqueueCall:" auf Einrückungsebene 0.',
    });
    return null;
  }

  const rootFlowType = flowRoot.key as GenesysTargetFlowType;
  calibratedHotspots.add(`flowRoot:${rootFlowType}` as ArchyCalibrationHotspotId);
  if (rootFlowType === 'inqueueCall') {
    orgDependencies.add('flowBinding:inqueueCall');
  }
  const flowRule = getFlowTypeRuleSpec(rootFlowType);
  const rootIdx = parsed.indexOf(flowRoot);
  const rootBlock = collectIndentedBlock(parsed, rootIdx);
  const topLevelEntries = rootBlock.filter((p) => p.indent === 2 && !p.isListItem);
  const seenTopKeys = new Map<string, number>();

  for (const entry of topLevelEntries) {
    if (!entry.key) continue;
    if (seenTopKeys.has(entry.key)) {
      errors.push({
        lineNumber: entry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.DUPLICATE_KEY,
        severity: 'error',
        field: entry.key,
        message: `Zeile ${entry.lineNumber}: Doppelter Key "${entry.key}" unter ${rootFlowType} (bereits in Zeile ${seenTopKeys.get(entry.key)}).`,
        suggestion: 'Entferne das doppelte Feld.',
      });
    } else {
      seenTopKeys.set(entry.key, entry.lineNumber);
    }

    if (!flowRule.allowedTopLevelKeys.has(entry.key)) {
      errors.push({
        lineNumber: entry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.UNKNOWN_TOP_LEVEL_KEY,
        severity: 'error',
        field: entry.key,
        message: `Zeile ${entry.lineNumber}: Nicht erlaubter Archy-Key "${entry.key}" unter ${rootFlowType}.`,
        suggestion: `Erlaubte Keys: ${Array.from(flowRule.allowedTopLevelKeys).join(', ')}.`,
      });
    }
  }

  for (const req of flowRule.requiredTopLevelKeys) {
    if (!seenTopKeys.has(req)) {
      errors.push({
        lineNumber: flowRoot.lineNumber,
        code: VALIDATOR_ISSUE_CODES.MISSING_REQUIRED_FIELD,
        severity: 'error',
        field: req,
        message: `Pflichtfeld "${rootFlowType}.${req}" fehlt im Archy YAML.`,
        suggestion: `Ergänze "${req}:" direkt unter "${rootFlowType}:".`,
      });
    }
  }

  const nameEntry = topLevelEntries.find((e) => e.key === 'name');
  if (nameEntry) {
    if (!nameEntry.unquotedValue || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(nameEntry.unquotedValue)) {
      errors.push({
        lineNumber: nameEntry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.INVALID_FLOW_NAME,
        severity: 'error',
        field: `${rootFlowType}.name`,
        message: `Zeile ${nameEntry.lineNumber}: Ungültiger Flow-Name "${nameEntry.unquotedValue}" (keine Leerzeichen/Umlaute erlaubt).`,
        suggestion: 'Verwende einen YAML-sicheren Slug wie "Main_Inbound_Flow".',
      });
    }
  }

  const divisionEntry = topLevelEntries.find((e) => e.key === 'division');
  if (divisionEntry) {
    calibratedHotspots.add('topLevel:division');
    if (!divisionEntry.unquotedValue || !divisionEntry.unquotedValue.trim()) {
      errors.push({
        lineNumber: divisionEntry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
        severity: 'error',
        field: `${rootFlowType}.division`,
        message: `Zeile ${divisionEntry.lineNumber}: "division:" darf nicht leer sein.`,
        suggestion: 'Gib einen gültigen Genesys-Cloud-Divisionsnamen an (z. B. "Home" oder "Service_DE").',
      });
    } else {
      orgDependencies.add(`division:${divisionEntry.unquotedValue.trim()}`);
    }
  }

  const langEntry = topLevelEntries.find((e) => e.key === 'defaultLanguage');
  const hasValidDefaultLang =
    Boolean(langEntry) && /^[a-z]{2}-[a-z]{2}$/i.test(langEntry!.unquotedValue);
  if (langEntry && !hasValidDefaultLang) {
    errors.push({
      lineNumber: langEntry.lineNumber,
      code: VALIDATOR_ISSUE_CODES.INVALID_LANGUAGE_CODE,
      severity: 'error',
      field: `${rootFlowType}.defaultLanguage`,
      message: `Zeile ${langEntry.lineNumber}: Ungültiger Sprachcode "${langEntry.unquotedValue}".`,
      suggestion: 'Nutze einen gültigen BCP-47-Code wie "de-de" oder "en-us".',
    });
  }

  const supportedLangsEntry = topLevelEntries.find((e) => e.key === 'supportedLanguages');
  if (supportedLangsEntry) {
    calibratedHotspots.add('topLevel:supportedLanguages');
    const suppBlock = collectIndentedBlock(parsed, parsed.indexOf(supportedLangsEntry));
    const langTagEntries = suppBlock.filter((c) => c.indent === 4 && !c.isListItem);
    if (langTagEntries.length === 0) {
      errors.push({
        lineNumber: supportedLangsEntry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.MISSING_REQUIRED_FIELD,
        severity: 'error',
        field: `${rootFlowType}.supportedLanguages`,
        message: `Zeile ${supportedLangsEntry.lineNumber}: "supportedLanguages:" enthält keine Sprach-Einträge.`,
        suggestion: 'Füge mindestens die defaultLanguage mit "defaultLanguageSkill: { noValue: true }" ein.',
      });
    } else {
      const declaredSupportedLangs = new Set<string>();
      for (const lt of langTagEntries) {
        const langTag = lt.key || '';
        if (!/^[a-z]{2}-[a-z]{2}$/i.test(langTag)) {
          errors.push({
            lineNumber: lt.lineNumber,
            code: VALIDATOR_ISSUE_CODES.INVALID_LANGUAGE_CODE,
            severity: 'error',
            field: `${rootFlowType}.supportedLanguages.${langTag || lt.rawValue}`,
            message: `Zeile ${lt.lineNumber}: Ungültiger Sprachschlüssel "${langTag || lt.rawValue}" unter "supportedLanguages:".`,
            suggestion: 'Verwende gültige Archy-Sprachcodes im Format "xx-yy" (z. B. "de-de", "en-us").',
          });
        } else {
          declaredSupportedLangs.add(langTag.toLowerCase());
          orgDependencies.add(`supportedLanguage:${langTag.toLowerCase()}`);
        }

        const ltChildren = collectIndentedBlock(parsed, parsed.indexOf(lt));
        const dlsEntry = ltChildren.find(
          (c) => c.indent === 6 && !c.isListItem && c.key === 'defaultLanguageSkill'
        );
        if (!dlsEntry) {
          errors.push({
            lineNumber: lt.lineNumber,
            code: VALIDATOR_ISSUE_CODES.MISSING_REQUIRED_FIELD,
            severity: 'error',
            field: `${rootFlowType}.supportedLanguages.${langTag}.defaultLanguageSkill`,
            message: `Zeile ${lt.lineNumber}: Sprache "${langTag}" unter "supportedLanguages:" benötigt "defaultLanguageSkill:".`,
            suggestion: 'Ergänze "defaultLanguageSkill:" mit "noValue: true".',
          });
        } else {
          const dlsChildren = collectIndentedBlock(parsed, parsed.indexOf(dlsEntry));
          const hasNoValOrLit =
            dlsChildren.some((c) => c.key === 'noValue' || c.key === 'lit') ||
            /^(?:noValue|lit)\s*:/.test(dlsEntry.rawValue);
          if (!hasNoValOrLit) {
            errors.push({
              lineNumber: dlsEntry.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INVALID_VALUE_WRAPPER,
              severity: 'error',
              field: `${rootFlowType}.supportedLanguages.${langTag}.defaultLanguageSkill`,
              message: `Zeile ${dlsEntry.lineNumber}: "defaultLanguageSkill:" benötigt "noValue: true" oder "lit:".`,
              suggestion: 'Schreibe "noValue: true" unterhalb von "defaultLanguageSkill:".',
            });
          }
        }
      }

      if (
        hasValidDefaultLang &&
        declaredSupportedLangs.size > 0 &&
        !declaredSupportedLangs.has(langEntry!.unquotedValue.toLowerCase())
      ) {
        errors.push({
          lineNumber: supportedLangsEntry.lineNumber,
          code: VALIDATOR_ISSUE_CODES.INVALID_LANGUAGE_CODE,
          severity: 'error',
          field: `${rootFlowType}.supportedLanguages`,
          message: `Zeile ${supportedLangsEntry.lineNumber}: defaultLanguage "${langEntry!.unquotedValue}" fehlt im Block "supportedLanguages:".`,
          suggestion: `Ergänze "${langEntry!.unquotedValue}:" unter "supportedLanguages:".`,
        });
      }
    }
  }

  const startUpRefEntry = topLevelEntries.find((e) => e.key === 'startUpRef');
  let expectedStartupRefId: string | null = null;
  const taskRefRegex = new RegExp(`^\\/${rootFlowType}\\/tasks\\/task\\[([A-Za-z_][A-Za-z0-9_.-]*)\\]$`);
  if (startUpRefEntry) {
    const refMatch = startUpRefEntry.unquotedValue.match(taskRefRegex);
    if (!refMatch) {
      errors.push({
        lineNumber: startUpRefEntry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.INVALID_REF_SYNTAX,
        severity: 'error',
        field: `${rootFlowType}.startUpRef`,
        message: `Zeile ${startUpRefEntry.lineNumber}: Ungültige startUpRef-Syntax "${startUpRefEntry.unquotedValue}".`,
        suggestion: `Erwartetes Format: "/${rootFlowType}/tasks/task[Main_Task]".`,
      });
    } else {
      expectedStartupRefId = refMatch[1];
    }
  }

  return {
    rootFlowType,
    topLevelEntries,
    startUpRefEntry,
    expectedStartupRefId,
    taskRefRegex,
  };
}

/**
 * Stufe 3: Variablen-Schema, Scope-Trennung & commonModule `isInput`/`isOutput` Parameterflags.
 */
function createStage3VariablesValidator(
  parsed: ParsedYamlLine[],
  rootFlowType: GenesysTargetFlowType,
  errors: ArchyYamlValidationIssue[],
  warnings: ArchyYamlValidationIssue[],
  calibratedHotspots: Set<ArchyCalibrationHotspotId>
): {
  validateVariablesBlock: (varEntry: ParsedYamlLine, scopeContext: 'flow' | 'task') => void;
  getVariableCount: () => number;
} {
  let variableCount = 0;
  const flowDeclaredVarNames = new Map<string, { rawName: string; lineNumber: number }>();

  const validateVariablesBlock = (
    varEntry: ParsedYamlLine,
    scopeContext: 'flow' | 'task'
  ) => {
    const varSectionIdx = parsed.indexOf(varEntry);
    const varBlock = collectIndentedBlock(parsed, varSectionIdx);
    const itemIndent = varEntry.indent + 2;
    const propIndent = varEntry.indent + 6;
    const declaredInScope = new Set<string>();
    const allowedProps = getVariableAllowedProperties(rootFlowType, scopeContext);

    for (const item of varBlock) {
      if (item.indent !== itemIndent || !item.isListItem) continue;
      variableCount += 1;

      if (!item.key || !ARCHY_VARIABLE_TYPES.has(item.key)) {
        errors.push({
          lineNumber: item.lineNumber,
          code: VALIDATOR_ISSUE_CODES.UNKNOWN_VARIABLE_TYPE,
          severity: 'error',
          field: item.key || 'variable',
          message: `Zeile ${item.lineNumber}: Ungültiger Variablentyp "${item.key || item.rawValue}".`,
          suggestion: 'Erlaubt sind: stringVariable, integerVariable, booleanVariable.',
        });
        continue;
      }

      const itemChildren = collectIndentedBlock(parsed, parsed.indexOf(item));
      const directProps = itemChildren.filter((c) => c.indent === propIndent && !c.isListItem);
      const seenVarProps = new Map<string, ParsedYamlLine>();

      for (const prop of directProps) {
        if (!prop.key) continue;
        if (seenVarProps.has(prop.key)) {
          errors.push({
            lineNumber: prop.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_KEY,
            severity: 'error',
            field: `variables[].${prop.key}`,
            message: `Zeile ${prop.lineNumber}: Doppeltes Variablen-Feld "${prop.key}".`,
          });
        } else {
          seenVarProps.set(prop.key, prop);
        }

        if (prop.key === 'isInput' || prop.key === 'isOutput') {
          if (!allowedProps.has(prop.key)) {
            errors.push({
              lineNumber: prop.lineNumber,
              code: VALIDATOR_ISSUE_CODES.UNSUPPORTED_VARIABLE_FLAG,
              severity: 'error',
              field: `variables[].${prop.key}`,
              message: `Zeile ${prop.lineNumber}: "${prop.key}" ist nur auf Flow-Ebene in einem "commonModule:"-Flow erlaubt (nicht in "${rootFlowType}" / ${scopeContext}-Scope).`,
              suggestion:
                'Entferne isInput/isOutput oder deklariere die Schnittstellen-Variable auf Flow-Ebene unter "commonModule.variables:".',
            });
          } else if (prop.unquotedValue !== 'true' && prop.unquotedValue !== 'false') {
            errors.push({
              lineNumber: prop.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INVALID_VARIABLE_FLAG,
              severity: 'error',
              field: `variables[].${prop.key}`,
              message: `Zeile ${prop.lineNumber}: "${prop.key}" erwartet ein Boolean ("true" oder "false"), erhalten: "${prop.unquotedValue || prop.rawValue}".`,
              suggestion: `Setze "${prop.key}: true" oder "${prop.key}: false".`,
            });
          } else {
            calibratedHotspots.add('variable:commonModuleInputOutput');
          }
        } else if (!ALL_KNOWN_VARIABLE_PROPS.has(prop.key)) {
          errors.push({
            lineNumber: prop.lineNumber,
            code: VALIDATOR_ISSUE_CODES.UNKNOWN_VARIABLE_PROPERTY,
            severity: 'error',
            field: `variables[].${prop.key}`,
            message: `Zeile ${prop.lineNumber}: Unbekanntes Variablen-Feld "${prop.key}".`,
            suggestion: `Erlaubte Felder: ${Array.from(allowedProps).join(', ')}.`,
          });
        }
      }

      const vNameProp = seenVarProps.get('name');
      const vInitProp = seenVarProps.get('initialValue');

      if (!vNameProp || !vNameProp.unquotedValue) {
        errors.push({
          lineNumber: item.lineNumber,
          code: VALIDATOR_ISSUE_CODES.MISSING_VARIABLE_NAME,
          severity: 'error',
          field: 'variables[].name',
          message: `Zeile ${item.lineNumber}: Variablen-Definition ohne "name:"-Feld.`,
          suggestion: 'Vergib einen sauberen Variablennamen ohne Scope-Präfix, z. B. "avayaOriginScript".',
        });
      } else {
        const rawDeclName = vNameProp.unquotedValue;
        const dupKey = rawDeclName.toLowerCase();

        // Check duplicate BEFORE returning on scope error so both issues are surfaced
        if (declaredInScope.has(dupKey)) {
          errors.push({
            lineNumber: vNameProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_VARIABLE,
            severity: 'error',
            field: rawDeclName,
            message: `Zeile ${vNameProp.lineNumber}: Variable "${rawDeclName}" wurde im ${scopeContext === 'flow' ? 'Flow' : 'Task'}-Block doppelt deklariert.`,
            suggestion: 'Entferne die doppelte Variablendeklaration.',
          });
        } else {
          declaredInScope.add(dupKey);
        }

        // Strict Scope vs Name separation: declaration name must NOT embed scope prefix (Flow./Task./Global.)
        if (rawDeclName.includes('.')) {
          const scopePrefix = rawDeclName.split('.')[0];
          const isTaskInFlow = scopeContext === 'flow' && /^Task$/i.test(scopePrefix);
          errors.push({
            lineNumber: vNameProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.INVALID_VARIABLE_SCOPE,
            severity: 'error',
            field: rawDeclName,
            message: isTaskInFlow
              ? `Zeile ${vNameProp.lineNumber}: Task-Variable "${rawDeclName}" darf nicht im globalen Flow-Variablenblock deklariert werden.`
              : `Zeile ${vNameProp.lineNumber}: Ungültiger Scope-Präfix in Variablen-Deklaration "${rawDeclName}". Scope gehört nur in Referenzen (Flow.* / Task.*), nicht in den Deklarationsnamen.`,
            suggestion: isTaskInFlow
              ? `Deklariere "${rawDeclName.split('.').slice(1).join('_')}" lokal unter "task.variables:".`
              : `Deklariere die Variable ohne Präfix als "${rawDeclName.split('.').slice(1).join('_')}".`,
          });
        } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawDeclName)) {
          errors.push({
            lineNumber: vNameProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.INVALID_VARIABLE_NAME,
            severity: 'error',
            field: rawDeclName,
            message: `Zeile ${vNameProp.lineNumber}: Ungültiger Variablenname "${rawDeclName}" (nur Buchstaben, Ziffern und Unterstriche erlaubt).`,
            suggestion: 'Nutze einen gültigen Bezeichner wie "customerNumber".',
          });
        } else if (scopeContext === 'flow') {
          if (!flowDeclaredVarNames.has(dupKey)) {
            flowDeclaredVarNames.set(dupKey, {
              rawName: rawDeclName,
              lineNumber: vNameProp.lineNumber,
            });
          }
        } else if (
          scopeContext === 'task' &&
          flowDeclaredVarNames.has(dupKey) &&
          dupKey !== 'collecteddigits' &&
          !/^(?:loopidx_|retrycount_)/.test(dupKey)
        ) {
          const flowDecl = flowDeclaredVarNames.get(dupKey)!;
          warnings.push({
            lineNumber: vNameProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_VARIABLE_SCOPE,
            severity: 'warning',
            field: rawDeclName,
            message: `Zeile ${vNameProp.lineNumber}: Variable "${rawDeclName}" ist bereits auf Flow-Ebene (Zeile ${flowDecl.lineNumber}) deklariert und sollte nicht als Task-Kopie dupliziert werden.`,
            suggestion: `Nutze direkt "Flow.${flowDecl.rawName}" statt "Task.${rawDeclName}".`,
          });
        }
      }

      if (!vInitProp) {
        errors.push({
          lineNumber: item.lineNumber,
          code: VALIDATOR_ISSUE_CODES.MISSING_INITIAL_VALUE,
          severity: 'error',
          field: 'variables[].initialValue',
          message: `Zeile ${item.lineNumber}: Variable "${vNameProp?.unquotedValue || '?'}" fehlt "initialValue:".`,
          suggestion: 'Ergänze "initialValue:" mit "lit:" oder "noValue: true".',
        });
      } else {
        const initChildren = collectIndentedBlock(parsed, parsed.indexOf(vInitProp));
        const hasWrapper = initChildren.some(
          (c) => c.key === 'lit' || c.key === 'exp' || c.key === 'noValue'
        );
        if (!hasWrapper && !/^(?:lit|exp|noValue)\s*:/.test(vInitProp.rawValue)) {
          errors.push({
            lineNumber: vInitProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.INVALID_VALUE_WRAPPER,
            severity: 'error',
            field: 'initialValue',
            message: `Zeile ${vInitProp.lineNumber}: "initialValue" benötigt einen Archy-Wrapper ("lit:", "exp:" oder "noValue:").`,
            suggestion: 'Schreibe z. B. "lit: \\"\\"" unterhalb von "initialValue:".',
          });
        }
      }
    }
  };

  return {
    validateVariablesBlock,
    getVariableCount: () => variableCount,
  };
}

/**
 * Stufe 4: Tasks, rekursives Action-Schema, Flow-Typ-Regelmatrix, kalibrierte Hotspots & Cross-Reference-Integrität.
 */
function runStage4TasksActionsAndRefsCheck(
  parsed: ParsedYamlLine[],
  stage2: Stage2RootResult,
  validateVariablesBlock: (varEntry: ParsedYamlLine, scopeContext: 'flow' | 'task') => void,
  errors: ArchyYamlValidationIssue[],
  warnings: ArchyYamlValidationIssue[],
  calibratedHotspots: Set<ArchyCalibrationHotspotId>,
  orgDependencies: Set<string>
): { taskCount: number; actionCount: number } {
  const { rootFlowType, topLevelEntries, startUpRefEntry, expectedStartupRefId, taskRefRegex } =
    stage2;

  let taskCount = 0;
  let actionCount = 0;
  const declaredTaskRefIds = new Map<string, number>();
  const referencedTaskRefs: Array<{ refId: string; lineNumber: number; field: string }> = [];
  const seenActionNames = new Map<string, number>();

  const validateAudioBlock = (
    actType: string,
    audioProp: ParsedYamlLine | undefined,
    propFieldName: string
  ) => {
    if (!audioProp) return;
    const audioChildren = collectIndentedBlock(parsed, parsed.indexOf(audioProp));
    const ttsLine = audioChildren.find((c) => c.key === 'tts');
    const expLine = audioChildren.find((c) => c.key === 'exp');

    if (!ttsLine && !expLine) {
      errors.push({
        lineNumber: audioProp.lineNumber,
        code: VALIDATOR_ISSUE_CODES.INVALID_VALUE_WRAPPER,
        severity: 'error',
        field: `${actType}.${propFieldName}`,
        message: `Zeile ${audioProp.lineNumber}: "${actType}.${propFieldName}" benötigt entweder "tts:" oder "exp:".`,
        suggestion: 'Verwende "tts: \\"...\\"" oder "exp: \\"AudioPlaybackOptions(Prompt.<Name>, true)\\"".',
      });
      return;
    }

    if (ttsLine) {
      calibratedHotspots.add('audio:tts_placeholder');
      if (!ttsLine.unquotedValue || !ttsLine.unquotedValue.trim()) {
        errors.push({
          lineNumber: ttsLine.lineNumber,
          code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
          severity: 'error',
          field: `${actType}.${propFieldName}.tts`,
          message: `Zeile ${ttsLine.lineNumber}: "${actType}.${propFieldName}.tts" darf nicht leer sein.`,
        });
      }
    }

    if (expLine) {
      const expVal = (expLine.unquotedValue || '').trim();
      if (!expVal) {
        errors.push({
          lineNumber: expLine.lineNumber,
          code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
          severity: 'error',
          field: `${actType}.${propFieldName}.exp`,
          message: `Zeile ${expLine.lineNumber}: "${actType}.${propFieldName}.exp" darf nicht leer sein.`,
        });
      } else if (/(?:AudioPlaybackOptions|Prompt\.)/.test(expVal)) {
        calibratedHotspots.add('audio:user_prompt_ref');
        const promptMatch = expVal.match(
          /^(?:AudioPlaybackOptions\(\s*Prompt\.([A-Za-z_][A-Za-z0-9_]*)\s*,\s*(?:true|false)\s*\)|ToAudio\(\s*Prompt\.([A-Za-z_][A-Za-z0-9_]*)\s*\)|Prompt\.([A-Za-z_][A-Za-z0-9_]*))$/
        );
        if (!promptMatch) {
          errors.push({
            lineNumber: expLine.lineNumber,
            code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
            severity: 'error',
            field: `${actType}.${propFieldName}.exp`,
            message: `Zeile ${expLine.lineNumber}: Ungültige Prompt-Audio-Expression "${expVal}" in "${actType}.${propFieldName}".`,
            suggestion:
              'Verwende das kalibrierte Archy-Format "AudioPlaybackOptions(Prompt.<PromptSlug>, true)".',
          });
        } else {
          const promptSlug = promptMatch[1] || promptMatch[2] || promptMatch[3];
          orgDependencies.add(`prompt:Prompt.${promptSlug}`);
        }
      }
    }
  };

  const validateActionListBlock = (actionsKeyLine: ParsedYamlLine) => {
    if (actionsKeyLine.rawValue === '[]') return;
    const actionsIdx = parsed.indexOf(actionsKeyLine);
    const actionsBlock = collectIndentedBlock(parsed, actionsIdx);
    const actionItemIndent = actionsKeyLine.indent + 2;
    const actionItems = actionsBlock.filter(
      (a) => a.indent === actionItemIndent && a.isListItem
    );

    if (
      actionsKeyLine.indent > 8 &&
      actionItems.length > 0 &&
      actionItems.every((a) => a.key === 'setParticipantData')
    ) {
      warnings.push({
        lineNumber: actionsKeyLine.lineNumber,
        code: VALIDATOR_ISSUE_CODES.DIAGNOSIS_ONLY_BRANCH,
        severity: 'warning',
        field: 'actions',
        message: `Zeile ${actionsKeyLine.lineNumber}: Branch enthält ausschließlich Diagnose-Aktionen (setParticipantData) ohne fachliche Weiterleitung oder Endpunkt.`,
        suggestion:
          'Ersetze reine Trace-/Diagnose-Branches durch echte Zielaktionen (Task, Common Module, Transfer, Disconnect) oder bereinige sie.',
      });
    }

    let hitTerminalInSequence = false;
    let terminalActionName = '';

    for (const actItem of actionItems) {
      actionCount += 1;
      const actType = actItem.key || '';

      if (hitTerminalInSequence) {
        errors.push({
          lineNumber: actItem.lineNumber,
          code: VALIDATOR_ISSUE_CODES.UNREACHABLE_AFTER_TERMINAL,
          severity: 'error',
          field: actType || 'action',
          message: `Zeile ${actItem.lineNumber}: Unerreichbare Action "${actType}" nach terminaler Action "${terminalActionName}" im selben Pfad.`,
          suggestion:
            'Beende sequenzielle Pfade nach transferToNumber, transferToAcd, transferToVoicemail, disconnect, endTask oder jumpToReusableTask.',
        });
      }

      const flowTypeCheck = checkActionForFlowType(
        actType || actItem.rawValue,
        rootFlowType,
        actItem.lineNumber
      );
      if (!flowTypeCheck.allowed) {
        errors.push({
          lineNumber: actItem.lineNumber,
          code: flowTypeCheck.code,
          severity: 'error',
          field: actType || actItem.rawValue,
          message: flowTypeCheck.message,
          suggestion: flowTypeCheck.suggestion,
        });
        if (!flowTypeCheck.hasSchemaRule) {
          continue;
        }
      }

      const schemaRule = ARCHY_ACTION_SCHEMA[actType];
      if (!schemaRule) continue;

      const actGlobalIdx = parsed.indexOf(actItem);
      const actChildren = collectIndentedBlock(parsed, actGlobalIdx);
      const actPropIndent = actItem.indent + 4;
      const actProps = actChildren.filter((c) => c.indent === actPropIndent && !c.isListItem);
      const seenActProps = new Map<string, ParsedYamlLine>();

      for (const prop of actProps) {
        if (!prop.key) continue;
        if (seenActProps.has(prop.key)) {
          errors.push({
            lineNumber: prop.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_KEY,
            severity: 'error',
            field: `${actType}.${prop.key}`,
            message: `Zeile ${prop.lineNumber}: Doppeltes Feld "${prop.key}" in Action "${actType}".`,
          });
        } else {
          seenActProps.set(prop.key, prop);
        }

        if (!schemaRule.allowed.has(prop.key)) {
          errors.push({
            lineNumber: prop.lineNumber,
            code: VALIDATOR_ISSUE_CODES.UNKNOWN_ACTION_PROPERTY,
            severity: 'error',
            field: `${actType}.${prop.key}`,
            message: `Zeile ${prop.lineNumber}: Nicht erlaubtes Feld "${prop.key}" in Action "${actType}".`,
            suggestion: `Erlaubte Felder für ${actType}: ${Array.from(schemaRule.allowed).join(', ')}.`,
          });
        }
      }

      for (const reqProp of schemaRule.required) {
        if (!seenActProps.has(reqProp)) {
          errors.push({
            lineNumber: actItem.lineNumber,
            code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
            severity: 'error',
            field: `${actType}.${reqProp}`,
            message: `Zeile ${actItem.lineNumber}: Action "${actType}" fehlt das Pflichtfeld "${reqProp}:".`,
            suggestion: `Ergänze "${reqProp}:" innerhalb von "${actType}".`,
          });
        }
      }

      // Duplicate action name check
      const actNameProp = seenActProps.get('name');
      if (actNameProp && actNameProp.unquotedValue) {
        const lowerName = actNameProp.unquotedValue.toLowerCase();
        if (seenActionNames.has(lowerName)) {
          warnings.push({
            lineNumber: actNameProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_ACTION_NAME,
            severity: 'warning',
            field: `${actType}.name`,
            message: `Zeile ${actNameProp.lineNumber}: Doppelter Action-Name "${actNameProp.unquotedValue}" (bereits in Zeile ${seenActionNames.get(lowerName)}).`,
            suggestion: 'Vergib eindeutige Action-Namen zur besseren Wartbarkeit in Architect.',
          });
        } else {
          seenActionNames.set(lowerName, actNameProp.lineNumber);
        }
      }

      // Record target-org dependencies for ARCHY_ORG_DEPENDENT_ACTIONS (GEN-15)
      if (ARCHY_ORG_DEPENDENT_ACTIONS.has(actType)) {
        if (actType === 'transferToAcd' || actType === 'transferToVoicemail') {
          const tqProp = seenActProps.get('targetQueue');
          const tqName = tqProp
            ? collectIndentedBlock(parsed, parsed.indexOf(tqProp)).find((c) => c.key === 'name')
                ?.unquotedValue
            : undefined;
          orgDependencies.add(`queue:${tqName || actType}`);
        } else if (actType === 'createCallback') {
          const qProp = seenActProps.get('queue');
          const qName = qProp
            ? collectIndentedBlock(parsed, parsed.indexOf(qProp)).find((c) => c.key === 'name')
                ?.unquotedValue
            : undefined;
          orgDependencies.add(`queue:${qName || 'Callback_Queue'}`);
        } else if (actType === 'callDataTableLookup') {
          const dtProp = seenActProps.get('dataTable');
          const dtName = dtProp
            ? collectIndentedBlock(parsed, parsed.indexOf(dtProp)).find((c) => c.key === 'name')
                ?.unquotedValue
            : undefined;
          orgDependencies.add(`dataTable:${dtName || 'DataTable'}`);
        } else if (actType === 'evaluateScheduleGroup') {
          const sgProp = seenActProps.get('scheduleGroup');
          const sgName = sgProp
            ? collectIndentedBlock(parsed, parsed.indexOf(sgProp)).find((c) => c.key === 'name')
                ?.unquotedValue
            : undefined;
          orgDependencies.add(`scheduleGroup:${sgName || 'ScheduleGroup'}`);
        } else if (actType === 'callCommonModule') {
          const cmProp = seenActProps.get('commonModule');
          const cmName = cmProp
            ? collectIndentedBlock(parsed, parsed.indexOf(cmProp)).find((c) => c.key === 'name')
                ?.unquotedValue
            : undefined;
          orgDependencies.add(`commonModule:${cmName || 'CommonModule'}`);
        }
      }

      // Validate audio / inputAudio blocks (tts_placeholder vs. user_prompt_ref)
      if (actType === 'playAudio' || actType === 'holdMusic' || actType === 'menu') {
        validateAudioBlock(actType, seenActProps.get('audio'), 'audio');
      } else if (actType === 'collectInput') {
        validateAudioBlock(actType, seenActProps.get('inputAudio'), 'inputAudio');
      }

      // Validate holdMusic.duration hotspot (GEN-15)
      if (actType === 'holdMusic') {
        const durProp = seenActProps.get('duration');
        if (durProp) {
          calibratedHotspots.add('action:holdMusicDuration');
          const durChildren = collectIndentedBlock(parsed, parsed.indexOf(durProp));
          const secLine = durChildren.find((c) => c.key === 'seconds');
          const expLine = durChildren.find((c) => c.key === 'exp');
          if (secLine) {
            const secNum = Number(secLine.unquotedValue);
            if (!Number.isInteger(secNum) || secNum <= 0) {
              errors.push({
                lineNumber: secLine.lineNumber,
                code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
                severity: 'error',
                field: 'holdMusic.duration.lit.seconds',
                message: `Zeile ${secLine.lineNumber}: "holdMusic.duration.lit.seconds" muss eine positive Ganzzahl > 0 sein (erhalten: "${secLine.unquotedValue}").`,
                suggestion: 'Setze z. B. "seconds: 15".',
              });
            }
          } else if (!expLine) {
            errors.push({
              lineNumber: durProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INVALID_VALUE_WRAPPER,
              severity: 'error',
              field: 'holdMusic.duration',
              message: `Zeile ${durProp.lineNumber}: "holdMusic.duration" benötigt "lit: { seconds: <N> }" oder "exp:".`,
            });
          }
        }
      }

      // Action-specific semantic & recursive sub-branch checks
      if (actType === 'callTask' || actType === 'jumpToReusableTask') {
        const refProp = seenActProps.get('targetTaskRef');
        if (refProp) {
          const m = refProp.unquotedValue.match(taskRefRegex);
          if (!m) {
            errors.push({
              lineNumber: refProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INVALID_REF_SYNTAX,
              severity: 'error',
              field: `${actType}.targetTaskRef`,
              message: `Zeile ${refProp.lineNumber}: Ungültige targetTaskRef-Syntax "${refProp.unquotedValue}".`,
              suggestion: `Erwartetes Format: "/${rootFlowType}/tasks/task[<RefId>]".`,
            });
          } else {
            referencedTaskRefs.push({
              refId: m[1],
              lineNumber: refProp.lineNumber,
              field: `${actType}.targetTaskRef`,
            });
          }
        }
      } else if (actType === 'callDataAction') {
        calibratedHotspots.add('action:callDataAction');
        const daProp = seenActProps.get('dataAction');
        if (daProp) {
          const daChildren = collectIndentedBlock(parsed, parsed.indexOf(daProp));
          const catLine = daChildren.find((c) => c.key === 'category' && Boolean(c.unquotedValue));
          const nameLine = daChildren.find(
            (c) => c.key === 'dataAction' && Boolean(c.unquotedValue)
          );
          if (!catLine) {
            errors.push({
              lineNumber: daProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
              severity: 'error',
              field: 'callDataAction.dataAction.category',
              message: `Zeile ${daProp.lineNumber}: callDataAction fehlt "category:" (z. B. Oracle_Integration oder FlixCheck_API).`,
            });
          }
          if (!nameLine) {
            errors.push({
              lineNumber: daProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
              severity: 'error',
              field: 'callDataAction.dataAction.dataAction',
              message: `Zeile ${daProp.lineNumber}: callDataAction fehlt der Name unter "dataAction:".`,
            });
          }
          if (catLine && nameLine) {
            orgDependencies.add(`dataAction:${catLine.unquotedValue}/${nameLine.unquotedValue}`);
          } else {
            orgDependencies.add('dataAction:unresolved');
          }
        } else {
          orgDependencies.add('dataAction:unresolved');
        }

        // Validate callDataAction inputs[].input structure (GEN-15)
        const inputsProp = seenActProps.get('inputs');
        if (inputsProp && inputsProp.rawValue !== '[]') {
          const inputsChildren = collectIndentedBlock(parsed, parsed.indexOf(inputsProp));
          const inputItems = inputsChildren.filter(
            (c) => c.indent === inputsProp.indent + 2 && c.isListItem
          );
          for (const inpItem of inputItems) {
            if (inpItem.key !== 'input') {
              errors.push({
                lineNumber: inpItem.lineNumber,
                code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
                severity: 'error',
                field: 'callDataAction.inputs[]',
                message: `Zeile ${inpItem.lineNumber}: Ungültiges Element "${inpItem.key || inpItem.rawValue}" unter "callDataAction.inputs:". Erwartet "- input:".`,
              });
              continue;
            }
            const inpChildren = collectIndentedBlock(parsed, parsed.indexOf(inpItem));
            const inpProps = inpChildren.filter(
              (c) => c.indent === inpItem.indent + 4 && !c.isListItem
            );
            const inpName = inpProps.find((c) => c.key === 'name' && Boolean(c.unquotedValue));
            const inpVal = inpProps.find((c) => c.key === 'value');
            if (!inpName) {
              errors.push({
                lineNumber: inpItem.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: 'callDataAction.inputs[].input.name',
                message: `Zeile ${inpItem.lineNumber}: callDataAction-Input fehlt das Pflichtfeld "name:".`,
              });
            }
            if (!inpVal) {
              errors.push({
                lineNumber: inpItem.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: 'callDataAction.inputs[].input.value',
                message: `Zeile ${inpItem.lineNumber}: callDataAction-Input fehlt das Pflichtfeld "value:".`,
              });
            } else {
              const valChildren = collectIndentedBlock(parsed, parsed.indexOf(inpVal));
              const hasWrapper = valChildren.some(
                (c) => (c.key === 'exp' || c.key === 'lit') && Boolean(c.unquotedValue)
              );
              if (!hasWrapper) {
                errors.push({
                  lineNumber: inpVal.lineNumber,
                  code: VALIDATOR_ISSUE_CODES.INVALID_VALUE_WRAPPER,
                  severity: 'error',
                  field: 'callDataAction.inputs[].input.value',
                  message: `Zeile ${inpVal.lineNumber}: "input.value" benötigt einen nicht-leeren "exp:"- oder "lit:"-Wrapper.`,
                });
              }
            }
          }
        }

        // Validate callDataAction successOutputs[].output structure (GEN-15)
        const succOutProp = seenActProps.get('successOutputs');
        if (succOutProp && succOutProp.rawValue !== '[]') {
          const succOutChildren = collectIndentedBlock(parsed, parsed.indexOf(succOutProp));
          const outItems = succOutChildren.filter(
            (c) => c.indent === succOutProp.indent + 2 && c.isListItem
          );
          for (const outItem of outItems) {
            if (outItem.key !== 'output') {
              errors.push({
                lineNumber: outItem.lineNumber,
                code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
                severity: 'error',
                field: 'callDataAction.successOutputs[]',
                message: `Zeile ${outItem.lineNumber}: Ungültiges Element "${outItem.key || outItem.rawValue}" unter "callDataAction.successOutputs:". Erwartet "- output:".`,
              });
              continue;
            }
            const outChildren = collectIndentedBlock(parsed, parsed.indexOf(outItem));
            const outProps = outChildren.filter(
              (c) => c.indent === outItem.indent + 4 && !c.isListItem
            );
            const outName = outProps.find((c) => c.key === 'name' && Boolean(c.unquotedValue));
            const outVar = outProps.find((c) => c.key === 'variable' && Boolean(c.unquotedValue));
            if (!outName) {
              errors.push({
                lineNumber: outItem.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: 'callDataAction.successOutputs[].output.name',
                message: `Zeile ${outItem.lineNumber}: callDataAction-Output fehlt das Pflichtfeld "name:".`,
              });
            }
            if (!outVar) {
              errors.push({
                lineNumber: outItem.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: 'callDataAction.successOutputs[].output.variable',
                message: `Zeile ${outItem.lineNumber}: callDataAction-Output fehlt das Pflichtfeld "variable:".`,
              });
            } else if (!/^(?:Flow|Task)\.[A-Za-z_][A-Za-z0-9_]*$/.test(outVar.unquotedValue)) {
              errors.push({
                lineNumber: outVar.lineNumber,
                code: VALIDATOR_ISSUE_CODES.INVALID_VARIABLE_SCOPE,
                severity: 'error',
                field: 'callDataAction.successOutputs[].output.variable',
                message: `Zeile ${outVar.lineNumber}: Ungültige Zielvariable "${outVar.unquotedValue}" in successOutputs. Erwartet "Flow.<Name>" oder "Task.<Name>".`,
              });
            }
          }
        }
      } else if (actType === 'decision') {
        const condProp = seenActProps.get('condition');
        if (condProp) {
          const condChildren = collectIndentedBlock(parsed, parsed.indexOf(condProp));
          const expLine = condChildren.find((c) => c.key === 'exp');
          if (
            expLine &&
            /(?:Flow\.avayaCondition\s*==\s*["']true["']|Task\.checkResult\s*==\s*true)/i.test(
              expLine.unquotedValue
            )
          ) {
            warnings.push({
              lineNumber: expLine.lineNumber,
              code: VALIDATOR_ISSUE_CODES.PLACEHOLDER_CONDITION,
              severity: 'warning',
              field: 'decision.condition.exp',
              message: `Zeile ${expLine.lineNumber}: Platzhalter-Bedingung ("${expLine.unquotedValue}") statt echter Fachlogik.`,
              suggestion: 'Ersetze den Platzhalter durch eine konkrete Architect-Expression mit belegter Datenquelle.',
            });
          }
        }
      } else if (actType === 'loop') {
        const maxProp = seenActProps.get('maxLoopCount');
        if (maxProp) {
          let numVal = Number(maxProp.unquotedValue);
          if (!maxProp.unquotedValue) {
            const maxChildren = collectIndentedBlock(parsed, parsed.indexOf(maxProp));
            const litChild = maxChildren.find((c) => c.key === 'lit');
            numVal = litChild ? Number(litChild.unquotedValue) : NaN;
          }
          if (!Number.isInteger(numVal) || numVal <= 0) {
            errors.push({
              lineNumber: maxProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
              severity: 'error',
              field: 'loop.maxLoopCount',
              message: `Zeile ${maxProp.lineNumber}: "maxLoopCount" muss eine positive Ganzzahl > 0 sein.`,
              suggestion: 'Setze z. B. "maxLoopCount: 5".',
            });
          }
        }
        const loopActsProp = seenActProps.get('actions');
        if (loopActsProp) {
          validateActionListBlock(loopActsProp);
        }
      } else if (actType === 'transferToVoicemail') {
        if (!seenActProps.has('targetQueue') && !seenActProps.has('targetUser')) {
          errors.push({
            lineNumber: actItem.lineNumber,
            code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
            severity: 'error',
            field: 'transferToVoicemail.targetQueue',
            message: `Zeile ${actItem.lineNumber}: transferToVoicemail benötigt entweder "targetQueue:" oder "targetUser:".`,
          });
        }
      } else if (actType === 'endTask' && rootFlowType === 'inboundCall') {
        warnings.push({
          lineNumber: actItem.lineNumber,
          code: VALIDATOR_ISSUE_CODES.END_TASK_INBOUND_HINT,
          severity: 'warning',
          field: 'endTask',
          message: `Zeile ${actItem.lineNumber}: "endTask" beendet in einem Inbound Call Flow nur den aktuellen Task, nicht zwangsläufig das Gespräch.`,
          suggestion: 'Nutze im Inbound Call Flow explizit "disconnect" oder "transferToAcd", wenn der Anruf enden soll.',
        });
      }

      // Recursively validate nested `outputs.*.actions`
      const outProp = seenActProps.get('outputs');
      if (outProp) {
        const outChildren = collectIndentedBlock(parsed, parsed.indexOf(outProp));
        const branchIndent = outProp.indent + 2;
        const branches = outChildren.filter((c) => c.indent === branchIndent && !c.isListItem);

        if (actType === 'callDataAction') {
          for (const reqBranch of ['success', 'failure', 'timeout']) {
            if (!branches.some((b) => b.key === reqBranch)) {
              errors.push({
                lineNumber: outProp.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: `callDataAction.outputs.${reqBranch}`,
                message: `Zeile ${outProp.lineNumber}: callDataAction.outputs fehlt der Pflicht-Ausgang "${reqBranch}:".`,
                suggestion: 'Definiere für callDataAction stets die Ausgänge "success:", "failure:" und "timeout:".',
              });
            }
          }
        }

        if (actType === 'evaluateScheduleGroup') {
          const hasBranch = branches.some(
            (c) => c.key === 'open' || c.key === 'closed' || c.key === 'holiday'
          );
          if (!hasBranch) {
            warnings.push({
              lineNumber: outProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INCOMPLETE_SCHEDULE_OUTPUTS,
              severity: 'warning',
              field: 'evaluateScheduleGroup.outputs',
              message: `Zeile ${outProp.lineNumber}: evaluateScheduleGroup enthält keine Ausgänge (open/closed/holiday).`,
              suggestion: 'Definiere mindestens die Pfade "open:", "closed:" und "holiday:".',
            });
          }
        }

        let nonEmptyDecisionBranches = 0;
        for (const br of branches) {
          const brChildren = collectIndentedBlock(parsed, parsed.indexOf(br));
          const brActionsLine = brChildren.find(
            (c) => c.indent === br.indent + 2 && !c.isListItem && c.key === 'actions'
          );
          if (brActionsLine) {
            if (brActionsLine.rawValue !== '[]') nonEmptyDecisionBranches += 1;
            validateActionListBlock(brActionsLine);
          }
        }

        if (actType === 'decision' && branches.length > 0 && nonEmptyDecisionBranches === 0) {
          warnings.push({
            lineNumber: actItem.lineNumber,
            code: VALIDATOR_ISSUE_CODES.EMPTY_DECISION_BRANCHES,
            severity: 'warning',
            field: 'decision.outputs',
            message: `Zeile ${actItem.lineNumber}: Decision hat ausschließlich leere yes/no-Ausgänge.`,
            suggestion: 'Fülle mindestens einen Zweig mit konkreten Architect-Aktionen.',
          });
        }
      }

      // Recursively validate switch `evaluate`, `cases[].case.value/actions`, and `default.actions` (GEN-15)
      if (actType === 'switch') {
        calibratedHotspots.add('action:switch');
        const evalProp = seenActProps.get('evaluate');
        if (evalProp) {
          const evalChildren = collectIndentedBlock(parsed, parsed.indexOf(evalProp));
          const firstTrueLine = evalChildren.find((c) => c.key === 'firstTrue');
          const expEvalLine = evalChildren.find((c) => c.key === 'exp' || c.key === 'variable');
          if (
            (!firstTrueLine && !expEvalLine) ||
            (firstTrueLine &&
              firstTrueLine.unquotedValue !== 'true' &&
              firstTrueLine.unquotedValue !== 'false')
          ) {
            errors.push({
              lineNumber: evalProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
              severity: 'error',
              field: 'switch.evaluate',
              message: `Zeile ${evalProp.lineNumber}: "switch.evaluate" benötigt "firstTrue: true" (oder eine gültige Auswertungs-Expression).`,
              suggestion: 'Setze "firstTrue: true" unterhalb von "evaluate:".',
            });
          }
        }

        const casesProp = seenActProps.get('cases');
        if (casesProp) {
          const casesChildren = collectIndentedBlock(parsed, parsed.indexOf(casesProp));
          const rawCaseItems = casesChildren.filter(
            (c) => c.indent === casesProp.indent + 2 && c.isListItem
          );
          for (const ci of rawCaseItems) {
            if (ci.key !== 'case') {
              errors.push({
                lineNumber: ci.lineNumber,
                code: VALIDATOR_ISSUE_CODES.INVALID_ACTION_VALUE,
                severity: 'error',
                field: 'switch.cases[]',
                message: `Zeile ${ci.lineNumber}: Ungültiges Element "${ci.key || ci.rawValue}" unter "switch.cases:". Erwartet "- case:".`,
              });
              continue;
            }
            const ciChildren = collectIndentedBlock(parsed, parsed.indexOf(ci));
            const ciValue = ciChildren.find(
              (c) => c.indent === ci.indent + 4 && !c.isListItem && c.key === 'value'
            );
            const ciActions = ciChildren.find(
              (c) => c.indent === ci.indent + 4 && !c.isListItem && c.key === 'actions'
            );
            if (!ciValue) {
              errors.push({
                lineNumber: ci.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: 'switch.cases[].case.value',
                message: `Zeile ${ci.lineNumber}: Switch-Case fehlt das Pflichtfeld "value:".`,
              });
            } else {
              const valChildren = collectIndentedBlock(parsed, parsed.indexOf(ciValue));
              const hasValWrapper = valChildren.some(
                (c) => (c.key === 'exp' || c.key === 'lit') && Boolean(c.unquotedValue)
              );
              if (!hasValWrapper) {
                errors.push({
                  lineNumber: ciValue.lineNumber,
                  code: VALIDATOR_ISSUE_CODES.INVALID_VALUE_WRAPPER,
                  severity: 'error',
                  field: 'switch.cases[].case.value',
                  message: `Zeile ${ciValue.lineNumber}: "case.value" benötigt einen nicht-leeren "exp:"- oder "lit:"-Wrapper.`,
                });
              }
            }
            if (!ciActions) {
              errors.push({
                lineNumber: ci.lineNumber,
                code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
                severity: 'error',
                field: 'switch.cases[].case.actions',
                message: `Zeile ${ci.lineNumber}: Switch-Case fehlt der Block "actions:".`,
              });
            } else {
              validateActionListBlock(ciActions);
            }
          }
        }
        const defProp = seenActProps.get('default');
        if (defProp) {
          const defChildren = collectIndentedBlock(parsed, parsed.indexOf(defProp));
          const defActions = defChildren.find(
            (c) => c.indent === defProp.indent + 2 && !c.isListItem && c.key === 'actions'
          );
          if (!defActions) {
            errors.push({
              lineNumber: defProp.lineNumber,
              code: VALIDATOR_ISSUE_CODES.MISSING_ACTION_PROPERTY,
              severity: 'error',
              field: 'switch.default.actions',
              message: `Zeile ${defProp.lineNumber}: "switch.default" fehlt der Block "actions:".`,
            });
          } else {
            validateActionListBlock(defActions);
          }
        }
      }

      if (TERMINAL_ACTION_TYPES.has(actType)) {
        hitTerminalInSequence = true;
        terminalActionName = actType;
      }
    }
  };

  // Tasks validation
  const tasksEntry = topLevelEntries.find((e) => e.key === 'tasks');
  if (tasksEntry) {
    const tasksIdx = parsed.indexOf(tasksEntry);
    const tasksBlock = collectIndentedBlock(parsed, tasksIdx);
    const taskItems = tasksBlock.filter((p) => p.indent === 4 && p.isListItem);

    if (taskItems.length === 0) {
      errors.push({
        lineNumber: tasksEntry.lineNumber,
        code: VALIDATOR_ISSUE_CODES.EMPTY_TASKS,
        severity: 'error',
        field: `${rootFlowType}.tasks`,
        message: `Zeile ${tasksEntry.lineNumber}: "tasks:" enthält keinen "- task:"-Block.`,
        suggestion: 'Füge mindestens einen Task (z. B. Main_Task) unter "tasks:" ein.',
      });
    }

    for (const taskItem of taskItems) {
      if (taskItem.key !== 'task') {
        errors.push({
          lineNumber: taskItem.lineNumber,
          code: VALIDATOR_ISSUE_CODES.UNKNOWN_TASK_ITEM,
          severity: 'error',
          field: taskItem.key || 'tasks[]',
          message: `Zeile ${taskItem.lineNumber}: Ungültiges Element "${taskItem.key || taskItem.rawValue}" unter "tasks:". Erwartet "- task:".`,
          suggestion: 'Verwende "- task:" für jeden Task-Eintrag.',
        });
        continue;
      }

      taskCount += 1;
      const taskGlobalIdx = parsed.indexOf(taskItem);
      const taskChildren = collectIndentedBlock(parsed, taskGlobalIdx);
      const taskProps = taskChildren.filter((c) => c.indent === 8 && !c.isListItem);

      const seenTaskKeys = new Set<string>();
      for (const prop of taskProps) {
        if (!prop.key) continue;
        if (seenTaskKeys.has(prop.key)) {
          errors.push({
            lineNumber: prop.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_KEY,
            severity: 'error',
            field: `task.${prop.key}`,
            message: `Zeile ${prop.lineNumber}: Doppelter Key "${prop.key}" im Task-Block.`,
          });
        }
        seenTaskKeys.add(prop.key);
        if (!ARCHY_TASK_ALLOWED_KEYS.has(prop.key)) {
          errors.push({
            lineNumber: prop.lineNumber,
            code: VALIDATOR_ISSUE_CODES.UNKNOWN_TASK_PROPERTY,
            severity: 'error',
            field: `task.${prop.key}`,
            message: `Zeile ${prop.lineNumber}: Unbekanntes Task-Feld "${prop.key}".`,
            suggestion: 'Erlaubte Task-Felder: name, refId, variables, actions.',
          });
        }
      }

      const taskNameProp = taskProps.find((p) => p.key === 'name');
      const taskRefIdProp = taskProps.find((p) => p.key === 'refId');
      const taskVarsProp = taskProps.find((p) => p.key === 'variables');
      const taskActionsProp = taskProps.find((p) => p.key === 'actions');

      if (!taskNameProp || !taskNameProp.unquotedValue) {
        errors.push({
          lineNumber: taskItem.lineNumber,
          code: VALIDATOR_ISSUE_CODES.MISSING_TASK_FIELD,
          severity: 'error',
          field: 'task.name',
          message: `Zeile ${taskItem.lineNumber}: Task fehlt das Pflichtfeld "name:".`,
        });
      }
      if (!taskRefIdProp || !taskRefIdProp.unquotedValue) {
        errors.push({
          lineNumber: taskItem.lineNumber,
          code: VALIDATOR_ISSUE_CODES.MISSING_TASK_FIELD,
          severity: 'error',
          field: 'task.refId',
          message: `Zeile ${taskItem.lineNumber}: Task fehlt das Pflichtfeld "refId:".`,
          suggestion: 'Ergänze eine eindeutige refId (z. B. "refId: Main_Task").',
        });
      } else {
        const refIdVal = taskRefIdProp.unquotedValue;
        if (declaredTaskRefIds.has(refIdVal)) {
          errors.push({
            lineNumber: taskRefIdProp.lineNumber,
            code: VALIDATOR_ISSUE_CODES.DUPLICATE_TASK_REF_ID,
            severity: 'error',
            field: refIdVal,
            message: `Zeile ${taskRefIdProp.lineNumber}: Doppelte Task-refId "${refIdVal}" (bereits in Zeile ${declaredTaskRefIds.get(refIdVal)}).`,
            suggestion: 'Jeder Task benötigt eine eindeutige refId.',
          });
        } else {
          declaredTaskRefIds.set(refIdVal, taskRefIdProp.lineNumber);
        }
      }

      if (taskVarsProp) {
        validateVariablesBlock(taskVarsProp, 'task');
      }

      if (!taskActionsProp) {
        errors.push({
          lineNumber: taskItem.lineNumber,
          code: VALIDATOR_ISSUE_CODES.MISSING_TASK_FIELD,
          severity: 'error',
          field: 'task.actions',
          message: `Zeile ${taskItem.lineNumber}: Task "${taskNameProp?.unquotedValue || '?'}" fehlt der Block "actions:".`,
        });
        continue;
      }

      validateActionListBlock(taskActionsProp);
    }
  }

  // Cross-Reference Integrity (startUpRef, callTask & jumpToReusableTask targetTaskRef)
  if (expectedStartupRefId && !declaredTaskRefIds.has(expectedStartupRefId)) {
    errors.push({
      lineNumber: startUpRefEntry?.lineNumber || 1,
      code: VALIDATOR_ISSUE_CODES.UNRESOLVED_STARTUP_REF,
      severity: 'error',
      field: `${rootFlowType}.startUpRef`,
      message: `Zeile ${startUpRefEntry?.lineNumber || 1}: startUpRef verweist auf nicht existierende Task-refId "${expectedStartupRefId}".`,
      suggestion:
        declaredTaskRefIds.size > 0
          ? `Verfügbare Task-refIds: ${Array.from(declaredTaskRefIds.keys()).join(', ')}.`
          : 'Lege einen Task mit dieser refId unter "tasks:" an.',
    });
  }

  for (const ref of referencedTaskRefs) {
    if (!declaredTaskRefIds.has(ref.refId)) {
      errors.push({
        lineNumber: ref.lineNumber,
        code: VALIDATOR_ISSUE_CODES.UNRESOLVED_TASK_REF,
        severity: 'error',
        field: ref.field,
        message: `Zeile ${ref.lineNumber}: ${ref.field} verweist auf unbekannte lokale Task-refId "${ref.refId}".`,
        suggestion: `Definiere einen Task mit "refId: ${ref.refId}" unter "tasks:" oder nutze "callCommonModule:".`,
      });
    }
  }

  return { taskCount, actionCount };
}

/**
 * Full offline 4-stage recursive schema, indentation, RefId, variable-scope, isInput/isOutput,
 * flow-type matrix, calibrated hotspot, and verification-status validator for Genesys Cloud Archy YAML (GEN-15).
 */
export function validateArchyYaml(
  yamlContent: string,
  options?: ArchyYamlValidationOptions
): ArchyYamlValidationResult {
  const errors: ArchyYamlValidationIssue[] = [];
  const warnings: ArchyYamlValidationIssue[] = [];
  const calibratedHotspots = new Set<ArchyCalibrationHotspotId>();
  const orgDependencies = new Set<string>();
  const cliVerifyCommandHint = buildArchyCliVerifyCommandHint(options?.fileName);

  const rawText = typeof yamlContent === 'string' ? yamlContent : '';
  const rawLines = rawText.split(/\r?\n/);

  if (!rawText.trim()) {
    errors.push({
      lineNumber: 1,
      code: VALIDATOR_ISSUE_CODES.EMPTY_YAML,
      severity: 'error',
      message: 'Das Archy YAML ist leer.',
      suggestion: 'Erzeuge ein Flow-YAML mit Root-Block "inboundCall:".',
    });
    return {
      isValid: false,
      verificationStatus: 'offline_validation_failed',
      requiresArchyCliVerification: false,
      cliVerifyCommandHint,
      calibratedHotspots: [],
      orgDependencies: [],
      errors,
      warnings,
      stats: { lineCount: 0, taskCount: 0, actionCount: 0, variableCount: 0 },
    };
  }

  // Stufe 1: Lexikalische Syntax, Einrückung & Quotes
  const parsed = runStage1LexicalYamlCheck(rawLines, errors);
  if (parsed.length === 0) {
    errors.push({
      lineNumber: 1,
      code: VALIDATOR_ISSUE_CODES.EMPTY_YAML,
      severity: 'error',
      message: 'Das Archy YAML enthält keine aktiven YAML-Einträge (nur Kommentare oder Leerzeilen).',
      suggestion: 'Erzeuge ein Flow-YAML mit Root-Block "inboundCall:".',
    });
    return {
      isValid: false,
      verificationStatus: 'offline_validation_failed',
      requiresArchyCliVerification: false,
      cliVerifyCommandHint,
      calibratedHotspots: [],
      orgDependencies: [],
      errors,
      warnings,
      stats: { lineCount: rawLines.length, taskCount: 0, actionCount: 0, variableCount: 0 },
    };
  }

  // Stufe 2: Flow-Root & Flow-Typ-spezifische Top-Level-Keys
  const stage2 = runStage2FlowRootAndTopLevelCheck(
    parsed,
    errors,
    calibratedHotspots,
    orgDependencies
  );
  if (!stage2) {
    return {
      isValid: false,
      verificationStatus: 'offline_validation_failed',
      requiresArchyCliVerification: false,
      cliVerifyCommandHint,
      calibratedHotspots: Array.from(calibratedHotspots),
      orgDependencies: Array.from(orgDependencies),
      errors,
      warnings,
      stats: { lineCount: rawLines.length, taskCount: 0, actionCount: 0, variableCount: 0 },
    };
  }

  // Stufe 3: Flow-Level Variablen, Scopes & commonModule isInput/isOutput Flags
  const stage3 = createStage3VariablesValidator(
    parsed,
    stage2.rootFlowType,
    errors,
    warnings,
    calibratedHotspots
  );
  const variablesEntry = stage2.topLevelEntries.find((e) => e.key === 'variables');
  if (variablesEntry) {
    stage3.validateVariablesBlock(variablesEntry, 'flow');
  }

  // Stufe 4: Tasks, rekursives Action-Schema, Flow-Typ-Regelmatrix, Hotspots & Cross-References
  const stage4Stats = runStage4TasksActionsAndRefsCheck(
    parsed,
    stage2,
    stage3.validateVariablesBlock,
    errors,
    warnings,
    calibratedHotspots,
    orgDependencies
  );

  const isValid = errors.length === 0;
  const requiresArchyCliVerification = orgDependencies.size > 0;
  let verificationStatus: ArchyVerificationStatus;
  if (!isValid) {
    verificationStatus = 'offline_validation_failed';
  } else if (options?.cliVerified === true) {
    verificationStatus = 'archy_cli_verified';
  } else if (requiresArchyCliVerification) {
    verificationStatus = 'pending_archy_cli_verify';
  } else {
    verificationStatus = 'offline_heuristic_validated';
  }

  return {
    isValid,
    detectedFlowType: stage2.rootFlowType,
    verificationStatus,
    requiresArchyCliVerification,
    cliVerifyCommandHint,
    calibratedHotspots: Array.from(calibratedHotspots),
    orgDependencies: Array.from(orgDependencies),
    errors,
    warnings,
    stats: {
      lineCount: rawLines.length,
      taskCount: stage4Stats.taskCount,
      actionCount: stage4Stats.actionCount,
      variableCount: stage3.getVariableCount(),
    },
  };
}

/**
 * Mirrors Archy YAML validation errors into script warnings using ARCHY_YAML_VALIDATION_ERROR.
 */
export function mirrorArchyYamlValidationErrors(
  warnings: GenesysScriptWarning[],
  validation: ArchyYamlValidationResult | undefined,
  fileName: string
): void {
  if (!validation || validation.errors.length === 0) return;
  for (const err of validation.errors) {
    const message = `[${fileName}] ${err.message} [${err.code}]`;
    const alreadyExists = warnings.some(
      (w) =>
        w.code === 'ARCHY_YAML_VALIDATION_ERROR' &&
        w.lineNumber === err.lineNumber &&
        w.message === message
    );
    if (!alreadyExists) {
      warnings.push({
        code: 'ARCHY_YAML_VALIDATION_ERROR',
        severity: 'blocker',
        message,
        lineNumber: err.lineNumber,
      });
    }
  }
}

/**
 * Validates both the primary Archy YAML and (when present) the In-Queue companion YAML
 * and mirrors any schema errors into script warnings via ARCHY_YAML_VALIDATION_ERROR.
 */
export function validateScriptArchyYamls(script: GenesysScriptTranslation): void {
  script.yamlValidation = validateArchyYaml(script.archyYaml, {
    fileName: script.archyFilename,
  });
  mirrorArchyYamlValidationErrors(script.warnings, script.yamlValidation, script.archyFilename);

  if (script.inQueueArchyYaml) {
    const inQueueFilename = script.inQueueArchyFilename || `${script.cleanName}_InQueue.yaml`;
    script.inQueueArchyFilename = inQueueFilename;
    script.inQueueYamlValidation = validateArchyYaml(script.inQueueArchyYaml, {
      fileName: inQueueFilename,
    });
    mirrorArchyYamlValidationErrors(
      script.warnings,
      script.inQueueYamlValidation,
      inQueueFilename
    );
  } else {
    script.inQueueYamlValidation = undefined;
  }

  if (script.metrics) {
    const effort = computeMigrationEffort(script);
    script.readiness = effort.readiness;
    script.readinessReasons = effort.readinessReasons;
  }
}

// ============================================================================
// EBENE 2B: GRAPH-BASED GENESYS MERMAID RENDERER (True Branching & Terminals)
// ============================================================================

export function generateGenesysMermaid(
  input: GenesysScriptTranslation | GenesysWorkspaceTranslation,
  options?: { scriptNumber?: string }
): string {
  if ('scripts' in input) {
    if (options?.scriptNumber) {
      const key = canonicalScriptMatchKey(options.scriptNumber);
      const found = input.scriptsByKey[key];
      if (found) {
        return generateSingleScriptGenesysMermaid(found);
      }
    }
    return generateWorkspaceOverviewGenesysMermaid(input);
  }
  return generateSingleScriptGenesysMermaid(input);
}

/**
 * Rendert das Detail-Mermaid-Diagramm inkl. Inspector-Metadaten (`genesysNodeMetaById`).
 *
 * Technische Restgrenze (GEN-14 Finishing): Liest strukturell weiterhin primär aus
 * `script.migrationGraph` (Task-Bäume, Loop-Body-Steps, Fallthrough-Annotationen), da ein
 * vollständiger Neuaufbau auf reinen `FlowIR`-Kanten eine größere Architekturänderung wäre.
 */
function generateSingleScriptGenesysMermaid(script: GenesysScriptTranslation): string {
  const graph = script.migrationGraph;
  const knownSecrets = getScriptSecretLiterals(script);
  const redactMeta = (val: string) => redactTextWithSecretLiterals(val, knownSecrets);
  const lines: string[] = [];
  lines.push('flowchart TD');
  const effortLabel = formatGenesysEffortLevel(script.readiness);
  lines.push(
    `  %% Genesys Cloud Architect Ziel-Flow (${script.fileName} | Migrationsaufwand: ${effortLabel} | Branches: ${graph.diagnostics.branchNodeCount} | Dead Paths Pruned: ${graph.diagnostics.prunedUnreachableCount})`
  );

  const startId = 'GC_START';
  const targetFlowType: GenesysTargetFlowType =
    script.targetFlowType ||
    (script.isCommonModuleTarget && !script.isEntryPoint ? 'commonModule' : 'inboundCall');
  const entryTag =
    targetFlowType === 'commonModule'
      ? 'Common Module Flow'
      : targetFlowType === 'inqueueCall'
      ? 'In-Queue Call Flow'
      : 'Inbound Call Flow';
  lines.push(
    `  ${startId}(["${escapeMermaidLabel(`${entryTag}: ${script.cleanName} [${effortLabel}]`)}"])`
  );

  const nodeMetaById: Record<string, GenesysDiagramNodeMeta> = {};
  const transferToAcdNodeIds: string[] = [];

  const startParams: Array<{ key: string; value: string }> = [
    { key: 'Flow-Typ', value: GENESYS_FLOW_TYPE_LABELS[targetFlowType] },
    { key: 'Archy-Datei', value: script.archyFilename },
    { key: 'Avaya-Quelle', value: script.fileName },
    { key: 'Migrationsaufwand', value: effortLabel },
  ];
  if (script.inQueueArchyFilename) {
    startParams.push({ key: 'In-Queue Begleit-Flow', value: script.inQueueArchyFilename });
  }
  const allYamlValid =
    script.yamlValidation.isValid &&
    (!script.inQueueYamlValidation || script.inQueueYamlValidation.isValid);
  nodeMetaById[startId] = {
    nodeId: startId,
    kind: 'start',
    actionLabel: `${entryTag} Start`,
    flowType: targetFlowType,
    target: script.cleanName,
    parameters: startParams,
    ruleStatus: allYamlValid ? 'ok' : 'warning',
    ruleNote: script.inQueueArchyFilename
      ? `Enthält Warteschleifen-Schritte, die im Begleit-Flow ${script.inQueueArchyFilename} abgebildet sind.`
      : undefined,
    scriptNumber: script.scriptNumber,
  };

  const classBuckets: Record<string, string[]> = {
    gcStart: [startId],
    gcAudio: [],
    gcDecision: [],
    gcLoop: [],
    gcCommon: [],
    gcTask: [],
    gcQueue: [],
    gcBullseye: [],
    gcOracle: [],
    gcFlixcheck: [],
    gcData: [],
    gcTransfer: [],
    gcDisconnect: [],
    gcBroken: [],
    gcSchedule: [],
    gcInQueue: [],
    gcPriority: [],
    gcCallback: [],
    gcEmergency: [],
    gcDataTable: [],
    gcSysVar: [],
    gcFallthrough: [],
  };

  let nodeSeq = 0;
  const taskEntryNodeByRefId = new Map<string, string>();
  const deferredTaskEdges: Array<{ fromId: string; targetRefId: string; label: string; dashed: boolean }> = [];

  const stepHasFindingCode = (
    step: MigrationStep,
    code: StepProvenanceFinding['code']
  ): boolean =>
    step.provenanceFinding?.code === code ||
    Boolean(step.additionalFindings?.some((f) => f.code === code));

  const emitNode = (step: MigrationStep): string => {
    nodeSeq += 1;
    const nodeId = toSafeMermaidId('GC_N', `${step.kind}_${nodeSeq}`);
    const targetClean = escapeMermaidLabel(step.target || step.variableName || '');
    const lineHint = step.lineNumber > 0 ? ` · Z.${step.lineNumber}` : '';
    const hasFallthrough = stepHasFindingCode(step, 'POTENTIAL_BRANCH_FALLTHROUGH');

    switch (step.kind) {
      case 'playAudio':
        lines.push(`  ${nodeId}["Play Audio: Prompt.${escapeMermaidLabel(step.targetSlug || targetClean)}${lineHint}"]`);
        classBuckets.gcAudio.push(nodeId);
        break;
      case 'collectInput':
        lines.push(
          `  ${nodeId}{"Collect Input: ${escapeMermaidLabel(step.inputVarRef || 'Task.collectedDigits')} (${targetClean})"}`
        );
        classBuckets.gcDecision.push(nodeId);
        break;
      case 'menu':
        lines.push(`  ${nodeId}{"Menu: ${targetClean}${lineHint}"}`);
        classBuckets.gcDecision.push(nodeId);
        break;
      case 'callDataAction':
        if (step.dataActionCategory === 'FlixCheck_API') {
          lines.push(`  ${nodeId}["Data Action: FlixCheck (${targetClean})"]`);
          classBuckets.gcFlixcheck.push(nodeId);
        } else if (step.dataActionCategory === 'Genesys_Cloud_Data_Actions') {
          lines.push(`  ${nodeId}["Data Action: Queue Observations (${targetClean})"]`);
          classBuckets.gcPriority.push(nodeId);
        } else if (
          step.dataActionCategory === 'Holiday_Service' ||
          step.dataActionCategory === 'External_Holiday_Integration'
        ) {
          lines.push(`  ${nodeId}["Data Action: External Holiday DB (${targetClean})"]`);
          classBuckets.gcDataTable.push(nodeId);
        } else {
          lines.push(`  ${nodeId}["Data Action: Oracle (${targetClean})"]`);
          classBuckets.gcOracle.push(nodeId);
        }
        break;
      case 'callCommonModule':
        lines.push(
          `  ${nodeId}[["Common Module: ${targetClean}${hasFallthrough ? ' | Unproven Terminality -> Continues' : ''}"]]`
        );
        if (step.isBrokenTarget) classBuckets.gcBroken.push(nodeId);
        else if (hasFallthrough) classBuckets.gcFallthrough.push(nodeId);
        else classBuckets.gcCommon.push(nodeId);
        break;
      case 'callTask':
        lines.push(
          `  ${nodeId}["Call Task: ${targetClean}${hasFallthrough ? ' | Unproven Terminality -> Continues' : ''}"]`
        );
        if (step.isBrokenTarget) classBuckets.gcBroken.push(nodeId);
        else if (hasFallthrough) classBuckets.gcFallthrough.push(nodeId);
        else classBuckets.gcTask.push(nodeId);
        break;
      case 'jumpToReusableTask':
        lines.push(`  ${nodeId}["Jump to Task: ${escapeMermaidLabel(step.targetTaskRefId || targetClean)}"]`);
        classBuckets.gcTask.push(nodeId);
        break;
      case 'decision': {
        const badges: string[] = [];
        if (step.resolvedHolidayMetadata) badges.push('External Holiday DB');
        if (stepHasFindingCode(step, 'VAR_USED_BEFORE_SET')) badges.push('Unproven Var');
        if (stepHasFindingCode(step, 'DUPLICATE_HOLIDAY_LOGIC')) {
          badges.push(step.resolvedHolidayMetadata ? 'Consolidation Review' : 'Duplicate Holiday');
        }
        if (stepHasFindingCode(step, 'DATE_COMPARISON_SEMANTIC_REVIEW')) badges.push('Date Review');
        const badgeSuffix = badges.length > 0 ? ` [${badges.join(' / ')}]` : '';
        if (step.isEmergencyCheck) {
          lines.push(
            `  ${nodeId}{"Emergency Check: ${escapeMermaidLabel(step.expression || 'Emergency')}${badgeSuffix}"}`
          );
          classBuckets.gcEmergency.push(nodeId);
        } else {
          lines.push(
            `  ${nodeId}{"Decision: ${escapeMermaidLabel(step.expression || step.conditionLabel || 'Check')}${badgeSuffix}"}`
          );
          classBuckets.gcDecision.push(nodeId);
        }
        break;
      }
      case 'switch':
        lines.push(`  ${nodeId}{"Switch: ${escapeMermaidLabel(step.variableRef || targetClean || 'Auswahl')}"}`);
        classBuckets.gcDecision.push(nodeId);
        break;
      case 'loop':
        if (step.hasUnstructuredCycle || step.loopClass === 'unstructured_cycle') {
          lines.push(
            `  ${nodeId}{{"Loop (UNSTRUCTURED CYCLE): ${targetClean} [Blocker: Unstrukturierter Zyklus]"}}`
          );
          classBuckets.gcBroken.push(nodeId);
        } else {
          const loopClassBadge = step.loopClass ? `, ${step.loopClass}` : '';
          lines.push(
            `  ${nodeId}{{"Loop (max ${step.maxLoopCount ?? 5}${loopClassBadge}): ${targetClean} [Warnung: Rueckwaerts-GOTO]"}}`
          );
          classBuckets.gcLoop.push(nodeId);
        }
        break;
      case 'setParticipantData':
        lines.push(`  ${nodeId}[/"Set Participant Data: ${targetClean}"/]`);
        classBuckets.gcData.push(nodeId);
        break;
      case 'getParticipantData':
        lines.push(`  ${nodeId}[/"Get Participant Data: ${targetClean}"/]`);
        classBuckets.gcData.push(nodeId);
        break;
      case 'updateData':
        if (step.expressionValue && /^Call\./.test(step.expressionValue)) {
          lines.push(
            `  ${nodeId}[/"System-Variable: ${escapeMermaidLabel(step.variableRef || targetClean)} = ${escapeMermaidLabel(step.expressionValue)}"/]`
          );
          classBuckets.gcSysVar.push(nodeId);
        } else {
          lines.push(`  ${nodeId}["Update Data: ${escapeMermaidLabel(step.variableRef || targetClean)}"]`);
          classBuckets.gcData.push(nodeId);
        }
        break;
      case 'transferToAcd':
        if (step.isMultiSkillset) {
          const skillList = escapeMermaidLabel((step.skills || []).join(', '));
          lines.push(`  ${nodeId}[("ACD Queue + Bullseye: ${targetClean} | Skills: ${skillList}")]`);
          classBuckets.gcBullseye.push(nodeId);
        } else {
          lines.push(`  ${nodeId}[("ACD Queue: ${targetClean}")]`);
          classBuckets.gcQueue.push(nodeId);
        }
        break;
      case 'transferToNumber':
        lines.push(`  ${nodeId}["Transfer to Number: ${escapeMermaidLabel(step.normalizedE164 || targetClean)}"]`);
        classBuckets.gcTransfer.push(nodeId);
        break;
      case 'disconnect':
        lines.push(`  ${nodeId}(["Disconnect${targetClean ? `: ${targetClean}` : ''}"])`);
        classBuckets.gcDisconnect.push(nodeId);
        break;
      case 'evaluateScheduleGroup':
        lines.push(`  ${nodeId}{{"Schedule Group: ${targetClean}"}}`);
        classBuckets.gcSchedule.push(nodeId);
        break;
      case 'playHoldMusic':
        lines.push(`  ${nodeId}["Hold Music (In-Queue): ${targetClean}"]`);
        classBuckets.gcInQueue.push(nodeId);
        break;
      case 'delay':
        lines.push(`  ${nodeId}["Delay (In-Queue): ${step.delaySeconds ?? 10}s"]`);
        classBuckets.gcInQueue.push(nodeId);
        break;
      case 'setPriority': {
        const prioVal = step.priorityValue ?? 50;
        const rawSuffix =
          step.originalPriorityValue !== undefined && step.originalPriorityValue !== prioVal
            ? ` (Avaya ${step.originalPriorityValue})`
            : '';
        lines.push(`  ${nodeId}["Set Priority: ${prioVal}${rawSuffix}"]`);
        classBuckets.gcPriority.push(nodeId);
        break;
      }
      case 'createCallback':
        lines.push(`  ${nodeId}["Create Callback: ${targetClean} (Call.Ani)"]`);
        classBuckets.gcCallback.push(nodeId);
        break;
      case 'transferToVoicemail':
        lines.push(`  ${nodeId}[("Transfer to Voicemail: ${targetClean}")]`);
        classBuckets.gcCallback.push(nodeId);
        break;
      case 'setLanguage':
        lines.push(`  ${nodeId}["Set Language: ${escapeMermaidLabel(step.languageCode || 'de-de')}"]`);
        classBuckets.gcCallback.push(nodeId);
        break;
      case 'callDataTableLookup':
        lines.push(`  ${nodeId}[("Data Table Lookup: ${targetClean}")]`);
        classBuckets.gcDataTable.push(nodeId);
        break;
      case 'setUuiData':
        lines.push(
          `  ${nodeId}[/"Set UUI Data: ${escapeMermaidLabel(step.expressionValue || 'Call.UserToUserInformation')}"/]`
        );
        classBuckets.gcSysVar.push(nodeId);
        break;
    }

    if (step.kind === 'transferToAcd') {
      transferToAcdNodeIds.push(nodeId);
    }

    const findingCodes: string[] = [];
    if (step.provenanceFinding?.code) findingCodes.push(step.provenanceFinding.code);
    for (const f of step.additionalFindings || []) {
      if (f.code && !findingCodes.includes(f.code)) findingCodes.push(f.code);
    }

    const params: Array<{ key: string; value: string }> = [];
    if (step.target) params.push({ key: 'Ziel', value: step.target });
    if (step.normalizedE164) params.push({ key: 'E.164', value: step.normalizedE164 });
    if (step.skills && step.skills.length > 0) {
      params.push({ key: 'ACD Skills', value: step.skills.join(', ') });
    }
    if (step.dataActionCategory) {
      params.push({ key: 'Data Action Kategorie', value: step.dataActionCategory });
    }
    if (step.variableRef || step.variableName) {
      params.push({ key: 'Variable', value: step.variableRef || step.variableName || '' });
    }
    if (step.inputVarRef) {
      params.push({ key: 'Eingabe-Variable', value: step.inputVarRef });
    }
    if (step.expression || step.expressionValue) {
      params.push({ key: 'Ausdruck', value: step.expression || step.expressionValue || '' });
    }
    if (step.priorityValue !== undefined) {
      params.push({ key: 'Priorität', value: String(step.priorityValue) });
    }
    if (step.originalPriorityValue !== undefined) {
      params.push({ key: 'Avaya-Priorität (roh)', value: String(step.originalPriorityValue) });
    }
    if (step.priorityMappingMode) {
      params.push({ key: 'Priority-Policy', value: step.priorityMappingMode });
    }
    if (step.delaySeconds !== undefined) {
      params.push({ key: 'Wartezeit', value: `${step.delaySeconds}s` });
    }
    if (step.languageCode) {
      params.push({ key: 'Sprache', value: step.languageCode });
    }
    if (step.maxLoopCount !== undefined) {
      params.push({ key: 'Max. Durchläufe', value: String(step.maxLoopCount) });
    }
    if (step.loopClass) {
      params.push({ key: 'Schleifenklasse', value: step.loopClass });
    }
    if (step.dataTableKey) {
      params.push({ key: 'Data Table Key', value: step.dataTableKey });
    }

    const isInQueueStep = step.kind === 'playHoldMusic' || step.kind === 'delay';
    let ruleStatus: GenesysDiagramNodeMeta['ruleStatus'] = 'ok';
    let ruleNote: string | undefined;

    if (isInQueueStep) {
      ruleStatus = 'flow_split';
      ruleNote =
        step.kind === 'delay'
          ? 'In Architect gibt es keine globale Delay-Action im Inbound-Flow. Wartezeit gehört in den In-Queue Call Flow (Hold Music / Play Audio mit Dauer).'
          : 'Hold Music ist nur im In-Queue Call Flow zulässig und wird als Begleit-Flow (inqueueCall) ausgelagert.';
    } else if (step.kind === 'setPriority' && targetFlowType !== 'inqueueCall') {
      ruleStatus = 'warning';
      ruleNote =
        'Start-Priorität wird im Inbound-Flow direkt am Baustein Transfer to ACD (priority) gesetzt; dynamische Erhöhungen während des Wartens gehören in den In-Queue Call Flow.';
    } else if (step.isBrokenTarget) {
      ruleStatus = 'warning';
      ruleNote = 'Ziel-Skript oder Ziel-Referenz im Workspace nicht gefunden (Broken Link).';
    } else if (step.kind === 'loop') {
      ruleStatus = 'warning';
      ruleNote =
        step.hasUnstructuredCycle || step.loopClass === 'unstructured_cycle'
          ? 'Unstrukturierter Rückwärts-GOTO-Zyklus (UNSTRUCTURED_GOTO_CYCLE): Manuell in Genesys Architect entflechten.'
          : 'Genesys Architect unterstützt kein freies Rückwärts-GOTO; als begrenzte Loop-Action mit echtem Schleifenkörper umgesetzt.';
    } else if (step.warning) {
      ruleStatus = 'warning';
      ruleNote = step.warning;
    } else if (findingCodes.length > 0) {
      ruleStatus = 'warning';
      ruleNote = step.provenanceFinding?.message;
    }

    const actionLabelMap: Record<string, string> = {
      playAudio: 'Play Audio',
      collectInput: 'Collect Input',
      menu: 'Menu',
      callDataAction: 'Call Data Action',
      callCommonModule: 'Call Common Module',
      callTask: 'Call Task',
      jumpToReusableTask: 'Jump to Reusable Task',
      decision: step.isEmergencyCheck ? 'Emergency Check (Decision)' : 'Decision',
      switch: 'Switch',
      loop: 'Loop',
      setParticipantData: 'Set Participant Data',
      getParticipantData: 'Get Participant Data',
      updateData: 'Update Data',
      transferToAcd: step.isMultiSkillset ? 'Transfer to ACD (Bullseye)' : 'Transfer to ACD',
      transferToNumber: 'Transfer to Number',
      disconnect: 'Disconnect',
      evaluateScheduleGroup: 'Evaluate Schedule Group',
      playHoldMusic: 'Hold Music (In-Queue)',
      delay: 'Wait / Delay (In-Queue)',
      setPriority: 'Set Priority',
      createCallback: 'Create Callback',
      transferToVoicemail: 'Transfer to Voicemail',
      setLanguage: 'Set Language',
      callDataTableLookup: 'Data Table Lookup',
      setUuiData: 'Set UUI Data',
    };

    nodeMetaById[nodeId] = {
      nodeId,
      kind: step.kind,
      actionLabel: actionLabelMap[step.kind] || step.label || step.kind,
      flowType: isInQueueStep ? 'inqueueCall' : targetFlowType,
      inQueuePhase: isInQueueStep || undefined,
      lineNumber: step.lineNumber > 0 ? step.lineNumber : undefined,
      avayaCommand: step.avayaCommand ? redactMeta(step.avayaCommand) : undefined,
      target:
        step.target || step.variableRef || step.variableName
          ? redactMeta(step.target || step.variableRef || step.variableName || '')
          : undefined,
      expression:
        step.expression || step.expressionValue
          ? redactMeta(step.expression || step.expressionValue || '')
          : undefined,
      parameters:
        params.length > 0
          ? params.map((p) => ({
              key: p.key,
              value: redactMeta(p.value),
            }))
          : undefined,
      ruleStatus,
      ruleNote: ruleNote ? redactMeta(ruleNote) : undefined,
      findingCodes: findingCodes.length > 0 ? findingCodes : undefined,
      scriptNumber: script.scriptNumber,
    };

    return nodeId;
  };

  const connectFromParents = (
    parents: Array<{ id: string; label?: string; dashed?: boolean }>,
    childId: string
  ) => {
    for (const p of parents) {
      if (p.dashed) {
        if (p.label) lines.push(`  ${p.id} -.->|"${escapeMermaidLabel(p.label)}"| ${childId}`);
        else lines.push(`  ${p.id} -.-> ${childId}`);
      } else if (p.label) {
        lines.push(`  ${p.id} -->|"${escapeMermaidLabel(p.label)}"| ${childId}`);
      } else {
        lines.push(`  ${p.id} --> ${childId}`);
      }
    }
  };

  /**
   * Renders a sequence of MigrationSteps and returns the list of non-terminal exit connectors.
   */
  const renderStepSequence = (
    steps: MigrationStep[],
    incoming: Array<{ id: string; label?: string; dashed?: boolean }>
  ): Array<{ id: string; label?: string; dashed?: boolean }> => {
    let currentExits = incoming;

    for (const step of steps) {
      if (currentExits.length === 0) break;
      // Clean Inbound/CommonModule main path: do not emit duplicate inline In-Queue wait nodes (GEN-10)
      if (targetFlowType !== 'inqueueCall' && (step.kind === 'playHoldMusic' || step.kind === 'delay')) {
        continue;
      }
      const nodeId = emitNode(step);
      connectFromParents(
        currentExits.map((e) => ({
          ...e,
          dashed: e.dashed || step.kind === 'loop' || Boolean(step.isBrokenTarget),
          label:
            e.label ||
            (step.kind === 'loop'
              ? 'Rueckwaerts-GOTO -> Loop'
              : step.isBrokenTarget
              ? 'Broken Target'
              : undefined),
        })),
        nodeId
      );

      if (step.kind === 'jumpToReusableTask' && step.targetTaskRefId) {
        deferredTaskEdges.push({
          fromId: nodeId,
          targetRefId: step.targetTaskRefId,
          label: 'Jump',
          dashed: false,
        });
        currentExits = [];
        break;
      }

      if (step.kind === 'callTask' && step.targetTaskRefId) {
        deferredTaskEdges.push({
          fromId: nodeId,
          targetRefId: step.targetTaskRefId,
          label: 'Subtask',
          dashed: true,
        });
      }

      if (step.isTerminal) {
        currentExits = [];
        break;
      }

      const markFallthroughExits = (
        branchSteps: MigrationStep[] | undefined,
        exits: Array<{ id: string; label?: string; dashed?: boolean }>
      ): Array<{ id: string; label?: string; dashed?: boolean }> => {
        if (!branchSteps || branchSteps.length === 0 || exits.length === 0) return exits;
        const last = branchSteps[branchSteps.length - 1];
        if (stepHasFindingCode(last, 'POTENTIAL_BRANCH_FALLTHROUGH')) {
          return exits.map((ex) => ({
            ...ex,
            dashed: true,
            label: ex.label || 'Fallthrough (unproven terminality)',
          }));
        }
        return exits;
      };

      if (step.kind === 'decision') {
        const yesExits =
          step.yesSteps && step.yesSteps.length > 0
            ? markFallthroughExits(
                step.yesSteps,
                renderStepSequence(step.yesSteps, [{ id: nodeId, label: 'Ja' }])
              )
            : [{ id: nodeId, label: 'Ja' }];
        const noExits =
          step.noSteps && step.noSteps.length > 0
            ? markFallthroughExits(
                step.noSteps,
                renderStepSequence(step.noSteps, [{ id: nodeId, label: 'Nein' }])
              )
            : [{ id: nodeId, label: 'Nein' }];
        currentExits = [...yesExits, ...noExits];
      } else if (step.kind === 'evaluateScheduleGroup') {
        const openExits =
          step.openSteps && step.openSteps.length > 0
            ? renderStepSequence(step.openSteps, [{ id: nodeId, label: 'Offen' }])
            : [{ id: nodeId, label: 'Offen' }];
        const closedExits =
          step.closedSteps && step.closedSteps.length > 0
            ? markFallthroughExits(
                step.closedSteps,
                renderStepSequence(step.closedSteps, [{ id: nodeId, label: 'Geschlossen' }])
              )
            : [];
        const holidayExits =
          step.holidaySteps && step.holidaySteps.length > 0
            ? markFallthroughExits(
                step.holidaySteps,
                renderStepSequence(step.holidaySteps, [{ id: nodeId, label: 'Feiertag' }])
              )
            : [];
        currentExits = [...openExits, ...closedExits, ...holidayExits];
      } else if (step.kind === 'collectInput') {
        const succExits =
          step.successSteps && step.successSteps.length > 0
            ? renderStepSequence(step.successSteps, [{ id: nodeId, label: 'Eingabe OK' }])
            : [{ id: nodeId, label: 'Eingabe OK' }];
        const failExits =
          step.failureSteps && step.failureSteps.length > 0
            ? renderStepSequence(step.failureSteps, [{ id: nodeId, label: 'Fehler/Timeout', dashed: true }])
            : [];
        currentExits = [...succExits, ...failExits];
      } else if (step.kind === 'callDataAction') {
        const succExits =
          step.successSteps && step.successSteps.length > 0
            ? renderStepSequence(step.successSteps, [{ id: nodeId, label: 'Erfolg' }])
            : [{ id: nodeId, label: 'Erfolg' }];
        const failExits =
          step.failureSteps && step.failureSteps.length > 0
            ? renderStepSequence(step.failureSteps, [{ id: nodeId, label: 'Fehler', dashed: true }])
            : [];
        const toExits =
          step.timeoutSteps && step.timeoutSteps.length > 0
            ? renderStepSequence(step.timeoutSteps, [{ id: nodeId, label: 'Timeout', dashed: true }])
            : [];
        currentExits = [...succExits, ...failExits, ...toExits];
      } else if (step.kind === 'switch') {
        const allExits: Array<{ id: string; label?: string; dashed?: boolean }> = [];
        for (const c of step.cases || []) {
          const ce =
            c.steps.length > 0
              ? markFallthroughExits(
                  c.steps,
                  renderStepSequence(c.steps, [{ id: nodeId, label: `Wert "${c.value}"` }])
                )
              : [{ id: nodeId, label: `Wert "${c.value}"` }];
          allExits.push(...ce);
        }
        const de =
          step.defaultSteps && step.defaultSteps.length > 0
            ? markFallthroughExits(
                step.defaultSteps,
                renderStepSequence(step.defaultSteps, [{ id: nodeId, label: 'Default', dashed: true }])
              )
            : [{ id: nodeId, label: 'Default', dashed: true }];
        currentExits = [...allExits, ...de];
      } else if (step.kind === 'callDataTableLookup') {
        const foundExits =
          step.foundSteps && step.foundSteps.length > 0
            ? renderStepSequence(step.foundSteps, [{ id: nodeId, label: 'Gefunden' }])
            : [{ id: nodeId, label: 'Gefunden' }];
        const notFoundExits =
          step.notFoundSteps && step.notFoundSteps.length > 0
            ? renderStepSequence(step.notFoundSteps, [{ id: nodeId, label: 'Nicht gefunden', dashed: true }])
            : [];
        currentExits = [...foundExits, ...notFoundExits];
      } else if (step.kind === 'loop') {
        // GEN-11: Render real loop body steps inside Mermaid diagram and wire dashed repeat edge back to loop node
        if (step.bodySteps && step.bodySteps.length > 0 && !step.hasUnstructuredCycle) {
          const bodyExits = renderStepSequence(step.bodySteps, [
            { id: nodeId, label: 'Schleifenkoerper' },
          ]);
          for (const bex of bodyExits) {
            lines.push(
              `  ${bex.id} -.->|"Wiederholen (max ${step.maxLoopCount ?? 5})"| ${nodeId}`
            );
          }
        }
        currentExits = [{ id: nodeId, label: 'Nach Loop / Exit' }];
      } else {
        currentExits = [{ id: nodeId }];
      }
    }

    return currentExits;
  };

      // Render entry task directly from GC_START (prefer FlowIR v1.2 tasks)
  const flowTasks =
    script.flowIR?.tasks && script.flowIR.tasks.length > 0 ? script.flowIR.tasks : graph.tasks;
  const entryTaskRefId = script.flowIR?.meta?.entryTaskRefId || graph.entryTaskRefId;
  const entryTask = flowTasks.find((t) => t.refId === entryTaskRefId) || flowTasks[0];
  if (entryTask) {
    taskEntryNodeByRefId.set(entryTask.refId, startId);
    renderStepSequence(entryTask.steps, [{ id: startId }]);
  }

  // Render secondary Reusable Tasks (SECTIONs, hydrated subscripts, Fallback_Error_Task)
  for (const task of flowTasks) {
    if (entryTask && task.refId === entryTask.refId) continue;
    const taskHeaderId = toSafeMermaidId('GC_TASK', task.refId);
    taskEntryNodeByRefId.set(task.refId, taskHeaderId);
    const kindLabel =
      task.kind === 'section'
        ? 'Section Task'
        : task.kind === 'fallback'
        ? 'Fallback Task'
        : 'Reusable Task';
    lines.push(`  ${taskHeaderId}[["${kindLabel}: ${escapeMermaidLabel(task.name)}"]]`);
    classBuckets.gcTask.push(taskHeaderId);
    nodeMetaById[taskHeaderId] = {
      nodeId: taskHeaderId,
      kind: `task:${task.kind}`,
      actionLabel: kindLabel,
      flowType: targetFlowType,
      target: task.name,
      parameters: [
        { key: 'Task-Ref', value: task.refId },
        { key: 'Schritte', value: String(task.steps.length) },
      ],
      ruleStatus: 'ok',
      scriptNumber: script.scriptNumber,
    };
    renderStepSequence(task.steps, [{ id: taskHeaderId }]);
  }

  // Connect cross-task jumps & calls
  const emittedCross = new Set<string>();
  for (const edge of deferredTaskEdges) {
    const targetNodeId = taskEntryNodeByRefId.get(edge.targetRefId);
    if (!targetNodeId || targetNodeId === edge.fromId) continue;
    const key = `${edge.fromId}->${targetNodeId}`;
    if (emittedCross.has(key)) continue;
    emittedCross.add(key);
    if (edge.dashed) {
      lines.push(`  ${edge.fromId} -.->|"${escapeMermaidLabel(edge.label)}"| ${targetNodeId}`);
    } else {
      lines.push(`  ${edge.fromId} -->|"${escapeMermaidLabel(edge.label)}"| ${targetNodeId}`);
    }
  }

  // Visual separation: emit In-Queue Companion Flow subgraph when an In-Queue YAML was generated (GEN-10)
  if (script.inQueueArchyYaml && script.inQueueArchyFilename) {
    const inqNodeId = 'GC_INQ_FLOW';
    const inqPlan = buildInQueueCompanionPlan(script);
    lines.push('');
    lines.push(`  subgraph GC_INQUEUE_COMPANION["Begleit-Flow: In-Queue Call Flow"]`);
    lines.push(
      `    ${inqNodeId}(["In-Queue Call Flow: ${escapeMermaidLabel(script.inQueueArchyFilename)}"])`
    );
    classBuckets.gcInQueue.push(inqNodeId);

    const inqValidationLabel = script.inQueueYamlValidation
      ? script.inQueueYamlValidation.isValid
        ? 'Valide (inqueueCall)'
        : `${script.inQueueYamlValidation.errors.length} Schema-Fehler`
      : 'Nicht geprüft';
    nodeMetaById[inqNodeId] = {
      nodeId: inqNodeId,
      kind: 'inqueueCompanionFlow',
      actionLabel: 'In-Queue Call Flow (Begleit-Flow)',
      flowType: 'inqueueCall',
      inQueuePhase: true,
      target: script.inQueueArchyFilename,
      parameters: [
        { key: 'Archy-Datei', value: script.inQueueArchyFilename },
        { key: 'Flow-Typ', value: GENESYS_FLOW_TYPE_LABELS.inqueueCall },
        { key: 'YAML-Validierung', value: inqValidationLabel },
        { key: 'Zuordnung', value: 'In Genesys Admin unter Queue > Voice > In-Queue Flow hinterlegen' },
      ],
      ruleStatus:
        script.inQueueYamlValidation && !script.inQueueYamlValidation.isValid
          ? 'warning'
          : 'flow_split',
      ruleNote:
        'Wartemusik, Warte-Ansagen und dynamische Prioritätsanhebungen laufen in Genesys Cloud im separaten In-Queue Call Flow der Ziel-Queue.',
      scriptNumber: script.scriptNumber,
    };

    if (inqPlan) {
      let inqSeq = 0;
      let prevInqId = inqNodeId;

      if (inqPlan.initialPriority) {
        inqSeq += 1;
        const prioId = `GC_INQ_INIT_PRIO_${inqSeq}`;
        lines.push(`    ${prioId}["Set Priority: ${inqPlan.initialPriority.priorityValue}"]`);
        lines.push(`    ${prevInqId} --> ${prioId}`);
        classBuckets.gcPriority.push(prioId);
        nodeMetaById[prioId] = {
          nodeId: prioId,
          kind: 'setPriority',
          actionLabel: 'Set Priority (In-Queue Start)',
          flowType: 'inqueueCall',
          inQueuePhase: true,
          lineNumber: inqPlan.initialPriority.lineNumber || undefined,
          avayaCommand: inqPlan.initialPriority.avayaCommand,
          parameters: [
            { key: 'Priorität', value: String(inqPlan.initialPriority.priorityValue) },
          ],
          ruleStatus: 'flow_split',
          scriptNumber: script.scriptNumber,
        };
        prevInqId = prioId;
      }

      for (const blk of inqPlan.loops) {
        let loopNodeId: string | undefined;
        if (blk.loopActions.length > 0) {
          inqSeq += 1;
          loopNodeId = `GC_INQ_LOOP_${inqSeq}`;
          const loopLabel = escapeMermaidLabel(blk.loopName || 'InQueue_Wait_Loop');
          lines.push(
            `    ${loopNodeId}{{"In-Queue Loop (max ${blk.maxLoopCount}): ${loopLabel}"}}`
          );
          lines.push(`    ${prevInqId} --> ${loopNodeId}`);
          classBuckets.gcLoop.push(loopNodeId);
          nodeMetaById[loopNodeId] = {
            nodeId: loopNodeId,
            kind: 'loop',
            actionLabel: 'In-Queue Loop',
            flowType: 'inqueueCall',
            inQueuePhase: true,
            target: blk.loopName,
            parameters: [
              { key: 'Max. Durchläufe', value: String(blk.maxLoopCount) },
              ...(blk.sourceQueueTarget
                ? [{ key: 'Ziel-Queue', value: blk.sourceQueueTarget }]
                : []),
            ],
            ruleStatus: blk.hasComplexLogicReview ? 'warning' : 'flow_split',
            ...(blk.reviewReason ? { ruleNote: blk.reviewReason } : {}),
            scriptNumber: script.scriptNumber,
          };

          let stepPrevId = loopNodeId;
          for (const act of blk.loopActions) {
            inqSeq += 1;
            const actId = `GC_INQ_STEP_${inqSeq}`;
            if (act.kind === 'holdMusic') {
              const waitHint = act.waitSeconds !== undefined ? ` (WAIT ${act.waitSeconds}s)` : '';
              lines.push(
                `    ${actId}["Hold Music: ${escapeMermaidLabel(act.targetSlug || 'Hold_Music')}${waitHint}"]`
              );
              classBuckets.gcInQueue.push(actId);
              nodeMetaById[actId] = {
                nodeId: actId,
                kind: 'holdMusic',
                actionLabel: 'Hold Music (In-Queue)',
                flowType: 'inqueueCall',
                inQueuePhase: true,
                lineNumber: act.lineNumber > 0 ? act.lineNumber : undefined,
                avayaCommand: act.avayaCommand,
                target: act.targetSlug || 'Hold_Music',
                parameters: [
                  { key: 'Audio', value: act.targetSlug || 'Hold_Music' },
                  ...(act.waitSeconds !== undefined
                    ? [{ key: 'WAIT-Takt', value: `${act.waitSeconds}s` }]
                    : []),
                ],
                ruleStatus: 'flow_split',
                scriptNumber: script.scriptNumber,
              };
            } else if (act.kind === 'playAudio') {
              const promptSlug = act.targetSlug || 'Prompt';
              lines.push(`    ${actId}["Play Audio: Prompt.${escapeMermaidLabel(promptSlug)}"]`);
              classBuckets.gcAudio.push(actId);
              nodeMetaById[actId] = {
                nodeId: actId,
                kind: 'playAudio',
                actionLabel: 'Play Audio (In-Queue)',
                flowType: 'inqueueCall',
                inQueuePhase: true,
                lineNumber: act.lineNumber > 0 ? act.lineNumber : undefined,
                avayaCommand: act.avayaCommand,
                target: `Prompt.${promptSlug}`,
                ruleStatus: 'flow_split',
                scriptNumber: script.scriptNumber,
              };
            } else if (act.kind === 'setPriority') {
              const prio = act.priorityValue ?? 50;
              lines.push(`    ${actId}["Set Priority: ${prio}"]`);
              classBuckets.gcPriority.push(actId);
              nodeMetaById[actId] = {
                nodeId: actId,
                kind: 'setPriority',
                actionLabel: 'Set Priority (In-Queue)',
                flowType: 'inqueueCall',
                inQueuePhase: true,
                lineNumber: act.lineNumber > 0 ? act.lineNumber : undefined,
                avayaCommand: act.avayaCommand,
                parameters: [{ key: 'Priorität', value: String(prio) }],
                ruleStatus: 'flow_split',
                scriptNumber: script.scriptNumber,
              };
            } else if (act.kind === 'createCallback') {
              const cbQueue = act.callbackQueue || 'Callback_Queue';
              lines.push(
                `    ${actId}["Create Callback: ${escapeMermaidLabel(cbQueue)} (Call.Ani)"]`
              );
              classBuckets.gcCallback.push(actId);
              nodeMetaById[actId] = {
                nodeId: actId,
                kind: 'createCallback',
                actionLabel: 'Create Callback (In-Queue)',
                flowType: 'inqueueCall',
                inQueuePhase: true,
                lineNumber: act.lineNumber > 0 ? act.lineNumber : undefined,
                avayaCommand: act.avayaCommand,
                target: cbQueue,
                ruleStatus: 'flow_split',
                scriptNumber: script.scriptNumber,
              };
            }
            lines.push(`    ${stepPrevId} --> ${actId}`);
            stepPrevId = actId;
          }

          if (blk.hasComplexLogicReview) {
            inqSeq += 1;
            const revId = `GC_INQ_REV_${inqSeq}`;
            lines.push(
              `    ${revId}["Review: Komplexe Post-Queue-Logik (IN_QUEUE_COMPLEX_LOGIC_REVIEW)"]`
            );
            lines.push(`    ${stepPrevId} -.->|"Pruefung"| ${revId}`);
            classBuckets.gcFallthrough.push(revId);
            nodeMetaById[revId] = {
              nodeId: revId,
              kind: 'inqueueComplexReview',
              actionLabel: 'In-Queue Review (IN_QUEUE_COMPLEX_LOGIC_REVIEW)',
              flowType: 'inqueueCall',
              inQueuePhase: true,
              ruleStatus: 'warning',
              ruleNote: blk.reviewReason,
              findingCodes: [FINDING_CODES.IN_QUEUE_COMPLEX_LOGIC_REVIEW],
              scriptNumber: script.scriptNumber,
            };
          }

          prevInqId = loopNodeId;
        }

        for (const cbExit of blk.postLoopExitCallbacks) {
          inqSeq += 1;
          const cbId = `GC_INQ_CB_${inqSeq}`;
          const discId = `GC_INQ_DISC_${inqSeq}`;
          const cbQueue = cbExit.callbackQueue || 'Callback_Queue';
          lines.push(`    ${cbId}["Create Callback: ${escapeMermaidLabel(cbQueue)} (Call.Ani)"]`);
          lines.push(`    ${discId}(["Disconnect (Callback Created)"])`);
          if (loopNodeId) {
            lines.push(`    ${loopNodeId} -.->|"Post-Loop Exit"| ${cbId}`);
          } else {
            lines.push(`    ${prevInqId} --> ${cbId}`);
          }
          lines.push(`    ${cbId} -->|"Erfolg"| ${discId}`);
          classBuckets.gcCallback.push(cbId);
          classBuckets.gcDisconnect.push(discId);
          nodeMetaById[cbId] = {
            nodeId: cbId,
            kind: 'createCallback',
            actionLabel: 'Create Callback (Post-Loop Exit)',
            flowType: 'inqueueCall',
            inQueuePhase: true,
            lineNumber: cbExit.lineNumber > 0 ? cbExit.lineNumber : undefined,
            avayaCommand: cbExit.avayaCommand,
            target: cbQueue,
            ruleStatus: 'flow_split',
            scriptNumber: script.scriptNumber,
          };
          nodeMetaById[discId] = {
            nodeId: discId,
            kind: 'disconnect',
            actionLabel: 'Disconnect (Callback Created)',
            flowType: 'inqueueCall',
            inQueuePhase: true,
            ruleStatus: 'ok',
            scriptNumber: script.scriptNumber,
          };
          prevInqId = cbId;
        }
      }
    }

    lines.push('  end');

    const anchorIds = transferToAcdNodeIds.length > 0 ? transferToAcdNodeIds : [startId];
    for (const anchorId of anchorIds) {
      lines.push(`  ${anchorId} -.->|"Queue In-Queue Flow"| ${inqNodeId}`);
    }
  }

  for (const m of Object.values(nodeMetaById)) {
    if (m.avayaCommand) m.avayaCommand = redactMeta(m.avayaCommand);
    if (m.target) m.target = redactMeta(m.target);
    if (m.expression) m.expression = redactMeta(m.expression);
    if (m.ruleNote) m.ruleNote = redactMeta(m.ruleNote);
    if (m.parameters) {
      m.parameters = m.parameters.map((p) => ({ key: p.key, value: redactMeta(p.value) }));
    }
  }

  script.genesysNodeMetaById = nodeMetaById;
  appendGenesysClassDefs(lines, classBuckets);
  return redactMeta(lines.join('\n'));
}

function generateWorkspaceOverviewGenesysMermaid(
  workspace: GenesysWorkspaceTranslation
): string {
  const workspaceSecrets = Array.from(
    new Set(workspace.scripts.flatMap((s) => getScriptSecretLiterals(s)))
  );
  const redactWs = (val: string) => redactTextWithSecretLiterals(val, workspaceSecrets);
  const lines: string[] = [];
  lines.push('flowchart TD');
  lines.push(
    `  %% Genesys Cloud CX Gesamt-Architektur (${workspace.summary.totalScripts} Skripte | Gesamt-Migrationsaufwand: ${formatGenesysEffortLevel(workspace.overallReadiness)})`
  );

  if (workspace.scripts.length === 0) {
    lines.push('  GC_EMPTY["Keine Avaya-Skripte geladen"]');
    return lines.join('\n');
  }

  const classBuckets: Record<string, string[]> = {
    gcStart: [],
    gcAudio: [],
    gcDecision: [],
    gcLoop: [],
    gcCommon: [],
    gcTask: [],
    gcQueue: [],
    gcBullseye: [],
    gcOracle: [],
    gcFlixcheck: [],
    gcData: [],
    gcTransfer: [],
    gcDisconnect: [],
    gcBroken: [],
    gcPriority: [],
    gcDataTable: [],
    gcFallthrough: [],
  };

  const selectedScripts = new Map<string, GenesysScriptTranslation>();
  for (const s of workspace.scripts) {
    if (s.isEntryPoint || s.isCommonModuleTarget || s.readiness === 'HIGH') {
      selectedScripts.set(s.scriptKey, s);
    }
  }
  const rankedRest = [...workspace.scripts]
    .filter((s) => !selectedScripts.has(s.scriptKey))
    .sort((a, b) => b.metrics.actionCount - a.metrics.actionCount)
    .slice(0, Math.max(0, 28 - selectedScripts.size));
  for (const s of rankedRest) selectedScripts.set(s.scriptKey, s);

  const scriptNodeIdByKey = new Map<string, string>();
  const emittedNodes = new Set<string>();
  const emittedEdges = new Set<string>();
  const masterMeta: Record<string, GenesysDiagramNodeMeta> = {};

  for (const script of selectedScripts.values()) {
    const id = toSafeMermaidId('GC_FLOW', script.scriptKey);
    scriptNodeIdByKey.set(script.scriptKey, id);
    const effortLabel = formatGenesysEffortLevel(script.readiness);
    const label = escapeMermaidLabel(`${script.cleanName} [${effortLabel}]`);
    const flowType: GenesysTargetFlowType =
      script.targetFlowType ||
      (script.isCommonModuleTarget && !script.isEntryPoint ? 'commonModule' : 'inboundCall');

    if (script.isEntryPoint) {
      lines.push(`  ${id}(["Inbound Call Flow: ${label}"])`);
      if (script.metrics.brokenLinkCount > 0) classBuckets.gcBroken.push(id);
      else classBuckets.gcStart.push(id);
    } else if (script.isCommonModuleTarget) {
      lines.push(`  ${id}[["Common Module: ${label}"]]`);
      if (script.metrics.brokenLinkCount > 0) classBuckets.gcBroken.push(id);
      else classBuckets.gcCommon.push(id);
    } else {
      lines.push(`  ${id}["Call Task: ${label}"]`);
      if (script.metrics.brokenLinkCount > 0) classBuckets.gcBroken.push(id);
      else if (script.metrics.backwardGotoCount > 0) classBuckets.gcLoop.push(id);
      else classBuckets.gcTask.push(id);
    }

    const flowParams: Array<{ key: string; value: string }> = [
      { key: 'Avaya-Datei', value: script.fileName },
      { key: 'Flow-Typ', value: GENESYS_FLOW_TYPE_LABELS[flowType] },
      { key: 'Archy-Datei', value: script.archyFilename },
      { key: 'Migrationsaufwand', value: effortLabel },
      { key: 'Aktionen', value: String(script.metrics.actionCount) },
    ];
    if (script.inQueueArchyFilename) {
      const inqStatus = script.inQueueYamlValidation
        ? script.inQueueYamlValidation.isValid
          ? ' (Valide)'
          : ` (${script.inQueueYamlValidation.errors.length} Fehler)`
        : '';
      flowParams.push({
        key: 'In-Queue Begleit-Flow',
        value: `${script.inQueueArchyFilename}${inqStatus}`,
      });
    }
    if (script.warnings.length > 0) {
      flowParams.push({ key: 'Warnungen', value: String(script.warnings.length) });
    }
    const inqInvalid = Boolean(
      script.inQueueYamlValidation && !script.inQueueYamlValidation.isValid
    );
    masterMeta[id] = {
      nodeId: id,
      kind: flowType === 'commonModule' ? 'commonModuleFlow' : 'inboundCallFlow',
      actionLabel: GENESYS_FLOW_TYPE_LABELS[flowType],
      flowType,
      target: script.cleanName,
      parameters: flowParams,
      ruleStatus:
        script.metrics.brokenLinkCount > 0 || !script.yamlValidation.isValid || inqInvalid
          ? 'warning'
          : script.inQueueArchyFilename
          ? 'flow_split'
          : 'ok',
      ruleNote: script.readinessReasons.join(' · ') || undefined,
      scriptNumber: script.scriptNumber,
    };
  }

  let hasOracleGlobal = false;
  let hasFlixcheckGlobal = false;
  let hasHolidayGlobal = false;
  let holidayCategoryLabel: 'Holiday_Service' | 'External_Holiday_Integration' = 'Holiday_Service';
  let hasGenesysQueueObsGlobal = false;

  for (const script of selectedScripts.values()) {
    const fromId = scriptNodeIdByKey.get(script.scriptKey)!;

    for (const action of script.actions) {
      if (action.kind === 'callCommonModule' || action.kind === 'callTask') {
        const targetKey = canonicalScriptMatchKey(action.target || '');
        const targetId = scriptNodeIdByKey.get(targetKey);
        if (targetId && targetId !== fromId) {
          const edgeKey = `${fromId}->${targetId}`;
          if (!emittedEdges.has(edgeKey)) {
            emittedEdges.add(edgeKey);
            const lbl = action.kind === 'callCommonModule' ? 'Common Module' : 'Call Task';
            lines.push(`  ${fromId} -->|"${lbl}"| ${targetId}`);
          }
        }
      } else if (action.kind === 'transferToAcd' && action.target) {
        const qId = toSafeMermaidId('GC_Q', action.target);
        if (!emittedNodes.has(qId)) {
          emittedNodes.add(qId);
          const qSlug = toArchySlug(action.target);
          const qLabel = escapeMermaidLabel(qSlug);
          lines.push(
            `  ${qId}[("${action.isMultiSkillset ? 'ACD Queue + Bullseye' : 'ACD Queue'}: ${qLabel}")]`
          );
          if (action.isMultiSkillset) classBuckets.gcBullseye.push(qId);
          else classBuckets.gcQueue.push(qId);

          masterMeta[qId] = {
            nodeId: qId,
            kind: 'acdQueue',
            actionLabel: action.isMultiSkillset ? 'ACD Queue (Bullseye Routing)' : 'ACD Queue',
            flowType: 'inboundCall',
            target: qSlug,
            parameters: [
              { key: 'Queue-Name', value: qSlug },
              ...(action.skills && action.skills.length > 0
                ? [{ key: 'Skills', value: action.skills.join(', ') }]
                : []),
            ],
            ruleStatus: action.isMultiSkillset ? 'warning' : 'ok',
            ruleNote: action.isMultiSkillset
              ? 'Mehrfach-Skillset: Bullseye-Ringe und ACD-Skills vorab in Genesys Admin konfigurieren.'
              : 'ACD Queue vor dem Flow-Publish in Genesys Admin anlegen.',
          };
        }
        const edgeKey = `${fromId}->${qId}`;
        if (!emittedEdges.has(edgeKey)) {
          emittedEdges.add(edgeKey);
          lines.push(`  ${fromId} --> ${qId}`);
        }
      } else if (action.kind === 'callDataAction') {
        if (action.dataActionCategory === 'FlixCheck_API') {
          hasFlixcheckGlobal = true;
          const edgeKey = `${fromId}->GC_DA_FLIX`;
          if (!emittedEdges.has(edgeKey)) {
            emittedEdges.add(edgeKey);
            lines.push(`  ${fromId} -.->|"Data Action"| GC_DA_FLIX`);
          }
        } else if (
          action.dataActionCategory === 'Holiday_Service' ||
          action.dataActionCategory === 'External_Holiday_Integration'
        ) {
          hasHolidayGlobal = true;
          if (action.dataActionCategory === 'External_Holiday_Integration') {
            holidayCategoryLabel = 'External_Holiday_Integration';
          }
          const edgeKey = `${fromId}->GC_DA_HOLIDAY`;
          if (!emittedEdges.has(edgeKey)) {
            emittedEdges.add(edgeKey);
            lines.push(`  ${fromId} -.->|"Data Action"| GC_DA_HOLIDAY`);
          }
        } else if (action.dataActionCategory === 'Genesys_Cloud_Data_Actions') {
          hasGenesysQueueObsGlobal = true;
          const edgeKey = `${fromId}->GC_DA_QUEUE_OBS`;
          if (!emittedEdges.has(edgeKey)) {
            emittedEdges.add(edgeKey);
            lines.push(`  ${fromId} -.->|"Data Action"| GC_DA_QUEUE_OBS`);
          }
        } else {
          hasOracleGlobal = true;
          const edgeKey = `${fromId}->GC_DA_ORACLE`;
          if (!emittedEdges.has(edgeKey)) {
            emittedEdges.add(edgeKey);
            lines.push(`  ${fromId} -.->|"Data Action"| GC_DA_ORACLE`);
          }
        }
      }
    }
  }

  if (hasOracleGlobal) {
    lines.push('  GC_DA_ORACLE["Data Action: Oracle (Oracle_Integration)"]');
    classBuckets.gcOracle.push('GC_DA_ORACLE');
    masterMeta.GC_DA_ORACLE = {
      nodeId: 'GC_DA_ORACLE',
      kind: 'dataActionService',
      actionLabel: 'Web Services Data Action (Oracle)',
      flowType: 'inboundCall',
      target: 'Oracle_Integration',
      parameters: [{ key: 'Kategorie', value: 'Oracle_Integration' }],
      ruleStatus: 'warning',
      ruleNote: 'HTTPS-REST-Endpoint / Middleware sowie Data Action Integration vorab in Genesys Admin einrichten.',
    };
  }
  if (hasFlixcheckGlobal) {
    lines.push('  GC_DA_FLIX["Data Action: FlixCheck (FlixCheck_API)"]');
    classBuckets.gcFlixcheck.push('GC_DA_FLIX');
    masterMeta.GC_DA_FLIX = {
      nodeId: 'GC_DA_FLIX',
      kind: 'dataActionService',
      actionLabel: 'Web Services Data Action (FlixCheck)',
      flowType: 'inboundCall',
      target: 'FlixCheck_API',
      parameters: [{ key: 'Kategorie', value: 'FlixCheck_API' }],
      ruleStatus: 'warning',
      ruleNote: 'OAuth/API-Key Credentials und FlixCheck Data Action in Genesys Admin konfigurieren.',
    };
  }
  if (hasHolidayGlobal) {
    lines.push(`  GC_DA_HOLIDAY["Data Action: Holiday Service (${holidayCategoryLabel})"]`);
    classBuckets.gcDataTable.push('GC_DA_HOLIDAY');
    masterMeta.GC_DA_HOLIDAY = {
      nodeId: 'GC_DA_HOLIDAY',
      kind: 'dataActionService',
      actionLabel: 'Web Services Data Action (Holiday Service)',
      flowType: 'inboundCall',
      target: holidayCategoryLabel,
      parameters: [{ key: 'Kategorie', value: holidayCategoryLabel }],
      ruleStatus: 'ok',
      ruleNote:
        'Externe Feiertags-Abfrage (Holiday_Service / CheckHolidayByDate) mit Fail-Open (false) im Failure-/Timeout-Pfad in Genesys Admin bereitstellen.',
    };
  }
  if (hasGenesysQueueObsGlobal) {
    lines.push('  GC_DA_QUEUE_OBS["Data Action: Queue Observations (Genesys_Cloud_Data_Actions)"]');
    classBuckets.gcPriority.push('GC_DA_QUEUE_OBS');
    masterMeta.GC_DA_QUEUE_OBS = {
      nodeId: 'GC_DA_QUEUE_OBS',
      kind: 'dataActionService',
      actionLabel: 'Genesys Cloud Data Action (Queue Observations)',
      flowType: 'inboundCall',
      target: 'Genesys_Cloud_Data_Actions',
      parameters: [{ key: 'Kategorie', value: 'Genesys_Cloud_Data_Actions' }],
      ruleStatus: 'warning',
      ruleNote:
        'Integration "Genesys Cloud Data Actions" (OAuth Client Credentials mit analytics:queueObservation:view) vorab in Genesys Admin konfigurieren.',
    };
  }

  const omittedScriptsCount = Math.max(0, workspace.scripts.length - selectedScripts.size);
  if (omittedScriptsCount > 0) {
    lines.push(
      `  GC_TRUNCATED["Hinweis: +${omittedScriptsCount} weitere Skripte nicht dargestellt (${selectedScripts.size}/${workspace.scripts.length} gezeigt)"]`
    );
    classBuckets.gcFallthrough.push('GC_TRUNCATED');
    masterMeta.GC_TRUNCATED = {
      nodeId: 'GC_TRUNCATED',
      kind: 'truncationNotice',
      actionLabel: 'Hinweis: Gekürzte Workspace-Übersicht',
      flowType: 'inboundCall',
      target: `${selectedScripts.size} von ${workspace.scripts.length} Skripten`,
      parameters: [
        { key: 'Dargestellte Skripte', value: String(selectedScripts.size) },
        { key: 'Ausgeblendete Skripte', value: String(omittedScriptsCount) },
        { key: 'Gesamt-Skripte', value: String(workspace.scripts.length) },
      ],
      ruleStatus: 'warning',
      ruleNote: `Aus Gründen der Übersichtlichkeit zeigt das Gesamt-Diagramm ${selectedScripts.size} von ${workspace.scripts.length} Skripten (priorisiert nach Einstiegspunkten, Common Modules, hohem Aufwand und Aktionsanzahl).`,
    };
  }

  for (const m of Object.values(masterMeta)) {
    if (m.target) m.target = redactWs(m.target);
    if (m.expression) m.expression = redactWs(m.expression);
    if (m.ruleNote) m.ruleNote = redactWs(m.ruleNote);
    if (m.parameters) {
      m.parameters = m.parameters.map((p) => ({ key: p.key, value: redactWs(p.value) }));
    }
  }

  workspace.masterGenesysNodeMetaById = masterMeta;
  appendGenesysClassDefs(lines, classBuckets);
  return redactWs(lines.join('\n'));
}

function appendGenesysClassDefs(
  lines: string[],
  buckets: Record<string, string[]>
): void {
  lines.push('');
  lines.push('  classDef gcStart fill:#ff4f1f,stroke:#fdba74,stroke-width:2.5px,color:#ffffff;');
  lines.push('  classDef gcCommon fill:#4338ca,stroke:#a5b4fc,stroke-width:2px,color:#eef2ff;');
  lines.push('  classDef gcTask fill:#1e293b,stroke:#94a3b8,stroke-width:1.5px,color:#f8fafc;');
  lines.push('  classDef gcQueue fill:#0e7490,stroke:#67e8f9,stroke-width:2px,color:#ecfeff;');
  lines.push('  classDef gcBullseye fill:#9a3412,stroke:#fb923c,stroke-width:2.5px,color:#fff7ed;');
  lines.push('  classDef gcOracle fill:#581c87,stroke:#d8b4fe,stroke-width:2.5px,color:#faf5ff;');
  lines.push('  classDef gcFlixcheck fill:#065f46,stroke:#34d399,stroke-width:2.5px,color:#ecfdf5;');
  lines.push('  classDef gcAudio fill:#1d4ed8,stroke:#93c5fd,stroke-width:1.5px,color:#eff6ff;');
  lines.push('  classDef gcDecision fill:#334155,stroke:#cbd5e1,stroke-width:1.5px,color:#f8fafc;');
  lines.push('  classDef gcLoop fill:#78350f,stroke:#fbbf24,stroke-width:2.5px,color:#fffbeb;');
  lines.push('  classDef gcData fill:#0f766e,stroke:#5eead4,stroke-width:1.5px,color:#f0fdfa;');
  lines.push('  classDef gcTransfer fill:#374151,stroke:#9ca3af,stroke-width:1.5px,color:#f9fafb;');
  lines.push('  classDef gcDisconnect fill:#111827,stroke:#64748b,stroke-width:1.5px,color:#cbd5e1;');
  lines.push('  classDef gcBroken fill:#7f1d1d,stroke:#f87171,stroke-width:2.5px,color:#fef2f2;');
  lines.push('  classDef gcSchedule fill:#92400e,stroke:#fcd34d,stroke-width:2px,color:#fef3c7;');
  lines.push('  classDef gcInQueue fill:#155e75,stroke:#67e8f9,stroke-width:1.5px,color:#cffafe;');
  lines.push('  classDef gcPriority fill:#4c1d95,stroke:#c4b5fd,stroke-width:2px,color:#f5f3ff;');
  lines.push('  classDef gcCallback fill:#065f46,stroke:#6ee7b7,stroke-width:2px,color:#ecfdf5;');
  lines.push('  classDef gcEmergency fill:#991b1b,stroke:#fca5a5,stroke-width:2.5px,color:#fef2f2;');
  lines.push('  classDef gcDataTable fill:#1e3a8a,stroke:#93c5fd,stroke-width:2px,color:#eff6ff;');
  lines.push('  classDef gcSysVar fill:#1e293b,stroke:#38bdf8,stroke-width:1.5px,color:#e0f2fe;');
  lines.push('  classDef gcFallthrough fill:#451a03,stroke:#f59e0b,stroke-width:2px,stroke-dasharray: 5 5,color:#fef3c7;');

  for (const [cls, ids] of Object.entries(buckets)) {
    const uniq = Array.from(new Set(ids));
    if (uniq.length > 0) {
      lines.push(`  class ${uniq.join(',')} ${cls};`);
    }
  }
}

// ============================================================================
// SUBTASK HYDRATION (Real translated logic instead of empty placeholders)
// ============================================================================

function cloneStepsWithRefRemap(
  steps: MigrationStep[],
  remapRef: (refId: string) => string,
  idPrefix: string
): MigrationStep[] {
  return steps.map((s) => ({
    ...s,
    id: `${idPrefix}_${s.id}`,
    additionalFindings: s.additionalFindings ? s.additionalFindings.map((f) => ({ ...f })) : undefined,
    targetTaskRefId: s.targetTaskRefId ? remapRef(s.targetTaskRefId) : undefined,
    yesSteps: s.yesSteps ? cloneStepsWithRefRemap(s.yesSteps, remapRef, idPrefix) : undefined,
    noSteps: s.noSteps ? cloneStepsWithRefRemap(s.noSteps, remapRef, idPrefix) : undefined,
    openSteps: s.openSteps ? cloneStepsWithRefRemap(s.openSteps, remapRef, idPrefix) : undefined,
    closedSteps: s.closedSteps
      ? cloneStepsWithRefRemap(s.closedSteps, remapRef, idPrefix)
      : undefined,
    holidaySteps: s.holidaySteps
      ? cloneStepsWithRefRemap(s.holidaySteps, remapRef, idPrefix)
      : undefined,
    successSteps: s.successSteps
      ? cloneStepsWithRefRemap(s.successSteps, remapRef, idPrefix)
      : undefined,
    failureSteps: s.failureSteps
      ? cloneStepsWithRefRemap(s.failureSteps, remapRef, idPrefix)
      : undefined,
    timeoutSteps: s.timeoutSteps
      ? cloneStepsWithRefRemap(s.timeoutSteps, remapRef, idPrefix)
      : undefined,
    foundSteps: s.foundSteps ? cloneStepsWithRefRemap(s.foundSteps, remapRef, idPrefix) : undefined,
    notFoundSteps: s.notFoundSteps
      ? cloneStepsWithRefRemap(s.notFoundSteps, remapRef, idPrefix)
      : undefined,
    bodySteps: s.bodySteps ? cloneStepsWithRefRemap(s.bodySteps, remapRef, idPrefix) : undefined,
    defaultSteps: s.defaultSteps
      ? cloneStepsWithRefRemap(s.defaultSteps, remapRef, idPrefix)
      : undefined,
    cases: s.cases
      ? s.cases.map((c) => ({
          ...c,
          steps: cloneStepsWithRefRemap(c.steps, remapRef, idPrefix),
        }))
      : undefined,
  }));
}

/**
 * Generates domain-aware Reusable Task logic when a called Avaya sub-block (e.g. Menu,
 * MobilNummerEingeben, Check_Response) has no separate `.s` file loaded in the workspace.
 */
function buildDomainAwareFallbackSubtask(
  ref: { name: string; refId: string; originalTarget: string },
  hasFallbackTask: boolean,
  callerFlowVars: MigrationVariableDecl[] = [],
  compatibilityStubMode = false
): MigrationTaskGraph {
  const lower = ref.originalTarget.toLowerCase();

  // Phone / Mobile number input block (e.g. MobilNummerEingeben)
  if (/mobil|handy|nummer|phone|tel|eingab/i.test(lower)) {
    const mobileVar: MigrationVariableDecl = {
      name: 'mobileNumber',
      refName: 'Task.mobileNumber',
      originalName: 'mobileNumber',
      scope: 'task',
      isParticipantData: false,
      dataType: 'string',
      initialValue: '',
    };
    return {
      refId: ref.refId,
      name: ref.name,
      kind: 'subscript',
      originalTarget: ref.originalTarget,
      yamlComment: compatibilityStubMode
        ? `KOMPATIBILITAETS-STUB (OPT-IN): Baustein "${ref.originalTarget}" ohne .s-Quelldatei als Eingabe-Stub modelliert.`
        : `OFFENE MIGRATIONSFRAGE: Baustein "${ref.originalTarget}" hat keine geladene .s-Quelldatei — kein disconnect erfunden.`,
      taskVariables: [mobileVar],
      steps: [
        {
          id: `sub_${ref.refId}_col`,
          kind: 'collectInput',
          lineNumber: 0,
          avayaCommand: 'SUBTASK_COLLECT_MOBILE',
          label: `Collect Mobile Number (${ref.originalTarget})`,
          target: ref.originalTarget,
          targetSlug: ref.refId,
          ttsText: 'Bitte geben Sie Ihre Mobilfunknummer ein und bestaetigen Sie mit der Raute-Taste.',
          inputVarName: mobileVar.name,
          inputVarRef: mobileVar.refName,
          digitSpec: { mode: 'range', min: 8, max: 16 },
          noEntryTimeoutSec: 6,
          interDigitTimeoutSec: 3,
          terminatingCharacter: '#',
          noEntryTts: 'Es wurde keine Mobilfunknummer eingegeben.',
          noMatchTts: 'Die eingegebene Nummer ist ungueltig.',
          successSteps: [
            {
              id: `sub_${ref.refId}_chk`,
              kind: 'decision',
              lineNumber: 0,
              avayaCommand: 'VALIDATE_MOBILE',
              label: 'Validate Mobile Number Length',
              conditionLabel: 'MobileNumber_Valid',
              expression: 'Length(Task.mobileNumber) >= 8',
              yesSteps: [
                {
                  id: `sub_${ref.refId}_spd`,
                  kind: 'setParticipantData',
                  lineNumber: 0,
                  avayaCommand: 'STORE_MOBILE',
                  label: 'Store Mobile Number',
                  variableName: 'MobileNumber',
                  variableRef: 'Task.mobileNumber',
                  expressionValue: 'Task.mobileNumber',
                  isTerminal: false,
                },
              ],
              noSteps: [
                {
                  id: `sub_${ref.refId}_inv`,
                  kind: 'playAudio',
                  lineNumber: 0,
                  avayaCommand: 'INVALID_MOBILE_AUDIO',
                  label: 'Play Invalid Number Notice',
                  target: 'Ungueltige_Mobilnummer',
                  targetSlug: 'Ungueltige_Mobilnummer',
                  ttsText: 'Die eingegebene Mobilfunknummer ist zu kurz.',
                  isTerminal: false,
                },
              ],
              isTerminal: false,
            },
          ],
          failureSteps: hasFallbackTask
            ? [
                {
                  id: `sub_${ref.refId}_fb`,
                  kind: 'jumpToReusableTask',
                  lineNumber: 0,
                  avayaCommand: 'FALLBACK',
                  label: 'Fallback on Mobile Input Failure',
                  target: 'Fallback_Error_Task',
                  targetTaskRefId: 'Fallback_Error_Task',
                  isTerminal: true,
                },
              ]
            : compatibilityStubMode
            ? [
                {
                  id: `sub_${ref.refId}_disc`,
                  kind: 'disconnect',
                  lineNumber: 0,
                  avayaCommand: 'DISCONNECT',
                  label: `Disconnect (${ref.name} Input Failure)`,
                  target: `${ref.name}_Failure`,
                  yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Synthetisches disconnect bei Eingabefehler fuer "${ref.originalTarget}".`,
                  isTerminal: true,
                },
              ]
            : [
                {
                  id: `sub_${ref.refId}_fail_cm`,
                  kind: 'callCommonModule',
                  lineNumber: 0,
                  avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
                  label: `Common Module: ${ref.refId}_Failure_Module`,
                  target: `${ref.originalTarget}_Failure`,
                  targetSlug: `${ref.refId}_Failure_Module`,
                  yamlComment: `OFFENE MIGRATIONSFRAGE: Fehlerabschluss fuer "${ref.originalTarget}" klaeren (kein disconnect erfunden).`,
                  isTerminal: false,
                },
              ],
          isTerminal: false,
        },
      ],
    };
  }

  // Menu / IVR selection block (e.g. Menu)
  if (/menu|menue|auswahl|ivr/i.test(lower)) {
    const selVar: MigrationVariableDecl = {
      name: 'menuSelection',
      refName: 'Task.menuSelection',
      originalName: 'menuSelection',
      scope: 'task',
      isParticipantData: false,
      dataType: 'string',
      initialValue: '',
    };
    return {
      refId: ref.refId,
      name: ref.name,
      kind: 'subscript',
      originalTarget: ref.originalTarget,
      yamlComment: compatibilityStubMode
        ? `KOMPATIBILITAETS-STUB (OPT-IN): Menue-Baustein "${ref.originalTarget}" ohne .s-Quelldatei als Stub modelliert.`
        : `OFFENE MIGRATIONSFRAGE: Baustein "${ref.originalTarget}" hat keine geladene .s-Quelldatei — kein disconnect erfunden.`,
      taskVariables: [selVar],
      steps: [
        {
          id: `sub_${ref.refId}_col`,
          kind: 'collectInput',
          lineNumber: 0,
          avayaCommand: 'SUBTASK_MENU',
          label: `Menu Selection (${ref.originalTarget})`,
          target: ref.originalTarget,
          targetSlug: ref.refId,
          ttsText: `Bitte treffen Sie Ihre Auswahl fuer ${ref.originalTarget}.`,
          inputVarName: selVar.name,
          inputVarRef: selVar.refName,
          digitSpec: { mode: 'exact', exact: 1 },
          noEntryTimeoutSec: 5,
          interDigitTimeoutSec: 3,
          noEntryTts: 'Es wurde keine Auswahl getroffen.',
          noMatchTts: 'Diese Auswahl ist nicht verfuegbar.',
          successSteps: [
            {
              id: `sub_${ref.refId}_sw`,
              kind: 'switch',
              lineNumber: 0,
              avayaCommand: 'MENU_SWITCH',
              label: `Switch ${selVar.refName}`,
              variableName: selVar.name,
              variableRef: selVar.refName,
              expression: selVar.refName,
              cases: [
                {
                  value: '1',
                  label: 'Option_1',
                  steps: [
                    {
                      id: `sub_${ref.refId}_opt1`,
                      kind: 'setParticipantData',
                      lineNumber: 0,
                      avayaCommand: 'MENU_CHOICE_1',
                      label: 'Store Menu Choice 1',
                      variableName: 'MenuSelection',
                      variableRef: selVar.refName,
                      expressionValue: selVar.refName,
                      isTerminal: false,
                    },
                  ],
                },
              ],
              defaultSteps: [
                {
                  id: `sub_${ref.refId}_def`,
                  kind: 'playAudio',
                  lineNumber: 0,
                  avayaCommand: 'MENU_DEFAULT',
                  label: 'Play Menu Default Hint',
                  target: 'Menue_Hinweis',
                  targetSlug: 'Menue_Hinweis',
                  ttsText: 'Ihre Auswahl wird weiterverarbeitet.',
                  isTerminal: false,
                },
              ],
              isTerminal: false,
            },
          ],
          failureSteps: compatibilityStubMode
            ? [
                {
                  id: `sub_${ref.refId}_fail`,
                  kind: 'disconnect',
                  lineNumber: 0,
                  avayaCommand: 'MENU_TIMEOUT',
                  label: `Disconnect (${ref.name} Timeout)`,
                  target: `${ref.name}_Timeout`,
                  yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Synthetisches disconnect bei Menue-Timeout fuer "${ref.originalTarget}".`,
                  isTerminal: true,
                },
              ]
            : [
                {
                  id: `sub_${ref.refId}_fail_cm`,
                  kind: 'callCommonModule',
                  lineNumber: 0,
                  avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
                  label: `Common Module: ${ref.refId}_Timeout_Module`,
                  target: `${ref.originalTarget}_Timeout`,
                  targetSlug: `${ref.refId}_Timeout_Module`,
                  yamlComment: `OFFENE MIGRATIONSFRAGE: Timeout-Abschluss fuer "${ref.originalTarget}" klaeren (kein disconnect erfunden).`,
                  isTerminal: false,
                },
              ],
          isTerminal: false,
        },
      ],
    };
  }

  // Blacklist / VIP unloaded block (e.g. blacklist_vip):
  // - Strict honest default: NO invented Data Table Lookup or disconnect; delegate to Common Module with # OFFENE MIGRATIONSFRAGE
  // - Opt-in compatibilityStubMode = true: Data Table Lookup stub explicitly marked KOMPATIBILITAETS-STUB (OPT-IN)
  if (/blacklist|vip/i.test(lower)) {
    if (!compatibilityStubMode) {
      const modSlug = toArchySlug(ref.originalTarget, ref.refId);
      return {
        refId: ref.refId,
        name: ref.name,
        kind: 'subscript',
        originalTarget: ref.originalTarget,
        taskVariables: [],
        steps: [
          {
            id: `sub_${ref.refId}_cm`,
            kind: 'callCommonModule',
            lineNumber: 0,
            avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
            label: `Common Module: ${modSlug}`,
            target: ref.originalTarget,
            targetSlug: modSlug,
            yamlComment: 'OFFENE MIGRATIONSFRAGE: Legacy source for this module is not loaded.',
            isTerminal: false,
          },
        ],
      };
    }

    const tableName = `${toArchySlug(ref.originalTarget, 'Blacklist')}_Table`;
    return {
      refId: ref.refId,
      name: ref.name,
      kind: 'subscript',
      originalTarget: ref.originalTarget,
      yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Baustein "${ref.originalTarget}" ohne .s-Quelldatei als Data Table Lookup (${tableName}) modelliert.`,
      taskVariables: [],
      steps: [
        {
          id: `sub_${ref.refId}_dt`,
          kind: 'callDataTableLookup',
          lineNumber: 0,
          avayaCommand: 'SUBTASK_BLACKLIST_LOOKUP',
          label: `Blacklist Lookup (${tableName})`,
          target: tableName,
          targetSlug: tableName,
          dataTableKey: 'Call.Ani',
          dataActionOutputs: [
            {
              field: 'isListed',
              targetVarName: 'Caller_Blacklist_Flag_cv',
              targetVarRef: 'Flow.Caller_Blacklist_Flag_cv',
              dataType: 'string',
            },
          ],
          yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Tabellenname "${tableName}" und Rueckgabespalte fuer "${ref.originalTarget}" in Genesys pruefen.`,
          foundSteps: [
            {
              id: `sub_${ref.refId}_flag1`,
              kind: 'updateData',
              lineNumber: 0,
              avayaCommand: 'BLACKLIST_HIT',
              label: 'Set Flow.Caller_Blacklist_Flag_cv = "1"',
              variableName: 'Caller_Blacklist_Flag_cv',
              variableRef: 'Flow.Caller_Blacklist_Flag_cv',
              variableDataType: 'string',
              literalValue: '1',
              isTerminal: false,
            },
            {
              id: `sub_${ref.refId}_disc`,
              kind: 'disconnect',
              lineNumber: 0,
              avayaCommand: 'BLACKLIST_DISCONNECT',
              label: 'Disconnect (Blacklist Treffer)',
              target: 'Blacklist_Blocked',
              isTerminal: true,
            },
          ],
          notFoundSteps: [
            {
              id: `sub_${ref.refId}_flag0`,
              kind: 'updateData',
              lineNumber: 0,
              avayaCommand: 'BLACKLIST_MISS',
              label: 'Set Flow.Caller_Blacklist_Flag_cv = "0"',
              variableName: 'Caller_Blacklist_Flag_cv',
              variableRef: 'Flow.Caller_Blacklist_Flag_cv',
              variableDataType: 'string',
              literalValue: '0',
              isTerminal: false,
            },
          ],
          isTerminal: false,
        },
      ],
    };
  }

  // Response / Validation unloaded block (e.g. CHECK_RESPONSE) — directly uses Flow variable (NO Task duplicate, NO getParticipantData!)
  if (/response|check_?resp|validat/i.test(lower)) {
    const existingRespFlowVar =
      callerFlowVars.find((v) => v.name.toLowerCase() === 'hdx_resp_cv') ||
      callerFlowVars.find((v) => /(?:^|_)resp(?:onse)?(?:_cv)?$/i.test(v.name));
    const respVarName = existingRespFlowVar?.name || 'HDX_Resp_cv';
    const respVarRef = `Flow.${respVarName}`;

    const errorFallbackStep: MigrationStep = hasFallbackTask
      ? {
          id: `sub_${ref.refId}_fb`,
          kind: 'jumpToReusableTask',
          lineNumber: 0,
          avayaCommand: 'RESPONSE_FALLBACK',
          label: 'Fallback bei Fehler-Response',
          target: 'Fallback_Error_Task',
          targetTaskRefId: 'Fallback_Error_Task',
          isTerminal: true,
        }
      : compatibilityStubMode
      ? {
          id: `sub_${ref.refId}_disc`,
          kind: 'disconnect',
          lineNumber: 0,
          avayaCommand: 'RESPONSE_DISCONNECT',
          label: `Disconnect (${ref.name}_Error)`,
          target: `${ref.name}_Error`,
          yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Synthetisches disconnect bei FAILED-Response in "${ref.originalTarget}".`,
          isTerminal: true,
        }
      : {
          id: `sub_${ref.refId}_err_cm`,
          kind: 'callCommonModule',
          lineNumber: 0,
          avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
          label: `Common Module: ${ref.refId}_Error_Module`,
          target: `${ref.originalTarget}_Error`,
          targetSlug: `${ref.refId}_Error_Module`,
          yamlComment: `OFFENE MIGRATIONSFRAGE: Fehlerpfad bei FAILED-Response in "${ref.originalTarget}" klaeren (kein disconnect erfunden).`,
          isTerminal: false,
        };

    const defaultFallbackStep: MigrationStep = hasFallbackTask
      ? {
          ...errorFallbackStep,
          id: `sub_${ref.refId}_def_err`,
          label: `Fallback (${ref.name}_Default)`,
        }
      : compatibilityStubMode
      ? {
          id: `sub_${ref.refId}_def_disc`,
          kind: 'disconnect',
          lineNumber: 0,
          avayaCommand: 'RESPONSE_DEFAULT_DISCONNECT',
          label: `Disconnect (${ref.name}_Default)`,
          target: `${ref.name}_Default`,
          yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Synthetisches disconnect im Default-Pfad von "${ref.originalTarget}".`,
          isTerminal: true,
        }
      : {
          id: `sub_${ref.refId}_def_cm`,
          kind: 'callCommonModule',
          lineNumber: 0,
          avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
          label: `Common Module: ${ref.refId}_Default_Module`,
          target: `${ref.originalTarget}_Default`,
          targetSlug: `${ref.refId}_Default_Module`,
          yamlComment: `OFFENE MIGRATIONSFRAGE: Default-Verhalten von "${ref.originalTarget}" klaeren (kein disconnect erfunden).`,
          isTerminal: false,
        };

    return {
      refId: ref.refId,
      name: ref.name,
      kind: 'subscript',
      originalTarget: ref.originalTarget,
      yamlComment: `OFFENE MIGRATIONSFRAGE: Baustein "${ref.originalTarget}" ohne .s-Quelldatei — wertet die globale Response-Variable direkt aus.`,
      taskVariables: [],
      steps: [
        {
          id: `sub_${ref.refId}_sw`,
          kind: 'switch',
          lineNumber: 0,
          avayaCommand: 'CHECK_RESPONSE_SWITCH',
          label: `Switch ${respVarName}`,
          target: respVarName,
          variableName: respVarName,
          variableRef: respVarRef,
          expression: respVarRef,
          yamlComment: `OFFENE MIGRATIONSFRAGE: ${respVarRef} muss aus vorgeschaltetem Modul, Lookup oder externer Integration befuellt werden.`,
          migrationAnnotations: [
            {
              findingCode: 'SWITCH_WITHOUT_SOURCE',
              prefix: 'OFFENE MIGRATIONSFRAGE',
              lines: [
                `OFFENE MIGRATIONSFRAGE: ${respVarRef} muss aus vorgeschaltetem Modul, Lookup oder externer Integration befuellt werden.`,
              ],
              mode: compatibilityStubMode ? 'stub' : 'strict',
            },
          ],
          provenanceFinding: {
            severity: 'WARN',
            code: 'SWITCH_WITHOUT_SOURCE',
            variableName: respVarName,
            message: `Ungeklärt: ${respVarRef} wird in "${ref.originalTarget}" ausgewertet und muss vorab durch ein Modul, Lookup oder eine externe Integration befüllt werden.`,
          },
          cases: [
            {
              value: 'SUCCESS',
              label: 'Response_SUCCESS',
              steps: [
                {
                  id: `sub_${ref.refId}_ok`,
                  kind: 'callCommonModule',
                  lineNumber: 0,
                  avayaCommand: 'RESPONSE_OK_ROUTE',
                  label: `Call CommonModule ${ref.refId}_Success_Module`,
                  target: `${ref.refId}_Success_Module`,
                  targetSlug: `${ref.refId}_Success_Module`,
                  yamlComment: `OFFENE MIGRATIONSFRAGE: Ziel-Routing bei SUCCESS konkretisieren.`,
                  isTerminal: false,
                },
              ],
            },
            {
              value: 'FAILED',
              label: 'Response_FAILED',
              steps: [errorFallbackStep],
            },
          ],
          defaultSteps: [defaultFallbackStep],
          isTerminal: false,
        },
      ],
    };
  }

  // Generic unloaded internal Avaya building block — NEVER diagnosis-only setParticipantData!
  const modSlug = toArchySlug(ref.originalTarget, ref.refId);
  return {
    refId: ref.refId,
    name: ref.name,
    kind: 'subscript',
    originalTarget: ref.originalTarget,
    taskVariables: [],
    steps: [
      {
        id: `sub_${ref.refId}_cm`,
        kind: 'callCommonModule',
        lineNumber: 0,
        avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
        label: `Common Module: ${modSlug}`,
        target: ref.originalTarget,
        targetSlug: modSlug,
        yamlComment: 'OFFENE MIGRATIONSFRAGE: Legacy source for this module is not loaded.',
        isTerminal: false,
      },
    ],
  };
}

/**
 * Hydrates local Reusable Tasks referenced by `callTask`:
 * - If the target `.s` script is loaded in the workspace, embeds its REAL translated graph logic!
 * - Otherwise, builds a structured, commented Reusable Task (never dummy checkResult or diagnosis-only trace).
 * Returns the list of unloaded subflow names so FlowIR records MISSING_SUBFLOW_SOURCE findings transparently.
 */
function hydrateLocalSubscriptTasks(
  callerGraph: MigrationFlowGraph,
  localSubscriptRefs: Array<{ name: string; refId: string; originalTarget: string; targetKey: string }>,
  allGraphsByKey: Map<string, MigrationFlowGraph>,
  compatibilityStubMode = false
): string[] {
  const missingSubflows: string[] = [];
  const existingTaskIds = new Set(callerGraph.tasks.map((t) => t.refId));
  const existingFlowVarKeys = new Set(callerGraph.flowVariables.map((v) => v.name.toLowerCase()));
  let ensureFallback = existingTaskIds.has('Fallback_Error_Task');

  const collectDirectTaskRefs = (list: MigrationStep[], out: Set<string>) => {
    for (const st of list) {
      if ((st.kind === 'callTask' || st.kind === 'jumpToReusableTask') && st.targetTaskRefId) {
        out.add(st.targetTaskRefId);
      }
      if (st.yesSteps) collectDirectTaskRefs(st.yesSteps, out);
      if (st.noSteps) collectDirectTaskRefs(st.noSteps, out);
      if (st.openSteps) collectDirectTaskRefs(st.openSteps, out);
      if (st.closedSteps) collectDirectTaskRefs(st.closedSteps, out);
      if (st.holidaySteps) collectDirectTaskRefs(st.holidaySteps, out);
      if (st.successSteps) collectDirectTaskRefs(st.successSteps, out);
      if (st.failureSteps) collectDirectTaskRefs(st.failureSteps, out);
      if (st.timeoutSteps) collectDirectTaskRefs(st.timeoutSteps, out);
      if (st.foundSteps) collectDirectTaskRefs(st.foundSteps, out);
      if (st.notFoundSteps) collectDirectTaskRefs(st.notFoundSteps, out);
      if (st.bodySteps) collectDirectTaskRefs(st.bodySteps, out);
      if (st.defaultSteps) collectDirectTaskRefs(st.defaultSteps, out);
      if (st.cases) st.cases.forEach((c) => collectDirectTaskRefs(c.steps, out));
    }
  };

  const computeReachableTaskRefs = (): Set<string> => {
    const reachable = new Set<string>([callerGraph.entryTaskRefId]);
    const queue: string[] = [callerGraph.entryTaskRefId];
    const byRef = new Map<string, MigrationTaskGraph>(callerGraph.tasks.map((t) => [t.refId, t]));
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const task = byRef.get(cur);
      if (!task) continue;
      const refs = new Set<string>();
      collectDirectTaskRefs(task.steps, refs);
      for (const r of refs) {
        if (!reachable.has(r)) {
          reachable.add(r);
          queue.push(r);
        }
      }
    }
    return reachable;
  };

  const refById = new Map(localSubscriptRefs.map((r) => [r.refId, r]));
  const processedSubRefs = new Set<string>();

  // Hydrate ONLY subtasks that are actually reachable from entryTaskRefId (iteratively for nested calls)
  for (let round = 0; round < 6; round += 1) {
    const reachableNow = computeReachableTaskRefs();
    let hydratedAny = false;

    for (const refId of reachableNow) {
      if (existingTaskIds.has(refId) || processedSubRefs.has(refId)) continue;
      const ref = refById.get(refId);
      if (!ref) continue;
      processedSubRefs.add(refId);
      hydratedAny = true;

      const loadedTarget = allGraphsByKey.get(ref.targetKey);

      if (loadedTarget && loadedTarget.scriptKey !== callerGraph.scriptKey) {
        // Merge any flow variables required by the embedded sub-script
        for (const fv of loadedTarget.flowVariables) {
          if (fv.name === 'avayaOriginScript') continue;
          if (!existingFlowVarKeys.has(fv.name.toLowerCase())) {
            existingFlowVarKeys.add(fv.name.toLowerCase());
            callerGraph.flowVariables.push({ ...fv });
          }
        }

        // Build remap table for any secondary section tasks inside the loaded sub-script
        const remapMap = new Map<string, string>();
        const secondaryTasksToAdd: MigrationTaskGraph[] = [];
        for (const subT of loadedTarget.tasks) {
          if (subT.refId === loadedTarget.entryTaskRefId) {
            remapMap.set(subT.refId, ref.refId);
          } else if (subT.refId === 'Fallback_Error_Task') {
            remapMap.set('Fallback_Error_Task', 'Fallback_Error_Task');
            ensureFallback = true;
          } else {
            const prefixedRef = toArchySlug(`${ref.refId}_${subT.refId}`, `${ref.refId}_Sec`);
            remapMap.set(subT.refId, prefixedRef);
            secondaryTasksToAdd.push(subT);
          }
        }

        const remapRef = (r: string) => remapMap.get(r) || r;
        const entrySub =
          loadedTarget.tasks.find((t) => t.refId === loadedTarget.entryTaskRefId) ||
          loadedTarget.tasks[0];

        if (entrySub) {
          const safeSteps = cloneStepsWithRefRemap(entrySub.steps, remapRef, `sub_${ref.refId}`);
          const sanitizeNestedCalls = (list: MigrationStep[]) => {
            for (const st of list) {
              if (st.kind === 'callTask' && st.targetTaskRefId) {
                const mapped = remapRef(st.targetTaskRefId);
                if (
                  !existingTaskIds.has(mapped) &&
                  mapped !== ref.refId &&
                  !Array.from(remapMap.values()).includes(mapped) &&
                  !refById.has(mapped)
                ) {
                  st.kind = 'callCommonModule';
                  st.targetSlug = toArchySlug(st.target || mapped, 'CommonModule');
                  st.targetTaskRefId = undefined;
                }
              }
              if (st.yesSteps) sanitizeNestedCalls(st.yesSteps);
              if (st.noSteps) sanitizeNestedCalls(st.noSteps);
              if (st.openSteps) sanitizeNestedCalls(st.openSteps);
              if (st.closedSteps) sanitizeNestedCalls(st.closedSteps);
              if (st.holidaySteps) sanitizeNestedCalls(st.holidaySteps);
              if (st.successSteps) sanitizeNestedCalls(st.successSteps);
              if (st.failureSteps) sanitizeNestedCalls(st.failureSteps);
              if (st.timeoutSteps) sanitizeNestedCalls(st.timeoutSteps);
              if (st.foundSteps) sanitizeNestedCalls(st.foundSteps);
              if (st.notFoundSteps) sanitizeNestedCalls(st.notFoundSteps);
              if (st.bodySteps) sanitizeNestedCalls(st.bodySteps);
              if (st.defaultSteps) sanitizeNestedCalls(st.defaultSteps);
              if (st.cases) st.cases.forEach((c) => sanitizeNestedCalls(c.steps));
            }
          };
          sanitizeNestedCalls(safeSteps);

          callerGraph.tasks.push({
            refId: ref.refId,
            name: ref.name,
            kind: 'subscript',
            originalTarget: ref.originalTarget,
            taskVariables: entrySub.taskVariables.map((v) => ({ ...v })),
            steps: safeSteps,
          });
          existingTaskIds.add(ref.refId);

          for (const secT of secondaryTasksToAdd) {
            const newRef = remapRef(secT.refId);
            if (existingTaskIds.has(newRef)) continue;
            const secSteps = cloneStepsWithRefRemap(secT.steps, remapRef, `sub_${newRef}`);
            sanitizeNestedCalls(secSteps);
            callerGraph.tasks.push({
              refId: newRef,
              name: newRef,
              kind: 'section',
              originalTarget: secT.originalTarget,
              taskVariables: secT.taskVariables.map((v) => ({ ...v })),
              steps: secSteps,
            });
            existingTaskIds.add(newRef);
          }
          continue;
        }
      }

      // Subscript not loaded in workspace -> domain-aware Reusable Task + transparent MISSING_SUBFLOW_SOURCE finding
      missingSubflows.push(ref.originalTarget);
      const fallbackSubtask = buildDomainAwareFallbackSubtask(
        ref,
        ensureFallback,
        callerGraph.flowVariables,
        compatibilityStubMode
      );
      // Ensure Flow.Caller_Blacklist_Flag_cv is declared ONLY when compatibilityStubMode synthesized its Blacklist Data Table Lookup
      if (
        compatibilityStubMode &&
        /blacklist|vip/i.test(ref.originalTarget) &&
        !existingFlowVarKeys.has('caller_blacklist_flag_cv')
      ) {
        existingFlowVarKeys.add('caller_blacklist_flag_cv');
        callerGraph.flowVariables.push({
          name: 'Caller_Blacklist_Flag_cv',
          refName: 'Flow.Caller_Blacklist_Flag_cv',
          originalName: 'Caller_Blacklist_Flag_cv',
          scope: 'flow',
          isParticipantData: true,
          dataType: 'string',
          initialValue: '',
        });
      }
      // Ensure Flow.HDX_Resp_cv is declared on flow if a CHECK_RESPONSE subtask reads it directly
      if (/check|response|valid/i.test(ref.originalTarget)) {
        const respSwitch = fallbackSubtask.steps.find((s) => s.kind === 'switch');
        const respName = respSwitch?.variableName || 'HDX_Resp_cv';
        if (!existingFlowVarKeys.has(respName.toLowerCase())) {
          existingFlowVarKeys.add(respName.toLowerCase());
          callerGraph.flowVariables.push({
            name: respName,
            refName: `Flow.${respName}`,
            originalName: respName,
            scope: 'flow',
            isParticipantData: true,
            dataType: 'string',
            initialValue: '',
          });
        }
      }
      callerGraph.tasks.push(fallbackSubtask);
      existingTaskIds.add(ref.refId);
    }

    if (!hydratedAny) break;
  }

  if (ensureFallback && !existingTaskIds.has('Fallback_Error_Task')) {
    callerGraph.tasks.push({
      refId: 'Fallback_Error_Task',
      name: 'Fallback_Error_Task',
      kind: 'fallback',
      originalTarget: 'System Fallback',
      taskVariables: [],
      steps: [
        {
          id: 'fb_hydrated_aud',
          kind: 'playAudio',
          lineNumber: 0,
          avayaCommand: 'FALLBACK_AUDIO',
          label: 'Fallback Hinweis-Ansage',
          target: 'Technischer_Hinweis',
          targetSlug: 'Technischer_Hinweis',
          ttsText: 'Entschuldigung, aktuell liegt eine technische Stoerung vor. Bitte versuchen Sie es spaeter erneut.',
          isTerminal: false,
        },
        {
          id: 'fb_hydrated_disc',
          kind: 'disconnect',
          lineNumber: 0,
          avayaCommand: 'FALLBACK_DISCONNECT',
          label: 'Disconnect (Fallback Error)',
          target: 'Fallback_Error',
          isTerminal: true,
        },
      ],
    });
    existingTaskIds.add('Fallback_Error_Task');
  }

  // Final Cross-Reference Safety Net: guarantee 0 UNRESOLVED_TASK_REF across every surviving task
  const sanitizeDanglingTaskRefs = (list: MigrationStep[]): MigrationStep[] => {
    const out: MigrationStep[] = [];
    for (const st of list) {
      if (
        (st.kind === 'jumpToReusableTask' || st.kind === 'callTask') &&
        st.targetTaskRefId &&
        !existingTaskIds.has(st.targetTaskRefId)
      ) {
        // Check if stripping Section_ prefix matches an existing task (e.g. Section_CHECK_RESPONSE -> CHECK_RESPONSE)
        const stripped = st.targetTaskRefId.replace(/^Section_/i, '');
        if (stripped && existingTaskIds.has(stripped)) {
          out.push({
            ...st,
            kind: 'callTask',
            targetTaskRefId: stripped,
            targetSlug: stripped,
            isTerminal: false,
          });
          continue;
        }
        // Unresolvable dangling ref: never invent disconnect in strict default mode
        if (out.length === 0) {
          if (compatibilityStubMode) {
            out.push({
              id: `${st.id}_safe_disc`,
              kind: 'disconnect',
              lineNumber: st.lineNumber,
              avayaCommand: 'UNRESOLVED_REF_CLEANUP',
              label: `Disconnect (${st.target || 'Unresolved'})`,
              yamlComment: `KOMPATIBILITAETS-STUB (OPT-IN): Urspruenglicher Sprung auf "${st.targetTaskRefId}" hatte kein gueltiges Ziel und wurde bereinigt.`,
              isTerminal: true,
            });
          } else {
            const modSlug = toArchySlug(st.target || st.targetTaskRefId, 'Unresolved_Module');
            out.push({
              id: `${st.id}_safe_cm`,
              kind: 'callCommonModule',
              lineNumber: st.lineNumber,
              avayaCommand: 'UNLOADED_SUBFLOW_MODULE',
              label: `Common Module: ${modSlug}`,
              target: st.target || st.targetTaskRefId,
              targetSlug: modSlug,
              yamlComment: `OFFENE MIGRATIONSFRAGE: Urspruenglicher Sprung auf "${st.targetTaskRefId}" hatte kein gueltiges lokales Ziel — als Common Module "${modSlug}" erhalten (kein disconnect erfunden).`,
              isTerminal: false,
            });
          }
        }
        continue;
      }
      const copy: MigrationStep = { ...st };
      if (copy.yesSteps) copy.yesSteps = sanitizeDanglingTaskRefs(copy.yesSteps);
      if (copy.noSteps) copy.noSteps = sanitizeDanglingTaskRefs(copy.noSteps);
      if (copy.openSteps) copy.openSteps = sanitizeDanglingTaskRefs(copy.openSteps);
      if (copy.closedSteps) copy.closedSteps = sanitizeDanglingTaskRefs(copy.closedSteps);
      if (copy.holidaySteps) copy.holidaySteps = sanitizeDanglingTaskRefs(copy.holidaySteps);
      if (copy.successSteps) copy.successSteps = sanitizeDanglingTaskRefs(copy.successSteps);
      if (copy.failureSteps) copy.failureSteps = sanitizeDanglingTaskRefs(copy.failureSteps);
      if (copy.timeoutSteps) copy.timeoutSteps = sanitizeDanglingTaskRefs(copy.timeoutSteps);
      if (copy.foundSteps) copy.foundSteps = sanitizeDanglingTaskRefs(copy.foundSteps);
      if (copy.notFoundSteps) copy.notFoundSteps = sanitizeDanglingTaskRefs(copy.notFoundSteps);
      if (copy.bodySteps) copy.bodySteps = sanitizeDanglingTaskRefs(copy.bodySteps);
      if (copy.defaultSteps) copy.defaultSteps = sanitizeDanglingTaskRefs(copy.defaultSteps);
      if (copy.cases) {
        copy.cases = copy.cases.map((c) => ({ ...c, steps: sanitizeDanglingTaskRefs(c.steps) }));
      }
      out.push(copy);
    }
    return out;
  };

  for (const t of callerGraph.tasks) {
    t.steps = sanitizeDanglingTaskRefs(t.steps);
  }

  // Final Reachable-Task GC (BFS from entryTaskRefId): removes any uncalled BESETZT / GET_SCHALTER / orphan Section / unused Fallback_Error_Task
  const finalReachable = computeReachableTaskRefs();
  callerGraph.diagnostics.prunedUnreachableTasks =
    callerGraph.diagnostics.prunedUnreachableTasks || [];
  const recordedPruned = new Set(
    callerGraph.diagnostics.prunedUnreachableTasks.map((p) => p.refId)
  );
  const prunedInOrder: Array<{ refId: string; originalTarget: string; reason: string }> = [];
  for (let i = callerGraph.tasks.length - 1; i >= 0; i -= 1) {
    const t = callerGraph.tasks[i];
    if (t.refId !== callerGraph.entryTaskRefId && !finalReachable.has(t.refId)) {
      if (!recordedPruned.has(t.refId)) {
        recordedPruned.add(t.refId);
        prunedInOrder.unshift({
          refId: t.refId,
          originalTarget: t.originalTarget || t.name || t.refId,
          reason: 'Nicht von Main_Task aus erreichbar nach Hydration und Dead-Path-Bereinigung',
        });
      }
      callerGraph.tasks.splice(i, 1);
    }
  }
  callerGraph.diagnostics.prunedUnreachableTasks.push(...prunedInOrder);

  callerGraph.flowVariables.sort((a, b) => a.name.localeCompare(b.name));
  return missingSubflows;
}

// ============================================================================
// PASS 2 SEMANTIC AUDITS: Evidence-Based Terminality & Parallel Holiday Logic
// ============================================================================

function appendStepYamlComment(step: MigrationStep, comment: string): void {
  const clean = comment.trim();
  if (!clean) return;
  const existing = (step.yamlComment || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!existing.includes(clean)) {
    existing.push(clean);
    step.yamlComment = existing.join('\n');
  }
}

function appendStepAnnotation(
  step: MigrationStep,
  findingCode: StepProvenanceFinding['code'],
  prefix: StepMigrationAnnotation['prefix'],
  lines: string[],
  mode: 'strict' | 'stub' | 'resolved'
): void {
  const cleaned = lines.map((l) => l.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  step.migrationAnnotations = step.migrationAnnotations || [];
  const dup = step.migrationAnnotations.some(
    (a) =>
      a.findingCode === findingCode &&
      a.prefix === prefix &&
      a.lines.join('\n') === cleaned.join('\n')
  );
  if (!dup) {
    step.migrationAnnotations.push({ findingCode, prefix, lines: cleaned, mode });
  }
}

function appendStepFinding(step: MigrationStep, finding: StepProvenanceFinding): void {
  if (!step.provenanceFinding) {
    step.provenanceFinding = finding;
    return;
  }
  if (
    step.provenanceFinding.code === finding.code &&
    step.provenanceFinding.variableName === finding.variableName &&
    step.provenanceFinding.message === finding.message
  ) {
    return;
  }
  step.additionalFindings = step.additionalFindings || [];
  const dup = step.additionalFindings.some(
    (f) =>
      f.code === finding.code &&
      f.variableName === finding.variableName &&
      f.message === finding.message
  );
  if (!dup) {
    step.additionalFindings.push(finding);
  }
}

function isStepListProvablyTerminal(
  steps: MigrationStep[],
  provenTerminalTaskRefs: Set<string>
): boolean {
  if (steps.length === 0) return false;
  const last = steps[steps.length - 1];
  if (last.isTerminal) return true;
  if (
    (last.kind === 'callTask' || last.kind === 'jumpToReusableTask') &&
    last.targetTaskRefId &&
    provenTerminalTaskRefs.has(last.targetTaskRefId)
  ) {
    return true;
  }
  if (last.kind === 'decision') {
    return (
      isStepListProvablyTerminal(last.yesSteps || [], provenTerminalTaskRefs) &&
      isStepListProvablyTerminal(last.noSteps || [], provenTerminalTaskRefs)
    );
  }
  if (last.kind === 'evaluateScheduleGroup') {
    return (
      isStepListProvablyTerminal(last.openSteps || [], provenTerminalTaskRefs) &&
      isStepListProvablyTerminal(last.closedSteps || [], provenTerminalTaskRefs) &&
      isStepListProvablyTerminal(last.holidaySteps || [], provenTerminalTaskRefs)
    );
  }
  if (last.kind === 'collectInput') {
    return (
      isStepListProvablyTerminal(last.successSteps || [], provenTerminalTaskRefs) &&
      isStepListProvablyTerminal(last.failureSteps || [], provenTerminalTaskRefs)
    );
  }
  if (last.kind === 'callDataAction') {
    return (
      isStepListProvablyTerminal(last.successSteps || [], provenTerminalTaskRefs) &&
      isStepListProvablyTerminal(last.failureSteps || [], provenTerminalTaskRefs) &&
      isStepListProvablyTerminal(last.timeoutSteps || [], provenTerminalTaskRefs)
    );
  }
  if (last.kind === 'switch') {
    const cases = last.cases || [];
    return (
      cases.length > 0 &&
      cases.every((c) => isStepListProvablyTerminal(c.steps, provenTerminalTaskRefs)) &&
      isStepListProvablyTerminal(last.defaultSteps || [], provenTerminalTaskRefs)
    );
  }
  return false;
}

/**
 * Evidence-based branch fallthrough check after Pass 2 hydration:
 * - Never invents a `disconnect` when a subtask / CommonModule branch is not provably terminal.
 * - Only treats a `callTask` as terminal if the target task is loaded from real Avaya source
 *   (not an unloaded fallback stub) and all of its paths terminate cleanly.
 * - Otherwise preserves the honest fallthrough and emits POTENTIAL_BRANCH_FALLTHROUGH + YAML comment.
 */
function auditBranchFallthroughsAndTerminality(
  graph: MigrationFlowGraph,
  missingSubflows: string[],
  warnings: MigrationGraphWarning[]
): void {
  const missingLower = new Set(missingSubflows.map((m) => m.toLowerCase()));

  const isUnloadedFallbackTask = (task: MigrationTaskGraph): boolean => {
    if (task.originalTarget && missingLower.has(task.originalTarget.toLowerCase())) {
      return true;
    }
    if (
      task.steps.some(
        (s) =>
          s.avayaCommand === 'UNLOADED_SUBFLOW_MODULE' ||
          s.avayaCommand === 'CHECK_RESPONSE_SWITCH' ||
          s.avayaCommand === 'SUBTASK_BLACKLIST_LOOKUP'
      )
    ) {
      return true;
    }
    return false;
  };

  // Fixed-point computation of tasks whose terminality is strictly proven by loaded Avaya source
  const provenTerminalTasks = new Set<string>();
  for (let iter = 0; iter < 6; iter += 1) {
    let changed = false;
    for (const task of graph.tasks) {
      if (provenTerminalTasks.has(task.refId)) continue;
      if (isUnloadedFallbackTask(task)) continue;
      if (
        isStepListTerminal(task.steps) ||
        isStepListProvablyTerminal(task.steps, provenTerminalTasks)
      ) {
        provenTerminalTasks.add(task.refId);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const summarizeNextMainPath = (followingSteps: MigrationStep[]): string => {
    const labels = followingSteps
      .slice(0, 3)
      .map((s) => s.target || s.targetTaskRefId || s.label || s.kind)
      .filter(Boolean);
    if (followingSteps.length > 3) {
      labels.push('...');
    }
    return labels.join(' -> ') || 'nachfolgender Hauptpfad';
  };

  const inspectBranchForFallthrough = (
    branchSteps: MigrationStep[] | undefined,
    branchLabel: string,
    parentStep: MigrationStep,
    followingSteps: MigrationStep[]
  ) => {
    if (!branchSteps || branchSteps.length === 0) return;
    const lastStep = branchSteps[branchSteps.length - 1];
    if (isStepListProvablyTerminal(branchSteps, provenTerminalTasks)) {
      return;
    }

    if (lastStep.kind === 'callTask' || lastStep.kind === 'callCommonModule') {
      const targetName =
        lastStep.targetTaskRefId || lastStep.targetSlug || lastStep.target || 'Subtask';
      const nextPreview = summarizeNextMainPath(followingSteps);
      const isTaskUnloaded =
        lastStep.kind === 'callTask' &&
        lastStep.targetTaskRefId &&
        graph.tasks.some(
          (t) => t.refId === lastStep.targetTaskRefId && isUnloadedFallbackTask(t)
        );
      const reasonDetail =
        lastStep.kind === 'callCommonModule'
          ? `Common Module "${targetName}" endet nicht automatisch terminal`
          : isTaskUnloaded
          ? `Ziel-Task "${targetName}" hat keine geladene Avaya-Quelldatei (Terminalitaet nicht belegt)`
          : `Ziel-Task "${targetName}" hat im Avaya-Bestand keinen durchgehend terminalen Abschluss`;

      const lineNum = lastStep.lineNumber || parentStep.lineNumber || 1;
      const fallthroughComment = `OFFENE MIGRATIONSFRAGE: Zweig (${branchLabel}) ruft "${targetName}" auf, aber ${reasonDetail} — Hauptpfad (${nextPreview}) laeuft danach weiter. Kein disconnect erfunden; bitte pruefen, ob dieser Zweig terminal enden soll.`;
      appendStepYamlComment(lastStep, fallthroughComment);
      appendStepAnnotation(
        lastStep,
        'POTENTIAL_BRANCH_FALLTHROUGH',
        'OFFENE MIGRATIONSFRAGE',
        [fallthroughComment],
        graph.diagnostics.compatibilityStubMode ? 'stub' : 'strict'
      );
      appendStepFinding(lastStep, {
        severity: 'WARN',
        code: 'POTENTIAL_BRANCH_FALLTHROUGH',
        message: `Möglicher Fallthrough nach "${targetName}" im Zweig "${branchLabel}" (Zeile ${lineNum}): ${reasonDetail}. Danach läuft der Hauptpfad (${nextPreview}) weiter — kein disconnect erfunden, bitte fachlich prüfen.`,
      });
      warnings.push({
        code: 'POTENTIAL_BRANCH_FALLTHROUGH',
        severity: 'warning',
        lineNumber: lineNum,
        message: `Zeile ${lineNum}: Möglicher Fallthrough nach "${targetName}" (${reasonDetail}) — Hauptpfad (${nextPreview}) läuft danach weiter. Kein disconnect erfunden.`,
      });
    }
  };

  const inspectStepList = (steps: MigrationStep[], inheritedFollowing: MigrationStep[]) => {
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const following = [...steps.slice(i + 1), ...inheritedFollowing];
      const hasMainContinuation = following.length > 0;

      if (step.kind === 'decision') {
        if (hasMainContinuation) {
          inspectBranchForFallthrough(step.yesSteps, 'yes', step, following);
          inspectBranchForFallthrough(step.noSteps, 'no', step, following);
        }
        if (step.yesSteps) inspectStepList(step.yesSteps, following);
        if (step.noSteps) inspectStepList(step.noSteps, following);
      } else if (step.kind === 'switch') {
        for (const c of step.cases || []) {
          if (hasMainContinuation) {
            inspectBranchForFallthrough(c.steps, `case ${c.value}`, step, following);
          }
          inspectStepList(c.steps, following);
        }
        if (step.defaultSteps) {
          if (hasMainContinuation) {
            inspectBranchForFallthrough(step.defaultSteps, 'default', step, following);
          }
          inspectStepList(step.defaultSteps, following);
        }
      } else if (step.kind === 'evaluateScheduleGroup') {
        // Audit closed and holiday branches when main-path continuation follows;
        // openSteps intentionally continue into the main routing sequence.
        if (hasMainContinuation) {
          inspectBranchForFallthrough(step.closedSteps, 'closed', step, following);
          inspectBranchForFallthrough(step.holidaySteps, 'holiday', step, following);
        }
        if (step.openSteps) inspectStepList(step.openSteps, following);
        if (step.closedSteps) inspectStepList(step.closedSteps, following);
        if (step.holidaySteps) inspectStepList(step.holidaySteps, following);
      } else if (step.kind === 'collectInput' || step.kind === 'callDataAction') {
        if (step.successSteps) inspectStepList(step.successSteps, following);
        if (step.failureSteps) inspectStepList(step.failureSteps, following);
        if (step.timeoutSteps) inspectStepList(step.timeoutSteps, following);
      } else if (step.kind === 'callDataTableLookup') {
        if (step.foundSteps) inspectStepList(step.foundSteps, following);
        if (step.notFoundSteps) inspectStepList(step.notFoundSteps, following);
      } else if (step.kind === 'loop' && step.bodySteps) {
        inspectStepList(step.bodySteps, following);
      }
    }
  };

  for (const task of graph.tasks) {
    if (task.kind === 'fallback') continue;
    inspectStepList(task.steps, []);
  }
}

/**
 * Parallel Holiday Logic Transparency Audit:
 * Preserves both `evaluateScheduleGroup.holiday` and any separate explicit holiday `decision`
 * (e.g. `GetCurrentDateTimeUtc() == Flow.Sys_HolidayList_Region`) without merging or emptying
 * either branch, and flags the overlap as DUPLICATE_HOLIDAY_LOGIC for business clarification.
 */
function auditParallelHolidayLogic(
  graph: MigrationFlowGraph,
  warnings: MigrationGraphWarning[]
): void {
  const HOLIDAY_SIGNAL_RE = /(?:feiertag|holiday|sonderfeiertag|feiertags?liste)/i;

  let scheduleHolidayStep: MigrationStep | null = null;
  const explicitHolidayDecisions: MigrationStep[] = [];

  const branchTargetsHoliday = (steps?: MigrationStep[]): boolean => {
    if (!steps || steps.length === 0) return false;
    return steps.some(
      (s) =>
        HOLIDAY_SIGNAL_RE.test(s.target || '') ||
        HOLIDAY_SIGNAL_RE.test(s.targetTaskRefId || '') ||
        HOLIDAY_SIGNAL_RE.test(s.targetSlug || '')
    );
  };

  const scanSteps = (steps: MigrationStep[]) => {
    for (const st of steps) {
      if (st.kind === 'evaluateScheduleGroup' && (st.holidaySteps || []).length > 0) {
        if (!scheduleHolidayStep) scheduleHolidayStep = st;
      }
      if (st.kind === 'decision') {
        const condText = `${st.expression || ''} ${st.rawCondition || ''} ${st.conditionLabel || ''}`;
        if (
          HOLIDAY_SIGNAL_RE.test(condText) ||
          branchTargetsHoliday(st.yesSteps) ||
          branchTargetsHoliday(st.noSteps)
        ) {
          explicitHolidayDecisions.push(st);
        }
      }
      if (st.yesSteps) scanSteps(st.yesSteps);
      if (st.noSteps) scanSteps(st.noSteps);
      if (st.openSteps) scanSteps(st.openSteps);
      if (st.closedSteps) scanSteps(st.closedSteps);
      if (st.holidaySteps) scanSteps(st.holidaySteps);
      if (st.successSteps) scanSteps(st.successSteps);
      if (st.failureSteps) scanSteps(st.failureSteps);
      if (st.timeoutSteps) scanSteps(st.timeoutSteps);
      if (st.foundSteps) scanSteps(st.foundSteps);
      if (st.notFoundSteps) scanSteps(st.notFoundSteps);
      if (st.bodySteps) scanSteps(st.bodySteps);
      if (st.defaultSteps) scanSteps(st.defaultSteps);
      if (st.cases) st.cases.forEach((c) => scanSteps(c.steps));
    }
  };

  for (const task of graph.tasks) {
    if (task.kind === 'fallback') continue;
    scanSteps(task.steps);
  }

  if (!scheduleHolidayStep || explicitHolidayDecisions.length === 0) {
    return;
  }

  const scheduleGroupName =
    (scheduleHolidayStep as MigrationStep).targetSlug ||
    (scheduleHolidayStep as MigrationStep).target ||
    'Schedule_Group';

  for (const dec of explicitHolidayDecisions) {
    const condSummary = dec.expression || dec.conditionLabel || dec.label;
    const lineNum = dec.lineNumber || 1;
    const resolvedMeta = dec.resolvedHolidayMetadata;
    if (resolvedMeta) {
      const targetKindLabel =
        resolvedMeta.lookupTarget === 'dataTable' ? 'Data Table' : 'Data Action';
      const dupComment = `CONSOLIDATION REVIEW: Parallele Feiertagsquellen — evaluateScheduleGroup.holiday ("${scheduleGroupName}") und externer Feiertags-DB-Lookup (${resolvedMeta.originalVariable} via ${targetKindLabel} "${resolvedMeta.targetName}" -> Flow.${resolvedMeta.booleanVarName}). Wenn beide dieselbe Business-Bedeutung haben, ist Konsolidierung auf eine Single Source of Truth bevorzugt; parallele Beibehaltung nur fuer bewusst getrennte Feiertagsarten.`;
      appendStepYamlComment(dec, dupComment);
      appendStepAnnotation(
        dec,
        'DUPLICATE_HOLIDAY_LOGIC',
        'CONSOLIDATION REVIEW',
        [dupComment],
        'resolved'
      );
      appendStepFinding(dec, {
        severity: 'WARN',
        code: 'DUPLICATE_HOLIDAY_LOGIC',
        message: `Parallele Feiertagsquellen (Zeile ${lineNum}): evaluateScheduleGroup.holiday ("${scheduleGroupName}") und externer Feiertags-DB-Lookup (${resolvedMeta.originalVariable} via ${targetKindLabel} "${resolvedMeta.targetName}" -> Flow.${resolvedMeta.booleanVarName}). Bei gleicher Business-Bedeutung ist Konsolidierung auf eine Single Source of Truth bevorzugt; parallele Beibehaltung nur bei bewusst getrennten Feiertagsarten.`,
      });
      warnings.push({
        code: 'DUPLICATE_HOLIDAY_LOGIC',
        severity: 'warning',
        lineNumber: lineNum,
        message: `Zeile ${lineNum}: Parallele Feiertagsquellen — evaluateScheduleGroup.holiday ("${scheduleGroupName}") und externer Feiertags-DB-Lookup (${resolvedMeta.originalVariable} -> Flow.${resolvedMeta.booleanVarName}). Bei gleicher Business-Bedeutung Konsolidierung auf Single Source of Truth bevorzugt; parallele Beibehaltung nur fuer bewusst getrennte Feiertagsarten.`,
      });
    } else {
      const dupComment = `OFFENE MIGRATIONSFRAGE: Moegliche doppelte Feiertagslogik — neben evaluateScheduleGroup.holiday ("${scheduleGroupName}") existiert diese zusaetzliche explizite Feiertagspruefung (${condSummary}). Beide Pfade wurden unveraendert beibehalten; bitte fachlich klaeren, ob Standard-Feiertage (Schedule Group) und Sonder-Feiertagsliste bewusst getrennt sind oder zusammengefasst werden koennen.`;
      appendStepYamlComment(dec, dupComment);
      appendStepAnnotation(
        dec,
        'DUPLICATE_HOLIDAY_LOGIC',
        'OFFENE MIGRATIONSFRAGE',
        [dupComment],
        graph.diagnostics.compatibilityStubMode ? 'stub' : 'strict'
      );
      appendStepFinding(dec, {
        severity: 'WARN',
        code: 'DUPLICATE_HOLIDAY_LOGIC',
        message: `Mögliche doppelte Feiertagslogik (Zeile ${lineNum}): Neben evaluateScheduleGroup.holiday ("${scheduleGroupName}") existiert eine zusätzliche explizite Feiertagsprüfung (${condSummary}). Beide Pfade wurden getrennt beibehalten — offene fachliche Klärung.`,
      });
      warnings.push({
        code: 'DUPLICATE_HOLIDAY_LOGIC',
        severity: 'warning',
        lineNumber: lineNum,
        message: `Zeile ${lineNum}: Mögliche doppelte Feiertagslogik — evaluateScheduleGroup.holiday ("${scheduleGroupName}") und explizite Prüfung (${condSummary}) bestehen parallel. Beide wurden beibehalten; bitte fachlich klären.`,
      });
    }
  }
}

/**
 * Post-Pruning Two-Phase WAIT Audit (Pass 2):
 * Evaluates raw WAIT statements captured in Pass 1 against the finalized, reachable Genesys target graph.
 * - Active iff the WAIT's exact source path still exists in the reachable graph (whether or not a delay node was rendered)
 *   -> WAIT_UNMAPPED_ACTIVE_PATH (WARN + # OFFENE MIGRATIONSFRAGE annotation)
 * - Pruned / dead-path / unreachable WAITs
 *   -> WAIT_SOURCE_ONLY_HINT (INFO, warningClass: source_hint; zero delay nodes, zero YAML warning comments)
 */
function auditWaitStatements(
  graph: MigrationFlowGraph,
  warnings: MigrationGraphWarning[]
): void {
  const capturedWaits = graph.diagnostics.sourceWaitStatements || [];
  if (capturedWaits.length === 0) return;

  const survivingBySourceWaitId = new Map<string, MigrationStep[]>();
  const survivingAnchoredByWaitId = new Map<string, MigrationStep[]>();

  const registerAnchoredStep = (
    map: Map<string, MigrationStep[]>,
    waitId: string,
    step: MigrationStep
  ) => {
    const arr = map.get(waitId) || [];
    if (!arr.includes(step)) arr.push(step);
    map.set(waitId, arr);
  };

  const collectSurviving = (list: MigrationStep[], referencedTaskRefs: Set<string>) => {
    for (const st of list) {
      if ((st.kind === 'jumpToReusableTask' || st.kind === 'callTask') && st.targetTaskRefId) {
        referencedTaskRefs.add(st.targetTaskRefId);
      }
      if (st.sourceWaitId) {
        registerAnchoredStep(survivingBySourceWaitId, st.sourceWaitId, st);
      }
      if (st.anchoredWaitIds && st.anchoredWaitIds.length > 0) {
        for (const wid of st.anchoredWaitIds) {
          registerAnchoredStep(survivingAnchoredByWaitId, wid, st);
        }
      }
      if (st.branchAnchoredWaitIds && st.branchAnchoredWaitIds.length > 0) {
        for (const b of st.branchAnchoredWaitIds) {
          for (const wid of b.waitIds) {
            registerAnchoredStep(survivingAnchoredByWaitId, wid, st);
          }
        }
      }
      if (st.yesSteps) collectSurviving(st.yesSteps, referencedTaskRefs);
      if (st.noSteps) collectSurviving(st.noSteps, referencedTaskRefs);
      if (st.openSteps) collectSurviving(st.openSteps, referencedTaskRefs);
      if (st.closedSteps) collectSurviving(st.closedSteps, referencedTaskRefs);
      if (st.holidaySteps) collectSurviving(st.holidaySteps, referencedTaskRefs);
      if (st.successSteps) collectSurviving(st.successSteps, referencedTaskRefs);
      if (st.failureSteps) collectSurviving(st.failureSteps, referencedTaskRefs);
      if (st.timeoutSteps) collectSurviving(st.timeoutSteps, referencedTaskRefs);
      if (st.foundSteps) collectSurviving(st.foundSteps, referencedTaskRefs);
      if (st.notFoundSteps) collectSurviving(st.notFoundSteps, referencedTaskRefs);
      if (st.bodySteps) collectSurviving(st.bodySteps, referencedTaskRefs);
      if (st.defaultSteps) collectSurviving(st.defaultSteps, referencedTaskRefs);
      if (st.cases) st.cases.forEach((c) => collectSurviving(c.steps, referencedTaskRefs));
      if (st.isTerminal) break;
    }
  };

  // BFS from entryTaskRefId across finalized surviving tasks (skipping fallback tasks)
  const taskByRef = new Map<string, MigrationTaskGraph>(
    graph.tasks.map((t) => [t.refId, t])
  );
  const visitedTaskRefs = new Set<string>();
  const taskQueue: string[] = [];
  if (graph.entryTaskRefId && taskByRef.has(graph.entryTaskRefId)) {
    visitedTaskRefs.add(graph.entryTaskRefId);
    taskQueue.push(graph.entryTaskRefId);
  } else if (graph.tasks[0]) {
    visitedTaskRefs.add(graph.tasks[0].refId);
    taskQueue.push(graph.tasks[0].refId);
  }

  while (taskQueue.length > 0) {
    const refId = taskQueue.shift()!;
    const task = taskByRef.get(refId);
    if (!task || task.kind === 'fallback') continue;
    const outs = new Set<string>();
    collectSurviving(task.steps, outs);
    for (const nextRef of outs) {
      if (!visitedTaskRefs.has(nextRef) && taskByRef.has(nextRef)) {
        visitedTaskRefs.add(nextRef);
        taskQueue.push(nextRef);
      }
    }
  }

  graph.diagnostics.waitSourceOnlyHints = [];
  graph.diagnostics.activeWaitFindings = [];
  const mode: 'strict' | 'stub' = graph.diagnostics.compatibilityStubMode ? 'stub' : 'strict';

  for (const rec of capturedWaits) {
    if (rec.extractedToInQueue) {
      continue;
    }
    if (rec.status === 'mapped_delay') {
      const activeSteps = survivingBySourceWaitId.get(rec.id) || [];
      if (activeSteps.length > 0) {
        const msg = `Aktiver WAIT-Schritt (${rec.rawCommand}, Zeile ${rec.lineNumber}): Warteschleifen-Verzoegerung in Genesys Cloud in einen In-Queue Call Flow auslagern oder Timing pruefen.`;
        for (const st of activeSteps) {
          appendStepYamlComment(st, `OFFENE MIGRATIONSFRAGE: ${msg}`);
          appendStepAnnotation(
            st,
            'WAIT_UNMAPPED_ACTIVE_PATH',
            'OFFENE MIGRATIONSFRAGE',
            [
              `Active WAIT (${rec.rawCommand}, line ${rec.lineNumber}) remains on a reachable routing path; verify delay placement or move hold logic into an In-Queue Call Flow.`,
            ],
            mode
          );
          appendStepFinding(st, {
            severity: 'WARN',
            code: 'WAIT_UNMAPPED_ACTIVE_PATH',
            message: msg,
          });
        }
        warnings.push({
          code: 'WAIT_UNMAPPED_ACTIVE_PATH',
          severity: 'warning',
          lineNumber: rec.lineNumber,
          message: msg,
        });
      } else {
        graph.diagnostics.waitSourceOnlyHints.push({
          id: rec.id,
          lineNumber: rec.lineNumber,
          section: rec.section,
          rawCommand: rec.rawCommand,
          message: `Quell-Hinweis (Zeile ${rec.lineNumber}, Section "${rec.section}"): "${rec.rawCommand}" liegt nicht auf einem aktiven Genesys-Zielpfad (verworfen oder unerreichbar; als source_hint eingestuft, kein Delay-Knoten erzeugt).`,
        });
      }
    } else {
      // unmapped_syntax WAIT: active iff its exact enclosing branch/path survives in the reachable target graph
      const anchoredSteps = !rec.prunedInLocalBlock
        ? survivingAnchoredByWaitId.get(rec.id) || []
        : [];
      if (anchoredSteps.length > 0) {
        const msg = `Unvollstaendig abbildbares WAIT (${rec.rawCommand}, Zeile ${rec.lineNumber}) auf aktivem Pfad (Section "${rec.section}"): Kein synthetisches delay erfunden — Warte-/Hold-Semantik im In-Queue Call Flow klaeren.`;
        for (const attachStep of anchoredSteps) {
          appendStepYamlComment(attachStep, `OFFENE MIGRATIONSFRAGE: ${msg}`);
          appendStepAnnotation(
            attachStep,
            'WAIT_UNMAPPED_ACTIVE_PATH',
            'OFFENE MIGRATIONSFRAGE',
            [
              `Unmapped WAIT (${rec.rawCommand}, line ${rec.lineNumber}) sits on an active reachable path; clarify In-Queue Call Flow hold/delay behavior before import.`,
            ],
            mode
          );
          appendStepFinding(attachStep, {
            severity: 'WARN',
            code: 'WAIT_UNMAPPED_ACTIVE_PATH',
            message: msg,
          });
        }
        warnings.push({
          code: 'WAIT_UNMAPPED_ACTIVE_PATH',
          severity: 'warning',
          lineNumber: rec.lineNumber,
          message: msg,
        });
      } else {
        graph.diagnostics.waitSourceOnlyHints.push({
          id: rec.id,
          lineNumber: rec.lineNumber,
          section: rec.section,
          rawCommand: rec.rawCommand,
          message: `Quell-Hinweis (Zeile ${rec.lineNumber}, Section "${rec.section}"): "${rec.rawCommand}" liegt nicht auf einem aktiven Genesys-Zielpfad (verworfen oder unerreichbar; als source_hint eingestuft, kein delay-Knoten generiert).`,
        });
      }
    }
  }
}

export interface MigrationEffortAssessment {
  readiness: GenesysReadinessLevel;
  readinessReasons: string[];
}

/**
 * Nachgelagerte Migrationsaufwands-Bewertung (GEN-07):
 * Muss NACH `validateIR` sowie NACH `validateArchyYaml` (Haupt-YAML & In-Queue-YAML) laufen,
 * damit echte Validierungsfehler, Blocker und fachliche Review-Risiken abgestuft einfließen.
 */
export function computeMigrationEffort(
  script: Pick<
    GenesysScriptTranslation,
    | 'metrics'
    | 'warnings'
    | 'irValidation'
    | 'flowIR'
    | 'yamlValidation'
    | 'inQueueYamlValidation'
    | 'inQueueArchyYaml'
  >
): MigrationEffortAssessment {
  const warnings = script.warnings || [];
  const irFindings = script.flowIR?.findings || [];
  const metrics = script.metrics;

  const hasWarning = (code: string) => warnings.some((w) => w.code === code);
  const hasIrFinding = (code: string) => irFindings.some((f) => f.code === code);

  const primaryYamlErrorCount = script.yamlValidation?.errors?.length || 0;
  const inQueueYamlErrorCount = script.inQueueYamlValidation?.errors?.length || 0;

  const highReasons: string[] = [];
  const reviewRiskReasons: string[] = [];
  const structuralMediumReasons: string[] = [];

  // 1. Echte Blocker & Validierungsfehler (Haupt-YAML, In-Queue-YAML, FlowIR-Errors, Security, CommonModule-Verstöße)
  if (primaryYamlErrorCount > 0) {
    highReasons.push(`${primaryYamlErrorCount} Haupt-YAML-Validierungsfehler`);
  }
  if (inQueueYamlErrorCount > 0) {
    highReasons.push(`${inQueueYamlErrorCount} In-Queue-YAML-Validierungsfehler`);
  }
  if (
    primaryYamlErrorCount === 0 &&
    inQueueYamlErrorCount === 0 &&
    hasWarning(WARNING_CODES.ARCHY_YAML_VALIDATION_ERROR)
  ) {
    highReasons.push('Archy-YAML-Validierungsfehler');
  }

  const hasCommonModuleTransferForbidden =
    hasWarning(WARNING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN) ||
    hasIrFinding(FINDING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN);
  if (hasCommonModuleTransferForbidden) {
    highReasons.push(
      'Verbotene Transfer-/Callback-Aktion in Common Module (COMMON_MODULE_TRANSFER_FORBIDDEN)'
    );
  }

  const hasHardcodedSecret =
    hasWarning(WARNING_CODES.FLIXCHECK_HARDCODED_SECRET) ||
    hasIrFinding(FINDING_CODES.FLIXCHECK_HARDCODED_SECRET);
  if (hasHardcodedSecret) {
    highReasons.push('Klartext-Secret erkannt/redigiert (FLIXCHECK_HARDCODED_SECRET)');
  }

  const hasUnstructuredGotoCycle =
    hasWarning(WARNING_CODES.UNSTRUCTURED_GOTO_CYCLE) ||
    hasIrFinding(FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE);
  if (hasUnstructuredGotoCycle) {
    highReasons.push('Unstrukturierter Rückwärts-GOTO-Zyklus (UNSTRUCTURED_GOTO_CYCLE)');
  }

  const specializedIrErrorCount = irFindings.filter(
    (f) =>
      f.severity === 'ERROR' &&
      (f.code === FINDING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN ||
        f.code === FINDING_CODES.FLIXCHECK_HARDCODED_SECRET ||
        f.code === FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE)
  ).length;
  const remainingIrErrorCount = Math.max(
    0,
    (script.irValidation?.errorCount || 0) - specializedIrErrorCount
  );
  if (remainingIrErrorCount > 0) {
    highReasons.push(`${remainingIrErrorCount} FlowIR-Strukturfehler (validateIR)`);
  }

  if (metrics.hasMultiSkillset || hasWarning(WARNING_CODES.MULTI_SKILLSET_BULLSEYE)) {
    highReasons.push('Multi-Skillset-Queueing (Bullseye erforderlich)');
  }
  if (metrics.backwardGotoCount > 0 || hasWarning(WARNING_CODES.BACKWARD_GOTO_LOOP)) {
    highReasons.push(`${Math.max(1, metrics.backwardGotoCount)} Rückwärts-GOTO-Schleife(n)`);
  }
  if (metrics.externalApiCount > 2 || hasWarning(WARNING_CODES.HIGH_EXTERNAL_API_COUNT)) {
    highReasons.push(`${Math.max(3, metrics.externalApiCount)} externe APIs (> 2)`);
  }
  if (metrics.brokenLinkCount > 0 || hasWarning(WARNING_CODES.BROKEN_LINK)) {
    highReasons.push(`${Math.max(1, metrics.brokenLinkCount)} Broken Link(s)`);
  }

  // 2. Abgestufte Review- & Redesign-Risiken (einzeln MEDIUM, erst bei >= 4 kumulierten Risikoarten HIGH)
  if (
    hasWarning(WARNING_CODES.UNPROVEN_VARIABLE_SOURCE) ||
    hasIrFinding(FINDING_CODES.VAR_USED_BEFORE_SET)
  ) {
    reviewRiskReasons.push(
      'Ungeprüfte Variablenquelle (VAR_USED_BEFORE_SET / UNPROVEN_VARIABLE_SOURCE)'
    );
  }
  if (
    hasWarning(WARNING_CODES.POTENTIAL_BRANCH_FALLTHROUGH) ||
    hasIrFinding(FINDING_CODES.POTENTIAL_BRANCH_FALLTHROUGH)
  ) {
    reviewRiskReasons.push('Möglicher Zweig-Fallthrough (POTENTIAL_BRANCH_FALLTHROUGH)');
  }
  if (
    hasWarning(WARNING_CODES.WAIT_UNMAPPED_ACTIVE_PATH) ||
    hasIrFinding(FINDING_CODES.WAIT_UNMAPPED_ACTIVE_PATH)
  ) {
    reviewRiskReasons.push('Aktive WAIT-Logik ohne In-Queue-Mapping (WAIT_UNMAPPED_ACTIVE_PATH)');
  }
  if (
    hasWarning(WARNING_CODES.IN_QUEUE_COMPLEX_LOGIC_REVIEW) ||
    hasIrFinding(FINDING_CODES.IN_QUEUE_COMPLEX_LOGIC_REVIEW)
  ) {
    reviewRiskReasons.push(
      'Komplexe Post-Queue-Logik im In-Queue-Flow prüfen (IN_QUEUE_COMPLEX_LOGIC_REVIEW)'
    );
  }
  if (
    hasWarning(WARNING_CODES.PRIORITY_SCALE_REVIEW) ||
    hasIrFinding(FINDING_CODES.PRIORITY_SCALE_REVIEW)
  ) {
    reviewRiskReasons.push('Prioritäts-Skala fachlich prüfen (PRIORITY_SCALE_REVIEW)');
  }
  if (
    hasWarning(WARNING_CODES.UNMAPPED_LANGUAGE_CODE) ||
    hasIrFinding(FINDING_CODES.UNMAPPED_LANGUAGE_CODE)
  ) {
    reviewRiskReasons.push('Unbekannter Sprachcode prüfen (UNMAPPED_LANGUAGE_CODE)');
  }
  if (
    hasWarning(WARNING_CODES.CALLBACK_NUMBER_REVIEW) ||
    hasIrFinding(FINDING_CODES.CALLBACK_NUMBER_REVIEW)
  ) {
    reviewRiskReasons.push('Callback-Rufnummernquelle prüfen (CALLBACK_NUMBER_REVIEW)');
  }
  if (
    hasWarning(WARNING_CODES.DUPLICATE_HOLIDAY_LOGIC) ||
    hasIrFinding(FINDING_CODES.DUPLICATE_HOLIDAY_LOGIC)
  ) {
    reviewRiskReasons.push('Doppelte Feiertagslogik prüfen (DUPLICATE_HOLIDAY_LOGIC)');
  }
  if (
    hasWarning(WARNING_CODES.DATE_COMPARISON_SEMANTIC_REVIEW) ||
    hasIrFinding(FINDING_CODES.DATE_COMPARISON_SEMANTIC_REVIEW)
  ) {
    reviewRiskReasons.push('Datumsvergleich semantisch prüfen (DATE_COMPARISON_SEMANTIC_REVIEW)');
  }
  if (hasIrFinding(FINDING_CODES.MISSING_SUBFLOW_SOURCE)) {
    reviewRiskReasons.push('Fehlende Subflow-Quelle (MISSING_SUBFLOW_SOURCE)');
  }
  if (
    hasWarning(WARNING_CODES.FLIXCHECK_API_V1_DEPRECATED) ||
    hasIrFinding(FINDING_CODES.FLIXCHECK_API_V1_DEPRECATED)
  ) {
    reviewRiskReasons.push('Veraltete FlixCheck-API v1 ablösen (FLIXCHECK_API_V1_DEPRECATED)');
  }
  if (
    hasWarning(WARNING_CODES.INTEGRATION_NO_RESPONSE_HANDLER) ||
    hasIrFinding(FINDING_CODES.INTEGRATION_NO_RESPONSE_HANDLER) ||
    hasWarning(WARNING_CODES.INTEGRATION_NO_ERROR_FALLBACK) ||
    hasIrFinding(FINDING_CODES.INTEGRATION_NO_ERROR_FALLBACK) ||
    hasWarning(WARNING_CODES.FLIXCHECK_MISSING_CONTRACT_FIELDS) ||
    hasIrFinding(FINDING_CODES.FLIXCHECK_MISSING_CONTRACT_FIELDS)
  ) {
    reviewRiskReasons.push('Externe API-Antwort-/Fehler- oder Vertragsprüfung erforderlich');
  }

  // 3. Strukturelle MEDIUM-Faktoren (Begleit-Flows, Admin-Objekte, Data Actions, Call-Variablen)
  if (hasWarning(WARNING_CODES.IN_QUEUE_FLOW_REQUIRED) || Boolean(script.inQueueArchyYaml)) {
    structuralMediumReasons.push('In-Queue-Begleit-Flow erforderlich (IN_QUEUE_FLOW_REQUIRED)');
  }
  if (hasWarning(WARNING_CODES.EMERGENCY_GROUP_REQUIRED)) {
    structuralMediumReasons.push('Emergency Group erforderlich (EMERGENCY_GROUP_REQUIRED)');
  }
  if (hasWarning(WARNING_CODES.QUEUE_OBSERVATIONS_API)) {
    structuralMediumReasons.push('Queue Observations Data Action erforderlich (QUEUE_OBSERVATIONS_API)');
  }
  if (metrics.subscriptCallCount >= 2) {
    structuralMediumReasons.push(`${metrics.subscriptCallCount} Subskript-Aufrufe`);
  }
  if (metrics.callVariableCount > 0) {
    structuralMediumReasons.push(`${metrics.callVariableCount} Call-Variable(n) (CV_* -> Participant Data)`);
  }
  if (metrics.oracleApiCount > 0) {
    structuralMediumReasons.push(`${metrics.oracleApiCount} Oracle Data Action(s)`);
  }
  if (metrics.flixcheckApiCount > 0) {
    structuralMediumReasons.push(`${metrics.flixcheckApiCount} FlixCheck Data Action(s)`);
  }

  if (highReasons.length > 0) {
    return {
      readiness: 'HIGH',
      readinessReasons: [...highReasons, ...reviewRiskReasons, ...structuralMediumReasons],
    };
  }

  if (reviewRiskReasons.length >= 4) {
    return {
      readiness: 'HIGH',
      readinessReasons: [
        `Kumulierte Review-/Redesign-Risiken (${reviewRiskReasons.length} Befundtypen)`,
        ...reviewRiskReasons,
        ...structuralMediumReasons,
      ],
    };
  }

  if (reviewRiskReasons.length > 0 || structuralMediumReasons.length > 0) {
    return {
      readiness: 'MEDIUM',
      readinessReasons: [...reviewRiskReasons, ...structuralMediumReasons],
    };
  }

  return {
    readiness: 'LOW',
    readinessReasons: [
      'Linearer Flow (max. 1 Skillset, keine Rückwärts-GOTOs, keine Blocker)',
    ],
  };
}

function finalizeScriptTranslation(
  node: ParsedScriptNode,
  built: BuildMigrationGraphResult,
  incomingCallCount: number,
  brokenLinkCount: number,
  missingSubflows: string[],
  scriptOverrides?: {
    flowTypeOverride?: GenesysTargetFlowType;
    customYaml?: string;
  }
): GenesysScriptTranslation {
  const { graph, localSubscriptRefs, metrics } = built;
  const knownSecrets = graph.diagnostics.integrationRisks?.secretValues || [];
  const redactScriptStr = (val: string) => redactTextWithSecretLiterals(val, knownSecrets);
  const warnings: GenesysScriptWarning[] = built.warnings.map((w) => ({
    ...w,
    message: redactScriptStr(w.message),
  }));

  if (brokenLinkCount > 0) {
    warnings.push({
      code: 'BROKEN_LINK',
      severity: 'blocker',
      message: `${brokenLinkCount} fehlende Skript-Referenz(en) (Broken Links) vor Migration in Genesys Cloud klären.`,
    });
  }

  const externalApiCount = metrics.oracleApiCount + metrics.flixcheckApiCount;
  if (externalApiCount > 2) {
    warnings.push({
      code: 'HIGH_EXTERNAL_API_COUNT',
      severity: 'warning',
      message: `${externalApiCount} externe API-/Host-Aufrufe (Oracle/FlixCheck) erfordern abgestimmte Genesys Web Services Data Actions.`,
    });
  }

  // Build flat compatibility views (`variables`, `actions`) from the finalized Level-1 graph
  const allVarDecls: GenesysVariableDecl[] = [];
  const seenFlatVar = new Set<string>();
  for (const fv of graph.flowVariables) {
    if (fv.name === 'avayaOriginScript') continue;
    const key = `flow:${fv.name.toLowerCase()}`;
    if (seenFlatVar.has(key)) continue;
    seenFlatVar.add(key);
    const rawInit = String(fv.initialValue ?? '');
    allVarDecls.push({
      name: fv.name,
      originalName: fv.originalName,
      archyName: fv.refName,
      scope: fv.isParticipantData ? 'participantData' : 'flow',
      dataType: fv.dataType,
      initialValue: isHardcodedApiSecretAssignment(fv.name, rawInit)
        ? '***redacted***'
        : redactScriptStr(rawInit),
    });
  }
  for (const t of graph.tasks) {
    if (t.kind === 'fallback') continue;
    for (const tv of t.taskVariables) {
      const key = `task:${tv.name.toLowerCase()}`;
      if (seenFlatVar.has(key)) continue;
      seenFlatVar.add(key);
      const rawInit = String(tv.initialValue ?? '');
      allVarDecls.push({
        name: tv.name,
        originalName: tv.originalName,
        archyName: tv.refName,
        scope: 'task',
        dataType: tv.dataType,
        initialValue: isHardcodedApiSecretAssignment(tv.name, rawInit)
          ? '***redacted***'
          : redactScriptStr(rawInit),
      });
    }
  }

  const flatSteps = flattenMigrationSteps(graph);
  const actions: GenesysMappedAction[] = flatSteps.map((s) => ({
    id: s.id,
    kind: s.kind,
    avayaCommand: redactScriptStr(s.avayaCommand),
    genesysLabel: redactScriptStr(s.label),
    lineNumber: s.lineNumber,
    target: s.target ? redactScriptStr(s.target) : s.target,
    targetSlug: s.targetSlug ? redactScriptStr(s.targetSlug) : s.targetSlug,
    dataActionCategory: s.dataActionCategory,
    skills: s.skills,
    isMultiSkillset: s.isMultiSkillset,
    isBackwardGoto: s.isBackwardGoto,
    loopClass: s.loopClass,
    hasUnstructuredCycle: s.hasUnstructuredCycle,
    maxLoopCount: s.maxLoopCount,
    priorityValue: s.priorityValue,
    originalPriorityValue: s.originalPriorityValue,
    priorityMappingMode: s.priorityMappingMode,
    priorityScope: s.priorityScope,
    delaySeconds: s.delaySeconds,
    languageCode: s.languageCode,
    rawLanguageCode: s.rawLanguageCode,
    isUnmappedLanguage: s.isUnmappedLanguage,
    expressionValue: s.expressionValue ? redactScriptStr(s.expressionValue) : s.expressionValue,
    dataTableKey: s.dataTableKey ? redactScriptStr(s.dataTableKey) : s.dataTableKey,
    isEmergencyCheck: s.isEmergencyCheck,
    variableName: s.variableName,
    archyVariableName: s.variableRef,
    conditionLabel: s.conditionLabel ? redactScriptStr(s.conditionLabel) : s.conditionLabel,
    choices: s.choices,
    isBrokenTarget: s.isBrokenTarget,
    warning: s.warning ? redactScriptStr(s.warning) : s.warning,
  }));

  const callVariableCount = allVarDecls.filter((v) => v.scope === 'participantData').length;
  const subscriptCallCount = metrics.commonModuleCallCount + metrics.callTaskCount;

  const autoIsCommonModuleTarget = incomingCallCount >= 3;
  const autoDetectedTargetFlowType: GenesysTargetFlowType =
    autoIsCommonModuleTarget && !node.isEntryPoint ? 'commonModule' : 'inboundCall';
  const explicitFlowTypeOverride =
    scriptOverrides?.flowTypeOverride && VALID_TARGET_FLOW_TYPES.has(scriptOverrides.flowTypeOverride)
      ? scriptOverrides.flowTypeOverride
      : undefined;
  const targetFlowType: GenesysTargetFlowType =
    explicitFlowTypeOverride || autoDetectedTargetFlowType;
  const flowTypeOverridden = Boolean(
    explicitFlowTypeOverride && explicitFlowTypeOverride !== autoDetectedTargetFlowType
  );
  const isCommonModuleTarget =
    explicitFlowTypeOverride !== undefined
      ? targetFlowType === 'commonModule'
      : autoIsCommonModuleTarget;

  // Build canonical FlowIR v1.2 (Single Source of Truth) + validateIR(ir)
  const flowIR = buildFlowIRFromMigrationGraph(graph, {
    missingSubflows,
    compatibilityStubMode: graph.diagnostics.compatibilityStubMode,
    resolvedTargetMode: graph.diagnostics.resolvedTargetMode,
    holidayLookupTarget: graph.diagnostics.holidayLookupTarget,
    prunedUnreachableTasks: graph.diagnostics.prunedUnreachableTasks,
    targetFlowType,
    priorityMappingPolicy: graph.diagnostics.priorityMappingPolicy,
    defaultLanguage: graph.diagnostics.defaultLanguage,
    supportedLanguages: graph.diagnostics.supportedLanguages,
    targetDivision: graph.diagnostics.targetDivision,
    defaultCountryCallingCode: graph.diagnostics.defaultCountryCallingCode,
    audioBindingMode: graph.diagnostics.audioBindingMode,
    targetClassificationOverrides: graph.diagnostics.targetClassificationOverrides,
  });
  const irValidation = validateIR(flowIR);

  // Propagate inferred commonModule isInput/isOutput flags onto flat variable declarations
  if (targetFlowType === 'commonModule') {
    for (const vd of allVarDecls) {
      if (vd.scope === 'task') continue;
      const irVar = flowIR.variables.find(
        (iv) => iv.scope === 'flow' && iv.name.toLowerCase() === vd.name.toLowerCase()
      );
      if (irVar) {
        if (typeof irVar.isInput === 'boolean') vd.isInput = irVar.isInput;
        if (typeof irVar.isOutput === 'boolean') vd.isOutput = irVar.isOutput;
      }
    }
    const forbiddenActions = actions.filter(
      (a) =>
        a.kind === 'transferToAcd' ||
        a.kind === 'transferToNumber' ||
        a.kind === 'transferToVoicemail' ||
        a.kind === 'createCallback'
    );
    for (const fa of forbiddenActions) {
      warnings.push({
        code: WARNING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN,
        severity: 'blocker',
        lineNumber: fa.lineNumber,
        message: `Zeile ${fa.lineNumber}: "${fa.kind}" ist in einem Common Module Flow ("commonModule:") verboten — Transfer-/Callback-Logik in den aufrufenden Flow verlagern.`,
      });
    }
  }

  const partial: GenesysScriptTranslation = {
    scriptKey: node.scriptKey,
    scriptNumber: node.scriptNumber,
    fileName: node.fileName,
    cleanName: graph.cleanName,
    archyFilename: `${graph.cleanName}.yaml`,
    isEntryPoint: node.isEntryPoint,
    incomingCallCount,
    isCommonModuleTarget,
    targetFlowType,
    ...(flowTypeOverridden ? { flowTypeOverridden: true } : {}),
    autoDetectedTargetFlowType,
    readiness: 'LOW',
    readinessReasons: [],
    metrics: {
      actionCount: actions.length,
      subscriptCallCount,
      commonModuleCallCount: metrics.commonModuleCallCount,
      callTaskCount: metrics.callTaskCount,
      skillsetCount: metrics.uniqueSkillsets.length,
      hasMultiSkillset: metrics.hasMultiSkillset,
      backwardGotoCount: metrics.backwardGotoCount,
      externalApiCount,
      oracleApiCount: metrics.oracleApiCount,
      flixcheckApiCount: metrics.flixcheckApiCount,
      callVariableCount,
      brokenLinkCount,
      prunedDeadPathCount: graph.diagnostics.prunedUnreachableCount,
      realExpressionCount: graph.diagnostics.realExpressionCount,
      normalizedTargetCount: graph.diagnostics.normalizedTargetCount,
    },
    variables: allVarDecls,
    actions,
    localReusableTasks: localSubscriptRefs
      .filter((r) => graph.tasks.some((t) => t.refId === r.refId))
      .map(({ name, refId, originalTarget }) => ({
        name,
        refId,
        originalTarget,
      })),
    migrationGraph: graph,
    flowIR,
    irValidation,
    avayaView: renderAvayaView(flowIR),
    genesysView: {
      mode: 'genesys',
      kurzfazit: '',
      annahmenUndOffenePunkte: [],
      ergebnisText: '',
      migrationshinweise: [],
      markdownReport: '',
    },
    warnings,
    archyYaml: '',
    yamlValidation: {
      isValid: true,
      verificationStatus: 'offline_heuristic_validated',
      requiresArchyCliVerification: false,
      cliVerifyCommandHint: buildArchyCliVerifyCommandHint(`${graph.cleanName}.yaml`),
      calibratedHotspots: [],
      orgDependencies: [],
      errors: [],
      warnings: [],
      stats: { lineCount: 0, taskCount: 0, actionCount: 0, variableCount: 0 },
    },
    genesysMermaid: '',
    genesysNodeMetaById: {},
  };

  const generatedArchyYaml = redactTextWithSecretLiterals(
    renderArchyYamlFromFlowIR(flowIR),
    getScriptSecretLiterals(partial)
  );
  partial.generatedArchyYaml = generatedArchyYaml;

  const customYamlRaw = scriptOverrides?.customYaml;
  const hasCustomYamlOverride =
    typeof customYamlRaw === 'string' &&
    customYamlRaw.trim().length > 0 &&
    customYamlRaw !== generatedArchyYaml;

  partial.archyYaml = hasCustomYamlOverride ? customYamlRaw : generatedArchyYaml;
  if (hasCustomYamlOverride) {
    partial.isManuallyEditedYaml = true;
  }

  const inQueueYaml = generateInQueueCompanionArchyYaml(partial);
  if (inQueueYaml) {
    partial.inQueueArchyYaml = inQueueYaml;
    partial.inQueueArchyFilename = `${partial.cleanName}_InQueue.yaml`;
  }
  validateScriptArchyYamls(partial);
  const effort = computeMigrationEffort(partial);
  partial.readiness = effort.readiness;
  partial.readinessReasons = effort.readinessReasons;
  partial.genesysView = renderGenesysView(flowIR, partial.archyYaml);
  partial.genesysMermaid = generateSingleScriptGenesysMermaid(partial);
  return partial;
}

/**
 * Deterministically translates an entire Avaya AACC workspace (or ScriptModule[])
 * via the 2-stage pipeline (Level 1 Neutral Migration Graph -> Level 2 Archy YAML & Mermaid).
 */
export function translateAvayaWorkspaceToGenesys(
  input: ScriptWorkspace | ScriptModule[],
  options?: GenesysTranslateOptions
): GenesysWorkspaceTranslation {
  const compatibilityStubMode = Boolean(options?.compatibilityStubMode);
  const priorityMappingPolicy: PriorityMappingPolicy = {
    mode: options?.priorityMappingPolicy?.mode || DEFAULT_PRIORITY_MAPPING_POLICY.mode,
    avayaScaleMax:
      options?.priorityMappingPolicy?.avayaScaleMax ?? DEFAULT_PRIORITY_MAPPING_POLICY.avayaScaleMax,
    genesysScaleMax:
      options?.priorityMappingPolicy?.genesysScaleMax ??
      DEFAULT_PRIORITY_MAPPING_POLICY.genesysScaleMax,
  };
  const defaultLanguage = normalizeAvayaLanguageCode(
    options?.defaultLanguage || DEFAULT_ARCHY_LANGUAGE,
    DEFAULT_ARCHY_LANGUAGE
  ).languageCode;
  const defaultCountryCallingCode = normalizeCountryCallingCode(
    options?.defaultCountryCallingCode
  );
  const targetDivision = (options?.targetDivision || '').trim() || undefined;
  const audioBindingMode: AudioBindingMode =
    options?.audioBindingMode === 'user_prompt_ref'
      ? 'user_prompt_ref'
      : DEFAULT_AUDIO_BINDING_MODE;
  const normalizedBaseOverrides = normalizeGenesysProjectOverrides(options?.projectOverrides);
  const mergedCustomYamlByScriptKey: Record<string, string> = {
    ...normalizedBaseOverrides.customYamlByScriptKey,
  };
  if (options?.customYamlByScriptKey) {
    for (const [k, v] of Object.entries(options.customYamlByScriptKey)) {
      const canon = canonicalScriptMatchKey(k) || k.trim().toLowerCase();
      if (canon && typeof v === 'string' && v.trim()) {
        mergedCustomYamlByScriptKey[canon] = v;
      }
    }
  }
  const mergedFlowTypeOverridesByScriptKey: Record<string, GenesysTargetFlowType> = {
    ...normalizedBaseOverrides.flowTypeOverridesByScriptKey,
  };
  if (options?.flowTypeOverridesByScriptKey) {
    for (const [k, v] of Object.entries(options.flowTypeOverridesByScriptKey)) {
      const canon = canonicalScriptMatchKey(k) || k.trim().toLowerCase();
      if (canon && VALID_TARGET_FLOW_TYPES.has(v)) {
        mergedFlowTypeOverridesByScriptKey[canon] = v;
      }
    }
  }
  const mergedTargetClassificationOverrides: Record<string, TargetClassificationOverrideKind> = {
    ...normalizedBaseOverrides.targetClassificationOverrides,
    ...(options?.targetClassificationOverrides || {}),
  };
  const targetClassificationOverrides =
    Object.keys(mergedTargetClassificationOverrides).length > 0
      ? mergedTargetClassificationOverrides
      : undefined;

  const baseHolidayCfg = options?.resolvedTargetConfig
    ? {
        ...normalizedBaseOverrides.holidayMappingOverrides,
        ...options.resolvedTargetConfig,
        variableMappings: {
          ...(normalizedBaseOverrides.holidayMappingOverrides.variableMappings || {}),
          ...(options.resolvedTargetConfig.variableMappings || {}),
        },
      }
    : options?.projectOverrides?.holidayMappingOverrides
    ? normalizedBaseOverrides.holidayMappingOverrides
    : undefined;

  const resolvedTargetConfig: ResolvedTargetConfig = compatibilityStubMode
    ? { enabled: false }
    : {
        enabled: baseHolidayCfg?.enabled ?? true,
        holidayLookupTarget: baseHolidayCfg?.holidayLookupTarget || 'dataAction',
        defaultHolidayActionCategory:
          baseHolidayCfg?.defaultHolidayActionCategory || 'Holiday_Service',
        defaultHolidayActionName:
          baseHolidayCfg?.defaultHolidayActionName || 'CheckHolidayByDate',
        ...(baseHolidayCfg?.defaultHolidayDataTableName
          ? { defaultHolidayDataTableName: baseHolidayCfg.defaultHolidayDataTableName }
          : {}),
        defaultBooleanVarName:
          baseHolidayCfg?.defaultBooleanVarName || 'IsExternalHolidayToday',
        ...(baseHolidayCfg?.defaultDateExpression
          ? { defaultDateExpression: baseHolidayCfg.defaultDateExpression }
          : {}),
        ...(baseHolidayCfg?.variableMappings &&
        Object.keys(baseHolidayCfg.variableMappings).length > 0
          ? { variableMappings: baseHolidayCfg.variableMappings }
          : {}),
      };
  const effectiveProjectOverrides: GenesysProjectOverrides = normalizeGenesysProjectOverrides({
    customYamlByScriptKey: mergedCustomYamlByScriptKey,
    flowTypeOverridesByScriptKey: mergedFlowTypeOverridesByScriptKey,
    targetClassificationOverrides: mergedTargetClassificationOverrides,
    holidayMappingOverrides: resolvedTargetConfig,
  });
  const overrideCounts = countActiveGenesysProjectOverrides(effectiveProjectOverrides);
  const resolvedTargetMode = Boolean(
    !compatibilityStubMode &&
      (resolvedTargetConfig.enabled ||
        Object.values(resolvedTargetConfig.variableMappings || {}).some((m) => m && m.enabled !== false))
  );
  const workspace: ScriptWorkspace = isScriptWorkspace(input)
    ? input
    : buildScriptWorkspace(input);

  const auditReport: AuditReport =
    options?.precomputedAuditReport ||
    runCallflowAudit(workspace, { generatedAt: options?.generatedAt });

  const moduleByKey = new Map<string, ScriptModule>();
  const knownKeyLookup = new Map<string, string>();
  for (const mod of workspace.modules || []) {
    const primaryKey = canonicalScriptMatchKey(
      mod.scriptNumber || stripKnownScriptExtension(mod.sourceFilename || mod.scriptName)
    );
    if (!primaryKey) continue;
    if (!moduleByKey.has(primaryKey)) moduleByKey.set(primaryKey, mod);
    knownKeyLookup.set(primaryKey, primaryKey);
    if (mod.cdnAlias) {
      knownKeyLookup.set(canonicalScriptMatchKey(mod.cdnAlias), primaryKey);
    }
    if (mod.sourceFilename) {
      knownKeyLookup.set(
        canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename)),
        primaryKey
      );
    }
  }

  const incomingCallCountByKey = new Map<string, number>();
  for (const node of auditReport.nodes) {
    for (const edge of node.edges) {
      if (edge.targetType === 'LOCAL_SCRIPT' && edge.targetKey !== node.scriptKey) {
        incomingCallCountByKey.set(
          edge.targetKey,
          (incomingCallCountByKey.get(edge.targetKey) || 0) + 1
        );
      }
    }
  }

  const brokenByScriptKey = new Map<string, Set<string>>();
  for (const bl of auditReport.brokenLinks) {
    const set = brokenByScriptKey.get(bl.sourceScriptKey) || new Set<string>();
    set.add(bl.targetKey);
    brokenByScriptKey.set(bl.sourceScriptKey, set);
  }

  // Pass 1 (Ebene 1): Build Neutral Migration Graph for every script
  const builtByKey = new Map<string, { node: ParsedScriptNode; built: BuildMigrationGraphResult }>();
  const allGraphsByKey = new Map<string, MigrationFlowGraph>();

  for (const node of auditReport.nodes) {
    const built = buildMigrationFlowGraph(
      node,
      moduleByKey.get(node.scriptKey),
      {
        knownKeyLookup,
        incomingCallCountByKey,
        brokenTargetKeysForScript: brokenByScriptKey.get(node.scriptKey) || new Set<string>(),
        compatibilityStubMode,
        resolvedTargetConfig,
        priorityMappingPolicy,
        defaultLanguage,
        defaultCountryCallingCode,
        targetDivision,
        audioBindingMode,
        targetClassificationOverrides,
      },
      '1.7.1'
    );
    builtByKey.set(node.scriptKey, { node, built });
    allGraphsByKey.set(node.scriptKey, built.graph);
  }

  // Pass 2 (Ebene 2): Hydrate real Reusable Subscript Task bodies, run evidence-based semantic audits,
  // and render Archy YAML + canonical FlowIR + Mermaid
  const scripts: GenesysScriptTranslation[] = [];
  const scriptsByKey: Record<string, GenesysScriptTranslation> = {};

  for (const { node, built } of builtByKey.values()) {
    const missingSubflows = hydrateLocalSubscriptTasks(
      built.graph,
      built.localSubscriptRefs,
      allGraphsByKey,
      compatibilityStubMode
    );
    auditBranchFallthroughsAndTerminality(built.graph, missingSubflows, built.warnings);
    auditParallelHolidayLogic(built.graph, built.warnings);
    auditWaitStatements(built.graph, built.warnings);

    const canonNodeKey = canonicalScriptMatchKey(node.scriptKey || node.scriptNumber);
    const scriptFlowTypeOverride =
      mergedFlowTypeOverridesByScriptKey[node.scriptKey] ||
      mergedFlowTypeOverridesByScriptKey[canonNodeKey];
    const scriptCustomYaml =
      mergedCustomYamlByScriptKey[node.scriptKey] ||
      mergedCustomYamlByScriptKey[canonNodeKey];

    const translated = finalizeScriptTranslation(
      node,
      built,
      incomingCallCountByKey.get(node.scriptKey) || 0,
      (brokenByScriptKey.get(node.scriptKey) || new Set<string>()).size,
      missingSubflows,
      scriptFlowTypeOverride || scriptCustomYaml
        ? {
            flowTypeOverride: scriptFlowTypeOverride,
            customYaml: scriptCustomYaml,
          }
        : undefined
    );
    scripts.push(translated);
    scriptsByKey[translated.scriptKey] = translated;
  }

  const lowCount = scripts.filter((s) => s.readiness === 'LOW').length;
  const mediumCount = scripts.filter((s) => s.readiness === 'MEDIUM').length;
  const highCount = scripts.filter((s) => s.readiness === 'HIGH').length;
  const overallReadiness: GenesysReadinessLevel =
    highCount > 0 ? 'HIGH' : mediumCount > 0 ? 'MEDIUM' : 'LOW';
  const manuallyEditedScriptCount = scripts.filter((s) => Boolean(s.isManuallyEditedYaml)).length;
  const flowTypeOverrideCount = scripts.filter((s) => Boolean(s.flowTypeOverridden)).length;

  const result: GenesysWorkspaceTranslation = {
    schemaVersion: '1.7.1',
    generatedAt: options?.generatedAt || auditReport.generatedAt,
    privacyMode: '100%-in-memory-metadata-only',
    compatibilityStubMode,
    resolvedTargetMode,
    ...(resolvedTargetConfig ? { resolvedTargetConfig } : {}),
    priorityMappingPolicy,
    defaultLanguage,
    defaultCountryCallingCode,
    ...(targetDivision ? { targetDivision } : {}),
    audioBindingMode,
    ...(targetClassificationOverrides
      ? { targetClassificationOverrides: { ...targetClassificationOverrides } }
      : {}),
    ...(options?.projectOverrides || overrideCounts.totalCount > 0
      ? { projectOverrides: effectiveProjectOverrides }
      : {}),
    overallReadiness,
    summary: {
      totalScripts: scripts.length,
      lowCount,
      mediumCount,
      highCount,
      commonModuleCount: scripts.filter((s) => s.isCommonModuleTarget).length,
      totalWarnings: scripts.reduce((acc, s) => acc + s.warnings.length, 0),
      backwardGotoScripts: scripts.filter((s) => s.metrics.backwardGotoCount > 0).length,
      multiSkillsetScripts: scripts.filter((s) => s.metrics.hasMultiSkillset).length,
      oracleCalls: scripts.reduce((acc, s) => acc + s.metrics.oracleApiCount, 0),
      flixcheckCalls: scripts.reduce((acc, s) => acc + s.metrics.flixcheckApiCount, 0),
      brokenLinks: auditReport.summary.brokenLinkCount,
      yamlValidScriptCount: scripts.filter(
        (s) =>
          s.yamlValidation.isValid &&
          (!s.inQueueYamlValidation || s.inQueueYamlValidation.isValid)
      ).length,
      yamlErrorCount: scripts.reduce(
        (acc, s) =>
          acc + s.yamlValidation.errors.length + (s.inQueueYamlValidation?.errors.length || 0),
        0
      ),
      totalPrunedDeadPaths: scripts.reduce((acc, s) => acc + s.metrics.prunedDeadPathCount, 0),
      totalNormalizedTargets: scripts.reduce((acc, s) => acc + s.metrics.normalizedTargetCount, 0),
      totalInlinedSections: scripts.reduce(
        (acc, s) => acc + (s.migrationGraph.diagnostics.inlinedSectionCount || 0),
        0
      ),
      totalIrFindings: scripts.reduce((acc, s) => acc + s.flowIR.findings.length, 0),
      manuallyEditedScriptCount,
      flowTypeOverrideCount,
    },
    scripts,
    scriptsByKey,
    masterGenesysMermaid: '',
    masterGenesysNodeMetaById: {},
    auditReport,
  };

  result.masterGenesysMermaid = generateWorkspaceOverviewGenesysMermaid(result);
  return result;
}

export interface GenesysAdminPrerequisitesDocument {
  schemaVersion: '1.0';
  generatedAt: string;
  mode: 'placeholder' | 'strict-resolved-holiday' | 'strict-review';
  overallReadiness: GenesysReadinessLevel;
  /** GEN-15: Transparentes Verify-Gate-Metadatenobjekt (trennt Offline-Heuristik von echter Archy-CLI-Verifikation). */
  verificationGate: {
    archyCliAvailableInBrowser: false;
    verificationMode: 'offline_heuristic_calibrated';
    pendingCliVerifyScriptCount: number;
    offlineHeuristicValidatedCount: number;
    cliCommandTemplate: string;
    note: string;
  };
  /** GEN-16: Zusammenfassung aktiver manueller Projekt-Overrides (Studio <-> ZIP <-> Callflow.html). */
  projectOverrides?: {
    hasActiveOverrides: boolean;
    customYamlScriptKeys: string[];
    flowTypeOverridesByScriptKey: Record<string, GenesysTargetFlowType>;
    targetClassificationOverrides: Record<string, TargetClassificationOverrideKind>;
    holidayVariableOverrideCount: number;
    holidayLookupTarget: HolidayLookupTargetKind;
    resolvedTargetEnabled: boolean;
  };
  /** GEN-13 / GEN-17: Sprach-, Divisions- und Prompt-Bindungskontext für nachgelagerte Provisioning-Vorlagen. */
  defaultLanguage?: string;
  targetDivision?: string;
  audioBindingMode?: AudioBindingMode;
  /** GEN-17: Index-Verweis auf die vorbereitenden maschinenlesbaren Admin-Provisioning-Vorlagen im Exportpaket. */
  provisioningTemplates?: {
    preparatoryTemplateOnly: true;
    manifestPath: string;
    artifactPaths: string[];
    counts: GenesysAdminProvisioningManifest['counts'];
  };
  /** GEN-18: Index-Verweis auf UAT-Pfadmatrix und optionale vorbereitende Reporting-Hinweise aus FlowIR. */
  uatAndReporting?: {
    optionalPreparatoryOnly: true;
    productionKpiConfigured: false;
    artifactPaths: string[];
    totalFlows: number;
    totalUatPaths: number;
    genericFallbackPaths: number;
    pathsWithFindings: number;
    milestoneHintCount: number;
    outcomeHintCount: number;
  };
  counts: GenesysFlowFeasibilityReport['counts'] & {
    totalScripts: number;
    commonModuleCount: number;
    inQueueCompanionFlows: number;
    yamlValidScriptCount: number;
    yamlErrorCount: number;
    pendingArchyCliVerifyCount: number;
    offlineHeuristicValidatedCount: number;
    manuallyEditedScriptCount?: number;
    flowTypeOverrideCount?: number;
  };
  adminChecklist: GenesysAdminChecklistItem[];
  detectedPatterns: Array<{
    patternId: string;
    title: string;
    category: GenesysFeasibilityCategory;
    feasibility: GenesysFeasibilityLevel;
    feasibilityLabel: string;
    occurrences: number;
    contextSummary: string;
    affectedScripts: GenesysDetectedFeasibilityItem['affectedScripts'];
    adminSteps: string[];
  }>;
  scripts: Array<{
    scriptNumber: string;
    cleanName: string;
    fileName: string;
    targetFlowType: GenesysTargetFlowType;
    flowTypeOverridden?: boolean;
    archyFilename: string;
    isManuallyEditedYaml?: boolean;
    inQueueArchyFilename?: string;
    yamlValid: boolean;
    inQueueYamlValid?: boolean;
    yamlVerificationStatus: ArchyVerificationStatus;
    inQueueYamlVerificationStatus?: ArchyVerificationStatus;
    requiresArchyCliVerification: boolean;
    cliVerifyCommandHint: string;
    inQueueCliVerifyCommandHint?: string;
    readiness: GenesysReadinessLevel;
  }>;
}

/**
 * Erzeugt ein deterministisches, secret-bereinigtes Admin-Voraussetzungs-Manifest
 * (`admin-prerequisites.json`) auf Basis des Workspace-Feasibility-Reports.
 */
export function buildGenesysAdminPrerequisitesExport(
  translation: GenesysWorkspaceTranslation
): GenesysAdminPrerequisitesDocument {
  const feasibility = buildGenesysFeasibilityReportForWorkspace(translation);
  const workspaceSecrets = Array.from(
    new Set(translation.scripts.flatMap((s) => getScriptSecretLiterals(s)))
  );
  const redactStr = (val: string) => redactTextWithSecretLiterals(val, workspaceSecrets);
  const inQueueCompanionFlows = translation.scripts.filter((s) =>
    Boolean(s.inQueueArchyYaml || s.inQueueArchyFilename)
  ).length;
  const pendingArchyCliVerifyCount = translation.scripts.filter(
    (s) =>
      s.yamlValidation.verificationStatus === 'pending_archy_cli_verify' ||
      s.inQueueYamlValidation?.verificationStatus === 'pending_archy_cli_verify'
  ).length;
  const offlineHeuristicValidatedCount = translation.scripts.filter(
    (s) =>
      s.yamlValidation.isValid &&
      (!s.inQueueYamlValidation || s.inQueueYamlValidation.isValid)
  ).length;
  const manuallyEditedScriptKeys = translation.scripts
    .filter((s) => Boolean(s.isManuallyEditedYaml))
    .map((s) => s.scriptKey);
  const flowTypeOverrideCount = translation.scripts.filter((s) =>
    Boolean(s.flowTypeOverridden)
  ).length;
  const normOverrides = normalizeGenesysProjectOverrides({
    customYamlByScriptKey: translation.projectOverrides?.customYamlByScriptKey,
    flowTypeOverridesByScriptKey: translation.projectOverrides?.flowTypeOverridesByScriptKey,
    targetClassificationOverrides:
      translation.projectOverrides?.targetClassificationOverrides ||
      translation.targetClassificationOverrides,
    holidayMappingOverrides:
      translation.projectOverrides?.holidayMappingOverrides || translation.resolvedTargetConfig,
  });
  const holidayVariableOverrideCount = Object.keys(
    normOverrides.holidayMappingOverrides.variableMappings || {}
  ).length;
  const hasActiveOverrides =
    manuallyEditedScriptKeys.length > 0 ||
    Object.keys(normOverrides.customYamlByScriptKey).length > 0 ||
    Object.keys(normOverrides.flowTypeOverridesByScriptKey).length > 0 ||
    Object.keys(normOverrides.targetClassificationOverrides).length > 0 ||
    holidayVariableOverrideCount > 0;

  const provisioningBundle = buildGenesysAdminProvisioningExport(translation);
  const uatReportingBundle = buildGenesysUatAndReportingExport(translation);
  const modeValue: GenesysAdminPrerequisitesDocument['mode'] = translation.compatibilityStubMode
    ? 'placeholder'
    : translation.resolvedTargetMode
    ? 'strict-resolved-holiday'
    : 'strict-review';

  const doc: GenesysAdminPrerequisitesDocument = {
    schemaVersion: '1.0',
    generatedAt: translation.generatedAt,
    mode: modeValue,
    overallReadiness: translation.overallReadiness,
    defaultLanguage: translation.defaultLanguage || DEFAULT_ARCHY_LANGUAGE,
    ...(translation.targetDivision ? { targetDivision: redactStr(translation.targetDivision) } : {}),
    audioBindingMode: translation.audioBindingMode || DEFAULT_AUDIO_BINDING_MODE,
    verificationGate: {
      archyCliAvailableInBrowser: false,
      verificationMode: 'offline_heuristic_calibrated',
      pendingCliVerifyScriptCount: pendingArchyCliVerifyCount,
      offlineHeuristicValidatedCount,
      cliCommandTemplate: 'archy validate --file archy-flows/<FlowName>.yaml',
      note: 'Offline-4-Stufen-Schema-Validierung erfolgreich ausgeführt. Da im Browser-/Offline-Repo keine echte Archy-CLI oder Genesys-Zielorganisation angebunden ist, müssen Flows mit Status "pending_archy_cli_verify" vor dem Import mit "archy validate --file <yaml>" gegen die Zielorganisation verifiziert werden.',
    },
    projectOverrides: {
      hasActiveOverrides,
      customYamlScriptKeys: Array.from(
        new Set([
          ...manuallyEditedScriptKeys,
          ...Object.keys(normOverrides.customYamlByScriptKey),
        ])
      ),
      flowTypeOverridesByScriptKey: normOverrides.flowTypeOverridesByScriptKey,
      targetClassificationOverrides: normOverrides.targetClassificationOverrides,
      holidayVariableOverrideCount,
      holidayLookupTarget: normOverrides.holidayMappingOverrides.holidayLookupTarget || 'dataAction',
      resolvedTargetEnabled: Boolean(normOverrides.holidayMappingOverrides.enabled),
    },
    ...(provisioningBundle.manifest.artifacts.length > 0
      ? {
          provisioningTemplates: {
            preparatoryTemplateOnly: true as const,
            manifestPath: 'provisioning/provisioning-manifest.json',
            artifactPaths: provisioningBundle.manifest.artifacts.map((a) => a.path),
            counts: provisioningBundle.manifest.counts,
          },
        }
      : {}),
    ...(uatReportingBundle.counts.totalFlows > 0
      ? {
          uatAndReporting: {
            optionalPreparatoryOnly: true as const,
            productionKpiConfigured: false as const,
            artifactPaths: Object.keys(uatReportingBundle.files),
            ...uatReportingBundle.counts,
          },
        }
      : {}),
    counts: {
      ...feasibility.counts,
      totalScripts: translation.summary.totalScripts,
      commonModuleCount: translation.summary.commonModuleCount,
      inQueueCompanionFlows,
      yamlValidScriptCount: translation.summary.yamlValidScriptCount,
      yamlErrorCount: translation.summary.yamlErrorCount,
      pendingArchyCliVerifyCount,
      offlineHeuristicValidatedCount,
      manuallyEditedScriptCount: manuallyEditedScriptKeys.length,
      flowTypeOverrideCount,
    },
    adminChecklist: feasibility.adminChecklist.map((item) => ({
      objectType: item.objectType,
      name: redactStr(item.name),
      usedByScripts: item.usedByScripts.map((u) => redactStr(u)),
      actionNote: redactStr(item.actionNote),
      requiredBeforePublish: item.requiredBeforePublish,
    })),
    detectedPatterns: feasibility.detectedItems.map((det) => {
      const pat = GENESYS_FEASIBILITY_BY_ID[det.patternId];
      return {
        patternId: det.patternId,
        title: pat?.title || det.patternId,
        category: pat?.category || 'Daten & Integrationen',
        feasibility: pat?.feasibility || 'redesign',
        feasibilityLabel: pat?.feasibilityLabel || 'Redesign',
        occurrences: det.occurrences,
        contextSummary: redactStr(det.contextSummary),
        affectedScripts: det.affectedScripts.map((as) => ({
          scriptNumber: as.scriptNumber,
          cleanName: as.cleanName,
          lines: [...as.lines],
          ...(as.detail ? { detail: redactStr(as.detail) } : {}),
        })),
        adminSteps: (pat?.adminSteps || []).map((st) => redactStr(st)),
      };
    }),
    scripts: translation.scripts.map((s) => ({
      scriptNumber: s.scriptNumber,
      cleanName: s.cleanName,
      fileName: s.fileName,
      targetFlowType: s.targetFlowType || 'inboundCall',
      ...(s.flowTypeOverridden ? { flowTypeOverridden: true } : {}),
      archyFilename: s.archyFilename,
      ...(s.isManuallyEditedYaml ? { isManuallyEditedYaml: true } : {}),
      ...(s.inQueueArchyFilename
        ? {
            inQueueArchyFilename: s.inQueueArchyFilename,
            inQueueYamlValid: s.inQueueYamlValidation ? s.inQueueYamlValidation.isValid : true,
            inQueueYamlVerificationStatus:
              s.inQueueYamlValidation?.verificationStatus || 'pending_archy_cli_verify',
            inQueueCliVerifyCommandHint:
              s.inQueueYamlValidation?.cliVerifyCommandHint ||
              buildArchyCliVerifyCommandHint(s.inQueueArchyFilename),
          }
        : {}),
      yamlValid: s.yamlValidation.isValid,
      yamlVerificationStatus: s.yamlValidation.verificationStatus,
      requiresArchyCliVerification: Boolean(
        s.yamlValidation.requiresArchyCliVerification ||
          s.inQueueYamlValidation?.requiresArchyCliVerification
      ),
      cliVerifyCommandHint:
        s.yamlValidation.cliVerifyCommandHint ||
        buildArchyCliVerifyCommandHint(s.archyFilename),
      readiness: s.readiness,
    })),
  };

  return doc;
}

/**
 * GEN-17: Erzeugt das vollständige, secret-bereinigte Paket maschinenlesbarer, vorbereitender
 * Admin-Provisioning-Vorlagen (`provisioning/*`) direkt aus einem GenesysWorkspaceTranslation-Objekt.
 */
export function buildGenesysAdminProvisioningExport(
  translation: GenesysWorkspaceTranslation
): GenesysAdminProvisioningBundle {
  const feasibility = buildGenesysFeasibilityReportForWorkspace(translation);
  const workspaceSecrets = Array.from(
    new Set(translation.scripts.flatMap((s) => getScriptSecretLiterals(s)))
  );
  const redactStr = (val: string) => redactTextWithSecretLiterals(val, workspaceSecrets);
  const redactedChecklist: GenesysAdminChecklistItem[] = feasibility.adminChecklist.map((item) => ({
    objectType: item.objectType,
    name: redactStr(item.name),
    usedByScripts: item.usedByScripts.map((u) => redactStr(u)),
    actionNote: redactStr(item.actionNote),
    requiredBeforePublish: item.requiredBeforePublish,
  }));

  const sourceMode = translation.compatibilityStubMode
    ? 'placeholder'
    : translation.resolvedTargetMode
    ? 'strict-resolved-holiday'
    : 'strict-review';

  const redactedScripts = translation.scripts.map((s) => ({
    scriptNumber: s.scriptNumber,
    cleanName: redactStr(s.cleanName),
    fileName: redactStr(s.fileName),
    isEntryPoint: s.isEntryPoint,
    isCommonModuleTarget: s.isCommonModuleTarget,
    targetFlowType: s.targetFlowType,
    inQueueArchyYaml: s.inQueueArchyYaml ? 'present' : undefined,
    warnings: [],
    actions: s.actions.map((a) => ({
      kind: a.kind,
      avayaCommand: redactStr(a.avayaCommand),
      genesysLabel: redactStr(a.genesysLabel),
      lineNumber: a.lineNumber,
      target: a.target ? redactStr(a.target) : undefined,
      targetSlug: a.targetSlug ? redactStr(a.targetSlug) : undefined,
      skills: a.skills ? a.skills.map((sk) => redactStr(sk)) : undefined,
      languageCode: a.languageCode,
    })),
    flowIR: s.flowIR
      ? {
          meta: {
            language: s.flowIR.meta?.language,
            defaultLanguage: s.flowIR.meta?.defaultLanguage,
            supportedLanguages: s.flowIR.meta?.supportedLanguages,
            targetDivision: s.flowIR.meta?.targetDivision
              ? redactStr(s.flowIR.meta.targetDivision)
              : undefined,
          },
        }
      : undefined,
    migrationGraph: s.migrationGraph
      ? {
          diagnostics: {
            resolvedHolidayLookups: (s.migrationGraph.diagnostics?.resolvedHolidayLookups || []).map(
              (rec) => ({
                variableName: redactStr(rec.variableName),
                lookupTarget: rec.lookupTarget,
                targetName: redactStr(rec.targetName),
                booleanVarName: rec.booleanVarName ? redactStr(rec.booleanVarName) : undefined,
              })
            ),
          },
        }
      : undefined,
  }));

  const rawBundle = buildGenesysAdminProvisioningBundleFromChecklist({
    adminChecklist: redactedChecklist,
    scripts: redactedScripts,
    generatedAt: translation.generatedAt,
    sourceMode,
    defaultLanguage: translation.defaultLanguage || DEFAULT_ARCHY_LANGUAGE,
    targetDivision: translation.targetDivision ? redactStr(translation.targetDivision) : undefined,
    audioBindingMode: translation.audioBindingMode || DEFAULT_AUDIO_BINDING_MODE,
  });

  // Final defense-in-depth redaction pass across all serialized file payloads
  const redactedFiles: Record<string, string> = {};
  for (const [relPath, content] of Object.entries(rawBundle.files)) {
    redactedFiles[relPath] = redactStr(content);
  }

  return {
    ...rawBundle,
    files: redactedFiles,
  };
}

/**
 * Packages all generated Genesys Archy YAML files, canonical FlowIR v1.2 JSON files,
 * overview Mermaid diagram, admin-prerequisites.json, optional project-overrides.json (GEN-16),
 * and Readiness README.md into a 100% in-memory ZIP Blob.
 */
export async function exportAllArchyYamlsZipBlob(
  translation: GenesysWorkspaceTranslation,
  options?: { projectOverrides?: Partial<GenesysProjectOverrides> }
): Promise<Blob> {
  const zip = new JSZip();
  const flowsFolder = zip.folder('archy-flows') || zip;
  const graphsFolder = zip.folder('migration-graphs') || zip;
  const usedNames = new Set<string>();

  const mergedOverrides = normalizeGenesysProjectOverrides({
    customYamlByScriptKey: {
      ...(translation.projectOverrides?.customYamlByScriptKey || {}),
      ...(options?.projectOverrides?.customYamlByScriptKey || {}),
    },
    flowTypeOverridesByScriptKey: {
      ...(translation.projectOverrides?.flowTypeOverridesByScriptKey || {}),
      ...(options?.projectOverrides?.flowTypeOverridesByScriptKey || {}),
    },
    targetClassificationOverrides: {
      ...(translation.targetClassificationOverrides || {}),
      ...(translation.projectOverrides?.targetClassificationOverrides || {}),
      ...(options?.projectOverrides?.targetClassificationOverrides || {}),
    },
    holidayMappingOverrides:
      options?.projectOverrides?.holidayMappingOverrides ||
      translation.projectOverrides?.holidayMappingOverrides ||
      translation.resolvedTargetConfig,
  });

  // Resolve effective per-script YAML (supports both pre-applied overrides in translation and export-time overrides)
  const effectiveScripts: GenesysScriptTranslation[] = translation.scripts.map((script) => {
    const canonKey = canonicalScriptMatchKey(script.scriptKey || script.scriptNumber);
    const overrideYaml =
      mergedOverrides.customYamlByScriptKey[script.scriptKey] ||
      mergedOverrides.customYamlByScriptKey[canonKey];
    const hasExtraOverride =
      typeof overrideYaml === 'string' &&
      overrideYaml.trim().length > 0 &&
      overrideYaml !== script.archyYaml;
    if (!hasExtraOverride) {
      return script;
    }
    const nextVal = validateArchyYaml(overrideYaml, { fileName: script.archyFilename });
    return {
      ...script,
      archyYaml: overrideYaml,
      isManuallyEditedYaml: true,
      yamlValidation: nextVal,
    };
  });

  const effectiveTranslation: GenesysWorkspaceTranslation = {
    ...translation,
    scripts: effectiveScripts,
    projectOverrides: mergedOverrides,
    summary: {
      ...translation.summary,
      yamlValidScriptCount: effectiveScripts.filter(
        (s) =>
          s.yamlValidation.isValid &&
          (!s.inQueueYamlValidation || s.inQueueYamlValidation.isValid)
      ).length,
      yamlErrorCount: effectiveScripts.reduce(
        (acc, s) =>
          acc + s.yamlValidation.errors.length + (s.inQueueYamlValidation?.errors.length || 0),
        0
      ),
      manuallyEditedScriptCount: effectiveScripts.filter((s) => Boolean(s.isManuallyEditedYaml))
        .length,
      flowTypeOverrideCount: effectiveScripts.filter((s) => Boolean(s.flowTypeOverridden)).length,
    },
  };

  let inQueueCompanionCount = 0;

  for (const script of effectiveScripts) {
    let baseName = script.cleanName;
    let counter = 2;
    while (usedNames.has(baseName.toLowerCase())) {
      baseName = `${script.cleanName}_${counter}`;
      counter += 1;
    }
    usedNames.add(baseName.toLowerCase());
    flowsFolder.file(`${baseName}.yaml`, script.archyYaml);
    if (script.inQueueArchyYaml) {
      flowsFolder.file(`${baseName}_InQueue.yaml`, script.inQueueArchyYaml);
      inQueueCompanionCount += 1;
    }
    const irDoc: FlowIRDocument = { flowIR: script.flowIR };
    graphsFolder.file(`${baseName}.graph.json`, JSON.stringify(irDoc, null, 2));
  }

  const adminPrerequisites = buildGenesysAdminPrerequisitesExport(effectiveTranslation);
  const provisioningBundle = buildGenesysAdminProvisioningExport(effectiveTranslation);
  const uatReportingBundle = buildGenesysUatAndReportingExport(effectiveTranslation);
  const activeOverrideCounts = countActiveGenesysProjectOverrides(mergedOverrides);
  const manuallyEditedCount = effectiveScripts.filter((s) => Boolean(s.isManuallyEditedYaml)).length;
  const hasAnyOverrides = activeOverrideCounts.totalCount > 0 || manuallyEditedCount > 0;

  const effectiveConfigSummary = normalizeGenesysTranslateUiSettings({
    priorityMappingPolicy: effectiveTranslation.priorityMappingPolicy,
    defaultLanguage: effectiveTranslation.defaultLanguage,
    defaultCountryCallingCode: effectiveTranslation.defaultCountryCallingCode,
    targetDivision: effectiveTranslation.targetDivision,
    audioBindingMode: effectiveTranslation.audioBindingMode,
  });

  const readmeLines: string[] = [
    '# Genesys Cloud Architect (Archy YAML) Migrations-Paket',
    '',
    `- **Erzeugt am:** ${effectiveTranslation.generatedAt}`,
    `- **Gesamt-Migrationsaufwand:** ${formatGenesysEffortLevel(effectiveTranslation.overallReadiness)}`,
    `- **Skripte gesamt:** ${effectiveTranslation.summary.totalScripts} (Gering: ${effectiveTranslation.summary.lowCount} · Mittel: ${effectiveTranslation.summary.mediumCount} · Hoch: ${effectiveTranslation.summary.highCount})`,
    `- **Übersetzungs-Konfiguration (GEN-12/13):** Sprache \`${effectiveConfigSummary.defaultLanguage}\` · Landesvorwahl \`${effectiveConfigSummary.defaultCountryCallingCode}\` · Division \`${effectiveConfigSummary.targetDivision || '— (nicht gesetzt)'}\` · Audio \`${effectiveConfigSummary.audioBindingMode}\` · Prioritäts-Mapping \`${effectiveConfigSummary.priorityMappingPolicy.mode}\` (Avaya 1..${effectiveConfigSummary.priorityMappingPolicy.avayaScaleMax} → Genesys max ${effectiveConfigSummary.priorityMappingPolicy.genesysScaleMax})`,
    `- **Common Module Kandidaten (>= 3 Aufrufe):** ${effectiveTranslation.summary.commonModuleCount}`,
    `- **In-Queue Begleit-Flows (\`*_InQueue.yaml\`):** ${inQueueCompanionCount}`,
    `- **Bereinigte Dead Paths (nach terminalen Aktionen):** ${effectiveTranslation.summary.totalPrunedDeadPaths}`,
    `- **Normalisierte Rufnummern-/CDN-Ziele:** ${effectiveTranslation.summary.totalNormalizedTargets}`,
    `- **Warnungen:** ${effectiveTranslation.summary.totalWarnings} (Rückwärts-GOTO: ${effectiveTranslation.summary.backwardGotoScripts} · Multi-Skillset: ${effectiveTranslation.summary.multiSkillsetScripts} · Broken Links: ${effectiveTranslation.summary.brokenLinks})`,
    `- **Archy-YAML-Validierung (Offline-4-Stufen-Schema):** ${effectiveTranslation.summary.yamlValidScriptCount}/${effectiveTranslation.summary.totalScripts} valide (${effectiveTranslation.summary.yamlErrorCount} Schema-Fehler · ${adminPrerequisites.counts.pendingArchyCliVerifyCount} mit ausstehendem \`archy validate\`-CLI-Gate gegen Zielorg)`,
    `- **Admin-Voraussetzungen:** \`admin-prerequisites.json\` (${adminPrerequisites.counts.adminObjects} Admin-Objekte · ${adminPrerequisites.counts.totalDetected} erkannte Architektur-Muster)`,
    ...(provisioningBundle.manifest.artifacts.length > 0
      ? [
          `- **Admin-Provisioning-Vorlagen (vorbereitend):** \`provisioning/provisioning-manifest.json\` (${provisioningBundle.manifest.counts.totalArtifacts} Dateien · Queues: ${provisioningBundle.manifest.counts.queues} · Skills: ${provisioningBundle.manifest.counts.skills} · Prompts: ${provisioningBundle.manifest.counts.prompts} · Schedules/Emergency: ${provisioningBundle.manifest.counts.scheduleGroups + provisioningBundle.manifest.counts.emergencyGroups} · Data Actions: ${provisioningBundle.manifest.counts.dataActions} · Data Tables CSV: ${provisioningBundle.manifest.counts.dataTables})`,
        ]
      : []),
    ...(uatReportingBundle.counts.totalFlows > 0
      ? [
          `- **UAT-Pfadmatrix & optionale Reporting-Hinweise:** \`uat-reporting/uat-path-matrix.csv\`, \`uat-reporting/uat-path-matrix.json\`, \`uat-reporting/reporting-instrumentation-hints.json\` (${uatReportingBundle.counts.totalUatPaths} UAT-Pfade · ${uatReportingBundle.counts.genericFallbackPaths} generische technische Fallbacks · ${uatReportingBundle.counts.milestoneHintCount} Milestone-Hinweise · ${uatReportingBundle.counts.outcomeHintCount} Outcome-Hinweise)`,
        ]
      : []),
    ...(hasAnyOverrides
      ? [
          `- **Manuelle Projekt-Overrides (\`project-overrides.json\`):** ${manuallyEditedCount} manuell bearbeitete YAMLs · ${activeOverrideCounts.flowTypeOverrideCount} Flow-Typ-Overrides · ${activeOverrideCounts.targetClassificationOverrideCount} Ziel-Overrides · ${activeOverrideCounts.holidayVariableOverrideCount} Holiday-Variable-Overrides`,
        ]
      : []),
    '',
    '| Avaya Datei | Ziel-Flow-Typ | Archy YAML | In-Queue Begleit-Flow | Migrations-Graph (IR) | Migrationsaufwand | YAML-Status | Branches | Dead Paths | Gründe |',
    '| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- |',
  ];

  for (const s of effectiveScripts) {
    const inqErrCount = s.inQueueYamlValidation?.errors.length || 0;
    const totalScriptErrs = s.yamlValidation.errors.length + inqErrCount;
    const allScriptYamlValid =
      s.yamlValidation.isValid && (!s.inQueueYamlValidation || s.inQueueYamlValidation.isValid);
    const yamlBadgeBase = allScriptYamlValid ? 'Valide' : `${totalScriptErrs} Fehler`;
    const yamlBadge = s.isManuallyEditedYaml
      ? `${yamlBadgeBase} (**Manuell bearbeitet**)`
      : yamlBadgeBase;
    const flowTypeBase = GENESYS_FLOW_TYPE_LABELS[s.targetFlowType || 'inboundCall'];
    const flowTypeLabel = s.flowTypeOverridden ? `${flowTypeBase} (Override)` : flowTypeBase;
    const inqStatus = s.inQueueYamlValidation
      ? s.inQueueYamlValidation.isValid
        ? ' (Valide)'
        : ` (${inqErrCount} Fehler)`
      : '';
    const inqCell = s.inQueueArchyFilename
      ? `\`archy-flows/${s.inQueueArchyFilename}\`${inqStatus}`
      : '—';
    readmeLines.push(
      `| \`${s.fileName}\` | ${flowTypeLabel} | \`archy-flows/${s.archyFilename}\` | ${inqCell} | \`migration-graphs/${s.cleanName}.graph.json\` | **${formatGenesysEffortLevel(s.readiness)}** | ${yamlBadge} | ${s.migrationGraph.diagnostics.branchNodeCount} | ${s.metrics.prunedDeadPathCount} | ${s.readinessReasons.join('; ')} |`
    );
  }

  const workspaceSecrets = Array.from(
    new Set(effectiveScripts.flatMap((s) => getScriptSecretLiterals(s)))
  );
  const redactZip = (val: string) => redactTextWithSecretLiterals(val, workspaceSecrets);

  zip.file('README.md', redactZip(readmeLines.join('\n')));
  zip.file('genesys-overview.mmd', redactZip(effectiveTranslation.masterGenesysMermaid));
  zip.file('admin-prerequisites.json', redactZip(JSON.stringify(adminPrerequisites, null, 2)));
  for (const [relPath, content] of Object.entries(provisioningBundle.files)) {
    zip.file(relPath, redactZip(content));
  }
  for (const [relPath, content] of Object.entries(uatReportingBundle.files)) {
    zip.file(relPath, redactZip(content));
  }
  if (hasAnyOverrides) {
    zip.file(
      'project-overrides.json',
      redactZip(
        JSON.stringify(
          {
            schemaVersion: '1.0',
            generatedAt: effectiveTranslation.generatedAt,
            overrides: mergedOverrides,
          },
          null,
          2
        )
      )
    );
  }

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export interface GenesysWorkspaceUatAndReportingBundle {
  schemaVersion: '1.0';
  generatedAt: string;
  optionalPreparatoryOnly: true;
  productionKpiConfigured: false;
  disclaimer: string;
  counts: {
    totalFlows: number;
    totalUatPaths: number;
    genericFallbackPaths: number;
    pathsWithFindings: number;
    milestoneHintCount: number;
    outcomeHintCount: number;
  };
  uatMatrices: FlowIRUatPathMatrix[];
  uatMatrixCsv: string;
  reportingPlans: FlowIRReportingInstrumentationPlan[];
  /** Deterministische Map (`uat-reporting/...`) -> secret-bereinigter JSON/CSV-Inhalt. */
  files: Record<string, string>;
}

/**
 * GEN-18: Erzeugt aus allen FlowIR-Dokumenten des Workspaces die deterministische,
 * secret-bereinigte UAT-Pfadmatrix (JSON + CSV) sowie optionale vorbereitende
 * Reporting-Instrumentierungs-Hinweise (`addFlowMilestone` / `setFlowOutcome`).
 */
export function buildGenesysUatAndReportingExport(
  translation: GenesysWorkspaceTranslation,
  options?: { maxPathsPerFlow?: number }
): GenesysWorkspaceUatAndReportingBundle {
  const workspaceSecrets = Array.from(
    new Set(translation.scripts.flatMap((s) => getScriptSecretLiterals(s)))
  );
  const redactStr = (val: string) => redactTextWithSecretLiterals(val, workspaceSecrets);

  const rawMatrices = translation.scripts.map((s) =>
    buildUatPathMatrixFromFlowIR(s.flowIR, { maxPaths: options?.maxPathsPerFlow })
  );
  const rawReportingPlans = translation.scripts.map((s) =>
    buildReportingInstrumentationHintsFromFlowIR(s.flowIR)
  );

  // Redact workspace-specific secrets across serialized JSON/CSV structures
  const uatMatrices: FlowIRUatPathMatrix[] = JSON.parse(redactStr(JSON.stringify(rawMatrices)));
  const reportingPlans: FlowIRReportingInstrumentationPlan[] = JSON.parse(
    redactStr(JSON.stringify(rawReportingPlans))
  );
  const uatMatrixCsv = redactStr(formatUatPathMatrixCsv(uatMatrices));

  const counts = {
    totalFlows: uatMatrices.length,
    totalUatPaths: uatMatrices.reduce((acc, m) => acc + m.totalPaths, 0),
    genericFallbackPaths: uatMatrices.reduce((acc, m) => acc + m.genericFallbackCount, 0),
    pathsWithFindings: uatMatrices.reduce((acc, m) => acc + m.pathsWithFindingsCount, 0),
    milestoneHintCount: reportingPlans.reduce((acc, r) => acc + r.milestoneHints.length, 0),
    outcomeHintCount: reportingPlans.reduce((acc, r) => acc + r.outcomeHints.length, 0),
  };

  const disclaimer =
    'Automatisch aus FlowIR abgeleitete UAT-Pfadmatrix sowie optionale, vorbereitende Reporting-Hinweise (addFlowMilestone / setFlowOutcome). Keine erfundenen Fach-KPIs — unsichere Pfade sind als generische technische Testfaelle gekennzeichnet.';

  const files: Record<string, string> = {};
  if (counts.totalFlows > 0) {
    files['uat-reporting/uat-path-matrix.json'] = redactStr(
      JSON.stringify(
        {
          schemaVersion: '1.0',
          artifactKind: 'workspace_flowir_uat_path_matrix',
          generatedAt: translation.generatedAt,
          optionalPreparatoryOnly: true,
          disclaimer,
          counts: {
            totalFlows: counts.totalFlows,
            totalUatPaths: counts.totalUatPaths,
            genericFallbackPaths: counts.genericFallbackPaths,
            pathsWithFindings: counts.pathsWithFindings,
          },
          flows: uatMatrices,
        },
        null,
        2
      )
    );
    files['uat-reporting/uat-path-matrix.csv'] = uatMatrixCsv;
    files['uat-reporting/reporting-instrumentation-hints.json'] = redactStr(
      JSON.stringify(
        {
          schemaVersion: '1.0',
          artifactKind: 'workspace_optional_reporting_hints',
          generatedAt: translation.generatedAt,
          productionKpiConfigured: false,
          autoEmittedInArchyYaml: false,
          placeholders: REPORTING_INSTRUMENTATION_PLACEHOLDERS,
          disclaimer,
          counts: {
            totalFlows: counts.totalFlows,
            milestoneHintCount: counts.milestoneHintCount,
            outcomeHintCount: counts.outcomeHintCount,
          },
          flows: reportingPlans,
        },
        null,
        2
      )
    );
  }

  return {
    schemaVersion: '1.0',
    generatedAt: translation.generatedAt,
    optionalPreparatoryOnly: true,
    productionKpiConfigured: false,
    disclaimer,
    counts,
    uatMatrices,
    uatMatrixCsv,
    reportingPlans,
    files,
  };
}

// ============================================================================
// ARCHY-CLI-SCHEMA-KALIBRIERUNGS-REFERENZFÄLLE & VERIFY-GATE-RUNNER (GEN-15)
// ============================================================================

export type ArchyCalibrationCaseId =
  | 'inboundCall'
  | 'commonModule'
  | 'inqueueCall'
  | 'switch'
  | 'callDataAction'
  | 'supportedLanguages_user_prompt_ref';

export interface ArchyCalibrationReferenceCase {
  id: ArchyCalibrationCaseId;
  title: string;
  description: string;
  targetFlowType: GenesysTargetFlowType;
  fileName: string;
  expectedHotspots: ArchyCalibrationHotspotId[];
  requiresOrgVerification: boolean;
  archyYaml: string;
  validation: ArchyYamlValidationResult;
}

export interface ArchyCalibrationGateReport {
  allOfflineValid: boolean;
  totalCases: number;
  passedOfflineCount: number;
  pendingCliVerifyCount: number;
  offlineHeuristicOnlyCount: number;
  cliVerifiedCount: number;
  cases: ArchyCalibrationReferenceCase[];
}

function makeCalibrationScriptModule(scriptNumber: string, rawText: string): ScriptModule {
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
    sourceFilename: `${scriptNumber}.s`,
    rawText,
  };
}

/**
 * Erzeugt die 6 kalibrierten Referenzfälle (GEN-15) direkt über die produktive
 * FlowIR-v1.2-Pipeline (`inboundCall`, `commonModule`, `inqueueCall`, `switch`,
 * `callDataAction`, `supportedLanguages` + `user_prompt_ref`) und führt das
 * 4-stufige Offline-Validierungs- und Verify-Gate aus.
 */
export function buildArchyCalibrationReferenceCases(options?: {
  cliVerified?: boolean;
}): ArchyCalibrationReferenceCase[] {
  const cliVerified = options?.cliVerified;

  // 1. inboundCall (collectInput + decision + transferToAcd)
  const inboundWs = translateAvayaWorkspaceToGenesys(
    buildScriptWorkspace([
      makeCalibrationScriptModule(
        'Ref_Inbound_Call',
        `
SECTION Start
  OPEN VOICE SESSION
    PLAY PROMPT VOICE SEGMENT 1001
    COLLECT 1 DIGITS INTO LV_Choice
  END VOICE SESSION
  IF LV_Choice = "1" THEN
    ASSIGN 2 TO PRIORITY
    QUEUE TO SKILLSET Sales_Queue
  ELSE
    DISCONNECT
  END IF
`
      ),
    ])
  );
  const inboundScript = inboundWs.scripts[0];
  const inboundVal = validateArchyYaml(inboundScript.archyYaml, {
    fileName: inboundScript.archyFilename,
    cliVerified,
  });

  // 2. commonModule (>= 3 incoming calls, isInput/isOutput flow variables, endTask)
  const commonWs = translateAvayaWorkspaceToGenesys(
    buildScriptWorkspace([
      makeCalibrationScriptModule('Caller_1', 'SECTION Start\n  EXECUTE Ref_Common_Module\n  DISCONNECT\n'),
      makeCalibrationScriptModule('Caller_2', 'SECTION Start\n  EXECUTE Ref_Common_Module\n  DISCONNECT\n'),
      makeCalibrationScriptModule('Caller_3', 'SECTION Start\n  EXECUTE Ref_Common_Module\n  DISCONNECT\n'),
      makeCalibrationScriptModule(
        'Ref_Common_Module',
        `
SECTION Start
  IF CV_CustomerTier = "VIP" THEN
    ASSIGN "PRIORITY_HIGH" TO CV_RoutingTag
  ELSE
    ASSIGN "PRIORITY_STD" TO CV_RoutingTag
  END IF
`
      ),
    ])
  );
  const commonScript = commonWs.scripts.find((s) => s.scriptNumber === 'Ref_Common_Module')!;
  const commonVal = validateArchyYaml(commonScript.archyYaml, {
    fileName: commonScript.archyFilename,
    cliVerified,
  });

  // 3. inqueueCall (structured loop + holdMusic with duration + setPriority + createCallback)
  const inqueueWs = translateAvayaWorkspaceToGenesys(
    buildScriptWorkspace([
      makeCalibrationScriptModule(
        'Ref_InQueue_Host',
        `
SECTION Start
  QUEUE TO SKILLSET Service_Queue
  GIVE MUSIC Hold_Music_Main
  WAIT 20
  ASSIGN 1 TO PRIORITY
  OFFER CALLBACK Service_Callback_Queue
`
      ),
    ])
  );
  const inqueueHost = inqueueWs.scripts[0];
  const inqueueYaml = inqueueHost.inQueueArchyYaml || '';
  const inqueueFile = inqueueHost.inQueueArchyFilename || 'Ref_InQueue_Host_InQueue.yaml';
  const inqueueVal = validateArchyYaml(inqueueYaml, {
    fileName: inqueueFile,
    cliVerified,
  });

  // 4. switch (WHERE ... EQUALS -> switch with evaluate.firstTrue, cases[].case.value.exp, default.actions)
  const switchWs = translateAvayaWorkspaceToGenesys(
    buildScriptWorkspace([
      makeCalibrationScriptModule(
        'Ref_Switch_Flow',
        `
SECTION Start
  ASSIGN "DE" TO CV_RegionCode
  WHERE CV_RegionCode EQUALS
    VALUE "DE":
      QUEUE TO SKILLSET Support_DE
    VALUE "AT":
      QUEUE TO SKILLSET Support_AT
    DEFAULT:
      DISCONNECT
  END WHERE
`
      ),
    ])
  );
  const switchScript = switchWs.scripts[0];
  const switchVal = validateArchyYaml(switchScript.archyYaml, {
    fileName: switchScript.archyFilename,
    cliVerified,
  });

  // 5. callDataAction (external API integration with dataAction.category/dataAction, inputs, successOutputs, outputs.success/failure/timeout)
  const dataActionWs = translateAvayaWorkspaceToGenesys(
    buildScriptWorkspace([
      makeCalibrationScriptModule(
        'Ref_DataAction_Flow',
        `
SECTION Start
  SEND REQUEST Oracle_CRM_Lookup, "Customer_Profile_Read"
  GET RESPONSE Oracle_CRM_Lookup, CV_OracleStatus
  IF CV_OracleStatus = "OK" THEN
    QUEUE TO SKILLSET CRM_Verified_Queue
  ELSE
    DISCONNECT
  END IF
`
      ),
    ])
  );
  const dataActionScript = dataActionWs.scripts[0];
  const dataActionVal = validateArchyYaml(dataActionScript.archyYaml, {
    fileName: dataActionScript.archyFilename,
    cliVerified,
  });

  // 6. supportedLanguages + user_prompt_ref + targetDivision
  const langPromptWs = translateAvayaWorkspaceToGenesys(
    buildScriptWorkspace([
      makeCalibrationScriptModule(
        'Ref_Lang_Prompt_Flow',
        `
SECTION Start
  SET LANGUAGE en-us
  GIVE RAN Welcome_Greeting_Prompt
  QUEUE TO SKILLSET International_Desk
`
      ),
    ]),
    {
      defaultLanguage: 'de-de',
      targetDivision: 'Europe_Service_Div',
      audioBindingMode: 'user_prompt_ref',
    }
  );
  const langPromptScript = langPromptWs.scripts[0];
  const langPromptVal = validateArchyYaml(langPromptScript.archyYaml, {
    fileName: langPromptScript.archyFilename,
    cliVerified,
  });

  return [
    {
      id: 'inboundCall',
      title: 'Inbound Call Flow (collectInput, decision, transferToAcd)',
      description:
        'Standard-Inbound-Routing mit DTMF-Erfassung, Bedingungsprüfung und ACD-Queue-Transfer inkl. übernommener Startpriorität.',
      targetFlowType: 'inboundCall',
      fileName: inboundScript.archyFilename,
      expectedHotspots: ['flowRoot:inboundCall', 'audio:tts_placeholder'],
      requiresOrgVerification: true,
      archyYaml: inboundScript.archyYaml,
      validation: inboundVal,
    },
    {
      id: 'commonModule',
      title: 'Common Module Flow (isInput/isOutput & endTask)',
      description:
        'Wiederverwendbares Common Module ohne externe Org-Objekte mit Flow-Level-Schnittstellenparametern (isInput/isOutput) und endTask.',
      targetFlowType: 'commonModule',
      fileName: commonScript.archyFilename,
      expectedHotspots: ['flowRoot:commonModule', 'variable:commonModuleInputOutput'],
      requiresOrgVerification: false,
      archyYaml: commonScript.archyYaml,
      validation: commonVal,
    },
    {
      id: 'inqueueCall',
      title: 'In-Queue Call Flow (loop, holdMusic.duration, setPriority, createCallback)',
      description:
        'Strukturierter In-Queue-Warteflow mit loop-Template, holdMusic-Dauer aus WAIT, dynamischer Prioritätserhöhung und Callback-Angebot.',
      targetFlowType: 'inqueueCall',
      fileName: inqueueFile,
      expectedHotspots: ['flowRoot:inqueueCall', 'action:holdMusicDuration', 'audio:tts_placeholder'],
      requiresOrgVerification: true,
      archyYaml: inqueueYaml,
      validation: inqueueVal,
    },
    {
      id: 'switch',
      title: 'Switch-Verzweigung (evaluate.firstTrue, cases[].case.value.exp, default)',
      description:
        'Mehrwege-Verzweigung mit Archy-konformer evaluate.firstTrue-Auswertung, typisierten case.value.exp-Ausdrücken und default-Pfad.',
      targetFlowType: 'inboundCall',
      fileName: switchScript.archyFilename,
      expectedHotspots: ['flowRoot:inboundCall', 'action:switch'],
      requiresOrgVerification: true,
      archyYaml: switchScript.archyYaml,
      validation: switchVal,
    },
    {
      id: 'callDataAction',
      title: 'Web Services / Oracle Data Action (inputs, successOutputs, 3-Wege-outputs)',
      description:
        'Externe Integration mit dataAction.category/dataAction, typisierten inputs, Flow.*-successOutputs sowie success/failure/timeout-Ausgängen.',
      targetFlowType: 'inboundCall',
      fileName: dataActionScript.archyFilename,
      expectedHotspots: ['flowRoot:inboundCall', 'action:callDataAction'],
      requiresOrgVerification: true,
      archyYaml: dataActionScript.archyYaml,
      validation: dataActionVal,
    },
    {
      id: 'supportedLanguages_user_prompt_ref',
      title: 'Mehrsprachigkeit, Division & User-Prompt-Referenz (supportedLanguages + user_prompt_ref)',
      description:
        'Parametrisierter Flow mit supportedLanguages-Block (defaultLanguageSkill.noValue), division und AudioPlaybackOptions(Prompt.<Slug>, true).',
      targetFlowType: 'inboundCall',
      fileName: langPromptScript.archyFilename,
      expectedHotspots: [
        'flowRoot:inboundCall',
        'topLevel:division',
        'topLevel:supportedLanguages',
        'audio:user_prompt_ref',
      ],
      requiresOrgVerification: true,
      archyYaml: langPromptScript.archyYaml,
      validation: langPromptVal,
    },
  ];
}

/**
 * Führt das kalibrierte Archy-Verify-Gate über alle 6 Referenzfälle aus (GEN-15).
 */
export function runArchyCalibrationVerifyGate(options?: {
  cliVerified?: boolean;
}): ArchyCalibrationGateReport {
  const cases = buildArchyCalibrationReferenceCases(options);
  const passedOfflineCount = cases.filter((c) => c.validation.isValid).length;
  const pendingCliVerifyCount = cases.filter(
    (c) => c.validation.verificationStatus === 'pending_archy_cli_verify'
  ).length;
  const offlineHeuristicOnlyCount = cases.filter(
    (c) => c.validation.verificationStatus === 'offline_heuristic_validated'
  ).length;
  const cliVerifiedCount = cases.filter(
    (c) => c.validation.verificationStatus === 'archy_cli_verified'
  ).length;

  return {
    allOfflineValid: passedOfflineCount === cases.length,
    totalCases: cases.length,
    passedOfflineCount,
    pendingCliVerifyCount,
    offlineHeuristicOnlyCount,
    cliVerifiedCount,
    cases,
  };
}

