# Rex vNext Development Justfile

set dotenv-load := true

# List available recipes
default:
    @just --list

# Directories
log_dir := env_var_or_default("REX_LOG_DIR", "~/.rex/logs")
state_dir := env_var_or_default("REX_STATE_DIR", "~/.rex/state")

# Default tokens/ports (override via .env or environment)
token := env_var_or_default("REX_TOKEN", "dev")
cp_port := env_var_or_default("REX_CP_PORT", "7420")
cp_host := env_var_or_default("REX_CP_HOST", "127.0.0.1")
gateway_id := env_var_or_default("REX_GATEWAY_ID", "discord-main")
use_blockquotes := env_var_or_default("REX_DISCORD_USE_BLOCKQUOTES", "1")
spaces_api_port := env_var_or_default("SPACES_API_PORT", "7421")
spaces_ui_port := env_var_or_default("SPACES_UI_PORT", "5174")

# ─────────────────────────────────────────────────────────────
# Build & Development
# ─────────────────────────────────────────────────────────────

# Build all packages
build:
    npm run build

# Watch mode (typescript only)
watch:
    npm run build -- --watch

# Lint with biome
lint:
    npm run lint

# Fix lint issues
lint-fix:
    npm run lint:fix

# Type check
typecheck:
    npm run typecheck

# Run tests
test:
    npm run test

# ─────────────────────────────────────────────────────────────
# Infrastructure Management
# ─────────────────────────────────────────────────────────────

# Ensure log directory exists
[private]
ensure-logs:
    mkdir -p {{log_dir}}

# Start Control Plane in tmux session with logging
start-cp: ensure-logs build
    #!/usr/bin/env bash
    if tmux has-session -t rex-cp 2>/dev/null; then
        echo "rex-cp already running"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s rex-cp \
        "REX_TOKEN={{token}} REX_CP_PORT={{cp_port}} REX_CP_HOST={{cp_host}} \
         npm run start:cp 2>&1 | tee -a {{log_dir}}/cp.log"
    echo "Started rex-cp (logging to {{log_dir}}/cp.log)"

# Start Discord Gateway in tmux session with logging
# Discord token is read from Consul at cfg/dev/_global/discord/token
start-gateway: ensure-logs build
    #!/usr/bin/env bash
    if tmux has-session -t rex-gateway 2>/dev/null; then
        echo "rex-gateway already running"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s rex-gateway \
        "REX_TOKEN={{token}} REX_GATEWAY_ID={{gateway_id}} \
         REX_CP_WS_URL=ws://{{cp_host}}:{{cp_port}}/ws \
         REX_DISCORD_USE_BLOCKQUOTES={{use_blockquotes}} \
         npm run start:discord 2>&1 | tee -a {{log_dir}}/gateway.log"
    echo "Started rex-gateway (logging to {{log_dir}}/gateway.log)"

# Start Admin UI in tmux session (Vite dev server)
start-admin: ensure-logs
    #!/usr/bin/env bash
    if tmux has-session -t rex-admin 2>/dev/null; then
        echo "rex-admin already running"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s rex-admin \
        "npm run dev --workspace=@rex/admin-ui 2>&1 | tee -a {{log_dir}}/admin.log"
    echo "Started rex-admin on http://localhost:5173 (logging to {{log_dir}}/admin.log)"

# Start Spaces API in tmux session
start-spaces-api: ensure-logs build
    #!/usr/bin/env bash
    if tmux has-session -t rex-spaces-api 2>/dev/null; then
        echo "rex-spaces-api already running"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s rex-spaces-api \
        "REX_TOKEN={{token}} SPACES_API_PORT={{spaces_api_port}} \
         npm run start:spaces-api 2>&1 | tee -a {{log_dir}}/spaces-api.log"
    echo \"Started spaces-api on http://{{cp_host}}:{{spaces_api_port}} (logging to {{log_dir}}/spaces-api.log)\"

# Start Spaces UI in tmux session (Vite dev server)
start-spaces-ui: ensure-logs
    #!/usr/bin/env bash
    if tmux has-session -t rex-spaces-ui 2>/dev/null; then
        echo \"rex-spaces-ui already running\"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s rex-spaces-ui \
        \"SPACES_UI_PORT={{spaces_ui_port}} npm run start:spaces-ui 2>&1 | tee -a {{log_dir}}/spaces-ui.log\"
    echo \"Started spaces-ui on http://localhost:{{spaces_ui_port}} (logging to {{log_dir}}/spaces-ui.log)\"

# Start Spaces API + UI
start-spaces: start-spaces-api start-spaces-ui
    @echo \"Spaces UI stack up\"

