import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from './plan.mjs';

const day=Date.parse('2030-01-01');
const free={location:'North',feeCents:0,refund:'original',refundCents:2499,deadline:'2099-01-10',printer:false,boxless:true};
const west={...free,location:'West'};
const row=(label,offers=[free])=>({label,offers,fullCents:2499});
test('fewest safe stops, then packing and location tie breaks, deadline order',()=>{
  const batch=[row('Jacket',[free,{...west,boxless:false}]),row('Shoes',[{...west,deadline:'2030-01-04'}])];
  const result=plan(batch,{locations:['North','West']},day);
  assert.deepEqual(result.packing.map(x=>[x.label,x.location]),[['Shoes','West'],['Jacket','West']]);
  assert.equal(result.expectedCents,4998);
  assert.equal(result.submitted,false);
  assert.equal(plan([row('Shoes',[free,west])],{locations:['West','North']},day).packing[0].location,'West');
  assert.equal(plan(batch.slice(0,1),{locations:['West','North']},day).packing[0].location,'North');
});
test('never promote a fee, credit, shortfall, missing field, expired date, unavailable stop or printer',()=>{
  for(const change of [{feeCents:1},{refundCents:0},{refundCents:2498},{feeCents:undefined},
    {refund:'credit'},{refund:'replacement'},{deadline:'2029-12-31'},{deadline:'2030-02-30'},
    {boxless:undefined},{printer:true},{location:'West'}]) {
    const result=plan([row('Shoes',[{...free,...change}]),row('Jacket')],{locations:['North']},day);
    assert.deepEqual(result.packing.map(x=>x.label),['Jacket']);
    assert.equal(result.held[0].position,1);
    assert.equal(result.expectedCents,2499);
  }
});
test('ambiguous labels, missing amounts, oversized batches and injected metadata',()=>{
  assert.equal(plan([row('Jacket'),row('jacket'),{label:'Shoes'}],{},day).packing.length,0);
  assert.throws(()=>plan(Array(11).fill(row('Jacket'))));
  assert.doesNotMatch(JSON.stringify(plan([row('Jacket',[{...free,private:'HIDDEN'}])],{},day)),/HIDDEN/);
});
test('fallback: saved locations rank first, then any other free option; never a fee or wrong refund',()=>{
  const north={...free,boxless:false};
  assert.equal(plan([row('Shoes',[west])],{locations:['North']},day).held.length,1);
  const fallback=plan([row('Shoes',[west])],{locations:['North'],fallbackToAnyFree:true},day);
  assert.deepEqual(fallback.packing.map(x=>[x.location,x.fallback]),[['West',true]]);
  assert.equal(plan([row('Shoes',[free])],{locations:['North'],fallbackToAnyFree:true},day).packing[0].fallback,false);
  assert.equal(plan([row('Shoes',[west])],{},day).packing[0].fallback,false);
  assert.equal(fallback.preferences.fallbackToAnyFree,true);
  // A saved stop that needs a box still beats an unsaved boxless one.
  assert.equal(plan([row('Shoes',[west,north])],{locations:['North'],fallbackToAnyFree:true},day).packing[0].location,'North');
  // Fewest stops still comes first: one unsaved stop beats a saved one plus another.
  const batch=[row('Jacket',[free,west]),row('Shoes',[west])];
  assert.deepEqual(plan(batch,{locations:['North'],fallbackToAnyFree:true},day).packing.map(x=>x.location),['West','West']);
  for(const change of [{feeCents:799},{refund:'credit'},{refund:'replacement'},{refundCents:2000},{printer:true},{deadline:'2029-12-31'}])
    assert.equal(plan([row('Shoes',[{...west,...change}])],{locations:['North'],fallbackToAnyFree:true},day).held.length,1);
  assert.throws(()=>plan([],{locations:['North'],fallbackToAnyFree:'yes'},day));
});
