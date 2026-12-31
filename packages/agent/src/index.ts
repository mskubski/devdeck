import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { hostname, userInfo } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AGENT_VERSION,
  defaultConfigPath,
  defaultWorkspaceRoot,
  insecureServerUrlProblem,
  loadAgentConfig,
  saveAgentConfig,
  setActiveConfigPath,
  type AgentConfig,
} from './config.js';
import { spawnTool } from '@devdeck/shared';
import { ServerClient } from './client.js';
import { runGitCredential } from './gitAccess.js';
import { fetchRunSecrets } from './secretRun.js';
import { startHeartbeat } from './heartbeat.js';
import { startWorker } from './worker.js';
import { startOutbox } from './backup/outbox.js';
import { startSessionScanner } from './sessionScanner.js';
import { startLocalApi } from './localApi.js';
import { log, logFilePath } from './logger.js';
import { installGracefulShutdown, installProcessGuards } from './processGuards.js';
import { getAutostart, refreshKeepAlive, setAutostart, startInBackground } from './autostart.js';
import { clearStopped, ensureRunning, KEEP_ALIVE_ENV, markStopped } from './keepAlive.js';
import './actions/all.js';
import { optInFile, readOptIn, writeOptIn } from './remoteCommands.js';
import { recordRunningHead } from './actions/agentUpdate.js';
import { cleanupPackageUpdate } from './packageInstall.js';
import { parseAnswers, runSetup, stopRunningAgent } from './setup.js';

interface CliArgs {
  command: 'start' | 'enroll' | 'status' | 'autostart' | 'start-background' | 'commands' | 'setup' | 'stop' | 'ensure-running' | 'run' | 'git-credential';
  server?: string;
  token?: string;
  name?: string;
  workspaceRoot?: string;
  configPath: string;
  answers?: string;
  workspace?: string;
  /** `run`: alles nach `--` */
  rest?: string[];
  /** `git-credential`: von Git angehängt (get|store|erase) */
  operation?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { command: 'start', configPath: defaultConfigPath() };
  const [cmd, ...rest] = argv;
  if (cmd === 'run') {
    const at = rest.indexOf('--');
    args.rest = at === -1 ? rest.splice(0) : rest.splice(at).slice(1);
  }
  if (cmd === 'git-credential') args.operation = rest.at(-1);
  if (cmd === 'enroll' || cmd === 'status' || cmd === 'start' || cmd === 'autostart' || cmd === 'start-background' || cmd === 'commands' || cmd === 'setup' || cmd === 'stop' || cmd === 'ensure-running' || cmd === 'run' || cmd === 'git-credential') args.command = cmd;
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i];
    const value = rest[i + 1];
    if (key === '--server' && value) {
      args.server = value;
      i += 1;
    } else if (key === '--token' && value) {
      args.token = value;
      i += 1;
    } else if (key === '--name' && value) {
      args.name = value;
      i += 1;
    } else if (key === '--workspace-root' && value) {
      args.workspaceRoot = value;
      i += 1;
    } else if (key === '--answers' && value) {
      args.answers = value;
      i += 1;
    } else if (key === '--workspace' && value) {
      args.workspace = value;
      i += 1;
    } else if (key === '--config' && value) {
      args.configPath = value;
      i += 1;
    }
  }
  return args;
}

function ensureConfig(args: CliArgs): AgentConfig {
  const existing = loadAgentConfig(args.configPath);
  const config: AgentConfig = existing ?? {
    serverUrl: (args.server ?? process.env.DEVDECK_SERVER_URL ?? 'http://127.0.0.1:8080').replace(
      /\/+$/,
      '',
    ),
    machineId: null,
    machineToken: null,
    localToken: randomBytes(24).toString('base64url'),
    workspaceRoot: defaultWorkspaceRoot(),
    localPort: Number(process.env.DEVDECK_LOCAL_PORT ?? 7420),
    agentVersion: AGENT_VERSION,
  };
  if (args.server) config.serverUrl = args.server.replace(/\/+$/, '');
  if (args.workspaceRoot) config.workspaceRoot = path.resolve(args.workspaceRoot);
  return config;
}

async function runEnroll(args: CliArgs): Promise<void> {
  const config = ensureConfig(args);
  const token = args.token ?? process.env.DEVDECK_ENROLLMENT_TOKEN;
  if (!token) {
    console.error(
      'Enrollment-Token fehlt. Erzeuge es in der DevDeck Web UI oder per CLI:\n' +
        '  devdeck machine enroll-token\n' +
        'und starte dann:\n' +
        '  devdeck-agent enroll --server https://devdeck.example --token <TOKEN>',
    );
    process.exitCode = 1;
    return;
  }
  const insecure = insecureServerUrlProblem(config.serverUrl);
  if (insecure) {
    console.warn(`[DevDeck Agent] WARNUNG: ${insecure.message}`);
    if (insecure.refuse) {
      process.exitCode = 1;
      return;
    }
  }
  const name = args.name ?? process.env.DEVDECK_MACHINE_NAME ?? hostname();
  const client = new ServerClient(config);
  const result = await client.enroll(token, name);
  saveAgentConfig(config, args.configPath);
  console.log(`[DevDeck Agent] Registriert als Maschine ${result.machine_id}`);
  console.log(`[DevDeck Agent] Konfiguration: ${args.configPath}`);
}

