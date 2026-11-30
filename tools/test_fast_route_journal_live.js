/**
 * tools/test_fast_route_journal_live.js — the daily report through server/host.js and staging Postgres
 *   node tools/test_fast_route_journal_live.js          (needs secrets/supabase.env — fabricated data only)
 *
 * tools/test_fast_route_journal.js proves routes.js does what Apps Script does from the same rows. This proves
 * the host's half: the report is COMMITTED to the real table, and what the host would send (LINE_SEND=capture —
 * staging never sends) is exactly what Apps Script sent for the same step (sha256 fingerprints, in order).
 *
 *   draft today (checked in) · edit · send (🔔 + LINE) · locked · not checked in · another class · Observer
 *   a NEW picture → NOT_ON_FAST_HOST, nothing written · the bulk send (three status cells, LINE after)
 * 🔴 Fabricated data only; the tenant is deleted at the end (pg_sweep_tenants knows the p23- prefix).
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }

const TENANT = crypto.randomUUID();
const SECRET = 'route-journal-live-' + crypto.randomBytes(12).toString('hex');
process.env.SESSION_SECRET = SECRET;
process.env.TENANT_ID = TENANT;
process.env.LINE_SEND = 'capture';                  // 🔴 staging: write down, never send
delete process.env.LINE_TOKEN;

const { connect } = require(path.join(ROOT, 'tools', 'pg_lib.js'));
const PG = require(path.join(ROOT, 'tools', 'pg_engine.js'));
const GATE = require(path.join(ROOT, 'server', 'gate.js'));
const LINE = require(path.join(ROOT, 'server', 'line_send.js'));
const { handle } = require(path.join(ROOT, 'server', 'host.js'));
const { sign_ } = require(path.join(ROOT, 'server', 'session.js'));
const ALL = Object.keys(PG.COLLECTIONS);

const NOW = Date.now();
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(NOW));
const LATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(NOW - 2 * 86400e3));
const tokenFor = (role, linkedId, uid) => {
  const b = Buffer.from(JSON.stringify({ uid, role, linkedId, iat: NOW, exp: NOW + 3600e3 })).toString('base64');
  return { sess: { uid, role, linkedId }, token: b + '.' + sign_(b, SECRET) };
};
const TEACHER = tokenFor('Teacher', 'STF-T', 'U-T'), OTHER = tokenFor('Teacher', 'STF-U', 'U-U'), OBS = tokenFor('Observer', 'STF-O', 'U-O');

function fixture() {
  const M = {}; ALL.forEach(k => { M[k] = []; });
  M.classes = [{ ClassID: 'C1', ClassName: 'N1' }, { ClassID: 'C2', ClassName: 'N2' }];
  const st = (id, name, role, dept, extra) => Object.assign({ StaffID: id, NameTH: name, Role: role, PositionLevel: role, Department: dept, Classes: '', Status: 'ACTIVE', StartDate: '2025-01-01' }, extra || {});
  M.staff = [st('STF-T', 'ครูทดสอบ', 'Teacher', 'N1'), st('STF-U', 'ครูชั้นอื่น', 'Teacher', 'N2'), st('STF-O', 'ผู้ตรวจ', 'Observer', '*')];
  M.students = [{ StudentID: 'STD-1', NameTH: 'เด็กทดสอบหนึ่ง', Name: 'เด็กทดสอบหนึ่ง', Nickname: 'หนึ่ง', Class: 'N1', Status: 'ACTIVE', ParentID: 'PAR-1', DOB: '2023-03-01', EnrollDate: '2025-01-01' },
                { StudentID: 'STD-2', NameTH: 'เด็กทดสอบสอง', Name: 'เด็กทดสอบสอง', Nickname: 'สอง', Class: 'N1', Status: 'ACTIVE', ParentID: '', DOB: '2023-03-01', EnrollDate: '2025-01-01' }];
  M.parents = [{ ParentID: 'PAR-1', StudentID: 'STD-1', NameTH: 'แม่ทดสอบ', LineUID: 'Uaaaaaaaaaatest0001' }];
  M.checkinStudent = [{ Date: TODAY, StudentID: 'STD-1', Type: 'IN', Time: '07:30' }];
  M.journals = [{ Date: LATE, StudentID: 'STD-2', TeacherID: 'STF-T', Mood: 'ยิ้ม', Status: 'DRAFT', Highlight: 'ร่างไว้', Photo1: 'https://drive.google.com/uc?id=abc' }];
  return M;
}
const CONFIG = [['Departments', 'N1,N2'], ['Timezone', 'Asia/Bangkok'], ['LineChannelAccessToken', 'fake-token-not-real'], ['NotifyParentJournal', 'app,line'], ['LiffID', '2000000000-abcdefgh']];
const SHEETS = [['MAIN', 'DAILY_JOURNAL'], ['MAIN', 'ADMIN_INBOX'], ['MAIN', 'AUDIT_LOG'], ['HR', 'AUDIT_LOG']];
const SEED = [['MAIN', 'SCHOOL_CONFIG'], ['MAIN', 'STUDENTS'], ['MAIN', 'PARENTS'], ['MAIN', 'USER_LINKS'], ['HR', 'STAFF'], ['MAIN', 'CLASSES'], ['MAIN', 'CHECKIN_STUDENT']];
const hostName = (wb, s) => (wb === 'HR' && s === 'AUDIT_LOG') ? 'HR_AUDIT_LOG' : s;

async function viaHost(msg, who) {
  let out = '';
  const hdr = {};
  const res = { setHeader(k, v) { hdr[k.toLowerCase()] = v; }, writeHead() {}, end(s) { out = s; } };
  await handle({}, res, JSON.stringify(Object.assign({ token: who.token }, msg)));
  const r = JSON.parse(out);
  r.__line = hdr['x-atom-line'] ? JSON.parse(hdr['x-atom-line']) : [];
  r.__ms = hdr['x-atom-ms'] ? JSON.parse(hdr['x-atom-ms']) : {};
  return r;
}
const near = v => { const t = Date.parse(String(v || '').replace(' ', 'T').slice(0, 19) + '+07:00'); return (v && isFinite(t) && Math.abs(Date.now() - t) < 180000) ? 'now' : v; };
const norm = (name, rows) => rows.map(r => { const o = Object.assign({}, r); delete o.__id;
  if (/AUDIT_LOG$/.test(name)) o.Timestamp = o.Timestamp ? 'now' : o.Timestamp;
  if (name === 'ADMIN_INBOX') { o.InboxID = String(o.InboxID || '').indexOf('IN-') === 0 ? 'IN-…' : o.InboxID; o.Date = o.Date ? 'now' : o.Date; }
  if (name === 'DAILY_JOURNAL') { o.UpdatedAt = near(o.UpdatedAt); o.SubmittedAt = near(o.SubmittedAt); o.Date = String(o.Date || '').slice(0, 10); }
  Object.keys(o).forEach(k => { if (typeof o[k] === 'number' || typeof o[k] === 'boolean') o[k] = String(o[k]); });
  return o; });

(async () => {
  const { client: c } = await connect();
  try {
    await c.query("insert into tenant (id, code, name_th) values ($1, $2, 'ทดสอบสมุดบันทึกบนโฮสต์ (ข้อมูลปลอม)')", [TENANT, 'p23-' + TENANT.slice(0, 8)]);
    for (const [k, v] of CONFIG) await c.query('insert into school_config (tenant_id, "key", "value") values ($1, $2, $3)', [TENANT, k, v]);
    await PG.persist(c, TENANT, fixture(), {}, ALL);

    const pgState = async () => { const o = {}; for (const [wb, s] of SHEETS) o[hostName(wb, s)] = await PG.readSheet(c, TENANT, hostName(wb, s)); return o; };
    delete process.env.ATOM_DB;
    const H = require('./gas_test_harness.js')(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Triggers', 'Leave',
      'Notify', 'Parent', 'Staff', 'GasEngine', 'Engine', 'Payroll', 'Day6', 'OtStaff', 'OT', 'Certificate', 'Dspm', 'DspmAdmin', 'Journal', 'Announce']);
    const start = {};
    for (const [wb, s] of SHEETS.concat(SEED)) start[hostName(wb, s)] = await PG.readSheet(c, TENANT, hostName(wb, s));
    H.g.__FIX = JSON.stringify(start); H.g.__SHEETS = JSON.stringify(SHEETS.concat(SEED)); H.g.__N = SHEETS.length;
    H.run(function () {
      _configCache = null; setupAll(); _configCache = null;
      var F = JSON.parse(__FIX), main = getMainSpreadsheet_(), hr = getHrSpreadsheet_();
      JSON.parse(__SHEETS).forEach(function (x) {
        var sh = sheet_(x[0] === 'HR' ? hr : main, x[1]);
        if (sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1);
        (F[(x[0] === 'HR' && x[1] === 'AUDIT_LOG') ? 'HR_AUDIT_LOG' : x[1]] || []).forEach(function (r) { appendObject_(sh, r); });
      });
      _configCache = null; return '';
    });
    const gasState = () => JSON.parse(H.run(function () {
      var out = {}, main = getMainSpreadsheet_(), hr = getHrSpreadsheet_();
      JSON.parse(__SHEETS).slice(0, __N).forEach(function (x) {
        out[(x[0] === 'HR' && x[1] === 'AUDIT_LOG') ? 'HR_AUDIT_LOG' : x[1]] = readObjects_(sheet_(x[0] === 'HR' ? hr : main, x[1]))
          .map(function (r) { var o = {}; for (var k in r) o[k] = r[k]; return o; });
      });
      return JSON.stringify(out);
    }));
    const { M } = await PG.hydrateFast(c, TENANT, ALL, {});
    M.config = await PG.hydrateConfig(c, TENANT);

    const step = async (label, a, fn, ask, who) => {
      const p = GATE.identity(a, JSON.parse(JSON.stringify(ask)), who.sess, M);
      H.g.__P = JSON.stringify(p); H.g.__F = fn;
      const want = JSON.parse(H.run(function () {
        _configCache = null; PUSH.length = 0;
        var r; try { r = { ok: true, data: this[__F](JSON.parse(__P)) }; } catch (e) { r = { ok: false, code: e.apiCode || e.message }; }
        r.line = PUSH.slice(); return JSON.stringify(r); }));
      const got = await viaHost({ action: a, payload: ask }, who);
      if (!got.ok && process.env.DEBUG_LIVE) console.log('         host error: ' + JSON.stringify(got.error).slice(0, 400));
      const g = JSON.stringify(got.ok ? { ok: true, data: got.data } : { ok: false, code: got.error && got.error.code });
      const w = JSON.stringify(want.ok ? { ok: true, data: want.data } : { ok: false, code: want.code });
      const gN = g.replace(/"(submittedAt|updatedAt)":"[^"]*"/g, '"$1":"…"'), wN = w.replace(/"(submittedAt|updatedAt)":"[^"]*"/g, '"$1":"…"');
      ok_(label + ' — คำตอบ' + (gN === wN ? '' : '\n         host=' + g.slice(0, 300) + '\n          gas=' + w.slice(0, 300)), gN === wN);
      const pg = await pgState(), gs = gasState();
      const diff = Object.keys(gs).filter(k => JSON.stringify(norm(k, pg[k] || [])) !== JSON.stringify(norm(k, gs[k])));
      ok_('   ...สถานะทุกตาราง' + (diff.length ? '  ต่าง: ' + diff.join(',') : ''), !diff.length);
      diff.forEach(k => { const P = norm(k, pg[k] || []), Gs = norm(k, gs[k]);
        const fields = []; Gs.forEach((gr, i) => { const q = P[i] || {}; Object.keys(Object.assign({}, gr, q)).forEach(f => {
          if (JSON.stringify(gr[f]) !== JSON.stringify(q[f])) fields.push('#' + i + '.' + f + ' pg=' + JSON.stringify(q[f]) + ' gas=' + JSON.stringify(gr[f])); }); });
        console.log('         ' + k + ' (pg ' + P.length + ' แถว · gas ' + Gs.length + ' แถว)\n           ' + fields.slice(0, 8).join('\n           ')); });
      const wantFp = want.line.map(x => LINE.fingerprint({ to: x.to, messages: [{ type: 'text', text: x.text }] }));
      ok_('   ...LINE ที่โฮสต์จะส่ง = ที่ Apps Script ส่ง (' + wantFp.length + ' ข้อความ)', JSON.stringify(got.__line) === JSON.stringify(wantFp));
      return { got, want };
    };
    const jrows = async () => PG.readSheet(c, TENANT, 'DAILY_JOURNAL');
    const full = { Mood: 'ยิ้ม', Health: 'ปกติ', Milk: [{ t: '09:00', ml: 120 }], MilkTimes: 2, Meals: { lunch: 'หมด' }, MealItems: ['ข้าว', 'ไก่'],
      Sleep: { from: '12:00', to: '14:00' }, Toilet: 'ปกติ', Activity: ['วาดรูป'], Skills: ['นับเลข'], Highlight: 'เล่นกับเพื่อน', HealthDetail: '',
      MilkTotal: 240, Water: 2, Theme: 'สัตว์', MilkUnit: 'ml' };
    const P = x => Object.assign({}, full, x);
    const R = 'submitJournal', F = 'handleSubmitJournal';

    console.log('\n1) submitJournal — บันทึกลง Postgres จริง');
    const d1 = await step('ร่างวันนี้ (เช็คอินแล้ว)', R, F, P({ studentId: 'STD-1', date: TODAY, submit: false }), TEACHER);
    ok_('...แถวอยู่ใน Postgres สถานะ DRAFT · ไม่จด LINE · ใช้เวลา ' + (d1.got.__ms.total || '?') + ' ms',
      (await jrows()).some(r => r.StudentID === 'STD-1' && r.Status === 'DRAFT') && d1.got.__line.length === 0);
    await step('แก้ร่าง', R, F, P({ studentId: 'STD-1', date: TODAY, submit: false, Highlight: 'แก้แล้ว' }), TEACHER);
    const d3 = await step('ส่งให้ผู้ปกครอง', R, F, P({ studentId: 'STD-1', date: TODAY, submit: true }), TEACHER);
    ok_('...SUBMITTED ใน Postgres · จด LINE 1 ข้อความ (โหมด capture ส่ง 0)',
      (await jrows()).some(r => r.StudentID === 'STD-1' && r.Status === 'SUBMITTED') && d3.got.__line.length === 1 && d3.got.__ms.line && d3.got.__ms.line.sent === 0);

    console.log('\n2) 🔴 ด่าน — ไม่บันทึก ไม่จด');
    await step('🔴 ส่งไปแล้ว → JOURNAL_LOCKED', R, F, P({ studentId: 'STD-1', date: TODAY, submit: false }), TEACHER);
    await step('🔴 วันนี้ยังไม่เช็คอิน → NOT_CHECKED_IN', R, F, P({ studentId: 'STD-2', date: TODAY, submit: false }), TEACHER);
    await step('🔴 ครูชั้นอื่น → NO_ACCESS', R, F, P({ studentId: 'STD-1', date: LATE, submit: false }), OTHER);
    {
      const before = JSON.stringify(await pgState());
      const r = await viaHost({ action: R, payload: P({ studentId: 'STD-1', date: LATE, submit: false }) }, OBS);
      ok_('🔴 Observer → ' + (r.error && r.error.code) + ' · ไม่มีอะไรเปลี่ยน', r.ok === false && JSON.stringify(await pgState()) === before && r.__line.length === 0);
      const r2 = await viaHost({ action: R, payload: P({ studentId: 'STD-2', date: LATE, submit: false, Photo1: 'data:image/jpeg;base64,/9j/AAAA' }) }, TEACHER);
      ok_('🔴 รูปใหม่ → NOT_ON_FAST_HOST (แอปส่งต่อ Apps Script) · ไม่มีอะไรเปลี่ยน', r2.ok === false && r2.error.code === 'NOT_ON_FAST_HOST' && JSON.stringify(await pgState()) === before);
    }

    console.log('\n3) รูปเดิมใน Drive · ส่งหลายคน');
    await step('แก้ร่างที่มีรูปใน Drive แล้ว', R, F, P({ studentId: 'STD-2', date: LATE, submit: false, Photo1: 'https://drive.google.com/uc?id=abc' }), TEACHER);
    ok_('...URL รูปเดิมอยู่ใน Postgres', (await jrows()).some(r => r.StudentID === 'STD-2' && r.Photo1 === 'https://drive.google.com/uc?id=abc'));
    await step('ร่าง STD-1 ย้อนหลัง', R, F, P({ studentId: 'STD-1', date: LATE, submit: false }), TEACHER);
    const m = await step('ส่งสองคนพร้อมกัน', 'submitJournalsMany', 'handleSubmitJournalsMany', { date: LATE, studentIds: ['STD-1', 'STD-2'] }, TEACHER);
    ok_('...ทั้งสองแถว SUBMITTED ใน Postgres · จด LINE 1 ข้อความ (STD-2 ไม่มีผู้ปกครอง)',
      (await jrows()).filter(r => String(r.Date).slice(0, 10) === LATE && r.Status === 'SUBMITTED').length === 2 && m.got.__line.length === 1);
    await step('🔴 ส่งซ้ำ → ข้าม ALREADY_SENT', 'submitJournalsMany', 'handleSubmitJournalsMany', { date: LATE, studentIds: ['STD-1'] }, TEACHER);
    await step('🔴 ครูชั้นอื่นส่งหลายคน → NO_ACCESS', 'submitJournalsMany', 'handleSubmitJournalsMany', { date: LATE, studentIds: ['STD-1'] }, OTHER);
  } finally {
    const tabs = (await c.query("select table_name from information_schema.tables where table_schema='public' and table_name <> 'tenant'")).rows.map(r => r.table_name);
    for (const t of tabs) { try { await c.query('delete from ' + t + ' where tenant_id = $1', [TENANT]); } catch (e) {} }
    await c.query('delete from tenant where id = $1', [TENANT]);
    const left = (await c.query('select count(*)::int n from school_config where tenant_id = $1', [TENANT])).rows[0].n;
    console.log('\n🧹 ลบ tenant ทดสอบแล้ว (เหลือ ' + left + ' แถว)');
    await c.end();
  }
  console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('🔴 ' + (e && e.stack || e)); process.exit(1); });
