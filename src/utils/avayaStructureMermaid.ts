/**
 * Offline Avaya AACC OCL -> Mermaid Strukturansicht (Organigramm / Fachliche Übersicht)
 *
 * Erzeugt deterministisch und 100 % offline aus dem bestehenden `ScriptWorkspace`
 * eine lesbare 4-Ebenen-Mermaid-Strukturansicht:
 *   - Ebene 1: Hauptskripte / Einstiege
 *   - Ebene 2: Menüs / DTMF- & fachliche Zweige
 *   - Ebene 3: Subskripte & Queue-/Skillset-Ziele
 *   - Ebene 4: Sonderpfade (Feiertag, Nacht/Zeiten, Notfall, Callback, Voicemail) & Externe Systeme
 *
 * Erfindet keine fehlende Fachsemantik: wenn keine Organisations-/Markennamen im Skript
 * vorliegen, werden ehrlich die technischen Skript-, Menü-, Queue- und Systemnamen genutzt.
 */
import { ScriptModule, ScriptWorkspace } from '../types/mermaidStudio';
import { canonicalScriptMatchKey } from './scriptCallflowParser';

export type AvayaStructureDirection = 'TD' | 'LR';

export interface AvayaStructureMermaidStats {
  entryCount: number;
  menuCount: number;
  subscriptCount: number;
  queueCount: number;
  specialCount: number;
  externalCount: number;
  edgeCount: number;
  truncatedNodeCount: number;
}

export interface AvayaStructureMermaidResult {
  mermaid: string;
  direction: AvayaStructureDirection;
  stats: AvayaStructureMermaidStats;
}

export interface AvayaStructureViewPayload {
  autoMermaid: string;
  currentMermaid: string;
  isManuallyEdited: boolean;
  direction: AvayaStructureDirection;
  generatedAt: string;
  stats: AvayaStructureMermaidStats;
}

export interface BuildAvayaStructureOptions {
  direction?: AvayaStructureDirection;
  maxNodesPerLayer?: number;
}

interface StructureNodeDef {
  id: string;
  label: string;
  shape: 'stadium' | 'diamond' | 'subroutine' | 'cylinder' | 'rect';
  cssClass: 'lvlEntry' | 'lvlMenu' | 'lvlSub' | 'lvlQueue' | 'lvlSpecial' | 'lvlExternal';
  layer: 1 | 2 | 3 | 4;
}

