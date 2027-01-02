/* api.js — single API gateway (browser). Business logic lives in engine.js (shared with GAS via src/Engine.gs).
 * MODE='mock' = run the engine in-browser on window.MOCK. MODE='gas' = POST {action,payload} to the GAS Web App,
 * which runs the SAME engine on data hydrated from Google Sheets (see src/GasEngine.gs).
 * Keep MODE='mock' until the GAS engine is deployed; GAS_URL is kept ready for the switch.
 */
// DEMO_MODE=true keeps the role chooser / demo logins for testing. At go-live flip it to false
// (LINE-only login) AND set SCHOOL_CONFIG RequireSessionToken='true' (server-side enforcement).
/* GOOGLE_CLIENT_ID sits beside LIFF_ID for the same reason: it is public (every browser that draws
 * the button receives it), it never changes, and asking the SERVER for it cost a full Apps Script
 * round trip before the button could be drawn at all. On a cold execution over mobile data that was
 * measured at over thirty seconds of empty space — on the sign-in screen, where the whole point is
 * to give somebody a way in quickly. Known here, the button starts loading with the page.
 * Blank = the feature is off. SCHOOL_CONFIG still overrides it for a school with its own client. */
/* FAST_URL — โฮสต์เส้นเร็ว (docs/SPEED_FIRST_PLAN.md) · ว่าง = ใช้ Apps Script เหมือนเดิมทุกประการ
 * 🔴 เปลี่ยนค่านี้คือการสลับทั้งโรงเรียน — อ่าน FAST_ACTIONS ข้างล่างก่อนตั้งค่า
 * FAST_WRITES (ไม่มีในไฟล์นี้โดยตั้งใจ) — ส่งงานประจำวัน W1–W3 ไปเส้นเร็วด้วย · ใส่โดย `build_web.js --uat` ในผลลัพธ์เท่านั้น
 *   หรือในรุ่นคืนย้าย · ดู FAST_WRITES ข้างล่าง */
window.CONFIG = { FAST_WRITES: true, FAST_URL: 'https://atom-fast-prod-120486339414.asia-southeast1.run.app', MODE: 'gas', GAS_URL: 'https://script.google.com/macros/s/AKfycbxWUgs0oPyEN52F1qCGETDDbOVGeIBKe18u8_vDYz5bjKrHuS7V541oaeWqWPBsx-7d/exec', LIFF_ID: '2010457597-hcIeTe2L', GOOGLE_CLIENT_ID: '120486339414-6auhdq0a1fur2ihu24rr8po58vgci3s1.apps.googleusercontent.com', DEMO_MODE: false };

