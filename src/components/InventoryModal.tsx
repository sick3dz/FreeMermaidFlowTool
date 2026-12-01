import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  FileSpreadsheet,
  FolderTree,
  Layers,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { ScriptWorkspace } from '../types/mermaidStudio';
import {
  CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP,
  FolderAutoResolveSummary,
  formatConnectedImportNotLoadedSummary,
  formatFolderAmbiguityDetail,
  formatFolderImportModeLabel,
  formatFolderReferenceKindLabel,
} from '../utils/callflowFileImporter';
import {
  GenesysProjectOverrides,
  GenesysTranslateUiSettings,
  GenesysWorkspaceTranslation,
  ResolvedTargetConfig,
  formatGenesysEffortLevel,
} from '../utils/genesysMigrationAnalyzer';
import {
  INVENTORY_CATEGORY_LABELS,
  INVENTORY_CATEGORY_ORDER,
  InventoryCategory,
  InventoryCsvExportMode,
  InventoryItem,
  InventoryOccurrence,
  InventoryStatus,
  buildWorkspaceInventory,
  exportInventoryCsv,
  exportInventoryJson,
  exportInventoryXlsxBlob,
  filterWorkspaceInventoryBundle,
} from '../utils/inventoryExporter';
import { triggerLocalDownload } from '../utils/mermaidEngine';

export interface InventoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  workspace: ScriptWorkspace;
  diagramTitle?: string;
  folderSummary?: FolderAutoResolveSummary | null;
  genesysTranslation?: GenesysWorkspaceTranslation | null;
  genesysCompatibilityStubMode?: boolean;
  genesysResolvedTargetConfig?: ResolvedTargetConfig;
  genesysProjectOverrides?: GenesysProjectOverrides;
  genesysTranslateSettings?: GenesysTranslateUiSettings;
  onJumpToScript?: (scriptNumber: string) => void;
}

type InventoryModalView = 'summary' | 'occurrences' | 'scripts' | 'genesys' | 'issues';

const CSV_MODE_LABELS: Record<InventoryCsvExportMode, string> = {
  summary: 'Assets (Übersicht)',
  occurrences: 'Fundstellen (Details)',
  scripts: 'Skript-Katalog',
  folder: 'Ordner-Klassifikation',
  genesys: 'Genesys & Holiday-DB',
  findings: 'Befunde & Auffälligkeiten',
};

const CSV_MODE_FILENAMES: Record<InventoryCsvExportMode, string> = {
  summary: 'Callflow-Inventar-Assets',
  occurrences: 'Callflow-Inventar-Fundstellen',
  scripts: 'Callflow-Inventar-Skripte',
  folder: 'Callflow-Inventar-Ordner',
  genesys: 'Callflow-Inventar-Genesys',
  findings: 'Callflow-Inventar-Befunde',
};

function statusTextColor(status: InventoryStatus): string {
  switch (status) {
    case 'missing':
      return 'text-rose-400';
    case 'deprecated':
    case 'unused':
      return 'text-amber-400';
    case 'deactivated':
      return 'text-slate-400';
    default:
      return 'text-emerald-400';
  }
}

function readinessTextColor(readiness?: string): string {
  if (readiness === 'HIGH') return 'text-rose-400';
  if (readiness === 'MEDIUM') return 'text-amber-300';
  if (readiness === 'LOW') return 'text-emerald-400';
  return 'text-slate-400';
}

function severityTextColor(severity: string): string {
  if (severity === 'blocker' || severity === 'error') return 'text-rose-400';
  if (severity === 'warning') return 'text-amber-300';
  return 'text-sky-300';
}

function folderStatusTextColor(status: string): string {
  switch (status) {
    case 'loaded_from_active_root_set':
      return 'text-emerald-400';
    case 'referenced_but_not_reachable_from_active_root_set':
    case 'likely_external_entry':
      return 'text-sky-300';
    case 'dynamically_or_indirectly_referenced':
    case 'ambiguous_reference_candidate':
      return 'text-amber-300';
    default:
      return 'text-slate-400';
  }
}

