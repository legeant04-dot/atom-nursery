/**
 * tools/test_holiday_year.js — 📅 "ทุกปี" becomes rows of the year's own · 🏖️ families told the school day before (2026-12-30)
 *   node tools/test_holiday_year.js
 *
 * 🔴 The tick had been stored since the first version and read by nothing: on 1 Jan 2027 the school was "open",
 * families could check in and staff who stayed home were absent. Every rule asks HOLIDAYS for the exact date, so
 * the proof here is the row — and isHolidayDate_'s own answer for it — not the plan that proposes it.
 */
'use strict';
const path = require('path'), fs = require('fs'), vm = require('vm');
let pass = 0, fail = 0;
const eq = (l, g, w) => { const o = JSON.stringify(g) === JSON.stringify(w); console.log((o ? '  ok   ' : '  FAIL ') + l + (o ? '' : '\n    got=' + JSON.stringify(g) + '\n   want=' + JSON.stringify(w))); o ? pass++ : fail++; };
const code = f => { try { f(); return 'ok'; } catch (e) { return e.code || e.apiCode || e.message; } };
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const { createAtomAPI } = require(path.join(__dirname, '..', 'webapp', 'engine.js'));
const h = (Date, NameTH, Recurring, x) => Object.assign({ Date, NameTH, NameEN: 'en ' + NameTH, Recurring, StartTime: '', EndTime: '' }, x || {});
// the school's real list on 30 Dec 2026
const LIVE = () => [h('2026-01-01', 'วันขึ้นปีใหม่', true), h('2026-04-13', 'วันสงกรานต์', true), h('2026-04-14', 'วันสงกรานต์', true), h('2026-04-15', 'วันสงกรานต์', 'true'),
  h('2026-05-01', 'วันแรงงานแห่งชาติ', 'false'), h('2026-05-04', 'วันฉัตรมงคล', true), h('2026-06-03', 'ราชินี', true), h('2026-07-28', 'ร.10', true), h('2026-07-29', 'วันอาสาฬหบูชา', false),
  h('2026-08-12', 'วันแม่', true), h('2026-08-19', 'ไฟฟ้าดับ', false, { StartTime: '07:00', EndTime: '12:00' }), h('2026-10-13', 'วันนวมินทรมหาราช', true), h('2026-10-23', 'วันปิยมหาราช', false),
  h('2026-12-07', 'วันชาติ', false), h('2026-12-10', 'วันรัฐธรรมนูญ', true), h('2026-12-31', 'วันสิ้นปี', true), h('2027-02-22', 'ชดเชยวันมาฆบูชา', false), h('2027-05-03', 'ชดเชยวันแรงงานแห่งชาติ', false), h('2027-12-06', 'ชดเชยวันชาติ', false)];
const mk = hol => { const M = { holidays: hol, students: [], staff: [], payments: [], prepayments: [], otDaily: [], activityLog: [], config: {} }; return { M, H: createAtomAPI(M).H }; };
const plan = (H, y) => H.holidayYearPlan({ year: y }).items, ds = a => a.map(x => x.date);

console.log('1) the school’s own list → 2570');
{ const { M, H } = mk(LIVE()), before = JSON.stringify(M.holidays);
  eq('🔴 the 11 yearly days, none on a weekend, the unticked ones left out', ds(plan(H, '2027')), ['2027-01-01', '2027-04-13', '2027-04-14', '2027-04-15', '2027-05-04', '2027-06-03', '2027-07-28', '2027-08-12', '2027-10-13', '2027-12-10', '2027-12-31']);
  eq('asking changes nothing', JSON.stringify(M.holidays), before);
  const r = H.addHolidayYear({ year: '2027' });
  eq('added, each ticked yearly so 2571 can be copied from it', [r.added, M.holidays.filter(x => x.Date.startsWith('2027-') && x.Recurring === true).length], [11, 11]);
  eq('🔴 a second press adds nothing', [H.addHolidayYear({ year: '2027' }).added, plan(H, '2027')], [0, []]);
  eq('the old year is untouched', JSON.stringify(M.holidays.slice(0, LIVE().length)), before);
  eq('🔴 the rule the app really asks says closed', [mk(LIVE()).H, H].map(x => !!x.schoolDay({ date: '2027-01-01' }).closedForStudents), [false, true]); }

