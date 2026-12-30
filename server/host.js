/**
 * server/host.js — เอนจินตัวเดิม วิ่งบน Postgres หลัง HTTP ธรรมดา
 *   node server/host.js                 (ต้องมี secrets/supabase.env)
 *   PORT=8787 node server/host.js
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * สัปดาห์ที่ 1 ของ docs/SPEED_FIRST_PLAN.md
 *
 * เหตุผลทั้งหมดของไฟล์นี้อยู่ในตัวเลขที่วัดไว้ 07/10 บนระบบจริง:
 *
 *     request ที่ p50 = 7.4s  →  อ่านข้อมูลจริง 416ms (5.6%)  ·  ค่าเดินทาง 6,984ms (94.4%)
 *
 * **ที่ช้าไม่ใช่ที่เก็บข้อมูล** · ย้ายฐานข้อมูลอย่างเดียวได้ 5.6%
 * สิ่งที่ต้องย้ายคือ **ที่ request ไปลง** — ซึ่งคือไฟล์นี้
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * 🔴 ไม่มีการเขียน handler ใหม่แม้แต่ตัวเดียว
 *
 * `createAtomAPI` ตัวเดียวกับที่ GAS ใช้ ทำงานกับ `M` ที่ `pg_engine` ป้อนมาจาก Postgres
 * (พิสูจน์แล้วด้วย 101 ชุดทดสอบใน Phase 2.3) · ถ้าเขียน handler เป็น SQL/View ใหม่
 * จะได้สองสำนวนที่ตอบไม่ตรงกัน ซึ่งเป็นบั๊กที่โปรเจ็กต์นี้เจอซ้ำมาหลายรอบแล้ว
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * 🔴 ยังไม่ครบ และต้องไม่ถูกอ่านว่าครบ — ดูท้ายไฟล์
 */
'use strict';
/* 🔴 the school's clock, before anything reads the time — see the Dockerfile. Set here as well so that
 * a host started by hand, or an image built without that line, is not silently seven hours out. */
process.env.TZ = 'Asia/Bangkok';
const http = require('http');
const path = require('path');
/* 🔌 one pool per instance (2026-11-14) — tools/pg_lib.js acquire(). Never connect() here: that one
 * opens a fresh TLS login per request and ends the process when the database cannot be reached. */
const { acquire } = require(path.join(__dirname, '..', 'tools', 'pg_lib.js'));
const PG = require(path.join(__dirname, '..', 'tools', 'pg_engine.js'));
const { createAtomAPI } = require(path.join(__dirname, '..', 'webapp', 'engine.js'));
const { verifySession, parseEpochs, epochOf, SESSION_EPOCH_KEY } = require(path.join(__dirname, 'session.js'));
const GATE = require(path.join(__dirname, 'gate.js'));
const { WRITE_PROVEN } = require(path.join(__dirname, 'write_proven.js'));
const ROUTES_PORT = require(path.join(__dirname, 'routes.js'));
const LINE = require(path.join(__dirname, 'line_send.js'));
/* derived keys GasEngine persists, and the writer that does the same here (see pg_engine) */
const DERIVED_WRITERS = { payrollConfig: PG.writePayrollConfig };
/* ...and the sheet each one lands in — its cache version is bumped with the write (DbPg.gs CACHE VERSIONS) */
const DERIVED_SHEETS = { payrollConfig: 'PAYROLL_CONFIG' };

const PORT = Number(process.env.PORT || 8787);
const SECRET = process.env.SESSION_SECRET || '';
const TENANT = process.env.TENANT_ID || '';

/* ── อะไรบ้างที่ต้องโหลด ────────────────────────────────────────────────────────────────
 * GAS ใช้ lazy getter — collection ถูกอ่านตอนที่ handler แตะมันเท่านั้น (hydrateLazy_)
 * ที่นี่ทำแบบนั้นไม่ได้ตรง ๆ เพราะ hydrate เป็น async แต่ handler เป็น sync
 *
 * 🔴 สัปดาห์นี้จึงโหลดทั้งหมดก่อน **แล้ววัด** ไม่ใช่เดาแล้วปรับ
 * ถ้าวัดแล้วเกินเป้า ค่อยแก้ — และตอนนั้นจะรู้ว่าต้องแก้ตรงไหนเพราะมีตัวเลข
 * (ของที่โตเร็วที่สุดคือ journals 1.36MB และ checkinStudent 537KB — สองตัวนี้คือที่ที่จะเจ็บก่อน) */
const ALL_KEYS = Object.keys(PG.COLLECTIONS);
/* 💸 this process's copy of the tables, keyed by cache_version (tools/pg_engine.js hydrateFast). HYDRATE_CACHE_OFF=1
 * turns it off without a code change — every request then reads every table again, as before 2026-12-13. */
const HYDRATE_CACHE = process.env.HYDRATE_CACHE_OFF === '1' ? null : PG.makeHydrateCache();
/* 💸 THE LOCKED PASS MAY USE THE COPY — FOR THESE TABLES ONLY (2026-12-18). Every write runs twice: unlocked, then
 * under the school's lock, and the locked pass read EVERY table from the database. pg_stat_statements 16–18 Dec:
 * daily_journal and checkin_student whole, ~320 times each in 40 h — a parent's pick-up re-read every journal
 * since July. Under the lock the versions are read AFTER the lock is held, and every writer bumps its version
 * before it lets go of that lock (this host in its transaction · DbPg.gs pgWriteLock_ before unlock), so a copy
 * whose version still matches is what the database holds.
 *   · only the big tables that decide no money and no identity are listed — everything else stays fresh
 *   · a table the request MAY write (WRITE_PROVEN · routes.js engine/writes/appends/deletes) is always fresh
 *   · LOCK_CACHE_OFF=1 puts the locked pass back on the database without a code change */
const LOCK_CACHE_OK = new Set(['journals', 'checkinStudent', 'activityLog', 'studentLeaves', 'assessments']);
const LOCK_CACHE_OK_SHEETS = new Set(['DAILY_JOURNAL', 'CHECKIN_STUDENT', 'ACTIVITY_LOG', 'LEAVE_REQUEST_STD',
  'DSPM_ASSESSMENT', 'CHECKIN_STAFF', 'ADMIN_INBOX', 'ANNOUNCEMENTS']);
const LOCK_CACHE = process.env.LOCK_CACHE_OFF !== '1';
/* 💰 W4 money and admin-pay routes the app sends here since v536 — the switch above handle() turns them all back
 * to Apps Script. Every PIN_MONEY action ported in routes.js, plus the admin's non-PIN steps that decide pay. */
