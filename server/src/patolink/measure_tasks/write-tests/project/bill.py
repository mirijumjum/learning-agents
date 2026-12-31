"""Splits a bill."""


def split_bill(cents: int, people: int) -> list[int]:
    """What each person pays, in cents. It adds up to the bill exactly: the first ones pay the cents that are left over.

    Raises ValueError if there is nobody, or if the bill is negative.
    """
    if people < 1:
        raise ValueError("somebody has to pay")
    if cents < 0:
        raise ValueError("the bill cannot be negative")
    each, left = divmod(cents, people)
    return [each + 1] * left + [each] * (people - left)
