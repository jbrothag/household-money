/* Household Money — accounting engine. Pure functions, no DOM, no storage.
   Money is integer cents. Dates are 'YYYY-MM-DD' strings.
   Sign convention (per account, after import):
     checking/savings: + money in, - money out
     credit card:      - charge (debt up), + payment/credit (debt down)
     loan:             + payment (balance down), - interest/charges           */
(function (root) {
'use strict';

// ---------- categories ----------
const CATS = [
  { id: 'house', label: 'House & mortgage', nec: 'necessary', subs: ['Mortgage', 'Farmers charge (check)', 'Property tax', 'HOA', 'House other'] },
  { id: 'util', label: 'Utilities', nec: 'necessary', subs: ['Electricity', 'Gas', 'Water', 'Sewer', 'Trash', 'Internet', 'Phone', 'Utilities other'] },
  { id: 'ins', label: 'Insurance', nec: 'necessary', subs: ['Auto', 'Home', 'Life', 'Health', 'Umbrella', 'Policy type unknown'] },
  { id: 'veh', label: 'Vehicles', nec: 'necessary', subs: ['Sierra 2500 HD payment', 'Yukon payment', 'Vehicle loan (which truck?)', 'Fuel', 'Maintenance', 'Repairs', 'Registration', 'Vehicles other'] },
  { id: 'hsvc', label: 'House services & repairs', nec: 'mixed', subs: ['Services', 'Maintenance', 'Repairs', 'Home improvement'] },
  { id: 'groc', label: 'Food at home', nec: 'necessary', subs: ['Groceries', 'Warehouse club'] },
  { id: 'eat', label: 'Going out to eat', nec: 'discretionary', subs: ['Restaurants', 'Takeout & delivery', 'Coffee'] },
  { id: 'shop', label: 'Buying things', nec: 'unknown', subs: ['Amazon', 'Walmart', 'Target', 'General merchandise', 'Clothing', 'Electronics', 'Home goods', 'Online other'] },
  { id: 'med', label: 'Medical', nec: 'necessary', subs: ['Doctor & hospital', 'Pharmacy', 'Dental', 'Vision', 'Medical other'] },
  { id: 'kids', label: 'Children', nec: 'mixed', subs: ['Childcare', 'School', 'Activities', 'Kids other'] },
  { id: 'subs', label: 'Subscriptions', nec: 'discretionary', subs: ['Streaming', 'Software & apps', 'Memberships', 'Subscriptions other'] },
  { id: 'gift', label: 'Gifts & giving', nec: 'discretionary', subs: ['Gifts', 'Church & charity'] },
  { id: 'ent', label: 'Entertainment', nec: 'discretionary', subs: ['Events & outings', 'Games & hobbies', 'Travel'] },
  { id: 'pers', label: 'Personal & other', nec: 'mixed', subs: ['Personal care', 'Pets', 'Education', 'Taxes', 'Other'] },
  { id: 'fees', label: 'Interest & fees', nec: 'unknown', subs: ['Card interest', 'Overdraft', 'Late fee', 'Other fees', 'Loan interest'] },
  { id: 'review', label: 'Needs review', nec: 'unknown', subs: ['Cash withdrawal', 'Venmo', 'Apple Cash', 'Zelle', 'PayPal', 'Check', 'Unclear'] },
];
const CAT = Object.fromEntries(CATS.map((c, i) => [c.id, Object.assign({ order: i }, c)]));
const KINDS = {
  spend: 'Spending', refund: 'Refund', income: 'Income', reimb: 'Reimbursement', xfer: 'Transfer between accounts',
  cardpay: 'Credit card payment', deposit: 'Unidentified deposit', loanside: 'Loan account entry', ignore: 'Ignored',
};
const INCOME_SUBS = ['Payroll', 'Commission', 'Bonus', 'Interest earned', 'Other income'];
const NEC = ['necessary', 'discretionary', 'mixed', 'unknown'];
const isBank = t => t === 'checking' || t === 'savings';
const isCard = t => t === 'credit';

// ---------- dates & money ----------
const pad = n => String(n).padStart(2, '0');
const toUTC = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUTC = ms => { const d = new Date(ms); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); };
const addDays = (s, n) => fromUTC(toUTC(s) + n * 86400000);
const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000); // b - a
const ymOf = s => s.slice(0, 7);
const daysInMonth = ym => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const monthStart = ym => ym + '-01';
const monthEnd = ym => ym + '-' + pad(daysInMonth(ym));
const addMonths = (ym, n) => { let [y, m] = ym.split('-').map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return y + '-' + pad(m); };
const todayLocal = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const sameDayLastYear = s => { const [y, m, d] = s.split('-').map(Number); const ym = (y - 1) + '-' + pad(m); return ym + '-' + pad(Math.min(d, daysInMonth(ym))); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fmtDate = s => { const [y, m, d] = s.split('-').map(Number); return MONTHS[m - 1] + ' ' + d + ', ' + y; };
const fmtDateShort = s => { const [, m, d] = s.split('-').map(Number); return MONTHS[m - 1] + ' ' + d; };
const fmtYM = ym => { const [y, m] = ym.split('-').map(Number); return MONTHS_LONG[m - 1] + ' ' + y; };
const fmtRange = (a, b) => a.slice(0, 4) === b.slice(0, 4) ? fmtDateShort(a) + ' – ' + fmtDate(b) : fmtDate(a) + ' – ' + fmtDate(b);

function money(c, opts) {
  opts = opts || {};
  const neg = c < 0; let v = Math.abs(c);
  let s;
  if (opts.whole) s = Math.round(v / 100).toLocaleString('en-US');
  else s = Math.floor(v / 100).toLocaleString('en-US') + '.' + pad(v % 100);
  s = '$' + s;
  if (opts.sign) return (neg ? '−' : c > 0 ? '+' : '') + s;
  return (neg ? '−' : '') + s;
}

// ---------- CSV ----------
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else f += c;
  }
  row.push(f);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows.map(r => r.map(x => x.trim()));
}

function parseDate(s) {
  if (!s) return null; s = s.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return valid(y, +m[1], +m[2]); }
  m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
  if (m) return valid(+m[3], +m[1], +m[2]);
  m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ ,-]+(\d{4})/);
  if (m) { const mi = MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase()); if (mi >= 0) return valid(+m[3], mi + 1, +m[1]); }
  m = s.match(/^([A-Za-z]{3})[a-z]* (\d{1,2}),? (\d{4})/);
  if (m) { const mi = MONTHS.findIndex(x => x.toLowerCase() === m[1].toLowerCase()); if (mi >= 0) return valid(+m[3], mi + 1, +m[2]); }
  return null;
  function valid(y, mo, d) {
    if (mo < 1 || mo > 12 || d < 1 || y < 1990 || y > 2100) return null;
    if (d > daysInMonth(y + '-' + pad(mo))) return null;
    return y + '-' + pad(mo) + '-' + pad(d);
  }
}

function parseAmount(s) {
  if (s == null) return null; s = String(s).trim(); if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
  if (/^\s*-/.test(s) || /^\$\s*-/.test(s) || /^−/.test(s)) { neg = !neg; }
  if (/\bCR\b/i.test(s)) { s = s.replace(/\bCR\b/i, ''); }
  if (/\bDR\b/i.test(s)) { neg = true; s = s.replace(/\bDR\b/i, ''); }
  s = s.replace(/[−$,\s+-]/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const c = Math.round(parseFloat(s) * 100);
  return neg ? -c : c;
}

function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = rows[i]; const texty = r.filter(x => x && !/^[\d$.,()\/\- ]+$/.test(x)).length;
    if (texty >= 2 && r.some(x => /date/i.test(x))) return i;
  }
  return 0;
}