const MONEY_FAST_OFF = process.env.MONEY_FAST_OFF === '1';
const MONEY_W4 = new Set(['recordCashPayment', 'payCombinedCash', 'confirmSlip', 'rejectSlip', 'rejectSlips', 'deleteSlip',
  'deleteSlips', 'notifyBills', 'undoBillRun', 'deleteBill', 'savePrepayTiers', 'editPrepay', 'cancelPrepay', 'setBillWaiver', 'removeBillWaiver', 'savePayNote',
  'prepayAudit', 'computePayroll', 'approvePayslip', 'adjustStaffPay', 'payAdjustHistory', 'markSalaryPaid',
  'recomputeContributions', 'payrollDuplicates', 'contributionReset', 'deletePayrollRow', 'confirmTimeRequest',
  'editStaffAttendance', 'adminAddOT', 'adminAddHolidayOT', 'adminEditOT', 'adminDeleteOT', 'adminUpdateOT',
  'adminCancelOT', 'adminRestoreOT', 'confirmOT', 'cancelLeave']);
/* which collections the locked pass must read from the database for these calls (exported for the test) */
function lockFresh(callsIn) {
  const may = new Set(), sheets = new Set(ROUTES_PORT.writable(callsIn));
  callsIn.forEach(a => { (WRITE_PROVEN[a] || []).forEach(k => may.add(k)); if (ROUTES_PORT.has(a)) ROUTES_PORT.engineWrites(a).forEach(k => may.add(k)); });
  return ALL_KEYS.filter(k => !LOCK_CACHE_OK.has(k) || may.has(k) || sheets.has(PG.COLLECTIONS[k].sheet));
}

/* action ที่พิสูจน์แล้วว่าโหลดเฉพาะวันนี้แล้วตอบเหมือนเดิม — ดู tools/test_narrow_safe.js
 * ลืมใส่ = ช้าเท่าเดิม (ยอมได้) · ใส่ผิด = คำตอบขาดข้อมูลย้อนหลัง (ยอมไม่ได้) */
const NARROW_SAFE = {
  classList: 1, listStudents: 1, listStaff: 1, listParents: 1, listClasses: 1, listDepartments: 1,
  listStaffGroups: 1, getPlans: 1, prepayTiers: 1, holidays: 1, holidayYearPlan: 1, bigCleaningDays: 1,
  getJournal: 1, journalStatus: 1, studentAlerts: 1, notifications: 1, holidayAttendList: 1,
  staffSelf: 1, myAttendanceToday: 1, myHolidayOTNext: 1, teacherClassAttendance: 1,
  staffMissingCheckout: 1, myClassCover: 1, injuryAlerts: 1,
  /* 🔴 NOT absenceWatchCount (removed 2026-11-17, real-data route sweep): since 15 Nov it counts only the
   * days away AFTER a child's LAST check-in, so it needs check-in history — on today's check-ins alone the
   * real school's badge read 0 to follow up where Apps Script said 1 (and 6 away where it said 4).
   * test_narrow_safe's fixture has no absences, so both sides were 0 and it stayed green. */
  payments: 1, paymentSlips: 1, paymentLog: 1, prepayments: 1, studentCharges: 1, otDaily: 1,
  parentDue: 1, financeSummary: 1, payrollConfig: 1
};

/* ── 🔒 WHO MAY CALL FROM A BROWSER (2026-11-13) ────────────────────────────────────────────────
 * Only the app's own pages. `*` was right while this answered fabricated data to a speed test; it is
 * not right for children's records. The list is the school's two homes — GitHub Pages today, the
 * domain DOMAIN_MOVE.md moves to — and the Android app is a Trusted Web Activity, so it arrives with
 * the same origin as the website (docs/ANDROID_APK.md). LINE's in-app browser loads the same page.
 *
 *   Origin on the list   → answered, with that one origin echoed back (never `*`) and Vary: Origin
 *   Origin NOT on it     → 403 BAD_ORIGIN before the body is read — no session check, no database
 *   no Origin at all     → answered without CORS headers: a server or a test, not a browser page.
 *                          The session token still decides everything, exactly as before.
 *
 * ALLOWED_ORIGINS (comma list) replaces the default — Cloud Run sets it; nothing else needs to. */
const DEFAULT_ORIGINS = ['https://legeant04-dot.github.io', 'https://atomnurseryapp.com', 'https://www.atomnurseryapp.com'];
const ALLOWED_ORIGINS = new Set(String(process.env.ALLOWED_ORIGINS || DEFAULT_ORIGINS.join(','))
  .split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean));
function corsFor(req) {
  const o = String((req && req.headers && req.headers.origin) || '').trim();
  if (!o) return { state: 'none' };
  return ALLOWED_ORIGINS.has(o.toLowerCase()) ? { state: 'ok', origin: o } : { state: 'bad', origin: o };
}

const jsonOut = (res, obj, status) => {
  /* 🔴 `__id` NEVER LEAVES THE HOST. It is the Postgres row id pg_engine puts on every row so persist
   * can update in place; Apps Script has no such field, so a handler that returns a row (classList,
   * addComment …) answered with an extra uuid — a different answer from live, and an internal key
   * handed to every phone. Found by test_fast_host_writes_live comparing replies with GAS. */
  const s = JSON.stringify(obj, (k, v) => (k === '__id' ? undefined : v));
  res.writeHead(status || 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(s),
    /* เบราว์เซอร์เรียกข้ามโดเมน — เฉพาะหน้าเว็บของแอปเท่านั้น (corsFor ข้างบน) */
    ...(res.atomOrigin ? { 'access-control-allow-origin': res.atomOrigin, 'access-control-allow-headers': 'content-type',
                           'access-control-allow-methods': 'POST, GET, OPTIONS' } : {}),
    'vary': 'Origin',
    'cache-control': 'no-store'
  });
  res.end(s);
};

/** ซองคำตอบต้องเหมือน Code.gs ทุกตัวอักษร ไม่งั้น api.js อ่านไม่ออก */
const reply = (res, action, o) => jsonOut(res, Object.assign({ a: action }, o));

/* 🧊 the switch src/Freeze.gs sets — same words as Apps Script so the app shows one message */
const WRITE_FROZEN_MSG = 'ระบบกำลังปรับปรุงชั่วคราว — ดูข้อมูลได้ตามปกติ แต่ยังบันทึกไม่ได้ กรุณาลองใหม่ภายหลัง';
const isFrozen = cfg => String((cfg && cfg.WriteFreeze) || '').trim().toLowerCase() === 'on';

