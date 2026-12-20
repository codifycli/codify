import { ProjectConfig as SchemaProjectConfig } from '@codifycli/schemas';

import { ConfigBlock, ConfigType } from './config.js';

/** Project JSON supported format
 * {
 *   "type": "project",
 *   "name?": "optional-name"
 *   "plugins?": {
 *     "plguin1": "^10.6.2", // From registry
 *     "https://www.github.com/project": "^10.3.2", // url
 *   },
 *   "windows?": { "distro?": "Ubuntu-24.04" }
 * }
 */

export class ProjectConfig implements ConfigBlock {
  configClass = ConfigType.PROJECT;
  type = ConfigType.PROJECT;

  version?: string;
  plugins?: Record<string, string>;
  description?: string;
  // Windows only: the WSL distro that WSL resources go to (`windows.distro`). Picked by a later step when not set.
  windows?: { distro?: string };

  constructor(config: SchemaProjectConfig) {
    this.version = config.version;
    this.description = config.description;
    this.plugins = config.plugins;
    this.windows = config.windows;
  }
}
