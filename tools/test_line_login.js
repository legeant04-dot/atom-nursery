/**
 * tools/test_line_login.js — signing in with LINE, without looking like it failed.
 *   node tools/test_line_login.js
 *
 * REPORTED 2026-08-27, on both iOS and Android: tapping "เข้าสู่ระบบด้วย LINE" spins, throws the
 * parent back to the login screen, and has to be done at least twice before it works.
 *
 * Nothing was actually broken. This is what they were watching:
 *
 *   1. the shell paints the login card instantly (static HTML, for LCP)
 *   2. the LIFF SDK is fetched, then liff.init() — two network waits
 *   3. not signed in yet → fallback() → loginScreen() … THE SAME CARD, REDRAWN.
 *      To a parent, the app just bounced them back to the start.
 *   4. they tap → full-page redirect to LINE → back to our URL → the page reloads FROM SCRATCH, so
 *      the card paints again, the SDK is fetched again, and only then does api('auth') run — one
 *      more Apps Script round trip with the login card still on screen.
 *
 * The redirect is how OAuth works and cannot be removed. Never showing the login card during it can.
 *
 * AND TWO REAL BUGS, each of which cost a wasted tap:
 *   · `if (window.liff) { liff.login(); return; }` — the SDK being PRESENT is not the same as being
 *     initialised, and liff.login() before init THROWS. The tap did nothing, so they tapped again.
 *   · init ran in two places, so a tap during boot did the whole handshake a second time.
 *
 * This file drives the REAL code out of app.js against a stub SDK and watches the sequence, rather
 * than reading the source and hoping.
 */
const fs = require('fs'), path = require('path'), vm = require('vm');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const src = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const css = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'styles.css'), 'utf8').replace(/\r\n/g, '\n');
const R_ = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const auth = R_('src/Auth.gs'), code = R_('src/Code.gs'), apijs = R_('webapp/api.js');
/* Code with the comments taken out. Three assertions in this file have now been wrong because the
 * note EXPLAINING a fix quotes the very expression it replaced — so "does this appear once?" and
 * "does the guard come first?" both read prose as if it were code. */
/* `accept="image/*"` opens a block comment that never closes, so stripping naively swallows the
 * next sixteen thousand characters of REAL code — every assertion over that span would then be
 * asking about text that is not there. Neutralise the attribute before stripping. */
const noComments = s => s.replace(/image\/\*/g, 'image_ANY')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
const srcCode = noComments(src);

/** the real LIFF block from app.js, run against a LINE that we control */
function boot(over) {
  over = over || {};
  const code = src.slice(src.indexOf('let _liffReady = null;'), src.indexOf('window.PROVIDER ='));
  const log = [], sess = {}, loc = Object.assign({}, over.localStorage);
  if (over.state) sess.atom_line_state = over.state;
  const liff = { _init: false, _in: !!over.signedIn, _loginCalls: 0, _initCalls: 0,
    init() { liff._initCalls++; log.push('init'); return Promise.resolve().then(() => { liff._init = true; }); },
    // exactly like the real SDK: both of these throw before init
    isLoggedIn() { if (!liff._init) throw new Error('LIFF init has not been finished yet'); return liff._in; },
    login() { if (!liff._init) throw new Error('LIFF init has not been finished yet'); liff._loginCalls++; log.push('redirect-to-LINE'); },
    getProfile() { log.push('getProfile'); return Promise.resolve({ userId: 'U1', displayName: 'father' }); },
    getAccessToken() { return 'tok'; } };
  /* The browser bits the block now uses: a timer it can cancel, the page-visibility events it
   * listens on to notice a hand-off to LINE that never came back, and a location it can send the
   * parent to LINE with. Held here so a test can fire them (see "the hand-off never comes back"). */
  const listeners = {};
  const doc = { visibilityState: 'visible',
    // the sign-in screens now also hold a container for Google's own button; this stub has no DOM,
    // so there is nothing to paint into — which is exactly what an empty list means
    querySelectorAll: () => [], getElementById: () => null,
    createElement: () => ({ style: {}, dataset: {} }), head: { appendChild: () => {} },
    addEventListener: (k, fn) => { (listeners[k] = listeners[k] || []).push(fn); },
    removeEventListener: (k, fn) => { listeners[k] = (listeners[k] || []).filter(f => f !== fn); } };
  const fire = k => (listeners[k] || []).slice().forEach(fn => fn());
  const ctx = {
    CONFIG: { MODE: 'gas', LIFF_ID: 'x' }, liff, console, setTimeout, clearTimeout,
    document: doc, navigator: { userAgent: over.userAgent || 'Mozilla/5.0 (iPhone) Safari' },
    location: { set href(v) { log.push('goto:' + v); }, get href() { return 'https://s.io/app/'; },
      origin: 'https://s.io', pathname: over.pathname || '/app/', search: over.search || '' },
    history: { replaceState: (a, b, url) => log.push('replaceState:' + url) },
    URLSearchParams, t: k => k,
    loadLiff: over.sdkFails ? () => { log.push('loadSDK'); return Promise.reject(new Error('offline')); }
                            : () => { log.push('loadSDK'); return Promise.resolve(liff); },
    sessionStorage: { getItem: k => (k in sess ? sess[k] : null), setItem: (k, v) => { sess[k] = v; }, removeItem: k => { delete sess[k]; } },
    localStorage: { getItem: k => (k in loc ? loc[k] : null), setItem: (k, v) => { loc[k] = v; }, removeItem: k => { delete loc[k]; } },
    EN: () => false, esc: s => s, toast: m => log.push('toast:' + m),
    // ชุดไอคอนของแอป (2026-10-28) — ชุดนี้ไม่ได้ตรวจเรื่องไอคอน แต่หน้าจอที่มันรันเรียกใช้
    ic: () => '', svgIcon: () => '',
    setHeader: () => {}, nav: {},
    app: { set innerHTML(v) { log.push('screen:' + (/กำลังเข้าสู่ระบบ/.test(v) ? 'SIGNING_IN'
      : /ยังเข้าสู่ระบบไม่สำเร็จ/.test(v) ? 'STUCK' : 'other')); } },
    // authFails may be a CODE, so a refusal about the token can be told from any other refusal
    api: over.authFails ? a => { log.push('api:' + a);
                                 const e = new Error(typeof over.authFails === 'string' ? over.authFails : 'NO_SESSION');
                                 if (typeof over.authFails === 'string') e.code = over.authFails;
                                 return Promise.reject(e); }
                        : a => { log.push('api:' + a); return Promise.resolve({ role: over.role || 'Parent', linkedId: 'PAR-1', displayName: 'father' }); },
    LOGIN_REAL: () => log.push('LOGIN_REAL'), applyLangNow: () => {}, accountStage: () => log.push('accountStage'),
    loginScreen: () => log.push('screen:LOGIN_CARD'), PROVIDER: () => {},
    USER: null, AUTH_RENDER: null, PENDING_LINE_UID: null, PENDING_PROVIDER: null,
    // pageshow is listened for on window, visibilitychange on document — same registry either way
    addEventListener: doc.addEventListener, removeEventListener: doc.removeEventListener,
    window: {} };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(code, ctx);
  return { ctx, log, liff, sess, doc, fire };
}
const settle = () => new Promise(r => setTimeout(r, 60));
const THAI_LINE_FAIL = /เชื่อมต่อ LINE ไม่สำเร็จ/;

