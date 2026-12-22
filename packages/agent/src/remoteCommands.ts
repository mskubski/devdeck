import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppError, MAX_COMMAND_LENGTH, MAX_COMMAND_OUTPUT, MAX_COMMAND_TIMEOUT_SECONDS, type RemoteCommandResult } from '@devdeck/shared';
import { activeConfigFile } from './config.js';
import { resolveExecutable, spawnEnv } from './executables.js';

/**
 * Freie Befehle aus DevDeck (`command.run`). Standard: AUS. Die Freischaltung liegt in einer eigenen Datei auf der Maschine und
 * lässt sich nur lokal ändern (`commands on|off`) – es gibt bewusst keine Agent-Aktion dafür, damit ein übernommener Server
 * sich nicht selbst freischalten kann. Sie wird vor jedem Befehl frisch gelesen: `commands off` wirkt sofort.
 */
export interface CommandOptIn {
  enabled: boolean;
  /** Ende einer befristeten Freischaltung (ISO) oder null = unbefristet */
  expires_at: string | null;
  /** Warum trotz Datei nicht freigeschaltet (z. B. unsichere Dateirechte) */
  problem?: string;
}

const OFF: CommandOptIn = { enabled: false, expires_at: null };

export function optInFile(configPath = activeConfigFile()): string {
  return path.join(path.dirname(configPath), 'remote-commands.json');
}

export function readOptIn(file = optInFile(), now = Date.now()): CommandOptIn {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return { ...OFF, problem: 'Freischaltung ist keine normale Datei' };
    if (process.platform !== 'win32') {
      if (st.uid !== process.getuid?.()) return { ...OFF, problem: 'Freischaltung gehört einem anderen Benutzer' };
      if ((st.mode & 0o022) !== 0) return { ...OFF, problem: 'Freischaltung ist für andere Benutzer beschreibbar' };
    }
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { enabled?: unknown; expires_at?: unknown };
    if (raw.enabled !== true) return OFF;
    if (raw.expires_at === null || raw.expires_at === undefined) return { enabled: true, expires_at: null };
    const end = typeof raw.expires_at === 'string' ? Date.parse(raw.expires_at) : NaN;
    return Number.isFinite(end) && end > now ? { enabled: true, expires_at: new Date(end).toISOString() } : OFF;
  } catch {
    return OFF; // fehlt oder unlesbar = aus
  }
}

export function writeOptIn(enabled: boolean, hours: number | null = null, file = optInFile()): CommandOptIn {
  if (!enabled) {
    fs.rmSync(file, { force: true });
    return OFF;
  }
  const expires_at = hours === null ? null : new Date(Date.now() + hours * 3_600_000).toISOString();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true }); // nie durch einen Symlink oder in eine Datei mit fremden Rechten schreiben
  fs.writeFileSync(file, `${JSON.stringify({ enabled: true, expires_at, enabled_at: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return readOptIn(file);
}

/** Umgebung ohne DevDeck-Variablen und ohne Werte, die nach Zugangsdaten aussehen (sie könnten sonst in der Ausgabe landen). */
export function commandEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (/^DEVDECK_/i.test(k) || /TOKEN|SECRET|PASSW|API_?KEY|CREDENTIAL|PRIVATE_KEY/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, TERM: 'dumb', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' };
}

/** Farbcodes und Steuerzeichen (außer Zeilenumbruch/Tab) entfernen. */
export function cleanOutput(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (c) => (c === '\r' ? '\n' : ''));
}

function shellFor(command: string): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    const script = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8\n"
      + `${command}\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`;
    return {
      file: resolveExecutable('powershell') ?? 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    };
  }
  // Login-Shell wie im Terminal (PATH aus ~/.profile); ~/.local/bin ergänzt, weil dort z. B. `claude` liegt. Der Befehl ist ein eigenes Argument.
  const bash = resolveExecutable('bash');
  return { file: bash ?? '/bin/sh', args: ['-lc', 'PATH="$PATH:$HOME/.local/bin"; eval "$1"', 'devdeck', command] };
}

/** Führt den Befehl im Home-Ordner aus: ohne Eingabe, mit Zeitlimit (danach wird der ganze Prozessbaum beendet) und begrenzter Ausgabe. */
export function runCommand(command: string, timeoutMs: number, cwd = os.homedir()): Promise<RemoteCommandResult> {
  const { file, args } = shellFor(command);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const posix = process.platform !== 'win32';
    const child = spawn(file, args, { cwd, env: commandEnv(spawnEnv()), stdio: ['ignore', 'pipe', 'pipe'], detached: posix, windowsHide: true });
    let output = Buffer.alloc(0);
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const collect = (chunk: Buffer): void => {
      output = Buffer.concat([output, chunk]);
      if (output.length > MAX_COMMAND_OUTPUT) {
        output = output.subarray(output.length - MAX_COMMAND_OUTPUT); // das Ende zählt (Fehlermeldungen)
        truncated = true;
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        exit_code: code,
        signal,
        timed_out: timedOut,
        truncated,
        output: cleanOutput(output.toString('utf8')),
        duration_ms: Date.now() - started,
      });
    };
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new AppError('INTERNAL', `Shell konnte nicht gestartet werden: ${err.message}`));
    });
    child.on('close', finish);
    // Im Hintergrund gestartete Prozesse halten die Ausgabe offen – nicht auf sie warten
    child.on('exit', (code, signal) => setTimeout(() => finish(code, signal), 1_000));
  });
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
    } else {
      process.kill(-pid, 'SIGKILL'); // eigene Prozessgruppe (detached)
    }
  } catch {
    /* schon beendet */
  }
}

/** Prüft den Auftrag; der Agent verlässt sich nicht auf die Prüfungen des Servers. */
export function validateCommand(payload: Record<string, unknown>): { command: string; timeoutMs: number } {
  const { command, timeout_seconds: timeout } = payload;
  if (typeof command !== 'string' || command.trim() === '' || command.length > MAX_COMMAND_LENGTH || command.includes('\0')) {
    throw new AppError('VALIDATION', `Befehl fehlt oder ist länger als ${MAX_COMMAND_LENGTH} Zeichen`);
  }
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_COMMAND_TIMEOUT_SECONDS) {
    throw new AppError('VALIDATION', 'Ungültiges Zeitlimit');
  }
  return { command: command.replace(/\r\n/g, '\n'), timeoutMs: timeout * 1000 };
}
