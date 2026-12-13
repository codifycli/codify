import { Router } from '../http-app.js';

import { applyHandler } from './handlers/apply-handler.js';
import { destroyHandler } from './handlers/destroy-handler.js';
import { importHandler } from './handlers/import-handler.js';
import defaultHandler from './handlers/index.js';
import { initHandler } from './handlers/init-handler.js';
import { planHandler } from './handlers/plan-handler.js';
import { refreshHandler } from './handlers/refresh-handler.js';
import { resizeHandler } from './handlers/resize-handler.js';
import { suggestHandler } from './handlers/suggest-handler.js';
import { terminalHandler } from './handlers/terminal-handler.js';
import { testHandler } from './handlers/test-handler.js';

const router = new Router();

router.use('/', defaultHandler);
router.use('/apply', applyHandler());
router.use('/destroy', destroyHandler());
router.use('/plan', planHandler())
router.use('/import', importHandler());
router.use('/refresh', refreshHandler());
router.use('/resize', resizeHandler());
router.use('/suggest', suggestHandler());
router.use('/terminal', terminalHandler());
router.use('/init', initHandler());
router.use('/test', testHandler());


export default router;
