/**
 * Parent.gs — Day 4: Parent GPS Check-in/out + Student Absence
 * ------------------------------------------------------------------
 * Parents drop off / pick up children (GPS geofenced) and can report a
 * child's absence. Both notify the child's class teacher via LINE.
 * ------------------------------------------------------------------
 */

/** Resolve the acting parent from payload (parentId or lineUid). */
function resolveParent_(payload) {
  var parents = sheet_(getMainSpreadsheet_(), 'PARENTS');
  var rec = null;
  if (payload.parentId) rec = findObject_(parents, function (p) { return String(p.ParentID) === String(payload.parentId); });
  else if (payload.lineUid) rec = findObject_(parents, function (p) { return String(p.LineUID) === String(payload.lineUid); });
  if (!rec) throw apiError_('PARENT_NOT_FOUND', 'ไม่พบข้อมูลผู้ปกครอง');
  return rec;
}

/** payload: { parentId|lineUid, studentId, type:'IN'|'OUT', lat, lng } */
function handleParentCheckin(payload) {
  payload = payload || {};
  var parent = resolveParent_(payload);
  if (!payload.studentId) throw apiError_('BAD_INPUT', 'ต้องระบุ studentId');
  var type = String(payload.type || 'IN').toUpperCase();
  if (type !== 'IN' && type !== 'OUT') throw apiError_('BAD_TYPE', 'type ต้องเป็น IN หรือ OUT');
  // no attendance on a day the school is shut to the CHILDREN — a Big Cleaning day is a working
  // Saturday for the staff, and no child comes in. A holiday is open to the children NAMED for it
  // (an OT วันหยุด day), and to nobody else — see holidayAttendIds_ in Checkin.gs.
  assertStudentDayOpen_(payload.studentId);
  // Parent CHECK-IN is allowed from anywhere (no geofence); CHECK-OUT still must be within the school
  // radius — a pickup is a safety record and it starts the late-pickup OT clock.
  // A REFUSED pickup is written to the audit log with the distance (metres only — never coordinates),
  // because "14% OUT_OF_RANGE" cannot be judged without knowing whether those parents were 40 m away
  // at the gate or 4 km away at home. One is a fence set too tight; the other is the rule working.
  //
  // ...unless this ONE CHILD has been named as an exception. A phone that reports its own accuracy
  // as ±2000 m cannot be fenced by anything, and no setting on it changes that; the school confirms
  // the family in person and the admin ticks the box (STUDENTS.GeoExempt). It is per-child and
  // recorded, so it is a decision somebody made about somebody, not a rule quietly turned down.
  var dist;
  if (type === 'OUT' && studentGeoExempt_(payload.studentId)) {
    dist = geoDistanceSafe_(payload.lat, payload.lng);
    // the distance is still MEASURED and logged — the exception is about refusing, not about knowing
    try {
      logAudit(parent.ParentID, 'STUDENT_CHECKOUT_GEO_EXEMPT', 'CHECKIN_STUDENT',
        String(payload.studentId) + ' · ' + (dist == null ? 'no fix' : dist + 'm') + ' acc=' + (Number(payload.acc) || 0) + 'm');
    } catch (logErr) {}
  } else if (type === 'OUT') {
    try {
      dist = assertWithinGeofence_(payload.lat, payload.lng, payload.acc);
    } catch (geoErr) {
      if (geoErr && geoErr.apiCode === 'OUT_OF_RANGE') {
        try {
          logAudit(parent.ParentID, 'STUDENT_CHECKOUT_OUT_OF_RANGE', 'CHECKIN_STUDENT',
            String(payload.studentId) + ' · ' + geoDistanceSafe_(payload.lat, payload.lng) + 'm acc=' + (Number(payload.acc) || 0) + 'm');
        } catch (logErr) {}
      }
      throw geoErr;
    }
  } else {
    dist = geoDistanceSafe_(payload.lat, payload.lng);
  }

  var student = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
    function (s) { return String(s.StudentID) === String(payload.studentId); });
  if (!student) throw apiError_('STUDENT_NOT_FOUND', 'ไม่พบข้อมูลนักเรียน');

  var now = new Date();
  var ciSheet = sheet_(getMainSpreadsheet_(), 'CHECKIN_STUDENT');
  /* ⚠️ จุดที่ต้องแก้ต่อ — ยังไม่ได้แก้ในรอบนี้ เพราะเป็นงานที่ต้องมีขอบเขตของตัวเอง
   *
   * วัดจากคนใช้จริง 6 วัน (2026-10-26 · 393 session): `parentCheckin` p50 = **21.5 วินาที**
   * ขณะที่ทั้งระบบ 8.1 วินาที · ช้าสุด 115.2 วินาที · และเป็นปุ่มที่ผู้ปกครองกดขณะยืนอยู่หน้าโรงเรียน
   *
   * 🔴 findObject_ ข้างล่างนี้ **สแกน CHECKIN_STUDENT ทั้งชีต** เพื่อหาแถวของเด็กคนเดียวในวันเดียว
   * และ CHECKIN_STUDENT คือชีตที่ใหญ่ที่สุดและโตเร็วที่สุดในแอป — เคยวัดไว้ที่ 537KB ซึ่ง
   * "อ่านแบบเย็น" เสีย 6.6 วินาที (ดู WORKLOG 2026-10-07) · ทั้งหมดนี้อยู่ในล็อกเขียน
   *
   * 🔴 และบรรทัด removeAll(['rows:CHECKIN_STUDENT']) ข้างล่าง ล้าง cache ทิ้งหลังเขียนเสร็จ
   * แปลว่า **ผู้ปกครองคนถัดไปที่มาส่งลูก จ่ายค่าอ่านเย็นใหม่ทุกครั้ง** — ช่วงเช้า 06:00–08:00
   * คือช่วงที่คนใช้หนาแน่นที่สุดพอดี และชีตนี้โตขึ้นทุกวัน จึงช้าลงเรื่อย ๆ เองโดยไม่มีใครแก้อะไร
   *
   * ทางแก้ที่ไม่เสียความถูกต้อง: หาเฉพาะแถว "ของวันนี้" (ชีตเรียงตามเวลาอยู่แล้ว จึงไล่จากท้าย)
   * หรือแยกดัชนีต่อวัน · ไม่แก้พร้อมกับงานอื่นเพราะการกันกดซ้ำคือเรื่องความถูกต้อง ไม่ใช่ความเร็ว
   *
   * De-dup a rapid double check-in (double-tap / slow network): if the SAME student+type was recorded
   * within CheckinDedupMinutes today, keep only the LATEST time (update the row, don't add a new one,
   * and don't re-notify). Default window 10 minutes. */
  var win = parseInt(getConfig_('CheckinDedupMinutes', '10'), 10) || 10;
  var nowMin = now.getHours() * 60 + now.getMinutes();
  var recent = findObject_(ciSheet, function (r) {
    if (String(r.StudentID) !== String(student.StudentID) || String(r.Type).toUpperCase() !== type) return false;
    if (dateStr_(new Date(r.Date)) !== dateStr_(now)) return false;
    var m = hhmmToMin_(toHHmm_(r.Time)); return m != null && Math.abs(nowMin - m) <= win;
  });
  if (recent) {
    updateRow_(ciSheet, recent._row, { Time: timeStr_(now), GPS_Lat: payload.lat, GPS_Lng: payload.lng });
    try { CacheService.getScriptCache().removeAll(['col:CHECKIN_STUDENT', 'rows:CHECKIN_STUDENT']); } catch (e) {}
    logAudit(parent.ParentID, 'STUDENT_CHECK' + type + '_DUP', 'CHECKIN_STUDENT', student.StudentID);
    return { studentId: student.StudentID, type: type, time: timeStr_(now), distance: dist, duplicate: true };
  }
  appendObject_(ciSheet, {
    Date: dateStr_(now), Time: timeStr_(now), StudentID: student.StudentID, ParentID: parent.ParentID,
    Type: type, GPS_Lat: payload.lat, GPS_Lng: payload.lng, Status: 'OK'
  });
  logAudit(parent.ParentID, 'STUDENT_CHECK' + type, 'CHECKIN_STUDENT', student.StudentID);

  /* routine ARRIVAL: notify covering teachers only — do NOT fall back to the Admin inbox (avoids flooding it).
   * 🔕 A PICK-UP TELLS NO TEACHER (ผอ. 2026-11-30: "การแจ้งเตือนรับกลับแล้ว ปิดไปเลย"). It was one bell row per
   * covering teacher per child per day — most of the 20,000 rows in ADMIN_INBOX, two teachers with 2,500 unread
   * each. The class screen already shows who has gone home (รับกลับแล้ว); the bell had stopped being read. */
  if (type === 'IN') {
    notifyStudentTeacher_(student, '👶 ' + student.Name + ' มาถึงโรงเรียนแล้ว (' + timeStr_(now) + ')', { adminFallback: false, topic: 'staff.arrival' });
  }

  // late pickup → create/refresh the OT charge (it then rolls into this month's bill)
  var ot = null;
  if (type === 'OUT') {
    ot = otUpsertForPickup_(student, timeStr_(now), dateStr_(now));
    if (ot && familyBell_('parent.ot', student, '⏰ รับช้า ' + ot.lateMinutes + ' นาที') && parent.LineUID) {
      try {
        linePushText_(parent.LineUID, '⏰ รับช้า ' + ot.lateMinutes + ' นาที (เลิกเรียน ' + ot.planEnd + ')\n' +
          'ค่าล่วงเวลา ' + ot.hours + ' ชม. × ' + ot.rate + ' = ' + ot.amount + ' บาท\nยอดนี้จะรวมในบิลรายเดือน');
      } catch (e) {}
    }
  }
  return { studentId: student.StudentID, type: type, time: timeStr_(now), distance: dist, ot: ot };
}

