/* tools/design_coverage.js — every app.js function that opens a screen/pop-up with a title, matched by title against design/ (theme-allpay-*, screens/, parts/). Approximate: a title found anywhere counts. node tools/design_coverage.js [--missing] */
const fs=require('fs'),path=require('path');
const app=fs.readFileSync('webapp/app.js','utf8').replace(/\r\n/g,'\n');
const i18n=fs.readFileSync('webapp/i18n.js','utf8');
const T={};for(const m of i18n.matchAll(/'([\w.]+)':\s*\['([^']*)'/g))T[m[1]]=m[2];
// design corpus
const D='design';const files=[...fs.readdirSync(D).filter(f=>/^theme-allpay.*\.html$/.test(f)).map(f=>path.join(D,f)),
 ...fs.readdirSync(D+'/screens').filter(f=>f.endsWith('.html')).map(f=>path.join(D,'screens',f)),
 ...fs.readdirSync(D+'/screens/parts').map(f=>path.join(D,'screens/parts',f))];
const corpus=files.map(f=>fs.readFileSync(f,'utf8')).join('\n').replace(/<[^>]+>/g,' ').replace(/&amp;/g,'&');
const norm=s=>s.replace(/\$\{[^}]*\}/g,' ').replace(/[^\u0E00-\u0E7Fa-zA-Z0-9]+/g,'').toLowerCase();
const C=norm(corpus);
// function bodies
const re=/\n  window\.([A-Z][A-Za-z0-9]*_[A-Za-z0-9_]+)\s*=/g;const defs=[];let m;
while((m=re.exec(app)))defs.push({name:m[1],at:m.index});
defs.forEach((d,i)=>d.body=app.slice(d.at,(defs[i+1]||{at:d.at+6000}).at).slice(0,8000));
const thaiOf=s=>{ // first title in <h3>/<h2 class="page">
  const h=/<h[23][^>]*>([\s\S]*?)<\/h[23]>/.exec(s); if(!h) return null; let t=h[1];
  t=t.replace(/\$\{EN\(\)\s*\?\s*(['"`])[^'"`]*\1\s*:\s*(['"`])([^'"`]*)\2\s*\}/g,'$3')
     .replace(/\$\{(?:esc\()?t\('([\w.]+)'\)\)?\}/g,(_,k)=>T[k]||'')
     .replace(/\$\{[^}]*\}/g,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  return t;};
const role=n=>/^P_/.test(n)?'ผู้ปกครอง':/^T_|^TH_|^J_/.test(n)?'ครู/หัวหน้าครู':/^A_/.test(n)?'แอดมิน':/^(REG|APP|CLAIM|LOGIN|GUEST)/.test(n)?'ผู้ใช้ทั่วไป/ใบสมัคร':'อื่น ๆ';
const rows=[];
for(const d of defs){ if(!/modal\(|app\.innerHTML\s*=|sheet\(/.test(d.body.slice(0,3000))) continue;
  const t=thaiOf(d.body.slice(0,3000)); if(!t||norm(t).length<3) continue;
  const n=norm(t); const hit=C.includes(n)|| (n.length>8 && C.includes(n.slice(0,Math.ceil(n.length*0.6))));
  rows.push({role:role(d.name),fn:d.name,title:t.slice(0,60),hit}); }
// main screens
const scr=[];for(const mm of app.matchAll(/SCREENS\.(Parent|Teacher|Admin|Observer)\.(\w+)\s*=/g))scr.push(mm[1]+'.'+mm[2]);
const by={};rows.forEach(r=>{(by[r.role]=by[r.role]||{n:0,hit:0,miss:[]});by[r.role].n++; if(r.hit)by[r.role].hit++; else by[r.role].miss.push(r.title+'  ['+r.fn+']');});
if(process.argv.includes('--missing'))for(const k in by){console.log('== '+k);by[k].miss.forEach(x=>console.log('  - '+x));}
for(const k in by)console.log(k.padEnd(22),'ทั้งหมด',by[k].n,'มีในแบบ',by[k].hit,'ไม่มี',by[k].n-by[k].hit);
console.log('main screens',[...new Set(scr)].join(' '));
