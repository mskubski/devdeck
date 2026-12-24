import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeConfigFile } from './config.js';
import { git } from './git.js';
import { writeFileSafe } from './safeWrite.js';

const FILE = '.claude/settings.local.json';
const SCRIPT = 'claudeHook.js';
/** Nur Nachrichten, bei denen Claude wirklich auf den Menschen wartet (nicht „Aufgabe fertig“). */
const WAITING = 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input';
const EVENTS: Array<{ event: string; matcher?: string }> = [
  { event: 'SessionStart' }, { event: 'UserPromptSubmit' }, { event: 'Notification', matcher: WAITING }, { event: 'Stop' }, { event: 'SessionEnd' },
];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const isOurs = (handler: unknown): boolean =>
  isObject(handler) && Array.isArray(handler.args) && handler.args.some((a) => typeof a === 'string' && path.basename(a.replace(/\\/g, '/')) === SCRIPT);

/** Einstellungen ohne unsere Einträge; fremde Hooks bleiben unverändert. */
function withoutOurs(settings: Json): Json {
  if (!isObject(settings.hooks)) return settings;
  const hooks: Json = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const kept = groups.flatMap((g: unknown) => {
      if (!isObject(g) || !Array.isArray(g.hooks) || !g.hooks.some(isOurs)) return [g];
      const rest = g.hooks.filter((h) => !isOurs(h));
      return rest.length ? [{ ...g, hooks: rest }] : [];
    });
    if (kept.length) hooks[event] = kept;
  }
  const { hooks: _old, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

export interface HookTarget {
  node?: string;
  script?: string;
  configFile?: string;
}

export function hookSettings(settings: Json, workspaceId: string | null, target: HookTarget = {}): Json {
  const clean = withoutOurs(settings);
  if (!workspaceId) return clean;
  const node = target.node ?? process.execPath;
  const script = target.script ?? path.join(path.dirname(fileURLToPath(import.meta.url)), SCRIPT);
  const hooks: Json = isObject(clean.hooks) ? { ...clean.hooks } : {};
  for (const { event, matcher } of EVENTS) {
    // Direkter Programmaufruf ohne Shell; im Hintergrund, damit Claude nie wartet (nur das Ende muss vor dem Beenden durch sein)
    const handler = { type: 'command', command: node, args: [script, target.configFile ?? activeConfigFile(), workspaceId], timeout: 5, ...(event === 'SessionEnd' ? {} : { async: true }) };
    const existing = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    hooks[event] = [...existing, { ...(matcher ? { matcher } : {}), hooks: [handler] }];
  }
  return { ...clean, hooks };
}

/**
 * Claude-Hooks für den Live-Status in den Workspace eintragen oder entfernen. Die Datei ist persönlich und wird nie eingecheckt:
 * sie kommt in `.git/info/exclude`; ist sie im Repository versioniert oder nicht lesbar, bleibt sie unberührt.
 */
export async function applyClaudeHooks(workspacePath: string, workspaceId: string | null, enabled: boolean, target: HookTarget = {}): Promise<'installed' | 'removed' | 'unchanged' | 'skipped'> {
  const file = path.join(workspacePath, FILE);
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (raw === null && (!enabled || !workspaceId)) return 'unchanged';
  let current: unknown = {};
  try {
    if (raw?.trim()) current = JSON.parse(raw);
  } catch {
    return 'skipped';
  }
  if (!isObject(current) || (current.hooks !== undefined && !isObject(current.hooks))) return 'skipped';
  if ((await git(workspacePath, ['ls-files', '--error-unmatch', '--', FILE], 10_000)).code === 0) return 'skipped';

  const next = hookSettings(current, enabled ? workspaceId : null, target);
  if (JSON.stringify(next) === JSON.stringify(current)) return 'unchanged';
  if (Object.keys(next).length === 0) {
    fs.rmSync(file, { force: true });
    return 'removed';
  }
  if (enabled) {
    const rel = await git(workspacePath, ['rev-parse', '--git-path', 'info/exclude'], 10_000);
    if (rel.code !== 0) return 'skipped';
    const exclude = path.resolve(workspacePath, rel.stdout.trim());
    const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    if (!text.split(/\r?\n/).includes(`/${FILE}`)) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}/${FILE}\n`);
    }
  }
  writeFileSafe(workspacePath, FILE, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return enabled ? 'installed' : 'removed';
}
