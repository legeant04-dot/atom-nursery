#!/usr/bin/env node
/* build_glass_mockup.js — Offline Mockup of the REAL app with the proposed AllPay + Liquid Glass skin.
 *
 *   node tools/build_glass_mockup.js        → dist_glass/  (gitignored)
 *   node tools/serve.js 8096 dist_glass     → open on this computer or any phone on the same Wi-Fi
 *
 * What it is: a copy of webapp/ that runs on mock data only (MODE:'mock', no GAS_URL, no FAST_URL,
 * no LIFF, no Google client) with the NEW LOOK switched on (webapp/glass.css, the real one — the
 * same file the school gets when its NewUI switch is turned on), plus two local-only files from
 * design/: mockup-panel.js (🧪 role switch + issue notes) and devices.html (📱 every role on every
 * screen size, camera cut-outs included). Nothing here can reach the live school: the CONFIG line is replaced whole, and the
 * build refuses to finish if any live address is still in the copied api.js.
 * The service worker is disabled so a tester always sees the newest build and the mockup never
 * caches itself over the real app on the same origin. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'webapp'), OUT = path.join(ROOT, 'dist_glass'), DES = path.join(ROOT, 'design');
const SKIP = new Set(['CNAME', 'sw.js']);

function copyDir(a, b) {
  fs.mkdirSync(b, { recursive: true });
  for (const e of fs.readdirSync(a, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const s = path.join(a, e.name), d = path.join(b, e.name);
    e.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
  }
}
function must(cond, msg) { if (!cond) { console.error('✗ ' + msg); process.exit(1); } }

for (const f of ['mockup-panel.js', 'devices.html']) must(fs.existsSync(path.join(DES, f)), 'missing design/' + f);
fs.rmSync(OUT, { recursive: true, force: true });
copyDir(SRC, OUT);

// 1. api.js — mock CONFIG, whole line replaced
const apiP = path.join(OUT, 'api.js');
let api = fs.readFileSync(apiP, 'utf8');
const cfgRe = /^window\.CONFIG = \{.*\};\s*$/m;
must(cfgRe.test(api), 'CONFIG line not found in api.js');
api = api.replace(cfgRe, "window.CONFIG = { MODE: 'mock', GAS_URL: '', DEMO_MODE: true };");
must(!/script\.google\.com\/macros|run\.app/.test(api.match(/^window\.CONFIG.*$/m)[0]), 'live address left in CONFIG');
fs.writeFileSync(apiP, api);

// 2. index.html — theme on, no service worker, theme css + panel
const idxP = path.join(OUT, 'index.html');
let html = fs.readFileSync(idxP, 'utf8');
const stamp = Date.now();
html = html.replace(/(<head[^>]*>)/, `$1
  <script>/* Offline Mockup: the device page passes ?mockrole= &ui=new|old &theme= &sat= &sab= per frame.
       ui/theme go into the same keys the real app reads (atom_ui / atom_theme) BEFORE its own head
       scripts run; sat/sab stand in for the camera / home-bar insets, which a desktop iframe reports
       as 0 — styles.css and glass.css read var(--sat, env(...)) in this copy only. Default: new look. */
    (function(){ var q=new URLSearchParams(location.search), d=document.documentElement;
      try{ if(q.get('ui')) localStorage.setItem('atom_ui', q.get('ui')==='old'?'old':'new');
           else if(!localStorage.getItem('atom_ui')) localStorage.setItem('atom_ui','new');
           if(q.get('theme')) localStorage.setItem('atom_theme', q.get('theme')==='dark'?'dark':'light'); 
           /* ?mockrole= starts from a signed-out device: a session left by the last role tried would load
              over the sign-in screen (guest) or race the auto-login (another role) — mock data only, no real account */
           if(q.get('mockrole')) ['atom_session','atom_me','atom_session_token'].forEach(function(k){ localStorage.removeItem(k); }); }catch(e){}
      if(q.get('sat')) d.style.setProperty('--sat', (+q.get('sat')||0)+'px');
      if(q.get('sab')) d.style.setProperty('--sab', (+q.get('sab')||0)+'px');
    })();
  </script>
  <script>/* Offline Mockup: no service worker — always the newest build, never cached over the real app */
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister())).catch(()=>{});
      if (window.caches) caches.keys().then(ks => ks.forEach(k => caches.delete(k))).catch(()=>{});
      try { Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.reject(new Error('mockup')) }); } catch (e) {}
    }
  </script>`);
must(/<link rel="stylesheet" href="glass\.css\?v=\d+" \/>/.test(html), 'glass.css link not found in index.html');
html = html.replace(/(styles|glass)\.css\?v=(\d+)/g, `$1.css?v=$2.${stamp}`);   // a rebuilt theme is never served from cache
must(/<script defer src="app\.js\?v=\d+"><\/script>/.test(html), 'app.js script not found');
html = html.replace(/(<script defer src="app\.js\?v=\d+"><\/script>)/, `$1\n  <script defer src="mockup-panel.js?t=${stamp}"></script>`);
html = html.replace(/<title>([^<]*)<\/title>/, '<title>🧪 Mockup · $1</title>');
fs.writeFileSync(idxP, html);

// safe-area insets: read --sat/--sab first so the device page can simulate a notch inside an iframe
for (const css of ['styles.css', 'glass.css']) {
  const p = path.join(OUT, css);
  const t = fs.readFileSync(p, 'utf8')
    .replace(/env\(safe-area-inset-top,\s*0(px)?\)/g, 'var(--sat,env(safe-area-inset-top,0px))')
    .replace(/env\(safe-area-inset-bottom,\s*0(px)?\)/g, 'var(--sab,env(safe-area-inset-bottom,0px))');
  fs.writeFileSync(p, t);
}
fs.copyFileSync(path.join(DES, 'devices.html'), path.join(OUT, 'devices.html'));
fs.copyFileSync(path.join(DES, 'mockup-panel.js'), path.join(OUT, 'mockup-panel.js'));

const port = process.argv[2] || 8096;
const ips = [].concat(...Object.values(os.networkInterfaces())).filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
console.log('✓ dist_glass/ built (mock data only, service worker off)');
console.log('  start:   node tools/serve.js ' + port + ' dist_glass');
console.log('  here:    http://localhost:' + port + '   ·  📱 every screen size: /devices.html');
ips.forEach(ip => console.log('  phone:   http://' + ip + ':' + port + '   (same Wi-Fi)'));
