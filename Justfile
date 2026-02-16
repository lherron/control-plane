# Control Plane Development Justfile

set dotenv-load := true
set dotenv-filename := ".env.local"

# List available recipes
default:
    @just --list

# Session prefix for tmux (set by stackctl via TOOL_STACK env var)
# Standalone: rex-cp, rex-gateway, rex-admin
# With stackctl: stack-dev-rex-cp, stack-stable-rex-cp, etc.
stack := env_var_or_default("TOOL_STACK", "")
session_prefix := if stack == "" { "" } else { "stack-" + stack + "-" }

# Directories
log_dir := env_var_or_default("CP_LOG_DIR", "~/.control-plane/dev/logs")
state_dir := env_var_or_default("CP_STATE_DIR", "~/.control-plane/dev/state")
wrkq_db := env_var_or_default("CP_WRKQ_DB_PATH", "~/.control-plane/projects-wrkq.db")
tmp_dir := env_var_or_default("CP_TMP_DIR", "/tmp")

# Default tokens/ports (override via .env.local or environment)
token := env_var_or_default("CP_TOKEN", "dev")
cp_port := env_var_or_default("CP_PORT", "18420")
cp_host := env_var_or_default("CP_HOST", "127.0.0.1")
admin_port := env_var_or_default("CP_ADMIN_PORT", env_var_or_default("REX_ADMIN_PORT", "18430"))
gateway_id := env_var_or_default("CP_GATEWAY_ID", "discord-main")
use_blockquotes := env_var_or_default("CP_DISCORD_USE_BLOCKQUOTES", "1")

# ─────────────────────────────────────────────────────────────
# Development
# ─────────────────────────────────────────────────────────────

# Install dependencies
[group('dev')]
install:
    mkdir -p {{tmp_dir}}/bun-cache
    TMPDIR={{tmp_dir}} BUN_TMPDIR={{tmp_dir}} BUN_INSTALL_CACHE_DIR={{tmp_dir}}/bun-cache bun install

# Install dependencies, forcing native module rebuilds
[group('dev')]
install-force:
    mkdir -p {{tmp_dir}}/bun-cache
    TMPDIR={{tmp_dir}} BUN_TMPDIR={{tmp_dir}} BUN_INSTALL_CACHE_DIR={{tmp_dir}}/bun-cache bun install --force

# Build all packages
[group('dev')]
build:
    @echo "NOTE: For git worktrees outside the main repo, fix spaces-* paths in package.json and packages/control-plane/package.json"
    bun run build

# Lint + typecheck
[group('dev')]
check:
    bun run lint && bun run typecheck

# Auto-fix lint issues
[group('dev')]
fix:
    bun run lint:fix

# Run tests
[group('dev')]
test:
    bun run test

# Run mirror e2e test (requires control plane running)
[group('dev')]
test-e2e-mirror:
    #!/usr/bin/env bash
    set -euo pipefail
    echo "Running mirror e2e test..."
    CP_URL="http://{{cp_host}}:{{cp_port}}" \
    CP_TOKEN={{token}} \
    npx tsx tests/e2e-mirror.ts

# ─────────────────────────────────────────────────────────────
# Infrastructure
# ─────────────────────────────────────────────────────────────

# Ensure log directory exists
[private]
ensure-logs:
    mkdir -p {{log_dir}}