# Start all infrastructure (CP + Gateway + Admin UI)
up: start-cp start-gateway start-admin
    @echo "Infrastructure up"

# Stop Control Plane
stop-cp:
    #!/usr/bin/env bash
    if tmux has-session -t rex-cp 2>/dev/null; then
        tmux kill-session -t rex-cp
        echo "Stopped rex-cp"
    else
        echo "rex-cp not running"
    fi

# Stop Discord Gateway
stop-gateway:
    #!/usr/bin/env bash
    if tmux has-session -t rex-gateway 2>/dev/null; then
        tmux kill-session -t rex-gateway
        echo "Stopped rex-gateway"
    else
        echo "rex-gateway not running"
    fi

# Stop Admin UI
stop-admin:
    #!/usr/bin/env bash
    if tmux has-session -t rex-admin 2>/dev/null; then
        tmux kill-session -t rex-admin
        echo "Stopped rex-admin"
    else
        echo "rex-admin not running"
    fi

# Stop Spaces API
stop-spaces-api:
    #!/usr/bin/env bash
    if tmux has-session -t rex-spaces-api 2>/dev/null; then
        tmux kill-session -t rex-spaces-api
        echo \"Stopped rex-spaces-api\"
    else
        echo \"rex-spaces-api not running\"
    fi

# Stop Spaces UI
stop-spaces-ui:
    #!/usr/bin/env bash
    if tmux has-session -t rex-spaces-ui 2>/dev/null; then
        tmux kill-session -t rex-spaces-ui
        echo \"Stopped rex-spaces-ui\"
    else
        echo \"rex-spaces-ui not running\"
    fi

# Stop all infrastructure
down: stop-spaces-ui stop-spaces-api stop-admin stop-gateway stop-cp
    @echo "Infrastructure down"

# Restart all infrastructure
restart: down up

# ─────────────────────────────────────────────────────────────
# Monitoring & Debugging
# ─────────────────────────────────────────────────────────────

# Show status of all rex services
status:
    #!/usr/bin/env bash
    echo "=== tmux sessions ==="
    tmux list-sessions 2>/dev/null | grep -E '^rex-' || echo "No rex sessions"
    echo ""
    echo "=== CP health ==="
    curl -s http://{{cp_host}}:{{cp_port}}/health 2>/dev/null || echo "CP not responding"
    echo ""
    echo "=== Admin UI ==="
    curl -s http://localhost:5173 >/dev/null 2>&1 && echo "Admin UI: http://localhost:5173 ✓" || echo "Admin UI not responding"
    echo ""
    echo "=== Spaces UI ==="
    curl -s http://localhost:{{spaces_ui_port}} >/dev/null 2>&1 && echo "Spaces UI: http://localhost:{{spaces_ui_port}} ✓" || echo "Spaces UI not responding"
    echo ""
    echo "=== Spaces API ==="
    curl -s http://{{cp_host}}:{{spaces_api_port}}/health >/dev/null 2>&1 && echo "Spaces API: http://{{cp_host}}:{{spaces_api_port}} ✓" || echo "Spaces API not responding"
    echo ""
    echo "=== Active runs ==="
    curl -s -H "X-Rex-Token: {{token}}" http://{{cp_host}}:{{cp_port}}/admin/status 2>/dev/null | jq . || echo "Could not fetch status"

# Tail all logs with a human-readable viewer (Ctrl+C to exit)
# Args (optional): n=<lines> component=<substr> space=<id> run=<id> event=<substr> level=debug|info|warn|error
watch-logs n="200" component="" space="" run="" event="" level="":
    #!/usr/bin/env bash
    set -euo pipefail

    LOG_DIR={{log_dir}}
    if [ ! -d "$LOG_DIR" ]; then
        echo "No log dir: $LOG_DIR"
        exit 1
    fi

    files=()
    while IFS= read -r -d '' f; do
        files+=("$f")
    done < <(find "$LOG_DIR" -type f \( -name '*.log' -o -name '*.jsonl' \) -print0 2>/dev/null)

    if [ "${#files[@]}" -eq 0 ]; then
        echo "No logs found under $LOG_DIR"
        exit 1
    fi

    export REX_WATCH_COMPONENT="{{component}}"
    export REX_WATCH_SPACE="{{space}}"
    export REX_WATCH_RUN="{{run}}"
    export REX_WATCH_EVENT="{{event}}"
    export REX_WATCH_LEVEL="{{level}}"

    tail -n {{n}} -F "${files[@]}" | node scripts/rex-log-viewer.js

