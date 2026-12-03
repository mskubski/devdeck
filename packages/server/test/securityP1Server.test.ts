import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { assertPublicTarget, httpCheck, isPrivateAddress, setRetryDelayForTests } from '../src/services/monitoring.js';
import { sanitizedEnv } from '../src/services/selfUpdate.js';
import { loadConfig } from '../src/config.js';
import { plainHttpWarning } from '../src/index.js';

/** Regressionstests für das Code-Audit (P1, Serverteil): SSRF, Maschinenbindung, Update-Härtung, Cookie, Beenden. */
describe('Sicherheit P1 (Server)', () => {
  describe('SSRF: Adressklassifikation', () => {
    it('erkennt private/reservierte IPv4-Bereiche', () => {
      for (const ip of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '198.18.0.1', '198.19.255.255', '224.0.0.1', '255.255.255.255']) {
        expect(isPrivateAddress(ip), ip).toBe(true);
      }
      for (const ip of ['8.8.8.8', '93.184.216.34', '172.15.0.1', '172.32.0.1', '198.20.0.1', '100.63.0.1']) {
        expect(isPrivateAddress(ip), ip).toBe(false);
      }
    });

    it('erkennt IPv4-mapped IPv6 in jeder Schreibweise', () => {
      for (const ip of ['::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:172.16.0.1', '::ffff:ac10:1', '0:0:0:0:0:ffff:a00:1', '::ffff:c0a8:101', '::ffff:a9fe:a9fe', '::ffff:169.254.169.254', '[::ffff:7f00:1]', '::ffff:0:0']) {
        expect(isPrivateAddress(ip), ip).toBe(true);
      }
      expect(isPrivateAddress('::ffff:808:808')).toBe(false); // 8.8.8.8
      expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false);
    });

    it('erkennt weitere private IPv6-Bereiche (Loopback, ULA, Link-Local, NAT64, 6to4, Multicast)', () => {
      for (const ip of ['::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'febf::1', 'ff02::1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:db8::1', '::127.0.0.1', 'kein-ip']) {
        expect(isPrivateAddress(ip), ip).toBe(true);
      }
      expect(isPrivateAddress('2606:4700::1')).toBe(false);
      expect(isPrivateAddress('2002:808:808::1')).toBe(false);
    });

    it('lehnt localhost-Namen ab; Auflösungsfehler ist bei der Prüfung ein Fehler, beim Anlegen nicht', async () => {
      await expect(assertPublicTarget('localhost')).rejects.toThrow();
      await expect(assertPublicTarget('foo.localhost')).rejects.toThrow();
      await expect(assertPublicTarget('127.0.0.1')).rejects.toThrow();
      await expect(assertPublicTarget('nicht-aufloesbar.invalid', true)).rejects.toThrow();
      await expect(assertPublicTarget('nicht-aufloesbar.invalid', false)).resolves.toEqual([]);
    });
  });

  describe('SSRF: Weiterleitungen im HTTP-Monitor', () => {
    const mon = { project_id: null, allow_private: 0, details_json: null };
    const cfg = { url: 'http://93.184.216.34/', method: 'GET', expect: 'ok', timeout_ms: 2000, headers: [{ name: 'X-Test', value: 'geheim' }] };
    const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });
    beforeEach(() => setRetryDelayForTests(0));

    it('blockiert eine Weiterleitung auf die Cloud-Metadata-Adresse', async () => {
      let calls = 0;
      const f = (async () => {
        calls += 1;
        return redirect('http://169.254.169.254/latest/meta-data/');
      }) as unknown as typeof fetch;
      const r = await httpCheck({} as any, mon, cfg, f);
      expect(r.status).toBe('error');
      expect(r.message).toContain('Weiterleitung blockiert');
      expect(calls).toBe(1);
    });

    it('blockiert eine Weiterleitung auf IPv4-mapped IPv6-Loopback', async () => {
      const f = (async () => redirect('http://[::ffff:7f00:1]/')) as unknown as typeof fetch;
      const r = await httpCheck({} as any, mon, cfg, f);
      expect(r.status).toBe('error');
      expect(r.message).toContain('Weiterleitung blockiert');
    });

    it('folgt höchstens 5 Weiterleitungen', async () => {
      let calls = 0;
      const f = (async () => {
        calls += 1;
        return redirect(`http://93.184.216.${calls + 40}/`);
      }) as unknown as typeof fetch;
      const r = await httpCheck({} as any, mon, cfg, f);
      expect(r.status).toBe('error');
      expect(r.message).toContain('Zu viele Weiterleitungen');
      expect(calls).toBe(6);
    });

    it('schickt eigene Header nicht an einen anderen Ursprung, folgt aber erlaubten Weiterleitungen', async () => {
      const seen: Array<Record<string, string>> = [];
      const f = (async (_url: URL, init: RequestInit) => {
        seen.push(init.headers as Record<string, string>);
        expect(init.redirect).toBe('manual');
        return seen.length === 1 ? redirect('http://93.184.216.99/ziel') : new Response('ok', { status: 200 });
      }) as unknown as typeof fetch;
      const r = await httpCheck({} as any, mon, cfg, f);
      expect(r.status).toBe('ok');
      expect(seen[0]!['X-Test']).toBe('geheim');
      expect(seen[1]!['X-Test']).toBeUndefined();
    });

    it('meldet einen nicht auflösbaren Namen als Fehler (kein stilles Durchlassen)', async () => {
      let called = false;
      const f = (async () => {
        called = true;
        return new Response('ok');
      }) as unknown as typeof fetch;
      const r = await httpCheck({} as any, mon, { ...cfg, url: 'http://nicht-aufloesbar.invalid/' }, f);
      expect(r.status).toBe('error');
      expect(called).toBe(false);
    });
  });

  describe('Maschinenbindung, Backup-Pfade, Cookie', () => {
    let srv: TestServer;
    let admin: string;
    let project: string;
    let maint: string;

    async function newUser(email: string): Promise<{ cookie: string; id: string }> {
      const res = await srv.request('POST', '/api/users', { cookie: admin, body: { email, password: 'pass-12345678', system_role: 'developer' } });
      expect(res.status).toBe(201);
      return { cookie: await srv.login(email, 'pass-12345678'), id: res.body.data.id };
    }
    async function enrollIn(cookie: string, projectId: string, name: string): Promise<string> {
      const tok = await srv.request('POST', '/api/machines/enrollment-tokens', { cookie, body: { ttl_minutes: 10, project_id: projectId } });
      expect(tok.status).toBe(201);
      const res = await srv.request('POST', '/api/agent/enroll', { body: { enrollment_token: tok.body.data.token, name, platform: 'linux', agent_version: '0.19.0' } });
      expect(res.status).toBe(201);
      return res.body.data.machine_id;
    }

    beforeEach(async () => {
      srv = await startTestServer();
      admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
      project = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt A' } })).body.data.id;
      maint = (await newUser('maint@devdeck.test')).cookie;
      expect((await srv.request('POST', `/api/projects/${project}/members`, { cookie: admin, body: { email: 'maint@devdeck.test', role: 'maintainer' } })).status).toBe(201);
    });
    afterEach(async () => {
      await srv.close();
    });

    it('Monitore und Backup-Jobs lassen sich nicht an fremde Maschinen binden', async () => {
      const otherProject = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt B' } })).body.data.id;
      const other = await newUser('other@devdeck.test');
      expect((await srv.request('POST', `/api/projects/${otherProject}/members`, { cookie: admin, body: { email: 'other@devdeck.test', role: 'maintainer' } })).status).toBe(201);
      const foreign = await enrollIn(other.cookie, otherProject, 'Fremd');
      const own = await enrollIn(maint, project, 'Eigen');

      const mon = (machine_id: string) => srv.request('POST', '/api/monitors', { cookie: maint, body: { project_id: project, name: 'm', kind: 'machine', machine_id } });
      expect((await mon(foreign)).status).toBe(404);
      expect((await mon(own)).status).toBe(201);

      const job = (machine_id: string, name: string) =>
        srv.request('POST', `/api/projects/${project}/backup-jobs`, { cookie: maint, body: { name, machine_id, target_dir: '/backups/a', sources: [{ id: 'd', kind: 'sqlite', label: 'DB', config: { path: '/data/a.db' } }], schedule: { mode: 'off' } } });
      expect((await job(foreign, 'x')).status).toBe(404);
      const ok = await job(own, 'y');
      expect(ok.status).toBe(201);
      const moved = await srv.request('PATCH', `/api/projects/${project}/backup-jobs/${ok.body.data.id}`, { cookie: maint, body: { machine_id: foreign } });
      expect(moved.status).toBe(404);

      // Maschinenliste und Erkennung zeigen/verwenden fremde Maschinen nicht
      const list = await srv.request('GET', `/api/projects/${project}/backup-machines`, { cookie: maint });
      expect(list.body.data.map((m: any) => m.id)).toEqual([own]);
      expect((await srv.request('POST', `/api/projects/${project}/backup-jobs/detect`, { cookie: maint, body: { machine_id: foreign } })).status).toBe(404);

      // Admins dürfen überall
      expect((await srv.request('POST', '/api/monitors', { cookie: admin, body: { project_id: project, name: 'a', kind: 'machine', machine_id: foreign } })).status).toBe(201);
    });

    it('Backup-Quellen müssen in den Workspaces der Maschine liegen; Systemordner sind als Ziel verboten', async () => {
      const own = await enrollIn(maint, project, 'Eigen');
      const ws = await srv.request('POST', `/api/projects/${project}/workspaces`, { cookie: maint, body: { local_path: '/home/x/Development/a', machine_id: own, repo_remote: 'https://example.com/p.git', branch: 'main' } });
      expect(ws.status).toBe(201);
      const job = (path: string, target = '/backups/a') =>
        srv.request('POST', `/api/projects/${project}/backup-jobs`, { cookie: maint, body: { name: Math.random().toString(36), machine_id: own, target_dir: target, sources: [{ id: 'd', kind: 'files', label: 'F', config: { path } }], schedule: { mode: 'off' } } });
      expect((await job('/etc')).status).toBe(400);
      expect((await job('/home/x/.ssh')).status).toBe(400);
      expect((await job('/home/x/Development/a/../../.ssh')).status).toBe(400);
      expect((await job('/home/x/Development/a/data')).status).toBe(201);
      expect((await job('/home/x/Development/a/data', '/etc/cron.d')).status).toBe(400);
      expect((await job('/home/x/Development/a/data', '/home/x/.ssh/backups')).status).toBe(400);
    });

    it('setzt das Session-Cookie nur bei https (X-Forwarded-Proto mit Trust-Proxy) oder erzwungen auf Secure', async () => {
      const cookieOf = async (s: TestServer, headers: Record<string, string> = {}) => {
        const res = await s.request('POST', '/api/auth/login', { body: { email: TEST_ADMIN.email, password: TEST_ADMIN.password }, headers });
        return (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('dd_session='))!;
      };
      expect(await cookieOf(srv)).not.toMatch(/;\s*Secure/i);
      expect(await cookieOf(srv, { 'X-Forwarded-Proto': 'https' })).not.toMatch(/;\s*Secure/i); // ohne Trust-Proxy wird der Header ignoriert
      const proxied = await startTestServer({ DEVDECK_TRUST_PROXY: '1' });
      const forced = await startTestServer({ DEVDECK_SECURE_COOKIES: '1' });
      try {
        expect(await cookieOf(proxied, { 'X-Forwarded-Proto': 'https' })).toMatch(/;\s*Secure/i);
        expect(await cookieOf(proxied)).not.toMatch(/;\s*Secure/i);
        expect(await cookieOf(forced)).toMatch(/;\s*Secure/i);
      } finally {
        await proxied.close();
        await forced.close();
      }
    });
  });

  describe('Server-Update und Betrieb', () => {
    it('gibt Kindprozessen keine Secrets, Tokens oder DevDeck-Konfiguration mit', () => {
      const env = sanitizedEnv({
        PATH: '/usr/bin', HOME: '/home/x', DEVDECK_ADMIN_PASSWORD: 'pw', DEVDECK_VAULT_KEY: 'k', GITHUB_TOKEN: 't', NPM_TOKEN: 'n',
        AWS_SECRET_ACCESS_KEY: 's', DB_PASSWORD: 'p', OPENAI_API_KEY: 'o', SSH_AUTH_SOCK: '/tmp/agent',
      });
      expect(env.PATH).toBe('/usr/bin');
      expect(env.HOME).toBe('/home/x');
      expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent');
      expect(env.GIT_TERMINAL_PROMPT).toBe('0');
      for (const k of ['DEVDECK_ADMIN_PASSWORD', 'DEVDECK_VAULT_KEY', 'GITHUB_TOKEN', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'OPENAI_API_KEY']) {
        expect(env[k], k).toBeUndefined();
      }
    });

    it('signierte Updates sind nur per Opt-in Pflicht', () => {
      expect(loadConfig({}).requireSignedUpdates).toBe(false);
      expect(loadConfig({ DEVDECK_REQUIRE_SIGNED_UPDATES: '1' }).requireSignedUpdates).toBe(true);
    });

    it('warnt beim Lauschen im Netz ohne HTTPS-Hinweis', () => {
      expect(plainHttpWarning({ host: '127.0.0.1', trustProxy: false, secureCookies: false })).toBeNull();
      expect(plainHttpWarning({ host: '0.0.0.0', trustProxy: true, secureCookies: false })).toBeNull();
      expect(plainHttpWarning({ host: '0.0.0.0', trustProxy: false, secureCookies: true })).toBeNull();
      expect(plainHttpWarning({ host: '0.0.0.0', trustProxy: false, secureCookies: false })).toContain('WARNUNG');
    });
  });
});
