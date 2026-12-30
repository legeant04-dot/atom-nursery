/* A picture people must READ is stored big enough to read (2026-12-30: the 2570 holiday notice was kept at 465×640). */
const fs = require('fs'), path = require('path');
const app = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
let ok = 0, bad = 0; const is = (n, v) => { v ? ok++ : bad++; console.log((v ? '✅ ' : '❌ ') + n); };
const cut = (a, b) => { const i = app.indexOf(a), j = app.indexOf(b, i); return app.slice(i, j); };
(async () => {
  const docSrc = cut('async function docImage(f)', '  // HTML for a photo field');
  const run = sizes => { const asked = []; const f = new Function('compressImage', docSrc + '; return docImage;')(
    async (_, px) => { asked.push(px); return 'x'.repeat(sizes[px] || 0); }); return f({}).then(u => ({ asked, n: u.length })); };
  let r = await run({ 2000: 800000 }); is('an ordinary page is kept at 2000px', r.asked.join() === '2000' && r.n === 800000);
  r = await run({ 2000: 1900000, 1600: 1200000 }); is('🔴 a heavy page steps down instead of being refused by the host', r.asked.join() === '2000,1600' && r.n < 1500000);
  const max = Number(/const MAX_BODY = ([\de.]+)/.exec(fs.readFileSync(path.join(__dirname, '..', 'server', 'host.js'), 'utf8'))[1]);
  is('the ceiling stays under the host limit', max >= 1500000 + 100000);
  const line = app.split('\n').find(l => l.includes('const imgFull =')); const full = new Function(line + '; return imgFull;')();
  const D = 'https://drive.google.com/thumbnail?id=abc&sz=';
  is('zoom asks Drive for the big one', full(D + 'w1000') === D + 'w2000');
  is('...and leaves every other address alone', ['data:image/jpeg;base64,sz=w1000', 'https://x.test/a.jpg', ''].every(u => full(u) === u));
  for (const id of ['anImg', 'lDoc', 'stf_InsCard', 'fsSlip']) is(id + ' is a document', new RegExp("photoField\\('" + id + "',[^\\n]*,false,true\\)").test(app));
  is('faces and food stay small', ['sf_Photo', 'pf_Photo', 'stf_Photo', 'fiPhoto'].every(id => !new RegExp("photoField\\('" + id + "',[^\\n]*,true,true\\)").test(app)));
  is('the picker honours the mark', /inp\.dataset\.doc\?docImage\(f\):compressImage\(f\)/.test(app));
  console.log(`\n${bad ? '❌' : '✅'} ${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})();
