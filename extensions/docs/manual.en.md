# Patogramer — User manual

*VS Code 0.21.0 · Visual Studio 3.8.0 · [Versión en español](manual.es.md)*

Patogramer is a coding assistant inside VS Code and Visual Studio. You ask about your code or ask for a change, and it
proposes the edits **inside the file itself**, in colors, so you keep what you want and discard the rest.
Behind it is your company's **Patolink server**, which uses **Palantir**'s models or one of its own. You
sign in with your work e-mail; the credentials of the models stay on the server.

## Contents

1. [Install](#1-install)
2. [Getting started](#2-getting-started)
3. [The panel](#3-the-panel)
4. [Modes](#4-modes)
5. [What is sent with your message](#5-what-is-sent-with-your-message)
6. [Reviewing proposed changes](#6-reviewing-proposed-changes)
7. [You decide, or apply at once](#7-you-decide-or-apply-at-once)
8. [Refining a proposal and undoing a round](#8-refining-a-proposal-and-undoing-a-round)
9. [Fixing errors from the lightbulb](#9-fixing-errors-from-the-lightbulb)
10. [Asking from the editor (Ctrl+I or Alt+I)](#10-asking-from-the-editor-ctrli-or-alti)
11. [Checking the project (tests or build)](#11-checking-the-project-tests-or-build)
12. [Conversations: history, search and export](#12-conversations-history-search-and-export)
13. [Commit messages and pull request descriptions](#13-commit-messages-and-pull-request-descriptions)
14. [Demo mode](#14-demo-mode)
15. [Keyboard shortcuts](#15-keyboard-shortcuts)
16. [Settings](#16-settings)
17. [Accessibility and themes](#17-accessibility-and-themes)
18. [Security and privacy](#18-security-and-privacy)
19. [Troubleshooting](#19-troubleshooting)

---

## 1. Install

### In VS Code

You need VS Code 1.90 or later.

1. Get the `patogramer-vscode.vsix` file. Your team gives it to you, or build it (see below).
2. In VS Code: **Extensions** view → **…** menu → **Install from VSIX…** and pick the file. Or from a
   terminal:

   ```powershell
   code --install-extension patogramer-vscode.vsix --force
   ```

3. Reload the window (**Developer: Reload Window**) if VS Code asks.

The Patogramer **duck** appears in the activity bar on the left. Click it to open the **Assistant** panel.

### In Visual Studio

You need Visual Studio 2022 **17.9 or later** on Windows (any edition), and Git for commit messages and
reviews.

1. Get the `patogramer-visual-studio.vsix` file. Your team gives it to you, or build it (see below).
2. Close Visual Studio.
3. Double-click the file and follow the installer.
4. Open Visual Studio. The **Extensions** menu now has **Patogramer**, with **Open the panel**. It is also in
   **View → Other Windows**. Dock the panel wherever you like, as any other window.

**Update:** the same steps with the new file. **Uninstall:** **Extensions → Manage Extensions → Patogramer →
Uninstall**.

### If you come from the version called DevFactory

The server is now called **Patolink**, and the extensions have another identifier: the editor sees them as different ones.

**In VS Code:**

1. With the old one still installed, **export the conversations** you want to keep: they do not go to the new one.
2. Uninstall the old one (`devfactory-local.devfactory`) and install this one. With both, everything appears twice.
3. Sign in again.

Your user settings `devfactory.*` are copied by themselves to `patogramer.*` the first time. Those in the `.vscode/settings.json` of a
repository, the colors and your own keyboard shortcuts have to be changed by hand.

**In Visual Studio:** uninstall the old one before installing this one. Your settings, conversations and session are kept; your own
keyboard shortcuts have to be set again.

### Build the installer

From the repository's root folder, in PowerShell. The one of VS Code needs Node.js 20 or later:

```powershell
.\dev.ps1 setup vscode
```

```powershell
.\dev.ps1 build vscode
```

```powershell
.\dev.ps1 install
```

The file is left in `dist\patogramer-vscode.vsix`, and the last command installs it. The one of Visual Studio needs Visual Studio and
the .NET 8 SDK, and is left in `dist\patogramer-visual-studio.vsix`:

```powershell
.\dev.ps1 build visual-studio
```

## 2. Getting started

### Where the commands and the settings are

This manual is for both editors, which have the same panel. What only one of them has says so. Commands and settings go by their name:

| | VS Code | Visual Studio |
|---|---|---|
| Commands | The command palette (Ctrl+Shift+P), as **Patogramer: …** | The **Extensions → Patogramer** menu |
| Settings | Ctrl+, and search for "Patogramer" | **Tools → Options → Patogramer**, or **Extensions → Patogramer → Settings…** |

The name of each setting here is the one of Visual Studio. The table in [Settings](#16-settings) has the one of VS Code next to it. The
panel's **⋯** button has the usual commands in both.

### Connect to the server

1. Open the settings and look for **Server address** (`patogramer.serverUrl` in VS Code). Enter the address your team gave
   you, for example `https://patolink.lan`. For a server on your own PC, `http://localhost:8080` works;
   other machines need `https://`.
2. In the panel, click **Connect**.
3. Click **Sign in with your company account**. Your browser opens; sign in with your work e-mail and come back to the
   editor. The session renews by itself and is kept encrypted: in the system's secure store in VS Code, and for your
   Windows user in Visual Studio. **Remember the sign-in** turns that off.
4. If the server has no company sign-in (testing), click **Save the API token…** at the top of the panel and paste the one
   your team gives you. It is also a command.

When everything is ready, the top of the panel shows a green dot with who you are and which
models answer: **Palantir**, **Local model** or **Server in demo mode**.

### What each color means

It is always the same one, with a drawing and a word: **green**, it is well or done; **yellow**, it needs you; **red**, it failed or is deleted;
**blue**, it is under way or is a normal change; and **grey**, it has not started or you have discarded it. In **Agent**, the tasks are in three groups:
**They need you**, **Under way** and **Done** (folded: click to see them).

The duck says it too: calm, swimming while it works, and red with a crossed eye if something is wrong. In each changed file,
a **+** is a new one, a **pencil** one that changes and a **bin** one that is deleted.

### Change the server or the model

**⋯ → More… → Connection and model**, in the panel, says how the connection is and lets you change it without restarting anything:

- **Patogramer server**: its address. **Save and connect** uses it from then on.
- **The model**: the address of the model server (Ollama, vLLM, LM Studio…), **Look for models** to see which it has, and **Use this model**.
  It only appears if the Patogramer server is on your own computer and has no sign-in or token. On a shared server, whoever takes care of it chooses the model.

If the dot of the menu is yellow and says that the model server does not answer, Patogramer works but the model does not: start it, or change its address here.

### Check the connection

**What is wrong?**, in the panel, or the command **Check the connection** looks step by step at the address, the server, its certificate,
your session and the model, and says how to fix the first thing that fails. At the end it asks the model for one word, so it uses a few
tokens. A local model may have to load first: it waits up to five minutes. **Copy** prepares the result to send it to whoever takes care of the server.

### No server yet: demo mode

Click **Try demo mode**. Everything works the same, but the answers and changes are examples (see
[Demo mode](#14-demo-mode)).

### Your first change

The first time, the panel shows **three first steps**: connect, ask something and accept a change. Each one has its button and is
ticked when you do it; they go away at the end, or with **Skip**.

In a new chat, the buttons **Explain this file**, **Generate tests** and **Review my changes** start with one
click. To ask for your own change:

1. Open a code file.
2. Type in the message box at the bottom, for example: *"Check that b is not zero"*.
3. Choose **Edit**, below the box, and press Enter.
4. The change shows up in the file, in colors. Click **Keep** or **Discard** above each change.

## 3. The panel

The panel has two tabs: **Chat**, to ask and to ask for changes, and **Agent**, to hand over whole tasks (see
[The Agent tab](#the-agent-tab)). The number on the Agent tab says how many tasks need you.

In the chat:

- **Top**: a colored dot with the state of the connection (green: the server answers; red: no connection; yellow: demo mode, or you have to sign in), the **⋯** button and the conversation bar: its name
  (click to see the others), the magnifying glass to search and **+** new conversation. If you are not connected, the button you need is there, with
  **What is wrong?** (see [Check the connection](#check-the-connection)).
- **Middle**: the history. Your messages are on the right, under "You", in **one color per
  mode** (blue for Ask, green for Edit, red for Fix…); the **clip** below shows the files sent with them. The answers
  are on the left, in a card with the duck, under "Patogramer". Answers appear
  **as they are written** (with a server that supports it), and **Stop** stops them.
- **Bottom**: the message box.
  - **Enter** sends; **Shift+Enter** adds a line break.
  - **@** adds a file, a folder, your changes or the errors; **/** uses a [command of the team](#rules-and-commands-of-the-team).
  - Above the text, **one line** says what goes with your message: "2 files + project · I decide". Click it to see and change the
    files (see [section 5](#5-what-is-sent-with-your-message)), who decides on the changes (see
    [section 7](#7-you-decide-or-apply-at-once)) and the model. **+** adds files.
  - The **quick buttons** (Tests, Fix, Refactor and Document) and **Agent**, which hands it over to the agent. Those that do not fit in the row are behind the three dots.
  - Below it, the **modes**, side by side, and the send button (it turns red, to cancel, while it works).
  - **Powerful** or **Fast**, when you open that line, if your server has two models: the powerful one for difficult work, the fast
    one for simple questions and changes.

**A new chat** offers what you have half way in the project: fix what has failed, resolve the conflicts, review your changes or write the
commit message. If there is nothing, the usual: explain the file, generate tests or read the repository.

**The ⋯ button** opens a menu with what is used every day: review your changes, write the commit message, check the project (if it has
something to do it with) and all the settings. On top, it says your account, the model and the server. The rest is in **More…**, in four groups:

- **Project**: write the pull request description, read the whole repository and open the notes.
- **Team and server**: rules and commands, usage, summary of the week, how the server is doing and checking the connection.
- **Conversations**: export the open one or delete them all.
- **Settings**: the suggestions while typing, forgetting the permissions of the agent, demo mode and signing out.

Everything is in **⋯**, and in the commands too. In Visual Studio, the **Extensions → Patogramer** menu works without the panel.

The **thumbs** (up and down) below an answer say whether it was any good; press the same one again to take it back. Only the kind of work
is counted (Ask, Fix, Agent…): not your name, your question or your code. The managers see which kinds fail most.

**A bad answer can be asked for again.** With the thumb down on the latest answer, **What was wrong?** appears: choose a reason
(*It changes nothing*, *It has mistakes*…), tell more in your words if you want, and press **Try again**. Your message is sent again
with that reason, and the new answer takes the place of the bad one. If the bad one had already changed files, it asks first whether to
undo that. The reason goes to the model with your message, not to what the managers see. Also, an answer with the thumb down is no
longer sent with the messages that follow, so the model does not repeat it; take the vote back and it counts again.

**A new version.** When the server brings a newer Patogramer than yours, a notice at the top says what is new, with **Download**
if your company has said where from. **Not now** hides it until the next version.

## 4. Modes

The chat has three modes:

| Mode | What it is for | Changes files? |
|---|---|---|
| **Ask** | Questions about your code: what it does, why it fails, how to use something | No |
| **Edit** | Any change you describe in your own words | Proposes |
| **Review changes** | Review your uncommitted Git changes; each finding takes you to its line and has a **Fix** button (and one for all) | No |

And four **quick buttons**, for the open file or the selected lines:

| Button | What it is for |
|---|---|
| **Tests** | Tests for the code |
| **Fix** | Fix a bug. Describe it in the box first, or paste the error message |
| **Refactor** | Reorganize the code without changing what it does |
| **Document** | Add comments and documentation |

They propose a change, just as *Edit* does. If there is something written in the box, they take it into account; what you
write next refines the proposal.

From the editor too: **right click → Patogramer** has what is used most: Ask here, Explain this code,
Generate tests, Fix a bug, Give the agent a task and Add to context (and Resolve the Git conflicts, if there are any). *Explain* and
*Generate tests* start right away, with nothing to type. The rest is in the commands, in the buttons above the functions and in the panel.

**Tip:** select the lines you care about before sending. The selection is sent marked, and the assistant
focuses on it.

### The Agent tab

This is where you hand over **whole tasks**. It opens with the list of your tasks, those that need you first:

| State | What it means |
|---|---|
| **needs your answer** | It asks for permission, shows its plan or has a question |
| **changes to decide** | It has finished, and you look at the result |
| **working** | It is on it |
| **in the queue** | It waits its turn |
| **half way** | It stopped. Open it and press **Continue** |
| **failed**, **finished** | |

Of each task at work you see which step it is on ("Step 3 of 4"), for how long and what it is doing now. If it asks for permission, **you
can answer right there**: the exact command is shown. Click a task to see its plan, what it did and the changed files.

**When it finishes** it leaves a summary: what it changed and why, what was checked (the tests, the proof of the fix and its own review)
and what you should look at. What was checked is said by the extension, not by the model.

**If you are in another window**, a notice of the system says that it has finished or needs you. In Visual Studio, press it to open the task. **Notices of the system** turns it off.

- **Start one**: write it below. Above the box you choose how it works: whether it asks for permission, and how much
  it puts into the task: **Quick**, **Balanced** or **Thorough** (see below).
- **Start from a ready-made task**: raise the tests of a file, update a dependency, fix the warnings, find a bug… It is written
  in the box for you to complete what is in [brackets]; nothing is sent until you send it.
- **Leave several**: write another while it works, and it waits in the **queue**. They are done one at a time; with
  **Agent: tasks at once**, up to four at once. If you close the editor, those that waited do not start by themselves: press
  **Start those that wait**.
- **Give it what is in the chat**: **Agent** hands over what you have written, or what you have talked about,
  and the chat.

### How the Agent works

In the chat the model proposes a change and that is it. The **Agent** works on the task until it is done: it
looks at the project, makes a plan, changes files, runs the tests or the build and, if they fail, fixes it and tries
again.

All of that happens in a **separate copy** of your project, in your PC's temporary folder, with no Git history and no
connection to the remote. Your files are not touched until the end, when the result appears in the chat like any
other proposal, in colors. The message says whether the check **passes, fails or was not run**, from what the
extension saw, not from what the model says.

Above the box you choose how much it asks you:

| | Ask permission (default) | Without asking |
|---|---|---|
| Read and search the project | Does not ask | Does not ask |
| Change a file of the copy | Shows the change: **Allow**, **Allow all changes in this task** or **No** | Does it |
| Run a command or the tests | Shows the exact command: **Allow**, **Always in this project** or **No** | Does it |
| Risky commands (publishing, `git push`, deleting outside the copy, downloading, administrator…) | Warns, and asks every time | Refuses them |
| Use an external tool (MCP) | Warns and shows what is sent: **Allow**, **Always in this project** or **No** | Does it |
| Read a web page | Shows the address: **Allow**, **Always this site, in this project** or **No** | Only the sites you allowed for good |
| Remember something about the project | Asks | Does it |
| The final result | You review it in the file, in colors | Written into your files if the check passes. If there is none that proves it, you decide |

With **Without asking**, sensitive files, deletions and anything that does not pass the check still wait for you. **Undo
this round** takes it all back. The first time you choose it, Patogramer explains what it means.

**Mind the commands.** They run on your PC, with your user, and can do whatever you can. The copy protects your files
from mistakes, and the list of risky commands helps, but it is not a wall. Use *Without asking* only with projects and
models you trust. Commands do not get the environment variables that look like passwords or tokens.

**How much it puts into the task:**

| | What it does | Up to |
|---|---|---|
| **Quick** | Starts at once, with the fast model. No plan, no proof and no review | 500,000 tokens |
| **Balanced** | Plan, test first, reviews itself, and each model its part | 2 million |
| **Thorough** | The same with the powerful model for everything, and helpers that write at the same time | 5 million |

The **fine settings** button (two sliders) opens the details, to choose each thing yourself: the list then says **My way**. Choosing a level puts them all back. It
never changes whether it asks for permission. If your server has one model, the levels do not change it. The chat has its own model.

**Before it starts it shows you its plan** (with *Ask permission*). Change, add or delete steps and press **Go ahead**, or write
what should be different and press **Another plan**. It touches nothing until you say so. The **plan first** chip turns it
off, so it starts at once.

While it works:

- The **plan** is ticked off in the chat, and under it you see the last thing it did. Click it for the list.
- The **output** of the tests and the commands appears live.
- You can go on in the **chat**, or leave it more tasks. A notification tells you when it finishes or needs an answer.
- You can **talk to it**: write in the same box and press send. It reads it before its next step (a green tick appears), without stopping.
- When you say **no**, you can write why or what to do instead: the agent reads it and goes on.
- If in doubt, it **asks you**, with options (only with *Ask permission*). If the panel is not on screen, a
  notice appears.
- **Stop** stops it. What it has done is shown for you to decide; it is never written by itself.
- You can go on editing. If you touch a file it also changes, both changes are put together; if they are the same
  lines, it tells you.

It stops by itself after 60 steps or 2 million tokens (**Agent: most steps** and
**Agent: most tokens**). A task uses far more than a question, because every step is another request.

**If it stops half way** (it reached the limit, the connection failed, you stopped it or closed the editor), press **Continue** at
the end of the chat: it goes on from where it was, with what it already knew and had changed. You can for 14 days, if you
have written nothing else in that chat since.

**What it usually takes.** Once it has finished three tasks in a project with the same level, the tab says what the latest ones took:
*usually 42K–118K tokens, 3 min – 7 min*. It is what they took, not a promise: a larger task takes more.

**Related tests first.** While it works it runs only the tests of what it has changed, which is much quicker, and **all of them when it finishes**: that
is the result you see. It works with `dotnet test`, pytest, Jest, Vitest, Go and Maven; with others, or if some change has no tests, it
runs them all each time. **Agent: related tests first** turns it off.

**It proves its fixes.** For a bug it first writes a test that shows it. Patogramer runs that test twice: with your code as it was, where it
must fail, and with the fix, where it must pass. The result tells you which of the two happened, whatever the model says, and a fix
that is not proven waits for you even with *Without asking*. It takes longer: the **test first** chip turns it off.

**It does not forget.** When a long task no longer fits in the model, the model itself writes a summary of the first steps, with what you
asked for and what is left, and goes on from it. It needs server 0.12 or later; with an older one it only drops the oldest results.

**It reviews itself.** Before it finishes, another reading by the model goes over its changes, and it fixes what it finds. It uses
more tokens; the **reviews itself** chip turns it off.

**Going back to a step.** When it finishes or stops, **Go back to a step** shows the moments when it changed something. Choose one,
write what it should do instead and press **Go back here**: it goes on from there, without what it did after. If that was
already in your files, it offers to undo it first. You can for 14 days.

**What else it can do:**

- **Rename** something everywhere it is used. In VS Code, if you have that language's extension; in Visual Studio, in C# and Visual Basic.
- **See the errors** the editor marks in what it changed, without building. In Visual Studio, in C# and Visual Basic.
- **Read web pages**, such as the documentation of a library, always with your permission. Your PC reads them, without your
  passwords or cookies, and only their text, which goes to the model. For an address inside your computer or your network it warns you and asks every time.
  Paste a link in the task and it will ask to read it.
- **Start your application and try it**: it runs it in the copy, calls it, reads what it writes and stops it. Starting it asks for
  permission like any other command. It can only call what it has started itself, on your PC, and all of it is stopped when the task ends.
- **Look at the page it has made**: it opens it in Edge or Chrome, without a window, and reads its text and the errors of the console. If the
  model of your server understands images, it also sees a screenshot. Only pages of what it has started itself.
- **Run some tests**, those of a file or one by its name, and read only what failed.
- **Make documents**: Word, Excel, PowerPoint, PDF, pictures, audio… It makes them with a program, so what it needs must be installed (for
  example, Python with `python-docx` or `openpyxl`), and running it asks for permission like any other command. They are in the proposal with their size: **Open**
  shows you a copy, and you keep or discard it whole, because it cannot be compared line by line. **Undo this round** works for them too.
  Up to 25 MB each, without macros. If the task stops and you go on after closing the editor, it has to make again those you had not kept.
- **Share a large change**: up to four helpers write at the same time, each in its own copy, and then all of it is put together. What two of
  them changed in the same lines is left for the agent. It uses more tokens, so only *Thorough* does it.
- **Ask helpers**: up to four searches at a time, that only read.
- **Remember**: it writes facts about the project ("tests here use xUnit") in `.patogramer/notes.md`, which goes with
  all your messages, in every mode. Open and correct it with the command **Open the project notes**.

**Each model its part.** If your server has two models, the powerful one plans and reviews, the fast one searches and does what is simple,
and the one you choose in the details does the rest. The **each model its part** chip turns it off, so yours does everything.

**Forget what the agent may do in this project** (**⋯** menu) takes back all you marked as *Always*.

**Old Windows files.** Files saved in the old encoding (Windows-1252) are read and changed as they are: nobody has to convert them. Two
limits: a character that does not exist there, such as ✓, cannot be written in them, and the agent does not find words with accents
when it searches inside them. If a VS Code older than 1.100 shows one
with strange characters, choose **Reopen with Encoding → Windows 1252** in the bar at the bottom before you accept a change.

The copy has your code as it is now, with what you have not saved. It does not have what Git ignores (`.env` files, for
example), so a test that needs them will fail. Installed dependencies (`node_modules`, `.venv`, `vendor`) are not copied:
they are shared with your project, and a command that changes them changes them for real.

### Running its commands in a container

By default the agent runs commands on your PC, with your user. If you have **Docker**, with Linux containers, write an image
such as `node:22`, `python:3.12` or `mcr.microsoft.com/dotnet/sdk:8.0` in **Agent: container**, and each command runs in a new container of it, that only sees the agent's copy of the
project. If Docker does not answer, the agent does not start: it never goes on without the container.

- **There is no network**, unless you turn on **Agent: network in the container**. Without it the agent cannot install anything, nor call an application
  it has started.
- **The image needs what the project needs**: its language and its tools. On Windows, the dependencies installed on your PC are not there (they are for another system); on Linux and macOS they are, and can only be read: use an
  image that has them, or let it have network to install them in its copy.
- Projects of .NET Framework or with a desktop window do not build in Linux: those need it empty.
- The check you run yourself, the MCP servers and what the editor does by itself go on running on your PC.

### Connecting the Agent to other tools (MCP)

The agent can use **MCP** servers: programs that give access to issues, documentation, a database… They go in the
**Agent: MCP servers** setting, as JSON. In VS Code it is `patogramer.mcpServers`, in your user settings:

```json
{
  "issues": { "command": "npx", "args": ["-y", "the-mcp-server"], "env": { "TOKEN": "${env:MY_TOKEN}" } },
  "docs": { "url": "https://mcp.mycompany.com/docs" }
}
```

You can add any you like. They start with each of the agent's tasks and, with *Ask permission*, before using each tool it
warns you that it belongs to another program and asks. With *Without asking* it uses them directly. If your company has
limited which ones may be used, the chat says which is left out and the agent goes on without it. What they return goes to the model. Do not write passwords in the settings: use `${env:NAME}`.

### Rules and commands of the team

The team shares two things on the server, which anyone can add from their own PC in **Rules and commands of the team**
(the panel's **⋯** button, next to **+**, or the commands):

- **Rules**: what everybody's code should do ("errors are always logged with our logger"). They go with every message of
  the whole team, with nothing for anyone to do.
- **Commands**: messages you use often. Type **/** in the message box and pick one: `/new-endpoint invoices` sends the
  command's text in its mode, with "invoices" in the place of `{input}`.

Each one can be for every project or only for the one you have open (known by the name of its repository). Whoever wrote
it can change or delete it, and so can a manager. Do not write passwords in them: the whole team sees them.

### How many tokens you use

- **Each answer** says the tokens it used, and at the top, next to the chat's name, is the total of the **conversation**.
- **My token usage** (**⋯** button) shows yours between two dates, this month when you open it, and on what kinds of task.

The manager can set a **limit a month**. From 80% on, a warning appears at the top of the panel; once you reach it, Patogramer does
not answer until the first of the next month, or until you are given more.

If you are a **manager**, that page is called **Token usage of the team**: how much each person has used, by the e-mail
they sign in with, and mostly on which tasks. You also set there
everybody's limit a month and, if you want, another one for each person. **Save as CSV** opens it in Excel. Whoever runs the server decides who is a
manager. Only numbers are kept: never your questions or your code.

**Summary of the week** (**⋯** button, managers only): tokens, messages and people of the last seven days compared with the seven
before, who is near this month's limit, what people think of the answers and what it was used for. **‹** and **›** change the week.

**How the server is doing** (**⋯** button, managers only): what runs and waits now, the requests and failures of the last 24 hours, how
long each kind of work takes and how each model answers. It counts since the server started, without names or questions.

## 5. What is sent with your message

With every message (except in *Review changes*) Patogramer sends:

- **The open file**, with the selection if there is one. Click its chip (with a tick while it goes) to leave it out. If you
  change file, the next message is about the new one; what you left undecided in the other stays there.
  An added file of another repository is shown struck through and is not sent. In **Ask** no file is needed: with none, only
  your question goes, with the rest of this list that there is. You do not even need a project open.
- **The files you add**:
  - the **+** button opens a picker with the open files and the project's files (Space marks several);
  - right click a tab, or a file in the explorer → **Add to context** (several at once). In Visual Studio it is the **Solution
    Explorer**, and **Patogramer: add to context**;
  - the command **Add the open files to the context** adds every tab;
  - the ✕ on a chip removes it.
- **Related files** ("related files" chip): up to 4 files the code near the cursor uses, found by their definitions (in
  Visual Studio, those of C# and Visual Basic) and the `import`s. Click the chip to not send them, or turn it off for good
  with **Include related files**.
- **The errors and warnings** the editor reports in those files (the Problems panel, or the Error List). **Send the Error List** turns
  it off.
- **The last thing that failed**. Its output goes with your next message (once). Click the chip to not send it.
  - In VS Code, the last command of the terminal: if you run, say, `npm test` and it fails, a red chip "failed: npm test"
    appears. It needs the terminal's shell integration (on by default in VS Code 1.93+).
  - In Visual Studio, the last build: the chip says "failed: Build". A build that works removes it.
- **What was said before in the same chat**, so you can go on with "and why?": the latest messages, up to
  about 10,000 characters. For another subject, start a **new conversation** (**+**).

Under each answer to a question, **Do it in the file** turns it into a proposed change, in the file you asked
about. If a message fails or you cancel it, **Try again** sends it again with nothing to retype; the
**pencil** under any message of yours lets you change it and **Send again**: what came after it is deleted. If that had
changed your files, it asks whether to undo it or keep it.

The **clip** under your message in the chat shows the files that were sent: click one to open it. The files
named in the answers (`src/Calc.cs:12`) are links too, and open at that line. Limits: 60 files and 380,000 characters.

### Adding files by typing @ or dragging them

- Type **@** in the message box followed by part of the name (`@Calc`): a list shows the project's files
  and, from two letters on, classes and functions too. Move with ↑ ↓ and choose with **Enter** or **Tab**
  (Esc closes it). The file is added to the context and `@Calc.cs` stays in the text.
- **@** also brings other things, read when you send:
  - `@changes`: what you have not committed yet;
  - `@terminal` (VS Code): the last command of the terminal and its output;
  - `@build` (Visual Studio): the last build and its output;
  - `@errors`: the errors and warnings of the whole project;
  - a **folder** (`@src/`): all its text files.
- **Drag** files from Windows Explorer and drop them on the message box. The files of a folder are added; what is not text is ignored.
  In VS Code you can also drag them from its explorer or from a tab, and it asks you to hold **Shift** when dropping on a panel: if
  nothing happens, try again with Shift. From the Solution Explorer of Visual Studio, use the right click.

### How much is sent

When you open the line above the text, a meter shows the size of what will be sent: characters, about how many **tokens**
(a token is about 4 characters) and the 380,000-character limit. When there is little room left, it shows without opening it.

- **Grey/blue**: fine.
- **Yellow** (over 60%): getting close to the limit; answers may take longer.
- **Red** (over 100%): it does not fit. Remove a file with its ✕ before sending.

Related files are looked up when you send and are only added if they fit, so the meter does not count them.
Nor does it count the project guide, which is about 4,500 tokens at most.

### Letting it search the project by itself

When what you send is not enough, the model can **look at your project** before it answers or proposes a change.
It does so on your PC, through the extension: the server never gets into your computer. It can:

- list the files, search for a text, and read a file whole or some of its lines;
- ask the editor where something is defined, where it is used and which errors there are now (in VS Code it needs the
  extension of that language; in Visual Studio, what is defined and used is that of C# and Visual Basic);
- search with a pattern and only in some files, see the outline of a file, who implements something and who calls it;
- see the tables of your database, if you write in **Database schema command** the command that lists them. In VS Code, the first time in each project it shows you the command and asks: it may come from the settings of the repository.
- see the latest commits, what one of them changed and what is not committed yet.

So you can ask *"find where VAT is calculated and fix it"* without opening or adding anything. While it works you
see what it is looking at, and the answer keeps **What it looked at in the project**: click it to see the list.

**It only reads.** It runs nothing, and you still decide on every change. It cannot read anything outside the
repository, what Git ignores, or files that may hold secrets; those are only sent if you add them and confirm it.
What it reads goes to your server and its model, like the files you send.

Every look is one more request to the model, so it takes more time and tokens. It makes 15 at most per message.
The **explore the project** chip switches it off, and **Let the model explore the project** keeps it off always.

If the chip is not there, the server is an old one or has it switched off. With a local model that cannot use
tools, Patogramer answers only with what you send.

### Letting it know the whole project

Patogramer can read the complete repository and write a **project guide**: notes on what each part does, how
they fit together and which conventions they follow. From then on, each message carries the overview and the
notes that have to do with what you ask. You can ask *"where are orders validated?"* with no file open at all.

1. In a new chat, click **Read the whole repository** (it is also in the panel's **⋯** menu and in the commands).
2. **Before it starts** you see how many files it will read, how long it will take, how many tokens it will use
   and what is left out. Nothing is sent until you click **Read it**.
3. While it reads, a notification (in Visual Studio, the Task Status Center, bottom left) says how far it is and how much is left. You can go on working, or cancel:
   what was read is saved, and the next time it goes on from there.

The **first estimate** with a server is a wide range, because its speed is not known yet. When it ends, the time
and tokens it really took are kept, and the next estimates start from them.

The guide is kept in the repository's `.patogramer` folder: `overview.md`, `areas/` (the notes of each folder)
and `index.json`. They are text files in English. If you commit them, your team uses them without paying for the
reading again. Do not edit them by hand: they are written again.

When the code changes, click **Update the project guide**: only the areas that changed are read. It is not
updated by itself, so no tokens are spent without you knowing. The **project guide** chip leaves it out of your
messages, and **Send the project guide** leaves it out always.

It **does not read** what Git ignores, files that may hold secrets (here you are not asked one by one: they are
left out), generated and data files, binaries, and files over 400 KB.

## 6. Reviewing proposed changes

With **I decide** (the default), the proposal is written into the editor, **unsaved**,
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

- **Above each change**: **✓ Keep** or **Discard**, next to what it is (e.g. "+2 lines added"). In Visual Studio, if the
  change is on the first line of the file, the buttons are below it.
- **Hover** over the colored lines to see what they were before. In VS Code, the same two buttons are there too.
- **Keyboard**, with the cursor in the change: **Alt+Y** keeps it and **Alt+N** discards it. **Alt+]** and
  **Alt+[** jump to the next or previous change.
- **The whole file at once**: **Keep all**, **Discard all** and the ↑ ↓ arrows to move between changes. In VS Code they are in
  the editor's top bar and on the first line of the file; in Visual Studio, next to the first change.
- **From the panel**: for each file of the proposal, its name takes you to the change, **✓** keeps the whole file and
  **✕** discards it (in **⋯**, before and after, side by side); for the whole
  proposal, **Keep all (N)** and **Discard all**.

What happens when you decide:

- **Keep** leaves the change in the file. On a red change, it removes those lines.
- **Discard** leaves those lines as they were.
- A **new file** you discard is deleted. In Visual Studio it goes to the Recycle Bin and, in projects with the old format (not
  SDK), you add the new files to the project yourself: **Add → Existing Item**.
- If you type in the file meanwhile, the changes follow their lines; a change you edit by hand counts as
  decided.
- When no changes are left, what is in the file is the starting point of the next round.

The files stay **unsaved**: save them with Ctrl+S (or turn on **Save after applying**). Ctrl+Z undoes
like any other edit.

> **Saving halfway:** with undecided changes, Ctrl+S asks before writing anything: **Keep all and save**,
> **Discard all and save**, or Cancel to go on reviewing. If you save some other way (File menu, Save All, or a build in Visual Studio),
> the file is written with old and new lines mixed; a notice says so and offers the same two ways out.

### Several files

When you decide the last change of a file, the next file with changes opens by itself. On the first line of
the file, **Next file** goes there at any time and says how many are decided ("1 of 3 files decided").

### Sensitive files

CI files (such as `.github/workflows/tests.yml`), `.vscode/`, settings, dependencies and files that may hold
secrets show their changes in the file like any other, with a **warning** next to the first change and a
**sensitive** badge in the panel. **Keep all** in the panel asks you to confirm each one.

If VS Code's auto save (`files.autoSave`) is on, showing the change would write it to disk before you decide.
In that case the **diff** opens instead, and the panel says why.

**While it writes.** The chat shows what it is going to do, the files so far and the last lines it is writing. When it ends, the proposal takes
its place. It needs server 0.15 or later.

**The delicate ones first.** In a proposal of several files, those that change passwords, prices, the database or run commands go
first, with a label that says why; documentation, tests and comments go last. They are simple rules over the names and the lines that change: a file
without a label can also be wrong. **Delicate files first** turns it off.

**It learns from your corrections.** If you always correct the same thing in what it proposes (it writes `var` and you change it to `int`),
after three times it asks whether to always write it like that. With **Yes** it goes to the project notes, which go with every message; with
**No** it does not ask again. The names of that code do not count: only what is a habit. It is found
on your PC, with no model. **Learn from your corrections** turns it off.

## 7. You decide, or apply at once

In the modes that change code, the list you see when you open the line above the text (or the **Proposed changes** setting)
decides what happens to each proposal:

- **I decide** (`review`): you decide every change, as described in the previous section.
- **Apply at once** (`auto`): the changes are written straight into the files as they arrive, with no colors. Ctrl+Z
  undoes them in each file. Sensitive files are never accepted for you: they wait in the file, in colors.
  Deleted files are left in the panel for you to decide.

This is for the chat. What the agent leaves depends on its own permission: if it asks, you decide on its changes; if it works
without asking, they are written when the check passes (see [Modes](#4-modes)).

The command **Switch between deciding on the changes yourself and applying them at once** changes from one to the other.

## 8. Refining a proposal and undoing a round

- **Refine**: while there are undecided changes, type another instruction (*"throw an exception instead
  of returning -1"*) and the proposal is redone on top of the previous one. Up to 10 rounds.
- **Let the model review it**: asks the assistant to review the diff before you keep it.
- **Undo this round**: in the history, under a proposal you kept something from, the **Undo this round**
  link puts **every** file it touched back as it was before it (files it created are deleted). It asks to
  confirm. It also works after closing the editor, for 30 days. What you changed later stays; if it was the same lines, it
  warns you before that is lost.

## 9. Fixing errors from the lightbulb

When the editor underlines an error or a warning, the **lightbulb** (Ctrl+.) offers:

- **Patogramer: fix "…"**: selects the error's lines and asks for the fix in *Fix* mode.
- **Patogramer: explain "…"**: asks what the error means and how to fix it, without changing anything.

### Buttons above the functions

Above the function where the cursor is there are buttons: **Explain**, **Tests**, **Fix** and **More…** (Refactor, Document,
Why is it like this? and Give it to the agent). They work on that whole function, with no need to select it. In VS Code they appear in the languages whose extension tells it where the functions are; in Visual Studio, in C# and Visual Basic.

With **Buttons above the functions** you choose: `cursor` (only that function), `all` (every one) or `off` (none).

## 10. Asking from the editor (Ctrl+I or Alt+I)

Without going to the panel: select some lines (or leave the cursor on one) and press **Ctrl+I** in VS Code or **Alt+I** in Visual Studio, or right
click → **Patogramer → Ask here, in the editor**. A box opens under those lines:

- Type and press **Ask** (Ctrl+Enter in Visual Studio): the answer appears in the box itself, as it is written.
- Type and press **Propose a change** (Enter in Visual Studio): the change appears in the file in colors, as from the panel.
  Keep it with **Alt+Y** or discard it with **Alt+N**; type again in the box to refine it.
- The **✕** closes the box, and in Visual Studio **Esc** too. Opening another one in the same file closes the previous one.

Everything is also kept in the panel's conversation. If GitHub Copilot is installed in VS Code, Ctrl+I is its: use the
right click or assign another shortcut to **Patogramer: Ask here, in the editor**.

### Code suggested while you type

Patogramer can suggest in grey how what you are writing goes on: **Tab** accepts it and **Esc** dismisses it. It is
**off** by default, because it asks the model every time you stop typing: it needs a fast model and uses many more tokens.
Turn it on with the panel's **⋯** button → **Suggestions while typing**, or in the settings.

**The next edit.** When you change something, such as a name or a parameter, it looks for the next place of the same file that should
change too, and shows it there: the old line marked, and the new one in grey next to it. **Tab** takes you there, **Tab** again accepts it
and looks for the next one, and **Esc** takes it away. It needs server 0.13 or later. **Suggest the next edit** turns it off.

**What it knows of your project.** Besides the code around the cursor, it sends pieces of the files that yours uses or that you have
open, and your latest edits, so it uses the names that exist. **Suggestions: look at other files** turns it off.
Nothing of files that may hold secrets is ever sent.

**Suggestions while typing** (the panel's **⋯** button, or in VS Code the icon in the bar at the bottom) is where you control all this: turn each thing
on or off, **pause for an hour**, leave out the files like the open one, and see how many suggestions you accepted in the last 7 days and
the tokens they took. Those numbers stay on your PC. If the server fails,
it waits ten seconds, and longer each time it fails again, up to five minutes.

## 11. Checking the project (tests or build)

The command **Run the project check** (also in the panel's **⋯** menu in VS Code), or the **Run the check
(…)** button under a decided proposal:

1. Saves the files the conversation changed.
2. Runs the project's check command. It is found from the repository: `npm test` (or `npm run build`),
   `dotnet test` / `dotnet build`, `python -m pytest`, `go test ./...`, `cargo test`, Maven or Gradle.
   Set your own with the **Check command** setting.
3. Shows the output live and, at the end, the result in the chat: **passes** or **fails**, with the output.
4. If it fails, **Fix it** sends the output to the assistant, which proposes the fix. **Run again** repeats
   the check.

With **Check after applying** on, the check runs by itself once you have decided every change of a
round and kept at least one.

### When a command or the build fails

If a command fails in VS Code's terminal, or the build of the solution in Visual Studio, the panel offers **Explain it** and **Fix it**: they send
the command and the end of what it wrote. Nothing is sent until you press one. Stopping a command with Ctrl+C does not count.

In VS Code you can also right-click the terminal → **Explain the last error of the terminal**. It needs the shell integration, which is
on by default in the usual shells. With **When the build fails** (`patogramer.failureHelp` in VS Code) you choose: `panel` (only the
buttons), `notice` (also a notice if the panel is not in sight) or `off` (nothing).

## 12. Conversations: history, search and export

- **Delete this chat**: the **bin** button at the top of the panel. It also withdraws its undecided changes.
  The notification lets you **Undo** the deletion, but does not put those changes back.
- Everything you discuss stays in the history, saved **per workspace** or **per solution**, and is still there after a
  restart.
- You can have **several conversations**. Each is named after its first message.
  - **+** (or *New conversation*) starts another, even if the current one is still working (up to 4 at a time). Each
    chat's undecided changes leave the files when you leave it, and come back when you open it again.
  - Click the name (or *Conversations…*) to list them: open, **rename** or **delete** with its buttons.
- **The magnifying glass** (or *Search the conversations…*) searches all of them, ignoring case and accents. Picking a
  result opens that conversation at that message.
- **Export** opens the conversation as a Markdown document, to keep it or paste it anywhere.
- **Delete every conversation** removes them after you confirm. In VS Code it is in the **⋯** menu; in Visual Studio, in **Extensions → Patogramer**.

Only the latest round of the current conversation has active buttons; earlier ones stay as a record.

## 13. Commit messages and pull request descriptions

- **Commit message**: the command **Write the commit message** or, in VS Code, the ✨ button of the **Source Control** view. It
  uses the staged changes; if nothing is staged, every uncommitted change. In VS Code the message goes into the
  commit box, or to the clipboard if the repository is not found. In Visual Studio it **is copied to the clipboard** and
  **Git Changes** opens: paste it there. Review it and commit yourself.
- **Pull request description**: *Write the pull request description* compares your branch with its base
  (`origin`'s default branch, or `main`/`master`) and opens the description in a new document: title,
  summary, changes and how to test.

Neither adds mentions of tools or `Co-Authored-By` lines. Always review the text before you use it.

### Resolving conflicts

When Git cannot join two changes it leaves both in the file, between `<<<<<<<` and `>>>>>>>`. Patogramer proposes how to join them:

- With the file open, press **Resolve with Patogramer** above the conflict, or **Resolve the conflicts** in the panel.
- The command **Resolve the Git conflicts**, with no conflict in the open file, takes all those of the repository. In the **Source Control** view of VS Code, you can also right click the file under *Merge Changes*.

The model gets the file, the commits of each side and what each one changed, and says what each wanted. You keep or discard the result as
any other change. If a conflict mark is left, it warns you and is never written by itself. Then **save the file and stage it** (`git add`):
Patogramer does not do it for you. If one side deleted the file, there is nothing to join: you decide whether it stays.

### Why is this like this?

Select some lines (or leave the cursor on one), and choose **Why is this like this? (Git)** in the commands or in **More…**, above the function. It answers from the last eight
commits that touched those lines, naming them, and says so if none explains it. What it sends is their messages, dates and changes, not who
wrote them. Lines not committed yet have no history, and that of files that may hold secrets is not sent.

## 14. Demo mode

Demo mode lets you try the extension with no server and no model. Turn it on with **Try demo mode** in
the panel, with the command **Turn demo mode on or off**, or with the **Demo mode** setting.

In demo mode:

- *Ask* always gives the same answer (an explanation of demo mode), written bit by bit.
- The modes that change code add a comment to the open file, above the selection.
- *Review changes* gives an example finding.
- The commit message and the pull request description are written from the diff, with no model.
- *Explore the project* really searches for the longest word of your question, so you see how it is shown. Nothing
  leaves your PC.
- *Agent* shows you an example plan, writes an example comment in the copy and runs `git status`, so you see how it asks for
  permission.
- *Read the whole repository* says what it would take with a real model and writes an example guide, which is
  never sent to a model.

To leave it: **Leave demo mode** at the top of the panel.

## 15. Keyboard shortcuts

| Shortcut | Action | When |
|---|---|---|
| Enter | Send the message | In the message box |
| Shift+Enter | Line break | In the message box |
| Alt+Y | Keep the change at the cursor | With proposed changes in the file |
| Alt+N | Discard the change at the cursor | With proposed changes in the file |
| Tab / Esc | Go to the next edit and accept it / dismiss it | While one is shown in the file |
| Ctrl+S | Decide the changes and save | With proposed changes in the file |
| Alt+] | Go to the next change | With proposed changes in the file |
| Alt+[ | Go to the previous change | With proposed changes in the file |
| Ctrl+I (VS Code) or Alt+I (Visual Studio) | Ask or ask for a change here, in the editor | In a file (if Copilot does not use it) |
| Tab | Accept the code suggested in grey | With the suggestions on |
| @ | Add a file, a folder, your changes or the errors | In the message box |
| Ctrl+. | Lightbulb: Patogramer fix / explain | On an error or warning |

Every command can have its own: in VS Code, in **File → Preferences → Keyboard Shortcuts**; in Visual Studio, in **Tools →
Options → Environment → Keyboard**. Search for "Patogramer". On keyboards where the brackets need AltGr, give another one to the
commands that go to the next or previous change. On macOS, Alt is ⌥.

## 16. Settings

Those of the agent that its level already chooses (Quick, Balanced or Thorough) are apart, in **advanced**: there is no need to touch
them. In VS Code every name starts with `patogramer.`, and Yes and No are `true` and `false`.

| Setting | In VS Code | Default | What it does |
|---|---|---|---|
| **Server address** | `serverUrl` | `http://localhost:8080` | The Patolink server's address |
| **Demo mode** | `demoMode` | No | Demo mode, with no server or model |
| **Model** | `model` | `strong` | Which model answers, if the server has two: `strong` (powerful) or `fast` |
| **Remember the sign-in** | `rememberSignIn` | Yes | Remember the sign-in across restarts (encrypted) |
| **Proposed changes** | `proposalMode` | `review` | `review` (in the file) or `auto` (write at once). Only for the chat |
| **Save after applying** | `saveAfterApply` | No | Save the files when you keep a change |
| **Send the Error List** | `sendProblems` | Yes | Send the files' errors and warnings |
| **Hide passwords and keys** | `hideSecrets` | Yes | Replace the passwords and keys written in the code before it is sent |
| **Include related files** | `includeRelatedFiles` | Yes | Send the related files (up to 4) |
| **Let the model explore the project** | `exploreProject` | Yes | Let the model search and read the project by itself |
| **Send the project guide** | `includeProjectGuide` | Yes | Send the project guide, if there is one |
| **Agent: permissions** | `agentPermissions` | `ask` | `ask` (the agent asks for permission) or `auto` (without asking). It also decides what is done with its changes |
| **Agent: show the plan first** | `agentPlan` | Yes | The agent shows its plan and waits for your yes. Only with `ask` |
| **Agent: review its own changes** | `agentReview` | Yes | The agent reviews its own changes and fixes what it finds |
| **Agent: test first** | `agentTestFirst` | Yes | A bug is fixed with a test that fails without the fix and passes with it |
| **Agent: related tests first** | `agentRelatedTests` | Yes | While it works, it runs only the tests of what it has changed, and all of them at the end |
| **Agent: helpers that write** | `agentHelpers` | No | In large changes, several helpers may write at the same time |
| **Agent: container** | `agentContainer` | *(empty)* | The image of the container where the agent runs its commands. Empty: on your PC |
| **Agent: network in the container** | `agentContainerNetwork` | No | Whether they have network there |
| **Agent: each model its part** | `agentMixModels` | Yes | With two models, each one does what suits it |
| **Agent: model** | `agentModel` | `strong` | Which model works for the agent, if the server has two |
| **Agent: tasks at once** | `agentsAtOnce` | `1` | How many tasks it does at once, 1 to 4; the others wait |
| **Suggest code while typing** | `completions` | No | Suggest code in grey while you type |
| **Suggestions: look at other files** | `completionsContext` | Yes | To suggest code, send also pieces of other files and your latest edits |
| **Suggestions: not in** | `completionsOffFor` | *(empty)* | What has no suggestions while typing: languages in VS Code, extensions such as `.md .txt` in Visual Studio |
| **Suggest the next edit** | `nextEdits` | Yes | Show where else in the file something should change |
| **Delicate files first** | `riskFirst` | Yes | In a proposal, the delicate files first and the trivial ones last |
| **Learn from your corrections** | `learnCorrections` | Yes | Offer to write down as a rule what you always correct |
| **Agent: most steps** | `agentMaxRounds` | `60` | The most steps in one of the agent's tasks |
| **Agent: most tokens** | `agentMaxTokens` | `2000000` | The most tokens in one of the agent's tasks |
| **Agent: MCP servers** | `mcpServers` | *(empty)* | MCP servers the agent may use |
| **Database schema command** | `databaseSchemaCommand` | *(empty)* | The command that writes the tables of the database, such as `sqlite3 app.db .schema`; without passwords |
| **Check command** | `checkCommand` | *(empty)* | The check command; empty = found from the repository |
| **Check after applying** | `checkAfterApply` | No | Run the check by itself at the end of a round |
| **Language** | `language` | `auto` | Panel language: `auto`, `en` or `es` |
| **Notices of the system** | `systemNotices` | Yes | A notice of the system when the agent finishes or needs you and you are in another window |
| **First steps** | `firstSteps` | Yes | Show the three first steps to who has just installed it |
| **Buttons above the functions** | `functionButtons` | `cursor` | Buttons above the functions: `cursor`, `all` or `off` |
| **When the build fails** | `failureHelp` | `panel` | What to offer when the build fails, or a command of the terminal in VS Code: `panel`, `notice` or `off` |

In VS Code, the agent's settings and `patogramer.completions` are only read from your user settings: a repository cannot change them.

Where Visual Studio keeps everything:

| What | Where |
|---|---|
| The settings | `%APPDATA%\Patogramer\settings.json` |
| The conversations, per solution | `%LOCALAPPDATA%\Patogramer\history` |
| Your session, encrypted for your Windows user | `%LOCALAPPDATA%\Patogramer` |

### The colors

**In Visual Studio:** in **Tools → Options → Environment → Fonts and Colors**, the items **Patogramer: added lines**,
**Patogramer: removed lines** and **Patogramer: changed lines**. The foreground is the color of the bar and the
marks; the background, that of the lines.

**In VS Code:** in `workbench.colorCustomizations`, with `patogramer.addedLineBackground`,
`patogramer.deletedLineBackground` and `patogramer.modifiedLineBackground` (backgrounds),
`patogramer.modifiedTextBackground` (the words that change inside a line), and
`patogramer.addedLineMarker`, `patogramer.deletedLineMarker` and `patogramer.modifiedLineMarker` (the bar
on the left and the marks). For all the themes, or only for one:

```json
"workbench.colorCustomizations": {
  "patogramer.addedLineBackground": "#2ea04370",
  "[Abyss]": { "patogramer.modifiedLineBackground": "#d2992228" }
}
```

## 17. Accessibility and themes

**Color is never the only cue.** Each change has its mark in the margin (**+**, **−**, **~**), removed lines are **struck through**,
and above each change it says what it is ("~1 line changed"). If the colors look too strong or too weak in your theme, change them
(see [The colors](#the-colors)).

**Themes.** In Visual Studio, the panel, the dialogs and the box in the editor use the colors of its theme and change with it. In VS
Code, the colors were measured in the 19 themes it ships with (Dark Modern, Light Modern, High Contrast dark and light, Monokai,
Solarized, Abyss, Kimbie, Quiet Light, Red, Tomorrow Night Blue…) and checked with real screenshots:

- each line's color always stands out from the editor background;
- text on the color keeps a contrast of 4.5:1 or more in every theme except Abyss and Solarized Dark,
  whose own text already has little contrast (5.6:1 and 4.7:1 without colors); there it drops to about
  3.5:1.

**Screen readers.** The colors and the "was: …" text are not read aloud, so:

- **Alt+]** and **Alt+[** say in the status bar which change you are on and what it is: "Change 2 of 4. ~1 line changed:
  now `int Sides = 4;`; was `int Sides = 3;`. Alt+Y keeps it, Alt+N discards it."
- **Alt+Y** and **Alt+N** confirm what was done and how many changes are left.
- In VS Code, these messages also appear as a notification (which the screen reader reads) when it is in screen reader mode
  (`editor.accessibilitySupport` set to `on`; VS Code offers it when it detects one).
- In the panel, toggles say whether they are on, the @ list works with the keyboard, and the size meter
  and status messages are announced.

**High contrast and less motion.** In high contrast themes the panel uses borders instead of subtle
backgrounds, and outlines what is turned on. If your system asks for reduced motion, or animations are off in Windows, the panel
does not animate anything.

**Tested so far in Visual Studio:** version 3.4, in Visual Studio 2022 17.13 with the dark theme and demo mode: the panel, the first steps, the buttons above
the functions, keeping and discarding changes, a whole task of the Agent, a build that fails, the summary of the week and the
settings. The rest has automatic tests, and has not been tried by hand inside Visual Studio.

## 18. Security and privacy

- There are **no model credentials on your PC**: only your session or the API token, encrypted in the system's secure store (VS Code) or for your Windows user (Visual Studio).
- What you send goes to **your Patolink server** and from there to its model (Palantir's or a local
  one). Nothing is sent to
  any other service, except the web pages and MCP tools you allow the agent.
- Files that may hold secrets (`.env*`, `*secret*`, keys, certificates, `appsettings.<environment>.json`)
  **are not sent without your confirmation**.
- The server writes down **how many tokens you use and on what kind of task**, with your e-mail; the managers see it. It does
  not keep what you ask or your code.
- With the **suggestions while typing** on, the code around the cursor, pieces of related or open files and your latest edits are
  sent each time you stop typing, never those of files that may hold secrets.
- Your **thumbs** are added up by kind of work, without your name.
- **Reading the whole repository** sends all its code to that server and its model, except the files that may hold
  secrets. They are recognised by their name, and private keys also by their content.
- **Passwords and keys written inside the code** are replaced by something like `HIDDEN_SECRET_1a2b3c_00001` before anything is
  sent, and put back in the changes it proposes. In the answers of the chat you see the replacement. It finds the usual
  ones: known kinds of keys, connection strings and what is assigned to a name such as `password` or `apiKey`. It is a
  **help, not a guarantee**. **Hide passwords and keys** turns it off.
- With **explore the project**, the same goes for what the model searches and reads by itself: it does not see those
  files. All it looks at is shown in the chat.
- The **Agent** runs commands on your PC, with your user, or [in a container](#running-its-commands-in-a-container). With *Ask permission* it runs none without your yes. With
  *Without asking* it refuses those that look risky, but it cannot recognise them all. It works in a copy that is
  deleted when it ends.
- The agent can **read a web page** if you allow it: that site gets the address asked for, and nothing else of yours is
  sent on purpose. Look at the address before you allow it: it could carry something in it.
- Changes to sensitive files (CI, settings, dependencies, `.vscode/`) are never accepted for you, not even
  with *Apply at once*.
- Nothing is ever written outside the repository, inside `.git` or through symbolic links.
- A server that is not on this same PC must use `https://`.

## 19. Troubleshooting

**"The server is busy: waiting for your turn".** Others asked before you, or you already have several requests at once. It
goes on by itself; you can also cancel it.

**"Not connected" or "Cannot reach the Patolink server".** Check the **Server address**, that the server
is running, and that you use `https://` if it is not on your PC. Click **What is wrong?** and it looks for you (see
[Check the connection](#check-the-connection)).

**"The API token is missing or wrong".** Click **Save the API token…** and paste the one your team gives you. If
you had already done it, it has been changed on the server.

**"The request does not fit in the model's context".** Remove files from the context or select only the fragment
that matters: your own models usually take less text.

**It asks me to sign in again.** The session expired or was revoked. Click **Sign in with your company
account**.
In remote VS Code (SSH, WSL, containers), VS Code brings the browser back through the same port of your PC. If it cannot, it
gives you a **code** to write in your company's page, if the company allows that way of signing in.

**I see no colors.** Check that the line above the text says **I decide**. In VS Code with auto save on,
sensitive files open as a diff (the panel says so). If the colors are faint in your theme, change them
(see [Accessibility and themes](#17-accessibility-and-themes)).

**Answers do not appear bit by bit.** Your server is older and does not support it; the answer arrives
whole at the end. Ask for it to be updated.

**Reading the repository fails with a local model.** Most likely each piece of code does not fit in its context.
Ask for `PATOLINK_GUIDE_CHARS` to be lowered on the server; what was read is not lost.

**The agent says "Not tried".** It found no tests or build, or you said no to running them. Set the command in
**Check command**.

**The tests pass in my project and fail with the agent.** The copy usually lacks something Git ignores: a `.env`, a
generated file. Say in the message how to make it.

**"This server does not offer the agent mode".** It is an old version, or it is switched off (`PATOLINK_AGENT`).

**The terminal chip does not appear (VS Code).** It needs the terminal's shell integration (VS Code 1.93+, on by
default in PowerShell, bash and zsh). Open a new terminal after installing the extension.

**The panel says it needs WebView2 (Visual Studio).** It is the Microsoft Edge component that draws the panel; Windows 11 has
it. Install it from [Microsoft's WebView2 page](https://developer.microsoft.com/microsoft-edge/webview2) and open the panel again.

**"No tests or build found to run".** Set the command in **Check command**.

**Ctrl+I opens Copilot, not Patogramer (VS Code).** Copilot takes it when it is installed. Use right click →
Patogramer → Ask here, or assign it another shortcut.

**Alt+I or Alt+Y does nothing (Visual Studio).** Another extension may use those shortcuts. Use the buttons or the right
click, or give the commands another combination in **Options → Environment → Keyboard**.

**Dragging a file does nothing (VS Code).** Hold Shift while dropping it on the message box.

**I saved with undecided changes.** In the notice that appears, choose **Keep all and save** or **Discard
all and save**. If you closed it, decide the changes and save again.

---

*The duck icon is "duck" from [Material Design Icons](https://pictogrammers.com/library/mdi/)
(Apache 2.0). See `ThirdPartyNotices.md`.*
