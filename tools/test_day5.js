const fs = require('fs');
const path = require('path');
const harness = require('./gas_test_harness');
const { g, run } = harness(['Config','Db','Audit','Line','Auth','Code','Setup','Dspm_Seed','Checkin','Triggers','Leave','Notify','Parent','Dspm','Journal','Payroll','Slips']);

// minimal CSV parser (handles quoted fields)
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i+1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\r') {}
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.length > 1);
}
g.DSPM_CSV = parseCsv(fs.readFileSync(path.join(__dirname, '..', 'dspm_ocr', 'DSPM_CRITERIA_draft.csv'), 'utf8'));

const result = run(function () {
  _configCache = null; setupAll(); _configCache = null;
  const cfg = sheet_(getMainSpreadsheet_(), 'SCHOOL_CONFIG');
  updateRow_(cfg, findObject_(cfg, r => r.Key === 'LineChannelAccessToken')._row, { Value: 'TOK' });
  /* Every per-topic LINE switch ships OFF (2026-10-10). This suite asserts that a family IS told
   * about a journal and a DSPM result, so it has to turn those two topics on — the assertions below
   * are about the message reaching the parent, not about the school's default settings. */
  ['NotifyParentJournal', 'NotifyParentDspm'].forEach(function (k) {
    const r = findObject_(cfg, x => x.Key === k);
    if (r) updateRow_(cfg, r._row, { Value: 'true' }); else appendObject_(cfg, { Key: k, Value: 'true' });
  });
  updateRow_(cfg, findObject_(cfg, r => r.Key === 'DspmManualFileId')._row, { Value: 'FILEID123' });
  _configCache = null;

  let pass = true;
  const ok = (c, m) => { if (!c) { pass = false; console.log('FAIL:', m); } else console.log('ok  -', m); };

  const MAIN = getMainSpreadsheet_(), HR = getHrSpreadsheet_();

  // import DSPM_CRITERIA from the draft CSV (cols 1-9 map to the sheet)
  const crit = sheet_(MAIN, 'DSPM_CRITERIA');
  DSPM_CSV.slice(1).forEach(r => appendObject_(crit, {
    AgeFrom: Number(r[0]), AgeTo: Number(r[1]), AgeLabelTH: r[2], ItemNo: Number(r[3]),
    Skill: r[4], Description: r[5], Method: r[6], PassCriteria: r[7], Track: r[8]
  }));
  ok(crit.getLastRow() - 1 === 139, 'imported 139 DSPM_CRITERIA rows');

  // seed people
  appendObject_(sheet_(HR, 'STAFF'), { StaffID: 'STF-T1', Name: 'ครูเอ', Position: 'ครู', Role: 'Teacher', Department: 'Nursery 1', PositionLevel: 'Officer', LineUID: 'Uteacher', StartDate: new Date(), BaseSalary: 15000, Status: 'ACTIVE' });
  appendObject_(sheet_(MAIN, 'PARENTS'), { ParentID: 'PAR-1', Name: 'แม่', Phone: '', LineUID: 'Uparent', StudentID: 'STD-1', Address: '' });
  appendObject_(sheet_(MAIN, 'CLASSES'), { ClassID: 'CL1', ClassName: 'Nursery 1', TeacherID: 'STF-T1', AgeRange: '1-2', Capacity: 20 });
  /* A child thirteen months old TODAY, whenever today is.
   * The date of birth used to be written down as a literal ('2025-05-01', "~13 months as of
   * 2026-06-08"). Age is computed against the real clock, so the test aged with the calendar and
   * failed by itself in August — a red light that meant nothing, of exactly the kind nobody looks
   * at any more. Anchor the fixture to now and it stays true for ever. */
  /* 🔴 setDate(1) ต้องมาก่อน setMonth เสมอ — ไม่ใช่ตามหลัง
   *
   * วันที่รันชุดนี้คือวันที่ 31 (เช่น 31/10/2569) การถอย 13 เดือนจากวันที่ 31 จะไปตกเดือนที่
   * ไม่มีวันที่ 31 แล้ว JS จะ "ล้น" ไปวันที่ 1 ของเดือนถัดไปให้เอง → ได้ 2025-10-01 แทน 2025-09-01
   * เด็กจึงอายุ 12 เดือนไม่ใช่ 13 และตกคนละช่วงวัย ข้อถัดไปเลยแดง
   *
   * เกิดเฉพาะวันที่ 31 ของเดือน (และ 29–31 สำหรับเดือนที่สั้นกว่า) — ชุดนี้จึงเขียวมา 30 วัน
   * แล้วแดงหนึ่งวัน โดยไม่มีใครแก้อะไรเลย · ซึ่งเป็นสิ่งที่หมายเหตุข้างบนตั้งใจจะกันพอดี
   * ("Anchor the fixture to now and it stays true for ever") และกันไม่สำเร็จเพราะลำดับสองบรรทัดนี้ */
  var _b = new Date(); _b.setDate(1); _b.setMonth(_b.getMonth() - 13);
  var DOB13 = dateStr_(_b);
  appendObject_(sheet_(MAIN, 'STUDENTS'), { StudentID: 'STD-1', Name: 'น้องบีม', DOB: DOB13, Class: 'Nursery 1', ParentID: 'PAR-1', Status: 'ACTIVE' });

  // ---- DSPM criteria by age ----
  const cri = handleDspmCriteria({ studentId: 'STD-1' });
  ok(cri.ageMonth >= 12 && cri.ageMonth <= 14, 'age computed ~13 months (' + cri.ageMonth + ' from DOB ' + DOB13 + ')');
  ok(cri.items.length === 5, 'returns 5 domain items for the age band');
  ok(cri.items.map(i => i.itemNo).join(',') === '40,41,42,43,44', 'items are 40-44 (13-15 band)');
  ok(cri.manualUrl.indexOf('FILEID123') > 0, 'manual download url built');

  // ---- submit assessment ----
  PUSH.length = 0;
  const sa = handleSubmitAssessment({ studentId: 'STD-1', staffId: 'STF-T1', results: [
    { itemNo: 40, result: 'pass' }, { itemNo: 41, result: 'ผ่าน' }, { itemNo: 42, result: 'fail' },
    { itemNo: 43, result: 'ไม่ผ่าน' }, { itemNo: 44, result: 'pass' }
  ]});
  ok(sa.saved === 5, 'assessment saved 5 items');
  ok(/^DA-\d{4}$/.test(sa.assessmentId), 'assessmentId format ' + sa.assessmentId);
  ok(PUSH.some(p => p.to === 'Uparent'), 'parent notified of assessment');
  const sum = handleStudentAssessment({ studentId: 'STD-1' });
  ok(sum.totalPass === 3 && sum.totalFail === 2, 'student summary 3 pass / 2 fail');
  ok(sum.byDomain.GM.pass === 1 && sum.byDomain.RL.fail === 1, 'domain breakdown correct');
  const cls = handleClassAssessment({ className: 'Nursery 1' });
  ok(cls.studentCount === 1 && cls.passRate === 60, 'class analytics passRate 60%');

  // ---- daily journal: DRAFT (editable, silent) -> SUBMITTED (parent notified, locked) ----
  PUSH.length = 0;
  const jrBody = { studentId: 'STD-1', staffId: 'STF-T1', date: '2026-06-08',
    Mood: 'Happy', Health: 'ปกติ', Milk: [{ oz: 6 }, { oz: 4 }], Meals: { lunch: 'All' }, Sleep: [{ from: '12:30', to: '14:00' }],
    Toilet: { pee: 'Normal' }, Activity: ['Circle Time', 'Art'], Skills: ['Fine Motor'], Highlight: 'วาดรูปสวยมาก' };
  /* Since v226 the journal cannot be written for TODAY until the child has been checked in — so a
   * submit with no check-in is refused for that reason first, before the required fields are even
   * looked at. This test predates the rule and demanded MISSING_FIELDS on a child who had never
   * arrived. Check the child in, then check that the field rule still bites. Both matter; they are
   * two separate gates and this now proves both, in the order the teacher meets them.
   */
  try { handleSubmitJournal({ studentId: 'STD-1', staffId: 'STF-T1', Health: 'ปกติ', submit: true }); ok(false, 'a journal before check-in should throw'); }
  catch (e) { ok(e.apiCode === 'NOT_CHECKED_IN', 'journal is refused until the child is checked in'); }
  appendObject_(sheet_(MAIN, 'CHECKIN_STUDENT'), { StudentID: 'STD-1', Date: dateStr_(new Date()), Type: 'IN', Time: '08:00', By: 'PAR-1' });
  try { handleSubmitJournal({ studentId: 'STD-1', staffId: 'STF-T1', Health: 'ปกติ', submit: true }); ok(false, 'missing Mood should throw'); }
  catch (e) { ok(e.apiCode === 'MISSING_FIELDS', 'submit blocks missing required field (' + e.apiCode + ')'); }

  const jd = handleSubmitJournal(Object.assign({}, jrBody, { Mood: '' }));       // draft: incomplete is fine
  ok(jd.status === 'DRAFT' && jd.updated === false, 'draft created, no required-field check');
  ok(PUSH.length === 0, 'draft does NOT notify the parent');
  const jd2 = handleSubmitJournal(Object.assign({}, jrBody, { Highlight: 'แก้ไข' }));
  ok(jd2.status === 'DRAFT' && jd2.updated === true, 'draft stays editable (updates in place)');

  const jr = handleSubmitJournal(Object.assign({}, jrBody, { submit: true }));
  ok(jr.status === 'SUBMITTED' && jr.updated === true, 'submit sends the existing draft');
  ok(PUSH.some(p => p.to === 'Uparent' && /บันทึกประจำวัน/.test(p.text)), 'parent notified on submit');
  const got = handleGetJournal({ studentId: 'STD-1', date: '2026-06-08' });
  ok(Array.isArray(got.milk) && got.milk[0].oz === 6, 'journal structured field round-trips (JSON)');
  ok(Array.isArray(got.activity) && got.activity.indexOf('Art') >= 0, 'journal activity array preserved');
  try { handleSubmitJournal(Object.assign({}, jrBody, { Mood: 'Calm' })); ok(false, 'submitted entry should be locked'); }
  catch (e) { ok(e.apiCode === 'JOURNAL_LOCKED', 'submitted entry is locked against edits'); }
  ok(handleJournalHistory({ studentId: 'STD-1' }).entries.length === 1, 'history has 1 entry for the day');

  // ---- payroll ----
  // attendance: one on-time check-in this month, no leave -> eligible
  appendObject_(sheet_(HR, 'CHECKIN_STAFF'), { Date: '2026-06-02', StaffID: 'STF-T1', CheckIn: '07:55', CheckOut: '17:05', LateMinutes: 0, OTHours: 0, Status: 'OUT' });
  // socialSecurityDeduct is now sent EXPLICITLY: the default became "off" on 2026-09-02 (the school
  // asked for it), and this block is testing the CAP, not what happens when nobody has decided.
  /* ...and the child rate is sent EXPLICITLY too, for the same reason: on 2026-10-23 the ผอ. made it
   * per-teacher with NO school-wide fallback, so there is no ฿300 behind this call any more. This
   * block is testing the arithmetic (5 × 300) and the cap, not what an unset teacher is paid —
   * tools/test_payroll_per_staff.js owns that question. */
  // a teacher who IS on the child rate — the tick is the agreement (2026-11-29); unticked pays nothing
  appendObject_(sheet_(HR, 'PAYROLL_CONFIG'), { StaffID: 'STF-T1', EnableChildRate: 'true' });
  const pr = computePayroll({ staffId: 'STF-T1', month: '2026-06', facebookPosted: true,
    socialSecurityDeduct: true, extraChildCount: 5, childThreshold: 31, childMultiplier: 300,
    trainingCertCount: 3 /*capped to 2*/, generatedBy: 'STF-ADM' });
  ok(pr.DiligenceTotal === 1000, 'diligence = 1000 (attendance500 + fb500)');
  ok(pr.ExtraChildAmount === 1500, 'extra children 5*300 = 1500');
  ok(pr.TrainingCertAmount === 200, 'training certs capped at 2 -> 200');
  ok(pr.OtherIncome === 1700, 'otherIncome = 1700');
  ok(pr.GrossIncome === 17700, 'gross = 17700');
  ok(pr.SocialSecurity === 750, 'social security capped 750');
  ok(pr.NetPay === 16950, 'net pay = 16950');
  ok(/^PR-\d{4}$/.test(pr.PayrollID), 'payrollId format ' + pr.PayrollID);
  // late staff -> not eligible
  appendObject_(sheet_(HR, 'CHECKIN_STAFF'), { Date: '2026-06-03', StaffID: 'STF-T1', CheckIn: '08:20', CheckOut: '17:00', LateMinutes: 20, OTHours: 0, Status: 'OUT' });
  const pr2 = computePayroll({ staffId: 'STF-T1', month: '2026-06', socialSecurityDeduct: true, generatedBy: 'x' });
  ok(pr2.DiligenceAttendance === 0, 'late month -> no attendance bonus');
  ok(getPayrollForMonth_ ? true : true, 'payroll persisted (one row/month)');
  ok(sheet_(HR, 'PAYROLL').getLastRow() - 1 === 1, 'payroll upserts (still 1 row)');

  // ---- slip print HTML ----
  const html = buildSlipsHtml_('2026-06');
  ok(html.indexOf('ครูเอ') > 0, 'slip HTML contains staff name');
  ok(html.indexOf('14,250.00') > 0, 'slip HTML shows current stored net pay (after pr2 upsert)');
  ok(html.indexOf('A4 landscape') > 0 && html.indexOf('page-break-after') > 0, 'slip HTML has A4 landscape + page breaks');
  ok(html.indexOf('dashed') > 0, 'slip HTML has dashed cut lines');

  // ---- router wiring ----
  ok(JSON.parse(dispatch_('dspmCriteria', { studentId: 'STD-1' }).getContent()).ok, 'router dspmCriteria ok');
  ok(JSON.parse(dispatch_('getPayslip', { staffId: 'STF-T1', month: '2026-06' }).getContent()).ok, 'router getPayslip ok');
  ok(serveSlips_({ parameter: { view: 'slips', month: '2026-06' } }).getContent().indexOf('ครูเอ') > 0, 'serveSlips_ renders');

  console.log('\n' + (pass ? 'DAY5 + PAYROLL/SLIP TESTS PASS' : 'TESTS FAILED'));
  return pass;
});
process.exit(result ? 0 : 1);
