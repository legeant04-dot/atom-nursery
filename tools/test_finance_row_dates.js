/**
 * tools/test_finance_row_dates.js — the day on each finance row (2026-12-24).
 *   node tools/test_finance_row_dates.js
 *
 * Asked: "ใส่วันที่ในแถวการเงินเลย". financeSummary now hands each child two days:
 *   slipOn — the latest slip that is STILL WAITING to be checked (bill, open OT, this month's charges)
 *   paidOn — the day the school confirmed the tuition (ReceiptDate, else PaidDate for older bills)
 * Neither may move a single figure, and a cell that is not a plain date must give no date at all.
 */
const fs = require('fs'), path = require('path'), vm = require('vm');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

const MONTH = '2026-10';
function boot(over) {
  const M = {
    config: { Plans: [], LeaveQuota: {} },
    students: [], parents: [], userLinks: [], staff: [], leaves: [], payments: [], otDaily: [],
    studentCharges: [], prepayments: [], paySlips: [], paymentSlips: [], checkinStudent: [], journals: [], comments: [],
    holidays: [], staffGroups: [], workSchedule: [], staffAttendanceToday: [], staffAttendanceHistory: [],
    payroll: [], payrollConfig: {}, studentLeaves: [], absenceLog: [], dspmCriteria: [], activityLog: [],
    announcements: [], notifications: [], vaccines: [], growth: [], growthRecords: [], assessments: [],
    classChanges: [], timeRequests: [], adminInbox: [], foodMenus: [], foodItems: [], surveys: [],
    surveyResponses: [], injuries: [], insurance: [], bigCleaning: [], departments: [], permissions: {},
    feed: [], calendar: [], classes: [], studentAttendanceToday: [], studentCheckins: []
  };
  Object.assign(M, over || {});
  const ctx = { window: {}, console, Date, JSON, Math, Object, Array, String, Number, isFinite, parseInt, parseFloat, RegExp, Error };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(R('webapp/engine.js'), ctx);
  return { H: ctx.createAtomAPI(M, {}).H, M };
}
const kid = id => ({ StudentID: id, NameTH: id, Nickname: id, Class: 'Nursery 1', Status: 'ACTIVE', Plan: 'p' });
const data = () => ({
  students: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map(kid),
  payments: [
    { BillingID: 'B1', StudentID: 'S1', Month: MONTH, Amount: 6900, Status: 'PAID', PaidDate: '2026-10-24', ReceiptDate: '2026-10-25' },
    { BillingID: 'B2', StudentID: 'S2', Month: MONTH, Amount: 6900, Status: 'PAID', PaidDate: '2026-10-20' },          // old bill: no ReceiptDate
    { BillingID: 'B3', StudentID: 'S3', Month: MONTH, Amount: 6900, Status: 'PENDING_VERIFY' },
    { BillingID: 'B4', StudentID: 'S4', Month: MONTH, Amount: 6900, Status: 'UNPAID' },
    { BillingID: 'B5', StudentID: 'S5', Month: MONTH, Amount: 6900, Status: 'PAID', ReceiptDate: 'Sat Oct 25 2026' }, // not a plain date
    { BillingID: 'B6', StudentID: 'S6', Month: MONTH, Amount: 6900, Status: 'UNPAID' }
  ],
  otDaily: [{ OTID: 'O4', StudentID: 'S4', Date: MONTH + '-09', Amount: 100, Status: 'UNPAID' }],
  studentCharges: [{ ChargeID: 'C6', StudentID: 'S6', Month: MONTH, Amount: 500, Status: 'UNPAID' }],
  paymentSlips: [
    { SlipID: 'L1', RefKind: 'bill', RefID: 'B3', StudentID: 'S3', Amount: 3000, Status: 'SUBMITTED', SubmittedDate: '2026-10-26 09:10:00' },
    { SlipID: 'L2', RefKind: 'bill', RefID: 'B3', StudentID: 'S3', Amount: 3900, Status: 'PENDING_VERIFY', SubmittedDate: '2026-10-28 18:02:11' },
    { SlipID: 'L3', RefKind: 'bill', RefID: 'B3', StudentID: 'S3', Amount: 9999, Status: 'REJECTED', SubmittedDate: '2026-10-30 08:00:00' },  // rejected: not waiting
    { SlipID: 'L4', RefKind: 'ot', RefID: 'O4', StudentID: 'S4', Amount: 100, Status: 'SUBMITTED', SubmittedDate: '2026-10-11 12:00:00' },
    { SlipID: 'L5', RefKind: 'bill', RefID: 'B1', StudentID: 'S1', Amount: 6900, Status: 'CONFIRMED', SubmittedDate: '2026-10-24 10:00:00' }, // confirmed: not waiting
    { SlipID: 'L6', RefKind: 'charge', RefID: 'C6', StudentID: 'S6', Amount: 500, Status: 'SUBMITTED', SubmittedDate: '2026-10-29' }
  ],
  staff: [], payroll: []
});

