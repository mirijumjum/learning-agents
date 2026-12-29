import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import { getLanguage, t } from "./i18n";
import type { SignInInfo } from "./models";

/** What the company's identity service gave after a sign-in. The refresh token may change every time it is used. */
export interface SignInTokens {
  /** The ID token: signed by the company, it says who the developer is. The DevFactory server checks it. */
  token: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  refreshToken?: string;
}

export class SignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignInError";
  }
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function authorizeUrl(info: SignInInfo, state: string, challenge: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: info.client_id,
    redirect_uri: info.redirect_uri,
    scope: info.scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${info.authorize_url}?${query.toString().replace(/\+/g, "%20")}`;
}

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** A code to write in a page of the company, from any browser. */
export interface SignInCode {
  code: string;
  url: string;
}

/** Whether what comes back to `redirect` in the browser's computer arrives here, through `external`. */
export function comesBack(redirect: string, external: string): boolean {
  const [here, there] = [new URL(redirect), new URL(external)];
  return there.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(there.hostname) && here.port === there.port;
}

/**
 * Sign-in with the company account: OpenID Connect for a public client, with an authorization code, PKCE
 * (RFC 7636) and a loopback redirect (RFC 8252). No client secret exists anywhere: the browser signs the
 * developer in on the company's own page, and this code only sees the resulting tokens.
 */
export class CompanySignIn {
  constructor(
    private readonly info: SignInInfo,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /**
   * Opens the company's sign-in page with `openBrowser` and waits for it to come back to the loopback
   * address. Only the request that carries our random `state` is accepted.
   */
  async signIn(openBrowser: (url: string) => unknown, signal?: AbortSignal): Promise<SignInTokens> {
    if (!this.info.client_id?.trim()) {
      throw new SignInError(t("The server has no sign-in application configured (DEVFACTORY_SIGNIN_CLIENT_ID)."));
    }
    const redirect = new URL(this.info.redirect_uri);
    if (redirect.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(redirect.hostname)) {
      throw new SignInError(t("The redirect address must be http://127.0.0.1:<port>/... or http://localhost:<port>/..., not {0}.", String(redirect)));
    }
    const { verifier, challenge } = createPkce();
    const state = randomBytes(16).toString("base64url");

    const listener = await LoopbackListener.start(redirect);
    const stop = new AbortController();
    try {
      const code = listener.waitForCode(state, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal);
      code.catch(() => undefined); // awaited below; avoids an unhandled rejection if the browser fails
      try {
        await openBrowser(authorizeUrl(this.info, state, challenge));
      } catch (error) {
        stop.abort();
        throw new SignInError(t("Could not open the browser: {0}", error instanceof Error ? error.message : String(error)));
      }
      return await this.post({
        grant_type: "authorization_code",
        code: await code,
        redirect_uri: this.info.redirect_uri,
        client_id: this.info.client_id,
        code_verifier: verifier,
      });
    } finally {
      listener.close();
    }
  }

  /** The address the browser comes back to. */
  get redirect(): string {
    return this.info.redirect_uri;
  }

  /** It can be done with a code. */
  get withCode(): boolean {
    return Boolean(this.info.device_url);
  }

  /** Signs in from any browser, also in another computer (RFC 8628). `show` tells the developer what to write and where. */
  async signInWithCode(show: (code: SignInCode) => void, signal?: AbortSignal, secondMs = 1000): Promise<SignInTokens> {
    const asked = await this.send(this.info.device_url!, { client_id: this.info.client_id, scope: this.info.scopes });
    const { device_code: device, user_code: code, verification_uri: url, expires_in: lasts = 900, interval = 5 } = (asked.ok ? await asked.json() : {}) as { device_code?: string; user_code?: string; verification_uri?: string; expires_in?: number; interval?: number };
    if (!device || !code || !url || !/^(https:|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(url)) {
      throw new SignInError(t("The company does not let you sign in with a code (HTTP {0}).", asked.status));
    }
    show({ code, url });
    let wait = interval;
    for (const until = Date.now() + lasts * secondMs; Date.now() < until;) {
      await pause(wait * secondMs, signal);
      const response = await this.send(this.info.token_url, { grant_type: DEVICE_GRANT, device_code: device, client_id: this.info.client_id });
      if (response.ok) {
        return this.tokens(response);
      }
      const { error } = (await response.json().catch(() => ({}))) as { error?: string };
      if (error === "slow_down") {
        wait += 5;
      } else if (error !== "authorization_pending") {
        throw new SignInError(t("The sign-in was refused (HTTP {0}).", response.status));
      }
    }
    throw new SignInError(t("The code expired: start the sign-in again."));
  }

  refresh(refreshToken: string): Promise<SignInTokens> {
    return this.post({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: this.info.client_id, scope: this.info.scopes });
  }

  /** A SignInError means the company said no; any other error, that it can be tried again later. */
  private async post(form: Record<string, string>): Promise<SignInTokens> {
    const response = await this.send(this.info.token_url, form);
    if (!response.ok) {
      // Never show the body: it may echo what was sent.
      throw new SignInError(t("The sign-in was refused (HTTP {0}).", response.status));
    }
    return this.tokens(response);
  }

  private async send(url: string, form: Record<string, string>): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new Error(t("Cannot reach the sign-in service: {0}", error instanceof Error ? error.message : String(error)));
    }
    if (response.status >= 500) {
      throw new Error(t("Cannot reach the sign-in service: {0}", `HTTP ${response.status}`));
    }
    return response;
  }

  private async tokens(response: Response): Promise<SignInTokens> {
    const body = (await response.json()) as { id_token?: string; expires_in?: number; refresh_token?: string };
    if (!body.id_token) {
      throw new SignInError(t("The sign-in service sent no ID token: the scopes must include openid."));
    }
    const seconds = typeof body.expires_in === "number" ? body.expires_in : 3600;
    return {
      token: body.id_token,
      expiresAt: expiryOf(body.id_token) ?? Date.now() + seconds * 1000,
      refreshToken: body.refresh_token || undefined,
    };
  }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new SignInError(t("Sign-in cancelled.")));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) {
      onAbort();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** When a token says it expires, in milliseconds since the epoch. Only to renew it in time: the server verifies it. */
function expiryOf(token: string): number | undefined {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp?: number };
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** A minimal HTTP listener on the loopback address for the redirect. */
class LoopbackListener {
  private readonly servers: http.Server[] = [];
  private handler: ((request: http.IncomingMessage, response: http.ServerResponse) => void) | undefined;

  private constructor(private readonly redirect: URL) {}

  static async start(redirect: URL): Promise<LoopbackListener> {
    const listener = new LoopbackListener(redirect);
    const port = Number(redirect.port || 80);
    const hosts = redirect.hostname === "localhost" ? ["127.0.0.1", "::1"] : [redirect.hostname.replace(/^\[|\]$/g, "")];
    for (const host of hosts) {
      const server = http.createServer((request, response) => listener.handler?.(request, response));
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => resolve());
        });
        listener.servers.push(server);
      } catch (error) {
        if (listener.servers.length > 0 || host === "::1") {
          continue; // IPv6 may be off: IPv4 is enough
        }
        listener.close();
        const code = (error as NodeJS.ErrnoException).code ?? String(error);
        throw new SignInError(t("Port {0} is busy ({1}): close the other program or change the redirect address.", port, code));
      }
    }
    return listener;
  }

  waitForCode(state: string, signal?: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => finish(new SignInError(t("The sign-in was cancelled or took longer than 5 minutes."))), SIGN_IN_TIMEOUT_MS);
      const onAbort = () => finish(new SignInError(t("Sign-in cancelled.")));
      signal?.addEventListener("abort", onAbort, { once: true });
      const finish = (result: string | Error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.handler = (_, response) => respond(response, 410, t("This sign-in has already finished."));
        if (typeof result === "string") {
          resolve(result);
        } else {
          reject(result);
        }
      };
      this.handler = (request, response) => {
        if (request.method !== "GET") {
          respond(response, 405, t("Method not allowed."));
          return;
        }
        const target = new URL(request.url ?? "/", this.redirect);
        if (target.pathname !== this.redirect.pathname) {
          respond(response, 404, t("Not found."));
          return;
        }
        const query = target.searchParams;
        if (!sameText(query.get("state") ?? "", state)) {
          respond(response, 400, t("This sign-in link is not the one Patogramer opened. Start the sign-in again from VS Code."));
          return;
        }
        const error = query.get("error");
        if (error) {
          respond(response, 400, t("You are not signed in. You can close this tab."));
          finish(new SignInError(t("The company did not sign you in: {0}.", error)));
          return;
        }
        const code = query.get("code");
        if (!code) {
          respond(response, 400, t("The sign-in service sent no code."));
          return;
        }
        respond(response, 200, t("You are signed in. You can close this tab and go back to VS Code."));
        finish(code);
      };
    });
  }

  close(): void {
    for (const server of this.servers) {
      server.close();
      server.closeAllConnections?.();
    }
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function respond(response: http.ServerResponse, status: number, message: string): void {
  const escaped = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!DOCTYPE html><html lang="${getLanguage()}"><head><meta charset="utf-8"><title>Patogramer</title></head>` +
    `<body style="font-family:Segoe UI,sans-serif;margin:3em"><h2>Patogramer</h2><p>${escaped}</p></body></html>`;
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
  response.end(html);
}
