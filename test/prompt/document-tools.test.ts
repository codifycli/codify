import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ChangeRequest, DocumentTools } from '../../src/prompt/tools/document-tools.js';

const ID = '11111111-1111-4111-8111-111111111111';
const TEXT = '[\n  // my tools\n  { "type": "nvm" }\n]\n';

const state = vi.hoisted(() => ({
  loggedIn: true,
  entries: [] as Array<{ id: string; kind: string; name: string }>,
  document: undefined as any,
}));

const api = vi.hoisted(() => ({
  createDocument: vi.fn(), listDocuments: vi.fn(), saveSecret: vi.fn(), trashDocument: vi.fn(), updateDocument: vi.fn(),
}));

vi.mock('../../src/api/dashboard/index.js', () => ({
  DashboardApiClient: { ...api, getDocumentText: async () => ({ ...state.document }) },
}));
vi.mock('../../src/api/saved-values/index.js', () => ({
  SavedValuesClient: { get isLoggedIn() { return state.loggedIn; }, listEntries: async () => state.entries, saveSecret: api.saveSecret },
}));

describe('document tools', () => {
  let dir: string;
  let env: string;
  let approve: (request: ChangeRequest) => boolean | Promise<boolean>;
  let asked: ChangeRequest[];
  let tools: DocumentTools;

  const envConfig = (key: string) => `[{ "type": "file", "path": "~/app/.env", "contents": "\${{ ${key} }}" }]`;

  beforeEach(async () => {
    vi.clearAllMocks();
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codify-documents-')));
    env = path.join(dir, '.env');
    await fs.writeFile(env, 'TOKEN=hunter2\n');
    state.loggedIn = true;
    state.entries = [];
    state.document = { id: ID, name: 'My setup', owned: true, trashed: false, text: TEXT };
    api.createDocument.mockResolvedValue({ id: ID });
    api.saveSecret.mockResolvedValue(undefined);
    approve = () => true;
    asked = [];
    tools = new DocumentTools({
      async requestApproval(request) {
        asked.push(request);
        return approve(request);
      },
    });
  });

  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('creates a document and then its secrets, and never shows a value', async () => {
    const config = envConfig('secrets.file.APP_ENV');
    const result = await tools.save({ name: 'App', config, summary: 'The app', env_files: [{ path: env, secret: 'APP_ENV' }] });

    expect(api.createDocument).toHaveBeenCalledWith('App', config);
    expect(api.saveSecret).toHaveBeenCalledWith({ scope: 'document', documentId: ID }, { existingId: undefined, name: 'APP_ENV', value: 'TOKEN=hunter2\n' });
    expect(result).toMatchObject({ status: 'created', id: ID, savedSecrets: ['secrets.file.APP_ENV'], applyCommand: `codify apply ${ID}` });
    expect(asked[0].details.join('\n')).toContain('(1 variable) as the encrypted secret APP_ENV');
    expect(JSON.stringify([result, asked])).not.toContain('hunter2');
  });

  it('changes nothing when the user declines', async () => {
    approve = () => false;
    await tools.read({ document_id: ID });
    for (const result of [
      await tools.save({ name: 'App', config: TEXT }),
      await tools.save({ document_id: ID, config: '[{ "type": "fnm" }]' }),
      await tools.save({ path: path.join(dir, 'codify.jsonc'), config: TEXT }),
      await tools.delete({ document_id: ID }),
    ]) expect(result).toHaveProperty('declined');

    for (const mock of [api.createDocument, api.updateDocument, api.trashDocument, api.saveSecret]) expect(mock).not.toHaveBeenCalled();
    await expect(fs.access(path.join(dir, 'codify.jsonc'))).rejects.toThrow();
  });

  it('says so when the document was created but its secrets were not', async () => {
    api.saveSecret.mockRejectedValue(new Error('Limit reached.'));
    const result = await tools.save({ name: 'App', config: envConfig('secrets.file.APP_ENV'), env_files: [{ path: env, secret: 'APP_ENV' }] });
    expect(result).toMatchObject({ status: 'created', id: ID, secretsNotSaved: expect.stringContaining('Limit reached.') });
    expect(result).not.toHaveProperty('savedSecrets');
  });

  it('edits only the text it read, and shows the changed lines', async () => {
    const edited = TEXT.replace('nvm', 'fnm');
    await expect(tools.save({ document_id: ID, config: edited })).rejects.toThrow('Read it with read_document first');

    await tools.read({ document_id: ID });
    expect(await tools.save({ document_id: ID, config: TEXT })).toMatchObject({ status: 'no-changes' });
    expect(await tools.save({ document_id: ID, config: edited })).toMatchObject({ status: 'updated' });
    expect(api.updateDocument).toHaveBeenCalledWith(ID, { name: undefined, text: edited });
    expect(asked[0].preview!.lines.filter((l) => l.kind !== 'context').map((l) => l.text.trim())).toEqual(['{ "type": "nvm" }', '{ "type": "fnm" }']);
  });

  it('applies find/replace edits to the text it read', async () => {
    await expect(tools.save({ document_id: ID, edits: [{ find: 'nvm', replace: 'fnm' }] })).rejects.toThrow('Read it with read_document first');

    await tools.read({ document_id: ID });
    await expect(tools.save({ document_id: ID, edits: [{ find: 'pyenv', replace: 'fnm' }] })).rejects.toThrow('isn\'t in the text you read');
    await expect(tools.save({ document_id: ID, edits: [{ find: '"', replace: '\'' }] })).rejects.toThrow('more than once');
    await expect(tools.save({ document_id: ID, edits: [{ find: 'nvm', replace: 'fnm' }], config: TEXT })).rejects.toThrow('not both');

    expect(await tools.save({ document_id: ID, edits: [{ find: 'nvm', replace: 'fnm' }, { find: '  // my tools\n', replace: '' }] }))
      .toMatchObject({ status: 'updated' });
    expect(api.updateDocument).toHaveBeenCalledWith(ID, { name: undefined, text: '[\n  { "type": "fnm" }\n]\n' });
  });

  it('applies edits to a codify file it read', async () => {
    const file = path.join(dir, 'codify.jsonc');
    await fs.writeFile(file, TEXT);
    await tools.read({ path: file });
    expect(await tools.save({ path: file, edits: [{ find: 'nvm', replace: 'fnm' }] })).toMatchObject({ status: 'updated' });
    expect(await fs.readFile(file, 'utf8')).toBe(TEXT.replace('nvm', 'fnm'));
  });

  it('does not overwrite an edit made before or during the question', async () => {
    await tools.read({ document_id: ID });
    state.document.text = '[{ "type": "pyenv" }]';
    await expect(tools.save({ document_id: ID, config: '[{ "type": "fnm" }]' })).rejects.toThrow('changed since you read it');

    await tools.read({ document_id: ID });
    approve = () => {
      state.document.text = '[{ "type": "goenv" }]';
      return true;
    };
    await expect(tools.save({ document_id: ID, config: '[{ "type": "fnm" }]' })).rejects.toThrow('changed since you read it');
    expect(api.updateDocument).not.toHaveBeenCalled();
  });

  it('replaces a saved secret, but not a variable with its name', async () => {
    state.document.text = envConfig('secrets.file.APP_ENV');
    state.entries = [{ id: 'entry', kind: 'secret', name: 'APP_ENV' }];
    await tools.save({ document_id: ID, env_files: [{ path: env, secret: 'APP_ENV' }] });
    expect(api.saveSecret).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ existingId: 'entry' }));
    expect(asked[0].details.join('\n')).toContain('Replaces its saved value');

    state.entries = [{ id: 'entry', kind: 'variable', name: 'APP_ENV' }];
    await expect(tools.save({ document_id: ID, env_files: [{ path: env, secret: 'APP_ENV' }] })).rejects.toThrow('already named APP_ENV');
  });

  it('only reads env files as secrets', async () => {
    const other = path.join(dir, 'id_rsa');
    await fs.writeFile(other, 'PRIVATE');
    await fs.symlink(other, path.join(dir, '.env.link'));
    await fs.writeFile(path.join(dir, '.env.empty'), '');
    const save = (file: string) => tools.save({ name: 'App', config: envConfig('secrets.file.A'), env_files: [{ path: file, secret: 'A' }] });
    await expect(save(other)).rejects.toThrow('not an env file');
    await expect(save(path.join(dir, '.env.link'))).rejects.toThrow('not an env file');
    await expect(save(path.join(dir, '.env.empty'))).rejects.toThrow('is empty');
    await expect(save(path.join(dir, '.env.missing'))).rejects.toThrow("doesn't exist");
    expect(asked).toEqual([]);
  });

  it('checks the config before asking', async () => {
    const save = (config: string, extra = {}) => tools.save({ name: 'App', config, ...extra });
    await expect(save('[{ "type": ')).rejects.toThrow();
    await expect(save('[]')).rejects.toThrow();
    await expect(save('[{ "type": "nvm", "x": "\u001B[2K" }]')).rejects.toThrow('control characters');
    await expect(save('[\n// safe\r{ "type": "nvm" }]')).rejects.toThrow('control characters');
    await expect(save(envConfig('secrets.file.OTHER'))).rejects.toThrow("which a new document doesn't have");
    await expect(save(TEXT, { env_files: [{ path: env, secret: 'APP_ENV' }] })).rejects.toThrow("doesn't use secrets.file.APP_ENV");
    await expect(save(TEXT, { document_id: ID, path: 'codify.jsonc' })).rejects.toThrow('not both');
    expect(asked).toEqual([]);
  });

  it('writes codify files on the machine with personal secrets, and nothing else', async () => {
    const file = path.join(dir, 'codify.jsonc');
    const config = envConfig('secrets.user.APP_ENV');
    await expect(tools.save({ path: file, config: envConfig('secrets.file.APP_ENV') })).rejects.toThrow('only exist in dashboard documents');
    expect(await tools.save({ path: file, config, env_files: [{ path: env, secret: 'APP_ENV' }] })).toMatchObject({ status: 'created', path: file });
    expect(api.saveSecret).toHaveBeenCalledWith({ scope: 'user' }, expect.objectContaining({ name: 'APP_ENV' }));
    expect(await fs.readFile(file, 'utf8')).toBe(`${config}\n`);

    await expect(tools.save({ path: path.join(dir, 'package.json'), config })).rejects.toThrow('not a codify file');
    await fs.writeFile(path.join(dir, '.zshrc'), '');
    await fs.symlink(path.join(dir, '.zshrc'), path.join(dir, 'link.codify.jsonc'));
    await expect(tools.save({ path: path.join(dir, 'link.codify.jsonc'), config })).rejects.toThrow('not a codify file');

    await fs.writeFile(file, TEXT);
    await expect(tools.save({ path: file, config })).rejects.toThrow('changed since you read it');
  });

  it('needs a login for documents and secrets, not for a plain file', async () => {
    state.loggedIn = false;
    await expect(tools.list({})).rejects.toThrow('codify login');
    await expect(tools.save({ name: 'App', config: TEXT })).rejects.toThrow('codify login');
    const file = path.join(dir, 'codify.jsonc');
    await expect(tools.save({ path: file, config: envConfig('secrets.user.A'), env_files: [{ path: env, secret: 'A' }] })).rejects.toThrow('codify login');
    expect(await tools.save({ path: file, config: TEXT })).toMatchObject({ status: 'created' });
  });

  it('moves only the user\'s own documents to the trash', async () => {
    expect(await tools.delete({ document_id: ID })).toMatchObject({ status: 'deleted' });
    expect(asked[0].destructive).toBe(true);
    expect(api.trashDocument).toHaveBeenCalledWith(ID);
    state.document.owned = false;
    await expect(tools.delete({ document_id: ID })).rejects.toThrow('Only its owner');
    expect(api.trashDocument).toHaveBeenCalledTimes(1);
  });
});
