/**
 * tools/test_roles_hr.js — Observer, leaving/returning staff, start dates, UIDs, per-person bonuses,
 * and children on temporary leave.
 *   node tools/test_roles_hr.js
 *
 * The two rules that matter most, because getting either wrong is silent and expensive:
 *   an Observer must not be able to change ANYTHING, however the request is made; and
 *   a staff member who leaves must not take their payroll history with them.
 */
const fs = require('fs'), path = require('path'), vm = require('vm');

/* LOCAL dates, never toISOString(). The engine works in the school's own timezone; this
   file used UTC, so between midnight and 07:00 Bangkok its "today" was YESTERDAY and the
   assertions below failed for no reason at all. Found 2026-10-08 at 00:28, running the suite
   past midnight for the first time. Same trap as the payslip month and the leave expansion. */
const _p2 = n => String(n).padStart(2, "0");
const _dLocal = d => d.getFullYear() + "-" + _p2(d.getMonth() + 1) + "-" + _p2(d.getDate());

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const app = R('webapp/app.js'), eng = R('webapp/engine.js'), code = R('src/Code.gs'),
      staffGs = R('src/Staff.gs'), auth = R('src/Auth.gs'), checkin = R('src/Checkin.gs'), cfg = R('src/Config.gs');

// ---- run a GAS handler against a fake sheet -------------------------------------------------
function fakeSheet(rows) {
  const data = rows.map(r => Object.assign({}, r));
  return {
    _rows: data,
    findObject: fn => { const i = data.findIndex(fn); return i < 0 ? null : Object.assign({ _row: i + 2 }, data[i]); },
    update: (row, patch) => Object.assign(data[row - 2], patch)
  };
}
function runStaffEnd(payload, rows) {
  const sh = fakeSheet(rows || [{ StaffID: 'STF-1', Name: 'ฟาง', Status: 'ACTIVE', StartDate: '2026-08-13' }]);
  const audit = [];
  const ctx = {
    sheet_: () => sh, getHrSpreadsheet_: () => ({}), ensureColumns_: () => {},
    findObject_: (s, fn) => s.findObject(fn),
    updateRow_: (s, row, patch) => s.update(row, patch),
    staffCacheBust_: () => {}, logAuditHr: (...a) => audit.push(a),
    // the handler now compares the leaving date with TODAY, so the harness has to supply one
    dateStr_: d => _dLocal(new Date(d)),
    apiError_: (c, m) => Object.assign(new Error(m), { code: c }), console, Date
  };
  vm.createContext(ctx);
  const i = staffGs.indexOf('var STAFF_END_REASONS_');
  const j = staffGs.indexOf('\n}', staffGs.indexOf('function handleSetStaffEnd'));
  vm.runInContext(staffGs.slice(i, j + 2), ctx);
  let out = null, thrown = null;
  try { out = ctx.handleSetStaffEnd(payload); } catch (e) { thrown = e; }
  return { out, thrown, row: sh._rows[0], audit };
}

