import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

describe('Live-Status von Claude-Sessions', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let token: string;
  let machineId: string;
  let wsId: string;
  const live = (state: string, id = 's1') => srv.request('POST', '/api/agent/sessions/live', { token, body: { workspace_id: wsId, external_id: id, state } });
  const scan = (at: Date) => srv.request('POST', '/api/agent/sessions/import', { token, body: { sessions: [{ workspace_id: wsId, external_id: 's1', title: 'Login bauen', started_at: at.toISOString(), last_activity_at: at.toISOString(), message_count: 2 }] } });
  const sessions = async () => (await srv.request('GET', `/api/projects/${projectId}/sessions`, { cookie })).body.data;
  const dash = async (c = cookie) => (await srv.request('GET', '/api/dashboard', { cookie: c })).body.data.claude_sessions;

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'P' } })).body.data.id;
    ({ token, machineId } = await srv.enroll(cookie, 'pc'));
    wsId = (await srv.request('POST', `/api/projects/${projectId}/workspaces`, { cookie, body: { machine_id: machineId, local_path: '/x' } })).body.data.id;
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'online' WHERE id = ?`, machineId);
  });
  afterEach(() => srv.close());

  it('zeigt arbeitet → wartet → beendet; der Scanner überschreibt das Ende nicht', async () => {
    await live('ready');
    expect(await sessions()).toHaveLength(0); // noch nichts geschrieben
    await live('working');
    await scan(new Date());
    expect(await sessions()).toMatchObject([{ live: 'working', status: 'open', goal: 'Login bauen', source: 'claude-code' }]);
    await live('waiting');
    expect(await dash()).toMatchObject([{ state: 'waiting', title: 'Login bauen', machine: 'pc', project: { name: 'P' } }]);
    await live('ended');
    await scan(new Date());
    expect(await sessions()).toMatchObject([{ live: null, status: 'closed' }]);
    expect(await dash()).toEqual([]);
  });

  it('zeigt nichts Veraltetes: Maschine offline oder lange ohne Aktivität', async () => {
    await live('working');
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'offline'`);
    expect((await sessions())[0].live).toBeNull();
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'online'`);
    const old = new Date(Date.now() - 40 * 60_000).toISOString();
    srv.ctx.db.run('UPDATE coding_sessions SET live_at = ?, last_activity_at = ?', old, old);
    expect(await dash()).toEqual([]);
    srv.ctx.db.run('UPDATE coding_sessions SET last_activity_at = ?', new Date().toISOString());
    expect(await dash()).toHaveLength(1);
  });

  it('prüft Eingaben, Rechte und die Einstellung des Projekts', async () => {
    expect((await live('quatsch')).status).toBe(400);
    expect((await live('working', '../x')).status).toBe(400);
    const other = await srv.enroll(cookie, 'fremd');
    expect((await srv.request('POST', '/api/agent/sessions/live', { token: other.token, body: { workspace_id: wsId, external_id: 's1', state: 'working' } })).status).toBe(404);
    await live('working');
    await srv.request('POST', '/api/users', { cookie, body: { email: 'a@devdeck.test', password: 'pass-12345678', system_role: 'developer' } });
    expect(await dash(await srv.login('a@devdeck.test', 'pass-12345678'))).toEqual([]);

    const syncPayload = async () => {
      srv.ctx.db.run('DELETE FROM agent_commands');
      await srv.request('POST', `/api/workspaces/${wsId}/sync`, { cookie, body: {} });
      return JSON.parse(srv.ctx.db.get<{ payload_json: string }>('SELECT payload_json FROM agent_commands')!.payload_json);
    };
    expect((await syncPayload()).claude_hooks).toBe(true);
    const off = await srv.request('PATCH', `/api/projects/${projectId}`, { cookie, body: { claude_hooks: false } });
    expect(off.body.data.claude_hooks).toBe(false);
    await srv.request('PATCH', `/api/projects/${projectId}`, { cookie, body: { name: 'Neu' } });
    expect((await syncPayload()).claude_hooks).toBe(false);
    expect((await live('waiting')).status).toBe(404);
  });
});
