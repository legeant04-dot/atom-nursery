/**
 * PaySlips.gs — payment slips with Drive storage + SlipOK verification + partial payments.
 * ------------------------------------------------------------------
 * Each attached slip becomes ONE PAYMENT_SLIPS row (image saved to the SlipsFolderName Drive
 * folder, shared anyone-with-link so it renders in the app). A bill/OT/prepay can have MANY slips.
 * Admin confirms slips ONE AT A TIME; when the confirmed total ≥ due the target flips to PAID,
 * otherwise it stays PARTIAL and the parent can attach more. All target-row writes are in-place
 * (updateRow_) so nothing rewrites a whole collection.
 */
function paySlipsSheet_() {
  var ss = getMainSpreadsheet_();
  var sh = ss.getSheetByName('PAYMENT_SLIPS');
  if (!sh) {
    sh = ss.insertSheet('PAYMENT_SLIPS');
    sh.appendRow(['SlipID', 'RefKind', 'RefID', 'StudentID', 'Amount', 'Url', 'FileId', 'Verified', 'TransRef', 'Receiver', 'SubmittedDate', 'Status', 'FileHash', 'SlipAmount']);
  }
  return sh;
}

function paySlipToDrive_(b64, name) {
  var folderName = getConfig_('SlipsFolderName', 'AtomNursery_Slips');
  var it = DriveApp.getFoldersByName(folderName);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(folderName);
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'image/jpeg', name || ('slip-' + Date.now() + '.jpg'));
  var file = folder.createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  // thumbnail URL renders reliably in an <img> (the /uc?export=view form often 302s)
  return { fileId: file.getId(), url: 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1000' };
}

// normalise SlipOK's transDate (e.g. "2026-07-25" or "25/07/2026" or ISO) to YYYY-MM-DD for the receipt
function paySlipTransDate_(v) {
  var s = String(v || '').trim(); if (!s) return '';
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  try { var d = new Date(s); if (!isNaN(d)) return Utilities.formatDate(d, getConfig_('Timezone', 'Asia/Bangkok'), 'yyyy-MM-dd'); } catch (e) {}
  return '';
}
// SlipOK's transTime comes back as 'HH:mm:ss' (or sometimes with the date) — keep 'HH:mm'
function paySlipTransTime_(v) {
  var s = String(v || '').trim(); if (!s) return '';
  var m = /(\d{1,2}):(\d{2})/.exec(s);
  return m ? (('0' + m[1]).slice(-2) + ':' + m[2]) : '';
}
function paySlipVerify_(p, due) {
  try {
    var b64 = p.slipData ? (String(p.slipData).indexOf(',') >= 0 ? String(p.slipData).split(',')[1] : String(p.slipData)) : '';
    var v = handleVerifySlip({ qrData: p.qrData, slipBase64: b64, slipUrl: p.slipUrl, amount: (p.slipAmount || due) });
    /* 🔴 A REFUSAL AIMED AT OUR ACCOUNT IS NOT A VERDICT ON THE FAMILY'S SLIP (2026-10-15).
     *
     * `available` only ever meant "a reply arrived and parsed". So when SlipOK answered 1002 —
     * our API key is wrong — this recorded `NO:1002` on the PARENT'S payment, and the admin's
     * screen listed it under "⚠️ SlipOK ทักท้วง". The school's key was wrong for two days and all
     * six slips that arrived in that window were marked as objected-to; 148 of 159 on file carry
     * the mark.
     *
     * Falling through to the no-verdict return below leaves the slip as "— ยังไม่ได้ตรวจ", which is
     * exactly what it is: nobody has looked at it yet. That is also the only state it can be
     * re-checked from once the account is fixed — a slip stamped NO is a judgement that has already
     * been made, and the admin has no reason to revisit it. */
    if (v && v.serviceError) return { verified: '', ref: '', receiver: '', transDate: '',
      transTime: '', sender: '', sendBank: '', slipAmount: '' };
    if (v && v.available) return {
      // 'NO:<code>' is a SlipOK VERDICT, not a failure to read the slip — it read it fine (that is
      // where the ref, the receiver and the transfer date come from) and then objected to something:
      // 1011 no such transaction · 1012 this slip was already used · 1013 amount differs · 1014 wrong
      // receiver account. The code is kept so the app can say WHICH, instead of a bare "ตรวจไม่ผ่าน".
      verified: v.ok ? 'YES' : ('NO:' + (v.code || v.message || 'unverified')),
      ref: v.ref || '', receiver: (v.receiver && v.receiver.name) || '',
      transDate: paySlipTransDate_(v.transDate), transTime: paySlipTransTime_(v.transTime),
      sender: v.sender || '', sendBank: v.sendBank || '', slipAmount: (v.amount != null ? v.amount : '')
    };
  } catch (e) {}
  return { verified: '', ref: '', receiver: '', transDate: '', transTime: '', sender: '', sendBank: '', slipAmount: '' };
}

// Sheets coerces a 'YYYY-MM' cell to date 'YYYY-MM-01', so compare months by first 7 chars.
// An OT row is billable only while it is neither PAID nor CANCELLED (admin can cancel an OT charge).
function pmOtOpen_(status) { var s = String(status || ''); return s !== 'PAID' && s !== 'CANCELLED'; }
function pmYm_(v) { return String(v == null ? '' : v).slice(0, 7); }
// a monthly bill covers TUITION ONLY now — extra charges + OT are each their own payable item.
function paySlipBillDue_(b) { return Number(b.Amount || 0); }

/* 💰 THE SCHOOL'S DISCOUNT IS PART OF WHAT IS OWED (2026-12-15).
 *
 * A negative STUDENT_CHARGES row is a discount for that month. The engine (webapp/engine.js discountAlloc_)
 * spends it ONCE — on the tuition bill first, then the positive charges in ChargeID order — and the parent's
 * screen asks for what is left. This file settled slips against the FULL amounts: a family with ฿500 off a
 * ฿6,500 bill paid the ฿6,000 it was asked for and the bill stayed PARTIAL, ฿500 "owed" for ever (STD-076,
 * Dec; STD-070, Nov). Same allocation here, rule for rule, so the two can never disagree:
 *   · the discount is the sum of the month's negative rows (whatever their Status, as in the engine)
 *   · the bill's share is capped at what the bill would otherwise ask — after an advance payment has
 *     credited the tuition, or the same baht would be credited twice
 *   · what is left goes to the positive charges oldest-first; anything still left is unused, not carried. */
