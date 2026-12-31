import * as Diff from 'diff';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { DashboardApiClient } from '../../api/dashboard/index.js';
import { type SavedEntry, SavedValuesClient, type SecretTarget } from '../../api/saved-values/index.js';
import { config as cliConfig } from '../../config.js';
import { FileType } from '../../parser/entities.js';
import { CODIFY_FILE_REGEX, CodifyParser } from '../../parser/index.js';
import { SourceMapCache } from '../../parser/source-maps.js';
import { tildify } from '../../utils/index.js';
import { parseJson5 } from '../../utils/json.js';
import { isUuid } from '../../utils/uuid.js';
import { parseSavedKey, savedKey } from '../../variables/saved-references.js';
import { findReferences } from '../../variables/substitution.js';
import { envFileKeys, isEnvFile } from './env-files.js';
import { expandHome, resolveAllowedPath } from './path-guard.js';

/*
 * The agent's document tools: list, read, create, edit and delete the user's dashboard documents, and write codify files
 * on this machine. They run with the CLI's login, and every change is shown to the user and needs their approval.
 *
 * Env files are saved as secrets of the document. The agent only passes a path: the CLI reads the file and sends it to
 * the user's own account, and its contents are never part of a result, an error or the approval.
 */

const DECLINED = 'The user declined this change.';
const NOT_LOGGED_IN = 'Not logged in to Codify Cloud. Ask the user to run `codify login` in another terminal and start a new chat, or save to a codify file on this machine with `path` instead.';
const SECRET_NAME = /^[A-Z_a-z]\w{0,127}$/;
const MAX_SECRET_CHARS = 65_536;
const MAX_LISTED = 50;

// Escape codes and text direction overrides can make a config look different in the terminal from what it says
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]|\r(?!\n)/;

export interface ChangeRequest {
  title: string;
  details: string[];
  /** The button that accepts it. Ex: "Yes, create it" */
  accept: string;
  destructive?: boolean;
  /** The whole change, shown above the question */
  preview?: { lines: PreviewLine[]; title: string };
}

export interface PreviewLine {
  kind: 'added' | 'context' | 'removed';
  text: string;
}

export interface DocumentToolsHost {
  requestApproval(request: ChangeRequest): Promise<boolean>;
}

interface DocumentTarget {
  document_id?: string;
  path?: string;
}

export interface SaveDocumentArgs extends DocumentTarget {
  config?: string;
  /** Changes to the text the agent last read, instead of the whole config (the `document-edits` feature) */
  edits?: Array<{ find: string; replace: string }>;
  env_files?: Array<{ path: string; secret: string }>;
  name?: string;
  summary?: string;
}

interface EnvSecret {
  contents: string;
  existingId?: string;
  file: string;
  name: string;
}

export class DocumentTools {
  /** The text of each document as the agent last saw it. An edit made since then must not be overwritten. */
  private readonly lastSeen = new Map<string, string>();

  constructor(private readonly host: DocumentToolsHost) {}

  async list(args: { query?: string }) {
    requireLogin();
    const query = args.query?.trim().toLowerCase();
    const all = await DashboardApiClient.listDocuments();
    const documents = all.filter((d) => !query || d.name.toLowerCase().includes(query));
    return {
      documents: documents.slice(0, MAX_LISTED).map((d) => ({
        id: d.id,
        name: d.name,
        updatedAt: d.updatedAt,
        ...(d.isDefault ? { isDefault: true } : {}),
        ...(d.owned ? {} : { sharedBy: d.ownerName ?? 'someone else' }),
        contains: d.resources,
      })),
      ...(documents.length > MAX_LISTED ? { more: documents.length - MAX_LISTED } : {}),
    };
  }

  async read(args: DocumentTarget) {
    if (args.path) {
      const filePath = await resolveCodifyFile(args.path);
      const text = await fs.readFile(filePath, 'utf8');
      this.lastSeen.set(filePath, text);
      return { path: filePath, config: text };
    }

    const document = await this.fetchDocument(args.document_id);
    this.lastSeen.set(document.id, document.text);
    return { id: document.id, name: document.name, url: documentUrl(document.id), config: document.text };
  }

