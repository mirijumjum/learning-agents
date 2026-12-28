from report import store
from report.view import report

assert report("red") == "red: Ana, Luis"
assert report("blue") == "blue: Marta", report("blue")
assert report("green") == "green: nobody", report("green")
assert report("red", hidden=("Ana",)) == "red: Luis"
assert report("red") == "red: Ana, Luis"
assert store.TEAMS == {"red": ["Ana", "Luis"], "blue": ["Marta"], "green": []}
