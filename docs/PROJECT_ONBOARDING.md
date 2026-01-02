# Project Onboarding

Steps to add a new project to the Rex control plane with wrkq task tracking.

## Prerequisites

- Control plane running (`just up` or `REX_TOKEN=dev REX_CP_PORT=7420 npm run start:cp`)
- Project directory exists (e.g., `/Users/lherron/projects/<project-name>`)

## Steps

### 1. Add Project to Control Plane

```bash
just add-project <project-id> /Users/lherron/projects/<project-name>
```

### 2. Configure Canonical wrkq Database

Update the project to use the shared wrkq database:

```bash
curl -s -X PATCH "http://localhost:7420/admin/projects/<project-id>" \
  -H "x-rex-token: dev" \
  -H "Content-Type: application/json" \
  -d '{
    "wrkqEnabled": true,
    "wrkqDbPath": "/Users/lherron/.rex/projects-wrkq.db",
    "wrkqDisplayName": "<project-id>"
  }' | jq .
```

### 3. Configure Project .env.local

Create or update `.env.local` in the project directory:

```bash
cat > /Users/lherron/projects/<project-name>/.env.local << 'EOF'
WRKQ_DB_PATH=/Users/lherron/.rex/projects-wrkq.db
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
