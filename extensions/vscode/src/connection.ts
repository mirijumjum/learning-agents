// The connection to the DevFactory server (or the demo): who we are, the company sign-in and the API token.
import * as vscode from "vscode";
import { DemoClient } from "./core/demo";
import { SignInSession, sessionKey } from "./core/signInSession";
import { CompanySignIn } from "./core/companySignIn";
import { t } from "./core/i18n";
import type { ServerInfo, WhoAmI } from "./core/models";
import { ApiError, DevFactoryApi, ServerClient } from "./core/serverClient";
import { Host, describe, settings } from "./host";

const API_TOKEN_KEY = "devfactory.apiToken";

export class Connection {
  client: DevFactoryApi | undefined;
  demo = false;
  info: ServerInfo | undefined;
  who: WhoAmI | undefined;
  error = "";
  private session: SignInSession | undefined;
  private signInHelper: CompanySignIn | undefined;

  constructor(
    private readonly host: Host,
    private readonly secrets: vscode.SecretStorage,
    /** Called when the connection is dropped (the settings changed). */
    private readonly onDisconnect: () => void,
    /** Called when there is a server or a person to ask for, or no longer. */
    private readonly onConnected: () => void,
  ) {}

  disconnect(): void {
    this.onDisconnect();
    this.client = undefined;
    this.demo = false;
    this.info = undefined;
    this.who = undefined;
    this.session = undefined;
    this.signInHelper = undefined;
    this.error = "";
  }

  get streams(): boolean {
    return Boolean(this.info?.features?.includes("ask_stream"));
  }

  /** Somebody can already ask something. */
  get ready(): boolean {
    return Boolean(this.client && (this.demo || this.who));
  }

  /** The server has two models, and the developer says which. */
  get choosesModel(): boolean {
    return Boolean(this.info?.features?.includes("model_choice"));
  }

  private async tokenFor(forceRefresh: boolean): Promise<string | undefined> {
    if (this.session && this.signInHelper) {
      return this.session.getToken(this.signInHelper, forceRefresh); // with a sign-in, never the shared token
    }
    return (await this.secrets.get(API_TOKEN_KEY)) || process.env.DEVFACTORY_API_TOKEN || undefined;
  }

  /** Reads the server's settings and who we are (or starts the demo). `quiet` keeps errors in the panel only. */
  async connect(quiet = false): Promise<boolean> {
    const current = settings();
    try {
      this.disconnect();
      if (current.demo) {
        const demo = new DemoClient();
        this.client = demo;
        this.demo = true;
        this.info = await demo.info();
        this.who = await demo.whoami();
        return true;
      }
      const client = new ServerClient(current.serverUrl, (force) => this.tokenFor(force));
      const info = await client.info();
      client.chosenModel = () => (this.choosesModel && settings().model === "fast" ? "fast" : undefined); // the other is the usual one
      this.client = client;
      this.info = info;
      if (info.sign_in) {
        this.signInHelper = new CompanySignIn(info.sign_in);
        this.session = new SignInSession(this.secrets, sessionKey(info.sign_in.issuer), current.remember);
      }
      await this.refreshWho();
      return true;
    } catch (error) {
      this.error = describe(error);
      if (!quiet) {
        void vscode.window.showErrorMessage(`Patogramer: ${this.error}`, t("Try demo mode")).then((choice) => {
          if (choice) {
            void this.setDemo(true);
          }
        });
      }
      return false;
    } finally {
      this.onConnected();
      this.host.notify();
    }
  }

  /** Turns demo mode on or off (a user setting, so it is kept across windows). */
  async setDemo(on: boolean): Promise<void> {
    await vscode.workspace.getConfiguration("devfactory").update("demoMode", on, vscode.ConfigurationTarget.Global);
    // The controller reconnects when the setting changes.
  }

  private async refreshWho(): Promise<void> {
    this.who = undefined;
    if (!this.client) {
      return;
    }
    if (this.session && !(await this.session.isSignedIn())) {
      return; // the panel offers the sign-in
    }
    try {
      this.who = await this.client.whoami();
    } catch (error) {
      if (!(error instanceof ApiError && error.needsSignIn)) {
        throw error;
      }
    }
  }

