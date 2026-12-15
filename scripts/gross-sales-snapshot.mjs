const sheet = "'シート8'!";
export const grossSalesHeader = 'グロス売上（スポンサー決済込み）';

export async function saveGrossSales(sheets, spreadsheetId, width, entries) {
  if (!entries.length) return;
  if(entries.some(([row,amount])=>!Number.isSafeInteger(row)||row<2||!Number.isSafeInteger(amount)||amount<0))
    throw Error('グロス売上の行番号または金額を確認できません。');
  const values = sheets.spreadsheets.values;
  if (width < 103) {
    await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
      {appendDimension:{sheetId:1467610996,dimension:'COLUMNS',length:103-width}},
    ]}});
  }
  const currentHeader=(await values.get({spreadsheetId,range:sheet+'CY1',valueRenderOption:'UNFORMATTED_VALUE'})).data.values?.[0]?.[0];
  if (currentHeader !== grossSalesHeader) {
    const column = (await values.get({spreadsheetId,range:sheet+'CY1:CY',valueRenderOption:'UNFORMATTED_VALUE'})).data.values ?? [];
    if (column.some(row=>row.some(value=>value!==''&&value!=null))) throw Error('グロス売上の保存先を確認できません。');
    await values.update({spreadsheetId,range:sheet+'CY1',valueInputOption:'RAW',requestBody:{values:[[grossSalesHeader]]}});
  }
  const data=entries.map(([row,amount])=>({range:sheet+'CY'+row,values:[[amount]]}));
  const response=await values.batchUpdate({spreadsheetId,requestBody:{
    valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',data,
  }});
  if(response.data.responses?.length!==entries.length||entries.some(([,amount],i)=>response.data.responses[i]?.updatedData?.values?.[0]?.[0]!==amount))
    throw Error('グロス売上の書き込み後の照合に失敗しました。');
}
