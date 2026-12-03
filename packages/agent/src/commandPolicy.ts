/**
 * Befehls-Allowlist für Befehle aus dem Workspace-Manifest (`package_manager.install`, `deploy.install`).
 *
 * Das Manifest liegt im (fremden) Repository – ein Befehl daraus ist nicht vertrauenswürdig. Automatisch ausgeführt wird deshalb nur
 * ein kleiner Satz bekannter Installations-/Build-Befehle ohne frei wählbare Argumente. Alles andere wird NICHT ausgeführt, sondern
 * als „übersprungen“ gemeldet. Für npm/pnpm werden Lifecycle-Skripte der Abhängigkeiten standardmäßig abgeschaltet (`--ignore-scripts`),
 * für yarn/bun per Umgebungsvariable bzw. Standardverhalten.
 */

export interface CommandCheck {
  allowed: boolean;
  /** Warum der Befehl nicht automatisch ausgeführt wird (deutsch, für die Oberfläche). */
  reason?: string;
  cmd?: string;
  args?: string[];
  /** true, wenn für diesen Befehl Lifecycle-Skripte von Abhängigkeiten abgeschaltet werden. */
  scriptsDisabled?: boolean;
}

const TOKEN_RE = /^[A-Za-z0-9_.\/=:@+-]+$/;
const FILE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/;

const NODE_FLAGS = new Set([
  '--no-audit', '--no-fund', '--legacy-peer-deps', '--omit=dev', '--omit=optional', '--production', '--prod', '--prefer-offline',
  '--silent', '--no-progress', '--loglevel=error', '--frozen-lockfile', '--no-frozen-lockfile', '--immutable', '--non-interactive',
  '--ignore-scripts',
]);
const PIP_FLAGS = new Set(['--no-cache-dir', '--quiet', '-q', '--disable-pip-version-check', '--require-hashes', '--no-deps']);
const COMPOSER_FLAGS = new Set(['--no-dev', '--no-interaction', '-n', '--prefer-dist', '--optimize-autoloader', '-o', '--no-progress', '--no-scripts', '--quiet', '-q']);

const VENV_BIN_RE = /^\.?venv\/(?:bin|Scripts)\//;
const PIP_EXE_RE = /^(?:\.?venv\/(?:bin|Scripts)\/)?pip3?(?:\.exe)?$/;
const PY_EXE_RE = /^(?:\.?venv\/(?:bin|Scripts)\/)?(?:python3?|py)(?:\.exe)?$/;

const no = (reason: string): CommandCheck => ({ allowed: false, reason });

function safeFile(value: string | undefined): boolean {
  return Boolean(value) && FILE_RE.test(value!) && !value!.split('/').includes('..');
}

function flagsOk(args: string[], allowed: Set<string>): string | null {
  for (const a of args) if (!allowed.has(a)) return a;
  return null;
}

function checkPipArgs(exe: string, args: string[]): CommandCheck {
  if (args[0] !== 'install') return no('nur „pip install -r <Datei>“ ist erlaubt');
  const rest = args.slice(1);
  let reqFiles = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]!;
    if (a === '-r' || a === '--requirement') {
      if (!safeFile(rest[i + 1])) return no('pip: Requirements-Datei fehlt oder liegt nicht relativ im Workspace');
      reqFiles += 1;
      i += 1;
    } else if (!PIP_FLAGS.has(a)) {
      return no(`pip: Argument „${a}“ ist nicht erlaubt (nur „install -r <Datei>“)`);
    }
  }
  if (reqFiles === 0) return no('pip: ohne „-r <Datei>“ ist nur das Installieren aus einer Requirements-Datei erlaubt');
  return { allowed: true, cmd: exe, args };
}

