/**
 * Leave.gs — Day 4: Staff Leave workflow (chat spec, 2-step + cross-dept)
 * ------------------------------------------------------------------
 * Flow:
 *   Staff submits -> notify ALL Leaders (they can see lower-level reqs)
 *   A Leader approves/rejects (step 1)
 *     - cross-dept approval -> also notify that dept's Leader + Admins,
 *       tagged "อนุมัติโดย Leader X"
 *   If approved -> notify Admins -> Admin approves/rejects (step 2, final)
 *   If the requester IS a Leader/Admin -> skip step 1, go to Admin.
 *   Result is saved; staff sees Status + each step's approver name.
 *
 * Status: PENDING_LEADER -> PENDING_ADMIN -> APPROVED | REJECTED
 * ------------------------------------------------------------------
 */

var LEAVE_STATUS = {
  PENDING_LEADER: 'PENDING_LEADER',
  PENDING_ADMIN:  'PENDING_ADMIN',
  APPROVED:       'APPROVED',
  REJECTED:       'REJECTED'
};
var STEP = { APPROVED: 'Approved', REJECTED: 'Rejected', PENDING: 'Pending', SKIPPED: 'Skipped' };

/**
 * Canonical Thai leave type.
 *
 * WHY: the leave-type dropdown used to be `<option>ลาป่วย</option>` — a raw Thai literal with no
 * value attribute. i18n_tr.js substring-replaces Thai text in the DOM when the app is in English,
 * so the option's TEXT became "Sick Leave" — and because there was no value attribute, that
 * translated label is what `select.value` returned and what got SAVED to the sheet.
 *
 * The damage was silent and double: the leave list showed English even in Thai mode, and the
 * entitlement counter (which is keyed by the Thai type name) never matched, so every teacher who
 * used the app in English read "0 days used" no matter how much leave they had taken.
 *
 * The dropdown now carries explicit Thai values, so no new rows can be corrupted. This normalises
 * on the way IN and on the way OUT as well, so the rows already written heal themselves without
 * anyone having to edit the spreadsheet by hand.
 */
var LEAVE_TYPE_ALIAS_ = {
  'sick leave': 'ลาป่วย', 'sick': 'ลาป่วย',
  'leave of absence': 'ลากิจ', 'personal leave': 'ลากิจ', 'personal': 'ลากิจ', 'business leave': 'ลากิจ',
  'holiday leave': 'ลาพักร้อน', 'vacation': 'ลาพักร้อน', 'vacation leave': 'ลาพักร้อน', 'annual leave': 'ลาพักร้อน',
  'absent': 'ขาด', 'maternity leave': 'ลาคลอด', 'ordination leave': 'ลาบวช'
};
function leaveTypeTH_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  return LEAVE_TYPE_ALIAS_[s.toLowerCase()] || s;
}

/* ---- 🔴 ONE PERSON, ONE LEAVE PER SLOT (2026-11-06) ------------------------------------------
 *
 * Asked: "ตรวจสอบการลาของคุณครู ห้ามลาซ้ำในช่วงวันและเวลาเดียวกันกับที่ขอมา" — with a screenshot of
 * ครูก้อย holding TWO approved ลากิจ for the afternoon of 6 Nov. Nothing anywhere refused that: not this
 * route, not the engine, not the screen. The likeliest way in is two doors to the same act — the
 * half-day leave offered when clocking out early (T_earlyLeaveDo) and the leave form — and each one
 * deducts the entitlement, so the teacher lost a whole day for half a day off.
 *
 * The school's rules (decided the same day):
 *   · a request still WAITING or already APPROVED holds its slot; a REJECTED one does not
 *     (a cancelled one is deleted, so it never appears);
 *   · a full day clashes with anything on that day; AM and PM of the same day do NOT clash;
 *     AM + AM (or PM + PM) does;
 *   · every door is held to it — the teacher's form, the early-leave half day, the admin's edit.
 * One rule, here; the engine carries the same (leaveClash_ in webapp/engine.js), and
 * tools/test_leave_overlap.js drives both. */
