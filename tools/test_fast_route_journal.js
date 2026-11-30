/**
 * tools/test_fast_route_journal.js — the daily report saved on the fast host is the report Apps Script saves
 *   node tools/test_fast_route_journal.js       (offline — the GAS harness on one side, server/routes.js on the other)
 *
 * 30/11 (day 1 on the new system): saving one child's daily report took 15–40 s on Apps Script, and a teacher
 * saves ~30 of them a day. submitJournal and submitJournalsMany are ported as Apps Script's OWN functions
 * (server/routes.js); a step here is proven when, from the same rows, both sides give
 *
 *   the same reply · the same rows in every sheet · the same LINE messages, to the same people, in the same order
 *
 * and the cases that must hold:
 *   🔴 a draft writes the row and tells nobody · a send tells the family (🔔 + LINE by parent.journal)
 *   🔴 a sent report is locked · today's report needs today's check-in · another class is refused
 *   🔴 a NEW picture (data:image) is refused here (NOT_ON_FAST_HOST) with nothing written — Apps Script does it
 *   🔴 a picture already stored (a Drive URL) rides along untouched
 *   🔴 the bulk send changes three status cells and never the content
 */
'use strict';
const path = require('path');
let pass = 0, fail = 0;
function eq(label, got, want) {
  const okk = JSON.stringify(got) === JSON.stringify(want);
  console.log((okk ? '  ok   ' : '  FAIL ') + label + (okk ? '' : '\n         got=' + JSON.stringify(got).slice(0, 600) + '\n        want=' + JSON.stringify(want).slice(0, 600)));
  okk ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }

const ROUTES = require(path.join(__dirname, '..', 'server', 'routes.js'));
delete process.env.ATOM_DB;
const FILES = ['Config', 'Db', 'Audit', 'Line', 'Auth', 'Code', 'Setup', 'Checkin', 'Triggers', 'Leave', 'Notify', 'Parent', 'Staff',
  'GasEngine', 'Engine', 'Payroll', 'Day6', 'OtStaff', 'OT', 'Certificate', 'Dspm', 'DspmAdmin', 'Journal', 'Announce', 'Demo'];
const G = require('./gas_test_harness.js')(FILES);

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(Date.now()));   // the school's day (both sides run now)
const PAST = '2026-11-20', PAST2 = '2026-11-19';
const SHEETS = [['MAIN', 'SCHOOL_CONFIG'], ['MAIN', 'DAILY_JOURNAL'], ['MAIN', 'STUDENTS'], ['MAIN', 'PARENTS'], ['MAIN', 'USER_LINKS'],
  ['MAIN', 'ADMIN_INBOX'], ['MAIN', 'AUDIT_LOG'], ['HR', 'AUDIT_LOG'], ['HR', 'STAFF'], ['MAIN', 'CLASSES'], ['MAIN', 'CHECKIN_STUDENT']];

