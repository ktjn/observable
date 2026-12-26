from threading import Lock


class Inventory:
    def __init__(self, stock: int):
        if stock < 0:
            raise ValueError("Initial stock must be nonnegative")
        self._stock = stock
        self._lock = Lock()

    @property
    def stock(self) -> int:
        with self._lock:
            return self._stock

    def reserve(self, quantity: int) -> bool:
        with self._lock:
            if not 0 < quantity <= self._stock:
                return False
            self._stock -= quantity
            return True
