import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { FoundryInfo } from "./models";

/** What Foundry gave after a sign-in. The refresh token changes every time it is used. */
export interface FoundryTokens {
  accessToken: string;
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

export function authorizeUrl(foundry: FoundryInfo, state: string, challenge: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: foundry.client_id,
    redirect_uri: foundry.redirect_uri,
    scope: foundry.scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${foundry.authorize_url}?${query.toString().replace(/\+/g, "%20")}`;
}

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/**
 * Foundry sign-in for a public client: OAuth 2.0 authorization code with PKCE (RFC 7636) and a
 * loopback redirect (RFC 8252). No client secret exists anywhere: the browser signs the developer
 * in on Foundry's own page, and this code only sees the resulting tokens.
 */
export class FoundrySignIn {
  constructor(
    readonly foundry: FoundryInfo,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /**
   * Opens Foundry's sign-in page with `openBrowser` and waits for it to come back to the loopback
   * address. Only the request that carries our random `state` is accepted.
   */
  async signIn(openBrowser: (url: string) => unknown, signal?: AbortSignal): Promise<FoundryTokens> {
    if (!this.foundry.client_id?.trim()) {
      throw new SignInError("El servidor no tiene configurada la aplicación de Foundry (DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID).");
    }
    const redirect = new URL(this.foundry.redirect_uri);
    if (redirect.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(redirect.hostname)) {
      throw new SignInError(`La dirección de vuelta debe ser http://127.0.0.1:<puerto>/... o http://localhost:<puerto>/..., no ${redirect}.`);
    }
    const { verifier, challenge } = createPkce();
    const state = randomBytes(16).toString("base64url");

    const listener = await LoopbackListener.start(redirect);
    const stop = new AbortController();
    try {
      const code = listener.waitForCode(state, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal);
      code.catch(() => undefined); // awaited below; avoids an unhandled rejection if the browser fails
      try {
        await openBrowser(authorizeUrl(this.foundry, state, challenge));
      } catch (error) {
        stop.abort();
        throw new SignInError(`No se pudo abrir el navegador: ${error instanceof Error ? error.message : String(error)}`);
      }
      return await this.post({
        grant_type: "authorization_code",
        code: await code,
        redirect_uri: this.foundry.redirect_uri,
        client_id: this.foundry.client_id,
        code_verifier: verifier,
      });
    } finally {
      listener.close();
    }
  }

  refresh(refreshToken: string): Promise<FoundryTokens> {
    return this.post({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: this.foundry.client_id });
  }

  private async post(form: Record<string, string>): Promise<FoundryTokens> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.foundry.token_url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new SignInError(`No se puede conectar con Foundry: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      // Never show the body: it may echo what was sent.
      throw new SignInError(`Foundry rechazó el inicio de sesión (HTTP ${response.status}).`);
    }
    const body = (await response.json()) as { access_token?: string; expires_in?: number; refresh_token?: string };
    if (!body.access_token) {
      throw new SignInError("Foundry no envió el token de acceso.");
    }
    const seconds = typeof body.expires_in === "number" ? body.expires_in : 3600;
    return { accessToken: body.access_token, expiresAt: Date.now() + seconds * 1000, refreshToken: body.refresh_token || undefined };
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
        throw new SignInError(`El puerto ${port} está ocupado (${code}): cierra el otro programa o cambia la dirección de vuelta.`);
      }
    }
    return listener;
  }

  waitForCode(state: string, signal?: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => finish(new SignInError("El inicio de sesión se canceló o tardó más de 5 minutos.")), SIGN_IN_TIMEOUT_MS);
      const onAbort = () => finish(new SignInError("Inicio de sesión cancelado."));
      signal?.addEventListener("abort", onAbort, { once: true });
      const finish = (result: string | Error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.handler = (_, response) => respond(response, 410, "Este inicio de sesión ya terminó.");
        if (typeof result === "string") {
          resolve(result);
        } else {
          reject(result);
        }
      };
      this.handler = (request, response) => {
        if (request.method !== "GET") {
          respond(response, 405, "Método no permitido.");
          return;
        }
        const target = new URL(request.url ?? "/", this.redirect);
        if (target.pathname !== this.redirect.pathname) {
          respond(response, 404, "No encontrado.");
          return;
        }
        const query = target.searchParams;
        if (!sameText(query.get("state") ?? "", state)) {
          respond(response, 400, "Este enlace de inicio de sesión no es el que abrió DevFactory. Vuelve a iniciar sesión desde VS Code.");
          return;
        }
        const error = query.get("error");
        if (error) {
          respond(response, 400, "Foundry no ha iniciado tu sesión. Puedes cerrar esta pestaña.");
          finish(new SignInError(`Foundry no ha iniciado tu sesión: ${error}.`));
          return;
        }
        const code = query.get("code");
        if (!code) {
          respond(response, 400, "Foundry no envió el código.");
          return;
        }
        respond(response, 200, "Sesión iniciada en Foundry. Puedes cerrar esta pestaña y volver a VS Code.");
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
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>DevFactory</title></head>` +
    `<body style="font-family:Segoe UI,sans-serif;margin:3em"><h2>DevFactory</h2><p>${escaped}</p></body></html>`;
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
  response.end(html);
}
