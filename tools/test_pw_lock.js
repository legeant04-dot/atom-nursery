/**
 * tools/test_pw_lock.js — a password check cannot be guessed forever (2026-11-16).
 *   node tools/test_pw_lock.js
 *
 * The salary-slip unlock (checkStaffPassword) and changePassword's old-password check: 5 wrong in a
 * row lock that account's check for 15 minutes, server-side, cleared by a correct answer.
 *   · changePassword counts in Script Properties (Password.gs pwLock*_)
 *   · the slip unlock counts in HR:ADMIN_PIN, row 'SLIP:<StaffID>' (2026-12-31) — so the fast host can answer it.
 *     Section 3 runs the same steps on Apps Script (harness) and on server/routes.js and compares every reply
 *     and every row they leave behind.
 */
const path = require('path'), fs = require('fs');
const H_ = require(path.join(__dirname, 'gas_test_harness.js'));
let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }

const { run } = H_(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Dspm_Seed', 'Checkin',
                    'Triggers', 'Leave', 'Notify', 'Parent', 'Staff', 'OT', 'Payroll', 'Backup',
                    'GasEngine', 'Engine', 'Day6', 'Password', 'Perf']);
const res = JSON.parse(run(function () {
  _configCache = null; setupAll(); _configCache = null;
  appendObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), { StaffID: 'STF-PW', Name: 'ครูทดสอบ', Role: 'Teacher', Status: 'ACTIVE', PasswordHash: 'Right123' });
  appendObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), { StaffID: 'STF-OTHER', Name: 'ครูอีกคน', Role: 'Teacher', Status: 'ACTIVE', PasswordHash: 'Other123' });
  var chk = function (id, pw) {
    try { return handleCheckStaffPassword({ staffId: id, password: pw }); }
    catch (e) { return { thrown: e && e.apiCode, message: e && e.message }; }
  };
  var o = {};
  o.right = chk('STF-PW', 'Right123');
  o.w = [];
  for (var i = 0; i < 4; i++) o.w.push(chk('STF-PW', 'guess' + i));
  o.okResets = chk('STF-PW', 'Right123');              // a correct answer clears the count
  o.w2 = [];
  for (var j = 0; j < 5; j++) o.w2.push(chk('STF-PW', 'again' + j));
  o.lockedEvenIfRight = chk('STF-PW', 'Right123');
  o.otherUnaffected = chk('STF-OTHER', 'Other123');
  o.inbox = readObjects_(sheet_(getMainSpreadsheet_(), 'ADMIN_INBOX')).filter(function (r) { return /ล็อก 15 นาที/.test(String(r.Text || r.Message || JSON.stringify(r))); }).length;
  // the lock runs out
  o.rows = readObjects_(sheet_(getHrSpreadsheet_(), 'ADMIN_PIN')).map(function (r) { return { id: r.StaffID, hash: String(r.PinHash || ''), fails: Number(r.Fails) || 0, locked: Number(r.LockUntil) > Date.now() }; });
  var expire = function () { var L = slipLockRow_(); updateRow_(L.sh, L.find('STF-PW')._row, { LockUntil: Date.now() - 1000 }); };
  expire();
  o.wrongAfterExpiry = chk('STF-PW', 'nope');            // a run-out lock starts again at one mistake
  o.afterExpiry = chk('STF-PW', 'Right123');
  o.rowsAfter = readObjects_(sheet_(getHrSpreadsheet_(), 'ADMIN_PIN')).filter(function (r) { return r.StaffID === 'SLIP:STF-PW'; }).length;
  o.props = Object.keys(PropertiesService.getScriptProperties().getProperties ? PropertiesService.getScriptProperties().getProperties() : {}).filter(function (k) { return /^PWFAIL_slip/.test(k); }).length;
  o.expected = !!PERF_EXPECTED_.PW_LOCKED;
  return JSON.stringify(o);
}));

