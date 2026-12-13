/**
 * tools/test_hydrate_cache.js — the fast host's copy of the tables (2026-12-13, Supabase egress)
 *   node tools/test_hydrate_cache.js
 *
 * No database: a fake client answers hydrateFast's two kinds of query and RECORDS every one, so the
 * suite can say exactly which tables went to the database. What it holds:
 *   · a table whose cache_version has not moved is not read again — the egress that got the
 *     organisation restricted (80 GB on a 57 MB database) was every request re-reading every table
 *   · a table whose version moved IS read again, and only that one
 *   · every request gets its OWN rows: a handler that edits M cannot reach the copy
 *   · rows from the copy are exactly what a fresh read gives, snapshot included (persist diffs against it)
 *   · the locked pass of a write (useCache:false) always reads the database, and refreshes the copy
 *   · a one-day scope and the whole table are separate copies; tenants never share one; ttl expires a copy
 *   · host.js passes the copy only to the unlocked pass
 */
const path = require('path');
const fs = require('fs');
const PG = require('./pg_engine');

let pass = 0, fail = 0;
const ok_ = (label, cond) => { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; };
const eq = (label, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want), k = g === w;
  console.log((k ? '  ok   ' : '  FAIL ') + label + (k ? '' : '\n         got=' + g.slice(0, 300) + '\n        want=' + w.slice(0, 300)));
  k ? pass++ : fail++;
};

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const C = PG.COLLECTIONS;
const KEYS = ['students', 'journals', 'checkinStudent'];

/* a fake database: per tenant, per table, rows of pg columns; cache_version per sheet */
function fakeDb() {
  const db = { rows: {}, ver: {}, log: [] };
  const colsOf = k => Object.keys(C[k].toEngine);
  db.put = (tenant, k, list) => { (db.rows[tenant] = db.rows[tenant] || {})[C[k].table] = list; };
  db.bump = (tenant, k) => { const s = C[k].sheet; db.ver[tenant] = db.ver[tenant] || {}; db.ver[tenant][s] = (db.ver[tenant][s] || 0) + 1; };
  db.query = async (sql, params) => {
    db.log.push(sql);
    if (/^select sheet, ver/.test(sql)) {
      const v = db.ver[params[0]] || {};
      return { rows: Object.keys(v).map(s => ({ sheet: s, v: String(v[s]) })) };
    }
    const parts = sql.split('; ').map(one => {
      const m = /^select \* from (\w+) where tenant_id = '([0-9a-f-]+)'(?: and "date" = '([\d-]+)')? order by seq$/.exec(one);
      if (!m) throw new Error('fake db: unexpected sql ' + one);
      const k = Object.keys(C).find(x => C[x].table === m[1]);
      const all = ((db.rows[m[2]] || {})[m[1]] || []).filter(r => !m[3] || r.date === m[3]);
      const fields = [{ name: 'id', dataTypeID: 25 }].concat(colsOf(k).map(c =>
        ({ name: c, dataTypeID: /amount|fee|price/.test(c) ? 1700 : 25 })));
      return { rows: all.map(r => Object.assign({}, r)), fields };
    });
    return parts.length === 1 ? parts[0] : parts;
  };
  db.rowSelects = () => db.log.filter(s => !/^select sheet, ver/.test(s));
  db.tablesRead = () => [].concat(...db.rowSelects().map(s => s.split('; ').map(x => /from (\w+)/.exec(x)[1])));
  return db;
}
function seed(db, tenant, tag) {
  db.put(tenant, 'students', [
    { id: 'a1', student_id: 'STD-001', name: 'เด็กหนึ่ง' + tag, status: 'ACTIVE', discount_amount: '150.00' },
    { id: 'a2', student_id: 'STD-002', name: 'เด็กสอง' + tag, status: 'PAUSED', discount_amount: null }]);
  db.put(tenant, 'journals', [
    { id: 'j1', date: '2026-12-11', student_id: 'STD-001', mood: 'ดี', health: '{"temp":36.5}' },
    { id: 'j2', date: '2026-12-12', student_id: 'STD-002', mood: 'ร่าเริง' + tag, health: '' }]);
  db.put(tenant, 'checkinStudent', [
    { id: 'c1', date: '2026-12-12', student_id: 'STD-001', type: 'IN' }]);
  KEYS.forEach(k => db.bump(tenant, k));
}

