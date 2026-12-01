import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Code2,
  Compass,
  Copy,
  Database,
  Download,
  FileCode2,
  GitBranch,
  Layers,
  Pencil,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import {
  ArchyVerificationStatus,
  ArchyYamlValidationIssue,
  AudioBindingMode,
  DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS,
  FlowIRFindingCategory,
  FlowIRWarningClass,
  GENESYS_FLOW_TYPE_LABELS,
  GenesysProjectOverrides,
  GenesysReadinessLevel,
  GenesysScriptTranslation,
  GenesysTargetFlowType,
  GenesysTranslateUiSettings,
  GenesysWorkspaceTranslation,
  HolidayLookupTargetKind,
  PriorityMappingMode,
  ResolvedTargetConfig,
  TargetClassificationOverrideKind,
  buildGenesysFeasibilityReportForScript,
  buildGenesysFeasibilityReportForWorkspace,
  classifyFlowIRFinding,
  countActiveGenesysProjectOverrides,
  exportAllArchyYamlsZipBlob,
  formatGenesysEffortLevel,
  isRecognizedHolidayDbVarName,
  normalizeGenesysProjectOverrides,
  normalizeGenesysTranslateUiSettings,
  normalizeWarningClass,
  validateArchyYaml,
} from '../utils/genesysMigrationAnalyzer';
import { GenesysFeasibilityModal } from './GenesysFeasibilityModal';

interface GenesysMigrationBarProps {
  translation: GenesysWorkspaceTranslation;
  activeScript?: GenesysScriptTranslation | null;
  isMasterView: boolean;
  onSelectDetailScript?: (scriptNumber: string) => void;
  compatibilityStubMode?: boolean;
  onToggleCompatibilityStubMode?: () => void;
  resolvedTargetConfig?: ResolvedTargetConfig;
  onChangeResolvedTargetConfig?: (next: ResolvedTargetConfig) => void;
  projectOverrides?: GenesysProjectOverrides;
  onChangeProjectOverrides?: (next: GenesysProjectOverrides) => void;
  translateSettings?: GenesysTranslateUiSettings;
  onChangeTranslateSettings?: (next: GenesysTranslateUiSettings) => void;
}

interface ScopedValidationIssue extends ArchyYamlValidationIssue {
  fileName: string;
  scriptNumber: string;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const FINDING_CATEGORY_ORDER: FlowIRFindingCategory[] = [
  'security',
  'integration',
  'provenance',
  'expression_review',
  'holiday_logic',
  'terminality',
  'subflow',
  'wait_hint',
  'reference',
  'scope',
  'reachability',
  'cleanup',
];

const FINDING_CATEGORY_LABELS: Record<FlowIRFindingCategory, string> = {
  security: 'Security & Secrets',
  integration: 'FlixCheck & Integrationen',
  provenance: 'Provenance',
  expression_review: 'Expression Review',
  holiday_logic: 'Holiday Logic',
  terminality: 'Terminality',
  subflow: 'Unloaded Subflows',
  wait_hint: 'WAIT & Source Hints',
  reference: 'References',
  scope: 'Scope',
  reachability: 'Reachability',
  cleanup: 'Cleanup / Info',
};

const WARNING_CLASS_LABELS: Record<FlowIRWarningClass, string> = {
  actionable_migration: 'Actionable',
  semantic_review: 'Semantic Review',
  source_hint: 'Source Hint',
  source_only_hint: 'Source Hint',
  informational_cleanup: 'Cleanup',
};

function getReadinessBadgeClasses(level: GenesysReadinessLevel): string {
  switch (level) {
    case 'HIGH':
      return 'bg-rose-500/20 text-rose-200 border-rose-500/50';
    case 'MEDIUM':
      return 'bg-amber-500/20 text-amber-200 border-amber-500/50';
    case 'LOW':
    default:
      return 'bg-emerald-500/20 text-emerald-200 border-emerald-500/50';
  }
}

export const GenesysMigrationBar: React.FC<GenesysMigrationBarProps> = ({
  translation,
  activeScript,
  isMasterView,
  onSelectDetailScript,
  compatibilityStubMode = false,
  onToggleCompatibilityStubMode,
  resolvedTargetConfig,
  onChangeResolvedTargetConfig,
  projectOverrides,
  onChangeProjectOverrides,
  translateSettings,
  onChangeTranslateSettings,
}) => {
  const [showYamlPreview, setShowYamlPreview] = useState(false);
  const [previewMode, setPreviewMode] = useState<'genesys' | 'inqueue' | 'avaya'>('genesys');
  const [showWarnings, setShowWarnings] = useState(false);
  const [showValidationPanel, setShowValidationPanel] = useState(false);
  const [showHintsAndCleanup, setShowHintsAndCleanup] = useState(false);
  const [showHolidayMappings, setShowHolidayMappings] = useState(false);
  const [showTargetOverrides, setShowTargetOverrides] = useState(false);
  const [showTranslateSettings, setShowTranslateSettings] = useState(false);
  const [newTargetOverrideKey, setNewTargetOverrideKey] = useState('');
  const [showFeasibilityModal, setShowFeasibilityModal] = useState(false);
  const [isEditingYaml, setIsEditingYaml] = useState(false);
  const [customYamlText, setCustomYamlText] = useState('');
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [copiedCliHint, setCopiedCliHint] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);

  const effectiveTranslateSettings: GenesysTranslateUiSettings = useMemo(
    () =>
      normalizeGenesysTranslateUiSettings(
        translateSettings || DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS
      ),
    [translateSettings]
  );

  const hasNonDefaultTranslateSettings = useMemo(() => {
    const cur = effectiveTranslateSettings;
    const def = DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS;
    return (
      cur.priorityMappingPolicy.mode !== def.priorityMappingPolicy.mode ||
      cur.priorityMappingPolicy.avayaScaleMax !== def.priorityMappingPolicy.avayaScaleMax ||
      cur.priorityMappingPolicy.genesysScaleMax !== def.priorityMappingPolicy.genesysScaleMax ||
      cur.defaultLanguage !== def.defaultLanguage ||
      cur.defaultCountryCallingCode !== def.defaultCountryCallingCode ||
      Boolean(cur.targetDivision) ||
      cur.audioBindingMode !== def.audioBindingMode
    );
  }, [effectiveTranslateSettings]);

  const updateTranslateSettings = (patch: Partial<GenesysTranslateUiSettings>) => {
    if (!onChangeTranslateSettings) return;
    onChangeTranslateSettings(
      normalizeGenesysTranslateUiSettings({
        ...effectiveTranslateSettings,
        ...patch,
      })
    );
  };

  // Lokale Draft-States für GEN-13 Freitextfelder, damit Teil-Eingaben (z. B. "nl-", "+", Leerzeichen in Division)
  // nicht bei jedem Tastendruck auf den Default zurückspringen; Normalisierung erfolgt bei onBlur / Enter.
  const [draftLanguage, setDraftLanguage] = useState(effectiveTranslateSettings.defaultLanguage);
  const [draftCountryCode, setDraftCountryCode] = useState(
    effectiveTranslateSettings.defaultCountryCallingCode
  );
  const [draftDivision, setDraftDivision] = useState(effectiveTranslateSettings.targetDivision);

  useEffect(() => {
    setDraftLanguage(effectiveTranslateSettings.defaultLanguage);
  }, [effectiveTranslateSettings.defaultLanguage]);

  useEffect(() => {
    setDraftCountryCode(effectiveTranslateSettings.defaultCountryCallingCode);
  }, [effectiveTranslateSettings.defaultCountryCallingCode]);

  useEffect(() => {
    setDraftDivision(effectiveTranslateSettings.targetDivision);
  }, [effectiveTranslateSettings.targetDivision]);

  const commitDraftLanguage = () => {
    const normalized = normalizeGenesysTranslateUiSettings({
      ...effectiveTranslateSettings,
      defaultLanguage: draftLanguage,
    });
    setDraftLanguage(normalized.defaultLanguage);
    if (normalized.defaultLanguage !== effectiveTranslateSettings.defaultLanguage) {
      updateTranslateSettings({ defaultLanguage: normalized.defaultLanguage });
    }
  };

  const commitDraftCountryCode = () => {
    const normalized = normalizeGenesysTranslateUiSettings({
      ...effectiveTranslateSettings,
      defaultCountryCallingCode: draftCountryCode,
    });
    setDraftCountryCode(normalized.defaultCountryCallingCode);
    if (
      normalized.defaultCountryCallingCode !== effectiveTranslateSettings.defaultCountryCallingCode
    ) {
      updateTranslateSettings({
        defaultCountryCallingCode: normalized.defaultCountryCallingCode,
      });
    }
  };

  const commitDraftDivision = () => {
    const normalized = normalizeGenesysTranslateUiSettings({
      ...effectiveTranslateSettings,
      targetDivision: draftDivision,
    });
    setDraftDivision(normalized.targetDivision);
    if (normalized.targetDivision !== effectiveTranslateSettings.targetDivision) {
      updateTranslateSettings({ targetDivision: normalized.targetDivision });
    }
  };

  const effectiveProjectOverrides: GenesysProjectOverrides = useMemo(
    () =>
      normalizeGenesysProjectOverrides(
        projectOverrides || {
          holidayMappingOverrides: resolvedTargetConfig,
        }
      ),
    [projectOverrides, resolvedTargetConfig]
  );

  const effectiveResolvedConfig: ResolvedTargetConfig = useMemo(
    () => ({
      enabled:
        resolvedTargetConfig?.enabled ??
        effectiveProjectOverrides.holidayMappingOverrides.enabled ??
        true,
      holidayLookupTarget:
        resolvedTargetConfig?.holidayLookupTarget ||
        effectiveProjectOverrides.holidayMappingOverrides.holidayLookupTarget ||
        'dataAction',
      variableMappings:
        resolvedTargetConfig?.variableMappings ||
        effectiveProjectOverrides.holidayMappingOverrides.variableMappings ||
        {},
    }),
    [resolvedTargetConfig, effectiveProjectOverrides.holidayMappingOverrides]
  );

  const overrideCounts = useMemo(
    () => countActiveGenesysProjectOverrides(effectiveProjectOverrides),
    [effectiveProjectOverrides]
  );

  const emitHolidayConfigChange = (nextHoliday: ResolvedTargetConfig) => {
    if (onChangeProjectOverrides) {
      onChangeProjectOverrides(
        normalizeGenesysProjectOverrides({
          ...effectiveProjectOverrides,
          holidayMappingOverrides: nextHoliday,
        })
      );
      return;
    }
    onChangeResolvedTargetConfig?.(nextHoliday);
  };

  const canEditHolidayConfig = Boolean(onChangeProjectOverrides || onChangeResolvedTargetConfig);

  const activeMappingCount = useMemo(
    () =>
      Object.values(effectiveResolvedConfig.variableMappings || {}).filter(
        (m) => m && m.enabled !== false
      ).length,
    [effectiveResolvedConfig.variableMappings]
  );