/* 🔴 a token on Apps Script's side, so its linePush_ really "sends" (to the harness's recorder) */
const FIX = {
  SCHOOL_CONFIG: [['Departments', 'N1,N2'], ['LineChannelAccessToken', 'test-token-not-real'], ['NotifyParentJournal', 'app,line'], ['LiffID', '2000000000-abcdefgh']],
  CLASSES: [{ ClassName: 'N1', TeacherID: 'STF-T' }, { ClassName: 'N2', TeacherID: '' }],
  STUDENTS: [{ StudentID: 'STD-1', Name: 'เด็กหนึ่ง', Nickname: 'หนึ่ง', Class: 'N1', Status: 'ACTIVE', ParentID: 'PAR-1' },
             { StudentID: 'STD-2', Name: 'เด็กสอง', Nickname: '', Class: 'N1', Status: 'ACTIVE', ParentID: 'PAR-3' },
             { StudentID: 'STD-3', Name: 'เด็กสาม', Nickname: 'สาม', Class: 'N2', Status: 'ACTIVE', ParentID: '' },
             { StudentID: 'STD-5', Name: 'เด็กห้า', Nickname: 'ห้า', Class: 'N1', Status: 'ACTIVE', ParentID: '' }],
  PARENTS: [{ ParentID: 'PAR-1', StudentID: 'STD-1', Name: 'แม่หนึ่ง', LineUID: 'Uaaaaaaaaaa0001' },
            { ParentID: 'PAR-3', StudentID: 'STD-2', Name: 'แม่สอง', LineUID: '' }],
  USER_LINKS: [],
  CHECKIN_STUDENT: [{ Date: TODAY, StudentID: 'STD-1', Type: 'IN', Time: '07:30' }],
  DAILY_JOURNAL: [
    // a draft from an earlier day with a picture already in Drive — editing it must keep the URL
    { Date: PAST2, StudentID: 'STD-2', TeacherID: 'STF-T', Mood: 'เฉย', Status: 'DRAFT', Photo1: 'https://drive.google.com/uc?id=abc', ParentComment: 'ขอบคุณ', TeacherReply: 'ค่ะ' },
    // a sent report — locked
    { Date: PAST2, StudentID: 'STD-1', TeacherID: 'STF-T', Mood: 'ยิ้ม', Status: 'SUBMITTED', SubmittedAt: PAST2 + ' 15:00' }],
  STAFF: [{ StaffID: 'STF-T', Name: 'ครูที', Role: 'Teacher', PositionLevel: 'Teacher', Department: 'N1', Status: 'ACTIVE', LineUID: 'Uttttttttttt0009' },
          { StaffID: 'STF-U', Name: 'ครูยู', Role: 'Teacher', PositionLevel: 'Teacher', Department: 'N2', Status: 'ACTIVE' },
          { StaffID: 'STF-H', Name: 'หัวหน้า', Role: 'Teacher', PositionLevel: 'Leader', Department: '*', Status: 'ACTIVE' }],
  ADMIN_INBOX: []
};

G.g.__FIX = JSON.stringify(FIX); G.g.__SHEETS = JSON.stringify(SHEETS);
G.run(function () {
  _configCache = null; setupAll(); _configCache = null;
  var F = JSON.parse(__FIX), main = getMainSpreadsheet_(), hr = getHrSpreadsheet_();
  var cfg = sheet_(main, 'SCHOOL_CONFIG');
  if (cfg.getLastRow() > 1) cfg.deleteRows(2, cfg.getLastRow() - 1);
  F.SCHOOL_CONFIG.forEach(function (kv) { appendObject_(cfg, { Key: kv[0], Value: kv[1] }); });
  JSON.parse(__SHEETS).forEach(function (x) {
    var sh = sheet_(x[0] === 'HR' ? hr : main, x[1]);
    if (x[1] !== 'SCHOOL_CONFIG' && sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1);
    (x[1] === 'SCHOOL_CONFIG' ? [] : (F[x[1]] || [])).forEach(function (r) { appendObject_(sh, r); });
  });
  _configCache = null;
  return '';
});

const gasState = () => JSON.parse(G.run(function () {
  var out = {}, main = getMainSpreadsheet_(), hr = getHrSpreadsheet_();
  JSON.parse(__SHEETS).forEach(function (x) {
    out[(x[0] === 'HR' && x[1] === 'AUDIT_LOG') ? 'HR_AUDIT_LOG' : x[1]] = readObjects_(sheet_(x[0] === 'HR' ? hr : main, x[1]))
      .map(function (r) { var o = {}; for (var k in r) o[k] = r[k]; return o; });
  });
  return JSON.stringify(out);
}));

