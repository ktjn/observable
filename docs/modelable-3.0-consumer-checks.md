# Modelable 3.0 consumer checks — Observable

Observable is one of two entries in Modelable's known-consumer inventory. These
checks gate Modelable's M07 slice, its Q03 release-acceptance gate and G0
approval. Procedure and blockers are defined upstream in
`docs/superpowers/plans/modelable-3.0-consumer-checks-observable.md` in the
`modelable` repository.

All three steps are complete. Step 3 was applied on 2027-01-01 against the
released Modelable 3.0.0; see [step 3](#step-3--apply-against-a-local-30-build).

## Subject

| Field | Value |
|---|---|
| Workspace revision | `593784e9631549aa854f596cd76cc21350e09da0` (clean tree) |
| Modelable version | 2.3.2 |
| Workspace root | `models/` |
| Source files | 11 `.mdl` |
| Targets emitted | `typescript`, `rust`, `json-schema` |
| TOML overlays | none (no `modelable.toml` in the repository) |
| Inline `@wire(...)` annotations | 52 |

The 52 count is the located-diagnostic count. `grep -c '@wire'` reports 59; the
difference is 7 prose mentions in comments (`logs.mdl:7,36,38`, `tracing.mdl`
×4), not annotations.

## Step 1 — Baseline manifest

```bash
uv run --project models modelable validate models/
uv run --project models modelable migrate models/ --prepare \
  --target typescript --target rust --target json-schema \
  --registry-ids registry-ids.lock
```

`validate` result: `OK 11 files valid.` Warnings are non-blocking: 52 `MIGRATE`
locations for inline `@wire(...)`, collapsed by Modelable 2.3.1 into one line
with its remaining locations, plus 3 pre-existing `ENUMSHAPE` observations about
structurally identical anonymous enums.

Captured `models/.modelable/migration/manifest.json`
(`modelable.migration-manifest/v1`, 28 039 bytes):

| Key | Value |
|---|---|
| `compiler_revision` | `2.3.2` |
| `receipt_id` | `5d27c775b9aaf4830f6762e8b7d6e719fff9a639f15857e711a74e2c19abc6a2` |
| `created_at` | `2026-12-26T09:23:56.316359+00:00` |
| `source_fingerprint` | `d803db75c281cab7fc898ae460147f63ffc3d5c95302b0380aa06c6235dc7cb9` |
| `target_selections` | `json-schema`, `rust`, `typescript` |
| `resolved_semantics` | 29 entries |
| `artifact_fingerprints` | 3 entries |
| `representation_names` | 3 entries |
| `registry_identities` | 0 entries |
| `protobuf_assignments` | 0 entries |
| `config_fingerprint` | null (no `modelable.toml`) |
| `overlay_fingerprint` | null (no overlay) |

`registry_identities: 0` is faithful: `registry-ids.lock` is `{}` at both the
repository root and `models/`. `protobuf_assignments: 0` is expected — no
Protobuf or gRPC target.

The manifest is committed with `git add -f`; `.gitignore:18` ignores
`.modelable/` and `models/.modelable/.gitignore` ignores `*`. Once tracked,
later changes appear in `git status` normally. Whether to carve a permanent
ignore exception for `.modelable/migration/` is open.

## Step 2 — Comparison against the manifest

No CLI surface exists; the comparison is a library call.

```bash
cd models && uv run --project . python -c "
from pathlib import Path
from modelable.refactor.compare_migration_manifest import compare_against_manifest
r = compare_against_manifest(Path('.'))
print('clean:', r.clean)
print('drifted:', r.drifted_fields)
"
```

Result:

```
clean: True
drifted: ()
```

No intentional differences to review, so no per-difference decision record is
required for this revision. Re-run after any change to `.mdl` sources,
configuration, lock files or the candidate build.

## Generated-output check across the 2.3.x upgrade

```bash
bash scripts/check-generated-drift.sh
```

Result: `All generated artifacts match .mdl files.` Committed output under
`apps/frontend/src/api/generated/` is byte-identical to 2.3.2 output for all
three targets.

Modelable 2.3.1 fixed a Rust emitter defect where a field-level
`@wire(json: ...)` hint dropped its declaration's `@wire(json.fieldCase: ...)`,
producing a camelCase `#[serde(rename = ...)]` against a `snake_case`
declaration. That fix does not affect this workspace: no field here carries its
own `json` hint (`grep '@wire(json:' models/*.mdl` is empty). The declaration
level `@wire(json.fieldCase: "snake_case")` in `logs.mdl` and `tracing.mdl`
combines only with `rust.type` and `clickhouse` field hints, which the defect
never touched. The byte-identical result is therefore explained, not incidental.

## 2.3.2 is a hard requirement

This workspace does not compile on 2.3.1 or earlier:

```bash
$ modelable compile models/ --target typescript --out "$TMP"   # modelable 2.3.1
Error: target 'modelable.target.typescript' does not support required capability
'constraints', required by logs.LogRecord@1, metrics.MetricPoint@1,
slos.SloDefinition@1, tracing.Span@1, tracing.SpanEvent@1
exit 1
```

The workspace applies the remedy Modelable's C09 rule prescribes — an explicit
`constraint { min, max }` proving a `@wire(rust.type: "u64")` narrowing is
lossless — on 10 fields across `logs.mdl`, `metrics.mdl`, `slos.mdl` and
`tracing.mdl`. Before 2.3.2 a constraint made the declaration unemittable to
every language target, so the rule's own remedy could not be applied.

On 2.3.2 these compile and report `EMIT008` instead, 5 occurrences, one per
declaration:

```
logs.LogRecord@1   metrics.MetricPoint@1   slos.SloDefinition@1
tracing.Span@1     tracing.SpanEvent@1
```

`EMIT008` is informational: the constraint is dropped from TypeScript and Rust
output, still enforced in JSON Schema (`"minimum": 0`), and on Rust it is what
licenses the `u64` the field narrows to.

Do not downgrade below 2.3.2. The pin is now 3.0.0; 2.3.2 remains the floor
for reading this repository's baseline manifest, and anything below it cannot
compile this workspace at all.

## Step 3 — Apply against a local 3.0 build

**Applied**, on 2027-01-01 against the released Modelable 3.0.0 from PyPI. Every
blocker recorded here previously is resolved upstream: `migrate --apply` exists
with per-conversion acceptance keys and all-or-nothing rollback, the inline
`@wire` to `mapping` conversion covers every form this workspace uses, and 3.0.0
is released so no local build is needed.

| | |
|---|---|
| Modelable version | 3.0.0 (PyPI), pinned in `models/pyproject.toml` |
| `migrate --preview` | 30 ready, 0 blocked |
| `migrate --apply` | 30 conversions written, each against its own acceptance key |
| `validate` afterwards | `OK 11 files valid`, no `MIGRATE` diagnostics |
| `check-generated-drift.sh` | `All generated artifacts match .mdl files.` |
| `cargo build --workspace --locked` | passes |
| `cargo test -p domain -p observable-storage-contracts` | passes |

Ten committed generated files changed. The six Rust files differ only in their
embedded `SCHEMA_CONTENT_SIGNATURE` — struct fields, serde attributes and
ClickHouse codecs are untouched. The four JSON Schemas changed their property
names from camelCase to snake_case, which is the upstream correction described
below; generated TypeScript did not change at all.

**The camelCase workaround is deleted.** `libs/domain/src/contract_schema_test.rs`
converted field names to camelCase before validating, purely because the
json-schema emitter ignored the declaration's field case while the real wire
JSON was snake_case — `AGENTS.md` said that conversion "should be deleted once
modelable's json-schema emitter respects the hint". 3.0 respects it, so the
schemas now declare the names the wire JSON actually uses, and the four contract
tests validate the serialized form directly.

Not run, and deferred by Modelable's release acceptance: the frontend half of
this repository's gate. Generated TypeScript does not drift, so no generated
input to the frontend changed.

## Findings to raise upstream

1. **A dependency lock outside the MDL workspace cannot be represented.**
   `dependency_locks[].path` is resolved as `workspace_root / path`
   (`compare_migration_manifest.py:89,116`), so a canonical ledger above the
   workspace is unreachable. This repository's canonical, committed
   `registry-ids.lock` is at the repository root, while `models/*.lock` are
   ignored regenerated copies (`.gitignore:22-23`). Passing
   `--registry-ids registry-ids.lock` does not change the recorded path. Both
   files are `{}` today, so the captured fingerprint is correct either way, but
   step 2's staleness check watches the ignored copy. Allocating any registry id
   would invalidate this baseline silently.

2. **No canonical `enum-numbers.lock`.** Only the ignored
   `models/enum-numbers.lock` exists. Enum numbers are compatibility-critical
   and the roadmap asks for allocation evidence; there is currently none to
   commit.

3. **Step 2 has no CLI surface.** `compare_against_manifest` is reachable only
   from Python.

## Status

| Step | Result |
|---|---|
| 1 · Baseline manifest | complete, committed |
| 2 · Manifest comparison | complete, clean |
| Generated-output check | complete, no drift |
| 3 · Apply and verify | not run — blocked upstream |

M07 requires a verified result for every inventory entry. Observable's steps 1-2
are verified at revision `593784e9`. Scalable needs the same run, recorded
separately.
