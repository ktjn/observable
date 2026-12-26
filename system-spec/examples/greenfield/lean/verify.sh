#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")"
reference=../../../reference-implementation
run_dir=$(mktemp -d)
trap 'rm -f -- "$run_dir/axioms.summary" "$run_dir/junit.xml"; rmdir -- "$run_dir"' EXIT

lean -DwarningAsError=true Inventory.lean | tee "$run_dir/axioms.summary"
axiom='(propext|Classical[.]choice|Quot[.]sound)'
if grep -Ev "^'[[:alnum:]_.]+' (does not depend on any axioms|depends on axioms: \[$axiom(, $axiom)*\])$" "$run_dir/axioms.summary"; then
  exit 1
fi
if ! grep -q "^'Inventory[.]stockNeverOversold' " "$run_dir/axioms.summary"; then
  printf '%s\n' 'Missing axiom audit for Inventory.stockNeverOversold' >&2
  exit 1
fi
diff -u axioms.summary "$run_dir/axioms.summary"

uv run --locked --project "$reference" pytest --rootdir=. -q -o junit_family=xunit1 --junitxml="$run_dir/junit.xml" test_inventory.py
uv run --locked --project "$reference" python "$reference/metamodel.py" spec.yaml \
  --stage verification --root . --check-artifacts
uv run --locked --project "$reference" python "$reference/metamodel.py" spec.yaml \
  --root . --check-report "$run_dir/junit.xml" --test-glob 'test_*.py'
uv run --locked --project "$reference" python "$reference/metamodel.py" spec.yaml --evidence-report
