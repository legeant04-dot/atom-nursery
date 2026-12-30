/**
 * tools/test_bill_waiver.js — ยกเว้นบิล · หมายเหตุเงินเดือน · ส่วนลด OT ที่การ์ดการเงินของเด็ก (ผอ./ครูต้อม 2026-12-29)
 *   node tools/test_bill_waiver.js
 *
 * 💰 A waived month is neither forgotten nor billed: no reminder, no bill, no income, no debt — and only its TUITION.
 * 🔒 The reason, the note and the salary reminder never reach a family or a teacher.
 * The live writes (src/Staff.gs) and the fast host are held to the engine's rules: same reply, same stored rows.
 */
'use strict';
const path = require('path'), fs = require('fs');
let pass = 0, fail = 0;
const eq = (l, g, w) => { const o = JSON.stringify(g) === JSON.stringify(w); console.log((o ? '  ok   ' : '  FAIL ') + l + (o ? '' : '\n    got=' + JSON.stringify(g) + '\n   want=' + JSON.stringify(w))); o ? pass++ : fail++; };
const code = f => { try { f(); return 'ok'; } catch (e) { return e.code || e.apiCode || e.message; } };
const RealDate = Date;
const setToday = d => { const at = new RealDate(d + 'T09:00:00+07:00').getTime();
  global.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(at); } static now() { return at; } }; };
const { createAtomAPI } = require(path.join(__dirname, '..', 'webapp', 'engine.js'));
const A = { staffId: 'ADM' }, DEC = '2026-12', JAN = '2027-01';
function fresh() {
  const kid = (id, x) => Object.assign({ StudentID: id, NameTH: id, Nickname: id, Class: 'N1', Plan: 'p1', Status: 'ACTIVE', DOB: '2023-01-01', EnrollDate: '2025-01-01', ParentID: 'PAR-1' }, x || {});
  const M = { students: [kid('A'), kid('B', { DiscountAmount: 900 }), kid('C'), kid('D')],
    staff: [{ StaffID: 'ADM', Role: 'Admin', Nickname: 'ต้อม', Status: 'ACTIVE' }, { StaffID: 'T1', Role: 'Teacher', Status: 'ACTIVE' }, { StaffID: 'T2', Role: 'Teacher', Status: 'ACTIVE' }],
    payments: [{ BillingID: 'BL-2027-01-A', StudentID: 'A', Month: JAN, Amount: 6900, Status: 'UNPAID' }], studentCharges: [], paymentSlips: [], payroll: [], payrollConfig: {},
    prepayments: [{ PrepayID: 'PP1', StudentID: 'D', Months: 1, Covered: [DEC], Status: 'PAID', Amount: 6900 }],
    otDaily: [{ OTID: 'OT1', StudentID: 'B', Date: '2026-12-10', Amount: 200, FullAmount: 200, Status: 'UNPAID' }],
    parents: [{ ParentID: 'PAR-1' }], activityLog: [], userLinks: [], withdrawals: [], applications: [],
    config: { BillingDueDay: 5, Plans: [{ id: 'p1', labelTH: 'เต็มวัน', price: 6900, start: '07:00', end: '17:00' }] } };
  return { M, H: createAtomAPI(M).H };
}
const due = H => ((H.adminTodo(A).items.find(x => x.key === 'billDue') || {}).rounds || []).filter(r => r.month === DEC).reduce((a, r) => a + r.n, 0);
const row = (H, id, m) => H.billingGroups({ month: m || DEC }).groups.flatMap(g => g.students).find(s => s.studentId === id);
const fin = (H, id, m) => H.financeSummary({ month: m || DEC, staffId: 'ADM' }).students.find(s => s.studentId === id);

