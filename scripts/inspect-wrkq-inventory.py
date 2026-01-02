#!/usr/bin/env python3
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path


def run_json(cmd):
	try:
		out = subprocess.check_output(cmd)
	except subprocess.CalledProcessError as exc:
		raise RuntimeError(f"command failed: {' '.join(cmd)}") from exc
	return json.loads(out)


def main() -> int:
	state_path = Path.home() / ".rex" / "state" / "projects.json"
	if not state_path.exists():
		print(f"missing {state_path}", file=sys.stderr)
		return 1
	data = json.loads(state_path.read_text())
	projects = data.get("projects", {})
	by_db = defaultdict(list)
	for project_id, entry in projects.items():
		if not entry.get("wrkqEnabled", False):
			continue
		db_path = entry.get("wrkqDbPath")
		if not db_path:
			continue
		by_db[db_path].append(project_id)

	for db_path in sorted(by_db.keys()):
		db_file = Path(db_path)
		projects_for_db = by_db[db_path]
		print(f"\nDB: {db_path}")
		print(f"Projects: {', '.join(sorted(projects_for_db))}")
		if not db_file.exists():
			print("Roots: (missing db)")
			continue
		try:
			tree = run_json(["wrkq", "tree", "--json", "--db", db_path])
		except Exception as exc:
			print(f"Roots: (error: {exc})")
			continue
		children = tree.get("children") or []
		roots = [c.get("slug") for c in children if c.get("type") == "container"]
		print(f"Roots: {', '.join(roots) if roots else '(none)'}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
