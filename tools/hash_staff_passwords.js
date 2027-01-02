/**
 * tools/hash_staff_passwords.js — slip passwords typed before 2027-01-01 are plain text; turn them into hashes.
 *   ATOM_PG_ENV=atom-prod.env node tools/hash_staff_passwords.js            counts only, changes nothing
 *   ATOM_PG_ENV=atom-prod.env node tools/hash_staff_passwords.js --apply    AFTER the release that can read hashes
 * The person keeps the same password. '1234' (the old default) is cleared: it was never chosen. Prints counts, never a value.
 */
const path = require('path'), fs = require('fs'), vm = require('vm'), crypto = require('crypto');
const { connect } = require('./pg_lib.js');
const PG = require('./pg_engine.js');
const box = { Utilities: { getUuid: () => crypto.randomUUID() } };
vm.createContext(box); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'Password.gs'), 'utf8'), box);
(async () => {
  const { client: c } = await connect(), apply = process.argv.includes('--apply');
  try {
    await c.query('begin');
    const rows = (await c.query("select id, tenant_id, password_hash h from staff where coalesce(password_hash,'') <> '' and password_hash not like 'p2$%' for update")).rows;
    const dflt = rows.filter(r => r.h === '1234').length;
    console.log('plain text: ' + rows.length + ' (of which the old default: ' + dflt + ')');
    if (apply) {
      for (const r of rows) await c.query('update staff set password_hash = $1 where id = $2', [r.h === '1234' ? null : box.slipPwHash_(r.h), r.id]);
      for (const t of new Set(rows.map(r => r.tenant_id))) await PG.bumpCacheVersions(c, t, ['STAFF']);
      await c.query('commit'); console.log('hashed: ' + rows.length);
    } else { await c.query('rollback'); console.log('dry run — nothing changed'); }
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { await c.end(); }
})().catch(e => { console.error('failed: ' + (e.code || e.message)); process.exit(1); });
