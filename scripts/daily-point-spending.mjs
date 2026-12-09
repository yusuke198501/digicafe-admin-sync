const sheetTitle='日別消費Pt';
const headers=['対象日','男性消費Pt','売上（入金額）'];
const sheet=`'${sheetTitle}'!`;
const dayMs=86_400_000;

export function pointHistoryDates(input,today){
 const match=input.match(/^(\d{4}-\d\d-\d\d):(\d{4}-\d\d-\d\d)$/);
 const [from,to]=match?.slice(1)??[];
 const parse=day=>{
  const tick=Date.parse(day+'T00:00:00Z');
  return Number.isFinite(tick)&&new Date(tick).toISOString().slice(0,10)===day?tick:NaN;
 };
 const start=parse(from),length=(parse(to)-start)/dayMs+1;
 if(!Number.isInteger(length)||length<1||length>31||to>=today)throw Error('消費Ptの再集計は前日までの1〜31日を指定してください。');
 return Array.from({length},(_,i)=>new Date(start+i*dayMs).toISOString().slice(0,10));
}

export function pointReportUrl(base,date){
 const url=new URL('status/pt',base);
 url.search=new URLSearchParams({action_start:date,action_end:date,created_at_start:date,created_at_end:date,sum:'集計'});
 return url.href;
}

export async function saveDailyPoints(sheets,spreadsheetId,metadata,records){
 if(!records.length)return;
 if(!metadata.some(tab=>tab.properties.title===sheetTitle)){
  await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {addSheet:{properties:{title:sheetTitle,gridProperties:{columnCount:3,rowCount:1000,frozenRowCount:1}}}},
  ]}});
 }
 const values=sheets.spreadsheets.values;
 const current=(await values.get({spreadsheetId,range:sheet+'A1:C',valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[];
 if(!current.length){
  await values.update({spreadsheetId,range:sheet+'A1:C1',valueInputOption:'RAW',requestBody:{values:[headers]}});
 }else if(headers.some((header,i)=>current[0]?.[i]!==header)){
  throw Error('日別消費Ptの保存先を確認できません。');
 }
 const index=new Map();
 current.slice(1).forEach(([date],i)=>{
  if(!date)return;
  if(index.has(date))throw Error('日別消費Ptの対象日が重複しています。');
  index.set(date,i+2);
 });
 const updates=[],additions=[];
 for(const row of records){
  const position=index.get(row[0]);
  if(position)updates.push({range:sheet+`A${position}:C${position}`,values:[row]});
  else additions.push(row);
 }
 if(updates.length)await values.batchUpdate({spreadsheetId,requestBody:{valueInputOption:'RAW',data:updates}});
 if(additions.length)await values.append({spreadsheetId,range:sheet+'A:C',valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',requestBody:{values:additions}});
}
