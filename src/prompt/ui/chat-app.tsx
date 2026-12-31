import { useChatRuntime } from '@assistant-ui/ai-sdk';
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  Tools,
  type Toolkit,
  useAui,
  useAuiState,
} from '@assistant-ui/react-ink';
import { DefaultChatTransport, type UIMessage } from 'ai';
import { Box, Static, Text, useInput } from 'ink';
import SelectInput from '../../ui/components/widgets/SelectInput.js';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { DOTS_SPINNER } from '../../ui/components/progress/spinner.js';
import type { AgentApi } from '../agent-api.js';
import type { AgentAuth } from '../auth.js';
import type { Relogin } from '../relogin.js';
import { getMachineInfo } from '../machine-info.js';
import { combineHistory, PromptHistoryFile } from '../prompt-history-file.js';
import type { ApprovalRequest, ToolHost } from '../tool-host.js';
import { shouldSendToolResults } from './client-tools.js';
import { LoginPrompt } from './login-prompt.js';
import { formatError, LivePartsView, type MessageData, TranscriptItemView } from './message-view.js';
import { browseFrom, type HistoryIndex, promptHistory, stepHistory } from './prompt-history.js';
import { advanceTranscript, createCursor, liveParts, type TranscriptItem } from './transcript.js';
import { ACCENT, BOX_BORDER, HEADING, MUTED, WARNING } from '../../ui/theme.js';

export interface ChatAppProps {
  api: AgentApi;
  auth: AgentAuth;
  host: ToolHost;
  /** Asks to log in again when the login expires during the chat */
  relogin: Relogin;
  initialMessages: UIMessage[];
  /** Existing thread when resuming */
  threadId?: string;
  initialPrompt?: string;
  /** Shown in the transcript instead of initialPrompt (a diagnosis sends a long context) */
  initialPromptSummary?: string;
  /** `diagnose`: the chat diagnoses a failed apply (its own allowance and instructions on the server) */
  mode?: 'diagnose';
}

/**
 * Config features this CLI supports that older CLIs don't. The agent only uses them when they are listed (ex: `exclude`
 * on template blocks, @codifycli/schemas 2.4; `documents`: the scan_project and *_document tools; `target` on resources and
 * templates, Windows hosts with WSL, 2.7).
 */
export const AGENT_FEATURES = ['template-exclude', 'documents', 'targets', 'document-edits'];

// The server owns tool schemas and descriptions (they're registered as client tools on the agent); the CLI only
// executes them. A permissive schema keeps the AI SDK from rejecting arguments the server already validated.
const ANY_ARGS = { type: 'object', additionalProperties: true } as const;

export { CLIENT_TOOL_NAMES, shouldSendToolResults } from './client-tools.js';

