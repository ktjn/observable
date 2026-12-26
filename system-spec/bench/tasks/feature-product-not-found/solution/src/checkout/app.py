"""Checkout component: provides place-order, requires an injected reserve-inventory capability."""

ERRORS = {"insufficient_inventory": 409, "product_not_found": 404}
ATTEMPTS = 3


def reserve_with_retry(reserve, product_id: str, qty: int):
    for attempt in range(ATTEMPTS):
        try:
            return reserve(product_id, qty)
        except TimeoutError:
            if attempt == ATTEMPTS - 1:
                raise


def place_order(product_id: str, qty: int, reserve) -> dict:
    outcome = reserve_with_retry(reserve, product_id, qty)
    if outcome != "reserved":
        return {"status": ERRORS[outcome], "error": outcome}
    return {"status": 201, "order": {"product_id": product_id, "qty": qty}}
