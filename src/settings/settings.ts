import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The user's settings (`codify settings`), stored in ~/.codify/settings.json. A flag decides for one run, then an
 * environment variable (`overriddenBy`), then this file, then the default.
 *
 * Every value is a string from the setting's options (on/off for switches), so the page, `codify settings set` and the
 * file all use the same words.
 */

export type SettingsSection = 'Apply' | 'Output' | 'Privacy' | 'Security' | 'Updates';

export interface SettingOption {
  description?: string;
  label: string;
  value: string;
}

export interface SettingDefinition {
  default: string;
  description: string;
  /** The key used by `codify settings get/set` and in settings.json */
  key: string;
  label: string;
  options: SettingOption[];
  /** The environment variable that decides this setting right now, if one does */
  overriddenBy?: () => string | undefined;
  /** The value an override forces */
  overrideValue?: string;
  section: SettingsSection;
}

export const SECTIONS: SettingsSection[] = ['Security', 'Output', 'Privacy', 'Updates', 'Apply'];

const ON_OFF: SettingOption[] = [{ label: 'On', value: 'on' }, { label: 'Off', value: 'off' }];

function isSet(name: string): boolean {
  return ['1', 'true', 'yes'].includes((process.env[name] ?? '').toLowerCase());
}

function firstSet(...names: string[]): string | undefined {
  return names.find((name) => isSet(name));
}

export const SETTINGS = [
  {
    default: 'once',
    description: 'When Codify asks for your password before a command that runs as root. --secure asks every time for one run.',
    key: 'sudo-password',
    label: 'Sudo password',
    options: [
      { description: 'Ask the first time, then reuse it until the run ends', label: 'Ask once per run', value: 'once' },
      { description: 'Ask before every command that runs as root', label: 'Ask every time', value: 'every-time' },
    ],
    section: 'Security',
  },
  {
    default: 'remember',
    description: 'Template commands and saved secrets need your approval before they are used.',
    key: 'approvals',
    label: 'Approvals',
    options: [
      { description: 'Ask once, then again only when the commands or secrets change', label: 'Remember', value: 'remember' },
      { description: 'Ask on every run', label: 'Ask every time', value: 'ask' },
    ],
    section: 'Security',
  },
  {
    default: 'sudo',
    description: 'What stays on screen after a resource runs its commands. The live preview shows in every option but Verbose. --verbose shows everything for one run.',
    key: 'command-output',
    label: 'Command output',
    options: [
      { description: 'Nothing stays once a resource is done, not even commands run as root', label: 'Preview only', value: 'preview' },
      { description: 'Lists every command run as root', label: 'Sudo only', value: 'sudo' },
      { description: 'One "Running command" line each', label: 'Commands', value: 'commands' },
      { description: 'All output, like --verbose', label: 'Verbose', value: 'verbose' },
    ],
    section: 'Output',
  },
  {
    default: 'auto',
    description: 'The colors of highlighted commands. Auto reads the terminal\'s background when it says what it is.',
    key: 'theme',
    label: 'Theme',
    options: [
      { label: 'Auto', value: 'auto' },
      { label: 'Dark', value: 'dark' },
      { label: 'Light', value: 'light' },
    ],
    overriddenBy: () => (['dark', 'light'].includes(process.env.CODIFY_THEME?.toLowerCase() ?? '') ? 'CODIFY_THEME' : undefined),
    section: 'Output',
  },
  {
    default: 'on',
    description: 'Anonymous stats on which commands run and whether they succeed. Never your configs, file paths or values.',
    key: 'usage-stats',
    label: 'Usage stats',
    options: ON_OFF,
    overriddenBy: () => firstSet('DO_NOT_TRACK', 'CODIFY_TELEMETRY_DISABLED'),
    overrideValue: 'off',
    section: 'Privacy',
  },
  {
    default: 'on',
    description: 'Tells the marketplace whether the templates you apply succeed. It feeds their success rates and reviews.',
    key: 'template-stats',
    label: 'Template stats',
    options: ON_OFF,
    overriddenBy: () => firstSet('DO_NOT_TRACK', 'CODIFY_DISABLE_TEMPLATE_STATS'),
    overrideValue: 'off',
    section: 'Privacy',
  },
  {
    default: 'on',
    description: 'After an apply fails, offer to send the errors to the Codify agent for a diagnosis. Nothing is sent unless you say yes.',
    key: 'ai-diagnosis',
    label: 'Offer AI diagnosis',
    options: ON_OFF,
    overriddenBy: () => (process.env.CODIFY_DISABLE_DIAGNOSE === '1' ? 'CODIFY_DISABLE_DIAGNOSE' : undefined),
    overrideValue: 'off',
    section: 'Privacy',
  },
  {
    default: 'on',
    description: 'Download new versions of Codify in the background.',
    key: 'auto-update',
    label: 'Automatic updates',
    options: ON_OFF,
    overriddenBy: () => firstSet('CODIFY_DISABLE_AUTOUPDATE'),
    overrideValue: 'off',
    section: 'Updates',
  },
  {
    default: 'on',
    description: 'Say when a new version is out, at most once a day.',
    key: 'update-notice',
    label: 'Update notice',
    options: ON_OFF,
    overriddenBy: () => firstSet('CODIFY_DISABLE_UPDATE_NOTIFIER'),
    overrideValue: 'off',
    section: 'Updates',
  },
  {
    default: 'stable',
    description: 'Which releases Codify updates to. Beta versions also use the beta plugins. Run codify update to switch now.',
    key: 'channel',
    label: 'Channel',
    options: [
      { label: 'Stable', value: 'stable' },
      { description: 'New features first, may have rough edges', label: 'Beta', value: 'beta' },
    ],
    section: 'Updates',
  },
  {
    default: 'on',
    description: 'Keep the computer from sleeping while an apply or a destroy runs. --allow-sleep turns it off for one run.',
    key: 'keep-awake',
    label: 'Keep awake',
    options: ON_OFF,
    section: 'Apply',
  },
  {
    default: '3d',
    description: 'Offer your last answers to a setup\'s questions as the defaults the next time it asks.',
    key: 'remember-answers',
    label: 'Remember answers',
    options: [
      { label: 'Off', value: 'off' },
      { label: '1 day', value: '1d' },
      { label: '3 days', value: '3d' },
      { label: '7 days', value: '7d' },
    ],
    section: 'Apply',
  },
] as const satisfies readonly SettingDefinition[];

