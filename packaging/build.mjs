#!/usr/bin/env node
/**
 * Baut den Inhalt der Agent-Pakete: node + Agent + Abhängigkeiten als Ordner (für Setup.exe/.pkg) und als tar.gz (für Agent-Updates).
 *   node packaging/build.mjs --target win32-x64 --out release [--node <Pfad>]
 * Node.js wird von nodejs.org geladen und gegen die Prüfsumme in packaging/node.json geprüft; --node nimmt stattdessen ein vorhandenes (nur für Tests).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? null : process.argv[i + 1]; };
const target = arg('target');
const out = path.resolve(arg('out') ?? 'release');
const node = JSON.parse(fs.readFileSync(path.join(repo, 'packaging', 'node.json'), 'utf8'));
const dist = node.files[target];
if (!dist) throw new Error(`Unbekanntes Ziel: ${target} (möglich: ${Object.keys(node.files).join(', ')})`);
const windows = target.startsWith('win32');
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

const { CURRENT_AGENT_VERSION: version } = await import(pathToFileURL(path.join(repo, 'packages', 'shared', 'dist', 'protocol.js')).href);
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const stage = path.join(out, `stage-${target}`);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

// Node.js
const nodeFile = path.join(stage, windows ? 'node.exe' : 'node');
if (arg('node')) {
  fs.copyFileSync(arg('node'), nodeFile);
} else {
  const res = await fetch(`https://nodejs.org/dist/${node.version}/${dist.name}`);
  if (!res.ok) throw new Error(`Node.js: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const sha = createHash('sha256').update(data).digest('hex');
  if (sha !== dist.sha256) throw new Error(`Prüfsumme von ${dist.name} stimmt nicht: ${sha}`);
  const tmp = path.join(out, `node-${target}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, dist.name), data);
  execFileSync(tar, ['-xf', path.join(tmp, dist.name), '-C', tmp]);
  const dir = path.join(tmp, dist.name.replace(/\.(zip|tar\.gz)$/, ''));
  fs.copyFileSync(windows ? path.join(dir, 'node.exe') : path.join(dir, 'bin', 'node'), nodeFile);
  fs.copyFileSync(path.join(dir, 'LICENSE'), path.join(stage, 'LICENSE-node.txt'));
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (!windows) fs.chmodSync(nodeFile, 0o755);

// Agent, gleiche Ordnerstruktur wie im Repository
const copyPackage = (name, dest) => {
  const src = path.join(repo, 'packages', name);
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(src, 'package.json'), path.join(dest, 'package.json'));
  fs.cpSync(path.join(src, 'dist'), path.join(dest, 'dist'), { recursive: true, filter: (f) => !/\.(map|d\.ts|tsbuildinfo)$/.test(f) });
};
copyPackage('agent', path.join(stage, 'packages', 'agent'));
copyPackage('shared', path.join(stage, 'node_modules', '@devdeck', 'shared'));
fs.cpSync(path.join(repo, 'node_modules', 'yaml'), path.join(stage, 'node_modules', 'yaml'), { recursive: true });
fs.copyFileSync(path.join(repo, 'LICENSE'), path.join(stage, 'LICENSE.txt'));
fs.writeFileSync(path.join(stage, 'install.json'), `${JSON.stringify({ kind: 'package', version, commit }, null, 2)}\n`);
if (!windows) {
  for (const f of ['einrichten.command', 'deinstallieren.command']) {
    fs.copyFileSync(path.join(repo, 'packaging', 'macos', f), path.join(stage, f));
    fs.chmodSync(path.join(stage, f), 0o755);
  }
}

execFileSync(tar, ['-czf', path.join(out, `devdeck-agent-${target}.tar.gz`), '-C', stage, ...fs.readdirSync(stage)]);
console.log(`${target}: Agent ${version} (${commit}) → ${stage}`);
