import { liveSessions, type LiveSession } from './liveSessions.js';
import { isAgentOutdated, nextScheduledRun, normalizeBackupSchedule, type BackupSchedule, type ProjectKind } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { waitingTooLong } from './projectBackups.js';
import { appSummaries, type AppSummary } from './projectApps.js';
import { monitorDtos, projectMonitoring, visibleMonitors, type ProjectMonitoring } from './monitoring.js';

/**
 * Dashboard (Startseite): eine rechtegerechte Übersicht über Projekte, Maschinen, Backups und Monitoring.
 * Jeder Eintrag trägt einen `href` in die jeweilige Ansicht. Admins sehen alles, alle anderen nur ihre Projekte
 * und die Maschinen, die ihnen oder Mitgliedern ihrer Projekte gehören.
 */

type Severity = 'bad' | 'warn' | 'info';

export interface DashboardAttention {
  severity: Severity;
  kind: 'monitoring' | 'app' | 'backup' | 'machine' | 'patches' | 'workspace' | 'agent';
  title: string;
  detail: string;
  href: string;
  /** Stabile Kennung des Problems (für Alarme) */
  key: string;
}

export type JobState = 'ok' | 'failed' | 'running' | 'never' | 'waiting' | 'overdue';

export interface DashboardProject {
  id: string;
  name: string;
  kind: ProjectKind;
  role: string | null;
  description: string | null;
  repo_remote: string | null;
  default_branch: string;
  archived: boolean;
  /** Letzte Version aus dem Changelog (Einträge mit Versionsangabe) und deren Datum */
  version: string | null;
  version_at: string | null;
  /** Letzter Changelog-Eintrag überhaupt (Text und Datum) */
  last_change: { summary: string; at: string } | null;
  open_tasks: number;
  open_issues: number;
  workspaces: {
    total: number;
    ready: number;
    warning: number;
    blocked: number;
    unknown: number;
    ahead: number;
    behind: number;
    dirty: number;
    /** Wichtigster Workspace für die Anzeige: Branch, Commit, Maschine */
    primary: { branch: string | null; commit: string | null; machine: string | null; status: string } | null;
  };
  monitoring: ProjectMonitoring;
  apps: AppSummary[];
  backups: {
    jobs: number;
    enabled: number;
    state: JobState | 'none';
    last_run_at: string | null;
    last_success_at: string | null;
    problems: number;
  };
  href: string;
}

export interface DashboardMachine {
  id: string;
  name: string;
  platform: string;
  agent_status: string;
  last_seen_at: string | null;
  agent_version: string | null;
  agent_outdated: boolean;
  workspaces: number;
  patches: { total: number; security: number; critical: number; reboot_required: boolean | null } | null;
  href: string;
}

export interface DashboardBackupJob {
  id: string;
  name: string;
  project: { id: string; name: string };
  machine: string | null;
  /** gesetzt, wenn das Ziel auf einer anderen Maschine liegt */
  target_machine: string | null;
  mode: string;
  state: JobState;
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  last_success_at: string | null;
  last_size_bytes: number | null;
  last_error: string | null;
  /** fälliger Lauf wartet seit … (z. B. Maschine aus) */
  waiting_since: string | null;
  waiting_reason: string | null;
  next_run_at: string | null;
  href: string;
}

export interface DashboardDto {
  generated_at: string;
  totals: {
    projects: number;
    machines: number;
    machines_online: number;
    monitors: number;
    monitors_ok: number;
    monitors_warn: number;
    monitors_error: number;
    backup_jobs: number;
    backup_problems: number;
  };
  attention: DashboardAttention[];
  /** Laufende Claude-Code-Sessions (Live-Status über Hooks) */
  claude_sessions: LiveSession[];
  projects: DashboardProject[];
  machines: DashboardMachine[];
  backups: {
    system: null | {
      last_at: string | null;
      last_status: string | null;
      last_success_at: string | null;
      last_size_bytes: number | null;
      last_error: string | null;
      verified_at: string | null;
      count: number;
      interval_hours: number;
      replica: { state: string; last_ok: boolean | null; last_sync_at: string | null; machine: string | null } | null;
      href: string;
    };
    jobs: DashboardBackupJob[];
  };
  monitoring: {
    problems: Array<{
      id: string;
      name: string;
      project: { id: string; name: string } | null;
      status: string;
      message: string | null;
      since: string | null;
      href: string;
    }>;
    href: string;
  };
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : 0;
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
};

