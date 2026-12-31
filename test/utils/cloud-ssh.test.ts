import { describe, expect, it } from 'vitest';

import { sshArgs, sshWebsocketUrl } from '../../src/cloud/ssh.js';

describe('codify cloud ssh', () => {
  const access = { url: 'https://ct-r-abc-x.sprites.app', token: 'never-on-the-command-line', user: 'codify' };

  it('runs ssh through this CLI as the ProxyCommand, with a known_hosts per run', () => {
    const args = sshArgs('run-1', access, '/home/me/.codify/cloud-ssh/id_ed25519', { node: '/opt/node', entry: "/it's/run.js" }, '/home/me/.codify/cloud-ssh');
    expect(args).toContain(String.raw`ProxyCommand='/opt/node' '/it'\''s/run.js' 'cloud' 'ssh-proxy' 'https://ct-r-abc-x.sprites.app'`);
    expect(args).toContain('HostKeyAlias=codify-cloud-run-1');
    expect(args.at(-1)).toBe('codify@codify-cloud');
    expect(args.join(' ')).not.toContain(access.token);
  });

  it('reaches sshd at the machine URL\'s /ssh', () => {
    expect(sshWebsocketUrl('https://ct-r-abc-x.sprites.app/')).toBe('wss://ct-r-abc-x.sprites.app/ssh');
  });
});
