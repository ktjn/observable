import Lean

namespace Inventory

def reserve (stock quantity : Nat) : Option Nat :=
  if 0 < quantity ∧ quantity ≤ stock then some (stock - quantity) else none

theorem reserveAccepted (stock quantity remaining : Nat) :
    reserve stock quantity = some remaining ↔ 0 < quantity ∧ quantity + remaining = stock := by
  by_cases valid : 0 < quantity ∧ quantity ≤ stock <;> simp [reserve, valid] <;> omega

theorem reserveRejected (stock quantity : Nat) :
    reserve stock quantity = none ↔ quantity = 0 ∨ stock < quantity := by
  by_cases valid : 0 < quantity ∧ quantity ≤ stock <;> simp [reserve, valid] <;> omega

structure History where
  remaining : Nat
  receipts : List (Option Nat)

def run (stock : Nat) : List Nat → History
  | [] => ⟨stock, []⟩
  | quantity :: rest =>
    match reserve stock quantity with
    | none =>
      let tail := run stock rest
      ⟨tail.remaining, none :: tail.receipts⟩
    | some nextStock =>
      let tail := run nextStock rest
      ⟨tail.remaining, some quantity :: tail.receipts⟩

def totalReserved : List (Option Nat) → Nat
  | [] => 0
  | receipt :: rest => receipt.getD 0 + totalReserved rest

theorem stockNeverOversold (initialStock : Nat) (requests : List Nat) :
    (run initialStock requests).remaining + totalReserved (run initialStock requests).receipts =
      initialStock := by
  induction requests generalizing initialStock with
  | nil => simp [run, totalReserved]
  | cons quantity rest ih =>
    by_cases valid : 0 < quantity ∧ quantity ≤ initialStock
    · have conserved := ih (initialStock - quantity)
      simp [run, reserve, valid, totalReserved]
      omega
    · simpa [run, reserve, valid, totalReserved] using ih initialStock

end Inventory

#print axioms Inventory.reserveAccepted
#print axioms Inventory.reserveRejected
#print axioms Inventory.stockNeverOversold

def main (args : List String) : IO Unit := do
  match args.mapM String.toNat? with
  | some (initialStock :: quantities) =>
    let history := Inventory.run initialStock quantities
    let result := Lean.Json.mkObj
      [("accepted", Lean.toJson (history.receipts.map Option.isSome)),
       ("remaining", Lean.toJson history.remaining)]
    IO.println result.compress
  | _ => throw (IO.userError "usage: lean --run Inventory.lean <stock> [<quantity> ...]")
