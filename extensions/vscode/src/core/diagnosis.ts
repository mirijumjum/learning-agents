// Finds out why there is no connection, step by step, and says how to fix it: the address, the server, its certificate,
// the session and the model.
import { t } from "./i18n";
import type { ServerInfo } from "./models";
import { ApiError, CancelledError, DevFactoryApi, checkServerUrl } from "./serverClient";

export type StepId = "address" | "server" | "certificate" | "session" | "model";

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
export type Trouble = "name" | "refused" | "slow" | "untrusted" | "expired" | "otherName" | "notSecure" | "proxy" | "offline" | "other";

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

export interface DiagnosisWork {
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
export async function diagnose({ address, client, patient = client, signedIn, onSteps, signal }: DiagnosisWork): Promise<DiagnosisStep[]> {
  const steps: DiagnosisStep[] = [
    { id: "address", title: t("The address"), state: "running" },
    { id: "server", title: t("The server"), state: "skip" },
    { id: "certificate", title: t("The certificate"), state: "skip" },
    { id: "session", title: t("Your session"), state: "skip" },
    { id: "model", title: t("The model"), state: "skip" },
  ];
  const set = (id: StepId, change: Partial<DiagnosisStep>) => {
    Object.assign(steps.find((step) => step.id === id)!, change);
    onSteps(steps.map((step) => ({ ...step })));
  };
  const failed = (id: StepId, error: unknown, fix: string) => {
    if (error instanceof CancelledError) {
      throw error;
    }
    set(id, { state: "fail", detail: error instanceof Error ? error.message : String(error), fix });
    return steps;
  };

  let url: URL;
  try {
    url = checkServerUrl(address);
  } catch (error) {
    return failed("address", error, t("Write it in the settings, as whoever takes care of the server gave it to you."));
  }
  set("address", { state: "ok", detail: url.toString() });

  set("server", { state: "running" });
  const secure = url.protocol === "https:";
  let info: ServerInfo;
  const api = client();
  try {
    info = await api.info(signal);
    if (info?.name === undefined || !info.auth) {
      throw new SyntaxError(t("What answers there is not DevFactory."));
    }
  } catch (error) {
    if (error instanceof ApiError && !(error.status > 0 && error.status !== 408)) {
      const known = troubleOf(error.status, error.code ?? "");
      const trouble = known === "other" ? troubleOf(error.status, error.message) : known;
      if (!CERTIFICATE.includes(trouble)) {
        return failed("server", error, fixOf(trouble, url));
      }
      set("server", { state: "ok", detail: t("Something answers there.") });
      return failed("certificate", error, fixOf(trouble, url));
    }
    if (error instanceof ApiError && error.status >= 500) {
      return failed("server", error, t("The way to the server works, but DevFactory does not answer behind it. Whoever takes care of it has to see whether it is started."));
    }
    return failed("server", error instanceof SyntaxError ? new Error(t("What answers there is not DevFactory.")) : error, t("Something answers there, but it is not DevFactory. Check the address: it may need another port or name."));
  }
  set("server", { state: "ok", detail: `${info.name} ${info.version}` });
  set("certificate", secure ? { state: "ok" } : { state: "skip", detail: t("Not needed: the server is in this computer.") });

  set("session", { state: "running" });
  const company = Boolean(info.sign_in);
  const signIn = company ? t("Sign in with your company account, with the button of the panel.") : t("Save the API token again: command “Patogramer: Save the API token”.");
  try {
    if (company && !(await signedIn(info))) {
      return failed("session", new Error(t("You have not signed in.")), signIn);
    }
    set("session", { state: "ok", detail: (await api.whoami(signal)).user });
  } catch (error) {
    return failed("session", error, error instanceof ApiError && error.needsSignIn ? signIn
      : error instanceof ApiError && error.status === 403 ? t("The server knows you, but does not let you in. Ask whoever takes care of it for access.")
      : t("Send this to whoever takes care of the server."));
  }

  if (!info.enabled) {
    return failed("model", new Error(t("The agents are switched off on the server.")), t("Whoever takes care of the server has switched them off. Ask when they will be back."));
  }
  if (info.model_state === "down") {
    return failed("model", new Error(t("The server works, but its model server does not answer.")), t("Start it (Ollama, vLLM, LM Studio…), or change its address in “Connection and model”."));
  }
  if (info.model_state === "missing") {
    return failed("model", new Error(t("The model server does not have the model that is set.")), t("Download that model there, or choose another in “Connection and model”."));
  }
  set("model", { state: "running", detail: info.mode === "local" ? t("If it has to load first, it can take a few minutes.") : undefined });
  try {
    const began = Date.now();
    await patient().ask({ question: "Reply only with the word OK.", files: [], activity: "helper" }, signal);
    const seconds = Math.max(1, Math.round((Date.now() - began) / 1000));
    set("model", seconds > SLOW_SECONDS
      ? { state: "warn", detail: t("It answers in {0} s.", seconds), fix: t("It is slow: there may be many people using it, or it was asleep. Try again in a while.") }
      : { state: "ok", detail: t("It answers in {0} s.", seconds) });
  } catch (error) {
    return failed("model", error, error instanceof ApiError && error.status === 429
      ? t("You have used all your tokens of this month, or there are too many requests. If it goes on, ask for a higher limit.")
      : t("The server works, but the model behind it does not answer. Send this to whoever takes care of the server."));
  }
  return steps;
}

const SLOW_SECONDS = 20;
