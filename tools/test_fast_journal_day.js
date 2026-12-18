/**
 * tools/test_fast_journal_day.js — a journal save reads ONE day, never less than the handler needs
 *   node tools/test_fast_journal_day.js      (offline — the database is stubbed; the real rows are proven by
 *                                              tools/test_fast_route_journal_live.js on Postgres)
 *
 * 2026-12-04 (option 2 of the journal-speed options). A save read the whole school (journals + check-ins of every
 * day since July) twice over: the engine's hydrate AND the route's own DAILY_JOURNAL / CHECKIN_STUDENT. The
 * handlers only ever look at (StudentID, payload.date). This pins:
 *   1  dayWindow: the asked day minus one (a timezone edge reads MORE, never less) · today when no date
 *   2  anything that is not a plain one-day journal save gets the WHOLE sheet: bad date, two different days,
 *      another route touching the same sheet (saveTeacherReply), a route without `day`
 *   3  the host: submitJournal reads DAILY_JOURNAL + CHECKIN_STUDENT from that day, and the engine loads today only
 *   4  the host: a route that is NOT day-scoped still reads the whole sheet and the whole engine
 *   5  the journal routes never reach the engine (the narrowed engine data could not mislead them)
 */
'use strict';
const path = require('path');
let pass = 0, fail = 0;
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const ROOT = path.join(__dirname, '..');

const SECRET = 'journal-day-' + 'x'.repeat(24);
process.env.SESSION_SECRET = SECRET;
process.env.TENANT_ID = '00000000-0000-4000-8000-0000000000ad';
let reads = {}, scopes = [];
const libPath = require.resolve(path.join(ROOT, 'tools', 'pg_lib.js'));
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: {
  acquire: async () => ({
    client: { query: async (q) => ({ rows: /^\s*insert/i.test(String(q)) ? [{ id: '1' }] : [] }), getTransactionStatus: () => 'I' },
    release() {} }) } };
const PG = require(path.join(ROOT, 'tools', 'pg_engine.js'));
PG.persist = async () => ({});
PG.applySheetOps = async () => ({});
PG.bumpCacheVersions = async () => ({});
PG.hydrateConfig = async () => ({ Departments: ['Nursery 1'] });
PG.readSheet = async (client, tenant, sheet, opts) => { reads[sheet] = (opts && opts.since) || null; return []; };
PG.readSheetCached = PG.readSheet;      // host.js reads a route's sheets through the copy since 2026-12-18 — same window
PG.hydrateDerived = async () => () => [];
PG.hydrateFast = async (client, tenant, keys, opts) => {
  scopes.push((opts && opts.scope) || {});
  const M = {}; keys.forEach(k => { M[k] = []; });
  M.staff = [{ __id: 's1', StaffID: 'STF-002', NameTH: 'ครูทดสอบ', Role: 'Teacher', PositionLevel: 'Teacher', Department: 'Nursery 1', Classes: '*', Status: 'ACTIVE', StartDate: '2025-01-01' }];
  return { M, snapshot: {} };
};
const { handle } = require(path.join(ROOT, 'server', 'host.js'));
const { sign_ } = require(path.join(ROOT, 'server', 'session.js'));
const R = require(path.join(ROOT, 'server', 'routes.js'));
const NOW = Date.now();
const b = Buffer.from(JSON.stringify({ uid: 'U-T', role: 'Teacher', linkedId: 'STF-002', iat: NOW, exp: NOW + 3600e3 })).toString('base64');
const TOKEN = b + '.' + sign_(b, SECRET);
const call = async (action, payload) => { reads = {}; scopes = []; let out = '';
  const res = { setHeader() {}, writeHead() {}, end(s) { out = s; } };
  await handle({}, res, JSON.stringify({ token: TOKEN, action, payload: payload || {} }));
  return JSON.parse(out); };
const T = Date.parse('2026-12-04T09:00:00+07:00');