interface StructureEdgeDef {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

const DEFAULT_MAX_NODES_PER_LAYER = 28;

function sanitizeStructureLabel(raw: string, maxLen = 48): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/["'`]/g, '')
    .replace(/[[\]{}()|<>]/g, ' ')
    .replace(/;/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Unbenannt';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trim()}…` : cleaned;
}

function toSafeNodeId(prefix: string, rawKey: string): string {
  const norm = String(rawKey || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  let hash = 2166136261;
  for (let i = 0; i < rawKey.length; i++) {
    hash ^= rawKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36).slice(0, 5);
  return `${prefix}_${norm || 'N'}_${suffix}`;
}

function formatModuleDisplayTitle(mod: ScriptModule): string {
  const num = (mod.scriptNumber || '').trim();
  const name = (mod.scriptName || '').trim();
  const org = (mod.entryOrganizationName || '').trim();
  let base = num;
  if (name && name.toLowerCase() !== num.toLowerCase() && name.toLowerCase() !== `skript ${num.toLowerCase()}`) {
    base = name.toLowerCase().includes(num.toLowerCase()) ? name : `${num} · ${name}`;
  }
  if (org && !base.toLowerCase().includes(org.toLowerCase())) {
    base = `${base} (${org})`;
  }
  if (mod.entryDnisNumbers && mod.entryDnisNumbers.length > 0) {
    const dnis = mod.entryDnisNumbers.slice(0, 2).join(', ');
    const more = mod.entryDnisNumbers.length > 2 ? ` +${mod.entryDnisNumbers.length - 2}` : '';
    return `${sanitizeStructureLabel(base, 40)}<br/>DNIS: ${sanitizeStructureLabel(`${dnis}${more}`, 28)}`;
  }
  return sanitizeStructureLabel(base, 46);
}

function extractRawQueuesFromOcl(rawText: string): string[] {
  const found = new Set<string>();
  const lines = String(rawText || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('/*') || trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue;
    }
    const m = trimmed.match(/\bQUEUE\s+TO\s+(?:NETWORK\s+)?(?:SKILLSET|AGENT)\s+([A-Za-z0-9_.-]+(?:\s*,\s*[A-Za-z0-9_.-]+)*)/i);
    if (m && m[1]) {
      for (const part of m[1].split(',')) {
        const clean = part.trim().replace(/^["']|["']$/g, '');
        if (clean && clean !== '-1' && clean !== '0') found.add(clean);
      }
    }
  }
  return Array.from(found);
}

function extractRawSubscriptsFromOcl(rawText: string): string[] {
  const found = new Set<string>();
  const lines = String(rawText || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('/*') || trimmed.startsWith('//') || trimmed.startsWith('*')) {
      continue;
    }
    const m = trimmed.match(/\bEXECUTE\s+([A-Za-z0-9_.-]+)/i);
    if (m && m[1]) {
      const clean = m[1].trim().replace(/^["']|["']$/g, '');
      if (clean && !/^(?:IF|THEN|ELSE|END)$/i.test(clean)) {
        found.add(clean);
      }
    }
  }
  return Array.from(found);
}

interface DetectedSpecialPath {
  category: 'Feiertag' | 'Nacht / Zeiten' | 'Notfall' | 'Callback' | 'Voicemail';
  detail: string;
}

function detectSpecialPathsForModule(mod: ScriptModule): DetectedSpecialPath[] {
  const found = new Map<string, DetectedSpecialPath>();
  const add = (category: DetectedSpecialPath['category'], detail: string) => {
    const cleanDetail = sanitizeStructureLabel(detail, 34);
    const key = `${category}|${cleanDetail.toLowerCase()}`;
    if (!found.has(key)) {
      found.set(key, { category, detail: cleanDetail });
    }
  };

  for (const rule of mod.rules || []) {
    const text = [
      rule.stepName,
      rule.condition,
      rule.schedule,
      rule.holiday,
      rule.announcement,
      rule.rawLine,
    ]
      .filter(Boolean)
      .join(' ');

    if (rule.holiday || /(feiertag|holiday|sonderfeiertag)/i.test(text)) {
      add('Feiertag', rule.holiday || rule.stepName || 'Feiertags-Prüfung');
    }
    if (
      rule.schedule ||
      /(nacht|night|sondzeit|geschlossen|closed|outside.?hours|time\s+of\s+day)/i.test(text)
    ) {
      add('Nacht / Zeiten', rule.schedule || rule.stepName || 'Zeit- / Nachtschaltung');
    }
    if (/(notfall|emergency|stoerung|störung|havarie|crisis)/i.test(text)) {
      add('Notfall', rule.stepName || rule.condition || 'Notfall-Schaltung');
    }
    if (/(offer\s+callback|callback|rueckruf|rückruf)/i.test(text)) {
      add('Callback', rule.queueTarget || rule.stepName || 'Callback-Angebot');
    }
    if (/(voicemail|mailbox|anrufbeantworter|voice\s*mail|\bab_[a-z0-9_]+)/i.test(text)) {
      add('Voicemail', rule.announcement || rule.stepName || 'Voicemail / AB');
    }
  }

  // Lightweight rawText fallback for scripts where rules didn't capture a special command
  const raw = mod.rawText || '';
  if (raw) {
    if (/(OFFER\s+CALLBACK)/i.test(raw) && !Array.from(found.values()).some((x) => x.category === 'Callback')) {
      const m = raw.match(/OFFER\s+CALLBACK\s+([A-Za-z0-9_.-]+)/i);
      add('Callback', m?.[1] || 'OFFER CALLBACK');
    }
    if (/(HOLIDAY|FEIERTAG)/i.test(raw) && !Array.from(found.values()).some((x) => x.category === 'Feiertag')) {
      add('Feiertag', 'Feiertags-Regel');
    }
    if (/(NOTFALL|EMERGENCY|STOERUNG|STÖRUNG)/i.test(raw) && !Array.from(found.values()).some((x) => x.category === 'Notfall')) {
      add('Notfall', 'Notfall-Pfad');
    }
    if (/(VOICEMAIL|MAILBOX|ANRUFBEANTWORTER)/i.test(raw) && !Array.from(found.values()).some((x) => x.category === 'Voicemail')) {
      add('Voicemail', 'Voicemail-Pfad');
    }
    if (
      (/\bTIME\s+OF\s+DAY\b/i.test(raw) || /SONDZEIT/i.test(mod.scriptName || '')) &&
      !Array.from(found.values()).some((x) => x.category === 'Nacht / Zeiten')
    ) {
      add('Nacht / Zeiten', mod.commentScheduleHint || 'Zeitprofil / Öffnungszeit');
    }
  }

  return Array.from(found.values());
}

interface DetectedExternalSystem {
  key: string;
  label: string;
  edgeLabel: string;
}

function detectExternalSystemsForModule(
  mod: ScriptModule,
  externalKeySet: Set<string>
): DetectedExternalSystem[] {
  const found = new Map<string, DetectedExternalSystem>();
  const add = (key: string, label: string, edgeLabel: string) => {
    const normKey = key.toLowerCase().trim();
    if (!normKey || found.has(normKey)) return;
    found.set(normKey, {
      key: normKey,
      label: sanitizeStructureLabel(label, 42),
      edgeLabel: sanitizeStructureLabel(edgeLabel, 24),
    });
  };

  for (const rule of mod.rules || []) {
    if (rule.externalIntegration) {
      const ext = rule.externalIntegration;
      const sysName = ext.isFlixcheck
        ? `Flixcheck (${ext.actionLabel || ext.action})`
        : `HDX / Host (${ext.actionLabel || ext.commandKind})`;
      add(`ext-api:${sysName}`, sysName, ext.channelLabel || 'API');
    } else if (rule.hdxAction) {
      add(`hdx:${rule.hdxAction}`, `HDX: ${rule.hdxAction}`, 'HDX');
    }

    if (
      rule.targetNumber &&
      (rule.isExternalRouteCall || externalKeySet.has(canonicalScriptMatchKey(rule.targetNumber)))
    ) {
      add(`ext-route:${rule.targetNumber}`, `Extern: ${rule.targetNumber}`, 'Route extern');
    }
  }

  const raw = mod.rawText || '';
  if (raw) {
    const hostMatches = raw.matchAll(/\b(?:SEND\s+REQUEST|SEND\s+INFO|GET\s+RESPONSE)\s+([A-Za-z0-9_.-]+)/gi);
    for (const m of hostMatches) {
      if (m[1]) {
        const needle = m[1].toLowerCase();
        const alreadyCovered = Array.from(found.values()).some(
          (item) => item.key.includes(needle) || item.label.toLowerCase().includes(needle)
        );
        if (!alreadyCovered) {
          add(`host:${m[1]}`, `Host / API: ${m[1]}`, 'Request');
        }
      }
    }
    if (/(ORACLE|ODBC|SQL_EXEC|DB_LOOKUP|HIST_|FLIXCHECK)/i.test(raw) && found.size === 0) {
      const m = raw.match(/(ORACLE|ODBC|SQL_EXEC|DB_LOOKUP|HIST_[A-Za-z0-9_]+|FLIXCHECK)/i);
      if (m?.[1]) {
        add(`db:${m[1]}`, `Datenbank / API: ${m[1]}`, 'Abfrage');
      }
    }
  }

  return Array.from(found.values());
}

function detectMenuBranchesForModule(mod: ScriptModule): Array<{
  key: string;
  label: string;
  edgeLabel: string;
  targets: Array<{ targetNumber: string; edgeLabel: string }>;
}> {
  const menus: Array<{
    key: string;
    label: string;
    edgeLabel: string;
    targets: Array<{ targetNumber: string; edgeLabel: string }>;
  }> = [];
  const seenKeys = new Set<string>();

  for (const rule of mod.rules || []) {
    const hasChoices = Array.isArray(rule.choices) && rule.choices.length > 0;
    const isDtmfRule =
      hasChoices ||
      /\b(collect\s+\d*\s*digits|dtmf|ivrmenu|men[uü]|auswahl|taste)\b/i.test(
        `${rule.stepName || ''} ${rule.rawLine || ''}`
      );
    if (!isDtmfRule) continue;

    const menuName =
      rule.stepName && !/^regel\s+\d+$/i.test(rule.stepName.trim())
        ? rule.stepName
        : rule.sectionName || `IVR-Menü (${mod.scriptNumber})`;
    const key = `${mod.scriptNumber}|menu|${menuName.toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const targets: Array<{ targetNumber: string; edgeLabel: string }> = [];
    if (hasChoices) {
      for (const ch of rule.choices) {
        if (!ch.targetNumber) continue;
        const chLabel = ch.label
          ? `Taste ${ch.choice}: ${ch.label}`
          : `Taste ${ch.choice}`;
        targets.push({
          targetNumber: ch.targetNumber,
          edgeLabel: sanitizeStructureLabel(chLabel, 24),
        });
      }
    } else if (rule.targetNumber) {
      targets.push({
        targetNumber: rule.targetNumber,
        edgeLabel: 'Auswahl',
      });
    }

    menus.push({
      key,
      label: sanitizeStructureLabel(menuName, 40),
      edgeLabel: hasChoices ? `Menü (${rule.choices.length} Opt.)` : 'DTMF / Menü',
      targets,
    });
  }

  // Fallback: detect COLLECT ... DIGITS directly in rawText if parser produced no choice rule
  if (menus.length === 0 && /\bCOLLECT\s+\d+\s+DIGITS\b/i.test(mod.rawText || '')) {
    const m = (mod.rawText || '').match(/\bCOLLECT\s+(\d+)\s+DIGITS(?:\s+INTO\s+([A-Za-z0-9_]+))?/i);
    const digits = m?.[1] || '';
    const targetVar = m?.[2] ? ` -> ${m[2]}` : '';
    menus.push({
      key: `${mod.scriptNumber}|collect|${digits}|${targetVar}`,
      label: sanitizeStructureLabel(`DTMF-Eingabe (${digits} Ziffern${targetVar})`, 40),
      edgeLabel: 'DTMF',
      targets: [],
    });
  }

  return menus;
}

function formatNodeDeclaration(node: StructureNodeDef): string {
  const lbl = node.label;
  switch (node.shape) {
    case 'stadium':
      return `${node.id}(["${lbl}"])`;
    case 'diamond':
      return `${node.id}{"${lbl}"}`;
    case 'subroutine':
      return `${node.id}[["${lbl}"]]`;
    case 'cylinder':
      return `${node.id}[("${lbl}")]`;
    default:
      return `${node.id}["${lbl}"]`;
  }
}

/**
 * Generates an honest, readable 4-layer Mermaid structure diagram from an Avaya ScriptWorkspace.
 */
export function buildAvayaStructureMermaid(
  workspace: ScriptWorkspace,
  options?: BuildAvayaStructureOptions
): AvayaStructureMermaidResult {
  const direction: AvayaStructureDirection = options?.direction === 'LR' ? 'LR' : 'TD';
  const maxPerLayer = Math.max(6, Math.min(80, options?.maxNodesPerLayer ?? DEFAULT_MAX_NODES_PER_LAYER));
  const modules = workspace?.modules || [];

  if (modules.length === 0) {
    return {
      mermaid: [
        `flowchart ${direction}`,
        '    Empty["Keine Avaya-Skripte geladen – Strukturansicht wird nach Skript-Import automatisch erzeugt"]',
      ].join('\n'),
      direction,
      stats: {
        entryCount: 0,
        menuCount: 0,
        subscriptCount: 0,
        queueCount: 0,
        specialCount: 0,
        externalCount: 0,
        edgeCount: 0,
        truncatedNodeCount: 0,
      },
    };
  }

  const externalKeySet = new Set((workspace.externalEndpoints || []).map(canonicalScriptMatchKey));
  const moduleByKey = new Map<string, ScriptModule>();
  modules.forEach((m) => {
    const k = canonicalScriptMatchKey(m.scriptNumber);
    if (k) moduleByKey.set(k, m);
    if (m.cdnAlias) {
      const ak = canonicalScriptMatchKey(m.cdnAlias);
      if (ak && !moduleByKey.has(ak)) moduleByKey.set(ak, m);
    }
  });

  // Compute incoming references between loaded modules to identify genuine Entry Points vs Subscripts
  const incomingKeys = new Set<string>();
  const outgoingTargetsByModKey = new Map<string, Array<{ targetKey: string; rawTarget: string; label?: string }>>();

  for (const mod of modules) {
    const srcKey = canonicalScriptMatchKey(mod.scriptNumber);
    const outList: Array<{ targetKey: string; rawTarget: string; label?: string }> = [];
    const seenOut = new Set<string>();

    const registerTarget = (rawTarget: string, label?: string) => {
      const clean = (rawTarget || '').trim();
      const tKey = canonicalScriptMatchKey(clean);
      if (!clean || !tKey || tKey === srcKey) return;
      if (externalKeySet.has(tKey)) return;
      if (moduleByKey.has(tKey)) incomingKeys.add(tKey);
      const dedup = `${tKey}|${label || ''}`;
      if (!seenOut.has(dedup)) {
        seenOut.add(dedup);
        outList.push({ targetKey: tKey, rawTarget: clean, label });
      }
    };

    for (const rule of mod.rules || []) {
      if (rule.targetNumber && !rule.isExternalRouteCall) {
        registerTarget(rule.targetNumber, rule.organizationName || rule.brandName || undefined);
      }
      for (const ch of rule.choices || []) {
        if (ch.targetNumber) {
          registerTarget(ch.targetNumber, ch.label ? `Taste ${ch.choice}: ${ch.label}` : `Taste ${ch.choice}`);
        }
      }
    }
    for (const outNum of mod.outgoingNumbers || []) {
      registerTarget(outNum);
    }
    for (const rawSub of extractRawSubscriptsFromOcl(mod.rawText || '')) {
      registerTarget(rawSub, 'EXECUTE');
    }
    for (const ml of workspace.manualLinks || []) {
      if (canonicalScriptMatchKey(ml.fromScriptNumber) === srcKey && ml.toTargetNumber) {
        registerTarget(ml.toTargetNumber, ml.label || 'Verknüpfung');
      }
    }

    outgoingTargetsByModKey.set(srcKey, outList);
  }

  const masterKey = workspace.masterScriptNumber
    ? canonicalScriptMatchKey(workspace.masterScriptNumber)
    : '';

  const entryModules: ScriptModule[] = [];
  const subModules: ScriptModule[] = [];

  for (const mod of modules) {
    const k = canonicalScriptMatchKey(mod.scriptNumber);
    const isExplicitEntry =
      Boolean(mod.isMaster) ||
      (masterKey !== '' && k === masterKey) ||
      Boolean(mod.entryDnisNumbers && mod.entryDnisNumbers.length > 0) ||
      !incomingKeys.has(k);
    if (isExplicitEntry) {
      entryModules.push(mod);
    } else {
      subModules.push(mod);
    }
  }
  if (entryModules.length === 0 && modules.length > 0) {
    entryModules.push(modules[0]);
  }

  const nodesById = new Map<string, StructureNodeDef>();
  const layerCounts: Record<1 | 2 | 3 | 4, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let truncatedNodeCount = 0;

  const addNode = (def: StructureNodeDef): string | null => {
    if (nodesById.has(def.id)) return def.id;
    if (layerCounts[def.layer] >= maxPerLayer) {
      truncatedNodeCount += 1;
      return null;
    }
    nodesById.set(def.id, def);
    layerCounts[def.layer] += 1;
    return def.id;
  };

  const edges: StructureEdgeDef[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (from: string | null, to: string | null, label?: string, dashed = false) => {
    if (!from || !to || from === to) return;
    if (!nodesById.has(from) || !nodesById.has(to)) return;
    const cleanLbl = label ? sanitizeStructureLabel(label, 24) : '';
    const k = `${from}->${to}|${cleanLbl}`;
    if (edgeKeys.has(k)) return;
    edgeKeys.add(k);
    edges.push({ from, to, ...(cleanLbl ? { label: cleanLbl } : {}), ...(dashed ? { dashed: true } : {}) });
  };

  const moduleNodeIdByKey = new Map<string, string>();

  // Ebene 1: Hauptskripte / Einstiege
  for (const mod of entryModules) {
    const k = canonicalScriptMatchKey(mod.scriptNumber);
    const id = toSafeNodeId('E', mod.scriptNumber);
    const created = addNode({
      id,
      label: `▶ ${formatModuleDisplayTitle(mod)}`,
      shape: 'stadium',
      cssClass: 'lvlEntry',
      layer: 1,
    });
    if (created) moduleNodeIdByKey.set(k, created);
  }

  // Ebene 3 (vorregistriert): bekannte Subskripte
  for (const mod of subModules) {
    const k = canonicalScriptMatchKey(mod.scriptNumber);
    const id = toSafeNodeId('SUB', mod.scriptNumber);
    const created = addNode({
      id,
      label: `Subskript: ${formatModuleDisplayTitle(mod)}`,
      shape: 'subroutine',
      cssClass: 'lvlSub',
      layer: 3,
    });
    if (created) moduleNodeIdByKey.set(k, created);
  }

  // Traversiere alle geladenen Module für Ebene 2 (Menüs), Ebene 3 (Subskripte & Queues) und Ebene 4 (Sonderpfade & Externe)
  for (const mod of modules) {
    const modKey = canonicalScriptMatchKey(mod.scriptNumber);
    const sourceNodeId = moduleNodeIdByKey.get(modKey) || null;
    if (!sourceNodeId) continue;

    // Ebene 2: Menüs / DTMF-Zweige
    const menus = detectMenuBranchesForModule(mod);
    const targetHandledByMenu = new Set<string>();
    for (const menu of menus) {
      const menuId = addNode({
        id: toSafeNodeId('M', menu.key),
        label: `◆ ${menu.label}`,
        shape: 'diamond',
        cssClass: 'lvlMenu',
        layer: 2,
      });
      if (!menuId) continue;
      addEdge(sourceNodeId, menuId, menu.edgeLabel);

      for (const mt of menu.targets) {
        const tKey = canonicalScriptMatchKey(mt.targetNumber);
        if (!tKey || externalKeySet.has(tKey)) continue;
        targetHandledByMenu.add(tKey);
        let targetId = moduleNodeIdByKey.get(tKey) || null;
        if (!targetId) {
          targetId = addNode({
            id: toSafeNodeId('SUB', mt.targetNumber),
            label: `Zielmodul: ${sanitizeStructureLabel(mt.targetNumber, 36)}`,
            shape: 'subroutine',
            cssClass: 'lvlSub',
            layer: 3,
          });
        }
        addEdge(menuId, targetId, mt.edgeLabel);
      }
    }

    // Ebene 3a: Direkte EXECUTE / Subskript-Aufrufe
    const outTargets = outgoingTargetsByModKey.get(modKey) || [];
    for (const ot of outTargets) {
      if (targetHandledByMenu.has(ot.targetKey)) continue;
      let targetId = moduleNodeIdByKey.get(ot.targetKey) || null;
      if (!targetId) {
        const matchedMod = moduleByKey.get(ot.targetKey);
        targetId = addNode({
          id: toSafeNodeId('SUB', matchedMod ? matchedMod.scriptNumber : ot.rawTarget),
          label: matchedMod
            ? `Subskript: ${formatModuleDisplayTitle(matchedMod)}`
            : `Subskript: ${sanitizeStructureLabel(ot.rawTarget, 36)}`,
          shape: 'subroutine',
          cssClass: 'lvlSub',
          layer: 3,
        });
        if (targetId && matchedMod) {
          moduleNodeIdByKey.set(ot.targetKey, targetId);
        }
      }
      addEdge(sourceNodeId, targetId, ot.label || 'EXECUTE');
    }

    // Ebene 3b: Queue-/Skillset-Ziele
    const queueNames = new Set<string>();
    for (const rule of mod.rules || []) {
      if (rule.queueTarget && rule.queueTarget.trim()) {
        for (const q of rule.queueTarget.split(',')) {
          const clean = q.trim();
          if (clean && clean !== '-1' && clean !== '0') queueNames.add(clean);
        }
      }
    }
    for (const rawQ of extractRawQueuesFromOcl(mod.rawText || '')) {
      queueNames.add(rawQ);
    }
    for (const qName of queueNames) {
      const qId = addNode({
        id: toSafeNodeId('Q', qName.toLowerCase()),
        label: `Queue: ${sanitizeStructureLabel(qName, 36)}`,
        shape: 'cylinder',
        cssClass: 'lvlQueue',
        layer: 3,
      });
      addEdge(sourceNodeId, qId, 'Queue');
    }

    // Ebene 4a: Sonderlogik (Feiertag / Nacht / Notfall / Callback / Voicemail)
    const specials = detectSpecialPathsForModule(mod);
    for (const sp of specials) {
      const spId = addNode({
        id: toSafeNodeId('SP', `${sp.category}|${sp.detail.toLowerCase()}`),
        label: `${sp.category}: ${sp.detail}`,
        shape: 'rect',
        cssClass: 'lvlSpecial',
        layer: 4,
      });
      addEdge(sourceNodeId, spId, sp.category, true);
    }

    // Ebene 4b: Externe Integrationen / externe Routing-Ziele
    const externals = detectExternalSystemsForModule(mod, externalKeySet);
    for (const ext of externals) {
      const extId = addNode({
        id: toSafeNodeId('EXT', ext.key),
        label: ext.label,
        shape: 'cylinder',
        cssClass: 'lvlExternal',
        layer: 4,
      });
      addEdge(sourceNodeId, extId, ext.edgeLabel, true);
    }
  }

  const layer1Nodes = Array.from(nodesById.values()).filter((n) => n.layer === 1);
  const layer2Nodes = Array.from(nodesById.values()).filter((n) => n.layer === 2);
  const layer3Nodes = Array.from(nodesById.values()).filter((n) => n.layer === 3);
  const layer4Nodes = Array.from(nodesById.values()).filter((n) => n.layer === 4);

  const lines: string[] = [
    `flowchart ${direction}`,
    '    %% Automatisch erzeugt aus der geladenen Avaya AACC OCL-Logik (offline editierbar)',
  ];

  const emitSubgraph = (id: string, title: string, nodes: StructureNodeDef[]) => {
    if (nodes.length === 0) return;
    lines.push(`    subgraph ${id}["${title}"]`);
    for (const n of nodes) {
      lines.push(`        ${formatNodeDeclaration(n)}`);
    }
    lines.push('    end');
  };

  emitSubgraph('E1_Entries', 'Ebene 1: Hauptskripte & Einstiege', layer1Nodes);
  emitSubgraph('E2_Menus', 'Ebene 2: Menüs & DTMF-Zweige', layer2Nodes);
  emitSubgraph('E3_Targets', 'Ebene 3: Subskripte & Queues / Skillsets', layer3Nodes);
  emitSubgraph('E4_Special', 'Ebene 4: Sonderpfade & Externe Systeme', layer4Nodes);

  if (edges.length > 0) {
    lines.push('');
    for (const edge of edges) {
      const arrow = edge.dashed ? '-.->' : '-->';
      if (edge.label) {
        lines.push(`    ${edge.from} ${arrow}|"${edge.label}"| ${edge.to}`);
      } else {
        lines.push(`    ${edge.from} ${arrow} ${edge.to}`);
      }
    }
  }

  lines.push('');
  lines.push('    classDef lvlEntry fill:#1e3a8a,stroke:#60a5fa,stroke-width:2px,color:#f8fafc');
  lines.push('    classDef lvlMenu fill:#78350f,stroke:#f59e0b,stroke-width:2px,color:#fef3c7');
  lines.push('    classDef lvlSub fill:#312e81,stroke:#818cf8,stroke-width:1.5px,color:#e0e7ff');
  lines.push('    classDef lvlQueue fill:#064e3b,stroke:#34d399,stroke-width:2px,color:#ecfdf5');
  lines.push('    classDef lvlSpecial fill:#7c2d12,stroke:#fb923c,stroke-width:1.5px,color:#ffedd5');
  lines.push('    classDef lvlExternal fill:#334155,stroke:#94a3b8,stroke-width:1.5px,color:#f1f5f9');

  const byClass = new Map<string, string[]>();
  for (const n of nodesById.values()) {
    const arr = byClass.get(n.cssClass) || [];
    arr.push(n.id);
    byClass.set(n.cssClass, arr);
  }
  for (const [cls, ids] of byClass.entries()) {
    if (ids.length > 0) {
      lines.push(`    class ${ids.join(',')} ${cls}`);
    }
  }

  const stats: AvayaStructureMermaidStats = {
    entryCount: layer1Nodes.length,
    menuCount: layer2Nodes.length,
    subscriptCount: layer3Nodes.filter((n) => n.cssClass === 'lvlSub').length,
    queueCount: layer3Nodes.filter((n) => n.cssClass === 'lvlQueue').length,
    specialCount: layer4Nodes.filter((n) => n.cssClass === 'lvlSpecial').length,
    externalCount: layer4Nodes.filter((n) => n.cssClass === 'lvlExternal').length,
    edgeCount: edges.length,
    truncatedNodeCount,
  };

  return {
    mermaid: lines.join('\n'),
    direction,
    stats,
  };
}

/**
 * Resolves the complete structure view payload combining auto-generated Mermaid with any
 * persisted manual override (stored on ScriptWorkspace or Studio localStorage).
 */
export function buildAvayaStructureViewPayload(
  workspace: ScriptWorkspace,
  options?: {
    direction?: AvayaStructureDirection;
    customMermaidOverride?: string | null;
    generatedAt?: string;
  }
): AvayaStructureViewPayload {
  const resolvedDirection: AvayaStructureDirection =
    options?.direction ?? workspace.customStructureDirection ?? 'TD';
  const auto = buildAvayaStructureMermaid(workspace, { direction: resolvedDirection });
  const rawOverride =
    options?.customMermaidOverride !== undefined
      ? options.customMermaidOverride
      : workspace.customStructureMermaid;
  const trimmedOverride = typeof rawOverride === 'string' ? rawOverride.trim() : '';
  const isManuallyEdited =
    trimmedOverride.length > 0 && trimmedOverride !== auto.mermaid.trim();

  return {
    autoMermaid: auto.mermaid,
    currentMermaid: isManuallyEdited ? rawOverride! : auto.mermaid,
    isManuallyEdited,
    direction: auto.direction,
    generatedAt: options?.generatedAt || new Date().toISOString(),
    stats: auto.stats,
  };
}

// ============================================================================
// ZERO-DEPENDENCY OFFLINE MERMAID FLOWCHART SVG RENDERER
// (Used as Studio fallback & mirrored in exported Callflow.html for 100% offline live preview)
// ============================================================================

interface ParsedOfflineNode {
  id: string;
  label: string;
  shape: 'stadium' | 'diamond' | 'subroutine' | 'cylinder' | 'rect';
  cssClass: string;
  subgraphId?: string;
}

interface ParsedOfflineEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseNodeToken(token: string): {
  id: string;
  label?: string;
  shape?: ParsedOfflineNode['shape'];
  inlineClass?: string;
} | null {
  const trimmed = token.trim().replace(/;$/, '').trim();
  if (!trimmed) return null;
  const classSplit = trimmed.split(':::');
  const inlineClass = classSplit.length > 1 ? classSplit[1].trim() : undefined;
  const body = classSplit[0].trim();

  const patterns: Array<{ re: RegExp; shape: ParsedOfflineNode['shape'] }> = [
    { re: /^([A-Za-z0-9_.-]+)\(\["?([\s\S]*?)"?\]\)$/, shape: 'stadium' },
    { re: /^([A-Za-z0-9_.-]+)\[\("?([\s\S]*?)"?\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_.-]+)\[\["?([\s\S]*?)"?\]\]$/, shape: 'subroutine' },
    { re: /^([A-Za-z0-9_.-]+)\{"?([\s\S]*?)"?\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.-]+)\["?([\s\S]*?)"?\]$/, shape: 'rect' },
    { re: /^([A-Za-z0-9_.-]+)\("?([\s\S]*?)"?\)$/, shape: 'stadium' },
  ];

  for (const p of patterns) {
    const m = body.match(p.re);
    if (m) {
      return { id: m[1], label: m[2].trim(), shape: p.shape, inlineClass };
    }
  }
  const plain = body.match(/^([A-Za-z0-9_.-]+)$/);
  if (plain) {
    return { id: plain[1], inlineClass };
  }
  return null;
}

export function renderStructureMermaidToSvgOffline(
  mermaidCode: string,
  surface: 'dark' | 'light' = 'dark'
): { svg: string; nodeCount: number; edgeCount: number; error: string | null } {
  const src = String(mermaidCode || '').trim();
  if (!src) {
    return { svg: '', nodeCount: 0, edgeCount: 0, error: 'Mermaid-Text ist leer.' };
  }

  let direction: AvayaStructureDirection = 'TD';
  const nodes = new Map<string, ParsedOfflineNode>();
  const edges: ParsedOfflineEdge[] = [];
  const classStyles = new Map<string, { fill?: string; stroke?: string; color?: string }>();
  const subgraphStack: string[] = [];
  const subgraphTitles = new Map<string, string>();
  const subgraphOrder: string[] = [];

  const ensureNode = (
    tok: { id: string; label?: string; shape?: ParsedOfflineNode['shape']; inlineClass?: string },
    sg?: string
  ) => {
    const existing = nodes.get(tok.id);
    if (!existing) {
      nodes.set(tok.id, {
        id: tok.id,
        label: tok.label || tok.id,
        shape: tok.shape || 'rect',
        cssClass: tok.inlineClass || '',
        subgraphId: sg,
      });
    } else {
      if (tok.label) existing.label = tok.label;
      if (tok.shape) existing.shape = tok.shape;
      if (tok.inlineClass) existing.cssClass = tok.inlineClass;
      if (!existing.subgraphId && sg) existing.subgraphId = sg;
    }
  };

  const lines = src.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;

    const dirMatch = line.match(/^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i);
    if (dirMatch) {
      direction = dirMatch[1].toUpperCase() === 'LR' || dirMatch[1].toUpperCase() === 'RL' ? 'LR' : 'TD';
      continue;
    }

    const sgMatch = line.match(/^subgraph\s+([A-Za-z0-9_.-]+)(?:\s*\["?([^"\]]*)"?\]|\s+(.+))?$/i);
    if (sgMatch) {
      const sgId = sgMatch[1];
      const sgTitle = (sgMatch[2] || sgMatch[3] || sgId).trim();
      subgraphStack.push(sgId);
      if (!subgraphTitles.has(sgId)) {
        subgraphTitles.set(sgId, sgTitle);
        subgraphOrder.push(sgId);
      }
      continue;
    }
    if (/^end\b/i.test(line)) {
      subgraphStack.pop();
      continue;
    }

    const classDefMatch = line.match(/^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/i);
    if (classDefMatch) {
      const clsName = classDefMatch[1];
      const styleObj: { fill?: string; stroke?: string; color?: string } = {};
      for (const pair of classDefMatch[2].split(',')) {
        const [k, v] = pair.split(':').map((s) => s.trim());
        if (k === 'fill' && v) styleObj.fill = v;
        if (k === 'stroke' && v) styleObj.stroke = v;
        if (k === 'color' && v) styleObj.color = v;
      }
      classStyles.set(clsName, styleObj);
      continue;
    }

    const classAssignMatch = line.match(/^class\s+([A-Za-z0-9_,.\s-]+?)\s+([A-Za-z0-9_-]+)\s*;?$/i);
    if (classAssignMatch) {
      const ids = classAssignMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
      const cls = classAssignMatch[2].trim();
      for (const id of ids) {
        const n = nodes.get(id);
        if (n) n.cssClass = cls;
      }
      continue;
    }

    // Edge syntax: A -->|label| B, A -.->|label| B, A ==> B, A -- label --> B
    const edgePipeMatch = line.match(/^(.+?)\s+(-->|-\.->|==>)(?:\|"?([^"|]*)"?\|)?\s+(.+)$/);
    const edgeInlineMatch = !edgePipeMatch
      ? line.match(/^(.+?)\s+--\s+"?([^"-]+?)"?\s+(-->|-\.->)\s+(.+)$/)
      : null;

    if (edgePipeMatch || edgeInlineMatch) {
      const leftStr = edgePipeMatch ? edgePipeMatch[1] : edgeInlineMatch![1];
      const arrow = edgePipeMatch ? edgePipeMatch[2] : edgeInlineMatch![3];
      const label = (edgePipeMatch ? edgePipeMatch[3] : edgeInlineMatch![2]) || '';
      const rightStr = edgePipeMatch ? edgePipeMatch[4] : edgeInlineMatch![4];

      const leftTok = parseNodeToken(leftStr);
      const rightTok = parseNodeToken(rightStr);
      if (leftTok && rightTok) {
        const curSg = subgraphStack[subgraphStack.length - 1];
        ensureNode(leftTok, curSg);
        ensureNode(rightTok, curSg);
        edges.push({
          from: leftTok.id,
          to: rightTok.id,
          label: label.trim(),
          dashed: arrow.includes('.'),
        });
        continue;
      }
    }

    const singleTok = parseNodeToken(line);
    if (singleTok) {
      ensureNode(singleTok, subgraphStack[subgraphStack.length - 1]);
    }
  }

  if (nodes.size === 0) {
    return {
      svg: '',
      nodeCount: 0,
      edgeCount: 0,
      error: 'Keine gültigen Flowchart-Knoten erkannt (z. B. `flowchart TD` mit `A["Start"] --> B["Ziel"]`).',
    };
  }

  // Assign topological ranks (subgraph order wins if subgraphs present, else longest-path BFS)
  const rankById = new Map<string, number>();
  const sgRankMap = new Map<string, number>();
  subgraphOrder.forEach((sgId, idx) => sgRankMap.set(sgId, idx));

  if (subgraphOrder.length > 0) {
    for (const n of nodes.values()) {
      rankById.set(n.id, n.subgraphId && sgRankMap.has(n.subgraphId) ? sgRankMap.get(n.subgraphId)! : subgraphOrder.length);
    }
  } else {
    const inDeg = new Map<string, number>();
    const outAdj = new Map<string, string[]>();
    for (const id of nodes.keys()) {
      inDeg.set(id, 0);
      outAdj.set(id, []);
    }
    for (const e of edges) {
      if (e.from !== e.to && nodes.has(e.from) && nodes.has(e.to)) {
        outAdj.get(e.from)!.push(e.to);
        inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
      }
    }
    const queue: string[] = [];
    for (const [id, deg] of inDeg.entries()) {
      if (deg === 0) {
        rankById.set(id, 0);
        queue.push(id);
      }
    }
    if (queue.length === 0) {
      const firstId = nodes.keys().next().value as string;
      rankById.set(firstId, 0);
      queue.push(firstId);
    }
    let guard = 0;
    while (queue.length > 0 && guard < 5000) {
      guard += 1;
      const cur = queue.shift()!;
      const curRank = rankById.get(cur) || 0;
      for (const nxt of outAdj.get(cur) || []) {
        const nextRank = Math.min(20, curRank + 1);
        if ((rankById.get(nxt) ?? -1) < nextRank) {
          rankById.set(nxt, nextRank);
          queue.push(nxt);
        }
      }
    }
    for (const id of nodes.keys()) {
      if (!rankById.has(id)) rankById.set(id, 0);
    }
  }

  const rankGroups = new Map<number, ParsedOfflineNode[]>();
  for (const n of nodes.values()) {
    const r = rankById.get(n.id) || 0;
    const list = rankGroups.get(r) || [];
    list.push(n);
    rankGroups.set(r, list);
  }
  const sortedRanks = Array.from(rankGroups.keys()).sort((a, b) => a - b);

  const nodeW = 200;
  const nodeH = 54;
  const gapX = direction === 'TD' ? 28 : 88;
  const gapY = direction === 'TD' ? 88 : 24;
  const pad = 42;

  const coords = new Map<string, { x: number; y: number; w: number; h: number }>();
  let totalW = 640;
  let totalH = 360;

  if (direction === 'TD') {
    const maxRowCount = Math.max(1, ...sortedRanks.map((r) => rankGroups.get(r)!.length));
    totalW = Math.max(640, pad * 2 + maxRowCount * nodeW + Math.max(0, maxRowCount - 1) * gapX);
    let curY = pad + (subgraphOrder.length > 0 ? 18 : 0);
    for (const r of sortedRanks) {
      const row = rankGroups.get(r)!;
      const rowW = row.length * nodeW + Math.max(0, row.length - 1) * gapX;
      let curX = (totalW - rowW) / 2;
      for (const n of row) {
        coords.set(n.id, { x: curX, y: curY, w: nodeW, h: nodeH });
        curX += nodeW + gapX;
      }
      curY += nodeH + gapY;
    }
    totalH = Math.max(320, curY - gapY + pad);
  } else {
    const maxColCount = Math.max(1, ...sortedRanks.map((r) => rankGroups.get(r)!.length));
    totalH = Math.max(360, pad * 2 + maxColCount * nodeH + Math.max(0, maxColCount - 1) * gapY);
    let curX = pad;
    for (const r of sortedRanks) {
      const col = rankGroups.get(r)!;
      const colH = col.length * nodeH + Math.max(0, col.length - 1) * gapY;
      let curY = (totalH - colH) / 2;
      for (const n of col) {
        coords.set(n.id, { x: curX, y: curY, w: nodeW, h: nodeH });
        curY += nodeH + gapY;
      }
      curX += nodeW + gapX;
    }
    totalW = Math.max(640, curX - gapX + pad);
  }

  const isDark = surface === 'dark';
  const bg = isDark ? '#0f172a' : '#f8fafc';
  const defaultFill = isDark ? '#1e293b' : '#ffffff';
  const defaultStroke = isDark ? '#64748b' : '#94a3b8';
  const defaultText = isDark ? '#f1f5f9' : '#0f172a';
  const edgeStroke = isDark ? '#94a3b8' : '#475569';
  const edgeLabelBg = isDark ? '#0f172a' : '#ffffff';
  const sgBg = isDark ? 'rgba(30,41,59,0.45)' : 'rgba(226,232,240,0.55)';
  const sgStroke = isDark ? '#334155' : '#cbd5e1';
  const sgTitleColor = isDark ? '#94a3b8' : '#475569';

  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(totalW)}" height="${Math.round(totalH)}" viewBox="0 0 ${Math.round(totalW)} ${Math.round(totalH)}" style="background:${bg};font-family:Inter,system-ui,-apple-system,sans-serif;">`,
    `<defs><marker id="struct-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${edgeStroke}" /></marker></defs>`,
  ];

  // Subgraph boxes
  for (const sgId of subgraphOrder) {
    const members = Array.from(nodes.values()).filter((n) => n.subgraphId === sgId);
    if (members.length === 0) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const m of members) {
      const c = coords.get(m.id);
      if (!c) continue;
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + c.w);
      maxY = Math.max(maxY, c.y + c.h);
    }
    if (!Number.isFinite(minX)) continue;
    const bx = minX - 16;
    const by = minY - 26;
    const bw = maxX - minX + 32;
    const bh = maxY - minY + 40;
    svgParts.push(
      `<g class="struct-subgraph"><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="10" fill="${sgBg}" stroke="${sgStroke}" stroke-dasharray="4 3" /><text x="${bx + 10}" y="${by + 16}" font-size="11" font-weight="700" fill="${sgTitleColor}">${escapeXml(subgraphTitles.get(sgId) || sgId)}</text></g>`
    );
  }

  // Edges
  for (const e of edges) {
    const a = coords.get(e.from);
    const b = coords.get(e.to);
    if (!a || !b) continue;
    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    let d: string;
    if (direction === 'TD') {
      x1 = a.x + a.w / 2;
      y1 = a.y + a.h;
      x2 = b.x + b.w / 2;
      y2 = b.y;
      const midY = (y1 + y2) / 2;
      d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
    } else {
      x1 = a.x + a.w;
      y1 = a.y + a.h / 2;
      x2 = b.x;
      y2 = b.y + b.h / 2;
      const midX = (x1 + x2) / 2;
      d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
    }
    const dashAttr = e.dashed ? ' stroke-dasharray="5 4"' : '';
    svgParts.push(
      `<path d="${d}" fill="none" stroke="${edgeStroke}" stroke-width="1.6"${dashAttr} marker-end="url(#struct-arrow)" />`
    );
    if (e.label) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const lbl = e.label.length > 26 ? `${e.label.slice(0, 25)}…` : e.label;
      const lw = Math.max(34, lbl.length * 6.2 + 12);
      svgParts.push(
        `<rect x="${mx - lw / 2}" y="${my - 9}" width="${lw}" height="18" rx="4" fill="${edgeLabelBg}" stroke="${sgStroke}" stroke-width="0.8" /><text x="${mx}" y="${my + 3.5}" text-anchor="middle" font-size="10" fill="${defaultText}">${escapeXml(lbl)}</text>`
      );
    }
  }

  // Nodes
  for (const n of nodes.values()) {
    const c = coords.get(n.id);
    if (!c) continue;
    const style = (n.cssClass && classStyles.get(n.cssClass)) || {};
    const fill = style.fill || defaultFill;
    const stroke = style.stroke || defaultStroke;
    const textColor = style.color || defaultText;
    const rx = n.shape === 'stadium' ? 24 : n.shape === 'cylinder' ? 14 : 8;
    const linesArr = n.label
      .split(/<br\s*\/?>|\n/i)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 2);
    const displayLines = linesArr.length > 0 ? linesArr : [n.id];

    let shapeEl = `<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`;
    if (n.shape === 'diamond') {
      const cx = c.x + c.w / 2;
      const cy = c.y + c.h / 2;
      shapeEl = `<polygon points="${cx},${c.y - 4} ${c.x + c.w + 4},${cy} ${cx},${c.y + c.h + 4} ${c.x - 4},${cy}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`;
    } else if (n.shape === 'subroutine') {
      shapeEl = `<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.8" /><line x1="${c.x + 10}" y1="${c.y}" x2="${c.x + 10}" y2="${c.y + c.h}" stroke="${stroke}" stroke-width="1.3" /><line x1="${c.x + c.w - 10}" y1="${c.y}" x2="${c.x + c.w - 10}" y2="${c.y + c.h}" stroke="${stroke}" stroke-width="1.3" />`;
    }

    const textEls = displayLines
      .map((ln, idx) => {
        const clipped = ln.length > 29 ? `${ln.slice(0, 28)}…` : ln;
        const ty =
          displayLines.length === 1
            ? c.y + c.h / 2 + 4
            : c.y + c.h / 2 + (idx === 0 ? -4 : 12);
        const fontWeight = idx === 0 ? '600' : '400';
        const fontSize = idx === 0 ? '11.5' : '10';
        return `<text x="${c.x + c.w / 2}" y="${ty}" text-anchor="middle" font-size="${fontSize}" font-weight="${fontWeight}" fill="${textColor}">${escapeXml(clipped)}</text>`;
      })
      .join('');

    svgParts.push(`<g class="struct-node" data-node-id="${escapeXml(n.id)}">${shapeEl}${textEls}</g>`);
  }

  svgParts.push('</svg>');

  return {
    svg: svgParts.join(''),
    nodeCount: nodes.size,
    edgeCount: edges.length,
    error: null,
  };
}

/**
 * Returns self-contained vanilla JS for exported standalone `Callflow.html` files
 * so users can edit the Avaya Structure Mermaid code offline with live SVG preview
 * and zero network dependencies (works identically under `file://`).
 */
export function getEmbeddedStructureMermaidRuntimeJs(): string {
  return `
    window.__CF_RENDER_STRUCTURE_MERMAID__ = function(mermaidCode, surface) {
      var src = String(mermaidCode || '').trim();
      if (!src) return { svg: '', nodeCount: 0, edgeCount: 0, error: 'Mermaid-Text ist leer.' };
      function escXml(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }
      function parseTok(token) {
        var t = String(token || '').trim().replace(/;$/, '').trim();
        if (!t) return null;
        var clsParts = t.split(':::');
        var inlineClass = clsParts.length > 1 ? clsParts[1].trim() : '';
        var body = clsParts[0].trim();
        var pats = [
          { re: /^([A-Za-z0-9_.-]+)\\(\\["?([\\s\\S]*?)"?\\]\\)$/, shape: 'stadium' },
          { re: /^([A-Za-z0-9_.-]+)\\[\\("?([\\s\\S]*?)"?\\)\\]$/, shape: 'cylinder' },
          { re: /^([A-Za-z0-9_.-]+)\\[\\["?([\\s\\S]*?)"?\\]\\]$/, shape: 'subroutine' },
          { re: /^([A-Za-z0-9_.-]+)\\{"?([\\s\\S]*?)"?\\}$/, shape: 'diamond' },
          { re: /^([A-Za-z0-9_.-]+)\\["?([\\s\\S]*?)"?\\]$/, shape: 'rect' },
          { re: /^([A-Za-z0-9_.-]+)\\("?([\\s\\S]*?)"?\\)$/, shape: 'stadium' }
        ];
        for (var i = 0; i < pats.length; i++) {
          var m = body.match(pats[i].re);
          if (m) return { id: m[1], label: m[2].trim(), shape: pats[i].shape, inlineClass: inlineClass };
        }
        var plain = body.match(/^([A-Za-z0-9_.-]+)$/);
        return plain ? { id: plain[1], inlineClass: inlineClass } : null;
      }
      var dir = 'TD';
      var nodes = Object.create(null);
      var nodeOrder = [];
      var edges = [];
      var classStyles = Object.create(null);
      var sgStack = [];
      var sgTitles = Object.create(null);
      var sgOrder = [];
      function ensureNode(tok, sg) {
        if (!tok || !tok.id) return;
        var ex = nodes[tok.id];
        if (!ex) {
          nodes[tok.id] = { id: tok.id, label: tok.label || tok.id, shape: tok.shape || 'rect', cssClass: tok.inlineClass || '', subgraphId: sg || '' };
          nodeOrder.push(tok.id);
        } else {
          if (tok.label) ex.label = tok.label;
          if (tok.shape) ex.shape = tok.shape;
          if (tok.inlineClass) ex.cssClass = tok.inlineClass;
          if (!ex.subgraphId && sg) ex.subgraphId = sg;
        }
      }
      var lines = src.split(/\\r?\\n/);
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li].trim();
        if (!line || line.indexOf('%%') === 0) continue;
        var dm = line.match(/^(?:flowchart|graph)\\s+(TD|TB|LR|RL|BT)\\b/i);
        if (dm) { dir = (dm[1].toUpperCase() === 'LR' || dm[1].toUpperCase() === 'RL') ? 'LR' : 'TD'; continue; }
        var sgm = line.match(/^subgraph\\s+([A-Za-z0-9_.-]+)(?:\\s*\\["?([^"\\]]*)"?\\]|\\s+(.+))?$/i);
        if (sgm) {
          var sgId = sgm[1];
          sgStack.push(sgId);
          if (!sgTitles[sgId]) { sgTitles[sgId] = (sgm[2] || sgm[3] || sgId).trim(); sgOrder.push(sgId); }
          continue;
        }
        if (/^end\\b/i.test(line)) { sgStack.pop(); continue; }
        var cdm = line.match(/^classDef\\s+([A-Za-z0-9_-]+)\\s+(.+)$/i);
        if (cdm) {
          var st = {};
          var pairs = cdm[2].split(',');
          for (var pi = 0; pi < pairs.length; pi++) {
            var kv = pairs[pi].split(':');
            if (kv.length >= 2) {
              var k = kv[0].trim();
              var v = kv.slice(1).join(':').trim();
              if (k === 'fill' || k === 'stroke' || k === 'color') st[k] = v;
            }
          }
          classStyles[cdm[1]] = st;
          continue;
        }
        var cam = line.match(/^class\\s+([A-Za-z0-9_,\\.\\s-]+?)\\s+([A-Za-z0-9_-]+)\\s*;?$/i);
        if (cam) {
          var ids = cam[1].split(',');
          for (var ci = 0; ci < ids.length; ci++) {
            var cid = ids[ci].trim();
            if (cid && nodes[cid]) nodes[cid].cssClass = cam[2].trim();
          }
          continue;
        }
        var ep = line.match(/^(.+?)\\s+(-->|-\\.->|==>)(?:\\|"?([^"|]*)"?\\|)?\\s+(.+)$/);
        var ei = !ep ? line.match(/^(.+?)\\s+--\\s+"?([^"-]+?)"?\\s+(-->|-\\.->)\\s+(.+)$/) : null;
        if (ep || ei) {
          var lt = parseTok(ep ? ep[1] : ei[1]);
          var rt = parseTok(ep ? ep[4] : ei[4]);
          var arr = ep ? ep[2] : ei[3];
          var lbl = (ep ? ep[3] : ei[2]) || '';
          if (lt && rt) {
            var curSg = sgStack.length ? sgStack[sgStack.length - 1] : '';
            ensureNode(lt, curSg);
            ensureNode(rt, curSg);
            edges.push({ from: lt.id, to: rt.id, label: lbl.trim(), dashed: arr.indexOf('.') >= 0 });
            continue;
          }
        }
        var stTok = parseTok(line);
        if (stTok) ensureNode(stTok, sgStack.length ? sgStack[sgStack.length - 1] : '');
      }
      if (nodeOrder.length === 0) {
        return { svg: '', nodeCount: 0, edgeCount: 0, error: 'Keine gültigen Flowchart-Knoten erkannt (z. B. flowchart TD).' };
      }
      var rankById = Object.create(null);
      var sgRank = Object.create(null);
      for (var si = 0; si < sgOrder.length; si++) sgRank[sgOrder[si]] = si;
      if (sgOrder.length > 0) {
        for (var ni = 0; ni < nodeOrder.length; ni++) {
          var nn = nodes[nodeOrder[ni]];
          rankById[nn.id] = (nn.subgraphId && sgRank[nn.subgraphId] !== undefined) ? sgRank[nn.subgraphId] : sgOrder.length;
        }
      } else {
        var inDeg = Object.create(null);
        var outAdj = Object.create(null);
        for (var ni2 = 0; ni2 < nodeOrder.length; ni2++) { inDeg[nodeOrder[ni2]] = 0; outAdj[nodeOrder[ni2]] = []; }
        for (var ei2 = 0; ei2 < edges.length; ei2++) {
          var ed = edges[ei2];
          if (ed.from !== ed.to && nodes[ed.from] && nodes[ed.to]) { outAdj[ed.from].push(ed.to); inDeg[ed.to] += 1; }
        }
        var q = [];
        for (var ni3 = 0; ni3 < nodeOrder.length; ni3++) { if (inDeg[nodeOrder[ni3]] === 0) { rankById[nodeOrder[ni3]] = 0; q.push(nodeOrder[ni3]); } }
        if (!q.length) { rankById[nodeOrder[0]] = 0; q.push(nodeOrder[0]); }
        var guard = 0;
        while (q.length && guard < 4000) {
          guard++;
          var cur = q.shift();
          var cr = rankById[cur] || 0;
          var outs = outAdj[cur] || [];
          for (var oi = 0; oi < outs.length; oi++) {
            var nx = outs[oi];
            var nr = Math.min(20, cr + 1);
            if (rankById[nx] === undefined || rankById[nx] < nr) { rankById[nx] = nr; q.push(nx); }
          }
        }
        for (var ni4 = 0; ni4 < nodeOrder.length; ni4++) { if (rankById[nodeOrder[ni4]] === undefined) rankById[nodeOrder[ni4]] = 0; }
      }
      var rankGroups = Object.create(null);
      var ranks = [];
      for (var ni5 = 0; ni5 < nodeOrder.length; ni5++) {
        var nObj = nodes[nodeOrder[ni5]];
        var rk = rankById[nObj.id] || 0;
        if (!rankGroups[rk]) { rankGroups[rk] = []; ranks.push(rk); }
        rankGroups[rk].push(nObj);
      }
      ranks.sort(function(a, b) { return a - b; });
      var nodeW = 200, nodeH = 54, gapX = dir === 'TD' ? 28 : 88, gapY = dir === 'TD' ? 88 : 24, pad = 42;
      var coords = Object.create(null);
      var totalW = 640, totalH = 360;
      if (dir === 'TD') {
        var maxRow = 1;
        for (var ri = 0; ri < ranks.length; ri++) maxRow = Math.max(maxRow, rankGroups[ranks[ri]].length);
        totalW = Math.max(640, pad * 2 + maxRow * nodeW + Math.max(0, maxRow - 1) * gapX);
        var curY = pad + (sgOrder.length > 0 ? 18 : 0);
        for (var ri2 = 0; ri2 < ranks.length; ri2++) {
          var row = rankGroups[ranks[ri2]];
          var rowW = row.length * nodeW + Math.max(0, row.length - 1) * gapX;
          var curX = (totalW - rowW) / 2;
          for (var rj = 0; rj < row.length; rj++) { coords[row[rj].id] = { x: curX, y: curY, w: nodeW, h: nodeH }; curX += nodeW + gapX; }
          curY += nodeH + gapY;
        }
        totalH = Math.max(320, curY - gapY + pad);
      } else {
        var maxCol = 1;
        for (var ri3 = 0; ri3 < ranks.length; ri3++) maxCol = Math.max(maxCol, rankGroups[ranks[ri3]].length);
        totalH = Math.max(360, pad * 2 + maxCol * nodeH + Math.max(0, maxCol - 1) * gapY);
        var curX2 = pad;
        for (var ri4 = 0; ri4 < ranks.length; ri4++) {
          var col = rankGroups[ranks[ri4]];
          var colH = col.length * nodeH + Math.max(0, col.length - 1) * gapY;
          var curY2 = (totalH - colH) / 2;
          for (var cj = 0; cj < col.length; cj++) { coords[col[cj].id] = { x: curX2, y: curY2, w: nodeW, h: nodeH }; curY2 += nodeH + gapY; }
          curX2 += nodeW + gapX;
        }
        totalW = Math.max(640, curX2 - gapX + pad);
      }
      var isDark = surface !== 'light';
      var bg = isDark ? '#0f172a' : '#f8fafc';
      var defFill = isDark ? '#1e293b' : '#ffffff';
      var defStroke = isDark ? '#64748b' : '#94a3b8';
      var defText = isDark ? '#f1f5f9' : '#0f172a';
      var eStroke = isDark ? '#94a3b8' : '#475569';
      var eLblBg = isDark ? '#0f172a' : '#ffffff';
      var sgBg = isDark ? 'rgba(30,41,59,0.45)' : 'rgba(226,232,240,0.55)';
      var sgStroke = isDark ? '#334155' : '#cbd5e1';
      var sgTitle = isDark ? '#94a3b8' : '#475569';
      var out = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.round(totalW) + '" height="' + Math.round(totalH) + '" viewBox="0 0 ' + Math.round(totalW) + ' ' + Math.round(totalH) + '" style="background:' + bg + ';font-family:Inter,system-ui,-apple-system,sans-serif;">',
        '<defs><marker id="cf-struct-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="' + eStroke + '" /></marker></defs>'
      ];
      for (var sgi = 0; sgi < sgOrder.length; sgi++) {
        var sgKey = sgOrder[sgi];
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (var nsi = 0; nsi < nodeOrder.length; nsi++) {
          var sn = nodes[nodeOrder[nsi]];
          if (sn.subgraphId !== sgKey) continue;
          var sc = coords[sn.id];
          if (!sc) continue;
          minX = Math.min(minX, sc.x); minY = Math.min(minY, sc.y);
          maxX = Math.max(maxX, sc.x + sc.w); maxY = Math.max(maxY, sc.y + sc.h);
        }
        if (isFinite(minX)) {
          var bx = minX - 16, by = minY - 26, bw = maxX - minX + 32, bh = maxY - minY + 40;
          out.push('<g><rect x="' + bx + '" y="' + by + '" width="' + bw + '" height="' + bh + '" rx="10" fill="' + sgBg + '" stroke="' + sgStroke + '" stroke-dasharray="4 3" /><text x="' + (bx + 10) + '" y="' + (by + 16) + '" font-size="11" font-weight="700" fill="' + sgTitle + '">' + escXml(sgTitles[sgKey] || sgKey) + '</text></g>');
        }
      }
      for (var eidx = 0; eidx < edges.length; eidx++) {
        var ee = edges[eidx];
        var a = coords[ee.from], b = coords[ee.to];
        if (!a || !b) continue;
        var x1, y1, x2, y2, d;
        if (dir === 'TD') {
          x1 = a.x + a.w / 2; y1 = a.y + a.h; x2 = b.x + b.w / 2; y2 = b.y;
          var my1 = (y1 + y2) / 2;
          d = 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + my1 + ', ' + x2 + ' ' + my1 + ', ' + x2 + ' ' + y2;
        } else {
          x1 = a.x + a.w; y1 = a.y + a.h / 2; x2 = b.x; y2 = b.y + b.h / 2;
          var mx1 = (x1 + x2) / 2;
          d = 'M ' + x1 + ' ' + y1 + ' C ' + mx1 + ' ' + y1 + ', ' + mx1 + ' ' + y2 + ', ' + x2 + ' ' + y2;
        }
        out.push('<path d="' + d + '" fill="none" stroke="' + eStroke + '" stroke-width="1.6"' + (ee.dashed ? ' stroke-dasharray="5 4"' : '') + ' marker-end="url(#cf-struct-arrow)" />');
        if (ee.label) {
          var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          var elbl = ee.label.length > 26 ? (ee.label.slice(0, 25) + '…') : ee.label;
          var lw = Math.max(34, elbl.length * 6.2 + 12);
          out.push('<rect x="' + (mx - lw / 2) + '" y="' + (my - 9) + '" width="' + lw + '" height="18" rx="4" fill="' + eLblBg + '" stroke="' + sgStroke + '" stroke-width="0.8" /><text x="' + mx + '" y="' + (my + 3.5) + '" text-anchor="middle" font-size="10" fill="' + defText + '">' + escXml(elbl) + '</text>');
        }
      }
      for (var nidx = 0; nidx < nodeOrder.length; nidx++) {
        var nd = nodes[nodeOrder[nidx]];
        var cc = coords[nd.id];
        if (!cc) continue;
        var sty = (nd.cssClass && classStyles[nd.cssClass]) || {};
        var fill = sty.fill || defFill, stroke = sty.stroke || defStroke, tcol = sty.color || defText;
        var rx = nd.shape === 'stadium' ? 24 : nd.shape === 'cylinder' ? 14 : 8;
        var shapeHtml = '<rect x="' + cc.x + '" y="' + cc.y + '" width="' + cc.w + '" height="' + cc.h + '" rx="' + rx + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.8" />';
        if (nd.shape === 'diamond') {
          var dcx = cc.x + cc.w / 2, dcy = cc.y + cc.h / 2;
          shapeHtml = '<polygon points="' + dcx + ',' + (cc.y - 4) + ' ' + (cc.x + cc.w + 4) + ',' + dcy + ' ' + dcx + ',' + (cc.y + cc.h + 4) + ' ' + (cc.x - 4) + ',' + dcy + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.8" />';
        } else if (nd.shape === 'subroutine') {
          shapeHtml = '<rect x="' + cc.x + '" y="' + cc.y + '" width="' + cc.w + '" height="' + cc.h + '" rx="6" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.8" /><line x1="' + (cc.x + 10) + '" y1="' + cc.y + '" x2="' + (cc.x + 10) + '" y2="' + (cc.y + cc.h) + '" stroke="' + stroke + '" stroke-width="1.3" /><line x1="' + (cc.x + cc.w - 10) + '" y1="' + cc.y + '" x2="' + (cc.x + cc.w - 10) + '" y2="' + (cc.y + cc.h) + '" stroke="' + stroke + '" stroke-width="1.3" />';
        }
        var tLines = nd.label.split(/<br\\s*\\/?>|\\n/i).map(function(x) { return x.trim(); }).filter(Boolean).slice(0, 2);
        if (!tLines.length) tLines = [nd.id];
        var txtHtml = '';
        for (var ti = 0; ti < tLines.length; ti++) {
          var tl = tLines[ti].length > 29 ? (tLines[ti].slice(0, 28) + '…') : tLines[ti];
          var ty = tLines.length === 1 ? (cc.y + cc.h / 2 + 4) : (cc.y + cc.h / 2 + (ti === 0 ? -4 : 12));
          txtHtml += '<text x="' + (cc.x + cc.w / 2) + '" y="' + ty + '" text-anchor="middle" font-size="' + (ti === 0 ? '11.5' : '10') + '" font-weight="' + (ti === 0 ? '600' : '400') + '" fill="' + tcol + '">' + escXml(tl) + '</text>';
        }
        out.push('<g>' + shapeHtml + txtHtml + '</g>');
      }
      out.push('</svg>');
      return { svg: out.join(''), nodeCount: nodeOrder.length, edgeCount: edges.length, error: null };
    };
  `;
}

