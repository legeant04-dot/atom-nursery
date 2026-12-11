/**
 * tools/test_staff_schedule.js — one person's own week, and whether their OT counts (2026-12-11).
 *   node tools/test_staff_schedule.js
 *
 * docs/STAFF_SCHEDULE_SPEC.md. ครูเอสเธอร์ works Mon–Thu 09:30–13:30 from 1 Dec 2026, is excused on
 * meeting (Big Cleaning) Saturdays and has no OT at all. Before this she was measured against her
 * group's 08:00 and recorded ~90 minutes late every day she came in on time.
 *
 *   A  atomWorkday_ — whose day it is (the one rule; GAS and the engine both ask it)
 *   B  lateness against HER hours, from the start date only; a non-working day is time-only
 *   C  ☑ คิด OT unticked → no OT of any kind (evening, admin manual, holiday) · own rate wins
 *   D  leave counts working days only — for everybody
 *   E  the staff form's seven fields are checked once, on both sides (atomStaffWorkPatch_)
 *   F  Apps Script — the code that runs live — says the same
 */
const fs = require('fs'), path = require('path'), vm = require('vm');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const code_ = fn => { try { fn(); return 'ALLOWED'; } catch (e) { return String(e.apiCode || e.code || e.message); } };
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

const ESTHER = { StaffID: 'E1', NameTH: 'ครูเอสเธอร์', Nickname: 'เอสเธอร์', Role: 'Teacher', PositionLevel: 'Staff', Department: 'N1',
  Status: 'ACTIVE', StartDate: '2024-01-01', RequireCheckin: true, StaffGroup: 'G',
  WorkDays: '1,2,3,4', WorkStartTime: '09:30', WorkEndTime: '13:30', WorkStartDate: '2026-12-01', WorkSkipBigCleaning: 'YES', EnableOT: 'NO' };
const T1 = { StaffID: 'T1', NameTH: 'ครูหนึ่ง', Nickname: 'หนึ่ง', Role: 'Teacher', PositionLevel: 'Staff', Department: 'N1',
  Status: 'ACTIVE', StartDate: '2024-01-01', RequireCheckin: true, StaffGroup: 'G', OTRate: '150' };
const ADM = { StaffID: 'ADM', NameTH: 'แอดมิน', Role: 'Admin', PositionLevel: 'Admin', Status: 'ACTIVE' };

function boot(nowISO, over) {
  const M = Object.assign({
    config: { Plans: [], LeaveQuota: {}, BigCleaningDays: ['2026-12-19'], StaffOTHourlyRate: '100', LateGraceMinutes: '0', GPS_Lat: '13.7', GPS_Lng: '100.5', Radius: '500',
      DefaultCheckInTime: '08:00', DefaultCheckOutTime: '17:00' },
    staff: [Object.assign({}, ESTHER), Object.assign({}, T1), Object.assign({}, ADM)],
    staffGroups: [{ GroupName: 'G', CheckInTime: '08:00', CheckOutTime: '13:00' }],
    holidays: [], students: [], parents: [], userLinks: [], leaves: [], payments: [], otDaily: [],
    studentCharges: [], prepayments: [], paymentSlips: [], checkinStudent: [], journals: [], comments: [],
    workSchedule: [], staffAttendanceToday: [], staffAttendanceHistory: [],
    payroll: [], payrollConfig: {}, studentLeaves: [], absenceLog: [], dspmCriteria: [], activityLog: [],
    announcements: [], notifications: [], vaccines: [], growth: [], growthRecords: [], assessments: [],
    classChanges: [], timeRequests: [], adminInbox: [], foodMenus: [], foodItems: [], surveys: [],
    surveyResponses: [], injuries: [], insurance: [], bigCleaning: [], departments: [], permissions: {},
    feed: [], calendar: [], classes: [], studentAttendanceToday: [], studentCheckins: [], otRecords: []
  }, over || {});
  const at = new Date(nowISO);
  class FakeDate extends Date {
    constructor(...a) { if (!a.length) super(at.getTime()); else super(...a); }
    static now() { return at.getTime(); }
  }
  const ctx = { window: {}, console, Date: FakeDate, JSON, Math, Object, Array, String, Number, isFinite, parseInt, parseFloat, RegExp, Error, Set };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(R('webapp/engine.js'), ctx);
  const H = ctx.createAtomAPI(M, {}).H;
  // standing in the school yard — the geofence is not what this suite is about
  ['staffCheckin', 'staffCheckout'].forEach(k => { const f = H[k]; H[k] = q => f(Object.assign({ lat: 13.7, lng: 100.5, acc: 5 }, q)); });
  return { H, M, ctx };
}

