# Control Plane Development Justfile

set dotenv-load := true

# List available recipes
default:
    @just --list

# Directories
log_dir := env_var_or_default("CP_LOG_DIR", "~/.control-plane/logs")
state_dir := env_var_or_default("CP_STATE_DIR", "~/.control-plane/state")
wrkq_db := env_var_or_default("CP_WRKQ_DB_PATH", "~/.control-plane/projects-wrkq.db")

# Default tokens/ports (override via .env or environment)
token := env_var_or_default("CP_TOKEN", "dev")
cp_port := env_var_or_default("CP_PORT", "7420")
cp_host := env_var_or_default("CP_HOST", "127.0.0.1")
gateway_id := env_var_or_default("CP_GATEWAY_ID", "discord-main")
use_blockquotes := env_var_or_default("CP_DISCORD_USE_BLOCKQUOTES", "1")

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
        "CP_TOKEN={{token}} CP_PORT={{cp_port}} CP_HOST={{cp_host}} \
         npm run start:cp 2>&1 | tee -a {{log_dir}}/cp.log"
    echo "Started rex-cp on http://{{cp_host}}:{{cp_port}} (logging to {{log_dir}}/cp.log)"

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
        "CP_TOKEN={{token}} CP_GATEWAY_ID={{gateway_id}} \
         CP_WS_URL=ws://{{cp_host}}:{{cp_port}}/ws \
         CP_DISCORD_USE_BLOCKQUOTES={{use_blockquotes}} \
         npm run start:discord 2>&1 | tee -a {{log_dir}}/gateway.log"
    echo "Started rex-gateway connected to ws://{{cp_host}}:{{cp_port}}/ws (logging to {{log_dir}}/gateway.log)"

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

# Stop all infrastructure
down: stop-admin stop-gateway stop-cp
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
    echo "=== Active runs ==="
    curl -s -H "X-CP-Token: {{token}}" http://{{cp_host}}:{{cp_port}}/admin/status 2>/dev/null | jq . || echo "Could not fetch status"

# Tail all logs with a human-readable viewer (Ctrl+C to exit)
# Args (optional): n=<lines> component=<substr> project=<id> run=<id> event=<substr> level=debug|info|warn|error
watch-logs n="200" component="" project="" run="" event="" level="":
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

    export CP_WATCH_COMPONENT="{{component}}"
    export CP_WATCH_SPACE="{{project}}"
    export CP_WATCH_RUN="{{run}}"
    export CP_WATCH_EVENT="{{event}}"
    export CP_WATCH_LEVEL="{{level}}"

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
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/ledger?tail={{count}}" | jq .

# Dump ledger to file
ledger-dump:
    curl -s -X POST -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/ledger/dump" | jq .

# ─────────────────────────────────────────────────────────────
# Recording & Playback (hooks)
# ─────────────────────────────────────────────────────────────

# List recordings
recordings:
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/recordings" | jq .

# Start recording hooks for a project (usage: just record-start myproject "ui-pass-1")
record-start project name:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"spaceId\": \"{{project}}\", \"name\": \"{{name}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/debug/recordings/start" | jq .

# Stop recording hooks for a project (usage: just record-stop myproject)
record-stop project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"spaceId\": \"{{project}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/debug/recordings/stop" | jq .