/* ===== A LEAVE THAT LASTS MORE THAN ONE DAY ====================================================
 *
 * Asked 2026-09-21: "พานักเรียนไปต่างจังหวัด 3 วัน 21/09/26-23/09/26 จะมาโรงเรียนในวันที่ 24/09/26".
 * Filing the same form once per day was the only way, and the day somebody forgot was an
 * unexplained absence with a teacher ringing the family to ask where the child was.
 *
 * ONE ROW PER DAY, NOT A ROW WITH A RANGE ON IT. Every reader — the register, the calendar, the
 * absence follow-up, the monthly report, the class list — already answers "is this child on leave on
 * THIS date" by looking for that date's row. Expanding the range here means all of them keep working
 * untouched; storing a span would mean changing every one, and the one that got missed would go on
 * marking a child absent for days the school had been told about. The whole story is in
 * webapp/engine.js (leaveDaysIn_), which this mirrors.
 *
 * SHADOWS the engine handler of the same name: this is the live path on GAS, because it writes one
 * sheet in place and sends the LINE message.
 */
var MAX_LEAVE_SPAN_DAYS_ = 14;   // longer than this is ลาชั่วคราว, which the Admin sets — see below
/**
 * The dates a leave actually covers: every day from..to, minus the days the school is shut.
 * Decided 2026-09-21 — a child is not absent on a Sunday, and a leave row for one would inflate both
 * the absence count and the follow-up that chases it.
 */
function leaveDaysIn_(from, to) {
  var a = otNormDate_(from || ''), b = otNormDate_(to || '') || a;
  if (!a) throw apiError_('BAD_INPUT', 'ระบุวันที่เริ่มลา');
  if (b < a) throw apiError_('BAD_RANGE', 'วันสิ้นสุดการลาต้องไม่ก่อนวันเริ่มลา');
  var span = Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000) + 1;
  if (span > MAX_LEAVE_SPAN_DAYS_) throw apiError_('RANGE_TOO_LONG',
    'แจ้งลาต่อเนื่องได้ครั้งละไม่เกิน ' + MAX_LEAVE_SPAN_DAYS_ + ' วัน (เลือกไว้ ' + span + ' วัน) — ' +
    'หากต้องหยุดยาวกว่านี้ กรุณาติดต่อโรงเรียนเพื่อขอ "ลาชั่วคราว" ซึ่งจะไม่คิดค่าเทอมในช่วงนั้น');
  var out = [], cur = new Date(a + 'T00:00:00');
  for (var i = 0; i < span; i++) {
    if (!isSchoolClosed_(cur)) out.push(dateStr_(cur));
    cur.setDate(cur.getDate() + 1);
  }
  if (!out.length) throw apiError_('NO_OPEN_DAYS', 'ช่วงวันที่เลือกเป็นวันหยุดโรงเรียนทั้งหมด — ไม่ต้องแจ้งลา');
  return out;
}
/** Human span for a LINE message: one day prints as one date, not as "21 – 21". */
function leaveSpanLabel_(dates) {
  return dates.length > 1 ? (dates[0] + ' – ' + dates[dates.length - 1] + ' (' + dates.length + ' วัน)') : dates[0];
}
/**
 * Write one row per open day, skipping days this child is already on leave for, and return what was
 * actually created. ONE LINE MESSAGE FOR THE WHOLE RUN — a teacher told four times that one child is
 * away for four days learns nothing extra and stops reading the fourth one.
 */