// 2026-12: Mon 7 · Thu 10 · Fri 11 · Sat 12 · Mon 30 Nov is before her start date · Sat 19 = meeting day
console.log('\nA) atomWorkday_ — whose day it is');
{
  const { ctx } = boot('2026-12-10T09:00:00');
  const W = (date, over) => ctx.atomWorkday_(Object.assign({ date, workDays: '1,2,3,4', workFrom: '2026-12-01',
    workIn: '09:30', workOut: '13:30', skipBigClean: 'YES', bigCleaning: false }, over || {}));
  eq('Thursday is hers, at her hours', [W('2026-12-10').works, W('2026-12-10').checkIn, W('2026-12-10').checkOut], [true, '09:30', '13:30']);
  eq('Friday is not — OFFDAY', [W('2026-12-11').works, W('2026-12-11').why], [false, 'OFFDAY']);
  eq('🔴 before the start date nothing changed (30 Nov = the old rule, group hours)', [W('2026-11-30').custom, W('2026-11-30').works, W('2026-11-30').checkIn], [false, true, '']);
  eq('a meeting Saturday she is excused from', [W('2026-12-19', { bigCleaning: true }).works, W('2026-12-19', { bigCleaning: true }).why], [false, 'BIGCLEAN_OFF']);
  eq('...and one she is not excused from is a working day', W('2026-12-19', { bigCleaning: true, skipBigClean: '' }).works, true);
  eq('nobody else changes: blank WorkDays = Mon–Fri', [ctx.atomWorkday_({ date: '2026-12-11' }).works, ctx.atomWorkday_({ date: '2026-12-12' }).why], [true, 'WEEKEND']);
  eq('days are read leniently and never invented', ctx.atomWorkDaysList_(' 4,1, 2 ,9,x,1 ').join(','), '1,2,4');
}

console.log('\nB) lateness against her own hours');
{
  let b = boot('2026-12-10T09:31:00');
  eq('🔴 Thu 09:31 is 1 minute late — not 91', b.H.staffCheckin({ staffId: 'E1' }).lateMinutes, 1);
  b = boot('2026-12-07T09:30:00');
  eq('Mon 09:30 is on time', b.H.staffCheckin({ staffId: 'E1' }).lateMinutes, 0);
  b = boot('2026-12-11T10:15:00');
  eq('Fri (not her day) — check-in allowed, time only, no lateness', b.H.staffCheckin({ staffId: 'E1' }).lateMinutes, 0);
  eq('...and no early-leave either', boot('2026-12-11T11:00:00', { staffAttendanceToday: [{ StaffID: 'E1', CheckIn: '10:15', Status: 'IN' }] })
    .H.staffCheckout({ staffId: 'E1' }).earlyMinutes, 0);
  b = boot('2026-11-30T09:30:00');
  eq('🔴 30 Nov (before เริ่มใช้) is still measured against the group 08:00', b.H.staffCheckin({ staffId: 'E1' }).lateMinutes, 90);
  b = boot('2026-12-10T08:05:00');
  eq('CONTROL: a teacher on the group is unchanged (08:05 = 5 late)', b.H.staffCheckin({ staffId: 'T1' }).lateMinutes, 5);
}

console.log('\nC) ☑ คิด OT');
{
  const today = [{ StaffID: 'E1', CheckIn: '09:30', Status: 'IN' }, { StaffID: 'T1', CheckIn: '08:00', Status: 'IN' }];
  const b = boot('2026-12-10T14:30:00', { staffAttendanceToday: today });
  eq('🔴 Esther (OT off) staying to 14:30 earns no OT', b.H.staffCheckout({ staffId: 'E1' }).otMinutes, 0);
  eq('CONTROL: a teacher with OT on does (group end 13:00 → 90 min)', b.H.staffCheckout({ staffId: 'T1' }).otMinutes, 90);
  eq('🔴 the admin cannot add OT for her by hand', code_(() => b.H.adminAddOT({ staffId: 'ADM', targetStaffId: 'E1', hours: 2 })), 'OT_OFF');
  const before = b.M.otRecords.length;
  eq('🔴 ...nor holiday OT — the whole request is refused', code_(() => b.H.adminAddHolidayOT({ staffId: 'ADM', staffIds: ['T1', 'E1'], date: '2026-12-12', amounts: { T1: 500, E1: 500 }, note: 'จัดห้อง' })), 'OT_OFF');
  eq('...and nothing was written for anybody', b.M.otRecords.length, before);
  b.H.adminAddOT({ staffId: 'ADM', targetStaffId: 'T1', hours: 2 });
  const rec = b.M.otRecords[b.M.otRecords.length - 1];
  eq('own rate 150 wins over the school\'s 100 (2 h = ฿300)', [rec.Rate, rec.Amount], [150, 300]);
  ok_('the refusal names the person and says where to switch it on', /เอสเธอร์ ไม่คิด OT — เปิดได้ที่ข้อมูลพนักงาน/.test(b.ctx.atomOtOffMsg_(ESTHER)));
  eq('blank EnableOT = on (everybody before the box existed)', [b.ctx.atomOtEnabled_({}), b.ctx.atomOtEnabled_({ EnableOT: '' }), b.ctx.atomOtEnabled_({ EnableOT: false }), b.ctx.atomOtEnabled_({ EnableOT: 'NO' })], [true, true, false, false]);
}