console.log('\n1) the two days on each row');
const { H } = boot(data());
const f = H.financeSummary({ month: MONTH });
const by = {}; f.students.forEach(s => { by[s.studentId] = s; });
eq('paid, confirmed by the school → the receipt day', [by.S1.paidOn, by.S1.slipOn], ['2026-10-25', '']);
eq('paid before ReceiptDate existed → PaidDate', by.S2.paidOn, '2026-10-20');
eq('two waiting slips → the later one; a rejected slip is not waiting', [by.S3.slipOn, by.S3.paidOn], ['2026-10-28', '']);
eq('a waiting OT slip counts as a slip on the row', by.S4.slipOn, '2026-10-11');
eq('a waiting extra-charge slip counts too', by.S6.slipOn, '2026-10-29');
eq('a cell that is not a plain date gives no date, never a wrong one', by.S5.paidOn, '');

console.log('\n2) not one figure moved');
{
  const strip = x => { const o = JSON.parse(JSON.stringify(x)); o.students.forEach(s => { delete s.slipOn; delete s.paidOn; }); return o; };
  const d2 = data(); d2.paymentSlips.forEach(s => { delete s.SubmittedDate; }); d2.payments.forEach(b => { delete b.ReceiptDate; delete b.PaidDate; });
  const f2 = boot(d2).H.financeSummary({ month: MONTH });
  ok_('the whole answer without dates is the same with or without the date cells', JSON.stringify(strip(f2)) === JSON.stringify(strip(f)));
}

console.log('\n3) the screen prints them');
{
  const app = R('webapp/app.js');
  ok_('a day formatter that reads only YYYY-MM-DD', /const finDay=v=>\{ const m=\/\^\(\\d\{4\}\)-\(\\d\{2\}\)-\(\\d\{2\}\)\$\//.test(app));
  ok_('the waiting row says when the slip came', app.includes("(EN()?'slip sent':'แนบสลิปแล้ว')+(s.slipOn?' '+finDay(s.slipOn):'')"));
  ok_('the paid row says when it was confirmed', app.includes("(EN()?'confirmed':'ยืนยันแล้ว')+(s.paidOn?' '+finDay(s.paidOn):'')"));
  const fn = new Function('EN', 'EN_MON_SHORT', 'TH_MON_SHORT', /const finDay=[^\n]*\n[^\n]*\n/.exec(app)[0] + 'return finDay;');
  const TH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  eq('Thai', fn(() => false, EN, TH)('2026-10-05'), '5 ต.ค.');
  eq('English', fn(() => true, EN, TH)('2026-12-25'), '25 Dec');
  eq('nothing for a blank or a stamp with a time', [fn(() => false, EN, TH)(''), fn(() => false, EN, TH)('2026-10-05 10:00')], ['', '']);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
