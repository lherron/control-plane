# Multi-Session Agent System Spec (Markdown)

This spec distills what we discussed and expands it into a concrete, implementable system design: **projects as Git repos**, each with **multiple sessions** backed by **Git worktrees/branches**, accessible via **Discord and/or Terminal UI**, with a clean **data model**, **merge/close lifecycle**, and a **skills/tooling layer** similar in spirit to “Pi skills”.

---

## 1) Problem Statement

You work across many Git repositories (projects). You want an agent that:

- Treats **each repo as a Project**
- Lets you create **multiple “sessions” per project** (e.g., feature work, experiments, bugfix context)
- Each session is backed by a **Git worktree** (or branch + worktree) so code changes are isolated
- You can interact via **Discord channels/threads** and/or **terminal sessions**
- When done, you can **merge back into the main context** and **cleanly close** the session/worktree
- The agent maintains **separate conversation history + state** per session so context doesn’t leak

---

## 2) Core Concepts and Terms

### Project
A **Git repository** you work in (one per repo). Contains configuration and multiple sessions.

### Session
A unit of work tied to a project, usually mapping to:
- a **branch** (feature branch)
- a **worktree path** (isolated working directory)
- a **conversation context** (messages, agent memory, tool runs)
- optional: “goal/brief”, checklist, PR metadata

### Worktree
A Git worktree directory associated with a branch. Sessions can:
- create and attach to a worktree
- run tools in that worktree
- run the project in that worktree, isolated from other instances, for testing/experimenting
- merge the branch back and remove the worktree on close

### UI Binding
A mapping from a UI address (Discord channel/thread, terminal client id, etc.) to a session or project “context”.

### Skill
A named capability exposed to the agent and UIs (commands or tool calls). Skills operate against the data model and invoke OS/Git/tools.  Skills come with TypeScript cli utilities that can be executed as part of the skill.  Look in ~/tools/pi-skills for examples.

---

## 3) System Goals

### Must-have
- Multiple projects (repos), multiple sessions per project
- Import existing git repos and create new git repos
- Session ⇄ worktree lifecycle: create → work → merge → close → cleanup
- UI mapping for Discord and Terminal
- Persistent storage of sessions, config, message history, and tool runs

### Should-have
- Conflict-aware merges and “merge request” objects (even if not using GitHub PRs)
- Searchable memory / summaries per session
- Auditing + reproducibility (event log)
- “Session hygiene”: easy list/switch/close, strong isolation

### Nice-to-have
- Multi-agent/worker orchestration (queue)
- Repo indexing (embeddings) per worktree snapshot
- PR creation integrations (GitHub/GitLab) as optional connector skill

---

## 4) Enhanced Data Model

Below is a pragmatic model that supports:
- project/session/worktree state
- UI routing
- tool/skill execution tracking
- merge lifecycle + outcomes
- extensibility for additional platforms

You can implement this in **SQLite** (recommended), Postgres, or even JSON files initially.

---

## 4.1 Entity Overview

### `Project`
Represents a single Git repo.

```yaml
Project:
  id: uuid
  name: string                  # display name
  repo_url: string?             # optional remote URL
  repo_path: string             # canonical local repo root
  default_branch: string         # e.g. "main"
  created_at: datetime
  updated_at: datetime

  config:
    preferred_model: string?     # default LLM
    allowed_tools: [string]
    indexing:
      enabled: bool
      include_globs: [string]
      exclude_globs: [string]
    policies:
      require_clean_worktree_for_merge: bool
      auto_delete_worktree_on_close: bool
```

**Indexes**
- `(repo_path)` unique
- `(name)` unique within workspace (optional)

---

### `Session`
Represents a unit of work in a project.