var LEAVE_HOLDS_SLOT_ = { PENDING_LEADER: 1, PENDING_ADMIN: 1, APPROVED: 1 };
function leaveYmd_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return dateStr_(v);
  var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : '';
}
/** a = { start, end, half } — two leaves of the same person clash when their days meet, unless they
 *  are the two different halves of one day */
function leavesClash_(a, b) {
  if (!a.start || !b.start) return false;
  var ae = a.end || a.start, be = b.end || b.start;
  if (a.start > be || b.start > ae) return false;
  if (a.half && b.half && a.half !== b.half) return false;
  return true;
}
function leaveSlot_(r) { return { start: leaveYmd_(r.StartDate), end: leaveYmd_(r.EndDate), half: halfDayCode_(r.HalfDay) }; }
/** the first leave of staffId (other than exceptId) that holds a slot `want` touches, or null */
function leaveOverlap_(rows, staffId, want, exceptId) {
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.StaffID) !== String(staffId)) continue;
    if (exceptId && String(r.LeaveID) === String(exceptId)) continue;
    if (!LEAVE_HOLDS_SLOT_[String(r.Status || '')]) continue;
    if (leavesClash_(want, leaveSlot_(r))) return r;
  }
  return null;
}
function leaveOverlapError_(r) {
  var s = leaveSlot_(r);
  return apiError_('LEAVE_OVERLAP', 'ไม่สามารถลาได้เนื่องจากซ้ำกับการลาก่อนหน้า (' + r.LeaveID + ' · ' + leaveTypeTH_(r.Type) + ' ' +
    s.start + (s.end && s.end !== s.start ? ' ถึง ' + s.end : '') + (s.half ? ' · ' + halfDayLabelTH_(s.half) : '') + ')');
}

// ---- Submit -------------------------------------------------------
/** payload: { staffId|lineUid, type, startDate, endDate, reason } */
function handleSubmitLeave(payload) {
  payload = payload || {};
  var staff = resolveStaff_(payload);
  if (!payload.startDate || !payload.endDate) throw apiError_('BAD_INPUT', 'ต้องระบุวันเริ่มและวันสิ้นสุดการลา');
  var days = inclusiveDays_(payload.startDate, payload.endDate);
  if (days < 1) throw apiError_('BAD_DATES', 'ช่วงวันลาไม่ถูกต้อง');
  // Half a day off is half a day of entitlement. It used to be written in the reason box as free
  // text and still deducted a whole day, so 30 days of sick leave went to 29 instead of 29.5.
  var half = halfDayCode_(payload.halfDay);
  if (half && days !== 1) throw apiError_('BAD_INPUT', 'ลาครึ่งวันได้เฉพาะใบลาวันเดียว');
  days = leaveWorkDays_(staff, payload.startDate, payload.endDate, half);

  var sheet = sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST');
  ensureColumns_(sheet, ['Attachment', 'HalfDay']);
  // 🔴 not the same day (or the same half of it) twice — see leaveOverlap_ above
  var clash = leaveOverlap_(readObjects_(sheet), staff.StaffID,
    { start: leaveYmd_(payload.startDate), end: leaveYmd_(payload.endDate), half: half }, '');
  if (clash) throw leaveOverlapError_(clash);
  var leaveId = genLeaveId_(sheet);
  var level = String(staff.PositionLevel || '');
  if (String(staff.Role || '') === 'Admin') level = 'Admin';
  var requesterIsApprover = (level === 'Leader' || level === 'Admin');

  var row = {
    LeaveID: leaveId, StaffID: staff.StaffID, Department: staff.Department || '',
    Type: leaveTypeTH_(payload.type) || 'ลากิจ', StartDate: payload.startDate, EndDate: payload.endDate,
    Days: days, Reason: payload.reason || '',
    Status: requesterIsApprover ? LEAVE_STATUS.PENDING_ADMIN : LEAVE_STATUS.PENDING_LEADER,
    Step1ApproverID: '', Step1ApproverName: '',
    Step1Status: requesterIsApprover ? STEP.SKIPPED : STEP.PENDING, Step1Date: '', Step1CrossDept: '',
    Step2ApproverID: '', Step2ApproverName: '', Step2Status: STEP.PENDING, Step2Date: '',
    CreatedDate: new Date(), Attachment: payload.attachment || '',  // medical cert / doc → offloaded to Drive
    HalfDay: half
  };
  appendObject_(sheet, row);
  logAuditHr(staff.StaffID, 'LEAVE_SUBMIT', 'LEAVE_REQUEST', leaveId);

  var head = '📩 คำขอลา ' + leaveId + ' • ' + staff.Name + ' (' + (staff.Department || '-') + ')\n' +
             row.Type + ' ' + payload.startDate + ' ถึง ' + payload.endDate +
             ' (' + days + ' วัน' + (half ? (' · ' + halfDayLabelTH_(half)) : '') + ')\nเหตุผล: ' + row.Reason;
  if (requesterIsApprover) notifyAdmins_('[รออนุมัติขั้นสุดท้าย]\n' + head);
  else notifyLeaders_('[รออนุมัติโดยหัวหน้างาน]\n' + head);

  return { leaveId: leaveId, status: row.Status, days: days, halfDay: half };
}