console.log('2) Saturday and Sunday');
{ const { M, H } = mk([h('2027-01-01', 'วันขึ้นปีใหม่', true)]);                    // 1 Jan 2028 is a Saturday
  eq('🔴 the day itself AND a substitute on Monday', plan(H, '2028').map(x => [x.date, x.nameTH, x.sub, x.recurring]), [['2028-01-01', 'วันขึ้นปีใหม่', false, true], ['2028-01-03', 'ชดเชยวันขึ้นปีใหม่', true, false]]);
  H.addHolidayYear({ year: '2028' }); eq('...and the substitute is not repeated the year after', ds(plan(H, '2029')), ['2029-01-01']);
  eq('nothing left to add', plan(H, '2028'), []); }
{ const s = mk([h('2023-04-13', 'วันสงกรานต์', true), h('2023-04-14', 'วันสงกรานต์', true), h('2023-04-15', 'วันสงกรานต์', true)]).H;   // 2024: Sat Sun Mon
  eq('🔴 สงกรานต์ on Sat+Sun+Mon → two substitutes, Tuesday and Wednesday', ds(plan(s, '2024').filter(x => x.sub)), ['2024-04-16', '2024-04-17']);
  s.addHolidayYear({ year: '2024', dates: ['2024-04-13', '2024-04-14', '2024-04-15', '2024-04-16'] });
  eq('the school can untick one', ds(plan(s, '2024')), ['2024-04-17']); }
{ const s = mk([h('2027-12-31', 'วันสิ้นปี', true), h('2027-01-01', 'วันขึ้นปีใหม่', true)]).H;                                      // 31 Dec 2028 Sunday, 1 Jan 2029 Monday
  eq('a substitute steps over new year’s day into the next year', ds(plan(s, '2028').filter(x => x.subFor === '2028-12-31')), ['2029-01-02']); }
{ const s = mk([h('2026-05-01', 'วันแรงงาน', true), h('2027-05-03', 'ชดเชยวันแรงงาน', false)]).H;                                 // 1 May 2027 Saturday
  eq('🔴 a substitute the school typed itself is not given twice', ds(plan(s, '2027')), ['2027-05-01']); }
{ const s = mk([h('2027-01-02', 'ครึ่งวัน', true, { StartTime: '07:00', EndTime: '12:00' }), h('2024-02-29', 'อธิกวาร', true)]).H;   // 2 Jan 2028 Sunday
  eq('a half day keeps its hours and earns no substitute', plan(s, '2028').filter(x => x.nameTH.includes('ครึ่งวัน')).map(x => [x.date, x.startTime]), [['2028-01-02', '07:00']]);
  eq('29 February is skipped in an ordinary year', ds(plan(s, '2027')), []); }
{ const { M, H } = mk([h('2026-12-10', 'รธน', true), h('2027-12-10', 'รธน', false)]);
  eq('unticked in the latest year → the older tick no longer counts', plan(H, '2028'), []);
  eq('nonsense years are refused', [code(() => H.addHolidayYear({ year: '2570x' })), code(() => H.holidayYearPlan({}))], ['BAD_INPUT', 'BAD_INPUT']);
  eq('no row was written by a refusal', M.holidays.length, 2); }

console.log('3) who may');
{ const GATE = require(path.join(__dirname, '..', 'server', 'gate.js')), g = (a, role) => code(() => GATE.identity(a, { year: '2027' }, { uid: 'U', role, linkedId: 'X' }, {}));
  eq('🔒 admin only', ['holidayYearPlan', 'addHolidayYear'].map(a => [g(a, 'Teacher'), g(a, 'Parent'), g(a, 'Admin')]), Array(2).fill(['NO_PERMISSION', 'NO_PERMISSION', 'ok']));
  eq('the write takes the lock, the read does not', [GATE.isMutating('addHolidayYear'), GATE.isMutating('holidayYearPlan')], [true, false]);
  eq('the client forgets its cached holidays after it', /holidays:\s+\/\^\(add\|remove\|edit\)Holiday\|/.test(R('webapp/api.js')), true); }

