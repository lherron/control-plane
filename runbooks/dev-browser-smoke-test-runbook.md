# Dev-Browser Smoke Test Runbook

## Overview

This runbook validates the Control Plane's browser automation API (`/browser/*`), which provides programmatic control of Chrome via CDP (Chrome DevTools Protocol) using Playwright.

## Prerequisites

1. **Control Plane running**: `just start-cp` or `stackctl start dev`
2. **Chrome with remote debugging**: Chrome must be running with `--remote-debugging-port=9222`

## Starting Chrome with CDP

### macOS

```bash
# Kill existing Chrome instances
pkill -9 "Google Chrome"

# Start Chrome with remote debugging
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/chrome-dev-profile \
  --no-first-run \
  --no-default-browser-check \
  > /tmp/chrome-debug.log 2>&1 &

# Wait for Chrome to start
sleep 2

# Verify CDP is accessible
curl -s http://127.0.0.1:9222/json/version | jq .
```

### Expected output
```json
{
  "Browser": "Chrome/...",
  "Protocol-Version": "1.3",
  "User-Agent": "Mozilla/5.0...",
  "V8-Version": "...",
  "WebKit-Version": "...",
  "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/..."
}
```

## Test Sequence

### Setup Environment

```bash
export CP_URL="http://127.0.0.1:18420"
export CP_TOKEN="dev"
```

### Test 1: Check Status (Before Connection)

```bash
curl -s "$CP_URL/browser/status" | jq .
```

**Expected:**
```json
{
  "ok": true,
  "connected": false
}
```

### Test 2: Connect to Chrome

```bash
curl -s -X POST "$CP_URL/browser/connect" \
  -H "Content-Type: application/json" \
  -d '{"cdpUrl": "http://127.0.0.1:9222"}' | jq .
```

**Expected:**
```json
{
  "ok": true
}
```

### Test 3: Check Status (After Connection)

```bash
curl -s "$CP_URL/browser/status" | jq .
```

**Expected:**
```json
{
  "ok": true,
  "connected": true
}
```

### Test 4: Navigate to URL

```bash
curl -s -X POST "$CP_URL/browser/navigate" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com"}' | jq .
```

**Expected:**
```json
{
  "ok": true,
  "url": "https://example.com/",
  "targetId": "page_..."
}
```

### Test 5: List Tabs

```bash
curl -s "$CP_URL/browser/tabs" | jq .
```

**Expected:**
```json
{
  "ok": true,
  "tabs": [
    {
      "targetId": "page_...",
      "url": "https://example.com/",
      "title": ""
    }
  ]
}
```

### Test 6: Get Page Snapshot

```bash
curl -s "$CP_URL/browser/snapshot" | jq -r '.snapshot' | head -20
```

**Expected:** Text snapshot of the page (accessibility tree or AI snapshot)

### Test 7: Take Screenshot

```bash
curl -s -X POST "$CP_URL/browser/screenshot" \
  -H "Content-Type: application/json" \
  -d '{"fullPage": false}' | jq -r '.image' | head -c 100
```

**Expected:** Base64-encoded PNG image data (starts with `iVBORw0KGgo...`)

### Test 8: Evaluate JavaScript

```bash
curl -s -X POST "$CP_URL/browser/evaluate" \
  -H "Content-Type: application/json" \
  -d '{"expression": "document.title"}' | jq .
```

**Expected:**
```json
{
  "ok": true,
  "result": "Example Domain"
}
```

### Test 9: Perform Action (Click)

First navigate to a page with a link:
```bash
curl -s -X POST "$CP_URL/browser/navigate" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://www.google.com"}' | jq .
```

Then try to interact:
```bash
curl -s -X POST "$CP_URL/browser/act" \
  -H "Content-Type: application/json" \
  -d '{"kind": "wait", "timeMs": 1000}' | jq .
```

**Expected:**
```json
{
  "ok": true,
  "url": "https://www.google.com/..."
}
```

### Test 10: Type in Input Field

```bash
curl -s -X POST "$CP_URL/browser/act" \
  -H "Content-Type: application/json" \
  -d '{"kind": "type", "ref": "textarea[name=q]", "text": "test query"}' | jq .
```

**Expected:**
```json
{
  "ok": true,
  "url": "https://www.google.com/..."
}
```

### Test 11: Scroll

```bash
curl -s -X POST "$CP_URL/browser/act" \
  -H "Content-Type: application/json" \
  -d '{"kind": "scroll", "direction": "down"}' | jq .
```

**Expected:**
```json
{
  "ok": true,
  "url": "https://..."
}
```

### Test 12: Close Page

```bash
curl -s -X POST "$CP_URL/browser/close" \
  -H "Content-Type: application/json" \
  -d '{}' | jq .
```

**Expected:**
```json
{
  "ok": true
}
```

## Error Cases to Test

### Navigate without URL

```bash
curl -s -X POST "$CP_URL/browser/navigate" \
  -H "Content-Type: application/json" \
  -d '{}' | jq .
```

**Expected:**
```json
{
  "ok": false,
  "error": "url is required"
}
```

### Act without kind

```bash
curl -s -X POST "$CP_URL/browser/act" \
  -H "Content-Type: application/json" \
  -d '{}' | jq .
```

**Expected:**
```json
{
  "ok": false,
  "error": "kind is required"
}
```

### Evaluate without expression

```bash
curl -s -X POST "$CP_URL/browser/evaluate" \
  -H "Content-Type: application/json" \
  -d '{}' | jq .
```

**Expected:**
```json
{
  "ok": false,
  "error": "expression is required"
}
```

## Cleanup

```bash
# Kill Chrome dev instance
pkill -9 -f "remote-debugging-port=9222"

# Clean up temp profile
rm -rf /tmp/chrome-dev-profile
```

## Common Issues

### Issue: CDP port not accessible
**Symptom:** `curl http://127.0.0.1:9222/json/version` fails
**Fix:** Ensure Chrome is started with `--remote-debugging-port=9222`

### Issue: "connect ECONNREFUSED"
**Symptom:** `/browser/connect` fails with connection refused
**Fix:** Chrome is not running or CDP port is different

### Issue: "Cannot find element"
**Symptom:** `/browser/act` fails with locator errors
**Fix:** Use correct CSS selectors, XPath, or aria-ref values from snapshot

### Issue: Screenshot returns empty or errors
**Symptom:** `/browser/screenshot` fails
**Fix:** Ensure page is fully loaded, try without `fullPage: true`

## Success Criteria

✅ All endpoints return expected status codes
✅ Can connect to Chrome via CDP
✅ Can navigate to URLs
✅ Can take screenshots
✅ Can evaluate JavaScript
✅ Can interact with page elements
✅ Error cases return appropriate error messages
