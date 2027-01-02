/**
 * tools/test_shadow_routes.js — the 115 handlers that exist TWICE, and the class of bug that makes.
 *   node tools/test_shadow_routes.js
 *
 * WHY THIS FILE EXISTS. Twice in two days a change was made to webapp/engine.js, the suite went
 * green, and nothing happened on the live school:
 *
 *   v378  saveStaffSelf gained NameTH so a teacher could spell their own name.
 *   v379  insuranceStatus gained `policy` so a parent could read the cover the school bought.
 *
 * Both handlers have an EXPLICIT ROUTE in src/Code.gs, and an explicit route SHADOWS the engine —
 * dispatch_ looks in ROUTES first and only falls through to the engine when it finds nothing. So the
 * code the tests exercised was the copy that never runs. A green suite over a dead change is worse
 * than a red one: it is a change everybody believes shipped.
 *
 * There are 115 of these pairs. Most are deliberate and documented — the engine persists WHOLE
 * collections, which is how the 2026-07-09 wipe happened, so every CRUD write was moved to an
 * in-place route. The pairing is not the bug. The bug is editing one half.
 *
 * So this file does two things a per-feature test cannot:
 *
 *   1. NAMES THE 115. A route that becomes newly shadowed is a behaviour silently replaced — the
 *      dangerous direction — and the diff is printed so accepting it is a deliberate edit here.
 *   2. CHECKS THE CONTRACTS that have already been broken once, field by field. Where the two halves
 *      have to agree on a whitelist or a returned key, both are read out of the source and compared.
 *
 * It cannot prove 115 pairs agree about everything; nothing static can. It can make sure the next
 * person who edits one half is told about the other.
 */
const fs = require('fs'), path = require('path');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + (ok ? '' : '\n         got=' + JSON.stringify(got) + '\n        want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const codeGs = R('src/Code.gs'), eng = R('webapp/engine.js'),
      staffGs = R('src/Staff.gs'), day6 = R('src/Day6.gs');

/** every name in the ROUTES object of src/Code.gs (comments stripped, so a commented-out route is not one) */
function routeNames(src) {
  const block = /var ROUTES = \{([\s\S]*?)\n\};/.exec(src);
  if (!block) return [];
  const body = block[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...new Set((body.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/gm) || []).map(s => s.trim().replace(':', '')))];
}
/** every handler on the engine's H object (top-level keys only — four-space indent) */
function engineHandlers(src) {
  const body = src.slice(src.indexOf('const H = {'));
  return [...new Set((body.match(/^    ([A-Za-z_][A-Za-z0-9_]*)\s*:/gm) || []).map(s => s.trim().replace(':', '')))];
}

console.log('\n1) the parser found both sides');
const ROUTES = routeNames(codeGs), HANDLERS = engineHandlers(eng);
{
  ok_('the ROUTES table was found and is a real table', ROUTES.length > 100);
  ok_('...and the engine handlers too', HANDLERS.length > 200);
  // spot-check one of each kind, so a parser that silently matched nothing cannot pass
  ok_('a known route is in the route list', ROUTES.indexOf('submitJournal') >= 0);
  ok_('a known engine-only handler is NOT in it', ROUTES.indexOf('classList') < 0 && HANDLERS.indexOf('classList') >= 0);
}

