import { esc, timeAgo } from './ui.js';

const LIVE = {
  working: ['arbeitet', 'accent', 'Claude arbeitet gerade'],
  waiting: ['wartet auf dich', 'warn', 'Claude braucht eine Freigabe oder Antwort'],
  ready: ['bereit', '', 'Claude ist fertig und wartet auf die nächste Eingabe'],
};

/** Badge für den Live-Status einer Claude-Session (leer, wenn unbekannt oder beendet). */
export function liveBadge(state, at) {
  const l = LIVE[state];
  return l ? `<span class="badge ${l[1]}" title="${esc(l[2])}${at ? ` · seit ${esc(timeAgo(at))}` : ''}">${l[0]}</span>` : '';
}
