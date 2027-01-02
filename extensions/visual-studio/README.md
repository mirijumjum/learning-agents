# Patogramer for Visual Studio

*[Versión en español](README.es.md)*

A coding assistant inside Visual Studio 2022 (17.9+) that uses **Palantir**'s models, or your own served with
**vLLM**, through your company's Patolink server. It is the same extension as the VS Code one: the same panel, the
same modes, and the changes inside the file, in colors. In English and Spanish.

- **Ask** about your code in a chat, or without leaving the editor (Alt+I).
- **Ask for changes** and see them inside the file: keep or discard each one.
- **Give the agent a whole task**: it works on a copy of the project, runs the tests and fixes what fails.
- **Let it know your project**: it searches it by itself, or reads the whole repository and writes a guide.
- **Generate tests, fix bugs, refactor and document**, from the panel, the right click or the lightbulb.
- **Review** your uncommitted changes, and write commit messages and pull request descriptions.
- **Leave it several tasks** in the Agent tab: it does them in order while you go on. It shows its plan first, reviews
  itself, goes on from where it was and can go back to an earlier step.
- **Code suggested** in grey while you type, if you turn it on.
- **The next edit**: change a name and it shows where else in the file it should change; Tab takes you there and accepts it.
- **What is delicate, first**: security, prices and data at the top of each proposal. And if you always correct the same thing, it offers to learn it.
- **Share with the team** rules and commands (`/new-endpoint`), and see how many tokens you use.
- **Choose the model**, powerful or fast, and rate the answers with 👍 and 👎.
- **Trust its fixes**: it proves them with a test that fails without the fix and passes with it, and starts your application to try it.
- **Talk to it while it works**, and give it long tasks: it sums up what it has done, and shares large changes among helpers.
- **Git**: it resolves conflicts saying what each side wanted, and explains why some lines are as they are from their commits.
- **Ready-made tasks** for the agent, which can also read web pages if you allow it.
- **Your passwords stay here**: those written in the code are hidden from the model. And the agent can run its commands inside a container, if you have Docker.
- **Buttons above each function**, and **Explain it** or **Fix it** when the build fails. Both can be turned off.
- **It tells you when it needs you** and you are in another window, and if the connection fails, it says why and how to fix it.
- **Try it without a server** in demo mode: click **Try demo mode** in the panel.

**User manual:** `extensions/docs/manual.en.md`, in the repository.

## Develop

From the repository's root folder:

```powershell
.\dev.ps1 test visual-studio
```

```powershell
.\dev.ps1 build visual-studio
```

`dotnet build` cannot make the installer: `dev.ps1` uses Visual Studio's MSBuild, and needs no workload. To debug
with F5, install the **Visual Studio extension development** workload and open `Patogramer.VisualStudio.sln`.

| Path | Contents |
|---|---|
| `src/Patogramer.Core` | What does not depend on Visual Studio: server client, sign-in, demo, diff, history |
| `src/Patogramer.Core/Panel` | The panel and its actions; it talks to Visual Studio only through `IIde`. `Controller.cs` puts the pieces together |
| `src/Patogramer.Core/Panel/Agent` | Each task of the agent, in parts: how it starts, its steps, its checks, its helpers, its result |
| `src/Patogramer.Core/l10n` | Its own Spanish texts; the others are those of `extensions/vscode/l10n`. A test checks none is missing |
| `src/Patogramer.VisualStudio/Shell` | Window, menus, options, dialogs and the implementation of `IIde` |
| `src/Patogramer.VisualStudio/Editor` | The changes inside the file, the lightbulb, Alt+I and the code suggested while typing |
| `../shared-tests` | Cases that both extensions must pass: what is a secret, which paths and commands are dangerous |
| `tests/Patogramer.Core.Tests` | Tests of the core and the panel, with a simulated Visual Studio |

The panel's page is the one in `extensions/vscode/media/panel`: a change there reaches both
extensions.

Two tests run against a real server in demo mode. Start it with `.\dev.ps1 serve` and, in another window:

```powershell
$env:PATOLINK_TEST_SERVER = "http://127.0.0.1:8080"; .\dev.ps1 test visual-studio
```