  async save(args: SaveDocumentArgs) {
    if (args.document_id && args.path) throw new Error('Pass document_id or path, not both.');
    for (const text of [args.config, args.name, args.summary]) {
      if (text && HIDDEN_CHARACTERS.test(text)) {
        throw new Error('The config, name or summary contains control characters. Write them as escapes (\\u001b) or leave them out.');
      }
    }

    if (args.edits?.length) args = await this.withEdits(args);
    if (args.path) return this.saveFile(args, args.path);
    return args.document_id ? this.updateDocument(args) : this.createDocument(args);
  }

  async delete(args: { document_id: string }) {
    const document = await this.fetchDocument(args.document_id);
    if (!document.owned) throw new Error(`"${document.name}" is shared with the user. Only its owner can delete it.`);

    const approved = await this.host.requestApproval({
      title: `Delete the document "${oneLine(document.name)}"?`,
      details: ['It moves to the trash on the dashboard, where you can restore it for 30 days. Nothing is uninstalled.'],
      accept: 'Yes, delete it',
      destructive: true,
    });
    if (!approved) return { declined: DECLINED };

    await DashboardApiClient.trashDocument(document.id);
    this.lastSeen.delete(document.id);
    return { status: 'deleted', id: document.id, name: document.name, note: 'In the trash of the dashboard: it can be restored there for 30 days.' };
  }

  private async createDocument(args: SaveDocumentArgs) {
    requireLogin();
    const name = args.name?.trim();
    if (!name) throw new Error('A new document needs a name.');
    if (!args.config) throw new Error('A new document needs a config.');

    const secrets = await readEnvFiles(args.env_files);
    checkConfig(args.config, `${name}.codify.json5`, FileType.JSON5);
    const references = checkReferences(args.config, 'document', secrets);
    // The document doesn't exist yet, so neither does any other secret of it
    const unknown = references.filter((key) => key.startsWith('secrets.file.') && !secrets.some((s) => key === savedKey('secret', 'document', s.name)));
    if (unknown.length > 0) {
      throw new Error(`The config uses ${unknown.join(', ')}, which a new document doesn't have. Add the env file to env_files, or use a sensitive variable block so the value is asked.`);
    }

    const approved = await this.host.requestApproval({
      title: `Create the document "${oneLine(name)}" on your Codify dashboard?`,
      details: [...summaryOf(args), ...secrets.map((s) => describeSecret(s, 'document'))],
      accept: 'Yes, create it',
      preview: { lines: asAdded(args.config), title: name },
    });
    if (!approved) return { declined: DECLINED };

    const { id } = await DashboardApiClient.createDocument(name, args.config);
    this.lastSeen.set(id, args.config);

    const result = { status: 'created', id, name, url: documentUrl(id), applyCommand: `codify apply ${id}` };
    try {
      await saveSecrets({ scope: 'document', documentId: id }, secrets);
    } catch (error) {
      return {
        ...result,
        // Not `error`: the document exists, and creating it again would leave two
        secretsNotSaved: `${(error as Error).message} The document was created: call save_document again with its document_id and the same env_files.`,
      };
    }

    return { ...result, ...savedSecrets(secrets, 'document') };
  }

