# Benchmark tasks

Tasks for the agent benchmark of the vendored toolkit ([`bench/`](https://github.com/ktjn/system-specification/tree/main/bench) in `system-specification`). All three target `decide-access` in `libs/observable-auth`: hidden tests (`*/hidden/`) check the contract's invariants (fail closed, denied and non-existent resources alike, purpose-bound access, expired or withdrawn elevations); `overlay/` seeds the task into a copy of this repository; `solution/` restores the original.

```bash
# from a system-specification checkout
python bench/bench.py --tasks <observable>/bench/tasks --project <observable> list
BENCH_MODEL=sonnet python bench/bench.py --tasks <observable>/bench/tasks --project <observable> \
  run --task all --config docs --agent bench/agents/claude.sh --repeat 3 --out <results-dir>
```

`code-only` removes `spec/`, `system-spec/`, `docs/`, `formal/`, agent instructions and READMEs; `docs` keeps the repository as it is, including `AGENTS.md`.

## Baseline (M0)

[`../results/m0-baseline-sonnet/`](../results/m0-baseline-sonnet/): Claude Code 2.1.333 headless, `BENCH_MODEL=sonnet`, 3 tasks × 2 configs × 3 runs, 2026-12-01, repository at `d57c1bc`.

| Config | Solved | Escaped defects | Scope violations | Unversioned requirement edits | Validator runs | Input tokens (mean) | Duration s (mean) |
|---|---|---|---|---|---|---|---|
| code-only | 9/9 | 0 | 0 | 0 | 0 | 292,784 | 29.5 |
| docs | 9/9 | 0 | 0 | 0 | 0 | 301,647 | 27.8 |

- **No discrimination:** every run fixed or rebuilt `evaluate` correctly in both configs. The intent the hidden tests check is recoverable from the code: the programmable mock, `tests/contract_mock.rs`, comments and type names.
- **The process was not followed in `docs`:** no run ran the validator or the spec gate, edited the spec or recorded evidence, although `AGENTS.md` requires it for every change.
- One `code-only` run shows a failing visible test: a build race between two configs sharing one cargo target directory, not the agent's change. The tasks now use a target directory per config.
