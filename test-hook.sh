#!/usr/bin/env bash
echo '{"hook_event_name":"Notification","cwd":"/Users/lherron/projects/rex-rearch","message":"test ping from hook debug"}' | REX_TOKEN=dev REX_CP_URL=http://127.0.0.1:7420 REX_HOOK_DEBUG=1 node /Users/lherron/projects/rex-rearch/packages/hooks-bin/dist/index.js
