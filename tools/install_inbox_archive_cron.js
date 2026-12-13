/* install_inbox_archive_cron.js — the nightly half of tools/archive_inbox.js (2026-12-13, Supabase egress)
 *
 * archive_inbox.js moved every bell row older than 14 days to archive.admin_inbox once. The bell keeps
 * writing ~90–150 rows a day, so without a repeat the table Apps Script loads whole (DbPg json_agg) grows
 * back to where it was. This puts the same move INSIDE the database, run by pg_cron every night:
 *
 *   archive.archive_admin_inbox(keep_days)  — per tenant: the tenant's advisory lock (the key the fast host and
 *     DbPg's pgWriteLock_ take), move rows whose Date (text 'YYYY-MM-DD …') is older than keep_days, and bump
 *     ADMIN_INBOX's cache_version in the same transaction — only when something moved, so a quiet night does
 *     not empty anybody's cache. Rows with an unreadable Date stay (the bell shows them — Notify.gs inboxRecent_).
 *     Nothing is deleted. Returns the number of rows moved.
 *
 *   cron job 'atom-archive-admin-inbox' — 20:00 UTC = 03:00 Asia/Bangkok, when nobody is in the app.
 *
 * Why the database and not an Apps Script trigger: no deploy, no Apps Script quota, and the move and its lock
 * live next to the data. Idempotent: run it again and it replaces the function and the job.
 *
 *   ATOM_PG_ENV=atom-prod.env node tools/install_inbox_archive_cron.js            # show what is installed
 *   ATOM_PG_ENV=atom-prod.env node tools/install_inbox_archive_cron.js --apply    # install / update
 *   ATOM_PG_ENV=atom-prod.env node tools/install_inbox_archive_cron.js --remove   # unschedule (function stays)
 */
const { connect } = require('./pg_lib');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply'), REMOVE = args.includes('--remove');
const JOB = 'atom-archive-admin-inbox', KEEP = 14, SCHEDULE = '0 20 * * *';
const COLS = 'id, seq, tenant_id, inbox_id, date, category, text, read, ref, staff_id, student_id, created_at, updated_at';

const FN = `
create or replace function archive.archive_admin_inbox(keep_days int default ${KEEP})
returns int language plpgsql set search_path = public, archive, pg_temp as $fn$
declare t uuid; cutoff text; n int; total int := 0;
begin
  if keep_days is null or keep_days < 8 then raise exception 'keep_days must be at least 8 (the fast host reads 8)'; end if;
  cutoff := to_char((now() at time zone 'Asia/Bangkok')::date - keep_days, 'YYYY-MM-DD');
  perform set_config('lock_timeout', '25s', true);
  for t in select distinct tenant_id from public.admin_inbox order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended(t::text, 0));
    with m as (delete from public.admin_inbox
                where tenant_id = t and date ~ '^\\d{4}-\\d{2}-\\d{2}' and left(date, 10) < cutoff
                returning ${COLS})
    insert into archive.admin_inbox (${COLS}) select ${COLS} from m;
    get diagnostics n = row_count;
    if n > 0 then
      insert into public.cache_version (tenant_id, sheet, ver) values (t, 'ADMIN_INBOX', 1)
        on conflict (tenant_id, sheet) do update set ver = cache_version.ver + 1;
    end if;
    total := total + n;
  end loop;
  return total;
end $fn$;
revoke all on function archive.archive_admin_inbox(int) from public;`;

(async () => {
  const { client: c } = await connect();
  try {
    const ext = (await c.query("select installed_version v from pg_available_extensions where name = 'pg_cron'")).rows[0];
    if (!ext) throw new Error('pg_cron is not available on this database');
    if (APPLY) {
      if (!ext.v) { await c.query('create extension if not exists pg_cron with schema pg_catalog'); console.log('pg_cron enabled'); }
      if (!(await c.query("select to_regclass('archive.admin_inbox') r")).rows[0].r)
        throw new Error('archive.admin_inbox does not exist — run tools/archive_inbox.js --apply first');
      await c.query('begin');
      try {
        await c.query(FN);
        await c.query('select cron.schedule($1, $2, $3)', [JOB, SCHEDULE, `select archive.archive_admin_inbox(${KEEP})`]);
        await c.query('commit');
      } catch (e) { await c.query('rollback'); throw e; }
      /* prove it runs: inside a transaction that is rolled back — it moves what it would move tonight, then undoes it */
      await c.query('begin');
      const n = (await c.query(`select archive.archive_admin_inbox(${KEEP}) n`)).rows[0].n;
      await c.query('rollback');
      console.log(`installed · trial run (rolled back) would move ${n} rows now`);
    } else if (REMOVE) {
      if (ext.v) await c.query('select cron.unschedule(jobname) from cron.job where jobname = $1', [JOB]);
      console.log('unscheduled');
    }
    if ((await c.query("select installed_version v from pg_available_extensions where name = 'pg_cron'")).rows[0].v) {
      const j = (await c.query('select jobid, jobname, schedule, command, active from cron.job where jobname = $1', [JOB])).rows;
      console.log('job:', j.length ? j[0] : 'not scheduled');
      const runs = (await c.query(`select status, return_message, start_time from cron.job_run_details d join cron.job j using (jobid)
                                    where j.jobname = $1 order by start_time desc limit 5`, [JOB])).rows;
      runs.forEach(r => console.log('  run', r.start_time && r.start_time.toISOString(), r.status, r.return_message));
    } else console.log('pg_cron not enabled');
  } finally { await c.end(); }
})().catch(e => { console.error('ERR', e.code || '', e.message); process.exit(1); });
