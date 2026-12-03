import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { pollCommands, enqueueCommand } from '../src/services/provisioning.js';

/** Regressionstests Code-Audit P1-6, P1-7, P1-8, P1-10, P1-11. */
describe('Sicherheit P1 (Tasks, Agent, Login)', () => {
  let srv: TestServer;
  let admin: string;
  let projectA: string;
  let projectB: string;
  let maint: string;
  let maintId: string;

  async function newUser(email: string): Promise<{ cookie: string; id: string }> {
    const res = await srv.request('POST', '/api/users', { cookie: admin, body: { email, password: 'pass-12345678', system_role: 'developer' } });
    expect(res.status).toBe(201);
    return { cookie: await srv.login(email, 'pass-12345678'), id: res.body.data.id };
  }

  /** Maschine als Maintainer von A einschreiben (Token mit project_id). */
  async function enrollAs(cookie: string, projectId: string, name: string): Promise<{ machineId: string; token: string }> {
    const t = await srv.request('POST', '/api/machines/enrollment-tokens', { cookie, body: { ttl_minutes: 10, project_id: projectId } });
    expect(t.status).toBe(201);
    const e = await srv.request('POST', '/api/agent/enroll', { body: { enrollment_token: t.body.data.token, name, platform: 'linux', agent_version: '0.1.0' } });
    expect(e.status).toBe(201);
    return { machineId: e.body.data.machine_id, token: e.body.data.machine_token };
  }

  beforeEach(async () => {
    srv = await startTestServer();
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectA = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt A' } })).body.data.id;
    projectB = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt B' } })).body.data.id;
    const m = await newUser('maint@devdeck.test');
    maint = m.cookie;
    maintId = m.id;
    expect((await srv.request('POST', `/api/projects/${projectA}/members`, { cookie: admin, body: { email: 'maint@devdeck.test', role: 'maintainer' } })).status).toBe(201);
  });
  afterEach(async () => {
    await srv.close();
  });

  it('P1-6: Tasks eines anderen Projekts sind weder les-, änder- noch löschbar (404)', async () => {
    const created = await srv.request('POST', `/api/projects/${projectB}/tasks`, { cookie: admin, body: { title: 'Task in B' } });
    expect(created.status).toBe(201);
    const taskB = created.body.data.id;
    const base = `/api/projects/${projectA}/tasks/${taskB}`;
    expect((await srv.request('PATCH', base, { cookie: maint, body: { status: 'done' } })).status).toBe(404);
    expect((await srv.request('PATCH', base, { cookie: maint, body: {} })).status).toBe(404);
    expect((await srv.request('POST', `${base}/complete`, { cookie: maint })).status).toBe(404);
    expect((await srv.request('DELETE', base, { cookie: maint })).status).toBe(404);
    const row = srv.ctx.db.get<{ status: string }>('SELECT status FROM tasks WHERE id = ?', taskB);
    expect(row?.status).toBe('open');
    // im richtigen Projekt funktioniert es weiter
    expect((await srv.request('PATCH', `/api/projects/${projectB}/tasks/${taskB}`, { cookie: admin, body: { status: 'in_progress' } })).status).toBe(200);
  });

  describe('Agent-Zugriff', () => {
    it('P1-7: Heartbeat hängt keine Workspaces an Projekte, in denen der Besitzer nicht Mitglied ist; context/write prüft erneut', async () => {
      const { machineId, token } = await enrollAs(maint, projectA, 'm1');
      const hb = await srv.request('POST', '/api/agent/heartbeat', {
        token,
        body: {
          workspaces: [
            { project: 'Projekt A', local_path: '/a', status: 'clean' },
            { project: 'Projekt B', local_path: '/b', status: 'clean' },
          ],
        },
      });
      expect(hb.status).toBe(200);
      const rows = srv.ctx.db.all<{ project_id: string }>('SELECT project_id FROM workspaces WHERE machine_id = ?', machineId);
      expect(rows.map((r) => r.project_id)).toEqual([projectA]);

      // manuell eingeschleuster Workspace für B: context/write muss verweigert werden
      srv.ctx.db.run(
        `INSERT INTO workspaces (id, project_id, machine_id, owner_user_id, local_path, status, created_at, updated_at)
         VALUES ('ws-b', ?, ?, ?, '/x', 'unknown', 'now', 'now')`,
        projectB,
        machineId,
        maintId,
      );
      expect((await srv.request('POST', '/api/agent/context/write', { token, body: { workspace_id: 'ws-b' } })).status).toBe(403);
      const wsA = rows.length ? srv.ctx.db.get<{ id: string }>('SELECT id FROM workspaces WHERE machine_id = ? AND project_id = ?', machineId, projectA)! : null;
      expect((await srv.request('POST', '/api/agent/context/write', { token, body: { workspace_id: wsA!.id } })).status).toBe(200);
    });

    it('P1-8: Maschinen deaktivierter Nutzer verlieren den Agent-Zugriff', async () => {
      const { token } = await enrollAs(maint, projectA, 'm2');
      expect((await srv.request('POST', '/api/agent/heartbeat', { token, body: {} })).status).toBe(200);
      expect((await srv.request('PATCH', `/api/users/${maintId}`, { cookie: admin, body: { disabled: true } })).status).toBe(200);
      expect((await srv.request('POST', '/api/agent/heartbeat', { token, body: {} })).status).toBe(401);
      expect((await srv.request('GET', '/api/agent/commands?wait=0', { token })).status).toBe(401);
      expect((await srv.request('PATCH', `/api/users/${maintId}`, { cookie: admin, body: { disabled: false } })).status).toBe(200);
      expect((await srv.request('POST', '/api/agent/heartbeat', { token, body: {} })).status).toBe(200);
    });
  });

  it('P1-10: ein bereits abgebrochener Poll beansprucht keine Commands', async () => {
    const { machineId } = await srv.enroll(admin, 'm3');
    enqueueCommand(srv.ctx.db, { machineId, action: 'workspace.status', payload: {}, requestedBy: null, ttlSeconds: 60 } as never);
    const ac = new AbortController();
    ac.abort();
    expect(await pollCommands(srv.ctx.db, machineId, 5, ac.signal)).toEqual([]);
    const row = srv.ctx.db.get<{ status: string }>('SELECT status FROM agent_commands WHERE machine_id = ?', machineId);
    expect(row?.status).toBe('queued');
    expect((await pollCommands(srv.ctx.db, machineId, 0)).length).toBe(1);
  });

  describe('P1-11 Login-Rate-Limit', () => {
    const attempt = (email: string, password: string) => srv.request('POST', '/api/auth/login', { body: { email, password } });

    it('sperrt ein Konto nach mehreren Fehlversuchen (429), auch für das richtige Passwort', async () => {
      for (let i = 0; i < 5; i++) expect((await attempt('maint@devdeck.test', 'falsch')).status).toBe(401);
      const locked = await attempt('maint@devdeck.test', 'falsch');
      expect(locked.status).toBe(429);
      expect(locked.headers.get('retry-after')).toBeTruthy();
      expect((await attempt('maint@devdeck.test', 'pass-12345678')).status).toBe(429);
      // andere Konten bleiben nutzbar
      expect((await attempt(TEST_ADMIN.email, TEST_ADMIN.password)).status).toBe(200);
    });

    it('aggregiert Fehl-Audits und begrenzt die E-Mail-Länge', async () => {
      for (let i = 0; i < 5; i++) await attempt('maint@devdeck.test', 'falsch');
      const n = srv.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.login' AND result = 'failure'`)!.n;
      expect(n).toBe(1);
      const long = await attempt('x'.repeat(300) + '@devdeck.test', 'falsch');
      expect(long.status).toBe(400);
    });

    it('begrenzt fehlgeschlagene Enrollments (429)', async () => {
      let last = 0;
      for (let i = 0; i < 12; i++) {
        last = (await srv.request('POST', '/api/agent/enroll', { body: { enrollment_token: 'nope', name: 'x' } })).status;
      }
      expect(last).toBe(429);
    });
  });
});
