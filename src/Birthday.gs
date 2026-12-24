/**
 * Birthday.gs — 🎂 the birthday greeting and 🎓 the certificate notice, to families.
 * ================================================================================================
 * Asked by the ผอ. 2026-12-24, three things in one message:
 *   1. "แจ้ง LINE ถึงคุณครูเมื่อทำเงินเดือนเสร็จ"          → src/Payroll.gs (topic staff.payslip)
 *   2. "วันเกิดเด็ก ส่งการ์ดอวยพรในแอปและ LINE ผู้ปกครอง ข้อความตามอายุ 1/2/3 ขวบ" → here
 *   3. "ส่งใบประกาศนียบัตรถึง LINE ผู้ปกครอง"             → here + the parent's own certificate screen
 *
 * BOTH ARE TOPICS LIKE EVERY OTHER FAMILY MESSAGE (LINE_TOPIC_KEYS_ in Line.gs): parent.birthday and
 * parent.certificate, each with its 📱/💬 boxes in การแจ้งเตือน, and both start OFF like the other
 * fifteen — the school chose "ปิดทั้งหมด แล้วค่อยเปิดเอง" (10/10) and a new topic is no exception.
 * The birthday CARD on the family's home screen is not a message and needs no switch: it is drawn
 * from the child's own date of birth, on the family's own phone, on the day.
 *
 * 🔴 THE GREETING TEXT EXISTS TWICE — here (for LINE and the 🔔) and in webapp/app.js BDAY_BODY (for
 * the card) — because the live app does not load engine.js. tools/test_birthday_cert.js fails if the
 * two ever say different things: a family must not read one wish on LINE and another in the app.
 *
 * 🎓 THE CERTIFICATE ITSELF IS STILL NEVER BUILT HERE (see Certificate.gs). LINE carries a notice and
 * a button; the sheet is drawn on the family's own phone by webapp/certificate.js, exactly as on the
 * admin's — so a document with a named child still exists only on the devices of the people it is for.
 */

/* Approved by the ผอ. 2026-12-24 ("ใช้แบบนี้ได้เลย"). `{school}` is SCHOOL_CONFIG.SchoolName. */
var BDAY_BODY_ = {
  1: 'ขวบปีแรกผ่านไปอย่างอบอุ่น คุณครูทุกคนที่ {school} ขอให้น้องแข็งแรง ยิ้มเก่ง และเติบโตอย่างมีความสุขนะคะ',
  2: 'ขอให้น้องสนุกกับการเรียนรู้สิ่งใหม่ทุกวัน พูดเก่ง เดินเก่ง และแข็งแรงสมวัย คุณครูรักน้องนะคะ',
  3: 'ขอให้น้องเป็นเด็กดี มีน้ำใจ ช่างคิดช่างถาม และมีความสุขกับเพื่อน ๆ ทุกวัน จากคุณครูทุกคนที่ {school}',
  4: 'ขอให้น้องเติบโตอย่างแข็งแรง เก่ง ดี และมีความสุข พร้อมก้าวต่อไปอย่างมั่นใจ จากคุณครูทุกคนที่ {school}'
};
var CERT_NOTICE_BODY_ = 'ใบประกาศของน้องพร้อมแล้ว เปิดดูและบันทึกลงเครื่องได้ในแอป ขอแสดงความยินดีด้วยนะคะ';

/** 'น้องมะลิ' — once. A nickname the school already wrote as 'น้องมะลิ' is not made 'น้องน้องมะลิ'. */
function nongOf_(nick) {
  var n = String(nick || '').trim();
  if (!n) return 'น้อง';
  return /^น้อง/.test(n) ? n : 'น้อง' + n;
}
/** The school's name for "จากคุณครูทุกคนที่ …"; with none set, the sentence still reads. */
function bdaySchool_(body) {
  var name = String(getConfig_('SchoolName', '') || '').trim();
  return body.split('ที่ {school}').join(name ? 'ที่ ' + name : 'ที่โรงเรียน');
}
/** { title, body, full } for a child turning `age`. full is the 🔔 row and the LINE alt text. */
function birthdayText_(age, nick) {
  var a = Math.max(1, parseInt(age, 10) || 1);
  var body = bdaySchool_(BDAY_BODY_[a >= 4 ? 4 : a]);
  var title = 'สุขสันต์วันเกิด ' + a + ' ขวบ';
  return { title: title, nong: nongOf_(nick), body: body,
           full: '🎂 ' + title + ' ' + nongOf_(nick) + ' 🎉 ' + body + ' 💛' };
}

