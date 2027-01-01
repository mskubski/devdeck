import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyHttpTimeouts } from '../src/httpTimeouts.js';
import { runningWork } from '../src/services/busy.js';
import { buildDashboard } from '../src/services/dashboard.js';
import { collectProblems } from '../src/services/alerts/problems.js';
import { runRetention } from '../src/services/retention.js';
import { runBackupScheduleTick, sweepStuckBackups } from '../src/services/projectBackups.js';
import { migrate } from '../src/db/schema.js';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('Zeitgrenzen für Anfragen', () => {
  it('lässt langsame Uploads der Agents durch, beendet Stillstand und zu lange andere Anfragen', async () => {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => res.end('ok'));
      req.on('error', () => undefined);
    });
    applyHttpTimeouts(server, { totalMs: 400, idleMs: 300 });
    expect(server.requestTimeout).toBe(0);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const send = (method: string, url: string, chunks: number, everyMs: number, finish = true): Promise<string> =>
      new Promise((resolve) => {
        const req = http.request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', method, path: url }, (res) => {
          res.resume();
          res.on('end', () => resolve(String(res.statusCode)));
        });
        req.on('error', () => resolve('abgebrochen'));
        let n = 0;
        const timer = setInterval(() => {
          if (n++ < chunks) return void req.write('x');
          clearInterval(timer);
          if (finish) req.end();
        }, everyMs);
      });
    const upload = '/api/agent/backup-transfers/r/file';
    expect(await Promise.all([send('PUT', upload, 8, 100), send('PUT', upload, 1, 50, false), send('POST', '/api/projects', 8, 100), send('POST', '/api/projects', 1, 50)]))
      .toEqual(['200', 'abgebrochen', 'abgebrochen', '200']);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
});

