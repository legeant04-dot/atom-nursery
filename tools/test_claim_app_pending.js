/* tools/test_claim_app_pending.js — the second parent of a NEW family (13 Dec).
 * The first parent sent the application; until the school approves it the child is not in STUDENTS,
 * so claimParent answered "no student with this id" and the second parent re-checked a number that
 * was right. It must say the application is waiting — and only when one really is. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
let pass = 0, fail = 0;
const ok_ = (n, c) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n); } };
const NID = '1234567890123';

function run(apps, students) {
  const sheets = { APPLICATIONS: apps && { __rows: apps }, STUDENTS: { __rows: students || [] }, PARENTS: { __rows: [] } };
  const ctx = {
    console, cacheN: 0,
    apiError_: (code, msg) => { const e = new Error(msg); e.apiCode = code; return e; },
    CacheService: { getScriptCache: () => ({ get: () => String(ctx.cacheN), put: (k, v) => { ctx.cacheN = Number(v); }, remove() {}, removeAll() {} }) },
    getMainSpreadsheet_: () => ({ getSheetByName: n => sheets[n] || null }),
    sheet_: (ss, n) => { const s = ss.getSheetByName(n); if (!s) throw new Error('Sheet not found: ' + n); return s; },
    findObject_: (sh, fn) => sh.__rows.find(fn) || null,
    readObjects_: sh => sh.__rows.slice(),
    ensureColumns_: () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'Staff.gs'), 'utf8'), ctx);
  try { ctx.handleClaimParent({ uid: 'Uabc', nationalId: NID, verify: '0812345678' }); return { code: 'OK', ctx }; }
  catch (e) { return { code: e.apiCode || 'THROWN', msg: e.message, ctx }; }
}

console.log('claimParent — child only in APPLICATIONS');
let r = run([{ AppID: 'APP-0001', Status: 'SUBMITTED', NationalID: '1-2345-67890-12-3' }]);
ok_('open application (SUBMITTED) -> APP_PENDING', r.code === 'APP_PENDING');
ok_('message says it is waiting for the school', /รอโรงเรียนอนุมัติ/.test(r.msg || ''));
ok_('message names no child', !/APP-0001/.test(r.msg || ''));
ok_('still counted as a failed try (brute-force guard)', r.ctx.cacheN === 1);
r = run([{ AppID: 'APP-0002', Status: 'VISIT', NationalID: NID }]);
ok_('open application (VISIT) -> APP_PENDING', r.code === 'APP_PENDING');
['REJECTED', 'WITHDRAWN', 'APPROVED'].forEach(s => {
  r = run([{ AppID: 'APP-0003', Status: s, NationalID: NID }]);
  ok_(s + ' application -> NOT_FOUND as before', r.code === 'NOT_FOUND');
});
r = run([{ AppID: 'APP-0004', Status: 'SUBMITTED', NationalID: '9999999999999' }]);
ok_('another child\'s application -> NOT_FOUND', r.code === 'NOT_FOUND');
r = run(null);
ok_('no APPLICATIONS sheet at all -> NOT_FOUND, never a crash', r.code === 'NOT_FOUND');
r = run([{ AppID: 'APP-0005', Status: 'SUBMITTED', NationalID: NID }], [{ StudentID: 'STD-1', NationalID: NID }]);
ok_('child already a student -> carries on past the check (NO_RECORD here: no parent on file)', r.code === 'NO_RECORD');

console.log('\nwiring');
const eng = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'engine.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8');
const perf = fs.readFileSync(path.join(__dirname, '..', 'src', 'Perf.gs'), 'utf8');
ok_('engine mock answers the same code', /fail\('APP_PENDING'/.test(eng));
ok_('app explains APP_PENDING in Thai and English', /APP_PENDING:\s*\['ใบสมัครของบุตรหลานกำลังรอโรงเรียนอนุมัติ','Your child/.test(app));
ok_('perf report counts it as the rule working, not a fault', /APP_PENDING: 1/.test(perf));

console.log('\n' + (fail ? 'FAILED ' + fail + ' of ' + (pass + fail) : 'ALL PASS ' + pass + ' checks'));
process.exit(fail ? 1 : 0);
