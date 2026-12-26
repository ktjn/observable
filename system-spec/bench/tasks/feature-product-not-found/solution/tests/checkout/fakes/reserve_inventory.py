"""Fake of the reserve-inventory contract (spec.yaml): insufficient_inventory when out of stock, product_not_found when unknown."""


def reserve(product_id: str, qty: int) -> str:
    if product_id != "in-stock":
        return "product_not_found"
    return "reserved" if qty <= 3 else "insufficient_inventory"
