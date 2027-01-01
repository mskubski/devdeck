import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from '../test/helpers.js';

/**
 * Bedient die Web-UI im echten Browser (installierter Chrome, unter Windows Edge; anderer mit DEVDECK_BROWSER=chrome|msedge).
 * Jeder Test bricht auch dann ab, wenn die Seite einen JavaScript-Fehler wirft oder der Server mit 5xx antwortet.
 */
let srv: TestServer;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let problems: string[];

beforeAll(async () => {
  srv = await startTestServer();
  browser = await chromium.launch({ channel: process.env.DEVDECK_BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chrome') });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  problems = [];
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'de-DE' });
  // Nichts nach außen laden: Die Tests hängen nur vom eigenen Server ab
  await context.route((url) => url.origin !== srv.base, (route) => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (err) => problems.push(`JavaScript: ${err.message}`));
  page.on('response', (res) => { if (res.status() >= 500) problems.push(`${res.status()} ${res.url()}`); });
});

afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});

async function login(): Promise<void> {
  await page.goto(srv.base);
  await page.fill('#loginform [name=email]', TEST_ADMIN.email);
  await page.fill('#loginform [name=password]', TEST_ADMIN.password);
  await page.click('#loginform [type=submit]');
  await page.waitForSelector('#loginform', { state: 'hidden' });
}

/** Warten, bis die Seite fertig geladen ist, und sicherstellen, dass sie keinen Fehler zeigt. */
async function loaded(where: string): Promise<void> {
  await page.waitForFunction(() => document.querySelector('#content')?.textContent?.trim() && !document.querySelector('#content .skeleton'));
  const errors = (await page.locator('#content .error').allTextContents()).filter((t) => t.trim());
  expect(errors, where).toEqual([]);
}

/** Bildschirmfoto zum Ansehen, nur mit DEVDECK_SHOTS=<Ordner>. */
async function shot(name: string): Promise<void> {
  if (process.env.DEVDECK_SHOTS) await page.screenshot({ path: `${process.env.DEVDECK_SHOTS}/${name}.png` });
}

