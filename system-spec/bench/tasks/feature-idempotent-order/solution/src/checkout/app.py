"""Checkout component: provides place-order, requires an injected reserve-inventory capability."""

ATTEMPTS = 3


def reserve_with_retry(reserve, product_id: str, qty: int):
    for attempt in range(ATTEMPTS):
        try:
            return reserve(product_id, qty)
        except TimeoutError:
            if attempt == ATTEMPTS - 1:
                raise


_RESPONSES: dict[str, dict] = {}


def place_order(product_id: str, qty: int, reserve, idempotency_key: str | None = None) -> dict:
    if idempotency_key in _RESPONSES:
        return _RESPONSES[idempotency_key]
    if not reserve_with_retry(reserve, product_id, qty):
        response = {"status": 409, "error": "insufficient_inventory"}
    else:
        response = {"status": 201, "order": {"product_id": product_id, "qty": qty}}
    if idempotency_key is not None:
        _RESPONSES[idempotency_key] = response
    return response
