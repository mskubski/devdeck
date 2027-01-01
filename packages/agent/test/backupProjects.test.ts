import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackupSource } from '@devdeck/shared';
import { startTestServer, TEST_ADMIN, type TestServer } from '../../server/test/helpers.js';
import { ServerClient } from '../src/client.js';
import { activeConfigFile, setActiveConfigPath, type AgentConfig } from '../src/config.js';
import { listFiles, run } from '../src/backup/fsutil.js';
import { agentDir, resolveSourcePath, withReleasedPaths } from '../src/backup/paths.js';
import { tarProgram } from '../src/tar.js';
import { runBackupJob } from '../src/backup/run.js';
import { collectSources, packChanged, Problems, syncLocal, SYNC_MARKER, unpackInto } from '../src/backup/sync.js';
import { receiveStep, sendStep, type TransferPayload } from '../src/backup/transfer.js';

const PLATFORM = process.platform === 'win32' ? 'win32' : 'linux';
const realConfig = activeConfigFile();
afterAll(() => setActiveConfigPath(realConfig));
let tmp: string;
let docs: string;
let out: string;

const write = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const source = (p: string, config: Record<string, unknown> = {}): BackupSource => ({ id: 'p-1', kind: 'path', label: path.basename(p), enabled: true, config: { path: p, include_all: false, exclude: [], ...config } });
const tree = (dir: string): string[] => listFiles(dir).map((f) => f.replace(/\\/g, '/')).filter((f) => f !== SYNC_MARKER).sort();
const read = (...p: string[]): string => fs.readFileSync(path.join(...p), 'utf8');

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-bp-')));
  docs = path.join(tmp, 'docs');
  out = path.join(tmp, 'ziel');
  write(path.join(docs, 'a.txt'), 'eins');
  write(path.join(docs, 'sub', 'ä b.txt'), 'zwei');
  write(path.join(docs, 'leer.txt'), '');
  write(path.join(docs, '.env'), 'GEHEIM=1');
  write(path.join(docs, '.ssh', 'id'), 'schluessel');
  write(path.join(docs, 'node_modules', 'x.js'), 'x');
  const cfg = path.join(tmp, 'agent', 'agent.json'); // der Zwischenspeicher liegt im Ordner des Agents, nie in dem des echten
  write(cfg, '{}');
  setActiveConfigPath(cfg);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sync = (sources: BackupSource[], targetDir = out) => syncLocal({ sources, targetDir, jobId: 'j1', progress: () => undefined });

