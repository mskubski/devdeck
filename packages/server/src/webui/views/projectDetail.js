import { projectDeleteModal } from '../lib/projectDelete.js';
import { get, patch } from '../lib/api.js';
import { $, esc, badge, formModal, toast, closeModal } from '../lib/ui.js';
import { roleAtLeast } from '../lib/roles.js';
import { icon } from '../lib/icons.js';
import { kindBadge, isBackupProject } from '../lib/projectKind.js';
import { renderOverview } from './project/overview.js';
import { renderMembers } from './project/members.js';
import { renderTasks } from './project/tasks.js';
import { renderDecisions, renderChangelog, renderKnownIssues, renderHistory } from './project/knowledge.js';
import { renderSessions } from './project/sessions.js';
import { renderSecrets } from './project/secrets.js';
import { renderWorkspaces } from './project/workspaces.js';
import { renderConnectors } from './project/connectors.js';
import { renderApps } from './project/apps.js';
import { renderBackups } from './project/backups.js';
import { renderBackupLog } from './project/backupLog.js';
import { renderSyncLog } from './project/synclog.js';

const TABS = [
  { key: 'overview', icon: 'dashboard', label: 'Übersicht', render: renderOverview },
  { key: 'members', icon: 'users', label: 'Mitglieder', render: renderMembers },
  { key: 'tasks', icon: 'tasks', label: 'Tasks', render: renderTasks },
  { key: 'decisions', icon: 'compass', label: 'Entscheidungen', render: renderDecisions },
  { key: 'changelog', icon: 'package', label: 'Changelog', render: renderChangelog },
  { key: 'issues', icon: 'hourglass', label: 'Known Issues', render: renderKnownIssues },
  { key: 'history', icon: 'history', label: 'Verlauf', render: renderHistory },
  { key: 'sessions', icon: 'code', label: 'Sessions', render: renderSessions },
  { key: 'secrets', icon: 'key', label: 'Secrets', render: renderSecrets },
  { key: 'workspaces', icon: 'laptop', label: 'Workspaces', render: renderWorkspaces },
  { key: 'connectors', icon: 'layers', label: 'Integrationen', render: renderConnectors },
  { key: 'apps', icon: 'package', label: 'Apps', render: renderApps },
  { key: 'backups', icon: 'database', label: 'Backups', render: renderBackups },
  { key: 'backuplog', icon: 'history', label: 'Backup-Log', render: renderBackupLog },
  { key: 'synclog', icon: 'info', label: 'Sync-Log', render: renderSyncLog },
];

/** „Nur Backup“-Projekte zeigen nur, was es dort gibt; der erste Tab ist die Startseite. */
const BACKUP_TABS = ['backups', 'backuplog', 'members'].map((key) => TABS.find((t) => t.key === key));