setToday('2026-12-29');
console.log('1) one waived month');
{ const { M, H } = fresh();
  eq('before: A, B and C are waiting (D is prepaid)', due(H), 3);
  H.setBillWaiver({ ...A, studentId: 'B', from: DEC, to: DEC, reason: 'ช่วยเหลือครอบครัว', note: 'ลับ' });
  eq('🔴 the to-do card stops counting the child', due(H), 2);
  eq('the row says who, why and how much was given up (6,900 − her 900)', [row(H, 'B').waived, row(H, 'B').waivedAmount, row(H, 'B').waiver.reason, row(H, 'B').waiver.by], [true, 6000, 'ช่วยเหลือครอบครัว', 'ต้อม']);
  eq('🔴 a single bill is refused', code(() => H.issueBill({ studentId: 'B', month: DEC })), 'BILL_WAIVED');
  const pv = H.generateMonthlyBills({ month: DEC, preview: true });
  eq('🔴 the whole-month run skips and names the child', [pv.willBill.map(x => x.studentId), pv.waived.map(x => x.studentId)], [['A', 'C'], ['B']]);
  H.generateMonthlyBills({ month: DEC }); eq('...and writes nothing for the child', M.payments.some(b => b.StudentID === 'B'), false);
  eq('the next month is billed as usual', H.generateMonthlyBills({ month: JAN, preview: true }).willBill.map(x => x.studentId), ['B', 'C', 'D']);
  const f = fin(H, 'B');
  eq('💰 no tuition income, no tuition debt — the OT is still owed', [f.waived, f.tuitionIn, f.tuitionOpen, f.otOpen, f.due], [true, 0, 0, 200, 200]);
  const s = H.financeSummary({ month: DEC, staffId: 'ADM' });
  eq('...left out of "ชำระแล้ว X จาก Y"', [s.studentsTotal, s.studentsWaived], [3, 1]);
  const kids = H.parentChildren({ parentId: 'PAR-1' });
  eq('the family is told the month is waived', kids.filter(k => k.tuitionWaived).map(k => k.StudentID), ['B']);
  eq('🔒 ...and nothing of why', /ช่วยเหลือ|ลับ/.test(JSON.stringify(kids) + JSON.stringify(H.payments({ studentId: 'B' })) + JSON.stringify(H.schoolConfig({}))), false);
  setToday('2027-01-02'); eq('next month the line is gone', H.parentChildren({ parentId: 'PAR-1' }).some(k => k.tuitionWaived), false); setToday('2026-12-29');
  eq('a prepaid month stays "prepaid"', (H.setBillWaiver({ ...A, studentId: 'D', from: DEC, to: DEC, reason: 'x' }), [row(H, 'D').prepaid, row(H, 'D').waived, fin(H, 'D').waived]), [true, false, false]); }

console.log('2) refusals and withdrawing');
{ const { H } = fresh(), W = x => code(() => H.setBillWaiver({ ...A, reason: 'r', ...x }));
  eq('🔴 a month with a bill is refused, even inside an open range', [W({ studentId: 'A', from: JAN, to: JAN }), W({ studentId: 'A', from: DEC, to: '' })], ['BILL_EXISTS', 'BILL_EXISTS']);
  eq('...the month before it is not', W({ studentId: 'A', from: DEC, to: DEC }), 'ok');
  eq('no reason · wrong month · backwards · no such child · a teacher', [W({ studentId: 'C', from: DEC, reason: ' ' }), W({ studentId: 'C', from: '2026-13' }), W({ studentId: 'C', from: JAN, to: DEC }), W({ studentId: 'Z', from: DEC }), W({ studentId: 'C', from: DEC, staffId: 'T1' })],
    ['BAD_INPUT', 'BAD_INPUT', 'BAD_RANGE', 'NOT_FOUND', 'NO_PERMISSION']);
  eq('open-ended, then the same month again', [W({ studentId: 'C', from: '2026-11', to: '' }), W({ studentId: 'C', from: '2027-03', to: '2027-03' })], ['ok', 'ALREADY_WAIVED']);
  const id = H.billWaivers({ studentId: 'C' }).list[0].id;
  H.removeBillWaiver({ ...A, id, month: JAN });
  eq('🔴 withdrawn from January: Nov and Dec stay waived, January is billable', ['2026-11', DEC, JAN].map(m => row(H, 'C', m).waived), [true, true, false]);
  H.removeBillWaiver({ ...A, id, month: '2026-11' }); eq('withdrawn from its first month: gone', H.billWaivers({ studentId: 'C' }).list, []); }

