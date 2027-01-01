# Changelog

## Unreleased - 2026-10-23

### Added
- **Programmordner sichern** (Agent 0.27.0, Migration v36): „Nur Backup“-Projekte sichern jetzt auch Ordner in `C:\Program Files`, `C:\Program Files (x86)` und `C:\ProgramData`. Einzelne Systemordner gibst du auf der Seite der Maschine unter „Freigaben für Backups“ frei (nur zum Lesen). Schlüsselordner und ganze Systemordner bleiben gesperrt.
- **„Nur Backup“-Projekte** (Agent 0.25.0, Migration v34): Beim Anlegen wählst du „Coding“ oder „Nur Backup“; die Art steht in Projektliste, Dashboard und Projektkopf. „Nur Backup“ sichert jede Datei und jeden Ordner einer eigenen Maschine in einen anderen Ordner oder auf eine andere Maschine, nach Zeitplan oder per „Jetzt sichern“.
- **Versionen oder Sync:** Versionen behalten die letzten x Stände als Archiv. Sync hält eine Kopie aktuell, überträgt nur Geändertes und löscht im Ziel nie. `.env`, Schlüsseldateien, `.git` und `node_modules` bleiben weg, außer „Wirklich alles sichern“ ist an. System- und Schlüsselordner sowie ganze Laufwerke sind gesperrt.
- Aufbewahrung nur nach Anzahl (0 Tage) geht jetzt auch bei Backups in Coding-Projekten.
- **Projekte je Maschine** (Agent 0.24.0, Migration v33): Neuer Tab „Projekte“ auf der Maschinenseite. Projekt einschalten, und die Maschine lädt es selbst herunter, installiert Abhängigkeiten und bekommt die Secrets; ist sie offline, holt sie das innerhalb von 7 Tagen nach. Vorhandene Ordner werden übernommen, eigene Änderungen bleiben.
- **Secrets je Maschine und Projekt**: als `.env`, `credentials.md`, beides, nur auf Abruf oder gar nicht. Staging und Produktion geben nur Owner oder Admins mit ihrem Passwort frei. Geänderte Secrets kommen von selbst an, entzogene werden gelöscht. Eigene oder geänderte Dateien werden nie ungefragt überschrieben, versionierte nie.
- **Konnektor für GitLab** (gitlab.com, Agent 0.24.1): Projekte bei GitLab lassen sich jetzt auch mit einem Token aus DevDeck auf Maschinen laden und pushen. Scheitert das Herunterladen, nennt die Meldung das Repository, den Grund und die nächsten Schritte; nach dem Ändern der Einstellungen versucht es die Maschine von selbst noch einmal.
- **Git-Zugang für Maschinen**: Eigene Zugangsdaten zuerst, sonst holt Git das Token des GitHub-/GitLab-Konnektors bei jedem Zugriff aus DevDeck (nur für das Repository des Projekts, abschaltbar, nie auf der Platte).
- `devdeck env run` nutzt auf eingerichteten Maschinen den Agent und braucht dort keine eigene Anmeldung mehr.
- **Alarme per Telegram und E-Mail** (Migration v30): Neue Seite „Alarme“ (Admins). DevDeck meldet Ausfälle, fehlgeschlagene Backups, Kopien und Server-Updates sowie Warnungen (z. B. volle Platte, ablaufendes Zertifikat, Sicherheitsupdates), gibt Entwarnung und wiederholt bestehende Fehler einmal täglich. Je Kanal einstellbar: nur Fehler oder auch Warnungen. Bot-Token und SMTP-Passwort liegen verschlüsselt im Vault.
- **Server-Wächter** (Agent 0.21.0): Der Agent einer gewählten Maschine prüft jede Minute den DevDeck-Server und meldet dessen Ausfall und Rückkehr selbst per Telegram.
- **Sicheres Server-Update:** Vor dem Umschalten startet der neue Stand zur Probe mit einer Kopie der Datenbank. Startet er nach dem Update trotzdem dreimal nicht richtig, geht DevDeck selbst auf den vorherigen Code zurück und meldet es – außer die Datenbank wurde schon umgebaut, dann bleibt alles stehen und ein Mensch entscheidet. Agents werden erst beauftragt, wenn der neue Stand läuft. Ein Stand, der nicht gestartet ist, wird nachts nicht erneut versucht.
- **Zustandscheck** `/api/health` prüft auch die Datenbank; ein älterer Stand verweigert den Start mit einer neueren Datenbank, statt sie zu beschädigen.
- **„Maschine offline“ je Maschine schaltbar**: Vorgabe an für Linux, aus für Windows und macOS (PCs sind abends oft aus).
- **Installationsprogramm für den Agent** (Agent 0.23.0): Setup.exe für Windows und .pkg für macOS bringen Node.js mit, brauchen keine Administratorrechte und fragen nur nach dem Einrichtungscode aus DevDeck. GitHub baut, testet und veröffentlicht sie bei jeder neuen Agent-Version; so installierte Agents aktualisieren sich von dort (Prüfsumme, Probestart, bei Fehlern bleibt der alte Stand). Skript und Befehle gibt es weiterhin.
- **Konnektoren für Vercel und Supabase** (nur lesend, Migration v32): letztes Deployment und Domains bzw. Projektstatus, Region und Datenbankgröße – im Tab „Integrationen“ und in der Architektur-Karte, alle 15 Minuten aufgefrischt.
- **Live-Status für Claude Code** (Agent 0.22.0, Migration v31): Dashboard und Tab „Sessions“ zeigen, ob Claude arbeitet, auf dich wartet oder bereit ist. Eingerichtet beim nächsten Sync über Hooks in `.claude/settings.local.json` des Workspaces (vorhandene Einträge bleiben, die Datei wird nie eingecheckt). Übertragen werden nur Kennung und Zustand, nie Inhalte. Abschaltbar je Projekt unter „Bearbeiten“.

### Fixed
- **„API-Endpunkt nicht gefunden“ nach einem Agent-Update**: Auf dem Server-Rechner teilen sich Agent und Server einen Ordner. Aktualisierte sich dort der Agent, lief der Server mit altem Code weiter, und neue Funktionen schlugen fehl. Der Server erkennt das jetzt und startet nach wenigen Minuten von selbst neu (mit Backup und Probestart). Die Seite „System“ zeigt „Neustart nötig“ statt „aktuell“.
- „Freigaben für Backups“ nimmt auch Ordner an, die ohnehin erlaubt sind (z. B. Programmordner).
- **Verlässlichere Backups** (Agent 0.26.0, Migration v35):
  - Übertragungen auf eine andere Maschine brachen nach 5 Minuten ab. Jetzt zählt nur noch Stillstand, nicht die Gesamtdauer.
  - Ist das Laufwerk oder die Freigabe des Ziels nicht eingebunden, schreibt DevDeck nichts mehr daneben und vergisst auch die vorhandenen Backups nicht, sondern meldet „Zielordner nicht wiedererkannt“.
  - War der Server beim Fertigwerden eines Backups kurz weg, ging das Ergebnis verloren. Der Agent hebt es jetzt auf und meldet es nach, auch nach einem Neustart.
  - Fehlgeschlagene geplante Backups werden nach 15 Minuten, einer und drei weiteren Stunden wiederholt.
  - Eine ausgeschaltete Maschine zählt nicht mehr als Fehlschlag: Der Job wartet und wird nachgeholt, Alarm gibt es erst nach einem Tag. Die alten Einträge dazu sind entfernt.
  - Das automatische Update wartet laufende Backups ab und läuft standardmäßig um 05:00 statt 03:00 Uhr (eine schon gespeicherte Uhrzeit bleibt). Vor „Server aktualisieren“ warnt DevDeck, wenn gerade etwas läuft.