export async function renderProjectDetail(el, idAndQuery, setBreadcrumb) {
  const [rawId, qs] = idAndQuery.split('?');
  const id = encodeURIComponent(rawId);
  const project = await get(`/api/projects/${id}`);
  const onlyBackup = isBackupProject(project);
  const tabs = onlyBackup ? BACKUP_TABS : TABS;
  const wanted = new URLSearchParams(qs ?? '').get('tab');
  const active = tabs.find((t) => t.key === wanted) ?? tabs[0];
  const activeTab = active.key;
  setBreadcrumb?.(project.name, 'Projekte');
  const canEdit = roleAtLeast(project.role, 'maintainer');
  const canDelete = roleAtLeast(project.role, 'owner');

  el.innerHTML = `
    <div class="page-head">
      <div>
        <div class="title-row">
          <div class="menu-wrap">
            <button class="btn ghost icon-only" id="project-menu-btn" type="button" aria-haspopup="true" aria-expanded="false" title="Alle Bereiche des Projekts" aria-label="Projektmenü">${icon('menu', { size: 18 })}</button>
            <div class="menu-pop hidden" id="project-menu" role="menu">
              ${tabs.map((t) => `<button class="menu-item ${t.key === activeTab ? 'active' : ''}" role="menuitem" data-tab="${t.key}">${icon(t.icon, { size: 16 })}<span>${t.label}</span></button>`).join('')}
            </div>
          </div>
          <h1>${esc(project.name)} ${kindBadge(project.kind)} ${badge(project.role || 'member', 'accent')}</h1>
        </div>
        <p class="lede">${esc(project.description || 'Keine Beschreibung hinterlegt.')}</p>
      </div>
      ${canEdit ? `<div class="page-actions"><button class="btn ghost sm" id="btn-edit-project">Bearbeiten</button>${canDelete ? `<button class="btn ghost sm danger" id="btn-delete-project">${icon('trash', { size: 16 })}<span>Löschen</span></button>` : ''}</div>` : ''}
    </div>
    <div class="tabs" id="project-tabs">
      ${tabs.map((t) => `<button class="tab ${t.key === activeTab ? 'active' : ''}" data-tab="${t.key}">${icon(t.icon, { size: 16 })}${t.label}</button>`).join('')}
    </div>
    <div id="tab-body"></div>`;

  const body = $('#tab-body', el);
  await active.render(body, project);

  for (const btn of el.querySelectorAll('[data-tab]')) {
    btn.addEventListener('click', () => {
      location.hash = `#/projects/${id}?tab=${btn.dataset.tab}`;
    });
  }

  // Menü mit allen Bereichen (statt Scrollen in der Tab-Leiste); die Leiste bleibt zusätzlich bestehen
  const menuBtn = $('#project-menu-btn', el);
  const menu = $('#project-menu', el);
  const closeMenu = () => { menu.classList.add('hidden'); menuBtn.setAttribute('aria-expanded', 'false'); };
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = menu.classList.toggle('hidden') === false;
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  menu.addEventListener('click', (e) => e.stopPropagation());
  const onDocClick = () => { if (document.body.contains(menu)) closeMenu(); else document.removeEventListener('click', onDocClick); };
  document.addEventListener('click', onDocClick);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMenu(); menuBtn.focus(); } });
  // aktiven Tab in der Leiste sichtbar machen
  $('#project-tabs .tab.active', el)?.scrollIntoView({ block: 'nearest', inline: 'center' });

  $('#btn-delete-project', el)?.addEventListener('click', () => projectDeleteModal(project, () => { location.hash = '#/projects'; }));

  $('#btn-edit-project', el)?.addEventListener('click', async () => {
    await formModal({
      title: 'Projekt bearbeiten',
      submitLabel: 'Speichern',
      bodyHtml: `
        <label>Name <input name="name" value="${esc(project.name)}" maxlength="200" required /></label>
        <label>Beschreibung
          <textarea name="description" rows="4" maxlength="4000">${esc(project.description || '')}</textarea>
          <span class="muted text-sm">Maximal 4000 Zeichen.</span>
        </label>
        ${onlyBackup ? '' : `<label>Git-Remote <input name="repo_remote" value="${esc(project.repo_remote || '')}" maxlength="500" placeholder="https://github.com/..." /></label>
        <label>Standard-Branch <input name="default_branch" value="${esc(project.default_branch || 'main')}" maxlength="100" /></label>
        <label class="toggle"><input type="checkbox" role="switch" name="claude_hooks" ${project.claude_hooks ? 'checked' : ''}><span class="track"></span>Live-Status von Claude Code</label>
        <p class="muted text-sm">Wird beim nächsten Sync je Workspace eingerichtet oder entfernt.</p>`}`,
      onSubmit: async (res) => {
        await patch(`/api/projects/${id}`, onlyBackup ? res.data : { ...res.data, claude_hooks: Boolean(res.data.claude_hooks) });
        closeModal();
        toast('Projekt aktualisiert', 'success');
        renderProjectDetail(el, idAndQuery, setBreadcrumb);
      },
    });
  });
}
