import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from itertools import permutations
from pathlib import Path
from threading import Barrier
from time import perf_counter_ns
from typing import NamedTuple

from inventory import Inventory


class Reservation(NamedTuple):
    quantity: int
    accepted: bool
    invoked: int
    returned: int


def model_history(initial_stock, quantities):
    result = subprocess.run(
        [
            "lean",
            "-DwarningAsError=true",
            "--run",
            "Inventory.lean",
            str(initial_stock),
            *map(str, quantities),
        ],
        cwd=Path(__file__).parent,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return json.loads(result.stdout.splitlines()[-1])


def test_exact_stock_reservation_and_insufficient_stock(record_property):
    record_property("verifies", "req-reserve-conc@1.0")
    record_property("test", "test_inventory.py::test_exact_stock_reservation_and_insufficient_stock")
    initial_stock = 10**30
    quantities = (initial_stock + 1, initial_stock, 1)
    inventory = Inventory(initial_stock)

    outcomes = [inventory.reserve(quantity) for quantity in quantities]

    assert {"accepted": outcomes, "remaining": inventory.stock} == model_history(
        initial_stock, quantities
    ) == {"accepted": [False, True, False], "remaining": 0}


def test_concurrent_reservations_match_a_legal_serial_history(record_property):
    record_property("verifies", "req-reserve-conc@1.0")
    record_property("test", "test_inventory.py::test_concurrent_reservations_match_a_legal_serial_history")
    initial_stock = 8
    quantities = (3, 5, 6)
    inventory = Inventory(initial_stock)
    start = Barrier(len(quantities), timeout=5)

    def reserve(quantity):
        start.wait()
        invoked = perf_counter_ns()
        accepted = inventory.reserve(quantity)
        returned = perf_counter_ns()
        return Reservation(quantity, accepted, invoked, returned)

    with ThreadPoolExecutor(max_workers=len(quantities)) as executor:
        history = tuple(executor.map(reserve, quantities))

    for ordering in permutations(history):
        if any(
            earlier.invoked > later.returned
            for index, earlier in enumerate(ordering)
            for later in ordering[index + 1 :]
        ):
            continue
        expected = model_history(initial_stock, [entry.quantity for entry in ordering])
        observed = {"accepted": [entry.accepted for entry in ordering], "remaining": inventory.stock}
        if observed == expected:
            return

    raise AssertionError(f"No legal serial history for {history!r}, stock={inventory.stock}")