function fileLeaveRun_(sheet, student, dates, fields) {
  var existing = {};
  readObjects_(sheet).forEach(function (r) {
    if (String(r.StudentID) === String(student.StudentID)) existing[otNormDate_(r.Date)] = r.LeaveID;
  });
  var to = dates[dates.length - 1], group = 'LVG-' + student.StudentID + '-' + dates[0];
  var made = [], skipped = [];
  dates.forEach(function (d) {
    if (existing[d]) { skipped.push(d); return; }
    var id = nextId_(sheet, 'LeaveID', 'LVS');
    var row = { LeaveID: id, StudentID: student.StudentID, Date: d, DateTo: to, GroupID: group };
    Object.keys(fields).forEach(function (k) { row[k] = fields[k]; });
    appendObject_(sheet, row);
    existing[d] = id;                                   // so nextId_ and the dup check see it
    made.push({ date: d, leaveId: id });
  });
  if (typeof cacheDel_ === 'function') { cacheDel_('col:LEAVE_REQUEST_STD'); cacheDel_('rows:LEAVE_REQUEST_STD'); }
  return { made: made, skipped: skipped, groupId: group, from: dates[0], to: to,
           leaveId: made.length ? made[0].leaveId : existing[skipped[0]] };
}

/** A child's day away in the school's words. The stored value is unchanged; same table as STD_LV (app.js). */
var STD_LEAVE_LABEL_ = {
  'ลาป่วย': 'น้องไม่สบาย', 'นัดแพทย์': 'น้องมีนัดคุณหมอ / ฉีดวัคซีน',
  'ลาพักร้อน': 'น้องไปเที่ยว / ต่างจังหวัดกับครอบครัว', 'ลากิจ': 'ครอบครัวมีธุระ',
  'อื่นๆ': 'น้องขอหยุดอยู่บ้าน', 'ขาด': 'ยังไม่ได้รับแจ้งจากผู้ปกครอง'
};
function stdLeaveLabel_(v) {
  return STD_LEAVE_LABEL_[leaveTypeTH_(v)] || String(v == null ? '' : v).trim();
}
function stdLeaveDesc_(type, reason) {
  return [stdLeaveLabel_(type), String(reason || '').trim()].filter(function (x) { return x; }).join(' — ');
}

/** payload: { parentId|lineUid, studentId, date, dateTo?, reason, type? } */
function handleStudentAbsence(payload) {
  payload = payload || {};
  var parent = resolveParent_(payload);
  if (!payload.studentId || !payload.date) throw apiError_('BAD_INPUT', 'ต้องระบุ studentId และ date');
  var student = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
    function (s) { return String(s.StudentID) === String(payload.studentId); });
  if (!student) throw apiError_('STUDENT_NOT_FOUND', 'ไม่พบข้อมูลนักเรียน');

  var sheet = sheet_(getMainSpreadsheet_(), 'LEAVE_REQUEST_STD');
  ensureColumns_(sheet, ['Type', 'FiledBy', 'DateTo', 'GroupID']);
  var dates = leaveDaysIn_(payload.date, payload.dateTo);
  /* Idempotent, and PER DAY rather than all-or-nothing. A double-submit on a slow network re-files
   * the same days and creates nothing; a family extending 21-22 to 21-24 files 21-24 and gets the
   * two new days rather than a refusal naming a day they already told us about. */
  /* FILED BY THE OFFICE, NOT BY THE FAMILY.
   *
   * An admin on "ดูมุมมองผู้ปกครอง" files through this same route — see the stamp in applyIdentity_.
   * The school's call (2026-10-07) is that those are the SCHOOL's record: FiledBy is what parentEdit-
   * Leave reads to refuse a family withdrawing a leave they did not enter, so leaving it blank would
   * hand the family a cancel button for a decision the office made.
   *
   * A real parent's session stamps __role 'Parent' and this stays empty, exactly as before.
   */
  var byOffice = String(payload.__role || '') === 'Admin';
  var run = fileLeaveRun_(sheet, student, dates, {
    Type: payload.type || '', Reason: payload.reason || '', Status: 'Notified', TeacherNotified: 'YES',
    FiledBy: byOffice ? String(payload.__meId || 'admin') : ''
  });
  if (!run.made.length) {
    logAudit(parent.ParentID, 'STUDENT_ABSENCE_DUP', 'LEAVE_REQUEST_STD', run.leaveId);
    return { leaveId: run.leaveId, studentId: student.StudentID, teacherNotified: false,
             duplicate: true, days: 0, skipped: run.skipped };
  }
  var desc = stdLeaveDesc_(payload.type, payload.reason);
  var notified = notifyStudentTeacher_(student, '🏠 แจ้งลา: ' + student.Name + ' วันที่ ' +
    leaveSpanLabel_(run.made.map(function (x) { return x.date; })) +
    '\n' + (desc || '-') + '\n' + (byOffice ? '(บันทึกโดยทางโรงเรียน)' : '(โดยผู้ปกครอง ' + parent.Name + ')'),
    { topic: 'staff.leave' });
  // the trail names whoever actually did it — an office entry logged against the family would make
  // the one record that says "the school decided this" point at the wrong person
  logAudit(byOffice ? String(payload.__meId || 'admin') : parent.ParentID,
    byOffice ? 'STUDENT_ABSENCE_BY_OFFICE' : 'STUDENT_ABSENCE', 'LEAVE_REQUEST_STD',
    run.leaveId + ' ' + run.from + (run.from === run.to ? '' : '–' + run.to));
  return { leaveId: run.leaveId, leaveIds: run.made.map(function (x) { return x.leaveId; }),
           studentId: student.StudentID, groupId: run.groupId, from: run.from, to: run.to,
           days: run.made.length, skipped: run.skipped, teacherNotified: notified };
}

