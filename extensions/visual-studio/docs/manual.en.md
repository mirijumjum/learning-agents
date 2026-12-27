# DevFactory for Visual Studio — User manual

*Version 2.1 · [Versión en español](manual.es.md)*

DevFactory is a coding assistant inside Visual Studio. You ask about your code or ask for a change, and it
proposes the edits **inside the file itself**, in colors, so you keep what you want and discard the rest.
Behind it is your team's **local DevFactory server**, which uses your own models, served with
**vLLM**, or **Palantir Foundry**'s with your own user. No key of the models is stored on your PC.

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
10. [Asking from the editor (Alt+I)](#10-asking-from-the-editor-alti)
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

You need Visual Studio 2022 **17.9 or later** on Windows (any edition), and Git for commit messages and
reviews.

1. Get the `devfactory-visual-studio.vsix` file. Your team gives it to you, or build it (see below).
2. Close Visual Studio.
3. Double-click the file and follow the installer.
4. Open Visual Studio. The **Extensions** menu now has **DevFactory**, with **Open the panel**. It is also in
   **View → Other Windows**. Dock the panel wherever you like, as any other window.

**Update:** the same steps with the new file. **Uninstall:** **Extensions → Manage Extensions → DevFactory →
Uninstall**.

### Build the installer

You need Visual Studio and the .NET 8 SDK. From the repository's root folder, in PowerShell:

```powershell
.\dev.ps1 build visual-studio
```

The file is left in `dist\devfactory-visual-studio.vsix`.

## 2. Getting started

### Connect to the server

1. In **Extensions → DevFactory → Settings…**, enter in **Server address** the one your team gave
   you, for example `https://devfactory.lan`. For a server on your own PC, `http://localhost:8080` works;
   other machines need `https://`.
2. In the panel, click **Connect**.
3. If the server uses the Foundry sign-in, click **Sign in to Foundry**. Your browser opens; sign in with
   your account and come back to Visual Studio. The session renews by itself and is kept encrypted for
   your Windows user (you can turn that off in the settings).
4. If the server uses your own models (vLLM), click **Save the API token…** and paste the token your team gives
   you. You only do it once. It is also in **Extensions → DevFactory → Save the API token**.

When everything is ready, the top of the panel shows a green dot with your name, or the
model's if it is your own.

### No server yet: demo mode

Click **Try demo mode**. Everything works the same, but the answers and changes are examples (see
[Demo mode](#15-demo-mode)).

### Your first change

1. Open a code file.
2. Type in the message box at the bottom, for example: *"Check that b is not zero"*.
3. Choose **Edit** in the mode list and press Enter.
4. The change shows up in the file, in colors. Click **Keep** or **Discard** next to each change.

## 3. The panel

The panel is a chat:

- **Top**: the connection status (or "Demo mode") and the conversation bar: its name (click to see the
  others), ⌕ search, ⇩ export and **+** new conversation.
- **Middle**: the history. Your messages are on the right, in blue, under "You"; the answers
  are on the left, in a card with the duck, under "DevFactory". Answers appear
  **as they are written** (with a server that supports it), and **Stop** stops them.
- **Bottom**: the message box.
  - **Enter** sends; **Shift+Enter** adds a line break.
  - Above the text, the **context chips**: the files that go with your message (see
    [section 5](#5-what-is-sent-with-your-message)).
  - Below it, the **mode** list and the send button (■ cancels while it works).
  - In the modes that change code, the **Changes: Review each one / Accept everything** switch.

The **Extensions → DevFactory** menu also has: Connect to the server, Run the project check, Write the commit
message, Write the pull request description, Settings… and Delete every conversation.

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

From the editor too: **right click → DevFactory** has Ask about this code, Explain this code, Propose a
change, Generate tests, Fix a bug, Refactor, Document, Review my changes, Full task and the context
options. *Explain*, *Generate tests*, *Document* and *Review my changes* start right away, with nothing to
type.

**Tip:** select the lines you care about before sending. The selection is sent marked, and the assistant
focuses on it.

## 5. What is sent with your message

With every message (except in *Review changes* and *Full task*) DevFactory sends:

- **The open file**, with the selection if there is one. Click its chip (◉) to leave it out (○). If you
  change file, the next message is about the new one; what you left undecided in the other stays there.
  An added file of another repository is shown struck through and is not sent.
- **The files you add**:
  - the **+** button opens a picker with the open files and the project's files (Space marks several);
  - right click a tab or a file in the **Solution Explorer** → **DevFactory: add to context** (several at
    once);
  - **Extensions → DevFactory → Add the open files to the context** adds every tab;
  - the ✕ on a chip removes it.
- **Related files** ("related files" chip): up to 4 files the code near the cursor uses, found by their
  definitions (C# and Visual Basic) and the `import`s (Python, JavaScript and TypeScript). Click the chip to
  not send them, or turn it off for good in the settings.
- **The errors and warnings** of those files in the **Error List**. You can turn it off in the settings.
- **The last build that failed**: if you build in Visual Studio and it fails, a red chip "failed: Build"
  appears. Its output goes with your next message (once). Click the chip to not send it. A build that works
  removes it.

Your message in the chat lists the files that were sent. Limits: 60 files and 380,000 characters.

### Adding files by typing @ or dragging them

- Type **@** in the message box followed by part of the name (`@Calc`): a list shows the project's files
  and, from two letters on, classes and functions too. Move with ↑ ↓ and choose with **Enter** or **Tab**
  (Esc closes it). The file is added to the context and `@Calc.cs` stays in the text.
- **Drag** files from Windows Explorer and drop them on the panel. Folders and anything that is not a text
  file are ignored. From the Solution Explorer, use the right click.

### How much is sent

Under the message box a meter shows the size of what will be sent: characters, about how many **tokens**
(a token is about 4 characters) and the 380,000-character limit.

- **Grey/blue**: fine.
- **Yellow** (over 60%): getting close to the limit; answers may take longer.
- **Red** (over 100%): it does not fit. Remove a file with its ✕ before sending.

Related files are looked up when you send and are only added if they fit, so the meter does not count them.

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

- **Above each change**: **✓ Keep** or **✕ Discard**, next to what it is (e.g. "+2 line(s) added"). If the
  change is on the first line of the file, the buttons are below it.
- **Keyboard**, with the cursor in the change: **Alt+Y** keeps it and **Alt+N** discards it. **Alt+]** and
  **Alt+[** jump to the next or previous change.
- **The whole file at once**: next to the first change, **Keep all**, **Discard all** and the ↑ ↓ arrows to
  move between changes.
- **Hover** over changed lines to see what they were before.
- **From the panel**: for each file of the proposal, **Go**, **✓** (whole file) and **✕**; for the whole
  proposal, **Keep all (N)** and **Discard all**.

What happens when you decide:

- **Keep** leaves the change in the file. On a red change, it removes those lines.
- **Discard** leaves those lines as they were.
- A **new file** you discard is deleted (it goes to the Recycle Bin). In projects with the old format (not
  SDK), add the new files to the project yourself: **Add → Existing Item**.
- If you type in the file meanwhile, the changes follow their lines; a change you edit by hand counts as
  decided.
- When no changes are left, what is in the file is the starting point of the next round.

The files stay **unsaved**: save them with Ctrl+S (or turn on **Save after applying**). Ctrl+Z undoes
like any other edit.

> **Important:** if you save a file with undecided changes, it is saved as it is, red lines included.
> Decide before you save.

### Sensitive files

CI files, settings, dependencies and files that may hold secrets do not open by themselves: the
panel shows **Show in file** and asks you to confirm.

## 7. Accept everything, or only see the diff

The **Changes** switch above the message box (or the **Proposed changes** setting) decides what
happens to each proposal:

- **Review each one** (`review`): as described in the previous section.
- **Accept everything** (`auto`): the changes are written straight into the files as they arrive, with no
  colors. Ctrl+Z undoes them in each file. Sensitive files still ask, and deleted files are left in the
  panel for you to decide.
- **Only the diff** (`diff`, from the settings only): the proposal is listed in the panel; **Diff** opens
  Visual Studio's compare view and **Apply** writes the whole file.

**Extensions → DevFactory → Switch between reviewing every change and accepting everything** toggles between
the first two.

## 8. Refining a proposal and undoing a round

- **Refine**: while there are undecided changes, type another instruction (*"throw an exception instead
  of returning -1"*) and the proposal is redone on top of the previous one. Up to 10 rounds.
- **Review the proposal**: asks the assistant to review the diff before you keep it.
- **Undo this round**: in the history, under a proposal you kept something from, the **Undo this round**
  link puts **every** file it touched back as it was before it (files it created are deleted). It asks to
  confirm. It is available only while Visual Studio stays open.

## 9. Fixing errors from the lightbulb

When Visual Studio underlines an error or a warning, the **lightbulb** (Ctrl+.) offers:

- **DevFactory: fix "…"**: selects the error's lines and asks for the fix in *Fix* mode.
- **DevFactory: explain "…"**: asks what the error means and how to fix it, without changing anything.

## 10. Asking from the editor (Alt+I)

Without going to the panel: select some lines (or leave the cursor on one) and press **Alt+I**, or right
click → **DevFactory → Ask here, in the editor**. A box opens under those lines:

- Type and press **Ask** (Ctrl+Enter): the answer appears in the box itself, as it is written.
- Type and press **Propose a change** (Enter): the change appears in the file in colors, as from the panel.
  Keep it with **Alt+Y** or discard it with **Alt+N**; type again in the box to refine it.
- **Esc** or the **✕** closes the box. Opening another one in the same file closes the previous one.

Everything is also kept in the panel's conversation.

## 11. Checking the project (tests or build)

**Extensions → DevFactory → Run the project check**, or the **Run the check
(…)** button under a decided proposal:

1. Saves the files the conversation changed.
2. Runs the project's check command. It is found from the repository: `npm test` (or `npm run build`),
   `dotnet test` / `dotnet build`, `python -m pytest`, `go test ./...`, `cargo test`, Maven or Gradle.
   Set your own with the **Check command** setting.
3. Shows the result in the chat: **passes** or **fails**, with the output.
4. If it fails, **Fix it** sends the output to the assistant, which proposes the fix. **Run again** repeats
   the check.

With **Check after applying** on, the check runs by itself once you have decided every change of a
round and kept at least one.

## 12. Conversations: history, search and export

- **Delete this chat**: the **bin** button at the top of the panel. It also withdraws its undecided changes.
  The notification lets you **Undo** the deletion, but does not put those changes back.
- Everything you discuss stays in the history, saved **per solution**, and is still there after a
  restart.
- You can have **several conversations**. Each is named after its first message.
  - **+** (or *New conversation*) starts another; undecided changes of the current one go back as they
    were.
  - Click the name (or *Conversations…*) to list them: open, **rename** or **delete** with its buttons.
- **⌕ Search** (or *Search the conversations…*) searches all of them, ignoring case and accents. Picking a
  result opens that conversation at that message.
- **⇩ Export** opens the conversation as a Markdown document, to keep it or paste it anywhere.
- **Delete every conversation** (**Extensions → DevFactory** menu) removes them after you confirm.

Only the latest round of the current conversation has active buttons; earlier ones stay as a record.

## 13. Commit messages and pull request descriptions

- **Commit message**: **Extensions → DevFactory → Write the commit message**. It uses the staged changes; if
  nothing is staged, every uncommitted change. The message **is copied to the clipboard** and **Git Changes**
  opens: paste it there, review it and commit yourself.
- **Pull request description**: *Write the pull request description* compares your branch with its base
  (`origin`'s default branch, or `main`/`master`) and opens the description in a new document: title,
  summary, changes and how to test.

Neither adds mentions of tools or `Co-Authored-By` lines. Always review the text before you use it.

## 14. Full tasks on the server

**Full task** mode sends a long job to the server (for example *"add an export endpoint with its tests and
documentation"*). The chat shows its progress; you can **Cancel the task** and, when it finishes,
**Download the result** (a zip). **My tasks** lists yours. The **Documentation languages** setting says which
languages the documentation it writes is translated into.

## 15. Demo mode

Demo mode lets you try the extension with no server and no model. Turn it on with **Try demo mode** in
the panel, **Extensions → DevFactory → Turn demo mode on or off**, or in the settings.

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
| Alt+] | Go to the next change | With proposed changes in the file |
| Alt+[ | Go to the previous change | With proposed changes in the file |
| Alt+I | Ask or ask for a change here, in the editor | In a file |
| @ | Add a file or symbol to the context | In the message box |
| Ctrl+. | Lightbulb: DevFactory fix / explain | On an error or warning |

On keyboards where the brackets need AltGr, give another shortcut to the commands that go to the next or
previous change. Every command can have one in **Tools → Options → Environment → Keyboard**: search for
"DevFactory".

## 17. Settings

In **Tools → Options → DevFactory**, or **Extensions → DevFactory → Settings…**

| Setting | Default | What it does |
|---|---|---|
| **Server address** | `http://localhost:8080` | The DevFactory server's address |
| **Demo mode** | No | Demo mode, with no server or model |
| **Remember the sign-in** | Yes | Remember the Foundry sign-in across restarts (encrypted) |
| **Documentation languages** | `en` | Languages of the full tasks' documentation |
| **Proposed changes** | `review` | `review` (in the file), `auto` (accept everything) or `diff` (list only) |
| **Save after applying** | No | Save the files when you keep a change |
| **Send the Error List** | Yes | Send the files' errors and warnings |
| **Include related files** | Yes | Send the related files (up to 4) |
| **Check command** | *(empty)* | The check command; empty = found from the repository |
| **Check after applying** | No | Run the check by itself at the end of a round |
| **Language** | `auto` | Language of the panel and menus: `auto`, `en` or `es` |

Where everything is kept:

| What | Where |
|---|---|
| The settings | `%APPDATA%\DevFactory\settings.json` |
| The conversations, per solution | `%LOCALAPPDATA%\DevFactory\history` |
| Your Foundry session, encrypted for your Windows user | `%LOCALAPPDATA%\DevFactory` |

**Colors:** in **Tools → Options → Environment → Fonts and Colors**, the items **DevFactory: added lines**,
**DevFactory: removed lines** and **DevFactory: changed lines**. The foreground is the color of the bar and the
marks; the background, that of the lines.

## 18. Accessibility and themes

The panel, the dialogs and the box in the editor use the colors of Visual Studio's theme and change with it. In
proposed changes, color is **never the only cue**: each one has its mark in the margin (**+**, **−**, **~**),
removed lines are **struck through**, and next to each change it says what it is ("~1 line(s) changed"). If the
colors look too strong or too weak in your theme, change them (see [Settings](#17-settings)).

**Screen readers.** The colors and the "was: …" text are not read aloud. **Alt+]** and **Alt+[** write in the
status bar which change you are on and what it is, and **Alt+Y** and **Alt+N** what was done and how many are
left. In the panel, toggles say whether they are on, the @ list works with the keyboard, and status messages
are announced.

**High contrast and less motion.** In high contrast the panel uses borders instead of subtle backgrounds. If
animations are off in Windows, the panel does not animate anything.

**Tested so far** in Visual Studio 2022 17.13 with the dark theme.

## 19. Security and privacy

- There is **no key of the models on your PC**: only your Foundry session or the API token, encrypted for your Windows user.
- What you send goes to **your DevFactory server** and from there to the model: your own on vLLM, or Foundry's. Nothing is sent to
  any other service.
- Files that may hold secrets (`.env*`, `*secret*`, keys, certificates, `appsettings.<environment>.json`)
  **are not sent without your confirmation**.
- Changes to sensitive files (CI, settings, dependencies) ask before they are written, in
  *Accept everything* too.
- Nothing is ever written outside the repository, inside `.git` or through symbolic links.
- A server that is not on this same PC must use `https://`.

## 20. Troubleshooting

**"Not connected" or "Cannot reach the DevFactory server".** Check the **Server address**, that the server
is running, and that you use `https://` if it is not on your PC. Click **Connect** again.

**"The API token is missing or wrong".** Click **Save the API token…** and paste the one your team gives you. If
you had already done it, it has been changed on the server.

**"The request does not fit in the model's context".** Remove files from the context or select only the fragment
that matters: your own models usually take less text.

**It asks me to sign in again.** The Foundry session expired or was revoked. Click **Sign in to Foundry**.

**I see no colors.** Check that the switch is on **Review each one** and that the file is not a sensitive
one (if it is, click **Show in file** in the panel). If the colors are faint in your theme, change them
(see [Accessibility and themes](#18-accessibility-and-themes)).

**Answers do not appear bit by bit.** Your server is older and does not support it; the answer arrives
whole at the end. Ask for it to be updated.

**The panel says it needs WebView2.** It is the Microsoft Edge component that draws the panel; Windows 11 has
it. Install it from [Microsoft's WebView2 page](https://developer.microsoft.com/microsoft-edge/webview2) and open the panel again.

**"No tests or build found to run".** Set the command in **Check command**.

**Alt+I or Alt+Y does nothing.** Another extension may use those shortcuts. Use the buttons or the right
click, or give the commands another combination in **Options → Environment → Keyboard**.

**I saved with undecided changes.** The red lines were saved too. Use Ctrl+Z, or **Undo this round** from
the history.

---

*The duck icon is "duck" from [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). See `ThirdPartyNotices.md`.*
