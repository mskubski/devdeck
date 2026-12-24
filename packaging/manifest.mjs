#!/usr/bin/env node
/** Update-Verzeichnis für installierte Agents: node packaging/manifest.mjs <Ordner mit den tar.gz> → agent-manifest.json */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'release');
const { CURRENT_AGENT_VERSION: version } = await import(new URL('../packages/shared/dist/protocol.js', import.meta.url).href);
const files = {};
for (const name of fs.readdirSync(dir)) {
  const m = /^devdeck-agent-(.+)\.tar\.gz$/.exec(name);
  if (m) files[m[1]] = { name, sha256: createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex') };
}
if (!Object.keys(files).length) throw new Error(`Keine Pakete in ${dir}`);
fs.writeFileSync(path.join(dir, 'agent-manifest.json'), `${JSON.stringify({ version, files }, null, 2)}\n`);
console.log(version, Object.keys(files).join(', '));
