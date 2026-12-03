#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0

# Captures the editor walkthrough screenshots (service must run with OGRAF_DEBUG=1).
# usage: tools/walkthrough.sh <configDir> <outDir>
set -euo pipefail
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
CFG_DIR=$(winpath "$1"); OUT=$(winpath "$2"); mkdir -p "$2"
ROOT=$(winpath "$(cd "$(dirname "$0")/.." && pwd)")
INFO="$CFG_DIR/service.json"
jget() { node -e "process.stdout.write(String(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))[process.argv[2]]))" "$INFO" "$1"; }
for i in $(seq 1 60); do [ -f "$INFO" ] && curl -sf "$(jget url)/api/health" >/dev/null && break; sleep 0.5; done
B=$(jget url); T=$(jget token)

# What the NLE plugin does when the effect/clip is added: create a draft job, open the editor with the clip length.
JOB=$(curl -s -H "X-Ograf-Token: $T" -H 'Content-Type: application/json' -d '{"format":"1080i50","durationFrames":250}' "$B/api/jobs?jobs=jobs" | node -p "JSON.parse(require('fs').readFileSync(0)).job.jobId")
OGRAF_NLE_CONFIG="$CFG_DIR/config.json" OGRAF_NLE_MACHINE_CONFIG="$CFG_DIR/no-machine-config.json" node "$ROOT/apps/renderer/bin/ograf-render.js" edit --jobs jobs --job "$JOB" --duration 250 --format 1080i50 --keep-open >/dev/null

ev() { node -e "process.stdout.write(JSON.stringify({js:process.argv[1]}))" "$1" | curl -s -X POST -H "X-Ograf-Token: $T" -H 'Content-Type: application/json' --data-binary @- "$B/api/debug/editor-eval?job=$JOB" | node -p "JSON.parse(require('fs').readFileSync(0)).result"; }
shot() { curl -s -H "X-Ograf-Token: $T" "$B/api/debug/editor-screenshot?job=$JOB" | node -e "const o=JSON.parse(require('fs').readFileSync(0));require('fs').writeFileSync(process.argv[1],Buffer.from(o.png,'base64'))" "$OUT/$1"; echo "shot $1"; }
waitfor() { for i in $(seq 1 ${2:-60}); do [ "$(ev "$1" 2>/dev/null || true)" = "true" ] && return 0; sleep 0.5; done; echo "timeout: $1" >&2; return 1; }
sleepms() { ev "new Promise(r=>setTimeout(()=>r(true),$1))" >/dev/null; }
typeinto() { ev "(()=>{const i=document.querySelectorAll('#form input')[$1];i.focus();i.value=$(node -p 'JSON.stringify(process.argv[1])' "$2");i.dispatchEvent(new Event('input'));return true})()" >/dev/null; }
scrub() { ev "(()=>{const s=document.getElementById('scrub');s.value=String($1);s.dispatchEvent(new Event('input'));document.activeElement?.blur();return true})()" >/dev/null; }

# 1. Picker
waitfor "document.querySelectorAll('.card').length >= 2"
sleepms 800
shot 1-picker.png

# 2. Template chosen, defaults shown, scrubbed into the hold
ev "document.querySelectorAll('.card')[0].click(), true" >/dev/null
waitfor "!!document.querySelector('iframe.active')"
scrub 200; sleepms 900
shot 2-template.png

# 3. Fields filled in
typeinto 0 "Anna Virtanen"; typeinto 1 "Reporter, Helsinki"
sleepms 1500; scrub 200; sleepms 700
shot 3-fields.png

# 4. Duration shortened to 6 s, scrubbed into the out-animation
ev "(()=>{const d=document.getElementById('duration');d.value='150';d.dispatchEvent(new Event('change'));return true})()" >/dev/null
sleepms 1500
waitfor "document.getElementById('scrub').max === '299'"
scrub 268; sleepms 900
shot 4-duration.png

# 5. Save & Render: mid-render and finished
ev "document.getElementById('save').click(), true" >/dev/null
waitfor "/Rendering… [1-9]\\d{1,2}\\//.test(document.getElementById('status').textContent)" 60
sleepms 1200
shot 5-rendering.png
waitfor "/Rendered|reused/.test(document.getElementById('status').textContent)" 240
scrub 120; sleepms 700
shot 6-done.png

echo "$JOB" > "$OUT/job.txt"
