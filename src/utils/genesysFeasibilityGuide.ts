/**
 * Genesys Cloud Architect & Archy Regel- und Lösungs-Engine (100 % Offline & In-Memory).
 * Single Source of Truth für:
 *  - Das Machbarkeits- und Lösungskatalog-Wissen ("Wie in Genesys möglich?")
 *  - Die kontextbezogene Auswertung pro Skript und für den gesamten Workspace
 *  - Die Genesys Admin-Voraussetzungs-Checkliste (Queues, Skills/Bullseye, Prompts, Schedule/Emergency Groups, Data Actions/Tables, Common Modules, In-Queue Flows)
 *  - Das Metadaten-Schema für Genesys-Diagramm-Knoten (Studio- und Callflow.html-Inspector)
 */

import {
  FINDING_CODES,
  GENESYS_FLOW_TYPE_LABELS,
  GenesysTargetFlowType,
  WARNING_CODES,
} from './genesysArchyRules';

export type { GenesysTargetFlowType };
export { GENESYS_FLOW_TYPE_LABELS };

export type GenesysFeasibilityLevel = 'direct' | 'redesign' | 'admin_or_split';

export type GenesysFeasibilityCategory =
  | 'Routing & Queues'
  | 'Warteschleife & Audio'
  | 'Kontrollfluss & Schleifen'
  | 'Daten & Integrationen'
  | 'Zeitpläne & Notfall'
  | 'Modularisierung';

export interface GenesysFeasibilityPattern {
  id: string;
  title: string;
  category: GenesysFeasibilityCategory;
  feasibility: GenesysFeasibilityLevel;
  feasibilityLabel: string;
  avayaTrigger: string;
  genesysRuleReason: string;
  architectSteps: string[];
  adminSteps: string[];
  yamlSnippet: string;
  archyCliNote?: string;
}

export interface GenesysDetectedFeasibilityItem {
  patternId: string;
  occurrences: number;
  affectedScripts: Array<{
    scriptNumber: string;
    cleanName: string;
    lines: number[];
    detail?: string;
  }>;
  contextSummary: string;
}

export type GenesysAdminObjectType =
  | 'Queue'
  | 'Skill & Bullseye'
  | 'Audio Prompt'
  | 'Schedule Group'
  | 'Emergency Group'
  | 'Data Action'
  | 'Data Table'
  | 'Common Module'
  | 'In-Queue Call Flow';

export interface GenesysAdminChecklistItem {
  objectType: GenesysAdminObjectType;
  name: string;
  usedByScripts: string[];
  actionNote: string;
  requiredBeforePublish: boolean;
}

export interface GenesysFlowFeasibilityReport {
  scope: 'script' | 'workspace';
  targetFlowType: GenesysTargetFlowType;
  hasInQueueCompanion: boolean;
  detectedItems: GenesysDetectedFeasibilityItem[];
  adminChecklist: GenesysAdminChecklistItem[];
  counts: {
    totalDetected: number;
    adminOrSplit: number;
    redesign: number;
    direct: number;
    adminObjects: number;
  };
}

export interface GenesysDiagramNodeMeta {
  nodeId: string;
  kind: string;
  actionLabel: string;
  flowType: GenesysTargetFlowType;
  inQueuePhase?: boolean;
  lineNumber?: number;
  avayaCommand?: string;
  target?: string;
  expression?: string;
  parameters?: Array<{ key: string; value: string }>;
  ruleStatus: 'ok' | 'warning' | 'flow_split';
  ruleNote?: string;
  findingCodes?: string[];
  scriptNumber?: string;
}

/**
 * Strukturelle Schnittstelle für Skript-Übersetzungen (vermeidet zirkuläre Laufzeit-Imports).
 */
export interface FeasibilityScriptInput {
  scriptNumber: string;
  cleanName: string;
  fileName: string;
  isEntryPoint: boolean;
  isCommonModuleTarget: boolean;
  targetFlowType?: GenesysTargetFlowType;
  inQueueArchyYaml?: string;
  inQueueArchyFilename?: string;
  warnings: Array<{
    code: string;
    severity: string;
    message: string;
    lineNumber?: number;
  }>;
  actions: Array<{
    kind: string;
    avayaCommand: string;
    genesysLabel: string;
    lineNumber: number;
    target?: string;
    targetSlug?: string;
    dataActionCategory?: string;
    skills?: string[];
    isMultiSkillset?: boolean;
    isBackwardGoto?: boolean;
    priorityValue?: number;
    delaySeconds?: number;
    languageCode?: string;
    isEmergencyCheck?: boolean;
    variableName?: string;
    isBrokenTarget?: boolean;
  }>;
  flowIR?: {
    defaultLanguage?: string;
    supportedLanguages?: string[];
    division?: string;
    meta?: {
      language?: string;
      defaultLanguage?: string;
      supportedLanguages?: string[];
      targetDivision?: string;
    };
    findings?: Array<{
      code: string;
      severity: string;
      message: string;
      sourceTrace?: { lineStart?: number };
    }>;
    dependencies?: {
      subflows?: string[];
      commonModules?: string[];
      dataActions?: string[];
    };
  };
  migrationGraph?: {
    diagnostics?: {
      resolvedHolidayLookups?: Array<{
        variableName: string;
        booleanVarName?: string;
        lookupTarget: 'dataAction' | 'dataTable';
        targetName: string;
      }>;
    };
  };
  yamlValidation?: {
    isValid: boolean;
    errors: Array<{ code: string; lineNumber: number; message: string }>;
    warnings: Array<{ code: string; lineNumber: number; message: string }>;
  };
  inQueueYamlValidation?: {
    isValid: boolean;
    errors: Array<{ code: string; lineNumber: number; message: string }>;
    warnings: Array<{ code: string; lineNumber: number; message: string }>;
  };
}

export interface FeasibilityWorkspaceInput {
  scripts: FeasibilityScriptInput[];
}

export const GENESYS_FEASIBILITY_CATEGORIES: GenesysFeasibilityCategory[] = [
  'Warteschleife & Audio',
  'Routing & Queues',
  'Kontrollfluss & Schleifen',
  'Daten & Integrationen',
  'Zeitpläne & Notfall',
  'Modularisierung',
];