console.log('\nD) leave counts working days only — for everybody');
{
  const b = boot('2026-12-01T09:00:00', { holidays: [{ Date: '2026-12-09', NameTH: 'หยุดทั้งวัน' }, { Date: '2026-12-15', NameTH: 'ครึ่งวัน', StartTime: '08:00', EndTime: '12:00' }] });
  eq('🔴 Esther Mon 7 → Fri 11 = Mon, Tue, Thu (Wed is a holiday, Fri is not hers)', b.H.submitLeave({ staffId: 'E1', type: 'ลากิจ', startDate: '2026-12-07', endDate: '2026-12-11', reason: 'x' }).days, 3);
  eq('🔴 a leave on her day off alone is refused — it would record an absence that never was', code_(() => b.H.submitLeave({ staffId: 'E1', type: 'ลากิจ', startDate: '2026-12-18', endDate: '2026-12-18', reason: 'x' })), 'NOT_A_WORKDAY');
  eq('everybody: Mon 14 → Sun 20 = 6 — Mon–Fri (a half-day holiday still counts) + the meeting Saturday 19th', b.H.submitLeave({ staffId: 'T1', type: 'ลากิจ', startDate: '2026-12-14', endDate: '2026-12-20', reason: 'x' }).days, 6);
  eq('a weekend-only leave is refused for everybody', code_(() => b.H.submitLeave({ staffId: 'T1', type: 'ลากิจ', startDate: '2026-12-26', endDate: '2026-12-27', reason: 'x' })), 'NOT_A_WORKDAY');
  eq('half a day on a working day is 0.5', b.H.submitLeave({ staffId: 'T1', type: 'ลากิจ', startDate: '2026-12-22', endDate: '2026-12-22', reason: 'x', halfDay: 'AM' }).days, 0.5);
}

console.log('\nE) the staff form\'s fields, checked once (atomStaffWorkPatch_)');
{
  const { ctx } = boot('2026-12-10T09:00:00');
  const P = d => { const x = Object.assign({}, d); const bad = ctx.atomStaffWorkPatch_(x); return bad ? 'BAD' : x; };
  eq('Esther\'s row normalises', P({ WorkDays: '4,1,2,3', WorkStartTime: '9:30', WorkEndTime: '13:30', WorkStartDate: '2026-12-01', WorkSkipBigCleaning: true, EnableOT: 'NO', OTRate: 100 }),
    { WorkDays: '1,2,3,4', WorkStartTime: '09:30', WorkEndTime: '13:30', WorkStartDate: '2026-12-01', WorkSkipBigCleaning: 'YES', EnableOT: 'NO', OTRate: '' });
  eq('end before start is refused', P({ WorkDays: '1', WorkStartTime: '13:30', WorkEndTime: '09:30', WorkStartDate: '2026-12-01' }), 'BAD');
  eq('one time without the other is refused', P({ WorkDays: '1', WorkStartTime: '09:30', WorkEndTime: '', WorkStartDate: '2026-12-01' }), 'BAD');
  eq('own days need a start date', P({ WorkDays: '1', WorkStartDate: '' }), 'BAD');
  eq('a negative rate is refused', P({ EnableOT: 'YES', OTRate: -5 }), 'BAD');
  eq('0 is the school\'s rate (blank), never ฿0', P({ EnableOT: 'YES', OTRate: 0 }).OTRate, '');
  eq('a save without these keys touches none of them', P({ NameTH: 'x' }), { NameTH: 'x' });
}