console.log('\n2) THE 115 — a new one is a behaviour silently replaced');
{
  /* Sorted. Add a name here only when you have ALSO checked that the new route reproduces whatever
   * the engine handler did — that check is the entire point of adding it. Removing a name means the
   * engine took the job back, which is fine and also worth noticing. */
  const KNOWN = [
    /* billRunLast / undoBillRun (2026-09-30) — shadowed because they HAVE to be.
     *
     * BILLING is in NO_SHRINK_SHEETS: any full-collection rewrite that makes that sheet shorter is
     * aborted by WRITE_GUARD, deliberately, because a shrink there is how a stale read destroys a
     * school's billing history. The engine's undoBillRun removes rows from M.payments, so on GAS it
     * would be refused and the button would simply never work. src/BillRun.gs deletes the rows in
     * place instead — the same shape as deleteBill, which is already on this list for the same
     * reason. The engine version remains the statement of the rule and is what mock mode and
     * tools/test_bill_undo.js run on; that suite pins both sides against each other. */
    'billRunLast', 'undoBillRun',
    /* 📝 ใบสมัครออนไลน์ (2026-11-09) — src/Apply.gs runs engineDispatch_ first and then notifies: the
     * engine's decision is the only rule, the wrapper adds the bell. Same shape as addChildNew. */
    'submitApplication', 'setApplicationVisit', 'rejectApplication', 'approveApplication',
    // 📎 ระยะ 2 — private Drive files; the engine decides, Apply.gs holds the bytes
    'uploadApplicationDoc', 'applicationDocFile', 'deleteApplicationDoc',
    /* 💵 ค่าดูแลวันหยุด (2026-11-13) — src/HolidayCare.gs runs engineDispatch_('holidayAttendSet') FIRST
     * (the list, the prices, the bills and the paid-bill lock all decided there) and then tells each
     * family on the parent.bill topic, which the engine cannot. Same shape as the four above.
     * tools/test_holiday_care.js runs the engine rules AND the route against the old sheet header. */
    'holidayAttendSet',
    /* approvePayslip / adjustStaffPay / payAdjustHistory (2026-10-05) — shadowed for the same reason
     * as the two above. STAFF and PAYROLL are written by the engine as WHOLE COLLECTIONS, and STAFF
     * is in NO_SHRINK_SHEETS besides: a pay rise going out through a collection rewrite would carry
     * every other row with it, read from whatever that request happened to hydrate — the shape of
     * the 2026-07-09 wipe. src/PayAdjust.gs writes one row by its own row number. The engine keeps
     * the rules (mock mode and tools/test_pay_adjust.js run on them) and that suite pins both. */
    'approvePayslip', 'adjustStaffPay', 'payAdjustHistory',
    'addAnnouncement', 'addBigCleaning', 'addChildNew', 'addDepartment', 'addHoliday',
    'adminAddHolidayOT', 'adminAddOT', 'adminCancelOT', 'adminDeleteOT', 'adminEditOT',
    'adminResetPassword', 'adminRestoreOT', 'adminUpdateOT', 'allLeaves', 'approveInjury',
    'approveLeave', 'approveOT', 'approveTimeRequest', 'bigCleaningDays', 'cancelLeave',
    'cancelPrepay', 'changeStaffPassword', 'checkStaffPassword', 'claimParent', 'computePayroll',
    'confirmOT', 'confirmSlip', 'confirmTimeRequest', 'decideClassChange', 'deleteAnnouncement',
    'deleteBill', 'deleteDspmCriteria', 'deleteParent', 'deleteSlip', 'deleteStaff',
    'deleteStudentLeave', 'deleteStudentLeaves', 'dspmCriteria', 'editAnnouncement', 'editHoliday',
    'editLeave', 'editPrepay', 'editStudentAttendance', 'editStudentLeave', 'getPayslip',
    /* getStaffPassword left 2027-01-01: the engine copy is gone — no password can be read back (Password.gs) */
    'googleExchange', 'googleLink', 'googleLoginReady', 'insuranceList',
    'insuranceStatus', 'linkParentAdmin', 'markNotifsRead', 'markSalaryPaid', 'myPayslipMonths',
    'notifications', 'otCarryOver', 'parentCancelLeave', 'parentCheckin', 'parentEditLeave',
    'payCharge', 'payCombined', 'payCombinedCash', 'payOT', 'payPrepay', 'pendingLeaves',
    'recomputeContributions', 'recordCashPayment', 'registerNew', 'rejectSlip', 'rejectSlips', 'deleteSlips', 'saveDocInfo', 'docSignature', 'removeBigCleaning',
    'removeDepartment', 'removeHoliday', 'removeStudent', 'renameDepartment', 'requestPasswordReset',
    'saveDspmCriteria', 'saveFamilyParent', 'saveInsuranceAdmin', 'saveParent', 'saveParentComment',
    'savePlans', 'savePrepayTiers', 'saveQRCodes', 'saveSlipOk', 'saveStaff', 'saveStaffSelf',
    'saveStudent', 'saveStudentSelf', 'saveTeacherReply', 'setConfigVal', 'setLeaveQuota',
    'setRequireCheckin', 'setSchoolConfig', 'setStaffPause',
    /* v390. Both write ONE STUDENTS row in place; the engine persists whole collections, so it must
     * not be the live path for either. The rule they share — Status is never touched, and
     * studentEnded_ / studentPaused_ decide on the date — is stated in both copies. */
    'setStudentEnd', 'setStudentPause',
    /* A DELIBERATE SHADOW THAT IS NOT A RISK, and the reason is worth stating because every other
     * name on this list IS one. The shadowing rule exists because two copies of the same logic drift
     * apart silently. There is no same logic here: sessions only exist on GAS, so the engine entry
     * is a stub that answers so the profile button does not fail with UNKNOWN_ACTION in mock mode.
     * Nothing in the engine version could ever be the behaviour live is supposed to have. */
    'signOutEverywhere',
    /* v400 CERTIFICATES — the same "not a risk" case as signOutEverywhere above, and for the same
     * reason: the live behaviour cannot exist in the engine at all.
     *
     *   certAssets / saveCertAsset — read and write FILES in Drive. The engine entries answer
     *     { bg:'', sig:'' } and a validation error, so the local build renders the no-artwork
     *     fallback instead of failing with UNKNOWN_ACTION. There is no shared logic to drift.
     *   markCertIssued — writes one AUDIT row. The engine entry counts and returns.
     *   certText / saveCertText — this pair IS real duplication, twelve SCHOOL_CONFIG keys with the
     *     same defaults on both sides. §6 of this file is the general warning; the specific guard is
     *     in tools/test_certificate.js, which asserts the two default sets are identical rather than
     *     trusting that two lists stay in step.
     *
     * certStudents is deliberately NOT here — it is a pure read over STUDENTS with no sheet or Drive
     * call, so the engine stays its only implementation and there is nothing to keep in step. */
    'certAssets', 'certText', 'markCertIssued', 'saveCertAsset', 'saveCertText',
    /* 2026-12-24 myCertificate — the family's own copy. Same case as certAssets: the live one adds the
     * artwork from Drive; the engine copy answers the same shape with empty assets so mock mode renders
     * the no-artwork fallback. Both read the same two STUDENTS cells; tools/test_birthday_cert.js pins it. */
    'myCertificate',
    /* v407 งดคำนวณ OT. Real duplication, and it decides MONEY — a day on this list is a day of
     * late-pickup charges the school does not collect. The list lives in SCHOOL_CONFIG, which only
     * exists on GAS, so the pair is unavoidable; tools/test_ot_waiver.js asserts that both copies
     * answer the same for the same day, including the boundary the school cares about most — that
     * the day AFTER the range is charged normally, with nobody switching anything back. */
    'otWaiveDays', 'saveOtWaiveDays',
    'slipDiag',
    'staffCheckin', 'staffCheckout', 'staffStudentCheckin', 'studentAbsence', 'studentAssessment',
    'submitAssessment', 'submitClassChange', 'submitInjury', 'submitInsurance', 'submitJournal',
    'submitLeave', 'submitTimeRequest', 'teacherPayOT', 'teacherStudentLeave', 'unlinkStudent',
    'unlockJournal', 'uploadSlip', 'verifySlip',
    /* v427 BULK SEND / RECALL OF DAILY REPORTS. Real duplication and it has to be: the live pair
     * writes three cells on one row at a time (DAILY_JOURNAL is in NO_SHRINK_SHEETS, and the engine
     * persists whole collections), flushes the per-day cache key, and pushes LINE to the families.
     * None of that can live in the engine.
     *
     * The rule they share, and the reason both copies state it: NEITHER MAY WRITE CONTENT. They find
     * the row already on the sheet and move its status. submitJournal — the single-child route right
     * above them on this list — REPLACES the whole row from its payload, so a bulk call built that
     * way would have blanked every draft it touched. §7 of this file pins the two copies against
     * each other: the same refusals, in the same order, for the same reasons. */
    'recallJournalsMany', 'submitJournalsMany',
    /* 2026-12-18 — the admin attaches a family's slip. The route needs SlipOK and Drive; the engine copy is the
     * demo's and deliberately never marks paid (no SlipOK there). tools/test_admin_attach_slip.js */
    'adminAttachSlip',
    /* 2026-12-29 ยกเว้นบิล · หมายเหตุเงินเดือน — SCHOOL_CONFIG rows, written by src/Staff.gs. tools/test_bill_waiver.js runs
     * both copies (and the fast host) over the same calls and compares the reply and what was stored. */
    'setBillWaiver', 'removeBillWaiver', 'savePayNote',
    /* 2026-12-30 — holidayWrite_: calls the engine, then recomputes today if today changed. tools/test_holiday_year.js */
    'addHolidayYear'
  ];
  const actual = ROUTES.filter(r => HANDLERS.indexOf(r) >= 0).sort();
  eq('NEWLY shadowed (a route now replaces an engine handler — check it reproduces the engine)',
    actual.filter(x => KNOWN.indexOf(x) < 0), []);
  eq('no longer shadowed (the engine took the job back)',
    KNOWN.filter(x => actual.indexOf(x) < 0), []);
  ok_('...and there really are that many, so nobody reads this as a short list', actual.length > 100);
}

