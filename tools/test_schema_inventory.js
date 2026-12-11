/**
 * tools/test_schema_inventory.js — the migration must describe the app that exists.
 *   node tools/test_schema_inventory.js
 *
 * The PostgreSQL schema is GENERATED from the app's own declarations (tools/schema_inventory.js), so
 * it cannot drift by being forgotten. This suite guards the two ways it could still go wrong:
 *
 *   1. THE EXTRACTOR LOSING A TABLE. The first version required a trailing comma and silently
 *      dropped INSURANCE_PCHI — 83 columns of a real insurance policy — from the migration. A
 *      parser that loses a table without saying so is worse than no parser.
 *
 *   2. A MONEY COLUMN TYPED AS TEXT. The whole point of the migration is that Sheets stores every
 *      number as a float64, so the prepay discounts, the OT, the provident fund and the payroll all
 *      run on binary fractions today. The first version of the generator had FIFTEEN payroll
 *      columns — GrossIncome, TotalDeductions, DailyRate, both Diligence amounts, the tax and
 *      social-security deductions — in neither list, so they came out `text`. The exact defect the
 *      migration exists to end, reproduced in the thing meant to end it.
 *
 * So the tool now refuses to generate anything while a money-looking column is unclassified, and
 * this asserts that refusal works — by feeding it one.
 */
const path = require('path'), fs = require('fs'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + '  got=' + JSON.stringify(got) + (ok ? '' : ' want=' + JSON.stringify(want)));
  ok ? pass++ : fail++;
}
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const R = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const run = args => cp.execSync('node ' + path.join(__dirname, 'schema_inventory.js') + ' ' + (args || ''),
  { cwd: ROOT, encoding: 'utf8' });

// ============================================================================================
console.log('1) every table the app has reaches the migration');
// ============================================================================================
{
  const out = run('');
  const n = Number((/TABLES:\s*(\d+)/.exec(out) || [])[1]);
  const cols = Number((/COLUMNS:\s*(\d+)/.exec(out) || [])[1]);
  ok_('the inventory runs and counts tables', n > 0);
  /* A FLOOR, NOT AN EXACT NUMBER. Tables get added — three sheets gained columns the week this was
   * written. What must never happen is the count going DOWN without somebody noticing, which is
   * what silently losing a table looks like. */
  ok_('at least 52 tables, which is what live has today  (got ' + n + ')', n >= 52);
  ok_('...and at least 650 columns  (got ' + cols + ')', cols >= 650);

  /* THE ONE THAT WAS LOST. Named explicitly rather than trusted to the count, because it was lost
   * while the count still looked plausible. */
  ok_('INSURANCE_PCHI is in it — the table the first extractor dropped', /INSURANCE_PCHI/.test(out));
  ok_('...and the sheets created at runtime, which are declared nowhere',
    /ADMIN_INBOX/.test(out) && /LINE_RECIPIENTS/.test(out) && /FOOD_MENU/.test(out) && /SURVEYS/.test(out));
  ok_('...and both workbooks', /\bHR\b/.test(out) && /\bMAIN\b/.test(out));
  ok_('nothing is mapped-but-empty', !/mapped but no columns found/.test(out));
}