console.log('\nF) Apps Script — the code that runs live');
{
  const H = require(path.join(__dirname, 'gas_test_harness.js'));
  const ctx = H(['Config', 'Db', 'Checkin', 'Audit', 'Code', 'Leave', 'Staff', 'OtStaff']);
  const out = ctx.run(function () {
    var main = SpreadsheetApp.create('MAIN'), hr = SpreadsheetApp.create('HR');
    PropertiesService.getScriptProperties().setProperty('WB_MAIN_ID', main.getId());
    PropertiesService.getScriptProperties().setProperty('WB_HR_ID', hr.getId());
    var sc = main.insertSheet('SCHOOL_CONFIG'); sc.appendRow(['Key', 'Value']); sc.appendRow(['BigCleaningDays', '2026-12-19']);
    var ho = main.insertSheet('HOLIDAYS'); ho.appendRow(['Date', 'NameTH', 'NameEN', 'Recurring', 'StartTime', 'EndTime']);
    ho.appendRow(['2026-12-09', 'หยุด', '', '', '', '']);
    main.insertSheet('AUDIT_LOG').appendRow(['Timestamp', 'UserID', 'Action', 'Sheet', 'Ref']);
    var s = hr.insertSheet('STAFF');
    s.appendRow(['StaffID', 'Name', 'Nickname', 'Role', 'Status', 'StaffGroup', 'WorkDays', 'WorkStartTime', 'WorkEndTime', 'WorkStartDate', 'WorkSkipBigCleaning', 'EnableOT', 'OTRate']);
    s.appendRow(['E1', 'ครูเอสเธอร์', 'เอสเธอร์', 'Teacher', 'ACTIVE', 'G', '1,2,3,4', '09:30', '13:30', '2026-12-01', 'YES', 'NO', '']);
    s.appendRow(['T1', 'ครูหนึ่ง', 'หนึ่ง', 'Teacher', 'ACTIVE', 'G', '', '', '', '', '', '', '150']);
    var r = {};
    r.wdFri = staffWorkday_('E1', '2026-12-11').why;
    r.wdThu = staffWorkday_('E1', '2026-12-10').checkIn;
    r.sched = staffSchedule_('E1', new Date('2026-12-10T00:00:00'));
    r.leave = leaveWorkDays_('E1', '2026-12-07', '2026-12-11', '');
    try { leaveWorkDays_('E1', '2026-12-18', '2026-12-18', ''); r.leaveOff = 'ALLOWED'; } catch (e) { r.leaveOff = e.apiCode || e.code; }
    try { handleSaveStaff({ staffId: 'T1', data: { WorkDays: '1', WorkStartTime: '14:00', WorkEndTime: '09:00', WorkStartDate: '2026-12-01' } }); r.badSave = 'ALLOWED'; } catch (e) { r.badSave = e.apiCode || e.code; }
    handleSaveStaff({ staffId: 'T1', data: { EnableOT: 'NO', OTRate: 150 } });
    var t1 = readObjects_(sheet_(getHrSpreadsheet_(), 'STAFF')).filter(function (x) { return x.StaffID === 'T1'; })[0];
    r.saved = [atomOtEnabled_(t1), String(t1.OTRate == null ? '' : t1.OTRate)];   // 'NO' on a sheet, false on Postgres — the same answer
    r.rate = otRateForStaff_({ StaffID: 'X', OTRate: '175' });
    return JSON.stringify(r);
  });
  const r = JSON.parse(out);
  eq('Friday is not Esther\'s day', r.wdFri, 'OFFDAY');
  eq('Thursday is, at 09:30', r.wdThu, '09:30');
  eq('🔴 her schedule is her own hours, not the group\'s', r.sched, { checkIn: '09:30', checkOut: '13:30' });
  eq('🔴 leave Mon 7 → Fri 11 = 3 (Wed holiday, Fri off)', r.leave, 3);
  eq('a leave on her day off is refused', r.leaveOff, 'NOT_A_WORKDAY');
  eq('a bad schedule is refused on save', r.badSave, 'BAD_INPUT');
  eq('OT off is stored as off and clears the rate', r.saved, [false, '']);
  eq('own rate in GAS too', r.rate, 175);
}

console.log('\nG) wiring');
{
  const routes = R('server/routes.js'), staff = R('src/Staff.gs'), cfg = R('src/Config.gs'), harness = R('tools/gas_test_harness.js');
  ['atomWorkday_', 'atomWorkDaysList_', 'atomOtEnabled_', 'atomOtOffMsg_', 'atomOwnOtRate_', 'atomStaffWorkPatch_'].forEach(n =>
    ok_('the fast host lifts ' + n, routes.indexOf("'" + n + "'") >= 0 && harness.indexOf("'" + n + "'") >= 0));
  ok_('the columns are declared on STAFF', /'WorkDays', 'WorkStartTime', 'WorkEndTime', 'WorkStartDate', 'WorkSkipBigCleaning',\s*[\s\S]{0,400}'EnableOT', 'OTRate'\]/.test(cfg));
  ok_('...and ensured on save (a missing column drops the field in silence)', /'WorkDays', 'WorkStartTime', 'WorkEndTime', 'WorkStartDate', 'WorkSkipBigCleaning', 'EnableOT', 'OTRate'\]\); \} catch/.test(staff));
  ok_('leave saves read the holidays they now skip', /submitLeave: \{ fn: 'handleSubmitLeave', reads: \['STAFF', 'HOLIDAYS'/.test(routes) && /editLeave:\s+\{ fn: 'handleEditLeave', reads: \['LEAVE_REQUEST', 'STAFF', 'HOLIDAYS'\]/.test(routes));
}

console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
