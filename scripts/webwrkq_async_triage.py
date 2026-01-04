#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from typing import Any, Dict, Optional
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


def http_json(
    method: str,
    url: str,
    token: str,
    body: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: int = 10,
) -> Dict[str, Any]:
    data = None
    req_headers = {"X-CP-Token": token}
    if headers:
        req_headers.update(headers)
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    req = Request(url, data=data, method=method, headers=req_headers)
    try:
        with urlopen(req, timeout=timeout) as resp:
            payload = resp.read().decode("utf-8")
    except HTTPError as err:
        payload = err.read().decode("utf-8") if err.fp else ""
        raise RuntimeError(f"HTTP {err.code} for {method} {url}: {payload}") from err
    except URLError as err:
        raise RuntimeError(f"Request failed for {method} {url}: {err}") from err

    if not payload:
        return {}
    return json.loads(payload)


def build_prompt(task: Dict[str, Any]) -> str:
    description = (task.get("description") or "").strip()
    if not description:
        description = "(no description)"
    return (
        f"Task {task.get('id')}: Run /triage-shaping on:\n\n"
        f"Title: {task.get('title')}\n"
        f"Path: {task.get('path')}\n"
        f"State: {task.get('state')}\n"
        f"Priority: {task.get('priority')}\n\n"
        f"Description:\n{description}\n"
    )


def format_run_result(detail: Dict[str, Any]) -> str:
    status = detail.get("status") or "unknown"
    run_id = detail.get("runId") or detail.get("id") or "unknown"
    header = f"Async triage result ({run_id}, status: {status})"

    response = detail.get("response") or {}
    content = response.get("content")
    if content:
        return f"{header}\n\n{content}"

    if detail.get("error"):
        error = detail.get("error")
        error_text = error if isinstance(error, str) else json.dumps(error, indent=2)
        return f"{header}\n\nError:\n{error_text}"

    tool_history = detail.get("toolHistory") or []
    if isinstance(tool_history, list) and tool_history:
        output = tool_history[-1].get("output")
        if output:
            return f"{header}\n\nTool output:\n{output}"

    return f"{header}\n\nNo response captured."


def map_run_status(status: Optional[str]) -> Optional[str]:
    if not status:
        return None
    if status in ("queued", "running", "completed", "failed", "cancelled", "timed_out"):
        return status
    if status in ("injecting", "awaiting_permission"):
        return "running"
    return None