describe('Verlässliche Projekt-Backups', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let machineId: string;
  let token: string;
  let jobId: string;
  const start = Date.now();
  const at = (ms: number): Date => new Date(start + ms);

  const report = (body: Record<string, unknown>) => srv.request('POST', '/api/agent/backups/report', { token, body: { job_id: jobId, ...body } });
  const dto = async () => (await srv.request('GET', `/api/projects/${projectId}/backup-jobs`, { cookie })).body.data[0];
  const online = (yes: boolean) => srv.ctx.db.run('UPDATE machines SET agent_status = ? WHERE id = ?', yes ? 'online' : 'offline', machineId);
  const commands = (action: string) =>
    srv.ctx.db.all<{ payload_json: string }>('SELECT payload_json FROM agent_commands WHERE action = ? ORDER BY rowid', action).map((c) => JSON.parse(c.payload_json));
  const bundle = { name: '2026-11-05_030000', created_at: '2026-11-05T02:00:00Z', size_bytes: 1, format: 'devdeck', summary: {} };
  const run = async (): Promise<string> => (await srv.request('POST', `/api/projects/${projectId}/backup-jobs/${jobId}/run`, { cookie })).body.data.run_id;
  /** Den laufenden Lauf zum simulierten Zeitpunkt scheitern lassen. */
  const fail = (when: Date) => srv.ctx.db.run(`UPDATE project_backups SET status = 'failed', error = 'kaputt', finished_at = ?, updated_at = ? WHERE status = 'queued'`, when.toISOString(), when.toISOString());

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'App' } })).body.data.id;
    const m = await srv.enroll(cookie, 'pc');
    machineId = m.machineId;
    token = m.token;
    srv.ctx.db.run(`UPDATE machines SET agent_version='0.26.0', platform='linux', workspace_root='/data' WHERE id=?`, machineId);
    online(true);
    jobId = (await srv.request('POST', `/api/projects/${projectId}/backup-jobs`, {
      cookie,
      body: { name: 'J', machine_id: machineId, target_dir: '/b', sources: [{ id: 'd', kind: 'sqlite', label: 'DB', config: { path: '/x.db' } }], schedule: { mode: 'interval', every_hours: 48 } },
    })).body.data.id;
    srv.ctx.db.run('UPDATE backup_jobs SET last_triggered_at = ? WHERE id = ?', at(0).toISOString(), jobId);
  });
  afterEach(() => srv.close());

  it('Maschine aus: Der Job wartet, statt fehlgeschlagene Läufe zu sammeln; Alarm erst nach einem Tag', async () => {
    online(false);
    const due = 49 * HOUR;
    for (const h of [0, 7, 14]) runBackupScheduleTick(srv.ctx, at(due + h * HOUR));
    expect(srv.ctx.db.all('SELECT 1 FROM project_backups')).toHaveLength(0);
    const admin = { id: '', system_role: 'admin' };
    const state = (ms: number) => buildDashboard(srv.ctx, admin as never, at(ms)).backups.jobs[0]!.state;
    const alarm = (ms: number) => collectProblems(srv.ctx, at(ms)).problems.find((p) => p.key === `backup:${jobId}`);
    expect(state(due + 14 * HOUR)).toBe('waiting');
    expect(alarm(due + 14 * HOUR)).toBeUndefined();
    expect((await dto()).waiting).toMatchObject({ since: at(due).toISOString(), reason: 'Maschine „pc“ ist nicht online' });
    expect(state(due + 25 * HOUR)).toBe('overdue');
    expect(alarm(due + 25 * HOUR)).toMatchObject({ severity: 'warn', title: 'Backup überfällig: J' });

    online(true);
    expect(runBackupScheduleTick(srv.ctx, at(due + 26 * HOUR))).toEqual([jobId]);
    expect((await dto()).waiting).toBeNull();
  });

  it('wiederholt einen fehlgeschlagenen geplanten Lauf nach 15, 60 und 180 Minuten, danach erst nach Zeitplan', async () => {
    let t = 49 * HOUR;
    expect(runBackupScheduleTick(srv.ctx, at(t))).toEqual([jobId]);
    const planned = at(t).toISOString(); // der Start trägt die echte Uhrzeit ein, hier zählt die simulierte
    srv.ctx.db.run('UPDATE backup_jobs SET last_triggered_at = ?', planned);
    for (const wait of [15, 60, 180]) {
      fail(at(t));
      expect(runBackupScheduleTick(srv.ctx, at(t + (wait - 1) * MIN))).toEqual([]);
      t += wait * MIN;
      expect(runBackupScheduleTick(srv.ctx, at(t))).toEqual([jobId]);
    }
    fail(at(t));
    expect(runBackupScheduleTick(srv.ctx, at(t + 20 * HOUR))).toEqual([]);
    expect(commands('backup.run')).toHaveLength(4);
    expect(srv.ctx.db.get<{ l: string }>('SELECT last_triggered_at AS l FROM backup_jobs')?.l).toBe(planned); // Wiederholungen verschieben den Zeitplan nicht
  });

  it('wiederholt keine manuellen und keine teilweise gelungenen Läufe und nichts nach „aus“', async () => {
    await run();
    fail(at(0));
    expect(runBackupScheduleTick(srv.ctx, at(HOUR))).toEqual([]);
    srv.ctx.db.run(`UPDATE project_backups SET trigger_kind = 'schedule', summary_json = '{"sync":{}}'`);
    expect(runBackupScheduleTick(srv.ctx, at(HOUR))).toEqual([]);
    srv.ctx.db.run('UPDATE project_backups SET summary_json = NULL');
    srv.ctx.db.run(`UPDATE backup_jobs SET schedule_json = '{"mode":"off"}'`);
    expect(runBackupScheduleTick(srv.ctx, at(HOUR))).toEqual([]);
  });

  it('merkt sich ein benutztes Ziel; ein leerer Scan löscht dann keine Einträge mehr', async () => {
    const id = await run();
    expect(commands('backup.run')[0].target_known).toBe(false);
    await report({ kind: 'run', run_id: id, status: 'success', bundles: [bundle] });
    await run();
    expect(commands('backup.run')[1].target_known).toBe(true);
    await report({ kind: 'scan', bundles: [] });
    expect((await dto()).stats.count).toBe(1);

    // neuer Ordner: beginnt ohne Vorgeschichte, ein alter Scan-Auftrag zählt nicht mehr
    fail(new Date());
    await srv.request('PATCH', `/api/projects/${projectId}/backup-jobs/${jobId}`, { cookie, body: { target_dir: '/neu' } });
    expect(commands('backup.scan').at(-1)).toMatchObject({ target_dir: '/neu', target_known: false });
    await report({ kind: 'scan', bundles: [], target_dir: '/b' });
    expect((await dto()).stats.count).toBe(1);
    await report({ kind: 'scan', bundles: [], target_dir: '/neu' });
    expect((await dto()).stats.count).toBe(0);
  });

  it('liest nach einem hängenden Lauf den Ordner ein, aber nur einmal', async () => {
    srv.ctx.db.run('DELETE FROM agent_commands');
    await run();
    expect(sweepStuckBackups(srv.ctx, Date.now() + 25 * MIN)).toBe(1);
    await run();
    expect(sweepStuckBackups(srv.ctx, Date.now() + 25 * MIN)).toBe(1);
    expect(commands('backup.scan')).toHaveLength(1);
  });

  it('Migration v35: merkt benutzte Ziele vor und räumt alte „nicht gestartet“-Einträge weg', async () => {
    const { db } = srv.ctx;
    const id = await run();
    await report({ kind: 'run', run_id: id, status: 'success', bundles: [{ ...bundle, created_at: new Date(Date.now() + MIN).toISOString() }] });
    const add = (rid: string, error: string) =>
      db.run(`INSERT INTO project_backups (id, job_id, project_id, status, trigger_kind, origin, created_at, updated_at, error) VALUES (?, ?, ?, 'failed', 'schedule', 'devdeck', ?, ?, ?)`, rid, jobId, projectId, at(0).toISOString(), at(0).toISOString(), error);
    add('weg', 'Geplantes Backup nicht gestartet: Maschine „pc“ ist nicht online');
    add('bleibt', 'Quelle fehlt');
    for (const c of ['target_used', 'waiting_since', 'waiting_reason', 'retry_count']) db.exec(`ALTER TABLE backup_jobs DROP COLUMN ${c}`);
    db.exec('ALTER TABLE machines DROP COLUMN backup_released_json'); // v36 läuft danach auch wieder
    db.exec('PRAGMA user_version = 34');
    migrate(db);
    expect(db.get('SELECT target_used, waiting_since, retry_count FROM backup_jobs')).toMatchObject({ target_used: 1, waiting_since: null, retry_count: 0 });
    expect(db.all<{ id: string }>(`SELECT id FROM project_backups WHERE status = 'failed'`).map((r) => r.id)).toEqual(['bleibt']);
  });

  it('kennt laufende Backups als Hindernis für ein Update und nennt sie auf der System-Seite', async () => {
    expect(runningWork(srv.ctx)).toEqual([]);
    await run();
    expect(runningWork(srv.ctx)).toEqual(['1 Backup']);
    expect((await srv.request('GET', '/api/system/settings', { cookie })).body.data.running_work).toEqual(['1 Backup']);
  });

  it('behält je Job nur die letzten 30 fehlgeschlagenen Läufe', () => {
    for (let i = 0; i < 40; i += 1) {
      srv.ctx.db.run(`INSERT INTO project_backups (id, job_id, project_id, status, trigger_kind, origin, created_at, updated_at) VALUES (?, ?, ?, 'failed', 'manual', 'devdeck', ?, ?)`, `f${i}`, jobId, projectId, at(i * MIN).toISOString(), at(0).toISOString());
    }
    expect(runRetention(srv.ctx.db).failed_backups).toBe(10);
    expect(srv.ctx.db.get('SELECT 1 FROM project_backups WHERE id = ?', 'f39')).toBeTruthy();
    expect(srv.ctx.db.get('SELECT 1 FROM project_backups WHERE id = ?', 'f0')).toBeUndefined();
  });
});
