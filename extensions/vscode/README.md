# DevFactory for VS Code

A coding assistant inside VS Code that uses your own models on **vLLM**, or **Palantir Foundry**'s, through your
team's DevFactory server. No key of the models is stored on your PC. In English and Spanish.

- **Ask** about your code in a chat, or without leaving the editor (Ctrl+I).
- **Ask for changes** and see them inside the file, in colors: keep or discard each one.
- **Generate tests, fix errors, refactor and document**, from the panel, the right-click menu or the lightbulb.
- **Review** your uncommitted changes, and write commit messages and pull request descriptions.
- **Try it with no server** in demo mode: click **Try demo mode** in the panel.

**User manual / Manual de usuario:** `docs/manual.en.md` (English) and `docs/manual.es.md` (español).

## Get started

1. Click the **duck** in the activity bar.
2. Set **DevFactory: Server Url** to your team's address, for example `https://devfactory.lan`.
3. Click **Connect** and then **Sign in to Foundry** or, with your own models, **Save the API token…**.
4. Open a file, type what you want and press Enter.

## Develop

From the repository's root folder:

```powershell
.\dev.ps1 setup vscode
```

```powershell
.\dev.ps1 test vscode
```

```powershell
.\dev.ps1 build vscode
```

To debug, open `extensions/vscode` in VS Code and press F5. Two more test suites, from this folder:

- `npm run test:vscode` runs the extension inside the installed VS Code, in a temporary window and in demo mode.
- `npm test` with `DEVFACTORY_TEST_SERVER` set to `http://127.0.0.1:8080` also tests against a real server
  (start it with `.\dev.ps1 serve`).

| Path | Contents |
|---|---|
| `src/core/` | Everything that does not depend on VS Code: server client, sign-in, demo, diff, proposals, history |
| `src/controller.ts` | The panel and its actions |
| `src/inlinePreview.ts`, `src/inlineChat.ts` | Changes inside the file, and Ctrl+I |
| `src/connection.ts`, `contextFiles.ts`, `conversations.ts`, `rounds.ts`, `projectCheck.ts`, `gitWriter.ts`, `jobs.ts` | One responsibility each |
| `media/` | The panel's page, styles and icons |
| `l10n/`, `package.nls*.json` | Spanish texts. A test checks that none is missing |
| `src/test/`, `src/itest/` | Tests of the core, and inside VS Code |
