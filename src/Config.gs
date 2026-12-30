/**
 * Config.gs — Atom Nursery
 * ------------------------------------------------------------------
 * Single source of truth for:
 *   - Workbook names & Script Property keys
 *   - The full database SCHEMA (every sheet + its column headers)
 *   - Default SCHOOL_CONFIG values
 *
 * Column headers follow Proposal v2.1 §7 "โครงสร้าง Google Sheets
 * Database (2 Workbooks / 1 Gmail)" exactly. Two sheets are inferred
 * to reconcile the §7 list (14 + 7) with the Day-1 task count
 * (15 + 8): COMMENTS (Workbook 1, chat feature from §4) and a second
 * AUDIT_LOG (Workbook 2, PDPA access logging for the sensitive HR
 * data). These are marked INFERRED below — confirm with the school.
 * ------------------------------------------------------------------
 */

// ---- Workbook identity --------------------------------------------
var WB = {
  MAIN: 'AtomNursery_Main',
  HR:   'AtomNursery_HR'
};

// Script Property keys where the created spreadsheet IDs are stored,
// so the rest of the backend can re-open them without hardcoding IDs.
var PROP = {
  MAIN_ID: 'WB_MAIN_ID',
  HR_ID:   'WB_HR_ID'
};

// ---- Database schema ----------------------------------------------
// Key = sheet name (tab). Value = ordered list of column headers.
var SCHEMA = {};