console.log('3) the salary note');
{ const { M, H } = fresh();
  H.savePayNote({ ...A, targetId: 'T1', month: DEC, note: 'หักเงินยืมงวด 1' }); H.savePayNote({ ...A, targetId: 'T2', month: DEC, note: 'อีกคน' });
  const jan = H.getPayNote({ ...A, targetId: 'T1', month: JAN });
  eq('kept per person and month; last month is shown beside this one', [H.getPayNote({ ...A, targetId: 'T1', month: DEC }).note, jan.note, jan.prevMonth, jan.prevNote], ['หักเงินยืมงวด 1', '', DEC, 'หักเงินยืมงวด 1']);
  eq('🔒 a teacher can neither read nor write one', [code(() => H.getPayNote({ staffId: 'T1', targetId: 'T1', month: DEC })), code(() => H.savePayNote({ staffId: 'T1', targetId: 'T1', month: DEC, note: 'x' }))], ['NO_PERMISSION', 'NO_PERMISSION']);
  eq('it creates no payroll row', M.payroll.length, 0);
  // two boxes since 2026-12-30: slipNote is FOR the teacher, note is the admin's alone
  M.payroll.push({ PayrollID: 'P1', StaffID: 'T1', Month: DEC, NetPay: 1, Approved: 'NO' });
  H.savePayNote({ ...A, targetId: 'T1', month: DEC, slipNote: 'ผ่านทดลองงานแล้ว' });
  eq('a box that is not sent keeps what it had', (x => [x.note, x.slipNote])(H.getPayNote({ ...A, targetId: 'T1', month: DEC })), ['หักเงินยืมงวด 1', 'ผ่านทดลองงานแล้ว']);
  eq('🔒 not approved → the teacher has no slip, so no message', H.getPayslip({ staffId: 'T1', month: DEC, role: 'Teacher' }), null);
  M.payroll[0].Approved = 'YES'; const ts = H.getPayslip({ staffId: 'T1', month: DEC, role: 'Teacher' });
  eq('approved → the message is on the slip', ts.SlipNote, 'ผ่านทดลองงานแล้ว');
  eq('🔴 ...and the private note is nowhere in what the teacher receives', JSON.stringify(ts).includes('หักเงินยืม'), false);
  H.savePayNote({ ...A, targetId: 'T1', month: DEC, slipNote: '' });
  H.savePayNote({ ...A, targetId: 'T1', month: DEC, note: ' ' }); eq('cleared — the other person keeps theirs', ['T1', 'T2'].map(t => H.getPayNote({ ...A, targetId: t, month: DEC }).note), ['', 'อีกคน']); }
global.Date = RealDate;

console.log('4) Apps Script = fast host = engine');
const ROUTES = require(path.join(__dirname, '..', 'server', 'routes.js')), GATE = require(path.join(__dirname, '..', 'server', 'gate.js'));
delete process.env.ATOM_DB;
const G = require('./gas_test_harness.js')(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Triggers', 'Leave', 'Notify', 'Parent', 'Staff', 'GasEngine', 'Engine', 'Payroll', 'Day6', 'OtStaff', 'OT', 'PaySlips', 'Password', 'BillRun']);
G.run(function () { _configCache = null; setupAll(); _configCache = null; var m = getMainSpreadsheet_();
  ['A', 'C'].forEach(function (id) { appendObject_(sheet_(m, 'STUDENTS'), { StudentID: id, Name: id, Status: 'ACTIVE', EnrollDate: '2025-01-01' }); });
  appendObject_(sheet_(m, 'BILLING'), { BillingID: 'BL-2027-01-A', StudentID: 'A', Month: '2027-01', Amount: 6900, Status: 'UNPAID' });
  appendObject_(sheet_(getHrSpreadsheet_(), 'PAYROLL'), { PayrollID: 'P1', StaffID: 'T1', Month: '2026-12', NetPay: 1, Approved: 'YES' });
  appendObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), { StaffID: 'T1', NameTH: 'T1', Role: 'Teacher', Status: 'ACTIVE' }); return ''; });
