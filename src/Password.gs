/**
 * Password.gs — staff password ops (in-place on the STAFF sheet).
 * ------------------------------------------------------------------
 * 2027-01-01 (ผอ. ordered all five): the password is the PAY-SLIP password only — signing in is LINE / Google.
 *   1. there is no default any more: an empty cell (or the old '1234') means "not set", and the person sets
 *      their own before the slip opens
 *   2. changing it needs the old one
 *   3. forgotten: a sign-in in the last 10 minutes + the last 6 digits of the national ID, then a new one;
 *      the admins' bell is told
 *   4. an admin's reset gives a random one-time password and lifts the lock at once
 *   5. STAFF.PasswordHash holds a salted PBKDF2 hash — nobody, admin included, can read a password back.
 * 🔴 A wrong answer is RETURNED ({ ok:false, … }), never thrown: a throw may discard the count (fast host).
 * These override the engine so writes touch ONLY one row (never rewrite the STAFF collection).
 * Identity is enforced upstream by applyIdentity_: Teacher/Leader act only on themselves; Admin any.
 */
function pwStaffRow_(staffId) {
  var sh = sheet_(getHrSpreadsheet_(), 'STAFF');
  var st = findObject_(sh, function (s) { return String(s.StaffID) === String(staffId); });
  return { sh: sh, st: st };
}

/* ── 🔑 HOW A PASSWORD IS STORED ─────────────────────────────────────────────────────────────────────
 * 'p2$<iterations>$<salt>$<hex>' = PBKDF2-HMAC-SHA256, one block. Plain JavaScript on purpose: the same lines
 * run on Apps Script and in the fast host's sandbox (which has no Utilities digest), and test_pw_lock
 * compares them with Node's own crypto.pbkdf2Sync. A cell without the prefix is a password typed before
 * 2027-01-01 — still accepted, and turned into a hash by tools/hash_staff_passwords.js. */
var PW_ITER_ = 10000;
var PW_K_ = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
var PW_H0_ = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
/** One SHA-256 compression: 8 words of state + 16 words of block → 8 words. */
function pwBlock_(h, m) {
  var w = new Array(64), i, a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
  for (i = 0; i < 64; i++) {
    if (i < 16) w[i] = m[i] | 0;
    else {
      var x = w[i - 15], y = w[i - 2];
      w[i] = (w[i - 16] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ (x >>> 3)) + w[i - 7] + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ (y >>> 10))) | 0;
    }
    var t1 = (k + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + ((e & f) ^ (~e & g)) + PW_K_[i] + w[i]) | 0;
    var t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return [(h[0] + a) | 0, (h[1] + b) | 0, (h[2] + c) | 0, (h[3] + d) | 0, (h[4] + e) | 0, (h[5] + f) | 0, (h[6] + g) | 0, (h[7] + k) | 0];
}
function pwBytes_(s) { return unescape(encodeURIComponent(String(s))).split('').map(function (c) { return c.charCodeAt(0); }); }
/** Finish a SHA-256 whose first `done` bytes are already inside state h. */
function pwFinish_(h, bytes, done) {
  var b = bytes.slice(), bits = (done + bytes.length) * 8, i;
  b.push(0x80); while (b.length % 64 !== 56) b.push(0);
  b.push(0, 0, 0, 0, bits >>> 24 & 255, bits >>> 16 & 255, bits >>> 8 & 255, bits & 255);
  for (i = 0; i < b.length; i += 64) {
    var m = []; for (var j = 0; j < 16; j++) { var o = i + j * 4; m.push(b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]); }
    h = pwBlock_(h, m);
  }
  return h;
}
function pwDerive_(plain, salt, iter) {
  var key = pwBytes_(plain).slice(0, 64), i, j; while (key.length < 64) key.push(0);      // callers cap the length well below 64
  var words = function (x) { var m = []; for (var q = 0; q < 64; q += 4) m.push((key[q] ^ x) << 24 | (key[q + 1] ^ x) << 16 | (key[q + 2] ^ x) << 8 | (key[q + 3] ^ x)); return m; };
  var inner = pwBlock_(PW_H0_, words(0x36)), outer = pwBlock_(PW_H0_, words(0x5c));
  var tail = [0x80000000 | 0, 0, 0, 0, 0, 0, 0, (64 + 32) * 8];
  var u = pwFinish_(inner, pwBytes_(salt).concat([0, 0, 0, 1]), 64);
  u = pwBlock_(outer, u.concat(tail));
  var out = u.slice();
  for (i = 1; i < iter; i++) { u = pwBlock_(outer, pwBlock_(inner, u.concat(tail)).concat(tail)); for (j = 0; j < 8; j++) out[j] ^= u[j]; }
  return out.map(function (n) { return ('0000000' + (n >>> 0).toString(16)).slice(-8); }).join('');
}
function slipPwHash_(plain) {
  var salt = Utilities.getUuid().replace(/-/g, '');
  return 'p2$' + PW_ITER_ + '$' + salt + '$' + pwDerive_(plain, salt, PW_ITER_);
}
/** What is really set: '' when nobody has chosen one yet ('1234' was the old default, not a choice). */
function slipPwSet_(st) { var h = String((st && st.PasswordHash) || ''); return h === '1234' ? '' : h; }
function slipPwOk_(plain, stored) {
  plain = String(plain == null ? '' : plain);
  if (!plain || plain.length > 40 || !stored) return false;
  var m = /^p2\$(\d+)\$([^$]+)\$([0-9a-f]{64})$/.exec(stored);
  return m ? pwDerive_(plain, m[2], Number(m[1])) === m[3] : plain === stored;
}
function pwTrue_(v) { return /^(true|1|yes)$/i.test(String(v == null ? '' : v)); }
function pwWho_(st, id) { var n = st && (st.Nickname || st.Name); return (n ? n + ' ' : '') + '(' + id + ')'; }

