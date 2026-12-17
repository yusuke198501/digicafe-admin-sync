import {google} from 'googleapis';

const book=process.env.DC_MEMBER_DETAILS_SPREADSHEET_ID;
const auth=new google.auth.GoogleAuth({
 credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),
 scopes:['https://www.googleapis.com/auth/spreadsheets.readonly'],
});
const sheets=google.sheets({version:'v4',auth});
try {
 const {data:meta}=await sheets.spreadsheets.get({spreadsheetId:book,fields:'spreadsheetId,sheets.properties'});
 const tab=meta.sheets.find(sheet=>sheet.properties.title==='2026-12');
 const range="'2026-12'!A1:H"+tab.properties.gridProperties.rowCount;
 const [{data:a},{data:b}]=await Promise.all([
  sheets.spreadsheets.values.batchGet({spreadsheetId:book,ranges:[range],valueRenderOption:'UNFORMATTED_VALUE'}),
  sheets.spreadsheets.values.get({spreadsheetId:book,range,valueRenderOption:'UNFORMATTED_VALUE'}),
 ]);
 const grid=a.valueRanges[0].values;
 const markers=grid.slice(1).filter(row=>row[2]==null||row[2]==='');
 const totals=markers.reduce((sum,row)=>sum+row[7],0);
 const matches=JSON.stringify(grid)===JSON.stringify(b.values);
 console.log(JSON.stringify({metadata:true,batchMatchesRange:matches,coverage:markers.length,
  countMatches:totals===grid.length-1-markers.length,markerBlankType:markers[0]?.[2]===null?'null':typeof markers[0]?.[2],
  markerCountType:typeof markers[0]?.[7]}));
 if(!matches||totals!==grid.length-1-markers.length)process.exitCode=1;
} catch(error) {
 console.error(JSON.stringify({verified:false,code:error?.response?.status??error?.code??'unknown'}));
 process.exitCode=1;
}
