// Reusable in-memory GAS mock harness for testing src/*.gs in Node.
// Usage: const { load, store, PUSH } = require('./gas_test_harness')(['Config','Db',...]);
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

module.exports = function (files, srcDir, opts) {
  if (srcDir && typeof srcDir === 'object') { opts = srcDir; srcDir = null; }
  srcDir = srcDir || path.join(__dirname, '..', 'src');
  const store = {};
  const PUSH = [];
  const p2 = n => String(n).padStart(2, '0');

  class Range {
    constructor(s, r, c, nr, nc) { this.s = s; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
    getValues() {
      const o = [];
      for (let i = 0; i < this.nr; i++) {
        const row = [];
        for (let j = 0; j < this.nc; j++) {
          const rr = this.s.data[this.r - 1 + i] || [];
          row.push(rr[this.c - 1 + j] === undefined ? '' : rr[this.c - 1 + j]);
        }
        o.push(row);
      }
      return o;
    }
    /* What the cell SHOWS, as characters — the real API's getDisplayValues().
     *
     * The distinction matters to anything that exports: getValues() hands back a Date object for a
     * date cell, which serialises as an ISO timestamp and is not what the sheet displays. Modelled
     * the same way decodeCell_ describes Sheets behaving: a midnight Date is a date, anything else
     * keeps its time, and everything comes back as a string. */
    getDisplayValues() {
      const fmt = v => {
        if (v === null || v === undefined) return '';
        if (Object.prototype.toString.call(v) === '[object Date]') {
          const d = v.getFullYear() + '-' + p2(v.getMonth() + 1) + '-' + p2(v.getDate());
          return (v.getHours() || v.getMinutes() || v.getSeconds())
            ? d + ' ' + p2(v.getHours()) + ':' + p2(v.getMinutes()) + ':' + p2(v.getSeconds()) : d;
        }
        return String(v);
      };
      return this.getValues().map(row => row.map(fmt));
    }
    setValues(v) {
      for (let i = 0; i < v.length; i++) {
        if (!this.s.data[this.r - 1 + i]) this.s.data[this.r - 1 + i] = [];
        for (let j = 0; j < v[i].length; j++) this.s.data[this.r - 1 + i][this.c - 1 + j] = v[i][j];
      }
      return this;
    }
    setValue(v) { return this.setValues([[v]]); }
    clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) { if (this.s.data[this.r - 1 + i]) this.s.data[this.r - 1 + i][this.c - 1 + j] = ''; } return this; }
    setFontWeight() { return this; } setBackground() { return this; }
    // a display format only (writeBigCleaning_ sets '@' so Sheets keeps a date list as text) — the mock stores values as given
    setNumberFormat() { return this; } setNumberFormats() { return this; }
    setFontColor() { return this; } setVerticalAlignment() { return this; }
  }
  class Sheet {
    constructor(n) { this.name = n; this.data = []; this.cols = 40; }
    getName() { return this.name; }
    getLastRow() { let n = 0; this.data.forEach((r, i) => { if (r && r.some(c => c !== '' && c !== undefined)) n = i + 1; }); return n; }
    getLastColumn() { let n = 0; this.data.forEach(r => { if (r) r.forEach((c, j) => { if (c !== '' && c !== undefined) n = Math.max(n, j + 1); }); }); return n; }
    getMaxColumns() { return this.cols; }
    getRange(r, c, nr, nc) { return new Range(this, r, c, nr || 1, nc || 1); }
    appendRow(row) { this.data.push(row.slice()); return this; }
    setFrozenRows() { return this; }
    deleteColumns(c, n) { this.cols -= n; return this; }
    /* THE REAL API DELETES ROWS, AND THIS ONE COULD NOT. Every handler that removes a record —
     * handleDeleteStudentLeave, handleParentCancelLeave, handleUnlinkStudent — calls sh.deleteRow,
     * so none of them could be exercised here at all: the suite died with "deleteRow is not a
     * function" rather than telling anyone whether the row went. 1-based, and the rows below it move
     * up, exactly as Sheets does — which is the behaviour the _row indices in those handlers assume. */
    deleteRow(r) { if (r >= 1 && r <= this.data.length) this.data.splice(r - 1, 1); return this; }
    deleteRows(r, n) { if (r >= 1) this.data.splice(r - 1, n || 1); return this; }
  }
  class Spreadsheet {
    constructor(n) { this.name = n; this.sheets = {}; this.insertSheet('Sheet1'); }
    getName() { return this.name; }
    getSheetByName(n) { return this.sheets[n] || null; }
    insertSheet(n) { this.sheets[n] = new Sheet(n); return this.sheets[n]; }
    getSheets() { return Object.values(this.sheets); }
    deleteSheet(s) { delete this.sheets[s.name]; }
    getUrl() { return 'mock://' + this.name; }
    getId() { return 'id_' + this.name; }
  }

  const g = {};
  g.console = console;
  g.SpreadsheetApp = { openById: id => store[id], create: n => { const ss = new Spreadsheet(n); store['id_' + n] = ss; return ss; } };
  const props = {};
  g.PropertiesService = { getScriptProperties: () => ({ getProperty: k => props[k], setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) };
  g.Logger = { log: () => {} };
  /* DRIVE, IN MEMORY. Not having it at all meant every handler that touches a file was untestable:
   * the daily backup, the photo offload (driveifyImage_), the student folders. A suite that exercised
   * one died with "DriveApp is not defined" — which reads like a broken test rather than an untested
   * code path, so those paths simply were not tested.
   * Deliberately shallow: it records what was asked for (folders created, files made, copies taken)
   * so a test can assert THAT a backup happened, without pretending to be Drive. */
  const drive = { folders: {}, files: {}, seq: 0 };
  const dFile = (name, parent) => { const id = 'file_' + (++drive.seq);
    const f = { id, name, parent, trashed: false, created: new Date(), shared: false, bytes: [], mime: '',
      getId: () => id, getName: () => name, getDateCreated: () => f.created,
      // the application papers (src/Apply.gs) need: who can see it, what is in it, where it lives, and the bin
      setSharing: () => { f.shared = true; return f; }, getBlob: () => ({ getBytes: () => f.bytes, getContentType: () => f.mime }),
      setTrashed: v => { f.trashed = !!v; return f; }, isTrashed: () => f.trashed,
      moveTo: folder => { f.parent = folder.getName(); return f; },
      makeCopy: (n, folder) => { const c = dFile(n || (name + ' copy'), (folder && folder.name) || parent);
        (drive.folders[c.parent] = drive.folders[c.parent] || { files: [] }).files.push(c); return c; } };
    drive.files[id] = f; return f; };
  const dFolder = name => { const fo = drive.folders[name] = drive.folders[name] || { name, files: [] };
    return { getName: () => name, getId: () => 'folder_' + name,
      createFile: blob => { const f = dFile((blob && blob.getName && blob.getName()) || 'file', name);
        if (blob && blob.getBytes) f.bytes = blob.getBytes(); if (blob && blob.getContentType) f.mime = blob.getContentType(); fo.files.push(f); return f; },
      // sub-folders are named '<parent>/<child>' so a test can see WHERE a file went
      getFoldersByName: n => { const k = name + '/' + n, has = !!drive.folders[k]; let done = false;
        return { hasNext: () => has && !done, next: () => { done = true; return dFolder(k); } }; },
      createFolder: n => dFolder(name + '/' + n),
      getFiles: () => { let i = 0; return { hasNext: () => i < fo.files.length, next: () => fo.files[i++] }; },
      removeFile: f => { fo.files = fo.files.filter(x => x !== f); } }; };
  g.DriveApp = {
    _state: drive,
    Access: { ANYONE_WITH_LINK: 'anyone' }, Permission: { VIEW: 'view' },
    createFolder: n => dFolder(n),
    getFoldersByName: n => { const has = !!drive.folders[n]; let done = false;
      return { hasNext: () => has && !done, next: () => { done = true; return dFolder(n); } }; },
    getFileById: id => drive.files[id] || dFile('wb_' + id, null),
    getRootFolder: () => dFolder('root')
  };
  /* Session was not stubbed at all, and that was quietly hiding a whole code path.
   *
   * ym7_ — the helper every month comparison in payroll goes through — starts with
   *   if (v instanceof Date) { try { return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM'); } catch (e) {} }
   * A missing Session threw inside that try, the catch swallowed it, and every test that handed a
   * Date to ym7_ was silently exercising the STRING fallback instead of the branch that exists for
   * exactly that case. The tests passed and proved nothing about it.
   *
   * Asia/Bangkok because that is what the live script is set to; the timezone is the point.
   */
  g.Session = {
    getScriptTimeZone: () => 'Asia/Bangkok',
    getActiveUser: () => ({ getEmail: () => '' }),
    getEffectiveUser: () => ({ getEmail: () => '' })
  };
  g.Utilities = {
    getUuid: () => crypto.randomUUID(),
    DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
    computeDigest: (_a, s) => { const h = crypto.createHash('sha256').update(Array.isArray(s) ? Buffer.from(s.map(b => b & 255)) : s, 'utf8').digest();  /* Byte[] too, as Apps Script takes (slip FileHash, 2026-11-16) */ return Array.from(h).map(b => b > 127 ? b - 256 : b); },
    computeHmacSha256Signature: (msg, key) => { const h = crypto.createHmac('sha256', key).update(String(msg), 'utf8').digest(); return Array.from(h).map(b => b > 127 ? b - 256 : b); },
    base64EncodeWebSafe: data => { const buf = Array.isArray(data) ? Buffer.from(data.map(b => b < 0 ? b + 256 : b)) : Buffer.from(String(data), 'utf8'); return buf.toString('base64url'); },
    base64DecodeWebSafe: str => Array.from(Buffer.from(String(str), 'base64url')).map(b => b > 127 ? b - 256 : b),
    /* base64Decode was missing, and driveifyImage_ swallows its own failures by design ("Drive
     * failed → keep the base64, setValues may throw loudly, never silent"). So every test that put
     * an image through a sheet write hit the catch and got the raw data URL back — the offload path
     * that exists to keep photos under the 50,000-char cell limit had never once run in a test.
     * Found 2026-08-30 while reproducing a registration failure. */
    base64Decode: str => Array.from(Buffer.from(String(str), 'base64')).map(b => b > 127 ? b - 256 : b),
    base64Encode: data => (Array.isArray(data) ? Buffer.from(data.map(b => b < 0 ? b + 256 : b)) : Buffer.from(String(data), 'utf8')).toString('base64'),
    newBlob: (bytes, type, name) => ({
      getDataAsString: () => Buffer.from((Array.isArray(bytes) ? bytes : []).map(b => b < 0 ? b + 256 : b)).toString('utf8'),
      getName: () => name || '', getContentType: () => type || '',
      getBytes: () => (Array.isArray(bytes) ? bytes : []) }),
    /* THE OLD VERSION KNEW FOUR FORMATS AND FELL BACK TO d.toISOString().
     *
     * That fallback is UTC and ISO — which is precisely the bug this project keeps having (a Date
     * reaching a screen as "2026-08-27T03:19:54.375Z", seven hours out). So any test covering that
     * class of fault got the WRONG ANSWER FROM THE HARNESS and could not fail for the right reason:
     * 'yyyy-MM-dd HH:mm' quietly produced an ISO timestamp. Found while fixing exactly that on the
     * insurance form, 2026-08-27.
     *
     * It honours the format tokens now, and the TIMEZONE — the timezone is the whole point, since
     * the machine running the tests is not necessarily in Asia/Bangkok and the server never is. */
    formatDate: (d, tz, fmt) => {
      const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      let parts;
      try {
        const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Bangkok', hour12: false,
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'long' });
        parts = {};
        for (const p of f.formatToParts(d)) parts[p.type] = p.value;
        if (parts.hour === '24') parts.hour = '00';          // en-GB h23/h24 edge at midnight
      } catch (e) {                                          // unknown zone -> fall back to local
        parts = { year: '' + d.getFullYear(), month: p2(d.getMonth() + 1), day: p2(d.getDate()),
          hour: p2(d.getHours()), minute: p2(d.getMinutes()), second: p2(d.getSeconds()),
          weekday: days[d.getDay()] };
      }
      // longest tokens first, or 'mm' would eat the 'm' of 'MM'
      return String(fmt)
        .replace(/yyyy/g, parts.year).replace(/EEEE/g, parts.weekday)
        .replace(/MM/g, parts.month).replace(/dd/g, parts.day)
        .replace(/HH/g, parts.hour).replace(/mm/g, parts.minute).replace(/ss/g, parts.second);
    }
  };
  g.ContentService = { MimeType: { JSON: 'json' }, createTextOutput: t => ({ _t: t, setMimeType() { return this; }, getContent() { return this._t; } }) };
  g.UrlFetchApp = {
    fetch: (url, opt) => {
      if (String(url).indexOf('push') >= 0 && opt && opt.payload) {
        const b = JSON.parse(opt.payload); PUSH.push({ to: b.to, text: b.messages[0].text });
      }
      return { getResponseCode: () => 200, getContentText: () => '{}' };
    }
  };
  g.ScriptApp = {
    getProjectTriggers: () => [],
    deleteTrigger: () => {},
    newTrigger: () => ({ timeBased: () => ({ atHour: () => ({ everyDays: () => ({ create: () => {}, nearMinute: () => ({ everyDays: () => ({ create: () => {} }) }) }), nearMinute: () => ({ everyDays: () => ({ create: () => {} }) }) }) }) })
  };
  g.HtmlService = {
    createHtmlOutput: html => ({ _h: html, setTitle() { return this; }, addMetaTag() { return this; }, getContent() { return this._h; } })
  };
  g.PUSH = PUSH; // expose captured LINE pushes to tests running in-context
  vm.createContext(g);
  /* opts.now — A FIXED CLOCK for the Apps Script code (2026-12-13). Suites that ask "who is on today's board"
   * passed Monday–Friday and failed every Saturday and Sunday, because the code under test is right that
   * nobody works on a weekend. They name a school day instead (an ISO instant). The clock still ticks from
   * there, so durations and Date.now() differences behave; only new Date() / Date.now() inside the sandbox
   * move. new Date(anything) is untouched. Off unless a suite asks — every other suite runs as before. */
  if (opts && opts.now) {
    const base = new Date(opts.now).getTime();
    if (isNaN(base)) throw new Error('gas_test_harness: opts.now is not a date: ' + opts.now);
    vm.runInContext('(' + function (base, started) {
      var Real = Date, off = base - started;
      function D() {
        if (!(this instanceof D)) return new Real(Real.now() + off).toString();
        if (arguments.length === 0) return new Real(Real.now() + off);
        return new (Function.prototype.bind.apply(Real, [null].concat([].slice.call(arguments))))();
      }
      D.prototype = Real.prototype; D.now = function () { return Real.now() + off; }; D.UTC = Real.UTC; D.parse = Real.parse;
      Date = D;
    }.toString() + ')(' + base + ',' + Date.now() + ')', g);
  }
  /* ATOM_DB=pg — WEEK 2: the SAME suite, with every sheet answered through src/DbPg.gs (the Postgres
   * door) instead of directly. The fake Jdbc reads and writes these same in-memory sheets, so fixtures
   * and assertions are untouched; what changes is that every call in between goes through DbPg's SQL,
   * row numbering and value rules. tools/run_dbpg_parity.js runs every harness suite this way. */
  const PGMODE = process.env.ATOM_DB === 'pg' && files.indexOf('Config') >= 0;
  if (PGMODE) ['PgSchema', 'DbPg'].forEach(f => { if (files.indexOf(f) < 0) files = files.concat([f]); });
  files.forEach(f => vm.runInContext(fs.readFileSync(path.join(srcDir, f + '.gs'), 'utf8'), g, { filename: f + '.gs' }));
  /* The engine's pure top-level rules (whose day it is, whose OT counts, a staff save's schedule fields)
   * are GAS globals on live through Engine.gs. A suite that does not load Engine still calls them from
   * Staff.gs/Checkin.gs/OtStaff.gs, so they are lifted from webapp/engine.js here exactly as the fast
   * host's sandbox lifts them (server/routes.js) — one definition, never a copy. */
  { const eng = fs.readFileSync(path.join(srcDir, '..', 'webapp', 'engine.js'), 'utf8').replace(/\r\n/g, '\n');
    ['atomStaffHours_', 'atomWorkday_', 'atomWorkDaysList_', 'atomOtEnabled_', 'atomOtOffMsg_', 'atomOwnOtRate_', 'atomStaffWorkPatch_'].forEach(name => {
      if (vm.runInContext('typeof ' + name, g) === 'function') return;
      const at = eng.search(new RegExp('^function ' + name + '\\(', 'm')), end = eng.indexOf('\n}', at);
      if (at < 0 || end < 0) throw new Error('harness: ' + name + ' not found in webapp/engine.js');
      vm.runInContext(eng.slice(at, end + 2), g, { filename: 'engine.js#' + name });
    }); }
  let pgLog = null, pgFake = null;
  if (PGMODE) {
    /* LINE_SEND=on: this models the LIVE project after the move, which is given LINE_SEND=on that night.
     * Unset on Postgres means "testers only" (src/Line.gs lineSendCfg_ — tools/test_line_allow.js). */
    Object.assign(props, { DB_BACKEND: 'pg', PG_TARGET: 'staging', PG_NO_CACHE: 'yes',
      PG_TENANT_ID: '00000000-0000-4000-8000-000000000001', LINE_SEND: 'on' });
    const fake = require('./pg_fake_jdbc.js')(g, store, props);
    g.Jdbc = fake.Jdbc; pgLog = fake.log; pgFake = fake;
    // proof the door was really used — a suite that never reached it would otherwise pass for the wrong reason
    if (process.env.ATOM_DB_TRACE) process.on('exit', () => { const n = {}; fake.log.forEach(x => { const k = x.sql.split(' ')[0]; n[k] = (n[k] || 0) + 1; });
      const P = vm.runInContext('PG_', g);
      process.stderr.write('[dbpg] ' + JSON.stringify({ statements: n, rejects: P.rejects.map(r => r.where + '=' + r.value),
        unknown: Object.keys(P.unknown), missing: Object.keys(P.missing) }) + '\n'); });
  }
  // Run a test function's body inside the GAS context so it sees all globals.
  g.__run = fn => vm.runInContext('(' + fn.toString() + ')()', g);
  return { g, store, PUSH, props, run: g.__run, pgLog, pgFake };
};
