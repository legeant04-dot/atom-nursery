/* tools/test_student_leave_lock.js — การลาของนักเรียน (ผอ. 17/12/26)
 *   node tools/test_student_leave_lock.js
 *
 * "วันปัจจุบันหรืออนาคตที่ลาสามารถลบ/แก้ไขได้ ส่วนวันที่ผ่านมาแล้วลบ/แก้ไขไม่ได้" — and the ผอ. chose to
 * lock it in the SYSTEM, not just the buttons. So the three admin writes are checked where they run:
 * src/Parent.gs (Apps Script AND the fast host, which runs the same functions) and webapp/engine.js. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
let pass = 0, fail = 0;
const ok_ = (n, c) => { console.log((c ? '  ok   ' : '  FAIL ') + n); c ? pass++ : fail++; };
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const p2 = n => String(n).padStart(2, '0');
const day = off => { const d = new Date(); d.setDate(d.getDate() + off); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); };
const Y = day(-1), T = day(0), F = day(2);

/* ---- src/Parent.gs ------------------------------------------------------------------------------ */
function gas(rows) {
  const sh = { rows: rows.map(r => Object.assign({}, r)), deleted: [], deleteRow(r) { this.deleted.push(r); } };
  const ctx = {
    console, Utilities: { formatDate: (d, tz, f) => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) },
    apiError_: (code, msg) => { const e = new Error(msg); e.apiCode = code; return e; },
    getMainSpreadsheet_: () => ({}), sheet_: () => sh,
    findObject_: (s, fn) => { const i = s.rows.findIndex(fn); return i < 0 ? null : Object.assign({ _row: i + 2 }, s.rows[i]); },
    readObjects_: s => s.rows.map((r, i) => Object.assign({ _row: i + 2 }, r)),
    updateRow_: (s, row, patch) => { sh.patched = patch; }
  };
  vm.createContext(ctx);
  vm.runInContext(R('src/Parent.gs'), ctx);
  vm.runInContext('function dateStr_(d){ return Utilities.formatDate(d, "", "yyyy-MM-dd"); }', ctx);
  return { ctx, sh };
}
const code = fn => { try { fn(); return 'OK'; } catch (e) { return e.apiCode || e.message; } };
const ROWS = [
  { LeaveID: 'LP', StudentID: 'S1', Date: Y, Type: 'ลาป่วย', GroupID: 'G1' },
  { LeaveID: 'LT', StudentID: 'S1', Date: T, Type: 'ลาป่วย', GroupID: 'G1' },
  { LeaveID: 'LF', StudentID: 'S1', Date: F, Type: 'ลากิจ' },
  { LeaveID: 'LD', StudentID: 'S1', Date: new Date(Y + 'T09:00:00'), Type: 'ลากิจ' }   // a Sheets cell read back as a Date
];
console.log('1) src/Parent.gs — Apps Script and the fast host');
{ let g = gas(ROWS);
  ok_('edit a past day → PAST_LOCKED', code(() => g.ctx.handleEditStudentLeave({ leaveId: 'LP', reason: 'x' })) === 'PAST_LOCKED');
  ok_('...and nothing was written', !g.sh.patched);
  ok_('edit a past day held as a Date object → PAST_LOCKED', code(() => g.ctx.handleEditStudentLeave({ leaveId: 'LD', reason: 'x' })) === 'PAST_LOCKED');
  ok_('edit today → OK', code(() => g.ctx.handleEditStudentLeave({ leaveId: 'LT', type: 'ลากิจ' })) === 'OK');
  g = gas(ROWS);
  ok_('edit a future day → OK', code(() => g.ctx.handleEditStudentLeave({ leaveId: 'LF', date: T, type: 'ขาด', reason: 'r' })) === 'OK');
  ok_('...type, date and reason all saved', g.sh.patched && g.sh.patched.Type === 'ขาด' && g.sh.patched.Date === T && g.sh.patched.Reason === 'r');
  g = gas(ROWS);
  ok_('move a future leave INTO the past → PAST_LOCKED', code(() => g.ctx.handleEditStudentLeave({ leaveId: 'LF', date: Y })) === 'PAST_LOCKED');
  ok_('...and nothing was written', !g.sh.patched);
  g = gas(ROWS);
  ok_('delete a past day → PAST_LOCKED', code(() => g.ctx.handleDeleteStudentLeave({ leaveId: 'LP' })) === 'PAST_LOCKED');
  ok_('...no row deleted', g.sh.deleted.length === 0);
  ok_('delete today → OK', code(() => g.ctx.handleDeleteStudentLeave({ leaveId: 'LT' })) === 'OK' && g.sh.deleted.length === 1);
  g = gas(ROWS);
  ok_('batch with one past day → PAST_LOCKED, all or nothing',
    code(() => g.ctx.handleDeleteStudentLeaves({ leaveIds: ['LT', 'LF', 'LP'] })) === 'PAST_LOCKED' && g.sh.deleted.length === 0);
  ok_('batch of today + future → both deleted', code(() => g.ctx.handleDeleteStudentLeaves({ leaveIds: ['LT', 'LF'] })) === 'OK' && g.sh.deleted.length === 2);
}

