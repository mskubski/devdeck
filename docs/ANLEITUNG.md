# DevDeck – Starten & Anmelden (lokal auf dem Server)

Diese Anleitung beschreibt den Start von DevDeck auf diesem Rechner (`<server>`) und den
ersten Login. Sie ergänzt die Architektur-/Konzeptdokumente (`../README.de.md`, `DEVDECK_v5.md`)
um die reinen Bedienschritte.

## 1. Voraussetzungen

- Node.js ≥ 22.5 (installiert: `node -v` → `v22.23.3`)
- `npm`
- `git` (für Agent-Aktionen wie Workspace-Sync/-Provision auf Entwicklungsrechnern)

Einmalig nach dem Klonen bzw. nach Codeänderungen:

```bash
cd /path/to/devdeck
npm install
npm run build
```

`npm run build` kompiliert Server, Agent, CLI und das Shared-Paket nach `dist/`.
Die Web-UI (`packages/server/src/webui/`) ist reines HTML/CSS/JS ohne Build-Schritt – der
Server liest sie direkt aus dem Quellverzeichnis.

## 2. Server starten

### Variante A – `start.sh` (empfohlen für Linux-Server)

```bash
./start.sh
```

`start.sh` baut das Projekt, bindet den Server an `0.0.0.0:8080` (damit er auch von anderen
Rechnern im Netz unter `http://<server>:8080` erreichbar ist) und zeigt am Ende die
Zugriffs-URLs sowie die Login-Daten des **initialen Admins** an.

> **Wichtig:** Der initiale Admin wird **nur beim allerersten Start** angelegt, wenn die
> Datenbank noch leer ist. `DEVDECK_ADMIN_EMAIL` und `DEVDECK_ADMIN_PASSWORD` müssen vor dem
> Start gesetzt werden – `start.sh` hat bewusst keine Default-Werte. **Bitte das Passwort nach
> dem ersten Login ändern** (siehe Schritt 4).
>
> ```bash
> export DEVDECK_ADMIN_EMAIL="du@example.com"
> export DEVDECK_ADMIN_PASSWORD="<sicheres-passwort>"
> ./start.sh
> ```

Beenden:

```bash
pkill -f 'node packages/server/dist/index.js'
pkill -f 'node packages/agent/dist/index.js'
```

### Variante B – Server manuell starten (mehr Kontrolle)

```bash
export DEVDECK_HOST=0.0.0.0          # oder 127.0.0.1, wenn nur lokal erreichbar
export DEVDECK_PORT=8080
export DEVDECK_ADMIN_EMAIL="du@example.com"
export DEVDECK_ADMIN_PASSWORD="EinSicheresPasswort123!"
node packages/server/dist/index.js
```

Relevante weitere Umgebungsvariablen (siehe `packages/server/src/config.ts`):

| Variable | Zweck | Default |
|---|---|---|
| `DEVDECK_DATA_DIR` | Speicherort für SQLite-DB und Vault | `./data` |
| `DEVDECK_VAULT_KEY` | Vault-Masterkey als Base64 (32 Byte) – sonst wird `vault.key` automatisch erzeugt | – |
| `DEVDECK_SESSION_TTL_DAYS` | Gültigkeit der Browser-Session | `14` |
| `DEVDECK_SECURE_COOKIES` | `1` setzen, sobald DevDeck hinter HTTPS läuft (bei HTTPS-Anfragen wird das Cookie automatisch `Secure`) | `0` |
| `DEVDECK_RETENTION_COMMANDS_DAYS` / `DEVDECK_RETENTION_AUDIT_DAYS` | Aufbewahrung erledigter Agent-Aufträge bzw. des Audit-Logs in Tagen | `14` / `365` |
| `DEVDECK_REPLICA_PRUNE_GRACE_DAYS` | Replikat löscht keine Sicherungen, die jünger sind | `3` |
| `DEVDECK_TRUST_PROXY` | `1` setzen, wenn ein Reverse-Proxy `X-Forwarded-Proto` setzt | `0` |
| `DEVDECK_REQUIRE_SIGNED_UPDATES` | `1`: Server-Update nur mit signiertem Commit (`git verify-commit`) | `0` |
| `DEVDECK_REQUIRE_HTTPS` (Agent) | `1`: Agent verweigert `http://` außerhalb von localhost | `0` |

Den Health-Check prüfen:

```bash
curl http://localhost:8080/api/health
```

## 3. Anmelden

1. Im Browser öffnen:
   - lokal auf dem Server: `http://localhost:8080`
   - von einem anderen Rechner im selben Netz: `http://<server>:8080`
     (bzw. `http://<IP-des-Servers>:8080`, falls der Hostname nicht auflösbar ist)
2. Mit der beim Start angezeigten E-Mail/Passwort-Kombination anmelden.
3. Nach dem Login landet man auf der Projektübersicht. Die Seitenleiste führt zu
   Projekten, Maschinen, Benutzerverwaltung (nur Admin), Audit-Log und Hilfe. Die
   **Hilfe-Seite** in der Anwendung erklärt jede Funktion im Detail.

## 4. Admin-Passwort ändern (dringend empfohlen)

1. Sidebar → **Benutzer** (nur als Admin sichtbar).
2. Beim eigenen Account auf **„Passwort setzen“** klicken, neues Passwort eingeben.
3. Alle bestehenden Sessions dieses Benutzers werden dabei automatisch beendet – danach
   einmal neu anmelden.

## 5. Erstes Projekt anlegen

> **Projekt wieder löschen:** Im Projekt neben „Bearbeiten“ auf **Löschen** – entweder *nur das Projekt* (Daten bleiben in DevDeck, ein Admin kann es unter „Projekte → Gelöschte Projekte“ wiederherstellen) oder *mit allen Daten* (endgültig, Projektname muss eingetippt werden). Dateien auf den Maschinen bleiben immer unberührt.


1. Sidebar → **Projekte** → **„+ Neues Projekt“** (nur Admin kann Projekte anlegen).
2. Name, optional Beschreibung und Git-Remote eintragen.
3. Im Projekt unter **Mitglieder** weitere Benutzer mit einer Projektrolle
   (`viewer`/`developer`/`maintainer`/`owner`) hinzufügen.

**Projektart:** Beim Anlegen wählst du **Coding** (Quellcode, Tasks, Sessions, Secrets …) oder **Nur Backup** (sichert beliebige Dateien und Ordner, ohne Repository).
Die Art steht als Kennzeichen in der Projektliste, im Dashboard und oben im Projekt. „Nur Backup“-Projekte haben nur die Tabs Backups, Backup-Log und Mitglieder.

### Die Tabs eines Projekts