# Tail all logs (raw)
watch-logs-raw:
    #!/usr/bin/env bash
    set -euo pipefail
    LOG_DIR={{log_dir}}
    files=()
    while IFS= read -r -d '' f; do
        files+=("$f")
    done < <(find "$LOG_DIR" -type f \( -name '*.log' -o -name '*.jsonl' \) -print0 2>/dev/null)
    if [ "${#files[@]}" -eq 0 ]; then
        echo "No logs found under $LOG_DIR"
        exit 1
    fi
    tail -n 200 -F "${files[@]}"

# Tail CP log only
watch-cp:
    tail -F {{log_dir}}/cp.log

# Tail Gateway log only
watch-gateway:
    tail -F {{log_dir}}/gateway.log

# Tail Admin UI log only
watch-admin:
    tail -F {{log_dir}}/admin.log

# Tail hooks with minimal output (timestamp + hook + tool)
watch-hooks:
    #!/usr/bin/env bash
    set -euo pipefail
    log_dir="{{log_dir}}"
    log_dir="${log_dir/#~/$HOME}"
    while true; do
        date="$(date -u +%F)"
        file="${log_dir}/hooks-bin/${date}.jsonl"
        tail -F "$file" | jq -r '[ ((.ts / 1000 | floor) | todateiso8601), .trace.hookEventName, (.data.toolName // "") ] | join(" ")' &
        pid=$!
        while [ "$(date -u +%F)" = "$date" ]; do
            sleep 1
        done
        kill "$pid" 2>/dev/null || true
    done

# Tail hooks log with full JSON pretty printing
watch-hooks-pretty:
    #!/usr/bin/env bash
    set -euo pipefail
    log_dir="{{log_dir}}"
    log_dir="${log_dir/#~/$HOME}"
    while true; do
        date="$(date -u +%F)"
        file="${log_dir}/hooks-bin/${date}.jsonl"
        tail -F "$file" | jq -C . &
        pid=$!
        while [ "$(date -u +%F)" = "$date" ]; do
            sleep 1
        done
        kill "$pid" 2>/dev/null || true
    done

# View recent ledger events
ledger count="50":
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/ledger?tail={{count}}" | jq .

# Dump ledger to file
ledger-dump:
    curl -s -X POST -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/ledger/dump" | jq .

# ─────────────────────────────────────────────────────────────
# Recording & Playback (hooks)
# ─────────────────────────────────────────────────────────────

# List recordings
recordings:
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/recordings" | jq .

# Start recording hooks for a space (usage: just record-start myspace "ui-pass-1")
record-start space name:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"spaceId\": \"{{space}}\", \"name\": \"{{name}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/debug/recordings/start" | jq .

# Stop recording hooks for a space (usage: just record-stop myspace)
record-stop space:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"spaceId\": \"{{space}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/debug/recordings/stop" | jq .

