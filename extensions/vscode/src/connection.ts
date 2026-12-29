// The connection to the DevFactory server (or the demo): who we are, the company sign-in and the API token.
import * as vscode from "vscode";
import { DemoClient } from "./core/demo";
import { SignInSession, sessionKey } from "./core/signInSession";
import { CompanySignIn, comesBack } from "./core/companySignIn";
import { DiagnosisStep, diagnose } from "./core/diagnosis";
import { t } from "./core/i18n";
import type { ServerInfo, WhoAmI } from "./core/models";
import { Pulse } from "./core/pulse";
import { Secrets } from "./core/secrets";
import { ApiError, DevFactoryApi, ServerClient, checkServerUrl } from "./core/serverClient";
import { Host, describe, settings } from "./host";

const API_TOKEN_KEY = "devfactory.apiToken";
/** Looking for what is wrong does not wait as long as an answer. */
const DIAGNOSIS_MS = 60_000;
/** The model may have to load first. */
const LOADING_MS = 5 * 60_000;
/** How often it looks whether the server is still there, and how long it waits for it. */
const PULSE_MS = 10_000;
const PULSE_WAIT_MS = 5_000;

export class Connection {
  client: DevFactoryApi | undefined;
  demo = false;
  info: ServerInfo | undefined;
  who: WhoAmI | undefined;
  error = "";
  /** The server was there, and no longer answers. */
  lost = false;
  private readonly pulse = new Pulse();
  private looking = false;
  private readonly timer = setInterval(() => void this.look(), PULSE_MS);
  /** The same one while VS Code is open: what a chat has hidden keeps its placeholder. */
  private readonly hidden = new Secrets();
  private session: SignInSession | undefined;
  private signInHelper: CompanySignIn | undefined;

  constructor(
    private readonly host: Host,
    private readonly secrets: vscode.SecretStorage,
    /** Called when there is a server or a person to ask for, or no longer. */
    private readonly onConnected: () => void,
    /** Called when a request waits for its turn in the server, and when it no longer does. */
    private readonly onWaiting: (signal: AbortSignal, waiting: boolean) => void,
  ) {}

  dispose(): void {
    clearInterval(this.timer);
  }

  /** Whether the server is there now. When it comes back, so does the connection. */
  private async look(): Promise<void> {
    if (this.demo || this.looking || (!this.client && !this.error)) {
      return; // nothing to look at, or nobody has tried to connect yet
    }
    this.looking = true;
    const client = this.client;
    try {
      const api = client ?? new ServerClient(settings().serverUrl, async () => undefined);
      let info: ServerInfo | undefined;
      const failure = await api.info(AbortSignal.timeout(PULSE_WAIT_MS)).then((now) => void (info = now), (error: unknown) => error ?? "?");
      if (this.client !== client || this.demo) {
        return; // it connected to something else meanwhile
      }
      if (!client) {
        if (failure === undefined) {
          await this.connect(true);
        }
        return;
      }
      const lost = this.pulse.lost(failure);
      const changed = info !== undefined && JSON.stringify(info) !== JSON.stringify(this.info);
      this.info = info ?? this.info; // how the model is, and what fits in it
      if (lost !== this.lost || changed) {
        this.lost = lost;
        this.host.notify();
      }
    } catch {
      // the address is not valid: the panel already says so
    } finally {
      this.looking = false;
    }
  }

  disconnect(): void {
    this.lost = false;
    this.pulse.reset();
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
    return this.sharedToken();
  }

  private async sharedToken(): Promise<string | undefined> {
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
      client.secrets = () => (settings().hideSecrets ? this.hidden : undefined);
      client.onWaiting = this.onWaiting;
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

  /** What works and what does not between here and the model. It asks with its own client: there may be no connection. */
  diagnose(onSteps: (steps: DiagnosisStep[]) => void, signal: AbortSignal): Promise<DiagnosisStep[]> {
    const { serverUrl, remember } = settings();
    let session: SignInSession | undefined;
    let helper: CompanySignIn | undefined;
    const client = (ms: number) => () => new ServerClient(serverUrl, async (force) => (session && helper ? session.getToken(helper, force) : this.sharedToken()), fetch, ms);
    return diagnose({
      address: serverUrl, onSteps, signal,
      client: client(DIAGNOSIS_MS),
      patient: client(LOADING_MS),
      signedIn: async ({ sign_in }) => {
        helper = this.signInHelper ?? new CompanySignIn(sign_in!);
        session = this.session ?? new SignInSession(this.secrets, sessionKey(sign_in!.issuer), remember);
        return session.isSignedIn();
      },
    });
  }

  /** Uses the server at another address (a user setting, so it is kept). */
  async setServer(address: string): Promise<void> {
    const url = checkServerUrl(address).toString().replace(/\/+$/, "");
    const config = vscode.workspace.getConfiguration("devfactory");
    const now = settings();
    if (url === now.serverUrl.trim().replace(/\/+$/, "") && !now.demo) {
      await this.connect(true);
      return;
    }
    // The controller reconnects when a setting changes.
    await config.update("serverUrl", url, vscode.ConfigurationTarget.Global);
    if (now.demo) {
      await config.update("demoMode", false, vscode.ConfigurationTarget.Global);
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
      if (await this.browserComesBack(helper)) {
        await session.signIn(helper, (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)), signal);
      } else if (helper.withCode) {
        await session.signInWithCode(helper, ({ code, url }) => {
          task.working(t("Write the code {0} in {1}", code, url));
          this.offerCode(code, url);
        }, signal);
      } else {
        throw new Error(t("The browser cannot come back to this remote machine, and the company's sign-in does not offer codes. Forward the port {0} to the same port of your computer (Ports view), or open the project without a remote.", new URL(helper.redirect).port));
      }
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

  /** In a remote window (SSH, WSL, containers) this runs in another machine: VS Code has to forward the port the browser comes back to. */
  private async browserComesBack(helper: CompanySignIn): Promise<boolean> {
    if (!vscode.env.remoteName && vscode.env.uiKind === vscode.UIKind.Desktop) {
      return true;
    }
    try {
      return comesBack(helper.redirect, (await vscode.env.asExternalUri(vscode.Uri.parse(helper.redirect, true))).toString(true));
    } catch {
      return false; // it cannot be forwarded
    }
  }

  private offerCode(code: string, url: string): void {
    const go = t("Copy the code and open the page");
    void vscode.window.showInformationMessage(t("To sign in, write the code {0} in {1}", code, url), go).then(async (choice) => {
      if (choice) {
        await vscode.env.clipboard.writeText(code);
        await vscode.env.openExternal(vscode.Uri.parse(url, true));
      }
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
      lost: this.lost,
      modelState: this.info?.model_state ?? "",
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
    if (this.who && !this.lost) {
      return { text: "$(hubot) Patogramer", tooltip: t("Connected to {0} as {1}", this.client?.baseUrl ?? "", this.who.user) };
    }
    return { text: "$(hubot) Patogramer $(circle-slash)", tooltip: this.error || (this.lost ? t("The server does not answer. Trying again…") : t("Not connected or not signed in")) };
  }
}
