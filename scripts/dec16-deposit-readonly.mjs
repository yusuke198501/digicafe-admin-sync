import axios from 'axios';
import * as cheerio from 'cheerio';
import { registrationSplit } from './deposit-cohort-snapshot.mjs';
import { fetchDepositLedger } from './payment-points.js';
import { cohortSalesUrl, parseCohortSalesReport } from './sync-sheet8.js';
import { leaveUrl, parseMaleDepartureRows } from './voluntary-leaves.js';

const day = '2026-12-16';
const timestamp = day + ' 23:59:59';
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const { currentStart, first, previousEnd, before } = registrationSplit(day);
const scopes = { currentMonth: [currentStart, day], previousMonth: [first, previousEnd], existing: ['1900-01-01', before] };
const fetch = async url => (await axios.get(url, { timeout: 45000, maxRedirects: 0, headers: { 'User-Agent': 'Mozilla/5.0' } })).data;
const checked = (name, read) => Promise.resolve().then(read).catch(error => {
  const http = error.response?.status;
  const detail = http ? 'HTTP ' + http : /^[\p{L}\p{N} .、。:()-]{1,150}$/u.test(error.message) ? error.message : 'request failed';
  throw Error(name + ': ' + detail);
});

async function cohort([start, end]) {
  const url = new URL(cohortSalesUrl(day));
  url.searchParams.set('reg_start', start);
  url.searchParams.set('reg_end', end);
  const html = await fetch(url.href);
  const [payers, amount] = parseCohortSalesReport(html, url.searchParams, { allowBlank: true });
  const $ = cheerio.load(html);
  const table = $('table').filter((_, node) => $(node).find('tr').first().children('th,td').first().text().trim() === 'ユーザID');
  const amounts = new Map();
  for (const row of table.find('tr').slice(1).toArray()) {
    const cells = $(row).children('td,th');
    const id = cells.eq(0).text().trim();
    const yen = cells.eq(1).text().replace(/[\s,¥￥円]/g, '');
    if (!/^\d+$/.test(id) || !/^\d+$/.test(yen) || amounts.has(id)) throw Error('課金者別の明細に重複または欠損があります。');
    amounts.set(id, Number(yen));
  }
  if (amounts.size !== payers || [...amounts.values()].reduce((sum,value) => sum + value, 0) !== amount)
    throw Error('課金者別の明細が集計額と一致しません。');
  return amounts;
}

async function main() {
  if (today < day || today > shift(day, 7)) throw Error('この照合は12月16日締めの確認用です。');
  const dates = [];
  for (let date = day; date <= today; date = shift(date, 1)) dates.push(date);
  const [ledger, cohorts, leaveDays] = await Promise.all([
    checked('入金明細', () => fetchDepositLedger(timestamp, process.env.ADMIN_DIGICAFE_USERNAME, process.env.ADMIN_DIGICAFE_PASSWORD)),
    Promise.all(Object.entries(scopes).map(async ([group, range]) => [group, await checked(group, () => cohort(range))])),
    Promise.all(dates.map(date => checked('退会明細 ' + date, async () => parseMaleDepartureRows(await fetch(leaveUrl(date)), date)))),
  ]);
  const members = new Map();
  const groups = Object.fromEntries(Object.keys(scopes).map(group => [group, { amount: 0, transactions: 0, departedAmount: 0, departedTransactions: 0 }]));
  for (const [group, membersInGroup] of cohorts) {
    for (const [id, amount] of membersInGroup) {
      if (members.has(id)) throw Error('複数の登録区分に同じ課金者がいます。');
      members.set(id, { group, amount });
    }
  }
  const departures = new Map(leaveDays.flat().map(record => [record.id, record]));
  const observed = new Map();
  let excludedTransactions = 0, excludedAmount = 0, unresolvedDeparted = 0, unresolvedDepartedAmount = 0;
  for (const payment of ledger) {
    const paid = members.get(payment.uid);
    const departure = departures.get(payment.uid);
    const departed = departure && departure.leftAt.slice(0,16) >= payment.stamp.slice(0,16);
    if (payment.departed && !departed) {
      unresolvedDeparted++;
      unresolvedDepartedAmount += payment.amount;
    }
    if (!paid && !departed) {
      excludedTransactions++;
      excludedAmount += payment.amount;
      continue;
    }
    let group = paid?.group;
    if (departed) {
      const registered = departure.registrationDate;
      if (!registered || registered > day) throw Error('退会した入金者の登録日が確認できません。');
      const departureGroup = registered >= currentStart ? 'currentMonth' : registered >= first ? 'previousMonth' : 'existing';
      if (group && group !== departureGroup) throw Error('退会明細と課金レポートで登録区分が一致しません。');
      group = departureGroup;
      groups[group].departedAmount += payment.amount;
      groups[group].departedTransactions++;
    }
    groups[group].amount += payment.amount;
    groups[group].transactions++;
    if (paid) observed.set(payment.uid, (observed.get(payment.uid) ?? 0) + payment.amount);
  }
  const ledgerReportMismatches = [...members].filter(([id, member]) => observed.get(id) !== member.amount).length;
  console.log(JSON.stringify({ day, departureThrough: today, ledgerTransactions: ledger.length, groups, excludedTransactions, excludedAmount, unresolvedDeparted, unresolvedDepartedAmount, ledgerReportMismatches }));
  if (ledgerReportMismatches || unresolvedDeparted) process.exitCode = 1;
}

await main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
