import type { SpawnOptions, SpawnResult } from './spawn.js';

/**
 * Thrown for commands that need administrator rights on Windows: Codify can't run them yet.
 */
export class ElevationNotSupportedError extends Error {
  constructor(command: string) {
    super(`"${command}" needs administrator rights, which Codify can't ask for on Windows yet. Run it in a terminal opened as administrator.`);
    this.name = 'ElevationNotSupportedError';
  }
}

/**
 * Runs a command as administrator on the Windows host: what sudo does on macOS and Linux (`spawnSafe` with
 * `requiresRoot`).
 *
 * TODO(windows elevated helper): start the elevated helper once per run (one UAC prompt), then send it the commands over
 * a named pipe that only this process can open, and stream their output back like `spawnSafe` does. Until then every
 * root command fails with a clear error instead of running unelevated.
 */
export async function spawnElevated(cmd: string, _options?: SpawnOptions): Promise<SpawnResult> {
  throw new ElevationNotSupportedError(cmd);
}