function paySlipYm_(v) {
  if (v instanceof Date) { try { return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM'); } catch (e) {} }
  return String(v == null ? '' : v).slice(0, 7);
}
function paySlipBillTuition_(b) {
  var items = b && b.Items;
  if (typeof items === 'string' && items) { try { items = JSON.parse(items); } catch (e) { items = null; } }
  if (Array.isArray(items) && items.length) {
    var tui = items.filter(function (it) { return Array.isArray(it) && /ค่าเทอม|tuition/i.test(String(it[0] || '')) && Number(it[1]) > 0; })
      .reduce(function (a, it) { return a + Number(it[1] || 0); }, 0);
    if (tui > 0) return Math.min(tui, Number(b.Amount || 0) || tui);
  }
  return Number((b && b.Amount) || 0);
}
function paySlipMonthPrepaid_(studentId, mm) {
  var sp = getMainSpreadsheet_().getSheetByName('PREPAYMENTS'); if (!sp) return false;
  return readObjects_(sp).some(function (pp) {
    if (String(pp.StudentID) !== String(studentId) || String(pp.Status) !== 'PAID') return false;
    var c = pp.Covered; if (typeof c === 'string') { try { c = JSON.parse(c); } catch (e) { c = []; } }
    return (Array.isArray(c) ? c : []).map(paySlipYm_).indexOf(mm) >= 0;
  });
}
function paySlipDiscountAlloc_(studentId, month) {
  var mm = paySlipYm_(month), sid = String(studentId || '');
  var out = { bill: 0, byCharge: {}, unused: 0, total: 0 };
  if (!sid || !mm) return out;
  var ss = getMainSpreadsheet_();
  var chs = readObjects_(sheet_(ss, 'STUDENT_CHARGES')).filter(function (c) { return String(c.StudentID) === sid && paySlipYm_(c.Month) === mm; });
  var left = chs.filter(function (c) { return Number(c.Amount || 0) < 0; }).reduce(function (a, c) { return a + Math.abs(Number(c.Amount || 0)); }, 0);
  out.total = left;
  if (left <= 0) return out;
  var bill = null;
  readObjects_(sheet_(ss, 'BILLING')).some(function (b) { if (String(b.StudentID) === sid && paySlipYm_(b.Month) === mm) { bill = b; return true; } return false; });
  if (bill) {
    var due = Math.max(0, Number(bill.Amount || 0) - (paySlipMonthPrepaid_(sid, mm) ? paySlipBillTuition_(bill) : 0));
    out.bill = Math.min(left, due); left -= out.bill;
  }
  chs.filter(function (c) { return Number(c.Amount || 0) > 0; })
    .sort(function (a, b) { return String(a.ChargeID).localeCompare(String(b.ChargeID)); })
    .forEach(function (c) { if (left <= 0) return; var take = Math.min(left, Number(c.Amount || 0)); out.byCharge[c.ChargeID] = take; left -= take; });
  out.unused = left;
  return out;
}

function paySlipTarget_(kind, refId) {
  var ss = getMainSpreadsheet_();
  if (kind === 'bill') { var sb = sheet_(ss, 'BILLING'); var b = findObject_(sb, function (x) { return String(x.BillingID) === String(refId); }); return b ? { sheet: sb, row: b._row, obj: b, due: Math.max(0, paySlipBillDue_(b) - paySlipDiscountAlloc_(b.StudentID, b.Month).bill), studentId: b.StudentID } : null; }
  if (kind === 'ot') { var so = sheet_(ss, 'OT_DAILY'); var o = findObject_(so, function (x) { return String(x.OTID) === String(refId); }); return o ? { sheet: so, row: o._row, obj: o, due: Number(o.Amount || 0), studentId: o.StudentID } : null; }
  if (kind === 'charge') { var sc = sheet_(ss, 'STUDENT_CHARGES'); var c = findObject_(sc, function (x) { return String(x.ChargeID) === String(refId); }); if (!c) return null;
    var ca = Number(c.Amount || 0);
    return { sheet: sc, row: c._row, obj: c, due: ca > 0 ? Math.max(0, ca - Number(paySlipDiscountAlloc_(c.StudentID, c.Month).byCharge[c.ChargeID] || 0)) : ca, studentId: c.StudentID }; }
  if (kind === 'prepay') { var sp = sheet_(ss, 'PREPAYMENTS'); var pp = findObject_(sp, function (x) { return String(x.PrepayID) === String(refId); }); return pp ? { sheet: sp, row: pp._row, obj: pp, due: Number(pp.Amount || 0), studentId: pp.StudentID } : null; }
  return null;
}

function paySlipSum_(kind, refId, statuses) {
  var sum = 0;
  readObjects_(paySlipsSheet_()).forEach(function (s) {
    if (String(s.RefKind) === kind && String(s.RefID) === String(refId) && statuses.indexOf(String(s.Status)) >= 0) sum += Number(s.Amount || 0);
  });
  return sum;
}

/**
 * THE SLIP'S OWN IDENTITY, AND WHO OWNS IT HERE.
 *
 * `transRef` is the bank's reference for one transfer. It is unique per transaction, SlipOK reads it
 * off the slip, and PAYMENT_SLIPS has stored it in TransRef since the beginning — it was simply
 * never read back. That is the field that answers "is this a new slip?", and this is where it is
 * asked.
 *
 * Reported 2026-08-30: SlipOK was answering "สลิปถูกใช้ไปแล้ว (ส่งซ้ำ)" — code 1012 — on slips
 * parents had only just transferred. 70 of 72 rows carried a rejection.
 *
 * WHY WE CANNOT SIMPLY BELIEVE 1012. SlipOK's memory is its own: it spans this school's whole
 * history with the service, and it is written the moment we ask it to check a slip — BEFORE the row
 * reaches our sheet. The upload does Drive → SlipOK → write row, and the health report of the same
 * day shows p95 at 17.5s with replies genuinely going missing (LOST_REQUEST / lostReply). A reply
 * lost after SlipOK had already recorded the slip leaves the parent with an error, no row in our
 * sheet, and a slip SlipOK will call a duplicate for ever. Pressing the button again cannot work,
 * and it is the most obvious thing to do.
 *
 * So OUR SHEET is the authority on what this school has accepted. If we hold that ref we know what
 * it was for; if we do not, then whatever SlipOK remembers, we have never taken money against it.
 */
function paySlipByRef_(ref) {
  var r = String(ref || '').trim();
  if (!r) return null;
  return findObject_(paySlipsSheet_(), function (s) {
    // a cash/manual record keeps the admin's NOTE in TransRef — never a bank reference (2026-11-16)
    return String(s.TransRef || '').trim() === r && String(s.Status || '') !== 'REJECTED'
      && String(s.Verified || '') !== 'MANUAL' && String(s.Method || '') !== 'cash';
  });
}
/** Human label for a payable, so a refusal can say WHAT the slip was already used for. */
function paySlipRefLabel_(kind, refId) {
  var k = { bill: 'บิลรายเดือน', ot: 'ค่ารับช้า (OT)', charge: 'ค่าใช้จ่ายเพิ่มเติม', prepay: 'ชำระล่วงหน้า' }[kind] || kind;
  return k + ' ' + refId;
}
/**
 * What to do about a slip SlipOK says it has seen before. Returns null when there is nothing to do.
 *   { reuse: row }  — WE already took this slip for a DIFFERENT payable. Genuine reuse; refuse.
 *   { same:  row }  — WE already took it for THIS payable. A re-submit; hand back what we recorded.
 *   { orphan:true } — SlipOK remembers it, we have no record. Almost certainly our own registration
 *                     from an attempt whose reply was lost. ACCEPT it and flag it for the admin:
 *                     blocking the family out of a payment because our own write failed is the worst
 *                     outcome available, and an admin still confirms every slip by hand.
 */
function paySlipDupCheck_(vr, kind, refId) {
  if (!vr || String(vr.verified || '').indexOf('NO:1012') !== 0) return null;
  var prev = paySlipByRef_(vr.ref);
  if (!prev) return { orphan: true };
  if (String(prev.RefKind) === String(kind) && String(prev.RefID) === String(refId)) return { same: prev };
  return { reuse: prev };
}

/* ── 🔴 THREE LAYERS AGAINST ONE SLIP PAYING TWICE (ผอ. 16 Nov 2026 — ships with the move) ─────────
 *
 * paySlipDupCheck_ above only ever looked at the bank's reference, and only when SlipOK itself said
 * 1012. Two holes were left:
 *   · SlipOK down / out of quota / unreadable photo → no ref at all → no check at all. The same
 *     screenshot could be attached to every bill in the house and each would land as SUBMITTED.
 *   · a ref we already hold, on a slip SlipOK objected to for another reason (1013 amount, 1014
 *     receiver) → never compared.
 *
 *   ① TransRef     — the bank's own id for one transfer. When BOTH sides have one it is final, in
 *                    both directions: same ref = same transfer; different refs = different transfers.
 *   ② FileHash     — SHA-256 of the image bytes. Identical bytes are the identical file. Checked
 *                    BEFORE SlipOK is asked, so a duplicate spends no quota and leaves no Drive file.
 *   ③ the transfer — amount + transfer date + minute + sender bank, all read off the slip by SlipOK.
 *                    Used ONLY when a ref is missing on one side: two real transfers of the same
 *                    amount in the same minute (twins' bills from one phone) carry different refs,
 *                    and ① has already said they are different.
 *
 * A row the admin REJECTED never blocks (the family may need to send it again), and neither does a
 * cash/manual record (its TransRef column holds the admin's note, not a bank reference).
 * The answer has the same shapes as before — same payable = a re-submit (hand back the record),
 * another payable = SLIP_ALREADY_USED, nothing = new. */
function paySlipB64_(p) {
  if (!p || !p.slipData) return '';
  var s = String(p.slipData); return s.indexOf(',') >= 0 ? s.split(',')[1] : s;
}
function paySlipHash_(b64) {
  if (!b64) return '';
  try {
    var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.base64Decode(b64));
    return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
  } catch (e) { return ''; }
}
function paySlipLiveRows_() {
  return readObjects_(paySlipsSheet_()).filter(function (s) {
    return String(s.Status || '') !== 'REJECTED' && String(s.Verified || '') !== 'MANUAL' && String(s.Method || '') !== 'cash';
  });
}
/** What one transfer paid in total — a combined payment spreads one transfer over several rows. */
function paySlipRowTotal_(rows, r) {
  if (r.SlipAmount !== '' && r.SlipAmount != null && Number(r.SlipAmount) > 0) return Number(r.SlipAmount);
  var g = String(r.SlipGroup || '');
  if (!g) return Number(r.Amount || 0);
  return rows.filter(function (x) { return String(x.SlipGroup || '') === g; })
    .reduce(function (a, x) { return a + Number(x.Amount || 0); }, 0);
}
function paySlipYmd_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, (typeof ssTz_ === 'function') ? ssTz_() : tz_(), 'yyyy-MM-dd');
  return paySlipTransDate_(v);
}
/**
 * The earlier slip this one IS, or null. { row, by: 'ref' | 'file' | 'data' }
 *   vr: paySlipVerify_'s result (may be empty — SlipOK unreachable) · hash: paySlipHash_ · amount: the
 *   transfer's amount (SlipOK's reading when it has one, else what the family typed).
 */
function paySlipFindSame_(vr, hash, amount, rows) {
  rows = rows || paySlipLiveRows_();
  var ref = String((vr && vr.ref) || '').trim(), hit;
  if (ref) {
    hit = rows.filter(function (s) { return String(s.TransRef || '').trim() === ref; })[0];
    if (hit) return { row: hit, by: 'ref' };
  }
  if (hash) {
    hit = rows.filter(function (s) { return String(s.FileHash || '') === hash; })[0];
    if (hit) return { row: hit, by: 'file' };
  }
  var d = vr && vr.transDate, t = vr && vr.transTime, bank = String((vr && vr.sendBank) || '').trim().toLowerCase();
  var amt = Math.round(Number(amount || 0) * 100) / 100;
  if (d && t && bank && amt > 0) {
    hit = rows.filter(function (s) {
      if (ref && String(s.TransRef || '').trim()) return false;          // both have refs → ① decided
      return paySlipYmd_(s.TransDate) === d
        && toHHmm_(s.TransTime) === t
        && String(s.SendBank || '').trim().toLowerCase() === bank
        && Math.abs(paySlipRowTotal_(rows, s) - amt) < 0.5;
    })[0];
    if (hit) return { row: hit, by: 'data' };
  }
  return null;
}
function paySlipUsedError_(found, ref) {
  var what = paySlipRefLabel_(found.row.RefKind, found.row.RefID);
  if (found.by === 'file') return apiError_('SLIP_ALREADY_USED',
    'ไฟล์สลิปนี้เคยแนบชำระ ' + what + ' ไปแล้ว — กรุณาแนบสลิปของการโอนครั้งนี้');
  if (found.by === 'data') return apiError_('SLIP_ALREADY_USED',
    'สลิปนี้มียอดเงิน วันเวลาที่โอน และธนาคารตรงกับสลิปที่เคยใช้ชำระ ' + what + ' ทุกอย่าง — ' +
    'ถ้าเป็นการโอนคนละครั้งจริง กรุณาติดต่อโรงเรียนเพื่อบันทึกให้');
  return apiError_('SLIP_ALREADY_USED',
    'สลิปใบนี้เคยใช้ชำระ ' + what + ' ไปแล้ว (เลขอ้างอิง ' + String(ref || '-') + ') — กรุณาแนบสลิปของการโอนครั้งนี้');
}