// Workbook 1 — AtomNursery_Main (school data) — 15 sheets
SCHEMA[WB.MAIN] = {
  // 2026 expansion: + NationalID (student code, Admin-only), Nickname/Gender/Plan, Weight/Height/Photo,
  // BloodType/RH, Race/Nationality/Religion, EnrollDate, LastGrowthUpdate, and the insurance block.
  // DriveFolderUrl = the per-student Google Drive folder created on enrollment (holds that child's photos,
  // assessments and all documents). Withdraw* capture an exit from the system (parent self-service or Admin).
  STUDENTS:          ['StudentID', 'NationalID', 'Name', 'NameEN', 'Nickname', 'NicknameEN', 'Gender', 'DOB', 'Class', 'ParentID', 'Plan',
                      'Weight', 'Height', 'Photo', 'BloodType', 'RH', 'Allergy', 'Vaccine', 'MedicalHistory',
                      'Race', 'Nationality', 'Religion', 'EmergencyContact', 'Address', 'EnrollDate', 'LastGrowthUpdate',
                      'InsuranceHas', 'InsurancePolicyNo', 'InsuranceCompany', 'InsuranceExpiry', 'InsuranceCardImage',
                      /* THE POLICY THE SCHOOL BOUGHT FOR THIS CHILD (2026-09-12), taken off the
                       * insurer's own policy-detail page. Not to be confused with INSURANCE_PCHI,
                       * which is the ENROLMENT FORM the family fills in FOR an insurer. This is the
                       * finished contract: the admin types it in once and the parent reads it when
                       * they need to make a claim — which is the whole point, because a family
                       * standing at a hospital counter needs the policy number and the sum insured,
                       * and until now those lived in an email nobody could find.
                       * All optional: a blank prints '-' rather than an empty line. */
                      'InsurancePlan',      // the plan code on the policy, e.g. AIANPA2500
                      'InsuranceType',      // e.g. อุบัติเหตุส่วนบุคคล
                      'InsuredName',        // ผู้เอาประกันภัย — usually the child
                      'InsuranceOwner',     // เจ้าของกรมธรรม์ — usually a parent
                      'InsuranceStatus',    // สถานะกรมธรรม์ (มีผลบังคับ / สิ้นผลบังคับ / …)
                      'InsuranceStart',     // วันที่ของกรมธรรม์ / วันทำสัญญาประกันภัย
                      'InsuranceSum',       // จำนวนเงินเอาประกันภัย
                      'InsuranceBenefits',  // ผลประโยชน์ / สัญญาเพิ่มเติม — free text, several lines
                      'InsuranceHotline',   // the number to ring to make a claim
                      'DriveFolderUrl', 'WithdrawReason', 'WithdrawDetail', 'WithdrawDate', 'WithdrawBy',
                      /* THE LAST DAY, RECORDED IN ADVANCE (2026-09-21) — the same shape as the
                       * staff EndDate/EndReason/EndRemark, and for the same reason. Withdraw* above
                       * is an exit that happens the moment it is pressed; this one is a date the
                       * school knows months ahead (a child ages out and moves to a new school) and
                       * must be able to write down while the child is still here and still coming.
                       * studentEnded_ in the engine is what acts on it when the day passes, so
                       * nothing depends on a trigger running that morning. EndReason is one of the
                       * WithdrawReasons codes, so both exits are countable together. */
                      'EndDate', 'EndReason', 'EndRemark',
                      /* THE CERTIFICATE THAT HAS ALREADY BEEN HANDED OVER (2026-10-03).
                       * CertIssuedDate is the date PRINTED ON THE SHEET — the one the admin picks —
                       * and CertIssuedAt is when the file was actually downloaded. Only the LATEST
                       * of each is kept, by the school's own decision: issuing again replaces the
                       * record rather than adding to it, because the question these answer is "has
                       * this child got one, and what does it say", not "how many times did we try".
                       * The full history is in AUDIT_LOG, which is where a history belongs. */
                      'CertIssuedDate', 'CertIssuedAt',
                      'Status', 'CreatedDate',
                      'OTRate',    // per-student late-pickup OT rate/hour; blank = SCHOOL_CONFIG OTRatePerHour
                      // WHICH DAY OF THE MONTH THIS FAMILY PAYS ON. Families do not all get paid on
                      // the same day, so the school agrees a date per child ("ทุกวันที่ 15"). It is
                      // the bill's DueDate — which was hard-coded to the 5th for everybody, so every
                      // other family was overdue on paper from the 6th. Blank = BillingDueDay.
                      'BillingDay',
                      /* THIS PHONE CANNOT TELL US WHERE IT IS, AND NOBODY CAN FIX IT.
                       *
                       * Pick-up is fenced because it is a safety record and it starts the OT clock.
                       * That rule works — until a phone reports "±2000 m" (2026-08-29: a parent
                       * standing at the gate was told they were 620 m away, by a handset whose own
                       * stated margin of error was three kilometres wide). No setting on that phone
                       * changes it; the school has confirmed the family in person.
                       *
                       * So this is a NAMED, PER-CHILD exception the admin grants, not a slackening
                       * of the rule: 'YES' skips the check-out fence for that one child and nobody
                       * else, exactly as check-in already works for everyone. Every child without
                       * it is fenced as before. Granting and revoking are both written to the audit
                       * log, because "who opened this up, and when" is the whole point of a rule
                       * you are allowed to switch off. */
                      'GeoExempt',
                      /* THE DAYS OF THE WEEK THIS CHILD REGULARLY DOES NOT COME.
                       *
                       * A family agreed four days a week, away every Wednesday (2026-08-30). On that
                       * day the child is not absent, is not on the class list, is not checked in by
                       * anyone, and no teacher owes a report for them.
                       *
                       * Comma-separated weekday NUMBERS, Monday=1 … Friday=5 — the same numbering
                       * JavaScript's getDay() uses, so no table sits between the sheet and the
                       * comparison. Blank means the child comes every day, which is what all 34
                       * existing records mean without being touched: storing the days they DO come
                       * would have needed every record filled in first, and any one that was missed
                       * would have turned a child into someone who never comes.
                       *
                       * Only 1–5 are honoured. The weekend is already closed for everyone, and a
                       * setting that looks like it does something and cannot is worse than none.
                       * Tuition is unaffected — the school charges the full monthly rate. */
                      'OffDays',
                      /* ─── DECLARED 2026-10-09, AND ELEVEN OF THESE DECIDE WHAT A FAMILY PAYS ───
                       *
                       * Every one of these has been on the live sheet for months, created by
                       * handleSaveStudent / handleSetStudentPause calling ensureColumns_ and declared
                       * nowhere. On a spreadsheet that works. For the migration it is the worst kind
                       * of gap: a column nobody declares is a column nobody moves, and `select`
                       * answers undefined — so the engine reads '' and bills the FULL plan price with
                       * nothing thrown and nothing logged.
                       *
                       *   StartTime / EndTime   this child's own day. EndTime is where the OT clock
                       *                         starts (otFor) — lose it and every family is charged
                       *                         from the plan's end instead of their own.
                       *   OTGraceUntil          OT is free until this time even so (otThreshold).
                       *   RateNote              why this family's figures differ, in words.
                       *   DiscountAmount        the monthly discount…
                       *   DiscountUnit          …and whether it is baht or a PERCENT. Lose the unit
                       *                         and '10' stops being 10% and becomes ฿10.
                       *   ProrateMode           how the FIRST month is charged when a child starts
                       *   ProrateAmount         mid-month: FULL | NONE | DAILY | CUSTOM (+ amount).
                       *   PauseFrom/To/Reason   ลาชั่วคราว — while paused a child is not billed, not
                       *                         marked absent and not on any list. Lose these and a
                       *                         paused child is billed and marked absent every day.
                       */
                      'StartTime', 'EndTime', 'OTGraceUntil', 'RateNote',
                      'DiscountAmount', 'DiscountUnit', 'ProrateMode', 'ProrateAmount',
                      'PauseFrom', 'PauseTo', 'PauseReason',
                      /* 🛡️ THE FAMILY'S OWN INSURANCE (2026-11-25) — not the school's policy above.
                       * One JSON cell: { has:'YES'|'NO', list:[{company, policyNo, coverage, expiry,
                       * hotline}], at, by } — written only through atomPrivateInsClean_ (Engine.gs). */
                      'PrivateInsurance'],
  CLASSES:           ['ClassID', 'ClassName', 'TeacherID', 'AgeRange', 'Capacity'],
  // Photo / RegisterPhotoUrl = the MANDATORY live-capture photo taken at registration ("New Register Photo"
  // Drive folder), used as an identity/security check when signing in.
  // Nickname/NicknameEN/Title appended after go-live (ensureColumns_ adds them on the first save).
  // Title = คำนำหน้า (นาย/นาง/นางสาว) — indicates gender; defaults from Relationship (บิดา→นาย, มารดา→นางสาว).
  // LinePictureUrl (appended at END) = the parent's CURRENT LINE profile picture, refreshed on each
  // login (handleAuth). It is the display fallback; an uploaded `Photo` always wins.
  /* Email / GoogleSub — the SECOND way in, added 09/09/26 after a parent on iOS could not complete
   * the LINE hand-off for two days. LineUID stays the identity spine: signing in with Google only
   * RESOLVES to the same LineUID and mints the same session, so nothing downstream changes.
   *   · Email is what a person can be asked for and an admin can type.
   *   · GoogleSub is Google's permanent account id, captured the first time they sign in. Matching on
   *     it (not on the email) is what survives a parent changing their email address later.
   * Both are optional; a family that never gives an email keeps working exactly as before. */
  PARENTS:           ['ParentID', 'NationalID', 'Name', 'NameEN', 'Relationship', 'Phone', 'Occupation', 'Workplace', 'OfficePhone', 'LineUID', 'StudentID', 'Address', 'Photo', 'RegisterPhotoUrl', 'Nickname', 'NicknameEN', 'Title', 'LinePictureUrl', 'Email', 'GoogleSub'],
  // Pickup persons authorized other than parents (PDPA application form §3)
  PICKUP_PERSONS:    ['StudentID', 'Name', 'Phone', 'Relation'],
  // user <-> student data-access links (data isolation; supports father linking after mother registered)
  USER_LINKS:        ['UserUID', 'StudentID', 'VerifiedBy', 'Date'],
  // Remark + ByStaffID: set when a TEACHER checks a student in/out on behalf of an unregistered
  // pickup person (remark is mandatory). Appended at the END — never insert mid-schema.
  /* Time vs ByAt, and they are NOT the same clock — asked for 2026-09-21.
   *   Time  = when the CHILD arrived or went home. A teacher recording on behalf types the real one,
   *           which is what OT is charged from.
   *   ByAt  = when the ADULT pressed save. Blank when a parent tapped it themselves (the two are the
   *           same moment), filled whenever a staff member recorded or corrected it.
   * The gap between them is the whole point: "รับกลับ 12:57" entered at 17:30 is a correction made
   * five hours later, and an Admin checking an OT charge needs to see that rather than infer it.
   * Appended at END; blank on every row written before today, which reads correctly as "unknown". */
  CHECKIN_STUDENT:   ['Date', 'Time', 'StudentID', 'ParentID', 'Type', 'GPS_Lat', 'GPS_Lng', 'Status', 'Remark', 'ByStaffID', 'ByAt'],
  // Daily OT (overtime) charges — created on late pickup, settled via the OT (KTB) QR
  // PaymentMethod = transfer | cash; TransactionDate = when the parent notified payment; PaidDate set on Admin confirm.
  /* FullAmount…CancelNote: created at runtime by src/OT.gs (OT_DISCOUNT_COLS_ / OT_CANCEL_COLS_) and
   * undeclared until 2026-10-13. They are every OT discount the school has given — the amount before
   * it, who gave it, why and when — and the reason every cancelled charge was cancelled. Phase 2.3
   * found them by running a suite whose fixture used them: they had no column in Postgres, so the
   * migration would have dropped all seven without a word. The ledger that exists to catch exactly
   * this could not see them because they are passed as a variable rather than a literal array;
   * tools/test_schema_runtime_cols.js now resolves both. */
  OT_DAILY:          ['OTID', 'Date', 'StudentID', 'PickupTime', 'PlanEnd', 'LateMinutes', 'Hours', 'Amount', 'Status', 'SlipRef', 'SlipAmount', 'PaymentMethod', 'TransactionDate', 'PaidDate',
                      'FullAmount', 'Discount', 'DiscountReason', 'DiscountBy', 'DiscountAt', 'CancelledBy', 'CancelNote'],
  // Growth measurement history feeding the development line charts
  // RecordedBy/RecordedAt appended at END: who put this measurement in, so the teacher who took it
  // can correct their own without being able to touch anybody else's. Rows written before this
  // exists have neither — see growthCanEdit_ for what that means (only a head teacher or an admin).
  GROWTH_RECORDS:    ['Date', 'StudentID', 'AgeMonth', 'Weight', 'Height', 'RecordedBy', 'RecordedAt'],
  // Holiday database (editable per year) merged into the shared calendar
  // StartTime/EndTime appended at END: a holiday can be HALF a day ("19/08 08:00–12:30"). Both blank
  // = the whole day, which is how every holiday entered before these existed behaved.
  HOLIDAYS:          ['Date', 'NameTH', 'NameEN', 'Recurring', 'StartTime', 'EndTime'],
  // HealthDetail..UpdatedAt were appended after go-live — new columns only ever go at the END.
  // Status = DRAFT (teacher keeps editing, parent not notified) | SUBMITTED (sent to the parent, locked).
  // A blank Status is a legacy row from before the draft flow: treat it as SUBMITTED.
  // SubmittedAt = when it was sent; UpdatedAt = last save of either kind.
  // Milk = quantity (number); MilkUnit = box|oz. ParentComment = the parent's comment on the report.
  /* Photo1..3: up to three optional pictures of the day's activity or of what the child made,
   * attached to the highlight (asked 2026-09-05). Named Photo1/2/3 deliberately — Db.gs already
   * offloads exactly those keys to Drive (IMAGE_COLS_), and a base64 photo does not fit a cell. */
  DAILY_JOURNAL:     ['Date', 'StudentID', 'TeacherID', 'Mood', 'Health', 'Milk', 'Meals', 'Sleep', 'Toilet', 'Activity', 'Skills', 'Highlight', 'HealthDetail', 'MilkTotal', 'Water', 'Theme', 'SubmittedAt', 'Status', 'UpdatedAt', 'MilkUnit', 'ParentComment',
                      /* ↩️ THE TEACHER'S ANSWER to that comment (declared 2026-10-09). It has existed
                       * on the live sheet since the reply box was built, by ensureColumns_ alone —
                       * written by handleSaveTeacherReply, read by the parent's journal screen, and
                       * declared nowhere. The migration had no column to put it in. */
                      'TeacherReply', 'MealItems', 'MilkTimes', 'Photo1', 'Photo2', 'Photo3'],
  // Date is the DAY; Timestamp is the moment it was recorded and TeacherName is who recorded it, so a
  // result can be read back months later without looking a staff id up by hand. AdminComment is the
  // admin's note on ONE item (with who wrote it and when) — a second opinion beside the teacher's
  // result, never replacing it.
  DSPM_ASSESSMENT:   ['AssessmentID', 'StudentID', 'AgeMonth', 'ItemNo', 'Skill', 'Result', 'Date', 'TeacherID',
                      'TeacherName', 'Timestamp', 'AdminComment', 'CommentBy', 'CommentAt'],
  // PaymentMethod = transfer | cash; TransactionDate = when payment was notified; PaidDate = Admin-confirmed payment date (retro-auditable).
  /* BillRun appended at END (2026-09-30): which BULK run created this row, so "ย้อนกลับการออกบิล
   * ล่าสุด" can name exactly the rows it made and nothing else. A bill issued by hand has none, and
   * is therefore never in reach of an undo. Blank on every row written before this existed, which
   * is correct — there is no run to go back to. */
  BILLING:           ['BillingID', 'StudentID', 'Month', 'Amount', 'OTRollover', 'DueDate', 'PaidDate', 'Status', 'SlipAmount', 'VerifiedStatus', 'QRRef', 'PaymentMethod', 'TransactionDate', 'BillRun', 'IssuedDate', 'ReceiptDate'],
  // Priority (appended at END): higher = more important; popups sort by it (important first) then date.
  // StartTime/EndTime appended at END (blank = the whole of that day, which is how every
  // announcement written before they existed behaved).
  ANNOUNCEMENTS:     ['AnnID', 'Title', 'TitleEN', 'Content', 'ContentEN', 'Image', 'Date', 'Type', 'TargetGroup', 'Popup', 'StartDate', 'EndDate', 'Priority', 'StartTime', 'EndTime'],
  // Per-student extra charges merged into the monthly bill
  STUDENT_CHARGES:   ['ChargeID', 'StudentID', 'Month', 'Label', 'Amount', 'Status'],
  /* ☀️ A PERIOD A CHILD IS WITH THE SCHOOL, BESIDES THEIR MAIN ENROLMENT (2026-10-12).
   *
   * Asked for the children who have already GRADUATED and come back for the summer holiday —
   * "ให้ใช้ระบบได้ปกติแค่ในช่วงเวลานั้นๆ แล้วกำหนดวัน เช่น 30 หรือ 60 วัน".
   *
   * 🔴 WHY A SHEET AND NOT TWO COLUMNS ON STUDENTS. It happens EVERY YEAR. Two columns hold one
   * window, so next summer overwrites this one and the school can no longer answer "did this child
   * come last year" — and a row per period also keeps the graduation itself intact, which clearing
   * EndDate (the only thing possible before today) destroyed along with EndReason and EndRemark.
   *
   * The child keeps ONE record: same StudentID, same parents, same growth chart, same journal
   * history. The alternative — a second enrolment under a new id — splits all of that in two, and
   * this school has already lived through 13 duplicated children once.
   *
   * From/To are inclusive of From and EXCLUSIVE of To, the same rule PauseTo follows: `To` is the
   * day after the last day, so the last day is a full school day and check-in works on it.
   *
   * Price is the school's NORMAL monthly rate (ผอ., 2026-10-12) — there is deliberately no amount
   * or billing-mode column here. A summer child rides the ordinary monthly bill run; a part-month
   * is handled by the existing STUDENTS.ProrateMode='MANUAL' the admin already uses for a child
   * starting mid-month. One billing path, not two. */
  STUDENT_TERMS:     ['TermID', 'StudentID', 'Kind', 'From', 'To', 'Class', 'Status',
                      'Note', 'CreatedBy', 'CreatedAt', 'UpdatedBy', 'UpdatedAt'],
  // Advance tuition payments (with discount) + the months they cover
  PREPAYMENTS:       ['PrepayID', 'StudentID', 'Months', 'Discount', 'Gross', 'Amount', 'Covered', 'Status', 'SlipUrl', 'SlipAmount', 'VerifiedStatus', 'Date', 'PaymentMethod', 'TransactionDate', 'PaidDate'],
  // Absence tracking (leave/no-show) + teacher follow-up
  ABSENCE_LOG:       ['StudentID', 'Date', 'Type', 'Reason'],
  ABSENCE_FOLLOWUP:  ['StudentID', 'Note', 'Status', 'Date'],
  /* The TRAIL beside that state row. ABSENCE_FOLLOWUP keeps one row per child and overwrites it, so
   * it can say where a child stands and never who has already tried — a second teacher then rings a
   * family the first one spoke to yesterday, and the school cannot show what was done. One row per
   * follow-up here, append-only. 'Photo' is the column name on purpose: IMAGE_COLS_ in Db.gs offloads
   * a base64 ใบรับรองแพทย์ to Drive, which the 50,000-char cell limit would otherwise refuse. */
  ABSENCE_FOLLOWUP_LOG: ['LogID', 'StudentID', 'Date', 'Time', 'ByStaffID', 'ByName', 'Status', 'Note', 'Photo'],
  /* Children expected on a day the school is otherwise CLOSED — the ones coming in alongside a
   * teacher's OT วันหยุด. One row per (Date, StudentID). It is an ALLOWLIST, not a plan: a child who
   * is not on it cannot be checked in that day, because "who is coming" is the only thing that makes
   * a closed day safe to open. A teacher can add a name on the spot. */
  /* 💵 ค่าดูแลวันหยุด (2026-11-13). Fee = what the school charges THIS child for THIS day; FeeStatus
   * 'SET' (priced — Fee 0 means free) | 'PENDING' (a teacher added the child on the spot, the admin has
   * not priced it yet) | '' (rows from before billing existed — never billed, never nagged about);
   * ChargeID = the STUDENT_CHARGES row the price became. See holidayAttendSet in Engine.gs. */
  HOLIDAY_ATTEND:    ['Date', 'StudentID', 'AddedBy', 'AddedAt', 'Fee', 'FeeStatus', 'ChargeID'],
  // Per-student vaccine records (standard schedule 1mo–6yr)
  VACCINE_RECORDS:   ['StudentID', 'VaccineKey', 'VaccineName', 'DoseDate', 'Note'],
  // Method: 'transfer' (a slip) or 'cash' (recorded at the desk by an Admin, no image)
  // TransDate/TransTime = when the money actually moved (read off the slip by SlipOK); SubmittedDate
  // = when the file was attached. Method: 'transfer' (a slip) or 'cash' (recorded by an Admin).
  PAYMENT_SLIPS:     ['SlipID', 'RefKind', 'RefID', 'StudentID', 'Amount', 'Url', 'FileId', 'Verified', 'TransRef', 'Receiver', 'SubmittedDate', 'Status', 'SlipGroup', 'TransDate', 'TransTime', 'Sender', 'Method', 'SendBank', 'StatedDate', 'StatedTime', 'FileHash', 'SlipAmount'],
  /* One row per DAY, always — a leave that spans 21-23 is three rows, not one row with a range.
   * Every reader (register, calendar, absence follow-up, monthly report) asks "is this child on
   * leave on THIS date", so a span would have to be taught to all of them and any one that was
   * missed would keep marking a child absent. DateTo and GroupID carry the SPAN THEY CAME FROM:
   * DateTo so a screen can print "21-23 ก.ย." without regrouping, GroupID so cancelling the trip
   * cancels the trip rather than one day of it. Both appended at END; blank on every row filed
   * before 2026-09-21, which reads correctly as a one-day leave. */
  /* Type / FiledBy declared 2026-10-09, having lived in Parent.gs's ensureColumns_ since they were
   * built. Both hold four years of real answers on the live sheet:
   *   Type     = ลาป่วย / ลากิจ / ขาด — the whole difference between a leave and a no-show, which the
   *              absence follow-up and the monthly report both read.
   *   FiledBy  = the staff id when the OFFICE filed it for the family (the น้องโมน่า case), blank
   *              when a parent filed it themselves. Who recorded an absence is not a detail.
   * Declaring them does nothing to the live sheet — the columns are already there. It gives the
   * migration somewhere to put them, which is the point: an undeclared column is dropped in SILENCE. */
  LEAVE_REQUEST_STD: ['LeaveID', 'StudentID', 'Date', 'Reason', 'Status', 'TeacherNotified', 'Type', 'FiledBy', 'DateTo', 'GroupID'],
  // Withdrawal / cancel-enrolment requests — parent self-service OR Admin direct. Reason is one of the
  // standard codes (graduated / moved / transferred / other) + free-text detail; Admin processes -> removes the student.
  WITHDRAWALS:       ['WithdrawID', 'StudentID', 'RequestedBy', 'RequesterRole', 'Reason', 'Detail', 'EffectiveDate', 'Status', 'ProcessedBy', 'ProcessedDate', 'CreatedDate'],
  // Email/GoogleSub here too — handleAuth resolves USERS FIRST, so an Admin-provisioned account that
  // is not on the staff roster (the school's own owner/admin) exists only here. Leaving this sheet
  // out of the Google lookup meant that person could link an account and then never be found by it.
  USERS:             ['UserID', 'LineUID', 'Role', 'LinkedID', 'PasswordHash', 'CreatedDate', 'Status', 'Email', 'GoogleSub'],
  // Columns 1-9 match dspm_ocr/DSPM_CRITERIA_draft.csv for direct paste after proofreading.
  // AgeLabelTH = Thai age label from the manual; Track = Teacher (pp.79-81) | HealthPersonnel (pp.82-83)
  DSPM_CRITERIA:     ['AgeFrom', 'AgeTo', 'AgeLabelTH', 'ItemNo', 'Skill', 'Description', 'DescriptionEN', 'Method', 'PassCriteria', 'Track'],
  SCHOOL_CONFIG:     ['Key', 'Value'],
  AUDIT_LOG:         ['Timestamp', 'UserID', 'Action', 'TableName', 'RecordID'],
  /* ── SHEETS THAT LIVED OUTSIDE THIS LIST (declared 2026-11-04, week 2) ────────────────────────
   * Each was created by its own code — insertSheet + appendRow in Notify.gs, PERF_HEADERS in Perf.gs,
   * COLLECTION_HEADERS_ in GasEngine.gs — and so had no table in Postgres: the admin bell, the LINE
   * recipient list, temporary class cover, the food menu and list, the surveys and the speed log would
   * all have been left behind on migration day (tools/run_dbpg_parity.js). The columns are copied from
   * those definitions EXACTLY and in the same order, so a live sheet that already exists gains nothing;
   * tools/test_schema_declared.js fails if the two ever differ. */
  ADMIN_INBOX:       ['InboxID', 'Date', 'Category', 'Text', 'Read', 'Ref', 'StaffID', 'StudentID'],
  LINE_RECIPIENTS:   ['Name', 'LineUID', 'Topics', 'Active', 'Note'],
  PERF_LOG:          ['Ts', 'Sid', 'Role', 'Type', 'Action', 'Ms', 'Ok', 'Code', 'Batch', 'Screen', 'Dev', 'Net', 'Pwa', 'Ver', 'Os'],
  CLASS_COVER:       ['CoverID', 'StaffID', 'ClassName', 'From', 'To', 'Reason', 'AddedBy', 'AddedAt'],
  FOOD_MENU:         ['MenuID', 'Class', 'Date', 'Breakfast', 'SnackAM', 'Lunch', 'Dinner', 'SnackPM', 'Note', 'UpdatedBy', 'UpdatedAt'],
  FOOD_ITEMS:        ['ItemID', 'NameTH', 'NameEN', 'Category', 'Active', 'CreatedBy', 'CreatedAt', 'Photo'],
  SURVEYS:           ['SurveyID', 'Title', 'Description', 'Type', 'Options', 'Questions', 'Scope', 'Target',
                      'StartDate', 'EndDate', 'Status', 'Anonymous', 'CreatedBy', 'CreatedAt'],
  SURVEY_RESPONSES:  ['ResponseID', 'SurveyID', 'StudentID', 'ParentID', 'Rating', 'Choice', 'Comment', 'Answers', 'SubmittedAt'],
  /* 📝 ใบสมัครออนไลน์ (2026-11-09 · docs/APPLICATION_FORM_PLAN.md). An APPLICATION IS NOT A STUDENT:
   * nothing here is read by the roster, the register or billing. Approval builds the child through
   * addStudentByAdmin and writes its id back into StudentID. Data = every answer on the school's paper
   * form that has no column of its own (habits, meals, the other parent, …) as JSON. Image = the
   * optional finger signature; Photo = the child's photo — both names IMAGE_COLS_ sends to Drive. */
  APPLICATIONS:      ['AppID', 'Status', 'ParentID', 'UserUID', 'ChildName', 'ChildNameEN', 'Nickname', 'NicknameEN', 'Gender', 'DOB',
                      'IdType', 'NationalID', 'Passport', 'Photo', 'Data', 'SubmittedAt', 'UpdatedAt', 'VisitAt', 'VisitNote',
                      'DecidedBy', 'DecidedAt', 'ParentMessage', 'InternalNote', 'StudentID', 'ClassName', 'StartDate', 'Plan',
                      'Lang', 'ConsentVersion', 'SignName', 'Image', 'ClientRef',
                      // 📎 ระยะ 2 (appended — never inserted): the admin's "papers complete / pending" tick
                      'DocsStatus', 'DocsCheckedBy', 'DocsCheckedAt'],
  /* 📎 ระยะ 2 — the files attached to an application. FileID is a PRIVATE Drive file (src/Apply.gs: no
   * sharing, read only through the server for the owning family or the admin). Status DELETED keeps the
   * trail of what was held and when it went (parent / admin / retention-90d). DocType 'signature' is the
   * finger signature and is never purged — it is part of the consent record. */
  APPLICATION_DOCS:  ['DocID', 'AppID', 'StudentID', 'DocType', 'FileID', 'FileName', 'Mime', 'Size', 'UploadedBy', 'UploadedByID',
                      'UploadedAt', 'Status', 'DeletedAt', 'DeleteReason'],
  /* One row per consent item per application — THE LOG THAT IS THE SIGNATURE (ผอ. 2026-11-09). Version names
   * the exact words agreed to (a hash of the text, applyInfo_ in the engine); UserUID is the LINE account
   * that pressed the button; At is the server's clock. Item: truth · pdpa · health · daily · photoJournal · photoPublic. */
  CONSENTS:          ['ConsentID', 'AppID', 'StudentID', 'ParentID', 'UserUID', 'Item', 'Value', 'Version', 'SignName', 'At', 'Source'],
  BACKUP_LOG:        ['BackupDate', 'WorkbookName', 'DriveFileID', 'Status'],
  // INFERRED — parent <-> school chat (§4 "Comments — สื่อสารกับโรงเรียน")
  COMMENTS:          ['CommentID', 'StudentID', 'ParentID', 'SenderRole', 'Message', 'Timestamp', 'ReadStatus',
                     // who sent it, named by the server from the sender's own record (addComment, 2026-11-05) —
                     // appended, so every existing column keeps its place; ensureCollectionSheet_ adds it to the live sheet
                     'SenderName'],
  // Activity log — full who-did-what trail across the app (broader than AUDIT_LOG, which is PDPA data-access only).
  // Every create/update/payment/withdrawal/login-sensitive action appends a row here for retrospective review.
  ACTIVITY_LOG:      ['LogID', 'Timestamp', 'UserRole', 'UserID', 'UserName', 'Action', 'Target', 'Detail'],
  // Individual injury report (แบบบันทึกการบาดเจ็บรายบุคคล) filed by a teacher/leader. InjuryTypes = JSON array of the
  // 17 standard type codes; Place = code + PlaceOther free text; Witness = yes|no|unsure. Surfaces in the Daily Report + notifies Admin.
  INJURY_REPORTS:    ['InjuryID', 'Date', 'Time', 'CenterName', 'AffiliationType', 'AffiliationOther', 'District',
                      'RecorderName', 'StudentID', 'ChildName', 'Sex', 'AgeYears', 'AgeMonths', 'EduStatus', 'EduGrade',
                      'Narrative', 'CauseObject', 'Witness', 'Place', 'PlaceOther', 'InjuryTypes', 'TeacherID', 'CreatedDate',
                      /* WHEN IT WAS FILED, to the minute — a different question from when it HAPPENED.
                       * Date/Time are the incident, typed by the teacher; CreatedDate was the filing
                       * DATE only. So an admin reading "02 ก.ย. 16:10" on a report that arrived at
                       * 13:13 today had no way to tell whether the teacher was catching up on
                       * yesterday or had mistyped (asked 2026-09-03). */
                      'CreatedAt',
                      // whether the parents were told at the time. The engine has always SENT this and the
                      // report screen has always DISPLAYED it, but the column was missing — so every
                      // emergency read back as "ยังไม่แจ้ง" even when the family had been messaged.
                      'NotifyParent',
                      // two-step approval (teacher → หัวหน้าครู → แอดมิน), mirroring a leave request.
                      // Status: PENDING_LEADER | PENDING_ADMIN | APPROVED | REJECTED
                      'Status', 'LeaderBy', 'LeaderAt', 'AdminBy', 'AdminAt', 'RejectReason', 'UpdatedBy', 'UpdatedAt',
                      /* WHO sent it back, WHEN, and when the corrected version came back. RejectReason
                       * alone said why but never by whom — and a report sent back used to stop dead
                       * there (asked 2026-09-04: "ตีกลับแล้วรอขั้นตอนไหน"). Correcting it now returns it
                       * to step 1, and ResubmittedAt is what distinguishes "waiting, first time" from
                       * "waiting again, after a correction" on the queue the head teacher reads. */
                      'RejectBy', 'RejectAt', 'ResubmittedAt',
                      // ShareJournal YES = the report is ALSO attached to the สมุดรายวัน of that day so parents
                      // read it there. Blank = kept in the system for the school and the authority only.
                      // Photo1..3 = pictures of the injury. Written as data URLs; Db.gs offloads them to Drive
                      // (IMAGE_COLS_) because the base64 of a photo blows past the 50,000-char cell limit.
                      'ShareJournal', 'Photo1', 'Photo2', 'Photo3',
                      // page 2 of the official form. Wounds = a JSON array of pos + char (up to 8; char is
                      // 1-14 of ลักษณะการบาดเจ็บ); Treatment* = การช่วยเหลือการบาดเจ็บ.
                      'Wounds', 'TreatmentType', 'TreatmentPlaces', 'TreatmentPlaceOther', 'TreatmentBy'],
  // PCHI (Pacific Cross) insurance member form — columns mirror the official xlsx "Input Data" sheet.
  // ONE record per student (unique by StudentID / NationalID). Parent fills once; Admin reviews/edits. Insurance data
  // is written ONLY to this sheet. (Deploy: this sheet IS the Google Sheet generated from the supplied form file.)
  INSURANCE_PCHI:    ['InsuranceID', 'StudentID', 'Type', 'Title', 'InsuredName', 'InsuredMiddleName', 'InsuredLastName',
                      'Gender', 'NationalID', 'Passport', 'DOB', 'MemberStatus', 'MaritalStatus', 'Occupation',
                      'EffectiveDate', 'Plan', 'Mobile', 'Email', 'BankAccountName', 'BankAccountNumber', 'EmployeeID',
                      'BeneficiaryName', 'BeneficiaryLastName', 'BeneficiaryRelationship', 'Remarks',
                      'CompanyName', 'PolicyNo', 'FilledBy', 'FilledByRole', 'FilledDate', 'UpdatedBy', 'UpdatedDate']
};

