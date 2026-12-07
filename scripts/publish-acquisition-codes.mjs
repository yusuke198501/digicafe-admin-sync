import {createRequire} from 'node:module';
import {DC_FIELDS,MEDIA,nonnegative,validDate} from './advertising-domain.mjs';

const {google}=createRequire(import.meta.url)('googleapis');
const spreadsheetId='1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU';
const headers=['日付','集客コード','仕入元','メディア','税抜広告費','費用の取得方法','ASP成果数','男性登録数','男性年齢確認数','初月課金額','取得日時'];
const mediaByCode=new Map(MEDIA.map(media=>[media.code,media]));

export function extraAcquisitionRecords(probe){
 const retained=new Set(['none','yahoo']);
 const eligible=probe.dc.rows.flatMap(({date,code,metrics})=>{
  if(!validDate(date)||date<probe.start||date>probe.end||typeof code!=='string'||!/^[a-z0-9_.-]{1,64}$/.test(code)||mediaByCode.has(code))return [];
  const values={};
  for(const key of ['maleRegistrations','maleVerified','revenue']){
   const reported=metrics[DC_FIELDS[key]];
   // DC's dash means no count in a reported cell. A missing metric stays blank.
   values[key]=nonnegative(reported)?reported:reported==='-'||reported==='－'?0:null;
  }
  if(Object.values(values).some(value=>value>0))retained.add(code);
  return Object.values(values).some(value=>value!==null)?
   [{date,code,...values,cost:null,costBasis:'unavailable',cv:null,fetchedAt:probe.fetchedAt}]:[];
 });
 return eligible.filter(row=>retained.has(row.code));
}

export async function publishAcquisitionCodes(month,records,credential){
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||!records.length||!credential)throw Error('Invalid acquisition feed settings');
 const title='_集客コード_'+month;
 const values=[headers,...records.map(record=>{
  const media=mediaByCode.get(record.code);
  if(record.date.slice(0,7)!==month||(!media&&(record.cost!==null||record.cv!==null||record.costBasis!=='unavailable')))
   throw Error('Unexpected acquisition record');
  return [record.date,record.code,media?.agency??'',media?.name??'',record.cost,record.costBasis,record.cv,
   record.maleRegistrations,record.maleVerified,record.revenue,record.fetchedAt];
 })];
 const auth=new google.auth.GoogleAuth({credentials:JSON.parse(credential),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 const sheets=google.sheets({version:'v4',auth});
 const metadata=await sheets.spreadsheets.get({spreadsheetId,fields:'sheets.properties'});
 const current=metadata.data.sheets?.map(sheet=>sheet.properties).find(sheet=>sheet.title===title);
 const requests=[];
 const rowCount=Math.max(1000,values.length);
 let sheetId=current?.sheetId;
 if(!current){
  const used=new Set(metadata.data.sheets?.map(sheet=>sheet.properties.sheetId));
  sheetId=1_700_000_000+Number(month.replace('-',''));
  while(used.has(sheetId))sheetId++;
  requests.push({addSheet:{properties:{sheetId,title,gridProperties:{rowCount,columnCount:headers.length,frozenRowCount:1}}}});
 }else{
  const rows=current.gridProperties.rowCount,columns=current.gridProperties.columnCount;
  const existing=(await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A1:K1`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0];
  if(existing?.length!==headers.length||existing.some((value,i)=>value!==headers[i]))throw Error('Unexpected acquisition sheet headers');
  if(rows<rowCount||columns<headers.length){
   requests.push({updateSheetProperties:{properties:{sheetId,gridProperties:{rowCount:Math.max(rows,rowCount),columnCount:Math.max(columns,headers.length)}},
    fields:'gridProperties(rowCount,columnCount)'}});
  }
 }
 const cell=value=>value==null?{}:{userEnteredValue:typeof value==='number'?{numberValue:value}:{stringValue:value}};
 // The feed owns only columns A:K. Clear outdated rows within that managed range in the same transaction.
 const endRowIndex=Math.max(rowCount,current?.gridProperties.rowCount??0);
 const rows=Array.from({length:endRowIndex},(_,i)=>({values:(values[i]??Array(headers.length).fill(null)).map(cell)}));
 requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex,startColumnIndex:0,endColumnIndex:headers.length},rows,fields:'userEnteredValue'}});
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests}});
 const readback=(await sheets.spreadsheets.values.get({spreadsheetId,range:`'${title}'!A1:K${endRowIndex}`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values;
 if(readback?.length!==values.length||values.some((row,i)=>row.some((value,j)=>(readback[i][j]??'')!==(value??''))))
  throw Error('Acquisition feed readback mismatch');
 console.log(JSON.stringify({source:'acquisition-codes',month,rows:records.length,readback:'verified'}));
}