function paySlipRecord_(kind, refId, p) {
  var tgt = paySlipTarget_(kind, refId);
  if (!tgt) throw apiError_('NOT_FOUND', 'ไม่พบรายการ');
  /* 🔴 รายการนี้เป็นของบุตรหลานผู้ที่กำลังเรียกจริงหรือเปล่า — พบโดย tools/audit_system.js (R2) 2026-10-21
   *
   * ฟังก์ชันนี้คือตัวรับสลิปของ uploadSlip / payOT / payCharge / payPrepay ทั้งสี่เส้นทาง และ
   * **ไม่เคยตรวจเจ้าของรายการเลย** มีแต่ handlePayCombined (เส้นทางจ่ายรวมหลายรายการ) ที่ตรวจ
   * ด้วยบรรทัดเดียวกันนี้ — เส้นทางที่ใช้บ่อยที่สุดกลับเป็นเส้นทางที่ไม่มีด่าน
   *
   * ผลคือผู้ปกครองที่ล็อกอินอยู่ ส่ง billingId/otId/chargeId ของครอบครัวอื่นก็ได้ แล้วสลิปนั้น
   * จะถูกบันทึกเข้าไปในบิลของเด็กคนอื่น · paySlipRecompute_ จะปรับยอดค้างของครอบครัวนั้นตามไปด้วย
   *
   * 🔴 นี่คือ "เรื่องเงิน" และเป็นรูปแบบเดียวกับ listParents (2026-10-15) ทุกประการ:
   * ด่านที่ไม่มี ไม่ใช่ด่านที่ปฏิเสธ
   *
   * `if (uid && ...)` ตามแบบเดียวกับ handlePayCombined: applyIdentity_ ใส่ uid ให้ทุกเซสชันที่
   * ไม่ใช่แอดมิน ส่วนแอดมินผ่านได้ เพราะแอดมินบันทึกการชำระแทนครอบครัวได้อยู่แล้วโดยตั้งใจ */
  var _uid = p && (p.uid || p.lineUID) || '';
  if (_uid && !parentOwnsStudent_(_uid, tgt.studentId)) {
    throw apiError_('NO_PERMISSION', 'รายการนี้ไม่ใช่ของบุตรหลานท่าน');
  }
  var amt = Number(p.slipAmount || 0);
  var b64 = paySlipB64_(p), hash = paySlipHash_(b64);
  var isMine = function (r) { return String(r.RefKind) === String(kind) && String(r.RefID) === String(refId); };
  /* ② the same FILE — answered before SlipOK is asked or Drive is written (see paySlipFindSame_) */
  var found = hash ? paySlipFindSame_({}, hash, 0) : null;
  var vr = found ? { verified: String(found.row.Verified || ''), ref: String(found.row.TransRef || '') } : paySlipVerify_(p, tgt.due);
  /* ① ref, ③ the transfer — decided against OUR records, not SlipOK's memory */
  if (!found) found = paySlipFindSame_(vr, hash, Number(vr.slipAmount) > 0 ? Number(vr.slipAmount) : amt);
  if (found && !isMine(found.row)) throw paySlipUsedError_(found, vr.ref);
  var dup = found ? { same: found.row } : paySlipDupCheck_(vr, kind, refId);
  if (dup && dup.same) {
    // the same slip, for the same thing, again: the first one worked. Say so instead of failing —
    // the parent is almost always pressing again because the first reply never came back.
    var subm0 = paySlipSum_(kind, refId, ['SUBMITTED', 'CONFIRMED']);
    var conf0 = paySlipSum_(kind, refId, ['CONFIRMED']);
    return { ok: true, slipId: dup.same.SlipID, due: tgt.due, paidSoFar: subm0,
      outstanding: Math.max(0, tgt.due - conf0), amountMatch: subm0 >= tgt.due,
      verified: String(dup.same.Verified || ''), alreadySubmitted: true };
  }
  if (dup && dup.orphan) {
    // SlipOK has it, we do not. Take it, and leave the admin a reason rather than a bare code.
    vr.verified = 'NO:1012_NEW';
  }
  var drive = { url: '', fileId: '' };
  if (b64) drive = paySlipToDrive_(b64, p.slipName || ('slip-' + refId + '.jpg'));
  var slipId = 'SL-' + Date.now();
  var sh0 = paySlipsSheet_();
  ensureColumns_(sh0, ['TransDate', 'TransTime', 'Sender', 'Method', 'StatedDate', 'StatedTime', 'SendBank', 'FileHash', 'SlipAmount']);
  // When the slip cannot be read, all the school could see was when the FILE was attached — which is
  // not when the money moved. The parent states it, and we keep BOTH: the verified time still wins,
  // and the stated one is clearly marked as the family's own word rather than a bank fact.
  var statedDate = paySlipTransDate_(p.statedDate), statedTime = paySlipTransTime_(p.statedTime);
  appendObject_(sh0, { SlipID: slipId, RefKind: kind, RefID: refId, StudentID: tgt.studentId, Amount: amt,
    Url: drive.url, FileId: drive.fileId, Verified: vr.verified, TransRef: vr.ref, Receiver: vr.receiver,
    // the moment the money actually MOVED, read off the slip — not the moment the file was attached
    TransDate: vr.transDate || '', TransTime: vr.transTime || '', Sender: vr.sender || '', SendBank: vr.sendBank || '',
    StatedDate: statedDate, StatedTime: statedTime, FileHash: hash, SlipAmount: (Number(vr.slipAmount) > 0 ? Number(vr.slipAmount) : ''),
    Method: 'transfer', SubmittedDate: nowStr_(), Status: 'SUBMITTED' });
  recCacheBust_('PAYMENT_SLIPS');
  var submitted = paySlipSum_(kind, refId, ['SUBMITTED', 'CONFIRMED']);
  var confirmed = paySlipSum_(kind, refId, ['CONFIRMED']);
  // record the slip's actual transfer date (from SlipOK) as the payment date when we have it
  updateRow_(tgt.sheet, tgt.row, { Status: 'PENDING_VERIFY', SlipAmount: submitted, PaymentMethod: 'transfer', TransactionDate: vr.transDate || nowStr_() });
  paySlipBustTarget_(kind);
  return { ok: true, slipId: slipId, due: tgt.due, paidSoFar: submitted, outstanding: Math.max(0, tgt.due - confirmed), amountMatch: submitted >= tgt.due, verified: vr.verified };
}

// Audit (and optionally repair) bills wrongly marked fully PAID/PREPAID by the OLD prepay logic
// (before prepay was changed to cover TUITION ONLY). {apply:true} resets those bills so the current
// tuition-credit logic takes over (extras become due again). Admin-only. Read-only without apply.
function handlePrepayAudit(p) {
  p = p || {};
  var ss = getMainSpreadsheet_();
  var pps = readObjects_(sheet_(ss, 'PREPAYMENTS')).filter(function (x) { return String(x.Status) === 'PAID'; });
  var billSh = sheet_(ss, 'BILLING');
  var bills = readObjects_(billSh);
  var students = readObjects_(sheet_(ss, 'STUDENTS'));
  function sName(id) { for (var i = 0; i < students.length; i++) if (String(students[i].StudentID) === String(id)) return students[i].Nickname || students[i].Name || id; return id; }
  var flagged = [], repaired = 0;
  pps.forEach(function (pp) {
    var cov = pp.Covered; if (typeof cov === 'string') { try { cov = JSON.parse(cov); } catch (e) { cov = []; } }
    cov = (cov || []).map(function (m) { return String(m).slice(0, 7); });
    bills.forEach(function (b) {
      if (String(b.StudentID) === String(pp.StudentID) && cov.indexOf(String(b.Month).slice(0, 7)) >= 0 &&
          (String(b.VerifiedStatus) === 'PREPAID' || String(b.Status) === 'PAID')) {
        flagged.push({ student: sName(pp.StudentID), prepayId: pp.PrepayID, month: String(b.Month).slice(0, 7),
          billingId: b.BillingID, status: b.Status, verified: b.VerifiedStatus, amount: Number(b.Amount || 0) });
        // repair ONLY the bug's marker (VerifiedStatus PREPAID); never touch a bill the family truly paid.
        if (p.apply && String(b.VerifiedStatus) === 'PREPAID') { updateRow_(billSh, b._row, { Status: 'UNPAID', VerifiedStatus: '', PaidDate: '' }); repaired++; }
      }
    });
  });
  if (p.apply) recCacheBust_('BILLING');
  return { prepaysPaid: pps.length, flaggedBills: flagged.length, repaired: repaired, applied: !!p.apply, items: flagged.slice(0, 200) };
}

