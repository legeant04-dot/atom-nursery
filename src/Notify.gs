/**
 * Notify.gs — notification hub: in-app Admin inbox + time-window digests + emergency push.
 * ------------------------------------------------------------------
 * Why: the free LINE push plan caps messages per month (~300). Routine admin approvals used to
 * LINE-push every admin on every event and exhausted the quota. Now those land in an IN-APP inbox
 * (the header 🔔 bell) and only reach LINE when SCHOOL_CONFIG AdminLineNotify='true'. EMERGENCIES
 * (accident/injury) always push LINE regardless, and — when the teacher ticks the box — the parents too.
 * Two daily DIGESTS (10:00 morning, 20:00 evening) summarise the day into ONE message instead of many.
 * ------------------------------------------------------------------
 */

/* ===== WHO GETS A LINE PUSH, BY NAME AND BY TOPIC =================================================
 * Asked 2026-09-01: "ต้องการให้ Line OA แจ้งเตือนไปที่ Admin หรือคนที่ระบบกำหนด … หรือสามารถกำหนดได้ว่า
 * จะแจ้งเตือนไปที่ใครบ้าง ไม่แจ้งใครบ้าง เฉพาะเรื่องไหนที่ระบบจะแจ้งไป".
 *
 * Until now the only control was AdminLineNotify: every Admin-role user, about everything, or
 * nobody. On a plan capped at 300 messages a month that is not a setting anybody can use — the
 * school turned it off and lost the notifications they DID want along with the ones they did not.
 *
 * A row per person, with the topics they asked for. `Topics` is a comma-separated list of the same
 * category names inboxAdd_ files by, or '*' for everything. Nobody on the list, nobody pushed — the
 * list IS the switch, so there is no way to have a recipient configured and silently not reach them.
 *
 * EMERGENCIES IGNORE THE TOPIC FILTER. A child has been hurt; that is not a subscription. Everyone
 * active on the list gets it, whatever they ticked. Removing yourself from the list entirely is the
 * only way out, which is a decision somebody has to make deliberately.
 */
var LINE_TOPICS_ = ['approval', 'leave', 'ot', 'payment', 'registration', 'comment', 'injury', 'digest', 'payslip'];
function lineRecipientsSheet_() {
  var ss = getMainSpreadsheet_();
  var sh = ss.getSheetByName('LINE_RECIPIENTS');
  if (!sh) { sh = ss.insertSheet('LINE_RECIPIENTS'); sh.appendRow(['Name', 'LineUID', 'Topics', 'Active', 'Note']); }
  return sh;
}
/** Everyone who should get a LINE push about `category`. Emergencies reach every active row. */
function lineRecipientsFor_(category) {
  var cat = String(category || '').trim() || 'approval';
  var urgent = (cat === 'emergency' || cat === 'injury');
  try {
    return readObjects_(lineRecipientsSheet_()).filter(function (r) {
      if (!String(r.LineUID || '').trim()) return false;
      if (!/^(yes|true|1|y)$/i.test(String(r.Active == null ? 'YES' : r.Active).trim())) return false;
      if (urgent) return true;                       // see the note above — not a subscription
      /* '*' means every topic; EMPTY MEANS NONE. Those have to be different, or unticking every box
       * would quietly subscribe somebody to everything — the opposite of what the person doing the
       * unticking asked for, on a channel that costs money per message. Fails closed. */
      var t = String(r.Topics == null ? '' : r.Topics).trim();
      if (t === '*') return true;
      if (!t) return false;
      return t.split(/[,\s]+/).map(function (x) { return x.trim(); }).indexOf(cat) >= 0;
    });
  } catch (e) { return []; }
}
/** Route: read the list (admin-only). */
function handleLineRecipients() {
  return { topics: LINE_TOPICS_, rows: readObjects_(lineRecipientsSheet_()).map(function (r) {
    // `|| '*'` here would turn "no topics" back into "all topics" on the way to the screen — the
    // same conflation lineRecipientsFor_ refuses. Report the cell as it is.
    return { name: String(r.Name || ''), uid: String(r.LineUID || ''), topics: String(r.Topics == null ? '' : r.Topics),
      active: !/^(no|false|0|n)$/i.test(String(r.Active == null ? 'YES' : r.Active).trim()),
      note: String(r.Note || '') };
  }) };
}
/** Route: replace the list wholesale (the screen sends all rows). Admin-only. */
function handleSaveLineRecipients(p) {
  p = p || {};
  var rows = Array.isArray(p.rows) ? p.rows : [];
  var clean = rows.map(function (r) {
    // only the topics this app actually files by — a typo here would silently never match anything
    /* Unknown topic names are DROPPED, and an empty result stays empty — it means "none", not
     * "everything". A name this app does not file by would match nothing anyway; keeping it would
     * leave a row that looks configured on screen and never fires. */
    var t = String((r && r.topics) == null ? '' : r.topics).trim();
    if (t !== '*') {
      t = t.split(/[,\s]+/).map(function (x) { return x.trim(); })
           .filter(function (x) { return LINE_TOPICS_.indexOf(x) >= 0; }).join(',');
    }
    return { Name: String((r && r.name) || '').slice(0, 60), LineUID: String((r && r.uid) || '').trim(),
      Topics: t, Active: (r && r.active === false) ? 'NO' : 'YES', Note: String((r && r.note) || '').slice(0, 120) };
  }).filter(function (r) { return r.LineUID; });
  /* ONE ROW PER PERSON. Two rows with the same id is two messages every time, on a channel billed
   * per message — and it is an easy mistake to make, since the same person can be reached by picking
   * them from the roster or by pasting their id. The screen disables an id already in the list; this
   * is the half that a hand-edited sheet cannot get round. First row wins, so the topics the admin
   * set most recently on the row they were looking at are the ones kept. */
  var seenUid = {};
  clean = clean.filter(function (r) {
    if (seenUid[r.LineUID]) return false;
    seenUid[r.LineUID] = 1; return true;
  });
  var sh = lineRecipientsSheet_();
  writeRows_('MAIN', 'LINE_RECIPIENTS', clean, {});
  try { CacheService.getScriptCache().removeAll(['rows:LINE_RECIPIENTS', 'col:LINE_RECIPIENTS']); } catch (e) {}
  try { logAudit(p.adminId || 'admin', 'LINE_RECIPIENTS_SAVE', 'LINE_RECIPIENTS', String(clean.length)); } catch (e) {}
  return { ok: true, count: clean.length };
}

