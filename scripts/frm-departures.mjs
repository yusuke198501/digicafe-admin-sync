import axios from 'axios';
import {google} from 'googleapis';
import {leaveUrl,parseDepartureRows} from './voluntary-leaves.js';

const title='_frm退会集計日別';
const headers=['退会日','取得日時（JST）','男性退会数','登録日・frm別の自主退会数・強制退会数','登録日不明'];
const dateAt=(date,offset)=>new Date(Date.parse(date+'T00:00:00Z')+86400000*offset).toISOString().slice(0,10);
const timestamp=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'medium'}).format(new Date());
const range=cells=>"'"+title+"'!"+cells;

async function collect(day){
 const {data}=await axios.get(leaveUrl(day,'0'),{
  timeout:65000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'},
 });
 const members=parseDepartureRows(data,day,'0',{includeFrm:true});
 const counts=new Map();
 let unknownDate=0;
 for(const {registrationDate,frm,voluntary} of members){
  if(!registrationDate||registrationDate>day){unknownDate++;continue;}
  const code=frm?.trim().toLowerCase()||null;
  const key=JSON.stringify([registrationDate,code]);
  const row=counts.get(key)??[registrationDate,code,0,0];
  row[voluntary?2:3]++;
  counts.set(key,row);
 }
 const groups=JSON.stringify([...counts.values()]);
 if(groups.length>48000)throw Error('aggregate_cell_too_large');
 return [day,timestamp(),members.length,groups,unknownDate];
}

async function main(){
 const yesterday=dateAt(timestamp().slice(0,10),-1);
 const manual=process.env.DEPARTURE_RANGE;
 const [from,to=from,...extra]=(manual||yesterday).split(':');
 leaveUrl(from,'0');leaveUrl(to,'0');
 if(extra.length||from>to||to>yesterday||to>dateAt(from,30))throw Error('invalid_aggregate_period');
 const spreadsheetId=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 if(!spreadsheetId)throw Error('aggregate_destination_missing');
 const auth=new google.auth.GoogleAuth({
  credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),
  scopes:['https://www.googleapis.com/auth/spreadsheets'],
 });
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const {data:metadata}=await sheets.get({spreadsheetId,fields:'sheets.properties(title)'});
 if(!metadata.sheets?.some(tab=>tab.properties.title===title)){
  await sheets.batchUpdate({spreadsheetId,requestBody:{requests:[{addSheet:{properties:{
   title,gridProperties:{columnCount:5,rowCount:1000,frozenRowCount:1},
  }}}]}});
 }
 const {data:{values:existing=[]}}=await sheets.values.get({spreadsheetId,range:range('A1:C'),valueRenderOption:'UNFORMATTED_VALUE'});
 if(!existing.length){
  await sheets.values.update({spreadsheetId,range:range('A1:E1'),valueInputOption:'RAW',requestBody:{values:[headers]}});
 }else if(!headers.slice(0,3).every((label,index)=>existing[0]?.[index]===label)){
  throw Error('aggregate_headers_mismatch');
 }
 const stored=new Set(existing.slice(1).map(([day])=>day));
 const days=[];
 if(manual){
  for(let day=from;day<=to;day=dateAt(day,1))days.push(day);
 }else{
  // Catch up within the displayed window if an earlier fetch failed.
  for(let day=yesterday;day>=dateAt(yesterday,-30)&&days.length<4;day=dateAt(day,-1)){
   if(!stored.has(day))days.push(day);
  }
 }
 let failed=0;
 for(let start=0;start<days.length;start+=3){
  const batch=days.slice(start,start+3);
  const results=await Promise.allSettled(batch.map(collect));
  const values=[];
  results.forEach((result,index)=>{
   if(result.status==='fulfilled')values.push(result.value);
   else{failed++;console.warn('frm departure report unavailable for '+batch[index]);}
  });
  if(!values.length)continue;
  const {data}=await sheets.values.append({spreadsheetId,range:range('A1:E'),valueInputOption:'RAW',
   insertDataOption:'INSERT_ROWS',requestBody:{values},includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE'});
  const written=data.updates?.updatedData?.values;
  if(values.some((row,i)=>row.some((value,j)=>value!==written?.[i]?.[j])))throw Error('aggregate_readback_mismatch');
  for(const [day,,total,,unknownDate] of values)console.log(JSON.stringify({day,total,unknownDate}));
 }
 if(failed)throw Error('aggregate_dates_incomplete');
}

main().catch(error=>{
 console.error('frm departure collection failed:',/^[a-z_]+$/.test(error.message)?error.message:'source_or_storage_error');
 process.exitCode=1;
});