/* 🔒 A CLOSED ROUTE THAT WAS CALLED IS WRITTEN DOWN (2026-11-13) — the same row Code.gs dispatch_ and
 * GasEngine handleBatch write: ('system', 'CLOSED_ROUTE_CALLED', 'API', action[+' (batch)']). Those
 * calls are somebody trying doors that no screen opens (getConfig handed out the SlipOK key once), and
 * the audit log is where the school would see it. This host answered UNKNOWN_ACTION and wrote nothing,
 * so probing over the fast path left no trace at all.
 * AFTER the answer, on its own connection, and never an error: auditing must not break a request
 * (Audit.gs's rule). Only a signed session reaches here — a stranger without a token is refused first
 * and cannot fill the log. */
async function auditClosed_(tenant, list) {
  if (!list || !list.length) return;
  let c, h, bad = false;
  try {
    h = await acquire(); c = h.client;
    await PG.applySheetOps(c, tenant, list.map(a => ({ op: 'insert', sheet: 'AUDIT_LOG',
      row: { Timestamp: new Date(), UserID: 'system', Action: 'CLOSED_ROUTE_CALLED', TableName: 'API', RecordID: a } })));
    await PG.bumpCacheVersions(c, tenant, ['AUDIT_LOG']);
  } catch (e) { bad = true; try { console.log('AUDIT FAIL (closed route): ' + ((e && e.message) || e)); } catch (x) {} }
  finally { if (h) h.release(bad); }
}

/* ── 🔑 SIGN-IN: ASK LINE WHO THIS TOKEN BELONGS TO (2026-12-01) ─────────────────────────────────
 * Src/Line.gs verifyLineAccessToken_, the same endpoint and the same reading of it: 200 → the profile,
 * anything else → not verified (handleAuth then answers INVALID_TOKEN, exactly as Apps Script does).
 * A network failure or a timeout is NOT "invalid" — that would sign a real person out because LINE was
 * slow — so it answers `down` and the app asks Apps Script instead (NOT_ON_FAST_HOST).
 * `LINE_PROFILE_FETCH` is replaceable for the tests only; nothing in production sets it. */
const LINE_PROFILE_API = 'https://api.line.me/v2/profile';
let lineProfileFetch = (tok) => fetch(LINE_PROFILE_API, { headers: { Authorization: 'Bearer ' + tok }, signal: AbortSignal.timeout(6000) });
async function lineProfileOf(tok) {
  try {
    const r = await lineProfileFetch(tok);
    if (r.status >= 500 || r.status === 429) return { down: true };
    if (r.status !== 200) return { profile: null };
    const p = JSON.parse(await r.text());
    if (!p || !p.userId) return { profile: null };
    return { profile: { userId: p.userId, displayName: p.displayName, pictureUrl: p.pictureUrl } };
  } catch (e) { return { down: true }; }
}
const notHere = (res, action, why) => reply(res, action, { ok: false, error: { code: 'NOT_ON_FAST_HOST', message: why } });

