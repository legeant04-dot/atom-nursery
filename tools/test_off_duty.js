/**
 * tools/test_off_duty.js — who may be notified, and who may still get in.
 *   node tools/test_off_duty.js
 *
 * Two faults reported together on 2026-09-01, both the same shape: the app knew somebody was not on
 * duty and asked the question in some places and not others.
 *
 * 1. AN OBSERVER WAS BEING LINE-PUSHED ABOUT EVERYTHING — every leave, every journal comment, every
 *    child arriving, all morning. notifyStudentTeacher_ excluded Role 'Admin' and nothing else, so
 *    Observer fell straight through. An Observer is a read-only auditor: there is no action for them
 *    to take about a child arriving at 07:20. And the school's free LINE quota (~300/month) is
 *    exhausted — they believed the switch was off, but only the ADMIN path had a switch. This is the
 *    highest-volume traffic in the app and it had none.
 *
 * 2. A TEACHER WHOSE LAST DAY WAS 31/08 WAS STILL ON THE BOARD ON 01/09, counted as ขาด, dragging
 *    the school's attendance to 83% (5/6) — and still holding a working login. The check-in handler
 *    had always refused her and the monthly report had always filtered her out; the dashboard asked
 *    staffStarted_ and never staffEnded_, the other end of the same question.
 */
const path = require('path'), fs = require('fs');
const H_ = require(path.join(__dirname, 'gas_test_harness.js'));
/* a Wednesday, not a holiday — "today's board" is empty on a weekend, rightly; the suite used to fail every Sat/Sun */
const SCHOOL_DAY = '2026-12-09T10:00:00+07:00';

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const app = R('webapp/app.js'), engine = R('webapp/engine.js'), gasEngine = R('src/Engine.gs'),
      parentGs = R('src/Parent.gs'), authGs = R('src/Auth.gs'), staffGs = R('src/Staff.gs'),
      code = R('src/Code.gs');   // applyIdentity_ — where both ends of the employment are enforced

const { run } = H_(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Dspm_Seed', 'Checkin',
                    'Triggers', 'Leave', 'Notify', 'Parent', 'Staff', 'OT', 'Payroll', 'Backup',
                    'GasEngine', 'Engine'], { now: SCHOOL_DAY });
