import assert from 'node:assert/strict';
import {test} from 'node:test';
import {includeDepartedDeposits,reconcileDeposits} from './deposit-cohort-snapshot.mjs';

test('restores deposits using the registration month relative to the payment date',()=>{
 const amounts={currentMonth:247880,previousMonth:161980,existing:1053350,recent:409860,total:1463210};
 const payments=[3300,11000,11000].map(amount=>({uid:'1',stamp:'2026-12-15 08:15:00',amount}));
 const restored=includeDepartedDeposits(amounts,'2026-12-15',payments,[
  {id:'1',registrationDate:'2026-12-03',leftAt:'2026-12-16 01:00:00'},
 ]);
 assert.deepEqual(restored,{currentMonth:273180,previousMonth:161980,existing:1053350,recent:435160,total:1488510});
 const other=includeDepartedDeposits(amounts,'2026-12-15',[
  {uid:'2',stamp:'2026-12-15 11:00:00',amount:1000},{uid:'3',stamp:'2026-12-15 11:00:00',amount:2000},
 ],[{id:'2',registrationDate:'2026-11-30',leftAt:'2026-12-16 01:00:00'},
  {id:'3',registrationDate:'2026-10-31',leftAt:'2026-12-16 01:00:00'}]);
 assert.equal(other.previousMonth,162980);
 assert.equal(other.existing,1055350);
 assert.throws(()=>includeDepartedDeposits(amounts,'2026-12-15',payments,[]));
});

test('reconciles ledger entries through a later departure report without duplicate charges',async()=>{
 const day='2026-12-15',today='2026-12-16';
 const amounts={currentMonth:500,previousMonth:0,existing:0,recent:500,total:500};
 const report={payers:1,amount:500,html:'<table><tr><th>ユーザID</th><th>金額</th></tr><tr><td>11</td><td>500</td></tr></table>'};
 const ledger=[
  {uid:'11',stamp:day+' 09:00:00',amount:500,departed:true},
  {uid:'12',stamp:day+' 10:00:00',amount:700,departed:true},
 ];
 const restored=await reconcileDeposits({amounts,report},ledger,day,today,async date=>
  date===today?[{id:'12',registrationDate:'2026-12-14',leftAt:today+' 14:03:15'}]:[]);
 assert.equal(restored.currentMonth,1200);
 assert.equal(restored.total,1200);
});
