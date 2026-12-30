import { esc } from './ui.js';
import { icon } from './icons.js';

/** Projektart: „Coding“ (Quellcode, Tasks, Sessions …) oder „Nur Backup“ (sichert beliebige Dateien und Ordner). */
export const PROJECT_KINDS = {
  coding: { label: 'Coding', icon: 'code', cls: 'accent', hint: 'Quellcode, Tasks, Sessions, Secrets und Backups' },
  backup: { label: 'Nur Backup', icon: 'database', cls: 'kind-backup', hint: 'Sichert beliebige Dateien und Ordner deiner Maschinen – ohne Repository' },
};

export const isBackupProject = (p) => p.kind === 'backup';

export function kindBadge(kind) {
  const k = PROJECT_KINDS[kind] ?? PROJECT_KINDS.coding;
  return `<span class="badge ${k.cls}" title="${esc(k.hint)}">${icon(k.icon, { size: 13 })}${esc(k.label)}</span>`;
}

/** Auswahl-Karten beim Anlegen eines Projekts. */
export function kindChoice(selected = 'coding') {
  return `<div class="kind-choice" role="radiogroup" aria-label="Projektart">${Object.entries(PROJECT_KINDS).map(([key, k]) => `
    <label class="choice"><input type="radio" name="kind" value="${key}" ${key === selected ? 'checked' : ''} />
      ${icon(k.icon, { size: 20 })}<span><strong>${esc(k.label)}</strong><br><span class="muted text-sm">${esc(k.hint)}</span></span></label>`).join('')}</div>`;
}
