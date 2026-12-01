/**
 * Zentrale Regel-Registry für Genesys Cloud Architect (Archy YAML),
 * Flow-Typ-Regelmatrix, Validator-Fehlercodes sowie zentrale Finding-/Warning-Codes.
 *
 * Abhängigkeitsrichtung: Reine Konstanten, Typen und zustandslose Regel-Helper ohne
 * Laufzeit-Imports aus Graph-, FlowIR-, Analyzer- oder Feasibility-Modulen.
 */

export const GENESYS_TARGET_FLOW_TYPES = ['inboundCall', 'commonModule', 'inqueueCall'] as const;
export type GenesysTargetFlowType = (typeof GENESYS_TARGET_FLOW_TYPES)[number];

export const GENESYS_FLOW_TYPE_LABELS: Record<GenesysTargetFlowType, string> = {
  inboundCall: 'Inbound Call Flow',
  commonModule: 'Common Module Flow',
  inqueueCall: 'In-Queue Call Flow',
};

export const ARCHY_SUPPORTED_ROOTS = new Set<GenesysTargetFlowType>(GENESYS_TARGET_FLOW_TYPES);

export const BACKWARD_GOTO_LOOP_CLASSES = [
  'post_queue_loop',
  'dtmf_retry_loop',
  'structured_single_entry_loop',
  'unstructured_cycle',
] as const;
export type BackwardGotoLoopClass = (typeof BACKWARD_GOTO_LOOP_CLASSES)[number];

export type PriorityMappingMode = 'raw_with_mandatory_review' | 'inverted_linear';

export interface PriorityMappingPolicy {
  /**
   * 'raw_with_mandatory_review' (Default): Roher Wert (0..10_000_000) wird unverändert übernommen +
   * Pflicht-Review-Finding PRIORITY_SCALE_REVIEW erzeugt (Avaya 1=höchste vs. Genesys höher=höher).
   * 'inverted_linear': Deterministische lineare Invertierung von 1..avayaScaleMax -> genesysScaleMax..1.
   */
  mode: PriorityMappingMode;
  /** Obere Schranke der Avaya-Prioritätsskala bei 'inverted_linear' (Standard = 100). */
  avayaScaleMax?: number;
  /** Obere Schranke der Genesys-Prioritätsskala bei 'inverted_linear' (Standard = 100). */
  genesysScaleMax?: number;
}

export const DEFAULT_PRIORITY_MAPPING_POLICY: Required<PriorityMappingPolicy> = {
  mode: 'raw_with_mandatory_review',
  avayaScaleMax: 100,
  genesysScaleMax: 100,
};

export interface MappedPriorityResult {
  rawPriorityValue: number;
  mappedPriorityValue: number;
  mode: PriorityMappingMode;
  requiresScaleReview: boolean;
  avayaScaleMax: number;
  genesysScaleMax: number;
}

/**
 * Konvertiert einen Avaya-Prioritätswert gemäß PriorityMappingPolicy deterministisch in einen
 * Genesys-Cloud-Prioritätswert (0..10_000_000).
 */
export function mapAvayaPriorityToGenesys(
  rawPriority: number,
  policy?: PriorityMappingPolicy
): MappedPriorityResult {
  const mode: PriorityMappingMode = policy?.mode || DEFAULT_PRIORITY_MAPPING_POLICY.mode;
  const avayaMax = Math.max(
    2,
    Math.min(
      10_000_000,
      Math.round(policy?.avayaScaleMax ?? DEFAULT_PRIORITY_MAPPING_POLICY.avayaScaleMax)
    )
  );
  const genesysMax = Math.max(
    2,
    Math.min(
      10_000_000,
      Math.round(policy?.genesysScaleMax ?? DEFAULT_PRIORITY_MAPPING_POLICY.genesysScaleMax)
    )
  );
  const cleanRaw = Number.isFinite(rawPriority)
    ? Math.max(0, Math.min(10_000_000, Math.round(rawPriority)))
    : 50;

  if (mode === 'inverted_linear') {
    const clampedAvaya = Math.max(1, Math.min(avayaMax, cleanRaw));
    const ratio = (clampedAvaya - 1) / (avayaMax - 1);
    const inverted = Math.round(genesysMax - ratio * (genesysMax - 1));
    const mapped = Math.max(1, Math.min(genesysMax, inverted));
    return {
      rawPriorityValue: cleanRaw,
      mappedPriorityValue: mapped,
      mode,
      requiresScaleReview: false,
      avayaScaleMax: avayaMax,
      genesysScaleMax: genesysMax,
    };
  }

  return {
    rawPriorityValue: cleanRaw,
    mappedPriorityValue: cleanRaw,
    mode: 'raw_with_mandatory_review',
    requiresScaleReview: true,
    avayaScaleMax: avayaMax,
    genesysScaleMax: genesysMax,
  };
}

export type AudioBindingMode = 'tts_placeholder' | 'user_prompt_ref';

export const DEFAULT_AUDIO_BINDING_MODE: AudioBindingMode = 'tts_placeholder';
export const DEFAULT_ARCHY_LANGUAGE = 'de-de';
export const DEFAULT_COUNTRY_CALLING_CODE = '+49';

export type TargetClassificationOverrideKind =
  | 'internal-script'
  | 'internal-queue'
  | 'external-e164';

/**
 * Normalisiert eine Ländervorwahl (z. B. "+49", "0043", "41") deterministisch in das Format "+<Ziffern>".
 */
