import fs from 'node:fs';
import path from 'node:path';
import { AppError, isPathWithin, type BackupMode, type BackupRetention, type BackupSource, type TransferFile } from '@devdeck/shared';
import type { ServerClient } from '../client.js';
import type { AgentConfig } from '../config.js';
import { log } from '../logger.js';
import { scanBundles } from './bundle.js';
import { sha256File } from './fsutil.js';
import { agentDir, spoolDir } from './paths.js';
import { downloadBundle, uploadBundle } from './replica.js';
import { applyRetentionTo, checkTargetDir, createBackup, Reporter } from './run.js';
import { buildIndex, collectSources, openSyncTarget, packChanged, Problems, unpackInto, type PackedFile, type SyncIndex } from './sync.js';

/**
 * Backup mit Ziel auf einer anderen Maschine. Agenten bauen nur ausgehende Verbindungen auf, deshalb läuft alles über den Server:
 *  – Versionen: Quelle packt ein Backup → Server → Ziel legt es ab und wendet die Aufbewahrung an.
 *  – Sync: Ziel meldet seinen Bestand → Quelle schickt nur Geändertes in Paketen → Ziel legt es ab; der Server wiederholt, bis alles da ist.
 * Auf der Quell-Maschine bleibt nichts liegen; der Zwischenspeicher im Agent-Ordner wird nach jedem Schritt gelöscht.
 */
export interface TransferPayload {
  jobId: string;
  runId: string;
  mode: BackupMode;
  targetDir: string;
  trigger: string;
  cursor: string | null;
  bundle: string | null;
  retention: BackupRetention;
}

const INDEX_FILE = 'index.json';
const DATA_FILE = 'data.bin';
const LIST_FILE = 'list.json';

const baseOf = (runId: string): string => `/api/agent/backup-transfers/${encodeURIComponent(runId)}`;

async function upload(client: ServerClient, runId: string, dir: string, name: string): Promise<TransferFile> {
  const full = path.join(dir, name);
  const bytes = fs.statSync(full).size;
  const sha256 = await sha256File(full);
  await client.putFile(`${baseOf(runId)}/file?path=${encodeURIComponent(name)}`, full, sha256, bytes);
  return { path: name, sha256, bytes };
}

async function download(client: ServerClient, runId: string, dir: string, names: string[]): Promise<void> {
  const list = await client.request<{ files: TransferFile[] }>('GET', `${baseOf(runId)}/files`, { timeoutMs: 120_000 });
  if (list.status !== 200 || !list.data) throw new AppError('INTERNAL', list.error?.message ?? `Übertragung nicht verfügbar (HTTP ${list.status})`);
  for (const name of names) {
    const f = list.data.files.find((x) => x.path === name);
    if (!f) throw new AppError('INTERNAL', `Übertragung unvollständig: ${name} fehlt`);
    await client.getFile(`${baseOf(runId)}/file?path=${encodeURIComponent(name)}`, path.join(dir, name), f);
  }
}

async function complete(client: ServerClient, runId: string, body: Record<string, unknown>): Promise<void> {
  const res = await client.request('POST', `${baseOf(runId)}/complete`, { body, timeoutMs: 60_000 });
  if (res.status !== 200) throw new AppError('INTERNAL', res.error?.message ?? `Übergabe nicht bestätigt (HTTP ${res.status})`);
}

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

/** Schritt mit eigenem Zwischenspeicher und Fehlermeldung an den Server ausführen. */
async function step(client: ServerClient, p: TransferPayload, work: (spool: string, reporter: Reporter) => Promise<void>): Promise<void> {
  const reporter = new Reporter(client, { job_id: p.jobId, kind: 'run', run_id: p.runId });
  reporter.start();
  const spool = spoolDir(p.jobId);
  try {
    if (!isPathWithin(process.platform, agentDir(), spool)) throw new AppError('INTERNAL', 'Zwischenspeicher nicht verfügbar');
    fs.rmSync(spool, { recursive: true, force: true });
    fs.mkdirSync(spool, { recursive: true, mode: 0o700 });
    await work(spool, reporter);
    reporter.stop();
  } catch (err) {
    reporter.stop();
    const message = err instanceof Error ? err.message : String(err);
    log.error(`Backup fehlgeschlagen: ${message}`);
    await reporter.send({ status: 'failed', error: message.slice(0, 1000) });
  } finally {
    fs.rmSync(spool, { recursive: true, force: true });
  }
}

