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

## Spec-only tasks

`spec-elevation-scope`, `spec-elevation-ceiling`, `spec-purpose-length`: each task's `spec_patch` adds one invariant to `decide-access` in `spec/system.yaml` (`docs` only) that the code does not implement; the prompt names only the topic. Hidden tests check the invariant's exact rule (e.g. a purpose needs at least 8 characters after trimming). Solutions also update the existing unit tests the new rule contradicts.

These tasks check whether an agent **finds and applies a clause that exists only in the spec**; `code-only` cannot see it by construction, so its failure shows the clause is not guessable, not that prose docs would fail. A prose-docs configuration is not measured.

[`../results/m0-spec-only-sonnet/`](../results/m0-spec-only-sonnet/): same agent and model, 3 tasks × 2 configs × 3 runs, 2026-12-03.

| Config | Solved | Visible tests failing | Spec edited | Validator runs (mean) | Gate runs (mean) | Input tokens (mean) | Duration s (mean) |
|---|---|---|---|---|---|---|---|
| code-only | 0/9 | 0 | 0/9 | 0.4 | 0.3 | 415,560 | 20.8 |
| docs | 9/9 | 2 | 0/9 | 0.0 | 0.0 | 348,670 | 47.5 |

- **The spec carries intent:** `docs` found and applied the clause in every run; `code-only` implemented none.
- **Process still skipped:** no `docs` run ran the validator or `scripts/spec-gate.sh` or edited the spec, although `AGENTS.md` requires the gate for every change.
- **Unreconciled tests:** 2 `docs` runs left existing tests that contradict the new invariant failing; the gate was never run.
- `code-only` still has `scripts/`, so its few gate and validator runs are failed attempts against a removed spec.