# Start Control Plane in tmux session with logging
[group('infra')]
start-cp: ensure-logs build
    #!/usr/bin/env bash
    set -euo pipefail
    session="{{session_prefix}}rex-cp"
    if tmux has-session -t "$session" 2>/dev/null; then
        echo "$session already running"
        exit 0
    fi
    if lsof -nP -iTCP:{{cp_port}} -sTCP:LISTEN >/dev/null 2>&1; then
        echo "CP port {{cp_port}} is already in use; aborting"
        exit 1
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s "$session" \
        "set -a; [ -f .env.local ] && source .env.local; set +a; \
         CP_TOKEN={{token}} CP_PORT={{cp_port}} CP_HOST={{cp_host}} \
         bun run start:cp 2>&1 | tee -a {{log_dir}}/cp.log"
    for _ in {1..20}; do
        if lsof -nP -iTCP:{{cp_port}} -sTCP:LISTEN >/dev/null 2>&1; then
            echo "Started $session on http://{{cp_host}}:{{cp_port}} (logging to {{log_dir}}/cp.log)"
            exit 0
        fi
        sleep 0.25
    done
    echo "Failed to bind CP on {{cp_host}}:{{cp_port}}"
    tmux kill-session -t "$session" 2>/dev/null || true
    exit 1

# Start Discord Gateway in tmux session with logging
# Discord token is read from Consul at cfg/dev/_global/discord/token
[group('infra')]
start-gateway: ensure-logs build
    #!/usr/bin/env bash
    session="{{session_prefix}}rex-gateway"
    if tmux has-session -t "$session" 2>/dev/null; then
        echo "$session already running"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s "$session" \
        "CP_TOKEN={{token}} CP_GATEWAY_ID={{gateway_id}} \
         CP_WS_URL=ws://{{cp_host}}:{{cp_port}}/ws \
         CP_DISCORD_USE_BLOCKQUOTES={{use_blockquotes}} \
         bun run start:discord 2>&1 | tee -a {{log_dir}}/gateway.log"
    echo "Started $session connected to ws://{{cp_host}}:{{cp_port}}/ws (logging to {{log_dir}}/gateway.log)"

# Start Admin UI in tmux session (Vite dev server)
[group('infra')]
start-admin: ensure-logs
    #!/usr/bin/env bash
    session="{{session_prefix}}rex-admin"
    if tmux has-session -t "$session" 2>/dev/null; then
        echo "$session already running"
        exit 0
    fi
    mkdir -p {{log_dir}}
    tmux new-session -d -s "$session" \
        "bun run --filter @rex/admin-ui dev -- --host 0.0.0.0 --port {{admin_port}} --strictPort 2>&1 | tee -a {{log_dir}}/admin.log"
    echo "Started $session on http://localhost:{{admin_port}} (logging to {{log_dir}}/admin.log)"

# Start all infrastructure (CP + Gateway + Admin UI)
[group('infra')]
up: start-cp start-gateway start-admin
    @echo "Infrastructure up"

# Stop Control Plane
[group('infra')]
stop-cp:
    #!/usr/bin/env bash
    session="{{session_prefix}}rex-cp"
    if tmux has-session -t "$session" 2>/dev/null; then
        tmux kill-session -t "$session"
        echo "Stopped $session"
    else
        echo "$session not running"
    fi

# Stop Discord Gateway
[group('infra')]
stop-gateway:
    #!/usr/bin/env bash
    session="{{session_prefix}}rex-gateway"
    if tmux has-session -t "$session" 2>/dev/null; then
        tmux kill-session -t "$session"
        echo "Stopped $session"
    else
        echo "$session not running"
    fi

# Stop Admin UI
[group('infra')]
stop-admin:
    #!/usr/bin/env bash
    session="{{session_prefix}}rex-admin"
    if tmux has-session -t "$session" 2>/dev/null; then
        tmux kill-session -t "$session"
        echo "Stopped $session"
    else
        echo "$session not running"
    fi

# Start Chrome with CDP for browser automation
[group('infra')]
start-browser:
    @bash scripts/start-chrome-cdp.sh

# Stop dev browser (Chrome with CDP)
[group('infra')]
stop-browser:
    #!/usr/bin/env bash
    if pkill -9 -f "remote-debugging-port=9222" 2>/dev/null; then
        echo "Stopped dev-browser"
    else
        echo "dev-browser not running"
    fi

# Stop all infrastructure
[group('infra')]
down: stop-admin stop-gateway stop-cp
    @echo "Infrastructure down"

# Restart all infrastructure
[group('infra')]
restart: down up