var PW_FRESH_MS_ = 10 * 60 * 1000;    // "just signed in", for a forgotten password
/**
 * changeStaffPassword { newPassword, oldPassword }          a change
 *                     { newPassword, idTail }               the first one (idTail when the school holds the ID)
 *                     { newPassword, idTail, forgot:true }  forgotten
 * staffId, __la (when this session signed in) and __meId come from the session (Code.gs applyIdentity_).
 */
function handleChangeStaffPassword(p) {
  p = p || {};
  var id = String(p.staffId || ''), pw = String(p.newPassword || '');
  if (!(pw.length >= 8 && pw.length <= 15 && /[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[0-9]/.test(pw)))
    throw apiError_('WEAK_PW', 'รหัสผ่านต้อง 8-15 ตัว มีพิมพ์เล็ก พิมพ์ใหญ่ และตัวเลข');
  var r = pwStaffRow_(id);
  if (!r.st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน');
  // an app from before 2027-01-01 sends neither proof, and would show "saved" over a refusal: stop it out loud
  if (p.oldPassword === undefined && p.idTail === undefined && (slipPwSet_(r.st) || String(r.st.NationalID || '')))
    throw apiError_('BAD_INPUT', 'กรุณาปิดแอปแล้วเปิดใหม่ให้เป็นรุ่นล่าสุดก่อนเปลี่ยนรหัส');
  var cur = slipPwSet_(r.st), forgot = p.forgot === true, how;
  if (cur && !forgot) {
    how = 'SLIP_PW_CHANGED';
    slipGate_('SLIP:', id);
    if (!slipPwOk_(p.oldPassword, cur)) return slipBad_('SLIP:', id, r.st);
  } else {
    how = forgot ? 'SLIP_PW_RECOVERED' : 'SLIP_PW_SET';
    // an admin previewing a teacher's screen must not choose that teacher's password — their door is the reset
    if (p.__meId !== undefined && String(p.__meId) !== id) throw apiError_('NO_PERMISSION', 'ตั้งรหัสแทนคนอื่นไม่ได้ — ใช้ปุ่มรีเซ็ตในหน้าข้อมูลพนักงาน');
    if (forgot && !(Date.now() - (Number(p.__la) || 0) < PW_FRESH_MS_)) return { ok: false, relogin: true };
    var nid = String(r.st.NationalID || '').replace(/\D/g, '');
    if (nid.length === 13) {
      slipGate_('SLIPID:', id);
      if (String(p.idTail || '').replace(/\D/g, '') !== nid.slice(-6)) return slipBad_('SLIPID:', id, r.st);
    } else if (forgot) return { ok: false, noId: true };
  }
  if (cur && slipPwOk_(pw, cur)) throw apiError_('WEAK_PW', 'รหัสใหม่ต้องไม่ซ้ำกับรหัสเดิม');
  updateRow_(r.sh, r.st._row, { PasswordHash: slipPwHash_(pw), MustChangePassword: false });
  slipClear_(id);
  staffCacheBust_();
  try { logAudit(id, how, 'STAFF', id); } catch (e) {}
  if (forgot) { try { inboxAdd_('security', '🔑 ' + pwWho_(r.st, id) + ' ลืมรหัสสลิปเงินเดือน และตั้งรหัสใหม่เองแล้ว — ถ้าเจ้าตัวไม่ได้ทำ ให้กดรีเซ็ตรหัสของคนนี้ทันที', ''); } catch (e) {} }
  return { ok: true };
}


/* ── 🔒 A PASSWORD CHECK CANNOT BE GUESSED FOREVER (2026-11-16) ─────────────────────────────────────
 * Signing in is LINE / Google only, so nothing on the open internet takes a password. Two routes still
 * compare one, both behind a session: the salary-slip unlock (checkStaffPassword) and the old-password
 * check of changePassword. Neither counted mistakes — anybody holding a signed-in phone could try
 * passwords until the slip opened. Same rule as the money PIN (Pin.gs): 5 wrong in a row locks that
 * account's check for 15 minutes. The count lives in Script Properties, server-side and durable, so a
 * new tab or a second phone does not reset it (CacheService would: it may evict at any moment).
 * (The slip unlock's own count has since moved to a sheet — see slipLockRow_ below.)
 * Cleared by the next correct answer. The lock itself is audited and tells the admins' bell. */
var PW_MAX_FAILS_ = 5;
var PW_LOCK_MS_ = 15 * 60 * 1000;
function pwLockKey_(scope, id) { return 'PWFAIL_' + scope + '_' + String(id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60); }
function pwLockState_(scope, id) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(pwLockKey_(scope, id)) || '{}') || {}; }
  catch (e) { return {}; }
}
/** Throws PW_LOCKED while the lock holds. */
function pwLockCheck_(scope, id) {
  var st = pwLockState_(scope, id), left = Number(st.until || 0) - Date.now();
  if (left > 0) throw apiError_('PW_LOCKED', 'ใส่รหัสผ่านผิดหลายครั้ง — ลองใหม่ในอีก ' + Math.ceil(left / 60000) + ' นาที หรือให้แอดมินรีเซ็ตรหัสผ่านให้');
}
/** One more wrong answer. Returns how many tries are left (0 = now locked). */
function pwLockFail_(scope, id) {
  var sp = PropertiesService.getScriptProperties(), k = pwLockKey_(scope, id);
  var st = pwLockState_(scope, id);
  if (Number(st.until || 0) && Number(st.until) <= Date.now()) st = {};     // an old lock that ran out
  var n = Number(st.n || 0) + 1;
  if (n >= PW_MAX_FAILS_) {
    sp.setProperty(k, JSON.stringify({ n: 0, until: Date.now() + PW_LOCK_MS_ }));
    try { logAudit(String(id), 'PW_LOCKED', scope, String(id)); } catch (e) {}
    try { inboxAdd_('security', '🔒 ใส่รหัสผ่านผิด ' + PW_MAX_FAILS_ + ' ครั้งติดกัน (' + id + ') — ล็อก 15 นาที', ''); } catch (e) {}
    return 0;
  }
  sp.setProperty(k, JSON.stringify({ n: n }));
  return PW_MAX_FAILS_ - n;
}
function pwLockClear_(scope, id) {
  try { PropertiesService.getScriptProperties().deleteProperty(pwLockKey_(scope, id)); } catch (e) {}
}