/**
 * A teacher files a leave for a student and the LINKED PARENTS are notified. The leave then shows in
 * those parents' calendar only (studentLeaves). payload: { staffId, studentId, date, reason, type? }
 */
function handleTeacherStudentLeave(payload) {
  payload = payload || {};
  var staff = resolveStaff_(payload);
  if (!payload.studentId || !payload.date) throw apiError_('BAD_INPUT', 'ต้องระบุนักเรียนและวันที่');
  assertStaffCoversStudent_(staff, payload.studentId);        // เฉพาะชั้นที่ตัวเองดูแล (ผอ. 2026-10-21)
  var student = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
    function (s) { return String(s.StudentID) === String(payload.studentId); });
  if (!student) throw apiError_('STUDENT_NOT_FOUND', 'ไม่พบข้อมูลนักเรียน');
  var sheet = sheet_(getMainSpreadsheet_(), 'LEAVE_REQUEST_STD');
  ensureColumns_(sheet, ['Type', 'FiledBy', 'DateTo', 'GroupID']);
  var dates = leaveDaysIn_(payload.date, payload.dateTo);
  var run = fileLeaveRun_(sheet, student, dates, {
    Reason: payload.reason || '', Type: payload.type || '', Status: 'Notified',
    TeacherNotified: 'YES', FiledBy: staff.StaffID
  });
  if (!run.made.length) {
    logAudit(staff.StaffID, 'TEACHER_STUDENT_LEAVE_DUP', 'LEAVE_REQUEST_STD', run.leaveId);
    return { leaveId: run.leaveId, studentId: student.StudentID, parentNotified: false,
             duplicate: true, days: 0, skipped: run.skipped };
  }
  // notify every parent linked to this student — once for the whole run, not once per day
  var span = leaveSpanLabel_(run.made.map(function (x) { return x.date; }));
  /* NOBODY TOLD US is a question to the family, not a leave filed for them. */
  var msg = String(payload.type || '') === 'ขาด'
    ? '🏠 ' + student.Name + ' หยุดเรียนวันที่ ' + span + ' และคุณครูยังไม่ได้รับแจ้งลา\n' +
      (payload.reason ? String(payload.reason) + '\n' : '') + 'น้องสบายดีไหมคะ หากสะดวกรบกวนแจ้งคุณครูด้วยนะคะ'
    : '🏠 คุณครูแจ้งลาให้ ' + student.Name + ' วันที่ ' + span + '\n' + (stdLeaveDesc_(payload.type, payload.reason) || '-');
  var sent = notifyStudentParents_(student, msg, 'parent.leave');
  logAudit(staff.StaffID, 'TEACHER_STUDENT_LEAVE', 'LEAVE_REQUEST_STD',
    run.leaveId + ' ' + run.from + (run.from === run.to ? '' : '–' + run.to));
  return { leaveId: run.leaveId, leaveIds: run.made.map(function (x) { return x.leaveId; }),
           studentId: student.StudentID, groupId: run.groupId, from: run.from, to: run.to,
           days: run.made.length, skipped: run.skipped, parentNotified: sent };
}

/**
 * LINE-notify every parent linked to a student (USER_LINKS + PARENTS.LineUID). Returns count sent.
 *
 * 🔴 `topic` IS REQUIRED, AND IT IS REQUIRED BECAUSE OF WHAT HAPPENED WITHOUT IT (2026-10-09).
 *
 * This function used to take (student, text) and send. No config, no condition — four callers, four
 * topics, none of them switchable. The ผอ. saw two of them arrive at families and asked, for the
 * second time, why the system was pushing LINE when the school had turned notifications off. It had
 * not turned THESE off, because there was nothing to turn off.
 *
 * Now every caller must say what KIND of message this is, and `notifyChannels_` decides. Omit the
 * topic and nothing is sent at all — see the note on LINE_TOPIC_KEYS_ in Line.gs.
 *
 * 🔔 AND SINCE 2026-10-10 IT WRITES THE FAMILY'S BELL TOO, when the topic's `app` channel is on.
 * That bell did not exist before today (see inboxAddStudent_ in Notify.gs): the parent branch of
 * handleNotifications read an array nothing ever wrote to. One row per CHILD, so both parents see
 * it once, and it costs no LINE quota — which is the whole point of letting a topic be "แจ้งในแอป
 * พอ" rather than forcing every school to choose between LINE and nothing.
 *
 * Returns the number of LINE pushes, which is what the callers report as `parentNotified`.
 */
function notifyStudentParents_(student, text, topic) {
  var ch = notifyChannels_(topic);               // 🔴 fails closed — an undeclared topic does nothing
  if (ch.app) {
    try { inboxAddStudent_(topic === 'emergency' ? 'emergency' : 'parent',
      text, '', student && student.StudentID); } catch (e) {}
  }
  if (!ch.line) return 0;
  var sent = 0, seen = {};
  var push = function (uid) { if (uid && !seen[uid]) { seen[uid] = 1; try { linePushText_(uid, text); sent++; } catch (e) {} } };
  readObjects_(sheet_(getMainSpreadsheet_(), 'PARENTS')).forEach(function (p) {
    if (String(p.StudentID) === String(student.StudentID) && p.LineUID) push(p.LineUID);
  });
  readObjects_(sheet_(getMainSpreadsheet_(), 'USER_LINKS')).forEach(function (l) {
    if (String(l.StudentID) === String(student.StudentID) && l.UserUID) push(l.UserUID);
  });
  return sent;
}