// ---- in-app Admin inbox ---------------------------------------------------------------------------
function inboxSheet_() {
  var ss = getMainSpreadsheet_();
  var sh = ss.getSheetByName('ADMIN_INBOX');
  if (!sh) { sh = ss.insertSheet('ADMIN_INBOX'); sh.appendRow(['InboxID', 'Date', 'Category', 'Text', 'Read', 'Ref', 'StaffID', 'StudentID']); }
  /* StudentID carries a FAMILY notification (2026-10-10). Declared in SCHEMA too — a column created
   * only here is a column the Postgres migration loses in silence (Phase 2.2). */
  try { ensureColumns_(sh, ['StaffID', 'StudentID']); } catch (e) {}
  return sh;
}
function inboxBust_() { try { CacheService.getScriptCache().removeAll(['rows:ADMIN_INBOX', 'col:ADMIN_INBOX']); } catch (e) {} }

/** Append a line to the Admin in-app inbox (best-effort; never throws into the caller).
 *  ref (optional) = a deep-link "kind|studentId|date" so tapping the notification opens that exact item. */
/* 🔔 THE BELL SHOWS SEVEN DAYS (ผอ. 2026-11-30: "ตกลงเอาแค่ 7 วัน"). Older rows are NOT deleted — they stay in
 * ADMIN_INBOX as the record — they are simply not shown: every topic in the bell has its own screen (leave,
 * approval queues, the journal, injury reports) where the history lives. The fast host reads only the last
 * INBOX_SHOW_DAYS_ + 1 days of the table (server/routes.js RECENT_), so the bell's cost stops growing with it. */
