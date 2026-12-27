# DevFactory for Visual Studio

*[Versión en español](README.es.md)*

A coding assistant inside Visual Studio 2022 (17.9+) that uses your own models on **vLLM**, or
**Palantir Foundry**'s, through your team's
DevFactory server. It is the same extension as the VS Code one: the same panel, the same modes, and the changes
inside the file, in colors. In English and Spanish.

- **Ask** about your code in a chat, or without leaving the editor (Alt+I).
- **Ask for changes** and see them inside the file: keep or discard each one.
- **Generate tests, fix bugs, refactor and document**, from the panel, the right click or the lightbulb.
- **Review** your uncommitted changes, and write commit messages and pull request descriptions.
- **Try it without a server** in demo mode: click **Try demo mode** in the panel.

**User manual:** `docs/manual.en.md`.

## Develop

From the repository's root folder:

```powershell
.\dev.ps1 test visual-studio
```

```powershell
.\dev.ps1 build visual-studio
```

`dotnet build` cannot make the installer: `dev.ps1` uses Visual Studio's MSBuild, and needs no workload. To debug
with F5, install the **Visual Studio extension development** workload and open `DevFactory.VisualStudio.sln`.

| Path | Contents |
|---|---|
| `src/DevFactory.Core` | What does not depend on Visual Studio: server client, sign-in, demo, diff, history |
| `src/DevFactory.Core/Panel` | The panel and its actions; it talks to Visual Studio only through `IIde` |
| `src/DevFactory.Core/l10n` | Its own Spanish texts; the others are those of `extensions/vscode/l10n`. A test checks none is missing |
| `src/DevFactory.VisualStudio/Shell` | Window, menus, options, dialogs and the implementation of `IIde` |
| `src/DevFactory.VisualStudio/Editor` | The changes inside the file, the lightbulb and Alt+I |
| `tests/DevFactory.Core.Tests` | Tests of the core and the panel, with a simulated Visual Studio |

The panel's page (`panel.js` and `panel.css`) is the one in `extensions/vscode/media`: a change there reaches both
extensions.

One test runs against a real server. Start it with `.\dev.ps1 serve` and, in another window:

```powershell
$env:DEVFACTORY_TEST_SERVER = "http://127.0.0.1:8080"; .\dev.ps1 test visual-studio
```