/** Admin: notify the parents of several students that this month's bill was issued (LINE + inbox fallback). */
function handleNotifyBills(p) {
  p = p || {};
  var ids = (p.studentIds || []).filter(function (x) { return !!x; });
  var month = p.month || dateStr_(new Date()).slice(0, 7);
  var stSheet = sheet_(getMainSpreadsheet_(), 'STUDENTS');
  var n = 0;
  ids.forEach(function (sid) {
    var st = findObject_(stSheet, function (s) { return String(s.StudentID) === String(sid); });
    if (!st) return;
    var msg = '🧾 ออกบิลค่าเทอมเดือน ' + month + ' ของ ' + (st.Nickname || st.Name) + ' แล้ว — เปิดแอปเพื่อดู/ชำระเงิน';
    try { if (notifyStudentParents_(st, msg, 'parent.bill') > 0) n++; } catch (e) {}
  });
  return { ok: true, notified: n, month: month };
}

/** True if a staff member covers a given class (Department/Classes = '*' | comma-list containing it). */
function staffCoversClass_(s, className) {
  var d = String((s && s.Department) || '') + ',' + String((s && s.Classes) || '');
  if (d.indexOf('*') >= 0) return true;
  return d.split(',').map(function (x) { return x.trim(); }).indexOf(String(className)) >= 0;
}
/* ═══ 🔴 เด็กคนนี้อยู่ในชั้นที่ครูคนนี้ดูแลหรือเปล่า ═══════════════════════════════════════════
 *
 * ผอ. 2026-10-21: "จำกัดให้ครูดำเนินการได้เฉพาะชั้นเรียนที่ตนเองดูแล แต่หัวหน้าครูทำได้ทั้งหมด"
 *
 * พบโดย tools/audit_system.js (R2): มีเจ็ดเส้นทางที่ครูคนใดก็ได้ทำกับเด็ก **คนใดก็ได้ทั้งโรงเรียน**
 * ลงเวลาแทน · แจ้งลาแทน · ตอบสมุดบันทึก · ส่งสมุดบันทึก (เดี่ยวและหลายคน) · ประเมิน DSPM ·
 * บันทึกข้อมูลประกัน — ทุกอย่างเป็นงานที่ครู *ควร* ทำได้ คำถามคือ "กับเด็กคนไหน"
 *
 * วันนี้คำตอบคือทุกคน · โรงเรียนเดียว 10 คนเชื่อใจกันได้ แต่ยี่สิบโรงเรียนไม่ใช่เรื่องเดียวกัน
 * และนี่ไม่ใช่เรื่อง "ไม่ไว้ใจครู" — มันคือการทำให้ความผิดพลาดกลายเป็นเรื่องเล็ก: กดผิดคน
 * ในรายชื่อ 26 คนที่ตัวเองสอน แก้ง่ายกว่ากดผิดคนในรายชื่อ 300 คนทั้งโรงเรียน
 *
 * 🔴 หัวหน้าครูคือ Department '*' — กฎเดียวกับที่ทุกหน้าจอใช้มาตลอด ไม่ใช่กฎใหม่
 *
 * 🔴 และข้อความปฏิเสธไม่เอ่ยชื่อเด็ก: ครูที่ไม่มีสิทธิ์กับเด็กคนนั้น ไม่ควรได้รู้จากข้อความ
 * ปฏิเสธว่าเด็กคนนั้นมีตัวตนอยู่ในระบบหรือเปล่า และอยู่ชั้นไหน
 */
function assertStaffCoversStudent_(staffOrId, studentId) {
  var sid = String(studentId || '');
  if (!sid) return null;
  /* 🔴 ไม่มี staffId = ผู้เรียกไม่ใช่พนักงาน — และนั่นคือ "ผู้ปกครอง" ซึ่งมีด่านของตัวเองอยู่แล้ว
   *
   * applyIdentity_ **ลบ** staffId ทิ้งสำหรับเซสชันผู้ปกครอง (เพื่อไม่ให้ปลอมเป็นพนักงานได้) และ
   * **ใส่** ให้เสมอสำหรับเซสชันครู/หัวหน้า ดังนั้น "มี staffId" ⟺ "ผู้เรียกเป็นพนักงาน"
   *
   * เส้นทางอย่าง submitInsurance ถูกเรียกได้ทั้งจากผู้ปกครอง (กรอกประกันของลูกตัวเอง) และจากครู
   * ฝั่งผู้ปกครอง applyIdentity_ ปฏิเสธ studentId ที่ไม่ใช่ลูกตัวเองไปแล้วด้วย parentOwnsStudent_
   * การบังคับให้ต้องมีแถวพนักงานตรงนี้ จะทำให้ผู้ปกครองกรอกประกันของลูกตัวเองไม่ได้
   *
   * (ส่วนเส้นทางของครูล้วน — ลงเวลาแทน/สมุดบันทึก/DSPM — ผ่าน resolveStaff_ ซึ่งโยน
   *  STAFF_NOT_FOUND ไปก่อนแล้ว จึงไม่มีทางมาถึงบรรทัดนี้โดยไม่มีแถวพนักงาน) */
  if (!staffOrId) return null;
  var me = (staffOrId && staffOrId.StaffID) ? staffOrId : staffRowById_(staffOrId);
  if (!me || !me.StaffID) throw apiError_('NO_ACCESS', 'ไม่พบข้อมูลผู้ใช้งาน');
  // แอดมินและผู้ตรวจ (Observer) ไม่ผ่านทางนี้อยู่แล้ว (applyIdentity_ คืน payload ก่อน) — เขียนไว้
  // ให้ชัดเพื่อกรณีที่ถูกเรียกจากที่อื่นในอนาคต
  var role = String(me.Role || ''), lvl = String(me.PositionLevel || '');
  if (role === 'Admin' || lvl === 'Admin' || role === 'Observer' || lvl === 'Observer') return null;
  var st = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
    function (s) { return String(s.StudentID) === sid; });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบข้อมูลนักเรียน');
  if (!staffCoversClass_(me, st.Class)) {
    throw apiError_('NO_ACCESS', 'ทำรายการได้เฉพาะนักเรียนในชั้นที่ท่านดูแล — หากต้องดูแลชั้นอื่นด้วย กรุณาแจ้งแอดมิน');
  }
  return st;
}

/**
 * Notify the teacher(s) who look after this student's class (+fallback Admins). Covers BOTH the CLASSES
 * homeroom teacher AND any staff whose Department/Classes includes the student's class (so e.g. ครูจอย
 * who looks after Nursery Baby is notified even without a CLASSES row). Dedupes by LineUID.
 */
