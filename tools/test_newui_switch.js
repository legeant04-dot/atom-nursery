#!/usr/bin/env node
/* test_newui_switch.js — the new look (glass.css) must be invisible until the NewUI switch is on.
 *
 * glass.css ships to every school on every load, so ONE unscoped selector would restyle the live app
 * for everyone the day it is deployed. Every rule must therefore start with html.glassui (inside an
 * @media / @supports block too), the only thing that adds that class is the head script in
 * index.html reading localStorage atom_ui === 'new', and markup that exists only for the new look
 * (.nu-only) must be hidden by styles.css. */
'use strict';
const fs = require('fs'), path = require('path');
const W = p => fs.readFileSync(path.join(__dirname, '..', 'webapp', p), 'utf8').replace(/\r\n/g, '\n');
const css = W('glass.css'), html = W('index.html'), base = W('styles.css');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('  ✗ ' + m)); };

// 1. every selector in glass.css is scoped to html.glassui
const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
const bad = [];
let depth = 0, buf = '';
for (const ch of flat) {
  if (ch === '{') {
    const sel = buf.trim(); buf = '';
    if (sel.startsWith('@')) { depth++; continue; }               // @media / @supports: look inside
    sel.split(',').map(x => x.trim()).filter(Boolean).forEach(x => { if (!/^html\.glassui\b/.test(x)) bad.push(x); });
    depth++; buf = ''; continue;
  }
  if (ch === '}') { depth--; buf = ''; continue; }
  if (ch === ';') { buf = ''; continue; }                           // declarations, not selectors
  buf += ch;
}
ok(bad.length === 0, 'glass.css selectors not scoped to html.glassui: ' + bad.slice(0, 5).join(' | '));
ok(/html\.glassui\b/.test(flat), 'glass.css has rules at all');

// 2. index.html: loads glass.css AFTER styles.css; the class comes only from atom_ui === 'new'
const iS = html.indexOf('styles.css?v='), iG = html.indexOf('glass.css?v=');
ok(iS > 0 && iG > iS, 'glass.css is linked after styles.css');
const adds = html.match(/classList\.add\('glassui'\)/g) || [];
ok(adds.length === 1, 'exactly one place adds the glassui class (found ' + adds.length + ')');
ok(/localStorage\.getItem\('atom_ui'\)===\s*'new'\)\s*document\.documentElement\.classList\.add\('glassui'\)/.test(html), 'the class is added only when atom_ui is "new"');
ok(html.indexOf("classList.add('glassui')") < iS, 'the class is decided before the stylesheets (no flash of the other look)');

// 3. the app itself never switches the look on (only the switch / the mockup may)
const app = W('app.js');
ok(!/classList\.add\(\s*['"]glassui['"]\s*\)/.test(app), 'app.js does not add glassui on its own');
{ const w = app.match(/localStorage\.setItem\(\s*['"]atom_ui['"]/g) || [];
  ok(w.length === 1, 'app.js writes atom_ui in exactly one place (found ' + w.length + ')');
  const i = app.indexOf("localStorage.setItem('atom_ui'"), near = app.slice(Math.max(0, i - 400), i + 200);
  ok(/api\('schoolConfig'/.test(near) && /sc\.NewUI/.test(near), '...and only from the server answer (schoolConfig.NewUI)');
  ok(/typeof sc\.NewUI !== 'boolean'\) return/.test(near), '...and a failed / old-server answer changes nothing');
  const L = app.indexOf('window.LOGIN_REAL'), L2 = app.indexOf('setHeader(); GO(initialScreen())', L);
  ok(L > 0 && i > L && i < L2, '...asked inside LOGIN_REAL, before the first screen (same batch, no extra round trip)'); }

// 4. new-look-only markup is hidden in the current look
ok(/(^|\n)\.nu-only\{display:none;?\}/.test(base), 'styles.css hides .nu-only');
ok(/html\.glassui \.nu-only\{display:block;?\}/.test(css), 'glass.css shows .nu-only');

// 5. the 12-group manage hub hides the old menu, so every old menu tool must still have a way in
{ const i0 = app.indexOf('const MENU=['), i1 = app.indexOf('const amenu=', i0);
  const h0 = app.indexOf('const HUB=['), h1 = app.indexOf('window._MHUB=HUB', h0);
  const menuFns = [...app.slice(i0, i1).matchAll(/,\s*(?:'([^']+)'|"([^"]+)")\s*\]/g)].map(m => m[1] || m[2]);
  const hub = app.slice(h0, h1);
  const missing = menuFns.filter(f => hub.indexOf(f) < 0);
  ok(i0 > 0 && h0 > 0 && menuFns.length >= 20, 'found the manage MENU (' + menuFns.length + ' tools) and the HUB');
  ok(missing.length === 0, 'every manage MENU tool is reachable from a hub group — missing: ' + missing.join(', '));
  ok(/class="mg-old"/.test(app) && /html\.glassui \.mg-old\{display:none/.test(css), 'the old menu is hidden only in the new look'); }

// 6. the server switch: Orvia's, per school, off unless deliberately on
{ const R = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
  const eng = R('webapp/engine.js'), staff = R('src/Staff.gs'), conf = R('src/Config.gs');
  const m = eng.match(/NewUI:(\/\^\(on\|true\|1\|new\)\$\/i\.test\(String\(cfg\.NewUI==null\?'':cfg\.NewUI\)\.trim\(\)\))/);
  ok(!!m, 'engine schoolConfig returns NewUI as a boolean');
  if (m) { const f2 = new Function('cfg', 'return ' + m[1]);
    const cases = [[undefined, false], ['', false], ['off', false], ['of', false], ['false', false], [false, false], ['nope', false],
      ['on', true], [' ON ', true], ['true', true], [true, true], ['new', true], [1, true]];
    const wrong = cases.filter(([v, want]) => f2({ NewUI: v }) !== want).map(([v]) => JSON.stringify(v));
    ok(wrong.length === 0, 'NewUI: no row / typo / off = old look; on/true/new = new look — wrong for: ' + wrong.join(', ')); }
  const sc = eng.slice(eng.indexOf('setSchoolConfig: p =>'), eng.indexOf('leaveResetReminder:'));
  const ss = staff.slice(staff.indexOf('function handleSetSchoolConfig'), staff.indexOf('function handleSetSchoolConfig') + 2500);
  const cv = staff.slice(staff.indexOf('function handleSetConfigVal'), staff.indexOf('function handleSetConfigVal') + 1200);
  ok(sc.length > 50 && ss.length > 50 && cv.length > 50 && !/NewUI/.test(sc + ss + cv), 'no school admin can flip it: NewUI is on none of the three write whitelists');
  ok(!/\['NewUI'/.test(conf), 'no default row: a new school (and Setup) never gets the new look by accident'); }

console.log((fail ? 'FAILED' : 'PASSED') + ' — ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