  /** Counts what was used, for the limit of the month. */
  spent(tokens: number): void {
    if (this.who?.allowance) {
      this.who.allowance.used += tokens;
    }
  }

  async ensureConnected(): Promise<DevFactoryApi> {
    if (!this.client && !(await this.connect())) {
      throw new Error(this.error || t("There is no connection to the server."));
    }
    return this.client!;
  }

  async signIn(): Promise<void> {
    await this.ensureConnected();
    if (this.demo) {
      void vscode.window.showInformationMessage(t("Demo mode does not need a sign-in."));
      return;
    }
    if (!this.session || !this.signInHelper) {
      void vscode.window.showInformationMessage(t("This server has no company sign-in: use the API token (Patogramer: Save the API token)."));
      return;
    }
    const session = this.session;
    const helper = this.signInHelper;
    await this.host.withBusy(t("Waiting for the sign-in in the browser…"), async (signal, task) => {
      await session.signIn(helper, (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)), signal);
      try {
        this.who = await this.client!.whoami();
      } catch (error) {
        if (error instanceof ApiError && error.needsSignIn) {
          await session.signOut(); // the server does not take this account: the error says why
        }
        throw error;
      }
      this.onConnected();
      task.say(t("Signed in as {0}.", this.who.user));
    });
  }

  async signOut(): Promise<void> {
    await this.session?.signOut();
    if (!this.demo) {
      this.who = undefined;
    }
    this.onConnected();
    this.host.say(t("Signed out."));
    this.host.notify();
  }

  /** The server says the sign-in expired: offer to sign in again. */
  signInExpired(message: string): void {
    if (!this.session) {
      return;
    }
    this.who = undefined;
    void vscode.window.showWarningMessage(`Patogramer: ${message}`, t("Sign in")).then((choice) => {
      if (choice) {
        void this.signIn();
      }
    });
  }

  async setApiToken(): Promise<void> {
    const token = await vscode.window.showInputBox({
      title: t("DevFactory API token"),
      prompt: t("Only for servers without the company sign-in. It is kept in the system's secure store. Leave it empty to delete it."),
      password: true,
      ignoreFocusOut: true,
    });
    if (token === undefined) {
      return;
    }
    if (token.trim()) {
      await this.secrets.store(API_TOKEN_KEY, token.trim());
    } else {
      await this.secrets.delete(API_TOKEN_KEY);
    }
    await this.connect();
  }

  /** The panel's view of the connection. */
  view() {
    return {
      server: this.client?.baseUrl ?? settings().serverUrl,
      connected: Boolean(this.client),
      demo: this.demo,
      error: this.error,
      auth: this.info?.auth ?? "",
      mode: this.info?.mode ?? "",
      /** Its name, for a model of the company's own (Palantir's are long identifiers). */
      model: this.who?.mode === "local" ? this.who.models.strong ?? "" : "",
      signIn: Boolean(this.session),
      user: this.who?.user ?? "",
      manager: Boolean(this.who?.manager),
      allowance: this.who?.allowance ?? null,
      enabled: this.info?.enabled ?? true,
    };
  }

  /** The status bar item: busy, demo, connected or not. */
  describeStatus(busy: string | undefined): { text: string; tooltip: string } {
    if (busy) {
      return { text: "$(sync~spin) Patogramer", tooltip: busy };
    }
    if (this.demo) {
      return { text: `$(beaker) Patogramer ${t("demo")}`, tooltip: t("Demo mode: no server or model. Everything is an example.") };
    }
    if (this.who) {
      return { text: "$(hubot) Patogramer", tooltip: t("Connected to {0} as {1}", this.client?.baseUrl ?? "", this.who.user) };
    }
    return { text: "$(hubot) Patogramer $(circle-slash)", tooltip: this.error || t("Not connected or not signed in") };
  }
}