// Workbook 2 — AtomNursery_HR (confidential HR data) — 8 sheets
SCHEMA[WB.HR] = {
  // Department/PositionLevel/ReportsTo drive the org hierarchy & leave routing (chat spec)
  // Classes = extra classrooms this staff covers beyond their homeroom (comma-separated ClassNames, or
  // '*' = all). Admin/Leader cover all by default. Appended at END like NicknameEN.
  STAFF:         ['StaffID', 'NationalID', 'Name', 'NameEN', 'Nickname', 'DOB', 'Position', 'Role', 'Department', 'PositionLevel', 'StaffGroup', 'ReportsTo', 'Phone', 'LineUID', 'StartDate', 'BaseSalary', 'RequireCheckin', 'PasswordHash', 'MustChangePassword', 'Photo', 'Status', 'NicknameEN', 'Classes', 'BankName', 'BankAccount', 'ContributionOpening', 'ContributionAccum', 'ContributionLocked', 'CanClassOrg', 'CanFoodMenu',
                  // Leaving: the record is KEPT (payroll history, past attendance and leave all refer
                  // to it) — Status goes INACTIVE and these say when and why, so the person can be
                  // brought back later without re-entering anything.
                  'EndDate', 'EndReason', 'EndRemark',
                  // second way in — see the note on PARENTS. Staff are resolved BEFORE parents on
                  // sign-in, so one person who is both a teacher and a parent lands on their staff
                  // record either way, exactly as they already do with LineUID.
                  'Email', 'GoogleSub',
                  // Temporary leave (ลาชั่วคราว) — employed, still on the roster, not here. Kept in
                  // its own columns rather than in Status, which already means 'no longer employed'.
                  // PauseSalaryMode: ''=paid as normal | NONE | HALF | CUSTOM (with PauseSalaryAmount).
                  'PauseFrom', 'PauseTo', 'PauseReason', 'PauseRemark', 'PauseSalaryMode', 'PauseSalaryAmount',
                  /* Education (2026-09-12). The school keeps a รายชื่อคุณครู sheet with these on it and
                   * was maintaining it by hand; they are now on the record and exported from it.
                   * All three are OPTIONAL — a blank reads '-' on screen and in the export, never a
                   * guess. Education is a fixed list so the export can be grouped; EduMajor is free
                   * text because a สาขา is whatever the certificate says. */
                  'Education', 'EduMajor', 'EduGradDate',
                  /* THIS PERSON'S LEAVE ENTITLEMENT (2026-09-14), as JSON keyed by the same Thai
                   * type names SCHOOL_CONFIG.LeaveQuota uses — {"ลาพักร้อน":8}. It is a set of
                   * OVERRIDES, not a replacement: only the types named here differ from the school's
                   * table, so raising the school's sick-leave later still reaches everybody.
                   * Entitlement follows length of service, which is why it cannot live in one
                   * school-wide number. Blank = this person is on the school's numbers. */
                  'LeaveQuota',
                  /* TEMPORARY LEAVE — declared here from v393, having lived only inside
                   * handleSetStaffPause's ensureColumns_ until now. That worked, but it meant the
                   * columns existed only once somebody had been paused: a fresh workbook had no
                   * PauseFrom at all, so anything reading it got undefined and quietly answered
                   * "not on leave". Sitting beside EndDate/EndReason/EndRemark, which is the same
                   * kind of fact about the same person and has always been declared.
                   * PauseTo is the day they COME BACK — see staffPaused_ in webapp/engine.js. */
                  'PauseFrom', 'PauseTo', 'PauseReason', 'PauseRemark',
                  // what they are paid while away: '' = as normal | NONE | HALF | CUSTOM (+ amount)
                  'PauseSalaryMode', 'PauseSalaryAmount',
                  /* "WORKS HERE, THE SCHOOL DOES NOT PAY THEM" (declared 2026-10-09; written by
                   * handleSaveStaff's ensureColumns_ since 2026-09-29). YES keeps the person on the
                   * roster and out of payroll and out of the annual review — the housekeeper paid
                   * privately by the ผอ. Lose the column and that person reappears as an unpaid
                   * employee in รายจ่ายรวม, which is a figure the school shows people. */
                  'NoPayroll',
                  /* THIS PERSON'S OWN WEEK (2026-12-11, docs/STAFF_SCHEDULE_SPEC.md). WorkDays = the
                   * weekdays they work, "1,2,3,4" (0=Sun … 6=Sat); blank = the school's Mon–Fri and
                   * their group's hours, exactly as before. WorkStartTime/WorkEndTime = their own
                   * hours (blank = the group's). WorkStartDate = the day it takes effect — days
                   * before it keep the old rule, so last month's lateness is never re-decided.
                   * WorkSkipBigCleaning YES = not expected on Big Cleaning Saturdays.
                   * See atomWorkday_ in webapp/engine.js. */
                  'WorkDays', 'WorkStartTime', 'WorkEndTime', 'WorkStartDate', 'WorkSkipBigCleaning',
                  /* OT for THIS PERSON. EnableOT: blank/YES = on, NO = no OT of any kind (evening,
                   * holiday, or the admin's manual entry). OTRate: their baht/hour; blank = the
                   * school's StaffOTHourlyRate. See atomOtEnabled_/atomOwnOtRate_. */
                  'EnableOT', 'OTRate'],
  // Staff groups with their own (editable) work hours — Admin-managed
  STAFF_GROUPS:  ['GroupName', 'GroupNameEN', 'CheckInTime', 'CheckOutTime'],
  // Per-staff payroll config (Admin-editable). Widened to carry every field the engine's computePayroll uses
  // so it round-trips through the sheet: pay type/daily rate, SS flag, child threshold & multiplier, diligence amounts.
  /* EnableChildRate — ครูคนนี้ได้ "เรทจำนวนเด็ก" หรือไม่ (ผอ. 2026-10-29) · ต่อท้ายคอลัมน์เดิม
   * ว่าง/ไม่ใช่ 'true' = ไม่ได้ ซึ่งคือค่าตั้งต้นของทุกแถวที่มีอยู่แล้ว จึงไม่ต้องย้อนไปเติมข้อมูลเก่า */
  PAYROLL_CONFIG:['StaffID', 'PayType', 'DailyRate', 'BaseSalary', 'SocialSecurityDeduct', 'ChildThreshold', 'ChildMultiplier', 'DiligenceAttendanceAmount', 'DiligenceFacebookAmount', 'TaxDeduct', 'Contribution', 'EnableChildRate'],
  // InManual/OutManual = 'YES' when the time was set via an approved manual-attendance request (ขอลงเวลา);
  // the app renders a manual time in blue/bold to distinguish it from a normal GPS clock-in. Appended at END.
  /* EditedBy/EditedAt/EditNote — an admin correcting a clock time writes straight into this row
   * (handleEditStaffAttendance), so unlike the two-step request there is no ATTENDANCE_REQUEST row
   * carrying the signatures. The trail lives here or it does not exist, and these two columns
   * decide เบี้ยขยัน and OT. */
  CHECKIN_STAFF: ['Date', 'StaffID', 'CheckIn', 'CheckOut', 'LateMinutes', 'OTHours', 'Status', 'InManual', 'OutManual',
                  'EditedBy', 'EditedAt', 'EditNote'],
  // 2-step approval: Leader (step 1) -> Admin (step 2); cross-dept flagged. (chat spec)
  LEAVE_REQUEST: ['LeaveID', 'StaffID', 'Department', 'Type', 'StartDate', 'EndDate', 'Days', 'Reason', 'Status',
                  'Step1ApproverID', 'Step1ApproverName', 'Step1Status', 'Step1Date', 'Step1CrossDept',
                  'Step2ApproverID', 'Step2ApproverName', 'Step2Status', 'Step2Date', 'CreatedDate', 'Attachment',
                  // HalfDay: '' (full day) | 'AM' (ครึ่งวันเช้า) | 'PM' (ครึ่งวันบ่าย). A half day
                  // deducts 0.5 from the entitlement, so 30 days of sick leave becomes 29.5.
                  'HalfDay'],
  // Student leave/absence filed by a teacher — shown in the linked parents' calendar only.
  // (LEAVE_REQUEST_STD already exists; Type added for sick/absence distinction — appended at END.)
  // Staff evening OT with a 2-step approval lifecycle (teacher → Leader → Admin). Status =
  // PENDING_LEADER | PENDING_ADMIN | APPROVED | REJECTED; only APPROVED counts in payroll.
  // Hours are FULL hours (≥50 min in the last hour rounds up, else drops). Minutes..Note appended at END.
  // Kind = '' | 'DAILY' (the evening late-checkout flow) | 'HOLIDAY' (OT วันหยุด: Admin records a
  // lump sum for a staff member who came in on a day off — no hours, an amount and a reason).
  OT_RECORDS:    ['OTRecordID', 'StaffID', 'Date', 'Hours', 'Rate', 'Amount', 'ApprovedBy',
                  'Status', 'Minutes', 'PlanOut', 'ActualOut', 'Month', 'Step1By', 'Step1Status', 'Step2By', 'Step2Status', 'Note', 'Kind'],
  // Full salary-slip breakdown (chat spec): income components + deductions + net to SCB
  PAYROLL:       ['PayrollID', 'StaffID', 'Month', 'BaseSalary',
                  'DiligenceAttendance', 'DiligenceFacebook', 'DiligenceTotal',
                  'ExtraChildCount', 'ExtraChildAmount', 'TrainingCertCount', 'TrainingCertAmount',
                  // OTHoliday (OT วันหยุด) is its OWN line — never folded into OTEvening, or the slip
                  // says "evening overtime" for a Sunday the teacher came in for, and otCarryOver_
                  // (which compares approved-vs-paid on OTEvening) carries it forward for ever.
                  'OTEvening', 'OTHoliday', 'HolidayBonus', 'OtherIncome', 'GrossIncome',
                  'SocialSecurity', 'Contribution', 'OtherDeductions', 'TotalDeductions',
                  'NetPay', 'BankAccount', 'SlipSent', 'GeneratedDate', 'GeneratedBy',
                  // added later — these were being written and silently dropped for want of a column
                  'PayType', 'DailyRate', 'DaysWorked', 'ChildMultiplier', 'Adjustments', 'AdjustmentsTotal',
                  'BankName', 'LeaveDays', 'LeaveLimit', 'LeaveExceeds', 'ContributionAccum', 'Position', 'StaffName', 'SlipUrl', 'PaidDate', 'PaidBy',
                  /* THE WORKING BEHIND เรทจำนวนเด็ก (declared 2026-10-14). ExtraChildCount alone
                   * cannot answer "4 children out of how many, counted from which one?" — and that
                   * is the question a teacher asks a year later when she compares two slips. */
                  'ChildThreshold', 'RatedTotal',
                  // why THIS month's salary is not the usual figure — a half salary with no reason on
                  // the slip is indistinguishable from a mistake (writeRows_ silently DROPS a field
                  // with no column, so these must be declared or the explanation never reaches the slip)
                  'PauseSalaryMode', 'PauseFrom', 'PauseTo', 'PauseReason',
                  /* APPROVED BEFORE THE TEACHER SEES IT (2026-10-05). Saving used to publish: the
                   * moment an admin pressed บันทึก the slip was on the teacher's screen, half-checked.
                   * Now saving records and APPROVING publishes — the admin looks at the slip exactly
                   * as the teacher will, then signs it off. An unapproved row reads to a teacher as
                   * "not issued yet", which is what it is, and their screen already says so. */
                  'Approved', 'ApprovedBy', 'ApprovedAt',
                  /* ─── DECLARED 2026-10-09. THESE THREE ARE ON EVERY SLIP ALREADY ───────────────
                   * Written by handleGeneratePayroll (and the engine's computePayroll) through
                   * ensureColumns_ only, so they are on the live sheet and in nobody's schema.
                   *
                   *   ContributionEmployer  the school's HALF of the provident fund, as it stood the
                   *     month it was paid. Losing it does NOT give a zero — both readers fall back to
                   *     `own × the CURRENT match rate`, so every slip ever issued would be silently
                   *     re-priced the next time the ผอ. changes that rate. The whole reason this is a
                   *     stored column and not a formula is that the rate has already changed once.
                   *   OTCarry / OTCarryDetail  approved OT that was NOT paid in its own month and is
                   *     carried into this one, with the rows it came from. Lose the detail and
                   *     otCarryOver_ can no longer tell paid from unpaid — it carries the same hours
                   *     forward for ever, or drops them. Either way a teacher is owed money. */
                  'ContributionEmployer', 'OTCarry', 'OTCarryDetail'],
  /* EVERY CHANGE TO WHAT SOMEBODY IS PAID (2026-10-05). The STAFF row and PAYROLL_CONFIG hold the
   * CURRENT figures; this holds how they got there. Asked for with the annual review: "ปรับเงินเดือน
   * / ปรับค่าเบี้ยต่างๆ ... เก็บประวัติพร้อมเหตุผล". One row per FIELD changed, so "ขึ้นเงินเดือน และ
   * เลื่อนตำแหน่ง" on the same day is two rows and each can be read on its own. */
  PAY_ADJUSTMENTS: ['AdjID', 'StaffID', 'Date', 'Field', 'FromValue', 'ToValue', 'Reason',
                    'ByStaffID', 'ByName', 'CreatedAt'],
  TRAINING:      ['TrainingID', 'StaffID', 'CourseName', 'Date', 'Provider', 'Certificate', 'ExpireDate'],
  WORK_SCHEDULE: ['StaffID', 'DayOfWeek', 'CheckInTime', 'CheckOutTime', 'EffectiveDate'],
  // Manual attendance-time request (ขอลงเวลา): staff asks to record a check-in/out at a chosen time.
  // 2-step approval (Leader → Admin, mirrors leave/OT). On final APPROVED the time is written into
  // CHECKIN_STAFF (recomputing late/OT). Status = PENDING_LEADER|PENDING_ADMIN|APPROVED|REJECTED.
  ATTENDANCE_REQUEST: ['ReqID', 'StaffID', 'Date', 'Type', 'RequestTime', 'Reason', 'Status',
                       'Step1By', 'Step1Status', 'Step2By', 'Step2Status', 'CreatedDate',
                       // WHEN each signature happened + what was said refusing — appended by arSheet_ (AttReq.gs)
                       // since 2026-09-04; declared here 2026-11-10 so Postgres has them (W3 fast host)
                       'Step1At', 'Step2At', 'DecisionNote'],
  // Class-management change request (ย้ายครูประจำชั้น/แผนก): a Leader stages teacher department moves and
  // submits them as one request; an Admin approves (applies + logs) or rejects. Changes = JSON array of
  // {staffId,name,before,after}. Status = PENDING_ADMIN|APPROVED|REJECTED.
  CLASS_CHANGE_REQ: ['ReqID', 'RequestBy', 'RequestByName', 'CreatedDate', 'Status', 'Changes', 'Note', 'Step2By', 'DecidedDate'],
  // 🔐 An admin's PIN for money actions (src/Pin.gs, 2026-11-14). StaffID = the session's linkedId, or
  // 'U:'+uid for an account with none. PinHash = HMAC-SHA256(Script Property PIN_PEPPER, Salt+':'+pin) —
  // never the PIN. LockUntil = epoch ms (blank = not locked). In the CONFIDENTIAL workbook, next to STAFF.
  ADMIN_PIN:     ['StaffID', 'PinHash', 'Salt', 'Fails', 'LockUntil', 'SetAt', 'SetBy'],
  // INFERRED — PDPA access log dedicated to the confidential workbook
  AUDIT_LOG:     ['Timestamp', 'UserID', 'Action', 'TableName', 'RecordID']
};

