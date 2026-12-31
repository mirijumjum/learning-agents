import { createHash } from "node:crypto";
import { CompanySignIn, SignInCode, SignInTokens, SignInError } from "./companySignIn";

/** Where the refresh token is kept: VS Code's SecretStorage (the operating system's secure store). */
export interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

const RENEW_BEFORE_MS = 2 * 60_000;

/** Where the session of an issuer is kept. */
export function sessionKey(issuer: string): string {
  const hash = createHash("sha256").update(issuer.replace(/\/+$/, "").toLowerCase()).digest("hex").slice(0, 16);
  return `patogramer.signIn.${hash}`;
}

/**
 * Keeps the developer's sign-in. The ID token lives in memory; the refresh token, if
 * "remember" is on, goes to the secret store. Refresh tokens rotate, so renewals are serialised and
 * the newest one is always saved.
 */
export class SignInSession {
  private tokens: SignInTokens | undefined;
  private loaded = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SecretStore,
    private readonly key: string,
    public remember = true,
  ) {}

  async isSignedIn(): Promise<boolean> {
    return this.locked(async () => (await this.load()) !== undefined);
  }

  async signIn(signIn: CompanySignIn, openBrowser: (url: string) => unknown, signal?: AbortSignal): Promise<void> {
    const fresh = await signIn.signIn(openBrowser, signal);
    await this.locked(() => this.keep(fresh));
  }

  /** The same from any browser, writing a code. */
  async signInWithCode(signIn: CompanySignIn, show: (code: SignInCode) => void, signal?: AbortSignal): Promise<void> {
    const fresh = await signIn.signInWithCode(show, signal);
    await this.locked(() => this.keep(fresh));
  }

  /** A valid token, renewed with the refresh token when needed; undefined if not signed in. */
  getToken(signIn: CompanySignIn, forceRefresh: boolean): Promise<string | undefined> {
    return this.locked(async () => {
      const tokens = await this.load();
      if (!tokens) {
        return undefined;
      }
      if (!forceRefresh && tokens.expiresAt - Date.now() > RENEW_BEFORE_MS) {
        return tokens.token;
      }
      if (!tokens.refreshToken) {
        await this.clear();
        return undefined; // expired and nothing to renew it with: sign in again
      }
      try {
        await this.keep(await signIn.refresh(tokens.refreshToken));
      } catch (error) {
        if (error instanceof SignInError) {
          await this.clear(); // the refresh token was revoked, expired or already used
          return undefined;
        }
        throw error;
      }
      return this.tokens?.token;
    });
  }

  signOut(): Promise<void> {
    return this.locked(() => this.clear());
  }

  private locked<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action, action);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<SignInTokens | undefined> {
    if (!this.loaded) {
      this.loaded = true;
      const stored = await this.store.get(this.key);
      if (stored) {
        try {
          const refreshToken = (JSON.parse(stored) as { refresh_token?: string }).refresh_token;
          // An already expired token: the first call renews it with the refresh token.
          this.tokens = refreshToken ? { token: "", expiresAt: 0, refreshToken } : undefined;
        } catch {
          await this.store.delete(this.key);
        }
      }
    }
    return this.tokens;
  }

  private async keep(fresh: SignInTokens): Promise<void> {
    this.loaded = true;
    // The issuer may not return a new refresh token on every renewal: keep the previous one then.
    this.tokens = { ...fresh, refreshToken: fresh.refreshToken ?? this.tokens?.refreshToken };
    if (this.remember && this.tokens.refreshToken) {
      await this.store.store(this.key, JSON.stringify({ refresh_token: this.tokens.refreshToken }));
    } else {
      await this.store.delete(this.key);
    }
  }

  private async clear(): Promise<void> {
    this.tokens = undefined;
    this.loaded = true;
    await this.store.delete(this.key);
  }
}