- Backup- und Replik-Ordner in geschützten Windows-Ordnern (z. B. `C:\Windows`) werden jetzt schon beim Einrichten abgelehnt.
- Lehnt ein Agent ein Backup ab, steht der Grund sofort am Lauf statt erst nach einer halben Stunde.
- **Windows-PC „offline“, obwohl er läuft** (Agent 0.24.2): Beendete etwas den Agent (z. B. ein automatisches Node.js-Update), blieb er bis zur nächsten Anmeldung aus. Bei eingeschaltetem Autostart prüft jetzt eine geplante Aufgabe alle 5 Minuten und startet ihn neu, ohne Administratorrechte. Die Maschinenseite erklärt außerdem, was „offline“ bedeutet.
- **Agent nach dem Update offline** (Agent 0.23.1): Agents mit 0.20.2 oder 0.21.0 beendeten sich nach dem Update, ohne neu zu starten; DevDeck zeigte weiter die alte Version. Betroffene Agents einmal von Hand starten. DevDeck sagt jetzt auch, wenn sich ein Agent nach dem Update nicht mehr meldet.
- Auf dem Handy war der Abmelde-Knopf aus dem Bild geschoben; lange Projektnamen werden in der Kopfzeile gekürzt.
- DevDeck CLI unter Windows: `devdeck claude`/`codex` und `devdeck env run -- npm …` starten auch Programme, die npm als `.cmd` anlegt.
- Autostart unter Windows: klappt auch in frischen Benutzerprofilen und bei Pfaden mit Leerzeichen (bei Leerzeichen den Schalter einmal aus- und wieder einschalten).
- Backups unter Windows brechen nicht mehr ab, wenn ein Virenscanner die fertigen Dateien kurz festhält.
- Backups von Ordnern scheiterten unter Windows, wenn ein `tar` aus Git Bash im Pfad lag; der Agent nimmt jetzt immer das von Windows.
- Bearbeiten eines archivierten Projekts holte es ungewollt aus dem Archiv.
- Die lokale Schnittstelle des Agents für die DevDeck CLI wurde nie geöffnet (`devdeck sync` meldete „Agent läuft nicht“). Sie ist nur auf dem eigenen Rechner erreichbar, verlangt immer den lokalen Token und kann nur das, was die CLI braucht.
- `.env`: Werte mit Zeilenumbruch, `#` oder Leerzeichen am Rand kommen vollständig an.
- Git-Aufrufe des Agents hängen nicht mehr an einer Passwortabfrage; bei nicht erreichbarem Server fragt der Agent in wachsenden Abständen nach.
- Zu lange Passwörter ließen sich setzen, aber nicht zur Anmeldung benutzen; zu kurze wurden als Serverfehler gemeldet.

### Changed
- Sync und Prüfung eines Workspaces brauchen mindestens Developer-Rechte, das Audit-Log eines Projekts Maintainer-Rechte.
- Projekt-Backups lassen auch `*.pem` und SSH-Schlüssel (`id_rsa`, `id_ed25519`, `id_ecdsa`) aus – solche Dateien getrennt verwahren, z. B. im Vault.
- Fernzugriff: Auf der Maschine kopierter Text landet erst nach Klick auf „Übernehmen“ in der eigenen Zwischenablage.
- Angezeigte Secrets schließen sich nach einer Minute; unerwartete Serverfehler zeigen nur noch eine Kennung fürs Protokoll.

### Fixed
- **Formulare nach einem Fehler weiter benutzbar**: Lehnt der Server eine Eingabe ab, bleibt der Dialog offen, die Meldung steht im Formular, und „Speichern“ funktioniert nach der Korrektur wieder (bisher tat der Knopf nichts mehr). Während des Speicherns ist er gesperrt, damit nichts doppelt angelegt wird.
- **Seiten springen nicht mehr zurück**: Eine noch ladende oder sich auffrischende Seite (Backups, Monitoring, Dashboard, Maschinen) kann die inzwischen geöffnete nicht mehr überschreiben; je Seite läuft höchstens ein Timer.
- **Abgelaufene Anmeldung**: DevDeck wechselt selbst zur Anmeldung und danach zurück auf dieselbe Seite. Ein abgelaufenes GitHub-Token zählt nicht als abgelaufene Anmeldung.
- **Agent-Update bricht nichts mehr ab** (Agent 0.20.2): Es wartet bis zu 35 Minuten auf laufende Backups, Restores, Backup-Kopien und Befehle und nimmt solange nichts Neues an. Dauert es länger, wird das Update mit Begründung nicht gestartet. Das erste Update auf 0.20.2 führt noch der alte Agent aus, er wartet noch nicht.
- **Replikate im selben Ordner**: Die gespiegelte Aufbewahrung löscht nur noch eigene Backups – nie die eines anderen Jobs oder die System-Backups. Neue Jobs und Repliken brauchen einen eigenen Ordner; vorgeschlagen werden nur freie Ordner und keine im Benutzer-Ordner eines anderen.
- **Agent-Update trotz eigener Notizen im Ordner** (Agent 0.20.1): Unversionierte Dateien in der Agent-Installation stoppen das Update nicht mehr (wie beim Server-Update); Git überschreibt sie nie. Geänderte versionierte Dateien stoppen es weiterhin – die Meldung nennt sie jetzt.

### Added
- **Befehle auf Maschinen ausführen** (Agent 0.20.0, Migration v29): Neuer Tab „Befehle“ auf der Maschinen-Detailseite (nur Admins) führt einen freien Befehl aus und zeigt Ausgabe, Exit-Code und Verlauf. Standardmäßig gesperrt: Die Freischaltung geht nur lokal auf der Maschine (`commands on`, optional befristet mit `--hours N`; `commands off` wirkt sofort), der Server kann sie nicht setzen. Jeder Lauf verlangt das eigene Passwort (Sperre nach Fehlversuchen) und steht im Audit-Log und im lokalen Agent-Log. Nie als root, ein Befehl gleichzeitig, Zeitlimit höchstens 30 Minuten, Umgebung ohne Zugangsdaten.

### Changed
- „Ausrollen“: Fehlt der GitHub-Konnektor, nennt die Meldung jetzt das Projekt und die dort vorhandenen Konnektoren (ein Konnektor eines anderen Projekts zählt nicht).

### Added
- **„Ausrollen“ – ein Knopf vom PC auf den Server** (Migration v28): Im Tab „Workspaces“ neben „Workspace registrieren“ (Maintainer, mindestens zwei Workspaces). Er erledigt alles nacheinander: PC pusht den aktuellen Branch → GitHub-Pull-Request in den Ziel-Branch wird angelegt (ein offener wird wiederverwendet) und normal gemergt (nie mit Admin-Rechten; bei Pflicht-Prüfungen wartet DevDeck auf „grün“, hält veraltete Branches mit „update-branch“ aktuell) → der Server holt den Stand und deployt (oder synct nur). Der Fortschritt steht Schritt für Schritt im Dialog; der Lauf geht auch bei geschlossenem Dialog weiter und ist wiederholbar (erledigte Schritte werden übersprungen). Steht der PC schon auf dem Ziel-Branch, entfällt der Pull Request. Merge-Konflikte, fehlende Token-Rechte und ein abgelehnter Branch-Wechsel werden verständlich gemeldet. Voraussetzung: GitHub-Konnektor des Projekts mit Token „Pull requests“ und „Contents“ (Lesen und Schreiben). Läufe stehen im Audit-Log (`rollout.start`/`rollout.finish`).

### Changed
- **Sync trotz laufender Arbeit** (Agent 0.19.7): Nicht committete Änderungen stoppen den Sync nur noch, wenn das Update dieselben Dateien ändern würde – die Meldung nennt dann genau diese Dateien. Sonst wird per Fast-Forward aktualisiert und die lokale Arbeit bleibt unangetastet (Git verweigert zusätzlich jedes Überschreiben). „Zusammenführen & syncen“ und Deploy verlangen weiterhin einen sauberen Stand.

### Added
- **Deploy-Branch je Workspace** (Agent 0.19.6, Migration v27): „Deploy“ holt nicht mehr nur den Branch, auf dem die Maschine gerade steht, sondern den Deploy-Branch des Workspaces (Standard: Standard-Branch des Projekts, meist `main`) und wechselt notfalls dorthin. So landet Code vom PC auf dem Server, auch wenn beide auf unterschiedlichen Branches standen: auf dem PC pushen → per Pull Request mergen → auf dem Server **Deploy**. Im Deploy-Dialog lässt sich einmalig ein anderer Branch wählen (auf Wunsch als Deploy-Branch merken); einstellbar auch unter **Bearbeiten**.
  - **Schutz:** Ein Wechsel, der Commits aus dem laufenden Stand entfernen würde (gepusht, aber nicht im Ziel-Branch), läuft nur nach Rückfrage („Trotzdem wechseln“); Commits, die nur auf der Maschine liegen, verhindern den Wechsel immer.
  - **Hinweis:** Stehen die Workspaces eines Projekts auf unterschiedlichen Branches, erklärt der Tab „Workspaces“ das jetzt oben; die Branch-Spalte zeigt den tatsächlich ausgecheckten Branch und den Deploy-Branch.