function guessMapping(rows) {
  const h = findHeader(rows); const hdr = (rows[h] || []).map(x => x.toLowerCase());
  const find = (re, not) => hdr.findIndex(x => re.test(x) && !(not && not.test(x)));
  const m = { header: h, date: find(/post.*date|posting/), desc: (() => { const a = find(/desc/); return a >= 0 ? a : find(/payee|merchant|memo|name|narrative|details/, /category/); })(), amount: find(/^amount|amount$|^amt/, /balance/), debit: find(/debit|withdraw|money out/), credit: find(/credit|deposit|money in/, /card/), type: find(/^type$|transaction type/), balance: find(/balance/), checkno: find(/check|chk/, /date/) };
  if (m.date < 0) m.date = find(/date/);
  if (m.desc < 0) m.desc = find(/desc|memo/);
  m.amountMode = m.amount >= 0 ? 'single' : (m.debit >= 0 || m.credit >= 0) ? 'split' : 'single';
  return m;
}

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const normDesc = s => (s || '').toUpperCase().replace(/\s+/g, ' ').replace(/[^A-Z0-9 &*#'.\/-]/g, '').trim();
/* A literal, editable starting point for a rule: the description up to the first reference number. */
const ruleKey = s => { const D = normDesc(s); const m = D.search(/\s(\d{5,}|ID:|PPD\b|WEB ID|TRANSACTION#|CCD\b|#\d)/); return (m > 3 ? D.slice(0, m) : D).slice(0, 40).trim(); };
const merchantKey = s => normDesc(s).replace(/\d{3,}/g, '').replace(/#\S*/g, '').replace(/\s+/g, ' ').replace(/^(POS|DEBIT|PURCHASE|CHECKCARD|ACH|RECURRING|TST\*|SQ \*|SQ\*)\s*/, '').slice(0, 24).trim();

/* Read a CSV with a mapping into normalized rows. signMode: 'asis' | 'flip'. */
function readRows(rows, map, signMode) {
  const out = [], errors = [];
  for (let i = map.header + 1; i < rows.length; i++) {
    const r = rows[i];
    const d = parseDate(r[map.date]);
    let amt = null;
    if (map.amountMode === 'split') {
      const de = map.debit >= 0 ? parseAmount(r[map.debit]) : null; const cr = map.credit >= 0 ? parseAmount(r[map.credit]) : null;
      if (de == null && cr == null) amt = null; else amt = Math.abs(cr || 0) - Math.abs(de || 0);
    } else amt = parseAmount(r[map.amount]);
    let desc = (r[map.desc] || '').replace(/\s+/g, ' ').trim();
    if (map.checkno >= 0 && r[map.checkno] && !/check/i.test(desc)) desc = (desc ? desc + ' ' : '') + 'CHECK ' + r[map.checkno];
    if (!d) { errors.push({ line: i + 1, why: 'Date not recognized: "' + (r[map.date] || '') + '"' }); continue; }
    if (amt == null) { errors.push({ line: i + 1, why: 'Amount not recognized' }); continue; }
    if (signMode === 'flip') amt = -amt;
    out.push({ d, amt, desc: desc || '(no description)', type: map.type >= 0 ? (r[map.type] || '') : '' });
  }
  return { rows: out, errors };
}

/* Suggest whether amounts need flipping for this account type. Returns {flip, why}. */
function suggestSign(rows, acctType) {
  if (!rows.length) return { flip: false, why: '' };
  const pos = rows.filter(r => r.amt > 0).length, neg = rows.length - pos;
  if (isCard(acctType)) {
    const pay = rows.filter(r => /PAYMENT|THANK YOU|AUTOPAY/i.test(r.desc));
    if (pay.length && pay.every(r => r.amt < 0)) return { flip: true, why: 'Payments show as negative and charges as positive in this file.' };
    if (!pay.length && pos > neg * 2) return { flip: true, why: 'Most rows are positive, which usually means charges are positive in this file.' };
  } else if (isBank(acctType)) {
    const pay = rows.filter(r => /PAYROLL|DIRECT DEP|DIR DEP|SALARY/i.test(r.desc));
    if (pay.length && pay.every(r => r.amt < 0)) return { flip: true, why: 'Paychecks show as negative in this file.' };
  } else if (acctType === 'loan') {
    const pay = rows.filter(r => /PAYMENT|PMT/i.test(r.desc));
    if (pay.length && pay.every(r => r.amt < 0)) return { flip: true, why: 'Payments show as negative in this file.' };
  }
  return { flip: false, why: '' };
}

/* Plan an import against existing transactions of the same account.
   Exact duplicates (same date, amount, description and occurrence number) are skipped.
   Identical purchases inside one file are kept (each gets its own occurrence number). */
function planImport({ accountId, rows, existing, coverage, priorImports, fileHash, period }) {
  const exist = new Map(); existing.forEach(t => exist.set(t.id, t));
  const occ = new Map(); const fileTx = [];
  for (const r of rows) {
    const fp = r.d + '|' + r.amt + '|' + normDesc(r.desc);
    const k = (occ.get(fp) || 0) + 1; occ.set(fp, k);
    fileTx.push({ id: accountId + ':' + r.d.replace(/-/g, '') + ':' + hashStr(fp) + ':' + k, a: accountId, d: r.d, amt: r.amt, desc: r.desc, k });
  }
  const add = [], dupes = [], flagged = [];
  for (const t of fileTx) {
    if (exist.has(t.id)) { dupes.push(t); continue; }
    const flags = [];
    if (t.k > 1) flags.push('identical'); // same date, amount and description as another row: keep, but ask
    const near = existing.find(e => e.amt === t.amt && Math.abs(diffDays(e.d, t.d)) <= 3 && normDesc(e.desc) !== normDesc(t.desc));
    if (near) flags.push('near:' + near.id);
    if (flags.length) { t.flag = flags; flagged.push(t); }
    add.push(t);
  }
  const ds = fileTx.map(t => t.d).sort();
  const from = (period && period.from) || ds[0] || null, to = (period && period.to) || ds[ds.length - 1] || null;
  let overlapDays = 0;
  if (from && to && coverage) for (const iv of coverage) { const a = from > iv.from ? from : iv.from, b = to < iv.to ? to : iv.to; if (a <= b) overlapDays += diffDays(a, b) + 1; }
  const sameFile = (priorImports || []).find(p => p.hash && p.hash === fileHash && p.a === accountId);
  return { add, dupes, flagged, from, to, overlapDays, sameFile, total: fileTx.length };
}

// ---------- coverage ----------
function mergeIntervals(list) {
  const s = list.filter(x => x.from && x.to).map(x => ({ from: x.from, to: x.to })).sort((a, b) => a.from < b.from ? -1 : 1);
  const out = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && addDays(last.to, 1) >= iv.from) { if (iv.to > last.to) last.to = iv.to; }
    else out.push(Object.assign({}, iv));
  }
  return out;
}
function coverageByAccount(imports) {
  const by = {};
  for (const im of imports) { if (im.removed) continue; (by[im.a] = by[im.a] || []).push({ from: im.from, to: im.to }); }
  for (const k in by) by[k] = mergeIntervals(by[k]);
  return by;
}
/* Gaps of [from,to] not covered by intervals. */
function gaps(intervals, from, to) {
  const out = []; let cur = from;
  for (const iv of intervals || []) {
    if (iv.to < cur) continue; if (iv.from > to) break;
    if (iv.from > cur) out.push({ from: cur, to: addDays(iv.from, -1) < to ? addDays(iv.from, -1) : to });
    if (iv.to >= cur) cur = addDays(iv.to, 1);
    if (cur > to) break;
  }
  if (cur <= to) out.push({ from: cur, to });
  return out;
}
const gapDays = g => g.reduce((s, x) => s + diffDays(x.from, x.to) + 1, 0);
/* Coverage status of a set of accounts over [from,to]: 'full' | 'partial' | 'none', with per-account gaps. */
function coverageStatus(cov, accountIds, from, to) {
  const span = diffDays(from, to) + 1; let any = false, all = true; const detail = [];
  for (const id of accountIds) {
    const g = gaps(cov[id], from, to); const miss = gapDays(g);
    if (miss < span) any = true; if (miss > 0) all = false;
    detail.push({ a: id, gaps: g, missing: miss, span });
  }
  return { status: !accountIds.length || !any ? 'none' : all ? 'full' : 'partial', detail };
}

// ---------- classification ----------
const R = (re, kind, cat, sub, conf, extra) => Object.assign({ re, kind, cat, sub, conf: conf || 'high' }, extra || {});
// Order matters: first match wins.
const BANK_OUT = [
  R(/FARMERS INS/, 'spend', 'ins', 'Policy type unknown'),
  R(/FARMERS (NATIONAL|NATL)|FARMERS NAT'?L|FNB MORTG/, 'spend', 'house', 'Mortgage', 'high', { farmers: true }),
  R(/OVERDRAFT|\bNSF\b|INSUFFICIENT|\bOD FEE|RETURNED ITEM/, 'spend', 'fees', 'Overdraft'),
  R(/LATE FEE|LATE CHARGE/, 'spend', 'fees', 'Late fee'),
  R(/SERVICE CHARGE|MONTHLY (MAINT|SERVICE)|ATM FEE|\bFEE\b/, 'spend', 'fees', 'Other fees'),
  R(/VENMO/, 'spend', 'review', 'Venmo', 'low'),
  R(/APPLE CASH|APL\*CASH|APPLECASH|APPLE PAY CASH/, 'spend', 'review', 'Apple Cash', 'low'),
  R(/ZELLE/, 'spend', 'review', 'Zelle', 'low'),
  R(/PAYPAL/, 'spend', 'review', 'PayPal', 'low'),
  R(/CREDIT CRD|CRCARDPMT|CARD ?SERVICES|CARDMEMBER|CHASE CARD|PAYMENT TO CHASE|EPAY.*CHASE|CAPITAL ONE.*(PMT|PAYMENT|ONLINE)|DISCOVER.*(PMT|PAYMENT|E-PAYMENT)|AMEX EPAYMENT|AMERICAN EXPRESS.*(PMT|ACH)|CITI.*(PAYMENT|AUTOPAY)|SYNCHRONY|BARCLAYCARD|VISA PAYMENT|CC PAYMENT|CARD PAYMENT|CREDIT CARD/, 'cardpay', null, null),
  R(/SIERRA/, 'spend', 'veh', 'Sierra 2500 HD payment'),
  R(/YUKON/, 'spend', 'veh', 'Yukon payment'),
  R(/GM FINANCIAL|GMF |AUTO LOAN|AUTO PMT|VEHICLE LOAN|(LOAN|LN) ?(PMT|PAYMENT|PYMT)|PAYMENT TO LOAN|TO LOAN/, 'spend', 'veh', 'Vehicle loan (which truck?)', 'low'),
  R(/TRANSFER|XFER|TO SAVINGS|TO CHECKING|TO SHARE|SHARE TRANSFER|TFR /, 'xfer', null, null),
  R(/\bATM\b|CASH WITHDRAWAL|WITHDRAWAL|CASH W\/D|WITHDRAW/, 'spend', 'review', 'Cash withdrawal', 'low'),
  R(/^CHECK\b|\bCHECK ?#? ?\d+|\bCHK ?#? ?\d+|^CHK\b|SHARE DRAFT/, 'spend', 'review', 'Check', 'low'),
];
const MERCHANT = [
  R(/PROPERTY TAX|COUNTY TREAS|TREASURER/, 'spend', 'house', 'Property tax'),
  R(/\bHOA\b|HOMEOWNERS ASSOC/, 'spend', 'house', 'HOA'),
  R(/OHIO EDISON|FIRSTENERGY|FIRST ENERGY|PENN POWER|DUKE ENERGY|\bAEP\b|PPL ELEC|ELECTRIC(?!IAN)|EDISON|\bPOWER CO|ENERGY HARBOR|IGS ENERGY/, 'spend', 'util', 'Electricity'),
  R(/DOMINION|ENBRIDGE|COLUMBIA GAS|NATIONAL FUEL|PEOPLES GAS|NATURAL GAS|GAS COMPANY|GAS UTIL/, 'spend', 'util', 'Gas'),
  R(/SEWER|SANITARY|WASTEWATER/, 'spend', 'util', 'Sewer'),
  R(/AQUA OHIO|AQUA PA|WATER DEPT|WATER UTIL|\bWATER\b|CITY OF .*UTIL/, 'spend', 'util', 'Water'),
  R(/REPUBLIC SERVICES|WASTE MANAGEMENT|WM\.COM|RUMPKE|REFUSE|TRASH|GARBAGE|SANITATION/, 'spend', 'util', 'Trash'),
  R(/COMCAST|XFINITY|SPECTRUM|CHARTER COMM|ARMSTRONG|FIOS|STARLINK|WINDSTREAM|FRONTIER COMM|INTERNET|BROADBAND|HUGHESNET|VIASAT/, 'spend', 'util', 'Internet'),
  R(/VERIZON|VZWRLSS|VZ WIRELESS|AT&T|ATT\*|AT T |T-MOBILE|TMOBILE|CRICKET|VISIBLE|MINT MOBILE/, 'spend', 'util', 'Phone'),
  R(/PROGRESSIVE|GEICO/, 'spend', 'ins', 'Auto'),
  R(/STATE FARM|ALLSTATE|NATIONWIDE|ERIE INS|ERIE INDEMN|USAA|LIBERTY MUTUAL|TRAVELERS|AMICA|SAFECO|GRANGE|WESTFIELD|CINCINNATI INS|HANOVER/, 'spend', 'ins', 'Policy type unknown'),
  R(/LIFE INS|METLIFE|PRUDENTIAL|NORTHWESTERN MUTUAL|NEW YORK LIFE|TRANSAMERICA|GLOBE LIFE|PRIMERICA/, 'spend', 'ins', 'Life'),
  R(/HOME ?OWNERS INS|HOMEOWNERS|HOME INS/, 'spend', 'ins', 'Home'),
  R(/AUTO INS|CAR INS/, 'spend', 'ins', 'Auto'),
  R(/INSURANCE|INS PREM|\bINS\b/, 'spend', 'ins', 'Policy type unknown'),
  R(/BMV|DMV|REGISTRATION|LICENSE PLATE|TITLE FEE|DEPUTY REG/, 'spend', 'veh', 'Registration'),
  R(/COLLISION|BODY SHOP|AUTO REPAIR|TRANSMISSION|AUTO BODY|TOWING/, 'spend', 'veh', 'Repairs'),
  R(/JIFFY LUBE|VALVOLINE|TAKE 5|AUTOZONE|ADVANCE AUTO|O'?REILLY|NAPA|PEP BOYS|FIRESTONE|GOODYEAR|DISCOUNT TIRE|\bTIRES?\b|MIDAS|MEINEKE|CAR WASH|OIL CHANGE|BUICK GMC|CHEVROLET|GMC SERVICE/, 'spend', 'veh', 'Maintenance'),
  R(/SHELL|EXXON|\bMOBIL\b|\bBP\b|BP#|SUNOCO|SPEEDWAY|MARATHON|SHEETZ|GETGO|GET GO|CIRCLE K|CITGO|VALERO|CHEVRON|WAWA|PILOT|LOVE'?S TRAVEL|FLYING J|CASEY'?S|KWIK|MURPHY|FUEL|GAS STATION|SUNOCO|ARCO|PHILLIPS 66|CONOCO|TA TRAVEL|UNITED DAIRY FARMERS|\bUDF\b/, 'spend', 'veh', 'Fuel'),
  R(/DOORDASH|DD \*|UBER ?EATS|UBER \*EATS|GRUBHUB|POSTMATES|SEAMLESS|EZCATER/, 'spend', 'eat', 'Takeout & delivery'),
  R(/STARBUCKS|DUNKIN|TIM HORTON|COFFEE|BIGGBY|DUTCH BROS|PEET'?S|CARIBOU|ESPRESSO/, 'spend', 'eat', 'Coffee'),
  R(/RESTAURANT|GRILL|PIZZA|DOMINO|PAPA JOHN|LITTLE CAESAR|MCDONALD|WENDY|BURGER|TACO|CHIPOTLE|SUBWAY|ARBY|CHICK-FIL|CHICKFIL|KFC|POPEYE|BUFFALO WILD|BW3|APPLEBEE|CHILI'?S|OLIVE GARDEN|TEXAS ROADHOUSE|OUTBACK|LONGHORN|RED LOBSTER|BOB EVANS|DENNY|IHOP|WAFFLE|PANERA|PANDA EXPRESS|FIVE GUYS|SONIC|DAIRY QUEEN|CULVER|CRACKER BARREL|STEAK|DINER|\bCAFE\b|TAVERN|\bPUB\b|BREW|WINGS|SUSHI|HIBACHI|THAI|MEXICAN|CANTINA|BBQ|BISTRO|EATERY|KITCHEN|TST\*|ZAXBY|WHITE CASTLE|SKYLINE|GOLD STAR|JERSEY MIKE|JIMMY JOHN|FIREHOUSE|QDOBA|RAISING CANE|WINGSTOP|RED ROBIN|DAVE & BUSTER|HOOTERS/, 'spend', 'eat', 'Restaurants'),
  R(/COSTCO|SAM'?S CLUB|SAMSCLUB|SAMS CLUB|BJ'?S WHOLESALE/, 'spend', 'groc', 'Warehouse club', 'low'),
  R(/KROGER|GIANT EAGLE|ALDI|SAVE A LOT|SAVE-A-LOT|MARC'?S|SPARKLE|PUBLIX|WEGMANS|TRADER JOE|WHOLE FOODS|SAFEWAY|MEIJER|FOOD LION|LIDL|GROCERY|SUPERMARKET|MARKET DISTRICT|HY-VEE|INSTACART|SHOP ?N ?SAVE|SHOPRITE|FOOD 4 LESS|FRESH THYME|SPROUTS|IGA\b|BUEHLER|DAVE'?S MARKET|HEINEN|ACME FRESH|WALMART GROCERY|WM GROCERY/, 'spend', 'groc', 'Groceries'),
  R(/AMAZON|AMZN|AMZ\*|PRIME VIDEO/, 'spend', 'shop', 'Amazon', 'low'),
  R(/WALMART|WAL-MART|WM SUPERCENTER|WAL MART/, 'spend', 'shop', 'Walmart', 'low'),
  R(/TARGET/, 'spend', 'shop', 'Target', 'low'),
  R(/NETFLIX|HULU|DISNEY ?PLUS|DISNEYPLUS|SPOTIFY|YOUTUBE|PARAMOUNT|PEACOCK|HBO|MAX\.COM|SIRIUSXM|SIRIUS|AUDIBLE|APPLE TV|SLING|FUBO/, 'spend', 'subs', 'Streaming'),
  R(/APPLE\.COM\/BILL|APPLE COM BILL|ITUNES|GOOGLE \*|GOOGLE STORAGE|ADOBE|MICROSOFT|MSFT|DROPBOX|ICLOUD|OPENAI|CHATGPT|ANTHROPIC|CLAUDE\.AI|PATREON/, 'spend', 'subs', 'Software & apps'),
  R(/PLANET FITNESS|GYM|FITNESS|YMCA|AMAZON PRIME|PRIME MEMBER|COSTCO MEMBER|SAMS MEMBER/, 'spend', 'subs', 'Memberships'),
  R(/PHARMACY|CVS|WALGREENS|RITE AID/, 'spend', 'med', 'Pharmacy'),
  R(/DENTAL|DENTIST|ORTHODONT/, 'spend', 'med', 'Dental'),
  R(/OPTOMETR|EYE CARE|VISION|LENSCRAFTER|WARBY/, 'spend', 'med', 'Vision'),
  R(/HOSPITAL|CLINIC|MEDICAL|PEDIATRIC|URGENT CARE|LABCORP|LAB CORP|QUEST DIAG|PHYSICIAN|HEALTH SYS|CLEVELAND CLINIC|MERCY HEALTH|STEWARD|PHYSICIANS/, 'spend', 'med', 'Doctor & hospital'),
  R(/DAYCARE|DAY CARE|CHILD ?CARE|KINDERCARE|PRESCHOOL/, 'spend', 'kids', 'Childcare'),
  R(/SCHOOL|TUITION|PTA|PTO\b|SCHOLASTIC|LUNCH ACCT|MYSCHOOLBUCKS|PAYSCHOOLS/, 'spend', 'kids', 'School'),
  R(/CINEMA|THEATER|THEATRE|\bAMC\b|REGAL|CINEMARK|TICKETMASTER|STUBHUB|BOWL|GOLF|MUSEUM|\bZOO\b|FANDANGO|CEDAR POINT|KALAHARI|GREAT WOLF/, 'spend', 'ent', 'Events & outings'),
  R(/STEAM|PLAYSTATION|XBOX|NINTENDO|GAMESTOP|HOBBY|MICHAELS|JOANN|BASS PRO|CABELA|GANDER/, 'spend', 'ent', 'Games & hobbies'),
  R(/AIRLINE|DELTA AIR|UNITED AIR|AMERICAN AIR|SOUTHWEST|SPIRIT AIR|FRONTIER AIR|HOTEL|MARRIOTT|HILTON|HAMPTON|HOLIDAY INN|AIRBNB|VRBO|EXPEDIA|BOOKING\.COM/, 'spend', 'ent', 'Travel'),
  R(/CHURCH|PARISH|DIOCESE|TITHE|DONAT|CHARITY|UNITED WAY|GOFUNDME|SALVATION ARMY|RED CROSS/, 'spend', 'gift', 'Church & charity'),
  R(/GIFT|FLORIST|FLOWERS|HALLMARK|EDIBLE ARRANGEMENT/, 'spend', 'gift', 'Gifts'),
  R(/LAWN|LANDSCAP|PLUMB|HEATING|COOLING|HVAC|ELECTRICIAN|ROOFING|PEST|TERMINIX|ORKIN|CLEANING|MAID|HANDYMAN|SNOW|CHIMNEY|SEPTIC|GARAGE DOOR|APPLIANCE REPAIR/, 'spend', 'hsvc', 'Services'),
  R(/HOME DEPOT|LOWE'?S|MENARDS|ACE HARDWARE|TRUE VALUE|HARBOR FREIGHT|TRACTOR SUPPLY|SHERWIN|84 LUMBER|DO IT BEST/, 'spend', 'hsvc', 'Maintenance', 'low'),
  R(/BEST BUY|APPLE STORE|APPLE\.COM(?!\/BILL)|MICRO CENTER/, 'spend', 'shop', 'Electronics'),
  R(/KOHL|TJ ?MAXX|T\.J\. MAXX|MARSHALLS|OLD NAVY|\bGAP\b|NIKE|ROSS STORES|BURLINGTON|AMERICAN EAGLE|DICK'?S SPORTING|FOOT LOCKER|JCPENNEY|MACY|CARTER'?S|SHOE|CLOTHING|BOOT BARN|CARHARTT/, 'spend', 'shop', 'Clothing'),
  R(/BED BATH|HOMEGOODS|HOME GOODS|WAYFAIR|IKEA|AT HOME|KIRKLAND'?S|PIER 1/, 'spend', 'shop', 'Home goods'),
  R(/EBAY|ETSY|TEMU|SHEIN|WISH\.COM|ALIEXPRESS|SHOP PAY|SHOPIFY/, 'spend', 'shop', 'Online other'),
  R(/DOLLAR GENERAL|DOLLAR TREE|FAMILY DOLLAR|FIVE BELOW|BIG LOTS|OLLIE|MEIJER GM|DOLLAR/, 'spend', 'shop', 'General merchandise', 'low'),
  R(/BARBER|SALON|SPA\b|GREAT CLIPS|SUPERCUTS|SPORT CLIPS|NAIL/, 'spend', 'pers', 'Personal care'),
  R(/PETSMART|PETCO|CHEWY|VETERIN|ANIMAL HOSP|PET SUPPL|\bVET\b/, 'spend', 'pers', 'Pets'),
  R(/IRS|TREAS TAX|TAX PAYMENT|DEPT OF TAX|OHIO TAX|STATE TAX|TURBOTAX|H&R BLOCK/, 'spend', 'pers', 'Taxes'),
];
const BANK_IN = [
  R(/COMMISSION|COMM PAY|\bCOMM\b|INCENTIVE/, 'income', 'income', 'Commission'),
  R(/BONUS/, 'income', 'income', 'Bonus'),
  R(/PAYROLL|DIRECT DEP|DIR DEP|DIRECT DEPOSIT|SALARY|PAYCHEX|\bADP\b|GUSTO|WAGES|PAYCHECK|PR PAYMENT/, 'income', 'income', 'Payroll'),
  R(/INTEREST (PAID|EARNED|CREDIT|PAYMENT)|DIVIDEND|INT EARNED|\bDIV\b|INTEREST$/, 'income', 'income', 'Interest earned'),
  R(/REIMB|EXPENSE REPORT|CONCUR|EXPENSIFY/, 'reimb', null, null),
  R(/TAX REF|IRS TREAS|STATE REFUND|REFUND|RETURN|REVERSAL/, 'refund', 'shop', 'Online other', 'low'),
  R(/VENMO|ZELLE|PAYPAL|APPLE CASH|CASH APP|SQUARE CASH/, 'deposit', null, null, 'low'),
  R(/TRANSFER|XFER|FROM SAVINGS|FROM CHECKING|FROM SHARE|SHARE TRANSFER|TFR /, 'xfer', null, null),
  R(/MOBILE DEP|REMOTE DEP|DEPOSIT|ATM DEP|BRANCH DEP/, 'deposit', null, null, 'low'),
];
const CARD_IN = [
  R(/PAYMENT|THANK YOU|AUTOPAY|AUTOMATIC PAY|AUTO PAY|ONLINE PMT|PMT RECEIVED|EPAYMENT/, 'cardpay', null, null),
  R(/INTEREST|FINANCE CHARGE/, 'spend', 'fees', 'Card interest'),
];
const CARD_OUT = [
  R(/INTEREST CHARGE|PURCHASE INTEREST|INTEREST CHARGED|FINANCE CHARGE|INTEREST ON|CASH ADVANCE INT|\bINTEREST\b/, 'spend', 'fees', 'Card interest'),
  R(/LATE FEE|LATE PAYMENT FEE/, 'spend', 'fees', 'Late fee'),
  R(/ANNUAL FEE|FOREIGN TRANSACTION|CASH ADVANCE FEE|BALANCE TRANSFER FEE|\bFEE\b/, 'spend', 'fees', 'Other fees'),
  R(/VENMO/, 'spend', 'review', 'Venmo', 'low'),
  R(/APPLE CASH|APL\*CASH/, 'spend', 'review', 'Apple Cash', 'low'),
  R(/PAYPAL/, 'spend', 'review', 'PayPal', 'low'),
  R(/CASH ADVANCE/, 'spend', 'review', 'Cash withdrawal', 'low'),
];
const LOAN_ALL = [
  R(/INTEREST/, 'loanside', 'fees', 'Loan interest'),
  R(/.*/, 'loanside', null, null),
];

function catNec(cat) { return CAT[cat] ? CAT[cat].nec : 'unknown'; }

function builtin(desc, acctType, amt) {
  const D = normDesc(desc);
  const pick = list => { for (const r of list) if (r.re.test(D)) return r; return null; };
  let r = null;
  if (acctType === 'loan') r = pick(LOAN_ALL);
  else if (isCard(acctType)) r = amt > 0 ? (pick(CARD_IN) || null) : (pick(CARD_OUT) || pick(MERCHANT));
  else r = amt > 0 ? pick(BANK_IN) : (pick(BANK_OUT) || pick(MERCHANT));
  if (r) {
    const out = { kind: r.kind, cat: r.cat, sub: r.sub, conf: r.conf, why: 'built-in' };
    if (r.farmers) { if (Math.abs(amt) < 100000 || !/MORTG|MTG|LOAN|LN |HOME|ESCROW|PMT|PAYMENT/.test(D)) { out.sub = 'Farmers charge (check)'; out.conf = 'low'; out.why = 'Farmers National Bank charge that does not look like a mortgage payment'; } }
    if (r.kind === 'income') { out.cat = 'income'; }
    return out;
  }
  // refunds on cards: credit that is not a payment → refund, try merchant category
  if (isCard(acctType) && amt > 0) { const m = pick(MERCHANT); return { kind: 'refund', cat: m ? m.cat : 'shop', sub: m ? m.sub : 'Online other', conf: m ? 'high' : 'low', why: 'credit on card' }; }
  if (isBank(acctType) && amt > 0) return { kind: 'deposit', cat: null, sub: null, conf: 'low', why: 'unrecognized deposit' };
  return { kind: 'spend', cat: 'review', sub: 'Unclear', conf: 'low', why: 'unrecognized' };
}

/* A user rule: {id, contains, account?, min?, max?, set:{kind?, cat, sub, nec}} — amounts in cents, absolute. */
function ruleMatches(rule, t) {
  if (rule.disabled) return false;
  if (rule.contains && !normDesc(t.desc).includes(normDesc(rule.contains))) return false;
  if (rule.account && rule.account !== t.a) return false;
  const a = Math.abs(t.amt);
  if (rule.min != null && a < rule.min) return false;
  if (rule.max != null && a > rule.max) return false;
  if (rule.dir === 'out' && t.amt > 0) return false;
  if (rule.dir === 'in' && t.amt < 0) return false;
  return true;
}

/* Enrich every transaction: classification, corrections, splits, matching. */
function resolve(state) {
  const accts = Object.fromEntries((state.accounts || []).map(a => [a.id, a]));
  const rules = state.rules || []; const corr = state.corr || {};
  const list = [];
  for (const t0 of state.txns) {
    const acct = accts[t0.a]; if (!acct) continue;
    const t = Object.assign({}, t0, { at: acct.type });
    const c = corr[t.id] || {};
    let base = builtin(t.desc, acct.type, t.amt); let src = 'auto';
    const rule = rules.find(r => ruleMatches(r, t));
    if (rule) { base = Object.assign({}, base, { kind: rule.set.kind || 'spend', cat: rule.set.cat, sub: rule.set.sub, conf: 'high', why: 'rule' }); if (base.kind === 'income') base.cat = 'income'; src = 'rule'; t.rule = rule.id; }
    if (c.kind || c.cat) { base = Object.assign({}, base, { kind: c.kind || base.kind, cat: c.cat !== undefined ? c.cat : base.cat, sub: c.sub !== undefined ? c.sub : base.sub, conf: 'high', why: 'you' }); src = 'you'; }
    if (base.kind === 'income' && !base.cat) base.cat = 'income';
    t.kind = base.kind; t.cat = base.cat; t.sub = base.sub; t.conf = base.conf; t.why = base.why; t.src = src;
    t.nec = c.nec || (rule && rule.set.nec) || (t.kind === 'spend' || t.kind === 'refund' ? catNec(t.cat) : null);
    t.reviewed = !!c.reviewed; t.note = c.note || '';
    t.excluded = !!c.dup;
    t.flags = (t0.flag || []).filter(f => !(c.notDup && (f === 'identical' || f.startsWith('near:'))));
    if (Array.isArray(c.split) && c.split.length) {
      t.parts = c.split.map(p => ({ amt: p.amt, cat: p.cat, sub: p.sub, nec: p.nec || catNec(p.cat), kind: p.kind || t.kind }));
      const sum = t.parts.reduce((s, p) => s + p.amt, 0);
      if (sum !== t.amt) t.parts.push({ amt: t.amt - sum, cat: t.cat, sub: t.sub, nec: t.nec, kind: t.kind, remainder: true });
    } else t.parts = [{ amt: t.amt, cat: t.cat, sub: t.sub, nec: t.nec, kind: t.kind }];
    t.manualMatch = c.match || null;
    list.push(t);
  }
  matchAll(list);
  commissionHints(list);
  return list;
}

function matchAll(list) {
  const byId = new Map(list.map(t => [t.id, t]));
  for (const t of list) t.match = null;
  for (const t of list) if (t.manualMatch && byId.has(t.manualMatch)) { const o = byId.get(t.manualMatch); t.match = o.id; o.match = t.id; }
  const live = list.filter(t => !t.excluded && !t.match);
  const pair = (A, B, lo, hi) => {
    const used = new Set();
    A.sort((x, y) => x.d < y.d ? -1 : 1);
    for (const a of A) {
      let best = null, bd = 1e9;
      for (const b of B) {
        if (used.has(b.id) || b.match || b.a === a.a || Math.abs(b.amt) !== Math.abs(a.amt)) continue;
        const dd = diffDays(a.d, b.d); if (dd < lo || dd > hi) continue;
        if (Math.abs(dd) < bd) { bd = Math.abs(dd); best = b; }
      }
      if (best) { used.add(best.id); a.match = best.id; best.match = a.id; }
    }
  };
  // card payments: bank side (out) ↔ card side (in)
  pair(live.filter(t => isBank(t.at) && t.kind === 'cardpay' && t.amt < 0), live.filter(t => isCard(t.at) && t.kind === 'cardpay' && t.amt > 0), -3, 10);
  // transfers between bank accounts
  pair(live.filter(t => isBank(t.at) && t.kind === 'xfer' && t.amt < 0 && !t.match), live.filter(t => isBank(t.at) && t.kind === 'xfer' && t.amt > 0), -4, 4);
  // loan / mortgage payments: bank side ↔ loan account credit
  pair(live.filter(t => isBank(t.at) && t.kind === 'spend' && (t.cat === 'veh' || t.cat === 'house') && t.amt < 0 && !t.match), live.filter(t => t.at === 'loan' && t.amt > 0), -3, 10);
}

/* Payroll deposits much larger than the usual paycheck may include commission. */
function commissionHints(list) {
  const pay = list.filter(t => t.kind === 'income' && t.sub === 'Payroll' && t.src === 'auto');
  if (pay.length < 3) return;
  const amts = pay.map(t => t.amt).sort((a, b) => a - b); const med = amts[Math.floor(amts.length / 2)];
  for (const t of pay) if (t.amt > med * 1.4) { t.hint = 'Larger than your usual paycheck (' + money(med) + '). Part of it may be commission.'; t.conf = 'low'; }
}

// ---------- views ----------
const inRange = (t, from, to) => t.d >= from && t.d <= to;

/* Cash view for a set of bank accounts. Every included transaction lands in exactly one line. */
function cashBridge(list, acctIds, from, to) {
  const S = new Set(acctIds);
  const rows = list.filter(t => S.has(t.a) && isBank(t.at) && !t.excluded && inRange(t, from, to));
  const byId = new Map(list.map(t => [t.id, t]));
  const lines = {}; const add = (key, label, side, t, amt) => { const l = lines[key] = lines[key] || { key, label, side, total: 0, txns: [] }; l.total += amt; l.txns.push(t); };
  for (const t of rows) {
    for (const p of t.parts) {
      const k = p.kind;
      if (k === 'income') {
        const s = t.parts.length > 1 ? (p.sub || 'Other income') : t.sub;
        if (s === 'Payroll') add('pay', 'Paychecks', 'in', t, p.amt);
        else if (s === 'Commission' || s === 'Bonus') add('comm', 'Commissions & bonuses', 'in', t, p.amt);
        else if (s === 'Interest earned') add('intin', 'Interest earned', 'in', t, p.amt);
        else add('othinc', 'Other income', 'in', t, p.amt);
      } else if (k === 'refund' || k === 'reimb') add('refund', 'Refunds & reimbursements', 'in', t, p.amt);
      else if (k === 'deposit') add('dep', 'Other deposits (not yet identified)', 'in', t, p.amt);
      else if (k === 'xfer') {
        const o = t.match && byId.get(t.match);
        if (o && S.has(o.a)) add('internal', 'Moved between these accounts', 'net', t, p.amt);
        else if (p.amt > 0) add('xin', 'Transfers in from other accounts', 'in', t, p.amt);
        else add('xout', 'Transfers out to other accounts', 'out', t, p.amt);
      } else if (k === 'cardpay') add('cardpay', 'Credit card payments', 'out', t, p.amt);
      else if (k === 'spend') {
        if (p.cat === 'fees') add('fees', 'Interest, overdraft & fees', 'out', t, p.amt);
        else if (p.cat === 'review') add('unclear', 'Cash, Venmo, checks & unclear', 'out', t, p.amt);
        else add('cat:' + p.cat, (CAT[p.cat] || { label: 'Other' }).label, 'out', t, p.amt);
      } else add('other', 'Other', p.amt >= 0 ? 'in' : 'out', t, p.amt);
    }
  }
  const total = rows.reduce((s, t) => s + t.amt, 0);
  const arr = Object.values(lines);
  const sumLines = arr.reduce((s, l) => s + l.total, 0);
  const order = ['pay', 'comm', 'intin', 'othinc', 'refund', 'dep', 'xin', 'internal'];
  arr.sort((a, b) => {
    const ia = order.indexOf(a.key), ib = order.indexOf(b.key);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    const ca = a.key.startsWith('cat:') ? CAT[a.key.slice(4)].order : a.key === 'fees' ? 50 : a.key === 'unclear' ? 51 : a.key === 'cardpay' ? 40 : a.key === 'xout' ? 45 : 60;
    const cb = b.key.startsWith('cat:') ? CAT[b.key.slice(4)].order : b.key === 'fees' ? 50 : b.key === 'unclear' ? 51 : b.key === 'cardpay' ? 40 : b.key === 'xout' ? 45 : 60;
    return ca - cb;
  });
  return { total, lines: arr, count: rows.length, moneyIn: rows.filter(t => t.amt > 0).reduce((s, t) => s + t.amt, 0), moneyOut: rows.filter(t => t.amt < 0).reduce((s, t) => s + t.amt, 0), reconciles: sumLines === total, diff: total - sumLines };
}

/* Card view: debt change = net charges − payments. Positive debtChange = debt grew. */
function cardBridge(list, cardIds, from, to) {
  const S = new Set(cardIds);
  const rows = list.filter(t => S.has(t.a) && isCard(t.at) && !t.excluded && inRange(t, from, to));
  const L = { purchases: { label: 'Purchases', total: 0, txns: [] }, refunds: { label: 'Refunds & credits', total: 0, txns: [] }, interest: { label: 'Interest charged', total: 0, txns: [] }, fees: { label: 'Fees', total: 0, txns: [] }, payments: { label: 'Payments', total: 0, txns: [] }, other: { label: 'Other card activity', total: 0, txns: [] } };
  for (const t of rows) for (const p of t.parts) {
    let k;
    if (p.kind === 'cardpay') k = 'payments';
    else if (p.cat === 'fees') k = p.sub === 'Card interest' ? 'interest' : 'fees';
    else if (p.kind === 'refund' || (p.kind === 'spend' && p.amt > 0)) k = 'refunds';
    else if (p.kind === 'spend') k = 'purchases';
    else k = 'other';
    L[k].total += -p.amt; if (!L[k].txns.includes(t)) L[k].txns.push(t);
  }
  // L.*.total now in "debt up" sign: purchases positive, refunds negative, payments negative
  const netCharges = L.purchases.total + L.refunds.total + L.interest.total + L.fees.total + L.other.total;
  const payments = -L.payments.total;
  const debtChange = -rows.reduce((s, t) => s + t.amt, 0);
  return { netCharges, payments, debtChange, lines: L, count: rows.length, reconciles: netCharges - payments === debtChange };
}

/* Household spending: purchases counted once whatever the payment method. */
function spending(list, acctIds, from, to) {
  const S = new Set(acctIds);
  const rows = list.filter(t => S.has(t.a) && t.at !== 'loan' && !t.excluded && inRange(t, from, to));
  const cats = {}; const nec = { necessary: 0, discretionary: 0, mixed: 0, unknown: 0 }; let total = 0;
  for (const t of rows) for (const p of t.parts) {
    if (p.kind !== 'spend' && p.kind !== 'refund') continue;
    const amt = -p.amt; // spending positive
    const c = cats[p.cat] = cats[p.cat] || { id: p.cat, label: (CAT[p.cat] || { label: p.cat }).label, order: (CAT[p.cat] || { order: 99 }).order, total: 0, subs: {}, txns: [] };
    c.total += amt; total += amt; nec[p.nec || 'unknown'] += amt;
    const sk = p.sub || 'Other'; c.subs[sk] = (c.subs[sk] || 0) + amt;
    if (!c.txns.includes(t)) c.txns.push(t);
  }
  const byCat = Object.values(cats).sort((a, b) => a.order - b.order);
  return { total, byCat, nec, count: rows.length };
}

function latestDate(list, acctIds) { const S = acctIds ? new Set(acctIds) : null; let m = null; for (const t of list) if ((!S || S.has(t.a)) && !t.excluded && (!m || t.d > m)) m = t.d; return m; }
function earliestDate(list, acctIds) { const S = acctIds ? new Set(acctIds) : null; let m = null; for (const t of list) if ((!S || S.has(t.a)) && !t.excluded && (!m || t.d < m)) m = t.d; return m; }

/* Twelve months of a year with coverage. */
function yearMonths(list, cov, acctIds, year) {
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const ym = year + '-' + pad(m); const from = monthStart(ym), to = monthEnd(ym);
    const c = coverageStatus(cov, acctIds, from, to);
    const sp = spending(list, acctIds, from, to);
    out.push({ ym, from, to, coverage: c.status, detail: c.detail, spend: sp.total, count: sp.count });
  }
  return out;
}

/* Same-date year-to-date comparison. */
function ytdCompare(list, cov, acctIds, year, endDate) {
  const end = endDate || latestDate(list.filter(t => t.d.startsWith(String(year))), acctIds);
  if (!end) return null;
  const cur = { from: year + '-01-01', to: end };
  const prev = { from: (year - 1) + '-01-01', to: sameDayLastYear(end) };
  const a = spending(list, acctIds, cur.from, cur.to), b = spending(list, acctIds, prev.from, prev.to);
  const ca = coverageStatus(cov, acctIds, cur.from, cur.to), cb = coverageStatus(cov, acctIds, prev.from, prev.to);
  const fullPrev = { from: (year - 1) + '-01-01', to: (year - 1) + '-12-31' };
  const fp = spending(list, acctIds, fullPrev.from, fullPrev.to); const cfp = coverageStatus(cov, acctIds, fullPrev.from, fullPrev.to);
  const cats = {};
  for (const c of a.byCat) cats[c.id] = { id: c.id, label: c.label, order: c.order, cur: c.total, prev: 0 };
  for (const c of b.byCat) { cats[c.id] = cats[c.id] || { id: c.id, label: c.label, order: c.order, cur: 0, prev: 0 }; cats[c.id].prev = c.total; }
  return { cur, prev, curSpend: a, prevSpend: b, curCov: ca, prevCov: cb, fullPrev, fullPrevSpend: fp, fullPrevCov: cfp, cats: Object.values(cats).sort((x, y) => x.order - y.order) };
}

/* Like-for-like: for each account, only the days it has data in BOTH years. */
function likeForLike(list, cov, ids, cur) {
  const covered = (id, d) => (cov[id] || []).some(iv => iv.from <= d && d <= iv.to);
  let a = 0, b = 0; const used = [];
  for (const id of ids) {
    const ranges = []; let start = null, last = null;
    for (let d = cur.from; d <= cur.to; d = addDays(d, 1)) {
      const ok = covered(id, d) && covered(id, sameDayLastYear(d));
      if (ok) { if (!start) start = d; last = d; } else if (start) { ranges.push({ from: start, to: last }); start = null; }
    }
    if (start) ranges.push({ from: start, to: last });
    for (const r of ranges) { a += spending(list, [id], r.from, r.to).total; b += spending(list, [id], sameDayLastYear(r.from), sameDayLastYear(r.to)).total; }
    if (ranges.length) used.push({ a: id, ranges });
  }
  if (!used.length) return null;
  return { cur: a, prev: b, used };
}

// ---------- review ----------
function reviewQueue(list, accounts, cov) {
  const byId = new Map(list.map(t => [t.id, t]));
  const items = [];
  const cardIds = accounts.filter(a => isCard(a.type)).map(a => a.id);
  const bankIds = accounts.filter(a => isBank(a.type)).map(a => a.id);
  for (const t of list) {
    if (t.excluded || t.reviewed) continue;
    const reasons = [];
    if (t.flags.some(f => f === 'identical' || f.startsWith('near:'))) {
      const near = t.flags.find(f => f.startsWith('near:'));
      reasons.push({ code: 'dup', text: near ? 'Possible duplicate of ' + describe(byId.get(near.slice(5))) : 'Same date, amount and description as another transaction. Two identical purchases, or a duplicate?' });
    }
    if (t.kind === 'deposit') reasons.push({ code: 'deposit', text: 'Deposit not identified yet' });
    else if (t.cat === 'review') reasons.push({ code: 'unclear', text: t.sub === 'Unclear' ? 'Not recognized' : t.sub + ' does not say what it was for' });
    else if (t.conf === 'low') reasons.push({ code: 'low', text: t.hint || (t.sub === 'Farmers charge (check)' ? 'Farmers National Bank charge that does not look like the mortgage' : t.sub === 'Vehicle loan (which truck?)' ? 'Vehicle loan payment — Sierra or Yukon?' : (t.sub || 'This merchant') + ' alone does not say what was bought') });
    if (t.kind === 'cardpay' && !t.match && isBank(t.at)) {
      const covered = cardIds.some(id => !gaps(cov[id], t.d, addDays(t.d, 7)).length);
      if (covered) reasons.push({ code: 'unmatched', text: 'No matching payment found on your imported cards' });
    }
    if (t.kind === 'xfer' && !t.match && isBank(t.at)) {
      const covered = bankIds.filter(id => id !== t.a).some(id => !gaps(cov[id], addDays(t.d, -4), addDays(t.d, 4)).length);
      if (covered) reasons.push({ code: 'unmatched-x', text: 'Transfer with no matching side in your other imported accounts' });
    }
    if (!reasons.length) continue;
    const pri = (reasons.some(r => r.code === 'dup') ? 3 : reasons.some(r => r.code === 'unmatched') ? 2 : 1);
    items.push({ t, reasons, pri, impact: Math.abs(t.amt) });
  }
  items.sort((a, b) => b.pri - a.pri || b.impact - a.impact);
  return items;
}
function describe(t) { return t ? fmtDateShort(t.d) + ' ' + t.desc.slice(0, 40) + ' ' + money(t.amt) : 'another transaction'; }

// ---------- forecast ----------
/* events: [{id,date,label,amt(signed cents),paid,confirmed}]. Paid events are excluded. */
function forecast(startCash, asOf, events, horizon) {
  const evs = events.filter(e => !e.paid && (!horizon || e.date <= horizon)).map(e => Object.assign({}, e, { overdue: e.date < asOf, on: e.date < asOf ? asOf : e.date }));
  evs.sort((a, b) => a.on < b.on ? -1 : a.on > b.on ? 1 : a.amt - b.amt); // same day: bills first (conservative)
  let bal = startCash; let low = { bal: startCash, date: asOf }; let firstNeg = startCash < 0 ? asOf : null;
  const rows = evs.map(e => { bal += e.amt; if (bal < low.bal) low = { bal, date: e.on }; if (bal < 0 && !firstNeg) firstNeg = e.on; return Object.assign({ balance: bal }, e); });
  const unconfirmed = evs.filter(e => !e.confirmed);
  let fix = null;
  if (low.bal < 0) {
    fix = { shortBy: -low.bal, byDate: firstNeg, moves: [] };
    const deposits = evs.filter(e => e.amt > 0).map(e => e.on);
    for (const b of evs.filter(e => e.amt < 0 && e.on <= firstNeg)) {
      const nextDep = deposits.find(d => d > b.on); if (!nextDep) continue;
      const to = addDays(nextDep, 1);
      const moved = events.map(e => e.id === b.id ? Object.assign({}, e, { date: to }) : e);
      const r = forecast(startCash, asOf, moved, horizon);
      if (r.low.bal >= 0) fix.moves.push({ id: b.id, label: b.label, to, amt: b.amt });
    }
  }
  return { rows, end: bal, low, firstNeg, unconfirmed, fix };
}

/* Recurring outflows and paychecks from bill-pay accounts → suggested future events. */
function detectRecurring(list, acctIds, asOf, untilDate) {
  const S = new Set(acctIds); const since = addDays(asOf, -100);
  const rows = list.filter(t => S.has(t.a) && !t.excluded && t.d >= since && t.d <= asOf && (t.kind === 'spend' || t.kind === 'cardpay' || t.kind === 'income'));
  const groups = {};
  for (const t of rows) { const k = (t.kind === 'income' ? 'IN:' : 'OUT:') + merchantKey(t.desc); (groups[k] = groups[k] || []).push(t); }
  const out = [];
  for (const k in groups) {
    const g = groups[k].sort((a, b) => a.d < b.d ? -1 : 1); if (g.length < 2) continue;
    const gapsD = []; for (let i = 1; i < g.length; i++) gapsD.push(diffDays(g[i - 1].d, g[i].d));
    const avgGap = gapsD.reduce((s, x) => s + x, 0) / gapsD.length;
    const amts = g.map(t => t.amt); const avg = Math.round(amts.reduce((s, x) => s + x, 0) / amts.length);
    const spread = Math.max(...amts.map(a => Math.abs(a - avg))) / Math.max(1, Math.abs(avg));
    let period = null;
    if (avgGap >= 12 && avgGap <= 16) period = 14; else if (avgGap >= 26 && avgGap <= 35) period = 'month'; else if (avgGap >= 6 && avgGap <= 8) period = 7; else if (avgGap >= 14 && avgGap <= 17) period = 15;
    if (!period) continue;
    const last = g[g.length - 1];
    let next = period === 'month' ? (() => { const ym = addMonths(ymOf(last.d), 1); return ym + '-' + pad(Math.min(+last.d.slice(8), daysInMonth(ym))); })() : addDays(last.d, period);
    while (next <= asOf) next = period === 'month' ? (() => { const ym = addMonths(ymOf(next), 1); return ym + '-' + pad(Math.min(+last.d.slice(8), daysInMonth(ym))); })() : addDays(next, period);
    if (untilDate && next > untilDate) continue;
    out.push({ key: k, period, label: last.desc.slice(0, 40), amt: avg, date: next, basis: g.length + ' times since ' + fmtDateShort(g[0].d) + (spread > 0.1 ? ', amount varies' : ''), kind: last.kind, varies: spread > 0.1 });
  }
  return out.sort((a, b) => a.date < b.date ? -1 : 1);
}

// ---------- annual plan ----------
function paychecksInMonth(pay, ym) {
  if (!pay || !pay.amount || !pay.first) return 0;
  const from = monthStart(ym), to = monthEnd(ym);
  if (pay.freq === 'monthly') return 1;
  if (pay.freq === 'semimonthly') return 2;
  const step = pay.freq === 'weekly' ? 7 : 14;
  let d = pay.first, n = 0;
  if (d > to) return 0;
  const k = Math.max(0, Math.floor(diffDays(d, from) / step) - 1); d = addDays(d, k * step);
  for (; d <= to; d = addDays(d, step)) if (d >= from) n++;
  return n;
}
function planTotals(P, year) {
  const months = []; const tot = { income: 0, pay: 0, commission: 0, bonus: 0, other: 0, spend: 0, oneTime: 0, extraDebt: 0, out: 0, net: 0 };
  for (let i = 0; i < 12; i++) {
    const ym = year + '-' + pad(i + 1); const m = (P.months && P.months[i]) || {};
    const n = paychecksInMonth(P.pay, ym); const pay = n * ((P.pay && P.pay.amount) || 0);
    const commission = m.commission || 0, bonus = m.bonus || 0, other = m.otherIncome || 0;
    const cats = Object.assign({}, P.cats || {}, m.cats || {});
    const spend = Object.values(cats).reduce((s, x) => s + (x || 0), 0);
    const oneTime = m.oneTime || 0, extraDebt = m.extraDebt || 0;
    const income = pay + commission + bonus + other, out = spend + oneTime + extraDebt, net = income - out;
    months.push({ ym, paychecks: n, pay, commission, bonus, other, income, spend, oneTime, extraDebt, out, net, cats });
    tot.income += income; tot.pay += pay; tot.commission += commission; tot.bonus += bonus; tot.other += other; tot.spend += spend; tot.oneTime += oneTime; tot.extraDebt += extraDebt; tot.out += out; tot.net += net;
  }
  return { months, tot };
}
/* Average monthly spending per category over full months with full coverage. */
function histAverages(list, cov, acctIds, endYM, maxMonths) {
  const months = [];
  for (let i = 0; i < 24 && months.length < (maxMonths || 12); i++) {
    const ym = addMonths(endYM, -i);
    if (coverageStatus(cov, acctIds, monthStart(ym), monthEnd(ym)).status === 'full') months.push(ym); else if (months.length) break;
  }
  if (!months.length) return null;
  months.sort();
  const cats = {}; let comm = 0, pay = 0, payCount = 0;
  for (const ym of months) {
    const s = spending(list, acctIds, monthStart(ym), monthEnd(ym));
    for (const c of s.byCat) cats[c.id] = (cats[c.id] || 0) + c.total;
    for (const t of list) if (acctIds.includes(t.a) && !t.excluded && ymOf(t.d) === ym && t.kind === 'income') { if (t.sub === 'Payroll') { pay += t.amt; payCount++; } else if (t.sub === 'Commission' || t.sub === 'Bonus') comm += t.amt; }
  }
  for (const k in cats) cats[k] = Math.round(cats[k] / months.length);
  return { from: months[0], to: months[months.length - 1], n: months.length, cats, commission: Math.round(comm / months.length), paycheck: payCount ? Math.round(pay / payCount) : 0 };
}

// ---------- budgets ----------
/* budgets: {versions:[{from:'YYYY-MM', amounts:{cat:cents}}], once:{'YYYY-MM':{cat:cents}}} */
function budgetFor(budgets, cat, ym) {
  if (!budgets) return null;
  if (budgets.once && budgets.once[ym] && budgets.once[ym][cat] != null) return budgets.once[ym][cat];
  let v = null;
  for (const ver of (budgets.versions || []).slice().sort((a, b) => a.from < b.from ? -1 : 1)) if (ver.from <= ym && ver.amounts[cat] != null) v = ver.amounts[cat];
  return v;
}
function setBudget(budgets, cat, ym, cents, scope) {
  const b = JSON.parse(JSON.stringify(budgets || { versions: [], once: {} }));
  b.versions = b.versions || []; b.once = b.once || {};
  if (scope === 'once') { b.once[ym] = b.once[ym] || {}; if (cents == null) delete b.once[ym][cat]; else b.once[ym][cat] = cents; }
  else {
    let ver = b.versions.find(v => v.from === ym);
    if (!ver) { const prev = b.versions.filter(v => v.from < ym).sort((x, y) => x.from < y.from ? -1 : 1).pop(); ver = { from: ym, amounts: {} }; b.versions.push(ver); }
    if (cents == null) delete ver.amounts[cat]; else ver.amounts[cat] = cents;
    // future versions keep their own explicit values; months between inherit this one
    for (const k in b.once) if (k >= ym && b.once[k][cat] != null && scope === 'future-all') delete b.once[k][cat];
  }
  return b;
}

const E = {
  CATS, CAT, KINDS, INCOME_SUBS, NEC, isBank, isCard,
  pad, addDays, diffDays, ymOf, daysInMonth, monthStart, monthEnd, addMonths, todayLocal, sameDayLastYear, MONTHS, MONTHS_LONG, fmtDate, fmtDateShort, fmtYM, fmtRange, money,
  parseCSV, parseDate, parseAmount, guessMapping, findHeader, readRows, suggestSign, planImport, hashStr, normDesc, merchantKey, ruleKey,
  mergeIntervals, coverageByAccount, gaps, gapDays, coverageStatus,
  builtin, ruleMatches, resolve, matchAll, cashBridge, cardBridge, spending, latestDate, earliestDate, yearMonths, ytdCompare, likeForLike, reviewQueue,
  forecast, detectRecurring, paychecksInMonth, planTotals, histAverages, budgetFor, setBudget, describe,
};
if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.Engine = E;
})(typeof self !== 'undefined' ? self : this);
