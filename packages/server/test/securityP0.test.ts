import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { sanitizeGit } from '../src/routes/agent.js';
import { getMonitor, httpCheck } from '../src/services/monitoring.js';

/** Regressionstests für das Code-Audit (P0): Rechteausweitung zwischen Projekten, Absturz per Cookie, XSS-Daten. */
describe('Sicherheit P0', () => {
  let srv: TestServer;
  let admin: string;
  let projectA: string;
  let projectB: string;
  let maint: string; // Cookie: Maintainer von A (kein Admin)
  let maintId: string;

  async function newUser(email: string): Promise<{ cookie: string; id: string }> {
    const res = await srv.request('POST', '/api/users', { cookie: admin, body: { email, password: 'pass-12345678', system_role: 'developer' } });
    expect(res.status).toBe(201);
    return { cookie: await srv.login(email, 'pass-12345678'), id: res.body.data.id };
  }
  const addMember = (project: string, email: string, role: string) =>
    srv.request('POST', `/api/projects/${project}/members`, { cookie: admin, body: { email, role } });

  beforeEach(async () => {
    srv = await startTestServer();
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectA = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt A' } })).body.data.id;
    projectB = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt B' } })).body.data.id;
    const m = await newUser('maint@devdeck.test');
    maint = m.cookie;
    maintId = m.id;
    expect((await addMember(projectA, 'maint@devdeck.test', 'maintainer')).status).toBe(201);
  });
  afterEach(async () => {
    await srv.close();
  });

  it('ein kaputtes Cookie führt zu 401 statt 500 und beendet den Server beim WebSocket-Upgrade nicht', async () => {
    const rest = await srv.request('GET', '/api/projects', { headers: { Cookie: 'dd_session=%E0%A4%A' } });
    expect(rest.status).toBe(401);

    const port = new URL(srv.base).port;
    const answer = await new Promise<string>((resolve) => {
      const sock = net.connect(Number(port), '127.0.0.1', () => {
        sock.write(
          'GET /api/machines/x/remote/00000000-0000-0000-0000-000000000000/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: dd_session=%E0%A4%A\r\n\r\n',
        );
      });
      let data = '';
      sock.on('data', (d) => (data += d.toString()));
      sock.on('close', () => resolve(data));
      sock.on('error', () => resolve(data));
      setTimeout(() => {
        sock.destroy();
        resolve(data);
      }, 3000);
    });
    expect(answer).toContain('401');
    expect((await srv.request('GET', '/api/health')).status).toBe(200); // Server läuft weiter
  });

  describe('Vault ist an das Projekt in der URL gebunden', () => {
    let secretB: string;
    beforeEach(async () => {
      const created = await srv.request('POST', `/api/projects/${projectB}/secrets`, { cookie: admin, body: { name: 'B_KEY', kind: 'env', environment: 'production' } });
      expect(created.status).toBe(201);
      secretB = created.body.data.id;
      expect((await srv.request('POST', `/api/projects/${projectB}/secrets/${secretB}/values`, { cookie: admin, body: { value: 'geheim-von-b' } })).status).toBe(200);
    });

    it('ein Maintainer von A kann Secrets von B weder lesen, ändern noch löschen', async () => {
      const base = `/api/projects/${projectA}/secrets/${secretB}`;
      expect((await srv.request('GET', `${base}/values`, { cookie: maint })).status).toBe(404);
      expect((await srv.request('GET', base, { cookie: maint })).status).toBe(404);
      expect((await srv.request('POST', `${base}/values`, { cookie: maint, body: { value: 'überschrieben' } })).status).toBe(404);
      expect((await srv.request('PATCH', base, { cookie: maint, body: { description: 'x' } })).status).toBe(404);
      expect((await srv.request('GET', `${base}/grants`, { cookie: maint })).status).toBe(404);
      expect((await srv.request('POST', `${base}/grants`, { cookie: maint, body: { subject_type: 'user', subject_id: maintId, capability: 'secret.reveal' } })).status).toBe(404);
      expect((await srv.request('GET', `${base}/targets`, { cookie: maint })).status).toBe(404);
      expect((await srv.request('DELETE', base, { cookie: maint })).status).toBe(404);
      // unverändert vorhanden
      const reveal = await srv.request('GET', `/api/projects/${projectB}/secrets/${secretB}/values`, { cookie: admin });
      expect(reveal.status).toBe(200);
      expect(reveal.body.data.value).toBe('geheim-von-b');
    });

    it('Grants anderer Secrets lassen sich nicht über ein fremdes Secret löschen', async () => {
      const own = (await srv.request('POST', `/api/projects/${projectA}/secrets`, { cookie: admin, body: { name: 'A_KEY', kind: 'env', environment: 'production' } })).body.data.id;
      const grant = await srv.request('POST', `/api/projects/${projectB}/secrets/${secretB}/grants`, { cookie: admin, body: { subject_type: 'user', subject_id: maintId, capability: 'secret.use' } });
      expect(grant.status).toBe(201);
      await srv.request('DELETE', `/api/projects/${projectA}/secrets/${own}/grants/${grant.body.data.id}`, { cookie: maint });
      const still = await srv.request('GET', `/api/projects/${projectB}/secrets/${secretB}/grants`, { cookie: admin });
      expect(still.body.data.some((g: any) => g.id === grant.body.data.id)).toBe(true);
    });

    it('im eigenen Projekt funktioniert alles weiter', async () => {
      const mine = await srv.request('POST', `/api/projects/${projectA}/secrets`, { cookie: maint, body: { name: 'A_OWN', kind: 'env', environment: 'production' } });
      expect(mine.status).toBe(201);
      const set = await srv.request('POST', `/api/projects/${projectA}/secrets/${mine.body.data.id}/values`, { cookie: maint, body: { value: 'wert' } });
      expect(set.status).toBe(200);
      const reveal = await srv.request('GET', `/api/projects/${projectA}/secrets/${mine.body.data.id}/values`, { cookie: maint });
      expect(reveal.body.data.value).toBe('wert');
    });
  });

  describe('Maschinen gehören dem Besitzer', () => {
    /** Maschine über einen projektbezogenen Enrollment-Token einschreiben (nur Owner/Maintainer dürfen das). */
    async function enrollIn(cookie: string, project: string, name: string): Promise<string> {
      const tok = await srv.request('POST', '/api/machines/enrollment-tokens', { cookie, body: { ttl_minutes: 10, project_id: project } });
      expect(tok.status).toBe(201);
      const res = await srv.request('POST', '/api/agent/enroll', { body: { enrollment_token: tok.body.data.token, name, platform: 'linux', agent_version: '0.1.0' } });
      expect(res.status).toBe(201);
      return res.body.data.machine_id;
    }

    it('Workspaces lassen sich nur auf eigenen Maschinen oder Maschinen von Projektmitgliedern anlegen', async () => {
      const other = await newUser('other@devdeck.test');
      expect((await addMember(projectB, 'other@devdeck.test', 'maintainer')).status).toBe(201); // nur in B, nicht in A
      const foreign = await enrollIn(other.cookie, projectB, 'Fremde Maschine');
      const own = await enrollIn(maint, projectA, 'Eigene Maschine');

      const body = (machine_id: string, local_path: string) => ({ local_path, machine_id, repo_remote: 'https://example.com/p.git', branch: 'main' });
      const denied = await srv.request('POST', `/api/projects/${projectA}/workspaces`, { cookie: maint, body: body(foreign, '/home/x/Development/a') });
      expect(denied.status).toBe(404);
      const ok = await srv.request('POST', `/api/projects/${projectA}/workspaces`, { cookie: maint, body: body(own, '/home/x/Development/a') });
      expect(ok.status).toBe(201);

      // PATCH auf eine fremde Maschine umbiegen geht ebenfalls nicht
      const moved = await srv.request('PATCH', `/api/workspaces/${ok.body.data.id}`, { cookie: maint, body: { machine_id: foreign } });
      expect(moved.status).toBe(404);

      // Sobald der Besitzer Mitglied des Projekts ist, darf das Projekt die Maschine verwenden
      expect((await addMember(projectA, 'other@devdeck.test', 'developer')).status).toBe(201);
      const nowOk = await srv.request('POST', `/api/projects/${projectA}/workspaces`, { cookie: maint, body: body(foreign, '/home/x/Development/b') });
      expect(nowOk.status).toBe(201);
    });
  });

  describe('Rollenhierarchie bei Mitgliedern', () => {
    it('ein Maintainer kann keinen Owner ernennen oder entfernen', async () => {
      await newUser('komplize@devdeck.test');
      const asOwner = await srv.request('POST', `/api/projects/${projectA}/members`, { cookie: maint, body: { email: 'komplize@devdeck.test', role: 'owner' } });
      expect(asOwner.status).toBe(403);
      const asDev = await srv.request('POST', `/api/projects/${projectA}/members`, { cookie: maint, body: { email: 'komplize@devdeck.test', role: 'developer' } });
      expect(asDev.status).toBe(201);

      // Zweiten Owner anlegen (durch Admin), damit der „letzter Owner“-Schutz nicht die Ursache ist
      await newUser('owner2@devdeck.test');
      expect((await addMember(projectA, 'owner2@devdeck.test', 'owner')).status).toBe(201);
      const members = (await srv.request('GET', `/api/projects/${projectA}/members`, { cookie: admin })).body.data as Array<{ user_id: string; role: string }>;
      const owner = members.find((m) => m.role === 'owner')!;
      const removed = await srv.request('DELETE', `/api/projects/${projectA}/members/${owner.user_id}`, { cookie: maint });
      expect(removed.status).toBe(403);
      // Admin darf weiterhin
      expect((await srv.request('DELETE', `/api/projects/${projectA}/members/${owner.user_id}`, { cookie: admin })).status).toBe(200);
    });
  });

  describe('Git-Zustand vom Agent wird bereinigt', () => {
    it('ahead/behind sind immer Zahlen, Text wird gekürzt, fremde Felder fallen weg', () => {
      const g = sanitizeGit({ branch: 'main', commit: 'a'.repeat(100), ahead: '0" autofocus onfocus="alert(1)', behind: { toString: 'x' }, files: ['a', 5, 'b'], evil: '<script>', message: 'm'.repeat(2000) })!;
      expect(g.ahead).toBe(0);
      expect(g.behind).toBe(0);
      expect(g.commit).toHaveLength(64);
      expect(g.files).toEqual(['a', 'b']);
      expect(g.dirty).toBe(true);
      expect(g.message).toHaveLength(500);
      expect(g).not.toHaveProperty('evil');
      expect(sanitizeGit({ ahead: 3, behind: '2' })).toMatchObject({ ahead: 3, behind: 2 });
      expect(sanitizeGit('x')).toBeNull();
      expect(sanitizeGit(null)).toBeNull();
    });

    it('der Status-Endpunkt speichert nur bereinigte Werte', async () => {
      const enrolled = await srv.enroll(admin, 'Git-Maschine');
      const ws = await srv.request('POST', `/api/projects/${projectA}/workspaces`, { cookie: admin, body: { local_path: '/home/m/Development/A', machine_id: enrolled.machineId } });
      expect(ws.status).toBe(201);
      const rep = await srv.request('POST', `/api/agent/workspaces/${ws.body.data.id}/status`, {
        token: enrolled.token,
        body: { git: { branch: 'main', commit: 'abc', ahead: '1" onfocus="x', behind: 2, files: [] }, readiness: { overall: 'READY', checks: [] } },
      });
      expect(rep.status).toBe(200);
      const list = await srv.request('GET', `/api/projects/${projectA}/workspaces`, { cookie: admin });
      const state = list.body.data[0].git_state;
      expect(state.ahead).toBe(0);
      expect(state.behind).toBe(2);
    });
  });

  describe('Secrets in Monitor-Headern brauchen secret.use', () => {
    const monitor = (secretName: string) => ({
      project_id: projectA,
      environment: 'prod',
      name: 'Mit Secret',
      kind: 'http',
      config: { url: 'https://93.184.216.34/', headers: [{ name: 'X-Key', secret: { name: secretName, environment: 'production' } }] },
    });

    it('verweigert unbekannte und ausdrücklich verbotene Secrets, erlaubt berechtigte', async () => {
      const sec = await srv.request('POST', `/api/projects/${projectA}/secrets`, { cookie: admin, body: { name: 'API_KEY', kind: 'env', environment: 'production' } });
      expect(sec.status).toBe(201);
      // Ein (noch) nicht vorhandenes Secret ist erlaubt; die Prüfung meldet es später als „fehlt im Vault“
      const unknown = await srv.request('POST', '/api/monitors', { cookie: maint, body: monitor('GIBT_ES_NICHT') });
      expect(unknown.status).toBe(201);

      const allowed = await srv.request('POST', '/api/monitors', { cookie: maint, body: monitor('API_KEY') });
      expect(allowed.status).toBe(201);

      srv.ctx.db.run(
        `INSERT INTO secret_grants (id, secret_id, subject_type, subject_id, capability, created_at, created_by) VALUES (?, ?, 'user', ?, 'deny:secret.use', ?, ?)`,
        'deny-1', sec.body.data.id, maintId, new Date().toISOString(), maintId,
      );
      const denied = await srv.request('POST', '/api/monitors', { cookie: maint, body: monitor('API_KEY') });
      expect(denied.status).toBe(403);
      // auch beim Ändern eines bestehenden Monitors
      const update = await srv.request('PATCH', `/api/monitors/${allowed.body.data.id}`, { cookie: maint, body: { config: monitor('API_KEY').config } });
      expect(update.status).toBe(403);

      // und zur Laufzeit: der bereits angelegte Monitor sendet das Secret nach dem Verbot nicht mehr
      let sent = false;
      const fetchImpl = (async () => {
        sent = true;
        return new Response('ok', { status: 200 });
      }) as unknown as typeof fetch;
      const row = getMonitor(srv.ctx, allowed.body.data.id)!;
      const res = await httpCheck(srv.ctx, row, JSON.parse(row.config_json), fetchImpl);
      expect(res.status).toBe('error');
      expect(res.message).toContain('darf von diesem Monitor nicht verwendet werden');
      expect(sent).toBe(false);
    });
  });
});
