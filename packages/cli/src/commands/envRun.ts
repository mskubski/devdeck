import { parseArgs, flagString } from '../args.js';
import { api, CliError } from '../client.js';
import { loadConfig, loadLocalAgent } from '../config.js';
import type { Ctx } from '../io.js';
import { resolveProject } from '../project.js';
import { spawnTool } from '@devdeck/shared';

interface SecretMeta {
  id: string;
  name: string;
  kind: string;
  environment: string;
}

/**
 * devdeck env run -- <befehl>: Secret-Werte der Umgebung nur in die Prozess-Umgebung des
 * Kindprozesses injizieren (nie auf Platte, nie in die Ausgabe). Jeder Abruf wird auditiert.
 */
export async function envRun(ctx: Ctx, argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args.rest.length === 0) throw new CliError('Aufruf: devdeck env run [--environment development] -- <befehl> [args]', 'USAGE', 2);
  const injected = (await fromAgent(ctx, args)) ?? (await fromServer(ctx, args));
  const [cmd, ...cmdArgs] = args.rest as [string, ...string[]];
  return new Promise<number>((resolve) => {
    const child = spawnTool(cmd, cmdArgs, {
      cwd: ctx.cwd,
      env: { ...ctx.env, ...injected },
    });
    child.on('error', (err) => {
      ctx.io.err(`Befehl konnte nicht gestartet werden: ${err.message}`);
      resolve(127);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}

type Args = ReturnType<typeof parseArgs>;

/** Ist das Projekt auf dieser Maschine eingerichtet, liefert der Agent die dafür freigegebenen Secrets – ohne Anmeldung der CLI. */
async function fromAgent(ctx: Ctx, args: Args): Promise<Record<string, string> | null> {
  const agent = loadLocalAgent(ctx.env);
  if (!agent || flagString(args, 'project') || ctx.env.DEVDECK_PROJECT) return null;
  let data: { environment: string; env: Record<string, string> } | undefined;
  try {
    const res = await fetch(`http://127.0.0.1:${agent.port}/secrets/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DevDeck-Local-Token': agent.token },
      body: JSON.stringify({ dir: ctx.cwd }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) data = ((await res.json()) as { data?: typeof data }).data;
  } catch {
    /* Agent läuft nicht: über die Anmeldung der CLI */
  }
  const wanted = flagString(args, 'environment');
  if (!data || (wanted && wanted !== data.environment)) return null;
  ctx.io.err(`[devdeck] ${Object.keys(data.env).length} Secret(s) aus "${data.environment}" injiziert (über den Agent).`);
  return data.env;
}

async function fromServer(ctx: Ctx, args: Args): Promise<Record<string, string>> {
  const config = loadConfig(ctx.env);
  const p = await resolveProject(config, ctx.cwd, { project: flagString(args, 'project'), env: ctx.env });
  const environment = flagString(args, 'environment') ?? 'development';
  const secrets = await api<SecretMeta[]>(
    config,
    'GET',
    `/api/projects/${p.projectId}/secrets?environment=${encodeURIComponent(environment)}&limit=500`,
  );
  const injected: Record<string, string> = {};
  let denied = 0;
  for (const s of secrets.filter((x) => x.kind === 'env')) {
    try {
      const v = await api<{ has_value: boolean; value?: string }>(
        config,
        'GET',
        `/api/projects/${p.projectId}/secrets/${s.id}/values`,
      );
      if (v.has_value && v.value !== undefined) injected[s.name] = v.value;
    } catch {
      denied++;
    }
  }
  ctx.io.err(`[devdeck] ${Object.keys(injected).length} Secret(s) aus "${environment}" injiziert${denied ? `, ${denied} ohne Berechtigung übersprungen` : ''}.`);
  return injected;
}