console.log('\nslip unlock');
eq('the right password opens it', res.right, { ok: true });
eq('wrong answers count down', res.w.map(x => x.left), [4, 3, 2, 1]);
eq('a correct answer clears the count', res.okResets, { ok: true });
eq('...so the next mistakes start again at 4', res.w2.slice(0, 4).map(x => x.left), [4, 3, 2, 1]);
eq('the fifth wrong in a row locks it (a reply, so the fast host keeps the lock)', [res.w2[4].ok, res.w2[4].left, res.w2[4].locked], [false, 0, true]);
ok_('...saying for how long and what to do', /15 นาที/.test(res.w2[4].message || '') && /แอดมิน/.test(res.w2[4].message || ''));
eq('while locked, even the right password is refused', res.lockedEvenIfRight.thrown, 'PW_LOCKED');
eq('another teacher is not affected', res.otherUnaffected, { ok: true });
ok_('the admins\' bell is told once', res.inbox === 1);
eq('one row, under SLIP:, with no PIN hash — a right answer with nothing to clear left none', res.rows, [{ id: 'SLIP:STF-PW', hash: '', fails: 0, locked: true }]);
eq('after a lock runs out, a mistake counts from one again', res.wrongAfterExpiry, { ok: false, left: 4 });
eq('...still the same single row', res.rowsAfter, 1);
eq('nothing is kept in Script Properties for the slip any more', res.props, 0);
eq('when the lock runs out, the right password works again', res.afterExpiry, { ok: true });
ok_('the health report counts PW_LOCKED as a rule working, not a failure', res.expected);

console.log('\nchangePassword (old password)');
const auth = fs.readFileSync(path.join(__dirname, '..', 'src', 'Auth.gs'), 'utf8');
ok_('checks the lock before comparing', /pwLockCheck_\('user', user\.UserID\);[^\n]*\r?\n\s*if \(!verifyPassword_/.test(auth));
ok_('counts a wrong old password', /if \(!pwLockFail_\('user', user\.UserID\)\)/.test(auth));
ok_('clears on a right one', /pwLockClear_\('user', user\.UserID\);/.test(auth));

const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8');
ok_('the slip screen says how many tries are left', /เหลืออีก \$\{left\} ครั้ง/.test(app));
ok_('...and shows the lock when the fifth answer comes back', /r&&r\.locked\) err\(\{code:'PW_LOCKED',message:r\.message\}\)/.test(app));
ok_('a wrong password never flashes "✓ สำเร็จ" (the overlay treats the check as a question)', /_ASKS = \{ checkStaffPassword: 1, changeStaffPassword: 1 \};/.test(app) && /_isMut\(action\) && !_ASKS\[action\]/.test(app));
ok_('a double tap is not two wrong answers', /T_slipUnlock=async\(btn\)[\s\S]{0,120}btn\.disabled\) return/.test(app));

