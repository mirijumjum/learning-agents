from app import mail, orders, users
from app.jobs import reminders

users.sign_up("a")
orders.confirm("b", 7)
reminders.remind(["c", "d"])
assert [(m["to"], m["subject"]) for m in mail.sent] == [("a", "Welcome"), ("b", "Your order"), ("c", "Reminder"), ("d", "Reminder")], mail.sent
assert mail.sent[1]["text"] == "Order 7 is on its way."
try:
    mail.send("a", "only two")
except TypeError:
    pass
else:
    raise AssertionError("the subject must be required")
