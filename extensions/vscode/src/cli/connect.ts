// The connection of the command line with the Patolink server, or with the demo.
import { spawn } from "node:child_process";
import { CompanySignIn } from "../core/companySignIn";
import { DemoClient } from "../core/demo";
import { t } from "../core/i18n";
import type { ServerInfo } from "../core/models";
import { Secrets } from "../core/secrets";
import { PatolinkApi, ServerClient } from "../core/serverClient";
import { SignInSession, sessionKey } from "../core/signInSession";
import type { Terminal } from "./terminal";

export interface Connection {
  client: PatolinkApi;
  info: ServerInfo;
}

/** The sign-in lasts while the program runs: nothing is written to the disk. */
const NOWHERE = { get: async () => undefined, store: async () => undefined, delete: async () => undefined };

export async function connect(url: string, demo: boolean, terminal: Terminal): Promise<Connection> {
  if (demo) {
    const client = new DemoClient(0, 0);
    return { client, info: await client.info() };
  }
  const apiToken = process.env.PATOLINK_API_TOKEN;
  let signedIn: (again: boolean) => Promise<string | undefined> = async () => undefined;
  const client = new ServerClient(url, async (again) => apiToken || signedIn(again));
  const secrets = new Secrets();
  client.secrets = () => secrets;
  client.onWaiting = (_signal, waiting) => waiting && terminal.note(t("The server is busy: waiting for your turn…"));
  const info = await client.info();
  if (info.sign_in && !apiToken) {
    const company = new CompanySignIn(info.sign_in);
    const session = new SignInSession(NOWHERE, sessionKey(info.sign_in.issuer), false);
    terminal.note(t("Waiting for the sign-in in the browser…"));
    await session.signIn(company, (address) => {
      terminal.say(address); // in case no browser opens
      openBrowser(address);
    });
    signedIn = (again) => session.getToken(company, again);
  }
  await client.whoami(); // says now if the server does not let us in
  return { client, info };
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
