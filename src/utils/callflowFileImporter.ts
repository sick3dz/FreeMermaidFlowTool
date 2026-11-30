import { ScriptModule } from '../types/mermaidStudio';
import {
  buildScriptWorkspace,
  canonicalScriptMatchKey,
  classifyAvayaWaypointTarget,
  detectMasterScriptChecklist,
  extractOclDeclaredVariables,
  isAnnouncementOrEndpointTargetName,
  isDynamicAvayaVariableTarget,
  isValidScriptRef,
  mergeScriptModulesRaw,
  normalizeScriptRef,
  parseCallflowTextWithFallback,
  promoteEntryModuleToMain,
  stripKnownScriptExtension,
} from './scriptCallflowParser';
import { isVisioFilename, parseVisioFileToModules } from './visioParser';

export const CALLFLOW_FILE_ACCEPT =
  '.s,.vsdx,.vdx,.svg,.xml,.txt,.aacc,.csv,.tsv,.md,.log,.cfg';

export const CALLFLOW_CHECKLIST_ACCEPT = '.s,.vsdx,.vdx,.svg,.xml,.txt,.aacc';

export function isAvayaDotSFilename(filename: string): boolean {
  return /\.s$/i.test(filename.trim());
}

export function isSupportedCallflowImportFilename(filename: string): boolean {
  if (isVisioFilename(filename)) return true;
  return /\.(?:s|txt|aacc|csv|tsv|md|log|cfg|xml)$/i.test(filename.trim());
}

/**
 * Shared explanatory tooltip/help text clarifying that files not loaded in the
 * default connected import are NOT automatically unused, and remain separately
 * classified by reference type and reachability.
 */
export const CONNECTED_IMPORT_CLASSIFICATION_TOOLTIP =
  'Nicht geladen bedeutet nicht automatisch unbenutzt: Im connected Import werden standardmäßig nur die vom aktiven Root-Set erreichbaren Skripte als Module geladen. Alle übrigen Ordnerdateien wurden separat nach Referenztyp und Erreichbarkeit klassifiziert (z. B. externer Einstieg, referenziert, dynamisch/indirekt oder ohne erkennbare Referenz). Für eine vollständige Auswertung aller Dateien steht der Modus „Alle Skripte analysieren und klassifizieren“ zur Verfügung.';

/**
 * Formats the primary user-facing connected-import summary for files that were
 * not loaded as active modules in the current connected traversal, clarifying
 * that they are not automatically unused and were classified separately.
 */
export function formatConnectedImportNotLoadedSummary(
  count: number,
  options?: { moduleVariant?: boolean }
): string {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (options?.moduleVariant) {
    if (safeCount === 1) {
      return '1 Datei wurde im aktuellen connected Import nicht als Modul geladen. Das bedeutet nicht automatisch, dass sie unbenutzt ist — sie wurde separat nach Referenztyp und Erreichbarkeit klassifiziert.';
    }
    return `${safeCount} Dateien wurden im aktuellen connected Import nicht als Module geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.`;
  }
  if (safeCount === 1) {
    return '1 Datei ist im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt ist — sie wurde separat nach Referenztyp und Erreichbarkeit klassifiziert.';
  }
  return `${safeCount} Dateien sind im aktuellen connected Import nicht geladen. Das bedeutet nicht automatisch, dass sie unbenutzt sind — sie wurden separat nach Referenztyp und Erreichbarkeit klassifiziert.`;
}

export const FOLDER_REFERENCE_KIND_LABELS: Record<FolderReferenceKind, string> = {
  static_direct: 'Direkter Aufruf',
  conditional_static: 'Bedingter Aufruf',
  dynamic_variable: 'Dynamische Variable',
  config_or_external: 'Konfigurations- / Nummern-Dispatch',
  external_entry_hint: 'Externer Einstiegshinweis',
};

export function formatFolderReferenceKindLabel(kind: FolderReferenceKind): string {
  return FOLDER_REFERENCE_KIND_LABELS[kind] || kind;
}

export function formatFolderImportModeLabel(mode?: 'all' | 'connected'): string {
  return mode === 'all' ? 'Modus: Vollanalyse' : 'Modus: Verbundener Import';
}

export function formatFolderAmbiguityDetail(entry: {
  isAmbiguous?: boolean;
  ambiguousAliases?: string[];
  ambiguousCandidates?: string[];
}): string | null {
  if (!entry.isAmbiguous) return null;
  const aliases = (entry.ambiguousAliases || []).filter(Boolean);
  const candidates = (entry.ambiguousCandidates || []).filter(Boolean);
  if (aliases.length > 0 && candidates.length > 0) {
    return `Alias-Kollision (${aliases.join(', ')}) mit: ${candidates.join(', ')}`;
  }
  if (candidates.length > 0) {
    return `Konkurrierende Kandidaten: ${candidates.join(', ')}`;
  }
  if (aliases.length > 0) {
    return `Alias-Kollision (${aliases.join(', ')})`;
  }
  return 'Mehrdeutige Zuordnung im Ordner-Index';
}

/**
 * Decodes uploaded Avaya Orchestration Designer (.s) and text script files robustly.
 * Handles UTF-16 LE/BE BOM, UTF-8 (with or without BOM), and falls back to Windows-1252
 * so German umlauts exported from Windows tools remain intact.
 */
export async function readScriptFileText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return '';

  let decoded = '';

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoded = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    decoded = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  } else if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    decoded = new TextDecoder('utf-8').decode(bytes.subarray(3));
  } else {
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      decoded = new TextDecoder('windows-1252').decode(bytes);
    }
  }

  return decoded.replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
}

export interface DotSHeaderMetadata {
  scriptNumber?: string;
  scriptName?: string;
  cdnAlias?: string;
  description?: string;
  isMasterHint: boolean;
}

/**
 * Extracts header metadata from Avaya Orchestration Designer .s exports
 * (leading block comments, Script Name / Application / CDN hints, and filename patterns)
 * before comment stripping removes them.
 */
export function extractDotSHeaderMetadata(
  rawText: string,
  filename?: string
): DotSHeaderMetadata {
  const headerSlice = rawText.slice(0, 4000);
  const nameFromComment = headerSlice.match(
    /(?:script\s*name|scriptname|application(?:\s*name)?|modul(?:name)?|titel|title)\s*[:=]\s*["']?([^\r\n*/"']{2,80})["']?/i
  )?.[1]?.trim();
  const cdnFromComment = headerSlice.match(
    /(?:^|[\s*/;(])(?:CDN|DNIS|Master[\s_-]*CDN|Entry[\s_-]*CDN)\s*[:=]\s*["']?(\d{3,6})["']?/im
  )?.[1]?.trim();
  const descFromComment = headerSlice.match(
    /(?:description|beschreibung)\s*[:=]\s*["']?([^\r\n*/]{2,100})["']?/i
  )?.[1]?.trim();

  const cleanBasename = filename
    ? stripKnownScriptExtension(filename)
    : '';
  const numFromFilename = cleanBasename.match(/(?:^|[\s_-])(\d{3,6})(?:$|[\s_-])/)?.[1];
  const looksMasterFile = /\b(?:main|master(?:script)?)\b/i.test(cleanBasename);
  const isDotS = filename ? isAvayaDotSFilename(filename) : false;

  const basenameToken = cleanBasename.replace(/\s+/g, '_');
  const validBasenameRef =
    basenameToken && isValidScriptRef(basenameToken)
      ? normalizeScriptRef(basenameToken)
      : undefined;

  let derivedRef: string | undefined;
  if (looksMasterFile) {
    derivedRef = 'Main';
  } else if (isDotS && validBasenameRef) {
    // In Avaya .s exports, the filename (<Scriptname>.s) is the canonical script identifier
    derivedRef = validBasenameRef;
  } else if (nameFromComment && isValidScriptRef(nameFromComment)) {
    derivedRef = normalizeScriptRef(nameFromComment);
  } else if (validBasenameRef) {
    derivedRef = validBasenameRef;
  } else {
    derivedRef = cdnFromComment || numFromFilename;
  }

  const cdnAliasCandidate = cdnFromComment || numFromFilename;
  const cdnAlias =
    cdnAliasCandidate &&
    (!derivedRef || canonicalScriptMatchKey(cdnAliasCandidate) !== canonicalScriptMatchKey(derivedRef))
      ? cdnAliasCandidate
      : undefined;

  const cleanFilenameLabel = cleanBasename.replace(/[_-]+/g, ' ').trim();
  const derivedName =
    nameFromComment ||
    cleanFilenameLabel ||
    (derivedRef && canonicalScriptMatchKey(derivedRef) === 'main' ? 'Main' : undefined);

  return {
    scriptNumber: derivedRef,
    scriptName: derivedName,
    cdnAlias,
    description: descFromComment,
    isMasterHint:
      looksMasterFile ||
      Boolean(derivedRef && /^(?:main|master(?:script)?|0000)$/i.test(canonicalScriptMatchKey(derivedRef))),
  };
}

export interface ImportedCallflowFileResult {
  modules: ScriptModule[];
  sourceKind: 'visio' | 'aacc-s' | 'text';
  decodedText?: string;
}

export async function importCallflowFile(
  file: File,
  options?: {
    overridePrimaryScriptNumber?: string;
    overridePrimaryScriptName?: string;
    isMasterHint?: boolean;
  }
): Promise<ImportedCallflowFileResult> {
  if (isVisioFilename(file.name)) {
    const rawModules = await parseVisioFileToModules(file, {
      overridePrimaryScriptNumber: options?.overridePrimaryScriptNumber,
    });
    const modules =
      options?.isMasterHint && rawModules.length > 0
        ? promoteEntryModuleToMain(rawModules)
        : rawModules;
    return {
      modules,
      sourceKind: 'visio',
    };
  }

  const decodedText = await readScriptFileText(file);
  const dotSMeta = extractDotSHeaderMetadata(decodedText, file.name);
  const isDotS = isAvayaDotSFilename(file.name);

  const defaultScriptNumber =
    options?.overridePrimaryScriptNumber?.trim() ||
    dotSMeta.scriptNumber;

  const defaultScriptName =
    options?.overridePrimaryScriptName?.trim() ||
    dotSMeta.scriptName;

  let modules = parseCallflowTextWithFallback(decodedText, {
    defaultScriptNumber,
    defaultScriptName,
    sourceFilename: file.name,
    origin: 'legacy-text',
    isMasterHint: options?.isMasterHint ?? dotSMeta.isMasterHint,
  }).map((mod, idx, allMods) => {
    const withSource =
      (allMods.length === 1 || isDotS) && !mod.sourceFilename
        ? { ...mod, sourceFilename: file.name }
        : mod;
    if (idx === 0 && dotSMeta.cdnAlias && !withSource.cdnAlias) {
      return {
        ...withSource,
        cdnAlias: dotSMeta.cdnAlias,
      };
    }
    return withSource;
  });

  // Guarantee 1:1 registration for any existing Avaya .s file (even empty or comment-only files)
  if (modules.length === 0 && isDotS) {
    const fallbackRef =
      normalizeScriptRef(defaultScriptNumber || stripKnownScriptExtension(file.name)) ||
      stripKnownScriptExtension(file.name) ||
      file.name;
    const fallbackName = defaultScriptName || stripKnownScriptExtension(file.name) || fallbackRef;
    const isAnn =
      isAnnouncementOrEndpointTargetName(fallbackRef) ||
      isAnnouncementOrEndpointTargetName(fallbackName);
    modules = [
      {
        scriptNumber: options?.isMasterHint ? 'Main' : fallbackRef,
        scriptName: options?.isMasterHint ? 'Main' : fallbackName,
        cdnAlias:
          options?.isMasterHint && canonicalScriptMatchKey(fallbackRef) !== 'main'
            ? fallbackRef
            : dotSMeta.cdnAlias,
        isMaster: Boolean(options?.isMasterHint || dotSMeta.isMasterHint),
        isAnnouncementEndpoint: isAnn || undefined,
        origin: 'legacy-text',
        sourceFilename: file.name,
        rawText: decodedText,
        rules: [
          {
            id: `${fallbackRef}-empty-1`,
            prio: 1,
            stepName: isAnn
              ? `Sonderansage / Endpunkt (${fallbackName})`
              : `Skript (${fallbackName})`,
            sourceNumber: options?.isMasterHint ? 'Main' : fallbackRef,
            announcement: isAnn ? fallbackName : undefined,
            isDisconnect: true,
            choices: [],
            rawLine: decodedText.trim().split(/\r?\n/)[0]?.trim() || file.name,
          },
        ],
        outgoingNumbers: [],
      },
    ];
  }

  return {
    modules,
    sourceKind: isDotS ? 'aacc-s' : 'text',
    decodedText,
  };
}

export interface FolderScriptFileEntry {
  file: File;
  filename: string;
  baseName: string;
  canonicalKey: string;
  relativePath: string;
  isDotS: boolean;
}

export interface FolderScriptPool {
  folderName: string;
  totalFilesScanned: number;
  entries: FolderScriptFileEntry[];
  byCanonicalKey: Map<string, FolderScriptFileEntry>;
  byNormalizedAlias: Map<string, FolderScriptFileEntry>;
}

export interface FolderMatchedEntry {
  refKey: string;
  filename: string;
  scriptNumber: string;
  relativePath: string;
}

export interface FolderUnusedFileEntry {
  filename: string;
  baseName: string;
  relativePath: string;
}

export type FolderScriptClassificationStatus =
  | 'loaded_from_active_root_set'
  | 'referenced_but_not_reachable_from_active_root_set'
  | 'likely_external_entry'
  | 'dynamically_or_indirectly_referenced'
  | 'unreferenced_or_orphan_candidate';

export type FolderClassificationConfidence = 'high' | 'medium' | 'low';

export type FolderReferenceKind =
  | 'static_direct'
  | 'conditional_static'
  | 'dynamic_variable'
  | 'config_or_external'
  | 'external_entry_hint';

export type FolderScriptAnalysisDepth = 'parsed' | 'indexed';

export type FolderRootSource =
  | 'explicit_start'
  | 'loaded_module'
  | 'master_candidate'
  | 'configured_entry'
  | 'external_entry_metadata';

export interface FolderReferenceHint {
  rawTarget: string;
  normalizedTarget: string;
  canonicalKey: string;
  kind: FolderReferenceKind;
  variableName?: string;
  dynamicPrefix?: string;
  isStopwordToken?: boolean;
  isNumericDispatch?: boolean;
  linePreview?: string;
}

export interface FolderScriptMetadataRecord {
  filename: string;
  baseName: string;
  canonicalKey: string;
  relativePath: string;
  isDotS: boolean;
  headerScriptName?: string;
  cdnAliases: string[];
  dnisHints: string[];
  normalizedAliases: string[];
  entryPointHints: string[];
  isStrongExternalEntry: boolean;
  isMasterCandidate: boolean;
  outgoingHints: FolderReferenceHint[];
  hasDynamicDispatch: boolean;
  dynamicVariableNames: string[];
  declaredVariables: string[];
  readError?: boolean;
}

export interface FolderMetadataIndex {
  folderName: string;
  totalFilesIndexed: number;
  records: FolderScriptMetadataRecord[];
  byCanonicalKey: Map<string, FolderScriptMetadataRecord>;
  aliasToCanonicalKeys: Map<string, string[]>;
  ambiguousAliases: Set<string>;
}

export interface FolderAliasMatchResult {
  entry: FolderScriptFileEntry | null;
  matchedVia: 'exact_basename' | 'metadata_alias' | 'none';
  isAmbiguous: boolean;
  candidateCanonicalKeys: string[];
  candidateFilenames: string[];
}

export interface FolderRootSetEntry {
  canonicalKey: string;
  label: string;
  source: FolderRootSource;
  isActiveTraversalRoot: boolean;
}

export interface FolderScriptClassificationEntry {
  filename: string;
  baseName: string;
  canonicalKey: string;
  relativePath: string;
  status: FolderScriptClassificationStatus;
  confidence: FolderClassificationConfidence;
  confidenceReason: string;
  classificationSource: string;
  isLoaded: boolean;
  analysisDepth: FolderScriptAnalysisDepth;
  notLoadedReason?: string;
  aliases: string[];
  cdnAliases: string[];
  entryPointHints: string[];
  referencedBy: string[];
  referenceKinds: FolderReferenceKind[];
  isAmbiguous: boolean;
  ambiguousAliases?: string[];
  ambiguousCandidates?: string[];
}

export interface FolderClassificationCounts {
  totalFiles: number;
  loadedFromActiveRootSet: number;
  referencedButNotReachable: number;
  likelyExternalEntry: number;
  dynamicallyOrIndirectlyReferenced: number;
  unreferencedOrOrphanCandidate: number;
  loadedCount: number;
  indexedOnlyCount: number;
  ambiguousCount: number;
}

export interface FolderClassificationReport {
  activeRootSet: FolderRootSetEntry[];
  counts: FolderClassificationCounts;
  entries: FolderScriptClassificationEntry[];
  byCanonicalKey: Record<string, FolderScriptClassificationEntry>;
}

export interface FolderAutoResolveSummary {
  mode?: 'all' | 'connected';
  modules: ScriptModule[];
  loadedScriptNumbers: string[];
  loadedFilenames: string[];
  matchedEntries: FolderMatchedEntry[];
  unmatchedTargetRefs: string[];
  unusedFolderFiles: FolderUnusedFileEntry[];
  standaloneScriptNumbers?: string[];
  connectedScriptCount?: number;
  unreadableFilenames?: string[];
  totalPoolFiles: number;
  skippedLegacyFilesCount: number;
  folderName: string;
  /** Additive root-set & all-folder reachability classification model */
  activeRootSet?: FolderRootSetEntry[];
  classificationCounts?: FolderClassificationCounts;
  classificationEntries?: FolderScriptClassificationEntry[];
  classificationReport?: FolderClassificationReport;
  metadataIndexSummary?: {
    totalFilesIndexed: number;
    ambiguousAliasCount: number;
    externalEntryCandidateCount: number;
  };
}

const LIGHTWEIGHT_OCL_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'end',
  'endif',
  'where',
  'equals',
  'value',
  'case',
  'default',
  'when',
  'section',
  'script',
  'skript',
  'execute',
  'call',
  'subscript',
  'goto',
  'route',
  'transfer',
  'give',
  'to',
  'from',
  'with',
  'and',
  'or',
  'not',
  'true',
  'false',
  'null',
  'none',
  'empty',
  'disconnect',
  'drop',
  'return',
  'exit',
  'assign',
  'set',
  'var',
  'const',
  'global',
  'local',
  'string',
  'integer',
  'boolean',
  'skillset',
  'treatment',
  'ran',
  'music',
  'ringback',
  'silence',
  'queue',
  'cdn',
  'dnis',
]);

function stripCommentsPreservingLines(rawText: string): string {
  // Replace block comments with spaces/newlines so line structure stays intact
  const withoutBlocks = rawText.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, ' ')
  );
  return withoutBlocks
    .split('\n')
    .map((line) => line.replace(/(?:\/\/|!).*$/, ''))
    .join('\n');
}

