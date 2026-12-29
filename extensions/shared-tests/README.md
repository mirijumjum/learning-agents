# Shared test cases

What the two extensions must do the same way, as data. The core of the VS Code extension (TypeScript) and that of the
Visual Studio one (C#) are written apart, and each runs these cases in its own tests:
`extensions/vscode/src/test/shared.test.ts` and `extensions/visual-studio/tests/DevFactory.Core.Tests/SharedCasesTests.cs`.

A fix in one of them starts with a case here, so the other cannot be forgotten.

| File | What it says |
|---|---|
| `secrets.json` | What is hidden from the model in a text (`hidden`), and what is not (an empty list) |
| `paths.json` | Which paths may be written in a project, and which files are delicate or may hold secrets |
| `commands.json` | Which commands of the agent deserve a second look |
| `containers.json` | How a command runs inside a container |
| `checks.json` | Which command checks a project, also when it is in a folder of the repository or there are several |
| `relatedTests.json` | How to run only some of the tests (`null`: it is not known, so all of them) |
| `testFiles.json` | Which files are tests |
| `risk.json` | How closely a change deserves to be looked at, and why |
| `corrections.json` | What counts as a correction of the developer that may be a habit |
| `completion.json` | What is left of the code in grey while the developer goes on typing it |
| `fileParts.json` | Which lines of a file are sent to ask for the next edit (`null`: some are left out) |
| `rest.json` | How long the suggestions wait after the server fails |
| `writing.json` | What is shown of a proposal while the model writes it |
| `plurals.json` | Texts with one or several things |
| `troubles.json` | What is wrong with the connection, by its error |
