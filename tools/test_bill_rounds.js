/**
 * tools/test_bill_rounds.js — ออกบิลทีละกลุ่มวันตัดรอบ + เตือนก่อนครบกำหนด (ผอ. 2026-12-28)
 *   node tools/test_bill_rounds.js
 *
 * "ไม่มีให้เลือกว่าออกบิลเฉพาะกลุ่มวันที่ 1 ส่วนกลุ่มวันที่ 15 ยังไม่ให้ออก"
 * The money question: choosing one round must never write a bill for a family in another.
 */
const path = require('path'), fs = require('fs');
const RealDate = Date;
const setToday = d => { const at = new RealDate(d + 'T09:00:00+07:00').getTime();   // the engine reads the clock itself
  global.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(at); } static now() { return at; } }; };
const { createAtomAPI } = require(path.join(__dirname, '..', 'webapp', 'engine.js'));
const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const eq = (l, g, w) => { const o = JSON.stringify(g) === JSON.stringify(w); console.log((o ? '  ok   ' : '  FAIL ') + l + (o ? '' : '  got=' + JSON.stringify(g) + ' want=' + JSON.stringify(w))); o ? pass++ : fail++; };

function fresh() {
  const kid = (id, x) => Object.assign({ StudentID: id, NameTH: id, Nickname: id, Class: 'N1', Plan: 'p1', Status: 'ACTIVE', DOB: '2023-01-01', EnrollDate: '2025-01-01' }, x || {});
  const M = { students: [kid('A5'), kid('B5', { BillingDay: '5' }), kid('C15', { BillingDay: '15' }), kid('D15', { BillingDay: '15', MonthlyDiscount: 0 }),
      kid('E15half', { BillingDay: '15', Status: 'PAUSED', PauseFrom: '2026-12-10', PauseTo: '2027-01-04' }),
      kid('F15all', { BillingDay: '15', Status: 'PAUSED', PauseFrom: '2026-12-01', PauseTo: '' }), kid('G5noplan', { Plan: '' })],
    staff: [{ StaffID: 'ADM', Role: 'Admin', Status: 'ACTIVE' }], payments: [], studentCharges: [], prepayments: [], paymentSlips: [], otDaily: [],
    parents: [], activityLog: [], userLinks: [], withdrawals: [], applications: [],
    config: { BillingDueDay: 5, Plans: [{ id: 'p1', labelTH: 'เต็มวัน', price: 6900, start: '07:00', end: '17:00' }] } };
  return { M, H: createAtomAPI(M).H };
}
const MONTH = '2027-01', ids = l => l.map(x => x.StudentID || x.studentId).sort();

setToday('2026-12-28');
console.log('1) one round at a time');
{ const { M, H } = fresh();
  const pv = H.generateMonthlyBills({ month: MONTH, preview: true, days: [5] });
  eq('preview of day 5 lists only day 5', ids(pv.willBill), ['A5', 'B5']);
  eq('...writes nothing', M.payments.length, 0);
  eq('...and echoes the round back', pv.days, [5]);
  H.generateMonthlyBills({ month: MONTH, days: [5] });
  eq('🔴 the run bills day 5 and nobody from the 15th', ids(M.payments), ['A5', 'B5']);
  eq('...a child with no BillingDay belongs to the school day', M.payments.find(x => x.StudentID === 'A5').DueDate, '2027-01-05');
  setToday('2026-12-29');   // a later run: BillRun is stamped with the clock
  const r15 = H.generateMonthlyBills({ month: MONTH, days: [15] });
  eq('then the 15th: only what was left, including a half-month leave, never a whole-month one', ids(M.payments), ['A5', 'B5', 'C15', 'D15', 'E15half']);
  eq('undo takes back that round only — day 5 keeps its bills', (H.undoBillRun({ runId: r15.runId, confirm: true }), ids(M.payments)), ['A5', 'B5']);
  let code = ''; try { H.generateMonthlyBills({ month: MONTH, days: [] }); } catch (e) { code = e.code; }
  eq('🔴 an empty choice is refused, not read as "everyone"', [code, M.payments.length], ['BAD_INPUT', 2]); }
{ const { M, H } = fresh(); const r = H.generateMonthlyBills({ month: MONTH });
  eq('no `days` = every round, as before', [ids(M.payments).length, r.days], [5, null]); }