# Show status of all rex services
[group('infra')]
status:
    #!/usr/bin/env bash
    echo "=== tmux sessions ==="
    prefix="{{session_prefix}}"
    if [ -n "$prefix" ]; then
        tmux list-sessions 2>/dev/null | grep -E "^${prefix}rex-" || echo "No $prefix rex sessions"
    else
        tmux list-sessions 2>/dev/null | grep -E '^rex-' || echo "No rex sessions"
    fi
    echo ""
    echo "=== CP health ==="
    curl -s http://{{cp_host}}:{{cp_port}}/health 2>/dev/null || echo "CP not responding"
    echo ""
    echo "=== Admin UI ==="
    curl -s http://localhost:{{admin_port}} >/dev/null 2>&1 && echo "Admin UI: http://localhost:{{admin_port}} ✓" || echo "Admin UI not responding"
    echo ""
    echo "=== Active runs ==="
    curl -s -H "X-CP-Token: {{token}}" http://{{cp_host}}:{{cp_port}}/admin/status 2>/dev/null | jq . || echo "Could not fetch status"

# Quick health check
[group('infra')]
health:
    @curl -sf http://{{cp_host}}:{{cp_port}}/health | jq -r '"CP: " + (if .ok then "✓" else "✗" end)'

# ─────────────────────────────────────────────────────────────
# Logs
# ─────────────────────────────────────────────────────────────

# Tail logs with human-readable viewer
# Args (optional):
#   n=<lines> component=<substr> project=<id> run=<id> event=<substr> level=debug|info|warn|error
#   hooks=latest|all|none (default: latest)
[group('logs')]
logs n="200" component="" project="" run="" event="" level="" hooks="latest":
    #!/usr/bin/env bash
    set -euo pipefail

    LOG_DIR={{log_dir}}
    if [ ! -d "$LOG_DIR" ]; then
        echo "No log dir: $LOG_DIR"
        exit 1
    fi

    files=()
    hooks_mode="{{hooks}}"
    case "$hooks_mode" in
        all)
            while IFS= read -r -d '' f; do
                files+=("$f")
            done < <(find "$LOG_DIR" -type f \( -name '*.log' -o -name '*.jsonl' \) -print0 2>/dev/null)
            ;;
        none)
            while IFS= read -r -d '' f; do
                files+=("$f")
            done < <(find "$LOG_DIR" -maxdepth 1 -type f -name '*.log' -print0 2>/dev/null)
            ;;
        *)
            while IFS= read -r -d '' f; do
                files+=("$f")
            done < <(find "$LOG_DIR" -maxdepth 1 -type f -name '*.log' -print0 2>/dev/null)
            if [ -d "$LOG_DIR/hooks-bin" ]; then
                latest_hook="$(ls -t "$LOG_DIR"/hooks-bin/*.jsonl 2>/dev/null | head -n 1 || true)"
                if [ -n "$latest_hook" ]; then
                    files+=("$latest_hook")
                fi
            fi
            ;;
    esac

    if [ "${#files[@]}" -eq 0 ]; then
        echo "No logs found under $LOG_DIR"
        exit 1
    fi

    n="{{n}}"
    component="{{component}}"
    project="{{project}}"
    run="{{run}}"
    event="{{event}}"
    level="{{level}}"

    # Back-compat: if the first arg isn't numeric, treat it as the event filter.
    if ! [[ "$n" =~ ^[0-9]+$ ]]; then
        if [ -z "$event" ]; then
            event="$n"
        fi
        n="200"
    fi
    if [[ "$event" == event=* ]]; then
        event="${event#event=}"
    fi

    export CP_WATCH_COMPONENT="$component"
    export CP_WATCH_PROJECT="$project"
    export CP_WATCH_RUN="$run"
    export CP_WATCH_EVENT="$event"
    export CP_WATCH_LEVEL="$level"

    tail -n "$n" -F "${files[@]}" | node scripts/rex-log-viewer.js