/**
 * ONE transfer slip paying several siblings' bills. The ticked bills are summed; the slip amount MUST
 * equal that total, else AMOUNT_MISMATCH (the client shows a red overlay and blocks). The slip image is
 * uploaded to Drive ONCE and every bill gets its own PAYMENT_SLIPS row (its share) sharing a SlipGroup,
 * so Admin sees they are one transfer. Every bill's student must belong to the caller (parentOwnsStudent_).
 * payload: { bills:[billingId…], slipAmount, slipName, slipData, qrData? }  (uid injected by applyIdentity_)
 */
function handlePayCombined(p, opts) {
  p = p || {};
  // items: [{kind:'bill'|'charge'|'ot', id}] (legacy: p.bills = bill ids)
  var list = Array.isArray(p.items) ? p.items : ((p.bills || []).map(function (id) { return { kind: 'bill', id: id }; }));
  list = list.filter(function (x) { return x && x.id; });
  if (!list.length) throw apiError_('BAD_INPUT', 'ยังไม่ได้เลือกรายการ');
  var uid = p.uid || p.lineUID || '';
  var items = list.map(function (it) {
    var kind = it.kind || 'bill';
    var tgt = paySlipTarget_(kind, it.id);
    if (!tgt) throw apiError_('NOT_FOUND', 'ไม่พบรายการ ' + it.id);
    if (uid && !parentOwnsStudent_(uid, tgt.studentId)) throw apiError_('NO_PERMISSION', 'รายการนี้ไม่ใช่ของบุตรหลานท่าน');
    var confirmed = paySlipSum_(kind, it.id, ['CONFIRMED']);
    return { kind: kind, id: it.id, tgt: tgt, out: Math.max(0, tgt.due - confirmed) };
  });
  var total = Math.round(items.reduce(function (a, x) { return a + x.out; }, 0));
  var amt = Math.round(Number(p.slipAmount || 0));
  if (Math.abs(amt - total) > 0.5) throw apiError_('AMOUNT_MISMATCH', 'ยอดชำระ ฿' + amt + ' ไม่ตรงกับยอดรวมในระบบ ฿' + total);

  // verify it ONCE against the full total — after ② the same-file check, and before Drive
  var b64 = paySlipB64_(p), hash = paySlipHash_(b64);
  var found = hash ? paySlipFindSame_({}, hash, 0) : null;
  var vr = found ? { verified: String(found.row.Verified || ''), ref: String(found.row.TransRef || '') } : paySlipVerify_(p, total);
  if (!found) found = paySlipFindSame_(vr, hash, Number(vr.slipAmount) > 0 ? Number(vr.slipAmount) : total);
  if (found) {
    /* a re-submit only when it is the SAME SET of items. "Any item matches" (the rule before
     * 2026-11-16) let a slip that paid BIL-3 alone come back as BIL-3 + BIL-4 and be answered
     * "already received" — while BIL-4 was left looking paid by nobody, and the family told it was. */
    var key = function (k, id) { return String(k) + '|' + String(id); };
    var g0 = String(found.row.SlipGroup || '');
    var prevSet = (g0 ? paySlipLiveRows_().filter(function (r) { return String(r.SlipGroup || '') === g0; }) : [found.row])
      .map(function (r) { return key(r.RefKind, r.RefID); }).sort().join(',');
    var mine0 = prevSet === items.map(function (x) { return key(x.kind, x.id); }).sort().join(',');
    if (!mine0) throw paySlipUsedError_(found, vr.ref);
    return { ok: true, groupId: String(found.row.SlipGroup || ''), total: total, count: items.length, alreadySubmitted: true };
  }
  /* THE SAME RULE AS THE SINGLE-ITEM PATH, and it has to be here too or one slip would be refused on
   * one screen and accepted on the other. A combined payment writes one row PER ITEM, all sharing
   * this slip's ref — so "we already hold this ref" is checked against the FIRST of them, and a
   * re-submit is answered with the group that was already recorded rather than a second set of rows. */
  var prev = (String(vr.verified || '').indexOf('NO:1012') === 0) ? paySlipByRef_(vr.ref) : null;
  if (prev) {
    var mine = items.some(function (x) {
      return String(prev.RefKind) === String(x.kind) && String(prev.RefID) === String(x.id); });
    if (!mine) throw apiError_('SLIP_ALREADY_USED',
      'สลิปใบนี้เคยใช้ชำระ ' + paySlipRefLabel_(prev.RefKind, prev.RefID) + ' ไปแล้ว (เลขอ้างอิง ' +
      String(vr.ref || '-') + ') — กรุณาแนบสลิปของการโอนครั้งนี้');
    return { ok: true, groupId: String(prev.SlipGroup || ''), total: total, count: items.length, alreadySubmitted: true };
  }
  if (String(vr.verified || '').indexOf('NO:1012') === 0) vr.verified = 'NO:1012_NEW';
  var drive = { url: '', fileId: '' };
  if (b64) drive = paySlipToDrive_(b64, p.slipName || ('slip-combined.jpg'));
  var groupId = 'SG-' + Date.now();
  var sh = paySlipsSheet_();
  ensureColumns_(sh, ['SlipGroup', 'TransDate', 'TransTime', 'StatedDate', 'StatedTime', 'Sender', 'SendBank', 'FileHash', 'SlipAmount']);
  // what the parent said about when they transferred — the same fields as a single-item slip
  var statedDate = paySlipTransDate_(p.statedDate), statedTime = paySlipTransTime_(p.statedTime);
  var names = [];
  var seen = {};
  items.forEach(function (x, i) {
    appendObject_(sh, { SlipID: 'SL-' + Date.now() + '-' + i, RefKind: x.kind, RefID: x.id, StudentID: x.tgt.studentId, Amount: x.out,
      Url: drive.url, FileId: drive.fileId, Verified: vr.verified, TransRef: vr.ref, Receiver: vr.receiver, TransDate: vr.transDate || '', TransTime: vr.transTime || '', Sender: vr.sender || '', SendBank: vr.sendBank || '',
      StatedDate: statedDate, StatedTime: statedTime, FileHash: hash, SlipAmount: (Number(vr.slipAmount) > 0 ? Number(vr.slipAmount) : ''),
      SubmittedDate: nowStr_(), Status: 'SUBMITTED', SlipGroup: groupId });
    var submitted = paySlipSum_(x.kind, x.id, ['SUBMITTED', 'CONFIRMED']);
    updateRow_(x.tgt.sheet, x.tgt.row, { Status: 'PENDING_VERIFY', SlipAmount: submitted, PaymentMethod: 'transfer', TransactionDate: vr.transDate || nowStr_() });
    if (!seen[x.tgt.studentId]) { seen[x.tgt.studentId] = 1;
      var st = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'), function (s) { return String(s.StudentID) === String(x.tgt.studentId); });
      names.push(st ? (st.Nickname || st.Name || x.tgt.studentId) : x.tgt.studentId); }
  });
  recCacheBust_('PAYMENT_SLIPS'); recCacheBust_('BILLING'); recCacheBust_('OT_DAILY'); recCacheBust_('STUDENT_CHARGES');
  // the admin's own attach (handleAdminAttachSlip) does not ring the admins' bell about itself.
  // opts is a second ARGUMENT, never a payload field — a family cannot switch the notice off.
  if (!(opts && opts.quiet)) try { notifyAdmins_('💳 สลิปรวม ' + names.length + ' คน (' + names.join(', ') + ') · ' + items.length + ' รายการ · ฿' + total + ' — รอตรวจสอบ', { kind: 'combined_slip' }); } catch (e) {}
  return { ok: true, groupId: groupId, total: total, count: items.length };
}

/**
 * 📎 THE ADMIN ATTACHES THE FAMILY'S SLIP (ผอ. 18/12/26).
 *
 * "บางทีอยากจะอำนวยความสะดวกให้ผู้ปกครองที่ส่งสลิปมาในกลุ่มไลน์" — the family sent the slip to the
 * school's LINE group instead of the app. Until now the admin's only door was recordCashPayment, which
 * takes the admin's word and checks nothing. This takes the IMAGE and puts it through exactly what a
 * family's own upload goes through:
 *   · handlePayCombined — the three duplicate layers (ref · file hash · transfer), SlipOK asked once
 *     against the TOTAL of the ticked items, the image to Drive, one row per item;
 *   · then, ONLY when SlipOK answered YES (a real transfer, to the school's account, for exactly that
 *     total, not seen before), each row is confirmed — paid, dated the day the money MOVED.
 * Anything else — SlipOK objected, or could not look (quota, outage) — is left SUBMITTED, in the same
 * queue as a family's slip, with SlipOK's reason on it. Nothing is paid on the admin's word here.
 *
 * One child per slip (the ผอ.'s choice): items must all belong to the same student.
 * An item that already has a DIFFERENT slip waiting is refused — confirming both would take the money
 * twice; that slip is confirmed or rejected first. Same file again = a re-submit, handled upstream.
 * payload: { items:[{kind,id}], slipData, slipName?, staffId } — admin only (Code.gs ADMIN_ONLY). */
