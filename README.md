# DevFactory

*[Versión en español](README.es.md)*

A coding assistant for **Visual Studio** and **VS Code** that uses the language models of **Palantir
Foundry** or **one that runs on your own machines**. You ask about your code or ask for a change; it proposes the edits, and you decide what to keep.

![Architecture](docs/img/architecture-en.png)

- The **extensions** talk to your team's **DevFactory server**, on the local network.
- Developers **sign in with their company e-mail**. Nobody needs a Palantir account.
- The server runs the agents and holds the **only credentials of the models**. They never reach the PCs, GitHub or this
  repository.
- It has three modes, chosen with one setting: `palantir`, `local` (vLLM, LM Studio, Ollama…) and `demo`.

## What is in this repository

| Folder | What it is | Manual |
|---|---|---|
| [`extensions/vscode`](extensions/vscode) | Patogramer, the VS Code extension | [Read](extensions/vscode/docs/manual.en.md) · [PDF](docs/pdf/DevFactory-VSCode.en.pdf) |
| [`extensions/visual-studio`](extensions/visual-studio) | The Visual Studio extension | [Read](extensions/visual-studio/docs/manual.en.md) · [PDF](docs/pdf/DevFactory-VisualStudio.en.pdf) |
| [`server`](server) | The server with the agents, and its deployment with Docker and GitHub Actions | [Read](server/docs/manual.en.md) · [PDF](docs/pdf/DevFactory-Server.en.pdf) |
| [`docs/palantir-foundry`](docs/palantir-foundry) | What Palantir Foundry is and how to prepare it | [Read](docs/palantir-foundry/manual.en.md) · [PDF](docs/pdf/Palantir-Foundry.en.pdf) |

`dev.ps1`, in the root folder, prepares, tests and builds everything.

## Start on a new PC

You need Windows, [Git](https://git-scm.com) and the tools of the pieces you are going to use:

| To use | Install |
|---|---|
| The VS Code extension | [VS Code](https://code.visualstudio.com) 1.90+ and [Node.js](https://nodejs.org) 20+ |
| The Visual Studio extension | Visual Studio 2022 17.9+ and the [.NET SDK](https://dotnet.microsoft.com/download) 8+ |
| The server | [Python](https://www.python.org/downloads/) 3.10+ |

**1. Clone** this branch:

```powershell
git clone --branch feature/vscode-extension https://github.com/mirijumjum/learning-agents.git devfactory
```

```powershell
cd devfactory
```

**2. See what you have.** It installs nothing; it only says which tools are missing and what each is for:

```powershell
.\dev.ps1 check
```

> If PowerShell says that running scripts is disabled, allow them for this window with
> `Set-ExecutionPolicy -Scope Process Bypass`.

**3. Install the dependencies**, all of them inside this folder:

```powershell
.\dev.ps1 setup
```

**4. Build and install the extension.** The installers are left in `dist\`:

```powershell
.\dev.ps1 build
```

```powershell
.\dev.ps1 install
```

This installs the VS Code one. For Visual Studio, close it and double-click
`dist\devfactory-visual-studio.vsix`.

**5. Try it, without a server or a model.** In VS Code, click the duck in the left bar and then **Try demo
mode**. To try the server too, run `.\dev.ps1 serve` and connect to `http://localhost:8080`: it starts
in demo mode and nothing leaves your PC.

To use real models, follow the [server manual](server/docs/manual.en.md) and, if they are Palantir's, the
[Palantir Foundry guide](docs/palantir-foundry/manual.en.md) first.

## Where to go

| I want to… | Read |
|---|---|
| Use the assistant | The manual of your extension |
| Install the server for the team | [Server manual](server/docs/manual.en.md), section 3 |
| Set up the sign-in with company accounts | [Server manual](server/docs/manual.en.md), section 4 |
| Know what to ask the Foundry administrator for | [Palantir Foundry guide](docs/palantir-foundry/manual.en.md), section 5 |
| Get automatic pull request reviews | [Server manual](server/docs/manual.en.md), section 5 |
| Change the code | The README of each folder |

## The `dev.ps1` commands

| Command | What it does |
|---|---|
| `check` | Shows which tools are installed |
| `setup` | Installs the dependencies |
| `test` | Runs the automated tests |
| `build` | Builds both extensions into `dist\` |
| `install` | Installs the VS Code extension |
| `serve` | Starts the server on this PC |
| `pdf` | Regenerates the manuals' PDFs |

`setup`, `test` and `build` accept one piece: `.\dev.ps1 test server` (or `vscode`, `visual-studio`).
GitHub runs the same tests on every push ([`tests.yml`](.github/workflows/tests.yml)).

## Status

The three pieces have automated tests and work together in demo mode. **Not yet tested:** a real Palantir,
a real local model, a real company sign-in, the Docker deployment on a real server, and the extension inside Visual Studio. Each manual says
what is confirmed.
