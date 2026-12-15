import * as cheerio from 'cheerio';

function compact(value) {
  return String(value ?? '').replace(/\s/g, '').replace(/[年月.\-]/g, '/').replace(/日/g, '');
}

function dateKey(value) {
  const match = compact(value).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  return match ? `${Number(match[1])}/${Number(match[2])}/${Number(match[3])}` : '';
}

function numberValue(value) {
  const normalized = String(value ?? '').trim().replace(/[¥￥円\s]/g, '');
  if (!/^-?[\d,]+(?:\.\d+)?$/.test(normalized)) return null;
  const digits = normalized.replace(/,/g, '');
  const number = Number(digits);
  return Number.isFinite(number) ? number : null;
}

function tableRows($, table) {
  return $(table).find('tr').toArray().map((row) => $(row).children('th,td').toArray()
    .flatMap((cell) => {
      const colspan = Number($(cell).attr('colspan') ?? 1);
      const value = $(cell).text().replace(/\s+/g, ' ').trim();
      return Array.from({ length: Number.isFinite(colspan) && colspan > 0 ? colspan : 1 }, () => value);
    }));
}

export const pointSpendingLabels = ['メール送信', '旧チャット', '新チャット', '日記編集', '日記コメ'];

function* datedPointReports(html, isoDate) {
  const $ = cheerio.load(html);
  for (const table of $('table').toArray()) {
    const rows = tableRows($, table);
    for (let i = 1; i < rows.length; i++) {
      const groups = rows[i - 1];
      const header = rows[i];
      const dateIndex = header.findIndex(label => ['日時', '日付', '年月日'].includes(label));
      if (dateIndex < 0 || !groups.includes('有料男性')) continue;
      const dataRows = rows.slice(i + 1).filter(row => dateKey(row[dateIndex]) === dateKey(isoDate));
      if (dataRows.length !== 1) continue;
      yield (label,group) => {
        const indexes = header.flatMap((name, index) => name === label && groups[index] === group ? [index] : []);
        return indexes.length === 1 ? numberValue(dataRows[0][indexes[0]]) : null;
      };
    }
  }
}

const isSpending=n=>Number.isSafeInteger(n)&&n<=0;

export function parseSponsorSales(html,isoDate){
  const values=[...datedPointReports(html,isoDate)].map(read=>read('売上','スポンサー決済'))
    .filter(value=>Number.isSafeInteger(value)&&value>=0);
  if(values.length!==1)throw Error('スポンサー決済の売上を確認できません。');
  return values[0];
}

export function parseMalePointActivity(html, isoDate) {
  const matches = [];
  for(const read of datedPointReports(html,isoDate)){
    const readBoth=label=>['有料男性','無料男性'].map(group=>read(label,group));
    const login=readBoth('ログイン');
    const spending=pointSpendingLabels.flatMap(readBoth);
    if(login.every(n=>Number.isSafeInteger(n)&&n>=0)&&spending.every(isSpending))
      matches.push([login.reduce((sum,n)=>sum+n,0),spending.reduce((sum,n)=>sum-n,0)]);
  }
  if (matches.length !== 1) throw new Error('男性のログイン付与Ptと消費Ptの列を確認できません。');
  return matches[0];
}

export function parsePaidMalePointSpending(html,isoDate){
  const matches=[];
  for(const read of datedPointReports(html,isoDate)){
    const spending=pointSpendingLabels.map(label=>read(label,'有料男性'));
    if(spending.every(isSpending))matches.push(spending.map(Math.abs));
  }
  if(matches.length!==1)throw Error('有料男性の利用項目別Ptを確認できません。');
  return matches[0];
}

