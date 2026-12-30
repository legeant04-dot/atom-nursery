/**
 * Line.gs — LINE platform helpers
 * ------------------------------------------------------------------
 * - verifyLineAccessToken_: confirm a LIFF-supplied access token is
 *   genuine by calling LINE's profile endpoint. This is how we trust
 *   the caller's userId instead of accepting whatever the client sends.
 * - linePush_: send a push message via the Messaging API.
 *
 * Credentials live in SCHOOL_CONFIG (LineChannelAccessToken).
 * ------------------------------------------------------------------
 */

var LINE_API = 'https://api.line.me/v2/bot/message/push';
var LINE_PROFILE_API = 'https://api.line.me/v2/profile';

/**
 * Verify a LIFF access token and return the authenticated profile
 * { userId, displayName, pictureUrl }, or null if invalid.
 */
function verifyLineAccessToken_(accessToken) {
  if (!accessToken) return null;
  try {
    var res = UrlFetchApp.fetch(LINE_PROFILE_API, {
      method: 'get',
      headers: { Authorization: 'Bearer ' + accessToken },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return null;
    var p = JSON.parse(res.getContentText());
    return { userId: p.userId, displayName: p.displayName, pictureUrl: p.pictureUrl };
  } catch (e) {
    Logger.log('verifyLineAccessToken_ error: ' + e.message);
    return null;
  }
}

/**
 * Push a text message to a LINE user. Returns true on success.
 * No-op (returns false) if the channel token is not configured yet.
 */
/* 🔴 A LINE PUSH MUST NOT HOLD THE SCHOOL'S WRITE LOCK.
 *
 * Reported by the 06–09/10 speed report: 18:00 fail 13%, 19:00 15%, 20:00 37% — the worst hours of
 * the day, and the hours when every teacher clocks out. A check-out that produced OT called
 * notifyAdmins_, which calls UrlFetchApp out to LINE, and all of that ran INSIDE withWriteLock_.
 * So one teacher's push was ~300ms during which NOBODY else in the school could write — and a bulk
 * action that messages ten families held it for seconds.
 *
 * THE FIX IS IN ONE PLACE BECAUSE THE PROBLEM IS. Twenty-two call sites push LINE across ten files;
 * changing them all would be twenty-two chances to miss one, and the twenty-third written next month
 * would reintroduce it. While a locked section is running, a push is QUEUED instead of sent, and
 * dispatch_ flushes the queue after the lock is released. Nothing else changes: outside a lock —
 * triggers, digests, the reminder jobs — LINE_DEFER_ is null and the push goes straight out.
 *
 * WHAT A CALLER IS TOLD. Several count the return value (`if (linePushText_(…)) sent++`) to decide
 * whether anybody was reached. A queued push answers TRUE, which is a promise rather than a receipt
 * — and that is the honest trade: the alternative is holding the lock to find out. The one decision
 * that turns on the count, notifyAdmins_'s "nobody on the list, use the fallback uid", is about
 * whether a RECIPIENT was found, not about delivery, so it is unaffected.
 *
 * ORDERING IS PRESERVED. The queue is flushed in the order the pushes were made, so a family still
 * reads "arrived" before "picked up".
 */
var LINE_DEFER_ = null;   // an array only while a write-locked section is running

/* 🧪 WHO MAY RECEIVE LINE FROM THIS PROJECT (2026-11-14 · UAT)
 *
 * UAT runs on a COPY of this project, pointed at a copy of the real data — real parents' LINE ids
 * included — and with the school's real LINE token. Without this, a tester pressing "send report" would
 * reach a real family. Script Properties (per project, so the copy and the live script differ):
 *
 *   LINE_SEND   on    — everyone, as it has always been
 *               allow — only the ids in LINE_ALLOW (an empty list = nobody)
 *               off   — nobody
 *   LINE_ALLOW  LINE user ids (U + 32 hex), separated by commas or spaces; anything else is ignored
 *
 * 🔴 NOT SET means: on Sheets → on (the live project today is untouched) · on Postgres → ALLOW.
 *    Before the move only a copy runs on Postgres, so a copy that nobody configured cannot reach a
 *    family. On move night the live project must be given LINE_SEND=on (docs/ROLLOUT_PLAN.md) —
 *    forgetting it is a silence that shows (LINE diag says so), never a message to the wrong person.
 * 🔴 A TYPO is allow, never on.
 * Checked on every push, inside linePush_ — the one pipe every message goes through (see below) —
 * and in the queue, so a held message is never counted as sent. The fast host has the same switch
 * (server/line_send.js LINE_SEND=allow + LINE_ALLOW). */
function lineSendCfg_() {
  var p = PropertiesService.getScriptProperties();
  var raw = String(p.getProperty('LINE_SEND') || '').toLowerCase().trim(), mode;
  if (raw === 'on' || raw === 'allow' || raw === 'off') mode = raw;
  else if (raw) mode = 'allow';
  else {
    var pg = true;
    try { pg = (typeof pgEnabled_ === 'function') ? pgEnabled_() : false; } catch (e) { pg = true; }
    mode = pg ? 'allow' : 'on';
  }
  var allow = {}, n = 0;
  String(p.getProperty('LINE_ALLOW') || '').split(/[\s,]+/).forEach(function (u) {
    if (/^U[0-9a-f]{32}$/.test(u) && !allow[u]) { allow[u] = true; n++; }
  });
  return { mode: mode, allow: allow, count: n };
}
function lineAllowed_(uid) {
  var c = lineSendCfg_();
  if (c.mode === 'on') return true;
  if (c.mode === 'off') return false;
  return !!c.allow[String(uid || '')];
}

function linePushText_(toUid, text) {
  if (LINE_DEFER_) {
    // the token/recipient check is cheap and local — refuse here rather than queue a push that
    // could never have gone, so the caller's count stays as truthful as it was before
    var tok = getConfig_('LineChannelAccessToken', '');
    if (!toUid || !tok || String(tok).indexOf('<FILL') === 0) return false;
    if (!lineAllowed_(toUid)) return false;               // 🧪 held — never counted as sent
    LINE_DEFER_.push([toUid, String(text)]);
    return true;
  }
  return linePush_(toUid, [{ type: 'text', text: String(text) }]);
}

/** A Flex (or any single non-text) message — queued exactly like linePushText_ when the queue is armed. */
function lineFlexPush_(toUid, message) {
  if (LINE_DEFER_) {
    var tok = getConfig_('LineChannelAccessToken', '');
    if (!toUid || !tok || String(tok).indexOf('<FILL') === 0) return false;
    if (!lineAllowed_(toUid)) return false;
    LINE_DEFER_.push([toUid, message]);
    return true;
  }
  return linePush_(toUid, [message]);
}

/** Arm the queue. Called by dispatch_ immediately before it takes the write lock. */
function lineDeferBegin_() { LINE_DEFER_ = []; }

/**
 * Send everything that was queued, now that the lock is released.
 *
 * Best-effort and it NEVER throws into the response: the writes already succeeded, and a failed
 * notification must not turn a saved check-out into an error on somebody's screen. A push that fails
 * here is logged, exactly as linePush_ has always logged one that failed inline.
 *
 * Called from a `finally`, so a handler that threw still sends what it had already queued — those
 * pushes were queued AFTER their writes, so they describe things that did happen.
 */
function lineDeferFlush_() {
  var q = LINE_DEFER_;
  LINE_DEFER_ = null;                       // disarm FIRST, or the pushes below would re-queue themselves
  if (!q || !q.length) return;
  for (var i = 0; i < q.length; i++) {
    // a queued entry is text, or (lineFlexPush_) a whole message object
    try { linePush_(q[i][0], [typeof q[i][1] === 'string' ? { type: 'text', text: q[i][1] } : q[i][1]]); }
    catch (e) { try { Logger.log('lineDeferFlush_ failed: ' + (e && e.message || e)); } catch (x) {} }
  }
}

function linePush_(toUid, messages) {
  /* 🔴 โหมดสาธิตไม่ส่ง LINE หาใครทั้งสิ้น — ตัดที่นี่ ที่เดียว (ผอ. 2026-10-21)
   *
   * ตัดที่ "ท่อ" ไม่ใช่ที่สวิตช์รายหัวข้อ เพราะระบบนี้มีข้อความที่ **ตั้งใจให้ไม่มีสวิตช์ปิด**:
   * รายงานอุบัติเหตุส่ง LINE หาแอดมิน หัวหน้าครู และครอบครัวเสมอ ซึ่งถูกต้องสำหรับโรงเรียนจริง
   * และจะเป็นหายนะถ้ามีคนแปลกหน้ากดลองในเดโมแล้วมันไปถึงพ่อแม่ตัวจริง
   *
   * ทุกการส่ง LINE ในระบบวิ่งผ่านฟังก์ชันนี้ฟังก์ชันเดียว — จึงเป็นจุดเดียวที่ปิดได้จริง
   * และเป็นจุดที่ "ฟีเจอร์ที่เขียนพรุ่งนี้" จะถูกปิดไปด้วยโดยไม่มีใครต้องจำ
   */
  try { if (typeof demoOn_ === 'function' && demoOn_()) { Logger.log('linePush_ skipped (demo mode)'); return false; } } catch (e) {}
  /* 🧪 UAT: only the testers (lineSendCfg_) — the log keeps the last 6 characters, never the text */
  if (!lineAllowed_(toUid)) { Logger.log('linePush_ held (LINE_SEND) …' + String(toUid || '').slice(-6)); return false; }
  var token = getConfig_('LineChannelAccessToken', '');
  if (!toUid || !token || String(token).indexOf('<FILL') === 0) {
    Logger.log('linePush_ skipped (no token or recipient)');
    return false;
  }
  try {
    var res = UrlFetchApp.fetch(LINE_API, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ to: toUid, messages: messages }),
      muteHttpExceptions: true
    });
    var ok = res.getResponseCode() === 200;
    if (!ok) Logger.log('linePush_ failed: ' + res.getResponseCode() + ' ' + res.getContentText());
    return ok;
  } catch (e) {
    Logger.log('linePush_ error: ' + e.message);
    return false;
  }
}