function handleAdminAttachSlip(p) {
  p = p || {};
  var list = (Array.isArray(p.items) ? p.items : []).filter(function (x) { return x && x.id; })
    .map(function (x) { return { kind: String(x.kind || 'bill'), id: String(x.id) }; });
  if (!list.length) throw apiError_('BAD_INPUT', 'ยังไม่ได้เลือกรายการ');
  var b64 = paySlipB64_(p);
  if (!b64) throw apiError_('BAD_INPUT', 'ยังไม่ได้แนบรูปสลิป');
  var hash = paySlipHash_(b64);
  var live = paySlipLiveRows_(), sid = '', total = 0;
  list.forEach(function (it) {
    if (['bill', 'ot', 'charge'].indexOf(it.kind) < 0) throw apiError_('BAD_INPUT', 'ประเภทรายการไม่ถูกต้อง');
    var tgt = paySlipTarget_(it.kind, it.id);
    if (!tgt) throw apiError_('NOT_FOUND', 'ไม่พบรายการ ' + it.id);
    if (sid && String(tgt.studentId) !== sid) throw apiError_('BAD_INPUT', 'สลิปหนึ่งใบเลือกได้เฉพาะรายการของนักเรียนคนเดียวกัน');
    sid = String(tgt.studentId);
    if (String(tgt.obj.Status || '').toUpperCase() === 'CANCELLED') throw apiError_('BAD_INPUT', paySlipRefLabel_(it.kind, it.id) + ' ถูกยกเลิกแล้ว');
    var other = live.filter(function (r) { return String(r.RefKind) === it.kind && String(r.RefID) === it.id
      && String(r.Status || '') === 'SUBMITTED' && String(r.FileHash || '') !== hash; });
    if (other.length) throw apiError_('HAS_PENDING_SLIP', paySlipRefLabel_(it.kind, it.id) +
      ' มีสลิปอีกใบรอตรวจอยู่แล้ว — ยืนยันหรือปฏิเสธสลิปนั้นก่อน');
    total += Math.max(0, tgt.due - paySlipSum_(it.kind, it.id, ['CONFIRMED']));
  });
  total = Math.round(total * 100) / 100;
  if (!(total > 0)) throw apiError_('ALREADY_PAID', 'รายการที่เลือกชำระครบแล้ว');

  var r = handlePayCombined({ items: list, slipAmount: total, slipData: p.slipData, qrData: p.qrData,
    slipName: p.slipName || ('slip-admin-' + sid + '.jpg') }, { quiet: true });

  // the rows this slip now holds for the ticked items — new ones, or the earlier upload of the same file
  var want = {}; list.forEach(function (it) { want[it.kind + '|' + it.id] = 1; });
  var mine = paySlipLiveRows_().filter(function (row) {
    return want[String(row.RefKind) + '|' + String(row.RefID)]
      && ((r.groupId && String(row.SlipGroup || '') === String(r.groupId)) || (hash && String(row.FileHash || '') === hash));
  });
  var verified = mine.length ? String(mine[0].Verified || '') : '';
  var transDate = mine.length ? paySlipYmd_(mine[0].TransDate) : '';
  var confirmed = 0;
  if (verified === 'YES') {
    mine.forEach(function (row) {
      if (String(row.Status || '') !== 'SUBMITTED') return;
      handleConfirmSlip({ slipId: row.SlipID, paidDate: transDate || dateStr_(new Date()) });
      confirmed++;
    });
  }
  var paid = verified === 'YES' && mine.every(function (row) { return String(row.Status || '') === 'CONFIRMED' || String(row.Status || '') === 'SUBMITTED'; });
  try { logAudit(p.staffId || 'admin', 'ADMIN_SLIP', 'PAYMENT_SLIPS', sid + ' ' + list.map(function (x) { return x.kind + ':' + x.id; }).join(',') +
    ' ฿' + total + ' SlipOK=' + (verified || '-') + (paid ? ' → PAID' : ' → รอตรวจ')); } catch (e) {}
  return { ok: true, studentId: sid, total: total, count: list.length, verified: verified, paid: paid,
    confirmed: confirmed, transDate: transDate, alreadySubmitted: !!r.alreadySubmitted, groupId: r.groupId || '' };
}

/**
 * The same selection, paid in CASH at the school. payload: { items:[{kind,id}], amount, paidDate }
 *
 * Money changes hands at the door as often as it goes through the bank, and a parent had no way to
 * say so — they were shown a QR for something they had already handed over, and the school had to
 * remember it by hand. This records what a slip records, minus the slip: one row per item, the
 * amount, and THE DAY THE MONEY WAS HANDED OVER (a parent may be telling us on Monday about Friday).
 *
 * It is NOT marked paid. It lands as PENDING_VERIFY with Method=cash and waits for someone at the
 * school to confirm they have the money — "paid" on the parent's word alone would leave a hole in
 * the accounts that nobody would notice. The amount must match the total exactly, the same rule a
 * transfer follows, so cash is not a way around it.
 */
function handlePayCombinedCash(p) {
  p = p || {};
  var list = (Array.isArray(p.items) ? p.items : []).filter(function (x) { return x && x.id; });
  if (!list.length) throw apiError_('BAD_INPUT', 'ยังไม่ได้เลือกรายการ');
  var uid = p.uid || p.lineUID || '';
  var items = list.map(function (it) {
    var kind = it.kind || 'bill';
    var tgt = paySlipTarget_(kind, it.id);
    if (!tgt) throw apiError_('NOT_FOUND', 'ไม่พบรายการ ' + it.id);
    if (uid && !parentOwnsStudent_(uid, tgt.studentId)) throw apiError_('NO_PERMISSION', 'รายการนี้ไม่ใช่ของบุตรหลานท่าน');
    var confirmed = paySlipSum_(kind, it.id, ['CONFIRMED']);
    return { kind: kind, id: it.id, tgt: tgt, out: Math.max(0, tgt.due - confirmed) };
  });
  var total = Math.round(items.reduce(function (a, x) { return a + x.out; }, 0));
  var amt = Math.round(Number(p.amount || 0));
  if (Math.abs(amt - total) > 0.5) throw apiError_('AMOUNT_MISMATCH', 'ยอดชำระ ฿' + amt + ' ไม่ตรงกับยอดรวมในระบบ ฿' + total);
  var today = dateStr_(new Date());
  var paidOn = paySlipTransDate_(p.paidDate) || today;
  if (paidOn > today) throw apiError_('BAD_INPUT', 'วันที่ชำระต้องไม่เป็นวันในอนาคต');

  var groupId = 'CG-' + Date.now();
  var sh = paySlipsSheet_();
  ensureColumns_(sh, ['SlipGroup', 'TransDate', 'TransTime', 'StatedDate', 'StatedTime', 'Method']);
  var names = [], seen = {};
  items.forEach(function (x, i) {
    appendObject_(sh, { SlipID: 'SL-' + Date.now() + '-' + i, RefKind: x.kind, RefID: x.id, StudentID: x.tgt.studentId, Amount: x.out,
      Url: '', FileId: '', Verified: '', TransRef: '', Receiver: '',
      // no slip to read, so the day the parent names IS the payment date
      TransDate: paidOn, TransTime: '', StatedDate: paidOn, StatedTime: '', Method: 'cash',
      SubmittedDate: nowStr_(), Status: 'SUBMITTED', SlipGroup: groupId });
    var submitted = paySlipSum_(x.kind, x.id, ['SUBMITTED', 'CONFIRMED']);
    updateRow_(x.tgt.sheet, x.tgt.row, { Status: 'PENDING_VERIFY', SlipAmount: submitted, PaymentMethod: 'cash', TransactionDate: paidOn });
    if (!seen[x.tgt.studentId]) { seen[x.tgt.studentId] = 1;
      var st = findObject_(sheet_(getMainSpreadsheet_(), 'STUDENTS'), function (s) { return String(s.StudentID) === String(x.tgt.studentId); });
      names.push(st ? (st.Nickname || st.Name || x.tgt.studentId) : x.tgt.studentId); }
  });
  recCacheBust_('PAYMENT_SLIPS'); recCacheBust_('BILLING'); recCacheBust_('OT_DAILY'); recCacheBust_('STUDENT_CHARGES');
  // the admin MUST be told: unlike a transfer, there is no bank record to find this later
  try { notifyAdmins_('💵 แจ้งชำระเงินสด ' + names.length + ' คน (' + names.join(', ') + ') · ' +
    items.length + ' รายการ · ฿' + total + ' · ชำระวันที่ ' + paidOn + ' — รอตรวจสอบ', { kind: 'cash_payment' }); } catch (e) {}
  return { ok: true, groupId: groupId, total: total, count: items.length, paidDate: paidOn, method: 'cash' };
}

function handleUploadSlip(p) { return paySlipRecord_('bill', p.billingId, p); }
function handlePayOT(p) { return paySlipRecord_('ot', p.otId, p); }
function handlePayCharge(p) { return paySlipRecord_('charge', p.chargeId, p); }
function handlePayPrepay(p) { return paySlipRecord_('prepay', p.prepayId, p); }

/**
 * Admin records money received OUTSIDE the app — cash at the desk, or a transfer already seen in the
 * bank — against any payable. It becomes a CONFIRMED slip row with no image, so the outstanding
 * balance drops at once and it appears in the payment history like every other payment.
 *
 * This is what lets a mixed payment reconcile: the enrolment fee paid in cash is recorded here, so
 * the slip the parent uploads only has to cover what is genuinely left.
 */
