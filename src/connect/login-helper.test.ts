import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { type CryptoKey, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The Supabase project's keys: a local key pair instead of the remote JWKS
const keys = vi.hoisted(() => ({ publicKey: undefined as unknown }));
vi.mock('jose', async (importOriginal) => {
  const jose = await importOriginal<typeof import('jose')>();
  return { ...jose, createRemoteJWKSet: () => async () => keys.publicKey };
});

const { LoginHelper } = await import('./login-helper.js');

describe('LoginHelper.useRunLogin (runs started from the dashboard)', () => {
  let home: string;
  let privateKey: CryptoKey;
  const originalHome = process.env.HOME;

  const token = (sub: string, expiresIn = '1h') => new SignJWT({ email: `${sub}@example.com` })
    .setProtectedHeader({ alg: 'ES256' })
    .setSubject(sub)
    .setExpirationTime(expiresIn)
    .sign(privateKey);

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-login-'));
    process.env.HOME = home;
    const pair = await generateKeyPair('ES256');
    privateKey = pair.privateKey;
    keys.publicKey = pair.publicKey;
  });

  afterAll(async () => {
    process.env.HOME = originalHome;
    await fs.rm(home, { recursive: true, force: true });
  });

  it('logs the run in as the dashboard user when the CLI is not logged in, without saving it', async () => {
    expect((await LoginHelper.load()).isLoggedIn).toBe(false);

    expect(await LoginHelper.useRunLogin('not.a.token')).toMatchObject({ isLoggedIn: false });

    const dashboardToken = await token('user-1');
    const login = await LoginHelper.useRunLogin(dashboardToken);
    expect(login.isLoggedIn).toBe(true);
    expect(login.credentials).toMatchObject({ accessToken: dashboardToken, userId: 'user-1' });
    await expect(fs.stat(path.join(home, '.codify', 'credentials.json'))).rejects.toThrow();
  });

  it('keeps a login of the same user and replaces a login of another user', async () => {
    const current = LoginHelper.get()!.credentials!.accessToken;
    expect((await LoginHelper.useRunLogin(await token('user-1', '2h'))).credentials!.accessToken).toBe(current);

    const other = await token('user-2');
    expect((await LoginHelper.useRunLogin(other)).credentials).toMatchObject({ accessToken: other, userId: 'user-2' });
  });

  it('ignores an expired token', async () => {
    const current = LoginHelper.get()!.credentials!.accessToken;
    const expired = await token('user-3', '-1m');
    expect((await LoginHelper.useRunLogin(expired)).credentials!.accessToken).toBe(current);
  });
});
