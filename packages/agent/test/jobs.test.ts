import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimJob, releaseJob } from '../src/backup/run.js';
import type { AgentConfig } from '../src/config.js';

const config = { serverUrl: 'http://127.0.0.1:1', machineId: 'm', machineToken: 't', localToken: 'x', workspaceRoot: '.', localPort: 0, agentVersion: '0' } as AgentConfig;
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('Update wartet auf laufende Arbeit', () => {
  it('wartet, bis Backup-Jobs fertig sind, und nennt nach Ablauf der Frist den Grund', async () => {
    const { waitForIdle } = await import('../src/jobs.js');
    const { claimJob: claim, releaseJob: release } = await import('../src/backup/run.js');
    await waitForIdle(0); // nichts läuft
    claim('j1');
    await expect(waitForIdle(20, 5)).rejects.toThrow(/läuft noch ein Backup oder Restore/);
    let idle = false;
    const waiting = waitForIdle(5_000, 5).then(() => { idle = true; });
    await tick();
    expect(idle).toBe(false);
    release('j1');
    await waiting;
    expect(idle).toBe(true);
  });

  it('gibt einen Job nach dem Abmelden wieder frei', () => {
    claimJob('j2');
    expect(() => claimJob('j2')).toThrow(/läuft bereits/);
    releaseJob('j2');
    claimJob('j2');
    releaseJob('j2');
  });

  it('Worker meldet nebenher laufende Befehle an, holt während des Wartens nichts Neues und stoppt vor dem Neustart', async () => {
    const jobs = await import('../src/jobs.js');
    const { registerAction } = await import('../src/actions/index.js');
    const { ServerClient } = await import('../src/client.js');
    const { startWorker } = await import('../src/worker.js');
    let finishRun: () => void = () => undefined;
    registerAction('command.run', () => new Promise((resolve) => { finishRun = () => resolve({ ok: true }); }));
    registerAction('agent.update', async () => {
      await jobs.waitForIdle(5_000, 5);
      jobs.markRestarting();
      return { restarting: true };
    });
    const cmd = (id: string, action: string) => ({ id, action, payload: {}, created_at: '', expires_at: null });
    const polls = vi.spyOn(ServerClient.prototype, 'pollCommands').mockResolvedValue([])
      .mockResolvedValueOnce([cmd('run', 'command.run'), cmd('update', 'agent.update'), cmd('late', 'command.run')] as never);
    const results: Array<[string, string]> = [];
    vi.spyOn(ServerClient.prototype, 'sendResult').mockImplementation(async (id: string, r: { status: string }) => { results.push([id, r.status]); return undefined as never; });

    const worker = startWorker(config, { pollSeconds: 0 });
    await tick();
    expect(results).toEqual([]);
    expect(jobs.activeJobLabels()).toEqual(['ein Befehl']);
    finishRun();
    await tick(60);
    worker.stop();
    expect(results).toEqual([['run', 'done'], ['update', 'done'], ['late', 'failed']]);
    expect(polls).toHaveBeenCalledTimes(1);
    expect(jobs.activeJobLabels()).toEqual([]);
  });
});