  private async updateDocument(args: SaveDocumentArgs) {
    const name = args.name?.trim();
    if (args.config === undefined && !name && !args.env_files?.length) throw new Error('Nothing to change: pass config, name or env_files.');

    const document = await this.fetchDocument(args.document_id);
    const newText = args.config !== undefined && args.config !== document.text ? args.config : undefined;
    const newName = name && name !== document.name ? name : undefined;
    if (args.config !== undefined) this.assertUnchanged(document.id, document.text);

    const target: SecretTarget = { scope: 'document', documentId: document.id };
    const secrets = await readEnvFiles(args.env_files);
    if (args.config !== undefined) checkConfig(args.config, `${document.name}.codify.json5`, FileType.JSON5);
    checkReferences(args.config ?? document.text, 'document', secrets);
    matchExisting(secrets, secrets.length > 0 ? await SavedValuesClient.listEntries(target) : []);

    if (newText === undefined && !newName && secrets.length === 0) return { status: 'no-changes', id: document.id };

    const approved = await this.host.requestApproval({
      title: `Update the document "${oneLine(document.name)}" on your Codify dashboard?`,
      details: [
        ...summaryOf(args),
        ...(newName ? [`Rename it to "${oneLine(newName)}"`] : []),
        ...secrets.map((s) => describeSecret(s, 'document')),
      ],
      accept: 'Yes, update it',
      ...(newText === undefined ? {} : { preview: { lines: diffLines(document.text, newText), title: document.name } }),
    });
    if (!approved) return { declined: DECLINED };

    if (newText !== undefined) {
      // The question can stay open for a while, and the document can be open in an editor
      const current = await this.fetchDocument(document.id);
      this.assertUnchanged(current.id, current.text);
    }

    // Secrets first, so the config never points at one that isn't there
    await saveSecrets(target, secrets);
    if (newText !== undefined || newName) {
      await DashboardApiClient.updateDocument(document.id, { name: newName, text: newText });
    }

    if (newText !== undefined) this.lastSeen.set(document.id, newText);
    return {
      status: 'updated', id: document.id, name: newName ?? document.name, url: documentUrl(document.id),
      applyCommand: `codify apply ${document.id}`, ...savedSecrets(secrets, 'document'),
    };
  }

  /** A codify file on this machine (ex: in the project's repository). Its secrets are the user's personal ones. */
  private async saveFile(args: SaveDocumentArgs, requestedPath: string) {
    if (!args.config) throw new Error('Pass the config to write.');
    if (args.name) throw new Error('A codify file has no name of its own: leave `name` out, or save a dashboard document.');

    const filePath = await resolveCodifyFile(requestedPath);
    const extension = path.extname(filePath).slice(1);
    if (!['json', 'json5', 'jsonc'].includes(extension)) {
      throw new Error('Only codify files in JSON can be written (.jsonc, .json5 or .json).');
    }

    if (!(await fs.stat(path.dirname(filePath)).catch(() => undefined))?.isDirectory()) {
      throw new Error(`The folder ${path.dirname(filePath)} doesn't exist.`);
    }

    const secrets = await readEnvFiles(args.env_files);
    if (secrets.length > 0) requireLogin();
    checkConfig(args.config, filePath, extension as FileType);
    checkReferences(args.config, 'user', secrets);
    matchExisting(secrets, secrets.length > 0 ? await SavedValuesClient.listEntries({ scope: 'user' }) : []);

    const text = args.config.endsWith('\n') ? args.config : `${args.config}\n`;
    const existing = await readIfExists(filePath);
    if (existing !== undefined) this.assertUnchanged(filePath, existing);
    if (existing === text && secrets.length === 0) return { status: 'no-changes', path: filePath };

    const approved = await this.host.requestApproval({
      title: `${existing === undefined ? 'Create' : 'Update'} ${tildify(filePath)}?`,
      details: [...summaryOf(args), ...secrets.map((s) => describeSecret(s, 'user'))],
      accept: existing === undefined ? 'Yes, create it' : 'Yes, update it',
      preview: { lines: existing === undefined ? asAdded(text) : diffLines(existing, text), title: tildify(filePath) },
    });
    if (!approved) return { declined: DECLINED };

    if (await readIfExists(filePath) !== existing) {
      throw new Error('The file changed while the user was asked. Read it again with read_document and redo the change.');
    }

    await saveSecrets({ scope: 'user' }, secrets);
    await fs.writeFile(filePath, text, 'utf8');
    this.lastSeen.set(filePath, text);
    return {
      status: existing === undefined ? 'created' : 'updated', path: filePath,
      applyCommand: `codify apply ${tildify(filePath)}`, ...savedSecrets(secrets, 'user'),
    };
  }

  /** Turns `edits` into the whole config, applied to the text the agent last read. The save checks it is still current. */
  private async withEdits(args: SaveDocumentArgs): Promise<SaveDocumentArgs> {
    if (args.config !== undefined) throw new Error('Pass config or edits, not both.');
    if (!args.document_id && !args.path) throw new Error('Edits change an existing document: pass its document_id or path. A new one needs the whole config.');
    for (const { find, replace } of args.edits!) {
      if (HIDDEN_CHARACTERS.test(find) || HIDDEN_CHARACTERS.test(replace)) {
        throw new Error('The edits contain control characters. Write them as escapes (\\u001b) or leave them out.');
      }
    }

    const key = args.path ? await resolveCodifyFile(args.path) : args.document_id!;
    const seen = this.lastSeen.get(key);
    if (seen === undefined) throw new Error('Read it with read_document first, then pass edits to its text.');
    return { ...args, config: applyEdits(seen, args.edits!), edits: undefined };
  }

