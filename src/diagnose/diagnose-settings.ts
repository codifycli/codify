import { Settings } from '../settings/settings.js';

/**
 * Whether to offer AI diagnoses after a failed apply: the "Offer AI diagnosis" setting (`codify settings`), which
 * "No, don't ask again" turns off. `CODIFY_DISABLE_DIAGNOSE=1` turns it off too. ~/.codify/diagnose.json, where it was
 * stored before, is still read until the setting is saved.
 */
export const DiagnoseSettings = {
  async isDisabled(): Promise<boolean> {
    if (process.env.CODIFY_DISABLE_DIAGNOSE === '1') return true;
    return Settings.get('ai-diagnosis') === 'off';
  },

  async disable(): Promise<void> {
    Settings.set('ai-diagnosis', 'off');
  },
};
