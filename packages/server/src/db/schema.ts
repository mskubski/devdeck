import type { Database } from './database.js';

/**
 * Schema-Migrationen. Reihenfolge = Versionsreihenfolge via PRAGMA user_version.
 * Jeder Eintrag ist eine abgeschlossene Version (bestehende niemals ändern).
 */
const MIGRATIONS: string[] = [
  // v1 – Identität, Projekte, Maschinen, Workspaces, Agent-Kommandos
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    system_role TEXT NOT NULL DEFAULT 'developer',
    display_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    user_agent TEXT,
    ip TEXT
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL UNIQUE,
    description TEXT,
    repo_remote TEXT,
    default_branch TEXT NOT NULL DEFAULT 'main',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  );

  CREATE TABLE project_members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );

  CREATE TABLE machines (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    agent_version TEXT,
    agent_status TEXT NOT NULL DEFAULT 'offline',
    last_seen_at TEXT,
    token_hash TEXT UNIQUE,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_machines_owner ON machines(owner_user_id);

  CREATE TABLE enrollment_tokens (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id),
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    machine_id TEXT REFERENCES machines(id) ON DELETE SET NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id),
    local_path TEXT NOT NULL,
    repo_remote TEXT,
    branch TEXT,
    status TEXT NOT NULL DEFAULT 'unknown',
    last_git_commit TEXT,
    last_sync_at TEXT,
    last_context_sync_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, machine_id, local_path)
  );

  CREATE TABLE agent_commands (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL,
    expires_at TEXT,
    started_at TEXT,
    finished_at TEXT,
    result_json TEXT,
    error TEXT,
    requested_by TEXT
  );
  CREATE INDEX idx_commands_machine_status ON agent_commands(machine_id, status, created_at);
  `,

  // v2 – Projektwissen (langfristige Source of Truth)
  `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    priority INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE INDEX idx_tasks_project ON tasks(project_id, status);

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    rationale TEXT,
    context TEXT,
    alternative TEXT,
    status TEXT NOT NULL DEFAULT 'proposed',
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE INDEX idx_decisions_project ON decisions(project_id, status);

  CREATE TABLE changelog_entries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    version TEXT,
    summary TEXT NOT NULL,
    body TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    session_id TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_changelog_project ON changelog_entries(project_id, created_at);

  CREATE TABLE known_issues (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    severity TEXT NOT NULL DEFAULT 'medium',
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );

  CREATE TABLE git_metadata (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
    commit_sha TEXT NOT NULL,
    branch TEXT,
    author TEXT,
    committed_at TEXT,
    message TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE coding_sessions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
    machine_id TEXT REFERENCES machines(id) ON DELETE SET NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    agent_name TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    goal TEXT,
    handover_id TEXT,
    git_state_json TEXT
  );
  CREATE INDEX idx_codingsessions_project ON coding_sessions(project_id, status);

  CREATE TABLE handovers (
    id TEXT PRIMARY KEY,
    session_id TEXT REFERENCES coding_sessions(id) ON DELETE SET NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    payload_json TEXT NOT NULL,
    validated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE open_items (
    id TEXT PRIMARY KEY,
    session_id TEXT REFERENCES coding_sessions(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  `,

    // v3 – Secret-Metadaten (Werte ausschließlich in der separaten Vault-DB),
  //       Backups (Restore von Anfang an vorgesehen), Audit-Log
  `
  CREATE TABLE secrets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    kind TEXT NOT NULL DEFAULT 'env',
    environment TEXT NOT NULL DEFAULT 'development',
    vault_reference TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_by TEXT REFERENCES users(id),
    UNIQUE (project_id, name, environment)
  );

  CREATE TABLE secret_grants (
    id TEXT PRIMARY KEY,
    secret_id TEXT NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    capability TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT REFERENCES users(id)
  );
  CREATE INDEX idx_grants_secret ON secret_grants(secret_id, subject_type, subject_id);

  CREATE TABLE secret_targets (
    id TEXT PRIMARY KEY,
    secret_id TEXT NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
    target_path TEXT NOT NULL,
    file_mode TEXT NOT NULL DEFAULT '0600'
  );

  CREATE TABLE backups (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'system',
    target_path TEXT NOT NULL,
    manifest_path TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    created_at TEXT NOT NULL,
    finished_at TEXT,
    verified_at TEXT,
    size_bytes INTEGER,
    checksum TEXT,
    created_by TEXT REFERENCES users(id),
    error TEXT
  );

  CREATE TABLE backup_items (
    backup_id TEXT NOT NULL REFERENCES backups(id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (backup_id, relative_path)
  );

  CREATE TABLE audit_log (
    id TEXT PRIMARY KEY,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    actor_label TEXT,
    action TEXT NOT NULL,
    project_id TEXT,
    machine_id TEXT,
    target_type TEXT,
    target_id TEXT,
    result TEXT NOT NULL,
    detail_json TEXT,
    ip TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_audit_created ON audit_log(created_at);
  CREATE INDEX idx_audit_project ON audit_log(project_id, created_at);
  `
,

  // v4 – Vault-Encrypted-Entry-Metadaten
  // (Die eigentlichen Encrypted Blobs leben in der separaten vault.db SQLite-Datei;
  // hier wird nur der Referenzzeiger gespeichert, der in vault.db als Schlüssel dient.)
  `
  CREATE TABLE vault_entries (
    id TEXT PRIMARY KEY,
    vault_reference TEXT NOT NULL UNIQUE,
    encrypted_blob BLOB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_by TEXT REFERENCES users(id)
  );
  CREATE INDEX idx_vault_entries_ref ON vault_entries(vault_reference);
  `,

  // v5 – Fix: `handovers` fehlte `created_by`, obwohl routes/sessions.ts es seit
  // Einführung des Handover-Endpunkts voraussetzt (INSERT/JOIN schlugen zuvor fehl).
  `
  ALTER TABLE handovers ADD COLUMN created_by TEXT REFERENCES users(id);
  `,

  // v6 – Workspace-Root des Agenten (per Heartbeat gemeldet, remote änderbar)
  `
  ALTER TABLE machines ADD COLUMN workspace_root TEXT;
  `,
  // v7: Service-Integrationen (Phase J) – Zugangsdaten bleiben im Vault, hier nur die Referenz
  `
  CREATE TABLE project_connectors (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}',
    secret_id TEXT REFERENCES secrets(id) ON DELETE SET NULL,
    last_check_at TEXT,
    last_check_ok INTEGER,
    last_check_message TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    UNIQUE (project_id, name)
  );
  `,
  // v8: automatisch erfasste Claude-Code-Sessions (Agent-Scanner, nur Metadaten)
  `
  ALTER TABLE coding_sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'devdeck';
  ALTER TABLE coding_sessions ADD COLUMN external_id TEXT;
  ALTER TABLE coding_sessions ADD COLUMN git_branch TEXT;
  ALTER TABLE coding_sessions ADD COLUMN pr_url TEXT;
  ALTER TABLE coding_sessions ADD COLUMN message_count INTEGER;
  ALTER TABLE coding_sessions ADD COLUMN last_activity_at TEXT;
  CREATE UNIQUE INDEX idx_codingsessions_external
    ON coding_sessions(machine_id, external_id) WHERE external_id IS NOT NULL;
  `,
  // v9: einfache Schlüssel/Wert-Einstellungen (z. B. automatisches Server-Update)
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // v10: Details der letzten Workspace-Prüfung (Readiness-Checks + Git-Zustand), damit die UI den Status erklären kann
  `
  ALTER TABLE workspaces ADD COLUMN readiness_json TEXT;
  ALTER TABLE workspaces ADD COLUMN git_json TEXT;
  ALTER TABLE workspaces ADD COLUMN checked_at TEXT;
  `,
  // v11: Architektur-Karte – vom Agenten gesammelte Fakten + manuelle Anpassungen
  `
  ALTER TABLE workspaces ADD COLUMN facts_json TEXT;
  ALTER TABLE workspaces ADD COLUMN facts_at TEXT;

  CREATE TABLE arch_components (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    provider TEXT,
    description TEXT,
    details_json TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT REFERENCES users(id),
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, key)
  );

  CREATE TABLE arch_links (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    from_key TEXT NOT NULL,
    to_key TEXT NOT NULL,
    label TEXT NOT NULL,
    description TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT REFERENCES users(id),
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, from_key, to_key, label)
  );
  `,
  // v12: Diagnose des laufenden Agent-Prozesses
  `
  ALTER TABLE machines ADD COLUMN agent_commit TEXT;
  ALTER TABLE machines ADD COLUMN agent_node TEXT;
  ALTER TABLE machines ADD COLUMN agent_entry TEXT;
  `,
  // v13: Geräte-Inventar (vom Agenten gesammelt) und freie Felder je Maschine
  `
  ALTER TABLE machines ADD COLUMN inventory_json TEXT;
  ALTER TABLE machines ADD COLUMN inventory_at TEXT;
  ALTER TABLE machines ADD COLUMN custom_fields_json TEXT;
  `,
  // v14: installierte Software je Maschine
  `
  ALTER TABLE machines ADD COLUMN applications_json TEXT;
  ALTER TABLE machines ADD COLUMN applications_at TEXT;
  `,
  // v15: Patch-Stand je Maschine
  `
  ALTER TABLE machines ADD COLUMN patches_json TEXT;
  ALTER TABLE machines ADD COLUMN patches_at TEXT;
  `,
  // v16: Fehlerprotokolle der Maschinen (30 Tage Aufbewahrung, Obergrenze je Maschine)
  `
  CREATE TABLE machine_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
    occurred_at TEXT NOT NULL,
    source TEXT NOT NULL,
    provider TEXT,
    event_id TEXT,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (machine_id, hash)
  );
  CREATE INDEX idx_machine_logs_machine_time ON machine_logs (machine_id, occurred_at);
  ALTER TABLE machines ADD COLUMN logs_at TEXT;
  ALTER TABLE machines ADD COLUMN logs_notes_json TEXT;
  `,
  // v17: Autostart-Zustand des Agents je Maschine
  `
  ALTER TABLE machines ADD COLUMN autostart_json TEXT;
  `,
  // v18: Abgleich Tasks/Known Issues <-> GitHub Issues
  `
  ALTER TABLE project_connectors ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE project_connectors ADD COLUMN sync_last_at TEXT;
  ALTER TABLE project_connectors ADD COLUMN sync_last_ok INTEGER;
  ALTER TABLE project_connectors ADD COLUMN sync_last_message TEXT;
  ALTER TABLE project_connectors ADD COLUMN sync_since TEXT;
  CREATE TABLE issue_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    connector_id TEXT NOT NULL REFERENCES project_connectors(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    local_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    synced_hash TEXT NOT NULL,
    remote_updated_at TEXT,
    last_synced_at TEXT NOT NULL,
    -- 1 = Issue auf GitHub nicht mehr vorhanden: nicht erneut anlegen, nicht mehr abgleichen
    gone INTEGER NOT NULL DEFAULT 0,
    UNIQUE (connector_id, issue_number),
    UNIQUE (connector_id, kind, local_id)
  );
  `,
  // v19: Projekt-Backups – Jobs (Quellen, Maschine, Zeitplan, Aufbewahrung), erkannte/erstellte Backups, Restores
  `
  CREATE TABLE backup_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
    target_dir TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    schedule_json TEXT NOT NULL,
    retention_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_triggered_at TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, name)
  );
  CREATE TABLE project_backups (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES backup_jobs(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    bundle_name TEXT,
    status TEXT NOT NULL,
    trigger_kind TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'devdeck',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT,
    size_bytes INTEGER,
    summary_json TEXT,
    progress TEXT,
    error TEXT,
    verified_at TEXT,
    verify_json TEXT,
    UNIQUE (job_id, bundle_name)
  );
  CREATE INDEX idx_project_backups_job ON project_backups(job_id, created_at);
  CREATE TABLE backup_restores (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES backup_jobs(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    bundle_name TEXT NOT NULL,
    status TEXT NOT NULL,
    requested_by TEXT REFERENCES users(id),
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT,
    progress TEXT,
    summary_json TEXT,
    error TEXT
  );
  `,
  // v20: Replikation – Backups (Projekt-Jobs und System-Backups) auf eine zweite Maschine kopieren, Aufbewahrung wird gespiegelt
  `
  CREATE TABLE backup_replicas (
    id TEXT PRIMARY KEY,
    -- 'system' (Backups des DevDeck-Servers) oder 'job' (Backup-Job eines Projekts)
    scope TEXT NOT NULL,
    job_id TEXT REFERENCES backup_jobs(id) ON DELETE CASCADE,
    -- 'system' bzw. die Job-ID: genau eine Replik je Quelle
    job_key TEXT NOT NULL UNIQUE,
    machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
    target_dir TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'idle',
    cur_command_id TEXT,
    cur_bundle TEXT,
    state_since TEXT,
    sync_requested INTEGER NOT NULL DEFAULT 1,
    last_check_at TEXT,
    last_sync_at TEXT,
    last_ok INTEGER,
    last_message TEXT,
    present_json TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // v21: Projekt löschen – „nur Projekt“ blendet es aus (Daten bleiben, wiederherstellbar); Name/Slug werden dabei freigegeben
  `
  ALTER TABLE projects ADD COLUMN deleted_at TEXT;
  ALTER TABLE projects ADD COLUMN deleted_by TEXT;
  ALTER TABLE projects ADD COLUMN deleted_name TEXT;
  ALTER TABLE projects ADD COLUMN deleted_slug TEXT;
  `,
  // v22: Monitoring – Monitore (je Projekt oder systemweit) und Prüfverlauf
  `
  CREATE TABLE monitors (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'prod',
    group_label TEXT,
    config_json TEXT NOT NULL,
    machine_id TEXT REFERENCES machines(id) ON DELETE CASCADE,
    interval_seconds INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    severity_cap TEXT NOT NULL DEFAULT 'error',
    allow_private INTEGER NOT NULL DEFAULT 0,
    auto_key TEXT,
    force_token TEXT,
    status TEXT NOT NULL DEFAULT 'unknown',
    status_since TEXT,
    last_checked_at TEXT,
    last_latency_ms INTEGER,
    last_message TEXT,
    details_json TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_monitors_project ON monitors(project_id);
  CREATE UNIQUE INDEX idx_monitors_auto ON monitors(COALESCE(project_id, ''), auto_key) WHERE auto_key IS NOT NULL;
  CREATE TABLE monitor_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    checked_at TEXT NOT NULL,
    status TEXT NOT NULL,
    latency_ms INTEGER,
    message TEXT
  );
  CREATE INDEX idx_monitor_checks ON monitor_checks(monitor_id, checked_at);
  `,
  // v23: Fernzugriff (VNC) je Maschine: gemeldeter Zustand und Verweis auf das verschlüsselte Passwort im Vault
  `
  ALTER TABLE machines ADD COLUMN remote_json TEXT;
  ALTER TABLE machines ADD COLUMN remote_secret_ref TEXT;
  `,
  // v24: Apps (Google Play / App Store) je Projekt mit Versionen/Builds; optional Store-Abruf über Zugangsdaten im Vault
  `
  CREATE TABLE project_apps (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    name TEXT NOT NULL,
    bundle_id TEXT NOT NULL,
    store_url TEXT,
    store_config_json TEXT NOT NULL DEFAULT '{}',
    store_secret_id TEXT REFERENCES secrets(id) ON DELETE SET NULL,
    store_last_sync_at TEXT,
    store_last_ok INTEGER,
    store_last_message TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_project_apps_project ON project_apps(project_id);
  CREATE TABLE app_releases (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES project_apps(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    build_number TEXT,
    channel TEXT NOT NULL DEFAULT 'production',
    status TEXT NOT NULL DEFAULT 'development',
    rollout_percent REAL,
    build_location TEXT,
    store_url TEXT,
    notes TEXT,
    changelog_entry_id TEXT REFERENCES changelog_entries(id) ON DELETE SET NULL,
    released_at TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    external_id TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_app_releases_app ON app_releases(app_id, created_at);
  CREATE UNIQUE INDEX idx_app_releases_external ON app_releases(app_id, source, external_id) WHERE external_id IS NOT NULL;
  `,
  // v25: automatischer Store-Abgleich je App (Standard: an, sobald ein Store-Zugang hinterlegt ist)
  `
  ALTER TABLE project_apps ADD COLUMN store_auto_sync INTEGER NOT NULL DEFAULT 1;
  `,
  // v26: Performance/Retention (Audit P2): workspace_id als indizierte Spalte statt json_extract-Scans, fehlende Indizes
  `
  ALTER TABLE agent_commands ADD COLUMN workspace_id TEXT;
  UPDATE agent_commands SET workspace_id = json_extract(payload_json, '$.workspace_id')
    WHERE json_valid(payload_json) AND json_type(payload_json, '$.workspace_id') = 'text';
  CREATE INDEX idx_commands_workspace ON agent_commands(workspace_id, action, created_at);
  CREATE INDEX idx_commands_machine_action ON agent_commands(machine_id, action, status, finished_at);
  CREATE INDEX idx_commands_status_finished ON agent_commands(status, finished_at);
  CREATE INDEX idx_workspaces_machine ON workspaces(machine_id);
  CREATE INDEX idx_handovers_project ON handovers(project_id, created_at);
  CREATE INDEX idx_known_issues_project ON known_issues(project_id, status);
  CREATE INDEX idx_git_metadata_commit ON git_metadata(workspace_id, commit_sha);
  `,
  // v27: Deploy-Branch je Workspace – Deploy holt diesen Branch (und wechselt dorthin), statt nur den gerade ausgecheckten zu aktualisieren
  `
  ALTER TABLE workspaces ADD COLUMN deploy_branch TEXT;
  `,
  // v28: „Ausrollen“ – ein Knopf: PC pushen → Pull Request → mergen → Server holt Stand und deployt (Verlauf je Lauf)
  `
  CREATE TABLE rollouts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_workspace_id TEXT,
    target_workspace_id TEXT,
    branch TEXT,
    base_branch TEXT,
    pr_number INTEGER,
    pr_url TEXT,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
    steps_json TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    options_json TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX idx_rollouts_project ON rollouts(project_id, created_at);
  `,
  // v29: Maschine lokal für freie Befehle freigeschaltet (nur gemeldeter Zustand; entscheidend ist der Agent)
  `
  ALTER TABLE machines ADD COLUMN commands_enabled INTEGER NOT NULL DEFAULT 0;
  `,
  // v30: Alarme (Kanäle, Ereignisse, Zustellung) und Server-Wächter
  `
  CREATE TABLE alert_channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    min_severity TEXT NOT NULL DEFAULT 'warn',
    config_json TEXT NOT NULL,
    secret_ref TEXT,
    last_sent_at TEXT,
    last_error TEXT,
    last_error_at TEXT,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE alert_events (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    href TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE UNIQUE INDEX idx_alert_events_active ON alert_events(key) WHERE resolved_at IS NULL;
  CREATE INDEX idx_alert_events_resolved ON alert_events(resolved_at);
  CREATE TABLE alert_deliveries (
    channel_id TEXT NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES alert_events(id) ON DELETE CASCADE,
    severity TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    resolved_sent_at TEXT,
    PRIMARY KEY (channel_id, event_id)
  );
  -- NULL = automatisch (nur Linux-Maschinen melden „offline“), sonst 0/1
  ALTER TABLE machines ADD COLUMN alert_offline INTEGER;
  ALTER TABLE machines ADD COLUMN watchdog_revision TEXT;
  `,
  // v31 – Live-Status von Claude-Code-Sessions (gemeldet über Hooks im Workspace), je Projekt abschaltbar
  `
  ALTER TABLE coding_sessions ADD COLUMN live_state TEXT;
  ALTER TABLE coding_sessions ADD COLUMN live_at TEXT;
  ALTER TABLE projects ADD COLUMN claude_hooks INTEGER NOT NULL DEFAULT 1;
  `,
  // v32 – Live-Daten der Konnektoren (Vercel, Supabase): Ergebnis der letzten Prüfung, ohne Zugangsdaten
  `
  ALTER TABLE project_connectors ADD COLUMN live_json TEXT;
  `,
  // v33 – Projekte je Maschine: wie Secrets auf die Maschine kommen und ob Git dort das Token aus DevDeck nutzen darf.
  // secret_mode NULL = nie eingerichtet (bisheriges Verhalten: nur beim Provisionieren, nur development)
  `
  ALTER TABLE workspaces ADD COLUMN secret_mode TEXT;
  ALTER TABLE workspaces ADD COLUMN secret_environment TEXT NOT NULL DEFAULT 'development';
  ALTER TABLE workspaces ADD COLUMN git_access INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE workspaces ADD COLUMN secrets_revision TEXT;
  ALTER TABLE workspaces ADD COLUMN secrets_attempt_at TEXT;
  ALTER TABLE workspaces ADD COLUMN secrets_state_json TEXT;
  `,
  // v34 – „Nur Backup“-Projekte: Projektart; Backup-Jobs als Versionen oder Sync, auf Wunsch mit Ziel auf einer anderen Maschine.
  // target_machine_id NULL = Ziel liegt auf der Maschine, die sichert
  `
  ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'coding';
  ALTER TABLE backup_jobs ADD COLUMN mode TEXT NOT NULL DEFAULT 'versions';
  ALTER TABLE backup_jobs ADD COLUMN target_machine_id TEXT REFERENCES machines(id) ON DELETE CASCADE;
  -- laufende Übertragungen Quelle → Server → Ziel, je Lauf eine Zeile
  CREATE TABLE backup_transfers (
    run_id TEXT PRIMARY KEY REFERENCES project_backups(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES backup_jobs(id) ON DELETE CASCADE,
    phase TEXT NOT NULL,
    bundle TEXT,
    cursor TEXT,
    stats_json TEXT,
    created_at TEXT NOT NULL
  );
  `,
  // v35 – verlässliche Backups: benutztes Ziel merken (nicht eingebundenes Laufwerk erkennen), Warten auf die Maschine, Wiederholungen
  `
  ALTER TABLE backup_jobs ADD COLUMN target_used INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE backup_jobs ADD COLUMN waiting_since TEXT;
  ALTER TABLE backup_jobs ADD COLUMN waiting_reason TEXT;
  ALTER TABLE backup_jobs ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
  -- nur wenn seit der letzten Änderung des Jobs gesichert wurde: davor kann es ein anderer Ordner gewesen sein
  UPDATE backup_jobs SET target_used = 1 WHERE EXISTS (
    SELECT 1 FROM project_backups b WHERE b.job_id = backup_jobs.id AND b.status = 'success' AND b.created_at >= backup_jobs.updated_at);
  -- „Maschine war aus“ stand bisher alle 6 Stunden als fehlgeschlagener Lauf in der Liste
  DELETE FROM project_backups WHERE status = 'failed' AND trigger_kind = 'schedule' AND error LIKE 'Geplantes Backup nicht gestartet: %';
  `,
  // v36 – je Maschine freigegebene Systemordner, die als Backup-Quelle erlaubt sind
  `
  ALTER TABLE machines ADD COLUMN backup_released_json TEXT;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db: Database): void {
  const row = db.get<{ user_version: number }>('PRAGMA user_version;');
  let current = row?.user_version ?? 0;
  if (current > MIGRATIONS.length) {
    throw new Error(
      `Die Datenbank gehört zu einer neueren DevDeck-Version (Schema v${current}, dieser Stand kennt nur v${MIGRATIONS.length}). ` +
        'Start abgebrochen, damit nichts beschädigt wird – bitte DevDeck aktualisieren.',
    );
  }
  while (current < MIGRATIONS.length) {
    const next = current + 1;
    const sql = MIGRATIONS[current];
    if (!sql) break;
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${next};`);
      db.exec('COMMIT;');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        /* ignore */
      }
      throw err;
    }
    current = next;
  }
}
