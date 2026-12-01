import { describe, expect, it, vi } from 'vitest';
import {
  buildAvayaStructureMermaid,
  buildAvayaStructureViewPayload,
  getEmbeddedStructureMermaidRuntimeJs,
  renderStructureMermaidToSvgOffline,
} from './avayaStructureMermaid';
import {
  buildScriptDetailMermaid,
  buildScriptWorkspace,
  parseCallflowTextWithFallback,
} from './scriptCallflowParser';
import { generateInteractiveCallflowHtml, parseCallflowGraph } from './callflowEngine';
import {
  STUDIO_STORAGE_KEYS,
  extractSeedFromRecoveryFile,
  hydrateOfflineWorkspaceSeed,
  readStudioStorage,
  writeStudioStorage,
} from './offlineAppExporter';
import { ScriptModule } from '../types/mermaidStudio';
import { DEFAULT_THEME_CONFIG } from '../data/mermaidTemplates';

function makeModule(scriptNumber: string, rawText: string, extra?: Partial<ScriptModule>): ScriptModule {
  const parsedList = parseCallflowTextWithFallback(rawText, {
    defaultScriptNumber: scriptNumber,
    defaultScriptName: scriptNumber,
    sourceFilename: `${scriptNumber}.s`,
  });
  const parsed = parsedList[0];
  return {
    ...parsed,
    scriptNumber,
    rawText,
    ...(extra || {}),
  };
}

