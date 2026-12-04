import * as cheerio from 'cheerio';

export const ACCOUNT_HOURLY_SHEET='_アカウント時間別';
const TABLE_TITLE='UF_MKT系データ(ログインアカウント別/時間毎)';
const METRIC_WIDTH=7;

export function parseAccountHourlySends(html,throughHour){
 if(!Number.isInteger(throughHour)||throughHour<0||throughHour>23)throw Error('アカウント別集計の時刻が不正です。');
 const $=cheerio.load(html);
 const compact=value=>value.replace(/\s/g,'');
 const heading=$('h1,h2,h3,h4,h5,h6').toArray().find(el=>compact($(el).text())===TABLE_TITLE);
 if(!heading)throw Error('アカウント別の時間毎集計を確認できません。');
 let table;
 for(const el of $(heading).nextAll().toArray()){
  if(/^h[1-6]$/i.test(el.tagName))break;
  const found=$(el).is('table')?$(el):$(el).find('table').first();
  if(found.length){table=found;break;}
 }
 if(!table)throw Error('アカウント別の時間毎表がありません。');
 const rows=table.find('tr').toArray().map(el=>$(el).children('th,td').toArray().map(cell=>({
  value:$(cell).text().replace(/\s+/g,' ').trim(),
  span:Number($(cell).attr('colspan')??1),
 })));
 const headers=rows[0]?.slice(1)??[];
 if(headers[0]?.value!=='全体'||headers.length<2||headers.length>250||
    headers.some(cell=>cell.span!==METRIC_WIDTH||!cell.value||cell.value.length>120)||
    new Set(headers.map(cell=>cell.value)).size!==headers.length)throw Error('アカウント別集計の列構成が不正です。');
 const metrics=rows[1]??[];
 if(compact(metrics[0]?.value??'')!=='やり取り送信'||
    (metrics.length!==METRIC_WIDTH&&(metrics.length!==headers.length*METRIC_WIDTH||
     headers.some((_,i)=>compact(metrics[i*METRIC_WIDTH]?.value??'')!=='やり取り送信')))){
  throw Error('アカウント別のやり取り送信列を確認できません。');
 }
 const hours=new Map();
 for(const row of rows.slice(2)){
  const match=compact(row[0]?.value??'').match(/^(\d{1,2})時$/);
  if(!match)continue;
  const hour=Number(match[1]);
  if(hour>23||hours.has(hour)||row.length!==1+headers.length*METRIC_WIDTH)throw Error('アカウント別の時間行が不正です。');
  hours.set(hour,row);
 }
 if(hours.size!==24)throw Error('アカウント別の24時間の行がそろっていません。');
 return headers.slice(1).map(({value:account},index)=>({
  account,
  sends:Array.from({length:24},(_,hour)=>{
   if(hour>throughHour)return null;
   const raw=hours.get(hour)[1+(index+1)*METRIC_WIDTH].value.replaceAll(',','');
   const value=/^\d+$/.test(raw)?Number(raw):null;
   return Number.isSafeInteger(value)?value:null;
  }),
 }));
}

export async function recordAccountHourlySends(sheets,spreadsheetId,timestamp,accounts){
 const date=timestamp.slice(0,10);
 const rangePrefix="'"+ACCOUNT_HOURLY_SHEET+"'!";
 const payload=JSON.stringify(accounts);
 if(!accounts.some(account=>account.sends.some(Number.isSafeInteger))||payload.length>45_000){
  throw Error('有効なアカウント別送信集計がありません。');
 }
 const index=(await sheets.spreadsheets.values.get({spreadsheetId,range:rangePrefix+'A2:B'})).data.values??[];
 const matches=index.flatMap((row,i)=>row[0]===date?[i]:[]);
 if(matches.length>1)throw Error('アカウント別の集計日が重複しています。');
 const values=[[date,timestamp,payload]];
 if(matches.length){
  const i=matches[0];
  if(String(index[i][1]??'')>timestamp)return;
  await sheets.spreadsheets.values.update({spreadsheetId,range:rangePrefix+'A'+(i+2)+':C'+(i+2),valueInputOption:'RAW',requestBody:{values}});
 }else{
  await sheets.spreadsheets.values.append({spreadsheetId,range:rangePrefix+'A:C',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',requestBody:{values}});
 }
}
