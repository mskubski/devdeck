import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_AGENT_VERSION } from '@devdeck/shared';
import { runSecretDeliveryTick } from '../src/services/workspaceSecrets.js';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

const PASSWORD = 'person-pass-123456';

describe('Projekte und Secrets je Maschine (Server)', () => {
  let srv: TestServer;
  let admin: string;
  let projectId: string;
  let machineId: string;
  let token: string;

  const api = (method: string, url: string, body?: unknown, cookie = admin) => srv.request(method, `/api${url}`, { cookie, body });
  const agent = (url: string, body: unknown, as = token) => srv.request('POST', `/api/agent${url}`, { token: as, body });
  const add = (body: Record<string, unknown> = {}, cookie = admin) =>
    api('POST', `/machines/${machineId}/projects/${projectId}`, { secret_mode: 'env_credentials', ...body }, cookie);
  const commands = (action: string) =>
    srv.ctx.db.all<{ id: string; status: string; payload_json: string; expires_at: string }>('SELECT * FROM agent_commands WHERE action = ? ORDER BY rowid', action)
      .map((c) => ({ ...c, payload: JSON.parse(c.payload_json) as Record<string, unknown> }));
  const finishAll = () => srv.ctx.db.run(`UPDATE agent_commands SET status = 'done'`);

  async function secret(name: string, value: string, environment = 'development'): Promise<string> {
    const id = (await api('POST', `/projects/${projectId}/secrets`, { name, kind: 'env', environment })).body.data.id;
    await api('POST', `/projects/${projectId}/secrets/${id}/values`, { value });
    return id;
  }

  async function person(email: string, role: string): Promise<string> {
    const id = (await api('POST', '/users', { email, password: PASSWORD })).body.data.id;
    const now = new Date().toISOString();
    srv.ctx.db.run('INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)', projectId, id, role, now);
    // eigene Maschine, damit die Person sie benutzen darf
    srv.ctx.db.run('UPDATE machines SET owner_user_id = ? WHERE id = ?', id, machineId);
    return srv.login(email, PASSWORD);
  }

  beforeEach(async () => {
    srv = await startTestServer();
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await api('POST', '/projects', { name: 'Web App', repo_remote: 'https://github.com/acme/app.git', default_branch: 'main' })).body.data.id;
    ({ machineId, token } = await srv.enroll(admin, 'pc'));
    srv.ctx.db.run(`UPDATE machines SET agent_version = ?, agent_status = 'online', platform = 'linux', workspace_root = '/home/a/dev' WHERE id = ?`, CURRENT_AGENT_VERSION, machineId);
  });
  afterEach(() => srv.close());

  it('richtet ein Projekt ein und listet den Stand', async () => {
    await secret('API_KEY', 'dev-wert');
    const res = await add();
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ local_path: '/home/a/dev/web-app', waiting: false });
    expect(commands('workspace.provision')[0]!.payload).toMatchObject({ adopt: true, repo_remote: 'https://github.com/acme/app.git', branch: 'main', local_path: '/home/a/dev/web-app' });

    const list = (await api('GET', `/machines/${machineId}/projects`)).body.data;
    expect(list[0]).toMatchObject({ has_git_token: false, owner_has_access: true, secret_counts: { development: 1, production: 0 } });
    expect(list[0].workspaces[0]).toMatchObject({ secret_mode: 'env_credentials', secret_environment: 'development', git_access: false, setup: { status: 'queued' } });
    expect((await add()).status).toBe(409);
  });

  it('merkt Aufträge für eine ausgeschaltete Maschine sieben Tage vor', async () => {
    srv.ctx.db.run(`UPDATE machines SET agent_status = 'offline'`);
    expect((await add()).body.data.waiting).toBe(true);
    expect(Date.parse(commands('workspace.provision')[0]!.expires_at) - Date.now()).toBeGreaterThan(6 * 86_400_000);
  });

  it('weist ungeeignete Ordner, alte Agents und Maschinen ohne Projektzugriff ab', async () => {
    for (const local_path of ['/etc/x', '/home/a/dev', '/home/a/dev/../../b', 'relativ']) expect((await add({ local_path })).status, local_path).toBe(400);
    srv.ctx.db.run(`UPDATE machines SET agent_version = '0.23.1'`);
    expect((await add()).body.error.message).toContain('0.24.0');
    srv.ctx.db.run('UPDATE machines SET agent_version = ?', CURRENT_AGENT_VERSION);
    const other = (await api('POST', '/users', { email: 'fremd@devdeck.test', password: PASSWORD })).body.data.id;
    srv.ctx.db.run('UPDATE machines SET owner_user_id = ?', other);
    expect((await add()).status).toBe(400);
    const cookie = await srv.login('fremd@devdeck.test', PASSWORD);
    expect((await add({}, cookie)).status).toBe(403);
    expect(commands('workspace.provision')).toHaveLength(0);
  });

  it('Freigaben: Developer keine Secrets, Maintainer nur development, Produktion nur mit Passwort', async () => {
    const dev = await person('dev@devdeck.test', 'developer');
    expect((await add({}, dev)).status).toBe(403);
    expect((await add({ secret_mode: 'none', git_access: true }, dev)).status).toBe(403);
    expect((await add({ secret_mode: 'none' }, dev)).status).toBe(202);

    const maintainer = await person('main@devdeck.test', 'maintainer');
    expect((await add({ local_path: '/home/a/dev/m', secret_environment: 'production', password: PASSWORD }, maintainer)).status).toBe(403);
    expect((await add({ local_path: '/home/a/dev/m' }, maintainer)).status).toBe(202);

    const owner = await person('own@devdeck.test', 'owner');
    const prod = { local_path: '/home/a/dev/o', secret_environment: 'production' };
    expect((await add(prod, owner)).status).toBe(400);
    expect((await add({ ...prod, password: 'falsch' }, owner)).status).toBe(403);
    expect((await add({ ...prod, password: PASSWORD }, owner)).status).toBe(202);
    const log = JSON.stringify(srv.ctx.db.all('SELECT * FROM audit_log'));
    expect(log).toContain('workspace.secrets.approve');
    expect(log).not.toContain(PASSWORD);
  });

  it('die Maschine bekommt nur die freigegebene Umgebung, egal was sie anfragt', async () => {
    await secret('API_KEY', 'dev-wert');
    await secret('API_KEY', 'live-wert', 'production');
    const id = (await add()).body.data.workspace_id;
    const fetchFor = (body: object) => agent('/secrets/fetch', { workspace_id: id, environment: 'production', ...body });
    expect((await fetchFor({ purpose: 'files' })).body.data).toMatchObject({ mode: 'env_credentials', environment: 'development', env: { API_KEY: 'dev-wert' }, git: null });

    const settings = (body: object) => api('PUT', `/workspaces/${id}/secret-settings`, body);
    expect((await settings({ secret_mode: 'on_demand', secret_environment: 'production' })).status).toBe(400);
    expect((await settings({ secret_mode: 'on_demand', secret_environment: 'production', password: TEST_ADMIN.password })).status).toBe(200);
    expect((await fetchFor({ purpose: 'files' })).body.data.env).toEqual({});
    expect((await agent('/secrets/fetch', { local_path: '/home/a/dev/web-app/src', purpose: 'run' })).body.data.env).toEqual({ API_KEY: 'live-wert' });
    expect((await agent('/secrets/fetch', { local_path: '/home/a/dev/web-app-2', purpose: 'run' })).status).toBe(404);

    await settings({ secret_mode: 'none' });
    expect((await fetchFor({ purpose: 'run' })).status).toBe(403);
    expect((await fetchFor({})).body.data.env).toEqual({});
    const other = await srv.enroll(admin, 'anderer');
    expect((await agent('/secrets/fetch', { workspace_id: id, purpose: 'run' }, other.token)).status).toBe(403);
  });

  it('Freigaben wandern nicht auf eine andere Maschine mit', async () => {
    const id = (await add({ secret_environment: 'production', password: TEST_ADMIN.password })).body.data.workspace_id;
    const other = await srv.enroll(admin, 'anderer');
    expect((await api('PATCH', `/workspaces/${id}`, { machine_id: other.machineId })).status).toBe(200);
    expect(srv.ctx.db.get('SELECT secret_mode, secret_environment, git_access FROM workspaces WHERE id = ?', id)).toMatchObject({ secret_mode: null, secret_environment: 'development', git_access: 0 });
    expect(commands('env.refresh')[0]!.payload).toEqual({ local_path: '/home/a/dev/web-app', revoke: true });
  });

  it('Entfernen lässt die Maschine ihre Secret-Dateien löschen', async () => {
    const id = (await add()).body.data.workspace_id;
    const res = await api('DELETE', `/workspaces/${id}`, { confirm: true });
    expect(res.body.data.secrets_removal).toBe('queued');
    expect(commands('env.refresh')[0]).toMatchObject({ status: 'queued', payload: { revoke: true, local_path: '/home/a/dev/web-app' } });
  });

  it('verteilt geänderte Secrets von selbst und entzieht sie, wenn der Zugriff endet', async () => {
    const secretId = await secret('API_KEY', 'v1');
    const id = (await add()).body.data.workspace_id;
    const apply = async () => {
      finishAll();
      const { revision } = (await agent('/secrets/fetch', { workspace_id: id, purpose: 'files' })).body.data;
      await agent('/secrets/applied', { workspace_id: id, revision, state: { files: ['.env'], conflicts: [{ file: 'credentials.md', reason: 'eigene Datei' }], git: 'own' } });
    };
    const tick = () => runSecretDeliveryTick(srv.ctx);
    finishAll();
    expect(tick()).toBe(0); // noch nicht heruntergeladen
    srv.ctx.db.run('UPDATE workspaces SET last_sync_at = ?', new Date().toISOString());
    await apply();
    expect(tick()).toBe(0);
    expect((await api('GET', `/machines/${machineId}/projects`)).body.data[0].workspaces[0].secrets_state).toMatchObject({ files: ['.env'], git: 'own', conflicts: [{ file: 'credentials.md' }] });

    await api('POST', `/projects/${projectId}/secrets/${secretId}/values`, { value: 'v2' });
    expect(tick()).toBe(1);
    expect(tick()).toBe(0); // läuft schon
    srv.ctx.db.run(`UPDATE agent_commands SET status = 'failed'`);
    expect(tick()).toBe(0); // nach einem Fehler erst später wieder
    expect(runSecretDeliveryTick(srv.ctx, Date.now() + 16 * 60_000)).toBe(1);
    await apply();
    expect(tick()).toBe(0);

    // Besitzer der Maschine verliert den Zugriff
    const other = (await api('POST', '/users', { email: 'fremd@devdeck.test', password: PASSWORD })).body.data.id;
    srv.ctx.db.run('UPDATE machines SET owner_user_id = ?', other);
    expect(tick()).toBe(1);
    const revoke = commands('env.refresh').at(-1)!;
    expect(revoke.payload).toMatchObject({ revoke: true, workspace_id: id });
    await srv.request('GET', '/api/agent/commands?wait=0', { token });
    expect((await agent(`/commands/${revoke.id}/result`, { status: 'done', data: { files: [], conflicts: [], removed: ['.env'], git: null } })).status).toBe(200);
    expect(tick()).toBe(0);
    expect((await agent('/secrets/fetch', { workspace_id: id, purpose: 'files' })).status).toBe(403);
  });

  it('sagt, was fehlt, und versucht es nach dem Einschalten des Tokens von selbst noch einmal', async () => {
    await api('PATCH', `/projects/${projectId}`, { repo_remote: 'https://gitlab.com/acme/wawi.git' });
    const id = (await add()).body.data.workspace_id;
    expect(commands('workspace.provision')[0]!.payload.git_hint).toContain('GitLab-Konnektor');
    srv.ctx.db.run(`UPDATE agent_commands SET status = 'failed', error = 'GIT_UNREACHABLE'`);
    const secretId = await secret('GITLAB_TOKEN', 'glpat_test', 'production');
    await api('POST', `/projects/${projectId}/connectors`, { type: 'gitlab', name: 'GitLab', secret_id: secretId, config: { repo: 'acme/wawi' } });
    expect((await api('GET', `/machines/${machineId}/projects`)).body.data[0]).toMatchObject({ has_git_token: true, git_provider: 'gitlab' });
    const settings = { secret_mode: 'env_credentials', git_access: true };
    srv.ctx.db.run(`UPDATE machines SET agent_version = '0.24.0'`);
    expect((await api('PUT', `/workspaces/${id}/secret-settings`, settings)).body.error.message).toContain('0.24.1');
    srv.ctx.db.run('UPDATE machines SET agent_version = ?', CURRENT_AGENT_VERSION);
    expect((await api('PUT', `/workspaces/${id}/secret-settings`, settings)).body.data.setup_retry).toBe(true);
    const retry = commands('workspace.provision')[1]!.payload;
    expect(retry).toMatchObject({ git_repo_url: 'https://gitlab.com/acme/wawi.git' });
    expect(retry.git_hint).toBeUndefined();
  });

  it('gibt das GitHub-Token nur frei, wenn erlaubt, und nur für das Repository des Projekts', async () => {
    const secretId = await secret('GITHUB_TOKEN', 'ghp_test', 'production');
    await api('POST', `/projects/${projectId}/connectors`, { type: 'github', name: 'Repo', secret_id: secretId, config: { repo: 'acme/app' } });
    const id = (await add({ secret_mode: 'none' })).body.data.workspace_id;
    const credential = (body: object = {}, as = token) => agent('/git/credential', { workspace_id: id, protocol: 'https', host: 'github.com', path: 'acme/app.git', ...body }, as);
    expect((await credential()).status).toBe(403);
    await api('PUT', `/workspaces/${id}/secret-settings`, { secret_mode: 'none', git_access: true });
    expect((await credential()).body.data).toEqual({ username: 'x-access-token', password: 'ghp_test' });
    expect((await credential({ path: 'Acme/App.git/info/lfs' })).status).toBe(200);
    for (const bad of [{ path: 'acme/app2.git' }, { path: 'acme/other' }, { path: undefined }, { protocol: 'http' }, { host: 'github.com.evil.test' }]) {
      expect((await credential(bad)).status, JSON.stringify(bad)).toBe(403);
    }
    expect((await credential({}, (await srv.enroll(admin, 'anderer')).token)).status).toBe(403);
    await api('PATCH', `/projects/${projectId}`, { repo_remote: 'https://github.com/acme/neu.git' });
    expect((await credential()).status).toBe(403);

    // GitLab mit Untergruppe: eigener Host und Benutzername; der GitHub-Konnektor gilt dafür nicht
    await api('PATCH', `/projects/${projectId}`, { repo_remote: 'https://gitlab.com/acme.shop/apps/wawi.git' });
    expect((await credential({ host: 'gitlab.com', path: 'acme.shop/apps/wawi.git' })).status).toBe(403);
    const glSecret = await secret('GITLAB_TOKEN', 'glpat_test', 'production');
    const gl = await api('POST', `/projects/${projectId}/connectors`, { type: 'gitlab', name: 'GitLab', secret_id: glSecret, config: { repo: 'https://gitlab.com/acme.shop/apps/wawi.git' } });
    expect(gl.body.data.config).toEqual({ repo: 'acme.shop/apps/wawi' });
    expect((await credential({ host: 'gitlab.com', path: 'acme.shop/apps/wawi.git' })).body.data).toEqual({ username: 'oauth2', password: 'glpat_test' });
    expect((await credential({ host: 'github.com', path: 'acme.shop/apps/wawi.git' })).status).toBe(403);
    expect((await agent('/secrets/fetch', { workspace_id: id, purpose: 'files' })).body.data.git).toEqual({ repo_url: 'https://gitlab.com/acme.shop/apps/wawi.git' });
    const log = srv.ctx.db.all(`SELECT * FROM audit_log WHERE action = 'git.credential'`);
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain('ghp_test');
  });
});
