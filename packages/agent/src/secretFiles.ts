import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writesCredentialsFile, writesEnvFile, type SecretsFetchResponse } from '@devdeck/shared';
import { activeConfigFile } from './config.js';
import { ensureGitExclude } from './contextFiles.js';
import { git, isGitRepo } from './git.js';
import { log } from './logger.js';
import { assertRealInside, writeFileSafe } from './safeWrite.js';

export const CREDENTIALS_FILE = 'credentials.md';

/**
 * Eine Zeile für die `.env`. Werte bleiben unverändert, solange jeder Leser sie richtig versteht; nur wenn sie sonst abgeschnitten
 * oder zerteilt würden (Zeilenumbruch, #, Leerzeichen am Rand, Anführungszeichen am Anfang), werden sie eingefasst.
 */
export function envLine(name: string, value: string): string {
  if (!/[\r\n#]|^\s|\s$|^["'`]/.test(value)) return `${name}=${value}`;
  if (!value.includes("'")) return `${name}='${value}'`;
  if (!/["\\$]/.test(value)) return `${name}="${value}"`;
  if (!value.includes('`')) return `${name}=\`${value}\``;
  return `${name}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;
}

const envText = (env: Record<string, string>): string => `${Object.entries(env).map(([k, v]) => envLine(k, v)).join('\n')}\n`;

export function credentialsText(env: Record<string, string>, environment: string): string {
  return `# Zugangsdaten (${environment})

> Von DevDeck erzeugt und aktuell gehalten. Nicht bearbeiten, nie committen oder weitergeben.
> Änderungen gehören in DevDeck: Projekt → Secrets.

~~~~env
${envText(env)}~~~~
`;
}

const hash = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

/** Merkt sich, welche Dateien DevDeck geschrieben hat (Pfad → Prüfsumme). Nur solche und nur unveränderte werden ersetzt oder gelöscht. */
const stateFile = (): string => path.join(path.dirname(activeConfigFile()), 'secret-files.json');

function readState(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeState(state: Record<string, string>): void {
  const file = stateFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

function readFile(file: string): Buffer | null {
  try {
    return fs.lstatSync(file).isFile() ? fs.readFileSync(file) : null;
  } catch {
    return null;
  }
}

/** Von DevDeck geschrieben und seither unverändert? */
export function isManagedSecretFile(file: string): boolean {
  const known = readState()[path.resolve(file)];
  const content = known ? readFile(file) : null;
  return content !== null && hash(content) === known;
}

/** Von DevDeck geschriebene Dateien unterhalb eines Ordners (relativ), z. B. um sie aus Backups herauszuhalten. */
export function managedSecretFilesIn(dir: string): string[] {
  const root = path.resolve(dir);
  return Object.keys(readState()).map((f) => path.relative(root, f)).filter((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

let windowsSid: string | null | undefined;

/** Windows kennt keine Dateimodi: Rechte auf den Benutzer, SYSTEM und Administratoren beschränken (Ordner auf D: sind sonst für alle lesbar). */
function restrictOnWindows(file: string): void {
  if (process.platform !== 'win32') return;
  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  try {
    windowsSid ??= /S-1-[\d-]+/.exec(execFileSync(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }))?.[0] ?? null;
    if (!windowsSid) throw new Error('Benutzerkennung nicht ermittelbar');
    execFileSync(path.join(system32, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${windowsSid}:F`, '*S-1-5-18:F', '*S-1-5-32-544:F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
  } catch (err) {
    log.warn(`Zugriffsrechte von ${file} ließen sich nicht einschränken: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface AppliedSecrets extends Record<string, unknown> {
  files: string[];
  conflicts: Array<{ file: string; reason: string }>;
  removed: string[];
}

/**
 * Secret-Dateien eines Workspaces dem Soll angleichen: schreiben, erneuern, nicht mehr Gewünschtes löschen.
 * Eigene oder geänderte Dateien bleiben unangetastet und werden gemeldet (außer mit `overwrite`). Was Git versionieren würde, wird nie geschrieben.
 */
export async function applySecretFiles(
  workspacePath: string,
  data: Pick<SecretsFetchResponse, 'mode' | 'environment' | 'env' | 'files'> | null,
  options: { envTarget?: string; overwrite?: boolean } = {},
): Promise<AppliedSecrets> {
  const wanted = new Map<string, Buffer>();
  if (data) {
    const hasEnv = Object.keys(data.env ?? {}).length > 0;
    if (hasEnv && writesEnvFile(data.mode)) wanted.set(path.basename(options.envTarget ?? '.env'), Buffer.from(envText(data.env)));
    if (hasEnv && writesCredentialsFile(data.mode)) wanted.set(CREDENTIALS_FILE, Buffer.from(credentialsText(data.env, data.environment)));
    for (const file of data.files ?? []) {
      const name = path.basename(file.target_path);
      if (!wanted.has(name)) wanted.set(name, Buffer.from(file.content_base64, 'base64'));
    }
  }

  const state = readState();
  const result: AppliedSecrets = { files: [], conflicts: [], removed: [] };
  const root = path.resolve(workspacePath);
  const repo = await isGitRepo(root);
  const existing = fs.readdirSync(root);

  for (const [name, content] of wanted) {
    const target = path.join(root, name);
    const skip = (reason: string): void => void result.conflicts.push({ file: name, reason });
    // Gleicher Name in anderer Schreibweise (CREDENTIALS.md): unter Windows/macOS dieselbe Datei, unter Linux wären es verwirrend zwei
    const variant = existing.find((n) => n !== name && n.toLowerCase() === name.toLowerCase());
    if (variant) {
      skip(`„${variant}“ ist schon vorhanden und bleibt unverändert`);
      continue;
    }
    if (repo) {
      if ((await git(root, ['ls-files', '--error-unmatch', '--', name])).code === 0) {
        skip('Die Datei ist in Git versioniert – Secrets würden mit dem nächsten Commit veröffentlicht');
        continue;
      }
      ensureGitExclude(root, [`/${name}`]);
      if ((await git(root, ['check-ignore', '-q', '--', name])).code !== 0) {
        skip('Git würde die Datei nicht ignorieren – bitte in .gitignore eintragen');
        continue;
      }
    }
    const current = readFile(target);
    if (current?.equals(content)) {
      restrictOnWindows(target);
    } else {
      if (existing.includes(name) && !options.overwrite && !(current && state[target] === hash(current))) {
        skip(state[target] ? 'Auf der Maschine geändert – nicht überschrieben' : 'Eigene Datei auf der Maschine – nicht überschrieben');
        continue;
      }
      writeFileSafe(root, name, content, { mode: 0o600, onCreate: restrictOnWindows });
    }
    state[target] = hash(content);
    writeState(state);
    result.files.push(name);
  }

  for (const file of Object.keys(state)) {
    if (path.dirname(file) !== root || wanted.has(path.basename(file))) continue;
    const content = readFile(file);
    if (content && hash(content) === state[file]) {
      assertRealInside(root, file);
      fs.rmSync(file);
      result.removed.push(path.basename(file));
    } else if (content) {
      result.conflicts.push({ file: path.basename(file), reason: 'Nicht mehr freigegeben, aber auf der Maschine geändert – bitte selbst löschen' });
    }
    delete state[file];
    writeState(state);
  }
  return result;
}
