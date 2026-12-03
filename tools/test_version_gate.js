/**
 * tools/test_version_gate.js — a phone with no service worker still finds the new release
 *   node tools/test_version_gate.js        (offline: runs the real block from webapp/app.js in a vm)
 *
 * 2026-12-02. On 01–02/12 the phones still running v1.516–1.521 were nearly all iPhones opening the
 * app inside LINE (pwa=0). LINE's browser keeps its own copy of index.html and has no service worker
 * to replace it, so nothing ever told it a release existed. app.js now asks: index.html past every
 * cache → app.js?v=NN → newer than me? → clear caches, reload under ?u=NN. This pins:
 *   1  newer → caches cleared, page replaced with ?u=NN, telemetry 'update'
 *   2  same / older / unreadable / offline → nothing happens
 *   3  never mid-sign-in (?code, liff.state, a hand-off in flight)
 *   4  never while typing / a dialog / a save → and the next resume asks again
 *   5  once per target per tab — a reload that still runs the old build reports updateStuck, no loop
 *   6  the ?u= is removed from the address bar after the reload
 *   7  resume checks are throttled to 5 min; boot always checks
 *   8  when it cannot reload by itself (busy / stuck) → a bar with an อัปเดต button; the tap reloads
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
let pass = 0, fail = 0;
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const src = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('  /* ═══ 🔄 ทุกเครื่องต้องได้รุ่นล่าสุด'), b = src.indexOf('  // ---- after provider: new vs existing user ----');
if (a < 0 || b < a) { console.log('CRASH: version-gate block not found in app.js'); process.exit(1); }
const BLOCK = src.slice(a, b);

function make(o) {
  o = o || {};
  const log = [], sess = Object.assign({}, o.sess), timers = [], listeners = {}, bars = [];
  let href = o.href || 'https://app.test/atom/';
  const ctx = {
    APP_VERSION: o.ver || 'Version 1.523',
    URL, URLSearchParams, console,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    _liffBusy: !!o.liffBusy, liffPending: () => !!o.pending, _busyN: o.busyN || 0,
    location: { get href() { return href; }, get search() { return new URL(href).search; }, get protocol() { return new URL(href).protocol; },
      replace: u => { log.push('replace:' + u); href = u; } },
    history: { state: null, replaceState: (s, t, u) => { log.push('clean:' + u); href = u; } },
    sessionStorage: { getItem: k => (k in sess ? sess[k] : null), setItem: (k, v) => { sess[k] = String(v); } },
    document: { activeElement: o.active ? { tagName: o.active } : null, visibilityState: 'visible',
      querySelector: q => (q === '.modal' && o.modal ? {} : null),
      getElementById: id => bars.find(x => x.id === id && !x.gone) || null,
      createElement: () => { const el = { id: '', attrs: {}, gone: false, innerHTML: '', setAttribute(k, v) { el.attrs[k] = v; },
        remove() { el.gone = true; }, _btn: { disabled: false, onclick: null }, _x: { onclick: null },
        querySelector: q => (q === '.btn' ? el._btn : q === '.ux' ? el._x : null) }; return el; },
      body: { appendChild: el => { bars.push(el); log.push('bar:' + el.id); } },
      addEventListener: (k, fn) => { (listeners[k] = listeners[k] || []).push(fn); } },
    navigator: { serviceWorker: { getRegistration: async () => ({ update: async () => { log.push('sw.update'); } }) } },
    caches: { keys: async () => ['atom-v520', 'atom-v521'], delete: async k => { log.push('cache.delete:' + k); return true; } },
    fetch: async (u, opt) => {
      log.push('fetch:' + (opt && opt.cache) + ':' + /vc=\d+/.test(u));
      if (o.offline) throw new TypeError('Load failed');
      if (o.status) return { ok: false, text: async () => '' };
      return { ok: true, text: async () => (o.html != null ? o.html : '<script defer src="app.js?v=' + (o.latest || 524) + '"></script>') };
    }
  };
  ctx.window = ctx;
  ctx.__atomPerfMark = (t, n) => log.push('mark:' + t + ':' + n);
  ctx.__atomPerfErr = (k, m) => log.push('err:' + k + ':' + m);
  vm.createContext(ctx); vm.runInContext(BLOCK, ctx);
  return { ctx, log, sess, timers, listeners, bars, get href() { return href; } };
}
const settle = () => new Promise(r => setTimeout(r, 20));

(async () => {
  console.log('\n1) มีรุ่นใหม่ → ล้าง cache แล้วโหลดใหม่ด้วยที่อยู่ใหม่');
  {
    const t = make({ ver: 'Version 1.523', latest: 524 });
    ok_('ตรวจตอนเปิดแอป (หลังวาดหน้าแรก 4 วินาที)', t.timers.some(x => x.ms === 4000));
    await t.ctx.__atomVersionCheck(true); await settle();
    ok_('อ่าน index.html แบบไม่ใช้ cache และ URL ใหม่ทุกครั้ง', t.log.includes('fetch:no-store:true'));
    ok_('ลบ cache ของรุ่นเก่าทั้งหมด', t.log.includes('cache.delete:atom-v520') && t.log.includes('cache.delete:atom-v521'));
    ok_('สั่ง service worker ให้อัปเดตด้วย (ถ้ามี)', t.log.includes('sw.update'));
    ok_('โหลดหน้าใหม่ด้วย ?u=524', t.log.some(x => x === 'replace:https://app.test/atom/?u=524'));
    ok_('บันทึกการอัปเดตในการวัดผล', t.log.includes('mark:update:523→524'));
  }
  {
    const t = make({ href: 'https://app.test/atom/?liff.x=1&lang=en', latest: 530 });
    await t.ctx.__atomVersionCheck(true);
    ok_('query เดิมยังอยู่ (เพิ่มแค่ u)', t.log.some(x => /replace:.*lang=en.*u=530/.test(x)));
  }

  console.log('\n2) ไม่มีรุ่นใหม่ / อ่านไม่ได้ → ไม่ทำอะไร');
  for (const [label, o] of [['รุ่นเดียวกัน', { latest: 523 }], ['เก่ากว่า', { latest: 500 }], ['ไม่พบ app.js?v=', { html: '<html></html>' }],
                            ['ออฟไลน์', { offline: true }], ['เซิร์ฟเวอร์ตอบ 404', { status: 404 }]]) {
    const t = make(Object.assign({ ver: 'Version 1.523' }, o));
    await t.ctx.__atomVersionCheck(true);
    ok_(label + ' → ไม่โหลดใหม่ ไม่ลบ cache', !t.log.some(x => /^replace:|^cache\.delete/.test(x)));
  }
  {
    const t = make({ href: 'file:///C:/x/index.html' });
    await t.ctx.__atomVersionCheck(true);
    ok_('เปิดจากไฟล์ในเครื่อง → ไม่ตรวจ', !t.log.some(x => /^fetch/.test(x)));
  }

  console.log('\n3) 🔴 ไม่โหลดใหม่ระหว่างกำลังล็อกอิน');
  for (const [label, o] of [['LINE ส่ง ?code กลับมา', { href: 'https://app.test/atom/?code=abc&state=s' }],
                            ['liff.state', { href: 'https://app.test/atom/?liff.state=%2F' }],
                            ['กำลังส่งไป LINE', { liffBusy: true }], ['รอกลับจาก LINE', { pending: true }]]) {
    const t = make(Object.assign({ latest: 524 }, o));
    await t.ctx.__atomVersionCheck(true);
    ok_(label + ' → ไม่โหลดใหม่', !t.log.some(x => /^replace:/.test(x)));
    ok_('...และไม่จองโควตาครั้งเดียวของแท็บนี้', !t.sess.atom_upd_try);
  }

  console.log('\n4) 🔴 ไม่โหลดใหม่ทับงานที่ทำอยู่');
  for (const [label, o] of [['กำลังพิมพ์', { active: 'INPUT' }], ['ช่องข้อความยาว', { active: 'TEXTAREA' }], ['เปิดหน้าต่างค้างอยู่', { modal: true }],
                            ['กำลังบันทึก', { busyN: 1 }]]) {
    const t = make(Object.assign({ latest: 524 }, o));
    await t.ctx.__atomVersionCheck(true);
    ok_(label + ' → ไม่โหลดใหม่', !t.log.some(x => /^replace:|^cache\.delete/.test(x)));
  }
  {
    const o = { latest: 524, active: 'INPUT' };
    const t = make(o);
    await t.ctx.__atomVersionCheck(false);
    t.ctx.document.activeElement = null;
    await t.ctx.__atomVersionCheck(false);                 // the next resume, straight away
    ok_('กลับมาที่แอปครั้งถัดไป → ถามใหม่ทันที (ไม่ต้องรอ 5 นาที)', t.log.some(x => /^replace:/.test(x)));
  }

  console.log('\n5) 🔴 ครั้งเดียวต่อรุ่นต่อแท็บ — ไม่วนโหลดไม่รู้จบ');
  {
    const t = make({ latest: 524, sess: { atom_upd_try: '524' } });   // we already reloaded for 524 and still run 523
    await t.ctx.__atomVersionCheck(true);
    ok_('ไม่โหลดซ้ำ', !t.log.some(x => /^replace:/.test(x)));
    ok_('...รายงาน updateStuck ให้เห็นในหน้าวัดผล', t.log.includes('err:updateStuck:523→524'));
  }
  {
    const t = make({ latest: 525, sess: { atom_upd_try: '524' } });   // a NEWER release since then
    await t.ctx.__atomVersionCheck(true);
    ok_('มีรุ่นที่ใหม่กว่านั้นอีก → ลองได้อีกครั้ง', t.log.some(x => /^replace:.*u=525/.test(x)));
  }

  console.log('\n6) ล้าง ?u= ออกจากแถบที่อยู่หลังโหลด');
  {
    const t = make({ href: 'https://app.test/atom/?lang=en&u=524', latest: 524 });
    ok_('?u= ถูกลบ ส่วน query อื่นอยู่ครบ', t.href === 'https://app.test/atom/?lang=en');
  }

  console.log('\n7) ตอนกลับมาที่แอป ถามไม่เกินทุก 5 นาที · ตอนเปิดแอปถามเสมอ');
  {
    const t = make({ latest: 523 });
    ok_('ฟังการกลับมาที่แอป (visibilitychange)', (t.listeners.visibilitychange || []).length === 1);
    await t.ctx.__atomVersionCheck(true);
    t.listeners.visibilitychange[0](); await settle();
    ok_('กลับมาภายใน 5 นาที → ไม่ถามซ้ำ', t.log.filter(x => /^fetch/.test(x)).length === 1);
    await t.ctx.__atomVersionCheck(true);
    ok_('บังคับ (ตอนเปิดแอป) → ถาม', t.log.filter(x => /^fetch/.test(x)).length === 2);
  }

  console.log('\n8) แถบ "มีเวอร์ชันใหม่" + ปุ่มอัปเดต (ผอ. 2026-12-02)');
  {
    const t = make({ latest: 524 });
    await t.ctx.__atomVersionCheck(true);
    ok_('โหลดใหม่เองได้ → ไม่ต้องมีแถบ', t.bars.length === 0);
  }
  {
    const t = make({ latest: 524, active: 'INPUT' });
    await t.ctx.__atomVersionCheck(true);
    const b = t.bars[0];
    ok_('กำลังพิมพ์ → ไม่โหลดใหม่ แต่ขึ้นแถบแจ้ง', b && b.id === 'updBar' && !t.log.some(x => /^replace:/.test(x)));
    ok_('...บอกเลขเวอร์ชันใหม่ และมีปุ่มอัปเดต', /มีเวอร์ชันใหม่/.test(b.innerHTML) && /1\.524/.test(b.innerHTML) && />อัปเดต</.test(b.innerHTML));
    ok_('...อ่านได้ด้วยโปรแกรมอ่านหน้าจอ (role=status)', b.attrs.role === 'status');
    await t.ctx.__atomVersionCheck(true);
    ok_('ตรวจซ้ำ → ไม่ซ้อนแถบ', t.bars.filter(x => !x.gone).length === 1);
    b._btn.onclick(); await settle();
    ok_('กดอัปเดต → ล้าง cache และโหลดใหม่ทันที (เป็นการตัดสินใจของผู้ใช้เอง)', t.log.some(x => /^replace:.*u=524/.test(x)) && t.log.includes('cache.delete:atom-v520'));
    ok_('...ปุ่มถูกปิดกันกดซ้ำ', b._btn.disabled === true);
    ok_('...บันทึกว่าเป็นการกดเอง (updateTap)', t.log.includes('mark:updateTap:523→524'));
  }
  {
    const t = make({ latest: 524, sess: { atom_upd_try: '524' } });
    await t.ctx.__atomVersionCheck(true);
    const b = t.bars[0];
    ok_('โหลดแล้วยังค้างรุ่นเก่า → ขึ้นแถบให้กดเอง', !!b);
    b._btn.onclick(); await settle();
    ok_('...กดแล้วใช้ที่อยู่ใหม่จริง (มี t=) ไม่ใช่ที่อยู่เดิมที่ cache ไว้', t.log.some(x => /^replace:.*u=524.*t=\d+/.test(x)));
  }
  {
    const t = make({ latest: 524, modal: true });
    await t.ctx.__atomVersionCheck(true);
    t.bars[0]._x.onclick();
    ok_('กด × → แถบหายไป', t.bars[0].gone === true);
  }
  {
    const t = make({ latest: 524, pending: true });
    await t.ctx.__atomVersionCheck(true);
    ok_('ระหว่างล็อกอิน → ไม่ขึ้นแถบ (ไม่รบกวนขั้นตอนเข้าระบบ)', t.bars.length === 0);
  }
  {
    const t = make({ href: 'https://app.test/atom/?u=524&t=99' });
    ok_('หลังโหลด ล้างทั้ง ?u= และ ?t=', t.href === 'https://app.test/atom/');
  }
  {
    const css = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'styles.css'), 'utf8');
    ok_('แถบอยู่เหนือหน้าต่าง (.modal z 60) และพ้นรอยบากจอ', /#updBar\{[^}]*z-index:70/.test(css) && /#updBar\{[^}]*safe-area-inset-top/.test(css));
  }

  {
    const t = make({ latest: 524 });
    let flushed = 0; t.ctx.__atomPerfFlush = () => { flushed++; t.log.push('flush'); };
    await t.ctx.__atomVersionCheck(true);
    const iF = t.log.indexOf('flush'), iR = t.log.findIndex(x => /^replace:/.test(x));
    ok_('ส่งข้อมูลวัดผล (update) ออกไปก่อนโหลดหน้าใหม่', flushed === 1 && iF >= 0 && iF < iR);
  }
  {
    const api = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'api.js'), 'utf8');
    ok_('การส่งตอนหน้ากำลังปิด ไม่ถูกข้ามเพราะมีการส่งค้างอยู่', /\(sending && !beacon\)\) return;/.test(api));
  }

  console.log('\nC) โค้ด');
  ok_('บล็อกนี้อยู่นอกส่วนที่ test_line_login รันใน vm (ไม่อ้าง APP_VERSION ที่นั่น)',
    src.indexOf('ทุกเครื่องต้องได้รุ่นล่าสุด') > src.indexOf('window.PROVIDER ='));
  const html = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'index.html'), 'utf8');
  ok_('index.html ยังมี app.js?v=NN ให้อ่าน', /app\.js\?v=\d+/.test(html));

  console.log('\ntest_version_gate: ' + (fail ? '❌ ' : '✅ ') + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