const KEYS = ['BillWaivers', 'PayNotes_2026-12'];
const snap = JSON.parse(G.run(function () { var m = getMainSpreadsheet_(), o = {}; ['STUDENTS', 'BILLING', 'SCHOOL_CONFIG'].forEach(function (s) { o[s] = readObjects_(sheet_(m, s)); }); ['STAFF', 'PAYROLL'].forEach(function (s) { o[s] = readObjects_(sheet_(getHrSpreadsheet_(), s)); }); return JSON.stringify(o); }));
const db = {}; let n = 1; Object.keys(snap).forEach(k => { db[k] = snap[k].map(r => Object.assign({ __id: 'r' + n++ }, r)); }); db.AUDIT_LOG = [];
const host = (a, p) => { const raw = {}; ROUTES.needs([a]).forEach(s => { raw[s] = JSON.parse(JSON.stringify(db[s] || [])); }); const sink = [];
  try { const d = ROUTES.run(a, p, raw, {}, {}, sink, { ready: true, out: [] });
    sink.forEach(o => { const t = db[o.sheet] = db[o.sheet] || []; if (o.op === 'insert') t.push(Object.assign({ __id: 'r' + n++ }, o.row)); else if (o.op === 'update') Object.assign(t.find(r => r.__id === o.id), o.patch); else throw new Error('delete ' + o.sheet); });
    return { data: d }; } catch (e) { return { code: e.apiCode || e.message, msg: e.message }; } };
const gas = (fn, p) => { G.g.__P = JSON.stringify(p); G.g.__F = fn; return JSON.parse(G.run(function () { _configCache = null; try { return JSON.stringify({ data: this[__F](JSON.parse(__P)) }); } catch (e) { return JSON.stringify({ code: e.apiCode || e.message, msg: e.message }); } })); };
const eng = (() => { const { M, H } = fresh(); M.payroll.push({ PayrollID: 'P1', StaffID: 'T1', Month: DEC, NetPay: 1, Approved: 'YES' }); return { M, run: (a, p) => { try { return { data: H[a](p) }; } catch (e) { return { code: e.code || e.apiCode, msg: e.message }; } } }; })();
const noAt = s => String(s || '').replace(/"at":"[^"]*"/g, '"at":"…"');
[['setBillWaiver', { studentId: 'A', from: JAN, to: JAN, reason: 'r' }], ['setBillWaiver', { studentId: 'C', from: '2026-11', to: '', reason: 'ตกลงพิเศษกับ ผอ.', note: 'โทร' }],
  ['setBillWaiver', { studentId: 'C', from: DEC, to: DEC, reason: 'r' }], ['setBillWaiver', { studentId: 'A', from: DEC, to: DEC, reason: 'r' }], ['setBillWaiver', { studentId: 'A', from: DEC, reason: '' }], ['setBillWaiver', { studentId: 'A', from: 'x', reason: 'r' }],
  ['setBillWaiver', { studentId: 'A', from: JAN, to: DEC, reason: 'r' }], ['setBillWaiver', { studentId: 'Z', from: DEC, reason: 'r' }],
  ['removeBillWaiver', { id: 'BW-C-2026-11', month: JAN }], ['removeBillWaiver', { id: 'BW-A-2026-12', month: DEC }], ['removeBillWaiver', { id: 'nope', month: DEC }],
  ['savePayNote', { targetId: 'T1', month: DEC, note: 'จำไว้' }], ['savePayNote', { targetId: 'T1', month: DEC, slipNote: ' ถึงครู ' }], ['savePayNote', { targetId: 'T1', month: DEC, note: '' }], ['savePayNote', { targetId: 'T1', month: DEC, note: 'จำไว้' }], ['getPayslip', { staffId: 'T1', month: DEC, role: 'Teacher' }], ['savePayNote', { targetId: 'T9', month: DEC, note: 'x' }], ['savePayNote', { targetId: 'T1', month: '12', note: 'x' }]
].forEach(([a, p]) => { const P = { ...A, ...p }, g = gas('handle' + a[0].toUpperCase() + a.slice(1), P), h = host(a, P), e = eng.run(a, P);
  if (a === 'getPayslip') { [g, h, e].forEach(x => { x.data = { SlipNote: x.data && x.data.SlipNote, leak: JSON.stringify(x).includes('จำไว้') }; });
    eq('🔴 the teacher gets the message and never the private note — all three', g.data, { SlipNote: 'ถึงครู', leak: false }); }
  eq(a + ' ' + JSON.stringify(p) + ' → ' + (g.code || 'ok'), [noAt(JSON.stringify(h)), noAt(JSON.stringify(e))], [noAt(JSON.stringify(g)), noAt(JSON.stringify(g))]);
  const live = JSON.parse(G.run(function () { return JSON.stringify(readObjects_(sheet_(getMainSpreadsheet_(), 'SCHOOL_CONFIG'))); }));
  const val = (rows, k) => { const v = (rows.find(r => r.Key === k) || {}).Value; return noAt(typeof v === 'string' ? v : JSON.stringify(v)); };
  const hv = KEYS.map(k => val(db.SCHOOL_CONFIG, k)), ev = KEYS.map(k => noAt(JSON.stringify(eng.M.config[k])));
  eq('   ...stored the same on all three', [hv, ev.map((x, i) => x || hv[i])], [KEYS.map(k => val(live, k)), KEYS.map(k => val(live, k))]); });