```yaml
Session:
  id: uuid
  project_id: uuid
  name: string                  # e.g. "feat-authz", "debug-crash-1212"
  description: string?          # short brief
  status: enum                  # DRAFT | ACTIVE | MERGING | CLOSED | ARCHIVED | ERROR

  # git binding
  base_branch: string           # usually project's default_branch at creation time
  branch_name: string           # e.g. "session/feat-authz-2025-12-15"
  worktree_id: uuid?            # attached worktree (optional if "no-code" session)

  # agent binding
  agent_profile_id: uuid?       # which agent config used (tools/model/system prompt)
  memory_policy: enum           # EPHEMERAL | PERSISTENT | SUMMARY_ONLY

  created_at: datetime
  updated_at: datetime
  last_accessed_at: datetime
  closed_at: datetime?
```

**Indexes**
- `(project_id, name)` unique
- `(status, last_accessed_at)` for fast “recent sessions”

---

### `Worktree`
Represents a concrete local working directory.

```yaml
Worktree:
  id: uuid
  project_id: uuid
  session_id: uuid              # 1:1 recommended
  path: string                  # absolute path
  branch_name: string
  created_from_commit: string   # sha
  created_at: datetime
  updated_at: datetime

  state:
    exists: bool
    is_clean: bool              # computed/updated by git status
    last_status_check_at: datetime
```

**Indexes**
- `(path)` unique
- `(project_id, branch_name)` unique

---

### `Conversation`
Separate “chat history” per session (and optionally per UI thread).

```yaml
Conversation:
  id: uuid
  session_id: uuid
  kind: enum              # PRIMARY | UI_THREAD | SYSTEM
  title: string?
  created_at: datetime
```

### `Message`
Stores user/assistant/system messages.

```yaml
Message:
  id: uuid
  conversation_id: uuid
  role: enum              # USER | ASSISTANT | SYSTEM | TOOL
  content: text
  content_format: enum    # MARKDOWN | PLAIN | JSON
  created_at: datetime

  # useful for routing / audit
  ui_binding_id: uuid?
  correlation_id: string? # tie together multi-step actions
  token_count: int?
```

---

### `UIBinding`
Maps a UI address to a project/session/conversation.

```yaml
UIBinding:
  id: uuid
  platform: enum              # SLACK | TERMINAL | TELEGRAM | WHATSAPP | WEB
  address: string             # e.g. Discord channel ID, "C123"; thread "C123:T456"; terminal client ID
  project_id: uuid?
  session_id: uuid?
  conversation_id: uuid?      # optional: map thread->conversation
  created_at: datetime
  updated_at: datetime

  routing_policy:
    default_scope: enum       # PROJECT | SESSION | CONVERSATION
    auto_create_session: bool
```

**Patterns supported**
- Discord channel == Project; Discord thread == Session
- Discord channel == Session (one channel per session)
- Terminal “workspace” == Session; tabs map to sessions

---

### `Skill`
Defines callable capabilities.

```yaml
Skill:
  id: uuid
  name: string                # "session.switch", "git.worktree.create"
  version: string
  description: string
  input_schema: jsonschema
  output_schema: jsonschema
  required_permissions: [string] # "repo:write", "fs:read"
  enabled: bool
```

### `SkillRun`
Execution record of a skill invocation.

```yaml
SkillRun:
  id: uuid
  skill_id: uuid
  session_id: uuid?
  project_id: uuid?
  ui_binding_id: uuid?
  status: enum                # STARTED | SUCCEEDED | FAILED | CANCELLED
  input: json
  output: json?
  error: text?
  started_at: datetime
  finished_at: datetime?
  duration_ms: int?
```

---

### `MergeRequest`
A first-class object for merges (even if you don’t use GitHub PRs yet).

```yaml
MergeRequest:
  id: uuid
  session_id: uuid
  project_id: uuid
  source_branch: string
  target_branch: string
  status: enum              # OPEN | CHECKING | CONFLICT | MERGED | ABANDONED | FAILED
  created_at: datetime
  updated_at: datetime

  checks:
    requires_clean_worktree: bool
    requires_tests: bool
    test_command: string?
    last_check_result: json?

  result:
    merged_commit: string?
    conflict_files: [string]?
    notes: text?
```