let nextId = 1;
const db = {};
{ const s = gasState(); Object.keys(s).forEach(k => { db[k] = s[k].map(r => Object.assign({ __id: 'r' + (nextId++) }, r)); }); }
const applyOps = ops => ops.forEach(o => {
  const t = db[o.sheet] || (db[o.sheet] = []);
  if (o.op === 'insert') { const id = 'r' + (nextId++); t.push(Object.assign({ __id: id }, JSON.parse(JSON.stringify(o.row)))); o.__real = id; return; }
  const id = String(o.id).indexOf('new:') === 0 ? ops.find(x => x.tmp === o.id).__real : o.id;
  const i = t.findIndex(r => r.__id === id); if (i < 0) throw new Error('op on a missing row ' + o.sheet + ' ' + id);
  if (o.op === 'update') Object.assign(t[i], JSON.parse(JSON.stringify(o.patch))); else t.splice(i, 1);
});
/* the host: what it would SAVE (ops) and what it would SEND (line.out) — the send is the host's, after commit */
let HOST_READY = true;
const host = (action, payload) => {
  const raw = {}; ROUTES.needs([action]).forEach(s => { raw[s] = JSON.parse(JSON.stringify(db[s] || [])); });
  const sink = [], line = { ready: HOST_READY, out: [] };
  try { const data = ROUTES.run(action, payload, raw, {}, {}, sink, line); applyOps(sink); return { ok: true, data, ops: sink.length, line: line.out }; }
  catch (e) { return { ok: false, code: e.apiCode || e.message, msg: e.message, ops: 0, line: line.out }; }
};
/* Apps Script: the harness's UrlFetchApp records every push (PUSH) — emptied before each step */
const gas = (fn, payload) => { G.g.__P = JSON.stringify(payload); G.g.__F = fn; return JSON.parse(G.run(function () {
  _configCache = null; PUSH.length = 0;
  var r;
  try { r = { ok: true, data: this[__F](JSON.parse(__P)) }; }
  catch (e) { r = { ok: false, code: e.apiCode || e.message }; }
  r.line = PUSH.slice();
  return JSON.stringify(r); })); };

/* change one config key on BOTH sides (a topic switch, demo mode, the token) */
const setCfg = (key, value) => {
  G.g.__K = key; G.g.__V = value;
  G.run(function () { _configCache = null; setConfigValue_(__K, __V); _configCache = null; return ''; });
  const row = db.SCHOOL_CONFIG.find(r => r.Key === key);
  if (row) row.Value = value; else db.SCHOOL_CONFIG.push({ __id: 'r' + (nextId++), Key: key, Value: value });
};
const setProp = (k, v) => { G.g.__K = k; G.g.__V = v; G.run(function () { PropertiesService.getScriptProperties().setProperty(__K, __V); return ''; }); };

const strip = rows => rows.map(r => { const o = Object.assign({}, r); delete o.__id; return o; });
const comparable = (name, rows) => strip(rows).map(r => {
  if (/AUDIT_LOG$/.test(name)) { const t = Date.parse(r.Timestamp); r.Timestamp = (isFinite(t) && Math.abs(Date.now() - t) < 120000) ? 'now' : r.Timestamp; }
  // inboxAdd_ makes IN-<ms>-<rand>; inboxAddMany_ (several teachers at once) makes IN-<ms>-<i>-<rand>
  // the moment a leave was filed or decided: equal when both sides wrote it within the same two minutes
  if (name === 'LEAVE_REQUEST') ['CreatedDate', 'Step1Date', 'Step2Date'].forEach(k => { const t = Date.parse(r[k]); if (r[k] && isFinite(t) && Math.abs(Date.now() - t) < 120000) r[k] = 'now'; });
  if (name === 'ADMIN_INBOX') { r.InboxID = /^IN-\d+(-\d+)+$/.test(r.InboxID) ? 'IN-…' : r.InboxID; r.Date = r.Date ? 'now' : r.Date; }
  return r;
});
const sameState = label => {
  const s = gasState(); const diff = [];
  Object.keys(s).forEach(k => { if (JSON.stringify(comparable(k, s[k])) !== JSON.stringify(comparable(k, db[k] || []))) diff.push(k); });
  ok_(label + ' — ทุกชีตเท่ากันทุกแถว' + (diff.length ? '  ต่างที่: ' + diff.join(', ') : ''), !diff.length);
  if (diff.length) diff.forEach(k => console.log('         ' + k + '\n           gas=' + JSON.stringify(comparable(k, s[k])).slice(0, 400) + '\n          host=' + JSON.stringify(comparable(k, db[k] || [])).slice(0, 400)));
};
/* a host push as Apps Script's harness records one: { to, text } — and only ever one text message */
const hostPushes = list => list.map(p => (p.messages.length === 1 && p.messages[0].type === 'text') ? { to: p.to, text: p.messages[0].text } : { to: p.to, bad: p.messages });