const WS_RANK: Record<string, number> = { blocked: 0, warning: 1, unknown: 2, provisioning: 3, offline: 4, ready: 5 };

const SEVERITY_RANK: Record<Severity, number> = { bad: 0, warn: 1, info: 2 };

function parse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export function buildDashboard(ctx: AppContext, user: { id: string; system_role: string }, now = new Date(), options: { allProblems?: boolean } = {}): DashboardDto {
  const cap = options.allProblems ? Number.MAX_SAFE_INTEGER : 15;
  const { db } = ctx;
  const isAdmin = user.system_role === 'admin';
  const nowIso = now.toISOString();

  // ── Projekte (nur sichtbare) ──
  const projectRows = db.all<{
    id: string; name: string; kind: ProjectKind; description: string | null; repo_remote: string | null; default_branch: string; archived_at: string | null; role: string | null;
  }>(
    isAdmin
      ? `SELECT p.id, p.name, p.kind, p.description, p.repo_remote, p.default_branch, p.archived_at, m.role FROM projects p
         LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ? WHERE p.deleted_at IS NULL ORDER BY p.name`
      : `SELECT p.id, p.name, p.kind, p.description, p.repo_remote, p.default_branch, p.archived_at, m.role FROM projects p
         JOIN project_members m ON m.project_id = p.id AND m.user_id = ? WHERE p.deleted_at IS NULL ORDER BY p.name`,
    user.id,
  );
  const ids = projectRows.map((p) => p.id);
  const inIds = ids.length ? ids.map(() => '?').join(',') : "''";
  const names = new Map(projectRows.map((p) => [p.id, p.name]));

  const versions = new Map<string, { version: string; at: string }>();
  const lastChange = new Map<string, { summary: string; at: string }>();
  const openTasks = new Map<string, number>();
  const openIssues = new Map<string, number>();
  if (ids.length) {
    for (const r of db.all<{ project_id: string; version: string; created_at: string }>(
      `SELECT c.project_id, c.version, c.created_at FROM changelog_entries c
       WHERE c.project_id IN (${inIds}) AND c.version IS NOT NULL AND c.version != ''
         AND c.created_at = (SELECT MAX(x.created_at) FROM changelog_entries x WHERE x.project_id = c.project_id AND x.version IS NOT NULL AND x.version != '')`,
      ...ids,
    )) versions.set(r.project_id, { version: r.version, at: r.created_at });
    for (const r of db.all<{ project_id: string; summary: string; created_at: string }>(
      `SELECT c.project_id, c.summary, c.created_at FROM changelog_entries c
       WHERE c.project_id IN (${inIds}) AND c.created_at = (SELECT MAX(x.created_at) FROM changelog_entries x WHERE x.project_id = c.project_id)`,
      ...ids,
    )) lastChange.set(r.project_id, { summary: r.summary.slice(0, 200), at: r.created_at });
    for (const r of db.all<{ project_id: string; n: number }>(
      `SELECT project_id, COUNT(*) AS n FROM tasks WHERE project_id IN (${inIds}) AND status IN ('open','in_progress') GROUP BY project_id`,
      ...ids,
    )) openTasks.set(r.project_id, r.n);
    for (const r of db.all<{ project_id: string; n: number }>(
      `SELECT project_id, COUNT(*) AS n FROM known_issues WHERE project_id IN (${inIds}) AND status = 'open' GROUP BY project_id`,
      ...ids,
    )) openIssues.set(r.project_id, r.n);
  }

  // ── Workspaces je Projekt ──
  const wsByProject = new Map<string, Array<{ branch: string | null; commit: string | null; status: string; machine: string | null; ahead: number; behind: number; dirty: boolean }>>();
  if (ids.length) {
    for (const w of db.all<{
      project_id: string; branch: string | null; status: string; last_git_commit: string | null; machine_name: string | null;
      ahead: unknown; behind: unknown; dirty: unknown; git_branch: string | null; git_commit: string | null;
    }>(
      `SELECT w.project_id, w.branch, w.status, w.last_git_commit, m.name AS machine_name,
              json_extract(w.git_json, '$.ahead') AS ahead, json_extract(w.git_json, '$.behind') AS behind, json_extract(w.git_json, '$.dirty') AS dirty,
              json_extract(w.git_json, '$.branch') AS git_branch, json_extract(w.git_json, '$.commit') AS git_commit
       FROM workspaces w LEFT JOIN machines m ON m.id = w.machine_id WHERE w.project_id IN (${inIds}) ORDER BY w.created_at`,
      ...ids,
    )) {
      const list = wsByProject.get(w.project_id) ?? [];
      list.push({
        branch: typeof w.git_branch === 'string' ? w.git_branch : w.branch,
        commit: typeof w.git_commit === 'string' ? w.git_commit.slice(0, 7) : w.last_git_commit ? w.last_git_commit.slice(0, 7) : null,
        status: w.status,
        machine: w.machine_name,
        ahead: num(w.ahead),
        behind: num(w.behind),
        dirty: w.dirty === 1 || w.dirty === true,
      });
      wsByProject.set(w.project_id, list);
    }
  }

  // ── Backup-Jobs (nur der letzte Lauf je Job) ──
  const jobRows = ids.length
    ? db.all<{ id: string; project_id: string; name: string; machine_id: string; enabled: number; schedule_json: string; last_triggered_at: string | null; machine_name: string | null; target_name: string | null; mode: string; waiting_since: string | null; waiting_reason: string | null }>(
        `SELECT j.id, j.mode, j.waiting_since, j.waiting_reason, t.name AS target_name, j.project_id, j.name, j.machine_id, j.enabled, j.schedule_json, j.last_triggered_at, m.name AS machine_name
         FROM backup_jobs j LEFT JOIN machines m ON m.id = j.machine_id LEFT JOIN machines t ON t.id = j.target_machine_id WHERE j.project_id IN (${inIds}) ORDER BY j.name`,
        ...ids,
      )
    : [];
  const jobIds = jobRows.map((j) => j.id);
  const lastRun = new Map<string, { status: string; created_at: string; size_bytes: number | null; error: string | null }>();
  const lastSuccess = new Map<string, { created_at: string; size_bytes: number | null }>();
  if (jobIds.length) {
    const inJobs = jobIds.map(() => '?').join(',');
    for (const r of db.all<{ job_id: string; status: string; created_at: string; size_bytes: number | null; error: string | null }>(
      `SELECT b.job_id, b.status, b.created_at, b.size_bytes, b.error FROM project_backups b
       WHERE b.job_id IN (${inJobs}) AND b.rowid = (SELECT x.rowid FROM project_backups x WHERE x.job_id = b.job_id ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)`,
      ...jobIds,
    )) lastRun.set(r.job_id, r);
    for (const r of db.all<{ job_id: string; created_at: string; size_bytes: number | null }>(
      `SELECT b.job_id, b.created_at, b.size_bytes FROM project_backups b
       WHERE b.job_id IN (${inJobs}) AND b.status = 'success'
         AND b.rowid = (SELECT x.rowid FROM project_backups x WHERE x.job_id = b.job_id AND x.status = 'success' ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)`,
      ...jobIds,
    )) lastSuccess.set(r.job_id, r);
  }

  const jobs: DashboardBackupJob[] = jobRows.map((j) => {
    const schedule = parse<BackupSchedule>(j.schedule_json, normalizeBackupSchedule({ mode: 'off' }));
    const run = lastRun.get(j.id) ?? null;
    const ok = lastSuccess.get(j.id) ?? null;
    const next = j.enabled === 1 ? nextScheduledRun(schedule, j.last_triggered_at, now) : null;
    let state: JobState;
    if (run && (run.status === 'queued' || run.status === 'running')) state = 'running';
    else if (run?.status === 'failed') state = 'failed';
    // fällig, aber noch nicht gestartet (z. B. Maschine aus); nach einem Tag gilt das Backup als überfällig
    else if (j.enabled === 1 && j.waiting_since) state = waitingTooLong(j.waiting_since, now) ? 'overdue' : 'waiting';
    else if (!run) state = 'never';
    else state = 'ok';
    return {
      id: j.id,
      name: j.name,
      project: { id: j.project_id, name: names.get(j.project_id) ?? '' },
      machine: j.machine_name,
      target_machine: j.target_name,
      mode: j.mode,
      state,
      enabled: j.enabled === 1,
      last_run_at: run?.created_at ?? null,
      last_status: run?.status ?? null,
      last_success_at: ok?.created_at ?? null,
      last_size_bytes: ok?.size_bytes ?? null,
      last_error: run?.status === 'failed' ? (run.error ?? '').slice(0, 300) || null : null,
      waiting_since: j.waiting_since,
      waiting_reason: j.waiting_reason,
      next_run_at: next ? next.toISOString() : null,
      href: `#/projects/${j.project_id}?tab=backups`,
    };
  });
  const isProblem = (j: DashboardBackupJob): boolean => j.enabled && (j.state === 'failed' || j.state === 'overdue');

  // ── Monitoring ──
  const mon = projectMonitoring(ctx, ids);
  const appsByProject = appSummaries(ctx, ids);
  const monitorRows = visibleMonitors(ctx, user).filter((m) => m.enabled === 1);
  const effective = (m: { status: string; severity_cap: string; environment: string }): string => (m.status === 'error' && (m.severity_cap === 'warn' || m.environment !== 'prod') ? 'warn' : m.status);
  const monCounts = { ok: 0, warn: 0, error: 0 };
  for (const m of monitorRows) {
    const e = effective(m);
    if (e === 'ok' || e === 'warn' || e === 'error') monCounts[e] += 1;
  }
  const problemRows = monitorRows
    .filter((m) => effective(m) === 'error' || effective(m) === 'warn')
    .sort((a, b) => (effective(a) === effective(b) ? 0 : effective(a) === 'error' ? -1 : 1))
    .slice(0, cap);
  const problemDtos = monitorDtos(ctx, problemRows);
  const monitoringProblems = problemDtos.map((m) => ({
    id: m.id,
    name: m.name,
    project: m.project ? { id: m.project.id, name: m.project.name } : null,
    status: m.effective_status,
    message: m.message,
    since: m.status_since,
    href: m.project ? `#/monitoring?project=${m.project.id}` : '#/monitoring',
  }));

  // ── Projekte zusammensetzen ──
  const jobsByProject = new Map<string, DashboardBackupJob[]>();
  for (const j of jobs) jobsByProject.set(j.project.id, [...(jobsByProject.get(j.project.id) ?? []), j]);

  const projects: DashboardProject[] = projectRows.map((p) => {
    const ws = wsByProject.get(p.id) ?? [];
    const primary = [...ws].sort((a, b) => (WS_RANK[a.status] ?? 9) - (WS_RANK[b.status] ?? 9))[0] ?? null;
    const myJobs = jobsByProject.get(p.id) ?? [];
    const active = myJobs.filter((j) => j.enabled);
    const problems = myJobs.filter(isProblem).length;
    const newestRun = myJobs.map((j) => j.last_run_at).filter((x): x is string => Boolean(x)).sort().pop() ?? null;
    const newestOk = myJobs.map((j) => j.last_success_at).filter((x): x is string => Boolean(x)).sort().pop() ?? null;
    let state: DashboardProject['backups']['state'] = 'none';
    if (active.length) {
      state = active.some((j) => j.state === 'failed') ? 'failed' : active.some((j) => j.state === 'overdue') ? 'overdue' : active.some((j) => j.state === 'running') ? 'running' : active.some((j) => j.state === 'waiting') ? 'waiting' : active.every((j) => j.state === 'never') ? 'never' : 'ok';
    }
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      role: p.role ?? (isAdmin ? 'owner' : null),
      description: p.description,
      repo_remote: p.repo_remote,
      default_branch: p.default_branch,
      archived: p.archived_at !== null,
      version: versions.get(p.id)?.version ?? null,
      version_at: versions.get(p.id)?.at ?? null,
      last_change: lastChange.get(p.id) ?? null,
      open_tasks: openTasks.get(p.id) ?? 0,
      open_issues: openIssues.get(p.id) ?? 0,
      workspaces: {
        total: ws.length,
        ready: ws.filter((w) => w.status === 'ready').length,
        warning: ws.filter((w) => w.status === 'warning').length,
        blocked: ws.filter((w) => w.status === 'blocked').length,
        unknown: ws.filter((w) => w.status === 'unknown').length,
        ahead: ws.reduce((n, w) => n + w.ahead, 0),
        behind: ws.reduce((n, w) => n + w.behind, 0),
        dirty: ws.filter((w) => w.dirty).length,
        primary: primary ? { branch: primary.branch, commit: primary.commit, machine: primary.machine, status: primary.status } : null,
      },
      monitoring: mon.get(p.id) ?? { status: 'none', total: 0, ok: 0, warn: 0, error: 0, unknown: 0 },
      apps: appsByProject.get(p.id) ?? [],
      backups: { jobs: myJobs.length, enabled: active.length, state, last_run_at: newestRun, last_success_at: newestOk, problems },
      href: `#/projects/${p.id}`,
    };
  });

  // ── Maschinen (Admin: alle; sonst eigene und die von Mitgliedern der eigenen Projekte) ──
  const machineRows = db.all<{
    id: string; name: string; platform: string; agent_status: string; last_seen_at: string | null; agent_version: string | null;
    ws_count: number; p_total: unknown; p_security: unknown; p_critical: unknown; p_reboot: unknown; has_patches: number;
  }>(
    `SELECT m.id, m.name, m.platform, m.agent_status, m.last_seen_at, m.agent_version,
            (SELECT COUNT(*) FROM workspaces w WHERE w.machine_id = m.id AND w.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)) AS ws_count,
            json_extract(m.patches_json, '$.total') AS p_total, json_extract(m.patches_json, '$.security') AS p_security,
            json_extract(m.patches_json, '$.critical') AS p_critical, json_extract(m.patches_json, '$.reboot_required') AS p_reboot,
            CASE WHEN m.patches_json IS NULL THEN 0 ELSE 1 END AS has_patches
     FROM machines m
     WHERE m.revoked_at IS NULL ${isAdmin ? '' : 'AND (m.owner_user_id = ? OR m.owner_user_id IN (SELECT user_id FROM project_members WHERE project_id IN (SELECT project_id FROM project_members WHERE user_id = ?)))'}
     ORDER BY m.name`,
    ...(isAdmin ? [] : [user.id, user.id]),
  );
  const machines: DashboardMachine[] = machineRows.map((m) => ({
    id: m.id,
    name: m.name,
    platform: m.platform,
    agent_status: m.agent_status,
    last_seen_at: m.last_seen_at,
    agent_version: m.agent_version,
    agent_outdated: isAgentOutdated(m.agent_version),
    workspaces: m.ws_count,
    patches: m.has_patches ? { total: num(m.p_total), security: num(m.p_security), critical: num(m.p_critical), reboot_required: m.p_reboot === null ? null : Boolean(m.p_reboot) } : null,
    href: `#/machines/${m.id}`,
  }));

  // ── System-Backups (nur Admin) ──
  let system: DashboardDto['backups']['system'] = null;
  if (isAdmin) {
    const last = db.get<{ status: string; created_at: string; finished_at: string | null; size_bytes: number | null; error: string | null; verified_at: string | null }>(
      'SELECT status, created_at, finished_at, size_bytes, error, verified_at FROM backups ORDER BY created_at DESC LIMIT 1',
    );
    const ok = db.get<{ created_at: string; size_bytes: number | null; verified_at: string | null }>(
      `SELECT created_at, size_bytes, verified_at FROM backups WHERE status = 'success' ORDER BY created_at DESC LIMIT 1`,
    );
    const count = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM backups WHERE status = 'success'`)?.n ?? 0;
    const rep = db.get<{ state: string; last_ok: number | null; last_sync_at: string | null; enabled: number; machine_name: string | null }>(
      `SELECT r.state, r.last_ok, r.last_sync_at, r.enabled, m.name AS machine_name FROM backup_replicas r LEFT JOIN machines m ON m.id = r.machine_id
       WHERE r.scope = 'system' LIMIT 1`,
    );
    system = {
      last_at: last?.created_at ?? null,
      last_status: last?.status ?? null,
      last_success_at: ok?.created_at ?? null,
      last_size_bytes: ok?.size_bytes ?? null,
      last_error: last?.status === 'failed' ? (last.error ?? '').slice(0, 300) || null : null,
      verified_at: ok?.verified_at ?? null,
      count,
      interval_hours: ctx.config.backupIntervalHours,
      replica: rep && rep.enabled === 1 ? { state: rep.state, last_ok: rep.last_ok === null ? null : rep.last_ok === 1, last_sync_at: rep.last_sync_at, machine: rep.machine_name } : null,
      href: '#/backups',
    };
  }

  // ── Aufmerksamkeit: das Wichtigste zuerst ──
  const attention: DashboardAttention[] = [];
  for (const m of monitoringProblems.slice(0, options.allProblems ? cap : 10)) {
    attention.push({
      severity: m.status === 'error' ? 'bad' : 'warn',
      kind: 'monitoring',
      title: `${m.status === 'error' ? 'Ausfall' : 'Warnung'}: ${m.name}`,
      detail: [m.project?.name, m.message].filter(Boolean).join(' · '),
      href: m.href,
      key: `monitor:${m.id}`,
    });
  }
  for (const p of projects) {
    for (const a of p.apps) {
      if (a.store_failed) {
        attention.push({ severity: 'warn', kind: 'app', title: `Store-Abgleich fehlgeschlagen: ${a.name}`, detail: [p.name, a.store_failed].join(' · '), href: `${p.href}?tab=apps`, key: `app-store:${a.id}` });
      }
      if (a.latest?.status === 'rejected') {
        attention.push({ severity: 'warn', kind: 'app', title: `App abgelehnt: ${a.name} ${a.latest.version}`, detail: p.name, href: `${p.href}?tab=apps`, key: `app-rejected:${a.id}` });
      }
    }
  }
  for (const j of jobs.filter(isProblem)) {
    attention.push({
      severity: j.state === 'failed' ? 'bad' : 'warn',
      kind: 'backup',
      title: j.state === 'failed' ? `Backup fehlgeschlagen: ${j.name}` : `Backup überfällig: ${j.name}`,
      detail: [j.project.name, j.state === 'failed' ? j.last_error : `wartet seit ${new Date(j.waiting_since!).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}: ${j.waiting_reason ?? ''}`].filter(Boolean).join(' · '),
      href: j.href,
      key: `backup:${j.id}`,
    });
  }
  if (system) {
    const ageMs = system.last_success_at ? now.getTime() - Date.parse(system.last_success_at) : Number.POSITIVE_INFINITY;
    if (system.last_status === 'failed') {
      attention.push({ severity: 'bad', kind: 'backup', title: 'System-Backup fehlgeschlagen', detail: system.last_error ?? '', href: system.href, key: 'backup:system' });
    } else if (ageMs > Math.max(system.interval_hours, 24) * 3_600_000 * 2) {
      attention.push({ severity: 'warn', kind: 'backup', title: 'Kein aktuelles System-Backup', detail: system.last_success_at ? `letztes erfolgreiches Backup: ${system.last_success_at.slice(0, 16).replace('T', ' ')}` : 'noch nie gesichert', href: system.href, key: 'backup:system' });
    }
  }
  for (const m of machines) {
    if (m.patches && m.patches.security > 0) {
      attention.push({
        severity: m.patches.critical > 0 ? 'bad' : 'warn',
        kind: 'patches',
        title: `Sicherheitsupdates: ${m.name}`,
        detail: `${m.patches.critical ? `${m.patches.critical} kritisch · ` : ''}${m.patches.security} sicherheitsrelevant${m.patches.reboot_required ? ' · Neustart nötig' : ''}`,
        href: `${m.href}?tab=patches`,
        key: `patches:${m.id}`,
      });
    }
    if (m.agent_status === 'offline' && m.workspaces > 0) {
      attention.push({ severity: 'warn', kind: 'machine', title: `Maschine offline: ${m.name}`, detail: m.last_seen_at ? `zuletzt gesehen ${m.last_seen_at.slice(0, 16).replace('T', ' ')}` : 'noch nie gesehen', href: m.href, key: `machine:${m.id}` });
    } else if (m.agent_outdated && m.agent_status === 'online') {
      attention.push({ severity: 'info', kind: 'agent', title: `Agent veraltet: ${m.name}`, detail: `Version ${m.agent_version ?? 'unbekannt'}`, href: m.href, key: `agent:${m.id}` });
    }
  }
  for (const p of projects) {
    if (p.workspaces.blocked > 0) {
      attention.push({ severity: 'warn', kind: 'workspace', title: `Workspace blockiert: ${p.name}`, detail: `${p.workspaces.blocked} von ${p.workspaces.total}`, href: `${p.href}?tab=workspaces`, key: `workspace:${p.id}` });
    }
    if (p.workspaces.ahead > 0) {
      attention.push({ severity: 'info', kind: 'workspace', title: `Nicht gepushte Commits: ${p.name}`, detail: `${p.workspaces.ahead} lokale Commit(s)`, href: `${p.href}?tab=workspaces`, key: `ahead:${p.id}` });
    }
  }
  attention.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  return {
    generated_at: nowIso,
    totals: {
      projects: projects.length,
      machines: machines.length,
      machines_online: machines.filter((m) => m.agent_status === 'online').length,
      monitors: monitorRows.length,
      monitors_ok: monCounts.ok,
      monitors_warn: monCounts.warn,
      monitors_error: monCounts.error,
      backup_jobs: jobs.length,
      backup_problems: jobs.filter(isProblem).length + (system && system.last_status === 'failed' ? 1 : 0),
    },
    attention: attention.slice(0, cap),
    claude_sessions: liveSessions(db, new Set(ids), now.getTime()),
    projects,
    machines,
    backups: { system, jobs: [...jobs].sort((a, b) => Number(isProblem(b)) - Number(isProblem(a))) },
    monitoring: { problems: monitoringProblems, href: '#/monitoring' },
  };
}
