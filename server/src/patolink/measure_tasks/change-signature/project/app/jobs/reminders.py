from app.mail import send as notify


def remind(addresses: list[str]) -> None:
    for address in addresses:
        notify(address, text="You have something in your basket.")