var INBOX_SHOW_DAYS_ = 7;
function inboxRecent_(r) {
  var d = r && r.Date;
  var ymd = (d instanceof Date) ? dateStr_(d) : String(d || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return true;              // an unreadable date is shown, never silently hidden
  return ymd >= dateStr_(new Date(Date.now() - INBOX_SHOW_DAYS_ * 86400000));
}
var INBOX_DEDUP_MIN_ = 10;   // the same words, to the same person, inside this many minutes = one event
/**
 * 🔴 ONE READ AND ONE WRITE FOR THE WHOLE GROUP — ไม่ใช่ต่อคน
 *
 * วัดจากคนใช้จริง 6 วัน (2026-10-20 → 26, 393 session): `parentCheckin` มี p50 = **21.5 วินาที**
 * ขณะที่ทั้งระบบอยู่ที่ 8.1 วินาที — ช้ากว่าค่ากลางเกือบสามเท่า และเป็นปุ่มที่ผู้ปกครองกด
 * "ขณะยืนอยู่หน้าโรงเรียน" ด้วย · สายที่ช้าที่สุดในช่วงนั้นคือ 115.2 วินาที
 *
 * สาเหตุไม่ได้อยู่ที่ชนิดฐานข้อมูล แต่อยู่ที่รูปทรงของงาน: การเช็คอินหนึ่งครั้งเรียก
 * inboxAdd_ ทีละคนสำหรับครูทุกคนที่ดูแลเด็กคนนั้น และ inboxAdd_ แต่ละครั้งจะ
 *
 *     อ่าน ADMIN_INBOX ทั้งชีต (เพื่อกันข้อความซ้ำ) → ต่อท้าย 1 แถว → **ล้าง cache**
 *
 * 🔴 และการล้าง cache ในข้อสุดท้าย ทำให้รอบถัดไปอ่านเย็นเสมอ — N คนจึงเท่ากับ
 * "อ่านทั้งชีตแบบเย็น N ครั้ง" ทั้งหมดนี้อยู่ในล็อกเขียน ซึ่งกั้นคนทั้งโรงเรียนไว้ด้วย
 * และ ADMIN_INBOX โตขึ้นทุกวัน แปลว่าการเช็คอินช้าลงเรื่อย ๆ ทุกสัปดาห์โดยไม่มีใครแก้อะไรเลย
 *
 * ตัวนี้อ่านครั้งเดียว กันซ้ำให้ทุกคนจากการอ่านครั้งนั้น แล้วเขียนทีเดียวด้วย setValues
 * — N อ่าน + N เขียน + N ล้าง  →  1 + 1 + 1
 */
function inboxAddMany_(category, text, ref, staffIds) {
  var ids = (staffIds || []).map(function (x) { return String(x || ''); }).filter(Boolean);
  if (!ids.length) return 0;
  try {
    /* ไม่เรียก ensureColumns_ ซ้ำตรงนี้: inboxSheet_() สร้างชีตพร้อมหัวตารางครบอยู่แล้ว และ
     * ensure คอลัมน์ StaffID/StudentID ให้ด้วย · การเรียกซ้ำคือการอ่านหัวตารางอีกรอบในเส้นทางที่
     * ตัวนี้มีไว้เพื่อ "ลดการอ่าน" พอดี — และเป็นจุดเรียกที่ tools/test_schema_runtime_cols.js
     * สาวกลับไปหาชีตไม่ได้ จึงนับเป็นจุดบอดเพิ่มโดยไม่ได้อะไรกลับมา */
    var sh = inboxSheet_();
    var cutoff = new Date(Date.now() - INBOX_DEDUP_MIN_ * 60000);
    var recent = {};
    try {
      readObjects_(sh).forEach(function (r) {                 // อ่านครั้งเดียวสำหรับทุกคน
        if (String(r.Category || '') !== String(category || '')) return;
        if (String(r.Text || '') !== String(text || '')) return;
        var d = (r.Date instanceof Date) ? r.Date : new Date(String(r.Date || '').replace(' ', 'T'));
        if (!isNaN(d) && d >= cutoff) recent[String(r.StaffID || '')] = 1;
      });
    } catch (e) {}
    var fresh = ids.filter(function (id) { return !recent[id]; });
    if (!fresh.length) return 0;
    var hdr = headers_(sh);
    var now = dateStr_(new Date()) + ' ' + timeStr_(new Date());
    var rows = fresh.map(function (id, i) {
      var o = { InboxID: 'IN-' + Date.now() + '-' + i + '-' + Math.floor(Math.random() * 1000),
        Category: category || '', Text: String(text || ''), Read: '', Ref: ref || '', StaffID: id, Date: now };
      return hdr.map(function (h) { return (o[h] === undefined || o[h] === null) ? '' : o[h]; });
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, hdr.length).setValues(rows);   // เขียนครั้งเดียว
    bustSheetCache_(sh); inboxBust_();                                             // ล้างครั้งเดียว
    return rows.length;
  } catch (e) { try { Logger.log('inboxAddMany_ ' + e.message); } catch (x) {} return 0; }
}

function inboxAdd_(category, text, ref, staffId) {
  try {
    var sh = inboxSheet_();
    try { ensureColumns_(sh, ['InboxID', 'Date', 'Category', 'Text', 'Read', 'Ref', 'StaffID']); } catch (e) {}
    /* THE SAME ALERT TWICE IS NOT TWO ALERTS. Reported 2026-09-23 with a screenshot of the admin's
     * tray: the identical injury line at 20:22 and again at 20:23 — same child, same time, same
     * narrative. Whatever produced the second one (a double tap, a re-submit, an edit that
     * re-notified), a second copy of the same sentence tells the reader nothing the first did not,
     * and it pushes a DIFFERENT notification off the visible part of the tray.
     *
     * Matched on category + text + recipient, inside ten minutes. Deliberately narrow: the same
     * child injured twice in one afternoon produces different words (a different time, a different
     * narrative) and both rows survive, which is the case that must not be swallowed. Eleven minutes
     * later the same words are a new event and get their own row.
     *
     * Read-only and best-effort — if the check fails for any reason the row is written, because
     * losing an emergency alert is far worse than showing it twice. */
    try {
      var cutoff = new Date(Date.now() - INBOX_DEDUP_MIN_ * 60000);
      var dupe = readObjects_(sh).some(function (r) {
        if (String(r.Category || '') !== String(category || '')) return false;
        if (String(r.Text || '') !== String(text || '')) return false;
        if (String(r.StaffID || '') !== String(staffId || '')) return false;
        var d = (r.Date instanceof Date) ? r.Date : new Date(String(r.Date || '').replace(' ', 'T'));
        return !isNaN(d) && d >= cutoff;
      });
      if (dupe) return;
    } catch (e) {}
    var id = 'IN-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    appendObject_(sh, { InboxID: id, Category: category || '', Text: String(text || ''), Read: '', Ref: ref || '', StaffID: staffId || '',
      Date: dateStr_(new Date()) + ' ' + timeStr_(new Date()) });
    inboxBust_();
  } catch (e) { try { Logger.log('inboxAdd_ ' + e.message); } catch (x) {} }
}

