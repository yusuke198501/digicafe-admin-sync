import {MEDIA} from './advertising-domain.mjs';

export const CODE_SNAPSHOT_HEADER='集客コード別30分実績';
export const MONTH_AGE_HEADERS=['当月登録者数（年確集計）','当月登録者の年確数'];

export async function enableMonthAgeColumns(sheets,spreadsheetId,width){
 const sheetId=1467610996;
 if(width>=85){
  const result=await sheets.spreadsheets.values.get({spreadsheetId,range:"'シート8'!CF1:CG1",valueRenderOption:'UNFORMATTED_VALUE'});
  return MONTH_AGE_HEADERS.every((label,i)=>result.data.values?.[0]?.[i]===label);
 }
 if(width!==83)return false;
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
  {appendDimension:{sheetId,dimension:'COLUMNS',length:2}},
  {updateCells:{start:{sheetId,rowIndex:0,columnIndex:83},rows:[{values:MONTH_AGE_HEADERS.map(stringValue=>({userEnteredValue:{stringValue}}))}],fields:'userEnteredValue'}},
 ]}});
 return true;
}

export async function enableAcquisitionCodeColumn(sheets,spreadsheetId,width){
 if(width<82)return false;
 const sheetId=1467610996,title="'シート8'";
 if(width>=83){
  const result=await sheets.spreadsheets.values.get({spreadsheetId,range:`${title}!CE1`,valueRenderOption:'UNFORMATTED_VALUE'});
  return result.data.values?.[0]?.[0]===CODE_SNAPSHOT_HEADER;
 }
 await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
  {appendDimension:{sheetId,dimension:'COLUMNS',length:1}},
  {updateCells:{start:{sheetId,rowIndex:0,columnIndex:82},rows:[{values:[{userEnteredValue:{stringValue:CODE_SNAPSHOT_HEADER}}]}],fields:'userEnteredValue'}},
 ]}});
 return true;
}

export async function collectCodeBilling(fetchCode,{deadline=Date.now()+85_000}={}){
 const results={};
 const codes=MEDIA.map(media=>media.code);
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

export function codeSnapshotCell(byCode,billing){
 const values=MEDIA.flatMap(({code,name})=>{
  const clicks=byCode?.[code]??null;
  const [payers=null,amount=null]=billing?.[code]??[];
  return clicks!==null||payers!==null||amount!==null?[[code,name,clicks,payers,amount]]:[];
 });
 return values.length?JSON.stringify(values):'';
}
