/**
 * tools/test_fast_money_switch.js — the money switch on the fast host (v536, 2026-12-18)
 *   node tools/test_fast_money_switch.js
 *
 * v536 sends the admin's W4 money writes to the host (webapp/api.js FAST_MONEY_WRITES). If anything about
 * money there looks wrong, `MONEY_FAST_OFF=1` on the Cloud Run service must send every one of them back to
 * Apps Script with no release of the app — so this holds:
 *   1  with the switch on, a money call (alone or anywhere in a batch) answers NOT_ON_FAST_HOST — the code the
 *      app forwards to Apps Script (FAST_FORWARD) — BEFORE a database connection is even taken
 *   2  everything else still runs on the host
 *   3  the host's money list is exactly the app's FAST_MONEY_WRITES (one list cannot drift from the other)
 */
'use strict';
const path = require('path');
const fs = require('fs');
let pass = 0, fail = 0;
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
function eq(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want), k = g === w;
  console.log((k ? '  ok   ' : '  FAIL ') + label + (k ? '' : '\n         got=' + g.slice(0, 400) + '\n        want=' + w.slice(0, 400)));
  k ? pass++ : fail++;
}

const ROOT = path.join(__dirname, '..');
const SECRET = 'money-switch-' + 'x'.repeat(24);
process.env.SESSION_SECRET = SECRET;
process.env.TENANT_ID = '00000000-0000-4000-8000-0000000000ab';
process.env.MONEY_FAST_OFF = '1';

let acquired = 0;
const fakeClient = { query: async () => ({ rows: [] }), end: async () => {} };
const libPath = require.resolve(path.join(ROOT, 'tools', 'pg_lib.js'));
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true,
  exports: { acquire: async () => { acquired++; return { client: fakeClient, release() {} }; } } };
const PG = require(path.join(ROOT, 'tools', 'pg_engine.js'));
PG.persist = async () => ({});
PG.hydrateConfig = async () => ({ Departments: ['Nursery 1'] });
PG.hydrateDerived = async () => () => [];
PG.hydrateFast = async (client, tenant, keys) => {
  const M = {}; keys.forEach(k => { M[k] = []; });
  M.staff = [{ StaffID: 'STF-001', NameTH: 'แอดมิน', Role: 'Admin', Status: 'ACTIVE', StartDate: '2025-01-01' }];
  return { M, snapshot: {}, vers: null };
};

const host = require(path.join(ROOT, 'server', 'host.js'));
const { sign_ } = require(path.join(ROOT, 'server', 'session.js'));
const NOW = Date.now();
const b64 = Buffer.from(JSON.stringify({ uid: 'U-A', role: 'Admin', linkedId: 'STF-001', iat: NOW, exp: NOW + 3600e3 })).toString('base64');
const TOKEN = b64 + '.' + sign_(b64, SECRET);
async function call(action, payload) {
  let out = ''; acquired = 0;
  const res = { setHeader() {}, writeHead() {}, end(s) { out = s; } };
  await host.handle({}, res, JSON.stringify({ token: TOKEN, action, payload: payload || {} }));
  return JSON.parse(out);
}
const code = r => r && r.error && r.error.code;

(async () => {
  console.log('\n1) 🔴 MONEY_FAST_OFF=1: money → NOT_ON_FAST_HOST before the database');
  for (const a of ['confirmSlip', 'recordCashPayment', 'computePayroll', 'adminAddOT', 'deleteBill', 'cancelLeave']) {
    const r = await call(a, { x: 1 });
    ok_(a + ' → NOT_ON_FAST_HOST · no connection taken', code(r) === 'NOT_ON_FAST_HOST' && acquired === 0);
  }
  const b = await call('batch', { calls: [{ action: 'classList', payload: {} }, { action: 'confirmSlip', payload: {} }] });
  ok_('a batch with one money call → the whole batch to Apps Script · no connection', code(b) === 'NOT_ON_FAST_HOST' && acquired === 0);

  console.log('\n2) everything else still runs here');
  const r2 = await call('classList', {});
  ok_('classList → runs (a connection is taken)', acquired === 1 && code(r2) !== 'NOT_ON_FAST_HOST');

  console.log('\n3) 🔴 one money list, not two');
  const API = fs.readFileSync(path.join(ROOT, 'webapp', 'api.js'), 'utf8');
  const i = API.indexOf('const FAST_MONEY_WRITES = {');
  const body = API.slice(i, API.indexOf('};', i));
  const FM = [...body.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').matchAll(/([a-zA-Z][a-zA-Z0-9]*): 1/g)].map(m => m[1]);
  ok_('read FAST_MONEY_WRITES (' + FM.length + ')', FM.length >= 30);
  eq('host MONEY_W4 = app FAST_MONEY_WRITES', [...host.MONEY_W4].sort(), FM.slice().sort());
  const hostSrc = fs.readFileSync(path.join(ROOT, 'server', 'host.js'), 'utf8');
  ok_('the switch is read from the environment, default off', /const MONEY_FAST_OFF = process\.env\.MONEY_FAST_OFF === '1';/.test(hostSrc));
  ok_('...and checked before the database is acquired',
    hostSrc.indexOf('if (MONEY_FAST_OFF && calls.some(') > 0 && hostSrc.indexOf('if (MONEY_FAST_OFF && calls.some(') < hostSrc.indexOf('held = await acquire()') );

  console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed\n');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL crashed: ' + (e && e.stack || e)); console.log('\nFAILED ' + pass + ' passed, ' + (fail + 1) + ' failed\n'); process.exit(1); });
