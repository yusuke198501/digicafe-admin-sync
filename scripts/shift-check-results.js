import * as cheerio from 'cheerio';

export const STAFF = Object.freeze([
  ['上窪優也', 'y_uekubo'], ['大広佳奈', 'k_ohiro'], ['竹内亮太', 'r_takeuchi'],
  ['西浦瞳', 'h_nishiura'], ['岡田啓司', 'k_okada'], ['山下力', 'r_yamashita'],
  ['西岡良', 'r_nishioka'], ['菖蒲聡', 's_syoubu'], ['惟任晴人', 'h_koretou'],
  ['則光諒一', 'r_norimitsu'], ['垣内亜希(在宅)', 'a_kakiuchi_zaitaku'],
  ['清水睦子', 'n_shimizu'], ['佐藤由加里', 'y_satou'], ['吉村祐輔', 'y_yoshimura'],
  ['山本真也', 's_yamamoto'], ['濵田力', 'c_hamada'], ['横井愛希海', 'a_yokoi'],
  ['五十嵐葵', 'a_igarashi'],
]);
const clean = value => String(value ?? '').replace(/\s+/g, '');
const epoch = Date.UTC(1899, 11, 30);

export function previousReportDay(morningDate, now = new Date()) {
  const iso = morningDate || new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('REPORT_DATE must be YYYY-MM-DD');
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw new Error('Invalid REPORT_DATE');
  date.setUTCDate(date.getUTCDate() - 1);
  const target = date.toISOString().slice(0, 10);
  if (target < '2026-11-25') throw new Error('シフトチェックの開始日は2026-11-25です。');
  return { iso: target, display: target.replaceAll('-', '/'), serial: (date.getTime() - epoch) / 86400000 };
}

export function finiteMetric(value, label) {
  const raw = String(value ?? '').trim().replaceAll(',', '');
  if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
    throw new Error(`${label} が未集計または不正です。`);
  }
  return Number(raw);
}

// The metric header is checked by name; never confuse characters with mail volume.
export function parseBroadcastCharacters(html, day) {
  const $ = cheerio.load(html);
  const heading = $('h1,h2,h3,h4,h5,h6').toArray().find(e => clean($(e).text()) === 'UF_MKT系データ(ログインアカウント別/日毎)');
  if (!heading) throw new Error('ログインアカウント別/日毎の表がありません。');
  const following = $(heading).nextAll();
  const table = following.filter('table').first().add(following.find('table').first()).first();
  const rows = table.find('tr').toArray().map(r => $(r).children('th,td').toArray().flatMap(c =>
    Array.from({ length: Number($(c).attr('colspan') || 1) }, () => clean($(c).text()))));
  const accounts = rows.find(r => r.includes('全体'));
  const metrics = rows.find(r => r.includes('同報配信キャラ数'));
  const matches = rows.filter(r => r[0] === day.display);
  if (!accounts || !metrics || matches.length !== 1) throw new Error('対象日・アカウント・配信キャラ数の見出しを確認できません。');
  // The second header omits the date cell when the first header uses rowspan.
  const shift = accounts.length - metrics.length;
  if (![0, 1].includes(shift) || matches[0].length !== accounts.length) throw new Error('配信キャラ数の列構成が不正です。');
  const people = STAFF.map(([name, id]) => {
    const indices = accounts.map((a, i) => a === id && metrics[i - shift] === '同報配信キャラ数' ? i : -1).filter(i => i >= 0);
    if (indices.length !== 1) throw new Error(`${name} の配信キャラ数列が不明または重複しています。`);
    const count = finiteMetric(matches[0][indices[0]], `${name} / 同報配信キャラ数`);
    if (!Number.isInteger(count)) throw new Error(`${name} の配信キャラ数が整数ではありません。`);
    return { name, id, count };
  });
  return { people, total: people.reduce((sum, person) => sum + person.count, 0) };
}

export function locateShiftCheck(sourceDates, destinationRows, day, site = 'DC') {
  const starts = sourceDates.map((r, i) => r[0] === day.serial && clean(r[1]) === site ? i : -1).filter(i => i >= 0);
  const destinations = destinationRows.map((r, i) => r[0] === day.serial ? i + 1 : -1).filter(i => i > 1);
  if (starts.length !== 1 || destinations.length !== 1) throw new Error(`対象日の${site}ブロックまたはシフトチェック行が不明・重複しています。`);
  const start = starts[0];
  let end = sourceDates.findIndex((r, i) => i > start && typeof r[0] === 'number' && ['DC', 'feliz'].includes(clean(r[1])));
  if (end < 0) throw new Error(`${site}ブロックの終端を確認できません。`);
  return { row: destinations[0], blockRow: start + 1, start: start + 5, end };
}

export function buildShiftCheckResult(blockRows, layout, broadcastTotal) {
  const headers = ['送信合計', '送信', '個アプ', '同報', '受信合計', '受信', '個別受信', '同報受信'];
  if (!headers.every((h, i) => clean(blockRows[2]?.[i]) === h)) throw new Error('本日結果の列構成が変更されています。');
  const selected = blockRows.slice(4).filter(r => STAFF.some(([name]) => clean(name) === clean(r[8])));
  if (!selected.length) throw new Error('指定18名のDCデータがありません。');
  const names = selected.map(r => clean(r[8]));
  if (new Set(names).size !== names.length) throw new Error('DC担当者名が重複しています。');
  const expected = selected.reduce((sum, r) => [
    sum[0] + (r[56] === '' || r[56] == null ? 0 : finiteMetric(r[56], `${r[8]} / 時間数`)),
    sum[1] + finiteMetric(r[0], `${r[8]} / 送信合計`),
    sum[2] + finiteMetric(r[4], `${r[8]} / 受信合計`),
  ], [0, 0, 0]);
  const criteria = `{${STAFF.map(([name]) => JSON.stringify(name)).join(',')}}`;
  const formulas = ['DB', 'AX', 'BB'].map(column => `=SUM(ARRAYFORMULA(SUMIF('目標＆振分'!$BF$${layout.start}:$BF$${layout.end},${criteria},'目標＆振分'!${column}$${layout.start}:${column}$${layout.end})))`);
  return { range: `'シフトチェック'!J${layout.row}:M${layout.row}`, values: [[...formulas, broadcastTotal]], expected: [...expected, broadcastTotal] };
}
