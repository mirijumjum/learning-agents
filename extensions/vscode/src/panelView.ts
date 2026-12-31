import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Controller } from "./controller";
import { StateSender } from "./core/stateChanges";

type Messages = () => { language: string; bundle: Record<string, string> };

/** The Patogramer panel in the side bar: a webview that draws the controller's state. */
export class PanelView implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly id = "patogramer.panel";
  private view: vscode.WebviewView | undefined;
  private pendingInput: { text: string; send: boolean } | undefined;
  private readonly sender = new StateSender();
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: Controller,
    private readonly messages: Messages,
  ) {
    this.subscriptions = [
      controller.onDidChange(() => this.postState()),
      controller.onDidPost((message) => void this.view?.webview.postMessage(message)),
    ];
  }

  get visible(): boolean {
    return Boolean(this.view?.visible);
  }

  dispose(): void {
    this.subscriptions.forEach((s) => s.dispose());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage(async (message) => {
      if (message?.type === "ready") {
        this.sender.reset();
        this.sendLanguage();
        if (this.pendingInput) {
          void view.webview.postMessage({ type: "input", ...this.pendingInput });
          this.pendingInput = undefined;
        }
      }
      await this.controller.handle(message);
    });
    view.onDidChangeVisibility(() => view.visible && this.postState());
    view.onDidDispose(() => (this.view = undefined));
  }

  /** The translations for the webview's own texts (sent once, not with every state). */
  sendLanguage(): void {
    const { language, bundle } = this.messages();
    void this.view?.webview.postMessage({ type: "i18n", language, bundle });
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
      void this.view.webview.postMessage({ type: "state", ...this.sender.changes(this.controller.panelState.view()) });
    }
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, "panel", "main.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, "panel", "styles", "main.css"));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      `font-src ${webview.cspSource}`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="${this.messages().language}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${style}" rel="stylesheet">
<title>Patogramer</title>
</head>
<body>
<div id="app"></div>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