### Security
- **Härtung aus dem Code-Audit (Priorität 2)** (Agent 0.19.5, bitte Agents mit aktualisieren):
  - **Aufräumen und Geschwindigkeit:** Erledigte Agent-Aufträge (14 Tage) und Audit-Einträge (365 Tage) werden täglich bereinigt (`DEVDECK_RETENTION_COMMANDS_DAYS`, `DEVDECK_RETENTION_AUDIT_DAYS`); der Issue-Abgleich schreibt nur noch bei Änderungen/Fehlern ins Audit-Log. Neue Indizes und eine eigene Spalte statt `json_extract`-Suchen, Maschinenliste ohne Einzelabfragen (Migration v26).
  - **Stabilität:** Der Heartbeat schreibt in einer Transaktion (kein halber Stand bei Fehlern), prüft Feldlängen und lässt unveränderte Inventardaten aus. Monitor-Prüfungen überlappen sich nicht mehr. Lange Aufträge werden nicht mehr nach fester Zeit als fehlgeschlagen gewertet (Maßstab ist der Heartbeat der Maschine), späte Erfolgsmeldungen werden akzeptiert. System-Backup-Prüfsummen und Replik-Übertragungen blockieren den Server nicht mehr durch Komplett-Lesen bzw. Verzeichnis-Scans.
  - **Replikate:** Ein Lauf darf höchstens 20 % (mindestens 10) der Sicherungen auf dem Replikat löschen, nie alle, und nichts löschen, was jünger als 3 Tage ist (`DEVDECK_REPLICA_PRUNE_GRACE_DAYS`) – ein gekaperter Primary kann das Replikat nicht mehr in einem Lauf leerräumen.
  - **Vault:** Verschlüsselte Werte sind jetzt an ihre Datenbankzeile gebunden (Zeilentausch in `vault.db` wird erkannt; alte Werte bleiben lesbar) und jede Version bekommt eine eigene Vault-Zeile, die erst nach dem Datenbank-Commit abgelöst wird (kein Zwischenzustand bei Abbruch/Rollback).
  - **Web-Oberfläche:** Content-Security-Policy (nur eigene Skripte, keine Einbettung in fremden Seiten), `Cache-Control: no-store` für die Schnittstelle; Pull-Request-Links werden nur noch als `https://` angezeigt und gespeichert.
  - **Fernzugriff:** Sitzungen enden beim Deaktivieren eines Benutzers, bei Passwortänderung und beim Widerruf einer Maschine; höchstens 4 Stunden (Agent-Tunnel 2 Stunden, höchstens 2 parallel), bessere Drosselung bei langsamen Verbindungen. VNC-Passwörter stehen nicht mehr auf Kommandozeilen (Linux: Passwortdatei mit Modus 0600, Windows: Übergabe über Umgebung/stdin – bitte auf einer echten Windows-Maschine prüfen).
  - **Agent:** Wiederherstellung entpackt nur Archive, deren Inhalt unter dem erwarteten Ordner liegt (keine `..`, absoluten Pfade, Symlinks/Hardlinks). Schreiben von `.env`, Secrets und Kontextdateien folgt keinen Symlinks mehr (realpath, Temp-Datei + Umbenennen). Unter Windows werden Programme (git, Editor …) nur noch aus dem PATH aufgelöst, nie aus dem Workspace-Ordner.
  - Noch offen: System-Backup-Erstellung/-Prüfung und der `VACUUM INTO`-Schnappschuss laufen weiterhin synchron; die Bestätigungsphrase beim Restore wird im Agent nicht unabhängig vom Server geprüft.
- **`ws` auf 8.23.1 aktualisiert** (Speicher-Erschöpfung durch ungebremste Pong-Antworten, GHSA-37g9-w4hg-h9qr): Der CI-Check „audit“ war deshalb rot und löste die Fehler-Mails aus.
- **Sicherheits-Fixes aus dem Code-Audit (Priorität 0)** (Agent 0.19.3, bitte Agents mit aktualisieren):
  - Der Server stürzt nicht mehr ab, wenn jemand ohne Anmeldung einen WebSocket-Upgrade mit kaputtem Cookie sendet; ein fehlerhaftes Cookie gilt jetzt als „nicht angemeldet“. Zusätzlich fangen globale Handler unbehandelte Fehler ab und protokollieren sie, statt den Server zu beenden.
  - Secrets (Vault) sind an das Projekt in der Adresse gebunden: Ein Maintainer eines Projekts kann Secrets anderer Projekte nicht mehr per ID lesen, ändern, löschen oder deren Berechtigungen/Ziele verändern.
  - Workspaces lassen sich nur noch auf eigenen Maschinen oder Maschinen von Projektmitgliedern anlegen bzw. dorthin verschieben (Admins überall).
  - Die Owner-Rolle vergeben oder entziehen darf nur ein Owner (oder Admin), nicht mehr ein Maintainer.
  - Der vom Agent gemeldete Git-Zustand wird serverseitig auf feste Felder und Typen bereinigt; die Workspace-Ansicht setzt Zahlen nur noch als Zahlen in die Seite (Schutz vor eingeschleustem Script).
  - Secrets in Monitor-Headern setzen jetzt die Berechtigung „secret.use“ voraus – beim Anlegen/Ändern und bei jeder Prüfung (ein späteres Verbot wirkt sofort).
  - Der Agent lehnt einen vom Server gesetzten Workspace-Root ab, wenn er Laufwerks-/Dateisystem-Root, Home-Verzeichnis (oder dessen Elternordner), Zugangsdaten-Ordner wie `.ssh` oder Systemordner umfasst.

- **Sicherheits-Fixes aus dem Code-Audit (Priorität 1)** (Agent 0.19.4, bitte Agents mit aktualisieren):
  - Tasks sind strikt an das Projekt in der Adresse gebunden (kein Zugriff auf Tasks anderer Projekte per ID).
  - Heartbeat und Kontext-Schnittstellen des Agents registrieren/lesen Workspaces nur noch für Projekte, in denen der Maschinenbesitzer Mitglied (oder Admin) ist; Agents deaktivierter Benutzer werden abgewiesen.
  - Login und Agent-Enrollment haben ein Rate-Limit mit steigender Sperrzeit (429); E-Mail-/Passwortlänge begrenzt, Fehlversuche belasten das Audit-Log nur noch gebündelt.
  - Der Long-Poll der Agents scannt nicht mehr bei jedem Takt die Befehls-Tabelle und gibt bei abgebrochener Verbindung keine Befehle mehr aus.
  - Server-Monitore: Weiterleitungen werden Schritt für Schritt geprüft (max. 5), private/interne Adressen (auch IPv4-in-IPv6-Schreibweisen, Metadaten-Dienst, 198.18/15 u. a.) werden zuverlässig erkannt, Namensauflösungs-Fehler zählen als Fehler; Header mit Secrets werden bei Wechsel der Domain nicht mitgesendet.
  - Maschinen-Bindung bei Monitoren, Backup-Jobs und Replikaten folgt der Workspace-Regel (eigene Maschine, Maschine eines Projektmitglieds, Admin); Backup-Quellen müssen in den Projekt-Workspaces liegen und Zielordner dürfen keine System- oder Zugangsdaten-Ordner sein.
  - Manifest-Befehle (`install`, `deploy.install`) laufen nur noch, wenn sie auf der Allowlist stehen (npm/pnpm/yarn/bun install, `run build`, pip -r, composer, dotnet restore, go mod download, cargo fetch); alles andere wird übersprungen und gemeldet. npm/pnpm installieren mit `--ignore-scripts`.
  - Server- und Agent-Updates: `npm ci --ignore-scripts` und bereinigte Umgebung (keine Passwörter/Tokens für Kindprozesse). Optional `DEVDECK_REQUIRE_SIGNED_UPDATES=1` verlangt einen signierten Commit (`git verify-commit`).
  - Klartext-HTTP: Das Session-Cookie ist automatisch `Secure` bei HTTPS (hinter Proxy `DEVDECK_TRUST_PROXY=1`); Server und Agent warnen bei `http://` außerhalb von localhost, der Agent verweigert es mit `DEVDECK_REQUIRE_HTTPS=1`.
  - Server und Agent fahren geordnet herunter (SIGTERM/SIGINT); der Agent stürzt bei Fehlern (z. B. Server nicht erreichbar) nicht mehr ab und wiederholt das Senden von Ergebnissen.
  - Noch offen: Tunnel-Token von Remote-Desktop nicht mehr in der URL, DNS-Pinning bei HTTP-Monitoren, Beenden laufender Remote-Sitzungen beim Deaktivieren eines Benutzers, `trust proxy` für die Client-IP.

### Changed
- **Dokumentation und Hilfe aktualisiert** (README, Anleitung, Hilfe-Seite, Umsetzungsstand): Funktionsliste um Monitoring, Remote-Desktop, Backup-Replikation, Patch-Installation und Pushen ergänzt; Projektmenü, „Doppelte bereinigen“, Sync bei abgewichenem Branch („Zusammenführen & syncen“) und Pushen beschrieben; der Pushen-Abschnitt der Hilfe steht jetzt im Kapitel „Workspaces“ statt bei den Maschinen.

