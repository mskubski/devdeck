import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AppError, MAX_SYNC_PROBLEMS, isPathWithin, isSafeSyncPath, syncTargetProblem, type BackupSource, type SyncResult } from '@devdeck/shared';
import { move } from '../move.js';
import { assertHasContent, exclusionsFor, nameMatcher, resolveSourcePath } from './paths.js';
import { targetMissing } from './target.js';

/**
 * Modus „Sync“: eine Kopie der Dateien im Klartext, die jeder Lauf auf den aktuellen Stand bringt. Übertragen wird nur, was neu oder
 * geändert ist (Größe oder Änderungszeit). Im Ziel wird nie etwas gelöscht, auch wenn es in der Quelle verschwunden ist.
 */

export const SYNC_MARKER = '.devdeck-sync.json';
const PART = '.devdeck-part';
/** FAT/exFAT speichert Zeiten nur auf zwei Sekunden genau. */
const TIME_TOLERANCE_MS = 2_000;

export interface SyncEntry {
  /** Pfad im Ziel, relativ und mit `/` (beginnt mit dem Namen der Quelle) */
  rel: string;
  full: string;
  size: number;
  mtime: number;
}
/** Bestand im Ziel: Pfad → [Größe, Änderungszeit] */
export type SyncIndex = Record<string, [number, number]>;

const message = (err: unknown): string => {
  const e = err as NodeJS.ErrnoException;
  if (e.code === 'EACCES' || e.code === 'EPERM') return 'kein Zugriff';
  if (e.code === 'EBUSY') return 'von einem anderen Programm gesperrt';
  if (e.code === 'ENOENT') return 'während der Sicherung verschwunden';
  if (e.code === 'ENOSPC') return 'kein Platz mehr im Ziel';
  return e.message;
};

export class Problems {
  count = 0;
  readonly list: string[] = [];
  add(file: string, err: unknown): void {
    this.count += 1;
    if (this.list.length < MAX_SYNC_PROBLEMS) this.list.push(`${file}: ${typeof err === 'string' ? err : message(err)}`.slice(0, 300));
  }
}

export interface SourceListing {
  entries: SyncEntry[];
  bytes: number;
  links: number;
}