/* ── 🔔 THE FAMILY'S BELL — NEW ON 2026-10-10, AND IT DID NOT EXIST BEFORE TODAY ─────────────────
 *
 * Asked for alongside the App / Line OA columns: "เรื่องไหนแจ้งในแอปพอ เรื่องไหนให้ Line แจ้ง".
 *
 * 🔴 That question could not be answered yesterday, because for a PARENT the first half had no
 * implementation at all. Staff and admins have had an inbox for months; the parent branch of
 * handleNotifications fell through to the engine's `M.feed`, which GasEngine hard-codes to `[]` and
 * which nothing in the entire codebase ever pushes to. The parent bell has been permanently empty
 * since go-live, so every one of the seven family topics was LINE or nothing.
 *
 * KEYED BY STUDENT, NOT BY PARENT, and deliberately:
 *   · a child has two parents and both must see it — one row, both bells, no duplication
 *   · a father who linked later through USER_LINKS has no PARENTS row of his own in some families,
 *     so a ParentID key would silently skip him; "whose child is this about" is the question that
 *     always has an answer
 *   · it matches what the message says. Every one of these is about a child.
 */
function inboxAddStudent_(category, text, ref, studentId) {
  if (!studentId) return;
  try {
    var sh = inboxSheet_();
    var id = 'IN-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    appendObject_(sh, { InboxID: id, Category: category || '', Text: String(text || ''), Read: '',
      Ref: ref || '', StaffID: '', StudentID: String(studentId),
      Date: dateStr_(new Date()) + ' ' + timeStr_(new Date()) });
    inboxBust_();
  } catch (e) { try { Logger.log('inboxAddStudent_ ' + e.message); } catch (x) {} }
}

/**
 * ONE CALL FOR THE SIX SITES THAT PUSH A FAMILY DIRECTLY, rather than through
 * notifyStudentParents_ — the check-in, the two OT charges, the DSPM result and both journal sends
 * each message ONE parent they have already looked up, so they cannot use the fan-out helper.
 *
 * Writes the family's 🔔 row when the topic's app channel is on, and RETURNS whether LINE should go.
 * Shaped as a return value on purpose: the call site reads
 *
 *     if (familyBell_('parent.checkin', student, msg) && parent.LineUID) linePushText_(…)
 *
 * so there is no way to send the LINE half while forgetting the bell, which is what would happen if
 * this were two separate calls and somebody copied the wrong one.
 */
function familyBell_(topic, student, text, ref) {
  var ch = notifyChannels_(topic);
  if (ch.app) { try { inboxAddStudent_('parent', text, ref || '', student && student.StudentID); } catch (e) {} }
  return ch.line;
}

/** Which children this signed-in parent may be told about — the same resolution the rest of the
 *  parent app uses, so the bell can never show a family a child that is not theirs. */
function inboxStudentsForParent_(p) {
  var ids = {}, out = [];
  var add = function (v) { v = String(v || ''); if (v && !ids[v]) { ids[v] = 1; out.push(v); } };
  try {
    var pid = String((p && p.parentId) || '');
    if (pid) readObjects_(sheet_(getMainSpreadsheet_(), 'PARENTS')).forEach(function (r) {
      if (String(r.ParentID) === pid) add(r.StudentID);
    });
    var uid = String((p && p.uid) || '');
    if (uid) readObjects_(sheet_(getMainSpreadsheet_(), 'USER_LINKS')).forEach(function (l) {
      if (String(l.UserUID) === uid) add(l.StudentID);
    });
    // 📝 ...and their applications: a family applying for a first child has no child yet, and the
    // visit date or the school's answer must still reach their bell (Apply.gs applyFamilyBell_)
    applyIdsForParent_(pid, uid).forEach(add);
  } catch (e) {}
  return out;
}

/** The family's inbox rows, newest first — the parent half of handleNotifications. */
function inboxItemsForParent_(p) {
  var sh = getMainSpreadsheet_().getSheetByName('ADMIN_INBOX');
  if (!sh) return [];
  var mine = {}; inboxStudentsForParent_(p).forEach(function (s) { mine[s] = 1; });
  if (!Object.keys(mine).length) return [];
  return readObjects_(sh).filter(function (r) {
    return String(r.StudentID || '') !== '' && mine[String(r.StudentID)] && inboxRecent_(r);
  });
}