### Added
- **Automatischer Store-Abgleich für Apps** (Migration v25): Apps mit hinterlegtem Store-Zugang werden alle 6 Stunden automatisch aus Google Play bzw. App Store Connect abgeglichen (pro App per Schalter abschaltbar; der Knopf „Aus Store abrufen“ bleibt). Schlägt der Abgleich fehl (z. B. Zugang abgelaufen), erscheint er im Dashboard unter „Braucht Aufmerksamkeit“; nach einem Fehler wird erst nach dem Intervall erneut versucht. Zusätzlich gibt es im Tab „Apps“ einen **JSON-Import** für Apps und Versionen.
- **Apps (Google Play / App Store) je Projekt – neuer Tab „Apps“** (Migration v24): Pro Projekt lassen sich Android- und iOS-Apps erfassen, mit allen Versionen (Version, Build-Nummer, Kanal, Status von „In Entwicklung“ über Beta/TestFlight und „In Prüfung“ bis „Rollout“ mit Prozentwert und „Veröffentlicht“/„Abgelehnt“), Ablageort des Builds (Link oder Pfad), Link zum Store-Eintrag und Verknüpfung mit einem Changelog-Eintrag. Die Einträge lassen sich von Hand pflegen oder per Knopf **„Aus Store abrufen“** aus Google Play (Service-Account-JSON) bzw. App Store Connect (.p8-Schlüssel, Issuer-ID, Key-ID) holen – nur lesend, die Zugangsdaten liegen als Secret im Vault (Capability `secret.use`) und verlassen den Server nie. Die aktuell veröffentlichte Version (und eine neuere in Arbeit) steht in der Projektübersicht und im Dashboard; eine abgelehnte Version erscheint unter „Braucht Aufmerksamkeit“. Neue Schnittstellen unter `/api/projects/:id/apps`.
- **Dashboard als Startseite**: Nach der Anmeldung öffnet DevDeck jetzt ein Dashboard mit Kennzahl-Kacheln (Projekte, Maschinen online, Monitoring, Backups, für Admins der Server-Stand), einer Liste **„Braucht Aufmerksamkeit“** (Monitor-Ausfälle, fehlgeschlagene oder überfällige Backups, offline Maschinen, Sicherheitsupdates, veraltete Agents, blockierte Workspaces), der **Projekttabelle** (Version aus dem Changelog, Branch/Commit mit ↑/↓/geändert, offene Tasks und Known Issues, Monitoring-Ampel, Backup-Status), den **Maschinen** (Status, Agent-Version, Workspaces, Updates), den **Backups** (System-Backup mit Replik für Admins, Projekt-Jobs mit Status, letztem Lauf und nächstem Lauf) und den **Monitoring-Problemen**. Jede Zeile verlinkt direkt in den passenden Bereich (z. B. Tab „Backups“ des Projekts, Monitoring gefiltert auf das Projekt, Patches einer Maschine). Nicht-Admins sehen nur ihre Projekte und Maschinen; die Seite aktualisiert sich alle 60 Sekunden. Neue Schnittstelle `GET /api/dashboard`.
- **Pushen-Knopf bei Workspaces** (Agent 0.19.2): Im Tab „Workspaces“ pusht **„Pushen“** (Maintainer/Owner/Admin) die lokalen Commits einer Maschine nach GitHub – ein normaler Push, nie Force, nichts wird überschrieben (z. B. Selbstheilungs-Commits auf einem Server; die Warnung „n lokale Commits nicht gepusht“ verschwindet danach). Ohne Tracking-Branch wird er angelegt. Der Knopf ist hervorgehoben, wenn Commits zu pushen sind und zeigt deren Zahl. Klare Meldungen bei: GitHub hat neuere Commits (erst „Sync“), Branch geschützt (Pull Request nötig), fehlende Schreib-Zugangsdaten auf der Maschine (Deploy-Key/Token), GitHub nicht erreichbar. Git fragt nie interaktiv nach Passwörtern. Der Push steht im Sync-Log und im Audit-Log.
- **Projektmenü**: Links vom Projektnamen öffnet ein Menü-Symbol eine Liste aller Bereiche des Projekts (Übersicht, Tasks, Backups …), damit man nicht mehr in der Tab-Leiste scrollen muss. Die Leiste bleibt zusätzlich bestehen und scrollt jetzt zum aktiven Tab.
- **Remote-Desktop im Browser (Tab „Remote“ bei den Maschinen)** (Agent 0.19.0, Migration v23): Der Bildschirm einer Maschine lässt sich direkt in DevDeck öffnen (VNC über noVNC, Windows und Linux; macOS über die Bildschirmfreigabe). Der Agent baut dafür eine **ausgehende** Verbindung zum Server auf – es sind keine Portfreigaben oder VPN nötig, der Zugriff läuft über die DevDeck-Anmeldung (nur Besitzer/Admin) und jede Sitzung steht im Audit-Log (Dauer und Datenmenge, nie Inhalte).
  Der Agent prüft stündlich (und auf „Neu prüfen“), ob ein VNC-Server läuft (Port 5900–5903, Software, ob er auch im Netzwerk erreichbar ist – dann Warnung). Fehlt VNC, schlägt der Tab die Einrichtung vor: **per Knopfdruck über den Agent** (Windows: TightVNC per winget, wenn der Agent als Administrator läuft; Linux: x11vnc als systemd-Benutzerdienst auf X11-Desktops, mit zufälligem Passwort, nur lokal erreichbar) oder mit **passenden Befehlen zum Kopieren** (Windows, Linux X11/Wayland/ohne Desktop, macOS). Das VNC-Passwort liegt verschlüsselt im Vault und wird nie angezeigt, nur beim Verbinden automatisch genutzt.
  Sicherheit: Der Tunnel führt nur zu VNC-Servern auf der Maschine selbst (Port 5900–5999, der Dienst muss sich mit „RFB“ melden – kein Zugriff auf beliebige Dienste), der Browser-Zugang prüft Anmeldung, Sitzungsbesitzer und Herkunft (Schutz vor fremden Webseiten), Einmal-Token für den Aufbau, höchstens 3 Sitzungen je Maschine, 12 Stunden Höchstdauer.
### Fixed
- **Sync bei abgewichenem Branch: Knopf auch im Sync-Log, und nach Updates keine alte Oberfläche mehr aus dem Browser-Cache**: „Zusammenführen & syncen“ gibt es jetzt auch direkt im Tab „Sync-Log“, beim jeweils letzten fehlgeschlagenen Sync eines Workspaces (Hinweis „Branch abgewichen“). Die Weboberfläche wird nicht mehr zwischengespeichert (`Cache-Control: no-cache`, Abgleich per ETag), damit nach einem Server-Update sofort der neue Stand erscheint und nicht erst nach Strg+F5.
- **Sync bei abgewichenem Branch (z. B. Helferle)**: Sync schlug mit „GIT_UNREACHABLE … Vorspulen nicht möglich“ fehl, wenn auf der Maschine Commits lagen, die nicht auf GitHub sind, während dort neue dazukamen. Auf deutschen Systemen erkannte der Agent die Git-Meldung nicht und zeigte einen irreführenden Fehler. Jetzt ruft der Agent Git immer mit englischen Meldungen auf und prüft vorab (nach `git fetch`) ehrlich ahead/behind: Die Meldung beginnt mit „Branch abgewichen“, nennt die lokalen Commits und ändert nichts.
  Neu: Beim Sync-Knopf (Tab „Workspaces“) erscheint dann **„Zusammenführen & syncen“** (nur Maintainer/Owner/Admin): Der Remote-Stand wird per Merge-Commit hineingeführt – lokale Commits bleiben erhalten, bei Konflikten wird abgebrochen und nichts verändert, gepusht wird nie. Agent-Update nötig (0.19.1). Außerdem zwei kaputte Umlaute in Fehlermeldungen des Servers (Dateikodierung) behoben.
- **Remote: „Anmeldung am VNC-Server abgelehnt“ bei TightVNC**: TightVNC verweigert standardmäßig Verbindungen von localhost („loopback connections are not enabled“) – genau darüber tunnelte der Agent. Der Agent prüft jetzt vorab (ohne Anmeldung), ob der Server localhost zulässt, und verbindet sonst über eine eigene Netzwerkadresse derselben Maschine (nie zu fremden Rechnern). Der Tab zeigt dazu einen Hinweis; die Meldung des VNC-Servers erscheint im Klartext. Neu: Fragt der Server Benutzername und Passwort (z. B. RealVNC, UltraVNC, Mac), erscheint ein passendes Anmeldefenster mit „Merken“; wird ein hinterlegtes Passwort abgelehnt, wird beim nächsten Verbinden nachgefragt. Agent-Update nötig (0.19.0).
- **Monitoring-Vorschläge für Monorepos** (Agent 0.18.1): Bei Projekten wie wawimobile (Unterordner `apps/pwa`, `apps/backend` …) las DevDeck nur den Hauptordner und fand dort weder `.env`-Dateien noch Abhängigkeiten – es gab nur den Mail-Monitor. Der Agent liest jetzt auch die direkten Unterordner (und die von `apps`, `packages`, `services`): Variablennamen und Hostnamen, Pakete, Marker und Vercel-Projektnamen (`.vercel/project.json`).
  Die Vorschläge nutzen das: Supabase-Host aus den `.env`-Dateien (auch ohne Vault-Secret; prüft dann die Erreichbarkeit) und die Vercel-Standardadresse `<projekt>.vercel.app` (nur wenn die Architektur-Karte keine eigene Domain nennt). Davon profitiert auch die Architektur-Karte.
