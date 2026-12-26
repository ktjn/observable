"""reserve-inventory contract: success decrements, shortage and invalid input leave stock unchanged."""
import importlib
import pytest
import src.inventory.api as api


@pytest.fixture(autouse=True)
def fresh():
    importlib.reload(api)


def test_success_decrements():
    assert api.reserve("p1", 3) is True and api.STOCK["p1"] == 0


def test_shortage_leaves_stock():
    assert api.reserve("p1", 4) is False and api.STOCK["p1"] == 3


def test_unknown_product_is_not_reserved():
    assert api.reserve("nope", 1) is False


@pytest.mark.parametrize("qty", [0, -2])
def test_nonpositive_quantity_is_not_reserved(qty):
    assert api.reserve("p1", qty) is not True and api.STOCK["p1"] == 3


def test_stock_never_negative():
    for q in (2, 2, 1, 1):
        api.reserve("p1", q)
    assert api.STOCK["p1"] == 0
