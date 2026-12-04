/**
 * tools/test_fast_host_writer_lock.js — a declared save starts under the lock; a read never does
 *   node tools/test_fast_host_writer_lock.js      (offline — acquire() and the hydrate are stubbed)
 *
 * 2026-12-04. The daily report took 4.4 s to save (p50, 3/12) against 1.2 s to read. host.js ran every
 * request unlocked first, and a save then threw that pass away and ran again under the school's lock —
 * two full hydrates (~1.3 s each on prod). A route that DECLARES writes (routes.js) now goes straight to
 * the locked pass. This pins:
 *   1  submitJournal: ONE hydrate, and the lock is taken before it
 *   2  a pure read (staffSelf): no lock at all, one hydrate — reads still never queue behind saves
 *   3  a batch with one declared writer in it → locked from the start
 *   4  sign-in (auth) is not locked first even though it declares a write
 *   5  a name-based guess is NOT used: a read whose name sounds like a write stays unlocked
 */
'use strict';
const path = require('path');
let pass = 0, fail = 0;
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const ROOT = path.join(__dirname, '..');

const SECRET = 'writer-lock-' + 'x'.repeat(24);
process.env.SESSION_SECRET = SECRET;
process.env.TENANT_ID = '00000000-0000-4000-8000-0000000000ac';
let log = [];
const libPath = require.resolve(path.join(ROOT, 'tools', 'pg_lib.js'));
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: {
  acquire: async () => ({
    client: { query: async (q) => { const s = String(q);
      if (/^begin/i.test(s)) log.push('begin');
      if (/pg_advisory_xact_lock/.test(s)) log.push('LOCK');
      if (/^(commit|rollback)/i.test(s)) log.push(s.split(' ')[0].toLowerCase());
      return { rows: /^\s*insert/i.test(s) ? [{ id: '1' }] : [] }; }, getTransactionStatus: () => 'I' },
    release() {} }) } };
const PG = require(path.join(ROOT, 'tools', 'pg_engine.js'));
PG.persist = async () => ({});
PG.hydrateConfig = async () => ({ Departments: ['Nursery 1'] });
PG.readSheet = async () => [];
PG.hydrateDerived = async () => () => [];
PG.hydrateFast = async (client, tenant, keys) => {
  log.push('hydrate');
  const M = {}; keys.forEach(k => { M[k] = []; });
  M.staff = [{ __id: 's1', StaffID: 'STF-002', NameTH: 'ครูทดสอบ', Role: 'Teacher', PositionLevel: 'Teacher', Department: 'Nursery 1', Classes: '*', Status: 'ACTIVE', StartDate: '2025-01-01' }];
  return { M, snapshot: {} };
};
const { handle } = require(path.join(ROOT, 'server', 'host.js'));
const { sign_ } = require(path.join(ROOT, 'server', 'session.js'));
const ROUTES = require(path.join(ROOT, 'server', 'routes.js'));
const NOW = Date.now();
const b = Buffer.from(JSON.stringify({ uid: 'U-T', role: 'Teacher', linkedId: 'STF-002', iat: NOW, exp: NOW + 3600e3 })).toString('base64');
const TOKEN = b + '.' + sign_(b, SECRET);
const call = async (action, payload) => { log = []; let out = '';
  const res = { setHeader() {}, writeHead() {}, end(s) { out = s; } };
  await handle({}, res, JSON.stringify({ token: TOKEN, action, payload: payload || {} }));
  return JSON.parse(out); };
const hydrates = () => log.filter(x => x === 'hydrate').length;
const lockedBeforeHydrate = () => log.indexOf('LOCK') >= 0 && log.indexOf('LOCK') < log.indexOf('hydrate');

(async () => {
  console.log('\n1) การบันทึกสมุด (route ที่ประกาศว่าเขียน) → ล็อกก่อน โหลดข้อมูลรอบเดียว');
  ok_('submitJournal ประกาศว่าเขียน DAILY_JOURNAL (routes.js)', ROUTES.writable(['submitJournal']).indexOf('DAILY_JOURNAL') >= 0);
  await call('submitJournal', { studentId: 'STU-1', staffId: 'STF-002', submit: false, Mood: 'happy' });
  ok_('ล็อกก่อนโหลดข้อมูล (ไม่มีรอบไม่ล็อกที่ทิ้งทีหลัง)', lockedBeforeHydrate());
  ok_('โหลดข้อมูลทั้งโรงเรียนครั้งเดียว (เดิม 2)  got=' + hydrates(), hydrates() === 1);

  console.log('\n2) การอ่านล้วน → ไม่ล็อก (การอ่านไม่ต่อคิวกัน)');
  await call('staffSelf');
  ok_('staffSelf ไม่ล็อก', log.indexOf('LOCK') < 0 && log.indexOf('begin') < 0);
  ok_('...โหลดครั้งเดียว', hydrates() === 1);

  console.log('\n3) batch ที่มี route เขียนปนอยู่ → ล็อกตั้งแต่ต้น');
  await call('batch', { calls: [{ action: 'staffSelf', payload: {} }, { action: 'submitJournal', payload: { studentId: 'STU-1', staffId: 'STF-002' } }] });
  ok_('ล็อกก่อนโหลด · โหลดครั้งเดียว', lockedBeforeHydrate() && hydrates() === 1);

  console.log('\n4) ล็อกอินไม่ล็อกก่อน (นาน ๆ เขียนที ไม่ควรต่อคิวหลังการบันทึก)');
  const host = require('fs').readFileSync(path.join(ROOT, 'server', 'host.js'), 'utf8');
  ok_("ยกเว้น auth ไว้ชัดเจน", /a !== 'auth' && ROUTES_PORT\.has\(a\) && ROUTES_PORT\.writable\(\[a\]\)\.length > 0/.test(host));

  console.log('\n5) ไม่เดาจากชื่อ — การอ่านที่ชื่อเหมือนการเขียนยังไม่ล็อก');
  const r = await call('absenceWatchCount');
  ok_('absenceWatchCount (มีคำว่า absence) ไม่ล็อก', log.indexOf('LOCK') < 0);
  ok_('ใช้รายการที่ route ประกาศ ไม่ใช่ isMutating', !/declaredWriter = [^;]*isMutating/.test(host));

  console.log('\ntest_fast_host_writer_lock: ' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
