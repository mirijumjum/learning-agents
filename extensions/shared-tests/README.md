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
