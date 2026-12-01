/**
 * tools/test_fast_route_auth_live.js — signing in on the fast host is Apps Script's sign-in
 *   node tools/test_fast_route_auth_live.js          (needs secrets/supabase.env — fabricated data only)
 *
 * 2026-12-01: a LINE sign-in took p50 13–20 s on Apps Script (81 sign-ins on 30/11). server/host.js now
 * answers `auth` itself: it asks LINE who the token belongs to, then runs Auth.gs's handleAuth unchanged
 * (server/routes.js PORTED.auth). Each step runs the same sign-in on the GAS harness (handleAuth, with the
 * same LINE answer) and through server/host.js on staging Postgres, and compares:
 *
 *   the reply (the token aside) · the token's identity (uid · role · linkedId · lifetime) · every row of
 *   PARENTS and both audit logs · and that the host's token is accepted by the host AND by Auth.gs
 *
 *   parent (new picture → saved · same picture → nothing written) · the home core rides back · teacher ·
 *   an Admin-provisioned USERS account · a stranger → guest token · ended staff → ENDED with its audit row ·
 *   disabled → DISABLED · ACCESS_ENDED family
 *   🔴 LINE says no → INVALID_TOKEN, nothing written · LINE unreachable → NOT_ON_FAST_HOST (Apps Script
 *      decides), nothing written · a bare lineUid → NO_IDENTITY · a lineUid next to a real token cannot
 *      choose who you are · auth inside a batch is never run here · no other route can mint a session
 * 🔴 Fabricated data only; the tenant is deleted at the end (pg_sweep_tenants knows the p23- prefix).
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
function eq(label, got, want) {
  const okk = JSON.stringify(got) === JSON.stringify(want);
  console.log((okk ? '  ok   ' : '  FAIL ') + label + (okk ? '' : '\n         got=' + JSON.stringify(got).slice(0, 500) + '\n        want=' + JSON.stringify(want).slice(0, 500)));
  okk ? pass++ : fail++;
}

const TENANT = crypto.randomUUID();
const SECRET = 'route-auth-live-' + crypto.randomBytes(12).toString('hex');
process.env.SESSION_SECRET = SECRET;
process.env.TENANT_ID = TENANT;
process.env.LINE_SEND = 'capture';
delete process.env.LINE_TOKEN;

const { connect } = require(path.join(ROOT, 'tools', 'pg_lib.js'));
const PG = require(path.join(ROOT, 'tools', 'pg_engine.js'));
const HOST = require(path.join(ROOT, 'server', 'host.js'));
const ROUTES = require(path.join(ROOT, 'server', 'routes.js'));
const { verifySession, sign_ } = require(path.join(ROOT, 'server', 'session.js'));
const ALL = Object.keys(PG.COLLECTIONS);

const NOW = Date.now();
const day = n => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(NOW + n * 86400e3));

/* what LINE answers, per token — the host's fetch and Apps Script's verifyLineAccessToken_ read the same map */
const LINE_SAYS = {
  'tok-mom':      { userId: 'Umom000000000000000000000000001', displayName: 'แม่ทดสอบ', pictureUrl: 'https://profile.line-scdn.net/new-pic' },
  'tok-mom-same': { userId: 'Umom000000000000000000000000001', displayName: 'แม่ทดสอบ', pictureUrl: 'https://profile.line-scdn.net/new-pic' },
  'tok-teacher':  { userId: 'Uteacher0000000000000000000001', displayName: 'ครูไลน์', pictureUrl: '' },
  'tok-admin':    { userId: 'Uadmin00000000000000000000000001', displayName: 'แอดมิน', pictureUrl: '' },
  'tok-stranger': { userId: 'Ustranger000000000000000000001', displayName: 'คนแปลกหน้า', pictureUrl: '' },
  'tok-ended':    { userId: 'Uended00000000000000000000000001', displayName: 'ครูลาออก', pictureUrl: '' },
  'tok-disabled': { userId: 'Udisabled0000000000000000000001', displayName: 'ครูระงับ', pictureUrl: '' },
  'tok-gone':     { userId: 'Ugone000000000000000000000000001', displayName: 'ครอบครัวจบแล้ว', pictureUrl: '' }
};
let LINE_DOWN = false, lineCalls = 0;
HOST.__setLineProfileFetch(async tok => {
  lineCalls++;
  if (LINE_DOWN) throw new TypeError('fetch failed');
  const p = LINE_SAYS[tok];
  return p ? { status: 200, text: async () => JSON.stringify(p) } : { status: 401, text: async () => '{"message":"invalid token"}' };
});

