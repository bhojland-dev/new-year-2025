/**
 * Nytårsmenu – afstemnings-API (Google Apps Script, bundet til et Google Sheet).
 *
 * Faner i arket (oprettes af setup()):
 *   Config        Nøgle | Værdi        (titel, deadline, status)
 *   Deltagere     Navn
 *   Menuer        Id | Navn | Link
 *   Stemmer       Tidspunkt | Navn | MenuId | Point
 *
 * Admin-kodeord ligger i Script Properties under nøglen ADMIN_PASSWORD.
 * Nødløsning: sæt Config!status til "lukket" direkte i arket.
 */

// ID på Google Sheet'et (fra URL'en .../spreadsheets/d/<ID>/edit).
// Kan stå tom, hvis scriptet er oprettet via Udvidelser → Apps Script i arket.
var SHEET_ID = '';

var RULES = { TOTAL: 26, MAX_PER_MENU: 8 };
var SHEETS = { CONFIG: 'Config', PEOPLE: 'Deltagere', MENUS: 'Menuer', VOTES: 'Stemmer' };
var CLOSED_VALUES = ['lukket', 'closed', 'luk'];

// ---------- Opsætning ----------

/** Kør én gang fra editoren: opretter faner og overskrifter. Rører ikke eksisterende data. */
function setup() {
  var ss = ss_();
  ensureSheet_(ss, SHEETS.CONFIG, ['Nøgle', 'Værdi'], [
    ['titel', 'Nytårsmenu 2026'],
    ['deadline', ''],
    ['status', 'åben']
  ]);
  ensureSheet_(ss, SHEETS.PEOPLE, ['Navn'], []);
  ensureSheet_(ss, SHEETS.MENUS, ['Id', 'Navn', 'Link'], []);
  ensureSheet_(ss, SHEETS.VOTES, ['Tidspunkt', 'Navn', 'MenuId', 'Point'], []);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_PASSWORD')) {
    Logger.log('HUSK: sæt ADMIN_PASSWORD under Projektindstillinger → Script Properties.');
  }
}

function ensureSheet_(ss, name, header, defaults) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.appendRow(header);
    sh.getRange(1, 1, 1, header.length).setFontWeight('bold');
    sh.setFrozenRows(1);
    defaults.forEach(function (r) { sh.appendRow(r); });
  }
  return sh;
}

// ---------- HTTP ----------

function doGet(e) {
  return handle_(function () {
    var action = (e && e.parameter && e.parameter.action) || 'state';
    if (action === 'state') return getState_();
    throw new Error('Ukendt handling');
  });
}

/** POST-body sendes som text/plain JSON (undgår CORS-preflight). */
function doPost(e) {
  return handle_(function () {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    switch (body.action) {
      case 'vote': return vote_(body.name, body.points, body.email);
      case 'close': requireAdmin_(body.password); setConfig_('status', 'lukket'); return getState_();
      case 'reopen': requireAdmin_(body.password); setConfig_('status', 'åben'); return getState_();
      case 'config': requireAdmin_(body.password); return saveConfig_(body);
      case 'checkPassword': requireAdmin_(body.password); return { ok: true };
      default: throw new Error('Ukendt handling');
    }
  });
}

function handle_(fn) {
  var out;
  try {
    out = { ok: true, data: fn() };
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- Data ----------

function ss_() {
  return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Fanen "' + name + '" mangler – kør setup().');
  return sh;
}

function rows_(name) {
  var sh = sheet_(name);
  var n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, sh.getLastColumn()).getValues();
}

function getConfig_() {
  var cfg = {};
  rows_(SHEETS.CONFIG).forEach(function (r) {
    var k = String(r[0]).trim().toLowerCase();
    if (k) cfg[k] = r[1];
  });
  return cfg;
}

function setConfig_(key, value) {
  var sh = sheet_(SHEETS.CONFIG);
  var data = rows_(SHEETS.CONFIG);
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][0]).trim().toLowerCase() === key) {
      sh.getRange(i + 2, 2).setValue(value);
      return;
    }
  }
  sh.appendRow([key, value]);
}

function isClosed_(cfg) {
  return CLOSED_VALUES.indexOf(String(cfg.status || '').trim().toLowerCase()) !== -1;
}

function getPeople_() {
  return rows_(SHEETS.PEOPLE).map(function (r) { return String(r[0]).trim(); }).filter(String);
}