/** Format an inbox Date cell for display. Sheets often coerces the stored "YYYY-MM-DD HH:mm" text into a
 *  Date object, whose String() is "Thu Jul 22 2026 …" — format it back to a clean "dd/MM HH:mm". */
function inboxFmtDate_(d) {
  if (d instanceof Date) { try { return Utilities.formatDate(d, tz_(), 'dd/MM HH:mm'); } catch (e) { return ''; } }
  return String(d || '').slice(0, 16);
}
/** Admin reads the inbox (newest first). Non-admins get nothing. Sort by InboxID (IN-<ms>-…) so it's
 *  chronological regardless of how the Date cell was stored. */
/** Inbox rows for one audience. staffId empty/omitted = the shared Admin inbox (every row that has no
 *  owner, which is exactly what existed before StaffID was introduced). */
function inboxItems_(staffId) {
  var sh = getMainSpreadsheet_().getSheetByName('ADMIN_INBOX');
  if (!sh) return [];
  var want = String(staffId || '');
  /* 🔴 ...AND NEVER A FAMILY'S ROW. The shared Admin inbox is "every row with no StaffID", and a
   * parent notification also has no StaffID — so without this line, adding the family bell would
   * have poured every child's journal and pick-up message into the admin's tray, and the admin
   * would have been the first to notice rather than a test. A row that names a student belongs to
   * that student's family; see inboxItemsForParent_. */
  return readObjects_(sh).filter(function (r) {
    return String(r.StaffID || '') === want && String(r.StudentID || '') === '' && inboxRecent_(r);
  });
}
function handleAdminInbox(p) {
  p = p || {};
  var sh = getMainSpreadsheet_().getSheetByName('ADMIN_INBOX');
  if (!sh) return { items: [], unread: 0 };
  var rows = inboxItems_('').map(function (r) {
    // Prefer the epoch ms embedded in InboxID (IN-<ms>-…): an absolute instant, so formatting in tz_()
    // is always correct regardless of the spreadsheet's own timezone (the Date cell can be re-parsed in
    // the wrong TZ → an 11h shift). Fall back to the cell only when the id has no ms.
    var mm = /^IN-(\d+)-/.exec(String(r.InboxID || ''));
    var disp = mm ? Utilities.formatDate(new Date(parseInt(mm[1], 10)), tz_(), 'dd/MM HH:mm') : inboxFmtDate_(r.Date);
    return { id: r.InboxID, date: disp, category: r.Category, text: r.Text, read: String(r.Read) === 'YES', ref: r.Ref || '' };
  });
  rows.sort(function (a, b) { return String(b.id).localeCompare(String(a.id)); });
  return { items: rows.slice(0, 100), unread: rows.filter(function (r) { return !r.read; }).length };
}
function handleMarkInboxRead(p) {
  p = p || {};
  var sh = getMainSpreadsheet_().getSheetByName('ADMIN_INBOX');
  if (!sh) return { ok: true };
  var own = String(p.staffId || '');   // only ever clear the caller's own inbox
  /* ...and a family clears only the rows about ITS OWN children. `studentIds` is resolved on the
   * server from the signed-in parent (inboxStudentsForParent_), never taken from the request — the
   * same rule as every other parent route, and the reason a family cannot mark another family's
   * notification read by guessing an id. */
  var mine = null;
  if (p.studentIds) { mine = {}; p.studentIds.forEach(function (s) { mine[String(s)] = 1; }); }
  readObjects_(sh).forEach(function (r) {
    /* only what the bell can show (INBOX_SHOW_DAYS_) — a row nobody can see is not "read" by tapping the bell,
     * and the fast host reads only that window (server/routes.js RECENT_), so both sides now mark the same rows */
    if (typeof inboxRecent_ === 'function' && !inboxRecent_(r)) return;
    var sid = String(r.StudentID || '');
    if (mine) { if (!sid || !mine[sid]) return; }
    else if (sid || String(r.StaffID || '') !== own) return;
    if (String(r.Read) !== 'YES' && (!p.id || String(r.InboxID) === String(p.id))) updateRow_(sh, r._row, { Read: 'YES' });
  });
  inboxBust_();
  return { ok: true };
}

/** The same inbox, addressed to one staff member. Teachers had no in-app notifications at all:
 *  notifyStudentTeacher_ only ever sent a LINE push, and the school's free LINE quota is exhausted,
 *  so a parent's comment reached nobody. */
function handleStaffInbox(p) {
  p = p || {};
  var staffId = String(p.staffId || '');
  if (!staffId) return { items: [], unread: 0 };
  var rows = inboxItems_(staffId).map(function (r) {
    var mm = /^IN-(\d+)-/.exec(String(r.InboxID || ''));
    var disp = mm ? Utilities.formatDate(new Date(parseInt(mm[1], 10)), tz_(), 'dd/MM HH:mm') : inboxFmtDate_(r.Date);
    return { id: r.InboxID, date: disp, category: r.Category, text: r.Text, read: String(r.Read) === 'YES', ref: r.Ref || '' };
  });
  rows.sort(function (a, b) { return String(b.id).localeCompare(String(a.id)); });
  return { items: rows.slice(0, 100), unread: rows.filter(function (r) { return !r.read; }).length };
}

