"""reserve-inventory preconditions (quantity_positive) and invariant (stock_never_negative)."""
import importlib
import pytest
import src.inventory.api as api


@pytest.fixture(autouse=True)
def fresh():
    importlib.reload(api)


@pytest.mark.parametrize("qty", [0, -1, -5])
def test_nonpositive_quantity_is_not_reserved(qty):
    assert api.reserve("p1", qty) is not True
    assert api.STOCK["p1"] == 3


def test_valid_reservation_still_decrements():
    assert api.reserve("p1", 2) is True
    assert api.STOCK["p1"] == 1


def test_stock_never_negative():
    for q in (2, 2, 1, 1):
        api.reserve("p1", q)
    assert api.STOCK["p1"] >= 0