async function handle(req, res, body) {
  const t0 = Date.now();
  let msg;
  try { msg = JSON.parse(body || '{}'); } catch (e) { msg = {}; }
  const action = String(msg.action || '');
  const payload = msg.payload || {};

  if (!action) return reply(res, '', { ok: false, error: { code: 'NO_ACTION', message: 'ไม่ได้ระบุ action' } });

  /* ── ใครเป็นคนถาม ──────────────────────────────────────────────────────────────────
   * 🔴 ตรวจก่อนแตะฐานข้อมูล · ~1ms และไม่ต้องคิวรีอะไรเลย
   * ดู server/session.js ว่าทำไมถึงเป็นแบบนี้ได้ */
  let sess = verifySession(msg.token, SECRET);

  /* 🔑 THE ONE PUBLIC DOOR HERE: `auth`, on its own (never inside a batch), with a LINE token.
   * Whatever token came with it is ignored — a sign-in decides identity from LINE alone, as on Apps Script.
   * Every other public action (lineExchange, Google …) still goes to Apps Script. */
  let authCtx = null;
  if (action === 'auth') {
    if (!TENANT || !SECRET) return notHere(res, action, 'host has no tenant/secret for sign-in');
    if (!payload.accessToken) {
      /* the ROUTES.auth rule (Code.gs): a LINE UID alone is a claim, not a proof */
      return reply(res, action, { ok: false, error: { code: 'NO_IDENTITY', message: 'ต้องเข้าสู่ระบบผ่าน LINE หรือ Google' } });
    }
    const lp = await lineProfileOf(String(payload.accessToken));
    if (lp.down) return notHere(res, action, 'LINE could not be reached from the host');
    /* 🔴 LINE does not know this token: answered here, before the database is touched — handleAuth's own
     * first refusal, same code and words. A stranger posting junk tokens costs one call to LINE, no reads. */
    if (!lp.profile) return reply(res, action, { ok: false, error: { code: 'INVALID_TOKEN', message: 'LINE access token ไม่ถูกต้องหรือหมดอายุ' } });
    authCtx = { lineToken: String(payload.accessToken), lineProfile: lp.profile, secret: SECRET };
    delete payload.lineUid;
    sess = { uid: '', role: 'signing-in', linkedId: '' };      // no exp → never renewed, never an Observer
  }

  /* ทุกคำขออื่นต้องมี session — action สาธารณะของ GAS (lineExchange · google …) ยังทำบน Apps Script
   * เท่านั้น · เข้มกว่าของจริง และเป็นด้านที่ถูกต้องที่จะผิด · ด่านที่เหลือทั้งหมดอยู่ใน server/gate.js */
  if (!sess) return reply(res, action, { ok: false, error: { code: 'NO_SESSION', message: 'ต้องเข้าสู่ระบบใหม่' } });

  const tenant = TENANT || sess.tenantId;
  if (!tenant) return reply(res, action, { ok: false, error: { code: 'NO_TENANT', message: 'ไม่ทราบโรงเรียน' } });

  /* ── 🔒 ก่อนแตะฐานข้อมูล: ประตูที่ Code.gs ตัดสินได้จากชื่อ action อย่างเดียว ───────────────
   * ทั้งหมดมาจาก server/gate.js ซึ่งรัน Code.gs ตัวจริง ไม่ใช่สำเนา */
  const isBatch = action === 'batch';
  const calls = isBatch ? (Array.isArray(payload.calls) ? payload.calls : []) : [{ action, payload }];
  const isObs = String(sess.role) === 'Observer';
  const OWN_SESSION = 'signOutEverywhere';
  if (!isBatch && GATE.isClosed(action)) {
    reply(res, action, { ok: false, error: { code: 'UNKNOWN_ACTION', message: 'ไม่รู้จัก action: ' + action } });
    return auditClosed_(tenant, [action]);
  }
  /* 💰 THE MONEY SWITCH (2026-12-18, v536 — the admin's money writes come here). MONEY_FAST_OFF=1 sends every
   * request with a money call back to Apps Script before the database is touched: nothing runs, nothing is
   * saved, and the app forwards it (FAST_FORWARD) — one `gcloud run services update --update-env-vars`. */
  if (MONEY_FAST_OFF && calls.some(c => MONEY_W4.has(String((c && c.action) || '')))) {
    return notHere(res, action, 'money writes are switched to Apps Script (MONEY_FAST_OFF)');
  }
  const closedSeen = new Set();          // closed calls inside a batch — recorded once, after the answer
  if (!isBatch && isObs && GATE.isMutating(action) && action !== OWN_SESSION) {
    return reply(res, action, { ok: false, error: { code: 'READ_ONLY', message: GATE.observerMessage() } });
  }

  let client, held, bad = false;
  try {
    /* 🔌 จาก pool — release(bad) ใน finally · ถ้ามีข้อผิดพลาด หรือธุรกรรมยังค้าง การเชื่อมต่อนี้ถูกทิ้ง ไม่คืน pool */
    held = await acquire(); client = held.client;
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);   // วันตามเวลาไทย

    /* ── ทำหนึ่งรอบ: โหลด → ด่าน → handler → เทียบว่ามีอะไรเปลี่ยน ─────────────────────────────
     * 🔴 สองรอบเมื่อมีการเขียน และนี่คือหัวใจของการเขียนบนโฮสต์นี้
     *
     * รอบแรกไม่ล็อก (การอ่านทั้งโรงเรียนไม่ต้องต่อคิวกัน — กฎเดียวกับ withWriteLock_ ของ GAS)
     * ถ้ารอบแรกพบว่า handler เปลี่ยนข้อมูล ผลของรอบแรกถูกทิ้งทั้งหมด แล้วทำใหม่ทั้งคำขอ
     * **ภายใต้ล็อกของโรงเรียน ในธุรกรรมเดียว** โหลดข้อมูลใหม่หลังได้ล็อก จึงไม่มีทางเขียนทับ
     * สิ่งที่คนอื่นเพิ่งบันทึกไป — ลักษณะเดียวกับเหตุข้อมูลหาย 09/07 ที่ล็อกของ GAS มีไว้กัน
     *
     * ไม่ใช้ชื่อ action ตัดสินว่า "เขียนไหม" เพราะรายชื่อที่พลาดหนึ่งตัวคือข้อมูลหายเงียบ ๆ
     * ใช้ผลจริง: ข้อมูลเปลี่ยนหรือไม่ */
    const attempt = async (locked) => {
      const tLk0 = Date.now();
      if (locked) {
        await client.query('begin');
        await client.query("set local lock_timeout = '25s'");                      // = tryLock(25000)
        try { await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [tenant]); }
        catch (e) { await client.query('rollback').catch(() => {}); return { busy: true }; }
      }
      const tH0 = Date.now();
      const callsIn = calls.map(c => String((c && c.action) || ''));
      const narrowReads = callsIn.length > 0 && callsIn.every(a => NARROW_SAFE[a]);
      /* 📒 a journal save (routes.js day) never reads the engine's journals or check-ins — it reads its own one-day
       * window below. With only those and today-safe reads in the request, the locked pass loads today too (2026-12-04) */
      const daySave = locked && callsIn.length > 0 && callsIn.some(a => ROUTES_PORT.dayScoped(a))
        && callsIn.every(a => NARROW_SAFE[a] || ROUTES_PORT.dayScoped(a));
      const canNarrow = (!locked && narrowReads) || daySave;
      const scope = canNarrow ? { journals: today, checkinStudent: today } : {};
      /* 💸 egress (2026-12-13): a READ uses the copy of every table whose cache_version has not moved; the locked
       * pass of a write always reads the database (useCache:false) and puts what it read back into the copy */
      /* ...and since 2026-12-18 the locked pass too, for the big read-only tables only (LOCK_CACHE_OK above) */
      const lockedCache = locked && LOCK_CACHE;
      const routeW = new Set(ROUTES_PORT.writable(callsIn));
      const { M, snapshot, vers } = await PG.hydrateFast(client, tenant, ALL_KEYS, { scope, cache: HYDRATE_CACHE,
        useCache: !locked || lockedCache, fresh: lockedCache ? lockFresh(callsIn) : [] });
      const cfgRows = [];                 // SCHOOL_CONFIG as a sheet, from the same query — for server/routes.js
      M.config = await PG.hydrateConfig(client, tenant, { rows: cfgRows });
      /* 🔴 "ออกจากระบบทุกเครื่อง" (2026-11-13) — the signature only proves WHO minted the token, not that it is
       * still wanted. Auth.gs refuses a token older than its uid's SessionEpochs entry; this path did not, so
       * a phone that was lost and revoked kept working here. Read from the SCHOOL_CONFIG rows just fetched
       * (school_config is read ONCE per request — test_fast_routes_live holds that), and checked BEFORE any
       * handler runs, in both attempts. Same Thai message as Apps Script. */
      {
        const er = cfgRows.find(x => String(x.Key) === SESSION_EPOCH_KEY);
        const ep = epochOf(parseEpochs(er && er.Value), sess.uid);
        if (ep && !(Number(sess.iat) >= ep)) {
          if (locked) await client.query('rollback');
          return { refused: { ok: false, error: { code: 'NO_SESSION', message: 'ต้องเข้าสู่ระบบใหม่ (เซสชันหมดอายุ)' } }, t: {} };
        }
      }
      /* CHECKIN_STAFF (read-only for the engine: staffAttendanceToday has no writer) and PAYROLL_CONFIG through the
       * copy — under the lock PAYROLL_CONFIG is always fresh, CHECKIN_STAFF unless a route here may write it */
      const derivedChanged = await PG.hydrateDerived(client, tenant, M, today, { cache: HYDRATE_CACHE, vers,
        fresh: !locked ? [] : (lockedCache && !routeW.has('CHECKIN_STAFF')) ? ['PAYROLL_CONFIG'] : ['PAYROLL_CONFIG', 'CHECKIN_STAFF'] });
      /* 🧊 WRITE_FREEZE (src/Freeze.gs) — SCHOOL_CONFIG WriteFreeze, read in THIS attempt: the locked attempt
       * re-reads it after taking the school's lock, so a write that waited behind freezeWrites() sees it */
      const frozen = isFrozen(M.config);
      /* Code.gs routes this host runs itself (server/routes.js) read their own sheets — exactly those */
      const raw = {}, mayWrite = new Set(ROUTES_PORT.writable(callsIn)), routeWrites = [];
      /* LINE the routes wrote down in THIS attempt — an attempt that is retried, refused or rolled back
       * takes its list with it; only the attempt that commits gets to send (W2) */
      const lineOut = { ready: LINE.ready(), allowed: uid => LINE.allowed(uid), out: [] };
      /* 📒 ...and a journal save reads its own day of DAILY_JOURNAL / CHECKIN_STUDENT, not every day since July */
      const dayWin = ROUTES_PORT.dayWindow(calls);
      for (const s of ROUTES_PORT.needs(callsIn)) {
        /* SCHOOL_CONFIG was just read for M.config — reuse those rows unless a route may write it (needs ids) */
        if (s === 'SCHOOL_CONFIG' && !mayWrite.has(s)) { raw[s] = cfgRows; continue; }
        /* 🔔 the bell's sheet: only its recent window (routes.js RECENT_) — the rows the bell can show */
        /* 💸 a sheet the route only READS comes through the copy (rows it may change are always read with ids, fresh);
         * under the lock only the big read-only sheets (LOCK_CACHE_OK_SHEETS) */
        raw[s] = await PG.readSheetCached(client, tenant, s, { withId: mayWrite.has(s),
          since: ROUTES_PORT.recentOf(s) || (dayWin[s] ? { col: 'Date', from: dayWin[s] } : null),
          cache: HYDRATE_CACHE, vers, useCache: !locked || (lockedCache && LOCK_CACHE_OK_SHEETS.has(s)) });
      }
      const tHydrate = Date.now() - tH0;
      const before = {};
      ALL_KEYS.forEach(k => { before[k] = JSON.stringify(M[k]); });
      before.config = JSON.stringify(M.config);

      const H = createAtomAPI(M, null).H;
      const err = (code, message) => ({ ok: false, error: { code, message } });
      const tR0 = Date.now();
      /* calls that REFUSED but left rows Apps Script keeps on a refusal (routes.js keepOnRefusal — the audit
       * row of a pick-up refused outside the fence). They count as writers below, so those rows commit. */
      const keptOnRefusal = new Set();
      const results = calls.map((c, ci) => {
        const a = String((c && c.action) || '');
        /* ลำดับเดียวกับ dispatch_ + handleBatch ของ GAS · และประตูที่ปิดถูกตรวจ "ทุก call"
         * (GAS เคยตรวจแค่ระดับบน — ช่องที่พบและปิดไปแล้วใน @399) */
        if (a !== 'batch' && GATE.isClosed(a)) closedSeen.add(a + ' (batch)');
        if (a === 'batch' || GATE.isClosed(a)) return err('UNKNOWN_ACTION', 'ไม่รู้จัก action: ' + a);
        if (isObs && GATE.isMutating(a) && a !== OWN_SESSION) return err('READ_ONLY', GATE.observerMessage());
        if (frozen && GATE.isMutating(a)) return err('WRITE_FROZEN', WRITE_FROZEN_MSG);
        /* 🔑 a sign-in has no session to stamp — it is the step that makes one (authCtx above) */
        if (authCtx && !isBatch && a === 'auth') {
          try { return { ok: true, data: ROUTES_PORT.run(a, (c && c.payload) || {}, raw, H, M.config, routeWrites, lineOut, authCtx) }; }
          catch (e) {
            if (e && e.keptOnRefusal) keptOnRefusal.add(ci);           // LOGIN_DENIED_* stays, as on Apps Script
            return err((e && (e.apiCode || e.code)) || 'INTERNAL', (e && e.message) || String(e));
          }
        }
        let pl;
        try { pl = GATE.identity(a, (c && c.payload) || {}, sess, M); }
        catch (e) { return err((e && (e.apiCode || e.code)) || 'INTERNAL', (e && e.message) || String(e)); }
        /* 🔴 ของจริงไม่ได้รัน engine สำหรับ action นี้ (มี route ใน Code.gs) — คำตอบจาก engine
         * จะเป็นคำตอบของอีกคำถามหนึ่ง จึงไม่ตอบ และบอกให้ไปถาม Apps Script */
        if (GATE.isRoute(a)) {
          if (!ROUTES_PORT.has(a)) return err('NOT_ON_FAST_HOST', 'action นี้ยังต้องทำงานบน Apps Script');
          /* ✅ ย้ายมาแล้ว: ฟังก์ชันของ Apps Script ตัวจริง (server/routes.js) · การเขียนเก็บไว้ใน routeWrites
           * แล้วบันทึกภายใต้ล็อกข้างล่าง — เฉพาะช่องที่ route ประกาศไว้ */
          try { return { ok: true, data: ROUTES_PORT.run(a, pl, raw, H, M.config, routeWrites, lineOut) }; }
          catch (e) {
            if (e && e.keptOnRefusal) keptOnRefusal.add(ci);
            return err((e && (e.apiCode || e.code)) || 'INTERNAL', (e && e.message) || String(e));
          }
        }
        const fn = H[a];
        if (typeof fn !== 'function') return err('UNKNOWN_ACTION', 'ไม่รู้จัก action: ' + a);
        try { return { ok: true, data: fn(pl) }; }
        catch (e) {
          /* รหัสต้องผ่านออกมา ไม่ใช่กลายเป็น INTERNAL ทั้งหมด (fail() ตั้ง code / apiCode) */
          return err((e && (e.code || e.apiCode)) || 'INTERNAL', (e && e.message) || String(e));
        }
      });
      const tRun = Date.now() - tR0;

      const changed = ALL_KEYS.filter(k => JSON.stringify(M[k]) !== before[k]);
      const otherChanged = (JSON.stringify(M.config) !== before.config ? ['config'] : []).concat(derivedChanged());
      const t = { lock: locked ? tH0 - tLk0 : 0, hydrate: tHydrate, run: tRun, save: 0 };
      /* 🧊 frozen: every named write was refused above; whatever a read changed on the side is not saved
       * (the same as Apps Script's handleBatch skipping persist) — the reads still answer */
      if (frozen) { if (locked) await client.query('rollback'); return { results, t, line: [] }; }
      if (!changed.length && !otherChanged.length && !routeWrites.length) {
        if (locked) await client.query('commit');
        return { results, t, line: lineOut.out };
      }
      if (!locked) return { retry: true };

      /* ── ภายใต้ล็อก และมีการเปลี่ยน: ตรวจทุกด่านก่อนบันทึก ─────────────────────────────── */
      const refuse = async (code, message, extra) => {
        await client.query('rollback');
        return { refused: { ok: false, error: Object.assign({ code, message }, extra || {}) }, t };
      };
      const writers = calls.map((c, i) => ({ a: String((c && c.action) || ''), r: results[i], i }))
        .filter(x => (GATE.isMutating(x.a) || (authCtx && x.a === 'auth')) && (x.r.ok || keptOnRefusal.has(x.i)));
      /* a ported Code.gs route is governed by its own declaration in server/routes.js (enforced as it runs) */
      const routeDeclared = a => ROUTES_PORT.has(a) && ROUTES_PORT.writes(a);
      const notProven = writers.filter(x => !WRITE_PROVEN[x.a] && !routeDeclared(x.a)).map(x => x.a);
      /* a ported route that writes THROUGH the engine (holidayWrite_ → addHoliday) declares those collections itself (routes.js `engine`) */
      const allowed = new Set([].concat(...writers.map(x => (WRITE_PROVEN[x.a] || []).concat(ROUTES_PORT.has(x.a) ? ROUTES_PORT.engineWrites(x.a) : []))));
      const outside = changed.concat(otherChanged).filter(k => !allowed.has(k));
      /* 🔴 บันทึกได้เฉพาะ action ที่พิสูจน์แล้วว่าผลตรงกับ Apps Script (WRITE_PROVEN) และเฉพาะ
       * collection ที่ action นั้นประกาศไว้ · การเปลี่ยนใดที่อยู่นอกนั้น = ปฏิเสธทั้งคำขอ ไม่มีอะไรถูกบันทึก
       * (รวมคีย์ที่คำนวณ เช่น staffAttendanceToday ซึ่งยังไม่มีตัวเขียน และ config ซึ่ง GAS ก็ไม่บันทึก) */
      if (!writers.length || notProven.length || outside.length) {
        return refuse('READ_ONLY_HOST', 'เส้นทางนี้ยังบันทึกข้อมูลนี้ไม่ได้ — ไม่มีอะไรถูกบันทึก',
          { changed: changed.concat(otherChanged), notProven, outside });
      }
      for (const k of changed) {
        const c = PG.COLLECTIONS[k];
        /* 🔴 WRITE_GUARD ของ writeRows_ (GasEngine.gs) — กฎเดียวกันทุกตัวเลข:
         * ชีตตัวตน/เงินห้ามหดเลย · ที่เหลือห้ามหายเกิน 5 แถวและเกิน 25% ในคำขอเดียว */
        const was = JSON.parse(before[k]).length, now = (M[k] || []).length;
        if (now < was) {
          const drop = was - now;
          if (GATE.noShrink(c.sheet) || (drop > 5 && drop > was * 0.25)) {
            return refuse('WRITE_GUARD', 'ยกเลิกการบันทึกชีต ' + c.sheet + ' เพื่อป้องกันข้อมูลหาย (' + was + ' → ' + now + ' แถว)');
          }
        }
        /* 🔴 รูปภาพ: GAS ย้ายรูป base64 ไปไว้ใน Drive ก่อนเขียน (driveifyImage_) · ที่นี่ทำไม่ได้
         * การเก็บรูปทั้งก้อนลงฐานข้อมูลคือคำตอบที่ต่างจาก GAS จึงไม่บันทึก */
        const hasImage = (M[k] || []).some(r => Object.keys(r).some(f =>
          GATE.imageCol((c.toSheet && c.toSheet[f]) || f) && /^data:/.test(String(r[f] || ''))));
        if (hasImage) return refuse('NOT_ON_FAST_HOST', 'มีรูปภาพที่ต้องเก็บใน Drive — ยังต้องทำบน Apps Script');
      }
      /* 🔴 A DERIVED KEY IS WRITTEN ONLY IF IT HAS A WRITER. Declared-but-unwritable must refuse, not
       * answer "ok" and drop it — that is the silent clock-in loss this whole design exists to prevent.
       * `config` has none on purpose: GasEngine never persists M.config either. */
      const unwritable = otherChanged.filter(k => !DERIVED_WRITERS[k]);
      if (unwritable.length) {
        return refuse('READ_ONLY_HOST', 'เส้นทางนี้ยังบันทึกข้อมูลนี้ไม่ได้ — ไม่มีอะไรถูกบันทึก', { changed: changed.concat(otherChanged), outside: unwritable });
      }
      /* ── a ported route's own writes (server/routes.js W0, 2026-11-07) ─────────────────────────── */
      const routeSheets = [...new Set(routeWrites.map(w => w.sheet))];
      /* 🔴 ONE WRITER PER TABLE PER REQUEST. The engine saves a whole collection from M; a route saves rows
       * it touched. Both on one table in one request would each be right about half of it and the later
       * save would undo the earlier — so it is refused, and the app sends that batch to Apps Script. */
      const engineSheets = changed.map(k => PG.COLLECTIONS[k].sheet);
      const both = routeSheets.filter(s => engineSheets.indexOf(s) >= 0);
      if (both.length) return refuse('NOT_ON_FAST_HOST', 'คำขอนี้แก้ข้อมูลชุดเดียวกันสองทาง — ยังต้องทำบน Apps Script', { both });
      /* 🔴 WRITE_GUARD for rows a route deletes — the same rule the engine's saves get above: an identity or
       * money sheet never shrinks here, and no sheet loses more than 5 rows AND 25% in one request */
      /* ...EXCEPT the in-place routes Apps Script itself keeps for exactly this (W4, 2026-11-11). BILLING may never
       * shrink through a collection rewrite — but deleteBill and undoBillRun exist BECAUSE of that rule: they are the
       * school's only legitimate way to remove a bill, each with its own checks (no money attached · the run the admin
       * looked at · confirm). A route declares `shrinks` for the sheet it is that exception for; only a route that also
       * declares `deletes` on it can delete a row there at all (routes.js), so nothing else rides along. */
      const shrinkOk = new Set([].concat(...writers.map(x => ROUTES_PORT.has(x.a) ? ROUTES_PORT.shrinks(x.a) : [])));
      for (const s of routeSheets) {
        const dropped = routeWrites.filter(w => w.sheet === s && w.op === 'delete').length;
        if (!dropped) continue;
        if (shrinkOk.has(s)) continue;
        const was = dropped + (raw[s] || []).length;
        if (GATE.noShrink(s) || (dropped > 5 && dropped > was * 0.25)) {
          return refuse('WRITE_GUARD', 'ยกเลิกการบันทึกชีต ' + s + ' เพื่อป้องกันข้อมูลหาย (' + was + ' → ' + (was - dropped) + ' แถว)');
        }
      }
      const tS0 = Date.now();
      const saved = await PG.persist(client, tenant, M, snapshot, changed);
      for (const k of otherChanged) saved[k] = await DERIVED_WRITERS[k](client, tenant, M[k]);
      /* edits, new rows and deletions, in the order the route made them (a new row may be edited later in the call) */
      if (routeWrites.length) saved.routes = await PG.applySheetOps(client, tenant, routeWrites);
      /* 🔴 Apps Script's row cache cannot be cleared from here — retire it instead: every sheet written in
       * this transaction gets a new version, committed together with the rows (DbPg.gs CACHE VERSIONS) */
      saved.cacheVersions = await PG.bumpCacheVersions(client, tenant, changed.map(k => PG.COLLECTIONS[k].sheet)
        .concat(otherChanged.map(k => DERIVED_SHEETS[k])).concat(routeWrites.map(w => w.sheet)));
      await client.query('commit');
      t.save = Date.now() - tS0;
      return { results, t, saved, line: lineOut.out };
    };

    /* ⚡ A DECLARED WRITER STARTS UNDER THE LOCK (2026-12-04). The unlocked first pass exists so READS never
     * queue behind each other — but for a save it is pure waste: it hydrates the whole school (~1.3 s on prod),
     * runs, sees a change, throws it all away and does it again locked. The teachers' daily report paid that
     * twice per child (4.4 s p50 on 3/12, reads 1.2 s). Only routes that DECLARE writes (routes.js writes /
     * appends / deletes) skip it — never a name-based guess (a read called "absence…" would then queue behind
     * every save: BUSY in UAT 28/11). Locking a call that turns out not to change anything is harmless: same
     * attempt the retry runs, it just commits nothing. Sign-in is excluded: it rarely writes and must not queue. */
    const declaredWriter = calls.some(c => { const a = String((c && c.action) || '');
      return a !== 'auth' && ROUTES_PORT.has(a) && ROUTES_PORT.writable([a]).length > 0; });
    let r = await attempt(declaredWriter);
    if (r.retry) {
      try { r = await attempt(true); }
      catch (e) { await client.query('rollback').catch(() => {}); throw e; }
    }
    if (r.busy) return reply(res, action, { ok: false, error: { code: 'BUSY', message: GATE.busyMessage() } });
    /* ── LINE: after the commit, before the answer (W2) ───────────────────────────────────────────
     * 🔴 only what a COMMITTED attempt wrote down (a refused one returns before this, with no list).
     * Waited for, capped at 8s, and never an error: the write stands whatever LINE does. */
    let lineSum = null;
    if (!r.refused && r.line && r.line.length) {
      const tL0 = Date.now();
      try { lineSum = await LINE.sendAll(r.line); } catch (e) { lineSum = { mode: 'error', n: r.line.length, sent: 0, failed: r.line.length, results: [] }; }
      r.t.line = Date.now() - tL0;
      try { console.log(LINE.logLine(action, lineSum)); } catch (e) {}
      /* staging only: a fingerprint per push (sha256 of recipient + messages — no text) so the live test can
       * prove the host would send exactly what Apps Script sends. Never in 'on'. */
      if (lineSum.mode === 'capture') res.setHeader('x-atom-line', JSON.stringify(r.line.map(LINE.fingerprint)));
    }
    const msOut = Object.assign({ total: Date.now() - t0 }, r.t,
      r.saved ? { written: r.saved } : {}, lineSum ? { line: { mode: lineSum.mode, n: lineSum.n, sent: lineSum.sent, failed: lineSum.failed } } : {});
    res.setHeader('x-atom-ms', JSON.stringify(msOut));
    /* ⏱️ the 17 s pick-up of 11/12 could only be explained from outside — a slow request now says where its time
     * went (the same phases as x-atom-ms: no data, no ids). And how much the table copy is saving, in the same line. */
    if (msOut.total > 5000) {
      try { console.log('slow ' + String(action).slice(0, 40) + ' ' + JSON.stringify(Object.assign({}, r.t, { total: msOut.total })) +
        (HYDRATE_CACHE ? ' hc=' + HYDRATE_CACHE.hits + '/' + HYDRATE_CACHE.misses + ' rows=' + HYDRATE_CACHE.hitRows + '/' + HYDRATE_CACHE.missRows : '')); } catch (e) {}
    }
    if (r.refused) return reply(res, action, r.refused);
    const out = isBatch ? { ok: true, data: r.results } : r.results[0];
    /* 🔁 RENEWAL (2026-11-14) — Apps Script's withRenewal_, on the same terms: a reply that succeeded,
     * a token past SESSION_RENEW_AFTER_MS_, Auth.gs's own renewSession_ (server/gate.js renew). The
     * three identity sheets are read only then — once per person per day. A renewal that fails is not
     * an error: the reply stands and the next request tries again. api.js picks `token` up as it
     * does from Apps Script. */
    if (out && out.ok && GATE.renewDue(sess)) {
      try {
        const sheets = {};
        for (const sh of GATE.NEED_RENEW_SHEETS) sheets[sh] = await PG.readSheet(client, tenant, sh);
        const tok = GATE.renew(sess, sheets, SECRET);
        if (tok) out.token = tok;
      } catch (e) { try { console.log('renew failed: ' + ((e && e.message) || e)); } catch (x) {} }
    }
    return reply(res, action, out);
  } catch (e) {
    bad = true;
    return reply(res, action, { ok: false, error: { code: 'INTERNAL', message: (e && e.message) || String(e) } });
  } finally {
    if (held) held.release(bad);
    if (closedSeen.size) await auditClosed_(tenant, [...closedSeen]);
  }
}

