// What the files shared with the panel of the extensions expect of who shows them.
globalThis.acquireVsCodeApi = () => ({ getState: () => undefined, setState: () => undefined, postMessage: () => undefined });
