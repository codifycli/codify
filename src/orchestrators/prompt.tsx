import { chalk } from '../ui/palette.js';
import { Box, render, Text } from 'ink';
import SelectInput from '../ui/components/widgets/SelectInput.js';
import React from 'react';

import { LoginHelper } from '../connect/login-helper.js';
import { AgentApi, type AgentThread } from '../prompt/agent-api.js';
import { type AgentAuth, PromptAuth } from '../prompt/auth.js';
import { Relogin } from '../prompt/relogin.js';
import { ToolHost } from '../prompt/tool-host.js';
import { ChatApp } from '../prompt/ui/chat-app.js';
import { LoginPrompt } from '../prompt/ui/login-prompt.js';

export interface PromptArgs {
  /** Pick a previous CLI conversation to continue */
  resume?: boolean;
  /** Send this as the first message */
  prompt?: string;
  /** Shown instead of `prompt` in the transcript */
  promptSummary?: string;
  /** `diagnose`: started after a failed apply to diagnose it */
  mode?: 'diagnose';
  /** Credentials to use (default: the login, else an anonymous session) */
  auth?: AgentAuth;
}

export const PromptOrchestrator = {
  async run(args: PromptArgs, host: ToolHost): Promise<void> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error('codify prompt needs an interactive terminal.');
    }

    const relogin = new Relogin();
    // Without this the user would silently become a guest: another account, without their conversations and documents
    const loggedInAgain = (await LoginHelper.load()).isExpired
      && await showingLoginPrompt(relogin, () => relogin.logIn('Continue as a guest'));

    let auth = (loggedInAgain ? undefined : args.auth) ?? await PromptAuth.get();
    let inChat = false;
    const api = new AgentApi(auth, (current) => inChat
      ? relogin.renew(current)
      : showingLoginPrompt(relogin, () => relogin.renew(current)));

    let thread: AgentThread | undefined;
    if (args.resume) {
      thread = await pickThread(api);
      if (!thread) return;
    }

    const initialMessages = thread ? await api.getMessages(thread.id) : [];
    auth = api.auth;
    inChat = true;

    const app = render(
      <ChatApp
        api={api}
        auth={auth}
        host={host}
        initialMessages={initialMessages}
        initialPrompt={args.prompt}
        initialPromptSummary={args.promptSummary}
        mode={args.mode}
        relogin={relogin}
        threadId={thread?.id}
      />,
      // Always interactive: we checked for a TTY above. Ink otherwise switches to non-interactive output whenever
      // CI is set (it would only draw the composer, prompts and spinner once, on exit).
      { exitOnCtrlC: true, interactive: true },
    );

    await app.waitUntilExit();
  },
};

/** Shows the login prompt on its own while `action` runs, before there is a chat to show it in */
async function showingLoginPrompt<T>(relogin: Relogin, action: () => Promise<T>): Promise<T> {
  let done = false;
  const app = render(<LoginPrompt relogin={relogin} />, { interactive: true });
  const exited = app.waitUntilExit().then(() => {
    // Ctrl+C: the login would keep waiting for the browser
    if (!done) process.exit(130);
  });

  try {
    return await action();
  } finally {
    done = true;
    app.unmount();
    await exited;
  }
}

async function pickThread(api: AgentApi): Promise<AgentThread | undefined> {
  const threads = await api.listThreads();
  if (threads.length === 0) {
    console.log(chalk.yellow('No previous conversations found. Starting a new one.'));
    return undefined;
  }

  return new Promise<AgentThread | undefined>((resolve) => {
    const picker = render(
      <Box flexDirection="column">
        <Text bold>Resume a conversation:</Text>
        <SelectInput
          items={threads.map((t) => ({ key: t.id, label: `${t.title}  ${chalk.dim(relativeTime(t.updatedAt))}`, value: t.id }))}
          reservedRows={2}
          onSelect={(item) => {
            picker.unmount();
            resolve(threads.find((t) => t.id === item.value));
          }}
        />
      </Box>,
      { interactive: true },
    );
    picker.waitUntilExit().then(() => resolve(undefined));
  });
}

function relativeTime(date: Date): string {
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