export const InventoryModal: React.FC<InventoryModalProps> = ({
  isOpen,
  onClose,
  workspace,
  diagramTitle,
  folderSummary,
  genesysTranslation,
  genesysCompatibilityStubMode,
  genesysResolvedTargetConfig,
  genesysProjectOverrides,
  genesysTranslateSettings,
  onJumpToScript,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'all' | InventoryCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'issues'>('all');
  const [viewMode, setViewMode] = useState<InventoryModalView>('summary');
  const [csvMode, setCsvMode] = useState<InventoryCsvExportMode>('summary');
  const [exportFilteredOnly, setExportFilteredOnly] = useState(false);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [showAllOccsItemId, setShowAllOccsItemId] = useState<string | null>(null);
  const [showAllOccurrencesTable, setShowAllOccurrencesTable] = useState(false);
  const [isExportingXlsx, setIsExportingXlsx] = useState(false);
  const [copiedCsv, setCopiedCsv] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
    setSelectedCategory('all');
    setStatusFilter('all');
    setViewMode('summary');
    setCsvMode('summary');
    setExportFilteredOnly(false);
    setExpandedItemId(null);
    setShowAllOccsItemId(null);
    setShowAllOccurrencesTable(false);
    setExportNotice(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 60);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.clearTimeout(timer);
    };
  }, [isOpen, onClose]);

  const handleSelectView = useCallback((nextView: InventoryModalView) => {
    setViewMode(nextView);
    if (nextView === 'summary') setCsvMode('summary');
    else if (nextView === 'occurrences') setCsvMode('occurrences');
    else if (nextView === 'scripts') setCsvMode('scripts');
    else if (nextView === 'genesys') setCsvMode('genesys');
    else if (nextView === 'issues') setCsvMode('findings');
  }, []);

  const fullBundle = useMemo(() => {
    if (!isOpen) return null;
    return buildWorkspaceInventory(workspace, {
      diagramTitle: diagramTitle || undefined,
      folderSummary: folderSummary || undefined,
      genesysTranslation: genesysTranslation || undefined,
      genesysCompatibilityStubMode,
      genesysResolvedTargetConfig,
      genesysProjectOverrides,
      genesysPriorityMappingPolicy: genesysTranslateSettings?.priorityMappingPolicy,
      genesysDefaultLanguage: genesysTranslateSettings?.defaultLanguage,
      genesysDefaultCountryCallingCode: genesysTranslateSettings?.defaultCountryCallingCode,
      genesysTargetDivision: genesysTranslateSettings?.targetDivision || undefined,
      genesysAudioBindingMode: genesysTranslateSettings?.audioBindingMode,
    });
  }, [
    isOpen,
    workspace,
    diagramTitle,
    folderSummary,
    genesysTranslation,
    genesysCompatibilityStubMode,
    genesysResolvedTargetConfig,
    genesysProjectOverrides,
    genesysTranslateSettings,
  ]);

  const matchesSearch = useCallback((item: InventoryItem, q: string): boolean => {
    if (!q) return true;
    if (
      item.name.toLowerCase().includes(q) ||
      item.categoryLabel.toLowerCase().includes(q) ||
      item.subTypeLabel.toLowerCase().includes(q) ||
      item.statusLabel.toLowerCase().includes(q) ||
      item.details.toLowerCase().includes(q) ||
      item.scriptsSummary.toLowerCase().includes(q) ||
      (item.genesysTargetHint || '').toLowerCase().includes(q) ||
      (item.sourceFiles || []).some((f) => f.toLowerCase().includes(q)) ||
      (item.assignedValues || []).some((v) => v.toLowerCase().includes(q)) ||
      (item.conditions || []).some((c) => c.toLowerCase().includes(q)) ||
      (item.dtmfOptions || []).some((d) => d.toLowerCase().includes(q))
    ) {
      return true;
    }
    return item.occurrences.some(
      (o) =>
        o.scriptNumber.toLowerCase().includes(q) ||
        o.scriptName.toLowerCase().includes(q) ||
        o.fileName.toLowerCase().includes(q) ||
        o.sectionName.toLowerCase().includes(q) ||
        o.command.toLowerCase().includes(q) ||
        o.contextSnippet.toLowerCase().includes(q) ||
        (o.conditionContext || '').toLowerCase().includes(q) ||
        (o.extractedValue || '').toLowerCase().includes(q) ||
        String(o.lineNumber) === q
    );
  }, []);

  const qLower = searchQuery.trim().toLowerCase();

  const filteredItems = useMemo(() => {
    if (!fullBundle) return [];
    return fullBundle.items.filter((item) => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) return false;
      if (statusFilter === 'issues' && item.status === 'active') return false;
      return matchesSearch(item, qLower);
    });
  }, [fullBundle, selectedCategory, statusFilter, qLower, matchesSearch]);

  const filteredOccurrences = useMemo<InventoryOccurrence[]>(() => {
    const out: InventoryOccurrence[] = [];
    for (const item of filteredItems) {
      for (const occ of item.occurrences) {
        if (!qLower) {
          out.push(occ);
          continue;
        }
        const itemMatchedDirectly =
          item.name.toLowerCase().includes(qLower) ||
          item.subTypeLabel.toLowerCase().includes(qLower) ||
          item.details.toLowerCase().includes(qLower);
        const occMatches =
          occ.scriptNumber.toLowerCase().includes(qLower) ||
          occ.scriptName.toLowerCase().includes(qLower) ||
          occ.fileName.toLowerCase().includes(qLower) ||
          occ.sectionName.toLowerCase().includes(qLower) ||
          occ.command.toLowerCase().includes(qLower) ||
          occ.contextSnippet.toLowerCase().includes(qLower) ||
          (occ.conditionContext || '').toLowerCase().includes(qLower) ||
          (occ.extractedValue || '').toLowerCase().includes(qLower) ||
          String(occ.lineNumber) === qLower;
        if (itemMatchedDirectly || occMatches) {
          out.push(occ);
        }
      }
    }
    return out;
  }, [filteredItems, qLower]);

  const filteredScriptCatalog = useMemo(() => {
    if (!fullBundle) return [];
    return fullBundle.scriptCatalog.filter((s) => {
      if (!qLower) return true;
      return [
        s.scriptNumber,
        s.scriptName,
        s.fileName,
        s.cdnAlias || '',
        s.entryOrganizationName || '',
        (s.entryDnisNumbers || []).join(' '),
        (s.sections || []).join(' '),
        (s.incomingCallers || []).join(' '),
        (s.outgoingTargets || []).join(' '),
        (s.missingTargets || []).join(' '),
        s.scheduleSummary,
        s.genesysReadiness || '',
        formatGenesysEffortLevel(s.genesysReadiness),
        s.genesysArchyFilename || '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(qLower);
    });
  }, [fullBundle, qLower]);

  const filteredFolderEntries = useMemo(() => {
    if (!fullBundle?.folderClassification) return [];
    return fullBundle.folderClassification.entries.filter((e) => {
      if (!qLower) return true;
      return [
        e.filename,
        e.baseName,
        e.relativePath,
        e.statusLabel,
        e.status,
        e.confidenceLabel,
        (e.aliases || []).join(' '),
        (e.cdnAliases || []).join(' '),
        (e.entryPointHints || []).join(' '),
        (e.referencedBy || []).join(' '),
        e.notLoadedReason || '',
        e.classificationSource || '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(qLower);
    });
  }, [fullBundle, qLower]);

  const filteredGenesysScripts = useMemo(() => {
    if (!fullBundle?.genesysMigration) return [];
    return fullBundle.genesysMigration.scripts.filter((gs) => {
      if (!qLower) return true;
      return [
        gs.scriptNumber,
        gs.scriptName,
        gs.fileName,
        gs.archyFilename,
        gs.readiness,
        formatGenesysEffortLevel(gs.readiness),
        (gs.readinessReasons || []).join(' '),
      ]
        .join(' ')
        .toLowerCase()
        .includes(qLower);
    });
  }, [fullBundle, qLower]);

  const filteredHolidayRecords = useMemo(() => {
    if (!fullBundle) return [];
    return fullBundle.holidayDbRecords.filter((hl) => {
      if (statusFilter === 'issues' && hl.status === 'resolved') return false;
      if (!qLower) return true;
      return [
        hl.scriptNumber,
        hl.scriptName,
        hl.fileName,
        hl.variableName,
        hl.booleanVarName,
        hl.lookupTargetLabel,
        hl.targetName,
        hl.statusLabel,
        hl.section,
        hl.originalExpression,
        hl.replacedSubflow || '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(qLower);
    });
  }, [fullBundle, qLower, statusFilter]);

  const filteredMigrationFindings = useMemo(() => {
    if (!fullBundle?.genesysMigration) return [];
    return fullBundle.genesysMigration.findings.filter((f) => {
      if (statusFilter === 'issues' && f.severity === 'info') return false;
      if (!qLower) return true;
      return [
        f.sourceLabel,
        f.severityLabel,
        f.code,
        f.category,
        f.scriptNumber,
        f.scriptName,
        f.fileName,
        f.message,
        f.suggestion || '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(qLower);
    });
  }, [fullBundle, qLower, statusFilter]);

  const filteredAvayaIssueItems = useMemo(() => {
    if (!fullBundle) return [];
    return fullBundle.items.filter(
      (item) => item.status !== 'active' && matchesSearch(item, qLower)
    );
  }, [fullBundle, qLower, matchesSearch]);

  const totalCombinedIssuesCount = useMemo(() => {
    if (!fullBundle) return 0;
    return (
      fullBundle.stats.issuesCount +
      fullBundle.stats.migrationFindingsCount +
      fullBundle.holidayDbRecords.filter((h) => h.status === 'review').length
    );
  }, [fullBundle]);

  const isFilterActive =
    qLower.length > 0 || selectedCategory !== 'all' || statusFilter !== 'all';

  const activeExportBundle = useMemo(() => {
    if (!fullBundle) return null;
    if (!exportFilteredOnly || !isFilterActive) return fullBundle;
    return filterWorkspaceInventoryBundle(fullBundle, filteredItems, {
      scriptCatalog: filteredScriptCatalog,
      folderClassification: fullBundle.folderClassification
        ? {
            ...fullBundle.folderClassification,
            entries: filteredFolderEntries,
          }
        : null,
      genesysMigration: fullBundle.genesysMigration
        ? {
            ...fullBundle.genesysMigration,
            scripts: filteredGenesysScripts,
            findings: filteredMigrationFindings,
          }
        : null,
      holidayDbRecords: filteredHolidayRecords,
    });
  }, [
    exportFilteredOnly,
    isFilterActive,
    fullBundle,
    filteredItems,
    filteredScriptCatalog,
    filteredFolderEntries,
    filteredGenesysScripts,
    filteredMigrationFindings,
    filteredHolidayRecords,
  ]);

  const showNotice = (msg: string) => {
    setExportNotice(msg);
    window.setTimeout(() => {
      setExportNotice((prev) => (prev === msg ? null : prev));
    }, 3600);
  };

  const handleExportXlsx = async () => {
    if (!activeExportBundle) return;
    if (activeExportBundle.scriptCount === 0 && activeExportBundle.items.length === 0) return;
    setIsExportingXlsx(true);
    try {
      const blob = await exportInventoryXlsxBlob(activeExportBundle);
      triggerLocalDownload(
        blob,
        exportFilteredOnly && isFilterActive ? 'Callflow-Inventar-Filter.xlsx' : 'Callflow-Inventar.xlsx'
      );
      showNotice('Excel-Inventar (.xlsx · 14 Blätter, ungekürzt) lokal erstellt und heruntergeladen.');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Fehler beim Excel-Export.');
    } finally {
      setIsExportingXlsx(false);
    }
  };

  const handleExportCsv = () => {
    if (!activeExportBundle) return;
    const csv = exportInventoryCsv(activeExportBundle, { mode: csvMode });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const baseName = CSV_MODE_FILENAMES[csvMode] || 'Callflow-Inventar';
    triggerLocalDownload(
      blob,
      `${baseName}${exportFilteredOnly && isFilterActive ? '-Filter' : ''}.csv`
    );
    showNotice(`CSV-Export (${CSV_MODE_LABELS[csvMode]}) ungekürzt heruntergeladen.`);
  };

  const handleExportJson = () => {
    if (!activeExportBundle) return;
    const json = exportInventoryJson(activeExportBundle);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    triggerLocalDownload(
      blob,
      exportFilteredOnly && isFilterActive ? 'Callflow-Inventar-Filter.json' : 'Callflow-Inventar.json'
    );
    showNotice('Vollständiges JSON-Inventar (Schema v1.8.0) heruntergeladen.');
  };

  const handleCopyCsv = async () => {
    if (!activeExportBundle) return;
    try {
      const csv = exportInventoryCsv(activeExportBundle, { mode: csvMode });
      await navigator.clipboard.writeText(csv);
      setCopiedCsv(true);
      window.setTimeout(() => setCopiedCsv(false), 2200);
      showNotice(`CSV (${CSV_MODE_LABELS[csvMode]}) in die Zwischenablage kopiert.`);
    } catch {
      showNotice('Kopieren nicht möglich — bitte direkt herunterladen.');
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setSelectedCategory('all');
    setStatusFilter('all');
    setExportFilteredOnly(false);
  };

  if (!isOpen || !fullBundle) return null;

  const hasModules = (workspace?.modules?.length || 0) > 0;
  const occTableLimit = showAllOccurrencesTable ? filteredOccurrences.length : 300;
  const shownOccurrences = filteredOccurrences.slice(0, occTableLimit);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="inventory-modal-title"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-7xl h-[90vh] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 bg-slate-950 flex flex-wrap items-center justify-between gap-4 shrink-0">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2.5">
              <Layers className="w-4 h-4 text-indigo-400 shrink-0" />
              <h2
                id="inventory-modal-title"
                className="text-base font-semibold text-slate-100 truncate"
              >
                Callflow Asset-Inventar &amp; Migrations-Katalog
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 tabular-nums">
              <span>{fullBundle.scriptCount} Skripte</span>
              {fullBundle.stats.folderTotalFiles > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    title={
                      fullBundle.stats.folderIndexedOnlyCount > 0
                        ? CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP
                        : undefined
                    }
                  >
                    {fullBundle.stats.folderTotalFiles} Ordnerdateien ({fullBundle.stats.folderLoadedCount} geladen
                    {fullBundle.stats.folderIndexedOnlyCount > 0
                      ? ` / ${fullBundle.stats.folderIndexedOnlyCount} nicht geladen, aber klassifiziert`
                      : ''}
                    )
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{fullBundle.stats.totalItems} Elemente</span>
              <span aria-hidden="true">·</span>
              <span>{fullBundle.stats.totalOccurrences} Fundstellen</span>
              <span aria-hidden="true">·</span>
              <span className={totalCombinedIssuesCount > 0 ? 'text-amber-300' : 'text-emerald-400'}>
                {totalCombinedIssuesCount} Befunde &amp; Auffälligkeiten
              </span>
              {fullBundle.genesysMigration && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className={readinessTextColor(fullBundle.genesysMigration.overallReadiness)}>
                    Migrationsaufwand: {formatGenesysEffortLevel(fullBundle.genesysMigration.overallReadiness)}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>Schema v{fullBundle.schemaVersion}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportXlsx}
              disabled={!hasModules || isExportingXlsx}
              title="Vollständiges 14-Blatt Excel-Workbook (.xlsx) ohne Abschneiden erstellen"
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:pointer-events-none text-white text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              <span>{isExportingXlsx ? 'Erstelle .xlsx...' : 'Excel (.xlsx · 14 Blätter)'}</span>
            </button>

            <div className="flex items-center rounded-lg border border-slate-700 bg-slate-800 overflow-hidden shrink-0">
              <select
                aria-label="CSV Export-Bereich wählen"
                value={csvMode}
                onChange={(e) => setCsvMode(e.target.value as InventoryCsvExportMode)}
                disabled={!hasModules}
                className="bg-slate-900 text-slate-200 text-xs px-2 py-2 border-r border-slate-700 focus:outline-none cursor-pointer"
              >
                {(Object.keys(CSV_MODE_LABELS) as InventoryCsvExportMode[]).map((m) => (
                  <option key={m} value={m}>
                    {CSV_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!hasModules}
                className="px-2.5 py-2 hover:bg-slate-700 disabled:opacity-45 disabled:pointer-events-none text-slate-100 text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>CSV</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportJson}
              disabled={!hasModules}
              title="Vollständiges JSON-Inventar inkl. Skript-Katalog, Ordner-Klassifikation, Genesys & Holiday-DB"
              className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-45 disabled:pointer-events-none border border-slate-700 text-slate-100 text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileCode className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>JSON</span>
            </button>

            <button
              type="button"
              onClick={handleCopyCsv}
              disabled={!hasModules}
              title="Gewählten CSV-Bereich in Zwischenablage kopieren"
              className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-45 disabled:pointer-events-none border border-slate-700 text-slate-300 text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedCsv ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{copiedCsv ? 'Kopiert' : 'CSV kopieren'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Inventar schließen"
              className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation, Search & Filter Bar */}
        {hasModules && (
          <div className="px-5 py-3 border-b border-slate-800 bg-slate-900 space-y-3 shrink-0">
            <div className="flex flex-col xl:flex-row xl:items-center gap-3">
              {/* 5 Primary View Tabs */}
              <div className="flex items-center p-0.5 bg-slate-950 border border-slate-800 rounded-lg overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => handleSelectView('summary')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                    viewMode === 'summary'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Assets ({filteredItems.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('occurrences')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                    viewMode === 'occurrences'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Fundstellen ({filteredOccurrences.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('scripts')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                    viewMode === 'scripts'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Skripte &amp; Ordner ({filteredScriptCatalog.length}
                  {fullBundle.folderClassification ? ` / ${filteredFolderEntries.length}` : ''})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('genesys')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                    viewMode === 'genesys'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Genesys &amp; Holiday-DB ({filteredGenesysScripts.length}
                  {filteredHolidayRecords.length > 0 ? ` · ${filteredHolidayRecords.length} Feiertag` : ''})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('issues')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                    viewMode === 'issues'
                      ? 'bg-amber-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Auffälligkeiten ({filteredAvayaIssueItems.length + filteredMigrationFindings.length})
                </button>
              </div>

              {/* Live Search */}
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Suche über alle Assets, Bedingungen, Werte, DTMF, Skripte, Ordnerdateien, Genesys & Holiday-DB..."
                  className="w-full pl-9 pr-8 py-2 rounded-lg bg-slate-950 border border-slate-800 focus:border-indigo-500 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Suchfeld leeren"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Status & Export Scope */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {(viewMode === 'summary' || viewMode === 'occurrences' || viewMode === 'genesys') && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter((prev) => (prev === 'all' ? 'issues' : 'all'))}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                      statusFilter === 'issues'
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                        : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Nur Auffälligkeiten</span>
                  </button>
                )}

                {isFilterActive && (
                  <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 cursor-pointer select-none whitespace-nowrap shrink-0">
                    <input
                      type="checkbox"
                      checked={exportFilteredOnly}
                      onChange={(e) => setExportFilteredOnly(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                    />
                    <span>Nur Filter exportieren</span>
                  </label>
                )}
              </div>
            </div>

            {/* Category Filter Tabs (only for Assets & Fundstellen views) */}
            {(viewMode === 'summary' || viewMode === 'occurrences') && (
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('all')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                    selectedCategory === 'all'
                      ? 'bg-slate-800 text-slate-100 border border-slate-700'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  Alle ({fullBundle.stats.totalItems})
                </button>
                {INVENTORY_CATEGORY_ORDER.map((cat) => {
                  const count = fullBundle.stats.byCategory[cat] || 0;
                  const isActive = selectedCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setSelectedCategory(cat)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                        isActive
                          ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {INVENTORY_CATEGORY_LABELS[cat]} ({count})
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Export Notice Banner */}
        {exportNotice && (
          <div className="px-5 py-2 border-b border-emerald-500/30 bg-emerald-950/35 text-xs text-emerald-200 flex items-center justify-between gap-2 shrink-0">
            <span>{exportNotice}</span>
            <button
              type="button"
              onClick={() => setExportNotice(null)}
              className="text-emerald-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Main Content Area */}
        <div className="flex-1 min-h-0 overflow-auto bg-slate-950/50">
          {!hasModules ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
              <Layers className="w-8 h-8 text-slate-600" />
              <div className="space-y-1 max-w-md">
                <h3 className="text-sm font-semibold text-slate-200">
                  Noch kein Callflow-Workspace geladen
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Laden Sie Avaya `.s`-Skripte oder einen Skript-Ordner über den Import, um alle Prompts, Skillsets, Rufnummern, Variablen, DTMF/Timer/Bedingungen, Ordner-Klassifikation, Genesys-Migrationsstatus und Holiday-DB vollständig zu inventarisieren und zu exportieren.
                </p>
              </div>
            </div>
          ) : viewMode === 'summary' ? (
            filteredItems.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
                <Search className="w-7 h-7 text-slate-600" />
                <div className="space-y-1 max-w-md">
                  <h3 className="text-sm font-semibold text-slate-200">
                    Keine passenden Asset-Einträge gefunden
                  </h3>
                  <p className="text-xs text-slate-400">
                    Passen Sie Suchbegriff, Kategorie-Auswahl oder Statusfilter an.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                >
                  Filter zurücksetzen
                </button>
              </div>
            ) : (
              <table className="w-full border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                  <tr>
                    <th className="py-2.5 pl-5 pr-2 w-8" />
                    <th className="py-2.5 px-3">Element / Name</th>
                    <th className="py-2.5 px-3">Kategorie &amp; Typ</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right tabular-nums">Funde</th>
                    <th className="py-2.5 px-3 text-right tabular-nums">Skripte</th>
                    <th className="py-2.5 pl-3 pr-5">Alle Skripte &amp; vollständige Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {filteredItems.map((item) => {
                    const isExpanded = expandedItemId === item.id;
                    const showAllOccs = showAllOccsItemId === item.id;
                    const displayedOccs = showAllOccs ? item.occurrences : item.occurrences.slice(0, 30);
                    return (
                      <React.Fragment key={item.id}>
                        <tr
                          onClick={() =>
                            setExpandedItemId((prev) => (prev === item.id ? null : item.id))
                          }
                          className="hover:bg-slate-900/75 transition-colors cursor-pointer align-top"
                        >
                          <td className="py-2.5 pl-5 pr-2 text-slate-500">
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-medium text-slate-100 max-w-xs break-words">
                            {item.name}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                            <span>{item.categoryLabel}</span>
                            <span className="text-slate-600 mx-1.5">·</span>
                            <span className="text-slate-400">{item.subTypeLabel}</span>
                          </td>
                          <td className={`py-2.5 px-3 font-medium whitespace-nowrap ${statusTextColor(item.status)}`}>
                            {item.statusLabel}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                            {item.occurrenceCount}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                            {item.scriptCount}
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-slate-400 max-w-xl">
                            <div className="text-slate-200 break-words leading-relaxed">
                              {item.scriptsSummary || '—'}
                            </div>
                            <div className="text-[11px] text-slate-400 break-words mt-0.5 leading-relaxed">
                              {item.details}
                              {item.genesysTargetHint && (
                                <>
                                  <span className="text-slate-600 mx-1.5">·</span>
                                  <span className="text-indigo-300">Genesys: {item.genesysTargetHint}</span>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-900/60">
                            <td colSpan={7} className="px-8 py-4 border-t border-slate-800/80 space-y-4">
                              {/* Structured ungekürzte Metadata Grid */}
                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                                <div>
                                  <div className="text-[11px] font-medium text-slate-400 mb-1">
                                    Alle Skripte ({item.scriptNumbers.length})
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {item.scriptNumbers.length > 0 ? (
                                      item.scriptNumbers.map((sn, idx) => (
                                        <button
                                          key={`${sn}-${idx}`}
                                          type="button"
                                          disabled={!onJumpToScript}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (onJumpToScript) {
                                              onJumpToScript(sn);
                                              onClose();
                                            }
                                          }}
                                          className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 hover:border-indigo-500/60 text-indigo-300 font-mono text-[11px] transition-colors cursor-pointer disabled:cursor-default"
                                          title={item.scriptLabelsList?.[idx] || sn}
                                        >
                                          {sn}
                                        </button>
                                      ))
                                    ) : (
                                      <span className="text-slate-500">—</span>
                                    )}
                                  </div>
                                </div>

                                {(item.sourceFiles && item.sourceFiles.length > 0) && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      Quelldateien ({item.sourceFiles.length})
                                    </div>
                                    <div className="font-mono text-[11px] text-slate-300 break-words">
                                      {item.sourceFiles.join(', ')}
                                    </div>
                                  </div>
                                )}

                                {(item.sections && item.sections.length > 0) && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      Sections ({item.sections.length})
                                    </div>
                                    <div className="text-[11px] text-slate-300 break-words">
                                      {item.sections.join(', ')}
                                    </div>
                                  </div>
                                )}

                                {(item.assignedValues && item.assignedValues.length > 0) && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      Alle Werte / Zuweisungen ({item.assignedValues.length})
                                    </div>
                                    <div className="font-mono text-[11px] text-emerald-300 break-words">
                                      {item.assignedValues.join(' | ')}
                                    </div>
                                  </div>
                                )}

                                {(item.conditions && item.conditions.length > 0) && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      Bedingungskontexte ({item.conditions.length})
                                    </div>
                                    <div className="font-mono text-[11px] text-amber-200 break-words">
                                      {item.conditions.join(' | ')}
                                    </div>
                                  </div>
                                )}

                                {(item.dtmfOptions && item.dtmfOptions.length > 0) && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      DTMF-Optionen ({item.dtmfOptions.length})
                                    </div>
                                    <div className="font-mono text-[11px] text-sky-300 break-words">
                                      {item.dtmfOptions.join(' | ')}
                                    </div>
                                  </div>
                                )}

                                {(item.readCount !== undefined ||
                                  item.writeCount !== undefined ||
                                  item.priority !== undefined ||
                                  item.timerSeconds !== undefined ||
                                  item.endpointPath ||
                                  item.apiVersion ||
                                  item.scheduleSummary ||
                                  item.isCommonModuleCandidate) && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      Technische Attribute
                                    </div>
                                    <div className="text-[11px] text-slate-300 space-y-0.5 tabular-nums">
                                      {(item.writeCount !== undefined || item.readCount !== undefined) && (
                                        <div>
                                          Schreiben: {item.writeCount ?? 0} · Lesen: {item.readCount ?? 0}
                                        </div>
                                      )}
                                      {item.priority !== undefined && <div>Priorität: {item.priority}</div>}
                                      {item.timerSeconds !== undefined && (
                                        <div>Wartezeit / Timer: {item.timerSeconds} Sek.</div>
                                      )}
                                      {item.endpointPath && (
                                        <div className="font-mono break-all">Endpunkt: {item.endpointPath}</div>
                                      )}
                                      {item.apiVersion && <div>API-Version: {item.apiVersion}</div>}
                                      {item.scheduleSummary && <div>Zeitplan: {item.scheduleSummary}</div>}
                                      {item.isCommonModuleCandidate && (
                                        <div className="text-indigo-300">
                                          Common Module Kandidat (&gt;= 3 Skripte)
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {item.genesysTargetHint && (
                                  <div>
                                    <div className="text-[11px] font-medium text-slate-400 mb-1">
                                      Genesys Cloud Zielhinweis
                                    </div>
                                    <div className="text-[11px] text-indigo-300">{item.genesysTargetHint}</div>
                                  </div>
                                )}
                              </div>

                              {/* Occurrences List */}
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between gap-2">
                                  <span>
                                    Einzelne Fundstellen für{' '}
                                    <span className="font-mono text-slate-200">{item.name}</span>
                                  </span>
                                  <span className="tabular-nums">
                                    {displayedOccs.length} von {item.occurrences.length} Einträgen
                                  </span>
                                </div>
                                <div className="divide-y divide-slate-800/70 border border-slate-800 rounded-lg bg-slate-950/70 overflow-hidden">
                                  {displayedOccs.map((occ) => (
                                    <div
                                      key={occ.id}
                                      className="px-3 py-2 flex flex-wrap items-start justify-between gap-2 text-xs hover:bg-slate-900/60"
                                    >
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                          <span className="font-mono font-semibold text-indigo-300">
                                            {occ.scriptNumber}
                                          </span>
                                          {occ.fileName && (
                                            <>
                                              <span className="text-slate-600">·</span>
                                              <span className="font-mono text-[11px] text-slate-400">
                                                {occ.fileName}
                                              </span>
                                            </>
                                          )}
                                          <span className="text-slate-600">·</span>
                                          <span className="text-slate-300">{occ.sectionName}</span>
                                          <span className="text-slate-600">·</span>
                                          <span className="font-mono tabular-nums text-slate-400">
                                            Zeile {occ.lineNumber}
                                          </span>
                                          <span className="text-slate-600">·</span>
                                          <span className="text-slate-300">{occ.command}</span>
                                        </div>
                                        {(occ.conditionContext || occ.extractedValue) && (
                                          <div className="text-[11px] text-amber-200/90 font-mono break-words">
                                            {occ.conditionContext && <span>IF {occ.conditionContext}</span>}
                                            {occ.conditionContext && occ.extractedValue && (
                                              <span className="text-slate-600 mx-1.5">·</span>
                                            )}
                                            {occ.extractedValue && (
                                              <span className="text-emerald-300">Wert: {occ.extractedValue}</span>
                                            )}
                                          </div>
                                        )}
                                        {occ.contextSnippet && (
                                          <div className="font-mono text-[11px] text-slate-400 break-all">
                                            {occ.contextSnippet}
                                          </div>
                                        )}
                                      </div>
                                      {onJumpToScript && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onJumpToScript(occ.scriptNumber);
                                            onClose();
                                          }}
                                          className="px-2 py-1 rounded text-[11px] font-medium text-indigo-300 hover:text-indigo-200 hover:bg-indigo-500/15 flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                                        >
                                          <span>Zum Skript</span>
                                          <ExternalLink className="w-3 h-3" />
                                        </button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                                {item.occurrences.length > 30 && !showAllOccs && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setShowAllOccsItemId(item.id);
                                    }}
                                    className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                                  >
                                    Alle {item.occurrences.length} Fundstellen anzeigen
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : viewMode === 'occurrences' ? (
            filteredOccurrences.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
                <Search className="w-7 h-7 text-slate-600" />
                <div className="space-y-1 max-w-md">
                  <h3 className="text-sm font-semibold text-slate-200">
                    Keine passenden Fundstellen gefunden
                  </h3>
                  <p className="text-xs text-slate-400">
                    Passen Sie Suchbegriff, Kategorie-Auswahl oder Statusfilter an.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                >
                  Filter zurücksetzen
                </button>
              </div>
            ) : (
              <div>
                <table className="w-full border-collapse text-left">
                  <thead className="sticky top-0 z-10 bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                    <tr>
                      <th className="py-2.5 pl-5 pr-3">Element / Name</th>
                      <th className="py-2.5 px-3">Typ &amp; Status</th>
                      <th className="py-2.5 px-3">Skript &amp; Datei</th>
                      <th className="py-2.5 px-3">Section / Zeile</th>
                      <th className="py-2.5 px-3">Befehl</th>
                      <th className="py-2.5 px-3">Bedingung &amp; Wert</th>
                      <th className="py-2.5 px-3">Quelltext-Auszug</th>
                      <th className="py-2.5 pl-3 pr-5 text-right" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {shownOccurrences.map((occ) => (
                      <tr key={occ.id} className="hover:bg-slate-900/70 transition-colors align-top">
                        <td className="py-2 pl-5 pr-3 font-mono font-medium text-slate-100 max-w-[210px] break-words">
                          {occ.itemName}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          <span className="text-slate-400">{occ.subTypeLabel}</span>
                          <span className="text-slate-600 mx-1">·</span>
                          <span className={`font-medium ${statusTextColor(occ.status)}`}>
                            {occ.statusLabel}
                          </span>
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          <span className="font-mono text-indigo-300">{occ.scriptNumber}</span>
                          {occ.fileName && (
                            <div className="font-mono text-[10px] text-slate-500">{occ.fileName}</div>
                          )}
                        </td>
                        <td className="py-2 px-3 text-slate-300 whitespace-nowrap tabular-nums">
                          {occ.sectionName}
                          <span className="text-slate-600 mx-1">·</span>
                          <span className="font-mono text-slate-400">Z.{occ.lineNumber}</span>
                        </td>
                        <td className="py-2 px-3 text-slate-300 whitespace-nowrap">{occ.command}</td>
                        <td className="py-2 px-3 font-mono text-[11px] max-w-[260px] break-words">
                          {occ.conditionContext && (
                            <div className="text-amber-200/90">IF {occ.conditionContext}</div>
                          )}
                          {occ.extractedValue && (
                            <div className="text-emerald-300">{occ.extractedValue}</div>
                          )}
                          {!occ.conditionContext && !occ.extractedValue && (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                        <td
                          className="py-2 px-3 font-mono text-[11px] text-slate-400 max-w-sm break-all"
                          title={occ.contextSnippet}
                        >
                          {occ.contextSnippet}
                        </td>
                        <td className="py-2 pl-3 pr-5 text-right">
                          {onJumpToScript && (
                            <button
                              type="button"
                              onClick={() => {
                                onJumpToScript(occ.scriptNumber);
                                onClose();
                              }}
                              className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 whitespace-nowrap inline-flex items-center gap-1 cursor-pointer"
                            >
                              <span>Öffnen</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredOccurrences.length > shownOccurrences.length && (
                  <div className="px-5 py-3 border-t border-slate-800 bg-slate-950 flex items-center justify-between gap-3 text-xs text-slate-400">
                    <span className="tabular-nums">
                      Zeige {shownOccurrences.length} von {filteredOccurrences.length} Fundstellen (Exporte enthalten immer 100 %).
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllOccurrencesTable(true)}
                      className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer whitespace-nowrap"
                    >
                      Alle {filteredOccurrences.length} anzeigen
                    </button>
                  </div>
                )}
              </div>
            )
          ) : viewMode === 'scripts' ? (
            <div className="p-5 space-y-6">
              {/* Section 1: Script Catalog */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 text-indigo-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      Geladener Skript-Katalog ({filteredScriptCatalog.length})
                    </h3>
                  </div>
                  <div className="text-xs text-slate-400 tabular-nums">
                    Root-Set-Einträge:{' '}
                    {filteredScriptCatalog.filter((s) => s.isInActiveRootSet).length} · Mit fehlenden
                    Zielen: {filteredScriptCatalog.filter((s) => s.missingTargets.length > 0).length}
                  </div>
                </div>
                <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950/60">
                  <table className="w-full border-collapse text-left">
                    <thead className="bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                      <tr>
                        <th className="py-2.5 pl-4 pr-3">Skript &amp; Datei</th>
                        <th className="py-2.5 px-3">Root-Set / Einstieg</th>
                        <th className="py-2.5 px-3">CDN &amp; Einstiegs-DNIS</th>
                        <th className="py-2.5 px-3 text-right tabular-nums">Regeln / Zeilen</th>
                        <th className="py-2.5 px-3">Aufrufer &amp; Ziele</th>
                        <th className="py-2.5 px-3">Öffnungszeiten</th>
                        <th className="py-2.5 px-3">Genesys</th>
                        <th className="py-2.5 pl-3 pr-4 text-right" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 text-xs">
                      {filteredScriptCatalog.map((sc) => (
                        <tr key={sc.scriptNumber} className="hover:bg-slate-900/70 align-top">
                          <td className="py-2.5 pl-4 pr-3">
                            <div className="font-mono font-semibold text-slate-100">
                              {sc.scriptNumber}
                              <span className="font-sans font-normal text-slate-300 ml-1.5">
                                {sc.scriptName}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">{sc.fileName}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div
                              className={
                                sc.isMaster
                                  ? 'text-emerald-400 font-medium'
                                  : sc.isInActiveRootSet
                                    ? 'text-sky-300 font-medium'
                                    : 'text-slate-400'
                              }
                            >
                              {sc.isMaster
                                ? 'Master (Root-Set)'
                                : sc.isInActiveRootSet
                                  ? 'Aktives Root-Set'
                                  : 'Verbunden'}
                            </div>
                            {sc.rootSource && (
                              <div className="text-[11px] text-slate-500">{sc.rootSource}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300 max-w-[200px] break-words">
                            {sc.cdnAlias && <div>CDN: {sc.cdnAlias}</div>}
                            {sc.entryDnisNumbers.length > 0 && (
                              <div className="text-sky-300">DNIS: {sc.entryDnisNumbers.join(', ')}</div>
                            )}
                            {sc.entryOrganizationName && (
                              <div className="font-sans text-slate-400">{sc.entryOrganizationName}</div>
                            )}
                            {!sc.cdnAlias &&
                              sc.entryDnisNumbers.length === 0 &&
                              !sc.entryOrganizationName && <span className="text-slate-600">—</span>}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                            <div>
                              {sc.ruleCount} / {sc.lineCount}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              P:{sc.promptCount} S:{sc.skillsetCount} V:{sc.variableCount} API:{sc.apiCount}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] max-w-xs break-words space-y-0.5">
                            {sc.incomingCallers.length > 0 && (
                              <div className="text-slate-400">
                                <span className="text-slate-500">Von:</span> {sc.incomingCallers.join(', ')}
                              </div>
                            )}
                            {sc.outgoingTargets.length > 0 && (
                              <div className="text-slate-300">
                                <span className="text-slate-500">Nach:</span> {sc.outgoingTargets.join(', ')}
                              </div>
                            )}
                            {sc.missingTargets.length > 0 && (
                              <div className="text-rose-400">
                                Fehlend: {sc.missingTargets.join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-300 max-w-[220px] break-words">
                            {sc.scheduleSummary}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-[11px] tabular-nums">
                            {sc.genesysReadiness ? (
                              <>
                                <span className={`font-semibold ${readinessTextColor(sc.genesysReadiness)}`}>
                                  {formatGenesysEffortLevel(sc.genesysReadiness)}
                                </span>
                                <span className="text-slate-600 mx-1">·</span>
                                <span className={sc.genesysYamlValid ? 'text-emerald-400' : 'text-rose-400'}>
                                  {sc.genesysYamlValid ? 'YAML OK' : 'YAML Fehler'}
                                </span>
                              </>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right">
                            {onJumpToScript && (
                              <button
                                type="button"
                                onClick={() => {
                                  onJumpToScript(sc.scriptNumber);
                                  onClose();
                                }}
                                className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 whitespace-nowrap inline-flex items-center gap-1 cursor-pointer"
                              >
                                <span>Öffnen</span>
                                <ExternalLink className="w-3 h-3" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Section 2: Folder Classification */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderTree className="w-4 h-4 text-sky-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      Ordner-Klassifikation &amp; Root-Set
                      {fullBundle.folderClassification?.folderName
                        ? ` (${fullBundle.folderClassification.folderName})`
                        : ''}
                    </h3>
                    {fullBundle.folderClassification && (
                      <span
                        className={`px-2 py-0.5 rounded border text-[11px] font-medium ${
                          fullBundle.folderClassification.mode === 'all'
                            ? 'bg-sky-950/70 border-sky-500/45 text-sky-200'
                            : 'bg-indigo-950/70 border-indigo-500/45 text-indigo-200'
                        }`}
                      >
                        {formatFolderImportModeLabel(fullBundle.folderClassification.mode)}
                      </span>
                    )}
                  </div>
                  {fullBundle.folderClassification && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 tabular-nums">
                      <span>{fullBundle.folderClassification.counts.totalFiles} Dateien</span>
                      <span>·</span>
                      <span className="text-emerald-400">
                        {fullBundle.folderClassification.counts.loadedFromActiveRootSet} vom aktiven Root-Set geladen
                      </span>
                      <span>·</span>
                      <span className="text-sky-300">
                        {fullBundle.folderClassification.counts.likelyExternalEntry} externe Einstiege
                      </span>
                      <span>·</span>
                      <span className="text-amber-300">
                        {fullBundle.folderClassification.counts.referencedButNotReachable} referenziert (nicht erreichbar)
                      </span>
                      <span>·</span>
                      <span className="text-violet-300">
                        {fullBundle.folderClassification.counts.dynamicallyOrIndirectlyReferenced} dynamisch/indirekt
                      </span>
                      <span>·</span>
                      <span>
                        {fullBundle.folderClassification.counts.unreferencedOrOrphanCandidate} ohne erkennbare Referenz
                      </span>
                      {fullBundle.folderClassification.counts.ambiguousCount > 0 && (
                        <>
                          <span>·</span>
                          <span className="text-rose-300">
                            {fullBundle.folderClassification.counts.ambiguousCount} mehrdeutig
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {fullBundle.folderClassification &&
                  fullBundle.folderClassification.counts.indexedOnlyCount > 0 && (
                    <div
                      className="px-3.5 py-2.5 rounded-xl border border-indigo-500/35 bg-indigo-950/25 text-xs text-slate-200 leading-relaxed"
                      title={CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP}
                    >
                      {formatConnectedImportNotLoadedSummary(
                        fullBundle.folderClassification.counts.indexedOnlyCount
                      )}
                    </div>
                  )}

                {!fullBundle.folderClassification ? (
                  <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-slate-400">
                    Kein Skript-Ordner im aktuellen Import indiziert. Sobald ein Avaya-Ordner mit Master- und Sub-Skripten importiert wird, erscheinen hier automatisch das aktive Root-Set sowie alle geladenen und separat nach Referenztyp und Erreichbarkeit klassifizierten Dateien (inkl. komplettem Excel-Blatt „Ordner-Klassifikation“).
                  </div>
                ) : (
                  <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950/60">
                    <table className="w-full border-collapse text-left">
                      <thead className="bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                        <tr>
                          <th className="py-2.5 pl-4 pr-3">Dateiname &amp; Pfad</th>
                          <th className="py-2.5 px-3">Klassifikation</th>
                          <th className="py-2.5 px-3">Konfidenz &amp; Begründung</th>
                          <th className="py-2.5 px-3">Aliase &amp; Einstiege</th>
                          <th className="py-2.5 px-3">Referenziert von &amp; Art</th>
                          <th className="py-2.5 pl-3 pr-4">Begründung / Mehrdeutigkeit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 text-xs">
                        {filteredFolderEntries.map((fe) => {
                          const ambiguityDetail = formatFolderAmbiguityDetail(fe);
                          return (
                            <tr key={fe.relativePath || fe.filename} className="hover:bg-slate-900/70 align-top">
                              <td className="py-2 pl-4 pr-3 font-mono">
                                <div className="text-slate-100">{fe.filename}</div>
                                {fe.relativePath && fe.relativePath !== fe.filename && (
                                  <div className="text-[10px] text-slate-500">{fe.relativePath}</div>
                                )}
                              </td>
                              <td className={`py-2 px-3 font-medium ${folderStatusTextColor(fe.status)}`}>
                                <div>{fe.statusLabel}</div>
                                {fe.isAmbiguous && (
                                  <span
                                    title={ambiguityDetail || 'Mehrdeutige Zuordnung'}
                                    className="inline-block mt-1 px-1.5 py-0.5 rounded border border-rose-500/45 bg-rose-950/50 text-[10px] text-rose-200"
                                  >
                                    Mehrdeutig
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-slate-300 max-w-xs break-words">
                                <div className="whitespace-nowrap">
                                  <span title={fe.confidenceReason}>{fe.confidenceLabel}</span>
                                  <span className="text-slate-600 mx-1.5">·</span>
                                  <span className="text-slate-400">
                                    {fe.analysisDepth === 'parsed' ? 'Geparst' : 'Index'}
                                  </span>
                                </div>
                                {fe.confidenceReason && (
                                  <div className="text-[10.5px] text-slate-400 leading-snug mt-0.5">
                                    {fe.confidenceReason}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 text-[11px] text-slate-300 max-w-xs break-words">
                                {fe.aliases.length > 0 && <div>{fe.aliases.join(', ')}</div>}
                                {fe.cdnAliases.length > 0 && (
                                  <div className="text-sky-300">CDN: {fe.cdnAliases.join(', ')}</div>
                                )}
                                {fe.entryPointHints.length > 0 && (
                                  <div className="text-emerald-300">
                                    Einstieg: {fe.entryPointHints.join(', ')}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 text-[11px] text-slate-400 max-w-[220px] break-words">
                                <div className="font-mono">
                                  {fe.referencedBy.length > 0 ? fe.referencedBy.join(', ') : '—'}
                                </div>
                                {fe.referenceKinds && fe.referenceKinds.length > 0 && (
                                  <div className="text-[10px] text-indigo-300 mt-0.5">
                                    {fe.referenceKinds
                                      .map((k) => formatFolderReferenceKindLabel(k))
                                      .join(', ')}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 pl-3 pr-4 text-[11px] text-slate-400 max-w-md break-words space-y-1">
                                <div>{fe.notLoadedReason || fe.classificationSource || '—'}</div>
                                {ambiguityDetail && (
                                  <div className="text-rose-300">{ambiguityDetail}</div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : viewMode === 'genesys' ? (
            <div className="p-5 space-y-6">
              {!fullBundle.genesysMigration ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  Keine Genesys-Migrationsanalyse für diesen Workspace verfügbar.
                </div>
              ) : (
                <>
                  {/* Compact KPI Summary */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3 border-b border-slate-800 text-xs tabular-nums">
                    <div>
                      <span className="text-slate-400">Modus: </span>
                      <span className="text-slate-100 font-medium">{fullBundle.genesysMigration.modeLabel}</span>
                    </div>
                    <span className="text-slate-700">·</span>
                    <div>
                      <span className="text-slate-400">Gesamt-Migrationsaufwand: </span>
                      <span className={`font-semibold ${readinessTextColor(fullBundle.genesysMigration.overallReadiness)}`}>
                        {formatGenesysEffortLevel(fullBundle.genesysMigration.overallReadiness)}
                      </span>
                    </div>
                    <span className="text-slate-700">·</span>
                    <div className="text-slate-300">
                      Gering {fullBundle.genesysMigration.summary.lowCount} / Mittel{' '}
                      {fullBundle.genesysMigration.summary.mediumCount} / Hoch{' '}
                      {fullBundle.genesysMigration.summary.highCount}
                    </div>
                    <span className="text-slate-700">·</span>
                    <div className="text-emerald-400">
                      YAML valide: {fullBundle.genesysMigration.summary.yamlValidScriptCount} /{' '}
                      {fullBundle.genesysMigration.summary.totalScripts}
                    </div>
                    <span className="text-slate-700">·</span>
                    <div className="text-sky-300">
                      Holiday-DB: {fullBundle.genesysMigration.summary.holidayResolvedCount} aufgelöst /{' '}
                      {fullBundle.genesysMigration.summary.holidayReviewCount} Review
                    </div>
                  </div>

                  {/* Genesys Scripts Table */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-indigo-400" />
                      <h3 className="text-sm font-semibold text-slate-100">
                        Genesys Cloud Migrationsaufwand &amp; Archy-YAML ({filteredGenesysScripts.length})
                      </h3>
                    </div>
                    <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950/60">
                      <table className="w-full border-collapse text-left">
                        <thead className="bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                          <tr>
                            <th className="py-2.5 pl-4 pr-3">Skript</th>
                            <th className="py-2.5 px-3">Migrationsaufwand</th>
                            <th className="py-2.5 px-3">Archy-YAML</th>
                            <th className="py-2.5 px-3">YAML / FlowIR</th>
                            <th className="py-2.5 px-3 text-right tabular-nums">Aktionen / APIs</th>
                            <th className="py-2.5 px-3">Aufwands-Gründe</th>
                            <th className="py-2.5 pl-3 pr-4 text-right" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 text-xs">
                          {filteredGenesysScripts.map((gs) => (
                            <tr key={gs.scriptNumber} className="hover:bg-slate-900/70 align-top">
                              <td className="py-2 pl-4 pr-3">
                                <div className="font-mono font-semibold text-slate-100">
                                  {gs.scriptNumber}{' '}
                                  <span className="font-sans font-normal text-slate-300">{gs.scriptName}</span>
                                </div>
                                <div className="font-mono text-[10px] text-slate-500">{gs.fileName}</div>
                              </td>
                              <td className={`py-2 px-3 font-semibold whitespace-nowrap ${readinessTextColor(gs.readiness)}`}>
                                {formatGenesysEffortLevel(gs.readiness)}
                                {gs.isCommonModuleTarget && (
                                  <div className="text-[10px] font-normal text-indigo-300">Common Module</div>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-[11px] text-slate-300">
                                <div>{gs.archyFilename}</div>
                                {gs.inQueueArchyFilename && (
                                  <div
                                    className={`text-[10px] ${
                                      gs.inQueueYamlValid === false
                                        ? 'text-rose-400'
                                        : 'text-cyan-300/90'
                                    }`}
                                  >
                                    + {gs.inQueueArchyFilename} (
                                    {gs.inQueueYamlValid === false
                                      ? `${gs.inQueueYamlErrorCount || 0} Fehler`
                                      : 'Valide'}
                                    )
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap text-[11px] tabular-nums">
                                <span className={gs.yamlValid ? 'text-emerald-400' : 'text-rose-400'}>
                                  {gs.yamlValid ? 'YAML OK' : `${gs.yamlErrorCount} YAML-Fehler`}
                                </span>
                                <span className="text-slate-600 mx-1.5">·</span>
                                <span className="text-slate-400">
                                  {gs.warningCount} Warn. · {gs.irFindingCount} IR
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                                {gs.actionCount} Akt. · {gs.externalApiCount} API
                              </td>
                              <td className="py-2 px-3 text-[11px] text-slate-400 max-w-md break-words">
                                {gs.readinessReasons.length > 0 ? gs.readinessReasons.join(' · ') : 'Keine Blocker'}
                              </td>
                              <td className="py-2 pl-3 pr-4 text-right">
                                {onJumpToScript && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onJumpToScript(gs.scriptNumber);
                                      onClose();
                                    }}
                                    className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 whitespace-nowrap inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <span>Öffnen</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Holiday-DB Records Table */}
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-slate-100">
                      Holiday-DB Zuordnungen ({filteredHolidayRecords.length})
                    </h3>
                    {filteredHolidayRecords.length === 0 ? (
                      <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-slate-400">
                        Keine Holiday-DB-Einträge für den aktuellen Filter erkannt.
                      </div>
                    ) : (
                      <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950/60">
                        <table className="w-full border-collapse text-left">
                          <thead className="bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                            <tr>
                              <th className="py-2.5 pl-4 pr-3">Skript</th>
                              <th className="py-2.5 px-3">Variable / Boolean</th>
                              <th className="py-2.5 px-3">Zieltyp &amp; Zielname</th>
                              <th className="py-2.5 px-3">Status</th>
                              <th className="py-2.5 px-3">Section / Zeile</th>
                              <th className="py-2.5 pl-3 pr-4">Originalausdruck &amp; Ersetzung</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70 text-xs">
                            {filteredHolidayRecords.map((hl) => (
                              <tr key={hl.id} className="hover:bg-slate-900/70 align-top">
                                <td className="py-2 pl-4 pr-3 font-mono text-indigo-300 whitespace-nowrap">
                                  {hl.scriptNumber}
                                </td>
                                <td className="py-2 px-3 font-mono text-[11px] text-slate-200">
                                  <div>{hl.variableName}</div>
                                  <div className="text-slate-500">→ {hl.booleanVarName}</div>
                                </td>
                                <td className="py-2 px-3 text-[11px] text-slate-300">
                                  <div>{hl.lookupTargetLabel}</div>
                                  <div className="font-mono text-sky-300">{hl.targetName}</div>
                                </td>
                                <td
                                  className={`py-2 px-3 whitespace-nowrap font-medium ${
                                    hl.status === 'resolved' ? 'text-emerald-400' : 'text-amber-300'
                                  }`}
                                >
                                  {hl.statusLabel}
                                </td>
                                <td className="py-2 px-3 text-slate-400 whitespace-nowrap tabular-nums">
                                  {hl.section} · Z.{hl.lineNumber}
                                </td>
                                <td className="py-2 pl-3 pr-4 font-mono text-[11px] text-slate-300 max-w-md break-words">
                                  <div>{hl.originalExpression}</div>
                                  {hl.replacedSubflow && (
                                    <div className="text-emerald-400 mt-0.5">
                                      Ersetzt Subflow: {hl.replacedSubflow}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : (
            /* Issues & Findings View */
            <div className="p-5 space-y-6">
              {/* Migration Findings (Genesys / FlowIR / YAML) */}
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Genesys-, FlowIR- &amp; YAML-Befunde ({filteredMigrationFindings.length})
                </h3>
                {filteredMigrationFindings.length === 0 ? (
                  <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-emerald-400">
                    Keine Genesys-, FlowIR- oder YAML-Befunde für den aktuellen Filter.
                  </div>
                ) : (
                  <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950/60">
                    <table className="w-full border-collapse text-left">
                      <thead className="bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                        <tr>
                          <th className="py-2.5 pl-4 pr-3">Quelle &amp; Schweregrad</th>
                          <th className="py-2.5 px-3">Code / Kategorie</th>
                          <th className="py-2.5 px-3">Skript &amp; Zeile</th>
                          <th className="py-2.5 px-3">Befund &amp; Empfehlung</th>
                          <th className="py-2.5 pl-3 pr-4 text-right" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 text-xs">
                        {filteredMigrationFindings.map((f) => (
                          <tr key={f.id} className="hover:bg-slate-900/70 align-top">
                            <td className="py-2 pl-4 pr-3 whitespace-nowrap">
                              <span className={`font-semibold ${severityTextColor(f.severity)}`}>
                                {f.severityLabel}
                              </span>
                              <span className="text-slate-600 mx-1.5">·</span>
                              <span className="text-slate-400">{f.sourceLabel}</span>
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-300">
                              <div>{f.code}</div>
                              <div className="font-sans text-slate-500">{f.category}</div>
                            </td>
                            <td className="py-2 px-3 font-mono text-indigo-300 whitespace-nowrap tabular-nums">
                              {f.scriptNumber}
                              {f.lineNumber ? ` · Z.${f.lineNumber}` : ''}
                            </td>
                            <td className="py-2 px-3 text-slate-200 max-w-xl break-words">
                              <div>{f.message}</div>
                              {f.suggestion && (
                                <div className="text-[11px] text-slate-400 mt-0.5">{f.suggestion}</div>
                              )}
                            </td>
                            <td className="py-2 pl-3 pr-4 text-right">
                              {onJumpToScript && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onJumpToScript(f.scriptNumber);
                                    onClose();
                                  }}
                                  className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 whitespace-nowrap inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <span>Öffnen</span>
                                  <ExternalLink className="w-3 h-3" />
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Avaya Inventory Anomalies */}
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Avaya Inventar-Auffälligkeiten ({filteredAvayaIssueItems.length})
                </h3>
                {filteredAvayaIssueItems.length === 0 ? (
                  <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-emerald-400">
                    Keine Avaya Inventar-Auffälligkeiten (unbenutzte Variablen, fehlende Subflows, deaktivierte Ziele) gefunden.
                  </div>
                ) : (
                  <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950/60">
                    <table className="w-full border-collapse text-left">
                      <thead className="bg-slate-950 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                        <tr>
                          <th className="py-2.5 pl-4 pr-3">Status &amp; Typ</th>
                          <th className="py-2.5 px-3">Element / Name</th>
                          <th className="py-2.5 px-3">Alle Skripte</th>
                          <th className="py-2.5 pl-3 pr-4">Details &amp; Hinweis</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 text-xs">
                        {filteredAvayaIssueItems.map((item) => (
                          <tr key={item.id} className="hover:bg-slate-900/70 align-top">
                            <td className="py-2 pl-4 pr-3 whitespace-nowrap">
                              <span className={`font-semibold ${statusTextColor(item.status)}`}>
                                {item.statusLabel}
                              </span>
                              <span className="text-slate-600 mx-1.5">·</span>
                              <span className="text-slate-400">{item.subTypeLabel}</span>
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-100 break-words max-w-xs">
                              {item.name}
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-300 break-words max-w-sm">
                              {item.scriptsSummary || '—'}
                            </td>
                            <td className="py-2 pl-3 pr-4 text-slate-400 break-words max-w-lg">
                              <div>{item.details}</div>
                              {item.genesysTargetHint && (
                                <div className="text-[11px] text-indigo-300 mt-0.5">
                                  Genesys: {item.genesysTargetHint}
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
