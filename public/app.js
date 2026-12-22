import {
  POOL, poolSummary, memberBalances, reconciliation, receivedUsed, calculatedReceived,
  splitAmong, perHead, spendByCategory, SORTS, sortRecords, withinDates,
} from './calc.js';
import { SEED } from './seed.js';

const LS_DATA = 'trip-tracker:data';
const LS_PIN = 'trip-tracker:pin';
const POLL_MS = 30_000;

const state = { data: null, version: 0, mode: 'local', pinRequired: false, tab: 'summary', filter: {} };

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n, cur = '') => `${nf.format(Math.abs(n) < 0.005 ? 0 : n)}${cur ? ` ${cur}` : ''}`;
const signed = (n, cur) => {
  const cls = n > 0.005 ? 'pos' : n < -0.005 ? 'neg' : 'muted';
  return `<span class="${cls}">${n > 0.005 ? '+' : ''}${esc(money(n, cur))}</span>`;
};
const codes = (d) => d.currencies.map((c) => c.code);
const pad = (n) => String(n).padStart(2, '0');
// Local date and time; toISOString() is UTC and gives yesterday's date in the early morning in Sri Lanka.
const today = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`; };
const nowTime = () => { const n = new Date(); return `${pad(n.getHours())}:${pad(n.getMinutes())}`; };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`);
const fmtDate = (s) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
const fmtWhen = (r) => [fmtDate(r.date), r.date && r.time
  ? new Date(`${r.date}T${r.time}`).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''].filter(Boolean).join(' ');

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2800);
}

// Currencies that have any activity; falls back to all so empty trips still render.
function activeCurrencies(d) {
  const used = new Set([
    ...d.contributions.map((r) => r.currency), ...d.expenses.map((r) => r.currency),
    ...d.payouts.map((r) => r.currency), ...d.exchanges.flatMap((r) => [r.from, r.to]),
  ]);
  const list = codes(d).filter((c) => used.has(c));
  return list.length ? list : codes(d);
}

// ---------- storage / sync ----------
async function load() {
  try {
    const r = await fetch('/api/data', { cache: 'no-store' });
    if (r.status === 503) throw new Error('local');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const doc = await r.json();
    state.mode = 'shared';
    state.pinRequired = doc.pinRequired;
    state.version = doc.version;
    state.data = doc.data || structuredClone(SEED);
  } catch (err) {
    if (err.message !== 'local') console.warn('Shared storage unavailable, using this device only', err);
    state.mode = 'local';
    state.data = readLocal() || structuredClone(SEED);
  }
  render();
}

function readLocal() {
  try { return JSON.parse(localStorage.getItem(LS_DATA)); } catch { return null; }
}
function writeLocal(data) {
  try { localStorage.setItem(LS_DATA, JSON.stringify(data)); } catch { /* storage blocked: data lives in memory only */ }
}
function getPin() {
  try { return localStorage.getItem(LS_PIN) || ''; } catch { return ''; }
}
function setPin(pin) {
  try { pin ? localStorage.setItem(LS_PIN, pin) : localStorage.removeItem(LS_PIN); } catch { /* ignore */ }
}

// Applies a change and saves it. On a conflict the change is replayed on the latest server copy.
async function mutate(change, okMsg = 'Saved') {
  const next = structuredClone(state.data);
  change(next);
  if (state.mode === 'local') {
    state.data = next;
    writeLocal(next);
    render();
    toast(okMsg);
    return true;
  }
  if (state.pinRequired && !getPin()) {
    const pin = prompt('Enter the edit PIN for this trip');
    if (!pin) return false;
    setPin(pin);
  }
  return saveShared(next, change, okMsg, 0);
}