Übersicht (Kennzahlen, Projektinfo, Architektur-Karte) · Mitglieder (Rollen) · Tasks (Aufgaben, Priorität 1–5) · **Entscheidungen** · Changelog · Known Issues · Verlauf ·
Sessions · Secrets · Workspaces · Integrationen · **Apps** · Backups · Backup-Log · Sync-Log. Eine ausführliche Beschreibung jedes Tabs steht in der Hilfe unter „Die Tabs eines Projekts“.

**Apps:** Im Tab „Apps“ erfasst du die Android- und iOS-Apps eines Projekts mit allen Versionen: Version, Build-Nummer, Kanal, Status (In Entwicklung, Intern, Beta/TestFlight, In Prüfung, Rollout %, Veröffentlicht, Abgelehnt), Ablageort des Builds, Store-Link und Changelog-Eintrag. Alles lässt sich von Hand pflegen (maintainer). Optional ruft **„Aus Store abrufen“** den Stand aus Google Play (Secret mit Service-Account-JSON, nur lesende Rolle) bzw. App Store Connect (Secret mit .p8-Inhalt plus Issuer-ID und Key-ID) ab. Der Abruf läuft zusätzlich **automatisch alle 6 Stunden** (je App abschaltbar); ein fehlgeschlagener Abgleich erscheint im Dashboard. Mit „Importieren“ lassen sich Apps und Versionen als JSON einfügen. Die aktuell veröffentlichte Version steht in der Projektliste und im Dashboard.

**Projektmenü:** Links vom Projektnamen öffnet das Menü-Symbol eine Liste aller Bereiche, damit du nicht in der Tab-Leiste scrollen musst (die Leiste bleibt zusätzlich bestehen).

**Doppelte Tasks:** Stehen Tasks doppelt da (z. B. nach mehrfachem Import), räumt **„Doppelte bereinigen“** im Tab „Tasks“ auf: erst eine Vorschau, dann bleibt je Gruppe der Task mit dem weitesten Stand.

**Entscheidungen** halten wichtige Festlegungen mit Begründung fest („Wir nutzen SQLite statt PostgreSQL, weil …“), damit später nachvollziehbar bleibt, was beschlossen wurde und warum.
Ein developer schlägt vor (Titel, Begründung, Kontext, verworfene Alternative; auch per `devdeck decision add <titel>`), ein maintainer akzeptiert oder lehnt ab und löst eine akzeptierte
Entscheidung später ggf. durch eine neuere ab. Die 15 neuesten akzeptierten Entscheidungen stehen im Coding-Kontext (`.devdeck/CONTEXT.md`), den Claude Code beim Start liest.

## 6. Einen Entwicklungsrechner verbinden (DevDeck Agent)

Der DevDeck Agent läuft auf jedem Entwicklungsrechner, auf dem tatsächlich programmiert
wird (nicht zwingend auf dem Server selbst). Pro Maschine braucht es einmalig:

