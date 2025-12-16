# Claude Code Skills Creation Guide

This document provides comprehensive guidance on creating Skills in Claude Code.

## What are Agent Skills?

Agent Skills are modular capabilities that extend Claude's functionality. Key characteristics:

- **Model-Invoked**: Claude autonomously decides when to use Skills based on your request and the Skill's description. You don't need to explicitly invoke them.
- **Structure**: Each Skill is a directory containing a required `SKILL.md` file with YAML frontmatter and instructions, plus optional supporting files.

**Benefits**:
- Extend Claude's capabilities for specific workflows
- Share expertise across teams via git
- Reduce repetitive prompting
- Compose multiple Skills for complex tasks

## Storage Locations

### Personal Skills (Available across all projects)
```bash
mkdir -p ~/.claude/skills/my-skill-name
```
Location: `~/.claude/skills/`

### Project Skills (Shared with team via git)
```bash
mkdir -p .claude/skills/my-skill-name
```
Location: `.claude/skills/`

### Plugin Skills
Skills bundled with installed Claude Code plugins (automatically available)

## SKILL.md File Format

Every Skill needs a `SKILL.md` file with YAML frontmatter:

```yaml
---
name: your-skill-name
description: Brief description of what this Skill does and when to use it
allowed-tools: Read, Grep, Glob  # Optional - restricts tool access
---

# Your Skill Name

## Instructions
Provide clear, step-by-step guidance for Claude.

## Examples
Show concrete examples of using this Skill.
```

### Required Fields

| Field | Description | Constraints |
|-------|-------------|-------------|
| `name` | Skill identifier | Lowercase letters, numbers, hyphens only (max 64 chars) |
| `description` | What the Skill does and when to use it | Max 1024 characters - critical for discovery! |

### Optional Fields

| Field | Description |
|-------|-------------|
| `allowed-tools` | Comma-separated list of tools Claude can use (e.g., `Read, Grep, Glob, Bash`) |

## Directory Structure

```
my-skill/
├── SKILL.md (required)
├── reference.md (optional documentation)
├── examples.md (optional examples)
├── scripts/
│   └── helper.py (optional utility)
└── templates/
    └── template.txt (optional template)
```

## Examples

### Simple Skill (Single File)

```yaml
---
name: generating-commit-messages
description: Generates clear commit messages from git diffs. Use when writing commit messages or reviewing staged changes.
---

# Generating Commit Messages

## Instructions

1. Run `git diff --staged` to see changes
2. I'll suggest a commit message with:
   - Summary under 50 characters
   - Detailed description
   - Affected components

## Best practices

- Use present tense
- Explain what and why, not how
```

### Skill with Tool Restrictions

```yaml
---
name: code-reviewer
description: Review code for best practices and potential issues. Use when reviewing code, checking PRs, or analyzing code quality.
allowed-tools: Read, Grep, Glob
---

# Code Reviewer

## Review checklist

1. Code organization and structure
2. Error handling
3. Performance considerations
4. Security concerns
5. Test coverage

## Instructions

1. Read the target files using Read tool
2. Search for patterns using Grep
3. Find related files using Glob
4. Provide detailed feedback on code quality
```

### Multi-File Skill with Supporting Resources

```
pdf-processing/
├── SKILL.md
├── FORMS.md
├── REFERENCE.md
└── scripts/
    ├── fill_form.py
    └── validate.py
```

**SKILL.md**:
```yaml
---
name: pdf-processing
description: Extract text, fill forms, merge PDFs. Use when working with PDF files, forms, or document extraction. Requires pypdf and pdfplumber packages.
---

# PDF Processing

## Quick start

Extract text:
```python
import pdfplumber
with pdfplumber.open("doc.pdf") as pdf:
    text = pdf.pages[0].extract_text()
```

For form filling, see [FORMS.md](FORMS.md).
For detailed API reference, see [REFERENCE.md](REFERENCE.md).

## Requirements

Packages must be installed in your environment:
```bash
pip install pypdf pdfplumber
```
```

## Restricting Tool Access

Use `allowed-tools` to limit which tools Claude can use when a Skill is active:

```yaml
---
name: safe-file-reader
description: Read files without making changes. Use when you need read-only file access.
allowed-tools: Read, Grep, Glob
---
```

**When to use**:
- Read-only Skills that shouldn't modify files
- Skills with limited scope (e.g., data analysis only)
- Security-sensitive workflows

## Best Practices

### Keep Skills Focused
One Skill = one capability

**Good**: "PDF form filling", "Excel data analysis", "Git commit messages"
**Bad**: "Document processing", "Data tools"

### Write Clear Descriptions
Help Claude discover when to use Skills:

```yaml
# Specific (good)
description: Analyze Excel spreadsheets, create pivot tables, and generate charts. Use when working with Excel files, spreadsheets, or analyzing tabular data in .xlsx format.

# Vague (bad)
description: For files
```

### Reference Supporting Files
Use relative paths:

```markdown
For advanced usage, see [reference.md](reference.md).

Run the helper script:
```bash
python scripts/helper.py input.txt
```
```

### Document Versions
```markdown
## Version History
- v2.0.0 (2025-10-01): Breaking changes to API
- v1.1.0 (2025-09-15): Added new features
- v1.0.0 (2025-09-01): Initial release
```

## Managing Skills

### View Available Skills
```bash
# Personal Skills
ls ~/.claude/skills/

# Project Skills
ls .claude/skills/

# View a specific Skill
cat ~/.claude/skills/my-skill/SKILL.md
```

Or ask Claude: "What Skills are available?"

### Test a Skill
Ask questions that match your description. Claude autonomously decides to use your Skill if it matches.

### Update a Skill
Edit SKILL.md directly:
```bash
code ~/.claude/skills/my-skill/SKILL.md
```

### Remove a Skill
```bash
rm -rf ~/.claude/skills/my-skill
```

## Sharing Skills

### Via Git (Project Skills)
1. Create: `mkdir -p .claude/skills/team-skill`
2. Commit: `git add .claude/skills/ && git commit -m "Add team Skill"`
3. Team members get Skills on pull

### Via Plugins (Recommended)
Distribute through Claude Code plugins for broader distribution.

## Debugging

If Claude doesn't use your Skill:

| Problem | Solution |
|---------|----------|
| Too vague description | Be specific about when to use it |
| Incorrect file path | Verify: `~/.claude/skills/` or `.claude/skills/` |
| Invalid YAML syntax | Check opening/closing `---`, no tabs |
| Unknown errors | Run with `claude --debug` |

## Skills vs Slash Commands

| Aspect | Skills | Slash Commands |
|--------|--------|-----------------|
| Discovery | Automatic (model-invoked) | Manual (`/command`) |
| Complexity | Complex capabilities | Simple prompts |
| Structure | Directory with SKILL.md + resources | Single .md file |
| Files | Multiple files, scripts, templates | One file only |

**Use Skills for**: Complex workflows, team standards, multi-file capabilities
**Use Slash Commands for**: Quick frequently-used prompts, simple templates