// ============================================================================================
console.log('\n2) money is numeric, and the tool will not guess');
// ============================================================================================
{
  const sql = run('--sql');
  /* 🔴 COUNTED AS (table, column) PAIRS, not as lines.
   *
   * This read `>= 39` and passed — on a file where STAFF declared pause_salary_amount TWICE, which
   * is invalid SQL Postgres would have refused outright. The thirty-ninth money column did not
   * exist; it was the same column counted again. The real figure is 38, and counting pairs means a
   * duplicate can never inflate it back.
   *
   * The number is pinned rather than bounded because it is a FLOOR THAT MUST NOT DROP: every one of
   * these is a figure that runs on binary fractions in Sheets today, and a money column that quietly
   * stops being numeric is the whole reason this file exists.
   *
   * 🔴 38 → 51 on 2026-10-09, and the thirteen it had been missing are the embarrassing part. The
   * guard that was supposed to catch them matched column NAMES against a money-ish pattern, and
   * these are what a payslip actually calls its lines:
   *
   *     otevening · otholiday · otcarry · other_income · social_security
   *     diligence_attendance · diligence_facebook · child_multiplier · contribution_employer
   *     otrollover  (+ the four money columns newly declared on STUDENTS)
   *
   * Not one matches /amount|salary|pay|total|rate|…/, so all of them were generated as `text`. The
   * pattern had already been added once to fix fifteen misses of exactly this kind, and then missed
   * these on the same sheet. A name pattern cannot answer a question about meaning, so on the sheets
   * made of money the generator now inverts the default: every column classified by hand, or the run
   * refuses. See MONEY_SHEETS in schema_inventory.js. */
  const pairs = new Set();
  for (const m of sql.matchAll(/create table if not exists (\w+) \(([\s\S]*?)\n\);/g))
    /* `"?` — migration 001 quotes every identifier since Phase 2.3, because STUDENT_TERMS declares
     * columns called `from` and `to` and those are reserved words. Reading it has to allow for the
     * quotes or every money column in the file reads as absent, which is how this suite reported
     * "0 money columns" on a file where all 51 were correct. */
    for (const c of m[2].matchAll(/^\s+"?(\w+)"?\s+numeric\(12,2\),/gm)) pairs.add(m[1] + '.' + c[1]);
  /* 51 → 50 (Phase 2.3, 2026-10-13): InsuranceSum left the money list on purpose. It is a figure
   * transcribed from the insurer's document — '500,000.00', displayed and never computed — and
   * numeric normalised it to 500000 on the card a family shows at a hospital counter. The floor
   * still may not DROP by accident, which is why this is pinned rather than bounded; it moved
   * because somebody decided it should, and the reason is written beside the column in
   * schema_inventory.js. */
  /* 50 → 51 (2026-11-13): HOLIDAY_ATTEND.Fee joined on purpose — ค่าดูแลวันหยุด, what one child is
   * charged for one closed day. It becomes a STUDENT_CHARGES bill, so it is money in the same sense
   * Amount is. FeeStatus beside it is NOT (declared in NOT_MONEY: it says whether a price was set). */
  /* 51 → 52 (2026-11-16): PAYMENT_SLIPS.SlipAmount — the transfer's amount as SlipOK read it off the
   * slip, kept so the duplicate-slip guard (③) can compare one transfer with another. A real amount. */
  /* 52 → 53 (2026-12-11): STAFF.OTRate — this person's own OT baht/hour (blank = the school's
   * StaffOTHourlyRate). A real rate in baht, the same kind as STUDENTS.OTRate beside it. EnableOT next
   * to it is a yes/no (BOOL_PREFIX), not an amount. */
  eq('money columns are numeric(12,2), never float or text', pairs.size, 53);
  /* 51 → 50 → 52 in one day, then 52 → 50 (2026-11-11), and each move is a decision with a reason beside the column:
   *   −2  PAYROLL_CONFIG.SocialSecurityDeduct / .TaxDeduct left — they are TICK BOXES, not amounts. The test
   *       below used to assert they were numeric; a numeric column stores the screen's `true` as nothing, so
   *       ประกันสังคม was silently not deducted (found by tools/test_fast_route_payroll_live.js).
   *   −1  InsuranceSum left (see below) — a quotation from a document, not an amount we compute
   *   +2  OT_DAILY.FullAmount and .Discount arrived — seven OT columns were created at runtime and
   *       declared nowhere, so every OT discount this school has given had no column to migrate
   *       into. Phase 2.3 found them; test_schema_runtime_cols.js can now see their shape. */
  ok_('🔴 ...including the OT charge before a discount, and the discount itself',
    pairs.has('ot_daily.full_amount') && pairs.has('ot_daily.discount'));
  /* 🔴 AND THE WORDS BESIDE THEM ARE WORDS. `Can` as a bare prefix matches CancelledBy and
   * CancelNote, so both were generated `boolean` — the name of whoever cancelled an OT charge and
   * the Thai sentence saying why, each of which would become NULL on migration day. The prefix now
   * has to end on a CamelCase boundary. */
  ok_('🔴 who cancelled an OT charge is a NAME, not a yes/no',
    /"cancelled_by"\s+text/.test(sql) && /"cancel_note"\s+text/.test(sql));
  ok_('CONTROL: ...and a real boolean is still boolean',
    /"can_class_org"\s+boolean/.test(sql) || /"require_checkin"\s+boolean/.test(sql));
  /* ...and the one that left is named, so "50" can never be reached by losing a different one. */
  ok_('🔴 ...and the sum insured is NOT among them — it is a quotation, not an amount we compute',
    !/"?insurance_sum"?\s+numeric/.test(sql) && /"?insurance_sum"?\s+text/.test(sql));

  /* 🔴 AND THE PAYSLIP IN PARTICULAR — named, not counted. The count above would be satisfied by
   * fifty-one of the wrong columns; these nine are the ones a teacher reads on their slip, and every
   * one of them was `text` until today. Named individually so that losing any single one fails here
   * rather than being absorbed into a number. */
  const payslipMoney = ['otevening', 'otholiday', 'otcarry', 'other_income', 'social_security',
    'diligence_attendance', 'diligence_facebook', 'child_multiplier', 'contribution_employer'];
  eq('🔴 every money line on a payslip is numeric(12,2)',
    payslipMoney.filter(c => !pairs.has('payroll.' + c)), []);
  // CONTROL: the same lookup must be able to say no — these two are on payroll and are NOT money
  eq('CONTROL: ...and a non-amount on the same table is not numeric(12,2)',
    ['staff_name', 'pause_reason'].filter(c => pairs.has('payroll.' + c)), []);
  // the bare column names, for the two spot-checks below
  const money = [...new Set([...pairs].map(p => p.split(".")[1]))];
  /* COLUMN DEFINITIONS ONLY — the header comment explains WHY there is no float, and a grep over the
   * whole file reads its own explanation as the thing it forbids. Same trap as the comment-stripping
   * in tools/test_retry_budget.js: a test a document can fail is not testing the code. */
  const ddl = sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
  ok_('...and there is no float/real/double in any column definition',
    !/\b(float|real|double precision)\b/i.test(ddl));

  /* THE PAYROLL COLUMNS THAT WERE TYPED text BY THE FIRST VERSION. Each is a figure on somebody's
   * payslip; each was found by auditing every column whose NAME looks like money against the list,
   * rather than by reading the list and believing it. */
  ['gross_income', 'total_deductions', 'daily_rate', 'diligence_attendance_amount',
   'diligence_facebook_amount', 'net_pay',
   'base_salary', 'holiday_bonus', 'training_cert_amount', 'adjustments_total'].forEach(c =>
    ok_(c + ' is numeric', money.indexOf(c) >= 0));

  /* 🔴 THE TWO TICK BOXES ON THE PAYROLL SCREEN — named like deductions, holding yes/no. */
  ['social_security_deduct', 'tax_deduct'].forEach(c =>
    ok_('🔴 ' + c + ' is a yes/no (boolean), not money — numeric stored the tick as nothing', money.indexOf(c) < 0 && new RegExp('"' + c + '"[ ]+boolean').test(sql)));

  /* ...AND WHAT IS NOT MONEY, which matters just as much. MilkTotal and Water were in the money list
   * in the first draft: they are millilitres of milk and water a baby drank. A money type on a
   * child's feed is the same class of mistake as a float on a payslip, pointing the other way. */
  ['milk_total', 'water'].forEach(c => ok_(c + ' is NOT money — it is a baby’s feed', money.indexOf(c) < 0));
  /* 🔴 CORRECTED 2026-11-17 by the first rehearsal with real data: "water is millilitres" was a guess.
   * DAILY_JOURNAL.Water is a WORD the teacher picks (app.js renders jt(j.Water)); 2,088 real journals
   * would have become NULL in a numeric column. MilkTotal really is a number. */
  ok_('...milk_total is numeric (a quantity) and water is TEXT (a word the teacher picks)',
    /"?milk_total"?\s+numeric,/.test(sql) && /"?water"?\s+text,/.test(sql));
}