/** Alle Dateien der Quellen, sortiert nach Zielpfad. Verknüpfungen werden nicht verfolgt, nur gezählt. */
export async function collectSources(sources: BackupSource[], problems: Problems): Promise<SourceListing> {
  const entries: SyncEntry[] = [];
  let links = 0;
  const roots = new Set<string>();
  for (const s of sources.filter((x) => x.enabled)) {
    const real = resolveSourcePath(s.config.path);
    const ex = exclusionsFor(s, real);
    assertHasContent(s, real, ex);
    const root = path.basename(real);
    if (roots.has(root.toLowerCase())) throw new AppError('VALIDATION', `Zwei Quellen heißen „${root}“ – bei Sync braucht jede einen eigenen Namen`);
    roots.add(root.toLowerCase());
    const skip = nameMatcher(ex.names);
    const skipPaths = new Set(ex.paths);
    const add = async (full: string, rel: string): Promise<void> => {
      if (!isSafeSyncPath(rel)) return problems.add(rel, 'Name lässt sich nicht übertragen');
      try {
        const st = await fsp.stat(full);
        entries.push({ rel, full, size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch (err) {
        problems.add(rel, err);
      }
    };
    const walk = async (dir: string, below: string): Promise<void> => {
      let list: fs.Dirent[];
      try {
        list = await fsp.readdir(dir, { withFileTypes: true });
      } catch (err) {
        problems.add(`${root}/${below}`, err);
        return;
      }
      for (const e of list) {
        const inner = below ? `${below}/${e.name}` : e.name;
        if (skip(e.name) || skipPaths.has(inner)) continue;
        if (e.isSymbolicLink()) links += 1;
        else if (e.isDirectory()) await walk(path.join(dir, e.name), inner);
        else if (e.isFile()) await add(path.join(dir, e.name), `${root}/${inner}`);
      }
    };
    if (fs.statSync(real).isDirectory()) await walk(real, '');
    else await add(real, root);
  }
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { entries, bytes: entries.reduce((n, e) => n + e.size, 0), links };
}

export const needsCopy = (e: SyncEntry, there: [number, number] | undefined): boolean =>
  !there || there[0] !== e.size || Math.abs(there[1] - e.mtime) > TIME_TOLERANCE_MS;

/**
 * Ziel vorbereiten. Benutzt wird nur ein neuer oder leerer Ordner oder einer, den DevDeck schon als Sync-Ziel angelegt hat –
 * so überschreibt ein falsch eingetippter Pfad nie fremde Dateien. Liefert den echten Pfad.
 * `known`: Laut Server wurde hierhin schon gesichert – fehlt die Markierung, ist das Laufwerk vermutlich nicht eingebunden.
 */
export function openSyncTarget(targetDir: string, jobId: string, known = false): string {
  if (!path.isAbsolute(targetDir)) throw new AppError('VALIDATION', 'Der Zielordner muss ein absoluter Pfad sein');
  const check = (dir: string): void => {
    const problem = path.dirname(dir) === dir ? 'Das Wurzelverzeichnis ist als Ziel nicht zulässig' : syncTargetProblem(process.platform, dir);
    if (problem) throw new AppError('FORBIDDEN', problem);
  };
  // Elternordner auflösen, bevor etwas angelegt wird: eine Verknüpfung darf nicht in einen gesperrten Ordner führen
  let parent = path.resolve(targetDir);
  const rest: string[] = [];
  while (!fs.existsSync(parent) && path.dirname(parent) !== parent) {
    rest.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  if (known && !fs.existsSync(path.join(path.resolve(targetDir), SYNC_MARKER))) throw targetMissing(path.resolve(targetDir));
  if (!fs.existsSync(parent)) throw new AppError('NOT_FOUND', `Laufwerk des Zielordners nicht gefunden: ${targetDir}`);
  const real = path.join(fs.realpathSync(parent), ...rest);
  check(path.resolve(targetDir));
  check(real);
  fs.mkdirSync(real, { recursive: true, mode: 0o700 });
  const marker = path.join(real, SYNC_MARKER);
  if (!fs.existsSync(marker)) {
    if (fs.readdirSync(real).length > 0) {
      throw new AppError('CONFLICT', `Der Zielordner ${real} enthält schon andere Dateien – bitte einen leeren oder neuen Ordner angeben, damit nichts überschrieben wird`);
    }
    fs.writeFileSync(marker, JSON.stringify({ job_id: jobId, created_at: new Date().toISOString(), note: 'Sync-Ziel von DevDeck. Dateien hier werden beim nächsten Lauf überschrieben.' }, null, 2), { mode: 0o600 });
  }
  return real;
}

/** Bestand eines Ziels einlesen (für die Übertragung von einer anderen Maschine). */
export async function buildIndex(target: string): Promise<SyncIndex> {
  const index: SyncIndex = Object.create(null) as SyncIndex;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile() && rel !== SYNC_MARKER && !e.name.endsWith(PART)) {
        const st = await fsp.stat(path.join(dir, e.name));
        index[rel] = [st.size, Math.floor(st.mtimeMs)];
      }
    }
  };
  await walk(target, '');
  return index;
}

const WIN_NAME = /[<>:"|?*\u0000-\u001f]|[ .]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Legt Dateien im Ziel ab: erst vollständig daneben, dann umbenennen. Nie durch eine Verknüpfung hindurch. */
export class SyncWriter {
  private readonly dirs = new Set<string>();
  constructor(private readonly target: string) {}

  private destination(rel: string): string {
    if (!isSafeSyncPath(rel)) throw new AppError('VALIDATION', 'Unzulässiger Dateipfad');
    const parts = rel.split('/');
    if (process.platform === 'win32' && parts.some((s) => WIN_NAME.test(s))) throw new AppError('VALIDATION', 'Name ist unter Windows nicht möglich');
    let dir = this.target;
    for (const seg of parts.slice(0, -1)) {
      dir = path.join(dir, seg);
      if (this.dirs.has(dir)) continue;
      const st = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (!st) fs.mkdirSync(dir, { mode: 0o700 });
      else if (!st.isDirectory()) throw new AppError('CONFLICT', `„${seg}“ ist im Ziel kein Ordner`);
      this.dirs.add(dir);
    }
    const dest = path.join(dir, parts[parts.length - 1]!);
    const st = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (st && !st.isFile()) throw new AppError('CONFLICT', 'im Ziel liegt unter diesem Namen keine Datei');
    if (st && process.platform === 'win32') fs.chmodSync(dest, 0o666); // schreibgeschützte Dateien lassen sich sonst nicht ersetzen
    return dest;
  }

  /** `fill` schreibt den Inhalt in die Teildatei. */
  async write(rel: string, mtime: number, fill: (part: string) => Promise<void>): Promise<void> {
    const dest = this.destination(rel);
    const part = `${dest}${PART}`;
    fs.rmSync(part, { force: true });
    try {
      await fill(part);
      if (process.platform === 'win32') fs.chmodSync(part, 0o666);
      await fsp.utimes(part, new Date(mtime), new Date(mtime));
      await move(part, dest);
    } catch (err) {
      fs.rmSync(part, { force: true });
      throw err;
    }
  }

  has(rel: string): [number, number] | undefined {
    const st = fs.lstatSync(path.join(this.target, ...rel.split('/')), { throwIfNoEntry: false });
    return st?.isFile() ? [st.size, Math.floor(st.mtimeMs)] : undefined;
  }
}

/** Voller Datenträger betrifft auch alle folgenden Dateien: abbrechen statt tausendfach zu melden. */
const isFatal = (err: unknown): boolean => ['ENOSPC', 'EROFS', 'EDQUOT'].includes((err as NodeJS.ErrnoException).code ?? '');

export function assertApart(sources: BackupSource[], target: string): void {
  for (const s of sources.filter((x) => x.enabled)) {
    const real = resolveSourcePath(s.config.path);
    if (isPathWithin(process.platform, real, target) || isPathWithin(process.platform, target, real)) {
      throw new AppError('VALIDATION', `Quelle „${s.label}“ und Zielordner liegen ineinander – bitte einen anderen Zielordner wählen`);
    }
  }
}

/** Sync innerhalb einer Maschine. */
export async function syncLocal(options: { sources: BackupSource[]; targetDir: string; jobId: string; targetKnown?: boolean; progress: (text: string) => void }): Promise<SyncResult> {
  assertApart(options.sources, path.resolve(options.targetDir));
  const target = openSyncTarget(options.targetDir, options.jobId, options.targetKnown);
  assertApart(options.sources, target);
  const problems = new Problems();
  options.progress('Dateien vergleichen …');
  const { entries, bytes, links } = await collectSources(options.sources, problems);
  const writer = new SyncWriter(target);
  let copied = 0;
  let copiedBytes = 0;
  let seen = 0;
  for (const e of entries) {
    if ((seen += 1) % 200 === 0) await new Promise((r) => setImmediate(r)); // Lebenszeichen des Agents nicht aufhalten
    if (!needsCopy(e, writer.has(e.rel))) continue;
    try {
      await writer.write(e.rel, e.mtime, (part) => fsp.copyFile(e.full, part));
      copied += 1;
      copiedBytes += e.size;
      options.progress(`${copied} Dateien kopiert …`);
    } catch (err) {
      if (isFatal(err)) throw new AppError('INTERNAL', `Abgebrochen nach ${copied} Dateien: ${message(err)}`);
      problems.add(e.rel, err);
    }
  }
  return { files: entries.length, bytes, copied, copied_bytes: copiedBytes, links, problem_count: problems.count, problems: problems.list };
}

// ── Übertragung auf eine andere Maschine: viele Dateien in einem Paket ──

export interface PackedFile {
  rel: string;
  size: number;
  mtime: number;
  sha256: string;
}
export interface Package {
  files: PackedFile[];
  bytes: number;
  /** letzter behandelter Pfad; null = alles übergeben */
  next: string | null;
}

export const PACKAGE_MAX_BYTES = 1024 ** 3;
const PACKAGE_MAX_FILES = 20_000;

/** Packt die nächsten geänderten Dateien hintereinander in `dataFile` (höchstens rund 1 GB; eine größere Datei bekommt ein eigenes Paket). */
export async function packChanged(
  entries: SyncEntry[],
  index: SyncIndex,
  after: string | null,
  dataFile: string,
  problems: Problems,
  progress: (text: string) => void,
  maxBytes = PACKAGE_MAX_BYTES,
): Promise<Package> {
  const files: PackedFile[] = [];
  let bytes = 0;
  let next: string | null = null;
  let last: string | null = null;
  const out = await fsp.open(dataFile, 'w', 0o600);
  try {
    for (const e of entries) {
      if (after !== null && e.rel <= after) continue;
      if (!needsCopy(e, Object.hasOwn(index, e.rel) ? index[e.rel] : undefined)) continue;
      if (files.length > 0 && (bytes + e.size > maxBytes || files.length >= PACKAGE_MAX_FILES)) {
        next = last;
        break;
      }
      last = e.rel;
      const start = bytes;
      try {
        const hash = createHash('sha256');
        let pos = start;
        for await (const chunk of fs.createReadStream(e.full, { highWaterMark: 1024 * 1024 })) {
          const buf = chunk as Buffer;
          hash.update(buf);
          let off = 0;
          while (off < buf.length) off += (await out.write(buf, off, buf.length - off, pos + off)).bytesWritten;
          pos += buf.length;
        }
        bytes = pos;
        files.push({ rel: e.rel, size: pos - start, mtime: e.mtime, sha256: hash.digest('hex') });
        progress(`${files.length} Dateien gelesen …`);
      } catch (err) {
        if (isFatal(err)) throw new AppError('INTERNAL', 'Kein Platz für die Übertragung im Ordner des Agents');
        problems.add(e.rel, err); // `bytes` bleibt stehen: der angefangene Rest wird überschrieben
      }
    }
    await out.truncate(bytes);
  } finally {
    await out.close();
  }
  return { files, bytes, next };
}

/** Legt ein empfangenes Paket im Ziel ab und prüft dabei jede Datei. */
export async function unpackInto(target: string, dataFile: string, files: PackedFile[], problems: Problems, progress: (text: string) => void): Promise<{ stored: number; bytes: number }> {
  const writer = new SyncWriter(target);
  let offset = 0;
  let stored = 0;
  let bytes = 0;
  for (const f of files) {
    const start = offset;
    offset += f.size;
    try {
      await writer.write(f.rel, f.mtime, async (part) => {
        const hash = createHash('sha256');
        const out = await fsp.open(part, 'wx', 0o600);
        try {
          if (f.size > 0) {
            for await (const chunk of fs.createReadStream(dataFile, { start, end: start + f.size - 1 })) {
              hash.update(chunk as Buffer);
              await out.writeFile(chunk as Buffer);
            }
          }
        } finally {
          await out.close();
        }
        if (hash.digest('hex') !== f.sha256) throw new AppError('INTERNAL', 'Prüfsumme stimmt nicht');
      });
      stored += 1;
      bytes += f.size;
      progress(`${stored} von ${files.length} Dateien abgelegt …`);
    } catch (err) {
      if (isFatal(err)) throw new AppError('INTERNAL', `Abgebrochen nach ${stored} Dateien: ${message(err)}`);
      problems.add(f.rel, err);
    }
  }
  return { stored, bytes };
}