/* ── 💵 THE SLIP UNLOCK COUNTS IN A SHEET, NOT IN SCRIPT PROPERTIES (2026-12-31) ───────────────────────
 * Opening the pay slip took 8–19 s: the check ran on Apps Script only, because the count above lives in
 * Script Properties, which the fast host does not have. The count for scope 'slip' therefore moved to
 * HR:ADMIN_PIN — already the place where a wrong-answer count and a lock are kept, in the confidential
 * workbook — under the key 'SLIP:' + StaffID. One count, whichever host answers. The row never carries a
 * PinHash, so to Pin.gs it is "no PIN" (pinStatus / pinReset both test PinHash), and no real StaffID starts
 * with 'SLIP:'. changePassword's scope 'user' stays in Script Properties, untouched.
 *
 * 🔴 THE FIFTH WRONG ANSWER IS RETURNED, NOT THROWN ({ ok:false, left:0, locked:true, message }). On the
 * fast host a throw discards what the call wrote — the lock itself would be lost and guessing would never
 * end. From the next call on, PW_LOCKED is thrown as before (that call writes nothing). */
function slipLockRow_(kind) {
  var sh = sheet_(getHrSpreadsheet_(), 'ADMIN_PIN'), k = kind || 'SLIP:';     // 'SLIP:' the password · 'SLIPID:' the national-ID check
  return { sh: sh, find: function (id) { return findObject_(sh, function (r) { return String(r.StaffID) === k + String(id); }); } };
}
function slipLockMsg_(until, kind) {
  var t = ' — ลองใหม่ในอีก ' + Math.max(1, Math.ceil((until - Date.now()) / 60000)) + ' นาที';
  return kind === 'SLIPID:' ? 'ใส่เลขบัตรประชาชนผิดหลายครั้ง' + t + ' หรือให้แอดมินรีเซ็ตรหัสให้'
    : 'ใส่รหัสผ่านผิดหลายครั้ง' + t + ' · กด "ลืมรหัสผ่าน" เพื่อตั้งใหม่ได้ทันที หรือให้แอดมินรีเซ็ตให้';
}
/** Throws PW_LOCKED while the lock holds (this call has written nothing yet). */
function slipGate_(kind, id) {
  var row = slipLockRow_(kind).find(id), until = Number(row && row.LockUntil) || 0;
  if (until > Date.now()) throw apiError_('PW_LOCKED', slipLockMsg_(until, kind));
}
/** Nothing to clear is the everyday case — and then nothing is written. */
function slipClear_(id) {
  ['SLIP:', 'SLIPID:'].forEach(function (kind) {
    var L = slipLockRow_(kind), row = L.find(id);
    if (row && (Number(row.Fails) || row.LockUntil)) updateRow_(L.sh, row._row, { Fails: 0, LockUntil: '' });
  });
}
/** One more wrong answer, counted; the fifth locks for 15 minutes. Returns the reply. */
function slipBad_(kind, id, st) {
  var L = slipLockRow_(kind), row = L.find(id);
  var fails = ((row && row.LockUntil) ? 0 : Number(row && row.Fails) || 0) + 1;      // an old lock that ran out starts again at one
  var lock = fails >= PW_MAX_FAILS_ ? Date.now() + PW_LOCK_MS_ : '';
  var patch = { Fails: lock ? 0 : fails, LockUntil: lock };
  if (row) updateRow_(L.sh, row._row, patch);
  else appendObject_(L.sh, { StaffID: kind + id, Fails: patch.Fails, LockUntil: patch.LockUntil });
  if (!lock) return { ok: false, left: PW_MAX_FAILS_ - fails };
  try { logAudit(id, 'PW_LOCKED', kind === 'SLIPID:' ? 'slip-id' : 'slip', id); } catch (e) {}
  try { inboxAdd_('security', '🔒 ' + pwWho_(st, id) + (kind === 'SLIPID:' ? ' ใส่เลขบัตรประชาชนผิด ' : ' ใส่รหัสเปิดสลิปเงินเดือนผิด ') + PW_MAX_FAILS_ + ' ครั้งติดกัน — ล็อก 15 นาที', ''); } catch (e) {}
  return { ok: false, left: 0, locked: true, message: slipLockMsg_(lock, kind) };
}

