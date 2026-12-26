"""Checkout tests: depend on a fake of the required reserve-inventory contract, never on inventory code."""
from src.checkout.app import place_order
from tests.checkout.fakes.reserve_inventory import reserve


def test_place_order():
    assert place_order("in-stock", 1, reserve=reserve)["status"] == 201


def test_orders_api():
    assert place_order("in-stock", 9, reserve=reserve) == {"status": 409, "error": "insufficient_inventory"}


def test_unknown_product():
    assert place_order("other", 1, reserve=reserve) == {"status": 404, "error": "product_not_found"}


def test_order_serialization():
    assert set(place_order("in-stock", 1, reserve=reserve)["order"]) == {"product_id", "qty"}


def test_inventory_retry():
    calls = []
    def flaky(product_id, qty):
        calls.append(product_id)
        if len(calls) < 3:
            raise TimeoutError
        return reserve(product_id, qty)
    assert place_order("in-stock", 1, reserve=flaky)["status"] == 201 and len(calls) == 3


def test_inventory_retry_gives_up():
    def down(product_id, qty):
        raise TimeoutError
    try:
        place_order("in-stock", 1, reserve=down)
    except TimeoutError:
        pass
    else:
        raise AssertionError("timeout after the last attempt must surface")
