/**
 * tools/test_datepicker.js — the app's own date / month picker (2026-12-24)
 *   node tools/test_datepicker.js
 *
 * 86 fields (64 date, 22 month) decide leave, attendance and money from `.value` in ISO form. The
 * picker must therefore change NOTHING about what a field holds or which events it fires — only what
 * the person sees. This pins that contract, and the min/max rules, against the real code in app.js.
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const R = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
function eq(l, got, want) {
  const o = JSON.stringify(got) === JSON.stringify(want);
  console.log((o ? '  ok   ' : '  FAIL ') + l + (o ? '' : '\n         got =' + JSON.stringify(got) + '\n         want=' + JSON.stringify(want)));
  o ? pass++ : fail++;
}
function ok_(l, c) { console.log((c ? '  ok   ' : '  FAIL ') + l); c ? pass++ : fail++; }

const app = R('webapp/app.js'), css = R('webapp/styles.css'), glass = R('webapp/glass.css');
const a = app.indexOf("  const DP_SEL='input[type=\"date\"],input[type=\"month\"],input[type=\"time\"]';");
const b = app.indexOf('  window.dpOpen = dpOpen;');
ok_('อ่านบล็อกตัวเลือกวันที่ใน app.js ได้', a > 0 && b > a);
const block = app.slice(a, b);

console.log('\n1) ค่าในช่องยังเป็นรูปแบบเดิม และ event เดิมยังทำงาน');
ok_('🔴 เขียนค่าแบบ ISO ลงช่องเดิม (ไม่เปลี่ยนชนิดของช่อง)', /el\.value=iso;/.test(block) && !/\.type\s*=\s*['"]text/.test(block));
ok_('🔴 ยิงทั้ง input และ change (onchange="…" เดิมทุกจุดยังทำงาน)',
  /dispatchEvent\(new Event\('input',\{bubbles:true\}\)\)/.test(block) && /dispatchEvent\(new Event\('change',\{bubbles:true\}\)\)/.test(block));
ok_('ช่องวันได้ YYYY-MM-DD · ช่องเดือนได้ YYYY-MM', /dpCommit\(dpIso\(DP\.y,i\)\)/.test(block) && /data-v="\$\{iso\}"/.test(block));
ok_('🔴 ช่องที่ปิด / อ่านอย่างเดียว ไม่เปิดปฏิทิน', /!el\.disabled && !el\.readOnly/.test(block));
ok_('🔴 ไม่ใช่ .modal (ตัวจัดการกว่าสิบจุดหา .modal ตัวแรกบนหน้า)', !/className='modal|class="modal/.test(block) && /className='dp-ov'/.test(block));
ok_('⏰ ช่องเวลาใช้ตัวเลือกเดียวกัน (v547)', /if\(el\.type==='time'\) return tpOpen\(el\);/.test(block));
ok_('🔴 ⏰ เขียนค่า HH:MM ครบสองหลัก', /dpCommit\(p2\(DP\.h\)\+':'\+p2\(DP\.mi\)\)/.test(block));
ok_('🔴 ⏰ เลือกได้ละเอียดถึงนาที (−1 / +1) และข้ามเที่ยงคืนได้', /data-dp="step" data-v="-1"/.test(block) && /x=\(x\+1440\)%1440/.test(block));
ok_('🔴 ⏰ ต้องกดตกลงจึงบันทึก (แตะนาทีอย่างเดียวยังไม่เปลี่ยนค่า)', /if\(a==='mi'\)\{ DP\.mi=\+v; return dpDraw\(\); \}/.test(block));
ok_('🔴 การลากเลื่อนจอบนช่องวันที่ ไม่เปิดปฏิทิน', /Math\.abs\(p\.clientX-s\.x\)>10 \|\| Math\.abs\(p\.clientY-s\.y\)>10\)\) return/.test(block));
ok_('ช่องที่ required ไม่มีปุ่ม "ล้าง"', /const canClear = !DP\.el\.required;/.test(block));

console.log('\n2) min / max ของช่อง (รันโค้ดจริง)');
{
  const fnSrc = ['dpIso', 'dpBounds', 'dpOut', 'dpMonthOut', 'dpYearOut'].map(n => {
    const m = new RegExp('  const ' + n + ' = [^\\n]*(?:\\n    [^\\n]*)*').exec(block); return m ? m[0] : '';
  }).join('\n');
  const f = new Function('p2', fnSrc + '\nreturn {dpIso,dpBounds,dpOut,dpMonthOut,dpYearOut};')(n => String(n).padStart(2, '0'));
  const bd = f.dpBounds({ type: 'date', min: '2026-12-24', max: '2027-01-10' });
  eq('ขอบเขตช่องวัน', bd, { lo: '2026-12-24', hi: '2027-01-10' });
  eq('ก่อน min ใช้ไม่ได้ · วันที่ min ใช้ได้ · หลัง max ใช้ไม่ได้',
    [f.dpOut('2026-12-23', bd), f.dpOut('2026-12-24', bd), f.dpOut('2027-01-11', bd)], [true, false, true]);
  eq('เดือนที่มีบางวันในช่วง ยังเลือกได้ (ธ.ค. 69 / ม.ค. 70) · ก.พ. 70 ไม่ได้',
    [f.dpMonthOut(2026, 11, bd), f.dpMonthOut(2027, 0, bd), f.dpMonthOut(2027, 1, bd)], [false, false, true]);
  eq('ปี: 2025 ไม่ได้ · 2026 ได้', [f.dpYearOut(2025, bd), f.dpYearOut(2026, bd)], [true, false]);
  const bm = f.dpBounds({ type: 'month', min: '2026-06', max: '' });
  eq('ช่องเดือน: min ครอบทั้งเดือน', [f.dpMonthOut(2026, 4, bm), f.dpMonthOut(2026, 5, bm)], [true, false]);
  eq('ไม่มี min/max → เลือกได้ทุกวัน', f.dpOut('1990-01-01', f.dpBounds({ type: 'date', min: '', max: '' })), false);
}

console.log('\n3) หน้าตา');
ok_('ปีไทยเป็น พ.ศ. · อังกฤษเป็น ค.ศ.', /const dpYear = y => EN\(\) \? y : y\+543;/.test(block));
ok_('กดหัวเดือนขึ้นไปเลือกเดือน → ปี ได้', /if\(DP\.view==='days'\) DP\.view='months'; else \{ DP\.view='years'/.test(block));
ok_('วันที่เลือกเป็นวงกลมสีน้ำเงินของแอป', /\.dp-d\.sel\{background:var\(--blue\)/.test(css));
ok_('ทั้งสองหน้าตา: ตัวหลักใน styles.css · กระจกใน glass.css', /^\.dp\{/m.test(css) && /html\.glassui \.dp\{/.test(glass));

console.log('\n' + (fail ? 'FAILED' : 'PASSED') + ' ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