# Switch a project to playback backend (replays next recorded segment per prompt)
# usage: just playback myproject <recordingId> speed=4 max_delay=1500 loop=0
playback project recording speed="4" max_delay="1500" loop="0":
    #!/usr/bin/env bash
    set -euo pipefail

    project_cfg=$(curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/projects" | \
        jq -c '.[] | select(.spaceId == "{{project}}")')
    if [ -z "$project_cfg" ]; then
        echo "Unknown project: {{project}}"
        exit 1
    fi

    body=$(echo "$project_cfg" | jq -c \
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

    echo "$body" | curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d @- "http://{{cp_host}}:{{cp_port}}/admin/projects" | jq .

# Run terminal gateway for a project in a clean tmux session (usage: just terminal myproject)
terminal project:
    #!/usr/bin/env bash
    tmux new-session -s "rex-term-{{project}}" \
        "CP_TOKEN={{token}} CP_WS_URL=ws://{{cp_host}}:{{cp_port}}/ws node packages/gateway-terminal/dist/index.js --space {{project}}" \; \
        set-option status off

# Run text-viewer for a project (usage: just viewer myproject)
# With prompt: just viewer myproject "what is 2+2"
# Multiple viewers can subscribe to the same session simultaneously
viewer project prompt='':
    #!/usr/bin/env bash
    set -euo pipefail
    args=(
        --space "{{project}}"
        --ws "ws://{{cp_host}}:{{cp_port}}/ws"
        --replay-last-run
        --interactive
    )
    if [[ -n "{{prompt}}" ]]; then
        args+=(--prompt "{{prompt}}")
    fi
    CP_TOKEN={{token}} node packages/text-viewer/dist/index.js "${args[@]}"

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
# Project & Binding Management (via CLI)
# ─────────────────────────────────────────────────────────────

# Backward-compatible aliases
alias spaces := projects
alias remove-space := remove-project
alias add-space := add-project

# List projects and sessions
projects:
    #!/usr/bin/env bash
    echo "=== Projects ==="
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/projects" | jq .
    echo ""
    echo "=== Sessions ==="
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/sessions" | jq .

# List sessions only
sessions:
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/sessions" | jq .

# List bindings
bindings:
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | jq .

# Remove a project (usage: just remove-project projectId)
remove-project id:
    curl -s -X DELETE -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/projects/{{id}}" && echo "Removed project: {{id}}"

# Remove a binding (usage: just remove-binding bindingId)
remove-binding id:
    curl -s -X DELETE -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings/{{id}}" && echo "Removed binding: {{id}}"

# Quick health check
health:
    @curl -sf http://{{cp_host}}:{{cp_port}}/health | jq -r '"CP: " + (if .ok then "✓" else "✗" end)'

# Show project<->channel mappings in a friendly format
mappings:
    #!/usr/bin/env bash
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | \
        jq -r '.[] | "\(.spaceId) → \(.conversation.channelId)"'

# Add a project (usage: just add-project /path/to/project myprojectid)
add-project path id:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"rootDir\": \"{{path}}\", \"spaceId\": \"{{id}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/admin/projects" | jq .

# Materialize project code to <rootDir>/materialized (usage: just unpack myproject)
unpack project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{}" \
        "http://{{cp_host}}:{{cp_port}}/admin/projects/{{project}}/materialize" | jq .

# Sync materialized changes back into project code (usage: just pack myproject)
pack project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{}" \
        "http://{{cp_host}}:{{cp_port}}/admin/projects/{{project}}/dematerialize" | jq .

# Bind Discord channel to project (usage: just bind-discord guildId channelId projectId)
bind-discord guild channel project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"binding\": {\"gatewayId\": \"{{gateway_id}}\", \"spaceId\": \"{{project}}\", \"conversation\": {\"kind\": \"discord\", \"workspaceId\": \"{{guild}}\", \"channelId\": \"{{channel}}\"}}}" \
        "http://{{cp_host}}:{{cp_port}}/admin/bindings" | jq .

# Enable WRKQ for a project (usage: just enable-wrkq myproject)
enable-wrkq project:
    #!/usr/bin/env bash
    set -euo pipefail
    project_cfg=$(curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/projects" | \
        jq -c '.[] | select(.spaceId == "{{project}}")')
    if [ -z "$project_cfg" ]; then
        echo "Unknown project: {{project}}"
        exit 1
    fi
    root_dir=$(echo "$project_cfg" | jq -r '.rootDir')
    body=$(echo "$project_cfg" | jq -c \
        --arg dbPath "{{wrkq_db}}" \
        '. + {wrkqEnabled: true, wrkqDbPath: $dbPath, wrkqDisplayName: .spaceId}')
    echo "$body" | curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d @- "http://{{cp_host}}:{{cp_port}}/admin/projects" | jq .

# Send a message to a project's bound Discord channel via virtu bot (usage: just send projectId "message")
# This sends through Discord properly, triggering the full message flow
send project message:
    #!/usr/bin/env bash
    channel=$(curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | \
        jq -r '.[] | select(.spaceId == "{{project}}") | .conversation.channelId' | head -1)
    if [ -z "$channel" ] || [ "$channel" = "null" ]; then
        echo "No binding found for project: {{project}}"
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