function getMenus_() {
  return rows_(SHEETS.MENUS).map(function (r) {
    return { id: String(r[0]).trim(), name: String(r[1]).trim(), link: String(r[2]).trim() };
  }).filter(function (m) { return m.id && m.name; });
}

function getVotes_() {
  return rows_(SHEETS.VOTES).map(function (r) {
    return { name: String(r[1]).trim(), menuId: String(r[2]).trim(), points: Number(r[3]) || 0 };
  });
}

function deadlineIso_(v) {
  if (!v) return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return v.toISOString();
  var d = new Date(v);
  return isNaN(d) ? String(v) : d.toISOString();
}

function getState_() {
  var cfg = getConfig_();
  var menus = getMenus_();
  var votes = getVotes_();
  var voted = {};
  votes.forEach(function (v) { voted[v.name] = true; });
  var people = getPeople_().map(function (n) { return { name: n, voted: !!voted[n] }; });
  var closed = isClosed_(cfg);
  return {
    title: cfg.titel || 'Nytårsmenu',
    deadline: deadlineIso_(cfg.deadline),
    closed: closed,
    rules: RULES,
    participants: people,
    menus: menus,
    results: closed ? computeResults(menus, votes) : null
  };
}

// ---------- Stemmeafgivning ----------

function vote_(name, points, email) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var cfg = getConfig_();
    if (isClosed_(cfg)) throw new Error('Afstemningen er lukket.');
    name = String(name || '').trim();
    if (getPeople_().indexOf(name) === -1) throw new Error('Ukendt navn.');
    var already = getVotes_().some(function (v) { return v.name === name; });
    if (already) throw new Error(name + ' har allerede stemt.');
    var menus = getMenus_();
    var clean = validatePoints(menus, points);
    var now = new Date();
    var rows = menus.map(function (m) { return [now, name, m.id, clean[m.id]]; });
    var sh = sheet_(SHEETS.VOTES);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  var state = getState_();
  state.receipt = sendReceipt_(email, name, menus, clean, now, cfg);
  return state;
}

/** Sender kvittering, hvis der er angivet en gyldig mail. Mailen gemmes ikke. */
function sendReceipt_(email, name, menus, clean, when, cfg) {
  email = String(email || '').trim();
  if (!email) return null;
  if (!isValidEmail(email)) return 'invalid';
  try {
    var lines = menus.filter(function (m) { return clean[m.id] > 0; })
      .sort(function (a, b) { return clean[b.id] - clean[a.id]; });
    var title = cfg.titel || 'Nytårsmenu';
    var stamp = Utilities.formatDate(when, 'Europe/Copenhagen', "d. MMMM yyyy 'kl.' HH:mm");
    var text = 'Hej ' + name + '\n\nTak for din stemme til ' + title + '. Her er din fordeling:\n\n' +
      lines.map(function (m) { return '  ' + clean[m.id] + ' point  ' + m.name; }).join('\n') +
      '\n\nAfgivet ' + stamp + '.\nResultatet vises på siden, når afstemningen er lukket.\n\nGodt nytår! 🥂';
    var html = '<div style="font-family:Arial,sans-serif;color:#222">' +
      '<p>Hej ' + esc_(name) + '</p><p>Tak for din stemme til <b>' + esc_(title) + '</b>. Her er din fordeling:</p>' +
      '<table style="border-collapse:collapse">' + lines.map(function (m) {
        return '<tr><td style="padding:4px 12px 4px 0;text-align:right"><b>' + clean[m.id] + '</b> point</td><td style="padding:4px 0">' + esc_(m.name) + '</td></tr>';
      }).join('') + '</table><p style="color:#666">Afgivet ' + esc_(stamp) + '. Resultatet vises på siden, når afstemningen er lukket.</p><p>Godt nytår! 🥂</p></div>';
    MailApp.sendEmail({ to: email, subject: 'Kvittering: din stemme til ' + title, body: text, htmlBody: html, name: title });
    return 'sent';
  } catch (err) {
    Logger.log('Kvittering fejlede: ' + err);
    return 'failed';
  }
}

function esc_(s) {
  return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}

/** Ren funktion (testes i Node). */
function isValidEmail(s) {
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/.test(String(s || '').trim()) && String(s).length <= 254;
}