/**
 * IS THIS PERSON ON DUTY TODAY? Asked before anyone is notified about anything.
 *
 * Reported 2026-09-01: an OBSERVER was receiving a LINE push for every leave, every comment and
 * every child arriving all morning. An Observer is a read-only auditor — the role exists to look at
 * the school without touching it — so there is no action for them to take about a child arriving at
 * 07:20, and being sent every one of them is neither useful to them nor affordable: the school's
 * free LINE quota is exhausted and the switch was believed to be off.
 *
 * The filter below excluded Role 'Admin' and nothing else. Observer is not Admin, so it fell
 * straight through. It also never looked at EndDate, so a teacher whose last day was the 31st was
 * still being notified on the 1st — reported in the same message.
 *
 * ENDED IS COMPARED HERE, not read from the engine: this is a .gs handler and the engine's
 * staffEnded_ is not in scope. Same rule, deliberately duplicated in the smallest possible form.
 */
function staffOnDuty_(s) {
  if (!s || !s.StaffID) return false;
  var role = String(s.Role || '');
  // Admin has the 🔔 inbox and the whole dashboard; Observer may not act on anything at all.
  if (role === 'Admin' || role === 'Observer') return false;
  if (String(s.Status || 'ACTIVE').toUpperCase() !== 'ACTIVE') return false;
  // EndDate is a LAST WORKING DAY, so it stops mattering only once it has PASSED
  var end = ymdCell_(s.EndDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(end) && dateStr_(new Date()) > end) return false;
  /* ...nor anyone whose FIRST day has not come. Found by the test written for v386: a teacher hired
   * for Nursery 1 starting tomorrow was already being sent every arrival, comment and leave for the
   * class — an inbox full of a job she cannot do yet, about children she has not met. The same
   * reasoning as the EndDate line directly above, at the other end of the employment.
   * A blank StartDate is not a date and never refuses anybody. */
  var start = ymdCell_(s.StartDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(start) && dateStr_(new Date()) < start) return false;
  // ...nor anyone on temporary leave: they are not at the nursery, so there is nothing they can do
  // about a child arriving, and a notification they cannot act on is only a message they have to read
  var pf = ymdCell_(s.PauseFrom), pt = ymdCell_(s.PauseTo), td = dateStr_(new Date());
  if (/^\d{4}-\d{2}-\d{2}$/.test(pf) && td >= pf && !(/^\d{4}-\d{2}-\d{2}$/.test(pt) && td >= pt)) return false;
  return true;
}

function notifyStudentTeacher_(student, text, opts) {
  opts = opts || {};
  var seenStaff = {}, seenUid = {}, sent = false, inboxed = 0;
  // Every targeted teacher gets an IN-APP inbox row, and a LINE push only if they have a UID. This
  // used to be LINE-only, so with the school's free quota exhausted a parent's comment reached
  // nobody at all — the teacher's bell was simply empty.
  /* THE LINE HALF IS BEHIND THE SAME KIND OF SWITCH THE ADMIN PUSHES ARE. The school's free plan
   * caps messages at ~300/month and the quota is exhausted; notifyAdmins_ has been inbox-only since
   * that happened, but this path kept pushing LINE for every leave, comment and arrival, which is by
   * far the highest-volume traffic in the app. The school believed it was off (2026-09-01).
   *
   * The IN-APP INBOX IS ALWAYS WRITTEN either way — that is the teacher's 🔔 bell, it costs nothing,
   * and it is what makes turning LINE off safe. Emergencies do not come through here at all
   * (notifyAdminsUrgent_ pushes LINE regardless, by design). Default off, like the admin switch.
   *
   * 🔴 ONE SWITCH BECAME THREE (2026-10-10). `StaffLineNotify` covered arrivals, leaves and journal
   * comments together, so a school that wanted to know about a leave had to accept a push for every
   * child walking through the door — which is the highest-volume message in the app, and why the
   * school turned the whole thing off and stopped hearing about leaves too. `opts.topic` now names
   * which of the three this is. THE GATE IS ON THE LINE HALF ONLY: the bell still rings for
   * everything, every time, which is exactly what makes a topic safe to switch off. */
  var chans = notifyChannels_(opts.topic);
  var lineOn = chans.line, appOn = chans.app;
  /* 🔴 เก็บรายชื่อไว้ก่อน แล้วเขียนทีเดียวตอนท้าย — ไม่เขียนทีละคน
   *
   * ของเดิมเรียก inboxAdd_ ต่อครูหนึ่งคน และ inboxAdd_ หนึ่งครั้ง = อ่าน ADMIN_INBOX ทั้งชีต
   * (เพื่อกันซ้ำ) + ต่อท้าย 1 แถว + ล้าง cache · การล้าง cache ทำให้รอบถัดไปอ่านเย็นเสมอ
   * ครู 3 คนจึงเท่ากับอ่านทั้งชีตแบบเย็น 3 ครั้ง ภายในล็อกเขียน ขณะผู้ปกครองยืนรออยู่หน้าโรงเรียน
   *
   * วัดจากคนใช้จริง 2026-10-26: parentCheckin p50 = 21.5s (ทั้งระบบ 8.1s) · ช้าสุด 115.2s
   * ดูเหตุผลเต็มที่ inboxAddMany_ ใน src/Notify.gs */
  var inboxFor = [];
  var reach = function (staff) {
    if (!staff || !staff.StaffID || seenStaff[staff.StaffID]) return;
    if (!staffOnDuty_(staff)) return;              // observers, admins, and anyone who has left
    seenStaff[staff.StaffID] = 1;
    if (appOn) { inboxFor.push(staff.StaffID); inboxed++; }
    var uid = staff.LineUID;
    if (lineOn && uid && !seenUid[uid]) { seenUid[uid] = 1; if (linePushText_(uid, text)) sent = true; }
  };
  var staffRows = readObjects_(sheet_(getHrSpreadsheet_(), 'STAFF'));
  // 1) homeroom teacher from CLASSES
  var cls = findObject_(sheet_(getMainSpreadsheet_(), 'CLASSES'),
    function (c) { return String(c.ClassName) === String(student.Class) || String(c.ClassID) === String(student.Class); });
  if (cls && cls.TeacherID) {
    var t = null;
    staffRows.forEach(function (s) { if (String(s.StaffID) === String(cls.TeacherID)) t = s; });
    reach(t);
  }
  // 2) any staff ON DUTY whose Department/Classes covers this class. staffOnDuty_ (checked inside
  //    reach) is what decides; the role/status test that used to live here let an Observer through.
  staffRows.forEach(function (s) { if (staffCoversClass_(s, student.Class)) reach(s); });
  // ...แล้วเขียนกล่องข้อความของทุกคนในครั้งเดียว
  if (inboxFor.length) inboxAddMany_(opts.category, text, opts.ref, inboxFor);
  // Fallback to the Admin in-app inbox only when nobody at all was reached. Routine check-in/out pass
  // adminFallback:false so they don't flood the inbox; leaves keep it so they're never lost.
  if (!inboxed && !sent && opts.adminFallback !== false) notifyAdmins_(text, opts.category, opts.ref);
  return sent || inboxed > 0;
}

