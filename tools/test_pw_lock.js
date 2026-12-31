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
ok_('a wrong password never flashes "✓ สำเร็จ" (the overlay treats the check as a question)', /_ASKS = \{ checkStaffPassword: 1 \};/.test(app) && /_isMut\(action\) && !_ASKS\[action\]/.test(app));
ok_('a double tap is not two wrong answers', /T_slipUnlock=async\(btn\)[\s\S]{0,120}btn\.disabled\) return/.test(app));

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
  step('no password set yet → 1234', { staffId: 'STF-NEW', password: '1234' });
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
