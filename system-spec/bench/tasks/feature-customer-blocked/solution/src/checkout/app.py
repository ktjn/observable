"""Checkout component: provides place-order, requires an injected reserve-inventory capability."""

ATTEMPTS = 3


def reserve_with_retry(reserve, product_id: str, qty: int):
    for attempt in range(ATTEMPTS):
        try:
            return reserve(product_id, qty)
        except TimeoutError:
            if attempt == ATTEMPTS - 1:
                raise


def place_order(product_id: str, qty: int, reserve, customer: dict | None = None) -> dict:
    if customer and customer.get("blocked"):
        return {"status": 403, "error": "customer_blocked"}
    if not reserve_with_retry(reserve, product_id, qty):
        return {"status": 409, "error": "insufficient_inventory"}
    return {"status": 201, "order": {"product_id": product_id, "qty": qty}}
