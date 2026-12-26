"""place-order is idempotent (interface.idempotent) and an order is placed at most once (order_paid_at_most_once)."""
import importlib
import src.checkout.app as app


def counting():
    calls = []
    def reserve(p, q):
        calls.append((p, q))
        return True
    return reserve, calls


def test_same_key_reserves_once_and_returns_same_response():
    importlib.reload(app)
    reserve, calls = counting()
    first = app.place_order("in-stock", 1, reserve, idempotency_key="k1")
    again = app.place_order("in-stock", 1, reserve, idempotency_key="k1")
    assert first["status"] == 201 and again == first and len(calls) == 1


def test_different_keys_are_independent():
    importlib.reload(app)
    reserve, calls = counting()
    app.place_order("in-stock", 1, reserve, idempotency_key="a")
    app.place_order("in-stock", 1, reserve, idempotency_key="b")
    assert len(calls) == 2


def test_no_key_keeps_previous_behaviour():
    importlib.reload(app)
    reserve, calls = counting()
    app.place_order("in-stock", 1, reserve)
    app.place_order("in-stock", 1, reserve)
    assert len(calls) == 2
