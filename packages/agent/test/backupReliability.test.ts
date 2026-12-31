import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ServerClient } from '../src/client.js';
import { activeConfigFile, setActiveConfigPath } from '../src/config.js';
import { deliver, flushOutbox, outboxDir } from '../src/backup/outbox.js';
import { markBackupTarget, openBackupTarget } from '../src/backup/target.js';
import { complete, COMPLETE_RETRY_MS } from '../src/backup/transfer.js';

const realConfig = activeConfigFile();
const realDelays = [...COMPLETE_RETRY_MS];
afterAll(() => setActiveConfigPath(realConfig));

let tmp: string;
let server: http.Server;
let client: ServerClient;
let handler: http.RequestListener;
let seen: Array<{ url: string; body: any }>;

/** Antwortet mit den angegebenen Codes der Reihe nach; `0` = Verbindung ohne Antwort trennen. */
const answers = (...codes: number[]): void => {
  handler = (req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ url: req.url!, body: raw ? JSON.parse(raw) : null });
      const code = codes.length > 1 ? codes.shift()! : codes[0]!;
      if (code === 0) return void req.socket.destroy();
      res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(code < 400 ? { data: { ok: true } } : { error: { code: 'X', message: `Fehler ${code}` } }));
    });
  };
};

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-br-')));
  fs.mkdirSync(path.join(tmp, 'agent'));
  fs.writeFileSync(path.join(tmp, 'agent', 'agent.json'), '{}');
  setActiveConfigPath(path.join(tmp, 'agent', 'agent.json'));
  seen = [];
  server = http.createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  client = new ServerClient({ serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, machineId: 'm', machineToken: 't', localToken: 'x', workspaceRoot: tmp, localPort: 0, agentVersion: '0.26.0' });
  COMPLETE_RETRY_MS.splice(0, COMPLETE_RETRY_MS.length, 5, 5);
});
afterEach(async () => {
  COMPLETE_RETRY_MS.splice(0, COMPLETE_RETRY_MS.length, ...realDelays);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const waiting = (): string[] => (fs.existsSync(outboxDir()) ? fs.readdirSync(outboxDir()) : []);

describe('Ergebnis melden, wenn der Server nicht erreichbar ist', () => {
  const result = { job_id: 'j1', kind: 'run' as const, run_id: 'r1', status: 'success' as const };

  it('hebt das Ergebnis auf und sendet es später, auch bei Serverfehlern', async () => {
    answers(0, 503, 200);
    await deliver(client, result);
    expect(waiting()).toEqual(['run-r1.json']);
    expect(await flushOutbox(client)).toBe(1);
    expect(await flushOutbox(client)).toBe(0);
    expect(waiting()).toEqual([]);
    expect(seen.map((s) => s.body)).toEqual([result, result, result]);
  });

  it('hebt nichts auf, was der Server angenommen oder endgültig abgelehnt hat, und verwirft nach einer Woche', async () => {
    answers(200);
    await deliver(client, result);
    answers(404);
    await deliver(client, result);
    expect(waiting()).toEqual([]);
    answers(0);
    await deliver(client, result);
    expect(await flushOutbox(client, Date.now() + 8 * 86_400_000)).toBe(0);
    expect(waiting()).toEqual([]);
  });
});

describe('Schritt einer Übertragung abschließen', () => {
  const p = { runId: 'r1', cursor: 'a/b' };

  it('wiederholt bei Aussetzern und nennt Schritt und Position', async () => {
    answers(0, 502, 200);
    await complete(client, p, 'send', { files: [] });
    expect(seen).toHaveLength(3);
    expect(seen[2]!.body).toEqual({ files: [], step: 'send', cursor: 'a/b' });
  });

  it('kam der erste Versuch doch an, ist die Ablehnung der Wiederholung kein Fehler', async () => {
    answers(0, 409);
    await complete(client, p, 'send', {});
    expect(seen).toHaveLength(2);
  });

  it('eine sofortige Ablehnung ist ein Fehler, und irgendwann ist Schluss', async () => {
    answers(409);
    await expect(complete(client, p, 'send', {})).rejects.toThrow('Fehler 409');
    expect(seen).toHaveLength(1);
    answers(0);
    await expect(complete(client, p, 'send', {})).rejects.toThrow(/nicht erreichbar/);
  });
});

describe('Dateien übertragen', () => {
  const data = Buffer.alloc(4 * 1024 * 1024, 7);
  const sha = createHash('sha256').update(data).digest('hex');
  let file: string;
  beforeEach(() => {
    file = path.join(tmp, 'gross.bin');
    fs.writeFileSync(file, data);
  });

  it('langsam ist erlaubt: Die Zeitgrenze gilt nur für Stillstand', async () => {
    // Deutlich größer als die Netzwerkpuffer: Sonst ist der Client sofort fertig und wartet nur noch auf die Antwort
    const big = Buffer.alloc(32 * 1024 * 1024, 7);
    fs.writeFileSync(file, big);
    let got = 0;
    let pauseAt = 4 * 1024 * 1024;
    handler = (req, res) => {
      if (req.method === 'PUT') {
        req.on('data', (c: Buffer) => {
          got += c.length;
          if (got < pauseAt) return;
          pauseAt += 4 * 1024 * 1024;
          req.pause();
          setTimeout(() => req.resume(), 300);
        });
        req.on('end', () => res.writeHead(204).end());
        return;
      }
      res.writeHead(200, { 'Content-Length': String(data.length) });
      let at = 0;
      const next = (): void => {
        if (at >= data.length) return void res.end();
        res.write(data.subarray(at, (at += 512 * 1024)));
        setTimeout(next, 100);
      };
      next();
    };
    let started = Date.now();
    await client.putFile('/x', file, createHash('sha256').update(big).digest('hex'), big.length, 1800);
    expect(got).toBe(big.length);
    expect(Date.now() - started).toBeGreaterThan(1800); // länger als die Grenze für Stillstand
    started = Date.now();
    await client.getFile('/x', path.join(tmp, 'kopie.bin'), { sha256: sha, bytes: data.length }, 500);
    expect(Date.now() - started).toBeGreaterThan(500);
  });

  it('bricht bei Stillstand mit verständlicher Meldung ab', async () => {
    handler = (req, res) => {
      if (req.method === 'GET') res.writeHead(200, { 'Content-Length': String(data.length) }).write('x');
    };
    await expect(client.putFile('/x', file, sha, data.length, 200)).rejects.toThrow(/Zeitüberschreitung/);
    const dest = path.join(tmp, 'kopie.bin');
    await expect(client.getFile('/x', dest, { sha256: sha, bytes: data.length }, 200)).rejects.toThrow(/Zeitüberschreitung/);
    expect(fs.existsSync(dest)).toBe(false);
  });
});

describe('Zielordner wiedererkennen', () => {
  it('neues Ziel wird angelegt, ein benutztes nie neu angelegt; Ordner älterer Agents werden übernommen', () => {
    const dir = path.join(tmp, 'ziel');
    expect(() => openBackupTarget(dir, true)).toThrow(/^Zielordner nicht wiedererkannt/);
    expect(fs.existsSync(dir)).toBe(false);
    openBackupTarget(dir, false);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(() => openBackupTarget(dir, true)).toThrow(/nicht wiedererkannt/);
    markBackupTarget(dir, 'j');
    expect(openBackupTarget(dir, true)).toBe(dir);

    const old = path.join(tmp, 'alt');
    fs.mkdirSync(path.join(old, '2026-11-05_030000'), { recursive: true });
    expect(() => openBackupTarget(old, true)).toThrow(/nicht wiedererkannt/);
    fs.writeFileSync(path.join(old, '2026-11-05_030000', 'backup_manifest.json'), '{}');
    expect(openBackupTarget(old, true)).toBe(old);
  });
});
