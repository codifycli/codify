import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

interface Settings {
  /** The user picked "Don't ask again" */
  disabled?: boolean;
}

export function diagnoseSettingsPath(): string {
  return path.join(os.homedir(), '.codify', 'diagnose.json');
}

/** Whether to offer AI diagnoses after a failed apply. `CODIFY_DISABLE_DIAGNOSE=1` and "Don't ask again" turn it off. */
export const DiagnoseSettings = {
  async isDisabled(): Promise<boolean> {
    if (process.env.CODIFY_DISABLE_DIAGNOSE === '1') return true;
    return (await read()).disabled === true;
  },

  async disable(): Promise<void> {
    const file = diagnoseSettingsPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ ...(await read()), disabled: true }, null, 2));
  },
};

async function read(): Promise<Settings> {
  try {
    const parsed = JSON.parse(await fs.readFile(diagnoseSettingsPath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed as Settings : {};
  } catch {
    return {};
  }
}
