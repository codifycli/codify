import { randomUUID } from 'node:crypto';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { config } from '../config.js';
import { Router, createHttpApp, listen } from '../connect/http-app.js';
import { LoginHelper } from '../connect/login-helper.js';
import { ajv } from '../utils/ajv.js';
import open from '../utils/open.js';
import { registerKillListeners } from '../utils/register-kill-listeners.js';
import { chalk } from '../ui/palette.js';

const schema = {
  type: 'object',
  properties: {
    accessToken: {
      type: 'string',
    },
    state: {
      type: 'string',
    },
  },
  additionalProperties: false,
  required: ['accessToken'],
}

export interface LoginArgs {
  username?: string;
  password?: string;
}

export interface BrowserLoginOptions {
  /** Called with the page to log in on, once this machine is ready for the answer (it is opened in the browser too) */
  onUrl(url: string): void;
  /** Stops waiting: the login rejects */
  signal?: AbortSignal;
  /** Print nothing (the chat draws its own UI) */
  quiet?: boolean;
}

export class LoginOrchestrator {
  static async run(args?: LoginArgs) {
    if (args?.username && !args?.password) {
      console.error(chalk.red('Password is required when providing a username'));
      process.exit(1);
    }

    if (args?.password && !args?.username) {
      console.error(chalk.red('Username is required when providing a password'));
      process.exit(1);
    }

    if (args?.username && args?.password) {
      return this.loginWithCredentials(args.username, args.password);
    }

    return this.loginViaBrowser();
  }

  private static async loginWithCredentials(username: string, password: string) {
    try {
      const accessToken = await DashboardApiClient.login(username, password);
      await LoginHelper.save(accessToken);
    } catch (error: any) {
      console.error(chalk.red(JSON.parse(error.message).error));

      process.exit(1);
    }
  }

  private static async loginViaBrowser() {
    try {
      await this.waitForBrowserLogin({
        onUrl: (url) => console.log(`Opening CLI auth page...\nManually open it here: ${url}`),
      });
    } catch (error) {
      console.error(chalk.red((error as Error).message));
      process.exit(1);
    }
  }

  /** Logs in on the dashboard and saves the credentials. Never exits the process, so the chat can use it. */
  static async waitForBrowserLogin({ onUrl, quiet, signal }: BrowserLoginOptions): Promise<void> {
    // Sent to the dashboard and back: only requests that carry it can log in from a page other than the dashboard
    // (the callback page below), so other websites can't log the CLI into their account
    const state = randomUUID();
    const router = new Router();
    const received = new Promise<void>((resolve, reject) => {
      router.post('/', async (req, res) => {
        try {
          const body = req.body as { accessToken: string; state?: string };

          if (!ajv.validate(schema, body)) {
            if (!quiet) console.error(chalk.red('Received invalid credentials. Please submit a support ticket'))
            return res.status(400).json({ message: ajv.errorsText() })
          }

          const fromDashboard = config.corsAllowedOrigins.includes(req.header('origin') ?? '');
          if ((!fromDashboard || body.state !== undefined) && body.state !== state) {
            return res.status(403).json({ message: 'This sign-in link is for another run of codify login. Run codify login again.' })
          }

          if (!quiet) console.log(chalk.green('\nSuccessfully received sign-in credentials...'))

          await LoginHelper.save(body.accessToken, { quiet });
          res.status(200).end();

          resolve();
        } catch (error) {
          if (!quiet) console.error(error);
          reject(error);
          throw error;
        }
      });

      // Safari doesn't let the dashboard (https) call this server with fetch (mixed content), so the dashboard opens
      // this page instead, with the token in the fragment (never sent over the network or kept in history), and the
      // page posts it from this server's own origin
      router.get('/callback', (_req, res) => {
        res.raw.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.raw.setHeader('Cache-Control', 'no-store');
        res.raw.setHeader('Referrer-Policy', 'no-referrer');
        res.raw.end(CALLBACK_PAGE);
      });
    });

    // Rejections before the wait below are handled there
    received.catch(() => {});
    const server = createHttpApp(router, { corsOrigins: config.corsAllowedOrigins });
    const removeKillListeners = registerKillListeners(() => server.close());

    try {
      try {
        await listen(server, config.loginServerPort);
      } catch {
        throw new Error('Something went wrong. Only a single instance of codify login can be run at the same time. Please terminate the other process and try again.');
      }

      const url = `${config.dashboardUrl}/auth/cli?state=${state}`;
      onUrl(url);
      open(url);

      await Promise.race([received, aborted(signal)]);
    } finally {
      removeKillListeners();
      server.close(() => {});
    }
  }
}

/** Rejects when the signal aborts, never resolves */
function aborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const stop = () => reject(new Error('Login cancelled.'));
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop, { once: true });
  });
}

const CALLBACK_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Codify CLI sign-in</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; display: flex; min-height: 100vh;
    align-items: center; justify-content: center; margin: 0; background: #fafafa; color: #09090b; }
  main { max-width: 380px; text-align: center; padding: 24px; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { color: #52525b; font-size: 14px; line-height: 1.5; margin: 0; }
</style>
</head>
<body>
<main>
  <h1 id="title">Signing in to the Codify CLI…</h1>
  <p id="message">Please wait.</p>
</main>
<script>
(async () => {
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  const show = (title, message) => {
    document.getElementById('title').textContent = title;
    document.getElementById('message').textContent = message;
  };

  const accessToken = params.get('token');
  if (!accessToken) {
    show('Nothing to sign in with', 'Run codify login again.');
    return;
  }

  try {
    const response = await fetch('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken, state: params.get('state') ?? '' }),
    });
    if (response.ok) {
      show("You're signed in", 'You can close this tab and go back to your terminal.');
    } else {
      const { message } = await response.json().catch(() => ({}));
      show('Error saving credentials', message ?? 'Run codify login again.');
    }
  } catch {
    show('Error saving credentials', 'Make sure codify login is still running, then run it again.');
  }
})();
</script>
</body>
</html>
`;
