// Pure calculation logic mirroring the Trip_26.xlsx formulas.
// Shared by the browser UI and the node tests.

export const POOL = 'Common Pool';

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100 || 0; // || 0 drops -0
const num = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? 0 : Number(v));

// Pool Exchanges: rate is always "1 stronger = X weaker" (strength 1 = strongest).
export function calculatedReceived(ex, currencies) {
  const from = currencies.find((c) => c.code === ex.from);
  const to = currencies.find((c) => c.code === ex.to);
  if (!from || !to || !num(ex.amount) || !num(ex.rate)) return null;
  return to.strength < from.strength ? num(ex.amount) / num(ex.rate) : num(ex.amount) * num(ex.rate);
}

export function receivedUsed(ex, currencies) {
  if (ex.actual !== '' && ex.actual !== null && ex.actual !== undefined) return num(ex.actual);
  const calc = calculatedReceived(ex, currencies);
  return calc === null ? 0 : round2(calc);
}

// Empty split list = shared among everyone (matches the sheet's "all blank" rule).
export function splitAmong(expense, members) {
  const marked = (expense.split || []).filter((m) => members.includes(m));
  return marked.length ? marked : members.slice();
}

export function perHead(expense, members) {
  return num(expense.amount) / splitAmong(expense, members).length;
}

function sumWhere(rows, pred, val = (r) => num(r.amount)) {
  return rows.reduce((s, r) => (pred(r) ? s + val(r) : s), 0);
}

export function poolSummary(data) {
  const { currencies, contributions, exchanges, expenses, payouts } = data;
  return currencies.map(({ code }) => {
    const collected = sumWhere(contributions, (r) => r.currency === code);
    const exIn = sumWhere(exchanges, (r) => r.to === code, (r) => receivedUsed(r, currencies));
    const exOut = sumWhere(exchanges, (r) => r.from === code);
    const spent = sumWhere(expenses, (r) => r.currency === code && r.paidFrom === POOL);
    const paidBack = sumWhere(payouts, (r) => r.currency === code);
    return { code, collected, exIn, exOut, spent, paidBack, balance: collected + exIn - exOut - spent - paidBack };
  });
}

export function memberDetail(data, member, code) {
  const { members, contributions, expenses, payouts } = data;
  const contributed = sumWhere(contributions, (r) => r.member === member && r.currency === code);
  const paidPersonally = sumWhere(expenses, (r) => r.paidFrom === member && r.currency === code);
  const share = sumWhere(
    expenses,
    (r) => r.currency === code && splitAmong(r, members).includes(member),
    (r) => perHead(r, members),
  );
  const paidBack = sumWhere(payouts, (r) => r.member === member && r.currency === code);
  return { contributed, paidPersonally, share, paidBack, balance: contributed + paidPersonally - share - paidBack };
}

export function memberBalances(data) {
  return data.members.map((member) => ({
    member,
    byCurrency: Object.fromEntries(data.currencies.map(({ code }) => [code, memberDetail(data, member, code)])),
  }));
}

// Pool balance must equal member balances + net exchanged, per currency.
export function reconciliation(data) {
  const pool = poolSummary(data);
  const members = memberBalances(data);
  return pool.map((p) => {
    const memberTotal = members.reduce((s, m) => s + m.byCurrency[p.code].balance, 0);
    const netExchanged = p.exIn - p.exOut;
    return { code: p.code, pool: p.balance, memberTotal, netExchanged, difference: round2(p.balance - (memberTotal + netExchanged)) };
  });
}

// Newest first: by date, then time (HH:MM). Entries without a time keep their entry order (later added = newer).
export function newestFirst(rows) {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (b.r.date || '').localeCompare(a.r.date || '')
      || (b.r.time || '').localeCompare(a.r.time || '')
      || b.i - a.i)
    .map((x) => x.r);
}

export const SORTS = { newest: 'Newest first', oldest: 'Oldest first', 'amount-desc': 'Amount: high to low', 'amount-asc': 'Amount: low to high' };

// Amount sorts compare the number as entered, in its own currency; ties stay newest first.
export function sortRecords(rows, sort = 'newest') {
  const latest = newestFirst(rows);
  if (sort === 'oldest') return latest.reverse();
  const amount = (r) => num(r.amount ?? r.lkr);
  if (sort === 'amount-desc') return latest.sort((a, b) => amount(b) - amount(a));
  if (sort === 'amount-asc') return latest.sort((a, b) => amount(a) - amount(b));
  return latest;
}

// Inclusive range on YYYY-MM-DD strings; an empty bound is open.
export function withinDates(rows, from, to) {
  return rows.filter((r) => (!from || (r.date || '') >= from) && (!to || (r.date || '') <= to));
}

export function spendByCategory(data) {
  const out = {};
  for (const e of data.expenses) {
    const key = `${e.category || 'Other'}|${e.currency}`;
    out[key] = (out[key] || 0) + num(e.amount);
  }
  return Object.entries(out).map(([k, total]) => {
    const [category, currency] = k.split('|');
    return { category, currency, total };
  });
}