console.log('4) the daily run — the real src/Holidays.gs');
const box = o => { const cfg = o.cfg || { NotifyParentHoliday: 'app' }, props = o.props || {}, eng = mk(o.hol);
  const c = { BELL: [], PUSH: [], ADMIN: [], CALLS: [], props, eng, Logger: { log: () => {} }, Date: class extends Date { constructor(...a) { a.length ? super(...a) : super(o.today + 'T11:15:00+07:00'); } },
    dateStr_: d => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }), timeStr_: () => '', ymdCell_: v => String(v || '').slice(0, 10),
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] == null ? null : props[k], setProperty: (k, v) => { props[k] = v; } }) },
    withWriteLock_: (n, f) => { if (o.busy) throw new Error('BUSY'); return f(); }, holidayWrite_: (a, p) => { c.CALLS.push(p); return eng.H[a](p); }, inboxAdd_: (k, t) => c.ADMIN.push(t),
    getMainSpreadsheet_: () => 0, sheet_: (s, n) => n, readObjects_: n => n === 'HOLIDAYS' ? eng.M.holidays : (o.kids || [{ StudentID: 'S1', Status: 'ACTIVE' }]),
    getConfig_: (k, d) => cfg[k] == null || cfg[k] === '' ? d : cfg[k], inboxAddStudent_: (k, t, r, s) => c.BELL.push([s, t]), lineFlexPush_: (u, f) => { c.PUSH.push([u, f.altText]); return true; } };
  vm.createContext(c); const line = R('src/Line.gs'), bd = R('src/Birthday.gs');
  vm.runInContext(/var LINE_TOPIC_KEYS_ = \{[\s\S]*?\n\};/.exec(line)[0] + /function notifyChannels_\([\s\S]*?\n\}/.exec(line)[0] + bd + R('src/Holidays.gs') + ';studentParentUids_=function(){return ["U1"];};', c); return c; };
{ const c = box({ today: '2027-11-01', hol: [h('2026-12-31', 'วันสิ้นปี', true), h('2027-01-01', 'วันขึ้นปีใหม่', true), h('2027-12-31', 'วันสิ้นปี', true)] });
  c.holidayDaily_(); eq('🔴 1 November: next year is put in, and the admin is told once', [c.CALLS.map(x => x.year), c.ADMIN.length, /ปี 2571 ให้แล้ว 4 วัน/.test(c.ADMIN[0])], [['2027', '2028'], 1, true]);
  c.eng.M.holidays = c.eng.M.holidays.filter(x => x.Date !== '2028-01-03'); c.holidayDaily_();
  eq('🔴 a day the admin deleted is not put back tomorrow', [c.CALLS.length, c.eng.M.holidays.some(x => x.Date === '2028-01-03')], [2, false]); }
{ const c = box({ today: '2027-01-04', hol: LIVE() }); c.holidayDaily_();
  eq('any other month: only what is left of this year', [c.CALLS.map(x => x.year), c.eng.M.holidays.some(x => x.Date === '2027-01-01'), c.eng.M.holidays.some(x => x.Date === '2027-04-13')], [['2027'], false, true]); }
{ const c = box({ today: '2027-11-01', hol: LIVE(), busy: true }); c.holidayDaily_(); eq('the database busy → not marked done, tried again tomorrow', c.props.HOL_YEARS == null, true); }
{ const hol = LIVE().concat([h('2027-01-01', 'วันขึ้นปีใหม่', true)]), kids = [{ StudentID: 'S1', Status: 'ACTIVE' }, { StudentID: 'S2', Status: 'PAUSED' }, { StudentID: 'S3', Status: 'WITHDRAWN' }, { StudentID: 'S4', Status: 'ACTIVE', EndDate: '2026-12-20' }];
  const run = (today, x) => { const c = box({ today, hol, kids, props: { HOL_YEARS: '2026,2027' }, ...x }); c.holidayDaily_(); return c; };
  const c = run('2026-12-30');
  eq('🔴 one message for the whole break, with the day it reopens', c.BELL, [['S1', '🏖️ แจ้งวันหยุด: 31 ธ.ค. วันสิ้นปี · 1 ม.ค. วันขึ้นปีใหม่ — เปิดเรียนวันจันทร์ที่ 4 ม.ค. 2570']]);
  eq('📱 only → no LINE is spent', c.PUSH.length, 0);
  c.holidayDaily_(); eq('the trigger firing twice does not send twice', c.BELL.length, 1);
  eq('nothing on the holiday itself, nor before an ordinary weekend', [run('2026-12-31').BELL.length, run('2027-01-08').BELL.length], [0, 0]);
  eq('a Friday before a Monday holiday counts as the day before', run('2027-02-19').BELL.length, 1);
  eq('a half day tomorrow names its hours', /19 ส\.ค\. ไฟฟ้าดับ · หยุดเวลา 07:00–12:00/.test((run('2026-08-18').BELL[0] || [])[1]), true);
  eq('🔴 not ticked → nothing at all', run('2026-12-30', { cfg: {} }).BELL.length, 0);
  eq('💬 ticked → the same words on LINE', run('2026-12-30', { cfg: { NotifyParentHoliday: 'line' } }).PUSH, [['U1', c.BELL[0][1]]]); }
eq('it rides on a trigger that is already installed', /freezeSkip_\('digestMorning_'\)\) return;[^\n]*\n[^\n]*\n\s*try \{ if \(typeof holidayDaily_ === 'function'\) holidayDaily_\(\)/.test(R('src/Notify.gs')), true);
console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
