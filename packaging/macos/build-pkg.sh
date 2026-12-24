#!/bin/bash
# .pkg für einen Prozessortyp: build-pkg.sh <arm64|x64> <Version> <Ordner von build.mjs>
set -euo pipefail
ARCH="$1"; VERSION="$2"; OUT="$(cd "$3" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
HOST="$ARCH"; [ "$ARCH" = x64 ] && HOST=x86_64
chmod +x "$HERE/scripts/"*
WORK="$(mktemp -d)"
pkgbuild --root "$OUT/stage-darwin-$ARCH" --identifier de.devdeck.agent.pkg --version "$VERSION" \
  --install-location Library/DevDeckAgent --scripts "$HERE/scripts" "$WORK/agent.pkg"
cat > "$WORK/distribution.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>DevDeck Agent</title>
  <options customize="never" require-scripts="false" hostArchitectures="$HOST"/>
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
  <volume-check><allowed-os-versions><os-version min="13.5"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="agent"/></choices-outline>
  <choice id="agent" title="DevDeck Agent"><pkg-ref id="de.devdeck.agent.pkg"/></choice>
  <pkg-ref id="de.devdeck.agent.pkg" version="$VERSION">agent.pkg</pkg-ref>
</installer-gui-script>
XML
productbuild --distribution "$WORK/distribution.xml" --package-path "$WORK" "$OUT/DevDeck-Agent-macOS-$ARCH.pkg"
rm -rf "$WORK"
