/* build_design_role.js — ประกอบหน้าม็อกอัป "หน้าย่อย" ของแต่ละ Role ให้เป็นไฟล์ HTML ที่จบในตัว
 *
 *   node tools/build_design_role.js parent      → design/allpay-parent-screens.html
 *
 * ทำไมต้องประกอบ: html_to_figma รับเฉพาะเอกสารที่จบในตัว (ไม่ดึง CSS ภายนอก) แต่เราไม่อยากคัดลอก
 * ชุดส่วนประกอบ AllPay + iOS 18 ไปไว้ในทุกไฟล์ — คัดลอกแล้วจะเริ่มต่างกันทีละนิดเหมือนที่หน้าแอปเป็นอยู่
 * (docs/UI_AUDIT.md) · จึงมีต้นฉบับเดียว:
 *   - CSS หลัก  = <style> ใน design/theme-allpay-parent.html (ชุดที่ ผอ. อนุมัติ 30 ต.ค.)
 *   - CSS เพิ่ม = design/allpay-extra.css (ฟอร์ม · แผ่นล่าง · สถานะ)
 *   - เนื้อหา   = design/screens/<role>.html (เฉพาะ .grid ของโทรศัพท์)
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), D = path.join(ROOT, 'design');
const role = process.argv[2];
const TITLES = { parent: 'ผู้ปกครอง', teacher: 'คุณครู', leader: 'หัวหน้าครู', admin: 'แอดมิน', observer: 'ผู้สังเกตการณ์', guest: 'ผู้ใช้ทั่วไป / ใบสมัคร',
  'glass-parent': 'ผู้ปกครอง · Liquid Glass (นำร่อง)', 'glass-teacher': 'คุณครู + หัวหน้าครู · Liquid Glass', 'glass-guest': 'ผู้ใช้ทั่วไป / ใบสมัคร · Liquid Glass', 'glass-admin': 'แอดมิน · Liquid Glass', 'glass-observer': 'ผู้สังเกตการณ์ · Liquid Glass' };
if (!TITLES[role]) { console.error('usage: node tools/build_design_role.js <' + Object.keys(TITLES).join('|') + '>'); process.exit(1); }

const base = fs.readFileSync(path.join(D, 'theme-allpay-parent.html'), 'utf8');
const m = /<style>([\s\S]*?)<\/style>/.exec(base);
if (!m) { console.error('no <style> in theme-allpay-parent.html'); process.exit(1); }
const extra = fs.readFileSync(path.join(D, 'allpay-extra.css'), 'utf8');
/* "@@include <part> [on=<tab>]" — ชิ้นที่ใช้ซ้ำอยู่ใน design/screens/parts/ · จอก่อน/หลังจึงเป็น markup ชุดเดียวกันจริง */
const glass = role.startsWith('glass-');
/* ชิ้นซ้อนชิ้นได้ (ลึกสุด 4 ชั้น) · "@@include-role <role>" ดึงหน้าย่อยทั้งไฟล์ของ Role อื่นมาใส่ แล้วสวมกระจกให้ทุกจอ */
const expand = (src, depth) => depth > 4 ? src : src
  .replace(/^@@include-role ([\w-]+)\s*$/gm, (_, r) =>
    expand(fs.readFileSync(path.join(D, 'screens', r + '.html'), 'utf8'), depth + 1)
      .replace(/class="phone"/g, 'class="phone glass"'))
  .replace(/^@@include ([\w-]+)(?: on=(\w+))?\s*$/gm, (_, part, on) =>
    expand(fs.readFileSync(path.join(D, 'screens', 'parts', part + '.html'), 'utf8'), depth + 1)
      .replace(/\{\{on:(\w+)\}\}/g, (__, k) => (k === on ? 'on' : '')));
const body = expand(fs.readFileSync(path.join(D, 'screens', role + '.html'), 'utf8'), 0);
const GLASS_LEDE = '<p class="lede">ธีม AllPay + iOS 18 เดิม (ผอ. อนุมัติ 30 ต.ค.) + ชั้น Liquid Glass ใน <code>design/glass.css</code> · '
  + 'กระจกเฉพาะส่วนควบคุม: แถบบน · การ์ดหัว · แท็บล่าง · แผ่นล่าง · ปุ่มรอง — รายการเงินเป็นพื้นทึบ 100% · '
  + 'iPhone ได้แบบเบลอ (ไม่มีการหักเหแสง เพราะ Safari ทำไม่ได้) · ป้ายข้อความจากแอปจริง v536 โหมดทดลอง</p>';
const glassCss = glass ? fs.readFileSync(path.join(D, 'glass.css'), 'utf8') : '';
const n = (body.match(/class="phone[ "]/g) || []).length;

const html = `<!doctype html>
<html lang="th"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;500;600;700&display=swap" />
<title>Atom Nursery — AllPay + iOS 18 · หน้าย่อย${TITLES[role]}</title>
<!-- ไฟล์นี้ถูกสร้างโดย tools/build_design_role.js ${role} · แก้ที่ design/screens/${role}.html แล้วสร้างใหม่ -->
<style>${m[1]}
${extra}
${glassCss}</style></head>
<body><div class="wrap">
<h1>หน้าย่อย · ${TITLES[role]} (${n} หน้าจอ)</h1>
${glass ? GLASS_LEDE : ''}<p class="lede"${glass ? ' hidden' : ''}>ต่อจากแท็บหลักใน theme-allpay-*.html · ฟอร์ม แผ่นล่าง และสถานะต่าง ๆ ที่แอปจริงมีแต่ยังไม่มีแบบ ·
รายการทั้งหมดอยู่ใน <code>docs/ROLE_FUNCTIONS.md</code> · ป้ายข้อความยกมาจากแอปจริง v509</p>
<div class="grid">
${body}
</div></div>
<script>document.querySelectorAll('[data-scroll]').forEach(e=>{e.scrollTop=+e.dataset.scroll})</script></body></html>`;
const out = path.join(D, glass ? role + '-pilot.html' : 'allpay-' + role + '-screens.html');
fs.writeFileSync(out, html);
console.log(path.relative(ROOT, out) + ': ' + n + ' phones, ' + (Buffer.byteLength(html) / 1024).toFixed(1) + ' KB');
