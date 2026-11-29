/**
 * tools/test_payroll_nov29.js — the November payroll the ผอ. ran on 2026-11-29, rule by rule.
 *   node tools/test_payroll_nov29.js
 *
 * Found by the ผอ. doing November's pay on the live system, the evening of the move:
 *   1. the child count paid children who JOINED mid-month (กอบบุญ, ใบเฟิร์น) — "เด็กที่พึ่งมาในระหว่างเดือน
 *      จะไม่นับให้ ถึงแม้จะมาทุกวัน" — and, by the ผอ.'s answer, children who LEFT mid-month too;
 *   2. a half-day leave on a day the teacher came in (ครูก้อย, ลากิจครึ่งวัน 6/11, 06:49–12:23) read "ลา 0"
 *      on the payroll screen, so the diligence box looked earned.
 * (The child-rate tick itself is pinned in test_payroll_per_staff.js, against the real src/Payroll.gs.)
 */
const fs = require('fs'), path = require('path'), vm = require('vm');
let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const eng = R('webapp/engine.js');
const TODAY = '2026-11-29';
function boot(over) {
  over = over || {};
  const M = {
    config: { Plans: [], LeaveQuota: {}, BigCleaningDays: [], Departments: 'Nursery 1', AbsenceRateExcludeDays: 6 },
    staff: [
      { StaffID: 'ADM', NameTH: 'แอดมิน', Role: 'Admin', PositionLevel: 'Admin', RequireCheckin: false, Status: 'ACTIVE' },
      { StaffID: 'T1', NameTH: 'ครูก้อย', Nickname: 'ก้อย', Role: 'Teacher', Status: 'ACTIVE', RequireCheckin: true, StartDate: '2020-01-01' }
    ],
    holidays: [], students: over.students || [], checkinStudent: [],
    staffAttendanceHistory: over.history || [], staffAttendanceToday: [], leaves: over.leaves || [],
    otRecords: [], workSchedule: [], staffGroups: [], classes: [], parents: [],
    userLinks: [], payments: [], studentCharges: [], prepayments: [], otDaily: [], paymentSlips: [],
    payroll: [], payrollConfig: {}, studentCheckins: [], studentAttendanceToday: [],
    studentLeaves: over.studentLeaves || [], journals: [], comments: [], absenceLog: [], dspmCriteria: [], activityLog: [],
    announcements: [], notifications: [], vaccines: [], growth: [], growthRecords: [], assessments: [],
    classChanges: [], timeRequests: [], adminInbox: [], foodMenus: [], foodItems: [], surveys: [],
    surveyResponses: [], injuries: [], insurance: [], bigCleaning: [], departments: [], permissions: {},
    feed: [], calendar: [], holidayAttend: []
  };
  const at = new Date(TODAY + 'T19:00:00');
  class FakeDate extends Date {
    constructor(...a) { if (!a.length) super(at.getTime()); else super(...a); }
    static now() { return at.getTime(); }
  }
  const ctx = { window: {}, console, Date: FakeDate, JSON, Math, Object, Array, String, Number, isFinite, parseInt, parseFloat, RegExp, Error, Set };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(eng, ctx);
  return { H: ctx.createAtomAPI(M, {}).H, M };
}

console.log('\n1) the child count — whole-month children only');
{
  const kid = (id, extra) => Object.assign({ StudentID: id, NameTH: id, Nickname: id, Class: 'Nursery 1', Status: 'ACTIVE' }, extra);
  const { H } = boot({ students: [
    kid('S-ALL', { EnrollDate: '2026-01-10' }),               // here all month
    kid('S-SUN', { EnrollDate: '2026-11-01' }),               // started on the Sunday before the first school day
    kid('S-MON', { EnrollDate: '2026-11-02' }),               // started ON the first school day (Mon 2)
    kid('S-JOIN', { EnrollDate: '2026-11-10' }),              // กอบบุญ / ใบเฟิร์น: joined mid-month, came every day after
    kid('S-LEFT', { EnrollDate: '2025-06-01', EndDate: '2026-11-30' }),   // last day = the last school day → whole month
    kid('S-AWAY', { EnrollDate: '2025-06-01' })               // here, but away 6 days → the old rule still applies
  ], studentLeaves: ['03', '04', '05', '06', '09', '10'].map(d => ({ StudentID: 'S-AWAY', Date: '2026-11-' + d })) });
  const r = H.ratedChildCount({ month: '2026-11' });
  const by = id => r.students.find(s => s.studentId === id) || {};
  eq('whole month, started before the first school day → counted', [by('S-ALL').rated, by('S-SUN').rated, by('S-MON').rated], [true, true, true]);
  eq('🔴 joined on the 10th → NOT counted, and says why', [by('S-JOIN').rated, by('S-JOIN').part], [false, 'joined']);
  eq('a last day on the last school day of the month is still a whole month', by('S-LEFT').rated, true);
  eq('away 6 days → not counted (unchanged)', [by('S-AWAY').rated, by('S-AWAY').part], [false, '']);
  eq('rated total = 4 of 6', [r.total, r.rated, r.excluded], [6, 4, 2]);
}
{
  const { H } = boot({ students: [
    { StudentID: 'S-GONE', NameTH: 'x', Class: 'Nursery 1', Status: 'ACTIVE', EnrollDate: '2025-06-01', EndDate: '2026-11-30' },
    { StudentID: 'S-MID', NameTH: 'y', Class: 'Nursery 1', Status: 'ACTIVE', EnrollDate: '2025-06-01', EndDate: '2026-11-27' }
  ] });
  // the month as seen from the start of December — a child whose last day was the 27th left mid-month
  const r = H.ratedChildCount({ month: '2026-11' });
  const mid = r.students.find(s => s.studentId === 'S-MID');
  eq('🔴 left on Fri 27 (school ran to Mon 30) → NOT counted', mid ? [mid.rated, mid.part] : 'not listed (ended — not counted either way)', mid ? [false, 'left'] : 'not listed (ended — not counted either way)');
}

console.log('\n2) a half-day leave on a day the teacher came in');
{
  const { H } = boot({
    history: [{ Date: '2026-11-06', StaffID: 'T1', In: '06:49', Out: '12:23', Late: 0 },
              { Date: '2026-11-05', StaffID: 'T1', In: '06:50', Out: '18:02', Late: 0 }],
    leaves: [{ LeaveID: 'L1', StaffID: 'T1', Type: 'ลากิจ', StartDate: '2026-11-06', EndDate: '2026-11-06', Days: 0.5, HalfDay: 'PM', Status: 'APPROVED' }]
  });
  const d = H.staffAttendanceMonth({ staffId: 'ADM', month: '2026-11' });
  const me = (d.staff || []).find(x => x.staffId === 'T1') || {};
  eq('🔴 ครูก้อย 6/11: ลา 0.5 (was 0)', me.leaveDays, 0.5);
  const day = (me.days || []).find(x => x.date === '2026-11-06') || {};
  eq('...the day is still a day she came in, with the half leave on it', [day.status, !!day.leaveHalf], ['IN', true]);
}

console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
