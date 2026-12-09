import test from 'node:test';
import assert from 'node:assert/strict';
import {indexRuns, historyPage, boundedBootValue} from '../public/render-budget.js';
test('run index sorts without changing source and keeps discussion runs',()=>{
 const runs=[{id:'a',taskId:'t',createdAt:'2020-01-01'},{id:'b',taskId:'t',createdAt:'2021-01-01',discussionDeliveryId:'d'}];
 assert.deepEqual(indexRuns(runs).get('t').map(r=>r.id),['b','a']);assert.equal(runs[0].id,'a');
});
test('history page is bounded but retains selected older task',()=>{
 const tasks=Array.from({length:100},(_,i)=>({id:String(i),projectId:'p',createdAt:new Date(i*1000).toISOString()}));
 const p=historyPage(tasks,'p',50,'0');assert.equal(p.rows.length,51);assert.equal(p.hasMore,true);assert.equal(p.rows.at(-1).id,'0');assert.equal(historyPage(tasks,'p',100).hasMore,false);
});
test('large history cache is partial; active tasks and all their runs survive',()=>{
 const tasks=Array.from({length:100},(_,i)=>({id:String(i),status:'succeeded',createdAt:new Date(i*1000).toISOString()}));tasks.push({id:'live',status:'running'});
 const runs=tasks.map(t=>({id:'r'+t.id,taskId:t.id,status:t.status,text:'x'.repeat(1000)}));runs.push({id:'old-live',taskId:'live',status:'succeeded'});
 const value={cursor:'v1',projectId:'p',state:{tasks,runs,roles:[{id:'role'}]}};
 const result=boundedBootValue('state',value,20000);assert.ok(result);assert.equal(result.cursor,null);assert.equal(result.partial,true);assert.ok(result.state.tasks.some(t=>t.id==='live'));assert.ok(result.state.runs.some(r=>r.id==='old-live'));assert.deepEqual(result.state.roles,value.state.roles);assert.equal(value.cursor,'v1');
});
test('oversized required config is dropped and no toJSON is invoked during budget check',()=>{
 let calls=0;const value={settings:{text:'x'.repeat(10000),toJSON(){calls++;return {};}}};assert.equal(boundedBootValue('state',{state:value},100),null);assert.equal(calls,0);
 const state={cursor:'v',state:{tasks:[],runs:[],settings:{text:'x'.repeat(1000)}}};assert.equal(boundedBootValue('state',state,100),null);
});
test('small complete cache preserves cursor',()=>{const v={cursor:'x',state:{tasks:[],runs:[]}};assert.equal(boundedBootValue('state',v),v);});
test('one million Chinese characters in 80 room messages remain cacheable',()=>{
 const value={messages:Array.from({length:80},(_,i)=>({id:String(i),text:'文'.repeat(12500)}))};
 assert.equal(boundedBootValue('room:p',value),value);
});
test('ID lookup reuses immutable arrays and preserves first matching row',async()=>{
 const {rowIndex}=await import('../public/render-budget.js');const a={id:'x',text:'first'},b={id:'x',text:'second'},rows=[a,b];
 assert.equal(rowIndex(rows).get('x'),a);assert.equal(rowIndex(rows),rowIndex(rows));assert.equal(rowIndex([b]).get('x'),b);assert.equal(rowIndex().size,0);
});