function handleRecordCashPayment(p) {
  p = p || {};
  var kind = String(p.kind || '');
  var tgt = paySlipTarget_(kind, p.refId);
  if (!tgt) throw apiError_('NOT_FOUND', 'ไม่พบรายการที่จะรับชำระ');
  var amt = Math.round((Number(p.amount) || 0) * 100) / 100;
  if (!(amt > 0)) throw apiError_('BAD_INPUT', 'ระบุจำนวนเงินที่รับมา');
  var already = paySlipSum_(kind, p.refId, ['CONFIRMED']);
  if (already + amt > tgt.due + 0.5) {
    throw apiError_('OVERPAY', 'รับชำระเกินยอด — ค้างอยู่ ' + Math.max(0, tgt.due - already) + ' บาท');
  }
  var sh = paySlipsSheet_();
  try { ensureColumns_(sh, ['SlipGroup', 'TransDate', 'Method']); } catch (e) {}
  var when = String(p.date || dateStr_(new Date())).slice(0, 10);
  var method = String(p.method || 'cash');
  appendObject_(sh, {
    SlipID: 'SL-' + Date.now() + '-' + Math.floor(Math.random() * 10000),
    RefKind: kind, RefID: p.refId, StudentID: tgt.studentId, Amount: amt,
    Url: '', FileId: '', Verified: 'MANUAL', TransRef: p.note || '',
    Receiver: p.adminName || 'admin', SubmittedDate: nowStr_(), TransDate: when,
    Status: 'CONFIRMED', SlipGroup: '', Method: method
  });
  paySlipRecompute_(kind, p.refId, when);
  try { logAudit(p.adminId || 'admin', 'CASH_PAYMENT', String(kind).toUpperCase(), p.refId + ' ' + amt); } catch (e) {}
  var confirmed = paySlipSum_(kind, p.refId, ['CONFIRMED']);
  return { ok: true, kind: kind, refId: p.refId, amount: amt, due: tgt.due,
    paidSoFar: confirmed, outstanding: Math.max(0, tgt.due - confirmed) };
}

/**
 * Admin deletes a payment record that has NO slip image — a double-tap that left an empty entry, or
 * a cash receipt entered by mistake. A row WITH a slip is evidence and is never deleted here; reject
 * it instead, which keeps the image and the audit trail. Recomputes the balance afterwards.
 */
function handleDeleteSlip(p) {
  p = p || {};
  var sh = paySlipsSheet_();
  var sl = findObject_(sh, function (x) { return String(x.SlipID) === String(p.slipId); });
  if (!sl) throw apiError_('NOT_FOUND', 'ไม่พบรายการชำระ');
  if (sl.Url) throw apiError_('HAS_SLIP', 'รายการนี้มีสลิปแนบอยู่ — ใช้ปุ่มปฏิเสธสลิปแทนการลบ');
  var kind = String(sl.RefKind), refId = sl.RefID, amt = Number(sl.Amount || 0);
  // กฎเดียวกับ handleRejectSlip — ลบสลิปที่ไม่ได้ทำให้รายการปิด ต้องไม่เปิดรายการนั้นกลับมาเป็นหนี้
  var prev = String(sl.Status || '').toUpperCase();
  var tgt = paySlipTarget_(kind, refId); var tst = tgt ? String(tgt.obj.Status || '').toUpperCase() : '';
  var keep = tst === 'CANCELLED' || (tst === 'PAID' && prev !== 'CONFIRMED');
  sh.deleteRow(sl._row);
  recCacheBust_('PAYMENT_SLIPS');
  if (!keep) paySlipRecompute_(kind, refId);
  try { logAudit(p.adminId || 'admin', 'SLIP_DELETE', 'PAYMENT_SLIPS', p.slipId + ' ' + amt); } catch (e) {}
  return { ok: true, kind: kind, refId: refId };
}

/**
 * Admin corrects an advance payment, IN PLACE.
 *  - not yet paid → months, discount and the start month (the amount is re-quoted)
 *  - already PAID → the START MONTH only. Which months a payment applies to does get entered wrong
 *    (a transfer made on 31 July belongs to August, not July) and is pure bookkeeping; re-pricing
 *    money that has already changed hands is not, and would turn a settled family into a debtor.
 */
function handleEditPrepay(p) {
  p = p || {};
  var ss = getMainSpreadsheet_();
  var sh = sheet_(ss, 'PREPAYMENTS');
  var pp = findObject_(sh, function (x) { return String(x.PrepayID) === String(p.prepayId); });
  if (!pp) throw apiError_('NOT_FOUND', 'ไม่พบรายการชำระล่วงหน้า');
  var paid = String(pp.Status) === 'PAID';
  var curMonths = parseInt(pp.Months, 10) || 0;
  var curDisc = Number(pp.Discount) || 0;
  if (paid && ((p.months != null && (parseInt(p.months, 10) || 0) !== curMonths) ||
               (p.discount != null && p.discount !== '' && (Number(p.discount) || 0) !== curDisc))) {
    throw apiError_('ALREADY_PAID', 'รายการนี้ชำระแล้ว — แก้ได้เฉพาะเดือนที่มีผล ไม่สามารถแก้จำนวนเดือนหรือส่วนลด');
  }
  var months = (!paid && p.months != null) ? Math.max(1, parseInt(p.months, 10) || 0) : curMonths;
  var disc = (!paid && p.discount != null && p.discount !== '') ? Math.max(0, Math.min(100, Number(p.discount) || 0)) : curDisc;

  var cov = pp.Covered; if (typeof cov === 'string') { try { cov = JSON.parse(cov); } catch (e) { cov = []; } }
  var firstCovered = (cov && cov.length) ? String(cov[0]).slice(0, 7) : '';
  var start = String(p.startMonth || firstCovered || dateStr_(new Date())).slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(start)) throw apiError_('BAD_INPUT', 'ระบุเดือนที่เริ่มมีผล');

  var covered = [], y = parseInt(start.slice(0, 4), 10), mo = parseInt(start.slice(5, 7), 10);
  for (var i = 0; i < months; i++) { covered.push(y + '-' + ('0' + mo).slice(-2)); mo++; if (mo > 12) { mo = 1; y++; } }

  var patch = { Months: months, Discount: disc, Covered: JSON.stringify(covered) };
  if (!paid) {
    var st = findObject_(sheet_(ss, 'STUDENTS'), function (s) { return String(s.StudentID) === String(pp.StudentID); }) || {};
    var plans = []; try { plans = JSON.parse(getConfig_('Plans', '[]')); } catch (e) {}
    var plan = null; for (var j = 0; j < plans.length; j++) if (String(plans[j].id) === String(st.Plan)) plan = plans[j];
    var monthly = Number((plan && plan.price) || 0);
    if (!(monthly > 0)) throw apiError_('NO_PLAN_PRICE', 'นักเรียนคนนี้ยังไม่ได้ตั้งแพ็กเกจ/ราคาต่อเดือน');
    patch.Gross = monthly * months;
    patch.Amount = Math.round(patch.Gross * (100 - disc) / 100);
  }
  updateRow_(sh, pp._row, patch);
  recCacheBust_('PREPAYMENTS');
  try { logAudit(p.adminId || 'admin', 'PREPAY_EDIT', 'PREPAYMENTS', p.prepayId + ' ' + covered[0] + '–' + covered[covered.length - 1]); } catch (e) {}
  return { ok: true, prepayId: p.prepayId, months: months, discount: disc, covered: covered,
    amount: patch.Amount != null ? patch.Amount : Number(pp.Amount || 0) };
}

/**
 * Admin removes an advance-payment entry the parent created twice and never paid. In place — going
 * through the engine would rewrite the whole PREPAYMENTS collection, which this project does not do.
 * Refuses anything already paid, or anything with a slip against it: that is a real payment.
 */
function handleCancelPrepay(p) {
  p = p || {};
  var sh = sheet_(getMainSpreadsheet_(), 'PREPAYMENTS');
  var pp = findObject_(sh, function (x) { return String(x.PrepayID) === String(p.prepayId); });
  if (!pp) throw apiError_('NOT_FOUND', 'ไม่พบรายการชำระล่วงหน้า');
  if (String(pp.Status) === 'PAID') throw apiError_('ALREADY_PAID', 'รายการนี้ชำระแล้ว — ลบไม่ได้');
  var slips = readObjects_(paySlipsSheet_()).filter(function (s) {
    return String(s.RefKind) === 'prepay' && String(s.RefID) === String(p.prepayId) && String(s.Status) !== 'REJECTED';
  });
  if (slips.length) throw apiError_('HAS_SLIP', 'รายการนี้มีสลิปแนบอยู่ — ปฏิเสธสลิปก่อนจึงจะลบได้');
  sh.deleteRow(pp._row);
  recCacheBust_('PREPAYMENTS');
  try { logAudit(p.adminId || 'admin', 'PREPAY_DELETE', 'PREPAYMENTS', p.prepayId + ' ' + (pp.Amount || '')); } catch (e) {}
  return { ok: true, prepayId: p.prepayId };
}

/**
 * Is SlipOK actually reachable, and what does it say about the slips we already hold?
 * Admin-only diagnostic — answers "is verification working?" without uploading anything.
 */
/**
 * ASK SLIPOK WHETHER IT IS STILL GOOD. Separated from handleSlipDiag (2026-10-13) because the watch
 * below needs exactly the same answer, and two copies of a question about the school's money is two
 * chances to ask it differently.
 *
 * SlipOK's own /quota endpoint is the right probe: it consumes nothing, and it answers the two
 * questions the school actually has — is the package still valid (endDate), and how many slips are
 * left. It also separates the failure modes, which a dummy-slip POST cannot: a wrong BRANCH fails at
 * 1001 before auth, a wrong KEY at 1002, an unpaid package at 1003/1015.
 */
