// Finds out why there is no connection, step by step, and says how to fix it: the address, the server, its certificate,
// the session and the model.
import { t } from "./i18n";
import type { ServerInfo } from "./models";
import { ApiError, CancelledError, DevFactoryApi, checkServerUrl } from "./serverClient";

const SLOW_SECONDS = 20;

type StepId = "address" | "server" | "certificate" | "session" | "model";

export interface DiagnosisStep {
  id: StepId;
  title: string;
  state: "running" | "ok" | "warn" | "fail" | "skip";
  /** What was found, as it is. */
  detail?: string;
  /** What to do about it. */
  fix?: string;
}

/** Why a request did not arrive. */
type Trouble = "name" | "refused" | "slow" | "untrusted" | "expired" | "otherName" | "notSecure" | "proxy" | "offline" | "other";

const TROUBLES: Array<[RegExp, Trouble]> = [
  [/ERR_INTERNET_DISCONNECTED|ENETUNREACH|ENETDOWN/, "offline"],
  [/ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/, "name"],
  [/PROXY|ERR_TUNNEL/i, "proxy"],
  [/ECONNREFUSED|ERR_CONNECTION_REFUSED/, "refused"],
  [/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|ERR_CERT_DATE_INVALID/, "expired"],
  [/ERR_TLS_CERT_ALTNAME_INVALID|ERR_CERT_COMMON_NAME_INVALID/, "otherName"],
  [/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED|CERT_SIGNATURE_FAILURE|ERR_CERT_|self.signed certificate|unable to (verify|get)/i, "untrusted"],
  [/EPROTO|ERR_SSL|WRONG_VERSION_NUMBER/, "notSecure"],
  [/TIMEDOUT|TIMED_OUT|TIMEOUT/i, "slow"],
];

/** By the code of the error or, if there is none, what it says (VS Code may go through its own network). */
export function troubleOf(status: number, text: string): Trouble {
  return TROUBLES.find(([pattern]) => pattern.test(text))?.[1] ?? (status === 408 ? "slow" : "other");
}

const CERTIFICATE: readonly Trouble[] = ["untrusted", "expired", "otherName", "notSecure"];

function fixOf(trouble: Trouble, { hostname, port }: URL): string {
  switch (trouble) {
    case "offline":
      return t("This computer has no network. Check the cable, the Wi-Fi or the VPN.");
    case "name":
      return t("No computer is called {0}. Check that the address is well written and, if it is a name of the company, that the VPN is on.", hostname);
    case "refused":
      return t("The computer {0} answers, but no server listens there. Check the port and that the DevFactory server is started.", hostname);
    case "slow":
      return t("{0} does not answer. A firewall may be in the way, the VPN may be off or the server may be stopped.", port ? `${hostname}:${port}` : hostname);
    case "proxy":
      return t("The proxy of the network does not let it through. Check the setting http.proxy, or ask for {0} to go without a proxy.", hostname);
    case "untrusted":
      return t("This computer does not know who signed the certificate. Ask for the root certificate of your company and install it in the system, then open the editor again.");
    case "expired":
      return t("The certificate of the server is out of date, or the clock of this computer is wrong. Whoever takes care of the server has to renew it.");
    case "otherName":
      return t("The certificate is for another name, not {0}. Write in the settings the name that the certificate has.", hostname);
    case "notSecure":
      return t("Something answers there without https. Check the port of the address: DevFactory may be behind another one.");
    default:
      return t("Send this to whoever takes care of the server.");
  }
}

interface DiagnosisWork {
  address: string;
  /** A client that gives up soon, for the address and the session. */
  client: () => DevFactoryApi;
  /** One that waits for longer, for the model: a local one may have to load first. */
  patient?: () => DevFactoryApi;
  /** Whether there is a session of the company sign-in. */
  signedIn: (info: ServerInfo) => Promise<boolean>;
  /** Called every time a step changes. */
  onSteps: (steps: DiagnosisStep[]) => void;
  signal?: AbortSignal;
}

/** Looks at each thing in order, and stops at the first that does not work: the rest depend on it. */
export async function diagnose(work: DiagnosisWork): Promise<DiagnosisStep[]> {
  return new Diagnosis(work).run();
}

/** Each look says whether the next one makes sense. */
class Diagnosis {
  private readonly steps: DiagnosisStep[] = [
    { id: "address", title: t("The address"), state: "running" },
    { id: "server", title: t("The server"), state: "skip" },
    { id: "certificate", title: t("The certificate"), state: "skip" },
    { id: "session", title: t("Your session"), state: "skip" },
    { id: "model", title: t("The model"), state: "skip" },
  ];

  constructor(private readonly work: DiagnosisWork) {}

  async run(): Promise<DiagnosisStep[]> {
    const url = this.lookAtAddress();
    const api = url && this.work.client();
    const info = api && await this.lookAtServer(url, api);
    if (info && await this.lookAtSession(info, api) && this.lookAtSettings(info)) {
      await this.lookAtModel(info);
    }
    return this.steps;
  }

