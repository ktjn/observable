---
name: modelable
description: Derive Modelable `.mdl` from a component's metamodel data_models to generate typed artifacts and record independently verified compatibility results as metamodel Evidence. Use at implementation (greenfield phase 9) and before publishing a new data model version (incl. brownfield Level 2); not for specification, where data_models are authoritative. Where `.mdl` files already exist and drive code generation (brownfield), compare them with `data_models` instead of regenerating them (§ Direction).
---

# Modelable Data Contracts

Rules: [constitution § Data Contracts](../../../CONSTITUTION.md#data-contracts). Format: [`spec.md`](../../../spec.md) §§ 5, 8. Tool: [Modelable](https://github.com/ktjn/modelable).

## Direction

- **Greenfield**: `data_models` in the metamodel YAML are the source of truth; `.mdl` is a derived implementation artifact kept with the component's code. Follow § Steps.
- **Brownfield, `.mdl` authoritative**: hand-maintained `.mdl` files predate the spec and the build generates code from them; `data_models` were read from them. Do **not** regenerate them (Steps 1 and 6 would overwrite the authority with a copy). Follow § Brownfield.
- Say which direction applies per data model (a note on the model or in the intake); a mixed system can have both.

## Inputs

- Target `data_models` entries (validated with `metamodel.py`): `id`, `version`, `owner`, `fields`, `classification`, `derived_from`.
- Requirement(s) to verify, with `criteria`.
- Brownfield: existing schemas or DDL (`modelable import`) to compare against `data_models`.

## Mapping

| Metamodel | `.mdl` |
|---|---|
| `owner` (component ID) | `domain` with `owner: "<component>"` |
| `id`, `version` `"N.0"` | `entity`/`event`/`value` `<Name> @ N (additive)`; `(breaking)` when the major bump removes or retypes a field (the change kind is required) |
| `fields` | Typed fields; exactly one `@key` for entities |
| `classification` | `@classification("…")`/`@pii` on fields; model level = strictest field. `open` → `public`; `secret` → `restricted` |
| `derived_from` | `projection … from <src> @ N` / `join <src> @ N`; fields use `<-` or `=` |

## Steps

1. **Derive**: one `domain` per owning component; exactly the fields of `data_models`, never more.
   - Annotate `@pii`/`@classification` explicitly on every projection field; it is not inherited by generated artifacts.
2. **Validate**: `modelable validate <dir> --strict`.
3. **Lineage**: `modelable lineage <domain>.<Projection>@N --path <dir>`; sources must match `derived_from`, otherwise fix the metamodel first.
4. **Compatibility** (new version). Use `modelable diff`, `modelable validate-compat`, and `modelable impact` as advisory pre-checks. Identify affected consumers, including indirect consumers. Record which old and new producers and consumers must interoperate for requests, replies, and events. Check each required direction with a format-native compatibility validator or executable contract tests against deployed and proposed versions. Test semantic changes such as defaults, predicates, derivations, and tightened constraints. For confirmed breaking changes, bump the `data_models` major version and run `metamodel.py --impact <id>`.
5. **Generate**: `modelable compile <dir> --target <target> --out <dir>`; keep `modelable-artifact-manifest.json`.
6. **Drift** (greenfield direction): any change starts in `data_models`; regenerate `.mdl` and artifacts, never edit them first.

## Brownfield

When `.mdl` (or other schemas) already exist and generate code:

1. **Compare, don't regenerate**: check each `.mdl` entity against its `data_models` entry: id and `@ N` ↔ `version`, fields and types, `@key`, `domain owner` ↔ `owner`, `@pii`/`@classification` ↔ `classification` (strictest field), projections ↔ `derived_from`. Run `modelable validate <dir> --strict` and `modelable lineage` as in Steps 2–3. Set `schema_path: <file>.mdl#<Type>` for field-name drift checks. Use `system.field_naming: normalized` when the spec uses `snake_case` and the `.mdl` uses `camelCase`. Bind generated JSON Schema only after completing the schema checks below. Drift checks compare field names for either format. Independently compare field types and constraints against `data_models`.
2. **Resolve each difference as drift**: the `.mdl` is the authority, so correct `data_models` (and run `metamodel.py --impact <data-model>`); change the `.mdl` only through the project's own change process, then update `data_models` to match. A difference you cannot explain is a finding, not something to overwrite.
3. **Compatibility**. Follow the Compatibility step above for the deployed and proposed versions.
4. **Hand over** to `data_models` (Greenfield direction) with the owning team's agreement. Regenerate the `.mdl` files once from `data_models` and compare their fields and types directly against the authoritative `.mdl`. Require byte-equal generated artifacts or validate each artifact difference with the applicable contract checks in the Compatibility step above. Record the evidence and decision before switching the build to the regenerated files.

## Before Publication

- Validate emitted schemas with an independent validator for the declared dialect before binding them through `schema_path` or recording passing evidence. Verify reference resolution and run valid and invalid boundary payloads, including precision and scale where required.
- Use explicit allowlists such as `pick` for exposed payloads, including generated replies. Trace classified data through predicates and indirect derivations. Inspect the emitted schemas and test payloads for unauthorized exposure even when strict validation passes.
- Generate and validate every required target. Compile emitted code with its target compiler and execute relevant cross-runtime round trips. Block publication when any required check fails or remains unverified.

## Evidence

- Attach advisory output as context. Set `passed: true` only when an independent format-native check or executable contract test establishes the applicable compatibility criterion.
- Record executable serializer and payload checks as `test`. Record static artifact review and a clean brownfield comparison as `inspection`.
- `provenance` identifies the command and sources; keep tool version and output with it ([`spec.md` § 8](../../../spec.md#8-verification)).
- Model changes invalidate the evidence; rerun after `--impact <data-model>`.

## Notes

- Requires Python 3.14: `uvx modelable` (verified with 1.16.0).
- `(additive)` versions reject removals; declare breaking versions explicitly.

## Prompt

"Derive `.mdl` for `<data-model>` from its `data_models` entry; one domain per owner, no invented fields, explicit `@pii`/`@classification` on every field and projection field; then compile to `<target>`."
