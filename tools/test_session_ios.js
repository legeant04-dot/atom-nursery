/**
 * tools/test_session_ios.js — nobody gets signed out mid-task, and a dropped request is not a crash.
 *   node tools/test_session_ios.js
 *
 * Two findings from the live report:
 *   NO_SESSION scattered across every action — the token expired 12 hours after sign-in no matter
 *   what you were doing, so a teacher who signed in at 07:00 was thrown out at 19:00.
 *   iOS failed 8% of calls against 0% on desktop, with "Load failed" — Safari's wording for a fetch
 *   that never completed, which is what iOS does to an in-flight request when the app is
 *   backgrounded. With calls taking nine seconds, glancing at another app was enough.
 *
 * The rule that must not bend: a WRITE is never sent twice.
 */
const fs = require('fs'), path = require('path'), vm = require('vm');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const wait = ms => new Promise(r => setTimeout(r, ms));
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function boot(reply) {
  const sent = [], listeners = {}, store = {};
  const mkStore = () => ({ getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }, key: i => Object.keys(store)[i], get length() { return Object.keys(store).length; } });
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval, Promise, JSON, Math, Date, Object, Array, String, Number, isFinite,
    Blob: function (a, b) { this.parts = a; this.type = b && b.type; },
    localStorage: mkStore(), sessionStorage: mkStore(),
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', connection: { effectiveType: '4g' }, sendBeacon: null, maxTouchPoints: 5 },
    performance: { getEntriesByType: () => [] },
    document: {
      addEventListener: (n, f) => { (listeners[n] = listeners[n] || []).push(f); },
      removeEventListener: (n, f) => { listeners[n] = (listeners[n] || []).filter(x => x !== f); },
      hidden: false, currentScript: null
    },
    __sent: sent, __store: store, __fire: n => (listeners[n] || []).slice().forEach(f => f({}))
  };
  ctx.window = ctx; ctx.matchMedia = () => ({ matches: false }); ctx.addEventListener = ctx.document.addEventListener;
  ctx.__urls = [];
  ctx.fetch = (url, init) => {
    const body = JSON.parse(init.body); sent.push(body); ctx.__urls.push(String(url));
    const out = reply(body, sent);
    if (out === 'NETFAIL') return Promise.reject(new TypeError('Load failed'));
    return Promise.resolve({ status: 200, text: () => Promise.resolve(JSON.stringify(out)) });
  };
  vm.createContext(ctx);
  vm.runInContext(R('webapp/api.js'), ctx);
  ctx.CONFIG.MODE = 'gas'; ctx.CONFIG.GAS_URL = 'https://example.test/exec';
  return ctx;
}
const listOf = a => ({ ok: true, data: [{ a: a }] });
const batchOf = b => ({ ok: true, data: (b.payload.calls || []).map(c => ({ ok: true, data: [{ a: c.action }] })) });
const anyReply = b => (b.action === 'batch' ? batchOf(b) : listOf(b.action));
const reached = (c, a) => c.__sent.reduce((n, b) =>
  n + (b.action === a ? 1 : (b.action === 'batch' ? (b.payload.calls || []).filter(x => x.action === a).length : 0)), 0);

