import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

describe('Härtung (kleine Fehler)', () => {
  let srv: TestServer;
  let admin: string;
  let projectId: string;
  const patch = (body: unknown) => srv.request('PATCH', `/api/projects/${projectId}`, { cookie: admin, body });
  const project = async () => (await srv.request('GET', `/api/projects/${projectId}`, { cookie: admin })).body.data;
  const member = async (role: string): Promise<string> => {
    const email = `${role}@devdeck.test`;
    const user = (await srv.request('POST', '/api/users', { cookie: admin, body: { email, password: 'pass-12345678', system_role: 'developer' } })).body.data;
    srv.ctx.db.run(`INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`, projectId, user.id, role, new Date().toISOString());
    return srv.login(email, 'pass-12345678');
  };

  beforeEach(async () => {
    srv = await startTestServer();
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'P' } })).body.data.id;
  });
  afterEach(() => srv.close());

  it('Bearbeiten holt ein archiviertes Projekt nicht aus dem Archiv', async () => {
    expect((await patch({ archived: true, confirm: true })).status).toBe(200);
    const at = (await project()).archived_at;
    expect(at).toBeTruthy();
    await patch({ description: 'neu' });
    expect(await project()).toMatchObject({ archived_at: at, description: 'neu' });
    await patch({ archived: false });
    expect((await project()).archived_at).toBeNull();
  });

  it('Viewer können weder Sync noch Prüfung auslösen und das Audit-Log nicht lesen', async () => {
    const { machineId } = await srv.enroll(admin, 'pc');
    srv.ctx.db.run(`INSERT INTO workspaces (id, project_id, machine_id, owner_user_id, local_path, status, created_at, updated_at) VALUES ('w1', ?, ?, (SELECT id FROM users LIMIT 1), '/x', 'ready', ?, ?)`, projectId, machineId, new Date().toISOString(), new Date().toISOString());
    const viewer = await member('viewer');
    const developer = await member('developer');
    for (const action of ['sync', 'check']) {
      expect((await srv.request('POST', `/api/workspaces/w1/${action}`, { cookie: viewer, body: {} })).status).toBe(403);
      expect((await srv.request('POST', `/api/workspaces/w1/${action}`, { cookie: developer, body: {} })).status).toBe(202);
    }
    const log = (cookie: string) => srv.request('GET', `/api/audit?project_id=${projectId}&limit=-1`, { cookie });
    expect((await log(viewer)).status).toBe(403);
    expect((await log(developer)).status).toBe(403);
    expect((await log(await member('maintainer'))).body.data).toHaveLength(1); // negatives Limit ist nicht „alles“
  });

  it('verrät bei unerwarteten Fehlern keine Einzelheiten', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    srv.ctx.db.exec('ALTER TABLE audit_log RENAME TO audit_weg');
    const res = await srv.request('GET', '/api/audit/all', { cookie: admin });
    srv.ctx.db.exec('ALTER TABLE audit_weg RENAME TO audit_log');
    expect(res.status).toBe(500);
    expect(res.body.error!.message).toMatch(/^Interner Fehler \(Kennung [0-9a-f]{8}/);
    expect(JSON.stringify(log.mock.calls.map((c) => c.map(String)))).toContain('no such table');
    log.mockRestore();
  });

  it('lehnt zu kurze und zu lange Passwörter verständlich ab', async () => {
    for (const password of ['kurz', 'x'.repeat(513)]) {
      expect((await srv.request('POST', '/api/users', { cookie: admin, body: { email: 'a@b.de', password, system_role: 'developer' } })).status).toBe(400);
    }
  });

  it('nimmt bei verschachtelten Transaktionen nur den gescheiterten Teil zurück', () => {
    const { db } = srv.ctx;
    db.exec('CREATE TABLE t (v TEXT)');
    db.transaction(() => {
      db.run(`INSERT INTO t VALUES ('a')`);
      expect(() => db.transaction(() => {
        db.run(`INSERT INTO t VALUES ('b')`);
        db.transaction(() => db.run(`INSERT INTO t VALUES ('c')`));
        throw new Error('innen');
      })).toThrow('innen');
      db.transaction(() => db.run(`INSERT INTO t VALUES ('d')`));
    });
    expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['a', 'd']);
  });
});
