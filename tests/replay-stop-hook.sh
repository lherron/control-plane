#!/usr/bin/env bash
# Replay a Stop hook through hooks-bin to test the full e2e flow
# Usage: ./tests/replay-stop-hook.sh [transcript-file]
#
# Requires:
#   - Control plane running at REX_CP_URL (default: http://127.0.0.1:7420)
#   - REX_TOKEN set to match control plane auth token
#   - A project registered with cwd matching this repo

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Default transcript or use provided one
TRANSCRIPT="${1:-$SCRIPT_DIR/fixtures/transcript-with-code.jsonl}"

if [[ ! -f "$TRANSCRIPT" ]]; then
  echo "Error: Transcript file not found: $TRANSCRIPT" >&2
  exit 1
fi

# Make path absolute
TRANSCRIPT="$(cd "$(dirname "$TRANSCRIPT")" && pwd)/$(basename "$TRANSCRIPT")"

# Build the hook payload with the real transcript path
PAYLOAD=$(cat <<EOF
{
  "hook_event_name": "Stop",
  "session_id": "test-session-$(date +%s)",
  "cwd": "$REPO_ROOT",
  "transcript_path": "$TRANSCRIPT",
  "stop_hook_active": true
}
EOF
)

echo "=== Replaying Stop hook ===" >&2
echo "Transcript: $TRANSCRIPT" >&2
echo "CWD: $REPO_ROOT" >&2
echo "CP URL: ${REX_CP_URL:-http://127.0.0.1:7420}" >&2
echo "" >&2

# Pipe to hooks-bin
echo "$PAYLOAD" | node "$REPO_ROOT/packages/hooks-bin/dist/index.js"

echo "" >&2
echo "=== Done ===" >&2