function isDynamicTargetExpression(
  rawExpr: string,
  cleanToken: string,
  declaredVars: ReadonlySet<string>
): boolean {
  const trimmed = rawExpr.trim();
  if (!trimmed || !cleanToken) return false;
  if (/[+$%[\]()]/.test(trimmed)) return true;
  if (isDynamicAvayaVariableTarget(cleanToken, declaredVars)) return true;
  if (/(?:^|_)(?:var|target_var|dest_var|script_var|next_var|route_var)$/i.test(cleanToken)) {
    return true;
  }
  return false;
}

function extractLightweightMetadataFromText(
  entry: FolderScriptFileEntry,
  rawText: string
): FolderScriptMetadataRecord {
  const dotSMeta = extractDotSHeaderMetadata(rawText, entry.filename);
  const headerSlice = rawText.slice(0, 4000);
  const cleanedBody = stripCommentsPreservingLines(rawText);
  const rawLines = cleanedBody.split('\n');

  // 1. Collect CDN / DNIS aliases and external entry hints from header & body
  const cdnAliasSet = new Set<string>();
  const dnisHintSet = new Set<string>();
  const entryPointHintSet = new Set<string>();

  if (dotSMeta.cdnAlias && /^\d{3,6}$/.test(dotSMeta.cdnAlias)) {
    cdnAliasSet.add(dotSMeta.cdnAlias);
  }

  const headerCdnRe =
    /(?:^|[\s*/;(])(CDN|DNIS|Master[\s_-]*CDN|Entry[\s_-]*CDN|Hotline[\s_-]*DNIS)\s*[:=]\s*["']?([0-9,\s/-]{3,40})["']?/gim;
  let headerCdnMatch: RegExpExecArray | null;
  while ((headerCdnMatch = headerCdnRe.exec(headerSlice)) !== null) {
    const label = headerCdnMatch[1].toUpperCase();
    const nums = headerCdnMatch[2].match(/\b\d{3,6}\b/g) || [];
    for (const num of nums) {
      cdnAliasSet.add(num);
      if (label.includes('DNIS')) {
        dnisHintSet.add(num);
        entryPointHintSet.add(`Header DNIS ${num}`);
      } else {
        entryPointHintSet.add(`Header CDN ${num}`);
      }
    }
  }

  // Filename CDN / DNIS / external entry indicators (neutral patterns)
  const fnCdnMatch = entry.baseName.match(/(?:^|[_-])(?:cdn|dnis)[_-]?(\d{3,6})(?:$|[_-])/i);
  if (fnCdnMatch?.[1]) {
    cdnAliasSet.add(fnCdnMatch[1]);
    entryPointHintSet.add(`Dateiname CDN/DNIS ${fnCdnMatch[1]}`);
  }
  if (/(?:^|[_-])(?:entry|inbound|dnis|cdn_entry|external_entry)(?:$|[_-])/i.test(entry.baseName)) {
    entryPointHintSet.add(`Einstiegs-Dateiname (${entry.baseName})`);
  }
  if (/(?:entry\s*point|external\s*entry|inbound\s*entry|direct\s*(?:dnis|cdn))/i.test(headerSlice)) {
    entryPointHintSet.add('Header-Markierung externer Einstieg');
  }

  // Body DNIS / inbound session entry markers
  const whereDnisRe = /\b(?:WHERE|IF)\s+DNIS\b([^\n]*)/gi;
  let dnisCondMatch: RegExpExecArray | null;
  while ((dnisCondMatch = whereDnisRe.exec(cleanedBody)) !== null) {
    entryPointHintSet.add('DNIS-Einstiegsweiche (WHERE/IF DNIS)');
    const nums = (dnisCondMatch[1] || '').match(/\b\d{3,6}\b/g) || [];
    for (const num of nums) {
      dnisHintSet.add(num);
      cdnAliasSet.add(num);
    }
  }
  if (/\bDNIS_Range_[A-Za-z0-9_]+\b/i.test(cleanedBody)) {
    entryPointHintSet.add('DNIS-Bereichsprüfung (DNIS_Range)');
  }
  if (/\b(?:OPEN\s+VOICE\s+SESSION|ACCEPT\s+CALL)\b/i.test(cleanedBody)) {
    entryPointHintSet.add('Inbound-Session-Einstieg (OPEN VOICE SESSION / ACCEPT)');
  }

  // 2. Collect aliases for this script
  const aliasSet = new Set<string>();
  aliasSet.add(entry.canonicalKey);
  const hyphenNormalized = canonicalScriptMatchKey(entry.baseName.replace(/[-\s]+/g, '_'));
  if (hyphenNormalized) aliasSet.add(hyphenNormalized);

  if (dotSMeta.scriptName) {
    const headerKey = canonicalScriptMatchKey(dotSMeta.scriptName);
    if (headerKey && headerKey.length >= 2 && !LIGHTWEIGHT_OCL_KEYWORDS.has(headerKey)) {
      aliasSet.add(headerKey);
    }
  }
  for (const cdn of cdnAliasSet) {
    const cdnKey = canonicalScriptMatchKey(cdn);
    if (cdnKey) aliasSet.add(cdnKey);
  }

  // 3. Collect local SECTION labels, declared variables, and variable literal/prefix assignments
  const localSections = new Set<string>();
  for (const line of rawLines) {
    const secMatch = line.match(/^\s*SECTION\s+([A-Za-z0-9_.-]+)/i);
    if (secMatch?.[1]) {
      localSections.add(canonicalScriptMatchKey(secMatch[1]));
    }
  }

  const oclVars = extractOclDeclaredVariables(rawLines);
  const declaredVars = new Set<string>(oclVars.declaredVars);
  const varLiteralCandidates = new Map<string, Set<string>>();
  const varPrefixCandidates = new Map<string, Set<string>>();

  const addVarLiteral = (varName: string, rawVal: string) => {
    const vKey = varName.trim().toLowerCase();
    const cleaned = normalizeScriptRef(rawVal.replace(/^["']|["']$/g, '').trim());
    if (!vKey || !cleaned || cleaned.length < 2) return;
    if (LIGHTWEIGHT_OCL_KEYWORDS.has(cleaned.toLowerCase())) return;
    declaredVars.add(vKey);
    const set = varLiteralCandidates.get(vKey) || new Set<string>();
    set.add(cleaned);
    varLiteralCandidates.set(vKey, set);
  };

  const addVarPrefix = (varName: string, rawPrefix: string) => {
    const vKey = varName.trim().toLowerCase();
    const cleaned = canonicalScriptMatchKey(rawPrefix.replace(/^["']|["']$/g, '').trim());
    if (!vKey || !cleaned || cleaned.length < 3) return;
    declaredVars.add(vKey);
    const set = varPrefixCandidates.get(vKey) || new Set<string>();
    set.add(cleaned);
    varPrefixCandidates.set(vKey, set);
  };

  for (const [k, v] of oclVars.staticStringLiterals.entries()) {
    addVarLiteral(k, v);
  }

  for (const line of rawLines) {
    const t = line.trim();
    if (!t) continue;

    // Additional typed variable declarations (STRING target_var, CALLVARIABLE gv_dest, etc.)
    const typedDecl = t.match(
      /^(?:STRING|INTEGER|INT|CHAR|BOOLEAN|CALLVARIABLE|GLOBALVARIABLE|LOCALVARIABLE|VARIABLE)\s+([A-Za-z_][A-Za-z0-9_]*)/i
    );
    if (typedDecl?.[1]) {
      declaredVars.add(typedDecl[1].toLowerCase());
    }

    // READVAR <var> marks a runtime-populated variable
    const readVar = t.match(/\bREADVAR\s+([A-Za-z_][A-Za-z0-9_]*)/i);
    if (readVar?.[1]) {
      declaredVars.add(readVar[1].toLowerCase());
    }

    // ASSIGN "prefix_" + var TO target_var
    const assignConcat = t.match(
      /\bASSIGN\s+["']([A-Za-z0-9_.-]{3,40})["']\s*\+\s*[^\n]+?\s+TO\s+([A-Za-z_][A-Za-z0-9_]*)/i
    );
    if (assignConcat?.[1] && assignConcat[2]) {
      addVarPrefix(assignConcat[2], assignConcat[1]);
    }

    // SET target_var = "prefix_" + var
    const setConcat = t.match(
      /\b(?:SET\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']([A-Za-z0-9_.-]{3,40})["']\s*\+/i
    );
    if (setConcat?.[1] && setConcat[2]) {
      addVarPrefix(setConcat[1], setConcat[2]);
    }

    // ASSIGN "literal" TO var  OR  ASSIGN identifier TO var
    const assignLit = t.match(
      /\bASSIGN\s+(?:"([^"\n]{2,80})"|'([^'\n]{2,80})'|([A-Za-z0-9_.-]{2,80}))\s+TO\s+([A-Za-z_][A-Za-z0-9_]*)/i
    );
    if (assignLit?.[4]) {
      const rhs = assignLit[1] || assignLit[2] || assignLit[3] || '';
      if (rhs && !isDynamicAvayaVariableTarget(rhs, declaredVars)) {
        addVarLiteral(assignLit[4], rhs);
      } else {
        declaredVars.add(assignLit[4].toLowerCase());
      }
    }

    // SET var = "literal"  OR  var = "literal"
    const setLit = t.match(
      /^(?:SET\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"([^"\n]{2,80})"|'([^'\n]{2,80})')\s*;?$/i
    );
    if (setLit?.[1]) {
      const rhs = setLit[2] || setLit[3] || '';
      if (rhs) addVarLiteral(setLit[1], rhs);
    }
  }

  // 4. Lightweight outgoing reference hint extraction (preserving static, conditional, dynamic, numeric/CDN, stopwords)
  const outgoingHints: FolderReferenceHint[] = [];
  const seenHints = new Set<string>();
  const dynamicVarNames = new Set<string>();

  const pushHint = (hint: FolderReferenceHint) => {
    const dedupeKey = `${hint.kind}::${hint.canonicalKey}::${hint.variableName || ''}::${hint.dynamicPrefix || ''}`;
    if (seenHints.has(dedupeKey)) return;
    seenHints.add(dedupeKey);
    outgoingHints.push(hint);
  };

  let conditionalDepth = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^\s*END\s+(?:IF|WHERE|CASE)\b/i.test(trimmed) || /^\s*ENDIF\b/i.test(trimmed)) {
      conditionalDepth = Math.max(0, conditionalDepth - 1);
      continue;
    }

    const startsConditional =
      /^(?:IF|ELSEIF|ELSIF|ELSE|WHERE|WHEN|VALUE|CASE)\b/i.test(trimmed);
    const isConditionalLine = conditionalDepth > 0 || startsConditional;

    // 4a. Numeric dispatch cases: VALUE 4100 : ... / CASE 4200 : ...
    const numericCaseMatch = trimmed.match(/^(?:VALUE|CASE)\s+(\d{3,6})\s*:/i);
    if (numericCaseMatch?.[1]) {
      const numCode = numericCaseMatch[1];
      pushHint({
        rawTarget: numCode,
        normalizedTarget: numCode,
        canonicalKey: canonicalScriptMatchKey(numCode),
        kind: 'config_or_external',
        isNumericDispatch: true,
        linePreview: trimmed.slice(0, 140),
      });
    }

    // 4b. Script invocation statements: EXECUTE [SCRIPT] X, CALL [SCRIPT] X, SUBSCRIPT X, GOTO SCRIPT X, RUN [SCRIPT] X
    const execRe =
      /\b(?:EXECUTE(?:\s+SCRIPT)?|CALL(?:\s+SCRIPT)?|SUBSCRIPT|GOTO\s+SCRIPT|RUN(?:\s+SCRIPT)?|TRANSFER\s+TO\s+SCRIPT)\s+([^\r\n;]+?)(?=\s+(?:END\s+IF|ELSE|THEN|WITH|USING)\b|$)/gi;
    let execMatch: RegExpExecArray | null;
    while ((execMatch = execRe.exec(trimmed)) !== null) {
      const expr = (execMatch[1] || '').trim();
      if (!expr) continue;
      const firstTokenMatch = expr.match(/^["']?([^"'\s,;]+)["']?/);
      const rawToken = firstTokenMatch?.[1] || '';
      const cleanToken = normalizeScriptRef(stripKnownScriptExtension(rawToken));
      if (!cleanToken) continue;

      if (isDynamicTargetExpression(expr, cleanToken, declaredVars)) {
        const varKey = cleanToken.toLowerCase();
        dynamicVarNames.add(cleanToken);
        // Check inline concatenation prefix: EXECUTE "generic_service_" + lv_id
        const inlinePrefix = expr.match(/^["']([A-Za-z0-9_.-]{3,40})["']\s*\+/);
        pushHint({
          rawTarget: expr,
          normalizedTarget: cleanToken,
          canonicalKey: canonicalScriptMatchKey(cleanToken),
          kind: 'dynamic_variable',
          variableName: cleanToken,
          dynamicPrefix: inlinePrefix?.[1] ? canonicalScriptMatchKey(inlinePrefix[1]) : undefined,
          linePreview: trimmed.slice(0, 140),
        });
        const assignedLiterals = varLiteralCandidates.get(varKey);
        if (assignedLiterals) {
          for (const lit of assignedLiterals) {
            pushHint({
              rawTarget: lit,
              normalizedTarget: lit,
              canonicalKey: canonicalScriptMatchKey(lit),
              kind: 'dynamic_variable',
              variableName: cleanToken,
              linePreview: trimmed.slice(0, 140),
            });
          }
        }
        const assignedPrefixes = varPrefixCandidates.get(varKey);
        if (assignedPrefixes) {
          for (const pref of assignedPrefixes) {
            pushHint({
              rawTarget: `${pref}*`,
              normalizedTarget: pref,
              canonicalKey: pref,
              kind: 'dynamic_variable',
              variableName: cleanToken,
              dynamicPrefix: pref,
              linePreview: trimmed.slice(0, 140),
            });
          }
        }
        continue;
      }

      if (LIGHTWEIGHT_OCL_KEYWORDS.has(cleanToken.toLowerCase())) continue;

      const canon = canonicalScriptMatchKey(cleanToken);
      if (!canon) continue;
      pushHint({
        rawTarget: rawToken,
        normalizedTarget: cleanToken,
        canonicalKey: canon,
        kind: isConditionalLine ? 'conditional_static' : 'static_direct',
        isStopwordToken: !isValidScriptRef(cleanToken, declaredVars),
        isNumericDispatch: /^\d{3,6}$/.test(cleanToken),
        linePreview: trimmed.slice(0, 140),
      });
    }

    // 4c. Plain GOTO <target> (skip local SECTION jumps)
    const gotoRe = /\bGOTO\s+(?!SCRIPT\b)([A-Za-z0-9_.-]+)/gi;
    let gotoMatch: RegExpExecArray | null;
    while ((gotoMatch = gotoRe.exec(trimmed)) !== null) {
      const rawToken = gotoMatch[1] || '';
      const cleanToken = normalizeScriptRef(stripKnownScriptExtension(rawToken));
      if (!cleanToken) continue;
      const canon = canonicalScriptMatchKey(cleanToken);
      if (!canon || localSections.has(canon) || LIGHTWEIGHT_OCL_KEYWORDS.has(canon)) continue;
      if (isDynamicTargetExpression(rawToken, cleanToken, declaredVars)) {
        dynamicVarNames.add(cleanToken);
        pushHint({
          rawTarget: rawToken,
          normalizedTarget: cleanToken,
          canonicalKey: canon,
          kind: 'dynamic_variable',
          variableName: cleanToken,
          linePreview: trimmed.slice(0, 140),
        });
        const assignedLiterals = varLiteralCandidates.get(cleanToken.toLowerCase());
        if (assignedLiterals) {
          for (const lit of assignedLiterals) {
            pushHint({
              rawTarget: lit,
              normalizedTarget: lit,
              canonicalKey: canonicalScriptMatchKey(lit),
              kind: 'dynamic_variable',
              variableName: cleanToken,
              linePreview: trimmed.slice(0, 140),
            });
          }
        }
      } else {
        pushHint({
          rawTarget: rawToken,
          normalizedTarget: cleanToken,
          canonicalKey: canon,
          kind: isConditionalLine ? 'conditional_static' : 'static_direct',
          isStopwordToken: !isValidScriptRef(cleanToken, declaredVars),
          linePreview: trimmed.slice(0, 140),
        });
      }
    }

    // 4d. ROUTE CALL [TO] <target> / GIVE CDN <target> / TRANSFER [CALL] [TO] <target>
    // (explicitly retains 4-digit numeric targets even in fax/4-digit dispatch contexts)
    const routeRe =
      /\b(?:ROUTE\s+CALL(?:\s+TO)?|GIVE\s+CDN|GIVE\s+ROUTE|TRANSFER(?:\s+CALL)?(?:\s+TO)?(?:\s+CDN)?)\s+["']?([A-Za-z0-9_.-]+)["']?/gi;
    let routeMatch: RegExpExecArray | null;
    while ((routeMatch = routeRe.exec(trimmed)) !== null) {
      const rawToken = routeMatch[1] || '';
      const cleanToken = normalizeScriptRef(stripKnownScriptExtension(rawToken));
      if (!cleanToken) continue;
      const canon = canonicalScriptMatchKey(cleanToken);
      if (!canon || LIGHTWEIGHT_OCL_KEYWORDS.has(canon)) continue;

      if (isDynamicTargetExpression(rawToken, cleanToken, declaredVars)) {
        const varKey = cleanToken.toLowerCase();
        dynamicVarNames.add(cleanToken);
        pushHint({
          rawTarget: rawToken,
          normalizedTarget: cleanToken,
          canonicalKey: canon,
          kind: 'dynamic_variable',
          variableName: cleanToken,
          linePreview: trimmed.slice(0, 140),
        });
        const assignedLiterals = varLiteralCandidates.get(varKey);
        if (assignedLiterals) {
          for (const lit of assignedLiterals) {
            pushHint({
              rawTarget: lit,
              normalizedTarget: lit,
              canonicalKey: canonicalScriptMatchKey(lit),
              kind: 'dynamic_variable',
              variableName: cleanToken,
              isNumericDispatch: /^\d{3,6}$/.test(lit),
              linePreview: trimmed.slice(0, 140),
            });
          }
        }
        const assignedPrefixes = varPrefixCandidates.get(varKey);
        if (assignedPrefixes) {
          for (const pref of assignedPrefixes) {
            pushHint({
              rawTarget: `${pref}*`,
              normalizedTarget: pref,
              canonicalKey: pref,
              kind: 'dynamic_variable',
              variableName: cleanToken,
              dynamicPrefix: pref,
              linePreview: trimmed.slice(0, 140),
            });
          }
        }
      } else {
        pushHint({
          rawTarget: rawToken,
          normalizedTarget: cleanToken,
          canonicalKey: canon,
          kind: 'config_or_external',
          isNumericDispatch: /^\d{3,6}$/.test(cleanToken),
          isStopwordToken: !isValidScriptRef(cleanToken, declaredVars),
          linePreview: trimmed.slice(0, 140),
        });
      }
    }

    // 4e. Config / host / lookup table target hints (e.g. LOOKUP TABLE ... "generic_service_flow")
    if (/\b(?:READVAR|HOST|SEND\s+REQUEST|LOOKUP|CONFIG|TABLE|DATABASE)\b/i.test(trimmed)) {
      const quotedRe = /["']([A-Za-z0-9_.-]{3,60})["']/g;
      let qMatch: RegExpExecArray | null;
      while ((qMatch = quotedRe.exec(trimmed)) !== null) {
        const cleanToken = normalizeScriptRef(stripKnownScriptExtension(qMatch[1]));
        const canon = canonicalScriptMatchKey(cleanToken);
        if (!canon || LIGHTWEIGHT_OCL_KEYWORDS.has(canon)) continue;
        pushHint({
          rawTarget: qMatch[1],
          normalizedTarget: cleanToken,
          canonicalKey: canon,
          kind: 'config_or_external',
          isNumericDispatch: /^\d{3,6}$/.test(cleanToken),
          linePreview: trimmed.slice(0, 140),
        });
      }
    }

    // Update block conditional nesting if line opens a multi-line IF/WHERE block without END IF on the same line
    if (
      /^(?:IF|WHERE)\b/i.test(trimmed) &&
      !/\bEND\s+(?:IF|WHERE)\b/i.test(trimmed) &&
      !/\bENDIF\b/i.test(trimmed)
    ) {
      conditionalDepth++;
    }
  }

  return {
    filename: entry.filename,
    baseName: entry.baseName,
    canonicalKey: entry.canonicalKey,
    relativePath: entry.relativePath,
    isDotS: entry.isDotS,
    headerScriptName: dotSMeta.scriptName,
    cdnAliases: Array.from(cdnAliasSet),
    dnisHints: Array.from(dnisHintSet),
    normalizedAliases: Array.from(aliasSet),
    entryPointHints: Array.from(entryPointHintSet),
    isStrongExternalEntry: entryPointHintSet.size > 0 && !dotSMeta.isMasterHint,
    isMasterCandidate: dotSMeta.isMasterHint,
    outgoingHints,
    hasDynamicDispatch: dynamicVarNames.size > 0,
    dynamicVariableNames: Array.from(dynamicVarNames),
    declaredVariables: Array.from(declaredVars),
  };
}

/**
 * Performs a lightweight metadata/index pass over ALL supported script files in the assigned folder
 * without full Mermaid/callflow graph construction. Extracts canonical keys, normalized aliases,
 * header script names, CDN/DNIS aliases, entry-point signals, lightweight outgoing target hints
 * (static, conditional, dynamic/variable, config/numeric dispatch), and ambiguity markers.
 */
export async function buildFolderMetadataIndex(
  pool: FolderScriptPool,
  options?: {
    batchSize?: number;
  }
): Promise<FolderMetadataIndex> {
  // Deduplicate exact canonicalKey (preferring .s files as ordered in pool.entries)
  // while detecting duplicate .s files that collide on the same canonical basename.
  const uniqueEntries: FolderScriptFileEntry[] = [];
  const seenKeys = new Set<string>();
  const duplicateDotSByKey = new Map<string, string[]>();

  for (const entry of pool.entries) {
    if (!entry.canonicalKey) continue;
    if (entry.isDotS) {
      const dupList = duplicateDotSByKey.get(entry.canonicalKey) || [];
      dupList.push(entry.relativePath);
      duplicateDotSByKey.set(entry.canonicalKey, dupList);
    }
    if (seenKeys.has(entry.canonicalKey)) continue;
    seenKeys.add(entry.canonicalKey);
    uniqueEntries.push(entry);
  }

  const batchSize = Math.max(10, options?.batchSize ?? 40);
  const records: FolderScriptMetadataRecord[] = [];
  const byCanonicalKey = new Map<string, FolderScriptMetadataRecord>();

  for (let i = 0; i < uniqueEntries.length; i += batchSize) {
    const batch = uniqueEntries.slice(i, i + batchSize);
    const batchRecords = await Promise.all(
      batch.map(async (entry): Promise<FolderScriptMetadataRecord> => {
        if (isVisioFilename(entry.filename)) {
          return {
            filename: entry.filename,
            baseName: entry.baseName,
            canonicalKey: entry.canonicalKey,
            relativePath: entry.relativePath,
            isDotS: false,
            cdnAliases: [],
            dnisHints: [],
            normalizedAliases: [entry.canonicalKey],
            entryPointHints: [],
            isStrongExternalEntry: false,
            isMasterCandidate: /\b(?:main|master(?:script)?)\b/i.test(entry.baseName),
            outgoingHints: [],
            hasDynamicDispatch: false,
            dynamicVariableNames: [],
            declaredVariables: [],
          };
        }
        try {
          const text = await readScriptFileText(entry.file);
          return extractLightweightMetadataFromText(entry, text);
        } catch {
          return {
            filename: entry.filename,
            baseName: entry.baseName,
            canonicalKey: entry.canonicalKey,
            relativePath: entry.relativePath,
            isDotS: entry.isDotS,
            cdnAliases: [],
            dnisHints: [],
            normalizedAliases: [entry.canonicalKey],
            entryPointHints: [],
            isStrongExternalEntry: false,
            isMasterCandidate: /\b(?:main|master(?:script)?)\b/i.test(entry.baseName),
            outgoingHints: [],
            hasDynamicDispatch: false,
            dynamicVariableNames: [],
            declaredVariables: [],
            readError: true,
          };
        }
      })
    );

    for (const rec of batchRecords) {
      records.push(rec);
      byCanonicalKey.set(rec.canonicalKey, rec);
    }

    if (i + batchSize < uniqueEntries.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  const aliasToCanonicalKeys = new Map<string, string[]>();
  const registerAlias = (alias: string, canonicalKey: string) => {
    const clean = canonicalScriptMatchKey(alias);
    if (!clean) return;
    const list = aliasToCanonicalKeys.get(clean) || [];
    if (!list.includes(canonicalKey)) {
      list.push(canonicalKey);
      aliasToCanonicalKeys.set(clean, list);
    }
  };

  for (const rec of records) {
    for (const alias of rec.normalizedAliases) {
      registerAlias(alias, rec.canonicalKey);
    }
  }

  const ambiguousAliases = new Set<string>();
  for (const [alias, keys] of aliasToCanonicalKeys.entries()) {
    if (keys.length > 1) {
      ambiguousAliases.add(alias);
    }
  }
  for (const [canonKey, paths] of duplicateDotSByKey.entries()) {
    if (paths.length > 1) {
      ambiguousAliases.add(canonKey);
    }
  }

  return {
    folderName: pool.folderName,
    totalFilesIndexed: records.length,
    records,
    byCanonicalKey,
    aliasToCanonicalKeys,
    ambiguousAliases,
  };
}

/**
 * Looks up a target reference against the folder pool and metadata index safely:
 * 1. Exact unambiguous canonical basename match (strongest signal).
 * 2. Unambiguous metadata/header/CDN alias match.
 * 3. Never auto-matches when multiple files collide on the same alias (returns isAmbiguous: true).
 */
export function findSafeAliasMatchInFolderIndex(
  pool: FolderScriptPool,
  metadataIndex: FolderMetadataIndex | null | undefined,
  targetRef: string
): FolderAliasMatchResult {
  const cleanRef = stripKnownScriptExtension(targetRef);
  const targetKey = canonicalScriptMatchKey(cleanRef);
  if (!targetKey) {
    return {
      entry: null,
      matchedVia: 'none',
      isAmbiguous: false,
      candidateCanonicalKeys: [],
      candidateFilenames: [],
    };
  }

  // 1. Exact canonical basename match
  const exactPoolEntry = pool.byCanonicalKey.get(targetKey);
  if (exactPoolEntry) {
    const aliasCandidates = metadataIndex?.aliasToCanonicalKeys.get(targetKey) || [targetKey];
    const hasExactBasenameDuplicate =
      pool.entries.filter((e) => e.isDotS && e.canonicalKey === targetKey).length > 1;
    if (hasExactBasenameDuplicate) {
      const candidateFilenames = pool.entries
        .filter((e) => e.isDotS && e.canonicalKey === targetKey)
        .map((e) => e.relativePath);
      return {
        entry: null,
        matchedVia: 'none',
        isAmbiguous: true,
        candidateCanonicalKeys: [targetKey],
        candidateFilenames,
      };
    }
    return {
      entry: exactPoolEntry,
      matchedVia: 'exact_basename',
      isAmbiguous: false,
      candidateCanonicalKeys: aliasCandidates,
      candidateFilenames: [exactPoolEntry.filename],
    };
  }

  // 2. Metadata/header/CDN alias lookup
  if (metadataIndex) {
    const candidateKeys = metadataIndex.aliasToCanonicalKeys.get(targetKey) || [];
    if (candidateKeys.length === 1) {
      const matchedEntry = pool.byCanonicalKey.get(candidateKeys[0]) || null;
      if (matchedEntry) {
        return {
          entry: matchedEntry,
          matchedVia: 'metadata_alias',
          isAmbiguous: false,
          candidateCanonicalKeys: candidateKeys,
          candidateFilenames: [matchedEntry.filename],
        };
      }
    } else if (candidateKeys.length > 1) {
      const candidateFilenames = candidateKeys.map(
        (k) => metadataIndex.byCanonicalKey.get(k)?.filename || k
      );
      return {
        entry: null,
        matchedVia: 'none',
        isAmbiguous: true,
        candidateCanonicalKeys: candidateKeys,
        candidateFilenames,
      };
    }
  }

  return {
    entry: null,
    matchedVia: 'none',
    isAmbiguous: false,
    candidateCanonicalKeys: [],
    candidateFilenames: [],
  };
}

/**
 * Derives the active root set for folder reachability classification from:
 * - explicit user-selected start scripts
 * - already loaded workspace modules (seeds/master)
 * - master/main-style folder candidates
 * - configured entryScriptKeys
 * - strongly indicated external entry scripts from folder metadata
 */
export function deriveActiveRootSet(options: {
  pool: FolderScriptPool;
  metadataIndex: FolderMetadataIndex;
  seedModules?: ScriptModule[];
  loadedModules?: ScriptModule[];
  selectedStartKeys?: string[];
  entryScriptKeys?: string[];
  masterScriptNumber?: string;
}): FolderRootSetEntry[] {
  const {
    pool,
    metadataIndex,
    seedModules = [],
    loadedModules = [],
    selectedStartKeys = [],
    entryScriptKeys = [],
    masterScriptNumber,
  } = options;

  const loadedCanonicalKeys = new Set<string>();
  for (const mod of loadedModules) {
    const numKey = canonicalScriptMatchKey(mod.scriptNumber);
    if (numKey) loadedCanonicalKeys.add(numKey);
    if (mod.sourceFilename) {
      const fileKey = canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename));
      if (fileKey) loadedCanonicalKeys.add(fileKey);
    }
    if (mod.cdnAlias) {
      const cdnKey = canonicalScriptMatchKey(mod.cdnAlias);
      if (cdnKey) loadedCanonicalKeys.add(cdnKey);
    }
  }

  const rootByKey = new Map<string, FolderRootSetEntry>();

  const registerRoot = (
    rawKey: string,
    label: string,
    source: FolderRootSource,
    isActiveTraversalRoot: boolean
  ) => {
    const canon = canonicalScriptMatchKey(rawKey);
    if (!canon) return;
    const existing = rootByKey.get(canon);
    if (existing) {
      if (isActiveTraversalRoot && !existing.isActiveTraversalRoot) {
        existing.isActiveTraversalRoot = true;
      }
      return;
    }
    rootByKey.set(canon, {
      canonicalKey: canon,
      label: label || rawKey,
      source,
      isActiveTraversalRoot,
    });
  };

  // 1. Explicitly user-selected start scripts
  for (const startKey of selectedStartKeys) {
    const match = findSafeAliasMatchInFolderIndex(pool, metadataIndex, startKey);
    const resolvedKey = match.entry?.canonicalKey || canonicalScriptMatchKey(startKey);
    registerRoot(resolvedKey, match.entry?.filename || startKey, 'explicit_start', true);
  }

  // 2. Seed / already loaded entry modules
  for (const mod of seedModules) {
    const fileKey = mod.sourceFilename
      ? canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename))
      : '';
    const numKey = canonicalScriptMatchKey(mod.scriptNumber);
    const resolvedKey =
      (fileKey && metadataIndex.byCanonicalKey.has(fileKey) ? fileKey : '') ||
      (numKey && metadataIndex.byCanonicalKey.has(numKey) ? numKey : '') ||
      fileKey ||
      numKey;
    if (resolvedKey) {
      registerRoot(
        resolvedKey,
        mod.sourceFilename || mod.scriptNumber,
        mod.isMaster ? 'master_candidate' : 'loaded_module',
        true
      );
    }
  }

  // 3. Explicit masterScriptNumber or Main/Master folder candidate
  if (masterScriptNumber) {
    const match = findSafeAliasMatchInFolderIndex(pool, metadataIndex, masterScriptNumber);
    const resolvedKey = match.entry?.canonicalKey || canonicalScriptMatchKey(masterScriptNumber);
    if (resolvedKey) {
      registerRoot(
        resolvedKey,
        match.entry?.filename || masterScriptNumber,
        'master_candidate',
        loadedCanonicalKeys.has(resolvedKey) ||
          loadedCanonicalKeys.has(canonicalScriptMatchKey(masterScriptNumber))
      );
    }
  }
  const masterPoolCandidate = findEntryMainFileInFolderPool(pool);
  if (masterPoolCandidate) {
    registerRoot(
      masterPoolCandidate.canonicalKey,
      masterPoolCandidate.filename,
      'master_candidate',
      loadedCanonicalKeys.has(masterPoolCandidate.canonicalKey)
    );
  }

  // 4. Configured external / additional entry scripts (distinct from primary active traversal roots unless explicitly started)
  for (const configuredKey of entryScriptKeys) {
    const match = findSafeAliasMatchInFolderIndex(pool, metadataIndex, configuredKey);
    const resolvedKey = match.entry?.canonicalKey || canonicalScriptMatchKey(configuredKey);
    if (resolvedKey) {
      registerRoot(
        resolvedKey,
        match.entry?.filename || configuredKey,
        'configured_entry',
        false
      );
    }
  }

  // 5. Strongly indicated external entry scripts discovered via metadata scan
  for (const rec of metadataIndex.records) {
    if (rec.isStrongExternalEntry) {
      registerRoot(
        rec.canonicalKey,
        rec.filename,
        'external_entry_metadata',
        false
      );
    }
  }

  return Array.from(rootByKey.values());
}

function extractDynamicVariableStemTokens(varName: string): string[] {
  const stripped = varName
    .toLowerCase()
    .replace(/^(?:gv_|lv_|cv_|sys_|var_|call_var_|default_|target_|next_|dest_|script_|flow_)+/i, '')
    .replace(/(?:_var|_target|_script|_flow|_name|_dest|_id)$/i, '');
  return stripped
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 4 && !LIGHTWEIGHT_OCL_KEYWORDS.has(tok));
}

/**
 * Classifies every file in the assigned folder pool using the lightweight folder metadata index,
 * active root set, and current loaded workspace modules.
 * Cleanly separates workspace loading state (`isLoaded`, `analysisDepth`) from reachability classification.
 */
export function classifyFolderScripts(options: {
  pool: FolderScriptPool;
  metadataIndex: FolderMetadataIndex;
  loadedModules: ScriptModule[];
  seedModules?: ScriptModule[];
  mode: 'connected' | 'all';
  selectedStartKeys?: string[];
  entryScriptKeys?: string[];
  masterScriptNumber?: string;
}): FolderClassificationReport {
  const {
    pool,
    metadataIndex,
    loadedModules,
    seedModules = [],
    mode,
    selectedStartKeys = [],
    entryScriptKeys = [],
    masterScriptNumber,
  } = options;

  const activeRootSet = deriveActiveRootSet({
    pool,
    metadataIndex,
    seedModules,
    loadedModules,
    selectedStartKeys,
    entryScriptKeys,
    masterScriptNumber,
  });

  // Track which folder records are loaded into the current workspace graph
  const loadedCanonicalKeys = new Set<string>();
  const loadedFilenamesLower = new Set<string>();
  for (const mod of loadedModules) {
    const numKey = canonicalScriptMatchKey(mod.scriptNumber);
    if (numKey) loadedCanonicalKeys.add(numKey);
    if (mod.sourceFilename) {
      loadedFilenamesLower.add(mod.sourceFilename.toLowerCase());
      const fileKey = canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename));
      if (fileKey) loadedCanonicalKeys.add(fileKey);
    }
    if (mod.cdnAlias) {
      const cdnKey = canonicalScriptMatchKey(mod.cdnAlias);
      if (cdnKey) loadedCanonicalKeys.add(cdnKey);
    }
  }

  // Also map configured_entry keys for high-confidence external entry recognition
  const configuredEntryKeys = new Set<string>();
  for (const root of activeRootSet) {
    if (root.source === 'configured_entry') {
      configuredEntryKeys.add(root.canonicalKey);
    }
  }

  // Build incoming reference graph across ALL indexed records
  interface IncomingEdge {
    fromFilename: string;
    fromCanonicalKey: string;
    fromIsLoaded: boolean;
    kind: FolderReferenceKind;
    matchedVia: 'exact_basename' | 'metadata_alias' | 'dynamic_prefix' | 'dynamic_stem';
    isAmbiguous: boolean;
    ambiguousCandidates: string[];
    rawTarget: string;
    variableName?: string;
    isNumericDispatch?: boolean;
  }

  const incomingByTarget = new Map<string, IncomingEdge[]>();
  const outgoingStaticGraph = new Map<string, Set<string>>();

  const addIncoming = (targetKey: string, edge: IncomingEdge) => {
    if (targetKey === edge.fromCanonicalKey) return;
    const list = incomingByTarget.get(targetKey) || [];
    const exists = list.some(
      (e) =>
        e.fromCanonicalKey === edge.fromCanonicalKey &&
        e.kind === edge.kind &&
        e.rawTarget === edge.rawTarget
    );
    if (!exists) {
      list.push(edge);
      incomingByTarget.set(targetKey, list);
    }
  };

  let anyLoadedHasUnresolvedDynamic = false;

  for (const rec of metadataIndex.records) {
    const fromIsLoaded =
      loadedCanonicalKeys.has(rec.canonicalKey) ||
      loadedFilenamesLower.has(rec.filename.toLowerCase());

    for (const hint of rec.outgoingHints) {
      // 1. Direct or alias target resolution
      const exactEntry = pool.byCanonicalKey.get(hint.canonicalKey);
      const aliasTargets = metadataIndex.aliasToCanonicalKeys.get(hint.canonicalKey) || [];
      let matchedTargets: string[] = [];
      let matchedVia: IncomingEdge['matchedVia'] = 'exact_basename';
      let isAmbiguous = false;
      let ambiguousCandidates: string[] = [];

      if (exactEntry && metadataIndex.byCanonicalKey.has(exactEntry.canonicalKey)) {
        const dupCount = pool.entries.filter(
          (e) => e.isDotS && e.canonicalKey === exactEntry.canonicalKey
        ).length;
        matchedTargets = [exactEntry.canonicalKey];
        matchedVia = 'exact_basename';
        if (dupCount > 1) {
          isAmbiguous = true;
          ambiguousCandidates = pool.entries
            .filter((e) => e.isDotS && e.canonicalKey === exactEntry.canonicalKey)
            .map((e) => e.relativePath);
        }
      } else if (aliasTargets.length > 0) {
        matchedTargets = aliasTargets;
        matchedVia = 'metadata_alias';
        isAmbiguous = aliasTargets.length > 1;
        if (isAmbiguous) {
          ambiguousCandidates = aliasTargets.map(
            (k) => metadataIndex.byCanonicalKey.get(k)?.filename || k
          );
        }
      }

      if (matchedTargets.length > 0) {
        for (const targetKey of matchedTargets) {
          addIncoming(targetKey, {
            fromFilename: rec.filename,
            fromCanonicalKey: rec.canonicalKey,
            fromIsLoaded,
            kind: hint.kind,
            matchedVia,
            isAmbiguous,
            ambiguousCandidates,
            rawTarget: hint.rawTarget,
            variableName: hint.variableName,
            isNumericDispatch: hint.isNumericDispatch,
          });
          if (hint.kind === 'static_direct' || hint.kind === 'conditional_static') {
            const set = outgoingStaticGraph.get(rec.canonicalKey) || new Set<string>();
            set.add(targetKey);
            outgoingStaticGraph.set(rec.canonicalKey, set);
          }
        }
        continue;
      }

      // 2. Dynamic prefix match (e.g. "generic_service_" + lv_id)
      if (hint.kind === 'dynamic_variable' && hint.dynamicPrefix && hint.dynamicPrefix.length >= 3) {
        const prefixMatches = metadataIndex.records.filter(
          (cand) =>
            cand.canonicalKey !== rec.canonicalKey &&
            (cand.canonicalKey.startsWith(hint.dynamicPrefix!) ||
              cand.normalizedAliases.some((a) => a.startsWith(hint.dynamicPrefix!)))
        );
        if (prefixMatches.length > 0) {
          for (const cand of prefixMatches) {
            addIncoming(cand.canonicalKey, {
              fromFilename: rec.filename,
              fromCanonicalKey: rec.canonicalKey,
              fromIsLoaded,
              kind: 'dynamic_variable',
              matchedVia: 'dynamic_prefix',
              isAmbiguous: prefixMatches.length > 1,
              ambiguousCandidates:
                prefixMatches.length > 1 ? prefixMatches.map((m) => m.filename) : [],
              rawTarget: hint.rawTarget,
              variableName: hint.variableName,
            });
          }
          continue;
        }
      }

      // 3. Dynamic variable stem heuristic (e.g. EXECUTE gv_after_hours -> generic_after_hours_flow.s)
      if (hint.kind === 'dynamic_variable' && hint.variableName) {
        if (fromIsLoaded) anyLoadedHasUnresolvedDynamic = true;
        const stems = extractDynamicVariableStemTokens(hint.variableName);
        if (stems.length > 0) {
          const stemMatches = metadataIndex.records.filter((cand) => {
            if (cand.canonicalKey === rec.canonicalKey) return false;
            return stems.some(
              (stem) =>
                cand.canonicalKey.includes(stem) ||
                cand.normalizedAliases.some((a) => a.includes(stem))
            );
          });
          for (const cand of stemMatches) {
            addIncoming(cand.canonicalKey, {
              fromFilename: rec.filename,
              fromCanonicalKey: rec.canonicalKey,
              fromIsLoaded,
              kind: 'dynamic_variable',
              matchedVia: 'dynamic_stem',
              isAmbiguous: stemMatches.length > 1,
              ambiguousCandidates:
                stemMatches.length > 1 ? stemMatches.map((m) => m.filename) : [],
              rawTarget: hint.rawTarget,
              variableName: hint.variableName,
            });
          }
        }
      }
    }
  }

  // Also add static edges from parsed workspace modules (covers Visio / complex multi-line syntax)
  for (const mod of loadedModules) {
    const fromKey =
      (mod.sourceFilename &&
        canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename))) ||
      canonicalScriptMatchKey(mod.scriptNumber);
    if (!fromKey) continue;
    const fromLabel = mod.sourceFilename || mod.scriptNumber;
    const outRefs = new Set<string>(mod.outgoingNumbers);
    for (const rule of mod.rules) {
      if (rule.targetNumber) outRefs.add(rule.targetNumber);
      for (const ch of rule.choices) {
        if (ch.targetNumber) outRefs.add(ch.targetNumber);
      }
    }
    for (const ref of outRefs) {
      const match = findSafeAliasMatchInFolderIndex(pool, metadataIndex, ref);
      const targets = match.entry
        ? [match.entry.canonicalKey]
        : match.isAmbiguous
        ? match.candidateCanonicalKeys
        : [];
      for (const targetKey of targets) {
        addIncoming(targetKey, {
          fromFilename: fromLabel,
          fromCanonicalKey: fromKey,
          fromIsLoaded: true,
          kind: 'static_direct',
          matchedVia: match.matchedVia === 'metadata_alias' ? 'metadata_alias' : 'exact_basename',
          isAmbiguous: match.isAmbiguous,
          ambiguousCandidates: match.isAmbiguous ? match.candidateFilenames : [],
          rawTarget: ref,
        });
        const set = outgoingStaticGraph.get(fromKey) || new Set<string>();
        set.add(targetKey);
        outgoingStaticGraph.set(fromKey, set);
      }
    }
  }

  // Compute reachability from ACTIVE traversal roots (used especially in mode === 'all' to separate
  // root-reachable scripts from other loaded scripts)
  const reachableFromActiveRoots = new Set<string>();
  const bfsQueue: string[] = [];
  for (const root of activeRootSet) {
    if (root.isActiveTraversalRoot && !reachableFromActiveRoots.has(root.canonicalKey)) {
      reachableFromActiveRoots.add(root.canonicalKey);
      bfsQueue.push(root.canonicalKey);
    }
  }
  // In connected mode, every module currently loaded via connected traversal belongs to the active loaded chain
  if (mode === 'connected') {
    for (const k of loadedCanonicalKeys) {
      if (!reachableFromActiveRoots.has(k)) {
        reachableFromActiveRoots.add(k);
        bfsQueue.push(k);
      }
    }
  }
  while (bfsQueue.length > 0) {
    const curr = bfsQueue.shift()!;
    const neighbors = outgoingStaticGraph.get(curr);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (!reachableFromActiveRoots.has(next)) {
        reachableFromActiveRoots.add(next);
        bfsQueue.push(next);
      }
    }
  }

  const entries: FolderScriptClassificationEntry[] = [];
  const byCanonicalKey: Record<string, FolderScriptClassificationEntry> = {};

  for (const rec of metadataIndex.records) {
    const isLoaded =
      loadedCanonicalKeys.has(rec.canonicalKey) ||
      loadedFilenamesLower.has(rec.filename.toLowerCase());
    const analysisDepth: FolderScriptAnalysisDepth = isLoaded ? 'parsed' : 'indexed';
    const incoming = incomingByTarget.get(rec.canonicalKey) || [];

    const staticOrConditionalIncoming = incoming.filter(
      (e) => e.kind === 'static_direct' || e.kind === 'conditional_static'
    );
    const dynamicOrConfigIncoming = incoming.filter(
      (e) => e.kind === 'dynamic_variable' || e.kind === 'config_or_external'
    );

    const isConfiguredEntry = configuredEntryKeys.has(rec.canonicalKey);
    const referencedBy = Array.from(new Set(incoming.map((e) => e.fromFilename)));
    const referenceKinds = Array.from(
      new Set<FolderReferenceKind>([
        ...incoming.map((e) => e.kind),
        ...(rec.isStrongExternalEntry || isConfiguredEntry ? (['external_entry_hint'] as const) : []),
      ])
    );

    const hasAmbiguousIncoming = incoming.some((e) => e.isAmbiguous);
    const hasAmbiguousAlias = rec.normalizedAliases.some((a) =>
      metadataIndex.ambiguousAliases.has(a)
    );
    const isAmbiguous = hasAmbiguousIncoming || hasAmbiguousAlias;
    const ambiguousAliases = isAmbiguous
      ? Array.from(
          new Set([
            ...rec.normalizedAliases.filter((a) => metadataIndex.ambiguousAliases.has(a)),
            ...incoming
              .filter((e) => e.isAmbiguous && e.rawTarget)
              .map((e) => canonicalScriptMatchKey(e.rawTarget) || e.rawTarget),
          ])
        ).filter(Boolean)
      : undefined;
    const ambiguousCandidates = isAmbiguous
      ? Array.from(
          new Set([
            ...incoming.flatMap((e) => e.ambiguousCandidates),
            ...rec.normalizedAliases.flatMap((a) =>
              (metadataIndex.aliasToCanonicalKeys.get(a) || [])
                .filter((k) => k !== rec.canonicalKey)
                .map((k) => metadataIndex.byCanonicalKey.get(k)?.filename || k)
            ),
          ])
        )
      : undefined;

    let status: FolderScriptClassificationStatus;
    let confidence: FolderClassificationConfidence;
    let confidenceReason: string;
    let classificationSource: string;
    let notLoadedReason: string | undefined;

    if (isLoaded && (mode === 'connected' || reachableFromActiveRoots.has(rec.canonicalKey))) {
      status = 'loaded_from_active_root_set';
      confidence = 'high';
      confidenceReason =
        'Direkt über die aktive Root-Set-Traversierung geladen und vollständig geparst.';
      classificationSource = 'active_root_traversal';
      notLoadedReason = undefined;
    } else if (
      (isConfiguredEntry || rec.isStrongExternalEntry) &&
      staticOrConditionalIncoming.length === 0
    ) {
      status = 'likely_external_entry';
      confidence =
        isConfiguredEntry || rec.entryPointHints.length >= 2 || rec.cdnAliases.length > 0
          ? 'high'
          : 'medium';
      if (isConfiguredEntry) {
        confidenceReason = 'Als zusätzliches Einstiegsskript im aktiven Root-Set konfiguriert.';
      } else if (rec.cdnAliases.length > 0 && rec.entryPointHints.length >= 2) {
        confidenceReason = `Starke externe Einstiegsmetadaten mit CDN/DNIS erkannt (${rec.entryPointHints.slice(0, 2).join(', ')}).`;
      } else if (rec.cdnAliases.length > 0) {
        confidenceReason = `Eindeutige CDN/DNIS-Einstiegsmetadaten erkannt (${rec.cdnAliases.slice(0, 2).join(', ')}).`;
      } else if (rec.entryPointHints.length >= 2) {
        confidenceReason = `Mehrere externe Einstiegshinweise erkannt (${rec.entryPointHints.slice(0, 2).join(', ')}).`;
      } else {
        confidenceReason = `Einzelner externer Einstiegshinweis ohne CDN/DNIS-Metadaten (${rec.entryPointHints[0] || 'Einstiegssignal'}).`;
      }
      classificationSource = isConfiguredEntry
        ? 'configured_entry_root'
        : 'folder_metadata_entry_signal';
      notLoadedReason = isLoaded
        ? undefined
        : `Im aktuellen verbundenen Import nicht geladen: ${
            isConfiguredEntry
              ? 'Als zusätzliches Einstiegsskript (Root-Set) konfiguriert'
              : rec.entryPointHints.slice(0, 2).join(', ')
          }.`;
    } else if (staticOrConditionalIncoming.length > 0) {
      status = 'referenced_but_not_reachable_from_active_root_set';
      const hasAmbiguousStatic = staticOrConditionalIncoming.some((e) => e.isAmbiguous);
      const hasExactStatic = staticOrConditionalIncoming.some(
        (e) => e.matchedVia === 'exact_basename' && !e.isAmbiguous
      );
      confidence = hasAmbiguousStatic ? 'low' : hasExactStatic ? 'high' : 'medium';
      if (hasAmbiguousStatic) {
        const aliasLabel =
          ambiguousAliases && ambiguousAliases.length > 0
            ? ` über Alias „${ambiguousAliases.slice(0, 2).join(', ')}“`
            : '';
        confidenceReason = `Mehrdeutige Alias-Kollision${aliasLabel} mit ${(ambiguousCandidates || []).slice(0, 3).join(', ') || 'weiteren Kandidaten'} — keine sichere Einzelzuordnung.`;
      } else if (hasExactStatic) {
        confidenceReason = `Exakter statischer Basisnamen-Treffer durch ${referencedBy.slice(0, 2).join(', ')}.`;
      } else {
        confidenceReason = `Eindeutiger Metadaten-/Alias-Treffer ohne exakten Basisnamen durch ${referencedBy.slice(0, 2).join(', ')}.`;
      }
      classificationSource = hasAmbiguousStatic
        ? 'ambiguous_alias_collision'
        : 'folder_metadata_static_graph';
      if (!isLoaded) {
        const aliasPart =
          ambiguousAliases && ambiguousAliases.length > 0
            ? ` über „${ambiguousAliases.slice(0, 2).join(', ')}“`
            : '';
        notLoadedReason = hasAmbiguousStatic
          ? `Mehrdeutige Alias-Kollision${aliasPart} (${(ambiguousCandidates || []).slice(0, 3).join(', ')}) bei Referenz aus ${referencedBy.slice(0, 2).join(', ') || 'Ordner-Index'} — aus Sicherheitsgründen nicht automatisch geladen.`
          : `Referenziert durch ${referencedBy.slice(0, 2).join(', ')}, aber im aktuellen verbundenen Import nicht vom aktiven Root-Set erreichbar.`;
      }
    } else if (dynamicOrConfigIncoming.length > 0) {
      status = 'dynamically_or_indirectly_referenced';
      const hasAmbiguousDyn = dynamicOrConfigIncoming.some((e) => e.isAmbiguous);
      const hasStrongDyn = dynamicOrConfigIncoming.some(
        (e) =>
          (e.matchedVia === 'exact_basename' || e.matchedVia === 'metadata_alias') && !e.isAmbiguous
      );
      const hasOnlyStem = dynamicOrConfigIncoming.every((e) => e.matchedVia === 'dynamic_stem');
      confidence = hasAmbiguousDyn || hasOnlyStem ? 'low' : hasStrongDyn ? 'medium' : 'medium';
      const hasExactDynamicVar = dynamicOrConfigIncoming.some(
        (e) => e.kind === 'dynamic_variable' && e.matchedVia === 'exact_basename' && !e.isAmbiguous
      );
      if (hasExactDynamicVar) {
        confidence = 'high';
      }
      const hasDynamicVar = dynamicOrConfigIncoming.some((e) => e.kind === 'dynamic_variable');
      const hasNumericDispatch = dynamicOrConfigIncoming.some((e) => e.isNumericDispatch);
      const firstDyn = dynamicOrConfigIncoming[0];
      if (hasExactDynamicVar) {
        confidenceReason = `Exakter Basisnamen-Treffer aus zugewiesenem Wert der dynamischen Variable „${firstDyn.variableName || firstDyn.rawTarget}“ in ${firstDyn.fromFilename}.`;
      } else if (hasAmbiguousDyn) {
        const aliasLabel =
          ambiguousAliases && ambiguousAliases.length > 0
            ? ` (${ambiguousAliases.slice(0, 2).join(', ')})`
            : '';
        confidenceReason = `Mehrdeutige Alias-Kollision${aliasLabel} bei indirekter Referenz aus ${firstDyn.fromFilename}.`;
      } else if (hasOnlyStem) {
        confidenceReason = `Nur heuristischer Variablen-Stamm-Treffer („${firstDyn.variableName || firstDyn.rawTarget}“ in ${firstDyn.fromFilename}) ohne explizites Zielliteral.`;
      } else if (hasDynamicVar) {
        confidenceReason = `Indirekter Variablen-/Präfix-Verweis über „${firstDyn.variableName || firstDyn.rawTarget}“ in ${firstDyn.fromFilename} ohne direkte Traversierung.`;
      } else if (hasNumericDispatch) {
        confidenceReason = `Numerischer CDN-/Route-Dispatch (${firstDyn.rawTarget}) in ${firstDyn.fromFilename} ohne direkte Traversierung.`;
      } else {
        confidenceReason = `Konfigurations- oder Lookup-Referenz in ${firstDyn.fromFilename} ohne direkte Traversierung.`;
      }
      classificationSource = hasDynamicVar
        ? 'dynamic_variable_dispatch'
        : hasNumericDispatch
        ? 'numeric_cdn_route_dispatch'
        : 'config_or_external_route_hint';
      if (!isLoaded) {
        if (hasDynamicVar && firstDyn.variableName) {
          notLoadedReason = hasOnlyStem
            ? `Heuristischer Stamm-Treffer über dynamische Variable „${firstDyn.variableName}“ in ${firstDyn.fromFilename} (im statischen verbundenen Import nicht automatisch geladen).`
            : `Indirekt über dynamische Variable „${firstDyn.variableName}“ in ${firstDyn.fromFilename} referenziert (im statischen verbundenen Import nicht automatisch geladen).`;
        } else if (hasNumericDispatch) {
          notLoadedReason = `Über numerisches Routing / CDN-Dispatch (${firstDyn.rawTarget}) in ${firstDyn.fromFilename} referenziert.`;
        } else {
          notLoadedReason = `Über Konfigurations- oder Route-Verweis in ${firstDyn.fromFilename} indirekt referenziert.`;
        }
      }
    } else if (isConfiguredEntry || rec.isStrongExternalEntry) {
      status = 'likely_external_entry';
      confidence = 'medium';
      confidenceReason = `Externer Einstiegshinweis ohne CDN/DNIS-Metadaten (${rec.entryPointHints[0] || 'Einstiegssignal'}).`;
      classificationSource = 'folder_metadata_entry_signal';
      notLoadedReason = isLoaded
        ? undefined
        : `Im aktuellen verbundenen Import nicht geladen: ${rec.entryPointHints.slice(0, 2).join(', ')}.`;
    } else {
      status = 'unreferenced_or_orphan_candidate';
      confidence = anyLoadedHasUnresolvedDynamic ? 'low' : 'medium';
      confidenceReason = anyLoadedHasUnresolvedDynamic
        ? 'Unaufgelöster dynamischer Aufruf an anderer Stelle im Workspace — eine Laufzeit-Aufrufbarkeit ist nicht ausgeschlossen.'
        : 'Im Ordner-Index keine statische, dynamische, Konfigurations- oder Einstiegsreferenz erkannt; externe Einstiege außerhalb des Ordners bleiben möglich.';
      classificationSource = 'folder_metadata_no_incoming_reference';
      notLoadedReason = isLoaded
        ? undefined
        : 'Im aktuellen verbundenen Import nicht geladen; im Ordner-Index keine statische, dynamische oder externe Einstiegsreferenz erkannt.';
    }

    const entryItem: FolderScriptClassificationEntry = {
      filename: rec.filename,
      baseName: rec.baseName,
      canonicalKey: rec.canonicalKey,
      relativePath: rec.relativePath,
      status,
      confidence,
      confidenceReason,
      classificationSource,
      isLoaded,
      analysisDepth,
      notLoadedReason,
      aliases: rec.normalizedAliases.filter((a) => a !== rec.canonicalKey),
      cdnAliases: rec.cdnAliases,
      entryPointHints: rec.entryPointHints,
      referencedBy,
      referenceKinds,
      isAmbiguous,
      ambiguousAliases: ambiguousAliases && ambiguousAliases.length > 0 ? ambiguousAliases : undefined,
      ambiguousCandidates: ambiguousCandidates && ambiguousCandidates.length > 0 ? ambiguousCandidates : undefined,
    };

    entries.push(entryItem);
    byCanonicalKey[rec.canonicalKey] = entryItem;
  }

  entries.sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));

  const counts: FolderClassificationCounts = {
    totalFiles: entries.length,
    loadedFromActiveRootSet: entries.filter((e) => e.status === 'loaded_from_active_root_set').length,
    referencedButNotReachable: entries.filter(
      (e) => e.status === 'referenced_but_not_reachable_from_active_root_set'
    ).length,
    likelyExternalEntry: entries.filter((e) => e.status === 'likely_external_entry').length,
    dynamicallyOrIndirectlyReferenced: entries.filter(
      (e) => e.status === 'dynamically_or_indirectly_referenced'
    ).length,
    unreferencedOrOrphanCandidate: entries.filter(
      (e) => e.status === 'unreferenced_or_orphan_candidate'
    ).length,
    loadedCount: entries.filter((e) => e.isLoaded).length,
    indexedOnlyCount: entries.filter((e) => !e.isLoaded).length,
    ambiguousCount: entries.filter((e) => e.isAmbiguous).length,
  };

  return {
    activeRootSet,
    counts,
    entries,
    byCanonicalKey,
  };
}

