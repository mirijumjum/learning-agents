// The connection of the terminal and the desktop with the Patolink server, or with the demo.
import { spawn } from "node:child_process";
import { CompanySignIn } from "../core/companySignIn";
import { DemoClient } from "../core/demo";
import { t } from "../core/i18n";
import type { ServerInfo } from "../core/models";
import { Secrets } from "../core/secrets";
import { PatolinkApi, ServerClient } from "../core/serverClient";
import { SecretStore, SignInSession, sessionKey } from "../core/signInSession";
import type { Ui } from "./ui";

export interface Connection {
  client: PatolinkApi;
  info: ServerInfo;
  /** The name of the one that answers. */
  model: string;
}

export interface Access {
  apiToken?: string;
  /** Where the sign-in is kept. Without it, it lasts while the program runs: nothing is written to the disk. */
  store?: SecretStore;
  signal?: AbortSignal;
}

const NOWHERE: SecretStore = { get: async () => undefined, store: async () => undefined, delete: async () => undefined };

export async function connect(url: string, demo: boolean, ui: Pick<Ui, "say" | "note">, { apiToken = process.env.PATOLINK_API_TOKEN, store, signal }: Access = {}): Promise<Connection> {
  if (demo) {
    const client = new DemoClient(0, 0);
    return { client, info: await client.info(), model: t("demo") };
  }
  let signedIn: (again: boolean) => Promise<string | undefined> = async () => undefined;
  const client = new ServerClient(url, async (again) => apiToken || signedIn(again));
  const secrets = new Secrets();
  client.secrets = () => secrets;
  client.onWaiting = (_signal, waiting) => waiting && ui.note(t("The server is busy: waiting for your turn…"));
  const info = await client.info(signal);
  if (info.sign_in && !apiToken) {
    const company = new CompanySignIn(info.sign_in);
    const session = new SignInSession(store ?? NOWHERE, sessionKey(info.sign_in.issuer), store !== undefined);
    if (!(await session.getToken(company, false))) {
      ui.note(t("Waiting for the sign-in in the browser…"));
      await session.signIn(company, (address) => {
        ui.say(address); // in case no browser opens
        openBrowser(address);
      }, signal);
    }
    signedIn = (again) => session.getToken(company, again);
  }
  const { models } = await client.whoami(signal); // says now if the server does not let us in
  return { client, info, model: models.strong || info.mode };
}

function openBrowser(address: string): void {
  if (!/^https?:\/\//i.test(address)) {
    throw new Error(address);
  }
  const [program, ...args] = process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"] : [process.platform === "darwin" ? "open" : "xdg-open"];
  const child = spawn(program, [...args, address], { stdio: "ignore", detached: true });
  child.on("error", () => undefined); // the address is on the screen
  child.unref();
}
