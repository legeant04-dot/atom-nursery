#!/usr/bin/env node
/* test_safe_area.js — the top bar must clear the iPhone camera (Dynamic Island / notch).
 * index.html asks for viewport-fit=cover + black-translucent, which lets the app draw under the camera
 * when opened from the home screen; only safe-area-inset-top on .topbar keeps the bar out from under it.
 * It must come AFTER every rule that sets the .topbar padding shorthand, or the shorthand wins. */
'use strict';
const fs = require('fs'), path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'styles.css'), 'utf8').replace(/\r\n/g, '\n');
const html = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'index.html'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('  ✗ ' + m)); };

ok(/viewport-fit=cover/.test(html), 'index.html still uses viewport-fit=cover (if removed, this test can go too)');
const inset = css.search(/\.topbar\{padding-top:calc\([^;]*env\(safe-area-inset-top/);
ok(inset >= 0, '.topbar reserves env(safe-area-inset-top)');
let last = -1, re = /\.topbar\{[^}]*\bpadding:/g, m;
while ((m = re.exec(css))) last = m.index;
ok(inset > last, 'the inset rule comes after the last .topbar padding shorthand (' + last + ' vs ' + inset + ')');
ok(/\.modal \.sheet\{padding-bottom:calc\([^;]*safe-area-inset-bottom/.test(css), 'sheets clear the home indicator');
ok(/max-height:min\(85vh,calc\(100vh - env\(safe-area-inset-top/.test(css), 'sheets never grow under the camera');
console.log((fail ? 'FAILED' : 'PASSED') + ' — ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
