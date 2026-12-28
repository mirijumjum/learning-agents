from app import mail


def sign_up(address: str) -> None:
    mail.send(address, "Welcome to the shop.")
