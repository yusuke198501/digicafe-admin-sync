import {google} from 'googleapis';

const title='_男性時間帯別メール送信';
const book='1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU';
const headers=['対象日','取得日時','時間別メール送信集計'];
const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const validDay=day=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&shift(day,0)===day;
const count=value=>/^\d+$/.test(value)&&Number.isSafeInteger(Number(value));

export async function collectMailRegistrationHours(read,input,stamp,{skipComplete=false}={}){
 const [from,to]=input.split(':');
 if(![from,to].every(validDay)||from<'2026-11-01'||to>=stamp.slice(0,10)||to<from||to>=shift(from,62)||input!==from+':'+to)
  throw Error('invalid_mail_range');
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const tabs=(await sheets.get({spreadsheetId:book,fields:'sheets.properties(title)'})).data.sheets??[];
 const hasTab=tabs.some(tab=>tab.properties.title===title);
 const prefix="'"+title+"'!";
 const grid=hasTab?(await sheets.values.get({spreadsheetId:book,range:prefix+'A1:C',valueRenderOption:'UNFORMATTED_VALUE'})).data.values??[]:[];
 if(grid.length&&headers.some((header,i)=>grid[0]?.[i]!==header))throw Error('invalid_mail_sheet');
 const byDay=new Map(grid.slice(1).map(row=>[row[0],row]));
 const complete=new Set();
 for(const [day,row] of byDay){
  let hours;
  try{hours=JSON.parse(row[2]);}catch{continue;}
  if(Array.isArray(hours)&&hours.length===24&&hours.every(Boolean))complete.add(day);
 }
 const wanted=day=>!skipComplete||!complete.has(day);
 const pending=[];
 for(let day=from;day<=to;day=shift(day,1))if(wanted(day))pending.push(day);
 if(!pending.length)return;
 const result=new Map();
 for(let start=from;start<=to;start=shift(start,4)){
  const end=shift(start,4)<shift(to,1)?shift(start,4):shift(to,1);
  const dates=[];
  for(let day=start;day<end;day=shift(day,1))if(wanted(day))dates.push(day);
  if(!dates.length)continue;
  const rows=await read(
   "SELECT DATE(m.SOUSHINN_DATE) AS sent_day, HOUR(m.SOUSHINN_DATE) AS sent_hour, SUM(IF(u.sex=0,1,0)) AS messages, COUNT(DISTINCT IF(u.sex=0,m.SOUSHINN_UID,NULL)) AS senders FROM digicafe.mail_data m FORCE INDEX (SOUSHINN_DATE) LEFT JOIN digicafe.user_data u ON u.uid=m.SOUSHINN_UID WHERE m.SOUSHINN_DATE>='"+dates[0]+"' AND m.SOUSHINN_DATE<'"+shift(dates.at(-1),1)+"' GROUP BY 1,2 ORDER BY 1,2",
   'sent_day',
  );
  for(const [day,hour,mail,senders] of rows){
   if(!validDay(day)||day<start||day>=end||!count(hour)||Number(hour)>23||!count(mail)||!count(senders)||Number(senders)>Number(mail))
    throw Error('invalid_mail_summary');
   if(!wanted(day))continue;
   const hours=result.get(day)??Array(24).fill(null);
   if(hours[Number(hour)]!==null)throw Error('duplicate_mail_hour');
   hours[Number(hour)]=[Number(mail),Number(senders)];
   result.set(day,hours);
  }
 }
 if(!result.size)throw Error('mail_hours_unavailable');
 if(!hasTab){
  await sheets.batchUpdate({spreadsheetId:book,requestBody:{requests:[{addSheet:{properties:{title,gridProperties:{rowCount:1000,columnCount:3,frozenRowCount:1}}}}]}});
 }
 for(const [day,hours] of result){
  if(complete.has(day)&&hours.some(hour=>hour===null))continue;
  byDay.set(day,[day,stamp,JSON.stringify(hours)]);
 }
 const saved=[headers,...[...byDay.values()].sort((a,b)=>a[0].localeCompare(b[0]))];
 await sheets.values.update({spreadsheetId:book,range:prefix+'A1:C'+saved.length,valueInputOption:'RAW',requestBody:{values:saved}});
 const check=(await sheets.values.get({spreadsheetId:book,range:prefix+'A1:C'+saved.length,valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
 if(JSON.stringify(check)!==JSON.stringify(saved))throw Error('mail_hours_readback_mismatch');
 console.log(JSON.stringify({mailHourRollup:{from,to,days:result.size,hours:[...result.values()].flat().filter(Boolean).length,
  first:[...result].at(0)?.[0],last:[...result].at(-1)?.[0]}}));
}