/** Prüft einen Manifest-Installationsbefehl gegen die Allowlist und liefert die tatsächlich auszuführende Argumentliste. */
export function checkInstallCommand(command: string): CommandCheck {
  if (typeof command !== 'string' || command.trim() === '') return no('leerer Befehl');
  const tokens = command.trim().split(/\s+/);
  if (tokens.some((t) => !TOKEN_RE.test(t))) return no('enthält unzulässige Zeichen');
  const [exe, ...args] = tokens as [string, ...string[]];

  switch (exe) {
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun': {
      const sub = args[0] ?? (exe === 'yarn' ? 'install' : '');
      const rest = args[0] ? args.slice(1) : [];
      const installSubs = exe === 'npm' ? ['install', 'i', 'ci'] : exe === 'yarn' ? ['install'] : ['install', 'i'];
      if (installSubs.includes(sub)) {
        const bad = flagsOk(rest, NODE_FLAGS);
        if (bad) return no(`${exe}: Argument „${bad}“ ist nicht erlaubt (keine Paketnamen oder freien Optionen)`);
        const full = [...(args[0] ? args : [])];
        // Lifecycle-Skripte der Abhängigkeiten aus (yarn: per Umgebung, bun: Standard)
        if ((exe === 'npm' || exe === 'pnpm') && !full.includes('--ignore-scripts')) full.push('--ignore-scripts');
        return { allowed: true, cmd: exe, args: full, scriptsDisabled: true };
      }
      if ((sub === 'run' || (exe === 'npm' && sub === 'run-script')) && rest.length === 1 && rest[0] === 'build') {
        return { allowed: true, cmd: exe, args };
      }
      return no(`${exe} ${args.join(' ')}`.trim() + ' ist nicht erlaubt (erlaubt: install/ci, run build)');
    }
    case 'composer': {
      if (args[0] !== 'install') return no('composer: nur „install“ ist erlaubt');
      const bad = flagsOk(args.slice(1), COMPOSER_FLAGS);
      if (bad) return no(`composer: Argument „${bad}“ ist nicht erlaubt`);
      return { allowed: true, cmd: exe, args };
    }
    case 'dotnet': {
      if (args[0] !== 'restore') return no('dotnet: nur „restore“ ist erlaubt');
      const rest = args.slice(1);
      if (rest.length > 1 || (rest[0] !== undefined && !(safeFile(rest[0]) && /\.(?:sln|slnx|csproj|fsproj|vbproj)$/.test(rest[0])))) {
        return no('dotnet restore: nur ein optionaler Projekt-/Solution-Pfad im Workspace ist erlaubt');
      }
      return { allowed: true, cmd: exe, args };
    }
    case 'go': {
      if (args.length === 2 && args[0] === 'mod' && args[1] === 'download') return { allowed: true, cmd: exe, args };
      return no('go: nur „go mod download“ ist erlaubt');
    }
    case 'cargo': {
      if (args[0] === 'fetch' && flagsOk(args.slice(1), new Set(['--locked'])) === null) return { allowed: true, cmd: exe, args };
      return no('cargo: nur „cargo fetch“ ist erlaubt');
    }
    default:
      break;
  }

  if (PIP_EXE_RE.test(exe)) return checkPipArgs(exe, args);
  if (PY_EXE_RE.test(exe)) {
    if (args[0] === '-m' && args[1] === 'pip') {
      const r = checkPipArgs(exe, args.slice(2));
      return r.allowed ? { allowed: true, cmd: exe, args } : r;
    }
    return no('Python-Skripte werden nicht automatisch ausgeführt (erlaubt: python -m pip install -r <Datei>)');
  }
  if (VENV_BIN_RE.test(exe)) return no(`„${exe}“ ist kein erlaubter Befehl`);
  return no(`„${exe}“ steht nicht auf der Liste erlaubter Installationsbefehle (npm, pnpm, yarn, bun, pip, composer, dotnet restore, go mod download, cargo fetch)`);
}

/** Umgebungsvariablen, die nie an Kindprozesse mit fremdem Code (Installation, Build, Update) weitergegeben werden. */
const SECRET_ENV_RE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|AUTH|COOKIE|SESSION|VAULT)/i;

/** Kopie der Umgebung ohne Tokens/Secrets und ohne DEVDECK_*-Variablen (Agent-Token, Admin-Passwort, Vault-Schlüssel …). */
export function sanitizedEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (/^DEVDECK_/i.test(key) || SECRET_ENV_RE.test(key)) continue;
    out[key] = value;
  }
  return out;
}

/** Umgebung für Installationen aus fremden Manifests: bereinigt und ohne Lifecycle-Skripte der Abhängigkeiten. */
export function installEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...sanitizedEnv(base), npm_config_ignore_scripts: 'true', YARN_ENABLE_SCRIPTS: 'false' };
}