---

### `Artifact`
Files or generated outputs produced by the agent.

```yaml
Artifact:
  id: uuid
  session_id: uuid
  kind: enum              # PATCH | DIFF | REPORT | BUILD_LOG | PLAN | DOC
  path: string?           # on disk
  content: text?          # inline if small
  created_at: datetime
  metadata: json?
```

---

### `EventLog` (Highly Recommended)
An append-only record for auditing + rebuilding state.

```yaml
EventLog:
  id: uuid
  timestamp: datetime
  type: string                # "SESSION_CREATED", "WORKTREE_CREATED", "MERGE_STARTED"
  project_id: uuid?
  session_id: uuid?
  ui_binding_id: uuid?
  payload: json
```

---

## 4.2 Relationships (ER Summary)

- **Project 1—N Session**
- **Session 1—1 Worktree** (recommended; can relax to 1—0..1)
- **Session 1—N Conversation**
- **Conversation 1—N Message**
- **UIBinding N—1 Project** (optional) and/or **N—1 Session** (optional)
- **Session 1—N SkillRun**
- **Session 1—N Artifact**
- **Session 1—N MergeRequest**

---

## 4.3 Mermaid Diagram (Optional)

```mermaid
erDiagram
  PROJECT ||--o{ SESSION : has
  SESSION ||--o| WORKTREE : uses
  SESSION ||--o{ CONVERSATION : contains
  CONVERSATION ||--o{ MESSAGE : has
  SESSION ||--o{ SKILL_RUN : logs
  SESSION ||--o{ ARTIFACT : produces
  SESSION ||--o{ MERGE_REQUEST : manages
  UI_BINDING }o--o| PROJECT : routes_to
  UI_BINDING }o--o| SESSION : routes_to
  EVENT_LOG }o--o| SESSION : audits
  EVENT_LOG }o--o| PROJECT : audits
```

---

## 5) Session + Worktree Lifecycle

### 5.1 Session state machine

- `DRAFT` → created but no worktree yet
- `ACTIVE` → has worktree or is actively used
- `MERGING` → merge operation initiated
- `CLOSED` → completed + cleaned up (worktree optionally deleted)
- `ARCHIVED` → no longer shown by default, preserved for history
- `ERROR` → inconsistent state needing repair

### 5.2 Workflow: Create a session
1. User chooses project context (via UI binding or command)
2. Agent creates `Session` with:
   - `base_branch = project.default_branch`
   - `branch_name` derived from naming scheme
3. Agent creates Git branch and worktree:
   - `git worktree add -b <branch> <path> <base_branch>`
4. Persist `Worktree` record and update session to `ACTIVE`

### 5.3 Workflow: Switch session
Switching is primarily a **routing action** + **context hydration**:
- Resolve UI binding → session
- Load last conversation summary + last N messages
- Ensure worktree exists; if missing, attempt repair or mark `ERROR`

### 5.4 Workflow: Merge and close (the “Done” action)
This is the key lifecycle you asked about.

**Suggested “Merge & Close” pipeline:**
1. `MERGING`: create `MergeRequest` object
2. Preflight checks:
   - worktree clean? (or auto-commit)
   - branch up-to-date with target? optionally rebase
   - run tests/linters (config-driven)
3. Attempt merge:
   - `git checkout target_branch`
   - `git merge --no-ff source_branch` (or squash merge if configured)
4. On success:
   - record merged commit SHA
   - tag session `CLOSED`
   - optionally `git worktree remove <path>` and delete branch
5. On conflict:
   - set `MergeRequest.status = CONFLICT`
   - attach conflict metadata (files, hunks)
   - session remains `ACTIVE` or moves to `ERROR` depending on policy
   - provide conflict resolution guidance + allow user to resolve manually or via agent-assisted steps

---

## 6) UI / Routing Models

### 6.1 Discord UI options