// ---- Approve / Reject --------------------------------------------
/** payload: { leaveId, staffId|lineUid (approver), decision: 'approve'|'reject', note? } */
function handleApproveLeave(payload) {
  payload = payload || {};
  var approver = resolveStaff_(payload);
  var level = String(approver.PositionLevel || '');
  if (String(approver.Role || '') === 'Admin') level = 'Admin';   // Admin role → full approval rights regardless of PositionLevel
  var sheet = sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST');
  var leave = findObject_(sheet, function (r) { return String(r.LeaveID) === String(payload.leaveId); });
  if (!leave) throw apiError_('NOT_FOUND', 'ไม่พบคำขอลา ' + payload.leaveId);
  var approve = String(payload.decision) === 'approve';
  var requester = findObject_(sheet_(getHrSpreadsheet_(), 'STAFF'),
    function (s) { return String(s.StaffID) === String(leave.StaffID); }) || { Name: leave.StaffID, LineUID: '' };

  // ----- Step 1: Leader -----
  if (String(leave.Status) === LEAVE_STATUS.PENDING_LEADER) {
    if (level !== 'Leader' && level !== 'Admin') throw apiError_('NO_PERMISSION', 'เฉพาะหัวหน้างาน (Leader) เท่านั้นที่อนุมัติขั้นแรกได้');
    var crossDept = String(approver.Department || '') !== String(leave.Department || '');
    updateRow_(sheet, leave._row, {
      Step1ApproverID: approver.StaffID, Step1ApproverName: approver.Name,
      Step1Status: approve ? STEP.APPROVED : STEP.REJECTED, Step1Date: new Date(),
      Step1CrossDept: crossDept ? 'YES' : 'NO',
      Status: approve ? LEAVE_STATUS.PENDING_ADMIN : LEAVE_STATUS.REJECTED
    });
    logAuditHr(approver.StaffID, approve ? 'LEAVE_L1_APPROVE' : 'LEAVE_L1_REJECT', 'LEAVE_REQUEST', leave.LeaveID);

    if (!approve) {
      /* the 🔔 bell as well as LINE — see notifyLeaders_. Being told your own leave was refused must
       * not depend on a quota setting: the person has to plan around the answer. */
      notifyStaffMember_(requester.StaffID, '❌ คำขอลา ' + leave.LeaveID + ' ถูกปฏิเสธโดยหัวหน้างาน ' + approver.Name + (payload.note ? '\nเหตุผล: ' + payload.note : ''), 'approval', '', 'staff.approval');
      return { leaveId: leave.LeaveID, status: LEAVE_STATUS.REJECTED };
    }
    if (crossDept) {
      var tag = '⚠️ อนุมัติข้ามแผนกโดย Leader ' + approver.Name + ' (คำขอ ' + leave.LeaveID + ' ของแผนก ' + leave.Department + ')';
      notifyLeaders_(tag, leave.Department); // notify the owning dept's Leader(s)
      notifyAdmins_(tag);
    }
    notifyAdmins_('[รออนุมัติขั้นสุดท้าย] คำขอลา ' + leave.LeaveID + ' • ' + requester.Name +
                  '\nผ่านหัวหน้างาน ' + approver.Name + (crossDept ? ' (ข้ามแผนก)' : '') + ' แล้ว');
    return { leaveId: leave.LeaveID, status: LEAVE_STATUS.PENDING_ADMIN, crossDept: crossDept };
  }

  // ----- Step 2: Admin -----
  if (String(leave.Status) === LEAVE_STATUS.PENDING_ADMIN) {
    if (level !== 'Admin') throw apiError_('NO_PERMISSION', 'เฉพาะผู้บังคับบัญชา (Admin) เท่านั้นที่อนุมัติขั้นสุดท้ายได้');
    updateRow_(sheet, leave._row, {
      Step2ApproverID: approver.StaffID, Step2ApproverName: approver.Name,
      Step2Status: approve ? STEP.APPROVED : STEP.REJECTED, Step2Date: new Date(),
      Status: approve ? LEAVE_STATUS.APPROVED : LEAVE_STATUS.REJECTED
    });
    logAuditHr(approver.StaffID, approve ? 'LEAVE_FINAL_APPROVE' : 'LEAVE_FINAL_REJECT', 'LEAVE_REQUEST', leave.LeaveID);
    notifyStaffMember_(requester.StaffID,
      (approve ? '✅ คำขอลา ' + leave.LeaveID + ' ได้รับอนุมัติแล้ว'
               : '❌ คำขอลา ' + leave.LeaveID + ' ถูกปฏิเสธ') + ' โดยผู้บังคับบัญชา ' + approver.Name +
      (payload.note ? '\nหมายเหตุ: ' + payload.note : ''), 'approval', '', 'staff.approval');
    return { leaveId: leave.LeaveID, status: approve ? LEAVE_STATUS.APPROVED : LEAVE_STATUS.REJECTED };
  }

  throw apiError_('ALREADY_RESOLVED', 'คำขอลานี้ดำเนินการเสร็จแล้ว (สถานะ ' + leave.Status + ')');
}