// ============================================================================================
console.log('\n3) the guard actually refuses — proved by breaking it');
// ============================================================================================
{
  /* A GUARD NOBODY HAS SEEN FIRE IS A GUARD THAT MIGHT NOT WORK. Add a money-shaped column to a
   * copy of the config, run the tool against it, and it must refuse rather than quietly type it
   * `text`. The repo is restored either way. */
  const CFG = 'src/Config.gs';
  const original = R(CFG);
  const backup = path.join(require('os').tmpdir(), 'atom_cfg_backup.gs');
  fs.writeFileSync(backup, original, 'utf8');
  let refused = false, msg = '';
  try {
    const hacked = original.replace(
      /(\s{2}STUDENT_CHARGES:\s*\[)/,
      '$1\'MysteryTotalAmount\', ');
    ok_('the fixture column was injected', hacked !== original);
    fs.writeFileSync(path.join(ROOT, CFG), hacked, 'utf8');
    try { run(''); } catch (e) { refused = true; msg = String(e.stdout || '') + String(e.stderr || ''); }
  } finally {
    fs.writeFileSync(path.join(ROOT, CFG), fs.readFileSync(backup, 'utf8'), 'utf8');
    fs.unlinkSync(backup);
  }
  ok_('an unclassified money column stops the generator', refused);
  ok_('...and it says which column, so it can be fixed', /MysteryTotalAmount/.test(msg));
  ok_('...and says what to do about it', /Add each to MONEY|classified nowhere/.test(msg));
  // and the repo is exactly as it was
  eq('src/Config.gs is restored', R(CFG) === original, true);
  ok_('...and the tool runs clean again', /TABLES:/.test(run('')));
}

// ============================================================================================
console.log('\n4) the decisions that cost the most to reverse are in the DDL itself');
// ============================================================================================
{
  const sql = R('docs/schema/001_init.sql');
  /* tenant_id FROM MIGRATION 001. Adding it later means rewriting every row, every index and every
   * policy in a live database holding children's records. It costs nothing now. */
  const tables = (sql.match(/^create table if not exists (\w+) \(/gm) || []).length;
  const tenanted = (sql.match(/tenant_id\s+uuid not null references tenant\(id\)/g) || []).length;
  eq('every table except `tenant` itself carries tenant_id', tenanted, tables - 1);
  /* 🔴 `tables`, NOT `tables - 1` — and this line is where the hole started.
   *
   * `tenant` has no tenant_id column (its row IS the tenant), so it is rightly outside the
   * tenant_isolation loop. This assertion then encoded "...and therefore it needs no RLS at all",
   * which is a different claim entirely, and nobody noticed the difference. The table sat open:
   * probed with the real anon role on 2026-10-23, it could be READ, INSERTED INTO, UPDATED and
   * DELETED FROM by anyone holding the anon key — which ships inside the web app and is public.
   *
   * Supabase's own advisor is what reported it (CRITICAL · RLS Disabled in Public), not us. The
   * assertion that should have caught it was busy agreeing with the mistake.
   *
   * `tenant` now carries a SELECT-only policy keyed on its own id — stricter than every other
   * table, never looser. The exception is declared in tools/pg_rls_spike.js. */
  ok_('...and every one has RLS turned on — including `tenant`',
    (sql.match(/enable row level security/g) || []).length === tables);
  /* ONE POLICY, ALL IDENTICAL. A per-table exception is how one table ends up readable across
   * tenants — so the DDL writes them in a loop rather than by hand. */
  ok_('the isolation policy is generated for every table, not written per table',
    /for t in select tablename from pg_tables/.test(sql) && /create policy tenant_isolation/.test(sql));
  ok_('...and reads the tenant from the JWT, not from the request',
    /auth\.jwt\(\) ->> 'tenant_id'/.test(sql));
  /* THE SHEET IDS ARE KEPT. Four years of LINE messages, slips and audit rows refer to STD-001 and
   * STF-011; a uuid primary key with no code column would orphan all of it. */
  ok_('the sheet ids survive as per-tenant unique codes',
    /create unique index if not exists students_code_uq on students\(tenant_id, "?student_id"?\)/.test(sql));
  /* 🔴 ...AND ONLY WHERE THERE REALLY IS ONE PER ROW (Phase 2.3, 2026-10-13).
   *
   * These indexes used to be generated by guessing the row key from a column name, and sixteen of
   * the forty-eight were wrong — `checkin_staff(tenant_id, staff_id)` asserted one clock-in per
   * teacher for ever, `daily_journal(tenant_id, student_id)` one journal entry per child, and
   * `audit_log(tenant_id, user_id)` one PDPA line per person. On migration day the first row of
   * each would have loaded and every row after it been refused.
   *
   * Named here, because a count would be satisfied by sixteen of the wrong ones. */
  ['checkin_staff', 'checkin_student', 'daily_journal', 'growth_records', 'audit_log', 'hr_audit_log',
   'vaccine_records', 'pickup_persons', 'absence_log', 'work_schedule', 'line_recipients']
    .forEach(t => ok_('🔴 ' + t + ' has NO unique code index — it holds many rows per person',
      !new RegExp('create unique index if not exists ' + t + '_code_uq').test(sql)));
  ok_('🔴 ...and a summer term is keyed by the TERM, not by the child',
    /student_terms_code_uq on student_terms\(tenant_id, "?term_id"?\)/.test(sql));
  ok_('🔴 ...and a survey answer by the ANSWER, not by the survey',
    /survey_responses_code_uq on survey_responses\(tenant_id, "?response_id"?\)/.test(sql));
  /* The first rehearsal with REAL data (2026-11-17) was refused on both: 80 DSPM sessions hold one row
   * per item under one AssessmentID, and the follow-up trail's id is only unique to the second. */
  ok_('🔴 a DSPM row is one ITEM of a session — keyed (assessment_id, item_no), not the session',
    /dspm_assessment_code_uq on dspm_assessment\(tenant_id, "?assessment_id"?, "?item_no"?\)/.test(sql));
  ok_('🔴 the absence follow-up trail has NO unique key — its id repeats within one second',
    !/absence_followup_log_code_uq/.test(sql));
  /* The reserved-word guard. `from` and `to` are columns of STUDENT_TERMS and reserved words in
   * Postgres: unquoted, that one `create table` is a syntax error, which is exactly why the table
   * was missing from staging while sitting in this file. */
  ok_('🔴 every column name is quoted, so a reserved word cannot break a table',
    /"from"\s+date/.test(sql) && /"to"\s+date/.test(sql));
  /* And the file must be applicable TWICE. It was not: the policy loop said `create policy` only,
   * so a second run stopped on the first table and left every table after it unpoliced — which is
   * how student_terms ended up with RLS enabled and no policy at all. */
  ok_('🔴 the isolation policy can be re-applied without failing',
    /drop policy if exists tenant_isolation/.test(sql));
  ok_('the file says it is generated, so nobody edits it by hand',
    /DO NOT EDIT BY HAND/.test(sql));

  /* 🔴 POSTGRES CAN ACTUALLY RUN IT — and until 2026-10-09 it could not.
   *
   * Three tables declared the same column twice, so `create table` would have been rejected and
   * Phase 2 would have stopped on its very first command. Nothing here had ever checked; the suite
   * counted tables, tenant_id and policies, all of which were correct in a file that could not be
   * executed. Two separate causes, both the generator's to absorb:
   *
   *   · DAILY_JOURNAL has UpdatedAt, INJURY_REPORTS and PAY_ADJUSTMENTS have CreatedAt — every
   *     table already gets created_at / updated_at from the generator, and only `id` was guarded;
   *   · STAFF lists the six Pause* columns twice in SCHEMA. Harmless to ensureColumns_, fatal here.
   */
  const dupes = [];
  for (const m of sql.matchAll(/create table if not exists (\w+) \(([\s\S]*?)\n\);/g)) {
    const cols = [...m[2].matchAll(/^ {2}([a-z_]+)\s/gm)].map(x => x[1]);
    const d = [...new Set(cols.filter((c, i) => cols.indexOf(c) !== i))];
    if (d.length) dupes.push(m[1] + ': ' + d.join(','));
  }
  eq('🔴 no table declares the same column twice', dupes, []);

  /* 🔴 ...AND NO TABLE IS DECLARED TWICE EITHER (Phase 2.2, 2026-10-10).
   *
   * A duplicate `create table if not exists` does not fail — it MERGES. `AUDIT_LOG` exists in both
   * workbooks and they are not the same log: the MAIN one records access to school data, the HR one
   * was created as the PDPA access log for salaries and national IDs. Both snake() to `audit_log`,
   * so the generator emitted the name twice and the second was a silent no-op. The file looked
   * right — 54 create statements, 53 tables — and four years of two separate audit trails would
   * have landed in one with nothing to tell them apart.
   *
   * The two workbooks are an ACCESS BOUNDARY, not just storage. Merging them would have dissolved a
   * PDPA control into a convenience. The HR copy is now `hr_audit_log`. */
  {
    const names = [...sql.matchAll(/create table if not exists (\w+) \(/g)].map(m => m[1]);
    const dupTbl = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
    eq('🔴 no table name is emitted twice — `if not exists` merges rather than fails', dupTbl, []);
    ok_('...and the two audit logs are separate tables',
      names.indexOf('audit_log') >= 0 && names.indexOf('hr_audit_log') >= 0);
    // CONTROL: the check can see a collision — it must not pass simply because the regex found none
    ok_('CONTROL: the table-name scan actually read the file', names.length > 50);
    // ...and the generator refuses rather than merging, so this cannot come back by omission
    const gen = R('tools/schema_inventory.js');
    ok_('🔴 the generator refuses a collision instead of emitting it',
      /function assertNoTableCollision/.test(gen) && /assertNoTableCollision\(withCols\)/.test(gen));
  }
  // ...and the reserved four are provided exactly once per table, by the generator
  const RES = ['id', 'tenant_id', 'created_at', 'updated_at'];
  const wrong = [];
  for (const m of sql.matchAll(/create table if not exists (\w+) \(([\s\S]*?)\n\);/g)) {
    if (m[1] === 'tenant') continue;
    RES.forEach(r => {
      const n = (m[2].match(new RegExp('^ {2}' + r + '\\s', 'gm')) || []).length;
      if (n !== 1) wrong.push(m[1] + '.' + r + '=' + n);
    });
  }
  eq('🔴 ...and every table has each reserved column exactly once', wrong, []);

  /* 🔴 AND IT IS IN STEP WITH WHAT THE CODE DECLARES TODAY. The file is generated; a stale copy is
   * a migration that silently drops whatever was added since. On 2026-10-09 it was missing the whole
   * PAY_ADJUSTMENTS table and six columns shipped in v416–v419 — the payslip approval flags, the
   * certificate stamps, the bill-run id and the no-payroll flag. Regenerating is one command, so
   * there is no reason for this ever to be out of date. */
  const { execFileSync } = require('child_process');
  const regen = execFileSync(process.execPath,
    [path.join(__dirname, 'schema_inventory.js'), '--sql'], { encoding: 'utf8' }).replace(/\r\n/g, '\n');
  eq('🔴 the committed schema is exactly what the code generates today',
    regen === sql ? 'in step' : 'STALE — run: node tools/schema_inventory.js --sql > docs/schema/001_init.sql',
    'in step');
}

console.log('\n' + (fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
