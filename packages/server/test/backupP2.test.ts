import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { sweepStuckBackups } from '../src/services/projectBackups.js';
import { bundleTime, planReplicaPrune, runReplicaTick, stagingAdd, stagingUsage, getReplica } from '../src/services/backupReplicas.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const names = (n: number, startDay = 1): string[] =>
  Array.from({ length: n }, (_, i) => `2026-10-${String(startDay + i).padStart(2, '0')}_030000`);

describe('Replik-Löschschutz (P2-8)', () => {
  it('liest Zeitstempel aus Job- und System-Namen', () => {
    expect(bundleTime('2026-10-01_030000')).toBe(Date.parse('2026-10-01T03:00:00Z'));
    expect(bundleTime('devdeck-2026-10-01T03-00-00-123Z')).toBe(Date.parse('2026-10-01T03:00:00.123Z'));
    expect(bundleTime('foo')).toBeNull();
  });

  it('löscht nichts, was jünger als die Schonfrist ist', () => {
    const young = `2026-12-09_030000`;
    const old = `2026-10-01_030000`;
    const plan = planReplicaPrune([old, young, '2026-10-05_030000'], ['2026-10-05_030000'], NOW, 3);
    expect(plan.allowed).toEqual([old]);
    expect(plan.protectedStale).toEqual([young]);
  });

  it('begrenzt die Löschungen je Lauf (max(10, 20 %)) und löscht nie alles', () => {
    const present = names(30);
    const plan = planReplicaPrune(present, ['2026-10-30_030000'], NOW, 3);
    expect(plan.allowed).toHaveLength(10);
    expect(plan.allowed[0]).toBe('2026-10-01_030000'); // älteste zuerst
    expect(plan.limitHit).toBe(true);
    expect(plan.protectedStale).toHaveLength(19);

    // Primär meldet ein einziges, unbekanntes Backup → die Replik behält mindestens eines
    const all = planReplicaPrune(names(4), ['2026-11-30_030000'], NOW, 0);
    expect(all.allowed.length).toBeLessThanOrEqual(3);
    expect(all.allowed.length).toBe(3);
    const one = planReplicaPrune(['2026-10-01_030000'], ['2026-11-30_030000'], NOW, 0);
    expect(one.allowed).toEqual([]);

    // 100 vorhandene → 20 pro Lauf
    expect(planReplicaPrune(names(28).concat(names(28, 1).map((n) => n.replace('2026-10', '2026-09'))).concat(names(28).map((n) => n.replace('2026-10', '2026-08'))).concat(names(16).map((n) => n.replace('2026-10', '2026-07'))), ['x'], NOW, 3).allowed).toHaveLength(20);
  });
});

describe('Replik-Abgleich löscht begrenzt (P2-8, Server-Zustandsmaschine)', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let jobId: string;
  let dst: string;
  let src: string;

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'App' } })).body.data.id;
    src = (await srv.enroll(cookie, 'quelle')).machineId;
    dst = (await srv.enroll(cookie, 'ziel')).machineId;
    srv.ctx.db.run(`UPDATE machines SET agent_status='online', agent_version='0.17.0', platform='linux', workspace_root='/data' WHERE id IN (?, ?)`, src, dst);
    jobId = (await srv.request('POST', `/api/projects/${projectId}/backup-jobs`, {
      cookie,
      body: { name: 'J', machine_id: src, target_dir: '/b', sources: [{ id: 'd', kind: 'sqlite', label: 'DB', config: { path: '/x.db' } }], schedule: { mode: 'off' } },
    })).body.data.id;
    const rep = await srv.request('PUT', `/api/projects/${projectId}/backup-jobs/${jobId}/replica`, { cookie, body: { machine_id: dst, target_dir: '/r' } });
    expect(rep.status).toBe(200);
  });
  afterEach(async () => {
    await srv.close();
  });

  const lastPrune = () =>
    srv.ctx.db.all<{ id: string; payload_json: string }>(`SELECT id, payload_json FROM agent_commands WHERE action = 'backup.prune' ORDER BY created_at DESC, rowid DESC`)[0]!;
  const finishCmd = (id: string, result: unknown) =>
    srv.ctx.db.run(`UPDATE agent_commands SET status = 'done', result_json = ? WHERE id = ?`, JSON.stringify(result), id);

  it('Schritt 1 löscht nie; ein Primär mit nur einem Backup kann die Replik nicht leeren, jedes Backup unter der Schonfrist bleibt', () => {
    // Primär kennt nur ein Backup
    const keepName = '2026-12-01_030000';
    srv.ctx.db.run(`INSERT INTO project_backups (id, job_id, project_id, bundle_name, status, trigger_kind, origin, created_at, updated_at) VALUES ('p1', ?, ?, ?, 'success', 'manual', 'devdeck', ?, ?)`, jobId, projectId, keepName, '2026-12-01T03:00:00Z', '2026-12-01T03:00:00Z');
    const onReplica = [...names(30), keepName];
    runReplicaTick(srv.ctx, NOW);
    let cmd = lastPrune();
    expect(JSON.parse(cmd.payload_json).delete).toBe(false);

    finishCmd(cmd.id, { present: onReplica });
    runReplicaTick(srv.ctx, NOW);
    cmd = lastPrune();
    const payload = JSON.parse(cmd.payload_json);
    expect(payload.delete).toBe(true);
    // 31 vorhanden, 30 veraltet, aber nur 10 dürfen weg → 20 stehen zusätzlich in „keep“
    const stale = names(30);
    const deletable = stale.filter((n) => !payload.keep.includes(n));
    expect(deletable).toHaveLength(10);
    expect(payload.keep).toContain(keepName);

    const audited = srv.ctx.db.get(`SELECT 1 FROM audit_log WHERE action = 'backup.replica.prune_limited'`);
    expect(audited).toBeTruthy();

    // Schritt 2 fertig → normal weiter (nichts fehlt) ohne weiteren Löschschritt
    finishCmd(cmd.id, { present: onReplica.filter((n) => !deletable.includes(n)) });
    runReplicaTick(srv.ctx, NOW);
    expect(getReplica(srv.ctx, 'job', jobId)!.state).toBe('idle');
  });
});

