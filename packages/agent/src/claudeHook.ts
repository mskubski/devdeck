#!/usr/bin/env node
/**
 * Wird von Claude Code bei Session-Ereignissen gestartet (Eintrag in `.claude/settings.local.json`, siehe claudeHooks.ts):
 * `node claudeHook.js <agent.json> <workspace-id>`. Gibt nur Ereignisart, Session-Kennung und Transcript-Pfad an den lokalen Agent weiter,
 * nie Prompts oder Antworten. Bleibt immer still (Ausgaben würden in Claudes Kontext landen) und endet immer mit 0, damit es Claude nie stört.
 */
import fs from 'node:fs';
import http from 'node:http';

const done = (): never => process.exit(0);
setTimeout(done, 4000).unref();
process.on('uncaughtException', done);

const [configPath, workspaceId] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(0, 'utf8')) as Record<string, unknown>;
const config = JSON.parse(fs.readFileSync(configPath!, 'utf8')) as { localPort?: number; localToken?: string };
const body = JSON.stringify({
  workspace_id: workspaceId,
  event: input.hook_event_name,
  session_id: input.session_id,
  transcript_path: input.transcript_path,
});
const req = http.request(
  {
    host: '127.0.0.1',
    port: config.localPort ?? 7420,
    path: '/hooks/claude',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-DevDeck-Local-Token': config.localToken ?? '' },
  },
  (res) => { res.resume(); res.on('end', done); },
);
req.on('error', done);
req.end(body);