const got = {};
function step(a, fn, p, label) {
  const w = gas(fn, p), h = host(a, p);
  got[label] = { gas: w, host: h };
  const sameReply = JSON.stringify(w.ok ? { ok: true, data: w.data } : { ok: false, code: w.code }) === JSON.stringify(h.ok ? { ok: true, data: h.data } : { ok: false, code: h.code });
  ok_(a + ' · ' + label + ' — คำตอบเท่ากัน' + (sameReply ? '' : '\n         gas=' + JSON.stringify(w).slice(0, 300) + '\n        host=' + JSON.stringify(h).slice(0, 300)), sameReply);
  sameState(a + ' · ' + label);
  eq(a + ' · ' + label + ' — LINE: ผู้รับ ข้อความ ลำดับ เท่ากัน', hostPushes(h.line), w.line);
  return { gas: w, host: h };
}

/* the moment of a save, as both sides stamp it — equal when written within the same two minutes */
const near = v => { const t = Date.parse(String(v).replace(' ', 'T') + '+07:00'); return (v && isFinite(t) && Math.abs(Date.now() - t) < 120000) ? 'now' : v; };
const sameJ = label => {
  const s = gasState(), fix = rows => strip(rows).map(r => Object.assign(r, { UpdatedAt: near(r.UpdatedAt), SubmittedAt: near(r.SubmittedAt) }));
  eq(label + ' — DAILY_JOURNAL ทุกแถว ทุกช่อง', fix(db.DAILY_JOURNAL || []), fix(s.DAILY_JOURNAL));
};
const J = (sid, date) => strip(db.DAILY_JOURNAL).find(r => r.StudentID === sid && String(r.Date).slice(0, 10) === date) || null;
const R = 'submitJournal', F = 'handleSubmitJournal';
const full = { Mood: 'ยิ้ม', Health: 'ปกติ', Milk: [{ t: '09:00', ml: 120 }], MilkTimes: 2, Meals: { lunch: 'หมด' }, MealItems: ['ข้าว', 'ไก่'],
  Sleep: { from: '12:00', to: '14:00' }, Toilet: 'ปกติ', Activity: ['วาดรูป'], Skills: ['นับเลข'], Highlight: 'เล่นกับเพื่อน', HealthDetail: '',
  MilkTotal: 240, Water: 2, Theme: 'สัตว์', MilkUnit: 'ml' };
const P = (extra) => Object.assign({}, full, extra);

console.log('\n1) submitJournal — ร่าง (ไม่แจ้งใคร) → แก้ร่าง → ส่ง (🔔 + LINE ครอบครัว)');
let s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-1', date: TODAY, submit: false }), 'ร่างวันนี้ (เช็คอินแล้ว)');
sameJ('ร่างวันนี้');
eq('...ร่าง: ไม่มีกระดิ่ง ไม่มี LINE', [s.host.line.length, db.ADMIN_INBOX.length, (J('STD-1', TODAY) || {}).Status], [0, 0, 'DRAFT']);
s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-1', date: TODAY, submit: false, Highlight: 'แก้แล้ว' }), 'แก้ร่างเดิม');
sameJ('แก้ร่างเดิม');
eq('...แก้แถวเดิม ไม่เพิ่มแถว', [s.host.data && s.host.data.updated, db.DAILY_JOURNAL.filter(r => r.StudentID === 'STD-1' && String(r.Date).slice(0, 10) === TODAY).length], [true, 1]);
s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-1', date: TODAY, submit: true }), 'ส่งให้ผู้ปกครอง');
sameJ('ส่ง');
eq('...ส่งถึงแม่หนึ่งครั้งเดียว + กระดิ่งครอบครัว', [s.host.line.map(p => p.to), db.ADMIN_INBOX.map(r => r.StudentID + ':' + r.Category)], [['Uaaaaaaaaaa0001'], ['STD-1:parent']]);
ok_('...ข้อความมีลิงก์ดูรายละเอียด', !!s.host.line[0] && /liff\.line\.me\/2000000000-abcdefgh\?view=journal&student=STD-1/.test(s.host.line[0].messages[0].text));