/** Extract the exact-date グロス売上 value from the status/pt report. */
export function parseGrossSales(html, date) {
  const $ = cheerio.load(html);
  const expectedDate = dateKey(date.display ?? date.iso);
  const candidates = [];

  for (const table of $('table').toArray()) {
    const rows = tableRows($, table);

    // status/pt currently renders a grouped header: "グロス" is the parent
    // column group, and the following header row labels its first amount as
    // "売上" (not "グロス売上"). The date column is followed by the gross
    // sales column in that group.
    const grossGroupIndex = rows.findIndex((row) => row.some((cell) => compact(cell) === 'グロス'));
    if (grossGroupIndex >= 0) {
      for (const header of rows.slice(grossGroupIndex + 1, grossGroupIndex + 4)) {
        const headerLabel = (cell) => String(cell ?? '').replace(/\s/g, '');
        const dateIndex = header.findIndex((cell) => ['日時', '日付', '年月日'].includes(headerLabel(cell)));
        if (dateIndex < 0 || headerLabel(header[dateIndex + 1]) !== '売上') continue;
        for (const row of rows.slice(rows.indexOf(header) + 1)) {
          if (dateKey(row[dateIndex]) !== expectedDate) continue;
          const value = numberValue(row[dateIndex + 1]);
          if (value !== null) candidates.push(value);
        }
        break;
      }
    }

    // Tabular layout: a header contains the metric, with a separate date row.
    for (let headerIndex = 0; headerIndex < rows.length; headerIndex += 1) {
      const metricIndex = rows[headerIndex].findIndex((cell) => compact(cell) === 'グロス売上');
      if (metricIndex < 0) continue;
      for (const row of rows.slice(headerIndex + 1)) {
        if (dateKey(row[0]) !== expectedDate) continue;
        const value = numberValue(row[metricIndex]);
        if (value !== null) candidates.push(value);
      }
    }

    // Label/value layout: the filtered page may show one date's metric as rows.
    // If the date is printed in the same row, require it to match the requested day.
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const metricIndex = row.findIndex((cell) => compact(cell) === 'グロス売上');
      if (metricIndex < 0) continue;
      const rowHasDate = row.some((cell) => dateKey(cell) !== '');
      if (rowHasDate && !row.some((cell) => dateKey(cell) === expectedDate)) continue;
      const values = row.slice(metricIndex + 1).map(numberValue).filter((value) => value !== null);
      if (values.length) candidates.push(values[0]);
      else if (!rowHasDate) {
        const nextRow = rows[rowIndex + 1] ?? [];
        const nextRowDates = nextRow.map(dateKey).filter(Boolean);
        if (nextRowDates.length && !nextRowDates.includes(expectedDate)) continue;
        const value = nextRow.map(numberValue).find((item) => item !== null);
        if (value !== undefined) candidates.push(value);
      }
    }
  }

  if (!candidates.length) {
    throw new Error(`status/pt の ${date.display ?? date.iso} に「グロス売上」が見つかりません。`);
  }
  const unique = [...new Set(candidates)];
  if (unique.length !== 1) {
    throw new Error(`status/pt の「グロス売上」が一意に決まりません。候補: ${unique.join(', ')}`);
  }
  return unique[0];
}

/** Extract the exact-date 有料男性「全利用Pt」 value as a positive number. */
export function parsePaidMaleAllUsagePt(html, date) {
  const $ = cheerio.load(html);
  const expectedDate = dateKey(date.display ?? date.iso);
  const candidates = [];

  for (const table of $('table').toArray()) {
    const rows = tableRows($, table);
    const groupRows = rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => row.some((cell) => String(cell ?? '').replace(/\s/g, '') === '有料男性'));

    for (const { row: groups, index: groupIndex } of groupRows) {
      const paidMaleIndexes = groups
        .map((group, index) => group === '有料男性' ? index : -1)
        .filter((index) => index >= 0);
      if (!paidMaleIndexes.length) continue;

      for (const header of rows.slice(groupIndex + 1, groupIndex + 4)) {
        const headerIndex = rows.indexOf(header);
        const normalize = (cell) => String(cell ?? '').replace(/\s/g, '');
        const dateIndex = header.findIndex((cell) => ['日時', '日付', '年月日'].includes(normalize(cell)));
        if (dateIndex < 0) continue;

        const metricIndexes = header
          .map((cell, index) => normalize(cell) === '全利用Pt' && groups[index] === '有料男性' ? index : -1)
          .filter((index) => index >= 0 && index !== dateIndex);
        if (!metricIndexes.length) continue;

        for (const dataRow of rows.slice(headerIndex + 1)) {
          if (dateKey(dataRow[dateIndex]) !== expectedDate) continue;
          for (const metricIndex of metricIndexes) {
            const value = numberValue(dataRow[metricIndex]);
            if (value !== null) candidates.push(Math.abs(value));
          }
        }
        break;
      }
    }
  }

  if (!candidates.length) {
    throw new Error(`status/pt の ${date.display ?? date.iso} に有料男性の「全利用Pt」が見つかりません。`);
  }
  const unique = [...new Set(candidates)];
  if (unique.length !== 1) {
    throw new Error(`status/pt の有料男性「全利用Pt」が一意に決まりません。候補: ${unique.join(', ')}`);
  }
  return unique[0];
}
