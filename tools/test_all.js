/**
 * tools/test_all.js — run every suite, and say plainly whether the tree is shippable.
 *   node tools/test_all.js            all of them
 *   node tools/test_all.js perf ot    only suites whose name contains one of these
 *
 * There are sixty-odd suites and they were run with a shell loop that had to be typed correctly each
 * time. A check nobody can run in one keystroke is a check that gets skipped on the release where it
 * mattered — so this is the keystroke.
 *
 * It also runs the two things that are not "tests" but decide whether a build is coherent at all:
 * the version consistency check, and rebuilding the engine (src/Engine.gs is generated from
 * webapp/engine.js — a stale copy means the suites pass against code the server will not run).
 */
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');
const want = process.argv.slice(2).filter(a => a[0] !== '-');

function run(cmd, label) {
  const t0 = Date.now();
  try {
    const out = cp.execSync(cmd, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 }).toString();
    return { ok: true, ms: Date.now() - t0, out: out, label: label };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, label: label,
             out: String((e.stdout || '')) + String((e.stderr || '')) };
  }
}
// the last line with a count on it — every suite prints one, in one of two house styles
function tally(out) {
  const lines = out.trim().split('\n').filter(l => /(passed|PASS|checks|failed)/i.test(l));
  return (lines[lines.length - 1] || '').trim().replace(/^[✅❌]\s*/, '');
}

const results = [];
if (!want.length) {
  // a stale generated engine makes every engine suite a lie — rebuild before believing any of them
  const g = run('node tools/build_engine.js', 'build_engine');
  results.push(g);
  if (!g.ok) { console.error('build_engine FAILED — stopping\n' + g.out); process.exit(1); }
  results.push(run('node tools/release.js --check', 'version consistency'));
}

/* 🔴 SUITES THAT NEED THE STAGING DATABASE ARE NOT PART OF THIS RUN.
 *
 * Everything else here is offline and deterministic: clone the repo, run one command, get an answer.
 * A suite that reaches across the network for credentials breaks that for anybody who has not set
 * secrets/supabase.env up — and during the migration that is most people most of the time. They are
 * real suites and they must be run; they are just run on purpose, by name:
 *
 *     node tools/test_pg_engine.js      node tools/pg_rls_spike.js
 *
 * Asking for one explicitly (`node tools/test_all.js pg`) still includes it, because then you have
 * said you want it. */
/* 🔴 NAMED, NOT GUESSED FROM A PREFIX.
 *
 * This was `/^(test_pg_|pg_)/` — a guess about what a file needs made from what it is called. On
 * 2026-10-10 `test_pg_migrate.js` arrived: entirely offline (it runs the migrator against a
 * fabricated export) and excluded from every default run purely because of its name. A suite that
 * silently stops running is worse than one that fails, and nothing would ever have said so.
 *
 * The list is short and it is the truth: these three reach the network. */
const DB_SUITES = new Set(['test_fast_route_auth_live.js', 'test_pg_engine.js', 'pg_rls_spike.js', 'test_pg_load.js', 'test_freeze_live.js',
  /* test_all_pg.js is Phase 2.3 — it re-runs every suite below with its data coming out of
   * Postgres, so letting the ordinary run pick it up would make the ordinary run take a quarter of
   * an hour, need credentials, and recurse. Run it by name: node tools/test_all_pg.js */
  'test_all_pg.js',
  // Phase 2.4 — the diff is proved offline in test_pg_sync.js; this one applies it for real
  'test_pg_sync_live.js',
  // Phase 2.5 — the streak and the money rule are proved offline; this one breaks a real mirror
  'test_pg_diff_live.js',
  // 2026-11-04 — every write the Cloud Run host may save, proven against staging; it writes a tenant
  'test_fast_host_writes_live.js', 'test_fast_routes_live.js',
  // 2026-11-05 — the money writes, every baht, against staging
  'test_fast_host_money_live.js',
  // 2026-11-09 — W2: routes that send LINE, committed to staging and the recorded messages compared (LINE_SEND=capture)
  'test_fast_route_line_live.js',
  // 2026-11-10 — W3: staff clock-in/out + OT approval, and the family's drop-off/pick-up (late-pickup charge)
  'test_fast_route_checkin_live.js', 'test_fast_route_pickup_live.js',
  // 2026-11-11 — W4 3a: the bill routes, BILLING deletes included
  'test_fast_route_bills_live.js', 'test_fast_route_payments_live.js', 'test_fast_route_prepay_live.js',
  'test_fast_route_payroll_live.js',
  // 2026-11-30 — the daily report (submitJournal / submitJournalsMany) committed to staging, LINE captured
  'test_fast_route_journal_live.js',
  'test_fast_host_security_live.js']);
const NEEDS_DB = { test: f => DB_SUITES.has(f) };
const suites = fs.readdirSync(path.join(ROOT, 'tools'))
  .filter(f => /^test_.*\.js$/.test(f) && f !== 'test_all.js')
  .filter(f => !NEEDS_DB.test(f) || want.length)
  .filter(f => !want.length || want.some(w => f.indexOf(w) >= 0))
  .sort();

let failed = 0;
suites.forEach(f => {
  const r = run('node tools/' + f, f);
  const t = tally(r.out);
  /* A SUITE THAT PRINTS NO SUMMARY HAS NOT PASSED — it has stopped. test_notify_parent.js threw a
   * ReferenceError before its first assertion for six releases and the old shell sweep, which looked
   * for the word FAIL, called it clean the whole time. Silence is the one result a test may never
   * give. */
  const mute = r.ok && !t;
  if (!r.ok || mute) failed++;
  results.push(r);
  console.log((r.ok && !mute ? '  ok   ' : '  FAIL ') + f.replace(/\.js$/, '').padEnd(34) +
    (t || '(NO SUMMARY — it did not finish)'));
  if (mute) r.out.trim().split('\n').slice(-4).forEach(l => console.log('        ' + l.trim()));
  if (!r.ok) r.out.split('\n').filter(l => /^\s*FAIL /.test(l)).slice(0, 6).forEach(l => console.log('        ' + l.trim()));
});

const pre = results.filter(r => !/^test_/.test(r.label));
pre.forEach(r => { if (!r.ok) { failed++; console.log('  FAIL ' + r.label.padEnd(34) + r.out.trim().split('\n')[0]); } });

const secs = (results.reduce((a, r) => a + r.ms, 0) / 1000).toFixed(1);
console.log('\n' + (failed ? '❌ ' + failed + ' of ' : '✅ all ') + suites.length + ' suites' +
  (failed ? '' : ' + ' + pre.length + ' checks') + ' — ' + secs + 's');
if (!failed && !want.length) console.log('shippable: node tools/release.js && node tools/build_web.js');
process.exit(failed ? 1 : 0);
