# Patogramer for VS Code

A coding assistant inside VS Code that works with your company's Patolink server, on **Palantir**'s models or a
**local** one. You sign in with your work e-mail; the models' credentials stay on the server. In English and Spanish.

- **Ask** about your code in a chat, or without leaving the editor (Ctrl+I).
- **Ask for changes** and see them inside the file, in colors: keep or discard each one.
- **Generate tests, fix errors, refactor and document**, from the panel, the right-click menu or the lightbulb.
- **Review** your uncommitted changes, and write commit messages and pull request descriptions.
- **Let it search and read your project by itself** before it answers or changes something, never files that may
  hold secrets; the chat shows what it looked at.
- **Hand a task to the Agent**: it works in a copy of the project, runs the tests and fixes until they pass. You choose
  whether it asks for permission for each thing or works without asking.
- **Read the whole repository** and remember how it works; it says first how long it takes and how many tokens.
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
- **Buttons above each function**, and **Explain it** or **Fix it** when a command fails in the terminal. Both can be turned off.
- **It tells you when it needs you** and you are in another window, and if the connection fails, it says why and how to fix it.
- **Try it with no server** in demo mode: click **Try demo mode** in the panel.

**User manual / Manual de usuario:** `extensions/docs/manual.en.md` (English) and `extensions/docs/manual.es.md` (español), in the repository.

## Get started

1. Click the **duck** in the activity bar.
2. Set `patogramer.serverUrl` to your team's address, for example `https://patolink.lan`.
3. Click **Connect** and then **Sign in with your company account**.
4. Open a file, type what you want and press Enter.

## In the terminal

The same assistant as an application for the terminal, with two modes: `chat` answers about the project of the folder you are in and changes
nothing; `code` does a task in a copy, asks before each command, and shows the changes before applying them.
It needs Node.js 20.3+ and Git. Once, from this folder:

```powershell
npm run compile
```

```powershell
npm link
```

Then, in any project:

```powershell
patogramer --url https://patolink.lan
```

- **Shift+Tab** changes between chat and program, **`/`** shows the commands and **`@`** names a file, that goes with the message.
- **Alt+Enter** starts another line, **Up** brings back what you wrote before, **Esc** stops what is running and **Ctrl+C** twice leaves.
- `patogramer chat "..."` and `patogramer code "..."` do one thing and end. `--demo` tries it with no server.
- The address can be in `PATOLINK_URL` (`http://127.0.0.1:8080` if there is none) and the API token in `PATOLINK_API_TOKEN`. With
  company accounts it opens the browser each time it starts: the sign-in is not saved.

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
- `npm test` with `PATOLINK_TEST_SERVER` set to `http://127.0.0.1:8080` also tests against a real server
  (start it with `.\dev.ps1 serve`).

| Path | Contents |
|---|---|
| `src/core/` | Everything that does not depend on VS Code: server client, sign-in, demo, diff, proposals, history |
| `src/controller.ts`, `panelMessages.ts`, `panelState.ts` | Puts the pieces together, which action each message of the panel is, and what it shows |
| `src/tabs.ts`, `messenger.ts`, `shortcuts.ts`, `preferences.ts`, `commands.ts` | The Assistant and Agent tabs, sending a message, the buttons that send one, what is chosen in the panel, and the commands of VS Code |
| `src/taskQueue.ts`, `completions.ts` | The agent's tasks that wait their turn, and the code suggested while typing |
| `src/typingHelp.ts`, `nextEdits.ts`, `src/core/snippets.ts`, `recentEdits.ts`, `suggestions.ts` | What the suggestions while typing share, the next edit, and what they tell the model and count |
| `src/correctionWatch.ts`, `src/core/corrections.ts`, `risk.ts`, `estimate.ts`, `relatedTests.ts` | What the developer always corrects, the order of the changes, what a task usually takes, and which tests to run first |
| `src/tasks.ts`, `assistant.ts`, `proposals.ts`, `pages.ts` | What is running in each chat, what is asked of the models, the proposed changes, and the team and usage pages |
| `src/inlinePreview.ts`, `src/inlineChat.ts` | Changes inside the file, and Ctrl+I |
| `src/connection.ts`, `contextFiles.ts`, `conversations.ts`, `rounds.ts`, `projectCheck.ts`, `projectGuide.ts`, `projectTools.ts`, `gitWriter.ts` | One responsibility each |
| `src/cli/` | The application for the terminal, over `src/core/` |
| `src/agent.ts`, `src/agent/` | Agent mode: what the panel asks of it, and each task in parts (how it starts, its steps, its checks, its helpers, its result) |
| `src/core/agentLoop.ts`, `agentTools.ts`, `workCopy.ts`, `permissions.ts`, `mcp.ts` | What the agent is made of: the loop, its tools, the separate copy, the permissions and the MCP servers |
| `src/core/apps.ts`, `sharedWork.ts`, `modelParts.ts`, `encoding.ts` | What the agent starts, its helpers that write, which model does what, and the old encoding of Windows |
| `src/core/secrets.ts`, `container.ts` | The passwords hidden from the model, and the agent's commands inside a container |
| `../shared-tests` | Cases that both extensions must pass: what is a secret, which paths and commands are dangerous |
| `src/core/effort.ts`, `conflicts.ts`, `lineHistory.ts` | The levels of the agent, and what Git knows of a conflict and of some lines |
| `src/core/projectGuide.ts`, `guideReading.ts` | The notes about the whole repository, and the reading that writes them |
| `media/panel/` | The panel's page: one module for each part of it, `pages/` and `styles/`. Visual Studio uses it too |
| `media/` | Icons |
| `l10n/`, `package.nls*.json` | Spanish texts. A test checks that none is missing |
| `src/test/`, `src/itest/` | Tests of the core, and inside VS Code (its parts run in order, in one window) |
