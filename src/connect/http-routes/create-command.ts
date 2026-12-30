import { IPty, spawn } from 'node-pty';
import { chalk } from '../../ui/palette.js';
import WebSocket from 'ws';
import os from 'node:os';

import { Router } from '../http-app.js';
import { RunServer, wantsNativeRun } from '../run-server.js';
import { Session, SocketServer } from '../socket-server.js';
import { ShellUtils } from '../../utils/shell.js';
import { removeVariableValues, withoutVariableValues } from '../variable-values.js';
import { TERMINAL_NAME, terminalEnv } from '../terminal.js';

export enum ConnectCommand {
  TERMINAL = 'start terminal',
  APPLY = 'apply',
  PLAN = 'plan',
  IMPORT = 'import',
  REFRESH = 'refresh',
  DESTROY = 'destroy',
  INIT = 'init',
  TEST = 'test',
}

interface Params {
  name: ConnectCommand;
  command?: string[];
  spawnCommand?: (body: Record<string, unknown>, ws: WebSocket, session: Session) => IPty | Promise<IPty>;
  onExit?: (exitCode: number, ws: WebSocket, session: Session) => Promise<Record<string, unknown> | undefined | void>;
}

export function createCommandHandler({ name, command, spawnCommand, onExit }: Params): Router {
  if (!Object.values(ConnectCommand).includes(name)) {
    throw new Error(`Unknown command ${name}. Please check code`);
  }

  if (!command && !spawnCommand) {
    throw new Error('One of command or spawnCommand must be provided to createCommandHandler');
  }

  const router = new Router();

  router.post('/:sessionId/start', async (req, res) => {
    const { sessionId } = req.params;
    console.log(`Received request to ${name}, sessionId: ${sessionId}`)

    if (!sessionId) {
      return res.status(400).json({ error: 'SessionId must be provided' });
    }

    const manager = SocketServer.get();
    const session = manager.getSession(sessionId);
    if (!session) {
      return res.status(400).json({ error: 'SessionId does not exist' });
    }

    const { ws, server, clientId } = session;
    if (!ws) {
      return res.status(400).json({ error: 'SessionId not open' });
    }

    if (session.pty) {
      return res.status(304).json({ status: 'Already started' })
    }

    // Values of variables can be sensitive
    console.log(withoutVariableValues(req.body));

    if (wantsNativeRun(name, req.body)) {
      session.run = await RunServer.start((line) => {
        if (ws.readyState === ws.OPEN) ws.send(line);
      });
    }

    let pty: IPty;
    try {
      pty = spawnCommand ? await spawnCommand(req.body, ws, session) : spawn(ShellUtils.getDefaultShell(), command!, {
        name: TERMINAL_NAME,
        cols: 80,
        rows: 30,
        cwd: os.homedir(),
        env: terminalEnv(),
      });
    } catch (error) {
      await session.run?.close();
      session.run = undefined;
      throw error;
    }

    const { run } = session;
    session.pty = pty;

    pty.onData((data) => {
      ws.send(Buffer.from(data, 'utf8'));
    });

    ws.on('message', (message, isBinary) => {
      // Text frames are messages for the run (the run protocol), binary ones are typed into its terminal
      if (run && !isBinary) {
        run.send(message.toString('utf8'));
        return;
      }

      pty.write(message.toString('utf8'));
    })

    pty.onExit(async ({ exitCode, signal }) => {
      console.log(`Command ${name} ( ${sessionId} ) exited with exit code`, exitCode);
      await removeVariableValues(session);
      if (run) {
        await run.drained();
        await run.close();
        ws.send(JSON.stringify({ type: 'exit', exitCode }));
      } else {
        ws.send(Buffer.from(chalk.blue(`Session ended exit code ${exitCode}`), 'utf8'))
      }

      const mainWs = SocketServer.get().getMainConnection(clientId);
      if (mainWs) {
        const data = await onExit?.(exitCode, ws, session) ?? {}
        mainWs.send(JSON.stringify({ key: `finish:${sessionId}`, success: exitCode === 0, data })) // Send finish command only if client connection is still open
      }

      ws.close();
      server.close();
    })

    ws.on('close', () => {
      console.log('Session ws closed. Shutting down pty');
      pty.kill();
      run?.close().catch(() => {});
      removeVariableValues(session).catch(() => {});
      manager.removeSession(sessionId)
    })

    return res.status(204).json({});
  });

  return router;
}