1. Im Projekt, oder global als Admin: Sidebar → **Maschinen** → **„Maschine hinzufügen“**. Das Token wird nur einmal angezeigt; danach öffnet sich der Installations-Dialog:
   - **Installationsprogramm (Windows, macOS):** den **Einrichtungscode** kopieren und **Setup.exe** bzw. das **.pkg** für den passenden Mac-Chip herunterladen. Node.js ist enthalten, Administratorrechte sind nicht nötig.
     Das Programm fragt nach Code, Rechnername und Projektordner, meldet den Rechner an und startet den Agent (auch künftig beim Anmelden). Git braucht es für Projekte zusätzlich.
     Die Programme sind nicht mit einem gekauften Zertifikat signiert – Windows: „Weitere Informationen“ → „Trotzdem ausführen“; macOS: Systemeinstellungen → Datenschutz & Sicherheit → „Dennoch öffnen“.
     Neu einrichten: unter Windows das Setup noch einmal starten, unter macOS `~/Library/DevDeckAgent/einrichten.command` öffnen. Entfernen: Windows-Einstellungen → Apps bzw. `deinstallieren.command` im selben Ordner; `~/.devdeck` und Projekte bleiben erhalten.
     Updates laufen über denselben Knopf wie bisher; geladen wird das geprüfte Paket aus den [GitHub Releases](https://github.com/mskubski/devdeck/releases). Nach einer neuen Agent-Version baut GitHub es zuerst (etwa 10 Minuten).
   - **Skript oder Befehle (alle Systeme, aus dem Git-Repository):** Betriebssystem wählen und **„Skript herunterladen“** (fragt Installationsordner, Workspace-Root, Maschinenname und Autostart ab und installiert alles bis zum laufenden Agent) oder **„Befehle kopieren“**. Die Schritte 2 und 3 unten zeigen dasselbe von Hand.
2. Auf dem Zielrechner, im dort ausgecheckten DevDeck-Repository:
   ```bash
   npm install && npm run build   # einmalig
   node packages/agent/dist/index.js enroll --server http://<server>:8080 --token <TOKEN>
   ```
3. Danach den Agenten dauerhaft starten (z. B. als systemd-Service oder im Hintergrund):
   ```bash
   node packages/agent/dist/index.js start
   ```
   Der Agent meldet sich per Heartbeat (alle 30 s) und fragt Kommandos per Long-Poll ab –
   es sind **keine eingehenden Ports** auf dem Entwicklungsrechner nötig.
4. Die Maschine erscheint danach unter **Maschinen** in der Web-UI mit Status `online`. Ein Klick auf den Namen öffnet die **Detailseite** mit Inventar
   (Laufwerke, Gerät, Betriebssystem, Sicherheit, Verwaltung) und frei anlegbaren **Eigenen Feldern** (Agent ab 0.9.0; Windows, Linux, macOS). Der zweite Tab **Inventar** zeigt Gerät, Sicherheit, Prozessor, BIOS, Speichermodule und Netzwerkverbindungen im Detail (ab Agent 0.10.0; Speichermodule unter Linux nur mit Root-Rechten). Der dritte Tab **Anwendungen** listet die installierte Software (Name, Version, Hersteller, Kennung, Quelle; mit Suche und Quellenfilter), ab Agent 0.11.0, stündlich aktualisiert: Windows aus der Registry, Linux per dpkg/rpm/pacman/snap/flatpak, macOS per system_profiler/Homebrew. Der vierte Tab **Patches** zeigt ausstehende Updates (ab Agent 0.12.0, alle 6 Stunden): Windows über Windows Update und winget, Linux über apt/dnf/checkupdates, macOS über softwareupdate/Homebrew – mit Status Kritisch/Sicherheit/Update verfügbar, Neustart-Hinweis und zuletzt installierten Updates. Es werden nur ausstehende Updates gelistet; eine Schwachstellen-Datenbank wie bei einem Hersteller-Scanner gibt es nicht. Ab Agent 0.15.0 lassen sich Updates dort **einzeln oder mehrere auf einmal installieren** (Windows: Administratorrechte des Agents nötig; Linux/macOS: Root oder sudo ohne Passwort); ein Neustart wird nie ausgeführt, nur angezeigt – den machst du manuell am Computer. Maschinen mit sicherheitsrelevanten Updates erscheinen als Schild-Symbol in der Kopfleiste. Der fünfte Tab **Logs** zeigt Fehlermeldungen (Kritisch/Fehler) aus den System-Logs mit Angabe des Logs (ab Agent 0.13.0, alle 15 Minuten): Windows Ereignisanzeige (System, Application), Linux systemd-Journal (System und Kernel) und dmesg, macOS Systemprotokoll und Absturzberichte. Aufbewahrung 30 Tage, höchstens 5000 Einträge je Maschine. Für alle Journal-Einträge unter Linux muss der Agent-Benutzer in der Gruppe `systemd-journal` sein.
   Ein Widerruf (z. B. bei Verlust des Rechners) ist dort jederzeit mit einem Klick möglich.

> Es gibt kein global installiertes `devdeck-agent`-Kommando – der Agent wird per `node .../dist/index.js` gestartet
> (beim Installationsprogramm mit dem mitgelieferten Node im Programmordner).

## 6b. Projekte auf eine Maschine laden

Maschinen → Maschine anklicken → Tab **Projekte** (Agent ab 0.24.0). Schalter beim Projekt einschalten, dann im Dialog wählen:

1. **Ordner und Branch.** Vorgeschlagen wird ein Ordner unterhalb des Workspace-Roots. Liegt das Projekt dort schon, wird es übernommen; eigene Änderungen bleiben.
2. **Secrets:** `.env` und `credentials.md` (Vorgabe), nur eine davon, nur auf Abruf oder keine. Dazu die Umgebung. *Staging* und *production* geben nur Owner oder Admins mit ihrem Passwort frei.
3. **Git-Zugang (GitHub, gitlab.com):** Die Maschine nutzt zuerst ihre eigenen Zugangsdaten. Reichen sie nicht, holt Git das Token des Konnektors (Projekt → Integrationen) bei jedem Zugriff aus DevDeck (abschaltbar, nie auf der Platte gespeichert). GitLab braucht ein Token mit `write_repository` und Agent 0.24.1.
   Eigene Anmeldung einrichten: auf der Maschine einmal `git ls-remote <Adresse>` im Terminal ausführen und anmelden.

Danach lädt die Maschine das Projekt herunter und installiert die Abhängigkeiten. Ist sie offline, passiert das, sobald sie sich innerhalb von 7 Tagen wieder meldet.

- **Geänderte Secrets** kommen innerhalb etwa einer Minute von selbst an. Neuen Code holst du weiter mit **Sync**.
- **„nicht überschrieben“:** Im Ordner liegt schon eine eigene oder geänderte `.env` bzw. `credentials.md`. DevDeck lässt sie stehen. Mit dem Schlüssel-Knopf kannst du sie nach Rückfrage ersetzen; fehlende Werte vorher über *Workspaces → Importieren* nach DevDeck holen.
- **Auf Abruf:** Im Projektordner `devdeck env run -- npm run deploy`, ohne CLI `node packages/agent/dist/index.js run -- npm run deploy`.
- **Ausschalten** löscht die unveränderten Secret-Dateien, die DevDeck angelegt hat, nie den Code.
- **Rechner verloren?** Maschine widerrufen und die Zugangsdaten bei den Anbietern erneuern: Eine ausgeschaltete Maschine kann nichts mehr löschen.
- Ohne HTTPS gehen Secrets unverschlüsselt durch dein Netz.

## 7. Workspace registrieren und synchronisieren

1. Im Projekt → Tab **Workspaces** → **„+ Workspace registrieren“**: lokalen Pfad auf dem
   Entwicklungsrechner und die zugehörige Maschine angeben.
2. **Sync** prüft den Git-Status und aktualisiert nur per Fast-Forward. Laufende, nicht
   committete Arbeit bleibt erhalten: Sie stoppt den Sync nur, wenn das Update dieselben
   Dateien ändern würde (dann nennt die Meldung genau diese Dateien); Git verweigert zusätzlich
   jedes Überschreiben. „Zusammenführen & syncen“ und Deploy verlangen weiterhin einen sauberen Stand
   (Agent ab 0.19.7, ältere Agents stoppen bei jeder lokalen Änderung).
3. **Provision** richtet einen neuen/leeren Workspace komplett ein (Clone, Toolchain-Check,
   Dependencies, autorisierte Secrets/`.env`, Coding-Context).

4. **Ausrollen** (Maintainer, Knopf neben „Workspace registrieren“) macht den ganzen Weg vom Entwicklungsrechner auf den Server in einem Schritt:
   PC pusht den aktuellen Branch → DevDeck legt auf GitHub einen Pull Request in den Ziel-Branch an (der Deploy-Branch des Server-Workspaces, sonst der
   Standard-Branch des Projekts; ein offener PR wird wiederverwendet) → mergt ihn normal (nie mit Admin-Rechten; bei Pflicht-Prüfungen wie CI wartet DevDeck
   auf „grün“) → der Server holt den Stand und deployt (oder synct nur, wenn „Danach deployen“ aus ist). Der Fortschritt steht im Dialog; der Lauf geht auch
   weiter, wenn man ihn schließt, und ist wiederholbar – schon erledigte Schritte werden übersprungen. Steht der PC schon auf dem Ziel-Branch, entfällt der
   Pull Request. Nur **committete** Änderungen werden ausgerollt. Voraussetzung: ein GitHub-Konnektor im Projekt (Tab „Integrationen“) mit einem Token, das
   „Pull requests“ und „Contents“ lesen und schreiben darf; Agent ab 0.19.2 auf dem PC.
   Typische Abbrüche: *Merge-Konflikte* (auf dem PC den Ziel-Branch in den Branch mergen, committen, erneut ausrollen), *Token-Rechte* (Token ersetzen),
   *Branch-Wechsel* (der Server steht auf einem anderen Branch mit eigenen Commits: erst per Pull Request zusammenführen oder im Deploy-Dialog „Trotzdem wechseln“).
   **Deploy** (Maintainer, Linux, Agent ab 0.8.0) für Software, die auf der Maschine produktiv läuft (z. B. helferle): holt per Fast-Forward den
   neuesten Stand des **Deploy-Branches** (je Workspace einstellbar unter „Bearbeiten“, sonst der Standard-Branch des Projekts) und wechselt notfalls
   dorthin – egal, auf welchem Branch die Maschine gerade steht. Im Deploy-Dialog kann man einmalig einen anderen Branch wählen und ihn auf Wunsch
   als Deploy-Branch merken. Ab Agent 0.19.6 schützt DevDeck dabei vor verlorener Arbeit: Commits, die nur auf der Maschine liegen, verhindern den
   Wechsel; gepushte Commits, die im Ziel-Branch fehlen, nur nach Rückfrage („Trotzdem wechseln“). Typischer Ablauf mit zwei Rechnern auf verschiedenen
   Branches: auf dem PC pushen → Pull Request nach `main` mergen → auf dem Server **Deploy**. „Sync“ holt dagegen nur den Stand des Branches, auf dem
   die jeweilige Maschine steht. Deploy startet die im Manifest genannten systemd-Benutzerdienste neu und prüft, ob sie gesund sind; sonst
   automatische Rücknahme auf den alten Commit. Konfiguration im Repository, `.devdeck/workspace.yaml`:

   ```yaml
   deploy:
     timeout_seconds: 60
     install: .venv/bin/pip install -r requirements.txt   # optional
     services:
       - unit: helferle-api
         health_url: http://localhost:5001/v1/health
       - unit: helferle-gui
         health_url: http://localhost:5000/login
       - unit: helferle          # nur is-active
   ```

   Ablauf für ein Projekt wie helferle: lokal mit Claude Code entwickeln → PR/Merge nach `main` → in DevDeck **Projekt → Workspaces → Deploy**.
   Voraussetzungen: Dienste als **Benutzer-Units** (`systemctl --user`, ggf. `loginctl enable-linger`), Agent ab 0.8.0 (Server-Update mit „Agents mit aktualisieren“),
   saubere Arbeitskopie auf der VM. Vercel-Projekte (Deploy per Git-Push) brauchen das nicht.
   Bricht das Deploy mit „lokale Änderungen“ ab, nennt die Meldung die Dateien (auch im Sync-Log): auf der Maschine committen oder entfernen.

### Tasks und Known Issues mit GitHub Issues abgleichen

Unter **Projekt → Integrationen** beim GitHub-Konnektor **„Issue-Abgleich einschalten“** (Maintainer; das Token im Vault braucht Schreibrecht auf „Issues“). Danach werden Tasks und Known Issues in beide Richtungen
mit den GitHub Issues synchronisiert: lokale Änderungen sofort, Änderungen auf GitHub alle 5 Minuten (oder per „Jetzt abgleichen“). Tasks = Issues ohne Label `bug`/`known-issue`, Known Issues = Issues mit `bug` oder `known-issue`;
DevDeck verwaltet nur die Labels `P1`–`P5` (Priorität), `in-progress`, `known-issue` und `severity-low|medium|high`. Bei Änderungen auf beiden Seiten gewinnt GitHub. Details in der Hilfe unter „Tasks & GitHub Issues“.

## 7b. Bestehende Projektdaten importieren und Coding-Regeln

- **Importieren:** Projekt → **Workspaces** → **Importieren** (Maintainer). Der Agent liest im Workspace `CHANGELOG.md`,
  `ROADMAP.md`/`TODO.md`, `.env`, `.env.<umgebung>` und `credentials.md`, zeigt eine Vorschau (Secret-Namen, nie Werte) und
  importiert nach Bestätigung. Wähle die Umgebung für die Secrets (z. B. `production`). Wiederholen ist gefahrlos
  (vorhandene Einträge werden übersprungen). Voraussetzung: Agent ab Version 0.4.0 (Server-Update mit „Agents mit aktualisieren“).
  Alternative per CLI: `devdeck import all` bzw. `--apply`.
- **Umgebungen (development / staging / production):** Sie trennen Secret-Werte nach Einsatzzweck. *development* = Entwicklung auf dem Rechner
  (Testwerte, Sandbox-Schlüssel; nur diese Umgebung schreibt DevDeck standardmäßig in die lokale `.env`), *staging* = Probelauf in einer
  Testumgebung, die dem Live-Betrieb gleicht (mit Testdaten), *production* = Live-Betrieb mit den echten Schlüsseln und Konten.
  Derselbe Name kann je Umgebung einen anderen Wert haben. Läuft die Software auf der Maschine produktiv (z. B. helferle), importiere die `.env` als
  *production*; Abruf anderer Umgebungen: `devdeck env run --environment production -- <befehl>`.
- **Regeln für Claude Code:** Bei Sync/Provision schreibt der Agent `.devdeck/` und `.claude/rules/devdeck.md` (Kontext lesen,
  nach jeder Änderung bauen/testen/committen/pushen). Beide Pfade werden lokal über `.git/info/exclude` ignoriert; das
  Repository bleibt sauber. Wer eigene Regeln in `CLAUDE.md` pflegt, setzt dort den Marker `<!-- devdeck:rules-included -->`.
- **„Agent updaten“ dauert lange:** Ab Agent 0.20.2 wartet das Update bis zu 35 Minuten auf laufende Backups, Restores, Kopien und Befehle, damit der Neustart sie nicht abbricht; danach meldet es, was noch läuft.
- **„Agent updaten“ meldet Erfolg, die Version bleibt aber alt:** Der Update-Auftrag holt den Code, baut ihn, startet den neuen Code probeweise (Fehler → Abbruch, alter Agent läuft weiter)
  und startet neu. Bleibt die gemeldete Version trotzdem alt, zeigt **Maschinen** den Hinweis „Update nicht angekommen“ mit Startdatei, Commit und Node-Version des laufenden Prozesses (ab Agent 0.7.0).
  Meist läuft ein zweiter, älterer Agent-Prozess parallel oder der Agent wird aus einem anderen Ordner/Container gestartet. Auf der Maschine prüfen: `ps -eo pid,lstart,cmd | grep "[a]gent/dist"` –
  es darf genau einen Agent-Prozess geben (alle anderen beenden, einmal sauber neu starten, z. B. `systemctl --user restart devdeck-agent`).
- **Update-Fehler „no such ref was fetched“:** Der Ordner stand auf einem Feature-Branch, dessen Remote-Branch nach dem Merge gelöscht wurde. Server- und Agent-Update wechseln jetzt selbstständig auf `main`
  (nur mit sauberem Ordner, nur per Fast-Forward; Zielbranch `DEVDECK_UPDATE_BRANCH`). Von Hand gepullter Code wird beim nächsten „Server aktualisieren“ trotzdem gebaut und neu gestartet.
- **Agent als Dienst unter Linux (empfohlen):** `deploy/install-agent-service.sh [--replace]` installiert nur den Agenten als systemd-Benutzerdienst (kein Server) – ein Prozess, zuverlässiger Neustart
  nach Updates. `--replace` beendet vorher von Hand gestartete Agent-Prozesse. Für Start ohne Login einmalig `sudo loginctl enable-linger $USER`.
- **Workspace-Status (ready / warning / blocked / unknown):** Der Status kommt vom Agenten und fasst die Prüfpunkte zusammen (Git, Repository,
  Toolchain/Abhängigkeiten laut optionalem Manifest, `.env` nur bei verlangter Projektion, Kontext, Abgleich mit GitHub). Ein Klick auf den Status
  im Tab **Workspaces** zeigt jeden Prüfpunkt mit Begründung; **Prüfen** liest den Zustand neu (ohne Sync). `unknown` heißt „noch nie geprüft“ und
  verschwindet automatisch kurz nach dem Registrieren bzw. sobald der Agent online ist. Typische Hinweise: *„N Commits nicht gepusht“* (pushen),
  *„Ordner existiert noch nicht“* (Provision), *„lokale Änderungen“* (committen).
- **Sync/Provision schlägt mit „außerhalb des Workspace-Root“ fehl:** Der Workspace-Pfad muss immer unterhalb des Workspace-Roots der Maschine
  liegen. DevDeck prüft das jetzt schon beim Registrieren/Bearbeiten und zeigt den Root an. Falsche Pfade korrigierst du im Tab **Workspaces**
  mit **Bearbeiten** (oder **Entfernen** – löscht nur die Registrierung, nie Dateien). Den Root selbst änderst du unter **Maschinen** → „Root ändern“.

**Sync bei abgewichenem Branch:** Liegen auf der Maschine Commits, die nicht auf GitHub sind, und GitHub hat neue, meldet der Sync „Branch abgewichen“ (mit den lokalen Commits) und ändert nichts. **„Zusammenführen & syncen“** (Maintainer/Owner/Admin; beim Sync-Knopf und im Tab „Sync-Log“) führt den GitHub-Stand per Merge-Commit hinein – lokale Commits bleiben, bei Konflikten wird abgebrochen, gepusht wird nichts. Agent ab 0.19.1.

**Pushen:** Im Tab „Workspaces“ pusht **Pushen** (Maintainer/Owner/Admin) die lokalen Commits einer Maschine nach GitHub – normaler Push, nie Force. Sinnvoll, wenn dort Commits entstehen (z. B. Selbstheilung) und die Warnung „n lokale Commits nicht gepusht“ erscheint. Auf der Maschine müssen Zugangsdaten mit Schreibrecht eingerichtet sein (Deploy-Key oder Token); sonst meldet DevDeck das klar. Hat GitHub neuere Commits, erst „Sync“ (bei Abweichung „Zusammenführen & syncen“), dann pushen. Agent ab 0.19.2.

**Befehle ausführen (nur Admins, Agent ab 0.20.0):** Der Tab **Befehle** auf der Detailseite einer Maschine führt einen freien Befehl als Benutzer des Agents aus (z. B. `claude update && claude --version`) und zeigt Ausgabe und Exit-Code.
Standard ist gesperrt; freigeschaltet wird nur lokal auf der Maschine: `node packages/agent/dist/index.js commands on` (befristet mit `--hours 8`, sperren mit `commands off`, Zustand mit `commands status`). Der Server kann das nicht selbst einschalten.
Jeder Lauf verlangt das eigene DevDeck-Passwort und steht mit Befehl und Ergebnis im Audit-Log sowie im lokalen Agent-Log – also keine Zugangsdaten in Befehle schreiben. Nie als root, ein Befehl gleichzeitig, höchstens 30 Minuten, keine Eingaben möglich.
Auf einer freigeschalteten Maschine kann jeder mit deinem Admin-Passwort oder Kontrolle über den DevDeck-Server alles tun, was der Agent-Benutzer darf; ohne HTTPS kann zusätzlich jemand im selben Netz mitlesen oder Befehle einschleusen.

**Remote (Bildschirm im Browser):** Auf der Detailseite einer Maschine zeigt der Tab **Remote** den VNC-Zustand (läuft ein VNC-Server, Port, Software, nur lokal oder auch im Netzwerk erreichbar) und öffnet mit **Verbinden** den Bildschirm direkt in DevDeck (Strg+Alt+Entf, Zwischenablage, Vollbild). Der Agent verbindet dafür ausgehend zum Server, auf der Maschine muss kein Port freigegeben werden. Fehlt ein VNC-Server, bietet der Tab **„Über den DevDeck-Agent einrichten“** an (Windows: TightVNC per winget, der Agent muss als Administrator laufen; Linux: x11vnc als Benutzerdienst, nur X11-Desktops mit Root/sudo ohne Passwort für die Paketinstallation) oder zeigt passende Befehle zum Kopieren (auch für Wayland, Server ohne Desktop und macOS). Das Passwort erzeugt der Agent zufällig; es liegt verschlüsselt im Vault (**Passwort**-Knopf zum Ändern, wenn du VNC selbst eingerichtet hast). Nur Besitzer oder Admin der Maschine; Agent ab 0.19.0; jede Sitzung steht im Audit-Log.

**Autostart:** Hinter jeder Maschine (und auf ihrer Detailseite) schaltet der Schalter **Autostart** den Start des Agents beim Hochfahren/Anmelden ein oder aus (Windows: Autostart-Eintrag des Benutzers, Linux: systemd-Benutzerdienst – für Start ohne Anmeldung einmalig `sudo loginctl enable-linger $USER`, macOS: LaunchAgent). Voraussetzung: Maschine online, Agent ab 0.14.0.
Unter Windows (ab Agent 0.24.2) prüft bei eingeschaltetem Autostart zusätzlich eine geplante Aufgabe alle 5 Minuten, ob der Agent noch läuft, und startet ihn sonst neu, z. B. nach einem Node.js-Update. Mit dem Befehl `stop` beendet, bleibt er aus.

## 7c. Architektur-Karte (Projekt-Übersicht)

Das weiße Feld unten auf der Projekt-Übersicht (unter Kennzahlen, Projektinfo und letzten Sessions) zeigt Entwicklung → GitHub → Betrieb/Hosting → Datenbank sowie alle externen Dienste (Mail, Telegram, KI-Anbieter,
Karten, Newsletter, Zahlung …) mit Beschreibungen und beschrifteten Beziehungen. Quellen (Vorrang: manuell > Manifest > automatisch):

1. **Automatisch:** Der Agent liest bei jeder Workspace-Prüfung nur *Namen* der `.env`-Variablen, bereinigte Hostnamen (ohne Zugangsdaten, nur für Variablen wie `*_HOST`/`*_URL`),
   Abhängigkeiten, Hosting-Dateien (`vercel.json`, Dockerfile, systemd) und lokale SQLite-Dateien samt Größe. Server-seitig kommen Maschinen, Repository und Secret-Namen dazu.
2. **Manifest `.devdeck/architecture.yaml`** (versioniert im Repository): Beschreibungen, Beziehungen, Betriebsort, Datenbank-Details. Claude Code pflegt sie über die Regel in
   `.claude/rules/devdeck.md` bei jeder Änderung mit; Format siehe Knopf „Wie wird das gepflegt?“ oder `RULES.md`.
3. **Manuell im UI** (Maintainer): Karte anklicken → bearbeiten/ausblenden/zurücksetzen, „+ Komponente“, „+ Beziehung“.

„Aktualisieren“ löst eine neue Prüfung aller Workspaces aus. Voraussetzung: Agent ab Version 0.6.0. Live-Werte von Vercel und Supabase kommen über die Konnektoren im Tab **Integrationen** dazu (siehe unten).
Gestrichelt dargestellt ist, was noch offen ist (z. B. „Betrieb: noch nicht festgelegt“ – dann `kind: hosting` im Manifest ergänzen).

## 7d. Monitoring

Im Menü **Monitoring** überwacht DevDeck die Produktions- und Entwicklungsumgebungen jedes Projekts (Websites, Supabase, Vercel, Mail-Server, Karten-Kacheln, Server, Dienste, Backups) und zeigt sie als Ampel: grün = in Ordnung, gelb = Warnung, rot = Fehler/Ausfall. In der Projektübersicht gibt es dazu die Spalte **Monitoring** (Klick → Monitoring des Projekts).
Bei jedem Projekt erkennt **„Vorschläge“** passende Monitore (Backup-Jobs, Repliken, Supabase aus dem Vault, Domains und Mail-Server aus der Architektur-Karte) und legt sie mit einem Klick an; weitere Monitore entstehen über **„Monitor hinzufügen“**.
Interne Adressen (localhost, LAN) prüft ein Admin vom Server aus oder man wählt „Von Maschine aus prüfen“ (Agent ab 0.18.0). Produktion zählt voll, Entwicklung macht ein Projekt höchstens gelb.

## 7d-2. Alarme (Telegram, E-Mail, Server-Wächter)

Unter **Alarme** (nur Admins) legst du fest, wohin DevDeck Probleme meldet:

- **Telegram:** In Telegram `@BotFather` öffnen, `/newbot` senden, den Token in DevDeck einfügen, dem neuen Bot eine Nachricht schreiben und **Chat finden** drücken. Danach **Testen**.
- **E-Mail:** SMTP-Server deines Mail-Anbieters (z. B. Port 587 mit STARTTLS), Benutzername, Passwort, Absender und Empfänger.
- **Was gemeldet wird:** Ausfälle und Warnungen aus dem Monitoring, fehlgeschlagene oder überfällige Backups, fehlgeschlagene Kopien, Sicherheitsupdates, ein fehlgeschlagenes Server-Update und Maschinen, die länger als fünf Minuten offline sind (je Maschine schaltbar). Neue Probleme kommen nach zwei Minuten gesammelt in einer Nachricht, Fehler werden täglich wiederholt, und wenn alles wieder läuft, kommt eine Entwarnung.
- **Server-Wächter:** Fällt der DevDeck-Server selbst aus, meldet das der Agent einer anderen Maschine (ab Agent 0.21.0). Wähle eine Maschine, die immer läuft und im selben Netz bleibt – ein Laptop unterwegs würde Fehlalarme auslösen. Der Bot-Token liegt dort in `~/.devdeck/watchdog.json` (nur für den Benutzer lesbar) und wird gelöscht, sobald du den Wächter ausschaltest. Ohne HTTPS geht er dabei einmal unverschlüsselt durch dein Netz.

## 7d-3. Live-Status von Claude Code

Ab Agent 0.22.0 zeigt DevDeck im Dashboard und im Tab **Sessions**, was laufende Claude-Code-Sessions gerade tun: **arbeitet**, **wartet auf dich** (Freigabe oder Frage) oder **bereit**.

- **Einrichten:** Nach dem Agent-Update den Workspace einmal **Syncen**. DevDeck trägt dabei Hooks in `.claude/settings.local.json` ein. Vorhandene Einträge bleiben erhalten; die Datei wird über `.git/info/exclude` von Git ausgenommen. Ist sie im Projekt versioniert, lässt DevDeck sie in Ruhe.
- **Was übertragen wird:** nur die Session-Kennung und der Zustand – nie Prompts, Antworten oder Dateien.
- **Abschalten:** Projekt → **Bearbeiten** → „Live-Status von Claude Code“ aus; der nächste Sync entfernt die Einträge wieder.
- Bereits laufende Claude-Sessions übernehmen die Hooks unter Umständen erst nach einem Neustart der Session.

## 7e. Dashboard (Startseite)

Nach der Anmeldung öffnet DevDeck das **Dashboard** (Menü ganz oben). Es zeigt oben Kacheln für Projekte, Maschinen, Monitoring und Backups (Admins zusätzlich den Server-Stand), darunter **„Braucht Aufmerksamkeit“** mit allem, was Handlungsbedarf hat, sowie Tabellen zu Projekten (Version, Code-Stand, offene Tasks, Monitoring, Backup), Maschinen, Backups (letzter und nächster Lauf) und Monitoring-Problemen. Jede Zeile ist ein Link in den passenden Bereich. Nicht-Admins sehen nur ihre eigenen Projekte und Maschinen. Die Ansicht aktualisiert sich alle 60 Sekunden oder per „Aktualisieren“.

## 8. Troubleshooting

| Problem | Ursache / Lösung |
|---|---|
| Login schlägt fehl, obwohl die gedruckten Zugangsdaten stimmen | Die Datenbank hatte beim Start schon Benutzer – der Admin-Bootstrap läuft **nur beim allerersten Start**. Vorhandene Admin-E-Mail über einen bereits aktiven Admin-Account prüfen/zurücksetzen. |
| `http://<server>:8080` ist von einem anderen Rechner nicht erreichbar | Prüfen, ob `DEVDECK_HOST=0.0.0.0` gesetzt ist (nicht `127.0.0.1`) und ob eine Firewall Port 8080 blockiert. |
| Maschine bleibt „offline“ | Agent läuft nicht, oder Heartbeat erreicht den Server nicht (Server-URL/Netzwerk prüfen). Nach 90 s ohne Heartbeat markiert der Server die Maschine automatisch als offline. |
| Secret-Wert lässt sich nicht anzeigen | Dafür ist die Capability `secret.reveal` nötig (implizit bei Projektrolle `owner`/`maintainer`). Siehe Hilfe-Seite „Secrets & DevDeck Vault“. |

## 9. Am PC entwickeln und auf dem Server ausrollen

Beispiel: Entwicklung auf dem Windows-PC `mauriceZ`, DevDeck läuft produktiv auf `debian01`. Der Quellcode reist
**nur über GitHub**; DevDeck überträgt keinen Code.

1. **Am PC entwickeln.** Im Workspace-Ordner (z. B. `D:\DEVDECK\DEV\devdeck`) mit Claude Code arbeiten. Läuft der Agent
   und ist der Workspace registriert, erscheint die Sitzung automatisch im Tab **Sessions**.
2. **GitHub aktualisieren – nach jeder Code-Anpassung.** Das erledigt Claude Code selbst (Regel in `CLAUDE.md`):
   `npm run build && npm test`, Feature-Branch committen und pushen, Pull Request öffnen und Auto-Merge
   einschalten (`gh pr merge --auto --merge`): GitHub mergt nach `main`, sobald die CI grün ist. (`main` ist durch den Check `build-and-test` geschützt; der PC braucht GitHub-Zugangsdaten und `gh`.)
3. **Server aktualisieren – ein Klick:** In DevDeck unter **System** → **„Server aktualisieren“**. Der Server erstellt
   automatisch ein Backup, holt `main` von GitHub (nur Fast-Forward), führt `npm ci` und den Build aus und startet sich
   neu (wenige Sekunden). Schlägt ein Schritt fehl, wird auf den vorherigen Stand zurückgesetzt und der Server läuft
   unverändert weiter. Das geht von jeder Maschine aus, auf der du in DevDeck angemeldet bist.
   Zusätzlich wird der neue Stand vor dem Neustart mit einer Kopie der Datenbank **zur Probe gestartet**. Startet er danach im
   Betrieb dreimal nicht richtig, geht DevDeck von selbst auf den vorherigen Code zurück (sichtbar unter „Letztes Update“ und als Alarm).
   Hat der neue Stand die Datenbank schon umgebaut, passiert nichts automatisch: Protokoll prüfen mit `journalctl --user -u devdeck-server`.
4. **Agents:** Der Schalter „Danach auch alle online befindlichen Agents aktualisieren“ (Standard an) beauftragt alle
   Agents ab Version 0.2.0, sich selbst zu aktualisieren (Fast-Forward-Pull, `npm ci`, Build, Neustart) – ein Klick für
   alles. Ältere Agents werden übersprungen und müssen einmalig von Hand aktualisiert werden. Einzelne Agents gehen
   weiterhin unter **Maschinen** → „Agent updaten“. Projekt-Workspaces danach mit **Sync** (`devdeck sync`) nachziehen.
5. **Optional – automatisches Update:** Auf der Seite **System** einschalten. Der Server prüft dann einmal pro Nacht
   (Standard 05:00 Serverzeit, wählbar), ob `main` neuer ist, und aktualisiert sich samt Agents. Nur mit sauberem
   Server-Ordner, mit vorherigem Backup, höchstens einmal pro Tag und nicht, während ein Backup oder ein Agent-Auftrag läuft
   (dann wird bis zu drei Stunden gewartet). Beim Klick auf „Server aktualisieren“ warnt DevDeck, wenn gerade etwas läuft.
   Standardmäßig **aus**; das Ergebnis steht auf der System-Seite unter „Letztes Update“.
   Unabhängig davon: Hat der Agent auf dem Server-Rechner den gemeinsamen Ordner schon aktualisiert, startet der Server nach wenigen Minuten
   von selbst auf diesem Stand neu (mit Backup und Probestart). Bis dahin zeigt die System-Seite „Neustart nötig“.

Einmalig nötig: Der Server muss den Update-Knopf selbst erst haben. Auf dem Server-Rechner dafür einmal von Hand
`git checkout main && git pull --ff-only && npm ci && npm run build && systemctl --user restart devdeck-server devdeck-agent`
ausführen; ab dann genügt der Knopf. Voraussetzung: Der Server läuft per systemd (`deploy/install-systemd.sh`),
sonst muss er nach dem Update von Hand neu gestartet werden. Zielbranch: `DEVDECK_UPDATE_BRANCH` (Standard `main`).

Hinweise:
- Bricht das Server-Update oder „Agent updaten“ wegen lokaler Änderungen ab, liegen im Server-/Agent-Ordner uncommittete
  Änderungen – diese committen und pushen (bzw. verwerfen) und es erneut versuchen.
- Tasks, Changelog und Entscheidungen liegen in der DevDeck-Datenbank, nicht in Git. Vorhandene Dateien
  (`CHANGELOG.md`, `ROADMAP.md`, `.env`) lassen sich mit `devdeck import all` übernehmen.
- Der Agent startet unter Windows nicht automatisch; nach einem Neustart des PCs erneut starten:
  `node packages/agent/dist/index.js start --workspace-root D:\DEVDECK\DEV`.

## Backups, CLI und Integrationen

- **Backups:** Als Admin unter **Backups** in der Web-UI. Automatisch täglich (`DEVDECK_BACKUP_INTERVAL_HOURS`),
  Ziel über `DEVDECK_BACKUP_TARGET`, Aufbewahrung 7 täglich + 4 wöchentlich. Der Vault-Key wird nicht mitgesichert –
  separat aufbewahren. **Restore** nur im Terminal bei gestopptem Server:
  `node packages/server/dist/restore.js <backup-ordner>` (Zeitstempel und `RESTORE` eintippen).
- **Projekt-Backups:** Im Projekt unter dem Tab **Backups**. „Backup einrichten“ erkennt automatisch, was zu sichern ist
  (Supabase-Datenbank + Storage aus den Vault-Secrets, PostgreSQL, SQLite-Dateien, Datenordner), und lässt Maschine, Backup-Ordner,
  Zeitplan (täglich/wöchentlich/alle N Stunden/manuell) und Aufbewahrung (Tage + Mindestanzahl) wählen. Vorhandene Backups im Ordner
  (z. B. vom alten PeeFinder-Skript) werden erkannt und übernommen. Die Maschine braucht einen Agent ab 0.16.0.
  **Restore** nur als Projekt-Owner in der Web-Oberfläche: Warnung, danach „Restore starten“ eintippen; vorher entsteht automatisch ein
  Sicherheits-Backup. Restore wird nie zum Testen ausgeführt.
  **Replikation:** Beim Job „Auf zweite Maschine sichern“ (bzw. für DevDeck selbst: Menü **Backups** → Karte „Replikation“, mit Übersicht über alle Projekte) legt DevDeck alle vorhandenen und künftigen Backups zusätzlich auf einer zweiten Maschine ab (Ordner frei wählbar, Agent ab 0.17.0); die Aufbewahrung wird gespiegelt, die Kopie läuft über den Server und wird per Prüfsumme kontrolliert.
  Fehler stehen im Tab **Backup-Log**.
  **Wenn etwas dazwischenkommt** (Agent ab 0.26.0):
  - **Maschine aus:** Der Job steht auf „wartet“ und startet von selbst, sobald sie wieder da ist. Erst nach einem Tag gilt er als überfällig und löst einen Alarm aus.
  - **Lauf fehlgeschlagen:** Ein geplantes Backup wird nach 15 Minuten, dann nach einer und nach drei weiteren Stunden wiederholt. Manuell gestartete nicht.
  - **Laufwerk oder Freigabe nicht eingebunden:** DevDeck legt in einem benutzten Zielordner die kleine Datei `.devdeck-backup.json` (Sync: `.devdeck-sync.json`) ab. Fehlt sie und fehlen
    auch die bisherigen Backups, bricht der Lauf mit „Zielordner nicht wiedererkannt“ ab und schreibt nichts. Laufwerk einbinden und erneut sichern. Nur wenn du den Ordner absichtlich
    geleert hast: „Ziel neu beginnen …“.
  - **Server kurz nicht erreichbar:** Der Agent hebt das Ergebnis auf und meldet es nach. Große Dateien dürfen beliebig lange übertragen werden; abgebrochen wird erst nach 5 Minuten Stillstand.
- **„Nur Backup“-Projekte** (Agent ab 0.25.0 auf allen beteiligten Maschinen): „Backup einrichten“ öffnen und festlegen:
  - **Was:** eine eigene Maschine und beliebig viele Dateien oder Ordner (bis 20). Programmordner wie `C:\Program Files (x86)` gehen ab Agent 0.27.0. Gesperrt sind ganze Laufwerke, Systemordner,
    Schlüsselordner (`.ssh`, `.gnupg`, `.aws`) und der Ordner des Agents. `.env`, Schlüsseldateien, `.git` und `node_modules` bleiben weg, außer du schaltest **„Wirklich alles sichern“** ein –
    dann liegen Geheimnisse unverschlüsselt im Ziel.
    **Systemordner freigeben:** **Maschinen** → Name der Maschine → Karte **Freigaben für Backups** → „Bearbeiten“, ein Ordner pro Zeile (z. B. `C:\Windows\System32\drivers\etc`; Besitzer der Maschine oder Admin).
    Die Freigabe gilt nur zum Lesen; zurück kopierst du solche Dateien von Hand. Schlüsselordner und ganze Systemordner lassen sich nicht freigeben.
  - **Wohin:** ein Ordner auf derselben oder einer anderen Maschine. Bei einer anderen Maschine müssen beide online sein; die Daten laufen über den Server (höchstens 20 GB gleichzeitig, danach gelöscht).
  - **Wie:** **Versionen** (jeder Lauf ist ein Archiv, die letzten x bleiben) oder **Sync** (eine Kopie, die jeder Lauf überschreibt; übertragen wird nur Geändertes). Sync löscht im Ziel nie, braucht einen neuen oder leeren
    Ordner und lässt Verknüpfungen und leere Ordner aus. Lassen sich einzelne Dateien nicht lesen, gilt der Lauf als fehlgeschlagen und nennt sie; alle anderen sind trotzdem aktuell.
  - **Wann:** nach Zeitplan oder mit „Jetzt sichern“.
  - **Zurückholen:** Versionen auf derselben Maschine per „Restore …“ (nicht bei Archiven mit Verknüpfungen). Bei Sync oder einem Ziel auf einer anderen Maschine die Dateien von Hand zurückkopieren.
- **CLI:** `node packages/cli/dist/index.js help` zeigt alle Befehle (`login`, `status`, `sync`, `context`,
  `session start|finish`, `handover import`, `task|changelog|decision add`, `secret list`, `env run -- <cmd>`).
  `devdeck claude` bzw. `devdeck codex` startet den Coding Agent im Workspace mit aktuellem Kontext und Coding Session.
- **Import bestehender Projektdaten:** Im Workspace-Ordner `devdeck import all` (Vorschau) bzw. `devdeck import all --apply`.
  Liest `CHANGELOG.md`, `ROADMAP.md`/`TODO.md` (Checkboxen `- [ ]`/`- [x]`, optional `(P1)`–`(P5)`) sowie `.env`,
  `.env.<umgebung>` und `credentials.md` (Zeilen `KEY=wert`, `KEY: wert` oder Tabellenzeilen). Bereits vorhandene
  Einträge werden übersprungen; Secrets landen verschlüsselt im Vault, ihre Werte werden nie angezeigt.
- **Claude-Code-Sessions:** Der Agent liest alle 5 Minuten die Claude-Code-Transcripts (`~/.claude/projects`, unter
  Windows im Benutzerordner `.claude\projects`; anderer Ort über `CLAUDE_CONFIG_DIR`) für registrierte Workspaces und meldet
  nur Metadaten (Titel, Zeiten, Branch, PR-Link, Nachrichtenanzahl) – keine Prompts. Anzeige im Tab **Sessions** (Quelle
  „Claude Code (automatisch)“) und auf der Projektübersicht. Abschalten: `DEVDECK_SCAN_SESSIONS=0`.
  Voraussetzung: Der Workspace ist für diese Maschine registriert.
- **Wissen:** Im Projekt gibt es die Tabs **Entscheidungen**, **Changelog**, **Known Issues** und **Verlauf**.
- **Integrationen:** Tab **Integrationen** – GitHub- oder GitLab-Konnektor mit Token aus einem Projekt-Secret.
  - **Vercel** (nur lesen): Token unter Vercel → Account Settings → Tokens erstellen, als Secret im Projekt ablegen, Konnektor mit Projektname (und bei Team-Projekten dem Team) anlegen.
    Gezeigt werden das letzte Produktions-Deployment, eine neuere Vorschau und die Domains.
  - **Supabase** (nur lesen): persönliches Zugriffstoken unter Supabase → Account → Access Tokens erstellen (nicht der Service-Key), Projekt-Referenz aus der Supabase-URL eintragen.
    Gezeigt werden Status, Region, PostgreSQL-Version und Datenbankgröße; für die Größe braucht das Token das Recht „Datenbank lesen“.
  - Beide werden alle 15 Minuten aufgefrischt und erscheinen auch in der Architektur-Karte. Über einen Monitor der Art „Integration“ meldet DevDeck z. B. ein pausiertes Supabase-Projekt.
