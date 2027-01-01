/** DevDeck – Agent-Protokoll: exakte Action-Allowlist und Kommando-Strukturen. */

/** Die EINZIG erlaubten Agent-Aktionen. `command.run` (freier Befehl) verweigert der Agent, solange die Maschine nicht lokal freigeschaltet ist. */
export const AGENT_ACTIONS = [
  'workspace.status',
  'workspace.sync',
  'workspace.push',
  'workspace.provision',
  'workspace.deploy',
  'context.refresh',
  'env.refresh',
  'dependencies.install',
  'editor.open',
  'terminal.open',
  'coding_agent.start',
  'agent.configure',
  'agent.update',
  'agent.autostart',
  'patches.install',
  'project.import',
  'backup.detect',
  'backup.scan',
  'backup.run',
  'backup.restore',
  'backup.export',
  'backup.import',
  'backup.prune',
  'backup.receive',
  'remote.detect',
  'remote.install',
  'remote.open',
  'command.run',
] as const;

/** Aktuelle Agent-Version; ältere Agenten kennen neuere Aktionen nicht und gelten als veraltet. */
export const CURRENT_AGENT_VERSION = '0.27.0';

function versionParts(v: string): number[] {
  return v.split('.').map((p) => Number.parseInt(p, 10) || 0);
}

export function compareVersions(a: string, b: string): number {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isAgentOutdated(version: string | null | undefined): boolean {
  if (!version) return true;
  return compareVersions(version, CURRENT_AGENT_VERSION) < 0;
}

/** Ab dieser Agent-Version existiert die Aktion `agent.update` (Selbst-Update). */
export const MIN_SELF_UPDATE_VERSION = '0.2.0';

/** Ab welcher Agent-Version eine (neuere) Aktion existiert; ältere Agenten lehnen sie ab. */
export const MIN_AGENT_VERSION_FOR_ACTION: Partial<Record<string, string>> = {
  'project.import': '0.4.0',
  'workspace.deploy': '0.8.0',
  'agent.autostart': '0.14.0',
  'patches.install': '0.15.0',
  'backup.detect': '0.16.0',
  'backup.scan': '0.16.0',
  'backup.run': '0.16.0',
  'backup.restore': '0.16.0',
  'backup.export': '0.17.0',
  'backup.import': '0.17.0',
  'backup.prune': '0.17.0',
  'remote.detect': '0.19.0',
  'remote.install': '0.19.0',
  'remote.open': '0.19.0',
  'workspace.push': '0.19.2',
  'command.run': '0.20.0',
  // keine Aktion, sondern Teil des Heartbeats: Server-Wächter
  watchdog: '0.21.0',
  // Claude-Hooks beim Sync/Provisionieren eintragen
  claude_hooks: '0.22.0',
  // Projekte je Maschine: Secrets nach Einstellung, Git-Token auf Abruf
  'env.refresh': '0.24.0',
  // Nur-Backup-Projekte: beliebige Dateien/Ordner, Sync, direkt auf eine andere Maschine
  'backup.receive': '0.25.0',
  // keine Aktion: Quellen in Programm- und freigegebenen Systemordnern
  'backup.released_paths': '0.27.0',
};

export function agentSupportsAction(version: string | null | undefined, action: string): boolean {
  const min = MIN_AGENT_VERSION_FOR_ACTION[action];
  if (!min) return true;
  if (!version) return false;
  return compareVersions(version, min) >= 0;
}

export function supportsSelfUpdate(version: string | null | undefined): boolean {
  if (!version) return false;
  return compareVersions(version, MIN_SELF_UPDATE_VERSION) >= 0;
}

/** Live-Status einer Claude-Code-Session: arbeitet, wartet auf eine Freigabe/Antwort oder ist bereit für die nächste Eingabe. */
export type LiveSessionState = 'working' | 'waiting' | 'ready';
export const LIVE_SESSION_REPORTS = ['working', 'waiting', 'ready', 'ended'] as const;

/** Höchstzahl Updates je Installationsauftrag und erlaubtes Format einer Update-Kennung (kein Bindestrich am Anfang → keine Optionen). */
export const MAX_PATCH_INSTALL_IDS = 100;
export const PATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._:+@~/=()-]{0,119}$/;

/** Grenzen für `command.run` (Server und Agent prüfen beide). */
export const MAX_COMMAND_LENGTH = 4000;
export const MAX_COMMAND_OUTPUT = 200_000;
export const MAX_COMMAND_TIMEOUT_SECONDS = 30 * 60;

