import { finiteMetric, locateShiftCheck } from './shift-check-results.js';

export const FELIZ_STAFF = Object.freeze([
  '田中友加里', '鈴木康宏', '有村大輝', '大竹万貴子', '関口美羽',
  '山本真也f', '佐藤由加里f', '吉村祐輔f', '岡田啓司f', '西浦瞳f', '則光諒一f',
]);
export const FELIZ_HEADERS = ['Feliz結果時間', 'Feliz結果送信数', 'Felizグロス結果'];
const clean = value => String(value ?? '').replace(/\s+/g, '');
const blankZero = (value, label) => value === '' || value == null ? 0 : finiteMetric(value, label);

export function locateFelizShiftCheck(sourceDates, destinationRows, day) {
  return locateShiftCheck(sourceDates, destinationRows, day, 'feliz');
}

export function buildFelizShiftCheckResult(rows, layout) {
  if (!['送信', 'MSG付いいね', 'いいね'].every((h, i) => clean(rows[2]?.[50 + i]) === h)
    || clean(rows[2]?.[57]) !== '実本数') throw new Error('Feliz本日結果の列構成が変更されています。');
  const selected = rows.slice(4).filter(r => FELIZ_STAFF.includes(clean(r[57])));
  if (!selected.length) throw new Error('指定11名のFelizデータがありません。');
  if (new Set(selected.map(r => clean(r[57]))).size !== selected.length) throw new Error('Feliz担当者名が重複しています。');
  const grossHeader = rows.findIndex(r => clean(r[2]) === 'グロス');
  if (grossHeader < 0 || clean(rows[grossHeader + 1]?.[0]) !== '時間/合計') throw new Error('FelizのC列グロス合計を確認できません。');
  const grossRow = layout.blockRow + grossHeader + 1;
  const gross = finiteMetric(rows[grossHeader + 1]?.[2], 'Felizグロス結果');
  const totals = selected.reduce((s, r) => [
    s[0] + blankZero(r[105], `${r[57]} / 時間数`),
    s[1] + blankZero(r[50], `${r[57]} / 送信数`),
  ], [0, 0]);
  const criteria = `{${FELIZ_STAFF.map(name => JSON.stringify(name)).join(',')}}`;
  const formulas = ['DB', 'AY'].map(c => `=SUM(ARRAYFORMULA(SUMIF('目標＆振分'!$BF$${layout.start}:$BF$${layout.end},${criteria},'目標＆振分'!${c}$${layout.start}:${c}$${layout.end})))`);
  return { range: `'シフトチェック'!O${layout.row}:Q${layout.row}`,
    values: [[...formulas, `='目標＆振分'!C${grossRow}`]], expected: [...totals, gross],
    people: selected.map(r => clean(r[57])) };
}
