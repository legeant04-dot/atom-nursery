/**
 * Staff.gs — in-place STAFF writes (Admin CRUD).
 * ------------------------------------------------------------------
 * These override the engine's saveStaff/deleteStaff (which rewrite the WHOLE
 * staff collection on persist — a single short read there wipes every other row).
 * Here each edit touches ONLY its own row (updateRow_ / deleteRow / appendObject_),
 * so an edit can never delete other staff. The form sends NameTH; the sheet column
 * is Name — map it here.
 * ------------------------------------------------------------------
 */
/**
 * "Nursery 1,Nursery 2,Nursery Premium,Nursery 3,Nursery 1,Nursery 2,…" — ครูลิน's real row.
 *
 * An older A_classOptions handed the checkbox a COMMA-JOINED value, so one tick wrote the whole
 * list and a second save doubled it. The client dedupes on the way out now, but a row that is
 * already doubled stays doubled until somebody happens to re-save it, and nothing stopped a future
 * client from doing it again. Normalising HERE — the one place every staff write passes through —
 * repairs the row on the next save and closes the door behind it. '*' (all departments) is a
 * sentinel, not a list, so it is left alone.
 */
function deptNorm_(v) {
  var s = String(v == null ? '' : v).trim();
  if (s === '*' || !s) return s;
  var seen = {}, keep = [];
  s.split(',').forEach(function (x) {
    var n = String(x).trim();
    if (n && !seen[n]) { seen[n] = 1; keep.push(n); }
  });
  return keep.join(',');
}

/* ---- EMAIL, THE SECOND WAY IN ------------------------------------------------------------------
 *
 * An email is about to become a KEY: sign in with Google, and whoever owns that address is handed
 * that person's account. Two things follow from that, and both are enforced here rather than in a
 * form, because every write to a PARENTS or STAFF row passes through this file.
 *
 *   NORMALISED. "  Somchai@Gmail.com " and "somchai@gmail.com" are one address to Google and would
 *   be two different rows to a lookup. Stored lower-case and trimmed, always.
 *
 *   UNIQUE. This is the whole risk of the feature. Two parents sharing one Gmail — ordinary in Thai
 *   families — or an admin mistyping one character of a stranger's address, and the wrong person is
 *   shown someone else's child. So a duplicate is REFUSED at the moment of saving, when the person
 *   typing it is still there to fix it, instead of becoming a silent misrouting months later.
 *   Uniqueness is per sheet, not across both: a teacher whose own child attends resolves to their
 *   STAFF row exactly as they already do with LineUID (handleAuth reads STAFF first).
 */
/**
 * ONE LINE ACCOUNT, ONE RECORD — within a sheet.
 *
 * handleAuth finds a person by LineUID. Two rows on the same sheet carrying one uid means which
 * account they land on depends on which row happens to come first, which is not a rule anybody
 * chose. It is a live risk the moment somebody moves a uid from one record to another — the second
 * half of that job is easy to forget, and nothing said anything.
 *
 * DELIBERATELY PER SHEET, not across all three: a teacher whose own child attends may genuinely be
 * both a STAFF row and a PARENTS row with the same LINE account, and handleAuth's own order already
 * decides that case. Refusing it here would break a record the school legitimately has.
 */
