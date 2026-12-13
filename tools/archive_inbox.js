/* archive_inbox.js — move bell rows nobody can see out of admin_inbox (2026-12-13, Supabase egress)
 *
 * WHY. Apps Script's inbox code (src/Notify.gs) reads ADMIN_INBOX through DbPg, and DbPg loads a table WHOLE
 * (one json_agg of every row). Every bell, every inbox write's duplicate check, every digest: 24,590 rows back
 * to July, to look at the last 7 days (INBOX_SHOW_DAYS_) or the last 10 minutes (INBOX_DEDUP_MIN_). Measured in
 * pg_stat_statements on 13 Dec: 1,129 such reads ≈ 5 GB of egress a month on their own.
 *
 * WHAT. Rows whose Date is older than --keep days (default 14 — the bell shows 7, the fast host reads 8) move to
 * archive.admin_inbox: same columns, same ids, same tenant. NOTHING IS DELETED — ผอ. 2026-11-30: the bell shows
 * seven days and the older rows "stay as the record". They now stay in a schema the app never reads and the
 * Supabase API does not expose. A row whose Date is not a readable YYYY-MM-DD stays where it is (the bell shows
 * those — Notify.gs inboxRecent_).
 *
 * HOW. One transaction, under the tenant's advisory lock (the same key the host and DbPg's pgWriteLock_ take), the
 * insert and the delete in one statement, then ADMIN_INBOX's cache_version is bumped so no cache serves the old set.
 *
 *   ATOM_PG_ENV=atom-prod.env node tools/archive_inbox.js            # dry run: counts only
 *   ATOM_PG_ENV=atom-prod.env node tools/archive_inbox.js --apply    # move them
 *   ... --restore --apply                                            # put every archived row back
 */
const { connect } = require('./pg_lib');
const PG = require('./pg_engine');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply'), RESTORE = args.includes('--restore');
const keepArg = args.find(a => a.startsWith('--keep='));
const KEEP = keepArg ? Number(keepArg.slice(7)) : 14;
if (!Number.isInteger(KEEP) || KEEP < 8) { console.error('--keep must be a whole number of days, at least 8 (the fast host reads 8)'); process.exit(2); }

const COLS = 'id, seq, tenant_id, inbox_id, date, category, text, read, ref, staff_id, student_id, created_at, updated_at';

(async () => {
  const { client: c } = await connect();
  try {
    const cutoff = (await c.query(`select to_char((now() at time zone 'Asia/Bangkok')::date - $1::int, 'YYYY-MM-DD') d`, [KEEP])).rows[0].d;
    const old = `date ~ '^\\d{4}-\\d{2}-\\d{2}' and left(date, 10) < $1`;
    const tenants = (await c.query('select distinct tenant_id::text t from admin_inbox')).rows.map(r => r.t);
    const before = Number((await c.query('select count(*) n from admin_inbox')).rows[0].n);
    const hasArch = (await c.query("select to_regclass('archive.admin_inbox') r")).rows[0].r;
    const arch0 = hasArch ? Number((await c.query('select count(*) n from archive.admin_inbox')).rows[0].n) : 0;
    if (RESTORE) {
      console.log(`restore: ${arch0} archived rows → admin_inbox (now ${before})`);
    } else {
      const n = Number((await c.query(`select count(*) n from admin_inbox where ${old}`, [cutoff])).rows[0].n);
      console.log(`keep ${KEEP} days (Date >= ${cutoff}) · admin_inbox ${before} rows · to archive ${n} · stays ${before - n} · already archived ${arch0}`);
    }
    if (!APPLY) { console.log('dry run — nothing changed (add --apply)'); return; }
    await c.query('create schema if not exists archive');
    await c.query('revoke all on schema archive from public');
    for (const r of ['anon', 'authenticated']) {
      const has = (await c.query('select 1 from pg_roles where rolname = $1', [r])).rowCount;
      if (has) await c.query(`revoke all on schema archive from ${r}`);
    }
    await c.query('create table if not exists archive.admin_inbox (like public.admin_inbox including defaults)');

    for (const t of tenants.concat(RESTORE ? (await c.query('select distinct tenant_id::text t from archive.admin_inbox')).rows.map(r => r.t).filter(x => !tenants.includes(x)) : [])) {
      await c.query('begin');
      try {
        await c.query("set local lock_timeout = '25s'");
        await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [t]);
        const moved = RESTORE
          ? await c.query(`with m as (delete from archive.admin_inbox where tenant_id = $1 returning ${COLS})
                            insert into public.admin_inbox (${COLS}) select ${COLS} from m`, [t])
          : await c.query(`with m as (delete from public.admin_inbox where tenant_id = $1 and ${old.replace('$1', '$2')} returning ${COLS})
                            insert into archive.admin_inbox (${COLS}) select ${COLS} from m`, [t, cutoff]);
        await PG.bumpCacheVersions(c, t, ['ADMIN_INBOX']);
        await c.query('commit');
        console.log(`tenant ${t.slice(0, 8)}…: ${moved.rowCount} rows ${RESTORE ? 'restored' : 'archived'}`);
      } catch (e) { await c.query('rollback'); throw e; }
    }
    const after = Number((await c.query('select count(*) n from admin_inbox')).rows[0].n);
    const arch1 = Number((await c.query('select count(*) n from archive.admin_inbox')).rows[0].n);
    console.log(`after: admin_inbox ${after} · archive ${arch1} · total ${after + arch1} (was ${before + arch0})`);
    if (after + arch1 !== before + arch0) { console.error('🔴 ROW COUNT CHANGED'); process.exitCode = 1; }
  } finally { await c.end(); }
})().catch(e => { console.error('ERR', e.code || '', e.message); process.exit(1); });
