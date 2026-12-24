import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig } from '../src/config.js';
import { startWatchdog, type Watchdog } from '../src/watchdog.js';

const TOKEN = '123456789:AAabcdefghijklmnopqrstuvwxyz012345678';
const MIN = 60_000;
const config = { serverUrl: 'http://192.0.2.1:8080' } as AgentConfig;
const order = { revision: 'a'.repeat(24), bot_token: TOKEN, chat_id: '42', minutes: 5 };

describe('Server-Wächter', () => {
  let dir: string;
  let file: string;
  let up: boolean;
  let online: boolean;
  let messages: string[];
  let dog: Watchdog;
  const start = () => startWatchdog(config, {
    file,
    fetchImpl: (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('https://api.telegram.org/')) {
        if (!online) throw new Error('offline');
        messages.push(JSON.parse(String(init?.body)).text);
        return new Response('{"ok":true}');
      }
      if (!up) throw new Error('refused');
      return new Response(JSON.stringify({ data: { name: 'devdeck' } }));
    }) as typeof fetch,
  });
  const run = async (from: number, to: number) => { for (let m = from; m <= to; m += 1) await dog.tick(m * MIN); };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-watchdog-'));
    file = path.join(dir, 'watchdog.json');
    up = true;
    online = true;
    messages = [];
    dog = start();
  });
  afterEach(() => {
    dog.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('tut nichts ohne Auftrag', async () => {
    up = false;
    await run(1, 20);
    expect(messages).toEqual([]);
    expect(dog.revision()).toBeNull();
  });

  it('meldet einen Ausfall einmal und die Rückkehr – auch über einen Agent-Neustart hinweg', async () => {
    dog.update(order);
    await run(1, 3);
    up = false;
    await run(4, 8);
    expect(messages).toHaveLength(0);
    await run(9, 12);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('antwortet nicht');
    dog.stop();
    dog = start();
    expect(dog.revision()).toBe(order.revision);
    await run(13, 25);
    expect(messages).toHaveLength(1);
    up = true;
    await run(26, 28);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toContain('wieder erreichbar');
  });

  it('schlägt keinen Alarm, wenn nur die eigene Maschine ohne Netz oder im Ruhezustand war', async () => {
    dog.update(order);
    up = false;
    online = false;
    await run(1, 10);
    up = true;
    online = true;
    await run(11, 13);
    expect(messages).toEqual([]);
    up = false;
    await dog.tick(14 * MIN);
    await dog.tick(300 * MIN); // aufgewacht, Netz noch nicht da
    up = true;
    await dog.tick(301 * MIN);
    expect(messages).toEqual([]);
  });

  it('löscht die Zugangsdaten, sobald die Maschine nicht mehr Wächter ist, und behält sie bei älterem Server', () => {
    dog.update(order);
    dog.update({ revision: order.revision });
    dog.update(undefined);
    expect(fs.readFileSync(file, 'utf8')).toContain(TOKEN);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    dog.update({ ...order, bot_token: 'x/../../evil' });
    expect(dog.revision()).toBe(order.revision);
    dog.update(null);
    expect(fs.existsSync(file)).toBe(false);
    expect(dog.revision()).toBeNull();
  });
});