function buildToolkit(host: ToolHost): Toolkit {
  const tool = (description: string, execute: (args: any, context: { toolCallId: string }) => Promise<unknown>) => ({
    description,
    parameters: ANY_ARGS as any,
    execute: async (args: unknown, context: { toolCallId: string }) => {
      try {
        return await execute(args, context);
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    render: () => null,
  });

  return {
    read_file: tool('Read a file', (args) => host.readFile(args)),
    list_directory: tool('List a directory', (args) => host.listDirectory(args)),
    search_files: tool('Search files', (args) => host.searchFiles(args)),
    run_command: tool('Run a read-only command', (args) => host.runCommand(args)),
    codify_inspect: tool('Inspect what is installed', (args) => host.codifyInspect(args)),
    codify_plan: tool('Plan a config', (args) => host.codifyPlan(args)),
    codify_apply: tool('Apply a config', (args, { toolCallId }) => host.codifyApply(args, toolCallId)),
    scan_project: tool('Look at a project', (args) => host.scanProject(args)),
    list_documents: tool('List Codify documents', (args) => host.listDocuments(args)),
    read_document: tool('Read a Codify document', (args) => host.readDocument(args)),
    save_document: tool('Create or edit a Codify document', (args) => host.saveDocument(args)),
    delete_document: tool('Delete a Codify document', (args) => host.deleteDocument(args)),
  } as unknown as Toolkit;
}

export function ChatApp(props: ChatAppProps) {
  const threadIdRef = useRef<null | string>(props.threadId ?? null);
  // Whose thread it is: logging in again can be with another account, which can't use it
  const threadUserRef = useRef(props.api.auth.userId);
  props.host.threadId = threadIdRef.current;
  const [transportError, setTransportError] = useState<null | string>(null);

  const messagesRef = useRef<UIMessage[]>([]);

  async function startThread(titledBy: UIMessage | undefined) {
    const firstText = titledBy?.parts.find((p) => p.type === 'text') as { text?: string } | undefined;
    const thread = await props.api.createThread(titleFrom(firstText?.text));
    threadIdRef.current = thread.id;
    threadUserRef.current = props.api.auth.userId;
    props.host.threadId = thread.id;
  }

  /** The request as it was, or on a new thread with the whole conversation once another user logged in */
  async function forCurrentUser(init: RequestInit): Promise<RequestInit> {
    if (threadUserRef.current === props.api.auth.userId) return init;
    const messages = messagesRef.current;
    await startThread(messages.find((m) => m.role === 'user'));
    return {
      ...init,
      body: JSON.stringify({
        ...JSON.parse(init.body as string),
        messages,
        memory: { thread: threadIdRef.current, resource: props.api.auth.userId },
      }),
    };
  }

  const transport = useMemo(() => new DefaultChatTransport<UIMessage>({
    api: props.api.chatUrl(),
    fetch: ((url, init) => props.api.fetch(String(url), () => forCurrentUser(init!))) as typeof fetch,
    async prepareSendMessagesRequest({ messages }) {
      const last = messages.at(-1);
      if (last?.role === 'user') {
        props.host.stats.turns++;
      }

      messagesRef.current = messages;
      if (!threadIdRef.current) await startThread(last);

      // Mastra memory holds the history: send only the newest message (a user prompt, or an assistant message
      // carrying client tool results).
      return {
        body: {
          messages: last ? [last] : [],
          memory: { thread: threadIdRef.current, resource: props.api.auth.userId },
          ...(props.mode ? { mode: props.mode } : {}),
          // The OS, version, arch and shell, so the agent doesn't ask for them (added to its instructions)
          machine: await getMachineInfo(),
          // What this CLI can run, so the agent only writes configs it supports
          features: AGENT_FEATURES,
        },
      };
    },
  }), [props.api, props.host, props.mode]);

  const runtime = useChatRuntime({
    transport,
    messages: props.initialMessages,
    sendAutomaticallyWhen: shouldSendToolResults,
    onError: (error) => setTransportError(error.message),
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Chat {...props} clearTransportError={() => setTransportError(null)} transportError={transportError} />
    </AssistantRuntimeProvider>
  );
}

function Chat(props: ChatAppProps & { clearTransportError: () => void; transportError: null | string; }) {
  const { host } = props;
  const toolkit = useMemo(() => buildToolkit(host), [host]);
  const aui = useAui({ tools: Tools({ toolkit }) });

  const messages = useAuiState((s) => s.thread.messages) as unknown as readonly MessageData[];
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const approval = useSyncExternalStore(host.approval.subscribe, host.approval.get);
  const busy = useSyncExternalStore(host.busy.subscribe, host.busy.get);
  const loginRequest = useSyncExternalStore(props.relogin.request.subscribe, props.relogin.request.get);
  const artifacts = useSyncExternalStore(host.artifacts.subscribe, host.artifacts.get);

  const last = messages.at(-1);
  const lastIsSettled = !isRunning && !busy && !approval
    && last?.status?.type !== 'running' && last?.status?.type !== 'requires-action';

  // Everything final is printed once through Ink's <Static> (terminal scrollback) and never redrawn; only the part
  // still in progress stays live. See transcript.ts for why the live area has to stay small.
  const [transcript, setTranscript] = useState<TranscriptItem[]>([{ key: 'banner', kind: 'banner' }]);
  const cursor = useRef(createCursor());

  useEffect(() => {
    const additions = advanceTranscript(messages, lastIsSettled, artifacts, cursor.current);
    if (additions.length > 0) setTranscript((items) => [...items, ...additions]);
  }, [messages, lastIsSettled, artifacts]);

  // Send a prompt given on the command line (`codify prompt "upgrade node"`)
  const sentInitial = useRef(false);
  useEffect(() => {
    if (props.initialPrompt && !sentInitial.current) {
      sentInitial.current = true;
      aui.thread().append(props.initialPrompt);
    }
  }, []);

  const live = liveParts(messages, cursor.current);
  const question = lastIsSettled ? pendingQuestion(last) : undefined;
  const [otherSelected, setOtherSelected] = useState(false);
  useEffect(() => setOtherSelected(false), [last?.id]);

  const showComposer = !isRunning && !busy && !loginRequest && !approval && (!question || otherSelected);

  // Up / down browse previous prompts, like a shell: those of earlier sessions (~/.codify/prompt-history, read once
  // here), then this thread's. The single-line composer input ignores these keys, and the hook is inactive whenever a
  // SelectInput (approval, ask_question) owns them.
  const composerText = useAuiState((s) => s.composer.text);
  const [storedHistory] = useState(() => PromptHistoryFile.read());
  const history = useMemo(() => combineHistory(storedHistory, promptHistory(messages)), [storedHistory, messages]);
  const historyIndex = useRef<HistoryIndex>(null);
  useEffect(() => {
    historyIndex.current = null;
  }, [history.length]);

  useInput((_input, key) => {
    if (!key.upArrow && !key.downArrow) return;
    const from = browseFrom(history, historyIndex.current, composerText);
    if (from === undefined) return;
    const step = stepHistory(history, from, key.upArrow ? 'up' : 'down');
    if (!step) return;
    historyIndex.current = step.index;
    aui.composer().setText(step.text);
  }, { isActive: showComposer });

  return (
    <>
      <Static items={transcript}>
        {(item) => item.kind === 'banner'
          ? <Banner auth={props.auth} diagnosing={props.mode === 'diagnose'} key={item.key} resumed={props.initialMessages.length > 0} />
          : <TranscriptItemView item={summarized(item, props)} key={item.key} />}
      </Static>

      {/* While a command waits for approval, the prompt below already shows it */}
      {live && live.parts.length > 0 && !approval && <LivePartsView parts={live.parts} startsMessage={!cursor.current.printedInMessage} />}

      {isRunning && !approval && !busy && !loginRequest && <Spinner label="Thinking" />}

      {props.transportError && !isRunning && !(last?.status?.type === 'incomplete' && last.status.reason === 'error') && (
        <Box marginTop={1}><Text color="red">{props.transportError}</Text></Box>
      )}

      {approval && <ApprovalPrompt approval={approval} />}
      <LoginPrompt relogin={props.relogin} />

      {/* The plan / confirmation / apply progress UI, sudo prompts, etc. */}
      {host.reporter.element}

      {question && !otherSelected && (
        <Box flexDirection="column" marginTop={1}>
          <SelectInput
            items={[
              ...question.options.map((o) => ({ key: o.value, label: o.label, value: o.label })),
              ...(question.allowOther ? [{ key: '__other', label: 'Other…', value: '__other' }] : []),
            ]}
            onSelect={(item) => {
              if (item.value === '__other') {
                setOtherSelected(true);
              } else {
                props.clearTransportError();
                aui.thread().append(item.value);
              }
            }}
          />
        </Box>
      )}

      {showComposer && (
        <Box borderColor={BOX_BORDER} borderStyle="round" marginTop={1} paddingX={1}>
          <Text color={ACCENT}>{'› '}</Text>
          <ComposerPrimitive.Input
            autoFocus
            placeholder={messages.length === 0 ? 'Describe a change, e.g. "upgrade node to the latest LTS"' : 'Reply…'}
            onSubmit={(text) => {
              // Only prompts typed for the agent are kept across sessions, not the free text answer to a question
              if (!question) PromptHistoryFile.append(text);
              aui.composer().send();
            }}
            submitOnEnter
          />
        </Box>
      )}
      {showComposer && <Text {...MUTED}>{`  Enter to send${history.length > 0 ? ' · ↑↓ history' : ''} · Ctrl+C to exit`}</Text>}
    </>
  );
}

function ApprovalPrompt({ approval }: { approval: ApprovalRequest }) {
  const accept = { label: approval.kind === 'command' ? 'Yes, run it' : approval.accept, value: 'yes' };
  const decline = { label: 'No', value: 'no' };

  return (
    <Box flexDirection="column" marginTop={1}>
      {approval.kind === 'command'
        ? <>
          <Text><Text bold color={WARNING}>{approval.asRoot ? 'Run as root? ' : 'Allow this command? '}</Text><Text color={ACCENT}>{approval.command}</Text></Text>
          <Text {...MUTED}>{approval.reason}</Text>
        </>
        : <>
          <Text bold color={WARNING}>{approval.title}</Text>
          {approval.details.map((line) => <Text key={line}>{line}</Text>)}
        </>}
      <SelectInput
        // Enter on a question that just appeared must not delete anything
        items={approval.kind === 'change' && approval.destructive ? [decline, accept] : [accept, decline]}
        onSelect={(item) => approval.resolve(item.value === 'yes')}
      />
    </Box>
  );
}

function summarized<T extends Exclude<TranscriptItem, { kind: 'banner' }>>(item: T, props: ChatAppProps): T {
  if (item.kind !== 'user' || !props.initialPromptSummary || item.text !== props.initialPrompt) return item;
  return { ...item, text: props.initialPromptSummary };
}

function Banner(props: { auth: AgentAuth; diagnosing: boolean; resumed: boolean }) {
  return (
    <Box flexDirection="column">
      <Text bold color={HEADING}>Codify agent</Text>
      <Text {...MUTED}>
        {props.diagnosing
          ? 'Looking into what failed. Ask follow-up questions here, or press Ctrl+C to leave. Nothing is applied without your approval.'
          : `${props.resumed ? 'Resuming your conversation. ' : ''}Describe a change and Codify will plan it against this machine. It can also capture a project in a Codify document. Nothing is applied or saved without your approval.`}
      </Text>
      {props.auth.isAnonymous && !props.diagnosing && (
        <Text {...MUTED}>Not logged in: you have a few free prompts. Run `codify login` to keep going.</Text>
      )}
    </Box>
  );
}

function Spinner(props: { label: string }) {
  const { frames, interval } = DOTS_SPINNER;
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((f) => (f + 1) % frames.length), interval);
    return () => clearInterval(timer);
  }, []);

  return <Box marginTop={1}><Text color={HEADING}>{frames[frame]} </Text><Text {...MUTED}>{props.label}…</Text></Box>;
}

interface QuestionArgs {
  allowOther?: boolean;
  options: Array<{ label: string; value: string }>;
  question: string;
}

/** The run stopped on ask_question (maybe called next to lookups, in any order) and the user hasn't answered yet */
function pendingQuestion(message: MessageData | undefined): QuestionArgs | undefined {
  if (message?.role !== 'assistant') return undefined;
  const question = message.content.filter((p) => p.type === 'tool-call' && p.toolName === 'ask_question').at(-1);
  if (question?.type !== 'tool-call') return undefined;
  const args = question.args as QuestionArgs | undefined;
  return args && Array.isArray(args.options) ? args : undefined;
}

function titleFrom(text: string | undefined): string {
  const clean = (text ?? '').replaceAll(/\s+/g, ' ').trim();
  return clean.length > 60 ? clean.slice(0, 57) + '…' : clean || 'New chat';
}

export { formatError };
