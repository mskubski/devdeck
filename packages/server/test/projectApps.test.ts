import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { compareVersions, pickVersions, type ReleaseRow } from '../src/services/projectApps.js';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Apps (Versionen, Builds, Status)', () => {
  let srv: TestServer;
  let admin: string;
  let projectA: string;
  let projectB: string;
  let maintB: string;
  let viewerA: string;
  let calls: Array<{ url: string; method: string }>;

  async function user(email: string, role: string, project: string): Promise<string> {
    expect((await srv.request('POST', '/api/users', { cookie: admin, body: { email, password: 'pass-12345678', system_role: 'developer' } })).status).toBe(201);
    expect((await srv.request('POST', `/api/projects/${project}/members`, { cookie: admin, body: { email, role } })).status).toBe(201);
    return srv.login(email, 'pass-12345678');
  }
  const createApp = (cookie: string, project: string, body: Record<string, unknown> = {}) =>
    srv.request('POST', `/api/projects/${project}/apps`, { cookie, body: { platform: 'android', name: 'Meine App', bundle_id: 'de.test.app', ...body } });

  beforeEach(async () => {
    srv = await startTestServer();
    calls = [];
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectA = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'A' } })).body.data.id;
    projectB = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'B' } })).body.data.id;
    maintB = await user('mb@devdeck.test', 'maintainer', projectB);
    viewerA = await user('va@devdeck.test', 'viewer', projectA);
  });
  afterEach(async () => {
    await srv.close();
  });

  it('Versionsvergleich und aktuelle/neueste Version', () => {
    expect(compareVersions('1.10.0', '1.9.2')).toBeGreaterThan(0);
    expect(compareVersions('2.0', '2.0.0')).toBe(0);
    const row = (version: string, status: string, build = '1'): ReleaseRow =>
      ({ id: version + status, app_id: 'a', version, build_number: build, channel: 'production', status, rollout_percent: null, build_location: null, store_url: null, notes: null, changelog_entry_id: null, released_at: null, source: 'manual', external_id: null, created_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '' });
    const { current, latest } = pickVersions([row('1.2.0', 'released'), row('1.9.0', 'released'), row('1.10.0', 'review'), row('1.0.0', 'removed')]);
    expect(current?.version).toBe('1.9.0');
    expect(latest?.version).toBe('1.10.0');
    expect(pickVersions([row('1.0.0', 'development')]).current).toBeNull();
  });

  it('legt App und Versionen an, zeigt aktuelle Version in Projektliste und Dashboard', async () => {
    const app = await createApp(admin, projectA, { store_url: 'https://play.google.com/store/apps/details?id=de.test.app' });
    expect(app.status).toBe(201);
    const appId = app.body.data.id;
    const base = `/api/projects/${projectA}/apps/${appId}/releases`;
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1.0.0', build_number: '10', status: 'released', channel: 'production', build_location: 'https://example.com/b.aab' } })).status).toBe(201);
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1.1.0', build_number: '11', status: 'review', channel: 'production' } })).status).toBe(201);
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1.2.0', status: 'rollout', rollout_percent: 20 } })).status).toBe(201);

    const list = await srv.request('GET', `/api/projects/${projectA}/apps`, { cookie: viewerA });
    expect(list.status).toBe(200);
    expect(list.body.data[0].current.version).toBe('1.0.0');
    expect(list.body.data[0].latest.version).toBe('1.2.0');
    expect(list.body.data[0].releases).toHaveLength(3);

    const projects = await srv.request('GET', '/api/projects', { cookie: admin });
    const a = projects.body.data.find((p: { id: string }) => p.id === projectA);
    expect(a.apps[0]).toMatchObject({ platform: 'android', name: 'Meine App', current: { version: '1.0.0' } });
    const dash = await srv.request('GET', '/api/dashboard', { cookie: admin });
    expect(dash.body.data.projects.find((p: { id: string }) => p.id === projectA).apps[0].current.version).toBe('1.0.0');
  });

  it('Rechte: Viewer darf nur lesen, fremde Projekte sind abgeschottet, Eingaben werden geprüft', async () => {
    const appId = (await createApp(admin, projectA)).body.data.id;
    expect((await createApp(viewerA, projectA)).status).toBe(403);
    expect((await srv.request('GET', `/api/projects/${projectA}/apps`, { cookie: maintB })).status).toBe(403);
    // Maintainer von B kann die App aus A auch über seine eigene Projekt-URL nicht anfassen
    expect((await srv.request('PATCH', `/api/projects/${projectB}/apps/${appId}`, { cookie: maintB, body: { name: 'x' } })).status).toBe(404);
    expect((await srv.request('DELETE', `/api/projects/${projectB}/apps/${appId}`, { cookie: maintB, body: { confirm: true } })).status).toBe(404);
    expect((await srv.request('POST', `/api/projects/${projectB}/apps/${appId}/releases`, { cookie: maintB, body: { version: '1' } })).status).toBe(404);

    expect((await createApp(admin, projectA, { platform: 'windows' })).status).toBe(400);
    expect((await createApp(admin, projectA, { bundle_id: 'a b;c' })).status).toBe(400);
    expect((await createApp(admin, projectA, { store_url: 'javascript:alert(1)' })).status).toBe(400);
    const base = `/api/projects/${projectA}/apps/${appId}/releases`;
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1', status: 'kaputt' } })).status).toBe(400);
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1', rollout_percent: 150 } })).status).toBe(400);
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1', store_url: 'ftp://x' } })).status).toBe(400);
    expect((await srv.request('POST', base, { cookie: admin, body: { version: '1', changelog_entry_id: 'gibtsnicht' } })).status).toBe(404);
    expect((await srv.request('DELETE', `/api/projects/${projectA}/apps/${appId}`, { cookie: admin })).status).toBe(428); // ohne Bestätigung
  });

  it('Store-Abruf: Google Play (Service-Account) legt Releases an und aktualisiert sie, ohne Secrets preiszugeben', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const sa = JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: pem });
    const secretId = (await srv.request('POST', `/api/projects/${projectA}/secrets`, { cookie: admin, body: { name: 'PLAY_SA', kind: 'env', environment: 'production' } })).body.data.id;
    await srv.request('POST', `/api/projects/${projectA}/secrets/${secretId}/values`, { cookie: admin, body: { value: sa } });
    let fraction = 0.2;
    srv.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.startsWith('https://oauth2.googleapis.com/token')) return json(200, { access_token: 'tok' });
      if (url.endsWith('/edits') && init?.method === 'POST') return json(200, { id: 'e1' });
      if (url.endsWith('/edits/e1/tracks')) {
        return json(200, { tracks: [
          { track: 'production', releases: [{ name: '1.4.0', versionCodes: ['140'], status: 'inProgress', userFraction: fraction }, { name: '1.3.0', versionCodes: ['130'], status: 'completed' }] },
          { track: 'internal', releases: [{ name: '1.5.0', versionCodes: ['150'], status: 'completed' }] },
        ] });
      }
      if (url.endsWith('/edits/e1') && init?.method === 'DELETE') return json(204, {});
      return json(404, { error: { message: 'unerwartet' } });
    }) as typeof fetch;

    const app = await createApp(admin, projectA, { store_secret_id: secretId });
    expect(app.status).toBe(201);
    const sync = await srv.request('POST', `/api/projects/${projectA}/apps/${app.body.data.id}/sync`, { cookie: admin });
    expect(sync.status).toBe(200);
    expect(sync.body.data.ok).toBe(true);
    expect(sync.body.data.added).toBe(3);
    const d = sync.body.data.app;
    expect(d.current.version).toBe('1.3.0');
    expect(d.releases.find((r: { version: string }) => r.version === '1.4.0')).toMatchObject({ status: 'rollout', rollout_percent: 20, build_number: '140', source: 'store' });
    expect(d.releases.find((r: { version: string }) => r.version === '1.5.0')).toMatchObject({ status: 'internal', channel: 'internal' });
    expect(d.store.last_ok).toBe(true);
    expect(JSON.stringify(sync.body)).not.toContain('PRIVATE KEY');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true); // Edit wurde wieder verworfen

    fraction = 0.5; // erneuter Abruf aktualisiert statt zu duplizieren
    const again = await srv.request('POST', `/api/projects/${projectA}/apps/${app.body.data.id}/sync`, { cookie: admin });
    expect(again.body.data.added).toBe(0);
    expect(again.body.data.app.releases).toHaveLength(3);
    expect(again.body.data.app.releases.find((r: { version: string }) => r.version === '1.4.0').rollout_percent).toBe(50);
  });

  it('Store-Abruf: App Store Connect liefert Versionen und TestFlight-Builds; Fehler werden gemeldet statt zu crashen', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const secretId = (await srv.request('POST', `/api/projects/${projectA}/secrets`, { cookie: admin, body: { name: 'ASC_KEY', kind: 'env', environment: 'production' } })).body.data.id;
    await srv.request('POST', `/api/projects/${projectA}/secrets/${secretId}/values`, { cookie: admin, body: { value: pem } });
    let fail = false;
    srv.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      expect(auth.startsWith('Bearer ')).toBe(true);
      if (fail) return json(401, { errors: [{ detail: 'abgelehnt' }] });
      if (url.includes('/v1/apps?')) return json(200, { data: [{ id: '777' }] });
      if (url.includes('/appStoreVersions')) return json(200, { data: [{ id: 'v1', attributes: { versionString: '2.0.0', appStoreState: 'READY_FOR_SALE', createdDate: '2026-05-01T00:00:00Z' } }, { id: 'v2', attributes: { versionString: '2.1.0', appStoreState: 'IN_REVIEW' } }] });
      if (url.includes('/v1/builds')) return json(200, { data: [{ id: 'b1', attributes: { version: '55', processingState: 'VALID', uploadedDate: '2026-06-01T00:00:00Z' }, relationships: { preReleaseVersion: { data: { id: 'p1' } } } }], included: [{ id: 'p1', type: 'preReleaseVersions', attributes: { version: '2.1.0' } }] });
      return json(404, {});
    }) as typeof fetch;

    const app = await createApp(admin, projectA, { platform: 'ios', bundle_id: 'de.test.ios', store_secret_id: secretId, issuer_id: 'issuer-1', key_id: 'KEY1234567' });
    const sync = await srv.request('POST', `/api/projects/${projectA}/apps/${app.body.data.id}/sync`, { cookie: admin });
    expect(sync.body.data.ok).toBe(true);
    const d = sync.body.data.app;
    expect(d.current).toMatchObject({ version: '2.0.0', status: 'released' });
    expect(d.latest.version).toBe('2.1.0');
    expect(d.releases.find((r: { build_number: string | null }) => r.build_number === '55')).toMatchObject({ version: '2.1.0', channel: 'testflight', status: 'beta' });
    expect(calls.every((c) => c.url.startsWith('https://api.appstoreconnect.apple.com/'))).toBe(true);

    fail = true;
    const bad = await srv.request('POST', `/api/projects/${projectA}/apps/${app.body.data.id}/sync`, { cookie: admin });
    expect(bad.status).toBe(200);
    expect(bad.body.data.ok).toBe(false);
    expect(bad.body.data.message).toContain('401');
    expect(bad.body.data.app.store.last_ok).toBe(false);
  });

  it('Sync ohne Store-Zugang wird abgelehnt; abgelehnte Version erscheint im Dashboard unter „Braucht Aufmerksamkeit“', async () => {
    const appId = (await createApp(admin, projectA)).body.data.id;
    expect((await srv.request('POST', `/api/projects/${projectA}/apps/${appId}/sync`, { cookie: admin })).status).toBe(400);
    await srv.request('POST', `/api/projects/${projectA}/apps/${appId}/releases`, { cookie: admin, body: { version: '3.0.0', status: 'rejected' } });
    const dash = await srv.request('GET', '/api/dashboard', { cookie: admin });
    expect(dash.body.data.attention.some((a: { kind: string; title: string }) => a.kind === 'app' && a.title.includes('3.0.0'))).toBe(true);
  });
});
