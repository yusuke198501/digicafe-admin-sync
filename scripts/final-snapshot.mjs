export function finalSnapshotTimestamp(now) {
  const day=new Date(now.slice(0,10)+'T00:00:00Z');
  day.setUTCDate(day.getUTCDate()-1);
  return day.toISOString().slice(0,10)+' 23:59:59';
}
export function isFinalSnapshotRun(now) {
  return now.slice(11,13)==='00' && Number(now.slice(14,16))>=10 && Number(now.slice(14,16))<15;
}
export function isFinalSnapshotRetry(now) {
  const minute=Number(now.slice(14,16));
  return now.slice(11,13)==='00' && minute>=15 && minute<30;
}
export async function saveFinalSnapshot(sheets,spreadsheetId,timestamps,row) {
  const exact=timestamps.findIndex(r=>String(r[0])===row[0]);
  const next=timestamps.findIndex(r=>String(r[0])>row[0]);
  const index=exact>=0?exact:next>=0?next:timestamps.length;
  const rowNumber=index+2, sheetId=1467610996;
  const width=Math.max(31,row.length);
  let n=width, endColumn="";
  while(n){n--;endColumn=String.fromCharCode(65+n%26)+endColumn;n=Math.floor(n/26);}
  const range="'シート8'!A"+rowNumber+':'+endColumn+rowNumber;
  if(exact<0 && next>=0) {
    const cells=row.map(value=>{
      if(value==null)return {};
      if(typeof value==='number')return {userEnteredValue:{numberValue:value}};
      if(typeof value==='boolean')return {userEnteredValue:{boolValue:value}};
      return {userEnteredValue:{stringValue:value}};
    });
    // Insert and set the timestamp together so an interrupted response cannot leave a blank row.
    await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
      {insertDimension:{range:{sheetId,dimension:'ROWS',startIndex:rowNumber-1,endIndex:rowNumber},inheritFromBefore:true}},
      {copyPaste:{source:{sheetId,startRowIndex:rowNumber-2,endRowIndex:rowNumber-1,startColumnIndex:0,endColumnIndex:width},destination:{sheetId,startRowIndex:rowNumber-1,endRowIndex:rowNumber,startColumnIndex:0,endColumnIndex:width},pasteType:'PASTE_FORMAT'}},
      {updateCells:{start:{sheetId,rowIndex:rowNumber-1,columnIndex:0},rows:[{values:cells}],fields:'userEnteredValue'}},
    ]}});
    return {data:{updates:{updatedRange:range}}};
  }
  const saved=await sheets.spreadsheets.values.update({
    spreadsheetId,range,valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',
    requestBody:{values:[row]},
  });
  return {data:{updates:{updatedRange:range,updatedData:saved?.data?.updatedData}}};
}
