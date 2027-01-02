/**
 * Code.gs — Web App entry point & request router (Proposal §9 Day 2)
 * ------------------------------------------------------------------
 * Deploy: Deploy > New deployment > Web app > Execute as: me >
 * Who has access: Anyone. Copy the /exec URL into the LIFF Endpoint.
 *
 * LIFF calls this endpoint with a JSON body: { action, payload }.
 * doPost routes 'action' to a handler and returns a JSON envelope:
 *   success -> { ok: true,  data: ... }
 *   failure -> { ok: false, error: { code, message } }
 * ------------------------------------------------------------------
 */

// action name -> handler(payload) -> data object
/* ═══ 🔒 ประตูที่ปิด — ดูเหตุผลเต็มที่ dispatch_() ═══════════════════════════════════════════
 *
 * ตรวจเมื่อ 2026-10-24 ด้วย tools/audit_functions.js แล้วไล่มือทีละตัว: ทั้งหมดนี้ไม่มีใครเรียก
 * จากหน้าจอ จาก .gs ตัวอื่น หรือจาก engine เอง · ปิดทางเข้าจากข้างนอก ฟังก์ชันยังอยู่ครบ
 *
 * ค่าในแมปคือ "เหตุผลที่ปิด" — เขียนไว้เพื่อให้คนที่มาเปิดใหม่รู้ว่าต้องคิดเรื่องอะไรก่อน
 */
var CLOSED_ROUTES_ = {
  /* 🔴 ความลับของโรงเรียน — พิสูจน์แล้วว่าผู้ปกครองที่ล็อกอินอยู่เรียกได้ และได้คีย์จริง */
  getConfig:    'คืนค่าตั้งค่าทั้ง 85 คีย์ รวม SlipOK_ApiKey และ LineLoginChannelSecret · หน้าจอใช้ schoolConfig ซึ่งคืนเฉพาะ 26 คีย์ที่ปลอดภัย',
  getConfigVal: 'คืนค่าตั้งค่าทีละคีย์ตามชื่อที่ขอ — รวมคีย์ลับ',
  /* 🔴 ค้นคนด้วยเลขบัตรประชาชน — ข้อมูลอ่อนไหว ม.26 */
  staffAuth:              'ค้นพนักงานด้วยเลขบัตรประชาชน ไม่มีด่านสิทธิ์',
  findStudentByNationalID:'ค้นนักเรียนด้วยเลขบัตรประชาชน ไม่มีด่านสิทธิ์',
  /* 🔴 ข้อมูลข้ามครอบครัว */
  allChats:        'คอมเมนต์ของทุกครอบครัวในโรงเรียนในคำตอบเดียว',
  parentLinkCounts:'จำนวนเด็กที่ผูกของผู้ปกครองทุกคน (อยู่ใน ADMIN_ONLY อยู่แล้ว แต่ไม่มีหน้าจอใช้)',
  prepaidStudents: 'รายชื่อเด็กที่จ่ายล่วงหน้า — ไม่มีหน้าจอใช้',
  recentAttendance:'ประวัติการมาเรียนรวม — ไม่มีหน้าจอใช้',
  /* ของเก่าที่ถูกแทนที่ไปแล้ว */
  moveTeacher:        'ถูกแทนด้วย orgMoveTeacher (รับ targetId เพื่อให้ applyIdentity_ ไม่ทับ)',
  setVaccine:         'ถูกแทนด้วย saveVaccines',
  removeVaccine:      'ถูกแทนด้วย saveVaccines',
  holidayAttendRemove:'ถูกแทนด้วย holidayAttendSet',
  myClasses:          'ถูกแทนด้วย classList ที่ scope ตามผู้เรียกแล้ว',
  myFoodMenu:         'ถูกแทนด้วย foodMenu',
  comments:           'ถูกแทนด้วย journalHistory / addComment',
  withdrawReasons:    'ไม่มีหน้าจอใช้',
  pendingAdminOT:     'ถูกแทนด้วย adminOTList + opsPending',
  dspmManual:         'ลิงก์คู่มือ DSPM อ่านจาก schoolConfig แทน',
  /* 🔴 ไม่มีหน้าจอไหนเรียก และเคยเป็นช่องให้ครูแก้ข้อมูลผู้ปกครองคนใดก็ได้ (พบตอนตรวจระบบ v466) */
  saveParentSelf: 'ไม่มีหน้าจอใช้ และเป็นเส้นทางแก้ข้อมูลผู้ปกครองที่ไม่ควรเปิดทิ้งไว้',
  /* ฟังก์ชันยังถูกเรียกอยู่ภายในเซิร์ฟเวอร์ — ปิดเฉพาะ "ทางเข้าจากข้างนอก" */
  adminInbox:        'handleNotifications() เรียกเองสำหรับ Role แอดมิน — ไม่มีใครต้องเรียกตรงจากข้างนอก',
  studentAssessment: 'Dspm.gs เรียกฟังก์ชันนี้เอง — ไม่มีหน้าจอเรียกผ่าน route'
};
/* 🔑 และของที่ "ไม่มีหน้าจอเรียก" แต่ตั้งใจเปิดไว้ — ประกาศไว้เพื่อไม่ให้ใครปิดโดยไม่รู้:
 *   restoreSheet · listBackups  เส้นทางกู้ข้อมูลตอนฉุกเฉิน — ไม่มีหน้าจอโดยตั้งใจ และเป็นสิ่งที่
 *                               ต้องเรียกได้ตอนที่หน้าจอนั่นแหละคือสิ่งที่พัง
 *   checkDuplicateIds           เครื่องมือตรวจข้อมูลซ้ำ (ใช้จริงตอนล้างข้อมูล 2026-07)
 *   reindexParents              เครื่องมือซ่อมดัชนีหลังนำเข้าข้อมูล
 *   lineDiag                    ตรวจว่าทำไม LINE ส่งไม่ออก
 *   demoReset                   โหมดเดโม ยังไม่ได้เปิดใช้ แต่กำลังจะใช้
 */