/** The app's address for a LINE button — LIFF when configured, else nothing (the button is left out). */
function appLink_(view) {
  var liff = String(getConfig_('LiffID', '') || '');
  if (!liff || liff.indexOf('<FILL') === 0) return '';
  return 'https://liff.line.me/' + liff + (view ? '?view=' + encodeURIComponent(view) : '');
}

/**
 * One LINE Flex bubble: a coloured header (two lines), a wrapped body, and a button when there is an
 * app link. Kept to the smallest set of properties LINE documents for a bubble, because a Flex
 * message LINE rejects is a 400 — and a 400 here is a birthday that silently never arrived.
 */
function noticeFlex_(alt, color, head1, head2, body, btnLabel, uri) {
  var bubble = {
    type: 'bubble',
    header: { type: 'box', layout: 'vertical', backgroundColor: color, paddingAll: '20px', contents: [
      { type: 'text', text: head1, color: '#FFFFFF', size: 'md', weight: 'bold', wrap: true },
      { type: 'text', text: head2, color: '#FFFFFF', size: 'xl', weight: 'bold', wrap: true, margin: 'sm' }
    ] },
    body: { type: 'box', layout: 'vertical', contents: [
      { type: 'text', text: body, wrap: true, size: 'md', color: '#333333' }
    ] }
  };
  if (uri) {
    bubble.footer = { type: 'box', layout: 'vertical', contents: [
      { type: 'button', style: 'primary', color: color, height: 'sm',
        action: { type: 'uri', label: btnLabel, uri: uri } }
    ] };
  }
  return { type: 'flex', altText: String(alt).slice(0, 400), contents: bubble };
}

/** Every LINE id that belongs to this child's family, once each (PARENTS.LineUID + USER_LINKS). */
function studentParentUids_(studentId) {
  var out = [], seen = {}, sid = String(studentId || '');
  var add = function (u) { u = String(u || '').trim(); if (u && !seen[u]) { seen[u] = 1; out.push(u); } };
  try {
    readObjects_(sheet_(getMainSpreadsheet_(), 'PARENTS')).forEach(function (p) {
      if (String(p.StudentID) === sid) add(p.LineUID); });
  } catch (e) {}
  try {
    readObjects_(sheet_(getMainSpreadsheet_(), 'USER_LINKS')).forEach(function (l) {
      if (String(l.StudentID) === sid) add(l.UserUID); });
  } catch (e) {}
  return out;
}

/**
 * Tell a family something under `topic`: the 🔔 row when 📱 is ticked, the Flex bubble to every
 * parent when 💬 is. Returns how many LINE pushes went.
 */
function familyNotice_(topic, studentId, bellText, ref, flex) {
  var ch = notifyChannels_(topic);                 // 🔴 fails closed — an undeclared topic does nothing
  if (ch.app) { try { inboxAddStudent_('parent', bellText, ref || '', studentId); } catch (e) {} }
  if (!ch.line) return 0;
  var sent = 0;
  studentParentUids_(studentId).forEach(function (uid) {
    try { if (lineFlexPush_(uid, flex)) sent++; } catch (e) {}
  });
  return sent;
}

/* ═══ 🎂 07:00 EVERY DAY — WEEKENDS AND HOLIDAYS INCLUDED ═══════════════════════════════════════
 * A birthday on a Saturday is still a birthday, and a greeting on Monday is a greeting for the wrong
 * day — so unlike the digests this does NOT skip closed days.
 *
 * WHO: the engine's own birthday list (studentAlerts — the same one the teachers' calendars show),
 * so "active", "has a DOB" and the age are decided once for the whole app. A 29 February child is
 * greeted on the 28th in a year that has no 29th.
 *
 * ONCE A DAY, even if the trigger fires twice or an admin re-installs triggers at 07:05: the day's
 * greeted ids are kept in a Script Property, and a child already greeted today is skipped.
 */