// ---- Queries ------------------------------------------------------
/** Staff's own leave history with status + approver names. payload: { staffId|lineUid } */
function handleMyLeaves(payload) {
  var staff = resolveStaff_(payload);
  var rows = readObjects_(sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST'))
    .filter(function (r) { return String(r.StaffID) === String(staff.StaffID); });
  return { staffId: staff.StaffID, leaves: rows.map(leaveView_) };
}

/** Pending requests visible to an approver. payload: { staffId|lineUid } */
function handlePendingLeaves(payload) {
  var approver = resolveStaff_(payload);
  var level = String(approver.PositionLevel || '');
  if (String(approver.Role || '') === 'Admin') level = 'Admin';   // Admin role → full approval rights regardless of PositionLevel
  var rows = readObjects_(sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST'));
  var visible;
  if (level === 'Admin') visible = rows.filter(function (r) { return String(r.Status) === LEAVE_STATUS.PENDING_ADMIN; });
  else if (level === 'Leader') visible = rows.filter(function (r) { return String(r.Status) === LEAVE_STATUS.PENDING_LEADER; }); // all depts (default)
  else throw apiError_('NO_PERMISSION', 'ตำแหน่งนี้ไม่มีสิทธิ์ดูคำขอรออนุมัติ');
  // return a raw-row ARRAY (client + engine contract) with decoded cells — NOT {level,pending:[...]}
  return visible.map(leaveDecodeEnrich_);
}

// decode a raw LEAVE_REQUEST row + attach the requester's names (so lists show a nickname, not STF-xxx)
var _leaveStaffIdx = null;
function leaveStaffName_(id) {
  if (!_leaveStaffIdx) { _leaveStaffIdx = {};
    readObjects_(sheet_(getHrSpreadsheet_(), 'STAFF')).forEach(function (s) { _leaveStaffIdx[String(s.StaffID)] = s; }); }
  return _leaveStaffIdx[String(id)] || {};
}
function leaveDecodeEnrich_(r) {
  var o = {}; for (var k in r) o[k] = (typeof decodeCell_ === 'function') ? decodeCell_(r[k]) : r[k];
  var s = leaveStaffName_(o.StaffID);
  o.name = s.Name; o.nameEN = s.NameEN; o.nick = s.Nickname; o.nickEN = s.NicknameEN;
  /* 🔴 days / halfDay — ADDED 2026-10-13 BECAUSE THE ENGINE HALF ALREADY HAD THEM.
   *
   * `leaveView_` in webapp/engine.js returns these two derived fields and this route did not, so the
   * two implementations of one answer disagreed. Nothing reads them today, which is exactly why it
   * went unnoticed — and exactly the shape that cost v378 and v379: a screen written against the
   * engine half works in mock mode and finds `undefined` on live, because an explicit route shadows
   * the engine and the engine half never runs at the school.
   *
   * Found by tools/test_shadow_parity.js, which runs both halves on one school and compares. Added
   * here rather than removed there: the engine is what will run after the migration, so the live
   * route should catch up, not the other way round. Additive — no caller loses anything. */
  o.days = Number(o.Days) || 0;
  var h = String(o.HalfDay || '').toUpperCase().trim();
  o.halfDay = (h === 'AM' || h === 'PM') ? h : '';
  return o;
}

/** Admin: every leave request (enriched), newest first — for the list split into pending vs resolved. */
function handleAllLeaves(payload) {
  var rows = readObjects_(sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST'));
  /* ⚠️ THE DUPLICATES ALREADY ON FILE (2026-11-06) — the school chose a flag, not a clean-up: each
   * leave that holds a slot another of the same person's also holds carries `overlapWith` (their
   * LeaveIDs), and the admin decides which to cancel. Nothing is changed or removed here. */
  var clashOf = function (r) {
    if (!LEAVE_HOLDS_SLOT_[String(r.Status || '')]) return [];
    var me = leaveSlot_(r), out = [];
    rows.forEach(function (o) {
      if (o === r || String(o.StaffID) !== String(r.StaffID) || !LEAVE_HOLDS_SLOT_[String(o.Status || '')]) return;
      if (leavesClash_(me, leaveSlot_(o))) out.push(String(o.LeaveID));
    });
    return out;
  };
  return rows.map(function (r) { var o = leaveDecodeEnrich_(r); o.overlapWith = clashOf(r); return o; }).sort(function (a, b) {
    return String(b.CreatedDate || b.StartDate || '').localeCompare(String(a.CreatedDate || a.StartDate || ''));
  });
}

/** Admin edits a leave in place (type/dates/reason); recomputes Days. Admin-only (ADMIN_ONLY guard). */
function handleEditLeave(payload) {
  payload = payload || {};
  var sheet = sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST');
  var leave = findObject_(sheet, function (r) { return String(r.LeaveID) === String(payload.leaveId); });
  if (!leave) throw apiError_('NOT_FOUND', 'ไม่พบคำขอลา');
  var patch = {};
  if (payload.type != null) patch.Type = leaveTypeTH_(payload.type);
  if (payload.startDate) patch.StartDate = payload.startDate;
  if (payload.endDate) patch.EndDate = payload.endDate;
  if (payload.reason != null) patch.Reason = payload.reason;

  // Half day. Admin needs this to CORRECT a record — a leave filed before half-days existed, or one
  // the teacher submitted as a full day by mistake, could not be fixed from anywhere in the app.
  // `payload.halfDay === undefined` means "leave it as it is"; '' means "make it a full day".
  var half = (payload.halfDay === undefined) ? halfDayCode_(leave.HalfDay) : halfDayCode_(payload.halfDay);
  if (payload.halfDay !== undefined) { ensureColumns_(sheet, ['HalfDay']); patch.HalfDay = half; }

  if (payload.startDate || payload.endDate || payload.halfDay !== undefined) {
    var s = new Date(patch.StartDate || leave.StartDate), e = new Date(patch.EndDate || leave.EndDate);
    var d = Math.floor((e - s) / 864e5) + 1;
    // Recomputing Days from the dates alone used to WIPE a half day back to a full one: correcting
    // a typo in the reason of a 0.5-day leave silently gave the teacher a whole day back.
    if (half && d !== 1) throw apiError_('BAD_INPUT', 'ลาครึ่งวันได้เฉพาะใบลาวันเดียว');
    patch.Days = leaveWorkDays_(leave.StaffID, patch.StartDate || leave.StartDate, patch.EndDate || leave.EndDate, half);
    // 🔴 the admin's edit is a door too: moving a leave onto another of the same person's is refused
    var clash = leaveOverlap_(readObjects_(sheet), leave.StaffID,
      { start: leaveYmd_(patch.StartDate || leave.StartDate), end: leaveYmd_(patch.EndDate || leave.EndDate), half: half }, leave.LeaveID);
    if (clash) throw leaveOverlapError_(clash);
  }
  updateRow_(sheet, leave._row, patch);
  try { CacheService.getScriptCache().removeAll(['rows:LEAVE_REQUEST', 'col:LEAVE_REQUEST']); } catch (e) {}
  logAuditHr(payload.staffId || 'ADMIN', 'LEAVE_EDIT', 'LEAVE_REQUEST', leave.LeaveID);
  return { ok: true, leaveId: leave.LeaveID };
}

/** Admin cancels/deletes a leave request in place. Admin-only (ADMIN_ONLY guard). */
function handleCancelLeave(payload) {
  payload = payload || {};
  var sheet = sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST');
  var leave = findObject_(sheet, function (r) { return String(r.LeaveID) === String(payload.leaveId); });
  if (!leave) throw apiError_('NOT_FOUND', 'ไม่พบคำขอลา');
  sheet.deleteRow(leave._row);
  try { CacheService.getScriptCache().removeAll(['rows:LEAVE_REQUEST', 'col:LEAVE_REQUEST']); } catch (e) {}
  logAuditHr(payload.staffId || 'ADMIN', 'LEAVE_CANCEL', 'LEAVE_REQUEST', leave.LeaveID);
  return { ok: true };
}

function leaveView_(r) {
  return {
    leaveId: r.LeaveID, staffId: r.StaffID, department: r.Department, type: r.Type,
    startDate: r.StartDate, endDate: r.EndDate, days: r.Days, reason: r.Reason, status: r.Status,
    step1: { by: r.Step1ApproverName, status: r.Step1Status, crossDept: r.Step1CrossDept, date: r.Step1Date },
    step2: { by: r.Step2ApproverName, status: r.Step2Status, date: r.Step2Date }
  };
}

// ---- Helpers ------------------------------------------------------
/**
 * Tell every active Leader there is something waiting. If dept given, only that dept's Leaders.
 *
 * 🔴 THE 🔔 BELL ALWAYS, LINE ONLY WHEN THE SCHOOL ASKED FOR IT — and this used to be neither.
 *
 * Found 2026-10-12 while checking what this week's changes affect, and it is my own break. This was
 * LINE-ONLY, which was harmless while the push was unconditional: the leader always heard. On
 * 2026-10-10 the per-topic switches shipped with everything OFF, and `lineTopicOn_` was dropped in
 * front of that one line — so a leave request reached the head teacher through NO CHANNEL AT ALL,
 * and sat unapproved with nobody aware of it. The teacher who filed it would have been the only
 * person who knew.
 *
 * 🔴 ...and `s.LineUID &&` in the condition meant a Leader with no LINE account was never told
 * EITHER, under any setting, since this was written. The bell does not need a LINE id.
 *
 * notifyStaffMember_ is the house pattern for exactly this: inbox unconditionally, LINE behind the
 * topic. Using it rather than repeating the rule is also what stops the two drifting apart again.
 */
function notifyLeaders_(text, dept) {
  readObjects_(sheet_(getHrSpreadsheet_(), 'STAFF')).forEach(function (s) {
    if (String(s.PositionLevel) !== 'Leader' || String(s.Status) !== 'ACTIVE') return;
    if (dept && String(s.Department) !== String(dept)) return;
    notifyStaffMember_(s.StaffID, text, 'approval', '', 'staff.approvalQueue');
  });
}

function genLeaveId_(sheet) {
  var year = Utilities.formatDate(new Date(), tz_(), 'yyyy');
  var prefix = 'LV' + year + '-';
  var max = 0;
  readObjects_(sheet).forEach(function (r) {
    var m = new RegExp('^' + prefix + '(\\d+)$').exec(String(r.LeaveID || ''));
    if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
  });
  var num = String(max + 1); while (num.length < 3) num = '0' + num;
  return prefix + num;
}

// '' | 'AM' | 'PM' — anything else is treated as a full day
function halfDayCode_(v) { var s = String(v || '').toUpperCase().trim(); return (s === 'AM' || s === 'PM') ? s : ''; }
function halfDayLabelTH_(v) { return halfDayCode_(v) === 'AM' ? 'ครึ่งวันเช้า' : halfDayCode_(v) === 'PM' ? 'ครึ่งวันบ่าย' : ''; }

/**
 * HOW MANY DAYS OF ENTITLEMENT A LEAVE COSTS — only the days this person was expected at work
 * (asked 2026-12-11, "ทุกคน"). Saturday, Sunday, a whole-day school holiday and the person's own
 * off days (WorkDays — ครูเอสเธอร์ works Mon–Thu) are skipped; a Big Cleaning Saturday counts, unless
 * they are excused from it. A half-day holiday still counts as a day: they were expected for part.
 * Half a day = 0.5, and only on a working day. A leave that covers no working day at all is refused
 * — it would cost nothing and record an absence that never happened.
 * The same rule is in the engine (leaveWorkDays_ in webapp/engine.js) for mock mode and the tests.
 */
function leaveWorkDays_(staffOrId, start, end, half) {
  var st = (staffOrId && typeof staffOrId === 'object') ? staffOrId
    : findObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), function (x) { return String(x.StaffID) === String(staffOrId); });
  var s0 = leaveYmd_(start), e0 = leaveYmd_(end);
  var closed = {};
  try {
    readObjects_(sheet_(getMainSpreadsheet_(), 'HOLIDAYS')).forEach(function (h) {
      var o = {}; for (var k in h) o[k] = (typeof decodeCell_ === 'function') ? decodeCell_(h[k]) : h[k];
      var whole = !String(o.StartTime || '').trim() && !String(o.EndTime || '').trim();
      if (whole) closed[ymdCell_(o.Date)] = 1;
    });
  } catch (e) {}
  var n = 0, guard = 0;
  for (var t = new Date(s0 + 'T00:00:00Z'); guard < 400; t.setUTCDate(t.getUTCDate() + 1), guard++) {
    var ds2 = t.toISOString().slice(0, 10);
    if (ds2 > e0) break;
    if (closed[ds2]) continue;
    if (!staffWorkday_(st || {}, ds2).works) continue;
    n++;
  }
  if (n < 1) throw apiError_('NOT_A_WORKDAY', 'ช่วงที่เลือกไม่มีวันทำงานของคุณ (เสาร์-อาทิตย์ วันหยุดโรงเรียน หรือวันที่ไม่ได้ทำงาน) — ไม่ต้องยื่นใบลา');
  return half ? 0.5 : n;
}

function inclusiveDays_(start, end) {
  var s = new Date(start), e = new Date(end);
  if (isNaN(s) || isNaN(e)) return 0;
  return Math.floor((e - s) / 86400000) + 1;
}