/** Ren funktion (testes i Node). Returnerer {menuId: point} for alle menuer. */
function validatePoints(menus, points) {
  if (!points || typeof points !== 'object') throw new Error('Ingen point modtaget.');
  var ids = {};
  menus.forEach(function (m) { ids[m.id] = true; });
  Object.keys(points).forEach(function (k) {
    if (!ids[k]) throw new Error('Ukendt menu: ' + k);
  });
  var total = 0, clean = {};
  menus.forEach(function (m) {
    var p = points[m.id] === undefined ? 0 : points[m.id];
    if (typeof p !== 'number' || !isFinite(p) || Math.floor(p) !== p) throw new Error('Point skal være hele tal.');
    if (p < 0) throw new Error('Point kan ikke være negative.');
    if (p > RULES.MAX_PER_MENU) throw new Error('Maks ' + RULES.MAX_PER_MENU + ' point pr. menu.');
    clean[m.id] = p;
    total += p;
  });
  if (total !== RULES.TOTAL) throw new Error('Du skal bruge præcis ' + RULES.TOTAL + ' point (du har brugt ' + total + ').');
  return clean;
}

/**
 * Ren funktion (testes i Node).
 * Sortering: flest point, derefter flest personer der gav > 0 point.
 * Lige på begge dele = delt placering.
 */
function computeResults(menus, votes) {
  var by = {};
  menus.forEach(function (m) { by[m.id] = { id: m.id, name: m.name, link: m.link, points: 0, supporters: 0 }; });
  var voters = {};
  votes.forEach(function (v) {
    var r = by[v.menuId];
    if (!r) return;
    voters[v.name] = true;
    r.points += v.points;
    if (v.points > 0) r.supporters += 1;
  });
  var list = Object.keys(by).map(function (k) { return by[k]; });
  list.sort(function (a, b) {
    return (b.points - a.points) || (b.supporters - a.supporters) || a.name.localeCompare(b.name);
  });
  var rank = 0;
  list.forEach(function (r, i) {
    var prev = list[i - 1];
    if (!prev || prev.points !== r.points || prev.supporters !== r.supporters) rank = i + 1;
    r.rank = rank;
  });
  var winners = list.filter(function (r) { return r.rank === 1 && r.points > 0; });
  return {
    ranking: list,
    winners: winners.map(function (w) { return w.id; }),
    tie: winners.length > 1,
    voterCount: Object.keys(voters).length
  };
}

// ---------- Admin ----------

function requireAdmin_(password) {
  var real = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!real) throw new Error('Admin-kodeord er ikke sat i Script Properties.');
  if (String(password || '') !== real) {
    Utilities.sleep(1000);
    throw new Error('Forkert kodeord.');
  }
}

/**
 * Admin: opdater konfiguration. Alle felter er valgfrie:
 * { title, deadline, participants: ["Navn", ...], menus: [{name, link, id?}, ...] }
 * Deltagere/menuer kan ikke ændres, når der først er afgivet stemmer.
 */
function saveConfig_(body) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var hasVotes = getVotes_().length > 0;
    if (body.title !== undefined) setConfig_('titel', String(body.title));
    if (body.deadline !== undefined) setConfig_('deadline', String(body.deadline));
    if (body.participants !== undefined || body.menus !== undefined) {
      if (hasVotes) throw new Error('Der er allerede afgivet stemmer – deltagere/menuer kan ikke ændres via API.');
    }
    if (body.participants !== undefined) {
      replaceRows_(SHEETS.PEOPLE, body.participants.map(function (n) { return [String(n).trim()]; }), 1);
    }
    if (body.menus !== undefined) {
      replaceRows_(SHEETS.MENUS, body.menus.map(function (m, i) {
        return [String(m.id || ('m' + (i + 1))), String(m.name).trim(), String(m.link || '').trim()];
      }), 3);
    }
    return getState_();
  } finally {
    lock.releaseLock();
  }
}

function replaceRows_(name, rows, width) {
  var sh = sheet_(name);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(width, sh.getLastColumn())).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, width).setValues(rows);
}

// Gør de rene funktioner tilgængelige for Node-tests (ignoreres af Apps Script).
if (typeof module !== 'undefined') module.exports = { isValidEmail: isValidEmail, validatePoints: validatePoints, computeResults: computeResults, RULES: RULES };
