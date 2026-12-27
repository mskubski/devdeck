import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@devdeck/shared';

/** true, wenn `child` (bereits aufgelöst) gleich `parent` ist oder darunter liegt. */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Wirft FORBIDDEN, wenn `target` (nach Auflösung aller Symlinks) nicht unter `root` liegt. Gibt den echten Pfad zurück. */
export function assertRealInside(root: string, target: string): string {
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(target);
  } catch {
    throw new AppError('FORBIDDEN', `Pfad kann nicht aufgelöst werden: ${target}`);
  }
  if (!isInside(realRoot, realTarget)) {
    throw new AppError('FORBIDDEN', `Pfad ${target} verweist (z. B. per Symlink) außerhalb von ${root} – abgelehnt`);
  }
  return realTarget;
}

export interface SafeWriteOptions {
  /** Dateimodus der NEUEN Datei (bestehende Dateien werden nie per chmod verändert; sie werden ersetzt). */
  mode?: number;
  /** Läuft für die noch leere neue Datei, bevor der Inhalt hineinkommt (z. B. Zugriffsrechte setzen) */
  onCreate?: (file: string) => void;
}

/**
 * Datei sicher schreiben: Zielordner per realpath auflösen und auf `root` begrenzen, Symlink-Ziele ablehnen,
 * in eine Temp-Datei (exklusiv angelegt) schreiben und per rename ersetzen.
 * `relPath` ist relativ zu `root` (Unterordner erlaubt, werden angelegt).
 */
export function writeFileSafe(root: string, relPath: string, data: string | Buffer, options: SafeWriteOptions = {}): string {
  const full = path.resolve(root, relPath);
  if (!isInside(path.resolve(root), full) || full === path.resolve(root)) {
    throw new AppError('FORBIDDEN', `Zielpfad außerhalb des Ordners: ${relPath}`);
  }
  const dir = path.dirname(full);
  fs.mkdirSync(dir, { recursive: true });
  const realDir = assertRealInside(root, dir);
  const target = path.join(realDir, path.basename(full));

  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(target);
  } catch {
    st = null;
  }
  if (st) {
    if (st.isSymbolicLink()) throw new AppError('FORBIDDEN', `Ziel ist ein Symlink, Schreiben abgelehnt: ${target}`);
    if (!st.isFile()) throw new AppError('FORBIDDEN', `Ziel ist keine normale Datei: ${target}`);
  }

  const tmp = path.join(realDir, `.${path.basename(full)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, 'wx', options.mode ?? 0o666);
  try {
    try {
      options.onCreate?.(tmp);
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignorieren */
    }
    throw err;
  }
  return target;
}
