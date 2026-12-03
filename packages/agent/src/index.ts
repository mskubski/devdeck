import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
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
import { ServerClient } from './client.js';
import { startHeartbeat } from './heartbeat.js';
import { startWorker } from './worker.js';
import { startSessionScanner } from './sessionScanner.js';
import { startLocalApi } from './localApi.js';
import { log, logFilePath } from './logger.js';
import { installGracefulShutdown, installProcessGuards } from './processGuards.js';
import { getAutostart, setAutostart, startInBackground } from './autostart.js';
import './actions/all.js';
import { recordRunningHead } from './actions/agentUpdate.js';

interface CliArgs {
  command: 'start' | 'enroll' | 'status' | 'autostart' | 'start-background';
  server?: string;
  token?: string;
  name?: string;
  workspaceRoot?: string;
  configPath: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { command: 'start', configPath: defaultConfigPath() };
  const [cmd, ...rest] = argv;
  if (cmd === 'enroll' || cmd === 'status' || cmd === 'start' || cmd === 'autostart' || cmd === 'start-background') args.command = cmd;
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
  const local = startLocalApi(config);
  const heartbeat = startHeartbeat(config);
  const worker = startWorker(config);
  const scanner = startSessionScanner(config);

  log.info(
    `läuft – Server: ${config.serverUrl}, Maschine: ${config.machineId}, ` +
      `Workspace-Root: ${config.workspaceRoot}, Lokal: 127.0.0.1:${config.localPort}, ` +
      `Log: ${logFilePath()}`,
  );

  installGracefulShutdown(async () => {
    heartbeat.stop();
    worker.stop();
    scanner.stop();
    await local.close();
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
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
