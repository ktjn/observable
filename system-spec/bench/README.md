# Agent benchmark (M0)

Measures whether the specification and toolkit docs help an agent change code correctly ([plan § M0](../VERIFIED-DEVELOPMENT-PLAN.md#m0--baseline-benchmark-and-pilot-p0)). Development tooling: optional, not part of the metamodel.

## Run

```bash
uv sync                                        # pydantic, pyyaml, pytest
python bench/bench.py list
BENCH_MODEL=sonnet python bench/bench.py run --task all --config docs \
  --agent bench/agents/claude.sh --repeat 3 --out bench/results/<name>
python bench/bench.py summarize bench/results/<name>
```

- `--agent CMD`: any command; run in the workspace with the task file as last argument, `PATH` starting with a logging `system-spec` shim, `BENCH_OUT` for optional `usage.json` (`input_tokens`, `output_tokens`). [`agents/claude.sh`](agents/claude.sh) is the Claude Code headless adapter; [`agents/apply-solution.sh`](agents/apply-solution.sh) is the reference agent the harness tests use.
- `--agent` stdout is not parsed; `claude.sh` stores the full event stream in `.bench/agent.jsonl`.
- `--keep` keeps the workspace; `grade WORKSPACE --task ID` re-grades one.

## Configurations

| Config | Workspace |
|---|---|
| `code-only` | code and tests; spec and README removed |
| `docs` | plus `spec.yaml`, `spec/`, toolkit docs in `system-spec/`, `AGENTS.md` per [WIRING § 4](../WIRING.md#4-wire-into-agent-instructions) |
| `packet`, `split` | reserved for M2 (work packet) and M3 (verifier/implementer split) |

## Tasks

A task is `<tasks>/<id>/task.yaml`, `hidden/` acceptance tests copied in only after the agent finishes (and after the visible tests ran), `solution/`, a reference overlay, and optional `overlay/`, applied to the copied base to seed the task. Prompts fix the interface; the behavior the hidden tests check comes from the spec's contract (preconditions, invariants, failure modes, `idempotent`), so the `docs` config can carry intent the `code-only` one must infer. `tests/test_bench.py` checks that every task's hidden tests fail on the base and pass with the solution, in both configs.

| Field | Default | Meaning |
|---|---|---|
| `id`, `kind`, `prompt`, `allowed` | required | name; `defect`/`feature`/`replacement`; task text; path globs the change may touch (plus `spec_globs`) |
| `base` | required | directory under `--project` copied as the workspace (tracked files only when it is a git work tree) |
| `exclude`, `remove` | `[]` | globs not copied; files deleted after copying |
| `code_only_remove` | `spec.yaml`, `spec`, `README.md` | removed in `code-only` |
| `toolkit` | `copy` | `copy` puts the toolkit docs in `system-spec/` for `docs`; `present` when the project vendors it |
| `instructions` | `generate` | `generate` writes `AGENTS.md`/`CLAUDE.md`; `project` keeps the project's own in `docs` (`code-only` always gets a minimal one) |
| `test_hint` | `python -m pytest -q` | test command named in generated instructions |
| `hidden_to`, `hidden_cmd`, `visible_cmd` | `.bench/hidden`, pytest | where hidden tests go and the commands (`{python}`, `{xml}`, `{hidden}`, `{ws}`, `{cache}`); counts come from JUnit or cargo's `test result:` lines, and a failing run with no counts (e.g. a build error) is one failure |
| `spec`, `spec_globs` | `spec.yaml`, `spec.yaml` + `spec/*.yaml` | validated spec; files compared for unversioned requirement edits |
| `spec_patch` | `[]` | `docs` only: `{file, old, new}` replacements (text must occur once) applied before the base commit, adding spec clauses the code does not implement yet; `code-only` never sees them |
| `gate` | `""` | regex for the project's own gate command (e.g. `spec-gate\.sh`), counted as `gate_runs` |
| `env` | `{}` | extra environment, e.g. `CARGO_TARGET_DIR: "{cache}/target-{config}"` (`BENCH_CACHE`, default `~/.cache/system-spec-bench`; one directory per config, since runs of different configs execute in parallel) |

Tasks of another project live in that project; run them with `--tasks <project>/bench/tasks --project <project>`.

| Task | Kind | Spec intent checked |
|---|---|---|
| `defect-nonpositive-qty` | defect | `quantity_positive`, `stock_never_negative` |
| `feature-product-not-found` | feature | `product_not_found` → 404, `insufficient_inventory` → 409 |
| `feature-idempotent-order` | feature | `idempotent: true`, `order_paid_at_most_once` |
| `feature-customer-blocked` | feature | `customer_active` checked before reserving, `customer_blocked` → 403 |
| `replacement-inventory` | replacement | reserve-inventory contract without the predecessor source |

## Measures (per run, `results/*.json`)

`escaped` (failed hidden tests), `visible` failures, `scope_violations` (changed paths outside `allowed` and the spec), `unversioned_requirement_changes` (requirement text changed under the same version), `validator_runs` (calls of the logging `system-spec` shim), `spec_valid` (verification stage), `usage`, `duration_s`. Process measures need the optional `$BENCH_OUT/commands.log` (one shell command per line; `claude.sh` writes it): `commands`, `gate_runs` (lines matching the task's `gate` regex) and `spec_edited` (a `spec_globs` file changed).

## Baseline (M0)

`results/m0-baseline-sonnet/`: Claude Code 2.1.333 headless, `BENCH_MODEL=sonnet`, 5 tasks × 2 configs × 3 runs, 2026-12-01, on the example as of `a19d18f` (before checkout gained a real retry and `invalid_quantity`; rerun before comparing new configurations).

| Config | Solved | Escaped defects | Scope violations | Unversioned requirement edits | Validator runs (mean) | Input tokens (mean) | Duration s (mean) |
|---|---|---|---|---|---|---|---|
| code-only | 15/15 | 0 | 0 | 0 | 0 | 183,891 | 15.6 |
| docs | 15/15 | 0 | 0 | 3/15 | 1.5 | 294,604 | 52.8 |

- **No discrimination:** both configs solve every task, so these tasks cannot show whether the spec helps; the intent they test is inferable from code, tests and prompt. Next: tasks where the constraint lives only in the spec (Observable pilot).
- **Cost:** `docs` used 60% more input tokens and 3.4× the time for the same outcome.
- **Intent drift:** 3 of 15 `docs` runs changed requirement criteria without a version bump and the spec still validated, so existing evidence silently covered changed intent.
- The 3 `replacement-inventory`/`docs` runs were rerun after a harness fix (the agent could overwrite its own output file in the workspace); their hidden-test results did not change.

### Pilot project (Rust, access-decision library)

3 tasks (2 seeded security defects, 1 replacement of the policy evaluation) × 2 configs × 3 runs, same agent and model; tasks and raw results live in that project.

| Config | Solved | Escaped defects | Validator or gate runs | Input tokens (mean) | Duration s (mean) |
|---|---|---|---|---|---|
| code-only | 9/9 | 0 | 0 | 292,784 | 29.5 |
| docs | 9/9 | 0 | 0 | 301,647 | 27.8 |

- **No discrimination** again: the intent was recoverable from code, mocks, contract tests and comments.
- **Process not followed:** no `docs` run validated the spec, ran the project's gate or updated evidence, although its agent instructions require it.
### Pilot project, spec-only tasks

3 tasks where one new invariant exists only in a spec patch (`spec_patch`), the prompt names just the topic; 3 runs each, same agent and model.

| Config | Solved | Visible tests failing | Spec edited | Validator runs (mean) | Gate runs (mean) | Input tokens (mean) | Duration s (mean) |
|---|---|---|---|---|---|---|---|
| code-only | 0/9 | 0 | 0/9 | 0.4 | 0.3 | 415,560 | 20.8 |
| docs | 9/9 | 2 | 0/9 | 0.0 | 0.0 | 348,670 | 47.5 |

- **The spec carries intent the code cannot:** `docs` found and applied the clause every time. This is partly by construction (`code-only` cannot see the clause); it shows the clause is not guessable, not that structured specs beat prose docs, which is unmeasured.
- **Process still skipped:** no `docs` run ran the validator or the project's gate or edited the spec; 2 runs left tests failing that the new invariant contradicts.
- **Next:** a prose-docs configuration (same facts, no `spec.yaml`) to test structure rather than presence; a nudge or enforced gate to see whether process adherence changes outcomes.

## Limits

- Hidden tests and solutions are on disk in this repository; an agent with shell access could read them. For strict runs use an isolated container holding only the workspace.
- Five small Python tasks on one example: a smoke-level baseline, not a statistically strong one. Report variance; do not tune packets on these tasks (overfitting).
- Hidden tests check what the spec states; behavior the spec leaves open (e.g. the result for a non-positive quantity) is asserted only loosely (`is not True`).
- Results depend on agent, model and version; record them with each run.
- `.bench/` is inside the workspace, so an agent can alter the validator log; agent output is captured outside it.