export function normalizeCountryCallingCode(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return DEFAULT_COUNTRY_CALLING_CODE;
  const digits = trimmed.replace(/^00/, '+').replace(/[^\d+]/g, '');
  if (/^\+[1-9]\d{0,3}$/.test(digits)) {
    return digits;
  }
  const pureDigits = trimmed.replace(/\D/g, '').replace(/^0+/, '');
  if (/^[1-9]\d{0,3}$/.test(pureDigits)) {
    return `+${pureDigits}`;
  }
  return DEFAULT_COUNTRY_CALLING_CODE;
}

const AVAYA_LANGUAGE_ALIAS_MAP: Record<string, string> = {
  de: 'de-de',
  deu: 'de-de',
  ger: 'de-de',
  deutsch: 'de-de',
  german: 'de-de',
  de_de: 'de-de',
  'de-de': 'de-de',
  de_at: 'de-at',
  'de-at': 'de-at',
  de_ch: 'de-ch',
  'de-ch': 'de-ch',
  en: 'en-us',
  eng: 'en-us',
  english: 'en-us',
  englisch: 'en-us',
  en_us: 'en-us',
  'en-us': 'en-us',
  en_gb: 'en-gb',
  'en-gb': 'en-gb',
  uk: 'en-gb',
  fr: 'fr-fr',
  fra: 'fr-fr',
  fre: 'fr-fr',
  french: 'fr-fr',
  franzoesisch: 'fr-fr',
  französisch: 'fr-fr',
  fr_fr: 'fr-fr',
  'fr-fr': 'fr-fr',
  es: 'es-es',
  spa: 'es-es',
  spanish: 'es-es',
  spanisch: 'es-es',
  es_es: 'es-es',
  'es-es': 'es-es',
  it: 'it-it',
  ita: 'it-it',
  italian: 'it-it',
  italienisch: 'it-it',
  it_it: 'it-it',
  'it-it': 'it-it',
  nl: 'nl-nl',
  nld: 'nl-nl',
  dut: 'nl-nl',
  dutch: 'nl-nl',
  niederlaendisch: 'nl-nl',
  niederländisch: 'nl-nl',
  nl_nl: 'nl-nl',
  'nl-nl': 'nl-nl',
  pl: 'pl-pl',
  pol: 'pl-pl',
  polish: 'pl-pl',
  polnisch: 'pl-pl',
  pl_pl: 'pl-pl',
  'pl-pl': 'pl-pl',
  tr: 'tr-tr',
  tur: 'tr-tr',
  turkish: 'tr-tr',
  tuerkisch: 'tr-tr',
  türkisch: 'tr-tr',
  tr_tr: 'tr-tr',
  'tr-tr': 'tr-tr',
  pt: 'pt-pt',
  por: 'pt-pt',
  portuguese: 'pt-pt',
  portugiesisch: 'pt-pt',
  pt_pt: 'pt-pt',
  'pt-pt': 'pt-pt',
  pt_br: 'pt-br',
  'pt-br': 'pt-br',
};

export interface NormalizedAvayaLanguageResult {
  languageCode: string;
  isMapped: boolean;
  rawLanguage: string;
}

/**
 * Normalisiert einen Sprachcode oder Alias (z. B. "DE", "ENGLISH", "fr-fr") in einen gültigen
 * Genesys-Cloud-Archy-Sprachtag (`xx-yy`). Unbekannte Codes fallen auf `defaultLanguage` zurück
 * und liefern `isMapped: false` (für `UNMAPPED_LANGUAGE_CODE`).
 */
