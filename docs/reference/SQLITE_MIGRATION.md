# SQLite Migration Guide

This document describes the migration from JSON file-based storage to SQLite for the Control Plane.

## Overview

Control Plane now uses SQLite as its default storage backend. This provides:

- **Atomic transactions**: No more partial writes or corrupted state
- **Better query performance**: SQL indexes for common access patterns
- **Reduced file churn**: Single database file instead of many JSON files
- **Data integrity**: Foreign key constraints and consistency checks

## Migration for Existing Deployments

### Pre-Migration Checklist

1. **Backup your state directory**
   ```bash
   cp -r ~/.control-plane/state ~/.control-plane/state.backup-$(date +%Y%m%d)
   ```

2. **Check current data**
   ```bash
   ls -la ~/.control-plane/state/
   # Should contain: projects.json, bindings.json, sessions/, runs/, recordings/
   ```

3. **Verify Control Plane is not running**
   ```bash
   lsof -i :18420  # or your CP_PORT
   ```

### Migration Process

**Automatic migration** happens on first startup:

1. Control Plane detects existing JSON files
2. All data is imported into SQLite in a single transaction
3. A marker (`cp.import.completed_at_ms`) is set to prevent re-import
4. Original files are preserved for rollback safety

To trigger migration:
```bash
# Start CP normally - migration happens automatically
CP_TOKEN=dev npm run start:cp
```

### Verification

After migration, verify data integrity:

```bash
# Check database status
node packages/control-plane/dist/index.js db status

# Verify import accuracy
node packages/control-plane/dist/index.js db verify
```

Expected output for `db verify`:
```
=== SQLite Import Verification Report ===

Overall Result: PASSED

--- Count Verification ---
  ✓ projects    : legacy=5, db=5
  ✓ bindings    : legacy=3, db=3
  ✓ sessions    : legacy=10, db=10
  ✓ runs        : legacy=150, db=150
  ✓ recordings  : legacy=2, db=2
```

### Rollback Procedure

If issues occur, you can revert to file-based storage:

1. **Stop Control Plane**
   ```bash
   # Stop the running CP process
   ```

2. **Remove the database**
   ```bash
   rm ~/.control-plane/state/control-plane.db*
   ```

3. **Force file mode**
   ```bash
   CP_STATE_STORAGE=files CP_TOKEN=dev npm run start:cp
   ```

Or restore from backup:
```bash
rm -rf ~/.control-plane/state
cp -r ~/.control-plane/state.backup-YYYYMMDD ~/.control-plane/state
```

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `CP_STATE_STORAGE` | Storage mode: `sqlite`, `files`, `auto` | `sqlite` |
| `CP_STATE_DB_PATH` | Custom database file path | `<stateDir>/control-plane.db` |
| `CP_STATE_DIR` | State directory | `~/.control-plane/state` |

### Storage Modes

- **`sqlite`** (default): Use SQLite database. Auto-imports from JSON on first run.
- **`files`**: Use legacy JSON files. No SQLite.
- **`auto`**: Use SQLite if database exists, otherwise fall back to files.

## Database Management

### Status Command

Shows database size, table counts, and migration status:

```bash
node packages/control-plane/dist/index.js db status
```

### Export Command

Export database contents to legacy JSON format:

```bash
node packages/control-plane/dist/index.js db export /path/to/output
```

This creates a directory structure compatible with file-based storage mode.

### Compact Command

Remove legacy JSON files after verifying database integrity:

```bash
# Preview what would be removed
node packages/control-plane/dist/index.js db compact --dry-run

# Actually remove files
node packages/control-plane/dist/index.js db compact --live
```

## Backup Procedures

### While Running (Hot Backup)

```bash
sqlite3 ~/.control-plane/state/control-plane.db \
  "VACUUM INTO '/backup/control-plane-$(date +%Y%m%d).db'"
```

### While Stopped (Cold Backup)

Copy all three files:
```bash
cp ~/.control-plane/state/control-plane.db* /backup/
```

**Important**: Always include `.db-wal` and `.db-shm` files when backing up.

### Restore from Backup

```bash
# Stop CP
# Remove current database
rm ~/.control-plane/state/control-plane.db*

# Restore
cp /backup/control-plane-*.db ~/.control-plane/state/control-plane.db

# Start CP
CP_TOKEN=dev npm run start:cp
```

## Troubleshooting

### Database Locked

If you see `SQLITE_BUSY` errors:
- Ensure only one CP instance is running
- Check for stale processes: `lsof ~/.control-plane/state/control-plane.db`

### Migration Failed

If auto-import fails:
1. Check logs for specific error
2. Verify JSON files are valid: `cat projects.json | jq .`
3. Delete database and retry: `rm control-plane.db*`
4. If persistent, use `CP_STATE_STORAGE=files` and report issue

### Count Mismatch

If `db verify` reports mismatches:
- Some records may have been skipped due to validation errors
- Check `skipped` count in verification output
- Review original JSON files for malformed data

## Technical Details

### Database Schema

The database uses the following tables:
- `schema_migrations`: Migration version tracking
- `cp_kv`: Key-value metadata store
- `projects`: Project configurations
- `project_code`, `project_code_resources`: Inline skills/hooks/tools
- `bindings`: Gateway-to-project bindings
- `sessions`: Session state and metadata
- `runs`: Run history with input/output
- `recordings`: Recording metadata
- `session_outputs`: Session transcript metadata
- `wrkq_actors`: Task actor directory
- `wrkq_index_*`: Task index cache tables
- `skill_catalog`, `skill_resources`: Skill catalog
- `hook_catalog`: Hook catalog
- `tool_catalog`: Tool catalog
- `preferences`: Project preferences
- `media`: Media file metadata

### Write-Ahead Log (WAL)

SQLite is configured with WAL mode for:
- Concurrent reads during writes
- Crash recovery
- Better performance

WAL files are automatically checkpointed. Manual checkpoint:
```bash
sqlite3 control-plane.db "PRAGMA wal_checkpoint(TRUNCATE)"
```

### Foreign Key Cascades

Most tables use `ON DELETE CASCADE`:
- Deleting a project removes all associated sessions, runs, bindings
- Session deletion sets `binding.session_id` to NULL (preserves binding)