- **Doppelte Tasks beim Import**: Beim Einlesen einfacher Listen (ohne Checkboxen) entfernte eine Zeichenklasse ohne `u`-Flag das erste Zeichen vieler Emoji (z. B. 🛠️ → beschädigt, in der Datenbank als „�“ gespeichert). Dadurch passte der Titel beim nächsten Import nicht mehr zum gespeicherten und der Task wurde erneut angelegt.
  Behoben: Emoji bleiben heil, der Abgleich vergleicht Titel über einen Schlüssel ohne führende Symbole/Emoji (CLI `devdeck import tasks` und Import in der Oberfläche), beschädigte Titel werden beim nächsten Import automatisch korrigiert. Neu: Knopf **„Doppelte bereinigen“** im Tab „Tasks“ (Vorschau, dann Bereinigung: je Gruppe bleibt der Task mit dem weitesten Stand, die übrigen werden gelöscht, mit GitHub-Issue verworfen; `POST /api/projects/:id/tasks/dedupe`). `PATCH` an einem Task akzeptiert jetzt auch `title`.
- **Supabase-Backup scheiterte bei großen Tabellen** (`canceling statement due to statement timeout`, HTTP 500): Der Export las Tabellen mit tiefem OFFSET, das bei Hunderttausenden Zeilen in Supabases Statement-Timeout läuft. Jetzt Keyset-Paginierung (`id=gt.<letzter>`, jede Seite ein Indexzugriff); bei einem Timeout wird die Seitengröße automatisch halbiert. Agent-Update nötig (System → Server aktualisieren mit Agents).
- **Workspace-Status zeigte nicht den echten GitHub-Stand**: Die Prüfung rief nie `git fetch` auf und lief nur einmalig (bei Anlage bzw. nach einem Agent-Update) – „neue Commits auf dem Remote“ war dadurch veraltet oder fehlte (z. B. beim Helferle-Server nach einem Push von einem anderen PC). Jetzt holt der Agent bei jeder Prüfung den Remote-Stand (nur lesend, ohne Passwortabfrage, 30 s Limit),
  der Server stößt die Prüfung für online befindliche Maschinen alle 5 Minuten neu an (wenn die letzte älter als 10 Minuten ist), bei Deploy-Workspaces heißt die Warnung „Deploy ausführen“, und ein nicht erreichbarer Remote wird als Warnung gemeldet.
- **Coding Sessions nach Projekt-Umzug**: Der Session-Scanner ordnete eine Session nur über den Arbeitsordner der ersten Nachricht zu. Wurde ein Projekt verschoben (z. B. aus OneDrive nach `D:\DEVDECK\DEV`) und die Session im neuen Ordner fortgesetzt, stand am Anfang noch der alte Pfad – die Session fehlte im Projekt. Liegt die Transcript-Datei jetzt genau im Ordner des Workspaces, genügt ein Arbeitsordner innerhalb davon; Git-Bash-Pfade (`/d/…`) werden unter Windows erkannt.

### Added
- **Monitoring** (neues Menü, Agent 0.18.0, Migration v22): Überwachung der Produktions- und Entwicklungsumgebungen je Projekt mit Ampel (grün/gelb/rot) – Websites und APIs (HTTP mit Statuscode, Antwortzeit, Text/JSON-Zeilen, TLS-Zertifikat, Header mit Vault-Secrets), Ports und Mail-Server (TCP/TLS), systemd-Dienste und lokale HTTP/TCP-Prüfungen auf Maschinen (per Agent über den Heartbeat, ohne eingehende Verbindungen),
  Maschine online, Datenträger, Updates, Backup-Alter, Backup-Replik und Integrationen. Neue Spalte **Monitoring** in der Projektübersicht (Gesamtstand, Link zum Monitoring des Projekts; Entwicklung macht höchstens gelb). Monitore lassen sich im Menü anlegen/ändern/pausieren, „Vorschläge“ erkennen passende Monitore aus Backup-Jobs, Repliken, Integrationen, Supabase-Secrets (nur URL und anon-Schlüssel) und der Architektur-Karte (idempotent).
  Ziele im privaten Netz darf vom Server aus nur ein Admin überwachen (sonst „Von Maschine aus prüfen“). Verlauf 7 Tage, Verfügbarkeit 24 h. API: `GET /api/monitoring`, `POST/PATCH/DELETE /api/monitors`, `POST /api/monitors/:id/check`, `GET /api/monitors/suggestions`, `POST /api/monitors/seed`; `GET /api/projects` liefert `monitoring` je Projekt.
- **Projekt löschen** (Migration v21): Neben „Bearbeiten“ steht der Knopf „Löschen“ (Projekt-Owner und Admins). Zwei Wege – **nur das Projekt löschen, Daten bleiben** (ausgeblendet und ruhend: keine Backups, Syncs, Statusprüfungen und Session-Erfassung mehr; der Name wird frei; Admins stellen es unter „Projekte → Gelöschte Projekte“ wieder her oder löschen es endgültig)
  oder **mit allen Daten löschen** (endgültig, inkl. Secret-Werte im Vault, nur nach exakter Eingabe des Projektnamens). Der Dialog zeigt vorab, was am Projekt hängt. Dateien auf den Maschinen (Workspaces, Backup-Ordner, Repliken) werden nie gelöscht. Audit-Einträge `project.delete`, `project.restore`, `project.purge`.
  API: `GET /api/projects/:id/delete-preview`, `DELETE /api/projects/:id` (`mode` keep|purge), `POST .../restore`, `DELETE .../permanent`, `GET /api/projects?deleted=1`.
- **Backup-Replikation auf eine zweite Maschine** (Agent 0.17.0, Migration v20): Backups eines Projekt-Jobs (Tab „Backups“ → „Auf zweite Maschine sichern“) und die System-Backups von DevDeck (Menü „Backups“ → Karte „Replikation“ mit Übersicht über alle Projekte) werden zusätzlich auf einer zweiten Maschine abgelegt –
  Ziel-Maschine und Ordner wählbar (Vorschlag: derselbe Pfad wie beim Primären bzw. ein Ordner neben dem Workspace-Root, umbenennbar). Beim Einrichten werden alle vorhandenen Backups kopiert, danach jedes neue; die Aufbewahrung wird gespiegelt (was beim Primären gelöscht wird, verschwindet auch auf der Replik – nur Backup-Ordner mit Manifest, nie bei leerer Liste).
  Die Kopie läuft über den Server (Agenten verbinden sich nur ausgehend): Zwischenspeicher `data/replica-staging` (höchstens `DEVDECK_REPLICA_STAGING_MAX_GB`, Standard 20), jede Datei per SHA-256 geprüft, atomares Ablegen. Neue Agent-Aktionen `backup.export`, `backup.import`, `backup.prune`; Abgleich alle 20 s (Zustandsmaschine) bzw. alle 30 min.
  API: `GET /api/backup-replicas`, `PUT|DELETE /api/backups/replica`, `PUT|DELETE /api/projects/:id/backup-jobs/:jobId/replica` (+ `/sync`).