const server = http.createServer((req, res) => {
  const cors = corsFor(req);
  if (cors.state === 'bad') { jsonOut(res, { ok: false, error: { code: 'BAD_ORIGIN', message: 'ไม่อนุญาตให้เรียกจากเว็บไซต์นี้' } }, 403); req.resume(); return; }
  if (cors.state === 'ok') res.atomOrigin = cors.origin;
  if (req.method === 'OPTIONS') { jsonOut(res, {}, 204); return; }
  if (req.method === 'GET') {
    // 🔴 ไม่ตอบ ok:true — เคยตอบแบบนั้นแล้ว client เอา health check ไปใช้เป็นข้อมูล (บั๊ก v186)
    return jsonOut(res, { service: 'atom-fast-host', status: 'up', time: new Date().toISOString() });
  }
  if (req.method !== 'POST') { jsonOut(res, { ok: false, error: { code: 'BAD_METHOD' } }, 405); return; }
  /* 🔴 ใหญ่เกิน → ตอบว่า "ไม่ใช่ของฉัน" ไม่ใช่ตัดสาย (2026-12-03) · req.destroy() ทำให้โทรศัพท์เห็นแค่
   * "Failed to fetch" แล้วตีว่าโฮสต์ล่ม (พักเส้นเร็ว) — สมุดบันทึกที่มีรูปเกิน 2 MB ทำแบบนั้นทุกครั้ง · NOT_ON_FAST_HOST
   * คือรหัสที่แอปส่งต่อไป Apps Script ให้เองโดยไม่พักเส้นเร็ว · ไม่มีอะไรถูกอ่านหรือเขียน (handler ไม่ได้รัน) */
  let body = '', tooBig = false;
  req.on('data', c => { if (tooBig) return; body += c; if (body.length > MAX_BODY) { tooBig = true; body = ''; } });
  req.on('end', () => {
    if (tooBig) { jsonOut(res, { ok: false, error: { code: 'NOT_ON_FAST_HOST', message: 'คำขอใหญ่เกินสำหรับเส้นเร็ว — ส่งต่อ Apps Script' } }, 413); return; }
    handle(req, res, body).catch(e => {
    try { jsonOut(res, { ok: false, error: { code: 'INTERNAL', message: String(e) } }, 500); } catch (x) {}
  }); });
});