console.log('2) the figure shown before confirming is the figure billed');
{ const { M, H } = fresh(); const all = () => { const b = H.billingGroups({ month: MONTH }); return b.groups.flatMap(g => g.students).concat(b.pausedGroup.students); };
  const q = {}; all().forEach(s => q[s.studentId] = s);
  H.issueBillsFor({ month: MONTH, studentIds: Object.keys(q) });
  eq('🔴 every quote equals the bill that was written', M.payments.every(b => b.Amount === q[b.StudentID].quote), true);
  eq('a child who would be refused carries the reason instead', ['F15all', 'G5noplan'].map(i => [q[i].quote, !!q[i].quoteWhy]), [[null, true], [null, true]]);
  eq('...and is exactly who got no bill', Object.keys(q).filter(i => !M.payments.some(b => b.StudentID === i)).sort(), ['F15all', 'G5noplan']); }

console.log('3) when the reminder speaks');
{ const due = (d, prep) => { setToday(d); const { M, H } = fresh(); if (prep) prep(H, M);
    const it = H.adminTodo({ staffId: 'ADM' }).items.find(x => x.key === 'billDue'); return it ? it.rounds.filter(r => r.month === MONTH).map(r => r.day + ':' + r.n) : []; };
  eq('30 Dec — six days before the 5th: quiet', due('2026-12-30'), []);
  eq('31 Dec — five days before: day 5', due('2026-12-31'), ['5:3']);
  eq('9 Jan — the 15th is still six days off', due('2027-01-09'), ['5:3']);
  eq('10 Jan — day 15 joins, with the child back from leave on the 4th', due('2027-01-10'), ['5:3', '15:3']);
  eq('...but not one still on leave — that decision is made on รอบบิล', due('2027-01-10', (H, M) => { M.students.find(s => s.StudentID === 'E15half').PauseTo = '2027-01-20'; }), ['5:3', '15:2']);
  eq('billed rounds go quiet', due('2027-01-10', H => H.issueBillsFor({ month: MONTH, studentIds: ['A5', 'B5', 'C15', 'D15', 'E15half', 'G5noplan'] })), ['5:1']);
  setToday('2026-12-31'); const { H } = fresh(); const t = H.adminTodo({ staffId: 'ADM' }), it = t.items.find(x => x.key === 'billDue');
  eq('the number is the sum of its rounds', it.n, it.rounds.reduce((a, r) => a + r.n, 0)); }
global.Date = RealDate;

console.log('4) the screens');
const has = (l, re) => eq(l, re.test(app), true);
has('ออกบิล (เลือก) goes through the summary first', /onclick="A_icReview\(this\)"/);
has('whole-month run refuses to continue until a round is chosen', /if\(day===null\)\{ toast\(/);
has('🔴 ...and stops if the server answered for every round', /if\(day && String\(r\.days\|\|''\)!==String\(day\)\)\{[^\n]*return; \}/);
has('...and the real run carries the same round', /A_genBillsDo\(this,'\$\{esc\(r\.month\)\}',\$\{day\|\|0\}\)/);
{ // the lookup behind ออกบิล (เลือก), run for real
  const f = new Function(/const icStateOf = bg =>[\s\S]*?return by; \};/.exec(app)[0] + 'return icStateOf;')();
  setToday('2026-12-28'); const { H } = fresh(); H.issueBillsFor({ month: MONTH, studentIds: ['E15half'] });
  const by = f(H.billingGroups({ month: MONTH })); global.Date = RealDate;
  eq('🔴 a half-month-leave child who already has a bill is known as billed', [by.E15half && by.E15half.billed, by.E15half && by.E15half.day], [true, 15]); }
console.log((fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
