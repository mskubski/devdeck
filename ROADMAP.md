# Roadmap

> Checkbox-Liste für DevDeck. Wird mit `devdeck import tasks --apply` in das DevDeck-Projekt übernommen
> (bereits vorhandene Titel werden übersprungen). Priorität optional mit `(P1)`–`(P5)`.
> Details zum Umsetzungsstand: [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md).

## Umgesetzt

- [x] Phase H: DevDeck CLI, Claude- und Codex-Launcher
- [x] Phase I: Backups, Restore und Retention (P5)
- [x] Phase E: Decisions, Changelog, Known Issues, History
- [x] Dependabot und npm audit in CI
- [x] Phase J: Konnektor-Interface und GitHub-Konnektor
- [x] Architektur-Karte auf der Projekt-Übersicht (Automatik + Manifest + manuell)
- [x] Import bestehender Projektdaten per Knopf (Workspaces → Importieren)
- [x] Coding-Regeln für Claude Code (`.claude/rules/devdeck.md`) per Sync
- [x] Server-Update per Knopfdruck (System-Seite)
- [x] Alle Agents beim Server-Update mit aktualisieren
- [x] Automatisches nächtliches Update (optional)
- [x] Auto-Merge für Pull Requests
- [x] Deploy pro Workspace (systemd-Benutzerdienste neu starten, Gesundheitsprüfung, Rücknahme)
- [x] Coding Sessions aus Claude Code automatisch erfassen (Transcript-Scanner im Agent)
- [x] Architektur-Karte: Live-Daten – Supabase (Status/Größe/Region), Vercel (Deployments/Domains)
- [x] Projektbezogene Backups (Supabase DB/Storage, PostgreSQL, SQLite, Ordner) mit Zeitplan, Aufbewahrung, Backup-Log und geschütztem Restore
- [x] Konnektor Supabase (nur lesend)
- [x] Konnektor Vercel (nur lesend)
- [x] Apps-Tab mit Versionen aus App Store und Google Play (automatischer Abgleich)
- [x] „Ausrollen“: Push, Pull Request, Merge und Deploy mit einem Knopf
- [x] Alarme per Telegram und E-Mail, Server-Wächter auf einer zweiten Maschine
- [x] Server-Update mit Probestart und automatischer Rückkehr zum alten Code
- [x] Claude-Code-Hooks (SessionStart/SessionEnd) für Live-Status laufender Sessions
- [x] Agent als installierbares Paket (Setup.exe für Windows, .pkg für macOS)
- [x] Tests auf Windows und im echten Browser in der CI

## Offen

- [ ] HTTPS und stärkere Anmeldung (zweiter Faktor) (P1)
- [ ] Backup-Absicherung: regelmäßiger Restore-Test durch einen Menschen mit Protokoll (P1)
- [ ] Konnektor Brevo (P2)
- [ ] Konnektor GitLab (P3)
- [ ] Konnektor IONOS, auch als Live-Daten in der Architektur-Karte (P3)
- [ ] Phase 9: Optionale DevDeck AI – muss mit AI = disabled voll funktionieren (P4)