export const GENESYS_FEASIBILITY_CATALOG: GenesysFeasibilityPattern[] = [
  {
    id: 'inqueue_hold_music',
    title: 'Wartemusik & Warteschleife in In-Queue Call Flow auslagern',
    category: 'Warteschleife & Audio',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'GIVE MUSIC / Wartemusik im Routing-Skript',
    genesysRuleReason:
      'In Genesys Cloud Architect existiert „Hold Music“ (playHoldMusic / holdMusic) ausschließlich in In-Queue Call Flows (inqueueCall:), nicht in Inbound Call Flows (inboundCall:).',
    architectSteps: [
      'Inbound Call Flow leitet mit „Transfer to ACD“ direkt an die Ziel-Queue weiter (keine Wartemusik-Action im Inbound-Flow).',
      'Separaten In-Queue Call Flow („inqueueCall:“) mit „Play Hold Music“ (oder „Hold Music“), Warteansagen und optionaler Position-/EWT-Ansage erstellen.',
      'Im Generator wird automatisch ein passender Begleit-Flow (*_InQueue.yaml) als Startvorlage erzeugt und im ZIP-Paket mitgeliefert.',
    ],
    adminSteps: [
      'Unter Admin → Contact Center → Queues die Ziel-Queue öffnen.',
      'Im Reiter „Voice“ den neuen In-Queue Call Flow zuweisen (alternativ „Default In-Queue Flow“ ersetzen).',
      'Audio-Dateien als User Prompts unter Admin → Architect → Prompts hochladen.',
    ],
    yamlSnippet: `inqueueCall:
  name: Service_InQueue_Hold
  defaultLanguage: de-de
  startUpRef: "/inqueueCall/tasks/task[InQueue_Hold_Task]"
  tasks:
    - task:
        name: InQueue_Hold_Task
        refId: InQueue_Hold_Task
        actions:
          - holdMusic:
              name: "Wartemusik abspielen"
              audio:
                tts: "Bitte haben Sie einen Moment Geduld."`,
    archyCliNote: 'Vor dem Publish beider Flows: archy refresh && archy validate --file <flow>.yaml',
  },
  {
    id: 'wait_delay_silence',
    title: 'Avaya WAIT / Pausen ohne native Delay-Action umsetzen',
    category: 'Warteschleife & Audio',
    feasibility: 'redesign',
    feasibilityLabel: 'Umbau / anderes Pattern',
    avayaTrigger: 'WAIT <Sekunden> auf aktivem Routing-Pfad',
    genesysRuleReason:
      'Genesys Cloud Architect besitzt in Inbound Call Flows keine native „delay“-Action. Ein „- delay:“ im Inbound-YAML wird von Archy beim Import abgelehnt.',
    architectSteps: [
      'Kurze Pausen zwischen Ansagen (1–3 s): Einen Stille-Prompt (Silence-WAV) oder „Play Audio“ mit Blank Audio / SSML-<break> verwenden.',
      'Warten auf freie Agenten (z. B. WAIT 15 / 30 s nach QUEUE): Vollständig in den In-Queue Call Flow verlagern („Hold Music“ + Schleife mit Zwischenansage).',
      'Warten auf externe Systemantwort: Statt WAIT eine synchrone „Call Data Action“ mit sauberem Timeout-Pfad nutzen.',
    ],
    adminSteps: [
      'Falls feste Stille-Pausen benötigt werden, standardisierte Stille-Prompts (z. B. Prompt.Silence_2s) in Architect Prompts anlegen.',
    ],
    yamlSnippet: `- playAudio:
    name: "Pause 2 Sekunden (Stille-Prompt)"
    audio:
      exp: "AddAudioBlank(2000)"`,
    archyCliNote: 'In Architect-Expressions erzeugt AddAudioBlank(ms) eine saubere Pause ohne externe WAV-Datei.',
  },
  {
    id: 'priority_routing',
    title: 'Anruf-Priorität: Inbound am Transfer, dynamisch nur In-Queue',
    category: 'Routing & Queues',
    feasibility: 'redesign',
    feasibilityLabel: 'Umbau / anderes Pattern',
    avayaTrigger: 'ASSIGN <n> TO PRIORITY / WITH PRIORITY',
    genesysRuleReason:
      'Im Inbound Call Flow gibt es keine eigenständige „Set Priority“-Action. Die Start-Priorität wird direkt am „Transfer to ACD“-Baustein gesetzt; nachträgliches Hochstufen während des Wartens erfolgt über „Set Priority“ im In-Queue Flow.',
    architectSteps: [
      'Start-Priorität im Inbound Call Flow über das Feld „priority:“ innerhalb von „transferToAcd:“ konfigurieren (Literal oder Variable wie Flow.callPriority).',
      'Avaya-Skala (1 = höchste Priorität) ggf. auf Genesys-Skala (höherer Zahlenwert = höhere Priorität, 0 bis 10.000.000) umrechnen.',
      'Zeitabhängige Prioritätserhöhung während der Wartezeit im In-Queue Call Flow mit „setPriority:“ umsetzen.',
    ],
    adminSteps: [
      'Einheitliche Prioritäts-Staffelung (z. B. Standard = 0, VIP = 100, Eskalation = 500) teamweit dokumentieren.',
    ],
    yamlSnippet: `- transferToAcd:
    name: "Transfer to ACD Sales_Queue"
    targetQueue:
      lit:
        name: "Sales_Queue"
    priority:
      lit: 100`,
  },
  {
    id: 'multi_skillset_bullseye',
    title: 'Multi-Skillset & zeitgesteuerte Eskalation (Bullseye Routing)',
    category: 'Routing & Queues',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'Mehrere QUEUE TO SKILLSET / Skill-Eskalation',
    genesysRuleReason:
      'Archy YAML und Architect setzen am „transferToAcd“ ausschließlich die initial angeforderten ACD-Skills. Bullseye-Ringe und zeitgesteuertes Weglassen von Skills (Skill Relaxation) werden in Genesys Cloud ausschließlich in der Queue-Konfiguration gepflegt.',
    architectSteps: [
      'Im Inbound Call Flow „transferToAcd“ auf die gemeinsame Ziel-Queue konfigurieren und die Start-Skills unter „skills:“ übergeben.',
      'Alternativ bei dynamischer Skill-Auswahl die Skills über eine Data Table auslesen und per Expression binden.',
    ],
    adminSteps: [
      'Alle benötigten ACD-Skills unter Admin → Contact Center → ACD Skills anlegen und Agenten zuweisen.',
      'In der Ziel-Queue unter Routing → Evaluation Method „Bullseye Routing“ aktivieren.',
      'Ringe (Ring 1 → Ring 2 → Ring 3), Ring-Wartezeiten und zu entfernende Skills pro Ring konfigurieren.',
    ],
    yamlSnippet: `- transferToAcd:
    name: "Queue + Bullseye Support_Queue"
    targetQueue:
      lit:
        name: "Support_Queue"
    skills:
      - lit:
          name: "Skill_Tier1"
      - lit:
          name: "Skill_DE"`,
  },
  {
    id: 'backward_goto_loop',
    title: 'Rückwärts-GOTO als strukturierte Architect-Loop umbauen',
    category: 'Kontrollfluss & Schleifen',
    feasibility: 'redesign',
    feasibilityLabel: 'Umbau / anderes Pattern',
    avayaTrigger: 'Rückwärts-GOTO / zyklischer Sprung zu vorheriger SECTION',
    genesysRuleReason:
      'Genesys Cloud Architect erlaubt keine freien Rückwärtssprünge (GOTO) im Graphen. Wiederholungen (z. B. Eingabe-Retries oder Menü-Schleifen) müssen als explizite „Loop“-Action mit harter Obergrenze (maxLoopCount) oder als Reusable Task abgebildet werden.',
    architectSteps: [
      'Zyklischen Avaya-Block in eine „loop:“-Action mit realistischem „maxLoopCount“ (z. B. 3 bis 5) kapseln.',
      'Bei Erfolg die Schleife über eine terminale Action („transferToAcd“, „jumpToReusableTask“) oder „exitLoop“ verlassen.',
      'Nach Ausschöpfen von maxLoopCount einen expliziten Fallback-Pfad (z. B. Überlauf-Queue oder Ansage + Disconnect) hinter der Loop definieren.',
    ],
    adminSteps: [
      'Mit dem Fachbereich maximale Wiederholungsanzahl und Verhalten nach dem letzten Fehlversuch abstimmen.',
    ],
    yamlSnippet: `- loop:
    name: "Loop Eingabe_Wiederholung"
    maxLoopCount: 3
    currentIndexDataName: "Task.loopIdx"
    actions:
      - collectInput:
          name: "Kundennummer abfragen"
          inputAudio:
            tts: "Bitte geben Sie Ihre Kundennummer ein."
          inputData:
            var: Task.collectedDigits`,
  },
  {
    id: 'common_module_split',
    title: 'Gemeinsame Subskripte als Common Module Flow ausgliedern',
    category: 'Modularisierung',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'EXECUTE / Subskript mit >= 3 Aufrufern (Shared Module)',
    genesysRuleReason:
      'Wiederverwendbare Logik über mehrere Flows hinweg nutzt in Genesys Cloud den eigenen Flow-Typ „commonModule:“ (mit typisierten Input-/Output-Variablen und „endTask:“) statt duplizierter Inbound-Tasks.',
    architectSteps: [
      'Das Ziel-Skript als eigenständigen „commonModule:“-Flow veröffentlichen (Archy Root-Key „commonModule:“, Rückkehr über „endTask:“).',
      'Übergabewerte als Variablen mit „isInput: true“ bzw. „isOutput: true“ definieren.',
      'Aus dem aufrufenden Inbound Flow per „callCommonModule:“ einbinden und sicherstellen, dass nach der Rückkehr ein eindeutiger Weiterleitungs- oder Endpfad folgt (kein Fallthrough).',
    ],
    adminSteps: [
      'Common Module Flows müssen VOR den aufrufenden Inbound Flows in der Ziel-Org gepublished werden, damit Archy die Referenz auflösen kann.',
    ],
    yamlSnippet: `commonModule:
  name: Shared_Validation_Module
  defaultLanguage: de-de
  startUpRef: "/commonModule/tasks/task[Main_Task]"
  tasks:
    - task:
        name: Main_Task
        refId: Main_Task
        actions:
          - endTask:
              name: "Rückkehr zum aufrufenden Flow"`,
    archyCliNote: 'Publish-Reihenfolge: 1) Common Modules, 2) In-Queue Flows, 3) Inbound Call Flows.',
  },
  {
    id: 'external_api_data_action',
    title: 'Externe Datenbanken & APIs (Oracle, FlixCheck, REST) per Data Action',
    category: 'Daten & Integrationen',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'HDX / OPEN / READ / SEND / Oracle / FlixCheck / REST-Aufruf',
    genesysRuleReason:
      'Genesys Cloud Architect hat keinen direkten SQL-/ODBC-Zugriff. Alle externen Datenbank- und Service-Abfragen laufen über gekapselte REST-Endpoints (Genesys Cloud Web Services Data Actions) inklusive expliziter Failure- und Timeout-Pfade.',
    architectSteps: [
      'Abfrage über „callDataAction:“ (Archy-Schema) mit sauber gemappten „inputs“ und „successOutputs“ auf Flow-/Task-Variablen einbinden.',
      'Sowohl „outputs.failure“ als auch „outputs.timeout“ explizit mit Fail-Open- oder Fallback-Routing belegen (nie ungeprüft offen lassen).',
    ],
    adminSteps: [
      'Unter Admin → Integrations eine Web Services Data Actions Integration inkl. Authentifizierung (OAuth2 / API-Key / Basic) anlegen.',
      'Für Legacy-Oracle-Datenbanken einen internen REST-Microservice / API-Gateway bereitstellen (kein direkter DB-Port aus der Cloud).',
      'Data Action Input-/Output-Contracts definieren, testen und publishen (Category & Action-Name exakt wie im YAML).',
    ],
    yamlSnippet: `- callDataAction:
    name: "Oracle Kundenabfrage"
    dataAction:
      category: "Oracle_Integration"
      dataAction: "GetCustomerByAni"
    inputs:
      - input:
          name: "callerAni"
          value:
            exp: "Call.Ani"
    outputs:
      success:
        actions: []
      failure:
        actions:
          - transferToAcd:
              name: "Fallback Queue bei API-Fehler"
              targetQueue:
                lit:
                  name: "Fallback_Service_Queue"
      timeout:
        actions: []`,
  },
  {
    id: 'holiday_db_lookup',
    title: 'Externe Feiertags-DB (Guarded Standard: Data Action oder Data Table)',
    category: 'Zeitpläne & Notfall',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'Externe Feiertags-Variable / DB-Liste mit Datumsvergleich',
    genesysRuleReason:
      'Avaya-Skripte prüfen Feiertage oft doppelt (lokale Öffnungszeit + externe DB-Variable). In Genesys Cloud wird dies entweder konsolidiert in Schedule Groups gepflegt oder sauber über Data Action / Data Table mit Fail-Open-Boolean abgebildet.',
    architectSteps: [
      'Bei regionalen/dynamischen Feiertagslisten: Lookup per „callDataAction“ oder „callDataTableLookup“ ausführen und das Ergebnis als Boolean „Flow.IsExternalHolidayToday“ speichern.',
      'Bei „failure“ und „timeout“ Fail-Open („false“) setzen, damit Anrufer bei einer DB-Störung nicht fälschlich abgewiesen werden.',
      'Prüfen, ob statische Feiertage direkt in der Genesys Schedule Group konsolidiert werden können (vermeidet doppelte Pflege).',
    ],
    adminSteps: [
      'Entweder Data Table „External_Holiday_Calendar“ (Key = Datum YYYY-MM-DD) unter Admin → Architect → Data Tables anlegen oder Data Action „Holiday_Service / CheckHolidayByDate“ bereitstellen.',
    ],
    yamlSnippet: `- callDataTableLookup:
    name: "Feiertags-Prüfung (Data Table)"
    dataTable:
      lit:
        name: "External_Holiday_Calendar"
    lookupKey:
      exp: "ToString(GetCurrentDateTimeUtc())"
    outputs:
      found:
        actions:
          - updateData:
              name: "Feiertag aktiv"
              statements:
                - boolean:
                    variable: Flow.IsExternalHolidayToday
                    value:
                      lit: true
      notFound:
        actions: []`,
  },
  {
    id: 'schedule_and_emergency',
    title: 'Öffnungszeiten, Feiertage & Notfallschalter (Schedule & Emergency Groups)',
    category: 'Zeitpläne & Notfall',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'DAY OF WEEK / TIME OF DAY / SondZeit / EMERGENCY Flag',
    genesysRuleReason:
      'Statt fest codierter Datums-/Uhrzeitvergleiche im Skript nutzt Genesys Cloud zentral administrierbare Schedule Groups („evaluateScheduleGroup:“) sowie Emergency Groups für Fachbereichs-Notfallschaltungen ohne Flow-Publish.',
    architectSteps: [
      'Reguläre Öffnungszeiten und Feiertage über „evaluateScheduleGroup:“ mit den drei Ausgängen „open“, „closed“ und „holiday“ abbilden.',
      'Notfallschalter (SondZeit / Störung) über eine vorgeschaltete Emergency Group (Admin-Routing) oder einen Data-Table-Schalter („callDataTableLookup“) prüfen.',
    ],
    adminSteps: [
      'Unter Admin → Routing → Scheduling die Schedules (Open, Closed, Holiday) anlegen und zu einer Schedule Group bündeln.',
      'Für Ad-hoc-Notfallansagen eine Emergency Group unter Admin → Routing → Emergency Groups einrichten und dem Call Route zuweisen.',
    ],
    yamlSnippet: `- evaluateScheduleGroup:
    name: "Öffnungszeiten prüfen"
    scheduleGroup:
      lit:
        name: "Service_ScheduleGroup"
    outputs:
      open:
        actions: []
      closed:
        actions:
          - playAudio:
              name: "Ansage Geschlossen"
              audio:
                tts: "Sie rufen außerhalb unserer Geschäftszeiten an."
          - disconnect:
              name: "Auflegen (Geschlossen)"
      holiday:
        actions:
          - disconnect:
              name: "Auflegen (Feiertag)"`,
  },
  {
    id: 'queue_observations_ewt',
    title: 'Wartezeit- & Agentenprüfung (EWT / Logged Agents)',
    category: 'Routing & Queues',
    feasibility: 'admin_or_split',
    feasibilityLabel: 'Flow-Split / Admin-Objekt',
    avayaTrigger: 'EXPECTED WAIT TIME / LOGGED AGENTS / QUEUED CALLS',
    genesysRuleReason:
      'Geschätzte Wartezeit steht im In-Queue-Kontext über „Call.EstimatedWaitTime“ bereit. Die Prüfung auf angemeldete Agenten (Logged Agents / On-Queue Agents) vor dem Transfer erfordert in Genesys Cloud eine Genesys Cloud Data Action gegen die Analytics Queue Observations API.',
    architectSteps: [
      'Vor dem Queue-Transfer „callDataAction:“ (Category „Genesys_Cloud_Data_Actions“, Action „Get_Queue_Observations“) aufrufen und „oOnQueueUsers“ auswerten.',
      'Bei 0 angemeldeten Agenten direkt auf Überlauf, Voicemail oder Callback verzweigen.',
      'EWT-Schwellwerte idealerweise im In-Queue Flow per „Call.EstimatedWaitTime“ oder vorab per Data Action „Get_Estimated_Wait_Time“ abfragen.',
    ],
    adminSteps: [
      'Integration „Genesys Cloud Data Actions“ mit OAuth Client Credentials (Berechtigung: analytics:queueObservation:view) anlegen.',
      'Standard-Data-Action für POST /api/v2/analytics/queues/observations/query importieren und publishen.',
    ],
    yamlSnippet: `- callDataAction:
    name: "Prüfe angemeldete Agenten"
    dataAction:
      category: "Genesys_Cloud_Data_Actions"
      dataAction: "Get_Queue_Observations"
    inputs:
      - input:
          name: "queueId"
          value:
            lit: "<QUEUE_UUID>"
    outputs:
      success:
        actions: []
      failure:
        actions: []
      timeout:
        actions: []`,
  },
  {
    id: 'variables_participant_data',
    title: 'Variablen-Scopes, Participant Data, UUI & fehlende Quellen',
    category: 'Daten & Integrationen',
    feasibility: 'direct',
    feasibilityLabel: 'Direkt in Architect',
    avayaTrigger: 'SET / ASSIGN / CALL VARIABLE / UUI / CLID / DNIS / Unproven Variable',
    genesysRuleReason:
      'Architect trennt strikt zwischen Flow-Variablen (Flow.*), Task-Variablen (Task.*), Systemvariablen (Call.Ani, Call.Dnis, Call.UserToUserInformation) und übergreifenden Participant-Attributen (Set/Get Participant Data). Unbelegte Legacy-Variablen müssen vor Produktivbetrieb eine explizite Quelle erhalten.',
    architectSteps: [
      'Deklarationsnamen in „variables:“ immer ohne Scope-Präfix angeben; erst in Expressions mit „Flow.<Name>“ oder „Task.<Name>“ referenzieren.',
      'Werte, die für Agenten-Skripte oder nachfolgende Flows erhalten bleiben sollen, via „setParticipantData:“ schreiben bzw. via „getParticipantData:“ lesen.',
      'Avaya CLID → Call.Ani, DNIS → Call.Dnis, UUI-Übergabe an externe Ziele → „setUuiData:“.',
    ],
    adminSteps: [
      'Falls UUI über SIP-Trunks weitergereicht wird, UUI Data im External Trunk unter Admin → Telephony → Trunks aktivieren.',
    ],
    yamlSnippet: `- setParticipantData:
    name: "Kundennummer speichern"
    attributes:
      - attribute:
          name: "CustomerNumber"
          value:
            exp: "Flow.customerNumber"`,
  },
  {
    id: 'dtmf_callback_voicemail',
    title: 'DTMF-Menüs, Rückruf (Callback), Voicemail & Sprachumschaltung',
    category: 'Kontrollfluss & Schleifen',
    feasibility: 'direct',
    feasibilityLabel: 'Direkt in Architect',
    avayaTrigger: 'GIVE IVR / COLLECT DIGITS / MENU / OFFER CALLBACK / VOICEMAIL / SET LANGUAGE',
    genesysRuleReason:
      'Diese klassischen IVR-Funktionen sind in Genesys Cloud Architect als native Bausteine verfügbar und lassen sich nahezu 1:1 abbilden.',
    architectSteps: [
      'DTMF-Eingaben über „collectInput:“ (mit numberOfDigits, noEntryTimeout, failure-Pfad) + „switch:“ auf Task.collectedDigits umsetzen.',
      'Rückrufwünsche direkt über „createCallback:“ (mit Ziel-Queue und Call.Ani oder abgefragter Rückrufnummer) anlegen.',
      'Mailbox-Übergaben per „transferToVoicemail:“ (Ziel-Queue oder Ziel-Benutzer) und Sprachwechsel per „setLanguage:“ (BCP-47 wie „de-de“, „en-us“).',
    ],
    adminSteps: [
      'Unterstützte Flow-Sprachen im Flow unter „supportedLanguages“ aktivieren und ggf. Voicemail-Postfächer der Ziel-Queues freischalten.',
    ],
    yamlSnippet: `- createCallback:
    name: "Rückruf anbieten"
    queue:
      lit:
        name: "Callback_Service_Queue"
    callbackNumber:
      exp: "Call.Ani"
    outputs:
      success:
        actions: []
      failure:
        actions: []`,
  },
];