/**
 * Indexes all supported script files (.s, .txt, .aacc, .vsdx) from an assigned folder
 * without eagerly parsing all files into full workspace graphs. Prioritizes .s files when basenames collide.
 */
export function indexScriptFolderFiles(files: FileList | File[]): FolderScriptPool {
  const rawArr = Array.from(files);
  let detectedFolderName = '';

  const supportedFiles = rawArr.filter((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    if (!detectedFolderName && rel.includes('/')) {
      detectedFolderName = rel.split('/')[0].trim();
    }
    return isSupportedCallflowImportFilename(file.name);
  });

  // Sort so .s files come first and shorter/exact basenames take precedence
  const sorted = [...supportedFiles].sort((a, b) => {
    const aDotS = isAvayaDotSFilename(a.name) ? 0 : 1;
    const bDotS = isAvayaDotSFilename(b.name) ? 0 : 1;
    if (aDotS !== bDotS) return aDotS - bDotS;
    return a.name.length - b.name.length;
  });

  const entries: FolderScriptFileEntry[] = [];
  const byCanonicalKey = new Map<string, FolderScriptFileEntry>();
  const byNormalizedAlias = new Map<string, FolderScriptFileEntry>();

  for (const file of sorted) {
    const filename = file.name.trim();
    const baseName = stripKnownScriptExtension(filename);
    if (!baseName) continue;
    const canonicalKey = canonicalScriptMatchKey(baseName);
    if (!canonicalKey) continue;

    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || filename;
    const entry: FolderScriptFileEntry = {
      file,
      filename,
      baseName,
      canonicalKey,
      relativePath: rel,
      isDotS: isAvayaDotSFilename(filename),
    };

    entries.push(entry);

    if (!byCanonicalKey.has(canonicalKey)) {
      byCanonicalKey.set(canonicalKey, entry);
      byNormalizedAlias.set(canonicalKey, entry);
    }
  }

  return {
    folderName: detectedFolderName || 'Skript-Ordner',
    totalFilesScanned: entries.length,
    entries,
    byCanonicalKey,
    byNormalizedAlias,
  };
}

