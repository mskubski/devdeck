#!/bin/bash
# DevDeck Agent entfernen. Konfiguration (~/.devdeck) und Projekte bleiben erhalten.
ROOT="$HOME/Library/DevDeckAgent"
[ -x "$ROOT/node" ] || { echo "Nicht installiert: $ROOT"; exit 1; }
"$ROOT/node" "$ROOT/packages/agent/dist/index.js" stop || exit 1
"$ROOT/node" "$ROOT/packages/agent/dist/index.js" autostart off
rm -rf "$ROOT"
pkgutil --volume "$HOME" --forget de.devdeck.agent.pkg >/dev/null 2>&1
echo "DevDeck Agent entfernt."