# Switch a space to playback backend (replays next recorded segment per prompt)
# usage: just playback myspace <recordingId> speed=4 max_delay=1500 loop=0
playback space recording speed="4" max_delay="1500" loop="0":
    #!/usr/bin/env bash
    set -euo pipefail

    space_cfg=$(curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/spaces" | \
        jq -c '.[] | select(.spaceId == "{{space}}")')
    if [ -z "$space_cfg" ]; then
        echo "Unknown space: {{space}}"
        exit 1
    fi

    body=$(echo "$space_cfg" | jq -c \
        --arg rid "{{recording}}" \
        --argjson speed {{speed}} \
        --argjson maxDelay {{max_delay}} \
        --argjson loop {{loop}} \
        '{
            spaceId,
            rootDir,
            permissionPolicy,
            sessionBackend: {
                kind: "playback",
                recordingId: $rid,
                speed: $speed,
                maxDelayMs: $maxDelay,
                loop: ($loop == 1)
            }
        }')

    echo "$body" | curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d @- "http://{{cp_host}}:{{cp_port}}/admin/spaces" | jq .

# Run terminal gateway for a space in a clean tmux session (usage: just terminal myspace)
terminal space:
    #!/usr/bin/env bash
    tmux new-session -s "rex-term-{{space}}" \
        "REX_TOKEN={{token}} REX_CP_WS_URL=ws://{{cp_host}}:{{cp_port}}/ws node packages/gateway-terminal/dist/index.js --space {{space}}" \; \
        set-option status off

# Run text-viewer for a space (usage: just viewer myspace)
# With prompt: just viewer myspace "what is 2+2"
# Multiple viewers can subscribe to the same session simultaneously
viewer space prompt='':
    #!/usr/bin/env bash
    set -euo pipefail
    args=(
        --space "{{space}}"
        --ws "ws://{{cp_host}}:{{cp_port}}/ws"
        --replay-last-run
        --interactive
    )
    if [[ -n "{{prompt}}" ]]; then
        args+=(--prompt "{{prompt}}")
    fi
    REX_TOKEN={{token}} node packages/text-viewer/dist/index.js "${args[@]}"

# Attach to CP tmux session
attach-cp:
    tmux attach -t rex-cp

# Attach to Gateway tmux session
attach-gateway:
    tmux attach -t rex-gateway

# Attach to Admin UI tmux session
attach-admin:
    tmux attach -t rex-admin

# ─────────────────────────────────────────────────────────────
# Space & Binding Management (via CLI)
# ─────────────────────────────────────────────────────────────

# List spaces and sessions
spaces:
    #!/usr/bin/env bash
    echo "=== Spaces ==="
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/spaces" | jq .
    echo ""
    echo "=== Sessions ==="
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/sessions" | jq .

# List sessions only
sessions:
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/sessions" | jq .

# List bindings
bindings:
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | jq .

# Remove a space (usage: just remove-space spaceId)
remove-space id:
    curl -s -X DELETE -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/spaces/{{id}}" && echo "Removed space: {{id}}"

# Remove a binding (usage: just remove-binding bindingId)
remove-binding id:
    curl -s -X DELETE -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings/{{id}}" && echo "Removed binding: {{id}}"

# Quick health check
health:
    @curl -sf http://{{cp_host}}:{{cp_port}}/health | jq -r '"CP: " + (if .ok then "✓" else "✗" end)'

# Show space<->channel mappings in a friendly format
mappings:
    #!/usr/bin/env bash
    curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | \
        jq -r '.[] | "\(.spaceId) → \(.conversation.channelId)"'

# Add a space (usage: just add-space /path/to/space myspaceid)
add-space path id:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"rootDir\": \"{{path}}\", \"spaceId\": \"{{id}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/admin/spaces" | jq .

# Materialize space code to <rootDir>/materialized (usage: just unpack myspace)
unpack space:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{}" \
        "http://{{cp_host}}:{{cp_port}}/admin/spaces/{{space}}/materialize" | jq .

# Sync materialized changes back into space code (usage: just pack myspace)
pack space:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{}" \
        "http://{{cp_host}}:{{cp_port}}/admin/spaces/{{space}}/dematerialize" | jq .

# Bind Discord channel to space (usage: just bind-discord guildId channelId spaceId)
bind-discord guild channel space:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-Rex-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"binding\": {\"gatewayId\": \"{{gateway_id}}\", \"spaceId\": \"{{space}}\", \"conversation\": {\"kind\": \"discord\", \"workspaceId\": \"{{guild}}\", \"channelId\": \"{{channel}}\"}}}" \
        "http://{{cp_host}}:{{cp_port}}/admin/bindings" | jq .

# Send a message to a space's bound Discord channel via virtu bot (usage: just send spaceId "message")
# This sends through Discord properly, triggering the full message flow
send space message:
    #!/usr/bin/env bash
    channel=$(curl -s -H "X-Rex-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | \
        jq -r '.[] | select(.spaceId == "{{space}}") | .conversation.channelId' | head -1)
    if [ -z "$channel" ] || [ "$channel" = "null" ]; then
        echo "No binding found for space: {{space}}"
        exit 1
    fi
    echo "Sending to channel $channel via virtu bot..."
    ./scripts/virtu-send.sh --channel "$channel" "{{message}}"

# ─────────────────────────────────────────────────────────────
# Testing
# ─────────────────────────────────────────────────────────────

# Run local render test (no infra needed, just validates splitting)
test-render-local transcript="tests/fixtures/transcript-with-code.jsonl":
    npx tsx tests/test-render-local.ts {{transcript}}

# Run full E2E Discord render test (requires CP + gateway running)
# Usage: just test-e2e-discord <gateway-id> <channel-id> [transcript]
# Find gateway-id and channel-id with: just bindings
test-e2e-discord gateway channel transcript="tests/fixtures/transcript-with-code.jsonl":
    npx tsx tests/e2e-discord-full.ts {{gateway}} {{channel}} {{transcript}}

# Run E2E mock test (starts own CP, uses mock gateway)
test-e2e-mock:
    npx tsx tests/e2e-render.ts

# ─────────────────────────────────────────────────────────────
# Cleanup
# ─────────────────────────────────────────────────────────────

# Clear all logs
clear-logs:
    rm -f {{log_dir}}/*.log
    @echo "Cleared logs in {{log_dir}}"

# Kill any process on CP port (emergency cleanup)
kill-port:
    lsof -ti:{{cp_port}} | xargs kill -9 2>/dev/null || echo "Nothing on port {{cp_port}}"