function fixture() {
  const M = {}; ALL.forEach(k => { M[k] = []; });
  M.classes = [{ ClassID: 'C1', ClassName: 'N1' }];
  const st = (id, name, role, extra) => Object.assign({ StaffID: id, NameTH: name, Name: name, Role: role, PositionLevel: role, Department: 'N1', Classes: '', Status: 'ACTIVE', StartDate: '2025-01-01' }, extra || {});
  M.staff = [st('STF-T', 'ครูทดสอบ', 'Teacher', { LineUID: LINE_SAYS['tok-teacher'].userId }),
             st('STF-E', 'ครูลาออก', 'Teacher', { LineUID: LINE_SAYS['tok-ended'].userId, EndDate: day(-3) }),
             st('STF-D', 'ครูระงับ', 'Teacher', { LineUID: LINE_SAYS['tok-disabled'].userId, Status: 'INACTIVE' })];
  M.students = [{ StudentID: 'STD-1', NameTH: 'เด็กทดสอบ', Name: 'เด็กทดสอบ', Nickname: 'หนึ่ง', Class: 'N1', Status: 'ACTIVE', ParentID: 'PAR-1', DOB: '2023-03-01', EnrollDate: '2025-01-01' },
                { StudentID: 'STD-9', NameTH: 'เด็กจบแล้ว', Name: 'เด็กจบแล้ว', Nickname: 'เก้า', Class: 'N1', Status: 'WITHDRAWN', ParentID: 'PAR-9', DOB: '2021-03-01', EnrollDate: '2024-01-01', EndDate: '2026-01-31' }];
  M.parents = [{ ParentID: 'PAR-1', StudentID: 'STD-1', NameTH: 'แม่ทดสอบ', Name: 'แม่ทดสอบ', LineUID: LINE_SAYS['tok-mom'].userId, LinePictureUrl: 'https://profile.line-scdn.net/old-pic' },
               { ParentID: 'PAR-9', StudentID: 'STD-9', NameTH: 'แม่จบแล้ว', Name: 'แม่จบแล้ว', LineUID: LINE_SAYS['tok-gone'].userId }];
  return M;
}
const CONFIG = [['Departments', 'N1'], ['Timezone', 'Asia/Bangkok'], ['ParentAccessGraceDays', '30'], ['RequireSessionToken', 'true']];
const USERS = [{ UserID: 'U-0001', LineUID: LINE_SAYS['tok-admin'].userId, Role: 'Admin', LinkedID: 'STF-A', Status: 'ACTIVE' }];
const SHEETS = [['MAIN', 'PARENTS'], ['MAIN', 'AUDIT_LOG'], ['HR', 'AUDIT_LOG'], ['MAIN', 'USERS']];
const SEED = [['MAIN', 'SCHOOL_CONFIG'], ['MAIN', 'STUDENTS'], ['MAIN', 'USER_LINKS'], ['MAIN', 'STUDENT_TERMS'], ['HR', 'STAFF'], ['MAIN', 'CLASSES']];
const hostName = (wb, s) => (wb === 'HR' && s === 'AUDIT_LOG') ? 'HR_AUDIT_LOG' : s;

async function viaHost(msg, token) {
  let out = '';
  const hdr = {};
  const res = { setHeader(k, v) { hdr[k.toLowerCase()] = v; }, writeHead() {}, end(s) { out = s; } };
  await HOST.handle({}, res, JSON.stringify(Object.assign(token ? { token } : {}, msg)));
  return JSON.parse(out);
}
const claims = tok => { try { const p = JSON.parse(Buffer.from(String(tok).split('.')[0], 'base64').toString('utf8'));
  return { uid: p.uid, role: p.role, linkedId: p.linkedId, life: Math.round((p.exp - p.iat) / 1000) }; } catch (e) { return null; } };
const norm = (name, rows) => rows.map(r => { const o = Object.assign({}, r); delete o.__id;
  if (/AUDIT_LOG$/.test(name)) o.Timestamp = o.Timestamp ? 'now' : o.Timestamp;
  if (name === 'USERS') { delete o.CreatedDate; delete o.LastLogin; }
  Object.keys(o).forEach(k => { if (typeof o[k] === 'number' || typeof o[k] === 'boolean') o[k] = String(o[k]); });
  return o; });

