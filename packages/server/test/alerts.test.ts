import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_AGENT_VERSION } from '@devdeck/shared';
import { runAlertTick } from '../src/services/alerts/engine.js';
import { setSetting } from '../src/services/settings.js';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

const TOKEN = '123456789:AAabcdefghijklmnopqrstuvwxyz012345678';
const MIN = 60_000;

describe('Alarme', () => {
  let srv: TestServer;
  let cookie: string;
  let sent: Array<{ chat_id: string; text: string }>;
  let telegramStatus: number;
  let mails: Array<{ to: string; password: string | null; subject: string; text: string }>;
  const t0 = Date.now();
  const tick = (minutes: number) => runAlertTick(srv.ctx, new Date(t0 + minutes * MIN));
  const api = (method: string, path: string, body?: unknown) => srv.request(method, `/api/alerts${path}`, { cookie, body });
  const updateResult = (result: string, detail = 'npm ci fehlgeschlagen') => setSetting(srv.ctx.db, 'last_update', JSON.stringify({ result, detail }));
  const telegram = (extra: Record<string, unknown> = {}) => api('POST', '/channels', { type: 'telegram', name: 'Handy', credential: TOKEN, config: { chat_id: '42' }, ...extra });

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    // frische Testdatenbank: ohne System-Backup gäbe es dafür schon eine Warnung
    srv.ctx.db.run(`INSERT INTO backups (id, kind, status, target_path, created_at) VALUES ('b', 'system', 'success', '/x', ?)`, new Date(t0).toISOString());
    sent = [];
    mails = [];
    telegramStatus = 200;
    srv.ctx.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/').pop();
      if (telegramStatus !== 200) return new Response(JSON.stringify({ ok: false, description: `Unauthorized ${TOKEN}` }), { status: telegramStatus });
      if (method === 'getUpdates') {
        return new Response(JSON.stringify({ ok: true, result: [{ message: { chat: { id: 42, first_name: 'Test' } } }, { message: { chat: { id: 42, first_name: 'Test' } } }, { message: { chat: { id: -7, title: 'Gruppe' } } }] }));
      }
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true, result: {} }));
    }) as typeof fetch;
    srv.ctx.sendMail = async (config, password, mail) => void mails.push({ to: config.to, password, ...mail });
  });
  afterEach(() => srv.close());

  it('meldet einen Fehler einmal, erinnert täglich und gibt Entwarnung', async () => {
    expect((await telegram()).status).toBe(201);
    await api('PUT', '/settings', { base_url: 'http://192.0.2.10:8080/#/x' });
    updateResult('failed');
    await tick(0);
    expect(sent).toHaveLength(0); // kurze Aussetzer abwarten
    await tick(3);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.chat_id).toBe('42');
    expect(sent[0]!.text).toContain('Server-Update fehlgeschlagen');
    expect(sent[0]!.text).toContain('http://192.0.2.10:8080/#/system');
    await tick(4);
    await tick(60);
    expect(sent).toHaveLength(1);
    await tick(24 * 60 + 4);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain('besteht weiter');

    updateResult('success');
    await tick(24 * 60 + 5);
    expect(sent).toHaveLength(2);
    await tick(24 * 60 + 7);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.text).toContain('Behoben');
    await tick(24 * 60 + 9);
    expect(sent).toHaveLength(3);
    const state = (await api('GET', '')).body.data;
    expect(state.active).toHaveLength(0);
    expect(state.history).toHaveLength(1);
  });

  it('beachtet die Mindeststufe je Kanal und versucht es nach einem Zustellfehler erneut', async () => {
    await telegram({ min_severity: 'error' });
    await api('POST', '/channels', { type: 'email', name: 'Mail', credential: 'geheim', config: { host: 'smtp.example.org', port: 587, security: 'starttls', user: 'u', from: 'a@example.org', to: 'b@example.org; c@example.org' } });
    const { machineId } = await srv.enroll(cookie, 'laptop');
    srv.ctx.db.run(`UPDATE machines SET patches_json = ? WHERE id = ?`, JSON.stringify({ total: 3, security: 2, critical: 0 }), machineId);
    await tick(0);
    await tick(3);
    expect(sent).toHaveLength(0);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'b@example.org, c@example.org', password: 'geheim' });

    telegramStatus = 401;
    updateResult('failed');
    await tick(4);
    await tick(7);
    let channel = (await api('GET', '')).body.data.channels[0];
    expect(channel.last_error).toContain('Bot-Token prüfen');
    expect(channel.last_error).not.toContain(TOKEN);
    telegramStatus = 200;
    await tick(8); // Pause nach dem Fehler
    expect(sent).toHaveLength(0);
    await tick(13);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).not.toContain('Sicherheitsupdates');
    channel = (await api('GET', '')).body.data.channels[0];
    expect(channel.last_error).toBeNull();
  });

  it('meldet Maschinen nur bei eingeschalteter Überwachung als offline', async () => {
    await telegram();
    const server = await srv.enroll(cookie, 'server');
    const pc = await srv.enroll(cookie, 'pc');
    srv.ctx.db.run(`UPDATE machines SET platform = 'win32' WHERE id = ?`, pc.machineId);
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'offline', last_seen_at = ?`, new Date(t0 - 3 * MIN).toISOString());
    await tick(0);
    expect((await api('GET', '')).body.data.active).toHaveLength(0);
    await tick(3);
    let active = (await api('GET', '')).body.data.active;
    expect(active.map((e: { key: string }) => e.key)).toEqual([`machine:${server.machineId}`]);
    expect((await api('PATCH', `/machines/${pc.machineId}`, { alert_offline: true })).status).toBe(200);
    expect((await api('PATCH', `/machines/${server.machineId}`, { alert_offline: false })).status).toBe(200);
    await tick(6);
    active = (await api('GET', '')).body.data.active;
    expect(active.map((e: { key: string }) => e.key)).toEqual([`machine:${pc.machineId}`]);
  });

  it('gibt keine Entwarnung, solange der Zustand eines Monitors unbekannt ist', async () => {
    await telegram();
    const now = new Date(t0).toISOString();
    srv.ctx.db.run(
      `INSERT INTO monitors (id, project_id, name, kind, environment, config_json, interval_seconds, enabled, severity_cap, allow_private, status, created_at, updated_at)
       VALUES ('m1', NULL, 'Website', 'http', 'prod', '{}', 60, 1, 'error', 0, 'error', ?, ?)`, now, now);
    await tick(0);
    await tick(3);
    expect(sent).toHaveLength(1);
    srv.ctx.db.run(`UPDATE monitors SET status = 'unknown' WHERE id = 'm1'`);
    await tick(6);
    await tick(10);
    expect(sent).toHaveLength(1);
    srv.ctx.db.run(`UPDATE monitors SET status = 'ok' WHERE id = 'm1'`);
    await tick(13);
    expect(sent).toHaveLength(2);
  });

  it('gibt Zugangsdaten nie heraus und schickt das SMTP-Passwort nicht an einen geänderten Server', async () => {
    await telegram();
    const mail = await api('POST', '/channels', { type: 'email', name: 'Mail', credential: 'geheim-123', config: { host: 'smtp.example.org', port: 465, security: 'ssl', user: 'u', from: 'a@example.org', to: 'b@example.org' } });
    const all = JSON.stringify((await api('GET', '')).body);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain('geheim-123');
    const id = mail.body.data.id;
    const moved = { host: 'evil.example.org', port: 465, security: 'ssl', user: 'u', from: 'a@example.org', to: 'b@example.org' };
    expect((await api('PATCH', `/channels/${id}`, { config: moved })).status).toBe(400);
    expect((await api('PATCH', `/channels/${id}`, { config: moved, credential: 'neu' })).status).toBe(200);
    expect((await api('POST', `/channels/${id}/test`)).status).toBe(200);
    expect(mails[0]!.password).toBe('neu');
    expect((await api('DELETE', `/channels/${id}`)).status).toBe(428);
    expect((await api('DELETE', `/channels/${id}`, { confirm: true })).status).toBe(200);
  });

  it('verschickt E-Mails wirklich per SMTP und verweigert STARTTLS-Server ohne Verschlüsselung', async () => {
    srv.ctx.sendMail = undefined;
    let received = '';
    const smtp = net.createServer((s) => {
      let data = false;
      s.write('220 test ESMTP\r\n');
      s.on('error', () => undefined);
      s.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split('\r\n')) {
          if (data) {
            if (line === '.') { data = false; s.write('250 ok\r\n'); } else received += `${line}\n`;
          } else if (/^EHLO/i.test(line)) s.write('250 test\r\n');
          else if (/^DATA/i.test(line)) { data = true; s.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
          else if (line) s.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const config = { host: '127.0.0.1', port: (smtp.address() as net.AddressInfo).port, user: '', from: 'a@example.org', to: 'b@example.org' };
    try {
      const open = (await api('POST', '/channels', { type: 'email', name: 'Mail', config: { ...config, security: 'none' } })).body.data;
      expect((await api('POST', `/channels/${open.id}/test`)).status).toBe(200);
      expect(received).toContain('To: b@example.org');
      const tls = (await api('POST', '/channels', { type: 'email', name: 'Mail', config: { ...config, security: 'starttls' } })).body.data;
      const refused = await api('POST', `/channels/${tls.id}/test`);
      expect(refused.status).toBe(400);
      expect(refused.body.error!.message).toContain('E-Mail-Versand fehlgeschlagen');
    } finally {
      smtp.close();
    }
  });

  it('findet Chats, prüft Eingaben und ist nur für Admins', async () => {
    expect((await api('POST', '/telegram-chats', { credential: TOKEN })).body.data).toEqual([{ id: '42', name: 'Test' }, { id: '-7', name: 'Gruppe' }]);
    expect((await telegram({ credential: 'falsch' })).status).toBe(400);
    expect((await telegram({ config: { chat_id: 'x y' } })).status).toBe(400);
    await srv.request('POST', '/api/users', { cookie, body: { email: 'dev@devdeck.test', password: 'pass-12345678', system_role: 'developer' } });
    const dev = await srv.login('dev@devdeck.test', 'pass-12345678');
    expect((await srv.request('GET', '/api/alerts', { cookie: dev })).status).toBe(403);
    expect((await srv.request('GET', '/api/alerts')).status).toBe(401);
  });

  it('gibt die Wächter-Zugangsdaten nur der gewählten Maschine, und nur bei Bedarf', async () => {
    const channel = (await telegram()).body.data;
    const watcher = await srv.enroll(cookie, 'nas');
    const other = await srv.enroll(cookie, 'other');
    const beat = async (token: string, revision: string | null = null, version = CURRENT_AGENT_VERSION) =>
      (await srv.request('POST', '/api/agent/heartbeat', { token, body: { agent_version: version, platform: 'linux', watchdog_revision: revision } })).body.data.watchdog;
    expect((await api('PUT', '/watchdog', { enabled: true, machine_id: watcher.machineId, channel_id: channel.id })).status).toBe(400); // Agent 0.1.0
    await beat(watcher.token);
    expect((await api('PUT', '/watchdog', { enabled: true, machine_id: watcher.machineId, channel_id: channel.id, minutes: 5 })).body.data.active).toBe(false);

    const config = await beat(watcher.token);
    expect(config).toMatchObject({ bot_token: TOKEN, chat_id: '42', minutes: 5 });
    expect(await beat(other.token)).toBeNull();
    expect(await beat(watcher.token, null, '0.20.2')).toBeUndefined();
    expect(await beat(watcher.token, config.revision)).toEqual({ revision: config.revision });
    expect((await api('GET', '')).body.data.watchdog.active).toBe(true);
    expect((await api('DELETE', `/channels/${channel.id}`, { confirm: true })).status).toBe(409);

    // Wächter offline → Warnung
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'offline', last_seen_at = ?, alert_offline = 0 WHERE id = ?`, new Date(t0 - 60 * MIN).toISOString(), watcher.machineId);
    await tick(0);
    expect((await api('GET', '')).body.data.active.map((e: { key: string }) => e.key)).toEqual(['watchdog']);

    await api('PUT', '/watchdog', { enabled: false });
    expect(await beat(watcher.token, config.revision)).toBeNull();
  });
});