// slip-unlock check (staffId injected = self) — 5 wrong in a row locks it for 15 minutes
function handleCheckStaffPassword(p) {
  p = p || {};
  var id = String(p.staffId || '');
  slipGate_('SLIP:', id);
  var r = pwStaffRow_(id), cur = slipPwSet_(r.st);
  if (r.st && !cur) return { ok: false, unset: true };          // nobody has chosen one: there is nothing to guess
  if (!slipPwOk_(p.password, cur)) return slipBad_('SLIP:', id, r.st);
  slipClear_(id);
  return pwTrue_(r.st.MustChangePassword) ? { ok: true, mustChange: true } : { ok: true };
}

// closed 2027-01-01: a password can no longer be read back by anybody
function handleGetStaffPassword() {
  throw apiError_('NO_PERMISSION', 'ดูรหัสผ่านไม่ได้แล้ว ระบบเก็บแบบเข้ารหัส — ใช้ปุ่ม "รีเซ็ต" เพื่อออกรหัสชั่วคราว');
}

/** Easy to read out loud, always upper + lower + digit, no 0/O/1/l. */
function slipTempPw_() {
  var hex = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''), n = 0;
  var pick = function (set) { var v = parseInt(hex.substr(n * 4, 4), 16); n++; return set.charAt(v % set.length); };
  var U = 'ABCDEFGHJKMNPQRSTUVWXYZ', L = 'abcdefghjkmnpqrstuvwxyz', D = '23456789';
  return pick(U) + pick(L) + pick(L) + pick(L) + pick(D) + pick(D) + pick(D) + pick(D);
}
// Admin resets a staff's password → a random one-time password, shown once; the lock is lifted now and the
// person must choose their own the first time they use it.
function handleAdminResetPassword(p) {
  p = p || {};
  var id = String(p.staffId || ''), r = pwStaffRow_(id);
  if (!r.st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน ' + id);
  var tmp = slipTempPw_();
  updateRow_(r.sh, r.st._row, { PasswordHash: slipPwHash_(tmp), MustChangePassword: true });
  slipClear_(id);
  staffCacheBust_();
  try { logAudit(String(p.adminId || 'Admin'), 'SLIP_PW_RESET', 'STAFF', id); } catch (e) {}
  return { ok: true, tempPassword: tmp };
}

// teacher taps "forgot password" → persist a request in ACTIVITY_LOG (Admin sees it) + LINE-push Admin.
function handleRequestPasswordReset(p) {
  p = p || {};
  var r = pwStaffRow_(p.staffId);
  if (!r.st) throw apiError_('NOT_FOUND', 'ไม่พบพนักงาน');
  var name = r.st.Name || r.st.NameEN || p.staffId;
  try {
    var log = sheet_(getMainSpreadsheet_(), 'ACTIVITY_LOG');
    appendObject_(log, { LogID: 'PWR-' + Date.now(), Timestamp: nowStr_(), UserRole: 'Staff', UserID: p.staffId,
      UserName: name, Action: 'requestPasswordReset', Target: p.staffId, Detail: 'ขอรีเซ็ตรหัสผ่าน' });
    recCacheBust_('ACTIVITY_LOG');
  } catch (e) {}
  // the bell (2027-01-01): this request used to reach one admin's LINE at most, and only if it was set up
  try { inboxAdd_('security', '🔑 ' + pwWho_(r.st, String(p.staffId)) + ' ขอรีเซ็ตรหัสสลิปเงินเดือน — จัดการ → พนักงาน → เปิดข้อมูลคนนี้ → รีเซ็ต', ''); } catch (e) {}
  try { notifyAdmin_('🔑 ขอรีเซ็ตรหัสผ่าน: ' + name + ' (' + p.staffId + ')'); } catch (e) {}
  return { ok: true };
}

// nowStr_ fallback (Db/Audit may already define a stamp; keep a local one to be safe)
function nowStr_() {
  try { return Utilities.formatDate(new Date(), getConfig_('Timezone', 'Asia/Bangkok'), 'yyyy-MM-dd HH:mm:ss'); }
  catch (e) { return new Date().toISOString(); }
}
