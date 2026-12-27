// The connection to the DevFactory server (or the demo): who we are, the Foundry sign-in and the API token.
import * as vscode from "vscode";
import { DemoClient } from "./core/demo";
import { FoundrySession, sessionKey } from "./core/foundrySession";
import { FoundrySignIn } from "./core/foundrySignIn";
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
  private session: FoundrySession | undefined;
  private signInHelper: FoundrySignIn | undefined;

  constructor(
    private readonly host: Host,
    private readonly secrets: vscode.SecretStorage,
    /** Called when the connection is dropped (the settings changed). */
    private readonly onDisconnect: () => void,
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

  private async tokenFor(forceRefresh: boolean): Promise<string | undefined> {
    if (this.session && this.signInHelper) {
      const token = await this.session.getAccessToken(this.signInHelper, forceRefresh);
      if (token) {
        return token;
      }
    }
    if (this.info?.auth !== "user") {
      return (await this.secrets.get(API_TOKEN_KEY)) || process.env.DEVFACTORY_API_TOKEN || undefined;
    }
    return undefined;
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
      this.client = client;
      this.info = info;
      if (info.foundry) {
        this.signInHelper = new FoundrySignIn(info.foundry);
        this.session = new FoundrySession(this.secrets, sessionKey(info.foundry.url), current.remember);
      }
      await this.refreshWho();
      return true;
    } catch (error) {
      this.error = describe(error);
      if (!quiet) {
        void vscode.window.showErrorMessage(`DevFactory: ${this.error}`, t("Try demo mode")).then((choice) => {
          if (choice) {
            void this.setDemo(true);
          }
        });
      }
      return false;
    } finally {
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
    const canSend = (this.session && (await this.session.isSignedIn())) || (this.info?.auth !== "user" && (await this.tokenFor(false)));
    if (!canSend && this.info?.foundry) {
      return; // nothing to send yet: the panel offers the Foundry sign-in
    }
    try {
      this.who = await this.client.whoami();
    } catch (error) {
      if (!(error instanceof ApiError && error.needsSignIn)) {
        throw error;
      }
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
      void vscode.window.showInformationMessage(t("This server does not use the Foundry sign-in: use the API token (DevFactory: Save the API token)."));
      return;
    }
    const session = this.session;
    const helper = this.signInHelper;
    await this.host.withBusy(t("Waiting for the sign-in in the browser…"), async (signal) => {
      await session.signIn(helper, (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)), signal);
      await this.refreshWho();
      this.host.say(this.who ? t("Signed in as {0}.", this.who.user) : t("Signed in."));
    });
  }

  async signOut(): Promise<void> {
    await this.session?.signOut();
    if (!this.demo) {
      this.who = undefined;
    }
    this.host.say(t("Signed out of Foundry."));
    this.host.notify();
  }

  /** The server says the sign-in expired: offer to sign in again. */
  signInExpired(message: string): void {
    if (!this.session) {
      return;
    }
    this.who = undefined;
    void vscode.window.showWarningMessage(`DevFactory: ${message}`, t("Sign in to Foundry")).then((choice) => {
      if (choice) {
        void this.signIn();
      }
    });
  }

  async setApiToken(): Promise<void> {
    const token = await vscode.window.showInputBox({
      title: t("DevFactory API token"),
      prompt: t("Only for servers in service or mixed mode. It is kept in the system's secure store. Leave it empty to delete it."),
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

  /** The model's name when it says something: the team's own models. Foundry's are long identifiers. */
  private get modelName(): string {
    return !this.who || this.who.provider === "foundry" ? "" : (this.who.models?.strong ?? "");
  }

  /** The panel's view of the connection. */
  view() {
    return {
      server: this.client?.baseUrl ?? settings().serverUrl,
      connected: Boolean(this.client),
      demo: this.demo,
      error: this.error,
      auth: this.info?.auth ?? "",
      foundry: Boolean(this.info?.foundry),
      user: this.who?.user ?? "",
      model: this.modelName,
      enabled: this.info?.enabled ?? true,
    };
  }

  /** The status bar item: busy, demo, connected or not. */
  describeStatus(busy: string | undefined): { text: string; tooltip: string } {
    if (busy) {
      return { text: "$(sync~spin) DevFactory", tooltip: busy };
    }
    if (this.demo) {
      return { text: `$(beaker) DevFactory ${t("demo")}`, tooltip: t("Demo mode: no server or model. Everything is an example.") };
    }
    if (this.who) {
      return { text: "$(hubot) DevFactory", tooltip: t("Connected to {0} as {1}", this.client?.baseUrl ?? "", this.who.user) };
    }
    return { text: "$(hubot) DevFactory $(circle-slash)", tooltip: this.error || t("Not connected or not signed in") };
  }
}
