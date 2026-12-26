"""place-order precondition customer_active and failure mode customer_blocked -> 403, checked before any reservation."""
from src.checkout.app import place_order


def counting():
    calls = []
    def reserve(p, q):
        calls.append((p, q))
        return True
    return reserve, calls


def test_blocked_customer_is_refused_without_reserving():
    reserve, calls = counting()
    assert place_order("in-stock", 1, reserve, customer={"id": "c1", "blocked": True}) == {"status": 403, "error": "customer_blocked"}
    assert calls == []


def test_active_customer_orders():
    reserve, calls = counting()
    assert place_order("in-stock", 1, reserve, customer={"id": "c2", "blocked": False})["status"] == 201
    assert len(calls) == 1
