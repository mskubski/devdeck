#!/usr/bin/env node
/**
 * Probiert ein gebautes Installationsprogramm auf einer Wegwerf-Maschine (GitHub Actions) aus: gegen einen nachgestellten DevDeck-Server
 * installieren und anmelden, darüber installieren, deinstallieren. Verändert die Installation des Benutzers – nie auf einem echten Rechner starten.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

if (!process.env.CI) throw new Error('Nur für CI-Maschinen gedacht');
const [platform, installer] = process.argv.slice(2);
const windows = platform === 'win32';
const root = windows ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Dev Deck Agent') : path.join(os.homedir(), 'Library', 'DevDeckAgent');
const node = path.join(root, windows ? 'node.exe' : 'node');
const entry = path.join(root, 'packages', 'agent', 'dist', 'index.js');
const config = path.join(os.homedir(), '.devdeck', 'agent.json');
const setupLog = path.join(os.tmpdir(), 'devdeck-setup.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (ok, text) => { if (!ok) { console.error(`FEHLER: ${text}`); for (const f of [path.join(os.homedir(), '.devdeck', 'agent.log'), setupLog]) { try { console.error(`--- ${f}\n${fs.readFileSync(f, 'utf8').slice(-3000)}`); } catch { /* kein Log */ } } process.exit(1); } console.log(`ok: ${text}`); };
const until = async (fn, text) => { for (let i = 0; i < 120; i += 1) { if (await fn()) return assert(true, text); await sleep(500); } assert(false, text); };

const TOKEN = 'smoke-test-token-1234';
const enrolls = [];
let contacts = 0;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data })); };
    if (req.url === '/api/agent/enroll') { enrolls.push(JSON.parse(raw)); return send(201, { machine_id: 'm1', machine_token: 'mt1' }); }
    contacts += 1;
    if (req.url === '/api/agent/heartbeat') return send(200, {});
    if (req.url.startsWith('/api/agent/commands')) return void setTimeout(() => send(200, []), 3_000); // wie der echte Server: warten, sonst fragt der Agent pausenlos
    return send(200, []);
  });
});
await new Promise((r) => server.listen(18099, '127.0.0.1', r));
const code = `http://127.0.0.1:18099#${TOKEN}`;

// Asynchron starten: Der Testserver muss währenddessen antworten
const { spawn } = await import('node:child_process');
const run = (file, args) => new Promise((resolve) => {
  const p = spawn(file, args, { stdio: 'inherit' });
  const timer = setTimeout(() => { console.error(`Zeitüberschreitung: ${file}`); p.kill(); }, 4 * 60_000);
  p.on('exit', (c) => { clearTimeout(timer); resolve(c); });
});
const install = (extra = []) => (windows
  ? run(path.resolve(installer), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${setupLog}`, `/DIR=${root}`, ...extra])
  : run('installer', ['-pkg', path.resolve(installer), '-target', 'CurrentUserHomeDirectory']));

assert((await install(windows ? [`/CODE=${code}`, '/NAME=Test PC'] : [])) === 0, 'Installation läuft durch');
const status = JSON.parse(execFileSync(node, [entry, 'status'], { encoding: 'utf8' }));
assert(status.agent_version === process.env.VERSION, `installierte Version ${status.agent_version} mit ${status.node}`);
if (!windows) {
  // Unter macOS fragt ein Fenster nach dem Code; hier direkt beantworten
  spawnSync('pkill', ['-f', 'einrichten.command']);
  const answers = path.join(os.tmpdir(), 'answers.txt');
  fs.writeFileSync(answers, `code=${code}\nname=Test PC\nworkspace=${path.join(os.homedir(), 'Development')}\nautostart=1\n`);
  assert((await run(node, [entry, 'setup', '--answers', answers])) === 0, 'Einrichtung');
  assert(!fs.existsSync(answers), 'Antwortdatei gelöscht');
}
await until(() => contacts > 0, 'Agent läuft und meldet sich beim Server');
assert(enrolls.length === 1 && JSON.stringify(enrolls[0]).includes(TOKEN) && JSON.stringify(enrolls[0]).includes('Test PC'), 'mit Code und Name angemeldet');
const autostart = () => execFileSync(node, [entry, 'autostart', 'status'], { encoding: 'utf8' });
assert(autostart().includes('eingeschaltet'), 'Autostart eingeschaltet');

const before = fs.readFileSync(config, 'utf8');
contacts = 0;
assert((await install()) === 0, 'erneute Installation über den laufenden Agent');
await until(() => contacts > 0, 'Agent läuft wieder');
assert(enrolls.length === 1 && JSON.parse(before).machineToken === JSON.parse(fs.readFileSync(config, 'utf8')).machineToken, 'Anmeldung blieb erhalten');

if (windows) {
  // Den Autostart-Eintrag so ausführen, wie Windows es bei der Anmeldung tut (Ordner mit Leerzeichen)
  assert((await run(node, [entry, 'stop'])) === 0, 'Agent beendet');
  const value = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'DevDeckAgent'], { encoding: 'utf8' }).split('REG_SZ')[1].trim();
  contacts = 0;
  spawn('powershell.exe', [value.replace(/^powershell\.exe /, '')], { windowsVerbatimArguments: true, stdio: 'ignore' });
  await until(() => contacts > 0, 'Autostart-Eintrag startet den Agent');

  // Von außen beendet (wie durch ein Node.js-Update): Die geplante Aufgabe muss ihn zurückholen
  assert(!autostart().includes('geplante Aufgabe fehlt'), 'geplante Aufgabe angelegt');
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process node | Where-Object { $_.Path -eq '${node}' } | Stop-Process -Force`]);
  contacts = 0;
  assert((await run(node, [entry, 'ensure-running'])) === 0, 'Prüfung der geplanten Aufgabe');
  await until(() => contacts > 0, 'beendeter Agent läuft wieder');
}

assert((await (windows ? run(path.join(root, 'unins000.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES']) : run('bash', [path.join(root, 'deinstallieren.command')]))) === 0, 'Deinstallation');
await until(() => !fs.existsSync(node), 'Programmdateien entfernt');
await sleep(3_000);
assert(fs.existsSync(config), 'Konfiguration bleibt');
const alive = await fetch(`http://127.0.0.1:${JSON.parse(before).localPort}/status`).then(() => true, () => false);
assert(!alive, 'kein Agent läuft mehr');
process.exit(0);
