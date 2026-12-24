import { expect, it } from 'vitest';
import { scheduleRestart } from '../src/actions/agentUpdate.js';
import { isRestarting } from '../src/jobs.js';

it('hält den Prozess offen, bis der Neustart ausgelöst ist', () => {
  // Der Worker holt nach dem Update nichts mehr ab, sonst hält nichts den Prozess am Leben: Der Timer muss es tun
  const timer = scheduleRestart();
  try {
    expect(isRestarting()).toBe(true);
    expect(timer.hasRef()).toBe(true);
  } finally {
    clearTimeout(timer);
  }
});