/* ---- webapp/engine.js (the demo / mock) ---------------------------------------------------------- */
console.log('\n2) webapp/engine.js — the same rule');
function eng() {
  const M = { config: {}, staff: [{ StaffID: 'ADM', Role: 'Admin', PositionLevel: 'Admin', Status: 'ACTIVE' }],
    students: [{ StudentID: 'S1', NameTH: 'ก', Nickname: 'หนึ่ง', Class: 'N1', Status: 'ACTIVE' }],
    studentLeaves: ROWS.slice(0, 3).map(r => Object.assign({}, r)) };
  const ctx = { console, Date, JSON, Math, Object, Array, String, Number, isFinite, parseInt, parseFloat, RegExp, Error, Set, Map };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(R('webapp/engine.js'), ctx);
  return { H: ctx.createAtomAPI(M, {}).H, M };
}
{ let e = eng();
  const ec = fn => { try { fn(); return 'OK'; } catch (x) { return x.code || x.apiCode || x.message; } };
  ok_('edit past → PAST_LOCKED', /PAST_LOCKED|ผ่านมาแล้ว/.test(ec(() => e.H.editStudentLeave({ staffId: 'ADM', leaveId: 'LP', reason: 'x' }))));
  ok_('edit future → OK', ec(() => e.H.editStudentLeave({ staffId: 'ADM', leaveId: 'LF', type: 'ขาด' })) === 'OK' && e.M.studentLeaves[2].Type === 'ขาด');
  ok_('move into the past → refused', ec(() => e.H.editStudentLeave({ staffId: 'ADM', leaveId: 'LF', date: Y })) !== 'OK');
  ok_('delete past → refused', ec(() => e.H.deleteStudentLeave({ staffId: 'ADM', leaveId: 'LP' })) !== 'OK' && e.M.studentLeaves.length === 3);
  ok_('batch with a past day → refused, nothing removed', ec(() => e.H.deleteStudentLeaves({ staffId: 'ADM', leaveIds: ['LT', 'LP'] })) !== 'OK' && e.M.studentLeaves.length === 3);
  ok_('batch today + future → removed', ec(() => e.H.deleteStudentLeaves({ staffId: 'ADM', leaveIds: ['LT', 'LF'] })) === 'OK' && e.M.studentLeaves.length === 1);
}

/* ---- wiring --------------------------------------------------------------------------------------- */
console.log('\n3) the screen lives under ดำเนินการ > นักเรียน, not จัดการ');
const app = R('webapp/app.js'), perf = R('src/Perf.gs');
ok_('ดำเนินการ > นักเรียน has the tool', /\['calendar',t\('slv\.title'\),'A_studentLeaves\(\)'\]\]\)\}/.test(app));
ok_('จัดการ menu no longer lists it', !/\['🏠',t\('slv\.title'\),"GO_\('studentLeaves'\)"\]/.test(app));
ok_('back goes to the student tab of ดำเนินการ', /onclick="A_lvMain\('student'\)">\$\{t\('c\.back'\)\}<\/button>\s*<h2 class="page">🏠 \$\{esc\(t\('slv\.title'\)\)\}/.test(app));
ok_('search box present', /id="slvQ"[\s\S]{0,200}oninput="SLV_q\(this\.value\)"/.test(app));
ok_('one match while searching opens that child', /const openId = \(q && kids\.length===1\) \? kids\[0\]\.sid : SLV_ST\.open;/.test(app));
ok_('edit/delete only rendered for today and later', /const open=ls\.filter\(l=>ymd\(l\.Date\)>=today\)/.test(app));
ok_('edit date cannot pick the past', /id="slvDate" min="\$\{todayStr\(\)\}"/.test(app));
ok_('Observer sees no edit buttons', /const slvCanEdit = \(\) => USER && USER\.role!=='Observer';/.test(app));
ok_('PAST_LOCKED explained in the app', /PAST_LOCKED:\s*\['วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้'/.test(app));
ok_('perf report counts PAST_LOCKED as the rule working', /PAST_LOCKED: 1/.test(perf));

console.log('\n' + (fail ? 'FAILED ' + fail + ' of ' + (pass + fail) : 'ALL PASS ' + pass + ' checks'));
process.exit(fail ? 1 : 0);
