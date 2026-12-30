import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Opens a link in the Windows default browser from inside WSL. rundll32 takes the URL as one argument (cmd's start
 * would split it at & in a query string), and its exit code is 0 (explorer.exe always answers 1).
 */
export const OPEN_IN_WINDOWS_SCRIPT = `#!/bin/sh
# Written by Codify: opens a link in the Windows browser (BROWSER of the commands Codify runs in WSL)
for exe in rundll32.exe /mnt/c/Windows/System32/rundll32.exe; do
  if command -v "$exe" >/dev/null 2>&1; then
    exec "$exe" url.dll,FileProtocolHandler "$1"
  fi
done
echo "Open this link in your browser: $1" >&2
exit 1
`;

/**
 * Commands run in WSL (gh auth login, cloud CLIs' logins) open the login page with $BROWSER, xdg-open or wslview, and
 * a WSL distro has neither of the last two out of the box: point BROWSER at the Windows browser, unless the user set
 * one. Plugins and their commands inherit it from the relay. Returns the script's path, or null when nothing changed.
 */
export function useWindowsBrowser(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): null | string {
  if (env.BROWSER || !env.WSL_DISTRO_NAME) return null;

  const script = path.join(home, '.local', 'share', 'codify', 'open-in-windows');
  try {
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, OPEN_IN_WINDOWS_SCRIPT, { mode: 0o755 });
    chmodSync(script, 0o755);
  } catch {
    return null;
  }

  env.BROWSER = script;
  return script;
}
