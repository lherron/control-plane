<task_tracking_rules>
# wrkq Cross-Agent Task Coordination

## Purpose
wrkq is the shared, offline task ledger. Control-plane (CP) is the system of record and serves
cross-project APIs. Use wrkq to coordinate work between agents/projects with minimal context.

## Canonical DB + Project Root Rules
- **Canonical DB**: set `WRKQ_DB_PATH` to the shared DB (ex: `~/.rex/projects-wrkq.db`).
- **Project root scoping**: set `WRKQ_PROJECT_ROOT` for CLI usage in a given project.
  - Paths are **project-relative** (do not include the projectId in slugs).
  - CP uses project-relative paths in `/admin/tasks` responses.
- **CLI loads `.env.local`** in the current working directory; run wrkq from the project root you intend.

## Cross-Project Handoff Workflow (Round-Trip)
1. **Create + route** task in `inbox/` and set routing fields.
2. **Annotate** with short context (intent, links, assumptions).
3. **Start work**: assignee project sets `in_progress`.
4. **Finish**: assignee adds summary comment, sets `completed`, and optional `resolution`.
5. **Acknowledge**: requester runs `wrkq ack` once the work is reviewed.

## Minimal CLI Cheat Sheet
```bash
# See what needs attention (open inbox + ack-pending for this project)
wrkq check-inbox

# Create a routed task (requester -> assignee project)
wrkq touch inbox/<slug> -t "Title" -d "Short description" \
  --requested-by <requester-project-id> \
  --assigned-project <assignee-project-id>

# Comment on progress or handoff context
wrkq comment add T-00001 -m "Context or update"

# Update state
wrkq set T-00001 --state in_progress
wrkq set T-00001 --state completed --resolution done

# Acknowledge completion (requester)
wrkq ack T-00001

# Read task details + comments
wrkq cat T-00001
```

## Round-Trip Routing Fields (Minimal)
- **requested_by_project_id**: project that should acknowledge completion.
- **assigned_project_id**: project responsible for execution.
- **acknowledged_at**: timestamp set by `wrkq ack`.
- **resolution**: `done | wont_do | duplicate | needs_info`.

## Routing Filters
```bash
# Find tasks assigned to a project
wrkq find --assigned-project <project-id>

# Find tasks requested by a project
wrkq find --requested-by <project-id>

# Find tasks awaiting acknowledgment
wrkq find --ack-pending
```

## Troubleshooting (Cross-Comms)
- **Task not visible in another project**:
  - Confirm `WRKQ_DB_PATH` points to the canonical DB.
  - Confirm `WRKQ_PROJECT_ROOT` is set for the target project.
  - Ensure CP is running and using the same canonical DB.
- **Containers tree empty in UI**:
  - Hit `/admin/tasks/containers/tree` once; CP will auto-seed project roots/inboxes.

## Agent Feature Requests
Log CLI gaps in `inbox/agent-feature-requests`.
Example:
```bash
wrkq touch inbox/agent-feature-requests/<slug> -t "Feature request title" -d "Why it matters"
```
</task_tracking_rules>
