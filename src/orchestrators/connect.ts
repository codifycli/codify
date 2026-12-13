import { randomBytes } from 'node:crypto';
import { Server } from 'node:http';

import { HeadlessOptions, headlessSecret } from '../connect/headless.js';
import { createHttpServer } from '../connect/http-server.js';
import { LoginHelper } from '../connect/login-helper.js';
import { SocketServer } from '../connect/socket-server.js';
import { ctx } from '../events/context.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { LoginOrchestrator } from './login.js';

export class ConnectOrchestrator {
  static rootCommand: string;
  static nodeBinary: string;

  static async run(
    rootCommand: string,
    reporter: Reporter,
    openBrowser = true,
    onOpen?: (connectionCode: string, server: Server) => void,
    headless?: HeadlessOptions,
  ) {
    this.rootCommand = rootCommand;
    this.nodeBinary = process.execPath;

    // Headless: the program that started us (the desktop app) chose the secret and gives it to its webview
    const connectionSecret = headless ? headlessSecret() : ConnectOrchestrator.tokenGenerate()

    const server = await createHttpServer(connectionSecret, reporter, openBrowser && !headless, onOpen, headless);
    SocketServer.init(server, connectionSecret);
  }


  private static tokenGenerate(bytes = 16): string {
    return Buffer.from(randomBytes(bytes)).toString('hex')
  }
}
