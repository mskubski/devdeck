import fs from 'node:fs';
import path from 'node:path';
import { AppError, KEY_DIRS, backupSourceProblem, isPathWithin, type BackupSource } from '@devdeck/shared';
import { activeConfigFile } from '../config.js';
import { managedSecretFilesIn } from '../secretFiles.js';
import { ALWAYS_EXCLUDED } from './fsutil.js';

/**
 * Quellen in „Nur Backup“-Projekten (`kind: 'path'`): beliebige Dateien und Ordner, auch außerhalb des Workspace-Roots.
 * Nicht freigegebene Systemordner, Schlüsselordner sowie der eigene Ordner des Agents bleiben gesperrt – hier geprüft, nicht nur auf dem Server.
 */

/** Ordner des Agents mit Maschinen-Token; darin liegt auch der Zwischenspeicher für Übertragungen. */
export const agentDir = (): string => realOrSelf(path.dirname(activeConfigFile()));
export const spoolDir = (jobId: string): string => path.join(agentDir(), 'backup-spool', jobId.replace(/[^A-Za-z0-9-]/g, ''));

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function assertAllowed(candidate: string, released: string[] = []): void {
  const problem = backupSourceProblem(process.platform, candidate, released);
  if (problem) throw new AppError('FORBIDDEN', problem);
  if (isPathWithin(process.platform, agentDir(), candidate)) throw new AppError('FORBIDDEN', 'Der Ordner des DevDeck-Agents wird nicht gesichert');
}

/** Freigaben der Maschine aus dem Auftrag an die Pfad-Quellen hängen (`normalizeBackupSources` lässt fremde Felder weg). */
export function withReleasedPaths(sources: BackupSource[], released: unknown): BackupSource[] {
  const list = Array.isArray(released) ? released.filter((x): x is string => typeof x === 'string') : [];
  return list.length === 0 ? sources : sources.map((s) => (s.kind === 'path' ? { ...s, config: { ...s.config, released: list } } : s));
}

/** Prüft eine Quelle samt Verknüpfungen im Pfad und liefert den echten Pfad. */
export function resolveSourcePath(config: Record<string, unknown>): string {
  const raw = config.path;
  // Auch der echte Ort zählt: /etc zeigt unter macOS auf /private/etc
  const released = ((config.released as string[] | undefined) ?? []).flatMap((d) => [d, realOrSelf(d)]);
  if (typeof raw !== 'string') throw new AppError('VALIDATION', 'Pfad der Quelle fehlt');
  assertAllowed(raw, released);
  let real: string;
  try {
    real = fs.realpathSync(raw);
  } catch (err) {
    const denied = ['EACCES', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '');
    throw new AppError(denied ? 'FORBIDDEN' : 'NOT_FOUND', denied ? `Kein Zugriff auf ${raw} – der Agent läuft unter einem Benutzer ohne Leserecht` : `Datei oder Ordner nicht gefunden: ${raw}`);
  }
  assertAllowed(real, released);
  return real;
}

/** Ziel eines Restores: wie `resolveSourcePath`, darf aber fehlen (gelöschter Ordner) – dann zählt der nächste vorhandene Elternordner. */
export function resolveRestorePath(raw: unknown): string {
  if (typeof raw !== 'string') throw new AppError('VALIDATION', 'Pfad der Quelle fehlt');
  assertAllowed(raw);
  const rest: string[] = [];
  let current = path.resolve(raw);
  while (!fs.existsSync(current) && path.dirname(current) !== current) {
    rest.unshift(path.basename(current));
    current = path.dirname(current);
  }
  const real = path.join(fs.realpathSync(current), ...rest);
  assertAllowed(real);
  return real;
}

/** Namensmuster (`*`, `?`), das für jeden Datei- und Ordnernamen gilt. */
export function nameMatcher(patterns: string[]): (name: string) => boolean {
  const res = patterns.map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`));
  return (name) => res.some((r) => r.test(name));
}

export interface PathExclusions {
  /** gelten für jeden Namen unterhalb der Quelle */
  names: string[];
  /** einzelne Dateien/Ordner, relativ zur Quelle mit `/` */
  paths: string[];
}

/** Was bei einer Quelle ausgelassen wird. Schlüsselordner und der Agent-Ordner fehlen immer, auch bei „wirklich alles sichern“. */
export function exclusionsFor(source: BackupSource, real: string): PathExclusions {
  const all = source.config.include_all === true;
  const own = path.relative(real, agentDir());
  const isDir = fs.statSync(real).isDirectory();
  return {
    names: [...KEY_DIRS, ...(all ? [] : ALWAYS_EXCLUDED), ...((source.config.exclude as string[] | undefined) ?? [])],
    paths: [
      ...(isPathWithin(process.platform, real, agentDir()) ? [own.replace(/\\/g, '/')] : []),
      ...(all || !isDir ? [] : managedSecretFilesIn(real).map((rel) => rel.replace(/\\/g, '/'))),
    ],
  };
}

/** Ein leerer oder ganz ausgelassener Ordner ist fast immer ein Fehler (z. B. nicht eingehängtes Laufwerk) und darf alte Versionen nicht verdrängen. */
export function assertHasContent(source: BackupSource, real: string, ex: PathExclusions): void {
  const skip = nameMatcher(ex.names);
  if (skip(path.basename(real))) {
    throw new AppError('VALIDATION', `„${source.label}“ steht auf der Liste der ausgelassenen Namen – dafür „Wirklich alles sichern“ einschalten oder die Ausnahme entfernen`);
  }
  if (fs.statSync(real).isDirectory() && !fs.readdirSync(real).some((n) => !skip(n))) {
    throw new AppError('VALIDATION', `„${source.label}“ ist leer (${real}) – es wurde nichts gesichert. Ist das Laufwerk verbunden?`);
  }
}