function slipOkProbe_() {
  var url = getConfig_('SlipOK_Url', ''), key = getConfig_('SlipOK_ApiKey', '');
  if (!url || !key) return { checked: false };
  try {
    var res = UrlFetchApp.fetch(String(url).replace(/\/+$/, '') + '/quota', {
      method: 'get', headers: { 'x-authorization': key }, muteHttpExceptions: true
    });
    var http = res.getResponseCode();
    var body = {}; try { body = JSON.parse(res.getContentText()); } catch (e) {}
    var code = body.code || null, msg = String(body.message || '');
    var q = body.data || {};
    var alive = (http === 200 && body.success === true);
    return { checked: true, http: http, code: code, message: msg, alive: alive,
      // which of the two values is wrong decides what the admin has to go and fetch
      badBranch: code === 1001, badKey: code === 1002, expired: code === 1003 || code === 1004 || code === 1015,
      quota: (q.quota != null ? Number(q.quota) : null),
      overQuota: (q.overQuota != null ? Number(q.overQuota) : null),
      endDate: String(q.endDate || ''),
      // the two things needed to compare against the SlipOK dashboard
      branch: String(url).replace(/\/+$/, '').split('/').pop(),
      keyTail: key.length > 4 ? ('••••' + key.slice(-4)) : '••••' };
  } catch (e) {
    return { checked: true, alive: false, message: 'ติดต่อ SlipOK ไม่ได้: ' + String(e), branch: '', keyTail: '' };
  }
}

/* ── ⏰ THE SLIPOK WATCH ─────────────────────────────────────────────────────────────────────────
 *
 * Asked 2026-10-13: "ระบบสามารถต่ออายุ SlipOK เองได้ไหม หรือมีการแจ้งเตือนทุกวันที่ 7 ของทุกเดือน".
 *
 * Renewing is a PAYMENT and is deliberately not automated — a school system should not be able to
 * spend the school's money. The reminder is, and it is driven by the real `endDate` rather than a
 * day of the month, for two reasons the school would otherwise discover the hard way:
 *
 *   · the 7th is a date we chose. `endDate` is the date SlipOK will actually stop. Renew once a
 *     fortnight early or a week late and the 7th is wrong from then on, silently and for ever.
 *   · a package can run out of SLIPS before it runs out of days, and that fails exactly the same
 *     way — every parent's transfer rejected — on a date no calendar could have predicted.
 *
 * 🔴 AND IT IS SILENT WHEN THERE IS NOTHING TO SAY. A notice that arrives every month whether or
 * not anything is wrong is a notice that stops being read, and the one month it matters it will be
 * skimmed past with the other eleven. This speaks only when an answer has changed something.
 *
 * Channel: the admin's 🔔 in-app bell, by the school's own instruction ("แจ้งเตือน Admin ส่งทาง
 * Notification App"). NOT routed through notifyAdmins_, which would also push LINE and is governed
 * by the admin.approval topic switch — this is an alarm about the school's own money plumbing, and
 * burying it behind a switch that is currently OFF is how the thing it warns about goes unnoticed.
 */
var SLIPOK_WARN_DAYS_ = 14;      // start warning this many days before the package ends
var SLIPOK_URGENT_DAYS_ = 7;     // ...and say so more loudly inside this many
var SLIPOK_LOW_QUOTA_ = 50;      // slips remaining that counts as nearly out

function slipOkExpiryCheck_() {
  if (typeof freezeSkip_ === 'function' && freezeSkip_('slipOkExpiryCheck_')) return;      // 🧊 WRITE_FREEZE (src/Freeze.gs)
  try {
    var live = slipOkProbe_();
    if (!live.checked) return { checked: false };   // not configured — nothing to watch
    var msg = slipOkWarning_(live, new Date());
    if (!msg) return { checked: true, warned: false };
    // category 'system', not 'approval': there is nothing to approve, and the bell groups by category
    if (typeof inboxAdd_ === 'function') inboxAdd_('system', msg, '');
    return { checked: true, warned: true, text: msg };
  } catch (e) {
    try { Logger.log('slipOkExpiryCheck_ ' + (e && e.stack || e)); } catch (x) {}
    return { checked: false, error: String(e) };
  }
}

/**
 * The whole decision, as a pure function of the probe and today — so it can be tested without a
 * network, which is the only way a warning about money gets tested at all.
 * Returns the message to show, or '' when there is nothing worth saying.
 */
function slipOkWarning_(live, now) {
  if (!live || !live.checked) return '';
  var head = '💳 ตรวจสอบสลิปอัตโนมัติ (SlipOK)';
  // ---- already broken: say what to go and fix, because the three causes need different actions
  if (live.badBranch) return head + '\n🔴 รหัสสาขาไม่ถูกต้อง — ระบบตรวจสลิปอัตโนมัติไม่ทำงาน · ตรวจรหัสสาขาในหน้าตั้งค่า';
  if (live.badKey) return head + '\n🔴 API Key ไม่ถูกต้อง — ระบบตรวจสลิปอัตโนมัติไม่ทำงาน · ตรวจ API Key ในหน้าตั้งค่า';
  if (live.expired) return head + '\n🔴 แพ็กเกจหมดอายุแล้ว — สลิปที่ผู้ปกครองส่งเข้ามาจะไม่ถูกตรวจอัตโนมัติ · ต่ออายุที่ SlipOK';
  if (!live.alive) return head + '\n🔴 ติดต่อ SlipOK ไม่ได้ — สลิปจะไม่ถูกตรวจอัตโนมัติจนกว่าจะติดต่อได้'
    + (live.message ? ('\n' + String(live.message).slice(0, 120)) : '');
  // ---- still working: warn only when something is running out
  var lines = [];
  var days = slipOkDaysLeft_(live.endDate, now);
  if (days != null && days <= SLIPOK_WARN_DAYS_) {
    lines.push((days <= SLIPOK_URGENT_DAYS_ ? '🟠' : '🟡') + ' แพ็กเกจเหลืออีก ' + days + ' วัน (หมดอายุ ' + live.endDate + ')');
  }
  if (live.quota != null && live.quota <= SLIPOK_LOW_QUOTA_) {
    lines.push('🟡 โควตาตรวจสลิปเหลือ ' + live.quota + ' ใบ');
  }
  if (!lines.length) return '';
  return head + '\n' + lines.join('\n') + '\nต่ออายุก่อนหมด เพื่อให้สลิปของผู้ปกครองยังถูกตรวจอัตโนมัติ';
}

/** Whole days from `now` to an endDate, or null when SlipOK did not give one we can read.
 *  Both sides are flattened to the school's own calendar day: a package ending today is 0, not -0.4
 *  because the probe happened to run in the afternoon. */
