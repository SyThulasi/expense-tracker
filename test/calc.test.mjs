import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolSummary, memberBalances, reconciliation, receivedUsed, calculatedReceived, newestFirst, sortRecords, withinDates } from '../public/calc.js';
import { SEED } from '../public/seed.js';

const clone = (o) => structuredClone(o);
const r2 = (n) => Math.round(n * 100) / 100;

test('seed data matches the Excel Summary values', () => {
  const lkr = poolSummary(SEED).find((p) => p.code === 'LKR');
  assert.equal(lkr.collected, 600000);
  assert.equal(r2(lkr.spent), 386311.8);
  assert.equal(r2(lkr.balance), 213688.2);
  for (const m of memberBalances(SEED)) assert.equal(r2(m.byCurrency.LKR.balance), 21368.82);
  for (const r of reconciliation(SEED)) assert.equal(r.difference, 0);
});

test('exchange rate direction follows currency strength', () => {
  const c = SEED.currencies;
  assert.equal(calculatedReceived({ from: 'LKR', to: 'USD', amount: 35000, rate: 350 }, c), 100);
  assert.equal(calculatedReceived({ from: 'USD', to: 'THB', amount: 100, rate: 33 }, c), 3300);
  assert.equal(receivedUsed({ from: 'LKR', to: 'USD', amount: 35000, rate: 350, actual: 98.5 }, c), 98.5);
  assert.equal(receivedUsed({ from: 'LKR', to: 'USD', amount: '', rate: 350 }, c), 0);
});

test('partial split, personal payment, exchange and payout stay reconciled', () => {
  const d = clone(SEED);
  d.exchanges.push({ id: 'x', from: 'LKR', to: 'THB', amount: 10000, rate: 9.5, actual: '' });
  d.expenses.push({ id: 'e', currency: 'THB', amount: 900, paidFrom: 'Abinesh', split: ['Abinesh', 'Jalini', 'Saranga'] });
  d.payouts.push({ id: 'p', member: 'Thushak', amount: 500, currency: 'LKR' });

  const thb = poolSummary(d).find((p) => p.code === 'THB');
  assert.equal(thb.exIn, 1052.63);
  const byName = Object.fromEntries(memberBalances(d).map((m) => [m.member, m.byCurrency]));
  assert.equal(byName.Abinesh.THB.balance, 600);
  assert.equal(byName.Jalini.THB.balance, -300);
  assert.equal(byName.Thulasiyan.THB.balance, 0);
  assert.equal(r2(byName.Thushak.LKR.balance), 20868.82);
  for (const r of reconciliation(d)) assert.equal(r.difference, 0, r.code);
});

test('newestFirst orders by date, then time, then entry order', () => {
  const rows = [
    { id: 'a', date: '2026-12-01' },
    { id: 'b', date: '2026-12-02', time: '09:15' },
    { id: 'c', date: '2026-12-02', time: '18:40' },
    { id: 'd', date: '2026-12-02' },
    { id: 'e', date: '2026-12-02' },
    { id: 'f', date: '2026-12-01', time: '07:00' },
  ];
  assert.deepEqual(newestFirst(rows).map((r) => r.id), ['c', 'b', 'e', 'd', 'f', 'a']);
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c', 'd', 'e', 'f'], 'input is not mutated');
});

test('sortRecords supports oldest first and amount order', () => {
  const rows = [
    { id: 'a', date: '2026-12-01', amount: 50 },
    { id: 'b', date: '2026-12-03', amount: 10 },
    { id: 'c', date: '2026-12-02', amount: 50 },
    { id: 'd', date: '2026-12-04', lkr: 70 },
  ];
  const ids = (sort) => sortRecords(rows, sort).map((r) => r.id);
  assert.deepEqual(ids('newest'), ['d', 'b', 'c', 'a']);
  assert.deepEqual(ids(undefined), ['d', 'b', 'c', 'a']);
  assert.deepEqual(ids('oldest'), ['a', 'c', 'b', 'd']);
  assert.deepEqual(ids('amount-desc'), ['d', 'c', 'a', 'b'], 'equal amounts stay newest first');
  assert.deepEqual(ids('amount-asc'), ['b', 'c', 'a', 'd']);
});

test('withinDates keeps entries inside an inclusive range', () => {
  const rows = ['2026-11-30', '2026-12-01', '2026-12-05', '2026-12-06'].map((date) => ({ date }));
  const dates = (from, to) => withinDates(rows, from, to).map((r) => r.date);
  assert.deepEqual(dates('2026-12-01', '2026-12-05'), ['2026-12-01', '2026-12-05']);
  assert.deepEqual(dates('2026-12-05', ''), ['2026-12-05', '2026-12-06']);
  assert.deepEqual(dates('', '2026-11-30'), ['2026-11-30']);
  assert.equal(dates('', '').length, 4);
});