  private set(id: StepId, change: Partial<DiagnosisStep>): void {
    Object.assign(this.steps.find((step) => step.id === id)!, change);
    this.work.onSteps(this.steps.map((step) => ({ ...step })));
  }

  private failed(id: StepId, error: unknown, fix: string): void {
    if (error instanceof CancelledError) {
      throw error;
    }
    this.set(id, { state: "fail", detail: error instanceof Error ? error.message : String(error), fix });
  }

  private lookAtAddress(): URL | undefined {
    try {
      const url = checkServerUrl(this.work.address);
      this.set("address", { state: "ok", detail: url.toString() });
      return url;
    } catch (error) {
      this.failed("address", error, t("Write it in the settings, as whoever takes care of the server gave it to you."));
      return undefined;
    }
  }

  private async lookAtServer(url: URL, api: DevFactoryApi): Promise<ServerInfo | undefined> {
    this.set("server", { state: "running" });
    try {
      const info = await api.info(this.work.signal);
      if (info?.name === undefined || !info.auth) {
        throw new SyntaxError(t("What answers there is not DevFactory."));
      }
      this.set("server", { state: "ok", detail: `${info.name} ${info.version}` });
      this.set("certificate", url.protocol === "https:" ? { state: "ok" } : { state: "skip", detail: t("Not needed: the server is in this computer.") });
      return info;
    } catch (error) {
      this.serverFailed(url, error);
      return undefined;
    }
  }

  private serverFailed(url: URL, error: unknown): void {
    if (error instanceof ApiError && !(error.status > 0 && error.status !== 408)) {
      const known = troubleOf(error.status, error.code ?? "");
      const trouble = known === "other" ? troubleOf(error.status, error.message) : known;
      const ofCertificate = CERTIFICATE.includes(trouble);
      if (ofCertificate) {
        this.set("server", { state: "ok", detail: t("Something answers there.") });
      }
      this.failed(ofCertificate ? "certificate" : "server", error, fixOf(trouble, url));
    } else if (error instanceof ApiError && error.status >= 500) {
      this.failed("server", error, t("The way to the server works, but DevFactory does not answer behind it. Whoever takes care of it has to see whether it is started."));
    } else {
      this.failed("server", error instanceof SyntaxError ? new Error(t("What answers there is not DevFactory.")) : error, t("Something answers there, but it is not DevFactory. Check the address: it may need another port or name."));
    }
  }

  private async lookAtSession(info: ServerInfo, api: DevFactoryApi): Promise<boolean> {
    this.set("session", { state: "running" });
    const company = Boolean(info.sign_in);
    const signIn = company ? t("Sign in with your company account, with the button of the panel.") : t("Save the API token again: command “Patogramer: Save the API token”.");
    try {
      if (company && !(await this.work.signedIn(info))) {
        this.failed("session", new Error(t("You have not signed in.")), signIn);
        return false;
      }
      this.set("session", { state: "ok", detail: (await api.whoami(this.work.signal)).user });
      return true;
    } catch (error) {
      this.failed("session", error, error instanceof ApiError && error.needsSignIn ? signIn
        : error instanceof ApiError && error.status === 403 ? t("The server knows you, but does not let you in. Ask whoever takes care of it for access.")
        : t("Send this to whoever takes care of the server."));
      return false;
    }
  }

  /** What the server itself says of its model. */
  private lookAtSettings(info: ServerInfo): boolean {
    if (!info.enabled) {
      this.failed("model", new Error(t("The agents are switched off on the server.")), t("Whoever takes care of the server has switched them off. Ask when they will be back."));
    } else if (info.model_state === "down") {
      this.failed("model", new Error(t("The server works, but its model server does not answer.")), t("Start it (Ollama, vLLM, LM Studio…), or change its address in “Connection and model”."));
    } else if (info.model_state === "missing") {
      this.failed("model", new Error(t("The model server does not have the model that is set.")), t("Download that model there, or choose another in “Connection and model”."));
    } else {
      return true;
    }
    return false;
  }

  private async lookAtModel(info: ServerInfo): Promise<void> {
    this.set("model", { state: "running", detail: info.mode === "local" ? t("If it has to load first, it can take a few minutes.") : undefined });
    try {
      const began = Date.now();
      await (this.work.patient ?? this.work.client)().ask({ question: "Reply only with the word OK.", files: [], activity: "helper" }, this.work.signal);
      const seconds = Math.max(1, Math.round((Date.now() - began) / 1000));
      this.set("model", seconds > SLOW_SECONDS
        ? { state: "warn", detail: t("It answers in {0} s.", seconds), fix: t("It is slow: there may be many people using it, or it was asleep. Try again in a while.") }
        : { state: "ok", detail: t("It answers in {0} s.", seconds) });
    } catch (error) {
      this.failed("model", error, error instanceof ApiError && error.status === 429
        ? t("You have used all your tokens of this month, or there are too many requests. If it goes on, ask for a higher limit.")
        : t("The server works, but the model behind it does not answer. Send this to whoever takes care of the server."));
    }
  }
}