/**
 * Admin diagnostic: is LINE actually able to push right now? Checks the token, the monthly push QUOTA
 * and how much has been CONSUMED this month (this is the usual reason pushes silently stop — the free
 * plan caps push messages per month, and linePush_ just returns false when the cap is hit). Also lets
 * an admin fire a real test push to their own UID. payload: { testUid? }
 */
/**
 * ═══ WHETHER A LINE MESSAGE OF THIS KIND MAY BE SENT AT ALL ═════════════════════════════════════
 *
 * 🔴 ONE TABLE, AND EVERY PUSH SITE ASKS IT. Before 2026-10-10 the answer lived in three broad
 * config keys read by `getConfig_` at a dozen scattered call sites — and six more sites read
 * nothing, so they sent unconditionally. Nobody could tell which was which without grepping, which
 * is precisely how the school came to have a switch labelled with four topics sitting above code
 * that sent ten. Reported by the ผอ. 2026-10-09, twice over.
 *
 * So the list of topics IS this table. A topic that is not in it cannot be sent (see below), and
 * the settings screen is generated from the same table — label and behaviour cannot drift apart,
 * because there is only one of them.
 *
 * 🔴 AND IT FAILS CLOSED. An unknown topic returns FALSE, not true. If somebody adds a push site
 * next year and forgets to declare its topic, the consequence is that it sends nothing — not that
 * it quietly messages every family in the school. That is the failure this whole change exists to
 * prevent, and it must not be possible to reintroduce it by omission.
 *
 * 🚨 THE ONE EXCEPTION, AND IT IS NOT IN THE TABLE: 'emergency'. An injury always pushes, to
 * families and to admins, whatever is set. A switch that can silence a hurt child is not a feature,
 * so there is no key for it — `lineTopicOn_('emergency')` returns true and cannot be configured.
 */
