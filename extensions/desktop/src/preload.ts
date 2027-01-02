// All that the page can do: send a message to the program, and hear what it tells.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("patogramer", {
  send: (request: unknown) => ipcRenderer.send("page", request),
  listen: (show: (event: unknown) => void) => ipcRenderer.on("desk", (_event, told) => show(told)),
  texts: () => ipcRenderer.sendSync("texts") as unknown,
});
