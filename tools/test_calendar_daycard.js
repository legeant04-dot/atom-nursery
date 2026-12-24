/**
 * tools/test_calendar_daycard.js — staff birthdays + the day card on the ดำเนินการ calendar (2026-12-24).
 *   node tools/test_calendar_daycard.js
 *
 * Decided with the user: staff birthdays on the admin's ดำเนินการ calendar only, NO age; tapping a day
 * opens a card with that day's leaves (tap → leave sheet), holiday / meeting / holiday OT, and the
 * birthdays of staff and children. The card reads what the cell was drawn from (window._CALDAY).
 */
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
function eq(label, got, want) { const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  ok   ' : '  FAIL ') + label + (ok ? '' : '  got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want))); ok ? pass++ : fail++; }
function ok_(label, cond) { console.log((cond ? '  ok   ' : '  FAIL ') + label); cond ? pass++ : fail++; }
const R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const app = R('webapp/app.js'), css = R('webapp/styles.css');

console.log('\n1) staff birthdays for the month on screen');
{
  const src = /function staffBdays\(y,mo\)\{[\s\S]*?\n    return by; \}/.exec(app);
  ok_('staffBdays exists', !!src);
  const A_CACHE = { staff: [
    { StaffID: 'T1', DOB: '1990-12-24' }, { StaffID: 'T2', DOB: '1985-12-24' }, { StaffID: 'T3', DOB: '1992-11-24' },
    { StaffID: 'T4', DOB: '1994-12-03', ended: true }, { StaffID: 'T5', DOB: '' }, { StaffID: 'T6', DOB: 'Sat Dec 05' },
    { StaffID: 'T7', DOB: '1996-02-29' } ] };
  const fn = new Function('A_CACHE', src[0] + '\nreturn staffBdays;')(A_CACHE);
  const ids = by => Object.fromEntries(Object.entries(by).map(([d, l]) => [d, l.map(s => s.StaffID)]));
  eq('December: two on the 24th; the leaver, the blank and the non-date are out', ids(fn(2026, 11)), { 24: ['T1', 'T2'] });
  eq('29 Feb is greeted on the 28th in a non-leap year', ids(fn(2027, 1)), { 28: ['T7'] });
  eq('...and on the 29th in a leap year', ids(fn(2028, 1)), { 29: ['T7'] });
}

console.log('\n2) the calendar and the card');
const cal = /function leaveCalendar\(all\)\{[\s\S]*?\n    return `<div class="card"><div id="calWrap">/.exec(app)[0];
ok_('the leave calendar hands its day data to the card', /window\._CALDAY=\{y,mo,lv:lvByDay,hol:holByDay,bc:bcByDay,ot:otByDay,kb:bdays,sb:sbdays\}/.test(cal));
ok_('every day cell opens the card — by tap and by keyboard', /class="d cdy-tap [^"]*" role="button" tabindex="0" onclick="A_calDay\(\$\{dd\}\)" onkeydown=/.test(cal));
ok_('staff birthdays are drawn in the cell', /sbdays\[dd\]\?calNote\('cl-bd'/.test(cal));
ok_('the legend says so', cal.includes('วันเกิดครู/นักเรียน · แตะวันเพื่อดูรายละเอียด'));
const card = /window\.A_calDay=\(dd\)=>\{[\s\S]*?\n      <button class="btn outline block"/.exec(app)[0];
ok_('the card lists leaves, birthdays and the day itself', /sec\(EN\(\)\?'This day':'วันนี้มี',day\)/.test(card) && card.includes("`วันเกิด (${bd.length})`") && card.includes("`ลา (${lv.length})`"));
ok_('a leave row opens the leave sheet', card.includes("A_lvView('${esc(l.LeaveID)}')"));
ok_('staff birthdays carry no age', !/turning|getFullYear\(\)\s*-|อายุ|ครบ .* ปี/.test(card) && !/turning/.test(/function staffBdays[\s\S]*?return by; \}/.exec(app)[0]));
ok_('staff names come from dispNick (staff records are capitalised)', card.includes('esc(dispNick(s))'));
ok_('an empty day says so', card.includes("'ไม่มีรายการในวันนี้'"));
ok_('only the ดำเนินการ calendar opens it (one onclick site)', (app.match(/A_calDay\(\$\{dd\}\)/g) || []).length === 2);
ok_('the observer-only line on the leave sheet is hidden for the admin', /body:not\(\.ro-observer\) \.lv-sheet \.lv-ro\{display:none;\}/.test(css));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
