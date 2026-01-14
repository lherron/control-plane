#!/usr/bin/env bash
set -euo pipefail

if ! command -v gitleaks >/dev/null 2>&1; then
	echo 'gitleaks is required. Install https://github.com/gitleaks/gitleaks' >&2
	exit 1
fi

gitleaks detect --source . --redact
