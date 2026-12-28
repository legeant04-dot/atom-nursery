/**
 * tools/test_combined_notify.js — ออกบิลรวม must SAY whether the parents were told
 *   node tools/test_combined_notify.js
 *
 * 2026-12-27: `const notify = <checkbox>` hid the app's notify(), so after the bills were written the result
 * message threw "o is not a function" — on success and on failure alike. The function is lifted out and run.
 */
const path = require('path'), fs = require('fs');
const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok_ = (l, c) => { console.log((c ? '  ok   ' : '  FAIL ') + l); c ? pass++ : fail++; };
const src = /window\.A_issueCombinedDo=async[\s\S]*?\n    \} \};/.exec(app)[0];

async function run({ tick = true, notifyFails = false, past = false, yes = true, billed = ['S1'] } = {}) {
  const calls = [], said = [], win = {};
  const m = { querySelectorAll: () => [{ value: 'S1' }, { value: 'S2' }], remove() {},
    querySelector: q => q === '#icMonth' ? { value: '2027-01' } : { checked: tick } };
  await new Function('window', 'EN', 'toast', 'icPast', 'confirm', 'monthNameYear', 'api', 'err', 'confirmSaved', 'A_skippedModal', 'notify', src + '\nreturn window.A_issueCombinedDo;')(
    win, () => false, () => {}, () => past, () => yes, x => x,
    async (a, p) => { calls.push([a, p]); if (a === 'notifyBills' && notifyFails) throw new Error('x'); return { created: billed.length, students: billed.map(studentId => ({ studentId })), skipped: [] }; },
    e => { throw e; }, () => {}, () => {}, (type, text) => said.push([type, text]))(
    { closest: () => m, disabled: false, innerHTML: '' });
  return { calls, said };
}
(async () => {
  let r = await run();
  ok_('success is said', r.said.length === 1 && r.said[0][0] === 'ok' && /แจ้งผู้ปกครองแล้ว/.test(r.said[0][1]));
  ok_('only the child actually billed is notified', JSON.stringify(r.calls[1]) === '["notifyBills",{"studentIds":["S1"],"month":"2027-01"}]');
  r = await run({ notifyFails: true });
  ok_('failure is said too, as a warning', r.said.length === 1 && r.said[0][0] === 'warn');
  ok_('...and the bills are not issued a second time', r.calls.filter(c => c[0] === 'issueBillsFor').length === 1);
  r = await run({ tick: false });
  ok_('box unticked — nobody notified, nothing claimed', r.calls.length === 1 && r.said.length === 0);
  r = await run({ past: true, yes: false });
  ok_('a past month that is not confirmed issues nothing', r.calls.length === 0);
  /* การเงิน › รอบบิล, both buttons: these never threw, they said "แจ้งผู้ปกครองแล้ว" over a send that had failed */
  for (const [name, args] of [['A_cycleIssuePausedDo', []], ['A_cycleIssueDo', [5]]]) {
    const body = new RegExp('window\\.' + name + '=async[\\s\\S]*?btn\\.disabled=false; \\} \\};').exec(app)[0];
    const go = async (tick, fails) => {
      const saved = [], said = [], kids = [{ studentId: 'S1' }];
      const win = { _CYCLE: { month: '2027-01', pausedGroup: { students: kids }, groups: [{ day: 5, students: kids }] } };
      new Function('window', 'EN', 'api', 'confirmSaved', 'notify', 'GO', 'err', 'A_skippedModal', body)(win, () => false,
        async x => { if (x === 'notifyBills' && fails) throw new Error('x'); return { created: 1, students: kids, skipped: [] }; },
        x => saved.push(x), (type) => said.push(type), () => {}, e => { throw e; }, () => {});
      await win[name](...args, { closest: () => ({ querySelector: () => ({ checked: tick }), remove() {} }) });
      return { claimed: /แจ้งผู้ปกครองแล้ว/.test(saved[0]), n: saved.length, said: said.join() };
    };
    ok_(name + ' — sent: says so', JSON.stringify(await go(true, false)) === '{"claimed":true,"n":1,"said":""}');
    ok_(name + ' — failed: does not claim it, and warns', JSON.stringify(await go(true, true)) === '{"claimed":false,"n":1,"said":"warn"}');
    ok_(name + ' — unticked: silent', JSON.stringify(await go(false, false)) === '{"claimed":false,"n":1,"said":""}');
  }
  // the same trap anywhere else: a local called `notify` in a function that also calls notify()
  const bad = app.split(/\n  (?=window\.|function |const |async function )/).filter(b => /\b(?:const|let|var) notify\s*=/.test(b) && /[^.\w]notify\(/.test(b));
  ok_('no other function hides notify() from itself', bad.length === 0);
  console.log((fail ? 'FAILED ' : 'PASSED ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e.message); process.exit(1); });
