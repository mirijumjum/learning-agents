import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Controller } from "./controller";

/** The DevFactory panel in the side bar: a webview that draws the controller's state. */
export class PanelView implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly id = "devfactory.panel";
  private view: vscode.WebviewView | undefined;
  private pendingInput: { text: string; send: boolean } | undefined;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: Controller,
  ) {
    this.subscription = controller.onDidChange(() => this.postState());
  }

  dispose(): void {
    this.subscription.dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage(async (message) => {
      if (message?.type === "ready" && this.pendingInput) {
        void view.webview.postMessage({ type: "input", ...this.pendingInput });
        this.pendingInput = undefined;
      }
      await this.controller.handle(message);
    });
    view.onDidChangeVisibility(() => view.visible && this.postState());
    view.onDidDispose(() => (this.view = undefined));
  }

  /** Shows the panel; optionally fills the text box (and sends it). */
  async reveal(input?: { text: string; send: boolean }): Promise<void> {
    await vscode.commands.executeCommand(`${PanelView.id}.focus`);
    if (input) {
      if (this.view) {
        await this.view.webview.postMessage({ type: "input", ...input });
      } else {
        this.pendingInput = input; // the webview is still loading: delivered on "ready"
      }
    }
  }

  private postState(): void {
    if (this.view?.visible) {
      void this.view.webview.postMessage({ type: "state", state: this.controller.state() });
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, "panel.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, "panel.css"));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      `font-src ${webview.cspSource}`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${style}" rel="stylesheet">
<title>DevFactory</title>
</head>
<body>
<div id="app" aria-live="polite"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