describe('Sync auf einer Maschine', () => {
  it('kopiert, lässt Geheimnisse weg, überträgt danach nur Geändertes und löscht im Ziel nie', async () => {
    const first = await sync([source(docs)]);
    expect(first).toMatchObject({ files: 3, copied: 3, problem_count: 0 });
    expect(tree(out)).toEqual(['docs/a.txt', 'docs/leer.txt', 'docs/sub/ä b.txt']);
    expect(await sync([source(docs)])).toMatchObject({ files: 3, copied: 0 });

    write(path.join(docs, 'a.txt'), 'eins neu');
    fs.rmSync(path.join(docs, 'leer.txt'));
    expect(await sync([source(docs)])).toMatchObject({ files: 2, copied: 1 });
    expect(read(out, 'docs', 'a.txt')).toBe('eins neu');
    expect(tree(out)).toContain('docs/leer.txt');
  });

  it('„wirklich alles sichern“ nimmt .env mit, Schlüsselordner und eigene Ausnahmen nie', async () => {
    write(path.join(docs, 'x.tmp'), 't');
    await sync([source(docs, { include_all: true, exclude: ['*.tmp'] })]);
    expect(tree(out)).toEqual(['docs/.env', 'docs/a.txt', 'docs/leer.txt', 'docs/node_modules/x.js', 'docs/sub/ä b.txt']);
  });

  it('sichert auch eine einzelne Datei', async () => {
    await sync([source(path.join(docs, 'a.txt'))]);
    expect(tree(out)).toEqual(['a.txt']);
  });

  it('rührt Ordner mit fremden Dateien nicht an und lehnt leere Quellen ab', async () => {
    write(path.join(out, 'wichtig.txt'), 'x');
    await expect(sync([source(docs)])).rejects.toThrow(/andere Dateien/);
    expect(tree(out)).toEqual(['wichtig.txt']);
    const empty = path.join(tmp, 'leer');
    fs.mkdirSync(empty);
    await expect(sync([source(empty)], path.join(tmp, 'z2'))).rejects.toThrow(/leer/);
    await expect(sync([source(path.join(docs, '.env'))], path.join(tmp, 'z3'))).rejects.toThrow(/ausgelassen/);
    await expect(sync([source(docs)], path.join(docs, 'innen'))).rejects.toThrow(/ineinander/);
  });

  it('folgt keiner Verknüpfung – weder in der Quelle noch im Ziel', async () => {
    const elsewhere = path.join(tmp, 'woanders');
    write(path.join(elsewhere, 'a.txt'), 'original');
    fs.symlinkSync(elsewhere, path.join(docs, 'link'), 'junction');
    const r = await sync([source(docs)]);
    expect(r.links).toBe(1);
    expect(tree(out)).not.toContain('docs/link/a.txt');

    fs.rmSync(path.join(out, 'docs'), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(out, 'docs'), 'junction');
    const r2 = await sync([source(docs)]);
    expect(r2.problem_count).toBe(3);
    expect(read(elsewhere, 'a.txt')).toBe('original');
  });

  it('liest Systemordner nur mit Freigabe aus dem Auftrag', () => {
    const win = process.platform === 'win32';
    const dir = win ? 'C:\\Windows\\System32\\drivers\\etc' : '/usr/bin';
    expect(() => resolveSourcePath({ path: dir })).toThrow(/gesperrten Systemordner/);
    const [s] = withReleasedPaths([source(dir)], [dir, 7]);
    expect(resolveSourcePath(s!.config).toLowerCase()).toBe(fs.realpathSync(dir).toLowerCase());
    const [whole] = withReleasedPaths([source(dir)], [win ? 'C:\\Windows' : '/usr']);
    expect(() => resolveSourcePath(whole!.config)).toThrow(/gesperrten Systemordner/);
  });

  it('sperrt Schlüssel- und Agent-Ordner', () => {
    expect(() => resolveSourcePath({ path: path.join(docs, '.ssh') })).toThrow(/gesperrt/);
    expect(() => resolveSourcePath({ path: agentDir() })).toThrow(/Agent/);
    expect(() => resolveSourcePath({ path: path.join(tmp, 'fehlt') })).toThrow(/nicht gefunden/);
  });
});

describe('Pakete für andere Maschinen', () => {
  it('teilt nach Größe auf, kommt bei jedem Paket voran und erkennt beschädigte Dateien', async () => {
    const problems = new Problems();
    const { entries } = await collectSources([source(docs)], problems);
    const data = path.join(tmp, 'data.bin');
    const seen: string[] = [];
    let after: string | null = null;
    let rounds = 0;
    do {
      const pack = await packChanged(entries, {}, after, data, problems, () => undefined, 5);
      seen.push(...pack.files.map((f) => f.rel));
      after = pack.next;
      rounds += 1;
    } while (after !== null && rounds < 10);
    expect(seen).toEqual(['docs/a.txt', 'docs/leer.txt', 'docs/sub/ä b.txt']);
    expect(rounds).toBe(2);

    const pack = await packChanged(entries, {}, null, data, problems, () => undefined);
    fs.mkdirSync(out);
    const broken = pack.files.map((f, i) => (i === 0 ? { ...f, sha256: '0'.repeat(64) } : f)).concat({ rel: '../raus.txt', size: 0, mtime: 0, sha256: '' });
    const r = await unpackInto(out, data, broken, problems, () => undefined);
    expect(r.stored).toBe(2);
    expect(problems.count).toBe(2);
    expect(tree(out)).toEqual(['docs/leer.txt', 'docs/sub/ä b.txt']);
    expect(fs.existsSync(path.join(tmp, 'raus.txt'))).toBe(false);
  });
});

