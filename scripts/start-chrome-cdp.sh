#!/usr/bin/env bash
set -euo pipefail

# Start Chrome with CDP (Chrome DevTools Protocol) enabled for browser automation
# This script is used by the Control Plane's browser automation API

CDP_PORT="${CDP_PORT:-9222}"
PROFILE_DIR="${CHROME_PROFILE_DIR:-/tmp/chrome-dev-profile}"
LOG_FILE="${CHROME_LOG_FILE:-/tmp/chrome-debug.log}"

echo "🚀 Starting Chrome with CDP on port ${CDP_PORT}..."

# Kill any existing Chrome instances with CDP enabled
if pkill -9 -f "remote-debugging-port=${CDP_PORT}" 2>/dev/null; then
  echo "   Killed existing Chrome CDP instance"
  sleep 1
fi

# Detect Chrome binary location
if [[ "$OSTYPE" == "darwin"* ]]; then
  CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
  CHROME=$(which google-chrome || which chromium-browser || which chromium)
else
  echo "❌ Unsupported OS: $OSTYPE"
  exit 1
fi

if [[ ! -x "$CHROME" ]]; then
  echo "❌ Chrome not found at: $CHROME"
  exit 1
fi

# Start Chrome in the background with a real URL (chrome:// pages aren't accessible via CDP)
"$CHROME" \
  --remote-debugging-port="${CDP_PORT}" \
  --user-data-dir="${PROFILE_DIR}" \
  --no-first-run \
  --no-default-browser-check \
  "about:blank" \
  > "${LOG_FILE}" 2>&1 &

CHROME_PID=$!
echo "   Chrome PID: ${CHROME_PID}"

# Wait for CDP to be ready
echo "   Waiting for CDP to be ready..."
for i in {1..20}; do
  if curl -s "http://127.0.0.1:${CDP_PORT}/json/version" > /dev/null 2>&1; then
    echo "✅ Chrome CDP ready on http://127.0.0.1:${CDP_PORT}"
    curl -s "http://127.0.0.1:${CDP_PORT}/json/version" | jq -r '.Browser'
    echo ""
    echo "📝 Profile: ${PROFILE_DIR}"
    echo "📝 Log: ${LOG_FILE}"
    echo "📝 Test: curl -s http://127.0.0.1:${CDP_PORT}/json/version | jq ."
    exit 0
  fi
  sleep 0.5
done

echo "❌ Chrome CDP failed to start within 10 seconds"
echo "   Check log: ${LOG_FILE}"
exit 1
