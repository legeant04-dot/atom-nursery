/**
 * tools/test_delete_confirms.js — two delete buttons that did nothing (found 2026-12-27)
 *   node tools/test_delete_confirms.js
 *
 * A_otwDel (ลบวันงดคิด OT) and A_certClear (ลบไฟล์ใบประกาศ) awaited confirmBox(), a helper that was
 * never written: the tap threw before reaching the server and nothing on screen said so.
 * Both functions are lifted out of app.js and run, with only the app's own names stubbed.
 */
const path = require('path'), fs = require('fs');
const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok_ = (l, c) => { console.log((c ? '  ok   ' : '  FAIL ') + l); c ? pass++ : fail++; };
const grab = n => { const m = new RegExp('window\\.' + n + ' = async[\\s\\S]*?\\n  \\};').exec(app); if (!m) throw new Error(n + ' not found'); return m[0]; };

async function run(name, args, answer) {
  const calls = [], win = {};
  const btn = { textContent: 'x', disabled: false, closest: () => ({ remove() {} }) };
  const noop = () => {};
  new Function('window', 'OTW', 'EN', 'confirm', 'api', 'toast', 't', 'CAL_redraw', 'A_otWaiveRender', 'A_certSettings', 'err', grab(name))(
    win, { days: [{ from: 'a' }, { from: 'b' }] }, () => false, () => answer,
    async (a, p) => { calls.push([a, p]); return { days: [] }; }, noop, s => s, noop, noop, noop, e => { throw e; });
  await win[name](...args, btn);
  return calls;
}
(async () => {
  ok_('no call to the helper that does not exist', !/\bconfirmBox\(/.test(app));
  let c = await run('A_otwDel', [0], true);
  ok_('ลบวันงดคิด OT — removes exactly the chosen entry', c.length === 1 && c[0][0] === 'saveOtWaiveDays' && JSON.stringify(c[0][1].days) === '[{"from":"b"}]');
  ok_('...and "cancel" sends nothing', (await run('A_otwDel', [0], false)).length === 0);
  c = await run('A_certClear', ['sig'], true);
  ok_('ลบไฟล์ใบประกาศ — clears exactly the chosen file', c.length === 1 && c[0][0] === 'saveCertAsset' && c[0][1].which === 'sig' && c[0][1].clear === true);
  ok_('...and "cancel" sends nothing', (await run('A_certClear', ['sig'], false)).length === 0);
  console.log((fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e.message); process.exit(1); });
