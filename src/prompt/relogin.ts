import { LoginHelper } from '../connect/login-helper.js';
import { LoginOrchestrator } from '../orchestrators/login.js';
import { type AgentAuth, PromptAuth } from './auth.js';
import { Store } from './tool-host.js';

export type LoginRequest =
  | { kind: 'ask'; decline: string; error?: string; answer(login: boolean): void }
  | { kind: 'waiting'; url: string; cancel(): void };

/**
 * Asks to log in again when the login has expired, and does it without leaving the chat. The UI
 * (`ui/login-prompt.tsx`) shows `request` while there is one.
 */
export class Relogin {
  readonly request = new Store<LoginRequest | null>(null);

  /** New credentials after the agent refused `current` (401). Undefined when the user doesn't log in. */
  renew = async (current: AgentAuth): Promise<AgentAuth | undefined> => {
    // Guests have nothing to log in to again: their session is refreshed
    if (current.isAnonymous) return PromptAuth.renewAnonymous();

    // Logged in again in another terminal since this chat started
    const saved = await LoginHelper.reload();
    if (saved.credentials && saved.credentials.accessToken !== current.token) return PromptAuth.get();

    return await this.logIn('Not now') ? PromptAuth.get() : undefined;
  };

  /** Asks until the user is logged in or declines */
  async logIn(decline: string): Promise<boolean> {
    let error: string | undefined;
    try {
      while (await this.ask(decline, error)) {
        const cancelled = new AbortController();
        try {
          await LoginOrchestrator.waitForBrowserLogin({
            onUrl: (url) => this.request.set({ kind: 'waiting', url, cancel: () => cancelled.abort() }),
            quiet: true,
            signal: cancelled.signal,
          });
          return true;
        } catch (error_) {
          error = cancelled.signal.aborted ? undefined : (error_ as Error).message;
        }
      }

      return false;
    } finally {
      this.request.set(null);
    }
  }

  private ask(decline: string, error?: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.request.set({ kind: 'ask', decline, error, answer: resolve });
    });
  }
}
