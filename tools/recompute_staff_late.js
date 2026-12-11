/**
 * tools/recompute_staff_late.js — re-measure ONE person's lateness from a date, against their own week.
 *
 *   ATOM_PG_ENV=atom-prod.env node tools/recompute_staff_late.js --staff STF-005 --from 2026-12-01
 *   ...add --apply to write (only after the before/after has been read and agreed)
 *
 * Why it exists (2026-12-11, docs/STAFF_SCHEDULE_SPEC.md): ครูเอสเธอร์ works 09:30–13:30 Mon–Thu from
 * 1 Dec, but until her own week existed she was measured against her group's 08:00 — 88–91 minutes
 * "late" on days she arrived on time. Lateness is read by เบี้ยขยัน, so the stored LateMinutes matter.
 *
 * The rule is NOT re-written here: atomWorkday_ and atomStaffHours_ are lifted from webapp/engine.js
 * (the same functions Apps Script and the fast host run), fed the same facts staffDayHours_ gathers:
 * the person's own week (or the flags below, for before the columns exist on the database), their
 * group's hours, meeting days, half-day holidays and the grace.
 *
 *   --days 1,2,3,4  --in 09:30  --out 13:30  --skip-bc     override what the STAFF row says
 *
 * Dry run by default — prints every row with was → now. --apply writes ONLY LateMinutes, ONLY on rows
 * that change, under the same per-school advisory lock the fast host writes under, in one transaction
 * that also bumps CHECKIN_STAFF's cache version (so Apps Script does not keep serving the old figure).
 * Days with OT วันหยุด are left alone (that day was paid as a lump sum, lateness 0 by rule already).
 * Prints no connection details.
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const L = require('./pg_lib.js'), PG = require('./pg_engine.js');

const argv = process.argv.slice(2);
const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const STAFF = arg('--staff'), FROM = arg('--from'), APPLY = argv.indexOf('--apply') >= 0;
if (!STAFF || !/^\d{4}-\d{2}-\d{2}$/.test(String(FROM || ''))) {
  console.log('usage: node tools/recompute_staff_late.js --staff STF-005 --from 2026-12-01 [--days 1,2,3,4 --in 09:30 --out 13:30 --skip-bc] [--apply]');
  process.exit(2);
}

// the rule, from the one place it is written
const box = {}; vm.createContext(box);
{ const eng = fs.readFileSync(path.join(ROOT, 'webapp', 'engine.js'), 'utf8').replace(/\r\n/g, '\n');
  ['atomStaffHours_', 'atomWorkday_', 'atomWorkDaysList_'].forEach(name => {
    const at = eng.search(new RegExp('^function ' + name + '\\(', 'm')), end = eng.indexOf('\n}', at);
    if (at < 0 || end < 0) throw new Error(name + ' not found in webapp/engine.js');
    vm.runInContext(eng.slice(at, end + 2), box);
  }); }

const hhmm = v => { const m = /^(\d{1,2}):(\d{2})/.exec(String(v == null ? '' : v).trim()); return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : ''; };
const toMin = v => { const t = hhmm(v); return t ? (+t.slice(0, 2)) * 60 + (+t.slice(3, 5)) : null; };
const ymd = v => { if (v instanceof Date) return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(v); return String(v == null ? '' : v).slice(0, 10); };

(async () => {
  const env = L.readEnv();
  const { client, release } = await L.acquire();
  try {
    const t = await client.query('select id from tenant where code = $1', [env.TENANT_CODE || 'atom']);
    if (!t.rows.length) throw new Error('tenant not found');
    const tenant = t.rows[0].id;
    const cfgRows = []; await PG.hydrateConfig(client, tenant, { rows: cfgRows });
    const cfg = {}; cfgRows.forEach(r => { cfg[String(r.Key)] = r.Value; });
    const bcList = (() => { const v = cfg.BigCleaningDays; if (!v) return [];
      try { const a = JSON.parse(v); if (Array.isArray(a)) return a.map(x => String(x).slice(0, 10)); } catch (e) {}
      return String(v).split(/[,\s]+/).map(x => x.slice(0, 10)).filter(Boolean); })();

    /* STAFF by hand, not readSheet: before the night the columns are added (pg_sync_schema --apply) the
     * database has no work_days, and readSheet asks for every declared column. Only what exists is read. */
    const have = new Set((await client.query("select column_name from information_schema.columns where table_name = 'staff'")).rows.map(r => r.column_name));
    const want = [['StaffID', 'staff_id'], ['Nickname', 'nickname'], ['StaffGroup', 'staff_group'], ['WorkDays', 'work_days'],
      ['WorkStartTime', 'work_start_time'], ['WorkEndTime', 'work_end_time'], ['WorkStartDate', 'work_start_date'], ['WorkSkipBigCleaning', 'work_skip_big_cleaning']]
      .filter(([, c]) => have.has(c));
    const sr = await client.query('select ' + want.map(([, c]) => '"' + c + '"::text as "' + c + '"').join(',') + ' from staff where tenant_id = $1 and staff_id = $2', [tenant, STAFF]);
    const staff = sr.rows[0] ? Object.fromEntries(want.map(([k, c]) => [k, sr.rows[0][c] == null ? '' : sr.rows[0][c]])) : null;
    if (!staff) throw new Error('no staff ' + STAFF);
    const groups = await PG.readSheet(client, tenant, 'STAFF_GROUPS', {});
    const grp = groups.find(g => String(g.GroupName) === String(staff.StaffGroup || '')) || {};
    const holidays = await PG.readSheet(client, tenant, 'HOLIDAYS', {});
    const ots = await PG.readSheet(client, tenant, 'OT_RECORDS', { since: { col: 'Date', from: FROM } }).catch(() => []);
    const rows = (await PG.readSheet(client, tenant, 'CHECKIN_STAFF', { withId: true, since: { col: 'Date', from: FROM } }))
      .filter(r => String(r.StaffID) === STAFF);

    const week = {
      workDays: arg('--days') != null ? arg('--days') : staff.WorkDays,
      workIn: arg('--in') != null ? arg('--in') : staff.WorkStartTime,
      workOut: arg('--out') != null ? arg('--out') : staff.WorkEndTime,
      workFrom: arg('--days') != null ? FROM : ymd(staff.WorkStartDate || ''),
      skipBigClean: argv.indexOf('--skip-bc') >= 0 ? 'YES' : staff.WorkSkipBigCleaning
    };
    const grace = parseInt(cfg.LateGraceMinutes || '0', 10) || 0;
    console.log('พนักงาน ' + STAFF + ' (' + (staff.Nickname || '') + ') · กลุ่ม ' + (staff.StaffGroup || '-') + ' ' + hhmm(grp.CheckInTime) + '–' + hhmm(grp.CheckOutTime) +
      ' · ตารางของตัวเอง: วัน ' + (box.atomWorkDaysList_(week.workDays).join(',') || '-') + ' ' + hhmm(week.workIn) + '–' + hhmm(week.workOut) +
      ' ตั้งแต่ ' + (week.workFrom || '-') + (String(week.skipBigClean).toUpperCase() === 'YES' ? ' · ไม่ต้องมาวันประชุม' : '') + ' · grace ' + grace);

    const changes = [];
    rows.sort((a, b) => ymd(a.Date) < ymd(b.Date) ? -1 : 1).forEach(r => {
      const ds = ymd(r.Date), ci = hhmm(r.CheckIn);
      const was = Number(r.LateMinutes) || 0;
      if (!ci) { console.log('  ' + ds + '  (ไม่มีเวลาเข้า) — ข้าม'); return; }
      const holOT = ots.some(o => String(o.StaffID) === STAFF && ymd(o.Date) === ds && String(o.Kind || '').toUpperCase() === 'HOLIDAY');
      const wd = box.atomWorkday_(Object.assign({ date: ds, bigCleaning: bcList.indexOf(ds) >= 0 }, week));
      const h = holidays.find(x => ymd(x.Date) === ds);
      const hrs = box.atomStaffHours_({
        checkIn: (wd.custom && wd.checkIn) || hhmm(grp.CheckInTime) || hhmm(cfg.DefaultCheckInTime) || '08:00',
        checkOut: (wd.custom && wd.checkOut) || hhmm(grp.CheckOutTime) || hhmm(cfg.DefaultCheckOutTime) || '17:00',
        offDay: !wd.works, bigCleaning: bcList.indexOf(ds) >= 0,
        bigCleanIn: hhmm(cfg.BigCleaningIn) || '08:30', bigCleanOut: hhmm(cfg.BigCleaningOut) || '17:00',
        holStart: h ? hhmm(h.StartTime) : '', holEnd: h ? hhmm(h.EndTime) : '',
        grace, window: cfg.HolidayReopenWindowMinutes || '15'
      });
      const now = (holOT || hrs.dayOff || hrs.offDay) ? 0 : Math.max(0, toMin(ci) - (toMin(hrs.checkIn) + hrs.grace));
      const tag = holOT ? ' (OT วันหยุด)' : (hrs.offDay ? ' (ไม่ใช่วันทำงาน)' : '');
      console.log('  ' + ds + '  เข้า ' + ci + '  ออก ' + (hhmm(r.CheckOut) || '--:--') + '  เกณฑ์ ' + hrs.checkIn + '  สาย ' + was + ' → ' + now + tag + (was !== now ? '  ✏️' : ''));
      if (was !== now) changes.push({ id: r.__id, patch: { LateMinutes: now }, ds, was, now });
    });
    console.log('\nเปลี่ยน ' + changes.length + ' แถว จาก ' + rows.length + ' · รวมนาทีสาย ' + changes.reduce((a, c) => a + c.was, 0) + ' → ' + changes.reduce((a, c) => a + c.now, 0));

    if (!APPLY) { console.log('(ยังไม่บันทึก — ใส่ --apply เพื่อบันทึก)'); return; }
    if (!changes.length) { console.log('ไม่มีอะไรต้องบันทึก'); return; }
    await client.query('begin');
    try {
      await client.query("set local lock_timeout = '25s'");
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [tenant]);
      await PG.updateSheetRows(client, tenant, 'CHECKIN_STAFF', changes.map(c => ({ id: c.id, patch: c.patch })));
      await PG.bumpCacheVersions(client, tenant, ['CHECKIN_STAFF']);
      await client.query('commit');
    } catch (e) { await client.query('rollback').catch(() => {}); throw e; }
    console.log('✅ บันทึกแล้ว ' + changes.length + ' แถว');
  } finally { release(); await L.closePool(); }
})().catch(e => { console.log('ERR ' + (e && e.message)); process.exit(1); });