/**
 * Looks up `<Scriptname>.s` strictly by canonical filename key (spaces normalized to `_`,
 * case-insensitive, only known file extensions stripped — never fuzzy `_alt`/`_v2` or bare digit collisions).
 */
export function findMatchingFileInFolderPool(
  pool: FolderScriptPool,
  targetRef: string
): FolderScriptFileEntry | null {
  const cleanRef = stripKnownScriptExtension(targetRef);
  if (!cleanRef) return null;

  const exactKey = canonicalScriptMatchKey(cleanRef);
  if (exactKey && pool.byCanonicalKey.has(exactKey)) {
    return pool.byCanonicalKey.get(exactKey)!;
  }

  return null;
}

/**
 * Locates an explicit Main / Master entry script in an assigned folder pool
 * (e.g. `Main.s`, `Master.s`, `Masterscript.s`) so empty-studio folder imports
 * can start recursive connected resolution from a clear entry script.
 */
export function findEntryMainFileInFolderPool(
  pool: FolderScriptPool
): FolderScriptFileEntry | null {
  if (!pool || pool.entries.length === 0) return null;

  // Priority 1: exact canonical match for main / master / masterscript
  for (const exactKey of ['main', 'master', 'masterscript', 'master_routing']) {
    const hit = pool.byCanonicalKey.get(exactKey);
    if (hit) return hit;
  }

  // Priority 2: .s file whose basename contains explicit main/master token
  const explicitMatch = pool.entries.find((e) =>
    /(?:^|[_.\-\s])(?:main|master(?:script)?)(?:$|[_.\-\s])/i.test(e.baseName)
  );
  return explicitMatch || null;
}

