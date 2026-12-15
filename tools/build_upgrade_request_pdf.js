/**
 * tools/build_upgrade_request_pdf.js — หนังสือขออนุมัติอัปเกรดฐานข้อมูล (Supabase Free → Pro) ในนาม Orvia
 *   node tools/build_upgrade_request_pdf.js   → หนังสือขออนุมัติอัปเกรดฐานข้อมูล_Orvia_AtomNursery.pdf (โฟลเดอร์โปรเจ็กต์ · ไม่ commit)
 *
 * 2026-12-13: องค์กร Supabase "Atom Nursery" ยังเป็นแพ็กเกจฟรี · egress 80.88 / 5 GB → "Services restricted"
 * ผู้ดูแลระบบขอเอกสารไปให้ ผอ. อนุมัติและทำตามทีละขั้น — แบบเดียวกับสัญญาดูแลระบบ (TH Sarabun New ·
 * กรมท่า #1E3A63 · ทอง #C29A45 · ชื่อทางการค้า "Orvia")
 *
 * ตัวสร้าง PDF = Edge แบบไม่มีหน้าต่าง (เหมือน build_pdpa_pdf.js) · ฟอนต์จาก THSarabunNew/ · โลโก้ตัดจาก
 * "Orvia Logo Final.jpg" ด้วย CSS (ไม่มีไลบรารีรูปในเครื่องนี้) — ไฟล์ฟอนต์/โลโก้/ผลลัพธ์ ห้าม commit ทั้งหมด
 *
 * ตัวเลขทุกตัวในเอกสารมีที่มา: egress จากหน้า Usage ที่ผู้ดูแลส่งมา · 250 GB / $0.09 ต่อ GB / ปลดล็อกทันทีที่อัปเกรด
 * / สำรองรายวัน 7 วัน / เครดิต compute $10 / โปรเจกต์ที่พักไม่คิด compute — จากเอกสาร Supabase (13/12/2569)
 * · การอ่านซ้ำจาก pg_stat_statements ของ atom-prod · 64 ms / 1,338 ms วัดบน atom-prod (อ่านอย่างเดียว)
 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'หนังสือขออนุมัติอัปเกรดฐานข้อมูล_Orvia_AtomNursery.pdf');
const FONT = path.join(ROOT, 'THSarabunNew');
const LOGO = path.join(ROOT, 'Orvia Logo Final.jpg');
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
const url = f => 'file:///' + f.replace(/\\/g, '/');

const NAVY = '#1E3A63', GOLD = '#C29A45';
const L = w => `<span class="blank" style="width:${w || 60}mm"></span>`;
const BOX = '<span class="box"></span>';

/* the compact "ORVIA" lockup of Concept 2 (navy + gold), cropped from the brand sheet: original pixels
 * x 1062–1410, y 1640–1762 of 1792 × 2400 — shown through a window, the sheet scaled to match */
const LOGO_W_MM = 40, CROP = { x: 1062, y: 1640, w: 348, h: 122 }, SHEET = { w: 1792, h: 2400 };
const k = LOGO_W_MM / CROP.w;
const logo = `<div class="logo" style="width:${LOGO_W_MM}mm;height:${(CROP.h * k).toFixed(2)}mm">
  <img src="${url(LOGO)}" style="width:${(SHEET.w * k).toFixed(2)}mm;height:${(SHEET.h * k).toFixed(2)}mm;left:-${(CROP.x * k).toFixed(2)}mm;top:-${(CROP.y * k).toFixed(2)}mm"></div>`;

const step = (n, title, body) => `<div class="step"><div class="num">${n}</div><div class="sbody"><b>${title}</b>${body}${''}</div><div class="tick">${BOX}</div></div>`;