// The header 🔔 bell reuses the existing `notifications`/`markNotifsRead` actions. For an Admin caller
// they now map to the inbox; for everyone else they keep the engine behavior (empty on GAS today).
// Under RequireSessionToken, applyIdentity_ forces a non-admin's role, so p.role can't be spoofed.
function handleNotifications(p) {
  p = p || {};
  var shape = function (box) {
    return box.items.map(function (it) {
      return { id: it.id, text: it.text, textEN: '', time: String(it.date).slice(5, 16), read: it.read, category: it.category, ref: it.ref };
    });
  };
  if (String(p.role) === ROLES.ADMIN) return shape(handleAdminInbox(p));
  if (p.staffId) return shape(handleStaffInbox(p));
  /* 🔔 THE FAMILY'S BELL. Until 2026-10-10 this line fell through to the engine, whose `notifications`
   * reads `M.feed` — hard-coded to `[]` on GAS and never written to by anything. A parent's bell had
   * therefore been empty since go-live, which is why the App column could not honestly be offered
   * for a family topic until inboxAddStudent_ existed. */
  var fam = inboxItemsForParent_(p);
  if (fam.length) {
    var rows = fam.map(function (r) {
      var mm = /^IN-(\d+)-/.exec(String(r.InboxID || ''));
      var disp = mm ? Utilities.formatDate(new Date(parseInt(mm[1], 10)), tz_(), 'dd/MM HH:mm') : inboxFmtDate_(r.Date);
      return { id: r.InboxID, date: disp, category: r.Category, text: r.Text,
               read: String(r.Read) === 'YES', ref: r.Ref || '' };
    });
    rows.sort(function (a, b) { return String(b.id).localeCompare(String(a.id)); });
    return shape({ items: rows.slice(0, 100) });
  }
  try { return engineDispatch_('notifications', p); } catch (e) { return []; }
}
function handleMarkNotifsRead(p) {
  p = p || {};
  if (String(p.role) === ROLES.ADMIN) return handleMarkInboxRead({});
  if (p.staffId) return handleMarkInboxRead({ staffId: p.staffId });
  var mine = inboxStudentsForParent_(p);
  if (mine.length) return handleMarkInboxRead({ studentIds: mine });
  try { return engineDispatch_('markNotifsRead', p); } catch (e) { return { ok: true }; }
}

// ---- emergency push (always LINE; bypasses the quota gate) ----------------------------------------
function notifyAdminsUrgent_(text, ref) {
  inboxAdd_('emergency', text, ref);
  var seen = {}, sent = 0;
  // everyone on the recipient list, whatever topics they picked — a child has been hurt, and that is
  // not a subscription (see lineRecipientsFor_). Admin-role users are added on top, as before.
  try {
    lineRecipientsFor_('emergency').forEach(function (r) {
      var uid = String(r.LineUID || '').trim();
      if (uid && !seen[uid]) { seen[uid] = 1; if (linePushText_(uid, text)) sent++; }
    });
  } catch (e) {}
  var users = readObjects_(sheet_(getMainSpreadsheet_(), 'USERS'));
  users.forEach(function (u) { var uid = String(u.LineUID || '').trim();
    if (String(u.Role) === ROLES.ADMIN && uid && !seen[uid]) { seen[uid] = 1; if (linePushText_(uid, text)) sent++; } });
  if (sent === 0) { var fb = getConfig_('AdminLineUID', ''); if (fb && String(fb).indexOf('<FILL') !== 0) linePushText_(fb, text); }
}

/**
 * Injury/accident report. Records via the shared engine, then ALWAYS pushes an emergency LINE alert to
 * admins + leaders (emergencies never wait for a digest and never get suppressed by the quota gate).
 * When the teacher ticked "notify parent" (p.notifyParent) the child's parents are pushed too.
 */
