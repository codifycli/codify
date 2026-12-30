import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

/** The id of the document created through the fake API */
export const DOCUMENT_ID = '11111111-1111-4111-8111-111111111111';

export type ScriptChunk =
  | { input: unknown; name: string; id: string; type: 'server-tool' | 'tool' }
  | { text: string; type: 'error' | 'text' | 'tripwire' }
  // The model keeps thinking: the step starts and the response never ends
  | { type: 'hang' };

export interface RecordedRequest {
  method: string;
  url: string;
  authorization?: string;
  apikey?: string;
  body?: any;
}

/**
 * Stands in for the services `codify prompt` talks to: Supabase anonymous sign-in, the Mastra memory API and the
 * agent's /chat endpoint, which plays back one scripted turn per request as an AI SDK UI message stream. For logged-in
 * chats (`logIn`) also Supabase's keys, saved secrets and the API's documents.
 */
export async function startFakeAgent(script: ScriptChunk[][]) {
  const requests: RecordedRequest[] = [];
  const encode = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const token = `${encode({ alg: 'none' })}.${encode({ sub: 'anon-user', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
  const keys = await generateKeyPair('ES256');
  let document: { name: string; text: string } | undefined;
  const revoked = new Set<string>();
  let turn = 0;
  let assistantCount = 0;

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: req.method!, url: req.url!, authorization: req.headers.authorization, apikey: req.headers.apikey as string, body });

    const json = (value: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (req.url!.startsWith('/auth/v1/signup')) {
      return json({ access_token: token, refresh_token: 'refresh', expires_at: Math.floor(Date.now() / 1000) + 3600 });
    }

    if (revoked.has(req.headers.authorization?.replace('Bearer ', '') ?? '')) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Invalid or expired token' }));
    }

    if (req.method === 'GET' && req.url!.startsWith('/api/memory/threads')) return json({ threads: [] });

    if (req.method === 'POST' && req.url!.startsWith('/api/memory/threads')) {
      return json({ id: body.resourceId === 'user-2' ? 'thread-user-2' : 'thread-e2e', title: body.title });
    }

    if (req.url === '/auth/v1/.well-known/jwks.json') {
      return json({ keys: [{ ...await exportJWK(keys.publicKey), alg: 'ES256', kid: 'test' }] });
    }

    if (req.method === 'POST' && req.url === '/v1/documents') {
      document = { name: body.name, text: body.initialContents };
      return json({ id: DOCUMENT_ID });
    }

    if (document && req.url === `/v1/documents/${DOCUMENT_ID}/text`) {
      return json({ id: DOCUMENT_ID, owned: true, trashed: false, ...document });
    }

    if (req.url === '/rest/v1/rpc/create_variable') return json('secret-id');

    if (req.url!.startsWith('/chat/')) {
      const chunks = script[turn++] ?? [{ type: 'text', text: 'END OF SCRIPT' }];
      if (body.messages.at(-1).role === 'user') assistantCount++;

      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' });
      const write = (chunk: object) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      write({ type: 'start', messageId: `assistant-${assistantCount}` });
      // A processor that aborts the run (the usage limit): the server sends its reason as an error, without a step
      if (chunks[0]?.type === 'tripwire') {
        write({ type: 'error', errorText: chunks[0].text });
        write({ type: 'finish', finishReason: 'other' });
        res.end('data: [DONE]\n\n');
        return;
      }

      write({ type: 'start-step' });
      if (chunks[0]?.type === 'hang') return;
      for (const chunk of chunks) {
        switch (chunk.type) {
          case 'text': {
            write({ type: 'text-start', id: `t${turn}` });
            write({ type: 'text-delta', id: `t${turn}`, delta: chunk.text });
            write({ type: 'text-end', id: `t${turn}` });
            break;
          }

          case 'tool': {
            write({ type: 'tool-input-available', toolCallId: chunk.id, toolName: chunk.name, input: chunk.input });
            break;
          }

          case 'server-tool': {
            write({ type: 'tool-input-available', toolCallId: chunk.id, toolName: chunk.name, input: chunk.input });
            write({ type: 'tool-output-available', toolCallId: chunk.id, output: chunk.input });
            break;
          }

          case 'error': {
            write({ type: 'error', errorText: chunk.text });
            break;
          }
        }
      }

      write({ type: 'finish-step' });
      write({ type: 'finish' });
      res.end('data: [DONE]\n\n');
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;

  const cliToken = (user: string, expires: string) => new SignJWT({ email: 'dev@example.com', jti: randomUUID() })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' }).setSubject(user).setExpirationTime(expires).sign(keys.privateKey);

  return {
    url,
    requests,
    cliToken,
    /** The agent answers 401 to this token from now on */
    revoke: (accessToken: string) => { revoked.add(accessToken); },
    /** Writes the credentials file `codify login` would */
    async logIn(home: string, expires = '1h') {
      const accessToken = await cliToken('user-1', expires);
      await fs.mkdir(path.join(home, '.codify'), { recursive: true });
      await fs.writeFile(path.join(home, '.codify', 'credentials.json'), JSON.stringify({ accessToken }));
      return accessToken;
    },
    chatRequests: () => requests.filter((r) => r.url.startsWith('/chat/')),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
