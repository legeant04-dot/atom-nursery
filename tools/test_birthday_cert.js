/**
 * tools/test_birthday_cert.js — 🎂 birthday greeting · 🎓 certificate notice · 📄 payslip LINE (2026-12-24)
 *   node tools/test_birthday_cert.js
 *
 * The ผอ. asked for three family/staff messages in one go. Each is a TOPIC like the other fifteen, so
 * each must (a) send nothing until the school ticks it, (b) reach every parent once and nobody twice,
 * and (c) say the same thing in the app as on LINE. Run against the real src/Line.gs + src/Birthday.gs
 * in a sandbox — reading the source would pass on code that looks right and is not.
 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const R = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const decom = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
let pass = 0, fail = 0;
function eq(l, got, want) {
  const o = JSON.stringify(got) === JSON.stringify(want);
  console.log((o ? '  ok   ' : '  FAIL ') + l + (o ? '' : '\n         got =' + JSON.stringify(got) + '\n         want=' + JSON.stringify(want)));
  o ? pass++ : fail++;
}
function ok_(l, c) { console.log((c ? '  ok   ' : '  FAIL ') + l); c ? pass++ : fail++; }

const line = R('src/Line.gs'), bday = R('src/Birthday.gs'), app = R('webapp/app.js');

// ══════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n1) ข้อความอวยพร: ในแอปกับ LINE ต้องเป็นข้อความเดียวกัน');
// ══════════════════════════════════════════════════════════════════════════════════════════════
const grab = (src, re) => { const m = re.exec(src); if (!m) return null; const o = {};
  for (const x of m[1].matchAll(/(\d):\s*'([^']*)'/g)) o[x[1]] = x[2]; return o; };
const gs = grab(bday, /var BDAY_BODY_ = \{([\s\S]*?)\n\};/);
const cl = grab(app, /const BDAY_BODY = \{([\s\S]*?)\n  \};/);
ok_('อ่านข้อความทั้งสองฝั่งได้', !!gs && !!cl);
eq('🔴 ข้อความ 1 / 2 / 3 / 4+ ขวบ ตรงกันทุกคำ', cl, gs);
eq('มีครบ 4 ช่วงอายุ', Object.keys(gs || {}), ['1', '2', '3', '4']);

// ══════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n2) รันของจริงใน sandbox');
// ══════════════════════════════════════════════════════════════════════════════════════════════
function box(opts) {
  const cfg = Object.assign({ LineChannelAccessToken: 'tok', SchoolName: 'Atom Nursery', LiffID: 'L-1' }, opts.cfg || {});
  const props = {};
  const ctx = {
    PUSH: [], BELL: [], TODAY: opts.today || '2026-12-24',
    getConfig_: (k, d) => (cfg[k] === undefined || cfg[k] === '') ? d : cfg[k],
    getMainSpreadsheet_: () => ({}), sheet_: (ss, n) => n,
    readObjects_: n => (opts.sheets || {})[n] || [],
    findObject_: (n, f) => ((opts.sheets || {})[n] || []).find(f) || null,
    inboxAddStudent_: (c, t, r, s) => ctx.BELL.push({ c, t, r, s }),
    engineDispatch_: (a, p) => ({ birthdays: opts.birthdays || [] }),
    dateStr_: () => ctx.TODAY, ymdCell_: v => String(v || '').slice(0, 10),
    apiError_: (c, m) => new Error(c + ':' + m),
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = v; } }) },
    UrlFetchApp: { fetch: (u, o) => { ctx.PUSH.push(JSON.parse(o.payload)); return { getResponseCode: () => 200, getContentText: () => '' }; } },
    Logger: { log: () => {} }, LINE_DEFER_: null
  };
  vm.createContext(ctx);
  vm.runInContext(line + '\n' + bday + '\nthis.lineSendCfg_=function(){return {mode:"on",allow:{},count:0};};', ctx);
  return ctx;
}
const SHEETS = { PARENTS: [{ StudentID: 'S1', LineUID: 'Ua' }, { StudentID: 'S2', LineUID: 'Uz' }],
                 USER_LINKS: [{ StudentID: 'S1', UserUID: 'Ua' }, { StudentID: 'S1', UserUID: 'Ub' }] };
const KID = { studentId: 'S1', nick: 'มะลิ', name: 'ด.ญ. มะลิ', day: 24, turning: 2 };

{
  const c = box({});
  const t1 = c.birthdayText_(1, 'มะลิ'), t3 = c.birthdayText_(3, 'น้องมะลิ'), t5 = c.birthdayText_(5, 'มะลิ');
  ok_('1 ขวบ ใส่ชื่อโรงเรียน', /คุณครูทุกคนที่ Atom Nursery ขอให้/.test(t1.body));
  eq('ชื่อเล่นที่มี "น้อง" อยู่แล้ว ไม่กลายเป็น "น้องน้อง"', t3.nong, 'น้องมะลิ');
  ok_('5 ขวบ ใช้ข้อความ 4+ และหัวข้อบอกอายุจริง', t5.title === 'สุขสันต์วันเกิด 5 ขวบ' && t5.body === c.BDAY_BODY_[4].replace('{school}', 'Atom Nursery'));
  ok_('ข้อความเต็ม (กระดิ่ง) ตรงรูปแบบที่ ผอ. อนุมัติ', /^🎂 สุขสันต์วันเกิด 1 ขวบ น้องมะลิ 🎉 .+ 💛$/.test(t1.full));
  const c2 = box({ cfg: { SchoolName: '' } });
  ok_('ไม่ได้ตั้งชื่อโรงเรียน → "ที่โรงเรียน" ประโยคยังอ่านได้', /คุณครูทุกคนที่โรงเรียน ขอให้/.test(c2.birthdayText_(1, 'x').body));
}
{
  const c = box({ sheets: SHEETS, birthdays: [KID] });
  c.birthdayMorning_();
  eq('🔴 ยังไม่ได้ติ๊กหัวข้อ → ไม่ส่งอะไรเลย', [c.PUSH.length, c.BELL.length], [0, 0]);
}
{
  const c = box({ cfg: { NotifyParentBirthday: 'app' }, sheets: SHEETS, birthdays: [KID] });
  c.birthdayMorning_();
  eq('ติ๊กแค่ 📱 → กระดิ่ง 1 แถว ไม่มี LINE', [c.BELL.length, c.PUSH.length], [1, 0]);
  eq('...แถวกระดิ่งเป็นของเด็กคนนั้น', [c.BELL[0].s, c.BELL[0].r], ['S1', 'bday|S1']);
}
{
  const c = box({ cfg: { NotifyParentBirthday: 'app,line' }, sheets: SHEETS,
    birthdays: [KID, { studentId: 'S2', nick: 'ต้น', day: 25, turning: 3 }] });
  c.birthdayMorning_();
  eq('🔴 ส่ง LINE ถึงผู้ปกครองทุกคนของเด็กคนนั้น คนละครั้ง (Ua ซ้ำใน 2 ตาราง)', c.PUSH.map(p => p.to).sort(), ['Ua', 'Ub']);
  eq('...ไม่ส่งถึงเด็กที่วันเกิดไม่ใช่วันนี้', c.PUSH.some(p => p.to === 'Uz'), false);
  const m = c.PUSH[0].messages[0];
  ok_('เป็น Flex bubble มี header / body / footer', m.type === 'flex' && m.contents.type === 'bubble' && !!m.contents.header && !!m.contents.body && !!m.contents.footer);
  ok_('หัวสีชมพู "สุขสันต์วันเกิด 2 ขวบ" + "น้องมะลิ"', m.contents.header.backgroundColor === '#E8578A'
    && /สุขสันต์วันเกิด 2 ขวบ/.test(m.contents.header.contents[0].text) && m.contents.header.contents[1].text === 'น้องมะลิ');
  ok_('ปุ่มเปิดแอปเป็นลิงก์ LIFF (https)', /^https:\/\/liff\.line\.me\/L-1/.test(m.contents.footer.contents[0].action.uri));
  ok_('altText ไม่ว่างและไม่เกิน 400 ตัว', m.altText.length > 0 && m.altText.length <= 400);
  c.PUSH.length = 0; c.BELL.length = 0;
  c.birthdayMorning_();
  eq('🔴 trigger ยิงซ้ำในวันเดียวกัน → ไม่ส่งซ้ำ', [c.PUSH.length, c.BELL.length], [0, 0]);
  c.TODAY = '2027-12-24'; c.birthdayMorning_();
  eq('...แต่ปีหน้าส่งได้อีก', c.PUSH.length, 2);
}
{
  const c = box({ cfg: { NotifyParentBirthday: 'app,line', LiffID: '' }, sheets: SHEETS, birthdays: [KID] });
  c.birthdayMorning_();
  ok_('ไม่มี LiffID → ไม่มีปุ่ม (ไม่ส่งปุ่มลิงก์เสีย)', c.PUSH.length === 2 && !c.PUSH[0].messages[0].contents.footer);
}
{
  const c = box({ cfg: { NotifyParentBirthday: 'app' }, today: '2027-02-28', sheets: SHEETS,
    birthdays: [{ studentId: 'S1', nick: 'a', day: 29, turning: 3 }, { studentId: 'S2', nick: 'b', day: 27, turning: 2 }] });
  c.birthdayMorning_();
  eq('เด็กเกิด 29 ก.พ. ได้รับคำอวยพรวันที่ 28 ในปีที่ไม่มี 29', c.BELL.map(b => b.s), ['S1']);
  const c2 = box({ cfg: { NotifyParentBirthday: 'app' }, today: '2028-02-28', sheets: SHEETS,
    birthdays: [{ studentId: 'S1', nick: 'a', day: 29, turning: 4 }] });
  c2.birthdayMorning_();
  eq('...แต่ปีอธิกสุรทินรอวันที่ 29', c2.BELL.length, 0);
}
{
  const c = box({ cfg: { NotifyParentBirthday: 'app' }, sheets: SHEETS, birthdays: [{ studentId: 'S1', nick: 'a', day: 24, turning: 0 }] });
  c.birthdayMorning_();
  eq('อายุยังไม่ถึง 1 ขวบ → ไม่มีวันเกิดให้อวยพร', c.BELL.length, 0);
}
{
  const st = { StudentID: 'S1', Nickname: 'มะลิ' };
  const off = box({ sheets: SHEETS }); off.notifyCertIssued_(st);
  eq('🎓 ใบประกาศ: ยังไม่ติ๊ก → ไม่ส่ง', [off.PUSH.length, off.BELL.length], [0, 0]);
  const on = box({ cfg: { NotifyParentCertificate: 'app,line' }, sheets: SHEETS }); on.notifyCertIssued_(st);
  eq('🎓 ติ๊กทั้งคู่ → กระดิ่ง 1 + LINE ถึงผู้ปกครอง 2 คน', [on.BELL.length, on.PUSH.length], [1, 2]);
  const m = on.PUSH[0].messages[0].contents;
  ok_('🎓 หัวสีทอง "ใบประกาศนียบัตร" / "น้องมะลิ · จบการศึกษา" + ปุ่ม "เปิดดูใบประกาศ"', m.header.backgroundColor === '#B8902E'
    && /ใบประกาศนียบัตร/.test(m.header.contents[0].text) && m.header.contents[1].text === 'น้องมะลิ · จบการศึกษา'
    && m.footer.contents[0].action.label === 'เปิดดูใบประกาศ');
  eq('🎓 กระดิ่งเปิดใบประกาศของเด็กคนนั้น', on.BELL[0].r, 'cert|S1');
}
{
  const c = box({ sheets: { STUDENTS: [{ StudentID: 'S1', CertIssuedDate: '' }, { StudentID: 'S2', CertIssuedDate: '2026-12-20', Nickname: 'ต้น' }] } });
  c.handleCertText = () => ({ CertTitleTH: 't' }); c.handleCertAssets = () => ({ bg: 'b', sig: 's', font: '' });
  eq('myCertificate: ยังไม่ออก → issued:false และไม่ส่งรูป/ลายเซ็นออกไป', c.handleMyCertificate({ studentId: 'S1' }), { issued: false });
  const d = c.handleMyCertificate({ studentId: 'S2' });
  ok_('myCertificate: ออกแล้ว → วันที่ + ข้อความ + artwork', d.issued && d.issueDate === '2026-12-20' && d.assets.sig === 's' && d.student.nick === 'ต้น');
}
{
  // the queue: a Flex queued inside dispatch_ is flushed as that object, not wrapped as text
  const c = box({});
  c.LINE_DEFER_ = []; vm.runInContext('LINE_DEFER_ = [];', c);
  vm.runInContext('lineFlexPush_("Uq", {type:"flex",altText:"a",contents:{type:"bubble"}}); lineDeferFlush_();', c);
  eq('Flex ที่เข้าคิว (หลังปลดล็อก) ส่งออกเป็น Flex ไม่ใช่ข้อความ', c.PUSH.map(p => p.messages[0].type), ['flex']);
}

// ══════════════════════════════════════════════════════════════════════════════════════════════
console.log('\n3) ประตู · trigger · สลิปเงินเดือน');
// ══════════════════════════════════════════════════════════════════════════════════════════════
const code = decom(R('src/Code.gs')), trg = decom(R('src/Triggers.gs')), cert = decom(R('src/Certificate.gs'));
const pay = R('src/Payroll.gs'), routes = R('server/routes.js');
ok_('🔴 myCertificate อยู่ในประตูเอกสารของครอบครัว (ครูเรียกไม่ได้)', /FAMILY_DOCS = \{[^}]*myCertificate: 1/.test(code));
ok_('🔴 ผู้ปกครองต้องระบุนักเรียน (แล้วตรวจว่าเป็นลูกตัวเอง)', /action === 'myCertificate'\) && !payload\.studentId/.test(code));
ok_('myCertificate มี route บน Apps Script', /myCertificate:\s*function \(p\) \{ return handleMyCertificate\(p\); \}/.test(code));
ok_('🎂 trigger 07:00 ทุกวัน', /newTrigger\('birthdayMorning_'\)\.timeBased\(\)\.atHour\(7\)/.test(trg));
ok_('🎂 ไม่ข้ามวันหยุด (วันเกิดคือวันเกิด)', !/isSchoolClosed_/.test(decom(bday)));
ok_('🎓 แจ้งเฉพาะครั้งแรกที่ออก (ออกใหม่ไม่แจ้งซ้ำ)', /if \(!\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(ymdCell_\(s\.CertIssuedDate\)\)\) first\.push\(s\)/.test(cert)
  && /first\.forEach\(function \(s\) \{ try \{ notifyCertIssued_\(s\)/.test(cert));
ok_('📄 สลิป: 🔔 ยังเขียนเสมอ', /inboxAdd_\('payslip',/.test(pay));
ok_('📄 สลิป: LINE เฉพาะเมื่อติ๊ก staff.payslip', /if \(lineTopicOn_\('staff\.payslip'\)\)/.test(pay));
{
  const m = /linePushText_\(st\.LineUID, ([\s\S]*?)\);\n/.exec(pay);
  ok_('🔴 📄 ข้อความ LINE ไม่มียอดเงิน (ไม่ขึ้นบนหน้าจอล็อก)', !!m && !/NetPay/.test(m[1]));
}
ok_('📄 fast host: markSalaryPaid อ่าน STAFF และประกาศ line:true', /markSalaryPaid: \{[^}]*reads: \['PAYROLL', 'ADMIN_INBOX', 'STAFF'\][\s\S]{0,140}line: true \}/.test(routes));
ok_('📄 หน้าตั้งค่า: ช่อง 📱 ของสลิปติ๊กไว้และล็อก', /k:'NotifyStaffPayslip'[^\n]*appAlways:true/.test(app) && /t\.appAlways\?`<input type="checkbox" checked disabled/.test(app));
ok_('🎓 ผู้ปกครองวาดใบประกาศจากคำอธิบายเดียวกับแอดมิน (certItemOf)', /certItemOf\(d\.student\|\|\{\}, d\.text, d\.assets, d\.issueDate, en\)/.test(app)
  && /map\(s=>certItemOf\(s, CERT_CFG, assets, issue, en\)\)/.test(app));

console.log('\n' + (fail ? 'FAILED' : 'PASSED') + ' ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
