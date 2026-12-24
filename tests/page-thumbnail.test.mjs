import test from 'node:test';
import assert from 'node:assert/strict';
import {ownFile,xmlText,xmlName} from '../public/page-thumbnail.js';

const page='https://home.example/preview/ticket.sign/report.html';

test('a page preview reads only files in the page\'s own folder',()=>{
  assert.equal(ownFile('css/a.css?v=2',page),'https://home.example/preview/ticket.sign/css/a.css?v=2');
  assert.equal(ownFile('./图 1.png',page),'https://home.example/preview/ticket.sign/%E5%9B%BE%201.png');
  for(const other of ['https://cdn.example.com/b.css','//cdn.example.com/b.css','/assets/index.css','/api/state','../other.sign/a.png','%2e%2e/a.png','..%2fa.png','a/../../b.png','\\\\cdn.example.com\\b.css','data:text/css,p{}','javascript:1','http://['])
    assert.equal(ownFile(other,page),null,other);
});

test('markup that XML cannot hold is taken out, the rest is kept',()=>{
  assert.equal(xmlText('季度\u0000\u000b\uffff报告\n\t<p>'),'季度报告\n\t<p>');
  for(const name of ['class','data-id','aria-label','viewBox','x_1'])assert.equal(xmlName(name),true,name);
  for(const name of ['@click',':class','v-on:click','x-on:click.prevent','#ref','1a','a"b'])assert.equal(xmlName(name),false,name);
});