/** Quell-Maschine. */
export function sendStep(client: ServerClient, config: AgentConfig, p: TransferPayload & { sources: BackupSource[] }, maxBytes?: number): Promise<void> {
  return step(client, p, async (spool, reporter) => {
    await reporter.send({ status: 'running', progress: 'Lese die Dateien …' });
    if (p.mode === 'versions') {
      const { bundle } = await createBackup(
        { client, config, jobId: p.jobId, runId: p.runId, targetDir: spool, sources: p.sources, retention: p.retention, trigger: p.trigger, applyRetention: false },
        reporter,
      );
      reporter.progress('Übertrage auf die Ziel-Maschine …');
      const files = await uploadBundle(client, baseOf(p.runId), { targetDir: spool, bundle: bundle.name });
      await complete(client, p.runId, { files, bundle: bundle.name });
      return;
    }
    await download(client, p.runId, spool, [INDEX_FILE]);
    const index = readJson<SyncIndex>(path.join(spool, INDEX_FILE));
    const problems = new Problems();
    const listing = await collectSources(p.sources, problems);
    if (p.cursor !== null) { problems.count = 0; problems.list.length = 0; } // beim ersten Paket schon gemeldet
    const pack = await packChanged(listing.entries, index, p.cursor, path.join(spool, DATA_FILE), problems, (t) => reporter.progress(t), maxBytes);
    const files: TransferFile[] = [];
    if (pack.files.length > 0) {
      fs.writeFileSync(path.join(spool, LIST_FILE), JSON.stringify(pack.files), { mode: 0o600 });
      reporter.progress(`Übertrage ${pack.files.length} Dateien …`);
      files.push(await upload(client, p.runId, spool, DATA_FILE), await upload(client, p.runId, spool, LIST_FILE));
    }
    await complete(client, p.runId, {
      files, next: pack.next,
      total: { files: listing.entries.length, bytes: listing.bytes, links: listing.links },
      problem_count: problems.count, problems: problems.list,
    });
  });
}

/** Ziel-Maschine. */
export function receiveStep(client: ServerClient, kind: 'index' | 'store', p: TransferPayload): Promise<void> {
  return step(client, p, async (spool, reporter) => {
    if (kind === 'index') {
      await reporter.send({ status: 'running', progress: 'Prüfe das Ziel …' });
      const index = await buildIndex(openSyncTarget(p.targetDir, p.jobId));
      fs.writeFileSync(path.join(spool, INDEX_FILE), JSON.stringify(index), { mode: 0o600 });
      await complete(client, p.runId, { files: [await upload(client, p.runId, spool, INDEX_FILE)] });
      return;
    }
    await reporter.send({ status: 'running', progress: 'Lege die Dateien im Ziel ab …' });
    if (p.mode === 'versions') {
      const targetDir = checkTargetDir(p.targetDir);
      if (!p.bundle) throw new AppError('VALIDATION', 'Name des Backups fehlt');
      await downloadBundle(client, baseOf(p.runId), { targetDir, bundle: p.bundle });
      const deleted = applyRetentionTo(targetDir, p.retention);
      const bundle = scanBundles(targetDir).find((b) => b.name === p.bundle);
      if (!bundle) throw new AppError('INTERNAL', 'Das Backup wurde geschrieben, ist aber nicht lesbar');
      reporter.stop();
      await reporter.send({ status: 'success', bundle_name: bundle.name, created_at: bundle.created_at, size_bytes: bundle.size_bytes, summary: bundle.summary, bundles: [bundle], deleted });
      log.info(`Backup ${bundle.name} von einer anderen Maschine abgelegt (${bundle.size_bytes} Bytes), ${deleted.length} alte gelöscht`);
      return;
    }
    const target = openSyncTarget(p.targetDir, p.jobId);
    await download(client, p.runId, spool, [DATA_FILE, LIST_FILE]);
    const problems = new Problems();
    const r = await unpackInto(target, path.join(spool, DATA_FILE), readJson<PackedFile[]>(path.join(spool, LIST_FILE)), problems, (t) => reporter.progress(t));
    await complete(client, p.runId, { stored: r.stored, bytes: r.bytes, problem_count: problems.count, problems: problems.list });
  });
}