- **Tab „Backup-Log“** im Projekt: alle Backup- und Restore-Läufe mit Fehlermeldungen, geplante Backups, die nicht starten konnten (Maschine offline, Agent zu alt; höchstens ein Eintrag je Grund und 6 Stunden), und fehlgeschlagene Agent-Aufträge; Filter „nur Fehler“. API `GET /api/projects/:id/backup-log`. README, Hilfe und Anleitung zu den Projekt-Backups ergänzt.
- **Projekt-Backups** (Tab „Backups“ im Projekt, Agent 0.16.0, Migration v19): Pro Projekt wird automatisch erkannt, was gesichert werden muss – Supabase-Datenbank und alle Storage-Buckets (aus den Vault-Secrets), PostgreSQL (`pg_dump`), SQLite-Dateien und Datenordner (`uploads`, `media`, `data` …);
  Ordner mit Zugangsdaten werden nicht vorgeschlagen, `.env`/`node_modules`/`.git` nie archiviert. Backups laufen auf einer frei wählbaren, eingetragenen Maschine im gewählten Ordner, nach Zeitplan (täglich, wöchentlich, alle N Stunden, manuell) und mit Aufbewahrung (Tage + Mindestanzahl).
  Vorhandene Backups im Ordner werden erkannt und übernommen (Format des bisherigen PeeFinder-Skripts bleibt erhalten, ergänzt um Prüfsummen); „Prüfen“ vergleicht die Prüfsummen. Die Zugangsdaten holt der Agent je Lauf aus dem Vault und speichert sie nicht.
  **Restore** nur für Projekt-Owner in der Web-Oberfläche (nicht per CLI-Token), mit zweiter Abfrage und wörtlicher Eingabe „Restore starten“; vorher Sicherheits-Backup, Ordner/SQLite werden nach `_pre-restore-…` verschoben, Supabase per Upsert. Neue Agent-Aktionen `backup.detect|scan|run|restore`, API `…/projects/:id/backup-jobs`, Audit-Einträge.
  Neu: `BACKUP/` und `peefinder-backups/` stehen in `.gitignore` (enthalten Zugangsdaten bzw. Nutzerdaten).
- **Maschine hinzufügen mit Installations-Dialog**: Nach dem Erzeugen des Enrollment-Tokens Betriebssystem wählen (Windows, Linux, macOS) und ein **Installationsskript herunterladen** (`install-devdeck-agent.ps1` / `.sh`) oder die **Befehle kopieren**. Das Skript prüft Git und Node.js (Windows: Installation per winget auf Nachfrage),
  fragt Installationsordner, Workspace-Root, Maschinenname und Autostart ab (Vorschläge aus dem Formular), klont und baut den Agent, registriert die Maschine, richtet den Autostart ein und startet den Agent. Skripte werden im Browser erzeugt, das Token wird nirgends gespeichert; Eingaben werden gegen Zeichen geprüft, die Befehle einschleusen könnten.
  Neue Agent-Befehle `autostart on|off|status` und `start-background`.
- Fix: Der Autostart-Schalter ist jetzt ein echter Schiebeschalter (die Umstellung war nach dem Merge von PR 37 nicht mehr auf `main` gelandet).
- **Updates installieren** im Tab „Patches“ (Agent 0.15.0): einzeln oder mehrere auf einmal, für Windows (Windows Update Agent, winget), Linux (apt, dnf) und macOS (softwareupdate, Homebrew). Zulässig ist nur, was eine frische Prüfung als ausstehend meldet (Allowlist-Aktion `patches.install`, strenge Kennungsprüfung, keine Shell);
  ein nötiger Neustart wird nie ausgeführt, nur angezeigt. Ergebnis je Update, sofort aktualisierter Patch-Stand. Voraussetzungen: Windows-Agent mit Administratorrechten, Linux/macOS Root oder sudo ohne Passwort. API `POST /api/machines/:id/patches/install`, Audit-Eintrag.
- **Sicherheitshinweis in der Kopfleiste**: Schild-Symbol mit Anzahl der Maschinen mit ausstehenden sicherheitsrelevanten Updates (rot bei kritischen), Klick listet sie und führt zum Tab „Patches“. API `GET /api/machines/security-summary`.
- **Schalter „Autostart“ je Maschine** (Maschinenliste und Detailseite, Agent 0.14.0, Migration v17): nimmt den Agent in den Autostart auf bzw. wieder heraus – Windows: Run-Eintrag des Benutzers (ohne Fenster), Linux: systemd-Benutzerdienst, macOS: LaunchAgent; ohne Administratorrechte, der laufende Agent wird nicht gestoppt oder doppelt gestartet.
  Neue Agent-Aktion `agent.autostart`, Zustand kommt per Heartbeat (stündlich) bzw. sofort nach dem Umschalten; API `POST /api/machines/:id/autostart {enabled}` (Besitzer/Admin, Audit-Eintrag).
- **GitHub-Issue-Abgleich** (Integrationen → GitHub-Konnektor → „Issue-Abgleich einschalten“, Migration v18): Tasks und Known Issues werden in beide Richtungen mit den GitHub Issues synchronisiert – lokale Änderungen nach wenigen Sekunden,
  Änderungen auf GitHub alle 5 Minuten oder per „Jetzt abgleichen“. Zuordnung: Tasks = Issues ohne Label `bug`/`known-issue`, Known Issues = Issues mit `bug` oder `known-issue`; verwaltete Labels `P1`–`P5`, `in-progress`, `known-issue`, `severity-*`.
  Änderungserkennung per Hash (nur die geänderte Seite wird übernommen, bei beidseitiger Änderung gewinnt GitHub), Pull Requests werden ignoriert, höchstens 50 neue Issues je Lauf, gelöschte Issues werden nicht neu angelegt. Aus per Standard; Einschalten verlangt eine Bestätigung.
  Tasks und Known Issues zeigen die Issue-Nummer als Link. API: `GET .../connectors/:id/sync/preview`, `PUT .../sync`, `POST .../sync/run`.
- **Tab „Logs“** auf der Maschinen-Detailseite (Agent 0.13.0, Migration v16): Fehlerprotokolle (nur Kritisch/Fehler) mit Zeit, Log (Herkunft), Quelle, ID, Ebene und Meldung, mit Suche sowie Filter nach Log und Ebene.
  Der Agent liest alle 15 Minuten nur Neues: Windows Ereignisanzeige (System, Application), Linux systemd-Journal (System/Kernel) und dmesg, macOS Systemprotokoll (`log show`) und Absturzberichte.
  **Aufbewahrung 30 Tage** (Löschung beim Eintreffen neuer Logs und alle 6 Stunden) plus Obergrenze 5000 Einträge je Maschine; Doppelte werden ignoriert. API `GET /api/machines/:id/logs`.
- **Tab „Patches“** auf der Maschinen-Detailseite (Agent 0.12.0, Migration v15): ausstehende Updates mit Status Kritisch/Sicherheit/Update verfügbar, Zusammenfassung (Anzahl, Neustart erforderlich, zuletzt installiert) und zuletzt installierte Updates.
  Der Agent prüft beim Start und alle 6 Stunden: Windows über den Windows Update Agent und `winget`, Linux über `apt`/`dnf`/`checkupdates`, macOS über `softwareupdate` und Homebrew. Kein Hersteller-Scanner: gelistet wird nur, was ein Update braucht.
  API `GET /api/machines/:id/patches`. Der Versionstest im Agent ist nicht mehr an eine feste Versionsnummer gebunden.
- **Tab „Anwendungen“** auf der Maschinen-Detailseite (Agent 0.11.0, Migration v14): installierte Software mit Name, Version, Hersteller, Kennung und Quelle, mit Suche und Quellenfilter. Der Agent liest sie beim Start und stündlich:
  Windows aus den Uninstall-Schlüsseln der Registry (MSI, klassische und Benutzerinstallationen), Linux per dpkg/rpm/pacman sowie snap/flatpak, macOS per system_profiler und Homebrew. Serverseitig auf bekannte Felder, Längen und höchstens 2500 Einträge begrenzt;
  API `GET /api/machines/:id/applications` (eigener Aufruf, nicht im Detail).
- **Tab „Inventar“** auf der Maschinen-Detailseite (Agent 0.10.0): Gerät, Sicherheit (inkl. TPM-Hersteller/-Spezifikation), Prozessor (Kerne, Takt, Cache, Architektur), BIOS, Speichermodule (Hersteller, Kapazität, Teilenummer, Steckplatz, Bauform, Geschwindigkeit)
  und Netzwerkverbindungen (MAC, IPv4/IPv6, verbunden) – je Abschnitt mit Zeitstempel. Windows per CIM/PnP, Linux per lscpu/dmidecode (Root)/ip, macOS per sysctl/system_profiler/ifconfig; serverseitig wie das übrige Inventar auf bekannte Felder und Längen begrenzt.
- **Maschinen-Details:** Klick auf den Namen unter Maschinen öffnet eine Detailseite (Tab „Übersicht“, weitere Tabs vorbereitet) mit Laufwerken, Gerät, Betriebssystem, Sicherheitsstatus, Verwaltung und **Eigenen Feldern**
  (Bezeichnung/Wert, Besitzer oder Admin). Der Agent (0.9.0, Migration v13) sammelt das Inventar auf Windows (PowerShell/CIM), Linux (/sys, os-release, df, systemctl) und macOS (system_profiler, sw_vers, fdesetup …)
  beim Start und alle 15 Minuten; nur Metadaten, serverseitig auf bekannte Felder und Längen begrenzt. API: `GET /api/machines/:id` (mit Inventar), `PUT /api/machines/:id/custom-fields`.