(function () {
  const M = window.MOCK;
  // this file's own ?v=NN, reused for anything we load on demand so it can never go stale
  const VQ = (function () { const s = document.currentScript && document.currentScript.src, q = s && s.split('?')[1]; return q ? '?' + q : ''; })();

  // engine.js (154KB) is NOT shipped any more: in gas mode every handler runs server-side on the
  // same engine via src/Engine.gs, and the only thing the browser ever wanted out of it was this
  // one helper. Keep it byte-identical to ageMonths() in engine.js / src/Engine.gs.
  window.AGEMONTHS = function (dob) { const d = new Date(dob), n = new Date();
    let m = (n.getFullYear() - d.getFullYear()) * 12 + (n.getMonth() - d.getMonth());
    if (n.getDate() < d.getDate()) m--; return Math.max(0, m); };

  // load one of our own scripts on demand, inheriting this file's ?v=NN so it can never go stale.
  // Repeat calls for the same src share one promise, so two callers can't inject it twice.
  const _loaded = {};
  window.__atomLoadScript = function (file, isReady) {
    if (isReady && isReady()) return Promise.resolve();
    if (_loaded[file]) return _loaded[file];
    return (_loaded[file] = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = file + VQ;
      s.onload = res; s.onerror = () => { delete _loaded[file]; rej(new Error(file + ' failed to load')); };
      document.head.appendChild(s);
    }));
  };

  // mock mode (dev/demo) still runs the whole engine in the browser — fetch it, and the sample rows,
  // on the first call instead of on every page load, so production never pays for either.
  let _H = null, _engineP = null;
  function mockHandlers() {
    if (_H) return Promise.resolve(_H);
    if (!_engineP) _engineP = Promise.all([
      window.__atomLoadScript('engine.js', () => !!window.createAtomAPI),
      window.__atomLoadScript('mockdata.js', () => !!(M && M.students && M.students.length)),
    ]).then(() => {
      // seed: per-student Drive folder for the demo students (new students get one at registration)
      M.students.forEach(s => { if (!s.DriveFolderUrl) s.DriveFolderUrl = 'drive://' + (M.config.StudentFolderRoot || 'AtomNursery_Students') + '/' + String(s.NameTH || s.StudentID).trim().replace(/\s+/g, '_'); });
      _H = window.createAtomAPI(M, window.GROWTH_STD).H;   // GROWTH_STD comes from growth_standard.js
      return _H;
    });
    return _engineP;
  }

  // HMAC session token from auth — sent with every request so the server can verify the caller
  // and authorize by their real identity (enforced server-side once RequireSessionToken='true').
  // A session token is "<base64 body>.<signature>". Anything else stored here is junk from an older
  // build or a truncated write — sending it achieves nothing and used to be able to take the whole
  // request down server-side, so drop it on the way in rather than carry it around.
  let _session = null;
  try { const t = localStorage.getItem('atom_session_token');
    if (t && t.indexOf('.') > 0) _session = t; else if (t) localStorage.removeItem('atom_session_token');
  } catch (e) {}
  window.__atomClearSession = () => { _session = null; try { localStorage.removeItem('atom_session_token'); } catch (e) {} };
  /* A replacement handed back by an action rather than by a sign-in. signOutEverywhere ends every
   * session the account holds INCLUDING this one, and re-mints the caller a token at the same
   * instant so the phone in their hand carries on — that token has to land here or the next request
   * would go out with the one that was just revoked. */
  window.__atomSetSession = t => {
    if (!t || String(t).indexOf('.') <= 0) return false;
    _session = t; try { localStorage.setItem('atom_session_token', t); } catch (e) {}
    return true;
  };
  /**
   * WHAT THE TOKEN SAYS ABOUT ITS OWNER — read, not believed.
   *
   * The body is base64url JSON and the client can read it perfectly well; what it cannot do is forge
   * one, because the server checks the HMAC on every request. So this is safe for the one thing it is
   * used for: deciding, before any network call, that we already hold a session and the app can be
   * painted from it instead of sending the user back through LINE (see resumeSession in app.js).
   *
   * Returns null for an expired token as well as a malformed one — an expiry the server would refuse
   * is not a session worth trying to resume, and going to LINE straight away is the faster answer.
   */
  window.__atomSessionInfo = () => {
    if (!_session) return null;
    try {
      let b = _session.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';                      // base64url drops padding; atob wants it
      const p = JSON.parse(atob(b));                      // uid/role/linkedId are all ASCII
      if (!p || !p.exp || Date.now() >= p.exp) return null;
      return p;
    } catch (e) { return null; }
  };
  /**
   * KEEP A SESSION, WHICHEVER DOOR IT CAME THROUGH.
   *
   * Only `auth` used to capture the token out of a reply, because for a long time `auth` was the only
   * thing that produced one. It is not any more: lineExchange and googleExchange both finish a
   * sign-in and both hand back the same payload — and neither was being stored, so the app showed
   * the person signed in (the header knew their name and role) while every request it made after
   * that carried no token and came back "ต้องเข้าสู่ระบบใหม่ (เซสชันหมดอายุ)". Reported 09/09/26,
   * one screen after a successful Google sign-in.
   *
   * Central rather than a list of action names, so the next way in cannot forget: any reply that
   * carries a well-formed token is a session, and ordinary writes simply do not carry one.
   */
  const keepToken = d => {
    const t = d && d.token;
    if (t && String(t).indexOf('.') > 0) {
      _session = t;
      try { localStorage.setItem('atom_session_token', t); } catch (e) {}
    }
    return d;
  };
  /**
   * The API always answers JSON. If it does not, something upstream replied for it — Apps Script's
   * own HTML error page, a Google sign-in page, or a captive portal — and r.json() would surface
   * 'Unexpected token "<", "<!DOCTYPE"...' to the user, which tells them nothing. Say what actually
   * happened instead, and keep the first slice of the body for diagnosis.
   */
  // Google rejects an oversized POST before the script runs and answers with an HTML page. Catch it
  // here, where we can still say which action and how big, instead of letting it look like a crash.
  const MAX_POST = 6000000;   // ~6 MB of JSON; a compressed slip is ~150 KB
  // Google occasionally answers a perfectly good request with an error PAGE instead of handing it to
  // the script — observed live as a 404 + HTML on one call and a clean 200 on the identical call
  // moments later. Retrying is what a person does anyway, so do it for them.
  // Only for calls that cannot double-charge: a read, or auth/ping. A write is reported, never repeated.
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  /* How long a single request may run before it is given up on. See the note above the fetch: with
   * no cap at all, a stalled connection never settles and a sign-in sat spinning for 1847 seconds.
   * Well clear of anything healthy — p95 across the school is 25s. */
  const REQ_TIMEOUT = 90000;
  // Resolve when the app is on screen again. Retrying while it is still in the background just
  // gets cancelled a second time on iOS.
  const visible = () => new Promise(r => {
    if (typeof document === 'undefined' || !document.hidden) return r();
    const on = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', on); r(); } };
    document.addEventListener('visibilitychange', on);
    setTimeout(() => { document.removeEventListener('visibilitychange', on); r(); }, 30000);   // never hang forever
  });
  /* HOW MANY TIMES THE APP MAY BE SENT TO THE BACKGROUND MID-REQUEST BEFORE WE GIVE UP.
   *
   * Separate from `attempt` on purpose, and this is the whole point of it. iOS cancels an in-flight
   * request the moment the app leaves the screen, and on a platform where p50 is 11.5s that is a
   * glance at a LINE message. The old code spent a real retry on each one, so a parent who looked
   * away twice had burned the entire budget before the server had failed even once — which is why
   * iOS fails 6% against Android's 2% on the same building's wifi, with OFFLINE the top code on
   * almost every route in the 16–21/09 report.
   *
   * Being backgrounded is not the server failing. It is us being paused. So it gets its own budget
   * and does not consume the one that exists for things that genuinely went wrong.
   *
   * IT IS STILL CAPPED. An app being backgrounded over and over is a person who has walked away, and
   * a request that follows them around for ever is worse than one that stops and says so. Two
   * resumes, then it is treated as an ordinary failure. */
  const MAX_RESUMES = 2;
  async function postGas(body, attempt, resumes, gasOnly) {
    // the first send of a request the fast host can take goes there; every retry below is GAS's own
    if (!gasOnly && !attempt && !resumes && fastRoute(body)) return postFast(body);
    attempt = attempt || 0;
    resumes = resumes || 0;
    const payload = JSON.stringify(Object.assign({ token: _session }, body));
    if (payload.length > MAX_POST) {
      const e = new Error('ไฟล์ที่แนบมาใหญ่เกินไป (' + Math.round(payload.length / 1048576) + ' MB) — กรุณาถ่ายใหม่หรือย่อรูปก่อน');
      e.code = 'TOO_LARGE';
      throw e;
    }
    /* The request never reached Google at all.
     *
     * fetch() rejects with a bare TypeError — Safari words it "Load failed" — and that message went
     * straight to the user and into the error log, where it was the top unexplained failure on iOS
     * (8% of calls, against 0% on desktop). The usual cause is not a broken network: iOS cancels an
     * in-flight request when the app goes to the background, and with calls that took nine seconds,
     * switching away for a moment was enough. There was also NO retry on this path — only on an
     * unreadable reply — so one blip failed the screen outright.
     *
     * So: wait for the app to come back to the foreground, then try again, and only give up with a
     * message that says what actually happened. A write is still never repeated.
     */
    /* A REQUEST THAT NEVER ENDS.
     *
     * `fetch` has no timeout. A connection that stalls without erroring simply never settles, and the
     * app waits for it for as long as the person is prepared to look at a spinner.
     *
     * The 08–11/09 report measured what that costs, once the per-call worst moments were recorded:
     *   2026-09-10 08:04:50  1847.8s  auth · anon · Android · FAILED INVALID_TOKEN
     * Thirty-one minutes on a sign-in. That is the screen the director photographed at 21:04 —
     * "กำลังเข้าสู่ระบบ LINE…" with the spinner still going — and the app had no way to ever stop it.
     * The clock stops while the app is off screen (awakeTimer), so this is thirty-one minutes of
     * somebody actually watching.
     *
     * 90 seconds is far beyond anything healthy: p95 across the whole school is 25s, and the worst
     * genuinely-completing batches in this report were ~155s and had already failed by then anyway.
     * A read gets retried by the path below; a WRITE is never repeated, and the message says plainly
     * that it may or may not have gone through, because after a timeout we genuinely do not know.
     */
    let r;
    const ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    let timedOut = false;
    const killer = ac ? setTimeout(() => { timedOut = true; try { ac.abort(); } catch (x) {} }, REQ_TIMEOUT) : null;
    // ปลายทางเส้นเร็วตัดสินที่ fastRoute / postFast ข้างล่าง · ถึงตรงนี้คือ Apps Script เสมอ
    const _url = CONFIG.GAS_URL;
    try { r = await fetch(_url, Object.assign({ method: 'POST', body: payload }, ac ? { signal: ac.signal } : {})); }
    catch (netErr) {
      if (timedOut) {
        // a read may simply be asked again; a write must not be, and must not claim it failed either
        if (canRepeat(body) && attempt < 2) return postGas(body, attempt + 1, resumes);
        const eT = new Error(canRepeat(body)
          ? 'ระบบใช้เวลานานเกินไป — กรุณาลองใหม่อีกครั้ง'
          : 'ระบบใช้เวลานานเกินไป — โปรดตรวจสอบก่อนทำรายการซ้ำ เพราะอาจบันทึกไปแล้ว');
        eT.code = 'TIMEOUT';
        throw eT;
      }
      /* WAS THIS THE NETWORK, OR WAS IT US BEING PAUSED? Asked before the retry budget is touched,
       * because the two deserve different treatment and only one of them is a failure. `hidden` at
       * the moment fetch rejected means the app went off screen and iOS cancelled the request
       * underneath it — nothing reached the server and nothing was decided. */
      const backgrounded = (typeof document !== 'undefined' && document.hidden);
      if (canRepeat(body) && (backgrounded ? resumes < MAX_RESUMES : attempt < 2)) {
        if (backgrounded) await visible();      // wait for them to come back, then pick up where we were
        await sleep(400 * (attempt + 1));
        /* The counter that moves is the one that describes what happened. A resume leaves `attempt`
         * alone, so a person glancing at a message still arrives at the server with a full budget of
         * real retries — which is the entire fix. */
        return backgrounded ? postGas(body, attempt, resumes + 1) : postGas(body, attempt + 1, resumes);
      }
      const e2 = new Error('เชื่อมต่อไม่ได้ — กรุณาตรวจสอบสัญญาณอินเทอร์เน็ตแล้วลองใหม่');
      e2.code = 'OFFLINE';
      throw e2;
    } finally { if (killer) clearTimeout(killer); }   // a reply that arrived must not be aborted behind it
    const text = await r.text();
    try {
      const j = JSON.parse(text);
      // the server hands back a fresh token when the current one is over halfway through its life
      if (j && j.token) { _session = j.token; try { localStorage.setItem('atom_session_token', j.token); } catch (x) {} }
      /* ---- does this reply answer the question we asked? --------------------------------------
       * A POST whose body is lost in transit reaches the web app as an action-less GET. The server
       * used to answer that with its health check — ok:true, data {service,status,time} — and this
       * function handed it back as if it were the data. The screen then died on
       * "x.map is not a function": the v186 crash, still in the 2026-08-11 report as
       *   batchShape :: data=object inner=service,status,time
       * Every reply now names its action, so an answer to a DIFFERENT question is caught here
       * instead of reaching a screen. A reply with no name at all is from an older deployment and
       * is left alone, so the app keeps working while the two sides roll out.
       */
      const asked = (body && body.action) || '';
      const lost = j && (
        (j.error && j.error.code === 'NO_ACTION') ||        // the body never arrived: nothing ran
        (j.a && asked && j.a !== asked));                   // answered something else entirely
      if (lost) {
        /* WHY does a POST arrive as an action-less GET? Eight of these across seven people in one
         * day and we still cannot say. Guessing is how the v186 crash went unexplained for months,
         * so record the three facts that would identify it instead: the HTTP status, whether the
         * response came back from a REDIRECT, and where it finally landed. Apps Script answers /exec
         * with a 302 to googleusercontent.com, and a 302 on a POST is re-issued by the browser as a
         * GET — which is exactly what an action-less GET looks like from the server's side. If that
         * is the mechanism these three fields will say so, and if it is not they rule it out. */
        let diag = '';
        try { diag = ' http=' + r.status + (r.redirected ? ' redirected' : '') +
          ' via=' + String(r.url || '').replace(/^https?:\/\//, '').split('/')[0]; } catch (x) {}
        // never log the logger: a lost perfLog reply that recorded itself could feed itself forever
        if (asked !== 'perfLog') PERF.err('lostReply', asked + ' got ' + ((j.a || (j.error && j.error.code)) || '?') + ' attempt=' + attempt + diag);
        /* A read is simply asked again. A WRITE is not repeated — a duplicated payment is worse
         * than an error the person can act on — EXCEPT where the server itself refuses the
         * duplicate: a second check-in is answered ALREADY_CHECKED_IN, which the app now treats as
         * the success it is (v245). Those two are safe to repeat because the SERVER makes them
         * safe, not because we hope the first one did nothing. That is the whole of the exception,
         * and it is why a teacher whose morning punch is lost in transit no longer has to notice. */
        if (canRepeat(body) && attempt < 2) {
          /* THE MECHANISM IS NO LONGER A GUESS, so the wait can go. The comment above predicted that
           * three fields would identify this, and the 08–11/09 report printed them:
           *   batch got health  http=200  redirected via=script.googleusercontent.com
           * A POST to /exec is answered with a 302, the browser re-issues a 302'd POST as a GET, and
           * doGet answers with the health check — which is why the reply names itself 'health'.
           *
           * That means NOTHING RAN. There is no work in flight to let settle and no server to be
           * polite to, so the first retry goes straight back out; the backoff stays on the second,
           * where the cause is no longer known. 34 of these in two and a half days, each costing a
           * wait nobody could see the reason for. */
          if (attempt > 0) await sleep(400 * attempt);
          return postGas(body, attempt + 1, resumes).then(d => {
            // the retry worked: say so, or the report accuses a request nobody ever saw fail
            if (asked !== 'perfLog') { try { PERF.mark('healed', asked, 0); } catch (x) {} }
            return d;
          });
        }
        // NO_ACTION means the server never dispatched anything, so nothing was saved — say that,
        // because it is what tells the person it is safe to simply do it again.
        const e3 = new Error('คำขอไม่ถึงระบบ — ยังไม่มีการบันทึกข้อมูล กรุณาลองใหม่อีกครั้ง');
        e3.code = 'LOST_REQUEST';
        throw e3;
      }
      return j;
    } catch (e) {
      /* The reply above was READ fine — it just was not ours, and the branch that decided so threw
       * from INSIDE this try. Without this line that carefully-worded refusal ("nothing was saved,
       * it is safe to do again") was caught here and replaced with "อ่านคำตอบจากระบบไม่ได้", which
       * is both wrong and useless to the person holding the phone; the log said BAD_RESPONSE for
       * what was really a lost request, so the two were indistinguishable in the report. */
      if (e && e.code === 'LOST_REQUEST') throw e;
      const looksHTML = /^\s*<(!doctype|html)/i.test(text);
      try { console.error('postGas non-JSON', body && body.action, r.status, text.slice(0, 300)); } catch (x) {}
      /* RECORD THE THREE FACTS, exactly as the lost-reply branch above does — because the first
       * guess about this one has already been tested and was wrong.
       *
       * HTTP 404 reached four people on the home screen and seven more elsewhere in the 07–13/10
       * window, and the obvious explanation was a deploy: Apps Script answers 404 for the seconds
       * it takes to swap versions. The git log says otherwise — there was no deploy on 2026-10-08,
       * the day the slowest of them (145.2s, then 404) happened. So the cause is unknown, and the
       * way that stops being true is the way it stopped being true for lostReply: write down the
       * status, whether a REDIRECT was followed, and where the request finally landed. If these are
       * googleusercontent with a redirect, it is the same 302 mechanism in another costume. */
      if ((body && body.action) !== 'perfLog') {
        let diag = '';
        try { diag = ' http=' + r.status + (r.redirected ? ' redirected' : '') +
          ' via=' + String(r.url || '').replace(/^https?:\/\//, '').split('/')[0] +
          (looksHTML ? ' html' : '') + ' attempt=' + attempt; } catch (x) {}
        try { PERF.err('badReply', ((body && body.action) || '?') + diag); } catch (x) {}
      }
      // a batch is retried only when every call in it is safe to repeat
      if (canRepeat(body) && attempt < 2) { await sleep(400 * (attempt + 1)); return postGas(body, attempt + 1, resumes); }
      const err = new Error(looksHTML
        ? 'ระบบของโรงเรียนตอบกลับไม่ถูกต้อง (HTTP ' + r.status + ') — กรุณาลองใหม่อีกครั้ง'
        : 'อ่านคำตอบจากระบบไม่ได้ (HTTP ' + r.status + ')');
      err.code = 'BAD_RESPONSE';
      throw err;
    }
  }

  /* ── ปลายทาง: เส้นเร็ว (Cloud Run) หรือ Apps Script ─────────────────────────────────────────
   * โฮสต์ใหม่รับ-ตอบ "ซองเดียวกันทุกตัวอักษร" กับ Code.gs จึงสลับได้ที่นี่ที่เดียว ไม่ต้องแก้หน้าจอ
   *
   * 🔴 สวิตช์ถอยต้องอยู่ฝั่งเรา ไม่ใช่ฝั่งโฮสต์ใหม่
   * `FAST_URL` ว่าง = ใช้ GAS เหมือนเดิมทุกประการ ซึ่งเป็นค่าวันนี้ · โฮสต์ติดต่อไม่ได้ = พัก 1 นาทีแล้วใช้ GAS (FAST_DOWN_MS)
   *
   * 🔴 สลับเฉพาะ action ที่ประกาศใน `FAST_ACTIONS` — ไม่เดาจากชื่อ ของที่ไม่อยู่ในรายชื่อไป GAS
   *
   * เครื่องทดสอบ: ตั้ง localStorage `atom_fast_pilot` เป็น URL ของโฮสต์ = เครื่องนี้เครื่องเดียวใช้เส้นเร็ว
   * รับเฉพาะ URL ของบริการเราเอง (FAST_PILOT_RE) — token ของผู้ใช้ต้องไม่ถูกส่งไปที่อื่นได้ด้วยการตั้งค่า */
  const FAST_PILOT_RE = /^https:\/\/atom-fast-120486339414\.asia-southeast1\.run\.app\/?$/;
  /* 🔴 1 นาที ไม่ใช่ 5 (2026-12-03) · ข้อมูล 1–2/12: "เส้นเร็วล่ม" ทุกครั้งคือสัญญาณมือถือหลุด (Load failed /
   * Failed to fetch) ขณะที่ Cloud Run ไม่มี error เลยสองวัน · พัก 5 นาทีเพราะสัญญาณหลุดครั้งเดียว = ทุกหน้าที่เปิด
   * ใน 5 นาทีนั้นไปรอ Apps Script 12–27 วินาที · โฮสต์ล่มจริงก็เสียแค่ลองใหม่นาทีละครั้ง (อ่านตัดที่ 15 วินาที) */
  const FAST_DOWN_MS = 60000;
  const FAST_RETRY_GAP = 700;          // เน็ตหลุดแวบเดียว → ลองเส้นเร็วซ้ำหลังเท่านี้ ก่อนพักไป GAS
  const FAST_READ_TIMEOUT = 15000;    // p50 ของโฮสต์ ~0.13 วินาที · เกินนี้ถาม GAS ดีกว่ารอ
  /* 🔴 การเขียนที่ส่งซ้ำได้ (เช็คอิน · สมุดบันทึก) ต้องรอนานกว่าล็อกการเขียนของโฮสต์ (lock_timeout 25s
   * ใน server/host.js) — 2026-12-01 08:13–08:19: ผู้ปกครองกดเช็คอินขณะมีการบันทึกอื่นถือล็อกอยู่
   * โฮสต์กำลังรอล็อกตามปกติ แต่แอปตัดที่ 15 วินาที ตีว่า "โฮสต์ล่ม" (ไม่ใช้เส้นเร็ว 5 นาที) แล้วส่งซ้ำไป
   * Apps Script ซึ่งต้องรอล็อกตัวเดียวกัน *อีกสองชั้น* → BUSY ที่ 31–49 วินาที ×7 และไปแย่งคิวกับ
   * การยืนยันสลิปของแอดมิน · การรอล็อกไม่ใช่โฮสต์เสีย: รอให้พ้น 25s แล้วโฮสต์จะตอบเอง (สำเร็จ หรือ BUSY) */
  const FAST_WRITE_WAIT = 32000;
  let _fastDownUntil = 0;
  function fastUrl() {
    if (Date.now() < _fastDownUntil) return '';
    if (!CONFIG.FAST_URL) {
      let p = ''; try { p = localStorage.getItem('atom_fast_pilot') || ''; } catch (e) {}
      return FAST_PILOT_RE.test(p) ? p : '';
    }
    return CONFIG.FAST_URL;
  }
  function fastRoute(body) {
    if (!fastUrl()) return false;
    const a = String(body && body.action || '');
    if (a === 'batch') {
      const calls = (body.payload && body.payload.calls) || [];
      // ทั้ง batch ต้องไปทางเดียวกัน — ครึ่งหนึ่งไปคนละที่คือสองคำตอบจากข้อมูลคนละรอบ
      return calls.length > 0 && calls.every(c => fastHas(String(c.action || '')));
    }
    return fastHas(a);
  }
  /* 🔴 คำตอบที่แปลว่า "โฮสต์ไม่ได้ทำอะไรเลย ไปถาม Apps Script" — ส่งต่อได้แม้เป็นการเขียน
   * เพราะโฮสต์ตอบรหัสเหล่านี้ก่อนรัน handler หรือหลัง rollback ทั้งธุรกรรม (server/host.js):
   *   NOT_ON_FAST_HOST  route ของ Code.gs / มีรูปที่ต้องเก็บใน Drive
   *   READ_ONLY_HOST    การเขียนที่ยังไม่พิสูจน์ (server/write_proven.js) — ไม่มีอะไรถูกบันทึก
   *   UNKNOWN_ACTION    เอนจินไม่รู้จัก — Apps Script อาจรู้จัก (หรือตอบแบบเดียวกัน)
   *   NO_SESSION · NO_TENANT  ตรวจก่อนแตะฐานข้อมูล — Apps Script ตัดสินเรื่อง session เป็นคนสุดท้าย
   * BUSY / WRITE_GUARD / READ_ONLY ไม่อยู่ที่นี่: Apps Script จะตอบแบบเดียวกัน (ล็อกตัวเดียวกัน · กฎเดียวกัน) */
  const FAST_FORWARD = { NOT_ON_FAST_HOST: 1, READ_ONLY_HOST: 1, UNKNOWN_ACTION: 1, NO_SESSION: 1, NO_TENANT: 1 };
  const fwdCode = x => !!(x && x.ok === false && x.error && FAST_FORWARD[x.error.code]);
  const viaGas = (body, why) => {
    try { PERF.mark('fastFwd', why || String(body && body.action || ''), 0); } catch (x) {}
    return postGas(body, 0, 0, true);
  };
  async function postFast(body, resumes, retried) {
    resumes = resumes || 0;
    const asked = String(body && body.action || '');
    const payload = JSON.stringify(Object.assign({ token: _session }, body));
    if (payload.length > MAX_POST) return postGas(body, 0, 0, true);   // ข้อความ TOO_LARGE มาจากทางเดิม
    /* 🖼️ รูปใหม่ไป Apps Script ตรงๆ (2026-12-03) — โฮสต์ปฏิเสธรูปเสมอ (เก็บใน Drive ได้แค่ Apps Script)
     * แต่เราเคยอัปโหลดรูปไปให้โฮสต์ก่อน แล้วค่อยส่งซ้ำไป GAS: ครูบนเน็ต 4G อัปโหลดสองรอบ · และสมุดที่มีรูป
     * เกิน 2 MB โฮสต์ตัดการเชื่อมต่อ → แอปตีว่า "โฮสต์ล่ม" แล้วพักเส้นเร็ว → ทุกหน้าที่เปิดต่อจากนั้นไปรอ
     * Apps Script 12–27 วินาที (ครูคนหนึ่ง 13:00–13:35 วันที่ 2/12: 17 ครั้ง) · ไม่นับเป็นโฮสต์ล่ม */
    if (payload.indexOf('"data:image/') >= 0) return viaGas(body, 'image:' + asked);
    const url = fastUrl();
    if (!url) return postGas(body, 0, 0, true);
    const read = canRepeat(body);
    const ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    let timedOut = false;
    const pureRead = asked === 'batch'
      ? (((body.payload || {}).calls) || []).every(c => RETRY_SAFE(c.action))
      : RETRY_SAFE(asked);
    const killer = ac ? setTimeout(() => { timedOut = true; try { ac.abort(); } catch (x) {} },
      pureRead ? FAST_READ_TIMEOUT : read ? FAST_WRITE_WAIT : REQ_TIMEOUT) : null;
    let j = null, status = 0;
    try {
      const r = await fetch(url, Object.assign({ method: 'POST', body: payload }, ac ? { signal: ac.signal } : {}));
      status = r.status;
      j = JSON.parse(await r.text());
      if (!j || typeof j !== 'object' || (j.a && j.a !== asked)) throw new Error('not our reply');
    } catch (e) {
      const backgrounded = (typeof document !== 'undefined' && document.hidden);
      /* 📶 ลองเส้นเร็วอีกครั้งก่อนพัก (2026-12-11) · ข้อมูล 6–11/12: "เส้นเร็วล่ม" 147 ครั้ง ทุกครั้งคือ iPhone
       * หลุดเน็ตแวบเดียวช่วงรับ-ส่งเด็ก (07–08 · 18 น.) ขณะที่ Cloud Run ไม่มี 5xx เลย · การพัก 1 นาทีทำให้ทุกหน้า
       * ในนาทีนั้นไปรอ Apps Script 20–54 วินาที · ลองซ้ำครั้งเดียวหลัง 0.7 วินาที เฉพาะคำขอที่ส่งซ้ำได้อยู่แล้ว
       * (การอ่าน + การเขียนที่ส่งซ้ำได้ เช่นเช็คอิน/สมุด — ซึ่งปกติก็ส่งซ้ำไป GAS อยู่แล้ว) · หมดเวลา 15 วินาที
       * ไม่ลองซ้ำ (โฮสต์ช้าจริง ไป GAS เลย) · ลองแล้วยังไม่ได้ → พักและไป GAS เหมือนเดิม */
      if (read && !backgrounded && !timedOut && !retried) {
        try { PERF.mark('fastRtry', asked, 0); } catch (x) {}
        await new Promise(r => setTimeout(r, FAST_RETRY_GAP));
        return postFast(body, resumes, true);
      }
      // ถูกพักเพราะแอปไปอยู่เบื้องหลัง ไม่ใช่โฮสต์เสีย — ไม่ต้องพักเส้นเร็ว
      if (!backgrounded) {
        _fastDownUntil = Date.now() + FAST_DOWN_MS;
        try { PERF.err('fastDown', asked + ' http=' + status + (timedOut ? ' timeout' : '') + ' ' + String(e && e.message || e).slice(0, 60)); } catch (x) {}
      }
      /* 🔴 การอ่านถาม GAS ต่อได้เสมอ · การเขียนไม่ได้: คำขออาจถึงโฮสต์และบันทึกไปแล้ว
       * ส่งซ้ำไป GAS = บันทึกสองครั้ง (เงินสองก้อน) จึงบอกตามจริงว่าไม่รู้ ให้ตรวจก่อนทำซ้ำ */
      /* 📱 PAUSED, NOT DOWN (found 23/11 preparing the move-night build — test_session_ios).
       * iOS cancels a request when the app goes off screen. On the GAS path that waits for the
       * foreground and tries again; here it fell straight through to Apps Script while still in the
       * background — a second request that iOS cancels too, and a host that was never down skipped.
       * Same rule as postGas: a read waits to be back on screen, then asks the fast host again. */
      if (read && backgrounded && resumes < MAX_RESUMES) { await visible(); return postFast(body, resumes + 1); }
      if (read) return viaGas(body, 'down:' + asked);
      const eW = new Error(timedOut
        ? 'ระบบใช้เวลานานเกินไป — โปรดตรวจสอบก่อนทำรายการซ้ำ เพราะอาจบันทึกไปแล้ว'
        : 'เชื่อมต่อไม่ได้ — โปรดตรวจสอบก่อนทำรายการซ้ำ เพราะอาจบันทึกไปแล้ว');
      eW.code = timedOut ? 'TIMEOUT' : 'OFFLINE';
      throw eW;
    } finally { if (killer) clearTimeout(killer); }
    if (j.token) { _session = j.token; try { localStorage.setItem('atom_session_token', j.token); } catch (x) {} }
    // ทั้งคำขอไม่ได้ทำอะไรบนโฮสต์ → ทั้งคำขอไป GAS
    if (fwdCode(j)) return viaGas(body);
    /* 📏 WHICH WAY IT REALLY WENT (UAT 28/11/26). An `api` row says how long the user waited, not whether
     * the fast host or Apps Script answered — the routing list only says what MAY go fast; one GAS-only
     * call sends a whole batch to Apps Script. One row per round trip the fast host actually answered;
     * a batch says how many calls it carried. The UAT view and the Monday measurement read these. */
    try { PERF.mark('viaFast', asked === 'batch' ? ('batch×' + ((body.payload && body.payload.calls || body.calls || []).length)) : asked, 0); } catch (x) {}
    if (asked !== 'batch' || !j.ok || !Array.isArray(j.data)) return j;

    /* ── batch: บาง call ทำบนโฮสต์แล้ว บาง call โฮสต์ไม่ได้ทำ ──────────────────────────────
     * ส่งต่อ "เฉพาะ call ที่โฮสต์ไม่ได้ทำ" ไป GAS เป็น batch เดียว แล้ววางคำตอบกลับที่ตำแหน่งเดิม
     * 🔴 ห้ามส่งทั้ง batch ซ้ำถ้าโฮสต์บันทึกอะไรไปแล้ว — การเขียนนั้นจะเกิดสองครั้ง
     * แต่ถ้าในส่วนที่ส่งต่อมีการเขียน และโฮสต์ยังไม่ได้บันทึกอะไร ส่งทั้ง batch ไป GAS
     * เพื่อให้ลำดับ "เขียนแล้วค่อยอ่าน" ใน batch เดียวกันยังเป็นจริงเหมือนเดิม */
    const calls = (body.payload && body.payload.calls) || [];
    const idx = j.data.map((x, i) => fwdCode(x) ? i : -1).filter(i => i >= 0);
    if (!idx.length) return j;
    const fwdWrites = idx.some(i => isMutating(String((calls[i] || {}).action || '')));
    const hostWrote = j.data.some((x, i) => idx.indexOf(i) < 0 && x && x.ok && isMutating(String((calls[i] || {}).action || '')));
    if (fwdWrites && !hostWrote) return viaGas(body);
    const sub = Object.assign({}, body, { payload: Object.assign({}, body.payload, { calls: idx.map(i => calls[i]) }) });
    let g;
    try { g = await viaGas(sub, 'part:' + idx.map(i => (calls[i] || {}).action).join(',')); }
    catch (e) { g = { ok: false, error: { code: (e && e.code) || 'OFFLINE', message: (e && e.message) || String(e) } }; }
    const out = j.data.slice();
    idx.forEach((i, k) => {
      out[i] = (g && g.ok && Array.isArray(g.data) && g.data[k]) ? g.data[k]
        : { ok: false, error: (g && g.error) || { code: 'BAD_RESPONSE', message: 'อ่านคำตอบจากระบบไม่ได้' } };
    });
    return Object.assign({}, j, { data: out });
  }

  /* ---- Phase 0 telemetry: how slow is it REALLY, and where does it break? ------------------
   * PageSpeed can only measure the signed-out login page. Everything users complain about —
   * "the finance screen takes forever", "it errors on my phone" — happens AFTER sign-in, behind
   * LINE, where no external tool can reach. So the app measures itself.
   *
   * PRIVACY (PDPA): rows carry NO names, NO student/parent/staff ids, and NO payloads — only the
   * action name, how long it took, whether it failed, and coarse device/connection class. The
   * session id is random per browser session and is never linked to a person.
   *
   * SAFETY: telemetry is best-effort and must never be able to slow down, block, or break real
   * work. Every path is wrapped; a failure to log is simply dropped. It calls postGas directly,
   * bypassing window.api, so it can never take the write lock, bust the read cache, or be timed
   * by itself (which would recurse).
   *
   * OFF SWITCH: localStorage.atom_perf_off='1' on a device, or SCHOOL_CONFIG PerfLog='off'
   * server-side to stop collection for everyone.
   */
  const PERF = (function () {
    let off = false;
    try { off = localStorage.getItem('atom_perf_off') === '1'; } catch (e) {}
    const BUF_MAX = 40;          // flush early once this many rows are queued
    const FLUSH_MS = 25000;      // ...otherwise every 25s, so one bad phone costs ~3 requests/min
    const SESSION_CAP = 2000;    // hard stop: a runaway loop must never spam the sheet
    const MSG_MAX = 200;         // truncate error text; never send a whole stack

    let sid = '';
    try { sid = sessionStorage.getItem('atom_perf_sid') || ''; } catch (e) {}
    if (!sid) {
      sid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      try { sessionStorage.setItem('atom_perf_sid', sid); } catch (e) {}
    }

    // coarse buckets only — enough to answer "is it only on old Android / on 3G?", not enough to
    // identify a device.
    const dev = (function () {
      try {
        const u = navigator.userAgent || '';
        if (/iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1)) return 'iPad';
        if (/iPhone|iPod/.test(u)) return 'iOS';
        if (/Android/.test(u)) return 'Android';
        return 'Desktop';
      } catch (e) { return '?'; }
    })();
    /* WHICH iOS, AND WHICH LINE APP.
     *
     * Asked 2026-09-08, after a parent who "used to get in" could not. Two things outside our code
     * can change the sign-in without any deploy from us: Safari's own storage rules (which differ by
     * iOS version) and the LINE app, which is what actually performs the hand-off that fails. The
     * device bucket answered "iPhone or Android" and no more, so both were guesses.
     *
     * Kept COARSE and in the same spirit as `dev`: a platform and two version numbers, which is a
     * fact about software, not about a person. The LINE in-app browser puts "Line/14.2.0" in its
     * user agent, so a row also says whether the app was opened inside LINE at all — which is the
     * other thing we keep having to infer. */
    const osv = (function () {
      try {
        const u = navigator.userAgent || '';
        let s = '';
        const ios = /(?:iPhone|iPad|CPU)[^)]*?OS (\d+)[._](\d+)/.exec(u);
        const and = /Android (\d+(?:\.\d+)?)/.exec(u);
        if (ios) s = 'iOS' + ios[1] + '.' + ios[2];
        else if (and) s = 'And' + and[1];
        const line = /\bLine\/([\d.]+)/i.exec(u);
        if (line) s += (s ? ' ' : '') + 'L' + line[1];
        return s.slice(0, 24);
      } catch (e) { return ''; }
    })();
    const net = () => { try { return (navigator.connection && navigator.connection.effectiveType) || ''; } catch (e) { return ''; } };
    const standalone = (function () {
      try { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
      catch (e) { return false; }
    })();

    let buf = [], timer = null, total = 0, sending = false;
    // Cache hits are far too frequent to be worth a row each — they would eat the session cap and
    // bury the real data. Count them instead: the ratio is what matters (a high hit rate is why the
    // app feels instant, and a low one on a given screen explains why that screen does not).
    let hits = 0, misses = 0;

    function flush(beacon) {
      /* a page that is LEAVING cannot wait for the fetch in flight: that skip is why the app's own
       * `update` rows (sent the instant before it reloads itself) never reached the report (2026-12-03) */
      if ((!buf.length && !hits && !misses) || (sending && !beacon)) return;
      const rows = buf; buf = [];
      const h = hits, m = misses; hits = 0; misses = 0;
      clearTimeout(timer); timer = null;
      // The token is sent so the SERVER can label the row with the caller's verified role. The
      // client never states its own role — a self-reported role would make the one report we base
      // decisions on trivial to poison. No token is fine, and is itself the interesting case.
      const body = JSON.stringify({
        action: 'perfLog', token: _session,
        payload: { sid: sid, ver: (window.__atomVer || ''), dev: dev, os: osv, net: net(), pwa: standalone ? 1 : 0, hit: h, miss: m, rows: rows }
      });
      // A page being closed cancels an in-flight fetch; sendBeacon survives it. This is exactly the
      // moment we most want the data — a user giving up on a slow screen and closing the app.
      if (beacon) {
        try { if (navigator.sendBeacon && navigator.sendBeacon(CONFIG.GAS_URL, new Blob([body], { type: 'text/plain' }))) return; } catch (e) {}
      }
      sending = true;
      try {
        fetch(CONFIG.GAS_URL, { method: 'POST', body: body, keepalive: true })
          .catch(() => {}).then(() => { sending = false; });
      } catch (e) { sending = false; }
    }

    function push(row) {
      if (off || CONFIG.MODE !== 'gas') return;
      if (total >= SESSION_CAP) return;
      total++;
      try {
        row.s = String(window.__atomScreen || '').slice(0, 30);
        buf.push(row);
        if (buf.length >= BUF_MAX) flush(false);
        else if (!timer) timer = setTimeout(() => flush(false), FLUSH_MS);
      } catch (e) {}
    }

    // t = 'api' | 'nav' | 'boot' | 'err'
    const api = (action, ms, ok, code, batch) => push({ t: 'api', a: String(action || '').slice(0, 40), ms: Math.round(ms), ok: ok ? 1 : 0, c: String(code || '').slice(0, 30), b: batch || 1 });
    const mark = (type, name, ms) => push({ t: String(type).slice(0, 8), a: String(name || '').slice(0, 40), ms: Math.round(ms), ok: 1, c: '', b: 1 });
    const err = (kind, message) => push({ t: 'err', a: String(kind || 'js').slice(0, 40), ms: 0, ok: 0, c: String(message || '').replace(/\s+/g, ' ').slice(0, MSG_MAX), b: 1 });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { if (document.hidden) flush(true); });
      window.addEventListener('pagehide', () => flush(true));
      // The errors the user reports as "it broke on my phone" mostly arrive here and are never seen
      // by anyone, because nobody has a console open on a parent's phone.
      window.addEventListener('error', e => {
        try { err('onerror', (e.message || '') + ' @' + String(e.filename || '').split('/').pop() + ':' + (e.lineno || 0)); } catch (x) {}
      });
      window.addEventListener('unhandledrejection', e => {
        /* a request that died because the session ended is already an api row with its code, and the app
         * has put the login card up — counting it again as a crash made a deliberate sign-out look like
         * a broken release (UAT 28/11, "ออกจากระบบทุกเครื่อง") */
        try { const r = e.reason; if (r && r.code === 'NO_SESSION') return; err('unhandled', (r && (r.code ? r.code + ' ' : '') + (r.message || r)) || 'rejection'); } catch (x) {}
      });
      // navigation timing: how long the shell itself took, once, per session
      window.addEventListener('load', () => setTimeout(() => {
        try {
          const n = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0]);
          if (n) { mark('boot', 'domReady', n.domContentLoadedEventEnd); mark('boot', 'loaded', n.loadEventEnd || n.duration); }
          const p = performance.getEntriesByType && performance.getEntriesByType('paint');
          if (p) p.forEach(x => { if (x.name === 'first-contentful-paint') mark('boot', 'fcp', x.startTime); });
        } catch (e) {}
      }, 0));
    }
    const hit = () => { if (!off && CONFIG.MODE === 'gas') { hits++; if (!timer) timer = setTimeout(() => flush(false), FLUSH_MS); } };
    const miss = () => { if (!off && CONFIG.MODE === 'gas') misses++; };
    return { api: api, mark: mark, err: err, hit: hit, miss: miss, flush: flush, off: () => off };
  })();
  // app.js reports screen render time and the version string through these
  window.__atomPerfMark = (type, name, ms) => { try { PERF.mark(type, name, ms); } catch (e) {} };
  window.__atomPerfErr = (kind, msg) => { try { PERF.err(kind, msg); } catch (e) {} };
  window.__atomPerfFlush = () => { try { PERF.flush(true); } catch (e) {} };   // before the page leaves on purpose

  // ---- client read cache: persistent (localStorage) + stale-while-revalidate ----
  // Perceived zero-lag: a read paints instantly from the last-known value stored on the
  // device, then refreshes in the background and re-renders only if the data changed.
  /* ---- how long an answer stays good for -------------------------------------------------------
   *
   * Every read used to be treated as if it went stale after 30 seconds, and a heartbeat re-fetched
   * EVERY cached entry every minute whether or not its answer could possibly have changed. Measured
   * over one day: 17,308 calls across 244 sessions — 71 per session — of which ~2,500 were asking
   * again for things that change once a term (getPlans ×329, classList ×594, payrollConfig ×230) or
   * once a day (schoolDay ×608, announcements ×344).
   *
   * That is not just wasted traffic. Apps Script runs ONE execution at a time per user, so those
   * calls queue behind each other, and the queue is what everything else then waits in — which is
   * why every single action measured the same 6–8 seconds regardless of how little work it did.
   *
   * So an answer now keeps for as long as it is actually good for. Three tiers, and the DEFAULT is
   * still the cautious one: anything not named here behaves exactly as before.
   *
   * Two things make the long tiers safe:
   *   · every WRITE still clears the whole cache (rcClear) — so the person who changed something
   *     never sees their own stale copy, whatever tier it is in;
   *   · an entry cached on a different DAY is never served (rcFresh below), so nothing dated can
   *     survive midnight in an app left open overnight.
   * Money and roll data deliberately sit in the short tier: another device changing a price or a
   * child's class must reach this one in minutes, not hours.
   */
  const RC_TTL = 30000;            // default — live data (check-ins, journals, notifications)
  const TTL_SLOW = 10 * 60000;     // changes now and then, and matters when it does
  const TTL_STATIC = 4 * 3600000;  // structural: changes when someone reorganises the school
  const TTL_BY_ACTION = {
    // structural — a term or a year between changes
    classList: TTL_STATIC, dspmCriteria: TTL_STATIC, staffGroups: TTL_STATIC, permissions: TTL_STATIC,
    holidays: TTL_STATIC, bigCleaningDays: TTL_STATIC, vaccineSchedule: TTL_STATIC, payrollConfig: TTL_STATIC,
    departments: TTL_STATIC, dspmItems: TTL_STATIC, qrCodes: TTL_STATIC,
    // once a day, or when an admin posts something — minutes of lag is not noticeable, hours is
    schoolDay: TTL_SLOW, announcements: TTL_SLOW, listStaff: TTL_SLOW, staffSelf: TTL_SLOW,
    students: TTL_SLOW, parentChildren: TTL_SLOW, getPlans: TTL_SLOW, foodMenu: TTL_SLOW,
    // a handful of picture URLs, read by every parent on every journal and changed only when the
    // kitchen uploads one — the screen that uploads clears its own copy, so nobody waits for this
    foodPhotos: TTL_STATIC,
    insuranceStatus: TTL_SLOW, prepayTiers: TTL_SLOW, leaveQuota: TTL_SLOW
  };
  const ttlOf = a => TTL_BY_ACTION[a] || RC_TTL;
  window.__atomTtlOf = ttlOf;      // the speed report reads this to explain what it is seeing
  const CACHE_NS = 'atom_rc_v1_';  // bump to invalidate persisted cache across incompatible deploys
  const MAX_PERSIST = 120000;      // skip persisting entries larger than ~120KB (keeps localStorage healthy)
  const _rc = new Map();
  // hydrate from localStorage so a cold app start (reopen) is already warm
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i);
    if (k && k.indexOf(CACHE_NS) === 0) { try { _rc.set(k.slice(CACHE_NS.length), JSON.parse(localStorage.getItem(k))); } catch (x) {} } } } catch (e) {}
  function rcPrune() { try { const es = [..._rc.entries()].sort((a, b) => a[1].t - b[1].t); const n = Math.ceil(es.length / 2);
    for (let i = 0; i < n; i++) localStorage.removeItem(CACHE_NS + es[i][0]); } catch (e) {} }
  // the LOCAL calendar day an entry was cached on. Not a duration: "today's attendance" and "is the
  // school open today" are answers about a DATE, and an app left open overnight (a phone on a
  // bedside table) would otherwise serve yesterday's answer all morning under the long tiers.
  const rcDay = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
  function rcSet(ck, data) { const e = { t: Date.now(), d: rcDay(), data: data }; _rc.set(ck, e);
    try { const s = JSON.stringify(e); if (s.length <= MAX_PERSIST) localStorage.setItem(CACHE_NS + ck, s); }
    catch (x) { rcPrune(); try { localStorage.setItem(CACHE_NS + ck, JSON.stringify(e)); } catch (y) {} } }
  // an entry from another day is not stale — it is about a different day, and must not be shown at all
  const rcSameDay = e => !e || !e.d || e.d === rcDay();
  function rcClear() { _rc.clear();
    try { const ks = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf(CACHE_NS) === 0) ks.push(k); } ks.forEach(k => localStorage.removeItem(k)); } catch (e) {} }
  window.__atomCacheClear = rcClear; // app.js clears on logout / user switch (don't leak data across LINE accounts)
  /* ---- what a WRITE actually invalidates ------------------------------------------------------
   *
   * Every write used to throw away the WHOLE cache, the four-hour tier included, and then refetch
   * the ten most recent keys. For a parent that is nothing — they write twice a day. For the ADMIN,
   * who saves constantly, it meant destroying their own cache over and over: measured 17–18 Aug,
   * one admin visit cost 482 requests against a teacher's 99 and a parent's 32, 16 admin sessions
   * made 47% of all traffic, the cache hit rate FELL from 75% to 67% after the tiers were added,
   * and payrollConfig — a four-hour entry — was still fetched 220 times at p50 13.8s.
   *
   * So: a read listed here has exactly one set of writes that can change it. Any other write leaves
   * it alone. Everything NOT listed is cleared exactly as before, which is what makes this safe —
   * forgetting to list something costs a refetch, never a stale screen. Showing a teacher yesterday's
   * roll would be far worse than any delay, and that trade is the whole design of this table.
   */
  const OWNED_BY = {
    // the shape of the school — changes when someone reorganises it, not when the day is worked
    // saveStaff is here because a teacher's Department decides which class they are shown against —
    // a staff edit CAN change what this returns, even though it is not obviously about a class
    /* ...AND TODAY'S ATTENDANCE, which is the half this entry was missing.
     *
     * Reported 2026-09-12: "เวลาเด็ก Check-in แล้ว คุณครูยังบันทึกสมุดรายงานนักเรียนไม่ได้ทันที".
     * classList does not only say who is in the class — it carries inToday/outToday/onLeave for
     * every child (see attOf in engine.js), and `canJ = s.inToday || done` is what unlocks the 📒
     * button. The regex above lists only the writes that reorganise the school, so a check-in kept
     * the cached roll INSTEAD of clearing it: the teacher checked the child in, the screen
     * re-rendered from a copy taken before the check-in existed, and the journal stayed shut until
     * the entry aged out and revalidated behind them. The server would have accepted the journal —
     * once again the only thing refusing it was the button.
     *
     * So every write that can change whether a child counts as present today is named here: the two
     * check-in doors, a corrected time, and the four ways a leave is filed or withdrawn. This entry
     * sits in the default 30s tier, so being wrong here costs half a minute, never hours. */
    classList:       /^(add|remove|rename)Class|^orgMove|^moveStudent|^(save|register)Student|^registerNew|^(add|remove|rename)Department|^decideClassChange|^saveStaff|^setStaffEnd|^(parent|staffStudent)Checkin$|^editStudentAttendance|^studentAbsence|^teacherStudentLeave|^(edit|delete)StudentLeaves?$/i,
    departments:     /^(add|remove|rename)Department|^decideClassChange/i,
    staffGroups:     /^saveStaffGroup|^setSchoolConfig|^saveStaff|^setStaffEnd/i,
    permissions:     /^saveStaff|^setPermission|^setSchoolConfig/i,
    dspmCriteria:    /^(save|delete)DspmCriteria|^seedDspm/i,
    dspmItems:       /^(save|delete)DspmCriteria|^seedDspm/i,
    vaccineSchedule: /^setSchoolConfig/i,
    // the calendar — only the two screens that edit it
    holidays:        /^(add|remove|edit)Holiday|^setSchoolConfig/i,
    bigCleaningDays: /^(add|remove)BigCleaning|^setSchoolConfig/i,
    schoolDay:       /^(add|remove|edit)Holiday|^(add|remove)BigCleaning|^setSchoolConfig/i,
    // money SETTINGS (not the money itself — bills and slips are live data and stay uncached-on-write)
    getPlans:        /^savePlans|^savePrepayTiers|^setSchoolConfig/i,
    prepayTiers:     /^savePrepayTiers|^savePlans|^setSchoolConfig/i,
    payrollConfig:   /^setPayrollConfig|^computePayroll|^saveStaff|^setSchoolConfig|^recomputeContributions/i,
    leaveQuota:      /^setLeaveQuota|^submitLeave|^approveLeave|^confirmLeave|^cancelLeave|^editLeave|^setSchoolConfig/i,
    qrCodes:         /^saveQRCodes|^setSchoolConfig/i,
    // the announcements board
    announcements:   /^(add|edit|delete)Announcement|^reindexAnnouncements/i,
    // who I am — only my own record changes it
    staffSelf:       /^saveStaff|^saveProfile|^setStaffEnd|^adminResetPassword|^change(Staff)?Password|^setRequireCheckin/i,

    /* ---- THE LIVE READS -------------------------------------------------------------------------
     *
     * The ten busiest reads in the app were all missing from this table, so EVERY write threw all of
     * them away: a parent dropping their child off wiped that family's journal, their bill and their
     * leave history, none of which a check-in touches. On a morning of thirty check-ins the client
     * cache was being emptied thirty times, and the 2026-08-25 report's "cache=60%" is mostly that.
     *
     * These entries are safer to get wrong than the ones above, and it is worth being clear why:
     * everything here sits in the DEFAULT tier (RC_TTL, 30 seconds) with stale-while-revalidate. A
     * mistake costs at most half a minute of stale data that then corrects itself — not the four
     * hours a mistake in the static tier would cost. Each is written against the handler it names.
     */
    // reads M.studentCheckins (CHECKIN_STUDENT) for one child, and nothing else
    studentCheckinHistory: /^(parent|staffStudent)Checkin$|^editStudentAttendance/i,
    // reads M.studentLeaves (LEAVE_REQUEST_STD) for one child
    studentLeaves:   /^studentAbsence|^teacherStudentLeave|^(edit|delete)StudentLeaves?$/i,
    // both read M.journals (DAILY_JOURNAL). An injury shared into the journal is a different
    // collection behind a different action (journalInjuries), so it does not belong here.
    getJournal:      /^(submit|unlock)Journal/i,
    journalStatus:   /^(submit|unlock)Journal/i,
    /* my own clock for today. Wider than it looks: besides my punches it depends on the day's HOURS
     * (holidays, meeting days, my group's shift, my start date) and on whether I hold an OT วันหยุด
     * — see myAttendanceToday → staffHoursOn_ + holidayOTStaffInfo_. All of them are named. */
    myAttendanceToday: /^staffCheck(in|out)$|^confirmTimeRequest|^adminAdd(Holiday)?OT|^adminEditOT|^adminDeleteOT|^(add|remove|edit)Holiday|^(add|remove)BigCleaning|^setSchoolConfig|^saveStaff|^saveStaffGroup|^setStaffEnd/i,
    /* what the family owes. Every money write, AND parentCheckin — collecting a child late RAISES an
     * OT charge (otUpsertForPickup_), so a pick-up really can change this number. That one is easy
     * to miss and is the reason this whole table is written next to its handlers. */
    parentDue:       /^(upload|confirm|reject|delete)Slip|^pay(Combined|CombinedCash|Charge|Prepay|OT)$|^prepay$|^cancelPrepay|^recordCashPayment|^adminAttachSlip|^notifyCash|^issueBill|^deleteBill|^(add|remove)StudentCharge|^admin(Update|Cancel|Restore)OT|^parentCheckin$|^editStudentAttendance/i
  };
  /* The other half of the safety property, and the one that is easy to get wrong: the table above
   * says which writes DO change a read — so an unknown write, one nobody has thought about yet,
   * would slip through every one of those tests and keep the long tier. The next feature to touch
   * the payroll config would then show a stale figure for four hours.
   *
   * So a write must be named HERE as well: one we have actually reasoned about. Anything else — a
   * new action, a renamed one, a typo — clears everything, exactly as before. Adding a write to
   * this list is a deliberate act; forgetting to costs a refetch and nothing else. */
  const SCOPED_WRITES = new RegExp('^(' + [
    // attendance and the daily record — the things a teacher does all morning
    'staffCheckin', 'staffCheckout', 'parentCheckin', 'staffStudentCheckin', 'studentAbsence',
    'submitJournal', 'unlockJournal', 'submitAssessment', 'commentAssessment', 'updateGrowth',
    'submitInjury', 'editInjury', 'approveInjury', 'unlockInjury', 'deleteInjury',
    // OT, leave and time — what the admin and the head teacher spend the day approving
    'adminAddOT', 'adminAddHolidayOT', 'adminEditOT', 'adminDeleteOT', 'approveOT', 'confirmOT', 'payOT',
    'adminUpdateOT', 'adminCancelOT', 'adminRestoreOT',
    'submitLeave', 'approveLeave', 'confirmLeave', 'cancelLeave', 'editLeave', 'teacherStudentLeave',
    'editStudentLeave', 'deleteStudentLeave', 'deleteStudentLeaves', 'setLeaveQuota',
    'submitTimeRequest', 'approveTimeRequest', 'confirmTimeRequest',
    // money — bills and slips are live data; only the SETTINGS are cached long
    'uploadSlip', 'payCombined', 'payCombinedCash', 'payCharge', 'payPrepay', 'prepay', 'cancelPrepay',
    'confirmSlip', 'rejectSlip', 'deleteSlip', 'rejectSlips', 'deleteSlips', 'recordCashPayment', 'adminAttachSlip', 'notifyCash', 'issueBillsFor',
    // a bill or an extra charge, one child at a time — and a corrected pick-up time, which can raise
    // or remove a late-pickup OT (otReconcile_) and is therefore a MONEY write as well as a time one
    'issueBill', 'deleteBill', 'addStudentCharge', 'removeStudentCharge', 'editStudentAttendance',
    'notifyBills', 'markSalaryPaid', 'computePayroll', 'setPayrollConfig', 'recomputeContributions',
    // the settings screens themselves — each owns something in the table above
    'addHoliday', 'removeHoliday', 'editHoliday', 'addHolidayYear', 'addBigCleaning', 'removeBigCleaning', 'setSchoolConfig',
    'savePlans', 'savePrepayTiers', 'saveQRCodes', 'saveDspmCriteria', 'deleteDspmCriteria',
    'addAnnouncement', 'editAnnouncement', 'deleteAnnouncement', 'reindexAnnouncements',
    'addDepartment', 'removeDepartment', 'renameDepartment', 'decideClassChange', 'submitClassChange',
    'orgMoveTeacher', 'orgMoveStudent', 'moveStudent', 'saveStaff', 'setStaffEnd', 'setRequireCheckin',
    'saveStudent', 'registerStudent', 'registerNew', 'saveStaffGroup', 'setPermission', 'seedDspm',
    'saveProfile', 'adminResetPassword', 'changePassword',
    'markInboxRead', 'markNotifsRead', 'checkStaffPassword'
  ].join('|') + ')$', 'i');
  const rcOwner = ck => OWNED_BY[ck.slice(0, ck.indexOf('|'))];
  /** Clear everything this write could have touched; keep only what it provably could not. */
  function rcClearFor(action) {
    const keep = [];
    // a write nobody has reasoned about is treated as if it could have changed anything
    if (SCOPED_WRITES.test(String(action || ''))) {
      _rc.forEach((e, ck) => { const own = rcOwner(ck); if (own && !own.test(action)) keep.push([ck, e]); });
    }
    rcClear();
    keep.forEach(([ck, e]) => { _rc.set(ck, e);
      try { const s = JSON.stringify(e); if (s.length <= MAX_PERSIST) localStorage.setItem(CACHE_NS + ck, s); } catch (x) {} });
    return keep.length;
  }
  window.__atomClearFor = rcClearFor;   // the speed test drives this directly
  const MUT = /^(submit|save|add|remove|delete|set|register|pay|upload|confirm|reject|issue|generate|move|export|import|compute|cancel|prepay|link|notify|request|mark|approve|edit|rename|update|change|seed|dedup|reindex)/i;
  /**
   * Reads that the verb list catches by accident — "payments", "prepayments", "paymentLog" and the
   * rest only LOOK like writes. Being treated as one cost them twice over: they were never cached,
   * AND each one wiped the entire cache, so simply opening the payment screen threw away everything
   * the app had and made the next several screens wait for the server again.
   *
   * Every name here was checked against its handler in engine.js and confirmed to touch nothing.
   * That matters beyond caching: a read may be safely re-sent when a reply is unreadable, so listing
   * a real write here could submit a payment twice. exportStudent looks like a read and is NOT here,
   * because it stamps Status='EXPORTED'.
   */
  /* ---- action ที่เส้นเร็วรับได้จริง --------------------------------------------------------
   *
   * สัปดาห์ที่ 1: **อ่านอย่างเดียว และเฉพาะตัวที่ไม่ต้องใช้ของที่มีแต่ใน Apps Script**
   *
   * 🔴 ประกาศ ไม่ใช่เดาจากชื่อ — เหตุผลเดียวกับ READ_ONLY ข้างล่างนี้
   * ของที่ไม่อยู่ในรายชื่อไปทาง GAS เหมือนเดิม · ลืมใส่ = ช้าเท่าเดิม ซึ่งไม่เป็นไร
   * ใส่ผิด = คำตอบมาจากฐานข้อมูลที่ยังตามชีตไม่ทัน ซึ่งเป็นคนละเรื่องกันโดยสิ้นเชิง
   *
   * 🔴 ยังไม่ใส่ตัวที่เขียนข้อมูล แม้เอนจินจะเขียน Postgres ได้แล้ว
   * เพราะตราบใดที่ GAS ยังเขียนชีตอยู่ การเขียนสองที่คือข้อมูลสองชุดที่ต่างกัน
   * — pg_sync เป็นการซิงก์ทางเดียวนอกเส้นทาง request โดยตั้งใจ (ดูหัวไฟล์ tools/pg_sync.js)
   * การเขียนจะย้ายมาตอนสัปดาห์ที่ 2 พร้อมกับที่ GAS เลิกอ่านชีต */
  const FAST_ACTIONS = {
    /* 🔑 เข้าสู่ระบบด้วย LINE (2026-12-01) — บน Apps Script p50 13–20 วิ · โฮสต์ถาม LINE เองแล้วรัน handleAuth
     * ตัวเดียวกัน (server/routes.js PORTED.auth · tools/test_fast_route_auth_live.js) · ส่งซ้ำได้ (RETRY_SAFE)
     * LINE ติดต่อไม่ได้จากโฮสต์ → NOT_ON_FAST_HOST → Apps Script ตัดสินแทน · อยู่ใน batch → โฮสต์ไม่รัน ส่งต่อเช่นกัน */
    auth: 1,
    // รายชื่อ/โครงของโรงเรียน — เปลี่ยนนาน ๆ ครั้ง และเป็นของที่ทุกหน้าจอขอ
    classList: 1, listStudents: 1, listStaff: 1, listParents: 1, listClasses: 1, listDepartments: 1,
    /* 🔴 `departments` กับ `staffGroups` เคยอยู่ตรงนี้ — **ไม่ใช่ route จริงทั้งคู่**
     * มันเป็นคีย์แคชใน TTL_BY_ACTION ข้างบน ไม่ใช่ชื่อ action · เอนจินไม่มี Code.gs ก็ไม่มี
     * ถ้าปล่อยไว้ พอเปิดเส้นเร็วจะได้ UNKNOWN_ACTION ทั้งที่ของเดิมทำงานได้
     * ของจริงชื่อ listDepartments / listStaffGroups ซึ่งอยู่ในรายการนี้แล้ว */
    listStaffGroups: 1, getPlans: 1, prepayTiers: 1, holidays: 1, holidayYearPlan: 1, bigCleaningDays: 1,
    // สิบตัวที่กินเวลารวมมากที่สุดในรายงาน 28–30/10 — ทั้งหมดเป็นการอ่าน
    getJournal: 1, journalStatus: 1, studentAlerts: 1, notifications: 1, holidayAttendList: 1,
    staffSelf: 1, myAttendanceToday: 1, myHolidayOTNext: 1, teacherClassAttendance: 1,
    staffMissingCheckout: 1, myClassCover: 1, injuryAlerts: 1, absenceWatchCount: 1,
    // เงิน — อ่านอย่างเดียวทั้งหมด
    payments: 1, paymentSlips: 1, paymentLog: 1, prepayments: 1, studentCharges: 1, otDaily: 1,
    parentDue: 1, financeSummary: 1, payrollConfig: 1,
    /* ผู้ปกครอง (UAT 28/11/26): หน้าแรก/จ่ายเงิน/สมุด/พัฒนาการ ส่งเป็นก้อนเดียว — มีตัวเดียวที่เส้นเร็วไม่รับ
     * ทั้งก้อนก็ไปรอ Apps Script (p50 ~10 วิ) · ทุกตัวเป็นการอ่านล้วนในเอนจิน ไม่มี route ซ้อนใน Code.gs
     * พิสูจน์ด้วย route_sweep_real --from-db (สองฝั่งอ่านฐานเดียวกัน) ก่อนเปิด */
    parentHome: 1, activeAnnouncements: 1, foodPhotos: 1, getQRCodes: 1, schoolConfig: 1,
    parentChildren: 1, studentCheckinHistory: 1, journalHistory: 1, journalInjuries: 1,
    studentVaccines: 1, growthHistory: 1, vaccineSchedule: 1, dspmStatus: 1, studentAllBands: 1,
    studentBillBase: 1, schoolDay: 1, familyProfile: 1,
    /* ครู (UAT 28/11/26): หน้าแรก p50 12.8 วิ / p90 35 วิ เพราะก้อนเดียวกันมีตัวที่เส้นเร็วไม่รับ — หน้าแรก
     * ใบลา ห้องเรียน บาดเจ็บ ขาดเรียน · การอ่านล้วนในเอนจินทั้งหมด · route_sweep_real --from-db ก่อนเปิด */
    journalDraftsPending: 1, myLeaves: 1, schedule: 1, teamPendingTimeRequests: 1, teamPendingLeaves: 1,
    pendingInjuries: 1, teamPendingOT: 1, myClassChanges: 1, myTimeRequests: 1, foodItems: 1, mealSlots: 1,
    injuryReport: 1, injuryReports: 1, leaveQuota: 1, myOT: 1, myStudents: 1, myAttendanceMonth: 1,
    ratedChildCount: 1, absenceReport: 1, foodMenu: 1,
    classCoverList: 1,  /* 30/11 วันแรก: หน้าจัดชั้นเรียนของหัวหน้าครู ยังเป็นตัวเดียวที่ดึงก้อนไปทางเดิม */
    /* 30/11 ค่ำ — หน้าจอแอดมิน (ผอ.: "แอดมินขึ้นเลย"): ทุกการอ่านที่แอดมินใช้จริง 27–30/11 ที่ยังไปทางเดิม
     * engine ล้วน 30 ตัว + route ที่ย้ายแล้ว 6 ตัว (routes.js) · ตรวจด้วย route_sweep_real --from-db บนฐานจริง
     * ที่เหลือบน Apps Script: การเขียน/ยืนยันเงิน · PIN · ล็อกอิน · SlipOK · perfSummary */
    staffMonthlyOT: 1, pendingPayments: 1, dashboard: 1, staffLeaveSummary: 1, opsPending: 1, financeTrend: 1, financeArrears: 1,
    leaveResetReminder: 1, adminTodo: 1, payrollReminderDue: 1, orphanSlips: 1, announcements: 1, adminOTList: 1,
    parentLinkDetail: 1, permMatrix: 1, parentKidsMap: 1, staffAttendanceMonth: 1, listExportedStudents: 1,
    listWithdrawals: 1, endingStudents: 1, getLeaveQuota: 1, allStudentLeaves: 1, pendingAdminTimeRequests: 1,
    billingGroups: 1, studentOtList: 1, studentLinkedParents: 1, holidayDateCheck: 1, applyInfo: 1,
    listApplications: 1, classAssessment: 1, applicationAdmin: 1,
    otCarryOver: 1, getPayslip: 1, pendingLeaves: 1, allLeaves: 1, otWaiveDays: 1, billRunLast: 1,
    billWaivers: 1, getPayNote: 1,
    /* 15/12 — การอ่านที่ยังไปทาง Apps Script และช้าที่สุดใน 14 วัน (perf_log, p50 11–14 วิ): เมนูสลิปเงินเดือนของครู
     * ประวัติใบลา/ขอลงเวลาของหัวหน้าครู · ประกัน · ข้อความเกียรติบัตร — มี route บนโฮสต์แล้ว (routes.js) หรือเป็นการอ่าน
     * ล้วนในเอนจิน · ตรวจด้วย route_sweep_real --from-db ก่อนเปิด */
    myPayslipMonths: 1, insuranceStatus: 1, certText: 1, timeRequestHistory: 1, teamLeaveHistory: 1,
    /* 16/12 — การอ่านล้วนในเอนจินที่ยังไปทาง Apps Script ใน v530–v532 (perf_log, p50 10–33 วิ): ตรวจการเช็คอิน
     * ของครู · ปฏิทินสมุดรายงานรายเดือน · ประวัติเด็ก · สมุดพก · ประเมินครู · ใบสมัครของผู้ปกครอง — ด่านเดิม
     * (ADMIN_ONLY · NOT_FOR_FAMILIES_ · FAMILY_APPLY) มาจาก Code.gs ตัวเดียวกันผ่าน server/gate.js
     * · ตรวจด้วย route_sweep_real --from-db ก่อนเปิด */
    attendanceAudit: 1, journalMonth: 1, studentProfile: 1, studentReportCard: 1, staffPerformance: 1, myApplications: 1
  };
  /* ---- การเขียนที่เส้นเร็วรับ (UAT / คืนย้าย · 2026-11-14) ------------------------------------
   *
   * งานประจำวัน W1–W3 ของ docs/FAST_HOST_WRITES_PLAN.md — ทุกตัวพิสูจน์บน staging แล้วว่าสถานะหลังเขียน
   * เท่ากับ Apps Script ทุกแถว (server/routes.js · server/write_proven.js)
   *
   * 🔴 เปิดเฉพาะเมื่อ `CONFIG.FAST_WRITES === true` **และ** `CONFIG.FAST_URL` ตั้งไว้ในรุ่นที่ปล่อย
   *    เครื่อง pilot (`atom_fast_pilot`) ไม่เปิดการเขียน — pilot ชี้ staging ขณะที่ระบบจริงยังเขียนชีต
   *    การเขียนไปอีกที่ = ข้อมูลสองชุด · รุ่นที่ใช้กันวันนี้ไม่มี FAST_WRITES จึงไม่เปลี่ยนอะไรเลย
   *    รุ่น UAT สร้างด้วย `node tools/build_web.js --uat` (ตั้ง FAST_URL + GAS_URL ของ UAT + FAST_WRITES)
   * 🔴 ทุกตัวต้องเป็น "การเขียน" ตามกฎของแอปเอง (isMutating) — ไม่งั้นตอนโฮสต์ล่มจะถูกส่งซ้ำไป
   *    Apps Script = บันทึกสองครั้ง (tools/test_fast_writes_web.js ตรวจ)
   * ไม่อยู่ที่นี่ (อยู่ Apps Script จนกว่า ผอ. เปิดทีละกลุ่ม): เงินทั้งหมด W4 · งานแอดมินที่ย้ายไป W4
   *    (`cancelLeave` · `confirmTimeRequest` · `editStaffAttendance` · OT ของแอดมิน) · และ `confirmOT`
   *    (ขั้นที่ 2 ของแอดมิน ตีราคา OT เข้าเงินเดือน — อยู่ในรายการ PIN เงิน)
   * รูปภาพ (ใบลามีไฟล์แนบ · แจ้งบาดเจ็บมีรูป) → โฮสต์ตอบ NOT_ON_FAST_HOST ก่อนบันทึก แล้วแอปส่ง Apps Script เอง */
  const FAST_WRITES = {
    // W1 — ไม่มีเงิน ไม่มี LINE
    addDepartment: 1, removeDepartment: 1, renameDepartment: 1, setLeaveQuota: 1, saveCertText: 1, saveDocInfo: 1,
    saveDspmCriteria: 1, deleteDspmCriteria: 1, editLeave: 1, editStudentLeave: 1, unlockJournal: 1,
    addAnnouncement: 1, editAnnouncement: 1, deleteAnnouncement: 1, addHoliday: 1, editHoliday: 1, removeHoliday: 1, addHolidayYear: 1,
    addBigCleaning: 1, removeBigCleaning: 1, recallJournalsMany: 1,
    addComment: 1, updateGrowth: 1, editGrowth: 1, deleteGrowth: 1, saveVaccines: 1, setAbsenceFollowup: 1,
    // W2 — ส่ง LINE
    saveTeacherReply: 1, saveParentComment: 1, studentAbsence: 1, teacherStudentLeave: 1, submitInjury: 1,
    // W3 — งานประจำวันที่ใกล้เงิน
    submitLeave: 1, approveLeave: 1, staffCheckin: 1, staffCheckout: 1, parentCheckin: 1, staffStudentCheckin: 1,
    approveOT: 1, submitTimeRequest: 1, approveTimeRequest: 1, parentEditLeave: 1, parentCancelLeave: 1,
    editStudentAttendance: 1, holidayAttendAdd: 1,
    /* 30/11 — สมุดบันทึกประจำวัน (งานเขียนที่ครูรอนานที่สุด 15–40 วินาทีต่อเด็ก) · มีรูปใหม่ = Apps Script
     * (tools/test_fast_route_journal.js + _live) */
    submitJournal: 1, submitJournalsMany: 1,
    /* 15/12 — กดอ่านกระดิ่ง 🔔 (p50 17 วิ บน Apps Script) · เขียนช่องเดียว ADMIN_INBOX.Read · ไม่มีเงิน ไม่ส่ง LINE
     * (routes.js · tools/test_fast_routes.js) */
    markNotifsRead: 1,
    /* 31/12 — ปลดล็อกสลิปเงินเดือน (8–19 วิ บน Apps Script) · นับครั้งที่ผิดใน HR:ADMIN_PIN แถว SLIP:<รหัส> · ไม่มีเงิน ไม่ส่ง LINE
     * (Password.gs · tools/test_pw_lock.js) */
    checkStaffPassword: 1
  };
  /* ---- 💰 เงินฝั่งแอดมิน W4 (v536 · 2026-12-18 · ผู้ใช้สั่ง "ย้ายคำสั่งที่เกี่ยวกับเงินไปเครื่องเร็ว") -------------
   * แยกจาก FAST_WRITES โดยตั้งใจ: งานประจำวันห้ามมีเงิน (test_fast_writes_web 7) · ตรงนี้คือเงินล้วน
   * ทุกตัวเป็น route ของ Code.gs ที่ server/routes.js รันฟังก์ชัน Apps Script ตัวจริง และพิสูจน์แบบ offline แล้วว่า
   * สถานะหลังเขียนเท่ากับ Apps Script ทุกแถว (test_fast_route_payments · _bills · _prepay · _payroll · _checkin · _pickup · _writes)
   * PIN เงินตรวจที่ applyIdentity_ ตัวเดียวกัน (server/gate.js) · โฮสต์ล่ม = ไม่ส่งซ้ำ (OFFLINE ให้ผู้ใช้ตรวจก่อน)
   * 🔴 ไม่อยู่ที่นี่: payCombined · verifySlip · adminAttachSlip · uploadSlip (Drive + SlipOK มีแต่ Apps Script) ·
   *    issueBill/generateMonthlyBills/prepay/addStudentCharge (เอนจิน · ยังไม่พิสูจน์บนฐานจริงรอบนี้) · holidayAttendSet
   * 🔴 ปิดทั้งกลุ่มได้ที่โฮสต์โดยไม่ต้องปล่อยแอปใหม่: env MONEY_FAST_OFF=1 → NOT_ON_FAST_HOST → ส่งต่อ Apps Script */
  const FAST_MONEY_WRITES = {
    // รับเงิน
    recordCashPayment: 1, payCombinedCash: 1, confirmSlip: 1, rejectSlip: 1, rejectSlips: 1, deleteSlip: 1, deleteSlips: 1,
    // บิล
    notifyBills: 1, undoBillRun: 1, deleteBill: 1,
    // ชำระล่วงหน้า
    savePrepayTiers: 1, editPrepay: 1, cancelPrepay: 1, prepayAudit: 1,
    // ยกเว้นบิล · หมายเหตุเงินเดือน (v558 · tools/test_bill_waiver.js)
    setBillWaiver: 1, removeBillWaiver: 1, savePayNote: 1,
    // เงินเดือน (contributionReset · deletePayrollRow: ดูตัวอย่างที่นี่ ยืนยันจริงโฮสต์ส่งต่อ Apps Script เพราะต้องสำรองก่อน)
    computePayroll: 1, approvePayslip: 1, adjustStaffPay: 1, payAdjustHistory: 1, markSalaryPaid: 1, recomputeContributions: 1,
    payrollDuplicates: 1, contributionReset: 1, deletePayrollRow: 1,
    // เวลา · OT ของแอดมิน · ยกเลิกใบลา
    confirmTimeRequest: 1, editStaffAttendance: 1, adminAddOT: 1, adminAddHolidayOT: 1, adminEditOT: 1, adminDeleteOT: 1,
    adminUpdateOT: 1, adminCancelOT: 1, adminRestoreOT: 1, confirmOT: 1, cancelLeave: 1
  };
  const fastWritesOn = () => CONFIG.FAST_WRITES === true && !!CONFIG.FAST_URL;
  const fastHas = a => !!FAST_ACTIONS[a] || (fastWritesOn() && (!!FAST_WRITES[a] || !!FAST_MONEY_WRITES[a]));

  const READ_ONLY = {
    // โหมดสาธิต: ถามว่าเปิดอยู่ไหม — อ่านล้วน ต้องตรงกับ READ_ONLY_ACTIONS_ ใน src/Code.gs
    demoStatus: 1,
    // absenceWatchCount มีคำว่า "absence" — ไม่ใส่ไว้ตรงนี้ เซิร์ฟเวอร์ถือเป็นการเขียนและยึดกุญแจบันทึก (BUSY ใน UAT 28/11)
    absenceWatchCount: 1,
    absenceReport: 1, journalDraftsPending: 1, paymentLog: 1, paymentSlips: 1, payments: 1, payrollConfig: 1,
    payrollReminderDue: 1, prepayTiers: 1, prepayments: 1, staffCheckinLog: 1, studentCheckinHistory: 1,
    // starts with "prepay", so the verb test calls it a write. It only asks WHICH children have
    // already paid for a month (so the bill picker can grey them out) and touches nothing. Left
    // unlisted it would take the write lock, refuse an Observer, and — because ONE flagged call
    // refuses the whole batch — take the bill screen down with it.
    prepaidStudents: 1,
    // contains "Checkout", so the verb test calls it a write; it only reads (see Code.gs)
    staffMissingCheckout: 1,
    /* 🔴 THE WHOLE-SCHOOL BACKUP, caught by the `export` verb — which is there for exportStudent,
     * a real write that stamps Status='EXPORTED'. These two touch nothing (src/Portability.gs).
     *
     * Being called writes cost the admin twice on every single page: the export fetches ~46 tables
     * in pages, and EACH page threw away the entire client cache. The school's own backup button
     * therefore left the app with nothing cached, so the next several screens went back to the
     * server — at ~3.4s a round trip, for an action whose whole point is that it reads. */
    exportManifest: 1, exportTable: 1,
    // asks what is still unset; it never writes (the repair is backfillConfig, listed in WRITES)
    onboardingCheck: 1
  };
  /**
   * The mirror: WRITES whose name does not start with a mutating verb. Missing them meant the cache
   * was NOT cleared afterwards — an admin who recorded a cash payment kept seeing the bill unpaid
   * until the cache expired — and, worse on the server, they ran without the write lock.
   * Each was confirmed against its handler (updateRow_ / appendObject_ / deleteRow).
   * Keep identical to WRITES_ACTIONS_ in src/Code.gs.
   */
  const WRITES = {
    /* v427: a head teacher takes a sent report back from the family. 'recall' is not one of the
     * mutating verbs, and a write the cache and the lock do not know about is the whole class of bug
     * WRITES exists for. Listed, not renamed — the name is the right name. */
    recallJournalsMany: 1,
    /* 🔴 backfillConfig appends rows to SCHOOL_CONFIG and starts with no mutating verb — see the
     * matching entry in WRITES_ACTIONS_ in src/Code.gs. It must bust the cache too, or the readiness
     * screen refreshes straight out of a cached reply and still shows the row as missing: the fix
     * would look as if it had done nothing. */
    backfillConfig: 1,
    /* the slip unlock counts wrong answers and locks (Password.gs) — must match Code.gs WRITES_ACTIONS_ */
    checkStaffPassword: 1,
    /* 🔴 undoBillRun / adjustStaffPay / contributionReset — ทั้งสามเขียนเรื่องเงิน และชื่อไม่ตรงกับ
     * คำกริยาใดในรายการ (พบโดย tools/audit_system.js R3, 2026-10-21) ต้องตรงกับ WRITES_ACTIONS_
     * ใน src/Code.gs เสมอ ไม่งั้นหน้าจอจะโชว์ยอดเก่าหลังกดยกเลิกรอบบิล */
    undoBillRun: 1, adjustStaffPay: 1, contributionReset: 1,
    recordCashPayment: 1, teacherStudentLeave: 1, unlockJournal: 1, unlockInjury: 1,
    adminAttachSlip: 1,   // 📎 slip rows + may mark paid — must match Code.gs WRITES_ACTIONS_
    // A parent correcting or withdrawing their own leave. Both start with "parent", so the anchored
    // verb test calls them reads — and a write the cache does not know about is a family deleting a
    // leave and going on being shown it.
    parentEditLeave: 1, parentCancelLeave: 1,
    // lending a teacher to another class for a few days — "class…" is not a mutating verb either
    classCoverAdd: 1, classCoverRemove: 1,
    adminResetPassword: 1, adminUpdateOT: 1, adminCancelOT: 1, adminRestoreOT: 1,
    pinSet: 1, pinVerify: 1, pinReset: 1, adminAddOT: 1, adminAddHolidayOT: 1, adminEditOT: 1, adminDeleteOT: 1, decideClassChange: 1, reinstallTriggers: 1,
    commentAssessment: 1,  // writes a note onto an assessment row; "comment" is not a mutating verb
    // who is expected on a closed day — none of the three starts with a mutating verb
    holidayAttendSet: 1, holidayAttendAdd: 1, holidayAttendRemove: 1,
    // an authorization code can only be spent once — a retry with a burned code turns a completed
    // sign-in into a failure the parent can do nothing about
    lineExchange: 1,
    /* A Google ID token is single-use in the same spirit: it is short-lived, and the row it writes
     * (the permanent account id, or the link itself) must be written once and deliberately, not by a
     * retry that fires while the person is still looking at the button. */
    googleExchange: 1, googleLink: 1,
    // ends every session an account holds — "sign…" is not a mutating verb, and a revoke the client
    // treated as a read would be answered from cache the next time it was asked for
    signOutEverywhere: 1
  };
  const isMutating = a => !READ_ONLY[a] && !!(WRITES[a] || MUT.test(a) || /check(in|out)|absence|payOT$|^orgMove|^unlink|^claim|^recompute/i.test(a));
  // app.js asks the same question for the Observer role, so "does this write?" has ONE answer
  window.__atomIsMutating = isMutating;
  // Safe to send again if the reply was unreadable: reads, plus auth/ping. A write is never repeated
  // — a retried payment or check-in would be worse than the error. Used by postGas (declared above,
  // but only ever CALLED after this module has finished initialising).
  const RETRY_SAFE = a => a === 'auth' || a === 'ping' || (a !== 'batch' && !isMutating(a));
  /* Writes the SERVER refuses to do twice. A second staff punch is answered ALREADY_CHECKED_IN /
   * ALREADY_CHECKED_OUT — it cannot create a duplicate row — and since v245 the app reads that as
   * the success it is and shows the real time. So these are safe to send again when a request is
   * lost in transit, and only these: the safety comes from the server's own guard, not from hoping
   * the first attempt did nothing. Nothing to do with money is here, and nothing should be added
   * without a guard on the handler to point at. */
  /* The four after the punches are the SAME four the offline outbox has been replaying since v198
   * (QUEUEABLE in app.js), each checked in its GAS handler: staffStudentCheckin updates the existing
   * row for that (student, date, type); submitJournal writes by (student, date); studentAbsence
   * returns the existing leave on a duplicate; submitAssessment clears the previous result per item
   * first. Sending one again cannot create a second row.
   *
   * They are added here because a lost reply is a WEAKER demand than the outbox: the outbox replays
   * minutes or hours later, this retries within the same second. A teacher's daily report was lost
   * twice in one week (submitJournal, 2026-08-21) and she was told to type it again.
   *
   * Everything that CREATES a row — payments, slips, bills, growth records — is deliberately absent,
   * and nothing joins this list without a guard in its handler to point at. */
  /* parentCheckin joined them in v391, and it is the one that was costing the most.
   *
   * The 16–21/09 report put it at 13% — the worst failure rate of any action a family performs, and
   * the only one on this list that had been left off. staffStudentCheckin, which writes the SAME
   * sheet for the same child on the same day, was here from the start; the parent's own door to it
   * was not, so a teacher's lost punch healed itself and a parent's did not. A parent standing at
   * the gate was simply told it failed.
   *
   * THE GUARD IT POINTS AT (handleParentCheckin, src/Parent.gs): a repeat of the same student+type
   * within CheckinDedupMinutes (10) UPDATES the existing row rather than adding one, does not
   * re-notify the teacher, and RETURNS BEFORE THE OT BLOCK — so a retried pick-up cannot charge a
   * second late fee. The retries here happen inside a second, three orders of magnitude inside that
   * window. Checked against the handler line by line before adding it, because this is the one
   * write on the list that touches money. */
  const IDEMPOTENT_WRITE = /^(staffCheckin|staffCheckout|staffStudentCheckin|parentCheckin|submitJournal|studentAbsence|submitAssessment)$/;
  /* "May this request be sent again?" — asked in THREE places (the connection never opened, the
   * reply was unreadable, the reply answered a different question) and, until now, written out
   * three times. Three copies of one rule is how a batch ends up retryable on one path and not on
   * another; it is the same mistake as "is the school open today", which cost two releases. */
  const canRepeat = body => {
    const a = body && body.action;
    const ok = x => RETRY_SAFE(x) || IDEMPOTENT_WRITE.test(String(x || ''));
    return a === 'batch'
      ? (((body.payload || {}).calls) || []).every(c => ok(c.action))
      : ok(a);
  };

  // gas mode: micro-batch all api() calls made in the same tick (e.g. a screen's Promise.all)
  // into ONE request -> one round-trip, and GAS hydrates the sheets once for the whole batch.
  let _q = [], _scheduled = false;
  function enqueueGas(action, payload) {
    return new Promise((res, rej) => { _q.push({ action, payload, res, rej }); if (!_scheduled) { _scheduled = true; Promise.resolve().then(flush); } });
  }
  // The server has told us the token is no good. Keeping it means every later call fails the same
  // way and the user is stuck on a screen that will not load — drop it so the next sign-in is clean.
  /**
   * The session expired mid-use — do not throw the user out for it.
   *
   * The token used to last exactly 12 hours from sign-in, whatever you were doing, so a teacher who
   * signed in at 07:00 was bounced to the login screen at 19:00. The server now renews a token that
   * is still in use (see renewSession_), which prevents almost all of these. For the rest — a token
   * that expired while the app was closed, or a secret that was rotated — the LINE session behind it
   * is usually still valid, so we can quietly sign in again and carry on.
   *
   * Retrying the failed call afterwards is safe even for a payment: NO_SESSION is returned by
   * dispatch_ BEFORE the handler runs, so the write it was refusing never happened.
   */
  let _reauthP = null;
  function reauth() {
    if (_reauthP) return _reauthP;                       // one attempt shared by every waiting call
    _reauthP = Promise.resolve()
      .then(() => (typeof window.__atomReauth === 'function' ? window.__atomReauth() : null))
      .then(ok => { _reauthP = null; return !!ok; })
      .catch(() => { _reauthP = null; return false; });
    return _reauthP;
  }
  const isDeadSession = e => !!(e && (e.code === 'NO_SESSION' || e.code === 'INVALID_TOKEN'));
  /* 🔐 A MONEY ACTION WITHOUT A FRESH PIN (2026-11-14, pinGate_ in Code.gs). Refused BEFORE the handler
   * runs — on Apps Script and on the fast host alike — so nothing was written and repeating the call
   * after the admin types the PIN is safe, the same argument as NO_SESSION above. One prompt is shared
   * by every call waiting on it (a batch can hold several money calls). The prompt resolves false when
   * the admin cancels; the original PIN_REQUIRED then reaches the screen as an ordinary error. */
  let _pinP = null;
  function pinConfirm() {
    if (_pinP) return _pinP;
    _pinP = Promise.resolve()
      .then(() => (typeof window.__atomPinPrompt === 'function' ? window.__atomPinPrompt() : false))
      .then(ok => { _pinP = null; return !!ok; })
      .catch(() => { _pinP = null; return false; });
    return _pinP;
  }
  /* ---- measure what the user WAITED for, not what the clock did ---------------------------------
   *
   * A request that is in flight when the phone is locked, or the app is switched away from, does not
   * settle until the app comes back. The wall clock keeps running the whole time, so the row we
   * recorded said the call took as long as the user was away. That is how "leaves p50=5ms
   * p95=407.2s" got into the report: almost every open of that screen was instant, and one person
   * opened it and put their phone in their pocket for seven minutes.
   *
   * It is not a harmless outlier. p95 is exactly the number we use to decide what to fix, and a
   * report about to be used to judge whether Phase 1 worked must not be measuring pocket time. So
   * the clock only runs while the app is on screen; a call made entirely in the background (a
   * heartbeat is not — those are suppressed — but a save queued offline can be) records the real
   * work, not the wait for the user to come back.
   */
  let _hidTotal = 0, _hidAt = 0;
  try { if (typeof document !== 'undefined' && document.hidden) _hidAt = Date.now(); } catch (e) {}
  const hidNow = () => _hidTotal + (_hidAt ? Date.now() - _hidAt : 0);
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (!_hidAt) _hidAt = Date.now(); }
      else if (_hidAt) { _hidTotal += Date.now() - _hidAt; _hidAt = 0; }
    });
  } catch (e) {}
  // start a stopwatch that only advances while the app is visible
  function awakeTimer() { const t0 = Date.now(), h0 = hidNow();
    return () => Math.max(0, (Date.now() - t0) - (hidNow() - h0)); }
  window.__atomAwakeTimer = awakeTimer;   // app.js times a screen with the same clock

  /* ENDED is not a dead session — it is a live session belonging to somebody who no longer works
   * here. The server refuses EVERY request from them (applyIdentity_), so without this the app would
   * fill with red errors and look broken instead of closed. Handed to the app once, which signs them
   * out and says what happened; the token is dropped here so nothing keeps retrying with it. */
  const dropDeadSession = e => {
    if (isDeadSession(e)) window.__atomClearSession();
    else if (e && e.code === 'ENDED') {
      window.__atomClearSession();
      try { if (window.__atomEnded) window.__atomEnded(e.message); } catch (x) {}
    }
    /* NOT_STARTED is the mirror of ENDED and is handled the opposite way: the session is KEPT.
     * Somebody whose first day is next week has a perfectly good account — they simply may not do
     * the job yet, and they still need to set their password and fill in their profile. So it is
     * handed to the app to swap the screen, and nothing is signed out. */
    else if (e && e.code === 'NOT_STARTED') {
      try { if (window.__atomNotStarted) window.__atomNotStarted(e.message); } catch (x) {}
    }
    /* ...and the third of the same family (v393). ลาชั่วคราว is the most clearly temporary of them:
     * the person works here, is coming back on a known date, and their account is fine. Session
     * KEPT, like NOT_STARTED — signing somebody out for being on maternity leave would be absurd,
     * and they would only sign straight back in. */
    else if (e && e.code === 'PAUSED') {
      try { if (window.__atomPaused) window.__atomPaused(e.message); } catch (x) {}
    }
  };
  function flush() {
    const q = _q; _q = []; _scheduled = false;
    // Phase 0: time every round trip. t0 is taken here, so what we measure is exactly what the
    // user waits for — queueing, network, GAS hydration and the handler, all of it.
    const took = awakeTimer();   // counts only the time the app was actually on screen
    if (q.length === 1) { // single call → no batch wrapper
      postGas({ action: q[0].action, payload: q[0].payload })
        .then(j => { if (!j.ok) { const e = new Error(j.error.message); e.code = j.error.code; throw e; } PERF.api(q[0].action, took(), 1, '', 1); q[0].res(j.data); })
        .catch(e => { PERF.api(q[0].action, took(), 0, (e && e.code) || 'ERR', 1); dropDeadSession(e); q[0].rej(e); });
      return;
    }
    postGas({ action: 'batch', payload: { calls: q.map(c => ({ action: c.action, payload: c.payload })) } })
      .then(j => {
        if (!j.ok) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
        // Results are matched to calls BY POSITION. If the reply is not the array we expect, calling
        // .forEach on it threw "data.forEach is not a function" and took the whole screen down with a
        // message nobody can act on. Send each call again on its own instead — one extra round trip,
        // but the screen loads and any genuine per-call error is reported properly.
        // Results are matched to calls BY POSITION, so a reply with the wrong NUMBER of entries is
        // just as dangerous as one that is not an array: every call after the gap would be handed
        // another action's data, which is exactly what "x.map is not a function" looks like. Short
        // of that, the tail of the batch would hang forever on a screen stuck at "กำลังโหลด…".
        if (Array.isArray(j.data) && j.data.length !== q.length) {
          PERF.err('batchLength', 'got ' + j.data.length + ' for ' + q.length +
            ' [' + q.map(c => c.action).slice(0, 6).join(' ') + ']');
          q.forEach(c => {
            const t1 = awakeTimer();
            postGas({ action: c.action, payload: c.payload })
              .then(r => { if (!r.ok) { const e = new Error(r.error.message); e.code = r.error.code; throw e; } PERF.api(c.action, t1(), 1, 'RESENT', 1); c.res(r.data); })
              .catch(e => { PERF.api(c.action, t1(), 0, (e && e.code) || 'ERR', 1); dropDeadSession(e); c.rej(e); });
          });
          return;
        }
        if (!Array.isArray(j.data)) {
          try { console.error('batch reply was not an array', j); } catch (x) {}
          // This is the v186 incident. It is rare and we could not reproduce it — so record every
          // occurrence with its shape, which is what finally identifies the trigger.
          // The first version of this recorded the OUTER keys, which are always "ok,data" and told us
          // nothing. What identifies the trigger is the INNER shape and which calls were in the batch.
          PERF.err('batchShape', 'data=' + (j.data === null ? 'null' : typeof j.data) +
            (j.data && typeof j.data === 'object' ? ' inner=' + Object.keys(j.data).slice(0, 6).join(',') : '') +
            ' n=' + q.length + ' [' + q.map(c => c.action).slice(0, 6).join(' ') + ']');
          q.forEach(c => {
            const t1 = awakeTimer();
            postGas({ action: c.action, payload: c.payload })
              .then(r => { if (!r.ok) { const e = new Error(r.error.message); e.code = r.error.code; throw e; } PERF.api(c.action, t1(), 1, 'RESENT', 1); c.res(r.data); })
              .catch(e => { PERF.api(c.action, t1(), 0, (e && e.code) || 'ERR', 1); dropDeadSession(e); c.rej(e); });
          });
          return;
        }
        const ms = took(), n = q.length;
        j.data.forEach((r, i) => { if (r && r.ok) { PERF.api(q[i].action, ms, 1, '', n); q[i].res(r.data); } else { const e = new Error(r && r.error ? r.error.message : 'batch error'); e.code = r && r.error ? r.error.code : 'INTERNAL'; PERF.api(q[i].action, ms, 0, e.code, n); dropDeadSession(e); q[i].rej(e); } });
      })
      .catch(e => { const ms = took(), n = q.length; dropDeadSession(e); q.forEach(c => { PERF.api(c.action, ms, 0, (e && e.code) || 'ERR', n); c.rej(e); }); });
  }

  /* ---- response-shape guard ------------------------------------------------------------------
   * A reply that arrives as an object where the screen expects a list crashes it with
   * "x.map is not a function" — around a dozen people hit exactly that on the home screen last
   * week, and saw a message about JavaScript instead of their child's information.
   *
   * The cause is still unproven, so this does not assume one. It REMEMBERS the shape each action
   * returned last time and, when a reply disagrees, simply ASKS AGAIN. If the second reply is the
   * expected list the damage happened in transit and has now been repaired without anyone noticing;
   * if it disagrees the same way twice the action genuinely changed shape, which is accepted and
   * remembered. Either way the real shape is recorded, so the next speed report can identify the
   * trigger that months of guessing could not.
   *
   * It can only ever cost one extra round trip, and only for an action that has already been seen
   * returning something else — so it cannot break a screen that works today.
   */
  const _shape = new Map();
  const shapeOf = d => Array.isArray(d) ? 'list' : (d && typeof d === 'object' ? 'object' : 'value');
  const shapeNote = d => shapeOf(d) === 'object' ? ' keys=' + Object.keys(d || {}).slice(0, 6).join(',') : (d === null ? ' (null)' : '');
  function guarded(action, payload) {
    // An expired session is recoverable: sign in again behind the scenes and repeat the call. Safe
    // for a write too — NO_SESSION is refused before the handler runs, so nothing was written.
    /* An expired session is recoverable: sign in again behind the scenes and repeat the call. Safe
     * for a write too — NO_SESSION is refused before the handler runs, so nothing was written.
     *
     * It already worked. What did NOT work was SAYING so: the first attempt was recorded as a
     * failure and the recovery was invisible, so a day's log showed "NO_SESSION ×10" across seven
     * actions — all of them one morning's silent re-login that no teacher ever saw — and we spent
     * time hunting a problem that had already fixed itself. A recovered failure is now marked as
     * such, so the report can tell "broke and healed" from "broke". */
    const send = () => enqueueGas(action, payload).catch(e => {
      if (e && e.code === 'PIN_REQUIRED') {
        return pinConfirm().then(ok => {
          if (!ok) throw e;
          return enqueueGas(action, payload).then(d => { PERF.mark('pinOk', action, 0); return d; });
        });
      }
      if (!isDeadSession(e) || action === 'auth') throw e;
      return reauth().then(ok => {
        /* LINE CANNOT VOUCH FOR THEM EITHER — say so instead of painting a red error.
         *
         * This was survivable while a session lasted twelve hours and was always minted moments
         * earlier by a LINE hand-off that had just succeeded. It is not survivable now: the app
         * opens from its own stored token without going near LINE, so "the token is dead and LINE
         * will not replace it" — expired while the app was closed, or revoked from another device —
         * is a real way to arrive on a working screen with no session behind it. Left alone the
         * screen would fill with ต้องเข้าสู่ระบบใหม่ and look broken rather than signed out. */
        if (!ok) { try { if (window.__atomSignedOut) window.__atomSignedOut(); } catch (x) {} throw e; }
        return enqueueGas(action, payload).then(d => { PERF.mark('healed', action, 0); return d; });
      });
    });
    return send().then(d => {
      const got = shapeOf(d), prev = _shape.get(action);
      /* null is NOT a shape — it is "nothing yet", and it is a normal answer.
       *
       * getJournal returns null until the teacher writes the entry and an object afterwards; the
       * same is true of getPayslip since v215. Treating null as a shape made every one of those a
       * "shape changed" alarm: 237 of the 240 rows in the 2026-08-11 report, from 34 people, none
       * of them a fault — and they buried the ones that were. So a null neither reports nor
       * overwrites what this action is known to return.
       *
       * The ONE exception is a reply that was a LIST and came back null: that is the reply a screen
       * .maps over, and it is exactly the crash this guard exists to catch. It falls through.
       */
      if (d === null && prev !== 'list') return d;
      if (prev === undefined) { _shape.set(action, got); return d; }
      if (prev === got) return d;
      PERF.err('shapeChanged', action + ' was ' + prev + ' now ' + got + shapeNote(d));
      // Only a reply that LOST its list shape can crash a screen; anything else is just recorded.
      if (prev !== 'list') { _shape.set(action, got); return d; }
      // NEVER re-send a write. The reply is only being re-asked for because it looked wrong, and a
      // repeated payment or check-in is far worse than a screen that fails honestly. Same rule as
      // postGas's RETRY_SAFE, for the same reason.
      if (isMutating(action)) { _shape.set(action, got); return d; }
      return enqueueGas(action, payload).then(d2 => {
        if (shapeOf(d2) === 'list') { PERF.err('shapeRepaired', action + ' — second reply was the expected list'); return d2; }
        _shape.set(action, shapeOf(d2)); return d2;      // twice in a row: it really did change
      });
    });
  }

  // stale-while-revalidate: refetch a cached read in the background; re-render only if it changed.
  const _inflight = new Set(); let _renderT = null;
  function scheduleRender() { clearTimeout(_renderT); _renderT = setTimeout(() => { try { if (window.__atomRevalidate) window.__atomRevalidate(); } catch (e) {} }, 150); }
  function revalidate(ck) {
    if (_inflight.has(ck)) return; _inflight.add(ck);
    const i = ck.indexOf('|'); const action = ck.slice(0, i); let payload = {};
    try { payload = JSON.parse(ck.slice(i + 1) || '{}'); } catch (e) {}
    guarded(action, payload).then(d => { const prev = _rc.get(ck); rcSet(ck, d);
      if (!prev || JSON.stringify(prev.data) !== JSON.stringify(d)) scheduleRender(); })
      .catch(() => {}).then(() => _inflight.delete(ck));
  }
  /* The heartbeat used to refresh EVERY cached entry, every minute, forever — including the class
   * list, the price list and the payroll config, none of which change while someone watches a screen.
   * An app left open all morning therefore made 15–25 requests a minute, and since Apps Script runs
   * one execution at a time per user, everything else queued behind them.
   *
   * Two limits now, and both have to be passed:
   *   IN USE   — the key was read by a screen in the last few minutes. Cached answers for screens
   *              nobody is looking at are left alone; they refresh the moment that screen is opened.
   *   DUE      — the answer is older than what that action is actually good for (ttlOf).
   * `_touched` is bounded by the number of distinct reads the app makes, and pruned with the cache. */
  const _touched = new Map();
  const ACTIVE_WINDOW = 5 * 60000;
  function revalidateDue(now) {
    now = now || Date.now();
    _rc.forEach((e, ck) => {
      const used = _touched.get(ck) || 0;
      if (now - used > ACTIVE_WINDOW) return;                       // no screen is showing this
      if (!rcSameDay(e)) { revalidate(ck); return; }                // yesterday's answer — always refresh
      if (now - e.t < ttlOf(ck.slice(0, ck.indexOf('|')))) return;  // still good
      revalidate(ck);
    });
  }
  /* A screen that sits untouched — a teacher watching the drop-off list — reads its data once and
   * would age out of the window while they are still looking straight at it. Any real interaction
   * says "I am still here": the keys that screen most recently read are marked in use again. It is
   * capped at the working set of one screen, so this cannot drift back into refreshing everything. */
  const ACTIVE_SET = 12;
  function bumpActive() {
    const now = Date.now();
    [..._touched.entries()].sort((a, b) => b[1] - a[1]).slice(0, ACTIVE_SET)
      .forEach(([ck]) => _touched.set(ck, now));
  }
  // coming back to the app is the one moment a person EXPECTS a refresh — but still only of what
  // they are looking at, and still only if it is due
  function revalidateAll() { bumpActive(); revalidateDue(); }

  /* ---- re-warm after a write --------------------------------------------------------------
   * A write has to throw the cache away — showing a check-in that has just been undone would be
   * far worse than any delay. But the cache does not have to STAY empty, and until now it did: in
   * a nursery morning a teacher writes constantly, so every screen afterwards went back to waiting
   * on a server that takes seconds to answer.
   *
   * So the entries the user was actually using are fetched again, in ONE batched request, while
   * they are still looking at the result of their write. It is capped, debounced so a burst of
   * check-ins costs one refill rather than ten, and it deliberately does NOT offer the "new data"
   * bar — nothing on screen has changed under the user, the cache is simply full again.
   */
  const REWARM_MAX = 10, REWARM_WAIT = 1200;
  let _rewarmT = null, _rewarmKeys = [];
  const rcRecentKeys = () => [..._rc.entries()].sort((a, b) => b[1].t - a[1].t).map(e => e[0]);
  function rewarmLater(keys) {
    _rewarmKeys = [...new Set(_rewarmKeys.concat(keys))];
    clearTimeout(_rewarmT);
    _rewarmT = setTimeout(() => {
      const ks = _rewarmKeys.slice(0, REWARM_MAX); _rewarmKeys = [];
      ks.forEach(ck => {
        if (_rc.has(ck) || _inflight.has(ck)) return;         // already back, or on its way
        _inflight.add(ck);
        const i = ck.indexOf('|'); let payload = {};
        try { payload = JSON.parse(ck.slice(i + 1) || '{}'); } catch (e) {}
        guarded(ck.slice(0, i), payload).then(d => rcSet(ck, d)).catch(() => {}).then(() => _inflight.delete(ck));
      });
    }, REWARM_WAIT);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (!document.hidden && CONFIG.MODE === 'gas') revalidateAll(); });
    // a tap or a keystroke says the person is still on this screen — it does NOT fetch anything by
    // itself, it only keeps that screen's data inside the refresh window
    ['pointerdown', 'keydown'].forEach(ev => { try { document.addEventListener(ev, bumpActive, { passive: true }); } catch (e) {} });
    // the heartbeat now costs nothing on a quiet screen: it refreshes only what is BOTH in use and
    // past what that action is good for (revalidateDue), instead of every cached key every minute
    setInterval(() => { if (!document.hidden && CONFIG.MODE === 'gas') revalidateDue(); }, 60000);
  }

  window.api = function (action, payload, opts) {
    payload = payload || {};
    if (CONFIG.MODE === 'gas') {
      if (action === 'auth') {                                                          // capture the session token; never cache auth
        return enqueueGas(action, payload).then(keepToken);
      }
      // write → throw away what it could have changed, then quietly fill it again so the next
      // screen is instant instead of waiting on the server all over again.
      // keepToken because the sign-in EXCHANGES live here: they are writes (an authorization code or
      // a Google credential must never be retried) and they are also what hands back the session.
      if (isMutating(action)) { const was = rcRecentKeys(); rcClearFor(action); return guarded(action, payload).then(d => { rewarmLater(was); return keepToken(d); }); }
      const ck = action + '|' + JSON.stringify(payload);
      // opts.fresh: never serve a possibly-stale cached value — always fetch (still populates the cache).
      // Used for time-sensitive reads like the announcement popup, where a stale empty must not suppress it.
      if (opts && opts.fresh) return guarded(action, payload).then(d => { rcSet(ck, d); return d; });
      const hit = _rc.get(ck);
      _touched.set(ck, Date.now());   // this key is in USE — the heartbeat only refreshes these
      if (hit && rcSameDay(hit)) {                                                      // local-first: paint instantly
        PERF.hit();
        if (Date.now() - hit.t >= ttlOf(action)) revalidate(ck);                        // stale → refresh in background
        return Promise.resolve(hit.data);
      }
      PERF.miss();
      return guarded(action, payload).then(d => { rcSet(ck, d); return d; });          // first time → must fetch
    }
    return mockHandlers().then(H => new Promise((res, rej) => setTimeout(() => {
      try { const h = H[action]; if (!h) { const e = new Error('ไม่รู้จัก action: ' + action); e.code = 'UNKNOWN_ACTION'; throw e; } res(h(payload)); }
      catch (e) { rej(e); }
    }, 110)));
  };

  /* THE NAME OF WHAT FAILED, CARRIED ON THE ERROR ITSELF.
   *
   * Asked 2026-10-07: "หากมีการ Error ให้แสดงเป็น pop-up ค้าง". A pop-up that must be dismissed is
   * right for a SAVE that did not happen and wrong for a badge that did not load — and on live, with
   * a p95 of 32 seconds, the second kind is most of them. So err() has to tell the two apart, and the
   * only thing that answers it is the action's name.
   *
   * Nothing below here built the error (eleven places do, across three transports), so there was
   * nowhere for err() to read it from and every failure looked alike. Stamped at the ONE door every
   * call goes through instead of at each of those eleven.
   *
   * Never overwritten: a call that already arrived carrying a name keeps it, so a wrapper deeper in
   * cannot relabel somebody else's failure as its own.
   */
  const _apiNamed = window.api;
  window.api = function (action, payload, opts) {
    return _apiNamed(action, payload, opts).catch(e => {
      if (e && typeof e === 'object' && !e.action) {
        try { e.action = action; e.mutating = isMutating(action); } catch (_) {}
      }
      throw e;
    });
  };
})();