/* ── 2b. the five rules of 2027-01-01 ───────────────────────────────────────────────────────────── */
console.log('\nsetting, changing, forgetting, resetting');
{
  const crypto = require('crypto');
  const r = JSON.parse(H_(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Notify', 'Staff', 'Pin', 'GasEngine', 'Engine', 'Day6', 'Password']).run(function () {
    _configCache = null; setupAll(); _configCache = null;
    setConfigValue_('RequireSessionToken', 'true'); _configCache = null;
    var hr = sheet_(getHrSpreadsheet_(), 'STAFF'), add = function (id, x) { appendObject_(hr, Object.assign({ StaffID: id, Name: 'ครู' + id, Nickname: 'ก้อย', Role: 'Teacher', Status: 'ACTIVE', StartDate: '2025-01-01', LineUID: 'U-' + id }, x)); };
    add('STF-A', { NationalID: '1-1017-00100-01-3' }); add('STF-B', { NationalID: '' }); add('STF-ADM', { Role: 'Admin', NationalID: '3100000000999' });
    var row = function (id) { return findObject_(hr, function (x) { return x.StaffID === id; }); };
    var now = Date.now(), old = now - 11 * 60000;
    var tok = function (id, la, role) { return issueSession_('U-' + id, role || 'Teacher', id, undefined, { la: la }); };
    var call = function (a, p, t) { var x = JSON.parse(dispatch_(a, p, t)._t); return x && x.ok && x.data !== undefined ? x.data : (x && x.error ? { err: x.error.code } : x); };
    var ch = function (p, t) { return call('changeStaffPassword', p, t); }, chk = function (pw, t) { return call('checkStaffPassword', { password: pw }, t); };
    var A = tok('STF-A', now), Aold = tok('STF-A', old), B = tok('STF-B', now), ADM = tok('STF-ADM', now, 'Admin'), o = {};
    o.default1234 = chk('1234', A);
    o.firstNoId = ch({ newPassword: 'Mine2345', idTail: '000000' }, A);
    o.oldApp = ch({ newPassword: 'Mine2345' }, A);
    o.first = ch({ newPassword: 'Mine2345', idTail: '100013' }, Aold);
    o.stored = String(row('STF-A').PasswordHash);
    o.opens = chk('Mine2345', A);
    o.firstB = ch({ newPassword: 'BeeB2345', idTail: '' }, B);
    o.changeNoOld = ch({ newPassword: 'Newer234', oldPassword: '' }, A);
    o.changeIdInstead = ch({ newPassword: 'Newer234', idTail: '100013' }, A);
    o.same = ch({ newPassword: 'Mine2345', oldPassword: 'Mine2345' }, A);
    o.weak = ch({ newPassword: 'short', oldPassword: 'Mine2345' }, A);
    o.change = ch({ newPassword: 'Newer234', oldPassword: 'Mine2345' }, A);
    o.oldDead = chk('Mine2345', A);
    // the lock, then the way out of it
    for (var i = 0; i < 4; i++) o.last = chk('nope' + i, A);
    o.locked = chk('Newer234', A);
    o.changeLocked = ch({ newPassword: 'Third234', oldPassword: 'Newer234' }, A);
    o.forgotStale = ch({ newPassword: 'Third234', idTail: '100013', forgot: true }, Aold);
    o.forgotForged = ch({ newPassword: 'Third234', idTail: '100013', forgot: true, __la: Date.now() }, Aold);
    o.forgotNever = ch({ newPassword: 'Third234', idTail: '100013', forgot: true }, tok('STF-A', 0));
    o.forgotWrong = ch({ newPassword: 'Third234', idTail: '111111', forgot: true }, A);
    o.forgot = ch({ newPassword: 'Third234', idTail: '100013', forgot: true }, A);
    o.forgotOpens = chk('Third234', A);
    o.forgotB = ch({ newPassword: 'Third234', idTail: '', forgot: true }, B);
    for (var j = 0; j < 5; j++) o.idLast = ch({ newPassword: 'Xthird234', idTail: '22222' + j, forgot: true }, A);
    o.idLocked = ch({ newPassword: 'Xthird234', idTail: '100013', forgot: true }, A);
    o.slipStillFine = chk('Third234', A);
    // someone else
    o.teacherOther = ch({ staffId: 'STF-B', newPassword: 'Evil2345', oldPassword: 'Third234' }, A);
    o.bStill = chk('BeeB2345', B);
    o.admForgot = ch({ staffId: 'STF-B', newPassword: 'Evil2345', idTail: '', forgot: true }, ADM);
    o.view = call('getStaffPassword', { staffId: 'STF-A' }, ADM);
    o.teacherReset = call('adminResetPassword', { staffId: 'STF-A' }, B);
    // the admin's reset lifts both locks
    for (var k = 0; k < 5; k++) chk('zzz' + k, A);
    o.lockedAgain = chk('Third234', A);
    var t = call('adminResetPassword', { staffId: 'STF-A' }, ADM).tempPassword;
    o.tempShape = [t.length, /[a-z]/.test(t) && /[A-Z]/.test(t) && /[0-9]/.test(t), String(row('STF-A').PasswordHash).indexOf(t), '1101700100013'.indexOf(t)];
    o.tempOpens = chk(t, A);
    o.tempChange = ch({ newPassword: 'Final234', oldPassword: t }, A);
    o.finalOpens = chk('Final234', A);
    o.req = call('requestPasswordReset', {}, A);
    o.bell = readObjects_(sheet_(getMainSpreadsheet_(), 'ADMIN_INBOX')).filter(function (x) { return x.Category === 'security'; }).map(function (x) { return String(x.Text); });
    o.audit = readObjects_(sheet_(getMainSpreadsheet_(), 'AUDIT_LOG')).map(function (x) { return x.Action; }).filter(function (a) { return /^SLIP_PW/.test(a); });
    // the claim: set by a sign-in, carried (not refreshed) by a renewal
    o.login = Number(verifySession_(handleAuth({ lineUid: 'U-STF-A' }).token).la) >= now;
    var s0 = verifySession_(Aold); s0.iat = Date.now() - 2 * 24 * 3600 * 1000; o.renewed = verifySession_(renewSession_(s0)).la === old;
    var self = call('staffSelf', {}, A); o.self = [self.NationalID, self.HasNid, self.SlipPwSet, self.PasswordHash];
    o.list = JSON.stringify(call('listStaff', {}, ADM)).indexOf('p2$');
    return JSON.stringify(o);
  }));
  eq('🔴 1 · the old default 1234 opens nothing: "choose one first"', r.default1234, { ok: false, unset: true });
  eq('   the first one needs the ID the school holds', r.firstNoId, { ok: false, left: 4 });
  eq('   an app from before this release is told to update, never "saved"', r.oldApp, { err: 'BAD_INPUT' });
  eq('   the first one is set', [r.first, r.opens], [{ ok: true }, { ok: true }]);
  eq('   no ID on file → can still choose the first one', r.firstB, { ok: true });
  ok_('🔴 5 · stored as a hash, the password is not in the cell', /^p2\$10000\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(r.stored) && r.stored.indexOf('Mine2345') < 0);
  { const m = r.stored.split('$'); eq('   ...which is PBKDF2 as Node computes it', m[3], crypto.pbkdf2Sync('Mine2345', m[2], 10000, 32, 'sha256').toString('hex')); }
  eq('🔴 2 · a change without the old password is refused', [r.changeNoOld.ok, r.changeIdInstead.ok], [false, false]);
  eq('   the same again / too weak', [r.same, r.weak], [{ err: 'WEAK_PW' }, { err: 'WEAK_PW' }]);
  eq('   with the old one it changes, and the old one is dead', [r.change, r.oldDead.ok], [{ ok: true }, false]);
  eq('   five wrong lock it, and the change door is locked with it', [r.last.locked, r.locked, r.changeLocked], [true, { err: 'PW_LOCKED' }, { err: 'PW_LOCKED' }]);
  eq('🔴 3 · forgotten: needs a sign-in in the last 10 minutes — one the client cannot claim', [r.forgotStale, r.forgotForged, r.forgotNever], [{ ok: false, relogin: true }, { ok: false, relogin: true }, { ok: false, relogin: true }]);
  eq('   and the right digits', r.forgotWrong, { ok: false, left: 4 });
  eq('   then a new one works at once, lock or not', [r.forgot, r.forgotOpens], [{ ok: true }, { ok: true }]);
  eq('   no ID on file → an admin has to', r.forgotB, { ok: false, noId: true });
  eq('   the digits cannot be guessed either', [r.idLast.locked, r.idLocked, r.slipStillFine], [true, { err: 'PW_LOCKED' }, { ok: true }]);
  eq('🔴 nobody sets somebody else\'s (teacher · admin by the forgot door)', [r.bStill, r.admForgot], [{ ok: true }, { err: 'NO_PERMISSION' }]);
  eq('🔴 nobody reads one back, and a teacher cannot reset', [r.view, r.teacherReset], [{ err: 'NO_PERMISSION' }, { err: 'NO_PERMISSION' }]);
  eq('🔴 4 · the admin\'s reset lifts the lock now; the temporary one asks for a new one', [r.lockedAgain, r.tempOpens, r.tempChange, r.finalOpens], [{ err: 'PW_LOCKED' }, { ok: true, mustChange: true }, { ok: true }, { ok: true }]);
  eq('   the temporary one is random: not stored as text, not from the national ID', r.tempShape, [8, true, -1, -1]);
  ok_('   the bell names the person and the slip', r.bell.some(x => /ก้อย \(STF-A\) ใส่รหัสเปิดสลิปเงินเดือนผิด/.test(x)) && r.bell.some(x => /ลืมรหัสสลิปเงินเดือน และตั้งรหัสใหม่เอง/.test(x)) && r.bell.some(x => /ขอรีเซ็ตรหัสสลิป/.test(x)));
  eq('   every one is in the audit log', [...new Set(r.audit)].sort(), ['SLIP_PW_CHANGED', 'SLIP_PW_RECOVERED', 'SLIP_PW_RESET', 'SLIP_PW_SET']);
  eq('   a sign-in stamps la; a renewal carries the old one', [r.login, r.renewed], [true, true]);
  eq('🔴 the app itself never shows the six digits, nor the hash', r.self, ['1-1017-00•••-••-•', true, true, null]);
  eq('🔴 ...and the staff list carries no hash', r.list, -1);
}

