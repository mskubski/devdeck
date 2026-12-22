import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CURRENT_AGENT_VERSION } from '@devdeck/shared';

/** Laufzeit-Konfiguration des DevDeck Agent (enthält Maschinen-Token, Modus 0600). */
export interface AgentConfig {
  serverUrl: string;
  machineId: string | null;
  machineToken: string | null;
  localToken: string;
  workspaceRoot: string;
  localPort: number;
  agentVersion: string;
}

export const AGENT_VERSION = CURRENT_AGENT_VERSION;

export function defaultConfigPath(): string {
  return process.env.DEVDECK_AGENT_CONFIG ?? path.join(os.homedir(), '.devdeck', 'agent.json');
}

export function defaultWorkspaceRoot(): string {
  return process.env.DEVDECK_WORKSPACE_ROOT ?? path.join(os.homedir(), 'Development');
}

const SYSTEM_DIRS_POSIX = ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys', '/root', '/var', '/opt', '/System', '/Library', '/Applications', '/private'];
const SYSTEM_DIRS_WIN = ['windows', 'program files', 'program files (x86)', 'programdata'];

/**
 * Ein Workspace-Root darf nie so gewählt werden, dass er das Dateisystem-Root, das Home-Verzeichnis (oder dessen Elternordner),
 * Zugangsdaten-Ordner im Home oder Systemordner umfasst: Alle Pfadprüfungen der Agent-Aktionen hängen am Root.
 * Wird er vom Server geändert, würde ein zu weiter Root jedem Auftrag Zugriff auf beliebige Ordner (z. B. ~/.ssh) geben.
 * Gibt einen Hinweistext zurück, wenn der Pfad ungeeignet ist, sonst null.
 */
export function workspaceRootProblem(rootPath: string, home = os.homedir(), platform: NodeJS.Platform = process.platform): string | null {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const norm = (x: string): string => (win ? x.toLowerCase() : x);
  const contains = (parent: string, child: string): boolean => {
    const rel = p.relative(norm(parent), norm(child));
    return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
  };
  const root = p.resolve(rootPath);
  if (p.parse(root).root === root) return 'Das oberste Verzeichnis eines Laufwerks bzw. Dateisystems ist als Workspace-Root nicht erlaubt';
  const homeResolved = p.resolve(home);
  if (contains(root, homeResolved)) {
    return 'Der Workspace-Root darf nicht das Home-Verzeichnis oder dessen Elternordner sein – wähle einen Unterordner (z. B. ~/Development)';
  }
  for (const sensitive of ['.ssh', '.gnupg', '.aws', '.config', '.devdeck']) {
    if (contains(p.join(homeResolved, sensitive), root)) return `Der Ordner ${sensitive} im Home-Verzeichnis ist als Workspace-Root nicht erlaubt`;
  }
  if (win) {
    const parts = root.split(/[\\/]+/).filter(Boolean).map((x) => x.toLowerCase());
    if (parts[1] && SYSTEM_DIRS_WIN.includes(parts[1])) return 'Systemordner sind als Workspace-Root nicht erlaubt';
  } else if (SYSTEM_DIRS_POSIX.some((d) => root === d || root.startsWith(`${d}/`))) {
    return 'Systemordner sind als Workspace-Root nicht erlaubt';
  }
  return null;
}

/** Loopback-/Localhost-Hosts: Klartext-HTTP bleibt auf der eigenen Maschine und ist unkritisch. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '127.0.0.1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * Prüft die Server-URL auf unverschlüsseltes HTTP außerhalb von Loopback: Bearer-Token, Secrets und Befehle wären im Netz
 * mitlesbar/manipulierbar. Standard: nur Warnung (bestehende LAN-Setups mit http://192.168.x.x laufen weiter);
 * mit DEVDECK_REQUIRE_HTTPS=1 wird die Verbindung abgelehnt. Gibt null zurück, wenn alles in Ordnung ist.
 */
export function insecureServerUrlProblem(
  serverUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): { refuse: boolean; message: string } | null {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return null; // ungültige URLs fallen später beim Verbinden auf
  }
  if (url.protocol !== 'http:' || isLoopbackHost(url.hostname)) return null;
  const refuse = env.DEVDECK_REQUIRE_HTTPS === '1';
  return {
    refuse,
    message:
      `Server-URL ${serverUrl} nutzt unverschlüsseltes HTTP außerhalb von localhost: Agent-Token, Secrets und Befehle sind im Netzwerk ` +
      'mitlesbar und manipulierbar. Empfohlen: https:// über einen Reverse-Proxy. ' +
      (refuse ? 'Abgelehnt, weil DEVDECK_REQUIRE_HTTPS=1 gesetzt ist.' : 'Zum Erzwingen DEVDECK_REQUIRE_HTTPS=1 setzen.'),
  };
}

export function loadAgentConfig(configPath = defaultConfigPath()): AgentConfig | null {
  if (!fs.existsSync(configPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<AgentConfig>;
    return {
      serverUrl: (raw.serverUrl ?? 'http://127.0.0.1:8080').replace(/\/+$/, ''),
      machineId: raw.machineId ?? null,
      machineToken: raw.machineToken ?? null,
      localToken: raw.localToken ?? '',
      workspaceRoot: raw.workspaceRoot ?? defaultWorkspaceRoot(),
      localPort: Number(raw.localPort ?? 7420),
      agentVersion: AGENT_VERSION,
    };
  } catch {
    return null;
  }
}

let activeConfigPath: string | null = null;

/** Merkt sich den Pfad der laufenden Konfiguration (für Änderungen zur Laufzeit). */
export function setActiveConfigPath(configPath: string): void {
  activeConfigPath = configPath;
}

/** Pfad der laufenden Konfiguration (sonst der Standardpfad). */
export function activeConfigFile(): string {
  return activeConfigPath ?? defaultConfigPath();
}

export function saveAgentConfig(
  config: AgentConfig,
  configPath = activeConfigPath ?? defaultConfigPath(),
): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    /* Windows kennt keine POSIX-Modi */
  }
}