(async () => {
  console.log('\n1) SERVER: a session in use is renewed, an abandoned one still dies');
  {
    const auth = R('src/Auth.gs');
    ok_('there is a renewal', /function renewSession_/.test(auth));
    /* HALF-LIFE OF THIS PERSON'S TTL, not of the 12-hour default. This used to read
     * `(SESSION_TTL_SEC * 1000) / 2` and that stopped being right the moment the TTL became
     * per-role: a parent's 30-day token measured against a 6-hour half-life is inside "past
     * halfway" from the first minute, so every single request would have reissued a token —
     * an HMAC and an identity lookup each time, for nothing. */
    /* 2026-11-14: ONCE A DAY, not past half-life. Every role is 90 days now (ผอ. 12/11), and the promise
     * is "open the app at least once every 90 days" — half-life would let a token used on day 30 die on
     * day 90. A day keeps the cost at one identity lookup per person per day. */
    ok_('it fires once the token is a day old (SESSION_RENEW_AFTER_MS_), not past half-life',
      /\(Date\.now\(\) - \(Number\(sess\.iat\) \|\| 0\)\) < SESSION_RENEW_AFTER_MS_\) return ''/.test(auth) &&
      /var SESSION_RENEW_AFTER_MS_ = 24 \* 3600 \* 1000;/.test(auth));
    ok_('an already-expired token is NOT renewed — that would be a way back in', /left <= 0/.test(auth));
    /* THE IDENTITY IS RE-DERIVED, NOT CARRIED FORWARD.
     *
     * This used to assert the opposite — `issueSession_(sess.uid, sess.role, sess.linkedId)` — and
     * that was the bug, not the rule. Renewal keeps happening for as long as somebody keeps using
     * the app, so a role frozen into the token at sign-in never changed again: an account MOVED to
     * a different record, or a role changed, never took effect for an active user. Not in twelve
     * hours — never. Found 09/09/26 when the school's admin corrected every LINE ID in the sheets
     * and still kept arriving on the record he had just moved off.
     *
     * The uid is still the only thing trusted from the old token; who that uid IS gets looked up
     * again. */
    ok_('the renewed token re-derives the identity from the uid (the PIN confirmation only follows an Admin)',
      /var who = resolveIdentity_\(sess\.uid\);/.test(auth) && /issueSession_\(sess\.uid, who\.role, who\.linkedId, undefined, \{ pa: who\.role === 'Admin' \? sess\.pa : 0, la: sess\.la \}\)/.test(auth));
    ok_('...and a uid that resolves to nobody is not renewed at all', /if \(!who\) return '';/.test(auth));

    // run it for real against a fake GAS runtime
    const L90 = 90 * 24 * 3600;
    const ctx = { Date, JSON, Number, String, SESSION_TTL_SEC: 43200, SESSION_RENEW_AFTER_MS_: 24 * 3600 * 1000,
      SESSION_TTL_BY_ROLE_: { Parent: L90, Teacher: L90, Admin: L90, Leader: L90, Observer: L90 },
      sessionSecret_: () => 'test-secret',
      ROLES: { PARENT: 'Parent' },
      // the lookup renewal now depends on — one staff row, so the identity comes back unchanged
      googleFindByUid_: uid => (uid === 'U' ? { kind: 'STAFF', row: { StaffID: 'STF-1', Role: 'Teacher' } } : null),
      Utilities: { base64EncodeWebSafe: s => 'B64(' + String(s).slice(0, 40) + ')', computeHmacSha256Signature: () => 'SIG' } };
    vm.createContext(ctx);
    const cut = src => { const i = auth.indexOf('function ' + src); let d = 0, j = auth.indexOf('{', i), e = j;
      for (let k = j; k < auth.length; k++) { if (auth[k] === '{') d++; else if (auth[k] === '}') { d--; if (!d) { e = k; break; } } } return auth.slice(i, e + 1); };
    vm.runInContext(cut('sessionTtlFor_') + '\n' + cut('issueSession_') + '\n' + cut('renewSession_') + '\n' + cut('resolveIdentity_'), ctx);
    const now = Date.now(), TTL = 43200 * 1000;
    const DAY = 24 * 3600 * 1000;
    eq('issued an hour ago: not renewed', ctx.renewSession_({ uid: 'U', iat: now - 3600000, exp: now + 89 * DAY }), '');
    ok_('issued two days ago: renewed', !!ctx.renewSession_({ uid: 'U', iat: now - 2 * DAY, exp: now + 88 * DAY }));
    ok_('nearly gone (1 min left): renewed', !!ctx.renewSession_({ uid: 'U', iat: now - 90 * DAY + 60000, exp: now + 60000 }));
    ok_('a token from before iat existed: renewed (treated as oldest)', !!ctx.renewSession_({ uid: 'U', exp: now + 60000 }));
    eq('already expired: refused', ctx.renewSession_({ uid: 'U', exp: now - 1000 }), '');
    eq('no session at all: refused', ctx.renewSession_(null), '');

    /* ---- HOW LONG A SESSION SURVIVES BEING LEFT ALONE (asked 2026-09-14) ---------------------
     * The tiering is the security decision, so it is pinned rather than left to whoever edits the
     * constant next: a parent sees their own children, an Admin sees every family and the money. */
    const D = 24 * 3600;
    /* 2026-11-14 — the school's decision of 12/11: every role 90 days. Admin is lengthened ONLY because
     * money no longer rides on the session alone: pinGate_ (Code.gs) asks a PIN every 12 hours. */
    eq('parent: 90 days', ctx.sessionTtlFor_('Parent'), 90 * D);
    eq('teacher: 90 days', ctx.sessionTtlFor_('Teacher'), 90 * D);
    eq('admin: 90 days (money is guarded by the PIN, not the session)', ctx.sessionTtlFor_('Admin'), 90 * D);
    eq('leader likewise', ctx.sessionTtlFor_('Leader'), 90 * D);
    eq('observer likewise', ctx.sessionTtlFor_('Observer'), 90 * D);
    ok_('...and the PIN gate exists, so the admin\'s long session does not mean unguarded money',
      /function pinGate_\(action, payload, sess\)/.test(R('src/Code.gs')) && /var PIN_CONFIRM_MS_ = 12 \* 3600 \* 1000;/.test(R('src/Code.gs')));
    /* A half-finished registration on a borrowed phone must not linger for a month — and `guest`
     * can do nothing but register, so there is no convenience being bought by lengthening it. */
    eq('guest keeps the short default', ctx.sessionTtlFor_('guest'), 43200);
    eq('an unknown role falls back to the default, never to the longest', ctx.sessionTtlFor_('Nonsense'), 43200);

    /* THE PROMISE, MEASURED: opened on day 30 and again on day 89 — still signed in. Half-life
     * renewal would have let the day-30 token run out on day 90. */
    ok_('parent who opened the app on day 30 (token a month old): renewed then',
      !!ctx.renewSession_({ uid: 'U', role: 'Parent', iat: now - 30 * D * 1000, exp: now + 60 * D * 1000 }));
    ok_('parent back on day 89 of a token: renewed',
      !!ctx.renewSession_({ uid: 'U', role: 'Parent', iat: now - 89 * D * 1000, exp: now + 1 * D * 1000 }));

    /* ISSUED-AT IS WHAT MAKES A REVOKE POSSIBLE. Without it there is no way to say "everything
     * minted before this instant is dead", and a 30-day session on a lost phone could not be
     * closed at all. Asserted on the JSON the token is built from. */
    ok_('the token carries iat', /iat: now/.test(auth));
    ok_('...and exp is measured from it, per role', /exp: now \+ sessionTtlFor_\(role\) \* 1000/.test(auth));
    ok_('issueSession_ accepts an explicit instant, so a revoke can keep its own device alive',
      /function issueSession_\(uid, role, linkedId, at, extra\)/.test(auth) && /var now = Number\(at\) \|\| Date\.now\(\);/.test(auth));

    const code = R('src/Code.gs');
    ok_('the renewed token rides back on a normal reply', /function withRenewal_/.test(code));
    // reply_ is jsonOut_ plus the action name — see tools/test_lost_reply.js
    ok_('...on single calls', /return reply_\(withRenewal_\(\{ ok: true, data: handler\(payload\) \}, sess\)\);/.test(code));
    ok_('...and on batches', /action === 'batch'[\s\S]{0,160}withRenewal_/.test(code));
    ok_('a failure to renew can never take the request down', /try \{ var t = renewSession_\(sess\); [\s\S]{0,80}catch \(e\) \{\}/.test(code));
  }

  console.log('\n2) CLIENT: it picks the renewed token up and uses it from then on');
  {
    let n = 0;
    const c = boot(b => { n++; const r = anyReply(b); if (n === 1) r.token = 'NEWTOKEN.SIG'; return r; });
    await c.api('classList', {});
    eq('the new token is stored on the device', c.__store['atom_session_token'], 'NEWTOKEN.SIG');
    await c.api('myLeaves', {});
    const last = c.__sent[c.__sent.length - 1];
    eq('...and sent with the next request', last.token, 'NEWTOKEN.SIG');
  }

  console.log('\n3) CLIENT: an expired session signs back in instead of ejecting the user');
  {
    let signedIn = false, tries = 0;
    const c = boot(b => {
      if (b.action === 'auth') { signedIn = true; return { ok: true, data: { role: 'teacher' } }; }
      if (b.action === 'myLeaves' || (b.action === 'batch')) {
        tries++;
        /* both hosts check the same token: NO_SESSION until signed in again, whichever one answers (30/11: myLeaves went fast,
         * the fast host's NO_SESSION forwards to Apps Script — a stub that refused only the first try let that pass unsigned) */
        if (!signedIn) return { ok: false, error: { code: 'NO_SESSION', message: 'เซสชันหมดอายุ' } };
      }
      return anyReply(b);
    });
    c.window.__atomReauth = async () => { await c.api('auth', {}); return true; };
    const got = await c.api('myLeaves', {});
    ok_('the call succeeds — the user never sees an error', Array.isArray(got));
    ok_('it signed in again behind the scenes', signedIn);
  }
  {
    // LINE cannot vouch for them either → the error must surface, not be swallowed
    const c = boot(b => ({ ok: false, error: { code: 'NO_SESSION', message: 'เซสชันหมดอายุ' } }));
    c.window.__atomReauth = async () => false;
    let err = null;
    await c.api('classList', {}).catch(e => { err = e; });
    ok_('a genuine sign-out is still reported', err && err.code === 'NO_SESSION');
  }
  {
    // this is the one that could take money twice if it were wrong
    let attempts = 0, signedIn = false;
    const c = boot(b => {
      if (b.action === 'auth') { signedIn = true; return { ok: true, data: { role: 'parent' } }; }
      if (b.action === 'payCombined') { attempts++; if (attempts === 1) return { ok: false, error: { code: 'NO_SESSION', message: 'x' } }; }
      return anyReply(b);
    });
    c.window.__atomReauth = async () => { await c.api('auth', {}); return true; };
    await c.api('payCombined', { amount: 100 });
    eq('the payment reached the server exactly ONCE after signing in', attempts, 2);
    ok_('...which is safe only because NO_SESSION is refused before the handler runs',
      // the property is that the gate refuses BEFORE the handler runs, not the exact list of things
      // it lets past — an all-public batch was added to that list in v368
      /if \(sessionRequired_\(\) && !publicAction_\(action\)[^)]*&& !sess\)[\s\S]{0,140}NO_SESSION/.test(R('src/Code.gs')));
  }
  {
    let auths = 0;
    const c = boot(b => {
      if (b.action === 'auth') { auths++; return { ok: true, data: { role: 'teacher' } }; }
      return { ok: false, error: { code: 'NO_SESSION', message: 'x' } };
    });
    c.window.__atomReauth = async () => { await c.api('auth', {}); return true; };
    await Promise.all([c.api('classList', {}).catch(() => {}), c.api('myLeaves', {}).catch(() => {}), c.api('notifications', {}).catch(() => {})]);
    eq('three failing screens share ONE sign-in, not three', auths, 1);
  }
  {
    const src = R('webapp/api.js');
    ok_('auth itself never tries to re-auth (that would loop forever)', /action === 'auth'\) throw e/.test(src));
    const app = R('webapp/app.js');
    ok_('the hook exists in the app', /window\.__atomReauth = async/.test(app));
    ok_('it goes through LINE rather than asking for a password', /liff\.getAccessToken\(\)/.test(app));
    ok_('an unregistered account is not treated as signed in', /u\.role !== 'guest'/.test(app));
    ok_('it can never throw into the caller', /window\.__atomReauth = async[\s\S]{0,700}catch \(e\) \{ return false; \}/.test(app));
  }

  console.log('\n4) iOS: a request the phone cancelled is retried, not shown as a crash');
  {
    let n = 0;
    const c = boot(b => { if (b.action === 'classList' || b.action === 'batch') { n++; if (n === 1) return 'NETFAIL'; } return anyReply(b); });
    const got = await c.api('classList', {});
    ok_('the screen still loads', Array.isArray(got));
    eq('it was retried once', n, 2);
  }
  {
    // backgrounded: retrying immediately just gets cancelled again, so wait to be back on screen
    let n = 0;
    const c = boot(b => { if (b.action === 'classList') { n++; if (n === 1) return 'NETFAIL'; } return anyReply(b); });
    c.document.hidden = true;
    const p = c.api('classList', {});
    await wait(120);
    eq('nothing is retried while the app is in the background', n, 1);
    c.document.hidden = false; c.__fire('visibilitychange');
    const got = await p;
    ok_('and it completes when the user comes back', Array.isArray(got));
    eq('...on the second attempt', n, 2);
  }
  {
    /* ...and the same on the FAST host (23/11, preparing the move-night build). A read the phone
     * cancelled there fell straight through to Apps Script while still off screen — a second request
     * for iOS to cancel, and a host that was never down skipped. It waits, then asks the host again. */
    const FAST = 'https://atom-fast-prod-120486339414.asia-southeast1.run.app';
    let n = 0;
    const c = boot(b => { if (b.action === 'classList') { n++; if (n === 1) return 'NETFAIL'; } return anyReply(b); });
    c.CONFIG.FAST_URL = FAST;
    c.document.hidden = true;
    const p = c.api('classList', {});
    await wait(120);
    eq('fast host: nothing is retried while the app is in the background', n, 1);
    c.document.hidden = false; c.__fire('visibilitychange');
    const got = await p;
    ok_('fast host: it completes when the user comes back', Array.isArray(got));
    eq('fast host: ...and asks the fast host again, not Apps Script', c.__urls.slice(-1)[0].indexOf(FAST) === 0, true);
  }
  {
    // a write must NOT be repeated: it may already have been applied before the connection dropped
    let n = 0;
    const c = boot(b => { if (b.action === 'payCombined') { n++; return 'NETFAIL'; } return anyReply(b); });
    let err = null;
    await c.api('payCombined', { amount: 100 }).catch(e => { err = e; });
    eq('the payment was sent once and not repeated', n, 1);
    ok_('and the failure is reported', !!err);
    ok_('with something a parent can act on, not "Load failed"',
      err && /อินเทอร์เน็ต/.test(err.message) && !/Load failed/.test(err.message));
    eq('...tagged so it can be counted separately from a server error', err && err.code, 'OFFLINE');
  }
  {
    const src = R('webapp/api.js');
    ok_('the wait for the foreground cannot hang forever', /removeEventListener\('visibilitychange', on\); r\(\); \}, 30000\)/.test(src));
    // v247: the rule moved into one canRepeat, used by all three retry paths — a batch is still
    // only repeatable when EVERY call in it is
    ok_('a batch is only retried if EVERY call in it is safe to repeat',
      /catch \(netErr\)[\s\S]{0,200}if \(canRepeat\(body\) && attempt < 2\)/.test(src)
      && /a === 'batch'\s*\n\s*\? \(\(\(body\.payload \|\| \{\}\)\.calls\) \|\| \[\]\)\.every\(c => ok\(c\.action\)\)/.test(src));
  }

  console.log('\n' + (fail ? 'FAILED ' + fail + ' / ' : 'ALL PASS ') + (pass + fail) + ' checks');
  process.exit(fail ? 1 : 0);
})();
