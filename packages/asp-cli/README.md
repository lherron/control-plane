# @lherron/asp-cli

CLI for managing agent spaces - composable expertise modules for Claude Code.

## Installation

```bash
npm install -g @lherron/asp-cli
```

Or run directly:

```bash
npx @lherron/asp-cli <command>
```

## Commands

### Space Management

```bash
# Initialize asp in current directory (creates .asp/spaces.json)
asp init

# Use spaces in current directory
asp use coding debugging

# Drop spaces from current directory
asp drop debugging

# List spaces used in current directory
asp list

# List all available spaces
asp spaces
```

### Catalog Management

```bash
# List all catalog items
asp catalog list

# List skills only
asp catalog list --kind skill

# Add a skill from file
asp catalog add skill my-skill ./skill.md

# Show a catalog item
asp catalog show skill coding-assistant

# Remove from catalog
asp catalog remove skill my-skill
```

### Build & Run

```bash
# Build/materialize spaces for Claude Code
asp build

# Build with specific output directory
asp build --output /tmp/session

# Resolve and show what would be built
asp resolve coding debugging

# Run Claude Code with materialized spaces
asp run
```

### Archive

```bash
# Pack a space into a portable archive
asp pack coding ./coding.asp

# Unpack an archive into the catalog
asp unpack ./coding.asp
```

## Configuration

The CLI uses the following environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `ASP_ROOT` | `~/.asp` | Root directory for catalog and spaces |
| `ASP_SPACES_ROOT` | `$ASP_ROOT/spaces` | Spaces directory |

## File Structure

### Global Catalog (~/.asp)

```
~/.asp/
├── catalog/
│   ├── skills/
│   │   └── coding-assistant.md
│   ├── hooks/
│   │   └── format-on-save.ts
│   ├── tools/
│   │   └── web-search.json
│   └── commands/
│       └── deploy.md
└── spaces/
    ├── coding/
    │   └── space.json
    └── debugging/
        └── space.json
```

### Project Configuration

```
my-project/
└── .asp/
    └── spaces.json    # Lists spaces used in this project
```

Example `spaces.json`:

```json
{
  "spaces": ["coding", "debugging"]
}
```

## Examples

### Quick Start

```bash
# Initialize catalog and add a skill
asp catalog add skill coding-assistant ./my-skill.md

# Create a space using the skill
asp spaces create coding
asp spaces add-skill coding coding-assistant

# Use the space in your project
cd /path/to/project
asp init
asp use coding

# Build and run Claude Code
asp build
asp run
```

### Composing Multiple Spaces

```bash
# Use multiple spaces for different contexts
asp use coding debugging testing

# Build combines all spaces
asp build
# -> Generates merged skills, hooks, tools from all spaces
```

## License

MIT
