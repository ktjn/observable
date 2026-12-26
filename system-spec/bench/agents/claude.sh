#!/bin/sh
# Claude Code headless adapter: bench.py runs it in the workspace with the task file as $1.
# BENCH_MODEL selects the model (default: the CLI default). Writes $BENCH_OUT/usage.json and
# $BENCH_OUT/commands.log (one Bash command per line, newlines folded) for the process measures.
set -eu
out=$(mktemp)
claude -p "Do the task described in TASK.md. Work only in this directory." \
  --output-format stream-json --verbose --permission-mode acceptEdits \
  --allowedTools "Bash Read Edit Write Glob Grep" \
  ${BENCH_MODEL:+--model "$BENCH_MODEL"} < /dev/null > "$out"
cp "$out" "$BENCH_OUT/agent.jsonl"
python3 - "$out" "$BENCH_OUT" <<'PY'
import json, sys
ev = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
cmds = [" ".join(str(c["input"].get("command", "")).split()) for e in ev if e.get("type") == "assistant"
        for c in e["message"]["content"] if c.get("type") == "tool_use" and c["name"] == "Bash"]
open(sys.argv[2] + "/commands.log", "w").write("".join(c + "\n" for c in cmds))
u = next(e for e in reversed(ev) if e.get("type") == "result")["usage"]
json.dump({"input_tokens": u["input_tokens"] + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0), "output_tokens": u["output_tokens"]}, open(sys.argv[2] + "/usage.json", "w"))
PY