#### Option A: **Channel = Project, Thread = Session** (recommended)
- Each repo has one Discord channel (or shared “workspace” channel).
- Each feature effort becomes a thread:
  - Thread ID maps to `Conversation` + `Session`
- Pros: clean separation, scalable, Discord-native
- Cons: requires thread discipline

**Routing rule**
- Discord message in channel root → project scope
- Discord message in thread → session scope

#### Option B: **Channel = Session**
- Each session creates/uses a unique channel
- Pros: extremely isolated
- Cons: channel explosion

### 6.2 Terminal UI
Terminal UI can map:
- “workspace” → session
- commands:
  - `agent project use <name>`
  - `agent session new <name>`
  - `agent session switch <name>`
  - `agent merge close`

### 6.3 UIBinding behavior defaults
Recommended defaults:
- `auto_create_session = true` for Discord threads (new thread creates session)
- `default_scope = CONVERSATION` for threads
- `default_scope = PROJECT` for channel root

---

## 7) Skill List (“Pi Skills” for This Agent)

Below is a structured set of skills that cover the full system. You can implement these as:
- tool calls in a runtime (TypeScript/Python)
- CLI commands
- Discord slash commands
- agent-internal functions

### 7.1 Project skills
- `project.list`
- `project.create` (register existing repo path)
- `project.open` / `project.use`
- `project.config.get`
- `project.config.set`
- `project.status` (branch info, active sessions, dirty worktrees)

### 7.2 Session skills
- `session.list` (by project, by recent)
- `session.create` (optionally with brief + base branch)
- `session.switch`
- `session.rename`
- `session.describe` (set goal/brief)
- `session.close` (close without merge, archive)
- `session.archive`
- `session.repair` (recreate missing worktree, reattach branch)
- `session.snapshot` (capture summary + current git status + key files)

### 7.3 Worktree / Git skills
- `git.worktree.create`
- `git.worktree.remove`
- `git.status`
- `git.diff`
- `git.commit` (auto-commit option for merge pipeline)
- `git.fetch` / `git.pull`
- `git.rebase` (optional)
- `git.merge.start`
- `git.merge.continue`
- `git.merge.abort`
- `git.branch.delete` (policy-based)

### 7.4 Merge lifecycle skills
- `merge_request.open`
- `merge_request.check` (clean, tests, ahead/behind)
- `merge_request.merge`
- `merge_request.resolve_conflicts` (assisted)
- `merge_request.close` (mark done, cleanup)

### 7.5 Context / memory skills
- `memory.session.summarize` (periodic rollup)
- `memory.session.retrieve` (search within session history)
- `memory.project.retrieve` (cross-session within project)
- `context.hydrate` (assemble prompt context: summary + git status + recent messages)
- `context.pin` (pin important facts/files)

### 7.6 UI integration skills
- `ui.bind` (associate channel/thread/tab → project/session)
- `ui.unbind`
- `ui.route.resolve` (internal)
- `ui.notify` (post results back to Discord/terminal output)

### 7.7 Repo indexing skills (optional but powerful)
- `index.build` (create searchable index for repo)
- `index.update` (incremental on file changes)
- `index.query` (semantic + lexical)
- `index.scope.set` (globs, ignore patterns)

### 7.8 Safety / operations skills
- `secrets.get` (read-only, never echo)
- `permissions.check`
- `audit.export` (event logs)
- `diagnostics.healthcheck`

---

## 8) Command/Interaction Design

### 8.1 Discord command examples

**Project scope**
- `/agent project use repo-name`
- `/agent project status`
- `/agent sessions` (lists sessions)

**Session scope (in a thread)**
- `/agent session info`
- `/agent worktree status`
- `/agent merge close`
- `/agent merge check`
- `/agent close` (no merge)

### 8.2 Terminal examples

```bash
agent project list
agent project use ~/code/myrepo
agent session new feat-authz --from main
agent session switch feat-authz
agent status
agent merge close --squash --run-tests
```

---

## 9) Storage Strategy

