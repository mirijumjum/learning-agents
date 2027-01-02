"""What can go wrong with a request, for reasons of its own. What each one means for who asked: patolink.failures."""

from __future__ import annotations


class AssistError(ValueError):
    """The request is not valid. The message goes back to the IDE."""


class BadAnswer(ValueError):
    """The model's answer cannot be used. The message is sent back to the model, that has another chance."""


class BudgetExceeded(RuntimeError):
    """The request has used all the tokens it may."""


class Refused(Exception):
    """This person cannot use the models now. The message is for them."""
