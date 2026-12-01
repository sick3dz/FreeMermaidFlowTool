import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ClipboardCopy,
  Compass,
  Download,
  ExternalLink,
  Search,
  X,
} from 'lucide-react';
import {
  GENESYS_FEASIBILITY_BY_ID,
  GENESYS_FEASIBILITY_CATALOG,
  GENESYS_FLOW_TYPE_LABELS,
  buildGenesysAdminProvisioningBundleFromChecklist,
  type GenesysFeasibilityLevel,
  type GenesysFeasibilityPattern,
  type GenesysFlowFeasibilityReport,
} from '../utils/genesysFeasibilityGuide';

export interface GenesysFeasibilityModalProps {
  isOpen: boolean;
  onClose: () => void;
  report: GenesysFlowFeasibilityReport;
  scopeTitle: string;
  onJumpToScript?: (scriptNumber: string) => void;
}

type ModalTab = 'current' | 'catalog' | 'checklist';
type FilterLevel = 'all' | GenesysFeasibilityLevel;

function getFeasibilityColorClass(level: GenesysFeasibilityLevel): string {
  if (level === 'direct') return 'text-emerald-400';
  if (level === 'redesign') return 'text-amber-300';
  return 'text-rose-400';
}

function copyTextFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => legacyCopy(text));
  }
  return Promise.resolve(legacyCopy(text));
}

function legacyCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const GenesysFeasibilityModal: React.FC<GenesysFeasibilityModalProps> = ({
  isOpen,
  onClose,
  report,
  scopeTitle,
  onJumpToScript,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>(
    report.detectedItems.length > 0 ? 'current' : 'catalog'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<FilterLevel>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedChecklist, setCopiedChecklist] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(report.detectedItems.length > 0 ? 'current' : 'catalog');
    setSearchQuery('');
    setLevelFilter('all');
  }, [isOpen, report.scope, scopeTitle]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return GENESYS_FEASIBILITY_CATALOG.filter((p) => {
      if (levelFilter !== 'all' && p.feasibility !== levelFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.avayaTrigger.toLowerCase().includes(q) ||
        p.genesysRuleReason.toLowerCase().includes(q) ||
        p.architectSteps.some((s) => s.toLowerCase().includes(q)) ||
        p.adminSteps.some((s) => s.toLowerCase().includes(q)) ||
        p.yamlSnippet.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, levelFilter]);

  const handleCopySnippet = async (id: string, snippet: string) => {
    const ok = await copyTextFallback(snippet);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    }
  };

  const handleCopyChecklistMarkdown = async () => {
    const lines: string[] = [
      `# Genesys Cloud Admin-Checkliste (${scopeTitle})`,
      '',
      '| Objekttyp | Objektname | Genutzt von | Maßnahme |',
      '| --- | --- | --- | --- |',
      ...report.adminChecklist.map(
        (item) =>
          `| ${item.objectType} | \`${item.name}\` | ${item.usedByScripts.join(', ')} | ${item.actionNote} |`
      ),
    ];
    const ok = await copyTextFallback(lines.join('\n'));
    if (ok) {
      setCopiedChecklist(true);
      window.setTimeout(() => setCopiedChecklist(false), 1800);
    }
  };

  const handleDownloadProvisioningTemplatesJson = () => {
    if (!report.adminChecklist.length) return;
    const bundle = buildGenesysAdminProvisioningBundleFromChecklist({
      adminChecklist: report.adminChecklist,
      sourceMode: report.scope,
    });
    const payload = JSON.stringify(
      {
        manifest: bundle.manifest,
        promptUploadManifest: bundle.promptUploadManifest,
        queuesSkillsTemplate: bundle.queuesSkillsTemplate,
        schedulesEmergencyTemplate: bundle.schedulesEmergencyTemplate,
        dataActionsTemplate: bundle.dataActionsTemplate,
        dataTableCsvTemplates: bundle.dataTableCsvTemplates,
      },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'genesys-admin-provisioning-templates.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!isOpen) return null;

  const renderPatternBlock = (
    pattern: GenesysFeasibilityPattern,
    contextNode?: React.ReactNode
  ) => {
    const isCopied = copiedId === pattern.id;
    return (
      <div
        key={pattern.id}
        className="border-b border-slate-800 py-4 first:pt-2 last:border-b-0"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100">{pattern.title}</h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              <span>{pattern.category}</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span className={`font-semibold ${getFeasibilityColorClass(pattern.feasibility)}`}>
                {pattern.feasibilityLabel}
              </span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span className="font-mono text-[10.5px] text-slate-300">
                Avaya: {pattern.avayaTrigger}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleCopySnippet(pattern.id, pattern.yamlSnippet)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-orange-500/50 hover:text-white whitespace-nowrap shrink-0"
          >
            {isCopied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span>Kopiert</span>
              </>
            ) : (
              <>
                <ClipboardCopy className="h-3.5 w-3.5 text-slate-400" />
                <span>YAML kopieren</span>
              </>
            )}
          </button>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-slate-300">
          {pattern.genesysRuleReason}
        </p>

        {contextNode}

        <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Umsetzung in Genesys Architect
            </div>
            <ol className="mt-1.5 space-y-1 text-xs leading-relaxed text-slate-200 list-decimal pl-4">
              {pattern.architectSteps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
          </div>

          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Voraussetzung in Genesys Admin
            </div>
            <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-slate-300 list-disc pl-4">
              {pattern.adminSteps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span>Archy YAML Muster</span>
            {pattern.archyCliNote && (
              <span className="font-normal normal-case tracking-normal text-slate-400">
                {pattern.archyCliNote}
              </span>
            )}
          </div>
          <pre className="mt-1 overflow-x-auto rounded-md border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-200">
            {pattern.yamlSnippet}
          </pre>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="genesys-feasibility-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 bg-slate-950 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 shrink-0 text-orange-400" />
              <h2
                id="genesys-feasibility-title"
                className="truncate text-sm font-semibold text-slate-100"
              >
                Wie in Genesys Cloud möglich? — {scopeTitle}
              </h2>
            </div>
            <p className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
              <span>Ziel-Flow: {GENESYS_FLOW_TYPE_LABELS[report.targetFlowType]}</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span>{report.counts.totalDetected} erkannte Muster</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span className="text-rose-400">{report.counts.adminOrSplit} Flow-Split/Admin</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span className="text-amber-300">{report.counts.redesign} Umbau</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span>{report.counts.adminObjects} Admin-Objekte</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Dialog schließen"
            className="rounded-md border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-100 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-5 py-2">
          <div className="flex items-center gap-1" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'current'}
              onClick={() => setActiveTab('current')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'current'
                  ? 'bg-orange-500 text-white'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              Aktueller Flow{' '}
              <span className="font-mono tabular-nums opacity-90">
                ({report.counts.totalDetected})
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'catalog'}
              onClick={() => setActiveTab('catalog')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'catalog'
                  ? 'bg-orange-500 text-white'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              Lösungs-Katalog{' '}
              <span className="font-mono tabular-nums opacity-90">
                ({GENESYS_FEASIBILITY_CATALOG.length})
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'checklist'}
              onClick={() => setActiveTab('checklist')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'checklist'
                  ? 'bg-orange-500 text-white'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              Admin-Checkliste{' '}
              <span className="font-mono tabular-nums opacity-90">
                ({report.counts.adminObjects})
              </span>
            </button>
          </div>

          {activeTab === 'checklist' && report.adminChecklist.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadProvisioningTemplatesJson}
                title="Vorbereitende maschinenlesbare Provisioning-Vorlagen (JSON/Manifeste, kein Direkt-Import)"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-orange-500/50 hover:text-white whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5 text-orange-400" />
                <span>Provisioning-Vorlagen (.json)</span>
              </button>
              <button
                type="button"
                onClick={handleCopyChecklistMarkdown}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-orange-500/50 hover:text-white whitespace-nowrap shrink-0"
              >
                {copiedChecklist ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Markdown kopiert</span>
                  </>
                ) : (
                  <>
                    <ClipboardCopy className="h-3.5 w-3.5 text-slate-400" />
                    <span>Als Markdown kopieren</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {activeTab === 'current' && (
            <div>
              {report.detectedItems.length === 0 ? (
                <div className="py-10 text-center">
                  <p className="text-sm font-semibold text-slate-200">
                    Keine besonderen Genesys-Regel-Umwege erforderlich
                  </p>
                  <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-slate-400">
                    Der aktuelle Flow enthält keine Avaya-Konstrukte, die einen Flow-Split
                    (In-Queue / Common Module) oder einen Umbau in Architect erzwingen.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('catalog')}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-orange-500/50 hover:text-white"
                  >
                    Gesamten Lösungs-Katalog öffnen
                  </button>
                </div>
              ) : (
                <div>
                  {report.detectedItems.map((item) => {
                    const pattern = GENESYS_FEASIBILITY_BY_ID[item.patternId];
                    if (!pattern) return null;
                    return renderPatternBlock(
                      pattern,
                      <div className="mt-2.5 border-y border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-slate-200">
                            Erkannt im aktuellen Scope:{' '}
                            <span className="font-mono tabular-nums text-orange-300">
                              {item.occurrences}×
                            </span>
                            <span className="mx-1.5 text-slate-600">·</span>
                            <span className="text-slate-300">{item.contextSummary}</span>
                          </span>
                        </div>
                        {item.affectedScripts.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                            {item.affectedScripts.slice(0, 8).map((sc) => {
                              const lineText =
                                sc.lines.length > 0
                                  ? `Z. ${sc.lines.slice(0, 5).join(', ')}${sc.lines.length > 5 ? '…' : ''}`
                                  : '';
                              return (
                                <span
                                  key={`${item.patternId}-${sc.scriptNumber}-${sc.cleanName}`}
                                  className="inline-flex items-center gap-1 font-mono tabular-nums"
                                >
                                  {report.scope === 'workspace' && onJumpToScript && sc.scriptNumber ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onJumpToScript(sc.scriptNumber);
                                        onClose();
                                      }}
                                      className="inline-flex items-center gap-1 text-orange-300 underline-offset-2 hover:text-orange-200 hover:underline"
                                    >
                                      <span>{sc.cleanName}</span>
                                      <ExternalLink className="h-3 w-3" />
                                    </button>
                                  ) : (
                                    <span className="text-slate-200">{sc.cleanName}</span>
                                  )}
                                  {lineText && <span className="text-slate-500">({lineText})</span>}
                                </span>
                              );
                            })}
                            {item.affectedScripts.length > 8 && (
                              <span className="text-slate-500">
                                +{item.affectedScripts.length - 8} weitere Skripte
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'catalog' && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Nach Avaya-Befehl, Architect-Action oder Thema suchen…"
                    className="w-full rounded-md border border-slate-800 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-orange-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1">
                  {(
                    [
                      ['all', 'Alle'],
                      ['admin_or_split', 'Flow-Split / Admin'],
                      ['redesign', 'Umbau nötig'],
                      ['direct', 'Direkt'],
                    ] as Array<[FilterLevel, string]>
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setLevelFilter(val)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                        levelFilter === val
                          ? 'border-orange-500/60 bg-orange-500/15 text-orange-200'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {filteredCatalog.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  Keine passenden Einträge im Lösungs-Katalog gefunden.
                </p>
              ) : (
                <div>{filteredCatalog.map((pattern) => renderPatternBlock(pattern))}</div>
              )}
            </div>
          )}

          {activeTab === 'checklist' && (
            <div>
              {report.adminChecklist.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  Für den aktuellen Scope wurden keine separaten Genesys Admin-Objekte erkannt.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        <th className="py-2 pr-3 whitespace-nowrap">Objekttyp</th>
                        <th className="py-2 pr-3">Objektname</th>
                        <th className="py-2 pr-3">Genutzt von</th>
                        <th className="py-2">Voraussetzung / Maßnahme</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {report.adminChecklist.map((item, idx) => (
                        <tr key={`${item.objectType}-${item.name}-${idx}`} className="align-top">
                          <td className="py-2.5 pr-3 font-medium text-slate-300 whitespace-nowrap">
                            {item.objectType}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-orange-200 break-all">
                            {item.name}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-400 tabular-nums">
                            {item.usedByScripts.slice(0, 4).join(', ')}
                            {item.usedByScripts.length > 4
                              ? ` (+${item.usedByScripts.length - 4})`
                              : ''}
                          </td>
                          <td className="py-2.5 text-slate-300 leading-relaxed">
                            {item.actionNote}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