function lineUidGuard_(sh, uid, idField, ownId) {
  var u = String(uid == null ? '' : uid).trim();
  if (!u) return '';                                       // clearing it is always allowed
  var clash = findObject_(sh, function (r) {
    return String(r.LineUID || '').trim() === u && String(r[idField] || '') !== String(ownId || '');
  });
  if (clash) {
    throw apiError_('LINE_UID_TAKEN', 'LINE ID นี้ถูกใช้กับ ' + (clash.Name || clash.NameEN || clash[idField]) +
      ' แล้ว — ต้องลบออกจากรายการนั้นก่อน มิฉะนั้นระบบจะไม่รู้ว่าควรพาเข้าบัญชีไหน');
  }
  return u;
}
function normEmail_(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
function validEmail_(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }
/** throws if `email` is already on another row of `sh`; returns the normalised value */
function emailGuard_(sh, email, idField, ownId) {
  var e = normEmail_(email);
  if (!e) return '';                                       // clearing it is always allowed
  if (!validEmail_(e)) throw apiError_('BAD_INPUT', 'รูปแบบอีเมลไม่ถูกต้อง: ' + email);
  var clash = findObject_(sh, function (r) {
    return normEmail_(r.Email) === e && String(r[idField] || '') !== String(ownId || '');
  });
  if (clash) throw apiError_('EMAIL_TAKEN', 'อีเมล ' + e + ' ถูกใช้กับ ' + (clash.Name || clash.NameEN || clash[idField]) + ' แล้ว — อีเมลหนึ่งใช้ได้กับคนเดียวเท่านั้น');
  return e;
}

function handleSaveStaff(p) {
  p = p || {};
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  try { ensureColumns_(sh, ['NicknameEN', 'Classes', 'CanClassOrg', 'CanFoodMenu', 'BankName', 'BankAccount', 'ContributionOpening',
    'StartDate', 'EndDate', 'EndReason', 'EndRemark', 'Email', 'GoogleSub',
    // education (2026-09-12) — without the column, writeRows_/updateRow_ drop the field in silence
    'Education', 'EduMajor', 'EduGradDate',
    // ...and this person's own leave entitlement (2026-09-14), same rule
    'LeaveQuota',
    // ...and "works here, the school does not pay them" (2026-09-29) — a private housekeeper, and
    // the system accounts. Read by noPayroll_ in the engine; payroll is the only thing that reads
    // it. Without the column writeRows_/updateRow_ drop the field in silence, which is how a flag
    // that decides whether somebody appears in the payroll list would quietly never save.
    'NoPayroll',
    // ...and this person's own week + OT switch/rate (2026-12-11, docs/STAFF_SCHEDULE_SPEC.md)
    'WorkDays', 'WorkStartTime', 'WorkEndTime', 'WorkStartDate', 'WorkSkipBigCleaning', 'EnableOT', 'OTRate']); } catch (e) {}
  var d = p.data || {};
  var badWork = atomStaffWorkPatch_(d);                     // shared with the engine's saveStaff
  if (badWork) throw apiError_('BAD_INPUT', badWork);
  if (d.Email !== undefined) d.Email = emailGuard_(sh, d.Email, 'StaffID', p.staffId);
  if (d.LineUID !== undefined) d.LineUID = lineUidGuard_(sh, d.LineUID, 'StaffID', p.staffId);
  var row = {};
  for (var k in d) { if (d.hasOwnProperty(k)) row[k] = d[k]; }
  if (d.NameTH !== undefined) row.Name = d.NameTH;         // sheet column is Name (engine alias Name->NameTH)
  delete row.NameTH;
  if (row.Department !== undefined) row.Department = deptNorm_(row.Department);
  if (row.Classes !== undefined) row.Classes = deptNorm_(row.Classes);

  if (p.staffId) {                                          // edit existing — patch one row only
    var st = findObject_(sh, function (s) { return String(s.StaffID) === String(p.staffId); });
    if (!st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + p.staffId);
    updateRow_(sh, st._row, row);
    staffCacheBust_();
    return { ok: true, staffId: p.staffId };
  }
  var id = nextId_(sh, 'StaffID', 'STF', 3);                // new staff
  row.StaffID = id;
  if (!row.Role) row.Role = 'Teacher';
  if (!row.Status) row.Status = 'ACTIVE';
  appendObject_(sh, row);
  staffCacheBust_();
  return { ok: true, staffId: id };
}

/**
 * A staff member leaves — or comes back.
 *
 * Deleting the row would take their payroll history, attendance and leave with it, and those must
 * survive: the school still has to be able to answer questions about a month someone was paid for.
 * So the record STAYS and only Status changes, with the date and reason recorded next to it. Coming
 * back is then a single toggle, with nothing to re-enter.
 *
 * p: { staffId, endDate, reason, remark, adminId } | { staffId, restore:true, adminId }
 */
var STAFF_END_REASONS_ = ['ไม่ผ่านการทดลองงาน', 'ลาออก', 'ให้ออก'];
function handleSetStaffEnd(p) {
  p = p || {};
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  try { ensureColumns_(sh, ['EndDate', 'EndReason', 'EndRemark']); } catch (e) {}
  var st = findObject_(sh, function (s) { return String(s.StaffID) === String(p.staffId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + p.staffId);

  if (p.restore) {
    updateRow_(sh, st._row, { Status: 'ACTIVE', EndDate: '', EndReason: '', EndRemark: '' });
    staffCacheBust_();
    try { logAuditHr(p.adminId || 'admin', 'STAFF_RESTORE', 'STAFF', String(p.staffId)); } catch (e) {}
    return { ok: true, staffId: p.staffId, status: 'ACTIVE' };
  }
  var reason = String(p.reason || '');
  if (STAFF_END_REASONS_.indexOf(reason) < 0) throw apiError_('BAD_INPUT', 'กรุณาเลือกเหตุผลการสิ้นสุดการทำงาน');
  var end = String(p.endDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) throw apiError_('BAD_INPUT', 'กรุณาระบุวันสิ้นสุดการทำงาน');
  /**
   * A LAST WORKING DAY, not "remove now".
   *
   * An admin told on the 11th that someone leaves on the 30th has to be able to record it on the
   * 11th — with the reason and the remark, while it is fresh — without that person vanishing from
   * the roster for the nineteen days they are still turning up, still clocking in and still being
   * paid. So the record is written today and the status flips ON the date, not at save time.
   * Reading it is what makes that happen (staffEnded_ in the engine treats "EndDate has passed" as
   * ended), so nothing depends on a trigger running that day.
   */
  var today = dateStr_(new Date());
  var due = end < today;                     // the last working day still counts as working
  var patch = { EndDate: end, EndReason: reason, EndRemark: String(p.remark || '') };
  if (due) patch.Status = 'INACTIVE';
  updateRow_(sh, st._row, patch);
  staffCacheBust_();
  try { logAuditHr(p.adminId || 'admin', due ? 'STAFF_END' : 'STAFF_END_SCHEDULED', 'STAFF', String(p.staffId) + ' ' + end + ' ' + reason); } catch (e) {}
  return { ok: true, staffId: p.staffId, status: due ? 'INACTIVE' : 'ACTIVE',
    endDate: end, reason: reason, scheduled: !due };
}

// Staff edits their OWN record — whitelisted fields, in-place. staffId is injected by applyIdentity_
// (teacher/leader can only ever be themselves; admin may target another from the manage screen).
function handleSaveStaffSelf(p) {
  p = p || {};
  if (!p.staffId) throw apiError_('NO_SESSION', 'ต้องเข้าสู่ระบบใหม่');
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  var st = findObject_(sh, function (s) { return String(s.StaffID) === String(p.staffId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + p.staffId);
  /* Keep identical to the whitelist in webapp/engine.js saveStaffSelf, and read the long note there
   * for why each excluded field is excluded. 'Name' is the SHEET column for NameTH — mapped below,
   * the same way handleSaveStaff does it. Education/EduMajor/EduGradDate joined on 2026-09-12: a
   * qualification is a personal detail, not pay, hours or a permission. */
  var d = p.data || {}, WHITE = ['NameTH', 'NameEN', 'Nickname', 'NicknameEN', 'Phone', 'DOB', 'Photo', 'Email',
    'Education', 'EduMajor', 'EduGradDate'];
  var row = {};
  WHITE.forEach(function (k) { if (d[k] !== undefined) row[k] = d[k]; });
  if (row.NameTH !== undefined) { row.Name = row.NameTH; delete row.NameTH; }
  if (row.Name !== undefined && !String(row.Name).trim()) throw apiError_('BAD_INPUT', 'กรุณากรอกชื่อ-นามสกุล');
  try { ensureColumns_(sh, ['Education', 'EduMajor', 'EduGradDate']); } catch (e) {}
  if (row.Email !== undefined) {
    try { ensureColumns_(sh, ['Email', 'GoogleSub']); } catch (e) {}
    row.Email = emailGuard_(sh, row.Email, 'StaffID', p.staffId);
  }
  /* LEAVE A TRAIL — the same line the engine writes, because THIS is the handler that runs.
   *
   * v378 added NameTH to the whitelist and an audit line, in webapp/engine.js. Neither reached the
   * school: this route SHADOWS the engine (see the header of Code.gs), so the engine's copy is only
   * ever exercised by the test suite and by mock mode. The suite went green on a change that did
   * nothing on live. Anything added to one of these two must be added to the other, and
   * tools/test_staff_profile.js now fails if the whitelists drift apart. */
  var moved = [];
  ['Name', 'NameEN', 'Nickname', 'NicknameEN', 'Phone', 'DOB', 'Email', 'Education', 'EduMajor', 'EduGradDate']
    .forEach(function (k) {
      if (row[k] === undefined) return;
      if (String(st[k] == null ? '' : st[k]) !== String(row[k] == null ? '' : row[k])) moved.push(k === 'Name' ? 'NameTH' : k);
    });
  updateRow_(sh, st._row, row);
  staffCacheBust_();
  // Photo is deliberately not watched: it is a fresh Drive URL on every upload and would report a
  // change each time somebody re-picked the same picture.
  if (moved.length) { try { logAuditHr(p.staffId, 'SAVE_STAFF_SELF', 'STAFF', 'แก้ไขข้อมูลส่วนตัว: ' + moved.join(', ')); } catch (e) {} }
  return { ok: true, staffId: p.staffId, changed: moved };
}

// Toggle a staff's check-in requirement in place (the engine version rewrote the whole STAFF sheet).
function handleSetRequireCheckin(p) {
  p = p || {};
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  var st = findObject_(sh, function (s) { return String(s.StaffID) === String(p.staffId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + p.staffId);
  updateRow_(sh, st._row, { RequireCheckin: !!p.value });
  staffCacheBust_();
  return { staffId: p.staffId, value: !!p.value };
}

function handleDeleteStaff(p) {
  p = p || {};
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  var st = findObject_(sh, function (s) { return String(s.StaffID) === String(p.staffId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + p.staffId);
  sh.deleteRow(st._row);
  staffCacheBust_();
  return { ok: true };
}

function staffCacheBust_() {
  try { CacheService.getScriptCache().removeAll(['col:STAFF', 'rows:STAFF']); } catch (e) {}
}

// ---- in-place STUDENT / PARENT writes (same wipe-safety as staff) ----
function recCacheBust_(sheetName) { try { CacheService.getScriptCache().removeAll(['col:' + sheetName, 'rows:' + sheetName]); } catch (e) {} }
function mapName_(d) { var row = {}; for (var k in d) { if (d.hasOwnProperty(k)) row[k] = d[k]; } if (d.NameTH !== undefined) { row.Name = d.NameTH; delete row.NameTH; } return row; }

function handleSaveStudent(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  // per-student OT rate + schedule + OT-free cutoff + parent note + monthly discount, and how the
  // FIRST month is charged when the child starts mid-month (ProrateMode/ProrateAmount)
  try { ensureColumns_(sh, ['OTRate', 'StartTime', 'EndTime', 'OTGraceUntil', 'RateNote', 'DiscountAmount', 'DiscountUnit',
    'ProrateMode', 'ProrateAmount', 'PauseFrom', 'PauseTo', 'PauseReason',
    // the day of the month this family pays on — writeRows_ drops a field with no column, silently
    'BillingDay',
    // ...and the same is true of this one: without the column, ticking the box would appear to save
    // and change nothing at all, which on a safety rule is the worst of the three possible outcomes
    'GeoExempt',
    // ...and this one too, for the same reason: without the column the day-off would appear to save
    // and the child would keep being marked absent every Wednesday
    'OffDays',
    // the school-bought policy the parent reads when making a claim (2026-09-12) — same rule again:
    // no column, no error, no data
    'InsurancePlan', 'InsuranceType', 'InsuredName', 'InsuranceOwner', 'InsuranceStatus',
    'InsuranceStart', 'InsuranceSum', 'InsuranceBenefits', 'InsuranceHotline',
    // 🛡️ the family's OWN insurance (2026-11-25) — JSON, cleaned by atomPrivateInsClean_ (Engine.gs)
    'PrivateInsurance']); } catch (e) {}
  var row = mapName_(p.data || {});
  if (row.PrivateInsurance !== undefined) {
    var pi = atomPrivateInsClean_(row.PrivateInsurance, String(p.adminId || p.staffId || 'admin'),
      nowStr_());
    if (!pi.ok) throw apiError_('BAD_INPUT', pi.msg);
    row.PrivateInsurance = pi.value;
  }
  /* ONLY 1–5, AND ONLY EVER A CLEAN LIST. This decides whether a child is expected at school, so
   * whatever the form sends is normalised here rather than trusted: numbers outside Monday–Friday
   * are dropped (the weekend is already closed for everyone), duplicates collapse, and the order is
   * fixed so two identical settings cannot look different in the sheet. An empty result writes an
   * empty cell, which is how "comes every day" is stored. */
  if (row.OffDays !== undefined) {
    var seenD = {}, keepD = [];
    String(row.OffDays == null ? '' : row.OffDays).split(/[,\s]+/).forEach(function (x) {
      var n = parseInt(x, 10);
      if (n >= 1 && n <= 5 && !seenD[n]) { seenD[n] = 1; keepD.push(n); }
    });
    keepD.sort();
    row.OffDays = keepD.join(',');
  }
  var st = findObject_(sh, function (s) { return String(s.StudentID) === String(p.studentId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน ' + p.studentId);
  /* THE REST OF THIS FORM IS OPEN TO A HEAD TEACHER; THIS ONE FIELD IS NOT.
   * Turning the pick-up fence off is the admin's alone (asked 2026-08-29). applyIdentity_ stamps
   * `role` onto every non-admin session and never onto an admin's, so a role that is present and is
   * not Admin is conclusive. Dropped rather than refused: a head teacher editing a phone number
   * should not have their save rejected over a field they never touched. */
  if (row.GeoExempt !== undefined && p.role && p.role !== 'Admin') delete row.GeoExempt;
  /* TURNING THE PICK-UP FENCE OFF FOR A CHILD IS A DECISION, so it goes in the log with a name on
   * it — and so does turning it back on. Compared BEFORE the write, because afterwards there is
   * nothing left to compare against. Only a real change is logged; re-saving the form is not news. */
  if (row.GeoExempt !== undefined) {
    var wasEx = /^(yes|true|1|y)$/i.test(String(st.GeoExempt || '').trim());
    var nowEx = /^(yes|true|1|y)$/i.test(String(row.GeoExempt || '').trim());
    if (wasEx !== nowEx) {
      try { logAudit(p.adminId || 'admin', nowEx ? 'STUDENT_GEO_EXEMPT_ON' : 'STUDENT_GEO_EXEMPT_OFF',
        'STUDENTS', String(p.studentId)); } catch (e) {}
    }
  }
  /* CHANGING WHICH DAYS A CHILD COMES IS A DECISION TOO. It takes them off a class list, stops a
   * teacher being asked for a report about them, and stops the day counting as an absence — so
   * "who changed this, and when" belongs in the log beside the geofence exemption, for the same
   * reason: a rule you are allowed to switch off needs a name against the switching. */
  if (row.OffDays !== undefined && String(st.OffDays || '') !== String(row.OffDays || '')) {
    try { logAudit(p.adminId || 'admin', 'STUDENT_OFFDAYS', 'STUDENTS',
      String(p.studentId) + ' ' + (String(st.OffDays || '') || '-') + '→' + (String(row.OffDays || '') || '-')); } catch (e) {}
  }
  updateRow_(sh, st._row, row);
  recCacheBust_('STUDENTS');
  return { ok: true, studentId: p.studentId };
}

/**
 * Admin puts a child on temporary leave (ลาชั่วคราว), or brings them back. The child keeps their
 * record, their history and their parent link; while paused they are not billed, not marked absent,
 * and not on any class or activity list. Written IN PLACE — STUDENTS is a no-shrink sheet.
 * { studentId, paused:true, from, to?, reason? } | { studentId, paused:false }
 */
function handleSetStudentPause(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  try { ensureColumns_(sh, ['PauseFrom', 'PauseTo', 'PauseReason']); } catch (e) {}
  var st = findObject_(sh, function (s) { return String(s.StudentID) === String(p.studentId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน ' + p.studentId);
  var cur = String(st.Status || '');
  if (cur === 'WITHDRAWN' || cur === 'EXPORTED') throw apiError_('BAD_STATE', 'นักเรียนคนนี้ออกจากโรงเรียนแล้ว — ใช้เมนูรับกลับเข้าเรียนแทน');
  var patch;
  if (p.paused === false) {
    patch = { Status: 'ACTIVE', PauseFrom: '', PauseTo: '', PauseReason: '' };
  } else {
    var from = String(p.from || '').slice(0, 10);
    var to = String(p.to || '').slice(0, 10);
    if (!from) throw apiError_('BAD_INPUT', 'ระบุวันที่เริ่มลาชั่วคราว');
    if (to && to < from) throw apiError_('BAD_INPUT', 'วันที่กลับมาต้องไม่ก่อนวันที่เริ่มลา');
    patch = { Status: 'PAUSED', PauseFrom: from, PauseTo: to, PauseReason: p.reason || '' };
  }
  updateRow_(sh, st._row, patch);
  recCacheBust_('STUDENTS');
  try { logAudit(p.adminId || 'admin', p.paused === false ? 'STUDENT_RESUME' : 'STUDENT_PAUSE', 'STUDENTS',
    p.studentId + (patch.PauseFrom ? (' ' + patch.PauseFrom + '–' + (patch.PauseTo || '')) : '')); } catch (e) {}
  return { ok: true, studentId: p.studentId, status: patch.Status, from: patch.PauseFrom, to: patch.PauseTo, reason: patch.PauseReason };
}

/**
 * THE LAST DAY OF A CHILD'S TIME HERE, RECORDED IN ADVANCE.
 *
 * Asked 2026-09-21: "ประวัตินักเรียนเพิ่มข้อมูลวันสิ้นสุดการเรียน ... ให้ Admin ใส่ข้อมูลและเหตุผล ...
 * คล้ายกับของพนักงาน". The same shape as handleSetStaffEnd above, and for the same reason.
 *
 * WHY NOT withdrawStudent, WHICH ALREADY EXISTS. That one takes effect the instant it is pressed —
 * it is for a family who leaves. This is a date the school knows months ahead: a child ages out of
 * the nursery in May and the Admin is told in March. Recording it in March had to mean either
 * removing a child who is still coming, or a reminder in somebody's head.
 *
 * STATUS IS NOT TOUCHED, even when the date has already passed. studentEnded_ in the engine reads
 * "EndDate has passed" as ended, exactly as staffEnded_ does — so the cut-off happens on its own
 * with nothing depending on a trigger running that morning, and clearing a date entered by mistake
 * puts the child straight back rather than leaving a WITHDRAWN row to be repaired.
 *
 * THE REASON IS REQUIRED. "Why did this child leave?" is asked months later by somebody who was not
 * in the room, and this record is the only thing left that can answer it. The codes are the school's
 * existing WithdrawReasons (graduated / moved / transferred / other), so both kinds of exit count
 * together. Written IN PLACE — STUDENTS is a no-shrink sheet.
 * { studentId, endDate, reason, remark? } | { studentId, endDate:'' } to clear
 */
function handleSetStudentEnd(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  try { ensureColumns_(sh, ['EndDate', 'EndReason', 'EndRemark']); } catch (e) {}
  var st = findObject_(sh, function (s) { return String(s.StudentID) === String(p.studentId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน ' + p.studentId);
  var cur = String(st.Status || '');
  if (cur === 'WITHDRAWN' || cur === 'EXPORTED') throw apiError_('BAD_STATE', 'นักเรียนคนนี้ออกจากโรงเรียนแล้ว');
  var end = String(p.endDate || '').slice(0, 10);
  var patch, reason = String(p.reason || '').trim();
  if (!end) {
    patch = { EndDate: '', EndReason: '', EndRemark: '' };
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) throw apiError_('BAD_INPUT', 'รูปแบบวันที่ไม่ถูกต้อง');
    /* A last day BEFORE the first day is not a short enrolment, it is a typo — and it would make a
     * child who has not even started already finished, invisible from the moment they were entered. */
    // ymdCell_: EnrollDate อ่านจากชีตเป็น Date object — String(...).slice เคยทำให้การตรวจนี้
    // ไม่เคยทำงานเลย (พบโดย tools/audit_system.js R1, 2026-10-21) ดู note ใน src/Db.gs
    var start = ymdCell_(st.EnrollDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(start) && end < start)
      throw apiError_('BAD_INPUT', 'วันสิ้นสุดการเรียนต้องไม่ก่อนวันเริ่มเรียน (' + start + ')');
    if (!reason) throw apiError_('BAD_INPUT', 'กรุณาระบุเหตุผลที่สิ้นสุดการเรียน');
    patch = { EndDate: end, EndReason: reason, EndRemark: String(p.remark || '') };
  }
  var due = !!end && end < dateStr_(new Date());       // the last day itself still counts as a school day
  /* 🔴 สิ้นสุดชนะทุกสถานะ (เคสน้องกัปตัน 2026-11-03) — ดูหมายเหตุ setStudentEnd ใน webapp/engine.js
   * วันสุดท้ายผ่านแล้ว → ยกเลิกลาชั่วคราวที่ค้างอยู่ · ยังไม่ถึง → ไม่แตะ (การลาคือสิ่งที่ทำให้ไม่ถูกออกบิล) */
  var cleared = '';
  if (due && (cur === 'PAUSED' || ymdCell_(st.PauseFrom))) {
    cleared = ' · ยกเลิกลาชั่วคราว ' + ymdCell_(st.PauseFrom) + '→' + (ymdCell_(st.PauseTo) || 'ไม่กำหนด');
    if (cur === 'PAUSED') patch.Status = 'ACTIVE';
    patch.PauseFrom = ''; patch.PauseTo = ''; patch.PauseReason = ''; patch.PauseRemark = '';
  }
  updateRow_(sh, st._row, patch);
  recCacheBust_('STUDENTS');
  try { logAudit(p.adminId || 'admin', end ? (due ? 'STUDENT_END' : 'STUDENT_END_SCHEDULED') : 'STUDENT_END_CLEAR',
    'STUDENTS', String(p.studentId) + (end ? (' ' + end + ' ' + reason) : '') + cleared); } catch (e) {}
  return { ok: true, studentId: p.studentId, endDate: end, reason: patch.EndReason,
           ended: due, endScheduled: !!end && !due };
}

// Admin bypass: link a parent's LINE UID to a student (found by National ID) when the parent can't
// self-register; optionally fill the parent's info. In-place (USER_LINKS/PARENTS are no-shrink sheets).
// The parent may be identified three ways, in this order: an existing PARENTS row (parentId — what the
// admin picks from a list), a LINE UID, or new info to create a row with. The student likewise by
// studentId or National ID. A parent who has never signed in with LINE has no UID to link, so they get
// the LEGACY linkage (STUDENTS.ParentID / PARENTS.StudentID) that the readers already understand —
// requiring a UID meant the admin could not link a phone-only parent at all.
function handleLinkParentAdmin(p) {
  p = p || {};
  var uid = String(p.uid || '').trim(); var nid = String(p.nationalId || '').trim(); var sid = String(p.studentId || '').trim();
  var stSheet = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  var st = sid ? findObject_(stSheet, function (s) { return String(s.StudentID) === sid; })
    : (nid ? findObject_(stSheet, function (s) { return String(s.NationalID || '').trim() === nid; }) : null);
  if (!st) throw apiError_(sid || nid ? 'NOT_FOUND' : 'BAD_INPUT', sid ? 'ไม่พบนักเรียน' : nid ? 'ไม่พบนักเรียนจากเลขบัตรนี้' : 'ต้องเลือกนักเรียน');
  var d = p.data || {}; var hasInfo = !!(d.NameTH || d.NameEN || d.Phone || d.Nickname);
  var pSheet = sheet_(getMainSpreadsheet_(), 'PARENTS');
  try { ensureColumns_(pSheet, ['Nickname', 'NicknameEN', 'Title', 'LineUID']); } catch (e) {}
  // resolve the parent row: picked from the list first, then by LINE UID
  var pa = p.parentId ? findObject_(pSheet, function (x) { return String(x.ParentID) === String(p.parentId); }) : null;
  if (p.parentId && !pa) throw apiError_('NOT_FOUND', 'ไม่พบผู้ปกครอง');
  if (pa && !uid) uid = String(pa.LineUID || '').trim();
  if (!pa && uid) pa = findObject_(pSheet, function (x) { return String(x.LineUID) === uid; });
  if (!pa && !uid && !hasInfo) throw apiError_('BAD_INPUT', 'ต้องเลือกผู้ปกครอง หรือกรอกข้อมูลผู้ปกครองใหม่');
  var pid = pa ? pa.ParentID : '';
  if (!pa && hasInfo) {
    pid = nextId_(pSheet, 'ParentID', 'PAR');
    appendObject_(pSheet, { ParentID: pid, LineUID: uid, NameTH: d.NameTH || '', NameEN: d.NameEN || '', Nickname: d.Nickname || '',
      NicknameEN: d.NicknameEN || '', Phone: d.Phone || '', Relationship: d.Relationship || '', Title: d.Title || '' });
  } else if (pa) {
    var patch = {}; ['NameTH', 'NameEN', 'Nickname', 'NicknameEN', 'Phone', 'Relationship', 'Title'].forEach(function (k) { if (d[k] != null && d[k] !== '') patch[k] = d[k]; });
    if (Object.keys(patch).length) updateRow_(pSheet, pa._row, patch);
  }
  var via = '';
  if (uid) {
    // USER_LINKS: append the link if not already present (append is allowed on a no-shrink sheet)
    var ul = sheet_(getMainSpreadsheet_(), 'USER_LINKS');
    var exists = readObjects_(ul).some(function (l) { return String(l.UserUID) === uid && String(l.StudentID) === String(st.StudentID); });
    if (!exists) appendObject_(ul, { UserUID: uid, StudentID: st.StudentID, VerifiedBy: 'admin', Date: dateStr_(new Date()) });
    try { CacheService.getScriptCache().removeAll(['rows:USER_LINKS', 'col:USER_LINKS']); } catch (e) {}
    via = 'link';
    if (pid && !st.ParentID) updateRow_(stSheet, st._row, { ParentID: pid });
  } else {
    // no LINE account yet — legacy link, on whichever of the two pointers is free
    if (!st.ParentID) updateRow_(stSheet, st._row, { ParentID: pid });
    else if (String(st.ParentID) !== String(pid)) {
      if (pa && !pa.StudentID) updateRow_(pSheet, pa._row, { StudentID: st.StudentID });
      else throw apiError_('LINK_TAKEN', 'นักเรียนคนนี้ผูกกับผู้ปกครองรายอื่นแบบไม่มี LINE อยู่แล้ว — ยกเลิกการผูกเดิมก่อน');
    }
    via = 'legacy';
  }
  recCacheBust_('STUDENTS');
  try { CacheService.getScriptCache().removeAll(['rows:PARENTS', 'col:PARENTS', 'rows:STUDENTS', 'col:STUDENTS']); } catch (e) {}
  try { logAudit(p.adminId || 'admin', 'LINK_PARENT_ADMIN', 'USER_LINKS', st.StudentID + ' <- ' + (pid || uid) + ' (' + via + ')'); } catch (e) {}
  return { ok: true, studentId: st.StudentID, name: st.NameTH, nick: st.Nickname, parentId: pid, via: via, needInfo: !pid };
}

// First LINE sign-in of a parent the school ALREADY has on file (imported, or entered by the admin):
// claim that existing record instead of registering a second one — the gap that produced 84 duplicate
// parents. Verified by the CHILD's National ID plus the parent's own National ID or the phone the school
// recorded; a record with neither field filled cannot be claimed (the admin must link it instead).
// In-place writes only: PARENTS/USER_LINKS are no-shrink sheets.
/** Is there an application still waiting for the school's decision for this child's National ID? */
function claimAppPending_(nid, dig) {
  try {
    var sh = getMainSpreadsheet_().getSheetByName('APPLICATIONS');
    if (!sh) return false;
    return !!findObject_(sh, function (a) {
      var s = String(a.Status || '');
      return (s === 'SUBMITTED' || s === 'VISIT') && dig(a.NationalID) === nid;   // engine APP_OPEN_
    });
  } catch (e) { return false; }
}

function handleClaimParent(p) {
  p = p || {};
  var uid = String(p.uid || '').trim();
  if (!uid) throw apiError_('NO_IDENTITY', 'ไม่พบบัญชี LINE — กรุณาเข้าผ่าน LINE อีกครั้ง');
  var dig = function (v) { return String(v == null ? '' : v).replace(/\D/g, ''); };
  var nid = dig(p.nationalId), ver = dig(p.verify);
  if (nid.length !== 13) throw apiError_('BAD_INPUT', 'กรอกเลขบัตรประชาชนนักเรียน 13 หลัก');
  if (ver.length < 9) throw apiError_('BAD_INPUT', 'กรอกเลขบัตรประชาชนของผู้ปกครอง หรือเบอร์โทรที่แจ้งกับโรงเรียน');
  // brute-force guard: 5 wrong attempts per LINE account, then a 15-minute cool-off
  var cache = null, ckey = 'claimfail:' + uid, fails = 0;
  try { cache = CacheService.getScriptCache(); fails = Number(cache.get(ckey) || 0); } catch (e) {}
  if (fails >= 5) throw apiError_('TOO_MANY_TRIES', 'ยืนยันไม่สำเร็จหลายครั้ง — กรุณารอ 15 นาที หรือติดต่อแอดมิน');
  var bump = function () { try { if (cache) cache.put(ckey, String(fails + 1), 900); } catch (e) {} };

  var stSheet = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  var st = findObject_(stSheet, function (s) { return dig(s.NationalID) === nid; });
  if (!st) {
    bump();
    /* The second parent of a NEW family. The first parent sent the application; until the school
     * approves it the child is only in APPLICATIONS, not STUDENTS, so "no student with this id" was
     * true but sent the second parent off re-checking a number that was right (13 Dec). Say what is
     * actually happening. Still counted as a failed try above, and names nothing, so it is no better
     * an oracle than NOT_FOUND was. */
    if (claimAppPending_(nid, dig)) throw apiError_('APP_PENDING', 'ใบสมัครของบุตรหลานกำลังรอโรงเรียนอนุมัติ — เมื่อโรงเรียนอนุมัติแล้ว กรุณาลองเชื่อมข้อมูลอีกครั้ง หรือติดต่อแอดมิน');
    throw apiError_('NOT_FOUND', 'ไม่พบนักเรียนจากเลขบัตรนี้ — ตรวจสอบเลขบัตร หรือติดต่อแอดมิน');
  }
  var pSheet = sheet_(getMainSpreadsheet_(), 'PARENTS');
  try { ensureColumns_(pSheet, ['LineUID']); } catch (e) {}
  var cands = readObjects_(pSheet).filter(function (x) {
    return String(x.StudentID || '') === String(st.StudentID) || (st.ParentID && String(x.ParentID) === String(st.ParentID));
  });
  if (!cands.length) throw apiError_('NO_RECORD', 'ยังไม่มีข้อมูลผู้ปกครองของนักเรียนคนนี้ในระบบ — กรุณาเลือก "ลงทะเบียนใหม่"');
  var same9 = function (a, b) { return a.length >= 9 && b.length >= 9 && a.slice(-9) === b.slice(-9); };
  var hit = null;
  cands.forEach(function (x) { if (hit) return; var n = dig(x.NationalID), ph = dig(x.Phone);
    if ((n && n === ver) || (ph && same9(ph, ver))) hit = x; });
  if (!hit) { bump(); throw apiError_('VERIFY_FAILED', 'ข้อมูลยืนยันไม่ตรงกับที่โรงเรียนมี — กรุณาติดต่อแอดมิน'); }
  var own = String(hit.LineUID || '').trim();
  if (own && own !== uid) throw apiError_('ALREADY_CLAIMED', 'ข้อมูลผู้ปกครองนี้ผูกกับบัญชี LINE อื่นอยู่แล้ว — กรุณาติดต่อแอดมิน');
  if (own !== uid) updateRow_(pSheet, hit._row, { LineUID: uid });
  // bring along EVERY child on that record, not just the one used to verify
  var kids = readObjects_(stSheet).filter(function (x) { return String(x.ParentID || '') === String(hit.ParentID); });
  if (!kids.some(function (x) { return String(x.StudentID) === String(st.StudentID); })) kids.push(st);
  var ul = sheet_(getMainSpreadsheet_(), 'USER_LINKS');
  var links = readObjects_(ul);
  kids.forEach(function (k) {
    var has = links.some(function (l) { return String(l.UserUID) === uid && String(l.StudentID) === String(k.StudentID); });
    if (!has) appendObject_(ul, { UserUID: uid, StudentID: k.StudentID, VerifiedBy: 'claim', Date: dateStr_(new Date()) });
  });
  try { CacheService.getScriptCache().removeAll(['rows:USER_LINKS', 'col:USER_LINKS', 'rows:PARENTS', 'col:PARENTS']); } catch (e) {}
  try { if (cache) cache.remove(ckey); } catch (e) {}
  try { logAudit(hit.ParentID, 'CLAIM_PARENT', 'PARENTS', hit.ParentID + ' <- ' + uid + ' (' + kids.length + ' kid(s))'); } catch (e) {}
  return { parentId: hit.ParentID, name: hit.NameTH || hit.Name || '', nameEN: hit.NameEN || '', nick: hit.Nickname || '',
    students: kids.map(function (k) { return { studentId: k.StudentID, name: k.NameTH || k.Name || '', nick: k.Nickname || '' }; }) };
}

// Admin: unlink ONE parent from a child WITHOUT withdrawing the child. In-place — USER_LINKS is a
// no-shrink sheet, so deleting rows must go through deleteRow (the engine's full rewrite is blocked).
function handleUnlinkStudent(p) {
  p = p || {};
  if (!p.studentId || (!p.parentId && !p.uid)) throw apiError_('BAD_INPUT', 'ต้องระบุนักเรียนและผู้ปกครอง');
  var uid = p.uid || '';
  var pSheet = sheet_(getMainSpreadsheet_(), 'PARENTS');
  if (!uid && p.parentId) { var pa = findObject_(pSheet, function (x) { return String(x.ParentID) === String(p.parentId); }); if (pa) uid = pa.LineUID; }
  var removed = 0;
  var ul = sheet_(getMainSpreadsheet_(), 'USER_LINKS');
  // delete matching links bottom-up so row indices stay valid
  var links = readObjects_(ul).filter(function (l) { return String(l.StudentID) === String(p.studentId) && uid && String(l.UserUID) === String(uid); });
  links.sort(function (a, b) { return b._row - a._row; }).forEach(function (l) { ul.deleteRow(l._row); removed++; });
  // legacy linkage: if the student's ParentID points to this parent, clear it too
  var stSheet = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  var st = findObject_(stSheet, function (s) { return String(s.StudentID) === String(p.studentId); });
  if (st && p.parentId && String(st.ParentID) === String(p.parentId)) { updateRow_(stSheet, st._row, { ParentID: '' }); recCacheBust_('STUDENTS'); removed++; }
  // the other legacy pointer: PARENTS.StudentID (set when the child already had a legacy parent)
  if (p.parentId) {
    var pa2 = findObject_(pSheet, function (x) { return String(x.ParentID) === String(p.parentId); });
    if (pa2 && String(pa2.StudentID || '') === String(p.studentId)) { updateRow_(pSheet, pa2._row, { StudentID: '' }); removed++; }
  }
  try { CacheService.getScriptCache().removeAll(['rows:USER_LINKS', 'col:USER_LINKS']); } catch (e) {}
  try { logAudit(p.adminId || 'admin', 'UNLINK_STUDENT', 'USER_LINKS', String(p.studentId) + ' <-> ' + (p.parentId || uid)); } catch (e) {}
  return { ok: true, removed: removed };
}

function handleSaveParent(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'PARENTS');
  try { ensureColumns_(sh, ['Nickname', 'NicknameEN', 'Title', 'LineUID', 'Email', 'GoogleSub']); } catch (e) {}
  var row = mapName_(p.data || {});
  if (row.Email !== undefined) row.Email = emailGuard_(sh, row.Email, 'ParentID', p.parentId);
  if (row.LineUID !== undefined) row.LineUID = lineUidGuard_(sh, row.LineUID, 'ParentID', p.parentId);
  if (p.parentId) {
    var pa = findObject_(sh, function (x) { return String(x.ParentID) === String(p.parentId); });
    if (!pa) throw apiError_('NOT_FOUND', 'ไม่พบผู้ปกครอง ' + p.parentId);
    updateRow_(sh, pa._row, row);
    recCacheBust_('PARENTS');
    return { ok: true, parentId: p.parentId };
  }
  var id = nextId_(sh, 'ParentID', 'PAR', 3);
  row.ParentID = id;
  appendObject_(sh, row);
  recCacheBust_('PARENTS');
  return { ok: true, parentId: id };
}

// Parent self-service edit: in-place, own row only, whitelisted fields (parentId is injected from the
// session token in applyIdentity_, so a parent can only ever patch themselves; never ID/NationalID/LineUID).
function handleSaveParentSelf(p) {
  p = p || {};
  /* 🔴 "Self" แปลว่าตัวเอง — และเส้นทางนี้ไม่เคยบังคับมันเลย (พบโดย tools/audit_system.js R2)
   *
   * เซสชัน **ผู้ปกครอง** ปลอดภัยอยู่แล้ว เพราะ applyIdentity_ เขียนทับ parentId ด้วยของตัวเอง
   * แต่เซสชัน **ครู** ไม่ถูกปักหมุด parentId เลย → ครูคนใดก็ได้ส่ง parentId ของใครก็ได้ แล้วแก้
   * ชื่อ เบอร์โทร ที่อยู่ และอีเมลของครอบครัวนั้นได้ทั้งหมด
   *
   * พนักงานที่ต้องแก้ข้อมูลผู้ปกครองจริงๆ ใช้ `saveParent` ซึ่งอยู่ใน ADMIN_ONLY — มีประตูของมันเอง
   *
   * 🔴 และตอนนี้ **ไม่มีหน้าจอไหนเรียกเส้นทางนี้เลยสักที่** มันคือพื้นที่โจมตีที่ไม่ได้แลกอะไรกลับมา
   * ไม่ลบทิ้งเพราะหน้าจอ "แก้ข้อมูลของฉัน" ของผู้ปกครองควรมีในอนาคต — แต่ปิดประตูไว้ตั้งแต่ตอนนี้
   * จะได้ไม่ต้องหวังว่าคนที่สร้างหน้าจอนั้นจะนึกถึงเรื่องนี้เอง */
  if (p.staffId) throw apiError_('NO_ACCESS', 'พนักงานแก้ข้อมูลผู้ปกครองผ่านเส้นทางนี้ไม่ได้');
  if (!p.parentId) throw apiError_('NO_SESSION', 'ต้องเข้าสู่ระบบใหม่');
  var sh = sheet_(getMainSpreadsheet_(), 'PARENTS');
  var pa = findObject_(sh, function (x) { return String(x.ParentID) === String(p.parentId); });
  if (!pa) throw apiError_('NOT_FOUND', 'ไม่พบผู้ปกครอง ' + p.parentId);
  try { ensureColumns_(sh, ['Nickname', 'NicknameEN', 'Title', 'Email', 'GoogleSub']); } catch (e) {}
  var d = p.data || {}, WHITE = ['NameTH', 'NameEN', 'Nickname', 'NicknameEN', 'Title', 'Relationship', 'Phone', 'Occupation', 'Workplace', 'OfficePhone', 'Address', 'Email'];
  var row = {};
  WHITE.forEach(function (k) { if (d[k] !== undefined) row[k] = d[k]; });
  if (row.Email !== undefined) row.Email = emailGuard_(sh, row.Email, 'ParentID', p.parentId);
  if (row.NameTH !== undefined) { row.Name = row.NameTH; delete row.NameTH; }  // sheet column is Name
  updateRow_(sh, pa._row, row);
  recCacheBust_('PARENTS');
  return { ok: true, parentId: p.parentId };
}

// ---- Departments master (SCHOOL_CONFIG 'Departments', comma-separated) — persisted CRUD ----
// The engine's add/rename/removeDepartment only mutate in-memory config, so on GAS they never
// persisted; these write SCHOOL_CONFIG so the department list survives + the staff dropdown reflects it.
function departmentsList_() {
  var cfg = sheet_(getMainSpreadsheet_(), 'SCHOOL_CONFIG');
  var r = findObject_(cfg, function (x) { return String(x.Key) === 'Departments'; });
  return String((r && r.Value) || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}
function writeDepartments_(list) {
  var cfg = sheet_(getMainSpreadsheet_(), 'SCHOOL_CONFIG');
  var r = findObject_(cfg, function (x) { return String(x.Key) === 'Departments'; });
  if (r) updateRow_(cfg, r._row, { Value: list.join(',') });
  else appendObject_(cfg, { Key: 'Departments', Value: list.join(',') });
  try { CacheService.getScriptCache().remove('cfg'); } catch (e) {}
  return list;
}
function handleAddDepartment(p) {
  var l = departmentsList_(), n = String((p && p.name) || '').trim();
  if (!n) throw apiError_('MISSING', 'ใส่ชื่อแผนก');
  if (l.indexOf(n) >= 0) throw apiError_('DUP', 'มีแผนกนี้แล้ว');
  l.push(n); return { ok: true, departments: writeDepartments_(l) };
}
function handleRemoveDepartment(p) {
  var l = departmentsList_(), i = l.indexOf((p && p.name) || '');
  if (i >= 0) l.splice(i, 1);
  return { ok: true, departments: writeDepartments_(l) };
}
function handleRenameDepartment(p) {
  var l = departmentsList_(), i = l.indexOf((p && p.old) || '');
  if (i < 0) throw apiError_('NOT_FOUND', 'ไม่พบแผนก');
  l[i] = String((p && p['new']) || '').trim(); return { ok: true, departments: writeDepartments_(l) };
}

// Admin edits whitelisted SCHOOL_CONFIG keys (geofence etc.) in-place. Admin-only (applyIdentity_ guard).
function handleSetSchoolConfig(p) {
  p = p || {};
  var WHITE = { GPS_Lat: 1, GPS_Lng: 1, Radius: 1, GpsAccuracySlack: 1, LateGraceMinutes: 1, OTRatePerHour: 1, OTGraceMinutes: 1, StaffOTHourlyRate: 1, OTRoundUpMinutes: 1, DefaultCheckInTime: 1, DefaultCheckOutTime: 1, BigCleaningAmount: 1, BigCleaningIn: 1, BigCleaningOut: 1,
    ParentPrepayEnabled: 1, DigestMorning: 1, DigestEvening: 1, RequireSalarySlip: 1,
    ApplyRetentionYears: 1, ApplyPdpaContact: 1,                // 📝 the two blanks in the application's PDPA text
    ChargePresets: 1,                                           // 🧾 usual extra items on the first bill (JSON; engine chargePresets reads it)
    ContributionMatchRate: 1 };                                 // เงินสมทบ: school's share ÷ teacher's share
  /* 🔴 THE PER-TOPIC LINE SWITCHES ARE ADDED FROM THE TOPIC TABLE, NOT TYPED OUT AGAIN.
   *
   * This whitelist and the engine's copy of it are two lists that decide the same thing, and they
   * have already disagreed once — switches saved here and were silently dropped there. Fifteen
   * hand-typed keys in two files would be that same mistake, fourteen more times over. A key not in
   * this list does not fail: `writeRows_` drops it and the screen reports success, which is the
   * worst shape a settings bug can have. So it is derived from LINE_TOPIC_KEYS_ in Line.gs — the
   * same table that decides whether a message is sent — and a topic cannot exist without being
   * saveable. */
  try { for (var t in LINE_TOPIC_KEYS_) { if (LINE_TOPIC_KEYS_.hasOwnProperty(t)) WHITE[LINE_TOPIC_KEYS_[t]] = 1; } } catch (e) {}
  var vals = p.values || {};
  var cfg = sheet_(getMainSpreadsheet_(), 'SCHOOL_CONFIG'), wrote = {};
  Object.keys(vals).forEach(function (k) {
    if (!WHITE[k]) return;
    var r = findObject_(cfg, function (x) { return String(x.Key) === String(k); });
    if (r) updateRow_(cfg, r._row, { Value: vals[k] });
    else appendObject_(cfg, { Key: k, Value: vals[k] });
    wrote[k] = vals[k];
  });
  try { _configCache = null; } catch (e) {}
  try { CacheService.getScriptCache().remove('cfg'); } catch (e) {}
  return { ok: true, wrote: wrote };
}

// Leave quota + single config values. These USED to fall through to the engine, which only mutates its
// in-memory cfg object — and GasEngine's persist() writes sheet COLLECTIONS, never SCHOOL_CONFIG. So the
// app said "saved" and nothing changed: the quota AND both diligence amounts were silently discarded on
// every save. Both now write the sheet in place and bust the config cache.
// LeaveQuota lives as ONE JSON value so the leave types stay open-ended; hydrateConfig_ parses it back.
function handleSetLeaveQuota(p) {
  p = p || {};
  var type = String(p.type || '').trim();
  if (!type) throw apiError_('BAD_INPUT', 'ต้องระบุประเภทการลา');
  var days = Number(p.days);
  if (!isFinite(days) || days < 0) throw apiError_('BAD_INPUT', 'จำนวนวันต้องเป็นตัวเลข 0 ขึ้นไป');
  var cur = getConfig_('LeaveQuota', '');
  var q = {};
  if (cur && typeof cur === 'object') q = cur;
  else if (cur) { try { q = JSON.parse(String(cur)); } catch (e) { q = {}; } }
  if (!q || typeof q !== 'object') q = {};
  q[type] = days;
  setConfigValue_('LeaveQuota', JSON.stringify(q));
  try { logAudit(p.adminId || 'admin', 'SET_LEAVE_QUOTA', 'SCHOOL_CONFIG', type + '=' + days); } catch (e) {}
  return q;
}

// One config value at a time, whitelisted the same way handleSetSchoolConfig is.
function handleSetConfigVal(p) {
  p = p || {};
  /* ExtraChildRate was whitelisted here until 2026-10-23 and was never on any screen, so nothing
   * could set it anyway. The child rate is per-teacher now (ดำเนินการ › เงินเดือน › ตั้งค่ารายคน);
   * leaving it editable would offer an admin a box that moves no money. */
  var WHITE = { DiligenceAttendanceAmount: 1, DiligenceFacebookAmount: 1, TrainingCertRate: 1,
    TrainingCertMaxPerMonth: 1, SocialSecurityRate: 1, SocialSecurityMax: 1, OTRatePerHour: 1, OTGraceMinutes: 1,
    StaffOTHourlyRate: 1, LateGraceMinutes: 1, OTRoundUpMinutes: 1, AbsenceRateExcludeDays: 1, DspmManualUrl: 1,
    HolidayCareFee: 1,            // 💵 ค่าดูแลวันหยุด/คน — pre-fills the OT วันหยุด form (2026-11-13)
    ContributionMatchRate: 1, CacheTTL: 1 };
  var key = String(p.key || '');
  if (!WHITE[key]) throw apiError_('BAD_INPUT', 'ไม่อนุญาตให้แก้ค่านี้: ' + key);
  setConfigValue_(key, p.value);
  try { logAudit(p.adminId || 'admin', 'SET_CONFIG', 'SCHOOL_CONFIG', key + '=' + p.value); } catch (e) {}
  return { key: key, value: p.value };
}

/**
 * SlipOK branch id + API key, editable by the admin.
 *
 * These lived only in the Config.gs defaults, so a school on a different branch (or one that renews
 * on a NEW branch, which SlipOK issues a fresh id for) had no way to point the app at it — every slip
 * came back "package expired" and the only fix was editing code. The key is never returned; the
 * caller re-reads the masked tail from slipDiag.
 */
function handleSaveSlipOk(p) {
  p = p || {};
  // Undo. Pasting the wrong value into the key box overwrites the only copy the app holds, and the
  // key is deliberately never logged or displayed — so keep exactly one generation back.
  if (p.restorePrev) {
    var prev = getConfig_('SlipOK_ApiKeyPrev', '');
    if (!prev) throw apiError_('BAD_INPUT', 'ไม่มีคีย์เดิมให้ย้อนกลับ');
    setConfigValue_('SlipOK_ApiKey', prev);
    setConfigValue_('SlipOK_ApiKeyPrev', '');
    try { logAudit(p.adminId || 'admin', 'SET_SLIPOK', 'SCHOOL_CONFIG', 'restored previous key'); } catch (e) {}
    return handleSlipDiag(p);
  }
  // Accept either a bare branch id or the whole URL pasted out of the SlipOK dashboard.
  var raw = String(p.branch == null ? '' : p.branch).trim().replace(/\/+$/, '');
  // Only a real URL is reduced to its last segment. Anything else containing a slash is a mistake,
  // and quietly keeping the tail of it ('../../etc' -> 'etc') would save a branch nobody chose.
  var branch = /^https?:\/\//i.test(raw) ? raw.split('/').pop() : raw;
  if (!/^[A-Za-z0-9_-]+$/.test(branch)) throw apiError_('BAD_INPUT', 'เลขสาขาไม่ถูกต้อง — ใส่เฉพาะเลขสาขาจากหน้า SlipOK');
  setConfigValue_('SlipOK_Url', 'https://api.slipok.com/api/line/apikey/' + branch);
  // Blank key = "leave the current one alone", so the admin can fix only the branch without
  // having to fetch the key again (and without it ever being displayed to re-type).
  var key = String(p.apiKey == null ? '' : p.apiKey).trim();
  if (key) {
    var cur = getConfig_('SlipOK_ApiKey', '');
    if (cur && cur !== key) setConfigValue_('SlipOK_ApiKeyPrev', cur);   // one generation of undo
    setConfigValue_('SlipOK_ApiKey', key);
  }
  /* ...and the quota lever, saved from the same box. Sent only when the admin actually moved the
   * tick, so saving a branch never silently changes it. See SlipOK_PreCheck in Config.gs: ON costs
   * two SlipOK calls per slip, OFF costs one and leaves nothing unverified. */
  if (p.preCheck != null) setConfigValue_('SlipOK_PreCheck', p.preCheck ? 'true' : 'false');
  try { logAudit(p.adminId || 'admin', 'SET_SLIPOK', 'SCHOOL_CONFIG', 'branch=' + branch + (key ? ' +key' : '') + (p.preCheck != null ? ' precheck=' + (p.preCheck ? 'on' : 'off') : '')); } catch (e) {}
  return handleSlipDiag(p);   // answer with a fresh live probe: did that actually fix it?
}

// Admin package (Plan) CRUD — persist the full Plans array as JSON in SCHOOL_CONFIG (in-place). Admin-only.
// hydrateConfig_ JSON-parses it back into cfg.Plans (an array) on the next request.
function handleSavePlans(p) {
  p = p || {};
  var arr = (p.plans && p.plans.length) ? p.plans : [];
  arr.forEach(function (pl) { if (!pl.id) pl.id = 'pkg_' + Math.random().toString(36).slice(2, 8); pl.price = Number(pl.price || 0); });
  setConfigValue_('Plans', JSON.stringify(arr));
  return { ok: true, plans: arr };
}

// Advance-tuition discount tiers (ชำระล่วงหน้า). These live in SCHOOL_CONFIG next to Plans because
// they are pricing, not code — the school changes them without a release. GasEngine.persist() only
// writes sheet COLLECTIONS, never SCHOOL_CONFIG, so the engine handler alone would be discarded
// silently on live; this route is what actually saves them.
function handleSavePrepayTiers(p) {
  p = p || {};
  var arr = Array.isArray(p.tiers) ? p.tiers : [];
  var tiers = [];
  arr.forEach(function (t) {
    var m = parseInt(t && t.months, 10) || 0;
    var d = Number(t && t.discount) || 0;
    if (m > 0) tiers.push({ months: m, discount: Math.max(0, Math.min(100, d)) });
  });
  if (!tiers.length) throw apiError_('BAD_INPUT', 'ต้องมีอย่างน้อย 1 ระดับ');
  tiers.sort(function (a, b) { return a.months - b.months; });
  setConfigValue_('PrepayTiers', JSON.stringify(tiers));
  try { logAudit(p.adminId || 'admin', 'SET_CONFIG', 'SCHOOL_CONFIG', 'PrepayTiers'); } catch (e) {}
  return { ok: true, tiers: tiers };
}

// QR-code master (bank QR images) + OT binding, so tuition vs OT can go to different bank accounts.
function handleSaveQRCodes(p) {
  p = p || {};
  var arr = Array.isArray(p.qrs) ? p.qrs : [];
  arr.forEach(function (q) {
    if (!q.id) q.id = 'qr_' + Math.random().toString(36).slice(2, 8);
    // upload a freshly-picked image (data URL) to Drive and keep only the short URL — several base64
    // images in one config cell would blow past the 50k-char cell limit.
    if (q.image && String(q.image).indexOf('data:') === 0) {
      try { var b64 = String(q.image).split(',')[1]; if (b64) q.image = paySlipToDrive_(b64, 'qr-' + q.id + '.png').url; } catch (e) {}
    }
  });
  setConfigValue_('QRCodes', JSON.stringify(arr));
  if (p.otQrId !== undefined) setConfigValue_('OTQRId', String(p.otQrId || ''));
  return { ok: true, qrs: arr, otQrId: getConfig_('OTQRId', '') };
}

// Admin deletes a bill in-place (one BILLING row). Admin-only (guarded in applyIdentity_).
/**
 * ลบบิล — แต่ไม่ลบเมื่อมีเงินผูกอยู่ (เคสน้องอลัน 2026-10-31)
 *
 * 🔴 BillingID เป็นค่าที่คำนวณได้แน่นอน: `BL-<เดือน>-<รหัสนักเรียน>`
 * ออกบิลเดือนเดิมให้เด็กคนเดิมซ้ำ ก็ได้ id เดิมทุกครั้ง · แถวใน PAYMENT_SLIPS ผูกกับ id นั้น
 * ลบบิลแล้วออกใหม่ เงินก้อนเก่าจึงไปผูกกับบิลใบใหม่เอง แล้วขึ้นว่า "ชำระแล้ว"
 * ทั้งที่ยังไม่มีใครจ่ายบิลใบใหม่ — และ `collected` ก็นับเกินไปด้วยเท่ากับส่วนต่าง
 *
 * เหตุผลที่ปฏิเสธแทนที่จะลบเงินตามไปด้วย อยู่ในหมายเหตุของ deleteBill ใน webapp/engine.js
 * โดยย่อ: เงินที่รับมาแล้วเป็นของจริง การทำให้หลักฐานหายไปเงียบ ๆ แย่กว่าการปฏิเสธ
 *
 * 🔴 กฎนี้ต้องอยู่ทั้งสองฝั่ง — route นี้ shadow เอนจิน ถ้าแก้แต่ในเอนจิน
 * ของจริงที่โรงเรียนใช้จะยังลบได้เหมือนเดิม และบั๊กจะยังอยู่ครบ
 */
function handleDeleteBill(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'BILLING');
  var b = findObject_(sh, function (x) { return String(x.BillingID) === String(p.billingId); });
  if (!b) throw apiError_('NOT_FOUND', 'ไม่พบบิล ' + p.billingId);

  var confirmed = 0, waiting = 0;
  readObjects_(sheet_(getMainSpreadsheet_(), 'PAYMENT_SLIPS')).forEach(function (s) {
    if (String(s.RefKind) !== 'bill' || String(s.RefID) !== String(p.billingId)) return;
    var st = String(s.Status || '').toUpperCase(), amt = Number(s.Amount || 0) || 0;
    if (st === 'CONFIRMED') confirmed += amt;
    else if (st === 'SUBMITTED' || st === 'PENDING_VERIFY') waiting += amt;
  });
  if (confirmed > 0 || waiting > 0) {
    throw apiError_('BILL_HAS_PAYMENT',
      'บิลนี้มีการรับชำระผูกอยู่'
      + (confirmed > 0 ? (' · ยืนยันแล้ว ' + confirmed + ' บาท') : '')
      + (waiting > 0 ? (' · รอตรวจ ' + waiting + ' บาท') : '')
      + ' — ลบบิลไม่ได้ เพราะเงินจะค้างแล้วไปผูกกับบิลใบใหม่เอง'
      + ' · ให้จัดการรายการรับชำระก่อน (ลบรายการที่แอดมินบันทึกเอง หรือปฏิเสธสลิป) แล้วค่อยลบบิล');
  }

  sh.deleteRow(b._row);
  recCacheBust_('BILLING');
  return { ok: true };
}

/* 🎁 ยกเว้นบิล (2026-12-29) — the live writes for the engine's setBillWaiver / removeBillWaiver: same rules, same
 * words (tools/test_bill_waiver.js compares them). Reading is the engine's (billWaivedOn_). */
function billWaiverList_() {
  var v = getConfig_('BillWaivers', '');
  if (typeof v === 'string' && v) { try { v = JSON.parse(v); } catch (e) { v = null; } }
  return Array.isArray(v) ? v.filter(function (w) { return w && w.studentId && /^\d{4}-\d{2}$/.test(String(w.from || '')); }) : [];
}
function isMonth_(v) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || '')); }
function handleSetBillWaiver(p) {
  p = p || {};
  var sid = String(p.studentId || ''), from = String(p.from || ''), to = String(p.to || '');
  if (!findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'), function (s) { return String(s.StudentID) === sid; }))
    throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน');
  if (!isMonth_(from) || (to && !isMonth_(to))) throw apiError_('BAD_INPUT', 'ต้องระบุเดือนที่ยกเว้น');
  if (to && to < from) throw apiError_('BAD_RANGE', 'เดือนสิ้นสุดต้องไม่ก่อนเดือนเริ่มต้น');
  var reason = String(p.reason || '').trim().slice(0, 100), note = String(p.note || '').trim().slice(0, 300);
  if (!reason) throw apiError_('BAD_INPUT', 'ต้องระบุเหตุผลที่ยกเว้น');
  var list = billWaiverList_();
  if (list.some(function (w) { return String(w.studentId) === sid && (!to || w.from <= to) && (!w.to || w.to >= from); }))
    throw apiError_('ALREADY_WAIVED', 'ช่วงเดือนนี้มีการยกเว้นอยู่แล้ว');
  var billed = readObjects_(sheet_(getMainSpreadsheet_(), 'BILLING')).filter(function (b) { return String(b.StudentID) === sid; })
    .map(function (b) { return ym7_(b.Month); }).filter(function (m) { return m >= from && (!to || m <= to); }).sort();
  if (billed.length) throw apiError_('BILL_EXISTS',
    'มีบิลของเดือน ' + billed.join(', ') + ' อยู่แล้ว — ลบบิลก่อน หรือเลือกช่วงที่ไม่รวมเดือนนั้น');
  var w = { id: 'BW-' + sid + '-' + from, studentId: sid, from: from, to: to, reason: reason, note: note,
    by: String(p.staffId || p.adminId || ''), at: nowStr_() };
  setConfigValue_('BillWaivers', JSON.stringify(list.concat([w])));
  try { logAudit(p.staffId || p.adminId || 'admin', 'BILL_WAIVE', 'BILLING', w.id + ' ' + from + ' -> ' + (to || '...') + ' ' + reason); } catch (e) {}
  return { ok: true, waiver: w };
}
function handleRemoveBillWaiver(p) {
  p = p || {};
  var list = billWaiverList_(), w = list.filter(function (x) { return String(x.id) === String(p.id); })[0];
  if (!w) throw apiError_('NOT_FOUND', 'ไม่พบรายการยกเว้น');
  var m = String(p.month || w.from);
  if (!isMonth_(m)) throw apiError_('BAD_INPUT', 'เดือนไม่ถูกต้อง');
  var y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
  var prev = mo === 1 ? (y - 1) + '-12' : y + '-' + ('0' + (mo - 1)).slice(-2);
  if (m > w.from) { if (!w.to || w.to > prev) w.to = prev; }      // the months before stay waived
  else list = list.filter(function (x) { return x !== w; });
  setConfigValue_('BillWaivers', JSON.stringify(list));
  try { logAudit(p.staffId || p.adminId || 'admin', 'BILL_UNWAIVE', 'BILLING', w.id + ' from ' + m); } catch (e) {}
  return { ok: true };
}

/* 📝 หมายเหตุเงินเดือน — the admin's reminder on one person's month, and `slipNote`, the line printed on the payslip. Its own SCHOOL_CONFIG row per month, NOT a
 * PAYROLL column: handleGetPayslip hands that whole row to the teacher. The audit line carries no text of it. */
function handleSavePayNote(p) {
  p = p || {};
  var id = String(p.targetId || ''), m = String(p.month || '');
  if (!findObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), function (s) { return String(s.StaffID) === id; }))
    throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน');
  if (!isMonth_(m)) throw apiError_('BAD_INPUT', 'เดือนไม่ถูกต้อง');
  var all = payNotes_(m), was = all[id] || {};
  // a box that was not sent keeps what it had (a phone still on v558 sends only `note`)
  var pick = function (v, old, n) { return v == null ? String(old || '') : String(v).trim().slice(0, n); };
  var note = pick(p.note, was.note, 500), slipNote = pick(p.slipNote, was.slip, 300);
  if (note || slipNote) {
    all[id] = { note: note, by: String(p.staffId || p.adminId || ''), at: nowStr_() };
    if (slipNote) all[id].slip = slipNote;
  } else delete all[id];
  setConfigValue_('PayNotes_' + m, JSON.stringify(all));
  try { logAudit(p.staffId || p.adminId || 'admin', 'PAY_NOTE', 'SCHOOL_CONFIG', id + ' ' + m + (note || slipNote ? '' : ' (cleared)')); } catch (e) {}
  return { ok: true, note: note, slipNote: slipNote };
}

// students linked to a LINE uid (USER_LINKS + PARENTS.LineUID) — used to authorize co-parent/child edits.
function familyStudentIds_(uid) {
  var ids = {};
  readObjects_(sheet_(getMainSpreadsheet_(), 'USER_LINKS')).forEach(function (l) { if (String(l.UserUID) === String(uid)) ids[String(l.StudentID)] = 1; });
  readObjects_(sheet_(getMainSpreadsheet_(), 'PARENTS')).forEach(function (pr) { if (String(pr.LineUID) === String(uid) && pr.StudentID) ids[String(pr.StudentID)] = 1; });
  return ids;
}

// edit a parent that is the caller OR a co-parent of the caller's child (share a StudentID). Whitelisted.
function handleSaveFamilyParent(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'PARENTS');
  var tid = p.targetParentId || p.parentId;
  var pa = findObject_(sh, function (x) { return String(x.ParentID) === String(tid); });
  if (!pa) throw apiError_('NOT_FOUND', 'ไม่พบผู้ปกครอง ' + tid);
  var ok = (String(tid) === String(p.parentId));
  if (!ok) { var ids = familyStudentIds_(p.uid); if (pa.StudentID && ids[String(pa.StudentID)]) ok = true; }
  if (!ok) throw apiError_('NO_ACCESS', 'ไม่มีสิทธิ์แก้ไขผู้ปกครองนี้');
  try { ensureColumns_(sh, ['Nickname', 'NicknameEN', 'Title', 'LinePictureUrl', 'Email', 'GoogleSub']); } catch (e) {}
  // Photo is uploadable by the parent; '' clears it so the display falls back to their LINE picture.
  // (a data: URL is offloaded to Drive by updateRow_ -> driveifyImage_; LinePictureUrl is never written here)
  var d = p.data || {}, WHITE = ['NameTH', 'NameEN', 'Nickname', 'NicknameEN', 'Title', 'Relationship', 'Phone', 'Occupation', 'Workplace', 'OfficePhone', 'Address', 'Photo', 'Email'];
  var row = {};
  // never store markup in a name/relationship cell: v156-v157 briefly pre-filled the Relationship input
  // with a rendered '<span translate="no">…</span>' label, so a parent saving My-info wrote it back
  WHITE.forEach(function (k) { if (d[k] === undefined) return;
    row[k] = (k === 'Photo' || typeof d[k] !== 'string') ? d[k] : d[k].replace(/<[^>]*>/g, '').trim(); });
  // the co-parent being edited is `tid`, not the caller — guard against THEIR id or a mother saving
  // her own address onto the father's row would look like a clash with herself
  if (row.Email !== undefined) row.Email = emailGuard_(sh, row.Email, 'ParentID', tid);
  if (row.NameTH !== undefined) { row.Name = row.NameTH; delete row.NameTH; }
  updateRow_(sh, pa._row, row);
  recCacheBust_('PARENTS');
  return { ok: true, parentId: tid };
}

// parent edits their own child's safe fields (studentId ownership enforced upstream by applyIdentity_).
function handleSaveStudentSelf(p) {
  p = p || {};
  if (!p.studentId) throw apiError_('NO_SESSION', 'ต้องเข้าสู่ระบบใหม่');
  /* 🔴 ครูต้องแก้ได้เฉพาะเด็กในชั้นที่ตัวเองดูแล (พบโดย tools/audit_system.js R2)
   *
   * เซสชัน **ผู้ปกครอง** ปลอดภัยอยู่แล้ว — applyIdentity_ ปฏิเสธ studentId ที่ไม่ใช่ลูกตัวเอง
   * ด้วย parentOwnsStudent_ และด่านข้างล่างนี้ปล่อยผ่านเมื่อไม่มี staffId
   *
   * แต่เซสชัน **ครู** ไม่ถูกปักหมุด studentId → ก่อนหน้านี้ครูคนใดก็ได้แก้ของเด็กคนใดก็ได้
   * และรายการที่แก้ได้คือ หมู่เลือด · อาการแพ้ · ประวัติการรักษา · ผู้ติดต่อฉุกเฉิน · ที่อยู่ ·
   * เชื้อชาติ · สัญชาติ · ศาสนา — **ซึ่งเกือบทั้งหมดคือข้อมูลอ่อนไหวตามมาตรา 26** */
  assertStaffCoversStudent_(p.staffId, p.studentId);
  var sh = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  var st = findObject_(sh, function (x) { return String(x.StudentID) === String(p.studentId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน ' + p.studentId);
  // 'RH' removed 2026-09-12 (the school dropped Rh from the blood field). The column and its values
  // stay on the sheet; it is simply no longer writable — see the same list in webapp/engine.js.
  var d = p.data || {}, WHITE = ['Nickname', 'NicknameEN', 'BloodType', 'Allergy', 'MedicalHistory', 'EmergencyContact', 'Address', 'Race', 'Nationality', 'Religion', 'Photo'];
  var row = {};
  WHITE.forEach(function (k) { if (d[k] !== undefined) row[k] = d[k]; });
  /* 🛡️ THE FAMILY'S OWN INSURANCE (2026-11-25) — the family keeps it up to date from ข้อมูลของฉัน. A
   * teacher's session reaches this handler too (for their own class) and is NOT given this field:
   * they read it on the child's card, they do not rewrite a family's policy. Dropped, not refused —
   * the same reasoning as GeoExempt in handleSaveStudent. Cleaned by the engine's own function. */
  if (d.PrivateInsurance !== undefined && !p.staffId) {
    try { ensureColumns_(sh, ['PrivateInsurance']); } catch (e) {}
    var pi = atomPrivateInsClean_(d.PrivateInsurance, String(p.parentId || 'parent'),
      nowStr_());
    if (!pi.ok) throw apiError_('BAD_INPUT', pi.msg);
    row.PrivateInsurance = pi.value;
  }
  updateRow_(sh, st._row, row);
  recCacheBust_('STUDENTS');
  return { ok: true, studentId: p.studentId };
}

function handleDeleteParent(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'PARENTS');
  var pa = findObject_(sh, function (x) { return String(x.ParentID) === String(p.parentId); });
  if (!pa) throw apiError_('NOT_FOUND', 'ไม่พบผู้ปกครอง ' + p.parentId);
  sh.deleteRow(pa._row);
  recCacheBust_('PARENTS');
  return { ok: true };
}

function handleRemoveStudent(p) {
  p = p || {};
  if (!p.reason) throw apiError_('MISSING', 'กรุณาเลือกเหตุผลในการนำข้อมูลออก');
  var sh = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  var st = findObject_(sh, function (s) { return String(s.StudentID) === String(p.studentId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน ' + p.studentId);
  updateRow_(sh, st._row, { Status: 'WITHDRAWN', WithdrawReason: p.reason, WithdrawDetail: p.detail || '', WithdrawDate: dateStr_(new Date()) });
  recCacheBust_('STUDENTS');
  return { ok: true };
}

/**
 * TEMPORARY LEAVE FOR A STAFF MEMBER — the same arrangement a child already has.
 * Asked 2026-09-02: "ลาชั่วคราวเหมือนของนักเรียนโดยไม่นับเป็นขาด/ลา/มาสาย ... ในส่วนของเงินเดือน ให้
 * Admin กำหนดเองเช่น ไม่จ่ายเงินเดือน/จ่ายครึ่งเดือน/กำหนดเอง".
 *
 * IN PLACE, like every other write in this file: the engine would rewrite the whole STAFF collection
 * and a short read there takes everyone else with it (see the header of this file).
 *
 * Status is NOT touched. INACTIVE on a staff row means "no longer employed" and is read by the login
 * gate, by payroll and by half the reports; somebody on maternity leave is still employed. The fact
 * lives in its own columns so nothing that already works has to learn a new status value.
 *
 * PauseTo is the day they COME BACK, matching the student rule exactly — the school should not have
 * to remember which end of the range each screen means.
 *
 * p: { staffId, from, to?, reason, remark?, salaryMode?, salaryAmount?, adminId }
 *  | { staffId, paused:false, adminId }
 */
var STAFF_PAUSE_MODES_ = ['', 'NONE', 'HALF', 'CUSTOM'];
function handleSetStaffPause(p) {
  p = p || {};
  /* targetId, not staffId — the same reason orgMoveTeacher takes one: applyIdentity_ stamps the
   * CALLER onto p.staffId, so a route that used staffId as its subject could only ever act on the
   * person making the request. staffId here is the admin doing it, and that is what the audit wants. */
  var adminId = String(p.adminId || p.staffId || 'admin');
  p = { targetId: String(p.targetId || p.staffId || ''), paused: p.paused, from: p.from, to: p.to,
        reason: p.reason, remark: p.remark, salaryMode: p.salaryMode, salaryAmount: p.salaryAmount,
        adminId: adminId, staffId: String(p.targetId || p.staffId || '') };
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  try { ensureColumns_(sh, ['PauseFrom', 'PauseTo', 'PauseReason', 'PauseRemark', 'PauseSalaryMode', 'PauseSalaryAmount']); } catch (e) {}
  var st = findObject_(sh, function (s) { return String(s.StaffID) === String(p.staffId); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + p.staffId);

  if (p.paused === false) {
    updateRow_(sh, st._row, { PauseFrom: '', PauseTo: '', PauseReason: '', PauseRemark: '',
                              PauseSalaryMode: '', PauseSalaryAmount: '' });
    staffCacheBust_();
    try { logAuditHr(p.adminId || 'admin', 'STAFF_PAUSE_END', 'STAFF', String(p.staffId)); } catch (e) {}
    return { ok: true, staffId: p.staffId, paused: false };
  }
  var from = String(p.from || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw apiError_('BAD_INPUT', 'กรุณาระบุวันที่เริ่มลาชั่วคราว');
  var to = String(p.to || '').slice(0, 10);
  if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw apiError_('BAD_INPUT', 'วันที่กลับมาทำงานไม่ถูกต้อง');
  if (to && to < from) throw apiError_('BAD_INPUT', 'วันที่กลับมาทำงานต้องไม่ก่อนวันที่เริ่มลา');
  // The reason is the ADMIN'S OWN WORDS, not a dropdown — asked for that way ("ใส่เหตุผล [ให้ Admin
  // เขียนเอง]"), because the school knows why somebody is away and a fixed list would force the real
  // reason into the wrong box. Required, so a pause is never a mystery six months later.
  var reason = String(p.reason || '').trim();
  if (!reason) throw apiError_('BAD_INPUT', 'กรุณาระบุเหตุผลการลาชั่วคราว');
  var mode = String(p.salaryMode || '').toUpperCase();
  if (STAFF_PAUSE_MODES_.indexOf(mode) < 0) throw apiError_('BAD_INPUT', 'รูปแบบการจ่ายเงินเดือนไม่ถูกต้อง');
  /* A CUSTOM amount with nothing in it would pay zero and look deliberate. Refuse instead: the whole
   * point of CUSTOM is that the admin typed a figure. */
  var amount = (mode === 'CUSTOM') ? Number(p.salaryAmount) : 0;
  if (mode === 'CUSTOM' && !(amount >= 0 && String(p.salaryAmount || '').trim() !== ''))
    throw apiError_('BAD_INPUT', 'กรุณากรอกจำนวนเงินเดือนที่จะจ่ายระหว่างลาชั่วคราว');

  updateRow_(sh, st._row, { PauseFrom: from, PauseTo: to, PauseReason: reason,
    PauseRemark: String(p.remark || ''), PauseSalaryMode: mode,
    PauseSalaryAmount: mode === 'CUSTOM' ? amount : '' });
  staffCacheBust_();
  try { logAuditHr(p.adminId || 'admin', 'STAFF_PAUSE', 'STAFF',
    String(p.staffId) + ' ' + from + (to ? (' – ' + to) : ' เป็นต้นไป') + ' · ' + reason + ' · ' + (mode || 'จ่ายตามปกติ')); } catch (e) {}
  return { ok: true, staffId: p.staffId, paused: true, from: from, to: to, reason: reason, salaryMode: mode, salaryAmount: amount };
}