var ROUTES = {
  // ?probe=1 additionally reports how long the two things EVERY request pays for actually take:
  // opening the workbook and reading the config. Both are work a normal request does anyway, and
  // neither returns any school data — just milliseconds — so this is safe on a public action.
  // It is the only way to tell "the server is slow" apart from "the phone's network is slow".
  ping:           function (p)  {
    var out = { pong: true, time: new Date().toISOString() };
    if (p && p.probe) {
      var t0 = Date.now(); try { getMainSpreadsheet_(); } catch (e) {}
      var t1 = Date.now(); try { getMainSpreadsheet_(); } catch (e) {}   // memoised: should be ~0ms
      var t2 = Date.now(); try { hydrateConfig_(); } catch (e) {}
      out.ms = { openFirst: t1 - t0, openAgain: t2 - t1, config: Date.now() - t2 };
      // Opening a workbook turns out to be lazy and free; READING a sheet is what costs. Time the
      // collections a normal screen pulls, so "which sheet is slow" stops being guesswork.
      // Milliseconds only — no rows, no counts, nothing about any child leaves here.
      if (p.probe === 2 || p.probe === '2') {
        out.read = {};
        /* ...AND HOW BIG EACH ONE IS, because the time on its own does not say WHY.
         *
         * Every collection is cached (readCollection_), chunked up to ~1 MB
         * (CACHE_PART_ × CACHE_MAX_PARTS_). Past that cachePut_ gives up and removes the key — so a
         * collection over the limit is read LIVE on every single request, for ever, and nothing
         * anywhere says so. On 2026-09-22 `journals` measured 10.7s against 45-120ms for everything
         * else, which is either a big sheet or an uncacheable one, and those need opposite fixes.
         * Bytes only — no rows, no content, nothing about any child leaves here. */
        out.bytes = {}; out.cacheLimit = (typeof CACHE_PART_ === 'number' ? CACHE_PART_ * CACHE_MAX_PARTS_ : 0);
        /* ...and the NARROW journal read beside the full one, because the whole point of v396 is the
         * difference between the two and it should be measurable from outside rather than argued. */
        try {
          var jd = gasToday_(), js = Date.now();
          var jrows = readJournalsForDate_(jd);
          out.journalDay = { date: jd, ms: Date.now() - js, rows: jrows ? jrows.length : -1,
                             bytes: jrows ? JSON.stringify(jrows).length : -1 };
        } catch (e) { out.journalDay = { error: String(e && e.message || e) }; }
        // the finance ones are here because financeSummary is the slowest action in the report and
        // "the sheets are slow" had to be proved or ruled out. payroll lives in the SECOND workbook,
        // which is the one thing on this list that could cost more than a read.
        ['students', 'staff', 'checkinStudent', 'journals', 'payments', 'otDaily', 'leaves',
         'paymentSlips', 'studentCharges', 'prepayments', 'payroll'].forEach(function (k) {
          var s = Date.now();
          var rows = null;
          try { rows = readCollection_(k); } catch (e) {}
          out.read[k] = Date.now() - s;
          try { out.bytes[k] = rows ? JSON.stringify(rows).length : -1; } catch (e) { out.bytes[k] = -1; }
        });
      }
    }
    return out;
  },
  /* A LINE UID ON ITS OWN IS A CLAIM, NOT A PROOF.
   *
   * handleAuth accepts `lineUid` without a token as a direct-API testing fallback (see its header),
   * and `auth` is public — so anyone who knows somebody's LINE UID could post it here and be handed
   * that person's twelve-hour session. Those ids are not secret: the sign-in screen prints your own
   * for copying, and the admin forms hold everybody's.
   *
   * Found 09/09/26 while building the Google door, whose whole design rests on handleAuth being the
   * one trustworthy place identity is decided. Refused here rather than inside handleAuth, because
   * the setup and diagnostic functions call that directly and are not reachable from the internet;
   * gated on the same flag as the rest of session enforcement, so local testing is unaffected.
   */
  auth:           function (p) {
    if (p && p.lineUid && !p.accessToken && sessionRequired_()) {
      try { logAudit('anon', 'AUTH_UID_ONLY_REFUSED', 'AUTH', String(p.lineUid).slice(0, 40)); } catch (e) {}
      throw apiError_('NO_IDENTITY', 'ต้องเข้าสู่ระบบผ่าน LINE หรือ Google');
    }
    return handleAuth(p);
  },
  // browser-only LINE sign-in (the fallback when the iOS hand-off to the LINE app never returns)
  lineLoginReady: function (p) { return handleLineLoginReady(p); },
  lineExchange:   function (p) { return handleLineExchange(p); },
  googleLoginReady: function (p) { return handleGoogleLoginReady(p); },
  googleExchange: function (p) { return handleGoogleExchange(p); },
  googleLink:     function (p) { return handleGoogleLink(p); },
  changePassword: function (p) { return handleChangePassword(p); },
  // in-place staff CRUD (override the engine's full-collection rewrite, which could wipe other rows)
  saveStaff:      function (p) { return handleSaveStaff(p); },
  saveStaffSelf:  function (p) { return handleSaveStaffSelf(p); },
  setStaffEnd:    function (p) { return handleSetStaffEnd(p); },
  setStaffPause:  function (p) { return handleSetStaffPause(p); }, // admin-only: temporary leave (ลาชั่วคราว) — employed, not here   // admin-only: end (or resume) employment; the record is kept
  setRequireCheckin: function (p) { return handleSetRequireCheckin(p); },
  deleteStaff:    function (p) { return handleDeleteStaff(p); },
  saveStudent:    function (p) { return handleSaveStudent(p); },
  saveParent:     function (p) { return handleSaveParent(p); },
  saveParentSelf: function (p) { return handleSaveParentSelf(p); },
  saveFamilyParent: function (p) { return handleSaveFamilyParent(p); },
  saveStudentSelf:  function (p) { return handleSaveStudentSelf(p); },
  unlinkStudent:    function (p) { return handleUnlinkStudent(p); },   // admin-only: detach a parent from a child (child stays enrolled)
  linkParentAdmin:  function (p) { return handleLinkParentAdmin(p); },   // admin-only: link a parent UID to a student by National ID (bypass)
  claimParent:      function (p) { return handleClaimParent(p); },   // onboarding: a parent the school already has on file claims that record instead of creating a duplicate
  setLeaveQuota:    function (p) { return handleSetLeaveQuota(p); },   // admin-only: writes SCHOOL_CONFIG (the engine only mutated memory, which persist() never saves)
  setConfigVal:     function (p) { return handleSetConfigVal(p); },   // admin-only: one whitelisted SCHOOL_CONFIG value
  /* Certificates (src/Certificate.gs). certStudents is left to the engine — it is a pure read over
   * STUDENTS with no Sheets or Drive call in it — but everything that touches a FILE has to be here,
   * because Drive does not exist in the shared engine. */
  certText:         function (p) { return handleCertText(p); },       // admin-only: the twelve wording lines
  saveCertText:     function (p) { return handleSaveCertText(p); },   // admin-only: all twelve in one write
  certAssets:       function (p) { return handleCertAssets(p); },     // admin-only: artwork + signature, as data URLs
  saveCertAsset:    function (p) { return handleSaveCertAsset(p); },  // admin-only: replace/clear one of them
  markCertIssued:   function (p) { return handleMarkCertIssued(p); }, // admin-only: audit that a certificate was printed
  // 🎓 the family's own certificate, drawn on their phone (src/Birthday.gs) — parent/admin, one child, ownership-checked
  myCertificate:    function (p) { return handleMyCertificate(p); },
  /* ใบเสร็จ / ใบแจ้งหนี้ (2026-11-03). billDocument + docInfo stay with the engine (pure reads); the
   * letterhead is written to SCHOOL_CONFIG and the signature is a Drive file, so those two live here. */
  saveDocInfo:      function (p) { return handleSaveDocInfo(p); },    // admin-only: the receipt letterhead
  docSignature:     function (p) { return handleDocSignature(p); },   // parent/admin: the signature for a RECEIPT
  // week 2 (src/DbPg.gs): how long Apps Script → Postgres takes. Answers "not connected" while DB_BACKEND is off.
  pgProbe:          function (p) { return handlePgProbe(p); },        // admin-only
  /* งดคำนวณ OT (src/OT.gs): the days the school chooses not to charge late pick-up. Both shadow the
   * engine, and both must — the list lives in SCHOOL_CONFIG, which only exists here. */
  otWaiveDays:      function (p) { return handleOtWaiveDays(p); },     // admin-only: the list + today's status
  saveOtWaiveDays:  function (p) { return handleSaveOtWaiveDays(p); }, // admin-only: replace the list
  notifyBills:      function (p) { return handleNotifyBills(p); },   // admin-only: notify parents that bills were issued
  saveQRCodes:      function (p) { return handleSaveQRCodes(p); },   // admin-only: QR-code master + OT binding
  savePlans:        function (p) { return handleSavePlans(p); },       // admin-only: package (Plan) CRUD → SCHOOL_CONFIG JSON
  setBillWaiver:    function (p) { return handleSetBillWaiver(p); },    // admin-only: a month's tuition the school chose not to charge
  removeBillWaiver: function (p) { return handleRemoveBillWaiver(p); }, // admin-only
  savePayNote:      function (p) { return handleSavePayNote(p); },      // admin-only: the salary reminder — never on the slip
  savePrepayTiers:  function (p) { return handleSavePrepayTiers(p); }, // admin-only: advance-tuition discount tiers → SCHOOL_CONFIG JSON
  setStudentPause:  function (p) { return handleSetStudentPause(p); }, // admin-only: temporary leave (ลาชั่วคราว), in-place
  // admin-only: the child's LAST DAY, recorded in advance. In place, and Status is left alone —
  // studentEnded_ is what acts on the date when it passes (see handleSetStudentEnd).
  setStudentEnd:    function (p) { return handleSetStudentEnd(p); },
  recordCashPayment: function (p) { return handleRecordCashPayment(p); }, // admin-only: money received outside the app
  deleteSlip:       function (p) { return handleDeleteSlip(p); },      // admin-only: remove an empty payment row (no image)
  cancelPrepay:     function (p) { return handleCancelPrepay(p); },    // admin-only: delete an UNPAID advance payment, in place
  editPrepay:       function (p) { return handleEditPrepay(p); },      // admin-only: correct the months an advance payment covers
  slipDiag:         function (p) { return handleSlipDiag(p); },        // admin-only: is SlipOK reachable, and what did it say
  saveSlipOk:       function (p) { return handleSaveSlipOk(p); },      // admin-only: point the app at the right SlipOK branch
  // Phase 0 telemetry (src/Perf.gs). perfLog is PUBLIC on purpose — a user who cannot sign in has
  // no token, and their rows are the ones we most need. See the security fence in Perf.gs.
  perfLog:          function (p) { return handlePerfLog(p); },
  perfSummary:      function (p) { return handlePerfSummary(p); },     // admin-only: the ranked report
  deletePerfLog:    function (p) { return handlePerfClear(p); },       // admin-only: start a fresh measurement window ("delete" prefix => takes the write lock)
  prepayAudit:      function (p) { return handlePrepayAudit(p); },     // admin-only: find/repair bills over-credited by the old prepay logic
  deleteBill:       function (p) { return handleDeleteBill(p); },
  /* BILLING is shrink-protected (NO_SHRINK_SHEETS), so the engine's undoBillRun — which removes rows
   * from the collection and persists it — would be refused by WRITE_GUARD and the button would never
   * work. Both take the explicit in-place path instead. See src/BillRun.gs. */
  billRunLast:      function (p) { return handleBillRunLast(p); },     // admin-only READ: what the last bulk run made
  undoBillRun:      function (p) { return handleUndoBillRun(p); },     // admin-only: take it back, in place
  /* STAFF and PAYROLL are written by the engine as WHOLE COLLECTIONS, and STAFF is shrink-protected
   * besides — a pay rise through a collection rewrite would carry every other row with it. All three
   * take the explicit in-place path. See src/PayAdjust.gs. */
  approvePayslip:   function (p) { return handleApprovePayslip(p); },  // admin-only: this is what the teacher then sees
  adjustStaffPay:   function (p) { return handleAdjustStaffPay(p); },  // admin-only: salary / position / allowances
  payAdjustHistory: function (p) { return handlePayAdjustHistory(p); },// a teacher may read their own
  setSchoolConfig:  function (p) { return handleSetSchoolConfig(p); },
  recomputeAttendance: function (p) { return handleRecomputeAttendance(p); },
  diagDay:          function (p) { return handleDiagDay(p); },         // admin-only READ: what the server thinks today is
  /**
   * Changing a holiday changes what TODAY'S hours were, and rows already written keep the lateness
   * they were given at the moment they were tapped. On 2026-08-19 that left four teachers at 250–311
   * minutes late for arriving as the school reopened, and the only cure was a repair tool with no
   * button on it — so nobody could have run it even if they had known it existed.
   *
   * The thing that invalidates those rows is this write, so this write repairs them. No one has to
   * know, and no one has to remember. The three actions still do their real work in the engine;
   * these routes only add the tidy-up afterwards.
   */
  addHoliday:       function (p) { return holidayWrite_('addHoliday', p); },
  addHolidayYear:   function (p) { return holidayWrite_('addHolidayYear', p); },   // 📅 "ทุกปี" → rows of the year's own
  editHoliday:      function (p) { return holidayWrite_('editHoliday', p); },
  removeHoliday:    function (p) { return holidayWrite_('removeHoliday', p); },
  /**
   * Correcting a pick-up time can CREATE a charge — a day back-filled as 18:09 owes late-pickup OT
   * exactly as a live tap at 18:09 would. The live tap tells the parent (handleStaffStudentCheckin
   * pushes them a message); the correction told nobody at all, so a charge could appear on a family's
   * bill days later with no word about where it came from. The engine still does the work.
   */
  editStudentAttendance: function (p) { return editAttendanceWrite_(p); },
  listBackups:      function (p) { return handleListBackups(p); },
  restoreSheet:     function (p) { return handleRestoreSheet(p); },
  addDepartment:    function (p) { return handleAddDepartment(p); },
  removeDepartment: function (p) { return handleRemoveDepartment(p); },
  renameDepartment: function (p) { return handleRenameDepartment(p); },
  changeStaffPassword:  function (p) { return handleChangeStaffPassword(p); },
  checkStaffPassword:   function (p) { return handleCheckStaffPassword(p); },
  getStaffPassword:     function (p) { return handleGetStaffPassword(p); },
  adminResetPassword:   function (p) { return handleAdminResetPassword(p); },
  requestPasswordReset: function (p) { return handleRequestPasswordReset(p); },
  uploadSlip:     function (p) { return handleUploadSlip(p); },
  payCombined:    function (p) { return handlePayCombined(p); },
  // the same selection, handed over in cash at the school — no slip, but the same amount rule
  payCombinedCash: function (p) { return handlePayCombinedCash(p); },
  adminAttachSlip: function (p) { return handleAdminAttachSlip(p); },   // 📎 admin attaches a family's slip; SlipOK decides (src/PaySlips.gs)
  payOT:          function (p) { return handlePayOT(p); },
  payCharge:      function (p) { return handlePayCharge(p); },
  teacherPayOT:   function (p) { return handlePayOT(p); },   // teacher pays a student's OT on behalf (same in-place slip pipeline; read is class-scoped in the engine)
  payPrepay:      function (p) { return handlePayPrepay(p); },
  confirmSlip:    function (p) { return handleConfirmSlip(p); },
  rejectSlip:     function (p) { return handleRejectSlip(p); },
  rejectSlips:    function (p) { return handleRejectSlips(p); },   // admin-only: clear many orphan slips in one request
  deleteSlips:    function (p) { return handleDeleteSlips(p); },   // admin-only: delete many empty (no-image) payment rows
  deleteParent:   function (p) { return handleDeleteParent(p); },
  removeStudent:  function (p) { return handleRemoveStudent(p); },
  // Day 3 — GPS staff attendance
  staffCheckin:   function (p) { return handleStaffCheckin(p); },
  staffStudentCheckin: function (p) { return handleStaffStudentCheckin(p); },
  adminUpdateOT:  function (p) { return handleAdminUpdateOT(p); },
  adminCancelOT:  function (p) { return handleAdminCancelOT(p); },
  adminRestoreOT: function (p) { return handleAdminRestoreOT(p); },
  staffCheckout:  function (p) { return handleStaffCheckout(p); },
  // Day 4 — leave workflow + parent check-in
  submitLeave:    function (p) { return handleSubmitLeave(p); },
  approveLeave:   function (p) { return handleApproveLeave(p); },
  allLeaves:      function (p) { return handleAllLeaves(p); },      // admin list (pending + resolved)
  editLeave:      function (p) { return handleEditLeave(p); },      // admin-only
  cancelLeave:    function (p) { return handleCancelLeave(p); },    // admin-only
  // staff OT approval (in-place). Reads (myOT/teamPendingOT/pendingAdminOT/adminOTList) defer to engine.
  approveOT:      function (p) { return handleApproveOT(p); },
  confirmOT:      function (p) { return handleConfirmOT(p); },
  adminAddOT:     function (p) { return handleAdminAddOT(p); },
  adminAddHolidayOT: function (p) { return handleAdminAddHolidayOT(p); },
  // 💵 the day's children + their bills, then tell each family (src/HolidayCare.gs)
  holidayAttendSet:  function (p) { return handleHolidayAttendSet(p); },
  // 🔐 PIN for money actions (2026-11-14) — src/Pin.gs · stamped by applyIdentity_ from the session, never the client
  pinStatus:        function (p) { return handlePinStatus(p); },
  pinSet:           function (p) { return handlePinSet(p); },
  pinVerify:        function (p) { return handlePinVerify(p); },
  pinReset:         function (p) { return handlePinReset(p); },
  adminEditOT:    function (p) { return handleAdminEditOT(p); },
  adminDeleteOT:  function (p) { return handleAdminDeleteOT(p); },
  // duty roster (กะเวร) — reads via engine (dutyList); writes in-place with LINE notify
  // class-management change requests (ย้ายครูประจำชั้น/แผนก): leader submits → admin approves (applies+logs)
  submitClassChange: function (p) { return handleSubmitClassChange(p); },
  decideClassChange: function (p) { return handleDecideClassChange(p); },   // admin-only, see ADMIN_ONLY
  // manual attendance-time request (ขอลงเวลา): 2-step (leader → admin); final approval writes CHECKIN_STAFF
  submitTimeRequest:  function (p) { return handleSubmitTimeRequest(p); },
  approveTimeRequest: function (p) { return handleApproveTimeRequest(p); },
  confirmTimeRequest: function (p) { return handleConfirmTimeRequest(p); },  // admin-only, see ADMIN_ONLY
  /* ✏️ ...and correcting a time that is already there, WITHOUT an approval round (ผอ., 2026-10-20).
   * The request above can only ever write one; it could not clear a clock-in on a day somebody did
   * not work, and a second tap is refused, so a wrong time was frozen the moment it was made. The
   * children have had this since v300 (editStudentAttendance); the staff had the sheet and a pen.
   * Admin-only — see ADMIN_ONLY and the long note in AttReq.gs. */
  editStaffAttendance: function (p) { return handleEditStaffAttendance(p); },
  // announcements — in-place + unique AnnID + Priority (admin-only, see ADMIN_ONLY)
  addAnnouncement:    function (p) { return handleAddAnnouncement(p); },
  editAnnouncement:   function (p) { return handleEditAnnouncement(p); },
  deleteAnnouncement: function (p) { return handleDeleteAnnouncement(p); },
  reindexAnnouncements: function (p) { return handleReindexAnnouncements(p); },
  reindexParents:       function (p) { return handleReindexParents(p); },      // admin-only: fix duplicate ParentIDs
  checkDuplicateIds:    function ()  { return handleCheckDuplicateIds(); },     // admin-only: read-only id audit
  // DSPM criteria admin CRUD (in-place). List defers to engine (dspmAllCriteria).
  saveDspmCriteria:     function (p) { return handleSaveDspmCriteria(p); },
  deleteDspmCriteria:   function (p) { return handleDeleteDspmCriteria(p); },
  // admin student-leave CRUD (list defers to engine allStudentLeaves) + duplicate-data cleansing
  editStudentLeave:     function (p) { return handleEditStudentLeave(p); },
  deleteStudentLeave:   function (p) { return handleDeleteStudentLeave(p); },
  deleteStudentLeaves:  function (p) { return handleDeleteStudentLeaves(p); },   // batch, admin-only
  dedupData:            function (p) { return handleDedupData(p); },        // {preview:true} read-only; else applies
  lineDiag:             function (p) { return handleLineDiag(p); },          // admin-only: LINE push quota/token check
  // the four clocks this app reads the time from, side by side — and the button that aligns them
  tzDiag:               function ()  { return handleTzDiag(); },             // admin-only, read-only
  setTimezone:          function (p) { return handleSetTimezone(p); },       // admin-only, writes both workbooks
  /* Sessions are a GAS-only idea — the mock has no tokens — so this route has no engine twin to
   * drift out of step with. That is deliberate: three features shipped dead this week because an
   * engine copy was edited and the live route was not. */
  signOutEverywhere:    function (p) { return handleSignOutEverywhere(p); },  // self: anyone · a target: admin only
  authDiag:             function (p) { return handleAuthDiag(p); },          // admin-only: which record a sign-in lands on, and why
  lineUsage:            function (p) { return handleLineUsage(p); },         // what a month of notifications would cost, counted
  lineRecipients:       function (p) { return handleLineRecipients(p); },    // who gets a LINE push, about what
  saveLineRecipients:   function (p) { return handleSaveLineRecipients(p); },
  // notifications: the 🔔 bell now serves the in-app Admin inbox (cuts LINE admin pushes). Injury is an
  // emergency (always LINE + optional parent). reinstallTriggers refreshes the 10:00/20:00 digest schedule.
  notifications:        function (p) { return handleNotifications(p); },
  markNotifsRead:       function (p) { return handleMarkNotifsRead(p); },
  adminInbox:           function (p) { return handleAdminInbox(p); },
  // โหมดสาธิต — ดู src/Demo.gs · demoStatus/demoLogin เป็นสาธารณะ (publicAction_), demoReset แอดมิน
  demoStatus:           function ()  { return handleDemoStatus(); },
  demoLogin:            function (p) { return handleDemoLogin(p); },
  demoReset:            function (p) { return handleDemoReset(p); },
  markInboxRead:        function (p) { return handleMarkInboxRead(p); },
  submitInjury:         function (p) { return handleSubmitInjury(p); },
  // approving is the engine's decision; the wrapper exists to tell the teacher when it is SENT BACK
  approveInjury:        function (p) { return handleApproveInjury(p); },
  // new registrations run via the engine but also drop an in-app notice to Admin
  registerNew:          function (p) { return handleRegisterNew(p); },
  addChildNew:          function (p) { return handleAddChildNew(p); },
  // 📝 ใบสมัครออนไลน์ — the engine decides, Apply.gs tells people (admin bell / family bell)
  submitApplication:    function (p) { return handleSubmitApplication(p); },
  setApplicationVisit:  function (p) { return handleSetApplicationVisit(p); },
  rejectApplication:    function (p) { return handleRejectApplication(p); },
  approveApplication:   function (p) { return handleApproveApplication(p); },
  // 📎 ระยะ 2 — the engine rules who/what/how big; Apply.gs keeps the bytes in PRIVATE Drive files
  uploadApplicationDoc: function (p) { return handleUploadApplicationDoc(p); },
  applicationDocFile:   function (p) { return handleApplicationDocFile(p); },
  deleteApplicationDoc: function (p) { return handleDeleteApplicationDoc(p); },
  reinstallTriggers:    function (p) { return handleReinstallTriggers(p); },   // admin-only
  // Big Cleaning Day (admin-managed workday, no fixed hours, diligence bonus)
  bigCleaningDays:  function ()  { return handleBigCleaningDays(); },
  addBigCleaning:   function (p) { return handleAddBigCleaning(p); },
  removeBigCleaning:function (p) { return handleRemoveBigCleaning(p); },
  // myLeaves intentionally NOT routed here — the explicit handler returned {staffId,leaves:[]}
  // (camelCase) but the client + engine use a raw-row array; let it fall through to the engine.
  pendingLeaves:  function (p) { return handlePendingLeaves(p); },
  parentCheckin:  function (p) { return handleParentCheckin(p); },
  studentAbsence: function (p) { return handleStudentAbsence(p); },
  // ...and the parent's own two, which are NOT the admin pair above: they refuse a past date and a
  // leave the school filed, and applyIdentity_ has already refused a child that is not theirs.
  parentEditLeave: function (p) { return handleParentEditLeave(p); },
  parentCancelLeave: function (p) { return handleParentCancelLeave(p); },
  teacherStudentLeave: function (p) { return handleTeacherStudentLeave(p); },   // teacher files student leave → notifies parents
  // Day 5 — Daily Journal (submit keeps the GAS handler for LINE notify; reads defer to the engine,
  // which returns null/[] gracefully instead of throwing NOT_FOUND when there is no journal yet)
  submitJournal:  function (p) { return handleSubmitJournal(p); },
  unlockJournal:  function (p) { return handleUnlockJournal(p); },   // admin-only, see ADMIN_ONLY
  /* Bulk send / recall of daily reports (v427). Explicit routes because both write IN PLACE, row by
   * row — DAILY_JOURNAL is in NO_SHRINK_SHEETS and a collection rewrite from a partially hydrated
   * request is the shape of the 2026-07-09 wipe. recallJournalsMany is NOT in ADMIN_ONLY: a head
   * teacher may use it, and the handler checks that itself (Department '*'). */
  submitJournalsMany: function (p) { return handleSubmitJournalsMany(p); },
  recallJournalsMany: function (p) { return handleRecallJournalsMany(p); },
  saveParentComment: function (p) { return handleSaveParentComment(p); },   // parent comment (parentOwnsStudent_ gates)
  saveTeacherReply:  function (p) { return handleSaveTeacherReply(p); },     // teacher replies to a parent comment → notifies the parent
  // Day 5 — DSPM Assessment + analytics
  dspmCriteria:      function (p) { return handleDspmCriteria(p); },
  submitAssessment:  function (p) { return handleSubmitAssessment(p); },
  studentAssessment: function (p) { return handleStudentAssessment(p); },
  // classAssessment is deliberately NOT routed: it now falls through to the shared engine. The route
  // that used to sit here shadowed the engine and returned a different shape (no nickname, no
  // per-child "assessed" flag, no coverage, and no filtering of withdrawn/paused children), so every
  // improvement made in the engine was invisible on live. See handleClassAssessment in Dspm.gs.
  dspmManual:        function ()  { return handleDspmManual(); },
  // Payroll
  computePayroll: function (p) { return handleComputePayroll(p); },
  getPayslip:     function (p) { return handleGetPayslip(p); },
  // the months this teacher actually HAS a slip for — read-only, and applyIdentity_ pins staffId to
  // the caller, so it can only ever list their own
  myPayslipMonths: function (p) { return handleMyPayslipMonths(p); },
  markSalaryPaid: function (p) { return handleMarkSalaryPaid(p); },   // admin-only: salary transferred (+ slip)
  otCarryOver:    function (p) { return handleOtCarryOver(p); },      // OT approved after an earlier payroll was saved
  /* 📦 PHASE 4.6 — the school's own copy of its own data. Admin-only, read-only, PAGED (see the long
   * note at the top of src/Portability.gs, including which columns are credentials and never leave). An
   * explicit route rather than an engine handler on purpose: it reads the declared SCHEMA and pages
   * whatever is storing the rows, so the same two calls answer out of Sheets today and out of
   * Postgres after the cutover — which is the only reason this can be a cutover criterion. */
  exportManifest: function (p) { return handleExportManifest(p); },
  exportTable:    function (p) { return handleExportTable(p); },
  /* 🏫 PHASE 4.1 — is this school actually set up, or is it still running on the seed's values?
   * Read-only, admin-only, and it reports STATUS not VALUES (see src/Onboarding.gs). */
  onboardingCheck: function (p) { return handleOnboardingCheck(p); },
  // ...and the one repair it can prompt: add SCHOOL_CONFIG rows that are missing entirely.
  // Preview-first, append-only, never touches an existing row. See src/Onboarding.gs.
  backfillConfig: function (p) { return handleBackfillConfig(p); },
  recomputeContributions: function (p) { return handleRecomputeContributions(p); },  // admin-only, preview-first
  // wipes ONE staff member's provident fund. Admin-only, preview-first, and it takes a full backup
  // of both workbooks before it writes a single cell — see handleContributionReset.
  contributionReset: function (p) { return handleContributionReset(p); },
  // more than one payslip for one person in one month — the fossils of the ym7_ bug documented at
  // the top of Payroll.gs. Read-only; it suggests a keeper and deletes nothing.
  payrollDuplicates: function (p) { return handlePayrollDuplicates(p); },
  deletePayrollRow:  function (p) { return handleDeletePayrollRow(p); },
  // Day 6 — PCHI insurance (fill-once) + SlipOK slip verification
  insuranceStatus:    function (p) { return handleInsuranceStatus(p); },
  // the whole PCHI sheet in its own column order, for the insurer — admin-only (it is every child's
  // national id, date of birth and bank account in one file)
  insuranceExport:    function ()  { return handleInsuranceExport(); },
  submitInsurance:    function (p) { return handleSubmitInsurance(p); },
  insuranceList:      function ()  { return handleInsuranceList(); },
  saveInsuranceAdmin: function (p) { return handleSaveInsuranceAdmin(p); },
  verifySlip:         function (p) { return handleVerifySlip(p); },
  // seedMock route REMOVED for go-live (PDPA): the test-seed endpoint is disabled. SeedMock.gs
  // is kept in the project so it can be re-enabled for dev by re-adding this route.
  // import/bind/addUser/setConfig routes REMOVED after go-live (they wipe data / grant admin and
  // had no role-check). Import.gs is kept; re-add a route here temporarily if another import is needed.
  // (temp go-live/recovery tooling routes removed; re-add from Import.gs if another run is needed)
  // run many actions in one round-trip (sharing one hydrated M) — front-end micro-batches screen loads
  batch:              function (p) { return handleBatch(p); }
};

