import { get, state } from '../lib/api.js';
import { $, esc, fmtDate, timeAgo, refreshLater } from '../lib/ui.js';
import { icon } from '../lib/icons.js';
import { liveBadge } from '../lib/liveState.js';
import { kindBadge, isBackupProject } from '../lib/projectKind.js';
import { appsCell } from './project/apps.js';

/** Dashboard (Startseite): Projekte, Maschinen, Backups und Monitoring auf einen Blick – jede Zeile führt in den passenden Bereich. */

const MON_LABEL = { ok: 'OK', warn: 'Warnung', error: 'Ausfall', unknown: 'unbekannt' };
const MON_CLASS = { ok: 'ok', warn: 'warn', error: 'bad', unknown: 'unknown' };
const JOB_LABEL = { ok: 'OK', failed: 'Fehlgeschlagen', running: 'Läuft', never: 'Noch nie gelaufen', waiting: 'Wartet', overdue: 'Überfällig', none: 'Kein Backup' };
const JOB_CLASS = { ok: 'ok', failed: 'bad', running: 'accent', never: 'warn', waiting: '', overdue: 'warn', none: '' };
const WS_CLASS = { ready: 'ok', warning: 'warn', blocked: 'bad' };
const n = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0);

function fmtBytes(b) {
  if (!b) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(b);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

const shortHref = (href) => esc(href); // Hrefs kommen vom Server (#/…); trotzdem escapen

function tile({ href, label, value, sub, cls = '', iconName }) {
  return `<a class="dash-tile ${esc(cls)}" href="${shortHref(href)}">
    <span class="dash-tile-icon">${icon(iconName, { size: 20 })}</span>
    <span class="dash-tile-body"><span class="label">${esc(label)}</span><span class="value">${value}</span><span class="sub muted text-sm">${sub}</span></span>
  </a>`;
}

function severityDot(sev) {
  return `<span class="mon-dot ${sev === 'bad' ? 'bad' : sev === 'warn' ? 'warn' : 'unknown'}" aria-hidden="true"></span>`;
}

function monitoringCell(p) {
  const m = p.monitoring;
  const href = `#/monitoring?project=${encodeURIComponent(p.id)}`;
  if (!m || m.status === 'none') return `<a class="link muted text-sm" href="${href}" title="Noch keine Monitore – im Monitoring anlegen">–</a>`;
  const detail = m.status === 'error' ? `${n(m.error)} Ausfall${m.error === 1 ? '' : 'e'}${m.warn ? `, ${n(m.warn)} Warnung${m.warn === 1 ? '' : 'en'}` : ''}`
    : m.status === 'warn' ? `${n(m.warn)} Warnung${m.warn === 1 ? '' : 'en'}`
    : m.status === 'ok' ? `${n(m.ok)} von ${n(m.total)} OK` : 'noch keine Messung';
  const cls = MON_CLASS[m.status] ?? 'unknown';
  return `<a class="mon-cell ${cls}" href="${href}" title="${esc(`${MON_LABEL[m.status] ?? ''} – ${detail} · zum Monitoring`)}">
    <span class="mon-dot ${cls}" aria-hidden="true"></span><span>${esc(MON_LABEL[m.status] ?? '')}</span><span class="muted text-sm">${esc(detail)}</span></a>`;
}

function codeCell(p) {
  const w = p.workspaces;
  const href = `${p.href}?tab=workspaces`;
  if (!w.total) return `<a class="link muted text-sm" href="${shortHref(href)}">kein Workspace</a>`;
  const pr = w.primary;
  const where = pr ? `${esc(pr.branch ?? '–')}${pr.commit ? ` <span class="mono">@${esc(pr.commit)}</span>` : ''}` : '–';
  const flags = [
    w.ahead ? `<span class="badge warn" title="Lokale Commits, die nicht auf GitHub sind">↑${n(w.ahead)}</span>` : '',
    w.behind ? `<span class="badge accent" title="Neue Commits auf GitHub">↓${n(w.behind)}</span>` : '',
    w.dirty ? `<span class="badge warn" title="Workspaces mit lokalen Änderungen">${n(w.dirty)} geändert</span>` : '',
    w.blocked ? `<span class="badge bad">${n(w.blocked)} blockiert</span>` : w.warning ? `<span class="badge warn">${n(w.warning)} Warnung</span>` : '',
  ].filter(Boolean).join(' ');
  return `<a class="link" href="${shortHref(href)}" title="${esc(pr?.machine ? `auf ${pr.machine}` : 'zu den Workspaces')}">${where}</a>
    <div class="text-sm muted">${n(w.total)} Workspace${w.total === 1 ? '' : 's'}${pr?.machine ? ` · ${esc(pr.machine)}` : ''} ${flags}</div>`;
}

function versionCell(p) {
  const href = `${p.href}?tab=changelog`;
  if (!p.version) {
    return `<a class="link muted text-sm" href="${shortHref(href)}" title="${esc(p.last_change?.summary ?? 'Noch kein Changelog-Eintrag mit Version')}">${p.last_change ? `Änderung ${esc(timeAgo(p.last_change.at))}` : '–'}</a>`;
  }
  return `<a class="link" href="${shortHref(href)}" title="${esc(p.last_change?.summary ?? '')}"><span class="mono">${esc(p.version)}</span></a>
    <div class="text-sm muted">${esc(timeAgo(p.version_at))}</div>`;
}

function backupCell(p) {
  const b = p.backups;
  const href = `${p.href}?tab=backups`;
  if (!b.jobs) return `<a class="link muted text-sm" href="${shortHref(href)}" title="Noch kein Backup-Job – im Tab „Backups“ anlegen">–</a>`;
  if (b.state === 'none') return `<a class="link muted text-sm" href="${shortHref(href)}">${n(b.jobs)} Job${b.jobs === 1 ? '' : 's'} (aus)</a>`;
  return `<a class="link" href="${shortHref(href)}"><span class="badge ${JOB_CLASS[b.state] ?? ''}">${esc(JOB_LABEL[b.state] ?? b.state)}</span></a>
    <div class="text-sm muted">${b.last_success_at ? `zuletzt ${esc(timeAgo(b.last_success_at))}` : 'noch kein Erfolg'}</div>`;
}

const DASH = '<td class="muted text-sm">–</td>';

function projectRows(list) {
  if (!list.length) return `<tr><td colspan="7"><div class="empty-state"><div class="icon">${icon('folder', { size: 32 })}</div>Noch keine Projekte.</div></td></tr>`;
  return list.map((p) => `
    <tr>
      <td>
        <a class="link" href="${shortHref(p.href)}"><strong>${esc(p.name)}</strong></a> ${kindBadge(p.kind)}${p.archived ? ' <span class="badge">archiviert</span>' : ''}
        <div class="text-sm muted dash-clip" title="${esc(p.description ?? '')}">${esc(p.description || p.repo_remote || '–')}</div>
      </td>
      ${isBackupProject(p) ? DASH.repeat(3) : `<td>${versionCell(p)}</td>
      <td>${appsCell(p)}</td>
      <td>${codeCell(p)}</td>`}
      ${isBackupProject(p) ? DASH : `<td class="text-sm">
        <a class="link" href="${shortHref(p.href)}?tab=tasks" title="Offene Tasks">${n(p.open_tasks)} Task${p.open_tasks === 1 ? '' : 's'}</a>
        ${p.open_issues ? `<div><a class="link muted" href="${shortHref(p.href)}?tab=issues" title="Offene Known Issues">${n(p.open_issues)} Known Issue${p.open_issues === 1 ? '' : 's'}</a></div>` : ''}
      </td>`}
      <td>${monitoringCell(p)}</td>
      <td>${backupCell(p)}</td>
    </tr>`).join('');
}

function patchCell(m) {
  const href = `${m.href}?tab=patches`;
  if (!m.patches) return '<span class="muted text-sm">–</span>';
  if (m.patches.security > 0) {
    return `<a class="link" href="${shortHref(href)}"><span class="badge ${m.patches.critical ? 'bad' : 'warn'}">${n(m.patches.security)} Sicherheit${m.patches.critical ? `, ${n(m.patches.critical)} kritisch` : ''}</span></a>${m.patches.reboot_required ? ' <span class="text-sm muted">Neustart nötig</span>' : ''}`;
  }
  return `<a class="link muted text-sm" href="${shortHref(href)}">${m.patches.total ? `${n(m.patches.total)} Update${m.patches.total === 1 ? '' : 's'}` : 'aktuell'}</a>`;
}

function machineRows(list) {
  if (!list.length) return `<tr><td colspan="6"><div class="empty-state"><div class="icon">${icon('monitor', { size: 32 })}</div>Noch keine Maschinen.</div></td></tr>`;
  return list.map((m) => `
    <tr>
      <td><a class="link" href="${shortHref(m.href)}"><strong>${esc(m.name)}</strong></a><div class="text-sm muted">${esc(m.platform)}</div></td>
      <td><span class="badge ${m.agent_status === 'online' ? 'ok' : m.agent_status === 'offline' ? 'bad' : ''}">${esc(m.agent_status === 'online' ? 'online' : m.agent_status === 'offline' ? 'offline' : m.agent_status)}</span>
        <div class="text-sm muted">${esc(timeAgo(m.last_seen_at))}</div></td>
      <td><span class="mono text-sm">${esc(m.agent_version ?? '–')}</span>${m.agent_outdated ? ' <span class="badge warn" title="Es gibt eine neuere Agent-Version">veraltet</span>' : ''}</td>
      <td class="text-sm"><a class="link" href="${shortHref(m.href)}?tab=workspaces">${n(m.workspaces)} Workspace${m.workspaces === 1 ? '' : 's'}</a></td>
      <td>${patchCell(m)}</td>
    </tr>`).join('');
}

function jobRows(jobs) {
  if (!jobs.length) return `<tr><td colspan="6"><div class="empty-state"><div class="icon">${icon('database', { size: 32 })}</div>Noch keine Backup-Jobs in Projekten.</div></td></tr>`;
  return jobs.slice(0, 20).map((j) => `
    <tr>
      <td><a class="link" href="${shortHref(j.href)}"><strong>${esc(j.name)}</strong></a><div class="text-sm muted">${esc(j.project.name)}${j.enabled ? '' : ' · aus'}</div></td>
      <td class="text-sm muted">${esc(j.machine ?? '–')}${j.target_machine ? ` → ${esc(j.target_machine)}` : ''}${j.mode === 'sync' ? '<div>Sync</div>' : ''}</td>
      <td><span class="badge ${JOB_CLASS[j.state] ?? ''}" title="${esc(j.last_error ?? (j.state === 'waiting' || j.state === 'overdue' ? j.waiting_reason : null) ?? '')}">${esc(JOB_LABEL[j.state] ?? j.state)}</span></td>
      <td class="text-sm">${j.last_run_at ? `${esc(fmtDate(j.last_run_at))}<div class="muted">${esc(j.last_status === 'success' ? 'erfolgreich' : j.last_status === 'failed' ? 'fehlgeschlagen' : j.last_status ?? '')}</div>` : '<span class="muted">–</span>'}</td>
      <td class="text-sm muted">${j.last_success_at ? esc(timeAgo(j.last_success_at)) : '–'}${j.last_size_bytes ? `<div>${esc(fmtBytes(j.last_size_bytes))}</div>` : ''}</td>
      <td class="text-sm muted">${j.next_run_at ? esc(fmtDate(j.next_run_at)) : '–'}</td>
    </tr>`).join('');
}

function systemBackupBlock(s) {
  if (!s) return '';
  const state = s.last_status === 'failed' ? 'failed' : s.last_status === 'running' ? 'running' : s.last_at ? 'ok' : 'never';
  const rep = s.replica
    ? `<span class="badge ${s.replica.last_ok === false ? 'bad' : s.replica.last_ok ? 'ok' : ''}" title="Replikation auf ${esc(s.replica.machine ?? 'eine zweite Maschine')}">Replik: ${esc(s.replica.state === 'idle' ? (s.replica.last_ok === false ? 'Fehler' : 'aktuell') : s.replica.state)}</span>`
    : '<span class="badge">keine Replik</span>';
  return `<a class="dash-sys" href="${shortHref(s.href)}">
      <span class="dash-sys-title">${icon('layers', { size: 16 })} System-Backup (DevDeck-Server)</span>
      <span><span class="badge ${JOB_CLASS[state] ?? ''}">${esc(JOB_LABEL[state] ?? state)}</span> ${rep}</span>
      <span class="text-sm muted">${s.last_success_at ? `Letztes erfolgreiches Backup ${esc(timeAgo(s.last_success_at))} (${esc(fmtDate(s.last_success_at))}${s.last_size_bytes ? `, ${esc(fmtBytes(s.last_size_bytes))}` : ''})` : 'Noch kein erfolgreiches Backup'}
        · ${n(s.count)} gespeichert · alle ${n(s.interval_hours)} Std.${s.verified_at ? ` · geprüft ${esc(timeAgo(s.verified_at))}` : ''}</span>
      ${s.last_error ? `<span class="text-sm error">${esc(s.last_error)}</span>` : ''}
    </a>`;
}

function render(el, d, admin) {
  const t = d.totals;
  const monCls = t.monitors_error ? 'bad' : t.monitors_warn ? 'warn' : t.monitors ? 'ok' : '';
  const backupCls = t.backup_problems ? 'bad' : t.backup_jobs || d.backups.system ? 'ok' : '';
  const tiles = [
    tile({ href: '#/projects', label: 'Projekte', value: n(t.projects), sub: `${n(d.projects.reduce((s, p) => s + p.open_tasks, 0))} offene Tasks`, iconName: 'folder' }),
    tile({ href: '#/machines', label: 'Maschinen', value: `${n(t.machines_online)}<span class="dash-of"> / ${n(t.machines)}</span>`, sub: t.machines_online === t.machines ? 'alle online' : `${n(t.machines - t.machines_online)} nicht online`, cls: t.machines && t.machines_online < t.machines ? 'warn' : '', iconName: 'monitor' }),
    tile({ href: '#/monitoring', label: 'Monitoring', value: t.monitors ? `${n(t.monitors_ok)}<span class="dash-of"> / ${n(t.monitors)}</span>` : '–', sub: t.monitors ? (t.monitors_error ? `${n(t.monitors_error)} Ausfall${t.monitors_error === 1 ? '' : 'e'}${t.monitors_warn ? `, ${n(t.monitors_warn)} Warnung${t.monitors_warn === 1 ? '' : 'en'}` : ''}` : t.monitors_warn ? `${n(t.monitors_warn)} Warnung${t.monitors_warn === 1 ? '' : 'en'}` : 'alles in Ordnung') : 'noch keine Monitore', cls: monCls, iconName: 'activity' }),
    tile({ href: admin ? '#/backups' : '#/projects', label: 'Backups', value: t.backup_problems ? n(t.backup_problems) : (t.backup_jobs || d.backups.system ? 'OK' : '–'), sub: t.backup_problems ? `Problem${t.backup_problems === 1 ? '' : 'e'} – siehe unten` : `${n(t.backup_jobs)} Projekt-Job${t.backup_jobs === 1 ? '' : 's'}${d.backups.system ? ' + System' : ''}`, cls: backupCls, iconName: 'database' }),
  ];
  if (admin) tiles.push('<a class="dash-tile" href="#/system" id="dash-server"><span class="dash-tile-icon">' + icon('layers', { size: 20 }) + '</span><span class="dash-tile-body"><span class="label">DevDeck-Server</span><span class="value">…</span><span class="sub muted text-sm">wird geladen</span></span></a>');

  const attention = d.attention.length
    ? `<div class="card">
        <div class="card-head"><h2>${icon('shield-alert', { size: 18 })} Braucht Aufmerksamkeit</h2><span class="muted text-sm">${d.attention.length} Hinweis${d.attention.length === 1 ? '' : 'e'}</span></div>
        <ul class="dash-attn">${d.attention.map((a) => `
          <li><a href="${shortHref(a.href)}">${severityDot(a.severity)}<span class="dash-attn-text"><strong>${esc(a.title)}</strong>${a.detail ? `<span class="muted text-sm"> · ${esc(a.detail)}</span>` : ''}</span><span class="dash-attn-go">${icon('chevron-right', { size: 16 })}</span></a></li>`).join('')}
        </ul>
      </div>`
    : `<div class="alert info"><span>${icon('check', { size: 18 })} Alles in Ordnung – keine offenen Hinweise zu Monitoring, Backups, Maschinen oder Workspaces.</span></div>`;

  const problems = d.monitoring.problems.length
    ? `<ul class="dash-attn">${d.monitoring.problems.map((m) => `
        <li><a href="${shortHref(m.href)}">${severityDot(m.status === 'error' ? 'bad' : 'warn')}<span class="dash-attn-text"><strong>${esc(m.name)}</strong><span class="muted text-sm"> · ${esc(m.project?.name ?? 'System')}${m.message ? ` · ${esc(m.message)}` : ''}${m.since ? ` · seit ${esc(timeAgo(m.since))}` : ''}</span></span><span class="dash-attn-go">${icon('chevron-right', { size: 16 })}</span></a></li>`).join('')}</ul>`
    : `<p class="muted text-sm">${t.monitors ? 'Alle Monitore sind in Ordnung.' : 'Noch keine Monitore angelegt – im Monitoring lassen sich Vorschläge übernehmen.'}</p>`;

  const claude = d.claude_sessions?.length
    ? `<div class="card">
        <div class="card-head"><h2>${icon('code', { size: 18 })} Claude Code</h2><span class="muted text-sm">${d.claude_sessions.length} laufende Session${d.claude_sessions.length === 1 ? '' : 's'}</span></div>
        <div class="stack">${d.claude_sessions.map((s) => `
          <a class="link row between" href="${shortHref(s.href)}"><span><strong>${esc(s.project.name)}</strong> <span class="muted text-sm">${esc(s.title ?? 'Claude-Code-Session')}${s.machine ? ` · ${esc(s.machine)}` : ''}</span></span>${liveBadge(s.state, s.since)}</a>`).join('')}</div>
      </div>`
    : '';
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Dashboard</h1>
        <p class="lede">Alles Wichtige auf einen Blick. Ein Klick auf eine Zeile führt direkt in den passenden Bereich.</p>
      </div>
      <div class="page-actions"><span class="muted text-sm" id="dash-stamp">Stand ${esc(fmtDate(d.generated_at))}</span>
        <button class="btn ghost" id="dash-refresh" type="button">${icon('refresh', { size: 16 })}Aktualisieren</button></div>
    </div>
    <div class="dash-tiles">${tiles.join('')}</div>
    ${claude}
    ${attention}
    <div class="card">
      <div class="card-head"><h2>${icon('folder', { size: 18 })} Projekte</h2><a class="link text-sm" href="#/projects">Alle Projekte</a></div>
      <div class="table-wrap"><table class="dash-table">
        <thead><tr><th>Projekt</th><th>Version</th><th>Apps</th><th>Stand im Code</th><th>Offen</th><th>Monitoring</th><th>Backup</th></tr></thead>
        <tbody>${projectRows(d.projects)}</tbody></table></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>${icon('monitor', { size: 18 })} Maschinen</h2><a class="link text-sm" href="#/machines">Alle Maschinen</a></div>
      <div class="table-wrap"><table class="dash-table">
        <thead><tr><th>Maschine</th><th>Agent</th><th>Version</th><th>Workspaces</th><th>Updates</th></tr></thead>
        <tbody>${machineRows(d.machines)}</tbody></table></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>${icon('database', { size: 18 })} Backups</h2>${admin ? '<a class="link text-sm" href="#/backups">System-Backups</a>' : ''}</div>
      ${systemBackupBlock(d.backups.system)}
      <div class="table-wrap"><table class="dash-table">
        <thead><tr><th>Projekt-Backup</th><th>Maschine</th><th>Status</th><th>Letzter Lauf</th><th>Letzter Erfolg</th><th>Nächster Lauf</th></tr></thead>
        <tbody>${jobRows(d.backups.jobs)}</tbody></table></div>
      ${d.backups.jobs.length > 20 ? `<p class="muted text-sm">Es werden die ersten 20 von ${d.backups.jobs.length} Jobs gezeigt (Probleme zuerst).</p>` : ''}
    </div>
    <div class="card">
      <div class="card-head"><h2>${icon('activity', { size: 18 })} Monitoring</h2><a class="link text-sm" href="${shortHref(d.monitoring.href)}">Zum Monitoring</a></div>
      ${problems}
    </div>`;

  $('#dash-refresh', el).addEventListener('click', () => void renderDashboard(el));
}

/** Server-Version (nur Admin) getrennt nachladen: eine Git-Abfrage soll das Dashboard nicht verlangsamen. */
async function fillServerTile(el) {
  const tileEl = $('#dash-server', el);
  if (!tileEl) return;
  try {
    const v = await get('/api/system/version');
    const behind = v.behind ?? 0;
    tileEl.classList.toggle('warn', behind > 0 || v.dirty);
    tileEl.querySelector('.value').textContent = v.commit;
    tileEl.querySelector('.sub').textContent = v.dirty ? 'lokale Änderungen' : behind > 0 ? `${behind} Update${behind === 1 ? '' : 's'} verfügbar` : 'aktuell';
  } catch {
    tileEl.querySelector('.value').textContent = '–';
    tileEl.querySelector('.sub').textContent = 'Version unbekannt';
  }
}

export async function renderDashboard(el) {
  const admin = state.user?.system_role === 'admin';
  const d = await get('/api/dashboard');
  render(el, d, admin);
  void fillServerTile(el);
  // Automatisch alle 60 Sekunden auffrischen, solange das Dashboard offen ist
  refreshLater(el, () => renderDashboard(el), 60_000);
}
