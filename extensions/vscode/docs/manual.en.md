# Patogramer for VS Code — User manual

*Version 0.10.0 · [Versión en español](manual.es.md)*

Patogramer is a coding assistant inside VS Code. You ask about your code or ask for a change, and it
proposes the edits **inside the file itself**, in colors, so you keep what you want and discard the rest.
Behind it is your company's **DevFactory server**, which uses **Palantir**'s models or one of its own. You
sign in with your work e-mail; the credentials of the models stay on the server.

## Contents

1. [Install](#1-install)
2. [Getting started](#2-getting-started)
3. [The panel](#3-the-panel)
4. [Modes](#4-modes)
5. [What is sent with your message](#5-what-is-sent-with-your-message)
6. [Reviewing proposed changes](#6-reviewing-proposed-changes)
7. [Human in the loop, Auto, or only the diff](#7-human-in-the-loop-auto-or-only-the-diff)
8. [Refining a proposal and undoing a round](#8-refining-a-proposal-and-undoing-a-round)
9. [Fixing errors from the lightbulb](#9-fixing-errors-from-the-lightbulb)
10. [Asking from the editor (Ctrl+I)](#10-asking-from-the-editor-ctrli)
11. [Checking the project (tests or build)](#11-checking-the-project-tests-or-build)
12. [Conversations: history, search and export](#12-conversations-history-search-and-export)
13. [Commit messages and pull request descriptions](#13-commit-messages-and-pull-request-descriptions)
14. [Full tasks on the server](#14-full-tasks-on-the-server)
15. [Demo mode](#15-demo-mode)
16. [Keyboard shortcuts](#16-keyboard-shortcuts)
17. [Settings](#17-settings)
18. [Accessibility and themes](#18-accessibility-and-themes)
19. [Security and privacy](#19-security-and-privacy)
20. [Troubleshooting](#20-troubleshooting)

---

## 1. Install

You need VS Code 1.90 or later.

1. Get the `devfactory-vscode.vsix` file. Your team gives it to you, or build it (see below).
2. In VS Code: **Extensions** view → **…** menu → **Install from VSIX…** and pick the file. Or from a
   terminal:

   ```powershell
   code --install-extension devfactory-vscode.vsix --force
   ```

3. Reload the window (**Developer: Reload Window**) if VS Code asks.

The Patogramer **duck** appears in the activity bar on the left. Click it to open the **Assistant** panel.

### Build the installer

You need Node.js 20 or later. From the repository's root folder, in PowerShell:

```powershell
.\dev.ps1 setup vscode
```

```powershell
.\dev.ps1 build vscode
```

```powershell
.\dev.ps1 install
```

The file is left in `dist\devfactory-vscode.vsix`, and the last command installs it.

## 2. Getting started

### Connect to the server

1. Open the settings (Ctrl+,) and search for `devfactory.serverUrl`. Enter the address your team gave
   you, for example `https://devfactory.lan`. For a server on your own PC, `http://localhost:8080` works;
   other machines need `https://`.
2. In the panel, click **Connect**.
3. Click **Sign in with your company account**. Your browser opens; sign in with your work e-mail and come back to VS Code. The session renews by itself and is kept encrypted in the
   system's secure store (turn that off with `devfactory.rememberSignIn`).
4. If the server has no company sign-in (testing), use the command **Patogramer: Save the API token**.

When everything is ready, the top of the panel shows a green dot with your e-mail and which
models answer: **Palantir**, **Local model** or **Server in demo mode**.

### No server yet: demo mode

Click **Try demo mode**. Everything works the same, but the answers and changes are examples (see
[Demo mode](#15-demo-mode)).

### Your first change

In a new chat, the buttons **Explain this file**, **Generate tests** and **Review my changes** start with one
click. To ask for your own change:

1. Open a code file.
2. Type in the message box at the bottom, for example: *"Check that b is not zero"*.
3. Choose **Edit** in the mode list and press Enter.
4. The change shows up in the file, in colors. Click **Keep** or **Discard** above each change.

## 3. The panel

The panel is a chat:

- **Top**: the connection status (or "Demo mode") and the conversation bar: its name (click to see the
  others), ⌕ search, ⇩ export and **+** new conversation.
- **Middle**: the history. Your messages are on the right, under "You", in **one color per
  mode** (blue for Ask, green for Edit, red for Fix…); the **clip** below shows the files sent with them. The answers
  are on the left, in a card with the duck, under "Patogramer". Answers appear
  **as they are written** (with a server that supports it), and **Stop** stops them.
- **Bottom**: the message box.
  - **Enter** sends; **Shift+Enter** adds a line break.
  - Above the text, the **context chips**: the files that go with your message (see
    [section 5](#5-what-is-sent-with-your-message)).
  - Below it, the **mode** list and the send button (■ cancels while it works).
  - In the modes that change code, next to the mode: **HITL · Human in the loop** or **Auto** (see
    [section 7](#7-human-in-the-loop-auto-or-only-the-diff)).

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
| **Full task** | A long job that runs on the server (see [section 14](#14-full-tasks-on-the-server)) | On the server |

From the editor too: **right click → Patogramer** has Ask about this code, Explain this code, Propose a
change, Generate tests, Fix a bug, Refactor, Document, Review my changes, Full task and the context
options. *Explain*, *Generate tests*, *Document* and *Review my changes* start right away, with nothing to
type.

**Tip:** select the lines you care about before sending. The selection is sent marked, and the assistant
focuses on it.

## 5. What is sent with your message

With every message (except in *Review changes* and *Full task*) Patogramer sends:

- **The open file**, with the selection if there is one. Click its chip (◉) to leave it out (○). If you
  change file, the next message is about the new one; what you left undecided in the other stays there.
  An added file of another repository is shown struck through and is not sent.
- **The files you add**:
  - the **+** button opens a picker with the open files and the project's files (Space marks several);
  - right click a tab or a file in the explorer → **Add to context** (several at once);
  - **Patogramer: Add the open files to the context** adds every tab;
  - the ✕ on a chip removes it.
- **Related files** ("related files" chip): up to 4 files the code near the cursor uses, found with *Go to
  Definition* and the `import`s. Click the chip to not send them, or turn it off for good with
  `devfactory.includeRelatedFiles`.
- **The errors and warnings** VS Code reports in those files (the Problems panel). Turn off with
  `devfactory.sendProblems`.
- **The last command that failed in the terminal**: if you run, say, `npm test` and it fails, a red chip
  "failed: npm test" appears. Its output goes with your next message (once). Click the chip to not send
  it. It needs the terminal's shell integration (on by default in VS Code 1.93+).
- **What was said before in the same chat**, so you can go on with "and why?": the latest messages, up to
  about 10,000 characters. For another subject, start a **new conversation** (**+**).

Under each answer to a question, **Do it in the file** turns it into a proposed change, in the file you asked
about. If a message fails or you cancel it, **Try again** sends it again with nothing to retype; the
**pencil** under any message of yours puts it back in the box to edit it.

The **clip** under your message in the chat shows the files that were sent: click one to open it. The files
named in the answers (`src/Calc.cs:12`) are links too, and open at that line. Limits: 60 files and 380,000 characters.

### Adding files by typing @ or dragging them

- Type **@** in the message box followed by part of the name (`@Calc`): a list shows the project's files
  and, from two letters on, classes and functions too. Move with ↑ ↓ and choose with **Enter** or **Tab**
  (Esc closes it). The file is added to the context and `@Calc.cs` stays in the text.
- **Drag** files from the Explorer, from a tab or from Windows Explorer and drop them on the message box.
  VS Code asks you to hold **Shift** when dropping on a panel; if nothing happens, try again with Shift.
  Folders and anything that is not a text file are ignored.

### How much is sent

Under the message box a meter shows the size of what will be sent: characters, about how many **tokens**
(a token is about 4 characters) and the 380,000-character limit.

- **Grey/blue**: fine.
- **Yellow** (over 60%): getting close to the limit; answers may take longer.
- **Red** (over 100%): it does not fit. Remove a file with its ✕ before sending.

Related files are looked up when you send and are only added if they fit, so the meter does not count them.

## 6. Reviewing proposed changes

With **HITL · Human in the loop** (the default), the proposal is written into the editor, **unsaved**,
and every change is marked:

| Color | Mark in the margin | Meaning |
|---|---|---|
| **Green** background | **+** | Lines that are added |
| **Red** background, struck through | **−** | Lines that are removed (still there until you decide) |
| **Yellow** background | **~** | Lines that change. The exact words that change are highlighted and underlined, and the end of each line shows what it "was: …" |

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

> **Saving halfway:** with undecided changes, Ctrl+S asks before writing anything: **Keep all and save**,
> **Discard all and save**, or Cancel to go on reviewing. If you save some other way (File menu, Save All),
> the file is written with old and new lines mixed; a notice says so and offers the same two ways out.

### Several files

When you decide the last change of a file, the next file with changes opens by itself. On the first line of
the file, **Next file** goes there at any time and says how many are decided ("1 of 3 files decided").

### Sensitive files

CI files (such as `.github/workflows/tests.yml`), `.vscode/`, settings, dependencies and files that may hold
secrets show their changes in the file like any other, with a **warning** on the first line and a
**sensitive** badge in the panel. **Keep all** in the panel asks you to confirm each one.

If VS Code's auto save (`files.autoSave`) is on, showing the change would write it to disk before you decide.
In that case the **diff** opens instead, and the panel says why.

## 7. Human in the loop, Auto, or only the diff

In the modes that change code, the list to the right of the mode (or the `devfactory.proposalMode` setting)
decides what happens to each proposal:

- **HITL · Human in the loop** (`review`): you decide every change, as described in the previous section.
- **Auto** (`auto`): the changes are written straight into the files as they arrive, with no colors. Ctrl+Z
  undoes them in each file. Sensitive files are never accepted for you: they wait in the file, in colors.
  Deleted files are left in the panel for you to decide.
- **Only the diff** (`diff`, from the settings only): the proposal is listed in the panel; **Diff** opens
  VS Code's compare view and **Apply** writes the whole file.

The command **Patogramer: Switch between Human in the loop (HITL) and Auto** toggles between the first two.

## 8. Refining a proposal and undoing a round

- **Refine**: while there are undecided changes, type another instruction (*"throw an exception instead
  of returning -1"*) and the proposal is redone on top of the previous one. Up to 10 rounds.
- **Review the proposal**: asks the assistant to review the diff before you keep it.
- **Undo this round**: in the history, under a proposal you kept something from, the **Undo this round**
  link puts **every** file it touched back as it was before it (files it created are deleted). It asks to
  confirm. It is available only while VS Code stays open.

## 9. Fixing errors from the lightbulb

When VS Code underlines an error or a warning, the **lightbulb** (Ctrl+.) offers:

- **Patogramer: fix "…"**: selects the error's lines and asks for the fix in *Fix* mode.
- **Patogramer: explain "…"**: asks what the error means and how to fix it, without changing anything.

## 10. Asking from the editor (Ctrl+I)

Without going to the panel: select some lines (or leave the cursor on one) and press **Ctrl+I**, or right
click → **Patogramer → Ask here, in the editor**. A box opens under those lines:

- Type and press **Ask**: the answer appears in the box itself, as it is written.
- Type and press **Propose a change**: the change appears in the file in colors, as from the panel. Keep
  it with **Alt+Y** or discard it with **Alt+N**; type again in the box to refine it.
- The **✕** in its header closes the box. Opening another one in the same file closes the previous one.

Everything is also kept in the panel's conversation. If GitHub Copilot is installed, Ctrl+I is its: use the
right click or assign another shortcut to **Patogramer: Ask here, in the editor**.

## 11. Checking the project (tests or build)

**Patogramer: Run the project check** (the panel's … menu or the command palette), or the **Run the check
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

## 12. Conversations: history, search and export

- **Delete this chat**: the **bin** button at the top of the panel. It also withdraws its undecided changes.
  The notification lets you **Undo** the deletion, but does not put those changes back.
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

## 13. Commit messages and pull request descriptions

- **Commit message**: in the **Source Control** view, the ✨ button (or *Write the commit message*). It
  uses the staged changes; if nothing is staged, every uncommitted change. The message goes into the
  commit box so you can review it and commit yourself. If the repository is not found, it is copied to the
  clipboard.
- **Pull request description**: *Write the pull request description* compares your branch with its base
  (`origin`'s default branch, or `main`/`master`) and opens the description in a new document: title,
  summary, changes and how to test.

Neither adds mentions of tools or `Co-Authored-By` lines. Always review the text before you use it.

## 14. Full tasks on the server

**Full task** mode sends a long job to the server (for example *"add an export endpoint with its tests and
documentation"*). The chat shows its progress; you can **Cancel the task** and, when it finishes,
**Download the result** (a zip). **My tasks** lists yours. The `devfactory.languages` setting says which
languages the documentation it writes is translated into.

## 15. Demo mode

Demo mode lets you try the extension with no server and no model. Turn it on with **Try demo mode** in
the panel, the command **Patogramer: Turn demo mode on or off**, or `devfactory.demoMode`.

In demo mode:

- *Ask* always gives the same answer (an explanation of demo mode), written bit by bit.
- The modes that change code add a comment to the open file, above the selection.
- *Review changes* gives an example finding; *Full task* simulates progress and gives a small zip.
- The commit message and the pull request description are written from the diff, with no model.

To leave it: **Leave demo mode** at the top of the panel.

## 16. Keyboard shortcuts

| Shortcut | Action | When |
|---|---|---|
| Enter | Send the message | In the message box |
| Shift+Enter | Line break | In the message box |
| Alt+Y | Keep the change at the cursor | With proposed changes in the file |
| Alt+N | Discard the change at the cursor | With proposed changes in the file |
| Ctrl+S | Decide the changes and save | With proposed changes in the file |
| Alt+] | Go to the next change | With proposed changes in the file |
| Ctrl+I | Ask or ask for a change here, in the editor | In a file (if Copilot does not use it) |
| @ | Add a file or symbol to the context | In the message box |
| Alt+[ | Go to the previous change | With proposed changes in the file |
| Ctrl+. | Lightbulb: Patogramer fix / explain | On an error or warning |

Change them in **File → Preferences → Keyboard Shortcuts** by searching for "Patogramer". On macOS, Alt is ⌥.

## 17. Settings

| Setting | Default | What it does |
|---|---|---|
| `devfactory.serverUrl` | `http://localhost:8080` | The DevFactory server's address |
| `devfactory.demoMode` | `false` | Demo mode, with no server or model |
| `devfactory.proposalMode` | `review` | `review` (in the file), `auto` (write at once) or `diff` (list only) |
| `devfactory.language` | `auto` | Panel language: `auto`, `en` or `es` |
| `devfactory.rememberSignIn` | `true` | Remember the sign-in across restarts (encrypted) |
| `devfactory.saveAfterApply` | `false` | Save the files when you keep a change |
| `devfactory.sendProblems` | `true` | Send the files' errors and warnings |
| `devfactory.includeRelatedFiles` | `true` | Send the related files (up to 4) |
| `devfactory.checkCommand` | *(empty)* | The check command; empty = found from the repository |
| `devfactory.checkAfterApply` | `false` | Run the check by itself at the end of a round |
| `devfactory.languages` | `en` | Languages of the full tasks' documentation |

**Colors:** change them in `workbench.colorCustomizations` with `devfactory.addedLineBackground`,
`devfactory.deletedLineBackground` and `devfactory.modifiedLineBackground` (backgrounds),
`devfactory.modifiedTextBackground` (the words that change inside a line), and
`devfactory.addedLineMarker`, `devfactory.deletedLineMarker` and `devfactory.modifiedLineMarker` (the bar
on the left and the marks). For example:

```json
"workbench.colorCustomizations": {
  "devfactory.addedLineBackground": "#2ea04370"
}
```

## 18. Accessibility and themes

**Themes.** The colors were measured in the 19 themes VS Code ships with (Dark Modern, Light Modern, High
Contrast dark and light, Monokai, Solarized, Abyss, Kimbie, Quiet Light, Red, Tomorrow Night Blue…) and
checked with real screenshots:

- each line's color always stands out from the editor background;
- text on the color keeps a contrast of 4.5:1 or more in every theme except Abyss and Solarized Dark,
  whose own text already has little contrast (5.6:1 and 4.7:1 without colors); there it drops to about
  3.5:1;
- color is **never the only cue**: each change has its mark in the margin (**+**, **−**, **~**), removed
  lines are **struck through**, and above each change it says what it is ("~1 line(s) changed").

If they look too strong or too weak in your theme, change them for that theme only:

```json
"workbench.colorCustomizations": {
  "[Abyss]": { "devfactory.modifiedLineBackground": "#d2992228" }
}
```

**Screen readers.** The colors and the "was: …" text are not read aloud, so:

- **Alt+]** and **Alt+[** say which change you are on and what it is: "Change 2 of 4. ~1 line(s) changed:
  now `int Sides = 4;`; was `int Sides = 3;`. Alt+Y keeps it, Alt+N discards it."
- **Alt+Y** and **Alt+N** confirm what was done and how many changes are left.
- These messages appear in the status bar, and also as a notification (which the screen reader reads)
  when VS Code is in screen reader mode (`editor.accessibilitySupport` set to `on`; VS Code offers it when
  it detects one).
- In the panel, toggles say whether they are on, the @ list works with the keyboard, and the size meter
  and status messages are announced.

**High contrast and less motion.** In high contrast themes the panel uses borders instead of subtle
backgrounds, and outlines what is turned on. If your system asks for reduced motion, the panel does not
animate anything.

## 19. Security and privacy

- There are **no model credentials on your PC**: only your session, encrypted in the system's secure store.
- What you send goes to **your DevFactory server** and from there to its model (Palantir's or a local
  one). Nothing is sent to
  any other service.
- Files that may hold secrets (`.env*`, `*secret*`, keys, certificates, `appsettings.<environment>.json`)
  **are not sent without your confirmation**.
- Changes to sensitive files (CI, settings, dependencies, `.vscode/`) are never accepted for you, in
  *Auto* either.
- Nothing is ever written outside the repository, inside `.git` or through symbolic links.
- A server that is not on this same PC must use `https://`.

## 20. Troubleshooting

**"Not connected" or "Cannot reach the DevFactory server".** Check `devfactory.serverUrl`, that the server
is running, and that you use `https://` if it is not on your PC. Click **Connect** again.

**It asks me to sign in again.** The session expired or was revoked. Click **Sign in with your company
account**.
In remote VS Code (SSH, WSL, containers) the sign-in does not work, because the return address would be on
the remote machine.

**I see no colors.** Check that **HITL · Human in the loop** is chosen next to the mode. With auto save on,
sensitive files open as a diff (the panel says so). If the colors are faint in your theme, change them
(see [Accessibility and themes](#18-accessibility-and-themes)).

**Answers do not appear bit by bit.** Your server is older and does not support it; the answer arrives
whole at the end. Ask for it to be updated.

**The terminal chip does not appear.** It needs the terminal's shell integration (VS Code 1.93+, on by
default in PowerShell, bash and zsh). Open a new terminal after installing the extension.

**"No tests or build found to run".** Set the command in `devfactory.checkCommand`.

**Ctrl+I opens Copilot, not Patogramer.** Copilot takes it when it is installed. Use right click →
Patogramer → Ask here, or assign it another shortcut.

**Dragging a file does nothing.** Hold Shift while dropping it on the message box.

**I saved with undecided changes.** In the notice that appears, choose **Keep all and save** or **Discard
all and save**. If you closed it, decide the changes and save again.

---

*The duck icon is "duck" from [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). See `ThirdPartyNotices.md`.*
