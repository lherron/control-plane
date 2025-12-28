# Spaces UI

Agent Spaces authoring workbench (Strata Workbench) for catalog + space composition.

## Quick Start

From repo root:

```bash
# API (authoring endpoints)
REX_TOKEN=dev SPACES_API_PORT=7421 npm run start:spaces-api

# UI
SPACES_UI_PORT=5174 npm run start:spaces-ui

# Or run both
npm run start:spaces
```

Open http://localhost:5174 and authenticate with the `REX_TOKEN` header value (default: `dev`).

## Configuration

- API config file: `~/.asp/config.json` (override with `ASP_CONFIG_PATH`)
- Default dirs: `ASP_CATALOG_DIR`, `ASP_SPACES_DIR`, `ASP_TEMP_DIR`
- UI can update the config file from Settings.

## Environment Variables

- `SPACES_UI_PORT` — UI dev server port (default `5174`)
- `VITE_SPACES_API_BASE` — override API base (default same-origin, `/api`)
- `REX_TOKEN` — API auth token (used as `x-rex-token` header)
- `SPACES_API_PORT`, `SPACES_API_HOST` — API bind info
- `SPACES_API_ALLOWED_ORIGINS` — CSV allowlist for UI origins

## Development Notes

- UI uses Vite + React + Tailwind.
- Command palette: `Cmd/Ctrl+K`.
- Layer colors can be overridden in Settings.
