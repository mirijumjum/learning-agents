# DevFactory for Visual Studio — User manual

*Version 1.1 · [Versión en español](manual.es.md)*

DevFactory is a coding assistant inside Visual Studio. You ask about your code or ask for a change; it
answers or proposes the edits as a diff, and you decide what to apply. Behind it is your company's
**DevFactory server**, which uses **Palantir**'s models or one of its own. You sign in with your work e-mail; the
credentials of the models stay on the server.

> The extension's panel and menus are in Spanish. This manual gives each name as it appears on screen,
> followed by its meaning.

## Contents

1. [Install](#1-install)
2. [Getting started](#2-getting-started)
3. [The panel](#3-the-panel)
4. [What it can do](#4-what-it-can-do)
5. [Context: what the agents see](#5-context-what-the-agents-see)
6. [Reviewing and applying a proposal](#6-reviewing-and-applying-a-proposal)
7. [Reviewing your own changes](#7-reviewing-your-own-changes)
8. [Full tasks on the server](#8-full-tasks-on-the-server)
9. [Trying it without a model](#9-trying-it-without-a-model)
10. [Settings and where they are stored](#10-settings-and-where-they-are-stored)
11. [Security and privacy](#11-security-and-privacy)
12. [Troubleshooting](#12-troubleshooting)
13. [Known limitations](#13-known-limitations)

---

## 1. Install

You need Visual Studio 2022 **17.9 or later** on Windows, and Git for reviewing your changes.

1. Get the installer, `devfactory-visual-studio.vsix`. Your team gives it to you, or build it (see below).
2. Close Visual Studio.
3. Double-click the file and follow the installer.
4. Open Visual Studio. The menu **Extensiones → DevFactory** (Extensions → DevFactory) appears.

**Update:** the same steps with the new file. **Uninstall:** **Extensions → Manage Extensions → DevFactory →
Uninstall**.

### Build the installer

You need the .NET 8 SDK or later. From the repository's root folder, in PowerShell:

```powershell
.\dev.ps1 build visual-studio
```

The file is left in `dist\devfactory-visual-studio.vsix`.

## 2. Getting started

### Connect

1. Open the panel: **View → Other Windows → Abrir el panel de DevFactory** (Open the DevFactory panel).
2. In **Servidor** (Server), type the address your team gave you, for example `https://devfactory.lan`. For a
   server on your own PC, `http://localhost:8080` works; other machines need `https://`.
3. Click **Conectar** (Connect).
4. Click **Iniciar sesión con tu cuenta de empresa** (Sign in with your company account). Your browser opens; sign
   in with your work e-mail and come back to Visual Studio. The panel shows "Conectado como…" (Connected as…) with your e-mail and
   which models answer.

Leave **Recordar la sesión en este PC** (Remember the session on this PC) ticked so you do not have to sign
in every time you open Visual Studio.

### Your first change

1. Open a code file and select a function.
2. Right click → **DevFactory → Proponer un cambio…** (Propose a change).
3. In the panel, type what you want, for example *"Check that b is not zero"*, and click **Proponer**
   (Propose).
4. Look at the diff and click **Aplicar** (Apply). The change enters the editor **unsaved**.
5. Save with Ctrl+S if you like it, or undo it with Ctrl+Z.

## 3. The panel

From top to bottom:

| Part | What it is for |
|---|---|
| **Servidor** (Server) | Address, connection and sign-in |
| **Qué hacer** (What to do) | The mode list (see [section 4](#4-what-it-can-do)) |
| **Contexto** (Context) | The files the agents will see (see [section 5](#5-context-what-the-agents-see)) |
| Text box | Your question or instruction. The line above says what to write in each mode |
| Main button | Sends. Its name changes with the mode: **Preguntar**, **Proponer**, **Revisar** or **Enviar la tarea** |
| **Cancelar** (Cancel) | Stops the request in progress |
| **Empezar de nuevo** (Start over) | Forgets the current proposal and starts from the files as they are |
| Results | The answer, the proposal with its diff, the review or the task's progress |
| **Tareas recientes** (Recent tasks) | Your tasks on the server. **Actualizar la lista** refreshes it and **Ver** opens one |
| Bottom line | The status of the last action, and the tokens it used |

## 4. What it can do

| Mode | What it does | Changes files? |
|---|---|---|
| **Preguntar** (Ask) | Answers questions about your code | No |
| **Proponer un cambio** (Propose a change) | Any change you describe | Proposes |
| **Generar pruebas** (Generate tests) | Tests for the selection or the file, with the framework the project uses. The text is optional | Proposes |
| **Corregir un error** (Fix a bug) | Describe the bug, or paste the compiler's or the test's message | Proposes |
| **Refactorizar** (Refactor) | Improves the structure without changing the behaviour | Proposes |
| **Documentar** (Document) | Adds documentation comments. The text is optional | Proposes |
| **Revisar mis cambios sin confirmar** (Review my uncommitted changes) | Looks for problems in your Git changes | No |
| **Tarea completa en el servidor** (Full task on the server) | A new program with its tests and documentation | On the server |

### From the menus

**Right click in the editor → DevFactory**, or **Extensions → DevFactory**:

| Command | What it does |
|---|---|
| **Preguntar sobre este código…** (Ask about this code) | Opens the panel ready for your question |
| **Explicar la selección** (Explain the selection) | Explains it right away |
| **Proponer un cambio…** (Propose a change) | Opens the panel ready for your instruction |
| **Generar pruebas** (Generate tests) | Starts right away |
| **Corregir un error…** (Fix a bug) | Opens the panel so you can describe it |
| **Documentar** (Document) | Starts right away |
| **Añadir este archivo al contexto** (Add this file to the context) | Adds it to the list |
| **Revisar mis cambios sin confirmar** (Review my uncommitted changes) | Starts right away. Only in **Extensions → DevFactory** |
| **Nueva tarea completa…** (New full task) | Opens the panel ready for the task. Only in **Extensions → DevFactory** |

It works with any language you use in Visual Studio: C#, C++, Visual Basic, TypeScript, SQL and others.

## 5. Context: what the agents see

They see **only the files in the list**, plus the selection. Nothing else in your solution is sent.

- The menu commands add the open file and take its selection.
- **Archivo activo** (Active file) adds the one open in the editor.
- **Añadir…** (Add) opens a dialog to choose several.
- **✕** removes a file, and **Vaciar** (Empty) removes them all.
- **Quitar** (Remove), next to the selection, sends the whole file with nothing highlighted.

Files are sent as they are in the editor, including unsaved edits. Binary files and those over 400 KB are
not accepted. The server allows 60 files and 400,000 characters per request.

All the files must be from the same repository. Adding one from another starts a new list.

> If the change affects other files, such as an interface or its tests, add them too. The agents cannot
> change correctly what they cannot see.

## 6. Reviewing and applying a proposal

Each proposed file shows what happens to it, **CAMBIO** (change), **NUEVO** (new) or **BORRAR** (delete), and
how many lines are added and removed.

| Button | What it does |
|---|---|
| **Ver diff** (View diff) | Shows its lines: added in green, removed in red |
| **Aplicar** (Apply) | Writes the change into the editor, unsaved |
| **Descartar** (Discard) | Rejects it |
| **Aplicar todo / Descartar todo** (Apply all / Discard all) | The same with every pending file |
| **Revisar la propuesta** (Review the proposal) | Another agent looks for errors before you apply |

**Refine it.** After a proposal, type another instruction and click **Refinar la propuesta** (Refine the
proposal): the next one builds on it. There can be up to 10 rounds. To begin again from the files as they
are, use **Empezar de nuevo** (Start over).

**When you apply:**

- A changed file stays unsaved: Ctrl+Z undoes it.
- A new file is created on disk. In projects with the old format (not SDK-style), add it yourself with
  **Add → Existing Item**.
- A deletion asks first, and the file goes to the Recycle Bin.
- If the file changed after the proposal was made, it warns you before overwriting.
- Sensitive files (`.github/`, `.env*`, `appsettings*`, `nuget.config`, `Directory.Build.*`, keys) show a
  warning and ask you to confirm.
- Each file keeps its line endings.

## 7. Reviewing your own changes

**Extensions → DevFactory → Revisar mis cambios sin confirmar** sends the Git differences of the repository,
new files included, and lists what it finds with its severity. Click a location to open the file at that
line.

You need a file of the repository open or in the context, so it knows which repository to review. In the
text box you can say what to look at, for example *"security only"*, and send it from the panel.

It is a good habit before each commit. It does not replace a review by another person.

## 8. Full tasks on the server

Choose **Tarea completa en el servidor**, describe a small program and send it. It takes several minutes and
the panel shows its progress.

- The task **continues on the server** even if you close Visual Studio. Find it later in **Tareas recientes**.
- **Cancelar** stops following it; **Cancelar la tarea** (Cancel the task) stops the task itself.
- **Abrir el resultado** (Open the result) downloads the code, the tests and the documentation, and opens the
  folder.

Full tasks create new Python programs: they do not change your solution. For that, use the other modes.

## 9. Trying it without a model

This extension has no demo mode of its own, but the server has one. You need Python
3.10 or later. From the repository's root folder:

```powershell
.\dev.ps1 setup server
```

```powershell
.\dev.ps1 serve
```

In the panel, set `http://localhost:8080` and click **Conectar**. In demo mode it always proposes the
line `// changed by the demo` in the first file: enough to see the whole flow without spending anything.

## 10. Settings and where they are stored

| What | Where |
|---|---|
| Server address, whether to remember the session, documentation languages | `%APPDATA%\DevFactory\settings.json` |
| Your session, encrypted for your Windows user | `%LOCALAPPDATA%\DevFactory\signin-*.bin` |
| Downloaded task results | `%LOCALAPPDATA%\DevFactory\jobs` |

- `Languages` in `settings.json` says which languages the full tasks' documentation is translated into, for
  example `"en,fr"`. Edit it with Visual Studio closed.
- The `DEVFACTORY_URL` environment variable sets the server's address the first time.
- `DEVFACTORY_API_TOKEN` is used with servers with no company sign-in, for testing. The extension never saves it.

## 11. Security and privacy

- There are **no model credentials on your PC**. You sign in on your company's own page and the extension never sees
  your password.
- Your session is stored encrypted, only if you leave **Recordar la sesión** ticked. **Cerrar sesión** (Sign
  out) deletes it.
- What you send goes to **your DevFactory server** and from there to its model (Palantir's or a local
  one), and nowhere else.
- Check the context list before sending: this extension does **not** ask before sending a file with secrets.
- Nothing is written outside the repository, in `.git` or through links.
- A server on another machine must use `https://`.

## 12. Troubleshooting

| Symptom | Solution |
|---|---|
| "Cannot reach the DevFactory server" | Check the address, that you are on the company's network or VPN, and that the server is running |
| "Use https:// for a server on another machine" | `http://` is only for your own PC |
| Certificate error | The server's certificate is not installed on your PC: ask whoever looks after the server |
| "Vuelve a iniciar sesión" (sign in again) | The message says why. If the session expired, click **Iniciar sesión con tu cuenta de empresa** again |
| The browser says it cannot open 127.0.0.1 | Another program uses the port, or the sign-in was cancelled. Try again |
| "Añade al menos un archivo al contexto" | Add a file to the context: a change needs at least one |
| "…no parece un archivo de texto o es demasiado grande" | It is binary or over 400 KB |
| Error 403 | The server has no access to the model. Tell whoever looks after it |
| Error 429 | The models' usage limit was reached. Wait a minute |
| DevFactory is not in the right-click menu | Use **Extensions → DevFactory**: it has the same commands |
| The menu commands are greyed out | Click inside a code file first |

## 13. Known limitations

- The panel and the menus are only in Spanish.
- The diff is shown in the panel, not in Visual Studio's compare window.
- Answers arrive whole, not as they are written.
- The proposal is applied per file, not change by change. The VS Code extension does have that.
- **Not yet tested inside Visual Studio against real models.** The core has automated tests, and the
  installer builds with no warnings.