// ---- Default SCHOOL_CONFIG (Key/Value rows) -----------------------
// Seeded into Workbook 1 > SCHOOL_CONFIG. Values marked <FILL ...>
// must be completed by the school before Go Live.
var SCHOOL_CONFIG_DEFAULTS = [
  // --- Identity ---
  ['SchoolName',            ''],            // per-school — see ONBOARD_SCOPE_
  ['SchoolSlogan',          ''],
  /* The letterhead of ใบเสร็จรับเงิน / ใบแจ้งหนี้ (2026-11-03). Blank = per school; Atom's own answers are
   * applied by docInfo_ in webapp/engine.js only while SchoolName is still Atom Nursery. */
  ['DocSchoolName', ''], ['DocAddress1', ''], ['DocAddress2', ''], ['DocPhone', ''], ['DocLineId', ''],
  ['DocTaxId', ''], ['DocTaxNote', ''], ['DocSignerName', ''], ['DocSignerTitle', ''],
  ['Timezone',              'Asia/Bangkok'],

  // --- GPS / Check-in (Proposal §9 Day 1) ---
  /* 🔴 per-school, and blank on purpose. Unset now REFUSES staff check-in with NO_SCHOOL_GPS
   * (assertWithinGeofence_ / engine geo) rather than silently passing everyone — which is what it
   * used to do, because NaN fails every comparison. Parent check-IN is unfenced by design and is
   * unaffected; parent check-OUT goes through the same fence and is refused. */
  ['GPS_Lat',               ''],
  ['GPS_Lng',               ''],
  ['Radius',                '30'],            // §12 recommended 30m to absorb GPS drift (±5–15m). Confirmed by school.
  // ...but a real phone often reports ±20–65 m (indoors, under a roof, beside a building), and the
  // fence was judging the reported dot as if it were exact. This is how much of the phone's OWN
  // stated margin may count in the user's favour, capped so a useless fix cannot pass someone at
  // home. 0 = the old strict rule. See gpsSlack_ in Checkin.gs.
  ['GpsAccuracySlack',      '50'],
  ['LateGraceMinutes',      '0'],            // grace window before "late" is counted
  /* ⏪ HOW EARLY IS "EARLY" (2026-10-12). Clocking out this many minutes before your own end time
   * offers to file the half-day leave that goes with it. 0 switches the prompt off entirely.
   *
   * Thirty, because the school said thirty — and because the figure has to be a setting rather than
   * a constant: a prompt that fires on two minutes teaches everybody to dismiss it, and a dismissed
   * prompt is the same as no prompt while still being in the way. OT already measures the opposite
   * direction from the same end time, so the two can never disagree about when the day ends. */
  ['EarlyLeaveMinutes',     '30'],
  /* A half-day holiday that ends at noon makes noon the start of work (atomStaffHours_). This is how
   * many minutes either side of that moment the app is reasonable about: clocking in opens this far
   * BEFORE the school does, and the same minutes are forgiven AFTER. Without it, a teacher standing
   * at the gate at 11:58 has to wait, taps at 12:01, and loses the month's ฿500 เบี้ยขยัน to the
   * loading spinner — attendanceEligible_ drops it on a single late minute. */
  ['HolidayReopenWindowMinutes', '15'],

  // --- Billing ---
  ['QRCode',                '<FILL PromptPay QR payload / image URL>'],   // legacy alias of QRCode_Monthly
  ['QRCode_Monthly',        '<FILL monthly tuition QR image URL (SCB PromptPay)>'],
  ['QRCode_OT',             '<FILL daily OT QR image URL (KTB PromptPay)>'],
  ['SlipsFolderName',       'AtomNursery_Slips'],   // Drive folder where parent-uploaded payment slips are saved
  ['RegisterPhotoFolderName','New Register Photo'],  // Drive folder for the mandatory registration ID photos (login security)
  ['StudentFolderRoot',     'AtomNursery_Students'], // Drive root; each new student gets a subfolder named after them
  // Standard withdrawal/cancel reasons (parent + Admin pick one). 'other' opens a free-text field.
  ['WithdrawReasons',       'graduated,moved,transferred,other'],
  ['PromptPayID',           '<FILL PromptPay phone or tax id>'],
  // --- Service plans (rate card) — JSON array of {id,labelTH,labelEN,start,end,price} ---
  ['Plans',                 '[{"id":"p_0717","labelTH":"07:00–17:00 น.","labelEN":"07:00–17:00","start":"07:00","end":"17:00","price":6500},{"id":"p_0718","labelTH":"07:00–18:00 น.","labelEN":"07:00–18:00","start":"07:00","end":"18:00","price":7500},{"id":"p_inter","labelTH":"Inter Premium 07:30–17:30","labelEN":"Inter Premium 07:30–17:30","start":"07:30","end":"17:30","price":9500},{"id":"p_1518","labelTH":"เรียนเสริม 15:30–18:30","labelEN":"Extended 15:30–18:30","start":"15:30","end":"18:30","price":3000}]'],
  // --- OT (daily overtime) ---
  ['OTRatePerHour',         '100'],          // baht per started hour beyond the grace window (parent pickup OT)
  ['OTGraceMinutes',        '21'],           // free grace; pickup >21 min past plan end starts charging
  ['StaffOTHourlyRate',     '100'],          // baht/hour for teacher OT (auto-pulled into payroll)
  ['HolidayCareFee',        ''],             // ค่าดูแลวันหยุด/คน — pre-filled on the OT วันหยุด form; blank = admin types it
  // --- Growth: months a child's weight/height/photo must be refreshed before assessing ---
  ['GrowthUpdateMonths',    '2,4,6,8,10,12'],

  // --- Holidays (comma-separated YYYY-MM-DD, or JSON array) ---
  ['HolidayList',           ''],

  // --- Social links ---
  ['Links_LINE',            ''],  // LINE OA @atomnursery (chat button + home icon)
  ['LineOAId',              ''],
  ['Links_Facebook',        ''],
  ['Links_Website',         ''],

  // --- SlipOK (slip/QR verification API) — GAS posts the slip image here to read & verify the transfer ---
  /* THE ONE PLACE THE DEFAULT IS WRITTEN. It is read by slipOkPreCheckOn_ (Day6.gs), by the
   * diagnostic that draws the tick (PaySlips.gs) and seeded below — three readers, one value, so a
   * screen can never show a ticked box above code that is switched off.
   *
   * 'false' since 2026-10-15; see the long note on slipOkPreCheckOn_ for why the default takes the
   * smaller mistake. */
  /* HALF THE SLIPOK CALLS, WHEN THE QUOTA IS WHAT HURTS (2026-10-15).
   *
   * Every slip costs TWO calls: the parent's screen pre-checks it on attach (log:false, fills the
   * amount in, warns early) and the server verifies it again on submit (log:true, authoritative).
   * On the free Basic package's 100 calls a month that is fifty slips, not a hundred — which is how
   * the school reached 0/100 and every transfer stopped being verified.
   *
   * 'false' turns off the PRE-CHECK only. Nothing is left unverified: the submit-time check is
   * untouched. The parent simply types the amount themselves instead of having it filled in. */
  /* 🔴 A LITERAL, not SLIPOK_PRECHECK_DEFAULT_ — this array is built at LOAD time and Apps Script
   * does not promise that Day6.gs has run by then, so referencing the constant here would seed the
   * word "undefined" on whichever deploy happened to order the files the other way. It must agree
   * with slipOkPreCheckOn_'s default, and tools/test_slip_service_error.js fails if it does not. */
  /* 🚪 HOW LONG A FAMILY KEEPS ACCESS AFTER THEIR CHILD LEAVES (ผอ., 19/10/2569 — option B).
   *
   * The record stays reachable for this many days after the last day, then closes by itself. Not
   * zero, because the final month's bill is usually still open when a child leaves, the certificate
   * is issued afterwards, and the growth and DSPM history belongs to the family too — cutting
   * access on the leaving date would lock a family out of a bill they still owe.
   *
   * Derived from EndDate on every request, never written down: a flag would need a scheduled job to
   * set it, and a family's access would then depend on whether that job ran. */
  ['ParentAccessGraceDays', '30'],
  ['SlipOK_PreCheck',       'false'],
  /* 🔴 โหมดสาธิต — ต้องเป็น false เสมอบนสมุดงานของโรงเรียนจริง
   * ลำพังคีย์นี้เปิดอะไรไม่ได้: ต้องมี Script Property ATOM_DEMO='1' ที่ตัว Apps Script project
   * ด้วยอีกชั้น ดูเหตุผลของกุญแจสองดอกใน src/Demo.gs */
  ['DemoMode',             'false'],
  ['SlipOK_Url',            ''],            // 🔴 the school's OWN SlipOK branch — never inherited
  ['SlipOK_ApiKey',         ''],            // 🔴 ...and its own key. Sharing one spends another school's quota.

  // --- Insurance (PCHI member form) ---
  ['InsuranceCompanyName',  ''],
  ['InsurancePolicyNo',     ''],   // fill the PCHI policy number before go-live

  // --- LINE OA / LIFF (Proposal §10) ---
  ['LineChannelAccessToken','<FILL Messaging API channel access token>'],
  ['LineChannelSecret',     '<FILL Messaging API channel secret>'],
  ['LiffID',                '<FILL LIFF ID>'],
  ['AdminLineUID',          '<FILL Admin LINE userId for notifications>'],
  /* BROWSER-ONLY LINE SIGN-IN — the fallback for the iOS hand-off that opens the LINE app and never
   * comes back (see handleLineExchange). These belong to the LINE **Login** channel, not the
   * Messaging API one above. Blank = the fallback is switched off and its button is never drawn, so
   * a half-configured school shows nothing rather than a button that fails.
   * The channel's Callback URL list must also contain the app's own URL, or LINE refuses the
   * exchange with "invalid_request" — that part cannot be done from here. */
  ['LineLoginChannelId',    ''],    // blank = taken from the LIFF id the client already has
  ['LineLoginChannelSecret',''],    // NEVER leaves the server
  /* SIGN IN WITH GOOGLE — the second key to the same door (see the block above handleGoogleExchange).
   * The school's own OAuth client, created 09/09/26 and published to Production with only the
   * `email` and `profile` scopes. A client id is NOT a secret: it is sent to every browser that
   * draws the button, and Google's own docs treat it as public. There is deliberately no secret to
   * store — this uses ID-token sign-in, which needs neither a client secret nor a redirect URI.
   * Blank = the feature is off and the button is never drawn. */
  /* 🔴 BLANKED 2026-10-15, AND ONLY ONCE IT WAS SAFE TO.
   *
   * This held Atom Nursery's own OAuth client, which meant a second school would have drawn its
   * sign-in-with-Google button against OUR client. It could not simply be removed, because Atom's
   * live SCHOOL_CONFIG had NO ROW for this key at all — the school had been running on this literal
   * for months, through googleClientIdDefault_ below, and blanking it would have switched Google
   * sign-in off for the school that is live today.
   *
   * The readiness check (Phase 4.1) is what found that, the 🧩 backfill button wrote the row, and
   * the check then reported 0 blockers — which is the evidence that the value now lives in the
   * school's own settings rather than in our source. Only then was this safe to clear.
   *
   * Blank = the feature is off and the button is never drawn, which is the right default for a
   * school that has not created an OAuth client. A client id is not a secret (every browser that
   * draws the button receives it) — the problem was never secrecy, it was that it belonged to
   * somebody else. */
  ['GoogleClientId',        ''],
  /* ═══ ONE SWITCH PER TOPIC (2026-10-10). THE THREE THAT WERE HERE BEFORE COVERED LESS THAN HALF ══
   *
   * 🔴 WHY THIS CHANGED. The ผอ. reported on 09/10 that parents were being LINE-pushed again, and
   * showed two messages: a teacher's reply to a journal comment, and a teacher filing a leave for a
   * child. Both were sent with `ParentLineNotify` ON — but that switch never covered them. It
   * covered four topics; the app sends parents TEN, and SIX of them had no switch of any kind.
   * `notifyStudentParents_` did not read a single config value: it just sent.
   *
   * A switch whose label lists four things, sitting above code that sends ten, is worse than no
   * switch — the school turned it on believing it described what it controlled, and it did not.
   *
   * So the three broad switches are replaced by one key per topic, per audience. "แยกเป็นข้อเดี่ยวๆ
   * เลย เพื่อ…ลดข้อจำกัดในการส่งเฉพาะเรื่องที่โรงเรียนต้องการ" (asked 2026-10-10).
   *
   * 🔴 EVERY ONE DEFAULTS TO OFF, INCLUDING THE FOUR THAT USED TO BE ON. The school's decision, and
   * deliberately not a migration of the old values: the old values were set against labels that
   * misdescribed what they did, so carrying them forward would carry the misunderstanding forward.
   * The ผอ. sets all fourteen once, against labels that are now true.
   *
   * THIS MEANS LINE GOES SILENT AT DEPLOY until that is done. The in-app 🔔 bell still receives
   * everything and costs no quota, and the settings screen says plainly that nothing is being sent.
   *
   * 🚨 EMERGENCIES ARE NOT IN THIS LIST AND HAVE NO KEY. An injury always pushes, to parents and to
   * admins, whatever is set here. A switch that can silence a hurt child is not a feature.
   *
   * ─── AND THE VALUE IS A LIST OF CHANNELS, NOT A YES/NO (added the same day) ──────────────────
   *
   * "เรื่องไหนแจ้งในแอปพอ เรื่องไหนให้ Line แจ้ง" — so each topic carries WHICH CHANNELS it goes out
   * on: `app,line` · `app` · `line` · or empty for neither.
   *
   *   app   = the in-app 🔔 bell. Costs no LINE quota. For STAFF and ADMINS this has existed for
   *           months; for a FAMILY it was built on 2026-10-10 and did not exist before — the parent
   *           bell read an array nothing ever wrote to, so every family topic was LINE or nothing.
   *   line  = a LINE OA push. Counts against the ~300/month free quota, which has run out before.
   *
   * One row per topic rather than thirty: `NotifyParentJournal = app,line` says what it does, where
   * a pair of `_App`/`_Line` rows can contradict each other and still both look right.
   *
   * 'true' is still read, and means BOTH — these keys shipped the previous day holding 'true'/'false'
   * and the ผอ. was asked to go and set them. Reading an old 'true' as "no channels" would switch
   * off exactly what they had just switched on. */

  // ── ถึงผู้ปกครอง ────────────────────────────────────────────────────────────────────────────
  ['NotifyParentCheckin',      ''],   // 🚪 เด็กมาถึง / ผู้ปกครองรับกลับ
  ['NotifyParentJournal',      ''],   // 📒 บันทึกประจำวันพร้อมแล้ว
  ['NotifyParentJournalReply', ''],   // ↩️ คุณครูตอบกลับความคิดเห็น      ← หลุดเมื่อ 09/10
  ['NotifyParentDspm',         ''],   // 📝 ผลประเมินพัฒนาการ DSPM
  ['NotifyParentLeave',        ''],   // 🏠 คุณครูแจ้งลาให้นักเรียน        ← หลุดเมื่อ 09/10
  ['NotifyParentOt',           ''],   // ⏰ ค่าล่วงเวลา (รับช้า / ย้อนหลัง)
  ['NotifyParentBill',         ''],   // 🧾 แจ้งออกบิลประจำเดือน
  ['NotifyParentBirthday',     ''],   // 🎂 อวยพรวันเกิดน้อง (07:00 ของวันเกิด)
  ['NotifyParentCertificate',  ''],   // 🎓 ใบประกาศนียบัตรพร้อมแล้ว
  ['NotifyParentHoliday',      ''],   // 🏖️ แจ้งวันหยุดล่วงหน้า 1 วันทำการ

  // ── ถึงคุณครู (🔔 กระดิ่งในแอปได้รับเสมอ ไม่ว่าตั้งค่าอย่างไร) ──────────────────────────────
  ['NotifyStaffArrival',       ''],   // 👶 เด็กในชั้นมาถึง (รับกลับไม่แจ้งครูแล้ว 2026-11-30)
  ['NotifyStaffLeave',         ''],   // 🏠 ผู้ปกครองแจ้ง / แก้ / ยกเลิกใบลา
  ['NotifyStaffComment',       ''],   // 💬 ผู้ปกครองแสดงความคิดเห็นในบันทึก
  ['NotifyStaffApproval',      ''],   // ✅ ผลอนุมัติคำขอของตัวเอง (ลา · OT · ขอลงเวลา · รายงานตีกลับ)
  /* 📥 ...และคิวของหัวหน้าครู ซึ่งเป็นคนละเรื่องกับบรรทัดบน: บรรทัดบนคือ "คำขอ*ของฉัน*ผ่านหรือไม่"
   * ส่วนอันนี้คือ "มีคำขอ*ของคนอื่น*รอฉันอนุมัติ" — คนละคนรับ คนละความเร่งด่วน จึงต้องปิด/เปิดแยกกัน */
  ['NotifyStaffApprovalQueue', ''],   // 📥 มีคำขอรออนุมัติ (ถึงหัวหน้าครู)
  ['NotifyStaffPunch',         ''],   // 🌅 เตือนลงเวลาเข้างาน / เลิกงาน
  ['NotifyStaffOrg',           ''],   // 🔁 ถูกย้ายแผนก / ชั้นเรียน
  ['NotifyStaffPayslip',       ''],   // 📄 สลิปเงินเดือนออกแล้ว (🔔 ในแอปแจ้งเสมอ — ค่านี้คุมเฉพาะ LINE)

  // ── ถึงแอดมิน ───────────────────────────────────────────────────────────────────────────────
  ['NotifyAdminApproval',      ''],   // 📲 มีคำขออนุมัติเข้ามา
  /* 📝 ใบสมัครออนไลน์ — the two blanks in the school's PDPA text (7.2 ข้อ 4 and 5). BLANK ON PURPOSE:
   * applyInfo_ keeps applications CLOSED until both are filled (ผอ. 2026-11-09), because a family must
   * never consent to a sentence with a hole in it. */
  ['ApplyRetentionYears',      ''],   // เก็บข้อมูลไว้ … ปี นับแต่วันที่เด็กออกจากโรงเรียน
  ['ApplyPdpaContact',         ''],   // ช่องทางติดต่อเพื่อใช้สิทธิ PDPA (เช่น LINE OA / โทร / อีเมล)
  // 📎 ระยะ 2: papers of a declined / withdrawn application are deleted this many days after the decision (ผอ. 2026-11-09)
  ['ApplyDocRetentionDays',    '90'],
  ['ApplyDocsFolderName',      'AtomNursery_Applications'],   // PRIVATE Drive folder — one subfolder per application
  /* MAY PARENTS PAY SEVERAL MONTHS IN ADVANCE? Asked 2026-09-02 — the school wants to be able to
   * close it for a while without the feature being removed. ON by default, because that is how it
   * has always worked and turning a paying channel off silently would be the wrong default. Off
   * hides the card on the parent's finance screen AND refuses the route: a screen that only hides a
   * button is not a switch. */
  ['ParentPrepayEnabled',   'true'],
  /* 🔴 โรงเรียนนี้ต้องแนบสลิปโอนตอนบันทึกว่าจ่ายเงินเดือนแล้วหรือไม่ (ผอ. 2026-10-29)
   * ปิดเป็นค่าเริ่มต้น = พฤติกรรมเดิมทุกประการ · โรงเรียนที่โอนแบบตั้งเวลาล่วงหน้า
   * ไม่มีสลิปรายคนให้แนบ การบังคับจึงเป็นด่านที่ไม่มีใครผ่านได้ ไม่ใช่การตรวจสอบ */
  ['RequireSalarySlip',     'false'],

  // --- HR / Payroll defaults (used by Phase 2) ---
  ['OTRate',                '0'],            // baht per OT hour, or multiplier per HR policy
  ['OTEveningRate',         '0'],           // baht/hour for evening OT (ค่าสวงเวลาตอนเย็น) — set by HR
  // เงินสมทบ: the school matches the teacher's deduction 1:1, so 200 deducted grows the fund by 400.
  ['ContributionMatchRate', '1'],           // school's share ÷ teacher's share (0 = school adds nothing)
  // ชำระล่วงหน้า discount tiers — school pricing, edited from Admin → แพ็กเกจการเรียน (not a code change)
  ['PrepayTiers', '[{"months":3,"discount":5},{"months":6,"discount":10},{"months":12,"discount":15}]'],
  ['DefaultCheckInTime',    '08:00'],
  ['DefaultCheckOutTime',   '17:00'],
  ['ForgotCheckInNotify',   '08:00'],       // daily reminder time if no check-in
  ['ForgotCheckOutNotify',  '18:30'],       // daily reminder time if no check-out

  // --- Diligence bonus (เบี้ยขยัน) — chat spec ---
  ['DiligenceAttendanceAmount', '500'],     // no leave + no late
  ['DiligenceFacebookAmount',   '500'],     // Admin ticks if staff posted on Facebook
  /* --- Other income (รายได้อื่นๆ) — chat spec ---
   *
   * 🔴 ExtraChildThreshold / ExtraChildRate ARE GONE FROM HERE ON PURPOSE (ผอ. 2026-10-23).
   *
   * There is no school-wide child rate any more. The Nth child the rate starts at, AND the baht per
   * child, are set PER TEACHER in PAYROLL_CONFIG — teacher A may earn ฿100 from her 21st child while
   * teacher B earns ฿300 from her 31st, and the school changes either whenever it decides to. Some
   * schools do not run the scheme at all.
   *
   * These two keys are not seeded blank, they are REMOVED, because a seeded key that nothing reads
   * is worse than no key: an admin would set ฿300 here and no teacher would be paid it. Nothing in
   * the payroll path reads them (see childRateFor_ in src/Payroll.gs); they are also out of
   * handleSetConfigVal's whitelist and out of ONBOARD_SCOPE_.
   *
   * WHAT THEY USED TO SAY, and why leaving them was the defect:
   *     ['ExtraChildThreshold', '30']   // children counted from #31 onward
   *                              ^^ the value          ^^ its own documentation
   * The value and the comment disagreed, `rated − (30−1)` paid from the 30TH child, this file's own
   * fallback said 31, and every suite pinned 31. Three places, two answers — and the one that won on
   * live was the sheet row. ฿300 per teacher per month, on a number nobody had chosen.
   */
  /* ...and whether the school runs the scheme AT ALL (ผอ. 2026-10-23: "บางโรงเรียนอาจจะไม่มี
   * ฟังก์ชันนี้"). Default 'true' because the alternative — the admin's to-do card naming every
   * teacher who has no rate set — is a red number that cannot be cleared at a school that never
   * intended to pay one, and an unclearable number is how people learn to ignore the whole card.
   *
   * A SWITCH may have a default; an AMOUNT may not. Defaulting "does this school do X?" to "ask
   * them during onboarding" costs nothing if it is wrong. Defaulting "฿ per child" to 300 pays
   * somebody 300. That is the entire difference, and it is why the two keys above are gone while
   * this one is here. */
  ['ChildRateEnabled',      'true'],
  ['TrainingCertRate',      '100'],         // baht per training certificate
  ['TrainingCertMaxPerMonth','2'],          // max certs counted per month
  // --- Deductions ---
  ['SocialSecurityRate',    '0.05'],        // 5%
  ['SocialSecurityMax',     '750'],         // monthly cap
  ['BankName',              'SCB'],

  // --- Org hierarchy — chat spec ---
  ['Departments',           'Nursery 0,Nursery 1,Nursery 2,Nursery 3'],
  ['PositionLevels',        'Admin,Leader,Officer,Assistant,Staff'],

  // --- DSPM ---
  // Upload คู่มือเฝ้าระวัง...ป.pdf to the controlling Gmail's Drive, then put its file id here.
  // Teachers download the full manual for assessment details (we don't transcribe Method/PassCriteria).
  ['DspmManualFileId',      '<FILL Google Drive file id of the DSPM manual PDF>'],

  // --- System ---
  ['SeedMockKey',           'atom-seed-2026'],       // gate for the TEST-ONLY seedMock action (remove before go-live)
  // Seconds the engine keeps a sheet's rows ready to use. Measured live: reading the seven
  // collections a screen needs costs ~10.8s from the sheets and ~0.28s from here. 60 was right while
  // invalidation was incomplete; every write now drops the sheet it touched, so only a BY-HAND edit
  // of the spreadsheet can go unnoticed, and only for this long. Editable in Settings.
  ['CacheTTL',              '900'],
  ['BackupFolderName',      'AtomNursery_Backups'],
  ['BackupRetentionDays',   '14'],          // dailyBackup() keeps copies for this many days, then prunes
  ['SchemaVersion',         '2.1']
];

