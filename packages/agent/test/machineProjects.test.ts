import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_AGENT_VERSION } from '@devdeck/shared';
import { getAction } from '../src/actions/index.js';
import '../src/actions/all.js';
import { ServerClient } from '../src/client.js';
import { activeConfigFile, type AgentConfig } from '../src/config.js';
import { credentialConfig, credentialHelper, ensureGitAccess, sameRepo } from '../src/gitAccess.js';
import { startLocalApi } from '../src/localApi.js';
import { applySecretFiles, isManagedSecretFile, managedSecretFilesIn } from '../src/secretFiles.js';
import { startTestServer, TEST_ADMIN, type TestServer } from '../../server/test/helpers.js';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function commitAll(dir: string): void {
  run(dir, 'add', '-A');
  run(dir, '-c', 'user.email=t@test.de', '-c', 'user.name=Test', 'commit', '-m', 'x');
}

describe('Secret-Dateien auf der Maschine', () => {
  let dir: string;
  const data = (env: Record<string, string>, mode: 'env' | 'env_credentials' | 'none' = 'env_credentials') => ({ mode, environment: 'development' as const, env, files: [] });
  const read = (name: string): string => fs.readFileSync(path.join(dir, name), 'utf8');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-secrets-'));
    run(dir, 'init', '-b', 'main');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('schreibt, erneuert und entfernt, ohne dass Git etwas davon sieht', async () => {
    expect((await applySecretFiles(dir, data({ A: 'eins' }))).files).toEqual(['.env', 'credentials.md']);
    expect(read('.env')).toBe('A=eins\n');
    expect(read('credentials.md')).toContain('A=eins');
    expect(run(dir, 'status', '--porcelain')).toBe('');
    expect(isManagedSecretFile(path.join(dir, 'credentials.md'))).toBe(true);
    expect(managedSecretFilesIn(dir).sort()).toEqual(['.env', 'credentials.md']);

    await applySecretFiles(dir, data({ A: 'zwei' }));
    expect(read('.env')).toBe('A=zwei\n');
    expect((await applySecretFiles(dir, data({ A: 'zwei' }, 'env'))).removed).toEqual(['credentials.md']);
    expect((await applySecretFiles(dir, null)).removed).toEqual(['.env']);
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false);
  });

  it('lässt eigene und geänderte Dateien stehen, bis man das Ersetzen bestätigt', async () => {
    fs.writeFileSync(path.join(dir, '.env'), 'MEINS=1\n');
    const first = await applySecretFiles(dir, data({ A: 'eins' }));
    expect(first.files).toEqual(['credentials.md']);
    expect(first.conflicts).toMatchObject([{ file: '.env' }]);
    fs.appendFileSync(path.join(dir, 'credentials.md'), 'Notiz');
    expect((await applySecretFiles(dir, data({ A: 'zwei' }))).conflicts).toHaveLength(2);
    // entzogen: Geändertes bleibt liegen und wird gemeldet
    const revoked = await applySecretFiles(dir, null);
    expect(revoked).toMatchObject({ removed: [], conflicts: [{ file: 'credentials.md' }] });
    expect(read('.env')).toBe('MEINS=1\n');
    expect((await applySecretFiles(dir, data({ A: 'drei' }), { overwrite: true })).files).toEqual(['.env', 'credentials.md']);
    expect(read('.env')).toBe('A=drei\n');
  });

  it('schreibt nie in versionierte Dateien, auch nicht mit Ersetzen', async () => {
    fs.writeFileSync(path.join(dir, '.env'), 'ALT=1\n');
    fs.writeFileSync(path.join(dir, 'CREDENTIALS.md'), 'eigene Notizen');
    run(dir, 'add', '-f', '.env');
    commitAll(dir);
    const res = await applySecretFiles(dir, data({ A: 'eins' }), { overwrite: true });
    expect(res.files).toEqual([]);
    expect(res.conflicts.map((c) => c.file)).toEqual(['.env', 'credentials.md']);
    expect(read('.env')).toBe('ALT=1\n');
    expect(run(dir, 'status', '--porcelain')).toBe('');
  });

  it('verweigert Dateien, die das Projekt ausdrücklich für Git freigibt', async () => {
    fs.writeFileSync(path.join(dir, '.gitignore'), '!.env\n');
    const res = await applySecretFiles(dir, data({ A: 'eins' }, 'env'));
    expect(res).toMatchObject({ files: [], conflicts: [{ file: '.env' }] });
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false);
  });

  it('nur der eigene Benutzer kann sie lesen', async () => {
    await applySecretFiles(dir, data({ A: 'eins' }, 'env'));
    const file = path.join(dir, '.env');
    if (process.platform === 'win32') {
      const acl = execFileSync('icacls', [file], { encoding: 'utf8' });
      expect(acl).not.toContain('(I)'); // nichts geerbt
      expect(acl.match(/:\(F\)/g)).toHaveLength(3);
    } else {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
  });
});

