/** Engine.gs — AUTO-GENERATED from webapp/engine.js by tools/build_engine.js — DO NOT EDIT HERE.
 *  Shared business logic (all api handlers). GasEngine.gs hydrates M from Sheets, calls
 *  createAtomAPI(M, GROWTH_STD).H[action](payload), then persists the changes back.
 */
/* engine.js — SHARED API logic (browser + Google Apps Script). ONE source of truth for all handlers.
 * createAtomAPI(M, GROWTH_STD) -> { H, ageMonths }.  M = data object (mock arrays in the browser;
 * hydrated-from-Sheets on GAS). Handlers in H read/mutate M.* and return plain data — no DOM/window.
 * Browser loads this via <script>; GAS uses the generated copy src/Engine.gs (run tools/build_engine.js).
 */
/* ============================================================================================
 * EVERY PER-TOPIC LINE SWITCH, NAMED ONCE (2026-10-10).
 *
 * The same list is needed in four places — the defaults in src/Config.gs, the topic table in
 * src/Line.gs, the settings screen in webapp/app.js, and the two whitelists that decide what an
 * admin may save (here and handleSetSchoolConfig in src/Staff.gs, which shadows this one on GAS).
 *
 * 🔴 THEY HAVE ALREADY DRIFTED ONCE. The whitelist below used to list the notification keys by hand
 * and the live one in Staff.gs listed different ones, so switches saved correctly on the school's
 * server and did nothing in the local build — meaning every test written against the engine was
 * testing a rule the school does not run. Named once here, derived everywhere else, and
 * tools/test_notify_topics.js fails if any of the four lists stops matching the others.
 * ========================================================================================== */
const NOTIFY_KEYS_ = [
  'NotifyParentCheckin', 'NotifyParentJournal', 'NotifyParentJournalReply', 'NotifyParentDspm',
  'NotifyParentLeave', 'NotifyParentOt', 'NotifyParentBill', 'NotifyParentBirthday', 'NotifyParentCertificate', 'NotifyParentHoliday',
  'NotifyStaffArrival', 'NotifyStaffLeave', 'NotifyStaffComment', 'NotifyStaffApproval',
  'NotifyStaffApprovalQueue', 'NotifyStaffPunch', 'NotifyStaffOrg', 'NotifyStaffPayslip',
  'NotifyAdminApproval'
];
/* ============================================================================================
 * WHAT HOURS DOES THIS PERSON WORK, ON THIS DAY — one answer, for everything that asks.
 *
 * Five places used to work this out for themselves: the check-in (lateness), the check-out (OT), the
 * recompute tool, the approval of a back-dated attendance request, and the teacher's own history
 * card. Big Cleaning was already special-cased in some of them and not others.
 *
 * Then a HALF-DAY HOLIDAY made the disagreement expensive. "07:00–12:00" shuts the school until
 * noon; a teacher who arrives the moment it reopens was recorded 241 minutes late — and
 * attendanceEligible_ drops the whole month's เบี้ยขยัน (฿500) on a single late minute. Nobody was
 * late. The school was shut.
 *
 * The rule the school gave (2026-08-18):
 *   - start work at the END of the holiday window, when that window covers their normal start
 *   - finish at their OWN normal time, and OT still runs from that same time
 *   - a window that swallows the whole shift is a day off — not a late mark, not an absence
 *
 * Two more decisions, because a rule that is right on paper and unusable in the doorway is not
 * right: clocking in opens WINDOW minutes before the school does, and the same WINDOW minutes are
 * forgiven after it. Otherwise a teacher standing at the gate at 11:58 has to wait, tap at 12:01,
 * and lose ฿500 to the loading spinner.
 *
 * This function is PURE — times in, times out, no sheets, no M. That is what lets the Apps Script
 * routes (Checkin.gs, AttReq.gs) and the engine handlers share it instead of keeping five opinions.
 * It lives at the top level of engine.js so the generated Engine.gs makes it a GAS global.
 *
 *   o.checkIn/checkOut   the person's normal shift (from WORK_SCHEDULE, their group, or the default)
 *   o.bigCleaning        + bigCleanIn/bigCleanOut — that day's own hours replace the shift entirely
 *   o.holStart/holEnd    the holiday window on this date; BOTH blank = a whole-day holiday, which is
 *                        not this function's business (nobody works, so nobody is late)
 *   o.grace              the school's normal lateness grace (LateGraceMinutes)
 *   o.window             minutes either side of a reopening (HolidayReopenWindowMinutes, default 15)
 *
 * -> { checkIn, checkOut, grace, dayOff, reopened, openFrom, holEnd }
 * ========================================================================================== */
function atomStaffHours_(o) {
  o = o || {};
  var hhmm = function (v) { var s = String(v == null ? '' : v).trim();
    var m = /^(\d{1,2}):(\d{2})/.exec(s); return m ? (('0' + m[1]).slice(-2) + ':' + m[2]) : ''; };
  var toMin = function (v) { var t = hhmm(v); if (!t) return null;
    return parseInt(t.slice(0, 2), 10) * 60 + parseInt(t.slice(3, 5), 10); };
  var addMin = function (v, n) { var m = toMin(v); if (m == null) return '';
    m = Math.max(0, Math.min(24 * 60 - 1, m + n));
    return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2); };

  var inT  = hhmm(o.bigCleaning ? (o.bigCleanIn  || o.checkIn)  : o.checkIn)  || '08:00';
  var outT = hhmm(o.bigCleaning ? (o.bigCleanOut || o.checkOut) : o.checkOut) || '17:00';
  var grace = Math.max(0, Number(o.grace) || 0);
  var win = (o.window == null || o.window === '') ? 15 : Math.max(0, Number(o.window) || 0);
  /* offDay: not one of THIS person's working days (atomWorkday_) — they may still clock in; nothing is late,
   * early or owed. Carried through untouched so every caller reads it off the same answer. */
  var res = { checkIn: inT, checkOut: outT, grace: grace, dayOff: false, reopened: false, openFrom: '', holEnd: '', offDay: !!o.offDay };

  var hs = hhmm(o.holStart), he = hhmm(o.holEnd);
  if (!hs && !he) return res;                       // no window on this day (or a whole-day holiday)
  var hsM = hs ? toMin(hs) : 0, heM = he ? toMin(he) : 24 * 60 - 1;
  var inM = toMin(inT), outM = toMin(outT);
  // The window only moves the start when it actually COVERS the start. An afternoon closure
  // (13:00–15:00 on an 08:00 shift) must not push a teacher's start time to 15:00 — they worked
  // the morning. Leaving early because the school shut is not measured here: nothing in the app
  // penalises an early finish, and OT still runs from the person's own end time.
  if (hsM > inM || heM < inM) return res;
  if (heM >= outM) { res.dayOff = true; res.holEnd = he; return res; }   // the window ate the shift

  res.checkIn = he;
  res.reopened = true;
  res.holEnd = he;
  res.openFrom = win > 0 ? addMin(he, -win) : he;   // clocking in opens before the school does
  res.grace = Math.max(grace, win);                 // ...and the same minutes are forgiven after
  return res;
}

/* ===========================================================================================
 * 🗓️ DOES THIS PERSON WORK ON THIS DAY — ตารางทำงานรายคน (ผอ. 27 พ.ย. 2569 · docs/STAFF_SCHEDULE_SPEC.md)
 *
 * Until December "a working day" was one fact for everybody: Monday to Friday, plus a Big Cleaning
 * day. ครูเอสเธอร์ works Monday to Thursday, 09:30–13:30, and does not come on a Big Cleaning day. So a
 * person may now carry their own week (STAFF.WorkDays, 0 = Sunday … 6 = Saturday), their own hours
 * (WorkStartTime / WorkEndTime) and "not on a Big Cleaning day" (WorkSkipBigCleaning), from a date
 * (WorkStartDate — the days before it are measured exactly as they were).
 *
 * PURE, LIKE atomStaffHours_ ABOVE — facts in, answer out — and for the same reason: the Apps Script
 * routes (Checkin.gs, Leave.gs) and the engine's screens must give ONE answer. The caller decodes the
 * times (a Sheets time cell is a Date; Postgres gives 'HH:mm:ss') and passes plain strings.
 *
 *   o.date          'YYYY-MM-DD'
 *   o.workDays      '1,2,3,4' (blank = this person has no week of their own)
 *   o.workFrom      'YYYY-MM-DD' or blank (blank = from always)
 *   o.workIn/Out    'HH:mm' or blank (blank = the group's hours, as before)
 *   o.skipBigClean  'YES' / true
 *   o.bigCleaning   is this date a Big Cleaning day
 *
 * -> { custom, works, why, checkIn, checkOut }
 *    custom   this person's own week applies on this date
 *    works    a day they are expected in (a school holiday is the CALLER's business — it closes the
 *             day for everybody, own week or not)
 *    why      '' | 'WEEKEND' | 'OFFDAY' (not one of their days) | 'BIGCLEAN_OFF' (Big Cleaning, excused)
 *    checkIn/checkOut  their own hours when they have them, else '' (= the group's, unchanged)
 *
 * Coming in on a day off is allowed and recorded — "เช็คอินได้ บันทึกเวลาอย่างเดียว" (ผอ. ข้อ 2): the
 * callers make it no lateness and no early-leave, and OT only if this person's OT is switched on.
 * ========================================================================================== */
function atomWorkday_(o) {
  o = o || {};
  var hhmm = function (v) { var s = String(v == null ? '' : v).trim();
    var m = /^(\d{1,2}):(\d{2})/.exec(s); return m ? (('0' + m[1]).slice(-2) + ':' + m[2]) : ''; };
  var ds = String(o.date || '').slice(0, 10);
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds);
  // the weekday by arithmetic (Sakamoto), not by a Date: no timezone can move it, and nothing that
  // stands in for Date (a test's fixed clock) can break it. 0 = Sunday … 6 = Saturday.
  var dow = -1;
  if (m) { var y = +m[1], mo = +m[2], d = +m[3], T = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    if (mo < 3) y -= 1;
    dow = (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + T[mo - 1] + d) % 7; }
  var days = atomWorkDaysList_(o.workDays);
  var from = String(o.workFrom == null ? '' : o.workFrom).slice(0, 10);
  var custom = days.length > 0 && !!m && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || ds >= from);
  var skip = o.skipBigClean === true || /^(YES|TRUE|1)$/i.test(String(o.skipBigClean == null ? '' : o.skipBigClean).trim());
  var res = { custom: custom, works: true, why: '', checkIn: '', checkOut: '' };
  if (custom) { res.checkIn = hhmm(o.workIn); res.checkOut = hhmm(o.workOut); }
  if (o.bigCleaning) {
    // a Big Cleaning day is a working day for everybody, at its own hours — unless this person is excused
    if (custom && skip) { res.works = false; res.why = 'BIGCLEAN_OFF'; }
    return res;
  }
  if (custom) {
    if (days.indexOf(dow) < 0) { res.works = false; res.why = 'OFFDAY'; }
    return res;
  }
  if (dow === 0 || dow === 6) { res.works = false; res.why = 'WEEKEND'; }
  return res;
}
/** '1,2,3,4' / 'จ,อ' / [1,2] → [1,2,3,4] — the days 0 (Sunday) … 6 (Saturday), sorted, no repeats */
function atomWorkDaysList_(v) {
  var raw = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,\s]+/);
  var out = [];
  raw.forEach(function (x) { var n = parseInt(String(x).trim(), 10);
    if (n >= 0 && n <= 6 && String(n) === String(x).trim() && out.indexOf(n) < 0) out.push(n); });
  return out.sort(function (a, b) { return a - b; });
}
/** ☑ คิด OT — blank means ON (everybody had OT before the box existed); only an explicit no turns it off */
function atomOtEnabled_(staff) {
  var v = staff ? staff.EnableOT : '';
  if (v === false) return false;
  return !/^(NO|FALSE|0|OFF)$/i.test(String(v == null ? '' : v).trim());
}
/** the refusal when somebody whose OT is off is given OT — one sentence, on both sides */
function atomOtOffMsg_(staff) {
  var n = staff ? (staff.Nickname || staff.NameTH || staff.Name || staff.StaffID || '') : '';
  return (n ? n + ' ' : '') + 'ไม่คิด OT — เปิดได้ที่ข้อมูลพนักงาน › ☑ คิด OT';
}
/** this person's own OT rate (฿/hr), or null = use the school's. A blank, zero or nonsense cell is null —
 *  never ฿0, which would quietly pay nothing for hours somebody was told they would be paid for. */
function atomOwnOtRate_(staff) {
  var v = staff ? staff.OTRate : '';
  if (v == null || String(v).trim() === '') return null;
  var n = Number(String(v).replace(/,/g, ''));
  return (isFinite(n) && n > 0) ? Math.round(n * 100) / 100 : null;
}
/**
 * The admin's staff form → the seven columns above, checked and normalised IN PLACE on `d`. Only the
 * keys that are present are touched, so a save that does not carry them (staff-self, old clients)
 * changes nothing. Returns '' when fine, else the one sentence to show. Used by handleSaveStaff
 * (src/Staff.gs) and the engine's saveStaff so the two cannot disagree.
 */
function atomStaffWorkPatch_(d) {
  if (!d) return '';
  var hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (d.WorkDays !== undefined) d.WorkDays = atomWorkDaysList_(d.WorkDays).join(',');
  ['WorkStartTime', 'WorkEndTime'].forEach(function (k) {
    if (d[k] === undefined) return;
    var s = String(d[k] == null ? '' : d[k]).trim();
    var m = /^(\d{1,2}):(\d{2})/.exec(s);
    d[k] = m ? (('0' + m[1]).slice(-2) + ':' + m[2]) : s;
  });
  if (d.WorkStartTime && !hhmm.test(d.WorkStartTime)) return 'เวลาเข้างานไม่ถูกต้อง (ชช:นน)';
  if (d.WorkEndTime && !hhmm.test(d.WorkEndTime)) return 'เวลาเลิกงานไม่ถูกต้อง (ชช:นน)';
  if (d.WorkStartTime && d.WorkEndTime && d.WorkEndTime <= d.WorkStartTime) return 'เวลาเลิกงานต้องหลังเวลาเข้างาน';
  if (d.WorkDays) {
    if (!!d.WorkStartTime !== !!d.WorkEndTime) return 'กรุณากรอกทั้งเวลาเข้างานและเวลาเลิกงาน (หรือเว้นว่างทั้งคู่ = ใช้เวลาของกลุ่ม)';
    if (d.WorkStartDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(d.WorkStartDate || '').slice(0, 10))) return 'กรุณาเลือกวันที่เริ่มใช้ตารางนี้';
  }
  if (d.WorkStartDate !== undefined) d.WorkStartDate = String(d.WorkStartDate || '').slice(0, 10);
  if (d.WorkSkipBigCleaning !== undefined) d.WorkSkipBigCleaning = (d.WorkSkipBigCleaning === true || /^(YES|TRUE|1)$/i.test(String(d.WorkSkipBigCleaning || '').trim())) ? 'YES' : '';
  if (d.EnableOT !== undefined) {
    var on = !(d.EnableOT === false || /^(NO|FALSE|0|OFF)$/i.test(String(d.EnableOT == null ? '' : d.EnableOT).trim()));
    d.EnableOT = on ? 'YES' : 'NO';
    if (!on) d.OTRate = '';                       // OT off → no rate is kept (the field is greyed out)
  }
  if (d.OTRate !== undefined && d.OTRate !== '') {
    var n = Number(String(d.OTRate).replace(/,/g, ''));
    if (!isFinite(n) || n < 0) return 'อัตรา OT ต้องเป็นตัวเลขไม่ติดลบ';
    d.OTRate = n > 0 ? Math.round(n * 100) / 100 : '';   // 0 = blank = the school's rate, never ฿0
  }
  return '';
}

/* ===========================================================================================
 * 🛡️ THE FAMILY'S OWN INSURANCE (ประกันส่วนตัวของนักเรียน) — asked 2026-11-25.
 *
 * NOT the policy the school buys (studentPolicy_, the Insurance* columns, the PCHI form). This is
 * cover the family arranged themselves, with a company the school does not know, on terms the
 * school cannot guess — so it is FREE TEXT: who insures the child, the number on the card, what it
 * covers and up to how much, in the family's own words. Nothing here is computed from or billed.
 *
 * ONE column on STUDENTS (`PrivateInsurance`), JSON: { has:'YES'|'NO'|'', list:[{company, policyNo,
 * coverage, expiry, hotline}], at, by }. One column rather than a table because it is read with the
 * child and never on its own, and a new table is one more thing the move to Postgres must carry.
 *
 * Top level, like atomStaffHours_, because Apps Script's own writers (handleSaveStudent,
 * handleSaveStudentSelf in Staff.gs) clean it with THIS function — two copies of "what is a valid
 * policy" is how the parent's screen and the admin's would come to disagree.
 *
 *   atomPrivateIns_(raw)            → the stored value, read leniently (blank / broken → has:'')
 *   atomPrivateInsClean_(input, by) → { ok:true, value:'<json>', ins } | { ok:false, msg }
 * ========================================================================================== */
var PRIVATE_INS_MAX_ = 3;
function atomPrivateIns_(raw) {
  var o = raw;
  if (typeof o === 'string') { var s = o.trim(); if (!s) o = {}; else { try { o = JSON.parse(s); } catch (e) { o = {}; } } }
  if (!o || typeof o !== 'object') o = {};
  var str = function (v, n) { return String(v == null ? '' : v).trim().slice(0, n); };
  var list = (Array.isArray(o.list) ? o.list : []).slice(0, PRIVATE_INS_MAX_).map(function (x) { x = x || {};
    var ex = String(x.expiry == null ? '' : x.expiry).trim().slice(0, 10);
    return { company: str(x.company, 120), policyNo: str(x.policyNo, 60), coverage: str(x.coverage, 1000),
      expiry: /^\d{4}-\d{2}-\d{2}$/.test(ex) ? ex : '', hotline: str(x.hotline, 40) }; })
    .filter(function (x) { return x.company || x.policyNo || x.coverage; });
  var has = String(o.has || '').toUpperCase();
  has = has === 'YES' || has === 'NO' ? has : (list.length ? 'YES' : '');
  if (has === 'NO') list = [];
  return { has: has, list: list, at: str(o.at, 19), by: str(o.by, 60) };
}
function atomPrivateInsClean_(input, by, at) {
  var src = input;
  if (typeof src === 'string') { try { src = src.trim() ? JSON.parse(src) : {}; } catch (e) { return { ok: false, msg: 'ข้อมูลประกันส่วนตัวอ่านไม่ได้' }; } }
  src = src || {};
  var rawList = Array.isArray(src.list) ? src.list : [];
  if (rawList.length > PRIVATE_INS_MAX_) return { ok: false, msg: 'กรอกประกันส่วนตัวได้ไม่เกิน ' + PRIVATE_INS_MAX_ + ' กรมธรรม์' };
  var ins = atomPrivateIns_({ has: src.has, list: rawList });
  if (ins.has === 'YES') {
    if (!ins.list.length) return { ok: false, msg: 'เลือก "มีประกันส่วนตัว" แล้ว — กรุณากรอกชื่อบริษัทประกันและความคุ้มครอง' };
    for (var i = 0; i < ins.list.length; i++) {
      if (!ins.list[i].company) return { ok: false, msg: 'ประกันรายการที่ ' + (i + 1) + ': กรุณากรอกชื่อบริษัทประกัน' };
      if (!ins.list[i].coverage) return { ok: false, msg: 'ประกันรายการที่ ' + (i + 1) + ': กรุณากรอกความคุ้มครอง / วงเงิน' };
    }
  }
  ins.at = String(at || '').slice(0, 19); ins.by = String(by || '').slice(0, 60);
  return { ok: true, ins: ins, value: ins.has ? JSON.stringify(ins) : '' };
}

function createAtomAPI(M, GROWTH_STD) {
  const cfg = M.config;
  const p2 = n => String(n).padStart(2,'0');
  const todayLocal = () => { const d=new Date(); return d.getFullYear()+'-'+p2(d.getMonth()+1)+'-'+p2(d.getDate()); };
  // 🔒 a child's leave on a day before today is history (src/Parent.gs stdLeaveLocked_)
  const stdLeaveLocked_ = l => { const d=String((l&&l.Date)!=null?ymd(l.Date):'').slice(0,10); return !!d && d<todayLocal(); };
  const timeLocal = () => { const d=new Date(); return p2(d.getHours())+':'+p2(d.getMinutes()); };
  const stampLocal = () => todayLocal()+' '+timeLocal();
  /* EVERY BUSINESS RULE THE ENGINE ENFORCES WAS BEING REPORTED AS A CRASH.
   *
   * This set `e.code`. src/Code.gs's dispatch_ reads `err.apiCode` — the property apiError_ sets in
   * the .gs handlers — and falls back to 'INTERNAL' when it is missing. So an engine refusal left
   * here with the right Thai message and the code 'INTERNAL' attached to it.
   *
   * The parent still read the right sentence, so nothing looked broken from the outside. What broke
   * was the one report the school makes decisions from: "registerParent 82% INTERNALx9" in the
   * health report of 2026-08-30 was nine parents being told they were ALREADY REGISTERED — the
   * idempotency guard doing exactly its job — filed as nine server crashes. It is what sent this
   * session looking for an outage that was never there.
   *
   * Both names are set. `code` is what the engine and the mock browser path have always used;
   * `apiCode` is what GAS reads. Reproduced end to end through doPost before changing anything.
   */
  const fail = (code,msg)=>{ const e=new Error(msg); e.code=code; e.apiCode=code; throw e; };
  // month normalizer: Sheets coerces a 'YYYY-MM' cell to the date 'YYYY-MM-01', so ALWAYS compare
  // months via ym() (first 7 chars) — never raw ===, or bills/finance/OT-rollover silently mismatch.
  const ym = v => String(v==null?'':v).slice(0,7);
  // same idea one level down: a date cell may decode as 'YYYY-MM-DD HH:mm:ss' — compare the date part only
  const ymd = v => String(v==null?'':v).slice(0,10);
  /* 'YYYY-MM-DD' ± n days, as 'YYYY-MM-DD'.
   *
   * 🔴 `ymd` is a STRING SLICE, not a formatter — `ymd(new Date(...))` returns "Thu Nov 05", which
   * is what the first draft of the summer badge printed as a child's last day. Anchored at
   * 'T00:00:00Z' and read back through toISOString so the arithmetic happens in one timezone and
   * cannot land on the day before; the same pattern schoolDaysBetween_ already uses. */
  const shiftYmd_ = (d, n) => { const t=Date.parse(ymd(d)+'T00:00:00Z');
    return isNaN(t) ? '' : new Date(t + n*86400000).toISOString().slice(0,10); };
  // journal lifecycle: DRAFT = editable, parent not notified. Blank Status = legacy row, already sent.
  const jStatus_ = r => String((r&&r.Status)||'').toUpperCase()==='DRAFT' ? 'DRAFT' : 'SUBMITTED';
  /* ⏪ SENDING A FORGOTTEN DRAFT LATE (2026-11-06, the school's decision): as written, never edited,
   * within 7 days. Not the future, not older than a week. The same rule is in src/Journal.gs
   * (lateSendWindowGas_), which is what runs live — test_journal_late_send drives both. */
  const JOURNAL_LATE_DAYS = 7;
  const lateSendWindow_ = (date, today) => {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) fail('BAD_INPUT','วันที่ไม่ถูกต้อง');
    if(date > today) fail('BAD_INPUT','ส่งบันทึกของวันข้างหน้าไม่ได้');
    const t=new Date(today+'T12:00:00'); t.setDate(t.getDate()-JOURNAL_LATE_DAYS);
    const floor=t.getFullYear()+'-'+String(t.getMonth()+1).padStart(2,'0')+'-'+String(t.getDate()).padStart(2,'0');
    if(date < floor) fail('TOO_LATE','ส่งบันทึกย้อนหลังได้ไม่เกิน '+JOURNAL_LATE_DAYS+' วัน');
  };
  const staffViewer_ = p => { const r=String((p&&p.role)||''); return !!r && r!=='Parent' && r!=='guest'; };
  // normalize a vaccine record's dose dates to an array (accepts new `Dates` array / JSON string /
  // comma-joined string, or a legacy single `Date`). GAS decodeCell may already parse a JSON array.
  const vacDates_ = v => { let d = (v.Dates!=null) ? v.Dates : v.Date;
    if(Array.isArray(d)) return d.map(x=>String(x||'').trim()).filter(Boolean);
    if(d==null || d==='') return [];
    const s=String(d).trim();
    if(s[0]==='['){ try{ return JSON.parse(s).map(x=>String(x||'').trim()).filter(Boolean); }catch(e){} }
    return s.split(',').map(x=>x.trim()).filter(Boolean); };

  function haversine(la1,ln1,la2,ln2){ const R=6371000,r=x=>x*Math.PI/180;
    const dLa=r(la2-la1),dLn=r(ln2-ln1); const a=Math.sin(dLa/2)**2+Math.cos(r(la1))*Math.cos(r(la2))*Math.sin(dLn/2)**2;
    return Math.round(R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a))); }
  // age in whole months, TODAY by default — `on` gives the age on another day, which is what a
  // growth record needs: the age when they were measured, not when the numbers were typed in
  function ageMonths(dob,on){ const d=new Date(dob),n=on?new Date(String(on).slice(0,10)+'T00:00:00'):new Date();
    let m=(n.getFullYear()-d.getFullYear())*12+(n.getMonth()-d.getMonth()); if(n.getDate()<d.getDate())m--; return Math.max(0,m); }
  // A phone reports a point AND its own margin of error. Asking "is the dot inside?" instead of
  // "could they be inside?" told parents standing at the gate they were outside the school — 14% of
  // pickups in the 2026-08-11 report. The slack is capped (GpsAccuracySlack, default 50 m) so a
  // useless fix can never wave through someone at home. Mirrors assertWithinGeofence_ in Checkin.gs.
  function gpsSlack(acc){ const cap=Number(cfg.GpsAccuracySlack!=null?cfg.GpsAccuracySlack:50);
    const a=Number(acc); if(!isFinite(a)||a<=0) return 0;
    return Math.min(Math.round(a), (isFinite(cap)&&cap>=0)?cap:50); }
  /* 🔴 A FENCE WITH NO CENTRE LET EVERYONE THROUGH — see the long note on assertWithinGeofence_ in
   * src/Checkin.gs. `dist` is NaN when the school's coordinates are unset, and `NaN > radius` is
   * false, so the guard below stopped guarding and said nothing. Refused here too, because the two
   * halves must agree about a refusal (Phase 2.6) and because this is the half that runs after the
   * cutover. */
  /* BLANK is what "unset" looks like — not 0. hydrateConfig_ leaves an empty cell as '' (it coerces
   * only cells that match a number), so `''` and `0` are genuinely different here, and 0 is left
   * alone on purpose: several suites use GPS 0,0 with a huge Radius to mean "this test is not about
   * the fence". Refusing 0 would break that idiom to catch a case that cannot occur. */
  function schoolFixed_(){ const a=cfg.GPS_Lat, b=cfg.GPS_Lng;
    return a!=null && a!=='' && b!=null && b!=='' && isFinite(Number(a)) && isFinite(Number(b)); }
  function geo(lat,lng,acc){
    if(!schoolFixed_()) fail('NO_SCHOOL_GPS','ยังไม่ได้ตั้งพิกัดของโรงเรียน — แอดมินต้องตั้งค่าที่ ตั้งค่า › ตั้งค่าโรงเรียน ก่อนจึงจะลงเวลาได้');
    const dist=haversine(cfg.GPS_Lat,cfg.GPS_Lng,lat,lng); const slack=gpsSlack(acc);
    // the phone's OWN accuracy belongs in the message — `slack` is that figure already capped, so a
    // phone guessing to the nearest 2 km printed the same "50 ม." as one with a perfect fix. See
    // assertWithinGeofence_ in Checkin.gs (2026-08-24: a teacher inside the school, 620 m out).
    const a=Number(acc);
    const accTxt=(isFinite(a)&&a>0)
      ? ` · ความแม่นยำที่เครื่องแจ้ง ±${Math.round(a)} ม.${a>cfg.Radius*3?' (ต่ำมาก — โทรศัพท์อาจส่งตำแหน่งแบบคร่าวๆ)':''}`
      : ' · เครื่องไม่แจ้งความแม่นยำ';
    if(dist-slack>cfg.Radius) fail('OUT_OF_RANGE',`อยู่นอกรัศมีโรงเรียน (${dist} ม. เกิน ${cfg.Radius} ม.${slack?` · เผื่อความคลาดเคลื่อน GPS ${slack} ม.`:''}${accTxt})`);
    return dist; }
  /**
   * WHERE DOES THIS PHONE THINK IT IS — asked without punching anything.
   *
   * A teacher standing inside the school was told she was 620 m outside it (2026-08-24). Nobody
   * could tell whether the fence was wrong, the phone was wrong, or she really was down the road,
   * because the only way to ask was to attempt a check-in and read the refusal. This answers the
   * question on its own: the distance, the phone's own margin of error, and which of the two is the
   * problem. It changes nothing and records nothing.
   */
  function geoCheck_(lat,lng,acc){
    const la=Number(lat), ln=Number(lng), a=Number(acc);
    if(!isFinite(la)||!isFinite(ln)) return {ok:false, reason:'NO_FIX'};
    const dist=haversine(cfg.GPS_Lat,cfg.GPS_Lng,la,ln), slack=gpsSlack(a), radius=Number(cfg.Radius)||0;
    const inside=(dist-slack)<=radius;
    /* WHY it failed, which is the whole point. A fix this vague is not a location, it is a postcode:
     * Android's "approximate location" permission and a Wi-Fi/cell-tower fallback both land here,
     * and both are settings on the phone rather than anything about where the person is standing. */
    const vague = isFinite(a) && a > Math.max(150, radius*3);
    return {ok:inside, distance:dist, radius, slack, accuracy:isFinite(a)&&a>0?Math.round(a):null,
      vague, reason: inside?'OK':(vague?'VAGUE_FIX':'TOO_FAR'),
      // how far they would still be over even after every allowance
      over: Math.max(0, dist - slack - radius) };
  }
  // distance without enforcing the fence — used for parent CHECK-IN (allowed from anywhere; check-out still fenced)
  function geoSafe(lat,lng){ return haversine(cfg.GPS_Lat,cfg.GPS_Lng,lat,lng); }
  /**
   * ...and for the ONE CHILD at a time whose pick-up is exempt from the fence too.
   *
   * A phone that states its own accuracy as ±2000 m cannot be fenced by anything, and nothing in its
   * settings changes that — on 2026-08-29 one put a parent standing at the gate 620 m away. The
   * school confirms the family in person and an admin ticks STUDENTS.GeoExempt for that child.
   * Per child, recorded, and off by default: everybody else is fenced exactly as before.
   */
  const studentGeoExempt_ = sid => { const s=studentById(sid);
    return !!(s && /^(yes|true|1|y)$/i.test(String(s.GeoExempt==null?'':s.GeoExempt).trim())); };
  const studentById = id => M.students.find(s=>s.StudentID===id);
  const staffById = id => M.staff.find(s=>s.StaffID===id)||{};
  // Sequential id = MAX existing number + 1.
  // NEVER use list.length+1: after a delete — or on a non-contiguous imported list — length+1 reuses an
  // id that already exists. Two records sharing an id means find-by-id returns the WRONG one, so an edit
  // or delete silently hits the wrong person. (This is what put two parents on PAR-056.)
  function nextSeqId_(list, field, prefix, pad, sep){ sep = (sep===undefined?'-':sep); let mx=0;
    const re=new RegExp('^'+prefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'-?(\\d+)$');
    (list||[]).forEach(x=>{ const m=re.exec(String((x&&x[field])||'')); if(m){ const n=parseInt(m[1],10); if(n>mx)mx=n; } });
    return prefix+sep+String(mx+1).padStart(pad||0,'0'); }
  // duplicate-person detection for registration: an EXACT National-ID match, or (when the id is blank)
  // name+DOB for a student / name+phone for a parent. Prevents a re-submit creating a second row.
  const _nm=s=>String(s||'').trim().replace(/\s+/g,' ').toLowerCase();
  const _dig=s=>String(s==null?'':s).replace(/\D/g,'');
  const dupStudent_ = s2 => { const st=s2||{}; const nid=_dig(st.NationalID); const nm=_nm(st.NameTH||st.Name); const dob=String(st.DOB||'').slice(0,10);
    return (M.students||[]).find(x=> nid ? _dig(x.NationalID)===nid : (nm && _nm(x.NameTH||x.Name)===nm && String(x.DOB||'').slice(0,10)===dob)); };
  const dupParent_ = p2 => { const par=p2||{}; const nid=_dig(par.NationalID); const nm=_nm(par.NameTH||par.Name); const ph=_dig(par.Phone);
    return (M.parents||[]).find(x=> nid ? _dig(x.NationalID)===nid : (nm && _nm(x.NameTH||x.Name)===nm && _dig(x.Phone)===ph)); };
  /* An email is a KEY once Google sign-in is on: whoever owns the address is handed that account.
   * So it is stored lower-case and trimmed (Google treats case as noise; a lookup would not), and a
   * duplicate is REFUSED while the person typing it is still there to correct it. Two parents on one
   * family Gmail, or one mistyped character of a stranger's address, is the difference between a
   * convenience and showing somebody else's child. GAS enforces the same rule in Staff.gs. */
  const _email = v => String(v==null?'':v).trim().toLowerCase();
  const engEmail_ = (rows, email, idField, ownId) => { const e=_email(email);
    if(!e) return '';                                                    // clearing it is always allowed
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) fail('BAD_INPUT','รูปแบบอีเมลไม่ถูกต้อง: '+email);
    const clash=(rows||[]).find(x=> _email(x.Email)===e && String(x[idField]||'')!==String(ownId||''));
    if(clash) fail('EMAIL_TAKEN','อีเมล '+e+' ถูกใช้กับ '+(clash.NameTH||clash.Name||clash[idField])+' แล้ว — อีเมลหนึ่งใช้ได้กับคนเดียวเท่านั้น');
    return e; };
  const lateVs = (hhmm,t)=>{ const [h,m]=hhmm.split(':').map(Number); return Math.max(0,(t.getHours()*60+t.getMinutes())-(h*60+m)); };
  const toMin = hhmm => { const [h,m]=String(hhmm||'0:0').split(':').map(Number); return (h||0)*60+(m||0); };

  // Bank list for the PCHI insurance claim account — reference data from the insurer's own
  // "AtomNursery - PCHI Members Form" workbook (Setting sheet, column P "BANK CODE"). Their sample
  // row fills this field as "KBANK: ธนาคารกสิกรไทย จำกัด (มหาชน)", so the stored VALUE is
  // "<code>: <Thai name>"; the EN label is only for display. Embedded here (not SCHOOL_CONFIG)
  // because the engine never persists config — this way mock and GAS serve the identical list.
  const INSURANCE_BANKS = [
    {code:'AMERICA',th:'ธนาคารแห่งอเมริกา เนชั่นแนล แอสโซซิเอชั่น',en:'BANK OF AMERICA NATIONAL ASSOCIATION'},
    {code:'ANZ',th:'ธนาคารเอเอ็นแซด (ไทย) จำกัด (มหาชน)',en:'ANZ BANK (THAI) PUBLIC COMPANY LIMITED'},
    {code:'BAAC',th:'ธนาคารเพื่อการเกษตรและสหกรณ์การเกษตร',en:'BANK FOR AGRICULTURE AND AGRICULTURAL COOPERATIVES'},
    {code:'BAY',th:'ธนาคารกรุงศรีอยุธยา จำกัด (มหาชน)',en:'BANK OF AYUDHYA PUBLIC COMPANY LIMITED'},
    {code:'BBL',th:'ธนาคารกรุงเทพ จำกัด (มหาชน)',en:'BANGKOK BANK PUBLIC COMPANY LIMITED'},
    {code:'BNPP',th:'ธนาคารบีเอ็นพี พารีบาส์ สาขากรุงเทพฯ',en:'BNP PARIBAS, BANGKOK BRANCH'},
    {code:'BOC',th:'ธนาคารแห่งประเทศจีน สาขากรุงเทพฯ',en:'BANK OF CHINA'},
    {code:'BOT',th:'ธนาคารแห่งประเทศไทย',en:'BANK OF THAILAND'},
    {code:'BTMU',th:'ธนาคารแห่งโตเกียว-มิตซูบิชิ ยูเอฟเจ สาขากรุงเทพฯ',en:'THE BANK OF TOKYO-MITSUBISHI UFJ, LIMITED, BANGKOK BRANCH'},
    {code:'CIMBT',th:'ธนาคาร ซีไอเอ็มบี ไทย จำกัด (มหาชน)',en:'CIMB THAI BANK PUBLIC COMPANY LIMITED'},
    {code:'CITI',th:'ธนาคารซิตี้แบงก์',en:'CITIBANK, N.A., BANGKOK BRANCH'},
    {code:'DB',th:'ธนาคารดอยซ์แบงก์',en:'DEUTSCHE BANK AKTIENGESELLSCHAFT'},
    {code:'GSB',th:'ธนาคารออมสิน',en:'GOVERNMENT SAVINGS BANK'},
    {code:'HSBC',th:'ธนาคารฮ่องกงและเซี่ยงไฮ้แบงกิ้งคอร์ปอเรชั่น จำกัด',en:'THE HONGKONG AND SHANGHAI BANKING CORPORATION LIMITED'},
    {code:'ICBC(Thai)',th:'ธนาคารไอซีบีซี (ไทย) จำกัด (มหาชน)',en:'INDUSTRIAL AND COMMERCIAL BANK OF CHINA (THAI) PUBLIC COMPANY LIMITED'},
    {code:'ISBT',th:'ธนาคารอิสลามแห่งประเทศไทย',en:'ISLAMIC BANK OF THAILAND'},
    {code:'KBANK',th:'ธนาคารกสิกรไทย จำกัด (มหาชน)',en:'KASIKORNBANK PUBLIC COMPANY LIMITED'},
    {code:'KK',th:'ธนาคารเกียรตินาคิน จำกัด (มหาชน)',en:'KIATNAKIN BANK PUBLIC COMPANY LIMITED'},
    {code:'KTB',th:'ธนาคารกรุงไทย จำกัด (มหาชน)',en:'KRUNG THAI BANK PUBLIC COMPANY LIMITED'},
    {code:'LH BANK',th:'ธนาคารแลนด์ แอนด์ เฮ้าส์ จำกัด (มหาชน)',en:'LAND AND HOUSES RETAIL BANK PUBLIC COMPANY LIMITED'},
    {code:'MEGA ICBC',th:'ธนาคาร เมกะ สากลพาณิชย์ จำกัด (มหาชน)',en:'MEGA INTERNATIONAL COMMERCIAL BANK PUBLIC COMPANY LIMITED'},
    {code:'MHCB',th:'ธนาคารมิซูโฮ คอร์ปอเรต จำกัด',en:'MIZUHO CORPORATE BANK LIMITED'},
    {code:'RBS',th:'ธนาคารเดอะรอยัลแบงก์อ๊อฟสกอตแลนด์ เอ็น.วี. สาขากรุงเทพฯ',en:'THE ROYAL BANK OF SCOTLAND N.V. , BANGKOK BRANCH'},
    {code:'SCB',th:'ธนาคารไทยพาณิชย์ จำกัด (มหาชน)',en:'SIAM COMMERCIAL BANK PUBLIC COMPANY LIMITED'},
    {code:'SCBT',th:'ธนาคารสแตนดาร์ดชาร์เตอร์ด (ไทย) จำกัด (มหาชน)',en:'STANDARD CHARTERED BANK (THAI) PUBLIC COMPANY LIMITED'},
    {code:'SCIB',th:'ธนาคารนครหลวงไทยจำกัด (มหาชน)',en:'City Bank Public Company Limited'},
    {code:'SMBC',th:'ธนาคารชูมิโตโม มิตซุย แบงกิ้ง คอร์ปอเรชั่น',en:'SUMITOMO MITSUI BANKING CORPORATION'},
    {code:'TBANK',th:'ธนาคารธนชาต จำกัด (มหาชน)',en:'THANACHART BANK PUBLIC COMPANY LIMITED'},
    {code:'TCRB',th:'ธนาคารไทยเครดิต เพื่อรายย่อย จำกัด (มหาชน)',en:'THAI CREDIT RETAIL BANK PUBLIC COMPANY LIMITED'},
    {code:'TISCO',th:'ธนาคารทิสโก้ จำกัด (มหาชน)',en:'TISCO BANK PUBLIC COMPANY LIMITED'},
    {code:'TTB',th:'ธนาคารทหารไทย จำกัด (มหาชน)',en:'TMB BANK PUBLIC COMPANY LIMITED'},
    {code:'UOBT',th:'ธนาคารยูโอบี จำกัด (มหาชน)',en:'UNITED OVERSEAS BANK (THAI) PUBLIC COMPANY LIMITED'},
  ];

  // ---- plans / OT ----
  const planById = id => (cfg.Plans||[]).find(p=>p.id===id) || null;
  // A child with NO package must cost NOTHING and show NOTHING. This used to fall back to the first
  // plan in the list, so every unassigned child silently inherited it — on live that is the 3,000
  // monthly package, and it reached the bills, the payment screens and prepay, not just a label.
  // Only the END TIME still falls back (OT has to be measured against something, and the school-wide
  // default is the honest answer there); the price is 0 and the labels are blank.
  const NO_PLAN = () => ({ id:'', labelTH:'', labelEN:'', price:0,
    end:String(cfg.DefaultCheckOutTime || ((cfg.Plans||[])[0]||{}).end || '17:00').slice(0,5) });
  const studentPlan = s => planById(s&&s.Plan) || NO_PLAN();
  // Per-student leave time (individual schedule) overrides the plan end. OT is measured against THIS,
  // so a child whose day ends 18:00/19:00 is never charged OT from 17:00. Blank → fall back to plan end.
  const studentEndTime = s => { const e=String((s&&(s.EndTime||s.LeaveTime))||'').trim(); return /^\d{1,2}:\d{2}/.test(e) ? e.slice(0,5) : studentPlan(s).end; };
  // OT is measured against OTGraceUntil when set (a child on the 17:00 rate may be allowed to be
  // picked up until 18:00 with NO OT), otherwise the nominal end time. Decoupled from EndTime so the
  // plan price/schedule stays put while the OT-free cutoff moves per student.
  const otThreshold = s => { const g=String((s&&s.OTGraceUntil)||'').trim(); return /^\d{1,2}:\d{2}/.test(g) ? g.slice(0,5) : studentEndTime(s); };
  /**
   * WHICH DAY OF THE MONTH THIS FAMILY PAYS ON, and the date that makes for a given month.
   *
   * Every bill was stamped DueDate = the 5th, for everybody, because that is what the code said. But
   * families are not all paid on the same day, and the school agrees a date with each of them — "ทุก
   * วันที่ 15". Everyone whose day was not the 5th was overdue on paper from the 6th of every month.
   *
   * Blank falls back to the school-wide BillingDueDay (5). A day later than the month is short —
   * the 31st in November — becomes the LAST day of that month rather than rolling into the next one,
   * which would move the due date past the month the bill is for.
   */
  const BILL_REMIND_DAYS = 5;   // how many days before a round falls due the admin is told it is not billed yet
  const billingDayOf = s => { const d=parseInt(String((s&&s.BillingDay)||'').trim(),10);
    if(d>=1&&d<=31) return d;
    const c=parseInt(String(cfg.BillingDueDay!=null?cfg.BillingDueDay:5),10);
    return (c>=1&&c<=31)?c:5; };
  const billDueDate = (s, month) => { const m=ym(month||todayLocal().slice(0,7));
    const [Y,Mo]=m.split('-').map(Number);
    const last=new Date(Y,Mo,0).getDate();
    return m+'-'+String(Math.min(billingDayOf(s), last)).padStart(2,'0'); };
  // per-student monthly discount (MASTER on the student) applied to the tuition base. Unit '%' or 'บาท'.
  // Deducted silently at bill generation → the parent just sees a lower tuition, never a discount line.
  const studentDiscount_ = (s, base) => { const amt=Number(s&&s.DiscountAmount||0); if(!(amt>0))return 0;
    const pct=/%|percent/i.test(String((s&&s.DiscountUnit)||'')); const d=pct ? (Number(base)||0)*amt/100 : amt;
    return Math.min(Math.max(0,Math.round(d)), Number(base)||0); };
  const studentStartTime = s => { const e=String((s&&s.StartTime)||'').trim(); return /^\d{1,2}:\d{2}/.test(e) ? e.slice(0,5) : (cfg.DefaultStudentIn||'08:00'); };
  /**
   * The insurance policy the SCHOOL bought for a child, as one object.
   *
   * `has` is the only field anyone should branch on. It is deliberately NOT `!!s.InsuranceHas`
   * alone: the tick and the details are entered at different times, and a policy whose number and
   * sum insured are filled in is a policy whether or not somebody remembered the checkbox. A card
   * that hid a real policy number because of an unticked box would be the exact failure this exists
   * to prevent — a parent at a hospital counter with nothing to show.
   *
   * Every field is a string, blank when unset; the screens print '-' for a blank rather than an
   * empty line, which is how the school's own records read.
   */
  /* 🛡️ the family's own insurance (atomPrivateIns_ above) — cleaned once, refused in Thai */
  const privateInsOrFail_ = (v, by) => { const r=atomPrivateInsClean_(v, by, stampLocal());
    if(!r.ok) fail('BAD_INPUT', r.msg); return r.value; };
  /* what each reader is given. A teacher at a hospital door needs WHO insures the child, WHAT it
   * covers and the number to ring — not the policy number, the same line the school drew for its own
   * policy (studentProfile `care`). The admin and the family see the whole entry. */
  const privateInsView_ = (s, full) => { const x=atomPrivateIns_(s&&s.PrivateInsurance); const d=ymd(todayLocal());
    return { has:x.has, at:x.at, list:x.list.map(it=>Object.assign({company:it.company, coverage:it.coverage, hotline:it.hotline,
      expiry:it.expiry, expired:!!(it.expiry && d>it.expiry)}, full?{policyNo:it.policyNo}:{})) }; };
  function studentPolicy_(s, onDate){ s=s||{};
    const g=k=>String(s[k]==null?'':s[k]).trim();
    const p={ plan:g('InsurancePlan'), type:g('InsuranceType'),
      policyNo:g('InsurancePolicyNo'), company:g('InsuranceCompany'),
      insured:g('InsuredName'), owner:g('InsuranceOwner'), status:g('InsuranceStatus'),
      start:ymd(s.InsuranceStart||''), expiry:ymd(s.InsuranceExpiry||''),
      sum:g('InsuranceSum'), benefits:g('InsuranceBenefits'), hotline:g('InsuranceHotline'),
      card:g('InsuranceCardImage') };
    const onFile = !!s.InsuranceHas || !!(p.policyNo||p.plan||p.company||p.sum||p.benefits);
    /* 🔴 A POLICY THAT HAS RUN OUT IS NOT COVER (2026-10-12).
     *
     * `has` was true the moment ANY policy field was filled in, and the expiry date was printed but
     * never consulted. So a card went on reading "มีประกัน" with last year's policy number for as
     * long as the row existed — and the person who reads that card is a teacher standing at a
     * hospital counter deciding what to tell the family.
     *
     * Found while adding summer terms: the school has decided NOT to insure a four-week stay
     * ("ไม่ทำประกันให้ เนื่องจากช่วงเวลาสั้นเกิน"), which is theirs to decide — but the app must not
     * then claim the child is covered. It turned out to be true of every child whose policy had
     * lapsed, not only the summer ones, so this is a live fix and not a summer feature.
     *
     * `expired` is kept separate from `has` on purpose: the number and the hotline are still worth
     * showing, because renewing or querying a lapsed policy needs them. What changes is that
     * nothing may read `has` and believe there is cover today. */
    const d = ymd(onDate||todayLocal());
    p.expired = !!(p.expiry && d > p.expiry);
    p.onFile  = onFile;
    p.has = onFile && !p.expired;
    return p; }

  // ---- enrolment date vs billing --------------------------------------------------------------
  // A child is billed from the month they actually START, not from the month their record was typed
  // in: a new student entered in August who starts in September must not get an August bill, and a
  // returning child who comes back mid-month is charged by the school's chosen rule for that month.
  // 'YYYY-MM-DD' of the first real day at school; blank = no restriction (bill as before).
  const enrolDate_ = s => { const d=String((s&&s.EnrollDate)||'').trim(); const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(d);
    return m ? m[0] : (d ? (function(){ const x=new Date(d); return isNaN(x)?'':ymd(x); })() : ''); };
  // has this student started by the given MONTH? used for billing, which is monthly
  function enrolledBy_(s, month){ const e=enrolDate_(s);
    if(!e || e.slice(0,7) <= ym(month)) return true;
    return !!termInMonth_(s, month); }       // a term is a start of its own
  // has this student started by the given DAY? used wherever "is this child here right now" is the
  // question — a child starting on the 15th is not on today's class list on the 3rd. Billing and
  // attendance genuinely need different granularities; using the monthly one for both made the DSPM
  // tab (day rule, client-side) and the DSPM card (month rule) disagree — 9 vs 11 in Nursery 1.
  function enrolledOn_(s, date){ const e=enrolDate_(s); return !e || e <= ymd(date||todayLocal()); }
  const daysInMonth_ = mm => { const [y,m]=String(mm).split('-').map(Number); return new Date(y, m, 0).getDate(); };
  /**
   * Tuition for `month` after the mid-month rule. Full price for every month except the one the
   * child actually starts in, and only when they start after the 1st. Modes (STUDENTS.ProrateMode):
   *   FULL (default) · HALF · DAILY (price x remaining days / days in month) · MANUAL (ProrateAmount)
   * Returns {amount, prorated, mode, days, ofDays} so the bill can say WHY it is not the full price.
   */
  function tuitionForMonth_(s, month, fullPrice){
    const full=Math.max(0, Number(fullPrice)||0);
    /* 🔴 THE MONTH THIS CHILD'S CURRENT PERIOD BEGAN — not the month they first ever enrolled.
     *
     * A child back for the summer enrolled years ago, so `enrolDate_` never matches the month being
     * billed and the part-month rule below could never fire: they would be charged a FULL month for
     * a fortnight, silently, with nothing to see. The school's answer to a part month is "แอดมิน
     * ใส่ราคาเอง" (ProrateMode='MANUAL'), and that setting would simply have been ignored.
     *
     * Falls back to the enrolment date whenever there is no term, so nothing changes for the 31
     * children who are here all year. */
    const t=termInMonth_(s, month);
    const e=(t && ymd(t.From||'')) || enrolDate_(s), mm=ym(month);
    if(!e || e.slice(0,7)!==mm) return {amount:full, prorated:false, mode:'FULL', days:0, ofDays:0};
    const startDay=Number(e.slice(8,10))||1, total=daysInMonth_(mm);
    if(startDay<=1) return {amount:full, prorated:false, mode:'FULL', days:total, ofDays:total};
    const remain=total-startDay+1;
    const mode=String((s&&s.ProrateMode)||'FULL').toUpperCase();
    let amount=full;
    if(mode==='HALF') amount=Math.round(full/2);
    else if(mode==='DAILY') amount=Math.round(full*remain/total);
    else if(mode==='MANUAL') amount=Math.max(0, Number((s&&s.ProrateAmount)||0));
    return {amount, prorated:mode!=='FULL', mode, days:remain, ofDays:total};
  }
  // how the mid-month charge was worked out, in words the parent can read on the bill
  const prorateLabel_ = pr => pr.mode==='HALF' ? 'ครึ่งเดือน'
    : pr.mode==='DAILY' ? ('เฉลี่ยตามวัน '+pr.days+'/'+pr.ofDays+' วัน')
    : pr.mode==='MANUAL' ? 'ยอดที่กำหนดเอง' : 'เต็มเดือน';
  // Default class for a NEW student by age band (Premium is never auto — school assigns it manually):
  //   0–1y → Nursery Baby · 1–2y → Nursery 1 · 2–3y → Nursery 2 · 3y+ → Nursery 3.
  // Only a class present in the department master is used; otherwise blank (school assigns manually).
  function defaultClassByAge_(dob){ const m=ageMonths(dob); if(!(m>=0)) return '';
    const name = m<12?'Nursery Baby' : m<24?'Nursery 1' : m<36?'Nursery 2' : 'Nursery 3';
    const deps=(Array.isArray(cfg.Departments)?cfg.Departments:String(cfg.Departments||'').split(',')).map(x=>String(x).trim());
    return deps.indexOf(name)>=0 ? name : ''; }
  // teacher OT hours: ≥OTRoundUpMinutes within an hour rounds up to a full hour
  function otHoursRule(min){ if(min<=0)return 0; const h=Math.floor(min/60), rem=min%60; return h+(rem>=Number(cfg.OTRoundUpMinutes||50)?1:0); }
  // FLAT hourly rate for teacher OT — StaffOTHourlyRate (default 100), editable in Settings. It used
  // to be derived per salary from the Thai labour-law formula (1.5 × salary ÷ 30 ÷ 8), which is why
  // the payroll screen printed "× 89.38". The word 'auto' restores that derivation.
  /* 🗓️ OT PER PERSON (ผอ. 27 พ.ย. + 11 ธ.ค.): every member of staff has ☑ คิด OT (EnableOT, blank = on) and
   * their own rate (OTRate, blank = the school's StaffOTHourlyRate). Unticked = no OT of ANY kind for them —
   * the evening OT the clock-out works out, OT วันหยุด, and OT an admin adds by hand. The same rule is
   * atomOtEnabled_ at the top of this file, so Apps Script reads it the same way. */
  function otEnabled_(staff){ return atomOtEnabled_(staff); }
  const otOffMsg_ = st => atomOtOffMsg_(st);
  function staffOtRate(staff){ const own=atomOwnOtRate_(staff); if(own!=null) return own;
    const c=String(cfg.StaffOTHourlyRate==null?100:cfg.StaffOTHourlyRate).trim();
    if(c.toLowerCase()==='auto'){ const sal=Number((staff&&staff.BaseSalary)||0);
      if(sal>0) return Math.round(sal/30/8*1.5*100)/100; }
    return Number(parseFloat(c)||cfg.OTRatePerHour||100); }
  function staffById_(id){ return M.staff.find(x=>x.StaffID===id)||{}; }
  /* Big Cleaning Day: a monthly mandatory workday the admin sets. It COUNTS AS WORK — it is not a
   * holiday even when it lands on a Saturday — but it is worked to its OWN hours rather than each
   * staff group's normal schedule, so lateness and OT that day are measured against these two and
   * nobody is marked late for keeping to the day they were actually asked to work. Attendance also
   * credits a diligence bonus (เบี้ยขยัน). Set by the admin; the defaults are the school's usual ones.
   */
  function bigCleaningList_(){ const v=cfg.BigCleaningDays; return (Array.isArray(v)?v:String(v||'').split(',')).map(x=>String(x).trim()).filter(Boolean); }
  /**
   * This person's hours on this date — the shift, what a Big Cleaning day or a half-day holiday does
   * to it, and how late counts as late. Gathers the facts out of M and hands them to atomStaffHours_,
   * which holds the rule (see the block above createAtomAPI). Nothing here decides anything.
   */
  /** 🗓️ this person's own week on this date — atomWorkday_ (top of file) with the facts out of M */
  function workdayOf_(s, date){ s=s||{}; const d=ymd(date||todayLocal());
    return atomWorkday_({ date:d, workDays:s.WorkDays, workFrom:ymd(s.WorkStartDate||''),
      workIn:cfgTime_(s.WorkStartTime,''), workOut:cfgTime_(s.WorkEndTime,''), skipBigClean:s.WorkSkipBigCleaning,
      bigCleaning:isBigCleaning_(d) }); }
  /** is this a day this person is expected in (a school holiday aside — that closes it for everybody) */
  function worksOn_(s, date){ return workdayOf_(s, date).works; }
  /** days of entitlement a leave costs: this person's working days only — the twin of leaveWorkDays_ in
   *  src/Leave.gs (weekend, whole-day holiday and own off days skipped; Big Cleaning counts unless excused) */
  function leaveWorkDays_(st, start, end, half){
    const s0=ymd(start), e0=ymd(end), closed={};
    (M.holidays||[]).forEach(h=>{ if(!(cfgTime_(h.StartTime,'')||cfgTime_(h.EndTime,''))) closed[ymd(h.Date)]=1; });
    let n=0;
    for(let t=new Date(s0+'T00:00:00Z'), g=0; g<400; t.setUTCDate(t.getUTCDate()+1), g++){
      const d=t.toISOString().slice(0,10); if(d>e0) break;
      if(closed[d] || !worksOn_(st, d)) continue; n++; }
    if(n<1) fail('NOT_A_WORKDAY','ช่วงที่เลือกไม่มีวันทำงานของคุณ (เสาร์-อาทิตย์ วันหยุดโรงเรียน หรือวันที่ไม่ได้ทำงาน) — ไม่ต้องยื่นใบลา');
    return half?0.5:n; }
  function staffHoursOn_(staffId, date){
    const d=ymd(date||todayLocal());
    const w=(M.workSchedule||[]).find(x=>String(x.StaffID)===String(staffId))||{};
    const s=staffById_(staffId)||{};
    const wd=workdayOf_(s, d);
    const g=(M.staffGroups||[]).find(x=>x.GroupName===s.StaffGroup)||{};
    const hol=(M.holidays||[]).find(h=>ymd(h.Date)===d)||null;
    return atomStaffHours_({
      checkIn:  wd.checkIn  || cfgTime_(w.CheckInTime,'')  || cfgTime_(g.CheckInTime,'')  || cfgTime_(cfg.DefaultCheckInTime,'08:00'),
      checkOut: wd.checkOut || cfgTime_(w.CheckOutTime,'') || cfgTime_(g.CheckOutTime,'') || cfgTime_(cfg.DefaultCheckOutTime,'17:00'),
      offDay: !wd.works,
      bigCleaning: isBigCleaning_(d), bigCleanIn: bigCleaningIn_(), bigCleanOut: bigCleaningOut_(),
      holStart: hol?cfgTime_(hol.StartTime,''):'', holEnd: hol?cfgTime_(hol.EndTime,''):'',
      grace: Number(cfg.LateGraceMinutes||0), window: cfg.HolidayReopenWindowMinutes });
  }
  const isBigCleaning_ = date => bigCleaningList_().indexOf(String(date))>=0;
  /**
   * Is the school open, and OPEN TO WHOM — the one answer, computed once and served to every screen.
   *
   * There are two questions here and they have different answers on a Big Cleaning day: the teachers
   * are in and being paid, the nursery is shut to the families. Anything that re-derives this on the
   * client gets it wrong sooner or later — the Admin dashboard did exactly that and, on a holiday
   * that was also a Big Cleaning day, marked all 31 children ขาด. So the rule lives HERE and the
   * handlers (schoolDay, dashboard) hand it out; no screen works it out for itself.
   */
  const schoolDayFor_ = (d, atTime) => { const date=ymd(d||todayLocal());
    const bc=isBigCleaning_(date);
    const hol=(M.holidays||[]).find(h=>ymd(h.Date)===date);
    const g=new Date(date+'T00:00:00').getDay(); const weekend=(g===0||g===6);
    /* A HOLIDAY CAN BE HALF A DAY. "19/08 08:00–12:30" means the school is shut for that window and
     * open around it: no check-in or pick-up while it lasts, and the calendar says so. Both times
     * blank means the whole day, which is how every holiday entered before this behaved — and an
     * unreadable cell (Sheets can hand a time back as an 1899 Date) falls back to blank, i.e. the
     * whole day, rather than to midnight, which would silently un-close the afternoon.
     * A weekend and a Big Cleaning day are whole-day facts and are not affected. */
    const hs=hol?cfgTime_(hol.StartTime,''):'', he=hol?cfgTime_(hol.EndTime,''):'';
    const partial=!!(hol&&(hs||he));
    // "now" only means something for TODAY. Asked about another date, the honest answer is whether
    // that day is off ALL day; the window is reported separately for the calendar to draw.
    const isToday=(date===todayLocal());
    const now=cfgTime_(atTime, timeLocal());
    const holNow=!!hol && (!partial || !isToday || ((!hs||now>=hs) && (!he||now<=he)));
    const holAllDay=!!hol && !partial;
    const closed=!bc && (weekend || holNow);              // shut RIGHT NOW, for STAFF
    const closedStd=!!(weekend || holNow);                // ...and for the CHILDREN
    /* 🔴 WHO IS STILL EXPECTED ON A CLOSED DAY — and this field is the fix for a defect that made
     * the whole OT-วันหยุด feature unusable (reported 2026-10-16).
     *
     * assertStudentDayOpen_ has always let a named child through (isHolidayAttendee_), and
     * staffCheckin has always let a teacher with OT วันหยุด through. BOTH SERVERS SAID YES. But the
     * screens asked `closedForStudents`, which answers for the SCHOOL, and hid the buttons — so a
     * teacher was rostered, a child was named, the admin dashboard said in so many words "สำหรับคน
     * กลุ่มนี้ วันนี้คือวันทำงาน", and neither the parent nor the teacher had anything to press.
     *
     * The teacher's own card was fixed this way once already (`att.holidayOT` on
     * myAttendanceToday): the answer has to travel with the PERSON, because a question about one
     * child cannot be answered by a fact about the school. The children's half never got the same
     * treatment — this is it.
     *
     * Only read on a day that is actually shut: on an ordinary morning the answer is always "every
     * child", and HOLIDAY_ATTEND has no business on the home screen's critical path. */
    return { date, closed, closedForStudents:closedStd, bigCleaning:bc, weekend,
      openStudentIds: closedStd ? holidayAttendIds_(date) : [],
      // the whole day off, as opposed to shut for part of it — what a calendar cell needs to know
      closedAllDay: !bc && (weekend || holAllDay),
      partial, holStart:hs, holEnd:he,
      // a Big Cleaning day is worked to ITS OWN hours, so the screen can say which ones apply
      bcIn: bc ? bigCleaningIn_() : '', bcOut: bc ? bigCleaningOut_() : '',
      // the reason follows whoever is shut out — on a Big Cleaning Saturday the staff are in but the
      // families are not, and their card still has to say why
      reason: (weekend||hol) ? (hol?(hol.NameTH||hol.NameEN||hol.Name||'วันหยุด'):'วันหยุดสุดสัปดาห์') : '',
      reasonEN: (weekend||hol) ? (hol?(hol.NameEN||hol.NameTH||hol.Name||'Holiday'):'Weekend') : '' }; };
  // A time that isn't a real HH:mm falls back to the default rather than becoming midnight — a
  // config cell can come back from Sheets as a Date, and 'Sat Dec 30 1899…' must never be treated
  // as a working time (see getConfigTime_ / hydrateConfig_ on the GAS side).
  const cfgTime_ = (v, dflt) => { const s=String(v==null?'':v).trim().slice(0,5);
    return /^\d{2}:\d{2}$/.test(s) ? s : dflt; };
  /**
   * WHEN is an announcement on show — one answer, for every screen.
   *
   * A school announcement now has a time as well as a date: "19/08 from 06:00 until 19/08 12:30".
   * A missing time means the whole of that day — 00:00 at the start, 23:59 at the end — so every
   * announcement written before this existed keeps behaving exactly as it did.
   *
   * The parent's list used to apply the date rule itself, in the browser, while the popup applied it
   * here. Two copies of a rule is how a screen ends up showing something the server thinks is over
   * (it has happened twice this month with "is the school open"), so the phase is computed HERE and
   * sent with each row: 'soon' (not started) · 'live' (showing) · 'ended'.
   *
   * A Sheets cell may hand back a time as a 1899 Date; cfgTime_ turns anything unparseable into the
   * default rather than into midnight, which would silently end an announcement a day early.
   */
  const annPhase_ = (a, nowD, nowT) => {
    const d = nowD || todayLocal(), t = nowT || timeLocal();
    const s = ymd(a && a.StartDate), e = ymd(a && a.EndDate);
    if (s) { const st = cfgTime_(a.StartTime, '00:00');
      if (d < s || (d === s && t < st)) return 'soon'; }
    if (e) { const et = cfgTime_(a.EndTime, '23:59');
      if (d > e || (d === e && t > et)) return 'ended'; }
    return 'live';
  };
  // newest first, by the day it was created and then by id — two announcements written on the same
  // day still come back in the order they were written, because AnnID counts up
  const annNum_ = a => { const m=/^ANN-?(\d+)$/.exec(String((a&&a.AnnID)||'')); return m?Number(m[1]):0; };
  const annSort_ = (a,b) => String(ymd(b.Date||b.StartDate)).localeCompare(String(ymd(a.Date||a.StartDate))) || (annNum_(b)-annNum_(a));
  /**
   * Is this child away today, and why? ONE answer, used by the teacher's class list, the parent's
   * home screen and the check-in guard — a leave that one screen honours and another does not is
   * worse than no leave at all.
   */
  /** A child's day away in the school's words (stored value → label). Same table as STD_LV in app.js. */
  const STD_LV_TH_={ 'ลาป่วย': 'น้องไม่สบาย', 'นัดแพทย์': 'น้องมีนัดคุณหมอ / ฉีดวัคซีน',
    'ลาพักร้อน': 'น้องไปเที่ยว / ต่างจังหวัดกับครอบครัว', 'ลากิจ': 'ครอบครัวมีธุระ',
    'อื่นๆ': 'น้องขอหยุดอยู่บ้าน', 'ขาด': 'ยังไม่ได้รับแจ้งจากผู้ปกครอง' };
  const stdLvTH_ = v => STD_LV_TH_[leaveTypeTH_(v)] || String(v||'').trim();
  function studentLeaveToday_(sid, onDate){
    const d=ymd(onDate||todayLocal());
    const lv=(M.studentLeaves||[]).find(l=>String(l.StudentID)===String(sid)&&ymd(l.Date)===d)||null;
    return {onLeave:!!lv, leaveType:lv?(lv.Type||'ลา'):'', leaveReason:lv?(lv.Reason||''):''};
  }
  const bigCleaningIn_  = () => cfgTime_(cfg.BigCleaningIn,  '08:30');
  const bigCleaningOut_ = () => cfgTime_(cfg.BigCleaningOut, '17:00');
  // enrich an OT record with the staff's names + that day's check-in / check-out (so the approver can see
  // when they arrived vs when they left — the leave time is what drove the OT).
  // OT วันหยุด is a lump sum with no hours behind it — asked in one place so no re-pricing path
  // (approval, edit, a rate correction) can quietly turn an agreed amount into hours × rate = 0.
  const isHolidayOT_ = r => String((r&&r.Kind)||'').toUpperCase()==='HOLIDAY';
  function otView_(r){ const s=staffById_(r.StaffID)||{}; let ci='', co='';
    if(ymd(r.Date)===todayLocal()){ const a=(M.staffAttendanceToday||[]).find(x=>x.StaffID===r.StaffID); if(a){ci=a.CheckIn||'';co=a.CheckOut||'';} }
    else { const a=(M.staffAttendanceHistory||[]).find(x=>x.StaffID===r.StaffID&&ymd(x.Date)===ymd(r.Date)); if(a){ci=a.In||a.CheckIn||'';co=a.Out||a.CheckOut||'';} }
    return Object.assign({}, r, {name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,dept:s.Department,
      CheckIn:ci, CheckOutActual:co||r.ActualOut||''}); }
  // enrich a leave request with the requester's names (so lists show a nickname, not STF-xxx)
  // '' | 'AM' (ครึ่งวันเช้า) | 'PM' (ครึ่งวันบ่าย) — anything else is a full day
  function halfDay_(v){ const s=String(v||'').toUpperCase().trim(); return (s==='AM'||s==='PM')?s:''; }
  /* 🔴 ONE PERSON, ONE LEAVE PER SLOT (2026-11-06) — the engine half of leaveOverlap_ in src/Leave.gs,
   * which is what runs live; read the note there. Waiting or approved holds the slot; a full day
   * clashes with anything that day; AM and PM of one day do not clash. test_leave_overlap drives both. */
  const LEAVE_HOLDS_SLOT_ = { PENDING_LEADER:1, PENDING_ADMIN:1, APPROVED:1 };
  const leaveSlot_ = l => ({ start: ymd(l.StartDate||''), end: ymd(l.EndDate||'')||ymd(l.StartDate||''), half: halfDay_(l.HalfDay) });
  const leavesClash_ = (a,b) => !!a.start && !!b.start && !(a.start>(b.end||b.start) || b.start>(a.end||a.start))
    && !(a.half && b.half && a.half!==b.half);
  const leaveOverlap_ = (staffId, want, exceptId) => (M.leaves||[]).find(l => String(l.StaffID)===String(staffId)
    && (!exceptId || String(l.LeaveID)!==String(exceptId)) && LEAVE_HOLDS_SLOT_[String(l.Status||'')] && leavesClash_(want, leaveSlot_(l))) || null;
  const leaveOverlapFail_ = l => { const s=leaveSlot_(l);
    fail('LEAVE_OVERLAP','ไม่สามารถลาได้เนื่องจากซ้ำกับการลาก่อนหน้า ('+l.LeaveID+' · '+leaveTypeTH_(l.Type)+' '+s.start+(s.end&&s.end!==s.start?' ถึง '+s.end:'')
      +(s.half?' · '+(s.half==='AM'?'ครึ่งวันเช้า':'ครึ่งวันบ่าย'):'')+')'); };
  // Canonical Thai leave type. Rows written while the app was in English hold the translated label
  // ("Sick Leave"), because the old dropdown had no value attribute and i18n_tr.js rewrote the option
  // text in place. The entitlement counter is keyed by the Thai name, so those rows counted as zero
  // days used. Normalise on the way in and on the way out so old rows heal themselves.
  const LEAVE_ALIAS_={'sick leave':'ลาป่วย','sick':'ลาป่วย','leave of absence':'ลากิจ','personal leave':'ลากิจ',
    'personal':'ลากิจ','business leave':'ลากิจ','holiday leave':'ลาพักร้อน','vacation':'ลาพักร้อน',
    'vacation leave':'ลาพักร้อน','annual leave':'ลาพักร้อน','absent':'ขาด'};
  function leaveTypeTH_(v){ const s=String(v==null?'':v).trim(); return s?(LEAVE_ALIAS_[s.toLowerCase()]||s):''; }
  /* ---- LEAVE ENTITLEMENT IS PER PERSON ---------------------------------------------------------
   *
   * Asked 2026-09-14: "สิทธิการลาจะขึ้นอยู่กับอายุงาน และทางโรงเรียนจะแก้ไข/เพิ่ม/ลดได้เอง เช่น
   * ครู A ได้พักร้อน 6 วัน / ครู B ได้พักร้อน 8 วัน".
   *
   * SCHOOL_CONFIG.LeaveQuota stays exactly what it was — the DEFAULT, and the answer for everyone
   * the admin has not touched. A staff row may carry its own LeaveQuota (a JSON object keyed by the
   * same Thai leave-type names), and only the types it names are overridden: a teacher given 8 days
   * of holiday still gets the school's 30 sick days without anybody re-typing them, and raising the
   * school default later still reaches them.
   *
   * MERGED, NOT REPLACED, and that is the whole design. A full replacement would silently freeze
   * every other type at whatever it happened to be on the day the admin set one number — so the
   * school would raise ลาป่วย to 35 and one teacher would quietly stay on 30 for ever.
   *
   * A blank, a 0-length string or unparseable JSON means "no override": '' is how a cleared box is
   * stored, and reading it as the number 0 would take away somebody's leave entirely.
   */
  function staffQuotaRaw_(s){
    let v = s && s.LeaveQuota;
    if (typeof v === 'string') { const t=v.trim(); if(!t) return {}; try { v=JSON.parse(t); } catch(e){ return {}; } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out={};
    Object.keys(v).forEach(k=>{ const n=Number(v[k]);
      // only a real number counts as an override — '' and null mean "use the school's"
      if (v[k]!==null && v[k]!=='' && isFinite(n) && n>=0) out[leaveTypeTH_(k)]=n; });
    return out;
  }
  /** the school's table with this person's overrides folded in */
  function leaveQuotaOf_(s){ return Object.assign({}, cfg.LeaveQuota||{}, staffQuotaRaw_(s)); }
  // ---- student OT: charge vs goodwill discount (see adminUpdateOT) ----
  // Amount is always the NET payable. FullAmount is the charge before any waiver; rows written
  // before discounts existed have none, in which case their Amount IS the full charge.
  const otNum_=v=>{ const n=Number(v); return isFinite(n)&&n>0?n:0; };
  const otFullOf_=o=>{ const f=Number(o&&o.FullAmount); return (isFinite(f)&&f>0)?f:otNum_(o&&o.Amount); };
  const otDiscOf_=(o,full)=>Math.min(otNum_(o&&o.Discount), otNum_(full));
  /* ---- the school's own food list, used to seed FOOD_ITEMS on first use --------------------
   * [ชื่อไทย, English, category]. English names are what a parent reading the app in English sees,
   * so they are written as a person would say them, not transliterated.
   */
  const FOOD_SEED_ = [
    ['ข้าวต้มไก่', 'Chicken rice porridge', 'savoury'],
    ['ข้าวต้มปลา', 'Fish rice porridge', 'savoury'],
    ['ต้มจืดผักรวมไก่สับ', 'Clear soup with mixed vegetables and minced chicken', 'savoury'],
    ['ข้าวผัดใส่ผัก', 'Fried rice with vegetables', 'savoury'],
    ['ข้าวต้มจืดผักกาดขาวไก่สับ', 'Clear soup with napa cabbage and minced chicken', 'savoury'],
    ['ข้าวผัดคะน้าใส่ไข่ + ไก่สับ', 'Fried rice with kale, egg and minced chicken', 'savoury'],
    ['ข้าวผัดฟัก', 'Fried rice with winter melon', 'savoury'],
    ['ข้าวต้มจืดฟัก', 'Clear winter melon soup with rice', 'savoury'],
    ['ข้าวผัดรวมมิตร', 'Mixed fried rice', 'savoury'],
    ['ก๋วยเตี๋ยวเส้นใหญ่น้ำใส', 'Wide rice noodles in clear broth', 'savoury'],
    ['ผัดวุ้นเส้น', 'Stir-fried glass noodles', 'savoury'],
    ['ข้าวไข่ตุ๋น', 'Steamed egg with rice', 'savoury'],
    ['ข้าวไข่พะโล้', 'Five-spice stewed egg with rice', 'savoury'],
    ['ข้าวไก่ทอด', 'Fried chicken with rice', 'savoury'],
    ['ข้าวไก่หวาน', 'Sweet braised chicken with rice', 'savoury'],
    ['ข้าวตุ๋นปลากะพง', 'Steamed sea bass with rice', 'savoury'],
    ['ข้าวตุ๋นปลาซาลมอน', 'Steamed salmon with rice', 'savoury'],
    ['ข้าวตุ๋นไข่', 'Steamed egg custard with rice', 'savoury'],
    ['ข้าวมันไก่', 'Hainanese chicken rice', 'savoury'],
    ['เกี๊ยวน้ำใส', 'Wonton in clear soup', 'savoury'],
    ['ข้าวต้มจืดหัวไชเท้า', 'Clear radish soup with rice', 'savoury'],
    ['ผัดผักรวมมิตร', 'Stir-fried mixed vegetables', 'savoury'],
    ['ผลไม้', 'Fruit', 'fruit'],
    ['กล้วย', 'Banana', 'fruit'],
    ['ส้ม', 'Orange', 'fruit'],
    ['แก้วมังกร', 'Dragon fruit', 'fruit'],
    ['แอปเปิ้ล', 'Apple', 'fruit'],
    ['มะม่วง', 'Mango', 'fruit'],
    ['ฝรั่ง', 'Guava', 'fruit'],
    ['อโวคาโด้', 'Avocado', 'fruit'],
    ['องุ่น', 'Grapes', 'fruit'],
    ['มะละกอ', 'Papaya', 'fruit'],
    ['กีวี', 'Kiwi', 'fruit']
  ];

  /**
   * Which meals a class records in the daily journal.
   * The school's rule: Nursery 1 (the youngest) stay for dinner and record all four; Nursery 2, 3
   * and Premium record breakfast, lunch and a snack only.
   */
  // keys match the journal's own field names, so no mapping layer can drift out of step
  function allMealSlots_() {
    return [
      { key: 'Breakfast', th: 'อาหารเช้า', en: 'Breakfast' },
      { key: 'Lunch', th: 'อาหารกลางวัน', en: 'Lunch' },
      { key: 'Dinner', th: 'อาหารเย็น', en: 'Dinner' },
      { key: 'Snack', th: 'อาหารว่าง', en: 'Snack' }
    ];
  }
  function mealSlotsFor_(className) {
    const c = String(className || '');
    const all = allMealSlots_();
    // The babies are fed on their own schedule, recorded as milk feeds rather than meals, so the
    // meal section is empty for them — an empty list, not "all of them".
    if (isBabyClass_(c)) return [];
    // Nursery 1 stays for dinner; 2 / 3 / Premium go home before it.
    return staysForDinner_(c) ? all : all.filter(s => s.key !== 'Dinner');
  }
  // "Nursery Baby" / "เบบี้". Matched on the word, so "Nursery 1" can never fall in here.
  function isBabyClass_(c) { return /baby|เบบี้|เบบี|ทารก/i.test(String(c || '')); }
  // Only Nursery 1 — NOT Nursery 10 or Nursery 12, hence the boundary after the digit.
  function staysForDinner_(c) { return /(^|[^\d])1([^\d]|$)/.test(String(c || '')) && !isBabyClass_(c); }

  /**
   * ONE menu a day, for the whole school.
   *
   * The kitchen cooks once and every class eats the same food, so the menu is entered once per day.
   * WHO eats which meal stays a class rule, applied where the menu is SHOWN (mealSlotsFor_ above):
   * Nursery Baby records no meals at all, Nursery 1 stays for dinner, Nursery 2 / 3 / Premium go
   * home before it. Planning per class only ever meant typing the same dish four times.
   *
   * Menus written before this change are keyed by class. They are still read, as a FALLBACK for any
   * day with no shared menu, so nothing typed in the past disappears — and where several classes
   * have a row for the same day, the fullest one wins, because that loses the least. A shared menu
   * always beats a legacy one; and clearing a day deletes BOTH, or "I deleted it" would be followed
   * by the old class menu reappearing in its place.
   */
  const MENU_ALL_ = 'ALL';
  const MENU_FIELDS_ = ['Breakfast', 'SnackAM', 'Lunch', 'SnackPM', 'Dinner'];
  function menuRowsByDate_(M, month) {
    const shared = {}, legacy = {};
    (M.foodMenus || []).forEach(r => {
      const d = ymd(r.Date); if (!d || ym(d) !== month) return;
      if (String(r.Class) === MENU_ALL_) shared[d] = r; else (legacy[d] || (legacy[d] = [])).push(r);
    });
    const filled = r => MENU_FIELDS_.reduce((a, k) => a + (String(r[k] || '').trim() ? 1 : 0), 0);
    const out = {};
    Object.keys(legacy).forEach(d => {
      out[d] = legacy[d].slice().sort((a, b) => (filled(b) - filled(a)) ||
        String(a.Class || '').localeCompare(String(b.Class || '')))[0];
    });
    Object.keys(shared).forEach(d => { out[d] = shared[d]; });
    return out;
  }

  // ---- survey row -> the shape every screen reads (Options is stored as JSON in one cell) ----
  const SURVEY_MAX_Q = 5;                       // the school's cap — more than this and nobody answers
  const SURVEY_TYPES = ['rating', 'vote', 'comment'];
  /**
   * A survey holds up to five questions, stored as JSON in one cell.
   *
   * Surveys written before this existed have a single Type/Options at the survey level and use the
   * TITLE as the question. They are read back as a one-question survey rather than migrated, so an
   * already-answered survey keeps working and nothing has to be rewritten in the sheet.
   */
  function surveyQuestions_(s){
    let qs=[]; try{ qs=JSON.parse(s.Questions||'[]')||[]; }catch(e){ qs=[]; }
    if(Array.isArray(qs) && qs.length){
      return qs.slice(0,SURVEY_MAX_Q).map((q,i)=>({ id:'q'+(i+1), text:String(q.text||'').trim(),
        type:SURVEY_TYPES.indexOf(String(q.type))>=0?String(q.type):'rating',
        options:(Array.isArray(q.options)?q.options:[]).map(x=>String(x).trim()).filter(Boolean) }));
    }
    let opts=[]; try{ opts=JSON.parse(s.Options||'[]')||[]; }catch(e){ opts=[]; }
    return [{ id:'q1', text:s.Title||'', type:s.Type||'rating', options:opts }];   // legacy shape
  }
  function surveyView_(s){ const qs=surveyQuestions_(s);
    return { surveyId:s.SurveyID, title:s.Title||'', description:s.Description||'',
      questions:qs, questionCount:qs.length,
      // kept so older screens and the legacy single-question path still read the same fields
      type:qs[0]?qs[0].type:'rating', options:qs[0]?qs[0].options:[],
      scope:s.Scope||'all', target:s.Target||'', startDate:ymd(s.StartDate||''),
      endDate:ymd(s.EndDate||''), status:s.Status||'OPEN', anonymous:String(s.Anonymous||'')==='YES',
      createdAt:s.CreatedAt||'' }; }
  /** One family's answers, as an array aligned to the questions. */
  function surveyAnswers_(r){ let a=[]; try{ a=JSON.parse(r.Answers||'[]')||[]; }catch(e){ a=[]; }
    if(Array.isArray(a) && a.length) return a.map(x=>({rating:Number(x.rating)||0, choice:String(x.choice||''), comment:String(x.comment||'')}));
    return [{rating:Number(r.Rating)||0, choice:String(r.Choice||''), comment:String(r.Comment||'')}]; }
  // Re-settle an OT row against its slips after its AMOUNT changed. Only when it actually has slips:
  // recomputeTarget_'s "nothing submitted" branch stamps VerifiedStatus='REJECTED', which would be a
  // lie on a row nobody has ever paid towards. Returns the new status if it moved, else null.
  function otResettle_(o){ if(!o) return null;
    try{ if(sumSlips_('ot',o.OTID,['SUBMITTED','CONFIRMED'])<=0) return null;
      const before=String(o.Status||''); recomputeTarget_('ot',o.OTID);
      const after=String(o.Status||''); return after===before?null:after; }catch(e){ return null; } }
  function leaveView_(l){ const s=staffById_(l.StaffID)||{}; return Object.assign({}, l,
    // a staff row that has been deleted leaves the id as the name — a row with no name at all is
    // indistinguishable from a bug, and the admin still needs to know WHOSE leave this is
    {name:s.NameTH||l.StaffID,nameEN:s.NameEN||l.StaffID,nick:s.Nickname,nickEN:s.NicknameEN,
     days:Number(l.Days)||0, halfDay:halfDay_(l.HalfDay)}); }
  // enrich a manual-attendance request with the requester's names
  function atrView_(r){ const s=staffById_(r.StaffID)||{}; return Object.assign({}, r,
    {name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN}); }
  // MOCK apply of an approved manual-attendance request: write the check-in/out into the day's record
  // (create it if absent), recompute late/OT vs the staff's schedule, and flag the value as manual.
  function applyTimeRequest_(r){ const sch=M.workSchedule.find(w=>w.StaffID===r.StaffID)||{CheckInTime:cfg.DefaultCheckInTime||'08:00',CheckOutTime:cfg.DefaultCheckOutTime||'17:00'};
    if(ymd(r.Date)===todayLocal()){ let rec=M.staffAttendanceToday.find(x=>x.StaffID===r.StaffID);
      if(!rec){rec={StaffID:r.StaffID,CheckIn:'',CheckOut:'',Status:'NONE',Late:0};M.staffAttendanceToday.push(rec);}
      if(r.Type==='IN'){ const raw=Math.max(0,toMin(r.RequestTime)-toMin(sch.CheckInTime)); rec.CheckIn=r.RequestTime; rec.Late=raw<=Number(cfg.LateGraceMinutes||0)?0:raw; rec.InManual='YES'; if(rec.Status==='NONE')rec.Status='IN'; }
      else { rec.CheckOut=r.RequestTime; rec.OTHours=otHoursRule(Math.max(0,toMin(r.RequestTime)-toMin(sch.CheckOutTime))); rec.OutManual='YES'; rec.Status='OUT'; } }
    else { M.staffAttendanceHistory=M.staffAttendanceHistory||[]; let rec=M.staffAttendanceHistory.find(x=>x.StaffID===r.StaffID&&ymd(x.Date)===ymd(r.Date));
      if(!rec){rec={Date:ymd(r.Date),StaffID:r.StaffID,In:'',Out:''};M.staffAttendanceHistory.push(rec);}
      if(r.Type==='IN'){rec.In=r.RequestTime;rec.InManual='YES';} else {rec.Out=r.RequestTime;rec.OutManual='YES';} } }
  // EVERY class students are actually in: CLASSES rows ∪ departments master ∪ distinct student Class.
  // A department-only class (no CLASSES row) is synthesized as {ClassName}. Never build a class list
  // from M.classes alone — students live in departments (Nursery Baby/Premium) that have no CLASSES row.
  function allClassObjs_(){ const names=[]; const add=n=>{ n=String(n||'').trim(); if(n&&names.indexOf(n)<0)names.push(n); };
    (M.classes||[]).forEach(c=>add(c.ClassName));
    (Array.isArray(cfg.Departments)?cfg.Departments:String(cfg.Departments||'').split(',')).forEach(add);
    activeStudents().forEach(s=>add(s.Class));
    return names.map(n=>(M.classes||[]).find(c=>c.ClassName===n)||{ClassName:n}); }
  // classes a staff covers (see classList). Returns an array of class objects, never empty when classes exist.
  /**
   * COVERING A CLASS FOR A FEW DAYS IS NOT THE SAME AS BEING MOVED TO IT.
   *
   * "วันนี้คุณครูลา และมีครูไม่เพียงพอต่อชั้นเรียน … ครูก้อยดูแล Nursery 1 และ 2 เป็นปกติ ต้องการเพิ่ม
   *  Nursery Baby สำหรับวันนี้ แต่พรุ่งนี้ก็กลับไปเป็นปกติ" (2026-08-29).
   *
   * Editing Classes on the staff record would have done it — and then somebody has to remember to
   * edit it back. Nobody does, on the day somebody was off sick. So cover is a ROW WITH TWO DATES
   * that stops applying on its own: the permanent assignment is never touched, and there is nothing
   * to undo tomorrow.
   *
   * Reading it is what makes it expire — no trigger to schedule and none to forget, the same shape
   * as EndDate on a staff record and PauseFrom/PauseTo on a student.
   */
  const classCover_ = () => (M.classCover = M.classCover || []);
  function coverClassesOn_(staffId, date){ const d=ymd(date||todayLocal());
    return classCover_().filter(r=>String(r.StaffID)===String(staffId) &&
        ymd(r.From)<=d && (!String(r.To||'').trim() || ymd(r.To)>=d))
      .map(r=>String(r.ClassName||'').trim()).filter(Boolean); }
  /**
   * `onDate` exists so a screen ABOUT a past day can ask who was covering THAT day. Left out it
   * means today, which is what "whose class is this" means on every live screen.
   */
  function coveredClasses_(staff, onDate){ staff=staff||{}; const all=allClassObjs_();
    const lvl=String(staff.PositionLevel||''), role=String(staff.Role||'');
    // Admin/Leader (or Classes/Department = '*') → ALL classes students are in
    const dept=String(staff.Department||''), list=String(staff.Classes||'').split(',').map(x=>x.trim()).filter(Boolean);
    if(lvl==='Admin'||lvl==='Leader'||role==='Admin'||list.indexOf('*')>=0||dept==='*') return all.slice();
    const names={};
    all.forEach(c=>{ if(c.TeacherID===staff.StaffID) names[c.ClassName]=1; });
    list.forEach(n=>names[n]=1);
    // Department may be a comma list of the department(s) this staff is responsible for
    dept.split(',').map(x=>x.trim()).filter(Boolean).forEach(n=>names[n]=1);
    // ...plus anything they are covering today. ADDED to what they already have, never instead of
    // it: a teacher asked to take Nursery Baby as well still has Nursery 1 and 2.
    coverClassesOn_(staff.StaffID, onDate).forEach(n=>names[n]=1);
    const cls=all.filter(c=>names[c.ClassName]);
    return cls.length?cls:[all.find(c=>c.TeacherID===staff.StaffID)||all[0]].filter(Boolean); }
  // May this staff drag/move teachers & students between classes (the admin organize tool)? Admin/Leader
  // always; a plain teacher only when the admin flags CanClassOrg on their record.
  function canOrganize_(staff){ if(!staff||!staff.StaffID) return false;
    const lvl=String(staff.PositionLevel||''), role=String(staff.Role||'');
    if(lvl==='Admin'||lvl==='Leader'||role==='Admin') return true;
    const v=staff.CanClassOrg; return v===true||v==='YES'||v===1||String(v).toUpperCase()==='TRUE'; }
  /* ===== WHAT A TEACHER'S SESSION GETS FROM THE TWO WHOLE-SCHOOL LISTS (2026-11-05) ================
   * Asked: "ปรับปรุงให้ครูเห็นเฉพาะข้อมูลที่จำเป็น โดยตัดฟิลด์ข้อมูลที่ละเอียดอ่อนออก และจำกัดให้เห็นเฉพาะ
   * นักเรียนในชั้นเรียนของตนเองเท่านั้น". Until now listStudents/listStaff handed every TEACHER the full rows:
   * every child's NationalID, address, MedicalHistory, insurance; every colleague's NationalID, salary,
   * bank account and PasswordHash. No teacher screen reads any of that (checked call site by call site:
   * T_holAddStudent · T_journalHistory · EDIT_ATT · T_classOrg · T_cover · the organise tool) — they draw
   * names, a class, a photo and a status.
   *
   * WHO: only a session the gate stamped role='Teacher' (applyIdentity_ — a teacher cannot unstamp it).
   * An admin's payload is not stamped and keeps the full rows; so does a staff record whose Role or
   * PositionLevel is Admin (the ผอ. on a teacher login), and the Observer, whose role is to read the school.
   *
   * WHICH CHILDREN: the teacher's own classes — coveredClasses_, the same answer every class screen
   * already uses (homeroom + Classes + Department + any class they are covering today). The whole school,
   * still with ROSTER fields only, for the three the school named (2026-11-05):
   *   · a head teacher / Leader (coveredClasses_ already gives them every class)
   *   · a teacher the admin ticked CanClassOrg — the organise tool moves children between classes
   *   · the holiday "a child turned up" picker (p.forHoliday) — on a closed day the teacher on duty
   *     must be able to add a child from any room. Names, class and photo only.
   * Staff are not scoped by class (there is no "own class" of colleagues) — only their fields are cut. */
  const STUDENT_ROSTER_ = ['StudentID','NameTH','NameEN','Nickname','NicknameEN','Class','Status','Photo',
    'ageMonth','paused','pauseFrom','pauseTo','endScheduled','endDate'];
  const STAFF_ROSTER_ = ['StaffID','NameTH','Name','NameEN','Nickname','NicknameEN','Role','PositionLevel','Position',
    'Department','Classes','Status','Photo','ReportsTo','ended','endScheduled','paused','pauseFrom','pauseTo'];
  function rosterForTeacher_(p, kind, rows){
    if(!p || String(p.role||'')!=='Teacher') return rows;                  // admin · observer · unstamped: unchanged
    const me=staffById(p.staffId)||{};
    if(String(me.Role||'')==='Admin' || String(me.PositionLevel||'')==='Admin') return rows;
    const keep = kind==='staff' ? STAFF_ROSTER_ : STUDENT_ROSTER_;
    let list = rows;
    if(kind==='students' && !(canOrganize_(me) || headTeacher_(me) || p.forHoliday===true)){
      const mine={}; coveredClasses_(me).forEach(c=>{ mine[String(c.ClassName)]=1; });
      list = rows.filter(s=>mine[String(s.Class||'')]);
    }
    return list.map(r=>{ const o={}; keep.forEach(k=>{ if(r[k]!==undefined) o[k]=r[k]; }); return o; });
  }
  /* ===== NOT ON THE SCHOOL'S PAYROLL ============================================================
   * Asked 2026-09-29: "ระบบตัดคุณเติ้ลออกไป เนื่องจากเป็นแม่บ้านส่วนตัวไม่ได้อยู่ในระบบโรงเรียน ...
   * ให้ไม่อยู่ใน Lists รายชื่อคุณครูตอนทำเงินเดือน".
   *
   * A FLAG OF ITS OWN, not a reuse of Status or Role. Both of those were considered and both say
   * something false:
   *   · INACTIVE means "no longer employed" — it is read by staffEnded_, the login gate and half the
   *     reports, so it would lock her out of the app and file her under พนักงานที่พ้นสภาพ while she
   *     is still coming in every day.
   *   · Observer is a PERMISSION ("may read the whole school"), which would hand a private
   *     housekeeper every child's record and every teacher's pay.
   * The true statement is narrower than either: she works here, and the school does not pay her.
   * That is the only thing this flag says, and payroll is the only thing that reads it.
   *
   * The same flag is what keeps the system accounts (แอดมิน, อะตอม เนอสเซอรี่) out of the payroll
   * list — the school's decision (2026-09-29) was to hide those rather than everyone whose Role is
   * Admin, because the ผอ. is an Admin AND is paid, and a payroll list that cannot produce her slip
   * is worse than one with two spare rows in it. */
  function noPayroll_(staff){ if(!staff) return false;
    const v=staff.NoPayroll; return v===true||v===1||['YES','TRUE','1'].indexOf(String(v==null?'':v).toUpperCase())>=0; }
  /**
   * ...and who may LEND a teacher to another class for a few days (classCoverAdd).
   *
   * canOrganize_ plus the HEAD TEACHER, who the school named directly: "ให้หัวหน้าครู ติ๊กเพิ่ม
   * เหมือนแอดมิน" (2026-08-29). A head teacher already sees every class, every child and every
   * journal (Department='*'), so this gives away nothing they could not already read — but it is a
   * separate function rather than a widening of canOrganize_, because that one also opens the drag
   * tool that MOVES people permanently, and nobody asked for that.
   */
  const canCover_ = staff => canOrganize_(staff) || headTeacher_(staff);
  /**
   * ...and who may move a CHILD from one room to another permanently.
   *
   * Named by the school on 2026-09-02: "ผู้ที่ดำเนินการได้คือ หัวหน้าครูและ Admin เท่านั้น" — so the
   * head teacher is IN, which canOrganize_ alone did not give them, and a plain teacher is out. The
   * teacher the admin explicitly ticked CanClassOrg for stays in: that tick is itself an admin
   * decision ("ย้ายครู/นักเรียน เหมือนแอดมิน"), and silently revoking a granted permission is not
   * something a screen change should do.
   *
   * Deliberately NOT the same right as moving a TEACHER, which stays canOrganize_. A head teacher
   * arranging which room a child sits in is the daily business of running a nursery; deciding which
   * staff member is responsible for a room is not.
   */
  const canMoveStudent_ = staff => canCover_(staff);
  // OT for a pickup time (HH:MM) vs the student's plan end + grace; 100/started hour
  // OT that is PAID or CANCELLED is settled — it must never roll into a bill or count as outstanding.
  const OT_CLOSED = { PAID:1, CANCELLED:1 };
  const otOpenRec = o => !OT_CLOSED[o.Status];
  /**
   * HAS MONEY ACTUALLY BEEN RECEIVED against this charge?
   *
   * 'PAID' was being used for two different things: a family who paid, and a charge waived in full
   * (adminUpdateOT marks a zero amount PAID — "nothing to collect"). Nothing could tell them apart,
   * so a waived row was frozen for ever: when the pick-up time was corrected back to a genuinely
   * late one, the charge could not come back, the family was never billed and never told. Reported
   * on ธันวา, 18/08: cancelled at 16:40, then re-entered as 18:09 — and nothing happened.
   *
   * Money received is the only thing that must never be recomputed. A waiver is a decision about a
   * charge, and a charge that turns out to be real again is chargeable again.
   */
  function otSettled_(o){ if(!o) return false;
    if(Number(o.SlipAmount||0)>0) return true;
    if(String(o.Status||'')==='PAID' && Number(o.Amount||0)>0) return true;
    try{ if(paySlipSum_('ot', o.OTID, ['SUBMITTED','CONFIRMED'])>0) return true; }catch(e){}
    return false; }
  /**
   * RECONCILE a day's late-pickup charge WITH THE PICK-UP TIME. The only way any of them may.
   *
   * Three handlers used to do this for themselves — the parent's check-out, the teacher's on-behalf
   * check-out, and the correction form — and each stopped at `if (amount > 0)`. So a pick-up time
   * corrected DOWNWARD created no charge and removed none: on 18/08 ธันวา was recorded home at 16:40
   * and still billed 2 hours against 18:09, the moment the teacher happened to tap. Money that a
   * teacher had already put right, still on the family's bill.
   *
   * The rule, in one place:
   *   nothing owed  -> an existing charge is CANCELLED (kept, at zero, so the correction is visible)
   *   something owed-> created or recomputed, keeping any discount the school granted
   *   PAID          -> never touched here
   *   CANCELLED by an ADMIN -> stays cancelled; that was a decision about money
   *   CANCELLED by this rule -> comes back if the time changes again; that was only arithmetic
   */
  function otReconcile_(student, date, pickupHHMM){
    const d=ymd(date), sid=student.StudentID;
    const otId='OT-'+d.replace(/-/g,'')+'-'+sid;
    const i=M.otDaily.findIndex(x=>x.OTID===otId);
    const r=i>=0?M.otDaily[i]:null;
    const status=r?String(r.Status||''):'';
    if(otSettled_(r)) return null;
    const o=pickupHHMM?otFor(student,pickupHHMM,d):{amount:0,late:0,hours:0,planEnd:otThreshold(student)};
    if(o.amount<=0){
      if(!r) return null;
      r.PickupTime=pickupHHMM||''; r.PlanEnd=o.planEnd; r.LateMinutes=o.late||0; r.Hours=0;
      r.FullAmount=0; r.Amount=0; r.Status='CANCELLED'; r.CancelledBy=o.waived?'AUTO_WAIVE':'AUTO_TIME';
      /* SAY WHY. A parent who was late and is not charged will ask, and an auditor looking at a
       * cancelled row a year later needs to see a school decision rather than a missing charge. */
      r.CancelNote=o.waived
        ? ('งดคำนวณ OT ประจำวันที่ '+d+(o.waiveReason?' — '+o.waiveReason:''))
        : (pickupHHMM?('แก้เวลารับกลับเป็น '+pickupHHMM+' — ไม่เข้าเงื่อนไข OT'):'ล้างเวลารับกลับ — ไม่เข้าเงื่อนไข OT');
      return null;
    }
    if(r){
      if(status==='CANCELLED' && String(r.CancelledBy||'')!=='AUTO_TIME') return null;
      // a row marked PAID with no money behind it is a WAIVER, not a payment — it may be re-charged
      if(status==='PAID'){ r.Status='UNPAID'; r.PaidDate=''; }
      const disc=otDiscOf_(r,o.amount);
      r.PickupTime=pickupHHMM; r.PlanEnd=o.planEnd; r.LateMinutes=o.late; r.Hours=o.hours;
      r.FullAmount=o.amount; r.Discount=disc; r.Amount=Math.max(0,o.amount-disc);
      if(status==='CANCELLED'){ r.Status='UNPAID'; r.CancelledBy=''; r.CancelNote=''; }
      // `amount` is the CHARGE (what the late pick-up costs), matching the Apps Script route and what
      // every caller has always been handed; `net` is what is actually billed after a waiver.
      return {otId, lateMinutes:o.late, hours:o.hours, amount:o.amount, net:r.Amount, planEnd:o.planEnd};
    }
    M.otDaily.push({OTID:otId,Date:d,StudentID:sid,PickupTime:pickupHHMM,PlanEnd:o.planEnd,
      LateMinutes:o.late,Hours:o.hours,FullAmount:o.amount,Discount:0,Amount:o.amount,
      Status:'UNPAID',SlipRef:'',SlipAmount:0});
    return {otId, lateMinutes:o.late, hours:o.hours, amount:o.amount, net:o.amount, planEnd:o.planEnd};
  }
  // A month's TUITION is covered when the student has a CONFIRMED (PAID) advance payment whose Covered
  // months include it. Advance payment covers ONLY the monthly tuition (plan price) — food/activity/
  // special-class charges are still billed each of those months (they are NOT waived by the prepay).
  function prepayCoveredMonths_(pp){ let c=pp&&pp.Covered; if(typeof c==='string'){ try{c=JSON.parse(c);}catch(e){c=[];} } return (Array.isArray(c)?c:[]).map(ym); }
  function monthTuitionPrepaid_(studentId, month){ const mm=ym(month);
    return (M.prepayments||[]).some(pp=> String(pp.StudentID)===String(studentId) && String(pp.Status)==='PAID' && prepayCoveredMonths_(pp).indexOf(mm)>=0); }
  /**
   * The PAID advance payment covering this month, with what it bought — so a screen can say
   * "6 เดือน (ส.ค. 2569 – ม.ค. 2570) · เหลืออีก 5 เดือน" instead of just "prepaid".
   * `left` counts the covered months from this one onward, this month included.
   */
  function prepayInfo_(studentId, month){ const mm=ym(month);
    const pp=(M.prepayments||[]).find(x=> String(x.StudentID)===String(studentId) && String(x.Status)==='PAID' && prepayCoveredMonths_(x).indexOf(mm)>=0);
    if(!pp) return null;
    const cov=prepayCoveredMonths_(pp);
    return { prepayId:pp.PrepayID, months:Number(pp.Months)||cov.length, discount:Number(pp.Discount)||0,
      amount:Number(pp.Amount||0), covered:cov, from:cov[0]||'', to:cov[cov.length-1]||'',
      left:cov.filter(m=>m>=mm).length, index:cov.indexOf(mm)+1 }; }
  /**
   * How much of a bill is TUITION. Advance payment covers tuition and nothing else, so this is what
   * it may credit. It used to be capped at the student's CURRENT plan price, which meant that as soon
   * as a package price changed (or the bill had been issued at another price) the difference turned
   * into a debt the family had already paid — the bill showed "ค่าเทอม 7,500 − ชำระล่วงหน้า 5,500 =
   * ค้าง 2,000". A prepaid month owes no tuition, whatever the tuition happens to be.
   */
  /* ===== 💰 A DISCOUNT IS A DEDUCTION, NOT SOMETHING A FAMILY PAYS ===============================
   *
   * 🔴 REPORTED BY THE ผอ. 2026-10-19, AND IT IS A MONEY BUG. The admin's screen has offered a
   * "− ส่วนลด" option for a long time; nothing ever subtracted what it created. A −3,500 row was
   * swallowed twice over:
   *
   *     if (confirmed >= amt && amt > 0) st = 'PAID';   // amt > 0 is false → NEVER settles
   *     Outstanding: Math.max(0, amt - confirmed)       // Math.max(0, −3500) → 0
   *
   * So the discount sat in "ค้างชำระ" for ever, reduced nothing, and the parent's payment screen —
   * which lists only items with `out > 0` — dropped it entirely. The school granted a half-month
   * discount and the family was asked for the full 11,500 instead of 8,000.
   *
   * THE RULE, decided by the school on 2026-10-19:
   *   · the discount comes off the MONTH'S TOTAL (tuition + entrance fee + any other charge)
   *   · it stops at zero and does NOT carry into the next month
   *
   * 🔴 WHY IT IS ALLOCATED HERE RATHER THAN SUBTRACTED AT THE TOTAL. The parent's screen lets a
   * family tick items one at a time. A discount that only existed as a line in a sum would let
   * somebody tick the ฿2,000 entrance fee alone against a −฿3,500 discount and owe nothing — the
   * discount spent twice. Allocating it to the payable items ONCE, server-side, means every item
   * carries its own already-reduced figure and any selection is consistent.
   *
   * Order: the tuition bill first, then the positive charges oldest-first. Deterministic, so the
   * same month allocates the same way every time it is asked about.
   */
  function monthDiscount_(studentId, month){ const mm=ym(month);
    return (M.studentCharges||[])
      .filter(c=>String(c.StudentID)===String(studentId) && ym(c.Month)===mm && Number(c.Amount||0)<0)
      .reduce((a,c)=>a+Math.abs(Number(c.Amount||0)),0); }
  /** { bill: x, byCharge: {ChargeID: y}, unused: z } — how this month's discount is spent. */
  function discountAlloc_(studentId, month){ const mm=ym(month);
    let left=monthDiscount_(studentId, mm);
    const out={ bill:0, byCharge:{}, unused:0, total:left };
    if(left<=0) return out;
    const bill=(M.payments||[]).find(b=>String(b.StudentID)===String(studentId)&&ym(b.Month)===mm);
    if(bill){
      /* against what the family would otherwise owe on the bill — AFTER any advance payment has
       * already covered the tuition, or the same money would be credited twice */
      const pre=prepayInfo_(studentId, mm);
      const due=Math.max(0, Number(bill.Amount||0) - (pre?billTuition_(bill):0));
      out.bill=Math.min(left, due); left-=out.bill;
    }
    (M.studentCharges||[])
      .filter(c=>String(c.StudentID)===String(studentId)&&ym(c.Month)===mm&&Number(c.Amount||0)>0)
      .sort((a,b)=>String(a.ChargeID).localeCompare(String(b.ChargeID)))
      .forEach(c=>{ if(left<=0) return;
        const take=Math.min(left, Number(c.Amount||0)); out.byCharge[c.ChargeID]=take; left-=take; });
    out.unused=left;                                  // stops at zero — it does not carry forward
    return out; }

  /* 💰 WHAT issueBill WOULD PUT ON A BILL — one function, so the first-bill screen (billQuote) shows the
   * figure the bill will actually carry. `custom` = the admin typed an amount or the lines by hand; then
   * none of the refusals apply and the amount is theirs. Returns { refuse:[code,msg] } or the bill. */
  function issueQuote_(s, month, p){ const custom = p.amount!=null || !!p.items;
    const refuse = (code, msg) => ({ refuse:[code, msg] });
    const plan=studentPlan(s); const planPrice=plan.price||0; const disc=studentDiscount_(s, planPrice);
    // no package and no custom amount would silently issue a 0-baht bill; say so instead
    if(!custom && planPrice<=0) return refuse('NO_PLAN_PRICE','นักเรียนคนนี้ยังไม่ได้เลือกแพ็กเกจ — กรุณาตั้งแพ็กเกจก่อนออกบิล');
    // billing follows the child's real START DATE, not the day their record was created
    if(!custom && !enrolledBy_(s, month))
      return refuse('NOT_ENROLLED_YET','นักเรียนคนนี้เริ่มเรียน '+enrolDate_(s)+' — ยังไม่ถึงเดือนที่ต้องเรียกเก็บ');
    // a child on temporary leave for the whole month is not charged for it
    if(!custom && pausedWholeMonth_(s, month))
      return refuse('STUDENT_PAUSED','นักเรียนคนนี้ลาชั่วคราวตลอดเดือนนี้ — ไม่เรียกเก็บค่าเทอม');
    /* ALREADY PAID FOR, MONTHS AGO.
     *
     * A family who pays 6 months up front has bought this month's TUITION, and this handler issues
     * exactly that. The bill netted to zero (payments credits it back), so nobody was overcharged
     * — but it was still a bill, it still went out with notifyBills, and being asked to pay for
     * something you paid for in advance is the kind of thing that costs a school its credibility
     * even when the arithmetic is right.
     *
     * Food, activity and special-class charges are NOT covered by a prepay and are NOT part of
     * this bill — they are studentCharges rows, issued and paid separately, so refusing here takes
     * nothing away from the school. `amount`/`items` (an admin writing a bill by hand) still go
     * through: the rule is "do not re-bill the tuition automatically", not "never bill".
     */
    if(!custom && monthTuitionPrepaid_(p.studentId, month)){
      const _pi=prepayInfo_(p.studentId, month)||{};
      return refuse('PREPAID_MONTH','นักเรียนคนนี้ชำระค่าเทอมล่วงหน้าแล้ว'+(_pi.months?' '+_pi.months+' เดือน':'')+
        (_pi.index?' (เดือนที่ '+_pi.index+'/'+(_pi.months||_pi.covered.length)+')':'')+' — ไม่ต้องออกบิลซ้ำ'); }
    if(!custom && billWaivedOn_(s.StudentID, month))
      return refuse('BILL_WAIVED','เดือนนี้ได้รับการยกเว้นค่าเทอม — ถ้าต้องการออกบิล ให้ยกเลิกการยกเว้นก่อน');
    // custom amount → respect as-is; default → (plan price − the student's monthly discount),
    // then the mid-month rule for the month they actually start (see tuitionForMonth_)
    const pr=tuitionForMonth_(s, month, Math.max(0, planPrice-disc));
    const amount=p.amount!=null?Number(p.amount):pr.amount;
    const prNote=(p.amount==null && pr.prorated) ? ` (เริ่มเรียน ${enrolDate_(s)} · ${prorateLabel_(pr)})` : '';
    const label=p.label||('ค่าเทอม '+((plan&&plan.labelTH)||'')+prNote); const items=p.items||[[label,amount]];
    return { amount, label, items, prorated:!!(p.amount==null && pr.prorated), planPrice, discount:disc }; }

  /* 🎁 ยกเว้นบิล — a month the school chose not to charge a child's TUITION for (ผอ. 2026-12-29).
   *
   * Leaving the child unbilled looked the same as forgetting them: the to-do card counted them until the
   * month ended, and the next bulk run billed them. A row here says it was decided, by whom and why.
   * TUITION ONLY: OT, food and extra charges are rows of their own and are still collected.
   * { id, studentId, from:'YYYY-MM', to:'YYYY-MM' | '' (until withdrawn), reason, note, by, at }
   * Kept in SCHOOL_CONFIG.BillWaivers; written by handleSetBillWaiver (src/Staff.gs), same rules as below.
   * reason and note are the ADMIN's: a family is told the month only (parentChildren.tuitionWaived). */
  function billWaivers_(){ let v=cfg.BillWaivers;
    if(typeof v==='string' && v.trim()){ try{ v=JSON.parse(v); }catch(e){ v=null; } }
    return Array.isArray(v) ? v.filter(w=>w && w.studentId && /^\d{4}-\d{2}$/.test(String(w.from||''))) : []; }
  function billWaivedOn_(studentId, month){ const mm=ym(month);
    return billWaivers_().find(w=>String(w.studentId)===String(studentId) && mm>=w.from && (!w.to || mm<=w.to)) || null; }
  const byName_ = id => { const s=staffById(id)||{}; return s.Nickname||s.NameTH||id||''; };
  const waiverView_ = w => w ? {id:w.id, from:w.from, to:w.to||'', reason:w.reason||'', note:w.note||'', at:w.at||'',
    by:byName_(w.by)} : null;
  /* what the month's tuition would have been — what the school gave up, never money received */
  const waivedAmount_ = (s, month) => { const pp=studentPlan(s).price||0;
    return tuitionForMonth_(s, month, Math.max(0, pp-studentDiscount_(s,pp))).amount; };
  /* 📝 the admin's own reminder on a person's salary, one config row per month: { staffId: {note,by,at,slip?} }
   * slip = ข้อความถึงคุณครู, the only part a teacher ever receives (on their approved payslip) */
  function payNotesOf_(month){ let v=cfg['PayNotes_'+ym(month)];
    if(typeof v==='string' && v.trim()){ try{ v=JSON.parse(v); }catch(e){ v=null; } }
    return (v && typeof v==='object' && !Array.isArray(v)) ? v : {}; }

  function billTuition_(b){ if(!b) return 0;
    let items=b.Items;
    if(typeof items==='string' && items){ try{ items=JSON.parse(items); }catch(e){ items=null; } }
    if(Array.isArray(items) && items.length){
      const tui=items.filter(it=>Array.isArray(it) && /ค่าเทอม|tuition/i.test(String(it[0]||'')) && Number(it[1])>0)
        .reduce((a,it)=>a+Number(it[1]||0),0);
      if(tui>0) return Math.min(tui, Number(b.Amount||0)||tui);
    }
    return Number(b.Amount||0); }
  // Advance-tuition discount tiers, Admin-editable (SCHOOL_CONFIG.PrepayTiers, JSON or array).
  // Falls back to the school's current published table; a saved tier list always wins.
  const PREPAY_TIERS_DEFAULT = [{months:3,discount:5},{months:6,discount:10},{months:12,discount:15}];
  function prepayTiers_(){ let t=cfg.PrepayTiers;
    if(typeof t==='string' && t.trim()){ try{ t=JSON.parse(t); }catch(e){ t=null; } }
    if(!Array.isArray(t)||!t.length) return PREPAY_TIERS_DEFAULT.slice();
    return t.map(x=>({months:Number(x.months)||0, discount:Number(x.discount)||0}))
            .filter(x=>x.months>0).sort((a,b)=>a.months-b.months); }
  // per-student OT rate overrides the global OTRatePerHour when set (> 0)
  const otRateFor = student => { const r=Number(student&&student.OTRate); return r>0?r:Number(cfg.OTRatePerHour||100); };
  /* ---- งดคำนวณ OT — days the school chooses not to charge late pick-up -----------------------
   * Asked 2026-09-25: "วันที่ 25/09/26 ฝนตกหนักมาก โรงเรียนอยากช่วยเหลือผู้ปกครองโดยวันนี้เว้นการคิด
   * OT ของทุกชั้นเรียน ... เมื่อข้ามวันเป็นวันที่ 26/09/26 ระบบจะกลับมาเป็นปกติ".
   *
   * A DATE RANGE, NOT A SWITCH. The whole point is that nobody has to remember to turn it back on
   * the next morning — the same rule that makes a student's EndDate cut off by itself. A single day
   * is a range whose ends are equal, which is why the form asks for two dates either way.
   *
   * It is decided at COMPUTATION time rather than stamped onto rows, so it applies to a pick-up
   * recorded late that evening, to a correction made a week later, and to every class at once
   * without touching a single existing row.
   */
  function otWaiveDays_(){
    let v=cfg.OTWaiveDays;
    if(typeof v==='string' && v.trim()){ try{ v=JSON.parse(v); }catch(e){ v=null; } }
    if(!Array.isArray(v)) return [];
    return v.map(x=>({ from:ymd(x&&x.from||''), to:ymd(x&&(x.to||x.from)||''), reason:String((x&&x.reason)||'') }))
            .filter(x=>x.from && x.to);
  }
  /** The waiver covering `date`, or null. Both ends are inclusive — a one-day waiver is from===to. */
  function otWaivedOn_(date){
    const d=ymd(date||''); if(!d) return null;
    return otWaiveDays_().find(w=>d>=w.from && d<=w.to) || null;
  }

  function otFor(student, pickupHHMM, date){
    const planEnd=otThreshold(student); const late=Math.max(0, toMin(pickupHHMM)-toMin(planEnd));
    const grace=Number(cfg.OTGraceMinutes||21);
    /* The late minutes are still reported — the child WAS picked up late and the register should say
     * so — but nothing is owed. Reporting 0 minutes as well would erase the fact. */
    const w = date ? otWaivedOn_(date) : null;
    if(w) return {late, hours:0, amount:0, planEnd, rate:otRateFor(student), waived:true, waiveReason:w.reason};
    if(late<=grace) return {late, hours:0, amount:0, planEnd, rate:otRateFor(student)};
    const hours=Math.ceil(late/60); return {late, hours, amount:hours*otRateFor(student), planEnd, rate:otRateFor(student)};
  }

  // ---- data-access links (a user sees only linked students) ----
  function linkedStudentIds(uid){ const ids=M.userLinks.filter(l=>l.UserUID===uid).map(l=>l.StudentID);
    return ids.length?ids:null; }
  /* ===== 👨‍👩‍👧 WHICH CHILDREN IS THIS PARENT ATTACHED TO — ONE ANSWER ============================
   *
   * 🔴 REPORTED BY THE ผอ. 2026-10-19: "ทำไมผู้ปกครองชื่อ พิชชา อนันต์ แสดงว่าไม่ผูกกับนักเรียน
   * แต่เข้าไปดูผูกกับน้องนูรีน".
   *
   * Because the app had THREE answers to one question, and they disagreed:
   *
   *   visibleStudents      links by UID, else STUDENTS.ParentID · excludes EXPORTED/WITHDRAWN only
   *   parentOwnsStudent_   links by UID, or PARENTS.StudentID+LineUID  (this is what grants ACCESS)
   *   parentLinkCounts     links by UID→ParentID, STUDENTS.ParentID, PARENTS.StudentID
   *                        ...but only over enrolledStudents(), which ALSO drops children whose
   *                        last day has passed
   *
   * So a family could open the app, see their child, and be listed by the admin as attached to
   * nobody. Measured on the real export: 3 children are past their last day with 7 parents
   * attached to them, and SIX UserUIDs on link rows match no parent's LineUID at all — the
   * uid→ParentID map those counts are built on simply cannot see them.
   *
   * 🔴 AND "ATTACHED" IS NOT ONE QUESTION, IT IS TWO. "Does this person have a child here at all"
   * (which decides whether they may sign in) is not "do they have a child currently enrolled"
   * (which decides whether the admin should chase them). Conflating them is what produced a list
   * that called seven real families unlinked. Both are answered here, side by side, so no caller
   * has to pick one by accident.
   */
  function parentStudentIds_(pa){
    if(!pa) return { all:[], active:[] };
    const seen={}, all=[];
    const add=sid=>{ if(!sid||seen[sid])return; seen[sid]=1; const s=studentById(sid); if(s&&s.StudentID) all.push(s); };
    // 1 · USER_LINKS, by the LINE id on the parent record
    const uid=String(pa.LineUID||'').trim();
    if(uid) (M.userLinks||[]).filter(l=>String(l.UserUID)===uid).forEach(l=>add(l.StudentID));
    // 2 · the legacy pointer on the CHILD
    (M.students||[]).forEach(s=>{ if(String(s.ParentID||'')===String(pa.ParentID)) add(s.StudentID); });
    // 3 · ...and the older one on the PARENT. parentOwnsStudent_ trusts this for access, so a list
    //     that ignored it called a family unlinked while the server let them in.
    if(pa.StudentID) add(pa.StudentID);
    return { all,
      /* currently enrolled — the same predicate every roster uses, so "this parent has nobody here
       * any more" means the same thing on every screen */
      active: all.filter(s=>!INACTIVE[s.Status] && !studentEnded_(s)) }; }
  // resolve the students a parent user may see: links first, else legacy ParentID
  function visibleStudents(p){ const uid=p.uid||p.lineUID; const ids=uid?linkedStudentIds(uid):null;
    let list = ids ? M.students.filter(s=>ids.indexOf(s.StudentID)>=0)
                   : M.students.filter(s=>s.ParentID===p.parentId);
    /* 🚪 ...and a child whose grace period has run out (ผอ., 2026-10-19). The record stays reachable
     * for ParentAccessGraceDays after the last day — the final bill, the certificate and the growth
     * history — and then the door closes on its own. See parentAccessClosed_.
     *
     * This is the ONE place a parent's children are resolved, which is why the rule goes here: an
     * access rule applied by each screen is an access rule with as many exceptions as there are
     * screens. */
    return list.filter(s=>!INACTIVE[s.Status] && !parentAccessClosed_(s)); }
  const INACTIVE = { EXPORTED:1, WITHDRAWN:1 };
  /**
   * A child can be paused: away for a while (family abroad, a long illness) and coming back. They
   * keep their record, their history and their parent link, but while paused they are not billed,
   * not marked absent, and not on any class or activity list. Only an Admin sets this.
   * PauseFrom/PauseTo bound it, so the child comes back on their own date without anyone
   * remembering to flip a switch; a pause with no PauseTo runs until the Admin ends it.
   */
  const PAUSED_STATUS = 'PAUSED';
  /**
   * PauseTo is the day the child COMES BACK, not the last day away. "กลับมาเรียนวันที่ 20/08" means
   * they walk in on the 20th — so the 20th is a school day and check-in must work. It used to keep
   * them paused through the whole of that date and let them back on the 21st, which is a day of the
   * parent tapping a button that refuses them.
   */
  function studentPaused_(s, onDate){ if(!s || String(s.Status)!==PAUSED_STATUS) return false;
    const d=ymd(onDate||todayLocal()), from=ymd(s.PauseFrom||''), to=ymd(s.PauseTo||'');
    if(from && d<from) return false;
    if(to && d>=to) return false;                // the return date IS a school day → back on the roster
    return true; }
  /* ===== A REGULAR DAY OFF IN THE WEEK ==========================================================
   * Asked 2026-08-30: a new child comes four days a week and is away every Wednesday. They are not
   * absent, nobody checks them in, no teacher owes a daily report for them, and they do not appear
   * on Wednesday's lists at all.
   *
   * STORED AS THE DAYS THEY DO NOT COME, not the days they do. The school's own answer, and the
   * safer one: 34 children already come Monday to Friday, so blank means "here every day" and no
   * existing record has to be touched or migrated. Recording attendance days instead would mean
   * filling in Mon–Fri for all 34 first, and any record that was missed would silently turn a child
   * into someone who never comes.
   *
   * Monday–Friday only (1–5). The weekend is already closed for everyone by schoolDayFor_, and
   * letting anyone tick Saturday would create a rule that can never fire — a setting that looks like
   * it does something and does not is worse than no setting.
   *
   * THE SCHOOL'S HOLIDAY WINS. Both mean "not expected today", so they cannot contradict each other
   * on whether the child attends; what differs is the REASON shown, and a school holiday is the one
   * that applies to everybody. Callers ask schoolDayFor_ first — see journalStatus / classList.
   *
   * The field is a list so that "Wednesday and Friday" needs no new code, and so the next family
   * with a different pattern is a data change rather than a release.
   */
  const OFF_DAY_NAMES_TH = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์'];
  const OFF_DAY_NAMES_EN = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  /** The weekday numbers a child is regularly away, cleaned: 1–5 only, unique, sorted. */
  function offDays_(s){
    const raw=(s&&(s.OffDays!=null?s.OffDays:s.offDays));
    if(raw==null||raw==='') return [];
    const out=[];
    String(raw).split(/[,\s]+/).forEach(x=>{ const n=parseInt(x,10);
      // 1..5 only, and never twice — a stray 0/6/7 in the sheet is ignored rather than obeyed
      if(n>=1&&n<=5&&out.indexOf(n)<0) out.push(n); });
    return out.sort();
  }
  /** Is this child regularly away on this date? (Says nothing about school holidays.) */
  function studentOffDay_(s, onDate){
    const days=offDays_(s); if(!days.length) return false;
    const d=new Date(ymd(onDate||todayLocal())+'T00:00:00');
    if(isNaN(d)) return false;
    return days.indexOf(d.getDay())>=0;
  }
  /** 'วันพุธ' / 'วันพุธ, วันศุกร์' — for a screen, never for storage. */
  const offDaysLabel_ = (s,en) => offDays_(s).map(n=>(en?OFF_DAY_NAMES_EN[n]:'วัน'+OFF_DAY_NAMES_TH[n])).join(en?', ':', ');
  /** Not expected at school on this date, for ANY standing reason (paused, or a regular day off). */
  const studentAway_ = (s, onDate) => studentPaused_(s, onDate) || studentOffDay_(s, onDate);

  // Still flagged PAUSED, but the return date has come: back in every list, and the admin is asked to
  // confirm the child really did come back (which clears the pause for good).
  const pauseDue_ = (s, onDate) => !!(s && String(s.Status)===PAUSED_STATUS && ymd(s.PauseTo||'') &&
    ymd(onDate||todayLocal()) >= ymd(s.PauseTo));
  // paused for EVERY day of this month → no bill for it (a partly-paused month is still billed,
  // and the Admin can adjust that bill by hand rather than have the system guess)
  function pausedWholeMonth_(s, month){ if(!s || String(s.Status)!==PAUSED_STATUS) return false;
    const mm=ym(month); const first=mm+'-01';
    const last=mm+'-'+String(new Date(Number(mm.slice(0,4)), Number(mm.slice(5,7)), 0).getDate()).padStart(2,'0');
    const from=ymd(s.PauseFrom||''), to=ymd(s.PauseTo||'');
    if(from && from>first) return false;
    if(to && to<last) return false;
    return true; }
  /* everyone still enrolled, INCLUDING the currently paused — the roster the Admin manages.
   * A child PAST their end date is not enrolled any more and drops off it.
   *
   * PASS A MONTH WHEN THE QUESTION IS ABOUT MONEY. Without one the cut is by DAY, which is right for
   * a roster ("who is still with us today"). Every billing caller asks about a MONTH instead, and a
   * child finishing on the 15th is billed for that whole month (decided 2026-09-21) — so the
   * October finance page and October's bill run must still find her on the 20th, five days after her
   * last day. Calling this with no month there would quietly drop the final invoice of a child who
   * is leaving, which is the one invoice nobody is watching for. */
  const enrolledStudents = (month) => M.students.filter(s=>!INACTIVE[s.Status] &&
    !(month ? endedBeforeMonth_(s, month) : studentEnded_(s)));
  // everyone actually attending today: drives attendance, class lists, billing and the dashboard
  /**
   * May this person SEE what an admin sees? Observer may — that is the whole point of the role: the
   * same four whole-school screens, every record openable, nothing changeable.
   *
   * This gate is about visibility. What stops an Observer WRITING is dispatch_ in src/Code.gs, which
   * refuses every mutating action for that role before any handler runs — one gate on the one path
   * every request takes, rather than a rule each of these thirty-five checks would have to repeat.
   */
  const adminLike_ = s => !!s && (s.PositionLevel==='Admin' || s.Role==='Admin' || s.Role==='Observer');
  /**
   * A HEAD TEACHER — Department '*', i.e. over every nursery rather than one of them.
   *
   * The test was written out three times (the attendance correction, the attendance audit, and now
   * the working-time screen) as `String(me.Department||'')==='*'`. Three copies of a permission rule
   * is two chances for one of them to be relaxed on its own.
   */
  const headTeacher_ = s => String((s&&s.Department)||'')==='*';
  /**
   * May this person edit the monthly food menu? An admin, or the teacher the admin ticked
   * "ให้ครูคนนี้จัดการเมนูอาหารรายเดือนได้" (CanFoodMenu) — the kitchen is usually run by one teacher.
   *
   * ONE rule, used by both the screen that shows the button and the handler that accepts the save.
   * They were two rules before, and the two disagreed: the button was never shown, because
   * staffSelf did not return the flag at all.
   */
  function canFoodMenu_(staff){ if(!staff||!staff.StaffID) return false;
    if(adminLike_(staff)) return true;
    const v=staff.CanFoodMenu;
    return v===true||v===1||['YES','TRUE','1'].indexOf(String(v).toUpperCase())>=0; }
  /**
   * Has this person actually started yet?
   *
   * A teacher hired to begin on the 13th exists in the system from the day they are entered, and
   * until now the days in between counted against them: no check-in row meant "absent", which is
   * both wrong and awkward to explain on a first payslip. Before their start date they are simply
   * not part of attendance at all — they cannot check in, and nothing counts them.
   */
  const staffStarted_ = (s, onDate) => { const d=ymd((s&&s.StartDate)||''); return !d || d <= ymd(onDate||todayLocal()); };
  /**
   * Nobody clocks in on a day the school is shut — the SAME rule the screens ask about (schoolDay)
   * and the GAS routes enforce (assertSchoolOpen_ in Checkin.gs). It lives here as well so the two
   * halves cannot drift: an action that ever reaches the engine directly must refuse it too.
   * Big Cleaning is a WORKING day that happens to fall at the weekend.
   */
  /* A BIG CLEANING DAY IS FOR THE STAFF, NOT THE CHILDREN. It is a working Saturday: teachers clock
   * in and are paid, and nobody's child comes to school. Treating it as "open" full stop left the
   * children's drop-off / pick-up buttons live on a day the nursery was shut to them — reported
   * 2026-08-15, a Saturday. `forStudents` is the whole difference, and it is the only difference. */
  const schoolClosedFor_ = (d, forStudents, atTime) => {
    if(!forStudents && isBigCleaning_(d)) return null;         // staff work it
    const hol=(M.holidays||[]).find(h=>ymd(h.Date)===d);
    if(hol){
      // a half-day holiday only refuses DURING its window — the same window schoolDayFor_ reports,
      // so the button a screen offers and the answer the server gives cannot disagree
      const hs=cfgTime_(hol.StartTime,''), he=cfgTime_(hol.EndTime,'');
      if(hs||he){ const now=cfgTime_(atTime, timeLocal());
        const inWindow=(!hs||now>=hs)&&(!he||now<=he);
        if(!inWindow) return null;
        const nm=hol.NameTH||hol.NameEN||hol.Name||'วันหยุด';
        return nm+' '+(hs||'00:00')+'-'+(he||'23:59'); }
      return hol.NameTH||hol.NameEN||hol.Name||'วันหยุด';
    }
    const g=new Date(d+'T00:00:00').getDay();
    if(g===0||g===6) return 'วันหยุดสุดสัปดาห์';
    return null;
  };
  /**
   * `openFrom` — staff only, and only on a day the school REOPENS partway through: clocking in is
   * allowed from that time even though the school is still shut, so a teacher standing at the gate
   * does not have to wait for the minute hand and then be marked late for tapping at 12:01.
   */
  function assertSchoolOpen_(date, forStudents, openFrom){ const d=ymd(date||todayLocal());
    if(!forStudents && openFrom && d===todayLocal() && timeLocal()>=openFrom) return;
    const why=schoolClosedFor_(d, forStudents);
    if(!why) return;
    fail('SCHOOL_CLOSED', forStudents
      ? 'วันนี้โรงเรียนหยุด ('+why+') — ไม่มีการรับ-ส่งนักเรียน'
      : 'วันนี้โรงเรียนหยุด ('+why+') — ไม่ต้องลงเวลา'); }

  /* ---- a closed day that is open to SOME people ------------------------------------------------
   * A teacher comes in on a holiday (OT วันหยุด) and a few children come with her. For those
   * children the day has to behave like any other — check in, check out, the journal, the history,
   * and the late-pickup charge if somebody is collected late — while the school stays shut to
   * everyone else.
   *
   * It is an ALLOWLIST, not a plan. "Who is coming" is the only thing that makes opening a closed
   * day safe: a child nobody expected has nobody responsible for them. A teacher can add a name on
   * the spot when a family turns up, which is a decision someone takes, not a gap someone falls
   * through.
   */
  /**
   * IS THIS DATE A HOLIDAY AT ALL? — a weekend, or a day the school put in HOLIDAYS.
   *
   * OT วันหยุด is payment for coming in on a day off. Recording it against an ordinary Tuesday is
   * not a small mistake: it is a lump sum with no hours behind it, approved on the spot, that
   * bypasses the hourly OT the day should have produced. Nothing stopped it before — the date box
   * accepted any date at all.
   *
   * A HALF-day holiday counts. The school shut for part of it and asked someone to come in anyway,
   * which is exactly the case the payment is for.
   */
  /* ===== A LEAVE THAT LASTS MORE THAN ONE DAY ==================================================
   *
   * Asked 2026-09-21: "พานักเรียนไปต่างจังหวัด 3 วัน 21/09/26-23/09/26 จะมาโรงเรียนในวันที่ 24/09/26".
   * A family taking a child away for a week had to file the same form seven times, and forgetting
   * the fourth day made that day an unexplained absence with a teacher ringing round to find out
   * where the child was.
   *
   * ONE ROW PER DAY, NOT A ROW WITH A RANGE ON IT. The register, the calendar, the absence
   * follow-up, the monthly report and the class list all ask the same question — "is this child on
   * leave on THIS date" — and every one of them already answers it by looking for that date's row.
   * Storing a span instead would mean changing all of them, and any one that was missed would go on
   * quietly marking a child absent for days the school had been told about. Expanding here means
   * every screen that works today keeps working, with no change at all.
   *
   * DAYS THE SCHOOL IS SHUT ARE SKIPPED (decided 2026-09-21). A child is not absent on a Sunday, and
   * a leave row for one would inflate both the absence count and the follow-up that chases it.
   *
   * MAX_LEAVE_SPAN_DAYS CAPS IT AT A FORTNIGHT (decided 2026-09-21). Longer than that is not a trip,
   * it is ลาชั่วคราว — which the Admin sets, which the school already has, and which (unlike this)
   * suspends the tuition. The refusal says so, because "ยาวเกินไป" leaves a parent with nothing to do
   * next.
   */
  const MAX_LEAVE_SPAN_DAYS = 14;
  function leaveDaysIn_(from, to){
    const a=ymd(from||''), b=ymd(to||'')||a;
    if(!a) fail('BAD_INPUT','ระบุวันที่เริ่มลา');
    if(b<a) fail('BAD_RANGE','วันสิ้นสุดการลาต้องไม่ก่อนวันเริ่มลา');
    /* WALKED IN UTC, ON PURPOSE. `ymd` is a string slicer, not a date formatter — handing it a Date
     * gives "Mon Sep 21". And stepping a LOCAL Date across a daylight-saving boundary can repeat or
     * skip a day, which here would mean a leave row for a day nobody asked about. Milliseconds from
     * a UTC midnight have neither problem, and the result is sliced straight back to yyyy-MM-dd. */
    const t0=Date.parse(a+'T00:00:00Z');
    const span=Math.round((Date.parse(b+'T00:00:00Z')-t0)/86400000)+1;
    if(span>MAX_LEAVE_SPAN_DAYS) fail('RANGE_TOO_LONG',
      'แจ้งลาต่อเนื่องได้ครั้งละไม่เกิน '+MAX_LEAVE_SPAN_DAYS+' วัน (เลือกไว้ '+span+' วัน) — '+
      'หากต้องหยุดยาวกว่านี้ กรุณาติดต่อโรงเรียนเพื่อขอ "ลาชั่วคราว" ซึ่งจะไม่คิดค่าเทอมในช่วงนั้น');
    const out=[];
    for(let i=0;i<span;i++){
      const d=new Date(t0+i*86400000).toISOString().slice(0,10);
      if(!isHolidayDate_(d)) out.push(d);          // weekends + the school's own holidays
    }
    if(!out.length) fail('NO_OPEN_DAYS','ช่วงวันที่เลือกเป็นวันหยุดโรงเรียนทั้งหมด — ไม่ต้องแจ้งลา');
    return out;
  }
  /* 📅 "ทุกปี" (ครูต้อม 2026-12-30). Every rule in this app — check-in, absence, pay, leave, OT — asks HOLIDAYS for
   * the exact date, and nothing ever read the "ทุกปี" tick: 1 Jan 2027 was an ordinary Friday. Rather than teach
   * a dozen readers to repeat a date, each year gets rows OF ITS OWN, copied from the latest earlier year, so one
   * year can be edited or deleted without touching another. Here is what year `year` still lacks:
   *   base row — same day and month, still ticked in the latest earlier year that has that date
   *   sub  row — "ชดเชย…" on the next day that is neither a weekend nor a holiday, for a whole-day holiday that
   *              falls on Sat/Sun. One per holiday; the school deletes one if it grants fewer. */
  function holidayYearPlan_(year){
    const Y=String(year), DAY=86400000, at=d=>Date.parse(d+'T00:00:00Z');
    const next=d=>new Date(at(d)+DAY).toISOString().slice(0,10), wkend=d=>{ const g=new Date(at(d)).getUTCDay(); return g===0||g===6; };
    const rec=h=>h.Recurring===true||String(h.Recurring).toLowerCase()==='true';
    const rows=(M.holidays||[]).map(h=>({d:ymd(h.Date),h})).filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x.d)), tpl={};
    rows.forEach(x=>{ const y=x.d.slice(0,4), md=x.d.slice(5), t=tpl[md]; if(y>=Y) return;
      if(!t||y>t.y) tpl[md]={y,h:rec(x.h)?x.h:null}; else if(y===t.y&&!t.h&&rec(x.h)) t.h=x.h; });
    const whole=h=>!(cfgTime_(h.StartTime,'')||cfgTime_(h.EndTime,'')), used={}, out=[];
    const off=d=>{ const t=tpl[d.slice(5)]; return wkend(d)||used[d]||rows.some(x=>x.d===d)||!!(t&&t.h&&whole(t.h)); };
    Object.keys(tpl).filter(md=>tpl[md].h).sort().forEach(md=>{ const h=tpl[md].h, d=Y+'-'+md;
      const ms=at(d); if(isNaN(ms)||new Date(ms).toISOString().slice(0,10)!==d) return;          // 29 Feb, not a leap year
      const th=String(h.NameTH||h.NameEN||''), en=String(h.NameEN||h.NameTH||'');
      if(!rows.some(x=>x.d===d)) out.push({date:d,nameTH:th,nameEN:en,recurring:true,sub:false,startTime:cfgTime_(h.StartTime,''),endTime:cfgTime_(h.EndTime,'')});
      if(!wkend(d)||!whole(h)) return;
      // the school already gave one for this holiday (their own wording, "ชดเชย" + its name, within a fortnight)
      if(rows.some(x=>x.d>d && at(x.d)-ms<=14*DAY && /ชดเชย/.test(String(x.h.NameTH||'')) && String(x.h.NameTH).indexOf(th)>=0 && !used[x.d] && (used[x.d]=1))) return;
      let s=next(d); while(off(s)) s=next(s); used[s]=1;
      out.push({date:s,nameTH:'ชดเชย'+th,nameEN:'Substitution for '+en,recurring:false,sub:true,subFor:d,startTime:'',endTime:''}); });
    return out.sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0); }
  function isHolidayDate_(date){ const d=ymd(date||todayLocal());
    if((M.holidays||[]).some(h=>ymd(h.Date)===d)) return true;
    const g=new Date(d+'T00:00:00').getDay();
    return g===0||g===6; }
  function assertHolidayDate_(date){ const d=ymd(date||'');
    if(!d) fail('BAD_INPUT','ระบุวันที่');
    if(isHolidayDate_(d)) return;
    fail('NOT_A_HOLIDAY','วันที่ '+d+' ไม่ใช่วันหยุด — OT วันหยุดเลือกได้เฉพาะเสาร์-อาทิตย์ หรือวันหยุดที่โรงเรียนกำหนดไว้ · หากเป็นวันทำงานปกติให้ใช้ OT รายชั่วโมงแทน'); }

  const holidayAttend_ = () => (M.holidayAttend = M.holidayAttend || []);
  const holidayAttendIds_ = date => { const d=ymd(date||todayLocal());
    return holidayAttend_().filter(r=>ymd(r.Date)===d).map(r=>String(r.StudentID)); };
  const isHolidayAttendee_ = (sid, date) => holidayAttendIds_(date).indexOf(String(sid))>=0;
  /* ═══ 💵 ค่าดูแลวันหยุด (asked 2026-11-13) ═══════════════════════════════════════════════════════
   * The ผอ.: "เมื่อเลือกคุณครูและนักเรียนเรียบร้อย … ให้ออกบิลอัตโนมัติ … ราคาต่างกันได้ ขึ้นอยู่กับ Admin".
   * Each child on a closed day can carry a price (HOLIDAY_ATTEND.Fee). A price above 0 IS a bill: one
   * STUDENT_CHARGES row, linked back by ChargeID, so the family pays it on the screen every other
   * extra charge is paid on — same slip, same verify queue, same receipt. Nothing new to trust.
   *
   * 🔒 A CHARGE SOMEBODY HAS STARTED TO PAY IS NEVER CHANGED HERE. Decided with the ผอ.: once a
   * family has sent a slip (or it is PAID / PARTIAL), the price cannot be edited and the child cannot
   * be taken off the day — a refund happens outside the app first. Silently deleting a paid charge
   * would leave money received against nothing; repricing it would leave a slip that no longer
   * matches its bill. An UNPAID charge with no slip is still only a promise and follows the form. */
  const TH_MON_SHORT_ = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  const thDay_ = v => { const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(ymd(v)||''); return m ? (+m[3])+' '+TH_MON_SHORT_[+m[2]-1]+' '+(+m[1]+543) : String(v||''); };
  const holidayChargeLabel_ = d => 'ค่าดูแลวันหยุด '+thDay_(d);
  const chargeById_ = id => id ? ((M.studentCharges||[]).find(c=>String(c.ChargeID)===String(id))||null) : null;
  const chargeLocked_ = c => { if(!c) return false;
    if(String(c.Status||'UNPAID').toUpperCase()!=='UNPAID') return true;
    return paySlips_().some(x=>x.RefKind==='charge' && String(x.RefID)===String(c.ChargeID) && String(x.Status||'').toUpperCase()!=='REJECTED'); };
  const dropCharge_ = c => { const i=(M.studentCharges||[]).indexOf(c); if(i>=0) M.studentCharges.splice(i,1); };
  /** '' = not priced yet. Anything else must be a real amount — a typo is refused, never read as 0 (free). */
  const holidayFee_ = v => { if(v===''||v==null) return '';
    const n=Number(v); if(!isFinite(n)||n<0) fail('BAD_INPUT','ค่าดูแลวันหยุดต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
    return Math.round(n*100)/100; };
  /** Staff who were given OT วันหยุด on this date — the day is a working day for them, and only them. */
  const holidayOTStaff_ = date => { const d=ymd(date||todayLocal());
    return (M.otRecords||[]).filter(r=>isHolidayOT_(r) && ymd(r.Date)===d &&
      String(r.Status||'').toUpperCase()!=='REJECTED').map(r=>String(r.StaffID)); };
  const hasHolidayOT_ = (staffId, date) => holidayOTStaff_(date).indexOf(String(staffId))>=0;
  /**
   * ...and WHO they are, with the money and the reason — plus whether they have clocked in yet.
   *
   * 2026-08-22 (a Saturday): ครูจอย was given OT วันหยุด to look after น้องโมน่า. The server had been
   * taught to open that day for exactly those two — and every SCREEN still asked the day-level
   * question (`closed`) and hid the buttons. The teacher's work-time card printed "วันนี้โรงเรียนหยุด"
   * instead of clock-in, so she filed a คำขอลงเวลา; the children's card printed the same, so the
   * child had to be timed by hand; and no dashboard named either of them, so from the outside the
   * arrangement did not exist. The rule was right and invisible, which is the same as absent.
   */
  const holidayOTStaffInfo_ = date => { const d=ymd(date||todayLocal());
    const today=(d===todayLocal());
    return (M.otRecords||[]).filter(r=>isHolidayOT_(r) && ymd(r.Date)===d &&
        String(r.Status||'').toUpperCase()!=='REJECTED')
      .map(r=>{ const s=staffById(r.StaffID)||{};
        const a=today ? (M.staffAttendanceToday||[]).find(x=>String(x.StaffID)===String(r.StaffID))
                      : (M.staffAttendanceHistory||[]).find(x=>String(x.StaffID)===String(r.StaffID)&&ymd(x.Date)===d);
        return { staffId:String(r.StaffID), nick:s.Nickname||s.NameTH||s.Name||String(r.StaffID),
          nickEN:s.NicknameEN||s.NameEN||'', name:s.NameTH||s.Name||'', dept:s.Department||'',
          amount:Number(r.Amount)||0, note:String(r.Note||''), status:String(r.Status||''),
          checkIn:a?String(a.CheckIn||a.In||''):'', checkOut:a?String(a.CheckOut||a.Out||''):'' }; })
      .sort((x,y)=>String(x.nick).localeCompare(String(y.nick))); };
  /**
   * May this CHILD be checked in or out on this date? The one place that answers it, for the parent's
   * button, the teacher's on-behalf button and the correction form alike.
   */
  function assertStudentDayOpen_(studentId, date){ const d=ymd(date||todayLocal());
    /* NOT STARTED YET. The record exists so the deposit and the first month can be billed, but the
     * child does not come here until EnrollDate — so the button is closed and the refusal names the
     * DAY rather than saying no. Checked before the calendar: "the school is shut today" would be
     * the wrong reason and the wrong date to give somebody. */
    { const s=studentById(studentId);
      if(s && studentNotStarted_(s, d)) fail('NOT_STARTED',
        'วันแรกของการมาเรียนคือ '+ymd(s.EnrollDate)+' — ยังลงเวลาไม่ได้จนกว่าจะถึงวันนั้น');
      /* ...AND THE SAME GATE AT THE OTHER END. A child past their last day does not come here any
       * more, so the button closes — but the record, the history and the final bill stay reachable
       * to their family, which is why this is a check-in refusal and not a removal. */
      if(s && studentEnded_(s, d)) fail('STUDENT_ENDED',
        'วันสุดท้ายของการเรียนคือ '+ymd(s.EndDate)+' — ลงเวลาไม่ได้แล้ว'); }
    const why=schoolClosedFor_(d, true);
    if(why){
      if(isHolidayAttendee_(studentId, d)) return;        // expected today, by name
      /* THE SCHOOL'S HOLIDAY IS REPORTED FIRST, as the school asked (2026-08-30): it applies to
       * everybody, and "the school is shut" is the more useful thing to be told. A child's own
       * standing day off is only reached on a day the school is actually open. */
      fail('SCHOOL_CLOSED', 'วันนี้โรงเรียนหยุด ('+why+') — '+
        'นักเรียนคนนี้ไม่ได้อยู่ในรายชื่อที่มาโรงเรียนวันนี้ · หากมาจริง ให้คุณครูเพิ่มชื่อก่อนจึงจะลงเวลาได้');
    }
    /* ...AND THIS CHILD'S OWN REGULAR DAY OFF. The buttons are hidden on that day, so reaching here
     * means a stale screen, a second device, or the teacher's on-behalf button — the same door, so
     * the same answer. A named holiday attendee above still gets through: putting a child on the
     * list for one particular date is a decision about that date, and it beats a standing weekly
     * pattern. */
    { const s2=studentById(studentId);
      if(s2 && studentOffDay_(s2, d)) fail('STUDENT_DAY_OFF',
        'วันนี้เป็นวันหยุดประจำของ '+(s2.Nickname||s2.NameTH||s2.Name||'นักเรียนคนนี้')+
        ' ('+offDaysLabel_(s2)+') — ไม่ต้องลงเวลา และไม่นับเป็นวันขาด'); } }
  /**
   * Has this person's employment ENDED yet?
   *
   * EndDate is a LAST WORKING DAY the admin records in advance, so somebody leaving on the 30th is
   * still on the roster on the 11th — still clocking in, still paid. Reading the date is what
   * retires them, on the day, with nothing scheduled to run and nothing to forget. An explicitly
   * INACTIVE status still counts, so a record ended before this existed keeps behaving.
   */
  const staffEnded_ = (s, onDate) => { if(!s) return false;
    if(String(s.Status||'').toUpperCase()==='INACTIVE') return true;
    // the last WORKING day still counts as working — they are in until the end of it, which is also
    // what the check-in guard says (assertStaffStarted_ refuses only when today > end)
    const d=ymd(s.EndDate||''); return !!d && d < ymd(onDate||todayLocal()); };

  /* ===== STAFF ON TEMPORARY LEAVE (ลาชั่วคราว) ==================================================
   * Asked 2026-09-02: the same thing a child already has, for staff — "ไม่นับเป็นขาด/ลา/มาสาย ...
   * ไม่ต้องนำมาแสดงในข้อมูล Check-in/out โรงเรียน ไม่เอาชื่ออยู่ในการจัดชั้นเรียน".
   *
   * NOT stored as Status like the student version. A student's PAUSED status is read by code that
   * only ever asks "is this child attending"; Status on a staff row is read by staffEnded_, by the
   * login gate, by payroll and by half the reports, and INACTIVE there means "no longer employed".
   * A person on maternity leave is still employed, so the fact lives in its own columns and nothing
   * that already works has to learn a new status value.
   *
   * PauseTo is the day they COME BACK, matching the student rule exactly — the school should not
   * have to remember which end of the range each screen means.
   */
  /* ===== DOES THIS PERSON CLOCK IN AT ALL? ======================================================
   *
   * Reported 2026-09-22 from the monthly staff report: "Admin แอดมิน · มาทำงาน 0/17 · ขาด 10" — the
   * Admin counted as absent ten times, sitting in a list next to the teachers. "ทำไมถึงเข้าไปนับเวลา
   * เหมือนคุณครูปกติ ตรวจสอบว่าต่างกันกับ Role ผอ. ยังไง?"
   *
   * TWO SEPARATE FAULTS, and the app already contained the right answer to both.
   *
   * 1. THE FLAG WAS READ TWO DIFFERENT WAYS. Six readers here used `s.RequireCheckin !== false`, a
   *    strict boolean compare; the 06:50 reminder (src/Checkin.gs) used
   *    `String(s.RequireCheckin).toLowerCase() === 'false'`. A cell holding the TEXT "false" — which
   *    is what an import or a hand-typed cell produces — is not the boolean false, so the reminder
   *    correctly skipped that person while every report went on counting them absent. One helper,
   *    used by all of them, so there is one answer to one question.
   *
   * 2. NOBODY HAD SAID WHAT A BLANK MEANS FOR AN ADMIN. The reminder has always had
   *    `if (String(s.Role) === 'Admin') return;  // admins don't clock in` — the school's own view,
   *    written down in exactly one place and never asked by the reports. So a blank now follows the
   *    rule the app already believed: everyone clocks in EXCEPT an Admin.
   *
   * AN EXPLICIT VALUE ALWAYS WINS, in both directions. A school that does want its Admin to clock in
   * ticks the box on the staff form and this returns true; that is a decision somebody makes, not a
   * default they have to fight. And it is why the answer is not simply "Role === Admin".
   *
   * This says nothing about ผอ. — Leader and Observer are treated exactly like anybody else, because
   * nothing in the app has ever said otherwise. If a ผอ. is not being counted today it is because
   * their own flag is off, and the same tick controls it.
   */
  function requiresCheckin_(s){
    if(!s) return false;
    /* AN ADMIN IS NEVER COUNTED, and the flag does not get a vote.
     *
     * v393 let an explicit `true` override this, which was me being clever with a rule the app had
     * already settled: src/Checkin.gs has read `if (String(s.Role) === 'Admin') return;` since the
     * reminder was written, BEFORE any flag check. The override looked harmless and changed nothing,
     * because the "ตั้งค่าการลงเวลา" screen saves a boolean for EVERY row at once — so every record
     * in this school already holds an explicit true, and "explicit" cannot be told apart from
     * "default". The Admin went on being counted absent, 10 then 16, and the report said so twice.
     *
     * So the rule is the simple one the app already believed: an Admin account manages the system,
     * it does not work a shift. If a person who genuinely clocks in ever needs admin rights, they
     * get them on a Teacher record — which is how every other school-management app does it, and
     * how this one already treats หัวหน้าครู. */
    /* ...AND AN OBSERVER, for the same reason and by the same rule (ผอ., 2026-10-19). An Observer
     * account reads the school's data; it has no shift, no department and no hours. It reached here
     * only because the rule named Admin alone, so whether an Observer was "absent" depended on a
     * flag somebody had to remember to turn off on a screen they should never have appeared on.
     *
     * Both roles are now also hidden from the department and clock-in screens (staffInStructure in
     * app.js) — and that is only SAFE because the answer is settled here, on the server: hiding a
     * switch does not change what it is set to. */
    if(String(s.Role||'') === 'Admin' || String(s.Role||'') === 'Observer') return false;
    const raw = s.RequireCheckin;
    if(raw === true) return true;
    if(raw === false) return false;
    /* ...and for everybody else the flag decides, read as TEXT as well as as a boolean. Six readers
     * used `!== false`, a strict boolean compare, while the 06:50 reminder used String(...)==='false'
     * — and a cell holding the TEXT "false", which is what an import or a hand-typed cell produces,
     * is not the boolean false. The reminder skipped that person; every report counted them. */
    const v = String(raw == null ? '' : raw).trim().toLowerCase();
    if(v === 'false' || v === 'no' || v === '0' || v === 'ไม่') return false;
    return true;                                   // blank or anything else: they clock in
  }
  /** Someone the school has told NOT to clock in — a housekeeper, an office role. Not an Admin:
   *  an Admin account is outside the attendance record altogether (see requiresCheckin_). */
  const exemptCheckin_ = s => !!s && String(s.Role||'')!=='Admin' && !requiresCheckin_(s);

  function staffPaused_(s, onDate){ if(!s) return false;
    const from=ymd(s.PauseFrom||''); if(!from) return false;
    const d=ymd(onDate||todayLocal()), to=ymd(s.PauseTo||'');
    if(d<from) return false;
    if(to && d>=to) return false;              // the return date is a working day again
    return true; }
  // ...still on temporary leave TODAY, and the return date has come — the admin is asked to confirm
  const staffPauseDue_ = (s, onDate) => !!(s && ymd(s.PauseFrom||'') && ymd(s.PauseTo||'') &&
    ymd(onDate||todayLocal()) >= ymd(s.PauseTo));
  /** Was this person on temporary leave for any day of this month? — what the salary rule keys on. */
  function staffPausedInMonth_(s, month){ if(!s || !ymd(s.PauseFrom||'')) return false;
    const mm=ym(month), first=mm+'-01';
    const last=mm+'-'+String(new Date(Number(mm.slice(0,4)), Number(mm.slice(5,7)), 0).getDate()).padStart(2,'0');
    const from=ymd(s.PauseFrom||''), to=ymd(s.PauseTo||'');
    if(from>last) return false;
    if(to && to<=first) return false;
    return true; }
  /* WHAT THEY ARE PAID WHILE AWAY — the admin's decision, never the system's.
   * 'NONE' | 'HALF' | 'CUSTOM' (with PauseSalaryAmount). Anything else, including a blank, means the
   * school has not decided, and an undecided rule must pay the FULL salary rather than quietly
   * paying nothing: a wrong zero on a payslip is the kind of mistake that costs a school its staff.
   */
  function staffPauseSalary_(s, month, fullBase){
    if(!staffPausedInMonth_(s, month)) return null;
    const mode=String(s.PauseSalaryMode||'').toUpperCase();
    if(mode==='NONE')   return {mode:'NONE',   amount:0};
    if(mode==='HALF')   return {mode:'HALF',   amount:Math.round(Number(fullBase||0)/2*100)/100};
    if(mode==='CUSTOM') return {mode:'CUSTOM', amount:Math.max(0, Number(s.PauseSalaryAmount||0))};
    return null;                                // not decided → paid as normal
  }

  /* The parts of an injury report that are not plain scalars, normalised in ONE place so filing
   * (submitInjury) and correcting (editInjury) can never disagree about how they are stored.
   *  · photos → Photo1..3. Sent as data URLs; on GAS Db.gs writes them to Drive and keeps only the
   *    short link, because a photo's base64 is far past a cell's 50,000-char limit.
   *  · wounds / treatmentPlaces → a JSON STRING, never a raw array: an array lands in a sheet cell as
   *    "[object Object]" and the report reads back as nonsense.
   * Only keys the caller actually sent come back, so an edit never blanks a field it didn't touch.
   */
  const injJson_ = v => { if(v==null) return undefined;
    if(typeof v==='string') return v;
    try{ return JSON.stringify(v); }catch(e){ return ''; } };
  const injExtras_ = p => { const o={};
    if(p.shareJournal!==undefined) o.ShareJournal = p.shareJournal ? 'YES' : '';
    if(Array.isArray(p.photos)) for(let i=0;i<3;i++) o['Photo'+(i+1)] = p.photos[i]||'';
    const w=injJson_(p.wounds); if(w!==undefined) o.Wounds=w;
    const tp=injJson_(p.treatmentPlaces); if(tp!==undefined) o.TreatmentPlaces=tp;
    if(p.treatmentType!==undefined) o.TreatmentType=String(p.treatmentType||'');
    if(p.treatmentPlaceOther!==undefined) o.TreatmentPlaceOther=String(p.treatmentPlaceOther||'');
    if(p.treatmentBy!==undefined) o.TreatmentBy=String(p.treatmentBy||'');
    return o; };
  /**
   * A CHILD WHO HAS NOT STARTED YET IS NOT ABSENT — they are not here.
   *
   * A family is entered days or weeks before the first day (EnrollDate) so the deposit and the first
   * month can be billed; that part already worked. But the child was on the class list from the
   * moment the record was typed in — counted against the class's attendance percentage, marked ขาด
   * every morning, and their parent had a live check-in button for a nursery the child does not go
   * to yet. The same treatment as a temporary leave, and for the same reason: they stay on the
   * BILLING lists, and off every list about who is here.
   *
   * Asked 2026-08-24: "หากยังไม่ถึงวันเริ่มเรียนยังไม่เอารายชื่อเข้ามาในระบบ ... มาวันที่ 01/10/26
   * ก็เปิดระบบการใช้งานของผู้ปกครองวันที่ 01/10/26" — so the test is `<`, and the first day itself
   * is a school day.
   */
  /* ===== ☀️ A CHILD WHO CAME BACK FOR THE SUMMER ================================================
   *
   * Asked 2026-10-11: children who have already GRADUATED come back for the school holiday, and
   * must have the whole app working — check-in, the daily journal, the class list — but only for an
   * agreed window of 30 or 60 days, after which it closes BY ITSELF.
   *
   * 🔴 THE SEAM IS DELIBERATELY TINY. Everything that asks "is this child here" flows through two
   * one-line predicates (and two more for the monthly bill). Teaching those four about terms makes
   * every screen correct at once; touching the twenty-odd screens individually would mean missing
   * one, and the one missed would be a child who is here but invisible to their teacher.
   *
   *     open(child, day)  =  (inside their main enrolment)  OR  (inside an open term)
   *
   * A term carries its own From/To, so the window shuts on its own date with nobody remembering to
   * do it — which is the whole of what was asked for, and the opposite of the only thing possible
   * before today (clearing EndDate by hand, and destroying the graduation record with it).
   */
  const termsOf_ = sid => (M.studentTerms||[]).filter(t =>
    String(t.StudentID)===String(sid) && String(t.Status||'ACTIVE').toUpperCase()!=='CANCELLED');
  /** The term covering this day, or null. `To` is EXCLUSIVE — the same rule PauseTo follows. */
  function termOn_(s, onDate){
    if(!s || !s.StudentID) return null;
    const d=ymd(onDate||todayLocal());
    return termsOf_(s.StudentID).find(t => {
      const f=ymd(t.From||''), to=ymd(t.To||'');
      return (!f || d>=f) && (!to || d<to);
    }) || null;
  }
  /** ...and the one covering any part of a MONTH, which is the question the bill run asks. */
  function termInMonth_(s, month){
    if(!s || !s.StudentID) return null;
    const mm=ym(month||todayLocal().slice(0,7));
    return termsOf_(s.StudentID).find(t => {
      const f=ymd(t.From||''), to=ymd(t.To||'');
      return (!f || f.slice(0,7)<=mm) && (!to || to.slice(0,7)>=mm);
    }) || null;
  }
  /* 🔴 "SUMMER" IS A BADGE, NOT A CLASS — decided with the school 2026-10-12.
   *
   * The obvious move is a separate "Summer" class, and it is wrong here: a class in this system
   * decides WHO SEES THE CHILD. `staffCoversClass_` matches a teacher's Department/Classes, so a
   * child moved to a class no teacher covers disappears from the class list, from the daily journal
   * and from the arrival notification — invisible to the very teacher standing next to them.
   *
   * These children sit in Nursery 3 and are looked after by Nursery 3's teachers. The system should
   * say so. What the school actually wanted was to be able to TELL THEM APART, and that is a label
   * on the row plus a separate count on the header — the same shape `paused` and `notStarted`
   * already use. It is also sturdier: the DSPM and annual-summary exclusions key off the TERM, not
   * off a class name anybody can rename. */
  const inSummerTerm_ = (s, onDate) => { const t=termOn_(s, onDate);
    return !!t && String(t.Kind||'SUMMER').toUpperCase()==='SUMMER'; };

  const studentNotStarted_ = (s, onDate) => { const d=ymd((s&&s.EnrollDate)||'');
    if(!d) return false;
    if(ymd(onDate||todayLocal()) >= d) return false;
    return !termOn_(s, onDate);               // a term of its own opens the door early
  };

  /* ===== THE OTHER END OF THE SAME LINE — A CHILD WHO HAS FINISHED =============================
   *
   * Asked 2026-09-21: "ประวัตินักเรียนเพิ่มข้อมูลวันสิ้นสุดการเรียน (นักเรียนครบกำหนดการเรียน ต้องย้ายไป
   * เรียนโรงเรียนใหม่) ให้ Admin ใส่ข้อมูลและเหตุผล ... คล้ายกับของพนักงาน".
   *
   * WHY THIS IS NOT withdrawStudent, WHICH ALREADY EXISTS. That one takes effect the moment it is
   * pressed — it is for a family who leaves. This is the staff EndDate model: a LAST DAY recorded in
   * ADVANCE, while the child is still here and still coming. A nursery knows in March that a child
   * finishes in May; the record should be able to say so in March without removing them in March.
   *
   * THE TEST IS `>`, NOT `>=`, AND FOR THE SAME REASON AS THE STAFF ONE. EndDate is the child's LAST
   * DAY AT SCHOOL. They come in that morning, they are checked in, a teacher writes their journal.
   * They are gone the day AFTER. Getting this backwards would lock a child out of their own last day
   * — the one day that most needs to work properly.
   *
   * WHAT IT DOES NOT DECIDE IS THE BILL. See endedBeforeMonth_.
   */
  /* WHEN THIS SCHOOL STARTED KEEPING TIME — see the long note in staffAttendanceMonth.
   *
   * The configured date wins (an admin who knows the first week was a trial can move it forward).
   * Otherwise it is DERIVED from the earliest clock-in on record, which is both the honest answer
   * and one nobody has to be asked for. Cached per request: it walks the whole check-in history, and
   * requiredDates would otherwise ask for it once per screen.
   */
  let _attSince;
  function attendanceSince_(){
    if(_attSince!==undefined) return _attSince;
    const set=ymd(cfg.AttendanceSince||'');
    if(/^\d{4}-\d{2}-\d{2}$/.test(set)) return (_attSince=set);
    let min='';
    (M.staffAttendanceHistory||[]).forEach(h=>{ const d=ymd(h.Date||''); if(d && (!min || d<min)) min=d; });
    (M.staffAttendanceToday||[]).forEach(a=>{ if(a&&(a.CheckIn||a.CheckOut)){ const d=todayLocal(); if(!min||d<min) min=d; } });
    return (_attSince = min || '');
  }
  /** The same answer, with its workings — so the screen can show WHY and let it be corrected. */
  function attendanceSinceInfo_(){
    const set=ymd(cfg.AttendanceSince||'');
    let derived=''; (M.staffAttendanceHistory||[]).forEach(h=>{ const d=ymd(h.Date||''); if(d && (!derived || d<derived)) derived=d; });
    return { set: /^\d{4}-\d{2}-\d{2}$/.test(set)?set:'', derived, effective: attendanceSince_(),
             rows: (M.staffAttendanceHistory||[]).length };
  }
  /**
   * DOES THIS PERSON OWE THIS WORKING DAY?
   *
   * The school's target is the same for everybody — that is the school's decision — but nobody owes
   * the days either side of their own employment, or the days they were on ลาชั่วคราว.
   *
   * ONE RULE, because it is asked in two places that must agree: the monthly screen's myRequiredDays
   * and the annual review's target. Asked 2026-10-07: "ข้อมูลการมาทำงานให้นับจากวันเริ่มงานด้วย …
   * หากมีคุณครูที่มาหลังจากนั้นให้นับวันเริ่มทำงาน". The annual review was measuring everybody against
   * the SCHOOL's year, so a teacher who joined in June was shown owing January.
   *
   * Note what is NOT here: the date the school began clocking in at all. That is already out of
   * `requiredDates` before this is ever asked (see attendanceSince_), so the two floors compose —
   * whichever is later wins, which is exactly the two-part answer the school asked for.
   */
  const owesDay_ = (s, ds) => staffStarted_(s, ds) && !staffEnded_(s, ds) && !staffPaused_(s, ds) && worksOn_(s, ds);
  const studentEnded_ = (s, onDate) => { const d=ymd((s&&s.EndDate)||'');
    if(!d || ymd(onDate||todayLocal()) <= d) return false;
    /* ...unless they are back on an agreed term. The graduation still stands — EndDate, EndReason
     * and the certificate are untouched — the child is simply here again, for these dates. */
    return !termOn_(s, onDate);
  };
  /** An end date recorded but not reached yet — the child is still here, and the Admin should see it coming. */
  const endScheduled_ = (s, onDate) => { const d=ymd((s&&s.EndDate)||'');
    return !!d && !studentEnded_(s, onDate); };

  /* ===== 🚪 WHEN A FAMILY'S ACCESS CLOSES AFTER THEIR CHILD LEAVES ==============================
   *
   * Asked by the ผอ. 2026-10-19 — "ต้องปิดระบบไม่ให้สามารถเข้าใช้งานได้" — and settled as option B
   * after the trade-off was put to the school: closed, but not on the last day.
   *
   * 🔴 WHY NOT THE LAST DAY. The final month's bill is usually still open when a child leaves, the
   * certificate is issued afterwards, and a family may want the growth and DSPM history they have
   * been adding to for years. Cutting access on the leaving date would lock a family out of a bill
   * THEY STILL OWE — the school would be asking for money through a door it had just shut.
   *
   * So the record stays reachable for a grace period and then closes by itself. Nobody has to
   * remember to do it, which is the only kind of rule that actually gets applied.
   *
   * 🔴 AND IT IS A DATE, NOT A FLAG. Nothing is written when the window expires: the answer is
   * derived from EndDate every time it is asked. A flag would have to be set by something running
   * on a schedule, and a family's access would then depend on whether that job ran.
   *
   * A summer term reopens it, because studentEnded_ already says the child is here again.
   */
  const parentGraceDays_ = () => { const n=parseInt(cfg.ParentAccessGraceDays,10);
    return (isFinite(n) && n>=0) ? n : 30; };
  /** The last day a family may still open a record after their child has left ('' = not ended). */
  const parentAccessUntil_ = (s) => { const d=ymd((s&&s.EndDate)||'');
    if(!d || !studentEnded_(s)) return '';
    return shiftYmd_(d, parentGraceDays_()); };
  /** Has the window closed? Only ever true for a child who has actually left. */
  const parentAccessClosed_ = (s, onDate) => { const until=parentAccessUntil_(s);
    return !!until && ymd(onDate||todayLocal()) > until; };

  /* ---- certificate wording -------------------------------------------------------------------
   * The sample the school gave us on 2026-09-24 reads, top to bottom:
   *     สถานรับเลี้ยงเด็ก อะตอม เนอสเซอรี่        ← head
   *     ขอมอบเกียรติบัตรฉบับนี้ให้ไว้เพื่อแสดงว่า      ← line1
   *     ______________________                  ← the child
   *     ได้เข้าเรียนและผ่านการประเมินจาก...          ← line2
   *     ให้ไว้ ณ วันที่ ๓๑ มีนาคม ๒๕๖๔              ← datePrefix + the date
   *     [signature] ครูผู้อำนวยการ (นายศิลา เส็งพานิช) ← signerTitle / signerName
   *
   * Note the sample says เกียรติบัตร while the menu was asked for as ใบประกาศนียบัตร. They are not
   * the same word — เกียรติบัตร honours attendance, ประกาศนียบัตร certifies completion — which is
   * exactly why this is wording the school sets rather than a string we choose for them.
   *
   * The defaults reproduce the sample's SENTENCES. The two that name this school specifically — the
   * heading and the director's own name — default to blank on purpose: a default that printed one
   * real person's name onto every school's certificate would be worse than an obvious gap, and the
   * settings screen says so rather than leaving them to discover it on a printed sheet. */
  const CERT_TEXT_KEYS = ['CertTitleTH','CertTitleEN','CertHeadTH','CertHeadEN','CertLine1TH','CertLine1EN','CertLine2TH','CertLine2EN',
    'CertDatePrefixTH','CertDatePrefixEN','CertSignerTitleTH','CertSignerTitleEN','CertSignerNameTH','CertSignerNameEN',
    /* 'true' when the uploaded artwork ALREADY carries its own wording — which is the normal case and
     * so the default. The school's own template prints the heading, both sentences, "ให้ไว้ ณ",
     * "ครูผู้อำนวยการ" and the director's name; the app then adds only the child's name, the date and
     * the signature. The first print on 2026-09-25 came out with every line doubled because the app
     * assumed a blank sheet. A school that uploads a genuinely blank frame turns this off. */
    'CertBgHasText'];
  const CERT_TEXT_DEFAULTS = {
    /* A MAIN TITLE ABOVE THE SCHOOL'S NAME. Thai leaves it blank — the school's own design goes
     * straight to the school name — and English sets it, because an international certificate
     * that does not say what it IS reads as a letter. Asked 2026-09-25 with the wording. */
    CertTitleTH:'', CertTitleEN:'CERTIFICATE OF COMPLETION',
    CertHeadTH:'', CertHeadEN:'',                       // blank => fall back to SchoolName
    CertLine1TH:'ขอมอบเกียรติบัตรฉบับนี้ให้ไว้เพื่อแสดงว่า', CertLine1EN:'This is to certify that',
    CertLine2TH:'ได้เข้าเรียนและผ่านการประเมินจาก', CertLine2EN:'has successfully completed the nursery program with wonderful growth and joyful learning.',
    CertDatePrefixTH:'วันที่', CertDatePrefixEN:'Date:',
    CertSignerTitleTH:'ครูผู้อำนวยการ', CertSignerTitleEN:'Director',
    CertSignerNameTH:'', CertSignerNameEN:'', CertBgHasText:'false' };
  /* A VALUE THIS PROJECT ITSELF WROTE, AND HAS TO TAKE BACK.
   *
   * v400 shipped 'ให้ไว้ ณ วันที่' as the date prefix, on the assumption that the uploaded artwork
   * was a blank frame. The school's template already prints "ให้ไว้ ณ", so the first real sheet read
   * "ให้ไว้ ณ ให้ไว้ ณ วันที่ ๒๕ กันยายน พ.ศ. ๒๕๖๙". v401 changed the DEFAULT, which fixed nothing:
   * the admin had opened settings to upload the artwork, the box was pre-filled with that default,
   * and pressing Save stored it. A default only applies where nothing is stored.
   *
   * So the exact string that default used is treated as "never set". Exact match only — a school
   * that deliberately types 'ให้ไว้ ณ วันที่' on a blank frame keeps it, and every other wording is
   * untouched. Read-side: nothing in the sheet is rewritten, so there is nothing to undo. */
  const CERT_LEGACY_ = { CertDatePrefixTH: 'ให้ไว้ ณ วันที่', CertDatePrefixEN: 'Given on' };
  const certTextRead_ = (c) => { const out={};
    CERT_TEXT_KEYS.forEach(k=>{ let v=(c&&c[k]!==undefined&&c[k]!==null)?String(c[k]):'';
      /* ONLY WHEN THE ARTWORK CARRIES THE LEAD-IN. With a blank frame the app writes
       * "ให้ไว้ ณ" itself, so 'ให้ไว้ ณ วันที่' is exactly right there and must survive. */
      if(v!=='' && CERT_LEGACY_[k]===v && String((c&&c.CertBgHasText)||'true')!=='false') v='';
      out[k] = v!=='' ? v : CERT_TEXT_DEFAULTS[k]; });
    // the same three extras handleCertText returns, so one screen reads one shape in both modes
    out.hasBg = !!(c && c.CertBgFileId); out.hasSig = !!(c && c.CertSigFileId); out.hasFont = !!(c && c.CertFontFileId);
    out.schoolName = (c && c.SchoolName) || '';
    return out; };
  /**
   * BILLING IS DECIDED BY THE MONTH, NOT BY THE DAY — decided 2026-09-21: a child finishing on the
   * 15th is billed for that whole month as usual, no proration. The school's own answer, and the
   * safer one: proration would mean a second money formula, and the Admin can already discount a
   * single bill by hand if they choose to.
   *
   * So a child drops off the billing roster only from the month AFTER the one they finished in.
   * Mirrors pausedWholeMonth_ above, which is the same shape of question.
   */
  function endedBeforeMonth_(s, month){ const d=ymd((s&&s.EndDate)||''); if(!d) return false;
    if(d.slice(0,7) >= ym(month||todayLocal())) return false;
    /* 🔴 ...AND THIS IS WHAT PUTS A SUMMER CHILD BACK ON THE BILL. Before terms existed, a past
     * EndDate removed them from the monthly run entirely — which was right for a child who has
     * left and wrong for one who is here this month. The school charges the NORMAL monthly rate
     * for the summer (ผอ., 2026-10-12), so there is one billing path and this is the whole of it. */
    return !termInMonth_(s, month); }

  /**
   * WHOSE HANDWRITING IS THIS — a staff member's NICKNAME, resolved on the server.
   *
   * "แสดงชื่อเล่นของคุณครูที่ประเมิน" (2026-08-25). A name has to come from somewhere: the client's
   * staff directory is an ADMIN cache, empty on a teacher's screen and on a parent's, so a nickname
   * looked up there is a nickname that appears for one role and shows a raw id to everyone else.
   * Resolved here, once, next to the record it belongs to.
   *
   * `fallback` is the full name stored on the row itself (DSPM keeps TeacherName). Rows written
   * before ids were recorded have only that, and a full name is a better answer than "STF-011".
   */
  const staffNickOf_ = (id, fallback) => signedBy_(id, fallback).nick;
  /**
   * ...and whether they still work here.
   *
   * A record keeps the name of whoever wrote it for as long as the record exists, which is longer
   * than some people stay. The school asked (2026-08-25) for a teacher who has left to be marked
   * "(ออกแล้ว)" in red rather than quietly dropped: the assessment was still theirs, and somebody
   * reading it needs to know they cannot go and ask them about it.
   *
   * `left` is true when the staff record says so (INACTIVE, or an EndDate that has passed) AND when
   * the id matches nobody at all — a record whose author is not on the staff list is not somebody
   * you can walk down the corridor to.
   */
  function signedBy_(id, fallback){
    if(!id) return {nick:String(fallback||''), left:false, unknown:!fallback};
    const s=staffById(id);
    if(!s || !s.StaffID) return {nick:String(fallback||id), left:true, unknown:true};
    return {nick:(s.Nickname||s.NameTH||s.Name||String(id)), left:staffEnded_(s), unknown:false};
  }

  // ---- growth records: correcting a measurement -------------------------------------------------
  /** One child's measurements, oldest first — the ORDER growthHistory hands out `idx` against. */
  const growthRowsOf_ = sid => (M.growthRecords||[]).filter(r=>String(r.StudentID)===String(sid))
    .sort((a,b)=>(Number(a.AgeMonth)||0)-(Number(b.AgeMonth)||0));
  /**
   * The row the caller means — by POSITION, checked against what they saw.
   *
   * These rows have no id and Date+StudentID is not unique (น้องเบรฟ has three identical 2026-08-14
   * rows, which is the whole reason this exists). So the position is the handle, and the values the
   * caller was looking at are the proof that the list has not moved under them. If somebody else
   * edited it first, the correction is REFUSED rather than landing on whatever is in that slot now —
   * silently rewriting a different measurement is not an acceptable way to fail on a chart a nurse
   * reads.
   */
  function growthFind_(p){
    const rows=growthRowsOf_(p&&p.studentId);
    const i=Number(p&&p.idx);
    if(!isFinite(i)||i<0||i>=rows.length) fail('NOT_FOUND','ไม่พบบันทึกการเจริญเติบโตรายการนี้');
    const row=rows[i];
    const same=(a,b)=>String(a==null?'':a)===String(b==null?'':b);
    if(p.wasDate!=null && !same(ymd(row.Date),ymd(p.wasDate))) fail('CONFLICT','ข้อมูลถูกแก้ไขไปแล้ว — กรุณาเปิดหน้านี้ใหม่แล้วลองอีกครั้ง');
    if(p.wasWeight!=null && Number(row.Weight||0)!==Number(p.wasWeight)) fail('CONFLICT','ข้อมูลถูกแก้ไขไปแล้ว — กรุณาเปิดหน้านี้ใหม่แล้วลองอีกครั้ง');
    if(p.wasHeight!=null && Number(row.Height||0)!==Number(p.wasHeight)) fail('CONFLICT','ข้อมูลถูกแก้ไขไปแล้ว — กรุณาเปิดหน้านี้ใหม่แล้วลองอีกครั้ง');
    return {row, idx:i, rows};
  }
  /** The teacher who recorded it, a head teacher, or an admin — and nobody else. */
  function growthCanEdit_(p, row){
    const role=String((p&&p.role)||'');
    if(role==='Admin') return;
    if(role==='Observer') fail('READ_ONLY','บัญชีนี้ดูได้อย่างเดียว');
    const me=staffById(p&&p.staffId)||{};
    if(!me.StaffID) fail('NO_PERMISSION','เฉพาะคุณครูหรือแอดมิน');
    if(adminLike_(me) || me.PositionLevel==='Leader' || headTeacher_(me)) return;
    /* A row written before RecordedBy existed belongs to NOBODY. A teacher must not be able to claim
     * an old measurement simply by being the one who opened the screen, so those are for a head
     * teacher or an admin to sort out. */
    const owner=String(row&&row.RecordedBy||'');
    if(!owner) fail('NO_PERMISSION','บันทึกนี้ไม่มีชื่อผู้บันทึก — ให้หัวหน้าครูหรือแอดมินเป็นผู้แก้ไข');
    if(owner!==String(me.StaffID)) fail('NO_PERMISSION','แก้ไขได้เฉพาะบันทึกที่ตนเองเป็นผู้บันทึก');
  }
  /**
   * The child's CURRENT weight/height follow their newest measurement.
   *
   * STUDENTS.Weight/Height are a copy of the last row, and deleting or re-dating a measurement can
   * change which row that is — leaving the profile quoting a figure that is no longer in the history
   * behind it. Recomputed from what is actually there, so the two can never disagree. With no rows
   * left the fields are cleared rather than frozen at a number nothing supports.
   */
  function growthSyncLatest_(s){ if(!s||!s.StudentID) return;
    const rows=(M.growthRecords||[]).filter(r=>String(r.StudentID)===String(s.StudentID))
      .sort((a,b)=>String(ymd(a.Date)).localeCompare(String(ymd(b.Date))));
    const last=rows[rows.length-1];
    if(!last){ s.Weight=''; s.Height=''; s.LastGrowthUpdate=''; return; }
    s.Weight=last.Weight; s.Height=last.Height; s.LastGrowthUpdate=ymd(last.Date);
  }
  const activeStudents = () => M.students.filter(s=>!INACTIVE[s.Status] && !studentPaused_(s) && !studentNotStarted_(s) && !studentEnded_(s));

  // ---- payment-slip helpers (multiple slips per bill/OT/prepay + partial payments) ----
  const paySlips_ = () => (M.paymentSlips = M.paymentSlips || []);
  // A monthly bill covers TUITION ONLY now. Extra charges (STUDENT_CHARGES) and late-pickup OT are each
  // their own payable item (parent can tick/pay them individually) — so they are NOT folded into the bill.
  function billDue_(b){ return Number(b.Amount||0); }
  function chargeOpen_(c){ const st=String(c.Status||'UNPAID').toUpperCase(); return st!=='PAID'&&st!=='CANCELLED'; }
  function slipTarget_(kind, refId){
    /* 💰 WHAT IS OWED IS AFTER THE SCHOOL'S DISCOUNT (2026-12-15). The parent's screen (payments /
     * studentCharges) has always taken this month's discount off — discountAlloc_ — so a family with a
     * ฿500 discount on a ฿6,500 bill was asked for ฿6,000 and paid ฿6,000. This, the figure a slip is
     * settled against, still said ฿6,500: the bill stayed PARTIAL for ever and the finance list showed
     * the family ฿500 short (STD-076 Dec, STD-070 Nov). One figure now, the same one the family saw.
     * src/PaySlips.gs paySlipTarget_ says the same thing for the routes that settle slips. */
    if(kind==='bill'){ const b=M.payments.find(x=>x.BillingID===refId); return b?{obj:b, due:Math.max(0, billDue_(b)-discountAlloc_(b.StudentID,b.Month).bill), studentId:b.StudentID}:null; }
    if(kind==='ot'){ const o=M.otDaily.find(x=>x.OTID===refId); return o?{obj:o, due:Number(o.Amount||0), studentId:o.StudentID}:null; }
    if(kind==='charge'){ const c=M.studentCharges.find(x=>x.ChargeID===refId); if(!c) return null; const a=Number(c.Amount||0);
      return {obj:c, due:a>0?Math.max(0, a-Number(discountAlloc_(c.StudentID,c.Month).byCharge[c.ChargeID]||0)):a, studentId:c.StudentID}; }
    if(kind==='prepay'){ const pp=M.prepayments.find(x=>x.PrepayID===refId); return pp?{obj:pp, due:Number(pp.Amount||0), studentId:pp.StudentID}:null; }
    return null; }
  function sumSlips_(kind, refId, statuses){ return paySlips_().filter(s=>s.RefKind===kind&&s.RefID===refId&&statuses.indexOf(s.Status)>=0).reduce((a,s)=>a+Number(s.Amount||0),0); }
  // append a slip (mock stores the dataURL directly in Url; GAS routes override to save the image to Drive + run SlipOK)
  function recordSlip_(kind, refId, p){ const tgt=slipTarget_(kind, refId); if(!tgt)fail('NOT_FOUND','ไม่พบรายการ');
    const amt=Number(p.slipAmount||0);
    // cash leaves no slip to read, so the day the parent names IS the payment date. It still waits
    // for the school to confirm the money arrived — see payCombinedCash.
    const method=p.method==='cash'?'cash':'transfer';
    paySlips_().push({ SlipID:'SL-'+Date.now()+'-'+Math.floor(Math.random()*10000), RefKind:kind, RefID:refId, StudentID:tgt.studentId,
      Amount:amt, Url:p.slipData||p.slipName||'', FileId:'', Verified:'', TransRef:'', Receiver:'',
      // what the parent says about when they transferred — kept apart from a bank-verified TransDate
      StatedDate:ymd(p.statedDate||''), StatedTime:String(p.statedTime||'').slice(0,5),
      TransDate:method==='cash'?ymd(p.statedDate||''):'', TransTime:'', Method:method,
      SubmittedDate:stampLocal(), Status:'SUBMITTED', SlipGroup:p.slipGroup||'' });
    const submitted=sumSlips_(kind, refId, ['SUBMITTED','CONFIRMED']); const confirmed=sumSlips_(kind, refId, ['CONFIRMED']);
    tgt.obj.Status='PENDING_VERIFY'; tgt.obj.SlipUrl=p.slipData||p.slipName||''; tgt.obj.SlipAmount=submitted; tgt.obj.PaymentMethod=method; tgt.obj.SubmittedDate=todayLocal();
    logAct(method==='cash'?'payCash':'uploadSlip',refId,(method==='cash'?'เงินสด ':'โอน ')+amt,actorOf(p));
    return { ok:true, due:tgt.due, paidSoFar:submitted, outstanding:Math.max(0,tgt.due-confirmed), amountMatch:submitted>=tgt.due }; }
  /* ===== ใบเสร็จรับเงิน / ใบแจ้งหนี้ (asked 2026-11-03) =========================================
   *
   * จำนวนเงินตัวอักษร — the line that stops "6,900" being read or altered as "8,900". Same output as
   * Excel's BAHTTEXT, which is what a Thai accountant checks it against:
   *   1 หนึ่งบาทถ้วน · 11 สิบเอ็ด · 21 ยี่สิบเอ็ด · 101 หนึ่งร้อยเอ็ด · 1,000,001 หนึ่งล้านเอ็ด · 0.50 ห้าสิบสตางค์
   * "เอ็ด" is a units 1 with anything at all in front of it — including a whole million — and "หนึ่ง"
   * only when it stands alone. Worked in satang (integers) so 0.1 + 0.2 never reaches the words. */
  const TH_DIGIT_=['ศูนย์','หนึ่ง','สอง','สาม','สี่','ห้า','หก','เจ็ด','แปด','เก้า'], TH_PLACE_=['','สิบ','ร้อย','พัน','หมื่น','แสน'];
  function thaiNum_(s){ s=String(s).replace(/^0+/,''); if(!s) return '';
    const hi=s.length>6?s.slice(0,-6):'', lo=s.length>6?s.slice(-6):s;
    let out=hi?thaiNum_(hi)+'ล้าน':'';
    for(let i=0;i<lo.length;i++){ const d=+lo[i], pos=lo.length-1-i; if(!d) continue;
      if(pos===1) out+= d===1?'สิบ':d===2?'ยี่สิบ':TH_DIGIT_[d]+'สิบ';
      else if(pos===0 && d===1 && out!=='') out+='เอ็ด';
      else out+=TH_DIGIT_[d]+TH_PLACE_[pos]; }
    return out; }
  function bahtText_(n){ const c=Math.round(Math.abs(Number(n)||0)*100), baht=Math.floor(c/100), sat=c%100;
    const w=(baht?thaiNum_(baht)+'บาท':(sat?'':'ศูนย์บาท'))+(sat?thaiNum_(sat)+'สตางค์':'ถ้วน');
    return (Number(n)<0?'ลบ':'')+w; }

  /* WHAT GOES IN THE LETTERHEAD. Settings → ข้อมูลบนใบเสร็จ writes these rows; a blank row means "not
   * said". Atom's own answers (given 2026-11-03) are used ONLY while the school IS Atom — the same rule
   * as ONBOARD_ORIGIN_SCHOOL_ in src/Onboarding.gs — so a school copied from Atom and renamed gets a
   * blank letterhead and the setup check asks for its own, instead of printing Atom's address on
   * another school's receipts. A blank row also falls back for Atom, because "Add the missing rows"
   * in the setup check writes every key as '' and must not wipe the letterhead by doing so. */
  const DOC_KEYS=['DocSchoolName','DocAddress1','DocAddress2','DocPhone','DocLineId','DocTaxId','DocTaxNote','DocSignerName','DocSignerTitle'];
  const DOC_ORIGIN_={ DocSchoolName:'อะตอม เนอสเซอรี่ (Atom Nursery)',
    // ผอ. 2026-11-03 (รอบ 2): แขวงลงมาบรรทัดเดียวกับเขต
    DocAddress1:'933/149-150 หมู่บ้านพิมพ์ทอง ซ.ลาดพร้าว 101 แยก 35',
    DocAddress2:'แขวงคลองเจ้าคุณสิงห์ เขตวังทองหลาง กรุงเทพฯ 10310', DocPhone:'02-731-5859, 089-895-5895', DocLineId:'@atomnursery',
    DocTaxId:'', DocTaxNote:'ได้รับการยกเว้นภาษีมูลค่าเพิ่มตามประมวลรัษฎากร',
    DocSignerName:'ศิลา เส็งพานิช', DocSignerTitle:'ผู้รับเงิน / ผู้มีอำนาจลงนาม' };
  /* A SPLIT THIS PROJECT WROTE, AND HAS TO TAKE BACK. v495 broke the address after แขวง; the school
   * then asked for แขวง on the same line as เขต. The settings screen opens pre-filled with whatever
   * prints, so an admin who pressed Save in between stored the OLD split in SCHOOL_CONFIG, where it
   * would outrank the corrected default for ever. That exact pair — and only that pair — is read as
   * "never set". Same pattern as CertDatePrefix in src/Certificate.gs. */
  const DOC_LEGACY_ADDR_=['933/149-150 หมู่บ้านพิมพ์ทอง ซ.ลาดพร้าว 101 แยก 35 แขวงคลองเจ้าคุณสิงห์','เขตวังทองหลาง กรุงเทพฯ 10310'];
  function docInfo_(){ const origin=String(cfg.SchoolName||'').trim()==='Atom Nursery'; const o={};
    DOC_KEYS.forEach(k=>{ const v=cfg[k]; o[k]=(v!=null && String(v).trim()!=='') ? String(v).trim() : (origin?DOC_ORIGIN_[k]:''); });
    if(origin && o.DocAddress1===DOC_LEGACY_ADDR_[0] && o.DocAddress2===DOC_LEGACY_ADDR_[1]){
      o.DocAddress1=DOC_ORIGIN_.DocAddress1; o.DocAddress2=DOC_ORIGIN_.DocAddress2; }
    if(!o.DocSchoolName) o.DocSchoolName=String(cfg.SchoolName||'');
    return o; }

  // after confirm/reject a slip, recompute the target's Status + outstanding
  function recomputeTarget_(kind, refId, paidDate){ const tgt=slipTarget_(kind, refId); if(!tgt)return;
    // รายการที่ยกเลิกแล้ว สลิปไม่มีสิทธิ์เปลี่ยนสถานะมัน — ดูหมายเหตุที่ rejectSlip
    if(String(tgt.obj.Status||'').toUpperCase()==='CANCELLED') return { confirmed:sumSlips_(kind, refId, ['CONFIRMED']), submitted:0, due:tgt.due, outstanding:0 };
    const confirmed=sumSlips_(kind, refId, ['CONFIRMED']); const submitted=sumSlips_(kind, refId, ['SUBMITTED','CONFIRMED']);
    tgt.obj.SlipAmount=submitted;
    if(confirmed>=tgt.due && tgt.due>0){
      // the day the SCHOOL accepted the money = the receipt's issue date (PaidDate is when it moved)
      if(kind==='bill' && String(tgt.obj.Status||'').toUpperCase()!=='PAID') tgt.obj.ReceiptDate=todayLocal();
      tgt.obj.Status='PAID'; tgt.obj.PaidDate=paidDate||tgt.obj.PaidDate||todayLocal(); tgt.obj.VerifiedStatus='CONFIRMED';
      // bill now covers TUITION ONLY — do NOT cascade OT/charges to PAID (each is paid on its own).
      // prepay: do NOT mark the covered months' bills PAID — advance payment covers tuition only. The
      // monthly bills for those months then credit the tuition (see payments handler) and still bill extras.
    } else if(confirmed>0 || submitted>0){ tgt.obj.Status= confirmed>0?'PARTIAL':'PENDING_VERIFY'; }
    else { tgt.obj.Status='UNPAID'; tgt.obj.VerifiedStatus='REJECTED'; }
    return { confirmed, submitted, due:tgt.due, outstanding:Math.max(0,tgt.due-confirmed) }; }

  // latest assessment per item for a student
  function latestByItem(sid){ const map={}; M.assessments.filter(a=>a.StudentID===sid).forEach(a=>{ if(!map[a.ItemNo]||a.Date>=map[a.ItemNo].Date)map[a.ItemNo]=a; }); return map; }
  function summarize(sid){ const s=studentById(sid)||{}; const latest=latestByItem(sid);
    const dom={GM:{pass:0,fail:0},FM:{pass:0,fail:0},RL:{pass:0,fail:0},EL:{pass:0,fail:0},PS:{pass:0,fail:0}}; let tp=0,tf=0;
    Object.values(latest).forEach(r=>{ if(r.Result!=='ผ่าน'&&r.Result!=='ไม่ผ่าน')return;   // 'ยังไม่เข้าโรงเรียน' etc. not counted as pass/fail
      if(dom[r.Skill])dom[r.Skill][r.Result==='ผ่าน'?'pass':'fail']++; r.Result==='ผ่าน'?tp++:tf++; });
    return {studentId:sid,name:s?s.NameTH:sid,nameEN:s?s.NameEN:sid,ageMonth:s?ageMonths(s.DOB):0,byDomain:dom,totalPass:tp,totalFail:tf}; }

  // ---- activity log (who did what) ----
  // append a row to the full activity trail. `by` = {role,id,name} of the actor (best-effort from payload).
  function logAct(action, target, detail, by){ by=by||{};
    M.activityLog.push({ LogID:nextSeqId_(M.activityLog,'LogID','LOG',0), Timestamp:stampLocal(),
      UserRole:by.role||'', UserID:by.id||'', UserName:by.name||'', Action:action, Target:target||'', Detail:detail||'' });
  }
  // mock Drive helpers — in GAS these create real folders/files and return getUrl().
  // per-student folder named after the child under StudentFolderRoot (holds all their docs/photos/assessments).
  function studentFolderUrl(st){ const root=cfg.StudentFolderRoot||'AtomNursery_Students'; const name=(st.NameTH||st.NameEN||st.StudentID||'student').trim();
    return 'drive://'+root+'/'+name.replace(/\s+/g,'_'); }
  // registration ID photo stored in the "New Register Photo" folder (login security)
  function registerPhotoUrl(pid){ const root=cfg.RegisterPhotoFolderName||'New Register Photo'; return 'drive://'+root+'/'+pid+'.jpg'; }

  // resolve the actor from a payload's common id fields (for logging)
  function actorOf(p){ p=p||{};
    // who DID this, for the activity log. A staff row that has since been deleted must still
    // produce a log line naming the id — losing the whole entry would be worse than losing the name.
    if(p.staffId){ const s=staffById(p.staffId)||{}; return {role:s.Role||'Staff',id:p.staffId,name:s.NameTH||p.staffId}; }
    if(p.adminId){ const s=staffById(p.adminId)||{}; return {role:'Admin',id:p.adminId,name:s.NameTH||p.adminId}; }
    if(p.parentId||p.uid){ const pa=M.parents.find(x=>x.ParentID===p.parentId)||{}; return {role:'Parent',id:p.parentId||p.uid,name:pa.NameTH||p.parentId||'ผู้ปกครอง'}; }
    return {role:'',id:'',name:''}; }

  /* ---- 📝 ใบสมัครออนไลน์ — helpers (handlers: applyInfo … approveApplication) ----------------------
   * THE WORDS A FAMILY AGREES TO LIVE HERE, ON THE SERVER, not in the screen. The screen shows what
   * applyInfo_ returns and sends back the version it showed; submitApplication refuses a version that
   * is no longer current. So the version stored in CONSENTS always names the text the person read —
   * and if the school changes the retention period or the contact, the version changes by itself
   * (it is a hash of the filled-in text), with nobody having to remember to bump a number.
   * Text = the school's own form "ใบสมัครฝากดูแลเด็กก่อนเข้าเรียน 2569", section 7 (TH prevails). */
  const APP_OPEN_ = { SUBMITTED:1, VISIT:1 };
  const APP_ITEMS_ = ['health','daily','photoJournal','photoPublic'];   // ข้อ 7.3 ข้อ 1–4, in order
  const APP_CONSENT_ = {
    th: { truth: 'ข้าพเจ้าขอรับรองว่า ข้อมูลข้างต้นเป็นความจริงทุกประการ',
      pdpa: [
        'ข้าพเจ้า (บิดา/มารดา/ผู้ปกครอง) ยินยอมให้ อะตอมเนอสเซอรี่ (Atom Nursery) เก็บรวบรวม ใช้ และเปิดเผยข้อมูลส่วนบุคคลของเด็กและผู้ปกครองที่ได้ให้ไว้ในใบสมัครฉบับนี้ เพื่อวัตถุประสงค์ดังต่อไปนี้',
        '• เพื่อใช้ในการดูแล พัฒนา และจัดกิจกรรมสำหรับเด็ก',
        '• เพื่อใช้ในการจัดทำเอกสารทางการศึกษา และการบริหารจัดการภายใน',
        '• เพื่อใช้ในการติดต่อสื่อสารกับผู้ปกครองเกี่ยวกับเด็ก',
        '• เพื่อใช้ในการดูแลด้านสุขภาพ ความปลอดภัย และเหตุฉุกเฉินของเด็ก',
        'ทั้งนี้ ข้อมูลจะถูกเก็บรักษาอย่างปลอดภัย และจะไม่เปิดเผยแก่บุคคลภายนอกโดยไม่ได้รับความยินยอม ยกเว้นกรณีที่กฎหมายกำหนด ข้าพเจ้ารับทราบสิทธิของเจ้าของข้อมูลตามกฎหมาย PDPA และสามารถเพิกถอนความยินยอมได้โดยแจ้งเป็นลายลักษณ์อักษรต่อสถานรับเลี้ยงเด็ก',
        'การแจ้งเพิ่มเติมตามพระราชบัญญัติคุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562',
        '1. อะตอมเนอสเซอรี่เป็นผู้ควบคุมข้อมูลส่วนบุคคล และใช้ระบบบริหารจัดการโรงเรียนซึ่งผู้ให้บริการระบบ (Orvia) ดูแลตามคำสั่งของโรงเรียนเท่านั้น ผู้ให้บริการระบบไม่ใช่เจ้าของข้อมูล',
        '2. ข้อมูลถูกจัดเก็บบนเซิร์ฟเวอร์ที่ประเทศสิงคโปร์ และระบบใช้บริการของ Google และ LINE ซึ่งเป็นผู้ให้บริการต่างประเทศ (การส่งข้อมูลไปต่างประเทศตามมาตรา 28)',
        '3. ผู้ปกครองเห็นเฉพาะข้อมูลบุตรของตน ครูเห็นเฉพาะเด็กในชั้นที่รับผิดชอบ และโรงเรียนไม่ขายหรือเปิดเผยข้อมูลแก่บุคคลภายนอกเพื่อการโฆษณา',
        '4. โรงเรียนเก็บข้อมูลไว้ {years} ปี นับแต่วันที่เด็กออกจากโรงเรียน แล้วลบอย่างถาวร (เอกสารทางการเงินเก็บตามที่กฎหมายภาษีกำหนด)',
        '5. ท่านมีสิทธิขอดู ขอสำเนา ขอแก้ไข ขอลบ ขอให้ระงับการใช้ คัดค้าน ถอนความยินยอม และร้องเรียนต่อสำนักงานคณะกรรมการคุ้มครองข้อมูลส่วนบุคคล โดยติดต่อ {contact} โรงเรียนจะตอบภายใน 30 วัน'],
      itemsIntro: 'ท่านเลือกไม่ยินยอมข้อใดก็ได้ โดยบุตรของท่านยังเข้ารับบริการได้ตามปกติ ข้อที่ไม่ยินยอมจะไม่ถูกบันทึกหรือใช้',
      items: {
        health: 'ข้อมูลสุขภาพ (อาการแพ้ ประวัติการเจ็บป่วย/โรคประจำตัว หมู่โลหิต ประวัติวัคซีน) เพื่อดูแลบุตรและช่วยเหลือได้ทันทีเมื่อเกิดเหตุฉุกเฉิน',
        healthNo: 'หากไม่ยินยอม โรงเรียนจะไม่มีบันทึกอาการแพ้ของบุตร และไม่สามารถแจ้งข้อมูลแก่โรงพยาบาลได้ทันทีเมื่อเกิดเหตุ',
        daily: 'บันทึกสุขภาพประจำวัน น้ำหนัก/ส่วนสูง ผลประเมินพัฒนาการ (DSPM) และรายงานเมื่อเกิดอุบัติเหตุ',
        photoJournal: 'รูปถ่ายบุตรในบันทึกประจำวัน ซึ่งเห็นได้เฉพาะผู้ปกครองของเด็กคนนั้น',
        photoPublic: 'รูปถ่ายบุตรในกิจกรรม เพื่อการประชาสัมพันธ์ของโรงเรียน' },
      withdraw: 'ข้าพเจ้าทราบว่าสามารถถอนความยินยอมได้ทุกเมื่อโดยแจ้งโรงเรียน และการถอนความยินยอมไม่กระทบการประมวลผลที่ได้ทำไปแล้วก่อนหน้า',
      final: 'ข้าพเจ้าได้อ่านและเข้าใจข้อความข้างต้นแล้ว และยินยอมให้ดำเนินการตามรายละเอียดดังกล่าว รวมทั้งตามที่ได้เลือกไว้ในข้อ 1–4 ข้างต้น' },
    en: { truth: 'I certify that the information given above is true and correct in every respect.',
      pdpa: [
        'I (father / mother / guardian) consent to Atom Nursery collecting, using and disclosing the personal data of the child and of the parents given in this application, for the following purposes:',
        '• To care for the child, support their development and organise activities',
        '• To prepare educational records and for internal administration',
        '• To communicate with parents about the child',
        '• To look after the child’s health and safety, and in emergencies',
        'The data will be kept securely and will not be disclosed to outside parties without consent, except where the law requires it. I acknowledge my rights as a data subject under the PDPA, and that I may withdraw my consent by notifying the nursery in writing.',
        'Further notice under the Personal Data Protection Act B.E. 2562 (2019)',
        '1. Atom Nursery is the data controller. It uses a school-management system whose provider (Orvia) handles the data only on the school’s instructions; the system provider does not own the data.',
        '2. The data is stored on servers in Singapore, and the system uses services from Google and LINE, which are overseas providers (transfer abroad under Section 28).',
        '3. Parents see only their own child’s data, teachers see only the children in the classes they are responsible for, and the school does not sell or disclose data to outside parties for advertising.',
        '4. The school keeps the data for {years} years after the child leaves, then deletes it permanently (financial records are kept for as long as tax law requires).',
        '5. You have the right to access, obtain a copy of, correct and delete your data, to restrict or object to its use, to withdraw consent, and to complain to the Office of the Personal Data Protection Committee, by contacting {contact}. The school will respond within 30 days.'],
      itemsIntro: 'You may decline any item and your child will still receive the service as normal. An item you decline will not be recorded or used.',
      items: {
        health: 'Health data (allergies, history of illness / chronic conditions, blood group, vaccination history), to care for your child and help immediately in an emergency',
        healthNo: 'If you decline, the school will have no record of your child’s allergies and cannot give this information to a hospital straight away in an emergency.',
        daily: 'Daily health records, weight / height, developmental assessment results (DSPM) and accident reports',
        photoJournal: 'Photos of your child in the daily journal, visible only to that child’s parents',
        photoPublic: 'Photos of your child at activities, for the school’s publicity' },
      withdraw: 'I understand that I may withdraw consent at any time by notifying the school, and that withdrawing does not affect processing carried out before then.',
      final: 'I have read and understood the above and consent to the processing described, including the choices I have made in items 1–4 above.' }
  };
  // FNV-1a — a short stable fingerprint of the exact words, so the version follows the text
  const fnv32_ = s => { let h=0x811c9dc5; for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,0x01000193)>>>0; } return ('0000000'+h.toString(16)).slice(-8); };
  /* THE TWO BLANKS, ANSWERED FOR ATOM (ผอ. 2026-11-09): "use the number we discussed" = 5 years
   * (proposed in docs/pdpa/03_CONSENT_PARENTS.md 1.3), and "contact the school — its phone and the
   * director's name". The contact is BUILT from the receipt letterhead (docInfo_) and the certificate's
   * signer title rather than typed again, so a new phone number on the receipt is the new number here
   * too. Like DOC_ORIGIN_, these apply only while the school IS Atom: a school copied from Atom gets
   * blanks, and blanks keep applications closed. A value saved in Settings always wins. */
  function applyDefaults_(){ const origin=String(cfg.SchoolName||'').trim()==='Atom Nursery';
    const d=docInfo_(); const title=String(cfg.CertSignerTitleTH||'ครูผู้อำนวยการ').trim();
    const contact=(d.DocSignerName&&d.DocPhone) ? (d.DocSchoolName+' — '+title+' ('+d.DocSignerName+') โทร '+d.DocPhone) : '';
    return { years: origin?'5':'', contact }; }
  function applyInfo_(){ const dflt=applyDefaults_();
    const own=k=>String(cfg[k]==null?'':cfg[k]).trim();
    const years=own('ApplyRetentionYears')||dflt.years;
    const contact=own('ApplyPdpaContact')||dflt.contact;
    const missing=[]; if(!(Number(years)>0)) missing.push('ApplyRetentionYears'); if(!contact) missing.push('ApplyPdpaContact');
    const fill=t=>JSON.parse(JSON.stringify(t).split('{years}').join(years.replace(/"/g,'')).split('{contact}').join(contact.replace(/["\\]/g,'')));
    const text={th:fill(APP_CONSENT_.th), en:fill(APP_CONSENT_.en)};
    return { open:!missing.length, missing, years, contact, items:APP_ITEMS_.slice(),
      version:'APP2569-'+fnv32_(JSON.stringify(text)), text }; }
  // the Thai national ID check digit (mod 11) — catches a mistyped digit while the family is still there
  const thaiIdOk_ = d => { d=_dig(d); if(d.length!==13) return false; let s=0;
    for(let i=0;i<12;i++) s+=(+d[i])*(13-i); return ((11-(s%11))%10)===+d[12]; };
  const appData_ = a => { try { const o=typeof a.Data==='string'?JSON.parse(a.Data||'{}'):(a.Data||{}); return o&&typeof o==='object'?o:{}; } catch(e){ return {}; } };
  // what the screen sent, reduced to known sections — and the health answers dropped when item 1 is
  // declined, weight/height when item 2 is: "ข้อที่ไม่ยินยอมจะไม่ถูกบันทึก" (7.3) is enforced here
  function appCleanData_(raw, cs){ const d=(raw&&typeof raw==='object')?raw:{}; const out={};
    ['child','father','mother','regAddress','pickups','health','docs','wish','insurance'].forEach(k=>{ if(d[k]!==undefined) out[k]=d[k]; });
    // 🛡️ the family's own insurance, cleaned like every other write of it (atomPrivateIns_)
    if(out.insurance!==undefined){ const r=atomPrivateInsClean_(out.insurance,'',''); if(!r.ok) fail('BAD_INPUT', r.msg);
      if(r.ins.has) out.insurance={has:r.ins.has, list:r.ins.list}; else delete out.insurance; }
    out.child=Object.assign({},out.child||{}); out.health=Object.assign({},out.health||{});
    if(cs.health!==true){ ['blood','rh','infect','infectNote','allergyHas','allergy','chronicHas','chronic','medication'].forEach(k=>{ delete out.health[k]; }); }
    if(cs.daily!==true){ delete out.child.weight; delete out.child.height; }
    if(!Array.isArray(out.pickups)) out.pickups=[]; out.pickups=out.pickups.slice(0,4);
    return out; }
  const appAddr_ = ad => { ad=ad||{}; return [ad.no&&('เลขที่ '+ad.no), ad.village, ad.soi&&('ซ.'+ad.soi), ad.road&&('ถ.'+ad.road),
    ad.subdistrict, ad.district, ad.province, ad.postcode].filter(x=>x&&String(x).trim()).join(' '); };
  const appMedical_ = h => [h.infect&&('โรคติดเชื้อ: '+h.infect), h.chronic&&('โรคประจำตัว: '+h.chronic), h.medication&&('ยาประจำ: '+h.medication)]
    .filter(Boolean).join(' · ');
  function appById_(id){ const a=(M.applications||[]).find(x=>String(x.AppID)===String(id||'')); if(!a) fail('NOT_FOUND','ไม่พบใบสมัคร'); return a; }
  // a family may only ever open its OWN application: the session's parentId, or the LINE id that applied
  function appOwned_(p){ const a=appById_(p.appId); const pid=String(p.parentId||''), uid=String(p.uid||'');
    if(!((pid&&String(a.ParentID)===pid)||(uid&&String(a.UserUID)===uid))) fail('NO_ACCESS','ไม่มีสิทธิ์เข้าถึงใบสมัครนี้'); return a; }
  // one shape for both audiences; the internal note exists only in the admin's
  function appView_(a, admin){ const v={appId:a.AppID, status:a.Status, childName:a.ChildName, childNameEN:a.ChildNameEN,
      nick:a.Nickname, nickEN:a.NicknameEN, gender:a.Gender, dob:ymd(a.DOB), ageMonth:ageMonths(ymd(a.DOB)),
      submittedAt:a.SubmittedAt, visitAt:a.VisitAt||'', visitNote:a.VisitNote||'', decidedAt:a.DecidedAt||'',
      parentMessage:(a.Status==='REJECTED'||a.Status==='ACCEPTED')?(a.ParentMessage||''):'',
      studentId:a.StudentID||'', className:a.ClassName||'', startDate:ymd(a.StartDate), lang:a.Lang||'th',
      docsStatus:a.DocsStatus||'PENDING', docCount:appDocsOf_(a.AppID).filter(d=>d.DocType!=='signature').length};
    if(admin){ Object.assign(v,{parentId:a.ParentID, idType:a.IdType, nationalId:a.NationalID||'', passport:a.Passport||'',
      internalNote:a.InternalNote||'', decidedBy:a.DecidedBy||'', plan:a.Plan||'', consentVersion:a.ConsentVersion||'', signName:a.SignName||''}); }
    return v; }

  /* ---- 🔗 รับเข้าโดยผูกกับนักเรียนที่มีอยู่ (2026-11-24, น้องกอบบุญ APP-0001) ---------------------------
   * The office sometimes types the child in BEFORE the family's application arrives. Approving would
   * then be refused (addStudentByAdmin's duplicate guard) and declining would tell the family "not
   * accepted". This is the third answer: the application is tied to THAT child.
   *   · only the child the duplicate guard itself finds (same National ID, or same name + birthday) —
   *     the screen cannot point an application at somebody else's child
   *   · 🔴 only EMPTY fields are filled: what the office typed wins, and Class / EnrollDate / Plan are
   *     never touched — 💰 no start date is chosen here, so nothing is billed that was not already
   *   · pick-up people are added, not replaced · the family's LINE id is linked · consents and papers
   *     follow the child (Apply.gs moves the files) · a withdrawn child is refused */
  const appExisting_ = a => dupStudent_({NationalID:a.NationalID||'', NameTH:a.ChildName, DOB:ymd(a.DOB)}) || null;
  const appStudentFields_ = (a, d) => { const ch=d.child||{}, h=d.health||{};
    const consent=k=>(M.consents||[]).some(c=>String(c.AppID)===String(a.AppID)&&c.Item===k&&c.Value==='YES');
    const st={NationalID:a.NationalID||'', NameTH:a.ChildName, NameEN:a.ChildNameEN, Nickname:a.Nickname, NicknameEN:a.NicknameEN,
      Gender:a.Gender, DOB:ymd(a.DOB), Photo:a.Photo||'', Race:ch.race||'', Nationality:ch.nationality||'', Religion:ch.religion||'',
      Address:appAddr_(ch.address)};
    if(consent('health')){ st.BloodType=h.blood||''; st.Allergy=h.allergy||'-'; st.MedicalHistory=appMedical_(h)||'-'; }
    // 🛡️ the family's own insurance, as they gave it on the form ('ไม่มี' is kept too — it is an answer)
    if(d.insurance&&d.insurance.has){ const r=atomPrivateInsClean_(d.insurance,'application',stampLocal()); if(r.ok&&r.value) st.PrivateInsurance=r.value; }
    return st; };
  const appPickups_ = d => (d.pickups||[]).filter(x=>x&&String(x.name||'').trim())
    .map(x=>({Name:String(x.name).trim(), Phone:String(x.phone||'').trim(), Relation:String(x.relation||'').trim()}));
  function appTieFamily_(a, s){ const sid=String(s.StudentID);
    if(!String(s.ParentID||'').trim()) s.ParentID=a.ParentID;
    const uids={}; [a.UserUID, ((M.parents||[]).find(x=>String(x.ParentID)===String(a.ParentID))||{}).LineUID]
      .forEach(u=>{ u=String(u||'').trim(); if(u) uids[u]=1; });
    Object.keys(uids).forEach(u=>{ if(!(M.userLinks||[]).some(l=>String(l.UserUID)===u&&String(l.StudentID)===sid))
      M.userLinks.push({UserUID:u, StudentID:sid, VerifiedBy:'application', Date:todayLocal()}); });
    (M.consents||[]).forEach(c=>{ if(String(c.AppID)===String(a.AppID)) c.StudentID=sid; });
    (M.applicationDocs||[]).forEach(x=>{ if(String(x.AppID)===String(a.AppID)) x.StudentID=sid; }); }
  function attachApplication_(a, p){
    const s=appExisting_(a);
    if(!s || String(s.StudentID)!==String(p.attachTo)) fail('BAD_INPUT','นักเรียนที่เลือกไม่ตรงกับใบสมัครนี้ (เลขบัตรประชาชน หรือชื่อ + วันเกิด)');
    if(String(s.Status||'').toUpperCase()==='WITHDRAWN') fail('BAD_STATE','นักเรียนคนนี้ลาออกแล้ว — ผูกใบสมัครไม่ได้');
    const d=appData_(a), st=appStudentFields_(a,d), filled=[];
    Object.keys(st).forEach(k=>{ const v=st[k]; if(v===''||v==null) return;
      if(String(s[k]==null?'':s[k]).trim()==='' ){ s[k]=v; filled.push(k); } });
    const sid=String(s.StudentID); let addedPick=0;
    appPickups_(d).forEach(pp=>{ if((M.pickupPersons||[]).some(x=>String(x.StudentID)===sid&&_nm(x.Name)===_nm(pp.Name))) return;
      M.pickupPersons.push(Object.assign({StudentID:sid},pp)); addedPick++; });
    appTieFamily_(a,s);
    a.Status='ACCEPTED'; a.StudentID=sid; a.ClassName=s.Class||''; a.StartDate=ymd(s.EnrollDate); a.Plan=s.Plan||'';
    a.ParentMessage=String(p.parentMessage||'').trim();
    a.DecidedBy=String(p.adminId||p.staffId||''); a.DecidedAt=stampLocal(); a.UpdatedAt=a.DecidedAt;
    logAct('approveApplication',a.AppID,a.ChildName+' → ผูกกับ '+sid+' (มีอยู่แล้ว) · เติม '+(filled.join(',')||'-')+' · ผู้รับแทน +'+addedPick,actorOf(p));
    return Object.assign(appView_(a,true),{studentId:sid, attached:true, filled, addedPickups:addedPick}); }

  /* ---- 📎 ระยะ 2 — เอกสารแนบของใบสมัคร (ผอ. 2026-11-09: รูป + PDF · รับเข้าแล้วย้ายเข้าโฟลเดอร์นักเรียน ·
   * ไม่รับ/ยกเลิก → ลบหลัง 90 วัน) ------------------------------------------------------------------
   * ID cards, house registrations and birth certificates are the most sensitive files this school will
   * ever hold. The RULES live here; the BYTES do not. On Apps Script src/Apply.gs writes the file to a
   * PRIVATE Drive folder (never a public link — unlike every photo in this app) and passes only its id;
   * in the browser demo the bytes ride in the row as `Data`. Who may touch a file is decided ONCE, in
   * appDocAccess_: the family that owns the application, or the admin — never a teacher.
   * `__role` is stamped by the server from the SESSION (applyIdentity_), so it cannot be claimed. */
  const APP_DOC_TYPES_ = { birth:1, parentId:1, vaccine:1, house:1, photos:1, other:1, signature:1 };
  const APP_DOC_MIME_ = { 'image/jpeg':1, 'image/png':1, 'image/webp':1, 'application/pdf':1 };
  const APP_DOC_MAX_BYTES_ = 5*1024*1024;          // ผอ.: PDF ไม่เกิน 5 MB (photos are shrunk on the phone first)
  const APP_DOC_MAX_PER_APP_ = 30;
  const appDocRetentionDays_ = () => { const n=Number(cfg.ApplyDocRetentionDays); return n>0?n:90; };
  // who is asking about this application's files: 'admin' | 'owner' — anybody else is refused
  function appDocAccess_(p, a){ const role=String(p.__role||'');
    if(role==='Admin'||role==='Observer') return 'admin';
    if(role && role!=='Parent') fail('NO_PERMISSION','เอกสารใบสมัครเห็นได้เฉพาะผู้ปกครองเจ้าของใบสมัครและแอดมิน');
    appOwned_(Object.assign({},p,{appId:a.AppID})); return 'owner'; }
  const appDocView_ = d => ({ docId:d.DocID, appId:d.AppID, studentId:d.StudentID||'', type:d.DocType, name:d.FileName,
    mime:d.Mime, size:Number(d.Size)||0, by:d.UploadedBy, at:d.UploadedAt });
  const appDocsOf_ = id => (M.applicationDocs||[]).filter(d=>String(d.AppID)===String(id) && d.Status!=='DELETED');

  /* ---- 🔒 ระยะ 3 — ความยินยอมข้อ 7.3 ใช้ได้จริง (ผอ. 2026-11-09) ------------------------------------------
   * One answer per child per item: the LAST row in CONSENTS for that StudentID and item. Rows are only
   * ever appended (the application's own answers, then any change the office records), so the history
   * of who said what and when is never overwritten. NO ROW = the school's paper form, signed before the
   * app existed = allowed — the ผอ.'s decision for every child already enrolled. What each NO does:
   *   photoJournal (3)  → the journal refuses that child's pictures (submitJournal here, Journal.gs live)
   *   photoPublic  (4)  → a 📵 badge on the class list and the roster
   *   health (1) / daily (2) → a badge only; the screens stay open (the teacher talks to the family first) */
  const CONSENT_ITEMS_ = ['health','daily','photoJournal','photoPublic'];
  function consentOf_(sid){ const o={}; CONSENT_ITEMS_.forEach(k=>{ o[k]=''; });
    (M.consents||[]).forEach(c=>{ if(String(c.StudentID)===String(sid) && o.hasOwnProperty(c.Item)) o[c.Item]=String(c.Value||''); });
    return o; }
  const consentNo_ = sid => { if(!(M.consents||[]).length) return []; const o=consentOf_(sid); return CONSENT_ITEMS_.filter(k=>o[k]==='NO'); };
  const isPhotoData_ = v => String(v==null?'':v).indexOf('data:image/')===0;

  const H = {
    getConfig: () => cfg,
    // full activity log, newest first (Admin)
    activityLog: p => M.activityLog.slice().sort((a,b)=>b.Timestamp.localeCompare(a.Timestamp)).slice(0,(p&&p.limit)||200),

    // ---------- Parent ----------
    // A paused child is STILL returned — the family keeps their record, the menu, the bills and their
    // own details. The flags let the screen drop only the drop-off/pick-up buttons, which would have
    // nothing to record.
    /**
     * The caller's children. Carries TODAY'S LEAVE for each of them.
     *
     * A parent with two children could have one away and one at school, and the away child's
     * drop-off / pick-up buttons stayed live: the server refused the tap (ON_LEAVE), but only after
     * it had been made. The leave is the record of that child's day, and the card should say so
     * instead of offering a button that cannot work — the same rule the teacher's class list uses.
     */
    parentChildren: p => visibleStudents(p).map(s=>Object.assign({ageMonth:ageMonths(s.DOB),
      paused:studentPaused_(s), pauseFrom:ymd(s.PauseFrom||''), pauseTo:ymd(s.PauseTo||''), pauseReason:s.PauseReason||'',
      // 🎁 this month's tuition is waived: the fact only — the reason and the note stay with the admin
      tuitionWaived:!prepayInfo_(s.StudentID, todayLocal().slice(0,7)) && !!billWaivedOn_(s.StudentID, todayLocal().slice(0,7))
        && !(M.payments||[]).some(b=>String(b.StudentID)===String(s.StudentID) && ym(b.Month)===todayLocal().slice(0,7)),
      // ...and a child whose first day has not come yet: the card says the DATE instead of offering a
      // drop-off button the server would refuse (see assertStudentDayOpen_)
      notStarted:studentNotStarted_(s), startDate:ymd(s.EnrollDate||''),
      // ...and the last day, once the school has set one: the family sees it coming rather than
      // finding the buttons gone one morning with nothing saying why.
      /* 🔴 ...AND WHAT THE FAMILY IS TOLD AFTERWARDS (ผอ., 2026-10-19). The flag existed and no
       * screen read it, so a child past their last day — off every class list, with no teacher
       * writing their journal — still had two live check-in buttons on their family's home screen.
       * `accessUntil` is here so the card can count the window down instead of the door simply
       * shutting one morning. */
      ended:studentEnded_(s), endScheduled:endScheduled_(s), endDate:ymd(s.EndDate||''),
      endReason:s.EndReason||'', accessUntil:parentAccessUntil_(s),
      // ...and a child whose standing arrangement is to be away today. Same reason as the two above:
      // the card says so rather than offering a button the server would only refuse.
      dayOff:studentOffDay_(s), offDays:offDaysLabel_(s), offDaysEN:offDaysLabel_(s,true),
      offDaysRaw:offDays_(s).join(',')},
      studentLeaveToday_(s.StudentID), s)),
    /**
     * THE WHOLE PARENT HOME SCREEN, IN ONE REQUEST.
     *
     * Asked for 2026-08-26 after a parent — who evidently writes software — told the school we were
     * making far too many calls for what they were being shown. They were right.
     *
     * Apps Script runs ONE execution at a time per user, so requests do not overlap, they QUEUE: the
     * count of round trips IS the wait. The home screen cost five of them, and it could not be fixed
     * on the client, because each batch depended on the answer to the one before:
     *
     *   1. parentChildren                      ← everything else needs the child ids
     *   2. journal · announcements · calendar · familyProfile · plans · schoolDay · parentDue
     *      · per-child check-in history · per-child leaves
     *   3. per-child insuranceStatus           ← needed the ids, so it could not join #2
     *   4. openSurveys                         ← issued after #3's await, so its own tick
     *   5. PREFETCH re-asking for several of the same things
     *
     * All of it is one pass over data this server has already hydrated. The client asks once.
     *
     * Every field is produced by the SAME handler the screen used before — this composes them, it
     * does not reimplement them, so the home screen and the screens it links to cannot drift apart.
     * A section that throws must not take the whole home down with it: each is guarded, and anything
     * that fails comes back null exactly as the client's own .catch() used to make it.
     */
    /**
     * THE HALF A PARENT CAME FOR.
     *
     * A parent opens this app in the morning to tap ส่งเข้าเรียน, and everything else on the screen —
     * the journal, the calendar, announcements, what is owed, insurance, surveys — is reading, done
     * after. But all of it was assembled in the SAME execution as the two buttons, so the buttons
     * waited for the reading. Apps Script runs one execution at a time per user, so that wait is not
     * shared with anything; it is just a wait. Asked for 10/09/26 off the 07–09/09 report.
     *
     * DELIBERATELY A SUBSET OF parentHome'S OWN SHAPE, field for field, so the screen renders it
     * with no second code path — the missing halves are the ones it already guards with `||[]`. The
     * full payload arrives a moment later and repaints over it. Two executions instead of one, on
     * purpose: the first is short and it is the one somebody is standing at the gate waiting for.
     *
     * `checkins` carries only TODAY's row per child. It is the row the buttons read (in/out, to know
     * whether the drop-off already happened); the rest of the history is what the calendar wants,
     * and the calendar is not what anybody is waiting for.
     */
    parentHomeCore: p => {
      const soft = (fn, dflt) => { try { return fn(); } catch (e) { return dflt; } };
      const kids = H.parentChildren(p);
      if(!kids.length) return { core:true, children: [] };
      const today = todayLocal();
      return {
        core: true,                                   // the screen uses this to know to fetch the rest
        children: kids,
        schoolDay: soft(()=>H.schoolDay({}), null),   // whether the buttons may be drawn at all
        plans:     soft(()=>H.getPlans(p), []),       // so the card names the package, not "pkg_e32dd4"
        checkins:  kids.map(k => soft(()=>
          (H.studentCheckinHistory(Object.assign({}, p, {studentId:k.StudentID})) || [])
            .filter(x => ymd(x.Date) === today), []))
      }; },
    parentHome: p => {
      const soft = (fn, dflt) => { try { return fn(); } catch (e) { return dflt; } };
      const kids = H.parentChildren(p);
      // No children linked yet — the screen shows a card and nothing else, so fetch nothing else.
      if (!kids.length) return { children: [], familyProfile: soft(()=>H.familyProfile(p), {parents:[]}) };
      const ids = kids.map(k => k.StudentID);
      return {
        children: kids,
        // the caller's payload is carried through, not replaced: getJournal decides whether a DRAFT
        // is visible from the ROLE on it, and a parent must never be handed one
        journal:        soft(()=>H.getJournal(Object.assign({}, p, {studentId: ids[0]})), null),
        announcements:  soft(()=>H.announcements(p), []),
        calendar:       soft(()=>H.calendar(p), []),
        familyProfile:  soft(()=>H.familyProfile(p), {parents:[]}),
        plans:          soft(()=>H.getPlans(p), []),
        schoolDay:      soft(()=>H.schoolDay({}), null),
        due:            soft(()=>H.parentDue(p), null),
        // per child, IN THE SAME ORDER as `children` — the screen reads them by index
        checkins:  ids.map(id => soft(()=>H.studentCheckinHistory(Object.assign({}, p, {studentId:id})), [])),
        leaves:    ids.map(id => soft(()=>H.studentLeaves(Object.assign({}, p, {studentId:id})), [])),
        insurance: ids.map(id => soft(()=>H.insuranceStatus(Object.assign({}, p, {studentId:id})), {filled:false})),
        surveys:        soft(()=>H.openSurveys(p), [])
      }; },
    /**
     * What this family still owes, in ONE call — so the home screen can say it without fanning out
     * three requests per child. A parent should not have to open the payment screen to find out
     * whether they owe anything; the answer belongs where they already are.
     *
     * It reads through the SAME handlers the payment screen uses (payments / studentCharges /
     * otDaily), so the figure here and the figure there cannot disagree.
     */
    parentDue: p => { const children=[]; let total=0;
      visibleStudents(p).forEach(s=>{ const sid=s.StudentID; let due=0, n=0;
        (H.payments({studentId:sid})||[]).forEach(b=>{
          const o=Number(b.Outstanding!=null?b.Outstanding:(b.TotalDue!=null?b.TotalDue:b.Amount))||0;
          if(b.Status!=='PAID' && b.VerifiedStatus!=='PREPAID' && o>0){ due+=o; n++; } });
        (H.studentCharges({studentId:sid})||[]).forEach(c=>{
          const o=Number(c.Outstanding!=null?c.Outstanding:c.Amount)||0;
          if(c.Status!=='PAID' && o>0){ due+=o; n++; } });
        (H.otDaily({studentId:sid})||[]).forEach(o2=>{ const a=Number(o2.Amount||0);
          if(o2.Status!=='PAID' && o2.Status!=='PENDING_VERIFY' && o2.Status!=='PARTIAL' && a>0){ due+=a; n++; } });
        total+=due;
        if(due>0) children.push({studentId:sid, nick:s.Nickname||'', name:s.NameTH||s.Name||'',
          due:Math.round(due*100)/100, count:n}); });
      return { total:Math.round(total*100)/100, children, count:children.reduce((a,c)=>a+c.count,0) }; },
    getPlans: () => cfg.Plans||[],
    // Admin package (Plan) CRUD: the client sends the FULL plans array (add/edit/delete applied client-side).
    // Each plan: {id, labelTH, labelEN, price, start:'HH:MM', end:'HH:MM'}. On GAS a route persists the JSON
    // to SCHOOL_CONFIG (in-place); in mock this just replaces cfg.Plans in memory.
    savePlans: p => { const arr=Array.isArray(p.plans)?p.plans:[];
      arr.forEach(pl=>{ if(!pl.id) pl.id='pkg_'+Math.random().toString(36).slice(2,8); pl.price=Number(pl.price||0); });
      cfg.Plans=arr; return {ok:true, plans:cfg.Plans}; },
    // QR-code MASTER: a list of bank QR images the school collects into different accounts. A plan can be
    // bound to one (plan.qrId) and OT to another (OTQRId), so tuition vs OT go to separate bank accounts.
    getQRCodes: () => ({ qrs: cfg.QRCodes||[], otQrId: cfg.OTQRId||'' }),
    saveQRCodes: p => { const arr=Array.isArray(p.qrs)?p.qrs:[]; arr.forEach(q=>{ if(!q.id) q.id='qr_'+Math.random().toString(36).slice(2,8); });
      cfg.QRCodes=arr; if(p.otQrId!==undefined) cfg.OTQRId=String(p.otQrId||''); return {ok:true, qrs:cfg.QRCodes, otQrId:cfg.OTQRId||''}; },
    parentCheckin: p => {
      // A child on temporary leave has no attendance to record; the buttons are hidden, and this
      // makes sure a stale screen (or a second device) cannot slip one through anyway.
      { const _s=studentById(p.studentId); if(_s && studentPaused_(_s))
          fail('STUDENT_PAUSED','นักเรียนอยู่ระหว่างลาชั่วคราว — ยังไม่ถึงกำหนดเข้าเรียน'); }
      // a regular day off is checked in assertStudentDayOpen_ below — the ONE gate both the parent's
      // button and the teacher's on-behalf button go through, so neither can drift from the other
      // told us they are away today → the leave IS the record. The GAS route has refused this for a
      // while (ON_LEAVE); the engine did not, so mock and live disagreed about the same tap.
      { const _lv=studentLeaveToday_(p.studentId);
        if(_lv.onLeave) fail('ON_LEAVE','วันนี้แจ้งหยุดเรียนไว้แล้ว ('+stdLvTH_(_lv.leaveType)+(_lv.leaveReason?' · '+_lv.leaveReason:'')+') — หากมาจริงให้ยกเลิกการแจ้งหยุดก่อน'); }
      // a Big Cleaning day is a working day for STAFF, not for children — and a holiday is open to
      // the children who were named for it (assertStudentDayOpen_)
      assertStudentDayOpen_(p.studentId);
      // OUT is fenced — unless this child is the named exception (studentGeoExempt_), in which case
      // the distance is still measured and stored, just not used to refuse.
      const _out=String(p.type||'IN').toUpperCase()==='OUT';
      const d=(_out && !studentGeoExempt_(p.studentId)) ? geo(p.lat,p.lng,p.acc) : geoSafe(p.lat,p.lng); const t=timeLocal();
      // de-dup a rapid repeat (same student+type today within CheckinDedupMinutes) → keep only the latest time
      const win=Number(cfg.CheckinDedupMinutes||10); const nowMin=toMin(t);
      const recent=(M.checkinStudent||[]).find(r=>r.StudentID===p.studentId&&String(r.Type).toUpperCase()===String(p.type).toUpperCase()&&ymd(r.Date)===todayLocal()&&Math.abs(nowMin-toMin(r.Time))<=win);
      if(recent){ recent.Time=t; const ex0=M.studentAttendanceToday.find(x=>x.StudentID===p.studentId); if(ex0)ex0.Time=t; return {studentId:p.studentId,type:p.type,time:t,distance:d,duplicate:true}; }
      M.checkinStudent.push({Date:todayLocal(),Time:t,StudentID:p.studentId,ParentID:p.parentId,Type:p.type,Status:'OK'});
      const ex=M.studentAttendanceToday.find(x=>x.StudentID===p.studentId); if(ex){ex.Status=p.type;ex.Time=t;} else M.studentAttendanceToday.push({StudentID:p.studentId,Status:p.type,Time:t});
      let h=M.studentCheckins.find(c=>c.StudentID===p.studentId&&c.Date===todayLocal()); if(!h){h={Date:todayLocal(),StudentID:p.studentId,InTime:'',OutTime:''};M.studentCheckins.push(h);} if(p.type==='IN')h.InTime=t; else h.OutTime=t;
      // one rule for the charge — see otReconcile_
      const ot = p.type==='OUT' ? otReconcile_(studentById(p.studentId)||{StudentID:p.studentId}, todayLocal(), t) : null;
      return {type:p.type,time:t,distance:d,ot}; },

    // Teacher/Leader checks a student in/out on behalf of a pickup person who isn't a registered
    // parent. A Remark (who dropped off / picked up) is MANDATORY. No geofence (staff are at school).
    staffStudentCheckin: p => { const remark=String(p.remark||'').trim();
      if(!remark) fail('REMARK_REQUIRED','ต้องระบุหมายเหตุ (ใครมารับ-ส่ง) ก่อนบันทึก');
      const st=studentById(p.studentId); if(!st) fail('NOT_FOUND','ไม่พบนักเรียน');
      const type=String(p.type||'').toUpperCase(); if(type!=='IN'&&type!=='OUT') fail('BAD_INPUT','ระบุ IN หรือ OUT');
      // the same door as the parent's button. This path never had the check at all — a teacher could
      // record a child on any closed day — and now that a closed day CAN be open to some children,
      // "who is expected today" has to be asked here too.
      assertStudentDayOpen_(st.StudentID, p.date);
      // The parent already told us the child is away today. Recording an arrival would contradict
      // the leave and quietly make the attendance figures wrong, so refuse and say why.
      { const d=ymd(p.date||todayLocal());
        const lv=(M.studentLeaves||[]).find(l=>l.StudentID===p.studentId&&ymd(l.Date)===d);
        if(lv) fail('ON_LEAVE','วันนี้แจ้งหยุดเรียนไว้แล้ว ('+(stdLvTH_(lv.Type)||'หยุดเรียน')+(lv.Reason?' · '+lv.Reason:'')+') — หากมาจริงให้ยกเลิกการแจ้งหยุดก่อน'); }
      // the teacher must record the ACTUAL drop-off / pick-up time (a child picked up at 12:57 must NOT
      // read 17:26 and wrongly trigger OT). Accept an override HH:mm; blank → now.
      const t=/^\d{1,2}:\d{2}$/.test(String(p.time||'').trim()) ? String(p.time).trim() : timeLocal();
      // if a same-type record exists today, UPDATE its time (correct it) instead of blocking — a teacher
      // can fix a wrong pickup time and can always check a present child OUT.
      const prev=M.checkinStudent.find(c=>c.StudentID===st.StudentID&&ymd(c.Date)===todayLocal()&&String(c.Type).toUpperCase()===type);
      if(prev){ prev.Time=t; prev.Remark=remark; prev.ByStaffID=p.staffId||''; }
      else M.checkinStudent.push({Date:todayLocal(),Time:t,StudentID:st.StudentID,ParentID:st.ParentID||'',Type:type,Status:'OK',Remark:remark,ByStaffID:p.staffId||''});
      const ex=M.studentAttendanceToday.find(x=>x.StudentID===st.StudentID); if(ex){ex.Status=type;ex.Time=t;} else M.studentAttendanceToday.push({StudentID:st.StudentID,Status:type,Time:t});
      let h=M.studentCheckins.find(c=>c.StudentID===st.StudentID&&c.Date===todayLocal()); if(!h){h={Date:todayLocal(),StudentID:st.StudentID,InTime:'',OutTime:''};M.studentCheckins.push(h);} if(type==='IN')h.InTime=t; else h.OutTime=t;
      // The charge follows the time the TEACHER entered, not the moment they tapped — and a corrected
      // time that owes nothing cancels the charge the old one made. See otReconcile_.
      const ot = type==='OUT' ? otReconcile_(st, todayLocal(), t) : null;
      logAct('staffStudentCheckin',st.StudentID,type+' @'+t+' — '+remark,actorOf(p));
      return {studentId:st.StudentID,type,time:t,remark,ot}; },
    // Correct a wrong check-in / pick-up — a parent tapping "picked up" mid-morning by mistake used to be
    // permanent, and it also raised an OT charge. Clearing the OUT time puts the child back to "at
    // school" and removes any OT that pick-up created. Scope: a teacher may only touch the classes they
    // cover; a head teacher (Department '*') and Admin may touch anyone.
    editStudentAttendance: p => {
      const st=studentById(p.studentId); if(!st) fail('NOT_FOUND','ไม่พบนักเรียน');
      if(String(p.role||'')!=='Admin'){
        const me=staffById(p.staffId)||{};
        const all=headTeacher_(me);
        const cov=(coveredClasses_(me)||[]).map(c=>c.ClassName);
        if(!all && cov.indexOf(st.Class)<0) fail('NO_ACCESS','แก้ไขได้เฉพาะนักเรียนในชั้นที่ดูแล');
      }
      const date=ymd(p.date||todayLocal());
      const hhmm=v=>{ const t=String(v==null?'':v).trim(); return /^\d{1,2}:\d{2}$/.test(t)?t:''; };
      const inT=p.checkIn!=null?hhmm(p.checkIn):null, outT=p.checkOut!=null?hhmm(p.checkOut):null;
      const remark=String(p.remark||'').trim()||'แก้ไขโดยเจ้าหน้าที่';
      const put=(type,t)=>{ const i=M.checkinStudent.findIndex(c=>c.StudentID===st.StudentID&&ymd(c.Date)===date&&String(c.Type).toUpperCase()===type);
        if(!t){ if(i>=0) M.checkinStudent.splice(i,1); return; }
        /* ByAt = the moment the correction was MADE, which on this path is nearly always a different
         * day from the times being corrected. A back-dated pick-up that raises an OT charge is the
         * case an Admin is most likely to be asked about, and "who typed this, and when" is the
         * first question. `t` is the child's time; this is the adult's. */
        const byAt=stampLocal();
        if(i>=0){ M.checkinStudent[i].Time=t; M.checkinStudent[i].Remark=remark; M.checkinStudent[i].ByStaffID=p.staffId||''; M.checkinStudent[i].ByAt=byAt; }
        else M.checkinStudent.push({Date:date,Time:t,StudentID:st.StudentID,ParentID:st.ParentID||'',Type:type,Status:'OK',Remark:remark,ByStaffID:p.staffId||'',ByAt:byAt}); };
      if(inT!==null) put('IN',inT);
      if(outT!==null) put('OUT',outT);
      // the day's roll-up the app reads everywhere
      let h=M.studentCheckins.find(c=>c.StudentID===st.StudentID&&ymd(c.Date)===date);
      if(!h){ h={Date:date,StudentID:st.StudentID,InTime:'',OutTime:''}; M.studentCheckins.push(h); }
      if(inT!==null) h.InTime=inT; if(outT!==null) h.OutTime=outT;
      if(date===todayLocal()){
        const status=(outT!==null?outT:h.OutTime)?'OUT':((inT!==null?inT:h.InTime)?'IN':'ABSENT');
        const time=status==='OUT'?h.OutTime:h.InTime;
        const ex=M.studentAttendanceToday.find(x=>x.StudentID===st.StudentID);
        if(status==='ABSENT'){ if(ex){ ex.Status='ABSENT'; ex.Time=''; } }
        else if(ex){ ex.Status=status; ex.Time=time; } else M.studentAttendanceToday.push({StudentID:st.StudentID,Status:status,Time:time});
      }
      /* OT follows the pick-up time — and a charge that no longer applies is CANCELLED, not deleted.
       *
       * This used to splice the row out of existence, while the Apps Script path (otUpsertForPickup_,
       * which the teacher's on-behalf button uses) left the old charge standing untouched. Two ways to
       * correct the same pick-up, two different answers about money — and the one that ran live is
       * how ธันวา was billed 2 hours against 18:09 after a teacher had recorded 16:40.
       *
       * Both now do the same thing, and keep the row: a correction that removes a charge is something
       * the school should be able to SEE afterwards, not something that leaves no trace. */
      const ot = (outT!==null) ? otReconcile_(st, date, outT) : null;
      logAct('editStudentAttendance',st.StudentID,date+' เข้า '+(h.InTime||'-')+' ออก '+(h.OutTime||'-')+' — '+remark,actorOf(p));
      return {studentId:st.StudentID,date,checkIn:h.InTime||'',checkOut:h.OutTime||'',ot}; },
    /**
     * WHO IS STILL UNACCOUNTED FOR — one day, every child, and what is missing.
     *
     * A pick-up that nobody tapped is not a small thing: the child is left showing "at school"
     * forever, the day's attendance is wrong, and the late-pickup OT that the family owes is never
     * raised. The app knew this per child, on the class screen, one at a time; nobody could see the
     * whole day at once, which is exactly the view you need to close it out at 18:00.
     *
     * A missing OUT is left OPEN on purpose — the system must NOT invent a going-home time. A teacher
     * or head teacher enters the real one (editStudentAttendance), and the OT is then charged from
     * that time like any other pick-up: dropped off 07:50, entered as 18:40 → 1 hour of OT.
     *
     * Scope is the same rule as everywhere else: Admin (and a head teacher, Department '*') sees the
     * school; a teacher sees the classes they cover — the same classes they are allowed to correct.
     */
    attendanceAudit: p => {
      const date=ymd(p.date||todayLocal());
      const day=schoolDayFor_(date);
      const isAdmin=String(p.role||'')==='Admin'||String(p.role||'')==='Observer';
      const me=staffById(p.staffId)||{};
      const all=isAdmin || headTeacher_(me);
      const cov=all?null:(coveredClasses_(me)||[]).map(c=>c.ClassName);
      const rows=activeStudents()
        // studentAway_ = paused OR a regular day off. This screen chases missing check-outs, and a
        // child who was never expected today cannot have one.
        .filter(s=>!studentAway_(s,date))
        .filter(s=>all || cov.indexOf(s.Class)>=0)
        .filter(s=>!p.className || s.Class===p.className)
        .map(s=>{
          const h=(M.studentCheckins||[]).find(c=>String(c.StudentID)===String(s.StudentID)&&ymd(c.Date)===date)||{};
          const inT=String(h.InTime||'').slice(0,5), outT=String(h.OutTime||'').slice(0,5);
          const lv=studentLeaveToday_(s.StudentID, date);
          // a leave answers for the day: a child the family told us about is not "missing"
          const status = lv.onLeave ? 'LEAVE' : (inT&&outT) ? 'DONE' : inT ? 'OPEN' : 'NONE';
          const ot=(M.otDaily||[]).find(o=>String(o.StudentID)===String(s.StudentID)&&ymd(o.Date)===date)||null;
          /* WHO PUT THIS TIME HERE — asked for 2026-09-21: "Admin สามารถตรวจสอบได้รึยังว่า ครูคนไหน
           * Check-in/out แทนเด็กคนไหนเวลาไหนบ้าง".
           *
           * The answer was already in the sheet (ByStaffID, Remark) and nothing pointed at it — the
           * same shape of miss as the OT history: a complete record with no screen reading it.
           *
           * ONE PUNCH AT A TIME, because the drop-off and the pick-up are often different people: a
           * parent leaves the child in the morning and a teacher records the pick-up because the
           * grandmother came instead. The nickname is resolved HERE and not on the client, because
           * the staff directory is an Admin cache — a teacher's screen would show a raw STF- id.
           *
           * A BLANK inBy MEANS THE FAMILY DID IT THEMSELVES, and the screen shows that row exactly as
           * it always has. Attribution appears only where somebody acted on their behalf. */
          const who=(id,at,rm)=>id?{by:staffNickOf_(id,id), at:String(at||''), remark:String(rm||'')}:null;
          return { studentId:s.StudentID, nick:s.Nickname, nickEN:s.NicknameEN, name:s.NameTH, nameEN:s.NameEN,
            class:s.Class, photo:s.PhotoURL||'', status, inTime:inT, outTime:outT,
            inByStaff:who(h.InBy, h.InAt, h.InRemark), outByStaff:who(h.OutBy, h.OutAt, h.OutRemark),
            planEnd:otThreshold(s), leaveType:lv.leaveType, leaveReason:lv.leaveReason,
            otAmount:ot?Number(ot.Amount||0):0, otLate:ot?Number(ot.LateMinutes||0):0, otStatus:ot?String(ot.Status||''):'' }; })
        .sort((a,b)=>String(a.class).localeCompare(String(b.class))||String(a.nick||a.name).localeCompare(String(b.nick||b.name)));
      const n=st=>rows.filter(r=>r.status===st).length;
      return { date, scope:all?'school':'myClasses', canEdit:!!(isAdmin||p.staffId),
        closed:!!day.closedForStudents, closedAllDay:!!day.closedAllDay, holiday:day.partial?{start:day.holStart,end:day.holEnd}:null,
        classes:[...new Set(rows.map(r=>r.class))],
        counts:{ total:rows.length, done:n('DONE'), open:n('OPEN'), none:n('NONE'), leave:n('LEAVE') },
        rows }; },

    // Admin audit: every on-behalf student check-in/out (who recorded it, the time entered, the reason,
    // and whether it produced an OT charge) — so a disputed pick-up time can be verified.
    staffCheckinLog: p => { const days=Number(p.days||14); const cutoff=(()=>{ const d=new Date(); d.setDate(d.getDate()-days); return ymd(d.toISOString?d.toISOString():d); })();
      const nameStaff=id=>{ const s=staffById(id)||{}; return s.Nickname||s.NameTH||id||''; };
      return (M.checkinStudent||[]).filter(r=>r.ByStaffID&&ymd(r.Date)>=cutoff).map(r=>{ const st=studentById(r.StudentID)||{};
          const otId='OT-'+ymd(r.Date).replace(/-/g,'')+'-'+r.StudentID; const ot=r.Type==='OUT'?(M.otDaily.find(o=>o.OTID===otId)||null):null;
          return {date:ymd(r.Date),time:r.Time,type:r.Type,studentId:r.StudentID,nick:st.Nickname,nickEN:st.NicknameEN,name:st.NameTH,
            byStaff:nameStaff(r.ByStaffID),byStaffId:r.ByStaffID,remark:r.Remark||'',otAmount:ot?ot.Amount:0,planEnd:ot?ot.PlanEnd:''}; })
        .sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time)); },
    // a DRAFT is visible to staff only — the parent sees nothing until the teacher submits.
    // `role` is overwritten from the session token on GAS, so a parent client cannot forge it.
    getJournal: p => { const r=M.journals.find(x=>x.StudentID===p.studentId && ymd(x.Date)===(p.date||todayLocal()));
      return (!r || (jStatus_(r)==='DRAFT' && !staffViewer_(p))) ? null : r; },
    journalHistory: p => M.journals.filter(x=>x.StudentID===p.studentId && (jStatus_(x)==='SUBMITTED' || staffViewer_(p)))
      .sort((a,b)=>ymd(b.Date).localeCompare(ymd(a.Date))).slice(0,p.limit||14),
    // Parent adds/updates their comment on a submitted daily report (does not touch teacher fields)
    saveParentComment: p => { const date=p.date||todayLocal();
      const j=M.journals.find(x=>x.StudentID===p.studentId&&ymd(x.Date)===date); if(!j)fail('NOT_FOUND','ยังไม่มีบันทึกของวันนี้');
      j.ParentComment=String(p.comment||''); return {ok:true,studentId:p.studentId,date}; },
    // Teacher replies to the parent's comment on a daily report (does not touch the parent's comment)
    saveTeacherReply: p => { const date=p.date||todayLocal();
      const j=M.journals.find(x=>x.StudentID===p.studentId&&ymd(x.Date)===date); if(!j)fail('NOT_FOUND','ยังไม่มีบันทึกของวันนี้');
      j.TeacherReply=String(p.reply||''); return {ok:true,studentId:p.studentId,date}; },
    // which students already have a journal for `date`, and whether it is a DRAFT or SUBMITTED —
    // feeds the teacher's badge. Read-only, so it runs through the engine on GAS too (no route needed).
    journalStatus: p => { const date=p.date||todayLocal();
      const only = Array.isArray(p.studentIds)&&p.studentIds.length ? p.studentIds.map(String) : null;
      return { date, done: M.journals.filter(x=>ymd(x.Date)===date && (!only||only.indexOf(String(x.StudentID))>=0))
        .map(x=>({studentId:x.StudentID, teacherId:x.TeacherID, status:jStatus_(x),
                  submittedAt:x.SubmittedAt||'', updatedAt:x.UpdatedAt||''})) }; },
    /**
     * 📅 ONE MONTH OF DAILY REPORTS, FOR THE ADMIN'S CALENDAR — asked 2026-11-06: "วงกลมบนวันที่ …
     * สีเขียว = ส่งรายงานประจำวันของนักเรียนครบทุกคนที่มาโรงเรียน สีแดง = ส่งรายงานประจำวันของนักเรียนไม่ครบ".
     *
     * "ทุกคนที่มาโรงเรียน" is read literally: the children with a check-IN that day. A child who was
     * absent, on leave or on their regular day off owes no report, so they cannot turn a day red.
     * A DRAFT is not sent — the family cannot see it — so a day with only a draft is red, which is
     * exactly the day the admin needs to find. A report written for a child with no check-in still
     * counts on the day (they are listed), so the list never hides a report that exists.
     *
     * Per day: `came` (who checked in) and `sent` / `draft` (ids). Future days are not returned; a
     * day nobody came is not returned either, so a weekend or a closure carries no dot at all.
     */
    journalMonth: p => {
      const m = String((p&&p.month)||todayLocal().slice(0,7));
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail('BAD_INPUT','เดือนไม่ถูกต้อง');
      const today = todayLocal(), days = {};
      const day = d => days[d] || (days[d] = { came: [], sent: [], draft: [] });
      const push = (arr, id) => { if(arr.indexOf(id)<0) arr.push(id); };
      (M.studentCheckins||[]).forEach(c => { const d=ymd(c.Date);
        if(d.slice(0,7)!==m || d>today || !String(c.InTime||'').trim()) return;
        push(day(d).came, String(c.StudentID)); });
      (M.journals||[]).forEach(x => { const d=ymd(x.Date);
        if(d.slice(0,7)!==m || d>today) return;
        push(jStatus_(x)==='SUBMITTED' ? day(d).sent : day(d).draft, String(x.StudentID)); });
      Object.keys(days).forEach(d => { const r=days[d];
        // complete = every child who came has a SENT report; a day with reports but no check-ins
        // at all (written for a child whose check-in was never recorded) is judged on the reports
        r.complete = r.came.length ? r.came.every(id=>r.sent.indexOf(id)>=0) : r.draft.length===0; });
      return { month: m, today, days }; },
    /* Idempotent: a re-submit for a day this child is already on leave adds nothing and re-notifies
     * nobody. With a range that is per-day rather than all-or-nothing — a family extending 21-22 to
     * 21-24 files 21-24 and gets the two new days, not a refusal naming a day they already told us
     * about. `days` is what was actually created, `skipped` what was already there. */
    studentAbsence: p => {
      const dates=leaveDaysIn_(p.date, p.dateTo), to=dates[dates.length-1];
      const has=d=>(M.studentLeaves||[]).find(l=>String(l.StudentID)===String(p.studentId)&&ymd(l.Date)===d);
      const group='LVG-'+String(p.studentId)+'-'+dates[0];
      const made=[], skipped=[];
      dates.forEach(d=>{ const dup=has(d); if(dup){ skipped.push({date:d,leaveId:dup.LeaveID}); return; }
        const id=nextSeqId_(M.studentLeaves,'LeaveID','LVS',4);
        M.studentLeaves.push({LeaveID:id,StudentID:p.studentId,Date:d,DateTo:to,GroupID:group,
          Reason:p.reason,Type:p.type||'',Status:'Notified',
          /* An admin on "ดูมุมมองผู้ปกครอง" files through this same route. The school's call
           * (2026-10-07) is that those belong to the SCHOOL: FiledBy is what parentEditLeave reads to
           * refuse a family withdrawing a leave the office entered, so leaving it blank would hand
           * them a cancel button for somebody else's decision. applyIdentity_ stamps __role from the
           * SESSION, so a parent cannot claim it. */
          FiledBy: String(p.__role||'')==='Admin' ? String(p.__meId||'admin') : ''});
        made.push({date:d,leaveId:id}); });
      return {leaveId:made.length?made[0].leaveId:skipped[0].leaveId, leaveIds:made.map(x=>x.leaveId),
        groupId:group, from:dates[0], to, days:made.length, skipped:skipped.map(x=>x.date),
        filedByOffice:String(p.__role||'')==='Admin',
        teacherNotified:made.length>0, duplicate:made.length===0}; },
    /**
     * A PARENT CORRECTS OR WITHDRAWS THEIR OWN NOTICE.
     *
     * Filing a leave was one-way: a family who wrote the wrong date, picked the wrong child, or
     * whose plans changed had to ring the school and ask someone to go and fix a spreadsheet. Asked
     * 2026-08-29.
     *
     * TWO LIMITS, and both of them matter more than the convenience does:
     *
     *  1. TODAY OR LATER, NEVER THE PAST. A leave for a day that has already happened is not a plan
     *     any more, it is the ATTENDANCE RECORD of a day the school taught — the register, the
     *     absence count, and the teacher's own account of who was there. Letting it be rewritten
     *     afterwards would let a family quietly change history. A past date needs the school.
     *
     *  2. ONLY WHAT THE FAMILY THEMSELVES FILED. A leave a TEACHER entered (FiledBy) is the school
     *     saying a child was not here; that is the school's record to correct, not the family's.
     *
     * Both refusals name the reason, because "ไม่สามารถแก้ไขได้" tells nobody what to do next.
     */
    parentEditLeave: p => { const l=(M.studentLeaves||[]).find(x=>String(x.LeaveID)===String(p.leaveId));
      if(!l) fail('NOT_FOUND','ไม่พบใบลานี้');
      if(String(l.StudentID)!==String(p.studentId)) fail('NO_ACCESS','ใบลานี้ไม่ใช่ของบุตรหลานท่าน');
      if(String(l.FiledBy||'').trim()) fail('FILED_BY_SCHOOL','ใบลานี้คุณครูเป็นผู้บันทึก — กรุณาติดต่อโรงเรียนเพื่อแก้ไข');
      if(ymd(l.Date) < todayLocal()) fail('LEAVE_PAST','ใบลาของวันที่ผ่านมาแล้วแก้ไขไม่ได้ — เป็นบันทึกการมาเรียนของวันนั้น · กรุณาติดต่อโรงเรียน');
      // ...and it may not be MOVED into the past either, for the same reason
      if(p.date!=null && ymd(p.date) < todayLocal()) fail('LEAVE_PAST','เลือกวันที่ย้อนหลังไม่ได้ — กรุณาเลือกวันนี้หรือวันถัดไป');
      // moving it onto a day this child already has a leave for would make two rows for one day
      if(p.date!=null && ymd(p.date)!==ymd(l.Date)){
        const clash=(M.studentLeaves||[]).find(x=>String(x.StudentID)===String(l.StudentID)&&ymd(x.Date)===ymd(p.date)&&String(x.LeaveID)!==String(l.LeaveID));
        if(clash) fail('DUPLICATE','วันที่นี้แจ้งลาไว้แล้ว'); }
      if(p.date!=null) l.Date=ymd(p.date); if(p.reason!=null) l.Reason=p.reason; if(p.type!=null) l.Type=p.type;
      logAct('parentEditLeave',l.LeaveID,ymd(l.Date),actorOf(p));
      return {ok:true, leaveId:l.LeaveID}; },
    /* CANCELLING A RANGE CANCELS THE WHOLE RANGE. A family who filed "away 21-24" and came back
     * early means all four days, not one of them — and cancelling one day of four would leave three
     * rows behind with nothing on screen to say they were still there.
     *
     * DAYS ALREADY PAST ARE LEFT ALONE, for the reason the single-day rule gives: a day the school
     * has already taught is the register, not a plan. So cancelling 21-24 on the 23rd removes the
     * 23rd and 24th and leaves the 21st and 22nd as the record of two days the child was away. A
     * range ENTIRELY in the past is still refused outright — there is nothing left to cancel. */
    parentCancelLeave: p => { const i=(M.studentLeaves||[]).findIndex(x=>String(x.LeaveID)===String(p.leaveId));
      if(i<0) fail('NOT_FOUND','ไม่พบใบลานี้');
      const l=M.studentLeaves[i];
      if(String(l.StudentID)!==String(p.studentId)) fail('NO_ACCESS','ใบลานี้ไม่ใช่ของบุตรหลานท่าน');
      if(String(l.FiledBy||'').trim()) fail('FILED_BY_SCHOOL','ใบลานี้คุณครูเป็นผู้บันทึก — กรุณาติดต่อโรงเรียนเพื่อยกเลิก');
      const g=String(l.GroupID||'').trim(), today=todayLocal();
      const inRun = x => g ? String(x.GroupID||'')===g : String(x.LeaveID)===String(l.LeaveID);
      const doomed=(M.studentLeaves||[]).filter(x=>inRun(x) && ymd(x.Date)>=today);
      if(!doomed.length) fail('LEAVE_PAST','ใบลาของวันที่ผ่านมาแล้วยกเลิกไม่ได้ — เป็นบันทึกการมาเรียนของวันนั้น · กรุณาติดต่อโรงเรียน');
      const dates=doomed.map(x=>ymd(x.Date)).sort();
      const gone={}; doomed.forEach(x=>{ gone[String(x.LeaveID)]=1; });
      for(let k=(M.studentLeaves||[]).length-1;k>=0;k--) if(gone[String(M.studentLeaves[k].LeaveID)]) M.studentLeaves.splice(k,1);
      logAct('parentCancelLeave',l.LeaveID,dates.join(', '),actorOf(p));
      return {ok:true, cancelled:dates.length, dates, from:dates[0], to:dates[dates.length-1]}; },
    // Teacher files a leave for a student (notifies the linked parents). Shows in that student's parent calendar only.
    teacherStudentLeave: p => {
      const dates=leaveDaysIn_(p.date, p.dateTo), to=dates[dates.length-1];
      const has=d=>(M.studentLeaves||[]).find(l=>String(l.StudentID)===String(p.studentId)&&ymd(l.Date)===d);
      const group='LVG-'+String(p.studentId)+'-'+dates[0];
      const made=[], skipped=[];
      dates.forEach(d=>{ const dup=has(d); if(dup){ skipped.push({date:d,leaveId:dup.LeaveID}); return; }
        const id=nextSeqId_(M.studentLeaves,'LeaveID','LVS',4);
        M.studentLeaves.push({LeaveID:id,StudentID:p.studentId,Date:d,DateTo:to,GroupID:group,
          Reason:p.reason||'',Type:p.type||'',Status:'Notified',FiledBy:p.staffId});
        made.push({date:d,leaveId:id}); });
      return {leaveId:made.length?made[0].leaveId:skipped[0].leaveId, leaveIds:made.map(x=>x.leaveId),
        groupId:group, from:dates[0], to, days:made.length, skipped:skipped.map(x=>x.date),
        parentNotified:made.length>0, duplicate:made.length===0}; },
    // ---- Admin: manage student leaves (list all / edit / delete). On GAS the mutations are in-place ROUTES. ----
    // 🔒 src/Parent.gs stdLeaveLocked_ — a day before today is history: no edit, no delete
    allStudentLeaves: p => (M.studentLeaves||[]).slice().sort((a,b)=>String(b.Date).localeCompare(String(a.Date))).map(l=>{ const s=studentById(l.StudentID)||{};
      return Object.assign({},l,{name:s.NameTH||s.Name,nameEN:s.NameEN,nick:s.Nickname,class:s.Class}); }),
    editStudentLeave: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const l=(M.studentLeaves||[]).find(x=>x.LeaveID===p.leaveId); if(!l)fail('NOT_FOUND','ไม่พบการลา');
      if(stdLeaveLocked_(l)) fail('PAST_LOCKED','วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้ — แก้ได้เฉพาะวันนี้และวันข้างหน้า');
      if(p.date!=null && String(p.date).slice(0,10)<todayLocal()) fail('PAST_LOCKED','ย้ายการลาไปวันที่ผ่านมาแล้วไม่ได้ — เลือกวันนี้หรือวันข้างหน้า');
      if(p.date!=null)l.Date=p.date; if(p.reason!=null)l.Reason=p.reason; if(p.type!=null)l.Type=p.type; return {ok:true,leaveId:l.LeaveID}; },
    deleteStudentLeave: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const i=(M.studentLeaves||[]).findIndex(x=>x.LeaveID===p.leaveId); if(i<0)fail('NOT_FOUND','ไม่พบการลา');
      if(stdLeaveLocked_(M.studentLeaves[i])) fail('PAST_LOCKED','วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้ — แก้ได้เฉพาะวันนี้และวันข้างหน้า'); M.studentLeaves.splice(i,1); return {ok:true}; },
    // batch delete (admin ticks several leaves → one call)
    deleteStudentLeaves: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const ids=new Set((p.leaveIds||[]).map(String)); let n=0;
      if((M.studentLeaves||[]).some(l=>ids.has(String(l.LeaveID))&&stdLeaveLocked_(l))) fail('PAST_LOCKED','วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้ — แก้ได้เฉพาะวันนี้และวันข้างหน้า');
      for(let i=(M.studentLeaves||[]).length-1;i>=0;i--){ if(ids.has(String(M.studentLeaves[i].LeaveID))){ M.studentLeaves.splice(i,1); n++; } }
      return {ok:true,deleted:n}; },
    studentLeaves: p => M.studentLeaves.filter(l=>l.StudentID===p.studentId).sort((a,b)=>b.Date.localeCompare(a.Date)),
    comments: p => M.comments.filter(c=>c.StudentID===p.studentId),
    /* WHO SENT IT — decided by the server, not by the phone (ผอ., 2026-11-05).
     * The chat bubble shows SenderName, and the sheet never had the column, so live stored no name at
     * all. Storing what the app sends would not have been the fix: it sent USER.nameEN (blank for most
     * families) and anything a phone sends can be edited to read "ครูเอ". So for a signed-in parent —
     * role stamped by applyIdentity_ from the verified session — the name comes from THEIR parent
     * record and the role is 'Parent' whatever was posted. Staff get their own staff record's name.
     * Only a payload nobody stamped (an Admin, the in-browser demo) falls back to what was sent. */
    addComment: p => { const isParent=p.role==='Parent';
      let who='';
      if(isParent){ const pa=M.parents.find(x=>x.ParentID===p.parentId)||{}; who=pa.NameTH||pa.NameEN||''; }
      else if(p.role&&p.staffId){ const s=staffById(p.staffId)||{}; who=s.NameTH||s.Nickname||''; }
      else who=p.senderName||'';
      const c={CommentID:nextSeqId_(M.comments,'CommentID','CM',0),StudentID:p.studentId,ParentID:p.parentId||'',SenderRole:isParent?'Parent':p.senderRole,SenderName:who,Message:p.message,Timestamp:stampLocal(),ReadStatus:'unread'}; M.comments.push(c); return c; },
    // monthly bill = TUITION ONLY. Extra charges + late-pickup OT are separate payable items (see
    // studentCharges / otDaily) so the parent can tick and pay them individually.
    payments: p => M.payments.filter(b=>b.StudentID===p.studentId).map(b=>{
        const bm=ym(b.Month);
        // Items may be absent (sheet has no Items column) or a JSON string — normalise to an array, default to one tuition line
        let base = Array.isArray(b.Items) ? b.Items : (typeof b.Items==='string' && b.Items ? (()=>{try{return JSON.parse(b.Items)}catch(e){return null}})() : null);
        if(!Array.isArray(base)) base = [['ค่าเทอม', b.Amount||0]];
        const total=Number(b.Amount||0);   // tuition only
        // partial-payment view: sum of confirmed slips vs submitted-but-pending
        const confirmed=sumSlips_('bill', b.BillingID, ['CONFIRMED']); const submitted=sumSlips_('bill', b.BillingID, ['SUBMITTED']);
        // advance payment covers this month's TUITION in full → credit it (extras are still billed)
        const prepay = prepayInfo_(p.studentId, bm);
        const prepaidTuition = prepay ? billTuition_(b) : 0;
        /* 💰 ...and the school's own discount for this month, the share of it that lands on the
         * bill. See discountAlloc_: it is a DEDUCTION, never a payable item, and it is allocated
         * once so the bill and the charges cannot both claim the same baht. */
        const _disc = discountAlloc_(p.studentId, bm).bill;
        const items2 = (prepaidTuition>0 ? base.concat([['ค่าเทอม (ชำระล่วงหน้าแล้ว)', -prepaidTuition]]) : base)
          .concat(_disc>0 ? [['ส่วนลด', -_disc]] : []);
        const net = Math.max(0, total - prepaidTuition - _disc);      // due after the credit and the discount
        const outstanding = Math.max(0, net - confirmed);
        let st = b.Status;
        if((net>0 && outstanding===0) || (net===0 && (prepaidTuition>0 || _disc>0))) st='PAID';
        else if(confirmed>0) st='PARTIAL';
        // receipt "ชำระ" date = the slip's ACTUAL transfer date (SlipOK transDate) when we have it
        const paidSlip=paySlips_().find(s=>s.RefKind==='bill'&&s.RefID===b.BillingID&&s.Status==='CONFIRMED'&&s.TransDate);
        const paidDate=(paidSlip&&paidSlip.TransDate)||b.PaidDate||'';
        return Object.assign({},b,{Month:bm,Items:items2,Amount:total,OTRollover:0,TotalDue:net,GrossDue:total,Status:st,PaidDate:paidDate,
          PrepaidTuition:prepaidTuition,Prepay:prepay,PaidConfirmed:confirmed,PendingSubmitted:submitted,Outstanding:outstanding}); })
      .sort((a,b)=>String(b.Month).localeCompare(String(a.Month))),
    /* ===== ใบเสร็จรับเงิน / ใบแจ้งหนี้ — everything printed on one, decided HERE (2026-11-03) =====
     *
     * The PDF is drawn on the family's own phone (webapp/receipt.js) and nothing is uploaded; this
     * only says WHAT goes on it, so the parent's copy and the office's copy of the same bill can never
     * disagree, and so the rules can be tested without a canvas:
     *
     *   · paid in full → ใบเสร็จรับเงิน, numbered RC-… after the bill (a bill with money on it can no
     *     longer be deleted — see deleteBill — so the number is never reused for different money)
     *   · anything else → ใบแจ้งหนี้, numbered with the bill itself, showing what is still owed
     *   · the items and the total come from `payments`, so prepaid tuition and the school's discount
     *     appear exactly as they do on the screen
     *   · ISSUE DATE ≠ PAID DATE. The receipt is issued the day the school accepted the money
     *     (ReceiptDate, written on that transition); the money moved on the slip's own transfer date.
     *     Bills older than ReceiptDate fall back to PaidDate — the only date they have.
     *   · payer = the account name SlipOK read off the slip; failing that, the child's parent
     */
    billDocument: p => { const sid=String((p&&p.studentId)||''), bid=String((p&&p.billingId)||'');
      const raw=M.payments.find(b=>String(b.BillingID)===bid);
      if(!raw || String(raw.StudentID)!==sid) fail('NOT_FOUND','ไม่พบบิล');
      const b=(H.payments({studentId:sid})||[]).find(x=>String(x.BillingID)===bid)||{};
      const s=studentById(sid)||{};
      const par=(M.parents||[]).find(x=>String(x.ParentID)===String(s.ParentID||''))||{};
      const parentName=String(par.NameTH||par.Name||par.NameEN||'').trim();
      const total=Number(b.TotalDue||0), outstanding=Number(b.Outstanding||0);
      /* PAID is the status, as on the screen — NOT "no balance by slips": a bill the office marked paid
       * (confirmPayment, or issued as already paid) has no slip row behind it, and reading its slip
       * balance would hand the family an INVOICE for money they have handed over. */
      const paid=String(b.Status)==='PAID';
      const slips=paySlips_().filter(x=>x.RefKind==='bill' && String(x.RefID)===bid && x.Status==='CONFIRMED')
        .sort((a,c)=>String(a.TransDate||a.StatedDate||a.SubmittedDate||'').localeCompare(String(c.TransDate||c.StatedDate||c.SubmittedDate||'')));
      const lines=slips.map(x=>{ const cash=String(x.Method||'')==='cash';
        return { method: cash?'cash':(x.Url?'transfer':'manual'), bank:String(x.SendBank||''), ref:String(x.TransRef||''),
          date:ymd(x.TransDate||x.StatedDate||'')||String(x.SubmittedDate||'').slice(0,10), time:String(x.TransTime||x.StatedTime||'').slice(0,5),
          amount:Number(x.Amount||0), sender:String(x.Sender||'').trim() }; });
      // a month settled by an advance payment has no slip of its own — the advance payment IS the payment
      if(b.Prepay && Number(b.PrepaidTuition||0)>0){
        const pp=(M.prepayments||[]).find(x=>x.PrepayID===b.Prepay.prepayId)||{};
        lines.push({ method:'prepay', bank:'', ref:String(b.Prepay.prepayId||''), date:ymd(pp.PaidDate||pp.Date||''), time:'',
          amount:Number(b.PrepaidTuition||0), sender:'' }); }
      // a bill an admin recorded as paid outright (issueBill paid:true) has no slip either
      if(!lines.length && paid) lines.push({ method:String(raw.PaymentMethod||'')==='cash'?'cash':'manual', bank:'', ref:'',
        date:ymd(raw.PaidDate||''), time:'', amount:total, sender:'' });
      const last=lines.filter(l=>l.method!=='prepay').slice(-1)[0]||lines.slice(-1)[0]||null;
      const payer=(lines.map(l=>l.sender).filter(Boolean).slice(-1)[0])||parentName;
      const runDay=(/^BR-\d{4}-\d{2}-(\d{4})(\d{2})(\d{2})/.exec(String(raw.BillRun||''))||[]);
      /* A bill issued before v495 has no IssuedDate and, if it was issued on its own (not in a bulk
       * run), no BillRun either — the first live invoice printed "วันที่ออก –" (2026-11-03). Every
       * issue writes an `issueBill` line to the activity log naming the bill, so the LATEST one is
       * when this bill was (re)issued. Only if even that is missing does the invoice carry today. */
      const loggedIssue=(M.activityLog||[]).filter(l=>String(l.Action)==='issueBill' && String(l.Target)===bid)
        .map(l=>ymd(l.Timestamp||'')).filter(Boolean).sort().slice(-1)[0]||'';
      return {
        kind: paid?'receipt':'invoice',
        no: paid?('RC-'+bid.replace(/^BL-/,'')):bid, billingId:bid,
        issueDate: paid ? (ymd(raw.ReceiptDate||'')||ymd(raw.PaidDate||'')||(last&&last.date)||'')
                        : (ymd(raw.IssuedDate||'')||(runDay[1]?runDay[1]+'-'+runDay[2]+'-'+runDay[3]:'')||loggedIssue||todayLocal()),
        month: ym(raw.Month), dueDate: ymd(raw.DueDate||''),
        paidDate: last?last.date:'', paidTime: last?last.time:'',
        student:{ id:sid, name:String(s.NameTH||s.Name||'').trim(), nick:String(s.Nickname||'').trim(), className:String(s.Class||'') },
        payer, parentName, payments:lines,
        items:(b.Items||[]).map(it=>[String(it[0]), Number(it[1]||0)]),
        total, paidSoFar:Number(b.PaidConfirmed||0), outstanding: paid?0:outstanding,
        words: bahtText_(paid?total:(outstanding||total)),
        school: docInfo_() }; },
    docInfo: () => docInfo_(),
    saveDocInfo: p => { if(!adminLike_(staffById(p&&p.staffId)))fail('NO_PERMISSION','เฉพาะแอดมิน'); let wrote=0; DOC_KEYS.forEach(k=>{ if(p && p[k]!==undefined){ cfg[k]=String(p[k]==null?'':p[k]).trim().slice(0,300); wrote++; } }); return { ok:true, wrote }; },
    // the director's signature lives in Drive — src/Certificate.gs answers this on GAS. Locally: none.
    docSignature: () => ({ sig:'' }),
    // per-student extra charges (Admin) — each is its own payable item (parent pays like OT).
    studentCharges: p => M.studentCharges.filter(c=>c.StudentID===p.studentId && (!p.month||ym(c.Month)===ym(p.month)))
      .map(c=>{ const confirmed=sumSlips_('charge',c.ChargeID,['CONFIRMED']); const submitted=sumSlips_('charge',c.ChargeID,['SUBMITTED']);
        const amt=Number(c.Amount||0);
        /* 💰 A NEGATIVE ROW IS A DISCOUNT, AND A DISCOUNT IS NOT A PAYABLE ITEM (2026-10-19).
         *
         * It used to fall through the arithmetic below — `amt > 0` meant it could never reach
         * 'PAID', so it sat in ค้างชำระ for ever, and Math.max(0, …) meant it reduced nothing. It
         * is DEDUCTED from this month's items instead (discountAlloc_), so here it reports what it
         * is: applied, nothing outstanding, nobody owes it. */
        if(amt<0) return Object.assign({},c,{Amount:amt,Status:'DISCOUNT',IsDiscount:true,
          PaidConfirmed:0,PendingSubmitted:0,Outstanding:0});
        // ...and a positive charge carries the share of the discount that landed on IT
        const disc=Number(discountAlloc_(c.StudentID, c.Month).byCharge[c.ChargeID]||0);
        const due=Math.max(0, amt-disc);
        let st=c.Status||'UNPAID';
        if(confirmed>=due&&due>0)st='PAID'; else if(due===0&&disc>0)st='PAID';
        else if(confirmed>0)st='PARTIAL'; else if(submitted>0)st='PENDING_VERIFY';
        return Object.assign({},c,{Amount:amt,Discount:disc,NetDue:due,Status:st,
          PaidConfirmed:confirmed,PendingSubmitted:submitted,Outstanding:Math.max(0,due-confirmed)}); }),
    addStudentCharge: p => { const c={ChargeID:nextSeqId_(M.studentCharges,'ChargeID','CH',0),StudentID:p.studentId,Month:p.month||todayLocal().slice(0,7),Label:p.label,Amount:Number(p.amount||0),Status:'UNPAID'}; M.studentCharges.push(c); return c; },
    removeStudentCharge: p => { const i=M.studentCharges.findIndex(c=>c.ChargeID===p.chargeId); if(i>=0)M.studentCharges.splice(i,1); return {ok:true}; },
    // parent pays a single extra charge (SCB QR + attach slip), like payOT
    payCharge: p => recordSlip_('charge', p.chargeId, p),

    // ---- billing generation (Admin) ----
    // monthly tuition base for a student (from their Plan)
    studentBillBase: p => { const s=studentById(p.studentId)||{}; const plan=studentPlan(s); return {planId:plan.id,labelTH:plan.labelTH||'',labelEN:plan.labelEN||'',price:plan.price||0}; },
    // Admin issues a bill for one student (custom amount → mid-month proration / ad-hoc). Parent sees it; pays + Admin verifies.
    // Admin issues a bill for one student. Pass paid:true to record it as ALREADY PAID (e.g. collected in advance
    // for a future month → that month shows "ชำระแล้ว"); paidDate/method optional, defaults today/cash.
    issueBill: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน'); const month=p.month||todayLocal().slice(0,7);
      const q=issueQuote_(s, month, p); if(q.refuse) fail(q.refuse[0], q.refuse[1]);
      const amount=q.amount, items=q.items;
      const paid=!!p.paid; const paidDate=p.paidDate||todayLocal(); const method=p.method||(paid?'cash':'');
      let b=M.payments.find(x=>x.StudentID===p.studentId&&ym(x.Month)===month);
      const fields={Items:items,Amount:amount,Status:paid?'PAID':'UNPAID',SlipAmount:paid?amount:0,VerifiedStatus:paid?'CONFIRMED':'',PaidDate:paid?paidDate:'',PaymentMethod:method,Note:p.note||'',
        IssuedDate:todayLocal(), ReceiptDate:paid?todayLocal():''};
      if(b){ Object.assign(b,fields); }
      else { b=Object.assign({BillingID:'BL-'+month+'-'+p.studentId,StudentID:p.studentId,Month:month,OTRollover:0,DueDate:billDueDate(studentById(p.studentId),month),SlipUrl:'',TransactionDate:paid?stampLocal():''},fields); M.payments.push(b); }
      logAct('issueBill',b.BillingID,month+' '+amount+(paid?' (ชำระล่วงหน้า)':''),actorOf(p));
      return b; },
    /* 🧾 THE FIRST BILL, LOOKED AT BEFORE IT IS SENT (2026-11-25) — "เมื่อ Admin อนุมัติและกำลังจะเพิ่มบิล
     * เรียกเก็บ ต้องสามารถเพิ่มค่าใช้จ่ายอื่นๆ เช่นค่าแรกเข้า ส่วนลด". The screen shows the tuition line the
     * bill WILL carry, so it asks the same function issueBill uses (issueQuote_) rather than working the
     * mid-month rule out a second time in the browser — two answers to "how much" is how a family gets
     * shown one figure and billed another. Reads only. Also says whether this month already has a bill
     * (issuing again would OVERWRITE it — the screen must not offer that silently) and what extra
     * charges are already on the month, because the discount comes off the month's total. */
    billQuote: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน'); const month=ym(p.month||todayLocal().slice(0,7));
      const q=issueQuote_(s, month, {studentId:p.studentId});
      const b=(M.payments||[]).find(x=>String(x.StudentID)===String(p.studentId)&&ym(x.Month)===month)||null;
      const ch=(M.studentCharges||[]).filter(c=>String(c.StudentID)===String(p.studentId)&&ym(c.Month)===month)
        .map(c=>({chargeId:c.ChargeID, label:c.Label, amount:Number(c.Amount||0), status:c.Status||''}));
      return { studentId:String(p.studentId), month, enrolDate:enrolDate_(s),
        tuition: q.refuse ? null : {amount:q.amount, label:q.label, prorated:q.prorated, planPrice:q.planPrice, discount:q.discount},
        refuse: q.refuse ? {code:q.refuse[0], message:q.refuse[1]} : null,
        existing: b ? {billingId:b.BillingID, amount:Number(b.Amount||0), status:b.Status||''} : null,
        charges: ch }; },
    /* 🎁 ยกเว้นบิล. src/Staff.gs shadows the two writes on live (SCHOOL_CONFIG is written there); the rules
     * are the same and tools/test_bill_waiver.js holds the two to each other. A month that already has a
     * bill is refused, never overridden: a bill is taken back by deleting it, where its slips are checked. */
    billWaivers: p => ({ list: billWaivers_().filter(w=>!p||!p.studentId||String(w.studentId)===String(p.studentId)).map(w=>Object.assign({studentId:w.studentId}, waiverView_(w))) }),
    setBillWaiver: p => { if(!adminLike_(staffById(p&&p.staffId))) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=studentById(p.studentId); if(!s) fail('NOT_FOUND','ไม่พบนักเรียน');
      const okM=v=>/^\d{4}-(0[1-9]|1[0-2])$/.test(v), from=String(p.from||''), to=String(p.to||'');
      if(!okM(from) || (to && !okM(to))) fail('BAD_INPUT','ต้องระบุเดือนที่ยกเว้น');
      if(to && to<from) fail('BAD_RANGE','เดือนสิ้นสุดต้องไม่ก่อนเดือนเริ่มต้น');
      const reason=String(p.reason||'').trim().slice(0,100), note=String(p.note||'').trim().slice(0,300);
      if(!reason) fail('BAD_INPUT','ต้องระบุเหตุผลที่ยกเว้น');
      const list=billWaivers_(), sid=String(p.studentId);
      if(list.some(w=>String(w.studentId)===sid && (!to||w.from<=to) && (!w.to||w.to>=from))) fail('ALREADY_WAIVED','ช่วงเดือนนี้มีการยกเว้นอยู่แล้ว');
      const billed=(M.payments||[]).filter(b=>String(b.StudentID)===sid).map(b=>ym(b.Month)).filter(m=>m>=from && (!to||m<=to)).sort();
      if(billed.length) fail('BILL_EXISTS','มีบิลของเดือน '+billed.join(', ')+' อยู่แล้ว — ลบบิลก่อน หรือเลือกช่วงที่ไม่รวมเดือนนั้น');
      const w={id:'BW-'+sid+'-'+from, studentId:sid, from, to, reason, note, by:String(p.staffId||''), at:stampLocal()};
      cfg.BillWaivers=list.concat([w]); logAct('setBillWaiver', w.id, from+' → '+(to||'…')+' '+reason, actorOf(p));
      return { ok:true, waiver:w }; },
    /* withdrawn FROM a month: the months before it stay waived, because they were */
    removeBillWaiver: p => { if(!adminLike_(staffById(p&&p.staffId))) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const list=billWaivers_(), w=list.find(x=>String(x.id)===String(p.id)); if(!w) fail('NOT_FOUND','ไม่พบรายการยกเว้น');
      const m=String(p.month||w.from); if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail('BAD_INPUT','เดือนไม่ถูกต้อง');
      const [Y,Mo]=m.split('-').map(Number), prev=Mo===1?(Y-1)+'-12':Y+'-'+String(Mo-1).padStart(2,'0');
      cfg.BillWaivers = m>w.from ? list.map(x=>x===w?Object.assign({},w,{to:(w.to&&w.to<prev)?w.to:prev}):x) : list.filter(x=>x!==w);
      logAct('removeBillWaiver', w.id, 'ตั้งแต่ '+m, actorOf(p)); return { ok:true }; },
    /* 📝 หมายเหตุเงินเดือน (ครูต้อม 2026-12-29) — two boxes since 2026-12-30: `slip` is printed on the payslip for the
     * teacher (getPayslip.SlipNote), `note` is the admin's reminder, never on the slip and never sent to the teacher: it is not a PAYROLL column, because getPayslip hands that whole row to her phone. */
    getPayNote: p => { if(!adminLike_(staffById(p&&p.staffId))) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const m=ym(p.month||todayLocal().slice(0,7)), [Y,Mo]=m.split('-').map(Number);
      const prev=Mo===1?(Y-1)+'-12':Y+'-'+String(Mo-1).padStart(2,'0'), id=String(p.targetId||'');
      const a=payNotesOf_(m)[id]||{}, b=payNotesOf_(prev)[id]||{};
      return { month:m, note:a.note||'', slipNote:a.slip||'', at:a.at||'', by:byName_(a.by), prevMonth:prev, prevNote:b.note||'' }; },
    savePayNote: p => { if(!adminLike_(staffById(p&&p.staffId))) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const id=String(p.targetId||''), m=String(p.month||''); if(!(staffById(id)||{}).StaffID) fail('NOT_FOUND','ไม่พบพนักงาน');
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail('BAD_INPUT','เดือนไม่ถูกต้อง');
      // a box that was not sent keeps what it had (a phone still on v558 sends only `note`)
      const all=Object.assign({}, payNotesOf_(m)), was=all[id]||{}, pick=(v,old,n)=>v==null?String(old||''):String(v).trim().slice(0,n);
      const note=pick(p.note,was.note,500), slipNote=pick(p.slipNote,was.slip,300);
      if(note||slipNote){ all[id]={note, by:String(p.staffId||''), at:stampLocal()}; if(slipNote) all[id].slip=slipNote; } else delete all[id];
      cfg['PayNotes_'+m]=all; return { ok:true, note, slipNote }; },
    // Admin: issue this month's bill for SEVERAL selected students at once (each = tuition − discount).
    // The parent then sees each child's bill and can pay them combined (one slip) or separately.
    issueBillsFor: p => { const month=p.month||todayLocal().slice(0,7); const ids=Array.isArray(p.studentIds)?p.studentIds.filter(Boolean):[];
      if(!ids.length)fail('BAD_INPUT','ยังไม่ได้เลือกนักเรียน'); const out=[], skipped=[];
      // one child who has no package (or has not started yet) must not abort the whole batch —
      // bill everyone who can be billed and hand back the reason for each one that was skipped
      ids.forEach(sid=>{ const s=studentById(sid)||{};
        try{ const b=H.issueBill({studentId:sid,month});
          out.push({studentId:sid,nick:s.Nickname,name:s.NameTH,amount:b.Amount}); }
        // the CODE, not just the sentence — a screen that wants to group "already prepaid" apart
        // from "no package yet" should not have to read Thai prose to tell them apart
        catch(e){ skipped.push({studentId:sid,nick:s.Nickname,name:s.NameTH,code:(e&&e.code)||'',
          prepay:prepayInfo_(sid, month), reason:(e&&e.message)||String(e)}); } });
      logAct('issueBillsFor','', out.length+' คน เดือน '+month+(skipped.length?' (ข้าม '+skipped.length+')':''), actorOf(p));
      return {ok:true, month, created:out.length, students:out, skipped}; },
    // Admin deletes a bill (ยอดเรียกเก็บ). Removes the BILLING row; leaves any slip history in PAYMENT_SLIPS.
    /**
     * ลบบิล — แต่ไม่ลบเมื่อมีเงินผูกอยู่
     *
     * 🔴 เคสน้องอลัน 2026-10-31 · เงินของโรงเรียนคลาดเคลื่อน 3,900 บาทโดยไม่มีอะไรเตือน
     *
     * BillingID เป็นค่าที่คำนวณได้แน่นอน: `BL-<เดือน>-<รหัสนักเรียน>`
     * ออกบิลเดือนเดิมให้เด็กคนเดิมกี่ครั้ง ก็ได้ id เดิม **ทุกครั้ง 100%**
     *
     * ลำดับที่เกิดขึ้นจริง:
     *   ① ครูออกบิลรายเดือน 6,900 → id = BL-2026-11-STD-xxx
     *   ② แอดมินบันทึกรับเงิน 6,900 → แถวใน PAYMENT_SLIPS ผูกกับ id นั้น (CONFIRMED)
     *   ③ ครูลบบิล เพราะเดือนนี้ต้องใช้บิลแบบมาครึ่งวัน → **แถวเงินไม่ถูกลบ ค้างอยู่**
     *   ④ ครูออกบิลใหม่ 3,000 → ได้ id เดิมอีกครั้ง
     *   ⑤ เงิน 6,900 ที่ค้างอยู่ **ผูกเข้ากับบิลใหม่เอง** → ค้างชำระ 0 → ขึ้น "ชำระแล้ว"
     *
     * และที่แย่กว่าหน้าจอผิด: `collected` นับ 6,900 ของบิล 3,000
     * **รายได้ของโรงเรียนเกินจริงไป 3,900 ต่อเด็กหนึ่งคน** โดยที่ไม่มีใครกดอะไรผิดเลย
     * ครูทำถูกทุกขั้นตามที่ระบบเปิดให้ทำ
     *
     * 🔴 ทำไมถึงเลือก "ปฏิเสธ" ไม่ใช่ "ลบเงินตามไปด้วย"
     * เพราะเงินที่รับมาแล้วเป็นของจริง โรงเรียนได้รับ 6,900 มาจริง ๆ
     * ถ้าบิลที่ถูกต้องคือ 3,000 แปลว่าครอบครัวจ่ายเกิน 3,900 ซึ่งเป็นเรื่องที่ต้องตัดสินใจ
     * (คืนเงิน? ยกไปเดือนหน้า?) ไม่ใช่เรื่องที่ควรหายไปเงียบ ๆ พร้อมกับการลบบิล
     * การลบเงินตามไปด้วยคือการทำให้หลักฐานการรับเงินหายไป ซึ่งแย่กว่าเดิมอีก
     */
    deleteBill: p => { const i=M.payments.findIndex(x=>x.BillingID===p.billingId); if(i<0)fail('NOT_FOUND','ไม่พบบิล');
      const b=M.payments[i];
      const confirmed=sumSlips_('bill',p.billingId,['CONFIRMED']);
      const waiting=sumSlips_('bill',p.billingId,['SUBMITTED','PENDING_VERIFY']);
      if(confirmed>0||waiting>0) fail('BILL_HAS_PAYMENT',
        'บิลนี้มีการรับชำระผูกอยู่'+(confirmed>0?(' · ยืนยันแล้ว '+confirmed+' บาท'):'')
        +(waiting>0?(' · รอตรวจ '+waiting+' บาท'):'')
        +' — ลบบิลไม่ได้ เพราะเงินจะค้างแล้วไปผูกกับบิลใบใหม่เอง'
        +' · ให้จัดการรายการรับชำระก่อน (ลบรายการที่แอดมินบันทึกเอง หรือปฏิเสธสลิป) แล้วค่อยลบบิล');
      M.payments.splice(i,1); logAct('deleteBill',p.billingId,'ลบบิล '+ym(b&&b.Month),actorOf(p)); return {ok:true}; },
    // auto-generate the month's bill for all active students from Plan price (skip if already billed)
    /* PREVIEW-FIRST, AND UNDOABLE — asked 2026-09-30 after the ผอ. re-ran September to see what the
     * screen looked like and had no way to find out what that had done.
     *
     * `preview:true` runs the WHOLE decision and writes nothing, so the warning screen is the same
     * arithmetic as the run rather than a second implementation of it that can disagree. That is the
     * only honest way to show "who is about to be billed" — a separate estimate would eventually
     * say something the run does not do.
     *
     * Every row a bulk run creates is stamped with `BillRun`, so the undo can name exactly the rows
     * that run made. A bill issued by hand carries none and is out of reach of an undo for ever.
     */
    generateMonthlyBills: p => { const month=p.month||todayLocal().slice(0,7); let created=0; const noPlan=[], notYet=[], prorated=[], paused=[], prepaid=[], waived=[];
      const preview=!!p.preview;
      const runId = preview ? '' : ('BR-'+month+'-'+stampLocal().replace(/[^0-9]/g,''));
      const willBill=[], ending=[];
      /* ONE BILLING ROUND AT A TIME (ผอ. 2026-12-28: "ไม่มีให้เลือกว่าออกบิลเฉพาะกลุ่มวันที่ 1 ส่วนกลุ่มวันที่ 15
       * ยังไม่ให้ออก"). `days` is echoed back: a screen that asked for one round refuses to go on when a
       * server that does not know the word answers for everybody. */
      const days = p.days==null ? null : [].concat(p.days).map(Number).filter(d=>d>=1&&d<=31);
      if(days && !days.length) fail('BAD_INPUT','ยังไม่ได้เลือกกลุ่มวันตัดรอบบิล');
      // enrolledStudents, not activeStudents: a child paused only PART of this month is still billed,
      // and the paused-all-month check below is what actually excludes them (with a reason).
      enrolledStudents(month).forEach(s=>{ if(days && days.indexOf(billingDayOf(s))<0) return;
        if(M.payments.find(x=>x.StudentID===s.StudentID&&ym(x.Month)===month))return;
        if(pausedWholeMonth_(s, month)){ paused.push({studentId:s.StudentID, name:s.NameTH||s.Name||'', nick:s.Nickname||'', from:ymd(s.PauseFrom||''), to:ymd(s.PauseTo||'')}); return; }
        /* Bought and paid for in advance — see issueBill for why this is not just harmless noise.
         * Reported back BY NAME AND BY POSITION ("เดือนที่ 1/6"), because "ข้าม 3 คน" tells the
         * admin a number and not whether it was the right three. */
        { const pi=prepayInfo_(s.StudentID, month);
          if(pi){ prepaid.push({studentId:s.StudentID, name:s.NameTH||s.Name||'', nick:s.Nickname||'',
            months:pi.months, index:pi.index, left:pi.left, from:pi.from, to:pi.to}); return; } }
        { const w=billWaivedOn_(s.StudentID, month);
          if(w){ waived.push(Object.assign({studentId:s.StudentID, name:s.NameTH||s.Name||'', nick:s.Nickname||''}, {reason:w.reason||''})); return; } }
        const plan=studentPlan(s);
        const price=plan.price||0;
        // a child with no package gets NO bill rather than a phantom 0-baht one — reported back so the
        // admin can see exactly who still needs a package assigned
        if(price<=0){ noPlan.push({studentId:s.StudentID, name:s.NameTH||s.Name||'', nick:s.Nickname||''}); return; }
        // and a child whose first day is still in the future is not billed at all yet
        if(!enrolledBy_(s, month)){ notYet.push({studentId:s.StudentID, name:s.NameTH||s.Name||'', nick:s.Nickname||'', enrolDate:enrolDate_(s)}); return; }
        const net0=Math.max(0, price-studentDiscount_(s, price));   // the student's monthly discount, applied silently
        const pr=tuitionForMonth_(s, month, net0);                  // mid-month rule for their starting month
        const note=pr.prorated?` (เริ่มเรียน ${enrolDate_(s)} · ${prorateLabel_(pr)})`:'';
        if(pr.prorated) prorated.push({studentId:s.StudentID, nick:s.Nickname||'', name:s.NameTH||s.Name||'', mode:pr.mode, full:net0, amount:pr.amount});
        /* ...AND WHOSE LAST DAY IS ALREADY RECORDED. The warning screen's whole reason for existing:
         * a child finishing this month or next is still billed (the school's rule — see
         * docs/spec/rules/billing_who.md), so this is not a skip. It is the one line the ผอ. wants to
         * read BEFORE the bills go out, not after. */
        if(ymd(s.EndDate||'')) ending.push({studentId:s.StudentID, nick:s.Nickname||'', name:s.NameTH||s.Name||'',
          className:s.Class||'', endDate:ymd(s.EndDate), reason:s.EndReason||'', amount:pr.amount,
          lastMonth: ymd(s.EndDate).slice(0,7)===ym(month)});
        willBill.push({studentId:s.StudentID, nick:s.Nickname||'', name:s.NameTH||s.Name||'', className:s.Class||'', amount:pr.amount, day:billingDayOf(s)});
        if(!preview){
          M.payments.push({BillingID:'BL-'+month+'-'+s.StudentID,StudentID:s.StudentID,Month:month,Items:[['ค่าเทอม '+((plan&&plan.labelTH)||'')+note,pr.amount]],Amount:pr.amount,OTRollover:0,DueDate:billDueDate(s,month),PaidDate:'',Status:'UNPAID',SlipUrl:'',SlipAmount:0,VerifiedStatus:'',Auto:true,BillRun:runId,IssuedDate:todayLocal()});
        }
        created++; });
      /* NOTHING IS LOGGED BY A RUN THAT WROTE NOTHING. A preview is a read; recording it would fill
       * the audit trail with the admin looking at a screen, and make the one entry that matters —
       * "bills were issued" — harder to find rather than easier. */
      if(!preview && created) logAct('generateMonthlyBills', runId, created+' ใบ เดือน '+month+(days?' กลุ่มวันที่ '+days.join(','):'')+' รวม ฿'+
        willBill.reduce((a,x)=>a+Number(x.amount||0),0), actorOf(p));
      return {month,days,created,noPlan,notYet,prorated,paused,prepaid,waived,ending,willBill,preview,runId}; },
    /* ---- THE LAST BULK RUN, AND UNDOING IT ------------------------------------------------------
     * Asked 2026-09-30: "ผมออกบิลของเดือน September ตอน 14:48 ไปอีกครั้ง ไม่แน่ใจว่ามีผลอะไรไหม ...
     * หากดำเนินการผิดพลาดจะต้องเรียกการออกบิลทั้งหมดย้อนกลับได้".
     *
     * Two routes on purpose: one that ANSWERS and one that ACTS. Showing what would be removed, and
     * removing it, are different questions, and an undo that cannot be inspected first is another
     * button somebody presses to find out what it does — which is the situation this is fixing.
     *
     * SCOPE: the latest run only (the school's decision, 2026-09-30). "Every auto bill of month X"
     * would be a wider blade than anyone asked for, and it cannot tell a run made by mistake from a
     * run made last week and already acted on.
     */
    billRunLast: p => { const month=p&&p.month?ym(p.month):'';
      const runs={};
      (M.payments||[]).forEach(b=>{ const r=String(b.BillRun||''); if(!r) return;
        if(month && ym(b.Month)!==month) return;
        (runs[r]=runs[r]||[]).push(b); });
      const ids=Object.keys(runs).sort();            // the id carries its own timestamp, so this sorts by time
      if(!ids.length) return {found:false, month:month||null};
      const runId=ids[ids.length-1], rows=runs[runId];
      /* TOUCHED = the family has done something about it. A bill with a slip, a payment, a
       * confirmation or a recorded cash payment is no longer just a row the school created: undoing
       * it would delete a record of money. Checked against PAYMENT_SLIPS as well as the row's own
       * fields, because a slip can be sitting there unconfirmed. */
      const withSlip={}; (M.paymentSlips||[]).forEach(s=>{ if(String(s.RefKind||s.Kind||'')==='bill') withSlip[String(s.RefID||s.BillingID||'')]=1; });
      const touched_=b=>!!withSlip[String(b.BillingID)] || String(b.Status||'').toUpperCase()!=='UNPAID'
        || Number(b.SlipAmount||0)>0 || !!String(b.VerifiedStatus||'').trim() || !!String(b.PaidDate||'').trim();
      const view=b=>{ const s=studentById(b.StudentID)||{};
        return {billingId:b.BillingID, studentId:b.StudentID, nick:s.Nickname||'', name:s.NameTH||s.Name||'',
          className:s.Class||'', amount:Number(b.Amount||0), status:String(b.Status||''),
          slipAmount:Number(b.SlipAmount||0), verified:String(b.VerifiedStatus||'')}; };
      const removable=rows.filter(b=>!touched_(b)).map(view), keep=rows.filter(touched_).map(view);
      return {found:true, runId, month:ym(rows[0].Month), when:runId.replace(/^BR-\d{4}-\d{2}-/,''),
        total:rows.length, removable, keep,
        amount:removable.reduce((a,x)=>a+x.amount,0)}; },
    undoBillRun: p => { const runId=String((p&&p.runId)||'').trim();
      if(!runId) fail('BAD_INPUT','ไม่ได้ระบุรอบการออกบิล');
      if(!p || p.confirm!==true) fail('NEED_CONFIRM','ต้องยืนยันก่อนย้อนกลับการออกบิล');
      const info=H.billRunLast({month:''});
      // the id is checked rather than assumed: the admin may have been looking at this screen while
      // another run happened, and "undo the latest" must never mean a run they have not seen
      if(!info.found || info.runId!==runId) fail('RUN_CHANGED','รอบการออกบิลเปลี่ยนไปแล้ว — กรุณาเปิดหน้านี้ใหม่');
      const drop={}; info.removable.forEach(x=>drop[x.billingId]=1);
      const before=(M.payments||[]).length;
      M.payments=(M.payments||[]).filter(b=>!drop[String(b.BillingID)]);
      const removed=before-M.payments.length;
      logAct('undoBillRun', runId, 'ย้อนกลับ '+removed+' ใบ'+(info.keep.length?' (ข้าม '+info.keep.length+' ใบที่ชำระ/แนบสลิปแล้ว)':''), actorOf(p));
      return {ok:true, runId, month:info.month, removed, skipped:info.keep, amount:info.amount}; },
    // attach a monthly slip → records a PAYMENT_SLIPS row (multiple allowed), bill → PENDING_VERIFY.
    uploadSlip: p => recordSlip_('bill', p.billingId, p),
    // ONE transfer slip paying several siblings' bills. The ticked bills are summed; the slip amount MUST
    // equal that total (else AMOUNT_MISMATCH → the client shows a red overlay and blocks). Each bill gets
    // its own slip row (its share) sharing a SlipGroup so Admin sees they are one transfer. Ownership is
    // enforced — every bill's student must belong to the caller's children.
    // items: [{kind:'bill'|'charge'|'ot', id}] (legacy: p.bills = bill ids). Each item's outstanding is
    // summed; the slip amount MUST equal the total. Every item's student must belong to the caller.
    payCombined: p => { let list=Array.isArray(p.items)?p.items:(Array.isArray(p.bills)?p.bills.map(id=>({kind:'bill',id})):[]);
      list=list.filter(x=>x&&x.id); if(!list.length)fail('BAD_INPUT','ยังไม่ได้เลือกรายการ');
      const mine=new Set(visibleStudents(p).map(s=>s.StudentID));
      const items=list.map(it=>{ const kind=it.kind||'bill'; const tgt=slipTarget_(kind,it.id); if(!tgt)fail('NOT_FOUND','ไม่พบรายการ '+it.id);
        if(!mine.has(tgt.studentId))fail('NO_PERMISSION','รายการนี้ไม่ใช่ของบุตรหลานท่าน');
        const confirmed=sumSlips_(kind,it.id,['CONFIRMED']); return {kind,id:it.id,studentId:tgt.studentId,out:Math.max(0,tgt.due-confirmed)}; });
      const total=Math.round(items.reduce((a,x)=>a+x.out,0)); const amt=Math.round(Number(p.slipAmount||0));
      if(Math.abs(amt-total)>0.5) fail('AMOUNT_MISMATCH','ยอดชำระ ฿'+amt+' ไม่ตรงกับยอดรวมในระบบ ฿'+total);
      const groupId='SG-'+Date.now();
      items.forEach(x=>{ recordSlip_(x.kind, x.id, {slipAmount:x.out, slipData:p.slipData, slipName:p.slipName, slipGroup:groupId, uid:p.uid, parentId:p.parentId, role:p.role,
        statedDate:p.statedDate, statedTime:p.statedTime}); });
      logAct('payCombined', groupId, items.length+' รายการ รวม ฿'+total, actorOf(p));
      return {ok:true, groupId, total, count:items.length}; },

    /* 📎 The admin attaches a family's slip (src/PaySlips.gs handleAdminAttachSlip). The demo has no
     * SlipOK, so — exactly as live when SlipOK cannot look — the rows stay SUBMITTED ("รอตรวจ"): the
     * demo must never show a slip paid that nobody checked. */
    adminAttachSlip: p => { { const me=staffById(p&&p.staffId); if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน'); }
      const list=(Array.isArray(p.items)?p.items:[]).filter(x=>x&&x.id).map(x=>({kind:String(x.kind||'bill'),id:String(x.id)}));
      if(!list.length) fail('BAD_INPUT','ยังไม่ได้เลือกรายการ');
      if(!p.slipData) fail('BAD_INPUT','ยังไม่ได้แนบรูปสลิป');
      let sid='', total=0;
      list.forEach(it=>{ const tgt=slipTarget_(it.kind,it.id); if(!tgt) fail('NOT_FOUND','ไม่พบรายการ '+it.id);
        if(sid && String(tgt.studentId)!==sid) fail('BAD_INPUT','สลิปหนึ่งใบเลือกได้เฉพาะรายการของนักเรียนคนเดียวกัน');
        sid=String(tgt.studentId);
        if(paySlips_().some(r=>String(r.RefKind)===it.kind&&String(r.RefID)===it.id&&String(r.Status)==='SUBMITTED'))
          fail('HAS_PENDING_SLIP','รายการนี้มีสลิปอีกใบรอตรวจอยู่แล้ว — ยืนยันหรือปฏิเสธสลิปนั้นก่อน');
        total+=Math.max(0,tgt.due-sumSlips_(it.kind,it.id,['CONFIRMED'])); });
      total=Math.round(total*100)/100; if(!(total>0)) fail('ALREADY_PAID','รายการที่เลือกชำระครบแล้ว');
      const groupId='SG-'+Date.now();
      list.forEach(it=>{ const tgt=slipTarget_(it.kind,it.id);
        recordSlip_(it.kind,it.id,{slipAmount:Math.max(0,tgt.due-sumSlips_(it.kind,it.id,['CONFIRMED'])),slipData:p.slipData,slipName:p.slipName,slipGroup:groupId,role:'Admin'}); });
      logAct('adminAttachSlip',groupId,sid+' · '+list.length+' รายการ ฿'+total+' · รอตรวจ',actorOf(p));
      return {ok:true,studentId:sid,total,count:list.length,verified:'',paid:false,confirmed:0,transDate:'',alreadySubmitted:false,groupId}; },

    /**
     * The same selection, paid in CASH at the school. Money changes hands at the door as often as it
     * goes through the bank, and the parent had no way to say so — they were left staring at a QR
     * for something they had already handed over, and the school had to remember it by hand.
     *
     * It records exactly what a slip does, minus the slip: one row per item, the amount, and THE DAY
     * THE MONEY WAS HANDED OVER (not today — a parent may be telling us on Monday about Friday).
     * It is NOT marked paid: it goes to the admin as PENDING_VERIFY, method=cash, and stays there
     * until someone at the school confirms they have the money. Saying "paid" on the parent's word
     * alone would put a hole in the accounts that nobody would notice.
     *
     * The amount must equal the total, exactly as a transfer must — the same rule, so cash is not a
     * way around it.
     */
    payCombinedCash: p => { let list=Array.isArray(p.items)?p.items:[];
      list=list.filter(x=>x&&x.id); if(!list.length)fail('BAD_INPUT','ยังไม่ได้เลือกรายการ');
      const mine=new Set(visibleStudents(p).map(s=>s.StudentID));
      const items=list.map(it=>{ const kind=it.kind||'bill'; const tgt=slipTarget_(kind,it.id); if(!tgt)fail('NOT_FOUND','ไม่พบรายการ '+it.id);
        if(!mine.has(tgt.studentId))fail('NO_PERMISSION','รายการนี้ไม่ใช่ของบุตรหลานท่าน');
        const confirmed=sumSlips_(kind,it.id,['CONFIRMED']); return {kind,id:it.id,studentId:tgt.studentId,out:Math.max(0,tgt.due-confirmed)}; });
      const total=Math.round(items.reduce((a,x)=>a+x.out,0)); const amt=Math.round(Number(p.amount||0));
      if(Math.abs(amt-total)>0.5) fail('AMOUNT_MISMATCH','ยอดชำระ ฿'+amt+' ไม่ตรงกับยอดรวมในระบบ ฿'+total);
      const paidOn=ymd(p.paidDate||todayLocal());
      if(paidOn>todayLocal()) fail('BAD_INPUT','วันที่ชำระต้องไม่เป็นวันในอนาคต');
      const groupId='CG-'+Date.now();
      items.forEach(x=>{ recordSlip_(x.kind, x.id, {slipAmount:x.out, slipName:'', slipGroup:groupId,
        uid:p.uid, parentId:p.parentId, role:p.role, method:'cash', statedDate:paidOn}); });
      logAct('payCombinedCash', groupId, items.length+' รายการ เงินสด ฿'+total+' · ชำระ '+paidOn, actorOf(p));
      return {ok:true, groupId, total, count:items.length, paidDate:paidOn, method:'cash'}; },
    /**
     * Payment history for a family — every amount that came in, when, for what, and the slip.
     * One entry per SLIP (that is what "ยอดที่ชำระเข้ามาวันไหน" actually means), plus an entry for
     * anything settled in cash, which leaves no slip behind. Each entry carries refKind/refId so the
     * screen can jump straight to the bill or advance payment it belongs to.
     * Scope: p.studentId (one child) or the caller's own children. Access is enforced by the route.
     */
    paymentLog: p => { p=p||{};
      const ids = p.studentId ? [p.studentId] : visibleStudents(p).map(s=>s.StudentID);
      const idSet = ids.reduce((a,x)=>(a[x]=1,a),{});
      const kidOf = sid => { const s=studentById(sid)||{}; return {studentId:sid, name:s.NameTH||s.Name||'', nick:s.Nickname||''}; };
      const labelFor = (kind, refId) => {
        if(kind==='bill'){ const b=M.payments.find(x=>x.BillingID===refId); return {label:'ค่าเทอมรายเดือน', month:b?ym(b.Month):'', due:b?Number(b.Amount||0):0}; }
        if(kind==='prepay'){ const pp=M.prepayments.find(x=>x.PrepayID===refId); const cov=pp?prepayCoveredMonths_(pp):[];
          return {label:'ชำระล่วงหน้า '+(pp?pp.Months:'?')+' เดือน'+(cov.length?' ('+cov[0]+' → '+cov[cov.length-1]+')':''),
            month:cov[0]||'', due:pp?Number(pp.Amount||0):0}; }
        if(kind==='ot'){ const o=M.otDaily.find(x=>x.OTID===refId);
          // Show the waiver on the parent's line. Billing only 100 with no explanation reads like a
          // miscalculation; saying so is what turns the school's goodwill into something felt.
          const d=o?otDiscOf_(o,otFullOf_(o)):0;
          return {label:'OT รับช้า'+(o?' '+ymd(o.Date):'')+(d>0?' (ปกติ '+otFullOf_(o)+' · ส่วนลดพิเศษ −'+d+')':''),
            month:o?ym(o.Date):'', due:o?Number(o.Amount||0):0,
            fullAmount:o?otFullOf_(o):0, discount:d, discountReason:(o&&o.DiscountReason)||''}; }
        if(kind==='charge'){ const c=M.studentCharges.find(x=>x.ChargeID===refId); return {label:(c&&c.Label)||'ค่าใช้จ่ายเพิ่มเติม', month:c?ym(c.Month):'', due:c?Number(c.Amount||0):0}; }
        return {label:kind, month:'', due:0}; };
      const out=[];
      paySlips_().forEach(s=>{ if(!idSet[s.StudentID])return;
        if(!p.includeRejected && s.Status==='REJECTED')return;
        const L=labelFor(s.RefKind, s.RefID);
        // date = when the money MOVED (off the slip), falling back to the upload time only when
        // SlipOK could not read one — the upload time is not what anyone is looking for
        out.push(Object.assign({ id:s.SlipID, via:String(s.Method||'')==='cash'?'cash':'slip', date:ymd(s.TransDate||s.SubmittedDate), submittedAt:s.SubmittedDate||'',
          transDate:ymd(s.TransDate||''), transTime:String(s.TransTime||'').slice(0,5), refKind:s.RefKind, refId:s.RefID, amount:Number(s.Amount||0),
          status:s.Status, slipUrl:s.Url||'', transRef:s.TransRef||'', receiver:s.Receiver||'',
          label:L.label, month:L.month, due:L.due }, kidOf(s.StudentID))); });
      // Cash settled through notifyCash leaves NO payment row at all, so it would otherwise be
      // invisible here. Anything an Admin recorded with recordCashPayment DOES have a row (above) and
      // must be skipped, or the same money would be listed — and totalled — twice.
      const hasRows = (kind, refId) => paySlips_().some(s=>s.RefKind===kind && s.RefID===refId);
      const cash = (rows, kind, idKey, dateKey) => rows.forEach(r=>{ if(!idSet[r.StudentID])return;
        if(String(r.Status)!=='PAID' || String(r.PaymentMethod||'')!=='cash')return;
        if(hasRows(kind, r[idKey])) return;
        const L=labelFor(kind, r[idKey]);
        out.push(Object.assign({ id:r[idKey], via:'cash', date:ymd(r[dateKey]||r.PaidDate||''), submittedAt:'',
          transDate:'', transTime:'', refKind:kind, refId:r[idKey], amount:Number(r.SlipAmount||L.due||0), status:'CONFIRMED',
          slipUrl:'', transRef:'', receiver:'', label:L.label+' (เงินสด)', month:L.month, due:L.due }, kidOf(r.StudentID))); });
      cash(M.payments||[], 'bill', 'BillingID', 'PaidDate');
      cash(M.prepayments||[], 'prepay', 'PrepayID', 'PaidDate');
      cash(M.otDaily||[], 'ot', 'OTID', 'PaidDate');
      cash(M.studentCharges||[], 'charge', 'ChargeID', 'PaidDate');
      out.sort((a,b)=>String(b.date+b.submittedAt).localeCompare(String(a.date+a.submittedAt)));
      const confirmed=out.filter(x=>x.status==='CONFIRMED').reduce((a,x)=>a+x.amount,0);
      const pending=out.filter(x=>x.status==='SUBMITTED').reduce((a,x)=>a+x.amount,0);
      return { students:ids.map(kidOf), entries:out, totalConfirmed:Math.round(confirmed*100)/100,
        totalPending:Math.round(pending*100)/100, count:out.length }; },
    /**
     * Admin records money received OUTSIDE the app — cash at the desk, or a transfer already seen in
     * the bank. It lands as a CONFIRMED payment row with no image, so the outstanding balance drops
     * immediately and it shows up in the payment history like everything else.
     *
     * This is what makes a mixed payment work: a family pays the enrolment fee in cash and transfers
     * the rest, so the slip they upload will never equal the whole bill. Record the cash part here
     * first and the transfer then matches what is actually left.
     * { kind:'bill'|'ot'|'charge'|'prepay', refId, amount, date?, note?, method? }
     */
    recordCashPayment: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const kind=String(p.kind||''); const tgt=slipTarget_(kind, p.refId); if(!tgt)fail('NOT_FOUND','ไม่พบรายการที่จะรับชำระ');
      const amt=Math.round(Number(p.amount||0)*100)/100; if(!(amt>0))fail('BAD_INPUT','ระบุจำนวนเงินที่รับมา');
      const already=sumSlips_(kind, p.refId, ['CONFIRMED']);
      if(already+amt > tgt.due+0.5) fail('OVERPAY','รับชำระเกินยอด — ค้างอยู่ '+Math.max(0,tgt.due-already)+' บาท');
      const method=String(p.method||'cash');
      paySlips_().push({ SlipID:'SL-'+Date.now()+'-'+Math.floor(Math.random()*10000), RefKind:kind, RefID:p.refId,
        StudentID:tgt.studentId, Amount:amt, Url:'', FileId:'', Verified:'MANUAL', TransRef:p.note||'',
        Receiver:ap.NameTH||ap.Name||'admin', SubmittedDate:stampLocal(), TransDate:ymd(p.date||todayLocal()),
        Status:'CONFIRMED', SlipGroup:'', Method:method });
      const r=recomputeTarget_(kind, p.refId, ymd(p.date||todayLocal()));
      if(tgt.obj) tgt.obj.PaymentMethod = method;
      logAct('recordCashPayment', p.refId, (method==='cash'?'รับเงินสด ':'บันทึกรับชำระ ')+amt+(p.note?(' · '+p.note):''), actorOf(p));
      const confirmed=sumSlips_(kind, p.refId, ['CONFIRMED']);
      return Object.assign({ok:true, kind, refId:p.refId, amount:amt, due:tgt.due, paidSoFar:confirmed,
        outstanding:Math.max(0, tgt.due-confirmed)}, r||{}); },
    /**
     * SLIPS NOBODY WILL EVER BE ASKED ABOUT — the ones the verify queue cannot show.
     *
     * A slip sits in the queue only while the thing it pays for is still open. When the item gets
     * closed another way — the family handed over cash, a prepayment covered the month, the bill was
     * cancelled — the slip keeps Status='SUBMITTED' forever and drops out of pendingPayments. It is
     * a real transfer the parent made, with a picture attached, and until 2026-10-29 no screen in
     * the app listed one: the dashboard said 13 and the queue said 0 (fixed in v487), and then the
     * dashboard row led to จัดการข้อมูล, which has nothing to do with it (ผอ. asked what it was for).
     *
     * 🔴 THE COUNT AND THIS LIST ARE THE SAME RULE, written once: SUBMITTED, and not in the queue.
     * adminTodo calls this and counts it, rather than repeating the filter — the two numbers that
     * answer the same question come from the same place, which is the rule the 13 broke.
     *
     * Each row carries WHY it is stranded — the state of the item it was paying for — because that
     * is the only thing that tells the admin what to do with it, and because 'ไม่พบรายการ' (the bill
     * was deleted) is a different problem from 'จ่ายเงินสดแล้ว'.
     */
    orphanSlips: () => {
      var inQueue = {};
      (H.pendingPayments({}) || []).forEach(function (x) {
        (x.slips || []).forEach(function (sl) { inQueue[sl.slipId] = 1; }); });
      return paySlips_().filter(function (s) {
        return String(s.Status || '').toUpperCase() === 'SUBMITTED' && !inQueue[s.SlipID];
      }).map(function (s) {
        var st = studentById(s.StudentID) || {};
        var tgt = slipTarget_(s.RefKind, s.RefID);
        var o = tgt && tgt.obj;
        return {
          slipId: s.SlipID, amount: Number(s.Amount || 0), url: s.Url || '',
          transDate: s.TransDate || '', submitted: s.SubmittedAt || s.Submitted || '',
          verified: s.Verified || '', transRef: s.TransRef || '', receiver: s.Receiver || '',
          studentId: s.StudentID || '', nick: st.Nickname || '', nickEN: st.NicknameEN || '',
          name: st.NameTH || st.Name || '', nameEN: st.NameEN || '', className: st.Class || '',
          refKind: s.RefKind || '', refId: s.RefID || '',
          // what it was paying for, and what happened to that item instead
          label: !o ? '' : (s.RefKind === 'bill' ? ym(o.Month)
                 : s.RefKind === 'ot' ? (ymd(o.Date) + ' OT')
                 : s.RefKind === 'charge' ? (o.Label || 'ค่าใช้จ่ายเพิ่มเติม')
                 : (o.Months + ' เดือน')),
          targetMissing: !o,
          targetStatus: o ? String(o.Status || '') : '',
          targetMethod: o ? String(o.PaymentMethod || '') : '',
          targetDue: tgt ? Number(tgt.due || 0) : 0
        }; }); },
    // all slips for a bill/OT/prepay (or a student) — history shown to parent + admin (rejected hidden)
    paymentSlips: p => paySlips_().filter(s=> (p.refKind?s.RefKind===p.refKind:true) && (p.refId?s.RefID===p.refId:true) && (p.studentId?s.StudentID===p.studentId:true) && (p.includeRejected?true:s.Status!=='REJECTED'))
      .map(s=>({ SlipID:s.SlipID, RefKind:s.RefKind, RefID:s.RefID, Amount:Number(s.Amount||0), Url:s.Url, Verified:s.Verified, TransRef:s.TransRef, Receiver:s.Receiver, SubmittedDate:s.SubmittedDate, Status:s.Status, SlipGroup:s.SlipGroup||'', Method:s.Method||'', TransDate:s.TransDate||'', TransTime:s.TransTime||'', StatedDate:s.StatedDate||'', StatedTime:s.StatedTime||'', Sender:s.Sender||'' })),
    /**
     * Is slip verification actually working, and what has it been saying? A 'NO:<code>' is SlipOK's
     * VERDICT, not a broken connection — it read the slip and then objected. Mirrors handleSlipDiag.
     */
    /**
     * บิลที่รับชำระเกินยอด — ตัวตรวจย้อนหลังของเคสน้องอลัน (2026-10-31)
     *
     * ตัวกันใน deleteBill กันของใหม่ได้ แต่ **ข้อมูลที่เสียไปแล้วยังเสียอยู่**
     * ทุกครั้งที่เคยลบบิลแล้วออกใหม่ในเดือนเดียวกัน เงินก้อนเก่าไปผูกกับบิลใบใหม่
     * หน้าจอขึ้น "ชำระแล้ว" และ `collected` เกินจริงเท่ากับส่วนต่าง
     *
     * ตัวนี้จึงไล่ทุกบิลแล้วเทียบ **เงินที่ยืนยันแล้ว vs ยอดบิล** — เกินเมื่อไหร่คือผิดปกติเสมอ
     * เพราะ recordCashPayment มีด่าน OVERPAY กันไว้อยู่แล้ว เงินที่เกินจึงเข้ามาได้ทางเดียว
     * คือมันถูกบันทึกตอนที่บิลยังเป็นยอดเดิม แล้วบิลถูกเปลี่ยนทีหลัง
     *
     * อ่านอย่างเดียว ไม่แก้อะไร — การตัดสินใจว่าจะคืนเงิน ยกไปเดือนหน้า หรือแก้ยอดบิล
     * เป็นเรื่องของโรงเรียน ไม่ใช่ของสคริปต์
     */
    billOverpaid: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const out=[];
      (M.payments||[]).forEach(b=>{
        const amount=Number(b.Amount||0)||0;
        const confirmed=sumSlips_('bill', b.BillingID, ['CONFIRMED']);
        const waiting=sumSlips_('bill', b.BillingID, ['SUBMITTED','PENDING_VERIFY']);
        // เผื่อเศษสตางค์ 0.5 เหมือนด่าน OVERPAY ใน recordCashPayment
        if(confirmed <= amount + 0.5) return;
        const st=studentById(b.StudentID)||{};
        /* ── ทำไมถึงเกิน · ให้หลักฐานไปด้วย ไม่ใช่เดาสาเหตุให้ ──────────────────────────
         * ผอ. ถามตรงจุด (31/10): "บิลที่ยอดเกิน คือรวมค่า OT ด้วยรึเปล่า ตรวจสอบใน Log"
         *
         * 🔴 ตอนแรกหน้าจอเขียนว่า "เกือบแน่นอนว่าเคยถูกลบแล้วออกใหม่" — **อ้างเกินจริง**
         * ตรวจแล้วมีอย่างน้อยสองทางที่ทำให้เงินเกินยอดบิลได้:
         *   ① ลบบิลแล้วออกใหม่ — รหัสบิลซ้ำ เงินก้อนเก่าไหลเข้าบิลใหม่ (เคสน้องอลัน · กันแล้ว v491)
         *   ② สลิปใบเดียวยอดเกินยอดบิล — `uploadSlip` ไม่จำกัดยอดเลย ส่งมาเท่าไหร่บันทึกเท่านั้น
         *      ผู้ปกครองที่โอนค่าเทอม+OT รวดเดียวแล้วแนบที่บิล จะทำให้บิลดูเกินเท่ากับค่า OT พอดี
         *
         * (payCombined ไม่ใช่ทางนี้ — มันแยกยอดต่อรายการแล้ว OT ไปอยู่ RefKind='ot' ต่างหาก)
         *
         * สองอย่างนี้แก้คนละแบบ จึงไม่ควรเดาแทนโรงเรียน · แนบบรรทัด Log ของบิลใบนี้ไปให้ดูเอง
         * logAct เก็บ target เป็น BillingID และใส่ยอดไว้ใน detail อยู่แล้ว */
        const logs=(M.activityLog||[])
          .filter(l=>String(l.Target||'')===String(b.BillingID))
          .map(l=>({ at:String(l.Timestamp||''), action:String(l.Action||''),
                     by:String(l.UserName||l.UserID||''), detail:String(l.Detail||'') }));
        const reissued=logs.some(l=>l.action==='deleteBill');
        const slipAmts=paySlips_()
          .filter(x=>x.RefKind==='bill'&&x.RefID===b.BillingID&&String(x.Status).toUpperCase()==='CONFIRMED')
          .map(x=>Number(x.Amount||0)||0);
        const bigSlip=slipAmts.some(a=>a>amount+0.5);
        out.push({ billingId:b.BillingID, studentId:b.StudentID,
          nick:st.Nickname||'', name:st.NameTH||st.Name||'', className:st.Class||'',
          month:ym(b.Month), amount, confirmed, waiting,
          over:Math.round((confirmed-amount)*100)/100, status:String(b.Status||''), reissued, bigSlip, logs });
      });
      out.sort((a,b)=>b.over-a.over);
      return { count:out.length, total:Math.round(out.reduce((a,x)=>a+x.over,0)*100)/100, bills:out }; },
    slipDiag: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const rows=paySlips_(); const counts={total:rows.length,verified:0,rejected:0,unchecked:0,manual:0}; const byCode={};
      rows.forEach(s=>{ const v=String(s.Verified||'');
        if(v.slice(0,3)==='YES')counts.verified++;
        else if(v==='MANUAL')counts.manual++;
        else if(v.slice(0,2)==='NO'){ counts.rejected++; const c=v.slice(3)||'?'; byCode[c]=(byCode[c]||0)+1; }
        else counts.unchecked++; });
      // the last few slips with what SlipOK said about each — a total cannot tell "never checked"
      // apart from "checked and objected", and that is the question being asked (see handleSlipDiag)
      const recent=rows.slice(-6).reverse().map(s=>{ const v=String(s.Verified||'');
        return { date:String(s.SubmittedDate||'').slice(0,16), kind:String(s.RefKind||''), amount:Number(s.Amount||0),
          method:String(s.Method||'transfer'), hasImage:!!s.Url,
          verdict: v.slice(0,3)==='YES'?'YES':(v==='MANUAL'?'MANUAL':(v.slice(0,2)==='NO'?v:'')) }; });
      const url=String(cfg.SlipOK_Url||''), key=String(cfg.SlipOK_ApiKey||''), on=!!(url&&key);
      // No network here — mock reports the CONFIGURED branch so the screen can be exercised offline.
      return { configured:on, working:on, url:'', counts, recent, hasPrevKey:!!cfg.SlipOK_ApiKeyPrev,
        live:{ checked:on, alive:on, code:null, message:'', branch:url.replace(/\/+$/,'').split('/').pop(),
          badBranch:false, badKey:false, expired:false, quota:null, overQuota:null, endDate:'',
          keyTail:key.length>4?('••••'+key.slice(-4)):'••••' },
        byCode:Object.keys(byCode).map(c=>({code:c,count:byCode[c]})).sort((a,b)=>b.count-a.count) }; },
    /**
     * Point the app at the right SlipOK branch. A school that renews on a NEW branch gets a new id,
     * and until this existed the only way to follow it was editing code — every slip meanwhile came
     * back "package expired". A blank key means "keep the current one".
     */
    saveSlipOk: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      if(p&&p.restorePrev){ if(!cfg.SlipOK_ApiKeyPrev)fail('BAD_INPUT','ไม่มีคีย์เดิมให้ย้อนกลับ');
        cfg.SlipOK_ApiKey=cfg.SlipOK_ApiKeyPrev; cfg.SlipOK_ApiKeyPrev=''; return H.slipDiag(p); }
      const raw=String((p&&p.branch)==null?'':p.branch).trim().replace(/\/+$/,'');
      const branch=/^https?:\/\//i.test(raw)?raw.split('/').pop():raw;   // only a real URL is trimmed
      if(!/^[A-Za-z0-9_-]+$/.test(branch))fail('BAD_INPUT','เลขสาขาไม่ถูกต้อง — ใส่เฉพาะเลขสาขาจากหน้า SlipOK');
      cfg.SlipOK_Url='https://api.slipok.com/api/line/apikey/'+branch;
      const k=String((p&&p.apiKey)==null?'':p.apiKey).trim();
      if(k){ if(cfg.SlipOK_ApiKey&&cfg.SlipOK_ApiKey!==k)cfg.SlipOK_ApiKeyPrev=cfg.SlipOK_ApiKey; cfg.SlipOK_ApiKey=k; }
      return H.slipDiag(p); },
    // Admin: delete a payment record. Only ever a row with NO slip image — a double-tap that left an
    // empty entry, or a cash receipt entered by mistake. A real slip is evidence and stays; reject it
    // instead. Recomputes what is owed afterwards, so the balance is right either way.
    deleteSlip: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const i=paySlips_().findIndex(s=>String(s.SlipID)===String(p.slipId)); if(i<0)fail('NOT_FOUND','ไม่พบรายการชำระ');
      const s=paySlips_()[i];
      if(s.Url) fail('HAS_SLIP','รายการนี้มีสลิปแนบอยู่ — ใช้ปุ่มปฏิเสธสลิปแทนการลบ');
      const kind=s.RefKind, refId=s.RefID;
      // กฎเดียวกับ rejectSlip: รายการที่ปิดไปทางอื่นแล้ว ห้ามถูกเปิดกลับมาเป็นหนี้เพราะลบสลิปที่ไม่ได้ทำให้มันปิด
      const prev=String(s.Status||'').toUpperCase();
      const tgt=slipTarget_(kind, refId); const tst=tgt?String(tgt.obj.Status||'').toUpperCase():'';
      const keep = tst==='CANCELLED' || (tst==='PAID' && prev!=='CONFIRMED');
      paySlips_().splice(i,1);
      const r = keep ? null : recomputeTarget_(kind, refId);
      logAct('deleteSlip', refId, 'ลบรายการรับชำระ '+s.Amount, actorOf(p));
      return Object.assign({ok:true, kind, refId}, r||{}); },
    // Admin confirms ONE slip; when confirmed total ≥ due the whole bill flips to PAID (else PARTIAL).
    confirmSlip: p => { const s=paySlips_().find(x=>x.SlipID===p.slipId); if(!s)fail('NOT_FOUND','ไม่พบสลิป'); s.Status='CONFIRMED'; s.VerifiedBy=p.adminId||'admin';
      const r=recomputeTarget_(s.RefKind, s.RefID, p.paidDate); logAct('confirmSlip',s.SlipID,'ยืนยัน '+s.Amount,actorOf(p)); return Object.assign({ok:true},r); },
    /* 🔴 ปฏิเสธสลิป ห้ามเปิดรายการที่ปิดไปแล้วกลับมาเป็นหนี้ (พบ 2026-11-03 ตอนจะทำปุ่ม "เคลียร์ทั้งหมด")
     *
     * ของเดิมปฏิเสธแล้วคำนวณสถานะใหม่จากสลิปเสมอ · สลิปค้างของรายการที่ "ปิดไปทางอื่น" (v489) คือ
     * รายการที่ถูกยกเลิก หรือจ่ายแล้วโดยไม่มีแถวสลิป (confirmPayment / เงินสดแบบเก่า) — พอคำนวณใหม่
     * ไม่เจอเงินยืนยันสักบาท เลยตกไปบรรทัดสุดท้ายของ recomputeTarget_ = UNPAID
     *   · ค่า OT ที่ยกเลิกให้แล้ว → กลับมาเป็นหนี้ 100 บาท
     *   · บิลที่จ่ายเงินสดแล้ว → กลับมาค้างชำระเต็มยอด
     * ทั้งหมดนี้จากการกดปุ่ม "ไม่ต้องใช้" ที่ผมทำไว้เองใน v489 · และถ้าทำปุ่มเคลียร์ทั้งหมดทับไป
     * มันจะเปิดหนี้ปลอมพร้อมกันทั้ง 14 ครอบครัวในคลิกเดียว
     *
     * กฎ: สลิปที่ยังไม่เคยยืนยัน ไม่เคยทำให้รายการ PAID — ปฏิเสธมันจึงต้องไม่ทำให้รายการ PAID หลุด
     * และรายการที่ CANCELLED ไม่ถูกสลิปไหนแตะสถานะเลย · เหลือเฉพาะกรณีปฏิเสธสลิปที่ยืนยันแล้ว
     * (ซึ่งอาจเป็นตัวที่ทำให้ PAID จริง) ที่ยังคำนวณใหม่ตามเดิม */
    /**
     * เคลียร์สลิปหลายใบในคำขอเดียว — หน้า "สลิปที่รายการปิดไปแล้ว" (ผอ. 2026-11-03)
     * วนเรียก rejectSlip / deleteSlip ตัวเดิมทีละใบ ไม่ได้เขียนกฎใหม่ · ใบไหนพังไม่ล้มทั้งก้อน
     * เหตุผลที่ต้องเป็น route เดียว: ทีละคำขอ 14 ใบ × ~7 วินาที = แอดมินรอเกือบ 2 นาที */
    rejectSlips: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const ids=Array.isArray(p.slipIds)?p.slipIds.filter(Boolean):[]; if(!ids.length)fail('BAD_INPUT','ยังไม่ได้เลือกสลิป');
      const done=[], skipped=[];
      ids.forEach(id=>{ try{ const r=H.rejectSlip(Object.assign({},p,{slipId:id})); done.push({slipId:id,kept:!!(r&&r.kept)}); }
        catch(err){ skipped.push({slipId:id,code:(err&&err.code)||'',reason:(err&&err.message)||String(err)}); } });
      return {ok:true, count:done.length, done, skipped}; },
    deleteSlips: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const ids=Array.isArray(p.slipIds)?p.slipIds.filter(Boolean):[]; if(!ids.length)fail('BAD_INPUT','ยังไม่ได้เลือกรายการ');
      const done=[], skipped=[];
      // สลิปที่มีรูปแนบคือหลักฐานการโอน — deleteSlip ปฏิเสธด้วย HAS_SLIP เหมือนเดิม และถูกรายงานกลับว่าข้าม
      ids.forEach(id=>{ try{ H.deleteSlip(Object.assign({},p,{slipId:id})); done.push({slipId:id}); }
        catch(err){ skipped.push({slipId:id,code:(err&&err.code)||'',reason:(err&&err.message)||String(err)}); } });
      return {ok:true, count:done.length, done, skipped}; },
    rejectSlip: p => { const s=paySlips_().find(x=>x.SlipID===p.slipId); if(!s)fail('NOT_FOUND','ไม่พบสลิป');
      const prev=String(s.Status||'').toUpperCase();
      const tgt=slipTarget_(s.RefKind, s.RefID); const tst=tgt?String(tgt.obj.Status||'').toUpperCase():'';
      s.Status='REJECTED';
      const keep = tst==='CANCELLED' || (tst==='PAID' && prev!=='CONFIRMED');
      const r = keep ? null : recomputeTarget_(s.RefKind, s.RefID);
      logAct('rejectSlip',s.SlipID,'ปฏิเสธสลิป'+(keep?' (รายการปิดไปแล้ว — ไม่แตะสถานะ '+tst+')':''),actorOf(p));
      return Object.assign({ok:true, kept:keep},r||{}); },

    // notify a CASH payment (parent or Admin) for a bill/OT/prepay → PENDING_VERIFY with method=cash.
    // Admin later confirms and sets the actual payment date. kind = bill | ot | prepay.
    notifyCash: p => { const today=todayLocal();
      const mark=rec=>{ rec.PaymentMethod='cash'; rec.TransactionDate=stampLocal(); rec.Status='PENDING_VERIFY'; rec.VerifiedStatus='CASH'; rec.SlipAmount=Number(p.amount||rec.Amount||0); rec.SubmittedDate=today; };
      let rec,id;
      if(p.kind==='ot'){ rec=M.otDaily.find(x=>x.OTID===p.id); id=p.id; }
      else if(p.kind==='prepay'){ rec=M.prepayments.find(x=>x.PrepayID===p.id); id=p.id; }
      else { rec=M.payments.find(x=>x.BillingID===p.id); id=p.id; }
      if(!rec)fail('NOT_FOUND','ไม่พบรายการ'); mark(rec);
      logAct('notifyCash',id,'เงินสด '+(rec.SlipAmount||rec.Amount),actorOf(p));
      return Object.assign({},rec,{method:'cash'}); },

    // ---- daily OT (parent) ---- cancelled OT is not shown to the parent and never billed
    otDaily: p => M.otDaily.filter(o=>o.StudentID===p.studentId && o.Status!=='CANCELLED').sort((a,b)=>b.Date.localeCompare(a.Date)),

    // ---- Admin OT management (student late-pickup OT) ----
    // list a month's OT with the student's name + the rate actually used
    studentOtList: p => { const month=ym(p.month||todayLocal().slice(0,7));
      return M.otDaily.filter(o=>ym(o.Date)===month).sort((a,b)=>String(b.Date).localeCompare(String(a.Date))).map(o=>{
        const s=studentById(o.StudentID)||{};
        return { otId:o.OTID, date:o.Date, studentId:o.StudentID, name:s.NameTH, nameEN:s.NameEN,
          nick:s.Nickname, nickEN:s.NicknameEN, class:s.Class, endTime:studentEndTime(s),
          planEnd:o.PlanEnd, pickupTime:o.PickupTime, lateMinutes:Number(o.LateMinutes||0), hours:Number(o.Hours||0),
          amount:Number(o.Amount||0), status:o.Status||'UNPAID', rate:otRateFor(s),
          fullAmount:otFullOf_(o), discount:otDiscOf_(o,otFullOf_(o)),
          /* WHY IS A CHILD WHO OWES NOTHING ON THE OT SCREEN AT ALL?
           * Asked 2026-09-04: a child leaving at 16:00 picked up at 16:15 appeared here, and the
           * school's rule is that OT starts only after the grace window. Nothing was charged — the
           * row exists because a LATER time was recorded first and then corrected down, which
           * cancels the charge but deliberately KEEPS the row so the correction stays visible
           * (otUpsertForPickup_). The screen showed none of that: same "ยกเลิกแล้ว" pill as a
           * charge an admin killed by hand, and no mention of the grace window the row is inside.
           * Send the reason and the rule, so the row explains itself. */
          cancelledBy:o.CancelledBy||'', cancelNote:o.CancelNote||'',
          graceMinutes:Number(cfg.OTGraceMinutes||21),
          discountReason:o.DiscountReason||'', discountBy:o.DiscountBy||'' }; }); },
    // Teacher OT follow-up: outstanding student OT the teacher may act on. A homeroom teacher sees ONLY
    // the students in the class(es) they cover; a head teacher / Leader / Admin sees all. Grouped by
    // student with a running outstanding total so the teacher can chase payment or add a slip on behalf.
    teacherStudentOtList: p => { const me=staffById(p.staffId)||{};
      const covered=coveredClasses_(me).map(c=>c.ClassName);
      const seeAll = me.PositionLevel==='Admin'||me.PositionLevel==='Leader'||me.Role==='Admin';
      const canSee = s => seeAll || covered.indexOf(String(s.Class||''))>=0;
      const month = p.month ? ym(p.month) : null;   // null = every month (all outstanding)
      const rows=(M.otDaily||[]).filter(o=>{ if(month && ym(o.Date)!==month) return false;
        const s=studentById(o.StudentID); return s && canSee(s); })
        .sort((a,b)=>String(b.Date).localeCompare(String(a.Date)));
      const byStudent={};
      rows.forEach(o=>{ const s=studentById(o.StudentID)||{}; const sid=o.StudentID;
        const confirmed=sumSlips_('ot',o.OTID,['CONFIRMED']); const submitted=sumSlips_('ot',o.OTID,['SUBMITTED','PENDING_VERIFY']);
        const outstanding=OT_CLOSED[o.Status]?0:Math.max(0,Number(o.Amount||0)-confirmed);
        const g=byStudent[sid]||(byStudent[sid]={studentId:sid,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,class:s.Class,outstanding:0,items:[]});
        g.outstanding+=outstanding;
        g.items.push({otId:o.OTID,date:o.Date,pickupTime:o.PickupTime,planEnd:o.PlanEnd,hours:Number(o.Hours||0),
          amount:Number(o.Amount||0),status:o.Status||'UNPAID',confirmed,submitted,outstanding,
          fullAmount:otFullOf_(o),discount:otDiscOf_(o,otFullOf_(o))}); });
      const list=Object.keys(byStudent).map(k=>byStudent[k]).sort((a,b)=>b.outstanding-a.outstanding);
      return { seeAll, classes:covered, totalOutstanding:list.reduce((a,s)=>a+s.outstanding,0), students:list }; },
    // Teacher records a transfer slip for a student's OT on behalf of the parent — same slip pipeline
    // as payOT, but gated to students the teacher covers (a homeroom teacher can't pay another class's OT).
    teacherPayOT: p => { const me=staffById(p.staffId)||{}; const o=(M.otDaily||[]).find(x=>x.OTID===p.otId);
      if(!o)fail('NOT_FOUND','ไม่พบรายการ OT'); const s=studentById(o.StudentID)||{};
      const seeAll = me.PositionLevel==='Admin'||me.PositionLevel==='Leader'||me.Role==='Admin';
      const covered=coveredClasses_(me).map(c=>c.ClassName);
      if(!(seeAll || covered.indexOf(String(s.Class||''))>=0)) fail('NO_ACCESS','ครูดูแลได้เฉพาะนักเรียนในชั้นของตน');
      return recordSlip_('ot', p.otId, p); },
    // recompute from a corrected pickup time, and/or override the amount outright. PAID rows are locked.
    // Correct the pickup time and/or grant a goodwill discount. The charge (FullAmount) and the
    // waiver (Discount) are stored separately so a recompute can never wipe the discount, and so a
    // discount is always distinguishable from a miscalculation. Amount stays the NET payable, which
    // is what billing, slips and the parent's payables all read.
    adminUpdateOT: p => { const o=M.otDaily.find(x=>x.OTID===p.otId); if(!o)fail('NOT_FOUND','ไม่พบรายการ OT');
      if(o.Status==='PAID')fail('ALREADY_PAID','รายการนี้ชำระแล้ว แก้ไขไม่ได้');
      let full=otFullOf_(o), touched=false;
      // the row's own date, so a correction made later is still judged against the day it happened
      if(p.pickupTime){ const s=studentById(o.StudentID)||{}; const c=otFor(s,p.pickupTime,o.Date||'');
        o.PickupTime=p.pickupTime; o.PlanEnd=c.planEnd; o.LateMinutes=c.late; o.Hours=c.hours; full=c.amount; touched=true; }
      const had=otDiscOf_(o,otFullOf_(o));
      let disc=Math.min(had,full);                                  // a smaller charge caps an old discount
      if(p.discount!=null && p.discount!==''){ disc=Math.min(otNum_(p.discount),full); touched=true; }
      else if(p.amount!=null && p.amount!==''){ disc=Math.min(Math.max(0,full-otNum_(p.amount)),full); touched=true; }
      if(!touched){
        // nothing to change, but the row may still be mis-settled against its slips — heal it
        const healed=otResettle_(o); if(healed) return { otId:o.OTID, resettled:true, status:o.Status, amount:Number(o.Amount||0) };
        fail('BAD_INPUT','ไม่มีข้อมูลให้แก้ไข');
      }
      o.FullAmount=full; o.Discount=disc; o.Amount=Math.max(0,full-disc);
      if(disc!==had){ o.DiscountReason=disc>0?String(p.discountReason||'').slice(0,200):'';
        o.DiscountBy=disc>0?(p.staffId||p.adminId||'ADMIN'):''; o.DiscountAt=disc>0?todayLocal():''; }
      if(o.Status==='CANCELLED') o.Status='UNPAID';                  // editing revives a cancelled row
      // waiving the whole charge leaves nothing to collect — settled, not "owing 0"
      if(o.Amount===0){ o.Status='PAID'; o.PaidDate=o.PaidDate||todayLocal(); }
      // A row is only re-settled when a SLIP changes, never when the AMOUNT does. A parent who had
      // paid 100 against a 200 charge stayed PARTIAL after the discount made 100 the whole amount,
      // and finance kept listing them as owing. This is what makes the two screens agree.
      otResettle_(o);
      logAct(disc!==had?'otDiscount':'adminUpdateOT',o.OTID,'เต็ม '+full+' ลด '+disc+' สุทธิ '+o.Amount+(o.DiscountReason?' ('+o.DiscountReason+')':''),actorOf(p));
      return { otId:o.OTID, pickupTime:o.PickupTime, lateMinutes:o.LateMinutes, hours:o.Hours,
        fullAmount:full, discount:disc, amount:o.Amount, status:o.Status }; },
    adminCancelOT: p => { const o=M.otDaily.find(x=>x.OTID===p.otId); if(!o)fail('NOT_FOUND','ไม่พบรายการ OT');
      if(o.Status==='PAID')fail('ALREADY_PAID','รายการนี้ชำระแล้ว ยกเลิกไม่ได้');
      o.Status='CANCELLED'; logAct('adminCancelOT',o.OTID,'ยกเลิก OT',actorOf(p)); return {otId:o.OTID,status:'CANCELLED'}; },
    adminRestoreOT: p => { const o=M.otDaily.find(x=>x.OTID===p.otId); if(!o)fail('NOT_FOUND','ไม่พบรายการ OT');
      if(o.Status!=='CANCELLED')fail('BAD_INPUT','รายการนี้ไม่ได้ถูกยกเลิก');
      o.Status='UNPAID'; logAct('adminRestoreOT',o.OTID,'คืนค่า OT',actorOf(p)); return {otId:o.OTID,status:'UNPAID'}; },
    // attach OT slip → records a PAYMENT_SLIPS row, OT → PENDING_VERIFY (Admin confirms per slip)
    payOT: p => recordSlip_('ot', p.otId, p),

    calendar: () => M.calendar.concat((M.holidays||[]).map(h=>({date:h.Date,title:(h.NameTH||h.NameEN),titleEN:(h.NameEN||h.NameTH),type:'holiday'})),
        // the label the calendar prints. The config key and the type stay 'bigclean' — the day was
        // renamed on screen, not in the data (see BC_NAME in app.js)
        bigCleaningList_().map(d=>({date:d,title:'วันประชุม 👥',titleEN:'Meeting day 👥',type:'bigclean'})))
      .slice().sort((a,b)=>a.date.localeCompare(b.date)),
    // admin-managed Big Cleaning Days (read + add/remove) — stored in SCHOOL_CONFIG on GAS
    /**
     * Is the school open today, and if not, why?
     *
     * ONE answer, read by every screen that shows a check-in button — the parent's kid card and the
     * teacher's work-time card — so the button and the server can never disagree. The server refuses
     * a check-in on a closed day (assertSchoolOpen_ / parentCheckin); this is what lets the screen
     * say so instead of offering a button that will fail.
     * A Big Cleaning day is a WORKING day that happens to fall at the weekend, so it is NOT closed.
     */
    schoolDay: p => schoolDayFor_((p&&p.date)||todayLocal()),
    bigCleaningDays: () => ({ days: bigCleaningList_(), amount: Number(cfg.BigCleaningAmount||0),
      checkIn: bigCleaningIn_(), checkOut: bigCleaningOut_() }),
    addBigCleaning: p => { const l=bigCleaningList_(); if(p.date && l.indexOf(p.date)<0) l.push(p.date); cfg.BigCleaningDays=l.slice().sort(); return {ok:true,days:cfg.BigCleaningDays}; },
    removeBigCleaning: p => { cfg.BigCleaningDays=bigCleaningList_().filter(d=>d!==p.date); return {ok:true,days:cfg.BigCleaningDays}; },
    // newest created first, each row already told whether it is showing right now — so no screen has
    // to work the window out for itself (see annPhase_)
    announcements: () => M.announcements.slice().sort(annSort_)
      .map(a => Object.assign({}, a, { Phase: annPhase_(a), Active: annPhase_(a)==='live' })),

    // DSPM status for a student's current band (all items + status)
    /* A child who is not on the roll any more — withdrawn, or an id kept open in a tab that has since
     * been deleted — used to crash here: studentById returns undefined and .DOB threw a TypeError,
     * which reached the teacher as "INTERNAL" and told them nothing (4 of these in one day's log).
     * Say which child could not be found instead; the caller can act on that. */
    dspmStatus: p => { const s=studentById(p.studentId);
      if(!s) fail('NOT_FOUND','ไม่พบนักเรียนรายนี้ (อาจถูกย้ายหรือลาออกแล้ว)');
      const age=p.ageMonth??ageMonths(s.DOB);
      const band=M.dspmCriteria.filter(c=>c.AgeFrom<=age&&age<=c.AgeTo).sort((a,b)=>a.ItemNo-b.ItemNo);
      if(!band.length) fail('NO_CRITERIA',`ยังไม่มีเกณฑ์สำหรับอายุ ${age} เดือน`);
      const latest=latestByItem(p.studentId);
      return {studentId:p.studentId,ageMonth:age,ageLabel:band[0].AgeLabelTH,manualUrl:cfg.DspmManualUrl,
        // who judged it and when, plus the admin's note — the result alone does not say whose it is
        items:band.map(c=>{ const r=latest[c.ItemNo]||null;
          return {itemNo:c.ItemNo,skill:c.Skill,description:c.Description,descriptionEN:(M.dspmEN&&M.dspmEN[c.ItemNo])||'',
            result:r?r.Result:'ยังไม่ได้รับการทดสอบ', date:r?r.Date:'',
            // the nickname is how the school names its teachers; the full name stays for a report
            by:r?(r.TeacherName||''):'', byNick:r?signedBy_(r.TeacherID,r.TeacherName).nick:'', byLeft:!!(r&&signedBy_(r.TeacherID,r.TeacherName).left), at:r?(r.Timestamp||''):'',
            comment:r?(r.AdminComment||''):'', commentBy:r?(r.CommentBy||''):'', commentAt:r?(r.CommentAt||''):''}; })}; },

    /**
     * The two things about a child that nobody should have to go looking for: a BIRTHDAY this month,
     * and a DSPM assessment that has come due.
     *
     * One call, because both are "what needs attention about these children" and a screen that shows
     * one should not pay twice to show the other.
     *
     * SCOPE: an admin sees the whole school; a teacher sees the classes they actually cover. A head
     * teacher covers more, so they see more — the same rule the class list already uses.
     *
     * DSPM DUE means: this child's age falls in a band, and at least one item in that band has never
     * been given a real result. "ยังไม่ได้ประเมิน" is a real answer to record but NOT an assessment,
     * so it keeps the reminder up — which is the point of being able to record it.
     * Finish the band and the reminder goes, on its own, with nothing to dismiss.
     */
    studentAlerts: p => {
      const me = staffById(p&&p.staffId);
      const all = adminLike_(me) || String((p&&p.role)||'')==='Admin';
      const mine = all ? null : new Set(coveredClasses_(me).map(c=>c.ClassName));
      const kids = activeStudents().filter(s=>all || mine.has(s.Class));
      const month = ym((p&&p.month)||todayLocal());
      const mo = Number(month.slice(5,7));
      const thisYear = Number(month.slice(0,4));

      const birthdays = kids.filter(s=>{ const d=ymd(s.DOB); return d && Number(d.slice(5,7))===mo; })
        .map(s=>{ const d=ymd(s.DOB), day=Number(d.slice(8,10));
          return { studentId:s.StudentID, name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', nick:s.Nickname||'',
                   nickEN:s.NicknameEN||'', class:s.Class||'', dob:d, day,
                   turning: thisYear - Number(d.slice(0,4)) };})
        .sort((a,b)=>a.day-b.day || String(a.nick||a.name).localeCompare(String(b.nick||b.name)));

      const ASSESSED = { 'ผ่าน':1, 'ไม่ผ่าน':1 };
      const dspmDue = [];
      kids.forEach(s=>{
        const age = ageMonths(s.DOB);
        const band = (M.dspmCriteria||[]).filter(c=>c.AgeFrom<=age && age<=c.AgeTo);
        if(!band.length) return;                                  // no criteria for this age yet
        const latest = latestByItem(s.StudentID);
        const done = band.filter(c=>{ const r=latest[c.ItemNo]; return r && ASSESSED[r.Result]; }).length;
        if(done >= band.length) return;                           // finished — say nothing
        dspmDue.push({ studentId:s.StudentID, name:s.NameTH||s.Name||'', nameEN:s.NameEN||'',
          nick:s.Nickname||'', nickEN:s.NicknameEN||'', class:s.Class||'', ageMonth:age,
          ageLabel: band[0].AgeLabelTH||'', band: band[0].AgeFrom+'-'+band[0].AgeTo,
          done, total: band.length });
      });
      dspmDue.sort((a,b)=>String(a.class).localeCompare(String(b.class)) || a.ageMonth-b.ageMonth);
      return { month, scope: all?'school':'myClasses', birthdays, dspmDue,
               counts:{ birthdays:birthdays.length, dspmDue:dspmDue.length } };
    },

    // ---------- Teacher / staff ----------
    // classes a staff member is responsible for: Admin/Leader (or Classes='*') → all; else homeroom
    // (CLASSES.TeacherID) ∪ the explicit Classes list ∪ the class matching their Department.
    classList: p => { const s=staffById(p.staffId); const covered=coveredClasses_(s);
      let cls = p.className ? covered.find(c=>c.ClassName===p.className) : null;
      if(!cls) cls = covered[0] || M.classes[0];
      // today's attendance per student — the journal can only be filled once a child is checked IN,
      // and the on-behalf check-in button fades once IN/OUT is already recorded for the day.
      /* `date` is accepted so this can be ASKED ABOUT A DAY, rather than only ever answering for the
       * moment it happens to run. Every caller in the app omits it and gets today, exactly as before;
       * what it buys is a test of "who is on the list on a Wednesday" that does not depend on the
       * day the test is run — the trap that made two suites go red on a Saturday. */
      const today=ymd(p.date||todayLocal());
      const attOf=sid=>{ const a=M.studentAttendanceToday.find(x=>x.StudentID===sid);
        const h=M.studentCheckins.find(c=>c.StudentID===sid&&ymd(c.Date)===today)||{};
        // A child whose parent told us they are away today must not be checked in by mistake — the
        // leave itself is the record. Carry the type and reason so the class list can say why.
        const lv=studentLeaveToday_(sid);
        /* THE FACT AND THE TIME ARE TWO DIFFERENT QUESTIONS, and only the fact may decide whether a
         * teacher can work. Reported 2026-09-01: อิงใจ was 'อยู่ที่โรงเรียน' on the dashboard, but her
         * บันทึก button was dead on the class list and refreshing did nothing.
         *
         * Everything else in the app asks "is there a check-in event today?" — the dashboard
         * (`a?a.Status:'ABSENT'`) and the journal's own server-side guard (`a.Status==='IN'||'OUT'`).
         * This one line asked "...and do we also have a time string for it", so a row whose Time cell
         * came back blank read as NOT CHECKED IN. The server would have accepted the journal; only
         * the button refused it. Two definitions of the same fact in one engine, and the stricter one
         * was on the button.
         *
         * `checkedIn` is the fact. inTime/outTime stay exactly what they were — a time to print, or
         * '' when we do not have one — and a missing time now costs a label, not the teacher's day. */
        const seen = !lv.onLeave && a && (a.Status==='IN' || a.Status==='OUT');
        return Object.assign({status: lv.onLeave?'LEAVE':(a?a.Status:'NONE'),
          checkedIn: !!seen, pickedUp: !!(!lv.onLeave && a && a.Status==='OUT'),
          inTime:h.InTime||(a&&a.Status==='IN'?a.Time:'')||'', outTime:h.OutTime||(a&&a.Status==='OUT'?a.Time:'')||''}, lv); };
      /* A CHILD IS NOT ON THE LIST ON THEIR OWN DAY OFF. Asked 2026-08-30: "รายชื่อนักเรียนคนนี้
       * ไม่ถูกนับวันพุธ คุณครูไม่ต้องบันทึก". Leaving them on the list greyed out would still put a
       * name in front of a teacher who has nothing to do about it, and would still count against the
       * class's "everyone recorded?" total — so they come off it. */
      return {class:cls, classes:covered.map(c=>({className:c.ClassName,classNameEN:c.ClassNameEN||c.ClassName})),
        students:activeStudents().filter(s2=>s2.Class===cls.ClassName && !studentOffDay_(s2, today)).map(s2=>{ const at=attOf(s2.StudentID);
          /* the badge, not a class — see inSummerTerm_. The teacher sees this child in the room
           * they are actually in, with a label saying how long they are here for. */
          const _tm=termOn_(s2, today);
          return Object.assign({ageMonth:ageMonths(s2.DOB), attStatus:at.status,
            inToday:at.checkedIn||!!at.inTime, outToday:at.pickedUp||!!at.outTime,
            summer: !!_tm && String(_tm.Kind||'SUMMER').toUpperCase()==='SUMMER',
            summerLastDay: _tm ? shiftYmd_(_tm.To, -1) : '',
            inTime:at.inTime, outTime:at.outTime, onLeave:at.onLeave, leaveType:at.leaveType, leaveReason:at.leaveReason,
            noConsent:consentNo_(s2.StudentID)}, s2); }),
        // who is away today by standing arrangement, so the screen can say so instead of the class
        // silently being one child short
        offToday:activeStudents().filter(s2=>s2.Class===cls.ClassName && studentOffDay_(s2, today))
          .map(s2=>({studentId:s2.StudentID, nick:s2.Nickname||'', name:s2.NameTH||s2.Name||'', days:offDaysLabel_(s2)}))}; },
    /**
     * EVERY child this member of staff is responsible for, across EVERY class they cover — plus the
     * school's own list of class names.
     *
     * classList answers for ONE class at a time; that is right for a register (the class screen has
     * a switcher) and wrong for a form that just needs a NAME. The injury report used classList and
     * therefore offered only the first covered class, so ครูฟิล์ม, who looks after several rooms,
     * could not report an accident to a child in any of the others (2026-09-05). Reported names are
     * grouped by class so one dropdown can show which room each child is in.
     *
     * allClasses is what the school HAS (Nursery Baby/1/2/3/Premium), not what this person covers:
     * it fills the "เรียนชั้น" field on the official form, which is a fact about the child.
     */
    myStudents: p => { const s=staffById(p&&p.staffId)||{}; const covered=coveredClasses_(s);
      const names=covered.map(c=>String(c.ClassName));
      return { classes: covered.map(c=>({className:c.ClassName, classNameEN:c.ClassNameEN||c.ClassName})),
        allClasses: allClassObjs_().map(c=>String(c.ClassName)).filter(Boolean),
        // the raw student shape, so the screens' own nm()/ageYM(s.DOB) helpers keep working
        students: activeStudents().filter(x=>names.indexOf(String(x.Class||''))>=0)
          .map(x=>({StudentID:x.StudentID, NameTH:x.NameTH||x.Name||'', NameEN:x.NameEN||'',
            Nickname:x.Nickname||'', NicknameEN:x.NicknameEN||'', Class:x.Class||'',
            DOB:ymd(x.DOB||''), Gender:String(x.Gender||'')})) }; },
    // the class names this staff can pick between (used to show/hide a class switcher)
    myClasses: p => { const s=staffById(p.staffId); const covered=coveredClasses_(s);
      return {classes:covered.map(c=>({className:c.ClassName,classNameEN:c.ClassNameEN||c.ClassName})), all:covered.length===M.classes.length}; },
    myAttendanceToday: p => { const r=M.staffAttendanceToday.find(x=>x.StaffID===p.staffId);
      const me=staffById(p.staffId)||{};
      // the hours that apply TODAY, not the ones on the person's row — on a day the school reopens at
      // noon the teacher's card must say 12:00, or they will read 08:00 and think they are hours late
      const h=staffHoursOn_(p.staffId, todayLocal());
      const sch={CheckInTime:h.checkIn, CheckOutTime:h.checkOut};
      /* OT วันหยุด makes a closed day a working day FOR THIS PERSON. staffCheckin has known that
       * since 2026-08-21; the card that draws the button did not, so it kept printing
       * "วันนี้โรงเรียนหยุด" and there was no button to press (see holidayOTStaffInfo_). The card
       * cannot work this out from `schoolDay` — that answers for the school, not for one teacher —
       * so the answer travels with the person's own attendance. */
      /* Only asked on a day that IS shut to staff — OT วันหยุด cannot exist on any other
       * (assertHolidayDate_), and reading OT_RECORDS on every ordinary morning would put a whole
       * sheet on the teacher home screen's critical path for an answer that is always false. */
      const _hot=(h.dayOff||schoolDayFor_(todayLocal()).closed)
        ? (holidayOTStaffInfo_(todayLocal()).find(x=>String(x.staffId)===String(p.staffId))||null) : null;
      return {date:todayLocal(), schedule:sch, hours:h, checkIn:r?r.CheckIn:'', checkOut:r?r.CheckOut:'', late:r?r.Late||0:0, status:r?r.Status:'NONE',
        holidayOT:!!_hot, holidayOTAmount:_hot?_hot.amount:0, holidayOTNote:_hot?_hot.note:'',
        // before the first working day the buttons are locked and the date is shown instead
        notStarted:!staffStarted_(me), startDate:ymd(me.StartDate||''),
        manualIn:!!(r&&r.InManual&&String(r.InManual).toUpperCase()==='YES'), manualOut:!!(r&&r.OutManual&&String(r.OutManual).toUpperCase()==='YES')}; },
    // today + previous working days (with late status) for the teacher work-time card
    /**
     * One month of working time for every teacher: the day-by-day record, and the totals.
     *
     * The admin could see who is on leave (the approval calendar) and who is in TODAY (the dashboard),
     * but nowhere could they answer "how was this teacher's month" without reading the sheet. This
     * gives both halves the school asked for: a summary per person, and every day behind it.
     *
     * Late minutes and OT come from what was RECORDED on the day, against that day's schedule — a
     * Big Cleaning day has different hours, so recomputing them afterwards would quietly disagree
     * with the payslip. Days before someone started, weekends and holidays are not absences.
     */
    /**
     * One month of every class: how each child attended, and where they stand on growth and DSPM.
     *
     * The school had the pieces — today's attendance on the dashboard, absences in the leave
     * calendar, DSPM and growth one child at a time — but nothing that answers "how is Nursery 2
     * doing this month" on one page. This is that page, and it is what the PDF prints.
     *
     * CONSECUTIVE ABSENCE is the number the school actually acts on: a child missing several days in
     * a row is a phone call home, and counting it needs the days in order, skipping weekends and
     * holidays so a Friday-then-Monday absence reads as two in a row rather than four.
     */
    studentMonthReport: p => {
      { const me=staffById(p&&p.staffId); if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน'); }
      const month = ym((p&&p.month)||todayLocal().slice(0,7));
      const [Y,Mo] = month.split('-').map(Number);
      const days = new Date(Y, Mo, 0).getDate();
      const today = todayLocal();
      const hol={}; (M.holidays||[]).forEach(h=>{ const d=ymd(h.Date); if(d.slice(0,7)===month) hol[d]=1; });
      // the school days of this month, in order — the only days a child can be present or absent
      const schoolDays=[];
      for(let dd=1; dd<=days; dd++){
        const ds = Y+'-'+String(Mo).padStart(2,'0')+'-'+String(dd).padStart(2,'0');
        const dow = new Date(ds).getDay();
        if(dow===0||dow===6||hol[ds]||ds>today) continue;
        schoolDays.push(ds);
      }
      const inOn={}; (M.checkinStudent||[]).forEach(c=>{ const d=ymd(c.Date);
        if(d.slice(0,7)===month && String(c.Type).toUpperCase()==='IN') inOn[c.StudentID+'|'+d]=1; });
      const leaveOn={}; (M.studentLeaves||[]).forEach(l=>{ const d=ymd(l.Date);
        if(d.slice(0,7)===month) leaveOn[l.StudentID+'|'+d]={type:String(l.Type||''), reason:l.Reason||''}; });
      // 'ลาป่วย' vs anything else the school records; an unlabelled leave counts as ลากิจ
      const isSick = t => /ป่วย|sick/i.test(String(t||''));
      /* "ยังไม่ได้รับแจ้งจากผู้ปกครอง" (stored as ขาด) IS AN ABSENCE (ผู้พัฒนา 2026-12-29). It is filed in the
       * leave sheet, so it used to count as somebody having told us — and it reset the run, which hid the
       * very child this report exists to find: the one nobody has explained. */
      const isUntold = t => leaveTypeTH_(t)==='ขาด';

      // month, not today: a child who finished on the 15th still has a September to report on
      const rows = enrolledStudents(month).map(s=>{
        let present=0, absent=0, sick=0, personal=0, run=0, worstRun=0, lastAbsent='';
        // days this child could actually have attended — the report says how many, because
        // "ขาด 0" for a child who joined on the 22nd means something different from "ขาด 0"
        // for one who has been here all month
        let owed=0;
        schoolDays.forEach(ds=>{
          /* THE FIRST DAY HAS NOT COME YET.
           *
           * Reported 2026-08-26: น้องเอ็นเจ, whose first day was the 22nd, was listed as
           * "ขาด 16 · ขาดต่อเนื่อง 16 · ต้องติดตาม" — 16 being exactly the school days BEFORE they
           * started. The child had not missed anything; they had not arrived.
           *
           * studentNotStarted_ is the rule the check-in guard, the class roster and the billing all
           * already use. This screen was the one place still counting from the first of the month,
           * and it is the screen that decides whose parents get chased.
           */
          if(studentNotStarted_(s, ds)) { run=0; return; }
          // a child on temporary leave for that day is not expected in, so it is not an absence
          if(studentPaused_(s, ds)) { run=0; return; }
          /* ...NOR ON THEIR OWN REGULAR DAY OFF. A child who comes four days a week must not read as
           * "ขาด 4 · ขาดต่อเนื่อง 4 · ต้องติดตาม" by the end of a month for coming exactly as agreed.
           * `owed` is below this line on purpose: a day they never owed cannot be a day they missed,
           * and the denominator has to agree with the numerator or the percentage is a fiction. */
          if(studentOffDay_(s, ds)) { run=0; return; }
          /* TODAY IS NOT OVER. A child who has not been dropped off by the time an admin opens this
           * at 09:00 is not absent — they are on their way. The staff version of this screen has
           * always refused to call today an absence (status TODAY); the children's did not, so a
           * class report read one absence heavier every morning, and a child two days behind was
           * shown as three and crossed the "ต้องติดตาม" line on nothing at all.
           *
           * The run is NOT reset, only left alone: a real five-day run that is still going must not
           * read as four because today has not finished. Arriving today still counts as present. */
          owed++;   // counted BEFORE the today rule: they were due in today, we just do not know yet
          if(ds===today && !inOn[s.StudentID+'|'+ds] && !leaveOn[s.StudentID+'|'+ds]) return;
          if(inOn[s.StudentID+'|'+ds]) { present++; run=0; return; }
          const lv=leaveOn[s.StudentID+'|'+ds];
          if(lv && !isUntold(lv.type)){ if(isSick(lv.type)) sick++; else personal++; run=0; return; }
          absent++; run++; if(run>worstRun){ worstRun=run; } lastAbsent=ds;
        });
        const g=(M.growthRecords||[]).filter(r=>r.StudentID===s.StudentID)
          .sort((a,b)=>String(a.Date).localeCompare(String(b.Date)));
        const last=g[g.length-1]||null;
        // DSPM: how many of the items for this child's age have been assessed, and how many passed
        const age=ageMonths(s.DOB);
        const band=(M.dspmCriteria||[]).filter(c=>c.AgeFrom<=age&&age<=c.AgeTo);
        const latest=latestByItem(s.StudentID);
        let done=0, pass=0;
        band.forEach(c=>{ const r=latest[c.ItemNo]; if(!r||!r.Result||r.Result==='ยังไม่ได้รับการทดสอบ') return;
          done++; if(/ผ่าน|pass/i.test(String(r.Result)) && !/ไม่ผ่าน|not/i.test(String(r.Result))) pass++; });
        const _t=termOn_(s); const summer=!!_t && String(_t.Kind||'SUMMER').toUpperCase()==='SUMMER';
        const summerTo=summer?ymd(_t.To||''):'';
        return {studentId:s.StudentID, name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', nick:s.Nickname||'', nickEN:s.NicknameEN||'',
          class:s.Class||'', ageMonth:age, paused:studentPaused_(s),
          // ...and say so on the row, so a short month reads as a late start rather than a mystery
          notStarted:studentNotStarted_(s), startDate:ymd(s.EnrollDate||''), schoolDays:owed,
          present, absent, sick, personal, maxConsecutive:worstRun, lastAbsent,
          weight:last?Number(last.Weight)||0:0, height:last?Number(last.Height)||0:0, measuredAt:last?ymd(last.Date):'',
          /* ☀️ SUMMER CHILDREN ARE NOT ASSESSED AND ARE NOT COUNTED (school, 2026-10-12).
           * They were assessed when they graduated; a DSPM band for a four-week stay is a form
           * nobody needs filled in, and an incomplete one would sit in the head teacher's pending
           * count for ever. A total of 0 is what every other "nothing due" row already looks like,
           * so nothing downstream has to learn a new case. */
          summer, summerTo,
          dspmTotal:summer?0:band.length, dspmDone:summer?0:done, dspmPass:summer?0:pass};
      });

      // grouped by class, because that is the unit a teacher and a head teacher think in
      const byClass={};
      rows.forEach(r=>{ const c=r.class||'(ยังไม่จัดชั้น)'; (byClass[c]=byClass[c]||[]).push(r); });
      const classes=Object.keys(byClass).map(c=>{
        const list=byClass[c];
        const sum=k=>list.reduce((a,x)=>a+(x[k]||0),0);
        return {className:c, count:list.length, students:list,
          present:sum('present'), absent:sum('absent'), sick:sum('sick'), personal:sum('personal'),
          watch:list.filter(x=>x.maxConsecutive>=3).length,
          noGrowth:list.filter(x=>!x.measuredAt).length,
          dspmPending:list.filter(x=>x.dspmTotal>0 && x.dspmDone<x.dspmTotal).length};
      });
      return {month, schoolDays:schoolDays.length, today, classes,
        totals:{students:rows.length, present:rows.reduce((a,x)=>a+x.present,0), absent:rows.reduce((a,x)=>a+x.absent,0),
          sick:rows.reduce((a,x)=>a+x.sick,0), personal:rows.reduce((a,x)=>a+x.personal,0),
          watch:rows.filter(x=>x.maxConsecutive>=3).length}}; },
    /** Your OWN month. Same rows as the admin's view, narrowed to you — see staffAttendanceMonth. */
    myAttendanceMonth: p => H.staffAttendanceMonth(Object.assign({}, p, {onlySelf:true})),
    staffAttendanceMonth: p => {
      // EVERYONE's working time is not a teacher's business — admin (or a read-only Observer) only.
      // Your own is a different question, and the answer is yes: onlySelf narrows this to the caller.
      { const me=staffById(p&&p.staffId); if(!adminLike_(me) && !(p&&p.onlySelf)) fail('NO_PERMISSION','เฉพาะแอดมิน'); }
      /* A MONTH IS JUST A RANGE. It was hard-coded as one — the loop counted 1..daysInMonth and every
       * lookup filtered on .slice(0,7) — so "this week" and "this year" could not be asked at all,
       * and each screen that wanted them was going to invent its own arithmetic. Pass `from`/`to`
       * for any span; pass `month` (or nothing) and it behaves exactly as it always did.
       * `day` stays the day OF THE MONTH, because the calendar lays its cells out by it. */
      const month = ym((p&&p.month)||todayLocal().slice(0,7));
      const [Y,Mo] = month.split('-').map(Number);
      const mFrom = Y+'-'+String(Mo).padStart(2,'0')+'-01';
      const mTo = Y+'-'+String(Mo).padStart(2,'0')+'-'+String(new Date(Y,Mo,0).getDate()).padStart(2,'0');
      const from = (p&&p.from) ? ymd(p.from) : mFrom;
      const to   = (p&&p.to)   ? ymd(p.to)   : mTo;
      const inRange = d => !!d && d>=from && d<=to;
      const dayList = []; {
        const stop=new Date(to+'T00:00:00');
        for(let d=new Date(from+'T00:00:00'); d<=stop; d.setDate(d.getDate()+1))
          dayList.push(d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'));
      }
      const days = dayList.length;
      const today = todayLocal();
      /* A HALF-DAY HOLIDAY IS STILL A WORKING DAY.
       *
       * Reported 2026-08-26: August read "ต้องมาทำงาน 20 วัน" where the school counts 21. The
       * meeting day was in it all along — what was missing was 19/08, a holiday that only ran
       * 07:00–12:00 (the power cut). Everybody was in that afternoon, and the target said they owed
       * the school nothing that day.
       *
       * `hol` is what a cell PRINTS; `holAll` is whether the school was shut. They were the same
       * object, so every question ("is this a working day", "is this person absent") got the
       * whole-day answer for a day that was only half off — the exact distinction schoolDayFor_
       * already draws with `closedAllDay`, which this had not been taught.
       */
      const hol = {}, holAll = {};
      (M.holidays||[]).forEach(h=>{ const d=ymd(h.Date); if(!inRange(d)) return;
        hol[d]=h.NameTH||h.NameEN||'วันหยุด';
        const hs=cfgTime_(h.StartTime,''), he=cfgTime_(h.EndTime,'');
        if(!(hs||he)) holAll[d]=1;                         // blank times = the whole day, as always
        else hol[d] += ' ('+(hs||'00:00')+'-'+(he||'23:59')+')';
      });
      const bc = {}; bigCleaningList_().forEach(s=>{ const d=ymd(s); if(inRange(d)) bc[d]=1; });
      /**
       * DAYS THE SCHOOL EXPECTS PEOPLE IN — the target the whole summary is measured against.
       *
       * Asked for 2026-08-24: "สรุปเป็นโจทย์คือวันที่ต้องมาทำงาน เช่น เดือน 8 ต้องมาทำงาน 21 วัน
       * ไม่นับเสาร์อาทิตย์และวันหยุดของโรงเรียน แต่นับวัน Meeting ให้เป็นวันทำงานด้วย".
       *
       * Weekday, minus the school's holidays, PLUS a Meeting day — which is a working day that
       * happens to fall on a Saturday, and is the whole reason this cannot be counted by looking at
       * the calendar. The school's decision: ONE target for everybody, with leave reported in its
       * own column rather than quietly reducing what a person owed.
       *
       * `toDate` stops the month accusing anybody of being behind at 09:00 on the 12th: days that
       * have not happened yet are in the target but not yet in what is owed.
       */
      /* 🔴 THE SCHOOL DID NOT ALWAYS HAVE A CLOCK.
       *
       * Reported 2026-10-05: "คุณครูที่อยู่ในระบบตั้งแต่แรก จะขาดงาน 125 วัน เราขึ้นระบบกับวันที่เริ่มให้
       * ใช้งานจริง คนละวันกัน".
       *
       * A teacher who started in 2024 owes every working day of 2026 by this calculation, and there
       * is no CHECKIN_STAFF row for any day before the school began clocking in — so every one of
       * them came out as ABSENT. Not a rounding error: a hundred and twenty-five accusations against
       * somebody with a clean record, on the screen their pay is decided from.
       *
       * `staffStarted_` could not fix it: that is when the PERSON started, and the question here is
       * when the SCHOOL started. Two different dates, and only one of them is on the staff row.
       *
       * The date is derived from the data itself — the earliest clock-in anybody has — so it is
       * right without anybody being asked, and an admin can override it when the first week was a
       * trial that should not count. Applied HERE rather than in the yearly screen, because the
       * monthly screen has exactly the same hole for exactly the same reason. */
      const since = attendanceSince_();
      const requiredDates = dayList.filter(ds=>{
        if(since && ds < since) return false;             // before the school kept any record at all
        /* ORDER IS THE SCHOOL'S DECISION, and it is the other way round from schoolDayFor_ on
         * purpose: a holiday declared over a meeting day CANCELS it (test_required_days pins this),
         * so nobody owes a day the school has since closed. Do not "fix" this to match
         * schoolDayFor_ — that helper answers "is the door open right now", which is a different
         * question from "did this person owe us this day". */
        if(holAll[ds]) return false;                         // the school is shut ALL day
        if(bc[ds]) return true;                              // ...unless it called everybody in
        const g = new Date(ds+'T00:00:00').getDay();
        return g!==0 && g!==6;
      });
      const requiredToDate = requiredDates.filter(ds=>ds<today).length;
      // approved leave, expanded across its date range so a 3-day leave marks all three days
      const leaveOn = {};
      (M.leaves||[]).filter(l=>String(l.Status||'').toUpperCase()==='APPROVED').forEach(l=>{
        const s=ymd(l.StartDate), e=ymd(l.EndDate||l.StartDate); if(!s) return;
        for(let d=new Date(s); ymd(d.toISOString?d.toISOString():d)<=e; d.setDate(d.getDate()+1)){
          const ds=ymd(d.toISOString?d.toISOString():d); if(!inRange(ds)) continue;
          leaveOn[l.StaffID+'|'+ds]={type:l.Type||'ลา', half:halfDay_(l.HalfDay), reason:l.Reason||''};
        }
      });
      const hist={}; (M.staffAttendanceHistory||[]).forEach(h=>{ const d=ymd(h.Date); if(inRange(d)) hist[h.StaffID+'|'+d]=h; });
      const yes=v=>!!(v&&String(v).toUpperCase()==='YES');
      /* OT HOURS THAT SURVIVED APPROVAL.
       *
       * The hours on a CHECKIN_STAFF row are what the clock-out computed, before anybody decided
       * anything about them. An OT the leader or the admin REJECTED still sat in the month's total —
       * "OT 15 ชม." for a teacher who was told no. The OT_RECORDS row is where the decision lives, so
       * the month reads its hours from there: approved and pending count, rejected does not.
       * A HOLIDAY OT is a lump sum with no hours behind it (v257) and adds nothing here.
       */
      /* ...and the OT the month is made of, DAY BY DAY.
       *
       * "OT 14 ชม." was a total with nothing behind it: no way to see which days it came from, how
       * many hours each was, or whether the school had said yes to them. A figure on a payslip that
       * cannot be traced to days is a figure that has to be trusted. Every row is carried through
       * (rejected ones too, marked as such) so the screen can show the whole story and the total can
       * be checked against it.
       *
       * OT วันหยุด is a lump sum with no hours behind it (v257), so it adds nothing to the HOURS —
       * but it is still work that was done and money that was agreed, and the day it falls on must
       * say so. On 22/08/26 ครูจอย's per-person month printed a blank Saturday for a day she had
       * been paid ฿500 to work: the combined calendar knew, and her own page did not.
       */
      const otOn={}, otRowsOn={}, holOtOn={};
      (M.otRecords||[]).forEach(r=>{ const d=ymd(r.Date); if(!inRange(d)) return;
        const k=r.StaffID+'|'+d, st=String(r.Status||'').toUpperCase(), holi=isHolidayOT_(r);
        (otRowsOn[k]=otRowsOn[k]||[]).push({otId:r.OTRecordID||'', date:d, kind:holi?'HOLIDAY':'DAILY',
          hours:Number(r.Hours)||0, amount:Number(r.Amount)||0, status:st, note:String(r.Note||''),
          counted: !holi && st!=='REJECTED'});
        if(holi){ if(st!=='REJECTED') holOtOn[k]={amount:(holOtOn[k]?holOtOn[k].amount:0)+(Number(r.Amount)||0), note:String(r.Note||'')}; return; }
        if(st==='REJECTED') return;
        otOn[k]=(otOn[k]||0)+(Number(r.Hours)||0); });

      // onlySelf → just the caller, and someone who is exempt from clocking in still gets their own
      // (mostly empty) month rather than a screen that looks broken
      const self = !!(p && p.onlySelf);
      const people = M.staff
        .filter(s=>!self || String(s.StaffID)===String(p.staffId))
        /* 🔴 SOMEBODY EXEMPT FROM CLOCKING IN IS STILL PART OF THE MONTH (2026-10-12).
         *
         * They used to be filtered out entirely, so the admin's monthly screen simply had no row
         * for them — which reads as "this person does not work here" rather than "this person
         * does not clock in". The school asked for the opposite: "ให้ใส่ป้ายกำกับไว้ และนับวันมา
         * ทำงานปกติเหมือนคุณครูทุกคน".
         *
         * An Admin account is still left out: it manages the system, it does not work a shift —
         * see the long note on requiresCheckin_. */
        .filter(s=>!staffEnded_(s) && (self || requiresCheckin_(s) || exemptCheckin_(s)))
        .map(s=>{
          const rows=[], missingOut=[], otDays=[]; let present=0, lateDays=0, lateMin=0, leaveDays=0, absent=0, ot=0;
          let holOtDays=0, holOtAmount=0;
          for(let di=0; di<dayList.length; di++){
            const ds = dayList[di], dd = Number(ds.slice(8,10));
            const dow = new Date(ds).getDay();
            /* 🗓️ "OFF" is per PERSON now (atomWorkday_): a weekend for most, and for somebody with their own week
             * every day that is not one of theirs — ครูเอสเธอร์'s Fridays read วันหยุด, not ขาด. Same answer as before
             * for everybody without one: Monday–Friday plus a Big Cleaning day. */
            const weekend = !worksOn_(s, ds);
            // someone who had not started yet is simply not part of this month
            const beforeStart = !staffStarted_(s, ds);
            /* 🗓️ a leave counts only on this person's working days (ผอ. 11 ธ.ค.: ทุกคน) — a Saturday, a school holiday or
             * one of their own days off inside a leave reads as what it is, not as a day of leave */
            const lv = (!weekend && !holAll[ds] && leaveOn[s.StaffID+'|'+ds]) || null;
            let inT='', outT='', lt=0, oth=0, manual=false;
            if(ds===today){ const a=(M.staffAttendanceToday||[]).find(x=>x.StaffID===s.StaffID);
              if(a){ inT=a.CheckIn||''; outT=a.CheckOut||''; lt=Number(a.Late||0); manual=yes(a.InManual)||yes(a.OutManual); } }
            else { const h=hist[s.StaffID+'|'+ds];
              if(h){ inT=h.In||''; outT=h.Out||''; lt=Number(h.Late||0); manual=yes(h.InManual)||yes(h.OutManual); } }
            // ...and the OT hours come from the DECISION, not from what the clock-out worked out
            oth = otOn[s.StaffID+'|'+ds] || 0;
            let status;
            if(beforeStart) status='BEFORE';
            // on temporary leave: not here, and not counted as anything — see staffPaused_
            else if(staffPaused_(s, ds)) status='PAUSED';
            else if(inT) status='IN';
            /* 🔴 EXEMPT FROM CLOCKING IN = PRESENT ON A WORKING DAY, not absent (2026-10-12).
             *
             * There is no CHECKIN_STAFF row for somebody who was told not to make one, so every
             * working day of theirs fell through to ABSENT. The school's rule is that they are here
             * like everybody else — "นับวันมาทำงานปกติเหมือนคุณครูทุกคน" — so the day counts, with
             * no time against it, and the badge on the row says why there is no time.
             *
             * Below the leave test on purpose: an exempt person who files a leave is on leave that
             * day, which is a thing they can still do. */
            else if(exemptCheckin_(s) && !lv && !holAll[ds] && !weekend && ds<=today && !(since&&ds<since)) status='EXEMPT';

            else if(lv) status='LEAVE';
            // ...and the same distinction here: a day the school was shut for a MORNING is a day
            // somebody was expected in, so not turning up is an absence like any other. The cell
            // still prints the holiday's name (below) — it just no longer excuses the day.
            else if(holAll[ds]) status='HOLIDAY';
            else if(weekend) status='OFF';
            /* ...and the same answer as "had not started yet" for a WORKING day before the SCHOOL
             * began clocking in. BEFORE already means "not part of this record", which is exactly
             * what it is: there is no check-in row because nobody was asked to make one yet.
             *
             * 🔴 LAST, NOT FIRST. Put above the weekend and holiday tests it swallowed them — a
             * Saturday in January came out BEFORE instead of OFF, and the calendar stopped saying
             * why a day was empty. A check-in that DOES exist before the date still reads IN, up at
             * the top, because a record is a record whatever the cut-off says.
             *
             * Taking these days out of requiredDates alone was not enough: the target dropped to 24
             * while the count underneath it stayed at 195 absences. Both sides, or neither. */
            else if(since && ds < since) status='BEFORE';
            else if(ds>today) status='FUTURE';
            // Today is not over. Someone who has not checked in by the time an admin opens this is
            // not yet an absence — the dashboard is where "who is missing right now" belongs, and
            // counting it here would put a red mark against a teacher at 07:30.
            else if(ds===today) status='TODAY';
            else status='ABSENT';
            /* CAME IN AND NEVER CLOCKED OUT. The month read "ครบ" for ก้อย while two of her days —
             * 07/08 and 19/08 — had an arrival and no departure. A day with no end time has no OT
             * and no hours behind it, and nobody was told: not her, not the head teacher, not the
             * admin. It is only counted once the day is OVER, because an open day at 15:00 is
             * simply someone still at work. */
            const openDay = (status==='IN') && !outT && ds < today;
            if(openDay) missingOut.push(ds);
            /* The OT total is the sum of the APPROVED-OT days, full stop — not "the OT on days that
             * also have a check-in row". An OT the admin entered by hand for a day with no punch
             * (adminAddOT takes any date) was silently missing from the month while appearing on the
             * payslip. Now the total and the day-by-day breakdown below it are the same arithmetic. */
            ot += oth;
            if(status==='IN'){ present++; if(lt>0){ lateDays++; lateMin+=lt; } }
            /* A HALF-DAY LEAVE ON A DAY THEY CAME IN (ผอ. 2026-11-29: ครูก้อย ลากิจครึ่งวัน 6/11, in 06:49 out 12:23).
             * The clock-in made the day IN and the leave was never looked at again, so the month read "ลา 0"
             * and the diligence box was ticked for her. The day is both: present, and half a day of leave. */
            if(status==='IN' && lv && lv.half) leaveDays += 0.5;
            // counted as a day worked, with no clock reading behind it — never late, never absent
            else if(status==='EXEMPT') present++;
            else if(status==='LEAVE') leaveDays += (lv&&lv.half) ? 0.5 : 1;
            else if(status==='ABSENT') absent++;
            // the day's OT, in full — including a holiday lump sum, which has no hours and is still
            // the reason somebody was at work on a Saturday
            /* ...AND THE CLOCK TIMES BEHIND EACH ONE. Asked 2026-09-29 for the payroll screen:
             * "สรุปข้อมูล OT เพิ่มไปด้วยเลยว่ามีชั่วโมง วันไหนบ้าง เวลาเท่าไหร่ - เท่าไหร่".
             * "OT 2 ชม. on 14/09" is still a figure to be trusted; "17:00–19:05" is one that can be
             * checked against what the teacher remembers working. planEnd is the END OF THIS
             * PERSON'S SHIFT ON THAT DAY (staffHoursOn_ — so a Big Cleaning day or a half-day
             * holiday reports its own hours, not today's), which is where the overtime starts.
             * Only computed for days that actually have an OT row. */
            const _otRows = otRowsOn[s.StaffID+'|'+ds] || [];
            if(_otRows.length){ let _pe=''; try{ _pe=staffHoursOn_(s.StaffID, ds).checkOut||''; }catch(e){}
              _otRows.forEach(r=>{ r.in=inT; r.out=outT; r.planEnd=_pe; }); }
            _otRows.forEach(r=>otDays.push(r));
            const _hot = holOtOn[s.StaffID+'|'+ds] || null;
            if(_hot){ holOtDays++; holOtAmount += _hot.amount; }
            rows.push({date:ds, day:dd, status, in:inT, out:outT, late:lt, otHours:oth, manual, missingOut:openDay,
              holidayOT:_hot?_hot.amount:0, holidayOTNote:_hot?_hot.note:'',
              holiday:hol[ds]||'', bigCleaning:!!bc[ds],
              leaveType:lv?lv.type:'', leaveHalf:lv?lv.half:'', leaveReason:lv?lv.reason:''});
          }
          return {staffId:s.StaffID, name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', nick:s.Nickname||'', nickEN:s.NicknameEN||'',
            dept:s.Department||'', startDate:ymd(s.StartDate||''),
            /* The target, and this person's share of it. It is the SAME target for everybody (the
             * school's decision) — except that somebody who had not started yet, or had already
             * left, cannot owe the days either side of their employment. When those differ from the
             * school's figure the screen says so rather than printing a shortfall nobody owes. */
            requiredDays: requiredDates.length,
            requiredToDate,
            /* 🏷️ WHY THIS ROW LOOKS THE WAY IT DOES — said on the row, not left to be guessed.
             *
             * Both of these read as "0/0 *" before today, which tells an admin nothing: a person
             * exempt from clocking in and a person on temporary leave looked identical to each
             * other and to a data error. The target arithmetic was already right (owesDay_ drops
             * paused days, so a teacher paused from the 16th still has the 1st–15th counted) —
             * what was missing was the sentence explaining it. */
            exemptCheckin: exemptCheckin_(s),
            /* 🔴 ...AND THE THIRD REASON A ROW READS 0/0, which the first version of this still did
             * not explain: somebody whose start date is after the end of the period being looked at.
             * Asked on 2026-10-12 about one such row — and the honest answer was that the screen
             * could not say, so somebody had to go and open the staff record to find out.
             *
             * There are only three ways to owe nothing (owesDay_), so naming all three means a 0/0
             * row can always account for itself. An unexplained zero on the screen somebody's pay is
             * discussed from is the thing to remove, not to get better at interpreting. */
            startDate: ymd(s.StartDate||''),
            startsLater: !!ymd(s.StartDate||'') && !requiredDates.some(ds=>staffStarted_(s, ds)),
            endedInRange: !!ymd(s.EndDate||'') && requiredDates.some(ds=>staffEnded_(s, ds)),
            endDate: ymd(s.EndDate||''),
            paused: staffPaused_(s),
            pausedInRange: requiredDates.some(ds=>staffPaused_(s, ds)),
            pauseFrom: ymd(s.PauseFrom||''), pauseTo: ymd(s.PauseTo||''), pauseReason: s.PauseReason||'',
            myRequiredDays: requiredDates.filter(ds=>owesDay_(s,ds)).length,
            myRequiredToDate: requiredDates.filter(ds=>ds<today && owesDay_(s,ds)).length,
            present, lateDays, lateMinutes:lateMin, leaveDays, absent, otHours:Math.round(ot*100)/100,
            // what the "OT n ชม." total is actually made of, so it can be checked rather than trusted
            otDays:otDays.sort((a,b)=>a.date.localeCompare(b.date)),
            holidayOTDays:holOtDays, holidayOTAmount:holOtAmount,
            missingOut:missingOut.length, missingOutDays:missingOut, days:rows};
        });
      return {month, from, to, daysInMonth:days, today,
        // the answer to "เดือน 8 ต้องมาทำงานกี่วัน", once, for the whole screen
        requiredDays:requiredDates.length, requiredToDate, requiredDates,
        holidays:Object.keys(hol).map(d=>({date:d,name:hol[d]})), bigCleaning:Object.keys(bc),
        missingOut:people.filter(x=>x.missingOut>0).map(x=>({staffId:x.staffId,nick:x.nick,nickEN:x.nickEN,name:x.name,days:x.missingOutDays})),
        staff:people}; },
    /**
     * Days somebody clocked IN and never clocked OUT — the thing the monthly screen used to call
     * "ครบ". Answered on its own so the teacher's home card, the admin's alert and the evening digest
     * all ask the same question rather than three approximations of it.
     *
     * `staffId` narrows it to one person (a teacher may only ask about themselves; the check is the
     * caller's, since a teacher's own home screen is the main user of this).
     */
    /* ===== ONE PERSON'S YEAR ======================================================================
     * Asked 2026-10-05 after the annual-review survey: "แสดงเป็น Dashboard Performance รายคน แสดง
     * Chart / วันที่มาทำงาน Total กับ จำนวนวันที่มาจริง / จำนวนและประวัติวันลา - สาย / สรุปจำนวนรายได้
     * รายคนและเงินสะสม".
     *
     * EVERY FIGURE HERE ALREADY EXISTED, scattered across three screens that each answer a month at a
     * time. This is not new arithmetic — it is the same arithmetic asked over a year and for one
     * person, which is the shape the question actually has when somebody's pay is being decided.
     *
     * ONE PASS, NOT TWELVE. staffAttendanceMonth takes from/to for any span (that is why it was
     * generalised), so a year costs one walk of the calendar rather than twelve monthly calls — on a
     * backend that runs one execution at a time, the difference is a usable screen and an unusable
     * one. The per-month breakdown the chart needs is folded out of the day rows it returns.
     *
     * TARGET, NOT CALLER. `targetId` is separate from `staffId` on purpose: applyIdentity_ forces
     * staffId to the signed-in person for every non-admin, so a shared field would mean a teacher
     * could never be looked at by an admin and an admin could never look at themselves. Same shape
     * as orgMoveTeacher. A non-admin may only ever ask about themselves, checked here.
     */
    /**
     * 🔴 EVERY TEACHER'S YEAR, IN ONE REQUEST.
     *
     * URGENT, 2026-10-07 evening. The annual-review screen fetched staffPerformance ONCE PER TEACHER,
     * in a `for` loop with an `await` in it — nine sequential round trips. The server work is nothing
     * (measured: 8ms each) but on this backend a round trip is 3 to 30 seconds, so opening สรุปรายปี
     * cost 30 seconds at the median and over four minutes at p95.
     *
     * AND IT DID NOT ONLY COST THE PERSON WHO OPENED IT. The web app runs as its owner, so Apps
     * Script gives the WHOLE SCHOOL one execution at a time. Nine queued executions is nine slots
     * nobody else can have — and at 18:06 on 2026-10-07 four teachers could not clock out. The ops
     * screen in their report had this very screen listed on it.
     *
     * So: one call, one answer, same arithmetic — this delegates to staffPerformance itself rather
     * than reimplementing it, because those are somebody's pay figures and a second copy of that
     * sum is a second thing to get wrong.
     *
     * WHO is decided by the CLIENT (reviewStaff), not duplicated here — otherwise "who is in the
     * review" would be two rules that can disagree. Capped, because a list is an input.
     * One person failing returns an error row rather than taking the other eight down with it.
     */
    staffPerformanceAll: p => {
      p = p || {};
      const me = staffById(p.staffId) || {};
      if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const year = String(p.year || todayLocal().slice(0,4));
      const ids = (Array.isArray(p.targetIds) ? p.targetIds : []).map(String).filter(Boolean).slice(0, 60);
      if(!ids.length) fail('BAD_INPUT','ต้องระบุรายชื่อพนักงาน');
      return ids.map(id => {
        try { return H.staffPerformance({ staffId: p.staffId, targetId: id, year }); }
        catch(e){ return { staffId: id, error: String((e && e.message) || e) }; }
      });
    },
    staffPerformance: p => {
      p = p || {};
      const me = staffById(p.staffId) || {};
      const target = String(p.targetId || p.staffId || '');
      const isAdmin = adminLike_(me);
      if(!isAdmin && String(target) !== String(p.staffId)) fail('NO_PERMISSION','ดูข้อมูลของพนักงานคนอื่นไม่ได้');
      const st = staffById(target); if(!st || !st.StaffID) fail('NOT_FOUND','ไม่พบพนักงาน');

      const year = String(p.year || todayLocal().slice(0,4));
      const from = ymd(p.from || (year+'-01-01'));
      const to   = ymd(p.to   || (year+'-12-31'));

      /* The attendance walk, for this person alone. onlySelf narrows to p.staffId — which is the
       * CALLER — so it is only usable when the caller is the person being asked about. An admin
       * looking at somebody else takes the whole-school answer and picks the row, which is what the
       * monthly screen has always done. */
      const selfView = String(target) === String(p.staffId);
      const att = H.staffAttendanceMonth(selfView
        ? { staffId: p.staffId, from, to, onlySelf: true }
        : { staffId: p.staffId, from, to });
      const row = ((att.staff)||[]).find(x => String(x.staffId) === String(target)) || null;

      /* MONTH BY MONTH, folded out of the day rows — the chart needs a shape the eye can read, and
       * "required vs actually here" is the pair the whole screen is about. A day that has not
       * happened yet is in neither: counting the rest of the year as absence would make every
       * review before December look like a disaster. */
      const months = {};
      const mOf = ds => String(ds).slice(0,7);
      const bump = (ds, k, n) => { const m=mOf(ds); (months[m]=months[m]||{month:m, required:0, present:0, absent:0, leave:0, late:0, lateMinutes:0, otHours:0, missingOut:0})[k] += (n==null?1:n); };
      const today = todayLocal();
      /* 🔴 EVERY HEADLINE IS "TO DATE", INCLUDING THE ONES THAT ARE NOT THE TARGET.
       *
       * `required` was already cut at today (the rest of the year is not absence), and `present` was
       * taken from the whole range — so a day recorded in the future, which an admin correcting a
       * time can create, counted as attendance against a target that did not include it. Measured on
       * the first fixture: present 197 of required 195, and a progress bar past 100%.
       *
       * So the two sides of the comparison are now counted by the SAME rule, from the same walk.
       * Future rows are still in `days` for the calendar; they are simply not in the score. */
      const upto = ds => ds < today;
      /* 🔴 THIS PERSON'S YEAR, NOT THE SCHOOL'S.
       *
       * `att.requiredDates` is the school's calendar, the same list for everybody. Counted straight,
       * a teacher who joined in June was measured against January — months of "absence" from before
       * she worked here, which is the same fault as the 125 days v419 fixed for the school as a
       * whole, one level down. Reported 2026-10-07.
       *
       * owesDay_ is the rule the monthly screen's myRequiredDays already used, now shared so the two
       * cannot drift. The school-wide floor (attendanceSince_) is ALREADY out of requiredDates before
       * this runs, so the two compose and the later of the two dates wins — which is precisely the
       * two-part answer asked for: the day the system began, and each person's own first day. */
      const mine = ds => owesDay_(st, ds);
      let present=0, absent=0, lateDays=0, lateMinutes=0, otHours=0, missingOut=0;
      (att.requiredDates||[]).forEach(ds => { if(upto(ds) && mine(ds)) bump(ds,'required'); });
      ((row&&row.days)||[]).forEach(d => {
        if(!upto(d.date)) return;
        if(d.status==='IN'){ bump(d.date,'present'); present++;
          if(Number(d.late||0)>0){ bump(d.date,'late'); bump(d.date,'lateMinutes',Number(d.late)); lateDays++; lateMinutes+=Number(d.late); } }
        else if(d.status==='ABSENT'){ bump(d.date,'absent'); absent++; }
        if(Number(d.otHours||0)>0){ bump(d.date,'otHours', Number(d.otHours)); otHours+=Number(d.otHours); }
        if(d.missingOut){ bump(d.date,'missingOut'); missingOut++; }
      });
      /* 🔴 LEAVE IS COUNTED FROM THE LEAVE RECORDS, NOT FROM THE CALENDAR.
       *
       * The day-by-day view marks a day LEAVE only when there is no check-in — right for a calendar
       * (somebody who came in was here, whatever the paperwork says) and wrong for a review, where
       * the question is "how many days of leave did this person take" and the answer is the one the
       * entitlement was deducted from. The first fixture showed the gap plainly: "ลา 0" printed
       * directly above a list of three approved leaves, which reads as a broken screen.
       *
       * So both the headline and the chart are expanded from LEAVE_REQUEST — one source, so the
       * number above the list can never contradict the list. */
      let leaveDays=0;
      (M.leaves||[]).filter(l=>String(l.StaffID)===String(target)
          && String(l.Status||'').toUpperCase()==='APPROVED').forEach(l=>{
        const s0=ymd(l.StartDate||''), e0=ymd(l.EndDate||l.StartDate||'')||ymd(l.StartDate||''); if(!s0) return;
        const half = halfDay_(l.HalfDay) ? 0.5 : 1;
        /* 🔴 THE LOOP COUNTS IN LOCAL DAYS, AND SO DOES ITS CONDITION.
         * It was `new Date(s+'T00:00:00')` (local midnight) tested with `.toISOString()` (UTC) — one
         * day behind in any timezone ahead of UTC, so every leave ran one iteration too long. A
         * two-day leave was counted as three, and a half-day as a whole extra half: 2.5 days of
         * leave came out as 4. The same trap that put สิงหาคม on a September payslip, and it is
         * found the same way — by counting a fixture whose answer is known. */
        for(let dt=new Date(s0+'T00:00:00'); ; dt.setDate(dt.getDate()+1)){
          const ds=dt.getFullYear()+'-'+String(dt.getMonth()+1).padStart(2,'0')+'-'+String(dt.getDate()).padStart(2,'0');
          if(ds > e0) break;
          if(ds<from || ds>to || !upto(ds)) continue;
          bump(ds,'leave',half); leaveDays+=half;
        }
      });
      leaveDays=Math.round(leaveDays*2)/2;

      /* THE MONEY, from the slips that were actually issued — never recomputed. A review screen that
       * re-derives pay would eventually disagree with the slip the person was paid on, and the slip
       * is the document they signed for. ContributionAccum is read from the LAST slip in range
       * because it is a running total, not a monthly amount. */
      const slips = (M.payroll||[]).filter(x => String(x.StaffID)===String(target))
        .filter(x => { const m=ym(x.Month); return m >= mOf(from) && m <= mOf(to); })
        .sort((a,b)=>String(ym(a.Month)).localeCompare(String(ym(b.Month))));
      const n_ = v => Number(v||0);
      const pay = slips.map(x => ({ month: ym(x.Month),
        base:n_(x.BaseSalary), diligence:n_(x.DiligenceTotal), childRate:n_(x.ExtraChildAmount),
        trainingCert:n_(x.TrainingCertAmount), otEvening:n_(x.OTEvening), otHoliday:n_(x.OTHoliday),
        otCarry:n_(x.OTCarry), holidayBonus:n_(x.HolidayBonus), other:n_(x.OtherIncome),
        gross:n_(x.GrossIncome), socialSecurity:n_(x.SocialSecurity), contribution:n_(x.Contribution),
        deductions:n_(x.TotalDeductions), net:n_(x.NetPay),
        position:String(x.Position||''), paid:!!String(x.PaidDate||'').trim() }));
      const sum = k => Math.round(pay.reduce((a,x)=>a+x[k],0)*100)/100;
      const matchRate = Number(cfg.ContributionMatchRate!=null?cfg.ContributionMatchRate:1);
      const ownContrib = sum('contribution');
      const lastSlip = slips.length ? slips[slips.length-1] : null;

      /* EVERY LEAVE, with its dates and its type — "ลา 7 วัน" is a number to be trusted; seven dated
       * rows with reasons is one that can be checked against what anybody remembers. */
      const overlaps = (s,e) => !(e < from || s > to);
      const leaves = (M.leaves||[]).filter(l => String(l.StaffID)===String(target))
        .filter(l => { const s=ymd(l.StartDate||''), e=ymd(l.EndDate||l.StartDate||''); return s && overlaps(s, e||s); })
        .map(l => ({ leaveId:l.LeaveID, type:leaveTypeTH_(l.Type),
          rawType:String(l.Type||''), from:ymd(l.StartDate), to:ymd(l.EndDate||l.StartDate),
          days:Number(l.Days)||0, half:halfDay_(l.HalfDay), reason:String(l.Reason||''),
          status:String(l.Status||'') }))
        .sort((a,b)=>String(b.from).localeCompare(String(a.from)));
      /* 🔴 THE BREAKDOWN IS THE SAME COUNT, SPLIT — not a second one.
       * It summed the record's own `Days` field, which does not know about HalfDay: a half day
       * recorded as Days=1 made the chips add up to 3 under a headline of 2.5. Two numbers for one
       * fact, on the screen where somebody's leave is being discussed. Both now come from the same
       * per-date expansion, so they cannot disagree by construction. */
      const leaveByType = {};
      (M.leaves||[]).filter(l=>String(l.StaffID)===String(target)
          && String(l.Status||'').toUpperCase()==='APPROVED').forEach(l=>{
        const s0=ymd(l.StartDate||''), e0=ymd(l.EndDate||l.StartDate||'')||ymd(l.StartDate||''); if(!s0) return;
        const half = halfDay_(l.HalfDay) ? 0.5 : 1, ty = leaveTypeTH_(l.Type);
        for(let dt=new Date(s0+'T00:00:00'); ; dt.setDate(dt.getDate()+1)){
          const ds=dt.getFullYear()+'-'+String(dt.getMonth()+1).padStart(2,'0')+'-'+String(dt.getDate()).padStart(2,'0');
          if(ds > e0) break;
          if(ds<from || ds>to || !upto(ds)) continue;
          leaveByType[ty]=Math.round(((leaveByType[ty]||0)+half)*2)/2;
        }
      });

      // ...and every LATE arrival, dated, for the same reason
      const lates = ((row&&row.days)||[]).filter(d=>d.status==='IN' && Number(d.late||0)>0)
        .map(d=>({ date:d.date, minutes:Number(d.late||0), in:d.in||'' }))
        .sort((a,b)=>String(b.date).localeCompare(String(a.date)));

      const monthList = Object.keys(months).sort().map(m=>months[m]);
      return {
        staffId: target, name: st.NameTH||st.Name||'', nameEN: st.NameEN||'', nick: st.Nickname||'',
        nickEN: st.NicknameEN||'', position: st.Position||'', level: st.PositionLevel||'',
        dept: st.Department||'', startDate: ymd(st.StartDate||''), endDate: ymd(st.EndDate||''),
        year, from, to, today,
        /* THE HEADLINE PAIR: what was expected OF THIS PERSON, and what actually happened.
         *
         * `required` was the school's own calendar, identical for everybody, so a teacher who joined
         * in June was scored against January and read as months absent. It is now their own — the
         * same owesDay_ rule the monthly screen uses, and the same one the per-month chart above was
         * just filtered by, so the bars and the headline cannot disagree.
         *
         * The school's figure is still here, named for what it is: the annual screen prints it so an
         * admin can see that somebody's smaller target is their start date and not a mistake. */
        required: (att.requiredDates||[]).filter(ds=>ds<today && mine(ds)).length,
        requiredWhole: (att.requiredDates||[]).filter(ds=>mine(ds)).length,
        schoolRequired: (att.requiredDates||[]).filter(ds=>ds<today).length,
        schoolRequiredWhole: (att.requiredDates||[]).length,
        // kept: the monthly screen's own per-person count, computed from the staff row rather than
        // re-derived here. The two must match, and test_staff_performance asserts that they do.
        myRequired: row?row.myRequiredToDate:0,
        present, absent, leaveDays, lateDays, lateMinutes, missingOut,
        otHours: Math.round(otHours*100)/100, holidayOTDays: row?row.holidayOTDays:0,
        months: monthList, pay,
        income: { base:sum('base'), diligence:sum('diligence'), childRate:sum('childRate'),
          trainingCert:sum('trainingCert'), ot:Math.round((sum('otEvening')+sum('otHoliday')+sum('otCarry'))*100)/100,
          holidayBonus:sum('holidayBonus'), other:sum('other'),
          gross:sum('gross'), deductions:sum('deductions'), net:sum('net'),
          socialSecurity:sum('socialSecurity') },
        fund: { own: ownContrib, employer: Math.round(ownContrib*matchRate*100)/100,
          addedThisPeriod: Math.round(ownContrib*(1+matchRate)*100)/100,
          // the running total the school owes this person, as of the latest slip in range
          accum: lastSlip ? n_(lastSlip.ContributionAccum) : n_(st.ContributionOpening),
          accumAsOf: lastSlip ? ym(lastSlip.Month) : '', matchRate },
        leaves, leaveByType, lates,
        slipCount: slips.length
      }; },
    staffMissingCheckout: p => {
      const month = ym((p&&p.month)||todayLocal().slice(0,7));
      const d = H.staffAttendanceMonth({month, staffId:(p&&p.staffId)||'', onlySelf:true});
      const list = (d.missingOut||[]).filter(x=>!p||!p.staffId||String(x.staffId)===String(p.staffId));
      return { month, count:list.reduce((a,x)=>a+x.days.length,0), staff:list }; },
    recentAttendance: p => {
      // per DAY, not per person: a half-day holiday or a Big Cleaning day two days ago had different
      // hours, and re-measuring those mornings against today's shift is how a teacher's own history
      // card ended up disagreeing with what was recorded on the day
      const lateOf=(hhmm,onDate)=>{ if(!hhmm)return 0; const h=staffHoursOn_(p.staffId,onDate);
        if(h.dayOff||h.offDay) return 0;
        const raw=Math.max(0,toMin(hhmm)-toMin(h.checkIn)); return Math.max(0, raw-h.grace); };
      const yes=v=>!!(v&&String(v).toUpperCase()==='YES');
      const today=M.staffAttendanceToday.find(x=>x.StaffID===p.staffId);
      const out=[{date:todayLocal(), checkIn:today?today.CheckIn:'', checkOut:today?today.CheckOut:'', late:today?today.Late||0:0, status:today?today.Status:'NONE', manualIn:yes(today&&today.InManual), manualOut:yes(today&&today.OutManual)}];
      M.staffAttendanceHistory.filter(h=>h.StaffID===p.staffId).sort((a,b)=>b.Date.localeCompare(a.Date)).slice(0,3)
        .forEach(h=>out.push({date:h.Date, checkIn:h.In||'', checkOut:h.Out||'', late:lateOf(h.In,h.Date), status:h.In?'IN':'ABSENT', manualIn:yes(h.InManual), manualOut:yes(h.OutManual)}));
      return out; },
    staffCheckin: p => { const _me=staffById(p.staffId)||{};
      if(!staffStarted_(_me)) fail('NOT_STARTED','วันแรกของการทำงานคือ '+ymd(_me.StartDate||'')+' — ยังลงเวลาไม่ได้');
      const hrs=staffHoursOn_(p.staffId, todayLocal());
      // On a day the school reopens at noon, clocking in opens 15 minutes before it does — see
      // atomStaffHours_. Outside that, a closed school still refuses.
      /* OT วันหยุด opens the day for the person who was given it, and for nobody else. The money was
       * agreed as a LUMP SUM, so the punch is a record of when they were here — not a second thing to
       * be paid for: no lateness (a holiday has no shift to be late for) and no hourly OT on top.
       * The school's decision, 2026-08-21. */
      const holOT=hasHolidayOT_(p.staffId, todayLocal());
      if(!holOT){
        if(hrs.dayOff) fail('SCHOOL_CLOSED','วันนี้เป็นวันหยุดของโรงเรียน — ไม่ต้องลงเวลา');
        assertSchoolOpen_(null, false, hrs.openFrom);
      }
      const d=geo(p.lat,p.lng,p.acc); const t=new Date();
      // A Big Cleaning day is worked to ITS OWN hours, and a half-day holiday moves the start to the
      // moment the school opens. Both live in atomStaffHours_, so lateness has ONE definition.
      // Grace is SUBTRACTED, not a threshold: 15 minutes of grace and an arrival 40 minutes after the
      // start is 25 minutes late, not 40. The engine used to treat it as a threshold and Apps Script
      // (handleStaffCheckin, which is what runs live) subtracted it — the two agreed only because the
      // school's grace was 0. Raising it to 15 for a reopening would have made them differ by the
      // grace itself, on the very rows that decide a month's เบี้ยขยัน.
      const raw=lateVs(hrs.checkIn,t); const late=(holOT||hrs.offDay)?0:Math.max(0, raw-hrs.grace);   // 🗓️ a day off: time only
      let r=M.staffAttendanceToday.find(x=>x.StaffID===p.staffId);
      if(!r){r={StaffID:p.staffId,CheckIn:'',CheckOut:'',Status:'NONE',Late:0};M.staffAttendanceToday.push(r);} r.CheckIn=timeLocal();r.Late=late;r.Status='IN';
      return {time:r.CheckIn,lateMinutes:late,rawLate:raw,distance:d,holidayOT:holOT}; },
    /* Clocking OUT is never refused, on any day. Someone who is here and going home must be able to
     * say so — an afternoon closure (13:00–17:00) used to trap every teacher who was already at work,
     * leaving the day with no end time at all. The school's decision, 2026-08-18. */
    staffCheckout: p => { const d=geo(p.lat,p.lng,p.acc); const t=new Date();
      const _h=staffHoursOn_(p.staffId, todayLocal()), outT=_h.checkOut;
      const _otOff=!otEnabled_(staffById(p.staffId));   // 🗓️ คิด OT unticked → no OT on any day
      // A day already paid as a LUMP SUM produces no hourly OT — the punch records when they were
      // here, it does not price it a second time.
      const holOT=hasHolidayOT_(p.staffId, todayLocal());
      const ot=(holOT||_otOff)?0:Math.max(0,(t.getHours()*60+t.getMinutes())-toMin(outT));
      // OT rule: ≥OTRoundUpMinutes (50) within an hour rounds up to a full hour
      let r=M.staffAttendanceToday.find(x=>x.StaffID===p.staffId); if(!r)fail('NOT_CHECKED_IN','ยังไม่ได้ลงเวลาเข้างาน'); r.CheckOut=timeLocal();r.Status='OUT';r.OTHours=otHoursRule(ot);
      /* ⏪ ...and the other side of that same subtraction — see handleStaffCheckout in Checkin.gs for
       * why the punch is saved BEFORE anyone is asked anything. */
      const earlyMin = (holOT||_h.offDay)?0:Math.max(0, toMin(outT)-(t.getHours()*60+t.getMinutes()));
      let earlyGate = parseInt(cfg.EarlyLeaveMinutes==null?30:cfg.EarlyLeaveMinutes,10);
      if(isNaN(earlyGate)||earlyGate<0) earlyGate=30;
      return {time:r.CheckOut,otHours:r.OTHours,otMinutes:ot,distance:d,holidayOT:holOT,
              earlyMinutes:earlyMin, earlyGate, early: earlyMin>=earlyGate && earlyGate>0, planOut:outT}; },
    // submit=false → DRAFT (editable, parent not notified); submit=true → sent to the parent and locked
    submitJournal: p => { const date=p.date||todayLocal();
      const submit = p.submit===true || String(p.submit)==='true';
      // the daily journal can only be filled once the child has been checked IN that day (teacher
      // must confirm attendance first). Only enforced for today; back-filling past days is allowed.
      if(date===todayLocal()){ const a=M.studentAttendanceToday.find(x=>x.StudentID===p.studentId);
        const inToday=a&&(a.Status==='IN'||a.Status==='OUT'); if(!inToday) fail('NOT_CHECKED_IN','ยังไม่ได้เช็คอินนักเรียนวันนี้ — กรุณาเช็คอินก่อนจึงจะบันทึกสมุดรายวันได้'); }
      const i=M.journals.findIndex(x=>x.StudentID===p.studentId&&ymd(x.Date)===date);
      if(i>=0 && jStatus_(M.journals[i])==='SUBMITTED') fail('JOURNAL_LOCKED','บันทึกของวันที่ '+date+' ส่งให้ผู้ปกครองแล้ว แก้ไขไม่ได้');
      if(submit && !p.Mood) fail('MISSING_FIELDS','กรุณาเลือกอารมณ์ (Mood)');
      // 🔒 ข้อ 7.3-3: the family said no to pictures in the journal — refused here, not only hidden on screen
      if(['Photo1','Photo2','Photo3'].some(k=>isPhotoData_(p[k])) && consentOf_(p.studentId).photoJournal==='NO')
        fail('NO_CONSENT','ผู้ปกครองไม่ยินยอมให้ใช้รูปบุตรในบันทึกประจำวัน — บันทึกได้โดยไม่แนบรูป');
      const now=stampLocal();
      // store sheet-cased keys — the payload carries studentId/staffId/date, the record needs StudentID/TeacherID/Date.
      // TeacherID keeps the original author when someone else (an admin after unlocking) edits the entry.
      const rec=Object.assign({},p,{Date:date,StudentID:p.studentId,
        TeacherID:(i>=0&&M.journals[i].TeacherID)||p.staffId,
        ParentComment:(i>=0&&M.journals[i].ParentComment)||'',  // preserve the parent's comment across teacher edits
        TeacherReply:(i>=0&&M.journals[i].TeacherReply)||'',     // preserve the teacher's reply too
        Status:submit?'SUBMITTED':'DRAFT',UpdatedAt:now,SubmittedAt:submit?now:''});
      delete rec.staffId; delete rec.studentId; delete rec.date; delete rec.submit;
      const out={updated:i>=0,submitted:submit,status:rec.Status,submittedAt:rec.SubmittedAt,updatedAt:now};
      if(i>=0) M.journals[i]=rec; else M.journals.push(rec);
      return out; },
    /**
     * 🔴 SEND SEVERAL DAILY REPORTS AT ONCE — WITHOUT REWRITING ONE OF THEM.
     *
     * Asked 2026-10-08: "เพิ่ม Check Box ให้คุณครูติ๊กเพื่อส่งบันทึกทีละหลายคนได้ … เพื่อลดการ Request
     * ในการส่งข้อมูลเด็กทีละคน หากเจอ Error หรือโหลดนาน จะทำให้ขั้นตอนนี้ใช้เวลานานมาก". A teacher with
     * twelve children was buying twelve round trips at the end of the day, on a backend where each
     * one costs 3 to 30 seconds and is a turn nobody else in the school can have (see v426).
     *
     * 🔴 WHY THIS IS NOT submitJournal IN A LOOP. submitJournal REPLACES the whole row from its
     * payload — every field, every meal, the photos. A bulk call carrying only "please send these"
     * would therefore have blanked every draft it touched. This one never looks at the payload for
     * content: it finds the row that is already there and flips its status in place. The only thing
     * it can change about a report is whether the family can see it.
     *
     * WHAT IT REFUSES, per child, without taking the others down:
     *   · no entry for that day at all   — there is nothing to send;
     *   · already sent                   — saying so beats sending it twice;
     *   · no Mood                        — the one field submitJournal has always required.
     * The screen disables the box for the first case, but the rule lives here, because a screen is
     * not a gate.
     */
    submitJournalsMany: p => {
      p = p || {};
      const me = staffById(p.staffId) || {};
      const date = ymd(p.date || todayLocal());
      const ids = (Array.isArray(p.studentIds) ? p.studentIds : []).map(String).filter(Boolean).slice(0, 60);
      if(!ids.length) fail('BAD_INPUT','ยังไม่ได้เลือกนักเรียน');
      lateSendWindow_(date, todayLocal());
      /* Scoped to the classes this person actually covers. The single-child route has never checked
       * this, and widening it now is not the job — but a BULK action has a bigger blast radius than
       * a tap, and this is exactly the set the screen offers anyway. */
      const mine = {}; (coveredClasses_(me)||[]).forEach(c=>{ mine[String(c.ClassName)]=1; });
      const anyClass = adminLike_(me) || headTeacher_(me);
      const out = { date, sent: [], skipped: [] };
      ids.forEach(sid => {
        const st = studentById(sid);
        if(!st){ out.skipped.push({studentId:sid, reason:'NOT_FOUND'}); return; }
        if(!anyClass && !mine[String(st.Class||'')]){ out.skipped.push({studentId:sid, reason:'NOT_MY_CLASS'}); return; }
        const i = (M.journals||[]).findIndex(x=>String(x.StudentID)===sid && ymd(x.Date)===date);
        if(i<0){ out.skipped.push({studentId:sid, reason:'NO_JOURNAL'}); return; }
        if(jStatus_(M.journals[i])==='SUBMITTED'){ out.skipped.push({studentId:sid, reason:'ALREADY_SENT'}); return; }
        if(!String(M.journals[i].Mood||'').trim()){ out.skipped.push({studentId:sid, reason:'MISSING_MOOD'}); return; }
        const now = stampLocal();
        M.journals[i].Status='SUBMITTED'; M.journals[i].SubmittedAt=now; M.journals[i].UpdatedAt=now;
        out.sent.push({studentId:sid, submittedAt:now});
      });
      return out; },
    /**
     * 🔴 THE HEAD TEACHER TAKES A REPORT BACK FROM THE FAMILY.
     *
     * Asked in the same breath: "ในกรณีของหัวหน้าครูหากรายงานมีการส่งไปแล้ว สามารถใช้ฟังก์ชันนี้ส่งกลับ
     * ให้แก้ไข จะเป็นการดึงบันทึกของนักเรียนคนนั้นกลับมาจากผู้ปกครอง และส่งแจ้งเตือนคุณครูที่บันทึก".
     *
     * A SEPARATE ROUTE AND A SEPARATE BUTTON, on the school's decision (2026-10-08). Sending a
     * report to a family and taking one back from them are opposite acts, and one control that did
     * whichever the row happened to need is a control whose effect you cannot see before you press
     * it. This one UNPUBLISHES: the family loses sight of a report they may already have read.
     *
     * The author is returned so the caller can tell them — a report that quietly reappears as a
     * draft, with nobody told, is work that never gets done. The content is untouched, as with
     * unlockJournal: only the status moves.
     */
    recallJournalsMany: p => {
      p = p || {};
      const me = staffById(p.staffId) || {};
      if(!headTeacher_(me) && !adminLike_(me)) fail('NO_PERMISSION','เฉพาะหัวหน้าครูและแอดมิน');
      const date = ymd(p.date || todayLocal());
      const ids = (Array.isArray(p.studentIds) ? p.studentIds : []).map(String).filter(Boolean).slice(0, 60);
      if(!ids.length) fail('BAD_INPUT','ยังไม่ได้เลือกนักเรียน');
      const out = { date, recalled: [], skipped: [] };
      ids.forEach(sid => {
        const i = (M.journals||[]).findIndex(x=>String(x.StudentID)===sid && ymd(x.Date)===date);
        if(i<0){ out.skipped.push({studentId:sid, reason:'NO_JOURNAL'}); return; }
        if(jStatus_(M.journals[i])!=='SUBMITTED'){ out.skipped.push({studentId:sid, reason:'NOT_SENT'}); return; }
        M.journals[i].Status='DRAFT'; M.journals[i].SubmittedAt='';
        const st = studentById(sid) || {};
        out.recalled.push({ studentId:sid, teacherId:String(M.journals[i].TeacherID||''),
          nick: st.Nickname || st.NameTH || sid });
      });
      return out; },
    /**
     * 🔓 PAST REPORTS WAITING FOR THE TEACHER (ผอ. 2026-11-15). An unlocked (or recalled, or never
     * sent) report for an earlier day is a DRAFT the family cannot see until somebody sends it again —
     * and nothing on the teacher's screen said so. This lists them for the teacher's home card:
     * drafts dated before today, within `days` (default 30), for the children this person covers
     * (a head teacher, a Leader and an Admin get the school — the same scope as absenceReport).
     * Read-only; the content is not sent, only who and which day.
     */
    journalDraftsPending: p => { p=p||{}; if(!p.staffId) return [];   // staff only — a family session carries no staffId
      const today=todayLocal(); const back=Math.max(1,Math.min(120,Number(p.days)||30));
      const d0=new Date(today+'T00:00:00'); d0.setDate(d0.getDate()-back);
      const from=d0.getFullYear()+'-'+String(d0.getMonth()+1).padStart(2,'0')+'-'+String(d0.getDate()).padStart(2,'0');
      const me=p.staffId?staffById(p.staffId):null;
      const whole=!me || adminLike_(me) || me.PositionLevel==='Leader' || headTeacher_(me);
      const mine=whole?null:(coveredClasses_(me)||[]).map(c=>c.ClassName);
      const act={}; activeStudents().forEach(s=>{ if(whole || mine.indexOf(s.Class)>=0) act[s.StudentID]=s; });
      return (M.journals||[]).filter(x=>{ const d=ymd(x.Date); return act[x.StudentID] && d<today && d>=from && jStatus_(x)!=='SUBMITTED'; })
        .map(x=>{ const s=act[x.StudentID]; return {studentId:x.StudentID, date:ymd(x.Date), nick:s.Nickname||s.NameTH||x.StudentID,
          class:s.Class||'', teacherId:String(x.TeacherID||''), updatedAt:x.UpdatedAt||''}; })
        .sort((a,b)=>a.date.localeCompare(b.date)||String(a.nick).localeCompare(String(b.nick),'th')); },
    // admin-only (ADMIN_ONLY guard on GAS): reopen a submitted entry for correction. It returns to
    // DRAFT, so it also leaves the parent's view until a teacher submits it again.
    unlockJournal: p => { const date=p.date||todayLocal();
      const i=M.journals.findIndex(x=>x.StudentID===p.studentId&&ymd(x.Date)===date);
      if(i<0) fail('NOT_FOUND','ยังไม่มีบันทึกของวันที่ '+date);
      M.journals[i].Status='DRAFT'; M.journals[i].SubmittedAt='';
      return {studentId:p.studentId,date,status:'DRAFT'}; },
    dspmCriteria: p => H.dspmStatus(p),
    // Admin DSPM-criteria management (all rows for the editor). On GAS the mutations are in-place
    // ROUTES (DspmAdmin.gs); these serve MOCK. Identify a row by (ItemNo, Track).
    dspmAllCriteria: () => (M.dspmCriteria||[]).slice().sort((a,b)=>Number(a.ItemNo)-Number(b.ItemNo))
      .map(r=>({AgeFrom:r.AgeFrom,AgeTo:r.AgeTo,AgeLabelTH:r.AgeLabelTH,ItemNo:r.ItemNo,Skill:r.Skill,Description:r.Description,DescriptionEN:r.DescriptionEN,Method:r.Method,PassCriteria:r.PassCriteria,Track:r.Track||'Teacher'})),
    saveDspmCriteria: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const d=p.data||{}; const track=d.Track||p.track||'Teacher'; const key=(p.itemNo!=null)?p.itemNo:d.ItemNo;
      let r=(key!=null)?(M.dspmCriteria||[]).find(x=>Number(x.ItemNo)===Number(key)&&String(x.Track||'Teacher')===String(track)):null;
      if(r){ ['AgeFrom','AgeTo','AgeLabelTH','Skill','Description','DescriptionEN','Method','PassCriteria'].forEach(k=>{ if(d[k]!==undefined)r[k]=(k==='AgeFrom'||k==='AgeTo')?(Number(d[k])||0):d[k]; }); r.Track=track; return {ok:true,itemNo:Number(r.ItemNo),updated:true}; }
      let mx=0; (M.dspmCriteria||[]).forEach(x=>{const n=Number(x.ItemNo)||0; if(n>mx)mx=n;});
      const rec=Object.assign({ItemNo:mx+1,Track:track},d); rec.AgeFrom=Number(rec.AgeFrom)||0; rec.AgeTo=Number(rec.AgeTo)||0;
      (M.dspmCriteria=M.dspmCriteria||[]).push(rec); return {ok:true,itemNo:rec.ItemNo,updated:false}; },
    deleteDspmCriteria: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const track=p.track||'Teacher'; const i=(M.dspmCriteria||[]).findIndex(x=>Number(x.ItemNo)===Number(p.itemNo)&&String(x.Track||'Teacher')===String(track));
      if(i<0)fail('NOT_FOUND','ไม่พบเกณฑ์'); M.dspmCriteria.splice(i,1); return {ok:true}; },
    /**
     * A result is not just a tick — it is SOMEONE'S JUDGEMENT, ON A DAY. The row now carries who
     * made it and the moment it was recorded, so a parent (or a nurse, or the next teacher) reading
     * it in six months can tell whose opinion they are looking at without decoding a staff id.
     * A re-assessment appends; the latest wins, and the earlier one keeps its own name and time.
     */
    submitAssessment: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียนรายนี้'); const age=ageMonths(s.DOB); const id='DA-'+String(Date.now()).slice(-4); let n=0;
      const who=staffById(p.staffId)||{}; const at=stampLocal();
      p.results.forEach(r=>{ if(r.result==='nottested'){ // remove any existing latest for this item (mark not tested)
          M.assessments=M.assessments.filter(a=>!(a.StudentID===p.studentId&&a.ItemNo===r.itemNo)); return; }
        const norm=(r.result==='pass'||r.result==='ผ่าน')?'ผ่าน':(r.result==='fail'||r.result==='ไม่ผ่าน')?'ไม่ผ่าน':(r.result==='notenrolled'||r.result==='ยังไม่เข้าโรงเรียน')?'ยังไม่เข้าโรงเรียน':null; if(!norm)return;
        const sk=(M.dspmCriteria.find(c=>c.ItemNo===r.itemNo)||{}).Skill||'';
        M.assessments.push({AssessmentID:id,StudentID:p.studentId,AgeMonth:age,ItemNo:r.itemNo,Skill:sk,Result:norm,
          Date:todayLocal(), TeacherID:p.staffId||'', TeacherName:who.NameTH||who.Name||'', Timestamp:at,
          AdminComment:'', CommentBy:'', CommentAt:''}); n++; });
      return {assessmentId:id,saved:n,by:who.NameTH||who.Name||'',at}; },
    /**
     * The admin's note on ONE assessed item. It sits BESIDE the teacher's result and never replaces
     * it: a second reader disagreeing, or asking for a re-check, is information — overwriting the
     * result would destroy the thing being discussed.
     * Admin only, and it goes on the LATEST result for that item, which is the one on screen.
     */
    commentAssessment: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const rows=(M.assessments||[]).filter(a=>String(a.StudentID)===String(p.studentId)&&String(a.ItemNo)===String(p.itemNo));
      if(!rows.length)fail('NOT_FOUND','ยังไม่มีผลประเมินของข้อนี้');
      const latest=rows.reduce((a,b)=>(String(b.Date||'')>=String(a.Date||'')?b:a));
      const text=String(p.comment==null?'':p.comment).trim();
      latest.AdminComment=text;
      latest.CommentBy = text ? (ap.NameTH||ap.Name||ap.StaffID||'') : '';
      latest.CommentAt = text ? stampLocal() : '';
      logAct('commentAssessment', p.studentId, 'ข้อ '+p.itemNo+(text?': '+text:' (ลบความเห็น)'), actorOf(p));
      return {ok:true, itemNo:Number(p.itemNo), comment:latest.AdminComment, by:latest.CommentBy, at:latest.CommentAt}; },
    studentAssessment: p => { const sum=summarize(p.studentId); sum.items=Object.values(latestByItem(p.studentId)).map(r=>({itemNo:r.ItemNo,skill:r.Skill,result:r.Result,date:r.Date})).sort((a,b)=>a.itemNo-b.itemNo); return sum; },
    // all bands the child has reached (enroll age -> now), each band with items + status
    studentAllBands: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียนรายนี้'); const age=ageMonths(s.DOB); const latest=latestByItem(p.studentId);
      /* WHO ASSESSED IT, and when. A result with no assessor is a judgement about a child that
       * nobody put their name to — and when a parent asks about one, the first question is who
       * tested it. By NICKNAME, which is how this school refers to its teachers everywhere else. */
      const bands={}; M.dspmCriteria.filter(c=>c.AgeFrom<=age).forEach(c=>{ const r=latest[c.ItemNo];
        (bands[c.AgeLabelTH]=bands[c.AgeLabelTH]||{label:c.AgeLabelTH,from:c.AgeFrom,items:[]}).items.push({itemNo:c.ItemNo,skill:c.Skill,description:c.Description,descriptionEN:(M.dspmEN&&M.dspmEN[c.ItemNo])||'',result:r?r.Result:'ยังไม่ได้รับการทดสอบ',
          by:r?(r.TeacherName||''):'', byNick:r?signedBy_(r.TeacherID,r.TeacherName).nick:'', byLeft:!!(r&&signedBy_(r.TeacherID,r.TeacherName).left), date:r?ymd(r.Date||''):''}); });
      return {studentId:p.studentId,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,ageMonth:age,enrollDate:s.EnrollDate,
        bands:Object.values(bands).sort((a,b)=>a.from-b.from)}; },

    myLeaves: p => M.leaves.filter(l=>l.StaffID===p.staffId).map(leaveView_),
    // Admin: every leave request (for the list split into pending vs resolved) + the calendar
    allLeaves: p => (M.leaves||[]).slice().sort((a,b)=>String(b.CreatedDate||b.StartDate).localeCompare(String(a.CreatedDate||a.StartDate)))
      .map(l => Object.assign(leaveView_(l), {
        // ⚠️ duplicates already on file — flagged for the admin, never changed (see handleAllLeaves in Leave.gs)
        overlapWith: !LEAVE_HOLDS_SLOT_[String(l.Status||'')] ? [] : (M.leaves||[]).filter(o => o!==l && String(o.StaffID)===String(l.StaffID)
          && LEAVE_HOLDS_SLOT_[String(o.Status||'')] && leavesClash_(leaveSlot_(l), leaveSlot_(o))).map(o => String(o.LeaveID)) })),
    // Admin edits a leave in place (dates/type/reason); recomputes Days
    editLeave: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const l=M.leaves.find(x=>x.LeaveID===p.leaveId); if(!l)fail('NOT_FOUND','ไม่พบคำขอ');
      // Work out the whole result FIRST, then commit. This used to assign straight onto the stored
      // record and only validate afterwards, so a rejected edit left the row half-changed — a
      // refused "half day over 3 days" still turned a 0.5-day leave into a 3-day one.
      const nStart=p.startDate||l.StartDate, nEnd=p.endDate||l.EndDate;
      const nHalf=(p.halfDay===undefined)?halfDay_(l.HalfDay):halfDay_(p.halfDay);
      let nDays=l.Days;
      if(p.startDate||p.endDate||p.halfDay!==undefined){
        nDays=Math.floor((new Date(nEnd)-new Date(nStart))/864e5)+1;
        if(nHalf && nDays!==1) fail('BAD_INPUT','ลาครึ่งวันได้เฉพาะใบลาวันเดียว');
        nDays=leaveWorkDays_(staffById(l.StaffID), nStart, nEnd, nHalf);
        const c=leaveOverlap_(l.StaffID,{start:ymd(nStart),end:ymd(nEnd),half:nHalf},l.LeaveID); if(c) leaveOverlapFail_(c); }
      if(p.type!=null)l.Type=leaveTypeTH_(p.type); if(p.reason!=null)l.Reason=p.reason;
      l.StartDate=nStart; l.EndDate=nEnd; l.HalfDay=nHalf; l.Days=nDays;
      return leaveView_(l); },
    // Admin cancels/deletes a leave request
    cancelLeave: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const i=M.leaves.findIndex(x=>x.LeaveID===p.leaveId); if(i<0)fail('NOT_FOUND','ไม่พบคำขอ'); M.leaves.splice(i,1); return {ok:true}; },
    teamPendingLeaves: p => { const me=staffById(p.staffId)||{}; if(me.PositionLevel!=='Leader'&&me.PositionLevel!=='Admin')return [];
      return M.leaves.filter(l=>l.Status==='PENDING_LEADER').map(leaveView_); },
    /**
     * The same month, decided rows included — what teamPendingLeaves cannot show.
     *
     * A head teacher only ever saw what was still waiting on them, so "did I approve ครูก้อย's leave
     * or did the admin refuse it?" had no answer anywhere on their phone (asked 2026-09-05). The
     * admin has had this list since v-early (allLeaves); the person who takes step 1 had nothing.
     */
    teamLeaveHistory: p => { const me=staffById(p&&p.staffId)||{};
      if(me.PositionLevel!=='Leader'&&!adminLike_(me))fail('NO_PERMISSION','เฉพาะหัวหน้าครูหรือแอดมิน');
      const month=p&&p.month?ym(p.month):null;
      return (M.leaves||[])
        // a leave is filed in one month and taken in another; either one puts it in this month's list
        .filter(l=>!month||ym(l.StartDate)===month||ym(l.CreatedDate)===month)
        .sort((a,b)=>String(b.CreatedDate||b.StartDate||'').localeCompare(String(a.CreatedDate||a.StartDate||'')))
        .map(leaveView_); },
    leaveQuota: p => { const raw=M.leaveUsed[p.staffId]||{};
      const q=leaveQuotaOf_(staffById(p.staffId));
      const own=staffQuotaRaw_(staffById(p.staffId));
      // Fold any English-labelled total back onto the Thai key it belongs to, or a teacher who used
      // the app in English reads "0 days used" however much leave they have actually taken.
      const used={}; Object.keys(raw).forEach(k=>{ const n=leaveTypeTH_(k); used[n]=(used[n]||0)+(Number(raw[k])||0); });
      // `own` says whether THIS number is the school default or something the admin set for this
      // person — the screen says so, because "8 วัน" means a different thing to a teacher who knows
      // the school gives 6.
      return Object.keys(q).map(t=>({type:t,quota:q[t],used:used[t]||0,remain:q[t]-(used[t]||0),
        own:Object.prototype.hasOwnProperty.call(own,t)})); },
    submitLeave: p => { const st=staffById(p.staffId); const id=nextSeqId_(M.leaves,'LeaveID','LV2026',3);
      // leave entitlement does not carry across the year — a request may not span 31 Dec → next year
      if(String(p.startDate).slice(0,4)!==String(p.endDate).slice(0,4)) fail('CROSS_YEAR','ใช้สิทธิลาข้ามปีไม่ได้ — กรุณาแยกใบลาภายในปีเดียวกัน');
      const lead=(st.PositionLevel==='Leader'||st.PositionLevel==='Admin');
      let days=Math.floor((new Date(p.endDate)-new Date(p.startDate))/864e5)+1;
      // half a day off is half a day of entitlement — 30 days of sick leave becomes 29.5, not 29
      const half=halfDay_(p.halfDay);
      if(half && days!==1) fail('BAD_INPUT','ลาครึ่งวันได้เฉพาะใบลาวันเดียว');
      days=leaveWorkDays_(st, p.startDate, p.endDate, half);
      { const c=leaveOverlap_(p.staffId,{start:ymd(p.startDate),end:ymd(p.endDate),half},''); if(c) leaveOverlapFail_(c); }
      M.leaves.push({LeaveID:id,StaffID:p.staffId,Department:st.Department,Type:leaveTypeTH_(p.type),StartDate:p.startDate,EndDate:p.endDate,Days:days,HalfDay:half,Reason:p.reason,Status:lead?'PENDING_ADMIN':'PENDING_LEADER',Step1ApproverName:'',Step1Status:lead?'Skipped':'Pending',Step1CrossDept:'',Step2ApproverName:'',Step2Status:'Pending',CreatedDate:todayLocal(),Attachment:p.attachment||''});
      return {leaveId:id,status:lead?'PENDING_ADMIN':'PENDING_LEADER',days,halfDay:half}; },
    approveLeave: p => { const ap=staffById(p.staffId)||{}; const l=M.leaves.find(x=>x.LeaveID===p.leaveId); if(!l)fail('NOT_FOUND','ไม่พบคำขอ'); const yes=p.decision==='approve';
      // Step1Date/Step2Date: the GAS route has always written them; the engine never did, so the
      // history screen showed a signature with no date for anything decided in mock/test.
      if(l.Status==='PENDING_LEADER'){ if(ap.PositionLevel!=='Leader'&&ap.PositionLevel!=='Admin')fail('NO_PERMISSION','เฉพาะหัวหน้างาน'); l.Step1ApproverName=ap.NameTH;l.Step1Status=yes?'Approved':'Rejected';l.Step1Date=stampLocal();l.Step1CrossDept=(ap.Department!==l.Department)?'YES':'NO';l.Status=yes?'PENDING_ADMIN':'REJECTED'; return {status:l.Status,crossDept:l.Step1CrossDept==='YES'}; }
      if(l.Status==='PENDING_ADMIN'){ if(ap.PositionLevel!=='Admin')fail('NO_PERMISSION','เฉพาะผู้บังคับบัญชา'); l.Step2ApproverName=ap.NameTH;l.Step2Status=yes?'Approved':'Rejected';l.Step2Date=stampLocal();l.Status=yes?'APPROVED':'REJECTED'; return {status:l.Status}; }
      fail('ALREADY_RESOLVED','คำขอนี้ดำเนินการแล้ว'); },
    // `staff` is a sanitized directory of ALL staff (name/nickname) so screens never need client MOCK.staff.
    // `holidays` lets the schedule calendar mark school closures.
    /**
     * 📅 ตาราง — WHOSE working time is this screen about?
     *
     * It used to be everybody's, for everybody: this handler took no payload at all, so any teacher
     * who opened the screen was sent the whole staff's arrivals, departures and approved leave. The
     * school's answer (2026-08-24) is that a person's working time is between them, the head teacher
     * and the admin: a plain teacher sees THEIR OWN times and nobody else's leave.
     *
     * Scoped HERE, not on the screen. Hiding a card still ships the data to the device it was hidden
     * on — the network tab is not a permission model.
     *
     * "Head teacher" is Department='*' (headTeacher_), the same rule the injury and journal scopes
     * already use.
     */
    schedule: p => { const me=staffById(p&&p.staffId)||{};
      const all = adminLike_(me) || me.PositionLevel==='Leader' || headTeacher_(me);
      /* ...and somebody the system does not recognise is a STRANGER, not a colleague. The leave
       * roster and the staff directory go to the STAFF; an id that matches nobody gets an empty
       * screen rather than the school's week. staffById returns {} for an unknown id, never null,
       * so the test has to be on the ID itself. */
      const isStaff = !!me.StaffID || all;
      const mine = id => String(id)===String((p&&p.staffId)||'');
      const view = s=>({StaffID:s.StaffID, NameTH:s.NameTH, NameEN:s.NameEN, Nickname:s.Nickname, NicknameEN:s.NicknameEN,
        Role:s.Role, Department:s.Department, RequireCheckin:requiresCheckin_(s)});
      const keep = (list, idOf) => all ? list : list.filter(x=>mine(idOf(x)));
      return {
        // the screen needs to know which of the two it is looking at — it must not re-derive it
        canSeeAll: all, staffId: (p&&p.staffId)||'',
        /* A NAME IS NOT A SECRET; A CLOCK IS.
         * Phase C scoped this whole handler to the caller, and took "who is off on Thursday" away
         * from the teachers along with everybody's arrival times. The school corrected that on
         * 2026-08-24: cover is a question the staff answer between them, so the LEAVE goes to
         * everyone — the name and the KIND, never the reason — while the TIMES stay private.
         * A plain teacher therefore gets a name-only directory: enough to print "ก้อย (ลาป่วย)",
         * and not the department, role or clock-in requirement of every colleague. */
        staff: all ? M.staff.map(view)
          : !isStaff ? []
          : M.staff.map(s=>({StaffID:s.StaffID, NameTH:s.NameTH, NameEN:s.NameEN,
              Nickname:s.Nickname, NicknameEN:s.NicknameEN})),
        schedule: keep(M.workSchedule||[], w=>w.StaffID),
        leavesToday: (!isStaff?[]:(M.leaves||[]).filter(l=>l.Status==='APPROVED')).map(l=> all ? l : ({
          // the reason can be a medical detail — it is the approver's business, not the roster's
          LeaveID:l.LeaveID, StaffID:l.StaffID, Type:l.Type, Status:l.Status,
          StartDate:l.StartDate, EndDate:l.EndDate, HalfDay:l.HalfDay })),
        attendance: keep(M.staffAttendanceToday||[], a=>a.StaffID),
        /* TODAY IS MISSING FROM `history` BY CONSTRUCTION — hydration splits CHECKIN_STAFF into
         * "today" and "everything else", so the calendar drew a blank square for the day somebody
         * had just clocked in on. Fold today's rows back in, in the same shape, so the calendar is
         * about the whole month rather than the month up to yesterday. */
        history: keep((M.staffAttendanceHistory||[]).concat(
          (M.staffAttendanceToday||[]).filter(a=>a.CheckIn||a.CheckOut).map(a=>({
            Date:todayLocal(), StaffID:a.StaffID, In:a.CheckIn||'', Out:a.CheckOut||'',
            InManual:a.InManual, OutManual:a.OutManual, Late:Number(a.Late)||0, OTHours:Number(a.OTHours)||0 }))
        ), h=>h.StaffID),
        // a staffing ratio is a fact about other people; it belongs to whoever covers for them
        staffing: all ? H.staffingByNursery() : [],
        holidays: (M.holidays||[]).map(h=>({Date:h.Date, NameTH:h.NameTH, NameEN:h.NameEN})), bigCleaning: bigCleaningList_() }; },
    // present-staff / total-staff per Nursery for the daily summary (e.g. "Nursery 1 2/2")
    // a staff's Department may be a comma list of the department(s) they cover (or '*' = all) → count in each
    staffingByNursery: () => { const deps=(Array.isArray(cfg.Departments)?cfg.Departments:String(cfg.Departments||'').split(',')).map(d=>String(d).trim()).filter(Boolean);
      const covers=(s,dep)=>{ const d=String(s.Department||''); return d==='*'||d.split(',').map(x=>x.trim()).indexOf(dep)>=0; };
      return deps.map(dep=>{
        // 🗓️ own day off: not expected, so not on the team today — unless they came in anyway
        const team=M.staff.filter(s=>covers(s,dep)&&s.Role==='Teacher'&&requiresCheckin_(s)
          && (worksOn_(s, todayLocal()) || !!(M.staffAttendanceToday.find(x=>x.StaffID===s.StaffID)||{}).Status)&&staffStarted_(s));
        const present=team.filter(s=>{ const a=M.staffAttendanceToday.find(x=>x.StaffID===s.StaffID); return a&&(a.Status==='IN'||a.Status==='OUT'); }).length;
        return {dept:dep, present, total:team.length}; }).filter(x=>x.total>0); },

    /* 🔴 NO CHILD-RATE DEFAULTS HERE (ผอ. 2026-10-23). This route has no explicit .gs handler, so
     * THIS is what fills the admin's payroll screen on live — and it used to fill the threshold box
     * with `cfg.ExtraChildThreshold||31`, which is how a number nobody chose became the number that
     * was paid. Blank reaches the screen as blank, and the screen says ยังไม่กำหนด.
     * See the long note in src/Payroll.gs (childRateFor_). */
    payrollConfig: p => Object.assign({SocialSecurityDeduct:false,ChildThreshold:'',ChildMultiplier:'',TaxDeduct:false,EnableChildRate:'false'}, M.payrollConfig[p.staffId]||{}),
    setPayrollConfig: p => { M.payrollConfig[p.staffId]=Object.assign(M.payrollConfig[p.staffId]||{},p.config||{}); return M.payrollConfig[p.staffId]; },
    computePayroll: p => { const st=staffById(p.staffId); const pc=Object.assign({PayType:'monthly',DailyRate:0,SocialSecurityDeduct:false,ChildMultiplier:'',TaxDeduct:false}, M.payrollConfig[p.staffId]||{});
      // base = monthly salary, OR daily-rate × days worked (new/special teachers)
      const payType=p.payType||pc.PayType||'monthly'; const dailyRate=p.dailyRate!=null?Number(p.dailyRate):pc.DailyRate; const daysWorked=Number(p.daysWorked||0);
      let base= payType==='daily' ? dailyRate*daysWorked : (p.baseSalary!=null?Number(p.baseSalary):(st.BaseSalary||0));
      /* On temporary leave this month → the admin's rule replaces the salary. AFTER the payload,
       * because the payroll screen writes its base-salary box straight back to STAFF.BaseSalary:
       * reducing it through the payload would overwrite the person's real salary with half of it. */
      const pauseSalary = staffPauseSalary_(st, p.month, base);
      if(pauseSalary) base = pauseSalary.amount;
      /* diligence amounts: per-staff override (payrollConfig) → else the school-wide figure.
       * BLANK IS NOT AN OVERRIDE OF ZERO. Clearing the box to go back to the school default writes
       * '' into the config, and `'' != null` is true — so the old test took the override, and
       * Number('') is 0. Somebody who removed their per-person figure would have been paid no
       * เบี้ยขยัน at all, silently. Asked in one place so no caller can get it wrong. */
      const perStaff=(v)=> (v!=null && v!=='' && isFinite(Number(v))) ? Number(v) : null;
      const attendAmt=p.diligenceAttend!=null?Number(p.diligenceAttend):(perStaff(pc.DiligenceAttendanceAmount)!=null?perStaff(pc.DiligenceAttendanceAmount):cfg.DiligenceAttendanceAmount);
      const fbAmt=p.diligenceFb!=null?Number(p.diligenceFb):(perStaff(pc.DiligenceFacebookAmount)!=null?perStaff(pc.DiligenceFacebookAmount):cfg.DiligenceFacebookAmount);
      // any-type leave over the monthly limit (default 3) forfeits the CHILD-RATE income (เรทจำนวนเด็ก),
      // applied to autoChild below. เบี้ยขยัน is untouched here (its own "ไม่ลา" rule already covers leave).
      const ls=H.staffLeaveSummary({staffId:p.staffId,month:p.month}); const leaveExceeds=ls.exceeds;
      const dA=p.attendanceEligible!==false?attendAmt:0; const dF=p.facebookPosted?fbAmt:0; const dT=dA+dF;
      // ...and the same rule for the child rate: a blank per-staff figure is not a rate of zero
      const childMult=(p.childMultiplier!=null&&p.childMultiplier!=='')?Number(p.childMultiplier)
        :perStaff(pc.ChildMultiplier);
      /* child-rate count is AUTO from the DB unless overridden: children from #ChildThreshold onward
       *
       * 🔴 NO DEFAULT BEHIND THIS ONE EITHER (ผอ. 2026-10-23). It read
       * `Number(pc.ChildThreshold)||Number(cfg.ExtraChildThreshold)||31` — a chain whose last two
       * links disagreed with each other (30 in the sheet, 31 in the code) and whose first link,
       * being `||`, treated a blank as "ask the next one". The ผอ. sets the figure per teacher; if
       * it is not set, the honest answer is no money and a name on the admin's to-do list.
       * See src/Payroll.gs (childRateFor_) for the full note. */
      const threshold=(p.childThreshold!=null&&p.childThreshold!=='')?Number(p.childThreshold):perStaff(pc.ChildThreshold);
      // the tick is the agreement (ผอ. 2026-11-29) — unticked = no rate, no count, no line on the slip. src/Payroll.gs says why.
      const childOn=String(pc.EnableChildRate||'').toLowerCase()==='true';
      const childRateUnset = (!childOn || threshold==null || childMult==null);
      // leave over the limit → child-rate auto-count drops to 0 (Admin can still type a count to override).
      // FOR THE MONTH BEING PAID. ratedChildCount used to ignore the month entirely and count every
      // absence ever recorded, so an old absence kept a child out of the rate for good.
      const ratedTotal=H.ratedChildCount({month:p.month}).rated;
      const autoChild=(childRateUnset||leaveExceeds)?0:Math.max(0, ratedTotal-(threshold-1));
      const childCount=childRateUnset?0:(p.extraChildCount!=null?Math.max(0,p.extraChildCount):autoChild);
      const ec=childRateUnset?0:childCount*childMult;
      /* THE CERTIFICATE COUNT IS KEPT, not only the money it came to. The slip prints
       * "2 ใบ × ฿100" and the payroll screen refills its box from the saved row, so a row that
       * stored only the amount made the screen reopen at 0 and the next save silently drop a
       * certificate the teacher had already earned. The cap is applied ONCE, here. */
      const tcCount=Math.min(cfg.TrainingCertMaxPerMonth,Math.max(0,p.trainingCertCount||0));
      const tc=tcCount*cfg.TrainingCertRate;
      // signed adjustment lines (e.g. {label:'มาสาย',amount:-200}). A positive line is income and a
      // negative one is a deduction, folded INTO the two totals — applying them to the net separately
      // made the slip print an "อื่นๆ" figure that was not inside รวมรายได้ / รวมหัก.
      const adj=(Array.isArray(p.adjustments)?p.adjustments:[]).filter(a=>a&&(String(a.label||'').trim()||Number(a.amount||0)));
      let adjPlus=0, adjMinus=0; adj.forEach(a=>{ const v=Number(a.amount||0); if(v>0) adjPlus+=v; else adjMinus+=-v; });
      const adjSum=adjPlus-adjMinus;
      // OT approved too late to make an earlier month's salary is paid here on its own line, so the
      // teacher is never short-paid and the earlier slip stays exactly as it was signed off.
      const carry=H.otCarryOver({staffId:p.staffId,month:p.month});
      const otCarry=p.otCarry!=null?Number(p.otCarry):carry.total;
      const oi=ec+tc+(p.otherIncome||0)+adjPlus; const ot=p.otEvening||0; const hb=p.holidayBonus||0;
      // OT วันหยุด — its own line, so the slip says what the money was for
      const otHol=p.otHoliday!=null?Number(p.otHoliday):H.staffMonthlyOT({staffId:p.staffId,month:p.month}).holiday;
      const gross=base+dT+oi+ot+otCarry+otHol+hb;
      // ...and unset means OFF (see the note in Payroll.gs computePayroll)
      const ssDeduct=(p.socialSecurityDeduct!=null?p.socialSecurityDeduct:pc.SocialSecurityDeduct)===true;
      const ss=p.socialSecurity!=null?p.socialSecurity:(ssDeduct?Math.min(Math.round(base*cfg.SocialSecurityRate),cfg.SocialSecurityMax):0);
      // เงินสมทบ is a savings fund: the teacher's half is deducted, the school matches it, and the
      // fund grows by BOTH halves. Only the teacher's half is a deduction.
      const contrib=Number(p.contribution||0);
      const matchRate=Number(cfg.ContributionMatchRate!=null?cfg.ContributionMatchRate:1);
      const contribEmp=Math.round(contrib*matchRate*100)/100;
      let accum=Number(st.ContributionOpening||0)+contrib+contribEmp;
      (M.payroll||[]).forEach(r=>{ if(r.StaffID!==p.staffId||ym(r.Month)===ym(p.month))return;
        const own=Number(r.Contribution||0);
        const emp=(r.ContributionEmployer==null||r.ContributionEmployer==='')?Math.round(own*matchRate*100)/100:Number(r.ContributionEmployer);
        accum+=own+emp; });
      accum=Math.round(accum*100)/100;
      const od=(p.otherDeductions||0)+adjMinus; const dd=contrib+od; const total=ss+dd; const net=gross-total;
      /* 🔴 THE ROW ALREADY ON FILE, LOOKED UP BEFORE THE NEW ONE IS BUILT — because three of its
       * cells are NOT recomputed, they are CARRIED.
       *
       * SlipSent / PaidDate / SlipUrl record that the school PAID this slip and filed the transfer
       * receipt. None of them is derivable from a calculation. The record below used to be assigned
       * whole over the old row (`M.payroll[i]=rec`), so recalculating an already-paid month erased
       * the payment: the slip read as unpaid, the finance screen counted it as owing, and the
       * obvious next action was to pay it a second time.
       *
       * The Sheets route never had this bug — it writes in place and only touches the cells it
       * names — which is exactly why it could sit here unnoticed: nothing the school runs today goes
       * through this code, and after the cutover everything does. */
      const prev=M.payroll.find(x=>x.StaffID===p.staffId&&ym(x.Month)===ym(p.month))||null;
      const rec={PayrollID:nextSeqId_(M.payroll,'PayrollID','PR',4),StaffID:p.staffId,Month:p.month,PayType:payType,DailyRate:dailyRate,DaysWorked:daysWorked,BaseSalary:base,DiligenceAttendance:dA,DiligenceFacebook:dF,DiligenceTotal:dT,ExtraChildAmount:ec,ExtraChildCount:childCount,
        // '' not a number when unset — the blank IS the signal the screens read (see Payroll.gs)
        ChildThreshold:(!childOn||threshold==null?'':threshold),RatedTotal:ratedTotal,ChildMultiplier:(!childOn||childMult==null?'':childMult),TrainingCertCount:tcCount,TrainingCertAmount:tc,OTEvening:ot,OTCarry:otCarry,
        /* only what the carry-over arithmetic reads back (month + amount + hours), not the
         * per-evening list the SCREEN shows — see the same trim in src/Payroll.gs. The full detail
         * grows without limit on a teacher with years behind them and the cell has a 50,000-char
         * ceiling, which is a crash on the oldest staff member first. */
        OTCarryDetail:JSON.stringify((carry.detail||[]).map(d=>({month:d.month,amount:d.amount,hours:d.hours}))),
        OTHoliday:otHol,HolidayBonus:hb,OtherIncome:oi,GrossIncome:gross,SocialSecurity:ss,Contribution:contrib,ContributionEmployer:contribEmp,ContributionAccum:accum,OtherDeductions:od,TotalDeductions:total,Adjustments:adj,AdjustmentsTotal:adjSum,NetPay:net,
        /* WHO is being paid, for WHAT job, and into WHICH account — the slip prints all four and the
         * engine carried none of them. BankName and BankAccount are two different things: this used
         * to put the school's bank NAME into the account-number cell, so the slip showed "SCB" where
         * the teacher's account number belongs and no bank name at all. */
        StaffName:st.NameTH||st.NameEN||'',Position:st.Position||'',
        BankName:st.BankName||cfg.BankName||'',BankAccount:st.BankAccount||'',
        SlipSent:prev?(prev.SlipSent||'NO'):'NO',PaidDate:prev?(prev.PaidDate||''):'',PaidBy:prev?(prev.PaidBy||''):'',SlipUrl:prev?(prev.SlipUrl||''):'',
        // ...and an audit trail, so a figure anybody queries can be traced to a run and a person
        GeneratedBy:p.generatedBy||'system',GeneratedDate:new Date(),
        LeaveDays:ls.days,LeaveLimit:ls.limit,LeaveExceeds:leaveExceeds,PauseSalaryMode:pauseSalary?pauseSalary.mode:'',PauseFrom:pauseSalary?ymd(st.PauseFrom||''):'',PauseTo:pauseSalary?ymd(st.PauseTo||''):'',PauseReason:pauseSalary?(st.PauseReason||''):''};
      const i=M.payroll.findIndex(x=>x.StaffID===p.staffId&&ym(x.Month)===ym(p.month));
      // preview → return the numbers without persisting (see the GAS route)
      if(p.preview){ rec.PayrollID=i>=0?M.payroll[i].PayrollID:''; rec.Preview=true; rec.Saved=i>=0; return rec; }
      rec.Saved=true;
      /* 🔴 SAVING UN-APPROVES — see the long note on the same line in src/Payroll.gs. A slip the
       * admin signed off and then recalculated is no longer the slip that was signed off, and
       * leaving the approval in place would show a teacher new figures under an old sign-off.
       * 'NO' rather than '': the gate hides only an explicit NO, so slips written before this column
       * existed keep working instead of vanishing from teachers' screens on release day. */
      rec.Approved='NO'; rec.ApprovedBy=''; rec.ApprovedAt='';
      if(i>=0)M.payroll[i]=rec; else M.payroll.push(rec); return rec; },
    /**
     * The slip, with the accumulated fund WORKED OUT rather than read back.
     *
     * เงินสมทบ is a savings fund: the teacher's half is deducted and the school matches it, so the
     * fund grows by BOTH halves — 200 deducted means 400 added. The running total used to be stored
     * on the payroll row when it was calculated, and a row saved before the employer half was
     * recorded therefore holds a total that is short by the school's share for every such month.
     * That is exactly what "35,200 where it should say 35,400" is.
     *
     * The total is derivable — opening balance plus both halves of every month — so it is derived
     * here, every time, and a stale stored figure can no longer be shown to anyone. Months whose
     * employer half was never written down have it reconstructed at the current match rate: the
     * school did pay it, the app simply did not record it.
     */
    /**
     * The months this person actually HAS a payslip for — newest first.
     *
     * A teacher needs an old slip for a loan or a bank account, and the screen offered a bare month
     * box: every month since the dawn of time, almost all empty, with no way to tell which existed
     * without opening them one at a time. (Opening them was also what wrote the duplicate rows —
     * see handleComputePayroll.) Asked 2026-08-29.
     *
     * ONE ENTRY PER MONTH even where the sheet has several: a teacher's own history is the last
     * place a duplicate should surface, since they cannot act on it and it only makes them doubt the
     * rest. The one shown is the one with the strongest evidence — paid, then sent, then the larger.
     */
    myPayslipMonths: p => { const sid=String((p&&p.staffId)||'');
      if(!sid) fail('BAD_INPUT','ต้องระบุ StaffID');
      const seen={};
      (M.payroll||[]).forEach(r=>{ if(String(r.StaffID)!==sid) return;
        // ...and an unapproved slip is not one of "my payslips" either, or the month button would be
        // there and open an estimate — see the note on getPayslip
        if(String(r.Approved||'').toUpperCase()==='NO') return;
        const m=ym(r.Month); if(!m) return;
        const cand={ month:m, netPay:Number(r.NetPay||0),
          slipSent:String(r.SlipSent||'').toUpperCase()==='YES',
          paidDate:r.PaidDate?ymd(r.PaidDate):'' };
        const cur=seen[m]; if(!cur){ seen[m]=cand; return; }
        const better=(!!cand.paidDate && !cur.paidDate) ||
          (!!cand.paidDate===!!cur.paidDate && cand.slipSent && !cur.slipSent) ||
          (!!cand.paidDate===!!cur.paidDate && cand.slipSent===cur.slipSent && cand.netPay>cur.netPay);
        if(better) seen[m]=cand; });
      const months=Object.keys(seen).sort().reverse().map(m=>seen[m]);
      return { staffId:sid, count:months.length, months }; },
    getPayslip: p => { const r=M.payroll.find(x=>x.StaffID===p.staffId&&ym(x.Month)===ym(p.month)); if(!r) return null;
      /* 🔴 SAVING IS NOT PUBLISHING (2026-10-05).
       *
       * Asked: "ให้ Approve ข้อมูลก่อนจะบันทึกให้คุณครู". The moment an admin pressed บันทึก the slip
       * was on the teacher's screen — including a half-finished one saved to come back to, and the
       * wrong figure that was about to be corrected. A teacher reading a number about their own pay
       * and then watching it change is the fastest way to lose their trust in all of it.
       *
       * `role` is stamped by applyIdentity_ on every NON-admin session and never on an admin's, so a
       * role that is present and is not Admin is conclusive — the same test handleComputePayroll
       * uses. An unapproved slip is simply NOT THERE for them, and their screen already has the
       * right answer for that: it falls back to a preview marked "ตัวเลขประมาณการ — ยังไม่ใช่สลิปที่
       * โรงเรียนออกให้", which is exactly what an unapproved slip is. */
      if(p.role && p.role!=='Admin' && String(r.Approved||'').toUpperCase()==='NO') return null;
      const st=staffById(p.staffId)||{};
      const matchRate=Number(cfg.ContributionMatchRate!=null?cfg.ContributionMatchRate:1);
      const empOf=x=>{ const own=Number(x.Contribution||0);
        return (x.ContributionEmployer==null||x.ContributionEmployer==='')?Math.round(own*matchRate*100)/100:Number(x.ContributionEmployer); };
      let accum=Number(st.ContributionOpening||0);
      (M.payroll||[]).forEach(x=>{ if(x.StaffID!==p.staffId)return; accum+=Number(x.Contribution||0)+empOf(x); });
      /* THE MONTH GOES BACK AS 'YYYY-MM', ALWAYS — see the note on handleGetPayslip in Payroll.gs.
       * Every comparison in here already runs the cell through ym(); only the value handed to the
       * client did not, and that is the one the payslip prints its own heading from. */
      // SlipNote = ข้อความถึงคุณครู. The admin's own reminder sits beside it in the same row and is never sent.
      return Object.assign({},r,{SlipNote:String((payNotesOf_(p.month)[String(p.staffId)]||{}).slip||''), Month:ym(r.Month), ContributionEmployer:empOf(r), ContributionAccum:Math.round(accum*100)/100}); },
    /* THE SIGNATURE ON A SLIP. Admin-only (Code.gs); the engine is the statement of the rule.
     * Approving is what puts the slip on the teacher's screen — see getPayslip. Un-approving is
     * allowed and is the honest way to correct a mistake: it takes the slip back off their screen
     * rather than editing a number under them, and both directions are on the activity log. */
    approvePayslip: p => { const sid=String((p&&p.targetId)||(p&&p.staffId)||'');
      const r=M.payroll.find(x=>String(x.StaffID)===sid&&ym(x.Month)===ym(p&&p.month));
      if(!r) fail('NOT_FOUND','ยังไม่มีสลิปของเดือนนี้ — กดบันทึกก่อน');
      const on = (p&&p.approve)!==false;
      /* 🔴 'NO', NOT ''. The gate grandfathers rows written before this column existed by hiding
       * only an EXPLICIT 'NO' — so clearing the field on withdrawal made the slip look like a
       * legacy row and put it straight back on the teacher's screen. Withdrawing has to SAY no. */
      r.Approved = on?'YES':'NO'; r.ApprovedBy = on?String((p&&p.adminId)||''):''; r.ApprovedAt = on?stampLocal():'';
      logAct('approvePayslip', r.PayrollID||'', (on?'อนุมัติสลิป ':'ยกเลิกการอนุมัติสลิป ')+ym(r.Month)+' · '+sid, actorOf(p));
      return { ok:true, staffId:sid, month:ym(r.Month), approved:on, approvedAt:r.ApprovedAt }; },
    /* ===== ปรับเงินเดือน / ตำแหน่ง / เบี้ย — WITH ITS REASON ========================================
     * Asked 2026-10-05: "ปรับเงินเดือน/ตำแหน่ง/เบี้ยต่างๆในนี้ ... มีผลทันที + เก็บประวัติพร้อมเหตุผล".
     *
     * ONE ROW PER FIELD CHANGED, not one per press: "ขึ้นเงินเดือนและเลื่อนตำแหน่ง" on the same day is
     * two facts that get asked about separately a year later, and a single row holding both can only
     * answer one of them. Unchanged fields write nothing at all — a history full of "14300 → 14300"
     * is a history nobody reads.
     *
     * The CURRENT figures still live where every other screen already reads them (STAFF.BaseSalary,
     * STAFF.Position, PAYROLL_CONFIG for the allowances). This adds the trail, it does not become a
     * second source of truth for what somebody is paid.
     */
    adjustStaffPay: p => {
      p = p || {};
      const me = staffById(p.staffId)||{}; if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const sid = String(p.targetId||''); const st = staffById(sid);
      if(!st || !st.StaffID) fail('NOT_FOUND','ไม่พบพนักงาน');
      const reason = String(p.reason||'').trim();
      if(!reason) fail('BAD_INPUT','กรุณาระบุเหตุผลของการปรับ');
      M.payAdjustments = M.payAdjustments || [];
      const pc = (M.payrollConfig && M.payrollConfig[sid]) || {};
      const when = ymd(p.date||todayLocal()), at = stampLocal();
      const byName = me.NameTH||me.Name||String(p.staffId||'');
      const changes = [];
      const note = (field, from, to) => {
        if(String(from==null?'':from) === String(to==null?'':to)) return;   // nothing happened
        M.payAdjustments.push({ AdjID:'ADJ-'+Date.now()+'-'+M.payAdjustments.length, StaffID:sid,
          Date:when, Field:field, FromValue:String(from==null?'':from), ToValue:String(to==null?'':to),
          Reason:reason, ByStaffID:String(p.staffId||''), ByName:byName, CreatedAt:at });
        changes.push({ field, from, to });
      };
      // the STAFF row — what the person is, and what they are paid
      if(p.baseSalary!=null && p.baseSalary!==''){ const v=Number(p.baseSalary)||0;
        if(v<0) fail('BAD_INPUT','เงินเดือนต้องไม่ติดลบ');
        note('BaseSalary', Number(st.BaseSalary||0), v); st.BaseSalary=v; }
      if(p.position!=null && String(p.position).trim()!==''){ const v=String(p.position).trim();
        note('Position', String(st.Position||''), v); st.Position=v; }
      if(p.positionLevel!=null && String(p.positionLevel).trim()!==''){ const v=String(p.positionLevel).trim();
        note('PositionLevel', String(st.PositionLevel||''), v); st.PositionLevel=v; }
      // ...and the allowances, which live with the rest of this person's pay settings
      const cfgFields = [['diligenceAttend','DiligenceAttendanceAmount'],['diligenceFb','DiligenceFacebookAmount'],
                         ['childMultiplier','ChildMultiplier'],['childThreshold','ChildThreshold'],['contribution','Contribution']];
      let touchedCfg=false;
      cfgFields.forEach(([k,col])=>{ if(p[k]==null || p[k]==='') return;
        const v=Number(p[k]); if(!isFinite(v)||v<0) fail('BAD_INPUT','ค่าของ '+col+' ไม่ถูกต้อง');
        note(col, (pc[col]==null||pc[col]==='')?'':Number(pc[col]), v); pc[col]=v; touchedCfg=true; });
      if(touchedCfg){ M.payrollConfig=M.payrollConfig||{}; M.payrollConfig[sid]=pc; }
      if(!changes.length) fail('NO_CHANGE','ไม่มีรายการใดเปลี่ยนแปลง');
      logAct('adjustStaffPay', sid, changes.map(c=>c.field+': '+c.from+' → '+c.to).join(' · ')+' · '+reason, actorOf(p));
      return { ok:true, staffId:sid, date:when, changes, reason };
    },
    /** The trail, newest first. A teacher may read their own; an admin may read anybody's. */
    payAdjustHistory: p => { p=p||{};
      const me = staffById(p.staffId)||{}; const sid=String(p.targetId||p.staffId||'');
      if(!adminLike_(me) && sid!==String(p.staffId)) fail('NO_PERMISSION','ดูข้อมูลของพนักงานคนอื่นไม่ได้');
      return (M.payAdjustments||[]).filter(a=>String(a.StaffID)===sid)
        .map(a=>({ adjId:a.AdjID, date:ymd(a.Date), field:String(a.Field||''),
          from:String(a.FromValue==null?'':a.FromValue), to:String(a.ToValue==null?'':a.ToValue),
          reason:String(a.Reason||''), by:String(a.ByName||a.ByStaffID||''), at:String(a.CreatedAt||'') }))
        .sort((x,y)=>String(y.date+y.at).localeCompare(String(x.date+x.at))); },
    markSalaryPaid: p => { const r=M.payroll.find(x=>x.StaffID===p.staffId&&ym(x.Month)===ym(p.month));
      if(!r) fail('NOT_FOUND','ยังไม่มีรายการจ่ายของเดือนนี้ — กดบันทึกเงินเดือนก่อน');
      // ...and WHO recorded it. The Sheets route has written PaidBy since the column existed; this
      // half never did, so after the cutover a payment would have no one's name against it.
      const paid=p.paid!==false; r.SlipSent=paid?'YES':'NO'; r.PaidDate=paid?todayLocal():''; r.SlipUrl=paid?(p.slipUrl||r.SlipUrl||''):'';
      r.PaidBy=paid?String(p.adminId||actorOf(p)||'admin'):'';
      logAct('markSalaryPaid',p.staffId,(paid?'จ่ายเงินเดือนแล้ว ':'ยกเลิกสถานะจ่าย ')+ym(p.month),actorOf(p));
      return {ok:true,paid}; },
    // Rebuild every staff member's accumulated เงินสมทบ from source (opening + both halves of every
    // month). ALWAYS preview first — nothing is written until preview:false. Mirrors src/Payroll.gs.
    recomputeContributions: p => { const preview=p.preview!==false;
      const matchRate=Number(cfg.ContributionMatchRate!=null?cfg.ContributionMatchRate:1);
      const rows=[]; let written=0;
      M.staff.forEach(s=>{ const opening=Number(s.ContributionOpening||0); let own=0,emp=0,months=0;
        (M.payroll||[]).forEach(r=>{ if(r.StaffID!==s.StaffID)return;
          const c=Number(r.Contribution||0), e=Number(r.ContributionEmployer||0); if(!c&&!e)return;
          months++; own+=c; emp+=(r.ContributionEmployer==null||r.ContributionEmployer==='')?Math.round(c*matchRate*100)/100:e; });
        const after=Math.round((opening+own+emp)*100)/100, before=Number(s.ContributionAccum||0);
        if(Math.abs(after-before)<0.005)return;
        // ContributionLocked ('YES') locks the manually-entered OPENING balance, not this derived total
        const lk=String(s.ContributionLocked||'').toUpperCase(); const locked=lk==='YES'||lk==='TRUE'||s.ContributionLocked===true;
        rows.push({staffId:s.StaffID,name:s.NameTH||s.Name||s.StaffID,opening,months,employee:Math.round(own*100)/100,
          employer:Math.round(emp*100)/100,before,after,diff:Math.round((after-before)*100)/100,locked});
        if(!preview){ s.ContributionAccum=after; written++; } });
      return {preview,matchRate,changed:rows.length,written,rows}; },
    // approved leave DAYS of EVERY type (sick + personal + vacation …) in a month, and whether it
    // passes the child-rate limit (leave > limit → the child-rate income เรทจำนวนเด็ก is not calculated)
    staffLeaveSummary: p => { const month=ym(p.month||todayLocal().slice(0,7));
      const days=(M.leaves||[]).filter(l=>String(l.StaffID)===String(p.staffId)&&String(l.Status||'').toUpperCase()==='APPROVED'
          &&ym(l.StartDate||l.Date)===month)
        .reduce((a,l)=>a+(Number(l.Days)||1),0);
      const limit=Number(cfg.DiligenceLeaveMaxDays||3);
      return {month, days, limit, exceeds:days>limit}; },
    // Admin alert: payroll should be summarized 1 day before month-end
    payrollReminderDue: () => { const n=new Date(); const last=new Date(n.getFullYear(),n.getMonth()+1,0).getDate();
      return {due:n.getDate()===last-1, today:n.getDate(), lastDay:last, month:todayLocal().slice(0,7)}; },

    // Admin finance dashboard: tuition collection per student + salary payout per teacher + income/expense
    financeSummary: p => { const month=ym(p.month||todayLocal().slice(0,7));
      /* Group ONCE, then look up — instead of re-scanning every collection for every child.
       *
       * The work used to be shaped like this: for each child, scan all bills, then all OT rows, then
       * all charges, and for each of THOSE items scan the whole slip book again. At the live school's
       * size that is 806 passes over PAYMENT_SLIPS and 424,000 rows visited for 31 children
       * (measured — tools/bench_finance.js). It grows with students × slips, so it gets worse every
       * term. Grouping first makes it one pass over each collection, whatever the roll.
       *
       * The arithmetic below is untouched — only where the rows come from changed. RefKind/RefID/
       * Status are ids and enums (strings on the sheet), which is what makes a keyed sum equivalent
       * to the filter it replaces; tools/test_finance_index.js checks the two agree student by
       * student, including duplicate bills, rejected slips and part payments.
       */
      const groupBy=(arr,key,keep)=>{ const m={}; (arr||[]).forEach(r=>{ if(keep&&!keep(r)) return;
        const k=String(r[key]||''); (m[k]||(m[k]=[])).push(r); }); return m; };
      const billsBy=groupBy(M.payments,'StudentID',x=>ym(x.Month)===month);
      const otBy=groupBy(M.otDaily,'StudentID',o=>ym(o.Date)===month);
      const chBy=groupBy(M.studentCharges,'StudentID',c=>ym(c.Month)===month);
      const slipSum={};                                   // 'kind|refId|STATUS' -> total amount
      /* The DAY on each row (ผอ. 2026-12-24, "ใส่วันที่ในแถวการเงินเลย"): when the latest slip still
       * waiting to be checked was sent, and when the school confirmed the tuition. Read-only — no
       * figure below uses either. A cell that is not a plain 'YYYY-MM-DD' gives no date, never a wrong one. */
      const isoDay=v=>{ const d=ymd(v); return /^\d{4}-\d{2}-\d{2}$/.test(d)?d:''; };
      const slipWaitOn={};                                // 'kind|refId' -> latest day a waiting slip was sent
      paySlips_().forEach(s=>{ const k=s.RefKind+'|'+s.RefID+'|'+s.Status; slipSum[k]=(slipSum[k]||0)+Number(s.Amount||0);
        if(s.Status==='SUBMITTED'||s.Status==='PENDING_VERIFY'){ const d=isoDay(s.SubmittedDate), k2=s.RefKind+'|'+s.RefID;
          if(d && d>(slipWaitOn[k2]||'')) slipWaitOn[k2]=d; } });
      const sum=(kind,refId,statuses)=>statuses.reduce((a,st)=>a+(slipSum[kind+'|'+refId+'|'+st]||0),0);
      // enrolledStudents, not activeStudents: a child on temporary leave still has to be billable —
      // this is how the school collects a deposit or a first month BEFORE the child starts. They are
      // listed last (see the sort below) so they never crowd the children currently attending.
      const students=enrolledStudents(month).map(s=>{
        // a student may (wrongly) have >1 bill for a month — prefer the PAID/PARTIAL one over duplicates
        const bills=billsBy[String(s.StudentID)]||[];
        const b=bills.find(x=>x.Status==='PAID')||bills.find(x=>x.Status==='PARTIAL')||bills[0];
        // OT: subtract what has actually been confirmed, exactly as extra charges do below. This used
        // to count the WHOLE amount of any non-PAID row, so a family who had transferred and had the
        // slip approved still read as owing the full sum until the row happened to flip to PAID.
        const otRows=otBy[String(s.StudentID)]||[];
        const otOpenRows=otRows.filter(otOpenRec);
        const otOpen=otOpenRows
          .reduce((a,o)=>a+Math.max(0,Number(o.Amount||0)-sum('ot',o.OTID,['CONFIRMED'])),0);
        const otCollected=otRows.reduce((a,o)=>a+(o.Status==='PAID'?Number(o.Amount||0):sum('ot',o.OTID,['CONFIRMED'])),0);
        // extra charges (now separate payables): open = still owed, collected = confirmed slips
        const chs=chBy[String(s.StudentID)]||[];
        // chargeOpen_ — a charge that is PAID or CANCELLED is settled. Without it a waived fee stayed
        // on the family's balance for ever, which is the same class of mistake as the cash one below.
        /* ...each AFTER its share of this month's discount, and the bill too (tuitionOpen below) — the parent's
         * screen always netted it, this list did not, so a family that paid exactly what it was asked for
         * read as owing the discount (2026-12-15, see slipTarget_). */
        const dAlloc=discountAlloc_(s.StudentID, month);
        const chOpen=chs.filter(chargeOpen_).reduce((a,c)=>a+Math.max(0,Number(c.Amount||0)-Number(dAlloc.byCharge[c.ChargeID]||0)-sum('charge',c.ChargeID,['CONFIRMED'])),0);
        const chCollected=chs.reduce((a,c)=>a+sum('charge',c.ChargeID,['CONFIRMED']),0);
        // Money the parent HAS sent that is only waiting for the school to check the slip. It is not
        // collected yet, but calling it "ค้างชำระ" blames the family for the school's own queue.
        const otPending=otOpenRows.reduce((a,o)=>a+sum('ot',o.OTID,['SUBMITTED','PENDING_VERIFY']),0);
        const chPending=chs.reduce((a,c)=>a+sum('charge',c.ChargeID,['SUBMITTED','PENDING_VERIFY']),0);
        const amount=b?Number(b.Amount||0):0;
        // advance payment covers this month's tuition IN FULL → counts as collected (extras/OT are
        // tracked separately and are still owed). Capping this at the current plan price left the
        // difference showing as an unpaid balance the moment a package price changed.
        const prepay = prepayInfo_(s.StudentID, month);
        /* A PREPAID MONTH NO LONGER HAS A BILL AT ALL (v285) — and the money is still the school's.
         *
         * This read the credit off the bill, so the day issueBill started refusing to re-bill a
         * month that was already paid for, every covered month would have quietly dropped out of
         * "รายได้รวม". The school would have seen its own takings shrink by one month's tuition per
         * prepaid child, for a change that was supposed to be about not sending a duplicate.
         *
         * With a bill, the figure is unchanged (billTuition_, so a bill issued at an old price still
         * settles in full). Without one, it is the tuition that month WOULD have been — the same
         * arithmetic issueBill would have used, proration and monthly discount included.
         */
        const prepaidTuition = !prepay ? 0 : (b ? billTuition_(b)
          : (()=>{ const pl=studentPlan(s), pp=pl.price||0;
              return tuitionForMonth_(s, month, Math.max(0, pp-studentDiscount_(s,pp))).amount; })());
        const billConfirmed = b ? sum('bill', b.BillingID, ['CONFIRMED']) : 0;
        const billPending = b ? sum('bill', b.BillingID, ['SUBMITTED', 'PENDING_VERIFY']) : 0;
        /* Tuition still owed, after the advance-payment credit and any confirmed slips — and after
         * the bill's own Status.
         *
         * CASH. A bill settled in cash is stamped PAID and has no slip, so `amount − prepaid −
         * confirmedSlips` still came to the whole bill: the same money was counted as COLLECTED (the
         * line below reads Status==='PAID') and as OUTSTANDING, at the same time, and `paid` read
         * false so the family was in neither the paid count nor honestly in the unpaid one. A school
         * that takes cash saw its own takings as a debt. Reported 2026-08-24.
         */
        const billPaid = !!b && String(b.Status||'').toUpperCase()==='PAID';
        const tuitionOpen = billPaid ? 0 : Math.max(0, amount - prepaidTuition - (b ? dAlloc.bill : 0) - billConfirmed);
        const otherOpen = otOpen + chOpen;                 // OT + extra charges — NOT tuition
        // of what is still open, how much is already sitting in the admin's slip queue
        const tuitionPending = Math.min(tuitionOpen, billPending);
        const otherPending = Math.min(otherOpen, otPending + chPending);
        const due = tuitionOpen + otherOpen;               // what this family actually still owes
        // money actually IN = tuition (full if PAID else confirmed slips) + prepaid tuition + confirmed charges + paid OT
        const collected = (b ? (b.Status==='PAID'?amount:billConfirmed) : 0) + prepaidTuition + chCollected + otCollected;
        // "paid" now means the TUITION is settled — by transfer, in cash, or in advance. The raw sheet
        // Status alone said UNPAID for a prepaid month, so the finance list showed a debt that was
        // already paid months ago.
        const paid = tuitionOpen<=0 && (!!b || !!prepay);
        // the PARTS of `collected`, named. `collected` itself is every baht received from this family
        // this month — tuition, extra charges and OT together — which is not what a line labelled
        // "ค่าเทอม" may show. Splitting it is what lets each be reported as itself.
        const tuitionIn = (b ? (b.Status==='PAID'?amount:billConfirmed) : 0) + prepaidTuition;
        // the same refs the pending sums above read — bill, open OT rows, this month's charges
        const slipOn=[b?'bill|'+b.BillingID:'', ...otOpenRows.map(o=>'ot|'+o.OTID), ...chs.map(c=>'charge|'+c.ChargeID)]
          .reduce((a,k)=>{ const d=slipWaitOn[k]||''; return d>a?d:a; },'');
        // ReceiptDate = the day the school accepted the money; bills older than that column only have PaidDate
        const paidOn = billPaid ? (isoDay(b.ReceiptDate)||isoDay(b.PaidDate)) : '';
        return {studentId:s.StudentID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,plan:s.Plan,
          amount,collected,tuitionIn,chCollected,otCollected,otOpen,chOpen,tuitionOpen,otherOpen,due,paid,
          tuitionPending,otherPending,pendingVerify:tuitionPending+otherPending,
          prepaid:!!prepay,prepay:prepay||null,prepaidTuition,
          partial:!b?false:(tuitionOpen>0 && (billConfirmed>0||prepaidTuition>0)),
          /* `paused` = away RIGHT NOW. `pauseScheduled` = a leave is on record and has not started,
           * which is the same distinction staff already have (endScheduled). A child whose leave
           * begins on the 4th is at school on the 2nd: still billed, still on the class list, still
           * expected — and the finance screen showed NOTHING about her at all while the dashboard
           * card listed her under "นักเรียนลาชั่วคราว". Two screens, two answers (2026-09-02). */
          paused:studentPaused_(s), pauseFrom:ymd(s.PauseFrom||''), pauseTo:ymd(s.PauseTo||''),
          pauseScheduled: !studentPaused_(s) && !!ymd(s.PauseFrom||'') && todayLocal() < ymd(s.PauseFrom),
          waived:!b && !prepay && !!billWaivedOn_(s.StudentID, month),
          status:b?b.Status:'NO_BILL',slipAmount:b?b.SlipAmount||0:0, slipOn, paidOn}; })
        // children currently attending first, those on temporary leave at the bottom
        .sort((a,b2)=>(a.paused?1:0)-(b2.paused?1:0));
      /* WHO IS ON THE "เงินเดือนคุณครู" CARD — and the one thing this filter must never do.
       *
       * Reported 2026-09-29: คุณเติ้ล was ticked "ไม่อยู่ในระบบเงินเดือน" and still appeared here.
       * The payroll SCREEN had been taught the rule (payableStaff in app.js) and this had not, so the
       * two lists disagreed about who the school pays — and the "4/12 สรุปแล้ว" counter was measuring
       * itself against a denominator that included people nobody was ever going to run.
       *
       * The same omission was hiding a second one: nothing here excluded people who had LEFT, so a
       * teacher who finished in June was still listed every month afterwards at ฿0 ยังไม่สรุป.
       *
       * 🔴 BUT A LEAVER'S FINAL PAYSLIP IS A REAL EXPENSE. salaryExpense is Σ net over this list and
       * it is the pink "รายจ่ายรวม" tile — so filtering on "can still be paid" alone would have taken
       * a genuine, saved salary out of the school's own expense total the month somebody left. That
       * is not a tidier list, it is a wrong accounts figure.
       *
       * So the rule is: A ROW FOR THIS MONTH ALWAYS COUNTS, whoever it belongs to. Somebody is only
       * dropped when they are both unpayable AND have nothing saved for this month — which is
       * exactly คุณเติ้ล and the June leaver, and never anybody who was actually paid.
       *
       * `noPayroll_` is the same helper listStaff answers with, so the two lists cannot drift.
       */
      /* ⚠️ `Role==='Teacher'` IS A DECISION, NOT AN OVERSIGHT — do not widen it.
       *
       * It means the ผอ.'s own salary is NOT in this card and NOT in salaryExpense, so it does not
       * reach the pink "รายจ่ายรวม" tile. That looks like a bug from the code alone, and it is not:
       * the payroll screen WILL run her payslip (payableStaff keeps her — she is an Admin who is
       * paid), and the school's answer when this was put to them on 2026-09-29 was "ถูกแล้ว —
       * อย่านับรวม คงไว้แบบนี้". The director's pay is accounted for apart from the nursery's
       * operating costs, which is an ordinary thing for an owner-run school.
       *
       * Written down because the next person to read this line — including me — will see a filter
       * that drops a paid employee from an expense total and reach for it. Changing it moves a
       * money figure the school reads every month, so it needs the school to say so first.
       * Pinned by test_payroll_screen.js §1c.
       */
      const staff=M.staff.filter(s=>s.Role==='Teacher').map(s=>{ const pr=M.payroll.find(x=>x.StaffID===s.StaffID&&ym(x.Month)===month);
        return {staffId:s.StaffID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,net:pr?pr.NetPay:0,paid:!!pr&&pr.SlipSent==='YES',computed:!!pr,
          _keep: !!pr || (!noPayroll_(s) && !staffEnded_(s))}; })
        .filter(s=>s._keep).map(s=>{ delete s._keep; return s; });
      /* THREE KINDS OF MONEY, KEPT APART.
       *
       * `tuitionCollected` has never been tuition: it is Σ collected — tuition, extra charges and OT
       * added together. The dashboard printed it under "ค่าเทอมรายเดือน · เก็บได้", and then added
       * otCollected to it for the month's total, counting OT twice. Reported 2026-08-24 as "ระบบแสดง
       * ยอดเงินไม่ถูกต้อง": a ฿2,000 entry fee was nowhere on the screen while the totals were quietly
       * over by the OT.
       *
       * The name is kept (older callers) but every screen now uses the precise ones below.
       */
      const collectedTuition=students.reduce((a,s)=>a+Number(s.tuitionIn||0),0);
      const collectedCharges=students.reduce((a,s)=>a+Number(s.chCollected||0),0);
      const collectedOT=students.reduce((a,s)=>a+Number(s.otCollected||0),0);
      const collectedAll=collectedTuition+collectedCharges+collectedOT;
      const tuitionCollected=collectedAll;                 // legacy name — it always meant "everything"
      const otCollected=collectedOT;
      // TUITION outstanding means tuition — it used to be (due − collected), which folded OT and extra
      // charges into a tile labelled "ค้างค่าเทอม". They are reported separately as otherOutstanding.
      const tuitionOutstanding=students.reduce((a,s)=>a+Number(s.tuitionOpen||0),0);
      const otherOutstanding=students.reduce((a,s)=>a+Number(s.otherOpen||0),0);
      // otherOutstanding is OT + extra charges TOGETHER, which is why an entry fee could hide inside
      // it without ever appearing on a screen. Each is now also reported on its own.
      const chargesOutstanding=students.reduce((a,s)=>a+Number(s.chOpen||0),0);
      const otOutstanding=students.reduce((a,s)=>a+Number(s.otOpen||0),0);
      const salaryExpense=staff.reduce((a,s)=>a+s.net,0);
      const income=collectedAll;                           // was collectedAll + OT again
      return {month, students, staff, income, tuitionCollected, otCollected, tuitionOutstanding, otherOutstanding,
        collectedTuition, collectedCharges, collectedOT, collectedAll, chargesOutstanding, otOutstanding,
        expense:salaryExpense, net:income-salaryExpense,
        prepaidStudents:students.filter(s=>s.prepaid).length,
        /* a waived month is not a family who has yet to pay, so it is not in "ชำระแล้ว X จาก Y" */
        studentsPaid:students.filter(s=>s.paid).length, studentsTotal:students.filter(s=>!s.waived).length,
        studentsWaived:students.filter(s=>s.waived).length,
        staffPaid:staff.filter(s=>s.computed).length, staffTotal:staff.length}; },

    /* ═══ 💰 รายได้ย้อนหลัง (Phase C · ผอ. 2026-10-21) ═════════════════════════════════════════
     *
     * ตัวเลขเดือนนี้ตัวเดียวตอบไม่ได้ว่า "ดีขึ้นหรือแย่ลง" — ซึ่งเป็นคำถามเดียวที่เจ้าของโรงเรียน
     * ถามจริงๆ เวลามองตัวเลขรายได้
     *
     * 🔴 เรียก financeSummary ตัวเดิมซ้ำ 3 เดือน ไม่ได้คำนวณสูตรใหม่
     *
     * ถ้าเขียนสูตรรายได้ขึ้นมาอีกชุดเพื่อให้มันเร็วขึ้น วันหนึ่งกราฟบนหน้าแรกกับหน้าการเงินจะไม่
     * ตรงกัน และ **วันนั้นจะไม่มีใครรู้ว่าอันไหนถูก** · เรื่องเงินมีได้แค่แหล่งเดียว
     * (บทเรียนเดียวกับที่ tuitionCollected เคยไม่ใช่ค่าเทอม และการ์ดสองใบบนจอเดียวเถียงกันเอง)
     *
     * คืนเฉพาะ "ตัวเลขต่อเดือน" ไม่ได้คืนรายชื่อเด็กของสามเดือน — การ์ดบนหน้าแรกไม่ต้องใช้ และ
     * payload ที่ใหญ่โดยไม่จำเป็นคือเวลารอของแอดมินทุกเช้า
     */
    financeTrend: p => {
      { const me=staffById(p&&p.staffId); if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน'); }
      const n=Math.min(Math.max(parseInt((p&&p.months)||3,10)||3,1),12);
      const base=ym((p&&p.month)||todayLocal().slice(0,7));
      const [Y,Mo]=base.split('-').map(Number);
      const out=[];
      for(let i=n-1;i>=0;i--){
        const d=new Date(Y, Mo-1-i, 1);
        const m=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
        const f=H.financeSummary({month:m})||{};
        out.push({ month:m, collected:Number(f.collectedAll||0), income:Number(f.income||0),
          expense:Number(f.expense||0), net:Number(f.net||0) });
      }
      return { months: out };
    },

    /* ═══ 📒 ยอดค้างชำระย้อนหลัง (ผอ. 16/12/26) ═══════════════════════════════════════════════
     *
     * "อยากให้มีอีกส่วนหนึ่งที่แสดงถึงยอดค้างชำระในเดือนต่างๆ ย้อนหลัง … เพราะพอเข้าไปดูย้อนหลังยังมี
     * ค้างชำระของผู้ปกครองบางท่านอยู่ ซึ่งถ้าไม่ได้เข้าไปดูเดือนย้อนหลังก็จะไม่ทราบเลย"
     * การ์ดค้างชำระตอบได้ทีละเดือน — หนี้ OT เดือนก่อนหายไปจากจอทันทีที่เปลี่ยนเดือน
     *
     * 🔴 เรียก financeSummary ตัวเดิมทีละเดือน เหมือน financeTrend — ไม่มีสูตรเงินชุดที่สอง
     * ยอดของเดือนใดในรายการนี้ = ตัวเลขที่การ์ดค้างชำระของเดือนนั้นแสดงพอดี (ส่วนลด สลิปที่ยืนยัน
     * เงินสด ชำระล่วงหน้า ถูกหักด้วยกฎเดียวกันทั้งหมด) · tools/test_finance_arrears.js ตรึงไว้
     *
     * เฉพาะเดือน "ก่อน" เดือนปัจจุบัน — เดือนนี้การ์ดเดิมแสดงอยู่แล้ว นับซ้ำจะทำให้ยอดสองการ์ดบวกกันไม่ได้
     * เริ่มจากเดือนแรกที่มีบิล / OT / ค่าใช้จ่ายเพิ่มเติม · เพดาน 36 เดือนกันข้อมูลวันที่เพี้ยนพาวนไม่จบ
     */
    financeArrears: p => {
      { const me=staffById(p&&p.staffId); if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน'); }
      const base=ym((p&&p.month)||todayLocal().slice(0,7));
      const firsts=[];
      (M.payments||[]).forEach(b=>{ const m=ym(b.Month); if(m) firsts.push(m); });
      (M.otDaily||[]).forEach(o=>{ const m=ym(o.Date); if(m) firsts.push(m); });
      (M.studentCharges||[]).forEach(c=>{ const m=ym(c.Month); if(m) firsts.push(m); });
      const valid=firsts.filter(m=>/^\d{4}-\d{2}$/.test(m) && m<base).sort();
      const months=[];
      if(valid.length){
        const [BY,BM]=base.split('-').map(Number);
        for(let i=1;i<=36;i++){
          const d=new Date(BY, BM-1-i, 1);
          const m=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
          if(m<valid[0]) break;
          months.push(m);
        }
      }
      const byStd={};
      months.forEach(m=>{
        const f=H.financeSummary({month:m})||{};
        (f.students||[]).forEach(s=>{
          const tu=Number(s.tuitionOpen||0), ch=Number(s.chOpen||0), ot=Number(s.otOpen||0);
          const due=tu+ch+ot; if(!(due>0)) return;
          const k=String(s.studentId);
          const r=byStd[k]||(byStd[k]={studentId:s.studentId,name:s.name,nameEN:s.nameEN,nick:s.nick,nickEN:s.nickEN,
            paused:!!s.paused,total:0,tuition:0,charges:0,ot:0,pending:0,months:[]});
          const pend=Number(s.pendingVerify||0);
          r.months.push({month:m,tuition:tu,charges:ch,ot,due,pending:pend});
          r.total+=due; r.tuition+=tu; r.charges+=ch; r.ot+=ot; r.pending+=pend;
        });
      });
      // the one who owes most first; each child's months newest first (months[] is already newest-first)
      const r2=x=>Math.round(x*100)/100;            // to the satang — a sum of decimals must not print 699.9999
      const students=Object.keys(byStd).map(k=>byStd[k]);
      students.forEach(s=>['total','tuition','charges','ot','pending'].forEach(q=>{ s[q]=r2(s[q]); }));
      students.sort((a,b)=>b.total-a.total);
      const sum=key=>r2(students.reduce((a,s)=>a+s[key],0));
      return { before:base, from:months.length?months[months.length-1]:'', to:months.length?months[0]:'',
        students, total:sum('total'), tuition:sum('tuition'), charges:sum('charges'), ot:sum('ot'), pending:sum('pending') };
    },

    // ---------- Admin ----------
    dashboard: () => { const std=activeStudents();
        // class list = CLASSES rows ∪ departments master ∪ every class a student is actually in,
        // so students in a department without a CLASSES row are never hidden from the dashboard.
        const names=[]; const add=n=>{ if(n&&names.indexOf(n)<0)names.push(n); };
        (M.classes||[]).forEach(c=>add(c.ClassName)); (Array.isArray(cfg.Departments)?cfg.Departments:String(cfg.Departments||'').split(',')).forEach(d=>add(String(d).trim())); std.forEach(s=>add(s.Class));
        const cls=names.map(name=>{ const studs=std.filter(s=>s.Class===name);
        const stat=studs.map(s=>{ const a=M.studentAttendanceToday.find(x=>x.StudentID===s.StudentID); return {studentId:s.StudentID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,           // ...||a.Time: on GAS deriveStudentToday_ only ever sets Status and Time, so CheckIn alone
          // was always blank here — the same fallback teacherClassAttendance has always had.
          status:a?a.Status:'ABSENT', in:a?(a.CheckIn||(a.Status==='IN'?a.Time:'')||''):'', out:a?(a.CheckOut||(a.Status==='OUT'?a.Time:'')||''):'', reason:a?a.Reason:'',
          // back on the list because the return date has come — still marked, until someone confirms
          pauseDue:pauseDue_(s), pauseTo:ymd(s.PauseTo||'')}; });
        return {className:name,total:studs.length,in:stat.filter(s=>s.status==='IN').length,out:stat.filter(s=>s.status==='OUT').length,leave:stat.filter(s=>s.status==='LEAVE').length,absent:stat.filter(s=>s.status==='ABSENT').length,students:stat}; })
        .filter(c=>c.total>0 || (M.classes||[]).some(mc=>mc.ClassName===c.className)); // hide empty extra depts, keep real classes
      /* staff with check-in turned OFF never clock in — exclude them entirely (not counted, not
       * "absent") — and NOR DOES ANYONE WHOSE LAST DAY HAS PASSED.
       *
       * Reported 2026-09-01: a teacher whose EndDate was 31/08 was still on this card the next
       * morning, counted as ขาด/ลา, dragging the school's attendance to 83% (5/6). The check-in
       * itself has always refused her (assertStaffStarted_ throws ENDED), and the monthly report has
       * always filtered her out — this one screen, the one an admin opens every morning, did not.
       * It asked staffStarted_ and never the other end of the same question. */
      /* 🗓️ somebody whose day off it is (their own week, atomWorkday_) is not expected — left off unless they came in */
      const _offToday=s=>!worksOn_(s, todayLocal()) && !(M.staffAttendanceToday.find(x=>x.StaffID===s.StaffID)||{}).Status;
      const staffStat=M.staff.filter(s=>s.Role==='Teacher'&&requiresCheckin_(s)&&staffStarted_(s)&&!staffEnded_(s)&&!staffPaused_(s)&&!_offToday(s)).map(s=>{ const a=M.staffAttendanceToday.find(x=>x.StaffID===s.StaffID)||{};
        const onLeave=a.Status==='LEAVE'; return {staffId:s.StaffID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,dept:s.Department, status:a.Status||'ABSENT',
          checkIn:onLeave?'':(a.CheckIn||''), checkOut:onLeave?'':(a.CheckOut||''), late:onLeave?0:(a.Late||0), remark:onLeave?(a.Reason||'ลา'):''}; });
      return {classes:cls, staff:staffStat, pendingLeaves:M.leaves.filter(l=>l.Status.startsWith('PENDING')).length,
        // Children on a temporary leave, and the ones whose return date has come. They used to be
        // invisible on the one screen the admin looks at every morning: away for a month with nothing
        // to say so, and back with nothing to say that either.
        paused:H.pausedStudents(),
        /* ...and the children who START soon. They are off every list about who is here (they are
         * not here), which is right — and would leave an admin with no sign that three families
         * join on Monday. Named on the one screen they open every morning, in date order. */
        starting:H.startingStudents(),
        /* ...and the STAFF whose last day has gone. Asked 2026-09-01: "ควรขึ้นแจ้งเตือน Admin ว่าให้
         * นำชื่อออกจากระบบ". Taking them off the attendance card above is right, but a record that
         * quietly stops appearing is a record nobody ever tidies up — and they still hold a login.
         * Named here, on the screen the admin opens every morning, until somebody deals with them.
         * NOT deleted automatically: the school's own reason is that people come back, and the
         * record carries their whole payroll and attendance history. */
        endedStaff:H.endedStaff(),
        holidays:(M.holidays||[]).map(h=>({Date:h.Date,NameTH:h.NameTH,NameEN:h.NameEN})), bigCleaning:bigCleaningList_(),
        // whether today is open, and TO WHOM — travels with the dashboard so the screen never has to
        // work it out from holidays/bigCleaning and get the Big Cleaning case wrong again
        day: schoolDayFor_(todayLocal())}; },
    // Teacher home attendance card: today's มา/ลา/ขาด per class, scoped to the classes this teacher covers
    // (homeroom teacher = own class; multi-class teacher = those; Leader/Admin-equivalent = every class).
    teacherClassAttendance: p => { const me=staffById(p.staffId)||{};
      const covered=coveredClasses_(me).map(c=>c.ClassName); const std=activeStudents();
      const cls=covered.map(name=>{ const studs=std.filter(s=>String(s.Class)===String(name));
        const stat=studs.map(s=>{ const a=M.studentAttendanceToday.find(x=>x.StudentID===s.StudentID);
          return {studentId:s.StudentID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,
            status:a?a.Status:'ABSENT', in:a?(a.CheckIn||a.Time||''):'', out:a?a.CheckOut||'':''}; });
        return {className:name,total:studs.length,in:stat.filter(s=>s.status==='IN').length,out:stat.filter(s=>s.status==='OUT').length,
          leave:stat.filter(s=>s.status==='LEAVE').length,absent:stat.filter(s=>s.status==='ABSENT').length,students:stat}; })
        .filter(c=>c.total>0);
      return {classes:cls, seeAll:(me.PositionLevel==='Admin'||me.PositionLevel==='Leader'||me.Role==='Admin')}; },
    pendingLeaves: p => { const lv=staffById(p.staffId).PositionLevel; if(lv==='Admin')return M.leaves.filter(l=>l.Status==='PENDING_ADMIN').map(leaveView_); if(lv==='Leader')return M.leaves.filter(l=>l.Status==='PENDING_LEADER').map(leaveView_); fail('NO_PERMISSION','ตำแหน่งนี้ไม่มีสิทธิ์อนุมัติ'); },
    // `ended` = employment is over TODAY (status INACTIVE, or a last working day that has passed);
    // `endScheduled` = a leaving date is on record but has not arrived, so they are still staff.
    listStaff: p => rosterForTeacher_(p, 'staff', M.staff.map(s=>Object.assign({RequireCheckin: requiresCheckin_(s),
      ended: staffEnded_(s), endScheduled: !staffEnded_(s) && !!ymd(s.EndDate||''),
      // "works here, the school does not pay them" — see noPayroll_. Answered HERE rather than left
      // to each screen to read off the raw cell, which arrives as 'YES', true or 1 depending on how
      // the row was written.
      noPayroll: noPayroll_(s),
      paused: staffPaused_(s), pauseFrom: ymd(s.PauseFrom||''), pauseTo: ymd(s.PauseTo||''),
      pauseReason: s.PauseReason||'', pauseRemark: s.PauseRemark||'',
      pauseSalaryMode: String(s.PauseSalaryMode||''), pauseSalaryAmount: Number(s.PauseSalaryAmount||0),
      pauseDue: staffPauseDue_(s)}, s, {PasswordHash: undefined, Password: undefined}))),   // 🔴 a credential is on no list, hashed or not (2027-01-01)
    /** Staff whose last working day has passed and who are still on the roster — the admin's list of
     *  records to close out. Kept, never auto-deleted: people come back, and the row carries their
     *  payroll and attendance history. Sorted by who left longest ago. */
    endedStaff: () => M.staff.filter(s=>staffEnded_(s))
      .map(s=>({staffId:s.StaffID, nick:s.Nickname||s.NameTH||s.Name||s.StaffID,
        name:s.NameTH||s.Name||'', role:s.Role||'',
        // de-duplicated: rows written by the old joined-value checkbox hold each department twice
        dept:String(s.Department||'')==='*'?'*':(function(){ const seen={},k=[];
          String(s.Department||'').split(',').forEach(x=>{ const n=x.trim(); if(n&&!seen[n]){seen[n]=1;k.push(n);} }); return k.join(','); })(),
        endDate:ymd(s.EndDate||''), reason:s.EndReason||'',
        // still holding a login is the part that needs acting on, not the tidiness
        hasLogin: !!(s.LineUID||s.PasswordHash),
        status:String(s.Status||'')}))
      .sort((a,b)=>String(a.endDate).localeCompare(String(b.endDate))),
    // the caller's own staff record (sanitized — no PasswordHash) so screens don't rely on client MOCK.staff.
    staffSelf: p => { const s=staffById(p.staffId); if(!s.StaffID)return null;
      const grp=(M.staffGroups||[]).find(g=>g.GroupName===s.StaffGroup)||null;
      return { StaffID:s.StaffID, NameTH:s.NameTH, NameEN:s.NameEN, Nickname:s.Nickname, NicknameEN:s.NicknameEN,
        Role:s.Role, PositionLevel:s.PositionLevel, Position:s.Position, Department:s.Department,
        StaffGroup:s.StaffGroup, Phone:s.Phone, DOB:s.DOB, StartDate:s.StartDate,
        /* the last 6 digits are what a forgotten slip password is recovered with (Password.gs) — a picked-up phone
         * must not be able to read them off this very app */
        NationalID: String(s.NationalID||'').replace(/\d(?=(?:\D*\d){0,5}\D*$)/g,'•'), HasNid: String(s.NationalID||'').replace(/\D/g,'').length===13,
        SlipPwSet: !/^(1234)?$/.test(String(s.PasswordHash||s.Password||'')), Email:s.Email, GoogleLinked: !!s.GoogleSub,
        // education — optional everywhere; the screens print '-' rather than guessing
        Education:s.Education||'', EduMajor:s.EduMajor||'', EduGradDate:ymd(s.EduGradDate||''),
        RequireCheckin: requiresCheckin_(s), MustChangePassword: !!s.MustChangePassword,
        CanClassOrg: canOrganize_(s), CanFoodMenu: canFoodMenu_(s),
        /* THE FACT, NEVER THE DATE. The screen needs to know not to draw two clock-in buttons the
         * server will refuse — but a leaving date is the admin's to give, and nobody learns their
         * last day from an app (the rule this whitelist exists for). `ended` is only ever true once
         * the day has PASSED, which they discover anyway the moment they are signed out; a date set
         * in advance and not yet arrived stays invisible here, as it always has. */
        ended: staffEnded_(s),
        /* THE OTHER END OF THE SAME RULE. StartDate is already above — unlike a leaving date it is
         * something the person agreed to and needs to see — but the app should not be deciding
         * "has it arrived yet" from a string and its own idea of today. The server owns the clock
         * (see the Timezone config), so it owns the answer. Mirrors `ended` exactly. */
        notStarted: !staffStarted_(s),
        /* ...AND THE THIRD, which had no answer here at all (v393). ลาชั่วคราว is the one state of
         * the three that is temporary and that the person has agreed to, so unlike a leaving date it
         * is theirs to see — and the return date is the single most useful thing on the screen the
         * app draws from it. The server owns the clock here too. */
        paused: staffPaused_(s), pauseTo: ymd(s.PauseTo||''), pauseFrom: ymd(s.PauseFrom||''),
        GroupIn: grp&&grp.CheckInTime||'', GroupOut: grp&&grp.CheckOutTime||'' }; },
    setRequireCheckin: p => { const s=M.staff.find(x=>x.StaffID===p.staffId); if(s) s.RequireCheckin=!!p.value; return {staffId:p.staffId, value:!!p.value}; },
    /**
     * A member of staff edits their OWN record. staffId is injected server-side, so this can only
     * ever be the caller's own row — the whitelist decides WHICH OF THEIR OWN FIELDS they may touch.
     *
     * Widened 2026-09-12: "ข้อมูลส่วนตัวของคุณครู … สามารถแก้ไขได้ในส่วนของข้อมูลส่วนตัวทั้งหมด
     * ยกเว้นเรื่องเงิน/เวลา/การตั้งค่าที่เป็นเงื่อนไขของโรงเรียน". NameTH joins the list — a teacher
     * who marries should not have to ask an admin to spell their own name.
     *
     * WHAT IS DELIBERATELY NOT HERE, and why each one. This list is the whole security of the route,
     * so a field added to it without a reason is a field somebody can give themselves:
     *
     *   BaseSalary, BankName, BankAccount, ContributionOpening/Accum/Locked, PauseSalary*  — MONEY.
     *     Naming your own salary, or where it is paid, is the definition of what this must not allow.
     *   StaffGroup, RequireCheckin, StartDate, EndDate, PauseFrom/To  — TIME. These decide when the
     *     person is late, whether they clock in at all, and which days they are paid for.
     *   Role, PositionLevel, Position, Department, Classes, CanClassOrg, CanFoodMenu, ReportsTo  —
     *     THE SCHOOL'S OWN SETTINGS. Every one is a permission: Role picks the app they see,
     *     Department='*' is what makes somebody a head teacher, CanClassOrg hands out the organise
     *     tool. A teacher who could write these could promote themselves to Admin.
     *   NationalID  — IT IS THE USERNAME. The password screen says so ("ชื่อผู้ใช้ (เลขบัตร ปชช.)"),
     *     and it is the key that finds the person. Editing it is changing how you sign in, not a
     *     personal detail, and a typo would lock somebody out of their own account.
     *   LineUID, GoogleSub, PasswordHash, Status  — credentials and identity, never typed by hand.
     */
    saveStaffSelf: p => { const s=staffById(p.staffId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      const d=p.data||{};
      const em = d.Email!==undefined ? engEmail_(M.staff, d.Email, 'StaffID', p.staffId) : undefined;  // before any write
      // a blank legal name is not an edit, it is a payslip with nobody on it — and the roster, the
      // approval queues and every LINE message to a parent print this field
      if(d.NameTH!==undefined && !String(d.NameTH).trim()) fail('BAD_INPUT','กรุณากรอกชื่อ-นามสกุล');
      const WATCH=['NameTH','NameEN','Nickname','NicknameEN','Phone','DOB','Email','Education','EduMajor','EduGradDate'];
      const before={}; WATCH.forEach(k=>{ before[k]=s[k]; });
      ['NameTH','NameEN','Nickname','NicknameEN','Phone','DOB','Photo','Education','EduMajor','EduGradDate']
        .forEach(k=>{ if(d[k]!==undefined) s[k]=d[k]; });
      if(em!==undefined) s.Email=em;
      /* LEAVE A TRAIL. More fields being editable means more that can be changed quietly, and the one
       * question an admin will ask is "who changed this name?". Only the fields that ACTUALLY moved
       * are listed, so a save that touched nothing does not produce a line saying it did. Photo is
       * not watched on purpose — it is a Drive URL that changes on every upload and would report a
       * change every time somebody re-picked the same picture. */
      const moved=WATCH.filter(k=>String(before[k]||'')!==String(s[k]||''));
      if(moved.length) logAct('saveStaffSelf',p.staffId,'แก้ไขข้อมูลส่วนตัว: '+moved.join(', '),actorOf(p));
      return {ok:true, staffId:p.staffId, changed:moved}; },
    // the Admin roster keeps paused children visible (with a flag) — hiding them would leave no way
    // to see who is away, or to bring them back
    listStudents: p => rosterForTeacher_(p, 'students', enrolledStudents().map(s=>Object.assign({ageMonth:ageMonths(s.DOB),
      paused:studentPaused_(s), pauseFrom:ymd(s.PauseFrom||''), pauseTo:ymd(s.PauseTo||''), pauseReason:s.PauseReason||'',
      // a last day already set but not reached — the roster says so while there is still time to fix it
      endScheduled:endScheduled_(s), endDate:ymd(s.EndDate||''), endReason:s.EndReason||'', noConsent:consentNo_(s.StudentID)}, s))),
    /**
     * Admin puts a child on temporary leave, or brings them back. Admin only.
     * { studentId, paused:true, from?, to?, reason? } | { studentId, paused:false }
     */
    /* Staff temporary leave. On GAS this is SHADOWED by the setStaffPause route (src/Staff.gs), which
     * writes one row in place — the engine persists whole collections and must not be the live path
     * for a STAFF write. This version is what the local/mock build and the client tests run on, and
     * it is the shared statement of the rule. Admin only.
     * { staffId (the admin), targetId, from, to?, reason, remark?, salaryMode?, salaryAmount? }
     * | { targetId, paused:false } */
    setStaffPause: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=staffById(p.targetId||p.staffId); if(!s||!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      if(p.paused===false){ s.PauseFrom=''; s.PauseTo=''; s.PauseReason=''; s.PauseRemark='';
        s.PauseSalaryMode=''; s.PauseSalaryAmount='';
        logAct('setStaffPause',s.StaffID,'กลับมาทำงานตามปกติ',actorOf(p));
        return {ok:true,staffId:s.StaffID,paused:false}; }
      const from=ymd(p.from||''); if(!from)fail('BAD_INPUT','กรุณาระบุวันที่เริ่มลาชั่วคราว');
      const to=p.to?ymd(p.to):''; if(to && to<from)fail('BAD_INPUT','วันที่กลับมาทำงานต้องไม่ก่อนวันที่เริ่มลา');
      // the reason is the admin's own words and is REQUIRED — a pause with no reason is a mystery
      // six months later when somebody asks why this person was not paid
      const reason=String(p.reason||'').trim(); if(!reason)fail('BAD_INPUT','กรุณาระบุเหตุผลการลาชั่วคราว');
      const mode=String(p.salaryMode||'').toUpperCase();
      if(['','NONE','HALF','CUSTOM'].indexOf(mode)<0)fail('BAD_INPUT','รูปแบบการจ่ายเงินเดือนไม่ถูกต้อง');
      if(mode==='CUSTOM' && String(p.salaryAmount==null?'':p.salaryAmount).trim()==='')
        fail('BAD_INPUT','กรุณากรอกจำนวนเงินเดือนที่จะจ่ายระหว่างลาชั่วคราว');
      s.PauseFrom=from; s.PauseTo=to; s.PauseReason=reason; s.PauseRemark=String(p.remark||'');
      s.PauseSalaryMode=mode; s.PauseSalaryAmount=mode==='CUSTOM'?Math.max(0,Number(p.salaryAmount)||0):'';
      logAct('setStaffPause',s.StaffID,'ลาชั่วคราว '+from+(to?(' – '+to):' เป็นต้นไป')+' · '+reason+' · '+(mode||'จ่ายตามปกติ'),actorOf(p));
      return {ok:true,staffId:s.StaffID,paused:staffPaused_(s),from,to,reason,salaryMode:mode}; },
    /* ═══ ☀️ SUMMER TERMS — a child who has finished, back for an agreed window ══════════════════
     *
     * Asked 2026-10-11. See termOn_ for the model and why it is a sheet rather than two columns.
     * Admin-only, like every other decision about a child's enrolment.
     */
    studentTerms: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const today=todayLocal();
      return (M.studentTerms||[])
        .filter(t=>!p.studentId || String(t.StudentID)===String(p.studentId))
        .map(t=>{ const s=studentById(t.StudentID)||{};
          const from=ymd(t.From||''), to=ymd(t.To||'');
          return { termId:t.TermID, studentId:t.StudentID,
            name:s.NameTH||s.Name||'', nick:s.Nickname||'', class:t.Class||s.Class||'',
            kind:String(t.Kind||'SUMMER').toUpperCase(), from, to,
            status:String(t.Status||'ACTIVE').toUpperCase(),
            // the last day a child actually comes — To is exclusive, and nobody thinks in exclusive
            lastDay: to ? shiftYmd_(to, -1) : '',
            days: (from&&to) ? Math.round((new Date(to)-new Date(from))/86400000) : 0,
            open: String(t.Status||'ACTIVE').toUpperCase()!=='CANCELLED' && (!from||today>=from) && (!to||today<to),
            upcoming: !!from && today<from,
            // 7 days' notice, so a window never closes on a morning nobody saw coming
            endingSoon: !!to && today<to && Math.round((new Date(to)-new Date(today))/86400000)<=7,
            note:t.Note||'' };
        })
        .sort((a,b)=>String(b.from).localeCompare(String(a.from))); },

    /**
     * Open a term, or change the dates of one that exists.
     *
     * `to` is EXCLUSIVE — the day after the last day, the same rule PauseTo follows — but the screen
     * asks for a LAST DAY, because that is what the school agrees with the family. The conversion
     * happens here, once, rather than in every caller.
     */
    setStudentTerm: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      const from=ymd(p.from||''); if(!from)fail('BAD_INPUT','กรุณาระบุวันเริ่ม');
      /* the screen sends a LAST DAY; `days` is the other way the school says the same thing
       * ("30 วัน", "60 วัน") and is accepted so neither has to be worked out by hand */
      let to=ymd(p.to||'');
      if(!to && Number(p.days)>0) to=shiftYmd_(from, Number(p.days));
      else if(to) to=shiftYmd_(to, 1);                      // the screen sends a LAST DAY; store it exclusive
      if(!to)fail('BAD_INPUT','กรุณาระบุวันสุดท้าย หรือจำนวนวัน');
      if(to<=from)fail('BAD_INPUT','วันสุดท้ายต้องอยู่หลังวันเริ่ม');

      const cls=String(p.class||s.Class||'').trim();
      if(!cls)fail('BAD_INPUT','กรุณาระบุชั้นเรียน');
      if(!(M.classes||[]).some(c=>String(c.ClassName)===cls))fail('BAD_INPUT','ไม่พบชั้นเรียน '+cls);

      const by=actorOf(p);
      let t = p.termId ? (M.studentTerms||[]).find(x=>String(x.TermID)===String(p.termId)) : null;
      if(p.termId && !t)fail('NOT_FOUND','ไม่พบช่วงเวลานี้');

      /* 🔴 TWO TERMS MAY NOT OVERLAP FOR ONE CHILD. Not tidiness: termOn_ takes the FIRST match, so
       * two overlapping rows would make which dates apply depend on row order — and the one that
       * decides whether a parent can check in today would be chosen by accident. */
      const clash=(M.studentTerms||[]).find(x=> String(x.StudentID)===String(p.studentId)
        && String(x.Status||'ACTIVE').toUpperCase()!=='CANCELLED'
        && (!t || String(x.TermID)!==String(t.TermID))
        && ymd(x.From||'') < to && from < ymd(x.To||'9999-12-31'));
      if(clash)fail('BAD_STATE','ช่วงเวลานี้ทับกับช่วง '+clash.TermID+' ('+ymd(clash.From)+' – '+ymd(clash.To)+')');

      if(t){
        const was=ymd(t.To||'');
        t.From=from; t.To=to; t.Class=cls; t.Note=String(p.note||t.Note||'');
        t.UpdatedBy=by.name||by.id; t.UpdatedAt=stampLocal();
        /* the agreed end date is OVERWRITTEN when a stay is extended (the school's choice,
         * 2026-10-12: "Admin จะไปสอบถามผู้ปกครองและนำข้อมูลมาแก้ในระบบ"), so the move itself is
         * written to the trail — otherwise "until when did we agree?" has no answer afterwards */
        logAct('setStudentTerm', t.TermID, 'แก้ช่วงเวลา '+from+' – '+to+(was&&was!==to?(' (เดิมถึง '+was+')'):''), by);
      } else {
        t={ TermID:nextSeqId_(M.studentTerms||[],'TermID','TM',4), StudentID:String(p.studentId),
            Kind:String(p.kind||'SUMMER').toUpperCase(), From:from, To:to, Class:cls,
            Status:'ACTIVE', Note:String(p.note||''), CreatedBy:by.name||by.id, CreatedAt:stampLocal(),
            UpdatedBy:'', UpdatedAt:'' };
        (M.studentTerms=M.studentTerms||[]).push(t);
        logAct('setStudentTerm', t.TermID, 'เปิดช่วงเวลา '+from+' – '+to+' · '+cls, by);
      }
      /* The child sits in a real classroom with real teachers, so the class on their record moves to
       * match — see the note on inSummerTerm_ for why this is NOT a separate "Summer" class. The
       * term keeps its own Class, so the history of which room they were in that summer survives. */
      s.Class=cls;
      return {ok:true, termId:t.TermID, studentId:t.StudentID, from, to,
              lastDay:shiftYmd_(to, -1), class:cls}; },

    /** Cancel a term — it stops counting immediately, and the row stays as the record that it happened. */
    cancelStudentTerm: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const t=(M.studentTerms||[]).find(x=>String(x.TermID)===String(p.termId));
      if(!t)fail('NOT_FOUND','ไม่พบช่วงเวลานี้');
      t.Status='CANCELLED'; t.UpdatedBy=(actorOf(p).name||actorOf(p).id); t.UpdatedAt=stampLocal();
      logAct('cancelStudentTerm', t.TermID, 'ยกเลิกช่วงเวลา '+ymd(t.From)+' – '+ymd(t.To), actorOf(p));
      return {ok:true, termId:t.TermID, status:'CANCELLED'}; },
    setStudentPause: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      if(INACTIVE[s.Status])fail('BAD_STATE','นักเรียนคนนี้ออกจากโรงเรียนแล้ว — ใช้เมนูรับกลับเข้าเรียนแทน');
      if(p.paused===false){ s.Status='ACTIVE'; s.PauseFrom=''; s.PauseTo=''; s.PauseReason='';
        logAct('setStudentPause',p.studentId,'กลับมาเรียนตามปกติ',actorOf(p));
        return {ok:true,studentId:p.studentId,status:'ACTIVE',paused:false}; }
      if(!p.from)fail('BAD_INPUT','ระบุวันที่เริ่มลาชั่วคราว');
      if(p.to && ymd(p.to)<ymd(p.from))fail('BAD_INPUT','วันที่กลับมาต้องไม่ก่อนวันที่เริ่มลา');
      s.Status=PAUSED_STATUS; s.PauseFrom=ymd(p.from); s.PauseTo=p.to?ymd(p.to):''; s.PauseReason=p.reason||'';
      logAct('setStudentPause',p.studentId,'ลาชั่วคราว '+s.PauseFrom+(s.PauseTo?(' – '+s.PauseTo):' เป็นต้นไป')+(s.PauseReason?(' · '+s.PauseReason):''),actorOf(p));
      return {ok:true,studentId:p.studentId,status:PAUSED_STATUS,paused:studentPaused_(s),from:s.PauseFrom,to:s.PauseTo,reason:s.PauseReason}; },
    /* ===== THE LAST DAY, RECORDED IN ADVANCE ====================================================
     *
     * Asked 2026-09-21. The school knows months ahead that a child finishes — they age out of the
     * nursery and move to a new school. Until now the only way to record that was withdrawStudent,
     * which takes effect the instant it is pressed: an Admin who knew in March had to either remove
     * the child in March or remember to come back in May. One of those loses a child who is still
     * here; the other is a reminder in somebody's head.
     *
     * THE REASON IS REQUIRED, exactly as it is for staff and for a pause. "Why did this child
     * leave?" is asked months later, by somebody who was not in the room, and the record is the only
     * thing left that can answer. The standard reasons are the withdrawal ones the school already
     * uses (graduated / moved / transferred / other) so the two exits are countable together.
     *
     * NOT A WITHDRAWAL, AND IT MUST NOT BECOME ONE HERE. Status is left alone: the child keeps
     * coming, keeps being checked in, keeps their journal, and is billed for the month they finish
     * in. studentEnded_ is what turns them off, on its own, when the day passes.
     * { staffId, studentId, endDate, reason, remark? } | { staffId, studentId, endDate:'' }
     */
    setStudentEnd: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      if(INACTIVE[s.Status])fail('BAD_STATE','นักเรียนคนนี้ออกจากโรงเรียนแล้ว');
      const end=ymd(p.endDate||'');
      if(!end){ s.EndDate=''; s.EndReason=''; s.EndRemark='';
        logAct('setStudentEnd',p.studentId,'ยกเลิกวันสิ้นสุดการเรียน',actorOf(p));
        return {ok:true,studentId:p.studentId,endDate:'',ended:false,endScheduled:false}; }
      /* A last day BEFORE the first day is not a short enrolment, it is a typo — and it would make a
       * child who has not started already finished, invisible from the moment they were entered. */
      const st=ymd(s.EnrollDate||'');
      if(st && end<st)fail('BAD_INPUT','วันสิ้นสุดการเรียนต้องไม่ก่อนวันเริ่มเรียน ('+st+')');
      const reason=String(p.reason||'').trim(); if(!reason)fail('BAD_INPUT','กรุณาระบุเหตุผลที่สิ้นสุดการเรียน');
      s.EndDate=end; s.EndReason=reason; s.EndRemark=String(p.remark||'');
      /* วันสุดท้ายผ่านไปแล้ว → การลาชั่วคราวที่ค้างอยู่ไม่มีความหมายอีก (จะไม่มีวันกลับมาเรียน)
       * ยกเลิกทิ้ง และเก็บของเดิมไว้ใน log เผื่อต้องย้อน · วันสุดท้ายที่ยังไม่ถึง ไม่แตะการลา
       * เพราะเด็กยังลาอยู่จริงจนถึงวันนั้น และการลาคือสิ่งที่ทำให้ไม่ถูกออกบิล — ลบทิ้งก่อนเวลา = เรื่องเงิน */
      let cleared='';
      if(studentEnded_(s) && (String(s.Status)===PAUSED_STATUS || ymd(s.PauseFrom||''))){
        cleared=' · ยกเลิกลาชั่วคราว '+ymd(s.PauseFrom||'')+'→'+(ymd(s.PauseTo||'')||'ไม่กำหนด');
        if(String(s.Status)===PAUSED_STATUS) s.Status='ACTIVE';
        s.PauseFrom=''; s.PauseTo=''; s.PauseReason=''; s.PauseRemark=''; }
      logAct('setStudentEnd',p.studentId,'สิ้นสุดการเรียน '+end+' · '+reason+cleared,actorOf(p));
      return {ok:true,studentId:p.studentId,endDate:end,reason,ended:studentEnded_(s),endScheduled:endScheduled_(s)}; },
    /**
     * Children finishing — the ones still to come and the ones already past, in one list.
     *
     * THIS IS THE "แจ้ง Admin" HALF OF THE DECISION (2026-09-21): the cut-off happens on its own, so
     * without a screen that shows it, a child would vanish from the class lists one morning and the
     * only trace would be a column nobody opens. `days` is negative once the date has passed.
     */
    endingStudents: () => M.students.filter(s=>!INACTIVE[s.Status] && ymd(s.EndDate||''))
      .map(s=>({studentId:s.StudentID, nick:s.Nickname, nickEN:s.NicknameEN, name:s.NameTH, nameEN:s.NameEN,
        className:s.Class||'', endDate:ymd(s.EndDate), reason:s.EndReason||'', remark:s.EndRemark||'',
        ended:studentEnded_(s), endScheduled:endScheduled_(s),
        days:Math.round((new Date(ymd(s.EndDate)+'T00:00:00')-new Date(todayLocal()+'T00:00:00'))/86400000)}))
      .sort((a,b)=>String(a.endDate).localeCompare(String(b.endDate))),
    /**
     * WHO CAN BE GIVEN A CERTIFICATE. Asked 2026-09-24: the ผอ. wants to print one for a child who
     * has finished, and "ข้อมูลนักเรียนจะต้องบันทึกวันจบการศึกษา ชื่อจึงจะมาอยู่ในรายการ" — the last
     * day IS the qualification, so this is `EndDate is set` and nothing else.
     *
     * DELIBERATELY NOT endingStudents, which this otherwise resembles. That one filters
     * !INACTIVE[Status] because it answers "who is about to leave my class lists" — a question about
     * the roster. This answers "who finished here", and a child who finished two years ago and was
     * marked INACTIVE is the MOST likely person to want a certificate for. Filtering them out would
     * have hidden exactly the names the screen exists to find, and it would have looked like "some
     * old students are missing" rather than like a wrong filter.
     *
     * Every reason is returned, not only `graduated` — the screen defaults its filter to graduated
     * (that is the common case, and the name of the menu) but a child who transferred away still
     * attended, and the ผอ. decides who is honoured, not this function.
     */
    certStudents: () => M.students.filter(s=>ymd(s.EndDate||''))
      .map(s=>({studentId:s.StudentID, nick:s.Nickname, nickEN:s.NicknameEN, name:s.NameTH, nameEN:s.NameEN,
        className:s.Class||'', endDate:ymd(s.EndDate), reason:s.EndReason||'', remark:s.EndRemark||'',
        startDate:ymd(s.EnrollDate||''),
        // ...and whether this child has already been handed one, and what date it carries. The list
        // is where the question is asked (printing a child twice, or missing one, is only found out
        // at the ceremony), so the answer travels with the list.
        certIssuedDate:ymd(s.CertIssuedDate||''), certIssuedAt:String(s.CertIssuedAt||''),
        // the last day itself still counts as a school day, so "finished" is strictly after it
        ended:studentEnded_(s)}))
      // most recent first: the child who has just finished is the one being printed today
      .sort((a,b)=>String(b.endDate).localeCompare(String(a.endDate))),
    // children currently away, so the Admin can see them in one place and bring them back
    /** Children whose first day has not come yet — enrolled, billable, and not here (studentNotStarted_). */
    startingStudents: () => M.students.filter(s=>!INACTIVE[s.Status] && studentNotStarted_(s))
      .map(s=>({studentId:s.StudentID, nick:s.Nickname, nickEN:s.NicknameEN, name:s.NameTH, nameEN:s.NameEN,
        className:s.Class||'', startDate:ymd(s.EnrollDate||''),
        // "in 5 days" is the thing an admin acts on; the date alone makes them count on their fingers
        days:Math.round((new Date(ymd(s.EnrollDate)+'T00:00:00')-new Date(todayLocal()+'T00:00:00'))/86400000)}))
      .sort((a,b)=>String(a.startDate).localeCompare(String(b.startDate))),
    /**
     * Who has ALREADY PAID this month's tuition in advance — asked for 2026-08-26, so the "ออกบิล
     * (เลือก)" list can grey those children out instead of letting an admin tick a bill that the
     * server is only going to refuse.
     *
     * Keyed by month, because the answer changes with the month in the picker: the same child is
     * prepaid in September and not in March. Returned as a map so a checkbox can look itself up.
     */
    prepaidStudents: p => { const month=ym((p&&p.month)||todayLocal().slice(0,7)); const by={};
      enrolledStudents(month).forEach(s=>{ const pi=prepayInfo_(s.StudentID, month); if(pi) by[s.StudentID]=pi; });
      return {month, count:Object.keys(by).length, byStudent:by}; },
    /**
     * THE ROSTER CUT THE WAY THE BILLS ACTUALLY GO OUT — by which day of the month each family pays.
     *
     * Asked 2026-09-12: "เพิ่มเมนู วันตัดรอบบิล ให้จัดกลุ่มนักเรียนที่มีการระบุวันเรียกเก็บ … จุดประสงค์
     * คือต้องการออกบิลรายกลุ่มเช่น ออกบิลกลุ่มของนักเรียนวันที่ 5 หรือ 15".
     *
     * BillingDay has been on the student record since 2026-08-24 and decides the DueDate of every
     * bill (billDueDate). Until now the only way to see it was to open one child at a time, and the
     * only way to bill by round was to remember which names belonged to the 15th and tick them by
     * hand off a list of everybody — which is exactly how a family gets missed for a month.
     *
     * The grouping is by the day that is ACTUALLY USED, not by what is typed in the cell: a blank
     * BillingDay and an explicit "5" are the same billing round and must be one group, or the
     * school's own default becomes invisible. `own` on each child, and `ownCount` on the group, keep
     * the difference readable where it matters — that is the answer to "กลุ่มปกติที่ระบบตั้งค่าไว้
     * วันที่ 5 มีจำนวนกี่คน / ตั้งค่าเรียกเก็บวันอื่น วันไหนบ้าง กี่คน".
     *
     * Keyed to a MONTH, because every status on it is: a child is billed in September and not yet in
     * October, and prepaid for one and payable in the other. `pending` is the number the button acts
     * on — not billed, not prepaid — so "ออกบิลกลุ่มนี้" can never claim more than it will do.
     */
    billingGroups: p => {
      const month=ym((p&&p.month)||todayLocal().slice(0,7));
      const schoolDay=billingDayOf({});           // the day a family with nothing agreed pays on
      const by={};
      enrolledStudents(month).forEach(s=>{
        const b=M.payments.find(x=>String(x.StudentID)===String(s.StudentID)&&ym(x.Month)===month);
        const pi=prepayInfo_(s.StudentID, month);
        /* what issueBill WOULD put on this child's bill, or why it would refuse — the same function, so the
         * summary shown before confirming cannot add up to something the run does not do (ผอ. 2026-12-28) */
        const q=b?null:issueQuote_(s, month, {studentId:s.StudentID});
        const wv=(b||pi)?null:billWaivedOn_(s.StudentID, month);
        (by[billingDayOf(s)]||(by[billingDayOf(s)]=[])).push({
          day:billingDayOf(s), quote:q&&!q.refuse?Number(q.amount)||0:null, quoteWhy:q&&q.refuse?q.refuse[1]:'',
          studentId:s.StudentID, nick:s.Nickname||'', nickEN:s.NicknameEN||'',
          name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', className:s.Class||'', plan:s.Plan||'',
          // whether this day is the family's OWN agreement or the school's default falling through
          own:!!String(s.BillingDay||'').trim(),
          dueDate:billDueDate(s, month),
          billed:!!b, status:b?(b.Status||''):'',
          amount:b?Number(b.TotalDue!=null?b.TotalDue:b.Amount)||0:0,
          prepaid:!!pi, prepay:pi||null,
          waived:!!wv, waiver:waiverView_(wv), waivedAmount:wv?waivedAmount_(s, month):0,
          /* 🔴 สองคำนี้ไม่เหมือนกัน และความต่างคือ "ออกบิลได้หรือไม่ได้"
           *   paused       = วันนี้ลาอยู่        — ยังออกบิลได้ ถ้าลาไม่ตลอดเดือน
           *   pausedMonth  = ลาตลอดทั้งเดือนนี้  — issueBill ปฏิเสธด้วย STUDENT_PAUSED
           * ของเดิมส่งมาแต่ paused แล้วหน้าจอตีความว่า "ออกบิลไม่ได้" ซึ่งผิดกับครึ่งหนึ่งของเคส */
          paused:studentPaused_(s), pausedMonth:pausedWholeMonth_(s, month),
          notStarted:studentNotStarted_(s)
        });
      });
      /* 🔴 นักเรียนที่ลาชั่วคราวถูกแยกออกจากกลุ่มวัน มาเป็นกลุ่มของตัวเอง (ผอ. 2026-10-30)
       *
       * "แยกเด็กที่ลาอยู่ออกมาเพิ่มอีกกลุ่ม เพื่อให้แอดมินตัดสินใจเองว่าจะออกบิลให้ไหม"
       *
       * ก่อนหน้านี้เด็กที่ลาอยู่ปนอยู่ในกลุ่มวันตัดรอบ และถูกนับรวมใน pending ด้วย —
       * ปุ่ม "ออกบิลกลุ่มนี้ (N คน)" จึงบอกตัวเลขที่มันทำไม่ได้จริง แล้วไปโผล่เป็นรายการ
       * "ข้าม" หลังกด · ซึ่งขัดกับคำสัญญาที่เขียนไว้เองข้างบนว่า pending คือจำนวนที่ปุ่มทำได้จริง
       *
       * การแยกออกมาแก้สองอย่างพร้อมกัน: กลุ่มวันได้ตัวเลขที่ซื่อสัตย์คืน
       * และการตัดสินใจเรื่องเด็กที่ลา กลายเป็นการตัดสินใจของคน ไม่ใช่ผลข้างเคียงของการกดปุ่มรวม */
      const isPausedRow = x => !!x.paused;
      const pausedRows = [];
      Object.keys(by).forEach(function(d){
        by[d] = by[d].filter(function(x){ if(isPausedRow(x)){ pausedRows.push(x); return false; } return true; }); });
      const groups=Object.keys(by).map(Number).sort((a,b)=>a-b).map(day=>{
        const list=by[day].sort((a,b)=>String(a.nick||a.name).localeCompare(String(b.nick||b.name),'th'));
        return {day, isDefault:day===schoolDay, count:list.length,
          ownCount:list.filter(x=>x.own).length,
          billed:list.filter(x=>x.billed).length,
          prepaid:list.filter(x=>x.prepaid).length,
          /* what pressing the button would actually issue.
           * 🔴 notStarted ถูกหักออกด้วย — issueBill ปฏิเสธคนที่ยังไม่ถึงวันเริ่มเรียน
           * (NOT_ENROLLED_YET) เหมือนกัน · ของเดิมนับรวม ทำให้ตัวเลขบนปุ่มเกินจริงอีกทาง */
          pending:list.filter(x=>!x.billed&&!x.prepaid&&!x.waived&&!x.notStarted).length,
          dueDate:list.length?list[0].dueDate:'', students:list};
      }).filter(g=>g.count>0);
      // กลุ่มที่แยกออกมา — เรียงตามชื่อเล่น เพราะกลุ่มนี้อ่านเป็น "รายชื่อ" ไม่ใช่ "รอบ"
      const pausedList = pausedRows.sort((a,b)=>String(a.nick||a.name).localeCompare(String(b.nick||b.name),'th'));
      const pausedGroup = pausedList.length ? {
        count:pausedList.length,
        billed:pausedList.filter(x=>x.billed).length,
        prepaid:pausedList.filter(x=>x.prepaid).length,
        // ออกบิลได้จริง = ลาไม่ตลอดเดือน และยังไม่มีบิล/ไม่ได้ชำระล่วงหน้า
        pending:pausedList.filter(x=>!x.billed&&!x.prepaid&&!x.waived&&!x.pausedMonth).length,
        // ...และคนที่ลาตลอดเดือน ซึ่งปุ่มจะไม่แตะเลย
        blocked:pausedList.filter(x=>x.pausedMonth).length,
        students:pausedList } : null;
      return {month, defaultDay:schoolDay,
              total:groups.reduce((a,g)=>a+g.count,0)+pausedList.length,
              days:groups.map(g=>g.day), groups, pausedGroup}; },
    /* ═══ 📋 สิ่งที่ต้องทำวันนี้ (Phase B · ผอ. 2026-10-21) ═══════════════════════════════════
     *
     * แดชบอร์ดเดิมตอบว่า "เมื่อวานเป็นยังไง" — ตัวเลขสรุป เปอร์เซ็นต์ กราฟ · ถูกต้องทุกตัว และไม่มี
     * ตัวไหนบอกว่า **เช้านี้ต้องทำอะไร** แอดมินจึงต้องไล่เปิดเองวันละหกหน้าจอเพื่อหาว่ามีอะไรค้าง
     *
     * 🔴 ทุกบรรทัดต้องเป็นงานที่ "ทำวันนี้ได้" ไม่ใช่สถิติ
     *    "ขาดเรียน 11 วันเดือนนี้" ไม่ใช่งาน · "ใบลา 3 ใบรออนุมัติ" คืองาน
     *
     * 🔴 รายการที่เป็นศูนย์ ไม่ขึ้นเลย
     *    แบนเนอร์ "ไม่มีอะไรค้าง" ทุกวันคือเสียงรบกวน และเสียงรบกวนคือสิ่งที่ทำให้คนเลิกอ่านหน้าจอ
     *    ที่สำคัญจริง — เหตุผลเดียวกับที่ parentDueCard ไม่พิมพ์อะไรเลยเมื่อไม่มียอดค้าง
     *
     * 🔴 นับจากคอลเล็กชันตรงๆ ไม่เรียก handler หนักๆ ต่อ
     *    Apps Script รันทีละคำสั่ง — การ์ดบนหน้าแรกที่เรียกอีกห้า handler คือเช้าที่แอดมินรอนานขึ้น
     *
     * 🔴 และตัวเลขต้องมาจากที่เดียวกับหน้าจอที่มันลิงก์ไป
     *    ถ้าหน้าแรกบอก 12 แล้วกดเข้าไปเจอ 9 ทั้งหน้าจะไม่ถูกเชื่ออีกเลย
     */
    adminTodo: p => {
      { const me=staffById(p&&p.staffId); if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน'); }
      const today=todayLocal(), items=[];
      const add=(key,n,go,extra)=>{ if(n>0) items.push(Object.assign({key,n,go},extra||{})); };
      const pend=s=>String(s||'').toUpperCase().indexOf('PENDING')===0;
      const dayDiff=(a,b)=>Math.round((new Date(a+'T00:00:00')-new Date(b+'T00:00:00'))/86400000);

      /* 🔴 ของที่รออนุมัติ ถามจาก opsPending ตัวเดิม ไม่ได้นับใหม่เอง
       *
       * opsPending นับ staffOT / holidayOT / timeRequests / classChanges / studentOT / injuries /
       * leaves อยู่แล้ว และป้ายแดงบนแถบเครื่องมืออ่านจากมันอยู่ · ถ้าการ์ดนี้นับเองอีกชุด วันหนึ่ง
       * สองที่จะไม่ตรงกัน แล้วจะไม่มีใครรู้ว่าอันไหนถูก — เหมือน "ผูกกับนักเรียนไหม" ที่เคยมี
       * สามคำตอบ (v454) และ "ยังไม่ได้จัดชั้น" ที่เคยมีสอง (v456) */
      const ops = H.opsPending(p) || {};
      add('leaves',   ops.leaves||0,       'leaves');
      add('timeReq',  ops.timeRequests||0, 'timeRequests');
      add('classReq', ops.classChanges||0, 'classChanges');
      add('injury',   ops.injuries||0,     'injuries');
      add('staffOT',  (ops.staffOT||0)+(ops.holidayOT||0), 'staffOT');
      add('studentOT',ops.studentOT||0,    'studentOT');
      // ...และของที่ opsPending ไม่ได้นับ
      /* ═══ 🔴 สองตัวเลขที่เคยนับคนละเกณฑ์ (ผอ. 2026-10-29: "ตรวจสอบให้แสดงตรงกัน") ══════════
       *
       * ของเดิมนับ "สลิปทุกใบที่สถานะ SUBMITTED" แต่คิวตรวจจริง (pendingPayments) แสดงเฉพาะสลิป
       * ที่ **รายการต้นทางยังรอตรวจอยู่** · หน้าหลักจึงขึ้น 13 ส่วนหน้าการเงินขึ้น "ไม่มีรายการ"
       *
       * สลิปพวกนั้นคือใบที่ส่งเข้ามาแล้วแต่รายการต้นทางถูกปิดไปทางอื่น (รับเงินสด · ชำระล่วงหน้า
       * มาคลุม · บิลถูกยกเลิก) — มันค้างสถานะ "รอตรวจ" อยู่ตลอดกาลโดยไม่มีหน้าไหนแสดง
       *
       * 🔴 ตัวเลขนี้จึงนับจาก **คิวตรวจตัวจริง** ไม่ใช่จากตารางสลิปดิบ ๆ อีกต่อไป
       * สองตัวเลขที่ตอบคำถามเดียวกันต้องมาจากที่เดียวกัน ไม่งั้นมันจะไม่ตรงกันอีกในวันหนึ่ง
       *
       * และสลิปที่ค้างไม่ได้หายไปเฉย ๆ — มันไปอยู่ในหัวข้อ orphanSlips ข้างล่าง */
      var _queue = H.pendingPayments({}) || [];
      add('slips', _queue.reduce(function(a,x){ return a + ((x.slips||[]).length || (x.cash?1:0)); }, 0), 'pendingPayments');
      /* 🔴 สลิปที่ส่งเข้ามาแล้วแต่ไม่มีใครเห็น — ถ้าไม่มีหัวข้อนี้ มันจะหายไปจากสายตาทั้งหมด
       * ตอนที่ตัวเลขด้านบนถูกทำให้ตรงกับคิว · "ไม่แสดง" กับ "ไม่มี" ไม่ใช่เรื่องเดียวกัน */
      /* 🔴 นับจาก H.orphanSlips ตัวเดียวกับที่หน้าการเงินแสดง ไม่ได้เขียนเงื่อนไขซ้ำ
       * ก่อนหน้านี้กฎ "SUBMITTED และไม่อยู่ในคิว" ถูกเขียนไว้สองที่ · วันที่หน้าจอมีรายการ
       * ไม่เท่ากับตัวเลขบนหน้าหลัก จะเป็นบั๊กเดียวกับ 13-กับ-0 อีกครั้ง แค่คนละคู่ */
      add('orphanSlips', (H.orphanSlips({}) || []).length, 'pendingPayments');
      add('withdraw', (M.withdrawals||[]).filter(w=>String(w.Status||'').toUpperCase()==='PENDING').length, 'withdrawals');
      /* 📝 ใบสมัครเรียนที่รอแอดมิน — ผอ. 2026-11-23: "มีใบสมัครของนักเรียนใหม่รอการอนุมัติ แต่ไม่ขึ้นใน
       * To Do Lists" · การ์ดนี้ถูกเขียนก่อนมีใบสมัคร (10/21 กับ 11/09) และไม่เคยถูกสอนให้นับมัน
       * ครอบครัวที่ส่งใบสมัครมาจึงรอโดยที่หน้าแรกของแอดมินไม่พูดถึงเลย
       * นับด้วย APP_OPEN_ ตัวเดียวกับที่ listApplications ใช้กรองแท็บ "รอดำเนินการ" — ตัวเลขบนการ์ด
       * กับจำนวนแถวในหน้าที่มันพาไป ต้องมาจากกฎเดียว */
      add('applications', (M.applications||[]).filter(a=>APP_OPEN_[a.Status]).length, 'applications');

      /* วันที่ลงเวลาเข้าแล้วไม่เคยลงเวลาออก และวันนั้นผ่านไปแล้ว — วันเหล่านั้นไม่มีชั่วโมงทำงาน
       * และไม่มี OT จนกว่าจะมีคนแก้ ซึ่งแปลว่ามันคือเงินเดือนที่ยังไม่ถูกต้อง */
      add('noCheckout', (M.staffAttendanceHistory||[])
        .filter(h=>h.In && !h.Out && ymd(h.Date) && ymd(h.Date)<today && ymd(h.Date).slice(0,7)===today.slice(0,7)).length,
        'staffMonth');

      /* สมุดบันทึกของวันนี้ที่ยังไม่ได้ส่ง — นับเฉพาะวันที่โรงเรียนเปิด ไม่งั้นเสาร์-อาทิตย์จะขึ้น
       * ตัวเลขแดงทุกสัปดาห์ให้คนเรียนรู้ที่จะข้ามการ์ดนี้ */
      if(!schoolClosedFor_(today, true)){
        const sent={}; (M.journals||[]).forEach(j=>{ if(ymd(j.Date)===today && jStatus_(j)==='SUBMITTED') sent[String(j.StudentID)]=1; });
        /* เฉพาะเด็กที่ "วันนี้ควรมีบันทึก" จริงๆ — ไม่นับคนที่ลาวันนี้ คนที่วันนี้เป็นวันหยุดประจำ
         * ของตัวเอง และคนที่ยังไม่เริ่มเรียน · การนับเขาเข้าไปด้วย คือตัวเลขแดงที่แก้ไม่ได้ */
        add('journals', activeStudents().filter(s=>
          !sent[String(s.StudentID)] && !studentOffDay_(s) && !studentNotStarted_(s) &&
          !(studentLeaveToday_(s.StudentID)||{}).onLeave).length, 'journals');
      }

      // เด็กที่ใกล้ถึงวันสุดท้าย (ภายใน 7 วัน) — ยังไม่ถึง จึงยังแก้/ยกเลิกได้
      add('ending', H.endingStudents().filter(x=>x.days>=0 && x.days<=7).length, 'students');

      /* 🚪 ครอบครัวที่ใกล้หมดช่วงผ่อนผัน — ภายใน 7 วันนี้ประตูจะปิดเอง · นี่คือโอกาสสุดท้ายที่จะ
       * เก็บยอดค้างหรือออกเอกสารให้เขา ก่อนที่เขาจะเข้าระบบไม่ได้อีก */
      add('graceSoon', M.students.filter(s=>{ const u=parentAccessUntil_(s);
        return !!u && !parentAccessClosed_(s) && dayDiff(u,today)<=7; }).length, 'parents');

      /* 💰 ครูที่ยังไม่ได้กำหนด "เรทจำนวนเด็ก" — ผอ. 2026-10-23
       *
       * "ต้องแจ้งเตือนหากยังไม่ได้กำหนดว่า ครูคนไหนนับเรทเด็กคนที่เท่าไหร่และได้เท่าไหร่"
       *
       * ต้องกำหนดทั้งสองค่า: เริ่มที่เด็กคนที่เท่าไหร่ (ChildThreshold) และคนละเท่าไหร่
       * (ChildMultiplier) · ขาดข้างใดข้างหนึ่งก็คิดเงินไม่ได้ จึงนับว่า "ยังไม่กำหนด" เหมือนกัน
       *
       * 🔴 ไม่มีค่าสำรองอยู่ข้างหลังอีกแล้ว — เมื่อก่อนมี 30 ในชีตและ 31 ในโค้ด ซึ่งแปลว่า
       * "ยังไม่กำหนด" เป็นไปไม่ได้ และเงินก็เดินด้วยเลขที่ไม่มีใครเลือก (ดู src/Payroll.gs)
       *
       * นับเฉพาะ "ครู" ที่ยังทำงานอยู่ — Admin/ผอ./Observer ไม่ได้รับเรทนี้ และคนที่ลาออกแล้ว
       * ไม่ต้องตั้งค่าอีก · การนับเขาเข้าไปด้วยคือตัวเลขแดงที่แก้ไม่ได้ ซึ่งสอนให้คนข้ามการ์ดนี้
       *
       * 🔴 และโรงเรียนที่ไม่มีเรทนี้เลย ต้องปิดได้ (ChildRateEnabled) — ไม่งั้นการ์ดจะขึ้นชื่อครู
       * ทุกคนทุกเช้าตลอดไป ที่โรงเรียนที่ไม่เคยคิดจะจ่ายเงินก้อนนี้ ซึ่งคือตัวเลขแดงที่แก้ไม่ได้
       * อีกแบบหนึ่ง · ค่าเริ่มต้นเปิด เพราะ "ยังไม่ได้ถามโรงเรียน" ควรดังกว่าเงียบ */
      if(String(cfg.ChildRateEnabled==null?'true':cfg.ChildRateEnabled).toLowerCase()==='true')
      /* 🔴 เตือนเฉพาะครูที่ \"ติ๊กไว้ว่าได้เรทจำนวนเด็ก\" แต่ยังไม่ได้กำหนดตัวเลข (ผอ. 2026-10-29)
       *
       * ของเดิมเตือนครูทุกคนที่ยังไม่ได้กำหนด ซึ่งที่โรงเรียนที่ไม่ได้จ่ายส่วนนี้เลย แปลว่า
       * **ทุกคนติดค้างตลอดไป** · ค่าตั้งต้นของ EnableChildRate คือปิด จึงไม่มีใครถูกเตือนจนกว่า
       * จะมีคนติ๊ก — และตอนนั้นคำเตือนจะหมายถึงอะไรบางอย่างจริง ๆ
       *
       * เสียงเตือนที่ดังทุกวันกับเรื่องที่ไม่เกี่ยว คือเสียงที่สอนให้คนเลิกอ่านคำเตือนทั้งหมด */
      add('childRate', M.staff.filter(s=>s.Role==='Teacher' && !staffEnded_(s) && staffStarted_(s)).filter(s=>{
        const pc=M.payrollConfig[s.StaffID]||{};
        if(String(pc.EnableChildRate||'false').toLowerCase()!=='true') return false;
        const set=v=>(v!=null && v!=='' && isFinite(Number(v)));
        return !set(pc.ChildThreshold) || !set(pc.ChildMultiplier); }).length, 'payroll');

      /* 🧾 รอบบิลที่ถึงเวลาออกแล้วแต่ยังไม่ออก — เตือนตั้งแต่ 5 วันก่อนครบกำหนด (ผอ. 2026-12-28)
       * นับจาก billingGroups ตัวเดียวกับแท็บ "รอบบิล" ที่แถวนี้พาไป · เดือนนี้เตือนต่อจนสิ้นเดือน
       * เดือนหน้าดูเฉพาะเมื่อเหลือไม่เกิน 5 วันจะถึงวันที่ 1 ขึ้นไป (วันครบกำหนดเร็วสุดคือวันที่ 1) */
      { const mm=today.slice(0,7), [Y,Mo]=mm.split('-').map(Number);
        const nx=Mo===12?(Y+1)+'-01':Y+'-'+String(Mo+1).padStart(2,'0');
        const rounds=[];
        [mm].concat(dayDiff(nx+'-01',today)<=BILL_REMIND_DAYS?[nx]:[]).forEach(mo=>H.billingGroups({month:mo}).groups.forEach(g=>{
          if(g.pending>0 && dayDiff(g.dueDate,today)<=BILL_REMIND_DAYS) rounds.push({month:mo, day:g.day, dueDate:g.dueDate, n:g.pending}); }));
        add('billDue', rounds.reduce((a,r)=>a+r.n,0), 'finance', {rounds}); }

      /* 🔔 กล่องข้อความแอดมินไม่ได้นับที่นี่ — มันเป็นเส้นทางฝั่ง .gs (ADMIN_INBOX ไม่ได้อยู่ใน
       * คอลเล็กชันของ engine) และกระดิ่งบนหัวจอบอกจำนวนนั้นอยู่แล้วตลอดเวลา · การนับซ้ำในสองที่
       * คือสองตัวเลขที่วันหนึ่งจะไม่ตรงกัน */

      return { date: today, items,
        /* ผลรวมมาจากรายการเดียวกับที่แสดง ไม่ได้นับแยก — ป้ายตัวเลขบนหัวการ์ดที่ไม่ตรงกับจำนวน
         * บรรทัดใต้มัน คือหน้าจอที่เถียงกันเอง (บทเรียน "ยังไม่ได้จัดชั้น" v456) */
        total: items.reduce((a,x)=>a+x.n,0) }; },
    /* 🔴 สิ้นสุดชนะทุกสถานะ (ผอ. 2026-11-03 · เคสน้องกัปตัน)
     * กัปตันลาชั่วคราว 05/10 → 01/11 แล้ววันสุดท้าย 31/10 · หลังวันสุดท้ายเด็กยังขึ้นใน
     * "ครบกำหนดแล้ว — กดยืนยันว่ากลับมาเรียน" ทั้งที่จะไม่กลับมาอีกแล้ว เพราะรายการนี้ดูแค่ Status
     * setStudentEnd ไม่เคยแตะสถานะลา (ออกแบบไว้ว่าวันสิ้นสุดตัดสินเอง) แต่รายการนี้ไม่เคยถามวันสิ้นสุด */
    pausedStudents: () => M.students.filter(s=>String(s.Status)===PAUSED_STATUS && !studentEnded_(s))
      .map(s=>({studentId:s.StudentID,name:s.NameTH||s.Name,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,className:s.Class,
        from:ymd(s.PauseFrom||''), to:ymd(s.PauseTo||''), reason:s.PauseReason||'',
        // `active` = away right now. `due` = the return date has come (or passed) and nobody has
        // confirmed the child is back — they are already on every list, waiting to be tidied up.
        // ...and `scheduled` = recorded but not started, so the card can stop telling the admin that a
        // child who is at school today is not being billed and not on any list.
        active:studentPaused_(s), due:pauseDue_(s), dueToday:!!(s.PauseTo && ymd(s.PauseTo)===todayLocal()),
        scheduled: !!ymd(s.PauseFrom||'') && todayLocal() < ymd(s.PauseFrom)}))
      .sort((a,b)=>String(a.from).localeCompare(String(b.from))),
    /* ---- children expected on a closed day (OT วันหยุด) -----------------------------------------
     * Who is coming, by name, on a day the school is otherwise shut. See assertStudentDayOpen_ for
     * why this is an allowlist rather than a plan.
     */
    holidayAttendList: p => { const d=ymd((p&&p.date)||todayLocal());
      const ids=holidayAttendIds_(d);
      const money=adminLike_(staffById(p&&p.staffId));
      const rowOf={}; holidayAttend_().forEach(r=>{ if(ymd(r.Date)===d) rowOf[String(r.StudentID)]=r; });
      const rows=enrolledStudents(d).filter(s=>ids.indexOf(String(s.StudentID))>=0).map(s=>{
        const h=(M.studentCheckins||[]).find(c=>String(c.StudentID)===String(s.StudentID)&&ymd(c.Date)===d)||{};
        const ot=(M.otDaily||[]).find(o=>String(o.StudentID)===String(s.StudentID)&&ymd(o.Date)===d)||null;
        return { studentId:s.StudentID, nick:s.Nickname, nickEN:s.NicknameEN, name:s.NameTH, nameEN:s.NameEN,
          class:s.Class||'', inTime:String(h.InTime||'').slice(0,5), outTime:String(h.OutTime||'').slice(0,5),
          planEnd:otThreshold(s), otAmount:ot?Number(ot.Amount||0):0, otStatus:ot?String(ot.Status||''):'',
          ...(money ? (()=>{ const r=rowOf[String(s.StudentID)]||{}; const c=chargeById_(r.ChargeID);
            return { fee:(r.Fee==null?'':r.Fee), feeStatus:String(r.FeeStatus||''), chargeId:c?c.ChargeID:'',
                     chargeStatus:c?String(c.Status||'UNPAID'):'', chargeLocked:chargeLocked_(c) }; })() : {}) };
      }).sort((a,b)=>String(a.class).localeCompare(String(b.class)));
      const day=schoolDayFor_(d);
      const otStaff=holidayOTStaffInfo_(d);
      return { date:d, closed:!!day.closedForStudents, closedForStaff:!!day.closed, count:rows.length,
               reason:day.reason||'', staffCount:otStaff.length,
               // the ids stay for anything asking "is this person on it"; the rows are what a screen prints
               staffIds:holidayOTStaff_(d), staff:otStaff, students:rows,
               ...(money ? { defaultFee:(cfg.HolidayCareFee==null?'':cfg.HolidayCareFee) } : {}) }; },
    /**
     * OT วันหยุด THAT HAS NOT HAPPENED YET — today and the days ahead, for the caller.
     *
     * The admin agrees a Saturday weeks in advance and the teacher is told once, in a notification
     * that scrolls away. After that it lived in a payslip and in a screen you have to go looking
     * for, so the person expected at work on a day the school is shut had no reminder that they
     * were. This is the heads-up, and it belongs on the home screen because that is the screen
     * somebody opens on a Friday.
     *
     * Small on purpose: the caller's own rows, a window of days, nothing else. `myOT` with no month
     * would answer this too, at the cost of sending a career's worth of OT to a home screen.
     */
    myHolidayOTNext: p => { const from=todayLocal();
      const win=Math.min(90, Math.max(1, Number((p&&p.days)||45)));
      const to=ymd(new Date(new Date(from+'T00:00:00').getTime()+win*86400000));
      const rows=(M.otRecords||[]).filter(r=>String(r.StaffID)===String(p&&p.staffId) && isHolidayOT_(r) &&
          String(r.Status||'').toUpperCase()!=='REJECTED')
        .map(r=>({date:ymd(r.Date), amount:Number(r.Amount)||0, note:String(r.Note||''), status:String(r.Status||'')}))
        .filter(r=>r.date>=from && r.date<=to)
        .sort((a,b)=>a.date.localeCompare(b.date));
      // "today" is what changes the home screen's buttons; the rest is a reminder
      return { today:from, count:rows.length, rows,
               students:rows.length?holidayAttendIds_(rows[0].date).length:0 }; },
    /**
     * ประวัตินักเรียน — EVERYTHING THE FAMILY WROTE DOWN, back where somebody can read it.
     *
     * Asked 2026-08-24: "ประวัตินักเรียน ต้องมีข้อมูลแสดงเหมือนกับตอนที่ผู้ปกครองลงทะเบียนมา
     * วันเกิด/กรุ๊ปเลือด/ข้อมูลทั้งหมดที่ลงทะเบียนของนักเรียนต้องแสดงในประวัตินักเรียนทั้งหมด".
     *
     * A family fills in a blood type, an allergy, a medical history and an emergency contact at
     * registration — and then the only thing anybody could see afterwards was the age and the
     * allergy on a class card. Information collected and never shown again is information the school
     * does not really have: the moment it is needed, nobody knows where to look.
     *
     * TWO AUDIENCES, ONE RECORD (the school's decision when asked):
     *   · Admin / Leader / head teacher — the whole record, including the things that identify a
     *     family: national ID, address, insurance, the plan they pay for.
     *   · A teacher — CARE INFORMATION ONLY. Everything needed to look after the child and to act in
     *     an emergency, and nothing that is simply the family's business. A teacher covering the
     *     class, at that.
     * Decided HERE. A profile screen that fetched the row and hid half of it would still have put a
     * national ID on a phone in a classroom.
     */
    studentProfile: p => {
      const s = studentById(p&&p.studentId); if(!s) fail('NOT_FOUND','ไม่พบนักเรียนรายนี้');
      const isAdmin = String((p&&p.role)||'')==='Admin' || String((p&&p.role)||'')==='Observer';
      const me = staffById(p&&p.staffId)||{};
      const full = isAdmin || adminLike_(me) || me.PositionLevel==='Leader' || headTeacher_(me);
      if(!full){
        // a teacher may read the children they actually cover — the same scope as everything else
        if(!me.StaffID) fail('NO_PERMISSION','เฉพาะคุณครูหรือแอดมิน');
        const cov=(coveredClasses_(me)||[]).map(c=>c.ClassName);
        if(cov.indexOf(s.Class)<0) fail('NO_ACCESS','ดูได้เฉพาะนักเรียนในชั้นที่ดูแล');
      }
      const g=(pl,st)=>(M.growthRecords||[]).filter(r=>String(r.StudentID)===String(s.StudentID));
      const latestGrowth=(M.growthRecords||[]).filter(r=>String(r.StudentID)===String(s.StudentID))
        .sort((a,b)=>String(b.Date).localeCompare(String(a.Date)))[0]||null;
      const care = {
        studentId:s.StudentID, nick:s.Nickname||'', nickEN:s.NicknameEN||'', name:s.NameTH||s.Name||'', nameEN:s.NameEN||'',
        class:s.Class||'', status:s.Status||'', photo:s.Photo||'',
        gender:s.Gender||'', dob:ymd(s.DOB||''), ageMonths:s.DOB?ageMonths(s.DOB):null,
        bloodType:s.BloodType||'', rh:s.RH||'',
        allergy:s.Allergy||'', medicalHistory:s.MedicalHistory||'', vaccine:s.Vaccine||'',
        emergencyContact:s.EmergencyContact||'',
        weight:s.Weight||'', height:s.Height||'',
        measuredAt: latestGrowth?ymd(latestGrowth.Date):'',
        enrollDate:ymd(s.EnrollDate||''),
        // the day of the month this family pays on, and whether it is theirs or the school's
        billingDay:billingDayOf(s), billingDayOwn:!!String(s.BillingDay||'').trim(),
        // WHICH DAYS THIS CHILD COMES. In the `care` half on purpose: it is not a private detail and
        // it is exactly what a teacher needs to know before wondering where a child is on a Wednesday.
        offDays:offDays_(s).join(','), offDaysLabel:offDaysLabel_(s), offDaysLabelEN:offDaysLabel_(s,true),
        /* a teacher is told THAT there is cover, never the policy number — it is what they would
         * need to say at a hospital door, and nothing more.
         *
         * 🔴 Read through studentPolicy_ since 2026-10-12, so an EXPIRED policy reads as no cover.
         * `!!s.InsuranceHas` stayed true for ever: a teacher at that door would have been told the
         * child was insured on the strength of a tick nobody had revisited since last year. */
        insuranceHas: studentPolicy_(s).has,
        insuranceExpired: studentPolicy_(s).expired,
        // 🛡️ the family's own cover — company, what it covers, the number to ring (no policy number here)
        privateIns: privateInsView_(s, false)
      };
      if(!full) return Object.assign({scope:'care'}, care);
      const parents=(M.parents||[]).filter(x=>String(x.ParentID)===String(s.ParentID) ||
          (M.userLinks||[]).some(l=>String(l.StudentID)===String(s.StudentID)&&String(l.ParentID)===String(x.ParentID)))
        .map(x=>({parentId:x.ParentID, name:x.NameTH||x.Name||'', nameEN:x.NameEN||'', nick:x.Nickname||'',
          relationship:x.Relationship||'', phone:x.Phone||'', officePhone:x.OfficePhone||'',
          occupation:x.Occupation||'', workplace:x.Workplace||'', address:x.Address||'', nationalId:x.NationalID||''}));
      return Object.assign({scope:'full'}, care, {
        nationalId:s.NationalID||'', address:s.Address||'',
        race:s.Race||'', nationality:s.Nationality||'', religion:s.Religion||'',
        plan:s.Plan||'', otRate:s.OTRate||'',
        parentId:s.ParentID||'', parents,
        /* The whole policy, admin scope only. A teacher keeps being told THAT there is cover and
         * never the number — the rule the `care` block above was written for, and the school did not
         * ask to change it. The family reads their own policy through insuranceStatus. */
        policy:studentPolicy_(s), privateIns:privateInsView_(s, true),
        insurancePolicyNo:s.InsurancePolicyNo||'', insuranceCompany:s.InsuranceCompany||'',
        insuranceExpiry:ymd(s.InsuranceExpiry||''), insuranceCardImage:s.InsuranceCardImage||'',
        driveFolderUrl:s.DriveFolderUrl||'', createdDate:ymd(s.CreatedDate||''),
        withdrawReason:s.WithdrawReason||'', withdrawDate:ymd(s.WithdrawDate||''),
        /* THE LAST DAY OF THE CHILD'S TIME HERE (2026-09-21) — asked for as part of the record
         * itself ("ประวัตินักเรียนเพิ่มข้อมูลวันสิ้นสุดการเรียน"), which is why it is here and not
         * only on the Admin's edit form. `ended` is derived, so a screen never has to compare dates
         * to know whether it is looking at a child who has finished or one who is still coming. */
        endDate:ymd(s.EndDate||''), endReason:s.EndReason||'', endRemark:s.EndRemark||'',
        ended:studentEnded_(s), endScheduled:endScheduled_(s) });
    },
    /** "ทำไมลงเวลาไม่ได้ ทั้งที่ยืนอยู่ในโรงเรียน" — answered without punching anything. See geoCheck_. */
    geoCheck: p => geoCheck_(p&&p.lat, p&&p.lng, p&&p.acc),
    /** Is a date eligible for OT วันหยุด? Asked by the form before it lets the admin save. */
    holidayDateCheck: p => { const d=ymd((p&&p.date)||todayLocal());
      const hol=(M.holidays||[]).find(h=>ymd(h.Date)===d);
      const g=new Date(d+'T00:00:00').getDay();
      return { date:d, holiday:isHolidayDate_(d), weekend:(g===0||g===6),
               name:hol?(hol.NameTH||hol.NameEN||''):'' }; },
    /** Admin: replace the whole list for a date (the tick-boxes on the OT วันหยุด form). */
    holidayAttendSet: p => { const me=staffById(p&&p.staffId); if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const d=ymd((p&&p.date)||''); if(!d) fail('BAD_INPUT','ระบุวันที่');
      assertHolidayDate_(d);
      let ids=(p&&p.studentIds)||[]; if(!Array.isArray(ids)) ids=[ids];
      ids=[...new Set(ids.map(x=>String(x||'').trim()).filter(Boolean))];
      ids.forEach(id=>{ if(!studentById(id)) fail('NOT_FOUND','ไม่พบนักเรียน '+id); });
      /* fees: { studentId: amount | '' }. A child missing from it keeps the price they already had —
       * so an older screen that sends no prices at all changes no money, and a brand-new name with
       * no price waits for one (PENDING) instead of being billed nothing by accident. */
      const fees=(p&&p.fees&&typeof p.fees==='object')?p.fees:null;
      const cur={}; holidayAttend_().filter(r=>ymd(r.Date)===d).forEach(r=>{ cur[String(r.StudentID)]=r; });
      const nameOf=sid=>{ const st=studentById(sid)||{}; return st.Nickname||st.NameTH||st.Name||sid; };
      // PLAN FIRST, CHANGE NOTHING — a refusal must leave every list and every bill as it was
      const plan=[], locked=[];
      ids.forEach(sid=>{ const old=cur[sid]||null; const c=old?chargeById_(old.ChargeID):null;
        let fee, status;
        if(fees && Object.prototype.hasOwnProperty.call(fees,sid)){ fee=holidayFee_(fees[sid]); status=fee===''?'PENDING':'SET'; }
        else if(old){ fee=(old.Fee==null?'':old.Fee); status=String(old.FeeStatus||''); }
        else { fee=''; status='PENDING'; }
        const want=(status==='SET' && Number(fee)>0) ? Number(fee) : 0;
        if(c && chargeLocked_(c) && Number(c.Amount||0)!==want) locked.push(nameOf(sid));
        plan.push({ sid, old, c, fee, status, want }); });
      Object.keys(cur).forEach(sid=>{ if(ids.indexOf(sid)>=0) return;
        const c=chargeById_(cur[sid].ChargeID); if(c && chargeLocked_(c)) locked.push(nameOf(sid)); });
      if(locked.length) fail('CHARGE_LOCKED','บิลค่าดูแลวันหยุดของ '+locked.join(', ')+' ชำระแล้วหรือส่งสลิปแล้ว — แก้ราคาหรือเอาชื่อออกไม่ได้ · หากต้องคืนเงินให้จัดการนอกระบบก่อน');
      // ...then apply
      const notify=[], month=ym(d), label=holidayChargeLabel_(d);
      Object.keys(cur).forEach(sid=>{ if(ids.indexOf(sid)>=0) return;
        const c=chargeById_(cur[sid].ChargeID);
        if(c){ notify.push({ studentId:sid, kind:'cancel', amount:Number(c.Amount||0), chargeId:c.ChargeID }); dropCharge_(c); } });
      const rows=plan.map(x=>{ let cid=x.c?x.c.ChargeID:'';
        if(x.c && x.want===0){ notify.push({ studentId:x.sid, kind:'cancel', amount:Number(x.c.Amount||0), chargeId:cid }); dropCharge_(x.c); cid=''; }
        else if(x.c && Number(x.c.Amount||0)!==x.want){ const was=Number(x.c.Amount||0); x.c.Amount=x.want; x.c.Label=label; x.c.Month=month;
          notify.push({ studentId:x.sid, kind:'change', amount:x.want, from:was, chargeId:cid }); }
        else if(!x.c && x.want>0){ const c={ ChargeID:nextSeqId_(M.studentCharges,'ChargeID','CH',0), StudentID:x.sid, Month:month,
            Label:label, Amount:x.want, Status:'UNPAID' };
          M.studentCharges.push(c); cid=c.ChargeID; notify.push({ studentId:x.sid, kind:'new', amount:x.want, chargeId:cid }); }
        return { Date:d, StudentID:x.sid, AddedBy:x.old?x.old.AddedBy:((p&&p.staffId)||''), AddedAt:x.old?x.old.AddedAt:stampLocal(),
                 Fee:x.fee, FeeStatus:x.status, ChargeID:cid }; });
      M.holidayAttend=holidayAttend_().filter(r=>ymd(r.Date)!==d).concat(rows);
      const billed=rows.filter(r=>r.ChargeID);
      logAct('holidayAttendSet',d,'นักเรียนที่มาวันหยุด '+ids.length+' คน · ออกบิล '+billed.length+' คน รวม '+
        billed.reduce((a,r)=>a+Number(r.Fee||0),0)+' บาท',actorOf(p));
      return { date:d, count:ids.length, studentIds:ids, label,
               billed:billed.map(r=>({ studentId:r.StudentID, amount:Number(r.Fee||0), chargeId:r.ChargeID })),
               pending:rows.filter(r=>r.FeeStatus==='PENDING').map(r=>r.StudentID), notify }; },
    /** Teacher or admin: one more name, because a family turned up. */
    holidayAttendAdd: p => { const d=ymd((p&&p.date)||todayLocal());
      /* STAFF ONLY. This action decides whether a child may be checked in on a day the school is
       * shut — in a parent's hands it would be a button that lets them open their own child's day,
       * which is the one thing the allowlist exists to prevent.
       * staffById returns {} for an unknown id, never null, so the test has to be on the ID. */
      if(!staffById(p&&p.staffId).StaffID) fail('NO_PERMISSION','เฉพาะคุณครูหรือแอดมิน');
      const st=studentById(p&&p.studentId); if(!st) fail('NOT_FOUND','ไม่พบนักเรียน');
      if(isHolidayAttendee_(st.StudentID,d)) return { date:d, studentId:st.StudentID, already:true };
      // 💵 no price yet: the admin decides it (ผอ., 2026-11-13) — PENDING puts a badge on their OT วันหยุด tool
      holidayAttend_().push({Date:d,StudentID:st.StudentID,AddedBy:(p&&p.staffId)||'',AddedAt:stampLocal(),Fee:'',FeeStatus:'PENDING',ChargeID:''});
      logAct('holidayAttendAdd',st.StudentID,'เพิ่มชื่อมาโรงเรียนวันหยุด '+d,actorOf(p));
      return { date:d, studentId:st.StudentID, added:true }; },
    /** ...and take one off again (ticked by mistake, or the family cancelled). */
    holidayAttendRemove: p => { const d=ymd((p&&p.date)||todayLocal());
      if(!staffById(p&&p.staffId).StaffID) fail('NO_PERMISSION','เฉพาะคุณครูหรือแอดมิน');   // {} is truthy
      const i=holidayAttend_().findIndex(r=>ymd(r.Date)===d&&String(r.StudentID)===String(p&&p.studentId));
      if(i<0) return { date:d, removed:false };
      // a child already checked in that day is a FACT — removing the name would leave a record nobody
      // can explain, so the attendance has to be corrected first
      const h=(M.studentCheckins||[]).find(c=>String(c.StudentID)===String(p.studentId)&&ymd(c.Date)===d);
      if(h&&(h.InTime||h.OutTime)) fail('BAD_STATE','นักเรียนคนนี้ลงเวลาไปแล้วในวันนั้น — แก้ไขเวลารับ-ส่งก่อน');
      const hc=chargeById_(M.holidayAttend[i].ChargeID);
      if(hc && chargeLocked_(hc)) fail('CHARGE_LOCKED','บิลค่าดูแลวันหยุดของนักเรียนคนนี้ชำระแล้วหรือส่งสลิปแล้ว — เอาชื่อออกไม่ได้');
      if(hc) dropCharge_(hc);
      M.holidayAttend.splice(i,1);
      logAct('holidayAttendRemove',String(p.studentId),'เอาออกจากรายชื่อวันหยุด '+d,actorOf(p));
      return { date:d, studentId:p.studentId, removed:true }; },

    listClasses: () => M.classes,
    /**
     * DSPM by class. Two different questions, which were being answered with one number:
     *   passRate = of the items that HAVE been assessed, how many passed
     *   coverage = how much of the class has been assessed at all
     * A class where one child of six was assessed and passed everything used to read "ผ่านเฉลี่ย
     * 100%", which says the class is done when five children have not been looked at. Coverage is
     * the honest headline and starts at 0.
     * Children who are not at school are left out entirely — paused (ลาชั่วคราว) or not started yet.
     * Individual items marked 'ยังไม่เข้าโรงเรียน' are already skipped by summarize().
     */
    classAssessment: p => {
      const ss=activeStudents().filter(s=>s.Class===p.className && enrolledOn_(s));
      const per=ss.map(s=>{ const x=summarize(s.StudentID); const done=x.totalPass+x.totalFail;
        return {studentId:s.StudentID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,
          ageMonth:x.ageMonth,pass:x.totalPass,fail:x.totalFail,assessed:done>0,
          rate:done?Math.round(x.totalPass/done*100):null}; });
      const pass=per.reduce((a,b)=>a+b.pass,0), fl=per.reduce((a,b)=>a+b.fail,0);
      const assessed=per.filter(x=>x.assessed).length;
      // how many enrolled children were left out of the count, so the number can be explained
      const skipped=M.students.filter(s=>s.Class===p.className && !INACTIVE[s.Status] &&
        (studentPaused_(s) || !enrolledOn_(s))).length;
      return {class:p.className, studentCount:ss.length, assessed, notAssessed:ss.length-assessed, skipped,
        passRate:(pass+fl)?Math.round(pass/(pass+fl)*100):0,
        coverage: ss.length?Math.round(assessed/ss.length*100):0,
        totalPass:pass, totalFail:fl, perStudent:per}; },
    // unique AnnID = max existing numeric +1 (length+1 collided after a delete → duplicate ids hid popups)
    addAnnouncement: p => { let mx=0; M.announcements.forEach(x=>{ const m=/^ANN-?(\d+)$/.exec(String(x.AnnID||'')); if(m){const n=+m[1]; if(n>mx)mx=n;} });
      const a={AnnID:'ANN-'+(mx+1),Title:p.title,TitleEN:p.titleEN||'',Content:p.content,ContentEN:p.contentEN||'',Image:p.image||'',Date:todayLocal(),Type:p.type||'news',TargetGroup:p.target||'all',Popup:!!p.popup,StartDate:p.startDate||todayLocal(),EndDate:p.endDate||'',
        // blank = the whole day, which is how every announcement written before this behaved
        StartTime:cfgTime_(p.startTime,''),EndTime:cfgTime_(p.endTime,''),Priority:Number(p.priority)||0}; M.announcements.unshift(a); return a; },
    editAnnouncement: p => { const a=M.announcements.find(x=>x.AnnID===p.annId); if(!a)fail('NOT_FOUND','ไม่พบประกาศ');
      ['Title','TitleEN','Content','ContentEN','Popup','StartDate','EndDate','Priority'].forEach(k=>{ const kk=k.charAt(0).toLowerCase()+k.slice(1); if(p[kk]!==undefined)a[k]=(k==='Priority'?(Number(p[kk])||0):p[kk]); });
      // a time is CLEARABLE — sending '' must mean "the whole day" again, not "leave it as it was"
      if(p.startTime!==undefined)a.StartTime=cfgTime_(p.startTime,'');
      if(p.endTime!==undefined)a.EndTime=cfgTime_(p.endTime,'');
      if(p.image!==undefined&&p.image!=='')a.Image=p.image; return a; },
    deleteAnnouncement: p => { const i=M.announcements.findIndex(x=>x.AnnID===p.annId); if(i>=0)M.announcements.splice(i,1); return {ok:true}; },
    notifications: p => M.feed.filter(n=> n.roles.includes(p.role) && (!n.parentId || n.parentId===p.parentId)),
    markNotifsRead: p => { M.feed.forEach(n=>{ if(n.roles.includes(p.role)) n.read=true; }); return {ok:true}; },
    studentCheckinHistory: p => M.studentCheckins.filter(c=>c.StudentID===p.studentId).sort((a,b)=>b.Date.localeCompare(a.Date)),
    permissions: () => M.permissions,
    allChats: () => { const by={}; M.comments.forEach(c=>{ (by[c.StudentID]=by[c.StudentID]||[]).push(c); });
      return Object.keys(by).map(sid=>{ const s=studentById(sid)||{}; const last=by[sid][by[sid].length-1]; return {studentId:sid,name:s.NameTH,nameEN:s.NameEN,last:last.Message,time:last.Timestamp,count:by[sid].length}; }); },

    // ========== Group A: registration / linking ==========
    // look up a student by NationalID (used when an existing parent links a child)
    findStudentByNationalID: p => { const s=M.students.find(x=>String(x.NationalID)===String(p.nationalId).trim()); if(!s)fail('NOT_FOUND','ไม่พบนักเรียนจากเลขบัตรนี้'); return {StudentID:s.StudentID,name:s.NameTH,nameEN:s.NameEN,class:s.Class}; },
    // register a brand-new student + parent and link to this user
    registerNew: p => {
      // Reject a re-submit (slow network) instead of creating a duplicate person. Match on National ID
      // (or name+DOB / name+phone when the ID is blank). Notify the user; do NOT write.
      const exSt=dupStudent_(p.student); if(exSt) fail('ALREADY_REGISTERED','ข้อมูลนักเรียนนี้มีอยู่ในระบบแล้ว ('+(exSt.NameTH||exSt.Name||'')+') — ระบบไม่สร้างข้อมูลซ้ำ หากเคยลงทะเบียนแล้วให้เลือก "เคยลงทะเบียนแล้ว"');
      const exPar=dupParent_(p.parent); if(exPar) fail('ALREADY_REGISTERED','ข้อมูลผู้ปกครองนี้ ('+(exPar.NameTH||exPar.Name||'')+') มีอยู่ในระบบแล้ว — ระบบไม่สร้างข้อมูลซ้ำ');
      const sid=nextSeqId_(M.students,'StudentID','STD',3); const pid=nextSeqId_(M.parents,'ParentID','PAR',3);
      const st=Object.assign({StudentID:sid,ParentID:pid,Status:'ACTIVE',CreatedDate:todayLocal(),EnrollDate:todayLocal(),LastGrowthUpdate:''}, p.student||{});
      if(!String(st.Class||'').trim()) st.Class=defaultClassByAge_(st.DOB); // auto-assign class by age (school can move later)
      st.DriveFolderUrl=studentFolderUrl(st); // per-student Drive folder (GAS: DriveApp.createFolder under StudentFolderRoot)
      const par=Object.assign({ParentID:pid,StudentID:sid,LineUID:p.uid||''}, p.parent||{});
      if(par.Photo) par.RegisterPhotoUrl=registerPhotoUrl(pid); // mandatory ID photo saved to the "New Register Photo" folder
      M.students.push(st); M.parents.push(par);
      if(p.uid) M.userLinks.push({UserUID:p.uid,StudentID:sid,VerifiedBy:'register',Date:todayLocal()});
      (p.pickupPersons||[]).forEach(pp=>M.pickupPersons.push(Object.assign({StudentID:sid},pp)));
      if(st.Weight||st.Height) M.growthRecords.push({Date:todayLocal(),StudentID:sid,AgeMonth:ageMonths(st.DOB),Weight:+st.Weight||0,Height:+st.Height||0});
      logAct('registerStudent',sid,(st.NameTH||sid)+' + Drive folder',actorOf(p));
      return {studentId:sid,parentId:pid,driveFolder:st.DriveFolderUrl}; },
    // register the PARENT only (children added/linked afterward) — LINE signup
    registerParent: p => {
      const exPar=dupParent_(p.parent); if(exPar) fail('ALREADY_REGISTERED','ข้อมูลผู้ปกครองนี้ ('+(exPar.NameTH||exPar.Name||'')+') มีอยู่ในระบบแล้ว — ระบบไม่สร้างข้อมูลซ้ำ');
      const pid=nextSeqId_(M.parents,'ParentID','PAR',3);
      const par=Object.assign({ParentID:pid,LineUID:p.uid||''}, p.parent||{});
      // an address that is about to be a way IN must not already belong to somebody else — refused
      // here, while the person typing it is still on the form (see emailGuard_ in Staff.gs)
      if(par.Email!==undefined) par.Email=engEmail_(M.parents, par.Email, 'ParentID', pid);
      if(par.Photo) par.RegisterPhotoUrl=registerPhotoUrl(pid); // mandatory live-capture ID photo → "New Register Photo" Drive folder
      M.parents.push(par);
      logAct('registerParent',pid,par.NameTH||pid,{role:'Parent',id:pid,name:par.NameTH||pid});
      return {parentId:pid}; },
    // add a NEW child under an existing parent + link to this user (no parent re-entry)
    addChildNew: p => {
      const exSt=dupStudent_(p.student); if(exSt) fail('ALREADY_REGISTERED','ข้อมูลนักเรียนนี้มีอยู่ในระบบแล้ว ('+(exSt.NameTH||exSt.Name||'')+') — ระบบไม่สร้างข้อมูลซ้ำ');
      const sid=nextSeqId_(M.students,'StudentID','STD',3);
      const st=Object.assign({StudentID:sid,ParentID:p.parentId||'',Status:'ACTIVE',CreatedDate:todayLocal(),EnrollDate:todayLocal(),LastGrowthUpdate:''}, p.student||{});
      if(!String(st.Class||'').trim()) st.Class=defaultClassByAge_(st.DOB); // auto-assign class by age (school can move later)
      st.DriveFolderUrl=studentFolderUrl(st); // per-student Drive folder
      M.students.push(st);
      if(p.uid) M.userLinks.push({UserUID:p.uid,StudentID:sid,VerifiedBy:'register',Date:todayLocal()});
      (p.pickupPersons||[]).forEach(pp=>M.pickupPersons.push(Object.assign({StudentID:sid},pp)));
      if(st.Weight||st.Height) M.growthRecords.push({Date:todayLocal(),StudentID:sid,AgeMonth:ageMonths(st.DOB),Weight:+st.Weight||0,Height:+st.Height||0});
      logAct('registerStudent',sid,(st.NameTH||sid)+' + Drive folder',actorOf(p));
      return {studentId:sid,driveFolder:st.DriveFolderUrl}; },
    /**
     * THE ADMIN ADDS A CHILD — the same act as a family registering, with nobody registering.
     *
     * Asked 2026-09-12: "สำหรับ Admin เพิ่มฟังก์ชันการเพิ่มนักเรียนเหมือนกันกับผู้ปกครองหรือคุณครู
     * โดยใช้ข้อมูลเพิ่มนักเรียน". Until now A_studentForm could only EDIT: every child in the school
     * had to arrive through a parent's LINE sign-up, so a family who walked in and handed over a
     * form on paper could not be entered at all.
     *
     * It is deliberately NOT registerNew. That one creates a parent too, and the school's answer to
     * "what about the parent" is 🔗 เชื่อมผู้ปกครอง, which attaches the child to a record that
     * already exists rather than inventing a second one. Creating families from the admin side is
     * precisely how this app ended up with 84 duplicate parents; a child with no parent yet is a
     * loose end anyone can see and fix, a duplicate parent is not.
     *
     * Everything else is addChildNew's behaviour on purpose — the same duplicate guard, the same
     * class-by-age default, the same Drive folder, the same first growth row — because a child
     * entered by the admin and a child entered by their mother must end up as the same kind of
     * record. Two paths that build a student differently is a bug waiting for whoever reads one.
     */
    addStudentByAdmin: p => {
      const exSt=dupStudent_(p.student); if(exSt) fail('ALREADY_REGISTERED','ข้อมูลนักเรียนนี้มีอยู่ในระบบแล้ว ('+(exSt.NameTH||exSt.Name||'')+') — ระบบไม่สร้างข้อมูลซ้ำ');
      const sid=nextSeqId_(M.students,'StudentID','STD',3);
      const st=Object.assign({StudentID:sid,ParentID:'',Status:'ACTIVE',CreatedDate:todayLocal(),
        EnrollDate:todayLocal(),LastGrowthUpdate:''}, p.student||{});
      // a blank EnrollDate would bill from the day the record was TYPED IN; the admin may set the
      // real first day on the form, and an empty box must not silently become today
      if(!String(st.EnrollDate||'').trim()) st.EnrollDate=todayLocal();
      if(!String(st.Class||'').trim()) st.Class=defaultClassByAge_(st.DOB);
      st.DriveFolderUrl=studentFolderUrl(st);
      M.students.push(st);
      (p.pickupPersons||[]).forEach(pp=>M.pickupPersons.push(Object.assign({StudentID:sid},pp)));
      if(st.Weight||st.Height) M.growthRecords.push({Date:todayLocal(),StudentID:sid,AgeMonth:ageMonths(st.DOB),Weight:+st.Weight||0,Height:+st.Height||0});
      logAct('registerStudent',sid,(st.NameTH||sid)+' (แอดมินเพิ่มเอง)',actorOf(p));
      return {studentId:sid, name:st.NameTH||'', nick:st.Nickname||'', className:st.Class||'',
              driveFolder:st.DriveFolderUrl}; },
    /* ========== 📝 ใบสมัครออนไลน์ (docs/APPLICATION_FORM_PLAN.md · อนุมัติ 2026-11-09) ==========
     *
     * 🔴 ใบสมัคร ≠ นักเรียน. Until now a family adding a child (addChildNew) created an ACTIVE student
     * with EnrollDate = today — somebody merely ASKING for a place was on the class list, in the
     * register and in the billing run the moment they pressed save. An application lives in its own
     * table, APPLICATIONS, and touches nothing else until the admin approves it and picks the real
     * first day. Approval then builds the child through addStudentByAdmin — not a fourth way of
     * making a student (see the note above that handler: two paths that build a student differently
     * is a bug waiting for whoever reads one).
     *
     * Statuses: SUBMITTED → VISIT (a visit is booked) → ACCEPTED | REJECTED · SUBMITTED/VISIT → WITHDRAWN
     * The consent the family gave is written to CONSENTS, one row per item, with the version of the
     * words they agreed to (applyConsent_), the LINE id that pressed the button and the server time —
     * that row IS the signature (ผอ. 2026-11-09: "เรามี log เก็บเพื่อยืนยัน").
     */
    applyInfo: () => applyInfo_(),
    submitApplication: p => {
      const info=applyInfo_();
      if(!info.open) fail('APPLY_CLOSED','โรงเรียนยังไม่เปิดรับใบสมัครออนไลน์ — กรุณาติดต่อโรงเรียน');
      const pid=String(p.parentId||'').trim(), uid=String(p.uid||'').trim();
      if(!pid) fail('NEEDS_REGISTRATION','กรุณาลงทะเบียนผู้ปกครองก่อนส่งใบสมัคร');
      const par=(M.parents||[]).find(x=>String(x.ParentID)===pid);
      if(!par) fail('NEEDS_REGISTRATION','ไม่พบข้อมูลผู้ปกครอง — กรุณาลงทะเบียนก่อน');
      M.applications=M.applications||[]; M.consents=M.consents||[];
      // a re-submit over a slow network returns the application it already made (the 84-parents lesson)
      const ref=String(p.clientRef||'').trim();
      if(ref){ const again=M.applications.find(a=>String(a.ClientRef)===ref && String(a.ParentID)===pid);
        if(again) return {appId:again.AppID, status:again.Status, existing:true}; }
      const c=p.child||{};
      const nameTH=String(c.NameTH||'').trim(), nameEN=String(c.NameEN||'').trim();
      if(!nameTH) fail('BAD_INPUT','กรอกชื่อ-นามสกุลของเด็ก');
      if(!nameEN) fail('BAD_INPUT','กรอกชื่อ-นามสกุลของเด็กภาษาอังกฤษ');
      if(!String(c.NicknameEN||'').trim()) fail('BAD_INPUT','กรอกชื่อเล่นของเด็กภาษาอังกฤษ');
      const dob=ymd(c.DOB); if(!/^\d{4}-\d{2}-\d{2}$/.test(dob) || dob>todayLocal()) fail('BAD_INPUT','กรอกวันเกิดของเด็กให้ถูกต้อง');
      if(['M','F'].indexOf(String(c.Gender||''))<0) fail('BAD_INPUT','เลือกเพศของเด็ก');
      // ผอ. 2026-11-09: the child's 13-digit ID is required — or a passport number for a child without one
      const idType=String(c.IdType||'TH')==='PASSPORT'?'PASSPORT':'TH';
      const nid=idType==='TH'?_dig(c.NationalID):'';
      const passport=idType==='PASSPORT'?String(c.Passport||'').trim():'';
      if(idType==='TH' && !thaiIdOk_(nid)) fail('BAD_INPUT','เลขบัตรประชาชนของเด็กไม่ถูกต้อง (13 หลัก)');
      if(idType==='PASSPORT' && passport.length<5) fail('BAD_INPUT','กรอกเลขพาสปอร์ตของเด็ก');
      const probe={NationalID:nid, NameTH:nameTH, DOB:dob};
      const st=dupStudent_(probe);
      if(st) fail('ALREADY_STUDENT','เด็กคนนี้เป็นนักเรียนของโรงเรียนอยู่แล้ว ('+(st.NameTH||st.Name||'')+') — ใช้ "เชื่อมข้อมูลเด็กที่มีอยู่แล้ว" ด้วยเลขบัตรประชาชนของเด็กแทน');
      const open=M.applications.find(a=>APP_OPEN_[a.Status] && (nid ? _dig(a.NationalID)===nid
        : (_nm(a.ChildName)===_nm(nameTH) && ymd(a.DOB)===dob)));
      if(open){ if(String(open.ParentID)===pid) return {appId:open.AppID, status:open.Status, existing:true};
        fail('DUP_APPLICATION','มีใบสมัครของเด็กคนนี้อยู่ในระบบแล้ว และยังรอโรงเรียนพิจารณา — กรุณาติดต่อโรงเรียน'); }
      const cs=p.consents||{};
      const signName=String(p.signName||'').trim();
      if(p.truth!==true) fail('BAD_INPUT','กรุณายืนยันว่าข้อมูลเป็นความจริง');
      if(cs.pdpa!==true) fail('BAD_INPUT','กรุณาอ่านและยินยอมข้อ 7.1–7.2');
      APP_ITEMS_.forEach(k=>{ if(cs[k]!==true && cs[k]!==false) fail('BAD_INPUT','กรุณาเลือก ยินยอม / ไม่ยินยอม ให้ครบทั้ง 4 ข้อ'); });
      if(signName.length<3) fail('BAD_INPUT','กรุณาพิมพ์ชื่อ-นามสกุลของท่านเพื่อลงชื่อ');
      if(String(p.consentVersion||'')!==info.version) fail('CONSENT_CHANGED','ข้อความความยินยอมเพิ่งถูกปรับ — กรุณาเปิดหน้าความยินยอมอีกครั้งแล้วยืนยันใหม่');
      // ข้อ 7.3: "ข้อที่ไม่ยินยอมจะไม่ถูกบันทึก" — so the health answers are dropped HERE, on the server,
      // whatever the screen sent. Weight/height belong to item 2 and go the same way.
      const data=appCleanData_(p.data, cs);
      const now=stampLocal();
      const appId=nextSeqId_(M.applications,'AppID','APP',4);
      const a={AppID:appId, Status:'SUBMITTED', ParentID:pid, UserUID:uid,
        ChildName:nameTH, ChildNameEN:nameEN, Nickname:String(c.Nickname||'').trim(), NicknameEN:String(c.NicknameEN||'').trim(),
        Gender:c.Gender, DOB:dob, IdType:idType, NationalID:nid, Passport:passport,
        Photo:c.Photo||'', Data:JSON.stringify(data), SubmittedAt:now, UpdatedAt:now,
        VisitAt:'', VisitNote:'', DecidedBy:'', DecidedAt:'', ParentMessage:'', InternalNote:'',
        StudentID:'', ClassName:'', StartDate:'', Plan:'', Lang:p.lang==='en'?'en':'th',
        ConsentVersion:info.version, SignName:signName, Image:'', ClientRef:ref};
      M.applications.push(a);
      const row=(item,val)=>M.consents.push({ConsentID:nextSeqId_(M.consents,'ConsentID','CNS',5), AppID:appId, StudentID:'',
        ParentID:pid, UserUID:uid, Item:item, Value:val?'YES':'NO', Version:info.version, SignName:signName, At:now, Source:'application'});
      row('truth',true); row('pdpa',true); APP_ITEMS_.forEach(k=>row(k,cs[k]===true));
      /* 📎 the finger signature is a PRIVATE file (ระยะ 2), never a public-link photo: on Apps Script the
       * wrapper takes it out of the payload and stores it itself (src/Apply.gs); here — the demo — it rides in Data */
      if(String(p.signature||'').indexOf('data:image/')===0){ M.applicationDocs=M.applicationDocs||[];
        M.applicationDocs.push({DocID:nextSeqId_(M.applicationDocs,'DocID','DOC',5), AppID:appId, StudentID:'', DocType:'signature',
          FileID:'', FileName:'signature.png', Mime:'image/png', Size:String(p.signature).length, UploadedBy:'parent', UploadedByID:pid,
          UploadedAt:now, Status:'ACTIVE', DeletedAt:'', DeleteReason:'', Data:String(p.signature)}); }
      logAct('submitApplication',appId,nameTH+(a.NicknameEN?' ('+a.NicknameEN+')':''),actorOf(p));
      return {appId, status:'SUBMITTED', existing:false}; },
    // the family's own applications — never the internal note
    myApplications: p => { const pid=String(p.parentId||''), uid=String(p.uid||'');
      if(!pid && !uid) return [];
      return (M.applications||[]).filter(a=>(pid&&String(a.ParentID)===pid)||(uid&&String(a.UserUID)===uid))
        .map(a=>appView_(a,false)).sort((x,y)=>String(y.submittedAt).localeCompare(String(x.submittedAt))); },
    myApplication: p => { const a=appOwned_(p); return Object.assign(appView_(a,false),{data:appData_(a)}); },
    cancelApplication: p => { const a=appOwned_(p);
      if(!APP_OPEN_[a.Status]) fail('BAD_STATE','ใบสมัครนี้ถูกพิจารณาแล้ว ยกเลิกไม่ได้');
      a.Status='WITHDRAWN'; a.UpdatedAt=stampLocal(); a.DecidedAt=a.UpdatedAt;   // 📎 the 90-day clock starts here
      logAct('cancelApplication',a.AppID,a.ChildName,actorOf(p)); return appView_(a,false); },
    // ---- 📎 เอกสารแนบ (ระยะ 2) ----
    applicationDocs: p => { const a=appById_(p.appId); appDocAccess_(p,a);
      return appDocsOf_(a.AppID).filter(d=>d.DocType!=='signature').map(appDocView_); },
    // the record of one file; Apps Script (src/Apply.gs) turns FileID into the bytes, the demo has them in Data
    applicationDocFile: p => { const d=(M.applicationDocs||[]).find(x=>String(x.DocID)===String(p.docId||'') && x.Status!=='DELETED');
      if(!d) fail('NOT_FOUND','ไม่พบเอกสาร'); appDocAccess_(p, appById_(d.AppID));
      return Object.assign(appDocView_(d),{fileId:d.FileID||'', data:d.Data||''}); },
    uploadApplicationDoc: p => { const a=appById_(p.appId); const who=appDocAccess_(p,a);
      if(String(p.__role||'')==='Observer') fail('READ_ONLY','บัญชีนี้อ่านอย่างเดียว');
      // a family adds papers while the school is still deciding; once decided, only the office may
      // (the admin photographs what was brought on the visit day — ผอ. answer 2)
      if(who==='owner' && !APP_OPEN_[a.Status]) fail('BAD_STATE','ใบสมัครนี้ถูกพิจารณาแล้ว — หากต้องส่งเอกสารเพิ่ม กรุณาติดต่อโรงเรียน');
      if(a.Status==='REJECTED'||a.Status==='WITHDRAWN') fail('BAD_STATE','ใบสมัครนี้ปิดแล้ว');
      const type=String(p.docType||''); if(!APP_DOC_TYPES_[type]) fail('BAD_INPUT','ประเภทเอกสารไม่ถูกต้อง');
      if(type==='signature' && !p.__internal) fail('BAD_INPUT','ประเภทเอกสารไม่ถูกต้อง');
      const mime=String(p.mime||'').toLowerCase(); if(!APP_DOC_MIME_[mime]) fail('BAD_INPUT','แนบได้เฉพาะรูปภาพ (JPG/PNG) หรือ PDF');
      const size=Number(p.size)||0; if(!(size>0)) fail('BAD_INPUT','ไฟล์ว่าง');
      if(size>APP_DOC_MAX_BYTES_) fail('TOO_LARGE','ไฟล์ใหญ่เกิน 5 MB — กรุณาย่อหรือสแกนใหม่');
      if(appDocsOf_(a.AppID).length>=APP_DOC_MAX_PER_APP_) fail('TOO_MANY','แนบเอกสารได้สูงสุด '+APP_DOC_MAX_PER_APP_+' ไฟล์ต่อใบสมัคร');
      if(!p.fileId && !p.data) fail('BAD_INPUT','ไม่มีไฟล์');
      M.applicationDocs=M.applicationDocs||[];
      const d={DocID:nextSeqId_(M.applicationDocs,'DocID','DOC',5), AppID:a.AppID, StudentID:a.StudentID||'', DocType:type,
        FileID:String(p.fileId||''), FileName:String(p.name||type).slice(0,120), Mime:mime, Size:size,
        UploadedBy:who==='admin'?'admin':'parent', UploadedByID:String(p.adminId||p.staffId||p.parentId||''),
        UploadedAt:stampLocal(), Status:'ACTIVE', DeletedAt:'', DeleteReason:''};
      if(!p.fileId) d.Data=String(p.data);               // the browser demo only — never a sheet column
      M.applicationDocs.push(d); a.UpdatedAt=stampLocal();
      logAct('uploadApplicationDoc',a.AppID,type+' · '+d.FileName,actorOf(p));
      return appDocView_(d); },
    deleteApplicationDoc: p => { const d=(M.applicationDocs||[]).find(x=>String(x.DocID)===String(p.docId||'') && x.Status!=='DELETED');
      if(!d) fail('NOT_FOUND','ไม่พบเอกสาร'); const a=appById_(d.AppID); const who=appDocAccess_(p,a);
      if(String(p.__role||'')==='Observer') fail('READ_ONLY','บัญชีนี้อ่านอย่างเดียว');
      if(d.DocType==='signature') fail('BAD_STATE','ลายเซ็นเป็นหลักฐานการยินยอม ลบไม่ได้');
      if(who==='owner' && (!APP_OPEN_[a.Status] || d.UploadedBy!=='parent')) fail('BAD_STATE','ลบได้เฉพาะไฟล์ที่ท่านแนบเอง ขณะใบสมัครยังรอพิจารณา');
      d.Status='DELETED'; d.DeletedAt=stampLocal(); d.DeleteReason=who==='admin'?'admin':'parent'; delete d.Data;
      logAct('deleteApplicationDoc',a.AppID,d.DocType+' · '+d.FileName,actorOf(p));
      return {docId:d.DocID, fileId:d.FileID||''}; },
    // the admin's tick: "the papers are all here" — or back to pending
    setApplicationDocsStatus: p => { const a=appById_(p.appId);
      a.DocsStatus=p.complete?'COMPLETE':'PENDING'; a.DocsCheckedBy=String(p.adminId||p.staffId||''); a.DocsCheckedAt=stampLocal();
      logAct('setApplicationDocsStatus',a.AppID,a.DocsStatus,actorOf(p)); return appView_(a,true); },
    /* 🔴 ไม่รับ / ยกเลิก + 90 วัน → ลบเอกสาร (ผอ. 2026-11-09). Measured from the day it was decided (or
     * withdrawn). Only the papers go — the application row and its consent log stay, under the 5-year
     * rule in the PDPA text. The signature stays too: it IS the consent log. Returns the Drive ids so
     * Apps Script can trash them. Runs from the daily backup trigger (Backup.gs → purgeApplicationDocs_). */
    purgeApplicationDocs: p => { const today=ymd((p&&p.today)||todayLocal()); const keep=appDocRetentionDays_(); const out=[];
      (M.applications||[]).forEach(a=>{ if(a.Status!=='REJECTED'&&a.Status!=='WITHDRAWN') return;
        const since=ymd(a.DecidedAt||a.UpdatedAt); if(!/^\d{4}-\d{2}-\d{2}$/.test(since) || shiftYmd_(since,keep)>today) return;
        appDocsOf_(a.AppID).forEach(d=>{ if(d.DocType==='signature') return;
          d.Status='DELETED'; d.DeletedAt=stampLocal(); d.DeleteReason='retention-'+keep+'d'; delete d.Data;
          out.push({docId:d.DocID, fileId:d.FileID||'', appId:a.AppID}); }); });
      if(out.length) logAct('purgeApplicationDocs','',out.length+' ไฟล์ (เกิน '+keep+' วันหลังไม่รับ/ยกเลิก)',{role:'System',id:'system',name:'ระบบ'});
      return {deleted:out.length, files:out, retentionDays:keep}; },
    // ---- 🔒 ระยะ 3: ความยินยอมรายเด็ก ----
    studentConsents: p => { const s=studentById(p.studentId); if(!s) fail('NOT_FOUND','ไม่พบนักเรียน');
      return { studentId:s.StudentID, current:consentOf_(s.StudentID),
        history:(M.consents||[]).filter(c=>String(c.StudentID)===String(s.StudentID) && CONSENT_ITEMS_.indexOf(c.Item)>=0)
          .map(c=>({item:c.Item, value:c.Value, at:c.At, by:c.SignName, source:c.Source, version:c.Version})) }; },
    // the office records a family's answer (a paper form, a phone call, a withdrawal) — appended, never edited
    setStudentConsent: p => { const s=studentById(p.studentId); if(!s) fail('NOT_FOUND','ไม่พบนักเรียน');
      if(CONSENT_ITEMS_.indexOf(String(p.item||''))<0) fail('BAD_INPUT','ข้อความยินยอมไม่ถูกต้อง');
      const v=String(p.value||'').toUpperCase(); if(v!=='YES'&&v!=='NO') fail('BAD_INPUT','เลือก ยินยอม หรือ ไม่ยินยอม');
      M.consents=M.consents||[];
      const who=staffById(p.adminId||p.staffId||'')||{};
      M.consents.push({ConsentID:nextSeqId_(M.consents,'ConsentID','CNS',5), AppID:'', StudentID:s.StudentID, ParentID:s.ParentID||'',
        UserUID:'', Item:p.item, Value:v, Version:'ADMIN', SignName:(String(p.note||'').trim()||('บันทึกโดย '+(who.NameTH||p.adminId||'แอดมิน'))).slice(0,200),
        At:stampLocal(), Source:'admin'});
      logAct('setStudentConsent',s.StudentID,p.item+'='+v,actorOf(p));
      return { studentId:s.StudentID, current:consentOf_(s.StudentID) }; },
    // 🖨️ everything the printed application needs, in one answer — drawn on the admin's own device
    // (webapp/application_form.js); nothing is generated or stored on the server (ผอ. chose ก.)
    applicationDocument: p => { const a=appById_(p.appId); const info=applyInfo_();
      const base=H.applicationAdmin({appId:a.AppID});
      return Object.assign(base, { text:info.text, currentVersion:info.version, versionMatches:info.version===a.ConsentVersion,
        school:docInfo_(), submittedAtRaw:a.SubmittedAt }); },
    // ---- admin ----
    listApplications: p => { const want=String((p&&p.status)||'');
      return (M.applications||[]).filter(a=>!want || (want==='OPEN'?APP_OPEN_[a.Status]:a.Status===want))
        .map(a=>appView_(a,true)).sort((x,y)=>String(y.submittedAt).localeCompare(String(x.submittedAt))); },
    applicationAdmin: p => { const a=appById_(p.appId);
      const cons=(M.consents||[]).filter(c=>String(c.AppID)===String(a.AppID))
        .map(c=>({item:c.Item, value:c.Value, version:c.Version, at:c.At, signName:c.SignName}));
      const par=(M.parents||[]).find(x=>String(x.ParentID)===String(a.ParentID))||{};
      const sig=appDocsOf_(a.AppID).find(d=>d.DocType==='signature');
      return Object.assign(appView_(a,true),{data:appData_(a), consents:cons, signature:sig?'':(a.Image||''), signatureDocId:sig?sig.DocID:'', photo:a.Photo||'',
        docs:appDocsOf_(a.AppID).filter(d=>d.DocType!=='signature').map(appDocView_),
        parent:{parentId:par.ParentID||'', name:par.NameTH||par.Name||'', phone:par.Phone||'', rel:par.Relationship||''},
        suggestedClass:defaultClassByAge_(a.DOB), existing:(()=>{ if(!APP_OPEN_[a.Status]) return null; const s=appExisting_(a); if(!s) return null;
          return {studentId:s.StudentID, name:s.NameTH||'', nick:s.Nickname||'', className:s.Class||'', enrollDate:ymd(s.EnrollDate), status:s.Status||'',
            parentId:s.ParentID||'', sameParent:!!s.ParentID&&String(s.ParentID)===String(a.ParentID)}; })()}); },
    setApplicationVisit: p => { const a=appById_(p.appId);
      if(!APP_OPEN_[a.Status]) fail('BAD_STATE','ใบสมัครนี้ถูกพิจารณาแล้ว');
      const at=String(p.visitAt||'').trim().replace('T',' ');
      if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at)) fail('BAD_INPUT','เลือกวันและเวลานัดเยี่ยมชม');
      a.Status='VISIT'; a.VisitAt=at; a.VisitNote=String(p.note||'').trim(); a.UpdatedAt=stampLocal();
      logAct('setApplicationVisit',a.AppID,a.ChildName+' · '+at,actorOf(p)); return appView_(a,true); },
    rejectApplication: p => { const a=appById_(p.appId);
      if(!APP_OPEN_[a.Status]) fail('BAD_STATE','ใบสมัครนี้ถูกพิจารณาแล้ว');
      a.Status='REJECTED'; a.ParentMessage=String(p.parentMessage||'').trim(); a.InternalNote=String(p.internalNote||'').trim();
      a.DecidedBy=String(p.adminId||p.staffId||''); a.DecidedAt=stampLocal(); a.UpdatedAt=a.DecidedAt;
      logAct('rejectApplication',a.AppID,a.ChildName,actorOf(p)); return appView_(a,true); },
    /* รับเข้า. The child is built by addStudentByAdmin — same duplicate guard, class-by-age, Drive
     * folder and first growth row as every other child — and then tied to the family exactly the way
     * addChildNew ties one (STUDENTS.ParentID + a USER_LINKS row for the LINE id that applied).
     * 💰 The start date is the admin's and must be today or later: EnrollDate decides the first
     * month billed, and an approval must never produce a bill for days before anyone said yes. */
    approveApplication: p => { const a=appById_(p.appId);
      if(!APP_OPEN_[a.Status]) fail('BAD_STATE','ใบสมัครนี้ถูกพิจารณาแล้ว');
      if(p.attachTo) return attachApplication_(a,p);
      const start=ymd(p.startDate);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(start)) fail('BAD_INPUT','เลือกวันเริ่มเรียน');
      if(start<todayLocal()) fail('BAD_INPUT','วันเริ่มเรียนต้องเป็นวันนี้หรือหลังจากนี้ — ระบบจะไม่เรียกเก็บย้อนหลัง');
      const cls=String(p.className||'').trim() || defaultClassByAge_(a.DOB);
      if(!cls) fail('BAD_INPUT','เลือกชั้นเรียน');
      const d=appData_(a), ch=d.child||{};
      const consent=k=>(M.consents||[]).some(c=>String(c.AppID)===String(a.AppID)&&c.Item===k&&c.Value==='YES');
      const student=Object.assign(appStudentFields_(a,d), {Class:cls, Plan:String(p.plan||'').trim(), EnrollDate:start});
      if(consent('daily')){ if(+ch.weight>0) student.Weight=+ch.weight; if(+ch.height>0) student.Height=+ch.height; }
      const r=H.addStudentByAdmin({student, pickupPersons:appPickups_(d), adminId:p.adminId||p.staffId});
      const sid=r.studentId; const s=studentById(sid);
      if(!s) fail('NOT_FOUND','สร้างนักเรียนไม่สำเร็จ');
      appTieFamily_(a,s);   // ParentID + the LINE id that applied · consents and papers follow (📎 Apply.gs moves the files)
      a.Status='ACCEPTED'; a.StudentID=sid; a.ClassName=cls; a.StartDate=start; a.Plan=student.Plan;
      a.ParentMessage=String(p.parentMessage||'').trim();
      a.DecidedBy=String(p.adminId||p.staffId||''); a.DecidedAt=stampLocal(); a.UpdatedAt=a.DecidedAt;
      logAct('approveApplication',a.AppID,a.ChildName+' → '+sid+' · '+cls+' · เริ่ม '+start,actorOf(p));
      return Object.assign(appView_(a,true),{studentId:sid}); },
    // link an existing student to this user after verifying NationalID
    linkExisting: p => { const s=M.students.find(x=>String(x.NationalID)===String(p.nationalId).trim()); if(!s)fail('NOT_FOUND','เลขบัตรไม่ตรงกับนักเรียนในระบบ');
      if(p.uid && !M.userLinks.find(l=>l.UserUID===p.uid&&l.StudentID===s.StudentID)) M.userLinks.push({UserUID:p.uid,StudentID:s.StudentID,VerifiedBy:'verify',Date:todayLocal()});
      return {studentId:s.StudentID,name:s.NameTH,nameEN:s.NameEN}; },
    // First LINE sign-in of a parent the school ALREADY has on file (imported, or entered by the admin):
    // claim that existing record instead of registering a second one. This is the gap that produced 84
    // duplicate parents. Verified by the CHILD's National ID plus the parent's own National ID or the
    // phone the school recorded — never by name, and never on a record that has neither field filled.
    claimParent: p => {
      const uid=String(p.uid||'').trim(); if(!uid) fail('NO_IDENTITY','ไม่พบบัญชี LINE — กรุณาเข้าผ่าน LINE อีกครั้ง');
      const nid=_dig(p.nationalId); if(nid.length!==13) fail('BAD_INPUT','กรอกเลขบัตรประชาชนนักเรียน 13 หลัก');
      const ver=_dig(p.verify); if(ver.length<9) fail('BAD_INPUT','กรอกเลขบัตรประชาชนของผู้ปกครอง หรือเบอร์โทรที่แจ้งกับโรงเรียน');
      const s=(M.students||[]).find(x=>_dig(x.NationalID)===nid);
      if(!s && (M.applications||[]).some(a=>APP_OPEN_[a.Status]&&_dig(a.NationalID)===nid)) fail('APP_PENDING','ใบสมัครของบุตรหลานกำลังรอโรงเรียนอนุมัติ — เมื่อโรงเรียนอนุมัติแล้ว กรุณาลองเชื่อมข้อมูลอีกครั้ง หรือติดต่อแอดมิน');   // src/Staff.gs claimAppPending_
      if(!s) fail('NOT_FOUND','ไม่พบนักเรียนจากเลขบัตรนี้ — ตรวจสอบเลขบัตร หรือติดต่อแอดมิน');
      // every parent record the school has attached to this child (both legacy pointers)
      const cands=(M.parents||[]).filter(x=>String(x.StudentID||'')===String(s.StudentID) || (s.ParentID&&String(x.ParentID)===String(s.ParentID)));
      if(!cands.length) fail('NO_RECORD','ยังไม่มีข้อมูลผู้ปกครองของนักเรียนคนนี้ในระบบ — กรุณาเลือก "ลงทะเบียนใหม่"');
      const same9=(a,b)=>a.length>=9&&b.length>=9&&a.slice(-9)===b.slice(-9);   // tolerate 0-prefix / +66
      const hit=cands.find(x=>{ const n=_dig(x.NationalID), ph=_dig(x.Phone);
        return (n && n===ver) || (ph && same9(ph,ver)); });
      if(!hit) fail('VERIFY_FAILED','ข้อมูลยืนยันไม่ตรงกับที่โรงเรียนมี — กรุณาติดต่อแอดมิน');
      const own=String(hit.LineUID||'').trim();
      if(own && own!==uid) fail('ALREADY_CLAIMED','ข้อมูลผู้ปกครองนี้ผูกกับบัญชี LINE อื่นอยู่แล้ว — กรุณาติดต่อแอดมิน');
      hit.LineUID=uid;
      // bring along EVERY child on that record, not just the one used to verify
      const kids=(M.students||[]).filter(x=>String(x.ParentID||'')===String(hit.ParentID));
      if(!kids.some(x=>String(x.StudentID)===String(s.StudentID))) kids.push(s);
      kids.forEach(k=>{ if(!(M.userLinks||[]).some(l=>String(l.UserUID)===uid&&String(l.StudentID)===String(k.StudentID)))
        (M.userLinks=M.userLinks||[]).push({UserUID:uid,StudentID:k.StudentID,VerifiedBy:'claim',Date:todayLocal()}); });
      logAct('claimParent',hit.ParentID,'ผูกบัญชี LINE เข้ากับข้อมูลเดิม '+(hit.NameTH||hit.Name||hit.ParentID)+' · '+kids.length+' คน',{role:'Parent',id:hit.ParentID,name:hit.NameTH||hit.Name||hit.ParentID});
      return {parentId:hit.ParentID, name:hit.NameTH||hit.Name||'', nameEN:hit.NameEN||'', nick:hit.Nickname||'',
        students:kids.map(k=>({studentId:k.StudentID, name:k.NameTH||k.Name||'', nick:k.Nickname||''}))}; },
    // Admin: parents currently linked to a student — via USER_LINKS (LINE uid) or legacy STUDENTS.ParentID.
    studentLinkedParents: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      const out=[], seen={};
      (M.userLinks||[]).filter(l=>String(l.StudentID)===String(p.studentId)).forEach(l=>{
        const pa=(M.parents||[]).find(x=>String(x.LineUID)===String(l.UserUID));
        if(seen['uid:'+l.UserUID])return; seen['uid:'+l.UserUID]=1;
        out.push({parentId:pa?pa.ParentID:'', uid:l.UserUID, name:pa?(pa.NameTH||pa.Name):'', nick:pa?pa.Nickname:'', phone:pa?pa.Phone:'',
          rel:pa?(pa.Relationship||''):'', title:pa?(pa.Title||''):'', via:'link'}); });
      (M.parents||[]).filter(pa=>String(pa.StudentID)===String(p.studentId)||pa.ParentID===s.ParentID).forEach(pa=>{
        if(seen['pid:'+pa.ParentID]||(pa.LineUID&&seen['uid:'+pa.LineUID]))return; seen['pid:'+pa.ParentID]=1;
        out.push({parentId:pa.ParentID, uid:pa.LineUID||'', name:pa.NameTH||pa.Name, nick:pa.Nickname, phone:pa.Phone,
          rel:pa.Relationship||'', title:pa.Title||'', via:'legacy'}); });
      return {studentId:p.studentId, name:s.NameTH, nick:s.Nickname, parents:out}; },
    // Admin: the students a parent is linked to — reverse of studentLinkedParents (USER_LINKS by the
    // parent's LineUID ∪ legacy STUDENTS.ParentID). Feeds the "how many children" view.
    parentLinkedStudents: p => { const pa=(M.parents||[]).find(x=>String(x.ParentID)===String(p.parentId)); if(!pa)fail('NOT_FOUND','ไม่พบผู้ปกครอง');
      const out=[], seen={};
      if(pa.LineUID) (M.userLinks||[]).filter(l=>String(l.UserUID)===String(pa.LineUID)).forEach(l=>{ const s=studentById(l.StudentID); if(!s||seen[l.StudentID])return; seen[l.StudentID]=1;
        out.push({studentId:s.StudentID, name:s.NameTH, nameEN:s.NameEN, nick:s.Nickname, nickEN:s.NicknameEN, class:s.Class, status:s.Status||'Active', via:'link'}); });
      (M.students||[]).filter(s=>String(s.ParentID)===String(p.parentId)).forEach(s=>{ if(seen[s.StudentID])return; seen[s.StudentID]=1;
        out.push({studentId:s.StudentID, name:s.NameTH, nameEN:s.NameEN, nick:s.Nickname, nickEN:s.NicknameEN, class:s.Class, status:s.Status||'Active', via:'legacy'}); });
      return {parentId:p.parentId, name:pa.NameTH||pa.Name, nick:pa.Nickname, students:out}; },
    // Admin: {parentId: linked-children-count} for every parent (active children only) — for the list badge.
    /**
     * How many children each parent has, for the admin's lists.
     *
     * enrolledStudents, NOT activeStudents: a child on temporary leave still belongs to their
     * parent. Counting only the active ones made a linked family read as "👶 0" on the admin screen
     * while the parent themselves was looking at that very child — the parent side resolves links
     * through visibleStudents, which has always kept paused children. Withdrawn children are still
     * excluded, by both.
     */
    /* 👨‍👩‍👧 HOW MANY CHILDREN — asked of parentStudentIds_, which is now the ONLY definition.
     *
     * 🔴 This used to build its own uid→ParentID map and walk three link routes over
     * enrolledStudents(). Two faults, both measured on the real data (ผอ., 2026-10-19):
     *
     *   · the map is keyed on PARENTS.LineUID, so a link row whose UserUID matches no parent record
     *     was invisible to it — SIX of them on live. Those families sign in and see their child
     *     while the admin's list says they are attached to nobody.
     *   · enrolledStudents() drops a child whose last day has passed, so the parents of a child who
     *     has finished were counted as unlinked rather than as what they are: attached to somebody
     *     who has left. Three such children on live, seven parents behind them.
     *
     * Now it reports BOTH numbers, because they answer different questions and the old single
     * number was silently answering the wrong one. */
    /**
     * 👨‍👩‍👧 THE ROSTER AS FAMILIES, FOR THE ADMIN'S .xlsx — asked 2026-11-06: "ส่วนของผู้ปกครองจะต้องเรียงเป็น
     * ครอบครัว เช่น คุณพ่อน้องเลอา+คุณแม่น้องเลอา+น้องเลอา เรียงข้อมูลรายชื่อผู้ปกครองกับนักเรียนที่เชื่อมต่อกันเสมอ".
     *
     * A FAMILY IS EVERYONE CONNECTED BY A LINK, not one parent and their children: two parents who
     * share a child, and that parent's other child, are one family — so siblings sit together under
     * both parents instead of the household being printed twice. The links are parentStudentIds_,
     * the ONE definition every admin list uses (USER_LINKS ∪ STUDENTS.ParentID ∪ PARENTS.StudentID).
     *
     * Children still enrolled only, on the school's decision: `active` (paused children are still
     * enrolled and stay). A parent whose children have all left is not in the file. A parent linked
     * to NOBODY at all is listed at the end — an account the admin should know is attached to no one.
     *
     * Order inside a family: father, mother, other guardians, then the children oldest first.
     * Families are ordered by their first child's class, then nickname.
     */
    exportFamilies: () => {
      const parents = M.parents||[];
      const kidsOf = {}, parentsOf = {};
      parents.forEach(pa => { const r=parentStudentIds_(pa);
        kidsOf[pa.ParentID] = { all: r.all.length, active: r.active.map(s=>String(s.StudentID)) };
        kidsOf[pa.ParentID].active.forEach(sid => { (parentsOf[sid]=parentsOf[sid]||[]).push(pa.ParentID); }); });
      const active = (M.students||[]).filter(s=>!INACTIVE[s.Status] && !studentEnded_(s));
      const relRank = r => { const v=String(r||'').toLowerCase();
        if(/พ่อ|บิดา|father|dad/.test(v)) return 0; if(/แม่|มารดา|mother|mom|mum/.test(v)) return 1; return 2; };
      const seenS = {}, seenP = {}, families = [];
      active.forEach(s0 => { const sid0=String(s0.StudentID); if(seenS[sid0]) return;
        const kids=[], pas=[], q=[['s',sid0]]; seenS[sid0]=1;
        while(q.length){ const [k,id]=q.shift();
          if(k==='s'){ kids.push(id); (parentsOf[id]||[]).forEach(pid=>{ if(!seenP[pid]){ seenP[pid]=1; q.push(['p',pid]); } }); }
          else { pas.push(id); ((kidsOf[id]||{}).active||[]).forEach(sid=>{ if(!seenS[sid]){ seenS[sid]=1; q.push(['s',sid]); } }); } }
        const kRows = kids.map(studentById).filter(Boolean)
          .sort((a,b)=>String(a.DOB||'9999').localeCompare(String(b.DOB||'9999')));
        const pRows = pas.map(pid=>parents.find(x=>x.ParentID===pid)).filter(Boolean)
          .sort((a,b)=>relRank(a.Relationship)-relRank(b.Relationship));
        families.push({ parents:pRows, children:kRows }); });
      const sortKey = f => { const c=f.children[0]||{}; return String(c.Class||'')+'\u0000'+String(c.Nickname||c.NameTH||''); };
      families.sort((a,b)=>sortKey(a).localeCompare(sortKey(b),'th'));
      const P = pa => ({ parentId:pa.ParentID, title:pa.Title||'', name:pa.NameTH||pa.Name||'', nameEN:pa.NameEN||'',
        nick:pa.Nickname||'', rel:pa.Relationship||'', nationalId:pa.NationalID||'', phone:pa.Phone||'', email:pa.Email||'',
        occupation:pa.Occupation||'', workplace:pa.Workplace||'', officePhone:pa.OfficePhone||'', address:pa.Address||'',
        line:!!String(pa.LineUID||'').trim() });
      const S = s => ({ studentId:s.StudentID, name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', nick:s.Nickname||'',
        gender:s.Gender||'', dob:ymd(s.DOB||''), class:s.Class||'', nationalId:s.NationalID||'', enrollDate:ymd(s.EnrollDate||''),
        address:s.Address||'', paused:!!studentPaused_(s) });
      return {
        families: families.map(f=>({ parents:f.parents.map(P), children:f.children.map(S) })),
        unlinkedParents: parents.filter(pa=>kidsOf[pa.ParentID] && kidsOf[pa.ParentID].all===0).map(P) }; },
    parentLinkCounts: () => { const cnt={};
      (M.parents||[]).forEach(pa=>{ cnt[pa.ParentID]=parentStudentIds_(pa).active.length; });
      return cnt; },
    /**
     * 🔴 LINK ROWS THAT BELONG TO NOBODY — six of them on live (measured 2026-10-19).
     *
     * USER_LINKS is UID → Student; the parent is found by matching that UID against
     * PARENTS.LineUID. When no parent record carries it, the row cannot be attributed to anyone
     * FROM THE PARENT SIDE at all — and yet it still grants access, because sign-in resolves by uid
     * directly (parentOwnsStudent_ / visibleStudents).
     *
     * So somebody can open a child's record while appearing in no admin list. Counting them as 0 is
     * correct — there is genuinely no parent to credit — but staying SILENT about them is not: an
     * access grant nobody can see is exactly the shape of thing this project keeps finding. They are
     * reported so the number is visible, rather than inferred from a discrepancy later.
     */
    orphanLinks: () => { const known={};
      (M.parents||[]).forEach(pa=>{ const u=String(pa.LineUID||'').trim(); if(u) known[u]=1; });
      const rows=(M.userLinks||[]).filter(l=>{ const u=String(l.UserUID||'').trim();
        return u && !known[u]; });
      // the UID itself is never returned — it is a credential-grade identifier for a person
      return { count: rows.length,
        students: rows.map(l=>{ const s=studentById(l.StudentID)||{};
          return { studentId:l.StudentID, nick:s.Nickname||s.NicknameEN||'', name:s.NameTH||s.Name||'',
            exists: !!s.StudentID, verifiedBy:String(l.VerifiedBy||''), date:ymd(l.Date||'') }; }) }; },
    /** ...and the whole picture per parent: enrolled now, and attached-but-no-longer-enrolled. */
    parentLinkDetail: () => { const out={};
      (M.parents||[]).forEach(pa=>{ const r=parentStudentIds_(pa);
        out[pa.ParentID]={ active:r.active.length, total:r.all.length,
          /* 🔴 THE GROUP THE ผอ. ASKED TO SEE SEPARATELY: a parent whose children have all left.
           * Not the same as "never linked to anybody", and treating them as the same is what made
           * seven real families look like stray records. */
          onlyEnded: r.all.length>0 && r.active.length===0,
          children:r.all.map(s=>({ studentId:s.StudentID, nick:s.Nickname||s.NicknameEN||'',
            name:s.NameTH||s.Name||'', cls:s.Class||'', status:String(s.Status||''),
            ended: !INACTIVE[s.Status] && studentEnded_(s),
            /* 🚪 WHEN THIS FAMILY'S DOOR CLOSES — so the admin can see it before it happens rather
             * than hearing about it from a parent who cannot sign in. '' while the child is here. */
            accessUntil: parentAccessUntil_(s), accessClosed: parentAccessClosed_(s) })) }; });
      return out; },
    // Admin: {parentId: [child, ...]} for every parent — same link resolution as parentLinkCounts
    // (USER_LINKS by LINE UID first, then the legacy STUDENTS.ParentID), active children only.
    // Keys stay PascalCase so the client can feed these straight into parentDisp()/dispNick().
    // Kept SEPARATE from parentLinkCounts on purpose: that one is consumed as a plain number.
    parentKidsMap: () => { const out={}; const uidToPid={}; (M.parents||[]).forEach(pa=>{ if(pa.LineUID)uidToPid[pa.LineUID]=pa.ParentID; out[pa.ParentID]=[]; });
      const seen={}; const push=(pid,s)=>{ const k=pid+'|'+s.StudentID; if(seen[k])return; seen[k]=1;
        (out[pid]=out[pid]||[]).push({StudentID:s.StudentID, NameTH:s.NameTH, NameEN:s.NameEN, Nickname:s.Nickname, NicknameEN:s.NicknameEN, Class:s.Class,
          paused:studentPaused_(s)}); };
      // enrolledStudents, not activeStudents — see parentLinkCounts above: a child on temporary leave
      // still belongs to their parent, and leaving them out made a linked family read as unlinked.
      enrolledStudents().forEach(s=>{
        (M.userLinks||[]).filter(l=>String(l.StudentID)===String(s.StudentID)).forEach(l=>{ const pid=uidToPid[l.UserUID]; if(pid)push(pid,s); });
        if(s.ParentID) push(s.ParentID,s); });
      // and the oldest linkage of the three — see parentLinkCounts
      (M.parents||[]).forEach(pa=>{ if(!pa.StudentID)return; const s=studentById(pa.StudentID);
        if(s && !INACTIVE[s.Status]) push(pa.ParentID,s); });
      return out; },
    // Admin bypass: link a parent's LINE UID to a student (found by the student's National ID) when the
    // parent can't self-register. Optionally fills the parent's personal info. UID + National ID always required.
    // The parent may be identified three ways, in this order: an existing PARENTS row (parentId — what
    // the admin picks from a list), a LINE UID, or new info to create a row with. The student likewise by
    // studentId or National ID. A parent who has never signed in with LINE has no UID to link, so they
    // get the LEGACY linkage (STUDENTS.ParentID / PARENTS.StudentID) that the readers already understand.
    linkParentAdmin: p => { const uid0=String(p.uid||'').trim(); const nid=String(p.nationalId||'').trim(); const sid=String(p.studentId||'').trim();
      const s = sid ? studentById(sid) : (nid ? (M.students||[]).find(x=>String(x.NationalID||'').trim()===nid) : null);
      if(!s) fail(sid||nid?'NOT_FOUND':'BAD_INPUT', sid?'ไม่พบนักเรียน':nid?'ไม่พบนักเรียนจากเลขบัตรนี้':'ต้องเลือกนักเรียน');
      const d=p.data||{}; const hasInfo=!!(d.NameTH||d.NameEN||d.Phone||d.Nickname);
      let pa = p.parentId ? (M.parents||[]).find(x=>String(x.ParentID)===String(p.parentId)) : null;
      if(p.parentId && !pa) fail('NOT_FOUND','ไม่พบผู้ปกครอง');
      let uid = uid0 || (pa?String(pa.LineUID||'').trim():'');
      if(!pa && uid) pa=(M.parents||[]).find(x=>String(x.LineUID)===uid);
      if(!pa && !uid && !hasInfo) fail('BAD_INPUT','ต้องเลือกผู้ปกครอง หรือกรอกข้อมูลผู้ปกครองใหม่');
      if(!pa && hasInfo){ pa={ParentID:nextSeqId_(M.parents,'ParentID','PAR',0),LineUID:uid}; M.parents.push(pa); }
      if(pa){ ['NameTH','NameEN','Nickname','NicknameEN','Phone','Relationship','Title'].forEach(k=>{ if(d[k]!=null&&d[k]!=='')pa[k]=d[k]; }); }
      let via='';
      if(uid){ if(!(M.userLinks||[]).find(l=>String(l.UserUID)===uid&&String(l.StudentID)===String(s.StudentID))) (M.userLinks=M.userLinks||[]).push({UserUID:uid,StudentID:s.StudentID,VerifiedBy:'admin',Date:todayLocal()});
        via='link'; if(pa && !s.ParentID) s.ParentID=pa.ParentID; }
      else { if(!s.ParentID) s.ParentID=pa.ParentID;
        else if(String(s.ParentID)!==String(pa.ParentID)){ if(!pa.StudentID) pa.StudentID=s.StudentID;
          else fail('LINK_TAKEN','นักเรียนคนนี้ผูกกับผู้ปกครองรายอื่นแบบไม่มี LINE อยู่แล้ว — ยกเลิกการผูกเดิมก่อน'); }
        via='legacy'; }
      logAct('linkParentAdmin', s.StudentID, 'ผูก '+(pa?pa.ParentID:uid)+' → '+s.StudentID+' ('+via+')'+(hasInfo?' (+ข้อมูล)':''), actorOf(p));
      return {ok:true, studentId:s.StudentID, name:s.NameTH, nick:s.Nickname, parentId:pa?pa.ParentID:'', via:via, needInfo:!pa}; },
    // Admin: detach ONE parent from a child (keeps the child enrolled). GAS routes this to an in-place
    // handler (USER_LINKS is a no-shrink sheet — the engine's full rewrite would be blocked by WRITE_GUARD).
    unlinkStudent: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      let uid=p.uid||''; if(!uid&&p.parentId){ const pa=(M.parents||[]).find(x=>x.ParentID===p.parentId); if(pa)uid=pa.LineUID; }
      const before=(M.userLinks||[]).length; let extra=0;
      M.userLinks=(M.userLinks||[]).filter(l=>!(String(l.StudentID)===String(p.studentId) && uid && String(l.UserUID)===String(uid)));
      if(p.parentId && s.ParentID===p.parentId){ s.ParentID=''; extra++; }
      // the other legacy pointer: PARENTS.StudentID (used when a child already had a legacy parent)
      if(p.parentId){ const pa=(M.parents||[]).find(x=>String(x.ParentID)===String(p.parentId)); if(pa && String(pa.StudentID||'')===String(p.studentId)){ pa.StudentID=''; extra++; } }
      logAct('unlinkStudent',p.studentId,'ยกเลิกผูก '+(p.parentId||uid),actorOf(p));
      return {ok:true, removed:before-(M.userLinks||[]).length+extra}; },

    // ========== Group C: growth update ==========
    growthDue: p => { const s=studentById(p.studentId); if(!s)return{due:false};
      const months=cfg.GrowthUpdateMonths||[]; const m=new Date().getMonth()+1; const period=todayLocal().slice(0,7);
      const updatedThisPeriod=(s.LastGrowthUpdate||'').slice(0,7)===period;
      return {due: months.indexOf(m)>=0 && !updatedThisPeriod, month:m, lastUpdate:s.LastGrowthUpdate||''}; },
    /**
     * Weight / height, and THE DAY THEY WERE MEASURED.
     *
     * The date used to be "whenever this was typed in". A class is weighed on one day and the
     * numbers are entered later, so the growth chart plotted a measurement on a day nobody stood on
     * the scales — and that chart is what a nurse reads. The teacher now says when, defaulting to
     * today; a future date is refused, because it cannot have happened yet.
     */
    updateGrowth: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      const on=ymd(p.date||todayLocal());
      if(on>todayLocal()) fail('BAD_INPUT','วันที่ชั่ง/วัด ต้องไม่เป็นวันในอนาคต');
      if(p.weight!=null) s.Weight=+p.weight; if(p.height!=null) s.Height=+p.height; if(p.photo) s.Photo=p.photo;
      s.LastGrowthUpdate=on;
      // age at the time of MEASUREMENT, not at the time of typing — the chart is plotted against it
      M.growthRecords.push({Date:on,StudentID:s.StudentID,AgeMonth:ageMonths(s.DOB,on),Weight:s.Weight||0,Height:s.Height||0,
        // WHO took this measurement. Without it, "the teacher who recorded it may fix it" cannot be
        // asked, and the only options are "anybody" or "nobody".
        RecordedBy:String((p&&p.staffId)||''), RecordedAt:stampLocal()});
      return {ok:true,lastUpdate:s.LastGrowthUpdate,date:on}; },

    // ========== Group E: growth history vs standard band ==========
    growthHistory: p => { const s=studentById(p.studentId)||{}; const recs=growthRowsOf_(p.studentId);
      const std=GROWTH_STD; const ages=recs.map(r=>r.AgeMonth);
      const band=k=> ages.map(a=>{ const at=std?std.at(s.Gender,a,k):null; return {ageMonth:a,min:at?at.min:null,max:at?at.max:null}; });
      return {studentId:p.studentId,name:s.NameTH,nameEN:s.NameEN,gender:s.Gender,ageMonth:ageMonths(s.DOB),
        // `idx` is the handle a correction comes back with (see growthFind_) — the rows themselves
        // have no id, and Date+Student is not unique: น้องเบรฟ has three identical 2026-08-14 rows.
        // ...and WHO took each measurement, by nickname, resolved here (see staffNickOf_)
        records:recs.map((r,i)=>{ const by=r.RecordedBy?signedBy_(r.RecordedBy):null;
          return Object.assign({idx:i, byNick:by?by.nick:'', byLeft:!!(by&&by.left)},r); }),
        weightBand:band('weight'), heightBand:band('height')}; },

    /**
     * CORRECTING A MEASUREMENT — เพิ่ม / แก้ไข / ลบ.
     *
     * น้องเบรฟ has the same 10 kg · 76 cm recorded three times on 2026-08-14, and until now there was
     * no way to remove two of them: growth rows are only ever appended, and a chart a nurse reads was
     * stuck with whatever had been typed. Reported 2026-08-25.
     *
     * WHO. The teacher who recorded it (their own), a head teacher, or an admin. A row written before
     * RecordedBy existed belongs to nobody, so only a head teacher or an admin may touch it — a
     * teacher cannot claim an old measurement by being the one who opened the screen.
     *
     * WHICH ROW. There is no id on these rows and Date+StudentID is not unique, so the caller sends
     * the POSITION in the list growthHistory gave them, together with what they saw in it. If those
     * do not match any more — somebody else edited it first — the correction is refused instead of
     * landing on whatever is now in that slot. The wrong child's weight is not an acceptable failure.
     */
    editGrowth: p => { const f=growthFind_(p); growthCanEdit_(p, f.row);
      const s=studentById(f.row.StudentID)||{};
      if(p.date!=null){ const on=ymd(p.date); if(!on) fail('BAD_INPUT','วันที่ไม่ถูกต้อง');
        if(on>todayLocal()) fail('BAD_INPUT','วันที่ชั่ง/วัด ต้องไม่เป็นวันในอนาคต');
        f.row.Date=on; f.row.AgeMonth=ageMonths(s.DOB,on); }
      if(p.weight!=null){ const w=Number(p.weight); if(!isFinite(w)||w<=0) fail('BAD_INPUT','น้ำหนักต้องมากกว่า 0'); f.row.Weight=w; }
      if(p.height!=null){ const h=Number(p.height); if(!isFinite(h)||h<=0) fail('BAD_INPUT','ส่วนสูงต้องมากกว่า 0'); f.row.Height=h; }
      /* WHOEVER TOUCHED IT LAST OWNS IT. The school's rule (2026-08-25): a record keeps the name of
       * the person who left it until somebody corrects it, and then it carries theirs. Otherwise a
       * figure a head teacher fixed last week still reads as the work of a teacher who left in May,
       * and the person to ask about it is the wrong one. It also gives an ownerless legacy row an
       * owner the first time anybody corrects it. */
      if(p.staffId){ f.row.RecordedBy=String(p.staffId); f.row.RecordedAt=stampLocal(); }
      growthSyncLatest_(s);
      logAct('editGrowth',f.row.StudentID,ymd(f.row.Date)+' '+f.row.Weight+'kg '+f.row.Height+'cm',actorOf(p));
      return {ok:true, record:f.row}; },
    deleteGrowth: p => { const f=growthFind_(p); growthCanEdit_(p, f.row);
      const s=studentById(f.row.StudentID)||{};
      M.growthRecords.splice(M.growthRecords.indexOf(f.row),1);
      growthSyncLatest_(s);
      logAct('deleteGrowth',f.row.StudentID,'ลบบันทึก '+ymd(f.row.Date)+' '+f.row.Weight+'kg '+f.row.Height+'cm',actorOf(p));
      return {ok:true}; },

    /**
     * Everything one child's printable report card needs, in ONE round trip.
     *
     * The file itself is built on the reader's own device (see webapp/report_card.js) and never
     * touches a server — this holds a child's health and development data, so there is deliberately
     * no stored copy and no shareable link to leak. This handler only returns what the caller is
     * already allowed to see: a parent is scoped to their own children by applyIdentity_, and a
     * teacher to the classes they cover.
     *
     * Growth BANDS are not computed here: the reference tables (growth_standard.js) ship with the
     * app, not with the server engine, so the client derives them from these records.
     */
    studentReportCard: p => {
      const s=studentById(p.studentId); if(!s) fail('NOT_FOUND','ไม่พบนักเรียน');
      if(p.staffId){ const me=staffById(p.staffId)||{};
        const seeAll = me.PositionLevel==='Admin'||me.PositionLevel==='Leader'||me.Role==='Admin';
        const covered=coveredClasses_(me).map(c=>c.ClassName);
        if(!seeAll && covered.indexOf(String(s.Class||''))<0) fail('NO_ACCESS','ดูได้เฉพาะนักเรียนในชั้นที่ดูแล'); }

      const recs=(M.growthRecords||[]).filter(r=>String(r.StudentID)===String(p.studentId))
        .sort((a,b)=>Number(a.AgeMonth)-Number(b.AgeMonth))
        .map(r=>({ageMonth:Number(r.AgeMonth)||0, weight:Number(r.Weight)||0, height:Number(r.Height)||0, date:ymd(r.Date)}));

      const age=ageMonths(s.DOB);
      const band=(M.dspmCriteria||[]).filter(c=>Number(c.AgeFrom)<=age && age<=Number(c.AgeTo))
        .sort((a,b)=>Number(a.ItemNo)-Number(b.ItemNo));
      const latest=latestByItem(p.studentId);
      const items=band.map(c=>{ const a=latest[c.ItemNo];
        return {itemNo:c.ItemNo, skill:c.Skill, description:c.Description,
          result:a?a.Result:'', date:a?ymd(a.Date):''}; });
      // "assessed" is what has actually been judged — an item nobody has looked at yet is not a fail.
      const passed=items.filter(i=>i.result==='ผ่าน').length;
      const failed=items.filter(i=>i.result==='ไม่ผ่าน').length;
      const done=passed+failed;

      return {
        student:{ studentId:s.StudentID, nick:s.Nickname||'', nickEN:s.NicknameEN||'',
          name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', cls:s.Class||'', dob:ymd(s.DOB),
          gender:s.Gender||'', ageMonth:age, photo:s.Photo||'', allergy:s.Allergy||'' },
        growth: recs,
        dspm:{ ageLabel: band.length?band[0].AgeLabelTH:'', items,
          passed, failed, pending: items.length-done, total: items.length,
          coverage: items.length?Math.round(done/items.length*100):0,
          passRate: done?Math.round(passed/done*100):null },
        school:{ name: cfg.SchoolName||'Atom Nursery' },
        generatedAt: stampLocal()
      }; },

    /* ================= Phase 7a: food menu, per class, per month =========================
     * The kitchen plans by class (the babies do not eat what Nursery 3 eats), so the menu is stored
     * one row per class per DAY. A parent is shown ONLY their own child's class — they should not
     * have to work out which of five menus applies to them.
     */
    foodMenu: p => { const cls=String(p.className||''); const month=ym(p.month||todayLocal().slice(0,7));
      // ONE menu a day for the whole school (see menuRowsByDate_). A className is no longer WHICH
      // menu — it only says which meals that class eats, so the parent screen shows a Nursery 2
      // family lunch and not dinner. No class given = the planning screen, which shows every meal.
      const byDate=menuRowsByDate_(M, month);
      const rows=Object.keys(byDate).sort().map(d=>byDate[d]);
      return { className:cls, month, shared:true,
        slots: cls?mealSlotsFor_(cls):allMealSlots_(),
        days: rows.map(r=>({ date:ymd(r.Date), breakfast:r.Breakfast||'', snackAM:r.SnackAM||'',
          lunch:r.Lunch||'', dinner:r.Dinner||'', snackPM:r.SnackPM||'', note:r.Note||'',
          // a day still coming from an old per-class row, so the screen can say so
          legacyClass: String(r.Class)===MENU_ALL_?'':String(r.Class||'') })),
        updatedAt: rows.reduce((a,r)=>String(r.UpdatedAt||'')>a?String(r.UpdatedAt):a,'') }; },

    /** Parent view: resolve the child's class for them, so the menu is never the wrong one. */
    myFoodMenu: p => { const kids=visibleStudents(p);
      const kid = p.studentId ? kids.find(s=>s.StudentID===p.studentId) : kids[0];
      if(!kid) fail('NOT_FOUND','ไม่พบนักเรียน');
      const r=H.foodMenu({ className:kid.Class, month:p.month });
      r.studentId=kid.StudentID; r.nick=kid.Nickname||''; r.name=kid.NameTH||'';
      r.kids=kids.map(s=>({studentId:s.StudentID, nick:s.Nickname||'', name:s.NameTH||'', cls:s.Class}));
      return r; },

    /** A whole month for the WHOLE SCHOOL in one go (one round trip, one consistent picture). */
    saveFoodMenu: p => { const ap=staffById(p.staffId)||{};
      if(!canFoodMenu_(ap)) fail('NO_PERMISSION','ไม่มีสิทธิ์จัดการเมนูอาหาร');
      const month=ym(p.month||todayLocal().slice(0,7));
      M.foodMenus=M.foodMenus||[];
      const stamp=stampLocal();
      (p.days||[]).forEach(d=>{
        const date=ymd(d.date); if(!date || ym(date)!==month) return;      // never write outside the month being edited
        const blank=!(d.breakfast||d.snackAM||d.lunch||d.dinner||d.snackPM||d.note);
        // clearing a day means CLEARED: the old per-class rows go too, or the legacy fallback would
        // put yesterday's class menu straight back on a day somebody had just emptied
        if(blank){ for(let i=M.foodMenus.length-1;i>=0;i--){ if(ymd(M.foodMenus[i].Date)===date) M.foodMenus.splice(i,1); } return; }
        const i=M.foodMenus.findIndex(r=>String(r.Class)===MENU_ALL_ && ymd(r.Date)===date);
        const rec={ MenuID:'FM-'+MENU_ALL_+'-'+date, Class:MENU_ALL_, Date:date,
          Breakfast:d.breakfast||'', SnackAM:d.snackAM||'', Lunch:d.lunch||'', Dinner:d.dinner||'', SnackPM:d.snackPM||'',
          Note:d.note||'', UpdatedBy:p.staffId||'', UpdatedAt:stamp };
        if(i>=0) M.foodMenus[i]=Object.assign(M.foodMenus[i],rec); else M.foodMenus.push(rec);
      });
      logAct('saveFoodMenu',MENU_ALL_,month+' ('+(p.days||[]).length+' วัน)',actorOf(p));
      return H.foodMenu({month}); },

    /* ---- master food list (ของคาว / ของหวาน / ผลไม้ / อื่นๆ) ---------------------------------
     * This is what the teacher's daily journal picks from. It is deliberately NOT a fixed list: a
     * dish typed into the journal that is not here yet is added on submit, so the catalogue grows
     * from what the kitchen actually cooks instead of having to be complete on day one.
     * Every item carries both names — the app is bilingual and a parent reading in English should
     * not be shown Thai they cannot read.
     */
    foodItems: p => { p=p||{};
      const rows=(M.foodItems||[]).filter(i=>p.all?true:String(i.Active||'YES')!=='NO');
      const order={savoury:0,dessert:1,fruit:2,other:3};
      return rows.map(i=>({ itemId:i.ItemID, nameTH:i.NameTH||'', nameEN:i.NameEN||'',
          category:i.Category||'other', active:String(i.Active||'YES')!=='NO', photo:i.Photo||'' }))
        .sort((a,b)=>(order[a.category]-order[b.category])||String(a.nameTH).localeCompare(String(b.nameTH),'th')); },

    /**
     * JUST THE PICTURES, keyed by the name the journal actually stores.
     *
     * A journal records what a child ate as free TEXT ("ข้าวต้มไก่"), not as an item id — deliberately,
     * because a teacher may type a dish that is not in the master list yet. So the parent's screen
     * cannot look a photo up by id; it has to match on the name, and this is that lookup.
     *
     * A SEPARATE, TINY ACTION rather than part of foodItems, because the audience is different: this
     * is read by every parent on every journal, and foodItems carries categories, English names and
     * retired dishes that a parent screen has no use for. Only items that HAVE a photo are returned,
     * so a school that has uploaded none pays for an empty object.
     *
     * Both names are keys, so an English-language parent reading "Chicken rice porridge" gets the
     * same picture as the Thai one.
     */
    foodPhotos: () => { const out={};
      (M.foodItems||[]).forEach(i=>{ const u=String(i.Photo||'').trim(); if(!u) return;
        const th=String(i.NameTH||'').trim(), en=String(i.NameEN||'').trim();
        if(th) out[th]=u; if(en) out[en]=u; });
      return out; },

    /**
     * Add or edit one item. Teachers may ADD (that is the point); only admin may edit or retire.
     *
     * ...EXCEPT THE PHOTO, which follows canFoodMenu_ — the same flag that decides who may plan the
     * month's menu. The person who knows what a dish looks like is the one in the kitchen, and the
     * admin already delegates the menu to them; making them ask for a picture to be uploaded would
     * mean the pictures never get uploaded. Asked 2026-08-29.
     *
     * A photo is only WRITTEN when one was actually sent (`photo !== undefined`). Sending it always
     * would mean the edit dialog — which does not have to include the picture — silently cleared it
     * every time somebody fixed a spelling.
     */
    saveFoodItem: p => { const me=staffById(p.staffId)||{};
      const isAdmin = me.PositionLevel==='Admin'||me.Role==='Admin';
      const nameTH=String((p.item||{}).nameTH||'').trim();
      if(!nameTH) fail('BAD_INPUT','ใส่ชื่อเมนู (ภาษาไทย)');
      const cat=['savoury','dessert','fruit','other'].indexOf(String((p.item||{}).category))>=0?String(p.item.category):'other';
      const photo=(p.item||{}).photo;
      if(photo!==undefined && !canFoodMenu_(me)) fail('NO_PERMISSION','ไม่มีสิทธิ์แนบรูปอาหาร');
      M.foodItems=M.foodItems||[];
      if(p.item.itemId){
        const it=M.foodItems.find(x=>x.ItemID===p.item.itemId); if(!it)fail('NOT_FOUND','ไม่พบเมนู');
        /* A KITCHEN TEACHER MAY ATTACH A PICTURE WITHOUT BEING ABLE TO RENAME THE DISH. Editing the
         * master list is still the admin's — but refusing the whole call would have meant a teacher
         * with the menu flag could not add a photo to a dish that already exists, which is every
         * dish. So the photo is applied, and the rest of the edit is ignored for them. */
        if(!isAdmin){
          if(photo===undefined) fail('NO_PERMISSION','แก้ไขรายการหลักได้เฉพาะแอดมิน');
          it.Photo=String(photo||'');
          logAct('foodItemPhoto',it.ItemID,nameTH,actorOf(p)); return {itemId:it.ItemID, photoOnly:true}; }
        it.NameTH=nameTH; it.NameEN=String(p.item.nameEN||'').trim(); it.Category=cat;
        it.Active=p.item.active===false?'NO':'YES';
        if(photo!==undefined) it.Photo=String(photo||'');
        logAct('editFoodItem',it.ItemID,nameTH,actorOf(p)); return {itemId:it.ItemID}; }
      // adding the same dish twice is a data problem, not a new item — return the one that exists
      const dup=M.foodItems.find(x=>String(x.NameTH||'').trim()===nameTH);
      if(dup){ if(String(dup.Active||'YES')==='NO'){ dup.Active='YES'; }
        if(photo) dup.Photo=String(photo);   // a picture is new information even when the dish is not
        return {itemId:dup.ItemID, existed:true}; }
      const it={ ItemID:nextSeqId_(M.foodItems,'ItemID','FI',4), NameTH:nameTH,
        NameEN:String(p.item.nameEN||'').trim(), Category:cat, Active:'YES',
        Photo:String(photo||''),
        CreatedBy:p.staffId||'', CreatedAt:stampLocal() };
      M.foodItems.push(it); logAct('addFoodItem',it.ItemID,nameTH,actorOf(p));
      return {itemId:it.ItemID, existed:false}; },

    deleteFoodItem: p => { const me=staffById(p.staffId)||{};
      if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const it=(M.foodItems||[]).find(x=>x.ItemID===p.itemId); if(!it)fail('NOT_FOUND','ไม่พบเมนู');
      // retire rather than delete: journals already written refer to it by name
      it.Active='NO'; logAct('retireFoodItem',it.ItemID,it.NameTH,actorOf(p));
      return {itemId:it.ItemID, active:false}; },

    /** One-off seed of the school's own list, so nobody has to type 30 dishes to get started. */
    seedFoodItems: p => { const me=staffById(p.staffId)||{};
      if(!adminLike_(me)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      M.foodItems=M.foodItems||[];
      let added=0;
      (FOOD_SEED_||[]).forEach(row=>{
        if(M.foodItems.some(x=>String(x.NameTH||'').trim()===row[0])) return;
        M.foodItems.push({ ItemID:nextSeqId_(M.foodItems,'ItemID','FI',4), NameTH:row[0], NameEN:row[1],
          Category:row[2], Active:'YES', CreatedBy:p.staffId||'', CreatedAt:stampLocal() });
        added++; });
      logAct('seedFoodItems','-','เพิ่ม '+added+' รายการ',actorOf(p));
      return {added, total:M.foodItems.length}; },

    /**
     * Which meals a class records. The youngest stay for dinner; the older classes and Premium do
     * not, and showing them an empty dinner box every day is just noise.
     */
    /**
     * Which meals this class records — and what the kitchen planned for that day.
     *
     * The monthly menu already says what is being served; making a teacher type it again into every
     * child's journal is both wasted work and a way for the two to disagree. The planned dish comes
     * back as the DEFAULT: it fills an empty slot, and never overwrites something a teacher wrote.
     */
    mealSlots: p => {
      const cls=String(p.className||''), slots=mealSlotsFor_(cls);
      const out={ className:cls, slots, planned:{} };
      if(!slots.length || !p.date) return out;                 // the baby class records no meals
      const date=ymd(p.date);
      // ONE menu a day for the whole school; `slots` above is what decides which of it this class
      // actually eats, so a Nursery 2 journal never pre-fills a dinner nobody served them.
      const m=menuRowsByDate_(M, ym(date))[date];
      if(!m) return out;
      // SnackAM is the morning snack the school plans; the journal has one snack slot, so that is
      // the one it defaults from, falling back to the afternoon one when only that is planned.
      const byKey={ Breakfast:m.Breakfast, Lunch:m.Lunch, Dinner:m.Dinner, Snack:(m.SnackAM||m.SnackPM) };
      slots.forEach(s=>{ const v=String(byKey[s.key]||'').trim(); if(v) out.planned[s.key]=v; });
      return out; },

    /* ================= Phase 7b: satisfaction survey ====================================
     * Three shapes, because a school asks three different kinds of question:
     *   rating  — 1..5 faces ("how happy are you with…")
     *   vote    — pick one of the school's own options
     *   comment — free text only
     * Scope decides who is asked: everyone, one class, or one child's family.
     */
    surveys: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      return (M.surveys||[]).slice().sort((a,b)=>String(b.CreatedAt||'').localeCompare(String(a.CreatedAt||'')))
        .map(s=>Object.assign(surveyView_(s), { responses:(M.surveyResponses||[]).filter(r=>r.SurveyID===s.SurveyID).length })); },

    saveSurvey: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const d=p.survey||{}; if(!String(d.title||'').trim()) fail('BAD_INPUT','ใส่หัวข้อแบบสอบถาม');
      // One to five questions. A caller still sending the old single type/options is accepted and
      // turned into one question, so nothing that already works has to change.
      let raw = Array.isArray(d.questions) && d.questions.length ? d.questions
              : [{ text:d.title, type:d.type, options:d.options }];
      raw = raw.filter(q=>String((q&&q.text)||'').trim());
      if(!raw.length) fail('BAD_INPUT','ใส่คำถามอย่างน้อย 1 ข้อ');
      if(raw.length>SURVEY_MAX_Q) fail('BAD_INPUT','ใส่คำถามได้ไม่เกิน '+SURVEY_MAX_Q+' ข้อ');
      const questions = raw.map((q,i)=>{
        const ty=SURVEY_TYPES.indexOf(String(q.type))>=0?String(q.type):'rating';
        const opts=(Array.isArray(q.options)?q.options:[]).map(x=>String(x).trim()).filter(Boolean);
        if(ty==='vote' && !opts.length) fail('BAD_INPUT','ข้อ '+(i+1)+': ใส่ตัวเลือกอย่างน้อย 1 ข้อ');
        return { text:String(q.text).trim(), type:ty, options:opts };
      });
      M.surveys=M.surveys||[];
      const rec={ Title:String(d.title).trim(), Description:String(d.description||''),
        Questions:JSON.stringify(questions),
        // the first question is mirrored into the old columns so anything still reading them agrees
        Type:questions[0].type, Options:JSON.stringify(questions[0].options),
        Scope:['all','class','student'].indexOf(String(d.scope))>=0?String(d.scope):'all',
        Target:String(d.target||''), StartDate:ymd(d.startDate||todayLocal()), EndDate:ymd(d.endDate||''),
        Status:d.status==='CLOSED'?'CLOSED':'OPEN', Anonymous:d.anonymous?'YES':'' };
      if(d.surveyId){ const s=(M.surveys||[]).find(x=>x.SurveyID===d.surveyId); if(!s)fail('NOT_FOUND','ไม่พบแบบสอบถาม');
        Object.assign(s,rec); logAct('editSurvey',s.SurveyID,s.Title,actorOf(p)); return surveyView_(s); }
      const s=Object.assign({ SurveyID:nextSeqId_(M.surveys,'SurveyID','SV',3), CreatedBy:p.staffId||'', CreatedAt:stampLocal() },rec);
      M.surveys.push(s); logAct('addSurvey',s.SurveyID,s.Title,actorOf(p)); return surveyView_(s); },

    setSurveyStatus: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=(M.surveys||[]).find(x=>x.SurveyID===p.surveyId); if(!s)fail('NOT_FOUND','ไม่พบแบบสอบถาม');
      s.Status = p.reopen ? 'OPEN' : 'CLOSED';
      logAct('setSurveyStatus',s.SurveyID,s.Status,actorOf(p)); return surveyView_(s); },

    // Deleting a survey deletes the answers people gave it — say how many, and log it.
    deleteSurvey: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const i=(M.surveys||[]).findIndex(x=>x.SurveyID===p.surveyId); if(i<0)fail('NOT_FOUND','ไม่พบแบบสอบถาม');
      const s=M.surveys[i];
      const kept=(M.surveyResponses||[]).filter(r=>r.SurveyID!==p.surveyId);
      const removed=(M.surveyResponses||[]).length-kept.length;
      M.surveyResponses=kept; M.surveys.splice(i,1);
      logAct('deleteSurvey',p.surveyId,s.Title+' (ลบคำตอบ '+removed+')',actorOf(p));
      return {ok:true, removedResponses:removed}; },

    /** What THIS family is being asked right now, with anything they already answered. */
    openSurveys: p => { const kids=visibleStudents(p); const today=todayLocal();
      const mine=(M.surveys||[]).filter(s=>{
        if(String(s.Status)!=='OPEN') return false;
        if(s.StartDate && ymd(s.StartDate)>today) return false;
        if(s.EndDate && ymd(s.EndDate)<today) return false;
        if(s.Scope==='class') return kids.some(k=>String(k.Class)===String(s.Target));
        if(s.Scope==='student') return kids.some(k=>k.StudentID===String(s.Target));
        return true; });
      return mine.map(s=>{
        const answered=(M.surveyResponses||[]).filter(r=>r.SurveyID===s.SurveyID &&
          (p.parentId ? r.ParentID===p.parentId : kids.some(k=>k.StudentID===r.StudentID)));
        return Object.assign(surveyView_(s), { answered:answered.length>0,
          myAnswers: answered.length?surveyAnswers_(answered[0]):null,
          // kept for anything still reading a single answer
          myAnswer: answered.length?surveyAnswers_(answered[0])[0]:null }); }); },

    /** One answer per family per survey — re-submitting EDITS it rather than stuffing the ballot. */
    submitSurvey: p => { const s=(M.surveys||[]).find(x=>x.SurveyID===p.surveyId);
      if(!s) fail('NOT_FOUND','ไม่พบแบบสอบถาม');
      if(String(s.Status)!=='OPEN') fail('CLOSED','แบบสอบถามนี้ปิดรับคำตอบแล้ว');
      const kids=visibleStudents(p); const sid=p.studentId||(kids[0]&&kids[0].StudentID)||'';
      if(kids.length && !kids.some(k=>k.StudentID===sid)) fail('NO_ACCESS','ไม่มีสิทธิ์ตอบแทนนักเรียนคนนี้');
      // Answers arrive as an array aligned to the questions. A caller sending the old single
      // rating/choice/comment is treated as answering question 1.
      const qs=surveyQuestions_(s);
      const given=Array.isArray(p.answers)&&p.answers.length ? p.answers
                : [{rating:p.rating, choice:p.choice, comment:p.comment}];
      const answers=qs.map((q,i)=>{
        const a=given[i]||{};
        const rating=Math.max(0,Math.min(5,Math.round(Number(a.rating)||0)));
        const choice=String(a.choice||'').trim(), comment=String(a.comment||'').slice(0,1000);
        const where='ข้อ '+(i+1)+': ';
        if(q.type==='rating' && !rating) fail('BAD_INPUT',(qs.length>1?where:'')+'เลือกระดับความพึงพอใจ');
        if(q.type==='vote' && !choice) fail('BAD_INPUT',(qs.length>1?where:'')+'เลือกคำตอบ');
        if(q.type==='comment' && !comment.trim()) fail('BAD_INPUT',(qs.length>1?where:'')+'กรุณาเขียนความคิดเห็น');
        return {rating, choice, comment};
      });
      M.surveyResponses=M.surveyResponses||[];
      const mine=M.surveyResponses.find(r=>r.SurveyID===p.surveyId &&
        (p.parentId ? r.ParentID===p.parentId : r.StudentID===sid));
      const rec={ SurveyID:p.surveyId, StudentID:sid, ParentID:p.parentId||'',
        Answers:JSON.stringify(answers),
        // question 1 mirrored into the old columns, so the sheet stays readable at a glance
        Rating:answers[0].rating, Choice:answers[0].choice, Comment:answers[0].comment, SubmittedAt:stampLocal() };
      if(mine){ Object.assign(mine,rec); return {ok:true, updated:true}; }
      M.surveyResponses.push(Object.assign({ResponseID:nextSeqId_(M.surveyResponses,'ResponseID','SR',4)},rec));
      return {ok:true, updated:false}; },

    surveyResults: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const s=(M.surveys||[]).find(x=>x.SurveyID===p.surveyId); if(!s)fail('NOT_FOUND','ไม่พบแบบสอบถาม');
      const rs=(M.surveyResponses||[]).filter(r=>r.SurveyID===p.surveyId);
      const qs=surveyQuestions_(s);
      const anon=String(s.Anonymous||'')==='YES';
      // an anonymous survey must not hand back who said what — that is the promise made to parents
      const whoOf=r=> anon ? '' : ((studentById(r.StudentID)||{}).Nickname || '');

      const perQ=qs.map((q,i)=>{
        const dist=[0,0,0,0,0]; let sum=0, rated=0;
        const tally={}; q.options.forEach(o=>tally[o]=0);
        const comments=[];
        rs.forEach(r=>{ const a=surveyAnswers_(r)[i]; if(!a) return;
          if(a.rating>=1&&a.rating<=5){ dist[a.rating-1]++; sum+=a.rating; rated++; }
          if(a.choice) tally[a.choice]=(tally[a.choice]||0)+1;
          if(String(a.comment||'').trim()) comments.push({comment:a.comment, rating:a.rating, at:r.SubmittedAt, who:whoOf(r)});
        });
        return { id:q.id, text:q.text, type:q.type, options:q.options,
          dist, tally, rated, average: rated?Math.round(sum/rated*10)/10:null, comments };
      });

      // survey-level headline: every rating answer across every question
      let sum=0, rated=0;
      perQ.forEach(q=>{ q.dist.forEach((n,i)=>{ sum+=n*(i+1); rated+=n; }); });
      return Object.assign(surveyView_(s), {
        responses:rs.length, rated, average: rated?Math.round(sum/rated*10)/10:null,
        perQuestion: perQ,
        // question 1, so the older single-question view keeps working unchanged
        dist: perQ[0]?perQ[0].dist:[0,0,0,0,0], tally: perQ[0]?perQ[0].tally:{},
        comments: perQ.reduce((a,q)=>a.concat(q.comments),[]) }); },

    /** Monthly rollup across every survey — what the school reads at the end of a month. */
    surveySummary: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap)) fail('NO_PERMISSION','เฉพาะแอดมิน');
      const month=ym(p.month||todayLocal().slice(0,7));
      const rs=(M.surveyResponses||[]).filter(r=>ym(r.SubmittedAt)===month);
      const byS={}; rs.forEach(r=>{ (byS[r.SurveyID]=byS[r.SurveyID]||[]).push(r); });
      // average over EVERY rating answer, not just question 1 — otherwise four of five questions
      // would be silently left out of the school's monthly number
      const ratings=r=>surveyAnswers_(r).map(a=>Number(a.rating)||0).filter(v=>v>=1&&v<=5);
      let sum=0, rated=0;
      rs.forEach(r=>ratings(r).forEach(v=>{ sum+=v; rated++; }));
      return { month, responses:rs.length, rated, average: rated?Math.round(sum/rated*10)/10:null,
        surveys: Object.keys(byS).map(id=>{ const s=(M.surveys||[]).find(x=>x.SurveyID===id)||{};
          const g=byS[id]; let ss=0, sn=0;
          g.forEach(r=>ratings(r).forEach(v=>{ ss+=v; sn++; }));
          return { surveyId:id, title:s.Title||id, type:s.Type||'', responses:g.length,
            questionCount: s.SurveyID?surveyQuestions_(s).length:1,
            average: sn?Math.round(ss/sn*10)/10:null }; })
          .sort((a,b)=>b.responses-a.responses) }; },

    // ========== Group D: staff/parent CRUD, groups, holidays, move, import/export ==========
    listStaffGroups: () => M.staffGroups,
    setStaffGroupHours: p => { const g=M.staffGroups.find(x=>x.GroupName===p.group); if(!g)fail('NOT_FOUND','ไม่พบกลุ่ม'); if(p.checkIn)g.CheckInTime=p.checkIn; if(p.checkOut)g.CheckOutTime=p.checkOut; return g; },
    addStaffGroup: p => { if(!p.name)fail('MISSING','ใส่ชื่อกลุ่ม'); if(M.staffGroups.find(g=>g.GroupName===p.name))fail('DUP','มีกลุ่มนี้แล้ว'); M.staffGroups.push({GroupName:p.name,GroupNameEN:p.nameEN||p.name,CheckInTime:p.checkIn||'08:00',CheckOutTime:p.checkOut||'17:00'}); return {ok:true}; },
    deleteStaffGroup: p => { const i=M.staffGroups.findIndex(g=>g.GroupName===p.name); if(i<0)fail('NOT_FOUND','ไม่พบกลุ่ม'); M.staffGroups.splice(i,1); return {ok:true}; },

    // editable PDPA capability matrix
    permMatrix: () => M.permMatrix,
    setPerm: p => { if(!M.permMatrix[p.role])M.permMatrix[p.role]={}; M.permMatrix[p.role][p.cap]=!!p.value; return M.permMatrix[p.role]; },
    saveStaff: p => { const d=Object.assign({},p.data||{});
      { const bad=atomStaffWorkPatch_(d); if(bad) fail('BAD_INPUT',bad); }
      if(d.Email!==undefined) d.Email=engEmail_(M.staff, d.Email, 'StaffID', p.staffId);
      if(p.staffId){ const s=staffById(p.staffId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน'); Object.assign(s,d); return s; }
      const id=nextSeqId_(M.staff,'StaffID','STF',2); const rec=Object.assign({StaffID:id,Role:'Teacher',Status:'ACTIVE'},d); M.staff.push(rec); return rec; },
    deleteStaff: p => { const i=M.staff.findIndex(s=>s.StaffID===p.staffId); if(i<0)fail('NOT_FOUND','ไม่พบพนักงาน'); M.staff.splice(i,1); return {ok:true}; },
    /* Google sign-in is a GAS-only route (src/Auth.gs shadows these). Verifying an ID token means a
     * call to Google, which the mock has no business making, so mock mode answers "not configured"
     * and the button is simply never drawn — the same answer a school that has not set up an OAuth
     * client gets. Present rather than missing so the action exists and its shape is fixed. */
    googleLoginReady: () => ({ ready:false, clientId:'' }),
    googleExchange: () => fail('GOOGLE_NOT_CONFIGURED','โหมดทดลองไม่รองรับการเข้าสู่ระบบด้วย Google'),
    googleLink: () => fail('GOOGLE_NOT_CONFIGURED','โหมดทดลองไม่รองรับการผูกบัญชี Google'),
    /* Sessions are a GAS-only idea too — the mock issues no tokens, so there is nothing to revoke.
     * Present rather than missing so the button on the profile screen answers instead of failing
     * with UNKNOWN_ACTION, and so the reply's shape is pinned in one place. `token` is deliberately
     * absent: there is no replacement to store, and __atomSetSession ignores a missing one. */
    signOutEverywhere: () => ({ ok:true, self:true, devices:1 }),
    listParents: () => M.parents,
    /**
     * 👨‍👩‍👧 THE FAMILIES OF THE CHILDREN THIS HEAD TEACHER LOOKS AFTER — read-only, contact level.
     *
     * Asked 2026-10-15: "หัวหน้าครูสามารถดูข้อมูลผู้ปกครองได้เพิ่มเติมเหมือน Admin แต่ดูได้อย่างเดียว".
     *
     * 🔴 THE REASON THIS IS A NEW HANDLER RATHER THAN A PERMISSION ON listParents. That one returns
     * M.parents whole — NationalID, Address, Email and the LINE user id for every family in the
     * school — and it had no gate at all until today, so a parent's own session could have asked
     * for it. Widening it to head teachers would have been widening exactly the wrong thing.
     *
     * TWO LIMITS, both decided by the school on 2026-10-15 and both enforced HERE, on the server,
     * because a limit the client applies is a limit anybody can skip:
     *
     *   WHO   — only families with a child in a class this person covers (coveredClasses_). A head
     *           teacher who covers everything sees everything, which is the same rule every other
     *           screen already uses, not a special case for them.
     *   WHAT  — contact level: who they are, how to reach them, whose parent they are. NOT the
     *           national ID, NOT the home address, NOT the email, NOT the LINE user id.
     *
     * 🔴 WHY NOT "THE SAME AS THE ADMIN". The student record screen tells a teacher, in writing,
     * that "เลขบัตรประชาชน ที่อยู่ และข้อมูลการชำระเงินของครอบครัว อยู่ในสิทธิ์ของแอดมิน" — and a
     * head teacher is a teacher. Handing them the national ID would make the app say two
     * contradictory things about the same data on two screens, which is how a school stops
     * believing either of them. The one field that IS about the ID says only `hasNationalID`:
     * whether the record is complete is a thing a head teacher may usefully chase; the digits are
     * not a thing they need.
     */
    leaderParents: p => { const me=staffById(p.staffId)||{};
      if(!me.StaffID) fail('NO_PERMISSION','เฉพาะคุณครูหรือแอดมิน');
      const lvl=String(me.PositionLevel||''), role=String(me.Role||'');
      // the head teacher's screen, and the admin's own — a plain class teacher is not given it
      if(!(lvl==='Leader'||lvl==='Admin'||role==='Admin')) fail('NO_PERMISSION','เฉพาะหัวหน้าครูหรือแอดมิน');
      const cov={}; (coveredClasses_(me)||[]).forEach(c=>{ cov[c.ClassName]=1; });
      /* 🔴 ASKED OF parentStudentIds_, NOT RE-DERIVED HERE (fixed 2026-10-19).
       *
       * The first version of this walked USER_LINKS looking at `l.ParentID` — a column USER_LINKS
       * DOES NOT HAVE. The filter therefore matched nothing and the screen fell back to the legacy
       * pointer alone, so a head teacher saw only some of the families in her own classes and had
       * no way to tell which ones were missing.
       *
       * It is the same mistake parentLinkCounts made in its own way, which is the argument for one
       * resolver: every place that re-derives "who is attached to whom" gets a different subset of
       * the four routes, and all of them look right until somebody checks a specific family. */
      const mineOf={};
      M.parents.forEach(pa=>{ const r=parentStudentIds_(pa);
        const ks=r.all.filter(s=>cov[s.Class] && !INACTIVE[s.Status] && !studentEnded_(s));
        if(ks.length) mineOf[pa.ParentID]=ks; });
      const out=[];
      M.parents.forEach(pa=>{
        const children=mineOf[pa.ParentID]||[];
        if(!children.length) return;
        out.push({ parentId:pa.ParentID,
          name:pa.NameTH||pa.Name||'', nameEN:pa.NameEN||'',
          nick:pa.Nickname||'', nickEN:pa.NicknameEN||'', title:pa.Title||'',
          relationship:pa.Relationship||'', phone:pa.Phone||'',
          occupation:pa.Occupation||'', workplace:pa.Workplace||'', officePhone:pa.OfficePhone||'',
          photo:pa.Photo||pa.LinePictureUrl||'',
          /* WHETHER they can be reached in the app at all — the question a head teacher actually
           * has ("did this family get the message?"). The LINE user id itself stays on the server. */
          linked: !!String(pa.LineUID||'').trim(),
          // ...and whether the record is complete, without handing over the digits
          hasNationalID: !!String(pa.NationalID||'').trim(),
          children: children.map(s=>({ studentId:s.StudentID, nick:s.Nickname||s.NicknameEN||'',
            name:s.NameTH||s.Name||'', cls:s.Class||'' })) });
      });
      out.sort((a,b)=>String(a.children[0]&&a.children[0].cls).localeCompare(String(b.children[0]&&b.children[0].cls))
        || String(a.name).localeCompare(String(b.name),'th'));
      return { parents: out, classes: Object.keys(cov).sort(), total: out.length,
        /* said in the payload, so the SCREEN can tell the head teacher what it is not showing
         * rather than leaving them to wonder whether the record is thin or their view is */
        scope:'contact' }; },
    // family profile for the "My info" screen: ALL parents linked to the caller's children (co-parents
    // included) + the children themselves. Identity (uid/parentId) is injected server-side.
    familyProfile: p => { const kids=visibleStudents(p); const kidIds=kids.map(s=>s.StudentID); const seen={}; const parents=[];
      M.parents.forEach(pa=>{ if((kidIds.indexOf(pa.StudentID)>=0 || pa.ParentID===p.parentId) && !seen[pa.ParentID]){ seen[pa.ParentID]=1;
        // Photo = an uploaded picture (wins); LinePictureUrl = their current LINE profile picture (fallback)
        parents.push({ ParentID:pa.ParentID, NameTH:pa.NameTH||pa.Name, NameEN:pa.NameEN, Nickname:pa.Nickname, NicknameEN:pa.NicknameEN, Title:pa.Title, NationalID:pa.NationalID, Relationship:pa.Relationship, Phone:pa.Phone, Occupation:pa.Occupation, Workplace:pa.Workplace, OfficePhone:pa.OfficePhone, Address:pa.Address, Email:pa.Email,
          /* WHETHER it is linked, never the id itself. GoogleSub is a stable identifier for a person
           * across every site they use it on; the screen only needs a tick. */
          GoogleLinked: !!pa.GoogleSub, Photo:pa.Photo, LinePictureUrl:pa.LinePictureUrl, StudentID:pa.StudentID, isMe: pa.ParentID===p.parentId }); } });
      return { parents, myParentId:p.parentId, students: kids.map(s=>({ StudentID:s.StudentID, NameTH:s.NameTH, NameEN:s.NameEN, Nickname:s.Nickname, NicknameEN:s.NicknameEN, Class:s.Class, DOB:s.DOB, Plan:s.Plan, NationalID:s.NationalID, Gender:s.Gender, BloodType:s.BloodType, RH:s.RH, Allergy:s.Allergy, MedicalHistory:s.MedicalHistory, EmergencyContact:s.EmergencyContact, Address:s.Address, Race:s.Race, Nationality:s.Nationality, Religion:s.Religion, Photo:s.Photo, PrivateInsurance:atomPrivateIns_(s.PrivateInsurance) })) }; },
    // edit a parent that is either the caller or a co-parent of the caller's child (server validates); whitelisted.
    saveFamilyParent: p => { const kids=visibleStudents(p); const kidIds=kids.map(s=>s.StudentID); const tid=p.targetParentId||p.parentId;
      const pa=M.parents.find(x=>x.ParentID===tid); if(!pa)fail('NOT_FOUND','ไม่พบผู้ปกครอง');
      if(!(pa.ParentID===p.parentId || kidIds.indexOf(pa.StudentID)>=0))fail('NO_ACCESS','ไม่มีสิทธิ์แก้ไขผู้ปกครองนี้');
      // Photo: '' clears the upload -> the display falls back to their LINE profile picture
      const d=p.data||{};
      // checked BEFORE anything is written, so a refused email leaves the row exactly as it was
      const em = d.Email!==undefined ? engEmail_(M.parents, d.Email, 'ParentID', tid) : undefined;
      ['NameTH','NameEN','Nickname','NicknameEN','Title','Relationship','Phone','Occupation','Workplace','OfficePhone','Address','Photo'].forEach(k=>{ if(d[k]!==undefined) pa[k]=d[k]; });
      if(em!==undefined) pa.Email=em; return {ok:true, parentId:tid}; },
    // parent edits their own child's safe fields (studentId ownership is enforced by applyIdentity_ on GAS).
    saveStudentSelf: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      /* 'RH' left this whitelist on 2026-09-12 when the school dropped Rh from the blood field.
       * Taking it OUT of the writable set is the point: the column and every value already in it
       * stay exactly as they are, and nothing in the app can change or blank them from now on. */
      const d=p.data||{}; ['Nickname','NicknameEN','BloodType','Allergy','MedicalHistory','EmergencyContact','Address','Race','Nationality','Religion','Photo'].forEach(k=>{ if(d[k]!==undefined) s[k]=d[k]; });
      /* 🛡️ the family's own insurance — theirs to keep up to date. A TEACHER reaches this handler too
       * (for their own class) and is not given this one field: they read it, they do not rewrite it. */
      if(d.PrivateInsurance!==undefined && !p.staffId) s.PrivateInsurance=privateInsOrFail_(d.PrivateInsurance, p.parentId||'parent');
      return {ok:true, studentId:p.studentId}; },
    saveParent: p => { const d=Object.assign({},p.data||{});
      if(d.Email!==undefined) d.Email=engEmail_(M.parents, d.Email, 'ParentID', p.parentId);
      if(p.parentId){ const pa=M.parents.find(x=>x.ParentID===p.parentId); if(!pa)fail('NOT_FOUND','ไม่พบผู้ปกครอง'); Object.assign(pa,d); return pa; }
      const id=nextSeqId_(M.parents,'ParentID','PAR',3); const rec=Object.assign({ParentID:id},d); M.parents.push(rec); return rec; },
    deleteParent: p => { const i=M.parents.findIndex(x=>x.ParentID===p.parentId); if(i<0)fail('NOT_FOUND','ไม่พบผู้ปกครอง'); M.parents.splice(i,1); return {ok:true}; },
    saveStudent: p => { const d=Object.assign({},p.data||{}); const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      if(d.PrivateInsurance!==undefined) d.PrivateInsurance=privateInsOrFail_(d.PrivateInsurance, p.adminId||p.staffId||'admin');
      Object.assign(s,d); return s; },

    holidays: () => M.holidays.slice().sort((a,b)=>a.Date.localeCompare(b.Date)),
    // blank times = the whole day. cfgTime_ turns anything unreadable into blank rather than into
    // midnight, which would leave the afternoon quietly open.
    addHoliday: p => { M.holidays.push({Date:p.date,NameTH:p.nameTH||p.nameEN||'',NameEN:p.nameEN||p.nameTH||'',Recurring:!!p.recurring,
      StartTime:cfgTime_(p.startTime,''),EndTime:cfgTime_(p.endTime,'')}); return {ok:true}; },
    /* what a year still lacks, and adding it — admin only (Code.gs), like the three around it */
    holidayYearPlan: p => { const y=String((p&&p.year)||''); if(!/^20\d{2}$/.test(y)) fail('BAD_INPUT','ระบุปีไม่ถูกต้อง');
      return { year:y, items:holidayYearPlan_(y) }; },
    // `dates` = the ones ticked (all when absent); `from` = nothing before this day (the yearly run in src/Holidays.gs)
    addHolidayYear: p => { const y=String((p&&p.year)||''); if(!/^20\d{2}$/.test(y)) fail('BAD_INPUT','ระบุปีไม่ถูกต้อง');
      const want=Array.isArray(p.dates)?p.dates.map(String):null, from=ymd(p.from||'');
      const add=holidayYearPlan_(y).filter(x=>(!want||want.indexOf(x.date)>=0)&&(!from||x.date>=from));
      add.forEach(x=>M.holidays.push({Date:x.date,NameTH:x.nameTH,NameEN:x.nameEN,Recurring:x.recurring,StartTime:x.startTime,EndTime:x.endTime}));
      const today=todayLocal();
      return { ok:true, added:add.length, dates:add.map(x=>x.date), date:add.some(x=>x.date===today)?today:'' }; },
    removeHoliday: p => { const i=M.holidays.findIndex(h=>h.Date===p.date&&(h.NameTH===p.nameTH||!p.nameTH)); if(i>=0)M.holidays.splice(i,1); return {ok:true}; },
    /**
     * Correct a holiday IN PLACE. A wrong date or a wrong half-day window used to mean delete-then-
     * add: two writes, and if the second one failed the school was left with no holiday at all —
     * on a day the check-in guard had already been told to close.
     *
     * `date`+`nameTH` identify the row as they do for removeHoliday; anything else given is the new
     * value, and anything omitted is left alone. Blank times mean the whole day, exactly as they do
     * on the way in — passing '' is how you turn a half day back into a full one.
     */
    editHoliday: p => { const from=ymd(p.date||''), name=String(p.nameTH==null?'':p.nameTH);
      const h=M.holidays.find(x=>ymd(x.Date)===from&&(String(x.NameTH||'')===name||!name));
      if(!h) fail('NOT_FOUND','ไม่พบวันหยุดที่ต้องการแก้ไข');
      const to=ymd(p.newDate||'')||from;
      if(to!==from && M.holidays.some(x=>x!==h&&ymd(x.Date)===to)) fail('DUPLICATE','มีวันหยุดของวันนี้อยู่แล้ว');
      const s=cfgTime_(p.startTime,''), e=cfgTime_(p.endTime,'');
      if(s&&e&&e<s) fail('BAD_INPUT','เวลาสิ้นสุดอยู่ก่อนเวลาเริ่ม');
      h.Date=to;
      if(p.newNameTH!=null||p.newNameEN!=null){
        const th=String(p.newNameTH!=null?p.newNameTH:(h.NameTH||'')), en=String(p.newNameEN!=null?p.newNameEN:(h.NameEN||''));
        h.NameTH=th||en; h.NameEN=en||th; }
      if(p.recurring!=null) h.Recurring=!!p.recurring;
      if(p.startTime!=null) h.StartTime=s;
      if(p.endTime!=null) h.EndTime=e;
      return {ok:true, date:h.Date, nameTH:h.NameTH, startTime:h.StartTime||'', endTime:h.EndTime||''}; },

    // ---- vaccines ----
    // A vaccine record holds MULTIPLE dose dates per (StudentID, Key) — some vaccines need several shots.
    // Stored as `Dates` (array). Old records had a single `Date`; vacDates_ normalizes both shapes.
    vaccineSchedule: () => M.vaccineSchedule,
    studentVaccines: p => M.vaccineRecords.filter(v=>v.StudentID===p.studentId)
      .map(v=>({ StudentID:v.StudentID, Key:v.Key, VaccineName:v.VaccineName||'', Dates:vacDates_(v) })),
    // batch save (the "Save" button): replace ALL of this student's vaccine rows in place.
    // Other students' rows are preserved, so persist never truncates the collection.
    saveVaccines: p => { const sid=p.studentId;
      M.vaccineRecords = M.vaccineRecords.filter(x=>x.StudentID!==sid);
      (p.records||[]).forEach(rec=>{ const dates=(rec.dates||[]).map(d=>String(d||'').trim()).filter(Boolean);
        if(dates.length) M.vaccineRecords.push({ StudentID:sid, Key:rec.key, VaccineName:rec.name||'', Dates:dates }); });
      return { ok:true, count:M.vaccineRecords.filter(x=>x.StudentID===sid).length }; },
    // legacy single-dose helpers (kept for back-compat; UI now uses saveVaccines)
    setVaccine: p => { let v=M.vaccineRecords.find(x=>x.StudentID===p.studentId&&x.Key===p.key);
      if(!v){ v={StudentID:p.studentId,Key:p.key}; M.vaccineRecords.push(v); }
      const d=p.date||todayLocal(); v.Dates=[d]; v.Date=d; return v; },
    removeVaccine: p => { const i=M.vaccineRecords.findIndex(x=>x.StudentID===p.studentId&&x.Key===p.key); if(i>=0)M.vaccineRecords.splice(i,1); return {ok:true}; },

    // ---- absence tracking + rate rule ----
    // students with total absence (leave+no-show) >= minDays, with follow-up note/status
    // absence follow-up. Real sources: ABSENCE_LOG (no-shows) ∪ studentLeaves (parent/teacher-filed
    // leave/absence). Distinct dates per student → count; group 2–5 vs >5; if the child later checked
    // IN after the last absence, annotate the return date ("มาวันที่ …"). >5 days is flagged strongly.
    /* WHICH CHILDREN, and WHO IS BEING ASKED.
     *
     * `staffId` scopes the answer to the classes that teacher actually covers (coveredClasses_ —
     * the same scope as their class list, their journals and their injury reports). A head teacher
     * (Department='*'), a Leader and an Admin get the whole school, as they do everywhere else.
     *
     * Asked 2026-09-12: a teacher had no way to know WHO needed chasing. Handing them thirty names
     * from six rooms would not have fixed that — it would have made the list something to scroll
     * past. Omitting staffId still returns the whole school, which is what the admin report and the
     * daily digest ask for, so nothing that worked before changes. */
    absenceReport: p => { const min=p.minDays||2;
      const byStu={};
      const add=(sid,date,reason)=>{ if(!sid)return; const d=ymd(date); if(!d)return; const b=byStu[sid]=byStu[sid]||{dates:{},reasons:{}}; b.dates[d]=1; if(reason)(b.reasons[d]=b.reasons[d]||{})[String(reason)]=1; };
      (M.absenceLog||[]).forEach(a=>add(a.StudentID,a.Date,a.Reason));
      (M.studentLeaves||[]).forEach(l=>add(l.StudentID,l.Date,l.Reason||stdLvTH_(l.Type)));
      const lastIn=sid=>{ const ins=(M.studentCheckins||[]).filter(c=>c.StudentID===sid&&c.InTime).map(c=>ymd(c.Date)).sort(); return ins.length?ins[ins.length-1]:''; };
      const me=p.staffId?staffById(p.staffId):null;
      const whole=!me || adminLike_(me) || me.PositionLevel==='Leader' || headTeacher_(me);
      const mine=whole?null:(coveredClasses_(me)||[]).map(c=>c.ClassName);
      const logs=M.absenceFollowupLogs||[];
      /* 🔴 ONLY THE CURRENT RUN OF ABSENCE (ผอ. 2026-11-15). This counted every day away since the
       * school started using the app, so a child who was ill for three days in August was still on
       * the list in November and the number only ever grew. Now: the days away AFTER the child's
       * last check-in at school, up to today. A child who comes back drops off the list; if they are
       * away again, the count starts again from the new absence. A leave filed for next week is not
       * an absence yet. The follow-up status belongs to the run it was written for — one set before
       * this run began is not shown as this run's status (the trail keeps every entry).
       * ratedChildCount (the teacher's pay) has its own monthly count and is not touched. */
      const today=todayLocal();
      return activeStudents().filter(s=>whole || mine.indexOf(s.Class)>=0)
        .map(s=>{ const b=byStu[s.StudentID]||{dates:{},reasons:{}}; const li=lastIn(s.StudentID);
          const dates=Object.keys(b.dates).filter(d=>d<=today && (!li || d>li)).sort(); const count=dates.length;
          const fu0=M.absenceFollowups.find(f=>f.StudentID===s.StudentID)||{};
          const fu=(dates[0] && ymd(fu0.Date) && ymd(fu0.Date)<dates[0]) ? {} : fu0;
          const lastAbs=dates[dates.length-1]||''; const returned='';
          // the trail for THIS child, newest first — who chased them, when, and what was attached.
          // `_i` breaks a tie: two follow-ups in the same MINUTE are not unusual (a note, then the
          // certificate that arrived with it), and Date+Time alone leaves their order to chance.
          // The sheet is append-only, so a later row is the later conversation.
          const tr=logs.map((l,i)=>({l,i})).filter(x=>String(x.l.StudentID)===String(s.StudentID))
            .sort((a,b2)=>String(b2.l.Date+(b2.l.Time||'')).localeCompare(String(a.l.Date+(a.l.Time||''))) || (b2.i-a.i))
            .map(x=>x.l);
          const trCur=tr.filter(l=>!dates[0] || ymd(l.Date)>=dates[0]);   // this run's follow-ups; the trail keeps them all
          return {studentId:s.StudentID,name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,class:s.Class,count,
            group:(count>5?'over5':'range'), firstDate:dates[0]||'', lastDate:lastAbs, returnedDate:returned,
            reasons:Object.keys(dates.reduce((o,d)=>Object.assign(o,b.reasons[d]||{}),{})).join(', '),
            note:fu.Note||'',status:fu.Status||'',followDate:fu.Date||'',
            // the LAST person who did something about this child, and how many times anyone has
            followBy:(trCur[0]&&(trCur[0].ByName||trCur[0].ByStaffID))||'', followCount:trCur.length,
            docs:trCur.filter(l=>l.Photo).length,
            trail:tr.map(l=>({date:ymd(l.Date),time:l.Time||'',by:l.ByName||l.ByStaffID||'',
                              status:l.Status||'',note:l.Note||'',photo:l.Photo||''}))}; })
        .filter(x=>x.count>=min).sort((a,b)=>b.count-a.count); },
    /**
     * JUST THE NUMBERS, for the red circle on the teacher's นักเรียน tab.
     *
     * absenceReport is the whole roster with every child's absence trail on it; a badge cannot cost
     * that. This walks the same two sources and counts, scoped the same way, so the badge and the
     * screen it points at can never disagree — which is the only thing worse than no badge.
     *
     * `watch` is what the circle shows: children away 2+ days whose follow-up is not settled. A
     * child already marked ติดตามแล้ว / ลายาว / ออกกลางคัน is not outstanding work, and a badge that
     * keeps counting finished jobs is a badge people learn to ignore.
     */
    absenceWatchCount: p => {
      const rows=H.absenceReport({minDays:2, staffId:(p&&p.staffId)||''});
      const DONE={'ติดตามแล้ว':1,'ลายาว':1,'ออกกลางคัน':1};
      return { ge2: rows.length, ge5: rows.filter(x=>x.count>5).length,
               watch: rows.filter(x=>!DONE[String(x.status||'')]).length,
               done: rows.filter(x=>DONE[String(x.status||'')]).length }; },
    /**
     * THE FOLLOW-UP TRAIL, as its own list — "ใครเป็นผู้ติดตาม วันไหน ติดตามแล้ว" (asked 2026-09-12).
     *
     * ABSENCE_FOLLOWUP holds ONE row per child: the current note and status, overwritten each time.
     * That answers "where does this stand" and destroys "who has already tried" — so a second
     * teacher re-rings a family the first one spoke to yesterday, and nobody can show the school
     * what was done. The state row stays (every screen reads it); this is the history beside it.
     */
    absenceFollowupLog: p => {
      const sid=(p&&p.studentId)||''; const lim=Number(p&&p.limit)||200;
      /* SCOPED THE SAME WAY THE REPORT IS. A teacher reads back the trail for the rooms they cover —
       * that is what stops them re-ringing a family somebody spoke to yesterday — and nothing else.
       * Without this the log would be a list of every child in the school, by name, with their
       * medical certificates on it, handed to anyone who can open the absence screen. */
      const me=(p&&p.staffId)?staffById(p.staffId):null;
      const whole=!me || adminLike_(me) || me.PositionLevel==='Leader' || headTeacher_(me);
      const mine=whole?null:(coveredClasses_(me)||[]).map(c=>c.ClassName);
      return (M.absenceFollowupLogs||[])
        .map((l,i)=>({l,i}))
        .filter(x=>!sid || String(x.l.StudentID)===String(sid))
        .filter(x=>{ if(whole) return true; const s=studentById(x.l.StudentID)||{}; return mine.indexOf(s.Class)>=0; })
        .map(({l,i})=>{ const s=studentById(l.StudentID)||{};
          return {_i:i, logId:l.LogID||'', studentId:l.StudentID, nick:s.Nickname||'', name:s.NameTH||'',
                  className:s.Class||'', date:ymd(l.Date), time:l.Time||'',
                  by:l.ByName||l.ByStaffID||'', byStaffId:l.ByStaffID||'',
                  status:l.Status||'', note:l.Note||'', photo:l.Photo||''}; })
        // same tiebreaker as the trail on the report — see the note there
        .sort((a,b)=>String(b.date+b.time).localeCompare(String(a.date+a.time)) || (b._i-a._i))
        .slice(0, lim); },
    /* Saving a follow-up does TWO things now: it updates where the child stands, and it APPENDS to
     * the trail. Both, every time — a note that changed the state without leaving a record is how
     * "who rang them?" became unanswerable. The photo is optional and is a document about this
     * conversation (a ใบรับรองแพทย์, usually), so it lives on the log row, not on the state row:
     * the next follow-up must not overwrite the certificate the last one collected. */
    setAbsenceFollowup: p => { let f=M.absenceFollowups.find(x=>x.StudentID===p.studentId);
      if(!f){f={StudentID:p.studentId};M.absenceFollowups.push(f);}
      f.Note=p.note; f.Status=p.status; f.Date=todayLocal();
      const who=actorOf(p)||{};
      // defensive: a fixture (or a school on the build before this sheet existed) may not carry the
      // collection at all, and losing the STATE row because the TRAIL could not be written would be
      // the wrong way round — the follow-up itself must always save
      if(!M.absenceFollowupLogs) M.absenceFollowupLogs=[];
      M.absenceFollowupLogs.push({ LogID:'AFL-'+stampLocal().replace(/[^0-9]/g,'')+'-'+String(p.studentId||''),
        StudentID:p.studentId, Date:todayLocal(), Time:timeLocal(),
        ByStaffID:p.staffId||who.id||'', ByName:who.name||'',
        Status:p.status||'', Note:p.note||'', Photo:p.photo||'' });
      return Object.assign({}, f, {logged:true}); },
    /* CHILDREN COUNTED FOR THE TEACHER CHILD-RATE = active students, minus those absent
     * AbsenceRateExcludeDays or more — i.e. the ones who were not really here for the month.
     *
     * IT NEVER LOOKED AT THE MONTH. The old body was `M.absenceLog.forEach(...)` with no filter, so
     * every absence ever recorded counted for ever: a child who missed six days in March was still
     * excluded from August's rate, and from every month after that, permanently. The rate could
     * only go DOWN. Payroll asks about one month at a time, so this now answers about one month.
     *
     * It also hands back the LIST, not only the totals — asked 2026-08-30: "จำนวนที่ระบบคิดมาว่าคิด
     * เรทได้ 4 คน และเด็กที่ยังไม่นับเรทคือใคร". A count that decides part of somebody's pay and that
     * nobody can check is a count the school has to take on trust. ~30 children is a few hundred
     * bytes, and sending it with the count costs no extra round trip (which on GAS is ~5s).
     *
     * WHAT COUNTS AS A DAY AWAY. Until 2026-08-30 only ABSENCE_LOG did. Nothing in the app has ever
     * WRITTEN to ABSENCE_LOG — every day a child is away is filed as ลา, through studentAbsence or
     * the parent leave form — so the exclusion had never fired once on live data and every child was
     * counted every month however little they attended. The list this now returns is what made that
     * visible: 34 children, ขาด 0 straight down the column, and one child with ลา 8.
     *
     * The school's rule is "เด็กที่มาอยู่เต็มเดือน", so ขาด + ลา is the number that decides
     * (confirmed 2026-08-30). Both are still reported separately: a planned trip and a no-show are
     * different things to a teacher even when they cost the same.
     */
    ratedChildCount: p => { p=p||{}; const excl=Number(cfg.AbsenceRateExcludeDays||6);
      const mm=String(p.month||todayLocal()).slice(0,7);
      const inM=d=>String(ymd(d)||'').slice(0,7)===mm;
      const abs={}, lv={};
      (M.absenceLog||[]).forEach(a=>{ if(inM(a.Date)) abs[a.StudentID]=(abs[a.StudentID]||0)+1; });
      (M.studentLeaves||[]).forEach(l=>{ if(inM(l.Date)) lv[l.StudentID]=(lv[l.StudentID]||0)+1; });
      /* ONLY CHILDREN WHO WERE HERE THE WHOLE MONTH (ผอ. 2026-11-29, Nov payroll): "การนับจำนวนเด็กที่มา
       * เต็มเดือนให้คุณครูที่เป็นรายได้พิเศษ กรณีเด็กที่พึ่งมาในระหว่างเดือนจะไม่นับให้ ถึงแม้จะมาทุกวัน"
       * — and the same for a child who leaves before the month is out. The days before a child's first
       * day were never "away", so a mid-month joiner sailed under the ขาด+ลา rule (กอบบุญ, ใบเฟิร์น).
       * Whole month = started on or before the FIRST day the school was open for children that month,
       * and not ended before the LAST one. */
      const [yy,mo]=mm.split('-').map(Number); const dim=new Date(yy,mo,0).getDate();
      const openDays=[]; for(let i=1;i<=dim;i++){ const ds=mm+'-'+String(i).padStart(2,'0'); if(!schoolClosedFor_(ds,true)) openDays.push(ds); }
      const firstOpen=openDays[0]||(mm+'-01'), lastOpen=openDays[openDays.length-1]||(mm+'-'+String(dim).padStart(2,'0'));
      const partOf=s=>{ const st=ymd(s.EnrollDate||''), en=ymd(s.EndDate||'');
        return (st&&st>firstOpen)?'joined':(en&&en<lastOpen)?'left':''; };
      const students=activeStudents().map(s=>{ const a=abs[s.StudentID]||0, l=lv[s.StudentID]||0, part=partOf(s);
        return {studentId:s.StudentID, name:s.NameTH||s.NameEN||'', nick:s.Nickname||s.NicknameEN||'',
          class:s.Class||'', absent:a, leave:l, away:a+l, part, rated:(a+l)<excl && !part}; })
        // the ones NOT counted first, most days away first — that is the list an admin came to check
        .sort((x,y)=> (x.rated!==y.rated) ? (x.rated?1:-1) : (y.away-x.away));
      const excluded=students.filter(x=>!x.rated).length;
      return {month:mm, total:students.length, excluded, rated:students.length-excluded, excludeDays:excl, students}; },

    // move a student to another Nursery (class) / a teacher to another department
    moveStudent: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน'); s.Class=p.toClass; return s; },
    moveTeacher: p => { const s=staffById(p.staffId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน'); s.Department=p.toDept; return s; },
    // Class-organize moves for a NON-admin caller granted the capability. The caller's staffId is injected
    // server-side (never the target — so applyIdentity_ can't clobber the target id). Admin/Leader always
    // qualify; a plain teacher needs CanClassOrg=true set by the admin on their staff record.
    orgMoveTeacher: p => { const me=staffById(p.staffId)||{};
      if(!canOrganize_(me)) fail('NO_PERMISSION','ไม่มีสิทธิ์จัดชั้นเรียน (ต้องได้รับสิทธิ์จากแอดมิน)');
      const s=staffById(p.targetId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      // dropping a leaver into a Nursery would put them back on a class list — the screen no longer
      // offers them, and this is what makes that true rather than merely tidy
      if(staffEnded_(s)) fail('ENDED','สิ้นสุดการทำงานแล้ว — จัดเข้าชั้นเรียนไม่ได้');
      // an Observer is a read-only auditor, not somebody a room can be given to
      if(String(s.Role||'')==='Observer') fail('NO_PERMISSION','ผู้ตรวจสอบ (Observer) ไม่ต้องจัดเข้าชั้นเรียน');
      /* CLASSES TOO, OR TAKING A ROOM AWAY DOES NOTHING.
       *
       * coveredClasses_ is the UNION of Department, Classes and today's cover — and the staff form
       * has always written the same value to BOTH columns. This handler only ever wrote Department,
       * so moving a teacher out of Nursery 2 left 'Nursery 2' sitting in Classes and she still
       * covered it: the screen said she had moved, the class lists said she had not. It could only
       * ever ADD a room, never remove one, which is exactly the half of the job the tick boxes are
       * for. Found while building the teacher tab (2026-09-02); it would have made every un-tick
       * look like it had not saved. */
      s.Department=p.toDept||''; s.Classes=p.toDept||'';
      logAct('moveTeacher',p.targetId,'→ '+(p.toDept||'-'),actorOf(p)); return {ok:true}; },
    orgMoveStudent: p => { const me=staffById(p.staffId)||{};
      if(!canMoveStudent_(me)) fail('NO_PERMISSION','ย้ายชั้นเรียนนักเรียนได้เฉพาะแอดมินและหัวหน้าครู');
      const s=studentById(p.targetId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน'); s.Class=p.toClass||'';
      logAct('moveStudent',p.targetId,'→ '+(p.toClass||'-'),actorOf(p)); return {ok:true}; },

    /* ---- temporary class cover (หัวหน้าครูเพิ่มชั้นเรียนให้ครูรายคน) --------------------------
     *
     * Who may grant it: the same people who may reorganise classes at all (canOrganize_ — admin,
     * leader, head teacher, or a teacher the admin flagged). Deliberately NOT a new permission:
     * "you may move a teacher into a class permanently, but not lend them to one for a day" would
     * be a strange line to draw, and a second flag is a second thing to get wrong.
     */
    classCoverList: p => { p=p||{}; const me=staffById(p.staffId)||{};
      if(!canCover_(me)) fail('NO_PERMISSION','ไม่มีสิทธิ์จัดชั้นเรียน (เฉพาะแอดมิน / หัวหน้าครู)');
      const today=todayLocal();
      return classCover_().slice()
        .sort((a,b)=>String(a.From).localeCompare(String(b.From))||String(a.StaffID).localeCompare(String(b.StaffID)))
        .map(r=>{ const s=staffById(r.StaffID)||{};
          const from=ymd(r.From), to=String(r.To||'').trim()?ymd(r.To):'';
          return { coverId:r.CoverID, staffId:r.StaffID,
            staffName:s.NameTH||s.Name||r.StaffID, staffNick:s.Nickname||'',
            className:r.ClassName, from, to, reason:r.Reason||'',
            // three states, so the screen never has to work out a date range itself
            active: from<=today && (!to||to>=today), upcoming: from>today, ended: !!to && to<today }; }); },
    classCoverAdd: p => { const me=staffById(p.staffId)||{};
      if(!canCover_(me)) fail('NO_PERMISSION','ไม่มีสิทธิ์จัดชั้นเรียน (เฉพาะแอดมิน / หัวหน้าครู)');
      const s=staffById(p.targetId); if(!s||!s.StaffID) fail('NOT_FOUND','ไม่พบคุณครู');
      const cls=String(p.className||'').trim(); if(!cls) fail('BAD_INPUT','เลือกชั้นเรียน');
      if(!allClassObjs_().some(c=>c.ClassName===cls)) fail('NOT_FOUND','ไม่พบชั้นเรียนนี้');
      const from=ymd(p.from||todayLocal());
      /* A BLANK END DATE MEANS "UNTIL SOMEBODY REMOVES IT" — which is exactly the state this feature
       * exists to avoid, so it is refused. The school's own words were "ไม่ได้ทุกวัน": cover with no
       * end is not cover, it is a permanent reassignment made by the back door. Same day = one day. */
      const to=ymd(p.to||from);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)) fail('BAD_INPUT','วันที่ไม่ถูกต้อง');
      if(to<from) fail('BAD_INPUT','วันสิ้นสุดต้องไม่ก่อนวันเริ่ม');
      // ...and a class this teacher already has permanently is not cover; saying so is more use
      // than a row that changes nothing
      const perm=coveredClasses_(Object.assign({},s,{StaffID:s.StaffID}),'1900-01-01').map(c=>c.ClassName);
      if(perm.indexOf(cls)>=0) fail('ALREADY','คุณครูดูแลชั้นเรียนนี้อยู่แล้วตามปกติ');
      const dup=classCover_().find(r=>String(r.StaffID)===String(s.StaffID)&&String(r.ClassName)===cls
        && ymd(r.From)<=to && (!String(r.To||'').trim()||ymd(r.To)>=from));
      if(dup) fail('DUPLICATE','ช่วงวันที่นี้ทับกับรายการที่มีอยู่แล้ว');
      const rec={ CoverID:nextSeqId_(classCover_(),'CoverID','CV',4), StaffID:s.StaffID, ClassName:cls,
        From:from, To:to, Reason:String(p.reason||'').trim(), AddedBy:p.staffId||'', AddedAt:stampLocal() };
      classCover_().push(rec);
      logAct('classCoverAdd',s.StaffID,cls+' '+from+(to!==from?'–'+to:''),actorOf(p));
      return { coverId:rec.CoverID, staffId:s.StaffID, className:cls, from, to }; },
    classCoverRemove: p => { const me=staffById(p.staffId)||{};
      if(!canCover_(me)) fail('NO_PERMISSION','ไม่มีสิทธิ์จัดชั้นเรียน (เฉพาะแอดมิน / หัวหน้าครู)');
      const i=classCover_().findIndex(r=>String(r.CoverID)===String(p.coverId));
      if(i<0) fail('NOT_FOUND','ไม่พบรายการ');
      const r=classCover_()[i]; classCover_().splice(i,1);
      logAct('classCoverRemove',r.StaffID,r.ClassName+' '+ymd(r.From),actorOf(p));
      return {ok:true}; },
    /** What a teacher is covering right now — shown on their own home screen, so it is never a surprise. */
    myClassCover: p => { const me=staffById(p.staffId)||{}; if(!me.StaffID) return [];
      const today=todayLocal();
      return classCover_().filter(r=>String(r.StaffID)===String(me.StaffID))
        .filter(r=>{ const to=String(r.To||'').trim(); return !to || ymd(to)>=today; })
        .sort((a,b)=>String(a.From).localeCompare(String(b.From)))
        .map(r=>({ coverId:r.CoverID, className:r.ClassName, from:ymd(r.From),
          to:String(r.To||'').trim()?ymd(r.To):'', reason:r.Reason||'',
          active: ymd(r.From)<=today })); },

    // ========== withdrawal / cancel enrolment (parent self-service + Admin direct) ==========
    // valid reason codes (config-driven): graduated | moved | transferred | other
    withdrawReasons: () => (cfg.WithdrawReasons||['graduated','moved','transferred','other']).slice(),
    // parent requests withdrawal — creates a PENDING request (Admin processes it later). Student stays ACTIVE meanwhile.
    requestWithdrawal: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      if(!p.reason)fail('MISSING','กรุณาเลือกเหตุผล');
      if(p.reason==='other'&&!String(p.detail||'').trim())fail('MISSING','กรุณาระบุเหตุผลอื่น ๆ');
      const id=nextSeqId_(M.withdrawals,'WithdrawID','WD',3); const by=actorOf(p);
      M.withdrawals.push({WithdrawID:id,StudentID:p.studentId,RequestedBy:by.id,RequesterRole:by.role||'Parent',Reason:p.reason,Detail:p.detail||'',EffectiveDate:p.effectiveDate||'',Status:'PENDING',ProcessedBy:'',ProcessedDate:'',CreatedDate:todayLocal()});
      logAct('requestWithdrawal',p.studentId,p.reason+(p.detail?' — '+p.detail:''),by);
      return {withdrawId:id,status:'PENDING'}; },
    // withdrawals list (Admin); pass {pending:true} for only-open requests
    listWithdrawals: p => M.withdrawals.filter(w=>!p||!p.pending||w.Status==='PENDING')
      .map(w=>{ const s=studentById(w.StudentID)||{}; return Object.assign({name:s.NameTH,nameEN:s.NameEN,class:s.Class},w); })
      .sort((a,b)=>(b.CreatedDate||'').localeCompare(a.CreatedDate||'')),
    // Admin removes a student from the system — direct, or by processing a pending request (pass withdrawId).
    // Records the reason (required) so the exit is auditable; student becomes WITHDRAWN (excluded from active lists).
    removeStudent: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      if(!p.reason)fail('MISSING','กรุณาเลือกเหตุผลในการนำข้อมูลออก');
      if(p.reason==='other'&&!String(p.detail||'').trim())fail('MISSING','กรุณาระบุเหตุผลอื่น ๆ');
      const by=actorOf(p); s.Status='WITHDRAWN'; s.WithdrawReason=p.reason; s.WithdrawDetail=p.detail||''; s.WithdrawDate=todayLocal(); s.WithdrawBy=by.name||by.id;
      // close the originating request (or record this direct removal as a processed request)
      let w=p.withdrawId?M.withdrawals.find(x=>x.WithdrawID===p.withdrawId):M.withdrawals.find(x=>x.StudentID===p.studentId&&x.Status==='PENDING');
      if(w){ w.Status='DONE'; w.ProcessedBy=by.name||by.id; w.ProcessedDate=todayLocal(); }
      else { const id=nextSeqId_(M.withdrawals,'WithdrawID','WD',3); M.withdrawals.push({WithdrawID:id,StudentID:p.studentId,RequestedBy:by.id,RequesterRole:by.role||'Admin',Reason:p.reason,Detail:p.detail||'',EffectiveDate:todayLocal(),Status:'DONE',ProcessedBy:by.name||by.id,ProcessedDate:todayLocal(),CreatedDate:todayLocal()}); }
      logAct('removeStudent',p.studentId,(s.NameTH||p.studentId)+' — '+p.reason+(p.detail?' ('+p.detail+')':''),by);
      return {ok:true,status:'WITHDRAWN'}; },

    // export = return rows for the .xlsx + remove the student from active lists
    exportStudent: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      const cols=Object.keys(s); const rows=[cols, cols.map(c=>{ const v=s[c]; return (v&&typeof v==='object')?JSON.stringify(v):(v==null?'':v); })];
      s.Status='EXPORTED'; s.ExportedDate=todayLocal();
      const fname=(s.NameTH||s.StudentID).trim().replace(/\s+/g,'-')+'.xlsx';
      return {filename:fname, rows, folder:'ข้อมูลนักเรียนที่ Export'}; },
    listExportedStudents: () => M.students.filter(s=>s.Status==='EXPORTED').map(s=>Object.assign({ageMonth:ageMonths(s.DOB)},s)),
    importStudent: p => { // p.rows = [headers, values] from a previously exported .xlsx
      if(p.studentId){ const s=studentById(p.studentId); if(s){ s.Status='ACTIVE'; delete s.ExportedDate; return s; } }
      const rows=p.rows||[]; if(rows.length<2)fail('BAD_FILE','ไฟล์ไม่ถูกต้อง'); const obj={}; rows[0].forEach((h,i)=>{ let v=rows[1][i];
        try{ if(typeof v==='string'&&/^[\[{]/.test(v))v=JSON.parse(v); }catch(e){}
        if(v==='true')v=true; else if(v==='false')v=false;   // restore booleans (NationalID etc stay strings)
        obj[h]=v; });
      obj.Status='ACTIVE'; const ex=studentById(obj.StudentID); if(ex){Object.assign(ex,obj);return ex;} M.students.push(obj); return obj; },

    // ========== staff auth + password (national ID login) ==========
    staffAuth: p => { const s=M.staff.find(x=>String(x.NationalID)===String(p.nationalId).trim()); if(!s)fail('NOT_FOUND','ไม่พบพนักงานจากเลขบัตรนี้');
      if(String(s.Password||'1234')!==String(p.password))fail('BAD_PW','รหัสผ่านไม่ถูกต้อง');
      return {staffId:s.StaffID, role:s.Role, name:s.NameTH, nameEN:s.NameEN, mustChange:!!s.MustChangePassword}; },
    changeStaffPassword: p => { const s=staffById(p.staffId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      const pw=String(p.newPassword||''); const okLen=pw.length>=8&&pw.length<=15, hasLo=/[a-z]/.test(pw), hasUp=/[A-Z]/.test(pw), hasNum=/[0-9]/.test(pw);
      if(!(okLen&&hasLo&&hasUp&&hasNum))fail('WEAK_PW','รหัสผ่านต้อง 8-15 ตัว มีพิมพ์เล็ก พิมพ์ใหญ่ และตัวเลข');
      const nid=String(s.NationalID||'').replace(/\D/g,'');
      if(s.Password&&s.Password!=='1234'&&!p.forgot){ if(String(p.oldPassword||'')!==s.Password)return {ok:false,left:4}; }
      else if(nid.length===13){ if(String(p.idTail||'')!==nid.slice(-6))return {ok:false,left:4}; }
      else if(p.forgot)return {ok:false,noId:true};
      s.Password=pw; s.MustChangePassword=false; return {ok:true}; },
    // slip-unlock check + admin reset + forgot-request (src/Password.gs overrides these on live; here = mock mode)
    checkStaffPassword: p => { const s=staffById(p.staffId); if(!s.Password||s.Password==='1234')return {ok:false,unset:true};
      return String(p.password||'')===s.Password?(s.MustChangePassword?{ok:true,mustChange:true}:{ok:true}):{ok:false,left:4}; },
    adminResetPassword: p => { const s=staffById(p.staffId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      const tmp='Temp'+String(Date.now()).slice(-4); s.Password=tmp; s.MustChangePassword=true; return {ok:true, tempPassword:tmp}; },
    requestPasswordReset: p => { const s=staffById(p.staffId); if(!s.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      if(M.feed) M.feed.unshift({id:'PWR-'+s.StaffID+'-'+Date.now(),text:'🔑 ขอรีเซ็ตรหัสผ่าน: '+(s.NameTH||s.StaffID),textEN:'🔑 Password reset requested: '+(s.NameEN||s.StaffID),time:timeLocal(),roles:['Admin'],read:false});
      logAct('requestPasswordReset',s.StaffID,(s.NameTH||s.StaffID),actorOf(p)); return {ok:true}; },

    // ========== departments (Nursery) ==========
    listDepartments: () => (cfg.Departments||[]).slice(),
    addDepartment: p => { const n=(p.name||'').trim(); if(!n)fail('MISSING','ใส่ชื่อแผนก'); if(cfg.Departments.indexOf(n)>=0)fail('DUP','มีแผนกนี้แล้ว');
      cfg.Departments.push(n); if(!M.classes.find(c=>c.ClassName===n)) M.classes.push({ClassID:nextSeqId_(M.classes,'ClassID','CL',0,''),ClassName:n,TeacherID:'',AgeRange:'',Capacity:15}); return {ok:true}; },
    renameDepartment: p => { const i=cfg.Departments.indexOf(p.old); if(i<0)fail('NOT_FOUND','ไม่พบแผนก'); cfg.Departments[i]=p.new;
      M.classes.forEach(c=>{ if(c.ClassName===p.old)c.ClassName=p.new; }); M.students.forEach(s=>{ if(s.Class===p.old)s.Class=p.new; }); M.staff.forEach(s=>{ if(s.Department===p.old)s.Department=p.new; }); return {ok:true}; },
    removeDepartment: p => { const i=cfg.Departments.indexOf(p.name); if(i<0)fail('NOT_FOUND','ไม่พบแผนก');
      if(activeStudents().some(s=>s.Class===p.name))fail('HAS_STUDENTS','ยังมีนักเรียนในแผนกนี้ ย้ายออกก่อน');
      cfg.Departments.splice(i,1); const ci=M.classes.findIndex(c=>c.ClassName===p.name); if(ci>=0)M.classes.splice(ci,1); return {ok:true}; },

    /* ========== certificate wording ==========
     * Every line printed on the certificate, in both languages, so a school can say เกียรติบัตร or
     * ประกาศนียบัตร (they do not mean the same thing) without a code change — and so the next school
     * on the platform is a settings screen rather than a fork.
     *
     * ONE ROUTE FOR ALL TWELVE, not twelve setConfigVal calls. The settings screen already does four
     * of those in a row and it is four round trips at ~3.5s of transport each; twelve would be a
     * minute of spinner, and a failure halfway would leave the wording half-saved with no way to
     * tell which half. Saving them together makes it one write that either happened or did not.
     */
    certText: () => certTextRead_(cfg),
    saveCertText: p => { CERT_TEXT_KEYS.forEach(k=>{ if(p && p[k]!==undefined) cfg[k]=String(p[k]==null?'':p[k]).slice(0,300); });
      return certTextRead_(cfg); },
    /* The artwork and the signature are FILES, and files exist only on GAS (src/Certificate.gs
     * shadows all three). These stubs are what the local build answers with: no artwork, which the
     * renderer already has to handle anyway for a school that has not uploaded any yet — so the mock
     * exercises the fallback layout rather than crashing on a missing route. */
    certAssets: () => ({ bg:'', sig:'', font:'' }),
    /* 🎓 the family's own certificate (2026-12-24). src/Birthday.gs handleMyCertificate shadows this on Apps
     * Script and adds the artwork from Drive; here there is no Drive, so the assets are empty as above. */
    myCertificate: p => { const s=studentById(p&&p.studentId); if(!s) throw new Error('ไม่พบนักเรียน');
      const issue=ymd(s.CertIssuedDate||''); if(!/^\d{4}-\d{2}-\d{2}$/.test(issue)) return { issued:false };
      return { issued:true, issueDate:issue,
        student:{ studentId:s.StudentID, name:s.NameTH||s.Name||'', nameEN:s.NameEN||'', nick:s.Nickname||'', nickEN:s.NicknameEN||'' },
        text: certTextRead_(cfg), assets:{ bg:'', sig:'', font:'' } }; },
    saveCertAsset: p => { const w=String((p&&p.which)||''); if(w!=='bg'&&w!=='sig'&&w!=='font') fail('BAD_INPUT','ไม่รู้จักไฟล์ที่จะบันทึก: '+w);
      return certTextRead_(cfg); },
    /* THE CERTIFICATE THIS CHILD ALREADY HAS. Asked 2026-10-03 — it used to log the issue and store
     * nothing, so the list could not say who had already been printed, and at a graduation that is
     * the only question. LATEST ONLY, overwritten: "has this child got one, and what date does it
     * say" is the question; how many times it was issued belongs in the audit log, which still gets
     * every one. (src/Certificate.gs shadows this and writes the two cells in place.) */
    markCertIssued: p => { const ids=(p&&Array.isArray(p.studentIds))?p.studentIds:[];
      const issue=ymd((p&&p.issueDate)||todayLocal()); let stamped=0;
      ids.forEach(id=>{ const s=studentById(id); if(!s) return;
        s.CertIssuedDate=issue; s.CertIssuedAt=stampLocal(); stamped++; });
      if(stamped) logAct('markCertIssued','', ids.length+' ใบ ลงวันที่ '+issue, actorOf(p));
      return { ok:true, logged:ids.length, stamped, issueDate:issue }; },

    /* ========== งดคำนวณ OT ==========
     * The list of waived date ranges, and today's status so the screen can say plainly whether OT is
     * being charged right now — which is the one thing an admin actually wants to know when they
     * open it on a rainy afternoon. */
    otWaiveDays: () => ({ days: otWaiveDays_(), today: todayLocal(), active: otWaivedOn_(todayLocal()) }),
    saveOtWaiveDays: p => {
      const raw = Array.isArray(p && p.days) ? p.days : [];
      const days = raw.map(x => {
        const from = ymd((x && x.from) || '');
        // ONE DAY IS A RANGE WITH EQUAL ENDS — asked for explicitly, and it keeps the form honest
        const to = ymd((x && (x.to || x.from)) || '');
        if (!from || !to) fail('BAD_INPUT', 'ต้องระบุวันเริ่มต้นและวันสิ้นสุด');
        if (to < from) fail('BAD_RANGE', 'วันสิ้นสุดต้องไม่ก่อนวันเริ่มต้น');
        return { from, to, reason: String((x && x.reason) || '').slice(0, 200) };
      }).sort((a, b) => String(b.from).localeCompare(String(a.from)));
      cfg.OTWaiveDays = days;
      return { days, today: todayLocal(), active: otWaivedOn_(todayLocal()) };
    },

    // ========== generic config setter (diligence amounts, etc.) ==========
    getConfigVal: p => cfg[p.key],
    setConfigVal: p => { cfg[p.key]=p.value; return {key:p.key, value:cfg[p.key]}; },
    /* WHEN THE SCHOOL STARTED CLOCKING IN — read, and corrected. See attendanceSince_ for why this
     * exists at all; the short version is that a teacher who started before the system did was shown
     * 125 days of absence they never took. The screen shows the DERIVED date beside the one in use,
     * so an admin can see what the data actually says before overriding it. */
    attendanceSince: () => attendanceSinceInfo_(),
    saveAttendanceSince: p => { const d=ymd((p&&p.date)||'');
      if(d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) fail('BAD_INPUT','รูปแบบวันที่ไม่ถูกต้อง');
      if(d && d > todayLocal()) fail('BAD_RANGE','วันที่เริ่มบันทึกเวลาต้องไม่เป็นอนาคต');
      cfg.AttendanceSince = d;            // '' = go back to deriving it from the data
      _attSince = undefined;              // the cache is per request, but this one changes within it
      logAct('saveAttendanceSince','', d||'(อัตโนมัติจากข้อมูล)', actorOf(p));
      return attendanceSinceInfo_(); },

    // ========== leave: quota, January reminder, OT verification ==========
    setLeaveQuota: p => { cfg.LeaveQuota=cfg.LeaveQuota||{}; cfg.LeaveQuota[p.type]=Number(p.days||0); return cfg.LeaveQuota; },
    getLeaveQuota: () => cfg.LeaveQuota,
    // admin edits whitelisted config (geofence etc.) — GAS route persists to SCHOOL_CONFIG; here = mock
    /* THE SETTINGS SCREEN WAS READING ITS OWN DEFAULTS BACK.
     *
     * Every switch in the settings modal falls back to MOCK.config when this route does not carry the
     * key — and MOCK.config is the seed baked into the client, never the school's saved values (in
     * gas mode nothing ever assigns to it). So a tick saved correctly, the sheet held it, and the box
     * came up ticked again next time because the client was reading its own factory default.
     * Reported 2026-09-03 for ParentPrepayEnabled; the LINE switches had it too and it was silent
     * there because their seed happens to match what most schools want.
     *
     * The parent app reads ParentPrepayEnabled from here as well, so it must be readable by a
     * parent — these are school-wide settings, not staff data, which is why this route is not
     * admin-only. */
    schoolConfig: () => ({ GPS_Lat:cfg.GPS_Lat, GPS_Lng:cfg.GPS_Lng, Radius:cfg.Radius, LateGraceMinutes:cfg.LateGraceMinutes, OTRatePerHour:cfg.OTRatePerHour, StaffOTHourlyRate:cfg.StaffOTHourlyRate, ContributionMatchRate:cfg.ContributionMatchRate,
      HolidayCareFee:cfg.HolidayCareFee,   // 💵 ค่าดูแลวันหยุด/คน (2026-11-13)
      ...NOTIFY_KEYS_.reduce((o,k)=>{ o[k]=cfg[k]; return o; },{}),
      DigestMorning:cfg.DigestMorning, DigestEvening:cfg.DigestEvening,
      // how long a cached read may be reused — the one performance setting the admin can turn, so it
      // has to come back here or the control could only ever show a guess
      CacheTTL:cfg.CacheTTL,
      ParentPrepayEnabled:cfg.ParentPrepayEnabled,
      RequireSalarySlip:cfg.RequireSalarySlip,
      /* 🎛️ หน้าตาใหม่ (Liquid Glass) — สวิตช์รายโรงเรียนของ Orvia แบบเดียวกับ PinForMoney (2026-12-23)
       * ไม่มีแถวในค่าเริ่มต้น และไม่อยู่ใน whitelist ของ setSchoolConfig/setConfigVal: โรงเรียนเปิดเองไม่ได้
       * Orvia ตั้งแถว `NewUI` ใน school_config ฝั่งเซิร์ฟเวอร์ · ไม่มีแถว/พิมพ์ผิด = หน้าตาเดิม
       * ส่งเป็น true/false เสมอ ไม่ส่งค่าดิบ — หน้าจอจะได้ไม่ต้องเดาว่า 'on' 'true' หรือ true */
      NewUI:/^(on|true|1|new)$/i.test(String(cfg.NewUI==null?'':cfg.NewUI).trim()) }),
    /* THE WHITELIST HERE HAD DRIFTED FROM THE ONE ON THE LIVE ROUTE.
     *
     * handleSetSchoolConfig in src/Staff.gs shadows this on GAS and has carried the notification
     * switches for months; this copy silently dropped them, so every one of them saved on live and
     * did nothing in the local build — and any test written against the engine was testing a
     * different rule from the one the school runs. Kept in step deliberately: two lists that decide
     * what may be written are one list that is sometimes wrong. */
    setSchoolConfig: p => { const W={GPS_Lat:1,GPS_Lng:1,Radius:1,GpsAccuracySlack:1,LateGraceMinutes:1,OTRatePerHour:1,OTGraceMinutes:1,StaffOTHourlyRate:1,OTRoundUpMinutes:1,DefaultCheckInTime:1,DefaultCheckOutTime:1,BigCleaningAmount:1,BigCleaningIn:1,BigCleaningOut:1,ContributionMatchRate:1,
      ParentPrepayEnabled:1,DigestMorning:1,DigestEvening:1,ApplyRetentionYears:1,ApplyPdpaContact:1,ChargePresets:1,RequireSalarySlip:1}; NOTIFY_KEYS_.forEach(k=>{ W[k]=1; }); const v=p.values||{};
      // 'true'/'false' are not numbers, so they pass through as the strings the rest of the app reads
      Object.keys(v).forEach(k=>{ if(W[k]) cfg[k]=(v[k]===''||isNaN(Number(v[k])))?v[k]:Number(v[k]); }); return {ok:true, wrote:v}; },
    leaveResetReminder: () => { const n=new Date(); return {due:n.getMonth()===0, month:n.getMonth()+1, year:n.getFullYear()}; }, // every January
    // verify the teacher OT computation across the attendance history (schedule out vs actual out)
    otVerification: p => { const rows=M.staffAttendanceHistory.filter(h=>!p.staffId||h.StaffID===p.staffId).filter(h=>h.Out);
      return rows.map(h=>{ const sch=M.workSchedule.find(w=>w.StaffID===h.StaffID)||{CheckOutTime:'17:00'};
        const min=Math.max(0,toMin(h.Out)-toMin(sch.CheckOutTime)); const rate=staffOtRate(staffById_(h.StaffID));
        const otH=Math.round(min/60*100)/100; return {date:h.Date,staffId:h.StaffID,out:h.Out,schedOut:sch.CheckOutTime,otMinutes:min,otHours:otHoursRule(min),otRate:rate,otPay:Math.round(otH*rate)}; }); },
    // sum a staff's APPROVED OT for a month (auto-pulled into payroll). Source of truth = OT_RECORDS.
    // The total is what payroll uses; hours/holiday are split out so the payroll screen can SAY what
    // the number is made of — holiday OT has no hours, so "5 ชม. × ฿100 = ฿2,300" would look wrong.
    staffMonthlyOT: p => { const recs=(M.otRecords||[]).filter(r=>r.StaffID===p.staffId && String(r.Status||'').toUpperCase()==='APPROVED' && (!p.month||ym(r.Month||r.Date)===p.month));
      const isHol=r=>String(r.Kind||'').toUpperCase()==='HOLIDAY';
      const hours=recs.reduce((a,r)=>a+(isHol(r)?0:(Number(r.Hours)||0)),0); const amount=recs.reduce((a,r)=>a+(Number(r.Amount)||0),0);
      const holRecs=recs.filter(isHol); const holiday=holRecs.reduce((a,r)=>a+(Number(r.Amount)||0),0);
      const rate=staffOtRate(staffById_(p.staffId));
      /* WHICH EVENINGS. Asked 2026-08-30: "เดือนนี้ OT วันไหนบ้าง". The payroll screen could say
       * "อัตโนมัติ 5 ชม. × ฿100" and no more, so an admin checking a teacher's OT against what she
       * remembered working had to open the sheet. `days` is the count (kept — callers use it);
       * `entries` is the list. Both ride in the request the screen already makes. */
      const entries=recs.map(r=>({date:String(r.Date||'').slice(0,10), hours:Number(r.Hours)||0,
        amount:Math.round(Number(r.Amount)||0), kind:isHol(r)?'HOLIDAY':'DAILY', note:String(r.Note||'')}))
        .sort((a,b)=>a.date<b.date?-1:(a.date>b.date?1:0));
      return {staffId:p.staffId,month:p.month,hours,rate,amount:Math.round(amount),days:recs.length,
        holiday:Math.round(holiday),holidayDays:holRecs.length,daily:Math.round(amount-holiday),entries}; },
    // OT approved AFTER an earlier month's payroll was already saved, and therefore never paid — e.g. a
    // 31/07 late check-out approved in August once July's salary had gone out. Each earlier month owes
    //   approved(m) − what that month's saved payslip paid − what later payslips already carried
    // so nothing is paid twice and nothing is dropped. A month with NO saved payslip is not carried:
    // its own payroll run pays it normally. Mirrors otCarryOver_ in src/Payroll.gs.
    otCarryOver: p => { const mm=ym(p.month); const approved={}, approvedHrs={}, approvedDays={};
      (M.otRecords||[]).forEach(r=>{ if(r.StaffID!==p.staffId)return;
        const st=String(r.Status||'').toUpperCase(); if(st&&st!=='APPROVED')return;
        // holiday OT is paid on its OWN payslip line, so it must not be counted here against what
        // OTEvening paid — every month would look short-paid and carry the same amount for ever
        if(isHolidayOT_(r))return;
        const m=ym(r.Month||r.Date); if(!m)return; approved[m]=(approved[m]||0)+(Number(r.Amount)||0);
        approvedHrs[m]=(approvedHrs[m]||0)+(Number(r.Hours)||0);
        // which evenings that month was made of — see otApprovedDaysByMonth_ in src/Payroll.gs for
        // why these are ALL the month's approved evenings and not "the unpaid ones"
        (approvedDays[m]=approvedDays[m]||[]).push({date:String(r.Date||'').slice(0,10),
          hours:Number(r.Hours)||0, amount:Math.round(Number(r.Amount)||0), note:String(r.Note||'')}); });
      Object.keys(approvedDays).forEach(m=>approvedDays[m].sort((a,b)=>a.date<b.date?-1:(a.date>b.date?1:0)));
      const paidFor={}, carriedFor={};
      (M.payroll||[]).forEach(r=>{ if(r.StaffID!==p.staffId)return; const m=ym(r.Month);
        if(!m||m>=mm)return;                       // this month's own row (and any later one) must not count
        paidFor[m]=(paidFor[m]||0)+(Number(r.OTEvening)||0);
        let d=r.OTCarryDetail; if(typeof d==='string'&&d){ try{d=JSON.parse(d);}catch(e){d=null;} }
        (Array.isArray(d)?d:[]).forEach(c=>{ const cm=ym(c&&c.month); if(cm) carriedFor[cm]=(carriedFor[cm]||0)+(Number(c&&c.amount)||0); }); });
      /* HOW MANY HOURS is the carry-over? The carry is an AMOUNT — that is how it is paid — and the
       * slip only ever said baht, so a teacher could not check it against the evenings they
       * remember working. The hours behind it are that amount's share of the month it came from. */
      const detail=[]; let total=0, hrs=0;
      Object.keys(paidFor).forEach(m=>{ const unpaid=Math.round(((approved[m]||0)-paidFor[m]-(carriedFor[m]||0))*100)/100;
        if(unpaid>0.5){ const share=(approved[m]>0)?(unpaid/approved[m]):0;
          const h=Math.round((approvedHrs[m]||0)*share*100)/100;
          detail.push({month:m,amount:unpaid,hours:h,approved:Math.round((approved[m]||0)*100)/100,paid:Math.round((paidFor[m]||0)*100)/100,days:approvedDays[m]||[]}); total+=unpaid; hrs+=h; } });
      detail.sort((a,b)=>a.month<b.month?-1:(a.month>b.month?1:0));
      return {staffId:p.staffId,month:p.month,total:Math.round(total*100)/100,
              hours:Math.round(hrs*100)/100,detail}; },

    // ===== staff OT approval workflow (teacher → Leader → Admin) — OT_RECORDS is the source of truth =====
    // full-hour amount helper (rounded), used everywhere an OT amount is (re)computed
    // reads:
    myOT: p => (M.otRecords||[]).filter(r=>r.StaffID===p.staffId && (!p.month||ym(r.Month||r.Date)===p.month)).sort((a,b)=>String(b.Date).localeCompare(String(a.Date))),
    // Leader/Admin: OT awaiting the first (Leader) approval
    teamPendingOT: p => { const me=staffById(p.staffId)||{}; if(me.PositionLevel!=='Leader'&&!adminLike_(me))return [];
      return (M.otRecords||[]).filter(r=>String(r.Status).toUpperCase()==='PENDING_LEADER').map(otView_); },
    // Admin: OT the Leader approved, awaiting Admin confirmation
    pendingAdminOT: () => (M.otRecords||[]).filter(r=>String(r.Status).toUpperCase()==='PENDING_ADMIN').map(otView_),
    // Admin: everything for a month (any status) — the manage screen
    adminOTList: p => (M.otRecords||[]).filter(r=>!p.month||ym(r.Month||r.Date)===p.month).sort((a,b)=>String(b.Date).localeCompare(String(a.Date))).map(otView_),
    // Leader step-1 decision
    approveOT: p => { const ap=staffById(p.staffId)||{}; const r=(M.otRecords||[]).find(x=>x.OTRecordID===p.otId); if(!r)fail('NOT_FOUND','ไม่พบรายการ OT');
      if(String(r.Status).toUpperCase()!=='PENDING_LEADER')fail('BAD_STATE','รายการนี้ไม่ได้รออนุมัติจากหัวหน้า');
      if(ap.PositionLevel!=='Leader'&&!adminLike_(ap))fail('NO_PERMISSION','เฉพาะหัวหน้าครู');
      const yes=p.decision==='approve'; r.Step1By=ap.NameTH; r.Step1Status=yes?'Approved':'Rejected'; r.Status=yes?'PENDING_ADMIN':'REJECTED';
      return {otId:r.OTRecordID,status:r.Status}; },
    // Admin step-2 confirm (optionally editing hours/amount), or reject
    confirmOT: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const r=(M.otRecords||[]).find(x=>x.OTRecordID===p.otId); if(!r)fail('NOT_FOUND','ไม่พบรายการ OT');
      const yes=p.decision!=='reject';
      if(yes){ if(p.hours!=null) r.Hours=Number(p.hours)||0;
        // re-price at approval time so a rate correction reaches everything not yet paid — but a
        // holiday OT is an agreed SUM with no hours behind it, and hours×rate would zero it
        if(!isHolidayOT_(r)){ r.Rate=staffOtRate(staffById_(r.StaffID)); r.Amount=Math.round((Number(r.Hours)||0)*r.Rate); }
        if(p.amount!=null&&p.amount!=='') r.Amount=Number(p.amount)||0;
        if(p.note!=null) r.Note=p.note; r.Step2By=ap.NameTH; r.Step2Status='Approved'; r.ApprovedBy=ap.NameTH; r.Status='APPROVED'; }
      else { r.Step2By=ap.NameTH; r.Step2Status='Rejected'; r.Status='REJECTED'; }
      return {otId:r.OTRecordID,status:r.Status,hours:r.Hours,amount:r.Amount}; },
    // Admin adds an OT directly (already approved). date + hours (+optional amount/note)
    adminAddOT: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const target=p.targetStaffId||p.forStaffId; const st=staffById_(target); if(!st.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน');
      if(!otEnabled_(st)) fail('OT_OFF', otOffMsg_(st));   // 🗓️ คิด OT unticked — same refusal as OtStaff.gs
      const hours=Number(p.hours)||0; if(hours<=0)fail('BAD_INPUT','ระบุจำนวนชั่วโมง');
      const amount=(p.amount!=null&&p.amount!=='')?Number(p.amount):Math.round(hours*staffOtRate(st));
      const id='OTR-'+String(Date.now()).slice(-6); const date=p.date||todayLocal();
      M.otRecords.push({OTRecordID:id,StaffID:target,Date:date,Hours:hours,Rate:staffOtRate(st),Amount:amount,ApprovedBy:ap.NameTH,Status:'APPROVED',Minutes:hours*60,PlanOut:'',ActualOut:'',Month:ym(date),Step1By:ap.NameTH,Step1Status:'Approved',Step2By:ap.NameTH,Step2Status:'Approved',Note:p.note||''});
      return {otId:id,status:'APPROVED'}; },
    // OT วันหยุด — Admin ticks several staff, picks the day, writes WHY, and sets one amount each.
    // No hours: a day off worked is agreed as a sum, not clocked. One row PER person so each payslip
    // and OT history carries its own line and one can be corrected without touching the others.
    // Approved on the spot — the Admin granting it IS the approval. Mirrors handleAdminAddHolidayOT
    // in src/OtStaff.gs, which is the route that actually runs on GAS.
    adminAddHolidayOT: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      let ids=p.staffIds||p.targetStaffIds||(p.targetStaffId?[p.targetStaffId]:[]); if(!Array.isArray(ids))ids=[ids];
      const targets=[]; ids.map(x=>String(x||'').trim()).filter(x=>x).forEach(id=>{ if(targets.indexOf(id)<0)targets.push(id); });
      if(!targets.length)fail('BAD_INPUT','เลือกพนักงานอย่างน้อย 1 คน');
      // 💵 one amount EACH (ผอ., 2026-11-13) — p.amount stays the fallback for an older screen
      const amounts=(p.amounts&&typeof p.amounts==='object')?p.amounts:{};
      const amountOf=id=>{ const v=Object.prototype.hasOwnProperty.call(amounts,id)?amounts[id]:p.amount; const n=Number(v);
        if(!isFinite(n)||n<=0) fail('BAD_INPUT','ระบุจำนวนเงิน OT ของ '+((staffById_(id)||{}).NameTH||id)); return Math.round(n*100)/100; };
      // 🗓️ คิด OT unticked → refused for the whole request, before anything is written (OtStaff.gs says the same)
      targets.forEach(id=>{ const st=staffById_(id)||{}; if(st.StaffID && !otEnabled_(st)) fail('OT_OFF', otOffMsg_(st)); });
      const each={}; targets.forEach(id=>{ each[id]=amountOf(id); });
      const amount=each[targets[0]];
      const note=String(p.note==null?'':p.note).trim(); if(!note)fail('BAD_INPUT','ระบุรายละเอียดการทำงานวันหยุด');
      const date=p.date||todayLocal(); const added=[];
      targets.forEach((target,i)=>{ const st=staffById_(target); if(!st.StaffID)fail('NOT_FOUND','ไม่พบพนักงาน '+target);
        M.otRecords.push({OTRecordID:'OTR-'+String(Date.now()).slice(-6)+'-'+i,StaffID:target,Date:date,Hours:0,Rate:0,Amount:each[target],
          ApprovedBy:ap.NameTH,Status:'APPROVED',Minutes:0,PlanOut:'',ActualOut:'',Month:ym(date),
          Step1By:ap.NameTH,Step1Status:'Approved',Step2By:ap.NameTH,Step2Status:'Approved',Note:note,Kind:'HOLIDAY'});
        added.push(target); });
      return {count:added.length,date,amount,amounts:each,staffIds:added,status:'APPROVED'}; },
    // Admin edits any OT (hours/amount/note). Recomputes amount from hours unless amount is given.
    adminEditOT: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const r=(M.otRecords||[]).find(x=>x.OTRecordID===p.otId); if(!r)fail('NOT_FOUND','ไม่พบรายการ OT');
      if(p.hours!=null){ r.Hours=Number(p.hours)||0; if(!isHolidayOT_(r)) r.Amount=Math.round(r.Hours*staffOtRate(staffById_(r.StaffID))); }
      if(p.amount!=null&&p.amount!=='') r.Amount=Number(p.amount)||0;
      if(p.note!=null) r.Note=p.note; if(p.date) { r.Date=p.date; r.Month=ym(p.date); }
      return {otId:r.OTRecordID,hours:r.Hours,amount:r.Amount}; },
    adminDeleteOT: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const i=(M.otRecords||[]).findIndex(x=>x.OTRecordID===p.otId); if(i<0)fail('NOT_FOUND','ไม่พบรายการ OT'); M.otRecords.splice(i,1); return {ok:true}; },

    // ===== class-management change requests (ย้ายครูประจำชั้น/แผนก): Leader submits → Admin approves (applies+logs) =====
    // NOTE: on GAS the mutations (submit/decide) are in-place ROUTES (ClassOrg.gs) that win over these
    // engine handlers — these serve MOCK mode. The READS (myClassChanges/pendingClassChanges) run here.
    submitClassChange: p => { const ap=staffById(p.staffId)||{}; const isAdmin=ap.PositionLevel==='Admin'||ap.Role==='Admin';
      if(!isAdmin&&ap.PositionLevel!=='Leader')fail('NO_PERMISSION','เฉพาะหัวหน้าครูหรือแอดมิน');
      const changes=(p.changes||[]).filter(c=>c&&c.staffId&&c.after!==c.before);
      if(!changes.length)fail('BAD_INPUT','ไม่มีการเปลี่ยนแปลง');
      const id='CCR-'+String(((M.classChangeReq||[]).length)+1).padStart(3,'0');
      (M.classChangeReq=M.classChangeReq||[]).push({ReqID:id,RequestBy:p.staffId,RequestByName:ap.NameTH||ap.Name||p.staffId,CreatedDate:todayLocal(),Status:isAdmin?'APPROVED':'PENDING_ADMIN',Changes:changes,Note:p.note||'',Step2By:isAdmin?(ap.NameTH||p.staffId):'',DecidedDate:isAdmin?todayLocal():''});
      if(isAdmin){ changes.forEach(c=>{ const s=staffById_(c.staffId)||{}; if(s.StaffID){ s.Department=c.after; s.Classes=c.after; } }); logAct('classChange',id,changes.map(c=>c.name+':'+c.before+'→'+c.after).join(', '),actorOf(p)); }
      return {reqId:id,status:isAdmin?'APPROVED':'PENDING_ADMIN'}; },
    myClassChanges: p => (M.classChangeReq||[]).filter(r=>r.RequestBy===p.staffId).sort((a,b)=>String(b.CreatedDate).localeCompare(String(a.CreatedDate))),
    /**
     * HOW MANY THINGS ARE WAITING FOR THE ADMIN, per tool on the ดำเนินการ screen.
     *
     * Asked for 2026-08-26: "หัวข้อหลักไม่มีสถานะบอกว่ามีคำร้องหรือรอการอนุมัติ". Every one of those
     * tools already knew its own count — but only once you had opened it, which is precisely the
     * wrong way round. Two time requests sat unanswered because nothing on the screen said they
     * were there.
     *
     * ONE handler and ONE round trip for all of them: six separate counts would be six queued
     * executions on the busiest admin screen (Apps Script runs one at a time per user).
     *
     * The rule for what counts: things waiting for THE ADMIN TO DECIDE. A student OT that is simply
     * unpaid is waiting for a PARENT, so it is not a badge — putting a permanent red number on a
     * screen is how people learn to stop seeing red numbers. A submitted slip IS the admin's move.
     */
    opsPending: p => { const ap=staffById(p&&p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const pend=s=>{ const u=String(s||'').toUpperCase(); return u==='PENDING'||u.indexOf('PENDING_')===0; };
      /* AN OT ROW IS NEVER JUST "PENDING".
       *
       * A late check-out creates it as PENDING_LEADER (or PENDING_ADMIN when the person IS the
       * leader — Checkin.gs), and the leader's approval moves it to PENDING_ADMIN. This line asked
       * for an exact 'PENDING', so both OT badges were permanently zero: a request arrived one
       * morning, sat in the queue all day, and the screen said nothing at all (reported 2026-08-27).
       *
       * The `pend` helper directly above already knew this and was used for the OTHER three counts.
       * Using it here too is the fix; the test that let this through had invented a status the
       * system does not produce, which is why it passed.
       */
      const ot=(M.otRecords||[]).filter(r=>pend(r.Status));
      const o={
        // a teacher's OT and a holiday OT are approved on two different screens, so they are two counts
        staffOT:      ot.filter(r=>!isHolidayOT_(r)).length,
        // ...plus the children added on the day whose price the admin has not set (💵 2026-11-13)
        holidayOT:    ot.filter(r=>isHolidayOT_(r)).length
                      + holidayAttend_().filter(r=>String(r.FeeStatus||'').toUpperCase()==='PENDING').length,
        timeRequests: (M.attendanceReq||[]).filter(r=>pend(r.Status)).length,
        classChanges: (M.classChangeReq||[]).filter(r=>String(r.Status||'').toUpperCase()==='PENDING_ADMIN').length,
        studentOT:    (M.otDaily||[]).filter(r=>String(r.Status||'').toUpperCase()==='PENDING_VERIFY').length,
        /* An injury report is signed off the same way a leave is (teacher → หัวหน้าครู → แอดมิน), so
         * it belongs on the same row of tools with the same red badge. It was reachable only from
         * the dashboard, where nothing said how many were waiting (asked 2026-09-03). */
        injuries:     (M.injuryReports||[]).filter(r=>pend(r.Status)).length,
        leaves:       (M.leaves||[]).filter(l=>pend(l.Status)).length };
      o.total=Object.keys(o).reduce((a,k)=>a+o[k],0);
      return o; },
    pendingClassChanges: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      return (M.classChangeReq||[]).filter(r=>String(r.Status).toUpperCase()==='PENDING_ADMIN').sort((a,b)=>String(a.CreatedDate).localeCompare(String(b.CreatedDate))); },
    decideClassChange: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const r=(M.classChangeReq||[]).find(x=>x.ReqID===p.reqId); if(!r)fail('NOT_FOUND','ไม่พบคำขอ');
      if(String(r.Status).toUpperCase()!=='PENDING_ADMIN')fail('ALREADY_RESOLVED','คำขอนี้ดำเนินการแล้ว');
      const yes=p.decision==='approve';
      if(yes){ (r.Changes||[]).forEach(c=>{ const s=staffById_(c.staffId)||{}; if(s.StaffID){ s.Department=c.after; s.Classes=c.after; } }); logAct('classChange',r.ReqID,(r.Changes||[]).map(c=>c.name+':'+c.before+'→'+c.after).join(', '),actorOf(p)); }
      r.Status=yes?'APPROVED':'REJECTED'; r.Step2By=ap.NameTH||ap.Name||p.staffId; r.DecidedDate=todayLocal();
      return {reqId:r.ReqID,status:r.Status}; },

    // ===== manual attendance request (ขอลงเวลา): 2-step (leader→admin). Admin approval WRITES the real
    //       check-in/out into attendance and recomputes late/OT; the written time is flagged manual (blue). =====
    submitTimeRequest: p => { const st=staffById(p.staffId); const type=String(p.type||'').toUpperCase();
      if(type!=='IN'&&type!=='OUT')fail('BAD_TYPE','เลือกเข้างานหรือเลิกงาน');
      if(!p.date||!p.time)fail('BAD_INPUT','ระบุวันและเวลา');
      const lead=(st.PositionLevel==='Leader'||st.PositionLevel==='Admin'||st.Role==='Admin');
      const id='ATR-'+String(((M.attendanceReq||[]).length)+1).padStart(3,'0');
      (M.attendanceReq=M.attendanceReq||[]).push({ReqID:id,StaffID:p.staffId,Date:p.date,Type:type,RequestTime:p.time,Reason:p.reason||'',Status:lead?'PENDING_ADMIN':'PENDING_LEADER',Step1By:'',Step1Status:lead?'Skipped':'Pending',Step2By:'',Step2Status:'Pending',CreatedDate:todayLocal()});
      return {reqId:id,status:lead?'PENDING_ADMIN':'PENDING_LEADER'}; },
    myTimeRequests: p => (M.attendanceReq||[]).filter(r=>r.StaffID===p.staffId).sort((a,b)=>String(b.CreatedDate).localeCompare(String(a.CreatedDate))).map(atrView_),
    teamPendingTimeRequests: p => { const me=staffById(p.staffId)||{}; if(me.PositionLevel!=='Leader'&&!adminLike_(me))return [];
      return (M.attendanceReq||[]).filter(r=>String(r.Status).toUpperCase()==='PENDING_LEADER').map(atrView_); },
    /**
     * Everything still waiting, at EITHER step.
     *
     * This used to return only PENDING_ADMIN, so a request sitting with the head teacher was
     * invisible to the admin — while the admin had already been notified about it. They were told
     * about something they could not open, could not see, and could not unblock if the head teacher
     * was away. An admin is fully trusted everywhere else in this app; the queue is now shown whole,
     * labelled by which step it is on.
     */
    pendingAdminTimeRequests: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      return (M.attendanceReq||[])
        .filter(r=>{ const s=String(r.Status).toUpperCase(); return s==='PENDING_ADMIN'||s==='PENDING_LEADER'; })
        .sort((a,b)=>String(a.CreatedDate||'').localeCompare(String(b.CreatedDate||'')))
        .map(r=>Object.assign(atrView_(r), { stage: String(r.Status).toUpperCase()==='PENDING_LEADER'?'leader':'admin' })); },
    /**
     * WHAT WAS DECIDED, BY WHOM, AND WHEN — the whole month, not just what is still waiting.
     *
     * Asked 2026-09-04: "คำขอลงเวลาของคุณครู มีประวัติให้ตรวจสอบไหมว่าอนุมัติไปเมื่อไหร่ ของใคร
     * ไม่อนุมัติรายการไหนของใครบ้าง". There was none: the only listings were the two PENDING queues
     * and the requester's own list, so the moment a request was decided it left every screen an
     * admin could open. A manual time entry WRITES a real check-in — it changes late minutes, OT and
     * therefore pay — so who approved it has to be answerable afterwards, not just before.
     *
     * A head teacher sees the same list (they take step 1); nobody else may call it.
     */
    timeRequestHistory: p => { const ap=staffById(p&&p.staffId)||{};
      if(ap.PositionLevel!=='Leader'&&!adminLike_(ap))fail('NO_PERMISSION','เฉพาะหัวหน้าครูหรือแอดมิน');
      const month=p&&p.month?ym(p.month):null;
      return (M.attendanceReq||[])
        .filter(r=>!month||ym(r.Date)===month||ym(r.CreatedDate)===month)
        .sort((a,b)=>String(b.Step2At||b.Step1At||b.CreatedDate||'').localeCompare(String(a.Step2At||a.Step1At||a.CreatedDate||'')))
        .map(r=>Object.assign(atrView_(r), { decidedAt:r.Step2At||r.Step1At||'', decidedBy:r.Step2By||r.Step1By||'' })); },
    approveTimeRequest: p => { const ap=staffById(p.staffId)||{}; const r=(M.attendanceReq||[]).find(x=>x.ReqID===p.reqId); if(!r)fail('NOT_FOUND','ไม่พบคำขอ');
      if(String(r.Status).toUpperCase()!=='PENDING_LEADER')fail('BAD_STATE','ไม่ได้รออนุมัติจากหัวหน้า');
      if(ap.PositionLevel!=='Leader'&&!adminLike_(ap))fail('NO_PERMISSION','เฉพาะหัวหน้าครู');
      const yes=p.decision==='approve'; r.Step1By=ap.NameTH||ap.Name; r.Step1Status=yes?'Approved':'Rejected'; r.Status=yes?'PENDING_ADMIN':'REJECTED';
      r.Step1At=stampLocal(); if(p.reason) r.DecisionNote=String(p.reason).slice(0,200);
      logAct('approveTimeRequest',r.ReqID,(yes?'อนุมัติขั้นหัวหน้า':'ไม่อนุมัติ')+' '+r.Type+' '+r.Date+' '+r.RequestTime,actorOf(p));
      return {reqId:r.ReqID,status:r.Status}; },
    confirmTimeRequest: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const r=(M.attendanceReq||[]).find(x=>x.ReqID===p.reqId); if(!r)fail('NOT_FOUND','ไม่พบคำขอ');
      const done=String(r.Status).toUpperCase();
      if(done==='APPROVED'||done==='REJECTED') fail('BAD_STATE','คำขอนี้ตัดสินไปแล้ว');
      const yes=p.decision==='approve';
      // An admin may settle a request still sitting with the head teacher — but the record must say
      // so, or the sheet would claim a step-1 approval that never happened.
      if(done==='PENDING_LEADER'){ r.Step1By=(ap.NameTH||ap.Name)+' (แอดมินอนุมัติแทน)'; r.Step1Status=yes?'Approved':'Rejected'; }
      r.Step2By=ap.NameTH||ap.Name; r.Step2Status=yes?'Approved':'Rejected'; r.Status=yes?'APPROVED':'REJECTED';
      r.Step2At=stampLocal(); if(done==='PENDING_LEADER') r.Step1At=r.Step1At||r.Step2At;
      if(p.reason) r.DecisionNote=String(p.reason).slice(0,200);
      if(yes) applyTimeRequest_(r);
      logAct('confirmTimeRequest',r.ReqID,r.Type+' '+r.Date+' '+r.RequestTime+(done==='PENDING_LEADER'?' (ข้ามขั้นหัวหน้า)':''),actorOf(p));
      return {reqId:r.ReqID,status:r.Status}; },

    // ========== prepayment (advance tuition with discount) ==========
    // Advance-tuition discount tiers (school policy): 2→5% · 3→10% · 6→15% · 12→20%.
    // amount = monthlyPlanPrice × months × (100 − discount)/100. e.g. plan 6,900/mo:
    //   2mo 5% = 13,110 (6,555/mo) · 3mo 10% = 18,630 (6,210/mo) · 6mo 15% = 35,190 (5,865/mo) · 12mo 20% = 66,240 (5,520/mo).
    // Advance-tuition tiers are the school's own pricing, so they live in SCHOOL_CONFIG (PrepayTiers)
    // and are edited from the Packages screen — they used to be hard-coded here, which meant a change
    // of policy needed a release. Defaults match the school's current sheet: 3→5% · 6→10% · 12→15%.
    prepayTiers: () => prepayTiers_(),
    /* 🧾 THE SCHOOL'S USUAL EXTRA ITEMS (ค่าแรกเข้า · มัดจำ · ค่าอุปกรณ์ · ส่วนลด …), with the amount the
     * ผอ. set — a shortcut on the first-bill screen, nothing more: tapping one fills a line the admin can
     * still change or delete, and nothing is ever billed from this list on its own. Stored as JSON in
     * SCHOOL_CONFIG.ChargePresets (setSchoolConfig). Read leniently: a row without a name or with a
     * non-positive amount is dropped rather than shown as a ฿0 line someone might send. */
    chargePresets: () => { let v=cfg.ChargePresets;
      if(typeof v==='string'){ try{ v=v.trim()?JSON.parse(v):[]; }catch(e){ v=[]; } }
      return (Array.isArray(v)?v:[]).map(x=>({ label:String((x&&x.label)||'').trim().slice(0,80),
          amount:Math.round(Math.abs(Number(x&&x.amount)||0)*100)/100, discount:!!(x&&x.discount) }))
        .filter(x=>x.label && x.amount>0).slice(0,20); },
    savePrepayTiers: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const tiers=(Array.isArray(p.tiers)?p.tiers:[]).map(x=>({months:Number(x.months)||0,discount:Math.max(0,Math.min(100,Number(x.discount)||0))}))
        .filter(x=>x.months>0).sort((a,b)=>a.months-b.months);
      if(!tiers.length)fail('BAD_INPUT','ต้องมีอย่างน้อย 1 ระดับ');
      cfg.PrepayTiers=tiers; logAct('savePrepayTiers','',tiers.map(t=>t.months+'ด -'+t.discount+'%').join(' · '),actorOf(p));
      return {ok:true,tiers}; },
    prepayDiscount: m => { const t=prepayTiers_().find(x=>Number(x.months)===Number(m)); return t?Number(t.discount)||0:0; },
    // create a PENDING prepay charge (summarized on the payment screen) — paid via QR + slip like the monthly bill
    prepay: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      /* THE SCHOOL CAN CLOSE THIS (2026-09-02). Checked HERE and not only on the parent's screen:
       * hiding a button is a suggestion, and the payable this creates commits the school to a
       * discount for up to a year. Default ON — it is how the school has always worked, and turning
       * a paying channel off by accident is the more expensive mistake. */
      if(String(cfg.ParentPrepayEnabled==null?'true':cfg.ParentPrepayEnabled).toLowerCase()!=='true')
        fail('PREPAY_OFF','ขณะนี้โรงเรียนปิดการชำระล่วงหน้าไว้ — กรุณาติดต่อโรงเรียน');
      const months=Number(p.months); const plan=studentPlan(s); const monthly=Number(plan.price||0);
      if(!(months>0)) fail('BAD_INPUT','ระบุจำนวนเดือนที่ชำระล่วงหน้า');
      // An Admin may price a one-off deal (e.g. 2 months at 10% this month only); a parent may only
      // pick a published tier. Whatever is agreed is FROZEN onto the record below, so changing the
      // tier table later never re-prices a payment that has already been quoted or made.
      // On GAS the session role is stamped onto the payload for everyone EXCEPT an Admin (who is
      // returned untouched), so an absent role plus a staffId that resolves to an Admin is the Admin
      // path. A parent always arrives with role='Parent', so they can never reach it.
      const admin = (function(){ const r=String(p.role||'');
        if(r==='Admin') return true;
        if(r) return false;                       // any other stamped role is explicitly not an Admin
        const ap=p.staffId?staffById(p.staffId):null;
        return !!(ap && (ap.PositionLevel==='Admin'||ap.Role==='Admin')); })();
      let disc;
      if(admin && p.discount!=null && p.discount!==''){ disc=Math.max(0, Math.min(100, Number(p.discount)||0)); }
      else { disc=H.prepayDiscount(months);
        if(!disc) fail('BAD_INPUT','เลือกจำนวนเดือนที่ชำระล่วงหน้า ('+prepayTiers_().map(t=>t.months).join(', ')+' เดือน)'); }
      // Advance payment is priced off the student's monthly plan price — it MUST be set, or the amount is meaningless.
      if(!(monthly>0)) fail('NO_PLAN_PRICE','นักเรียนคนนี้ยังไม่ได้ตั้งแผนการเรียน/ราคาต่อเดือน — กรุณาให้แอดมินตั้งค่าแผนก่อนชำระล่วงหน้า');
      const gross=monthly*months; const amount=Math.round(gross*(100-disc)/100);
      const start=p.startMonth||todayLocal().slice(0,7); const covered=[]; let [y,mo]=start.split('-').map(Number);
      for(let i=0;i<months;i++){ covered.push(y+'-'+String(mo).padStart(2,'0')); mo++; if(mo>12){mo=1;y++;} }
      const rec={PrepayID:nextSeqId_(M.prepayments,'PrepayID','PP',0),StudentID:p.studentId,Months:months,Discount:disc,Gross:gross,Amount:amount,Covered:covered,Status:'UNPAID',SlipUrl:'',SlipAmount:0,Date:todayLocal()};
      M.prepayments.push(rec); return rec; },
    // attach prepay slip → records a PAYMENT_SLIPS row, prepay → PENDING_VERIFY (Admin confirms per slip)
    payPrepay: p => recordSlip_('prepay', p.prepayId, p),
    /**
     * Admin corrects an advance payment.
     *  - NOT yet paid → everything: months, discount, and the month it starts from.
     *  - Already PAID → the START MONTH only. Which months a payment applies to is bookkeeping and
     *    does get entered wrong (a payment made on 31 July belongs to August, not July); re-pricing
     *    money that has already changed hands is not, and would turn a settled family into a debtor.
     */
    editPrepay: p => { const ap=staffById(p.staffId); if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const pp=(M.prepayments||[]).find(x=>x.PrepayID===p.prepayId); if(!pp)fail('NOT_FOUND','ไม่พบรายการชำระล่วงหน้า');
      const paid=String(pp.Status)==='PAID';
      if(paid && ((p.months!=null && Number(p.months)!==Number(pp.Months)) ||
                  (p.discount!=null && p.discount!=='' && Number(p.discount)!==Number(pp.Discount||0))))
        fail('ALREADY_PAID','รายการนี้ชำระแล้ว — แก้ได้เฉพาะเดือนที่มีผล ไม่สามารถแก้จำนวนเดือนหรือส่วนลด');
      const s=studentById(pp.StudentID)||{}; const monthly=Number(studentPlan(s).price||0);
      const months=(!paid && p.months!=null)?Math.max(1,Number(p.months)||0):Number(pp.Months);
      const disc=(!paid && p.discount!=null && p.discount!=='')?Math.max(0,Math.min(100,Number(p.discount)||0)):(Number(pp.Discount)||0);
      const start=ym(p.startMonth||(prepayCoveredMonths_(pp)[0])||todayLocal());
      if(!/^\d{4}-\d{2}$/.test(start))fail('BAD_INPUT','ระบุเดือนที่เริ่มมีผล');
      const covered=[]; let [y,mo]=start.split('-').map(Number);
      for(let i=0;i<months;i++){ covered.push(y+'-'+String(mo).padStart(2,'0')); mo++; if(mo>12){mo=1;y++;} }
      pp.Months=months; pp.Discount=disc; pp.Covered=covered;
      // the amount a PAID family actually transferred is never recalculated
      if(!paid){ if(!(monthly>0))fail('NO_PLAN_PRICE','นักเรียนคนนี้ยังไม่ได้ตั้งแพ็กเกจ/ราคาต่อเดือน');
        pp.Gross=monthly*months; pp.Amount=Math.round(pp.Gross*(100-disc)/100); }
      logAct('editPrepay',pp.PrepayID,(paid?'แก้เดือนที่มีผล ':'')+months+' เดือน -'+disc+'% = '+pp.Amount+' · '+covered[0]+' – '+covered[covered.length-1],actorOf(p));
      return pp; },
    cancelPrepay: p => { const i=M.prepayments.findIndex(x=>x.PrepayID===p.prepayId); if(i>=0&&M.prepayments[i].Status==='UNPAID')M.prepayments.splice(i,1); return {ok:true}; },
    prepayments: p => M.prepayments.filter(x=>x.StudentID===p.studentId),

    // ---- Admin payment verification (confirm slips) ----
    // Admin verify queue: one entry per bill/OT/prepay that has unverified slips OR is a cash notice.
    // Each entry carries its SUBMITTED slips (image + amount + SlipOK verified flag) + confirmed/outstanding.
    pendingPayments: () => { const nm=id=>{ const s=studentById(id)||{}; return {name:s.NameTH,nameEN:s.NameEN,nick:s.Nickname,nickEN:s.NicknameEN,class:s.Class}; };
      const out=[]; const add=(kind, rec, id, due, label)=>{
        const subs=paySlips_().filter(s=>s.RefKind===kind&&s.RefID===id&&s.Status==='SUBMITTED');
        const isCash = (rec.PaymentMethod==='cash') && (rec.Status==='PENDING_VERIFY');
        if(!subs.length && !isCash) return;
        const confirmed=sumSlips_(kind, id, ['CONFIRMED']);
        out.push(Object.assign({ kind, id, studentId:rec.StudentID, label, due, confirmedPaid:confirmed, outstanding:Math.max(0,due-confirmed),
          method:rec.PaymentMethod||'transfer', transactionDate:rec.TransactionDate||'', cash:isCash, slipAmount:subs.reduce((a,s)=>a+Number(s.Amount||0),0),
          slips: subs.map(s=>({ slipId:s.SlipID, amount:Number(s.Amount||0), url:s.Url, verified:s.Verified, receiver:s.Receiver, transRef:s.TransRef, transDate:s.TransDate||'', date:s.SubmittedDate })) }, nm(rec.StudentID))); };
      M.payments.filter(b=>b.Status==='PENDING_VERIFY'||b.Status==='PARTIAL').forEach(b=>add('bill', b, b.BillingID, billDue_(b), ym(b.Month)));
      M.otDaily.filter(o=>o.Status==='PENDING_VERIFY'||o.Status==='PARTIAL').forEach(o=>add('ot', o, o.OTID, Number(o.Amount||0), o.Date+' OT'));
      // extra charges are now their own payable → they must appear in the verify queue too
      M.studentCharges.forEach(c=>add('charge', c, c.ChargeID, Number(c.Amount||0), c.Label||'ค่าใช้จ่ายเพิ่มเติม'));
      M.prepayments.filter(pp=>pp.Status==='PENDING_VERIFY'||pp.Status==='PARTIAL').forEach(pp=>add('prepay', pp, pp.PrepayID, Number(pp.Amount||0), pp.Months+'mo ('+pp.Covered[0]+'→'+pp.Covered[pp.Covered.length-1]+')'));
      return out; },
    // Admin confirms a payment. paidDate = the actual payment date (defaults today); recorded for retro audit.
    confirmPayment: p => { const paid=p.paidDate||todayLocal(); const method=p.method||'';
      if(p.kind==='bill'){ const b=M.payments.find(x=>x.BillingID===p.id); if(!b)fail('NOT_FOUND','ไม่พบบิล'); if(String(b.Status||'').toUpperCase()!=='PAID') b.ReceiptDate=todayLocal(); b.Status='PAID'; b.PaidDate=paid; if(method)b.PaymentMethod=method; b.VerifiedStatus='CONFIRMED'; b.VerifiedBy=p.adminId||'admin';
        logAct('confirmPayment',b.BillingID,'ยืนยัน ('+(b.PaymentMethod||'transfer')+') '+b.SlipAmount+' จ่าย '+paid,actorOf(p)); return b; }  // bill = tuition only; no OT cascade
      if(p.kind==='ot'){ const o=M.otDaily.find(x=>x.OTID===p.id); if(!o)fail('NOT_FOUND','ไม่พบ OT'); o.Status='PAID'; o.PaidDate=paid; if(method)o.PaymentMethod=method; o.VerifiedStatus='CONFIRMED'; logAct('confirmPayment',o.OTID,'ยืนยัน ('+(o.PaymentMethod||'transfer')+') '+o.Amount+' จ่าย '+paid,actorOf(p)); return o; }
      if(p.kind==='charge'){ const c=M.studentCharges.find(x=>x.ChargeID===p.id); if(!c)fail('NOT_FOUND','ไม่พบรายการ'); c.Status='PAID'; c.PaidDate=paid; if(method)c.PaymentMethod=method; c.VerifiedStatus='CONFIRMED'; logAct('confirmPayment',c.ChargeID,'ยืนยัน ('+(c.PaymentMethod||'transfer')+') '+c.Amount+' จ่าย '+paid,actorOf(p)); return c; }
      if(p.kind==='prepay'){ const pp=M.prepayments.find(x=>x.PrepayID===p.id); if(!pp)fail('NOT_FOUND','ไม่พบรายการ'); pp.Status='PAID'; pp.PaidDate=paid; if(method)pp.PaymentMethod=method; pp.VerifiedBy=p.adminId||'admin';
        // tuition-only: don't flip the covered bills to PAID — the payments handler credits tuition per month.
        logAct('confirmPayment',pp.PrepayID,'ยืนยันชำระล่วงหน้า (ค่าเทอม) ('+(pp.PaymentMethod||'transfer')+') '+pp.Amount+' จ่าย '+paid,actorOf(p)); return pp; }
      fail('BAD_KIND','ไม่ทราบประเภท'); },
    rejectPayment: p => {
      if(p.kind==='bill'){ const b=M.payments.find(x=>x.BillingID===p.id); if(b){b.Status='UNPAID';b.VerifiedStatus='REJECTED';b.SlipAmount=0;} }
      if(p.kind==='ot'){ const o=M.otDaily.find(x=>x.OTID===p.id); if(o){o.Status='UNPAID';o.VerifiedStatus='REJECTED';o.SlipAmount=0;} }
      if(p.kind==='prepay'){ const pp=M.prepayments.find(x=>x.PrepayID===p.id); if(pp){pp.Status='UNPAID';pp.VerifiedStatus='REJECTED';pp.SlipAmount=0;} }
      return {ok:true}; },

    // ========== announcements (popup + date/time window) ==========
    activeAnnouncements: () => { const on=v=>v===true||String(v).toUpperCase()==='TRUE'||v==='1';
      return M.announcements.filter(a=>on(a.Popup) && annPhase_(a)==='live')
        // most important first (Priority desc), then newest (StartDate/Date desc)
        .sort((a,b)=>(Number(b.Priority||0)-Number(a.Priority||0)) || String(ymd(b.StartDate||b.Date)).localeCompare(String(ymd(a.StartDate||a.Date)))); },

    // ========== injury / accident report (teacher / leader) ==========
    // file an individual injury report; pushes an Admin+Leader notification + activity-log row.
    submitInjury: p => { const s=studentById(p.studentId)||{};
      if(!p.studentId)fail('MISSING','กรุณาเลือกเด็กที่บาดเจ็บ');
      if(!Array.isArray(p.injuryTypes)||!p.injuryTypes.length)fail('MISSING','กรุณาเลือกชนิดการบาดเจ็บอย่างน้อย 1 ข้อ');
      /* THE INCIDENT CANNOT HAVE HAPPENED YET. "16:10 ของวันนี้ยังไม่ถึง" (2026-09-03) — a time in
       * the future is a typing slip every time, and on a document that may be read by a parent, an
       * insurer or an inspector it is worth refusing rather than storing. Past dates are fine: a
       * teacher catching up on yesterday is normal, and CreatedAt records when they actually did. */
      { const _d=ymd(p.date||todayLocal()), _t=String(p.time||timeLocal()).slice(0,5);
        const _now=todayLocal(), _nowT=timeLocal();
        if(_d>_now || (_d===_now && /^\d{2}:\d{2}$/.test(_t) && _t>_nowT))
          fail('FUTURE_TIME','เวลาที่เกิดเหตุยังมาไม่ถึง ('+_d+' '+_t+') — กรุณาตรวจสอบวันที่และเวลา'); }
      const id=nextSeqId_(M.injuryReports,'InjuryID','INJ-'+todayLocal().replace(/-/g,''),2);
      const rec={InjuryID:id,Date:p.date||todayLocal(),Time:p.time||timeLocal(),CenterName:p.centerName||cfg.SchoolName||'',
        AffiliationType:p.affiliationType||'',AffiliationOther:p.affiliationOther||'',District:p.district||'',
        RecorderName:p.recorderName||'',StudentID:p.studentId,ChildName:s.NameTH||p.childName||'',Sex:s.Gender||p.sex||'',
        AgeYears:p.ageYears!=null?p.ageYears:(s.DOB?Math.floor(ageMonths(s.DOB)/12):''),AgeMonths:p.ageMonths!=null?p.ageMonths:(s.DOB?ageMonths(s.DOB)%12:''),
        EduStatus:p.eduStatus||'',EduGrade:p.eduGrade||'',Narrative:p.narrative||'',CauseObject:p.causeObject||'',
        Witness:p.witness||'',Place:p.place||'',PlaceOther:p.placeOther||'',InjuryTypes:p.injuryTypes,TeacherID:p.staffId||'',NotifyParent:p.notifyParent?'YES':'',CreatedDate:todayLocal(),
        // ...and to the MINUTE, so "filed" and "happened" can be told apart
        CreatedAt:stampLocal(),
        // filed, not finished: หัวหน้าครู reads it first, then แอดมิน (see approveInjury)
        Status:'PENDING_LEADER',LeaderBy:'',LeaderAt:'',AdminBy:'',AdminAt:'',RejectReason:''};
      // a NEW record carries every column, blank when unused — an absent key reads back as
      // undefined and the report screen cannot tell "not shared" from "column missing"
      Object.assign(rec, {ShareJournal:'',Photo1:'',Photo2:'',Photo3:'',Wounds:'',
        TreatmentType:'',TreatmentPlaces:'',TreatmentPlaceOther:'',TreatmentBy:''}, injExtras_(p));
      M.injuryReports.push(rec);
      const nm=s.NameTH||p.childName||p.studentId;
      M.feed.unshift({id:'INJ-N'+M.injuryReports.length,text:'⚠️ บันทึกอุบัติเหตุ: '+nm+' ('+rec.InjuryTypes.length+' รายการ)',
        textEN:'⚠️ Injury logged: '+(s.NameEN||nm)+' ('+rec.InjuryTypes.length+' item(s))',time:rec.Time,roles:['Admin','Leader'],read:false,studentId:p.studentId,
        category:'emergency',ref:'injury|'+id});   // ref = deep link so tapping opens THIS report
      logAct('submitInjury',p.studentId,nm+' — types '+rec.InjuryTypes.join(','),actorOf(p));
      return {injuryId:id, status:rec.Status}; },

    /* ---- injury: two-step approval, like a leave request ------------------------------------
     * teacher files → หัวหน้าครู approves → แอดมิน approves → the record is final.
     *
     * The APPROVAL IS PAPERWORK, NOT A GATE ON TELLING PEOPLE. The emergency notification to admins,
     * leaders and (if ticked) the parents still goes out the moment the teacher saves — waiting for
     * a signature before saying a child is hurt would be indefensible. What the chain adds is that
     * the document sent to the authority has been read and agreed by two people.
     *
     * The report stays EDITABLE until it is final: the person who filed it and any leader/admin may
     * correct it while it is still moving, and an admin may correct, unlock or delete it at any
     * time. Each change is logged, because this is the record of an accident to a child.
     */
    approveInjury: p => { const ap=staffById(p.staffId)||{};
      const r=(M.injuryReports||[]).find(x=>String(x.InjuryID)===String(p.injuryId));
      if(!r)fail('NOT_FOUND','ไม่พบรายงานอุบัติเหตุ');
      const yes=p.decision==='approve', st=String(r.Status||'PENDING_LEADER').toUpperCase();
      const isAdmin=adminLike_(ap), isLeader=ap.PositionLevel==='Leader'||isAdmin;
      const stamp=stampLocal();
      if(st==='PENDING_LEADER'){
        if(!isLeader)fail('NO_PERMISSION','เฉพาะหัวหน้าครูหรือแอดมิน');
        r.LeaderBy=ap.NameTH||ap.StaffID||''; r.LeaderAt=stamp;
        r.Status=yes?'PENDING_ADMIN':'REJECTED';
      } else if(st==='PENDING_ADMIN'){
        if(!isAdmin)fail('NO_PERMISSION','เฉพาะแอดมิน');
        r.AdminBy=ap.NameTH||ap.StaffID||''; r.AdminAt=stamp;
        r.Status=yes?'APPROVED':'REJECTED';
      } else fail('ALREADY_RESOLVED','รายงานนี้ดำเนินการเรียบร้อยแล้ว');
      /* SENT BACK, AND THEN WHAT? Asked 2026-09-04: "ตีกลับแล้วรอขั้นตอนไหน มีอะไรแจ้งคุณครูไหม".
       * REJECTED used to be a dead end. Nobody told the teacher, and nothing carried the report
       * back into the queue — approveInjury refuses a REJECTED row (ALREADY_RESOLVED), so the only
       * way out was an ADMIN pressing unlockInjury. A head teacher asking for one correction could
       * park an accident report for ever without knowing it.
       * Now: who sent it back and when is recorded, the filer is told (the GAS wrapper writes their
       * 🔔 inbox row), and saving a correction re-enters the report at step 1 — see editInjury. */
      if(!yes){ r.RejectReason=String(p.reason||''); r.RejectBy=ap.NameTH||ap.StaffID||''; r.RejectAt=stamp;
        M.feed.unshift({id:'INJ-R'+r.InjuryID+'-'+stamp,text:'↩️ รายงานอุบัติเหตุถูกตีกลับให้แก้ไข: '+(r.ChildName||'')+(r.RejectReason?(' — '+r.RejectReason):''),
          textEN:'↩️ Injury report sent back for correction'+(r.RejectReason?(' — '+r.RejectReason):''),
          time:timeLocal(),roles:['Teacher','Leader','Admin'],staffId:r.TeacherID||'',read:false,
          category:'approval',ref:'injury|'+r.InjuryID}); }
      logAct('approveInjury',r.InjuryID,(yes?'อนุมัติ':'ตีกลับ')+' → '+r.Status,actorOf(p));
      return {injuryId:r.InjuryID, status:r.Status}; },

    /** Correct a report. Anyone involved while it is still moving; an admin whenever. */
    editInjury: p => { const ap=staffById(p.staffId)||{};
      const r=(M.injuryReports||[]).find(x=>String(x.InjuryID)===String(p.injuryId));
      if(!r)fail('NOT_FOUND','ไม่พบรายงานอุบัติเหตุ');
      const isAdmin=adminLike_(ap);
      const st=String(r.Status||'PENDING_LEADER').toUpperCase();
      if(!isAdmin){
        if(st==='APPROVED')fail('LOCKED','รายงานนี้อนุมัติครบแล้ว — ให้แอดมินปลดล็อกก่อนแก้ไข');
        const mine=String(r.TeacherID||'')===String(p.staffId);
        if(!mine && ap.PositionLevel!=='Leader')fail('NO_PERMISSION','แก้ไขได้เฉพาะผู้บันทึกหรือหัวหน้าครู');
      }
      const d=p.data||{};
      // whitelisted: the form's own fields. Status and the approval trail are NOT editable here.
      ['Date','Time','CenterName','AffiliationType','AffiliationOther','District','RecorderName',
       'ChildName','Sex','AgeYears','AgeMonths','EduStatus','EduGrade','Narrative','CauseObject',
       'Witness','Place','PlaceOther'].forEach(k=>{ if(d[k]!==undefined) r[k]=d[k]; });
      if(Array.isArray(d.InjuryTypes)&&d.InjuryTypes.length) r.InjuryTypes=d.InjuryTypes;
      if(d.NotifyParent!==undefined) r.NotifyParent=d.NotifyParent?'YES':'';
      // photos, the journal tick and page 2 — same normalisation as filing it (injExtras_).
      // These ride at the TOP level of the call (p.photos, p.wounds…), not inside p.data, so that
      // filing and editing send them in exactly the same shape.
      Object.assign(r, injExtras_(p));
      r.UpdatedBy=ap.NameTH||ap.StaffID||''; r.UpdatedAt=stampLocal();
      /* A CORRECTION TO A SENT-BACK REPORT IS THE RESUBMISSION. There is no second button to press,
       * because a report that has been corrected is exactly what the head teacher asked for and
       * leaving it parked at REJECTED is how it got lost. It re-enters at step 1 — the person who
       * sent it back reads it again — and RejectReason is KEPT as the record of why, shown as
       * history rather than as the current state. */
      if(st==='REJECTED'){ r.Status='PENDING_LEADER'; r.LeaderBy=''; r.LeaderAt=''; r.AdminBy=''; r.AdminAt='';
        r.ResubmittedAt=r.UpdatedAt;
        logAct('resubmitInjury',r.InjuryID,'แก้ไขแล้วส่งกลับเข้าคิว',actorOf(p)); }
      logAct('editInjury',r.InjuryID,'แก้ไขรายงาน',actorOf(p));
      return {injuryId:r.InjuryID, status:r.Status, resubmitted:st==='REJECTED'}; },

    /** Admin sends a finished report back for correction. */
    unlockInjury: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const r=(M.injuryReports||[]).find(x=>String(x.InjuryID)===String(p.injuryId));
      if(!r)fail('NOT_FOUND','ไม่พบรายงานอุบัติเหตุ');
      r.Status='PENDING_LEADER'; r.LeaderBy=''; r.LeaderAt=''; r.AdminBy=''; r.AdminAt=''; r.RejectReason='';
      r.UpdatedBy=ap.NameTH||ap.StaffID||''; r.UpdatedAt=stampLocal();
      logAct('unlockInjury',r.InjuryID,'ปลดล็อกให้แก้ไข',actorOf(p));
      return {injuryId:r.InjuryID, status:r.Status}; },

    deleteInjury: p => { const ap=staffById(p.staffId)||{};
      if(!adminLike_(ap))fail('NO_PERMISSION','เฉพาะแอดมิน');
      const i=(M.injuryReports||[]).findIndex(x=>String(x.InjuryID)===String(p.injuryId));
      if(i<0)fail('NOT_FOUND','ไม่พบรายงานอุบัติเหตุ');
      const r=M.injuryReports[i]; M.injuryReports.splice(i,1);
      logAct('deleteInjury',r.InjuryID,(r.ChildName||'')+' '+ymd(r.Date),actorOf(p));
      return {ok:true, injuryId:p.injuryId}; },

    /**
     * How many injury reports are waiting on THIS teacher — reports they filed that were sent back.
     *
     * A number small enough to hang on a nav icon, and cheap enough to fetch with the home screen.
     * Without it the only way to learn a report had been returned was to open the injury screen for
     * some other reason (asked 2026-09-05: "เพิ่ม Notification ... ที่ไอคอนอุบัติเหตุ").
     */
    injuryAlerts: p => { const id=String((p&&p.staffId)||'');
      const n=(M.injuryReports||[]).filter(r=>String(r.TeacherID||'')===id
        && String(r.Status||'').toUpperCase()==='REJECTED').length;
      return {rejected:n}; },
    /** Reports waiting for THIS person to act — the leader's queue, then the admin's. */
    pendingInjuries: p => { const ap=staffById(p&&p.staffId)||{};
      const isAdmin=adminLike_(ap), isLeader=ap.PositionLevel==='Leader'||isAdmin;
      if(!isLeader) return [];
      const want = isAdmin ? ['PENDING_LEADER','PENDING_ADMIN'] : ['PENDING_LEADER'];
      return (M.injuryReports||[])
        .filter(r=>want.indexOf(String(r.Status||'PENDING_LEADER').toUpperCase())>=0)
        .map(r=>{ const s=studentById(r.StudentID)||{};
          return Object.assign({nameEN:s.NameEN,nick:s.Nickname,className:s.Class},r); })
        .sort((a,b)=>(String(b.Date)+b.Time).localeCompare(String(a.Date)+a.Time)); },
    /**
     * The injury reports attached to one child's สมุดรายวัน for one day — the parent's view.
     *
     * ONLY the ones the teacher ticked to share. A report kept in the system is for the school and
     * the authority; putting it in front of the family anyway would break the promise the tick makes.
     * Approval is deliberately NOT required: the tick means "tell the parents", and a family waiting
     * on two signatures to hear their child was hurt is exactly what we refuse to build.
     * Narrative, photos and the day are shared; the official-form scaffolding is not.
     */
    journalInjuries: p => (M.injuryReports||[])
      .filter(r=>String(r.StudentID)===String(p.studentId) && ymd(r.Date)===ymd(p.date||todayLocal())
                 && String(r.ShareJournal||'').toUpperCase()==='YES')
      .map(r=>({injuryId:r.InjuryID, date:ymd(r.Date), time:r.Time||'', narrative:r.Narrative||'',
                types:r.InjuryTypes, place:r.Place||'', placeOther:r.PlaceOther||'',
                photos:[r.Photo1,r.Photo2,r.Photo3].filter(Boolean),
                treatmentType:r.TreatmentType||'', treatmentBy:r.TreatmentBy||''}))
      .sort((a,b)=>String(a.time).localeCompare(String(b.time))),
    // injury reports (Admin/teacher). Optional date OR month filter; newest first.
    injuryReports: p => M.injuryReports
      .filter(r=>!p||((!p.date||ymd(r.Date)===ymd(p.date)) && (!p.month||ym(r.Date)===ym(p.month))))
      .map(r=>{ const s=studentById(r.StudentID)||{}; return Object.assign({nameEN:s.NameEN,nick:s.Nickname,className:s.Class},r); })
      .sort((a,b)=>(String(b.Date)+b.Time).localeCompare(String(a.Date)+a.Time)),
    // one report, for the deep link from an emergency notification
    injuryReport: p => { const r=(M.injuryReports||[]).find(x=>String(x.InjuryID)===String(p.injuryId));
      if(!r)fail('NOT_FOUND','ไม่พบรายงานอุบัติเหตุ');
      const s=studentById(r.StudentID)||{}; const t=(M.staff||[]).find(x=>x.StaffID===r.TeacherID)||{};
      return Object.assign({nameEN:s.NameEN,nick:s.Nickname,className:s.Class,
        teacherName:t.NameTH||t.Name||'',teacherNick:t.Nickname||''},r); },
    /**
     * Monthly injury summary: how many, and broken down by injury type and by class, so the school
     * can see whether one classroom or one kind of accident keeps recurring. Types are stored as the
     * numeric codes of the official แบบบันทึกการบาดเจ็บ form; the labels live in the client.
     */
    injurySummary: p => { const month=ym(p&&p.month||todayLocal());
      const rows=(M.injuryReports||[]).filter(r=>ym(r.Date)===month);
      const byType={}, byClass={}, byDay={};
      rows.forEach(r=>{ const s=studentById(r.StudentID)||{};
        let types=r.InjuryTypes; if(typeof types==='string'){ try{types=JSON.parse(types);}catch(e){ types=String(types).split(/[,\s]+/).filter(Boolean); } }
        (Array.isArray(types)?types:[]).forEach(n=>{ byType[n]=(byType[n]||0)+1; });
        const cl=s.Class||r.EduGrade||'—'; byClass[cl]=(byClass[cl]||0)+1;
        const d=ymd(r.Date); byDay[d]=(byDay[d]||0)+1; });
      const asList=o=>Object.keys(o).map(k=>({key:k,count:o[k]})).sort((a,b)=>b.count-a.count||String(a.key).localeCompare(String(b.key)));
      return {month, total:rows.length, students:Object.keys(rows.reduce((a,r)=>(a[r.StudentID]=1,a),{})).length,
        byType:asList(byType), byClass:asList(byClass), byDay:asList(byDay),
        reports:rows.map(r=>{ const s=studentById(r.StudentID)||{};
          return {injuryId:r.InjuryID,date:ymd(r.Date),time:r.Time,studentId:r.StudentID,
            name:s.NameTH||r.ChildName||'',nick:s.Nickname||'',className:s.Class||'',
            // when the report REACHED the school, which is a different question from when the
            // incident happened — the summary list prints it whenever the two are not the same day
            filedAt:String(r.CreatedAt||''),
            // where the report has got to in the teacher → หัวหน้าครู → แอดมิน chain, so the list can
            // say which ones are still waiting on somebody
            status:String(r.Status||''),
            types:r.InjuryTypes,narrative:r.Narrative||''}; })
          .sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time))}; },

    // ========== PCHI insurance member form ==========
    // Banks always come from the embedded reference list (cfg is SEED-only in gas mode), so the
    // dropdown is identical in mock and on GAS.
    insuranceOptions: () => Object.assign({}, cfg.Insurance||{}, {Banks: INSURANCE_BANKS}),
    // status for a student: has the insurance form been filled? (one record per student / NationalID)
    insuranceStatus: p => { const s=studentById(p.studentId)||{};
      const rec=M.insurancePCHI.find(x=>x.StudentID===p.studentId || (s.NationalID&&String(x.NationalID)===String(s.NationalID)))||null;
      return {studentId:p.studentId, filled:!!rec, record:rec,
        /* THE POLICY THE SCHOOL BOUGHT, carried on the answer the parent already asks for.
         *
         * Asked 2026-09-12: "ผู้ปกครองสามารถดูได้ และนำไปใช้เบิกประกันหรือทำธุรกรรมเองได้". A family
         * at a hospital counter needs the policy number and the sum insured, and until now those
         * lived in an email nobody could find. It rides on insuranceStatus rather than getting a
         * route of its own because the parent's insurance screen already calls this one — a second
         * action would be another ~7 seconds on Apps Script for data of the same size.
         *
         * It is NOT the PCHI record above. That is the enrolment form a family fills in FOR an
         * insurer; this is the finished contract, typed in by the admin and read-only to everyone
         * else. Two different things that both answer to the word "ประกัน", so they are named apart. */
        policy: studentPolicy_(s),
        student:{name:s.NameTH,nameEN:s.NameEN,nationalId:s.NationalID,gender:s.Gender,dob:s.DOB}}; },
    // Parent submits the insurance form and may CORRECT it at any time afterwards (2026-08-29) — the
    // facts change, and a mistyped claim account number used to be permanent. แผนประกัน and
    // วันมีผลบังคับ stay the school's: they are stripped from a parent's patch, never from an admin's.
    // Insurance data is written ONLY here (INSURANCE_PCHI sheet).
    submitInsurance: p => { const s=studentById(p.studentId); if(!s)fail('NOT_FOUND','ไม่พบนักเรียน');
      const existing=M.insurancePCHI.find(x=>x.StudentID===p.studentId || (s.NationalID&&String(x.NationalID)===String(s.NationalID)));
      const by=actorOf(p); const d=Object.assign({}, p.data||{});
      if(existing && !p.adminEdit){ delete d.Plan; delete d.EffectiveDate; }
      const base={ StudentID:p.studentId, InsuredName:d.InsuredName||s.NameEN||s.NameTH, InsuredLastName:d.InsuredLastName||'',
        Gender:d.Gender|| (s.Gender==='M'?'Male':s.Gender==='F'?'Female':''), NationalID:d.NationalID||s.NationalID, DOB:d.DOB||s.DOB,
        MemberStatus:d.MemberStatus||'Child', CompanyName:cfg.InsuranceCompanyName||(cfg.Insurance&&cfg.Insurance.CompanyName)||'', PolicyNo:cfg.InsurancePolicyNo||'' };
      if(existing){ Object.assign(existing, d, base, {UpdatedBy:by.name||by.id, UpdatedDate:todayLocal()});
        if(!p.adminEdit) M.feed.unshift({id:'INS-U'+M.insurancePCHI.length,text:'🛡️ ผู้ปกครองแก้ไขข้อมูลประกัน: '+(s.NameTH||p.studentId),textEN:'🛡️ Insurance form edited: '+(s.NameEN||p.studentId),time:timeLocal(),roles:['Admin'],read:false,studentId:p.studentId});
        logAct('updateInsurance',p.studentId,(s.NameTH||p.studentId),by); return {ok:true, updated:true, record:existing}; }
      const rec=Object.assign({InsuranceID:nextSeqId_(M.insurancePCHI,'InsuranceID','INS',3)}, d, base,
        {FilledBy:by.name||by.id, FilledByRole:by.role||'Parent', FilledDate:todayLocal()});
      M.insurancePCHI.push(rec);
      M.feed.unshift({id:'INS-N'+M.insurancePCHI.length,text:'🛡️ ผู้ปกครองกรอกข้อมูลประกัน: '+(s.NameTH||p.studentId),textEN:'🛡️ Insurance form filled: '+(s.NameEN||p.studentId),time:timeLocal(),roles:['Admin'],read:false,studentId:p.studentId});
      logAct('submitInsurance',p.studentId,(s.NameTH||p.studentId),by);
      return {ok:true, updated:false, record:rec}; },
    // Admin: every active student with insurance filled/not-filled + the record
    // the nickname is the headline on every parent-facing list in this app; this one printed the
    // full legal name and nothing else, which is not how anybody at the school refers to a child
    insuranceList: () => activeStudents().map(s=>{ const rec=M.insurancePCHI.find(x=>x.StudentID===s.StudentID)||null;
      return {studentId:s.StudentID, name:s.NameTH, nameEN:s.NameEN, nick:s.Nickname, nickEN:s.NicknameEN,
              nationalId:s.NationalID, class:s.Class, filled:!!rec, record:rec}; }),
    // Admin edit/override (bypasses the once-only rule)
    saveInsuranceAdmin: p => H.submitInsurance(Object.assign({adminEdit:true}, p)),

    // ========== SlipOK slip verification (GAS deploy) ==========
    // In 'gas' mode this routes to the backend which POSTs the slip to SlipOK_Url with SlipOK_ApiKey and returns the
    // verified amount/ref. In mock mode it's unavailable → UI falls back to the in-browser BarcodeDetector reader.
    verifySlip: p => ({ ok:false, available:false, provider:'SlipOK', note:'SlipOK runs at GAS deploy; using local QR reader in mock mode' }),

    // ========== admin daily report ==========
    dailyReport: () => { const d=H.dashboard(); const abs2=H.absenceReport({minDays:2}); const abs5=H.absenceReport({minDays:5});
      // carry the nickname through — the daily report shows staff by nickname like everywhere else
      const lateStaff=d.staff.filter(s=>s.late>0).map(s=>({name:s.name,nameEN:s.nameEN,nick:s.nick,nickEN:s.nickEN,late:s.late}));
      const totals=d.classes.reduce((a,c)=>({in:a.in+c.in,out:a.out+c.out,leave:a.leave+c.leave,absent:a.absent+c.absent,total:a.total+c.total}),{in:0,out:0,leave:0,absent:0,total:0});
      const injuries=H.injuryReports({date:todayLocal()}); // today's injuries → shown + flagged in the report
      return {date:todayLocal(), classes:d.classes, totals, lateStaff, absent2:abs2, absent5:abs5, injuries}; },
  };

  return { H: H, ageMonths: ageMonths };
}

// Make available to GAS global scope (no-op in the browser where it's already global via <script>).
if (typeof module !== 'undefined' && module.exports) module.exports = { createAtomAPI };