function birthdayMorning_() {
  if (typeof freezeSkip_ === 'function' && freezeSkip_('birthdayMorning_')) return;   // 🧊 WRITE_FREEZE
  var ch = notifyChannels_('parent.birthday');
  if (!ch.app && !ch.line) return;                 // nothing would be sent — do not even read the roster
  var today = dateStr_(new Date());
  var mo = Number(today.slice(5, 7)), dd = Number(today.slice(8, 10)), yy = Number(today.slice(0, 4));
  var leap = (yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0;
  var res = engineDispatch_('studentAlerts', { role: 'Admin', month: today.slice(0, 7) }) || {};
  var kids = (res.birthdays || []).filter(function (b) {
    return b.day === dd || (mo === 2 && dd === 28 && !leap && b.day === 29);
  });
  if (!kids.length) return;
  var props = PropertiesService.getScriptProperties();
  var doneRaw = String(props.getProperty('BDAY_SENT') || '');
  var done = doneRaw.indexOf(today + ':') === 0 ? doneRaw.slice(11).split(',') : [];
  var link = appLink_('');
  kids.forEach(function (b) {
    if (done.indexOf(String(b.studentId)) >= 0) return;
    var age = Number(b.turning) || 0;
    if (age < 1) return;                           // born this year: there is no birthday to wish yet
    var t = birthdayText_(age, b.nick || b.name);
    var flex = noticeFlex_(t.full, '#E8578A', '🎂 ' + t.title, t.nong, t.body, 'เปิดแอป', link);
    try { familyNotice_('parent.birthday', b.studentId, t.full, 'bday|' + b.studentId, flex); } catch (e) {}
    done.push(String(b.studentId));
    props.setProperty('BDAY_SENT', today + ':' + done.join(','));
  });
}

/* ═══ 🎓 THE CERTIFICATE IS READY ═══════════════════════════════════════════════════════════════
 * Called by handleMarkCertIssued for each child stamped for the FIRST time. A re-issue (the ผอ.
 * changing the date and printing again — allowed, see Certificate.gs) does not message the family a
 * second time: nothing new has happened from where they stand. */
function notifyCertIssued_(student) {
  if (!student || !student.StudentID) return 0;
  var nong = nongOf_(student.Nickname || student.NameTH || student.Name);
  var bell = '🎓 ใบประกาศนียบัตรของ' + nong + ' พร้อมแล้ว — เปิดดูและบันทึกได้ที่หน้าหลัก';
  var flex = noticeFlex_(bell, '#B8902E', '🎓 ใบประกาศนียบัตร', nong + ' · จบการศึกษา',
    CERT_NOTICE_BODY_, 'เปิดดูใบประกาศ', appLink_(''));
  return familyNotice_('parent.certificate', student.StudentID, bell, 'cert|' + student.StudentID, flex);
}

/**
 * Parent (or admin): what this child's certificate says, and the artwork to draw it with.
 *
 * { issued:false } until the school has issued one — the family screen offers nothing before that.
 * The studentId is held to the caller's own children by applyIdentity_ (Code.gs), and a PARENT must
 * send one (refused otherwise there), so this can never answer for somebody else's child.
 *
 * The signature travels to the family's phone here, as it already does for receipts (docSignature):
 * it is printed on the sheet they are being given, so it is in their hands either way.
 */
function handleMyCertificate(p) {
  p = p || {};
  var st = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'), function (s) {
    return String(s.StudentID) === String(p.studentId || ''); });
  if (!st) throw apiError_('NOT_FOUND', 'ไม่พบนักเรียน');
  var issue = ymdCell_(st.CertIssuedDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issue)) return { issued: false };
  return {
    issued: true, issueDate: issue,
    student: { studentId: String(st.StudentID), name: String(st.NameTH || st.Name || ''), nameEN: String(st.NameEN || ''),
               nick: String(st.Nickname || ''), nickEN: String(st.NicknameEN || '') },
    text: handleCertText(),
    assets: handleCertAssets()
  };
}