console.log('\n2) 🔴 ด่านต่าง ๆ — ปฏิเสธ ไม่บันทึก ไม่ส่ง');
s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-1', date: TODAY, submit: false }), '🔴 ส่งไปแล้ว');
eq('🔴 ...JOURNAL_LOCKED', [s.host.code, s.host.ops, s.host.line.length], ['JOURNAL_LOCKED', 0, 0]);
s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-5', date: TODAY, submit: false }), '🔴 วันนี้ยังไม่เช็คอิน');
eq('🔴 ...NOT_CHECKED_IN', [s.host.code, s.host.ops], ['NOT_CHECKED_IN', 0]);
s = step(R, F, P({ staffId: 'STF-U', studentId: 'STD-1', date: PAST, submit: false }), '🔴 ครูต่างชั้น');
eq('🔴 ...NO_ACCESS', [s.host.code, s.host.ops], ['NO_ACCESS', 0]);
s = step(R, F, { staffId: 'STF-T', studentId: 'STD-5', date: PAST2, submit: true, Mood: '' }, '🔴 ส่งโดยไม่มีอารมณ์');
eq('🔴 ...MISSING_FIELDS', [s.host.code, s.host.ops], ['MISSING_FIELDS', 0]);
s = step(R, F, { staffId: 'STF-X', studentId: 'STD-5', date: PAST2, submit: false, Mood: 'ยิ้ม' }, '🔴 ไม่พบพนักงาน');
eq('🔴 ...STAFF_NOT_FOUND', s.host.code, 'STAFF_NOT_FOUND');

console.log('\n3) รูปภาพ — รูปใหม่ไป Apps Script · รูปที่อยู่ใน Drive แล้วไม่ถูกแตะ');
{ const before = JSON.stringify(db.DAILY_JOURNAL);
  const h = host(R, P({ staffId: 'STF-T', studentId: 'STD-5', date: PAST2, submit: false, Photo1: 'data:image/jpeg;base64,/9j/AAAA' }));
  eq('🔴 รูปใหม่ (data:image) → NOT_ON_FAST_HOST ไม่มีอะไรถูกบันทึก', [h.code, h.ops, JSON.stringify(db.DAILY_JOURNAL) === before], ['NOT_ON_FAST_HOST', 0, true]); }
s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-2', date: PAST2, submit: false, Photo1: 'https://drive.google.com/uc?id=abc' }), 'แก้ร่างที่มีรูปใน Drive แล้ว');
sameJ('รูปเดิม');
{ const j = J('STD-2', PAST2) || {};
  eq('...URL รูปเดิม · ความเห็นผู้ปกครอง · คำตอบครู อยู่ครบ', [j.Photo1, j.ParentComment, j.TeacherReply], ['https://drive.google.com/uc?id=abc', 'ขอบคุณ', 'ค่ะ']); }
s = step(R, F, P({ staffId: 'STF-H', studentId: 'STD-3', date: PAST, submit: true }), 'หัวหน้าครูส่งของชั้นอื่น (เด็กไม่มีผู้ปกครอง)');
sameJ('หัวหน้าครู');
eq('...ผู้เขียนคือหัวหน้าครู ไม่มี LINE', [(J('STD-3', PAST) || {}).TeacherID, s.host.line.length], ['STF-H', 0]);

setCfg('NotifyParentJournal', 'app');
s = step(R, F, P({ staffId: 'STF-T', studentId: 'STD-1', date: PAST, submit: true }), "สวิตช์ 'app' อย่างเดียว");
eq("...ไม่มี LINE", s.host.line.length, 0);
setCfg('NotifyParentJournal', 'app,line');