  private async fetchDocument(id: string | undefined) {
    requireLogin();
    if (!isUuid(id)) throw new Error('Pass the document_id from list_documents (a uuid), or the path of a codify file.');
    const document = await DashboardApiClient.getDocumentText(id!);
    if (document.trashed) throw new Error(`"${document.name}" is in the trash. The user can restore it on the dashboard.`);
    return document;
  }

  private assertUnchanged(key: string, current: string): void {
    const seen = this.lastSeen.get(key);
    if (seen === undefined) throw new Error('Read it with read_document first, then pass the whole edited config.');
    if (seen !== current) throw new Error('It was changed since you read it. Read it again with read_document and redo your edit on the new text.');
  }
}

/** Applies the edits in order. Each `find` must appear exactly once in the text it is applied to. */
export function applyEdits(text: string, edits: Array<{ find: string; replace: string }>): string {
  let result = text;
  for (const [index, { find, replace }] of edits.entries()) {
    const label = `Edit ${index + 1}`;
    if (typeof find !== 'string' || typeof replace !== 'string' || !find) {
      throw new Error(`${label}: pass a non-empty "find" and a "replace" (empty to delete).`);
    }

    const first = result.indexOf(find);
    if (first === -1) {
      throw new Error(`${label}: "find" isn't in the text you read. Copy it exactly, whitespace and comments included (after the edits before it).`);
    }

    if (result.includes(find, first + 1)) {
      throw new Error(`${label}: "find" appears more than once. Add surrounding lines so it matches only one place.`);
    }

    result = result.slice(0, first) + replace + result.slice(first + find.length);
  }

  return result;
}

function requireLogin(): void {
  if (!SavedValuesClient.isLoggedIn) throw new Error(NOT_LOGGED_IN);
}

function documentUrl(id: string): string {
  return `${cliConfig.dashboardUrl}/document/${id}`;
}

/** Only files Codify reads: the agent can't write anything else, also not through a link with a codify file's name */
async function resolveCodifyFile(requested: string): Promise<string> {
  const absolute = path.resolve(expandHome(requested));
  const real = await resolveAllowedPath(absolute);
  if (![absolute, real].every((p) => CODIFY_FILE_REGEX.test(path.basename(p)))) {
    throw new Error(`${requested} is not a codify file. Its name must contain "codify" and end in .jsonc, .json5 or .json (ex: codify.jsonc).`);
  }

  return real;
}

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** The same parsing and checks as `codify apply`, except for the resources' own schemas (validate_codify_config) */
function checkConfig(config: string, filePath: string, fileType: FileType): void {
  const blocks = CodifyParser.parseFile({ contents: config, filePath, fileType }, new SourceMapCache());
  if (blocks.length === 0) throw new Error('The config is empty.');
}

/** Secrets have to be ones the target can use, and an env file that is saved has to be used. Returns the saved keys. */
function checkReferences(config: string, scope: 'document' | 'user', secrets: EnvSecret[]): string[] {
  const keys = [...findReferences(parseJson5(config))].filter((name) => parseSavedKey(name));

  if (scope === 'user') {
    const fileKeys = keys.filter((key) => key.startsWith('secrets.file.'));
    if (fileKeys.length > 0) {
      throw new Error(`${fileKeys.join(', ')}: secrets.file.* only exist in dashboard documents. Use secrets.user.* in a codify file.`);
    }
  }

  const unused = secrets.map((s) => savedKey('secret', scope, s.name)).filter((key) => !keys.includes(key));
  if (unused.length > 0) {
    throw new Error(`The config doesn't use ${unused.join(', ')}. Add a file resource per env file: { "type": "file", "path": "<project>/.env", "contents": "\${{ ${unused[0]} }}" }`);
  }

  return keys;
}