export const GENESYS_FEASIBILITY_BY_ID: Record<string, GenesysFeasibilityPattern> =
  Object.fromEntries(GENESYS_FEASIBILITY_CATALOG.map((p) => [p.id, p]));

const FEASIBILITY_SORT_WEIGHT: Record<GenesysFeasibilityLevel, number> = {
  admin_or_split: 0,
  redesign: 1,
  direct: 2,
};

function addChecklistObject(
  map: Map<string, GenesysAdminChecklistItem>,
  objectType: GenesysAdminObjectType,
  rawName: string,
  scriptLabel: string,
  actionNote: string,
  requiredBeforePublish = true
) {
  const name = (rawName || '').trim();
  if (!name) return;
  const key = `${objectType}::${name.toLowerCase()}`;
  const existing = map.get(key);
  if (existing) {
    if (!existing.usedByScripts.includes(scriptLabel)) {
      existing.usedByScripts.push(scriptLabel);
    }
    return;
  }
  map.set(key, {
    objectType,
    name,
    usedByScripts: [scriptLabel],
    actionNote,
    requiredBeforePublish,
  });
}

function collectReportForScripts(
  scripts: FeasibilityScriptInput[],
  scope: 'script' | 'workspace'
): GenesysFlowFeasibilityReport {
  const detectedMap = new Map<
    string,
    {
      patternId: string;
      occurrences: number;
      byScript: Map<string, { scriptNumber: string; cleanName: string; lines: Set<number>; details: Set<string> }>;
    }
  >();

  const recordHit = (
    patternId: string,
    script: FeasibilityScriptInput,
    lineNumber?: number,
    detail?: string
  ) => {
    let entry = detectedMap.get(patternId);
    if (!entry) {
      entry = { patternId, occurrences: 0, byScript: new Map() };
      detectedMap.set(patternId, entry);
    }
    entry.occurrences += 1;
    const sKey = script.scriptNumber || script.cleanName;
    let sc = entry.byScript.get(sKey);
    if (!sc) {
      sc = {
        scriptNumber: script.scriptNumber,
        cleanName: script.cleanName,
        lines: new Set<number>(),
        details: new Set<string>(),
      };
      entry.byScript.set(sKey, sc);
    }
    if (lineNumber && lineNumber > 0) sc.lines.add(lineNumber);
    if (detail) sc.details.add(detail);
  };

  const checklistMap = new Map<string, GenesysAdminChecklistItem>();
  let hasInQueueCompanion = false;

  for (const script of scripts) {
    const scriptLabel = script.cleanName || script.scriptNumber;
    if (script.inQueueArchyYaml) {
      hasInQueueCompanion = true;
      addChecklistObject(
        checklistMap,
        'In-Queue Call Flow',
        `${script.cleanName}_InQueue`,
        scriptLabel,
        'Als eigenen In-Queue Call Flow publishen und in den Ziel-Queues hinterlegen'
      );
    }

    if (script.isCommonModuleTarget && !script.isEntryPoint) {
      recordHit(
        'common_module_split',
        script,
        1,
        `Zieltyp: Common Module Flow (${script.cleanName})`
      );
      addChecklistObject(
        checklistMap,
        'Common Module',
        script.cleanName,
        scriptLabel,
        'Vor den aufrufenden Inbound Flows als commonModule publishen'
      );
    }

    for (const act of script.actions || []) {
      const slug = act.targetSlug || act.target || '';
      switch (act.kind) {
        case 'playHoldMusic':
          recordHit('inqueue_hold_music', script, act.lineNumber, act.avayaCommand || 'GIVE MUSIC');
          break;
        case 'delay':
          recordHit(
            'wait_delay_silence',
            script,
            act.lineNumber,
            `${act.avayaCommand || 'WAIT'} (${act.delaySeconds ?? 10}s)`
          );
          break;
        case 'setPriority':
          recordHit(
            'priority_routing',
            script,
            act.lineNumber,
            `Priorität ${act.priorityValue ?? 50}`
          );
          break;
        case 'transferToAcd':
          if (slug) {
            addChecklistObject(
              checklistMap,
              'Queue',
              slug,
              scriptLabel,
              act.isMultiSkillset
                ? 'Queue anlegen & Bullseye-Routing aktivieren'
                : 'ACD-Queue in Genesys Cloud anlegen'
            );
          }
          if (act.isMultiSkillset || (act.skills && act.skills.length > 0)) {
            recordHit(
              'multi_skillset_bullseye',
              script,
              act.lineNumber,
              `Queue ${slug} (${(act.skills || []).join(', ')})`
            );
            for (const sk of act.skills || []) {
              addChecklistObject(
                checklistMap,
                'Skill & Bullseye',
                sk,
                scriptLabel,
                `ACD-Skill anlegen & Bullseye-Ring in Queue "${slug}" konfigurieren`
              );
            }
          }
          if (act.priorityValue !== undefined) {
            recordHit(
              'priority_routing',
              script,
              act.lineNumber,
              `Start-Priorität ${act.priorityValue} an Queue ${slug}`
            );
          }
          break;
        case 'loop':
          recordHit('backward_goto_loop', script, act.lineNumber, act.genesysLabel);
          break;
        case 'callCommonModule':
          recordHit('common_module_split', script, act.lineNumber, `Aufruf ${slug}`);
          if (slug) {
            addChecklistObject(
              checklistMap,
              'Common Module',
              slug,
              scriptLabel,
              'Common Module vor dem Haupt-Flow in Architect publishen'
            );
          }
          break;
        case 'callDataAction': {
          const cat = act.dataActionCategory || 'Oracle_Integration';
          if (cat === 'Genesys_Cloud_Data_Actions') {
            recordHit('queue_observations_ewt', script, act.lineNumber, `${cat} / ${slug}`);
          } else if (cat === 'Holiday_Service' || cat === 'External_Holiday_Integration') {
            recordHit('holiday_db_lookup', script, act.lineNumber, `${cat} / ${slug}`);
          } else {
            recordHit('external_api_data_action', script, act.lineNumber, `${cat} / ${slug}`);
          }
          if (slug) {
            addChecklistObject(
              checklistMap,
              'Data Action',
              `${cat} / ${slug}`,
              scriptLabel,
              'Integration & Data Action Contract in Genesys Admin anlegen & testen'
            );
          }
          break;
        }
        case 'callDataTableLookup':
          recordHit(
            /holiday|feiertag/i.test(slug) ? 'holiday_db_lookup' : 'external_api_data_action',
            script,
            act.lineNumber,
            `Data Table ${slug}`
          );
          if (slug) {
            addChecklistObject(
              checklistMap,
              'Data Table',
              slug,
              scriptLabel,
              'Data Table inkl. Schlüsselspalte & Einträgen unter Admin → Architect anlegen'
            );
          }
          break;
        case 'evaluateScheduleGroup':
          recordHit('schedule_and_emergency', script, act.lineNumber, `Schedule Group ${slug}`);
          if (slug) {
            addChecklistObject(
              checklistMap,
              'Schedule Group',
              slug,
              scriptLabel,
              'Open-/Closed-/Holiday-Schedules anlegen und zu Schedule Group bündeln'
            );
          }
          break;
        case 'decision':
          if (act.isEmergencyCheck) {
            recordHit('schedule_and_emergency', script, act.lineNumber, 'Notfall-/Emergency-Prüfung');
            addChecklistObject(
              checklistMap,
              'Emergency Group',
              `${script.cleanName}_Emergency`,
              scriptLabel,
              'Emergency Group (oder Data-Table-Notfallschalter) in Genesys Admin einrichten'
            );
          }
          break;
        case 'playAudio':
          if (slug) {
            addChecklistObject(
              checklistMap,
              'Audio Prompt',
              slug,
              scriptLabel,
              'User Prompt unter Admin → Architect → Prompts hochladen',
              false
            );
          }
          break;
        case 'setParticipantData':
        case 'getParticipantData':
        case 'setUuiData':
          recordHit('variables_participant_data', script, act.lineNumber, act.genesysLabel);
          break;
        case 'collectInput':
        case 'menu':
        case 'createCallback':
        case 'transferToVoicemail':
        case 'setLanguage':
          recordHit('dtmf_callback_voicemail', script, act.lineNumber, act.genesysLabel);
          if (act.kind === 'createCallback' && slug) {
            addChecklistObject(
              checklistMap,
              'Queue',
              slug,
              scriptLabel,
              'Callback-fähige ACD-Queue in Genesys Cloud bereitstellen'
            );
          }
          break;
      }
    }

    // Also inspect warnings & FlowIR findings for patterns not directly materialized as actions
    for (const w of script.warnings || []) {
      switch (w.code) {
        case WARNING_CODES.IN_QUEUE_FLOW_REQUIRED:
        case WARNING_CODES.IN_QUEUE_COMPLEX_LOGIC_REVIEW:
          recordHit('inqueue_hold_music', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.WAIT_UNMAPPED_ACTIVE_PATH:
          recordHit('wait_delay_silence', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.MULTI_SKILLSET_BULLSEYE:
          recordHit('multi_skillset_bullseye', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.BACKWARD_GOTO_LOOP:
        case WARNING_CODES.UNSTRUCTURED_GOTO_CYCLE:
          recordHit('backward_goto_loop', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.PRIORITY_SCALE_REVIEW:
          recordHit('priority_routing', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.HIGH_EXTERNAL_API_COUNT:
          recordHit('external_api_data_action', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.QUEUE_OBSERVATIONS_API:
          recordHit('queue_observations_ewt', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.EMERGENCY_GROUP_REQUIRED:
          recordHit('schedule_and_emergency', script, w.lineNumber, w.message);
          addChecklistObject(
            checklistMap,
            'Emergency Group',
            `${script.cleanName}_Emergency`,
            scriptLabel,
            'Emergency Group (oder Data-Table-Notfallschalter) in Genesys Admin einrichten'
          );
          break;
        case WARNING_CODES.DUPLICATE_HOLIDAY_LOGIC:
        case WARNING_CODES.DATE_COMPARISON_SEMANTIC_REVIEW:
          recordHit('holiday_db_lookup', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.UNPROVEN_VARIABLE_SOURCE:
          recordHit('variables_participant_data', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN:
          recordHit('common_module_split', script, w.lineNumber, w.message);
          break;
        case WARNING_CODES.UNMAPPED_LANGUAGE_CODE:
        case WARNING_CODES.CALLBACK_NUMBER_REVIEW:
          recordHit('dtmf_callback_voicemail', script, w.lineNumber, w.message);
          break;
      }
    }

    for (const f of script.flowIR?.findings || []) {
      const line = f.sourceTrace?.lineStart;
      if (
        f.code === FINDING_CODES.VAR_USED_BEFORE_SET ||
        f.code === FINDING_CODES.SWITCH_WITHOUT_SOURCE
      ) {
        recordHit('variables_participant_data', script, line, f.message);
      } else if (
        f.code === FINDING_CODES.DUPLICATE_HOLIDAY_LOGIC ||
        f.code === FINDING_CODES.DATE_COMPARISON_SEMANTIC_REVIEW
      ) {
        recordHit('holiday_db_lookup', script, line, f.message);
      } else if (f.code === FINDING_CODES.WAIT_UNMAPPED_ACTIVE_PATH) {
        recordHit('wait_delay_silence', script, line, f.message);
      } else if (f.code === FINDING_CODES.IN_QUEUE_COMPLEX_LOGIC_REVIEW) {
        recordHit('inqueue_hold_music', script, line, f.message);
      } else if (f.code === FINDING_CODES.UNSTRUCTURED_GOTO_CYCLE) {
        recordHit('backward_goto_loop', script, line, f.message);
      } else if (f.code === FINDING_CODES.PRIORITY_SCALE_REVIEW) {
        recordHit('priority_routing', script, line, f.message);
      } else if (
        f.code === FINDING_CODES.UNMAPPED_LANGUAGE_CODE ||
        f.code === FINDING_CODES.CALLBACK_NUMBER_REVIEW
      ) {
        recordHit('dtmf_callback_voicemail', script, line, f.message);
      } else if (
        f.code === FINDING_CODES.MISSING_SUBFLOW_SOURCE ||
        f.code === FINDING_CODES.POTENTIAL_BRANCH_FALLTHROUGH ||
        f.code === FINDING_CODES.COMMON_MODULE_TRANSFER_FORBIDDEN
      ) {
        recordHit('common_module_split', script, line, f.message);
      }
    }

    for (const rec of script.migrationGraph?.diagnostics?.resolvedHolidayLookups || []) {
      recordHit('holiday_db_lookup', script, undefined, `${rec.variableName} → ${rec.targetName}`);
      addChecklistObject(
        checklistMap,
        rec.lookupTarget === 'dataTable' ? 'Data Table' : 'Data Action',
        rec.targetName,
        scriptLabel,
        `Externe Feiertags-DB für ${rec.variableName} (Guarded Standard, Fail-Open false)`
      );
    }
  }

  const detectedItems: GenesysDetectedFeasibilityItem[] = Array.from(detectedMap.values())
    .filter((entry) => Boolean(GENESYS_FEASIBILITY_BY_ID[entry.patternId]))
    .map((entry) => {
      const affectedScripts = Array.from(entry.byScript.values()).map((sc) => ({
        scriptNumber: sc.scriptNumber,
        cleanName: sc.cleanName,
        lines: Array.from(sc.lines).sort((a, b) => a - b),
        detail: Array.from(sc.details).slice(0, 2).join(' · ') || undefined,
      }));
      const scriptCount = affectedScripts.length;
      const contextSummary =
        scope === 'workspace'
          ? `${entry.occurrences} Fundstelle${entry.occurrences === 1 ? '' : 'n'} in ${scriptCount} Skript${scriptCount === 1 ? '' : 'en'}`
          : `${entry.occurrences} Fundstelle${entry.occurrences === 1 ? '' : 'n'} im aktiven Flow`;
      return {
        patternId: entry.patternId,
        occurrences: entry.occurrences,
        affectedScripts,
        contextSummary,
      };
    })
    .sort((a, b) => {
      const pa = GENESYS_FEASIBILITY_BY_ID[a.patternId];
      const pb = GENESYS_FEASIBILITY_BY_ID[b.patternId];
      const wDiff = FEASIBILITY_SORT_WEIGHT[pa.feasibility] - FEASIBILITY_SORT_WEIGHT[pb.feasibility];
      if (wDiff !== 0) return wDiff;
      return b.occurrences - a.occurrences;
    });

  const OBJECT_TYPE_ORDER: GenesysAdminObjectType[] = [
    'Queue',
    'Skill & Bullseye',
    'In-Queue Call Flow',
    'Common Module',
    'Schedule Group',
    'Emergency Group',
    'Data Action',
    'Data Table',
    'Audio Prompt',
  ];

  const adminChecklist = Array.from(checklistMap.values()).sort((a, b) => {
    const tDiff = OBJECT_TYPE_ORDER.indexOf(a.objectType) - OBJECT_TYPE_ORDER.indexOf(b.objectType);
    if (tDiff !== 0) return tDiff;
    return a.name.localeCompare(b.name);
  });

  const primaryScript = scripts[0];
  const targetFlowType: GenesysTargetFlowType =
    scope === 'script' && primaryScript
      ? primaryScript.targetFlowType ||
        (primaryScript.isCommonModuleTarget && !primaryScript.isEntryPoint
          ? 'commonModule'
          : 'inboundCall')
      : 'inboundCall';

  let adminOrSplit = 0;
  let redesign = 0;
  let direct = 0;
  for (const item of detectedItems) {
    const p = GENESYS_FEASIBILITY_BY_ID[item.patternId];
    if (!p) continue;
    if (p.feasibility === 'admin_or_split') adminOrSplit += 1;
    else if (p.feasibility === 'redesign') redesign += 1;
    else direct += 1;
  }

  return {
    scope,
    targetFlowType,
    hasInQueueCompanion,
    detectedItems,
    adminChecklist,
    counts: {
      totalDetected: detectedItems.length,
      adminOrSplit,
      redesign,
      direct,
      adminObjects: adminChecklist.length,
    },
  };
}

export function buildGenesysFeasibilityReportForScript(
  script: FeasibilityScriptInput
): GenesysFlowFeasibilityReport {
  return collectReportForScripts([script], 'script');
}

export function buildGenesysFeasibilityReportForWorkspace(
  workspace: FeasibilityWorkspaceInput
): GenesysFlowFeasibilityReport {
  return collectReportForScripts(workspace.scripts || [], 'workspace');
}

// ============================================================================
// GEN-17: MASCHINENLESBARE ADMIN-PROVISIONING-EXPORTE (VORLAGEN / MANIFESTE)
// ============================================================================

export const PROVISIONING_TEMPLATE_PLACEHOLDERS = {
  DIVISION: '<TARGET_DIVISION>',
  QUEUE_ID: '<QUEUE_UUID>',
  INTEGRATION_ID: '<INTEGRATION_NAME_OR_ID>',
  CREDENTIAL_REF: '<SECRET_REF_IN_GENESYS_ADMIN>',
  TIMEZONE: '<IANA_TIMEZONE_E_G_EUROPE_BERLIN>',
  HOLIDAY_DATE: '<YYYY-MM-DD>',
  HOLIDAY_LABEL: '<HOLIDAY_LABEL_PLACEHOLDER>',
  LOOKUP_KEY: '<LOOKUP_KEY_PLACEHOLDER>',
  LOOKUP_VALUE: '<VALUE_PLACEHOLDER>',
  DEFAULT_INQUEUE_FLOW: '<DEFAULT_INQUEUE_CALL_FLOW>',
  EMERGENCY_FLOW: '<EMERGENCY_CALL_FLOW_NAME>',
  AUDIO_FILE_PATTERN: 'audio/<PROMPT_SLUG>.wav',
} as const;

export interface GenesysProvisioningTemplateHeader {
  schemaVersion: '1.0';
  artifactKind: 'preparatory_provisioning_template';
  productionProvisioningReady: false;
  generatedAt: string;
  disclaimer: string;
}

export interface GenesysPromptUploadEntry {
  promptSlug: string;
  avayaSourceNames: string[];
  languages: string[];
  audioBindingMode: 'tts_placeholder' | 'user_prompt_ref';
  audioFilePlaceholder: string;
  ttsFallbackPlaceholder: string;
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  status: 'template_placeholder';
  actionNote: string;
}

export interface GenesysPromptUploadManifest extends GenesysProvisioningTemplateHeader {
  manifestType: 'prompt_upload_manifest';
  defaultLanguage: string;
  prompts: GenesysPromptUploadEntry[];
}

export interface GenesysQueueTemplateEntry {
  queueName: string;
  division: string;
  inQueueFlowRef: string;
  bullseyeEnabled: boolean;
  associatedSkills: string[];
  supportsCallback: boolean;
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
  placeholderFields: string[];
}

export interface GenesysSkillTemplateEntry {
  skillName: string;
  usedByQueues: string[];
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
}

export interface GenesysCompanionFlowTemplateEntry {
  flowName: string;
  archyFilename: string;
  flowType: 'inqueueCall' | 'commonModule';
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
}

export interface GenesysQueuesSkillsTemplate extends GenesysProvisioningTemplateHeader {
  templateType: 'queues_skills_skeleton';
  division: string;
  queues: GenesysQueueTemplateEntry[];
  skills: GenesysSkillTemplateEntry[];
  inQueueCompanionFlows: GenesysCompanionFlowTemplateEntry[];
  commonModules: GenesysCompanionFlowTemplateEntry[];
}

export interface GenesysScheduleGroupTemplateEntry {
  scheduleGroupName: string;
  division: string;
  timezone: string;
  openSchedules: string[];
  closedSchedules: string[];
  holidaySchedules: string[];
  avayaScheduleHints: string[];
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
  placeholderFields: string[];
}

export interface GenesysEmergencyGroupTemplateEntry {
  emergencyGroupName: string;
  division: string;
  enabledByDefault: false;
  emergencyCallFlowRef: string;
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
  placeholderFields: string[];
}

export interface GenesysSchedulesEmergencyTemplate extends GenesysProvisioningTemplateHeader {
  templateType: 'schedules_emergency_skeleton';
  division: string;
  scheduleGroups: GenesysScheduleGroupTemplateEntry[];
  emergencyGroups: GenesysEmergencyGroupTemplateEntry[];
}

export interface GenesysDataActionTemplateEntry {
  category: string;
  actionName: string;
  integrationPlaceholder: string;
  credentialPlaceholder: string;
  failOpenRecommended: boolean;
  contractSkeleton: {
    inputProperties: Array<{ name: string; type: string; placeholder: string }>;
    outputProperties: Array<{ name: string; type: string; placeholder: string }>;
  };
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
  securityNote: string;
  placeholderFields: string[];
}

export interface GenesysDataActionsTemplate extends GenesysProvisioningTemplateHeader {
  templateType: 'data_actions_skeleton';
  dataActions: GenesysDataActionTemplateEntry[];
}

export interface GenesysDataTableCsvTemplate {
  tableName: string;
  tableSlug: string;
  filePath: string;
  tableKind: 'holiday_calendar' | 'generic_lookup';
  keyColumn: 'key';
  columns: string[];
  avayaSourceVariables: string[];
  usedByScripts: string[];
  requiredBeforePublish: boolean;
  actionNote: string;
  csvContent: string;
}

export interface GenesysProvisioningArtifactDescriptor {
  path: string;
  format: 'json' | 'csv';
  category:
    | 'manifest'
    | 'prompts'
    | 'queues_skills'
    | 'schedules_emergency'
    | 'data_actions'
    | 'data_table_csv';
  itemCount: number;
  description: string;
}

export interface GenesysAdminProvisioningManifest extends GenesysProvisioningTemplateHeader {
  manifestType: 'admin_provisioning_bundle_index';
  sourceMode: string;
  defaultLanguage: string;
  targetDivision: string;
  audioBindingMode: 'tts_placeholder' | 'user_prompt_ref';
  placeholders: typeof PROVISIONING_TEMPLATE_PLACEHOLDERS;
  counts: {
    totalArtifacts: number;
    queues: number;
    skills: number;
    prompts: number;
    scheduleGroups: number;
    emergencyGroups: number;
    dataActions: number;
    dataTables: number;
    inQueueFlows: number;
    commonModules: number;
  };
  artifacts: GenesysProvisioningArtifactDescriptor[];
}

export interface GenesysAdminProvisioningBundle {
  manifest: GenesysAdminProvisioningManifest;
  promptUploadManifest: GenesysPromptUploadManifest | null;
  queuesSkillsTemplate: GenesysQueuesSkillsTemplate | null;
  schedulesEmergencyTemplate: GenesysSchedulesEmergencyTemplate | null;
  dataActionsTemplate: GenesysDataActionsTemplate | null;
  dataTableCsvTemplates: GenesysDataTableCsvTemplate[];
  /** Deterministische Map aus relativem Dateipfad (`provisioning/...`) -> UTF-8 JSON/CSV-Inhalt. */
  files: Record<string, string>;
}

export interface BuildProvisioningBundleInput {
  adminChecklist: GenesysAdminChecklistItem[];
  scripts?: FeasibilityScriptInput[];
  generatedAt?: string;
  sourceMode?: string;
  defaultLanguage?: string;
  targetDivision?: string;
  audioBindingMode?: 'tts_placeholder' | 'user_prompt_ref';
  scheduleHints?: Array<{
    scriptName?: string;
    stepName?: string;
    openingHours?: string;
    holidayAndSpecial?: string;
  }>;
  holidayRecords?: Array<{
    variableName: string;
    targetName: string;
    lookupTarget: 'dataAction' | 'dataTable' | 'review';
    booleanVarName?: string;
  }>;
  promptHints?: Array<{
    promptSlug: string;
    avayaName: string;
    audioBindingRef?: string;
  }>;
}

function toProvisioningSlug(raw: string, fallback = 'item'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function escapeProvisioningCsvCell(raw: string): string {
  const str = String(raw ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function splitDataActionChecklistName(rawName: string): { category: string; actionName: string } {
  const trimmed = String(rawName || '').trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0) {
    const category = trimmed.slice(0, slashIdx).trim();
    const actionName = trimmed.slice(slashIdx + 1).trim();
    if (category && actionName) {
      return { category, actionName };
    }
  }
  return {
    category: '<DATA_ACTION_CATEGORY>',
    actionName: trimmed || '<DATA_ACTION_NAME>',
  };
}

/**
 * GEN-17: Erzeugt deterministische, maschinenlesbare, vorbereitende Provisioning-Vorlagen
 * (JSON-Manifeste/Skeletons + Data-Table-CSV-Vorlagen) direkt aus der Admin-Checkliste
 * und optionalen Skript-/Inventar-Kontextdaten.
 *
 * Wichtig: Erzeugt ausdrücklich KEINE produktiven CX-as-Code-/Terraform-Artefakte und
 * markiert fehlende Zielorg-Parameter transparent über `<PLACEHOLDER>`-Werte.
 */
export function buildGenesysAdminProvisioningBundleFromChecklist(
  input: BuildProvisioningBundleInput
): GenesysAdminProvisioningBundle {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const sourceMode = input.sourceMode || 'strict-review';
  const defaultLanguage = (input.defaultLanguage || 'de-de').trim() || 'de-de';
  const targetDivision =
    (input.targetDivision || '').trim() || PROVISIONING_TEMPLATE_PLACEHOLDERS.DIVISION;
  const audioBindingMode = input.audioBindingMode || 'tts_placeholder';
  const checklist = input.adminChecklist || [];
  const scripts = input.scripts || [];

  const baseHeader: GenesysProvisioningTemplateHeader = {
    schemaVersion: '1.0',
    artifactKind: 'preparatory_provisioning_template',
    productionProvisioningReady: false,
    generatedAt,
    disclaimer:
      'Vorbereitende Provisioning-Vorlage (Template/Skeleton) aus statischer Avaya-Analyse. Keine direkte Produktivprovisionierung — alle <PLACEHOLDER>-Werte und Zielorg-IDs muessen vor dem Import gegen die Genesys-Cloud-Zielorganisation gepflegt und geprueft werden.',
  };

  // Collect script-level enrichment maps
  const allLanguages = new Set<string>([defaultLanguage]);
  const promptAvayaSources = new Map<string, Set<string>>();
  const queueSkillsMap = new Map<string, Set<string>>();
  const queueInQueueFlowMap = new Map<string, string>();
  const callbackQueues = new Set<string>();
  const skillQueuesMap = new Map<string, Set<string>>();
  const holidayVarsByTableLower = new Map<string, Set<string>>();
  const holidayVarsByActionLower = new Map<string, Set<string>>();

  for (const ph of input.promptHints || []) {
    const slugKey = (ph.promptSlug || '').trim().toLowerCase();
    if (!slugKey || !ph.avayaName) continue;
    if (!promptAvayaSources.has(slugKey)) promptAvayaSources.set(slugKey, new Set());
    promptAvayaSources.get(slugKey)!.add(ph.avayaName.trim());
  }

  for (const hr of input.holidayRecords || []) {
    const tKey = (hr.targetName || '').trim().toLowerCase();
    if (!tKey || !hr.variableName) continue;
    if (hr.lookupTarget === 'dataTable') {
      if (!holidayVarsByTableLower.has(tKey)) holidayVarsByTableLower.set(tKey, new Set());
      holidayVarsByTableLower.get(tKey)!.add(hr.variableName);
    } else if (hr.lookupTarget === 'dataAction') {
      if (!holidayVarsByActionLower.has(tKey)) holidayVarsByActionLower.set(tKey, new Set());
      holidayVarsByActionLower.get(tKey)!.add(hr.variableName);
    }
  }

  for (const s of scripts) {
    const irDefLang =
      s.flowIR?.meta?.defaultLanguage || s.flowIR?.meta?.language || s.flowIR?.defaultLanguage;
    if (irDefLang) allLanguages.add(irDefLang);
    for (const lang of s.flowIR?.meta?.supportedLanguages || s.flowIR?.supportedLanguages || []) {
      if (lang) allLanguages.add(lang);
    }
    const scriptInQueueFlowName = s.inQueueArchyYaml ? `${s.cleanName}_InQueue` : '';
    for (const act of s.actions || []) {
      const slug = (act.targetSlug || act.target || '').trim();
      const slugLower = slug.toLowerCase();
      if (act.languageCode) allLanguages.add(act.languageCode);
      if (act.kind === 'playAudio' && slug) {
        if (!promptAvayaSources.has(slugLower)) promptAvayaSources.set(slugLower, new Set());
        if (act.target) promptAvayaSources.get(slugLower)!.add(act.target.trim());
      } else if (act.kind === 'transferToAcd' && slug) {
        if (scriptInQueueFlowName && !queueInQueueFlowMap.has(slugLower)) {
          queueInQueueFlowMap.set(slugLower, scriptInQueueFlowName);
        }
        if (act.skills && act.skills.length > 0) {
          if (!queueSkillsMap.has(slugLower)) queueSkillsMap.set(slugLower, new Set());
          for (const sk of act.skills) {
            queueSkillsMap.get(slugLower)!.add(sk);
            const skLower = sk.toLowerCase();
            if (!skillQueuesMap.has(skLower)) skillQueuesMap.set(skLower, new Set());
            skillQueuesMap.get(skLower)!.add(slug);
          }
        }
      } else if (act.kind === 'createCallback' && slug) {
        callbackQueues.add(slugLower);
      }
    }
    for (const rec of s.migrationGraph?.diagnostics?.resolvedHolidayLookups || []) {
      const tKey = (rec.targetName || '').trim().toLowerCase();
      if (!tKey) continue;
      if (rec.lookupTarget === 'dataTable') {
        if (!holidayVarsByTableLower.has(tKey)) holidayVarsByTableLower.set(tKey, new Set());
        holidayVarsByTableLower.get(tKey)!.add(rec.variableName);
      } else {
        if (!holidayVarsByActionLower.has(tKey)) holidayVarsByActionLower.set(tKey, new Set());
        holidayVarsByActionLower.get(tKey)!.add(rec.variableName);
      }
    }
  }

  const languageList = Array.from(allLanguages).sort((a, b) => a.localeCompare(b));
  const scheduleHintStrings = Array.from(
    new Set(
      (input.scheduleHints || [])
        .map((h) =>
          [h.scriptName, h.stepName, h.openingHours, h.holidayAndSpecial]
            .filter(Boolean)
            .join(' · ')
        )
        .filter(Boolean)
    )
  ).slice(0, 20);

  // Partition checklist items by objectType
  const queueItems = checklist.filter((c) => c.objectType === 'Queue');
  const skillItems = checklist.filter((c) => c.objectType === 'Skill & Bullseye');
  const promptItems = checklist.filter((c) => c.objectType === 'Audio Prompt');
  const scheduleGroupItems = checklist.filter((c) => c.objectType === 'Schedule Group');
  const emergencyGroupItems = checklist.filter((c) => c.objectType === 'Emergency Group');
  const dataActionItems = checklist.filter((c) => c.objectType === 'Data Action');
  const dataTableItems = checklist.filter((c) => c.objectType === 'Data Table');
  const inQueueItems = checklist.filter((c) => c.objectType === 'In-Queue Call Flow');
  const commonModuleItems = checklist.filter((c) => c.objectType === 'Common Module');

  // 1. Prompt Upload Manifest
  const promptUploadManifest: GenesysPromptUploadManifest | null =
    promptItems.length > 0
      ? {
          ...baseHeader,
          manifestType: 'prompt_upload_manifest',
          defaultLanguage,
          prompts: promptItems.map((item) => {
            const slug = toProvisioningSlug(item.name, 'prompt');
            const sources = Array.from(promptAvayaSources.get(item.name.toLowerCase()) || []);
            return {
              promptSlug: item.name,
              avayaSourceNames: sources.length > 0 ? sources : [item.name],
              languages: [...languageList],
              audioBindingMode,
              audioFilePlaceholder: `audio/${slug}.wav`,
              ttsFallbackPlaceholder: `Prompt: ${item.name}`,
              usedByScripts: [...item.usedByScripts],
              requiredBeforePublish: item.requiredBeforePublish,
              status: 'template_placeholder',
              actionNote: item.actionNote,
            };
          }),
        }
      : null;

  // 2. Queues, Skills & Companion Flows Template
  const queuesSkillsTemplate: GenesysQueuesSkillsTemplate | null =
    queueItems.length > 0 ||
    skillItems.length > 0 ||
    inQueueItems.length > 0 ||
    commonModuleItems.length > 0
      ? {
          ...baseHeader,
          templateType: 'queues_skills_skeleton',
          division: targetDivision,
          queues: queueItems.map((item) => {
            const qLower = item.name.toLowerCase();
            const associatedSkills = Array.from(queueSkillsMap.get(qLower) || []).sort((a, b) =>
              a.localeCompare(b)
            );
            const inQueueFlowRef =
              queueInQueueFlowMap.get(qLower) ||
              PROVISIONING_TEMPLATE_PLACEHOLDERS.DEFAULT_INQUEUE_FLOW;
            const bullseyeEnabled =
              associatedSkills.length > 0 || /bullseye/i.test(item.actionNote || '');
            const supportsCallback =
              callbackQueues.has(qLower) || /callback/i.test(item.actionNote || '');
            const placeholderFields: string[] = [];
            if (targetDivision === PROVISIONING_TEMPLATE_PLACEHOLDERS.DIVISION) {
              placeholderFields.push('division');
            }
            if (inQueueFlowRef === PROVISIONING_TEMPLATE_PLACEHOLDERS.DEFAULT_INQUEUE_FLOW) {
              placeholderFields.push('inQueueFlowRef');
            }
            return {
              queueName: item.name,
              division: targetDivision,
              inQueueFlowRef,
              bullseyeEnabled,
              associatedSkills,
              supportsCallback,
              usedByScripts: [...item.usedByScripts],
              requiredBeforePublish: item.requiredBeforePublish,
              actionNote: item.actionNote,
              placeholderFields,
            };
          }),
          skills: skillItems.map((item) => ({
            skillName: item.name,
            usedByQueues: Array.from(skillQueuesMap.get(item.name.toLowerCase()) || []).sort(
              (a, b) => a.localeCompare(b)
            ),
            usedByScripts: [...item.usedByScripts],
            requiredBeforePublish: item.requiredBeforePublish,
            actionNote: item.actionNote,
          })),
          inQueueCompanionFlows: inQueueItems.map((item) => ({
            flowName: item.name,
            archyFilename: `${item.name}.yaml`,
            flowType: 'inqueueCall',
            usedByScripts: [...item.usedByScripts],
            requiredBeforePublish: item.requiredBeforePublish,
            actionNote: item.actionNote,
          })),
          commonModules: commonModuleItems.map((item) => ({
            flowName: item.name,
            archyFilename: `${item.name}.yaml`,
            flowType: 'commonModule',
            usedByScripts: [...item.usedByScripts],
            requiredBeforePublish: item.requiredBeforePublish,
            actionNote: item.actionNote,
          })),
        }
      : null;

  // 3. Schedules & Emergency Groups Template
  const schedulesEmergencyTemplate: GenesysSchedulesEmergencyTemplate | null =
    scheduleGroupItems.length > 0 || emergencyGroupItems.length > 0
      ? {
          ...baseHeader,
          templateType: 'schedules_emergency_skeleton',
          division: targetDivision,
          scheduleGroups: scheduleGroupItems.map((item) => {
            const slug = toProvisioningSlug(item.name, 'ScheduleGroup');
            const placeholderFields = ['timezone', 'openSchedules', 'closedSchedules', 'holidaySchedules'];
            if (targetDivision === PROVISIONING_TEMPLATE_PLACEHOLDERS.DIVISION) {
              placeholderFields.unshift('division');
            }
            return {
              scheduleGroupName: item.name,
              division: targetDivision,
              timezone: PROVISIONING_TEMPLATE_PLACEHOLDERS.TIMEZONE,
              openSchedules: [`${slug}_Open_Schedule`],
              closedSchedules: [`${slug}_Closed_Schedule`],
              holidaySchedules: [`${slug}_Holiday_Schedule`],
              avayaScheduleHints: scheduleHintStrings,
              usedByScripts: [...item.usedByScripts],
              requiredBeforePublish: item.requiredBeforePublish,
              actionNote: item.actionNote,
              placeholderFields,
            };
          }),
          emergencyGroups: emergencyGroupItems.map((item) => {
            const placeholderFields = ['emergencyCallFlowRef'];
            if (targetDivision === PROVISIONING_TEMPLATE_PLACEHOLDERS.DIVISION) {
              placeholderFields.unshift('division');
            }
            return {
              emergencyGroupName: item.name,
              division: targetDivision,
              enabledByDefault: false,
              emergencyCallFlowRef: PROVISIONING_TEMPLATE_PLACEHOLDERS.EMERGENCY_FLOW,
              usedByScripts: [...item.usedByScripts],
              requiredBeforePublish: item.requiredBeforePublish,
              actionNote: item.actionNote,
              placeholderFields,
            };
          }),
        }
      : null;

  // 4. Data Actions Contract Skeleton Template
  const dataActionsTemplate: GenesysDataActionsTemplate | null =
    dataActionItems.length > 0
      ? {
          ...baseHeader,
          templateType: 'data_actions_skeleton',
          dataActions: dataActionItems.map((item) => {
            const { category, actionName } = splitDataActionChecklistName(item.name);
            const isHoliday =
              /holiday|feiertag/i.test(category) ||
              /holiday|feiertag/i.test(actionName) ||
              holidayVarsByActionLower.has(actionName.toLowerCase()) ||
              holidayVarsByActionLower.has(item.name.toLowerCase());
            const isQueueObs =
              category === 'Genesys_Cloud_Data_Actions' ||
              /queue_observation|estimated_wait/i.test(actionName);
            const inputProperties = isHoliday
              ? [{ name: 'date', type: 'string', placeholder: PROVISIONING_TEMPLATE_PLACEHOLDERS.HOLIDAY_DATE }]
              : isQueueObs
              ? [{ name: 'queueId', type: 'string', placeholder: PROVISIONING_TEMPLATE_PLACEHOLDERS.QUEUE_ID }]
              : [{ name: '<INPUT_PARAM_NAME>', type: 'string', placeholder: '<INPUT_VALUE_OR_EXPRESSION>' }];
            const outputProperties = isHoliday
              ? [{ name: 'isHoliday', type: 'boolean', placeholder: 'Flow.IsExternalHolidayToday' }]
              : isQueueObs
              ? [{ name: 'oOnQueueUsers', type: 'integer', placeholder: 'Task.OnQueueAgents' }]
              : [{ name: '<OUTPUT_FIELD_NAME>', type: 'string', placeholder: '<FLOW_OR_TASK_VARIABLE>' }];
            return {
              category,
              actionName,
              integrationPlaceholder: PROVISIONING_TEMPLATE_PLACEHOLDERS.INTEGRATION_ID,
              credentialPlaceholder: PROVISIONING_TEMPLATE_PLACEHOLDERS.CREDENTIAL_REF,
              failOpenRecommended: isHoliday,
              contractSkeleton: {
                inputProperties,
                outputProperties,
              },
              usedByScripts: [...item.usedByScripts],
              requiredBeforePublish: item.requiredBeforePublish,
              actionNote: item.actionNote,
              securityNote:
                'Keine Zugangsdaten/API-Keys im Flow oder Template hinterlegen — Authentifizierung ausschliesslich ueber Genesys Cloud Integration Credentials.',
              placeholderFields: ['integrationPlaceholder', 'credentialPlaceholder'],
            };
          }),
        }
      : null;

  // 5. Data Table CSV Templates
  const usedTableSlugs = new Set<string>();
  const dataTableCsvTemplates: GenesysDataTableCsvTemplate[] = dataTableItems.map((item) => {
    let tableSlug = toProvisioningSlug(item.name, 'DataTable');
    let suffix = 2;
    while (usedTableSlugs.has(tableSlug.toLowerCase())) {
      tableSlug = `${toProvisioningSlug(item.name, 'DataTable')}_${suffix}`;
      suffix += 1;
    }
    usedTableSlugs.add(tableSlug.toLowerCase());
    const tLower = item.name.toLowerCase();
    const avayaSourceVariables = Array.from(holidayVarsByTableLower.get(tLower) || []).sort(
      (a, b) => a.localeCompare(b)
    );
    const isHolidayTable =
      avayaSourceVariables.length > 0 || /holiday|feiertag/i.test(item.name) || /feiertag/i.test(item.actionNote || '');

    const columns = isHolidayTable
      ? ['key', 'is_holiday', 'description', 'avaya_source_variable']
      : ['key', 'value', 'notes'];

    const rows: string[][] = [columns];
    if (isHolidayTable) {
      const varsForRows =
        avayaSourceVariables.length > 0 ? avayaSourceVariables : ['<AVAYA_HOLIDAY_VAR>'];
      for (const vName of varsForRows) {
        rows.push([
          PROVISIONING_TEMPLATE_PLACEHOLDERS.HOLIDAY_DATE,
          'true',
          PROVISIONING_TEMPLATE_PLACEHOLDERS.HOLIDAY_LABEL,
          vName,
        ]);
      }
    } else {
      rows.push([
        PROVISIONING_TEMPLATE_PLACEHOLDERS.LOOKUP_KEY,
        PROVISIONING_TEMPLATE_PLACEHOLDERS.LOOKUP_VALUE,
        'Template-Eintrag — vor Genesys Data-Table-Import durch produktive Werte ersetzen',
      ]);
    }

    const csvContent = rows
      .map((row) => row.map((cell) => escapeProvisioningCsvCell(cell)).join(','))
      .join('\n');

    return {
      tableName: item.name,
      tableSlug,
      filePath: `provisioning/data-tables/${tableSlug}.template.csv`,
      tableKind: isHolidayTable ? 'holiday_calendar' : 'generic_lookup',
      keyColumn: 'key',
      columns,
      avayaSourceVariables,
      usedByScripts: [...item.usedByScripts],
      requiredBeforePublish: item.requiredBeforePublish,
      actionNote: item.actionNote,
      csvContent,
    };
  });

  // Assemble deterministic file map + top-level manifest index
  const files: Record<string, string> = {};
  const artifacts: GenesysProvisioningArtifactDescriptor[] = [];

  if (promptUploadManifest) {
    const p = 'provisioning/prompt-upload-manifest.json';
    files[p] = JSON.stringify(promptUploadManifest, null, 2);
    artifacts.push({
      path: p,
      format: 'json',
      category: 'prompts',
      itemCount: promptUploadManifest.prompts.length,
      description: 'Maschinenlesbares Prompt-Upload-Manifest (Slugs, Sprachen, Audio-Dateipfad-Platzhalter)',
    });
  }

  if (queuesSkillsTemplate) {
    const p = 'provisioning/queues-skills-template.json';
    files[p] = JSON.stringify(queuesSkillsTemplate, null, 2);
    artifacts.push({
      path: p,
      format: 'json',
      category: 'queues_skills',
      itemCount:
        queuesSkillsTemplate.queues.length +
        queuesSkillsTemplate.skills.length +
        queuesSkillsTemplate.inQueueCompanionFlows.length +
        queuesSkillsTemplate.commonModules.length,
      description:
        'Vorbereitendes Skeleton fuer ACD-Queues, Skills/Bullseye, In-Queue Begleit-Flows und Common Modules',
    });
  }

  if (schedulesEmergencyTemplate) {
    const p = 'provisioning/schedules-emergency-template.json';
    files[p] = JSON.stringify(schedulesEmergencyTemplate, null, 2);
    artifacts.push({
      path: p,
      format: 'json',
      category: 'schedules_emergency',
      itemCount:
        schedulesEmergencyTemplate.scheduleGroups.length +
        schedulesEmergencyTemplate.emergencyGroups.length,
      description: 'Vorbereitendes Skeleton fuer Schedule Groups und Emergency Groups',
    });
  }

  if (dataActionsTemplate) {
    const p = 'provisioning/data-actions-template.json';
    files[p] = JSON.stringify(dataActionsTemplate, null, 2);
    artifacts.push({
      path: p,
      format: 'json',
      category: 'data_actions',
      itemCount: dataActionsTemplate.dataActions.length,
      description:
        'Vorbereitendes Data-Action-Contract-Skeleton (ohne Secrets, mit Integrations-Platzhaltern)',
    });
  }

  for (const dt of dataTableCsvTemplates) {
    files[dt.filePath] = dt.csvContent;
    artifacts.push({
      path: dt.filePath,
      format: 'csv',
      category: 'data_table_csv',
      itemCount: 1,
      description: `Data-Table-CSV-Vorlage fuer "${dt.tableName}" (${dt.tableKind === 'holiday_calendar' ? 'Feiertags-Kalender' : 'Lookup-Tabelle'})`,
    });
  }

  const manifest: GenesysAdminProvisioningManifest = {
    ...baseHeader,
    manifestType: 'admin_provisioning_bundle_index',
    sourceMode,
    defaultLanguage,
    targetDivision,
    audioBindingMode,
    placeholders: PROVISIONING_TEMPLATE_PLACEHOLDERS,
    counts: {
      totalArtifacts: artifacts.length > 0 ? artifacts.length + 1 : 0,
      queues: queueItems.length,
      skills: skillItems.length,
      prompts: promptItems.length,
      scheduleGroups: scheduleGroupItems.length,
      emergencyGroups: emergencyGroupItems.length,
      dataActions: dataActionItems.length,
      dataTables: dataTableItems.length,
      inQueueFlows: inQueueItems.length,
      commonModules: commonModuleItems.length,
    },
    artifacts:
      artifacts.length > 0
        ? [
            {
              path: 'provisioning/provisioning-manifest.json',
              format: 'json',
              category: 'manifest',
              itemCount: artifacts.length,
              description: 'Index aller erzeugten vorbereitenden Admin-Provisioning-Vorlagen',
            },
            ...artifacts,
          ]
        : [],
  };

  if (artifacts.length > 0) {
    files['provisioning/provisioning-manifest.json'] = JSON.stringify(manifest, null, 2);
  }

  return {
    manifest,
    promptUploadManifest,
    queuesSkillsTemplate,
    schedulesEmergencyTemplate,
    dataActionsTemplate,
    dataTableCsvTemplates,
    files,
  };
}
