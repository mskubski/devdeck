/** DevDeck – API-Datenstrukturen (DTOs) für Server, Agent und CLI. */
import type { Environment, ProjectRole, SecretCapability, SystemRole } from './roles.js';
import type { GitState, LiveSessionState, ReadinessReport } from './protocol.js';

export interface UserDto {
  id: string;
  email: string;
  display_name: string | null;
  system_role: SystemRole;
  disabled: boolean;
  created_at: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

/** `coding`: Projekt mit Quellcode; `backup`: sichert nur Dateien und Ordner von Maschinen. */
export const PROJECT_KINDS = ['coding', 'backup'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export interface ProjectDto {
  id: string;
  name: string;
  slug: string;
  kind: ProjectKind;
  description: string | null;
  repo_remote: string | null;
  default_branch: string | null;
  created_at: string;
  archived_at: string | null;
  /** Live-Status: Claude-Hooks beim Sync in die Workspaces eintragen */
  claude_hooks?: boolean;
  role?: ProjectRole;
}

export interface MemberDto {
  user_id: string;
  email: string;
  display_name: string | null;
  role: ProjectRole;
  created_at: string;
}

export type TaskStatus = 'open' | 'in_progress' | 'done' | 'cancelled';
export interface TaskDto {
  id: string;
  project_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  /** Verknüpftes GitHub-Issue (wenn der Issue-Abgleich aktiv ist) */
  github_issue?: GithubIssueRef | null;
}

/** Verweis auf ein GitHub-Issue. */
export interface GithubIssueRef {
  number: number;
  url: string;
}

export type DecisionStatus = 'proposed' | 'accepted' | 'superseded' | 'rejected';
export interface DecisionDto {
  id: string;
  project_id: string;
  title: string;
  rationale: string | null;
  context: string | null;
  alternative: string | null;
  status: DecisionStatus;
  created_by: string | null;
  created_at: string;
  decided_at: string | null;
}

export type ChangelogSource = 'manual' | 'handover' | 'agent';
export interface ChangelogEntryDto {
  id: string;
  project_id: string;
  version: string | null;
  summary: string;
  body: string | null;
  source: ChangelogSource;
  session_id: string | null;
  created_by: string | null;
  created_at: string;
}

export interface KnownIssueDto {
  id: string;
  project_id: string;
  title: string;
  description: string | null;
  status: 'open' | 'resolved';
  severity: 'low' | 'medium' | 'high';
  created_by: string | null;
  created_at: string;
  resolved_at: string | null;
  github_issue?: GithubIssueRef | null;
}

export type MachineStatus = 'online' | 'offline' | 'revoked';
export interface MachineDto {
  id: string;
  owner_user_id: string;
  name: string;
  platform: string;
  agent_version: string | null;
  workspace_root: string | null;
  agent_outdated: boolean;
  /** Agent kennt `agent.update` (≥ 0.2.0) – auch wenn er nicht die allerneueste Version ist. */
  agent_can_self_update: boolean;
  /** Diagnose: Commit/Node/Startdatei des laufenden Agent-Prozesses (ab Agent 0.7.0) */
  agent_commit?: string | null;
  agent_node?: string | null;
  agent_entry?: string | null;
  /** Hinweis, wenn ein Update „erfolgreich“ war, der Agent aber noch mit alter Version läuft */
  update_warning?: string | null;
  agent_status: MachineStatus;
  last_seen_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** Läuft der Agent beim Hochfahren/Anmelden automatisch an? null = unbekannt (Agent meldet es noch nicht) */
  autostart: MachineAutostart | null;
  /** Agent kennt `agent.autostart` (≥ 0.14.0) */
  agent_can_autostart: boolean;
  /** Agent kann Updates installieren (`patches.install`, ≥ 0.15.0) */
  agent_can_install_patches: boolean;
  /** Agent kann Projekte samt Secrets selbst einrichten (Tab „Projekte“, ≥ 0.24.0) */
  agent_can_projects: boolean;
  /** VNC-Zustand der Maschine (Tab „Remote“); null = noch nicht gemeldet */
  remote: MachineRemote | null;
  /** Agent kennt die Remote-Aktionen (≥ 0.19.0) */
  agent_can_remote: boolean;
  /** Ist ein VNC-Passwort verschlüsselt hinterlegt? (Der Wert selbst wird nie angezeigt.) */
  remote_password_set: boolean;
  /** Agent kennt freie Befehle (`command.run`, ≥ 0.20.0) */
  agent_can_run_commands: boolean;
  /** Maschine ist lokal für freie Befehle freigeschaltet (vom Agent gemeldet) */
  commands_enabled: boolean;
}

/** Fernzugriff per VNC: was läuft auf der Maschine, und was kann der Agent einrichten. */
export interface MachineRemote {
  checked_at: string;
  vnc: {
    running: boolean;
    port: number | null;
    /** z. B. „TightVNC“, „x11vnc“ (aus den laufenden Prozessen, kann fehlen) */
    software: string | null;
    /** true: nur lokal erreichbar (gut, DevDeck tunnelt es); false: auch im Netzwerk erreichbar; null: unbekannt */
    local_only: boolean | null;
    /** Der VNC-Server verweigert localhost (z. B. TightVNC ohne „Loopback zulassen“); DevDeck verbindet dann über die Netzwerkadresse der Maschine */
    loopback_blocked?: boolean | null;
  };
  install: {
    /** Der Agent kann einen VNC-Server selbst einrichten */
    possible: boolean;
    method: string | null;
    /** Warum nicht (oder Hinweis) */
    reason: string | null;
  };
  env: {
    /** Linux: x11 | wayland | tty */
    session: string | null;
    package_manager: string | null;
    /** Agent läuft mit Administrator-/Root-Rechten */
    elevated: boolean;
    /** Linux/macOS: sudo ohne Passwort möglich */
    sudo: boolean | null;
    winget: boolean | null;
    x11vnc: boolean | null;
  };
}

/** Autostart-Zustand des Agents auf der Maschine. */
export interface MachineAutostart {
  enabled: boolean;
  /** z. B. „systemd-Benutzerdienst“, „LaunchAgent“, „Windows-Autostart …“ */
  method: string;
  /** Hinweis, z. B. dass der Start erst nach Anmeldung erfolgt */
  detail: string | null;
}

/** Hardware-/System-Inventar einer Maschine, vom Agenten gesammelt (keine Geheimnisse, nur Metadaten). */
/** info = reine Angabe ohne Bewertung */
export type InventoryLevel = 'ok' | 'warn' | 'bad' | 'info' | 'unknown';

export interface MachineInventory {
  collected_at: string;
  platform: string;
  hostname: string | null;
  user: string | null;
  device: {
    manufacturer?: string | null;
    model?: string | null;
    version?: string | null;
    processor?: string | null;
    serial?: string | null;
    ram_gb?: number | null;
    bios?: string | null;
  };
  os: {
    name?: string | null;
    version?: string | null;
    build?: string | null;
    language?: string | null;
    arch?: string | null;
    kernel?: string | null;
  };
  disks: Array<{ name: string; label?: string | null; total_gb: number; free_gb: number }>;
  /** Sicherheitsstatus je Plattform; `level` entscheidet über die Farbe in der Oberfläche. */
  security: Array<{ label: string; value: string; level: InventoryLevel }>;
  network: { ips: string[] };
  runtime: { boot_time?: string | null; node?: string | null };
  /** Detail-Inventar (ab Agent 0.10.0) */
  cpu?: {
    name?: string | null;
    manufacturer?: string | null;
    description?: string | null;
    cores?: number | null;
    threads?: number | null;
    speed_ghz?: number | null;
    data_width?: number | null;
    l2_cache_kb?: number | null;
    architecture?: string | null;
  };
  bios_info?: {
    manufacturer?: string | null;
    serial?: string | null;
    smbios_version?: string | null;
    version?: string | null;
    release_date?: string | null;
    software_id?: string | null;
  };
  memory_modules?: Array<{
    manufacturer?: string | null;
    capacity_gb: number;
    part_number?: string | null;
    locator?: string | null;
    form_factor?: string | null;
    speed_mhz?: number | null;
  }>;
  network_adapters?: Array<{
    name: string;
    mac?: string | null;
    ipv4: string[];
    ipv6: string[];
    connected: boolean;
  }>;
}

/** Installierte Software (Windows: Programme, Linux: Pakete/Snaps/Flatpaks, macOS: Apps/Homebrew). */
export interface MachineApplication {
  name: string;
  version: string | null;
  publisher: string | null;
  identifier: string | null;
  source: string;
}

export interface MachineApplicationsDto {
  applications: MachineApplication[];
  applications_at: string | null;
}

/** Patch-Stand: nur was ein Update braucht wird gelistet (kritisch > Sicherheit > sonstige). */
export type PatchStatus = 'critical' | 'security' | 'update';

export interface MachinePatchItem {
  vendor: string | null;
  name: string;
  /** installierte Version, soweit bekannt */
  version: string | null;
  /** verfügbare Version bzw. Update-Kennung (z. B. KB-Nummer) */
  available: string | null;
  status: PatchStatus;
  kind: 'os' | 'app';
  detail: string | null;
  /** Kennung, mit der der Agent das Update installiert (Windows: Update-ID bzw. winget-ID, Linux: Paketname, macOS: Label bzw. Formelname); ab Agent 0.15.0 */
  id?: string | null;
}

export interface MachineInstalledUpdate {
  id: string;
  description: string | null;
  installed_on: string | null;
}

export interface MachinePatches {
  collected_at: string;
  scanner: string;
  total: number;
  critical: number;
  /** kritisch + sicherheitsrelevant */
  security: number;
  reboot_required: boolean | null;
  last_installed_at: string | null;
  items: MachinePatchItem[];
  installed: MachineInstalledUpdate[];
  notes: string[];
}

/** Ergebnis der Installation eines einzelnen Updates. */
export interface MachinePatchInstallResult {
  id: string;
  name: string | null;
  ok: boolean;
  message: string;
}

/** Ausgang eines Installationsauftrags (Antwort auf den Befehlsstatus). */
export interface MachinePatchInstallOutcome {
  results: MachinePatchInstallResult[];
  /** Neustart nötig (wird nie automatisch ausgeführt) */
  reboot_required: boolean | null;
}

/** Maschine mit ausstehenden sicherheitsrelevanten Updates (für die Anzeige in der Kopfleiste). */
export interface MachineSecurityAlert {
  id: string;
  name: string;
  security: number;
  critical: number;
  reboot_required: boolean | null;
}

export interface MachinePatchesDto {
  patches: MachinePatches | null;
  patches_at: string | null;
}

/** Fehlerprotokoll-Eintrag einer Maschine (nur Kritisch/Fehler). */
export type MachineLogLevel = 'critical' | 'error';

export interface MachineLogEntry {
  /** ISO-Zeitpunkt (UTC) */
  time: string;
  /** Aus welchem Protokoll/welcher Datei, z. B. „System (Ereignisanzeige)“, „journal (Kernel)“ */
  source: string;
  /** Quelle innerhalb des Protokolls (Anbieter, Dienst, Prozess) */
  provider: string | null;
  event_id: string | null;
  level: MachineLogLevel;
  message: string;
}

export interface MachineLogsDto {
  entries: Array<MachineLogEntry & { id: number }>;
  /** Anzahl je Protokoll (alle gespeicherten Einträge, unabhängig vom Filter) */
  sources: Array<{ source: string; count: number }>;
  total: number;
  logs_at: string | null;
  notes: string[];
  retention_days: number;
}

export interface MachineCustomField {
  label: string;
  value: string;
}

export interface MachineDetailDto extends MachineDto {
  inventory: MachineInventory | null;
  inventory_at: string | null;
  custom_fields: MachineCustomField[];
  /** Freigegebene Systemordner, die als Backup-Quelle erlaubt sind */
  backup_released_paths: string[];
}

export type WorkspaceStatus =
  | 'unknown'
  | 'provisioning'
  | 'ready'
  | 'warning'
  | 'blocked'
  | 'offline';

export interface WorkspaceDto {
  id: string;
  project_id: string;
  machine_id: string | null;
  owner_user_id: string;
  local_path: string;
  repo_remote: string | null;
  branch: string | null;
  /** Branch, den „Deploy“ holt (und auf den dabei gewechselt wird); null = Standard-Branch des Projekts */
  deploy_branch?: string | null;
  status: WorkspaceStatus;
  last_git_commit: string | null;
  last_sync_at: string | null;
  last_context_sync_at: string | null;
  created_at: string;
  updated_at: string;
  /** Ergebnis der letzten Prüfung (Checks + Git-Zustand); null = noch nie geprüft */
  readiness?: ReadinessReport | null;
  git_state?: GitState | null;
  checked_at?: string | null;
}

export type SessionStatus = 'open' | 'closed';
export interface CodingSessionDto {
  id: string;
  project_id: string;
  workspace_id: string | null;
  machine_id: string | null;
  user_id: string;
  agent_name: string | null;
  status: SessionStatus;
  goal: string | null;
  started_at: string;
  ended_at: string | null;
  handover_id: string | null;
  git_state: Record<string, unknown> | null;
  /** 'devdeck' = in DevDeck gestartet, 'claude-code' = vom Agent aus dem Claude-Transcript erfasst */
  source?: 'devdeck' | 'claude-code';
  git_branch?: string | null;
  pr_url?: string | null;
  message_count?: number | null;
  last_activity_at?: string | null;
  user_email?: string | null;
  /** Aktueller Zustand laut Claude-Hooks; null = beendet oder unbekannt */
  live?: LiveSessionState | null;
  live_at?: string | null;
}

/** Strukturierter Handover gemäß Spezifikation §20 (Codex/Claude → DevDeck). */
export interface HandoverPayload {
  goal?: string;
  completed?: string[];
  open_items?: string[];
  decisions?: Array<{ title: string; rationale?: string }>;
  changed_files?: string[];
  commit?: string;
  changelog_summary?: string;
  notes?: string;
}

export type SecretKind = 'env' | 'file';
export interface SecretMetadataDto {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  kind: SecretKind;
  environment: Environment;
  version: number;
  vault_reference: string;
  created_at: string;
  updated_at: string;
  /** Enthält NIE den Secret Value. */
  target_path?: string | null;
  capabilities?: SecretCapability[];
}

export interface Envelope<T> {
  data: T;
}

export interface HistoryItemDto {
  kind: 'changelog' | 'decision' | 'session' | 'issue';
  id: string;
  created_at: string;
  title: string;
  summary?: string | null;
  status?: string;
}

export interface BackupDto {
  id: string;
  kind: 'system' | 'project';
  target_path: string;
  manifest_path: string | null;
  status: 'running' | 'completed' | 'failed' | 'restored';
  created_at: string;
  finished_at: string | null;
  verified_at: string | null;
  size_bytes: number | null;
  checksum: string | null;
  error: string | null;
}

export interface AuditEntryDto {
  id: string;
  actor_type: string;
  actor_label: string | null;
  action: string;
  project_id: string | null;
  machine_id: string | null;
  target_type: string | null;
  target_id: string | null;
  result: 'success' | 'failure' | 'denied';
  detail_json: string | null;
  ip: string | null;
  created_at: string;
}

export type { GitState, ReadinessReport };
export type { Environment, ProjectRole, SecretCapability, SystemRole } from './roles.js';

export interface HandoverDto {
  id: string;
  session_id: string | null;
  project_id: string;
  payload: HandoverPayload;
  validated_at: string;
  created_at: string;
}

export interface SecretDto {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  kind: SecretKind;
  environment: Environment;
  vault_reference: string;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  created_by_email: string | null;
  has_value: boolean;
}

export interface SecretGrantDto {
  id: string;
  secret_id: string;
  subject_type: 'member' | 'user' | 'machine' | 'role';
  subject_id: string;
  capability: SecretCapability;
  created_at: string;
  created_by: string | null;
  created_by_email: string | null;
}

export interface SecretTargetDto {
  id: string;
  secret_id: string;
  target_path: string;
  file_mode: string;
}