- **Deploy pro Workspace** (Agent 0.8.0, Aktion `workspace.deploy`, Knopf „Deploy“ unter Projekt → Workspaces, Maintainer): holt per Fast-Forward den Stand des Branches, startet die im Manifest
  (`.devdeck/workspace.yaml`, Block `deploy`) genannten systemd-Benutzerdienste neu und prüft sie (HTTP 2xx auf localhost bzw. `is-active`); bei Fehlern automatische Rücknahme auf den alten Commit.
  Optionaler Install-Befehl, Ergebnis mit allen Schritten im Dialog und im Sync-Log, Audit `workspace.deploy.request`. Nur Linux; Dienste/Befehle stammen ausschließlich aus dem versionierten Manifest.
- `deploy/install-agent-service.sh [--replace]`: installiert nur den Agenten als systemd-Benutzerdienst (für Maschinen ohne DevDeck-Server); beendet auf Wunsch von Hand gestartete Agent-Prozesse.
- Agent-Update wird verifiziert: nach dem Build startet der neue Code probeweise (`index.js status`, meldet Version/Node); bei Fehlern Abbruch VOR dem Neustart mit Begründung. Der Agent meldet im
  Heartbeat Commit, Node-Version und Startdatei (Agent 0.7.0, Migration v12); die Maschinen-Liste zeigt sie und warnt „Update nicht angekommen“, wenn die laufende Version älter ist als die gebaute.
  Ein Versionswechsel stößt für alle Workspaces der Maschine eine neue Prüfung an (frische Fakten für die Architektur-Karte).
- **Architektur-Karte** auf der Projekt-Übersicht (weißes Feld, volle Breite): Entwicklung → GitHub → Betrieb/Hosting → Datenbank, darunter externe Dienste (Mail, Telegram, LLM, Karten, Newsletter, Zahlung …)
  mit Beschreibungen und beschrifteten Pfeilen. Quellen: automatische Erkennung (Agent 0.6.0 sammelt Variablen-NAMEN, bereinigte Hostnamen ohne Zugangsdaten, Abhängigkeiten, Hosting-Dateien, SQLite-Größen; Server kennt Maschinen/Repo/Secret-Namen),
  versioniertes Manifest `.devdeck/architecture.yaml` (Claude Code pflegt es über `RULES.md`) und manuelle Anpassungen (bearbeiten/ausblenden/wiederherstellen, + Komponente/Beziehung). Migration v11.
  Der Agent schließt nur generierte Dateien aus `.git` aus (`.devdeck/architecture.yaml` bleibt versionierbar; alte pauschale `.devdeck/`-Zeile wird migriert).
- Workspace-Status erklärbar: Die Ergebnisse der letzten Prüfung (Readiness-Checks + Git-Zustand) werden gespeichert (Migration v10); Klick auf den Status zeigt
  jeden Prüfpunkt mit Begründung. Neuer Knopf **Prüfen** (read-only). Automatische Prüfung beim Registrieren/Ändern und für nie geprüfte Workspaces beim Heartbeat.
  Neuer Prüfpunkt „GitHub“ (unveröffentlichte Commits / neuer Remote-Stand). Agent 0.5.0.
- Workspaces bearbeiten (Pfad, Maschine, Branch, Repository; mit Audit) und entfernen (nur die Registrierung, nie Dateien; Maintainer; wartende Aufträge werden verworfen).
  Der Pfad wird beim Registrieren/Bearbeiten gegen den Workspace-Root der Maschine geprüft (Windows und Linux, Windows ohne Groß-/Kleinschreibung); der Dialog zeigt den Root
  und schlägt ihn als Pfad vor. Gleicher Pfad auf verschiedenen Maschinen ist erlaubt.

### Changed
- Doku: Hilfe („Die Tabs eines Projekts“, inkl. Erklärung der Entscheidungen), README (Project tabs) und Anleitung beschreiben alle Projekt-Tabs; Rollentabelle der Hilfe an die tatsächlichen Rechte angepasst (Tasks: maintainer).
- Doku: README (Abschnitt „Deploying a project that runs on a machine“), Hilfe-Seite (Fehlersuche beim Deploy) und ROADMAP zum Workspace-Deploy ergänzt.
- Hilfe: Abschnitt „Maschinen & Agent“ erklärt jetzt genau, was „Agent updaten“, „Root ändern“ und „Widerrufen“ tun („Widerrufen“ löscht nichts, es sperrt nur den Agenten dauerhaft – daher unverändert benannt).
- Architektur-Karte steht auf der Projekt-Übersicht jetzt unten; Kennzahlen, Projektinfo und letzte Sessions bleiben oben.

### Fixed
- Sync-Log: Aufträge mit identischem Zeitstempel erscheinen jetzt in stabiler Reihenfolge (neueste zuerst); ein davon abhängiger Test war unter Linux gelegentlich rot.
- Sync/Deploy-Abbruch „lokale Änderungen“ nennt jetzt die betroffenen Dateien (bis zu fünf) direkt in der Meldung und im Sync-Log.
- Agent-Update scheiterte mit „GIT_UNREACHABLE … no such ref was fetched“, wenn der Ordner auf einem längst gemergten Feature-Branch stand, dessen Remote nach dem Merge gelöscht wurde
  (`git pull` am Branch). Das Agent-Update holt jetzt wie das Server-Update `origin/main` und wechselt bei Bedarf per Fast-Forward auf `main` (`DEVDECK_UPDATE_BRANCH`); schlägt Build oder Probelauf
  fehl, wird der alte Stand wiederhergestellt. Das Server-Update erkennt außerdem „Code auf der Platte ist neuer als der laufende Prozess“ (z. B. von Hand gepullt) und baut/startet dann trotzdem neu.
- Hängende Agent-Aufträge: „running“-Aufträge ohne Ergebnis (Agent beendet/neu gestartet) blockierten dauerhaft u. a. das automatische Update („busy“); sie werden nach 30 Minuten als fehlgeschlagen abgeschlossen.
- Dauer-„warning“: Ein fehlendes `.devdeck/workspace.yaml` ist nur noch ein optionaler Hinweis (OK), eine fehlende `.env` zählt nur, wenn das Manifest eine Projektion
  verlangt; die Kontext-Warnung entfällt, weil Sync den Kontext jetzt schreibt. Unter Windows wurde `npm` fälschlich als „nicht gefunden“ gemeldet (`.cmd` braucht eine Shell);
  Python wird auch als `python` erkannt. Fehlt der Workspace-Ordner, meldet der Agent „blocked – Provision ausführen“ statt nur zu scheitern (Status blieb „unknown“).
- Provision nutzt ohne eigenes Repository am Workspace Repository und Standard-Branch des Projekts (vorher: „Kein Git-Repository und kein repo_remote“).
- Import: gleiche Secret-Namen in `.env` und `credentials.md` ließen den Import am Unique-Constraint scheitern → doppelte Einträge werden zusammengefasst
  (`.env.<umgebung>`, `.env.local`, `.env` vor `credentials.md`). Dateisuche unabhängig von Groß-/Kleinschreibung (Changelog/History, Roadmap/TODO/Backlog,
  credentials/zugangsdaten) auch in `docs/`; Roadmaps ohne Checkboxen werden als Listen gelesen (✅/durchgestrichen/„Erledigt“ = erledigt);
  Changelogs mit Datumsüberschriften (auch `23.10.2026`) und Absätzen werden erkannt. Die Vorschau zeigt Beispiele und bei Nichtfinden die vorhandenen Textdateien.
- Import: Der Server prüft die Agent-Version und meldet bei zu alten Agents (< 0.4.0) verständlich, wie man sie aktualisiert, statt dass der Agent
  „Aktion nicht erlaubt: project.import“ zurückgibt. Agent-Update setzt eine versehentlich geänderte `package-lock.json` zurück (statt „GIT_DIRTY“) und
  fällt bei fehlgeschlagenem `npm ci` auf `npm install` zurück.
- Import-/Secret-Dialog und Hilfe erklären jetzt development, staging und production.
- Workspace-Sync/-Provision schrieben den generierten Kontext nicht nach `.devdeck/`; jetzt gemeinsam über `writeContextFiles`. Generierte Dateien werden lokal per
  `.git/info/exclude` ignoriert, damit der Workspace nicht „dirty“ wird und der nächste Sync nicht abbricht. Command-Ergebnisse enthalten keine Dateiinhalte mehr.
- Agent: Verbindungsfehler (Enrollment, Heartbeat, …) nennen jetzt URL und Ursache („Verbindung abgelehnt“, „Zeitüberschreitung – Firewall/anderes Netzwerk?“,
  „Hostname nicht auflösbar“) statt „This operation was aborted“; Enrollment gibt nach 15 s auf statt nach 40 s.