export interface RemoteCommandResult {
  /** null, wenn der Prozess durch ein Signal endete */
  exit_code: number | null;
  signal: string | null;
  timed_out: boolean;
  /** Ausgabe war länger als MAX_COMMAND_OUTPUT; es steht nur das Ende drin */
  truncated: boolean;
  output: string;
  duration_ms: number;
}

/** Ein Eintrag im Tab „Befehle“ einer Maschine. */
export interface RemoteCommandDto {
  id: string;
  command: string;
  timeout_seconds: number;
  status: AgentCommandStatus;
  error: string | null;
  requested_by: string | null;
  created_at: string;
  finished_at: string | null;
  result: RemoteCommandResult | null;
}

export type AgentAction = (typeof AGENT_ACTIONS)[number];

export function isAgentAction(value: unknown): value is AgentAction {
  return typeof value === 'string' && (AGENT_ACTIONS as readonly string[]).includes(value);
}

export type AgentCommandStatus = 'queued' | 'running' | 'done' | 'failed' | 'expired';

export interface AgentCommandPayload {
  id: string;
  action: AgentAction;
  payload: Record<string, unknown>;
  created_at: string;
  expires_at: string | null;
}

export interface AgentCommandResultData {
  status: 'done' | 'failed';
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

/** Readiness-Status einzelner Checks und Gesamt (Spezifikation §17). */
export type ReadinessLevel = 'OK' | 'WARNING' | 'BLOCKED';
export type ReadinessOverall = 'READY' | 'WARNING' | 'BLOCKED';

export interface ReadinessCheck {
  name: string;
  status: ReadinessLevel;
  detail?: string;
}

export interface ReadinessReport {
  overall: ReadinessOverall;
  checks: ReadinessCheck[];
}

/** Heartbeat des Agenten. */
export interface HeartbeatRequest {
  agent_version: string;
  platform: string;
  workspace_root?: string;
  /** Diagnose: Commit/Node/Startdatei des laufenden Agent-Prozesses */
  agent_commit?: string | null;
  agent_node?: string | null;
  agent_entry?: string | null;
  /** Hardware-/System-Inventar (ab Agent 0.9.0, nur bei Änderung/alle 15 Minuten) */
  inventory?: import('./types.js').MachineInventory;
  /** Installierte Software (ab Agent 0.11.0, beim Start und danach stündlich) */
  applications?: { collected_at: string; items: import('./types.js').MachineApplication[] };
  /** Patch-Stand (ab Agent 0.12.0, beim Start und danach alle 6 Stunden) */
  patches?: import('./types.js').MachinePatches;
  /** Fehlerprotokolle seit der letzten Meldung (ab Agent 0.13.0, alle 15 Minuten) */
  logs?: { collected_at: string; entries: import('./types.js').MachineLogEntry[]; notes: string[] };
  /** Ergebnisse der Monitoring-Prüfungen auf dieser Maschine (ab Agent 0.18.0) */
  probe_results?: import('./monitoring.js').ProbeResult[];
  /** Autostart-Zustand des Agents (ab Agent 0.14.0, beim Start und danach stündlich) */
  autostart?: import('./types.js').MachineAutostart;
  /** VNC-Zustand für den Remote-Tab (ab Agent 0.19.0, beim Start und danach stündlich) */
  remote?: import('./types.js').MachineRemote;
  /** Ist die Maschine lokal für freie Befehle freigeschaltet? (ab Agent 0.20.0) */
  remote_commands?: boolean;
  /** Stand der Wächter-Konfiguration auf dieser Maschine (ab Agent 0.21.0) */
  watchdog_revision?: string | null;
  workspaces?: Array<{
    workspace_id?: string;
    project?: string;
    local_path: string;
    branch?: string | null;
    status?: string;
  }>;
}

/** Auftrag an eine Maschine, den DevDeck-Server zu überwachen und einen Ausfall selbst per Telegram zu melden. */
export interface WatchdogConfig {
  revision: string;
  bot_token: string;
  chat_id: string;
  /** Erst nach so vielen Minuten ohne Antwort melden */
  minutes: number;
}

/** Enrollment: Agent erhält einmalig Maschinen-Token. */
export interface EnrollRequest {
  enrollment_token: string;
  name: string;
  platform: string;
  agent_version: string;
}

export interface EnrollResponse {
  machine_id: string;
  machine_token: string;
  server_time: string;
}

/** Git-Zustand eines Workspaces, vom Agenten gemeldet. */
export interface GitState {
  branch: string | null;
  commit: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  files: string[];
  author?: string | null;
  committed_at?: string | null;
  message?: string | null;
}

export const AGENT_PROTOCOL_VERSION = 1;