(async () => {
  const { client: c } = await connect();
  try {
    await c.query("insert into tenant (id, code, name_th) values ($1, $2, 'ทดสอบเข้าสู่ระบบบนโฮสต์ (ข้อมูลปลอม)')", [TENANT, 'p23-' + TENANT.slice(0, 8)]);
    for (const [k, v] of CONFIG) await c.query('insert into school_config (tenant_id, "key", "value") values ($1, $2, $3)', [TENANT, k, v]);
    await PG.persist(c, TENANT, fixture(), {}, ALL);
    await PG.applySheetOps(c, TENANT, USERS.map(u => ({ op: 'insert', sheet: 'USERS', row: u })));

    const pgState = async () => { const o = {}; for (const [wb, s] of SHEETS) o[hostName(wb, s)] = await PG.readSheet(c, TENANT, hostName(wb, s)); return o; };
    delete process.env.ATOM_DB;
    const H = require('./gas_test_harness.js')(['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Triggers', 'Leave',
      'Notify', 'Parent', 'Staff', 'GasEngine', 'Engine', 'Payroll', 'Day6', 'OtStaff', 'OT', 'Certificate', 'Dspm', 'DspmAdmin', 'Journal', 'Announce']);
    H.props.SESSION_SECRET = SECRET;
    const start = {};
    for (const [wb, s] of SHEETS.concat(SEED)) start[hostName(wb, s)] = await PG.readSheet(c, TENANT, hostName(wb, s));
    H.g.__FIX = JSON.stringify(start); H.g.__SHEETS = JSON.stringify(SHEETS.concat(SEED)); H.g.__N = SHEETS.length;
    H.g.__LINE = JSON.stringify(LINE_SAYS);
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
    const gasAuth = p => { H.g.__P = JSON.stringify(p); return JSON.parse(H.run(function () {
      _configCache = null;
      var said = JSON.parse(__LINE);
      verifyLineAccessToken_ = function (t) { return said[t] || null; };     // the same LINE answer the host got
      var r; try { r = { ok: true, data: ROUTES.auth(JSON.parse(__P)) }; } catch (e) { r = { ok: false, code: e.apiCode || e.message }; }
      if (r.ok && r.data && r.data.token) r.verified = !!verifySession_(r.data.token);
      return JSON.stringify(r); })); };
    /* the harness's base64EncodeWebSafe drops the '=' padding real Apps Script keeps (and the host keeps, like gate.js
     * renew — test_pin §8); session.js ignores it either way. So the harness is handed the signature unpadded. */
    const gasVerifies = tok => { H.g.__T = String(tok).replace(/=+$/, ''); return H.run(function () { return String(!!verifySession_(__T)); }) === 'true'; };

    const sameState = async label => {
      const pg = await pgState(), gs = gasState();
      const diff = Object.keys(gs).filter(k => JSON.stringify(norm(k, pg[k] || [])) !== JSON.stringify(norm(k, gs[k])));
      ok_(label + ' — ทุกตารางเท่ากัน' + (diff.length ? '  ต่าง: ' + diff.join(',') : ''), !diff.length);
      diff.forEach(k => console.log('         ' + k + '\n           pg=' + JSON.stringify(norm(k, pg[k] || [])).slice(0, 500) + '\n          gas=' + JSON.stringify(norm(k, gs[k])).slice(0, 500)));
    };
    const strip = d => { if (!d) return d; const o = Object.assign({}, d); delete o.token; return o; };
    const step = async (label, payload) => {
      const want = gasAuth(payload);
      const got = await viaHost({ action: 'auth', payload });
      const g = got.ok ? { ok: true, data: strip(got.data) } : { ok: false, code: got.error && got.error.code };
      const w = want.ok ? { ok: true, data: strip(want.data) } : { ok: false, code: want.code };
      eq(label + ' — คำตอบเท่ากัน (ไม่นับ token)', g, w);
      if (want.ok) {
        eq('   ...token: ตัวตนและอายุเท่ากัน', claims(got.data && got.data.token), claims(want.data.token));
        const hostTok = got.data && got.data.token;
        ok_('   ...token ของโฮสต์ผ่านทั้งโฮสต์และ Auth.gs', !!verifySession(hostTok, SECRET) && gasVerifies(hostTok));
      }
      await sameState('   ...' + label);
      return { got, want };
    };

    console.log('\n1) ผู้ปกครอง — รูปโปรไฟล์ LINE ใหม่ถูกบันทึก · หน้าแรกกลับมาพร้อมการเข้าระบบ');
    let s = await step('แม่ (รูปใหม่)', { accessToken: 'tok-mom', displayName: 'x', pictureUrl: 'y' });
    eq('...รูปใหม่อยู่ใน PARENTS', (await PG.readSheet(c, TENANT, 'PARENTS')).find(r => r.ParentID === 'PAR-1').LinePictureUrl, 'https://profile.line-scdn.net/new-pic');
    ok_('...หน้าแรกมาด้วย (ลูก STD-1)', !!(s.got.data && s.got.data.home && (s.got.data.home.children || []).some(x => x.studentId === 'STD-1' || x.StudentID === 'STD-1' || x.id === 'STD-1')));
    s = await step('แม่ (รูปเดิม) — ไม่เขียน PARENTS', { accessToken: 'tok-mom-same' });

    console.log('\n2) ครู · แอดมินจาก USERS · คนแปลกหน้า');
    await step('ครู', { accessToken: 'tok-teacher' });
    s = await step('แอดมิน (USERS)', { accessToken: 'tok-admin' });
    eq('...บทบาทจาก USERS', [s.got.data && s.got.data.role, s.got.data && s.got.data.linkedId], ['Admin', 'STF-A']);
    s = await step('คนแปลกหน้า → guest', { accessToken: 'tok-stranger' });
    eq('...guest ต้องลงทะเบียน', [s.got.data && s.got.data.role, s.got.data && s.got.data.needsRegistration], ['guest', true]);

    console.log('\n3) ปฏิเสธที่ประตู — แถวตรวจสอบที่ Apps Script เขียนก่อนปฏิเสธ ต้องอยู่ทั้งสองฝั่ง');
    s = await step('ครูลาออกแล้ว', { accessToken: 'tok-ended' });
    eq('...ENDED', s.got.error && s.got.error.code, 'ENDED');
    s = await step('ครูถูกระงับ', { accessToken: 'tok-disabled' });
    eq('...DISABLED', s.got.error && s.got.error.code, 'DISABLED');
    s = await step('ครอบครัวพ้นช่วงผ่อนผันแล้ว', { accessToken: 'tok-gone' });
    eq('...ACCESS_ENDED', s.got.error && s.got.error.code, 'ACCESS_ENDED');

    console.log('\n4) 🔴 ตัวตนมาจาก LINE เท่านั้น');
    const before = JSON.stringify(await pgState());
    s = await step('🔴 LINE บอกว่า token ใช้ไม่ได้', { accessToken: 'tok-forged' });
    eq('🔴 ...INVALID_TOKEN', s.got.error && s.got.error.code, 'INVALID_TOKEN');
    LINE_DOWN = true;
    let r = await viaHost({ action: 'auth', payload: { accessToken: 'tok-mom' } });
    LINE_DOWN = false;
    eq('🔴 LINE ติดต่อไม่ได้ → ให้ Apps Script ตัดสิน (ไม่ใช่ "token ผิด")', r.error && r.error.code, 'NOT_ON_FAST_HOST');
    const calls0 = lineCalls;
    r = await viaHost({ action: 'auth', payload: { lineUid: LINE_SAYS['tok-admin'].userId } });
    eq('🔴 lineUid อย่างเดียว → NO_IDENTITY · ไม่ถาม LINE ด้วยซ้ำ', [r.error && r.error.code, lineCalls - calls0], ['NO_IDENTITY', 0]);
    ok_('🔴 ...สามข้อนี้ไม่เขียนอะไรเลย', JSON.stringify(await pgState()) === before);
    r = await viaHost({ action: 'auth', payload: { accessToken: 'tok-stranger', lineUid: LINE_SAYS['tok-admin'].userId } });
    eq('🔴 lineUid ของแอดมินแนบมากับ token คนแปลกหน้า → ยังเป็นคนแปลกหน้า', [r.data && r.data.role, (claims(r.data && r.data.token) || {}).uid], ['guest', LINE_SAYS['tok-stranger'].userId]);
    await gasAuth({ accessToken: 'tok-stranger' });       // keep the two audit logs in step

    console.log('\n5) 🔴 ประตูนี้มีที่เดียว');
    const tch = Buffer.from(JSON.stringify({ uid: 'U-x', role: 'Teacher', linkedId: 'STF-T', iat: NOW, exp: NOW + 3600e3 })).toString('base64');
    const tchTok = tch + '.' + sign_(tch, SECRET);
    const beforeB = JSON.stringify(await pgState());
    r = await viaHost({ action: 'batch', payload: { calls: [{ action: 'auth', payload: { accessToken: 'tok-admin' } }] } }, tchTok);
    const inner = r.data && r.data[0];
    ok_('🔴 auth ใน batch ไม่ถูกรันบนโฮสต์ (' + (inner && inner.error && inner.error.code) + ')', !!inner && !inner.ok && !(inner.data && inner.data.token));
    ok_('🔴 ...ไม่เขียนอะไร', JSON.stringify(await pgState()) === beforeB);
    let mint = null;
    try { ROUTES.run('auth', { accessToken: 'tok-admin' }, {}, {}, {}, [], { out: [] }); } catch (e) { mint = e.apiCode; }
    eq('🔴 auth ที่ไม่มีโปรไฟล์จากโฮสต์ → ไม่รัน', mint, 'NOT_ON_FAST_HOST');
  } finally {
    const tabs = (await c.query("select table_name from information_schema.tables where table_schema='public' and table_name <> 'tenant'")).rows.map(r => r.table_name);
    for (const t of tabs) { try { await c.query('delete from ' + t + ' where tenant_id = $1', [TENANT]); } catch (e) {} }
    await c.query('delete from tenant where id = $1', [TENANT]);
    console.log('\n🧹 ลบ tenant ทดสอบแล้ว');
    await c.end();
  }
  console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