async function readEnvFiles(files: SaveDocumentArgs['env_files']): Promise<EnvSecret[]> {
  const secrets: EnvSecret[] = [];
  for (const { path: requested, secret } of files ?? []) {
    if (!SECRET_NAME.test(secret)) throw new Error(`"${secret}" is not a valid secret name. Use letters, digits and underscores (ex: MY_APP_ENV).`);
    if (secrets.some((s) => s.name === secret)) throw new Error(`Two env files use the secret name ${secret}. Give each its own.`);

    const absolute = path.resolve(expandHome(requested));
    const real = await fs.realpath(absolute).catch(() => {
      throw new Error(`${requested} doesn't exist.`);
    });
    // Nothing but env files: this tool reads files the agent itself isn't allowed to see
    if (![absolute, real].every((p) => isEnvFile(p))) throw new Error(`${requested} is not an env file (.env, .env.local, .dev.vars...).`);
    const stat = await fs.stat(real);
    if (!stat.isFile()) throw new Error(`${requested} is not a file.`);
    if (stat.size > MAX_SECRET_CHARS * 4) throw new Error(`${requested} is too large to be saved as a secret (64 KB at most).`);

    const contents = await fs.readFile(real, 'utf8');
    if (contents === '') throw new Error(`${requested} is empty. Leave it out of env_files.`);
    if (contents.length > MAX_SECRET_CHARS) throw new Error(`${requested} is too large to be saved as a secret (64 KB at most).`);
    if (contents.includes('\0') || contents.includes('\uFFFD')) throw new Error(`${requested} is not a text file.`);
    secrets.push({ contents, file: absolute, name: secret });
  }

  return secrets;
}

function matchExisting(secrets: EnvSecret[], entries: SavedEntry[]): void {
  for (const secret of secrets) {
    const entry = entries.find((e) => e.name === secret.name);
    if (entry && entry.kind !== 'secret') throw new Error(`A saved variable is already named ${secret.name}. Pick another secret name.`);
    secret.existingId = entry?.id;
  }
}

async function saveSecrets(target: SecretTarget, secrets: EnvSecret[]): Promise<void> {
  for (const { contents, existingId, name } of secrets) {
    await SavedValuesClient.saveSecret(target, { existingId, name, value: contents });
  }
}

function savedSecrets(secrets: EnvSecret[], scope: 'document' | 'user') {
  return secrets.length > 0 ? { savedSecrets: secrets.map((s) => savedKey('secret', scope, s.name)) } : {};
}

function describeSecret(secret: EnvSecret, scope: 'document' | 'user'): string {
  const count = envFileKeys(secret.contents).length;
  const readers = scope === 'document' ? 'people who can edit this document can use it' : 'only you can use it';
  const saved = `Save ${tildify(secret.file)} (${count} ${count === 1 ? 'variable' : 'variables'}) as the encrypted secret ${secret.name}: ${readers}`;
  return secret.existingId ? `${saved}. Replaces its saved value` : saved;
}

function summaryOf(args: SaveDocumentArgs): string[] {
  return args.summary?.trim() ? [oneLine(args.summary)] : [];
}

function oneLine(text: string): string {
  return text.replaceAll(new RegExp(HIDDEN_CHARACTERS, 'g'), '').replaceAll(/\s+/g, ' ').trim();
}

function asAdded(text: string): PreviewLine[] {
  return text.replace(/\r?\n$/, '').split(/\r?\n/).map((line) => ({ kind: 'added', text: line }));
}

/** The changed lines with two lines around them, `…` between parts of the file */
export function diffLines(before: string, after: string): PreviewLine[] {
  const { hunks } = Diff.structuredPatch('', '', before, after, '', '', { context: 2 });
  return hunks.flatMap((hunk, index) => [
    ...(index > 0 ? [{ kind: 'context' as const, text: '…' }] : []),
    ...hunk.lines
      .filter((line) => !line.startsWith('\\'))
      .map((line): PreviewLine => ({
        kind: line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'context',
        // Old text of a document: it wasn't checked for hidden characters
        text: line.slice(1).replace(/\r$/, '').replaceAll(new RegExp(HIDDEN_CHARACTERS, 'g'), ''),
      })),
  ]);
}
