#!/bin/bash
# DevDeck Agent einrichten: fragt Einrichtungscode, Name und Projektordner ab. Kann jederzeit per Doppelklick erneut gestartet werden.
ROOT="$(cd "$(dirname "$0")" && pwd)"
ask() { osascript - "$1" "$2" <<'OSA'
on run argv
  return text returned of (display dialog (item 1 of argv) default answer (item 2 of argv) with title "DevDeck Agent" buttons {"Abbrechen", "Weiter"} default button "Weiter" cancel button "Abbrechen")
end run
OSA
}
say() { osascript - "$1" >/dev/null <<'OSA'
on run argv
  display dialog (item 1 of argv) with title "DevDeck Agent" buttons {"OK"} default button "OK"
end run
OSA
}
CODE="$(ask 'Einrichtungscode aus DevDeck (Maschinen → Maschine hinzufügen):' '')" || exit 0
NAME="$(ask 'Name dieses Rechners in DevDeck:' "$(scutil --get ComputerName 2>/dev/null || hostname)")" || exit 0
WORKSPACE="$(ask 'Ordner für Projekte (Workspace-Root):' "$HOME/Development")" || exit 0
umask 077
ANSWERS="$(mktemp -t devdeck)"
printf 'code=%s\nname=%s\nworkspace=%s\nautostart=1\n' "$CODE" "$NAME" "$WORKSPACE" > "$ANSWERS"
"$ROOT/node" "$ROOT/packages/agent/dist/index.js" setup --answers "$ANSWERS" >/dev/null 2>&1
say "$(cat "$ANSWERS.result" 2>/dev/null || echo 'Die Einrichtung ist fehlgeschlagen.')"
rm -f "$ANSWERS" "$ANSWERS.result"
