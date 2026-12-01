import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  GitFork,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ScriptWorkspace, ThemeConfiguration } from '../types/mermaidStudio';
import {
  AvayaStructureDirection,
  buildAvayaStructureViewPayload,
  renderStructureMermaidToSvgOffline,
} from '../utils/avayaStructureMermaid';
import { renderLocalMermaidDiagram, triggerLocalDownload } from '../utils/mermaidEngine';

interface AvayaStructureModalProps {
  isOpen: boolean;
  onClose: () => void;
  workspace: ScriptWorkspace;
  themeConfig: ThemeConfiguration;
  canvasSurface: 'dark' | 'light';
  direction: AvayaStructureDirection;
  onChangeDirection: (nextDirection: AvayaStructureDirection) => void;
  customMermaid?: string;
  onChangeCustomMermaid: (nextMermaid: string | undefined) => void;
}

export const AvayaStructureModal: React.FC<AvayaStructureModalProps> = ({
  isOpen,
  onClose,
  workspace,
  themeConfig,
  canvasSurface,
  direction,
  onChangeDirection,
  customMermaid,
  onChangeCustomMermaid,
}) => {
  const [zoom, setZoom] = useState<number>(1);
  const [copied, setCopied] = useState<boolean>(false);
  const [previewSvg, setPreviewSvg] = useState<string>('');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [usedFallbackRenderer, setUsedFallbackRenderer] = useState<boolean>(false);

  const payload = useMemo(
    () =>
      buildAvayaStructureViewPayload(workspace, {
        direction,
        customMermaidOverride: customMermaid,
      }),
    [workspace, direction, customMermaid]
  );

  const [draftCode, setDraftCode] = useState<string>(payload.currentMermaid);

  // Sync draft editor when modal opens, workspace changes without manual override, or Reset is clicked
  useEffect(() => {
    setDraftCode(payload.currentMermaid);
  }, [payload.currentMermaid, isOpen]);

  // Escape key closes modal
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

  // Offline live Mermaid render (debounced 180ms) using bundled Mermaid engine + deterministic SVG fallback
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const codeToRender = draftCode.trim();
      if (!codeToRender) {
        if (!cancelled) {
          setPreviewSvg('');
          setPreviewError('Mermaid-Code ist leer.');
          setUsedFallbackRenderer(false);
        }
        return;
      }

      try {
        const res = await renderLocalMermaidDiagram(codeToRender, themeConfig, true, {
          timeoutMs: 6000,
        });
        if (cancelled) return;
        if (res.svg && res.validation.isValid) {
          setPreviewSvg(res.svg);
          setPreviewError(null);
          setUsedFallbackRenderer(false);
          return;
        }
        const fallback = renderStructureMermaidToSvgOffline(codeToRender, canvasSurface);
        if (cancelled) return;
        if (fallback.svg) {
          setPreviewSvg(fallback.svg);
          setPreviewError(res.validation.errorMessage || null);
          setUsedFallbackRenderer(true);
        } else {
          setPreviewSvg('');
          setPreviewError(res.validation.errorMessage || fallback.error || 'Mermaid-Syntaxfehler.');
          setUsedFallbackRenderer(false);
        }
      } catch {
        if (cancelled) return;
        const fallback = renderStructureMermaidToSvgOffline(codeToRender, canvasSurface);
        setPreviewSvg(fallback.svg);
        setPreviewError(fallback.error);
        setUsedFallbackRenderer(Boolean(fallback.svg));
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, draftCode, themeConfig, canvasSurface]);

  if (!isOpen) return null;

  const isManuallyEdited =
    draftCode.trim().length > 0 && draftCode.trim() !== payload.autoMermaid.trim();

  const handleEditorChange = (nextText: string) => {
    setDraftCode(nextText);
    if (nextText.trim() === payload.autoMermaid.trim() || !nextText.trim()) {
      onChangeCustomMermaid(undefined);
    } else {
      onChangeCustomMermaid(nextText);
    }
  };

  const handleResetToAuto = () => {
    setDraftCode(payload.autoMermaid);
    onChangeCustomMermaid(undefined);
  };

  const handleCopyMermaid = async () => {
    try {
      await navigator.clipboard.writeText(draftCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const handleDownloadMmd = () => {
    const blob = new Blob([draftCode], { type: 'text/plain;charset=utf-8' });
    triggerLocalDownload(blob, 'Avaya-Strukturansicht.mmd');
  };

  const handleDownloadSvg = () => {
    if (!previewSvg) return;
    const blob = new Blob([previewSvg], { type: 'image/svg+xml;charset=utf-8' });
    triggerLocalDownload(blob, 'Avaya-Strukturansicht.svg');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[1440px] h-[90vh] bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl flex flex-col overflow-hidden text-slate-100">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-800 bg-slate-950/80 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <GitFork className="w-4 h-4 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-white truncate">
                  Avaya Strukturansicht (Mermaid · Offline editierbar)
                </h2>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                    isManuallyEdited
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                      : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  }`}
                >
                  {isManuallyEdited ? 'Manuell bearbeitet' : 'Auto-generiert'}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Einstiege: {payload.stats.entryCount} · Menüs: {payload.stats.menuCount} · Subskripte:{' '}
                {payload.stats.subscriptCount} · Queues: {payload.stats.queueCount} · Sonderpfade:{' '}
                {payload.stats.specialCount} · Externe: {payload.stats.externalCount}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Direction toggle for auto-generation */}
            <div
              className="inline-flex rounded-md border border-slate-700 bg-slate-900 p-0.5 text-[11px]"
              title="Ausrichtung für Auto-Generierung"
            >
              <button
                type="button"
                onClick={() => onChangeDirection('TD')}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  direction === 'TD'
                    ? 'bg-cyan-600 text-white font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                TD (Organigramm)
              </button>
              <button
                type="button"
                onClick={() => onChangeDirection('LR')}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  direction === 'LR'
                    ? 'bg-cyan-600 text-white font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                LR (Fluss)
              </button>
            </div>

            <button
              type="button"
              onClick={handleResetToAuto}
              disabled={!isManuallyEdited}
              title="Manuelle Änderungen verwerfen und wieder aus Avaya-Logik auto-generieren"
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-45 disabled:cursor-not-allowed text-[11px] font-medium text-slate-100 flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset auf Auto</span>
            </button>

            <button
              type="button"
              onClick={handleCopyMermaid}
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-100 flex items-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Kopiert' : 'Mermaid kopieren'}</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadMmd}
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-100 flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>.mmd</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadSvg}
              disabled={!previewSvg}
              className="px-2.5 py-1 rounded-md bg-cyan-600 hover:bg-cyan-500 disabled:opacity-45 text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>.svg</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Strukturansicht schließen"
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Split Editor + Live Preview */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
          {/* Left: Editable Mermaid Source */}
          <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col min-h-0 bg-slate-950/60">
            <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
              <span className="font-semibold text-slate-200">Mermaid-Code (live editierbar)</span>
              <span>Änderungen bleiben lokal &amp; im Callflow.html-Export erhalten</span>
            </div>
            <textarea
              aria-label="Mermaid Strukturansicht Editor"
              value={draftCode}
              onChange={(e) => handleEditorChange(e.target.value)}
              spellCheck={false}
              className="flex-1 min-h-0 w-full resize-none bg-slate-950 p-3 font-mono text-[12px] leading-relaxed text-slate-100 focus:outline-none"
            />
            {previewError && (
              <div className="px-3 py-1.5 border-t border-amber-500/40 bg-amber-950/40 text-amber-200 text-[11px] font-mono">
                Hinweis: {previewError}
                {usedFallbackRenderer ? ' (Offline-Fallback-Vorschau aktiv)' : ''}
              </div>
            )}
          </div>

          {/* Right: Live Offline Preview */}
          <div className="lg:col-span-7 flex flex-col min-h-0 bg-slate-950">
            <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-slate-200">
                Live-Vorschau (100 % offline)
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.3, Number((z - 0.15).toFixed(2))))}
                  className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  title="Verkleinern"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 font-mono text-slate-300 tabular-nums">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
                  className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  title="Vergrößern"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                >
                  100%
                </button>
              </div>
            </div>

            <div
              className={`flex-1 min-h-0 overflow-auto p-4 ${
                canvasSurface === 'light' ? 'bg-slate-100' : 'bg-slate-950'
              }`}
            >
              {previewSvg ? (
                <div
                  className="inline-block origin-top-left"
                  style={{ transform: `scale(${zoom})` }}
                  dangerouslySetInnerHTML={{ __html: previewSvg }}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-400">
                  Keine Vorschau verfügbar.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
