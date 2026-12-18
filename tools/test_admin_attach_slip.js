/* tools/test_admin_attach_slip.js — 📎 the admin attaches a family's slip (ผอ. 18/12/26)
 *   node tools/test_admin_attach_slip.js
 *
 * "ต้องให้ SlipOK ตรวจอีกทีเพื่อความถูกต้องด้วยนะ ไม่ว่าใครจะเป็นคนแนบสลิป". Runs the REAL src/PaySlips.gs in the
 * Apps Script harness with SlipOK stubbed, and pins the decisions the ผอ. took:
 *   SlipOK YES → paid at once, dated the transfer day · anything else → SUBMITTED, never paid
 *   one child per slip · an item holding another waiting slip is refused · the same file twice is one payment
 *   the reuse guard still refuses a slip that paid something else · only an admin can call it. */
'use strict';
const path = require('path'), fs = require('fs');
let pass = 0, fail = 0;
const ok_ = (n, c) => { console.log((c ? '  ok   ' : '  FAIL ') + n); c ? pass++ : fail++; };
const G = require('./gas_test_harness.js')(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Triggers', 'Leave', 'Notify', 'Parent', 'Staff',
  'GasEngine', 'Engine', 'Payroll', 'Day6', 'OtStaff', 'OT', 'PaySlips', 'Password', 'BillRun', 'Certificate', 'Dspm', 'DspmAdmin', 'Journal', 'Announce', 'Demo']);
const SHEETS = ['SCHOOL_CONFIG', 'STUDENTS', 'BILLING', 'OT_DAILY', 'STUDENT_CHARGES', 'PAYMENT_SLIPS', 'ADMIN_INBOX', 'AUDIT_LOG'];
const kid = (id) => ({ StudentID: id, Name: 'ด.ช. ' + id, Nickname: id, Class: 'N1', Plan: 'P1', Status: 'ACTIVE', EnrollDate: '2026-06-01' });
const bill = (sid, m) => ({ BillingID: 'BL-' + m + '-' + sid, StudentID: sid, Month: m, Amount: 6900, Status: 'UNPAID', SlipAmount: 0, DueDate: m + '-05' });
const FIX = {
  SCHOOL_CONFIG: [['Timezone', 'Asia/Bangkok'], ['NotifyAdminApproval', 'app']],
  STUDENTS: [kid('S01'), kid('S02'), kid('S03')],
  BILLING: [bill('S01', '2026-12'), bill('S02', '2026-12'), bill('S03', '2026-12'), bill('S03', '2027-01'), bill('S01', '2027-01'), bill('S02', '2027-01')],
  OT_DAILY: [{ OTID: 'OT-1', Date: '2026-12-10', StudentID: 'S01', Amount: 100, Status: 'UNPAID' }],
  STUDENT_CHARGES: [], ADMIN_INBOX: [], AUDIT_LOG: [],
  PAYMENT_SLIPS: [{ SlipID: 'SL-W', RefKind: 'bill', RefID: 'BL-2027-01-S03', StudentID: 'S03', Amount: 6900, Status: 'SUBMITTED', Verified: '', FileHash: 'other' }]
};
G.g.__FIX = JSON.stringify(FIX); G.g.__SHEETS = JSON.stringify(SHEETS);
G.run(function () {
  _configCache = null; setupAll(); _configCache = null;
  var F = JSON.parse(__FIX), main = getMainSpreadsheet_();
  JSON.parse(__SHEETS).forEach(function (n) {
    var sh = main.getSheetByName(n) || sheet_(main, n);
    if (sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1);
    if (n === 'BILLING') ensureColumns_(sh, ['IssuedDate', 'ReceiptDate']);
    if (n === 'PAYMENT_SLIPS') ensureColumns_(sh, ['SlipGroup', 'TransDate', 'TransTime', 'Sender', 'Method', 'SendBank', 'StatedDate', 'StatedTime', 'FileHash', 'SlipAmount']);
    (F[n] || []).forEach(function (r) { appendObject_(sh, n === 'SCHOOL_CONFIG' ? { Key: r[0], Value: r[1] } : r); });
  });
  // SlipOK and Drive, stubbed: the verdict is whatever the test sets in __SLIPOK
  handleVerifySlip = function (q) { __SLIPOK_CALLS.push(Number(q.amount)); return JSON.parse(__SLIPOK); };
  paySlipToDrive_ = function () { return { url: 'https://drive.example/x', fileId: 'F' }; };
  _configCache = null; return '';
});
G.g.__SLIPOK_CALLS = [];
const IMG = n => 'data:image/jpeg;base64,' + Buffer.from('slip-image-' + n).toString('base64');
const call = (p, verdict) => {
  G.g.__SLIPOK = JSON.stringify(verdict || {}); G.g.__P = JSON.stringify(p);
  return JSON.parse(G.run(function () {
    try { return JSON.stringify({ ok: true, r: handleAdminAttachSlip(JSON.parse(__P)) }); }
    catch (e) { return JSON.stringify({ ok: false, code: e.apiCode || e.message, msg: e.message }); }
  }));
};
const rows = n => JSON.parse(G.run(function () { return JSON.stringify(readObjects_(sheet_(getMainSpreadsheet_(), __N)).map(function (r) {
  var o = {}; for (var k in r) o[k] = (Object.prototype.toString.call(r[k]) === '[object Date]') ? Utilities.formatDate(r[k], 'Asia/Bangkok', 'yyyy-MM-dd') : r[k]; return o; })); }.toString().replace('__N', JSON.stringify(n)) && function () {
  return JSON.stringify(readObjects_(sheet_(getMainSpreadsheet_(), __N)).map(function (r) { var o = {}; for (var k in r) o[k] = (Object.prototype.toString.call(r[k]) === '[object Date]') ? Utilities.formatDate(r[k], 'Asia/Bangkok', 'yyyy-MM-dd') : r[k]; return o; })); }));
