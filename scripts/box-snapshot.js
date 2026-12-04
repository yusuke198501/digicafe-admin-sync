import {parseBoxUnread,parseBoxActivity,parseBoxAccount} from './box-unread.js';

export const SNAPSHOT_BOXES=['A','B','C','E','H','I','J','M','Q'];
// Preserve AH:AS. New boxes append send/receive/unread triplets at AT:BH.
export function boxSnapshotValues(html,options={}) {
 const results=SNAPSHOT_BOXES.map(box=>{
  let unread='',activity=['',''],account='';
  try{unread=parseBoxUnread(html,{...options,boxes:[box]}).counts[0];}catch{}
  try{activity=parseBoxActivity(html,{...options,boxes:[box]}).activity;}catch{}
  try{account=parseBoxAccount(html,box,options).account;}catch{}
  return {box,unread,activity,account};
 });
 return [...results.slice(0,4).map(r=>r.unread),...results.slice(0,4).flatMap(r=>r.activity),...results.slice(4).flatMap(r=>[...r.activity,r.unread]),...results.map(r=>r.account)];
}
