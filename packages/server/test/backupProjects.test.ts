import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

/** „Nur Backup“-Projekte. Kein Test löst einen Restore aus – geprüft wird nur, dass er abgelehnt wird, wo es ihn nicht gibt. */
describe('Nur-Backup-Projekte', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let a: { machineId: string; token: string };
  let b: { machineId: string; token: string };

  const online = (id: string, version = '0.25.0', platform = 'linux') =>
    srv.ctx.db.run(`UPDATE machines SET agent_status='online', agent_version=?, platform=?, workspace_root='/data/ws' WHERE id=?`, version, platform, id);
  const src = (path: string) => ({ id: 'x', kind: 'path', label: 'x', config: { path } });
  const createJob = (extra: Record<string, unknown> = {}, who = cookie, project = projectId) =>
    srv.request('POST', `/api/projects/${project}/backup-jobs`, {
      cookie: who,
      body: { name: 'Docs', machine_id: a.machineId, target_dir: '/backups/docs', sources: [src('/home/u/docs')], schedule: { mode: 'off' }, retention: { keep_days: 0, keep_min: 3 }, ...extra },
    });
  const commands = (machineId: string) =>
    srv.ctx.db.all<{ id: string; action: string; payload_json: string }>('SELECT id, action, payload_json FROM agent_commands WHERE machine_id = ? ORDER BY rowid', machineId).map((c) => ({ ...c, payload: JSON.parse(c.payload_json) }));
  const project = async (kind: string, name: string) => (await srv.request('POST', '/api/projects', { cookie, body: { name, kind } })).body.data.id as string;
  const jobs = async () => (await srv.request('GET', `/api/projects/${projectId}/backup-jobs`, { cookie })).body.data;

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = await project('backup', 'Dokumente');
    a = await srv.enroll(cookie, 'laptop');
    b = await srv.enroll(cookie, 'nas');
    online(a.machineId);
    online(b.machineId);
  });
  afterEach(() => srv.close());

  it('Projektart: sichtbar in Liste und Übersicht, Standard ist Coding, änderbar nur solange leer', async () => {
    await project('coding', 'App');
    const list = (await srv.request('GET', '/api/projects', { cookie })).body.data;
    expect(Object.fromEntries(list.map((p: any) => [p.name, p.kind]))).toEqual({ Dokumente: 'backup', App: 'coding' });
    const dash = (await srv.request('GET', '/api/dashboard', { cookie })).body.data;
    expect(dash.projects.find((p: any) => p.name === 'Dokumente').kind).toBe('backup');
    expect((await srv.request('POST', '/api/projects', { cookie, body: { name: 'x', kind: 'foo' } })).status).toBe(400);
    expect((await srv.request('POST', '/api/projects', { cookie, body: { name: 'y' } })).body.data.kind).toBe('coding');

    const patch = (kind: string) => srv.request('PATCH', `/api/projects/${projectId}`, { cookie, body: { kind } });
    expect((await patch('coding')).body.data.kind).toBe('coding');
    expect((await patch('backup')).status).toBe(200);
    expect((await createJob()).status).toBe(201);
    expect((await patch('coding')).status).toBe(409);
  });

  it('hat keine Workspaces und taucht nicht unter „Projekte auf Maschine einrichten“ auf', async () => {
    const res = await srv.request('POST', `/api/projects/${projectId}/workspaces`, { cookie, body: { machine_id: a.machineId, local_path: '/data/ws/x' } });
    expect(res.status).toBe(400);
    const list = await srv.request('GET', `/api/machines/${a.machineId}/projects`, { cookie });
    expect(JSON.stringify(list.body)).not.toContain('Dokumente');
  });

  it('Programmordner und freigegebene Systemordner: Freigabe je Maschine, Agent ab 0.27.0', async () => {
    const release = (paths: unknown, who = cookie, id = a.machineId) => srv.request('PUT', `/api/machines/${id}/backup-releases`, { cookie: who, body: { paths } });
    online(a.machineId, '0.26.0', 'win32');
    const quisy = 'C:\\Program Files (x86)\\AVANDATA\\QUISY70';
    const win = (p: string, name: string) => createJob({ name, target_dir: `D:\\Backups\\${name}`, sources: [src(p)] });
    const old = await win(quisy, 'quisy');
    expect(old.status).toBe(400);
    expect(old.body.error.message).toMatch(/0\.26\.0/);
    online(a.machineId, '0.27.0', 'win32');
    const job = await win(quisy, 'quisy');
    expect(job.status).toBe(201);

    const etc = 'C:\\Windows\\System32\\drivers\\etc';
    expect((await win(etc, 'hosts')).body.error.message).toMatch(/Freigaben für Backups/);
    for (const bad of [['C:\\Windows'], ['C:\\Users\\a\\.ssh'], 'x', [5]]) expect((await release(bad)).status).toBe(400);
    expect((await release([quisy])).body.data.backup_released_paths).toEqual([quisy]);
    expect((await release([etc, ` ${etc.toUpperCase()}\\ `, ''])).body.data.backup_released_paths).toHaveLength(1);
    expect((await srv.request('GET', `/api/machines/${a.machineId}`, { cookie })).body.data.backup_released_paths).toHaveLength(1);
    const hosts = await win(etc, 'hosts');
    expect(hosts.status).toBe(201);
    // Freigaben gelten nur für ihre Maschine
    online(b.machineId, '0.27.0', 'win32');
    expect((await createJob({ name: 'b', machine_id: b.machineId, target_dir: 'D:\\B', sources: [src(etc)] })).status).toBe(400);

    expect((await srv.request('POST', `/api/projects/${projectId}/backup-jobs/${hosts.body.data.id}/run`, { cookie })).status).toBeLessThan(300);
    const sent = commands(a.machineId).filter((c) => c.action === 'backup.run').at(-1)!;
    expect(sent.payload.released_paths).toHaveLength(1);
    expect(srv.ctx.db.get(`SELECT 1 AS x FROM audit_log WHERE action = 'machine.backup_releases.update'`)).toBeTruthy();
  });

  it('prüft Quellen, Ziel und Modus', async () => {
    for (const p of ['/etc', '/', 'docs', '/home/u/.ssh']) expect((await createJob({ sources: [src(p)] })).status, p).toBe(400);
    expect((await createJob({ target_dir: '/home/u/docs/backup' })).status).toBe(400); // Ziel in der Quelle
    expect((await createJob({ mode: 'sync', target_dir: '/home/u' })).status).toBe(400); // Quelle im Ziel
    expect((await createJob({ mode: 'sync', target_dir: '/srv/.versteckt' })).status).toBe(400);
    expect((await createJob({ mode: 'sync', sources: [src('/a/docs'), src('/b/docs')] })).status).toBe(400); // gleicher Name im Ziel
    expect((await createJob({ sources: [src('/a/docs'), src('/a/docs/')] })).status).toBe(400); // doppelt
    expect((await createJob({ mode: 'spiegeln' })).status).toBe(400);
    expect((await createJob({ sources: [{ id: 'd', kind: 'sqlite', label: 'DB', config: { path: '/x.db' } }] })).status).toBe(400);
    online(a.machineId, '0.24.2');
    expect((await createJob()).status).toBeGreaterThanOrEqual(400); // Agent zu alt
    online(a.machineId);
    // gleiches Ziel wie die Quelle ist auf einer anderen Maschine in Ordnung
    expect((await createJob({ mode: 'sync', target_machine_id: b.machineId, target_dir: '/home/u/docs' })).status).toBe(201);
  });

  it('Coding-Projekte: keine beliebigen Pfade, kein Sync, kein fremdes Ziel', async () => {
    const coding = await project('coding', 'App');
    const db = [{ id: 'd', kind: 'sqlite', label: 'DB', config: { path: '/data/x.db' } }];
    expect((await createJob({}, cookie, coding)).status).toBe(400);
    expect((await createJob({ sources: db, mode: 'sync' }, cookie, coding)).status).toBe(400);
    expect((await createJob({ sources: db, target_machine_id: b.machineId }, cookie, coding)).status).toBe(400);
    expect((await createJob({ sources: db }, cookie, coding)).status).toBe(201);
  });

  it('nur eigene Maschinen, auch wenn der Besitzer Projektmitglied ist', async () => {
    const u = await srv.request('POST', '/api/users', { cookie, body: { email: 'kollege@example.com', display_name: 'K', password: 'ein-langes-passwort-1', system_role: 'developer' } });
    expect(u.status).toBe(201);
    const member = await srv.request('POST', `/api/projects/${projectId}/members`, { cookie, body: { email: 'kollege@example.com', role: 'maintainer' } });
    expect(member.status).toBeLessThan(300);
    const other = await srv.login('kollege@example.com', 'ein-langes-passwort-1');
    expect((await createJob({}, other)).status).toBe(404);
    expect((await srv.request('GET', `/api/projects/${projectId}/backup-machines`, { cookie: other })).body.data).toEqual([]);
  });

  it('Sync auf derselben Maschine: Auftrag, Ergebnis, Fehler je Datei; kein Restore, keine Replik, kein Einlesen', async () => {
    const job = (await createJob({ mode: 'sync' })).body.data;
    expect(job.mode).toBe('sync');
    const base = `/api/projects/${projectId}/backup-jobs/${job.id}`;
    expect((await srv.request('POST', `${base}/scan`, { cookie })).status).toBe(409);
    expect((await srv.request('PUT', `${base}/replica`, { cookie, body: { machine_id: b.machineId, target_dir: '/r' } })).status).toBe(400);

    const finish = async (sync: Record<string, unknown>) => {
      const run_id = (await srv.request('POST', `${base}/run`, { cookie })).body.data.run_id;
      const r = await srv.request('POST', '/api/agent/backups/report', { token: a.token, body: { job_id: job.id, kind: 'run', run_id, status: 'success', sync } });
      expect(r.status).toBe(200);
      return (await jobs())[0].backups[0];
    };
    const ok = await finish({ files: 10, bytes: 1000, copied: 4, copied_bytes: 400, links: 0, problem_count: 0, problems: [] });
    expect(ok).toMatchObject({ status: 'success', size_bytes: 1000, bundle_name: null });
    expect(commands(a.machineId).filter((c) => c.action === 'backup.run')[0]!.payload).toMatchObject({ mode: 'sync', target_dir: '/backups/docs' });
    const bad = await finish({ files: 10, bytes: 1000, copied: 0, copied_bytes: 0, links: 0, problem_count: 1, problems: ['docs/a.txt: kein Zugriff'] });
    expect(bad.status).toBe('failed');
    expect(bad.error).toContain('docs/a.txt: kein Zugriff');

    const restore = await srv.request('POST', `${base}/backups/${ok.id}/restore`, { cookie, body: { confirm_text: 'nein' } });
    expect(restore.status).toBeGreaterThanOrEqual(400);
  });

  it('Verlauf bei Sync bleibt begrenzt', async () => {
    const job = (await createJob({ mode: 'sync' })).body.data;
    for (let i = 0; i < 33; i += 1) {
      const run_id = (await srv.request('POST', `/api/projects/${projectId}/backup-jobs/${job.id}/run`, { cookie })).body.data.run_id;
      await srv.request('POST', '/api/agent/backups/report', { token: a.token, body: { job_id: job.id, kind: 'run', run_id, status: 'success', sync: { files: 1, bytes: 1, copied: 0, copied_bytes: 0, links: 0, problem_count: i === 0 ? 0 : 1, problems: [] } } });
    }
    const rows = srv.ctx.db.all<{ status: string }>('SELECT status FROM project_backups WHERE job_id = ?', job.id);
    expect(rows).toHaveLength(31); // 30 letzte + der einzige erfolgreiche
    expect(rows.filter((r) => r.status === 'success')).toHaveLength(1);
  });

  it('anderes Ziel: beide Maschinen müssen online sein, fremde Maschinen kommen nicht an die Übertragung', async () => {
    const job = (await createJob({ mode: 'sync', target_machine_id: b.machineId })).body.data;
    expect(job.target_machine.name).toBe('nas');
    const run = () => srv.request('POST', `/api/projects/${projectId}/backup-jobs/${job.id}/run`, { cookie });
    srv.ctx.db.run(`UPDATE machines SET agent_status='offline' WHERE id=?`, b.machineId);
    expect((await run()).status).toBe(503);
    online(b.machineId);
    const id = (await run()).body.data.run_id;
    // Sync beginnt beim Ziel, die Quelle ist noch nicht dran
    expect(commands(b.machineId).filter((c) => c.action === 'backup.receive')).toHaveLength(1);
    const c = await srv.enroll(cookie, 'fremd');
    const files = (token: string) => srv.request('GET', `/api/agent/backup-transfers/${id}/files`, { token });
    expect((await files(a.token)).status).toBe(403);
    expect((await files(c.token)).status).toBe(403);
    // die Quelle kann den Lauf nicht für erfolgreich erklären
    const fake = await srv.request('POST', '/api/agent/backups/report', { token: a.token, body: { job_id: job.id, kind: 'run', run_id: id, status: 'success', sync: { files: 1 } } });
    expect(fake.status).toBe(403);

    // lehnt der Agent den Auftrag ab, steht der Fehler sofort am Lauf
    const cmd = commands(b.machineId).find((x) => x.action === 'backup.receive')!;
    await srv.request('GET', '/api/agent/commands?wait=0', { token: b.token });
    await srv.request('POST', `/api/agent/commands/${cmd.id}/result`, { token: b.token, body: { status: 'failed', error: { code: 'CONFLICT', message: 'Für diesen Job läuft schon etwas' } } });
    expect((await jobs())[0].backups[0]).toMatchObject({ status: 'failed', error: 'Für diesen Job läuft schon etwas' });
    expect(srv.ctx.db.all('SELECT * FROM backup_transfers')).toEqual([]);
  });

  it('Moduswechsel verlangt einen neuen Zielordner', async () => {
    const job = (await createJob()).body.data;
    const patch = (body: Record<string, unknown>) => srv.request('PATCH', `/api/projects/${projectId}/backup-jobs/${job.id}`, { cookie, body });
    expect((await patch({ mode: 'sync' })).status).toBe(400);
    expect((await patch({ mode: 'sync', target_dir: '/backups/docs-sync' })).body.data).toMatchObject({ mode: 'sync', target_dir: '/backups/docs-sync' });
    expect((await patch({ name: 'Neu' })).status).toBe(200);
  });
});