def patch_task(
    base_url: str,
    token: str,
    workspace: str,
    task_id: str,
    etag: Optional[int],
    fields: Dict[str, Any],
) -> tuple[Optional[Dict[str, Any]], Optional[int]]:
    if etag is None:
        return None, None

    def attempt(current_etag: int) -> tuple[Optional[Dict[str, Any]], Optional[int]]:
        resp = http_json(
            "PATCH",
            f"{base_url}/admin/tasks/{workspace}/tasks/{task_id}",
            token,
            fields,
            headers={"If-Match": str(current_etag)},
        )
        task = resp.get("task") if isinstance(resp, dict) else None
        if isinstance(task, dict):
            return task, task.get("etag")
        return None, current_etag

    try:
        return attempt(etag)
    except RuntimeError as err:
        message = str(err)
        if "HTTP 409" not in message:
            raise
        latest = http_json(
            "GET",
            f"{base_url}/admin/tasks/{workspace}/tasks/{task_id}",
            token,
        )
        latest_task = latest.get("task") if isinstance(latest, dict) else None
        latest_etag = latest_task.get("etag") if isinstance(latest_task, dict) else None
        if isinstance(latest_etag, int) and latest_etag != etag:
            return attempt(latest_etag)
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description="Run async triage and comment on a wrkq task.")
    parser.add_argument("task_id", help="wrkq task ID (e.g., T-00375)")
    parser.add_argument("--workspace", default="webwrkq", help="workspace/project id")
    parser.add_argument("--host", default="127.0.0.1", help="control plane host")
    parser.add_argument("--port", default="7420", help="control plane port")
    parser.add_argument("--token", default=os.getenv("CP_TOKEN", "dev"), help="CP token")
    parser.add_argument("--timeout", type=int, default=120, help="max seconds to wait for run")
    parser.add_argument(
        "--post-session-comment",
        action="store_true",
        default=True,
        help="post cpSessionId comment (default: true)",
    )
    parser.add_argument(
        "--no-post-session-comment",
        action="store_false",
        dest="post_session_comment",
        help="skip cpSessionId comment",
    )
    args = parser.parse_args()

    base_url = f"http://{args.host}:{args.port}"

    task_resp = http_json(
        "GET",
        f"{base_url}/admin/tasks/{args.workspace}/tasks/{args.task_id}",
        args.token,
    )
    task = task_resp.get("task")
    if not task:
        raise RuntimeError("Task response missing task payload")
    etag = task.get("etag") if isinstance(task, dict) else None

    prompt = build_prompt(task)
    run_payload = {
        "projectId": args.workspace,
        "prompt": prompt,
        "maxTurns": 30,
        "session": {"policy": "new", "backendKind": "agent-sdk-session"},
        "metadata": {
            "origin": "webwrkq-triage",
            "taskId": task.get("id"),
            "taskSlug": task.get("path"),
            "taskTitle": task.get("title"),
        },
        "mode": "detached",
    }

    run_resp = http_json("POST", f"{base_url}/admin/runs", args.token, run_payload)
    run_id = run_resp.get("runId") or run_resp.get("run", {}).get("runId") or run_resp.get("id")
    session_id = run_resp.get("sessionId") or run_resp.get("run", {}).get("sessionId")
    if not run_id:
        raise RuntimeError(f"Run creation failed: {run_resp}")

    initial_status = map_run_status(run_resp.get("status") or "queued") or "queued"
    updated_task, updated_etag = patch_task(
        base_url,
        args.token,
        args.workspace,
        args.task_id,
        etag,
        {
            "cp_project_id": args.workspace,
            "cp_run_id": run_id,
            "cp_session_id": session_id,
            "run_status": initial_status,
        },
    )
    if updated_task and isinstance(updated_task, dict):
        etag = updated_task.get("etag", etag)
    elif isinstance(updated_etag, int):
        etag = updated_etag

    if args.post_session_comment and session_id:
        http_json(
            "POST",
            f"{base_url}/admin/tasks/{args.workspace}/tasks/{args.task_id}/comments",
            args.token,
            {"body": f"cpSessionId: {session_id}"},
        )

    start = time.time()
    detail: Dict[str, Any] = {}
    interval = 1.0
    while True:
        detail = http_json("GET", f"{base_url}/admin/runs/{run_id}", args.token)
        status = detail.get("status") or ""
        if status not in ("queued", "running"):
            break
        if time.time() - start > args.timeout:
            break
        time.sleep(interval)
        interval = min(interval * 1.5, 5.0)

    comment = format_run_result(detail)
    http_json(
        "POST",
        f"{base_url}/admin/tasks/{args.workspace}/tasks/{args.task_id}/comments",
        args.token,
        {"body": comment},
    )

    final_status = map_run_status(detail.get("status") if isinstance(detail, dict) else None)
    if final_status:
        update_fields: Dict[str, Any] = {"run_status": final_status}
        if isinstance(detail, dict) and detail.get("sdkSessionId"):
            update_fields["sdk_session_id"] = detail.get("sdkSessionId")
        updated_task, updated_etag = patch_task(
            base_url,
            args.token,
            args.workspace,
            args.task_id,
            etag,
            update_fields,
        )
        if updated_task and isinstance(updated_task, dict):
            etag = updated_task.get("etag", etag)
        elif isinstance(updated_etag, int):
            etag = updated_etag

    print(f"Posted async triage comment for run {run_id}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001 - CLI tool
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
