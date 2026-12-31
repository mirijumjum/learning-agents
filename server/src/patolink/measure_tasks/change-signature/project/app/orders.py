from app.mail import send


def confirm(address: str, number: int) -> None:
    send(address, f"Order {number} is on its way.")