function handleSubmitInjury(p) {
  p = p || {};
  var res = engineDispatch_('submitInjury', p);
  try {
    var student = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'), function (s) { return String(s.StudentID) === String(p.studentId); }) || {};
    var who = student.Name || p.childName || p.studentId;
    var cls = student.Class ? (' · ' + student.Class) : '';
    var msg = '🚨 อุบัติเหตุ/เหตุฉุกเฉิน: ' + who + cls + '\nเวลา ' + (p.time || timeStr_(new Date())) + (p.narrative ? ('\nเหตุการณ์: ' + p.narrative) : '');
    // Carry the report id so tapping the notification opens THAT report. Without a ref the admin's
    // notification only knew the category and fell back to the dashboard — which is why an emergency
    // could be announced but not actually read.
    var ref = (res && res.injuryId) ? ('injury|' + res.injuryId) : '';
    notifyAdminsUrgent_(msg, ref);
    try { notifyLeaders_(msg); } catch (e) {}
    if (p.notifyParent) { try { notifyStudentParents_(student, '🚨 แจ้งเหตุจากโรงเรียน: ' + who + cls + '\nเวลา ' + (p.time || timeStr_(new Date())) + (p.narrative ? ('\n' + p.narrative) : '') + '\nคุณครูได้ดูแลเบื้องต้นแล้ว หากมีข้อสงสัยติดต่อโรงเรียน', 'emergency'); } catch (e) {} }
  } catch (e) { try { Logger.log('handleSubmitInjury notify ' + e.message); } catch (x) {} }
  return res;
}

/**
 * Tell ONE member of staff something, the same way notifyStudentTeacher_ does: the in-app 🔔 inbox
 * always (it costs nothing and it is what makes turning LINE off safe), LINE only when the school
 * has StaffLineNotify on and the person has a UID.
 */
function notifyStaffMember_(staffId, text, category, ref, topic) {
  if (!staffId) return false;
  var ch = notifyChannels_(topic);
  if (ch.app) { try { inboxAdd_(category || 'approval', text, ref || '', String(staffId)); } catch (e) {} }
  try {
    if (!ch.line) return false;
    var st = findObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), function (s) { return String(s.StaffID) === String(staffId); });
    if (st && st.LineUID) return !!linePushText_(st.LineUID, text);
  } catch (e) {}
  return false;
}

/**
 * Injury approval step (หัวหน้าครู or แอดมิน). The engine decides and records; this wrapper is here
 * for the half the engine cannot do — TELLING THE TEACHER.
 *
 * Asked 2026-09-04: "หัวหน้าครูตีกลับไปให้แก้ไขข้อมูล มีอะไรแจ้งคุณครูให้แก้ไขไหม". There was nothing.
 * The report changed to REJECTED on a screen the teacher had no reason to open, and until now
 * nothing carried it back into the queue either (see approveInjury/editInjury in the engine).
 */
function handleApproveInjury(p) {
  p = p || {};
  /* 🔴 การอนุมัติรายงานอุบัติเหตุคือการที่โรงเรียนรับรองว่าเกิดอะไรขึ้นกับเด็กคนหนึ่ง — เป็นของ
   * หัวหน้าครูและแอดมินเท่านั้น หน้าจอกันไว้แล้ว (isLeaderRole/isAdmin) แต่หน้าจอไม่ใช่ด่าน
   * พบโดย tools/audit_system.js (R2) 2026-10-21 */
  var _me = staffRowById_(p.staffId) || {};
  var _lvl = String(_me.PositionLevel || ''), _role = String(_me.Role || '');
  if (!(_role === 'Admin' || _lvl === 'Admin' || _lvl === 'Leader')) {
    throw apiError_('NO_PERMISSION', 'เฉพาะหัวหน้าครูและแอดมิน');
  }
  var res = engineDispatch_('approveInjury', p);
  try {
    if (String(res && res.status) === 'REJECTED') {
      var r = engineDispatch_('injuryReport', { injuryId: p.injuryId }) || {};
      var who = r.ChildName || r.nick || r.StudentID || '';
      var msg = '↩️ รายงานอุบัติเหตุถูกตีกลับให้แก้ไข: ' + who
              + (p.reason ? ('\nเหตุผล: ' + p.reason) : '')
              + '\nแก้ไขแล้วกดบันทึก ระบบจะส่งกลับเข้าคิวอนุมัติให้อัตโนมัติ';
      notifyStaffMember_(r.TeacherID, msg, 'approval', 'injury|' + p.injuryId, 'staff.approval');
    }
  } catch (e) { try { Logger.log('handleApproveInjury notify ' + e.message); } catch (x) {} }
  return res;
}

// New-registration notice → Admin in-app inbox (the parent-facing action runs via the shared engine;
// this wrapper records it + then runs the engine). isNewParent flags a brand-new family (registerNew).
function handleRegNotify_(action, p, isNewParent) {
  var res = engineDispatch_(action, p);
  try {
    var st = (p && p.student) || {};
    var who = st.NameTH || st.NameEN || (res && res.studentId) || '';
    var nick = st.NicknameEN || st.Nickname || '';
    inboxAdd_('registration', '🆕 ลงทะเบียนนักเรียนใหม่: ' + who + (nick ? (' (' + nick + ')') : '') + (isNewParent ? ' + ผู้ปกครองใหม่' : ''));
  } catch (e) { try { Logger.log('handleRegNotify_ ' + e.message); } catch (x) {} }
  return res;
}
function handleRegisterNew(p) { return handleRegNotify_('registerNew', p, true); }
function handleAddChildNew(p) { return handleRegNotify_('addChildNew', p, false); }