console.log('\n3) saveStaffSelf — the v378 break, now checked field by field');
{
  const engList = (/\['NameTH','NameEN','Nickname','NicknameEN','Phone','DOB','Photo','Education','EduMajor','EduGradDate'\]/.exec(eng) || [])[0] || '';
  const gasSeg = staffGs.slice(staffGs.indexOf('function handleSaveStaffSelf'), staffGs.indexOf('function handleSetRequireCheckin'));
  const gasFields = ((/WHITE = \[([\s\S]*?)\];/.exec(gasSeg) || [])[1] || '').match(/'([A-Za-z]+)'/g) || [];
  const gas = gasFields.map(s => s.replace(/'/g, ''));
  ok_('the engine whitelist is where it is expected', !!engList);
  // Email is guarded separately in the engine (engEmail_) and is in the GAS list — compare the rest
  eq('every field the ENGINE allows, the LIVE route allows too',
    ['NameTH', 'NameEN', 'Nickname', 'NicknameEN', 'Phone', 'DOB', 'Photo', 'Education', 'EduMajor', 'EduGradDate']
      .filter(f => gas.indexOf(f) < 0), []);
  eq('...and nothing extra crept into the live one',
    gas.filter(f => ['NameTH', 'NameEN', 'Nickname', 'NicknameEN', 'Phone', 'DOB', 'Photo', 'Email', 'Education', 'EduMajor', 'EduGradDate'].indexOf(f) < 0), []);
  /* The twelve that must be in NEITHER. Money, hours, permissions and the username — a field added
   * to one of these lists without a reason is a field somebody can give themselves, and
   * Department='*' or Role would be a promotion to Admin from your own profile page. */
  ['BaseSalary', 'BankName', 'BankAccount', 'Role', 'PositionLevel', 'Department', 'Classes',
   'StaffGroup', 'RequireCheckin', 'StartDate', 'NationalID', 'CanClassOrg']
    .forEach(k => ok_(k + ' is in NEITHER whitelist', gas.indexOf(k) < 0 && engList.indexOf("'" + k + "'") < 0));
  ok_('the live route maps NameTH onto the sheet column Name', /row\.Name = row\.NameTH/.test(gasSeg));
  ok_('...refuses a blank one, as the engine does', /กรุณากรอกชื่อ-นามสกุล/.test(gasSeg));
  ok_('...and writes an audit line, as the engine does', /SAVE_STAFF_SELF/.test(gasSeg));
}

console.log('\n4) insuranceStatus — the v379 break, found by this audit and not by a user');
{
  const gasSeg = day6.slice(day6.indexOf('function handleInsuranceStatus'), day6.indexOf('function handleInsuranceStatus') + 900);
  ok_('the LIVE route returns the school-bought policy at all', /policy: insPolicy_\(stu\)/.test(gasSeg));
  /* THE SAME SHAPE, key for key. The parent's card reads one object; two halves that return
   * different field names would draw an empty card on live and a full one in every test. */
  // 'expired' + 'onFile' added 2026-10-12 — an expired policy is no longer reported as cover, and
  // BOTH halves had to learn it: fixing only the engine would have changed the tests and nothing else
  const keys = ['plan', 'type', 'policyNo', 'company', 'insured', 'owner', 'status', 'start', 'expiry', 'sum', 'benefits', 'hotline', 'card', 'has', 'expired', 'onFile'];
  const gasPol = day6.slice(day6.indexOf('function insPolicy_'), day6.indexOf('function handleInsuranceStatus'));
  // sized to the function, not to a guessed character count — the window was 1200 and the body grew
  // past it, so the check started failing on 'has' while the code was perfectly correct
  const _ps = eng.indexOf('function studentPolicy_');
  const engPol = eng.slice(_ps, eng.indexOf('return p; }', _ps) + 20);
  // `has` is derived last on both sides, so it is an assignment rather than a literal key — accept either
  const carries = (src, k) => new RegExp('\\b' + k + ':').test(src) || new RegExp('\\.' + k + '\\s*=').test(src);
  eq('every key the engine returns, the live route returns', keys.filter(k => !carries(gasPol, k)), []);
  eq('...and the engine returns every one of them too', keys.filter(k => !carries(engPol, k)), []);
  /* `has` IS NOT THE CHECKBOX ALONE, on both sides. A card that hid a real policy number because
   * nobody ticked a box is the exact failure the feature exists to prevent. */
  ok_('the live route treats a filled-in policy as cover even without the tick',
    /pol\.policyNo \|\| pol\.plan \|\| pol\.company \|\| pol\.sum \|\| pol\.benefits/.test(gasPol));
  ok_('...and so does the engine',
    /p\.policyNo\|\|p\.plan\|\|p\.company\|\|p\.sum\|\|p\.benefits/.test(engPol));
  /* A sheet cell holds text, not a boolean: 'TRUE' / 'YES' from a hand-edited sheet must read as
   * ticked. The engine runs on mock objects where it really is a boolean, so only the GAS side needs
   * this — and getting it wrong would hide a policy from the families who have one. */
  ok_('the live route reads a sheet cell, not a JavaScript boolean',
    /tick === 'TRUE' \|\| tick === 'YES'/.test(gasPol));
  ok_('the shadowing is written down where the next person will edit it', /SHADOWS the engine/.test(day6));
}

console.log('\n5) the columns exist, or a shadowed write saves nothing at all');
{
  /* updateRow_ and writeRows_ both DROP a field with no column, in silence. Every field added to a
   * route above has to be named in that route's ensureColumns_ call, or the save reports success
   * and changes nothing — which on a policy number or a qualification is indistinguishable from
   * the admin not having typed it. */
  ok_('education, on the staff routes', /ensureColumns_\(sh, \[[\s\S]*?'Education', 'EduMajor', 'EduGradDate'\]\)/.test(staffGs));
  ok_('the school policy, on the student route', /ensureColumns_\(sh, \[[\s\S]*?'InsuranceBenefits', 'InsuranceHotline'[\s\S]*?\]\)/.test(staffGs));
  ok_('the follow-up trail sheet is declared so it can be created', /ABSENCE_FOLLOWUP_LOG/.test(R('src/GasEngine.gs')));
  // handleSaveStudent copies every field it is given — no whitelist to also update
  {
    // bounded by the NEXT function declaration, not by a named one far below: handleSaveStudentSelf
    // has a whitelist of its own, and a loose slice picked it up and reported it against this one
    const a = staffGs.indexOf('function handleSaveStudent(');
    const b = staffGs.indexOf('\nfunction ', a + 10);
    const seg = staffGs.slice(a, b > a ? b : a + 2000);
    ok_('the student route copies every field it is given — no second whitelist to forget',
      seg.length > 200 && /mapName_\(p\.data \|\| \{\}\)/.test(seg) && !/WHITE/.test(seg));
  }
}

console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
