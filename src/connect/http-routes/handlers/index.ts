import { Router } from '../../http-app.js';

import { VERSION } from '../../../config.js';
import { isCloudMachine } from '../../headless.js';
import { NATIVE_RUNS } from '../../run-server.js';
import { SocketServer } from '../../socket-server.js';

const router = new Router();

router.post('/session', (req, res) => {
  const { clientId } = req.body;
  if (!clientId) {
    throw new Error('clientId is required');
  }

  const socketServer = SocketServer.get();
  if (!socketServer.getMainConnection(clientId)) {
    throw new Error('Invalid connection id');
  }

  const sessionId = socketServer.createSession(clientId);
  return res.status(200).json({ sessionId });
})

/**
 * What this version of the CLI supports. The dashboard uses it to decide how to send commands. Ex: `variables`: the
 * dashboard sends the raw config and the values of its variables ("variables" in the request body) instead of replacing
 * ${{ }} references itself.
 */
export const CAPABILITIES = {
  variables: true,
  // The CLI resolves saved variables and secrets (${{ secrets.user.NAME }}) itself: the dashboard sends the raw config
  // with "documentId" and the secrets approved on the dashboard ("approvedSecrets"), never secret values.
  secrets: true,
  // Runs take the dashboard user's token (`accessToken` in the body) for saved variables and secrets. Older CLIs log
  // the body, so the dashboard only sends it when this is set.
  runLogin: true,
  // POST /suggest { type, parameter, query, parameters } → { suggestions }: values from this machine for the editor
  suggestions: true,
  // POST /suggest { path, files? } → { suggestions }: folders (and files) that complete a path, listed by the CLI
  // without starting plugins. For template variables of type directory and file.
  pathSuggestions: true,
  // The commands the page can show itself with `nativeRun: <protocol>` in the body: the session's websocket then carries
  // the run protocol (@codifycli/schemas, src/run) in text frames, and the terminal in binary frames.
  nativeRuns: NATIVE_RUNS,
};

/** The machine the CLI runs on, in the template schema's terms ('macOS' | 'linux'). Lets the dashboard show
 * whether a template supports it. No hostname or other identifying details. */
export function machineOs(): 'linux' | 'macOS' | 'windows' {
  return process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'windows' : 'linux';
}

router.get('/capabilities', (_req, res) => res.status(200).json({
  version: VERSION, ...CAPABILITIES, os: machineOs(),
  // A cloud test machine: the dashboard leaves out what runs on the user's own computer (the local test VM)
  ...(isCloudMachine() ? { cloud: true } : {}),
}));

export default router;