describe('Web-UI im Browser', () => {
  it('weist falsche Anmeldung ab, meldet an und wieder ab', async () => {
    await page.goto(srv.base);
    await page.fill('#loginform [name=email]', TEST_ADMIN.email);
    await page.fill('#loginform [name=password]', 'falsch-falsch');
    await page.click('#loginform [type=submit]');
    await page.waitForFunction(() => document.querySelector('#loginerror')?.textContent);
    await login();
    await loaded('Dashboard');
    await page.click('#logout');
    await page.waitForSelector('#loginform', { state: 'visible' });
    expect((await page.textContent('#content'))?.trim()).toBe('');
  });

  it('öffnet jede Seite der Navigation', async () => {
    await login();
    for (const name of ['dashboard', 'projects', 'machines', 'monitoring', 'alerts', 'users', 'backups', 'system', 'audit', 'help']) {
      await page.goto(`${srv.base}/#/${name}`);
      await loaded(name);
    }
  });

  it('legt Projekt und Task an und öffnet jeden Tab, auch in Handybreite', async () => {
    await login();
    await page.goto(`${srv.base}/#/projects`);
    await page.fill('#newproject [name=name]', 'Browser <b>Test</b>');
    await page.click('#newproject [type=submit]');
    await page.waitForURL(/#\/projects\/[^/?]+$/);
    const id = page.url().split('/').pop()!;
    await page.locator('#content h1', { hasText: 'Browser <b>Test</b>' }).waitFor(); // steht wörtlich da, also nicht als HTML ausgewertet
    await page.click('.tab[data-tab=tasks]');
    await page.click('#btn-new-task');
    await page.fill('.modal [name=title]', 'Vom Browser angelegt');
    await page.click('.modal [type=submit]');
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.locator('#content td', { hasText: 'Vom Browser angelegt' }).first().waitFor();

    const tabs = await page.locator('.tab[data-tab]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tab!));
    expect(tabs.length).toBeGreaterThan(8);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const tab of tabs) {
        await page.goto(`${srv.base}/#/projects/${id}?tab=${tab}`);
        await loaded(`${tab} (${width}px)`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${tab} ragt bei ${width}px heraus`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('legt ein „Nur Backup“-Projekt an und richtet ein Sync-Backup auf eine andere Maschine ein', async () => {
    const cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    const [a, b] = [await srv.enroll(cookie, 'laptop'), await srv.enroll(cookie, 'nas')];
    for (const m of [a, b]) srv.ctx.db.run(`UPDATE machines SET agent_status='online', last_seen_at=?, agent_version='0.25.0', platform='linux', workspace_root='/data/ws' WHERE id=?`, new Date().toISOString(), m.machineId);
    await login();
    await page.goto(`${srv.base}/#/projects`);
    await page.fill('#newproject [name=name]', 'Meine Dokumente');
    await page.check('#newproject [name=kind][value=backup]');
    await page.waitForSelector('#newproject [name=repo_remote]', { state: 'hidden' });
    await page.click('#newproject [type=submit]');
    await page.waitForURL(/#\/projects\/[^/?]+$/);
    await page.locator('#content h1 .badge', { hasText: 'Nur Backup' }).waitFor();
    expect(await page.locator('.tab[data-tab]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tab))).toEqual(['backups', 'backuplog', 'members']);

    await page.click('#btn-new-job');
    await page.fill('#path-form [name=name]', 'Dokumente');
    await page.selectOption('#path-form [name=machine_id]', a.machineId);
    await page.fill('#path-form [name=path]', '/home/user/dokumente');
    await page.click('#path-add');
    await page.locator('#path-form [name=path]').nth(1).fill('/home/user/notiz.txt');
    await page.selectOption('#path-form [name=target_machine_id]', b.machineId);
    expect(await page.inputValue('#path-form [name=target_dir]')).toBe('/data/devdeck-backups/meine-dokumente');
    await page.check('#path-form [name=kind][value=sync]');
    await shot('nur-backup-dialog');
    await page.click('#path-save');
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.locator('.card[data-job] h2 .badge', { hasText: 'Sync' }).waitFor();
    expect(await page.locator('.card[data-job]').innerText()).toContain('/home/user/notiz.txt');
    await page.click('[data-run]');
    await page.locator('.card[data-job] tbody .badge').first().waitFor();
    expect(await page.locator('[data-restore], [data-replica], [data-verify], [data-scan]').count()).toBe(0);
    await shot('nur-backup-projekt');

    // Hinweise am Job: Laufwerk fehlt (mit Neuanfang), wartet auf die Maschine, wird wiederholt
    const show = async (text: string, name: string): Promise<void> => {
      await page.reload();
      await page.locator('.card[data-job]', { hasText: text }).waitFor();
      await shot(name);
    };
    const ended = new Date().toISOString();
    srv.ctx.db.run(`UPDATE project_backups SET status='failed', trigger_kind='schedule', finished_at=?, error='Quelle nicht gefunden'`, ended);
    srv.ctx.db.run(`UPDATE backup_jobs SET schedule_json='{"mode":"daily","time":"03:00","weekday":1,"every_hours":24}'`);
    await show('nächster Versuch', 'backup-wiederholung');
    srv.ctx.db.run(`UPDATE backup_jobs SET waiting_since=?, waiting_reason='Maschine „nas“ ist nicht online'`, ended);
    await show('Maschine „nas“ ist nicht online', 'backup-wartet');
    srv.ctx.db.run(`UPDATE project_backups SET error='Zielordner nicht wiedererkannt: …'`);
    srv.ctx.db.run('UPDATE backup_jobs SET waiting_since=NULL, target_used=1');
    await show('Zielordner nicht erreichbar', 'backup-ziel-fehlt');
    await page.click('[data-reset-target]');
    await page.locator('.modal', { hasText: 'Ziel neu beginnen?' }).locator('button', { hasText: 'Neu beginnen' }).click();
    await expect.poll(() => srv.ctx.db.get<{ u: number }>('SELECT target_used AS u FROM backup_jobs')?.u).toBe(0);
    srv.ctx.db.run(`UPDATE project_backups SET status='success', error=NULL`); // unten gilt jeder sichtbare Fehlertext als Seitenfehler
    await page.reload();
    await page.waitForSelector('.modal', { state: 'detached' });

    // Bearbeiten zeigt den gespeicherten Stand
    await page.click('[data-edit]');
    await page.waitForSelector('#path-form');
    expect(await page.locator('#path-form [name=path]').count()).toBe(2);
    expect(await page.isChecked('#path-form [name=kind][value=sync]')).toBe(true);
    expect(await page.inputValue('#path-form [name=target_machine_id]')).toBe(b.machineId);
    await page.click('#path-cancel');

    // Systemordner auf der Maschinenseite freigeben
    const projectHash = page.url().split('#')[1]!;
    await page.goto(`${srv.base}/#/machines/${a.machineId}`);
    await page.click('#btn-edit-releases');
    await page.fill('.modal [name=paths]', '/etc/nginx\n/etc/cups');
    await shot('freigaben-dialog');
    await page.click('.modal [type=submit]');
    await page.locator('#backup-releases .badge', { hasText: '/etc/cups' }).waitFor();
    await page.locator('#backup-releases').scrollIntoViewIfNeeded();
    await shot('freigaben');
    await page.goto(`${srv.base}/#${projectHash}`);
    await loaded('Projekt');

    await page.setViewportSize({ width: 390, height: 900 });
    for (const hash of [page.url().split('#')[1], '/projects', '/dashboard']) {
      await page.goto(`${srv.base}/#${hash}`);
      await loaded(hash!);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), hash).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [hash, name] of [['/projects', 'projektliste'], ['/dashboard', 'uebersicht']] as const) {
      await page.goto(`${srv.base}/#${hash}`);
      await loaded(hash);
      await page.locator('#content tr', { hasText: 'Meine Dokumente' }).first().locator('.badge', { hasText: 'Nur Backup' }).waitFor();
      await shot(name);
    }
  });

  it('zeigt nach „Maschine hinzufügen“ Einrichtungscode und Installationswege je System', async () => {
    await login();
    await page.goto(`${srv.base}/#/machines`);
    await page.click('#btn-new-token');
    await page.click('.modal [type=submit]');
    await page.click('[data-os=windows]');
    const code = await page.inputValue('#inst-code');
    expect(code.startsWith(`${srv.base}#`)).toBe(true);
    expect(await page.locator('#inst-pkg-links a').getAttribute('href')).toMatch(/DevDeck-Agent-Setup\.exe$/);
    await page.click('[data-os=macos]');
    expect(await page.locator('#inst-pkg-links a').count()).toBe(2);
    await page.click('[data-os=linux]');
    expect(await page.isVisible('#inst-pkg')).toBe(false);
    expect(await page.isVisible('#inst-copy')).toBe(true);
    // Das Token aus dem Code meldet tatsächlich eine Maschine an
    const res = await srv.request('POST', '/api/agent/enroll', { body: { enrollment_token: code.split('#')[1], name: 'pc', platform: 'windows' } });
    expect(res.status).toBe(201);
  });

  it('richtet ein Projekt auf einer Maschine ein; Produktion verlangt das Passwort', async () => {
    await login();
    const cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    const { machineId } = await srv.enroll(cookie, 'werkstatt');
    srv.ctx.db.run(`UPDATE machines SET agent_version = '0.24.0', agent_status = 'online', platform = 'linux', workspace_root = '/home/a/dev' WHERE id = ?`, machineId);
    const project = await srv.request('POST', '/api/projects', { cookie, body: { name: 'Ladeprojekt', repo_remote: 'https://github.com/acme/laden.git' } });
    const id = project.body.data.id;
    await page.goto(`${srv.base}/#/machines/${machineId}?tab=projects`);
    const toggle = page.locator(`label.toggle:has([data-project="${id}"])`);
    await toggle.click();
    expect(await page.inputValue('.modal [name=local_path]')).toBe('/home/a/dev/ladeprojekt');
    expect(await page.inputValue('.modal [name=secret_mode]')).toBe('env_credentials');
    expect(await page.isVisible('.modal [name=password]')).toBe(false);
    await page.selectOption('.modal [name=secret_environment]', 'production');
    await page.fill('.modal [name=password]', 'falsch-falsch');
    await page.click('.modal [type=submit]');
    await page.locator('.modal .error', { hasText: 'Passwort ist falsch' }).waitFor();
    await page.fill('.modal [name=password]', TEST_ADMIN.password);
    await page.click('.modal [type=submit]');
    await page.waitForSelector('.modal', { state: 'detached' });
    await page.locator('.mp-ws', { hasText: '/home/a/dev/ladeprojekt' }).waitFor();
    expect(await page.locator(`[data-project="${id}"]`).isChecked()).toBe(true);

    srv.ctx.db.run(`UPDATE agent_commands SET status = 'done'`);
    srv.ctx.db.run(`UPDATE workspaces SET secrets_state_json = ? WHERE project_id = ?`, JSON.stringify({ at: new Date().toISOString(), files: ['.env'], conflicts: [{ file: 'credentials.md', reason: 'Eigene Datei auf der Maschine – nicht überschrieben' }], git: 'own' }), id);
    await page.reload();
    await page.locator('.mp-warn', { hasText: 'nicht überschrieben' }).waitFor();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      if (process.env.DEVDECK_SHOTS) await page.screenshot({ path: `${process.env.DEVDECK_SHOTS}/projects-${width}.png` });
    }
    await page.click('[data-act=settings]');
    await page.waitForSelector('.modal');
    if (process.env.DEVDECK_SHOTS) await page.screenshot({ path: `${process.env.DEVDECK_SHOTS}/dialog-390.png` });
    await page.click('#modal-cancel');
    await toggle.click();
    await page.locator('.modal button', { hasText: 'Entfernen' }).click();
    await page.locator('.mp-ws').waitFor({ state: 'detached' });
  });
});