// ---- Helpers ------------------------------------------------------
/**
 * The workbook handles and their ids, opened ONCE per execution.
 *
 * These are called from 116 places. Every one of them used to cost a PropertiesService read plus a
 * SpreadsheetApp.openById — both are round trips to Google's services, and a single request makes
 * that journey many times over. Live telemetry put the typical wait at 8.9 seconds while a request
 * that touches no sheet at all takes about 3, so this repetition is a large part of the difference.
 *
 * A GAS execution serves exactly one request and its globals die with it, so this cache can never
 * outlive the request or be shared between users. The handle stays live: writes through it are seen
 * by later reads in the same request, exactly as before.
 */
var _WB_CACHE_ = {}, _WB_ID_CACHE_ = {};
function getWorkbookId_(propKey) {
  if (_WB_ID_CACHE_[propKey]) return _WB_ID_CACHE_[propKey];
  var id = PropertiesService.getScriptProperties().getProperty(propKey);
  if (!id) throw new Error('Workbook id not set for ' + propKey + '. Run setupAll() first.');
  return (_WB_ID_CACHE_[propKey] = id);
}
/** setupAll() creates the workbooks and then stores their ids — drop anything memoised before that. */
function resetWorkbookCache_() { _WB_CACHE_ = {}; _WB_ID_CACHE_ = {}; }

/* THE ONE DOOR TO THE DATA (week 2, 2026-11-04). With DB_BACKEND unset — which is how it ships —
 * pgEnabled_() is false and these are exactly the two lines they always were. With DB_BACKEND=pg the
 * same Sheet API is answered by Postgres (src/DbPg.gs), so the 37 files behind this door do not change. */
function getMainSpreadsheet_() { return _WB_CACHE_.main || (_WB_CACHE_.main = (typeof pgEnabled_ === 'function' && pgEnabled_()) ? pgWorkbook_('MAIN') : SpreadsheetApp.openById(getWorkbookId_(PROP.MAIN_ID))); }
function getHrSpreadsheet_()   { return _WB_CACHE_.hr   || (_WB_CACHE_.hr   = (typeof pgEnabled_ === 'function' && pgEnabled_()) ? pgWorkbook_('HR')   : SpreadsheetApp.openById(getWorkbookId_(PROP.HR_ID))); }