/**
 * Recursively resolves and loads scripts from the assigned folder that are reachable along the
 * connected callflow chain starting from `initialModules`, then runs a lightweight all-folder
 * metadata/index classification pass so non-loaded files are accurately classified by reachability
 * and entry/reference signals rather than lumped together as unused.
 */
export async function autoResolveConnectedScriptsFromFolder(
  initialModules: ScriptModule[],
  pool: FolderScriptPool,
  options?: {
    externalEndpoints?: string[];
    avayaWaypoints?: string[];
    ignoredChecklistTargets?: string[];
    masterScriptNumber?: string;
    treatUnresolvedAsEndpoint?: boolean;
    selectedStartKeys?: string[];
    entryScriptKeys?: string[];
    metadataIndex?: FolderMetadataIndex;
    onProgress?: (loaded: number, total: number) => void;
  }
): Promise<FolderAutoResolveSummary> {
  let currentModules = [...initialModules];
  const externalSet = new Set(
    (options?.externalEndpoints || []).map((t) => canonicalScriptMatchKey(t))
  );
  const ignoredSet = new Set(
    (options?.ignoredChecklistTargets || []).map((t) => canonicalScriptMatchKey(t))
  );

  // Build (or reuse) lightweight all-folder metadata index for safe alias lookup & classification
  const metadataIndex = options?.metadataIndex || (await buildFolderMetadataIndex(pool));

  const attemptedRefKeys = new Set<string>();
  const loadedFilesSet = new Set<string>();
  const loadedCanonicalKeysSet = new Set<string>();
  const loadedScriptNumbers: string[] = [];
  const loadedFilenames: string[] = [];
  const matchedEntries: FolderMatchedEntry[] = [];
  const matchedEntryKeys = new Set<string>();
  const unmatchedTargetRefsMap = new Map<string, string>();

  // Mark already-loaded modules (including active root scripts) so they are recognized as loaded
  for (const mod of currentModules) {
    if (mod.sourceFilename) {
      loadedFilesSet.add(mod.sourceFilename.toLowerCase());
      loadedCanonicalKeysSet.add(canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename)));
    }
    loadedCanonicalKeysSet.add(canonicalScriptMatchKey(mod.scriptNumber));
    if (mod.cdnAlias) {
      loadedCanonicalKeysSet.add(canonicalScriptMatchKey(mod.cdnAlias));
    }
  }

  options?.onProgress?.(0, Math.max(1, pool.entries.length));

  let safetyRounds = 0;
  const MAX_ROUNDS = 450;

  while (safetyRounds < MAX_ROUNDS) {
    safetyRounds++;

    const presentKeys = new Set<string>();
    for (const m of currentModules) {
      presentKeys.add(canonicalScriptMatchKey(m.scriptNumber));
      if (m.sourceFilename) {
        presentKeys.add(canonicalScriptMatchKey(stripKnownScriptExtension(m.sourceFilename)));
      }
      if (m.cdnAlias) {
        presentKeys.add(canonicalScriptMatchKey(m.cdnAlias));
      }
    }

    const checklistState = detectMasterScriptChecklist(
      currentModules,
      options?.externalEndpoints || [],
      [],
      options?.masterScriptNumber,
      options?.ignoredChecklistTargets || [],
      options?.avayaWaypoints || []
    );

    const pendingTargets: string[] = [];
    const seenInRound = new Set<string>();

    const enqueueCandidate = (rawRef?: string) => {
      if (!rawRef) return;
      const clean = normalizeScriptRef(rawRef);
      if (!clean) return;
      const key = canonicalScriptMatchKey(clean);
      if (!key) return;
      if (presentKeys.has(key) || ignoredSet.has(key)) return;
      const safeMatch = findSafeAliasMatchInFolderIndex(pool, metadataIndex, clean);
      // Only skip externalSet if no safe matching file exists in the folder pool
      if (externalSet.has(key) && !safeMatch.entry) return;
      if (attemptedRefKeys.has(key) || seenInRound.has(key)) return;
      seenInRound.add(key);
      pendingTargets.push(clean);
    };

    // 1. All missing, waypoint, or external items from the recursive checklist
    // (real .s files in the folder ALWAYS take precedence over waypoint/endpoint heuristics)
    for (const item of checklistState.masterChecklist) {
      if (item.status === 'missing' || item.status === 'waypoint' || item.status === 'external') {
        enqueueCandidate(item.refKey);
      }
    }

    // 2. Any outgoing script references on loaded modules
    for (const mod of currentModules) {
      for (const outRef of mod.outgoingNumbers) {
        enqueueCandidate(outRef);
      }
      for (const rule of mod.rules) {
        if (rule.targetNumber) {
          enqueueCandidate(rule.targetNumber);
        }
        for (const ch of rule.choices) {
          if (ch.targetNumber) {
            enqueueCandidate(ch.targetNumber);
          }
        }
      }

      // 3. Static/conditional hints from metadata index for loaded modules when a stopword-named file
      // (e.g. Pause.s) or unambiguous header alias exists in the folder
      const modKey =
        (mod.sourceFilename &&
          canonicalScriptMatchKey(stripKnownScriptExtension(mod.sourceFilename))) ||
        canonicalScriptMatchKey(mod.scriptNumber);
      const rec = modKey ? metadataIndex.byCanonicalKey.get(modKey) : undefined;
      if (rec) {
        for (const hint of rec.outgoingHints) {
          if (hint.kind !== 'static_direct' && hint.kind !== 'conditional_static') continue;
          const safeMatch = findSafeAliasMatchInFolderIndex(pool, metadataIndex, hint.normalizedTarget);
          if (safeMatch.entry && !safeMatch.isAmbiguous) {
            enqueueCandidate(hint.normalizedTarget);
          }
        }
      }
    }

    if (pendingTargets.length === 0) {
      break;
    }

    let loadedAnyInThisRound = false;

    for (const targetRef of pendingTargets) {
      const targetKey = canonicalScriptMatchKey(targetRef);
      attemptedRefKeys.add(targetKey);

      const safeMatch = findSafeAliasMatchInFolderIndex(pool, metadataIndex, targetRef);
      // Never auto-load ambiguous matches unsafely; leave them for low-confidence classification
      if (safeMatch.isAmbiguous || !safeMatch.entry) {
        if (
          !safeMatch.isAmbiguous &&
          isValidScriptRef(targetRef) &&
          !isAnnouncementOrEndpointTargetName(targetRef) &&
          !classifyAvayaWaypointTarget(targetRef)
        ) {
          unmatchedTargetRefsMap.set(targetKey, targetRef);
        }
        continue;
      }

      const matchedEntry = safeMatch.entry;
      if (
        loadedFilesSet.has(matchedEntry.filename.toLowerCase()) ||
        loadedCanonicalKeysSet.has(matchedEntry.canonicalKey)
      ) {
        continue;
      }

      try {
        const canonicalPrimaryNumber = normalizeScriptRef(matchedEntry.baseName) || targetRef;
        const imported = await importCallflowFile(matchedEntry.file, {
          overridePrimaryScriptNumber: canonicalPrimaryNumber,
          overridePrimaryScriptName: matchedEntry.baseName || targetRef,
          isMasterHint: false,
        });

        if (imported.modules.length > 0) {
          currentModules = mergeScriptModulesRaw(currentModules, imported.modules);
          loadedAnyInThisRound = true;
          unmatchedTargetRefsMap.delete(targetKey);

          for (const m of imported.modules) {
            if (!loadedScriptNumbers.includes(m.scriptNumber)) {
              loadedScriptNumbers.push(m.scriptNumber);
            }
          }
          const lowerFile = matchedEntry.filename.toLowerCase();
          if (!loadedFilesSet.has(lowerFile)) {
            loadedFilesSet.add(lowerFile);
            loadedFilenames.push(matchedEntry.filename);
          }
          loadedCanonicalKeysSet.add(matchedEntry.canonicalKey);
          if (!matchedEntryKeys.has(targetKey)) {
            matchedEntryKeys.add(targetKey);
            matchedEntries.push({
              refKey: targetRef,
              filename: matchedEntry.filename,
              scriptNumber: imported.modules[0].scriptNumber,
              relativePath: matchedEntry.relativePath,
            });
          }
          options?.onProgress?.(loadedFilenames.length, Math.max(loadedFilenames.length, pendingTargets.length));
        } else {
          unmatchedTargetRefsMap.set(targetKey, targetRef);
        }
      } catch {
        unmatchedTargetRefsMap.set(targetKey, targetRef);
      }
    }

    if (!loadedAnyInThisRound) {
      break;
    }
  }

  // Run a single O(N) normalization pass once all rounds complete
  const normalizedWorkspace = buildScriptWorkspace(currentModules, {
    externalEndpoints: options?.externalEndpoints,
    avayaWaypoints: options?.avayaWaypoints,
    ignoredChecklistTargets: options?.ignoredChecklistTargets,
    masterScriptNumber: options?.masterScriptNumber,
    treatUnresolvedAsEndpoint: options?.treatUnresolvedAsEndpoint ?? false,
  });
  currentModules = normalizedWorkspace.modules;

  const finalPresentKeys = new Set<string>();
  for (const m of currentModules) {
    finalPresentKeys.add(canonicalScriptMatchKey(m.scriptNumber));
    if (m.sourceFilename) {
      finalPresentKeys.add(canonicalScriptMatchKey(stripKnownScriptExtension(m.sourceFilename)));
    }
    if (m.cdnAlias) {
      finalPresentKeys.add(canonicalScriptMatchKey(m.cdnAlias));
    }
  }
  const unmatchedTargetRefs = Array.from(unmatchedTargetRefsMap.entries())
    .filter(([k]) => !finalPresentKeys.has(k))
    .map(([, ref]) => ref);

  const unusedFolderFiles: FolderUnusedFileEntry[] = pool.entries
    .filter(
      (entry) =>
        !loadedFilesSet.has(entry.filename.toLowerCase()) &&
        !loadedCanonicalKeysSet.has(entry.canonicalKey) &&
        !finalPresentKeys.has(entry.canonicalKey)
    )
    .map((entry) => ({
      filename: entry.filename,
      baseName: entry.baseName,
      relativePath: entry.relativePath,
    }))
    .sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));

  const skippedLegacyFilesCount = unusedFolderFiles.length;

  const classificationReport = classifyFolderScripts({
    pool,
    metadataIndex,
    loadedModules: currentModules,
    seedModules: initialModules,
    mode: 'connected',
    selectedStartKeys: options?.selectedStartKeys,
    entryScriptKeys: options?.entryScriptKeys,
    masterScriptNumber: options?.masterScriptNumber || normalizedWorkspace.masterScriptNumber,
  });

  return {
    mode: 'connected',
    modules: currentModules,
    loadedScriptNumbers,
    loadedFilenames,
    matchedEntries,
    unmatchedTargetRefs,
    unusedFolderFiles,
    connectedScriptCount: loadedScriptNumbers.length,
    standaloneScriptNumbers: [],
    totalPoolFiles: pool.totalFilesScanned,
    skippedLegacyFilesCount,
    folderName: pool.folderName,
    activeRootSet: classificationReport.activeRootSet,
    classificationCounts: classificationReport.counts,
    classificationEntries: classificationReport.entries,
    classificationReport,
    metadataIndexSummary: {
      totalFilesIndexed: metadataIndex.totalFilesIndexed,
      ambiguousAliasCount: metadataIndex.ambiguousAliases.size,
      externalEntryCandidateCount: metadataIndex.records.filter((r) => r.isStrongExternalEntry).length,
    },
  };
}

