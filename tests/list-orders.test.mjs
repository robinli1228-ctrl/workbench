import test from 'node:test';
import assert from 'node:assert/strict';
import {ListOrders} from '../src/list-orders.mjs';

const memory=()=>{const rows=new Map([['projects/p1',{id:'p1'}]]);return {
  get:(kind,id)=>rows.get(`${kind}/${id}`)||null,put:(kind,value)=>rows.set(`${kind}/${value.id}`,value),
  list:kind=>[...rows].filter(([key])=>key.startsWith(`${kind}/`)).map(([,value])=>value)};};

test('one order per list: a drag merges into the current order and gives a new stamp', () => {
  const db=memory(),orders=new ListOrders(db,{now:()=>100});
  assert.deepEqual(orders.read(),{stamp:0,orders:{}});
  assert.deepEqual(orders.move({scope:'projects',before:['a','b','c'],after:['c','a','b']}),{stamp:100,orders:{projects:['c','a','b']}});
  // A page that has not seen the change, or hides some entries, moves only what it showed.
  assert.deepEqual(orders.move({scope:'projects',before:['a','b'],after:['b','a']}),{stamp:101,orders:{projects:['c','b','a']}});
  assert.equal(new ListOrders(db,{now:()=>100}).stamp(),101,'the stamp survives a restart');
});

test('only known lists and complete drags are taken', () => {
  const db=memory(),orders=new ListOrders(db);
  for(const scope of ['roles:gone','roles:','queue',null,undefined])assert.throws(()=>orders.move({scope,before:['a','b'],after:['b','a']}),/Unknown list/);
  for(const after of [[],['a'],['a','x'],null])assert.throws(()=>orders.move({scope:'projects',before:['a','b'],after}),/same entries/);
  assert.throws(()=>orders.move(null),/Unknown list/);
  orders.move({scope:'roles:p1',before:['r1','r2'],after:['r2','r1']});
  assert.equal(db.get('listOrders','roles:p1').projectId,'p1');
});

test('a computer hands over its orders once; Home keeps what it already has', () => {
  const orders=new ListOrders(memory(),{now:()=>7});
  const view=orders.seed({orders:{projects:['b','a','b',5,''],'native-sessions':['n/claude/1'],'roles:gone':['x'],'roles:p1':[]}});
  assert.deepEqual(view.orders,{projects:['b','a'],'native-sessions':['n/claude/1']});
  assert.deepEqual(orders.seed({orders:{projects:['a','b']}}).orders.projects,['b','a']);
  assert.deepEqual(orders.seed(null).orders.projects,['b','a']);
});
