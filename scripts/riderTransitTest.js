/**
 * Rider Transit cash receipt verification.
 *
 * This workflow records physical cash custody; it must never imply that the
 * platform transferred cash into a merchant wallet.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0;
let fail = 0;
function log(name, ok) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}`); }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const routes = read('routes/posRoutes.js');
const ui = read('src/pages/SellerPOS.jsx');
const analytics = read('src/pages/SellerAnalytics.jsx');
const routeStart = routes.indexOf("router.post('/riders/:id/reconcile'");
const routeEnd = routes.indexOf('/* ------------------------------ Recent POS sales', routeStart);
const reconcile = routes.slice(routeStart, routeEnd);
const handlerStart = ui.indexOf('async function confirmCashReceived');
const handlerEnd = ui.indexOf('\n  return (', handlerStart);
const confirmHandler = ui.slice(handlerStart, handlerEnd);
const executableRoute = reconcile.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '');

console.log('\nDiDwa Rider Transit cash receipt workflow\n');

log('the API requires explicit cash-received confirmation',
  /confirmCashReceived !== true/.test(reconcile)
    && /res\.status\(400\)/.test(reconcile));
log('the UI asks for confirmation before calling the API',
  /window\.confirm\(/.test(confirmHandler)
    && /if \(!confirmed\) return/.test(confirmHandler)
    && confirmHandler.indexOf('window.confirm(') < confirmHandler.indexOf('api.post('));
log('the UI sends the required confirmation flag',
  /confirmCashReceived: true/.test(confirmHandler));
log('the action is labeled as confirming cash received',
  /Confirm cash received/.test(ui));
log('reconciliation marks the transit reconciled and orders delivered',
  /status = 'RECONCILED'/.test(reconcile)
    && /status = 'DELIVERED', order_status = 'DELIVERED'/.test(reconcile));
log('the API message does not claim that cash entered a wallet',
  /Confirmed receipt of GHS/.test(reconcile)
    && !/available balance|wallet/i.test(executableRoute));
log('the dashboard identifies the total as cash with riders',
  /label="Cash With Riders"/.test(analytics)
    && /Awaiting your confirmation/.test(analytics));

console.log(`\n===== RESULT: ${pass} passed, ${fail} failed =====\n`);
process.exit(fail === 0 ? 0 : 1);