(async () => {
  console.log('\n1) one tap, one handshake, one redirect');
  {
    const b = boot();
    b.ctx.LIFF_LOGIN();
    b.ctx.LIFF_LOGIN();                    // the impatient second tap, while the first is working
    await settle();
    eq('the sequence', b.log, ['screen:SIGNING_IN', 'loadSDK', 'init', 'redirect-to-LINE']);
    /* THE TAP IS ACKNOWLEDGED BEFORE ANY NETWORK. Previously the first thing that happened was a
     * 32 KB SDK fetch with nothing on screen changing, which is why it read as "my tap did nothing". */
    eq('the screen changes first, not after the network', b.log[0], 'screen:SIGNING_IN');
    eq('the login card is never shown', b.log.filter(x => x === 'screen:LOGIN_CARD'), []);
    eq('init happens once, not once per tap', b.liff._initCalls, 1);
    eq('...and so does the redirect', b.liff._loginCalls, 1);
    eq('the return trip is flagged, so the reload knows not to show the card', b.sess.atom_liff_pending, '1');
  }
  {
    // liff.login() before init THROWS — this is the bug that cost the second tap
    const b = boot();
    let threw = null;
    try { b.liff.login(); } catch (e) { threw = e.message; }
    ok_('the stub reproduces the real SDK rule', /init has not been finished/.test(threw || ''));
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('...and the real code never trips it', b.log.indexOf('redirect-to-LINE') > b.log.indexOf('init'));
  }

  console.log('\n2) coming back from LINE — straight through, no card');
  {
    const b = boot({ signedIn: true });
    b.ctx.LIFF_LOGIN(); await settle();
    eq('no second redirect when LINE already knows them', b.liff._loginCalls, 0);
    eq('the sequence', b.log, ['screen:SIGNING_IN', 'loadSDK', 'init', 'getProfile', 'api:auth', 'LOGIN_REAL']);
    eq('the flag is cleared once they are in', b.sess.atom_liff_pending, undefined);
  }

  console.log('\n3) a returning parent never sees the login card at boot');
  {
    /* Two cases where an attempt is known to be under way: back from the redirect (the flag), and a
     * device that has signed in here before (atom_last_uid) — which is every returning parent. */
    /* sessionStorage, not localStorage: it has to survive the redirect to LINE and back, and it has
     * to DIE with the tab — a flag left behind would put the next cold start on a sign-in screen
     * that nobody asked for. (Behaviour of setting and clearing it is covered in 1, 2 and 4; these
     * are the two facts about it that no sequence can show.) */
    ok_('the flag lives in sessionStorage', /sessionStorage\.setItem\(LIFF_PENDING/.test(src));
    ok_('...and is removed, not just overwritten', /sessionStorage\.removeItem\(LIFF_PENDING\)/.test(src));
    ok_('...and a storage failure cannot break sign-in', /catch \(e\) \{ return false; \}/.test(src.slice(src.indexOf('const liffPending'), src.indexOf('const liffPending') + 200)));
    // the boot path runs before app.js is loadable in isolation, so it is asserted on the source
    const bootSrc = src.slice(src.indexOf('function boot(){ ensureTranslateObserver();'), src.indexOf('// ================= REGISTRATION'));
    /* ═══ 2026-10-28 — สองการรอที่เคยหน้าตาเหมือนกัน แต่คนละเรื่อง (ผอ. ถามว่าใช้ skeleton แทนดีไหม)
     *
     * liffPending = เพิ่งถูกส่งไป LINE แล้วกลับมา · 🔴 ขั้นนี้คือขั้นที่พังได้จริงบน iPhone บางเครื่อง
     *   (hand-off ไม่เคยกลับมา — ดู liffWatchStart) จึงต้องมี **ชื่อขั้นตอน** อยู่บนจอ
     *   โครงร่างที่กะพริบตลอดกาลโดยไม่มีคำอธิบาย แย่กว่าของเดิม
     * _known      = คนเดิมที่ token หมดอายุ · สิ่งที่เขารอคือหน้าหลักของตัวเอง → โครงร่างถูกต้อง
     *
     * ที่ตรึงไว้คือ **ทั้งสองทางยังถูกตอบสนอง** และ **ทางที่พังได้ยังมีชื่อขั้นตอน** */
    ok_('การกลับมาจากการส่งต่อไป LINE ยังบอกชื่อขั้นตอน (ขั้นที่พังได้)',
      /if \(liffPending\(\)\) signingInScreen\(\);/.test(bootSrc));
    ok_('🔴 ...และคนเดิมที่เคยเข้าแล้ว เห็นโครงร่างของหน้าจอตัวเอง',
      /else if \(_known\) resumingScreen\(\);/.test(bootSrc));
    ok_('...ซึ่งยังบอกขั้นตอนไว้เป็นบรรทัดบาง ๆ เผื่อช้าผิดปกติ',
      /function resumingScreen\(\)/.test(src) && /class="bootmsg"/.test(src) && /skel\('stats',2\)/.test(src));
    ok_('...and a first-time visitor still gets the card immediately',
      /let _known = false; try \{ _known = !!localStorage\.getItem\('atom_last_uid'\); \}/.test(bootSrc));
    ok_('boot and the button share ONE init', /liffReady\(\)\.then/.test(bootSrc) && /function liffReady\(\)/.test(src));
    ok_('...and ONE auth routine', /return liffAuth\(\)\.catch/.test(bootSrc) && /function liffAuth\(\)/.test(src));
  }

  console.log('\n4) when it fails, it fails onto a screen they can use');
  {
    const b = boot({ sdkFails: true });
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('LINE unreachable, told plainly', b.log.some(x => THAI_LINE_FAIL.test(x)));
    eq('...and not left spinning for ever', b.log[b.log.length - 1], 'screen:LOGIN_CARD');
    eq('...with the return flag cleared', b.sess.atom_liff_pending, undefined);
  }
  {
    /* A refusal from OUR server must not say "check your connection" — it sends a parent to hunt for
     * better wifi when the problem is at our end and trying again will not help. */
    const b = boot({ signedIn: true, authFails: true });
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('a server refusal reports itself, not the network', b.log.some(x => /NO_SESSION/.test(x)));
    ok_('...and does NOT blame LINE', !b.log.some(x => THAI_LINE_FAIL.test(x)));
    eq('...and still lands somewhere usable', b.log[b.log.length - 1], 'screen:LOGIN_CARD');
  }
  {
    // an unregistered LINE account goes to onboarding, exactly as before
    const b = boot({ signedIn: true, role: 'guest' });
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('a guest is sent to registration', b.log.indexOf('accountStage') > 0);
    ok_('...and not logged in as anybody', b.log.indexOf('LOGIN_REAL') < 0);
  }

  console.log('\n5) the waiting screen itself');
  {
    ok_('it says what is happening, in Thai', /กำลังเข้าสู่ระบบด้วย LINE/.test(src));
    ok_('...and warns that the first time is slower', /ครั้งแรกอาจใช้เวลาสักครู่/.test(src));
    ok_('there is a spinner to look at', /<div class="authspin"/.test(src));
    ok_('...and it exists in the stylesheet', /\.authspin\{/.test(css));
    ok_('...reusing the one spin animation the app already has',
      /animation:busySpin/.test(css.slice(css.indexOf('.authspin{'), css.indexOf('.authspin{') + 300)));
  }

  /* ---------------------------------------------------------------------------------------------
   * 6) THE HAND-OFF TO LINE THAT NEVER COMES BACK.
   *
   * A parent could not get in on 08/09/26; the recording shows it twice. liff.login() navigates to
   * access.line.me — which iOS treats as a LINE universal link and hands to the app instead of
   * loading. LINE opened on its Wallet tab, no consent screen, no redirect back. Returning to Safari
   * left our spinner on screen for ever, with nothing on it to press: the overlay that stops a
   * double tap became the dead end.
   *
   * On the SUCCESSFUL path the browser navigates back to our URL and the page reloads from scratch,
   * so none of this code is alive to run. Being here at all means the hand-off did not complete.
   * ------------------------------------------------------------------------------------------- */
  console.log('\n6) when LINE opens and never comes back (iPhone)');
  {
    const b = boot();
    b.ctx.LIFF_LOGIN(); await settle();
    eq('we left for LINE', b.log[b.log.length - 1], 'redirect-to-LINE');
    // the parent comes back to Safari, still not signed in
    b.fire('visibilitychange');
    await new Promise(r => setTimeout(r, 1100));
    ok_('the spinner is not what they are left with', b.log.indexOf('screen:STUCK') > 0);
    eq('...and the return flag is cleared, so a reload shows the card', b.sess.atom_liff_pending, undefined);
    // ...and it is a screen they can act on
    ok_('it offers the LINE app, which has no OAuth hop to lose', /เปิดในแอป LINE/.test(src));
    ok_('...and says why, rather than blaming them', /ไม่กลับมาที่หน้านี้/.test(src));
    ok_('...and still lets them retry in the browser', /ลองอีกครั้งในเบราว์เซอร์นี้/.test(src));
  }
  {
    // a sign-in that DID land while we were away is a sign-in, not a failure
    const b = boot();
    b.ctx.LIFF_LOGIN(); await settle();
    b.liff._in = true;                       // LINE authorised without a page reload
    b.fire('visibilitychange');
    await new Promise(r => setTimeout(r, 1100));
    ok_('it re-asks LINE before giving up', b.log.indexOf('api:auth') > 0);
    eq('...and signs them in', b.log[b.log.length - 1], 'LOGIN_REAL');
    eq('...without ever showing the stuck screen', b.log.filter(x => x === 'screen:STUCK'), []);
  }
  {
    const b = boot();
    b.ctx.OPEN_IN_LINE();
    eq('the escape hatch opens THIS app inside LINE', b.log[0], 'goto:https://liff.line.me/x');
  }
  {
    // becoming visible when nothing is in flight must not manufacture a failure
    const b = boot();
    b.fire('visibilitychange');
    await new Promise(r => setTimeout(r, 1100));
    eq('an idle tab is left alone', b.log, []);
  }
  {
    /* 🔴 ยังเป็นทางที่สองเหมือนเดิม แต่อยู่หลังลิงก์ "เข้าไม่ได้?" (โครง C2 · ผอ. 2026-10-23)
     * ของเดิมวางไว้ข้างปุ่ม LINE ทำให้หน้าเข้าสู่ระบบเสนอทางเข้า 4 ทางพร้อมกัน
     * ทั้งที่ 2 ใน 4 มีไว้ให้คนที่ติดปัญหาแล้วเท่านั้น · ฟังก์ชันไม่ได้หาย ที่อยู่เปลี่ยน */
    ok_('the login screen still offers the LINE app as a second route', /เปิดผ่านแอป LINE/.test(src));
    /* ...but not inside LINE's own browser, where it would reload the same page. LINE's in-app
     * WebView puts " Line/" in the user agent. */
    ok_('...only outside LINE', /!inLineApp\(\)\?/.test(src));
    ok_('...detected from the user agent LINE actually sends', /\\bLine\\\//.test(src));
  }

  /* ---------------------------------------------------------------------------------------------
   * 7) THE THIRD ROUTE — signing in to LINE inside the browser.
   *
   * LINE's own answer to the hand-off that never returns is disable_auto_login=true on the
   * authorization URL, which keeps the whole login in the browser. It cannot be reached through the
   * SDK (liff.login() builds its own URL and takes only redirectUri), so this builds the URL and the
   * SERVER finishes it — the code→token exchange needs the channel secret, which never goes near a
   * phone. Deliberately a fallback: with auto login off the parent has to sign in to LINE itself.
   * ------------------------------------------------------------------------------------------- */
  console.log('\n7) signing in to LINE in the browser (the disable_auto_login route)');
  {
    const b = boot();
    b.ctx.LINE_BROWSER_LOGIN();
    const url = (b.log.find(x => x.indexOf('goto:https://access.line.me') === 0) || '').slice(5);
    ok_('it goes to the authorization endpoint itself', /^https:\/\/access\.line\.me\/oauth2\/v2\.1\/authorize\?/.test(url));
    ok_('...asking for a code', /[?&]response_type=code(&|$)/.test(url));
    ok_('...as the LINE Login channel, which is the LIFF id before the dash', /[?&]client_id=x(&|$)/.test(url));
    /* THE POINT OF THE WHOLE EXERCISE. Without it iOS hands access.line.me to the LINE app, which
     * is where the parent was lost on 08/09. */
    ok_('...with auto login switched OFF', /[?&]disable_auto_login=true(&|$)/.test(url));
    ok_('...and a scope that yields a profile', /[?&]scope=profile(%20|\+)openid(&|$)/.test(url));
    // the callback URL is matched character for character against the console's list
    ok_('the redirect carries no query or hash of its own', /[?&]redirect_uri=https%3A%2F%2Fs\.io%2Fapp%2F(&|$)/.test(url));
    ok_('a state is generated', /[?&]state=atom/.test(url));
    ok_('...and kept, or the callback cannot be recognised as ours', /^atom/.test(b.sess.atom_line_state || ''));
    eq('the parent is not left looking at the login card', b.log[0], 'screen:SIGNING_IN');
    eq('...and the LIFF return flag is cleared — this route does not come back through LIFF', b.sess.atom_liff_pending, undefined);
  }
  {
    /* "400 Bad Request — Invalid redirect_uri value", on the first live try (08/09).
     *
     * The redirect was built from location.origin + location.pathname — where the parent HAPPENS TO
     * BE STANDING — and the same page is served at two addresses:
     *     /atom-nursery/            the link, the LIFF endpoint, and the registered callback
     *     /atom-nursery/index.html  manifest start_url, so EVERY installed home-screen app
     * Anyone who opened the app from the icon they were told to add sent the second one and LINE
     * refused it. There is exactly one registered callback, so exactly one string may be sent.
     */
    const b = boot({ pathname: '/app/index.html' });
    b.ctx.LINE_BROWSER_LOGIN();
    const url = (b.log.find(x => x.indexOf('goto:https://access.line.me') === 0) || '').slice(5);
    ok_('the installed app sends the SAME callback as the link', /[?&]redirect_uri=https%3A%2F%2Fs\.io%2Fapp%2F(&|$)/.test(url));
    ok_('...with index.html dropped, not appended', url.indexOf('index.html') < 0);
    const c = boot({ pathname: '/app/index.htm' });
    c.ctx.LINE_BROWSER_LOGIN();
    ok_('...and the short spelling too', (c.log.find(x => x.indexOf('goto:') === 0) || '').indexOf('index.htm') < 0);
    // a path that is not an index page is left alone — this trims one filename, it does not guess
    const d = boot({ pathname: '/app/other/' });
    d.ctx.LINE_BROWSER_LOGIN();
    ok_('a different path is not rewritten', /redirect_uri=https%3A%2F%2Fs\.io%2Fapp%2Fother%2F(&|$)/.test((d.log.find(x => x.indexOf('goto:') === 0) || '')));
  }
  {
    // coming back with OUR code — recognised by the state we saved
    const b = boot({ search: '?code=THECODE&state=atomABC', state: 'atomABC' });
    eq('the callback is recognised', b.ctx.lineCallbackCode(), 'THECODE');
    eq('...and the state is spent, so a reload cannot replay it', b.sess.atom_line_state, undefined);
    b.ctx.lineFinishBrowserLogin('THECODE');
    await settle();
    ok_('the code is exchanged on the server, not in the browser', b.log.indexOf('api:lineExchange') >= 0);
    ok_('the query is stripped BEFORE the exchange, so a reload cannot spend the code twice',
      b.log.indexOf('replaceState:https://s.io/app/') >= 0 &&
      b.log.indexOf('replaceState:https://s.io/app/') < b.log.indexOf('api:lineExchange'));
    eq('and they end up signed in', b.log[b.log.length - 1], 'LOGIN_REAL');
  }
  {
    /* LIFF comes back to this same URL with a code of its own. Treating that as ours would burn it
     * and break the route that works for nearly everyone. */
    const b = boot({ search: '?code=LIFFCODE&state=someoneelse', state: 'atomABC' });
    eq('a code that is not ours is left alone', b.ctx.lineCallbackCode(), null);
    eq('...with our state untouched', b.sess.atom_line_state, 'atomABC');
    const c = boot({ search: '?code=LIFFCODE&state=s2' });   // nothing of ours saved at all
    eq('...and so is a callback we never started', c.ctx.lineCallbackCode(), null);
    eq('an ordinary visit is not a callback', boot({ search: '' }).ctx.lineCallbackCode(), null);
  }
  {
    const b = boot({ search: '?code=THECODE&state=atomABC', state: 'atomABC', authFails: true });
    b.ctx.lineFinishBrowserLogin('THECODE');
    await settle();
    ok_('a refused exchange lands on a screen with a way forward', b.log.indexOf('screen:STUCK') > 0);
  }
  {
    // the boot wiring itself — asserted on source, like the rest of the boot path above
    const bootSrc = src.slice(src.indexOf('function boot(){ ensureTranslateObserver();'), src.indexOf('// ================= REGISTRATION'));
    // plain text, not a regex: every character here is punctuation a regex would have to escape
    ok_('boot checks OUR callback first', bootSrc.indexOf('const _webCode = lineCallbackCode();') >= 0);
    ok_('...and returns, so liff.init is never handed a code that is not its own',
      bootSrc.indexOf('if (_webCode) { lineFinishBrowserLogin(_webCode); return; }') >= 0);
    ok_('...before the LIFF path it would otherwise take', bootSrc.indexOf('_webCode') < bootSrc.indexOf('liffReady()'));
  }
  {
    ok_('the button is hidden until the server says it is configured', /id="lineWebBtn"[^>]*\$\{lineWebReady\(\)\?'':'hidden'\}/.test(src));
    ok_('...which is one question, asked once', /function lineWebReady/.test(src) && /api\('lineLoginReady'/.test(src));
    ok_('the QR code is named, because nobody remembers their LINE password', /สแกน QR/.test(src));
    ok_('the exchange is server-side, where the channel secret lives', /handleLineExchange/.test(auth) && /client_secret: c\.secret/.test(auth));
    /* The secret never leaves the server. Asserted on what actually crosses the wire, not on the
     * absence of the word — the admin settings screen names the KEY on purpose, to tell whoever is
     * setting it up which row to add. */
    ok_('the readiness answer is a yes/no, never the secret itself',
      /return \{ ready: !!c\.secret, channelId: c\.id \};/.test(auth));
    ok_('...and the phone sends only the code, the callback and a public channel id',
      /api\('lineExchange', \{ code, redirectUri, clientId: lineChannelId\(\) \}\)/.test(src));
    ok_('...so no secret is ever read on the client', !/getConfig[\s\S]{0,40}Secret/.test(src));
    ok_('an unconfigured school gets told what to set, not a blank failure', /LINE_LOGIN_NOT_CONFIGURED/.test(auth));
    ok_('the sign-in routes are reachable before there is a session', /lineLoginReady' \|\| a === 'lineExchange'/.test(code));
    /* An authorization code can only be spent once, so the reply must never be re-sent — the name
     * starts with no mutating verb, which would have made it retry-safe. */
    ok_('a lost reply is not retried with a burned code', /lineExchange: 1/.test(code) && /lineExchange: 1/.test(apijs));
  }
  {
    /* THE ADMIN CAN SEE WHETHER IT IS SET UP. Two things have to be right and neither is visible
     * from inside the app; until this screen existed the only way to find out was to wait for a
     * parent to fail to sign in and watch whether the button appeared. */
    ok_('the settings screen reports it', /A_lineWebStatus/.test(src) && /id="lineWebCfg"/.test(src));
    ok_('...saying plainly whether the secret is set', /ยังไม่ได้ตั้งค่า/.test(src) && /ตั้งค่าแล้ว/.test(src));
    /* The callback URL is the half the server cannot check — it lives in the LINE console. Printing
     * the exact string the app will send is what makes a mismatch (which reads as
     * "invalid_request", from neither end) something a person can spot. */
    ok_('...and prints the exact callback URL the app will send', /A_lineWebStatus[\s\S]{0,1600}location\.origin \+ location\.pathname/.test(src));
    /* THE SAME FUNCTION, not a second copy of the rule. The whole value of printing it is that the
     * admin compares it with the console character for character — and a screen that computes the
     * string its own way can print one that is right while the app sends one that is wrong. It did.  */
    ok_('...from the very function the sign-in uses', /const cb = lineRedirectUri\(\);/.test(src));
    eq('...and the rule itself exists exactly once', (srcCode.match(/location\.origin \+ location\.pathname/g) || []).length, 1);
    ok_('...and names the row to add when it is missing', /LineLoginChannelSecret/.test(src));
    ok_('...warning which channel it belongs to', /Messaging API/.test(src));
  }

  /* ---------------------------------------------------------------------------------------------
   * 8) A LINE SESSION THAT LINE ITSELF NO LONGER HONOURS.
   *
   * liff.isLoggedIn() answers from what the SDK stored; the access token behind it expires on LINE's
   * clock. When they disagree, the app is certain the parent is signed in and the server refuses
   * every token it is handed — `auth 2% INVALID_TOKENx7` in the 03–08/09 report.
   *
   * Nothing could get out of it: tapping again, reloading and reauth() all reuse the same stored
   * token. Tap → bounced to the login card → tap → bounced, for ever, with a green LINE button that
   * looks like it should work.
   * ------------------------------------------------------------------------------------------- */
  console.log('\n8) a stale LINE token no amount of tapping can clear');
  {
    const b = boot({ signedIn: true, authFails: 'INVALID_TOKEN' });
    b.liff.logout = () => b.log.push('logout');
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('the refusal is recognised as a dead LINE session', b.log.indexOf('logout') > 0);
    ok_('...the stored session is thrown away', b.log.indexOf('logout') < b.log.lastIndexOf('redirect-to-LINE'));
    ok_('...and a NEW one is asked for', b.log.lastIndexOf('redirect-to-LINE') > b.log.indexOf('api:auth'));
    eq('...the parent is never shown the button that would do this again', b.log.filter(x => x === 'screen:LOGIN_CARD'), []);
    /* The flag has to survive the redirect: liff.login() reloads the page, so a plain variable would
     * be false again by the time the answer comes back, and a token LINE keeps refusing would loop
     * for ever instead of being reported. */
    eq('...and it is remembered across the reload', b.sess.atom_liff_fresh, '1');
  }
  {
    // second time round: a FRESH token refused too is not a token problem, so say so and stop
    const b = boot({ signedIn: true, authFails: 'INVALID_TOKEN' });
    b.sess.atom_liff_fresh = '1';
    b.liff.logout = () => b.log.push('logout');
    b.ctx.LIFF_LOGIN(); await settle();
    eq('a fresh token refused again does NOT loop', b.log.filter(x => x === 'logout'), []);
    ok_('...and it lands somewhere with a message', b.log.some(x => x.indexOf('toast:') === 0));
  }
  {
    // an ordinary failure must not throw the LINE session away
    const b = boot({ signedIn: true, authFails: true });
    b.liff.logout = () => b.log.push('logout');
    b.ctx.LIFF_LOGIN(); await settle();
    eq('a server refusal that is NOT about the token leaves the session alone', b.log.filter(x => x === 'logout'), []);
    eq('...and reports it', b.log.filter(x => x.indexOf('toast:') === 0).length > 0, true);
  }
  {
    const b = boot({ signedIn: true });
    b.ctx.LIFF_LOGIN(); await settle();
    eq('a sign-in that works clears the retry flag', b.sess.atom_liff_fresh, undefined);
    eq('...and signs them in', b.log[b.log.length - 1], 'LOGIN_REAL');
  }
  {
    /* "Cannot read properties of null (reading 'role')" appeared twice on live in the same window.
     * GO() read SCREENS[USER.role] with no guard, and USER is null in the gap between signed-out and
     * signed-in — which the back button can still navigate into. */
    ok_('GO() refuses to navigate with nobody signed in', /if\(!USER\)\{ if\(typeof AUTH_RENDER==='function'\) AUTH_RENDER\(\); else loginScreen\(\); return; \}/.test(src));
    // inside GO itself — the file has other, already-guarded readers of USER.role above it
    /* comments stripped first — the note explaining the guard QUOTES the very expression it guards,
     * so an ordering check that reads them finds the crash "before" its own fix */
    const goSrc = src.slice(src.indexOf('window.GO = function'), src.indexOf('window.GO = function') + 1800)
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    ok_('...before it reads a role off it', goSrc.indexOf('if(!USER){') >= 0 && goSrc.indexOf('if(!USER){') < goSrc.indexOf('SCREENS[USER.role]'));
    ok_('the back button was already guarded', /if\(!USER\)\{ if\(document\.getElementById\('rPDPA'\)/.test(src));
    // and the sign-in itself must not assume the server answered with a role
    ok_('a sign-in reply with no role is an error, not a crash', /if \(!u \|\| !u\.role\)/.test(src));
  }

  /* ---------------------------------------------------------------------------------------------
   * 9) A DEVICE WHOSE HAND-OFF TO THE LINE APP DOES NOT WORK.
   *
   * Tested 08/09 on the phone that could not get in: the hand-off still loops, and the browser route
   * (QR) signs the same parent in first try. So it is broken FOR THAT PHONE, not for iOS — the same
   * report has 4,501 iOS calls over 164 sessions with parents at 42%, all signing in normally.
   * Splitting the login screen by platform would punish every one of them for one broken LINE app.
   *
   * What CAN be observed is the thing that matters: on this device, did an attempt we started ever
   * finish? Counted in localStorage, because the parent does not wait to be told — they reload, and
   * that wipes anything in memory or in the session. Which is why "it just loops back to the start"
   * was still the experience: the stuck screen only appears to somebody who waits for it.
   * ------------------------------------------------------------------------------------------- */
  console.log('\n9) a device where the hand-off never completes');
  {
    const b = boot();
    b.ctx.LIFF_LOGIN(); await settle();
    eq('an attempt that leaves for LINE is written down before the page goes', b.ctx.localStorage.getItem('atom_liff_fails'), '1');
    ok_('...to disk, not to the session a reload would take with it', /localStorage\.setItem\(LIFF_FAILS/.test(src));
  }
  {
    // it survived, so this device is fine — the count must not creep up on healthy phones
    const b = boot({ signedIn: true, localStorage: { atom_liff_fails: '1' } });
    b.ctx.LIFF_LOGIN(); await settle();
    eq('a sign-in that completes clears the count', b.ctx.localStorage.getItem('atom_liff_fails'), null);
  }
  {
    // one abandoned attempt is not a broken device — a parent who changes their mind must not be
    // moved onto the slower route for ever
    const b = boot({ localStorage: { atom_liff_fails: '1' } });
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('one unfinished attempt still tries the hand-off', b.log.indexOf('redirect-to-LINE') > 0);
    eq('...and counts it', b.ctx.localStorage.getItem('atom_liff_fails'), '2');
  }
  {
    const b = boot({ localStorage: { atom_liff_fails: '2' } });
    b.ctx.lineWebReady = () => true;              // the server has said the browser route is set up
    b.ctx._lineWebReady = true;
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('after two, the third tap goes straight to what works', (b.log.find(x => x.indexOf('goto:https://access.line.me') === 0) || '') !== '');
    eq('...and does not spend another attempt on the hand-off', b.log.filter(x => x === 'redirect-to-LINE'), []);
  }
  {
    // ...but only when there IS something better to send them to
    const b = boot({ localStorage: { atom_liff_fails: '9' } });
    b.ctx._lineWebReady = false;
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('an unconfigured school still gets the only route it has', b.log.indexOf('redirect-to-LINE') > 0);
  }
  {
    ok_('the browser route does NOT clear the count — the hand-off is still broken here',
      /NOT cleared: the hand-off is still broken on this device/.test(src));
    /* 20s of spinner is longer than a parent waits before reloading, and a reload is what put them
     * back at the login card having learned nothing. */
    ok_('the give-up wait is 8s, not 20', /setTimeout\(liffGiveUp, 8000\)/.test(srcCode));
    /* ORDERED BY WHAT IT COSTS THE PARENT.
     *
     * This used to lead with the email route, on the reasoning that both other buttons hand the
     * phone back to LINE — the thing that just failed. The school corrected that on 2026-09-08 by
     * describing what the email route actually costs on a handset: email, password and a
     * verification code. Opening the app INSIDE LINE costs one tap and asks for nothing, and it is a
     * different request from the one that failed ("open this page", not "complete this
     * authorisation"). So it goes first and the typing goes last.
     */
    const stuck = src.slice(src.indexOf('function signInStuckScreen'), src.indexOf('function liffGiveUp'));
    ok_('the stuck screen leads with the tap that asks for nothing', stuck.indexOf('OPEN_IN_LINE()') < stuck.indexOf('LINE_BROWSER_LOGIN()'));
    ok_('...as the prominent choice', /<button class="role-card" onclick="OPEN_IN_LINE\(\)"/.test(stuck));
    ok_('...and typing a password is the last resort', stuck.lastIndexOf('LINE_BROWSER_LOGIN()') > stuck.indexOf('LIFF_LOGIN()'));
    /* A QUESTION WE COULD NOT ASK IS NOT AN ANSWER OF "NO". Left as false, one failed ask — a blip,
     * or a request iOS cancelled when the app went to the background — would hide the route for the
     * rest of the session, on exactly the device that needs it. */
    ok_('a failed readiness ask keeps what we knew and lets the next tap ask again',
      /\.catch\(\(\) => \{ _lineWebAsk = null; return !!_lineWebReady; \}\)/.test(src));
  }
  /* 9b) 2026-12-02 — ONE IPHONE REACHED fails=48. The switch above needs the server's "browser route
   * is set up", which is an Apps Script call (11 s average). Every cold-start tap came first, the
   * answer was still "no", and the broken hand-off was tried again. Remembered on the device now,
   * and a device that has failed before waits for the answer instead of guessing. */
  console.log('\n9b) the answer is not a race the parent loses');
  {
    const b = boot({ localStorage: { atom_liff_fails: '48', atom_line_web_ready: '1' } });
    let asked = 0; b.ctx.api = a => { b.log.push('api:' + a); asked++; return new Promise(() => {}); };  // the server never answers in time
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('remembered "set up" → the first tap goes to the browser route, no server wait',
      (b.log.find(x => x.indexOf('goto:https://access.line.me') === 0) || '') !== '');
    eq('...and the broken hand-off is not tried', b.log.filter(x => x === 'redirect-to-LINE'), []);
  }
  {
    const b = boot({ localStorage: { atom_liff_fails: '3' } });
    let answer; b.ctx.api = a => { b.log.push('api:' + a); return a === 'lineLoginReady' ? new Promise(r => { answer = r; }) : Promise.resolve({}); };
    b.ctx.LIFF_LOGIN(); await settle();
    eq('not known yet → waits on the signing-in screen, nothing sent anywhere',
      b.log.filter(x => /^goto:|redirect-to-LINE/.test(x)), []);
    ok_('...showing that it is working', b.log.indexOf('screen:SIGNING_IN') >= 0);
    b.ctx.LIFF_LOGIN(); await settle();
    eq('...a second tap while waiting does not start another sign-in', b.log.filter(x => x === 'api:lineLoginReady').length, 1);
    answer({ ready: true }); await settle();
    ok_('the answer arrives → browser route', (b.log.find(x => x.indexOf('goto:https://access.line.me') === 0) || '') !== '');
    eq('...not the hand-off', b.log.filter(x => x === 'redirect-to-LINE'), []);
    eq('...and the answer is remembered for the next cold start', b.ctx.localStorage.getItem('atom_line_web_ready'), '1');
  }
  {
    const b = boot({ localStorage: { atom_liff_fails: '3' } });
    b.ctx.api = a => { b.log.push('api:' + a); return Promise.resolve(a === 'lineLoginReady' ? { ready: false } : {}); };
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('a school without the browser route → still the hand-off (the only way it has)', b.log.indexOf('redirect-to-LINE') > 0);
    eq('...remembered as "no"', b.ctx.localStorage.getItem('atom_line_web_ready'), '0');
  }
  {
    // healthy phones: no failures, nothing remembered → straight to the hand-off, never wait
    const b = boot();
    b.ctx.api = a => { b.log.push('api:' + a); return new Promise(() => {}); };
    b.ctx.LIFF_LOGIN(); await settle();
    ok_('a phone that never failed does not wait on the question', b.log.indexOf('redirect-to-LINE') > 0);
    ok_('the wait is bounded (12 s), then the hand-off as before', /setTimeout\(\(\) => r\(null\), 12000\)/.test(srcCode));
  }
  {
    /* THE WAY IN THAT NEEDS NO FAILURE FIRST.
     *
     * A parent reported 08/09 that they used to get in and now cannot. Nothing in the sign-in changed
     * in the five days before — Auth.gs, Code.gs, api.js, the LIFF block and index.html were checked
     * commit by commit, and the LIFF endpoint still resolves to this app. What changes on its own is
     * the LINE session stored on the phone. v351 (throw the dead token away) and v353 (stop asking a
     * device that has failed twice) are both recoveries AFTER a failure; this one is offered from the
     * first tap, and it depends on no stored session, no LINE app and no hand-off.
     */
    /* THE WHOLE CARD, not the first N characters of it. This was `+ 3200`, and adding the Google
     * button below the LINE routes pushed the wording out of the window — the assertions started
     * failing about text that was still there, three lines further down. A slice measured in
     * characters is a test that breaks whenever the screen grows; measured to the end of the
     * template it asks the question it means to. */
    const _lsAt = src.indexOf('function loginScreen()');
    /* THE WHOLE SCREEN, not "down as far as the install box". The slice used to stop at
     * installButtonsHTML() because every sign-in route was above it; in the C2 layout the
     * "เข้าไม่ได้?" link sits BELOW the install section, so the old window cut off the thing
     * this block is about and reported it missing. */
    const card = src.slice(_lsAt, src.indexOf('verTag', _lsAt));
    /* 🔴 THE BLOCK, NOT A CHARACTER COUNT. `src.slice(_hAt, _hAt + 2600)` reads correctly today and
     * silently stops covering the end of LOGIN_HELP the first time somebody adds a comment inside
     * it — tools/audit_system.js (R7) flagged exactly this line. The function ends where the next
     * top-level definition begins. */
    const _hAt = src.indexOf('window.LOGIN_HELP');
    const _hEnd = (() => { const m = /\n  (?:window\.|function |const |let )/g; m.lastIndex = _hAt + 20;
      const hit = m.exec(src); return hit ? hit.index : src.length; })();
    const help = src.slice(_hAt, _hEnd);
    /* 🔴 REACHABLE FROM THE LOGIN SCREEN IN ONE TAP — not "is a button sitting on the card".
     * In the C2 layout (ผอ. chose it 2026-10-23) both rescue routes sit behind one "เข้าไม่ได้?"
     * link, because offering them beside LINE and Google made the screen present four ways in when
     * two of them exist only for somebody already stuck. The route itself is unchanged. */
    ok_('the email route is one tap from the login screen', /onclick="LOGIN_HELP\(\)"/.test(card) && /LINE_BROWSER_LOGIN\(\)/.test(help));
    ok_('...worded as the answer to "I cannot get in"', /เข้าไม่ได้\?/.test(card));
    /* AND WORDED HONESTLY. It said "scan the QR with the LINE app on this phone — no password",
     * which is impossible: on one handset there is no second camera to point at its own screen.
     * LINE's QR is for signing in FROM ANOTHER DEVICE; on a phone the page asks for email, password
     * and a verification code. Reported by the school on 2026-09-08 after trying it. */
    ok_('...and does not promise a QR scan that a single phone cannot do', !/สแกน QR ด้วยแอป LINE ในเครื่อง/.test(src));
    ok_('...it says what it really asks for', /ด้วยอีเมล/.test(help));
    ok_('...and the admin screen says the same', /อีเมล \+ รหัสผ่าน \+ รหัสยืนยัน/.test(src));
    /* Read AT OPEN TIME rather than toggling `hidden` on a floating button — which also closes the
     * case the old shape could not see: the readiness answer arriving after the button was drawn. */
    ok_('...offered only once the server says it is configured',
      /const web = CONFIG\.MODE==='gas' && CONFIG\.LIFF_ID && !inLineApp\(\) && lineWebReady\(\);/.test(help));
    ok_('...and never inside LINE\'s own browser, where there is nothing to fix', /!inLineApp\(\)/.test(help));
    /* "It loops" covers two completely different faults that need opposite fixes. The next report
     * has to say which one a parent hit, rather than leaving it to be inferred. */
    ok_('a hand-off that never returns is named in the telemetry', /__atomPerfErr\('lineHandoff'/.test(src));
    ok_('...and a token LINE refuses is named differently', /__atomPerfErr\('lineStaleToken'/.test(src));
    ok_('the readiness question is asked before the parent taps, not after', /if \(CONFIG\.MODE === 'gas' && CONFIG\.LIFF_ID\) lineWebReady\(\);/.test(src));
    /* ...and ABOVE loginScreen's early return. Below it the question was never asked at all on a
     * cold start, because the boot splash is still on screen — the exact case a parent arrives in.
     * Found by running it, not by reading it. */
    {
      const ls = src.slice(src.indexOf('function loginScreen()'), src.indexOf('function loginScreen()') + 1200);
      ok_('...above the early return, which is where a cold start stops', ls.indexOf('lineWebReady()') < ls.indexOf("getElementById('bootSplash')"));
    }
  }

  console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed\n');
  process.exit(fail ? 1 : 0);
})();
