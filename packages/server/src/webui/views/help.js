import { icon } from '../lib/icons.js';
import { ENV_HELP_HTML } from '../lib/envHelp.js';

export async function renderHelp(el) {
  const topics = [
    {
      id: 'ueberblick',
      icon: 'compass',
      title: 'Überblick',
      body: `
        <p>DevDeck ist ein zentral selbst gehostetes <strong>Developer Control Plane</strong>. Git bleibt die
        Quelle für Sourcecode – DevDeck verwaltet alles drumherum: Projektwissen, Aufgaben, Coding-Sessions,
        Secrets, Entwicklungsrechner (Maschinen) und deren lokale Arbeitskopien (Workspaces).</p>
        <p>Drei Komponenten arbeiten zusammen:</p>
        <ul>
          <li><strong>DevDeck Server</strong> (diese Weboberfläche) – zentrale Datenbank, Rechte, Vault, Audit-Log.</li>
          <li><strong>DevDeck Agent</strong> – läuft auf jedem Entwicklungsrechner, führt ausschließlich fest
            definierte Aktionen aus; freie Befehle nur, wenn du die Maschine lokal dafür freischaltest.</li>
          <li><strong>DevDeck CLI</strong> – lokale Kommandozeile für Entwickler und Coding Agents
            (z. B. <code>devdeck claude</code>, <code>devdeck env run</code>), Teil des DevDeck-Repositorys: <code>node packages/cli/dist/index.js help</code>.</li>
        </ul>`,
    },
    {
      id: 'dashboard',
      icon: 'dashboard',
      title: 'Dashboard',
      body: `
        <p>Das <strong>Dashboard</strong> ist die Startseite: Kacheln für Projekte, Maschinen, Monitoring und Backups, darunter <strong>Braucht Aufmerksamkeit</strong>
        (Ausfälle, fehlgeschlagene oder überfällige Backups, offline Maschinen, Sicherheitsupdates, blockierte Workspaces). Die Tabellen zeigen je Projekt Version, Branch/Commit, offene Tasks und Known Issues,
        Monitoring-Ampel und Backup-Status sowie Maschinen und Backup-Jobs mit letztem und nächstem Lauf. Jede Zeile führt direkt in den passenden Bereich.
        Nicht-Admins sehen nur ihre Projekte und Maschinen; System-Backups und der Server-Stand sind nur für Admins sichtbar.</p>`,
    },
    {
      id: 'projekte',
      icon: 'folder',
      title: 'Projekte & Rollen',
      body: `
        <p>Ein <strong>Projekt</strong> bündelt Tasks, Sessions, Secrets, Workspaces und Audit-Einträge. Jeder
        Benutzer hat zusätzlich zur Projektrolle eine <strong>Systemrolle</strong> (<code>admin</code> oder
        <code>developer</code>) – admins dürfen Projekte anlegen und haben überall implizit Owner-Rechte.</p>
        <table><thead><tr><th>Projektrolle</th><th>Darf</th></tr></thead><tbody>
          <tr><td><span class="badge accent">viewer</span></td><td>Lesen (Tasks, Sessions, Secret-Metadaten)</td></tr>
          <tr><td><span class="badge accent">developer</span></td><td>zusätzlich: Sessions starten, Entscheidungen vorschlagen, Changelog-Einträge und Known Issues erfassen, Workspaces registrieren/bearbeiten/synchronisieren, Secrets <em>nutzen</em> (nicht einsehen)</td></tr>
          <tr><td><span class="badge accent">maintainer</span></td><td>zusätzlich: Tasks anlegen/bearbeiten, Mitglieder verwalten, Secrets anlegen/ändern/einsehen, Entscheidungen akzeptieren/ablehnen/ablösen, Integrationen, Import und Deploy von Workspaces, Projekt bearbeiten</td></tr>
          <tr><td><span class="badge accent">owner</span></td><td>volle Projektkontrolle (auch Projekt löschen)</td></tr>
        </tbody></table>
        <h3>Projekt löschen</h3>
        <p>Neben <em>Bearbeiten</em> steht im Projekt der Knopf <strong>Löschen</strong> (Projekt-Owner und Administratoren). Der Dialog zeigt, was am Projekt hängt, und bietet zwei Wege:</p>
        <ul>
          <li><strong>Nur das Projekt löschen – Daten bleiben erhalten:</strong> Das Projekt verschwindet aus allen Listen und ruht (keine Backups, Syncs, Statusprüfungen, Session-Erfassung mehr). Tasks, Entscheidungen, Changelog, Sessions, Secrets und Backup-Einträge bleiben in DevDeck gespeichert.
            Der Name wird wieder frei. Ein Administrator findet es unter <em>Projekte → Gelöschte Projekte</em> und kann es <strong>wiederherstellen</strong> (ist der Name inzwischen vergeben, erhält es den Zusatz „(wiederhergestellt)“) oder <strong>endgültig löschen</strong>.</li>
          <li><strong>Projekt mit allen Daten löschen:</strong> Endgültig und nicht rückgängig zu machen – alles, was in DevDeck am Projekt hängt, wird gelöscht, auch die Secret-Werte im Vault. Dafür muss der <strong>Projektname exakt eingetippt</strong> werden.</li>
        </ul>
        <p><strong>Dateien auf den Maschinen bleiben in beiden Fällen unberührt:</strong> Workspace-Ordner (Quellcode), Backup-Ordner und Repliken werden nie gelöscht – wer sie nicht mehr braucht, entfernt sie selbst. Jedes Löschen steht im Audit-Log.</p>`,
    },
    {
      id: 'monitoring',
      icon: 'activity',
      title: 'Monitoring',
      body: `
        <p>Das Menü <strong>Monitoring</strong> überwacht die Produktions- und Entwicklungsumgebungen der Projekte und zeigt jeden Monitor als Ampel: <span class="badge ok">grün</span> = in Ordnung,
        <span class="badge warn">gelb</span> = Warnung, <span class="badge bad">rot</span> = Fehler/Ausfall, grau = noch keine Messung oder pausiert. In der <strong>Projektübersicht</strong> steht die Spalte <em>Monitoring</em> mit dem Gesamtstand des Projekts – ein Klick führt zum Monitoring dieses Projekts.</p>
        <h3>Was sich überwachen lässt</h3>
        <table><thead><tr><th>Art</th><th>Prüft</th><th>Typisch für</th></tr></thead><tbody>
          <tr><td><strong>Website / API (HTTP)</strong></td><td>Statuscode, Antwortzeit, optional Text oder Anzahl JSON-Zeilen, TLS-Zertifikat (Warnung ab 14 Tagen, Fehler ab 3 Tagen Restlaufzeit); optional Header mit Secrets aus dem Vault (z. B. <code>apikey</code>)</td><td>Vercel-Seiten, Supabase (Anmeldung, Datenbank-API, Karten-Abfrage), APIs, Karten-Kacheln</td></tr>
          <tr><td><strong>Port (TCP)</strong></td><td>Verbindung zu Host:Port, optional TLS und Zertifikat</td><td>Mail-Server (smtp.ionos.de:465, Brevo), Datenbank-Ports</td></tr>
          <tr><td><strong>Dienst auf Maschine</strong></td><td>ob ein systemd-Dienst läuft (per Agent ab 0.18.0)</td><td>Dienste auf Servern, z. B. <code>helferle-api</code></td></tr>
          <tr><td><strong>HTTP/TCP von einer Maschine aus</strong></td><td>wie oben, aber vom Standort der Maschine (für interne Adressen wie <code>http://localhost:5001/v1/health</code>)</td><td>Dienste im lokalen Netz oder auf einem Server</td></tr>
          <tr><td><strong>Maschine · Datenträger · Updates</strong></td><td>Agent online; freier Platz (Warnung unter 15 %, Fehler unter 5 %); Sicherheitsupdates/Neustart (gelb), kritische Updates (rot)</td><td>Server und Entwicklungsrechner</td></tr>
          <tr><td><strong>Backup · Replik</strong></td><td>Alter des letzten erfolgreichen Backups (Warnung 36 h, Fehler 72 h bei täglichem Plan) bzw. ob die Replik synchron ist</td><td>Backup-Jobs der Projekte und System-Backups von DevDeck</td></tr>
          <tr><td><strong>Integration</strong></td><td>Ergebnis der Prüfung einer Integration (z. B. GitHub)</td><td>Projekt-Integrationen</td></tr>
        </tbody></table>
        <h3>Ampel eines Projekts</h3>
        <p><strong>Produktion</strong> zählt voll: ein Ausfall macht das Projekt rot. <strong>Entwicklung</strong> macht es höchstens gelb. Bei einzelnen Monitoren lässt sich „zeigt höchstens Warnung“ einschalten (für Abhängigkeiten, die das Projekt nicht lahmlegen, z. B. einen Mail-Server, ein Backup oder Updates). Pausierte Monitore zählen nicht. Kurze Aussetzer lösen nichts aus: jede Prüfung wiederholt sich bei Netzfehler oder 5xx einmal nach 3 Sekunden.</p>
        <h3>Anlegen</h3>
        <ul>
          <li><strong>Vorschläge:</strong> Bei jedem Projekt erkennt DevDeck passende Monitore aus Backup-Jobs (nur mit Zeitplan), Repliken, Integrationen, Supabase-Zugangsdaten im Vault (nur URL und öffentlicher anon-Schlüssel, nie der Service-Key) sowie Domains und Mail-Servern aus der Architektur-Karte – „Vorschläge“ zeigt sie, ein Klick legt die fehlenden an (wiederholtes Anlegen erzeugt keine Doppelten).</li>
          <li><strong>Von Hand:</strong> „Monitor hinzufügen“ – Art, Adresse, Umgebung, Intervall (30 Sekunden bis 24 Stunden). Anlegen dürfen Maintainer/Owner des Projekts; System-Monitore (z. B. DevDeck-Backups) nur Administratoren. Nach dem Anlegen wird sofort einmal geprüft, „Jetzt prüfen“ wiederholt das jederzeit.</li>
          <li><strong>Interne Adressen:</strong> Ziele im privaten Netz (localhost, 192.168.x.x …) darf vom DevDeck-Server aus nur ein Administrator überwachen. Alle anderen nutzen „Von Maschine aus prüfen“ – dort läuft die Prüfung per Agent am richtigen Ort.</li>
        </ul>
        <p>Pro Monitor stehen Antwortzeit, Verfügbarkeit der letzten 24 Stunden, ein Verlauf der letzten Prüfungen und die letzte Meldung da; der Verlauf wird 7 Tage aufbewahrt. Secret-Werte in Headern werden nie angezeigt.</p>`,
    },
    {
      id: 'alarme',
      icon: 'bell',
      title: 'Alarme',
      body: `
        <p>Unter <strong>Alarme</strong> (Admins) richtest du ein, wohin DevDeck Probleme meldet: <strong>Telegram</strong> oder <strong>E-Mail</strong>.
        Gemeldet werden Ausfälle, fehlgeschlagene Backups und Updates sowie Warnungen aus dem Monitoring. Wenn das Problem weg ist, kommt eine Entwarnung.</p>
        <ul>
          <li><strong>Telegram:</strong> bei <span class="mono">@BotFather</span> mit <span class="mono">/newbot</span> einen Bot anlegen, Token einfügen, dem Bot eine Nachricht schreiben, „Chat finden“ drücken, testen.</li>
          <li><strong>Server-Wächter:</strong> Der Agent einer anderen Maschine meldet, wenn der DevDeck-Server selbst ausfällt. Wähle eine Maschine, die immer läuft und im selben Netz bleibt.</li>
          <li><strong>Maschine offline:</strong> je Maschine schaltbar. Für PCs, die abends aus sind, besser ausgeschaltet lassen.</li>
        </ul>`,
    },
    {
      id: 'claude-live',
      icon: 'code',
      title: 'Live-Status von Claude Code',
      body: `
        <p>Dashboard und Tab <em>Sessions</em> zeigen, ob Claude gerade <strong>arbeitet</strong>, <strong>auf dich wartet</strong> oder <strong>bereit</strong> ist (Agent ab 0.22.0).
        Dafür trägt DevDeck beim <em>Sync</em> Hooks in <span class="mono">.claude/settings.local.json</span> des Workspaces ein; vorhandene Einträge bleiben, eingecheckt wird die Datei nie.
        Übertragen werden nur Kennung und Zustand, keine Inhalte. Abschalten: Projekt → <em>Bearbeiten</em>, danach einmal syncen.</p>`,
    },
    {
      id: 'projekt-tabs',
      icon: 'layers',
      title: 'Die Tabs eines Projekts',
      body: `
        <p>Jedes Projekt hat dieselben Tabs. Sie bilden das „Gedächtnis“ des Projekts: Was ist geplant, was wurde entschieden, was ist kaputt, was ist passiert – und wo läuft die Arbeit. Vieles davon wird
        automatisch in den <strong>Coding-Kontext</strong> übernommen (Dateien in <code>.devdeck/</code>), den Claude Code und andere Coding-Agents zu Beginn einer Sitzung lesen – so wissen sie ohne Nachfragen, woran sie sind.</p>
        <p><strong>Projektmenü:</strong> Links vom Projektnamen öffnet das Menü-Symbol eine Liste aller Bereiche – so musst du nicht in der Tab-Leiste scrollen. Die Leiste bleibt zusätzlich bestehen und scrollt zum aktiven Tab.</p>
        <table><thead><tr><th>Tab</th><th>Wofür?</th><th>Wer darf schreiben?</th></tr></thead><tbody>
          <tr><td><strong>Übersicht</strong></td><td>Kennzahlen (offene Tasks, laufende Sessions, Workspaces, Secrets), Projektinfo (Kennung, Repository, Standard-Branch), die letzten Coding Sessions und unten die <em>Architektur-Karte</em>.</td><td>Projekt bearbeiten: maintainer</td></tr>
          <tr><td><strong>Mitglieder</strong></td><td>Wer hat Zugriff und mit welcher Rolle (viewer, developer, maintainer, owner – siehe oben).</td><td>maintainer</td></tr>
          <tr><td><strong>Tasks</strong></td><td>Die Aufgabenliste des Projekts mit Priorität 1–5 und Status <em>offen → in Arbeit → erledigt</em> (oder <em>verworfen</em>). Stehen Tasks doppelt da (z. B. nach mehrfachem Import), räumt <strong>„Doppelte bereinigen“</strong> auf: Vorschau, dann bleibt je Gruppe der Task mit dem weitesten Stand. Offene Tasks stehen im Coding-Kontext (<code>CURRENT_STATE.md</code>).</td><td>maintainer</td></tr>
          <tr><td><strong>Entscheidungen</strong></td><td>Das Protokoll wichtiger Festlegungen – siehe unten.</td><td>Vorschlagen: developer · bewerten: maintainer</td></tr>
          <tr><td><strong>Changelog</strong></td><td>Chronik der Änderungen am Projekt (Zusammenfassung, optional Version und Details). Einträge entstehen von Hand, per <code>devdeck changelog</code> oder beim Import einer vorhandenen <code>CHANGELOG.md</code>. Die letzten Einträge stehen im Coding-Kontext.</td><td>developer</td></tr>
          <tr><td><strong>Known Issues</strong></td><td>Bekannte, noch nicht behobene Probleme mit Schwere (niedrig/mittel/hoch) und Status <em>offen</em>/<em>gelöst</em>. Offene Probleme stehen im Coding-Kontext, damit niemand dieselbe Falle zweimal entdeckt.</td><td>developer</td></tr>
          <tr><td><strong>Verlauf</strong></td><td>Reine Zeitleiste über alles andere (Changelog, Entscheidungen, Issues angelegt/gelöst, Tasks angelegt/erledigt, Sessions) – nur Lesen, die letzten 200 Ereignisse.</td><td>– (automatisch)</td></tr>
          <tr><td><strong>Sessions</strong></td><td>Coding Sessions inklusive Handover (siehe „Coding Sessions &amp; Handover“). Claude-Code-Sitzungen auf registrierten Workspaces erscheinen automatisch (nur Metadaten, kein Inhalt der Unterhaltung).</td><td>developer</td></tr>
          <tr><td><strong>Secrets</strong></td><td>Zugangsdaten und Secret-Dateien, verschlüsselt im Vault, getrennt nach development/staging/production (siehe „Secrets &amp; DevDeck Vault“).</td><td>maintainer</td></tr>
          <tr><td><strong>Workspaces</strong></td><td>Die Arbeitskopien des Projekts auf den Maschinen: Prüfen, Sync, Pushen, Importieren, Provision, Deploy, Bearbeiten, Entfernen (siehe „Workspaces“).</td><td>developer (Pushen/Import/Deploy/Entfernen: maintainer)</td></tr>
          <tr><td><strong>Integrationen</strong></td><td>Konnektoren zu externen Diensten: GitHub, Vercel (Deployments, Domains) und Supabase (Status, Region, Datenbankgröße); Vercel und Supabase werden nur gelesen und alle 15 Minuten aufgefrischt. Das Zugangs-Token liegt als Secret im Vault und wird nur serverseitig benutzt; „Prüfen“ testet die Verbindung.</td><td>maintainer</td></tr>
          <tr><td><strong>Apps</strong></td><td>Android- und iOS-Apps des Projekts mit allen Versionen: Build-Nummer, Kanal, Status (In Entwicklung, Intern, Beta/TestFlight, In Prüfung, Rollout, Veröffentlicht, Abgelehnt), Ablageort der Builds, Store-Link und Changelog-Eintrag. Von Hand pflegen oder per „Aus Store abrufen“ (Google Play Service-Account bzw. App Store Connect .p8 + Issuer-ID + Key-ID, nur lesend, Zugang als Secret im Vault). Der Abruf läuft automatisch alle 6 Stunden (je App abschaltbar), Fehler erscheinen im Dashboard; „Importieren“ übernimmt Apps/Versionen als JSON. Die aktuelle Version steht in der Projektliste und im Dashboard.</td><td>maintainer</td></tr>
          <tr><td><strong>Backups</strong></td><td>Sicherung der Projektdaten (Datenbank, Storage, SQLite-Dateien, Datenordner) auf einer eingetragenen Maschine – siehe „Projekt-Backups“.</td><td>Einrichten/Sichern: maintainer · Restore: owner</td></tr>
          <tr><td><strong>Backup-Log</strong></td><td>Verlauf aller Backup- und Restore-Läufe mit Fehlermeldungen – auch geplante Backups, die nicht starten konnten (z. B. Maschine offline), und fehlgeschlagene Agent-Aufträge. Filter „nur Fehler“.</td><td>– (automatisch)</td></tr>
          <tr><td><strong>Sync-Log</strong></td><td>Verlauf aller Sync-, Push-, Provision- und Deploy-Aufträge mit Maschine, Pfad, Status und – bei Fehlern – der genauen Meldung. Scheitert der letzte Sync eines Workspaces an einem abgewichenen Branch, steht hier der Knopf „Zusammenführen &amp; syncen“.</td><td>– (automatisch)</td></tr>
        </tbody></table>

        <h3>Entscheidungen – wofür?</h3>
        <p>Hier hält das Team <strong>wichtige Festlegungen mit Begründung</strong> fest (in der Softwareentwicklung „Architecture Decision Records“): etwa „Wir nutzen SQLite statt PostgreSQL“, „Deploy läuft über GitHub, nicht per Dateikopie“
        oder „Nur die Maintainer dürfen Secrets sehen“. Der Nutzen: Nach Monaten – oder wenn ein neuer Mitarbeiter oder eine KI einsteigt – ist nachvollziehbar, <em>was</em> beschlossen wurde und <em>warum</em>, und welche Alternative verworfen wurde.
        So wird nicht dieselbe Diskussion zweimal geführt oder eine bewusste Entscheidung versehentlich rückgängig gemacht.</p>
        <p>Eine Entscheidung hat: <strong>Titel</strong> (die Festlegung in einem Satz), <strong>Begründung</strong> (warum), <strong>Kontext</strong> (Ausgangslage) und <strong>verworfene Alternative</strong>.
        Ablauf: <span class="badge warn">vorgeschlagen</span> (jeder developer kann einen Vorschlag erfassen, auch per <code>devdeck decision add &lt;titel&gt;</code>) →
        <span class="badge ok">akzeptiert</span> oder <span class="badge bad">abgelehnt</span> (ein maintainer bewertet; das Datum der Bewertung wird festgehalten) →
        später ggf. <em>abgelöst</em>, wenn eine neuere Entscheidung sie ersetzt (die alte bleibt als Historie stehen und wird nicht gelöscht).
        <strong>Akzeptierte</strong> Entscheidungen (die 15 neuesten) übernimmt DevDeck als Abschnitt „Getroffene Entscheidungen“ in den Coding-Kontext (<code>.devdeck/CONTEXT.md</code>) – Coding-Agents richten sich dann danach.
        Entscheidungen erscheinen außerdem im <em>Verlauf</em>. Die Liste ist anfangs leer; „Keine Entscheidungen erfasst“ ist also normal, solange noch nichts festgehalten wurde.</p>`,
    },
    {
      id: 'tasks',
      icon: 'tasks',
      title: 'Tasks',
      body: `
        <p>Einfache Aufgabenverwaltung je Projekt: Titel, Beschreibung, Priorität (1–5) und Status
        (<code>offen → in Arbeit → erledigt</code>, oder <code>verworfen</code>). Jede Statusänderung landet im
        Audit-Log. Tasks ersetzen kein vollständiges Ticketsystem – sie sind als schneller, DB-gestützter
        Kontext für Entwickler und Coding Agents gedacht.</p>`,
    },
    {
      id: 'issue-sync',
      icon: 'tasks',
      title: 'Tasks & GitHub Issues',
      body: `
        <p>DevDeck kann seine <strong>Tasks</strong> und <strong>Known Issues</strong> mit den <strong>GitHub Issues</strong> des Projekt-Repositories <strong>in beide Richtungen abgleichen</strong>: Ein neuer oder geänderter Eintrag in DevDeck erscheint
        als Issue auf GitHub – und umgekehrt. Standardmäßig ist der Abgleich <em>aus</em>; einschalten unter <em>Projekt → Integrationen</em> beim GitHub-Konnektor mit „Issue-Abgleich einschalten“ (Maintainer; das Token im Vault braucht
        Schreibrecht auf „Issues“). Vor dem Einschalten fragt DevDeck nach und nennt, wie viele bestehende Einträge als Issues angelegt werden. Ohne eingeschalteten Abgleich bleiben Tasks nur in DevDeck – sie kommen nicht von selbst aus GitHub.</p>
        <table><thead><tr><th>DevDeck</th><th>GitHub</th></tr></thead><tbody>
          <tr><td><strong>Task</strong> (Titel, Beschreibung)</td><td>Issue ohne Label <code>bug</code>/<code>known-issue</code> (Titel, Text)</td></tr>
          <tr><td><strong>Known Issue</strong></td><td>Issue mit Label <code>bug</code> oder <code>known-issue</code></td></tr>
          <tr><td>Task <em>offen</em> / <em>in Arbeit</em></td><td>Issue offen / offen mit Label <code>in-progress</code></td></tr>
          <tr><td>Task <em>erledigt</em> / <em>verworfen</em></td><td>Issue geschlossen („completed“) / geschlossen („not planned“)</td></tr>
          <tr><td>Task-Priorität 1–5</td><td>Label <code>P1</code> … <code>P5</code></td></tr>
          <tr><td>Known Issue <em>offen</em> / <em>gelöst</em></td><td>Issue offen / geschlossen</td></tr>
          <tr><td>Schwere niedrig / mittel / hoch</td><td>Label <code>severity-low</code> / <code>severity-medium</code> / <code>severity-high</code></td></tr>
        </tbody></table>
        <p><strong>Wann wird abgeglichen?</strong> Lokale Änderungen gehen nach wenigen Sekunden an GitHub, Änderungen auf GitHub holt DevDeck alle 5 Minuten (oder sofort mit „Jetzt abgleichen“). Pro Eintrag gilt: Hat sich nur eine Seite geändert, wird sie übernommen;
        wurde <em>derselbe</em> Eintrag auf beiden Seiten verändert, <strong>gewinnt GitHub</strong> (der Lauf meldet die Anzahl der Konflikte). Andere Labels, Kommentare, Zuständige und Meilensteine auf GitHub bleiben unangetastet – DevDeck verwaltet nur die oben genannten Labels, Titel, Text und Zustand.
        Pull Requests werden ignoriert. Ein Task mit GitHub-Verknüpfung zeigt die Issue-Nummer <code>#12</code> als Link. Beim ersten Lauf legt DevDeck höchstens 50 Issues an, der Rest folgt in den nächsten Läufen (Schonung der GitHub-Limits).
        Wird ein Issue auf GitHub <em>gelöscht</em>, bleibt der DevDeck-Eintrag bestehen und wird nicht erneut angelegt. „Abgleich aus“ stoppt die Synchronisation, die Verknüpfungen bleiben erhalten.
        <strong>Tasks und Known Issues bleiben getrennte Tabs</strong> – auf GitHub ist beides ein Issue, das Label entscheidet, wohin ein neues Issue aus GitHub kommt.</p>`,
    },
    {
      id: 'sessions',
      icon: 'code',
      title: 'Coding Sessions & Handover',
      body: `
        <p>Eine <strong>Coding Session</strong> markiert den Zeitraum, in dem an einem Projekt gearbeitet wird
        (manuell oder durch einen Coding Agent wie Claude Code). Beim Beenden kann ein strukturierter
        <strong>Handover</strong> erfasst werden: erledigte Punkte, offene Punkte, geänderte Dateien und Notizen.
        Damit kennt die nächste Session (auch auf einem anderen Rechner) sofort den letzten Stand, ohne die
        komplette Historie neu lesen zu müssen.</p>
        <p>Der DevDeck Agent kann eine Session zusätzlich serverseitig als „gestartet“/„beendet“ markieren, wenn
        er einen Coding Agent direkt im Workspace startet.</p>`,
    },
    {
      id: 'secrets',
      icon: 'key',
      title: 'Secrets & DevDeck Vault',
      body: `
        <p>Secret-<strong>Werte</strong> werden getrennt von den Metadaten gespeichert: Name, Beschreibung,
        Typ (<code>env</code>/<code>file</code>) und Environment (<code>development</code>/<code>staging</code>/
        <code>production</code>) liegen in der normalen Datenbank – der eigentliche Wert liegt
        <strong>AES-256-GCM-verschlüsselt</strong> in einer separaten Vault-Datei.</p>
        <p><strong>Wofür sind die Umgebungen (development / staging / production)?</strong></p>
        ${ENV_HELP_HTML}
        <p><strong>Wie kommen Secrets auf eine Maschine?</strong> Das stellst du je Maschine und Projekt unter <em>Maschinen → Maschine → Projekte</em> ein:
        <code>.env</code>, <code>credentials.md</code>, beides, nur auf Abruf oder gar nicht.</p>
        <ul>
          <li>Entwicklungs-Secrets und den Git-Zugang geben Maintainer frei; <em>staging</em> und <em>production</em> nur Owner oder Admins mit ihrem Passwort.</li>
          <li>Eigene oder von Hand geänderte Dateien überschreibt DevDeck nie von selbst. In Git versionierte Dateien bleiben immer unangetastet, neue Dateien nimmt es vorher von Git aus.</li>
          <li>Änderst du ein Secret, bekommt die Maschine es innerhalb etwa einer Minute, sobald sie online ist. Entziehst du die Freigabe, löscht sie die unveränderten Dateien wieder.</li>
          <li>Auf Abruf: <code>devdeck env run -- &lt;Befehl&gt;</code> im Projektordner startet einen Befehl mit den Werten, ohne sie zu speichern.</li>
          <li>Grenze: Wer die Maschine benutzt, kann die freigegebenen Werte lesen. Bei Verlust des Rechners widerrufen <em>und</em> die Zugangsdaten bei den Anbietern erneuern, denn eine ausgeschaltete Maschine löscht nichts.</li>
        </ul>
        <p>Zugriff läuft über Capabilities, nicht nur über die Projektrolle:</p>
        <table><thead><tr><th>Capability</th><th>Bedeutung</th></tr></thead><tbody>
          <tr><td><span class="mono">secret.metadata.read</span></td><td>Name/Beschreibung sehen (nie den Wert)</td></tr>
          <tr><td><span class="mono">secret.use</span></td><td>Wert als <code>.env</code>-Variable projizieren lassen (z. B. durch den Agenten)</td></tr>
          <tr><td><span class="mono">secret.reveal</span></td><td>Wert im Browser anzeigen – wird immer auditiert</td></tr>
          <tr><td><span class="mono">secret.update</span></td><td>Wert setzen/ändern/löschen</td></tr>
          <tr><td><span class="mono">secret.file.deploy</span></td><td>als Datei in den Workspace schreiben (z. B. <code>service-account.json</code>)</td></tr>
        </tbody></table>
        <p><code>owner</code>/<code>maintainer</code> haben implizit alle Capabilities, <code>developer</code>
        nur <code>metadata.read</code> + <code>use</code>, <code>viewer</code> nur <code>metadata.read</code>.
        Secret-Werte erscheinen <strong>niemals</strong> im Audit-Log, in Logs oder in der generierten
        <code>.devdeck/SECRETS.md</code> – dort stehen nur Namen und Beschreibungen.</p>`,
    },
    {
      id: 'maschinen',
      icon: 'monitor',
      title: 'Maschinen & Agent',
      body: `
        <p>Jeder Entwicklungsrechner muss einmalig per <strong>Enrollment-Token</strong> verbunden werden
        (einmalig verwendbar, läuft ab, wird nur gehasht gespeichert). Danach erhält die Maschine ein eigenes,
        <strong>jederzeit widerrufbares</strong> Token und meldet sich alle 30 Sekunden per Heartbeat.</p>

        <h3>Wie verbindet sich mein PC? (kein SSH)</h3>
        <p>Es gibt <strong>keine SSH-Verbindung</strong> und keinen eingehenden Zugriff vom DevDeck Server auf
        deinen Rechner – es läuft genau andersherum. Der <strong>DevDeck Agent</strong> auf deinem Rechner baut
        selbst eine ausgehende HTTPS-Verbindung zum Server auf: alle 30 Sekunden ein Heartbeat, alle paar
        Sekunden eine Abfrage „gibt es ein Kommando für mich?“ (Long-Poll). Dein Rechner braucht dafür
        <strong>keinen offenen eingehenden Port</strong> und keine Portweiterleitung in Firewall/Router – er
        muss den DevDeck Server nur per HTTP(S) erreichen können (z. B. <code>http://<server>:8080</code> im
        selben Netz, oder eine extern erreichbare Adresse, falls du remote arbeitest).</p>
        <p>SSH kommt in diesem Setup höchstens an einer ganz anderen Stelle vor: wenn dein Git-Remote selbst
        per SSH angesprochen wird (<code>git@github.com:...</code>). Das ist eine Verbindung zwischen deinem
        Rechner und GitHub/GitLab – damit hat DevDeck nichts zu tun.</p>

        <h3>Rechner verbinden – Schritt für Schritt</h3>
        <ol>
          <li>In der Web-UI: <strong>Maschinen → „Maschine hinzufügen“</strong> (als Projekt-Maintainer/
            Owner oder Admin) – Projekt und Gültigkeit wählen. Es öffnet sich der <strong>Installations-Dialog</strong> (siehe unten); das Token wird nur einmal angezeigt und läuft nach der gewählten Zeit ab.</li>
          <li><strong>Der einfache Weg (Windows, macOS):</strong> Im Dialog den <strong>Einrichtungscode</strong> kopieren, das <strong>Installationsprogramm</strong> herunterladen und starten. Es bringt Node.js mit, braucht keine Administratorrechte, fragt nach Code, Rechnername und Projektordner und startet den Agent.
            Die Programme sind nicht mit einem gekauften Zertifikat signiert, deshalb warnt das System beim ersten Start: Windows „Weitere Informationen → Trotzdem ausführen“, macOS „Systemeinstellungen → Datenschutz &amp; Sicherheit → Dennoch öffnen“. Updates kommen wie gewohnt per Knopf, geladen aus den GitHub Releases.</li>
          <li><strong>Mit Skript (alle Systeme):</strong> Im Dialog das Betriebssystem der neuen Maschine wählen (Windows, Linux, macOS), optional Installationsordner, Workspace-Root, Maschinenname und „Agent beim Start automatisch starten“ vorgeben und
            <strong>„Skript herunterladen“</strong> – auf der Maschine ausführen (Windows: <code>powershell -ExecutionPolicy Bypass -File .\install-devdeck-agent.ps1</code>, Linux/macOS: <code>bash install-devdeck-agent.sh</code>). Das Skript prüft Git und Node.js (unter Windows bietet es die Installation per winget an),
            fragt Installationsordner, Workspace-Root, Maschinenname und Autostart mit deinen Werten als Vorschlag ab, holt den Code, baut ihn, registriert die Maschine, richtet den Autostart ein und startet den Agent. Statt des Skripts gibt es unter „Befehle kopieren“ dieselben Schritte als Befehlsliste zum Einfügen ins Terminal.
            Das Skript enthält das einmalige Token – nach der Installation löschen.</li>
          <li><em>Von Hand:</em> Auf dem Zielrechner (Windows/macOS/Linux) das DevDeck-Repository auschecken und einmalig bauen:
            <pre>git clone &lt;devdeck-repo&gt;
cd devdeck
npm install
npm run build</pre>
          </li>
          <li>Agent einmalig mit dem Token registrieren:
            <pre>node packages/agent/dist/index.js enroll --server http://<server>:8080 --token &lt;TOKEN&gt;</pre>
          </li>
          <li>Agent starten:
            <pre>node packages/agent/dist/index.js start</pre>
            Läuft im Vordergrund, solange das Terminal offen bleibt. Im Hintergrund: <code>node packages/agent/dist/index.js start-background</code>; Autostart ein-/ausschalten: <code>node packages/agent/dist/index.js autostart on|off|status</code> (oder per Schalter in der Maschinenliste).</li>
          <li>Die Maschine erscheint danach unter <strong>Maschinen</strong> mit Status
            <span class="badge ok">online</span>. Widerruf jederzeit mit einem Klick.</li>
        </ol>

        <h3>Voraussetzungen je Betriebssystem</h3>
        <table><thead><tr><th>OS</th><th>Node.js installieren</th><th>Agent dauerhaft laufen lassen</th></tr></thead><tbody>
          <tr><td>Windows</td><td>Installer von nodejs.org oder <code>winget install OpenJS.NodeJS.LTS</code></td>
            <td>Terminal offen lassen, oder als Aufgabe in der Aufgabenplanung („Beim Anmelden ausführen“)</td></tr>
          <tr><td>macOS</td><td><code>brew install node git</code></td>
            <td><code>launchd</code>-Dienst (<span class="mono">~/Library/LaunchAgents/...plist</span>) oder
              Terminal/<span class="mono">tmux</span> offen lassen</td></tr>
          <tr><td>Linux</td><td>Paketmanager (<code>apt install nodejs npm git</code>) oder NodeSource-Repo</td>
            <td><code>systemd</code>-User-Service, z. B. <span class="mono">systemctl --user enable --now
              devdeck-agent</span></td></tr>
        </tbody></table>
        <p class="muted text-sm">Ein fertiges systemd-/launchd-Unit-Template sowie ein installierbares
        <span class="mono">devdeck-agent</span>-Kommando sind Teil der noch ausstehenden DevDeck-CLI-Phase –
        aktuell startet man den Agenten direkt per <span class="mono">node .../dist/index.js</span>.</p>

        <h3>Maschinen-Details</h3>
        <p>Ein Klick auf den <strong>Namen</strong> einer Maschine öffnet ihre Detailseite (Tabs <em>Übersicht</em>, <em>Inventar</em>, <em>Anwendungen</em>, <em>Patches</em> und <em>Logs</em>; weitere folgen). Der Agent (ab 0.9.0) sammelt dafür
        beim Start und danach alle 15 Minuten ein <strong>Inventar</strong> – auf Windows, Linux und macOS, nur Metadaten, keine Inhalte oder Passwörter:
        <em>Laufwerke</em> (frei/gesamt), <em>Gerät</em> (Computername, Hersteller, Modell, Prozessor, Seriennummer, RAM, BIOS), <em>Betriebssystem</em> (Version, Build, Sprache),
        <em>Sicherheit</em> (Secure Boot, Firewall, Verschlüsselung, Virenschutz bzw. FileVault/SIP/Gatekeeper, TPM, ausstehender Neustart; grün = in Ordnung, gelb = Hinweis, rot = Problem, grau = nicht ermittelbar),
        <em>Verwaltung</em> (Agent, IP-Adresse, Startzeit) und <em>Eigene Felder</em>. Was ein System nicht hergibt (z. B. ohne Administratorrechte), bleibt leer oder „Unbekannt“ – es wird nie geraten.
        <strong>Eigene Felder</strong> (Besitzer der Maschine oder Admin): beliebige Angaben als „Bezeichnung: Wert“, eine pro Zeile (z. B. Standort, Zuständiger, Kaufdatum) – bitte keine Passwörter, dafür gibt es den Vault.
        Der Tab <strong>Inventar</strong> zeigt die Hardware im Detail, je Abschnitt mit Zeitstempel: <em>Gerät</em>, <em>Sicherheit</em> (inkl. TPM-Hersteller/-Spezifikation, soweit ohne Administratorrechte lesbar),
        <em>Prozessor</em> (Name, Hersteller, Kerne/Threads, Takt, Datenbreite, L2-Cache, Architektur), <em>BIOS</em>, <em>Speichermodule</em> (Hersteller, Kapazität, Teilenummer, Steckplatz, Bauform, Geschwindigkeit)
        und <em>Netzwerkverbindungen</em> (Name, MAC, IPv4/IPv6, verbunden). Unter Linux brauchen die Speichermodule Root-Rechte (<code>dmidecode</code>) – ohne bleibt der Abschnitt leer; unter macOS mit Apple Silicon erscheint der gemeinsame Arbeitsspeicher als ein Eintrag.
        Ist noch kein Inventar da, ist der Agent zu alt (Übersicht ab 0.9.0, Inventar-Details ab 0.10.0): unter <em>Maschinen</em> „Agent updaten“.</p>

        <p>Der Tab <strong>Anwendungen</strong> listet die <strong>installierte Software</strong> mit Name, Version, Hersteller, Kennung und Quelle – mit Suchfeld und Filter nach Quelle, Zeitstempel der letzten Erfassung
        (der Agent ab 0.11.0 liest sie beim Start und danach stündlich; angezeigt werden die ersten 500 Treffer, „alle anzeigen“ lädt den Rest).
        <em>Windows:</em> Programme aus den Uninstall-Schlüsseln der Registry (Quelle <em>MSI</em>, <em>Add or remove programs</em> bzw. <em>(user)</em> für Benutzerinstallationen); Updates und ausgeblendete Nicht-MSI-Einträge entfallen, Microsoft-Store-Apps sind nicht enthalten.
        <em>Linux:</em> Pakete des Paketmanagers (<code>dpkg</code>, sonst <code>rpm</code> oder <code>pacman</code>) sowie <code>snap</code> und <code>flatpak</code>, soweit vorhanden – Hersteller ist bei dpkg der Paketbetreuer. Das sind oft viele hundert Einträge, gespeichert werden höchstens 2500.
        <em>macOS:</em> Programme aus <code>system_profiler</code> (Quelle Apple, Mac App Store, Identifizierter Entwickler) und Homebrew-Pakete. Nicht über den Paketmanager installierte Programme (portable Apps, selbst kompiliert) kennt DevDeck nicht.</p>

        <p>Der Tab <strong>Patches</strong> zeigt, <strong>welche Updates ausstehen</strong> (Agent ab 0.12.0, Prüfung beim Start und danach alle 6 Stunden; die erste kann einige Minuten dauern):
        Zusammenfassung (Gesamtstatus, Anzahl ausstehender/kritischer/sicherheitsrelevanter Updates, Neustart erforderlich, zuletzt installiert), die Tabelle <em>Ausstehende Updates</em> (Hersteller, Name, installierte und verfügbare Version,
        Art System/Programm, Status <span class="badge bad">Kritisch</span> · <span class="badge warn">Sicherheit</span> · <span class="badge accent">Update verfügbar</span>) und <em>Zuletzt installierte Updates</em>.
        <em>Windows:</em> ausstehende Windows-Updates über den Windows Update Agent (Schweregrad Kritisch/Wichtig laut Microsoft) und veraltete Programme über <code>winget</code>; installierte Updates aus der Hotfix-Liste.
        <em>Linux:</em> <code>apt list --upgradable</code> (Sicherheits-Suiten werden als „Sicherheit“ markiert), sonst <code>dnf</code> (mit Sicherheitsmeldungen) oder <code>checkupdates</code>; das Ergebnis ist so aktuell wie die Paketliste – der Tab nennt deren Alter (die Pakete selbst aktualisiert DevDeck nicht).
        <em>macOS:</em> <code>softwareupdate -l</code> und <code>brew outdated</code>. <strong>Wichtig:</strong> Das ist kein Hersteller-Scanner mit Schwachstellen-Datenbank: Gelistet wird nur, was ein Update braucht; „aktuell“ heißt „dem System ist kein Update bekannt“.
        Programme, die weder winget noch ein Paketmanager kennt, werden nicht bewertet.</p>

        <p>Der Tab <strong>Logs</strong> zeigt die <strong>Fehlermeldungen der Maschine</strong> (nur Stufen Kritisch und Fehler) mit Zeit, <em>Log</em> (aus welchem Protokoll der Eintrag stammt), Quelle (Anbieter, Dienst oder Prozess), ID, Ebene und Meldung –
        neueste zuerst, mit Suche und Filter nach Log und Ebene; über der Tabelle steht, wie viele Einträge je Log gespeichert sind. Der Agent (ab 0.13.0) liest sie alle 15 Minuten (beim ersten Mal die letzten 7 Tage) und überträgt nur Neues.
        <em>Windows:</em> Ereignisanzeige, Protokolle <em>System</em> (dort auch Hardware-/Laufwerksfehler, z. B. Anbieter disk, Ntfs, WHEA-Logger) und <em>Application</em>; das Sicherheitsprotokoll braucht Administratorrechte und wird nicht gelesen.
        <em>Linux:</em> systemd-Journal (Priorität „err“ und schlimmer, getrennt in <em>journal (System)</em> und <em>journal (Kernel)</em> – letzteres sind Treiber-/Hardwarefehler) sowie der Kernel-Ringpuffer <em>dmesg</em>, soweit lesbar.
        Damit der Agent <em>alle</em> Journal-Einträge sieht, muss sein Benutzer in der Gruppe <code>systemd-journal</code> (oder <code>adm</code>) sein, sonst sieht er nur eigene – der Tab weist darauf hin.
        <em>macOS:</em> Systemprotokoll (<code>log show</code>, Error und Fault) sowie Absturz- und Kernel-Panic-Berichte aus <em>DiagnosticReports</em>.
        <strong>Aufbewahrung:</strong> Einträge werden <strong>30 Tage</strong> gespeichert und danach automatisch gelöscht (beim Eintreffen neuer Logs und alle 6 Stunden); zusätzlich gilt eine Obergrenze von 5000 Einträgen je Maschine (die ältesten fallen zuerst weg), damit die Datenbank nicht überläuft.
        Meldungen werden auf 600 Zeichen gekürzt. Logs können versehentlich sensible Angaben enthalten (Pfade, Benutzernamen) – sie sind nur für Berechtigte der Maschine sichtbar.</p>

        <h3>Updates installieren (Tab „Patches“) und Sicherheitshinweis</h3>
        <p>Im Tab <em>Patches</em> lassen sich ausstehende Updates direkt installieren: je Zeile mit dem Download-Symbol <strong>einzeln</strong> oder per Häkchen <strong>mehrere auf einmal</strong> („Alle auswählen“, „Sicherheitsupdates“, dann „… installieren“).
        Vor dem Start fragt DevDeck nach; die Installation läuft auf der Maschine, der Fortschritt wird angezeigt, danach steht je Update „Installiert“ oder „Fehlgeschlagen“ mit der Meldung des Systems da.
        <strong>Ein nötiger Neustart wird nie ausgeführt</strong> – er wird nur als Hinweis angezeigt („Neustart erforderlich – manuell am Computer durchführen“).
        Voraussetzungen: Besitzer/Admin der Maschine, Maschine online, Agent ab 0.15.0. Der Agent installiert ausschließlich Updates, die eine frische Prüfung als ausstehend meldet, und führt nie eigene Befehle aus.
        <strong>Windows:</strong> Windows-Updates über den Windows Update Agent – dafür muss der Agent mit <em>Administratorrechten</em> laufen; Programm-Updates über <code>winget</code>.
        <strong>Linux:</strong> <code>apt</code> bzw. <code>dnf</code> (Arch/pacman nicht, Teil-Updates sind dort nicht empfohlen); der Agent braucht Root-Rechte oder eine <code>sudo</code>-Regel ohne Passwort (<code>NOPASSWD</code>) für den Paketmanager.
        <strong>macOS:</strong> <code>softwareupdate</code> (sudo ohne Passwort nötig) und Homebrew.
        Wo etwas fehlt, steht der Grund in der Meldung beim jeweiligen Update.</p>
        <p><strong>Sicherheitshinweis in der Kopfleiste:</strong> Gibt es auf einer Maschine, auf die du Zugriff hast, ausstehende <em>sicherheitsrelevante</em> Updates (kritisch oder Sicherheit), erscheint ganz oben ein Schild-Symbol mit der Anzahl der betroffenen Maschinen
        (rot, wenn kritische dabei sind). Ein Klick listet die Maschinen; ein Eintrag öffnet direkt deren Tab <em>Patches</em>. Die Anzeige verschwindet, sobald die Updates installiert sind.</p>

        <h3>Befehle auf einer Maschine ausführen</h3>
        <p>Der Tab <strong>Befehle</strong> auf der Detailseite einer Maschine (nur Admins, Agent ab 0.20.0) führt einen frei eingegebenen Befehl aus, z. B. <code>claude update &amp;&amp; claude --version</code>, und zeigt Ausgabe und Exit-Code. Schutz:</p>
        <ul>
          <li><strong>Lokal freischalten:</strong> Standard ist gesperrt. Nur auf der Maschine selbst, als Benutzer des Agents: <code>node packages/agent/dist/index.js commands on</code> (befristet: <code>--hours 8</code>; sperren: <code>commands off</code>, wirkt sofort). Der Server kann das nicht einschalten.</li>
          <li><strong>Passwort bei jedem Befehl</strong>, mit Sperre nach mehreren Fehlversuchen.</li>
          <li><strong>Audit-Log</strong> mit Befehl, Benutzer und Ergebnis, zusätzlich im lokalen Agent-Log. Daher keine Passwörter in Befehle schreiben. Die Ausgabe sehen nur Admins (wird nach 14 Tagen gelöscht).</li>
          <li><strong>Grenzen:</strong> nie als root, ein Befehl gleichzeitig, Zeitlimit höchstens 30 Minuten, keine Eingaben (<code>sudo</code> mit Passwortabfrage geht nicht). Wird ein Befehl nicht binnen einer Minute abgeholt, verfällt er.</li>
        </ul>
        <p>Auf einer freigeschalteten Maschine kann jeder, der dein Admin-Passwort hat oder den DevDeck-Server übernimmt, alles tun, was der Agent-Benutzer darf. Ohne HTTPS kann außerdem jemand im selben Netz mitlesen oder Befehle einschleusen. Deshalb nur freischalten, wo es gebraucht wird.</p>

        <h3>Remote: Bildschirm der Maschine im Browser</h3>
        <p>Auf der Detailseite einer Maschine zeigt der Tab <strong>Remote</strong>, ob dort ein VNC-Server läuft (Port, Software, ob er nur lokal oder auch im Netzwerk erreichbar ist) und öffnet mit <strong>Verbinden</strong> den Bildschirm direkt in DevDeck – mit
        Strg+Alt+Entf, Einfügen aus der Zwischenablage und Vollbild. Der Agent baut die Verbindung <em>ausgehend</em> zum Server auf; es muss kein Port auf der Maschine freigegeben werden. Zugriff haben nur Besitzer und Admins, jede Sitzung steht im Audit-Log (nie die Inhalte).</p>
        <p>Läuft noch kein VNC-Server, schlägt der Tab die Einrichtung vor: <strong>„Über den DevDeck-Agent einrichten“</strong> (Windows: TightVNC per winget, der Agent muss als Administrator laufen; Linux: x11vnc als Benutzerdienst auf X11-Desktops, Paketinstallation nur mit Root bzw. sudo ohne Passwort)
        oder <strong>passende Befehle zum Kopieren</strong> – auch für Wayland, Server ohne Desktop und den Mac. Das Passwort wird zufällig erzeugt und verschlüsselt im Vault abgelegt; mit „Passwort“ trägst du ein selbst gesetztes ein. Voraussetzung: Agent ab 0.19.0.</p>
        <h3>Schalter „Autostart“ pro Maschine</h3>
        <p>Der Schalter <strong>Autostart</strong> (in der Maschinenliste und unter <em>Übersicht → Verwaltung</em>) legt fest, ob der Agent auf der Maschine beim Hochfahren bzw. Anmelden von selbst startet. Einschalten nimmt den Agenten in den Autostart auf,
        Ausschalten entfernt den Eintrag wieder – der gerade laufende Agent wird dabei weder gestoppt noch doppelt gestartet. Umgesetzt wird es je System ohne Administratorrechte:
        <strong>Windows</strong> Run-Eintrag des Benutzers (Start ohne sichtbares Fenster beim Anmelden), <strong>Linux</strong> systemd-Benutzerdienst <code>devdeck-agent.service</code> (soll er auch ohne Anmeldung starten, einmalig <code>sudo loginctl enable-linger $USER</code>;
        DevDeck weist darauf hin), <strong>macOS</strong> LaunchAgent <code>de.devdeck.agent</code> (greift beim nächsten Anmelden). Der Schalter ist nur für Besitzer/Admin bedienbar, die Maschine muss online sein und den Agent ab 0.14.0 haben
        (sonst vorher „Agent updaten“). Ein „?“ hinter „Autostart“ heißt: Der Zustand wurde noch nicht gemeldet.</p>
        <p><strong>Windows, ab Agent 0.24.2:</strong> Mit eingeschaltetem Autostart sieht eine geplante Aufgabe (<code>DevDeckAgent-&lt;Benutzer&gt;</code>) alle 5 Minuten nach, ob der Agent noch läuft, und startet ihn sonst neu –
        zum Beispiel wenn ein Node.js-Update ihn beendet hat. Wer ihn mit <code>node packages/agent/dist/index.js stop</code> beendet, lässt ihn aus, bis er wieder gestartet wird.</p>

        <h3>Projekte auf einer Maschine</h3>
        <p>Im Tab <strong>Projekte</strong> einer Maschine (Agent ab 0.24.0) schaltest du ein, woran dort gearbeitet wird. Die Maschine lädt das Projekt herunter, installiert die Abhängigkeiten und
        bekommt die freigegebenen Secrets; ist sie offline, sobald sie sich innerhalb von 7 Tagen wieder meldet. Liegt das Projekt schon in dem Ordner, wird es übernommen, ohne deine Änderungen anzufassen.
        Für GitHub und GitLab (gitlab.com) nutzt sie zuerst ihre eigenen Zugangsdaten. Reichen die nicht, holt Git das Token des Konnektors (Projekt → Integrationen) bei jedem Zugriff aus DevDeck, falls du das erlaubt hast.
        Eigene Anmeldung einrichten: auf der Maschine einmal <code>git ls-remote &lt;Adresse&gt;</code> im Terminal ausführen.
        Ausschalten entfernt die Verwaltung und die von DevDeck angelegten Secret-Dateien, nie deinen Code.</p>

        <h3>Die drei Knöpfe pro Maschine</h3>
        <table><thead><tr><th>Knopf</th><th>Was passiert genau?</th><th>Voraussetzung</th></tr></thead><tbody>
          <tr><td><strong>Agent updaten</strong></td>
            <td>Beauftragt den Agenten, sich selbst zu aktualisieren: <code>git fetch</code> von <code>origin/main</code> (nur Fast-Forward, bei Bedarf Wechsel auf <code>main</code>),
              bei Bedarf Abhängigkeiten installieren (<code>npm ci</code>) und Build, dann ein Probelauf des neuen Codes und zuletzt der Neustart des Agenten. Scheitert Build oder Probelauf (oder sind versionierte Dateien im Agent-Ordner geändert),
              wird alles zurückgerollt und der alte Agent läuft weiter. Der Agent ist während des Neustarts kurz offline. Andere Maschinen und der Server bleiben unberührt –
              den Server aktualisierst du unter <em>System</em>.</td>
            <td>Maschine online, Agent mit Selbst-Update (sonst erscheint „Update-Anleitung“ für die einmalige manuelle Aktualisierung) Ab Agent 0.20.2 wartet das Update auf laufende Backups, Kopien und Befehle.</td></tr>
          <tr><td><strong>Root ändern</strong></td>
            <td>Ändert den <em>Workspace-Root</em> der Maschine, also das Verzeichnis, unter dem der Agent arbeiten darf. Der neue absolute Pfad wird auf der Maschine gespeichert
              (fehlendes Verzeichnis wird angelegt) und gilt sofort, ohne Neustart. Bestehende Dateien und Workspaces werden <em>nicht</em> verschoben oder gelöscht;
              Workspaces außerhalb des neuen Roots lassen sich allerdings nicht mehr synchronisieren/provisionieren, bis ihr Pfad angepasst wird.</td>
            <td>Maschine online, Agent mit Selbst-Update</td></tr>
          <tr><td><strong>Widerrufen</strong></td>
            <td>Entzieht der Maschine <em>sofort und dauerhaft</em> den Zugriff auf DevDeck: Das Agent-Token wird ungültig, wartende und laufende Aufträge werden abgebrochen,
              die zugehörigen Workspaces stehen auf „offline“. Die Maschine bleibt mit Status „revoked“ in der Liste (Nachvollziehbarkeit, Audit-Eintrag). Es wird <em>nichts gelöscht</em> –
              weder Daten auf dem Rechner noch Workspaces oder Projekte in DevDeck. Rückgängig geht nicht: Zum erneuten Verbinden einen neuen Enrollment-Token erzeugen und den Agenten
              neu registrieren (<code>enroll</code>). Der Knopf erscheint für Besitzer der Maschine und Admins und verlangt eine Bestätigung.</td>
            <td>Maschine nicht bereits widerrufen</td></tr>
        </tbody></table>

        <p>Der DevDeck Agent führt danach fest definierte Aktionen aus. <strong>Freie Befehle sind gesperrt</strong>, bis du die Maschine lokal freischaltest (siehe „Befehle auf einer Maschine ausführen“):</p>
        <ul>
          <li><code>workspace.status</code> / <code>workspace.sync</code> / <code>workspace.provision</code></li>
          <li><code>context.refresh</code> – erzeugt <code>.devdeck/*.md</code> aus der Datenbank</li>
          <li><code>env.refresh</code> – gleicht <code>.env</code>, <code>credentials.md</code> und Secret Files mit der Freigabe ab (nur für den Benutzer lesbar, nie committed)</li>
          <li><code>dependencies.install</code>, <code>editor.open</code>, <code>terminal.open</code>, <code>coding_agent.start</code></li>
        </ul>
        <p><strong>Update „erfolgreich“, aber die Version bleibt alt?</strong> „Agent updaten“ holt den Code (nur Fast-Forward), baut ihn, <em>startet den neuen Code probeweise</em>
        (schlägt das fehl, wird abgebrochen und der alte Agent läuft weiter) und startet den Agenten neu. Meldet der Agent danach weiter die alte Version, zeigt die Maschinen-Liste
        „Update nicht angekommen“ samt Startdatei, Commit und Node-Version des laufenden Prozesses. Typische Ursachen: ein <em>zweiter, älterer Agent-Prozess</em> (z. B. früher von Hand gestartet) läuft
        parallel; der Agent läuft aus einem <em>anderen Ordner</em> als dem aktualisierten; er wird von einem Prozess-Manager/Container gestartet, der alten Code festhält. Prüfen auf der Maschine:
        <code>ps -eo pid,lstart,cmd | grep "[a]gent/dist"</code> (Linux) bzw. Task-Manager (Windows) – es sollte genau <em>einen</em> Agent-Prozess geben; danach ihn einmal sauber neu starten.
        Hängende Aufträge („running“) werden nach 30 Minuten automatisch als fehlgeschlagen abgeschlossen.</p>
        <p><strong>Nach dem Update offline?</strong> Die Agent-Versionen 0.20.2 und 0.21.0 beendeten sich nach einem Update, ohne neu zu starten (behoben ab 0.23.1). Der neue Stand ist dann schon eingespielt,
        der Agent muss nur einmal gestartet werden. Linux mit Dienst: <code>systemctl --user start devdeck-agent</code>. Sonst im DevDeck-Ordner: <code>node packages/agent/dist/index.js start-background</code>
        (Windows mit Autostart: ab- und wieder anmelden genügt; ab Agent 0.24.2 startet er nach spätestens 5 Minuten von selbst).</p>
        <p><strong>Empfohlen unter Linux:</strong> den Agent als systemd-Dienst betreiben – dann gibt es genau einen Prozess und er startet nach jedem Update zuverlässig mit dem neuen Code:
        im DevDeck-Ordner <code>git pull --ff-only &amp;&amp; deploy/install-agent-service.sh --replace</code> (installiert nur den Agenten, nicht den Server; <code>--replace</code> beendet von Hand gestartete Agent-Prozesse;
        für Start ohne Login einmalig <code>sudo loginctl enable-linger $USER</code>).</p>`,
    },
    {
      id: 'workspaces',
      icon: 'package',
      title: 'Workspaces: Sync & Provision',
      body: `
        <p>Ein <strong>Workspace</strong> ist die lokale Arbeitskopie eines Projekts auf einer bestimmten
        Maschine (Pfad + zugeordnete Maschine). <strong>Der Pfad muss immer unterhalb des Workspace-Roots der Maschine liegen</strong>
        (Sicherheitsregel: der Agent arbeitet nur dort; den Root zeigt und ändert man unter <em>Maschinen</em>). Beim Registrieren und Bearbeiten
        zeigt DevDeck den Root an, schlägt ihn als Pfad vor und prüft die Eingabe. Mit <em>Bearbeiten</em> lassen sich Pfad, Maschine, Branch und
        Repository nachträglich ändern; <em>Entfernen</em> (Maintainer) löscht nur die Registrierung in DevDeck – nie Dateien auf der Maschine.
        Ohne eigenes Repository am Workspace nutzt Provision das Repository und den Standard-Branch des Projekts. Zwei sichere Operationen stehen zur Verfügung:</p>
        <p><strong>Status verstehen:</strong> Die Spalte <em>Status</em> kommt vom Agenten auf der Maschine. Er prüft Git, Repository, Toolchain und
        Abhängigkeiten laut optionalem <code>.devdeck/workspace.yaml</code>, die <code>.env</code> (nur wenn das Manifest eine Projektion verlangt), den
        Coding-Kontext und den Abgleich mit GitHub (unveröffentlichte Commits bzw. neuer Remote-Stand). Daraus folgt:
        <strong>ready</strong> = alles in Ordnung · <strong>warning</strong> = läuft, aber es gibt Hinweise · <strong>blocked</strong> = eine Voraussetzung fehlt
        (z. B. Ordner nicht vorhanden → Provision) · <strong>unknown</strong> = noch nicht geprüft. <em>Ein Klick auf den Status zeigt jeden Prüfpunkt mit Begründung.</em>
        Geprüft wird automatisch beim Registrieren/Ändern, bei Sync/Provision und – falls noch nie geprüft – sobald der Agent sich meldet;
        mit <em>Prüfen</em> geht es jederzeit manuell (read-only, ohne zu synchronisieren).</p>
        <p><strong>Sync</strong> prüft zuerst den Git-Status. Nicht committete, lokale Änderungen bleiben erhalten; betreffen sie Dateien,
        die das Update ebenfalls ändert, <strong>bricht der Agent sofort ab</strong> und nennt diese Dateien (nichts wird überschrieben; „Zusammenführen“ verlangt einen sauberen Stand) – erst danach folgen
        <code>fetch</code> + <code>pull --ff-only</code> (nie <code>reset</code>/<code>stash</code>/<code>clean</code>),
        ein Dependency-Check und ein Context-Refresh.</p>
        <p><strong>Branch abgewichen?</strong> Liegen auf der Maschine Commits, die nicht auf GitHub sind (z. B. Selbstheilungs-Commits eines Servers), während GitHub neue bekommen hat, ist ein reines Vorspulen nicht möglich. Der Sync bricht dann mit
        „Branch abgewichen“ ab, nennt die lokalen Commits und ändert nichts. Mit <strong>„Zusammenführen &amp; syncen“</strong> (Maintainer/Owner/Admin; erscheint beim Sync-Knopf und im Tab <em>Sync-Log</em>) führt DevDeck den GitHub-Stand per Merge-Commit hinein:
        lokale Commits bleiben erhalten, bei Konflikten wird abgebrochen und nichts verändert, gepusht wird dabei nichts. Voraussetzung: Agent ab 0.19.1.</p>
        <p><strong>Pushen</strong> (Maintainer/Owner/Admin) schickt die lokalen Commits der Maschine nach GitHub – ein normaler Push, nie Force. Der Knopf ist hervorgehoben und zeigt die Zahl, wenn Commits zu pushen sind; danach verschwindet die Warnung „n lokale Commits nicht gepusht“.
        Auf der Maschine brauchst du Zugangsdaten mit Schreibrecht (Deploy-Key oder Token), sonst meldet DevDeck das klar; ist der Branch geschützt, braucht es einen Pull Request. Hat GitHub neuere Commits, zuerst <em>Sync</em>, dann pushen. Voraussetzung: Agent ab 0.19.2.</p>
        <p><strong>Provision</strong> richtet einen neuen oder leeren Workspace komplett ein: Clone → Toolchain
        prüfen → Dependencies installieren → autorisierte Secrets/<code>.env</code> projizieren → Context erzeugen →
        Readiness bewerten. Trifft Provision auf ein nicht-leeres, nicht-Git-Verzeichnis, bricht es mit einer
        Rückfrage ab, statt etwas zu überschreiben.</p>
        <p><strong>Deploy</strong> (Maintainer, nur Linux-Maschinen, Agent ab 0.8.0): Bringt eine <em>produktiv laufende</em> Software auf den neuesten Stand.
        Ablauf: Arbeitskopie muss sauber sein (sonst Abbruch, nichts verändert) → <code>fetch</code> + Fast-Forward auf den <em>Deploy-Branch</em> des Workspaces (einstellbar unter „Bearbeiten“, sonst Standard-Branch des Projekts; im Deploy-Dialog einmalig änderbar) – die Maschine wechselt dabei notfalls auf diesen Branch.
        Commits, die nur auf der Maschine liegen, verhindern den Wechsel; gepushte Commits, die im Ziel fehlen, nur nach Rückfrage. So kommt Code vom PC auch dann auf den Server, wenn beide auf verschiedenen Branches standen: pushen → per Pull Request mergen → Deploy
        → <code>deploy</code>-Block aus <code>.devdeck/workspace.yaml</code> lesen → optional Installationsbefehl (nur wenn es neuen Code gab) → die genannten systemd-<em>Benutzer</em>dienste
        der Reihe nach neu starten → Gesundheitsprüfung (HTTP-Antwort 2xx einer Adresse auf localhost, sonst <code>systemctl --user is-active</code>). Wird ein Dienst nicht gesund oder scheitert ein Schritt,
        geht der Workspace automatisch auf den alten Commit zurück und die Dienste starten mit dem alten Stand neu. Das Ergebnis (Commits vorher/nachher, jeder Schritt) steht im Dialog und im Tab <em>Sync-Log</em>.
        Es werden nur Dienste neu gestartet, die im versionierten Manifest stehen – keine frei eingegebenen Befehle.
        <pre>deploy:
  timeout_seconds: 60          # so lange auf gesunde Dienste warten (5–600)
  install: .venv/bin/pip install -r requirements.txt   # optional, ohne Shell-Zeichen
  services:
    - unit: helferle-api
      health_url: http://localhost:5001/v1/health      # nur localhost
    - unit: helferle-gui
      health_url: http://localhost:5000/login
    - unit: helferle           # ohne health_url: is-active</pre>
        Projekte, die über GitHub/GitLab direkt auf Vercel laufen, brauchen kein Deploy hier – dort deployt der Push.</p>
        <p><strong>Ausrollen</strong> (Maintainer, Knopf neben „Workspace registrieren“): Der ganze Weg vom PC auf den Server in einem Schritt –
        PC pusht den Branch → DevDeck legt auf GitHub einen <em>Pull Request</em> in den Ziel-Branch an (Deploy-Branch des Server-Workspaces, sonst Standard-Branch; ein offener wird wiederverwendet)
        → mergt ihn normal (wartet bei Pflicht-Prüfungen auf „grün“) → der Server holt den Stand und deployt. Der Fortschritt steht im Dialog, der Lauf geht auch bei geschlossenem Dialog weiter und ist wiederholbar.
        Nur <em>committete</em> Änderungen werden ausgerollt. Voraussetzung: GitHub-Konnektor im Projekt (Tab „Integrationen“) mit Token „Pull requests“ + „Contents“ (Lesen und Schreiben).
        Bei <em>Merge-Konflikten</em> auf dem PC den Ziel-Branch in den Branch mergen und erneut ausrollen.</p>
        <p><strong>Von jedem PC coden, dann auf dem Server ausrollen:</strong> Auf jedem registrierten PC den Workspace des Projekts anlegen und <em>Provision</em> ausführen (klont das Repository), dort arbeiten und nach <code>main</code> pushen (Pull Request mergen).
        DevDeck gleicht den Workspace-Status <strong>alle paar Minuten mit GitHub ab</strong> (<code>git fetch</code>, nur lesend): Hat der Server hinter dem neuen Push zurück, steht bei seinem Workspace die Warnung <em>„n neue Commits auf dem Remote – Deploy ausführen“</em>. Ein Klick auf <em>Deploy</em> beim Workspace auf dem Server holt den Stand und startet die Dienste neu – danach verschwindet die Warnung.
        Ist GitHub vom Rechner aus nicht erreichbar (Netz oder Zugangsdaten), warnt der Status mit <em>„Remote nicht erreichbar“</em>, statt einen alten Stand als aktuell auszugeben.</p>
        <p><strong>Deploy bricht ab?</strong> Die Meldung steht im Dialog und im <em>Sync-Log</em>. <em>„lokale Änderungen“</em> nennt die Dateien: auf der Maschine committen oder entfernen (die Software darf nicht in versionierte Dateien schreiben).
        <em>„Kein deploy-Block“</em>: das Manifest liegt noch nicht auf dem Branch des Workspaces. <em>„Neustart von … fehlgeschlagen“</em>: Unit-Name falsch oder es ist keine Benutzer-Unit (<code>systemctl --user status &lt;unit&gt;</code> prüfen).
        <em>„… nicht gesund“</em>: der Dienst startet, antwortet aber nicht in der Zeit – der Workspace wurde auf den alten Stand zurückgesetzt; Logs mit <code>journalctl --user -u &lt;unit&gt;</code>.</p>
        <p><strong>Importieren</strong> (Maintainer): Der Agent liest im Workspace <code>CHANGELOG.md</code>,
        <code>ROADMAP.md</code>/<code>TODO.md</code> (Checkboxen <code>- [ ]</code>/<code>- [x]</code>, optional <code>(P1)</code>–<code>(P5)</code>)
        sowie <code>.env</code> und <code>credentials.md</code> und zeigt zuerst eine <strong>Vorschau</strong> (Secret-Namen, nie Werte).
        Nach Bestätigung landen Changelog-Einträge, Tasks und Secrets (verschlüsselt im Vault, in der gewählten Umgebung) in DevDeck.
        Bereits vorhandene Einträge werden übersprungen – der Import lässt sich gefahrlos wiederholen.
        Die Werte laufen dabei einmalig per HTTP im LAN vom Agent zum Server; Quelldateien danach nicht committen bzw. löschen.</p>
        <p><strong>Coding-Regeln:</strong> Bei Sync/Provision/Kontext-Refresh schreibt der Agent den Kontext nach <code>.devdeck/</code> und die
        Arbeitsregeln (Kontext lesen, nach jeder Änderung bauen/testen/pushen) nach <code>.claude/rules/devdeck.md</code>, die Claude Code beim
        Start lädt. Beides wird lokal per <code>.git/info/exclude</code> ignoriert – das Repository wird nicht verändert und der Sync nicht blockiert.
        Enthält das Repo eigene Regeln, genügt der Marker <code>&lt;!-- devdeck:rules-included --&gt;</code> in der <code>CLAUDE.md</code>.</p>`,
    },
    {
      id: 'workflow',
      icon: 'code',
      title: 'Entwickeln am PC & auf dem Server ausrollen',
      body: `
        <p>Typischer Ablauf, wenn du am PC (z. B. <em>mauriceZ</em>) entwickelst und DevDeck auf einem Server
        (z. B. <em>debian01</em>) läuft. <strong>Der Code reist ausschließlich über GitHub</strong> – DevDeck
        selbst überträgt keinen Quellcode.</p>
        <ol>
          <li><strong>Am PC arbeiten:</strong> im Workspace-Ordner (z. B. <code>D:\DEVDECK\DEV\devdeck</code>)
            einen Branch anlegen (<code>git checkout -b feature/xyz</code>) und mit Claude Code entwickeln.
            Claude Code hält dabei GitHub aktuell (Regel in <code>CLAUDE.md</code>: nach jeder Änderung bauen, testen, Pull Request, bei grüner CI mergen).
            Die Sitzung erscheint automatisch unter <em>Sessions</em> (Quelle „Claude Code“), sobald der
            Agent läuft und der Workspace registriert ist.</li>
          <li><strong>Auf GitHub bringen</strong> (macht Claude Code automatisch): bauen und testen, committen, pushen,
            Pull Request öffnen und Auto-Merge einschalten – GitHub mergt nach <code>main</code>, sobald die CI grün ist.</li>
          <li><strong>Server aktualisieren:</strong> in DevDeck unter <em>System</em> auf „Server aktualisieren“ klicken.
            Der neue Stand wird vorher mit einer Kopie der Datenbank zur Probe gestartet; startet er danach dreimal nicht, geht DevDeck von selbst auf den vorherigen Code zurück.
            Ein Backup wird automatisch erstellt, der neueste Stand von <code>main</code> geholt, gebaut und der Server
            neu gestartet (wenige Sekunden). Mit dem Schalter „auch alle Agents aktualisieren“ (Standard: an) holen sich danach
            alle online befindlichen Agents den neuen Stand selbst (Fast-Forward-Pull, Build, Neustart) – ein Klick für alles.
            Schlägt etwas fehl, bleibt der alte Stand aktiv. Das geht von jeder Maschine aus, die in DevDeck angemeldet ist.</li>
          <li><strong>Projekt-Workspaces</strong> mit <em>Sync</em> (<code>devdeck sync</code>) auf den neuen Stand bringen.
            Einzelne Agents lassen sich weiterhin unter <em>Maschinen</em> mit „Agent updaten“ aktualisieren;
            Agents unter Version 0.2.0 müssen einmalig von Hand aktualisiert werden.</li>
        </ol>
        <p><strong>Optional – ganz ohne Klick:</strong> Auf der Seite <em>System</em> kann das <em>automatische Update</em> eingeschaltet
        werden. Der Server prüft dann nachts zur gewählten Stunde (Standard 05:00, Serverzeit), ob <code>main</code> neuer ist, und
        aktualisiert sich samt Agents – höchstens einmal pro Tag, nur mit sauberem Server-Ordner und nie, während ein Backup oder ein Agent-Auftrag läuft (dann wartet er bis zu drei Stunden).
        Standardmäßig ist es <strong>aus</strong>. Das Ergebnis steht unter „Letztes Update“.</p>
        <p class="muted">Hinweise: Der Server-Rechner braucht Zugriff auf GitHub (<code>git fetch</code>). Bei lokalen
        Änderungen im Server-Ordner bricht das Update bzw. „Agent updaten“ ab – dort nichts uncommittet liegen lassen.
        Das Update läuft auf dem Branch <code>main</code> (änderbar mit <code>DEVDECK_UPDATE_BRANCH</code>).
        Wissen wie Tasks, Changelog und Entscheidungen liegt in der DevDeck-Datenbank, nicht in Git
        (Import vorhandener Dateien: <code>devdeck import all</code>).</p>`,
    },
    {
      id: 'architektur',
      icon: 'layers',
      title: 'Architektur-Karte',
      body: `
        <p>Auf der <strong>Projekt-Übersicht</strong> zeigt – unterhalb von Kennzahlen, Projektinfo und letzten Sessions – ein weißes Feld über die ganze Breite, <strong>woraus das Projekt besteht und wie die Teile zusammenhängen</strong>:
        Entwicklungsrechner → GitHub-Repository → Betrieb/Hosting (eigener Server, Vercel, IONOS-Webspace …) → Datenbank (lokal mit Dateigröße, Supabase mit Region)
        sowie darunter alle externen Dienste (Mail-Server, Telegram-Bot, KI-Anbieter wie Anthropic/Mistral/OpenRouter, Karten wie OpenStreetMap, Newsletter, Zahlung …).
        Jede Karte hat eine Beschreibung; die Pfeile sind beschriftet. Ein Klick auf eine Karte zeigt alle Details und Beziehungen, ein Klick auf eine Pfeil-Beschriftung die Verbindung.
        Gestrichelte Karten/Pfeile sind noch offen oder ungewiss (z. B. „Betrieb noch nicht festgelegt“).</p>
        <p><strong>Wie bleibt die Karte aktuell?</strong> Drei Quellen, die sich ergänzen (Vorrang: manuell &gt; Manifest &gt; automatisch):</p>
        <ol>
          <li><strong>Automatisch (Programm):</strong> Bei jeder Workspace-Prüfung/Sync liest der Agent <em>Namen</em> der <code>.env</code>-Variablen, bereinigte Hostnamen (z. B. <code>IMAP_HOST</code>,
            nie Passwörter/Tokens), Abhängigkeiten, <code>vercel.json</code>/Dockerfile/systemd-Dateien und lokale SQLite-Dateien. DevDeck ordnet das Diensten zu und kennt zusätzlich Maschinen, Repository und Secret-Namen.
            Neue Projekte erscheinen so ohne Zutun, sobald ein Workspace registriert ist.</li>
          <li><strong>Manifest <code>.devdeck/architecture.yaml</code> (im Repository):</strong> Beschreibungen, Beziehungen und alles Nicht-Erkennbare. <strong>Claude Code pflegt die Datei bei jeder Änderung an Datenbank,
            Hosting oder externen Diensten mit</strong> – die Regel steht in <code>.claude/rules/devdeck.md</code> (wird beim Sync erzeugt). Format: Knopf „Wie wird das gepflegt?“ im Feld.</li>
          <li><strong>Manuell:</strong> Karte anklicken → Bearbeiten, Ausblenden oder Zurücksetzen; <em>+ Komponente</em> / <em>+ Beziehung</em> für Eigenes (Maintainer). Ausgeblendetes ist unter dem Diagramm wiederherstellbar.</li>
        </ol>
        <p><em>Aktualisieren</em> lässt alle Workspaces des Projekts sofort neu prüfen. Mit einem Vercel- oder Supabase-Konnektor (Tab <em>Integrationen</em>) zeigt die Karte zusätzlich Live-Werte: letztes Deployment und Domains bzw. Status, Region und Datenbankgröße.</p>`,
    },
    {
      id: 'projekt-backups',
      icon: 'database',
      title: 'Projekt-Backups',
      body: `
        <p>Im Tab <strong>Backups</strong> eines Projekts sichert DevDeck die <em>Daten</em> des Projekts (der Quellcode liegt in Git). Ein <strong>Backup-Job</strong> legt fest, was gesichert wird,
        auf welcher Maschine und in welchem Ordner die Backups liegen, wann gesichert wird und wie lange sie aufbewahrt werden.</p>
        <ul>
          <li><strong>Automatische Erkennung:</strong> Beim Einrichten erkennt DevDeck, was zu sichern ist: eine <em>Supabase</em>-Datenbank samt allen Storage-Buckets (aus den Vault-Secrets <code>…SUPABASE_URL</code> und <code>SUPABASE_SERVICE_ROLE_KEY</code>),
            eine <em>PostgreSQL</em>-Datenbank (<code>DATABASE_URL</code>, braucht <code>pg_dump</code>), <em>SQLite</em>-Dateien und Datenordner (<code>uploads</code>, <code>media</code>, <code>data</code> …) der Workspaces auf der gewählten Maschine.
            Ordner mit Zugangsdaten (<code>.env</code>, Schlüsseldateien) werden nie vorgeschlagen; <code>.env</code>, <code>node_modules</code> und <code>.git</code> kommen nie in ein Archiv. Die Auswahl lässt sich anpassen.</li>
          <li><strong>Jede Maschine möglich:</strong> Die Backups liegen auf der Maschine, die du auswählst (alle eingetragenen Maschinen mit aktuellem Agent), im angegebenen Ordner – z. B. auf einem NAS-Laufwerk. Die Zugangsdaten holt der Agent beim Lauf aus dem Vault (mit den Rechten des Maschinen-Besitzers); sie werden nie gespeichert.</li>
          <li><strong>Vorhandene Backups werden erkannt:</strong> DevDeck liest den Backup-Ordner ein und übernimmt Backups des bisherigen PeeFinder-Skripts (Ordner <code>JJJJ-MM-TT_HHMMSS</code> mit <code>backup_manifest.json</code>); neue Backups landen im selben Ordner im selben Format
            (zusätzlich mit Prüfsummen). „Ordner neu einlesen“ liest erneut ein.</li>
          <li><strong>Zeitplan:</strong> täglich, wöchentlich, alle N Stunden oder nur manuell (Serverzeit). Ist die Maschine aus, steht der Job auf „wartet“ und wird einmal nachgeholt, sobald sie wieder da ist; erst nach einem Tag gilt er als überfällig.</li>
          <li><strong>Aufbewahrung:</strong> Nach einem erfolgreichen Lauf werden Backups gelöscht, die älter als die eingestellten Tage sind – die neuesten „Mindestens behalten“ bleiben immer. Gelöscht werden nur echte Backup-Ordner (Zeitstempelname mit Manifest), nie andere Dateien.</li>
          <li><strong>Prüfen:</strong> vergleicht die Prüfsummen (ältere Backups: Vollständigkeit der Tabellendateien).</li>
          <li><strong>Fehlschläge:</strong> Schlägt eine Quelle fehl, wird kein halbes Backup abgelegt (frühere Backups bleiben unangetastet), und der Fehler steht in der Liste und im Tab <em>Backup-Log</em>. Geplante Läufe werden nach 15 Minuten, einer und drei weiteren Stunden wiederholt.</li>
          <li><strong>Laufwerk nicht eingebunden:</strong> Fehlen im Zielordner die bisherigen Backups samt der Markierung <code>.devdeck-backup.json</code>, bricht der Lauf mit „Zielordner nicht wiedererkannt“ ab, statt auf die Systemplatte zu schreiben (Agent ab 0.26.0).
            Laufwerk oder Freigabe einbinden und erneut sichern. „Ziel neu beginnen …“ nur, wenn du den Ordner absichtlich geleert hast.</li>
        </ul>
        <h3>„Nur Backup“-Projekte: beliebige Dateien und Ordner</h3>
        <p>Beim Anlegen eines Projekts wählst du <strong>Coding</strong> oder <strong>Nur Backup</strong>; die Art steht in der Projektliste, im Dashboard und oben im Projekt. „Nur Backup“-Projekte haben kein Repository, nur die Tabs
        <em>Backups</em>, <em>Backup-Log</em> und <em>Mitglieder</em>. Alle beteiligten Maschinen brauchen den Agent ab 0.25.0.</p>
        <ul>
          <li><strong>Was:</strong> jede Datei und jeder Ordner einer <em>eigenen</em> Maschine, auch Programmordner wie <code>C:\\Program Files (x86)</code> (Agent ab 0.27.0). Gesperrt sind ganze Laufwerke, Systemordner, Schlüsselordner (<code>.ssh</code>, <code>.gnupg</code>, <code>.aws</code>) und der Ordner des Agents.</li>
          <li><strong>Systemordner freigeben:</strong> <em>Maschinen</em> → Name der Maschine → Karte <em>Freigaben für Backups</em> → „Bearbeiten“, einen Ordner pro Zeile (z. B. <code>C:\\Windows\\System32\\drivers\\etc</code>). Das dürfen Besitzer der Maschine und Admins. Die Freigabe gilt nur zum Lesen; zurück kopierst du solche Dateien von Hand.</li>
          <li><strong>Wirklich alles sichern:</strong> Normalerweise bleiben <code>.env</code>-Dateien, Schlüsseldateien, <code>.git</code> und <code>node_modules</code> weg. Mit dem Schalter kommen sie mit; Geheimnisse liegen dann unverschlüsselt im Ziel.</li>
          <li><strong>Wohin:</strong> ein Ordner auf derselben oder einer anderen Maschine. Bei einer anderen Maschine müssen beide online sein; die Daten laufen über den DevDeck-Server und werden dort danach gelöscht.</li>
          <li><strong>Versionen:</strong> Jeder Lauf ist ein eigenes Archiv, die letzten x bleiben erhalten.</li>
          <li><strong>Sync:</strong> Eine Kopie, die jeder Lauf überschreibt; übertragen wird nur Geändertes, gelöscht wird im Ziel nie. Der Zielordner muss neu oder leer sein. Verknüpfungen und leere Ordner werden ausgelassen.
            Lassen sich einzelne Dateien nicht lesen, gilt der Lauf als fehlgeschlagen und nennt sie – alle anderen sind trotzdem aktuell.</li>
          <li><strong>Zurückholen:</strong> Versionen auf derselben Maschine per „Restore …“ (nicht bei Archiven mit Verknüpfungen). Bei Sync und bei einem Ziel auf einer anderen Maschine die Dateien von Hand zurückkopieren.</li>
        </ul>
        <h3>Replikation: Backups auf eine zweite Maschine kopieren</h3>
        <p>Jedes Backup lässt sich zusätzlich auf einer <strong>zweiten Maschine</strong> ablegen – für die Backups eines Projekts (Tab <em>Backups</em> → beim Job „Auf zweite Maschine sichern“) und für die System-Backups von DevDeck selbst
        (Menü <em>Backups</em> → Karte „Replikation“, dort auch eine Übersicht über <em>alle</em> Projekte). Das Erst-Backup liegt wie bisher auf der Quell-Maschine im gewählten Ordner, die Replik auf der Ziel-Maschine.</p>
        <ul>
          <li><strong>Einrichten:</strong> Ziel-Maschine wählen (muss eine andere sein als die des Primär-Backups, Agent ab 0.17.0) und den Ordner bestätigen oder umbenennen. Vorschlag: derselbe Pfad wie beim Primären (bei DevDeck der Standard-Backup-Pfad), sonst ein neuer Ordner <code>devdeck-backups/&lt;projekt&gt;</code> neben dem Workspace-Root der Ziel-Maschine. Der Ordner wird bei Bedarf angelegt.</li>
          <li><strong>Vorhandene Backups:</strong> Beim Einrichten werden <em>alle bereits vorhandenen</em> Backups des Jobs kopiert (auch ältere, von DevDeck erkannte), danach jedes neue direkt nach seiner Erstellung.</li>
          <li><strong>Aufbewahrung wird gespiegelt:</strong> Löscht die Aufbewahrung beim Primären ein Backup, wird es auch auf der Replik gelöscht. Gelöscht werden nur Ordner mit Backup-Namen und Manifest – andere Dateien im Zielordner bleiben unangetastet. Ist die Liste beim Primären leer (z. B. Ordner gerade nicht lesbar), wird nie etwas gelöscht.</li>
          <li><strong>Eigener Ordner je Backup:</strong> Jeder Job und jede Replik braucht auf einer Maschine einen eigenen Ordner; ein schon benutzter wird beim Einrichten abgelehnt. Teilen sich ältere Einrichtungen noch einen Ordner, löscht der Abgleich nur die eigenen Backups.</li>
          <li><strong>So läuft die Kopie:</strong> Agenten bauen nur ausgehende Verbindungen auf, deshalb läuft die Kopie über den DevDeck-Server: Quell-Agent → Zwischenspeicher auf dem Server (<code>data/replica-staging</code>, höchstens 20 GB, nur ein Backup je Replik, wird danach gelöscht) → Ziel-Agent. System-Backups gehen direkt vom Server zum Ziel-Agenten. Jede Datei wird per SHA-256 geprüft, ein Backup erscheint auf der Replik erst, wenn es vollständig ist.</li>
          <li><strong>Status:</strong> „n/m kopiert“, letzter Abgleich und Fehlermeldungen (z. B. Maschine offline – wird nachgeholt) stehen bei der Replik; „Jetzt abgleichen“ stößt sofort einen Abgleich an, ohnedies prüft DevDeck alle 30 Minuten. „Replik entfernen“ beendet den Abgleich, die kopierten Backups bleiben liegen.</li>
        </ul>
        <h3>Restore</h3>
        <p>Ein Restore überschreibt Produktivdaten und ist deshalb mehrfach abgesichert: nur <strong>Projekt-Owner</strong> (oder Admin), nur in der <strong>Web-Oberfläche</strong> (nicht per CLI-Token), mit einer zweiten Abfrage und der <strong>wörtlichen Eingabe „Restore starten“</strong>.
        Vorher prüft der Agent die Prüfsummen und erstellt automatisch ein <strong>Sicherheits-Backup</strong> des aktuellen Zustands – scheitert das, wird nichts verändert. Ordner und SQLite-Dateien werden nicht überschrieben, sondern nach <code>_pre-restore-…</code> verschoben;
        Supabase wird per Upsert zurückgeschrieben (nichts wird gelöscht). Anwendungen, die die Daten nutzen, vorher beenden. Der Restore wird im Audit-Log festgehalten.</p>
        <p>Voraussetzung: Agent ab Version 0.16.0 auf der Backup-Maschine (System → „Server aktualisieren“ mit „Agents mit aktualisieren“). Die System-Backups von DevDeck selbst (Datenbank und Vault) stehen weiterhin unter „Backups“ im Menü.</p>`,
    },
    {
      id: 'audit',
      icon: 'history',
      title: 'Audit-Log',
      body: `
        <p>Sicherheitsrelevante Aktionen werden lückenlos protokolliert: Login, Machine Enrollment/Widerruf,
        Mitgliedschaftsänderungen, Secret-Anlage/-Änderung/-Anzeige, Workspace-Provisioning/-Sync, Sessions.
        Secret-<em>Werte</em> werden dabei durch einen Redaktions-Filter immer entfernt, selbst wenn sie versehentlich
        in Detail-Daten landen würden.</p>
        <p>Zum Schutz gibt es ein <strong>Rate-Limit</strong> für Login und Agent-Enrollment (nach Fehlversuchen kurze Sperre, Meldung 429). Befehle aus der Manifest-Datei eines Repos laufen nur, wenn sie auf einer
        Allowlist stehen (z. B. <code>npm ci</code>, <code>npm run build</code>); andere werden übersprungen und gemeldet. Updates installieren Abhängigkeiten ohne Skripte. Für Betrieb im Netzwerk wird
        HTTPS (Reverse-Proxy) empfohlen; bei <code>http://</code> außerhalb von localhost warnen Server und Agent.</p>`,
    },
    {
      id: 'grenzen',
      icon: 'hourglass',
      title: 'Aktuell bewusst nicht enthalten',
      body: `
        <p>Diese Teile der Spezifikation sind als Zielbild dokumentiert, aber in dieser Version noch nicht
        umgesetzt – damit das vorhandene Fundament stabil bleibt, statt halbfertige Funktionen auszuliefern:</p>
        <ul>
          <li><strong>Weitere Service-Integrationen</strong> (Brevo, IONOS) –
            umgesetzt sind GitHub, Vercel und Supabase (Tab „Integrationen“), weitere folgen nach Bedarf.</li>
        </ul>`,
    },
  ];

  const toc = topics.map((t) => `<a href="#help-${t.id}">${icon(t.icon, { size: 14 })}${t.title}</a>`).join('');
  const sections = topics.map((t) => `
    <section class="help-topic card" id="help-${t.id}">
      <h2>${icon(t.icon, { size: 20, cls: 'accent' })}${t.title}</h2>
      ${t.body}
    </section>`).join('');

  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Hilfe</h1>
        <p class="lede">Erklärung aller DevDeck-Funktionen – passend zum tatsächlichen Funktionsumfang dieser Installation.</p>
      </div>
    </div>
    <div class="help-toc">${toc}</div>
    ${sections}`;
}
