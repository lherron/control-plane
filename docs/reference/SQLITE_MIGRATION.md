# SQLite Migration Guide (Archived)

As of 2026-01-14, the Control Plane is SQLite-only. Legacy JSON imports, verification,
export, and rollback via `CP_STATE_STORAGE` have been removed.

This document is kept for historical context only. If you need to recover from
legacy JSON state, use a version from before the SQLite-only cutover and migrate
out-of-band.