eq('🔒 the audit line of a salary note carries no text of it', JSON.stringify(db.AUDIT_LOG).includes('จำไว้'), false);
const g = (a, role) => code(() => GATE.identity(a, { studentId: 'A', targetId: 'T1' }, { uid: 'U-x', role, linkedId: role === 'Parent' ? 'PAR-1' : 'T1' }, {}));
eq('🔒 teacher and parent are turned away at the door', ['billWaivers', 'setBillWaiver', 'removeBillWaiver', 'getPayNote', 'savePayNote'].map(a => [g(a, 'Teacher'), g(a, 'Parent')]), Array(5).fill(['NO_PERMISSION', 'NO_PERMISSION']));

console.log('5) the screens');
{ const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const has = (l, re) => eq(l, re.test(app), true);
  eq('🔴 no bill button counts a waived child', (app.match(/filter\(s=>!s\.billed&&!s\.prepaid(?!&&!s\.waived)/g) || []).length, 0);
  has('the OT row on the child’s card offers a discount', /A_finOtDisc\('\$\{esc\(o\.OTID\)\}'/);
  has('...and sends it down the same route', /api\('adminUpdateOT',\{otId:o\.OTID,staffId:USER\.staffId,amount:pay/);
  has('🔴 cancelling an OT there asks first', /A_finOt=async\(otId,kind,sid\)=>\{ if\(kind==='cancel' && !confirm\(/);
  has('🔴 a half-typed note is saved to the person it was written for', /if\(pNoteDirty\(\)\) A_payNoteSave\(true\);\n    _PNOTE=null;/);
  eq('🔴 the box the teacher reads says so', /คุณครูเห็น บนสลิป[\s\S]{0,200}id="pSlipNote"/.test(app) && /เห็นเฉพาะแอดมิน ไม่ขึ้นบนสลิป[\s\S]{0,200}id="pNote"/.test(app), true);
  eq('the message is on the screen slip and the printed one', (app.match(/[rp]\.SlipNote\?/g) || []).length, 2);
  eq('🔒 the payslip never prints the private note', /PayNote|prevNote/.test(app.slice(app.indexOf('function payslipCard'), app.indexOf('function payslipCard') + 9000)), false); }
console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
