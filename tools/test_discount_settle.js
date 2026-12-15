/**
 * tools/test_discount_settle.js — a slip is settled against what the family was ASKED for.
 *   node tools/test_discount_settle.js
 *
 * 🔴 REPORTED BY THE ผอ. 2026-12-15 (STD-076, December): tuition 6,500 + entrance fee 2,000 − discount 500.
 * The parent's screen asked for 6,000 on the bill and 2,000 on the fee, the family transferred 8,000, the
 * admin approved it — and the finance list still read "บางส่วน, ค้าง 2,500", then "ค้าง 500" after the fee was
 * recorded. STD-070 (November) had sat the same way for a month.
 *
 * The discount was subtracted in ONE place: the parent's reading (payments / studentCharges, discountAlloc_).
 * Settling a slip (engine slipTarget_, src/PaySlips.gs paySlipTarget_) and the admin's finance list still used
 * the full amounts, so paying exactly what was asked could never reach PAID. test_bill_discount.js proves what
 * the family is ASKED; this proves that paying it SETTLES it, on both sides, with the same allocation.
 */
const path = require('path');
const H_ = require(path.join(__dirname, 'gas_test_harness.js'));

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}

const { run } = H_(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Dspm_Seed', 'Checkin',
                    'Triggers', 'Leave', 'Notify', 'Parent', 'Staff', 'OT', 'Payroll', 'Backup',
                    'PaySlips', 'PayAdjust', 'Password', 'Certificate', 'Dspm', 'BillRun',
                    'GasEngine', 'Engine', 'Day6']);

const res = JSON.parse(run(function () {
  _configCache = null; setupAll(); _configCache = null;
  var MAIN = getMainSpreadsheet_(), MM = '2026-12';
  ['S1', 'S2', 'S3'].forEach(function (sid) {
    appendObject_(sheet_(MAIN, 'STUDENTS'), { StudentID: sid, Name: 'เด็ก ' + sid, Nickname: sid,
      Class: 'Nursery 2', ParentID: 'P-' + sid, Status: 'ACTIVE', DOB: '2023-01-01', EnrollDate: '2024-01-01' });
  });
  var bill = function (id, sid, amt) { appendObject_(sheet_(MAIN, 'BILLING'), { BillingID: id, StudentID: sid, Month: MM,
    Amount: amt, Status: 'UNPAID', Items: JSON.stringify([['ค่าเทอม', amt]]) }); };
  var charge = function (id, sid, label, amt) { appendObject_(sheet_(MAIN, 'STUDENT_CHARGES'), { ChargeID: id, StudentID: sid,
    Month: MM, Label: label, Amount: amt, Status: 'UNPAID' }); };
  // S1 — the reported family, to the baht
  bill('B1', 'S1', 6500); charge('CH-1', 'S1', 'ค่าธรรมเนียมแรกเข้า', 2000); charge('CH-2', 'S1', 'ส่วนลดพิเศษ', -500);
  // S2 — a discount bigger than the bill: the rest lands on the fee
  bill('B2', 'S2', 3000); charge('CH-3', 'S2', 'ค่าธรรมเนียมแรกเข้า', 2000); charge('CH-4', 'S2', 'ส่วนลด', -4000);
  // S3 — no discount at all: nothing may change
  bill('B3', 'S3', 5900); charge('CH-5', 'S3', 'ค่ากิจกรรม', 300);
  _configCache = null;
  var bust = function () { try { CacheService.getScriptCache().removeAll(['cfg', 'col:BILLING', 'col:STUDENT_CHARGES', 'col:STUDENTS', 'col:PAYMENT_SLIPS', 'rows:PAYMENT_SLIPS']); } catch (e) {} };
  bust();

  var out = {};
  // ── Apps Script side: what a slip is settled against
  out.gasDue = {
    B1: paySlipTarget_('bill', 'B1').due, CH1: paySlipTarget_('charge', 'CH-1').due,
    B2: paySlipTarget_('bill', 'B2').due, CH3: paySlipTarget_('charge', 'CH-3').due,
    B3: paySlipTarget_('bill', 'B3').due, CH5: paySlipTarget_('charge', 'CH-5').due,
    CH2: paySlipTarget_('charge', 'CH-2').due
  };
  // ── engine side: the same allocation
  var ctx = hydrateLazy_(['students', 'payments', 'studentCharges', 'prepayments', 'paymentSlips', 'otDaily']);
  var H = createAtomAPI(ctx.M, null).H;
  var asked = function (sid) {
    var b = H.payments({ studentId: sid }).filter(function (x) { return String(x.Month).slice(0, 7) === MM; })[0] || {};
    var chs = H.studentCharges({ studentId: sid, month: MM });
    var o = { bill: Number(b.Outstanding || 0) }; chs.forEach(function (c) { o[c.ChargeID] = Number(c.Outstanding || 0); });
    return o;
  };
  out.asked = { S1: asked('S1'), S2: asked('S2'), S3: asked('S3') };

  // ── the family pays EXACTLY what it was asked, recorded the way the admin did it (cash path)
  handleRecordCashPayment({ kind: 'bill', refId: 'B1', amount: 6000, date: '2026-12-13' });
  try { handleRecordCashPayment({ kind: 'bill', refId: 'B1', amount: 1 }); out.overpay = 'accepted'; }
  catch (e) { out.overpay = String(e.apiCode || e.code || e.message).slice(0, 20); }
  handleRecordCashPayment({ kind: 'charge', refId: 'CH-1', amount: 2000, date: '2026-12-13' });
  try { handleRecordCashPayment({ kind: 'charge', refId: 'CH-3', amount: 1 }); out.overpayFee = 'accepted'; }
  catch (e) { out.overpayFee = String(e.apiCode || e.code || e.message).slice(0, 20); }
  handleRecordCashPayment({ kind: 'bill', refId: 'B3', amount: 5900 });
  var st = function (sheet, key, id) { var r = findObject_(sheet_(MAIN, sheet), function (x) { return String(x[key]) === id; }); return String(r.Status); };
  out.status = { B1: st('BILLING', 'BillingID', 'B1'), CH1: st('STUDENT_CHARGES', 'ChargeID', 'CH-1'), B3: st('BILLING', 'BillingID', 'B3') };

  // ── the admin's finance list, read fresh
  bust();
  var ctx2 = hydrateLazy_(['students', 'payments', 'studentCharges', 'prepayments', 'paymentSlips', 'otDaily']);
  var H2 = createAtomAPI(ctx2.M, null).H;
  var fs = H2.financeSummary({ month: MM });
  var rows = {};
  (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') {
    if (v.studentId && 'due' in v) rows[v.studentId] = { due: v.due, paid: v.paid, partial: v.partial, tuitionOpen: v.tuitionOpen, chOpen: v.chOpen };
    else Object.keys(v).forEach(function (k) { walk(v[k]); }); } })(fs);
  out.fin = rows;
  // the engine's own settle path agrees with the sheet
  out.engineDue = { B1: (function () { return H2.payments({ studentId: 'S1' }).filter(function (x) { return x.BillingID === 'B1'; })[0].TotalDue; })() };
  return JSON.stringify(out);
}));