(async () => {
  console.log('\n1) the second read of unchanged tables does not go to the database');
  {
    const db = fakeDb(); seed(db, T1, '');
    const cache = PG.makeHydrateCache();
    const a = await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('first read loads all three tables', db.tablesRead().sort(), ['checkin_student', 'daily_journal', 'students']);
    db.log.length = 0;
    const b = await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('second read: no table is read', db.tablesRead(), []);
    ok_('...only the one-row-per-table version query', db.log.length === 1 && /cache_version/.test(db.log[0]));
    eq('the rows are the same', b.M, a.M);
    eq('and so is the snapshot persist diffs against', b.snapshot, a.snapshot);
    eq('hits/misses counted', [cache.hits, cache.misses], [3, 3]);
  }

  console.log('\n2) 🔴 rows from the copy are exactly a fresh read — types included');
  {
    const db = fakeDb(); seed(db, T1, '');
    const fresh = await PG.hydrateFast(db, T1, KEYS, {});
    const cache = PG.makeHydrateCache();
    await PG.hydrateFast(db, T1, KEYS, { cache });
    const cached = await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('M equal to no-cache hydrateFast', cached.M, fresh.M);
    eq('snapshot equal to no-cache hydrateFast', cached.snapshot, fresh.snapshot);
    ok_('numeric stays a number (money)', cached.M.students[0].DiscountAmount === 150);
    ok_('a JSON column stays an object', typeof cached.M.journals[0].Health === 'object' && cached.M.journals[0].Health.temp === 36.5);
    ok_('a null stays the empty string', cached.M.students[1].DiscountAmount === '');
  }

  console.log('\n3) 🔴 a handler editing M cannot reach the copy');
  {
    const db = fakeDb(); seed(db, T1, '');
    const cache = PG.makeHydrateCache();
    await PG.hydrateFast(db, T1, KEYS, { cache });
    const b = await PG.hydrateFast(db, T1, KEYS, { cache });
    b.M.students[0].NameTH = 'แก้ในคำขอ'; b.M.students.push({ StudentID: 'STD-999' }); b.M.journals[0].Health.temp = 40;
    b.snapshot.students.push('x');
    const c = await PG.hydrateFast(db, T1, KEYS, { cache });
    ok_('the edited name did not leak', c.M.students[0].NameTH === 'เด็กหนึ่ง');
    ok_('the pushed row did not leak', c.M.students.length === 2);
    ok_('a nested object edit did not leak', c.M.journals[0].Health.temp === 36.5);
    ok_('the snapshot array did not leak', c.snapshot.students.length === 2);
  }

  console.log('\n4) a version that moved is read again — and only that table');
  {
    const db = fakeDb(); seed(db, T1, '');
    const cache = PG.makeHydrateCache();
    await PG.hydrateFast(db, T1, KEYS, { cache });
    db.put(T1, 'students', [{ id: 'a1', student_id: 'STD-001', name: 'ชื่อใหม่', status: 'ACTIVE', discount_amount: '0.00' }]);
    db.bump(T1, 'students');
    db.log.length = 0;
    const b = await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('only students went to the database', db.tablesRead(), ['students']);
    ok_('and the new row is what came back', b.M.students.length === 1 && b.M.students[0].NameTH === 'ชื่อใหม่');
    ok_('the others still answer from the copy', b.M.journals.length === 2);
    /* a version that appears for the first time (a sheet nobody had bumped) also counts as a move */
    const db2 = fakeDb(); seed(db2, T1, ''); delete db2.ver[T1].STUDENTS;
    const cache2 = PG.makeHydrateCache();
    await PG.hydrateFast(db2, T1, KEYS, { cache: cache2 });
    db2.bump(T1, 'students'); db2.log.length = 0;
    await PG.hydrateFast(db2, T1, KEYS, { cache: cache2 });
    eq('no version → first version: read again', db2.tablesRead(), ['students']);
  }

  console.log('\n5) 🔴 the locked pass of a write always reads the database, and refreshes the copy');
  {
    const db = fakeDb(); seed(db, T1, '');
    const cache = PG.makeHydrateCache();
    await PG.hydrateFast(db, T1, KEYS, { cache });
    /* someone changed a row WITHOUT bumping (a hand edit in the SQL editor) — the copy cannot know */
    db.put(T1, 'checkinStudent', [{ id: 'c1', date: '2026-12-12', student_id: 'STD-001', type: 'OUT' }]);
    db.log.length = 0;
    const w = await PG.hydrateFast(db, T1, KEYS, { cache, useCache: false });
    eq('useCache:false reads every table', db.tablesRead().sort(), ['checkin_student', 'daily_journal', 'students']);
    ok_('...and sees the hand edit', w.M.checkinStudent[0].Type === 'OUT');
    db.log.length = 0;
    const r = await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('the next read uses the refreshed copy', db.tablesRead(), []);
    ok_('...which has the hand edit', r.M.checkinStudent[0].Type === 'OUT');
  }

  console.log('\n6) a one-day read and the whole table are different copies');
  {
    const db = fakeDb(); seed(db, T1, '');
    const cache = PG.makeHydrateCache();
    const day = await PG.hydrateFast(db, T1, KEYS, { cache, scope: { journals: '2026-12-12', checkinStudent: '2026-12-12' } });
    ok_('the day read has only that day', day.M.journals.length === 1);
    db.log.length = 0;
    const all = await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('the whole-table read is not answered from the day copy', db.tablesRead().sort(), ['checkin_student', 'daily_journal']);
    ok_('...and has every day', all.M.journals.length === 2);
    db.log.length = 0;
    const day2 = await PG.hydrateFast(db, T1, KEYS, { cache, scope: { journals: '2026-12-12', checkinStudent: '2026-12-12' } });
    eq('the day read again: from its own copy', db.tablesRead(), []);
    ok_('...still one day', day2.M.journals.length === 1);
  }

  console.log('\n7) 🔴 two schools never share a copy');
  {
    const db = fakeDb(); seed(db, T1, '-ก'); seed(db, T2, '-ข');
    const cache = PG.makeHydrateCache();
    await PG.hydrateFast(db, T1, KEYS, { cache });
    const b = await PG.hydrateFast(db, T2, KEYS, { cache });
    ok_('school 2 got its own rows', b.M.students[0].NameTH === 'เด็กหนึ่ง-ข');
    const a = await PG.hydrateFast(db, T1, KEYS, { cache });
    ok_('school 1 still its own', a.M.students[0].NameTH === 'เด็กหนึ่ง-ก');
  }

  console.log('\n8) the ttl is the last safety net');
  {
    const db = fakeDb(); seed(db, T1, '');
    const cache = PG.makeHydrateCache({ ttlMs: 30 });
    await PG.hydrateFast(db, T1, KEYS, { cache });
    await new Promise(r => setTimeout(r, 60));
    db.log.length = 0;
    await PG.hydrateFast(db, T1, KEYS, { cache });
    eq('past the ttl every table is read again', db.tablesRead().sort(), ['checkin_student', 'daily_journal', 'students']);
    ok_('default ttl is 60 minutes', PG.makeHydrateCache().ttlMs === 3600000);
  }

  console.log('\n9) without a cache nothing changes (tools, tests, measure_fast_host)');
  {
    const db = fakeDb(); seed(db, T1, '');
    await PG.hydrateFast(db, T1, KEYS, {});
    await PG.hydrateFast(db, T1, KEYS);
    ok_('no version query at all', !db.log.some(s => /cache_version/.test(s)));
    eq('every table read both times', db.tablesRead().length, 6);
  }

  console.log('\n10) host.js wiring');
  {
    const host = fs.readFileSync(path.join(__dirname, '..', 'server', 'host.js'), 'utf8');
    ok_('one copy per process, with an off switch', /const HYDRATE_CACHE = process\.env\.HYDRATE_CACHE_OFF === '1' \? null : PG\.makeHydrateCache\(\)/.test(host));
    ok_('🔴 the copy is used only by the unlocked pass', /hydrateFast\(client, tenant, ALL_KEYS, \{ scope, cache: HYDRATE_CACHE, useCache: !locked \}\)/.test(host));
    ok_('a slow request logs where its time went', /if \(msOut\.total > 5000\)/.test(host) && /lock: locked \? tH0 - tLk0 : 0/.test(host));
  }

  console.log('\n' + (fail ? '🔴 ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH', e.stack); process.exit(1); });