const res = JSON.parse(run(function () {
  _configCache = null; setupAll(); _configCache = null;
  var MAIN = getMainSpreadsheet_(), HR = getHrSpreadsheet_();
  var cfg = sheet_(MAIN, 'SCHOOL_CONFIG');
  updateRow_(cfg, findObject_(cfg, function (r) { return r.Key === 'LineChannelAccessToken'; })._row, { Value: 'REALTOKEN' });
  _configCache = null;

  var stSh = sheet_(HR, 'STAFF');
  var add = function (id, nick, role, dept, uid, endDate, reason) {
    appendObject_(stSh, { StaffID: id, Name: 'คุณ' + nick, Nickname: nick, Role: role,
      PositionLevel: role === 'Admin' ? 'Admin' : 'Staff', Status: 'ACTIVE', Department: dept,
      LineUID: uid || '', EndDate: endDate || '', EndReason: reason || '',
      RequireCheckin: true, StartDate: '2025-01-01' });
  };
  var yesterday = (function () { var d = new Date(); d.setDate(d.getDate() - 1); return dateStr_(d); })();
  var tomorrow  = (function () { var d = new Date(); d.setDate(d.getDate() + 1); return dateStr_(d); })();

  add('STF-T', 'ครูเอ', 'Teacher', 'Nursery 1', 'Uteacher');
  add('STF-OBS', 'พี่กุ้ง', 'Observer', '*', 'Uobserver');          // sees everything — must be TOLD nothing
  add('STF-ADM', 'แอดมิน', 'Admin', '*', 'Uadmin');
  /* ครูลิน's real shape: every department stored TWICE by the old joined-value checkbox, and a
   * reason on record. Both were mis-displayed on 01/09 — the departments printed doubled on the
   * dashboard, and her own record showed the reason as "—". */
  add('STF-GONE', 'ฉำฉา', 'Teacher', 'Nursery 1,Nursery 2,Nursery 1,Nursery 2', 'Ugone', yesterday, 'ไม่ผ่านการทดลองงาน');
  add('STF-LEAVING', 'ครูบี', 'Teacher', 'Nursery 1', 'Uleaving', tomorrow); // leaving, but not yet
  /* HIRED, BUT NOT YET WORKING. The mirror of STF-GONE, and until v386 the app let her read the
   * class roll and chase families for money six days before her first shift (reported 2026-09-15). */
  add('STF-SOON', 'ครูใหม่', 'Teacher', 'Nursery 1', 'Usoon');
  updateRow_(stSh, findObject_(stSh, function (s) { return s.StaffID === 'STF-SOON'; })._row,
    { StartDate: tomorrow });
  /* ...and somebody with NO start date at all, which is most of a school that never filled the
   * field in. They must stay open, or shipping this rule locks out an entire staff. */
  add('STF-NODATE', 'ครูไม่มีวัน', 'Teacher', 'Nursery 1', 'Unodate');
  updateRow_(stSh, findObject_(stSh, function (s) { return s.StaffID === 'STF-NODATE'; })._row,
    { StartDate: '' });

  appendObject_(sheet_(MAIN, 'CLASSES'), { ClassID: 'C1', ClassName: 'Nursery 1', TeacherID: 'STF-T' });
  appendObject_(sheet_(MAIN, 'STUDENTS'), { StudentID: 'STD-1', Name: 'ด.ญ. ทดสอบ', Nickname: 'ใบเตย',
    Class: 'Nursery 1', Status: 'ACTIVE', EnrollDate: '2025-05-01', Plan: 'FULL' });

  var o = {}, student = findObject_(sheet_(MAIN, 'STUDENTS'), function (s) { return s.StudentID === 'STD-1'; });
  var whoPushed = function () { return PUSH.map(function (p) { return p.to; }).sort(); };
  var whoInboxed = function () {
    return readObjects_(inboxSheet_()).filter(function (r) { return String(r.StaffID || ''); })
      .map(function (r) { return String(r.StaffID); }).sort();
  };

  /* ---- with the LINE half OFF but the bell ON ----
   * Since 2026-10-10 a topic carries a CHANNEL LIST, so "ไม่ส่ง LINE แต่ยังเข้ากระดิ่ง" is a state
   * the system can express rather than a consequence of how the code happened to be written: the
   * bell used to be unconditional. 'app' is the cheap setting this suite is describing. */
  (function () { var r = findObject_(cfg, function (x) { return x.Key === 'NotifyStaffArrival'; });
    if (r) updateRow_(cfg, r._row, { Value: 'app' }); else appendObject_(cfg, { Key: 'NotifyStaffArrival', Value: 'app' }); })();
  _configCache = null;
  PUSH.length = 0;
  notifyStudentTeacher_(student, '👶 ใบเตย มาถึงโรงเรียนแล้ว (07:20)', { adminFallback: false, topic: 'staff.arrival' });
  o.pushedOff = whoPushed();
  o.inboxedOff = whoInboxed();

  // ---- ...and with it ON ----
  updateRow_(cfg, findObject_(cfg, function (r) { return r.Key === 'NotifyStaffArrival'; })._row, { Value: 'app,line' });
  _configCache = null;
  PUSH.length = 0;
  notifyStudentTeacher_(student, '👶 ใบเตย ถูกรับกลับแล้ว (17:00)', { adminFallback: false, topic: 'staff.arrival' });
  o.pushedOn = whoPushed();
  updateRow_(cfg, findObject_(cfg, function (r) { return r.Key === 'NotifyStaffArrival'; })._row, { Value: 'app' });
  _configCache = null;

  // ---- the daily board ----
  o.board = engineDispatch_('dashboard', {}).staff.map(function (s) { return s.nick; }).sort();
  o.ended = engineDispatch_('dashboard', {}).endedStaff.map(function (s) { return [s.nick, s.endDate]; });
  o.endedDept = engineDispatch_('dashboard', {}).endedStaff.map(function (s) { return s.dept; });
  o.endedReason = engineDispatch_('dashboard', {}).endedStaff.map(function (s) { return s.reason; });

  // saving her again must REPAIR the stored value, not preserve the doubling
  handleSaveStaff({ staffId: 'STF-GONE', data: { Department: 'Nursery 1,Nursery 2,Nursery 1,Nursery 2',
                                                 Classes: 'Nursery 1,Nursery 1' } });
  var _fixed = findObject_(stSh, function (s) { return s.StaffID === 'STF-GONE'; });
  o.savedDept = String(_fixed.Department || '');
  o.savedClasses = String(_fixed.Classes || '');
  handleSaveStaff({ staffId: 'STF-ADM', data: { Department: '*' } });
  o.savedAll = String(findObject_(stSh, function (s) { return s.StaffID === 'STF-ADM'; }).Department || '');

  // ---- the door ----
  var login = function (uid) {
    try { return { ok: true, role: handleAuth({ lineUid: uid, uid: uid }).role }; }
    catch (e) { return { ok: false, code: e && e.apiCode, msg: e && e.message }; }
  };
  o.loginGone = login('Ugone');
  o.loginLeaving = login('Uleaving');
  o.loginTeacher = login('Uteacher');
  o.audit = readObjects_(sheet_(MAIN, 'AUDIT_LOG')).filter(function (r) { return String(r.Action) === 'LOGIN_DENIED_ENDED'; }).length;

  /* THE HOLE v315 LEFT. Refusing at handleAuth was the wrong door: a token lasts 12 hours and renews
   * itself on use, so somebody already signed in never passes through login again. Reported the same
   * day — she was still on her home screen with the clock-in buttons live.
   *
   * So these go over the wire WITH A TOKEN issued while she still worked here, which is exactly the
   * state the reported phone was in. */
  /* applyIdentity_ is dormant unless SCHOOL_CONFIG RequireSessionToken='true' — which live has had
   * since go-live, and without which nothing in the app trusts its own identity checks anyway. Set
   * here so this exercises the live configuration rather than the dormant one. */
  var _rq = findObject_(cfg, function (r) { return r.Key === 'RequireSessionToken'; });
  if (_rq) updateRow_(cfg, _rq._row, { Value: 'true' }); else appendObject_(cfg, { Key: 'RequireSessionToken', Value: 'true' });
  _configCache = null;
  var post = function (token, action, payload) {
    var r = doPost({ postData: { contents: JSON.stringify({ action: action, payload: payload || {}, token: token }) } });
    return JSON.parse(r.getContent ? r.getContent() : r);
  };
  var tokGone = issueSession_('Ugone', 'Teacher', 'STF-GONE');
  var tokOk = issueSession_('Uteacher', 'Teacher', 'STF-T');
  var tokLeaving = issueSession_('Uleaving', 'Teacher', 'STF-LEAVING');
  var tokAdmin = issueSession_('Uadmin', 'Admin', 'STF-ADM');
  o.oldTokenRead = post(tokGone, 'staffSelf', {});
  o.oldTokenPunch = post(tokGone, 'staffCheckin', { lat: 13.792472, lng: 100.646389 });
  // ---- the other end: hired, first day is tomorrow ----
  var tokSoon = issueSession_('Usoon', 'Teacher', 'STF-SOON');
  var tokNoDate = issueSession_('Unodate', 'Teacher', 'STF-NODATE');
  o.soonRoll   = post(tokSoon, 'classList', {});                 // the children — must be refused
  o.soonAbs    = post(tokSoon, 'absenceReport', {});             // who is away — must be refused
  o.soonLeave  = post(tokSoon, 'myLeaves', {});                  // work function — must be refused
  o.soonPunch  = post(tokSoon, 'staffCheckin', { lat: 13.792472, lng: 100.646389 });
  o.soonSelf   = post(tokSoon, 'staffSelf', {});                 // own record — must be ALLOWED
  o.soonAtt    = post(tokSoon, 'myAttendanceToday', {});         // how the app learns the date — ALLOWED
  o.noDateRoll = post(tokNoDate, 'classList', {});               // no start date → never refused
  o.okTokenRead = post(tokOk, 'staffSelf', {});
  o.leavingTokenRead = post(tokLeaving, 'staffSelf', {});
  // an admin "viewing as" her must still work — that is how the record gets closed
  o.adminViewsHer = post(tokAdmin, 'staffSelf', { staffId: 'STF-GONE' });
  return JSON.stringify(o);
}));

