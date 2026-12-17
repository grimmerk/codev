#!/bin/bash
# CodeV session status hook — writes status for CodeV to watch
# Auto-managed by CodeV. Do not edit manually.
#
# Claude Code waits for this hook before it goes on (before it sends the
# prompt, for UserPromptSubmit) and drops it after its 5 s timeout. So it
# parses with bash builtins and starts only two processes, date and mv: on
# a machine short of memory each process start can take hundreds of ms.
# Written for /bin/bash 3.2 (macOS): no $EPOCHSECONDS, no printf %(%s)T.
IFS= read -r -d '' INPUT
NOW=''  # set once, below; never taken from the environment

# The first "name":"value" in the input, as `grep -o … | head -1` found it.
field() {
  local re="\"$1\":\"([^\"]*)\""
  if [[ $INPUT =~ $re ]]; then VALUE=${BASH_REMATCH[1]}; else VALUE=''; fi
}
# Escape for a JSON string: backslashes, then double quotes.
json_escape() {
  local s=${1//\\/\\\\}
  VALUE=${s//\"/\\\"}
}

field session_id; SESSION_ID=$VALUE
field hook_event_name; EVENT=$VALUE
field cwd; CWD=$VALUE

if [ -z "$SESSION_ID" ]; then exit 0; fi

STATUS_DIR="$HOME/.claude/codev-status"
[ -d "$STATUS_DIR" ] || mkdir -p "$STATUS_DIR"
json_escape "$CWD"; SAFE_CWD=$VALUE

# Track VS Code sessions in index file (for CodeV to discover closed sessions)
if [ "$CLAUDE_CODE_ENTRYPOINT" = "claude-vscode" ]; then
  VS_MARKER="$STATUS_DIR/.vs-$SESSION_ID"
  if [ ! -f "$VS_MARKER" ]; then
    : > "$VS_MARKER"
    NOW=$(date +%s)
    echo "{\"sessionId\":\"$SESSION_ID\",\"cwd\":\"$SAFE_CWD\",\"timestamp\":$NOW}" >> "$STATUS_DIR/vscode-sessions.jsonl"
  fi
fi

case "$EVENT" in
  UserPromptSubmit|SubagentStart) STATUS="working" ;;
  Stop)                          STATUS="idle" ;;
  PermissionRequest)             STATUS="needs-attention" ;;
  SessionEnd)
    rm -f "$STATUS_DIR/$SESSION_ID.json" "$STATUS_DIR/.vs-$SESSION_ID"
    exit 0 ;;
  *)                             STATUS="unknown" ;;
esac

# Atomic write via temp file + mv (the VS Code branch may have read the time)
[ -n "$NOW" ] || NOW=$(date +%s)
TMPFILE="$STATUS_DIR/.$SESSION_ID.tmp"
echo "{\"status\":\"$STATUS\",\"timestamp\":$NOW,\"cwd\":\"$SAFE_CWD\"}" > "$TMPFILE"
mv -f "$TMPFILE" "$STATUS_DIR/$SESSION_ID.json"
