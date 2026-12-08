import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, VERSION } from '../config.js';
import { LoginHelper } from '../connect/login-helper.js';
import { ctx } from '../events/context.js';

export const TELEMETRY_NOTICE = `Codify collects anonymous usage stats to help improve the tool.
We never collect your configs, file paths or parameter values.
To opt out, run \`codify telemetry disable\` or set DO_NOT_TRACK=1.`;

export const INSTALL_ID_HEADER = 'X-Codify-Install-Id';

const SEND_TIMEOUT_MS = 3000;
// The API accepts at most this many events per request
const MAX_EVENTS_PER_REQUEST = 50;

const CI_ENV_VARS = ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'CIRCLECI', 'JENKINS_URL', 'TF_BUILD', 'TEAMCITY_VERSION'];

export type TelemetryEventName = 'command_completed' | 'command_started' | 'diagnose_offered' | 'prompt_session_completed' | 'resource_outcome';

export type TelemetryEvent = {
  event: TelemetryEventName;
  // Unix time in ms
  time: number;
  // Every event is reduced to the fields the API allows (see codify-infrastructure: workers/api/src/telemetry)
  properties: Record<string, unknown>;
}

type TelemetryState = {
  disabled?: boolean;
  installId?: string;
  noticeShown?: boolean;
}

function isSet(name: string): boolean {
  return ['1', 'true', 'yes'].includes((process.env[name] ?? '').toLowerCase());
}

/**
 * Anonymous usage stats: which commands run and how they end, which resource types are applied and how often they
 * fail, and how `codify prompt` sessions go. Never config contents, parameter values, file paths, error messages or
 * prompt text.
 *
 * The install id is a random UUID in ~/.codify/telemetry.json (deleting the file resets it). It is also sent with the
 * plugin version search (`installIdHeader`), which the API tracks. The user id is never sent
 * by the CLI: when logged in, the API reads it from the verified access token. Events are sent to the Codify API, which
 * forwards them to Mixpanel without the IP address.
 *
 * Off with `codify telemetry disable`, DO_NOT_TRACK=1 or CODIFY_TELEMETRY_DISABLED=1. CODIFY_TELEMETRY_DEBUG=1 prints
 * every event (to stderr) instead of sending it.
 */
export class Telemetry {
  private queue: TelemetryEvent[] = [];
  private inFlight: Promise<void> = Promise.resolve();
  private state: TelemetryState | undefined;
  private command: string | undefined;
  private commonProperties: Record<string, unknown> = {};

  constructor(
    private readonly statePath = path.join(os.homedir(), '.codify', 'telemetry.json'),
    private readonly fetchImpl: typeof fetch = async (input, init) => fetch(input, init),
    private readonly env: () => { debug: boolean; disabledByEnv: boolean } = () => ({
      debug: isSet('CODIFY_TELEMETRY_DEBUG'),
      disabledByEnv: isSet('DO_NOT_TRACK') || isSet('CODIFY_TELEMETRY_DISABLED') || Boolean(process.env.VITEST),
    }),
  ) {}

  /** Off when disabled by the user, an env var, or under tests. */
  get enabled(): boolean {
    return !this.env().disabledByEnv && !this.readState().disabled;
  }

  /** Whether the user turned it off with `codify telemetry disable` (env vars aside) */
  get disabledByUser(): boolean {
    return Boolean(this.readState().disabled);
  }

  get disabledByEnv(): boolean {
    return this.env().disabledByEnv;
  }

  get installId(): string {
    const state = this.readState();
    if (!state.installId) {
      state.installId = randomUUID();
      this.writeState();
    }

    return state.installId;
  }

  /**
   * `X-Codify-Install-Id` for API requests the API tracks itself (plugin version search), so those events count per
   * install too. Empty when telemetry is off.
   */
  installIdHeader(): Record<string, string> {
    return this.enabled ? { [INSTALL_ID_HEADER]: this.installId } : {};
  }

  setDisabled(disabled: boolean): void {
    this.readState().disabled = disabled;
    if (disabled) {
      this.queue = [];
    }

    this.writeState();
  }

  /**
   * Called once per command, before anything is tracked. Prints the notice the first time telemetry is on (to stderr,
   * so json output stays valid).
   */
  start(command: string, properties: { outputMode: string }): void {
    this.command = command;
    this.commonProperties = {
      arch: process.arch,
      ci: CI_ENV_VARS.some((name) => Boolean(process.env[name])),
      cli_version: VERSION,
      os: process.platform,
      os_release_major: os.release().split('.', 1)[0],
      output_mode: properties.outputMode,
    };

    if (!this.enabled) return;

    const state = this.readState();
    if (!state.noticeShown) {
      process.stderr.write(`${TELEMETRY_NOTICE}\n\n`);
      state.noticeShown = true;
      this.writeState();
    }
  }

  /** The Linux distro is read asynchronously, after start() */
  setDistro(distro: string | undefined): void {
    this.commonProperties.distro = distro ?? null;
  }

  track(event: TelemetryEventName, properties: Record<string, unknown>): void {
    if (!this.enabled) return;

    this.queue.push({
      event,
      properties: {
        ...this.commonProperties,
        command: this.command ?? null,
        logged_in: Boolean(LoginHelper.get()?.isLoggedIn),
        ...properties,
      },
      time: Date.now(),
    });
  }

  /**
   * Sends the queued events. Never throws and gives up after a few seconds. Sends happen one after the other, so
   * awaiting a flush also waits for the ones started before it without being awaited (`command_started`): a command
   * that awaits its last flush before exiting doesn't cut them off.
   */
  async flush(): Promise<void> {
    // The events are taken now: a later track() goes to the next flush
    const events = this.queue;
    this.queue = [];
    this.inFlight = this.inFlight.then(async () => this.send(events));
    return this.inFlight;
  }

  private async send(events: TelemetryEvent[]): Promise<void> {
    if (events.length === 0 || !this.enabled) return;

    if (this.env().debug) {
      for (const event of events) {
        process.stderr.write(`[telemetry] ${JSON.stringify(event)}\n`);
      }

      return;
    }

    const { installId } = this;
    const token = LoginHelper.get()?.isLoggedIn ? LoginHelper.get()?.credentials?.accessToken : undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); }, SEND_TIMEOUT_MS);

    try {
      for (let i = 0; i < events.length; i += MAX_EVENTS_PER_REQUEST) {
         
        const response = await this.fetchImpl(`${config.telemetryUrl}/v1/telemetry/events`, {
          body: JSON.stringify({ events: events.slice(i, i + MAX_EVENTS_PER_REQUEST), install_id: installId }),
          headers: {
            'content-type': 'application/json',
            ...(token && { authorization: `Bearer ${token}` }),
          },
          method: 'POST',
          signal: controller.signal,
        });
        if (!response.ok) {
          ctx.debug(`Telemetry not sent (${response.status})`);
        }
      }
    } catch (error) {
      ctx.debug(`Telemetry not sent: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Events waiting to be sent (tests) */
  pending(): TelemetryEvent[] {
    return [...this.queue];
  }

  private readState(): TelemetryState {
    if (this.state) return this.state;

    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      this.state = parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      this.state = {};
    }

    return this.state!;
  }

  private writeState(): void {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2));
    } catch (error) {
      ctx.debug(`Unable to save telemetry settings: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** The telemetry of this process */
export const telemetry = new Telemetry();
