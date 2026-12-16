/**
 * tools/test_finance_arrears.js — ยอดค้างชำระย้อนหลัง (ผอ. 16/12/26)
 *   node tools/test_finance_arrears.js
 *
 * "อยากให้มีอีกส่วนหนึ่งที่แสดงถึงยอดค้างชำระในเดือนต่างๆ ย้อนหลัง … ถ้าไม่ได้เข้าไปดูเดือนย้อนหลัง
 *  ก็จะไม่ทราบเลย" — the outstanding card answers one month at a time.
 *
 * 🔴 The rule this pins: a month's figure in the arrears list IS the figure the outstanding card of
 * that month prints. financeArrears calls financeSummary month by month; it must never grow a second
 * money formula. So the check is not a snapshot — it re-asks financeSummary for every month itself
 * and demands the two agree, per child and in total.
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

const BASE = '2026-12';                      // "this month" — must never be counted
const { H } = boot({
  staff: [{ StaffID: 'ADM', NameTH: 'แอดมิน', Role: 'Admin', PositionLevel: 'Admin', Status: 'ACTIVE' },
          { StaffID: 'T1', NameTH: 'ครู', Role: 'Teacher', PositionLevel: 'Staff', Status: 'ACTIVE' }],
  students: [
    { StudentID: 'S1', NameTH: 'ก', Nickname: 'หนึ่ง', Status: 'ACTIVE', StartDate: '2026-01-01' },   // OT owed in Nov + part-paid Oct bill
    { StudentID: 'S2', NameTH: 'ข', Nickname: 'สอง', Status: 'ACTIVE', StartDate: '2026-01-01' },    // everything settled
    { StudentID: 'S3', NameTH: 'ค', Nickname: 'สาม', Status: 'ACTIVE', StartDate: '2026-01-01' }     // owes only THIS month
  ],
  payments: [
    { BillingID: 'B1o', StudentID: 'S1', Month: '2026-10', Amount: 6900, Status: 'UNPAID' },
    { BillingID: 'B1n', StudentID: 'S1', Month: '2026-11', Amount: 6900, Status: 'PAID' },
    { BillingID: 'B2o', StudentID: 'S2', Month: '2026-10', Amount: 6900, Status: 'PAID' },       // cash — no slip
    { BillingID: 'B3d', StudentID: 'S3', Month: BASE, Amount: 6900, Status: 'UNPAID' }
  ],
  otDaily: [
    { OTID: 'O1', StudentID: 'S1', Date: '2026-11-17', Amount: 100, Status: 'UNPAID' },
    { OTID: 'O2', StudentID: 'S1', Date: '2026-11-18', Amount: 100, Status: 'UNPAID' },          // part-confirmed below
    { OTID: 'O3', StudentID: 'S1', Date: '2026-11-19', Amount: 100, Status: 'CANCELLED' },       // waived — owes nothing
    { OTID: 'O4', StudentID: 'S2', Date: '2026-11-20', Amount: 100, Status: 'PAID' },
    { OTID: 'O5', StudentID: 'S3', Date: BASE + '-02', Amount: 100, Status: 'UNPAID' }           // this month — excluded
  ],
  studentCharges: [
    { ChargeID: 'C1', StudentID: 'S1', Month: '2026-09', Amount: 2000, Status: 'UNPAID' },       // the earliest data month
    { ChargeID: 'C2', StudentID: 'S2', Month: '2026-09', Amount: 500, Status: 'CANCELLED' }
  ],
  paymentSlips: [
    { SlipID: 'L1', RefKind: 'bill', RefID: 'B1o', StudentID: 'S1', Amount: 3900, Status: 'CONFIRMED' },
    { SlipID: 'L2', RefKind: 'bill', RefID: 'B1o', StudentID: 'S1', Amount: 1000, Status: 'SUBMITTED' },   // waiting on the school
    { SlipID: 'L3', RefKind: 'ot', RefID: 'O2', StudentID: 'S1', Amount: 40, Status: 'CONFIRMED' }
  ]
});

console.log('\n§1 อ่านได้เฉพาะแอดมิน');
let teacher = 'ALLOWED';
try { H.financeArrears({ staffId: 'T1', month: BASE }); } catch (e) { teacher = e.code || e.apiCode || 'ERR'; }
eq('ครูเรียกไม่ได้', teacher, 'NO_PERMISSION');

const r = H.financeArrears({ staffId: 'ADM', month: BASE });

console.log('\n§2 ช่วงเดือน: ตั้งแต่เดือนแรกที่มีข้อมูล ถึงเดือนก่อนเดือนนี้');
eq('เริ่ม ก.ย. (ค่าใช้จ่ายเพิ่มเติมตัวแรก)', r.from, '2026-09');
eq('จบ พ.ย. — ไม่นับเดือนนี้', r.to, '2026-11');
ok_('เดือนนี้ไม่อยู่ในรายการของใครเลย', r.students.every(s => s.months.every(m => m.month < BASE)));
ok_('เด็กที่ค้างแค่เดือนนี้ไม่ขึ้น', !r.students.some(s => s.studentId === 'S3'));
ok_('เด็กที่จ่ายครบไม่ขึ้น (รวมเงินสด / ยกเลิก / PAID)', !r.students.some(s => s.studentId === 'S2'));

console.log('\n§3 🔴 ตัวเลขของแต่ละเดือน = ตัวเลขการ์ดค้างชำระของเดือนนั้น');
let grand = 0, tu = 0, ch = 0, ot = 0;
['2026-09', '2026-10', '2026-11'].forEach(m => {
  const f = H.financeSummary({ month: m });
  grand += Number(f.tuitionOutstanding) + Number(f.chargesOutstanding) + Number(f.otOutstanding);
  tu += Number(f.tuitionOutstanding); ch += Number(f.chargesOutstanding); ot += Number(f.otOutstanding);
  f.students.forEach(s => {
    const due = Number(s.tuitionOpen) + Number(s.chOpen) + Number(s.otOpen);
    const row = (r.students.find(x => x.studentId === s.studentId) || { months: [] }).months.find(x => x.month === m);
    eq(m + ' ' + s.studentId + ' ตรงกับ financeSummary', row ? row.due : 0, due);
  });
});
eq('ยอดรวมทั้งหมด = ผลรวมการ์ดค้างชำระทุกเดือน', r.total, grand);
eq('แยกค่าเทอม', r.tuition, tu);
eq('แยกค่าใช้จ่ายเพิ่มเติม', r.charges, ch);
eq('แยก OT', r.ot, ot);

console.log('\n§4 ตัวเลขที่คาดไว้จริง (ไม่ใช่แค่ตรงกับตัวเอง)');
const s1 = r.students.find(s => s.studentId === 'S1');
eq('S1 เดือนต่างๆ ใหม่ก่อน', s1.months.map(m => m.month), ['2026-11', '2026-10', '2026-09']);
eq('S1 พ.ย. OT 100 + 60 (ยกเลิกไม่นับ)', s1.months[0].ot, 160);
eq('S1 ต.ค. ค่าเทอม 6900 − 3900', s1.months[1].tuition, 3000);
eq('S1 ต.ค. มีสลิปรอตรวจ 1000', s1.months[1].pending, 1000);
eq('S1 ก.ย. ค่าใช้จ่ายเพิ่มเติม 2000', s1.months[2].charges, 2000);
eq('S1 รวม', s1.total, 5160);

console.log('\n§5 ไม่มีข้อมูลย้อนหลังเลย = รายการว่าง');
const empty = boot({ staff: [{ StaffID: 'ADM', Role: 'Admin', PositionLevel: 'Admin', Status: 'ACTIVE' }] }).H
  .financeArrears({ staffId: 'ADM', month: BASE });
eq('ว่าง', [empty.students.length, empty.total, empty.from], [0, 0, '']);

console.log('\n§6 ทางเดิน');
const code = R('src/Code.gs'), api = R('webapp/api.js'), host = R('server/host.js'), app = R('webapp/app.js');
ok_('อยู่ใน ADMIN_ONLY ที่ชั้น route', /financeTrend: 1, financeArrears: 1/.test(code));
ok_('อ่านจากเส้นเร็ว (FAST_ACTIONS)', /financeTrend: 1, financeArrears: 1/.test(api));
ok_('🔴 ไม่อยู่ใน NARROW_SAFE — ต้องใช้ข้อมูลย้อนหลังทั้งหมด',
  !/financeArrears/.test(host.slice(host.indexOf('const NARROW_SAFE'), host.indexOf('};', host.indexOf('const NARROW_SAFE')))));
ok_('หน้าหลักเรียกแยก ไม่ถ่วง Promise.all ของแดชบอร์ด',
  !/financeArrears/.test(app.slice(app.indexOf("api('dashboard'),api('payrollReminderDue')"), app.indexOf("api('dashboard'),api('payrollReminderDue')") + 400)));
ok_('หน้าหลักและหน้าการเงินแสดงการ์ด', (app.match(/A_arrearsCard\(/g) || []).length >= 2);

console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
