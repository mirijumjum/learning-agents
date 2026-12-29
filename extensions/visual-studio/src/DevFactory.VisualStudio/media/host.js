// Gives panel.js (the panel of the VS Code extension) what it expects from VS Code, over WebView2.
(function () {
  const web = window.chrome.webview;
  const KEY = "devfactory";

  window.acquireVsCodeApi = () => ({
    postMessage: (message) => web.postMessage(message),
    getState: () => JSON.parse(sessionStorage.getItem(KEY) || "null"),
    setState: (state) => sessionStorage.setItem(KEY, JSON.stringify(state)),
  });

  web.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type !== "theme") {
      window.dispatchEvent(new MessageEvent("message", { data: message }));
      return;
    }
    for (const [name, value] of Object.entries(message.variables)) {
      document.documentElement.style.setProperty(`--vscode-${name}`, value);
    }
    document.documentElement.style.colorScheme = message.dark ? "dark" : "light";
    document.body.classList.toggle("vscode-high-contrast", message.highContrast);
    document.body.classList.toggle("vscode-light", !message.dark && !message.highContrast);
  });

  // A page cannot read where a dropped file is: WebView2 gives the path to the extension.
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    if (files.length) web.postMessageWithAdditionalObjects({ type: "dropFiles" }, files);
  }, true);
})();
