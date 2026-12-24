import type { AppContext } from '../../context.js';
import { buildDashboard } from '../dashboard.js';
import { getSetting } from '../settings.js';
import type { AlertSeverity } from './channels.js';
import { watchdogSettings } from './watchdog.js';

export interface Problem {
  key: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  href: string;
}

export interface ProblemState {
  problems: Problem[];
  /** Zustand gerade unbekannt (Monitor ohne Rückmeldung, Backup läuft): ein laufender Alarm bleibt bestehen, keine Entwarnung. */
  undecided: Set<string>;
}

const OFFLINE_AFTER_MS = 5 * 60_000;

/** Alle Zustände, die einen Alarm wert sind. Quelle ist die Übersicht „Braucht Aufmerksamkeit“ des Dashboards, ergänzt um Betriebszustände. */
export function collectProblems(ctx: AppContext, now = new Date()): ProblemState {
  const { db } = ctx;
  const dash = buildDashboard(ctx, { id: '', system_role: 'admin' }, now, { allProblems: true });
  const found = new Map<string, Problem>();
  const add = (p: Problem): void => void found.set(p.key, p);

  // Hat ein Monitor dieselbe Aufgabe (Maschine online, Updates, Backup, Replik), meldet nur er
  const covered = new Set<string>();
  const undecided = new Set<string>();
  for (const m of db.all<{ id: string; kind: string; machine_id: string | null; status: string; target: string | null }>(
    `SELECT id, kind, machine_id, status, json_extract(config_json, '$.target') AS target FROM monitors WHERE enabled = 1`,
  )) {
    if (m.status === 'unknown') undecided.add(`monitor:${m.id}`);
    if (m.kind === 'machine' || m.kind === 'patches') covered.add(`${m.kind}:${m.machine_id}`);
    if (m.kind === 'backup' || m.kind === 'replica') covered.add(`${m.kind}:${m.target}`);
  }
  for (const j of dash.backups.jobs) if (j.state === 'running') undecided.add(`backup:${j.id}`);

  for (const a of dash.attention) {
    // Offline wird unten strenger geprüft; veraltete Agents, blockierte Workspaces und ungepushte Commits sind kein Alarm
    if (a.severity === 'info' || a.kind === 'machine' || a.kind === 'agent' || a.kind === 'workspace' || covered.has(a.key)) continue;
    add({ key: a.key, severity: a.severity === 'bad' ? 'error' : 'warn', title: a.title, detail: a.detail, href: a.href });
  }

  const watchdog = watchdogSettings(db);
  if (watchdog && !db.get('SELECT 1 FROM machines WHERE id = ? AND revoked_at IS NULL', watchdog.machine_id)) {
    add({ key: 'watchdog', severity: 'warn', title: 'Server-Wächter ist ausgefallen', detail: 'Die gewählte Maschine ist nicht mehr eingetragen – bitte eine andere wählen', href: '#/alerts' });
  }
  for (const m of db.all<{ id: string; name: string; platform: string; last_seen_at: string | null; alert_offline: number | null }>(
    `SELECT id, name, platform, last_seen_at, alert_offline FROM machines WHERE revoked_at IS NULL AND agent_status = 'offline' AND last_seen_at IS NOT NULL`,
  )) {
    if (now.getTime() - Date.parse(m.last_seen_at!) < OFFLINE_AFTER_MS) continue;
    const since = `zuletzt gesehen ${new Date(m.last_seen_at!).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`;
    if (offlineAlertEnabled(m) && !covered.has(`machine:${m.id}`)) {
      add({ key: `machine:${m.id}`, severity: 'error', title: `Maschine offline: ${m.name}`, detail: since, href: `#/machines/${m.id}` });
    }
    if (watchdog?.machine_id === m.id) {
      add({ key: 'watchdog', severity: 'warn', title: 'Server-Wächter ist ausgefallen', detail: `${m.name} ist offline – ein Ausfall des DevDeck-Servers würde gerade nicht gemeldet`, href: '#/alerts' });
    }
  }

  for (const r of db.all<{ scope: string; job_id: string | null; last_message: string | null; machine: string | null; project_id: string | null }>(
    `SELECT r.scope, r.job_id, r.last_message, m.name AS machine, j.project_id FROM backup_replicas r
     LEFT JOIN machines m ON m.id = r.machine_id LEFT JOIN backup_jobs j ON j.id = r.job_id
     WHERE r.enabled = 1 AND r.last_ok = 0 AND (j.project_id IS NULL OR j.project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL))`,
  )) {
    const target = r.scope === 'system' ? 'system' : r.job_id;
    if (covered.has(`replica:${target}`)) continue;
    add({
      key: `replica:${target}`, severity: 'error', title: `Backup-Kopie fehlgeschlagen${r.machine ? `: ${r.machine}` : ''}`,
      detail: r.last_message ?? '', href: r.project_id ? `#/projects/${r.project_id}?tab=backups` : '#/backups',
    });
  }

  const last = getSetting(db, 'last_update');
  if (last) {
    const u = JSON.parse(last) as { result?: string; detail?: string };
    if (u.result === 'failed') add({ key: 'update:server', severity: 'error', title: 'Server-Update fehlgeschlagen', detail: u.detail ?? '', href: '#/system' });
  }
  return { problems: [...found.values()], undecided };
}

/** Laptops und PCs sind abends regelmäßig aus: Ohne eigene Einstellung melden nur Linux-Maschinen „offline“. */
export const offlineAlertEnabled = (m: { alert_offline: number | null; platform: string }): boolean =>
  m.alert_offline === null ? m.platform === 'linux' : m.alert_offline === 1;