async function saveShared(next, change, okMsg, attempt) {
  setSync('Saving…');
  let r;
  try {
    r = await fetch('/api/data', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: state.version, data: next, pin: getPin() }),
    });
  } catch {
    setSync('Offline – not saved', true);
    toast('No connection. Change not saved.');
    return false;
  }
  const body = await r.json().catch(() => ({}));
  if (r.ok) {
    state.version = body.version;
    state.data = next;
    render();
    toast(okMsg);
    return true;
  }
  if (r.status === 409 && attempt < 3) {
    state.version = body.version;
    const merged = structuredClone(body.data || SEED);
    change(merged);
    return saveShared(merged, change, okMsg, attempt + 1);
  }
  if (r.status === 401) setPin('');
  setSync('Not saved', true);
  toast(body.error || `Save failed (${r.status})`);
  return false;
}

async function poll() {
  if (state.mode !== 'shared' || document.hidden || $('dlg').open) return;
  try {
    const r = await fetch('/api/data', { cache: 'no-store' });
    if (!r.ok) return;
    const doc = await r.json();
    if (doc.version !== state.version && doc.data) {
      state.version = doc.version;
      state.data = doc.data;
      render();
    }
  } catch { /* offline: try again next tick */ }
}

function setSync(text, warn = false) {
  const s = $('sync');
  s.textContent = text;
  s.classList.toggle('warn', warn);
}

// ---------- record types ----------
const sel = (k, label, options, extra = {}) => ({ k, label, type: 'select', options, ...extra });
const DATE = { k: 'date', label: 'Date', type: 'date' };
const TIME = { k: 'time', label: 'Time (optional, blank = time you save)', type: 'time' };
const AMOUNT = { k: 'amount', label: 'Amount', type: 'number', required: true };
const CURRENCY = sel('currency', 'Currency', codes);

const TYPES = {
  expenses: {
    noun: 'expense',
    fields: [
      DATE, TIME,
      { k: 'description', label: 'Description', type: 'text', required: true },
      sel('category', 'Category', (d) => d.categories),
      AMOUNT, CURRENCY,
      sel('paidFrom', 'Paid from', (d) => [POOL, ...d.members]),
      { k: 'split', label: 'Shared by (none selected = everyone)', type: 'multi', options: (d) => d.members },
    ],
    defaults: () => ({ date: today(), paidFrom: POOL, split: [], category: state.data.categories[0] }),
    item: (d, r) => {
      const who = splitAmong(r, d.members);
      const shared = who.length === d.members.length ? 'everyone' : `${who.length} people`;
      return {
        title: r.description,
        sub: `${fmtWhen(r)} · ${r.category || 'Other'} · ${r.paidFrom === POOL ? 'pool' : `paid by ${r.paidFrom}`} · ${shared}`,
        amt: `${money(r.amount, r.currency)}<div class="sub">${money(perHead(r, d.members), r.currency)} each</div>`,
      };
    },
  },
  contributions: {
    noun: 'contribution',
    fields: [DATE, TIME, sel('member', 'Member', (d) => d.members), AMOUNT, CURRENCY, { k: 'note', label: 'Note', type: 'text' }],
    defaults: () => ({ date: today() }),
    item: (d, r) => ({ title: r.member, sub: [fmtWhen(r), r.note].filter(Boolean).join(' · '), amt: money(r.amount, r.currency) }),
  },
  exchanges: {
    noun: 'exchange',
    fields: [
      DATE, TIME,
      sel('from', 'From currency', codes),
      { k: 'amount', label: 'Amount given', type: 'number', required: true },
      sel('to', 'To currency', codes),
      { k: 'rate', label: 'Rate (1 stronger = X weaker)', type: 'number', required: true },
      { k: 'actual', label: 'Actual received (optional)', type: 'number' },
      { k: 'note', label: 'Note', type: 'text' },
    ],
    defaults: () => ({ date: today(), from: 'LKR', to: 'USD' }),
    validate: (r) => (r.from === r.to ? 'From and To currencies must differ' : r.rate <= 0 ? 'Rate must be above 0' : ''),
    item: (d, r) => ({
      title: `${r.from} → ${r.to}`,
      sub: [fmtWhen(r), `rate ${r.rate}`, r.actual !== '' && r.actual != null ? 'actual amount' : '', r.note].filter(Boolean).join(' · '),
      amt: `${money(r.amount, r.from)}<div class="sub">→ ${money(receivedUsed(r, d.currencies), r.to)}</div>`,
    }),
  },
  payouts: {
    noun: 'payout',
    fields: [DATE, TIME, sel('member', 'Paid to', (d) => d.members), AMOUNT, CURRENCY, { k: 'note', label: 'Reason', type: 'text' }],
    defaults: () => ({ date: today() }),
    item: (d, r) => ({ title: r.member, sub: [fmtWhen(r), r.note].filter(Boolean).join(' · '), amt: money(r.amount, r.currency) }),
  },
  audit: {
    noun: 'LKR → USD record',
    fields: [
      DATE, TIME, sel('member', 'Member', (d) => d.members),
      { k: 'lkr', label: 'LKR', type: 'number', required: true },
      { k: 'rate', label: 'Rate (1 USD = ? LKR)', type: 'number', required: true },
      { k: 'note', label: 'Note', type: 'text' },
    ],
    defaults: () => ({ date: today() }),
    item: (d, r) => ({
      title: r.member, sub: [fmtWhen(r), `rate ${r.rate}`, r.note].filter(Boolean).join(' · '),
      amt: `${money(r.lkr, 'LKR')}<div class="sub">${money(r.lkr / r.rate, 'USD')}</div>`,
    }),
  },
};

