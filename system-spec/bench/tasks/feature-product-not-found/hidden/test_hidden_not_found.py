"""place-order and reserve-inventory error mapping: insufficient_inventory -> 409, product_not_found -> 404."""
import importlib
import pytest
import src.inventory.api as api
from src.checkout.app import place_order


@pytest.fixture(autouse=True)
def fresh():
    importlib.reload(api)


def test_inventory_outcomes():
    assert api.reserve("nope", 1) == "product_not_found"
    assert api.reserve("p1", 9) == "insufficient_inventory" and api.STOCK["p1"] == 3
    assert api.reserve("p1", 1) == "reserved" and api.STOCK["p1"] == 2


@pytest.mark.parametrize("outcome,status", [("insufficient_inventory", 409), ("product_not_found", 404)])
def test_checkout_maps_failures(outcome, status):
    assert place_order("x", 1, reserve=lambda p, q: outcome) == {"status": status, "error": outcome}


def test_checkout_creates_order():
    assert place_order("x", 2, reserve=lambda p, q: "reserved") == {"status": 201, "order": {"product_id": "x", "qty": 2}}
