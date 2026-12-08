import { canonicalJson, evaluateItemsAndOrder } from '../../src/discounts/engine/engine.js';
import { presentResult } from '../../src/discounts/engine/present.js';
import { scenario } from './engine-fixtures.js';

// Prints the canonical result of the determinism scenario; run in a separate Node process by
// discounts-engine.test.ts (AC-F13-42).
const { ctx, config } = scenario();
process.stdout.write(canonicalJson(presentResult(evaluateItemsAndOrder(ctx, config))));
