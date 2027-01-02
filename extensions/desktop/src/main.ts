// Patogramer in a window of its own. This is only the window: what it does is in desk.ts, and what is seen in page/.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, IpcMainEvent, Menu, app, dialog, ipcMain, net, protocol, safeStorage, shell } from "electron";
import { t } from "../../vscode/src/core/i18n";
import { Desk, Request } from "./desk";
import { useLanguage } from "./language";
import { Settings } from "./settings";

const SCHEME = "patogramer";
const PAGE = `${SCHEME}://app/page/index.html`;
const HOME = path.join(__dirname, "..", "..", "..");
/** What the page can load, and from where. Nothing else of this computer. */
const FOLDERS: Record<string, string> = { page: path.join(HOME, "page"), panel: path.join(HOME, "out", "panel") };

let window: BrowserWindow | undefined;
let desk: Desk | undefined;

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);

/** The folder it is opened with, if any. */
function folderIn(args: string[]): string | undefined {
  const given = args.slice(app.isPackaged ? 1 : 2).find((arg) => !arg.startsWith("-"));
  return given && fs.statSync(given, { throwIfNoEntry: false })?.isDirectory() ? path.resolve(given) : undefined;
}

function serve(request: globalThis.Request): Promise<Response> | Response {
  const [, top, ...rest] = decodeURIComponent(new URL(request.url).pathname).split("/");
  const folder = Object.hasOwn(FOLDERS, top) ? FOLDERS[top] : undefined;
  const file = folder && path.join(folder, ...rest);
  return file?.startsWith(folder + path.sep) ? net.fetch(pathToFileURL(file).toString()) : new Response(undefined, { status: 404 });
}

function open(): void {
  const texts = useLanguage(app.getLocale());
  const data = app.getPath("userData");
  const sealed = safeStorage.isEncryptionAvailable();
  const settings = new Settings(data, {
    close: (text) => (sealed ? safeStorage.encryptString(text).toString("base64") : undefined),
    open: (text) => {
      try {
        return safeStorage.decryptString(Buffer.from(text, "base64"));
      } catch {
        return undefined; // of another user, or damaged: it is asked for again
      }
    },
  });
  const win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 560, minHeight: 420, title: "Patogramer", icon: path.join(HOME, "icon.ico"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window = win;
  desk = new Desk({
    data,
    show: (event) => win.isDestroyed() || win.webContents.send("desk", event),
    pickFolder: async () => (await dialog.showOpenDialog(win, { title: t("Open folder"), properties: ["openDirectory"] })).filePaths[0],
    sure: async (message, yes) => (await dialog.showMessageBox(win, { type: "question", message, buttons: [t("Cancel"), yes], defaultId: 0, cancelId: 0 })).response === 1,
    call: () => win.isFocused() || win.flashFrame(true),
  }, settings, folderIn(process.argv));

  // Only the page of the program talks to it, and it never goes anywhere else.
  const ours = (event: IpcMainEvent) => event.senderFrame?.url === PAGE;
  ipcMain.on("texts", (event) => (event.returnValue = ours(event) ? texts : undefined));
  ipcMain.on("page", (event, request: Request) => {
    if (ours(event)) {
      desk!.handle(request).catch((error: unknown) => dialog.showErrorBox("Patogramer", error instanceof Error ? error.message : String(error)));
    }
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  win.webContents.session.setPermissionRequestHandler((_contents, permission, answer) => answer(permission === "clipboard-sanitized-write"));
  win.webContents.on("context-menu", (_event, { isEditable, selectionText }) => {
    if (isEditable || selectionText) {
      Menu.buildFromTemplate([
        { role: "cut", label: t("Cut"), visible: isEditable }, { role: "copy", label: t("Copy") }, { role: "paste", label: t("Paste"), visible: isEditable },
      ]).popup();
    }
  });
  win.on("close", (event) => {
    const leave = !desk!.running || dialog.showMessageBoxSync(win, {
      type: "question", message: t("There is a task running. If you leave, what it did is lost."), buttons: [t("Stay"), t("Leave")], defaultId: 0, cancelId: 0,
    }) === 1;
    if (!leave) {
      event.preventDefault();
    }
  });
  void win.loadURL(PAGE);
}

if (app.requestSingleInstanceLock()) { // two would write over each other's conversations
  app.on("second-instance", () => {
    window?.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => {
    if (process.platform !== "darwin") {
      Menu.setApplicationMenu(null);
    }
    protocol.handle(SCHEME, serve);
    open();
  });
} else {
  app.quit();
}
