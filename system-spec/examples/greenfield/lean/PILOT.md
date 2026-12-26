# Lean inventory pilot

The [pilot specification](spec.yaml) uses a scoped snapshot of `req-reserve-conc@1.0` from the [commerce walkthrough](../spec.yaml). Its [verification gate](../../../CONSTITUTION.md#gate-decision-record) covers one in-memory inventory item and the concurrency criterion.

## Run

With Bash, Elan and uv on PATH, run from the repository root or toolkit export.

```sh
bash examples/greenfield/lean/verify.sh
```

The [Lean workflow](../../../.github/workflows/lean-pilot.yml) runs the same command. It rebuilds the proof under the [pinned toolchain](lean-toolchain), compares its axiom audit with the [recorded result](axioms.summary), runs correspondence tests and checks both the evidence hashes and the fresh JUnit report.

## Verification gate record

| Record | Result |
|---|---|
| Scope | `req-reserve-conc@1.0` for one stock bucket. Artifact revisions are the SHA-256 digests in [the evidence records](spec.yaml). |
| Proof | [`Inventory.stockNeverOversold`](Inventory.lean) proves that accepted quantities plus remaining stock equal initial stock after any finite sequence, with no bound on quantities or sequence length. The other theorems characterize acceptance and rejection. |
| Assumptions | Nonnegative integer initial stock, positive integer requests, one known product, and atomic reservations. Rejected requests leave stock unchanged. HTTP, persistence, retry/idempotency and multiple products are outside the pilot scope. |
| Correspondence | The [Python pilot](inventory.py) holds one lock for the check and decrement. [Two tests](test_inventory.py) compare its public outcomes and remaining stock with the Lean model, including a history from three concurrent callers. The tests sample executions. Implementation-wide linearizability remains unproved. |
| Responsibility | Codex prepared and reviewed the pilot artifacts. The project maintainer owns any decision to adopt this method for a product. |
| Outcome | Pass for the standalone pilot on the local run recorded in the evidence. Product and release acceptance remain open. |
| Reverification | When the commerce requirement changes, review whether to update the pilot snapshot. When the pilot criterion, theorem, assumptions or implementation change, revisit the verification gate. Rerun both checks and record fresh evidence for the affected revision. |
