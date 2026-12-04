import {SNAPSHOT_BOXES} from './box-snapshot.js';

export const AGED_UNREAD_URL='https://log.digicafe.jp/admin/backend/marketing?action=get_count_unread';

function parseCount(value){
 const number=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
 return Number.isSafeInteger(number)&&number>=0?number:null;
}

export function parseAgedUnread(data){
 const response=typeof data==='string'?JSON.parse(data):data;
 const body=typeof response?.body==='string'?JSON.parse(response.body):response?.body;
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('BOX未読の応答形式を確認できません。');
 const values=SNAPSHOT_BOXES.map(box=>{
  const entry=Object.hasOwn(body,box)?body[box]:null;
  const aged=parseCount(entry?.over_24h);
  const total=parseCount(entry?.total);
  return aged!==null&&total!==null&&aged<=total?aged:'';
 });
 if(values.every(value=>value===''))throw Error('24時間以上のBOX未読数を確認できません。');
 return values;
}
