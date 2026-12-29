import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig } from '../src/config.js';
import { clearStopped, ensureRunning, markStopped } from '../src/keepAlive.js';

describe('ensure-running', () => {
  let dir: string;
  let configPath: string;
  let server: net.Server;
  let config: AgentConfig;
  const start = vi.fn();
  const check = (graceMs = 0) => ensureRunning(config, { configPath, start, graceMs, pollMs: 20 });
  const listen = () => new Promise<void>((r) => server.listen(config.localPort, '127.0.0.1', () => r()));

  beforeEach(async () => {
    start.mockReset();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-keepalive-'));
    configPath = path.join(dir, 'agent.json');
    server = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    config = { machineToken: 'x', localPort: (server.address() as net.AddressInfo).port } as AgentConfig;
  });
  afterEach(async () => {
    if (server.listening) await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lässt einen laufenden Agent in Ruhe und startet einen beendeten', async () => {
    expect(await check()).toBe('running');
    expect(start).not.toHaveBeenCalled();
    await new Promise((r) => server.close(r));
    expect(await check()).toBe('started');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('wartet einen Neustart nach einem Update ab, statt einen zweiten Agent zu starten', async () => {
    await new Promise((r) => server.close(r));
    setTimeout(() => void listen(), 150);
    expect(await check(10_000)).toBe('running');
    expect(start).not.toHaveBeenCalled();
  });

  it('startet nichts, wenn der Agent absichtlich beendet wurde (auch während des Wartens) oder nicht angemeldet ist', async () => {
    await new Promise((r) => server.close(r));
    markStopped(configPath);
    expect(await check()).toBe('stopped');
    clearStopped(configPath);
    setTimeout(() => markStopped(configPath), 100);
    expect(await check(10_000)).toBe('stopped');
    clearStopped(configPath);
    config.machineToken = null;
    expect(await check()).toBe('not-enrolled');
    expect(start).not.toHaveBeenCalled();
  });
});
