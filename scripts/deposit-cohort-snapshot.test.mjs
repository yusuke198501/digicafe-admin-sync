import assert from 'node:assert/strict';
import {test} from 'node:test';
import {includeDepartedDeposits} from './deposit-cohort-snapshot.mjs';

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
