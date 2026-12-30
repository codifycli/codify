// Imported by the init hook of every command: keep it free of other imports

/** The socket (a named pipe on Windows) of the connect server for this run, and the token that opens it once */
export const RUN_CHANNEL_ENV = 'CODIFY_RUN_CHANNEL';
export const RUN_TOKEN_ENV = 'CODIFY_RUN_TOKEN';

export interface RunChannelAddress {
  path: string;
  token: string;
}

let address: RunChannelAddress | undefined;

/**
 * Where to connect when this run was started from the dashboard with its own UI. Takes the values out of the
 * environment the first time, so nothing this process starts (plugins, commands, the background update) inherits them:
 * called first thing in the init hook.
 */
export function takeRunChannelAddress(env: NodeJS.ProcessEnv = process.env): RunChannelAddress | undefined {
  const { [RUN_CHANNEL_ENV]: path, [RUN_TOKEN_ENV]: token } = env;
  delete env[RUN_CHANNEL_ENV];
  delete env[RUN_TOKEN_ENV];
  if (path && token) {
    address = { path, token };
  }

  return address;
}
