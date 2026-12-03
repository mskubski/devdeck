import { describe, expect, it, vi } from 'vitest';
import { insecureServerUrlProblem, isLoopbackHost } from '../src/config.js';
import { installGracefulShutdown, installProcessGuards } from '../src/processGuards.js';
import { sendResultSafely } from '../src/worker.js';

const fakeProc = (handlers: Record<string, (...a: any[]) => void>, exit?: unknown): any => ({
  on: (ev: string, fn: (...a: any[]) => void) => {
    handlers[ev] = fn;
    return process;
  },
  ...(exit ? { exit } : {}),
});

describe('insecureServerUrlProblem (P1-1)', () => {
  it('Loopback und https sind unkritisch', () => {
    expect(insecureServerUrlProblem('http://127.0.0.1:8080', {})).toBeNull();
    expect(insecureServerUrlProblem('http://localhost:8080', {})).toBeNull();
    expect(insecureServerUrlProblem('http://[::1]:8080', {})).toBeNull();
    expect(insecureServerUrlProblem('https://devdeck.example', {})).toBeNull();
    expect(isLoopbackHost('127.1.2.3')).toBe(true);
    expect(isLoopbackHost('192.168.1.5')).toBe(false);
  });

  it('http im LAN: standardmäßig nur Warnung, mit DEVDECK_REQUIRE_HTTPS=1 Ablehnung', () => {
    const warn = insecureServerUrlProblem('http://192.168.1.10:8080', {});
    expect(warn).toMatchObject({ refuse: false });
    expect(warn?.message).toContain('unverschlüsseltes HTTP');
    expect(insecureServerUrlProblem('http://192.168.1.10:8080', { DEVDECK_REQUIRE_HTTPS: '1' })).toMatchObject({ refuse: true });
    expect(insecureServerUrlProblem('http://devdeck.lan', { DEVDECK_REQUIRE_HTTPS: '1' })?.refuse).toBe(true);
  });
});

describe('Prozess-Absicherung (P1-9)', () => {
  it('unhandledRejection/uncaughtException werden abgefangen, ohne zu werfen', () => {
    const handlers: Record<string, (...a: any[]) => void> = {};
    installProcessGuards(fakeProc(handlers));
    expect(() => handlers.unhandledRejection!(new Error('x'))).not.toThrow();
    expect(() => handlers.uncaughtException!(new Error('y'))).not.toThrow();
  });

  it('SIGTERM/SIGINT stoppen geordnet genau einmal und beenden mit Code 0', async () => {
    const handlers: Record<string, (...a: any[]) => void> = {};
    const exit = vi.fn();
    const stop = vi.fn(async () => {});
    installGracefulShutdown(stop, fakeProc(handlers, exit), 5_000);
    handlers.SIGTERM!();
    handlers.SIGINT!();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('Fehler im Stop-Handler verhindern das Beenden nicht', async () => {
    const handlers: Record<string, (...a: any[]) => void> = {};
    const exit = vi.fn();
    installGracefulShutdown(async () => { throw new Error('kaputt'); }, fakeProc(handlers, exit), 5_000);
    handlers.SIGINT!();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  });

  it('sendResultSafely: wiederholt bei Fehlern und wirft nie', async () => {
    let calls = 0;
    const flaky = { sendResult: async () => { calls += 1; if (calls < 3) throw new Error('offline'); } };
    await expect(sendResultSafely(flaky as any, 'c1', { status: 'done' }, [1, 1])).resolves.toBe(true);
    expect(calls).toBe(3);
    const dead = { sendResult: async () => { throw new Error('offline'); } };
    await expect(sendResultSafely(dead as any, 'c2', { status: 'done' }, [1])).resolves.toBe(false);
  });
});