/**
 * Loads and parses ALL supported script files (.s prioritized) from an assigned folder in
 * non-blocking batches, binds every unique script file into the workspace, and computes the
 * full root-set reachability classification report across the entire folder.
 */
export async function loadAllScriptsFromFolder(
  initialModules: ScriptModule[],
  pool: FolderScriptPool,
  options?: {
    externalEndpoints?: string[];
    avayaWaypoints?: string[];
    ignoredChecklistTargets?: string[];
    masterScriptNumber?: string;
    selectedStartKeys?: string[];
    entryScriptKeys?: string[];
    metadataIndex?: FolderMetadataIndex;
    onProgress?: (loaded: number, total: number) => void;
    batchSize?: number;
  }
): Promise<FolderAutoResolveSummary> {
  const existingKeys = new Set<string>();
  for (const m of initialModules) {
    existingKeys.add(canonicalScriptMatchKey(m.scriptNumber));
    if (m.sourceFilename) {
      existingKeys.add(canonicalScriptMatchKey(stripKnownScriptExtension(m.sourceFilename)));
    }
    if (m.cdnAlias) {
      existingKeys.add(canonicalScriptMatchKey(m.cdnAlias));
    }
  }

  // Deduplicate by canonicalKey so .s files take precedence over duplicate .txt/.aacc basenames
  const uniqueEntries: FolderScriptFileEntry[] = [];
  const seenEntryKeys = new Set<string>();
  for (const entry of pool.entries) {
    if (!entry.canonicalKey || seenEntryKeys.has(entry.canonicalKey)) continue;
    seenEntryKeys.add(entry.canonicalKey);
    uniqueEntries.push(entry);
  }

  const total = uniqueEntries.length;
  const batchSize = Math.max(5, options?.batchSize ?? 25);
  const parsedIncoming: ScriptModule[] = [];
  const loadedScriptNumbers: string[] = [];
  const loadedFilenames: string[] = [];
  const matchedEntries: FolderMatchedEntry[] = [];
  const unreadableFilenames: string[] = [];

  options?.onProgress?.(0, total);

  for (let i = 0; i < uniqueEntries.length; i += batchSize) {
    const batch = uniqueEntries.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (entry) => {
        // Keep already-loaded Main / edited module intact if the same file is already in initialModules
        if (existingKeys.has(entry.canonicalKey)) {
          return { entry, skippedAlreadyPresent: true as const, modules: [] as ScriptModule[] };
        }
        try {
          const canonicalPrimaryNumber = normalizeScriptRef(entry.baseName) || entry.baseName;
          const imported = await importCallflowFile(entry.file, {
            overridePrimaryScriptNumber: canonicalPrimaryNumber,
            overridePrimaryScriptName: entry.baseName,
            isMasterHint: false,
          });
          return {
            entry,
            skippedAlreadyPresent: false as const,
            modules: imported.modules,
            failed: imported.modules.length === 0,
          };
        } catch {
          return {
            entry,
            skippedAlreadyPresent: false as const,
            modules: [] as ScriptModule[],
            failed: true,
          };
        }
      })
    );

    for (const res of batchResults) {
      if (res.skippedAlreadyPresent) continue;
      if (res.modules.length > 0) {
        parsedIncoming.push(...res.modules);
        loadedFilenames.push(res.entry.filename);
        for (const m of res.modules) {
          if (!loadedScriptNumbers.includes(m.scriptNumber)) {
            loadedScriptNumbers.push(m.scriptNumber);
          }
        }
        matchedEntries.push({
          refKey: res.entry.baseName,
          filename: res.entry.filename,
          scriptNumber: res.modules[0].scriptNumber,
          relativePath: res.entry.relativePath,
        });
      } else if (res.failed) {
        unreadableFilenames.push(res.entry.filename);
      }
    }

    const processed = Math.min(total, i + batch.length);
    options?.onProgress?.(processed, total);

    // Yield to browser event loop between batches so the UI stays fluid for large folders
    if (processed < total) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  let mergedRaw = mergeScriptModulesRaw(initialModules, parsedIncoming);

  // If the studio was empty and the folder contains a Main / Master script, promote it cleanly
  let effectiveMasterNumber = options?.masterScriptNumber;
  if (initialModules.length === 0 && mergedRaw.length > 0) {
    const explicitMain = mergedRaw.find(
      (m) =>
        /^(?:main|master(?:script)?)$/i.test(canonicalScriptMatchKey(m.scriptNumber)) ||
        (m.sourceFilename &&
          /\b(?:main|master(?:script)?)\b/i.test(stripKnownScriptExtension(m.sourceFilename))) ||
        m.isMaster
    );
    if (explicitMain) {
      mergedRaw = promoteEntryModuleToMain(mergedRaw, explicitMain.scriptNumber);
      effectiveMasterNumber = 'Main';
    }
  }

  const finalWorkspace = buildScriptWorkspace(mergedRaw, {
    externalEndpoints: options?.externalEndpoints,
    avayaWaypoints: options?.avayaWaypoints,
    ignoredChecklistTargets: options?.ignoredChecklistTargets,
    masterScriptNumber: effectiveMasterNumber,
    treatUnresolvedAsEndpoint: false,
  });

  // Compute which loaded modules are connected to Main/chain vs. standalone scripts in the folder
  const connectedKeys = new Set<string>();
  const masterKey = finalWorkspace.masterScriptNumber
    ? canonicalScriptMatchKey(finalWorkspace.masterScriptNumber)
    : '';
  if (masterKey) connectedKeys.add(masterKey);

  const checklist = finalWorkspace.masterChecklist || [];
  for (const item of checklist) {
    if (item.status === 'present') {
      connectedKeys.add(canonicalScriptMatchKey(item.refKey));
      if (item.matchedModuleNumber) {
        connectedKeys.add(canonicalScriptMatchKey(item.matchedModuleNumber));
      }
    }
  }
  // Also count modules with incoming or outgoing script links as connected
  const incomingCounts = new Map<string, number>();
  for (const m of finalWorkspace.modules) {
    for (const outRef of m.outgoingNumbers) {
      const k = canonicalScriptMatchKey(outRef);
      incomingCounts.set(k, (incomingCounts.get(k) || 0) + 1);
    }
  }

  const standaloneScriptNumbers: string[] = [];
  let connectedScriptCount = 0;

  for (const m of finalWorkspace.modules) {
    const k = canonicalScriptMatchKey(m.scriptNumber);
    if (k === masterKey) continue;
    const isConnected =
      connectedKeys.has(k) ||
      (incomingCounts.get(k) || 0) > 0 ||
      m.outgoingNumbers.length > 0;
    if (isConnected) {
      connectedScriptCount++;
    } else {
      standaloneScriptNumbers.push(m.scriptNumber);
    }
  }

  const unmatchedTargetRefs = finalWorkspace.missingTargets.filter(
    (ref) =>
      !isAnnouncementOrEndpointTargetName(ref) && !classifyAvayaWaypointTarget(ref)
  );

  const metadataIndex = options?.metadataIndex || (await buildFolderMetadataIndex(pool));
  const classificationReport = classifyFolderScripts({
    pool,
    metadataIndex,
    loadedModules: finalWorkspace.modules,
    seedModules: initialModules,
    mode: 'all',
    selectedStartKeys: options?.selectedStartKeys,
    entryScriptKeys: options?.entryScriptKeys,
    masterScriptNumber: effectiveMasterNumber || finalWorkspace.masterScriptNumber,
  });

  return {
    mode: 'all',
    modules: finalWorkspace.modules,
    loadedScriptNumbers,
    loadedFilenames,
    matchedEntries,
    unmatchedTargetRefs,
    unusedFolderFiles: [],
    standaloneScriptNumbers,
    connectedScriptCount,
    unreadableFilenames: unreadableFilenames.length > 0 ? unreadableFilenames : undefined,
    totalPoolFiles: uniqueEntries.length,
    skippedLegacyFilesCount: 0,
    folderName: pool.folderName,
    activeRootSet: classificationReport.activeRootSet,
    classificationCounts: classificationReport.counts,
    classificationEntries: classificationReport.entries,
    classificationReport,
    metadataIndexSummary: {
      totalFilesIndexed: metadataIndex.totalFilesIndexed,
      ambiguousAliasCount: metadataIndex.ambiguousAliases.size,
      externalEntryCandidateCount: metadataIndex.records.filter((r) => r.isStrongExternalEntry).length,
    },
  };
}

