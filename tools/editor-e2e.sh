#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0

# Drives the editor through the debug API (service must run with OGRAF_DEBUG=1).
# usage: tools/editor-e2e.sh <configDir> <cardIndex> <field0> <field1> [outPrefix]
# Creates a draft job, opens it via a second `edit` launch, picks a graphic, fills two fields,
# screenshots, saves & renders, screenshots again.
set -euo pipefail
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; } # Git Bash -> Windows node
CFG_DIR=$(winpath "$1"); CARD=$2; F0=$3; F1=$4; OUT=$(winpath "${5:-$1/e2e}")
ROOT=$(winpath "$(cd "$(dirname "$0")/.." && pwd)")
INFO="$CFG_DIR/service.json"
jget() { node -e "process.stdout.write(String(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))[process.argv[2]]))" "$INFO" "$1"; }
for i in $(seq 1 60); do [ -f "$INFO" ] && curl -sf "$(jget url)/api/health" >/dev/null && break; sleep 0.5; done
B=$(jget url); T=$(jget token)

JOB=$(curl -s -H "X-Ograf-Token: $T" -H 'Content-Type: application/json' -d '{"format":"1080i50","durationFrames":200}' "$B/api/jobs?jobs=jobs" | node -p "JSON.parse(require('fs').readFileSync(0)).job.jobId")
echo "job $JOB"
OGRAF_NLE_CONFIG="$CFG_DIR/config.json" OGRAF_NLE_MACHINE_CONFIG="$CFG_DIR/no-machine-config.json" node "$ROOT/apps/renderer/bin/ograf-render.js" edit --jobs jobs --job "$JOB" --duration 250 --format 1080i50 --keep-open >/dev/null

ev() { node -e "process.stdout.write(JSON.stringify({js:process.argv[1]}))" "$1" | curl -s -X POST -H "X-Ograf-Token: $T" -H 'Content-Type: application/json' --data-binary @- "$B/api/debug/editor-eval?job=$JOB" | node -p "JSON.parse(require('fs').readFileSync(0)).result"; }
shot() { curl -s -H "X-Ograf-Token: $T" "$B/api/debug/editor-screenshot?job=$JOB" | node -e "const o=JSON.parse(require('fs').readFileSync(0));require('fs').writeFileSync(process.argv[1],Buffer.from(o.png,'base64'))" "$1"; echo "screenshot $1"; }
waitfor() { for i in $(seq 1 ${2:-60}); do [ "$(ev "$1" 2>/dev/null || true)" = "true" ] && return 0; sleep 0.5; done; echo "timeout waiting for: $1" >&2; return 1; }

waitfor "document.querySelectorAll('.card').length > $CARD"
ev "document.querySelectorAll('.card')[$CARD].click(), true" >/dev/null
waitfor "!!document.querySelector('iframe.active')"
ev "(async()=>{const i=document.querySelectorAll('#form input');i[0].value=$(node -p "JSON.stringify(process.argv[1])" "$F0");i[0].dispatchEvent(new Event('input'));i[1].value=$(node -p "JSON.stringify(process.argv[1])" "$F1");i[1].dispatchEvent(new Event('input'));await new Promise(r=>setTimeout(r,2500));const s=document.getElementById('scrub');s.value='240';s.dispatchEvent(new Event('input'));if(!document.getElementById('safeToggle').checked)document.getElementById('safeToggle').click();await new Promise(r=>setTimeout(r,600));return document.getElementById('tc').textContent+' | '+document.getElementById('status').textContent})()"
echo "iframe color-scheme: $(ev "getComputedStyle(document.querySelector('iframe.active')).colorScheme")"
shot "$OUT-edit.png"
ev "document.getElementById('save').click(), true" >/dev/null
waitfor "/Rendered|reused|Failed/.test(document.getElementById('status').textContent)" 240
echo "status: $(ev "document.getElementById('status').textContent")"
shot "$OUT-rendered.png"
echo "$JOB" > "$OUT-job.txt"