describe('Projekt-Backups: späte Meldungen und Parallelschutz (P2-7)', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let machineId: string;
  let token: string;
  let jobId: string;

  const report = (body: Record<string, unknown>) => srv.request('POST', '/api/agent/backups/report', { token, body });
  const startRun = () => srv.request('POST', `/api/projects/${projectId}/backup-jobs/${jobId}/run`, { cookie });
  const row = (id: string) => srv.ctx.db.get<{ status: string; error: string | null }>('SELECT status, error FROM project_backups WHERE id = ?', id)!;
  const ok = { bundles: [{ name: '2026-11-05_030000', created_at: '2026-11-05T02:00:00Z', size_bytes: 1, format: 'devdeck', summary: {} }] };

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'App' } })).body.data.id;
    const m = await srv.enroll(cookie, 'pc');
    machineId = m.machineId;
    token = m.token;
    srv.ctx.db.run(`UPDATE machines SET agent_status='online', agent_version='0.16.0', platform='linux', workspace_root='/data' WHERE id=?`, machineId);
    jobId = (await srv.request('POST', `/api/projects/${projectId}/backup-jobs`, {
      cookie,
      body: { name: 'J', machine_id: machineId, target_dir: '/b', sources: [{ id: 'd', kind: 'sqlite', label: 'DB', config: { path: '/x.db' } }], schedule: { mode: 'off' } },
    })).body.data.id;
  });
  afterEach(async () => {
    await srv.close();
  });

  it('Zeitlimit zählt ab dem letzten Fortschritt, nicht ab dem Start', async () => {
    const run = (await startRun()).body.data.run_id;
    const t0 = Date.now();
    await report({ job_id: jobId, kind: 'run', run_id: run, status: 'running', progress: 'läuft' });
    // 25 Minuten nach Start, aber Fortschritt wurde gerade erst gemeldet (jetzt) → nicht hängend
    expect(sweepStuckBackups(srv.ctx, t0 + 10 * 60_000)).toBe(0);
    srv.ctx.db.run(`UPDATE project_backups SET updated_at = ? WHERE id = ?`, new Date(t0 + 30 * 60_000).toISOString(), run);
    expect(sweepStuckBackups(srv.ctx, t0 + 45 * 60_000)).toBe(0); // 15 min seit letztem Fortschritt
    expect(sweepStuckBackups(srv.ctx, t0 + 55 * 60_000)).toBe(1); // 25 min seit letztem Fortschritt
  });

  it('akzeptiert eine späte Erfolgsmeldung eines als hängend markierten Laufs', async () => {
    const run = (await startRun()).body.data.run_id;
    sweepStuckBackups(srv.ctx, Date.now() + 25 * 60_000);
    expect(row(run).status).toBe('failed');
    expect((await report({ job_id: jobId, kind: 'run', run_id: run, status: 'success', ...ok })).status).toBe(200);
    expect(row(run)).toMatchObject({ status: 'success', error: null });
  });

  it('lehnt späte Meldungen echter Fehlschläge weiterhin ab; ein Fortschritt belebt den Lauf nur, wenn kein anderer aktiv ist', async () => {
    const failed = (await startRun()).body.data.run_id;
    await report({ job_id: jobId, kind: 'run', run_id: failed, status: 'failed', error: 'kaputt' });
    await report({ job_id: jobId, kind: 'run', run_id: failed, status: 'success', ...ok });
    expect(row(failed)).toMatchObject({ status: 'failed', error: 'kaputt' });

    const swept = (await startRun()).body.data.run_id;
    sweepStuckBackups(srv.ctx, Date.now() + 25 * 60_000);
    await report({ job_id: jobId, kind: 'run', run_id: swept, status: 'running', progress: 'noch da' });
    expect(row(swept).status).toBe('running');
    expect((await startRun()).status).toBe(409); // genuinely laufend → kein zweites Backup

    // zweiter Lauf, nachdem der erste als hängend galt → ein spätes „running“ des ersten darf ihn nicht wiederbeleben
    sweepStuckBackups(srv.ctx, Date.now() + 60 * 60_000);
    expect(row(swept).status).toBe('failed');
    const second = (await startRun()).body.data.run_id;
    await report({ job_id: jobId, kind: 'run', run_id: swept, status: 'running', progress: 'spät' });
    expect(row(swept).status).toBe('failed');
    expect(row(second).status).toBe('queued');
  });
});

describe('Zwischenspeicher-Zähler (P2-5)', () => {
  let srv: TestServer;
  beforeEach(async () => {
    srv = await startTestServer();
  });
  afterEach(async () => {
    await srv.close();
  });

  it('läuft nicht je Aufruf durchs Verzeichnis, zählt Uploads aber sofort mit', async () => {
    const root = path.join(srv.ctx.config.dataDir, 'replica-staging', 'r1', 'b');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'a.bin'), Buffer.alloc(1000));
    expect(await stagingUsage(srv.ctx)).toBe(1000);
    fs.writeFileSync(path.join(root, 'b.bin'), Buffer.alloc(500)); // ohne Zähler unsichtbar (Cache)
    expect(await stagingUsage(srv.ctx)).toBe(1000);
    stagingAdd(srv.ctx, 500);
    expect(await stagingUsage(srv.ctx)).toBe(1500);
  });
});