var LINE_TOPIC_KEYS_ = {
  // ถึงผู้ปกครอง
  'parent.checkin':      'NotifyParentCheckin',
  'parent.journal':      'NotifyParentJournal',
  'parent.journalReply': 'NotifyParentJournalReply',
  'parent.dspm':         'NotifyParentDspm',
  'parent.leave':        'NotifyParentLeave',
  'parent.ot':           'NotifyParentOt',
  'parent.bill':         'NotifyParentBill',
  'parent.birthday':     'NotifyParentBirthday',      // 🎂 07:00 on the child's birthday (src/Birthday.gs)
  'parent.certificate':  'NotifyParentCertificate',   // 🎓 the school issued the certificate
  'parent.holiday':      'NotifyParentHoliday',       // 🏖️ the last school day before a holiday (src/Holidays.gs)
  // ถึงคุณครู — the in-app 🔔 bell is written either way; this is only the LINE half
  'staff.arrival':       'NotifyStaffArrival',
  'staff.leave':         'NotifyStaffLeave',
  'staff.comment':       'NotifyStaffComment',
  'staff.approval':      'NotifyStaffApproval',
  'staff.approvalQueue': 'NotifyStaffApprovalQueue',
  'staff.punch':         'NotifyStaffPunch',
  'staff.org':           'NotifyStaffOrg',
  'staff.payslip':       'NotifyStaffPayslip',   // 📄 สลิปเงินเดือนออกแล้ว — 🔔 ในแอปแจ้งเสมอ สวิตช์นี้คุมเฉพาะ LINE
  // ถึงแอดมิน
  'admin.approval':      'NotifyAdminApproval'
};