describe('Avaya Strukturansicht (Offline Mermaid + Studio + Callflow.html)', () => {
  it('generates an honest 4-layer Mermaid structure from EntryPoints, Menus, Subscripts, Queues, Special Paths, and External Systems', () => {
    const mainMod = makeModule(
      'Main_Hotline',
      `
SECTION Start
  IF date = Feiertag_Liste THEN
    GIVE RAN Feiertag_Ansage
    DISCONNECT
  END IF
  IF TIME OF DAY = 08:00..18:00 THEN
    IF Notfall_Flag = 1 THEN
      GIVE RAN Notfall_Text
      DISCONNECT
    END IF
    COLLECT 1 DIGITS INTO MenuChoice_mv
    IF MenuChoice_mv = "1" THEN
      EXECUTE Sub_Service
    ELSE
      OFFER CALLBACK Callback_Queue
    END IF
  ELSE
    GIVE RAN Nacht_Ansage
    DISCONNECT
  END IF
`,
      {
        isMaster: true,
        entryDnisNumbers: ['0800123456'],
        entryOrganizationName: 'Kundenservice',
      }
    );

    const subMod = makeModule(
      'Sub_Service',
      `
SECTION Start
  SEND REQUEST FlixCheck_Create_Check
  QUEUE TO SKILLSET Service_DE_Queue
  GIVE RAN Voicemail_Fallback
`
    );

    const ws = buildScriptWorkspace([mainMod, subMod]);
    const res = buildAvayaStructureMermaid(ws, { direction: 'TD' });

    expect(res.direction).toBe('TD');
    expect(res.mermaid).toContain('flowchart TD');
    expect(res.mermaid).toContain('subgraph E1_Entries["Ebene 1: Hauptskripte & Einstiege"]');
    expect(res.mermaid).toContain('subgraph E2_Menus["Ebene 2: Menüs & DTMF-Zweige"]');
    expect(res.mermaid).toContain('subgraph E3_Targets["Ebene 3: Subskripte & Queues / Skillsets"]');
    expect(res.mermaid).toContain('subgraph E4_Special["Ebene 4: Sonderpfade & Externe Systeme"]');

    expect(res.mermaid).toContain('Main_Hotline');
    expect(res.mermaid).toContain('0800123456');
    expect(res.mermaid).toContain('Sub_Service');
    expect(res.mermaid).toContain('Queue: Service_DE_Queue');
    expect(res.mermaid).toContain('Feiertag');
    expect(res.mermaid).toContain('Nacht / Zeiten');
    expect(res.mermaid).toContain('Notfall');
    expect(res.mermaid).toContain('Callback');
    expect(res.mermaid).toContain('Voicemail');
    expect(res.mermaid).toContain('FlixCheck_Create_Check');

    expect(res.stats.entryCount).toBeGreaterThanOrEqual(1);
    expect(res.stats.menuCount).toBeGreaterThanOrEqual(1);
    expect(res.stats.subscriptCount).toBeGreaterThanOrEqual(1);
    expect(res.stats.queueCount).toBeGreaterThanOrEqual(1);
    expect(res.stats.specialCount).toBeGreaterThanOrEqual(4);
    expect(res.stats.externalCount).toBeGreaterThanOrEqual(1);
    expect(res.stats.edgeCount).toBeGreaterThan(0);
  });

  it('uses honest technical structure names when no business/org semantics exist', () => {
    const techMod = makeModule(
      '4711',
      `
SECTION Start
  QUEUE TO SKILLSET SK_4711_Tech
`
    );
    const ws = buildScriptWorkspace([techMod]);
    const res = buildAvayaStructureMermaid(ws, { direction: 'LR' });

    expect(res.mermaid).toContain('flowchart LR');
    expect(res.mermaid).toContain('4711');
    expect(res.mermaid).toContain('Queue: SK_4711_Tech');
    expect(res.stats.entryCount).toBe(1);
    expect(res.stats.queueCount).toBe(1);
  });

  it('resolves auto vs manual override payload and preserves customStructureMermaid and customStructureDirection across workspace rebuilds', () => {
    const mod = makeModule(
      'Entry_A',
      `
SECTION Start
  QUEUE TO SKILLSET Sales_Q
`
    );
    const manualMermaid = 'flowchart TD\n    A["Einstieg Custom"] --> B["Queue Custom"]';

    const wsWithOverride = buildScriptWorkspace([mod], {
      customStructureMermaid: manualMermaid,
      customStructureDirection: 'LR',
    });
    expect(wsWithOverride.customStructureMermaid).toBe(manualMermaid);
    expect(wsWithOverride.customStructureDirection).toBe('LR');

    const editedPayload = buildAvayaStructureViewPayload(wsWithOverride);
    expect(editedPayload.isManuallyEdited).toBe(true);
    expect(editedPayload.direction).toBe('LR');
    expect(editedPayload.currentMermaid).toBe(manualMermaid);
    expect(editedPayload.autoMermaid).toContain('flowchart LR');
    expect(editedPayload.autoMermaid).toContain('Sales_Q');
    expect(editedPayload.autoMermaid).not.toBe(manualMermaid);

    // Reset (clearing override) restores auto-generated Mermaid while preserving the chosen direction
    const resetPayload = buildAvayaStructureViewPayload(wsWithOverride, {
      customMermaidOverride: null,
    });
    expect(resetPayload.isManuallyEdited).toBe(false);
    expect(resetPayload.direction).toBe('LR');
    expect(resetPayload.currentMermaid).toBe(resetPayload.autoMermaid);
    expect(resetPayload.currentMermaid).toContain('flowchart LR');
  });

  it('renders valid offline SVG previews for TD and LR Mermaid graphs and reports errors on empty input', () => {
    const mod = makeModule(
      'Preview_Entry',
      `
SECTION Start
  QUEUE TO SKILLSET Support_Main
`
    );
    const ws = buildScriptWorkspace([mod]);
    const generated = buildAvayaStructureMermaid(ws, { direction: 'TD' });

    const tdSvg = renderStructureMermaidToSvgOffline(generated.mermaid, 'dark');
    expect(tdSvg.error).toBeNull();
    expect(tdSvg.nodeCount).toBeGreaterThanOrEqual(2);
    expect(tdSvg.edgeCount).toBeGreaterThanOrEqual(1);
    expect(tdSvg.svg).toContain('<svg');
    expect(tdSvg.svg).toContain('Support_Main');

    const lrSvg = renderStructureMermaidToSvgOffline(
      'flowchart LR\n  A["Start"] -->|OK| B["Ziel"]',
      'light'
    );
    expect(lrSvg.error).toBeNull();
    expect(lrSvg.nodeCount).toBe(2);
    expect(lrSvg.edgeCount).toBe(1);
    expect(lrSvg.svg).toContain('#f8fafc');

    const emptyRes = renderStructureMermaidToSvgOffline('   ');
    expect(emptyRes.svg).toBe('');
    expect(emptyRes.error).toBeTruthy();

    // Execute embedded standalone Callflow.html runtime JS in a dummy window context and verify parity with TS renderer
    const runtimeJs = getEmbeddedStructureMermaidRuntimeJs();
    expect(runtimeJs).toContain('__CF_RENDER_STRUCTURE_MERMAID__');

    const dummyWindow: {
      __CF_RENDER_STRUCTURE_MERMAID__?: (
        code: string,
        surface?: 'dark' | 'light'
      ) => { svg: string; nodeCount: number; edgeCount: number; error: string | null };
    } = {};
    const registerRuntime = new Function('window', runtimeJs);
    expect(() => registerRuntime(dummyWindow)).not.toThrow();
    expect(typeof dummyWindow.__CF_RENDER_STRUCTURE_MERMAID__).toBe('function');

    const embeddedTd = dummyWindow.__CF_RENDER_STRUCTURE_MERMAID__!(generated.mermaid, 'dark');
    expect(embeddedTd.error).toBeNull();
    expect(embeddedTd.nodeCount).toBe(tdSvg.nodeCount);
    expect(embeddedTd.edgeCount).toBe(tdSvg.edgeCount);
    expect(embeddedTd.svg).toContain('<svg');
    expect(embeddedTd.svg).toContain('Support_Main');
    expect(embeddedTd.svg).toContain('Ebene 1: Hauptskripte &amp; Einstiege');

    const lrMermaid = 'flowchart LR\n  A["Start"] -->|OK| B["Ziel"]';
    const embeddedLr = dummyWindow.__CF_RENDER_STRUCTURE_MERMAID__!(lrMermaid, 'light');
    expect(embeddedLr.error).toBeNull();
    expect(embeddedLr.nodeCount).toBe(lrSvg.nodeCount);
    expect(embeddedLr.edgeCount).toBe(lrSvg.edgeCount);
    expect(embeddedLr.svg).toContain('#f8fafc');
    expect(embeddedLr.svg).toContain('Start');
    expect(embeddedLr.svg).toContain('Ziel');

    const embeddedEmpty = dummyWindow.__CF_RENDER_STRUCTURE_MERMAID__!('   ', 'dark');
    expect(embeddedEmpty.svg).toBe('');
    expect(embeddedEmpty.nodeCount).toBe(0);
    expect(embeddedEmpty.error).toBeTruthy();
  });

  it('embeds editable offline structureView (auto + manual + Reset + live renderer) in Callflow.html and offline seeds', async () => {
    const mod = makeModule(
      'HTML_Struct_Entry',
      `
SECTION Start
  QUEUE TO SKILLSET Helpdesk_Q
`
    );
    const ws = buildScriptWorkspace([mod], { customStructureDirection: 'LR' });
    const manualMermaid = 'flowchart LR\n    E1["Manueller Einstieg"] --> Q1["Helpdesk_Q"]';
    const structureView = buildAvayaStructureViewPayload(ws, {
      direction: 'LR',
      customMermaidOverride: manualMermaid,
    });
    expect(structureView.direction).toBe('LR');
    expect(structureView.autoMermaid).toContain('flowchart LR');

    const detailMermaid = buildScriptDetailMermaid(ws, mod.scriptNumber);
    const detailGraph = parseCallflowGraph(detailMermaid);

    const html = generateInteractiveCallflowHtml(
      'Struktur Test',
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      detailGraph,
      'dark',
      {
        analysis: {
          openIssues: [],
          healthFindings: [],
          scheduleRows: [],
          registry: {
            skillsets: [],
            announcements: [],
            variables: [],
            crossRefs: [],
            parametersByScript: {},
          },
          routingMatrixRows: [],
          structureView,
        },
      }
    );

    expect(html).toContain('id="btn-open-structure"');
    expect(html).toContain('id="structure-modal-overlay"');
    expect(html).toContain('id="structure-mermaid-editor"');
    expect(html).toContain('id="btn-structure-reset"');
    expect(html).toContain('window.__CF_RENDER_STRUCTURE_MERMAID__');
    expect(html).toContain('Manueller Einstieg');
    expect(html).toContain('Helpdesk_Q');
    expect(html).toContain('flowchart LR');

    // Offline-App recovery seed round-trip preserves avayaStructureMermaid and avayaStructureDirection
    const seedPayload = {
      diagramTitle: 'Offline Seed Struktur',
      code: 'flowchart TD\n  A --> B',
      scriptWorkspace: ws,
      savedDiagrams: [],
      avayaStructureMermaid: manualMermaid,
      avayaStructureDirection: 'LR' as const,
    };
    const jsonFile = new File([JSON.stringify(seedPayload)], 'Backup.json', {
      type: 'application/json',
    });
    const parsedJson = await extractSeedFromRecoveryFile(jsonFile);
    expect(parsedJson?.avayaStructureMermaid).toBe(manualMermaid);
    expect(parsedJson?.avayaStructureDirection).toBe('LR');

    const htmlSnapshot = `<!doctype html><html><head><script id="mermaid-offline-seed">window.__MERMAID_OFFLINE_SEED__ = ${JSON.stringify(seedPayload)};</script></head><body></body></html>`;
    const htmlFile = new File([htmlSnapshot], 'Studio_Offline.html', { type: 'text/html' });
    const parsedHtml = await extractSeedFromRecoveryFile(htmlFile);
    expect(parsedHtml?.avayaStructureMermaid).toBe(manualMermaid);
    expect(parsedHtml?.avayaStructureDirection).toBe('LR');
  });

  it('hydrates structure override/direction from offline seeds and clears stale cache when incoming project has no override', () => {
    const mod = makeModule(
      'Hydrate_Entry',
      `
SECTION Start
  QUEUE TO SKILLSET Hydrate_Q
`
    );
    const wsClean = buildScriptWorkspace([mod]);
    const store = new Map<string, string>();
    const fakeLocalStorage = {
      get length() {
        return store.size;
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null,
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    };

    try {
      // Seed 1: carries override & LR direction
      vi.stubGlobal('window', {
        localStorage: fakeLocalStorage,
        __MERMAID_OFFLINE_SEED__: {
          seedId: 'seed_with_override',
          exportedAt: '2026-12-01T00:00:00.000Z',
          initialShellView: 'studio' as const,
          diagramTitle: 'Seed Mit Override',
          code: '',
          themeConfig: DEFAULT_THEME_CONFIG,
          smartColorMode: 'semantic' as const,
          canvasSurface: 'dark' as const,
          workspaceMode: 'guided' as const,
          scriptWorkspace: wsClean,
          savedDiagrams: [],
          avayaStructureMermaid: 'flowchart LR\n  A --> B',
          avayaStructureDirection: 'LR' as const,
        },
      });
      hydrateOfflineWorkspaceSeed();
      expect(readStudioStorage(STUDIO_STORAGE_KEYS.AVAYA_STRUCTURE_MERMAID)).toBe(
        'flowchart LR\n  A --> B'
      );
      expect(readStudioStorage(STUDIO_STORAGE_KEYS.AVAYA_STRUCTURE_DIRECTION)).toBe('LR');

      // Seed 2: different project with incomingHasData=true and NO structure override -> clears stale override & resets direction to TD
      vi.stubGlobal('window', {
        localStorage: fakeLocalStorage,
        __MERMAID_OFFLINE_SEED__: {
          seedId: 'seed_without_override',
          exportedAt: '2026-12-01T00:05:00.000Z',
          initialShellView: 'studio' as const,
          diagramTitle: 'Seed Ohne Override',
          code: '',
          themeConfig: DEFAULT_THEME_CONFIG,
          smartColorMode: 'semantic' as const,
          canvasSurface: 'dark' as const,
          workspaceMode: 'guided' as const,
          scriptWorkspace: wsClean,
          savedDiagrams: [],
        },
      });
      hydrateOfflineWorkspaceSeed();
      expect(readStudioStorage(STUDIO_STORAGE_KEYS.AVAYA_STRUCTURE_MERMAID)).toBe('');
      expect(readStudioStorage(STUDIO_STORAGE_KEYS.AVAYA_STRUCTURE_DIRECTION)).toBe('TD');
    } finally {
      writeStudioStorage(STUDIO_STORAGE_KEYS.AVAYA_STRUCTURE_MERMAID, '');
      writeStudioStorage(STUDIO_STORAGE_KEYS.AVAYA_STRUCTURE_DIRECTION, 'TD');
      writeStudioStorage(STUDIO_STORAGE_KEYS.APPLIED_OFFLINE_SEED_ID, '');
      vi.unstubAllGlobals();
    }
  });
});