function doGet(e) {
  try {
    // HTML views (printable). e.g. ?view=slips&month=YYYY-MM
    var view = e && e.parameter && e.parameter.view;
    if (view === 'slips') return serveSlips_(e);

    // Health check + optional ?action= for read-only calls / quick testing.
    var action = e && e.parameter && e.parameter.action;
    if (!action) {
      // NOT ok:true. This used to answer "the service is up" as if it were a successful reply, and
      // an app POST whose body was lost in transit arrives here — as an action-less GET. The client
      // then treated {service,status,time} as the data it had asked for and the screen crashed on
      // "x.map is not a function". Answering ok:false makes a lost request look like what it is:
      // a failure the client can retry, never data. The JSON body still proves the service is up.
      return jsonOut_({ ok: false, a: 'health', error: { code: 'NO_ACTION',
        service: 'Atom Nursery API', status: 'up', time: new Date().toISOString(),
        message: 'Atom Nursery API พร้อมใช้งาน — คำขอนี้ไม่มี action (คำขออาจสูญหายระหว่างทาง กรุณาลองใหม่)' } });
    }
    return dispatch_(action, e.parameter || {}, (e.parameter || {}).token);
  } catch (fatal) {
    try { Logger.log('doGet fatal: ' + (fatal && fatal.stack || fatal)); } catch (x) {}
    return jsonOut_({ ok: false, error: { code: 'INTERNAL', message: 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง' } });
  }
}

/**
 * EVERY path out of here must be JSON. If an exception escapes, Apps Script replies with its own
 * HTML error page, the client's r.json() dies on "<!DOCTYPE", and the user is told
 * "Unexpected token '<'" — which says nothing and, on the login screen, looks like the app is
 * broken. That is exactly what happened: dispatch_ ran verifySession_ OUTSIDE its try, so a bad
 * stored token could take the whole request down. Catch everything, always answer JSON.
 */
function doPost(e) {
  try {
    var body = {};
    try {
      if (e && e.postData && e.postData.contents) body = JSON.parse(e.postData.contents);
    } catch (err) {
      return jsonOut_({ ok: false, error: { code: 'BAD_JSON', message: 'ส่ง JSON ไม่ถูกต้อง' } });
    }
    return dispatch_(body.action, body.payload || {}, body.token);
  } catch (fatal) {
    try { Logger.log('doPost fatal: ' + (fatal && fatal.stack || fatal)); } catch (x) {}
    return jsonOut_({ ok: false, error: { code: 'INTERNAL',
      message: 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง' + (fatal && fatal.message ? (' (' + fatal.message + ')') : '') } });
  }
}

// ---- session enforcement (gated by SCHOOL_CONFIG RequireSessionToken='true') ----
function sessionRequired_() { try { return String(getConfig_('RequireSessionToken', '')) === 'true'; } catch (e) { return false; } }
// perfLog is public because the most valuable telemetry comes from a session that never happened
// (sign-in failing, the shell erroring before auth). It can only write to the isolated PERF_LOG
// sheet and every field is whitelisted + sanitised in Perf.gs. READING it back is admin-only.
/* lineLoginReady/lineExchange are public for the same reason `auth` is: they ARE the sign-in. One
 * says whether the browser-only route is configured (a boolean and a public channel id, never the
 * secret); the other turns an authorization code into the very session this gate would ask for. */
/* googleLoginReady/googleExchange are public for the same reason, and for the same length of time:
 * they run BEFORE there is a session, because producing one is what they do. googleLink is NOT here
 * — it is the opposite action, only ever performed by somebody already signed in, and its whole
 * safety comes from the session deciding whose row is written. */
function publicAction_(a) { return a === 'ping' || a === 'auth' || a === 'perfLog'
  || a === 'lineLoginReady' || a === 'lineExchange'
  || a === 'googleLoginReady' || a === 'googleExchange'
  /* 🔴 โหมดสาธิต: สองเส้นทางนี้ต้องเรียกได้ก่อนมีเซสชัน เพราะมันคือ "หน้าร้าน"
   * demoStatus คืนแค่ว่าเปิดโหมดสาธิตไหม (ไม่มีข้อมูลเลยแม้แต่ช่องเดียว) และ demoLogin
   * ปฏิเสธทุกครั้งที่ demoOn_() เป็นเท็จ ซึ่งบน deployment ของโรงเรียนจริงเป็นเท็จเสมอ
   * เหตุผลเดียวกับที่ auth/lineExchange เป็นสาธารณะ: มันคือตัวล็อกอินเอง */
  || a === 'demoStatus' || a === 'demoLogin'; }
/** Ride a renewed session token back on a normal reply, so an active user is never signed out. */
function withRenewal_(env, sess) {
  try { var t = renewSession_(sess); if (t) env.token = t; } catch (e) {}
  return env;
}
/* 🔴 READS THAT ARE NOT A FAMILY'S (2026-11-05, @406).
 *
 * The @402 audit closed engine WRITES that had no door; reads were never audited. Every engine handler
 * is a live API (ENGINE_FALLBACK) and the only role gate was ADMIN_ONLY, so any signed-in PARENT got —
 * reproduced through dispatch_ with a real parent session (tools/test_family_read_doors.js):
 *   listStaff        every staff member's NationalID, phone, BaseSalary, BankAccount, PasswordHash
 *   listStudents     every child's NationalID, address, Allergy, MedicalHistory, insurance
 *   financeSummary   the school's whole finances, staff pay included
 *   allLeaves        every staff leave request with its reason (a sick note is health data)
 * A parent session is refused these. Teachers are deliberately NOT touched here: their screens call
 * listStudents / listStaff, and what a teacher may see is the school's decision, not this list's.
 * Every entry was checked against webapp/app.js: no Parent./P_ screen calls any of them. */
var APP_DOC_ACTIONS_ = { applicationDocs: 1, applicationDocFile: 1, uploadApplicationDoc: 1, deleteApplicationDoc: 1 };
var NOT_FOR_FAMILIES_ = {
  listStaff: 'every staff record — national id, salary, bank account, password hash',
  listStudents: 'every child — national id, address, medical history, insurance',
  financeSummary: 'the whole school\'s finances and staff pay',
  allLeaves: 'every staff leave request with its reason',
  pendingLeaves: 'the approvers\' leave queue',
  allStudentLeaves: 'every child\'s absences',
  journalDraftsPending: 'which children\'s daily reports are unsent drafts (ผอ. 2026-11-15)',
  staffCheckinLog: 'staff attendance',
  staffPerformance: 'staff evaluation', staffPerformanceAll: 'staff evaluation',
  staffMissingCheckout: 'staff attendance', staffLeaveSummary: 'staff leave', leaveQuota: 'staff leave quota',
  staffMonthlyOT: 'staff overtime pay', adminOTList: 'overtime, every staff member',
  teacherStudentOtList: 'every class\'s late-pickup fees', teacherClassAttendance: 'class registers',
  staffingByNursery: 'staffing', payrollConfig: 'payroll settings', payrollReminderDue: 'payroll',
  leaveResetReminder: 'leave administration', listStaffGroups: 'staff groups and hours',
  listWithdrawals: 'children leaving and why', listExportedStudents: 'children who have left',
  exportStudent: 'a child\'s full record', opsPending: 'the admin\'s queue', pendingClassChanges: 'the admin\'s queue',
  pendingAdminTimeRequests: 'the admin\'s queue', pendingPayments: 'every family\'s payments awaiting checks',
  pendingInjuries: 'every injury report awaiting approval'
};
/** Inject the caller's trusted identity (from the verified token) into the payload and
 *  block parents from reading a student that isn't theirs. No-op while dormant. */
function applyIdentity_(action, payload, sess) {
  payload = payload || {};
  if (!sessionRequired_() || publicAction_(action)) return payload;       // dormant → current behavior
  if (!sess) throw apiError_('NO_SESSION', 'ต้องเข้าสู่ระบบใหม่ (เซสชันหมดอายุ)');
  if (sess.role === 'guest') {                                            // unregistered LINE user: onboarding only
    var ONBOARD = { registerParent: 1, addChildNew: 1, linkExisting: 1, registerNew: 1, claimParent: 1 };
    if (!ONBOARD[action]) throw apiError_('NEEDS_REGISTRATION', 'กรุณาลงทะเบียนก่อนใช้งาน');
    payload.uid = sess.uid;                                               // link records to the verified LINE id
    return payload;
  }
  // Admin-only destructive/sensitive actions — block non-admins (parent/teacher tokens).
  /* ISSUING A BILL IS THE SCHOOL ASKING A FAMILY FOR MONEY, so all three doors to it are the
   * admin's. `issueBillsFor` was listed below and these two were not — an omission, not a decision:
   * the only screens that call them are admin screens, and the read-only gate above stops an
   * Observer but nothing stopped a signed-in teacher or parent posting `generateMonthlyBills` and
   * billing the whole school. Found 2026-09-30 while adding the undo. Listing them takes nothing
   * away from the admin. */
  /* Approving a payslip is what publishes it to the person it is about, and adjusting pay is the
   * school deciding what somebody earns. `payAdjustHistory` is deliberately NOT here — a teacher may
   * read their own trail, and the handler scopes it to them. */
  /* 🔴 THE PARENT ROSTER HAD NO DOOR AT ALL (found 2026-10-15).
   *
   * `listParents` returns M.parents — the whole table: every family's NationalID, Address, Phone,
   * LineUID and Email. It was not in this list, and the engine's handler is `() => M.parents` with
   * no check of its own, so ANY signed-in session could ask for it: a teacher, and — because a
   * parent holds a session too — any parent, for every other family in the school.
   *
   * Nothing in the UI ever drew it, which is why nobody saw it. But "no screen calls it" is not a
   * permission; it is a coincidence that holds until somebody opens the network tab. The same
   * shape as the geofence that stopped guarding: the guard was not refusing, it was absent.
   *
   * Every caller is an admin screen (the admin roster, the dedup tool, the link editor and the
   * post-login prefetch, which only runs the roster jobs for role Admin), so listing it takes
   * nothing away. A head teacher reaches parents through `leaderParents` instead — scoped to the
   * classes they cover and contact-level only. */
  // (parentKidsMap is already listed at the bottom of this map — not repeated here)
  /* 🔴 เจ็ดเส้นทางที่ไม่เคยมีประตู — พบโดย tools/audit_system.js (R2) ในการรันครั้งแรก 2026-10-21
   *
   * ทุกตัวถูกเรียกจากหน้าจอของแอดมินเท่านั้น (A_delParent, A_confirmSlip, A_insuranceSave, …) แต่
   * "หน้าจอไม่มีปุ่ม" ไม่ใช่ด่าน — applyIdentity_ ปักหมุดให้แค่ staffId/uid เท่านั้น เซสชัน **ครู**
   * ส่ง parentId/studentId/slipId ของใครก็ได้ไปตรงๆ
   *
   * ที่หนักที่สุดคือ deleteParent (ลบแถวผู้ปกครองทิ้งทันที ไม่ถามใคร) และ confirmSlip/rejectSlip
   * (ชี้ขาดว่าบิลใบหนึ่งถือว่าชำระแล้วหรือยัง — เรื่องเงิน)
   *
   * รูปแบบเดียวกับ listParents เมื่อ 2026-10-15 ทุกประการ ซึ่งเป็นเหตุผลที่ตัวตรวจระบบมีกฎข้อนี้ */
  var ADMIN_ONLY = { listParents: 1, parentLinkCounts: 1,
    deleteParent: 1, removeStudent: 1, saveStudent: 1, saveParent: 1,
    confirmSlip: 1, rejectSlip: 1, rejectSlips: 1, deleteSlips: 1, saveInsuranceAdmin: 1,
    adminAttachSlip: 1,   // 📎 attaches a family's slip and can mark it paid — never a family's or a teacher's door
    approvePayslip: 1, adjustStaffPay: 1, saveAttendanceSince: 1,
    generateMonthlyBills: 1, issueBill: 1, billRunLast: 1, undoBillRun: 1,
    deleteBill: 1, adminResetPassword: 1, getStaffPassword: 1, setSchoolConfig: 1, recomputeAttendance: 1, diagDay: 1,
    addDepartment: 1, removeDepartment: 1, renameDepartment: 1, listBackups: 1, restoreSheet: 1, setRequireCheckin: 1,
    adminUpdateOT: 1, adminCancelOT: 1, adminRestoreOT: 1, unlockJournal: 1, journalMonth: 1, exportFamilies: 1,
    confirmOT: 1, adminAddOT: 1, adminAddHolidayOT: 1, adminEditOT: 1, adminDeleteOT: 1,
    addBigCleaning: 1, removeBigCleaning: 1, editLeave: 1, cancelLeave: 1,
    // holidayAttendSet REPLACES the whole day's list — admin only. Adding ONE name (holidayAttendAdd)
    // is deliberately not here: a teacher standing in front of a family who turned up must be able
    // to do it, and the engine records who did.
    holidayAttendSet: 1,
    decideClassChange: 1, confirmTimeRequest: 1, editStaffAttendance: 1,
    addAnnouncement: 1, editAnnouncement: 1, deleteAnnouncement: 1, reindexAnnouncements: 1, reindexParents: 1, checkDuplicateIds: 1,
    saveDspmCriteria: 1, deleteDspmCriteria: 1,
    // injury: unlocking a finished report and deleting one are the admin's alone. approveInjury and
    // editInjury are NOT here — a หัวหน้าครู takes the first step and the teacher who filed it may
    // still correct it, and this list cannot see either of those rules. The engine checks them.
    unlockInjury: 1, deleteInjury: 1,
    editStudentLeave: 1, deleteStudentLeave: 1, deleteStudentLeaves: 1, dedupData: 1, lineDiag: 1,
    // tzDiag reads nothing personal, but setTimezone rewrites how every date in both workbooks is
    // interpreted — the pair belongs to the admin, and they are listed together so neither drifts out
    tzDiag: 1, setTimezone: 1,
    // hands back LINE ids and email addresses for the whole school — admin only, and read-only
    authDiag: 1,
    // who the school messages, and what it costs — both admin-only: the list carries LINE user ids
    lineUsage: 1, lineRecipients: 1, saveLineRecipients: 1,
    adminTodo: 1, financeTrend: 1, financeArrears: 1, demoReset: 1, adminInbox: 1, markInboxRead: 1, reinstallTriggers: 1, unlinkStudent: 1, linkParentAdmin: 1, setLeaveQuota: 1, setConfigVal: 1, markSalaryPaid: 1, notifyBills: 1, issueBillsFor: 1, savePlans: 1, saveQRCodes: 1, prepayAudit: 1, recomputeContributions: 1, contributionReset: 1, payrollDuplicates: 1, deletePayrollRow: 1, savePrepayTiers: 1, editPrepay: 1, setStudentPause: 1, setStudentEnd: 1, endingStudents: 1,
    // ☀️ summer terms — opening one decides whether a child may be checked in at all, and the list
    // names every child who has ever come back. Both belong to the admin (engine checks too).
    // 🧾 the first-bill screen (2026-11-25): what the tuition line will be, and the school's usual extra items
    billQuote: 1, chargePresets: 1,
    studentTerms: 1, setStudentTerm: 1, cancelStudentTerm: 1, setStaffEnd: 1, setStaffPause: 1, staffAttendanceMonth: 1, studentMonthReport: 1, recordCashPayment: 1, pausedStudents: 1, deleteSlip: 1, slipDiag: 1, saveSlipOk: 1, cancelPrepay: 1, perfSummary: 1, deletePerfLog: 1, prepaidStudents: 1, insuranceExport: 1,
    /* 📦 THE WHOLE-SCHOOL EXPORT (Phase 4.6) — the most concentrated read in the app: every child,
     * every family, every staff salary and every daily journal entry in one file. Admin only, and
     * handleExportManifest writes an audit line for each export so there is a record of who took a
     * copy of the school and when (PDPA §39). */
    exportManifest: 1, exportTable: 1,
    // names every unset credential-bearing setting the school has — admin only, even though it
    // never returns a value: knowing WHICH keys are blank is itself a map for an attacker
    onboardingCheck: 1, backfillConfig: 1,
    // the parent roster and its link maps — same reason as listParents above
    parentLinkDetail: 1, orphanLinks: 1,
    /* CERTIFICATES — admin only, all five.
     * certStudents names every child who has finished, including those long gone, and certAssets
     * hands back the director's signature. Neither is anything a teacher or a parent has business
     * fetching, and the signature in particular is the one image in this system a person could
     * misuse. See src/Certificate.gs. */
    certStudents: 1, certText: 1, saveCertText: 1, certAssets: 1, saveCertAsset: 1, markCertIssued: 1, saveDocInfo: 1, pgProbe: 1,
    /* งดคำนวณ OT — deciding that a whole day of late-pickup charges is not collected is a money
     * decision for the school to make, not a teacher. */
    otWaiveDays: 1, saveOtWaiveDays: 1,
    // 🎁 a waived month's reason and note, and 📝 what the admin wrote about somebody's salary — the admin's alone
    billWaivers: 1, setBillWaiver: 1, removeBillWaiver: 1, getPayNote: 1, savePayNote: 1,
    // the whole roster grouped by billing day, with each child's bill state — the same class of answer
    // as prepaidStudents, and money besides
    billingGroups: 1,
    // creates a STUDENT record outright. The parent-facing registerNew/addChildNew are ONBOARDING
    // actions any signed-in family may call for themselves; this one writes a child nobody has
    // claimed, so it belongs to the admin alone.
    addStudentByAdmin: 1,
    // 📝 ใบสมัคร: every family's applications + the decision (approve CREATES A STUDENT, as above)
    listApplications: 1, applicationAdmin: 1, setApplicationVisit: 1, rejectApplication: 1, approveApplication: 1,
    setApplicationDocsStatus: 1, purgeApplicationDocs: 1,
    // 🔒 ระยะ 3: a child's consent history, the office recording a change, and the printable application
    studentConsents: 1, setStudentConsent: 1, applicationDocument: 1,
    /* absenceFollowupLog is deliberately NOT here. It is the teacher's own work — they write these
     * rows and must be able to read back who has already rung a family before ringing them again,
     * which is the entire reason the trail exists. It scopes itself by staffId to the classes that
     * teacher covers (the same rule as absenceReport); a head teacher, Leader and Admin get the lot. */
    // Phase 7. The engine handlers already check the caller's role; listing them here as well means a
    // bug in one of those checks still cannot expose survey results or let anyone rewrite the menu.
    // saveFoodMenu is deliberately NOT here: it is the one action an admin can DELEGATE to a
    // teacher (CanFoodMenu), and this list cannot see that flag — it would refuse the very teacher
    // the admin just put in charge. The engine's canFoodMenu_ is the gate, and it is the same rule
    // that decides whether the button appears at all.
    deleteFoodItem: 1, seedFoodItems: 1, surveys: 1, saveSurvey: 1, setSurveyStatus: 1, deleteSurvey: 1, surveyResults: 1, surveySummary: 1,
    /* 🔴 MONEY WITH NO DOOR AT ALL (found 2026-11-05, porting money writes to Cloud Run).
     *
     * Each of these runs on the ENGINE on live (no Code.gs route), the engine handler checks no role,
     * and none was listed here — so any signed-in session reached them. Reproduced in the harness
     * through dispatch_ with a real PARENT session before this block existed:
     *   confirmPayment {kind:'bill', id:<their own bill>}   → the bill read PAID, nothing paid
     *   addStudentCharge {amount:-5000}                     → a 5,000-baht credit on their own child
     * and by the same shape: rejectPayment (un-pay anyone's bill), removeStudentCharge (delete a
     * charge), setPayrollConfig (a teacher setting their own daily rate). Every screen that calls
     * them is an admin screen (A_confirmPay, A_rejectPay, A_addCharge / A_finAddCharge,
     * A_delCharge / A_finDelCharge, A_calc / A_saveStaff / A_childOnToggle).
     * The same audit found the staff-group hours that lateness and pay are measured against
     * (A_addGroup / A_delGroup / A_setGroup), re-activating or creating a student (A_reimport /
     * A_importFile), moveStudent (no screen at all — orgMoveStudent is the gated one) and the
     * permission matrix (A_perm). The parent's own "I paid cash" (notifyCash) is NOT here: it is the
     * family's button, and it only marks a payment as waiting for the school to verify. */
    confirmPayment: 1, rejectPayment: 1, addStudentCharge: 1, removeStudentCharge: 1, setPayrollConfig: 1,
    addStaffGroup: 1, deleteStaffGroup: 1, setStaffGroupHours: 1, importStudent: 1, moveStudent: 1, setPerm: 1,
    /* 🔴 THE SAME HOLE, FOUND AGAIN ON THE EVE OF THE MOVE (2026-11-28, route_sweep_real --write-scope).
     * saveStaff: a parent (no staffId) CREATED a staff row with whatever Role/LineUID they sent — an admin
     * account of their own; a teacher (staffId stamped as theirs) could rewrite their own Role and salary.
     * The holidays decide who may check in and whether a day is paid. Only admin screens call any of them
     * (A_saveStaff / A_calc / A_finSaveBase, A_addHoliday / A_editHolidaySave / A_removeHoliday); a
     * teacher's own profile is saveStaffSelf. permMatrix grants none of these screens to anyone. */
    saveStaff: 1, deleteStaff: 1, addHoliday: 1, editHoliday: 1, removeHoliday: 1, addHolidayYear: 1, holidayYearPlan: 1,
    parentKidsMap: 1 };  // every parent's children by name — admin-only (PII)
  // Observer reads these too — the role exists to see the whole school. It cannot write: dispatch_
  // has already refused every mutating action for it before this runs.
  if (ADMIN_ONLY[action] && sess.role !== 'Admin' && sess.role !== ROLES.OBSERVER) throw apiError_('NO_PERMISSION', 'เฉพาะแอดมิน');
  // the school's staff, children and money are not a family's to read (NOT_FOR_FAMILIES_ above, @406)
  if (sess.role === ROLES.PARENT && NOT_FOR_FAMILIES_[action]) throw apiError_('NO_PERMISSION', 'ข้อมูลนี้ไม่ใช่ของผู้ปกครอง');
  /* A RECEIPT IS BETWEEN THE SCHOOL AND THE FAMILY. The signature is otherwise admin-only (certAssets);
   * the school chose (2026-11-03) to print it on receipts, which puts it in every family's PDF — that
   * is the decision. A teacher's session has no receipt to print, so it gets neither the signature
   * nor a family's bill document. A parent's billDocument is held to their own child by the
   * studentId check below, the same as `payments`. */
  /* 🎓 myCertificate (2026-12-24) is the same kind of paper: the family's own child's certificate, with the
   * signature that is printed on it. Same door — and a parent must name the child (checked just below). */
  var FAMILY_DOCS = { docSignature: 1, billDocument: 1, myCertificate: 1 };
  if (FAMILY_DOCS[action] && sess.role !== 'Admin' && sess.role !== ROLES.OBSERVER && sess.role !== ROLES.PARENT) throw apiError_('NO_PERMISSION', 'เฉพาะผู้ปกครองและแอดมิน');
  /* 🔴 THE FAMILY'S OWN DROP-OFF / PICK-UP BUTTON IS THE FAMILY'S (ผอ. 2026-11-10, found porting it to Cloud Run).
   * parentCheckin resolves the acting parent from payload.parentId, and a staff session keeps whatever
   * parentId it sent (only a PARENT session has it stamped below) — so a teacher could record a check-in
   * IN A FAMILY'S NAME for any child: no remark, no class limit, no fence on a drop-off. The teacher's door
   * is staffStudentCheckin, which demands a remark, holds them to their own classes and records who it was.
   * Only the parent screen (P_punch) calls this route. Admin keeps it: "ดูมุมมองผู้ปกครอง" previews it. */
  if (action === 'parentCheckin' && sess.role !== 'Admin' && sess.role !== ROLES.OBSERVER && sess.role !== ROLES.PARENT) {
    throw apiError_('NO_PERMISSION', 'ปุ่มนี้สำหรับผู้ปกครอง — คุณครูบันทึกรับ-ส่งแทนได้ที่ "บันทึกแทน" (ต้องระบุหมายเหตุ)');
  }
  /* ...and the same hole on a family's own leave (ผอ. 2026-11-11): parentEditLeave/parentCancelLeave resolve the
   * parent from payload.parentId too, so a teacher could rewrite or withdraw a leave in the family's name. Only
   * the parent screen calls them; the school's own door for a leave is editStudentLeave (admin). */
  var FAMILY_LEAVE = { parentEditLeave: 1, parentCancelLeave: 1 };
  if (FAMILY_LEAVE[action] && sess.role !== 'Admin' && sess.role !== ROLES.OBSERVER && sess.role !== ROLES.PARENT) {
    throw apiError_('NO_PERMISSION', 'ใบลานี้ผู้ปกครองเป็นผู้แก้ไข/ยกเลิก — หากโรงเรียนต้องแก้ กรุณาแจ้งแอดมิน');
  }
  /* googleLink is ALWAYS about the caller themselves — that is the entire safety of it. Nobody types
   * an address, so nobody mistypes one onto another family. An Admin session returns below with the
   * payload untouched, which would leave this one action with no identity at all and refuse the
   * admin their own link, so it is stamped here for every role including Admin. */
  /* authDiag asked with nothing means "which record am I on?", so it needs the uid the session was
   * actually resolved by — never one typed in, which is how a day was lost checking the wrong id.
   * Stamped for every role including Admin, who returns below with the payload untouched. */
  if (action === 'authDiag') { payload.__me = sess.uid; return payload; }
  /* SIGNING OUT EVERY DEVICE is two actions sharing a name, and the difference is who may ask — so
   * it takes neither the ADMIN_ONLY route (that would refuse a parent their own button) nor the
   * ordinary stamping below (that would put a parentId on a request that means "myself", making
   * every self sign-out look like an admin targeting someone). The caller's uid and real role go
   * across untouched and handleSignOutEverywhere decides. Everything the client sent about WHO is
   * left in place on purpose: a non-Admin naming a target is refused there, not ignored here. */
  if (action === 'signOutEverywhere') { payload.__me = sess.uid; payload.__role = sess.role; payload.__la = Number(sess.la) || 0; return payload; }
  /* 🔑 the slip password: WHO is asking and WHEN they signed in come from the session, for every role — an Admin
   * payload is otherwise passed through untouched, and a client could claim a sign-in that never happened. */
  if (action === 'changeStaffPassword') { payload.__la = Number(sess.la) || 0; payload.__meId = String(sess.linkedId || ''); }
  /* WHO ACTUALLY FILED THE LEAVE — stamped for EVERY role, Admin included.
   *
   * studentAbsence is the family's own route and is normally exactly that. But an admin using
   * "ดูมุมมองผู้ปกครอง" reaches it too, and an Admin payload is returned untouched below — so the
   * handler could see a parentId and had no way to tell whether the family sent it or the office did.
   * The school's answer (2026-10-07) is that the office must be recorded as the filer: a leave the
   * school entered is the school's record to correct, and parentEditLeave already refuses to let a
   * family withdraw one. Without this stamp that distinction cannot be made at all.
   *
   * Stamped and not trusted from the client: __role is the SESSION's role, so a parent cannot post
   * __role:'Admin' and file a leave the family can then never cancel.
   */
  if (action === 'studentAbsence') { payload.__role = sess.role; payload.__meId = sess.linkedId; }
  /* 📎 AN APPLICATION'S PAPERS (ID cards, house registrations) are the owning family's and the admin's —
   * these routes serve both, so the engine needs to know WHICH, from the session and never the client.
   * A teacher's stamped role is refused there (appDocAccess_). __internal is server-only, so it is wiped. */
  if (APP_DOC_ACTIONS_[action]) { payload.__role = sess.role; delete payload.__internal; }
  if (action === 'googleLink') {
    /* The UID, not a role-derived id. handleGoogleLink finds the row the way handleAuth does, so the
     * link always lands on the record a LINE sign-in resolves to — including an Admin-provisioned
     * USERS row, which is neither a parentId nor a staffId. Everything the client sent is thrown
     * away first: this action is only ever about the caller. */
    delete payload.parentId; delete payload.staffId;
    payload.uid = sess.uid;
    return payload;
  }
  /* 🔐 THE PIN ROUTES ARE ABOUT THE CALLER, AND ONLY THE CALLER. An Admin payload is otherwise returned
   * untouched (below), so a client could name somebody else's PIN row. Everything about WHO comes from
   * the session: whose PIN (__pinKey), whose token to re-mint (__uid/__role/__linkedId, __pa).
   * pinReset alone names a target, and Pin.gs refuses it when the target is the caller. */
  if (PIN_ACTIONS_[action]) {
    if (sess.role !== 'Admin') throw apiError_('NO_PERMISSION', 'เฉพาะแอดมิน');
    payload.__pinKey = pinKeyOf_(sess); payload.__uid = sess.uid; payload.__role = sess.role;
    payload.__linkedId = sess.linkedId; payload.__pa = Number(sess.pa) || 0; payload.__la = Number(sess.la) || 0;
    return payload;
  }
  /* 🔐 MONEY NEEDS A PIN CONFIRMED IN THE LAST 12 HOURS (2026-11-14). Here, in the one door both Apps
   * Script and the fast host run (server/gate.js loads this file), so the rule cannot exist twice. */
  if (sess.role === 'Admin') pinGate_(action, payload, sess);
  // Admin is fully trusted: may target ANY staff/student/parent (manage everyone + "view as" any role).
  // Observer is shaped the same way so it can OPEN any record; it simply cannot change one.
  if (sess.role === 'Admin' || sess.role === ROLES.OBSERVER) {
    /* 👁️ ...EXCEPT WHILE PREVIEWING A FAMILY, WHERE THE POINT IS TO SEE WHAT THEY SEE.
     *
     * ผอ., 2026-10-19: "ความเป็นจริงในการเข้าไปดูมุมมองคือ ต้องการเห็นเหมือนกับผู้ปกครอง เป๊ะๆ
     * ด้วยเงื่อนไขเดียวกัน" — and it was not. The home screen already matched, because it resolves
     * children through the same visibleStudents the family's own session uses. A route that names a
     * studentId did not: the free pass above skipped the grace-window check, so an admin could open
     * the record of a child whose family was locked out and come away believing the family could
     * too.
     *
     * ONLY THE CLOSED DOOR IS SIMULATED HERE, not the whole parent gate. parentOwnsStudent_ decides
     * ownership from the caller's LINE uid, and an admin previewing a family that has never signed
     * in with LINE has no uid to offer — enforcing that would refuse every screen and teach the
     * admin that the preview is broken rather than that the family is locked out. The closure is
     * the thing the ผอ. asked to be able to trust, and it is a fact about the CHILD, so it holds
     * whoever is asking.
     *
     * 🔴 This can only ever REFUSE. __viewAs comes from the client and an Admin session already had
     * the free pass, so a forged flag costs its sender access and gains them nothing.
     */
    if (payload.__viewAs === 'Parent' && payload.studentId && parentAccessClosed_(payload.studentId)) {
      throw apiError_('ACCESS_ENDED',
        'ผู้ปกครองรายนี้เข้าถึงข้อมูลของนักเรียนคนนี้ไม่ได้แล้ว (พ้นกำหนดหลังออกจากโรงเรียน) — มุมมองนี้ตรงกับที่ผู้ปกครองเห็นจริง');
    }
    return payload;
  }
  /* 📝 A FAMILY'S OWN APPLICATIONS ARE A FAMILY'S. These take parentId from the payload, and only a
   * PARENT session has that stamped below — a teacher's parentId would be whatever they typed, which
   * is another family's child's ID number, address and health answers. Refused, not ignored. */
  var FAMILY_APPLY = { submitApplication: 1, myApplications: 1, myApplication: 1, cancelApplication: 1 };
  if (FAMILY_APPLY[action] && sess.role !== ROLES.PARENT) throw apiError_('NO_PERMISSION', 'เฉพาะผู้ปกครอง');
  payload.uid = sess.uid; payload.role = sess.role;                       // overwrite — never trust client identity
  if (sess.role === ROLES.PARENT) {
    payload.parentId = sess.linkedId;
    // A parent has no staffId at all. Leaving whatever they sent in place let a crafted request carry
    // an Admin's StaffID into any handler that decides permission with staffById(p.staffId) — e.g. the
    // one-off advance-payment rate. Clear it, so a parent can never be mistaken for staff.
    delete payload.staffId;
    /* 🔒 A FAMILY READS ITS OWN CHILDREN, NOTHING ELSE (2026-11-28, the eve of the move).
     * The studentId check below only runs when a studentId is SENT. These routes answer the whole
     * school (or a class) when none is, or look a row up by another id — and none of them is on any
     * parent screen (checked against every api() call in webapp/app.js). A crafted request from a
     * signed-in parent read other families' children through every one of them
     * (tools/route_sweep_real.js --parent-scope found 14; injuryReport and paymentSlips by hand).
     * Refused here, in the one door Apps Script and the fast host both run (server/gate.js). */
    if (PARENT_REFUSED_[action]) throw apiError_('NO_PERMISSION', 'เฉพาะคุณครูหรือแอดมิน');
    // paymentSlips IS on the parent's payment screen — always with the child's id. Without one it lists
    // every family's slips, so for a parent the id is required, and then checked just below.
    if ((action === 'paymentSlips' || action === 'myCertificate') && !payload.studentId) throw apiError_('BAD_INPUT', 'ระบุนักเรียน');
    if (payload.studentId && !parentOwnsStudent_(sess.uid, payload.studentId)) throw apiError_('NO_ACCESS', 'ไม่มีสิทธิ์เข้าถึงข้อมูลนักเรียนนี้');
  } else {
    payload.staffId = sess.linkedId;                                      // teacher/leader act only as themselves
    /* THE LAST WORKING DAY HAS PASSED — CHECKED ON EVERY REQUEST, not just at the door.
     *
     * v315 refused them in handleAuth and that was the WRONG DOOR: a session token lasts 12 hours
     * and renews itself on use, so somebody already signed in never passes through login again.
     * Reported the same day — a teacher whose last day was yesterday was still on her home screen
     * with the clock-in buttons live.
     *
     * Here instead, which is the one place every non-admin request goes through and where the
     * caller's real identity is already established. It covers check-in, journals, class lists and
     * anything written next, without each of them having to remember.
     *
     * EndDate is a LAST WORKING DAY, so this bites only once it has passed. An ADMIN session never
     * reaches this line (it returned above), so "view as" still works and an admin can still open,
     * correct and close the record of somebody who has left.
     */
    var _me = staffRowById_(sess.linkedId);
    var _end = _me ? ymdCell_(_me.EndDate) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(_end) && dateStr_(new Date()) > _end) {
      throw apiError_('ENDED', 'สิ้นสุดการทำงานเมื่อ ' + _end + ' — เข้าใช้งานระบบไม่ได้แล้ว · หากกลับเข้าทำงาน กรุณาแจ้งแอดมิน');
    }
    /* THE FIRST WORKING DAY HAS NOT ARRIVED — the mirror of the block above, and it was missing.
     *
     * Reported 2026-09-15 with a screenshot: a teacher whose StartDate is the 21st, signed in on
     * the 15th, looking at "การมาเรียนวันนี้" — three children's nicknames, their check-in times,
     * and the names of three more on leave. Under it: ยื่น/ดูใบลา, ติดตามการขาดเรียน, OT นักเรียน
     * (ติดตามชำระ). Somebody who does not work here yet could read the roll and chase a family for
     * money.
     *
     * Only assertStaffStarted_ existed, and it guards the two clock-in routes. Everything else was
     * open, which is precisely the v315 mistake made the other way round: a rule enforced at one
     * door instead of at the one place every request passes.
     *
     * Asked for as "ไม่ควรเปิดฟังก์ชันใดๆในการทำงาน … ควรจะเปิดระบบในวันที่ระบบระบุวันเริ่มงานเท่านั้น",
     * so the allow-list below is deliberately narrow: it is what somebody needs to SET THEMSELVES UP
     * before day one, and nothing about the school's children, money or timekeeping.
     *
     * Blank StartDate means nobody set one — that must stay open, or a school that leaves the field
     * empty locks its whole staff out.
     */
    var _start = _me ? ymdCell_(_me.StartDate) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(_start) && dateStr_(new Date()) < _start && !NOT_STARTED_OK_[action]) {
      throw apiError_('NOT_STARTED', 'วันแรกของการทำงานคือ ' + _start + ' — ระบบจะเปิดให้ใช้งานในวันนั้น');
    }
    /* ...AND THE THIRD WAY OF NOT BEING AT WORK, which had no gate at all.
     *
     * Reported 2026-09-22 with a screenshot: ครู Esther, ลาชั่วคราว 22/09–01/12 recorded by the
     * Admin, opening the app on the 22nd with เข้างาน / เลิกงาน live, her class roll on screen, and
     * every button working exactly as before.
     *
     * staffPaused_ EXISTED and was correct — the monthly report, the dashboard and payroll all ask
     * it. What nobody asked it was "may this person use the app today". So a pause was a fact the
     * reports knew and the door did not: the same mistake as the missing NOT_STARTED block above,
     * made a third time, and the reason all three now sit together in this one function rather than
     * being scattered across the handlers that happen to remember.
     *
     * PauseTo is the day they COME BACK (staffPaused_ in webapp/engine.js says so, and the student
     * rule matches), so the test is `< to` and the return date itself is a working day. A pause with
     * no end runs until the Admin clears it.
     *
     * NOT Status='INACTIVE' and deliberately: somebody on maternity leave is still employed, and
     * flipping Status would tell payroll they had left. The dates are the fact; this reads them.
     */
    var _pFrom = _me ? ymdCell_(_me.PauseFrom) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(_pFrom) && !PAUSED_OK_[action]) {
      var _pTo = _me ? ymdCell_(_me.PauseTo) : '';
      var _now = dateStr_(new Date());
      var _onPause = _now >= _pFrom && !(/^\d{4}-\d{2}-\d{2}$/.test(_pTo) && _now >= _pTo);
      if (_onPause) {
        throw apiError_('PAUSED', 'อยู่ระหว่างลาชั่วคราว' +
          (/^\d{4}-\d{2}-\d{2}$/.test(_pTo) ? ' ถึง ' + _pTo + ' — ระบบจะเปิดให้ใช้งานอีกครั้งในวันนั้น'
                                            : ' ตั้งแต่ ' + _pFrom + ' — กรุณาติดต่อแอดมินเมื่อกลับมาทำงาน'));
      }
    }
  }
  return payload;
}
/**
 * The only things a member of staff may do before their first working day.
 *
 * Read it as "my own account", not "my job". Nothing here returns a child's name, an amount of
 * money, or anything about attendance — the point of the rule is that the job starts on the date the
 * school set, and not a day earlier.
 *
 *   staffSelf / myAttendanceToday  the two the app needs to find out it is in this state at all,
 *                                  and to draw the "your first day is …" card. myAttendanceToday
 *                                  already answers { notStarted, startDate } and nothing else when
 *                                  the day has not come.
 *   saveStaffSelf                  fill in your own profile, photo and qualifications beforehand
 *   *Password / requestPasswordReset  the forced first-login password change has to work
 *   notifications / markNotifsRead  the bell is in the header of every screen; refusing it would
 *                                  put an error on a screen whose whole job is to say "not yet"
 *   schoolDay                       the calendar. Public information, and shared header code asks
 *                                  for it — allowed so the wait screen renders cleanly
 *
 * NOT listed and deliberately so: googleLink and signOutEverywhere return from applyIdentity_ before
 * this check is reached, because both are about the caller's own session and neither can touch
 * school data.
 */
var NOT_STARTED_OK_ = {
  staffSelf: 1, myAttendanceToday: 1, saveStaffSelf: 1,
  changeStaffPassword: 1, checkStaffPassword: 1, requestPasswordReset: 1,
  notifications: 1, markNotifsRead: 1, schoolDay: 1
};
/**
 * ...and the same list for somebody on temporary leave. Same shape, same reasoning, kept SEPARATE
 * on purpose: the two states look alike but are not the same person.
 *
 * Somebody who has not started yet has never worked here, so they get only what they need to set
 * themselves up. Somebody on ลาชั่วคราว has a history — a payslip from last month, leave they filed,
 * their own attendance record — and taking that away while they are off would be punishing them for
 * being on leave. So their OWN past is readable and nothing about today is.
 *
 * What is NOT here is everything about the school's children, its money, and its timekeeping:
 * no roll, no journal, no check-in, no approvals. `staffCheckin` and `staffCheckout` are absent
 * precisely because the screenshot that reported this had both buttons live.
 */
var PAUSED_OK_ = {
  staffSelf: 1, myAttendanceToday: 1, saveStaffSelf: 1,
  changeStaffPassword: 1, checkStaffPassword: 1, requestPasswordReset: 1,
  notifications: 1, markNotifsRead: 1, schoolDay: 1,
  // their own record, which exists and is theirs — unlike somebody who has not started
  /* ...their own record, which exists and is theirs — unlike somebody who has not started. These are
   * exactly what the three screens PAUSED_SCREENS lets through actually fetch, checked call by call
   * against each screen rather than guessed:
   *   slip      myOT · myPayslipMonths · otCarryOver
   *   leave     leaveQuota · staffSelf · myLeaves · myTimeRequests
   *   schedule  schedule · myAttendanceMonth · myLeaves · myOT
   * A list short of any one of them leaves a screen the app offers and the server refuses, which is
   * the fault this whole allow-list exists to avoid.
   *
   * The leave screen ALSO fires teamPendingLeaves, teamPendingTimeRequests and pendingInjuries.
   * Those are deliberately absent: they are other people's work, waiting for an approval somebody on
   * leave should not be giving. All three already .catch(()=>[]) on the client, so they come back
   * empty instead of breaking the screen — which is the correct answer for somebody who is away. */
  myLeaves: 1, myAttendanceMonth: 1, myPayslipMonths: 1, getPayslip: 1,
  myOT: 1, otCarryOver: 1, leaveQuota: 1, myTimeRequests: 1, schedule: 1
};

/** One staff row by id, for the identity checks above. Reads go through the cached row store. */
function staffRowById_(staffId) {
  if (!staffId) return null;
  try {
    return findObject_(sheet_(getHrSpreadsheet_(), 'STAFF'),
      function (s) { return String(s.StaffID) === String(staffId); });
  } catch (e) { return null; }    // never let a lookup failure lock the whole school out
}
/* 🚪 HAS THIS FAMILY'S WINDOW CLOSED? (ผอ., 2026-10-19 — option B.)
 *
 * A record stays reachable for ParentAccessGraceDays (default 30) after the child's last day, then
 * closes by itself: the final bill, the certificate and the growth history are usually still wanted
 * after a child leaves, and cutting access on the leaving date would lock a family out of a bill
 * they still owe.
 *
 * 🔴 CHECKED HERE TOO, not only in the engine's visibleStudents. This is the gate the LIVE route
 * uses for a request that names a studentId, so a family past the window could otherwise still
 * reach one child by id even though no list would show it to them — the same "the server says yes
 * while the screen says no" split that has cost this project three separate bugs.
 */
function parentAccessClosed_(sid) {
  try {
    var st = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
      function (x) { return String(x.StudentID) === String(sid); });
    var end = st ? String(decodeCell_(st.EndDate) || '').slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;          // no last day → nothing to close
    var today = dateStr_(new Date());
    if (today <= end) return false;                              // still here
    /* 🔴 A SUMMER TERM REOPENS IT — the child is here again, whatever the graduation says, and a
     * family whose child is in the building must be able to open the app. Read from STUDENT_TERMS
     * directly rather than borrowing the engine's termOn_: this file is the one that runs live, and
     * a second copy of the rule is better than a cross-layer call on the auth path. `To` is the day
     * AFTER the last one, matching how the engine bounds a term. */
    try {
      var terms = readObjects_(sheet_(getMainSpreadsheet_(), 'STUDENT_TERMS'));
      var onTerm = terms.some(function (t) {
        if (String(t.StudentID) !== String(sid)) return false;
        if (String(t.Status || '').toUpperCase() === 'CANCELLED') return false;
        var f = String(decodeCell_(t.From) || '').slice(0, 10), to = String(decodeCell_(t.To) || '').slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(f) && today >= f && (!to || today < to);
      });
      if (onTerm) return false;
    } catch (e) {}
    var grace = parseInt(getConfig_('ParentAccessGraceDays', '30'), 10);
    if (!isFinite(grace) || grace < 0) grace = 30;
    var until = new Date(end + 'T00:00:00');
    until.setDate(until.getDate() + grace);
    return today > dateStr_(until);
  } catch (e) { return false; }                                  // unreadable → behave as before
}

function parentOwnsStudent_(uid, sid) {
  if (parentAccessClosed_(sid)) return false;
  var links = sheet_(getMainSpreadsheet_(), 'USER_LINKS');
  if (findObject_(links, function (l) { return String(l.UserUID) === String(uid) && String(l.StudentID) === String(sid); })) return true;
  var parents = sheet_(getMainSpreadsheet_(), 'PARENTS');                 // legacy ParentID linkage
  return !!findObject_(parents, function (pr) { return String(pr.LineUID) === String(uid) && String(pr.StudentID) === String(sid); });
}

/** Look up and run a route, converting thrown apiError_ into the envelope. */
function dispatch_(action, payload, token) {
  // Explicit ROUTES win; anything else falls through to the shared engine (Engine.gs via GasEngine.gs)
  // so all ~116 handlers work without re-implementation. Set ENGINE_FALLBACK=false to disable.
  var ENGINE_FALLBACK = true;
  var handler = ROUTES[action];
  if (!handler && ENGINE_FALLBACK && typeof engineDispatch_ === 'function') {
    handler = function (p) { return engineDispatch_(action, p); };
  }
  /* ═══ 🔒 ประตูที่ปิดไว้ — route ที่ไม่มีหน้าจอไหนเรียก และไม่ควรเรียกจากข้างนอก ═════════════
   *
   * 🔴 ทำไมเรื่องนี้ถึงสำคัญกว่าการ "จัดบ้าน": ENGINE_FALLBACK ข้างบนแปลว่า **ทุกคีย์ใน H ของ
   * engine คือ API ที่เปิดอยู่จริง** ไม่ว่าจะมีหน้าจอเรียกหรือไม่ · ด่านเดียวที่กั้นคือ ADMIN_ONLY
   * และของที่ไม่ได้อยู่ในนั้น ผู้ปกครองที่ล็อกอินอยู่เรียกได้หมด
   *
   * พิสูจน์ด้วยการรันจริงเมื่อ 2026-10-24 (ไม่ใช่การอ่านโค้ดเดา):
   *     H.getConfig({role:'Parent'})  → คืนค่าตั้งค่า **ทั้ง 85 คีย์**
   *       · SlipOK_ApiKey           — คีย์ตรวจสลิปของโรงเรียน (ผูกกับเงินและโควตา)
   *       · LineLoginChannelSecret  — ที่โค้ดเขียนกำกับไว้เองว่า "NEVER leaves the server"
   *     H.getConfigVal({key:'SlipOK_ApiKey'}) → คืนคีย์นั้นตรงๆ
   *
   * `schoolConfig` ซึ่งเป็นตัวที่หน้าจอใช้จริง ทำถูกอยู่แล้ว — มันคืนเฉพาะ 26 คีย์ที่เลือกมาทีละตัว
   * ปัญหาจึงไม่ใช่ว่าไม่มีใครคิดเรื่องนี้ แต่คือ **ยังมีประตูเก่าที่ไม่มีใครเดินแล้วเปิดค้างอยู่**
   *
   * 🔑 ตอบ UNKNOWN_ACTION เหมือน route ที่ไม่เคยมีอยู่ ไม่ใช่ NO_PERMISSION — คำตอบว่า
   * "มีอยู่ แต่คุณไม่มีสิทธิ์" คือการยืนยันให้คนนอกรู้ว่ามีอะไรอยู่ตรงนั้น
   *
   * 🔑 ปิดเฉพาะที่ตรวจแล้วว่า **ไม่มีใครเรียกจากที่ไหนเลย** — ทั้งหน้าจอ (api/punchWithRetry),
   * ฝั่ง .gs (รวม engineDispatch_('x') แบบที่ Auth.gs เรียก parentHomeCore ตอนล็อกอิน) และใน
   * engine เอง (H.x()) · ฟังก์ชันไม่ได้ถูกลบ: handleAdminInbox ยังถูก handleNotifications เรียก
   * และ handleStudentAssessment ยังถูก Dspm.gs เรียก — ที่ปิดคือ "ทางเข้าจากข้างนอก"
   *
   * 🔴 และของที่ "ไม่มีหน้าจอเรียก" แต่ **ต้องเปิดไว้** ก็ประกาศไว้ด้านล่างพร้อมเหตุผล
   * ไม่ใช่ปล่อยให้คนรุ่นถัดไปเดาเอาว่าทำไมไม่ปิด
   */
  if (CLOSED_ROUTES_[action]) {
    try { logAudit('system', 'CLOSED_ROUTE_CALLED', 'API', action); } catch (e) {}
    handler = null;
  }
  /**
   * Every reply says WHICH QUESTION it answers.
   *
   * A POST whose body is lost in transit reaches the web app as an action-less GET, and doGet
   * answered that with the health check — ok:true, data {service,status,time}. The client had no way
   * to tell that apart from a real answer, so it handed the health check to the screen, and the
   * screen died on "x.map is not a function". That is the crash we chased from v186 to the
   * batchShape rows in the 2026-08-11 report, which finally named the shape.
   * With the action echoed back, an answer to a DIFFERENT question is recognised and asked again.
   */
  function reply_(o) { o.a = action; return jsonOut_(o); }
  if (!handler) {
    return reply_({ ok: false, error: { code: 'UNKNOWN_ACTION', message: 'ไม่รู้จัก action: ' + action } });
  }
  // A stored token that is corrupt (or a hiccup reading the signing secret) must never take the
  // request down — it used to throw out here, outside the try, and the caller got an HTML error page.
  var sess = null;
  try { sess = verifySession_(token); } catch (se) { sess = null; }
  /* A BATCH IS A TRANSPORT, NOT AN ACTION.
   *
   * `batch` is not in publicAction_, so a batch sent before a session existed was refused whole —
   * even when every call inside it was public. The client micro-batches everything issued in one
   * tick, and the sign-in screen issues exactly two things in one tick: "is the LINE browser route
   * configured" and "is Google configured". Both public, both about the sign-in screen, both asked
   * when by definition there is no session yet.
   *
   * The 07–09/09 report priced it: lineLoginReady failing 27% and googleLoginReady 49%, all
   * NO_SESSION. That is why the fallback buttons so often were not there — the whole saga of "the
   * Google button does not appear" had this underneath it.
   *
   * A batch is allowed through only when EVERY call in it is public; one private passenger and it is
   * refused exactly as before. handleBatch then applies identity per call, so nothing else changes.
   */
  var allPublic = (action === 'batch') && (function () {
    var cs = (payload && payload.calls) || [];
    if (!cs.length) return false;
    for (var i = 0; i < cs.length; i++) { if (!publicAction_(cs[i] && cs[i].action)) return false; }
    return true;
  })();
  if (sessionRequired_() && !publicAction_(action) && !allPublic && !sess) {
    return reply_({ ok: false, error: { code: 'NO_SESSION', message: 'ต้องเข้าสู่ระบบใหม่ (เซสชันหมดอายุ)' } });
  }
  /* 🧊 WRITE_FREEZE (src/Freeze.gs) — sign-in writes USERS/PARENTS without the lock, so it waits */
  if (typeof FREEZE_SIGNIN_ !== 'undefined' && FREEZE_SIGNIN_[action] && writeFrozen_()) {
    return reply_({ ok: false, error: { code: 'WRITE_FROZEN', message: WRITE_FROZEN_MSG_ } });
  }
  try {
    // Serialize anything that can WRITE. A request hydrates sheets then persists them, so two
    // concurrent writers could interleave (one reading a half-written sheet) — the cause of the
    // 2026-07-09 student wipe. Pure reads stay lock-free so the app remains fast.
    var mutates = (action === 'batch')
      ? ((payload && payload.calls) || []).some(function (c) { return isMutatingAction_(c.action); })
      : isMutatingAction_(action);
    // Observer is read-only. Checked HERE, against the verified session, because it is the one place
    // every request passes through — hiding buttons would leave the rule dependent on the screen a
    // person happens to be on, and on the app being the only way in.
    /* AN OBSERVER MAY STILL CLOSE THEIR OWN SESSIONS. The read-only rule is about the school's
     * records — it was never meant to say "you may not sign your own lost phone out", which is the
     * one write that protects the very data the role is restricted to reading. It cannot touch
     * anyone else: naming a target is refused for every role but Admin, inside the handler. */
    var ownSessionWrite = (action === 'signOutEverywhere');
    if (mutates && !ownSessionWrite && sess && String(sess.role) === 'Observer') {
      // A single action is refused outright. A BATCH is refused call by call in handleBatch, because
      // refusing the whole thing also took down the reads travelling with it — one flagged call and
      // an Observer's home screen failed entirely (READ_ONLY on notifications, 2026-08-11 report).
      if (action !== 'batch') {
        return reply_({ ok: false, error: { code: 'READ_ONLY', message: OBSERVER_READ_ONLY_MSG_ } });
      }
      mutates = false;   // nothing in this batch will be allowed to write, so it needs no write lock
    }
    /* 🔴 LINE IS SENT AFTER THE LOCK IS RELEASED, NEVER WHILE IT IS HELD.
     *
     * The 06–09/10 report: 18:00 fail 13%, 19:00 15%, 20:00 37% — the worst hours of the day, and the
     * hours when every teacher clocks out. A check-out that produced OT pushed LINE from inside this
     * very lock, so one person's notification was ~300ms during which NOBODY in the school could
     * write; a bulk action messaging ten families held it for seconds.
     *
     * Only armed for a write, because only a write takes the lock. A read pushes nothing, and arming
     * it anyway would put a queue in front of every screen load for no reason.
     *
     * The flush is in a `finally` so a handler that threw still sends what it had queued — those
     * pushes were queued AFTER their writes, so they describe things that really happened. It cannot
     * throw: a failed notification must not turn a saved check-out into an error on screen.
     */
    if (mutates) lineDeferBegin_();
    try {
      return withWriteLock_(mutates, function () {
        /* 🧊 WRITE_FREEZE — checked INSIDE the lock, so a write that waited for freezeWrites() to
         * release it is refused, not let through. A batch is refused call by call (handleBatch). */
        var frozen = mutates && typeof writeFrozen_ === 'function' && writeFrozen_();
        if (frozen && action !== 'batch') throw apiError_('WRITE_FROZEN', WRITE_FROZEN_MSG_);
        if (action === 'batch') { (payload = payload || {}).__sess = sess; if (frozen) payload.__frozen = true; return reply_(withRenewal_({ ok: true, data: handler(payload) }, sess)); }
        // perfLog records WHICH ROLE was affected. That must come from the verified session, never
        // from the client — otherwise the one report we use to make decisions is trivially poisoned.
        // No session is itself the signal we want (a user who could not sign in), recorded as 'anon'.
        if (action === 'perfLog') { (payload = payload || {}).__sess = sess; return reply_({ ok: true, data: handler(payload) }); }
        payload = applyIdentity_(action, payload, sess);
        return reply_(withRenewal_({ ok: true, data: handler(payload) }, sess));
      }, (action === 'batch') ? function () {
        /* The lock is held by somebody else. Run the batch anyway WITHOUT it and let handleBatch
         * refuse the writes one by one — the reads need no lock and have no reason to fail. A single
         * (non-batch) write still throws BUSY, which is correct: there is nothing else in it. */
        (payload = payload || {}).__sess = sess;
        payload.__busy = true;
        return reply_(withRenewal_({ ok: true, data: handler(payload) }, sess));
      } : null);
    } finally {
      if (mutates) { try { lineDeferFlush_(); } catch (e) {} }
    }
  } catch (err) {
    var code = (err && err.apiCode) ? err.apiCode : 'INTERNAL';
    var msg = (err && err.message) ? err.message : String(err);
    if (code === 'INTERNAL') Logger.log('Unhandled error in ' + action + ': ' + (err && err.stack || err));
    return reply_({ ok: false, error: { code: code, message: msg } });
  }
}

var OBSERVER_READ_ONLY_MSG_ = 'บัญชีนี้เป็นสิทธิ์ดูอย่างเดียว (Observer) — ดูข้อมูลได้ทุกหน้า แต่แก้ไขไม่ได้';
/** Does this action write anything? (mirrors the client's MUT regex in api.js) */
var MUTATING_RE = /^(submit|save|add|remove|delete|set|register|pay|upload|confirm|reject|issue|generate|move|import|compute|cancel|prepay|link|notify|request|mark|approve|edit|rename|update|change|seed|recompute|restore|bind|provision)/i;
/**
 * Reads whose NAME looks like a write. pay*, check*in, absence* — every one of these only filters
 * and maps; none touches a sheet (verified handler by handler in webapp/engine.js).
 *
 * The client has had this exact list since v198. The server did not, and the disagreement cost real
 * users twice over:
 *   - an Observer opening the home screen was refused outright, because payrollReminderDue counted
 *     as a write and ONE flagged call refuses the WHOLE batch it travelled in;
 *   - these reads queued behind the write lock for no reason, which is where the BUSY failures on
 *     studentCheckinHistory / studentLeaves / getPlans came from.
 * Keep it identical to READ_ONLY in webapp/api.js — tools/test_readonly_sync.js fails if it drifts.
 */
/** Routes a PARENT session may never call — see applyIdentity_ (2026-11-28). Staff/admin screens only;
 * each answers other families' children to a parent who asks. tools/test_parent_scope.js pins it. */
var PARENT_REFUSED_ = { absenceReport: 1, classAssessment: 1, classList: 1, dailyReport: 1, dashboard: 1,
  holidayAttendList: 1, injuryReports: 1, injuryReport: 1, injurySummary: 1, insuranceList: 1, journalStatus: 1,
  myStudents: 1, ratedChildCount: 1, studentAlerts: 1, studentOtList: 1,
  // the school's follow-up on a child's absences — the teacher's and admin's notes (A_followup / A_absTrail)
  setAbsenceFollowup: 1, absenceFollowupLog: 1 };
var READ_ONLY_ACTIONS_ = { absenceWatchCount: 1, demoStatus: 1, absenceReport: 1, journalDraftsPending: 1, paymentLog: 1, paymentSlips: 1, payments: 1, payrollConfig: 1,
  payrollReminderDue: 1, prepayTiers: 1, prepayments: 1, staffCheckinLog: 1, studentCheckinHistory: 1,
  // starts with "prepay", so the verb test calls it a write. It only asks which children have
  // already paid for a month; see the note in webapp/api.js READ_ONLY.
  prepaidStudents: 1,
  // "staffMissingCheckout" contains the word "Checkout", so the verb test calls it a write. It only
  // reads the month and reports the days nobody closed — and an unlisted "write" on a teacher's home
  // screen is refused for an Observer and takes the whole batch down with it, which is what these
  // ten are here to prevent.
  staffMissingCheckout: 1,
  /* The whole-school backup and the readiness check — both pure reads (src/Portability.gs,
   * src/Onboarding.gs). Listed here rather than relying on the regexes agreeing by luck: the
   * CLIENT's verb list contains `export` (for exportStudent, which really does stamp
   * Status='EXPORTED') and the server's does not, so without these two the two halves would answer
   * "does this write?" differently — which is the exact disagreement this list was created for. */
  exportManifest: 1, exportTable: 1, onboardingCheck: 1 };
/**
 * WRITES whose name does not start with a mutating verb — the mirror of the list above, and the
 * dangerous half. Found by running this very classifier over all 124 routes while fixing the
 * read side, then reading each handler: every one of these calls updateRow_, appendObject_ or
 * deleteRow. adminDeleteOT deletes a row by INDEX, which is exactly the row-shift hazard the
 * write lock exists for (see dedupData below and the 2026-07-09 wipe).
 * Their absence also meant the CLIENT never cleared its read cache after one, so an admin who
 * recorded a cash payment kept seeing the bill as unpaid.
 * Keep identical to WRITES in webapp/api.js — tools/test_lost_reply.js fails if it drifts.
 */
var WRITES_ACTIONS_ = { pinSet: 1, pinVerify: 1, pinReset: 1,
  /* v427 — see WRITES in webapp/api.js. Without this the server would run a recall with NO WRITE
   * LOCK, and two head teachers recalling at once could interleave against the same rows. */
  recallJournalsMany: 1,
  /* 🔴 backfillConfig APPENDS ROWS TO SCHOOL_CONFIG and its name starts with no mutating verb, so
   * neither MUTATING_RE nor the extra pattern catches it — it would have written with NO WRITE LOCK
   * (found 2026-10-15, the same day it shipped). Every other write in this app serialises through
   * withWriteLock_; the one that appends to the sheet holding the school's own settings must not be
   * the exception. Same reason recallJournalsMany is listed above. */
  backfillConfig: 1,
  /* the slip unlock counts wrong answers and locks (Password.gs, 2026-12-31) — "check" is not a mutating verb.
   * As a write it runs under the lock (two guesses at once are two guesses) and is never re-sent by itself. */
  checkStaffPassword: 1,
  /* 🔴 อีกสามตัวในรูปแบบเดียวกันเป๊ะ — พบโดย tools/audit_system.js (R3) 2026-10-21
   *
   *   undoBillRun        ลบแถวบิลทั้งรอบออกจากชีต        ("undo" ไม่ใช่คำกริยาในรายการ)
   *   adjustStaffPay     เขียนรายการปรับเงินเดือน          ("adjust" ไม่ใช่)
   *   contributionReset  ตั้งยอดกองทุนสำรองเลี้ยงชีพใหม่   ("contribution" ไม่ใช่)
   *
   * ทั้งสามเป็นแอดมินอยู่แล้ว แต่ **ไม่ได้จับ write lock** และ **ไม่ล้าง cache ฝั่งแอป** →
   * เขียนชนกับงานอื่นได้ และหน้าจอโชว์ตัวเลขเก่าหลังกด ทั้งสามเรื่องคือเงิน */
  undoBillRun: 1, adjustStaffPay: 1, contributionReset: 1,
  recordCashPayment: 1, teacherStudentLeave: 1, unlockJournal: 1, unlockInjury: 1,
  adminAttachSlip: 1,     // 📎 writes slip rows and may mark items paid; "admin" is not a mutating verb
  commentAssessment: 1,   // writes a note onto an assessment row; "comment" is not a mutating verb
  // A parent correcting or withdrawing their own leave. Both start with "parent", so MUTATING_RE —
  // which is anchored — treats them as reads. That means no write lock on the server and no cache
  // clear on the client, so a family would delete a leave and go on being shown it.
  parentEditLeave: 1, parentCancelLeave: 1,
  // Lending a teacher to another class for a few days. Neither name starts with a mutating verb —
  // "class…" is not in MUTATING_RE — so both would run without the write lock and leave the caller
  // looking at their own stale copy of the cover list.
  classCoverAdd: 1, classCoverRemove: 1,

  adminResetPassword: 1, adminUpdateOT: 1, adminCancelOT: 1, adminRestoreOT: 1,
  adminAddOT: 1, adminAddHolidayOT: 1, adminEditOT: 1, adminDeleteOT: 1, decideClassChange: 1, reinstallTriggers: 1,
  // who is expected on a closed day. None of the three starts with a mutating verb, and all three
  // decide whether a child may be checked in that day — a read lock on any of them is a wrong answer
  // waiting to happen.
  holidayAttendSet: 1, holidayAttendAdd: 1, holidayAttendRemove: 1,
  /* AN AUTHORIZATION CODE CAN ONLY BE SPENT ONCE. Nothing about the name says "write", so it would
   * have counted as retry-safe — and a reply lost on the way back would be retried with a code LINE
   * has already burned, turning a completed sign-in into "เข้าสู่ระบบไม่สำเร็จ". */
  lineExchange: 1,
  // both write a row: googleExchange remembers the permanent account id the first time an email is
  // recognised, and googleLink is the link itself
  googleExchange: 1, googleLink: 1,
  /* Ends every session an account holds, by writing the cut-off instant to SCHOOL_CONFIG. "sign…" is
   * not a mutating verb, so without this it would run with no write lock — and a lost phone is
   * exactly the moment the revoke must not be the one write that interleaves with another. */
  signOutEverywhere: 1 };
/**
 * A holiday write, plus the tidy-up it makes necessary.
 *
 * The engine still does the work — this only asks, afterwards, whether the day that changed is TODAY,
 * and if so rewrites today's late minutes from the day's real hours. A holiday added at noon must not
 * leave the morning's check-ins measured against hours that no longer exist.
 *
 * The repair must never take the write down with it: the holiday IS saved, and a failure to
 * recalculate is a number that can be fixed with the button in Settings, not a reason to tell the
 * admin their holiday did not save.
 */
function holidayWrite_(action, p) {
  var res = engineDispatch_(action, p);
  try {
    var today = dateStr_(new Date());
    var dates = [String((p && p.date) || ''), String((p && p.newDate) || ''), String((res && res.date) || '')];
    var touchesToday = dates.some(function (d) { return d.slice(0, 10) === today; });
    if (touchesToday) {
      var fixed = handleRecomputeAttendance({});
      res = res || {};
      res.recomputed = (fixed && fixed.fixed) ? fixed.fixed.length : 0;
    }
  } catch (e) { try { Logger.log('holidayWrite_ recompute failed: ' + (e && e.stack || e)); } catch (x) {} }
  return res;
}
/**
 * A back-dated attendance correction, and the people it has to reach.
 *
 * If the correction raises a late-pickup charge, the family must be told the same way a live
 * check-out tells them — with the DAY named, because a charge for last Tuesday arriving on Friday
 * with no explanation is how a school loses an argument it should never have had. The admin inbox
 * gets it too, so finance is not the last to know.
 *
 * Notification never breaks the correction: the times ARE saved, and a failed LINE push is a message
 * that did not arrive, not a reason to tell the teacher their correction failed.
 */
function editAttendanceWrite_(p) {
  var res = engineDispatch_('editStudentAttendance', p);
  try {
    var ot = res && res.ot;
    if (!ot || !(Number(ot.amount) > 0)) return res;
    var date = String((res && res.date) || (p && p.date) || '');
    var st = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'),
      function (s) { return String(s.StudentID) === String(res.studentId); }) || {};
    var who = st.Nickname || st.Name || st.NameTH || res.studentId;
    var msg = '⏰ ค่าล่วงเวลา (รับช้า) ย้อนหลัง\n' +
      '👶 ' + who + ' · วันที่ ' + date + '\n' +
      'เวลารับกลับที่บันทึก ' + (res.checkOut || '-') + ' · เลิกเรียน ' + (ot.planEnd || '-') + '\n' +
      'รับช้า ' + ot.lateMinutes + ' นาที · ค่าล่วงเวลา ' + (ot.net != null ? ot.net : ot.amount) + ' บาท (รวมในบิลรายเดือน)\n' +
      'หมายเหตุ: รายการนี้เกิดจากการแก้ไขเวลารับ-ส่งของวันดังกล่าว';
    try {
      var parent = st.ParentID ? findObject_(sheet_(getMainSpreadsheet_(), 'PARENTS'),
        function (pr) { return String(pr.ParentID) === String(st.ParentID); }) : null;
      if (familyBell_('parent.ot', st, msg) && parent && parent.LineUID && typeof linePushText_ === 'function') linePushText_(parent.LineUID, msg);
    } catch (e) {}
    try { if (typeof notifyAdmins_ === 'function') notifyAdmins_(msg); } catch (e) {}
  } catch (e) { try { Logger.log('editAttendanceWrite_ notify failed: ' + (e && e.stack || e)); } catch (x) {} }
  return res;
}
// dedupData/reindex* mutate but don't start with a MUTATING_RE verb — force them to take the write lock
// (they read row indices then delete, so a concurrent append would shift rows and delete the wrong one).
/* ════ 🔐 PIN FOR MONEY (2026-11-14) ═══════════════════════════════════════════════════════════════
 *
 * ผอ. decided 12/11: every role stays signed in for 90 days, and an admin's MONEY actions ask for the
 * admin's own 6-digit PIN once every 12 hours on that device. Decided 14/11: a PIN (LINE again would
 * pass silently inside the LINE app — whoever holds the phone gets through), and the actions are
 * every one that CHANGES money; reading money does not ask.
 *
 * The confirmation is `pa` in the session token (Auth.gs issueSession_), set only by Pin.gs after a
 * correct PIN. A token is per device, so the 12 hours are per device. Renewal carries `pa` forward
 * unchanged — it never extends a confirmation.
 *
 * Three lists, each a question with one answer here:
 *   PIN_MONEY_ACTIONS_      — always money
 *   PIN_MONEY_CONFIG_KEYS_  — settings that move an amount someone pays or is paid (setConfigVal,
 *                             setSchoolConfig ask only when one of these CHANGES — saving the GPS
 *                             radius on the same screen does not)
 *   PIN_MONEY_STAFF_FIELDS_ — a staff record's salary and bank fields (saveStaff asks only when one
 *                             of these changes; a new nickname does not)
 * Only Role Admin is asked: every action here is ADMIN_ONLY or an admin's tool already, and the
 * Observer cannot write at all. */
var PIN_CONFIRM_MS_ = 12 * 3600 * 1000;
var PIN_ACTIONS_ = { pinStatus: 1, pinSet: 1, pinVerify: 1, pinReset: 1 };
var PIN_MONEY_ACTIONS_ = {
  // money received
  recordCashPayment: 1, confirmPayment: 1, rejectPayment: 1, confirmSlip: 1, rejectSlip: 1, rejectSlips: 1,
  deleteSlip: 1, deleteSlips: 1, payCombinedCash: 1, adminAttachSlip: 1,
  // bills and charges
  issueBill: 1, issueBillsFor: 1, generateMonthlyBills: 1, deleteBill: 1, undoBillRun: 1,
  addStudentCharge: 1, removeStudentCharge: 1, holidayAttendSet: 1, holidayAttendRemove: 1,
  // advance tuition and price lists
  prepay: 1, editPrepay: 1, cancelPrepay: 1, prepayAudit: 1, savePrepayTiers: 1, savePlans: 1,
  // payroll
  computePayroll: 1, approvePayslip: 1, adjustStaffPay: 1, markSalaryPaid: 1, setPayrollConfig: 1,
  deletePayrollRow: 1, payrollDuplicates: 1, recomputeContributions: 1, contributionReset: 1, setStaffPause: 1,
  // OT — staff pay and the families' late-pickup charges
  adminAddOT: 1, adminAddHolidayOT: 1, adminEditOT: 1, adminDeleteOT: 1, confirmOT: 1,
  adminUpdateOT: 1, adminCancelOT: 1, adminRestoreOT: 1, saveOtWaiveDays: 1,
  // tuition the school decides not to charge
  setBillWaiver: 1, removeBillWaiver: 1,
  // the slip checker's key and quota
  saveSlipOk: 1
};
var PIN_MONEY_CONFIG_KEYS_ = {
  OTRatePerHour: 1, OTGraceMinutes: 1, OTRoundUpMinutes: 1, StaffOTHourlyRate: 1, LateGraceMinutes: 1,
  DefaultCheckInTime: 1, DefaultCheckOutTime: 1, BigCleaningAmount: 1, ParentPrepayEnabled: 1, RequireSalarySlip: 1,
  ContributionMatchRate: 1, DiligenceAttendanceAmount: 1, DiligenceFacebookAmount: 1, TrainingCertRate: 1,
  TrainingCertMaxPerMonth: 1, SocialSecurityRate: 1, SocialSecurityMax: 1, AbsenceRateExcludeDays: 1, HolidayCareFee: 1,
  PinForMoney: 1
};
var PIN_MONEY_STAFF_FIELDS_ = ['BaseSalary', 'BankName', 'BankAccount', 'ContributionOpening', 'ContributionAccum',
  'ContributionLocked', 'NoPayroll', 'PauseSalaryMode', 'PauseSalaryAmount'];
/** Whose PIN row: the staff record the session resolves to, or the LINE uid for an account with none. */
function pinKeyOf_(sess) { return String((sess && sess.linkedId) || '') || ('U:' + String((sess && sess.uid) || '')); }
function pinSame_(a, b) {
  var x = String(a == null ? '' : a).trim(), y = String(b == null ? '' : b).trim();
  if (x === y) return true;
  return x !== '' && y !== '' && !isNaN(Number(x)) && !isNaN(Number(y)) && Number(x) === Number(y);
}
/** Does this call move money? (see the three lists above) */
function pinRequiredFor_(action, payload) {
  payload = payload || {};
  if (PIN_MONEY_ACTIONS_[action]) return true;
  if (action === 'setConfigVal') {
    var k = String(payload.key || '');
    return !!PIN_MONEY_CONFIG_KEYS_[k] && !pinSame_(payload.value, getConfig_(k, ''));
  }
  if (action === 'setSchoolConfig') {
    var vals = payload.values || {};
    return Object.keys(vals).some(function (k2) { return PIN_MONEY_CONFIG_KEYS_[k2] && !pinSame_(vals[k2], getConfig_(k2, '')); });
  }
  if (action === 'saveStaff') {
    var d = payload.data || {};
    var touched = PIN_MONEY_STAFF_FIELDS_.filter(function (f) { return d[f] !== undefined; });
    if (!touched.length) return false;
    if (!payload.staffId) return touched.some(function (f) { return String(d[f] == null ? '' : d[f]).trim() !== ''; });
    var cur = findObject_(sheet_(getHrSpreadsheet_(), 'STAFF'), function (s) { return String(s.StaffID) === String(payload.staffId); });
    if (!cur) return false;                                 // handleSaveStaff refuses NOT_FOUND itself
    return touched.some(function (f) { return !pinSame_(d[f], cur[f]); });
  }
  return false;
}
/* 🎛️ A FEATURE THE SCHOOL MAY NOT WANT, SWITCHED PER SCHOOL — NOT DELETED (2026-12-01).
 * ผอ.: one person does all the money work, so a PIN every 12 hours protects nothing and costs a step.
 * SCHOOL_CONFIG `PinForMoney` = 'off' turns the gate off for that school only; anything else (or no row)
 * keeps it ON, so a new school and a typo both stay protected. The code, the PIN rows and the routes all
 * stay: switching it back on needs no deploy and every admin's PIN still works.
 * 🔴 WHO MAY FLIP IT: Orvia, not the school. It is deliberately NOT on the setConfigVal / setSchoolConfig
 * whitelists (Staff.gs), so no admin screen or crafted request can switch their own PIN off; it is set
 * server-side (setConfigValue_ / the tenant's school_config row). Also listed in PIN_MONEY_CONFIG_KEYS_
 * so that, if it is ever whitelisted, turning it off still needs the PIN. The first switch of the Orvia
 * per-school feature control. */
function pinFeatureOn_() {
  return String(getConfig_('PinForMoney', 'on')).trim().toLowerCase() !== 'off';
}
/** Throw PIN_REQUIRED unless this admin confirmed their PIN within PIN_CONFIRM_MS_ (on this device). */
function pinGate_(action, payload, sess) {
  if (!pinFeatureOn_()) return;
  if (!pinRequiredFor_(action, payload)) return;
  var pa = Number(sess && sess.pa) || 0, now = Date.now();
  if (pa > 0 && pa <= now + 60000 && now - pa < PIN_CONFIRM_MS_) return;
  throw apiError_('PIN_REQUIRED', 'รายการเงิน — กรุณายืนยันรหัส PIN ก่อน (ถามทุก 12 ชั่วโมง)');
}

function isMutatingAction_(a) { a = String(a || '');
  if (READ_ONLY_ACTIONS_[a]) return false;
  if (WRITES_ACTIONS_[a]) return true;
  return MUTATING_RE.test(a) || /check(in|out)|absence|^dedup|^reindex|payOT$|^orgMove|^unlink|^claim|^recompute/i.test(a); }

/** Run fn under a script lock when it may write. Reads run unlocked (no queueing).
 *
 * `onBusy` is for a BATCH, and it exists because of what BUSY did to the 07–13/10 report: every
 * read on the home screen carried BUSY×6–8 — staffSelf, journalStatus, classList, myAttendanceToday
 * — and reads do not take this lock at all. They were killed by the company they kept. One write
 * anywhere in a batch arms the lock for the WHOLE batch, so when the lock could not be taken the
 * nine pure reads travelling beside it failed with it, and a teacher's whole home screen went red
 * because somebody else was saving.
 *
 * This is the same lesson, and the same remedy, as the Observer rule two screens up: refuse the
 * calls that are actually refused, and let the rest answer. The guarantee is untouched — no write
 * runs without the lock, it is simply told BUSY on its own instead of taking the screen with it. */
function withWriteLock_(needed, fn, onBusy) {
  if (!needed) return fn();
  /* ...and, while Postgres is the backend, the SAME lock the Cloud Run host takes (pgWriteLock_ in
   * DbPg.gs). With the switch off — today — pgWriteLock_ is `return fn()` and nothing changes. */
  var run = function () { return (typeof pgWriteLock_ === 'function') ? pgWriteLock_(fn, onBusy) : fn(); };
  if (typeof LockService === 'undefined') return run();              // no LockService in the test harness
  var lock;
  try { lock = LockService.getScriptLock(); } catch (e) { return run(); }
  if (!lock.tryLock(25000)) {
    if (onBusy) return onBusy();
    throw apiError_('BUSY', BUSY_MSG_);
  }
  try { return run(); } finally { try { lock.releaseLock(); } catch (e) {} }
}
var BUSY_MSG_ = 'ระบบกำลังบันทึกข้อมูลอยู่ กรุณาลองใหม่อีกครั้ง';

/** Build a typed error that dispatch_ maps to { code, message }. */
function apiError_(code, message) {
  var e = new Error(message);
  e.apiCode = code;
  return e;
}

/** Serialize any object to a JSON ContentService response. */
function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---- Editor-run smoke tests (no HTTP needed) ----------------------
/** Run from the editor after setupAll() to sanity-check the router. */
function testApi() {
  Logger.log('ping  -> ' + dispatch_('ping', {}).getContent());
  Logger.log('bad   -> ' + dispatch_('nope', {}).getContent());
  Logger.log('authX -> ' + dispatch_('auth', { lineUid: 'U_does_not_exist' }).getContent());
}

/**
 * Create a demo Admin account linked to a LINE UID, then verify login
 * resolves Role=Admin. Pass your own LINE userId to wire up the first
 * real Admin. Returns the created credentials.
 */
function bootstrapAdmin(adminLineUid) {
  adminLineUid = adminLineUid || getConfig_('AdminLineUID', '');
  if (!adminLineUid || String(adminLineUid).indexOf('<FILL') === 0) {
    throw new Error('Set AdminLineUID in SCHOOL_CONFIG, or pass it to bootstrapAdmin("Uxxxx").');
  }
  var staff = sheet_(getHrSpreadsheet_(), 'STAFF');
  var staffId = nextId_(staff, 'StaffID', 'STF');
  appendObject_(staff, {
    StaffID: staffId, Name: 'System Admin', Position: 'Administrator', Role: ROLES.ADMIN,
    Department: '', PositionLevel: 'Admin', ReportsTo: '',
    LineUID: adminLineUid, StartDate: new Date(), BaseSalary: 0, Status: 'ACTIVE'
  });
  var cred = createUserAccount_(ROLES.ADMIN, staffId, adminLineUid, 'bootstrap');
  var login = handleAuth({ lineUid: adminLineUid });
  Logger.log('Created ' + cred.userId + ' (temp pw: ' + cred.defaultPassword + ') -> login role=' + login.role);
  return { staffId: staffId, user: cred, login: login };
}