/**
 * Extracts all files from a DragEvent DataTransfer, recursively traversing dropped folders
 * (via webkitGetAsEntry) when the user drags an entire script directory onto the app.
 */
export async function extractFilesFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<{ files: File[]; hasDirectory: boolean }> {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const webkitEntries = items
    .map((item) =>
      typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
    )
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  const hasDirectory = webkitEntries.some((entry) => entry.isDirectory);
  if (!hasDirectory || webkitEntries.length === 0) {
    return {
      files: Array.from(dataTransfer.files || []),
      hasDirectory: false,
    };
  }

  const collected: File[] = [];

  const traverseEntry = async (entry: FileSystemEntry, pathPrefix = ''): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File | null>((resolve) => {
        fileEntry.file(
          (f) => {
            try {
              if (pathPrefix && !f.webkitRelativePath) {
                Object.defineProperty(f, 'webkitRelativePath', {
                  value: `${pathPrefix}${f.name}`,
                  configurable: true,
                });
              }
            } catch {
              // ignore readonly property
            }
            resolve(f);
          },
          () => resolve(null)
        );
      });
      if (file) collected.push(file);
      return;
    }

    if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const childEntries: FileSystemEntry[] = [];

      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve) => {
          reader.readEntries(
            (entriesBatch) => resolve(entriesBatch || []),
            () => resolve([])
          );
        });
        if (batch.length === 0) break;
        childEntries.push(...batch);
      }

      const nextPrefix = `${pathPrefix}${dirEntry.name}/`;
      for (const child of childEntries) {
        await traverseEntry(child, nextPrefix);
      }
    }
  };

  for (const entry of webkitEntries) {
    await traverseEntry(entry, '');
  }

  return {
    files: collected.length > 0 ? collected : Array.from(dataTransfer.files || []),
    hasDirectory: true,
  };
}