console.log('\n1) Apps Script settles against what the family was asked (paySlipTarget_)');
eq('🔴 บิล 6,500 − ส่วนลด 500 = 6,000', res.gasDue.B1, 6000);
eq('ค่าแรกเข้าเต็ม 2,000 (ส่วนลดลงที่บิลก่อน)', res.gasDue.CH1, 2000);
eq('ส่วนลดมากกว่าบิล → บิลเหลือ 0', res.gasDue.B2, 0);
eq('...ส่วนที่เหลือ 1,000 ไปหักค่าแรกเข้า → 1,000', res.gasDue.CH3, 1000);
eq('ไม่มีส่วนลด → บิลเท่าเดิม', res.gasDue.B3, 5900);
eq('ไม่มีส่วนลด → ค่ากิจกรรมเท่าเดิม', res.gasDue.CH5, 300);
eq('แถวส่วนลดเองยังเป็นค่าติดลบ (ไม่ใช่รายการที่ต้องจ่าย)', res.gasDue.CH2, -500);

console.log('\n2) ...and it is the same figure the parent was shown (engine discountAlloc_)');
eq('S1', res.asked.S1, { bill: res.gasDue.B1, 'CH-1': res.gasDue.CH1, 'CH-2': 0 });
eq('S2', res.asked.S2, { bill: res.gasDue.B2, 'CH-3': res.gasDue.CH3, 'CH-4': 0 });
eq('S3', res.asked.S3, { bill: res.gasDue.B3, 'CH-5': res.gasDue.CH5 });

console.log('\n3) 🔴 paying exactly that settles it');
eq('บิลจ่าย 6,000 → ชำระแล้ว (เดิมค้าง PARTIAL ตลอดไป)', res.status.B1, 'PAID');
eq('ค่าแรกเข้า → ชำระแล้ว', res.status.CH1, 'PAID');
eq('ไม่มีส่วนลด → ยังทำงานเหมือนเดิม', res.status.B3, 'PAID');
eq('รับเงินเกินยอดหลังหักส่วนลดไม่ได้', res.overpay, 'OVERPAY');
eq('ค่าแรกเข้าที่ถูกหักเหลือ 1,000 ก็รับเกินไม่ได้เช่นกัน (ยังเหลือ 999 ไม่ถือว่าเกิน)', res.overpayFee, 'accepted');

console.log('\n4) 🔴 the admin\'s finance list stops calling the family short');
eq('S1 ไม่ค้าง', [res.fin.S1 && res.fin.S1.due, res.fin.S1 && res.fin.S1.paid, res.fin.S1 && res.fin.S1.partial], [0, true, false]);
eq('S2 บิลไม่ค้าง (ส่วนลดคลุมทั้งบิล) · ค่าแรกเข้าหลังหัก 1,000 รับมาแล้ว 1 → ค้าง 999', [res.fin.S2 && res.fin.S2.tuitionOpen, res.fin.S2 && res.fin.S2.chOpen], [0, 999]);
eq('S3 ไม่มีส่วนลด: ค่าเรียนจ่ายแล้ว ค่ากิจกรรม 300 ยังค้าง — เหมือนเดิม', [res.fin.S3 && res.fin.S3.due, res.fin.S3 && res.fin.S3.paid], [300, true]);

console.log('\n' + (fail ? 'FAILED' : 'PASSED') + ' ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