console.log('\n4) submitJournalsMany — ส่งร่างหลายคนพร้อมกัน: สามช่องสถานะ ไม่แตะเนื้อหา');
const RM = 'submitJournalsMany', FM = 'handleSubmitJournalsMany';
const late = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(Date.now() - 3 * 86400e3));
for (const [sid, mood] of [['STD-5', 'ยิ้ม'], ['STD-2', '']]) step(R, F, P({ staffId: 'STF-T', studentId: sid, date: late, submit: false, Mood: mood }), 'ร่าง ' + sid + ' ' + late);
const contentOf = () => JSON.stringify(strip(db.DAILY_JOURNAL).filter(r => String(r.Date).slice(0, 10) === late).map(r => [r.StudentID, r.Mood, r.Meals, r.Highlight, r.Photo1]));
const content = contentOf();
s = step(RM, FM, { staffId: 'STF-T', date: late, studentIds: ['STD-5', 'STD-2'] }, 'ส่งสองคน (คนหนึ่งไม่มีอารมณ์)');
sameJ('ส่งหลายคน');
eq('...ส่ง STD-5 · ข้าม STD-2 (MISSING_MOOD)', s.host.ok ? [s.host.data.sent.map(x => x.studentId), s.host.data.skipped.map(x => x.studentId + ':' + x.reason)] : s.host.code,
   [['STD-5'], ['STD-2:MISSING_MOOD']]);
eq('...เนื้อหาไม่ถูกแตะ', contentOf(), content);
s = step(RM, FM, { staffId: 'STF-T', date: late, studentIds: ['STD-5'] }, 'ส่งซ้ำ');
eq('...ALREADY_SENT', s.host.ok ? s.host.data.skipped.map(x => x.reason) : s.host.code, ['ALREADY_SENT']);
step(R, F, P({ staffId: 'STF-T', studentId: 'STD-1', date: late, submit: false }), 'ร่าง STD-1 ' + late);
s = step(RM, FM, { staffId: 'STF-T', date: late, studentIds: ['STD-1'] }, 'ส่งย้อนหลัง เด็กที่มีผู้ปกครองใช้ LINE');
eq('...LINE ถึงแม่หนึ่ง บอกว่าส่งย้อนหลัง', s.host.line.map(p => p.to + ':' + /ส่งย้อนหลัง/.test(p.messages[0].text)), ['Uaaaaaaaaaa0001:true']);
s = step(RM, FM, { staffId: 'STF-T', date: late, studentIds: ['STD-3'] }, '🔴 เด็กชั้นอื่นในชุด');
eq('🔴 ...ทั้งชุดถูกปฏิเสธ ไม่บันทึก', [s.host.code, s.host.ops], ['NO_ACCESS', 0]);
s = step(RM, FM, { staffId: 'STF-T', date: '2026-10-01', studentIds: ['STD-5'] }, '🔴 เกิน 7 วัน');
eq('🔴 ...TOO_LATE', s.host.code, 'TOO_LATE');

console.log('\n5) 🔴 สิ่งที่ประกาศไว้');
const D = ROUTES.PORTED.submitJournal;
ok_('ไม่ประกาศ CONSENTS (อ่านเฉพาะเมื่อมีรูปใหม่ ซึ่งไป Apps Script อยู่แล้ว)', D.reads.indexOf('CONSENTS') < 0);
{ const code = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'Journal.gs'), 'utf8');
  const fields = (/var JOURNAL_FIELDS = \[([\s\S]*?)\];/.exec(code) || [])[1] || '';
  const want = [...fields.replace(/\/\/[^\n]*/g, '').matchAll(/'(\w+)'/g)].map(m => m[1]).concat(['Date', 'StudentID', 'TeacherID', 'Status', 'UpdatedAt', 'SubmittedAt']);
  eq('ช่องที่เขียนได้ = JOURNAL_FIELDS + 6 ช่องของระบบ (ตรงกับ Journal.gs)', D.writes.DAILY_JOURNAL.slice().sort(), want.sort()); }

console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
