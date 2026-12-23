import axios from 'axios';
import {google} from 'googleapis';
import {leaveUrl,parseDepartureRows} from './voluntary-leaves.js';
import {fetchMemberPaymentHistory} from './payment-points.js';
import {jstTimestamp} from './sync-sheet8.js';

const title='_退会者_日別';
const columns=['対象日','取得日時','自主退会数','強制退会数',...Array.from({length:20},(_,i)=>'会員明細 '+(i+1))];
const addDays=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const range=(cells)=>`'${title}'!${cells}`;
const checkedDay=day=>new URL(leaveUrl(day)).searchParams.get('start');

function decode(records){
 return records.filter(cell=>typeof cell==='string'&&cell).flatMap(cell=>JSON.parse(cell));
}

function encode(members){
 const parts=[];
 let chunk=[],size=2;
 for(const member of members){
  const value=JSON.stringify(member);
  if(chunk.length&&size+value.length+1>40000){
   parts.push('['+chunk.join(',')+']');
   chunk=[];size=2;
  }
  chunk.push(value);size+=value.length+1;
 }
 if(chunk.length)parts.push('['+chunk.join(',')+']');
 if(parts.length>20)throw Error('departure_details_too_large');
 return parts;
}

async function run(){
 const now=jstTimestamp(new Date()),today=now.slice(0,10);
 const selected=process.env.DEPARTURE_RANGE||process.env.DEPARTURE_SNAPSHOT?.slice(0,10);
 if(!selected)throw Error('departure_range_missing');
 const [from,to=from,...extra]=selected.split(':');
 checkedDay(from);checkedDay(to);
 if(extra.length||from>to||to>today||to>addDays(from,30))throw Error('departure_range_invalid');
 const spreadsheetId=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
 if(!spreadsheetId)throw Error('departure_destination_missing');
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),
  scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth}).spreadsheets;
 const {data:metadata}=await sheets.get({spreadsheetId,fields:'sheets.properties(title,gridProperties(columnCount))'});
 let tab=metadata.sheets?.find(item=>item.properties.title===title)?.properties;
 if(!tab){
  await sheets.batchUpdate({spreadsheetId,requestBody:{requests:[
   {addSheet:{properties:{title,gridProperties:{columnCount:24,rowCount:1000,frozenRowCount:1}}}},
  ]}});
  tab={title,gridProperties:{columnCount:24}};
 }
 if(tab.gridProperties.columnCount<24)throw Error('departure_destination_invalid');
 const {data:existing}=await sheets.values.get({spreadsheetId,range:range('A1:D'),valueRenderOption:'UNFORMATTED_VALUE'});
 const existingRows=existing.values??[];
 if(!existingRows.length){
  await sheets.values.update({spreadsheetId,range:range('A1:X1'),valueInputOption:'RAW',requestBody:{values:[columns]}});
 }else if(!columns.slice(0,4).every((label,i)=>existingRows[0]?.[i]===label))throw Error('departure_headers_mismatch');
 const positions=new Map();
 existingRows.forEach((row,i)=>{if(i&&row[0])positions.set(row[0],i+1);});
 const days=[];
 for(let day=from;day<=to;day=addDays(day,1)){
  const index=positions.get(day);
  const observed=index?existingRows[index-1]?.[1]:null;
  if(!process.env.DEPARTURE_RANGE&&typeof observed==='string'&&observed.slice(0,13)===now.slice(0,13))continue;
  days.push(day);
 }
 let failures=0;
 for(let start=0;start<days.length;start+=5){
  const batch=days.slice(start,start+5);
  const known=new Map();
  const ranges=batch.filter(day=>positions.has(day)).map(day=>range(`E${positions.get(day)}:X${positions.get(day)}`));
  if(ranges.length){
   const {data}=await sheets.values.batchGet({spreadsheetId,ranges,valueRenderOption:'UNFORMATTED_VALUE'});
   for(const grid of data.valueRanges??[]){
    for(const [id,,,,paid] of decode(grid.values?.[0]??[]))if(typeof paid==='boolean')known.set(id,paid);
   }
  }
  const reports=[];
  for(const day of batch){
   try{
    const {data}=await axios.get(leaveUrl(day,'2'),{timeout:process.env.DEPARTURE_RANGE?60000:18000,maxRedirects:0,headers:{'User-Agent':'Mozilla/5.0'}});
    reports.push({day,members:parseDepartureRows(data,day)});
   }catch{
    failures++;
    console.warn(`Member departure report unavailable for ${day}.`);
   }
  }
  const ids=[...new Set(reports.flatMap(({members})=>members.map(member=>member.id)))].filter(id=>!known.has(id));
  const payments=await fetchMemberPaymentHistory(ids,today,process.env.ADMIN_DIGICAFE_USERNAME,process.env.ADMIN_DIGICAFE_PASSWORD);
  for(const {day,members} of reports){
   const observed=jstTimestamp(new Date());
   if(observed.slice(0,10)!==today)throw Error('departure_observation_day_changed');
   const details=members.map(({id,registrationDate,leftAt,voluntary})=>
    [id,registrationDate,leftAt,voluntary,known.get(id)??payments.get(id)??null])
    .sort((a,b)=>b[2].localeCompare(a[2])||a[0].localeCompare(b[0]));
   const voluntary=details.filter(member=>member[3]).length,forced=details.length-voluntary;
   const encoded=encode(details);
   const values=[[day,observed,voluntary,forced,...encoded,...Array(20-encoded.length).fill('')]];
   const index=positions.get(day);
   const requestBody={values};
   const options={spreadsheetId,valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',requestBody};
   const {data}=index?await sheets.values.update({...options,range:range(`A${index}:X${index}`)}):
    await sheets.values.append({...options,range:range('A1:X'),insertDataOption:'INSERT_ROWS'});
   const written=(data.updatedData??data.updates?.updatedData)?.values?.[0]??[];
   if(values[0].slice(0,4+encoded.length).some((value,i)=>value!==written[i]))throw Error('departure_readback_mismatch');
   console.log(JSON.stringify({departures:{day,observed,voluntary,forced,paymentKnown:details.filter(member=>member[4]!==null).length}}));
  }
 }
 if(failures)throw Error('departure_reports_incomplete');
}

run().catch(error=>{
 console.error('Member departures collection failed:',/^departure_[a-z_]+$/.test(error.message)?error.message:'source_or_storage_error');
 process.exitCode=1;
});
