# DevFactory for Visual Studio

*[Versión en español](README.es.md)*

Visual Studio 2022 (17.9+) extension: ask about your code, propose changes as a diff, apply and refine them,
generate tests, review uncommitted changes and run full tasks, with a DevFactory server and Palantir Foundry's
models.

**Manual:** `docs/manual.en.md`.

## Develop

From the repository's root folder:

```powershell
.\dev.ps1 test visual-studio
```

```powershell
.\dev.ps1 build visual-studio
```

To debug it with F5, install the **Visual Studio extension development** workload in the Visual Studio
Installer and open `DevFactory.VisualStudio.sln`.

| Folder | Contents |
|---|---|
| `src/DevFactory.Core` | API client, Foundry sign-in, encrypted session, path rules, diff and proposals. Does not depend on Visual Studio |
| `src/DevFactory.VisualStudio` | The extension: commands, panel and applying changes in the editor |
| `tests/DevFactory.Core.Tests` | Tests of the core |

One test runs against a real server. Start it with `.\dev.ps1 serve` and, in another window:

```powershell
$env:DEVFACTORY_TEST_SERVER = "http://127.0.0.1:8080"; .\dev.ps1 test visual-studio
```