(async () => {
  console.log('\n1) dayWindow — วันที่ขอ ลบหนึ่งวัน');
  const w = R.dayWindow([{ action: 'submitJournal', payload: { date: '2026-12-04' } }], T);
  ok_('submitJournal 04/12 → DAILY_JOURNAL ตั้งแต่ 03/12', w.DAILY_JOURNAL === '2026-12-03');
  ok_('...และ CHECKIN_STUDENT ตั้งแต่ 03/12', w.CHECKIN_STUDENT === '2026-12-03');
  ok_('ไม่ระบุวัน = วันนี้ (เวลาไทย) → ตั้งแต่เมื่อวาน', R.dayWindow([{ action: 'submitJournal', payload: {} }], T).DAILY_JOURNAL === '2026-12-03');
  ok_('ตอนตี 0:30 เวลาไทย ยังนับเป็นวันไทย (ไม่ใช่ UTC)',
    R.dayWindow([{ action: 'submitJournal', payload: {} }], Date.parse('2026-12-05T00:30:00+07:00')).DAILY_JOURNAL === '2026-12-04');
  ok_('ข้ามเดือน 01/12 → 30/11', R.dayWindow([{ action: 'submitJournal', payload: { date: '2026-12-01' } }], T).DAILY_JOURNAL === '2026-11-30');
  ok_('ส่งย้อนหลังหลายคน (submitJournalsMany 02/12) → ตั้งแต่ 01/12',
    R.dayWindow([{ action: 'submitJournalsMany', payload: { date: '2026-12-02', studentIds: ['a'] } }], T).DAILY_JOURNAL === '2026-12-01');

  console.log('\n2) อะไรที่ไม่ใช่การบันทึกวันเดียวล้วน ๆ → อ่านทั้งชีตเหมือนเดิม');
  ok_('วันที่ผิดรูป → ไม่แคบ', !R.dayWindow([{ action: 'submitJournal', payload: { date: '4/12/2026' } }], T).DAILY_JOURNAL);
  ok_('สองวันต่างกันใน batch เดียว → ไม่แคบ', !R.dayWindow([{ action: 'submitJournal', payload: { date: '2026-12-04' } },
    { action: 'submitJournalsMany', payload: { date: '2026-12-03' } }], T).DAILY_JOURNAL);
  ok_('มี saveTeacherReply (หาแถวด้วยวิธีอื่น) ร่วมด้วย → DAILY_JOURNAL ไม่แคบ', !R.dayWindow([{ action: 'submitJournal', payload: { date: '2026-12-04' } },
    { action: 'saveTeacherReply', payload: {} }], T).DAILY_JOURNAL);
  ok_('route อื่นอ่านเต็มเสมอ (unlockJournal)', Object.keys(R.dayWindow([{ action: 'unlockJournal', payload: { date: '2026-12-04' } }], T)).length === 0);
  ok_('มีเพียง submitJournal / submitJournalsMany ที่ประกาศ day',
    Object.keys(R.PORTED).filter(a => R.PORTED[a].day).sort().join(',') === 'submitJournal,submitJournalsMany');

  console.log('\n3) โฮสต์: บันทึกสมุด → อ่านวันเดียว ทั้งของ route และของ engine');
  const today = R.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
  await call('submitJournal', { studentId: 'STU-1', staffId: 'STF-002', date: '2026-12-04', submit: false, Mood: 'happy' });
  ok_('DAILY_JOURNAL อ่านตั้งแต่ 03/12', !!reads.DAILY_JOURNAL && reads.DAILY_JOURNAL.col === 'Date' && reads.DAILY_JOURNAL.from === '2026-12-03');
  ok_('CHECKIN_STUDENT อ่านตั้งแต่ 03/12', !!reads.CHECKIN_STUDENT && reads.CHECKIN_STUDENT.from === '2026-12-03');
  ok_('STUDENTS ยังอ่านทั้งชีต', 'STUDENTS' in reads && reads.STUDENTS === null);
  ok_('ADMIN_INBOX ยังเป็นหน้าต่างของกระดิ่ง (ไม่ใช่หน้าต่างวันของสมุด)', !!reads.ADMIN_INBOX && reads.ADMIN_INBOX.from === R.recentOf('ADMIN_INBOX').from);
  ok_('engine โหลดสมุด/เช็คอินแค่วันนี้ (โหลดครั้งเดียว)', scopes.length === 1 && scopes[0].journals === today && scopes[0].checkinStudent === today);

  console.log('\n4) โฮสต์: route ที่ไม่ได้ประกาศ day → อ่านเต็มเหมือนเดิม');
  await call('saveTeacherReply', { studentId: 'STU-1', staffId: 'STF-002', date: '2026-12-04', reply: 'x' });
  ok_('DAILY_JOURNAL อ่านทั้งชีต', 'DAILY_JOURNAL' in reads && reads.DAILY_JOURNAL === null);
  ok_('engine โหลดทุกวัน', scopes.length >= 1 && scopes.every(s => !s.journals && !s.checkinStudent));
  await call('batch', { calls: [{ action: 'submitJournal', payload: { studentId: 'STU-1', staffId: 'STF-002' } }, { action: 'listStudents', payload: {} }] });
  ok_('batch สมุด + การอ่านที่ปลอดภัยวันนี้ → ยังแคบได้', scopes.length === 1 && scopes[0].journals === today);
  await call('batch', { calls: [{ action: 'submitJournal', payload: { studentId: 'STU-1', staffId: 'STF-002' } }, { action: 'absenceWatchCount', payload: {} }] });
  ok_('batch สมุด + absenceWatchCount (ต้องดูย้อนหลัง) → engine โหลดทุกวัน', scopes.length >= 1 && scopes.every(s => !s.checkinStudent));

  console.log('\n5) route สมุดไม่แตะ engine เลย');
  const fs = require('fs');
  const j = fs.readFileSync(path.join(ROOT, 'src', 'Journal.gs'), 'utf8');
  const body = (name) => { const i = j.indexOf('function ' + name + '('); const k = j.indexOf('\nfunction ', i + 10); return j.slice(i, k); };
  ok_('handleSubmitJournal ไม่เรียก engineDispatch_ / createAtomAPI', !/engineDispatch_|createAtomAPI|hydrateLazy_/.test(body('handleSubmitJournal')));
  ok_('handleSubmitJournalsMany ไม่เรียก engine', !/engineDispatch_|createAtomAPI|hydrateLazy_/.test(body('handleSubmitJournalsMany')));
  ok_('dayScoped: สมุดใช่ · saveTeacherReply ไม่ใช่', R.dayScoped('submitJournal') && R.dayScoped('submitJournalsMany') && !R.dayScoped('saveTeacherReply'));

  console.log('\ntest_fast_journal_day: ' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
