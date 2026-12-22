import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const script=fileURLToPath(new URL('./skills/return-to-sender/wait-human-check.mjs',import.meta.url));
// A fake `openclaw` that runs the watcher's real page function against one
// scripted page per call ({text, frames}) and logs its arguments.
// 'fail' exits 1; a raw string starting with '{' or 'not' is printed as-is.
function fake(t,pages) {
  const dir=mkdtempSync(join(tmpdir(),'rts-human-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'pages.json'),JSON.stringify(pages));
  const bin=join(dir,'openclaw');
  writeFileSync(bin,`#!/usr/bin/env node
const fs=require('fs'),p=${JSON.stringify(dir)};
const argv=process.argv.slice(2);
fs.appendFileSync(p+'/calls.log',JSON.stringify(argv)+'\\n');
const n=fs.readFileSync(p+'/calls.log','utf8').trim().split('\\n').length;
const pages=JSON.parse(fs.readFileSync(p+'/pages.json','utf8'));
const page=pages[Math.min(n,pages.length)-1];
if(page==='fail') process.exit(1);
if(typeof page==='string') { process.stdout.write(page); process.exit(0); }
const frame=t=>({get contentDocument(){ if(t===null) throw Error('cross-origin'); return {body:{innerText:t}}; }});
const document={body:{innerText:page.text},querySelectorAll:()=>(page.frames||[]).map(frame)};
const result=new Function('document',argv[argv.indexOf('--fn')+1])(document);
process.stdout.write(JSON.stringify({ok:true,result}));
`);
  chmodSync(bin,0o755);
  const calls=()=>readFileSync(join(dir,'calls.log'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
  return {bin,calls};
}
const go=(bin,args,poll=20)=>new Promise(res=>execFile(process.execPath,[script,...args],
  {env:{...process.env,RTS_OPENCLAW_BIN:bin,RTS_POLL_MS:String(poll)}},(e,stdout)=>res({code:e?e.code:0,out:JSON.parse(stdout.trim())})));
const check={text:'Let’s  confirm\nyou are human'}, home={text:'Hello, Sam  Returns & Orders'};

test('exits 0 only after the text was seen and is gone; read-only argv on the labeled tab',async t=>{
  const {bin,calls}=fake(t,[check,check,home]);
  const r=await go(bin,['sample-amazon','returns',"Let's confirm you are human"]);
  assert.deepEqual([r.code,r.out.status],[0,'cleared']);
  const c=calls();
  assert.equal(c.length,3);
  for(const args of c) {
    assert.deepEqual(args.slice(0,8),['browser','--browser-profile','sample-amazon','--json','evaluate','--target-id','returns','--fn']);
    assert.equal(args.length,9);
  }
});

test('text missing on the first read exits 4, never "cleared"',async t=>{
  const {bin,calls}=fake(t,[home]);
  const r=await go(bin,['sample-amazon','returns','Solve this puzzle']);
  assert.deepEqual([r.code,r.out.status],[4,'not-found']);
  assert.equal(calls().length,1);
});

test('curly quotes, case and whitespace match; same-origin frame text counts; cross-origin frames are skipped',async t=>{
  let {bin}=fake(t,[check,home]);
  assert.equal((await go(bin,['sample-amazon','returns','LET\'S CONFIRM YOU ARE HUMAN'])).code,0);
  ({bin}=fake(t,[{text:"Let's confirm you are human"},home]));
  assert.equal((await go(bin,['sample-amazon','returns','Let\u2019s confirm\u00a0you are human'])).code,0);
  ({bin}=fake(t,[{text:'Amazon',frames:[null,'Solve this puzzle']},{text:'Amazon',frames:[null,'']}]));
  assert.equal((await go(bin,['sample-amazon','returns','solve this puzzle'])).code,0);
});

test('times out with exit 2 when the check stays',async t=>{
  const {bin}=fake(t,[check]);
  const r=await go(bin,['sample-amazon','returns','confirm you are human','0.002'],40);
  assert.deepEqual([r.code,r.out.status],[2,'timeout']);
});

test('exits 3 after three unreadable polls in a row; one bad read is tolerated',async t=>{
  let {bin}=fake(t,['fail','fail','fail']);
  assert.equal((await go(bin,['sample-amazon','returns','human'])).code,3);
  ({bin}=fake(t,['fail','not json',check,home]));
  assert.deepEqual((await go(bin,['sample-amazon','returns','human'])).out.status,'cleared');
  ({bin}=fake(t,['{"ok":false}','{"ok":true,"result":"yes"}','fail']));
  assert.equal((await go(bin,['sample-amazon','returns','human'])).code,3);
});

test('rejects bad arguments; checkpoint text cannot change the page function',async t=>{
  const {bin,calls}=fake(t,[{text:'");alert(1);(" here'},home]);
  for(const args of [[],['sample-amazon'],['bad profile','returns','x'],['--json','returns','x'],['sample-amazon','-h','x'],
    ['sample-amazon','returns',' '],['sample-amazon','returns','x'.repeat(121)],['sample-amazon','returns','x','0'],
    ['sample-amazon','returns','x','61'],['sample-amazon','returns','x','soon']])
    assert.equal((await go(bin,args)).code,64);
  const r=await go(bin,['sample-amazon','returns','");alert(1);("','0.01']);
  assert.equal(r.code,0);
  assert.ok(calls().at(-1)[8].includes('.includes('+JSON.stringify('");alert(1);("')+')'));
});
