/**
 * Holidays.gs — 📅 the year's holidays are put in for the school, and 🏖️ families hear about each one the
 * school day before. (ครูต้อม 2026-12-30: "วันหยุดที่ติ๊กว่าทุกปี ระบบยังไม่ได้เอามาใส่ในปีถัดไปให้")
 *
 * The RULE — which dates a year lacks, and where a weekend one is substituted — is the engine's
 * (holidayYearPlan_). This file only decides WHEN. Called first thing by digestMorning_ (~11:15 daily).
 */
function holidayDaily_() {
  var today = dateStr_(new Date());
  try { holidayYearAuto_(today); } catch (e) { try { Logger.log('holidayYearAuto_ ' + e.message); } catch (x) {} }
  try { holidayNotice_(today); } catch (e) { try { Logger.log('holidayNotice_ ' + e.message); } catch (x) {} }
}

/**
 * From 1 November: next year. Any time: what is left of THIS year, for a school that joined mid-year or a
 * November that never ran. Each year ONCE (Script Property) — a holiday the admin then deletes stays deleted.
 */
function holidayYearAuto_(today) {
  var y = Number(today.slice(0, 4)), props = PropertiesService.getScriptProperties();
  var done = String(props.getProperty('HOL_YEARS') || '').split(',').filter(String);
  [y].concat(Number(today.slice(5, 7)) >= 11 ? [y + 1] : []).forEach(function (yr) {
    if (done.indexOf(String(yr)) >= 0) return;
    var res = withWriteLock_(true, function () { return holidayWrite_('addHolidayYear', { year: String(yr), from: today }); });
    done.push(String(yr));
    props.setProperty('HOL_YEARS', done.slice(-5).join(','));
    if (res && res.added) inboxAdd_('system', '📅 ระบบเพิ่มวันหยุด "ทุกปี" ของปี ' + (yr + 543) + ' ให้แล้ว ' + res.added +
      ' วัน (รวมวันชดเชย) — กรุณาตรวจที่ จัดการ → วันหยุด และเพิ่มวันพระใหญ่ของปีนั้น', 'holidays|' + yr);
  });
}

/** 🏖️ Today is the last school day before a holiday → one 🔔 (and 💬 if ticked) per child, naming the days and the reopening. */
function holidayNotice_(today) {
  var ch = notifyChannels_('parent.holiday');
  if (!ch.app && !ch.line) return;
  var hol = {}, part = {};
  readObjects_(sheet_(getMainSpreadsheet_(), 'HOLIDAYS')).forEach(function (h) {
    var d = ymdCell_(h.Date), s = holTime_(h.StartTime), e = holTime_(h.EndTime);
    if (!d) return;
    if (s || e) part[d] = { name: h.NameTH || h.NameEN || '', from: s || '00:00', to: e || '23:59' };
    else hol[d] = String(h.NameTH || h.NameEN || 'วันหยุด');
  });
  var at = function (d) { return Date.parse(d + 'T00:00:00Z'); };
  var next = function (d) { return new Date(at(d) + 86400000).toISOString().slice(0, 10); };
  var shut = function (d) { var g = new Date(at(d)).getUTCDay(); return g === 0 || g === 6 || !!hol[d]; };
  if (shut(today)) return;                                  // already told, on the last day that was open
  var d = next(today), days = [], n = 0;
  while (shut(d) && n++ < 40) { if (hol[d]) days.push(d); d = next(d); }
  var first = next(today), text = '';
  if (days.length) text = '🏖️ แจ้งวันหยุด: ' + days.map(function (x) { return thDay_(x) + ' ' + hol[x]; }).join(' · ') + ' — เปิดเรียนวัน' + thDay_(d, true);
  else if (part[first]) text = '🏖️ แจ้งวันหยุด: ' + thDay_(first) + ' ' + part[first].name + ' · หยุดเวลา ' + part[first].from + '–' + part[first].to;
  if (!text) return;
  var props = PropertiesService.getScriptProperties();
  if (String(props.getProperty('HOL_NOTICED') || '') === first) return;
  props.setProperty('HOL_NOTICED', first);                  // first, not last: half a list sent beats all of it sent twice
  var flex = noticeFlex_(text, '#1565C0', '🏖️ แจ้งวันหยุด', 'โรงเรียนหยุด', text.replace('🏖️ แจ้งวันหยุด: ', ''), 'เปิดแอป', appLink_(''));
  readObjects_(sheet_(getMainSpreadsheet_(), 'STUDENTS')).forEach(function (s) {
    if (String(s.Status || '').toUpperCase() !== 'ACTIVE') return;
    var end = ymdCell_(s.EndDate); if (end && end <= today) return;
    try { familyNotice_('parent.holiday', s.StudentID, text, 'holiday|' + first, flex); } catch (e) {}
  });
}
/** a time cell as "HH:MM", or '' — Sheets hands back a Date, Postgres "07:00:00" */
function holTime_(v) {
  if (v == null || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return timeStr_(v).slice(0, 5);
  var m = /(\d{1,2}):(\d{2})/.exec(String(v)); return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
}
/** "1 ม.ค." — or, for the day the school reopens, "จันทร์ที่ 4 ม.ค. 2570" */
function thDay_(d, full) {
  var mo = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  var s = Number(d.slice(8)) + ' ' + mo[Number(d.slice(5, 7)) - 1]; if (!full) return s;
  return ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'][new Date(d + 'T00:00:00Z').getUTCDay()] + 'ที่ ' + s + ' ' + (Number(d.slice(0, 4)) + 543);
}