describe('Über den Server', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let src: { id: string; token: string; client: ServerClient; config: AgentConfig };
  let dst: typeof src;

  const asAgent = async (name: string): Promise<typeof src> => {
    const m = await srv.enroll(cookie, name);
    srv.ctx.db.run(`UPDATE machines SET agent_status='online', agent_version='0.25.0', platform=?, workspace_root=? WHERE id=?`, PLATFORM, path.join(tmp, 'ws'), m.machineId);
    const config: AgentConfig = { serverUrl: srv.base, machineId: m.machineId, machineToken: m.token, localToken: 'x', workspaceRoot: tmp, localPort: 0, agentVersion: '0.25.0' };
    return { id: m.machineId, token: m.token, client: new ServerClient(config), config };
  };

  /** Holt die Aufträge einer Maschine und führt die echten Schritte des Agents aus. */
  const agentTurn = async (m: typeof src): Promise<void> => {
    const res = await srv.request('GET', '/api/agent/commands?wait=0', { token: m.token });
    if (res.status === 204) return;
    for (const c of res.body.data as Array<{ id: string; action: string; payload: Record<string, any> }>) {
      await srv.request('POST', `/api/agent/commands/${c.id}/result`, { token: m.token, body: { status: 'done', data: { started: true } } });
      const p = c.payload;
      const t: TransferPayload = { jobId: p.job_id, runId: p.run_id, mode: p.mode, targetDir: p.target_dir ?? '', trigger: p.trigger, cursor: p.cursor ?? null, bundle: p.bundle ?? null, retention: p.retention, targetKnown: p.target_known === true };
      if (c.action === 'backup.receive') await receiveStep(m.client, p.step, t);
      else if (c.action === 'backup.run' && p.transfer) await sendStep(m.client, m.config, { ...t, sources: p.sources }, 5);
      else if (c.action === 'backup.run') await runBackupJob({ client: m.client, config: m.config, jobId: p.job_id, runId: p.run_id, targetDir: p.target_dir, sources: p.sources, retention: p.retention, trigger: p.trigger, mode: p.mode, targetKnown: p.target_known === true });
    }
  };

  const createJob = async (extra: Record<string, unknown>) => {
    const res = await srv.request('POST', `/api/projects/${projectId}/backup-jobs`, {
      cookie, body: { name: 'Docs', machine_id: src.id, target_dir: out, sources: [source(docs)], schedule: { mode: 'off' }, retention: { keep_days: 0, keep_min: 2 }, ...extra },
    });
    expect(res.body.error).toBeUndefined();
    return res.body.data.id as string;
  };
  const backup = async (jobId: string) => {
    expect((await srv.request('POST', `/api/projects/${projectId}/backup-jobs/${jobId}/run`, { cookie })).status).toBe(202);
    for (let i = 0; i < 20; i += 1) {
      await agentTurn(dst);
      await agentTurn(src);
      const job = (await srv.request('GET', `/api/projects/${projectId}/backup-jobs`, { cookie })).body.data[0];
      if (!job.busy) return job;
    }
    throw new Error('Lauf wurde nicht fertig');
  };
  const nothingLeft = (): void => {
    const staging = path.join(srv.ctx.config.dataDir, 'replica-staging');
    expect(fs.existsSync(staging) ? fs.readdirSync(staging) : []).toEqual([]);
    expect(srv.ctx.db.all('SELECT * FROM backup_transfers')).toEqual([]);
    const spool = path.join(agentDir(), 'backup-spool');
    expect(fs.existsSync(spool) ? fs.readdirSync(spool) : []).toEqual([]);
  };

  beforeEach(async () => {
    srv = await startTestServer();
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'Dokumente', kind: 'backup' } })).body.data.id;
    src = await asAgent('laptop');
    dst = await asAgent('nas');
  });
  afterEach(() => srv.close());

  it('Sync auf eine andere Maschine in mehreren Paketen; der zweite Lauf überträgt nur Geändertes', async () => {
    const id = await createJob({ mode: 'sync', target_machine_id: dst.id });
    let job = await backup(id);
    expect(job.backups[0]).toMatchObject({ status: 'success', error: null });
    expect(job.backups[0].summary.sync).toMatchObject({ files: 3, copied: 3 });
    expect(tree(out)).toEqual(['docs/a.txt', 'docs/leer.txt', 'docs/sub/ä b.txt']);
    expect(read(out, 'docs', 'sub', 'ä b.txt')).toBe('zwei');
    nothingLeft();

    write(path.join(docs, 'neu.txt'), 'neu');
    fs.rmSync(path.join(docs, 'a.txt'));
    job = await backup(id);
    expect(job.backups[0].summary.sync).toMatchObject({ files: 3, copied: 1 });
    expect(tree(out)).toEqual(['docs/a.txt', 'docs/leer.txt', 'docs/neu.txt', 'docs/sub/ä b.txt']);

    job = await backup(id);
    expect(job.backups[0].summary.sync).toMatchObject({ copied: 0 });
    nothingLeft();
  });

  it('Versionen auf einer anderen Maschine: Archiv landet nur im Ziel, die ältesten werden gelöscht', async () => {
    const id = await createJob({ target_machine_id: dst.id });
    let job;
    for (let i = 0; i < 3; i += 1) {
      job = await backup(id);
      expect(job.backups[0]).toMatchObject({ status: 'success', error: null });
      await new Promise((r) => setTimeout(r, 1100)); // Backups heißen nach der Sekunde
    }
    expect(job.stats.count).toBe(2);
    const names = fs.readdirSync(out).filter((n) => /^\d{4}-/.test(n));
    expect(names).toHaveLength(2);
    const archive = fs.readdirSync(path.join(out, names[0]!, 'files'))[0]!;
    const list = (await run(tarProgram(), ['-tzf', path.join(out, names[0]!, 'files', archive)])).stdout.toString();
    expect(list).toContain('docs/a.txt');
    expect(list).not.toMatch(/\.env|\.ssh|node_modules/);
    nothingLeft();

    // Zurückholen per Knopf gibt es hier nicht: schon vor der Bestätigung abgelehnt
    const r = await srv.request('POST', `/api/projects/${projectId}/backup-jobs/${id}/backups/${job.backups[0].id}/restore`, { cookie, body: {} });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it('Versionen auf derselben Maschine, auch für eine einzelne Datei', async () => {
    const id = await createJob({ sources: [source(docs), { ...source(path.join(docs, 'a.txt')), id: 'p-2' }] });
    const job = await backup(id);
    expect(job.backups[0]).toMatchObject({ status: 'success', error: null });
    expect(fs.readdirSync(path.join(out, job.backups[0].bundle_name, 'files'))).toHaveLength(2);
  });

  it.each([
    ['Sync auf derselben Maschine', { mode: 'sync' }],
    ['Sync auf einer anderen Maschine', { mode: 'sync', target: true }],
    ['Versionen auf derselben Maschine', {}],
    ['Versionen auf einer anderen Maschine', { target: true }],
  ])('%s: Ist das Laufwerk nicht eingebunden, wird nichts geschrieben; danach geht es weiter', async (_name, { target, ...extra }: { target?: boolean; mode?: string }) => {
    const id = await createJob({ ...extra, ...(target ? { target_machine_id: dst.id } : {}) });
    expect((await backup(id)).backups[0].status).toBe('success');
    await new Promise((r) => setTimeout(r, 1100)); // Backups heißen nach der Sekunde

    fs.renameSync(out, `${out}-weg`);
    fs.mkdirSync(out); // der leere Einhängepunkt
    let job = await backup(id);
    expect(job.backups[0].error).toMatch(/^Zielordner nicht wiedererkannt/);
    expect(job.target_missing).toBe(true);
    expect(fs.readdirSync(out)).toEqual([]);
    expect(job.stats.count).toBe(1);

    fs.rmdirSync(out);
    fs.renameSync(`${out}-weg`, out);
    await new Promise((r) => setTimeout(r, 1100)); // sonst steht der fehlgeschlagene Lauf derselben Sekunde weiter oben
    job = await backup(id);
    expect(job.backups[0]).toMatchObject({ status: 'success', error: null });
    expect(job.target_missing).toBe(false);

    // Absichtlich geleert: Der Nutzer lässt das Ziel ausdrücklich neu beginnen
    fs.renameSync(out, `${out}-alt`);
    await srv.request('PATCH', `/api/projects/${projectId}/backup-jobs/${id}`, { cookie, body: { reset_target: true } });
    await new Promise((r) => setTimeout(r, 1100));
    expect((await backup(id)).backups[0]).toMatchObject({ status: 'success', error: null });
  }, 30_000);

  it('Fehler in der Quelle landen am Lauf, der Zwischenspeicher wird geleert', async () => {
    const id = await createJob({ mode: 'sync', target_machine_id: dst.id });
    fs.renameSync(docs, path.join(tmp, 'weg'));
    const job = await backup(id);
    expect(job.backups[0].status).toBe('failed');
    expect(job.backups[0].error).toMatch(/nicht gefunden/);
    nothingLeft();
  });
});