export type SettingKey = typeof SETTINGS[number]['key'];
export type SettingValue<K extends SettingKey> = Extract<typeof SETTINGS[number], { key: K }>['options'][number]['value'];

type Stored = Partial<Record<string, string>>;

/** Settings that used to have their own files, read until the setting is changed */
const LEGACY: Partial<Record<SettingKey, { file: string; value: (parsed: Record<string, unknown>) => string | undefined }>> = {
  'ai-diagnosis': { file: 'diagnose.json', value: (parsed) => (parsed.disabled === true ? 'off' : undefined) },
  'usage-stats': { file: 'telemetry.json', value: (parsed) => (parsed.disabled === true ? 'off' : undefined) },
};

let filePathOverride: string | undefined;
let cache: { filePath: string; stored: Stored } | undefined;

function codifyDir(): string {
  return path.join(os.homedir(), '.codify');
}

function readJson(filePath: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export const Settings = {
  definitions: SETTINGS as readonly SettingDefinition[],

  /** Where the settings are stored. Tests use their own file; under Vitest without one, every setting is its default. */
  filePath(): string | undefined {
    if (filePathOverride) return filePathOverride;
    if (process.env.VITEST) return undefined;
    return path.join(codifyDir(), 'settings.json');
  },

  /** For tests: read and write this file instead (undefined goes back to the default) */
  useFile(filePath: string | undefined): void {
    filePathOverride = filePath;
    cache = undefined;
  },

  definition(key: string): SettingDefinition | undefined {
    return Settings.definitions.find((d) => d.key === key);
  },

  /** The saved value (or the default), without environment overrides: the callers check those as before */
  get<K extends SettingKey>(key: K): SettingValue<K> {
    const definition = Settings.definition(key)!;
    const stored = read()[key];
    if (stored !== undefined && definition.options.some((o) => o.value === stored)) {
      return stored as SettingValue<K>;
    }

    const legacy = readLegacy(key);
    return (legacy ?? definition.default) as SettingValue<K>;
  },

  /** Whether the user saved a value (else the default, or an older file, applies) */
  isSaved(key: SettingKey): boolean {
    return read()[key] !== undefined;
  },

  /** The value in effect, overrides included: what the settings page shows */
  effective(key: SettingKey): { overriddenBy?: string; value: string } {
    const definition = Settings.definition(key)!;
    const overriddenBy = definition.overriddenBy?.();
    if (overriddenBy) {
      return { overriddenBy, value: definition.overrideValue ?? Settings.get(key) };
    }

    return { value: Settings.get(key) };
  },

  /** Saves a value. Throws with the allowed values when the key or the value is unknown. */
  set(key: string, value: string): void {
    const definition = Settings.definition(key);
    if (!definition) {
      throw new Error(`Unknown setting "${key}". Settings: ${Settings.definitions.map((d) => d.key).join(', ')}`);
    }

    const normalized = value.toLowerCase();
    if (!definition.options.some((o) => o.value === normalized)) {
      throw new Error(`${key} must be one of: ${definition.options.map((o) => o.value).join(', ')}`);
    }

    // Under Vitest without a file of their own, tests never save settings
    const filePath = Settings.filePath();
    if (!filePath) return;

    const stored = { ...read(), [key]: normalized };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(stored, null, 2) + '\n', 'utf8');
    cache = { filePath, stored };
  },

  label(key: SettingKey, value: string): string {
    return Settings.definition(key)?.options.find((o) => o.value === value)?.label ?? value;
  },
};

function read(): Stored {
  const filePath = Settings.filePath() ?? '';
  if (cache?.filePath === filePath) return cache.stored;

  const parsed = filePath ? readJson(filePath) : undefined;
  const stored: Stored = {};
  for (const [key, value] of Object.entries(parsed ?? {})) {
    if (typeof value === 'string') stored[key] = value;
  }

  cache = { filePath, stored };
  return stored;
}

function readLegacy(key: SettingKey): string | undefined {
  const legacy = LEGACY[key];
  if (!legacy || !Settings.filePath() || filePathOverride) return undefined;
  const parsed = readJson(path.join(codifyDir(), legacy.file));
  return parsed ? legacy.value(parsed) : undefined;
}
