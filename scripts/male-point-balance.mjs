import * as cheerio from 'cheerio';
import {memberListHeading} from './member-list-heading.mjs';

export function parseMalePointBalance(html, date) {
  const $ = cheerio.load(html);
  const form = $('input[name="sum"]').closest('form');
  const filters = {login_start:date, login_end:date, pt_start:'1', pt_end:'', regist_start:'', regist_end:'', message_sent_start:'', message_sent_end:''};
  if (form.length !== 1 || Object.entries(filters).some(([name, value]) => form.find(`input[name="${name}"]`).val() !== value) ||
      ['sex','is_paying','is_confirmed_identity'].some(name => form.find(`[name="${name}"][value="0"]:checked`).length !== 1)) {
    throw new Error('男性保有Ptの検索条件が一致しません。');
  }
  const count = Number($.root().text().match(/抽出件数\s*([\d,]+)\s*件/)?.[1]?.replaceAll(',',''));
  if (!Number.isSafeInteger(count) || count >= 10000) throw new Error('男性保有Ptの抽出件数が確認できません。');
  if (count === 0) return [0,0];
  const table = $('table').filter((_, element) => $(element).find('tr').first().text().includes('保持Pt(MON)'));
  const rows = table.find('tr').toArray();
  const headers = $(rows[0]).children('th,td').toArray().map(cell=>memberListHeading($(cell).text()));
  const pointIndex = headers.indexOf('保持Pt(MON)');
  const idIndex = headers.indexOf('ユーザID');
  const loginIndex = headers.indexOf('ログイン日時');
  if (table.length !== 1 || [pointIndex,idIndex,loginIndex].includes(-1)) throw new Error('男性保有Ptの列を確認できません。');
  const seen = new Set();
  let total = 0;
  for (const row of rows.slice(1)) {
    const cells = $(row).children('td');
    if (!cells.length) continue;
    const id = cells.eq(idIndex).text().trim();
    const lastLogin = cells.eq(loginIndex).text().trim().slice(0,10).replaceAll('/','-');
    const pointText = cells.eq(pointIndex).text().replaceAll(',','').trim().match(/^(\d+)\s*Pt$/i);
    const points = Number(pointText?.[1]);
    if (cells.length !== headers.length || !/^\d+$/.test(id) || seen.has(id) || lastLogin !== date || !Number.isSafeInteger(points) || points < 1)
      throw new Error('男性保有Ptの明細を確認できません。');
    seen.add(id);
    total += points;
  }
  if (seen.size !== count || !Number.isSafeInteger(total)) throw new Error('男性保有Ptの件数または合計が一致しません。');
  return [total,count];
}
