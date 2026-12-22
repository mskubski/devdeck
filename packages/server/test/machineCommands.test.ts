import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

describe('Freie Befehle auf Maschinen (Server)', () => {
  let srv: TestServer;
  let cookie: string;
  let id: string;
  let token: string;

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    ({ machineId: id, token } = await srv.enroll(cookie, 'helferle'));
    await beat(true);
  });
  afterEach(async () => {
    await srv.close();
  });

  const beat = (enabled?: boolean, version = '0.20.0') =>
    srv.request('POST', '/api/agent/heartbeat', { token, body: { agent_version: version, ...(enabled === undefined ? {} : { remote_commands: enabled }) } });
  const run = (body: Record<string, unknown> = {}, as = cookie) =>
    srv.request('POST', `/api/machines/${id}/shell`, { cookie: as, body: { command: 'claude --version', password: TEST_ADMIN.password, ...body } });
  const queued = () => srv.ctx.db.all(`SELECT * FROM agent_commands WHERE action = 'command.run'`).length;

  it('führt mit Passwort aus, zeigt die Ausgabe und protokolliert Start und Ende', async () => {
    const res = await run();
    expect(res.status).toBe(202);
    const cmdId = res.body.data.command_id;
    const polled = await srv.request('GET', '/api/agent/commands?wait=0', { token });
    expect(polled.body.data[0]).toMatchObject({ action: 'command.run', payload: { command: 'claude --version', timeout_seconds: 300 } });
    expect(JSON.stringify(polled.body)).not.toContain(TEST_ADMIN.password);
    await srv.request('POST', `/api/agent/commands/${cmdId}/result`, {
      token, body: { status: 'done', data: { exit_code: 0, signal: null, timed_out: false, truncated: false, output: '2.1.354', duration_ms: 12 } },
    });
    const one = await srv.request('GET', `/api/machines/${id}/shell/${cmdId}`, { cookie });
    expect(one.body.data).toMatchObject({ status: 'done', requested_by: TEST_ADMIN.email, result: { exit_code: 0, output: '2.1.354' } });
    const list = await srv.request('GET', `/api/machines/${id}/shell`, { cookie });
    expect(list.body.data[0].result.output).toBe('');
    const log = srv.ctx.db.all<{ action: string; result: string; detail_json: string }>(`SELECT action, result, detail_json FROM audit_log WHERE action LIKE 'machine.command.%' ORDER BY rowid`);
    expect(log.map((l) => `${l.action}:${l.result}`)).toEqual(['machine.command.run:success', 'machine.command.finish:success']);
    expect(log[0]!.detail_json).toContain('claude --version');
    expect(JSON.stringify(log)).not.toContain(TEST_ADMIN.password);
  });

  it('verlangt das richtige Passwort und sperrt nach mehreren Fehlversuchen', async () => {
    expect((await run({ password: undefined })).status).toBe(400);
    for (let i = 0; i < 5; i += 1) expect((await run({ password: 'falsch' })).status).toBe(403);
    expect((await run()).status).toBe(429); // auch das richtige Passwort wartet jetzt
    expect(queued()).toBe(0);
  });

  it('nur für Admins – auch nicht für den Besitzer der Maschine', async () => {
    await srv.request('POST', '/api/users', { cookie, body: { email: 'dev@devdeck.test', password: 'dev-pass-123456' } });
    const dev = await srv.login('dev@devdeck.test', 'dev-pass-123456');
    srv.ctx.db.run(`UPDATE machines SET owner_user_id = (SELECT id FROM users WHERE email = 'dev@devdeck.test')`);
    expect((await run({ password: 'dev-pass-123456' }, dev)).status).toBe(403);
    expect((await srv.request('GET', `/api/machines/${id}/shell`, { cookie: dev })).status).toBe(403);
    expect((await srv.request('POST', `/api/machines/${id}/shell`, { body: { command: 'ls', password: 'x' } })).status).toBe(401);
    expect(queued()).toBe(0);
  });

  it('lehnt nicht freigeschaltete, veraltete und offline Maschinen ab', async () => {
    await beat(false);
    expect((await run()).body.error.message).toContain('nicht für Befehle freigeschaltet');
    await beat(true);
    await beat(); // fehlt die Meldung (älterer Agent), gilt die Maschine als gesperrt
    expect((await run()).status).toBe(403);
    await beat(true, '0.19.7');
    expect((await run()).body.error.message).toContain('Agent aktualisieren');
    await beat(true);
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'offline'`);
    expect((await run()).status).toBeGreaterThanOrEqual(400);
    expect(queued()).toBe(0);
  });

  it('erlaubt nur einen Befehl gleichzeitig, prüft Grenzen und lässt Wartendes schnell verfallen', async () => {
    expect((await run({ command: 'x'.repeat(4001) })).status).toBe(400);
    expect((await run({ timeout_seconds: 1801 })).status).toBe(400);
    expect((await run({ timeout_seconds: 1.5 })).status).toBe(400);
    expect((await run()).status).toBe(202);
    expect((await run()).status).toBe(409);
    const c = srv.ctx.db.get<{ created_at: string; expires_at: string }>(`SELECT created_at, expires_at FROM agent_commands WHERE action = 'command.run'`)!;
    expect(Date.parse(c.expires_at) - Date.parse(c.created_at)).toBe(60_000);
  });
});