describe('Projekt auf eine Maschine laden (Agent + Server)', () => {
  let srv: TestServer;
  let cookie: string;
  let root: string;
  let bare: string;
  let config: AgentConfig;
  let projectId: string;

  const api = (method: string, url: string, body?: unknown) => srv.request(method, `/api${url}`, { cookie, body });
  const add = async (body: object = {}) => (await api('POST', `/machines/${config.machineId}/projects/${projectId}`, { secret_mode: 'env_credentials', ...body })).body.data;
  /** Nächsten Auftrag so ausführen, wie es der Agent tut. */
  const work = async (): Promise<Record<string, any>> => {
    const client = new ServerClient(config);
    const polled = await srv.request('GET', '/api/agent/commands?wait=0', { token: config.machineToken! });
    const cmd = polled.body.data[0];
    try {
      const data = await getAction(cmd.action)!({ client, config, payload: cmd.payload });
      await srv.request('POST', `/api/agent/commands/${cmd.id}/result`, { token: config.machineToken!, body: { status: 'done', data } });
      return data as Record<string, any>;
    } catch (err) {
      await srv.request('POST', `/api/agent/commands/${cmd.id}/result`, { token: config.machineToken!, body: { status: 'failed', error: String(err) } });
      throw err;
    }
  };

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-projects-')));
    bare = path.join(root, 'origin.git');
    fs.mkdirSync(bare);
    run(bare, 'init', '--bare', '-b', 'main');
    const seed = path.join(root, 'seed');
    fs.mkdirSync(seed);
    run(seed, 'init', '-b', 'main');
    fs.writeFileSync(path.join(seed, 'app.txt'), 'v1\n');
    commitAll(seed);
    run(seed, 'push', bare, 'main');

    const { machineId, token } = await srv.enroll(cookie, 'pc');
    srv.ctx.db.run(`UPDATE machines SET agent_version = ?, agent_status = 'online', platform = ?, workspace_root = ?`, CURRENT_AGENT_VERSION, process.platform, root);
    config = { serverUrl: srv.base, machineId, machineToken: token, localToken: 'lokal', workspaceRoot: root, localPort: 0, agentVersion: CURRENT_AGENT_VERSION };
    projectId = (await api('POST', '/projects', { name: 'App', default_branch: 'main' })).body.data.id;
    srv.ctx.db.run('UPDATE projects SET repo_remote = ? WHERE id = ?', bare, projectId);
    const secretId = (await api('POST', `/projects/${projectId}/secrets`, { name: 'API_KEY', kind: 'env', environment: 'development' })).body.data.id;
    await api('POST', `/projects/${projectId}/secrets/${secretId}/values`, { value: 'geheim-4711' });
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('klont, legt die Secrets ab und räumt sie beim Entfernen wieder weg', async () => {
    const { workspace_id: id, local_path: dir } = await add();
    await work();
    expect(fs.readFileSync(path.join(dir, 'app.txt'), 'utf8')).toMatch(/^v1/);
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe('API_KEY=geheim-4711\n');
    expect(fs.existsSync(path.join(dir, 'credentials.md'))).toBe(true);
    expect(run(dir, 'status', '--porcelain')).toBe('');
    const [p] = (await api('GET', `/machines/${config.machineId}/projects`)).body.data;
    expect(p.workspaces[0]).toMatchObject({ setup: { status: 'done' }, secrets_state: { files: ['.env', 'credentials.md'], conflicts: [] } });
    expect(JSON.stringify(srv.ctx.db.all('SELECT * FROM agent_commands'))).not.toContain('geheim-4711');

    // devdeck env run: über die lokale Schnittstelle des Agents, auch aus einem Unterordner
    const local = startLocalApi(config);
    await local.listen();
    const port = (local.server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/secrets/run`, { method: 'POST', headers: { 'X-DevDeck-Local-Token': 'lokal' }, body: JSON.stringify({ dir: path.join(dir, 'src') }) });
    expect(((await res.json()) as any).data).toEqual({ environment: 'development', env: { API_KEY: 'geheim-4711' } });
    await local.close();

    await api('DELETE', `/workspaces/${id}`, { confirm: true });
    expect((await work()).removed.sort()).toEqual(['.env', 'credentials.md']);
    expect(fs.existsSync(path.join(dir, 'app.txt'))).toBe(true);
  });

  it('übernimmt einen vorhandenen Ordner mit laufender Arbeit', async () => {
    const dir = path.join(root, 'app');
    run(root, 'clone', bare, dir);
    fs.writeFileSync(path.join(dir, 'app.txt'), 'in Arbeit');
    fs.writeFileSync(path.join(dir, '.env'), 'MEINS=1\n');
    await add();
    await work();
    expect(fs.readFileSync(path.join(dir, 'app.txt'), 'utf8')).toBe('in Arbeit');
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe('MEINS=1\n');
    const [p] = (await api('GET', `/machines/${config.machineId}/projects`)).body.data;
    expect(p.workspaces[0].secrets_state.conflicts).toMatchObject([{ file: '.env' }]);
  });

  it('legt keine Secrets in ein fremdes Repository', async () => {
    const dir = path.join(root, 'app');
    run(root, 'clone', bare, dir);
    run(dir, 'remote', 'set-url', 'origin', path.join(root, 'etwas-anderes.git'));
    await add();
    await expect(work()).rejects.toThrow('anderes Repository');
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false);
  });

  it('meldet verständlich, wenn kein Zugriff auf das Repository besteht', async () => {
    srv.ctx.db.run('UPDATE projects SET repo_remote = ?', path.join(root, 'gibt-es-nicht.git'));
    await add();
    await expect(work()).rejects.toThrow('Kein Zugriff auf das Repository');
  });

  // Braucht den gebauten Agent, weil Git den Helfer als eigenes Programm startet
  it.skipIf(!fs.existsSync(DIST))('Git holt das Token beim Zugriff vom Server; auf der Platte steht es nicht', async () => {
    const secretId = (await api('POST', `/projects/${projectId}/secrets`, { name: 'GITHUB_TOKEN', kind: 'env', environment: 'production' })).body.data.id;
    await api('POST', `/projects/${projectId}/secrets/${secretId}/values`, { value: 'ghp_nur_im_speicher' });
    srv.ctx.db.run('UPDATE projects SET repo_remote = ?', 'https://github.com/acme/app.git');
    await api('POST', `/projects/${projectId}/connectors`, { type: 'github', name: 'Repo', secret_id: secretId, config: { repo: 'acme/app' } });
    const { workspace_id: id } = await add({ git_access: true });
    fs.mkdirSync(path.dirname(activeConfigFile()), { recursive: true });
    fs.writeFileSync(activeConfigFile(), JSON.stringify(config));
    const dir = path.join(root, 'cred');
    fs.mkdirSync(dir);
    run(dir, 'init');
    for (const [key, value] of credentialConfig(id, 'https://github.com/acme/app.git')) run(dir, 'config', '--add', key, value.replace(credentialHelper(id), credentialHelper(id, DIST)));
    // asynchron, denn der Testserver läuft in diesem Prozess
    const fill = async (repo: string): Promise<string> => {
      return new Promise((resolve) => {
        const child = spawn('git', ['credential', 'fill'], { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' } });
        let out = '';
        child.stdout.on('data', (c) => { out += c; });
        child.on('close', () => resolve(out));
        child.stdin.end(`protocol=https\nhost=github.com\npath=${repo}\n\n`);
      });
    };
    expect(await fill('acme/app.git')).toContain('password=ghp_nur_im_speicher');
    expect(await fill('acme/anderes.git')).not.toContain('password=');
    expect(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8')).not.toContain('ghp_');

    // „run -- <Befehl>“: Secrets nur in der Umgebung dieses einen Prozesses
    fs.mkdirSync(path.join(root, 'app'));
    const out = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [DIST, 'run', '--', process.execPath, '-p', 'process.env.API_KEY'], { cwd: path.join(root, 'app') });
      let text = '';
      child.stdout.on('data', (c) => { text += c; });
      child.on('close', (code) => resolve(`${code}:${text.trim()}`));
    });
    expect(out).toBe('0:geheim-4711');
  });

  it('eigene Zugangsdaten haben Vorrang; das Token wird beim Entzug wieder ausgetragen', async () => {
    const dir = path.join(root, 'app');
    run(root, 'clone', bare, dir);
    expect(await ensureGitAccess(dir, 'ws1', 'https://github.com/acme/app.git')).toBe('own');
    run(dir, 'remote', 'set-url', 'origin', path.join(root, 'weg.git'));
    expect(await ensureGitAccess(dir, 'ws1', 'https://github.com/acme/app.git')).toBe('devdeck');
    expect(run(dir, 'remote', 'get-url', 'origin').trim()).toBe('https://github.com/acme/app.git');
    expect(run(dir, 'config', '--local', '--list')).toContain('git-credential --workspace');
    // Umzug zu GitLab: nur noch der neue Anbieter ist eingetragen
    expect(await ensureGitAccess(dir, 'ws1', 'https://gitlab.com/acme/sub/app.git')).toBe('devdeck');
    expect(run(dir, 'remote', 'get-url', 'origin').trim()).toBe('https://gitlab.com/acme/sub/app.git');
    expect(run(dir, 'config', '--local', '--list')).toContain('credential.https://gitlab.com.helper');
    expect(run(dir, 'config', '--local', '--list')).not.toContain('credential.https://github.com');
    run(dir, 'remote', 'set-url', 'origin', bare);
    expect(await ensureGitAccess(dir, 'ws1', null)).toBe('own');
    expect(run(dir, 'config', '--local', '--list')).not.toContain('git-credential');
  });

  it('erkennt dasselbe Repository über https und ssh', () => {
    expect(sameRepo('git@github.com:Acme/App.git', 'https://github.com/acme/app')).toBe(true);
    expect(sameRepo('https://github.com/acme/app', 'https://github.com/acme/app2')).toBe(false);
    expect(sameRepo('git@gitlab.com:a.b/c/app.git', 'https://gitlab.com/a.b/c/app.git')).toBe(true);
    expect(sameRepo('https://gitlab.com/acme/app.git', 'https://github.com/acme/app.git')).toBe(false);
  });
});