export function normalizeAvayaLanguageCode(
  rawLang: string,
  defaultLanguage = DEFAULT_ARCHY_LANGUAGE
): NormalizedAvayaLanguageResult {
  const cleanDefault = /^[a-z]{2}-[a-z]{2}$/i.test((defaultLanguage || '').trim())
    ? defaultLanguage.trim().toLowerCase()
    : DEFAULT_ARCHY_LANGUAGE;
  const rawTrimmed = (rawLang || '').trim().replace(/^["']|["']$/g, '');
  const lower = rawTrimmed.toLowerCase();
  if (!lower) {
    return { languageCode: cleanDefault, isMapped: true, rawLanguage: rawTrimmed };
  }
  const directAlias = AVAYA_LANGUAGE_ALIAS_MAP[lower];
  if (directAlias) {
    return { languageCode: directAlias, isMapped: true, rawLanguage: rawTrimmed };
  }
  const hyphenated = lower.replace(/_/g, '-');
  if (/^[a-z]{2}-[a-z]{2}$/.test(hyphenated)) {
    return { languageCode: hyphenated, isMapped: true, rawLanguage: rawTrimmed };
  }
  return {
    languageCode: cleanDefault,
    isMapped: false,
    rawLanguage: rawTrimmed,
  };
}

/**
 * Kanonische FlowIR-Finding-Codes (Single Source of Truth für Graph, FlowIR, Validator & Guide).
 */
export const FINDING_CODES = {
  VAR_USED_BEFORE_SET: 'VAR_USED_BEFORE_SET',
  TERMINAL_PATH_CONTINUES: 'TERMINAL_PATH_CONTINUES',
  EMPTY_BRANCH: 'EMPTY_BRANCH',
  DUMMY_CONDITION: 'DUMMY_CONDITION',
  MISSING_CONDITION_SOURCE: 'MISSING_CONDITION_SOURCE',
  SWITCH_WITHOUT_SOURCE: 'SWITCH_WITHOUT_SOURCE',
  UNRESOLVED_TRANSFER_TARGET: 'UNRESOLVED_TRANSFER_TARGET',
  UNRESOLVED_INTEGRATION_OUTPUT: 'UNRESOLVED_INTEGRATION_OUTPUT',
  SECTION_RENDERED_BLINDLY: 'SECTION_RENDERED_BLINDLY',
  MISSING_ERROR_PATH: 'MISSING_ERROR_PATH',
  MISSING_TIMEOUT_PATH: 'MISSING_TIMEOUT_PATH',
  INVALID_ENTRY_NODE: 'INVALID_ENTRY_NODE',
  BROKEN_TRANSITION_REF: 'BROKEN_TRANSITION_REF',
  TERMINAL_HAS_OUTGOING: 'TERMINAL_HAS_OUTGOING',
  UNREACHABLE_NODE: 'UNREACHABLE_NODE',
  VARIABLE_UNDECLARED: 'VARIABLE_UNDECLARED',
  MISSING_SUBFLOW_SOURCE: 'MISSING_SUBFLOW_SOURCE',
  POTENTIAL_BRANCH_FALLTHROUGH: 'POTENTIAL_BRANCH_FALLTHROUGH',
  DUPLICATE_HOLIDAY_LOGIC: 'DUPLICATE_HOLIDAY_LOGIC',
  HOLIDAY_LOOKUP_RESOLVED: 'HOLIDAY_LOOKUP_RESOLVED',
  DATE_COMPARISON_SEMANTIC_REVIEW: 'DATE_COMPARISON_SEMANTIC_REVIEW',
  WAIT_UNMAPPED_ACTIVE_PATH: 'WAIT_UNMAPPED_ACTIVE_PATH',
  WAIT_SOURCE_ONLY_HINT: 'WAIT_SOURCE_ONLY_HINT',
  UNRESOLVED_TASK_REF: 'UNRESOLVED_TASK_REF',
  DUPLICATE_VARIABLE_SCOPE: 'DUPLICATE_VARIABLE_SCOPE',
  UNREACHABLE_TASK_PRUNED: 'UNREACHABLE_TASK_PRUNED',
  FLIXCHECK_HARDCODED_SECRET: 'FLIXCHECK_HARDCODED_SECRET',
  FLIXCHECK_API_V1_DEPRECATED: 'FLIXCHECK_API_V1_DEPRECATED',
  INTEGRATION_NO_RESPONSE_HANDLER: 'INTEGRATION_NO_RESPONSE_HANDLER',
  INTEGRATION_NO_ERROR_FALLBACK: 'INTEGRATION_NO_ERROR_FALLBACK',
  FLIXCHECK_MISSING_CONTRACT_FIELDS: 'FLIXCHECK_MISSING_CONTRACT_FIELDS',
  COMMON_MODULE_TRANSFER_FORBIDDEN: 'COMMON_MODULE_TRANSFER_FORBIDDEN',
  IN_QUEUE_COMPLEX_LOGIC_REVIEW: 'IN_QUEUE_COMPLEX_LOGIC_REVIEW',
  UNSTRUCTURED_GOTO_CYCLE: 'UNSTRUCTURED_GOTO_CYCLE',
  PRIORITY_SCALE_REVIEW: 'PRIORITY_SCALE_REVIEW',
  UNMAPPED_LANGUAGE_CODE: 'UNMAPPED_LANGUAGE_CODE',
  CALLBACK_NUMBER_REVIEW: 'CALLBACK_NUMBER_REVIEW',
} as const;

export type FlowIRFindingCode = (typeof FINDING_CODES)[keyof typeof FINDING_CODES];

export type StepProvenanceFindingCode =
  | typeof FINDING_CODES.VAR_USED_BEFORE_SET
  | typeof FINDING_CODES.SWITCH_WITHOUT_SOURCE
  | typeof FINDING_CODES.DUMMY_CONDITION
  | typeof FINDING_CODES.MISSING_CONDITION_SOURCE
  | typeof FINDING_CODES.POTENTIAL_BRANCH_FALLTHROUGH
  | typeof FINDING_CODES.DUPLICATE_HOLIDAY_LOGIC
  | typeof FINDING_CODES.DATE_COMPARISON_SEMANTIC_REVIEW
  | typeof FINDING_CODES.WAIT_UNMAPPED_ACTIVE_PATH
  | typeof FINDING_CODES.WAIT_SOURCE_ONLY_HINT
  | typeof FINDING_CODES.HOLIDAY_LOOKUP_RESOLVED
  | typeof FINDING_CODES.UNRESOLVED_TASK_REF
  | typeof FINDING_CODES.UNREACHABLE_TASK_PRUNED
  | typeof FINDING_CODES.FLIXCHECK_HARDCODED_SECRET
  | typeof FINDING_CODES.FLIXCHECK_API_V1_DEPRECATED
  | typeof FINDING_CODES.INTEGRATION_NO_RESPONSE_HANDLER
  | typeof FINDING_CODES.INTEGRATION_NO_ERROR_FALLBACK
  | typeof FINDING_CODES.FLIXCHECK_MISSING_CONTRACT_FIELDS
  | typeof FINDING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN
  | typeof FINDING_CODES.IN_QUEUE_COMPLEX_LOGIC_REVIEW
  | typeof FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE
  | typeof FINDING_CODES.PRIORITY_SCALE_REVIEW
  | typeof FINDING_CODES.UNMAPPED_LANGUAGE_CODE
  | typeof FINDING_CODES.CALLBACK_NUMBER_REVIEW;

/**
 * Zentrale Genesys-Migrations-Warning-Codes (Graph & Analyzer).
 */
export const WARNING_CODES = {
  BACKWARD_GOTO_LOOP: 'BACKWARD_GOTO_LOOP',
  UNSTRUCTURED_GOTO_CYCLE: 'UNSTRUCTURED_GOTO_CYCLE',
  PRIORITY_SCALE_REVIEW: 'PRIORITY_SCALE_REVIEW',
  UNMAPPED_LANGUAGE_CODE: 'UNMAPPED_LANGUAGE_CODE',
  CALLBACK_NUMBER_REVIEW: 'CALLBACK_NUMBER_REVIEW',
  MULTI_SKILLSET_BULLSEYE: 'MULTI_SKILLSET_BULLSEYE',
  BROKEN_LINK: 'BROKEN_LINK',
  HIGH_EXTERNAL_API_COUNT: 'HIGH_EXTERNAL_API_COUNT',
  IN_QUEUE_FLOW_REQUIRED: 'IN_QUEUE_FLOW_REQUIRED',
  IN_QUEUE_COMPLEX_LOGIC_REVIEW: 'IN_QUEUE_COMPLEX_LOGIC_REVIEW',
  QUEUE_OBSERVATIONS_API: 'QUEUE_OBSERVATIONS_API',
  EMERGENCY_GROUP_REQUIRED: 'EMERGENCY_GROUP_REQUIRED',
  INTERNAL_CDN_NORMALIZED: 'INTERNAL_CDN_NORMALIZED',
  UNREACHABLE_CODE_PRUNED: 'UNREACHABLE_CODE_PRUNED',
  UNPROVEN_VARIABLE_SOURCE: 'UNPROVEN_VARIABLE_SOURCE',
  POTENTIAL_BRANCH_FALLTHROUGH: 'POTENTIAL_BRANCH_FALLTHROUGH',
  DUPLICATE_HOLIDAY_LOGIC: 'DUPLICATE_HOLIDAY_LOGIC',
  DATE_COMPARISON_SEMANTIC_REVIEW: 'DATE_COMPARISON_SEMANTIC_REVIEW',
  WAIT_UNMAPPED_ACTIVE_PATH: 'WAIT_UNMAPPED_ACTIVE_PATH',
  WAIT_SOURCE_ONLY_HINT: 'WAIT_SOURCE_ONLY_HINT',
  ARCHY_YAML_VALIDATION_ERROR: 'ARCHY_YAML_VALIDATION_ERROR',
  FLIXCHECK_HARDCODED_SECRET: 'FLIXCHECK_HARDCODED_SECRET',
  FLIXCHECK_API_V1_DEPRECATED: 'FLIXCHECK_API_V1_DEPRECATED',
  INTEGRATION_NO_RESPONSE_HANDLER: 'INTEGRATION_NO_RESPONSE_HANDLER',
  INTEGRATION_NO_ERROR_FALLBACK: 'INTEGRATION_NO_ERROR_FALLBACK',
  FLIXCHECK_MISSING_CONTRACT_FIELDS: 'FLIXCHECK_MISSING_CONTRACT_FIELDS',
  COMMON_MODULE_TRANSFER_FORBIDDEN: 'COMMON_MODULE_TRANSFER_FORBIDDEN',
} as const;

export type GenesysWarningCode = (typeof WARNING_CODES)[keyof typeof WARNING_CODES];
export type MigrationGraphWarningCode = Exclude<
  GenesysWarningCode,
  typeof WARNING_CODES.ARCHY_YAML_VALIDATION_ERROR
>;

/**
 * Zentrale Issue-Codes des 4-Stufen-Archy-YAML-Validators.
 */
export const VALIDATOR_ISSUE_CODES = {
  // Stufe 1: Lexikalische Syntax & Einrückung
  EMPTY_YAML: 'EMPTY_YAML',
  TAB_INDENTATION: 'TAB_INDENTATION',
  ODD_INDENTATION: 'ODD_INDENTATION',
  UNCLOSED_QUOTE: 'UNCLOSED_QUOTE',
  INVALID_YAML_SYNTAX: 'INVALID_YAML_SYNTAX',
  // Stufe 2: Flow-Root & Top-Level-Keys
  UNKNOWN_ROOT_KEY: 'UNKNOWN_ROOT_KEY',
  MISSING_ROOT_INBOUND_CALL: 'MISSING_ROOT_INBOUND_CALL',
  DUPLICATE_KEY: 'DUPLICATE_KEY',
  UNKNOWN_TOP_LEVEL_KEY: 'UNKNOWN_TOP_LEVEL_KEY',
  MISSING_REQUIRED_FIELD: 'MISSING_REQUIRED_FIELD',
  INVALID_FLOW_NAME: 'INVALID_FLOW_NAME',
  INVALID_LANGUAGE_CODE: 'INVALID_LANGUAGE_CODE',
  INVALID_REF_SYNTAX: 'INVALID_REF_SYNTAX',
  // Stufe 3: Variablen, Scopes & commonModule-Parameterflags
  UNKNOWN_VARIABLE_TYPE: 'UNKNOWN_VARIABLE_TYPE',
  MISSING_VARIABLE_NAME: 'MISSING_VARIABLE_NAME',
  DUPLICATE_VARIABLE: 'DUPLICATE_VARIABLE',
  INVALID_VARIABLE_SCOPE: 'INVALID_VARIABLE_SCOPE',
  INVALID_VARIABLE_NAME: 'INVALID_VARIABLE_NAME',
  DUPLICATE_VARIABLE_SCOPE: 'DUPLICATE_VARIABLE_SCOPE',
  UNKNOWN_VARIABLE_PROPERTY: 'UNKNOWN_VARIABLE_PROPERTY',
  INVALID_VARIABLE_FLAG: 'INVALID_VARIABLE_FLAG',
  UNSUPPORTED_VARIABLE_FLAG: 'UNSUPPORTED_VARIABLE_FLAG',
  MISSING_INITIAL_VALUE: 'MISSING_INITIAL_VALUE',
  INVALID_VALUE_WRAPPER: 'INVALID_VALUE_WRAPPER',
  // Stufe 4: Tasks, Actions, Flow-Typ-Regelmatrix & Cross-References
  DIAGNOSIS_ONLY_BRANCH: 'DIAGNOSIS_ONLY_BRANCH',
  UNREACHABLE_AFTER_TERMINAL: 'UNREACHABLE_AFTER_TERMINAL',
  UNKNOWN_ACTION_TYPE: 'UNKNOWN_ACTION_TYPE',
  UNKNOWN_ACTION_PROPERTY: 'UNKNOWN_ACTION_PROPERTY',
  MISSING_ACTION_PROPERTY: 'MISSING_ACTION_PROPERTY',
  DUPLICATE_ACTION_NAME: 'DUPLICATE_ACTION_NAME',
  PLACEHOLDER_CONDITION: 'PLACEHOLDER_CONDITION',
  INVALID_ACTION_VALUE: 'INVALID_ACTION_VALUE',
  UNSUPPORTED_ARCHY_ACTION: 'UNSUPPORTED_ARCHY_ACTION',
  ACTION_NOT_ALLOWED_IN_FLOW_TYPE: 'ACTION_NOT_ALLOWED_IN_FLOW_TYPE',
  COMMON_MODULE_TRANSFER_FORBIDDEN: 'COMMON_MODULE_TRANSFER_FORBIDDEN',
  END_TASK_INBOUND_HINT: 'END_TASK_INBOUND_HINT',
  INCOMPLETE_SCHEDULE_OUTPUTS: 'INCOMPLETE_SCHEDULE_OUTPUTS',
  EMPTY_DECISION_BRANCHES: 'EMPTY_DECISION_BRANCHES',
  EMPTY_TASKS: 'EMPTY_TASKS',
  UNKNOWN_TASK_ITEM: 'UNKNOWN_TASK_ITEM',
  UNKNOWN_TASK_PROPERTY: 'UNKNOWN_TASK_PROPERTY',
  MISSING_TASK_FIELD: 'MISSING_TASK_FIELD',
  DUPLICATE_TASK_REF_ID: 'DUPLICATE_TASK_REF_ID',
  UNRESOLVED_STARTUP_REF: 'UNRESOLVED_STARTUP_REF',
  UNRESOLVED_TASK_REF: 'UNRESOLVED_TASK_REF',
} as const;

export type ArchyYamlValidationIssueCode =
  (typeof VALIDATOR_ISSUE_CODES)[keyof typeof VALIDATOR_ISSUE_CODES];

export const ARCHY_VARIABLE_TYPES = new Set<string>([
  'stringVariable',
  'integerVariable',
  'booleanVariable',
]);

export const ARCHY_TASK_ALLOWED_KEYS = new Set<string>([
  'name',
  'refId',
  'variables',
  'actions',
]);

export const TERMINAL_ACTION_TYPES = new Set<string>([
  'transferToAcd',
  'transferToNumber',
  'transferToVoicemail',
  'disconnect',
  'endTask',
  'jumpToReusableTask',
]);

/**
 * Actions, die in einem Common Module Flow (`commonModule:`) strikt verboten sind,
 * da Common Modules keinen Anruf terminieren oder in Queues/Nummern/Callbacks routen dürfen.
 */
export const COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS = new Set<string>([
  'transferToAcd',
  'transferToNumber',
  'transferToVoicemail',
  'disconnect',
  'createCallback',
]);

/**
 * Actions, die in Genesys Cloud Architect ausschließlich in In-Queue Call Flows (`inqueueCall:`) existieren.
 */
export const INQUEUE_ONLY_ACTIONS = new Set<string>(['holdMusic', 'setPriority']);

export interface ArchyActionRule {
  required: string[];
  allowed: Set<string>;
}

/**
 * Allgemeines Schema gültiger Genesys Cloud Architect Archy-Actions.
 * Hinweis: `delay` (existiert nicht in Architect) und Legacy-`playHoldMusic` (Archy nutzt `holdMusic` im In-Queue Flow)
 * sind bewusst NICHT als normale gültige Actions in diesem Schema enthalten.
 */
export const ARCHY_ACTION_SCHEMA: Record<string, ArchyActionRule> = {
  playAudio: {
    required: ['name', 'audio'],
    allowed: new Set(['name', 'audio', 'outputs']),
  },
  collectInput: {
    required: ['name', 'inputAudio', 'inputData'],
    allowed: new Set([
      'name',
      'inputAudio',
      'inputData',
      'numberOfDigits',
      'noEntryTimeout',
      'interDigitTimeout',
      'terminatingCharacter',
      'noEntryAudio',
      'noMatchAudio',
      'outputs',
    ]),
  },
  menu: {
    required: ['name', 'audio'],
    allowed: new Set(['name', 'audio', 'choices', 'outputs']),
  },
  callDataAction: {
    required: ['name', 'dataAction'],
    allowed: new Set(['name', 'dataAction', 'inputs', 'successOutputs', 'failureOutputs', 'outputs']),
  },
  callCommonModule: {
    required: ['name', 'commonModule'],
    allowed: new Set(['name', 'commonModule', 'inputs', 'outputs']),
  },
  callTask: {
    required: ['name', 'targetTaskRef'],
    allowed: new Set(['name', 'targetTaskRef']),
  },
  jumpToReusableTask: {
    required: ['name', 'targetTaskRef'],
    allowed: new Set(['name', 'targetTaskRef']),
  },
  decision: {
    required: ['name', 'condition', 'outputs'],
    allowed: new Set(['name', 'condition', 'outputs']),
  },
  switch: {
    required: ['name', 'default'],
    allowed: new Set(['name', 'evaluate', 'cases', 'default']),
  },
  loop: {
    required: ['name', 'maxLoopCount', 'actions'],
    allowed: new Set(['name', 'maxLoopCount', 'currentIndexDataName', 'actions']),
  },
  setParticipantData: {
    required: ['name', 'attributes'],
    allowed: new Set(['name', 'attributes']),
  },
  getParticipantData: {
    required: ['name', 'attributes'],
    allowed: new Set(['name', 'attributes']),
  },
  updateData: {
    required: ['name', 'statements'],
    allowed: new Set(['name', 'statements']),
  },
  transferToAcd: {
    required: ['name', 'targetQueue'],
    allowed: new Set([
      'name',
      'targetQueue',
      'priority',
      'skills',
      'languageSkill',
      'preTransferAudio',
      'failureTransferAudio',
      'outputs',
    ]),
  },
  transferToNumber: {
    required: ['name', 'targetNumber'],
    allowed: new Set([
      'name',
      'targetNumber',
      'preTransferAudio',
      'failureTransferAudio',
      'outputs',
    ]),
  },
  disconnect: {
    required: ['name'],
    allowed: new Set(['name']),
  },
  endTask: {
    required: ['name'],
    allowed: new Set(['name']),
  },
  evaluateScheduleGroup: {
    required: ['name', 'scheduleGroup', 'outputs'],
    allowed: new Set(['name', 'scheduleGroup', 'outputs']),
  },
  holdMusic: {
    required: ['name', 'audio'],
    allowed: new Set(['name', 'audio', 'duration']),
  },
  setPriority: {
    required: ['name', 'priority'],
    allowed: new Set(['name', 'priority']),
  },
  createCallback: {
    required: ['name', 'queue', 'callbackNumber'],
    allowed: new Set(['name', 'queue', 'callbackNumber', 'callbackName', 'outputs']),
  },
  transferToVoicemail: {
    required: ['name'],
    allowed: new Set(['name', 'targetQueue', 'targetUser', 'outputs']),
  },
  setLanguage: {
    required: ['name', 'language'],
    allowed: new Set(['name', 'language']),
  },
  callDataTableLookup: {
    required: ['name', 'dataTable', 'lookupKey'],
    allowed: new Set(['name', 'dataTable', 'lookupKey', 'outputs']),
  },
  setUuiData: {
    required: ['name', 'uuiData'],
    allowed: new Set(['name', 'uuiData']),
  },
};

const COMMON_TOP_LEVEL_KEYS = [
  'name',
  'description',
  'division',
  'defaultLanguage',
  'supportedLanguages',
  'startUpRef',
  'variables',
  'tasks',
] as const;

const COMMON_REQUIRED_TOP_LEVEL_KEYS = ['name', 'defaultLanguage', 'startUpRef', 'tasks'] as const;

const STANDARD_VARIABLE_PROPS = new Set<string>(['name', 'initialValue']);
const COMMON_MODULE_FLOW_VARIABLE_PROPS = new Set<string>([
  'name',
  'initialValue',
  'isInput',
  'isOutput',
]);
export const ALL_KNOWN_VARIABLE_PROPS = COMMON_MODULE_FLOW_VARIABLE_PROPS;

const INBOUND_ALLOWED_ACTIONS = new Set<string>(
  Object.keys(ARCHY_ACTION_SCHEMA).filter((k) => !INQUEUE_ONLY_ACTIONS.has(k))
);

const COMMON_MODULE_ALLOWED_ACTIONS = new Set<string>(
  Object.keys(ARCHY_ACTION_SCHEMA).filter(
    (k) => !INQUEUE_ONLY_ACTIONS.has(k) && !COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS.has(k)
  )
);

const INQUEUE_ALLOWED_ACTIONS = new Set<string>(Object.keys(ARCHY_ACTION_SCHEMA));

export interface GenesysFlowTypeRuleSpec {
  flowType: GenesysTargetFlowType;
  label: string;
  allowedTopLevelKeys: Set<string>;
  requiredTopLevelKeys: readonly string[];
  supportsVariableInputOutputFlags: boolean;
  allowedFlowVariableProperties: Set<string>;
  allowedTaskVariableProperties: Set<string>;
  allowedActions: Set<string>;
  forbiddenActions: Set<string>;
}

export const GENESYS_FLOW_TYPE_RULES: Record<GenesysTargetFlowType, GenesysFlowTypeRuleSpec> = {
  inboundCall: {
    flowType: 'inboundCall',
    label: GENESYS_FLOW_TYPE_LABELS.inboundCall,
    allowedTopLevelKeys: new Set<string>(COMMON_TOP_LEVEL_KEYS),
    requiredTopLevelKeys: COMMON_REQUIRED_TOP_LEVEL_KEYS,
    supportsVariableInputOutputFlags: false,
    allowedFlowVariableProperties: STANDARD_VARIABLE_PROPS,
    allowedTaskVariableProperties: STANDARD_VARIABLE_PROPS,
    allowedActions: INBOUND_ALLOWED_ACTIONS,
    forbiddenActions: new Set<string>([...INQUEUE_ONLY_ACTIONS, 'delay', 'playHoldMusic']),
  },
  commonModule: {
    flowType: 'commonModule',
    label: GENESYS_FLOW_TYPE_LABELS.commonModule,
    allowedTopLevelKeys: new Set<string>(COMMON_TOP_LEVEL_KEYS),
    requiredTopLevelKeys: COMMON_REQUIRED_TOP_LEVEL_KEYS,
    supportsVariableInputOutputFlags: true,
    allowedFlowVariableProperties: COMMON_MODULE_FLOW_VARIABLE_PROPS,
    allowedTaskVariableProperties: STANDARD_VARIABLE_PROPS,
    allowedActions: COMMON_MODULE_ALLOWED_ACTIONS,
    forbiddenActions: new Set<string>([
      ...COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS,
      ...INQUEUE_ONLY_ACTIONS,
      'delay',
      'playHoldMusic',
    ]),
  },
  inqueueCall: {
    flowType: 'inqueueCall',
    label: GENESYS_FLOW_TYPE_LABELS.inqueueCall,
    allowedTopLevelKeys: new Set<string>(COMMON_TOP_LEVEL_KEYS),
    requiredTopLevelKeys: COMMON_REQUIRED_TOP_LEVEL_KEYS,
    supportsVariableInputOutputFlags: false,
    allowedFlowVariableProperties: STANDARD_VARIABLE_PROPS,
    allowedTaskVariableProperties: STANDARD_VARIABLE_PROPS,
    allowedActions: INQUEUE_ALLOWED_ACTIONS,
    forbiddenActions: new Set<string>(['delay', 'playHoldMusic']),
  },
};

export function getFlowTypeRuleSpec(flowType: GenesysTargetFlowType): GenesysFlowTypeRuleSpec {
  return GENESYS_FLOW_TYPE_RULES[flowType] || GENESYS_FLOW_TYPE_RULES.inboundCall;
}

export function getVariableAllowedProperties(
  flowType: GenesysTargetFlowType,
  scopeContext: 'flow' | 'task'
): Set<string> {
  const spec = getFlowTypeRuleSpec(flowType);
  return scopeContext === 'flow'
    ? spec.allowedFlowVariableProperties
    : spec.allowedTaskVariableProperties;
}

export type ActionFlowTypeCheckResult =
  | { allowed: true; hasSchemaRule: true }
  | {
      allowed: false;
      hasSchemaRule: boolean;
      code: ArchyYamlValidationIssueCode;
      message: string;
      suggestion: string;
    };

/**
 * Prüft eine Archy-Action gegen die zentrale Flow-Typ-Regelmatrix und entfernt `delay` / `playHoldMusic`
 * aus dem gültigen Standardschema.
 */
export function checkActionForFlowType(
  actionType: string,
  flowType: GenesysTargetFlowType,
  lineNumber: number
): ActionFlowTypeCheckResult {
  if (actionType === 'delay') {
    return {
      allowed: false,
      hasSchemaRule: false,
      code: VALIDATOR_ISSUE_CODES.UNSUPPORTED_ARCHY_ACTION,
      message: `Zeile ${lineNumber}: Genesys Cloud Architect besitzt keine native "delay"-Action (${flowType}).`,
      suggestion:
        'Nutze für kurze Pausen "playAudio" mit "AddAudioBlank(ms)" oder verlagere Wartelogik in einen In-Queue Call Flow (inqueueCall:).',
    };
  }

  if (actionType === 'playHoldMusic') {
    if (flowType === 'inqueueCall') {
      return {
        allowed: false,
        hasSchemaRule: false,
        code: VALIDATOR_ISSUE_CODES.UNSUPPORTED_ARCHY_ACTION,
        message: `Zeile ${lineNumber}: "playHoldMusic" ist kein gültiger Archy-Action-Key im allgemeinen Schema. Nutze in "inqueueCall:" stattdessen "holdMusic:".`,
        suggestion: 'Ersetze "playHoldMusic:" im In-Queue Flow durch "holdMusic:".',
      };
    }
    return {
      allowed: false,
      hasSchemaRule: false,
      code: VALIDATOR_ISSUE_CODES.ACTION_NOT_ALLOWED_IN_FLOW_TYPE,
      message: `Zeile ${lineNumber}: "playHoldMusic" ist im Flow-Typ "${flowType}" nicht erlaubt (Wartemusik existiert nur über "holdMusic" in "inqueueCall").`,
      suggestion:
        'Lagere Wartemusik mit "holdMusic:" in einen separaten In-Queue Call Flow (inqueueCall:) aus und weise ihn der Ziel-Queue zu.',
    };
  }

  const schemaRule = ARCHY_ACTION_SCHEMA[actionType];
  if (!schemaRule) {
    return {
      allowed: false,
      hasSchemaRule: false,
      code: VALIDATOR_ISSUE_CODES.UNKNOWN_ACTION_TYPE,
      message: `Zeile ${lineNumber}: Unbekannter oder nicht erlaubter Archy-Action-Key "${actionType}".`,
      suggestion:
        'Verwende ausschließlich offizielle Archy-Actions (z. B. playAudio, transferToAcd, callDataAction, evaluateScheduleGroup, jumpToReusableTask, disconnect, endTask).',
    };
  }

  if (flowType === 'commonModule' && COMMON_MODULE_FORBIDDEN_TRANSFER_ACTIONS.has(actionType)) {
    return {
      allowed: false,
      hasSchemaRule: true,
      code: VALIDATOR_ISSUE_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN,
      message: `Zeile ${lineNumber}: Action "${actionType}" ist in einem Common Module Flow ("commonModule:") verboten (keine Transfers, Callbacks oder Disconnects erlaubt).`,
      suggestion:
        'Beende Common Modules über "endTask:" und führe Transfers, Callbacks oder Disconnects im aufrufenden Inbound/In-Queue Flow aus.',
    };
  }

  if (INQUEUE_ONLY_ACTIONS.has(actionType) && flowType !== 'inqueueCall') {
    if (actionType === 'setPriority') {
      return {
        allowed: false,
        hasSchemaRule: true,
        code: VALIDATOR_ISSUE_CODES.ACTION_NOT_ALLOWED_IN_FLOW_TYPE,
        message: `Zeile ${lineNumber}: Eigenständiges "setPriority" ist in "${flowType}" nicht erlaubt (nur in "inqueueCall").`,
        suggestion:
          'Setze die Start-Priorität im Inbound Call Flow direkt über "transferToAcd.priority" oder nutze "setPriority" im In-Queue Flow.',
      };
    }
    return {
      allowed: false,
      hasSchemaRule: true,
      code: VALIDATOR_ISSUE_CODES.ACTION_NOT_ALLOWED_IN_FLOW_TYPE,
      message: `Zeile ${lineNumber}: "${actionType}" ist im Flow-Typ "${flowType}" nicht erlaubt (nur in "inqueueCall").`,
      suggestion:
        'Lagere Wartemusik in einen separaten In-Queue Call Flow (inqueueCall:) aus und weise ihn der Ziel-Queue zu.',
    };
  }

  return { allowed: true, hasSchemaRule: true };
}

// ============================================================================
// 5. ARCHY-CLI-SCHEMA-KALIBRIERUNG & VERIFIKATIONSSTATUS-MODELL (GEN-15)
// ============================================================================

/**
 * Ehrliches 4-stufiges Verifikationsstatus-Modell für Archy-YAML-Artefakte (GEN-15):
 * Trennt strikt zwischen lokal fehlgeschlagener Offline-Validierung, rein heuristischer
 * Offline-Schema-Prüfung, ausstehendem echten `archy validate`-CLI-Gate (bei Org-/CLI-abhängigen
 * Konstrukten) und einer extern bestätigten Archy-CLI-Verifikation.
 */
export const ARCHY_VERIFICATION_STATUSES = [
  'offline_validation_failed',
  'offline_heuristic_validated',
  'pending_archy_cli_verify',
  'archy_cli_verified',
] as const;

export type ArchyVerificationStatus = (typeof ARCHY_VERIFICATION_STATUSES)[number];

export const ARCHY_CALIBRATION_HOTSPOTS = [
  'flowRoot:inboundCall',
  'flowRoot:commonModule',
  'flowRoot:inqueueCall',
  'topLevel:supportedLanguages',
  'topLevel:division',
  'variable:commonModuleInputOutput',
  'action:switch',
  'action:callDataAction',
  'action:holdMusicDuration',
  'audio:user_prompt_ref',
  'audio:tts_placeholder',
] as const;

export type ArchyCalibrationHotspotId = (typeof ARCHY_CALIBRATION_HOTSPOTS)[number];

/**
 * Archy-Actions, die gegen Objekte einer echten Genesys-Cloud-Zielorganisation
 * (Queues, Skills, Data Actions, Data Tables, Schedule Groups, Common Modules) aufgelöst werden
 * und daher ohne nachgeschaltetes `archy validate` / Zielorg-Abgleich den Status
 * `pending_archy_cli_verify` erfordern.
 */
export const ARCHY_ORG_DEPENDENT_ACTIONS: ReadonlySet<string> = new Set<string>([
  'transferToAcd',
  'createCallback',
  'transferToVoicemail',
  'callDataAction',
  'callDataTableLookup',
  'evaluateScheduleGroup',
  'callCommonModule',
]);

/**
 * Erzeugt den kanonischen CLI-Aufruf-Hinweis für das `archy validate`-Gate.
 */
export function buildArchyCliVerifyCommandHint(fileName = 'flow.yaml'): string {
  const safeFile = String(fileName || 'flow.yaml').trim() || 'flow.yaml';
  return `archy validate --file ${safeFile}`;
}

