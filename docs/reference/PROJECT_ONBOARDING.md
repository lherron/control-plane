# Project Onboarding

Steps to add a new project to the Rex control plane with wrkq task tracking.

## Prerequisites

- Control plane running (`just up` or `CP_TOKEN=dev CP_PORT=18420 npm run start:cp`)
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
    "wrkqDbPath": "/Users/lherron/.control-plane/projects-wrkq.db",
    "wrkqDisplayName": "<project-id>"
  }' | jq .
```

### 3. Configure Project .env.local

Create or update `.env.local` in the project directory (and ensure these vars are exported in your shell before running `wrkq` commands):

```bash
cat > /Users/lherron/projects/<project-name>/.env.local << 'EOF'
WRKQ_DB_PATH=/Users/lherron/.control-plane/projects-wrkq.db
WRKQ_PROJECT_ROOT=<project-id>
WRKQ_ACTOR=claude-code-agent
EOF
```

### 4. Create wrkq Containers

From the project directory, create the project root and inbox:

```bash
cd /Users/lherron/projects/<project-name>
wrkq mkdir <project-id>
wrkq mkdir inbox
```

### 5. Verify Setup

```bash
cd /Users/lherron/projects/<project-name>
wrkq tree
```

Expected output:
```
<project-id>
└── inbox/ [P-XXXXX] (All done)
```

### 6. Add webhook to container
```
wrkq container --help
```


## Optional: Discord Binding

To bind the project to a Discord channel for chat-based interaction:

```bash
just bind-discord <guild-id> <channel-id> <project-id> --gateway discord-main
```

To find available channels:
```bash
just bindings
```

## Verification

Confirm the project appears in the projects list:

```bash
just projects | jq '.[] | select(.projectId == "<project-id>")'
```