function slipOkDaysLeft_(endDate, now) {
  var s = String(endDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  var end = new Date(s + 'T00:00:00');
  if (isNaN(end)) return null;
  var today = new Date(dateStr_(now || new Date()) + 'T00:00:00');
  if (isNaN(today)) return null;
  return Math.round((end - today) / 86400000);
}

function handleSlipDiag(p) {
  var url = getConfig_('SlipOK_Url', ''), key = getConfig_('SlipOK_ApiKey', '');
  var rows = readObjects_(paySlipsSheet_());
  var counts = { total: rows.length, verified: 0, rejected: 0, unchecked: 0, manual: 0 };
  var byCode = {};
  rows.forEach(function (s) {
    var v = String(s.Verified || '');
    if (v.slice(0, 3) === 'YES') counts.verified++;
    else if (v === 'MANUAL') counts.manual++;
    else if (v.slice(0, 2) === 'NO') { counts.rejected++; var c = v.slice(3) || '?'; byCode[c] = (byCode[c] || 0) + 1; }
    else counts.unchecked++;
  });
  // Having a URL and a key configured is NOT the same as the service working. An expired package or
  // a wrong branch id used to read here as "connected and running normally" while every single slip
  // was being rejected — so actually ask SlipOK, with log:false so the probe consumes nothing.
  var live = slipOkProbe_();
  // ...and whether the parent-side pre-check is on, so the tick on that screen shows the truth
  // rather than defaulting to ticked every time the screen is drawn
  var preCheck = slipOkPreCheckOn_();
  /* "Is it checking?" cannot be answered by a total. 49 slips and 0 genuine reads the same whether
   * verification has never run or whether it ran and objected to all 49 — and the quota sitting at
   * its full number says only that nothing has been charged against THIS package, which is also what
   * you would see if simply no one had paid by transfer since it was bought. The last few slips, with
   * the day they arrived and what SlipOK said about each, separate those cases at a glance.
   * A cash row has no verdict by design (there is no slip to read) and is labelled as such. */
  var recent = rows.slice(-6).reverse().map(function (s) {
    var v = String(s.Verified || '');
    return { date: String(s.SubmittedDate || '').slice(0, 16), kind: String(s.RefKind || ''),
      amount: Number(s.Amount || 0), method: String(s.Method || 'transfer'),
      verdict: v.slice(0, 3) === 'YES' ? 'YES' : (v === 'MANUAL' ? 'MANUAL' : (v.slice(0, 2) === 'NO' ? v : '')),
      // the bank's own reference for the transfer. It is the ONLY thing that says whether two slips
      // are the same slip, and it has been stored since the beginning without ever being shown.
      ref: String(s.TransRef || ''), hasImage: !!s.Url };
  });

  /* IS "ส่งซ้ำ" OUR PROBLEM OR SLIPOK'S? Asked 2026-08-30, and until now unanswerable from any
   * screen — the report said 70 slips rejected and gave no way to tell WHICH of two very different
   * situations it was:
   *
   *   every rejected slip carries a DIFFERENT ref  → each is a genuinely different transfer that
   *       SlipOK is nevertheless calling a duplicate. That is the service or its configuration, not
   *       this app, and no amount of changing our code would fix it.
   *   the same ref appears again and again          → we are sending one slip to SlipOK more than
   *       once, and the fault is ours.
   *
   * A combined payment legitimately writes one row per item sharing one ref, so those are counted
   * separately — otherwise every family paying two bills at once would look like a duplicate.
   */
  var byRef = {}, noRef = 0, groupOf = {};
  rows.forEach(function (s) {
    var r = String(s.TransRef || '').trim();
    if (!r) { noRef++; return; }
    byRef[r] = (byRef[r] || 0) + 1;
    var g = String(s.SlipGroup || '');
    (groupOf[r] = groupOf[r] || {})[g] = 1;
  });
  var refKeys = Object.keys(byRef);
  // a ref used more than once ACROSS DIFFERENT submissions — one combined payment is not a repeat
  var repeats = refKeys.filter(function (r) { return byRef[r] > 1 && Object.keys(groupOf[r]).length > 1; });
  var refs = {
    withRef: refKeys.length, noRef: noRef,
    distinct: refKeys.length, repeated: repeats.length,
    // enough to check two of them against the bank app, and no more than that
    examples: repeats.slice(0, 3).map(function (r) { return { ref: r, times: byRef[r] }; })
  };
  return {
    configured: !!(url && key),
    working: !!live.alive,
    live: live,
    recent: recent,
    refs: refs,
    // Whether an undo is available at all. The key itself is never returned — only that one exists.
    hasPrevKey: !!getConfig_('SlipOK_ApiKeyPrev', ''),
    preCheck: preCheck,          // the quota lever — see SlipOK_PreCheck in Config.gs
    url: url ? String(url).replace(/\/[^/]*$/, '/…') : '',
    counts: counts,
    byCode: Object.keys(byCode).map(function (c) { return { code: c, count: byCode[c] }; })
      .sort(function (a, b) { return b.count - a.count; })
  };
}

function handleConfirmSlip(p) {
  var sh = paySlipsSheet_();
  var sl = findObject_(sh, function (x) { return String(x.SlipID) === String(p.slipId); });
  if (!sl) throw apiError_('NOT_FOUND', 'ไม่พบสลิป');
  updateRow_(sh, sl._row, { Status: 'CONFIRMED' });
  recCacheBust_('PAYMENT_SLIPS');
  paySlipRecompute_(String(sl.RefKind), sl.RefID, p.paidDate);
  var confirmed = paySlipSum_(String(sl.RefKind), sl.RefID, ['CONFIRMED']);
  var tgt = paySlipTarget_(String(sl.RefKind), sl.RefID);
  return { ok: true, confirmed: confirmed, due: tgt ? tgt.due : 0, outstanding: tgt ? Math.max(0, tgt.due - confirmed) : 0 };
}

/**
 * 🔴 ปฏิเสธสลิป ห้ามเปิดรายการที่ปิดไปแล้วกลับมาเป็นหนี้ — เหตุผลเต็มอยู่ที่ rejectSlip ใน webapp/engine.js
 * สลิปที่ยังไม่เคยยืนยันไม่เคยทำให้รายการ PAID · รายการ CANCELLED ไม่ถูกสลิปแตะ
 * route นี้ shadow เอนจิน — กฎต้องอยู่ที่นี่ด้วย ไม่งั้นของจริงยังพังเหมือนเดิม */
function handleRejectSlip(p) {
  var sh = paySlipsSheet_();
  var sl = findObject_(sh, function (x) { return String(x.SlipID) === String(p.slipId); });
  if (!sl) throw apiError_('NOT_FOUND', 'ไม่พบสลิป');
  var prev = String(sl.Status || '').toUpperCase();
  var tgt = paySlipTarget_(String(sl.RefKind), sl.RefID);
  var tst = tgt ? String(tgt.obj.Status || '').toUpperCase() : '';
  var keep = tst === 'CANCELLED' || (tst === 'PAID' && prev !== 'CONFIRMED');
  updateRow_(sh, sl._row, { Status: 'REJECTED' });
  recCacheBust_('PAYMENT_SLIPS');
  if (!keep) paySlipRecompute_(String(sl.RefKind), sl.RefID, null);
  try { logAudit(p.adminId || 'admin', 'SLIP_REJECT', 'PAYMENT_SLIPS', String(p.slipId) + (keep ? (' kept ' + tst) : '')); } catch (e) {}
  return { ok: true, kept: keep };
}

// recompute a target's status from its confirmed/submitted slip totals (in-place, incl. cascades)
function paySlipRecompute_(kind, refId, paidDate) {
  var tgt = paySlipTarget_(kind, refId); if (!tgt) return;
  // รายการที่ยกเลิกแล้ว สลิปไม่มีสิทธิ์เปลี่ยนสถานะมัน (ดู handleRejectSlip)
  if (String(tgt.obj.Status || '').toUpperCase() === 'CANCELLED') return;
  var confirmed = paySlipSum_(kind, refId, ['CONFIRMED']);
  var submitted = paySlipSum_(kind, refId, ['SUBMITTED', 'CONFIRMED']);
  var ss = getMainSpreadsheet_();
  if (confirmed >= tgt.due && tgt.due > 0) {
    var pd = paidDate || nowStr_().slice(0, 10);
    var paidPatch = { Status: 'PAID', PaidDate: pd, SlipAmount: confirmed, VerifiedStatus: 'CONFIRMED' };
    /* The day the school ACCEPTED the money is the receipt's issue date; PaidDate is when it moved.
     * Written once, on the transition, so downloading the receipt again never re-dates it. */
    if (kind === 'bill' && String(tgt.obj.Status || '').toUpperCase() !== 'PAID') {
      try { ensureColumns_(tgt.sheet, ['IssuedDate', 'ReceiptDate']); } catch (e) {}
      paidPatch.ReceiptDate = nowStr_().slice(0, 10);
    }
    updateRow_(tgt.sheet, tgt.row, paidPatch);
    // bill now covers TUITION ONLY — do NOT cascade OT/charges to PAID (each is paid on its own).
    // prepay: tuition-only — do NOT flip the covered months' bills to PAID (that would waive the extras).
    // The prepay row itself is PAID here; the engine's `payments` read credits the tuition per month.
    if (kind === 'prepay') { /* covered-bill marking intentionally removed — advance payment covers tuition only */ }
  } else if (confirmed > 0) {
    updateRow_(tgt.sheet, tgt.row, { Status: 'PARTIAL', SlipAmount: submitted });
  } else if (submitted > 0) {
    updateRow_(tgt.sheet, tgt.row, { Status: 'PENDING_VERIFY', SlipAmount: submitted });
  } else {
    updateRow_(tgt.sheet, tgt.row, { Status: 'UNPAID', SlipAmount: 0, VerifiedStatus: 'REJECTED' });
  }
  paySlipBustTarget_(kind);
}

// An in-place updateRow_ does NOT invalidate the GasEngine sheet cache, so the slip list the app
// reads back was served stale for up to CacheTTL after a confirm/reject — the admin approved a slip,
// reopened the bill, and saw the old state (or nothing) until the cache expired. Bust the slip sheet
// itself, not only the thing being paid for. STUDENT_CHARGES was missing from the target map too.
function paySlipBustTarget_(kind) {
  recCacheBust_('PAYMENT_SLIPS');
  recCacheBust_(kind === 'bill' ? 'BILLING' : kind === 'ot' ? 'OT_DAILY' : kind === 'charge' ? 'STUDENT_CHARGES' : 'PREPAYMENTS');
}

/**
 * เคลียร์สลิปหลายใบในคำขอเดียว (หน้า "สลิปที่รายการปิดไปแล้ว") — วนใช้ handler เดิมทีละใบ
 * ใบไหนพังไม่ล้มทั้งก้อน · ใบที่มีรูปแนบลบไม่ได้ (HAS_SLIP) ถูกรายงานกลับว่าข้าม */
function bulkSlips_(p, one) {
  p = p || {};
  var ids = Array.isArray(p.slipIds) ? p.slipIds.filter(Boolean) : [];
  if (!ids.length) throw apiError_('BAD_INPUT', 'ยังไม่ได้เลือกรายการ');
  var done = [], skipped = [];
  ids.forEach(function (id) {
    try { var r = one(Object.assign({}, p, { slipId: id })); done.push({ slipId: id, kept: !!(r && r.kept) }); }
    catch (e) { skipped.push({ slipId: id, code: (e && (e.apiCode || e.code)) || '', reason: (e && e.message) || String(e) }); }
  });
  return { ok: true, count: done.length, done: done, skipped: skipped };
}
// เรียกตรงในตัว ไม่ส่งชื่อฟังก์ชันเป็นค่า — tools/shadow_audit.js ตามสายการเรียกแบบตรงเท่านั้น
// ส่งเป็นค่าแล้วมันจัด route นี้เป็น "อ่านล้วน" ทั้งที่เขียนชีตทุกครั้ง
function handleRejectSlips(p) { return bulkSlips_(p, function (q) { return handleRejectSlip(q); }); }
function handleDeleteSlips(p) { return bulkSlips_(p, function (q) { return handleDeleteSlip(q); }); }