// ============================================================================
console.log('\n1) AN OBSERVER IS NEVER A RECIPIENT');
{
  /* The reported fault. Department '*' makes staffCoversClass_ true for every class, which is right
   * for an auditor's READ access and exactly wrong as a reason to push them a message. */
  ok_('no LINE push to the observer', res.pushedOff.indexOf('Uobserver') < 0 && res.pushedOn.indexOf('Uobserver') < 0);
  ok_('...and no bell row either — there is nothing for them to do about it',
    res.inboxedOff.indexOf('STF-OBS') < 0);
  ok_('an admin is not a recipient of routine traffic either', res.pushedOn.indexOf('Uadmin') < 0);
  ok_('the reason is written where the rule is', /An Observer is a read-only auditor/.test(parentGs));
}

console.log('\n2) THE LINE SWITCH — the quota the school thought was protected');
{
  eq('off by default: nobody is pushed', res.pushedOff, []);
  /* ...but the teacher still LEARNS about it. That is what makes turning LINE off safe, and it is
   * the difference between saving quota and losing messages. */
  // both covering teachers: ครูบี leaves TOMORROW, so today is still hers and she is still told
  /* ครูไม่มีวัน has no StartDate at all, which is most of a real school's staff sheet — she covers
   * Nursery 1 and is on duty, so she is told. ครูใหม่ starts TOMORROW and is not: an inbox full of
   * a job she cannot do yet, about children she has not met, was what the v386 test found. */
  eq('...and the covering teachers still get the bell', res.inboxedOff, ['STF-LEAVING', 'STF-NODATE', 'STF-T']);
  ok_('...but not somebody whose first day is tomorrow', res.inboxedOff.indexOf('STF-SOON') < 0);
  eq('on: the covering teachers are pushed, and nobody else', res.pushedOn, ['Uleaving', 'Unodate', 'Uteacher']);
  ok_('...still not the one who starts tomorrow', res.pushedOn.indexOf('Usoon') < 0);
  /* ONE SWITCH BECAME THREE on 2026-10-10 — arrivals, leaves and journal comments are separate
   * topics now, because a school that wants to hear about a leave should not have to accept a push
   * for every child walking through the door. This path is the arrival. */
  ok_('the switch is declared, or saving it would change nothing', /LINE_TOPIC_KEYS_\[t\]\] = 1/.test(staffGs));
  // seeded with NO channels at all — the value is an `app,line` list since 2026-10-10
  ok_('...and seeded off', /\['NotifyStaffArrival',\s*''\]/.test(R('src/Config.gs')));
  ok_('the settings screen offers it', /k:'NotifyStaffArrival'/.test(app) && /input\[data-notify\]/.test(app));
  ok_('...saying plainly that the bell is the cheap half', /คุณครูยังเห็นครบที่กระดิ่ง และไม่เสียโควตาเลย/.test(app));
}

