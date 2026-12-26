"""Inventory component: provides reserve-inventory."""

STOCK = {"p1": 3}


def reserve(product_id: str, qty: int) -> str:
    if product_id not in STOCK:
        return "product_not_found"
    if STOCK[product_id] < qty:
        return "insufficient_inventory"
    STOCK[product_id] -= qty
    return "reserved"