### Added
- **Import per Knopf:** Workspaces → „Importieren“ (Aktion `project.import`, Agent 0.4.0): liest CHANGELOG.md, ROADMAP/TODO.md, .env/credentials.md im Workspace,
  Vorschau ohne Secret-Werte, danach Import (idempotent; Secrets verschlüsselt im Vault; Audit ohne Werte). Parser liegen jetzt in `@devdeck/shared`.
- **Coding-Regeln für Claude Code:** Der Server erzeugt `RULES.md`; der Agent installiert sie unversioniert als `.claude/rules/devdeck.md`
  (Kontext lesen, nach jeder Änderung bauen/testen/pushen). Marker `<!-- devdeck:rules-included -->` in `CLAUDE.md` schaltet das ab.
- „Alle Agents mit updaten“: Das Server-Update reiht (Häkchen, Standard an) `agent.update` für alle online befindlichen Agents ab 0.2.0 ein.
  Agent-Update nutzt `npm ci` (fasst die Lockfile nicht an) und startet nur neu, wenn sich der Code wirklich geändert hat
  (auch auf dem Server-Rechner, wo der Code bereits aktuell ist). Selbst-Update-Fähigkeit (`agent_can_self_update`) statt „veraltet“ entscheidet über den Knopf.
- Automatisches Update (optional, standardmäßig aus): einmal pro Nacht zur gewählten Stunde, nur bei neuem `main`, sauberem Ordner und
  ohne laufende Agent-Aufträge; Einstellungen und „Letztes Update“ auf der System-Seite (Tabelle `settings`, Migration v9).
- Auto-Merge für Pull Requests in GitHub aktiviert; `CLAUDE.md` nutzt `gh pr merge --auto`.
- Server-Update per Knopfdruck (**System → Server aktualisieren**, nur Admin): Backup, `git fetch` + Fast-Forward auf `main`
  (`DEVDECK_UPDATE_BRANCH`), `npm ci`, Build, Neustart über systemd (Exit 75); bei Fehlern automatische Rückabwicklung auf den
  vorherigen Stand. Bricht bei lokalen Änderungen am Server-Checkout ab. Routen `GET /api/system/version`, `GET|POST /api/system/update`.
- `CLAUDE.md`: Claude Code hält GitHub nach jeder Code-Anpassung aktuell (Branch, PR, CI, Merge).
- Dokumentation des Workflows „Am PC entwickeln → GitHub → Server aktualisieren“ (Hilfe-Seite, ANLEITUNG §9, README).
- Claude-Code-Sessions werden automatisch erfasst: Der Agent (`sessionScanner.ts`, alle 5 Minuten, Abschalten mit
  `DEVDECK_SCAN_SESSIONS=0`) liest `~/.claude/projects/…/*.jsonl` (CLI und Desktop) für die registrierten Workspaces
  und meldet NUR Metadaten (Titel, Zeiten, Branch, PR-Link, Nachrichtenanzahl) an `POST /api/agent/sessions/import`.
  Prompts und Gespräche verlassen den Rechner nie. Sessions-Tab zeigt Quelle, Branch, PR; Übersicht zeigt „Zuletzt aktiv“.
  Migration v8, Agent-Version 0.3.0 (ältere Agenten gelten als veraltet).
- `devdeck import changelog|tasks|secrets|all`: übernimmt vorhandene `CHANGELOG.md`, `ROADMAP.md`/`TODO.md` (Checkboxen)
  und `.env`/`credentials.md` in ein DevDeck-Projekt. Standardmäßig nur Vorschau (`--apply` schreibt), idempotent,
  Secret-Werte werden nie ausgegeben. `--create` erzeugt eine `ROADMAP.md` aus den DevDeck-Tasks. Changelog-Einträge
  behalten ihr Datum (`date` in `POST …/changelog`), erledigt angelegte Tasks bekommen `closed_at`.
- `ROADMAP.md` für DevDeck selbst.
- Phase J (Start): Konnektor-Interface (`services/connectors/`) und erster Konnektor GitHub (Token- und Repo-Check,
  offene Issues/PRs). Credentials bleiben im Vault (Referenz auf ein Projekt-Secret, `secret.use` nötig),
  neue Tabelle `project_connectors` (Migration v7), Routen `routes/connectors.ts`, Projekt-Tab „Integrationen“.
- Phase H (Basis): `devdeck` CLI (`packages/cli`, ohne zusätzliche Dependencies): `login/logout/whoami`, `status`,
  `sync`, `context`, `session start|finish`, `handover import`, `task|changelog|decision add`, `secret list`
  (nur Metadaten) und `env run -- <cmd>` (Secrets nur in die Prozess-Umgebung des Kindprozesses).
  `devdeck claude|codex`: Launcher mit Kontext-Refresh, automatischer Coding Session und Allowlist (nur claude/codex).
  Projekterkennung über `--project`, `.devdeck/project.json` oder den registrierten Workspace-Pfad.
- Phase E (Rest): Decisions, Changelog, Known Issues und Verlauf (Routen `knowledge.ts`, neue Projekt-Tabs).
  Akzeptierte Entscheidungen und offene Known Issues fließen in `.devdeck/CONTEXT.md` / `CURRENT_STATE.md` ein.
- Phase I: System-Backups (`services/backups.ts`, `routes/backups.ts`, UI „Backups"): konsistente Snapshots von
  `devdeck.db` und `vault.db` als Verzeichnis-Bundle mit Manifest + SHA-256, Verifikation, Retention
  (7 täglich + 4 wöchentlich), täglicher Scheduler (`DEVDECK_BACKUP_INTERVAL_HOURS`, `DEVDECK_BACKUP_TARGET`).
  Der Vault-Key wird nie mitgesichert. Restore ausschließlich interaktiv im Terminal
  (`node packages/server/dist/restore.js <ordner>`, Zeitstempel + `RESTORE` tippen) – kein API-/UI-Restore.
- Context-Builder (`services/contextBuilder.ts`) und Agent-Endpunkt `POST /api/agent/context/write`:
  `.devdeck/CONTEXT.md|CURRENT_STATE.md|CHANGELOG_RECENT.md|SECRETS.md` werden live aus SQLite erzeugt.
- Secret-Projektion für Agenten: `POST /api/agent/secrets/fetch` (autorisierte `.env`-/Datei-Werte)
  und `POST /api/agent/secrets/check` (Versions-Metadaten ohne Entschlüsselung).
- DevDeck Vault vollständig verdrahtet: Secret-Werte werden jetzt tatsächlich AES-256-GCM-verschlüsselt
  gespeichert und bei `secret.reveal`-Capability entschlüsselt angezeigt (auditiert).
- Komplett neu gestaltete Web-UI (Sidebar/Topbar-Shell, Light/Dark-Theme, Modals, Toasts) mit neuen
  Ansichten für Tasks, Coding Sessions/Handover, Secrets, Workspaces, Maschinen, Benutzerverwaltung.
- Neue Hilfe-Seite in der Web-UI mit Erklärung aller Funktionen.
- Tests: `vault.test.ts`, `agentContext.test.ts`, `sessionsHandover.test.ts`.

### Fixed
- `start.sh` bootstrapte beim ersten Start keinen Admin (Env-Variablen wurden nie exportiert).
- Secret-Anlage schlug immer mit `NOT NULL constraint failed: secret_grants.created_at` fehl.
- Secrets- und Sessions-Listen schlugen mit `datatype mismatch` fehl (fehlender Parameter-Spread).
- Handover-Erstellung/-Liste schlug immer fehl (Spalte `handovers.created_by` fehlte im Schema).
- Agent rief für `workspace.sync` einen nicht existierenden Context-Endpunkt auf.

## Version 1.0.0 - 2026-10-06

### Added
- DevDeck Server Architecture (Linux VM, Web UI/API, SQLite)
- DevDeck Agent CLI mit Befehlen: enroll, status, start
- Machine Enrollment Tokens (einmalig, abläuft, gehasht)
- Machine Revocation (Admin/Projekt-Berechtigung)
- API-Endpunkte für Tasks, Sessions, Handovers, Vault/Secrets
- Coding Session Tracking mit strukturierten Handovers
- Workspace Synchronisation und Provisionierung
- Backup-System (System- und Projekt-Backups)
- Audit Logging für alle kritischen Operationen
- Erweitertes Authentifizierungs- und Berechtigungssystem
- Health-Check-Endpoint `/health`

### Changed
- Initialer Admin wird ausschließlich über `DEVDECK_ADMIN_EMAIL`/`DEVDECK_ADMIN_PASSWORD` angelegt (keine Defaults)
- Verbesserter Vault/Secret-Management mit Metadaten-Only-Exposure
- Rollen-basierter Zugriff (owner, maintainer, developer, viewer)

### Fixed
- Keine Secret-Werte in Context, Logs oder Changelogs
- Sichere Passwort-Hashing-Policy
