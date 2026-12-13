import { PluginManager } from '../../../plugins/plugin-manager.js';
import { Router } from '../../http-app.js';

let plugins: Promise<PluginManager> | null = null;

/** The plugins answering suggestions, started on the first request and kept for the life of the connection. */
async function suggestionPlugins(): Promise<PluginManager> {
  plugins ??= (async () => {
    const manager = new PluginManager();
    await manager.initialize(null);
    return manager;
  })().catch((error) => {
    plugins = null; // Try again on the next request
    throw error;
  });

  return plugins;
}

/**
 * Suggestions from this machine for the dashboard's editor (versions installed, folders and files under a path, the
 * other values of the resource being edited). Only names are returned, never file contents.
 */
export function suggestHandler(): Router {
  const router = new Router();

  router.post('/', async (req, res) => {
    const { type, parameter, query, parameters } = req.body ?? {};
    if (typeof type !== 'string' || typeof parameter !== 'string') {
      return res.status(400).json({ error: 'type and parameter are required' });
    }

    const manager = await suggestionPlugins();
    const suggestions = await manager.suggest(
      type,
      parameter,
      typeof query === 'string' ? query : '',
      parameters && typeof parameters === 'object' ? parameters : {},
    );
    return res.status(200).json({ suggestions });
  });

  return router;
}
