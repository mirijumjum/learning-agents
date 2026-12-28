"""Sends messages. Here they are only kept, for the tests."""

sent: list[dict] = []


def send(to: str, text: str) -> None:
    sent.append({"to": to, "text": text})