  const detectedHolidayVariables = useMemo(() => {
    const byLower = new Map<
      string,
      {
        name: string;
        resolvedRecord?: {
          lookupTarget: HolidayLookupTargetKind;
          lookupActionOrTable: string;
          booleanVarName: string;
          replacedSubflow?: string;
        };
      }
    >();
    const scriptsToScan =
      !isMasterView && activeScript ? [activeScript] : translation.scripts;
    for (const s of scriptsToScan) {
      for (const v of s.flowIR?.variables || []) {
        if (isRecognizedHolidayDbVarName(v.name)) {
          const k = v.name.toLowerCase();
          if (!byLower.has(k)) byLower.set(k, { name: v.name });
        }
      }
      for (const rec of s.migrationGraph?.diagnostics?.resolvedHolidayLookups || []) {
        const k = rec.variableName.toLowerCase();
        byLower.set(k, {
          name: rec.variableName,
          resolvedRecord: {
            lookupTarget: rec.lookupTarget,
            lookupActionOrTable: rec.targetName,
            booleanVarName: rec.booleanVarName,
            replacedSubflow: rec.replacedSubflow,
          },
        });
      }
    }
    for (const mappedName of Object.keys(effectiveResolvedConfig.variableMappings || {})) {
      const k = mappedName.toLowerCase();
      if (!byLower.has(k)) byLower.set(k, { name: mappedName });
    }
    return Array.from(byLower.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [isMasterView, activeScript, translation.scripts, effectiveResolvedConfig.variableMappings]);

  const detectedTransferTargets = useMemo(() => {
    const byKey = new Map<
      string,
      {
        key: string;
        detectedKind?: string;
        normalizedDisplay?: string;
      }
    >();
    const scriptsToScan =
      !isMasterView && activeScript ? [activeScript] : translation.scripts;
    for (const s of scriptsToScan) {
      for (const nt of s.migrationGraph?.diagnostics?.normalizedTargets || []) {
        const rawKey = (nt.originalTarget || '').trim();
        if (!rawKey) continue;
        if (!byKey.has(rawKey)) {
          byKey.set(rawKey, {
            key: rawKey,
            detectedKind: nt.kind,
            normalizedDisplay: nt.normalizedTarget,
          });
        }
      }
    }
    for (const ovKey of Object.keys(effectiveProjectOverrides.targetClassificationOverrides || {})) {
      if (!byKey.has(ovKey)) {
        byKey.set(ovKey, {
          key: ovKey,
          detectedKind: 'override',
        });
      }
    }
    return Array.from(byKey.values()).sort((a, b) => a.key.localeCompare(b.key));
  }, [isMasterView, activeScript, translation.scripts, effectiveProjectOverrides.targetClassificationOverrides]);

  const handleToggleResolvedTargetMode = () => {
    if (!canEditHolidayConfig) return;
    emitHolidayConfigChange({
      ...effectiveResolvedConfig,
      enabled: !effectiveResolvedConfig.enabled,
    });
  };

  const handleChangeHolidayLookupTarget = (target: HolidayLookupTargetKind) => {
    if (!canEditHolidayConfig) return;
    emitHolidayConfigChange({
      ...effectiveResolvedConfig,
      holidayLookupTarget: target,
    });
  };

  const handleSetVariableMappingMode = (
    varName: string,
    mode: 'inherit' | 'dataAction' | 'dataTable' | 'disabled'
  ) => {
    if (!canEditHolidayConfig) return;
    const nextMappings = { ...(effectiveResolvedConfig.variableMappings || {}) };
    // Remove case-insensitive duplicates cleanly
    for (const existingKey of Object.keys(nextMappings)) {
      if (existingKey.toLowerCase() === varName.toLowerCase()) {
        delete nextMappings[existingKey];
      }
    }
    if (mode === 'dataAction' || mode === 'dataTable') {
      nextMappings[varName] = {
        enabled: true,
        lookupTarget: mode,
      };
    } else if (mode === 'disabled') {
      nextMappings[varName] = {
        enabled: false,
      };
    }
    emitHolidayConfigChange({
      ...effectiveResolvedConfig,
      variableMappings: nextMappings,
    });
  };

  const handleSetTargetClassificationOverride = (
    targetKey: string,
    kind: 'auto' | TargetClassificationOverrideKind
  ) => {
    if (!onChangeProjectOverrides) return;
    const cleaned = targetKey.trim();
    if (!cleaned) return;
    const nextTargets = { ...(effectiveProjectOverrides.targetClassificationOverrides || {}) };
    if (kind === 'auto') {
      delete nextTargets[cleaned];
    } else {
      nextTargets[cleaned] = kind;
    }
    onChangeProjectOverrides(
      normalizeGenesysProjectOverrides({
        ...effectiveProjectOverrides,
        targetClassificationOverrides: nextTargets,
      })
    );
  };

  const handleSetFlowTypeOverride = (
    scriptKey: string,
    mode: 'auto' | GenesysTargetFlowType
  ) => {
    if (!onChangeProjectOverrides || !scriptKey) return;
    const nextFlowTypes = { ...(effectiveProjectOverrides.flowTypeOverridesByScriptKey || {}) };
    if (mode === 'auto') {
      delete nextFlowTypes[scriptKey];
    } else {
      nextFlowTypes[scriptKey] = mode;
    }
    onChangeProjectOverrides(
      normalizeGenesysProjectOverrides({
        ...effectiveProjectOverrides,
        flowTypeOverridesByScriptKey: nextFlowTypes,
      })
    );
  };

  const effectiveScript: GenesysScriptTranslation | null = useMemo(() => {
    if (activeScript) return activeScript;
    return (
      translation.scripts.find((s) => s.isEntryPoint) ||
      translation.scripts[0] ||
      null
    );
  }, [activeScript, translation.scripts]);

  useEffect(() => {
    setCustomYamlText(effectiveScript?.archyYaml || '');
    setIsEditingYaml(false);
    setPreviewMode((prev) =>
      prev === 'inqueue' && !effectiveScript?.inQueueArchyYaml ? 'genesys' : prev
    );
  }, [effectiveScript?.scriptKey, effectiveScript?.inQueueArchyYaml]);

  useEffect(() => {
    if (!isEditingYaml) {
      setCustomYamlText(effectiveScript?.archyYaml || '');
    }
  }, [effectiveScript?.archyYaml, isEditingYaml]);

  const handleChangeCustomYaml = (nextYaml: string) => {
    setCustomYamlText(nextYaml);
    if (!onChangeProjectOverrides || !effectiveScript) return;
    const nextCustomMap = { ...(effectiveProjectOverrides.customYamlByScriptKey || {}) };
    const generatedBaseline = effectiveScript.generatedArchyYaml || effectiveScript.archyYaml;
    if (nextYaml === generatedBaseline) {
      delete nextCustomMap[effectiveScript.scriptKey];
    } else {
      nextCustomMap[effectiveScript.scriptKey] = nextYaml;
    }
    onChangeProjectOverrides(
      normalizeGenesysProjectOverrides({
        ...effectiveProjectOverrides,
        customYamlByScriptKey: nextCustomMap,
      })
    );
  };

  const isActiveScriptManuallyEdited = Boolean(
    effectiveScript &&
      (effectiveScript.isManuallyEditedYaml ||
        effectiveProjectOverrides.customYamlByScriptKey[effectiveScript.scriptKey] !== undefined ||
        (isEditingYaml &&
          customYamlText !== (effectiveScript.generatedArchyYaml || effectiveScript.archyYaml)))
  );

  const feasibilityReport = useMemo(() => {
    if (!isMasterView && effectiveScript) {
      return buildGenesysFeasibilityReportForScript(effectiveScript);
    }
    return buildGenesysFeasibilityReportForWorkspace(translation);
  }, [isMasterView, effectiveScript, translation]);

  const liveEditorValidation = useMemo(() => {
    if (!isEditingYaml || !effectiveScript) return null;
    return validateArchyYaml(customYamlText, { fileName: effectiveScript.archyFilename });
  }, [isEditingYaml, customYamlText, effectiveScript]);

  const displayedReadiness: GenesysReadinessLevel = isMasterView
    ? translation.overallReadiness
    : effectiveScript?.readiness || translation.overallReadiness;

  const displayedWarnings = useMemo(() => {
    if (!isMasterView && effectiveScript) {
      return effectiveScript.warnings.map((w) => ({
        ...w,
        fileName: effectiveScript.fileName,
        scriptNumber: effectiveScript.scriptNumber,
      }));
    }
    return translation.scripts.flatMap((s) =>
      s.warnings.map((w) => ({
        ...w,
        fileName: s.fileName,
        scriptNumber: s.scriptNumber,
      }))
    );
  }, [isMasterView, effectiveScript, translation.scripts]);

  const displayedIrFindings = useMemo(() => {
    const raw =
      !isMasterView && effectiveScript
        ? (effectiveScript.flowIR?.findings || []).map((f) => ({
            ...f,
            fileName: effectiveScript.fileName,
            scriptNumber: effectiveScript.scriptNumber,
          }))
        : translation.scripts.flatMap((s) =>
            (s.flowIR?.findings || []).map((f) => ({
              ...f,
              fileName: s.fileName,
              scriptNumber: s.scriptNumber,
            }))
          );
    return raw.map((f) => {
      const fallbackMeta = classifyFlowIRFinding(f.code);
      return {
        ...f,
        warningClass: normalizeWarningClass(f.warningClass || fallbackMeta.warningClass),
        category: f.category || fallbackMeta.category,
        requiresBusinessReview: f.requiresBusinessReview ?? fallbackMeta.requiresBusinessReview,
      };
    });
  }, [isMasterView, effectiveScript, translation.scripts]);

  const primaryReviewFindings = useMemo(
    () =>
      displayedIrFindings.filter(
        (f) => f.warningClass === 'actionable_migration' || f.warningClass === 'semantic_review'
      ),
    [displayedIrFindings]
  );

  const secondaryHintFindings = useMemo(
    () =>
      displayedIrFindings.filter(
        (f) =>
          f.warningClass === 'source_hint' ||
          f.warningClass === 'source_only_hint' ||
          f.warningClass === 'informational_cleanup'
      ),
    [displayedIrFindings]
  );

  const openReviewCount = primaryReviewFindings.length;
  const hintCleanupCount = secondaryHintFindings.length;

  const groupFindingsByCategory = (items: typeof displayedIrFindings) => {
    const map = new Map<FlowIRFindingCategory, typeof displayedIrFindings>();
    for (const f of items) {
      const cat = f.category;
      const list = map.get(cat) || [];
      list.push(f);
      map.set(cat, list);
    }
    return FINDING_CATEGORY_ORDER.filter((cat) => (map.get(cat)?.length || 0) > 0).map((cat) => ({
      category: cat,
      label: FINDING_CATEGORY_LABELS[cat],
      items: map.get(cat)!,
    }));
  };

  const groupedPrimaryFindings = useMemo(
    () => groupFindingsByCategory(primaryReviewFindings),
    [primaryReviewFindings]
  );

  const groupedSecondaryFindings = useMemo(
    () => groupFindingsByCategory(secondaryHintFindings),
    [secondaryHintFindings]
  );

  const inQueueSummary = useMemo(() => {
    let total = 0;
    let validCount = 0;
    let errorCount = 0;
    for (const s of translation.scripts) {
      if (s.inQueueArchyYaml || s.inQueueArchyFilename) {
        total += 1;
        const errs = s.inQueueYamlValidation?.errors.length || 0;
        if (!s.inQueueYamlValidation || (s.inQueueYamlValidation.isValid && errs === 0)) {
          validCount += 1;
        } else {
          errorCount += errs;
        }
      }
    }
    return { total, validCount, errorCount };
  }, [translation.scripts]);

  const displayedValidation = useMemo(() => {
    if (isEditingYaml && effectiveScript && liveEditorValidation) {
      const errors: ScopedValidationIssue[] = liveEditorValidation.errors.map((e) => ({
        ...e,
        fileName: effectiveScript.archyFilename,
        scriptNumber: effectiveScript.scriptNumber,
      }));
      const warnings: ScopedValidationIssue[] = liveEditorValidation.warnings.map((w) => ({
        ...w,
        fileName: effectiveScript.archyFilename,
        scriptNumber: effectiveScript.scriptNumber,
      }));
      const vStatus: ArchyVerificationStatus =
        liveEditorValidation.verificationStatus ||
        (liveEditorValidation.isValid ? 'pending_archy_cli_verify' : 'offline_validation_failed');
      return {
        isValid: liveEditorValidation.isValid,
        errorCount: errors.length,
        warningCount: warnings.length,
        validScriptCount: liveEditorValidation.isValid ? 1 : 0,
        totalScriptCount: 1,
        stats: liveEditorValidation.stats,
        errors,
        warnings,
        isCustomEdited: true,
        inQueueValidation: effectiveScript.inQueueYamlValidation || null,
        verificationStatus: vStatus,
        requiresArchyCliVerification: Boolean(liveEditorValidation.requiresArchyCliVerification),
        pendingCliVerifyCount: liveEditorValidation.requiresArchyCliVerification ? 1 : 0,
        cliVerifyCommandHint:
          liveEditorValidation.cliVerifyCommandHint ||
          `archy validate --file ${effectiveScript.archyFilename}`,
        orgDependencies: liveEditorValidation.orgDependencies || [],
        calibratedHotspots: liveEditorValidation.calibratedHotspots || [],
      };
    }

    if (!isMasterView && effectiveScript) {
      const v = effectiveScript.yamlValidation;
      const inqV = effectiveScript.inQueueYamlValidation;
      const inqFileName =
        effectiveScript.inQueueArchyFilename || `${effectiveScript.cleanName}_InQueue.yaml`;
      const errors: ScopedValidationIssue[] = [
        ...v.errors.map((e) => ({
          ...e,
          fileName: effectiveScript.archyFilename,
          scriptNumber: effectiveScript.scriptNumber,
        })),
        ...(inqV?.errors || []).map((e) => ({
          ...e,
          fileName: inqFileName,
          scriptNumber: effectiveScript.scriptNumber,
        })),
      ];
      const warnings: ScopedValidationIssue[] = [
        ...v.warnings.map((w) => ({
          ...w,
          fileName: effectiveScript.archyFilename,
          scriptNumber: effectiveScript.scriptNumber,
        })),
        ...(inqV?.warnings || []).map((w) => ({
          ...w,
          fileName: inqFileName,
          scriptNumber: effectiveScript.scriptNumber,
        })),
      ];
      const isValid = v.isValid && (!inqV || inqV.isValid);
      const requiresCli = Boolean(
        isValid &&
          (v.requiresArchyCliVerification ||
            v.verificationStatus === 'pending_archy_cli_verify' ||
            inqV?.requiresArchyCliVerification ||
            inqV?.verificationStatus === 'pending_archy_cli_verify')
      );
      const vStatus: ArchyVerificationStatus = !isValid
        ? 'offline_validation_failed'
        : requiresCli
        ? 'pending_archy_cli_verify'
        : v.verificationStatus || 'offline_heuristic_validated';
      const orgDeps = Array.from(
        new Set([...(v.orgDependencies || []), ...(inqV?.orgDependencies || [])])
      ).sort();
      const hotspots = Array.from(
        new Set([...(v.calibratedHotspots || []), ...(inqV?.calibratedHotspots || [])])
      ).sort();
      return {
        isValid,
        errorCount: errors.length,
        warningCount: warnings.length,
        validScriptCount: isValid ? 1 : 0,
        totalScriptCount: 1,
        stats: v.stats,
        errors,
        warnings,
        isCustomEdited: false,
        inQueueValidation: inqV || null,
        verificationStatus: vStatus,
        requiresArchyCliVerification: requiresCli,
        pendingCliVerifyCount: requiresCli ? 1 : 0,
        cliVerifyCommandHint:
          v.cliVerifyCommandHint ||
          inqV?.cliVerifyCommandHint ||
          `archy validate --file ${effectiveScript.archyFilename}`,
        orgDependencies: orgDeps,
        calibratedHotspots: hotspots,
      };
    }

    const errors: ScopedValidationIssue[] = translation.scripts.flatMap((s) => [
      ...s.yamlValidation.errors.map((e) => ({
        ...e,
        fileName: s.archyFilename,
        scriptNumber: s.scriptNumber,
      })),
      ...(s.inQueueYamlValidation?.errors || []).map((e) => ({
        ...e,
        fileName: s.inQueueArchyFilename || `${s.cleanName}_InQueue.yaml`,
        scriptNumber: s.scriptNumber,
      })),
    ]);
    const warnings: ScopedValidationIssue[] = translation.scripts.flatMap((s) => [
      ...s.yamlValidation.warnings.map((w) => ({
        ...w,
        fileName: s.archyFilename,
        scriptNumber: s.scriptNumber,
      })),
      ...(s.inQueueYamlValidation?.warnings || []).map((w) => ({
        ...w,
        fileName: s.inQueueArchyFilename || `${s.cleanName}_InQueue.yaml`,
        scriptNumber: s.scriptNumber,
      })),
    ]);
    const pendingCliScripts = translation.scripts.filter(
      (s) =>
        s.yamlValidation.requiresArchyCliVerification ||
        s.yamlValidation.verificationStatus === 'pending_archy_cli_verify' ||
        s.inQueueYamlValidation?.requiresArchyCliVerification ||
        s.inQueueYamlValidation?.verificationStatus === 'pending_archy_cli_verify'
    );
    const orgDeps = Array.from(
      new Set(
        translation.scripts.flatMap((s) => [
          ...(s.yamlValidation.orgDependencies || []),
          ...(s.inQueueYamlValidation?.orgDependencies || []),
        ])
      )
    ).sort();
    const hotspots = Array.from(
      new Set(
        translation.scripts.flatMap((s) => [
          ...(s.yamlValidation.calibratedHotspots || []),
          ...(s.inQueueYamlValidation?.calibratedHotspots || []),
        ])
      )
    ).sort();
    const isAllValid = errors.length === 0 && translation.summary.yamlErrorCount === 0;
    const requiresCli = isAllValid && pendingCliScripts.length > 0;
    const vStatus: ArchyVerificationStatus = !isAllValid
      ? 'offline_validation_failed'
      : requiresCli
      ? 'pending_archy_cli_verify'
      : 'offline_heuristic_validated';
    return {
      isValid: isAllValid,
      errorCount: errors.length,
      warningCount: warnings.length,
      validScriptCount: translation.summary.yamlValidScriptCount,
      totalScriptCount: translation.summary.totalScripts,
      stats: null,
      errors,
      warnings,
      isCustomEdited: false,
      inQueueValidation: null,
      verificationStatus: vStatus,
      requiresArchyCliVerification: requiresCli,
      pendingCliVerifyCount: pendingCliScripts.length,
      cliVerifyCommandHint: 'archy validate --file <flow>.yaml',
      orgDependencies: orgDeps,
      calibratedHotspots: hotspots,
    };
  }, [isEditingYaml, liveEditorValidation, isMasterView, effectiveScript, translation]);

  const activeYamlContent =
    isEditingYaml && effectiveScript ? customYamlText : effectiveScript?.archyYaml || '';

  const activeModeReport = useMemo(() => {
    if (!effectiveScript) return null;
    return previewMode === 'avaya' ? effectiveScript.avayaView : effectiveScript.genesysView;
  }, [effectiveScript, previewMode]);

  const activePreviewCode = useMemo(() => {
    if (!effectiveScript) return '';
    if (previewMode === 'avaya') {
      return effectiveScript.avayaView?.ergebnisText || '';
    }
    if (previewMode === 'inqueue') {
      return effectiveScript.inQueueArchyYaml || '';
    }
    return activeYamlContent;
  }, [effectiveScript, previewMode, activeYamlContent]);

  const handleDownloadSingleYaml = () => {
    if (!effectiveScript) return;
    const blob = new Blob([activeYamlContent], {
      type: 'application/x-yaml;charset=utf-8',
    });
    downloadBlob(blob, effectiveScript.archyFilename);
  };

  const handleDownloadInQueueYaml = () => {
    if (!effectiveScript?.inQueueArchyYaml || !effectiveScript.inQueueArchyFilename) return;
    const blob = new Blob([effectiveScript.inQueueArchyYaml], {
      type: 'application/x-yaml;charset=utf-8',
    });
    downloadBlob(blob, effectiveScript.inQueueArchyFilename);
  };

  const handleDownloadMigrationGraphJson = () => {
    if (!effectiveScript?.flowIR) return;
    const blob = new Blob([JSON.stringify({ flowIR: effectiveScript.flowIR }, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    downloadBlob(blob, `${effectiveScript.cleanName}.graph.json`);
  };

  const handleDownloadZipAll = async () => {
    if (translation.scripts.length === 0 || isExportingZip) return;
    setIsExportingZip(true);
    try {
      const zipBlob = await exportAllArchyYamlsZipBlob(translation, {
        projectOverrides: effectiveProjectOverrides,
      });
      downloadBlob(zipBlob, 'genesys-archy-flows.zip');
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleCopyYaml = async () => {
    if (!effectiveScript) return;
    try {
      await navigator.clipboard.writeText(activePreviewCode);
      setCopiedYaml(true);
      setTimeout(() => setCopiedYaml(false), 2000);
    } catch {
      // Ignore if clipboard blocked
    }
  };

  const handleResetCustomYaml = () => {
    if (!effectiveScript) return;
    const baseline = effectiveScript.generatedArchyYaml || effectiveScript.archyYaml;
    setCustomYamlText(baseline);
    if (onChangeProjectOverrides) {
      const nextCustomMap = { ...(effectiveProjectOverrides.customYamlByScriptKey || {}) };
      delete nextCustomMap[effectiveScript.scriptKey];
      onChangeProjectOverrides(
        normalizeGenesysProjectOverrides({
          ...effectiveProjectOverrides,
          customYamlByScriptKey: nextCustomMap,
        })
      );
    }
  };

  if (translation.scripts.length === 0) {
    return (
      <div className="px-3 py-2 border-b border-orange-500/30 bg-orange-950/25 text-xs text-orange-200 flex items-center justify-between gap-2 shrink-0">
        <span className="font-medium">
          Genesys Cloud Architect Vorschau aktiv — lade zuerst Avaya-.s-Skripte oder ein Visio-Flow, um Archy YAML &amp; Ziel-Diagramm zu erzeugen.
        </span>
      </div>
    );
  }

  const validationBadgeLabel = displayedValidation.isValid
    ? isMasterView && !displayedValidation.isCustomEdited
      ? `YAML valide (${displayedValidation.validScriptCount}/${displayedValidation.totalScriptCount})`
      : displayedValidation.warningCount > 0
      ? `YAML valide · ${displayedValidation.warningCount} ${
          displayedValidation.warningCount === 1 ? 'Hinweis' : 'Hinweise'
        }`
      : 'YAML valide'
    : `${displayedValidation.errorCount} YAML-Fehler`;

  return (
    <div className="border-b border-orange-500/35 bg-slate-950/95 shrink-0">
      {/* Compact Primary Bar */}
      <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        {/* Left: Active Mode + Readiness Badge + Live YAML Validation Badge + Warnings */}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded bg-orange-600/25 border border-orange-500/50 text-orange-200 text-[11px] font-semibold whitespace-nowrap flex items-center gap-1">
            <Layers className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            <span>
              {isMasterView
                ? 'Genesys Ziel-Architektur (Master)'
                : `Genesys Flow: ${effectiveScript?.cleanName || ''}`}
            </span>
          </span>

          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-mono font-semibold tabular-nums whitespace-nowrap ${getReadinessBadgeClasses(
              displayedReadiness
            )}`}
            title={
              !isMasterView && effectiveScript
                ? effectiveScript.readinessReasons.join(' · ')
                : `Gering: ${translation.summary.lowCount} · Mittel: ${translation.summary.mediumCount} · Hoch: ${translation.summary.highCount}`
            }
          >
            Migrationsaufwand: {formatGenesysEffortLevel(displayedReadiness)}
          </span>

          <button
            type="button"
            onClick={() => setShowValidationPanel((v) => !v)}
            title={
              displayedValidation.isValid
                ? 'Archy-YAML & flowIR v1.2 Vollprüfung — klicken für Details, Archy-CLI Verify-Gate & offene Migrationsfragen'
                : `${displayedValidation.errorCount} Archy-YAML Schema-Fehler gefunden — klicken für Fehlerdetails (Export bleibt möglich)`
            }
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
              displayedValidation.isValid
                ? showValidationPanel
                  ? 'bg-emerald-500/30 border-emerald-400 text-emerald-100'
                  : 'bg-emerald-500/15 border-emerald-500/45 text-emerald-200 hover:bg-emerald-500/25'
                : showValidationPanel
                ? 'bg-rose-500/35 border-rose-400 text-rose-100'
                : 'bg-rose-500/20 border-rose-500/55 text-rose-200 hover:bg-rose-500/30'
            }`}
          >
            {displayedValidation.isValid ? (
              <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
            ) : (
              <XCircle className="w-3 h-3 text-rose-400 shrink-0" />
            )}
            <span>
              {validationBadgeLabel}
              {openReviewCount > 0 ? ` · ${openReviewCount} Review` : ''}
              {hintCleanupCount > 0 ? ` · ${hintCleanupCount} Hints` : ''}
            </span>
          </button>

          {displayedValidation.isValid &&
            displayedValidation.requiresArchyCliVerification && (
              <button
                type="button"
                onClick={() => setShowValidationPanel(true)}
                title="Offline heuristisch valide, aber echte Archy-CLI-Prüfung gegen Zielorg steht noch aus (GEN-15). Klicken für CLI-Befehl & Org-Abhängigkeiten."
                className="px-2 py-0.5 rounded border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-100 text-[11px] font-semibold whitespace-nowrap flex items-center gap-1 cursor-pointer transition-colors"
              >
                <ShieldAlert className="w-3 h-3 text-amber-300 shrink-0" />
                <span>
                  CLI-Verify ausstehend
                  {isMasterView && displayedValidation.pendingCliVerifyCount > 0
                    ? ` (${displayedValidation.pendingCliVerifyCount})`
                    : ''}
                </span>
              </button>
            )}

          {!isMasterView && isActiveScriptManuallyEdited && (
            <span
              title="Dieses Archy YAML wurde im zentralen Projekt-Override-Store manuell bearbeitet und wird in Einzel-YAML, ZIP und Callflow.html exportiert."
              className="px-2 py-0.5 rounded border border-amber-500/50 bg-amber-500/20 text-amber-100 text-[11px] font-semibold whitespace-nowrap flex items-center gap-1"
            >
              <Pencil className="w-3 h-3 text-amber-300 shrink-0" />
              <span>Manuell bearbeitet</span>
            </span>
          )}

          {isMasterView && (translation.summary.manuallyEditedScriptCount || 0) > 0 && (
            <span
              title="Mindestens ein Archy YAML im Workspace wurde manuell im Projekt-Override-Store angepasst und wird in ZIP & Callflow.html mitgenommen."
              className="px-2 py-0.5 rounded border border-amber-500/50 bg-amber-500/20 text-amber-100 text-[11px] font-semibold whitespace-nowrap flex items-center gap-1"
            >
              <Pencil className="w-3 h-3 text-amber-300 shrink-0" />
              <span>
                {translation.summary.manuallyEditedScriptCount}{' '}
                {translation.summary.manuallyEditedScriptCount === 1
                  ? 'YAML manuell bearbeitet'
                  : 'YAMLs manuell bearbeitet'}
              </span>
            </span>
          )}

          {isMasterView ? (
            <span className="text-[11px] font-mono text-slate-400 tabular-nums hidden xl:inline">
              Gering {translation.summary.lowCount} · Mittel {translation.summary.mediumCount} · Hoch{' '}
              {translation.summary.highCount} · Common Modules:{' '}
              {translation.summary.commonModuleCount}
              {inQueueSummary.total > 0 && (
                <>
                  {' '}· In-Queue: {inQueueSummary.total}
                  {inQueueSummary.errorCount > 0 ? (
                    <span className="text-rose-300 font-semibold">
                      {' '}({inQueueSummary.errorCount} Fehler)
                    </span>
                  ) : null}
                </>
              )}
            </span>
          ) : effectiveScript ? (
            <span className="text-[11px] text-slate-400 truncate max-w-[260px] hidden xl:inline">
              {effectiveScript.readinessReasons.join(' · ')}
            </span>
          ) : null}

          {displayedWarnings.length > 0 && (
            <button
              type="button"
              onClick={() => setShowWarnings((v) => !v)}
              className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                showWarnings
                  ? 'bg-amber-500/30 border-amber-400 text-amber-100'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-200 hover:bg-amber-500/25'
              }`}
            >
              <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
              <span className="tabular-nums">
                {displayedWarnings.length}{' '}
                {displayedWarnings.length === 1 ? 'Warnung' : 'Warnungen'}
              </span>
            </button>
          )}

          {onToggleCompatibilityStubMode && (
            <div
              className="inline-flex rounded border border-slate-700 bg-slate-900 p-0.5"
              role="group"
              aria-label="Genesys Migrations-Modus"
            >
              <button
                type="button"
                onClick={() => {
                  if (compatibilityStubMode) onToggleCompatibilityStubMode();
                }}
                title="Quelltreu (Strikt): Exakte 1:1-Übersetzung ohne erfundene getParticipantData- oder Lookup-Platzhalter; fehlende Quellen werden transparent als offene Migrationsfrage markiert."
                className={`px-2 py-0.5 rounded text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  !compatibilityStubMode
                    ? 'bg-emerald-600/35 text-emerald-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Quelltreu (Strikt)
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!compatibilityStubMode) onToggleCompatibilityStubMode();
                }}
                title="Platzhalter-Modus (Opt-In): Ergänzt fehlende Variablen und Subflows automatisch mit synthetischen getParticipantData-/Lookup-Platzhaltern für schnelle Import-Entwürfe."
                className={`px-2 py-0.5 rounded text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  compatibilityStubMode
                    ? 'bg-amber-500/30 text-amber-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Platzhalter-Modus
              </button>
            </div>
          )}

          {!compatibilityStubMode && canEditHolidayConfig && (
            <>
              <button
                type="button"
                onClick={handleToggleResolvedTargetMode}
                title={
                  effectiveResolvedConfig.enabled
                    ? 'Holiday DB: Guarded Standard aktiv — erkannte externe Feiertags-DB-Muster mit zeitbezogener Prüfung werden via Data Action (Holiday_Service / CheckHolidayByDate) oder Data Table auf Flow.IsExternalHolidayToday (boolean, fail-open false bei failure/timeout) mit terminalem Feiertagszweig gerendert. Alle anderen Variablen bleiben im Modus Quelltreu (Strikt).'
                    : 'Strict Holiday Review aktiv — zeigt den unveränderten Legacy-Vergleich inkl. Review-Hinweisen. Klicken, um Holiday DB: Guarded Standard zu aktivieren.'
                }
                className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                  effectiveResolvedConfig.enabled
                    ? 'bg-cyan-500/20 border-cyan-400/65 text-cyan-100 hover:bg-cyan-500/30'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Database className="w-3 h-3 text-cyan-400 shrink-0" />
                <span>
                  {effectiveResolvedConfig.enabled
                    ? 'Holiday DB: Guarded Standard'
                    : 'Strict Holiday Review'}
                </span>
              </button>

              {(effectiveResolvedConfig.enabled || activeMappingCount > 0) && (
                <div
                  className="inline-flex rounded border border-slate-700 bg-slate-900 p-0.5"
                  role="group"
                  aria-label="Holiday DB Lookup Target"
                >
                  <button
                    type="button"
                    onClick={() => handleChangeHolidayLookupTarget('dataAction')}
                    className={`px-1.5 py-0.25 rounded text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      effectiveResolvedConfig.holidayLookupTarget !== 'dataTable'
                        ? 'bg-cyan-600/35 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Data Action
                  </button>
                  <button
                    type="button"
                    onClick={() => handleChangeHolidayLookupTarget('dataTable')}
                    className={`px-1.5 py-0.25 rounded text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      effectiveResolvedConfig.holidayLookupTarget === 'dataTable'
                        ? 'bg-cyan-600/35 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Data Table
                  </button>
                </div>
              )}

              {detectedHolidayVariables.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHolidayMappings((v) => !v)}
                  className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                    showHolidayMappings || activeMappingCount > 0
                      ? 'bg-slate-800 border-cyan-500/50 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
                  }`}
                  title="Per-Variable Holiday DB Mapping-Overrides konfigurieren"
                >
                  <SlidersHorizontal className="w-3 h-3 text-cyan-400 shrink-0" />
                  <span>
                    Holiday Mappings
                    {activeMappingCount > 0 ? ` (${activeMappingCount})` : ''}
                  </span>
                </button>
              )}
            </>
          )}

          {onChangeProjectOverrides &&
            (detectedTransferTargets.length > 0 ||
              overrideCounts.targetClassificationOverrideCount > 0) && (
              <button
                type="button"
                onClick={() => setShowTargetOverrides((v) => !v)}
                className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                  showTargetOverrides || overrideCounts.targetClassificationOverrideCount > 0
                    ? 'bg-slate-800 border-amber-500/50 text-amber-200'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
                }`}
                title="Target-Klassifikations-Overrides (Queue vs. E.164 vs. internes Skript) im zentralen Projekt-Override-Store verwalten"
              >
                <SlidersHorizontal className="w-3 h-3 text-amber-400 shrink-0" />
                <span>
                  Target-Overrides
                  {overrideCounts.targetClassificationOverrideCount > 0
                    ? ` (${overrideCounts.targetClassificationOverrideCount})`
                    : ''}
                </span>
              </button>
            )}

          {onChangeTranslateSettings && (
            <button
              type="button"
              onClick={() => setShowTranslateSettings((v) => !v)}
              className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                showTranslateSettings || hasNonDefaultTranslateSettings
                  ? 'bg-slate-800 border-orange-500/55 text-orange-200'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
              }`}
              title="GEN-12 / GEN-13 Optionen: Prioritäts-Mapping, Standardsprache, Landesvorwahl, Ziel-Division & Prompt-Ausgabemodus konfigurieren"
            >
              <SlidersHorizontal className="w-3 h-3 text-orange-400 shrink-0" />
              <span>
                Optionen (Sprache / Priorität)
                {hasNonDefaultTranslateSettings ? ' · Aktiv' : ''}
              </span>
            </button>
          )}
        </div>