async function runStart(args: CliArgs): Promise<void> {
  const keepAliveStart = process.env[KEEP_ALIVE_ENV] === '1';
  delete process.env[KEEP_ALIVE_ENV]; // nicht an Befehle und den Nachfolger nach einem Update vererben
  const delay = Number(process.env.DEVDECK_START_DELAY_MS ?? 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  const config = ensureConfig(args);
  if (!config.machineToken || !config.machineId) {
    console.error(
      '[DevDeck Agent] Nicht enrolliert. Bitte zuerst ausführen:\n' +
        '  devdeck-agent enroll --server <URL> --token <Enrollment-Token>',
    );
    process.exitCode = 1;
    return;
  }
  const insecure = insecureServerUrlProblem(config.serverUrl);
  if (insecure) {
    log.warn(insecure.message);
    if (insecure.refuse) {
      console.error(`[DevDeck Agent] ${insecure.message}`);
      process.exitCode = 1;
      return;
    }
  }
  setActiveConfigPath(args.configPath);
  saveAgentConfig(config, args.configPath);
  installProcessGuards();

  await recordRunningHead();
  cleanupPackageUpdate();
  let shutdown: (() => Promise<void>) | null = null;
  const local = startLocalApi(config, () => void shutdown?.());
  if (!(await local.listen()) && keepAliveStart) {
    log.warn('Automatischer Neustart abgebrochen: Der lokale Port ist nicht frei, vermutlich läuft schon ein Agent.');
    process.exit(0);
  }
  clearStopped(args.configPath);
  // Nur für die normale Installation: Die Aufgabe ruft den Agent ohne eigenen Konfigurationspfad auf
  if (!process.env.DEVDECK_AGENT_CONFIG && args.configPath === defaultConfigPath()) {
    void refreshKeepAlive().catch((err: Error) => log.warn(`Automatischer Neustart nicht eingerichtet: ${err.message}`));
  }
  const heartbeat = startHeartbeat(config);
  const worker = startWorker(config);
  const scanner = startSessionScanner(config);
  const outbox = startOutbox(new ServerClient(config)); // Backup-Ergebnisse, die der Server noch nicht hat

  log.info(
    `läuft – Server: ${config.serverUrl}, Maschine: ${config.machineId}, ` +
      `Workspace-Root: ${config.workspaceRoot}, Lokal: 127.0.0.1:${config.localPort}, ` +
      `Log: ${logFilePath()}`,
  );

  shutdown = installGracefulShutdown(async () => {
    heartbeat.stop();
    worker.stop();
    scanner.stop();
    outbox.stop();
    await local.close();
  });
}

/** devdeck-agent commands on|off|status – Freischaltung für freie Befehle aus DevDeck; bewusst nur hier, nie vom Server aus. */
function runCommandsCli(args: CliArgs, argv: string[]): void {
  const sub = argv[0];
  const hoursAt = argv.indexOf('--hours');
  const hours = hoursAt === -1 ? null : Number(argv[hoursAt + 1]);
  if ((sub !== 'on' && sub !== 'off' && sub !== 'status') || (hours !== null && !(hours > 0 && hours <= 8760))) {
    console.error('Aufruf: node packages/agent/dist/index.js commands <on [--hours N]|off|status>');
    process.exitCode = 2;
    return;
  }
  if (sub === 'on' && process.getuid?.() === 0) {
    console.error('Nicht als root ausführen, sondern als der Benutzer, unter dem der Agent läuft (für root sind Befehle gesperrt).');
    process.exitCode = 1;
    return;
  }
  const file = optInFile(args.configPath);
  const state = sub === 'status' ? readOptIn(file) : writeOptIn(sub === 'on', hours, file);
  console.log(`Befehle aus DevDeck: ${state.enabled ? `freigeschaltet${state.expires_at ? ` bis ${new Date(state.expires_at).toLocaleString('de-DE')}` : ''}` : 'gesperrt'}`);
  if (state.problem) console.log(state.problem);
  if (sub === 'on' && state.enabled) {
    console.log(`Admins deines DevDeck-Servers können jetzt beliebige Befehle als Benutzer „${userInfo().username}“ ausführen. Sperren: commands off`);
    const url = loadAgentConfig(args.configPath)?.serverUrl;
    if (url && insecureServerUrlProblem(url)) console.log(`Achtung: ${url} ist unverschlüsselt – wer im selben Netz mitliest, könnte Befehle einschleusen. Empfohlen: HTTPS.`);
  }
}

/** devdeck-agent run -- <Befehl>: Befehl mit den Secrets des Projekts starten, in dessen Ordner man gerade steht. */
async function runWithSecrets(args: CliArgs): Promise<void> {
  const [program, ...rest] = args.rest ?? [];
  const config = loadAgentConfig(args.configPath);
  if (!program || !config?.machineToken) {
    console.error(program ? 'Dieser Agent ist noch nicht mit DevDeck verbunden.' : 'Aufruf: node packages/agent/dist/index.js run -- <Befehl> [Argumente]');
    process.exitCode = 2;
    return;
  }
  const { environment, env } = await fetchRunSecrets(new ServerClient(config), process.cwd());
  console.error(`[devdeck] ${Object.keys(env).length} Secret(s) aus „${environment}“ bereitgestellt.`);
  const child = spawnTool(program, rest, { cwd: process.cwd(), env: { ...process.env, ...env } });
  process.exitCode = await new Promise<number>((resolve) => {
    child.on('error', (err) => {
      console.error(`Befehl konnte nicht gestartet werden: ${err.message}`);
      resolve(127);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'run') {
    await runWithSecrets(args);
    return;
  }
  if (args.command === 'git-credential') {
    const config = loadAgentConfig(args.configPath);
    if (!config || !args.workspace) return;
    const { out, error } = await runGitCredential(new ServerClient(config), args.workspace, args.operation ?? '', await readStdin());
    if (error) console.error(`[DevDeck] Kein GitHub-Token: ${error}`);
    process.stdout.write(out);
    return;
  }
  if (args.command === 'enroll') {
    await runEnroll(args);
    return;
  }
  if (args.command === 'autostart') {
    // devdeck-agent autostart on|off|status – für die Installationsskripte und zur Handarbeit
    const sub = process.argv[3];
    if (sub !== 'on' && sub !== 'off' && sub !== 'status') {
      console.error('Aufruf: node packages/agent/dist/index.js autostart <on|off|status>');
      process.exitCode = 2;
      return;
    }
    const state = sub === 'status' ? await getAutostart() : await setAutostart(sub === 'on');
    console.log(`Autostart: ${state.enabled ? 'eingeschaltet' : 'ausgeschaltet'} (${state.method})`);
    if (state.detail) console.log(state.detail);
    return;
  }
  if (args.command === 'setup') {
    // Aufruf durch Setup.exe/.pkg. Die Antwortdatei enthält das einmalige Token und wird sofort gelöscht; das Ergebnis steht daneben.
    let text = '';
    if (args.answers) {
      text = fs.readFileSync(args.answers, 'utf8');
      fs.rmSync(args.answers, { force: true });
    }
    let message: string;
    try {
      message = await runSetup(parseAnswers(text), args.configPath);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
      process.exitCode = 1;
    }
    if (args.answers) fs.writeFileSync(`${args.answers}.result`, message);
    console.log(message);
    return;
  }
  if (args.command === 'ensure-running') {
    console.log(await ensureRunning(loadAgentConfig(args.configPath), { configPath: args.configPath }));
    return;
  }
  if (args.command === 'stop') {
    // Merker zuerst: Sonst könnte die geplante Aufgabe den Agent gleich wieder starten
    markStopped(args.configPath);
    const stopped = await stopRunningAgent(loadAgentConfig(args.configPath)).catch((err: unknown) => {
      clearStopped(args.configPath);
      throw err;
    });
    // Eine gerade wartende Prüfung sieht den Merker binnen einer Sekunde und gibt node.exe frei
    if (!stopped && process.platform === 'win32') await new Promise((r) => setTimeout(r, 1_500));
    console.log(stopped ? 'Agent beendet' : 'Es läuft kein Agent');
    return;
  }
  if (args.command === 'commands') {
    runCommandsCli(args, process.argv.slice(3));
    return;
  }
  if (args.command === 'start-background') {
    console.log(await startInBackground());
    return;
  }
  if (args.command === 'status') {
    const config = ensureConfig(args);
    console.log(
      JSON.stringify(
        {
          agent_version: AGENT_VERSION,
          node: process.version,
          entry: process.argv[1] ?? null,
          server_url: config.serverUrl,
          enrolled: Boolean(config.machineToken),
          machine_id: config.machineId,
          workspace_root: config.workspaceRoot,
          log_file: logFilePath(),
          config: args.configPath,
        },
        null,
        2,
      ),
    );
    return;
  }
  await runStart(args);
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    log.error(`Fehler: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
