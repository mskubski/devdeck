import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AppError, compareVersions } from '@devdeck/shared';
import { sanitizedEnv } from './commandPolicy.js';
import { log } from './logger.js';
import { tarProgram } from './tar.js';

const exec = promisify(execFile);

/** Fertige Pakete (Setup.exe/.pkg) baut GitHub Actions; `latest` zeigt immer auf die neueste veröffentlichte Agent-Version. */
export const RELEASE_URL = 'https://github.com/mskubski/devdeck/releases/latest/download';
const MAX_PACKAGE = 300 * 1024 * 1024;

export interface InstallInfo {
  kind: 'package';
  version: string;
  commit: string | null;
}

/** Ordner der laufenden Installation (enthält packages/agent/dist). */
export function installRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

/** Angaben zum installierten Paket; null bei einer Installation aus dem Git-Repository. */
export function readInstallInfo(root = installRoot()): InstallInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8')) as Partial<InstallInfo>;
    return raw.kind === 'package' && typeof raw.version === 'string' ? { kind: 'package', version: raw.version, commit: typeof raw.commit === 'string' ? raw.commit : null } : null;
  } catch {
    return null;
  }
}

interface Manifest {
  version: string;
  files: Record<string, { name: string; sha256: string }>;
}

function parseManifest(raw: unknown): Manifest {
  const m = raw as Partial<Manifest> | null;
  const files = m && typeof m.files === 'object' && m.files ? m.files : null;
  if (!m || typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version) || !files) throw new AppError('INTERNAL', 'Update-Verzeichnis der Agent-Pakete ist ungültig');
  for (const f of Object.values(files)) {
    if (!f || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(f.name) || !/^[a-f0-9]{64}$/.test(f.sha256)) throw new AppError('INTERNAL', 'Update-Verzeichnis der Agent-Pakete ist ungültig');
  }
  return { version: m.version, files };
}

async function get(url: string, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new AppError('INTERNAL', `Agent-Paket nicht erreichbar (${new URL(url).host}): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok || !res.body) throw new AppError('INTERNAL', res.status === 404 ? 'Es ist noch kein Agent-Paket veröffentlicht' : `Agent-Paket: HTTP ${res.status}`);
  return res;
}

async function download(url: string, dest: string, sha256: string): Promise<void> {
  const res = await get(url, 15 * 60_000);
  const hash = createHash('sha256');
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      hash.update(chunk);
      done(size > MAX_PACKAGE ? new Error('Paket zu groß') : null, chunk);
    },
  });
  await pipeline(res.body as unknown as AsyncIterable<Uint8Array>, check, fs.createWriteStream(dest, { flags: 'wx' }));
  if (hash.digest('hex') !== sha256) throw new AppError('INTERNAL', 'Agent-Paket verworfen: Die Prüfsumme stimmt nicht');
}

/** Umbenennen mit Wiederholung: Unter Windows hält ein Virenscanner frische Dateien manchmal kurz offen. */
async function move(from: string, to: string): Promise<void> {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i >= 10) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

/** Neue Dateien an die Stelle der alten setzen; schlägt etwas fehl, kommt alles Bisherige zurück. */
export async function swapInstall(root: string, fresh: string, old: string): Promise<void> {
  fs.mkdirSync(old, { recursive: true });
  const undo: Array<() => Promise<void>> = [];
  try {
    for (const entry of fs.readdirSync(fresh)) {
      const target = path.join(root, entry);
      if (fs.existsSync(target)) {
        // Auch das laufende node.exe lässt sich umbenennen (nur nicht löschen)
        await move(target, path.join(old, entry));
        undo.push(() => move(path.join(old, entry), target));
      }
      await move(path.join(fresh, entry), target);
      undo.push(() => move(target, path.join(fresh, entry)));
    }
  } catch (err) {
    for (const step of undo.reverse()) await step().catch((e) => log.error(`Rücknahme unvollständig: ${String(e)}`));
    throw new AppError('INTERNAL', `Dateien konnten nicht ersetzt werden, der bisherige Agent bleibt: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const updateDir = (root: string): string => path.join(root, '.update');

/** Reste des letzten Updates entfernen (das alte node.exe war beim Umstieg noch in Benutzung). */
export function cleanupPackageUpdate(root = installRoot()): void {
  if (!readInstallInfo(root)) return;
  try {
    fs.rmSync(updateDir(root), { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* beim nächsten Start erneut */
  }
}

export interface PackageUpdateOptions {
  root: string;
  current: string;
  baseUrl?: string;
  target?: string;
}

/** Paket-Installation aktualisieren: laden, Prüfsumme prüfen, Probelauf, austauschen. Liefert null, wenn nichts zu tun ist. */
export async function updatePackage({ root, current, baseUrl = RELEASE_URL, target = `${process.platform}-${process.arch}` }: PackageUpdateOptions): Promise<{ version: string } | null> {
  const manifest = parseManifest(await (await get(`${baseUrl}/agent-manifest.json`, 30_000)).json().catch(() => null));
  if (compareVersions(manifest.version, current) <= 0) return null;
  const file = manifest.files[target];
  if (!file) throw new AppError('INTERNAL', `Für diese Plattform (${target}) gibt es kein Agent-Paket`);

  const dir = updateDir(root);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const fresh = path.join(dir, 'new');
  fs.mkdirSync(fresh, { recursive: true });
  try {
    const archive = path.join(dir, 'package.tar.gz');
    await download(`${baseUrl}/${file.name}`, archive, file.sha256);
    await exec(tarProgram(), ['-xzf', archive, '-C', fresh], { env: sanitizedEnv(), timeout: 5 * 60_000, windowsHide: true });
    fs.rmSync(archive, { force: true });

    const node = path.join(fresh, process.platform === 'win32' ? 'node.exe' : 'node');
    const entry = path.join(fresh, 'packages', 'agent', 'dist', 'index.js');
    const probe = await exec(node, [entry, 'status'], { cwd: fresh, env: sanitizedEnv(), timeout: 60_000, windowsHide: true })
      .then((r) => (JSON.parse(r.stdout) as { agent_version?: string }).agent_version)
      .catch((err: Error) => { throw new AppError('INTERNAL', `Der neue Agent startet nicht, Update abgebrochen: ${err.message.slice(0, 300)}`); });
    if (probe !== manifest.version) throw new AppError('INTERNAL', `Agent-Paket verworfen: enthält Version ${probe}, erwartet ${manifest.version}`);
    await swapInstall(root, fresh, path.join(dir, 'old'));
  } catch (err) {
    // Liegen nach einer unvollständigen Rücknahme noch alte Dateien hier, sind es die einzigen – dann nichts löschen
    const old = path.join(dir, 'old');
    if (!fs.existsSync(old) || fs.readdirSync(old).length === 0) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    throw err;
  }
  return { version: manifest.version };
}
