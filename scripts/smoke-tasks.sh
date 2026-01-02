#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

require_bin() {
	if ! command -v "$1" >/dev/null 2>&1; then
		echo "Missing required command: $1" >&2
		exit 1
	fi
}

require_bin curl
require_bin tar
require_bin wrkq
require_bin wrkqadm
require_bin python3

if [ ! -f "$ROOT_DIR/packages/control-plane/dist/index.js" ]; then
	echo "Build required: run 'npm run build' first." >&2
	exit 1
fi

PORT="${REX_CP_PORT:-$(
	python3 - <<'PY'
import socket
s = socket.socket()
s.bind(('127.0.0.1', 0))
print(s.getsockname()[1])
s.close()
PY
)}"
TOKEN="${REX_TOKEN:-$(
	python3 - <<'PY'
import uuid
print(uuid.uuid4())
PY
)}"

STATE_DIR="$(mktemp -d /tmp/rex-smoke-state-XXXXXX)"
PROJECT_BASE="$(mktemp -d /tmp/rex-smoke-projects-XXXXXX)"
OFFLINE_DIR="$(mktemp -d /tmp/rex-smoke-offline-XXXXXX)"
DB_PATH="$STATE_DIR/wrkq.db"
LOG_PATH="$STATE_DIR/cp.log"

cleanup() {
	if [ "${CP_PID:-}" != "" ] && kill -0 "$CP_PID" 2>/dev/null; then
		kill "$CP_PID" 2>/dev/null || true
		sleep 0.2
		kill -9 "$CP_PID" 2>/dev/null || true
	fi
	if [ "${KEEP_TMP:-}" != "1" ]; then
		rm -rf "$STATE_DIR" "$PROJECT_BASE" "$OFFLINE_DIR"
	else
		echo "Keeping temp dirs:"
		echo "  STATE_DIR=$STATE_DIR"
		echo "  PROJECT_BASE=$PROJECT_BASE"
		echo "  OFFLINE_DIR=$OFFLINE_DIR"
	fi
}
trap cleanup EXIT

wrkqadm_in_state() {
	(cd "$STATE_DIR" && wrkqadm "$@")
}

wrkq_in_state() {
	(cd "$STATE_DIR" && wrkq "$@" --db "$DB_PATH")
}

wrkqadm_in_offline() {
	(cd "$OFFLINE_DIR" && wrkqadm "$@")
}

wrkq_in_offline() {
	(cd "$OFFLINE_DIR" && wrkq "$@" --db "$OFFLINE_DIR/wrkq.db")
}

wrkqadm_in_state init --db "$DB_PATH"
wrkq_in_state mkdir -p "smoke-alpha/inbox"
wrkq_in_state mkdir -p "smoke-beta/inbox"

ALPHA_ROOT="$PROJECT_BASE/smoke-alpha"
BETA_ROOT="$PROJECT_BASE/smoke-beta"
mkdir -p "$ALPHA_ROOT" "$BETA_ROOT"

REX_TOKEN="$TOKEN" \
REX_CP_PORT="$PORT" \
REX_CP_HOST="127.0.0.1" \
REX_STATE_DIR="$STATE_DIR" \
REX_WRKQ_DB_PATH="$DB_PATH" \
REX_SESSION_BACKEND="mock" \
WRKQ_BIN="wrkq" \
WRKQADM_BIN="wrkqadm" \
node "$ROOT_DIR/packages/control-plane/dist/index.js" >"$LOG_PATH" 2>&1 &
CP_PID=$!

for _ in $(seq 1 200); do
	if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null; then
		break
	fi
	sleep 0.05
done

if ! curl -sf "http://127.0.0.1:$PORT/health" >/dev/null; then
	echo "CP failed to start; log at $LOG_PATH" >&2
	exit 1
fi

register_project() {
	local project_id=$1
	local root_dir=$2
	curl -sf "http://127.0.0.1:$PORT/admin/projects" \
		-H "x-rex-token: $TOKEN" \
		-H "content-type: application/json" \
		-d "{\"projectId\":\"$project_id\",\"rootDir\":\"$root_dir\",\"wrkqDbPath\":\"$DB_PATH\",\"wrkqEnabled\":true,\"wrkqDisplayName\":\"$project_id\"}" \
		>/dev/null
}

register_project "smoke-alpha" "$ALPHA_ROOT"
register_project "smoke-beta" "$BETA_ROOT"

projects_json=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/projects" -H "x-rex-token: $TOKEN")
PROJECTS="$projects_json" python3 - <<'PY'
import json, os
projects = json.loads(os.environ['PROJECTS'])['projects']
ids = {p['id'] for p in projects}
assert 'smoke-alpha' in ids and 'smoke-beta' in ids
print('projects_ok')
PY

alpha_tree=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-alpha/containers/tree" -H "x-rex-token: $TOKEN")
beta_tree=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-beta/containers/tree" -H "x-rex-token: $TOKEN")

alpha_inbox=$(TREE="$alpha_tree" python3 - <<'PY'
import json, os
def find(nodes):
	for node in nodes:
		if node.get('slug') == 'inbox':
			return node.get('id')
		found = find(node.get('children') or [])
		if found:
			return found
	return ''
data = json.loads(os.environ['TREE'])
print(find(data.get('containers') or []))
PY
)

