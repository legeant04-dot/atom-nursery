/**
 * tools/test_parent_scope.js — a family reads its own children and nothing else (2026-11-28).
 *   node tools/test_parent_scope.js
 *
 * The eve of the move, `route_sweep_real.js --parent-scope` showed a signed-in parent could read other
 * families' children through 14 staff routes, plus injuryReport (by id) and paymentSlips (no studentId).
 * Code.gs applyIdentity_ now refuses them for a Parent session — the one door Apps Script and the fast
 * host both run (server/gate.js loads Code.gs). This pins:
 *   1. the gate refuses every PARENT_REFUSED_ route for a parent, and paymentSlips without a studentId
 *   2. the same routes still pass the gate for staff (nothing taken from the teachers)
 *   3. no parent screen in webapp/app.js calls a refused route — refusing one would break that screen
 * The real-data check is `ATOM_PG_ENV=atom-prod.env node tools/route_sweep_real.js --from-db --tenant atom --parent-scope`.
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m); } };

const code = fs.readFileSync(path.join(ROOT, 'src', 'Code.gs'), 'utf8').replace(/\r/g, '');
const block = (/var PARENT_REFUSED_ = \{([\s\S]*?)\};/.exec(code) || [])[1] || '';
const REFUSED = [...block.matchAll(/(\w+)\s*:\s*1/g)].map(m => m[1]);
ok(REFUSED.length >= 15, 'PARENT_REFUSED_ lists the routes found 28/11 (' + REFUSED.length + ')');
['classList', 'journalStatus', 'studentAlerts', 'injuryReport', 'injuryReports', 'insuranceList', 'studentOtList', 'dashboard']
  .forEach(a => ok(REFUSED.includes(a), a + ' is refused to parents'));

/* 1 + 2 — through the real gate the fast host runs */
const gate = require(path.join(ROOT, 'server', 'gate.js'));
const M = { config: {}, students: [], parents: [], userLinks: [], staff: [{ StaffID: 'STF-T', Role: 'Teacher', Status: 'Active' }] };
const parent = { role: 'Parent', uid: 'U-test-parent', linkedId: 'PAR-1' };
const teacher = { role: 'Teacher', uid: 'U-test-teacher', linkedId: 'STF-T' };
const codeOf = (fn) => { try { fn(); return 'passed'; } catch (e) { return (e && (e.apiCode || e.code)) || String(e && e.message || e); } };
for (const a of REFUSED) ok(codeOf(() => gate.identity(a, {}, parent, M)) === 'NO_PERMISSION', 'gate refuses parent → ' + a);
ok(codeOf(() => gate.identity('paymentSlips', {}, parent, M)) === 'BAD_INPUT', 'paymentSlips without studentId refused for a parent');
ok(codeOf(() => gate.identity('parentHome', {}, parent, M)) === 'passed', 'parentHome still passes for a parent');
for (const a of ['classList', 'journalStatus', 'studentAlerts', 'injuryReports'])
  ok(codeOf(() => gate.identity(a, {}, teacher, M)) !== 'NO_PERMISSION', 'teacher still reaches ' + a);

/* 2b — the staff/holiday writes found by --write-scope the same night: admin only, for parents AND teachers.
 * saveStaff from a parent created a staff row (Role of their choosing); from a teacher it rewrote their own. */
for (const a of ['saveStaff', 'deleteStaff', 'addHoliday', 'editHoliday', 'removeHoliday']) {
  ok(codeOf(() => gate.identity(a, { data: { Role: 'Admin' } }, parent, M)) === 'NO_PERMISSION', 'parent refused → ' + a);
  ok(codeOf(() => gate.identity(a, { data: { Role: 'Admin' } }, teacher, M)) === 'NO_PERMISSION', 'teacher refused → ' + a);
}
ok(codeOf(() => gate.identity('saveStaffSelf', {}, teacher, M)) !== 'NO_PERMISSION', 'a teacher still saves their own profile (saveStaffSelf)');

/* 3 — no parent screen calls a refused route */
const app = fs.readFileSync(path.join(ROOT, 'webapp', 'app.js'), 'utf8').replace(/\r/g, '').split('\n');
let owner = '?';
const owners = app.map(l => { const m = /^\s{2}(?:window\.(\w+)\s*=|SCREENS\.(\w+)\.(\w+)\s*=)/.exec(l); if (m) owner = m[1] || (m[2] + '.' + m[3]); return owner; });
const parentCalls = [];
app.forEach((l, i) => { if (/^P_|^Parent\./.test(owners[i])) REFUSED.forEach(a => { if (l.includes("api('" + a + "'")) parentCalls.push(owners[i] + '→' + a); }); });
ok(!parentCalls.length, 'no parent screen calls a refused route' + (parentCalls.length ? ' — ' + parentCalls.join(', ') : ''));

console.log((fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