/**
 * A PARENT CORRECTS OR WITHDRAWS THEIR OWN NOTICE.
 *
 * Filing a leave was one-way: a family who wrote the wrong date, picked the wrong child, or whose
 * plans changed had to ring the school and ask somebody to go and edit a spreadsheet. Asked
 * 2026-08-29.
 *
 * THREE THINGS ARE CHECKED, in this order, and each refusal says which one it was — "แก้ไขไม่ได้"
 * on its own tells a family nothing about what to do next.
 *
 *   1. IT IS THEIR CHILD. applyIdentity_ already refuses a studentId a parent is not linked to, so
 *      this is the second lock rather than the first — but the leave is found by LeaveID, and an id
 *      is a guess anybody can make, so the row's own StudentID is compared as well.
 *
 *   2. TODAY OR LATER, NEVER THE PAST. A leave for a day that has already happened is not a plan
 *      any more, it is the ATTENDANCE RECORD of a day the school taught: the register, the absence
 *      count, and the teacher's own account of who was there. Editing it afterwards would let a
 *      family quietly rewrite history. The school can still do it (handleEditStudentLeave).
 *
 *   3. ONLY WHAT THE FAMILY THEMSELVES FILED. A leave a TEACHER entered (FiledBy) is the school
 *      saying a child was not here — the school's record to correct, not the family's.
 */
function parentOwnLeave_(p) {
  var sh = sheet_(getMainSpreadsheet_(), 'LEAVE_REQUEST_STD');
  var l = findObject_(sh, function (r) { return String(r.LeaveID) === String(p.leaveId); });
  if (!l) throw apiError_('NOT_FOUND', 'ไม่พบใบลานี้');
  if (String(l.StudentID) !== String(p.studentId)) throw apiError_('NO_ACCESS', 'ใบลานี้ไม่ใช่ของบุตรหลานท่าน');
  if (String(l.FiledBy || '').trim()) throw apiError_('FILED_BY_SCHOOL', 'ใบลานี้คุณครูเป็นผู้บันทึก — กรุณาติดต่อโรงเรียน');
  var d = otNormDate_(l.Date), today = dateStr_(new Date());
  if (d < today) throw apiError_('LEAVE_PAST',
    'ใบลาของวันที่ผ่านมาแล้วแก้ไขไม่ได้ — เป็นบันทึกการมาเรียนของวันนั้น · กรุณาติดต่อโรงเรียน');
  return { sh: sh, row: l, today: today };
}
/** Parent edits their own future/today leave. payload: { studentId, leaveId, date?, reason?, type? } */
function handleParentEditLeave(p) {
  p = p || {};
  var parent = resolveParent_(p);
  var f = parentOwnLeave_(p);
  var patch = {};
  if (p.date != null) {
    var nd = otNormDate_(p.date);
    if (nd < f.today) throw apiError_('LEAVE_PAST', 'เลือกวันที่ย้อนหลังไม่ได้ — กรุณาเลือกวันนี้หรือวันถัดไป');
    // moving it onto a day this child already has a leave for would leave two rows for one day, and
    // the register would then disagree with itself about that morning
    if (nd !== otNormDate_(f.row.Date)) {
      var clash = findObject_(f.sh, function (r) {
        return String(r.StudentID) === String(p.studentId) && otNormDate_(r.Date) === nd &&
               String(r.LeaveID) !== String(p.leaveId); });
      if (clash) throw apiError_('DUPLICATE', 'วันที่นี้แจ้งลาไว้แล้ว');
    }
    patch.Date = nd;
  }
  if (p.reason != null) patch.Reason = p.reason;
  if (p.type != null) patch.Type = p.type;
  updateRow_(f.sh, f.row._row, patch);
  if (typeof cacheDel_ === 'function') { cacheDel_('col:LEAVE_REQUEST_STD'); cacheDel_('rows:LEAVE_REQUEST_STD'); }
  // the teacher was told about the original; a change to it is news to exactly the same person
  try {
    var stu = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
      function (s) { return String(s.StudentID) === String(p.studentId); }) || {};
    notifyStudentTeacher_(stu, '✏️ แก้ไขใบลา: ' + (stu.Name || p.studentId) + ' → วันที่ ' + (patch.Date || otNormDate_(f.row.Date)) +
      '\n' + (stdLeaveDesc_(p.type || f.row.Type, p.reason != null ? p.reason : f.row.Reason) || '-') +
      '\n(โดยผู้ปกครอง ' + parent.Name + ')', { topic: 'staff.leave' });
  } catch (e) {}
  logAudit(parent.ParentID, 'PARENT_LEAVE_EDIT', 'LEAVE_REQUEST_STD', String(p.leaveId));
  return { ok: true, leaveId: p.leaveId };
}
/** Parent cancels their own future/today leave. payload: { studentId, leaveId } */
function handleParentCancelLeave(p) {
  p = p || {};
  var parent = resolveParent_(p);
  var f = parentOwnLeave_(p);
  /* CANCELLING A RANGE CANCELS THE RANGE. A family who filed "away 21-24" and came back early means
   * all four days; cancelling one of the four would leave three rows behind with nothing on screen
   * saying they were still there.
   *
   * DAYS ALREADY PAST ARE LEFT ALONE, for the reason parentOwnLeave_ gives above: a day the school
   * has already taught is the register, not a plan. So cancelling 21-24 on the 23rd takes the 23rd
   * and 24th and leaves the 21st and 22nd standing as the record of two days the child was away. */
  var group = String(f.row.GroupID || '').trim();
  var rows = group
    ? readObjects_(f.sh).filter(function (r) { return String(r.GroupID || '').trim() === group; })
    : [f.row];
  rows = rows.filter(function (r) { return otNormDate_(r.Date) >= f.today; });
  if (!rows.length) throw apiError_('LEAVE_PAST',
    'ใบลาของวันที่ผ่านมาแล้วยกเลิกไม่ได้ — เป็นบันทึกการมาเรียนของวันนั้น · กรุณาติดต่อโรงเรียน');
  var dates = rows.map(function (r) { return otNormDate_(r.Date); }).sort();
  var when = leaveSpanLabel_(dates);
  rows.map(function (r) { return r._row; }).sort(function (a, b) { return b - a; })
      .forEach(function (n) { f.sh.deleteRow(n); });    // bottom-up so row indices stay valid
  if (typeof cacheDel_ === 'function') { cacheDel_('col:LEAVE_REQUEST_STD'); cacheDel_('rows:LEAVE_REQUEST_STD'); }
  /* THE TEACHER HAS TO BE TOLD. They were told the child was away; if that is withdrawn and nobody
   * says so, the class list still shows a child who is now expected — and on the day itself that is
   * a child nobody is looking for. */
  try {
    var stu = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
      function (s) { return String(s.StudentID) === String(p.studentId); }) || {};
    notifyStudentTeacher_(stu, '↩️ ยกเลิกใบลา: ' + (stu.Name || p.studentId) + ' วันที่ ' + when +
      '\n(โดยผู้ปกครอง ' + parent.Name + ' — นักเรียนจะมาเรียนตามปกติ)', { topic: 'staff.leave' });
  } catch (e) {}
  logAudit(parent.ParentID, 'PARENT_LEAVE_CANCEL', 'LEAVE_REQUEST_STD', String(p.leaveId) + ' ' + when);
  return { ok: true, cancelled: dates.length, dates: dates, from: dates[0], to: dates[dates.length - 1] };
}