/* ── TWO CHANNELS PER TOPIC (2026-10-10, same day, asked straight after the split) ───────────────
 *
 * "เรื่องนี้ส่ง Notification ในแอป เรื่องนี้ส่ง Line OA … เรื่องไหนแจ้งในแอปพอ เรื่องไหนให้ Line แจ้ง"
 *
 * So each topic answers TWO questions, not one, and the value stored is the LIST OF CHANNELS it
 * goes out on — `app,line`, `app`, `line`, or empty. One SCHOOL_CONFIG row per topic rather than
 * thirty: a person reading the sheet sees `NotifyParentJournal = app,line` and knows what it means,
 * where `NotifyParentJournal_App = true` beside `NotifyParentJournal_Line = false` is two rows that
 * can contradict each other and a name that has to be parsed to be understood.
 *
 * 🔴 'true' IS STILL READ, AND MEANS BOTH. These keys shipped yesterday holding 'true'/'false', and
 * the ผอ. was told to go and set them — so some may already say 'true' on the live sheet. Reading
 * that as "no channels" would silently switch off whatever they had just turned on. An old value
 * means what it meant when it was written: send it.
 */
function notifyChannels_(topic) {
  if (topic === 'emergency') return { app: true, line: true };   // 🚨 never configurable
  var key = LINE_TOPIC_KEYS_[topic];
  if (!key) return { app: false, line: false };                  // 🔴 unknown topic → nothing at all
  var v = String(getConfig_(key, '')).toLowerCase().trim();
  if (v === 'true') return { app: true, line: true };            // written before channels existed
  if (v === 'false') return { app: false, line: false };
  return { app: v.indexOf('app') >= 0, line: v.indexOf('line') >= 0 };
}
/** Does this topic go out on LINE? */
function lineTopicOn_(topic) { return notifyChannels_(topic).line; }
/** ...and does it go in the in-app bell? */
function appTopicOn_(topic) { return notifyChannels_(topic).app; }

/* 🔴 `parentLineOn_()` IS DELETED ON PURPOSE — do not reintroduce it as an alias.
 *
 * It had four callers meaning THREE different topics: arrival/pick-up, the daily journal (twice),
 * and a DSPM result. Any single topic it could have been aliased to would have silently put the
 * other two under the wrong switch — turning off DSPM results would have stopped check-in messages,
 * and nobody would have been able to see why from the settings screen. Each call site now names its
 * own topic. A helper that answers a question nobody asked is how the old switch came to cover four
 * things out of ten. */