### Recommended: SQLite + event log
- Tables for entities above
- `EventLog` append-only for audit and recovery
- Messages stored with optional compression if large
- Artifacts stored on disk with pointers in DB

### Minimal v0 approach
- `.agent/` directory inside each repo (or global workspace)
- `projects.json`, `sessions.json`, `messages.jsonl`
- Worktree metadata derived from Git when needed
- Later migrate to SQLite without changing APIs

---

## 10) Merge Handling Details

### Preflight checks (strong defaults)
- Ensure worktree exists
- Detect dirty state:
  - If dirty: either block merge or auto-commit with message `WIP: auto-commit for merge`
- Ensure source branch has commits ahead of target (otherwise nothing to merge)
- Optionally rebase onto target to reduce conflicts

### Conflict handling policy
When conflict occurs:
- Create `MergeRequest` with `status=CONFLICT`
- Persist:
  - list of conflicted files
  - timestamps
  - last commands run (for reproducibility)
- Provide user options:
  - “Open locally in editor” (best UX)
  - “Agent-assisted resolution plan”:
    - summarize conflict
    - propose resolution strategy per file
    - apply patches cautiously, one file at a time
  - “Abort merge” and keep session open

### Cleanup policy (recommended)
On successful merge + close:
- remove worktree directory
- optionally delete remote/local branch (config flag)
- archive conversation summary and set session `CLOSED`

---

## 11) Observability and Audit

To make this system dependable (especially in Discord), track:
- every skill invocation (`SkillRun`)
- every state change (`EventLog`)
- correlation IDs across multi-step operations (“merge close” pipeline)
- git command outputs stored as artifacts for debugging

---

## 12) Implementation Notes (Practical Defaults)

### Naming conventions
- Branch: `session/<slug>-<YYYYMMDD>-<shortid>`
- Worktree path: `<project_root>/.worktrees/<branch_slug>`
- Session name: short human-friendly label (unique per project)

### Concurrency model
- Single active merge per session
- Multiple sessions per project allowed
- Lock per worktree path during git operations to avoid races (file lock)

### Agent profile
Store per project/session:
- model choice
- tool allowlist
- “how aggressive to be” for code edits
- test commands

---

## 13) Example “Full” Session Record (JSON)

```json
{
  "project": {
    "id": "p1",
    "name": "myrepo",
    "repo_path": "/Users/lance/code/myrepo",
    "default_branch": "main"
  },
  "session": {
    "id": "s1",
    "project_id": "p1",
    "name": "feat-authz",
    "status": "ACTIVE",
    "base_branch": "main",
    "branch_name": "session/feat-authz-20251215-a3f9",
    "worktree_id": "w1",
    "memory_policy": "PERSISTENT"
  },
  "worktree": {
    "id": "w1",
    "path": "/Users/lance/code/myrepo/.worktrees/session-feat-authz-20251215-a3f9",
    "branch_name": "session/feat-authz-20251215-a3f9",
    "created_from_commit": "abc123"
  },
  "ui_binding": {
    "platform": "SLACK",
    "address": "C123:T456",
    "session_id": "s1",
    "conversation_id": "c1",
    "routing_policy": { "default_scope": "CONVERSATION", "auto_create_session": true }
  }
}
```

---

## 14) Suggested MVP Cut (Smallest Useful System)

If you want an MVP that still feels “real”:

1. **Projects + Sessions + Worktrees** (SQLite)
2. **Discord routing**: channel=project, thread=session
3. Core skills:
   - session.create / switch / list
   - git.worktree.create / status
   - merge.close (with preflight + conflict detection)
4. Persistent **conversation history** per session
5. Basic **event log**

Everything else (indexing, PR integration, advanced memory) can layer on cleanly.

---

If you want, I can also generate:
- a **SQL schema** for SQLite (tables + indexes),
- or a **TypeScript/Python interface layer** (repositories/services) that matches this model,
- or a **Discord routing spec** that spells out exact rules for thread ↔ session creation and fallback behaviors.