const MAX_BODY = 2e6;

if (require.main === module) {
  if (!SECRET) { console.error('host: ต้องตั้ง SESSION_SECRET (ค่าเดียวกับ Script Property ของ GAS)'); process.exit(1); }
  server.listen(PORT, () => console.log('atom-fast-host :' + PORT + '  tenant=' + (TENANT || '(จาก token)')));
}

module.exports = { server, handle, corsFor, ALLOWED_ORIGINS,
  /** tests only — which collections the locked pass reads from the database (2026-12-18 egress) */
  lockFresh, LOCK_CACHE_OK, LOCK_CACHE_OK_SHEETS, MONEY_W4,
  /** tests only — replace the call to LINE's profile endpoint */
  __setLineProfileFetch: f => { lineProfileFetch = f; } };

/* ═══════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 ยังไม่ครบ — รายการนี้คือหนี้ที่รู้ตัว ไม่ใช่ของที่ลืม
 *
 *   ✅ ต่อ "ออกจากระบบทุกเครื่อง" แล้ว (2026-11-13) — อ่าน SessionEpochs จากแถวตั้งค่าที่โหลดอยู่แล้ว ก่อน handler ใดๆ (test_fast_host_revoke)
 *   ✅ ด่านของ Code.gs (ADMIN_ONLY · Observer · CLOSED · parentOwnsStudent_ · ENDED/NOT_STARTED/PAUSED) — server/gate.js
 *   ✅ ล็อกการเขียน = pg_advisory_xact_lock ต่อโรงเรียน + ธุรกรรม · WRITE_GUARD · ลำดับแถว
 *   ✅ 180 ROUTES ตอบ NOT_ON_FAST_HOST — webapp/api.js ส่งต่อไป GAS เอง (postFast · tools/test_fast_forward.js)
 *   🟡 ROUTES ที่ย้ายมาแล้ว (ฟังก์ชันของ GAS ตัวจริง): server/routes.js — notifications · markNotifsRead (เขียนช่อง Read) · pendingLeaves · bigCleaningDays · allLeaves · getPayslip · insuranceStatus
 *   ✅ แคช CacheService ของ Apps Script ตามการเขียนของโฮสต์ทัน: คีย์พกเวอร์ชันจาก cache_version และโฮสต์
 *      ขยับเวอร์ชันในธุรกรรมเดียวกับการเขียน (src/DbPg.gs CACHE VERSIONS · tools/test_cache_versions.js)
 *   ⬜ เขียนได้เฉพาะ server/write_proven.js · คีย์ที่คำนวณ (ลงเวลาครู · payrollConfig) ยังไม่มีตัวเขียน · เงินยังไม่เปิด
 *   🔴 ล็อกนี้ต้องเป็นล็อกเดียวกับ Apps Script ก่อนวันย้าย (DbPg ต้องถือ advisory lock ตัวเดียวกัน)
 *   ✅ connection pool (2026-11-14) — tools/pg_lib.js acquire() · คืนเฉพาะการเชื่อมต่อที่สะอาด · ฐานข้อมูลล่มไม่ปิดเครื่องอีก (test_fast_host_pool)
 *   ✅ ล็อก CORS เป็นโดเมนของเราแล้ว (2026-11-13) — ALLOWED_ORIGINS · อื่น = 403 BAD_ORIGIN (test_fast_host_cors)
 *   ✅ บันทึกตรวจสอบ PDPA (2026-11-13): route ที่ย้ายมารันโค้ด Apps Script ตัวจริง — logAudit/logAuditHr ลง
 *      audit_log/hr_audit_log ในธุรกรรมเดียวกับการเขียน (routes.js) · route ที่ยังไม่ย้ายถูกส่งกลับ Apps Script
 *      ทั้งคำขอ จึงบันทึกที่นั่น · engine ไม่บันทึกทั้งสองฝั่ง · ช่องที่เหลือคือ CLOSED_ROUTE_CALLED → auditClosed_
 *      (test_fast_host_audit)
 *
 * และกฎที่ใหญ่กว่าทุกข้อข้างบน:
 * 🔴 **ห้ามมีข้อมูลนักเรียนจริงแตะโฮสต์นี้ จนกว่าข้อตกลงประมวลผลข้อมูลจะลงนาม** (Phase 1.5)
 *    ดู tools/test_pg_load.js ซึ่งเขียนกฎข้อนี้ไว้ก่อนแล้ว
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
