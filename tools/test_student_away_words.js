/** A child's day away is worded for a child, not for an employee (2026-12-29). */
const fs = require('fs'), path = require('path'), vm = require('vm');
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const app = R('webapp/app.js'), eng = R('webapp/engine.js'), par = R('src/Parent.gs'), lv = R('src/Leave.gs'), chk = R('src/Checkin.gs');
let p = 0, f = 0; const ok = (n, c) => { c ? p++ : f++; console.log((c ? '  ok   ' : '  FAIL ') + n); };
const KEYS = ['ลาป่วย', 'นัดแพทย์', 'ลาพักร้อน', 'ลากิจ', 'อื่นๆ', 'ขาด'];

const a = app.indexOf('  const STD_LV = {'), b = app.indexOf('  // student leave label: "ประเภท — เหตุผล"');
const mk = en => { const c = { EN: () => en, esc: s => String(s), toast: () => {}, document: { getElementById: () => null } }; c.window = c; vm.createContext(c);
  const alias = app.slice(app.indexOf('  const LEAVE_TH = {'), app.indexOf('  const tLeaveType'));
  vm.runInContext(alias + app.slice(a, b) + '\nthis.X={STD_LV,STD_LV_PARENT,STD_LV_SCHOOL,stdLvLabel,stdLvShort,stdLvPicker,stdLvReason};', c); return c.X; };
const th = mk(false), en = mk(true);

const g = {}; vm.createContext(g);
vm.runInContext(lv.slice(lv.indexOf('var LEAVE_TYPE_ALIAS_'), lv.indexOf('\n}', lv.indexOf('function leaveTypeTH_')) + 2) + '\n' +
  par.slice(par.indexOf('var STD_LEAVE_LABEL_'), par.indexOf('/** payload: { parentId|lineUid, studentId, date, dateTo?')), g);
const e = {}; vm.createContext(e);
vm.runInContext(eng.slice(eng.indexOf('  const LEAVE_ALIAS_='), eng.indexOf('\n', eng.indexOf('function leaveTypeTH_('))) + '\n' +
  eng.slice(eng.indexOf('  const STD_LV_TH_={'), eng.indexOf('  function studentLeaveToday_')) + '\nthis.L=stdLvTH_;', e);

console.log('1) three copies, one set of words');
KEYS.forEach(k => ok(k + ' → ' + th.STD_LV[k].th, th.stdLvLabel(k) === g.stdLeaveLabel_(k) && th.stdLvLabel(k) === e.L(k)));
ok('no employee words reach the reader', KEYS.every(k => !/ลากิจ|ลาพักร้อน|ลาป่วย/.test(th.stdLvLabel(k) + th.stdLvShort(k))));
ok('an old English row reads the same', [th.stdLvLabel('Sick leave'), g.stdLeaveLabel_('Sick leave'), e.L('Sick leave')].every(x => x === 'น้องไม่สบาย'));
ok('an unknown old value is shown, not hidden', th.stdLvLabel('ลาบวช') === 'ลาบวช' && g.stdLeaveLabel_('ลาบวช') === 'ลาบวช');
ok('a row with no type says nothing false', th.stdLvLabel(null) === '' && th.stdLvShort(null) === 'หยุดเรียน');

console.log('2) the picker');
const h = th.stdLvPicker('aType', th.STD_LV_PARENT, '', 'r');
ok('five choices, none taken for them', (h.match(/slvp-b"/g) || []).length === 5 && !/slvp-b on/.test(h) && /id="aType" value=""/.test(h));
ok('a parent is never offered "not told"', !/data-v="ขาด"/.test(h));
ok('the school is', /data-v="ขาด"/.test(th.stdLvPicker('t', th.STD_LV_SCHOOL, '', 'r')));
ok('the stored value stays Thai on an English screen', /data-v="ลาป่วย"/.test(en.stdLvPicker('t', en.STD_LV_PARENT, '', 'r')) && /translate="no"/.test(h));
ok('symptoms are hidden until "ไม่สบาย"', /slvp-sym" hidden/.test(h));
ok('editing an old row opens on its own choice', /slvp-b on"[^>]*data-v="ลาพักร้อน"/.test(th.stdLvPicker('e', th.STD_LV_PARENT, 'ลาพักร้อน', 'r')));
const form = (type, on, note) => { const box = { querySelectorAll: () => on.map(s => ({ dataset: { s } })) };
  return { querySelector: q => q === '#t' ? { value: type, closest: () => box } : { value: note } }; };
ok('symptoms go in front of the note', th.stdLvReason(form('ลาป่วย', ['ไข้', 'ผื่น ตุ่ม'], ' ตั้งแต่เมื่อคืน '), 't', 'r') === 'ไข้, ผื่น ตุ่ม · ตั้งแต่เมื่อคืน');
ok('...and are dropped if they changed their mind', th.stdLvReason(form('ลากิจ', ['ไข้'], ''), 't', 'r') === '');
ok('both forms refuse to send without a choice', /if\(!ty\)\{ stdLvNeed\(\); return; \}/.test(app) && /if\(!g\('tslType'\)\)\{ stdLvNeed\(\); return; \}/.test(app));

console.log('3) reports and messages');
ok('a vaccine visit is not counted as illness', !/ป่วย|sick/i.test('นัดแพทย์') && /const isSick = t => \/ป่วย\|sick\/i/.test(eng));
ok('LINE to the teacher says the words, then the note', g.stdLeaveDesc_('ลากิจ', 'งานบ้าน') === 'ครอบครัวมีธุระ — งานบ้าน' && g.stdLeaveDesc_('', '') === '');
ok('"nobody told us" asks the family, it does not file a leave for them', /=== 'ขาด'[\s\S]{0,260}น้องสบายดีไหมคะ/.test(par));
ok('that message still opens the leave screen (keyword แจ้งลา)', /ยังไม่ได้รับแจ้งลา/.test(par) && /has\(\/แจ้งลา\|/.test(app));
ok('the check-in refusal uses the same words', /stdLeaveLabel_\(lv\.Type\)/.test(chk));
ok('staff leave is untouched', /leaveType\.vacation':\['ลาพักร้อน'/.test(R('webapp/i18n.js')) && /id="lType"/.test(app));
console.log(`\nPASSED ${p} passed, ${f} failed`); process.exit(f ? 1 : 0);