/* ── 3. the fast host = Apps Script, reply by reply and row by row ─────────────────────────────── */
console.log('\nfast host = Apps Script');
{
  const ROUTES = require(path.join(__dirname, '..', 'server', 'routes.js'));
  const G = H_(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Notify', 'Staff', 'GasEngine', 'Engine', 'Password']);
  G.run(function () {
    _configCache = null; setupAll(); _configCache = null;
    var st = sheet_(getHrSpreadsheet_(), 'STAFF');
    appendObject_(st, { StaffID: 'STF-PW', Name: 'ครูทดสอบ', Role: 'Teacher', Status: 'ACTIVE', PasswordHash: 'Right123' });
    appendObject_(st, { StaffID: 'STF-NEW', Name: 'ครูใหม่', Role: 'Teacher', Status: 'ACTIVE', PasswordHash: '' });
    appendObject_(st, { StaffID: 'STF-HASH', Name: 'ครูแฮช', Role: 'Teacher', Status: 'ACTIVE', PasswordHash: slipPwHash_('Hashed123') });
    appendObject_(st, { StaffID: 'STF-TEMP', Name: 'ครูชั่วคราว', Role: 'Teacher', Status: 'ACTIVE', PasswordHash: slipPwHash_('Temp2345'), MustChangePassword: true });
    appendObject_(sheet_(getHrSpreadsheet_(), 'ADMIN_PIN'), { StaffID: 'STF-PW', PinHash: 'HASH', Salt: 'SALT', Fails: 2 });   // the same person's money PIN
    return '';
  });
  const state = () => JSON.parse(G.run(function () {
    var o = {}; [['HR', 'STAFF'], ['HR', 'ADMIN_PIN'], ['MAIN', 'ADMIN_INBOX'], ['MAIN', 'AUDIT_LOG'], ['MAIN', 'SCHOOL_CONFIG']].forEach(function (x) {
      o[x[1]] = readObjects_(sheet_(x[0] === 'HR' ? getHrSpreadsheet_() : getMainSpreadsheet_(), x[1])).map(function (r) { var c = {}; for (var k in r) c[k] = r[k]; return c; }); });
    return JSON.stringify(o); }));
  let n = 1; const db = {}; { const s = state(); Object.keys(s).forEach(k => { db[k] = s[k].map(r => Object.assign({ __id: 'r' + n++ }, r)); }); }
  const apply = ops => ops.forEach(o => { if (o.op === 'insert') (db[o.sheet] = db[o.sheet] || []).push(Object.assign({ __id: 'r' + n++ }, o.row));
    else Object.assign(db[o.sheet].find(r => r.__id === o.id), o.patch); });
  const mins = m => String(m || '').replace(/\d+ นาที/, 'N นาที');
  const host = p => { const raw = {}; ROUTES.needs(['checkStaffPassword']).forEach(s => { raw[s] = JSON.parse(JSON.stringify(db[s] || [])); });
    const sink = []; try { const d = ROUTES.run('checkStaffPassword', p, raw, {}, {}, sink); apply(sink); if (d.message) d.message = mins(d.message); return { d, n: sink.length }; }
    catch (e) { return { d: { thrown: e.apiCode, m: mins(e.message) }, n: sink.length }; } };
  const gas = p => { G.g.__P = JSON.stringify(p); const d = JSON.parse(G.run(function () { _configCache = null;
    try { return JSON.stringify(handleCheckStaffPassword(JSON.parse(__P))); } catch (e) { return JSON.stringify({ thrown: e.apiCode, m: e.message }); } }));
    if (d.message) d.message = mins(d.message); if (d.m) d.m = mins(d.m); return d; };
  const norm = s => ['ADMIN_PIN', 'ADMIN_INBOX', 'AUDIT_LOG'].map(k => (s[k] || []).map(r => { const o = Object.assign({}, r); delete o.__id;
    if (Number(o.LockUntil) > 1e12) o.LockUntil = 'later'; if (o.InboxID) o.InboxID = 'x'; if (o.Date) o.Date = 'now'; if (o.Timestamp) o.Timestamp = 'now'; return o; }));
  const same = () => JSON.stringify(norm(state())) === JSON.stringify(norm(db));
  const step = (label, p) => { const g = gas(p), h = host(p); eq(label + ' — same reply', h.d, g); ok_('   ...same rows', same()); return h; };
  const first = step('right, first time', { staffId: 'STF-PW', password: 'Right123' });
  eq('🔴 ...and nothing was written (the everyday case takes no lock)', first.n, 0);
  for (let i = 1; i <= 5; i++) step('wrong #' + i, { staffId: 'STF-PW', password: 'g' + i });
  const lk = step('right while locked', { staffId: 'STF-PW', password: 'Right123' });
  eq('🔴 ...refused', lk.d.thrown, 'PW_LOCKED');
  const un0 = step('🔴 nobody chose one yet: the old default opens nothing', { staffId: 'STF-NEW', password: '1234' });
  eq('...it says so, and counts nothing', [un0.d, un0.n], [{ ok: false, unset: true }, 0]);
  const hs = step('a hashed password opens', { staffId: 'STF-HASH', password: 'Hashed123' });
  eq('...', hs.d, { ok: true });
  step('a hashed password, wrong', { staffId: 'STF-HASH', password: 'hashed123' });
  const tp = step('a temporary one opens, and asks for a new one', { staffId: 'STF-TEMP', password: 'Temp2345' });
  eq('...', tp.d, { ok: true, mustChange: true });
  step('unknown staff', { staffId: 'STF-NONE', password: 'x' });
  const past = Date.now() - 5000;
  db.ADMIN_PIN.find(r => r.StaffID === 'SLIP:STF-PW').LockUntil = String(past);        // Postgres hands text back
  G.g.__T = past; G.run(function () { var L = slipLockRow_(); updateRow_(L.sh, L.find('STF-PW')._row, { LockUntil: __T }); return ''; });
  const un = step('right after it ran out', { staffId: 'STF-PW', password: 'Right123' });
  eq('...opens', un.d, { ok: true });
  const pin = db.ADMIN_PIN.find(r => r.StaffID === 'STF-PW');
  eq('🔴 the same person\'s money PIN was never touched', [pin.PinHash, pin.Salt, Number(pin.Fails)], ['HASH', 'SALT', 2]);
  const d = ROUTES.PORTED.checkStaffPassword;
  eq('🔴 the route may write only the count and the lock', d.writes, { ADMIN_PIN: ['Fails', 'LockUntil'] });
}

console.log('\n' + (fail ? 'FAILED' : 'PASSED') + ' ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