const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>หนังสือขออนุมัติอัปเกรดฐานข้อมูล — Orvia</title>
<style>
@font-face{font-family:Sarabun16;src:url('${url(path.join(FONT, 'THSarabunNew.ttf'))}');font-weight:400}
@font-face{font-family:Sarabun16;src:url('${url(path.join(FONT, 'THSarabunNew Bold.ttf'))}');font-weight:700}
@page{size:A4;margin:13mm 18mm 15mm 22mm;
  @bottom-center{content:"หนังสือขออนุมัติอัปเกรดฐานข้อมูล ระบบ Atom Nursery   ·   Orvia   ·   หน้า " counter(page) " / " counter(pages);
    font-family:Sarabun16;font-size:12pt;color:#666}}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:Sarabun16,'TH Sarabun New',sans-serif;font-size:15pt;line-height:1.22;color:#111;margin:0}
.head{display:flex;align-items:center;justify-content:space-between;border-bottom:.6mm solid ${GOLD};padding-bottom:2mm;margin-bottom:2.5mm}
.logo{position:relative;overflow:hidden;border-radius:1.5mm}
.logo img{position:absolute;max-width:none}
.org{text-align:right;line-height:1.15;color:${NAVY}}
.org b{font-size:18pt}
.org small{font-size:13pt;color:#555}
h1{font-size:21pt;color:${NAVY};text-align:center;margin:1mm 0 .5mm}
.sub{text-align:center;color:#444;margin:0 0 2.5mm}
.meta{margin:0 0 3mm}
.meta div{margin:.4mm 0}
h2{font-size:17pt;color:${NAVY};margin:3mm 0 1mm;border-left:1.6mm solid ${GOLD};padding-left:2.5mm;page-break-after:avoid}
h3{font-size:16pt;color:${NAVY};margin:2mm 0 .5mm;page-break-after:avoid}
p{margin:0 0 1.4mm;text-align:justify}
ul{margin:0 0 2mm;padding-left:7mm}
li{margin:.3mm 0}
table{width:100%;border-collapse:collapse;margin:1mm 0 2mm;font-size:14pt}
tr{page-break-inside:avoid}
th,td{border:.25mm solid #9aa6b8;padding:.5mm 2.2mm;vertical-align:top;text-align:left}
th{background:#eef2f8;color:${NAVY}}
td.hl{background:#fbf6ea;font-weight:700}
.note{border:.35mm solid ${GOLD};background:#fdf9f0;padding:2.2mm 4mm;margin:2.5mm 0;border-radius:1.5mm;page-break-inside:avoid}
.warn{border-color:#b42318;background:#fff4f2}
.big{font-size:19pt;font-weight:700;color:${NAVY}}
.page{page-break-before:always}
.blank{display:inline-block;border-bottom:.3mm dotted #333;height:1em;vertical-align:-.25em}
.box{display:inline-block;width:4.2mm;height:4.2mm;border:.35mm solid #333;vertical-align:-.6mm;margin-right:1.5mm;border-radius:.6mm}
.step{display:flex;gap:3mm;align-items:flex-start;border-bottom:.2mm solid #dde3ec;padding:1mm 0;page-break-inside:avoid}
.num{flex:0 0 8mm;height:8mm;border-radius:50%;background:${NAVY};color:#fff;font-weight:700;text-align:center;line-height:8mm;font-size:15pt}
.sbody{flex:1}
.sbody b{display:block;color:${NAVY}}
.sbody div{margin-top:.5mm}
.tick{flex:0 0 7mm;padding-top:1mm}
.btn{display:inline-block;border:.3mm solid ${NAVY};border-radius:1.2mm;padding:0 2mm;font-weight:700;color:${NAVY};background:#f3f6fb;line-height:1.2}
.path{font-weight:700;color:${NAVY}}
.sigs{display:flex;justify-content:space-between;gap:10mm;margin-top:4mm;page-break-inside:avoid}
.sig{flex:1;text-align:center;line-height:1.75}
.decide{border:.35mm solid ${NAVY};border-radius:1.5mm;padding:2mm 5mm;margin-top:2.5mm;page-break-inside:avoid}
</style></head><body>

<div class="head">${logo}<div class="org"><b>Orvia</b><br><small>ผู้พัฒนาและดูแลระบบบริหารจัดการโรงเรียน Atom Nursery</small></div></div>

<h1>หนังสือขออนุมัติอัปเกรดแพ็กเกจฐานข้อมูล</h1>
<div class="sub">ระบบบริหารจัดการโรงเรียน Atom Nursery · จากแพ็กเกจฟรี เป็นแพ็กเกจ Pro ของผู้ให้บริการ Supabase</div>

<div class="meta">
  <div><b>วันที่</b> 13 ธันวาคม 2569</div>
  <div><b>เรื่อง</b> ขออนุมัติอัปเกรดฐานข้อมูลระบบ Atom Nursery เป็นแพ็กเกจ Pro (ประมาณ 900 บาท/เดือน)</div>
  <div><b>เรียน</b> ผู้อำนวยการโรงเรียน Atom Nursery</div>
  <div><b>สิ่งที่แนบมาด้วย</b> ขั้นตอนการอัปเกรดทีละขั้น (หน้า 3–4)</div>
</div>

<div class="note warn"><b>ความเร่งด่วน:</b> ขอให้ดำเนินการ<b>ก่อนเปิดเรียนเช้าวันจันทร์ที่ 14 ธันวาคม 2569</b> (ก่อนผู้ปกครองเริ่มเช็กอินราว 07:00 น.) ใช้เวลาประมาณ 5 นาที ทำจากคอมพิวเตอร์หรือมือถือได้</div>

<h2>1. ความเป็นมา</h2>
<p>ข้อมูลทั้งหมดของแอปโรงเรียน — ข้อมูลเด็ก ผู้ปกครอง ครู การเช็กอิน บันทึกประจำวัน การเงิน และเงินเดือน — จัดเก็บอยู่ที่ผู้ให้บริการฐานข้อมูลชื่อ <b>Supabase</b> ซึ่งปัจจุบันยังใช้<b>แพ็กเกจทดลองใช้ฟรี</b></p>
<p>แพ็กเกจฟรีอนุญาตให้รับส่งข้อมูลออกจากฐานข้อมูลได้ <b>5 GB ต่อเดือน</b> แต่นับตั้งแต่ระบบเปิดใช้งานจริงทั้งโรงเรียน มีการใช้ไปแล้ว <b>80.9 GB</b> (รอบบิล 23 พ.ย. – 23 ธ.ค. 2569) Supabase จึงแจ้งสถานะ <b>“Services restricted” (จำกัดการให้บริการ)</b> แก่บัญชีของโรงเรียน</p>
<p>ณ วันที่ทำหนังสือนี้ แอปยังใช้งานได้ตามปกติ แต่ตามเงื่อนไขของ Supabase บริการอาจถูกระงับได้ทุกเมื่อโดยไม่แจ้งล่วงหน้า</p>

<h2>2. ผลกระทบหากไม่อัปเกรด</h2>
<p>หากบริการถูกระงับ <b>แอปทั้งระบบจะใช้งานไม่ได้ทันที</b> ทั้งฝั่งครูและผู้ปกครอง ได้แก่</p>
<ul>
  <li>ผู้ปกครองเช็กอินรับ-ส่งบุตรหลานไม่ได้</li>
  <li>ครูลงเวลาเข้า-ออกงานและส่งบันทึกประจำวันไม่ได้</li>
  <li>แจ้งลา แจ้งชำระเงิน และส่งสลิปโอนเงินไม่ได้</li>
  <li>การคิดค่า OT รับช้า และการทำเงินเดือนหยุดชะงัก</li>
</ul>
<p>หากเกิดขึ้นในเช้าวันเปิดเรียน จะกระทบผู้ปกครองทุกครอบครัวพร้อมกัน และกระทบความเชื่อมั่นต่อโรงเรียน</p>

<h2>3. เปรียบเทียบแพ็กเกจ</h2>
<table>
  <tr><th style="width:34%">หัวข้อ</th><th style="width:26%">แพ็กเกจฟรี (ปัจจุบัน)</th><th>แพ็กเกจ Pro (ที่ขออนุมัติ)</th></tr>
  <tr><td>ปริมาณรับส่งข้อมูล</td><td>5 GB ต่อเดือน</td><td class="hl">250 GB ต่อเดือน (มากกว่า 50 เท่า)</td></tr>
  <tr><td>เมื่อใช้เกินโควตา</td><td>ถูกจำกัด / ระงับบริการ</td><td class="hl">ใช้ต่อได้ ส่วนเกิน 0.09 ดอลลาร์/GB</td></tr>
  <tr><td>สำรองข้อมูลอัตโนมัติโดย Supabase</td><td>ไม่มี</td><td class="hl">สำรองทุกวัน เก็บย้อนหลัง 7 วัน</td></tr>
  <tr><td>ค่าใช้จ่าย</td><td>0 บาท</td><td class="hl">25 ดอลลาร์/เดือน (≈ 900 บาท)</td></tr>
</table>

<h2>4. ค่าใช้จ่ายและความคุ้มค่า</h2>
<p><span class="big">≈ 900 บาทต่อเดือน</span> (25 ดอลลาร์ ขึ้นกับอัตราแลกเปลี่ยน) · เท่ากับประมาณ <b>30 บาทต่อวัน</b> หรือ <b>20 บาทต่อเด็กหนึ่งคนต่อเดือน</b> (เด็กประมาณ 45 คน)</p>
<ul>
  <li>ค่าใช้จ่ายนี้<b>อยู่ในงบประมาณที่วางไว้แล้ว</b>ตอนวางแผนย้ายระบบ (ประมาณ 1,700 บาท/เดือน รวมทุกบริการ)</li>
  <li>แพ็กเกจ Pro มีเครดิตค่าเครื่องเซิร์ฟเวอร์ 10 ดอลลาร์ต่อเดือนรวมอยู่แล้ว ซึ่งครอบคลุมเครื่องขนาดที่โรงเรียนใช้</li>
  <li>ระบบนี้ดูแลข้อมูลเด็ก การเงิน และเงินเดือนครูทั้งหมด ความเสียหายจากระบบหยุดเพียงหนึ่งเช้า — ผู้ปกครองโทรสอบถาม ครูต้องจดมือแล้วบันทึกซ้ำ ยอดเงินคลาดเคลื่อน — <b>สูงกว่า 900 บาทหลายเท่า</b></li>
  <li>อาจมีค่าธรรมเนียมการใช้บัตรชำระเงินต่างประเทศเพิ่มเล็กน้อย ตามเงื่อนไขของธนาคารผู้ออกบัตร</li>
</ul>

<h2>5. สิ่งที่ Orvia ดำเนินการแล้ว</h2>
<ul>
  <li><b>ตรวจหาสาเหตุ:</b> ข้อมูลของโรงเรียนจริงมีขนาดเพียงประมาณ 57 MB แต่ระบบเดิมดึงข้อมูลชุดเดิมซ้ำทุกครั้งที่มีผู้เปิดแอป เช่น ตารางบันทึกประจำวันถูกดึงทั้งตารางกว่า 10,000 ครั้ง ทั้งที่มีการแก้ไขจริงเพียงประมาณ 540 ครั้ง</li>
  <li><b>แก้ไขระบบแล้ว (13 ธ.ค. 2569):</b> ระบบจะดึงข้อมูลใหม่เฉพาะส่วนที่มีการเปลี่ยนแปลงจริง ปริมาณรับส่งข้อมูลจะลดลงอย่างมาก และแอปตอบสนองเร็วขึ้น (การโหลดข้อมูลจาก 1.3 วินาที เหลือประมาณ 0.06 วินาทีต่อครั้ง) คาดว่าจะใช้ไม่เกินโควตา 250 GB ของแพ็กเกจ Pro</li>
  <li><b>ข้อจำกัด:</b> การแก้ไขนี้<b>ไม่ช่วยปลดสถานะจำกัดบริการที่เกิดขึ้นแล้ว</b> ต้องอัปเกรดแพ็กเกจเท่านั้น (Supabase ปลดทันทีเมื่ออัปเกรด) หรือรอรอบบิลใหม่วันที่ 23 ธ.ค. 2569 ซึ่งเสี่ยงเกินไปสำหรับช่วงเปิดเรียน</li>
  <li>Orvia จะติดตามปริมาณการใช้งานหลังเปิดเรียน และรายงานให้โรงเรียนทราบ</li>
</ul>

<h2>6. สิ่งที่ขออนุมัติ</h2>
<p>ขออนุมัติให้โรงเรียนอัปเกรดองค์กร <b>“Atom Nursery”</b> บน Supabase เป็น<b>แพ็กเกจ Pro</b> โดยชำระค่าบริการรายเดือนด้วยบัตรของโรงเรียน และ<b>ปิดเพดานค่าใช้จ่าย (Spend cap)</b> ไว้ในช่วงแรก เพื่อไม่ให้บริการถูกจำกัดซ้ำระหว่างเดือน ทั้งนี้ ขอให้ดำเนินการก่อนเปิดเรียนวันจันทร์ที่ 14 ธันวาคม 2569 ตามขั้นตอนที่แนบ</p>
<p>จึงเรียนมาเพื่อโปรดพิจารณาอนุมัติ</p>

<div class="decide">
  <b style="color:${NAVY}">ผลการพิจารณา</b><br>
  ${BOX} อนุมัติ &nbsp;&nbsp;&nbsp; ${BOX} ไม่อนุมัติ &nbsp;&nbsp;&nbsp; ${BOX} อื่น ๆ ${L(70)}
</div>
<div class="sigs">
  <div class="sig">ลงชื่อ ${L(55)}<br>( ${L(50)} )<br>ผู้เสนอ · Orvia<br>วันที่ ${L(35)}</div>
  <div class="sig">ลงชื่อ ${L(55)}<br>( ${L(50)} )<br>ผู้อำนวยการโรงเรียน Atom Nursery<br>วันที่ ${L(35)}</div>
</div>

<div class="page"></div>
<h1>ขั้นตอนการอัปเกรดเป็นแพ็กเกจ Pro</h1>
<div class="sub">ทำตามทีละขั้น · ติ๊ก ☐ ด้านขวาเมื่อเสร็จแต่ละขั้น · ชื่อปุ่มอาจต่างจากภาพจริงเล็กน้อย เพราะ Supabase ปรับหน้าตาเป็นระยะ</div>

<h3>เตรียมก่อนเริ่ม</h3>
<ul>
  <li>คอมพิวเตอร์หรือมือถือ ที่เข้าสู่ระบบ Supabase ด้วย<b>บัญชีที่เป็นเจ้าขององค์กร “Atom Nursery”</b> ได้</li>
  <li>บัตรเครดิตหรือบัตรเดบิตที่ชำระเงินออนไลน์ต่างประเทศได้ (ตัดเป็นเงินดอลลาร์สหรัฐ)</li>
</ul>

<h3>ขั้นที่ 1 · เข้าสู่ระบบ</h3>
${step(1, 'เปิดเว็บไซต์ Supabase และเข้าสู่ระบบ', '<div>เปิด <span class="path">https://supabase.com/dashboard</span> แล้วเข้าสู่ระบบ</div>')}
${step(2, 'ตรวจว่าอยู่ในองค์กรที่ถูกต้อง', '<div>มุมซ้ายบนต้องแสดงชื่อ <span class="path">Atom Nursery</span> และป้าย <span class="btn">FREE</span> · หากเป็นองค์กรอื่น ให้กดลูกศร ⇅ ข้างชื่อ แล้วเลือก <span class="path">Atom Nursery</span></div>')}

<h3>ขั้นที่ 2 · เปิดหน้าเลือกแพ็กเกจ</h3>
${step(3, 'เปิดหน้าเปลี่ยนแพ็กเกจ (เลือกทางใดทางหนึ่ง)', '<div>ก. กดปุ่ม <span class="btn">Upgrade plan</span> ในกรอบสีแดง “All services are restricted” ที่หน้า Usage<br>ข. หรือไปที่เมนู <span class="path">Organization settings → Billing</span> หาหัวข้อ <span class="path">Subscription plan</span> แล้วกด <span class="btn">Change subscription plan</span></div>')}
${step(4, 'เลือกแพ็กเกจ Pro', '<div>เลือก <span class="btn">Pro</span> (ประมาณ 25 ดอลลาร์ต่อเดือน) แล้วกด <span class="btn">Upgrade</span><br>⚠️ <b>ไม่ต้องเลือก Team</b> — ราคาสูงกว่ามาก และโรงเรียนไม่จำเป็นต้องใช้</div>')}

<h3>ขั้นที่ 3 · ใส่ข้อมูลการชำระเงิน</h3>
${step(5, 'กรอกข้อมูลบัตร', '<div>กรอกข้อมูลบัตรในหน้าต่างที่ปรากฏ แล้วกดยืนยัน · หากธนาคารส่งรหัส OTP ให้ยืนยันตามขั้นตอนของธนาคาร<br>🔒 <b>ผู้อำนวยการเป็นผู้กรอกข้อมูลบัตรด้วยตนเองเท่านั้น</b> — Orvia ไม่ขอและไม่เก็บข้อมูลบัตรของโรงเรียน</div>')}
${step(6, 'ตรวจว่าอัปเกรดสำเร็จ', '<div>รอจนป้ายมุมซ้ายบนเปลี่ยนจาก <span class="btn">FREE</span> เป็น <span class="btn">PRO</span></div>')}

<h3>ขั้นที่ 4 · ปิดเพดานค่าใช้จ่าย (Spend cap)</h3>
${step(7, 'ไปที่หัวข้อ Cost Control', '<div>ไปที่ <span class="path">Organization settings → Billing</span> แล้วเลื่อนลงหาหัวข้อ <span class="path">Cost Control</span></div>')}
${step(8, 'ปิด Spend cap', '<div>กด <span class="btn">Change spend cap</span> เลือก<b>ปิด (Disable spend cap)</b> แล้วกดยืนยัน</div>')}
<div class="note"><b>เหตุผลที่ปิด:</b> หากเปิดไว้แล้วใช้งานเกินโควตา Supabase จะหยุดให้บริการจนถึงรอบบิลถัดไป ระบบของโรงเรียนจะหยุดทำงาน · หากปิดไว้ ส่วนที่เกิน 250 GB คิดตามจริง 0.09 ดอลลาร์ต่อ GB · เมื่อการใช้งานคงที่แล้ว Orvia จะแจ้งให้พิจารณาเปิดเพดานกลับได้</div>

<h3>ขั้นที่ 5 · ตรวจผลและแจ้งกลับ</h3>
${step(9, 'ตรวจว่าการจำกัดบริการหายไป', '<div>กลับไปหน้า <span class="path">Usage</span> · กรอบแดง “Services restricted” ควรหายไป (Supabase ปลดทันทีเมื่ออัปเกรด อาจใช้เวลาสักครู่)</div>')}
${step(10, 'ไม่ต้องเปิดโปรเจกต์ atom-staging', '<div><b>อย่ากด Restore หรือเปิดโปรเจกต์ atom-staging</b> ให้คงสถานะพักไว้ · โปรเจกต์ที่พักไว้ไม่มีค่าเครื่องเซิร์ฟเวอร์ · โปรเจกต์ที่ใช้งานจริงคือ <span class="path">atom-prod</span></div>')}
${step(11, 'แจ้ง Orvia ว่าอัปเกรดเสร็จแล้ว', '<div>Orvia จะตรวจสอบว่าการจำกัดบริการหายไปแล้ว และระบบทำงานตามปกติ</div>')}

<h3>หมายเหตุ</h3>
<ul>
  <li>ข้อมูลราคาและเงื่อนไขอ้างอิงจากเอกสารของ Supabase ณ วันที่ 13 ธันวาคม 2569 · ให้ยืนยันราคาที่หน้าอัปเกรดอีกครั้งก่อนกดชำระเงิน</li>
  <li>การอัปเกรดไม่กระทบข้อมูลเดิม และไม่ต้องปิดระบบระหว่างดำเนินการ</li>
  <li>หากพบปัญหาหรือหน้าจอแตกต่างจากที่อธิบาย ให้หยุดและติดต่อ Orvia ก่อนดำเนินการต่อ</li>
</ul>

<div class="sigs">
  <div class="sig">ผู้ดำเนินการอัปเกรด<br>ลงชื่อ ${L(55)}<br>( ${L(50)} )<br>วันที่ ${L(25)} เวลา ${L(20)} น.</div>
  <div class="sig">ผู้ตรวจสอบหลังอัปเกรด · Orvia<br>ลงชื่อ ${L(55)}<br>( ${L(50)} )<br>วันที่ ${L(25)} เวลา ${L(20)} น.</div>
</div>
</body></html>`;

if (!EDGE) { console.error('ไม่พบ Microsoft Edge หรือ Chrome สำหรับสร้าง PDF'); process.exit(1); }
for (const f of [path.join(FONT, 'THSarabunNew.ttf'), path.join(FONT, 'THSarabunNew Bold.ttf'), LOGO])
  if (!fs.existsSync(f)) { console.error('ไม่พบไฟล์: ' + f); process.exit(1); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orvia-upgrade-'));
const src = path.join(tmp, 'doc.html'), tmpPdf = path.join(tmp, 'doc.pdf');
fs.writeFileSync(src, html, 'utf8');
cp.execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--user-data-dir=' + path.join(tmp, 'profile'),
  '--no-pdf-header-footer', '--allow-file-access-from-files', '--print-to-pdf=' + tmpPdf, url(src)], { stdio: 'ignore', timeout: 120000 });
fs.copyFileSync(tmpPdf, OUT);
if (process.argv.includes('--keep-html')) fs.copyFileSync(src, OUT.replace(/\.pdf$/, '.html'));
console.log('✅ ' + path.basename(OUT) + '  (' + Math.round(fs.statSync(OUT).size / 1024) + ' KB)');
