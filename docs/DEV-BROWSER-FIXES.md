# Dev-Browser API Fixes - February 12, 2026

## Summary

Fixed critical issues with the Control Plane's browser automation API (`/browser/*`) that prevented it from working with Chrome via CDP (Chrome DevTools Protocol).

## Issues Found

### Issue 1: Cannot create new browser contexts via CDP
**Problem:** When connecting to Chrome via CDP, Playwright cannot create new contexts. The original code tried to create a new context if none existed:
```typescript
context = contexts[0] ?? (await browser.newContext());  // ❌ Fails via CDP
```

**Error:** `browserContext.newPage: Target page, context or browser has been closed`

**Fix:** Validate that at least one context exists and use it:
```typescript
if (contexts.length === 0) {
  throw new Error('No browser contexts found. Chrome must have at least one context available.');
}
context = contexts[0];  // ✅ Use existing context
```

**Files changed:**
- `packages/control-plane/src/browser/client.ts:57-71`

### Issue 2: Cannot create new pages via CDP
**Problem:** Similar to Issue 1, when no pages are available, the code tried to create a new page with `ctx.newPage()`, which fails when connected via CDP.

**Fix:** Throw a clear error message directing users to open a tab in Chrome:
```typescript
if (!page) {
  throw new Error(
    'No pages available in browser. Please open a tab in Chrome before navigating.',
  );
}
```

**Files changed:**
- `packages/control-plane/src/browser/client.ts:96-114` (navigate function)
- `packages/control-plane/src/browser/client.ts:258-277` (getPage function)

### Issue 3: listTabs() only checked one context
**Problem:** The `listTabs()` function only looked at pages in the first context, missing pages in other contexts.

**Fix:** Check all contexts for pages:
```typescript
// Get all pages from the browser (not just the context)
const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];
```

**Files changed:**
- `packages/control-plane/src/browser/client.ts:84-94`

## Testing Infrastructure Added

### 1. Comprehensive Smoke Test Runbook
Created a detailed runbook for testing all browser API endpoints:
- **Location:** `runbooks/dev-browser-smoke-test-runbook.md`
- **Covers:** All 9 API endpoints + error cases
- **Includes:** Setup instructions, expected outputs, common issues

### 2. Chrome CDP Startup Script
Created a helper script to easily start Chrome with CDP enabled:
- **Location:** `scripts/start-chrome-cdp.sh`
- **Features:**
  - Auto-detects Chrome location (macOS/Linux)
  - Kills existing CDP instances
  - Waits for CDP to be ready
  - Validates connection
  - Opens with `about:blank` instead of `chrome://newtab/` (CDP-accessible)

### 3. Justfile Recipes
Added convenient commands to the Justfile:
```bash
just start-browser  # Start Chrome with CDP
just stop-browser   # Stop dev browser
```

## Test Results

All endpoints now working correctly:

✅ **GET /browser/status** - Returns connection status
✅ **POST /browser/connect** - Connects to Chrome via CDP
✅ **GET /browser/tabs** - Lists all open tabs
✅ **POST /browser/navigate** - Navigates to URLs
✅ **GET /browser/snapshot** - Gets AI-friendly page snapshot
✅ **POST /browser/screenshot** - Captures screenshots
✅ **POST /browser/evaluate** - Runs JavaScript
✅ **POST /browser/act** - Performs actions (click, type, scroll, etc.)
✅ **POST /browser/close** - Closes pages

## Usage Instructions

### Quick Start

```bash
# 1. Start Chrome with CDP
just start-browser

# 2. Start Control Plane (if not already running)
just start-cp

# 3. Connect to browser
curl -X POST "http://127.0.0.1:18420/browser/connect" \
  -H "Content-Type: application/json" \
  -d '{}'

# 4. Navigate to a URL
curl -X POST "http://127.0.0.1:18420/browser/navigate" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com"}'

# 5. Take a screenshot
curl -X POST "http://127.0.0.1:18420/browser/screenshot" \
  -H "Content-Type: application/json" \
  -d '{}' | jq -r '.image' | base64 -d > screenshot.png
```

### Manual Chrome Setup

If you prefer to start Chrome manually:

```bash
# macOS
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/chrome-dev-profile \
  --no-first-run \
  --no-default-browser-check \
  "about:blank" &

# Linux
google-chrome \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/chrome-dev-profile \
  --no-first-run \
  --no-default-browser-check \
  "about:blank" &
```

## Architecture Notes

### CDP Connection Constraints

When connecting to Chrome via CDP (as opposed to launching Chrome programmatically):

1. **Cannot create new contexts** - Must use existing browser contexts
2. **Cannot create new pages** - Must navigate existing pages
3. **Chrome:// pages may not be visible** - Playwright may not see internal Chrome pages
4. **Solution:** Start Chrome with a real URL like `about:blank`

### Why This Design

The browser API uses Playwright's CDP connection mode to control an existing Chrome instance. This allows:
- Users to keep their regular Chrome profile separate
- Development/testing in an isolated browser instance
- Remote debugging capabilities
- Integration with other CDP tools

## Related Documentation

- **API Routes:** `docs/API-ROUTES.md` - Full API endpoint reference
- **Smoke Test:** `runbooks/dev-browser-smoke-test-runbook.md` - Testing guide
- **Client Code:** `packages/control-plane/src/browser/` - Implementation

## Future Improvements

Potential enhancements for consideration:

1. **Auto-launch Chrome:** Have the API automatically start Chrome if not running
2. **Tab management:** Add endpoint to create/close tabs explicitly
3. **WebSocket support:** Stream browser events to clients
4. **Recording:** Capture browser interactions for playback
5. **Multi-browser:** Support Firefox, Safari via Playwright

## Testing Checklist

Before considering the browser API fully operational:

- [x] Chrome starts with CDP enabled
- [x] Connect endpoint works
- [x] Status shows correct connection state
- [x] Can list tabs from all contexts
- [x] Can navigate to URLs
- [x] Can take screenshots
- [x] Can evaluate JavaScript
- [x] Can perform actions (click, type, scroll)
- [x] Error cases return proper messages
- [x] Runbook is comprehensive and accurate
- [x] Helper scripts work on macOS
- [x] Justfile recipes function correctly

## Conclusion

The dev-browser API is now fully operational. The main issue was attempting operations (creating contexts/pages) that aren't supported when connecting to an existing browser via CDP. The fixes ensure we work within CDP's constraints while providing clear error messages when operations can't be performed.