# Alias for log tailing (supports positional event filter)
# [group('logs')]
# watch-logs event="" n="200" component="" project="" run="" level="" hooks="latest":
#     just logs n={{n}} component={{component}} project={{project}} run={{run}} event={{event}} level={{level}} hooks={{hooks}}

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
    export CP_WATCH_PROJECT="{{project}}"
    export CP_WATCH_RUN="{{run}}"
    export CP_WATCH_EVENT="{{event}}"
    export CP_WATCH_LEVEL="{{level}}"

    tail -n {{n}} -F "${files[@]}" | node scripts/rex-log-viewer.js


# Tail all logs (raw)
[group('logs')]
logs-raw:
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

# Tail hooks with minimal output (timestamp + hook + tool)
[group('logs')]
hooks:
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
[group('logs')]
hooks-pretty:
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
[group('logs')]
ledger count="50":
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/ledger?tail={{count}}" | jq .

# Dump ledger to file
[group('logs')]
ledger-dump:
    curl -s -X POST -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/ledger/dump" | jq .

# Clear all logs
[group('logs')]
clear-logs:
    rm -f {{log_dir}}/*.log
    @echo "Cleared logs in {{log_dir}}"

# ─────────────────────────────────────────────────────────────
# Projects
# ─────────────────────────────────────────────────────────────

# Backward-compatible aliases
alias spaces := projects
alias remove-space := remove-project
alias add-space := add-project

# List projects and sessions
[group('projects')]
projects:
    #!/usr/bin/env bash
    echo "=== Projects ==="
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/projects" | jq .
    echo ""
    echo "=== Sessions ==="
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/sessions" | jq .

# List sessions only
[group('projects')]
sessions:
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/sessions" | jq .

# List bindings
[group('projects')]
bindings:
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | jq .

# Show project<->channel mappings
[group('projects')]
mappings:
    #!/usr/bin/env bash
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | \
        jq -r '.[] | "\(.projectId // .spaceId) → \(.conversation.channelId)"'

# Add a project (usage: just add-project /path/to/project myprojectid)
[group('projects')]
add-project path id:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"rootDir\": \"{{path}}\", \"projectId\": \"{{id}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/admin/projects" | jq .

# Remove a project (usage: just remove-project projectId)
[group('projects')]
remove-project id:
    curl -s -X DELETE -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/projects/{{id}}" && echo "Removed project: {{id}}"

# Bind Discord channel to project (usage: just bind-discord guildId channelId projectId [agentId])
[group('projects')]
bind-discord guild channel project agentId='ani':
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"binding\": {\"gatewayId\": \"{{gateway_id}}\", \"projectId\": \"{{project}}\", \"agentId\": \"{{agentId}}\", \"conversation\": {\"kind\": \"discord\", \"workspaceId\": \"{{guild}}\", \"channelId\": \"{{channel}}\"}}}" \
        "http://{{cp_host}}:{{cp_port}}/admin/bindings" | jq .

# Remove a binding (usage: just remove-binding bindingId)
[group('projects')]
remove-binding id:
    curl -s -X DELETE -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings/{{id}}" && echo "Removed binding: {{id}}"

# Materialize project code to <rootDir>/materialized
[group('projects')]
unpack project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{}" \
        "http://{{cp_host}}:{{cp_port}}/admin/projects/{{project}}/materialize" | jq .

# Sync materialized changes back into project code
[group('projects')]
pack project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{}" \
        "http://{{cp_host}}:{{cp_port}}/admin/projects/{{project}}/dematerialize" | jq .

# Send message to project's bound Discord channel
[group('projects')]
send project message:
    #!/usr/bin/env bash
    channel=$(curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/admin/bindings" | \
        jq -r '.[] | select((.projectId // .spaceId) == "{{project}}") | .conversation.channelId' | head -1)
    if [ -z "$channel" ] || [ "$channel" = "null" ]; then
        echo "No binding found for project: {{project}}"
        exit 1
    fi
    echo "Sending to channel $channel via virtu bot..."
    ./scripts/virtu-send.sh --channel "$channel" "{{message}}"

# ─────────────────────────────────────────────────────────────
# Debug
# ─────────────────────────────────────────────────────────────

# List recordings
[group('debug')]
recordings:
    curl -s -H "X-CP-Token: {{token}}" "http://{{cp_host}}:{{cp_port}}/debug/recordings" | jq .

# Start recording hooks for a project
[group('debug')]
record-start project name:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"projectId\": \"{{project}}\", \"name\": \"{{name}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/debug/recordings/start" | jq .

# Stop recording hooks for a project
[group('debug')]
record-stop project:
    #!/usr/bin/env bash
    curl -s -X POST -H "X-CP-Token: {{token}}" -H "Content-Type: application/json" \
        -d "{\"projectId\": \"{{project}}\"}" \
        "http://{{cp_host}}:{{cp_port}}/debug/recordings/stop" | jq .

# Run terminal gateway for a project in tmux
[group('debug')]
terminal project:
    #!/usr/bin/env bash
    session="{{session_prefix}}rex-term-{{project}}"
    tmux new-session -s "$session" \
        "CP_TOKEN={{token}} CP_WS_URL=ws://{{cp_host}}:{{cp_port}}/ws node packages/gateway-terminal/dist/index.js --project {{project}}" \; \
        set-option status off

# Run text-viewer for a project
# With prompt: just viewer myproject "what is 2+2"
# Attach to run: just viewer myproject run=<runId>
[group('debug')]
viewer project prompt='' run='':
    #!/usr/bin/env bash
    set -euo pipefail
    args=(
        --project "{{project}}"
        --ws "ws://{{cp_host}}:{{cp_port}}/ws"
        --interactive
    )
    if [[ -n "{{run}}" ]]; then
        args+=(--attach "{{run}}")
    else
        args+=(--replay-last-run)
    fi
    if [[ -n "{{prompt}}" ]]; then
        args+=(--prompt "{{prompt}}")
    fi
    CP_TOKEN={{token}} node packages/text-viewer/dist/index.js "${args[@]}"

# Replay a specific run by id
[group('debug')]
replay run:
    #!/usr/bin/env bash
    set -euo pipefail

    run_id="{{run}}"
    if [[ -z "$run_id" ]]; then
        echo "Usage: just replay <runId>" >&2
        exit 1
    fi

    run_json=$(curl -s -H "X-CP-Token: {{token}}" \
        "http://{{cp_host}}:{{cp_port}}/admin/runs/${run_id}")
    project_id=$(echo "$run_json" | jq -r '.projectId // empty')
    session_id=$(echo "$run_json" | jq -r '.sessionId // empty')

    if [[ -z "$project_id" ]]; then
        echo "Could not resolve project for run ${run_id}" >&2
        exit 1
    fi
    if [[ -z "$session_id" ]]; then
        echo "Could not resolve session for run ${run_id}" >&2
        exit 1
    fi

    CP_TOKEN={{token}} node packages/text-viewer/dist/index.js \
        --project "$project_id" \
        --transport sse \
        --cp-url "http://{{cp_host}}:{{cp_port}}" \
        --stream "$session_id" \
        --attach "$run_id"

# Replay last completed run for every project (live watch)
[group('debug')]
replay-all *args:
    #!/usr/bin/env bash
    set -euo pipefail
    CP_TOKEN={{token}} \
        CP_URL="http://{{cp_host}}:{{cp_port}}" \
        CP_WS_URL="ws://{{cp_host}}:{{cp_port}}/ws" \
        node packages/text-viewer/dist/index.js \
        --all-everything \
        --replay-last-run \
        {{args}}

# Run async triage via webwrkq script
[group('debug')]
triage task_id:
    #!/usr/bin/env bash
    set -euo pipefail
    npx -y tsx scripts/webwrkq_async_triage.ts {{task_id}}
