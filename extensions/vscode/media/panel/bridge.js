// The way to the extension: VS Code gives it, and host.js in Visual Studio.
const vscode = acquireVsCodeApi();

/** What the panel kept from the last time it was open. */
export const saved = vscode.getState() || {};

/** Keeps something for the next time the panel opens. */
export const save = (state) => vscode.setState(state);

/** Every action of the panel is a message to the extension. */
export const post = (type, extra) => vscode.postMessage({ type, ...extra });