        {/* Right: Feasibility Guide + Archy YAML / flowIR Preview & Downloads (Export remains always enabled) */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowFeasibilityModal(true)}
            title="Genesys Architect & Admin Lösungs-Leitfaden öffnen (Flow-Regeln, Umwege, YAML-Muster & Admin-Checkliste)"
            className="px-2.5 py-1 rounded-md border border-orange-500/45 bg-orange-950/35 hover:bg-orange-900/45 text-orange-100 text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Compass className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            <span>
              Wie in Genesys möglich?
              {feasibilityReport.counts.totalDetected > 0
                ? ` (${feasibilityReport.counts.totalDetected})`
                : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowYamlPreview((v) => !v)}
            className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              showYamlPreview
                ? 'bg-orange-600/30 border-orange-400/60 text-orange-100'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
            }`}
          >
            <Code2 className="w-3.5 h-3.5 text-orange-400 shrink-0" />
            <span>{showYamlPreview ? 'YAML / IR schließen' : 'Archy YAML / IR'}</span>
          </button>

          {effectiveScript && (
            <>
              <button
                type="button"
                onClick={handleDownloadSingleYaml}
                title={
                  displayedValidation.isValid
                    ? `Einzelnes Genesys Archy YAML (${effectiveScript.archyFilename}) aus dem RAM herunterladen`
                    : `Hinweis: Enthält ${displayedValidation.errorCount} Schema-Fehler — Export bleibt trotzdem möglich`
                }
                className="px-2.5 py-1 rounded-md bg-orange-600 hover:bg-orange-500 text-white text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>{effectiveScript.archyFilename}</span>
                {!displayedValidation.isValid && (
                  <AlertTriangle className="w-3 h-3 text-amber-200 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadMigrationGraphJson}
                title={`Kanonische flowIR v1.2 Zwischenrepräsentation (${effectiveScript.cleanName}.graph.json) als JSON herunterladen`}
                className="px-2 py-1 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>flowIR (.json)</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleDownloadZipAll}
            disabled={isExportingZip}
            title={
              translation.summary.yamlErrorCount === 0
                ? 'Alle generierten Archy-YAML-Dateien + flowIR v1.2 + Migrationsaufwand-Übersicht als ZIP aus dem RAM herunterladen'
                : `Hinweis: ${translation.summary.yamlErrorCount} Schema-Fehler im Workspace — ZIP-Export bleibt trotzdem möglich`
            }
            className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            <Archive className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>
              {isExportingZip
                ? 'ZIP wird erstellt…'
                : `Alle YAML (.zip · ${translation.scripts.length})`}
            </span>
          </button>
        </div>
      </div>

      {/* Expandable Per-Variable Holiday DB Mappings Panel (v1.6.5) */}
      {!compatibilityStubMode &&
        canEditHolidayConfig &&
        showHolidayMappings &&
        detectedHolidayVariables.length > 0 && (
          <div className="px-3 py-2 border-t border-slate-800 bg-slate-900/95 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-wide text-cyan-300">
              <span>
                Holiday DB: Guarded Standard — Mappings ·{' '}
                {effectiveResolvedConfig.enabled
                  ? `Aktiv (${
                      effectiveResolvedConfig.holidayLookupTarget === 'dataTable'
                        ? 'Data Table'
                        : 'Data Action'
                    })`
                  : 'Strict Holiday Review — Einzel-Overrides optional'}
              </span>
              <button
                type="button"
                onClick={() => setShowHolidayMappings(false)}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
                aria-label="Holiday Mappings schließen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-1">
              {detectedHolidayVariables.map((item) => {
                const mappingEntry = Object.entries(
                  effectiveResolvedConfig.variableMappings || {}
                ).find(([k]) => k.toLowerCase() === item.name.toLowerCase())?.[1];
                const currentMode: 'inherit' | 'dataAction' | 'dataTable' | 'disabled' =
                  mappingEntry === undefined
                    ? 'inherit'
                    : mappingEntry.enabled === false
                    ? 'disabled'
                    : mappingEntry.lookupTarget || 'dataAction';
                return (
                  <div
                    key={item.name}
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-950/70 border border-slate-800 rounded px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-slate-100">{item.name}</span>
                      {item.resolvedRecord ? (
                        <span className="text-[10.5px] text-cyan-200 font-mono">
                          {item.resolvedRecord.lookupTarget === 'dataTable'
                            ? 'Data Table'
                            : 'Data Action'}{' '}
                          ({item.resolvedRecord.lookupActionOrTable}) → Flow.
                          {item.resolvedRecord.booleanVarName} · terminal
                        </span>
                      ) : (
                        <span className="text-[10.5px] text-slate-400">
                          Strict Holiday Review (Legacy-Vergleich aktiv)
                        </span>
                      )}
                    </div>
                    <div className="inline-flex rounded border border-slate-700 bg-slate-900 p-0.5 shrink-0">
                      {(
                        [
                          ['inherit', 'Standard'],
                          ['dataAction', 'Data Action'],
                          ['dataTable', 'Data Table'],
                          ...(effectiveResolvedConfig.enabled
                            ? ([['disabled', 'Strict Holiday Review']] as const)
                            : []),
                        ] as const
                      ).map(([modeVal, label]) => (
                        <button
                          key={modeVal}
                          type="button"
                          onClick={() => handleSetVariableMappingMode(item.name, modeVal)}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            currentMode === modeVal
                              ? 'bg-cyan-600/35 text-cyan-100'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

      {/* Expandable Target Classification Overrides Panel (GEN-16) */}
      {onChangeProjectOverrides && showTargetOverrides && (
        <div className="px-3 py-2 border-t border-slate-800 bg-slate-900/95 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-wide text-amber-300">
            <span>
              Projekt-Override-Store · Target-Klassifikation (Queue vs. E.164 vs. Skript)
            </span>
            <button
              type="button"
              onClick={() => setShowTargetOverrides(false)}
              className="text-slate-400 hover:text-slate-200 cursor-pointer"
              aria-label="Target-Overrides schließen"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {detectedTransferTargets.map((item) => {
              const currentOverride =
                effectiveProjectOverrides.targetClassificationOverrides[item.key] || 'auto';
              return (
                <div
                  key={item.key}
                  className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-950/70 border border-slate-800 rounded px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-slate-100">{item.key}</span>
                    {item.normalizedDisplay && (
                      <span className="text-[10.5px] text-slate-400 font-mono">
                        → {item.normalizedDisplay}
                      </span>
                    )}
                    {item.detectedKind && (
                      <span className="text-[10px] text-slate-400">({item.detectedKind})</span>
                    )}
                  </div>
                  <div className="inline-flex rounded border border-slate-700 bg-slate-900 p-0.5 shrink-0">
                    {(
                      [
                        ['auto', 'Auto'],
                        ['internal-queue', 'ACD-Queue'],
                        ['external-e164', 'E.164'],
                        ['internal-script', 'Skript'],
                      ] as const
                    ).map(([kindVal, label]) => (
                      <button
                        key={kindVal}
                        type="button"
                        onClick={() => handleSetTargetClassificationOverride(item.key, kindVal)}
                        className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          currentOverride === kindVal
                            ? 'bg-amber-600/35 text-amber-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80">
            <input
              type="text"
              value={newTargetOverrideKey}
              onChange={(e) => setNewTargetOverrideKey(e.target.value)}
              placeholder="Ziel-Token/CDN (z. B. 4711 oder CDN_SALES)…"
              className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] font-mono text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none w-60"
            />
            {(
              [
                ['internal-queue', '+ als ACD-Queue'],
                ['external-e164', '+ als E.164'],
                ['internal-script', '+ als Skript'],
              ] as const
            ).map(([kindVal, label]) => (
              <button
                key={kindVal}
                type="button"
                disabled={!newTargetOverrideKey.trim()}
                onClick={() => {
                  handleSetTargetClassificationOverride(newTargetOverrideKey, kindVal);
                  setNewTargetOverrideKey('');
                }}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-slate-200 font-medium cursor-pointer disabled:opacity-45"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Expandable GEN-12 / GEN-13 Translate Options Drawer (Priorität, Sprache, Telefonie, Division, Prompt-Modus) */}
      {onChangeTranslateSettings && showTranslateSettings && (
        <div className="px-3 py-2.5 border-t border-slate-800 bg-slate-900/95 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-wide text-orange-300">
            <span>
              Migrations-Optionen (GEN-12 Priorität · GEN-13 Sprache, Telefonie, Division &amp; Prompts)
            </span>
            <div className="flex items-center gap-2">
              {hasNonDefaultTranslateSettings && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeTranslateSettings(
                      normalizeGenesysTranslateUiSettings(DEFAULT_GENESYS_TRANSLATE_UI_SETTINGS)
                    )
                  }
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] font-medium text-slate-200 normal-case cursor-pointer flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Standardwerte</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTranslateSettings(false)}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
                aria-label="Migrations-Optionen schließen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-2 text-[11px]">
            {/* 1. GEN-12 Priority Mapping Policy */}
            <div className="rounded border border-slate-800 bg-slate-950/75 p-2 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Prioritäts-Skala (GEN-12)
              </div>
              <select
                aria-label="Prioritäts-Mapping-Modus"
                value={effectiveTranslateSettings.priorityMappingPolicy.mode}
                onChange={(e) =>
                  updateTranslateSettings({
                    priorityMappingPolicy: {
                      ...effectiveTranslateSettings.priorityMappingPolicy,
                      mode: e.target.value as PriorityMappingMode,
                    },
                  })
                }
                className="w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-100 focus:border-orange-400 focus:outline-none cursor-pointer"
              >
                <option value="raw_with_mandatory_review">
                  Rohwert + Pflicht-Review (Standard)
                </option>
                <option value="inverted_linear">
                  Invertiert-linear (Avaya 1=hoch → Genesys)
                </option>
              </select>
              {effectiveTranslateSettings.priorityMappingPolicy.mode === 'inverted_linear' && (
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <label className="space-y-0.5">
                    <span className="block text-[9.5px] text-slate-400">Avaya max</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={effectiveTranslateSettings.priorityMappingPolicy.avayaScaleMax ?? 10}
                      onChange={(e) =>
                        updateTranslateSettings({
                          priorityMappingPolicy: {
                            ...effectiveTranslateSettings.priorityMappingPolicy,
                            avayaScaleMax: Number(e.target.value) || 10,
                          },
                        })
                      }
                      className="w-full px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-100"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="block text-[9.5px] text-slate-400">Genesys max</span>
                    <input
                      type="number"
                      min={1}
                      max={1000000}
                      value={effectiveTranslateSettings.priorityMappingPolicy.genesysScaleMax ?? 100}
                      onChange={(e) =>
                        updateTranslateSettings({
                          priorityMappingPolicy: {
                            ...effectiveTranslateSettings.priorityMappingPolicy,
                            genesysScaleMax: Number(e.target.value) || 100,
                          },
                        })
                      }
                      className="w-full px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-100"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* 2. GEN-13 Default Language */}
            <div className="rounded border border-slate-800 bg-slate-950/75 p-2 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Standardsprache (BCP-47)
              </div>
              <div className="flex gap-1">
                <select
                  aria-label="Standardsprache Vorauswahl"
                  value={
                    ['de-de', 'en-us', 'en-gb', 'fr-fr', 'es-es', 'it-it', 'nl-nl'].includes(
                      effectiveTranslateSettings.defaultLanguage
                    )
                      ? effectiveTranslateSettings.defaultLanguage
                      : '__custom__'
                  }
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      updateTranslateSettings({ defaultLanguage: e.target.value });
                    }
                  }}
                  className="px-1.5 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-100 focus:border-orange-400 focus:outline-none cursor-pointer"
                >
                  <option value="de-de">de-de</option>
                  <option value="en-us">en-us</option>
                  <option value="en-gb">en-gb</option>
                  <option value="fr-fr">fr-fr</option>
                  <option value="es-es">es-es</option>
                  <option value="it-it">it-it</option>
                  <option value="nl-nl">nl-nl</option>
                  <option value="__custom__">Eigene…</option>
                </select>
                <input
                  type="text"
                  aria-label="Standardsprache Code"
                  value={draftLanguage}
                  onChange={(e) => setDraftLanguage(e.target.value)}
                  onBlur={commitDraftLanguage}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitDraftLanguage();
                    }
                  }}
                  placeholder="de-de"
                  className="min-w-0 flex-1 px-2 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-100 focus:border-orange-400 focus:outline-none"
                />
              </div>
              <div className="text-[9.5px] text-slate-400 leading-tight">
                supportedLanguages werden automatisch aus SET LANGUAGE + Standardsprache abgeleitet.
              </div>
            </div>

            {/* 3. GEN-13 Default Country Calling Code */}
            <div className="rounded border border-slate-800 bg-slate-950/75 p-2 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Landesvorwahl (E.164)
              </div>
              <div className="flex gap-1">
                <select
                  aria-label="Landesvorwahl Vorauswahl"
                  value={
                    ['+49', '+43', '+41', '+44', '+1', '+33'].includes(
                      effectiveTranslateSettings.defaultCountryCallingCode
                    )
                      ? effectiveTranslateSettings.defaultCountryCallingCode
                      : '__custom__'
                  }
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      updateTranslateSettings({ defaultCountryCallingCode: e.target.value });
                    }
                  }}
                  className="px-1.5 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-100 focus:border-orange-400 focus:outline-none cursor-pointer"
                >
                  <option value="+49">+49 (DE)</option>
                  <option value="+43">+43 (AT)</option>
                  <option value="+41">+41 (CH)</option>
                  <option value="+44">+44 (UK)</option>
                  <option value="+1">+1 (US)</option>
                  <option value="+33">+33 (FR)</option>
                  <option value="__custom__">Eigene…</option>
                </select>
                <input
                  type="text"
                  aria-label="Landesvorwahl Code"
                  value={draftCountryCode}
                  onChange={(e) => setDraftCountryCode(e.target.value)}
                  onBlur={commitDraftCountryCode}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitDraftCountryCode();
                    }
                  }}
                  placeholder="+49"
                  className="min-w-0 flex-1 px-2 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-100 focus:border-orange-400 focus:outline-none"
                />
              </div>
              <div className="text-[9.5px] text-slate-400 leading-tight">
                Für E.164-Normalisierung externer Ziele &amp; Callback-Nummern.
              </div>
            </div>

            {/* 4. GEN-13 Target Division */}
            <div className="rounded border border-slate-800 bg-slate-950/75 p-2 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Ziel-Division (Archy)
              </div>
              <input
                type="text"
                aria-label="Genesys Ziel-Division"
                value={draftDivision}
                onChange={(e) => setDraftDivision(e.target.value)}
                onBlur={commitDraftDivision}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitDraftDivision();
                  }
                }}
                placeholder="Leer = weglassen (z. B. Home)"
                className="w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-100 placeholder-slate-500 focus:border-orange-400 focus:outline-none"
              />
              <div className="text-[9.5px] text-slate-400 leading-tight">
                Wird nur gesetzt, wenn nicht leer; muss in Zielorg existieren.
              </div>
            </div>

            {/* 5. GEN-13 Audio Binding Mode */}
            <div className="rounded border border-slate-800 bg-slate-950/75 p-2 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Prompt-Ausgabe (Audio)
              </div>
              <select
                aria-label="Audio-Prompt-Ausgabemodus"
                value={effectiveTranslateSettings.audioBindingMode}
                onChange={(e) =>
                  updateTranslateSettings({
                    audioBindingMode: e.target.value as AudioBindingMode,
                  })
                }
                className="w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-100 focus:border-orange-400 focus:outline-none cursor-pointer"
              >
                <option value="tts_placeholder">TTS-Platzhalter (Standard)</option>
                <option value="user_prompt_ref">User-Prompt-Referenz (Prompt.&lt;Slug&gt;)</option>
              </select>
              <div className="text-[9.5px] text-slate-400 leading-tight">
                Prompt.&lt;Slug&gt; erfordert externen Upload in Genesys Admin.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Expandable Archy YAML + flowIR v1.2 Validation Panel */}
      {showValidationPanel && (
        <div className="px-3 py-2 border-t border-slate-800 bg-slate-900/95 max-h-72 overflow-y-auto space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-wide pb-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className={displayedValidation.isValid ? 'text-emerald-300' : 'text-rose-300'}>
                YAML Schema Errors: {displayedValidation.errorCount} · Open Review Signals: {openReviewCount} · Hints / Cleanup: {hintCleanupCount}
                {displayedValidation.warningCount > 0 ? ` · YAML Hints: ${displayedValidation.warningCount}` : ''}
              </span>
              {isMasterView && inQueueSummary.total > 0 && (
                <span className="font-mono text-slate-300 normal-case font-normal">
                  · In-Queue Begleit-Flows: {inQueueSummary.validCount}/{inQueueSummary.total}{' '}
                  <span
                    className={
                      inQueueSummary.errorCount === 0
                        ? 'text-emerald-300'
                        : 'text-rose-300 font-semibold'
                    }
                  >
                    {inQueueSummary.errorCount === 0
                      ? 'valide'
                      : `(${inQueueSummary.errorCount} Fehler)`}
                  </span>
                </span>
              )}
              {displayedValidation.stats && (
                <span className="font-mono text-slate-400 normal-case font-normal">
                  {displayedValidation.stats.lineCount} Zeilen · {displayedValidation.stats.taskCount}{' '}
                  Tasks · {displayedValidation.stats.actionCount} Actions ·{' '}
                  {displayedValidation.stats.variableCount} Variablen
                  {!isMasterView && effectiveScript?.migrationGraph && (
                    <>
                      {' '}· {effectiveScript.migrationGraph.diagnostics.branchNodeCount} Branches
                      {effectiveScript.migrationGraph.diagnostics.inlinedSectionCount > 0
                        ? ` · ${effectiveScript.migrationGraph.diagnostics.inlinedSectionCount} Sections geinlined`
                        : ''}
                      {effectiveScript.metrics.prunedDeadPathCount > 0
                        ? ` · ${effectiveScript.metrics.prunedDeadPathCount} Dead Paths bereinigt`
                        : ''}
                      {(effectiveScript.migrationGraph.diagnostics.prunedUnreachableTasks?.length || 0) > 0
                        ? ` · ${effectiveScript.migrationGraph.diagnostics.prunedUnreachableTasks!.length} unerreichbare Tasks bereinigt`
                        : ''}
                    </>
                  )}
                  {!isMasterView && effectiveScript?.inQueueYamlValidation && (
                    <>
                      {' '}· In-Queue:{' '}
                      <span
                        className={
                          effectiveScript.inQueueYamlValidation.isValid
                            ? 'text-emerald-300'
                            : 'text-rose-300 font-semibold'
                        }
                      >
                        {effectiveScript.inQueueYamlValidation.isValid
                          ? 'Valide'
                          : `${effectiveScript.inQueueYamlValidation.errors.length} Fehler`}
                      </span>
                    </>
                  )}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowValidationPanel(false)}
              className="text-slate-400 hover:text-slate-200 cursor-pointer"
              aria-label="Validierungsdetails schließen"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* GEN-15 Honest Archy-CLI Verify-Gate Status Box */}
          <div
            className={`rounded border px-2.5 py-2 text-[11px] space-y-1.5 ${
              displayedValidation.verificationStatus === 'offline_validation_failed'
                ? 'border-rose-500/40 bg-rose-950/30 text-rose-100'
                : displayedValidation.verificationStatus === 'archy_cli_verified'
                ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-100'
                : 'border-amber-500/40 bg-amber-950/25 text-amber-100'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                <Terminal
                  className={`w-3.5 h-3.5 shrink-0 ${
                    displayedValidation.verificationStatus === 'offline_validation_failed'
                      ? 'text-rose-300'
                      : displayedValidation.verificationStatus === 'archy_cli_verified'
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                  }`}
                />
                <span>
                  Archy-CLI Verify-Gate (Offline-Kalibrierung · GEN-15):{' '}
                  <span className="font-mono">
                    {displayedValidation.verificationStatus}
                  </span>
                </span>
              </div>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950/70 border border-slate-700 text-slate-300">
                6 Kalibrierungs-Referenzfälle (offline)
              </span>
            </div>
            <p className="text-[10.5px] text-slate-300 leading-snug">
              Keine echte Archy-CLI und keine Genesys-Zielorg im Browser angebunden. Die lokale
              Prüfung verifiziert Schema-Keys, Einrückung, RefIds und kalibrierte Hotspots; eine
              verbindliche Zielorg-Prüfung erfolgt extern per Archy-CLI (Voraussetzungen siehe{' '}
              <span className="font-mono text-slate-200">admin-prerequisites.json</span> im ZIP).
            </p>
            {displayedValidation.cliVerifyCommandHint && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-slate-950/80 border border-slate-800 px-2 py-1">
                <code className="font-mono text-[10.5px] text-cyan-200 break-all">
                  {displayedValidation.cliVerifyCommandHint}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        displayedValidation.cliVerifyCommandHint
                      );
                      setCopiedCliHint(true);
                      setTimeout(() => setCopiedCliHint(false), 1800);
                    } catch {
                      // Ignore clipboard block
                    }
                  }}
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 flex items-center gap-1 cursor-pointer shrink-0"
                >
                  {copiedCliHint ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedCliHint ? 'Kopiert' : 'CLI-Befehl kopieren'}</span>
                </button>
              </div>
            )}
            {(displayedValidation.orgDependencies.length > 0 ||
              displayedValidation.calibratedHotspots.length > 0) && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-300">
                {displayedValidation.orgDependencies.length > 0 && (
                  <span>
                    <strong className="text-slate-200">Org-Abhängigkeiten:</strong>{' '}
                    <span className="font-mono">
                      {displayedValidation.orgDependencies.join(', ')}
                    </span>
                  </span>
                )}
                {displayedValidation.calibratedHotspots.length > 0 && (
                  <span>
                    <strong className="text-slate-200">Kalibrierte Hotspots:</strong>{' '}
                    <span className="font-mono">
                      {displayedValidation.calibratedHotspots.join(', ')}
                    </span>
                  </span>
                )}
              </div>
            )}
          </div>

          {displayedValidation.errors.length === 0 &&
            displayedValidation.warnings.length === 0 &&
            displayedIrFindings.length === 0 && (
              <div className="flex items-center gap-2 text-[11px] bg-emerald-950/40 border border-emerald-500/35 rounded px-2.5 py-1.5 text-emerald-200">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>
                  Alle Schema-Keys, 2-Space-Einrückungen, RefIds, Variablen-Scopes
                  {!isMasterView && effectiveScript?.inQueueYamlValidation ? ', In-Queue Begleit-YAML' : ''} und flowIR-v1.2-Regeln wurden ohne Befund bestanden.
                </span>
              </div>
            )}

          {displayedValidation.errors.map((err, idx) => (
            <div
              key={`err-${err.fileName}-${err.code}-${err.lineNumber}-${idx}`}
              className="flex items-start justify-between gap-2 text-[11px] bg-rose-950/35 border border-rose-500/35 rounded px-2.5 py-1.5"
            >
              <div className="min-w-0 space-y-0.5">
                <div>
                  <span className="font-mono text-rose-300 font-semibold mr-1.5">
                    {err.fileName} · Zeile {err.lineNumber} [{err.code}]
                  </span>
                  <span className="text-slate-100">{err.message}</span>
                </div>
                {err.suggestion && (
                  <div className="text-[10.5px] text-rose-200/80">
                    Empfehlung: {err.suggestion}
                  </div>
                )}
              </div>
              {isMasterView && !displayedValidation.isCustomEdited && onSelectDetailScript && (
                <button
                  type="button"
                  onClick={() => onSelectDetailScript(err.scriptNumber)}
                  className="text-[10.5px] font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Flow öffnen →
                </button>
              )}
            </div>
          ))}

          {displayedValidation.warnings.map((warn, idx) => (
            <div
              key={`warn-${warn.fileName}-${warn.code}-${warn.lineNumber}-${idx}`}
              className="flex items-start justify-between gap-2 text-[11px] bg-amber-950/30 border border-amber-500/30 rounded px-2.5 py-1.5"
            >
              <div className="min-w-0 space-y-0.5">
                <div>
                  <span className="font-mono text-amber-300 font-semibold mr-1.5">
                    {warn.fileName} · Zeile {warn.lineNumber} [{warn.code}]
                  </span>
                  <span className="text-slate-200">{warn.message}</span>
                </div>
                {warn.suggestion && (
                  <div className="text-[10.5px] text-amber-200/80">
                    Hinweis: {warn.suggestion}
                  </div>
                )}
              </div>
              {isMasterView && !displayedValidation.isCustomEdited && onSelectDetailScript && (
                <button
                  type="button"
                  onClick={() => onSelectDetailScript(warn.scriptNumber)}
                  className="text-[10.5px] font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Flow öffnen →
                </button>
              )}
            </div>
          ))}

          {displayedIrFindings.length > 0 && (
            <div className="space-y-2.5 pt-1">
              <div
                className={`text-[10.5px] rounded border px-2.5 py-1.5 ${
                  compatibilityStubMode
                    ? 'border-amber-500/40 bg-amber-950/30 text-amber-100'
                    : translation.resolvedTargetMode
                    ? 'border-cyan-500/40 bg-cyan-950/30 text-cyan-100'
                    : 'border-cyan-500/30 bg-cyan-950/20 text-cyan-100'
                }`}
              >
                {compatibilityStubMode
                  ? 'Platzhalter-Modus (Opt-In): Synthetische Platzhalter füllen fehlende Variablen temporär auf, während Semantic-Review-Risiken, Fallthroughs und fehlende Subflows sichtbar bleiben.'
                  : translation.resolvedTargetMode
                  ? `Quelltreu (Strikt) · Holiday DB: Guarded Standard (${
                      effectiveResolvedConfig.holidayLookupTarget === 'dataTable'
                        ? 'Data Table'
                        : 'Data Action'
                    }): Erkannte externe Feiertags-DB-Quellen mit zeitbezogener Prüfung werden über Lookup + kanonisches Boolean (Flow.IsExternalHolidayToday, Fail-Open false bei failure/timeout) mit terminalem Feiertagszweig gerendert. Alle anderen unbelegten Variablen bleiben unverändert im Review-Modus.`
                  : 'Quelltreu (Strikt) · Strict Holiday Review: Offene Review-Signale sind bewusste Migrationsnachweise (# OFFENE MIGRATIONSFRAGE), keine Konverter-Defekte.'}
              </div>

              {groupedPrimaryFindings.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                    Open Review Signals — Actionable &amp; Semantic Review ({openReviewCount})
                  </div>
                  {groupedPrimaryFindings.map((group) => (
                    <div key={`primary-${group.category}`} className="space-y-1">
                      <div className="text-[10px] font-semibold text-slate-300 flex items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 font-mono text-[9.5px]">
                          {group.label}
                        </span>
                        <span className="text-slate-500 font-mono">({group.items.length})</span>
                      </div>
                      {group.items.map((finding, idx) => {
                        const traceLabel = finding.sourceTrace
                          ? `${finding.sourceTrace.script}${
                              finding.sourceTrace.section ? ` · ${finding.sourceTrace.section}` : ''
                            } · Z.${finding.sourceTrace.lineStart}`
                          : finding.fileName;
                        const isSemantic = finding.warningClass === 'semantic_review';
                        const badgeClass =
                          finding.severity === 'ERROR'
                            ? 'text-rose-300 border-rose-500/35 bg-rose-950/30'
                            : isSemantic
                            ? 'text-cyan-200 border-cyan-500/35 bg-cyan-950/25'
                            : 'text-amber-300 border-amber-500/30 bg-amber-950/25';
                        return (
                          <div
                            key={`ir-primary-${group.category}-${finding.fileName}-${finding.code}-${finding.nodeId || idx}-${idx}`}
                            className={`flex items-start justify-between gap-2 text-[11px] border rounded px-2.5 py-1.5 ${badgeClass}`}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-semibold">
                                  [{finding.code}] {traceLabel}
                                </span>
                                <span
                                  className={`px-1 py-0.2 rounded border text-[9.5px] font-semibold ${
                                    isSemantic
                                      ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                                      : 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                                  }`}
                                >
                                  {WARNING_CLASS_LABELS[finding.warningClass]}
                                </span>
                              </div>
                              <div className="text-slate-100">{finding.message}</div>
                              {finding.variableName && (
                                <div className="text-[10.5px] text-slate-300/85">
                                  Variable: <span className="font-mono">{finding.variableName}</span>
                                </div>
                              )}
                            </div>
                            {isMasterView && onSelectDetailScript && (
                              <button
                                type="button"
                                onClick={() => onSelectDetailScript(finding.scriptNumber)}
                                className="text-[10.5px] font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                Flow öffnen →
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}

              {groupedSecondaryFindings.length > 0 && (
                <div className="pt-1 border-t border-slate-800/80 space-y-1.5">
                  <button
                    type="button"
                    onClick={() => setShowHintsAndCleanup((v) => !v)}
                    className="w-full flex items-center justify-between text-left px-2 py-1 rounded bg-slate-950/70 hover:bg-slate-800/60 border border-slate-800 text-[10.5px] font-semibold text-slate-300 cursor-pointer transition-colors"
                  >
                    <span>
                      Source Hints &amp; Cleanup ({hintCleanupCount})
                    </span>
                    <span className="text-slate-400 font-mono text-[10px]">
                      {showHintsAndCleanup ? 'Ausblenden ▲' : 'Anzeigen ▼'}
                    </span>
                  </button>
                  {showHintsAndCleanup && (
                    <div className="space-y-1.5 pl-1">
                      {groupedSecondaryFindings.map((group) => (
                        <div key={`secondary-${group.category}`} className="space-y-1">
                          <div className="text-[10px] font-semibold text-slate-400 flex items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono text-[9.5px]">
                              {group.label}
                            </span>
                            <span className="text-slate-500 font-mono">({group.items.length})</span>
                          </div>
                          {group.items.map((finding, idx) => {
                            const traceLabel = finding.sourceTrace
                              ? `${finding.sourceTrace.script}${
                                  finding.sourceTrace.section ? ` · ${finding.sourceTrace.section}` : ''
                                } · Z.${finding.sourceTrace.lineStart}`
                              : finding.fileName;
                            return (
                              <div
                                key={`ir-secondary-${group.category}-${finding.fileName}-${finding.code}-${finding.nodeId || idx}-${idx}`}
                                className="flex items-start justify-between gap-2 text-[11px] border border-slate-800 bg-slate-950/55 text-slate-300 rounded px-2.5 py-1.5"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-mono font-semibold text-slate-300">
                                      [{finding.code}] {traceLabel}
                                    </span>
                                    <span className="px-1 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-300 text-[9.5px] font-semibold">
                                      {WARNING_CLASS_LABELS[finding.warningClass]}
                                    </span>
                                  </div>
                                  <div className="text-slate-300/90">{finding.message}</div>
                                </div>
                                {isMasterView && onSelectDetailScript && (
                                  <button
                                    type="button"
                                    onClick={() => onSelectDetailScript(finding.scriptNumber)}
                                    className="text-[10.5px] font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Flow öffnen →
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Expandable Warnings Drawer */}
      {showWarnings && displayedWarnings.length > 0 && (
        <div className="px-3 py-2 border-t border-slate-800 bg-slate-900/90 max-h-40 overflow-y-auto space-y-1">
          <div className="flex items-center justify-between text-[10.5px] font-semibold text-amber-300 uppercase tracking-wide pb-0.5">
            <span>Genesys Migrations-Warnungen ({displayedWarnings.length})</span>
            <button
              type="button"
              onClick={() => setShowWarnings(false)}
              className="text-slate-400 hover:text-slate-200 cursor-pointer"
              aria-label="Warnungen schließen"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {displayedWarnings.map((w, idx) => (
            <div
              key={`${w.fileName}-${w.code}-${w.lineNumber || idx}-${idx}`}
              className="flex items-start justify-between gap-2 text-[11px] bg-slate-950/70 border border-amber-500/25 rounded px-2.5 py-1.5"
            >
              <div className="min-w-0">
                <span className="font-mono text-amber-300 mr-1.5">{w.fileName}:</span>
                <span className="text-slate-200">{w.message}</span>
              </div>
              {isMasterView && onSelectDetailScript && (
                <button
                  type="button"
                  onClick={() => onSelectDetailScript(w.scriptNumber)}
                  className="text-[10.5px] font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Flow öffnen →
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Expandable Dual-Mode Archy YAML / Avaya Mapping (flowIR v1.2) Drawer */}
      {showYamlPreview && effectiveScript && (
        <div className="px-3 py-2.5 border-t border-slate-800 bg-slate-950 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-300">
              <FileCode2 className="w-3.5 h-3.5 text-orange-400 shrink-0" />
              <span>
                {previewMode === 'genesys'
                  ? effectiveScript.archyFilename
                  : previewMode === 'inqueue'
                  ? effectiveScript.inQueueArchyFilename || `${effectiveScript.cleanName}_InQueue.yaml`
                  : `${effectiveScript.cleanName}.flowIR.yaml`}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300">
                {previewMode === 'inqueue'
                  ? GENESYS_FLOW_TYPE_LABELS.inqueueCall
                  : GENESYS_FLOW_TYPE_LABELS[effectiveScript.targetFlowType || 'inboundCall']}
                {previewMode === 'genesys' && effectiveScript.flowTypeOverridden ? ' (Override)' : ''}
              </span>
              {previewMode === 'genesys' && onChangeProjectOverrides && (
                <select
                  aria-label="Manueller Flow-Typ-Override"
                  value={
                    effectiveProjectOverrides.flowTypeOverridesByScriptKey[
                      effectiveScript.scriptKey
                    ] || 'auto'
                  }
                  onChange={(e) =>
                    handleSetFlowTypeOverride(
                      effectiveScript.scriptKey,
                      e.target.value as 'auto' | GenesysTargetFlowType
                    )
                  }
                  title="Manuellen Genesys Ziel-Flow-Typ für dieses Skript im Projekt-Override-Store setzen"
                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10.5px] font-sans text-slate-200 focus:border-amber-400 focus:outline-none cursor-pointer"
                >
                  <option value="auto">
                    Auto (
                    {
                      GENESYS_FLOW_TYPE_LABELS[
                        effectiveScript.autoDetectedTargetFlowType ||
                          effectiveScript.targetFlowType ||
                          'inboundCall'
                      ]
                    }
                    )
                  </option>
                  <option value="inboundCall">Override: Inbound Call Flow</option>
                  <option value="commonModule">Override: Common Module Flow</option>
                  <option value="inqueueCall">Override: In-Queue Call Flow</option>
                </select>
              )}
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">
                Quelle: {effectiveScript.fileName} ({effectiveScript.metrics.actionCount} Actions)
              </span>
              {/* Mode Toggle: Archy YAML vs Optional In-Queue Flow vs Avaya Mapping */}
              <div className="inline-flex rounded border border-slate-700 bg-slate-900 p-0.5 font-sans">
                <button
                  type="button"
                  onClick={() => setPreviewMode('genesys')}
                  className={`px-2 py-0.5 rounded text-[10.5px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    previewMode === 'genesys'
                      ? 'bg-orange-600/35 text-orange-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Genesys (Archy YAML)
                </button>
                {effectiveScript.inQueueArchyYaml && (
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewMode('inqueue');
                      setIsEditingYaml(false);
                    }}
                    className={`px-2 py-0.5 rounded text-[10.5px] font-semibold cursor-pointer transition-colors whitespace-nowrap inline-flex items-center gap-1 ${
                      previewMode === 'inqueue'
                        ? 'bg-cyan-600/35 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>In-Queue Begleit-Flow</span>
                    {effectiveScript.inQueueYamlValidation && (
                      <span
                        className={`px-1 py-0 rounded text-[9.5px] font-mono ${
                          effectiveScript.inQueueYamlValidation.isValid
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/25 text-rose-200'
                        }`}
                      >
                        {effectiveScript.inQueueYamlValidation.isValid
                          ? 'OK'
                          : `${effectiveScript.inQueueYamlValidation.errors.length} Fehler`}
                      </span>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMode('avaya');
                    setIsEditingYaml(false);
                  }}
                  className={`px-2 py-0.5 rounded text-[10.5px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    previewMode === 'avaya'
                      ? 'bg-cyan-600/35 text-cyan-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Avaya Mapping (flowIR v1.2)
                </button>
              </div>
              {previewMode === 'genesys' && isActiveScriptManuallyEdited && (
                <span
                  title="Manuell bearbeitetes Archy YAML aus dem zentralen Projekt-Override-Store (enthalten in Einzel-Download, ZIP und Callflow.html)."
                  className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/45 text-amber-200 text-[10px] font-sans font-semibold"
                >
                  Manuell bearbeitet
                </span>
              )}
              {isEditingYaml && previewMode === 'genesys' && (
                <span
                  title={
                    onChangeProjectOverrides
                      ? 'Bearbeitungen im Live-Editor werden im zentralen Projekt-Override-Store gespeichert und in ZIP sowie Callflow.html übernommen.'
                      : 'Bearbeitungen im Live-Editor wirken nur lokal auf Live-Validierung, Zwischenablage und Einzel-YAML-Download.'
                  }
                  className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 text-[10px] font-sans font-semibold"
                >
                  {onChangeProjectOverrides
                    ? 'Live-Editor (Projekt-Override)'
                    : 'Live-Prüfmodus aktiv (lokal)'}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {previewMode === 'inqueue' && effectiveScript.inQueueArchyFilename && (
                <button
                  type="button"
                  onClick={handleDownloadInQueueYaml}
                  title={
                    !effectiveScript.inQueueYamlValidation ||
                    effectiveScript.inQueueYamlValidation.isValid
                      ? `In-Queue Archy YAML (${effectiveScript.inQueueArchyFilename}) herunterladen`
                      : `Hinweis: In-Queue YAML enthält ${effectiveScript.inQueueYamlValidation.errors.length} Schema-Fehler — Export bleibt trotzdem möglich`
                  }
                  className="px-2 py-1 rounded bg-cyan-700 hover:bg-cyan-600 text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3 h-3" />
                  <span>{effectiveScript.inQueueArchyFilename}</span>
                  {effectiveScript.inQueueYamlValidation &&
                    !effectiveScript.inQueueYamlValidation.isValid && (
                      <AlertTriangle className="w-3 h-3 text-amber-200 shrink-0" />
                    )}
                </button>
              )}
              {previewMode === 'genesys' && (
                <button
                  type="button"
                  onClick={() => setIsEditingYaml((v) => !v)}
                  className={`px-2 py-1 rounded border text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                    isEditingYaml
                      ? 'bg-cyan-600/25 border-cyan-400/60 text-cyan-100'
                      : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                  }`}
                >
                  <Pencil className="w-3 h-3" />
                  <span>{isEditingYaml ? 'Vorschau-Modus' : 'Live-Prüfen / Bearbeiten'}</span>
                </button>
              )}
              {previewMode === 'genesys' && isActiveScriptManuallyEdited && (
                <button
                  type="button"
                  onClick={handleResetCustomYaml}
                  title="Manuelles YAML-Override entfernen und generierte Basis wiederherstellen"
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Zurücksetzen</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleCopyYaml}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              >
                {copiedYaml ? (
                  <Check className="w-3 h-3 text-emerald-400" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>
                  {copiedYaml
                    ? 'Kopiert!'
                    : previewMode === 'avaya'
                    ? 'flowIR kopieren'
                    : 'YAML kopieren'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setShowYamlPreview(false)}
                className="p-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                aria-label="YAML Vorschau schließen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Mode Caution Banner: Holiday DB: Guarded Standard vs. Strict Holiday Review vs. Opt-In Compatibility Stub Mode */}
          <div
            className={`rounded border px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2 ${
              compatibilityStubMode
                ? 'border-amber-500/45 bg-amber-950/35 text-amber-100'
                : translation.resolvedTargetMode
                ? 'border-cyan-500/45 bg-cyan-950/30 text-cyan-100'
                : 'border-emerald-500/35 bg-emerald-950/25 text-emerald-100'
            }`}
          >
            <span>
              {compatibilityStubMode
                ? 'Platzhalter-Modus (Opt-In) aktiv — synthetische getParticipantData-/Lookup-Platzhalter sind im YAML mit # KOMPATIBILITAETS-STUB (OPT-IN) markiert und dienen nur als optionale Review-Hilfe.'
                : translation.resolvedTargetMode
                ? `Quelltreu (Strikt) · Holiday DB: Guarded Standard (${
                    effectiveResolvedConfig.holidayLookupTarget === 'dataTable'
                      ? 'Data Table'
                      : 'Data Action'
                  }) — erkannte externe Feiertags-DB-Quellen mit zeitbezogener Prüfung werden als Lookup (Holiday_Service / CheckHolidayByDate) + kanonisches Boolean (Flow.IsExternalHolidayToday, Fail-Open false bei failure/timeout) mit terminalem Feiertagszweig gerendert; alle nicht-holiday Variablen bleiben im Review-Modus.`
                : 'Quelltreu (Strikt) · Strict Holiday Review — keine erfundenen Datenquellen, Lookups oder Disconnects; offene Punkte sind mit # OFFENE MIGRATIONSFRAGE markiert.'}
            </span>
          </div>

          {/* Structured 4-Part Migration Summary Strip (Kurzfazit, Offene Punkte, Migrationshinweise) */}
          {activeModeReport && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-2 text-[11px]">
              <div className="rounded border border-slate-800 bg-slate-900/75 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-0.5">
                  1. Kurzfazit ({previewMode === 'genesys' ? 'modus=genesys' : 'modus=avaya'})
                </div>
                <p className="text-slate-200 leading-snug">{activeModeReport.kurzfazit}</p>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/75 px-2.5 py-1.5 max-h-24 overflow-y-auto">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-300/90 mb-0.5">
                  2. Annahmen / offene Punkte ({activeModeReport.annahmenUndOffenePunkte.length})
                </div>
                <ul className="space-y-0.5 text-slate-300 leading-snug">
                  {activeModeReport.annahmenUndOffenePunkte.slice(0, 4).map((q, idx) => (
                    <li key={`oq-${idx}`}>• {q}</li>
                  ))}
                  {activeModeReport.annahmenUndOffenePunkte.length > 4 && (
                    <li className="text-slate-400">
                      + {activeModeReport.annahmenUndOffenePunkte.length - 4} weitere (siehe Prüfpanel)
                    </li>
                  )}
                </ul>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/75 px-2.5 py-1.5 max-h-24 overflow-y-auto">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-cyan-300/90 mb-0.5">
                  4. Wichtigste Migrationshinweise
                </div>
                <ul className="space-y-0.5 text-slate-300 leading-snug">
                  {activeModeReport.migrationshinweise.slice(0, 4).map((note, idx) => (
                    <li key={`mn-${idx}`}>• {note}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {previewMode === 'genesys' && isEditingYaml ? (
            <div className="space-y-2">
              <div className="rounded border border-cyan-500/35 bg-cyan-950/25 px-2.5 py-1.5 text-[11px] text-cyan-100">
                {onChangeProjectOverrides ? (
                  <>
                    <strong className="font-semibold">Projekt-Override-Store (Live-Editor):</strong>{' '}
                    Änderungen werden persistent im lokalen Projekt-Override-Store gespeichert, als
                    „Manuell bearbeitet“ markiert und konsistent in Einzel-Download (
                    <span className="font-mono">{effectiveScript.archyFilename}</span>), Workspace-ZIP
                    und <span className="font-mono">Callflow.html</span> übernommen —{' '}
                    <span className="font-mono">flowIR</span>, Diagramm und In-Queue-YAML bleiben
                    auf dem generierten Stand.
                  </>
                ) : (
                  <>
                    <strong className="font-semibold">Lokaler Live-Editor:</strong> Änderungen
                    wirken nur auf die Live-Validierung, „YAML kopieren“ und den Einzel-Download (
                    <span className="font-mono">{effectiveScript.archyFilename}</span>) —{' '}
                    <span className="font-mono">flowIR</span>, Diagramm, In-Queue-YAML und das
                    Workspace-ZIP bleiben unverändert auf dem generierten Stand.
                  </>
                )}
              </div>
              <textarea
                value={customYamlText}
                onChange={(e) => handleChangeCustomYaml(e.target.value)}
                spellCheck={false}
                aria-label="Archy YAML Live-Editor"
                className="w-full h-56 text-[11px] font-mono text-slate-100 bg-slate-900 border border-cyan-500/40 focus:border-cyan-400 focus:outline-none rounded-lg p-3 leading-relaxed resize-y"
              />
              {liveEditorValidation && (
                <div
                  className={`rounded-lg border p-2.5 text-[11px] space-y-1.5 ${
                    liveEditorValidation.isValid
                      ? 'bg-emerald-950/30 border-emerald-500/35 text-emerald-200'
                      : 'bg-rose-950/35 border-rose-500/40 text-rose-100'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                    <span className="flex items-center gap-1.5">
                      {liveEditorValidation.isValid ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      )}
                      <span>
                        {liveEditorValidation.isValid
                          ? `Live-Validierung bestanden (${liveEditorValidation.stats.taskCount} Tasks · ${liveEditorValidation.stats.actionCount} Actions · ${liveEditorValidation.stats.variableCount} Variablen)`
                          : `${liveEditorValidation.errors.length} Schema-Fehler erkannt (Export bleibt möglich)`}
                      </span>
                    </span>
                    {liveEditorValidation.warnings.length > 0 && (
                      <span className="text-amber-300 font-mono text-[10.5px]">
                        {liveEditorValidation.warnings.length}{' '}
                        {liveEditorValidation.warnings.length === 1 ? 'Hinweis' : 'Hinweise'}
                      </span>
                    )}
                  </div>
                  {liveEditorValidation.errors.length > 0 && (
                    <div className="space-y-1 max-h-32 overflow-y-auto pt-1">
                      {liveEditorValidation.errors.map((err, idx) => (
                        <div
                          key={`live-err-${err.code}-${err.lineNumber}-${idx}`}
                          className="bg-slate-950/60 border border-rose-500/25 rounded px-2 py-1"
                        >
                          <span className="font-mono text-rose-300 font-semibold mr-1.5">
                            Zeile {err.lineNumber} [{err.code}]:
                          </span>
                          <span className="text-slate-100">{err.message}</span>
                          {err.suggestion && (
                            <span className="block text-[10.5px] text-rose-200/80 mt-0.5">
                              Empfehlung: {err.suggestion}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {liveEditorValidation.warnings.length > 0 && (
                    <div className="space-y-1 max-h-24 overflow-y-auto pt-0.5">
                      {liveEditorValidation.warnings.map((warn, idx) => (
                        <div
                          key={`live-warn-${warn.code}-${warn.lineNumber}-${idx}`}
                          className="bg-slate-950/60 border border-amber-500/25 rounded px-2 py-1 text-amber-100"
                        >
                          <span className="font-mono text-amber-300 font-semibold mr-1.5">
                            Zeile {warn.lineNumber} [{warn.code}]:
                          </span>
                          <span>{warn.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <pre className="text-[11px] font-mono text-slate-200 bg-slate-900/90 border border-slate-800 rounded-lg p-3 max-h-60 overflow-auto whitespace-pre leading-relaxed select-text">
              {activePreviewCode}
            </pre>
          )}
        </div>
      )}

      <GenesysFeasibilityModal
        isOpen={showFeasibilityModal}
        onClose={() => setShowFeasibilityModal(false)}
        report={feasibilityReport}
        scopeTitle={
          isMasterView
            ? 'Gesamt-Workspace (Master)'
            : effectiveScript?.cleanName || 'Genesys Flow'
        }
        onJumpToScript={onSelectDetailScript}
      />
    </div>
  );
};