const sheet = n => { G.g.__N = n; return rows(n); };
const YES = amt => ({ available: true, ok: true, ref: 'REF-' + amt + '-' + Math.random().toString(36).slice(2, 7), amount: amt, transDate: '2026-12-15', transTime: '09:30', receiver: { name: 'โรงเรียน' } });

console.log('1) SlipOK YES → paid at once, dated the transfer');
let r = call({ items: [{ kind: 'bill', id: 'BL-2026-12-S01' }, { kind: 'ot', id: 'OT-1' }], slipData: IMG(1), staffId: 'ADM' }, YES(7000));
ok_('accepted', r.ok && r.r.paid === true && r.r.verified === 'YES');
ok_('SlipOK asked ONCE, for the total of the ticked items (6,900 + 100)', JSON.stringify(G.g.__SLIPOK_CALLS) === '[7000]');
let b = sheet('BILLING').find(x => x.BillingID === 'BL-2026-12-S01'), o = sheet('OT_DAILY').find(x => x.OTID === 'OT-1');
ok_('the bill is PAID', b.Status === 'PAID');
ok_('...dated the day the money moved (from the slip), not today', String(b.PaidDate).slice(0, 10) === '2026-12-15');
ok_('the OT is PAID too', o.Status === 'PAID');
let sl = sheet('PAYMENT_SLIPS').filter(x => x.RefID === 'BL-2026-12-S01' || x.RefID === 'OT-1');
ok_('two slip rows, both CONFIRMED, one group, the image kept', sl.length === 2 && sl.every(x => x.Status === 'CONFIRMED' && x.SlipGroup && x.Url));
ok_('the admins\' bell was NOT rung about the admin\'s own attach', sheet('ADMIN_INBOX').length === 0);
ok_('an audit row names it', sheet('AUDIT_LOG').some(x => String(x.Action) === 'ADMIN_SLIP' && /PAID/.test(String(x.Details || x.Detail || JSON.stringify(x)))));

console.log('\n2) SlipOK objects / cannot look → waits, never paid');
G.g.__SLIPOK_CALLS = [];
r = call({ items: [{ kind: 'bill', id: 'BL-2026-12-S02' }], slipData: IMG(2), staffId: 'ADM' }, { available: true, ok: false, code: 1013, ref: 'REF-X2', amount: 5000 });
b = sheet('BILLING').find(x => x.BillingID === 'BL-2026-12-S02');
ok_('1013 amount differs → not paid, SlipOK\'s reason returned', r.ok && r.r.paid === false && r.r.verified === 'NO:1013');
ok_('...the bill waits (PENDING_VERIFY), the slip is SUBMITTED in the queue', b.Status === 'PENDING_VERIFY' &&
  sheet('PAYMENT_SLIPS').some(x => x.RefID === 'BL-2026-12-S02' && x.Status === 'SUBMITTED' && x.Verified === 'NO:1013'));
r = call({ items: [{ kind: 'bill', id: 'BL-2026-12-S03' }], slipData: IMG(3), staffId: 'ADM' }, { serviceError: true, code: 1003 });
ok_('SlipOK out of quota / down → not paid, waits unverified', r.ok && r.r.paid === false && r.r.verified === '' &&
  sheet('BILLING').find(x => x.BillingID === 'BL-2026-12-S03').Status === 'PENDING_VERIFY');