// ---------- form dialog ----------
let dlgCtx = null;

function openForm(type, record) {
  const t = TYPES[type];
  const d = state.data;
  const r = record ? structuredClone(record) : { ...t.defaults(), currency: activeCurrencies(d)[0] };
  dlgCtx = { type, id: record?.id, split: new Set(r.split || []) };
  $('dlg-title').textContent = `${record ? 'Edit' : 'Add'} ${t.noun}`;
  $('dlg-body').innerHTML = t.fields.map((f) => fieldHtml(f, r[f.k], d)).join('') + '<p id="calc" class="calc"></p>';
  $('dlg-delete').hidden = !record;
  $('dlg-error').textContent = '';
  wireForm(type);
  $('dlg').showModal();
}

function fieldHtml(f, value, d) {
  const v = value ?? '';
  if (f.type === 'select') {
    const opts = f.options(d).map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('');
    return `<label class="field">${esc(f.label)}<select name="${f.k}">${opts}</select></label>`;
  }
  if (f.type === 'multi') {
    const chips = f.options(d).map((m) => `<button type="button" class="chip" data-m="${esc(m)}" aria-pressed="${dlgCtx.split.has(m)}">${esc(m)}</button>`).join('');
    return `<div class="field"><label class="field" style="margin:0">${esc(f.label)}</label>
      <div class="chips" id="split">${chips}</div>
      <div class="chips" style="margin:8px 0 12px"><button type="button" class="btn small" data-all="1">Everyone</button>
      <button type="button" class="btn small" data-all="0">Clear</button></div></div>`;
  }
  const attrs = f.type === 'number' ? 'inputmode="decimal" step="any" min="0"' : '';
  return `<label class="field">${esc(f.label)}<input name="${f.k}" type="${f.type}" value="${esc(v)}" ${attrs} ${f.required ? 'required' : ''}></label>`;
}

function wireForm(type) {
  const body = $('dlg-body');
  body.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    const m = c.dataset.m;
    dlgCtx.split.has(m) ? dlgCtx.split.delete(m) : dlgCtx.split.add(m);
    c.setAttribute('aria-pressed', dlgCtx.split.has(m));
    updateCalc(type);
  }));
  body.querySelectorAll('[data-all]').forEach((b) => b.addEventListener('click', () => {
    dlgCtx.split = new Set(b.dataset.all === '1' ? state.data.members : []);
    body.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', dlgCtx.split.has(c.dataset.m)));
    updateCalc(type);
  }));
  body.addEventListener('input', () => updateCalc(type));
  updateCalc(type);
}

