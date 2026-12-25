import {DC_FIELDS,MEDIA} from './advertising-domain.mjs';
import {adCodeMetricKey,parseAdCodeDailyValues} from './dc-daily-parsers.js';

export const CODE_SNAPSHOT_HEADER='集客コード別30分実績';
export const MONTH_AGE_HEADERS=['当月登録者数（年確集計）','当月登録者の年確数'];
const trackedCodes=[{code:'none',name:''},{code:'yahoo',name:''},...MEDIA];

export function acquisitionRegistrationUrl(date){
 const url=new URL('https://log.digicafe.jp/partner/ad/code');
 url.search=new URLSearchParams({category:'1',sex:'0',registed_at_start:date,registed_at_end:date,search:'',keywords:'',term:'d',sum:'集計'});
 return url.href;
}

export function parseAcquisitionRegistrations(html,date){
 const source=parseAdCodeDailyValues(html,new Date(date));
 const read=(code,metric)=>{
  const value=source.get(adCodeMetricKey(code,metric));
  if(Number.isSafeInteger(value)&&value>=0)return value;
  return value==='-'||value==='－'?0:null;
 };
 return Object.fromEntries(trackedCodes.flatMap(({code})=>{
  const counts=[read(code,DC_FIELDS.maleRegistrations),read(code,DC_FIELDS.maleVerified)];
  return counts.some(count=>count!==null)?[[code,counts]]:[];
 }));
}

export async function enableMonthAgeColumns(sheets,spreadsheetId,width,labels){
 const sheetId=1467610996;
 if(width>=85){
  const columns=labels??(await sheets.spreadsheets.values.get({spreadsheetId,range:"'シート8'!CF1:CG1",valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0]??[];
  return MONTH_AGE_HEADERS.every((label,i)=>columns[i]===label);
 }
 if(width!==83)return false;
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
  {appendDimension:{sheetId,dimension:'COLUMNS',length:2}},
  {updateCells:{start:{sheetId,rowIndex:0,columnIndex:83},rows:[{values:MONTH_AGE_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
 ]}});
 return true;
}

export async function enableAcquisitionCodeColumn(sheets,spreadsheetId,width,labels){
 if(width<82)return false;
 const sheetId=1467610996,title="'シート8'";
 if(width>=83){
  const columns=labels??(await sheets.spreadsheets.values.get({spreadsheetId,range:`${title}!CE1`,valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0]??[];
  return columns[0]===CODE_SNAPSHOT_HEADER;
 }
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
  {appendDimension:{sheetId,dimension:'COLUMNS',length:1}},
  {updateCells:{start:{sheetId,rowIndex:0,columnIndex:82},rows:[{values:[{userEnteredValue:{stringValue:CODE_SNAPSHOT_HEADER}}]}],fields:'userEnteredValue'}},
 ]}});
 return true;
}

export async function collectCodeBilling(fetchCode,{deadline=Date.now()+85_000}={}){
 const results={};
 const codes=trackedCodes.map(media=>media.code);
 let index=0;
 await Promise.all(Array.from({length:4},async()=>{
  while(index<codes.length&&Date.now()<deadline){
   const code=codes[index++];
   try{results[code]=await fetchCode(code,Math.min(8000,Math.max(1,deadline-Date.now())));}
   catch{ /* A failed code stays absent, without affecting the other codes. */ }
  }
 }));
 return results;
}

export function codeSnapshotCell(byCode,billing,registration){
 const values=trackedCodes.flatMap(({code,name})=>{
  const clicks=byCode?.[code]??null;
  const [payers=null,amount=null]=billing?.[code]??[];
  const [registered=null,verified=null]=registration?.[code]??[];
  const counts=[clicks,payers,amount,registered,verified];
  return counts.some(count=>count!==null)?[[code,name,...counts]]:[];
 });
 return values.length?JSON.stringify(values):'';
}