/* 🔒 A DAY THAT HAS PASSED IS HISTORY (ผอ. 2026-12-17).
 * The admin may change or remove a child's leave for today or later — a parent changing plans — but
 * not one that has already happened: that day's absence is what the attendance, the absence
 * follow-ups and the class report were built from. Enforced HERE, not only by hiding buttons, so the
 * fast host (server/routes.js runs these same functions) and any old screen refuse it too.
 * Mirrored in webapp/engine.js (stdLeaveLocked_). */
function stdLeaveDay_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return dateStr_(v);
  return String(v == null ? '' : v).slice(0, 10);
}
function stdLeaveLocked_(l) { var d = stdLeaveDay_(l && l.Date); return !!d && d < dateStr_(new Date()); }

/** Admin edits a student leave in place. payload: { staffId, leaveId, date?, reason?, type? } */
function handleEditStudentLeave(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'LEAVE_REQUEST_STD');
  var l = findObject_(sh, function (r) { return String(r.LeaveID) === String(p.leaveId); });
  if (!l) throw apiError_('NOT_FOUND', 'ไม่พบการลา');
  if (stdLeaveLocked_(l)) throw apiError_('PAST_LOCKED', 'วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้ — แก้ได้เฉพาะวันนี้และวันข้างหน้า');
  if (p.date != null && String(p.date).slice(0, 10) < dateStr_(new Date())) throw apiError_('PAST_LOCKED', 'ย้ายการลาไปวันที่ผ่านมาแล้วไม่ได้ — เลือกวันนี้หรือวันข้างหน้า');
  var patch = {};
  if (p.date != null) patch.Date = p.date;
  if (p.reason != null) patch.Reason = p.reason;
  if (p.type != null) patch.Type = p.type;
  updateRow_(sh, l._row, patch);
  if (typeof cacheDel_ === 'function') { cacheDel_('col:LEAVE_REQUEST_STD'); cacheDel_('rows:LEAVE_REQUEST_STD'); }
  return { ok: true, leaveId: l.LeaveID };
}

/** Admin deletes a student leave. payload: { staffId, leaveId } */
function handleDeleteStudentLeave(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'LEAVE_REQUEST_STD');
  var l = findObject_(sh, function (r) { return String(r.LeaveID) === String(p.leaveId); });
  if (!l) throw apiError_('NOT_FOUND', 'ไม่พบการลา');
  if (stdLeaveLocked_(l)) throw apiError_('PAST_LOCKED', 'วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้ — แก้ได้เฉพาะวันนี้และวันข้างหน้า');
  sh.deleteRow(l._row);
  if (typeof cacheDel_ === 'function') { cacheDel_('col:LEAVE_REQUEST_STD'); cacheDel_('rows:LEAVE_REQUEST_STD'); }
  return { ok: true };
}

/** Admin batch-deletes student leaves. payload: { staffId, leaveIds:[...] } */
function handleDeleteStudentLeaves(p) {
  p = p || {};
  var ids = {}; (p.leaveIds || []).forEach(function (x) { ids[String(x)] = 1; });
  var sh = sheet_(getMainSpreadsheet_(), 'LEAVE_REQUEST_STD');
  var hit = readObjects_(sh).filter(function (r) { return ids[String(r.LeaveID)]; });
  // all or nothing: one past day in the selection refuses the whole batch, so nothing half-happens
  if (hit.some(stdLeaveLocked_)) throw apiError_('PAST_LOCKED', 'วันที่ผ่านมาแล้วแก้ไขหรือลบไม่ได้ — แก้ได้เฉพาะวันนี้และวันข้างหน้า');
  var rows = hit.map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
  rows.forEach(function (r) { sh.deleteRow(r); });   // bottom-up so indices stay valid
  if (typeof cacheDel_ === 'function') { cacheDel_('col:LEAVE_REQUEST_STD'); cacheDel_('rows:LEAVE_REQUEST_STD'); }
  return { ok: true, deleted: rows.length };
}
