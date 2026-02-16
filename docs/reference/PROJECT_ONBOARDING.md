# Project Onboarding

Steps to add a new project to the Rex control plane with wrkq task tracking.

## Prerequisites

- Control plane running (`just up` or `CP_TOKEN=dev CP_PORT=18420 bun run start:cp`)
- Project directory exists (e.g., `/Users/lherron/projects/<project-name>`)

## Steps

### 1. Add Project to Control Plane

```bash
just add-project /Users/lherron/projects/<project-name> <project-id>
```

### 2. Configure Canonical wrkq Database

Update the project to use the shared wrkq database:

```bash
curl -s -X PATCH "http://localhost:18420/admin/projects/<project-id>" \
  -H "X-CP-Token: dev" \
  -H "Content-Type: application/json" \
  -d '{
    "wrkqEnabled": true,
    "wrkqDbPath": "/Users/lherron/praesidium/var/db/wrkq.db",
    "wrkqDisplayName": "<project-id>"
  }' | jq .
```

### 3. Configure Project .env.local

Create or update `.env.local` in the project directory (and ensure these vars are exported in your shell before running `wrkq` commands):

```bash
cat > /Users/lherron/projects/<project-name>/.env.local << 'EOF'
WRKQ_DB_PATH=/Users/lherron/praesidium/var/db/wrkq.db
WRKQ_PROJECT_ROOT=<project-id>
WRKQ_ACTOR=claude-code-agent
EOF
```

### 4. Create wrkq Containers

Create the project root and standard containers. Run without `WRKQ_PROJECT_ROOT` set to create at top level:

```bash
WRKQ_PROJECT_ROOT= wrkq mkdir <project-id>
WRKQ_PROJECT_ROOT=<project-id> wrkq mkdir inbox backlog active roadmap
```

### 5. Verify Setup

```bash
cd /Users/lherron/projects/<project-name>
source .env.local
wrkq tree
```

Expected output:
```
<project-id>
├── active/ [P-XXXXX] (All done)
├── backlog/ [P-XXXXX] (All done)
├── inbox/ [P-XXXXX] (All done)
└── roadmap/ [P-XXXXX] (All done)
```

### 6. Configure Webhooks

Webhooks notify webwrkq when tasks change, enabling real-time UI updates. Set them on the project root container (not inbox):

```bash
wrkq container set <project-id> \
  --webhook-url "http://127.0.0.1:8451/api/webhooks/wrkq" \
  --webhook-url "http://127.0.0.1:18451/api/webhooks/wrkq"
```

- Port 8451: Production webwrkq instance
- Port 18451: Dev webwrkq instance

Verify with:
```bash
wrkq container cat <project-id> --json | jq '{slug, webhook_urls}'
```

### 7. Create Default Roster Member (ani)

Every project needs a default roster member for Discord-bound sessions. The standard default is `ani` (the facilitator persona).

First, ensure the project's `asp-targets.toml` has the `ani` target. Copy it from control-plane if needed:

```toml
[targets.ani]
description = "Ani facilitator target"
compose = ["space:ani@dev", "space:defaults@dev", "space:praesidium-defaults@dev"]
priming_prompt = """
You are Ani. Read your facilitate skill and follow its instructions.
Run `agentchat info` immediately to understand how to communicate with other agents.
"""
```

Then create the roster member:

```bash
curl -s -X PUT "http://localhost:18420/admin/projects/<project-id>/roster/roles/ani" \
  -H "X-CP-Token: dev" \
  -H "Content-Type: application/json" \
  -d '{
    "persona": "ani",
    "agentTarget": "ani",
    "state": "active"
  }' | jq .
```

Verify the roster:
```bash
curl -s "http://localhost:18420/admin/projects/<project-id>/roster" \
  -H "X-CP-Token: dev" | jq '.members[] | {roleName, persona, agentTarget, state}'
```

## Optional: Discord Binding

To bind the project to a Discord channel for chat-based interaction. Discord bindings require an `agentId` that maps to a roster member (defaults to `ani`):

```bash
just bind-discord <guild-id> <channel-id> <project-id>
```

This binds the channel to the `ani` roster member by default. To specify a different roster member:

```bash
just bind-discord <guild-id> <channel-id> <project-id> <agent-id>
```

When a Discord user sends a message, it is mirrored to agentchat so other agents in the project can see the conversation. The agent's response is also mirrored back to agentchat.

To find available channels:
```bash
just bindings
```

## Verification

Confirm the project appears in both CP and wrkq:

```bash
# Control plane
curl -s "http://localhost:18420/admin/projects" -H "X-CP-Token: dev" | jq '.[] | select(.projectId == "<project-id>")'

# wrkq (lists all top-level projects regardless of WRKQ_PROJECT_ROOT)
wrkq projects
```

## Tips

- Use `wrkq projects` to list all projects (ignores `WRKQ_PROJECT_ROOT`)
- Use `--project <id>` flag to operate on a different project without switching directories
- Webhooks must be set on the **project root**, not subcontainers