console.log('\n3) SOMEBODY WHOSE LAST DAY HAS PASSED IS NOT STAFF');
{
  /* EndDate is a LAST WORKING DAY, so every one of these must bite the day AFTER, never on it. The
   * teacher leaving tomorrow is in the fixture precisely to prove the boundary. */
  /* ครูไม่มีวัน has no StartDate, so she is ordinary active staff and belongs here. ครูใหม่ starts
   * tomorrow and is already absent from this board — the dashboard has always got that right, which
   * is what made the app's other screens showing her the class roll so easy to miss. */
  eq('off the daily attendance board', res.board.sort(), ['ครูบี', 'ครูเอ', 'ครูไม่มีวัน'].sort());
  ok_('...and somebody who has not started is not on it either', res.board.indexOf('ครูใหม่') < 0);
  ok_('...so the school’s attendance is not dragged down by someone who left', res.board.indexOf('ฉำฉา') < 0);
  ok_('...and the one leaving TOMORROW is still counted, because today is still their day',
    res.board.indexOf('ครูบี') >= 0);
  eq('they are not notified about anything either', res.pushedOn.indexOf('Ugone'), -1);

  console.log('   — and the door');
  eq('they cannot sign in', res.loginGone.ok, false);
  eq('...with a code of its own', res.loginGone.code, 'ENDED');
  ok_('...saying when it ended and what to do', /สิ้นสุดการทำงานเมื่อ/.test(res.loginGone.msg) && /แจ้งแอดมิน/.test(res.loginGone.msg));
  ok_('...and it is on the record', res.audit >= 1);
  ok_('the teacher leaving tomorrow still signs in', res.loginLeaving.ok === true);
  ok_('...and so does everybody else', res.loginTeacher.ok === true && res.loginTeacher.role === 'Teacher');
  ok_('the reason is written at the door', /THE LAST WORKING DAY HAS PASSED/.test(authGs));

  console.log('   — AND THE SESSION SHE ALREADY HAD, which is what v315 missed');
  /* Blocking login does nothing to a token issued yesterday: it lasts 12 hours and renews itself on
   * use, so she never passes through login again. This is the state the reported phone was in. */
  eq('an old token cannot even read her own record', [res.oldTokenRead.ok, res.oldTokenRead.error.code], [false, 'ENDED']);
  eq('...and certainly cannot clock in', [res.oldTokenPunch.ok, res.oldTokenPunch.error.code], [false, 'ENDED']);
  ok_('...with the same sentence, so it reads the same wherever it appears',
    /สิ้นสุดการทำงานเมื่อ/.test(res.oldTokenRead.error.message));
  ok_('a working teacher’s token is untouched', res.okTokenRead.ok === true);
  ok_('...and so is the one whose last day is tomorrow', res.leavingTokenRead.ok === true);
  /* AN ADMIN MUST STILL REACH HER. Closing the record is the admin's job, and "view as" is how they
   * check it — an Admin session returns from applyIdentity_ before this check ever runs. */
  ok_('an admin can still open her record', res.adminViewsHer.ok === true && res.adminViewsHer.data.ended === true);
  /* ...and it carries the FACT, never the date. A leaving date is the admin's to give — nobody
   * learns their last day from an app — so staffSelf has never carried EndDate and still does not,
   * even now that the screen needs to know not to draw the clock-in buttons. */
  ok_('...as a fact, without handing out the date itself',
    res.adminViewsHer.data.EndDate === undefined && res.adminViewsHer.data.endScheduled === undefined);
  ok_('the check is on every request, not just the door', /var _me = staffRowById_\(sess\.linkedId\);/.test(R('src/Code.gs')));
  ok_('...and says why the door alone was not enough', /that was the WRONG DOOR/.test(R('src/Code.gs')));
  ok_('the app signs her out once instead of showing a wall of errors',
    /window\.__atomEnded = \(msg\)/.test(app) && /e\.code === 'ENDED'/.test(R('webapp/api.js')));
  ok_('...and the clock-in card is replaced rather than left live', /:me0\.ended\?/.test(app));

  console.log('   — and the REST of the teacher side, which v316 left open');
  /* v316 closed the server and the clock-in card and stopped there, so the other eight screens still
   * had every button to press: "บันทึกได้ กดเข้าไปแก้ไขได้ ลงบันทึกได้ รับส่งแทนได้ แจ้งอุบัติเหตุได้".
   * One gate around SCREENS.Teacher rather than nine separate patches — the same reasoning as
   * assertStudentDayOpen_, and it covers a screen added later without anyone remembering. */
  /* TWO gates on the one wrapper since v386. The same mistake had been made at the other end of the
   * employment: only assertStaffStarted_ guarded a teacher whose first day had not arrived, which
   * covers the two clock-in routes and nothing else — so on 2026-09-15 somebody starting on the
   * 21st was looking at the class roll, three children's check-in times, and OT ติดตามชำระ. */
  /* THREE gates since v393: ลาชั่วคราว joined them. Reported 2026-09-22 — a teacher on temporary
   * leave from the 22nd opened the app on the 22nd with เข้างาน/เลิกงาน live and her class roll on
   * screen. staffPaused_ existed and was right; nothing asked it at the door. Same mistake as the
   * NOT_STARTED one above, made a third time, which is why all three live on this one wrapper. */
  ok_('every teacher screen goes through one gate',
    /Object\.keys\(SCREENS\.Teacher\)\.forEach\(k => \{[\s\S]{0,1400}ENDED_SELF \? endedScreen\(\)[\s\S]{0,160}NOT_STARTED_SELF \? notStartedScreen\(\)[\s\S]{0,160}PAUSED_SCREENS\[k\]\) \? pausedScreen\(\) : orig\(\.\.\.a\)/.test(app));
  /* ENDED and NOT_STARTED close EVERY screen; PAUSED does not, and that difference is deliberate.
   * Somebody who has left or has not started has nothing of their own to look at here; somebody on
   * ลาชั่วคราว has payslips, leave and an attendance history that are theirs. v393 closed those too
   * and the card went on promising them — asserted here so the two cannot drift apart again. */
  ok_('...and only PAUSED keeps three screens open', /const PAUSED_SCREENS = \{ slip: 1, leave: 1, schedule: 1 \};/.test(app) &&
    !/ENDED_SELF && !PAUSED_SCREENS/.test(app));
  ok_('...and temporary leave has its own screen and its own flag',
    /let PAUSED_SELF = false/.test(app) && /function pausedScreen\(\)\{/.test(app));
  ok_('...and the same gate closes the door before the first day too',
    /let NOT_STARTED_SELF = false/.test(app) && /function notStartedScreen\(\)\{/.test(app));
  ok_('...naming what does not open until then', /การลงเวลา รายชื่อนักเรียน บันทึกประจำวัน/.test(app));
  /* The server is the real gate; the screen only stops it looking broken. Allow-list is deliberately
   * "my own account" — nothing about children, money or timekeeping. */
  ok_('the SERVER refuses every working route before the start date',
    /if \(\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(_start\) && dateStr_\(new Date\(\)\) < _start && !NOT_STARTED_OK_\[action\]\)/.test(code));
  ok_('...on every request, beside the ENDED check, not at the login door',
    code.indexOf('NOT_STARTED_OK_[action]') > code.indexOf("apiError_('ENDED'"));
  ok_('...with an allow-list that carries no child, money or attendance data',
    /var NOT_STARTED_OK_ = \{\n  staffSelf: 1, myAttendanceToday: 1, saveStaffSelf: 1,/.test(code) &&
    !/NOT_STARTED_OK_ = \{[\s\S]{0,400}(classList|journalStatus|studentAlerts|teacherStudentOtList|absenceReport)/.test(code));
  /* A blank StartDate must stay OPEN — a school that never filled the field in would otherwise lock
   * out its whole staff on the day this shipped. */
  ok_('...and a staff row with no start date is never refused',
    /Blank StartDate means nobody set one/.test(code));

  /* RUN OVER THE WIRE, not read out of the source. A regex proves the line is written; only a real
   * request proves it fires — and the whole bug was a rule that existed (assertStaffStarted_) and
   * simply did not cover the routes that mattered. */
  eq('the class roll is refused before the first day',
    [res.soonRoll.ok, res.soonRoll.error.code], [false, 'NOT_STARTED']);
  eq('...so is who is absent', [res.soonAbs.ok, res.soonAbs.error.code], [false, 'NOT_STARTED']);
  eq('...so is anything else about the job', [res.soonLeave.ok, res.soonLeave.error.code], [false, 'NOT_STARTED']);
  eq('...and clocking in, as it already was', [res.soonPunch.ok, res.soonPunch.error.code], [false, 'NOT_STARTED']);
  // the two the app needs to find out it is in this state and draw the card
  ok_('...but her own record still opens', res.soonSelf.ok === true);
  ok_('...telling the app the day has not come', res.soonSelf.data.notStarted === true);
  ok_('...and today\'s attendance still answers', res.soonAtt.ok === true);
  /* The one that would have been a school-wide outage. */
  ok_('a staff row with NO start date is untouched by any of this', res.noDateRoll.ok === true);
  ok_('...naming what is closed, not just refusing', /การลงเวลา บันทึกประจำวัน ประเมินพัฒนาการ แจ้งอุบัติเหตุ/.test(app));
  ok_('...and saying nothing was deleted', /ข้อมูลไม่ได้ถูกลบ/.test(app));
  ok_('it is decided BEFORE the first screen is drawn, so a deep link cannot slip past',
    /if \(role !== 'Parent'\) api\('staffSelf', \{ staffId: linkedId \}\)/.test(app));
  ok_('...and a failed lookup leaves it open rather than locking somebody out',
    /a lookup that did not answer must never lock somebody out/.test(app));
  /* VIEW-AS runs on the ADMIN's session and must — or nobody could close the record — so the server
   * never refuses it, and the admin saw a working app and concluded nothing had been fixed. */
  ok_('viewing as an ended teacher shows what THEY would see', /if\(window\.__atomSetEnded\) __atomSetEnded\(!!s\.ended\);/.test(app));
  ok_('...and leaving view-as clears it again', /window\.A_exitViewAs=\(\)=>\{ if\(window\.__atomSetEnded\) __atomSetEnded\(false\);/.test(app));

  console.log('   — and they are moved out of the working roster');
  /* the rule is unchanged; it moved out of the admin roster and got a name on 2026-10-12, when a
   * second screen (the check-in switches) needed the same answer and the choice was to copy four
   * lines or to name them once */
  ok_('the admin roster splits on ended, not just on status',
    /const staffLeft = s => String\(\(s&&s\.Status\)\|\|'ACTIVE'\)\.toUpperCase\(\)==='INACTIVE' \|\| !!\(s&&s\.ended\)/.test(app));
  ok_('...and the roster uses that one predicate rather than its own copy', /const _left=staffLeft;/.test(app));
  ok_('...into the section that already existed', /_stGone\.length\?/.test(app));
  ok_('listStaff is what tells it', /ended: staffEnded_\(s\)/.test(engine));
}

console.log('\n3b) A DEPARTMENT CANNOT BE SAVED TWICE');
{
  /* ครูลิน's record read "Nursery 1,Nursery 2,Nursery Premium,Nursery 3,Nursery 1,Nursery 2,
   * Nursery Premium,Nursery 3" (2026-09-01). A_classOptions(cur) tested `out.indexOf(cur)` — but for
   * staff, `cur` is the whole comma-joined LIST, which can never match a single name, so the entire
   * list was unshifted as ONE option: a checkbox reading "Nursery 1,Nursery 2,…". Ticking it saved
   * every department a second time. */
  ok_('the current value is split before being offered as options',
    /String\(cur==null\?'':cur\)\.split\(','\)\.map\(x=>x\.trim\(\)\)\.filter\(Boolean\)\.reverse\(\)/.test(app));
  ok_('...and a name already in the master is not added again', /if\(n!=='\*' && out\.indexOf\(n\)<0\) out\.unshift\(n\);/.test(app));
  ok_('...and "*" never becomes an option of its own', /n!=='\*'/.test(app));
  // the save is flattened too, so a record that already holds duplicates is repaired next time
  ok_('the save flattens and de-duplicates', /String\(x\.value\|\|''\)\.split\(','\)\.map\(v=>v\.trim\(\)\)\.filter\(Boolean\)\.forEach/.test(app));
  ok_('...with the reason written down', /this is what repairs ครูลิน on her next save/.test(app));

  /* AND IT WAS STILL ON SCREEN A DAY LATER (reported 2026-09-01, "แผนกซ้ำของครูลินยังแสดงอยู่").
   * Fixing the client that WRITES the value cannot fix a row that is already doubled — that row is
   * only repaired if somebody happens to open and re-save her. So: normalise on the one server path
   * every staff write goes through, and de-duplicate on the way out too, so the screen is honest
   * today rather than on whatever day the next save happens. */
  eq('the server repairs the stored value on the next save', res.savedDept, 'Nursery 1,Nursery 2');
  eq('...including Classes, which is written from the same checkboxes', res.savedClasses, 'Nursery 1');
  eq('"*" is a sentinel, not a list, and survives untouched', res.savedAll, '*');
  ok_('the rule is on the server, where every write passes', /function deptNorm_\(v\)/.test(staffGs));
  ok_('...and applied to both columns',
    /row\.Department = deptNorm_\(row\.Department\)/.test(staffGs) && /row\.Classes = deptNorm_\(row\.Classes\)/.test(staffGs));
  eq('a doubled row READS de-duplicated before anyone re-saves it', res.endedDept, ['Nursery 1,Nursery 2']);
  ok_('...and every screen that prints departments goes through one helper',
    /const deptList = v =>/.test(app) && /return deptList\(d\)\.join\(' · '\)/.test(app));
  ok_('the built engine carries the de-duplication too', /de-duplicated: rows written by the old joined-value checkbox/.test(gasEngine));
}

console.log('\n3c) THE END-OF-EMPLOYMENT BOX SHOWS WHAT IS ON RECORD');
{
  /* "ทำไมเหตุผลของครูลินในข้อมูลส่วนตัวไม่แสดงเหมือนที่หน้าหลักแสดง" (2026-09-01). The date box was
   * filled from s.EndDate; the <select> carried no `selected` and the textarea no value. So her
   * record read "31/08/2026 · —" while the manage screen and the dashboard both said
   * "ไม่ผ่านการทดลองงาน".
   *
   * Not cosmetic: A_staffEnd re-sends whatever the select holds, so correcting the DATE here would
   * have blanked the reason — the server's empty-reason check is the only thing that stopped it. */
  ok_('the reason on record is pre-selected', /_reasons\.map\(\(\[v,l\]\)=>`<option value="\$\{esc\(v\)\}" \$\{_cur===v\?'selected':''\}/.test(app));
  ok_('the note on record is filled in too', /<textarea id="sf_EndRemark"[^>]*>\$\{esc\(s\.EndRemark\|\|''\)\}<\/textarea>/.test(app));
  /* A reason that is no longer one of the three offered must not be silently dropped and rewritten
   * on the next save — history is history. */
  ok_('a reason no longer on the list is kept as its own option',
    /if\(_cur && !_reasons\.some\(r=>r\[0\]===_cur\)\) _reasons\.push\(\[_cur,_cur\]\)/.test(app));
  ok_('a record that already has a leaving date opens expanded rather than hidden in a fold',
    /const _sched=!!s\.EndDate;/.test(app) && /\$\{_sched\?' open':''\}/.test(app));
  ok_('...and the button says update, not "save and remove", for somebody already removed',
    /_sched\?\(EN\(\)\?'Update':'อัปเดตข้อมูลการสิ้นสุดการทำงาน'\)/.test(app));
  eq('the dashboard was reading the reason correctly all along', res.endedReason, ['ไม่ผ่านการทดลองงาน']);
}

console.log('\n4) THE ADMIN IS TOLD, rather than the record quietly vanishing');
{
  /* Taking them off the board is right, and it is also how a record stops being noticed. Asked for:
   * "ควรขึ้นแจ้งเตือน Admin ว่าให้นำชื่อออกจากระบบ". Never auto-deleted — the school's own reason is
   * that people come back, and the row holds their payroll and attendance history. */
  eq('the dashboard names them', res.ended.map(x => x[0]), ['ฉำฉา']);
  ok_('...with the date they left', /^\d{4}-\d{2}-\d{2}$/.test(res.ended[0][1]));
  /* ═══ 2026-10-28 — ย้ายออกจากหน้าหลักจนจบ (ผอ.) ══════════════════════════════════════════
   *
   * ผอ. ขอไว้ตั้งแต่ **2026-09-01**: "จะแสดงอยู่นานแค่ไหน? หรือนำไปแสดงในส่วนของจัดการสิ้นสุด
   * การทำงานแทนเพื่อไม่ให้หน้าหลักโหลดเยอะเกินไป" — ตอนนั้นตอบด้วยทางสายกลาง (ย่อเหลือบรรทัดเดียว
   * + ปุ่มพาไป) · รอบนี้คือการทำให้จบตามที่ขอไว้แต่แรก
   *
   * 🔴 สิ่งที่ชุดนี้ต้องยึดต่อไม่ใช่ "การ์ดอยู่บนหน้าหลัก" แต่คือ **ปลายทางยังอยู่และยังหาเจอ** —
   * ถ้าเอาออกจากหน้าหลักแล้วหัวข้อปลายทางหายไปด้วย คนก็จะไม่มีทางเห็นคนที่ลาออกอีกเลย */
  ok_('🔴 ไม่อยู่บนหน้าหลักแล้ว', !/\$\{A_endedStaffCard\(d\.endedStaff\)\}/.test(app));
  ok_('...และโค้ดของการ์ดถูกเอาออกด้วย ไม่ได้ทิ้งไว้ให้เข้าใจผิดว่ายังใช้อยู่',
    !/window\.A_endedStaffCard=/.test(app) && !/window\.A_gotoEnded=/.test(app));
  ok_('...พร้อมเหตุผลที่คนถัดไปจะอ่านเจอตรงที่มันเคยอยู่', /A_endedStaffCard \/ A_gotoEnded — ถูกถอดออก/.test(app));
  /* 🔴 ครึ่งที่สำคัญกว่า: ปลายทาง */
  ok_('🔴 หัวข้อปลายทางในหน้าจัดการข้อมูลยังอยู่', /id="sec-staff-gone"/.test(app));
  ok_('...และยังแสดงรายชื่อคนที่ลาออกจริง', /\$\{_stGone\.map\(s=>/.test(app));
  ok_('...and the manage section spells out the three options, with "do nothing" recommended',
    /ปล่อยไว้แบบนี้<\/b> \(แนะนำ/.test(app) && /นำกลับเข้าทำงาน<\/b>/.test(app) && /<b>ลบ<\/b>/.test(app));
  ok_('...and answers how long the name stays there', /ชื่อจะอยู่ในรายการนี้จนกว่าจะทำ 2 อย่างหลัง/.test(app));
  ok_('the built engine has the list', /endedStaff: \(\) => M\.staff\.filter\(s=>staffEnded_\(s\)\)/.test(gasEngine));
  ok_('the board asks BOTH ends of the question now',
    /staffStat=M\.staff\.filter\(s=>[\s\S]{0,200}&&!staffEnded_\(s\)/.test(engine));
}

console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