function readForm(type) {
  const fd = new FormData($('dlg-form'));
  const r = {};
  for (const f of TYPES[type].fields) {
    if (f.type === 'multi') r[f.k] = [...dlgCtx.split];
    else if (f.type === 'number') r[f.k] = fd.get(f.k) === '' ? '' : Number(fd.get(f.k));
    else r[f.k] = String(fd.get(f.k) ?? '').trim();
  }
  return r;
}

// Live preview of the derived value, like the computed columns in the sheet.
function updateCalc(type) {
  const r = readForm(type);
  const d = state.data;
  let text = '';
  if (type === 'expenses' && r.amount) {
    const n = splitAmong(r, d.members).length;
    text = `${money(r.amount / n, r.currency)} each across ${n} ${n === 1 ? 'person' : 'people'}`;
  } else if (type === 'exchanges') {
    const c = calculatedReceived(r, d.currencies);
    if (c !== null) text = `Calculated: ${money(c, r.to)}`;
  } else if (type === 'audit' && r.lkr && r.rate) {
    text = `= ${money(r.lkr / r.rate, 'USD')}`;
  }
  $('calc').textContent = text;
}

async function submitForm(e) {
  e.preventDefault();
  const { type, id } = dlgCtx;
  const r = readForm(type);
  const err = TYPES[type].validate?.(r) || validateCommon(type, r);
  if (err) { $('dlg-error').textContent = err; return; }
  if (!id && !r.time) r.time = nowTime(); // new entry without a time: use the moment it is saved
  const ok = await mutate((d) => {
    const list = d[type];
    const i = list.findIndex((x) => x.id === id);
    if (i >= 0) list[i] = { ...list[i], ...r };
    else list.push({ id: uid(), ...r });
  });
  if (ok) $('dlg').close();
}

function validateCommon(type, r) {
  for (const f of TYPES[type].fields) {
    if (f.required && (r[f.k] === '' || r[f.k] === undefined)) return `${f.label} is required`;
    if (f.type === 'number' && r[f.k] !== '' && !(r[f.k] >= 0)) return `${f.label} must be a positive number`;
  }
  if ('amount' in r && r.amount === 0) return 'Amount must be above 0';
  return '';
}

async function deleteRecord() {
  const { type, id } = dlgCtx;
  if (!confirm(`Delete this ${TYPES[type].noun}?`)) return;
  const ok = await mutate((d) => { d[type] = d[type].filter((x) => x.id !== id); }, 'Deleted');
  if (ok) $('dlg').close();
}

// ---------- views ----------
const TABS = [
  ['summary', 'Summary'], ['expenses', 'Expenses'], ['contributions', 'Money in'],
  ['exchanges', 'Exchanges'], ['payouts', 'Payouts'], ['members', 'Members'],
  ['audit', 'LKR→USD'], ['setup', 'Setup'],
];
const HINTS = {
  expenses: 'Paid from the Common Pool or by a member personally. Select who shares it; none selected = everyone.',
  contributions: 'Each time someone gives money to the Common Pool, in the currency they gave.',
  exchanges: 'Pool currency exchanges. Rate is always 1 stronger = X weaker (1 USD = 350 LKR). Enter the actual amount if the counter gave a different one.',
  payouts: 'Cash the pool gives back to a member (refunds, settling up, reimbursing personal payments).',
  audit: 'Your own record of LKR → USD conversions. Audit only: nothing here changes balances.',
};

function renderTabs() {
  $('tabs').innerHTML = TABS.map(([k, label]) => `<button data-tab="${k}" ${state.tab === k ? 'aria-current="page"' : ''}>${label}</button>`).join('');
}

function render() {
  const d = state.data;
  document.title = `${d.tripName} – Expenses`;
  $('trip-name').textContent = d.tripName;
  setSync(state.mode === 'shared' ? 'Shared · synced' : 'This device only', state.mode !== 'shared');
  renderTabs();
  $('fab').hidden = !TYPES[state.tab];
  const views = { summary: viewSummary, members: viewMembers, setup: viewSetup };
  $('view').innerHTML = (views[state.tab] || viewList)(d);
  if (state.tab === 'setup') wireSetup();
}