beta_inbox=$(TREE="$beta_tree" python3 - <<'PY'
import json, os
def find(nodes):
	for node in nodes:
		if node.get('slug') == 'inbox':
			return node.get('id')
		found = find(node.get('children') or [])
		if found:
			return found
	return ''
data = json.loads(os.environ['TREE'])
print(find(data.get('containers') or []))
PY
)

if [ -z "$alpha_inbox" ] || [ -z "$beta_inbox" ]; then
	echo "Failed to find inbox containers" >&2
	exit 1
fi

alpha_task=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-alpha/containers/$alpha_inbox/tasks" \
	-H "x-rex-token: $TOKEN" \
	-H "x-wrkq-actor: smoke-agent" \
	-H "content-type: application/json" \
	-d '{"title":"Alpha task","description":"Alpha smoke"}')

beta_task=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-beta/containers/$beta_inbox/tasks" \
	-H "x-rex-token: $TOKEN" \
	-H "x-wrkq-actor: smoke-agent" \
	-H "content-type: application/json" \
	-d '{"title":"Beta task","description":"Beta smoke"}')

alpha_slug=$(TASK="$alpha_task" python3 - <<'PY'
import json, os
print(json.loads(os.environ['TASK'])['task']['slug'])
PY
)

beta_slug=$(TASK="$beta_task" python3 - <<'PY'
import json, os
print(json.loads(os.environ['TASK'])['task']['slug'])
PY
)

alpha_list=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-alpha/tasks?filter=all" -H "x-rex-token: $TOKEN")
beta_list=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-beta/tasks?filter=all" -H "x-rex-token: $TOKEN")

ALPHA="$alpha_list" BETA="$beta_list" ALPHA_SLUG="$alpha_slug" BETA_SLUG="$beta_slug" python3 - <<'PY'
import json, os
alpha = json.loads(os.environ['ALPHA'])
beta = json.loads(os.environ['BETA'])
alpha_slugs = {t['slug'] for t in alpha['tasks']}
beta_slugs = {t['slug'] for t in beta['tasks']}
assert os.environ['ALPHA_SLUG'] in alpha_slugs
assert os.environ['BETA_SLUG'] in beta_slugs
assert os.environ['BETA_SLUG'] not in alpha_slugs
assert os.environ['ALPHA_SLUG'] not in beta_slugs
print('project_list_ok')
PY

cross_list=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/tasks?filter=all" -H "x-rex-token: $TOKEN")
CROSS="$cross_list" python3 - <<'PY'
import json, os
cross = json.loads(os.environ['CROSS'])
projects = {t['projectId'] for t in cross['tasks']}
assert 'smoke-alpha' in projects and 'smoke-beta' in projects
print('cross_list_ok')
PY

wrkq_projects=$(curl -sf "http://127.0.0.1:$PORT/admin/projects/wrkq" -H "x-rex-token: $TOKEN")
PROJECTS="$wrkq_projects" python3 - <<'PY'
import json, os
projects = json.loads(os.environ['PROJECTS'])['workspaces']
assert any(p['id'] == 'smoke-alpha' for p in projects)
assert any(p['id'] == 'smoke-beta' for p in projects)
print('compat_projects_ok')
PY

export_archive="$STATE_DIR/export.tar.gz"
curl -sf "http://127.0.0.1:$PORT/admin/tasks/sync/export" \
	-H "x-rex-token: $TOKEN" \
	-H "content-type: application/json" \
	-d '{"projectId":"smoke-alpha","scope":"project","includeAttachments":false,"includeEvents":false,"includeRefs":false}' \
	--output "$export_archive"

tar -tzf "$export_archive" | grep -q "manifest.json"
tar -tzf "$export_archive" | grep -q "wrkq.db"
tar -tzf "$export_archive" | grep -q "bundle/"

wrkqadm_in_offline init --db "$OFFLINE_DIR/wrkq.db"
wrkq_in_offline mkdir -p "smoke-alpha/inbox"
wrkq_in_offline touch "smoke-alpha/inbox/offline-task" -t "Offline task"

BUNDLE_DIR="$OFFLINE_DIR/bundle"
mkdir -p "$BUNDLE_DIR"
wrkq_in_offline bundle create --out "$BUNDLE_DIR" --project "smoke-alpha" --no-events

IMPORT_ROOT="$OFFLINE_DIR/import"
mkdir -p "$IMPORT_ROOT/bundle"
cp -R "$BUNDLE_DIR"/* "$IMPORT_ROOT/bundle/"
IMPORT_ARCHIVE="$OFFLINE_DIR/bundle.tar.gz"
tar -czf "$IMPORT_ARCHIVE" -C "$IMPORT_ROOT" .

curl -sf "http://127.0.0.1:$PORT/admin/tasks/sync/import" \
	-H "x-rex-token: $TOKEN" \
	-H "content-type: application/gzip" \
	--data-binary "@$IMPORT_ARCHIVE" >/dev/null

post_list=$(curl -sf "http://127.0.0.1:$PORT/admin/tasks/smoke-alpha/tasks?filter=all" -H "x-rex-token: $TOKEN")
POST="$post_list" python3 - <<'PY'
import json, os
post = json.loads(os.environ['POST'])
slugs = {t['slug'] for t in post['tasks']}
assert 'offline-task' in slugs
print('sync_import_ok')
PY

echo "manual_smoke_ok"