/**
 * WHAT WOULD A MONTH OF NOTIFICATIONS ACTUALLY COST?
 *
 * Asked 2026-09-01: "ถ้าอยากแจ้งใน 1 วันจะใช้ Credit เท่าไหร่ และเดือนนึงจะใช้เท่าไหร่ … ต้องอัพเป็น
 * แพ็คเกจไหน". A guess would be worse than useless — the number decides what the school pays every
 * month — so this COUNTS, from the school's own rows over a real window, and multiplies by the
 * people each kind of message actually goes to under the CURRENT settings.
 *
 * One LINE push to one person = one message. A message to three people costs three.
 *
 * The window is school days only: counting a month that contains eight weekend days as if they were
 * all the same would understate a school-day average by a third. Days with no rows at all are not
 * counted either — a window that reaches back before the app was in use would drag the average down.
 *
 * The quota and the usage-so-far come from LINE itself (the same endpoints handleLineDiag uses), so
 * "will this fit" is answered against the real plan rather than against an assumption about it.
 */
function handleLineUsage(p) {
  p = p || {};
  var days = Math.min(Math.max(parseInt(p.days, 10) || 14, 1), 60);
  var MAIN = getMainSpreadsheet_(), HR = getHrSpreadsheet_();
  var today = dateStr_(new Date());
  var from = (function () { var d = new Date(); d.setDate(d.getDate() - days); return dateStr_(d); })();
  /* A DATE CELL COMES BACK AS A Date OBJECT, and String(date).slice(0,10) is "Tue Sep 01" — which
   * matched no window, so EVERY counted line read zero and only the computed digest line showed a
   * number. The school would have concluded the free plan was ample. The same coercion trap ym7_
   * exists for; normalised here before anything is compared. */
  var luDate_ = function (v) {
    if (v == null || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') return dateStr_(v);
    var s = String(v);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : (function () {
      var d = new Date(s); return isNaN(d) ? '' : dateStr_(d);
    })();
  };
  var inWin = function (v) { var s = luDate_(v); return !!s && s >= from && s <= today; };

  // --- who a message of each kind reaches, under the settings as they stand right now ---
  /* 🔴 PER TOPIC NOW, NOT PER AUDIENCE (2026-10-10). This estimate used to multiply whole groups
   * of messages by one broad switch, which is what let it report traffic the school believed was
   * off — and the school DID read this screen before deciding. Each line below asks about its own
   * topic, so the estimate and the sending now disagree only if lineTopicOn_ is wrong for both. */
  var adminLineOn = lineTopicOn_('admin.approval');
  var recip = {};
  LINE_TOPICS_.forEach(function (t) { recip[t] = lineRecipientsFor_(t).length; });
  var adminUsers = 0;
  try {
    adminUsers = readObjects_(sheet_(MAIN, 'USERS')).filter(function (u) {
      return String(u.Role) === ROLES.ADMIN && String(u.LineUID || '').trim(); }).length;
  } catch (e) {}
  var adminReach = function (topic) { return recip[topic] + (adminLineOn ? adminUsers : 0); };

  // how many teachers a class notice reaches — the average number covering one class, since a leave
  // or a comment goes to whoever covers THAT child's class, not to all staff
  var staffRows = [];
  try { staffRows = readObjects_(sheet_(HR, 'STAFF')); } catch (e) {}
  var onDuty = staffRows.filter(function (s) {
    return typeof staffOnDuty_ === 'function' ? staffOnDuty_(s) : String(s.Role) === 'Teacher'; });
  var classNames = {};
  try { readObjects_(sheet_(MAIN, 'CLASSES')).forEach(function (c) { if (c.ClassName) classNames[c.ClassName] = 1; }); } catch (e) {}
  var clsList = Object.keys(classNames);
  var perClass = clsList.length ? Math.round(clsList.reduce(function (a, c) {
    return a + onDuty.filter(function (s) { return staffCoversClass_(s, c); }).length; }, 0) / clsList.length * 10) / 10 : 0;
  var reachIf = function (topic) { return lineTopicOn_(topic) ? perClass : 0; };

  var count = function (wb, sheet, dateField, filter, keyOf) {
    try {
      var rows = readObjects_(sheet_(wb === 'HR' ? HR : MAIN, sheet));
      var n = 0, byDay = {}, seen = {};
      rows.forEach(function (r) {
        var d = luDate_(r[dateField]);
        if (!inWin(d)) return;
        if (filter && !filter(r)) return;
        if (keyOf) { var k = String(keyOf(r) || ''); if (k) { if (seen[k]) return; seen[k] = 1; } }   // one event, many rows
        n++; byDay[d] = 1;
      });
      return { n: n, days: Object.keys(byDay).length };
    } catch (e) { return { n: 0, days: 0 }; }
  };

  /* Each line: how many EVENTS, and how many messages ONE event sends today. The two are reported
   * separately so the school can see which half to change — fewer events is a different decision
   * from fewer recipients. */
  /* TWO NUMBERS PER LINE, and the second is the one that was asked for: "ถ้าส่งทุกอย่างให้ 1 คน จะ
   * เป็นกี่ Credits". A table of zeros, because a topic is currently switched off, cannot answer
   * "what would it cost if I turned it on" — and that is the question somebody choosing a plan is
   * actually asking. `ifAll` prices every line as though every channel were on and one person
   * received everything, so the two columns bracket the real answer. */
  var oneAll = Math.max(1, Object.keys(recip).reduce(function (m, k) { return Math.max(m, recip[k]); }, 0));
  var items = [];
  var push = function (key, label, ev, per, note, perAll) {
    items.push({ key: key, label: label, events: ev.n, activeDays: ev.days, perEvent: per,
      messages: ev.n * per, perEventIfAll: perAll, messagesIfAll: ev.n * perAll, note: note || '' });
  };
  // a teacher recording a child in or out messages that child's parent — the school's core promise,
  // and by a distance the biggest number here
  /* THE MESSAGES TO FAMILIES. Reported 2026-09-02: the school emptied the recipient list, pressed
   * estimate, and still saw 203 against this line. They were right to ask — the list governs alerts
   * to STAFF, and these go to PARENTS. They are the largest consumer of the quota by a distance, and
   * had no switch of any kind until ParentLineNotify. Marked `parent:true` so the screen can group
   * them apart instead of leaving the school to work out why emptying the list changed nothing. */
  var on_ = function (topic) { return lineTopicOn_(topic) ? 1 : 0; };
  var byStaff = count('MAIN', 'CHECKIN_STUDENT', 'Date', function (r) { return String(r.ByStaffID || ''); });
  push('checkinParent', 'แจ้งผู้ปกครองเมื่อคุณครูบันทึกรับ-ส่ง', byStaff, on_('parent.checkin'),
    on_('parent.checkin') ? 'ส่งหาผู้ปกครองของเด็กคนนั้น 1 คน' : 'ปิดอยู่ — ไม่เสียโควตา', 1);
  items[items.length - 1].parent = true;
  /* NEVER COUNTED AT ALL until now, and one of them is a message per child per school day — bigger
   * than everything the recipient list controls put together. An estimate that silently omits the
   * biggest line is worse than no estimate. */
  push('journalParent', 'แจ้งผู้ปกครองเมื่อคุณครูส่งบันทึกประจำวัน',
    count('MAIN', 'DAILY_JOURNAL', 'Date', function (r) { return String(r.Status || '').toUpperCase() !== 'DRAFT'; }),
    on_('parent.journal'), on_('parent.journal') ? 'ส่งหาผู้ปกครอง 1 คน ต่อเด็ก 1 คน ต่อวัน' : 'ปิดอยู่ — ไม่เสียโควตา', 1);
  items[items.length - 1].parent = true;
  push('dspmParent', 'แจ้งผู้ปกครองเมื่อบันทึกผลประเมิน DSPM',
    count('MAIN', 'DSPM_ASSESSMENT', 'Date', null, function (r) { return r.AssessmentID; }), on_('parent.dspm'), on_('parent.dspm') ? '' : 'ปิดอยู่ — ไม่เสียโควตา', 1);
  items[items.length - 1].parent = true;
  push('otParent', 'แจ้งผู้ปกครองเรื่องค่ารับช้า (OT)', count('MAIN', 'OT_DAILY', 'Date'), on_('parent.ot'),
    on_('parent.ot') ? 'เรื่องเงินที่ครอบครัวต้องชำระ' : 'ปิดอยู่ — ไม่เสียโควตา', 1);
  items[items.length - 1].parent = true;
  // ...and the covering teachers, when StaffLineNotify is on
  var allCheck = count('MAIN', 'CHECKIN_STUDENT', 'Date');
  push('checkinTeacher', 'แจ้งคุณครูเมื่อเด็กมาถึง', allCheck, reachIf('staff.arrival'),
    lineTopicOn_('staff.arrival') ? ('ส่งหาคุณครูที่ดูแลห้องนั้น ~' + perClass + ' คน') : 'ปิดอยู่ — ไม่เสียโควตา', perClass);
  push('leave', 'ผู้ปกครองแจ้งลานักเรียน', count('MAIN', 'LEAVE_REQUEST_STD', 'Date'), reachIf('staff.leave') + adminReach('leave'),
    lineTopicOn_('staff.leave') ? '' : 'ส่วนของคุณครูปิดอยู่', perClass + oneAll);
  push('comment', 'ผู้ปกครองแสดงความคิดเห็นในบันทึก', count('MAIN', 'COMMENTS', 'Date'), reachIf('staff.comment') + adminReach('comment'), '', perClass + oneAll);
  push('staffLeave', 'พนักงานยื่นใบลา (รออนุมัติ)', count('HR', 'LEAVE_REQUEST', 'StartDate'), adminReach('approval'), '', oneAll);
  push('ot', 'OT พนักงาน (รออนุมัติ)', count('HR', 'OT_RECORDS', 'Date'), adminReach('ot'), '', oneAll);
  push('payment', 'ผู้ปกครองส่งสลิป', count('MAIN', 'PAYMENT_SLIPS', 'SubmittedDate'), adminReach('payment'), '', oneAll);
  push('registration', 'ลงทะเบียนนักเรียน / ผู้ปกครองใหม่', count('MAIN', 'STUDENTS', 'CreatedDate'), adminReach('registration'), '', oneAll);
  push('injury', 'แจ้งอุบัติเหตุ (ส่งเสมอ)', count('MAIN', 'INJURY_REPORTS', 'Date'),
    Math.max(1, recip.injury + adminUsers), 'เหตุฉุกเฉินส่ง LINE ทุกครั้ง ไม่ว่าตั้งค่าอย่างไร', Math.max(1, oneAll));

  // digests are two a day, to whoever subscribes to them, on school days only
  var digestOn = (String(getConfig_('DigestMorning', 'true')) !== 'false' ? 1 : 0) +
                 (String(getConfig_('DigestEvening', 'true')) !== 'false' ? 1 : 0);
  var schoolDaysIn = 0;
  for (var i = 0; i < days; i++) {
    var d = new Date(); d.setDate(d.getDate() - i);
    if (!isSchoolClosed_(d)) schoolDaysIn++;
  }
  var digestEv = digestOn * schoolDaysIn;
  items.push({ key: 'digest', label: 'สรุปประจำวัน (เช้า/เย็น)', events: digestEv,
    activeDays: schoolDaysIn, perEvent: adminReach('digest'), messages: digestEv * adminReach('digest'),
    perEventIfAll: oneAll, messagesIfAll: digestEv * oneAll,
    note: digestOn ? (digestOn + ' ครั้ง/วันทำการ') : 'ปิดอยู่' });

  var totalMsgs = items.reduce(function (a, x) { return a + x.messages; }, 0);
  var totalIfAll = items.reduce(function (a, x) { return a + (x.messagesIfAll || 0); }, 0);
  // per SCHOOL DAY, not per calendar day — the number the school can act on
  var perDay = schoolDaysIn ? Math.round(totalMsgs / schoolDaysIn) : 0;
  var perDayIfAll = schoolDaysIn ? Math.round(totalIfAll / schoolDaysIn) : 0;
  // ~21 school days in a typical month
  var SCHOOL_DAYS_PER_MONTH = 21;
  var perMonth = perDay * SCHOOL_DAYS_PER_MONTH;
  var perMonthIfAll = perDayIfAll * SCHOOL_DAYS_PER_MONTH;

  // what LINE itself says the plan is, and what has been spent — never assumed
  var plan = { checked: false };
  try {
    var d0 = handleLineDiag({});
    plan = { checked: true, quotaType: d0.quotaType, quota: d0.quotaValue, used: d0.totalUsage,
      remaining: d0.remaining, overLimit: !!d0.overLimit, tokenConfigured: !!d0.tokenConfigured };
  } catch (e) { plan = { checked: false, error: String(e) }; }

  return { from: from, to: today, days: days, schoolDays: schoolDaysIn,
    adminLineOn: adminLineOn, teachersPerClass: perClass,
    /* which topics were ON when this measured — LINE only, because this screen is about the
     * LINE quota and the in-app bell costs nothing. `channels` carries both halves for the screen
     * that wants to say "13 of 15 are app-only". */
    topics: (function () { var o = {}; for (var t in LINE_TOPIC_KEYS_) { if (LINE_TOPIC_KEYS_.hasOwnProperty(t)) o[t] = lineTopicOn_(t); } return o; })(),
    channels: (function () { var o = {}; for (var t in LINE_TOPIC_KEYS_) { if (LINE_TOPIC_KEYS_.hasOwnProperty(t)) o[t] = notifyChannels_(t); } return o; })(),
    recipients: recip, adminUsers: adminUsers,
    items: items, perDay: perDay, perMonth: perMonth, totalInWindow: totalMsgs,
    // "everything on, one person receiving it" — the question a school choosing a plan is asking
    perDayIfAll: perDayIfAll, perMonthIfAll: perMonthIfAll, oneAll: oneAll, plan: plan };
}

function handleLineDiag(p) {
  p = p || {};
  var token = getConfig_('LineChannelAccessToken', '');
  var out = { tokenConfigured: !!(token && String(token).indexOf('<FILL') !== 0) };
  /* 🧪 who this project may send to — so "LINE stopped" after the move is one look, not a hunt */
  try {
    var lc = lineSendCfg_(); out.sendMode = lc.mode; out.allowCount = lc.count;
    out.sendNote = lc.mode === 'on' ? '' : lc.mode === 'off' ? 'ปิดการส่ง LINE (LINE_SEND=off)'
      : 'ส่งเฉพาะผู้ทดสอบ ' + lc.count + ' คน (LINE_SEND=allow) — ระบบจริงต้องตั้ง LINE_SEND=on';
  } catch (e) {}
  if (!out.tokenConfigured) { out.note = 'LineChannelAccessToken ยังไม่ได้ตั้งค่าใน SCHOOL_CONFIG'; return out; }
  var hdr = { Authorization: 'Bearer ' + token };
  function get(url) {
    try { var r = UrlFetchApp.fetch(url, { method: 'get', headers: hdr, muteHttpExceptions: true });
      return { code: r.getResponseCode(), body: r.getContentText() }; }
    catch (e) { return { code: -1, body: String(e) }; }
  }
  // monthly limit
  var q = get('https://api.line.me/v2/bot/message/quota');
  out.quotaHttp = q.code;
  try { var qj = JSON.parse(q.body); out.quotaType = qj.type; out.quotaValue = (qj.type === 'limited') ? qj.value : 'unlimited'; }
  catch (e) { out.quotaRaw = q.body; }
  // consumption this month
  var c = get('https://api.line.me/v2/bot/message/quota/consumption');
  out.consumptionHttp = c.code;
  try { out.totalUsage = JSON.parse(c.body).totalUsage; } catch (e) { out.consumptionRaw = c.body; }
  // a 401 on these = bad/expired token; a valid token but totalUsage>=quotaValue = OUT OF QUOTA
  if (out.quotaType === 'limited' && typeof out.quotaValue === 'number' && typeof out.totalUsage === 'number') {
    out.remaining = out.quotaValue - out.totalUsage;
    out.overLimit = out.remaining <= 0;
  }
  // optional live test push to a given UID (e.g. the admin's own)
  if (p.testUid && !lineAllowed_(p.testUid)) out.testPush = { held: true, note: 'LINE นี้ไม่อยู่ในรายชื่อผู้ทดสอบ (LINE_ALLOW)' };
  else if (p.testUid) {
    var r = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post', contentType: 'application/json', headers: hdr, muteHttpExceptions: true,
      payload: JSON.stringify({ to: p.testUid, messages: [{ type: 'text', text: '🔔 ทดสอบการแจ้งเตือนจากระบบ Atom (' + nowStr_() + ')' }] })
    });
    out.testPush = { http: r.getResponseCode(), body: r.getContentText().slice(0, 200) };
  }
  return out;
}