console.log('\n3) the guards');
r = call({ items: [{ kind: 'bill', id: 'BL-2027-01-S03' }], slipData: IMG(4), staffId: 'ADM' }, YES(6900));
ok_('an item holding ANOTHER waiting slip → HAS_PENDING_SLIP, nothing written', !r.ok && r.code === 'HAS_PENDING_SLIP' &&
  sheet('PAYMENT_SLIPS').filter(x => x.RefID === 'BL-2027-01-S03').length === 1);
r = call({ items: [{ kind: 'bill', id: 'BL-2027-01-S01' }, { kind: 'bill', id: 'BL-2027-01-S02' }], slipData: IMG(5), staffId: 'ADM' }, YES(13800));
ok_('two children on one slip → refused, nothing written', !r.ok && r.code === 'BAD_INPUT' && /คนเดียวกัน/.test(r.msg) &&
  !sheet('PAYMENT_SLIPS').some(x => /^BL-2027-01-S0[12]$/.test(x.RefID)));
r = call({ items: [{ kind: 'bill', id: 'BL-2027-01-S01' }], slipData: IMG(1), staffId: 'ADM' }, YES(6900));
ok_('the file that already paid December, offered for January → SLIP_ALREADY_USED', !r.ok && r.code === 'SLIP_ALREADY_USED' &&
  !sheet('PAYMENT_SLIPS').some(x => x.RefID === 'BL-2027-01-S01'));
r = call({ items: [{ kind: 'bill', id: 'BL-2026-12-S02' }], slipData: IMG(2), staffId: 'ADM' }, { available: true, ok: false, code: 1013, ref: 'REF-X2', amount: 5000 });
ok_('the same file for the same item again → one payment, not two', r.ok && r.r.alreadySubmitted === true &&
  sheet('PAYMENT_SLIPS').filter(x => x.RefID === 'BL-2026-12-S02').length === 1);
r = call({ items: [{ kind: 'bill', id: 'BL-2026-12-S01' }], slipData: IMG(1), staffId: 'ADM' }, YES(6900));
ok_('paid item → ALREADY_PAID, SlipOK not asked again', !r.ok && r.code === 'ALREADY_PAID');
r = call({ items: [{ kind: 'bill', id: 'BL-2026-12-S01' }], staffId: 'ADM' }, YES(6900));
ok_('no image → BAD_INPUT', !r.ok && r.code === 'BAD_INPUT');
r = call({ items: [{ kind: 'prepay', id: 'PP-1' }], slipData: IMG(9), staffId: 'ADM' }, YES(1));
ok_('kind outside bill / ot / charge → BAD_INPUT', !r.ok && r.code === 'BAD_INPUT');

console.log('\n4) wiring — admin only, and on every list a write must be on');
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const code = R('src/Code.gs'), api = R('webapp/api.js'), app = R('webapp/app.js'), eng = R('webapp/engine.js');
ok_('a real route', /adminAttachSlip: function \(p\) \{ return handleAdminAttachSlip\(p\); \}/.test(code));
ok_('ADMIN_ONLY', /var ADMIN_ONLY = \{[\s\S]{0,600}adminAttachSlip: 1/.test(code));
ok_('a money action for the PIN', /PIN_MONEY_ACTIONS_ = \{[\s\S]{0,300}adminAttachSlip: 1/.test(code));
ok_('a mutating write (write lock, cache)', /\n  adminAttachSlip: 1,\s+\/\/ 📎 writes slip rows/.test(code));
ok_('the app clears the money caches after it', /'recordCashPayment', 'adminAttachSlip'/.test(api));
ok_('the busy overlay covers it', /\^adminAttach\//.test(app) || /\|\^adminAttach/.test(app));
ok_('NOT on the fast host', !/adminAttachSlip/.test(R('server/routes.js')) && !/adminAttachSlip: 1/.test(api.slice(api.indexOf('const FAST_ACTIONS'), api.indexOf('const FAST_ACTIONS') + 8000)));
ok_('the admin and the family are shown one rule for what is owed', /function payableRows\(pv, chs, ot\)/.test(app) &&
  /const rows=payableRows\(pv,chs,ot\);/.test(app) && /payableRows\(pv\|\|\[\],chs\|\|\[\],otLive\)/.test(app));
ok_('the demo never shows an unchecked slip as paid', /adminAttachSlip: p =>[\s\S]{0,1600}paid:false/.test(eng));

console.log('\n' + (fail ? '❌ ' + fail + ' failed, ' : '✅ ') + pass + ' passed');
process.exit(fail ? 1 : 0);
