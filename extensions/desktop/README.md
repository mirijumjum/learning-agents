# Patogramer for the desktop

*[Versión en español](README.es.md)*

The same assistant in a window of its own, without an editor. You open the folder of a project and choose how to talk to it:

- **Chat** answers about the project and changes nothing.
- **Program** does a task in a copy of the project. It asks before it runs a command, shows the changes, and applies them only if you say so.

The conversations of each folder stay on the left. **`@`** names a file, that goes with the message.

## Try it

You need [Node.js](https://nodejs.org) 22.12+. In this folder:

```powershell
npm ci
```

```powershell
npm start
```

**Try without a server** gives example answers. To use a model, write the address of your Patolink server. It is at the bottom left.

## Build the program

```powershell
npm run package
```

It is left in `dist\Patogramer-win32-x64`, and opens with `Patogramer.exe`. It takes about 360 MB, because it carries its own
browser (Electron). It is not signed, so Windows may warn the first time on another PC.

## What it keeps on your PC

In `%APPDATA%\Patogramer`: the address, the last folders and the conversations, which may have pieces of your code. The token and the
sign-in are encrypted by Windows for your user.

## How it is made

| File | What it is |
|---|---|
| `src/main.ts`, `src/preload.ts` | The window, and the only way from the page to the program |
| `src/desk.ts` | What the page can ask for, and what it is told |
| `src/conversation.ts`, `src/chats.ts`, `src/settings.ts` | What is said, and what is kept |
| `page/` | What is seen |

The two modes, the connection and the tools are those of [the extension](../vscode) (`src/cli/` and `src/core/`), and the answers are
drawn with the files of its panel. `npm test` tests it without opening a window.