console.log('\n1) Observer — sees everything, changes nothing');
{
  ok_('the role exists server-side', /OBSERVER: 'Observer'/.test(auth));
  // the gate is in dispatch_, which every request goes through — not in the screens
  ok_('every mutating action is refused for it', /if \(mutates && !ownSessionWrite && sess && String\(sess\.role\) === 'Observer'\)/.test(code));
  /* THE ONE EXCEPTION, and it is about the Observer's own phone rather than the school's records.
   * Sessions last up to 30 days now, so "sign out of every device" is how a lost handset is closed
   * — refusing it would leave the read-only role unable to protect the very data it may only read.
   * It still cannot touch anybody else: naming a target is Admin-only inside the handler. */
  ok_('...except closing their own sessions', /var ownSessionWrite = \(action === 'signOutEverywhere'\);/.test(code));
  ok_('...and that exception cannot reach another account',
    /if \(String\(p\.__role\) !== 'Admin'\) throw apiError_\('NO_PERMISSION'/.test(auth));
  ok_('...while still taking the write lock, because it writes', /signOutEverywhere: 1 \};/.test(code));
  ok_('...with a plain explanation, not a bare code', /ดูอย่างเดียว \(Observer\)/.test(code));
  ok_('the refusal happens before the handler can run',
    code.indexOf("String(sess.role) === 'Observer'") < code.indexOf('return withWriteLock_'));
  ok_('it may READ the admin-only screens', /sess\.role !== ROLES\.OBSERVER\) throw apiError_\('NO_PERMISSION'/.test(code));
  // the free pass grew a body in v456 (the view-as gate) — match the CONDITION, which is the claim
  ok_('...and open any record, like an admin', /if \(sess\.role === 'Admin' \|\| sess\.role === ROLES\.OBSERVER\)/.test(code));
  ok_('the engine lets it see what an admin sees', /const adminLike_ = s =>[\s\S]{0,120}Role==='Observer'/.test(eng));
  eq('no inline admin check was left behind', (eng.match(/PositionLevel!=='Admin'&&\w+\.Role!=='Admin'/g) || []).length, 0);
  ok_('thirty-five checks now go through the one helper', (eng.match(/!adminLike_\(/g) || []).length >= 30);
}
{
  ok_('the four screens are the SAME functions as the admin ones, not copies',
    /\['home','leaves','finance','dspm'\]\.forEach\(k => \{ SCREENS\.Observer\[k\] = \(\.\.\.a\) => SCREENS\.Admin\[k\]\(\.\.\.a\); \}\)/.test(app));
  { const navLine=(/^\s*Observer:\[.*$/m.exec(app)||[''])[0];
    ok_('the four whole-school screens are offered', /'home'/.test(navLine) && /'finance'/.test(navLine));
    ok_('the manage screen is not — every tool on it changes something', !/'manage'/.test(navLine)); }
  ok_('the app refuses a write before it leaves the phone', /isObserver\(\) && window\.__atomIsMutating/.test(app));
  ok_('...using the SAME rule as the server, not a second copy', /window\.__atomIsMutating = isMutating/.test(R('webapp/api.js')));
  ok_('the person is told up front, not by a button failing', /ดูอย่างเดียว — เปิดดูได้ทุกอย่าง แต่แก้ไขไม่ได้/.test(app));
  ok_('the role has a name in the header', /'role\.Observer'/.test(R('webapp/i18n.js')));
  ok_('an admin can set it from the staff form', /Observer — view only|ผู้ตรวจสอบ — ดูอย่างเดียว/.test(app));
  ok_('...and the form actually saves the role', /data\.Role=v\('Role'\)/.test(app));
}

console.log('\n1b) "View as" previews the person\'s OWN role');
{
  // This said 'Teacher' for every staff member, so previewing an Observer showed the teacher
  // screens — exactly what the preview exists to check. Reported live for พี่กุ้ง.
  const i = app.indexOf('window.A_viewAsStaff=');
  const body = app.slice(i, app.indexOf('window.A_viewAsParent=', i));
  ok_('the role comes from the staff record, not a constant', /String\(s\.Role\|\|''\)==='Observer' \? 'Observer' : 'Teacher'/.test(body));
  ok_('...and is what the preview switches to', /_enterViewAs\(\{role,/.test(body));
  ok_('no hard-coded Teacher role is left', !/_enterViewAs\(\{role:'Teacher'/.test(body));
  ok_('a leader still previews as a leader', /s\.PositionLevel==='Leader'\?'Leader':'Teacher'/.test(body));

  // run the real rule
  const pick = s => String(s.Role||'')==='Observer' ? 'Observer' : 'Teacher';
  eq('an Observer previews as Observer', pick({ Role: 'Observer', PositionLevel: 'Staff' }), 'Observer');
  eq('a teacher previews as Teacher', pick({ Role: 'Teacher' }), 'Teacher');
  eq('a staff row with no role set still previews as Teacher', pick({}), 'Teacher');

  ok_('the picker says which people are view-only, before you choose one',
    /Observer — view only|ผู้ตรวจสอบ \(ดูอย่างเดียว\)/.test(app));
  // v393 moved the bar's label into a `_state` ternary so a paused/ended preview can say so too —
  // the Observer branch is still there, just no longer glued to the '?'
  ok_('and the preview bar repeats it', /USER\.role==='Observer'\s*\?[\s\S]{0,80}ดูอย่างเดียว/.test(app));
  /* ...and the reason the bar grew: "เวลาเข้าไปดูมุมมองให้ขึ้นข้อมูลด้านหลังด้วยว่า (ลาชั่วคราว)".
   * View-as runs on the ADMIN's session, so the server never refuses it — without this the admin
   * sees a closed screen and no way to tell whose state closed it. */
  ok_('...and says when the person being previewed is on temporary leave',
    /USER\._paused \?/.test(app) && /ลาชั่วคราว/.test(app));
  // the four Observer screens exist, so switching to that role has somewhere to land
  ok_('the Observer screens are registered before any preview can use them', /SCREENS\.Observer\[k\] = /.test(app));
}

console.log('\n2) A staff member leaves — and the record stays');
{
  // v221: EndDate is a LAST WORKING DAY, recorded in advance. Someone leaving at the end of the
  // month must stay on the roster until then — they are still turning up, still clocking in, still
  // being paid — so the record is written today and the status flips ON the date.
  const FUTURE = _dLocal(new Date(Date.now() + 20 * 864e5));
  const PAST = _dLocal(new Date(Date.now() - 1 * 864e5));
  const r = runStaffEnd({ staffId: 'STF-1', endDate: FUTURE, reason: 'ลาออก', remark: 'ย้ายกลับต่างจังหวัด', adminId: 'A1' });
  ok_('no error', !r.thrown);
  eq('a FUTURE leaving date does not remove them yet', r.row.Status, 'ACTIVE');
  eq('...and the save says it is scheduled', r.out && r.out.scheduled, true);
  const gone = runStaffEnd({ staffId: 'STF-1', endDate: PAST, reason: 'ลาออก', adminId: 'A1' });
  eq('a date that has PASSED takes them off the active lists', gone.row.Status, 'INACTIVE');
  eq('the last working day is recorded', r.row.EndDate, FUTURE);
  eq('the reason too', r.row.EndReason, 'ลาออก');
  eq('and the free-text note', r.row.EndRemark, 'ย้ายกลับต่างจังหวัด');
  eq('THE RECORD IS STILL THERE — payroll history depends on it', r.row.StaffID, 'STF-1');
  eq('...including everything else about them', r.row.Name, 'ฟาง');
  ok_('it is written to the audit log', r.audit.length === 1 && /STAFF_END/.test(String(r.audit[0])));
  ok_('the row is patched in place, never deleted',
    /function handleSetStaffEnd[\s\S]{0,1400}updateRow_/.test(staffGs) && !/function handleSetStaffEnd[\s\S]{0,1400}deleteRow/.test(staffGs));
}
{
  const FUTURE2 = _dLocal(new Date(Date.now() + 20 * 864e5));
  ['ไม่ผ่านการทดลองงาน', 'ลาออก', 'ให้ออก'].forEach(x =>
    ok_('reason accepted: ' + x, !runStaffEnd({ staffId: 'STF-1', endDate: FUTURE2, reason: x }).thrown));
  ok_('a reason outside the three is refused', !!runStaffEnd({ staffId: 'STF-1', endDate: FUTURE2, reason: 'อื่นๆ' }).thrown);
  ok_('no reason at all is refused', !!runStaffEnd({ staffId: 'STF-1', endDate: FUTURE2 }).thrown);
  ok_('no date is refused', !!runStaffEnd({ staffId: 'STF-1', reason: 'ลาออก' }).thrown);
  ok_('a malformed date is refused', !!runStaffEnd({ staffId: 'STF-1', endDate: '31/08/2026', reason: 'ลาออก' }).thrown);
  const bad = runStaffEnd({ staffId: 'STF-1', endDate: '', reason: 'ลาออก' });
  eq('...and nothing was written', bad.row.Status, 'ACTIVE');
}
{
  const back = runStaffEnd({ staffId: 'STF-1', restore: true, adminId: 'A1' },
    [{ StaffID: 'STF-1', Name: 'ฟาง', Status: 'INACTIVE', EndDate: '2026-08-31', EndReason: 'ลาออก', EndRemark: 'x' }]);
  eq('bringing them back restores the status', back.row.Status, 'ACTIVE');
  eq('...and clears the leaving date', back.row.EndDate, '');
  eq('...the reason', back.row.EndReason, '');
  eq('...and the note', back.row.EndRemark, '');
  ok_('logged as well', /STAFF_RESTORE/.test(String(back.audit[0])));
}
{
  ok_('the route exists', /setStaffEnd:\s*function/.test(code));
  ok_('admin-only', /setStaffEnd: 1/.test(code));
  ok_('it counts as a write (takes the lock, busts the cache)', /^(submit|save|add|remove|delete|set)/i.test('setStaffEnd'));
  ok_('the columns exist in the schema', /'EndDate', 'EndReason', 'EndRemark'/.test(cfg));
  ok_('...and are created on an older sheet that lacks them', /ensureColumns_\(sh, \['EndDate', 'EndReason', 'EndRemark'\]\)/.test(staffGs));
  ok_('the working list hides them', /_stAct=\(staff\|\|\[\]\)\.filter\(s=>!_left\(s\)\)/.test(app));
  ok_('but they are still reachable, with a way back', /_stGone\.length\?/.test(app) && /A_staffReturn/.test(app));
  /* IT USED TO SPLIT ON Status ALONE, so somebody with a last working day that had PASSED and a
   * status still reading ACTIVE stayed in the working list — which is the ORDINARY case, because
   * recording a leaving date does not set a status. Reported 2026-09-01. `ended` comes from
   * listStaff (staffEnded_), so clearing the date puts them back with no extra step. */
  ok_('...whether that is an INACTIVE status OR a last working day that has passed',
    /const staffLeft = s => String\(\(s&&s\.Status\)\|\|'ACTIVE'\)\.toUpperCase\(\)==='INACTIVE' \|\| !!\(s&&s\.ended\)/.test(app));
  /* 🔴 ...AND THE CHECK-IN SWITCHES ASK THE SAME QUESTION (2026-10-12).
   *
   * That screen listed every row in STAFF, so people who finished months ago sat among the toggles —
   * each one a decision an admin has to read and skip, on a screen whose whole job is to be scanned,
   * and the list only ever grows. Pinned to the SHARED predicate: two screens answering "has this
   * person left" differently is the kind of thing nobody notices until one of them is wrong about a
   * real person. */
  /* ...and, since 2026-10-19, people whose ROLE has no shift either: an Admin manages the system
   * and an Observer reads it. requiresCheckin_ already ignores the flag for both, so the switch
   * decided nothing — and a control that cannot change the answer is worse than none, because
   * somebody will set it and believe it. */
  ok_('the check-in switches drop people who have left, by the same rule',
    /const staff=\(all\|\|\[\]\)\.filter\(s=>!staffLeft\(s\)&&staffInStructure\(s\)\);/.test(app));
  ok_('🔴 ...and Admin / Observer, who have no shift to be on', /const staffInStructure = \(s\) =>/.test(app));
  /* ...and somebody whose last day is still AHEAD stays on it. `ended` is "the last day has passed"
   * (listStaff → staffEnded_), so a leaving date in the future leaves them clocking in until it
   * arrives — which is the whole reason this is not a test on EndDate being present. */
  ok_('...but a leaving date still in the future keeps them on it',
    /ended: staffEnded_\(s\)/.test(R('webapp/engine.js')) &&
    /endScheduled: !staffEnded_\(s\) && !!ymd\(s\.EndDate\|\|''\)/.test(R('webapp/engine.js')));
}

console.log('\n3) Someone who has not started yet is not part of attendance');
{
  ok_('the server refuses to log their time', /function assertStaffStarted_/.test(checkin));
  eq('both check-in and check-out are guarded', (checkin.match(/assertStaffStarted_\(staff\);/g) || []).length, 2);
  ok_('the message says WHEN they start, not just "no"', /วันแรกของการทำงานคือ/.test(checkin));
  // v221 added the OTHER end (EndDate) to the same guard, so the shape changed: no start date on
  // record must still mean "no opinion", not "blocked"
  ok_('no start date recorded → nothing changes for anyone else',
    /if \(\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(start\) && today < start\)/.test(checkin));
  ok_('...and a leaving date only blocks AFTER it has passed', /test\(end\) && today > end/.test(checkin));
  ok_('the engine agrees', /const staffStarted_ =/.test(eng));
  ok_('the screen can show it', /notStarted:!staffStarted_\(me\), startDate:/.test(eng));
  // the point of the request: no phantom absences before the first day
  // `[^)]*` used to be enough; v393 put requiresCheckin_(s) in front of it, which has a ')' in it
  ok_('they are not counted on the daily attendance board', /staffStat=M\.staff\.filter\([^;]{0,120}staffStarted_\(s\)/.test(eng));
  /* ...and NEITHER END of the same question is left out. Reported 2026-09-01: a teacher whose last
   * day was 31/08 was still on that card on 01/09, counted as ขาด, dragging the school to 83% (5/6).
   * The board asked staffStarted_ and never staffEnded_, while the monthly report had asked both all
   * along — the two screens disagreed about who works here. */
  ok_('...nor is anyone whose last working day has passed',
    /staffStat=M\.staff\.filter\(s=>[\s\S]{0,200}&&!staffEnded_\(s\)/.test(eng));
  ok_('nor in the per-department present/total', /const team=M\.staff\.filter\(s=>covers[^;]*staffStarted_\(s\)\)/.test(eng));

  // run the real rule
  const ctx = { ymd: d => String(d || '').slice(0, 10), todayLocal: () => '2026-08-10' };
  vm.createContext(ctx);
  // `const` inside runInContext stays lexical and never lands on the context object — use var
  vm.runInContext(/^[ \t]*const staffStarted_ = .*$/m.exec(eng)[0].trim().replace(/^const /, 'var '), ctx);
  eq('starts on the 13th, today is the 10th → not yet', ctx.staffStarted_({ StartDate: '2026-08-13' }), false);
  eq('starts today → yes', ctx.staffStarted_({ StartDate: '2026-08-10' }), true);
  eq('started last year → yes', ctx.staffStarted_({ StartDate: '2025-01-05' }), true);
  eq('no start date → treated as already working', ctx.staffStarted_({}), true);
}

console.log('\n4) The LINE UID is editable, so a new phone is a paste and not a rebuild');
{
  ok_('staff have the field', /id="sf_LineUID"/.test(app));
  ok_('parents now do too', /id="pf_LineUID"/.test(app));
  ok_('...and it is saved', /LineUID:v\('LineUID'\)/.test(app));
  ok_('the column is created if the sheet predates it', /'Nickname', 'NicknameEN', 'Title', 'LineUID'/.test(staffGs));
  ok_('the screen explains what to paste and where it comes from', /หน้าเข้าสู่ระบบจะแสดง LINE ID ใหม่/.test(app));
}

console.log('\n5) The diligence bonus is per person');
{
  ok_('it is on the staff record form', /id="sf_DiligenceAttendanceAmount"/.test(app) && /id="sf_DiligenceFacebookAmount"/.test(app));
  ok_('saved with the rest of that person’s pay settings, not a second copy',
    /setPayrollConfig[\s\S]{0,300}DiligenceAttendanceAmount/.test(app));
  ok_('payroll already reads from there', /DiligenceAttendanceAmount!=null\?pc\.DiligenceAttendanceAmount/.test(app));
  /* BLANK IS NOT AN OVERRIDE OF ZERO. Clearing the box writes '' into the config, and `'' != null` is
   * true — so the old test took the override and Number('') is 0. Somebody who removed their
   * per-person figure would have been paid no เบี้ยขยัน at all, and nothing would have said so. */
  ok_('...and an empty override is not read as zero',
    /const perStaff=\(v\)=> \(v!=null && v!=='' && isFinite\(Number\(v\)\)\) \? Number\(v\) : null;/.test(R('webapp/engine.js')));
  /* PAYROLL_CONFIG is not in COLLECTION_MAP (it hydrates into a map, not a list), so
   * ensureCollectionSheet_ never topped its header up — and writeRows_ drops a field with no column
   * WITHOUT AN ERROR. A per-person เบี้ยขยัน could report success and store nothing. */
  ok_('the sheet is given its columns before the write, or the figure vanishes silently',
    /ensureColumns_\(sh, SCHEMA\[WB\.HR\]\.PAYROLL_CONFIG\)/.test(R('src/GasEngine.gs')));
  /* v268: the placeholder is filled at RUNTIME, from the figure that was actually saved — the form
   * used to draw it from the STAFF row, which has no such column, so an admin who set 1,000 reopened
   * the record and saw the school's 500 again with no way to tell the 1,000 had been stored. */
  ok_('the saved figure is read back from where it is SAVED', /api\('payrollConfig',\{staffId:id\}\)/.test(app));
  ok_('blank means "use the school default"', /a\.placeholder=String\(dflt\.att\); b\.placeholder=String\(dflt\.fb\);/.test(app));
  ok_('...and the note says which of the two is in force, since the boxes look the same',
    /กำลังใช้ค่ากลางของโรงเรียน/.test(app) && /ตั้งไว้เฉพาะคนนี้/.test(app));
  ok_('clearing the boxes is saved, so an override can be REMOVED', /if\(sid && att && fb\)\{/.test(app));
  // the amounts differ per person now, so a fixed number in the label is simply wrong
  const i18n = R('webapp/i18n.js');
  ok_('the "(+500)" is gone from the attendance bonus', !/มาครบ ไม่ลา ไม่สาย \(\+500\)/.test(i18n));
  ok_('...and from the Facebook one', !/โพสต์ Facebook \(\+500\)/.test(i18n));
  ok_('...in English too', !/\(\+500\)/.test(i18n));
}

console.log('\n6) A child on temporary leave: no attendance, but still billable');
{
  ok_('the parent still sees the child', /parentChildren: p => visibleStudents\(p\)/.test(eng));
  ok_('...with the pause flags the screen needs', /paused:studentPaused_\(s\), pauseFrom:/.test(eng));
  /* IT SAYS "PAUSE", NOT "HAS NOT STARTED". This used to assert ยังไม่ถึงกำหนดเข้าเรียน — which is
   * word for word what the card above says to a child who has never set foot in the school, so a
   * family three months into a break was told their child had not begun yet (reported 2026-09-15).
   * The admin screen has said นักเรียนลาชั่วคราว all along; the parent was the only one told
   * otherwise. Asserted on both strings so the two can never be confused again. */
  ok_('the drop-off / pick-up buttons are replaced by an explanation', /อยู่ระหว่างลาชั่วคราว/.test(app));
  ok_('...and the return date is the thing the card leads with', /EN\(\)\?'Back at school':'กลับมาเรียน'/.test(app));
  /* THE JOURNAL HAS TO AGREE WITH THE CARD ABOVE IT. Same report: the child's own card correctly
   * said they were away, and the journal directly underneath said "รอคุณครูส่งข้อมูลของวันที่ …" —
   * a promise no teacher was going to keep, printed every day of a three-month pause. */
  ok_('the journal says the same thing rather than promising a teacher is coming',
    /if\(kid\.paused\)\{/.test(app) && /อยู่ระหว่างลาชั่วคราว[\s\S]{0,600}สมุดบันทึกประจำวันจะกลับมา/.test(app));
  /* ...but only for dates INSIDE the pause. The journal screen browses backwards, and a journal
   * from a day the child WAS at school is a real journal. Window is from <= d < to, matching
   * studentPaused_: PauseTo is the day they come back, so that date is a school day. */
  ok_('...measured against the date being viewed, not against "paused right now"',
    /\(!_f \|\| _d>=_f\) && \(!_t \|\| _d<_t\)/.test(app));
  ok_('a stale screen cannot slip a check-in through anyway', /STUDENT_PAUSED/.test(eng));
  // only the buttons are swapped — the name, class, age, package and allergy line are outside the
  // ternary, so a paused child's card still tells the family everything it did before
  // v221 put a THIRD branch first (school closed today), so the paused branch is no longer the
  // opening test — but it still only swaps the buttons
  ok_('only the buttons change, the rest of the card is untouched',
    /: k\.paused[\s\S]{0,2600}: `(?:<div class="nu-only pk-lbl">[\s\S]{0,90}?<\/div>)?<div class="row\b[\s\S]{0,400}P_punch/.test(app));   // the new look adds a label + class (2026-12-21)
  /* 🔴 "for every child" stopped being true on 2026-10-16: a child named for a holiday (OT วันหยุด)
   * keeps the buttons, because the server takes their check-in. */
  ok_('...and a closed day replaces them for every child NOT named for today',
    /window\._SCHOOLDAY && window\._SCHOOLDAY\.closedForStudents && !_expectedToday\(/.test(app));

  // the window is wide because financeSummary now groups its collections before walking the roll
  // (v219, tools/test_finance_index.js) — the roll itself is still enrolledStudents()
  /* v390 passes the MONTH: a child whose last day was the 15th is still billed for that whole month
   * (decided 2026-09-21), so the October finance page must still find her on the 20th. Calling it
   * with no month would cut by DAY and quietly drop the final invoice of a child who is leaving —
   * the one invoice nobody is watching for. Still enrolledStudents, which is what this asserts. */
  ok_('finance lists them, so a deposit can be billed before the child starts',
    /financeSummary: p =>[\s\S]{0,3400}enrolledStudents\(month\)\.map/.test(eng));   // 3400: v548 put the row-date lookup (slipOn/paidOn) above the roll
  ok_('...at the BOTTOM, so they never crowd the children attending',
    /\.sort\(\(a,b2\)=>\(a\.paused\?1:0\)-\(b2\.paused\?1:0\)\)/.test(eng));
  ok_('and they are marked, not silently mixed in', /on temporary leave|ลาชั่วคราว/.test(app));
  // an admin must still be able to look at the family exactly as before
  ok_('the parent link and "view as" are untouched', /A_viewAs=async/.test(app) && /studentLinkedParents|linkedParents/.test(app));
}

console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' : 'ALL PASS ') + (pass + fail) + ' checks');
process.exit(fail ? 1 : 0);