function viewSummary(d) {
  const cur = activeCurrencies(d);
  const pool = poolSummary(d).filter((p) => cur.includes(p.code));
  const members = memberBalances(d);
  const recon = reconciliation(d).filter((r) => r.difference !== 0);
  const totalSpent = (c) => d.expenses.filter((e) => e.currency === c).reduce((s, e) => s + Number(e.amount), 0);

  const stats = pool.map((p) => `<div class="stat"><div class="label">Pool · ${esc(p.code)}</div>
    <div class="value">${esc(money(p.balance))}</div><div class="sub">spent ${esc(money(totalSpent(p.code)))} in total</div></div>`).join('');

  const poolRows = pool.map((p) => `<tr><td>${esc(p.code)}</td><td>${money(p.collected)}</td><td>${money(p.exIn)}</td>
    <td>${money(p.exOut)}</td><td>${money(p.spent)}</td><td>${money(p.paidBack)}</td><td><b>${money(p.balance)}</b></td></tr>`).join('');

  const memberRows = members.map((m) => `<tr><td>${esc(m.member)}</td>${cur.map((c) => `<td>${signed(m.byCurrency[c].balance)}</td>`).join('')}</tr>`).join('');
  const memberTotals = cur.map((c) => `<td>${money(members.reduce((s, m) => s + m.byCurrency[c].balance, 0))}</td>`).join('');

  const reconHtml = recon.length
    ? `<p class="neg">Books do not balance: ${recon.map((r) => `${esc(r.code)} off by ${money(r.difference)}`).join(', ')}</p>`
    : '<p class="ok">✓ Books balance — pool cash matches member balances in every currency.</p>';

  return `
    <section class="stats">${stats}</section>
    <section class="card"><h2>Member balances</h2>
      <p class="hint">+ means the pool owes them, − means they owe the pool. Settle a + balance by logging a Payout.</p>
      <div class="table-wrap"><table><thead><tr><th>Member</th>${cur.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${memberRows}</tbody><tfoot><tr><td>Total</td>${memberTotals}</tr></tfoot></table></div></section>
    <section class="card"><h2>Common pool by currency</h2>
      <p class="hint">Pool balance = cash you should be holding in each currency.</p>
      <div class="table-wrap"><table><thead><tr><th>Currency</th><th>Collected</th><th>Exch. in</th><th>Exch. out</th>
      <th>Spent</th><th>Paid back</th><th>Balance</th></tr></thead><tbody>${poolRows}</tbody></table></div>
      ${reconHtml}</section>
    <section class="card"><h2>Spending by category</h2>${categoryBars(d)}</section>`;
}

function categoryBars(d) {
  const rows = spendByCategory(d).sort((a, b) => b.total - a.total);
  if (!rows.length) return '<p class="empty">No expenses yet.</p>';
  const max = Object.fromEntries(rows.map((r) => [r.currency, 0]));
  rows.forEach((r) => { max[r.currency] = Math.max(max[r.currency], r.total); });
  return `<div class="bars">${rows.map((r) => `<span>${esc(r.category)}</span>
    <div class="bar" style="width:${(r.total / max[r.currency]) * 100}%"></div>
    <span class="muted">${esc(money(r.total, r.currency))}</span>`).join('')}</div>`;
}