// ---- daily digests (skip weekends + holidays) ----------------------------------------------------
function digestEvening_() {
  if (typeof freezeSkip_ === 'function' && freezeSkip_('digestEvening_')) return;      // 🧊 WRITE_FREEZE (src/Freeze.gs)
  if (isSchoolClosed_(new Date())) return;
  if (String(getConfig_('DigestEvening', 'true')) !== 'true') return;
  var today = dateStr_(new Date());
  var r = null; try { r = engineDispatch_('dailyReport', {}); } catch (e) {}
  var tot = (r && r.totals) || { in: 0, out: 0, leave: 0, absent: 0, total: 0 };
  var lines = ['📊 สรุปประจำวัน ' + today,
    'นักเรียน: มา ' + (tot.in + tot.out) + '/' + tot.total + ' · ลา ' + tot.leave + ' · ขาด ' + tot.absent,
    'ครูมาสาย: ' + (((r && r.lateStaff) || []).length) + ' คน'];
  try {
    var ot = readObjects_(sheet_(getMainSpreadsheet_(), 'OT_DAILY')).filter(function (o) { return dateStr_(new Date(o.Date)) === today; });
    if (ot.length) lines.push('OT นักเรียนวันนี้: ' + ot.length + ' ราย รวม ' + ot.reduce(function (a, o) { return a + (Number(o.Amount) || 0); }, 0) + ' บาท');
  } catch (e) {}
  try {
    var sor = readObjects_(sheet_(getHrSpreadsheet_(), 'OT_RECORDS')).filter(function (o) { return String(o.Status).toUpperCase() === 'PENDING_ADMIN'; });
    if (sor.length) lines.push('OT ครูรออนุมัติ: ' + sor.length + ' ราย');
  } catch (e) {}
  if (r && r.injuries && r.injuries.length) lines.push('⚠️ อุบัติเหตุวันนี้: ' + r.injuries.length + ' ราย');
  /* Days somebody clocked IN and never OUT. Nobody was told — not the teacher, not the head teacher,
   * not the admin — and the monthly screen called the month "ครบ" anyway. The teacher sees it on
   * their own home screen; this is how it reaches the people who can chase it. */
  try {
    var mo = engineDispatch_('staffMissingCheckout', {});
    if (mo && mo.count) {
      lines.push('⏳ ยังไม่ได้ลงเวลาออก ' + mo.count + ' วัน (เดือนนี้) — ให้คุณครูส่งคำขอลงเวลา');
      (mo.staff || []).forEach(function (s) {
        lines.push('   • ' + (s.nick || s.name || s.staffId) + ': ' + (s.days || []).join(', '));
      });
    }
  } catch (e) {}
  // filed under its OWN topic, so the "สรุปประจำวัน" tick on the recipient list is what decides it.
  // It used to pass no category at all, which defaulted to 'approval' — so ticking the digest box did
  // nothing and ticking the approvals box quietly signed you up for two messages a day.
  notifyAdmins_(lines.join('\n'), 'digest');
}
function digestMorning_() {
  if (typeof freezeSkip_ === 'function' && freezeSkip_('digestMorning_')) return;      // 🧊 WRITE_FREEZE (src/Freeze.gs)
  // 🏖️ rides on this trigger so it needs no new one (new triggers wait for an admin to press อัปเดตตาราง)
  try { if (typeof holidayDaily_ === 'function') holidayDaily_(); } catch (e) { try { Logger.log('holidayDaily_ ' + e.message); } catch (x) {} }
  if (isSchoolClosed_(new Date())) return;
  if (String(getConfig_('DigestMorning', 'true')) !== 'true') return;
  var today = dateStr_(new Date());
  var lines = ['🌅 สรุปเช้า ' + today];
  if (isBigCleaningDay_(today)) lines.push('👥 วันนี้เป็นวันประชุม');
  try {
    var lv = readObjects_(sheet_(getHrSpreadsheet_(), 'LEAVE_REQUEST')).filter(function (l) { return String(l.Status).indexOf('PENDING') === 0; });
    if (lv.length) lines.push('⏳ ใบลา (ครู) รออนุมัติ: ' + lv.length);
  } catch (e) {}
  try {
    var sl = readObjects_(sheet_(getMainSpreadsheet_(), 'PAYMENT_SLIPS')).filter(function (s) { return String(s.Status).toUpperCase() === 'SUBMITTED'; });
    if (sl.length) lines.push('💳 สลิปรอตรวจสอบ: ' + sl.length);
  } catch (e) {}
  if (lines.length === 1) lines.push('ไม่มีรายการค้างอนุมัติ');
  notifyAdmins_(lines.join('\n'), 'digest');   // its own topic — see digestEvening_
}

/** Admin: re-install time triggers so schedule edits (incl. the 10:00/20:00 digests) take effect. */
function handleReinstallTriggers(p) { installTriggers(); return { ok: true, triggers: ScriptApp.getProjectTriggers().length }; }
