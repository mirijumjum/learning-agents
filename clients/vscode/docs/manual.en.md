# DevFactory for VS Code — User manual

*Version 0.5 · [Versión en español](manual.es.md)*

DevFactory is a coding assistant inside VS Code. You ask about your code or ask for a change, and it
proposes the edits **inside the file itself**, in colors, so you keep what you want and discard the rest.
Behind it is your team's **local DevFactory server**, which uses **Palantir Foundry**'s models with your
own user. No Foundry secret is stored on your PC.

## Contents

1. [Install](#1-install)
2. [Getting started](#2-getting-started)
3. [The panel](#3-the-panel)
4. [Modes](#4-modes)
5. [What is sent with your message](#5-what-is-sent-with-your-message)
6. [Reviewing proposed changes](#6-reviewing-proposed-changes)
7. [Accept everything, or only see the diff](#7-accept-everything-or-only-see-the-diff)
8. [Refining a proposal and undoing a round](#8-refining-a-proposal-and-undoing-a-round)
9. [Fixing errors from the lightbulb](#9-fixing-errors-from-the-lightbulb)
10. [Checking the project (tests or build)](#10-checking-the-project-tests-or-build)
11. [Conversations: history, search and export](#11-conversations-history-search-and-export)
12. [Commit messages and pull request descriptions](#12-commit-messages-and-pull-request-descriptions)
13. [Full tasks on the server](#13-full-tasks-on-the-server)
14. [Demo mode](#14-demo-mode)
15. [Keyboard shortcuts](#15-keyboard-shortcuts)
16. [Settings](#16-settings)
17. [Security and privacy](#17-security-and-privacy)
18. [Troubleshooting](#18-troubleshooting)

---

## 1. Install

You need VS Code 1.90 or later.

1. Get the `devfactory.vsix` file (your team gives it to you, or build it with `npm run package` in
   `clients/vscode`).
2. In VS Code: **Extensions** view → **…** menu → **Install from VSIX…** and pick the file. Or from a
   terminal:

   ```powershell
   code --install-extension devfactory.vsix --force
   ```

3. Reload the window (**Developer: Reload Window**) if VS Code asks.

The DevFactory **duck** appears in the activity bar on the left. Click it to open the **Assistant** panel.

## 2. Getting started

### Connect to the server

1. Open the settings (Ctrl+,) and search for **DevFactory: Server Url**. Enter the address your team gave
   you, for example `https://devfactory.lan`. For a server on your own PC, `http://localhost:8080` works;
   other machines need `https://`.
2. In the panel, click **Connect**.
3. If the server uses the Foundry sign-in, click **Sign in to Foundry**. Your browser opens; sign in with
   your account and come back to VS Code. The session renews by itself and is kept encrypted in the
   system's secure store (turn that off with `devfactory.rememberSignIn`).
4. If the server is in service mode (testing), use the command **DevFactory: Save the API token**.

When everything is ready, the top of the panel shows a green dot with your name.

### No server yet: demo mode

Click **Try demo mode**. Everything works the same, but the answers and changes are examples (see
[Demo mode](#14-demo-mode)).

### Your first change

1. Open a code file.
2. Type in the message box at the bottom, for example: *"Check that b is not zero"*.
3. Choose **Edit** in the mode list and press Enter.
4. The change shows up in the file, in colors. Click **Keep** or **Discard** above each change.

## 3. The panel

The panel is a chat:

- **Top**: the connection status (or "Demo mode") and the conversation bar: its name (click to see the
  others), ⌕ search, ⇩ export and **+** new conversation.
- **Middle**: the history. Your messages on the right; the duck's answers on the left. Answers appear
  **as they are written** (with a server that supports it), and **Stop** stops them.
- **Bottom**: the message box.
  - **Enter** sends; **Shift+Enter** adds a line break.
  - Above the text, the **context chips**: the files that go with your message (see
    [section 5](#5-what-is-sent-with-your-message)).
  - Below it, the **mode** list and the send button (■ cancels while it works).
  - In the modes that change code, the **Changes: Review each one / Accept everything** switch.

The **…** menu in the panel's header also has: Export the conversation, Connect to the server, Run the
project check, Write the commit message, Write the pull request description and Delete every
conversation.

## 4. Modes

| Mode | What it is for | Changes files? |
|---|---|---|
| **Ask** | Questions about your code: what it does, why it fails, how to use something | No |
| **Edit** | Any change you describe in your own words | Proposes |
| **Tests** | Tests for the selected code (the description is optional) | Proposes |
| **Fix** | Describe a bug or paste the error message, and it fixes it | Proposes |
| **Refactor** | Reorganize the code without changing what it does | Proposes |
| **Document** | Add comments and documentation | Proposes |
| **Review changes** | Review your uncommitted Git changes; each finding takes you to its line | No |
| **Full task** | A long job that runs on the server (see [section 13](#13-full-tasks-on-the-server)) | On the server |

From the editor too: **right click → DevFactory** has Ask about this code, Explain this code, Propose a
change, Generate tests, Fix a bug, Refactor, Document, Review my changes, Full task and the context
options. *Explain*, *Generate tests*, *Document* and *Review my changes* start right away, with nothing to
type.

**Tip:** select the lines you care about before sending. The selection is sent marked, and the assistant
focuses on it.

## 5. What is sent with your message

With every message (except in *Review changes* and *Full task*) DevFactory sends:

- **The open file**, with the selection if there is one. Click its chip (◉) to leave it out (○).
- **The files you add**:
  - the **+** button opens a picker with the open files and the project's files (Space marks several);
  - right click a tab or a file in the explorer → **Add to context** (several at once);
  - **DevFactory: Add the open files to the context** adds every tab;
  - the ✕ on a chip removes it.
- **Related files** ("related files" chip): up to 4 files the code near the cursor uses, found with *Go to
  Definition* and the `import`s. Click the chip to not send them, or turn it off for good with
  `devfactory.includeRelatedFiles`.
- **The errors and warnings** VS Code reports in those files (the Problems panel). Turn off with
  `devfactory.sendProblems`.
- **The last command that failed in the terminal**: if you run, say, `npm test` and it fails, a red chip
  "failed: npm test" appears. Its output goes with your next message (once). Click the chip to not send
  it. It needs the terminal's shell integration (on by default in VS Code 1.93+).

Your message in the chat lists the files that were sent. Limits: 60 files and 380,000 characters.

## 6. Reviewing proposed changes

With the switch on **Review each one** (the default), the proposal is written into the editor, **unsaved**,
and every change is marked:

| Color | Mark in the margin | Meaning |
|---|---|---|
| **Green** background | **+** | Lines that are added |
| **Red** background, struck through | **−** | Lines that are removed (still there until you decide) |
| **Yellow** background | **~** | Lines that change. The end of the first one shows "was: …" |

The scroll bar on the right has color marks too, so you can see at a glance where the changes are in a
long file.

### Keep a change, or not

There are several ways; use whichever is easiest:

- **Above each change**: **✓ Keep** or **Discard**, next to what it is (e.g. "+2 line(s) added").
- **Hover** over the colored lines: the same two buttons and, for changed lines, what they were before.
- **Keyboard**, with the cursor in the change: **Alt+Y** keeps it and **Alt+N** discards it. **Alt+]** and
  **Alt+[** jump to the next or previous change.
- **The whole file at once**: in the editor's top bar, **✓** (Keep all) and **Discard all**, and the ↑ ↓
  arrows to move between changes. Also on the first line of the file.
- **From the panel**: for each file of the proposal, **Go**, **✓** (whole file) and **✕**; for the whole
  proposal, **Keep all (N)** and **Discard all**.

What happens when you decide:

- **Keep** leaves the change in the file. On a red change, it removes those lines.
- **Discard** leaves those lines as they were.
- A **new file** you discard is deleted.
- If you type in the file meanwhile, the changes follow their lines; a change you edit by hand counts as
  decided.
- When no changes are left, what is in the file is the starting point of the next round.

The files stay **unsaved**: save them with Ctrl+S (or turn on `devfactory.saveAfterApply`). Ctrl+Z undoes
like any other edit.

> **Important:** if you save a file with undecided changes, it is saved as it is, red lines included.
> Decide before you save.

### Sensitive files

CI files, `.vscode/`, settings, dependencies and files that may hold secrets do not open by themselves: the
panel shows **Show in file** and asks you to confirm.

## 7. Accept everything, or only see the diff

The **Changes** switch above the message box (or the `devfactory.proposalMode` setting) decides what
happens to each proposal:

- **Review each one** (`review`): as described in the previous section.
- **Accept everything** (`auto`): the changes are written straight into the files as they arrive, with no
  colors. Ctrl+Z undoes them in each file. Sensitive files still ask, and deleted files are left in the
  panel for you to decide.
- **Only the diff** (`diff`, from the settings only): the proposal is listed in the panel; **Diff** opens
  VS Code's compare view and **Apply** writes the whole file.

The command **DevFactory: Switch between reviewing every change and accepting everything** toggles between
the first two.

## 8. Refining a proposal and undoing a round

- **Refine**: while there are undecided changes, type another instruction (*"throw an exception instead
  of returning -1"*) and the proposal is redone on top of the previous one. Up to 10 rounds.
- **Review the proposal**: asks the assistant to review the diff before you keep it.
- **Undo this round**: in the history, under a proposal you kept something from, the **Undo this round**
  link puts **every** file it touched back as it was before it (files it created are deleted). It asks to
  confirm. It is available only while VS Code stays open.

## 9. Fixing errors from the lightbulb

When VS Code underlines an error or a warning, the **lightbulb** (Ctrl+.) offers:

- **DevFactory: fix "…"**: selects the error's lines and asks for the fix in *Fix* mode.
- **DevFactory: explain "…"**: asks what the error means and how to fix it, without changing anything.

## 10. Checking the project (tests or build)

**DevFactory: Run the project check** (the panel's … menu or the command palette), or the **Run the check
(…)** button under a decided proposal:

1. Saves the files the conversation changed.
2. Runs the project's check command. It is found from the repository: `npm test` (or `npm run build`),
   `dotnet test` / `dotnet build`, `python -m pytest`, `go test ./...`, `cargo test`, Maven or Gradle.
   Set your own with `devfactory.checkCommand`.
3. Shows the result in the chat: **passes** or **fails**, with the output.
4. If it fails, **Fix it** sends the output to the assistant, which proposes the fix. **Run again** repeats
   the check.

With `devfactory.checkAfterApply` on, the check runs by itself once you have decided every change of a
round and kept at least one.

## 11. Conversations: history, search and export

- Everything you discuss stays in the history, saved **per workspace**, and is still there after a
  restart.
- You can have **several conversations**. Each is named after its first message.
  - **+** (or *New conversation*) starts another; undecided changes of the current one go back as they
    were.
  - Click the name (or *Conversations…*) to list them: open, **rename** (pencil) or **delete** (trash can).
- **⌕ Search** (or *Search the conversations…*) searches all of them, ignoring case and accents. Picking a
  result opens that conversation at that message.
- **⇩ Export** opens the conversation as a Markdown document, to keep it or paste it anywhere.
- **Delete every conversation** (… menu) removes them after you confirm.

Only the latest round of the current conversation has active buttons; earlier ones stay as a record.

## 12. Commit messages and pull request descriptions

- **Commit message**: in the **Source Control** view, the ✨ button (or *Write the commit message*). It
  uses the staged changes; if nothing is staged, every uncommitted change. The message goes into the
  commit box so you can review it and commit yourself. If the repository is not found, it is copied to the
  clipboard.
- **Pull request description**: *Write the pull request description* compares your branch with its base
  (`origin`'s default branch, or `main`/`master`) and opens the description in a new document: title,
  summary, changes and how to test.

Neither adds mentions of tools or `Co-Authored-By` lines. Always review the text before you use it.

## 13. Full tasks on the server

**Full task** mode sends a long job to the server (for example *"add an export endpoint with its tests and
documentation"*). The chat shows its progress; you can **Cancel the task** and, when it finishes,
**Download the result** (a zip). **My tasks** lists yours. The `devfactory.languages` setting says which
languages the documentation it writes is translated into.

## 14. Demo mode

Demo mode lets you try the extension with no server and no Foundry. Turn it on with **Try demo mode** in
the panel, the command **DevFactory: Turn demo mode on or off**, or `devfactory.demoMode`.

In demo mode:

- *Ask* always gives the same answer (an explanation of demo mode), written bit by bit.
- The modes that change code add a comment to the open file, above the selection.
- *Review changes* gives an example finding; *Full task* simulates progress and gives a small zip.
- The commit message and the pull request description are written from the diff, with no model.

To leave it: **Leave demo mode** at the top of the panel.

## 15. Keyboard shortcuts

| Shortcut | Action | When |
|---|---|---|
| Enter | Send the message | In the message box |
| Shift+Enter | Line break | In the message box |
| Alt+Y | Keep the change at the cursor | With proposed changes in the file |
| Alt+N | Discard the change at the cursor | With proposed changes in the file |
| Alt+] | Go to the next change | With proposed changes in the file |
| Alt+[ | Go to the previous change | With proposed changes in the file |
| Ctrl+. | Lightbulb: DevFactory fix / explain | On an error or warning |

Change them in **File → Preferences → Keyboard Shortcuts** by searching for "DevFactory". On macOS, Alt is ⌥.

## 16. Settings

| Setting | Default | What it does |
|---|---|---|
| `devfactory.serverUrl` | `http://localhost:8080` | The DevFactory server's address |
| `devfactory.demoMode` | `false` | Demo mode, with no server or Foundry |
| `devfactory.proposalMode` | `review` | `review` (in the file), `auto` (accept everything) or `diff` (list only) |
| `devfactory.language` | `auto` | Panel language: `auto`, `en` or `es` |
| `devfactory.rememberSignIn` | `true` | Remember the Foundry sign-in across restarts (encrypted) |
| `devfactory.saveAfterApply` | `false` | Save the files when you keep a change |
| `devfactory.sendProblems` | `true` | Send the files' errors and warnings |
| `devfactory.includeRelatedFiles` | `true` | Send the related files (up to 4) |
| `devfactory.checkCommand` | *(empty)* | The check command; empty = found from the repository |
| `devfactory.checkAfterApply` | `false` | Run the check by itself at the end of a round |
| `devfactory.languages` | `en` | Languages of the full tasks' documentation |

**Colors:** change them in `workbench.colorCustomizations` with `devfactory.addedLineBackground`,
`devfactory.deletedLineBackground` and `devfactory.modifiedLineBackground` (backgrounds), and
`devfactory.addedLineMarker`, `devfactory.deletedLineMarker` and `devfactory.modifiedLineMarker` (the bar
on the left and the marks). For example:

```json
"workbench.colorCustomizations": {
  "devfactory.addedLineBackground": "#2ea04370"
}
```

## 17. Security and privacy

- There is **no Foundry secret on your PC**: only your session, encrypted in the system's secure store.
- What you send goes to **your DevFactory server** and from there to the Foundry model. Nothing is sent to
  any other service.
- Files that may hold secrets (`.env*`, `*secret*`, keys, certificates, `appsettings.<environment>.json`)
  **are not sent without your confirmation**.
- Changes to sensitive files (CI, settings, dependencies, `.vscode/`) ask before they are written, in
  *Accept everything* too.
- Nothing is ever written outside the repository, inside `.git` or through symbolic links.
- A server that is not on this same PC must use `https://`.

## 18. Troubleshooting

**"Not connected" or "Cannot reach the DevFactory server".** Check `devfactory.serverUrl`, that the server
is running, and that you use `https://` if it is not on your PC. Click **Connect** again.

**It asks me to sign in again.** The Foundry session expired or was revoked. Click **Sign in to Foundry**.
In remote VS Code (SSH, WSL, containers) the sign-in does not work, because the return address would be on
the remote machine.

**I see no colors.** Check that the switch is on **Review each one** and that the file is not a sensitive
one (if it is, click **Show in file** in the panel). If the colors are faint in your theme, change them
(see [Settings](#16-settings)).

**Answers do not appear bit by bit.** Your server is older and does not support it; the answer arrives
whole at the end. Ask for it to be updated.

**The terminal chip does not appear.** It needs the terminal's shell integration (VS Code 1.93+, on by
default in PowerShell, bash and zsh). Open a new terminal after installing the extension.

**"No tests or build found to run".** Set the command in `devfactory.checkCommand`.

**I saved with undecided changes.** The red lines were saved too. Use Ctrl+Z, or **Undo this round** from
the history.

---

*The duck icon is "duck" from [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). See `ThirdPartyNotices.md`.*