function viewList(d) {
  const type = state.tab;
  const t = TYPES[type];
  const f = state.filter[type] || {};
  let rows = withinDates(sortRecords(d[type], f.sort), f.from, f.to);
  if (f.currency) rows = rows.filter((r) => [r.currency, r.from, r.to].includes(f.currency));
  if (f.who) rows = rows.filter((r) => r.member === f.who || r.paidFrom === f.who || (type === 'expenses' && f.who !== POOL && splitAmong(r, d.members).includes(f.who)));
  if (f.q) rows = rows.filter((r) => JSON.stringify(r).toLowerCase().includes(f.q.toLowerCase()));

  const totals = {};
  for (const r of rows) {
    const c = r.currency || r.from || (type === 'audit' ? 'LKR' : '');
    totals[c] = (totals[c] || 0) + Number(r.amount ?? r.lkr ?? 0);
  }
  const totalText = Object.entries(totals).map(([c, v]) => money(v, c)).join(' · ');
  const whoOpts = type === 'expenses' ? [POOL, ...d.members] : d.members;

  const dates = d[type].map((r) => r.date).filter(Boolean).sort();
  const sortOn = f.sort && f.sort !== 'newest';
  const active = ['currency', 'who', 'from', 'to'].filter((k) => f[k]).length;
  const field = (label, control) => `<label class="field">${label}${control}</label>`;
  const filters = `<div class="toolbar">
    <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="search" placeholder="Search" aria-label="Search" data-filter="q" value="${esc(f.q || '')}"></div>
    <label class="icon-btn${sortOn ? ' on' : ''}" title="Sort"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4"/></svg>
      <select data-filter="sort" aria-label="Sort">${Object.entries(SORTS).map(([k, label]) => `<option value="${k}" ${(f.sort || 'newest') === k ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
    <button type="button" class="icon-btn${active ? ' on' : ''}" popovertarget="filter-pop" title="Filter" aria-label="Filter"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>${active ? `<b>${active}</b>` : ''}</button>
  </div>
  <div id="filter-pop" class="filter-pop" popover>
    <h3>Filter</h3>
    ${type !== 'audit' ? field('Currency', `<select data-filter="currency"><option value="">All currencies</option>${codes(d).map((c) => `<option ${f.currency === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`) : ''}
    ${type !== 'exchanges' ? field('Person', `<select data-filter="who"><option value="">Everyone</option>${whoOpts.map((m) => `<option ${f.who === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>`) : ''}
    <div class="row2">
      ${field('From', `<input type="date" data-filter="from" value="${esc(f.from || '')}" min="${esc(dates[0] || '')}" max="${esc(f.to || dates.at(-1) || '')}">`)}
      ${field('To', `<input type="date" data-filter="to" value="${esc(f.to || '')}" min="${esc(f.from || dates[0] || '')}" max="${esc(dates.at(-1) || '')}">`)}
    </div>
    <div class="dlg-actions"><button type="button" class="btn" data-clear-filters>Clear</button><span class="spacer"></span>
      <button type="button" class="btn primary" popovertarget="filter-pop" popovertargetaction="hide">Done</button></div>
  </div>
  <div class="count-line"><span>${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}${totalText ? ` · ${esc(totalText)}` : ''}</span>
    ${active || sortOn || f.q ? '<button type="button" class="link-btn" data-clear-filters>Clear</button>' : ''}</div>`;

  const items = rows.map((r) => {
    const it = t.item(d, r);
    return `<button class="item" data-edit="${esc(r.id)}"><div class="main"><div class="title">${esc(it.title)}</div>
      <div class="sub">${esc(it.sub)}</div></div><div class="amt">${it.amt}</div></button>`;
  }).join('');

  return `<section class="card"><h2>${esc(TABS.find(([k]) => k === type)[1])}</h2>
    <p class="hint">${esc(HINTS[type])}</p>${filters}
    <div class="list">${items || `<p class="empty">${d[type].length ? 'No entries match these filters.' : `Nothing here yet. Tap + to add a ${esc(t.noun)}.`}</p>`}</div></section>`;
}

function viewMembers(d) {
  const cur = activeCurrencies(d);
  return memberBalances(d).map((m) => {
    const rows = cur.map((c) => {
      const x = m.byCurrency[c];
      return `<tr><td>${esc(c)}</td><td>${money(x.contributed)}</td><td>${money(x.paidPersonally)}</td>
        <td>${money(x.share)}</td><td>${money(x.paidBack)}</td><td><b>${signed(x.balance)}</b></td></tr>`;
    }).join('');
    return `<section class="card"><h2>${esc(m.member)}</h2>
      <div class="table-wrap"><table><thead><tr><th>Currency</th><th>Contributed</th><th>Paid personally</th>
      <th>Share</th><th>Paid back</th><th>Balance</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join('');
}

function viewSetup(d) {
  const memberRows = d.members.map((m, i) => `<div class="setup-row"><input data-member="${i}" value="${esc(m)}" aria-label="Member ${i + 1}">
    <button class="btn small danger" data-remove-member="${i}">Remove</button></div>`).join('');
  const curRows = d.currencies.slice().sort((a, b) => a.strength - b.strength).map((c) => `<div class="setup-row">
    <input value="${esc(c.code)}" disabled aria-label="Currency"><input class="narrow" type="number" min="1" data-strength="${esc(c.code)}" value="${c.strength}" aria-label="Strength of ${esc(c.code)}">
    <button class="btn small danger" data-remove-cur="${esc(c.code)}">Remove</button></div>`).join('');
  const catRows = d.categories.map((c, i) => `<div class="setup-row"><input data-cat="${i}" value="${esc(c)}" aria-label="Category">
    <button class="btn small danger" data-remove-cat="${i}">Remove</button></div>`).join('');
  return `
    <section class="card"><h2>Trip</h2><label class="field">Trip name<input id="trip-input" value="${esc(d.tripName)}"></label></section>
    <section class="card"><h2>Members</h2><p class="hint">Renaming a member updates all their entries.</p>${memberRows}
      <div class="setup-row"><input id="new-member" placeholder="New member name"><button class="btn small" id="add-member">Add</button></div></section>
    <section class="card"><h2>Currencies</h2><p class="hint">Strength: 1 = strongest. Exchange rates are quoted as 1 stronger = X weaker.</p>${curRows}
      <div class="setup-row"><input id="new-cur" placeholder="Code, e.g. EUR" maxlength="5"><button class="btn small" id="add-cur">Add</button></div></section>
    <section class="card"><h2>Expense categories</h2>${catRows}
      <div class="setup-row"><input id="new-cat" placeholder="New category"><button class="btn small" id="add-cat">Add</button></div></section>
    <section class="card"><h2>Backup</h2><p class="hint">Download all trip data as a file, or restore from one.</p>
      <div class="setup-row"><button class="btn" id="export">Download backup</button>
      <label class="btn">Restore backup<input type="file" id="import" accept="application/json" hidden></label></div>
      ${state.mode === 'local' ? '<p class="neg">Shared storage is not set up, so data is only saved in this browser.</p>' : ''}</section>`;
}

function isReferenced(d, pred) {
  return [...d.contributions, ...d.expenses, ...d.payouts, ...d.exchanges, ...d.audit].some(pred);
}

function renameMember(d, from, to) {
  for (const r of [...d.contributions, ...d.payouts, ...d.audit]) if (r.member === from) r.member = to;
  for (const e of d.expenses) {
    if (e.paidFrom === from) e.paidFrom = to;
    e.split = (e.split || []).map((m) => (m === from ? to : m));
  }
  d.members = d.members.map((m) => (m === from ? to : m));
}

function wireSetup() {
  const v = $('view');
  const d = state.data;
  const on = (sel, ev, fn) => v.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, () => fn(el)));

  on('#trip-input', 'change', (el) => el.value.trim() && mutate((x) => { x.tripName = el.value.trim(); }));
  on('[data-member]', 'change', (el) => {
    const from = d.members[Number(el.dataset.member)];
    const to = el.value.trim();
    if (!to || to === from) return render();
    if (to === POOL || d.members.includes(to)) { toast('That name is already used'); return render(); }
    mutate((x) => renameMember(x, from, to), 'Renamed');
  });
  on('[data-remove-member]', 'click', (el) => {
    const m = d.members[Number(el.dataset.removeMember)];
    if (isReferenced(d, (r) => r.member === m || r.paidFrom === m || (r.split || []).includes(m))) return toast(`${m} has entries; rename instead`);
    if (confirm(`Remove ${m}?`)) mutate((x) => { x.members = x.members.filter((y) => y !== m); }, 'Removed');
  });
  on('#add-member', 'click', () => {
    const m = $('new-member').value.trim();
    if (!m || m === POOL || d.members.includes(m)) return toast('Enter a new, unique name');
    mutate((x) => { x.members.push(m); }, 'Added');
  });
  on('[data-strength]', 'change', (el) => {
    const s = Number(el.value);
    if (!(s >= 1)) return render();
    mutate((x) => { x.currencies.find((c) => c.code === el.dataset.strength).strength = s; });
  });
  on('[data-remove-cur]', 'click', (el) => {
    const c = el.dataset.removeCur;
    if (isReferenced(d, (r) => [r.currency, r.from, r.to].includes(c))) return toast(`${c} is used by entries`);
    mutate((x) => { x.currencies = x.currencies.filter((y) => y.code !== c); }, 'Removed');
  });
  on('#add-cur', 'click', () => {
    const c = $('new-cur').value.trim().toUpperCase();
    if (!/^[A-Z]{3,5}$/.test(c) || codes(d).includes(c)) return toast('Enter a new 3-letter currency code');
    mutate((x) => { x.currencies.push({ code: c, strength: Math.max(...x.currencies.map((y) => y.strength), 0) + 1 }); }, 'Added');
  });
  on('[data-cat]', 'change', (el) => {
    const i = Number(el.dataset.cat);
    const from = d.categories[i];
    const to = el.value.trim();
    if (!to || d.categories.includes(to)) return render();
    mutate((x) => {
      x.categories[i] = to;
      x.expenses.forEach((e) => { if (e.category === from) e.category = to; });
    }, 'Renamed');
  });
  on('[data-remove-cat]', 'click', (el) => {
    const c = d.categories[Number(el.dataset.removeCat)];
    if (d.expenses.some((e) => e.category === c)) return toast(`${c} is used by expenses`);
    mutate((x) => { x.categories = x.categories.filter((y) => y !== c); }, 'Removed');
  });
  on('#export', 'click', exportBackup);
  on('#import', 'change', (el) => importBackup(el.files[0]));
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${state.data.tripName.replace(/[^\w-]+/g, '_')}_${today()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const ok = Array.isArray(data.members) && Array.isArray(data.currencies)
      && ['contributions', 'exchanges', 'expenses', 'payouts', 'audit', 'categories'].every((k) => Array.isArray(data[k]));
    if (!ok) throw new Error('not a trip backup');
    if (confirm('Replace ALL current trip data with this backup?')) mutate((x) => { Object.keys(x).forEach((k) => delete x[k]); Object.assign(x, data); }, 'Restored');
  } catch (err) {
    toast(`Could not read backup: ${err.message}`);
  }
}

// ---------- events ----------
$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  state.tab = b.dataset.tab;
  render();
  window.scrollTo(0, 0);
});
$('view').addEventListener('click', (e) => {
  if (e.target.closest('[data-clear-filters]')) {
    state.filter[state.tab] = {};
    render();
    return;
  }
  const b = e.target.closest('[data-edit]');
  if (b) openForm(state.tab, state.data[state.tab].find((r) => r.id === b.dataset.edit));
});
$('view').addEventListener('input', (e) => {
  const k = e.target.dataset?.filter;
  if (!k) return;
  state.filter[state.tab] = { ...state.filter[state.tab], [k]: e.target.value };
  const pos = e.target.selectionStart;
  const popOpen = $('filter-pop')?.matches(':popover-open');
  render();
  if (popOpen) $('filter-pop')?.showPopover();
  const again = $('view').querySelector(`[data-filter="${k}"]`);
  again.focus();
  if (k === 'q') again.setSelectionRange(pos, pos);
});
$('fab').addEventListener('click', () => openForm(state.tab));
$('dlg-form').addEventListener('submit', submitForm);
$('dlg-cancel').addEventListener('click', () => $('dlg').close());
$('dlg-delete').addEventListener('click', deleteRecord);
document.addEventListener('visibilitychange', poll);
setInterval(poll, POLL_MS);

load();
