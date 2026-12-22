#!/usr/bin/env node
// Waits, read-only, for the owner to finish a sign-in or human check in the
// returns tab. Every 30 seconds it reads the tab's visible text (and any
// same-origin frames) through the OpenClaw browser CLI. It exits 0 once the
// checkpoint text, seen on the first read, is gone, so the agent's exec
// completion wakes the conversation without the owner sending a message.
// It never clicks, types or navigates.
//
// Usage: node wait-human-check.mjs <browserProfile> <tabLabel> "<checkpoint text>" [minutes]
// Exit: 0 cleared, 2 timed out, 3 tab unreadable, 4 text not on the page at
// the first read, 64 bad usage.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run=promisify(execFile);
const [profile,tab,phrase,minutes='20']=process.argv.slice(2);
const limit=Number(minutes);
const name=/^[A-Za-z0-9][\w.-]{0,63}$/;
const done=(status,code,extra={})=>{ console.log(JSON.stringify({status,...extra})); process.exit(code); };
if(!name.test(profile??'') || !name.test(tab??'') || typeof phrase!=='string' || !phrase.trim() ||
   phrase.length>120 || !(limit>0 && limit<=60)) done('usage',64);

// Curly and straight quotes, case and runs of whitespace compare equal.
const fold=s=>s.replace(/[‘’‚′]/g,"'").replace(/[“”„″]/g,'"')
  .replace(/\s+/g,' ').trim().toLowerCase();
const needle=fold(phrase);
// Fixed page function. The checkpoint text only ever enters as a JSON string literal.
const fn=`const fold=${fold.toString()};
const parts=[document.body ? document.body.innerText : ''];
for (const f of document.querySelectorAll('iframe')) { try { parts.push(f.contentDocument.body.innerText); } catch { /* cross-origin */ } }
return fold(parts.join(' ')).includes(${JSON.stringify(needle)});`;
const bin=process.env.RTS_OPENCLAW_BIN || 'openclaw';
const every=Number(process.env.RTS_POLL_MS) || 30000;
const deadline=Date.now()+limit*60000;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

let failures=0, seen=false;
for(;;) {
  let present;
  try {
    const {stdout}=await run(bin,['browser','--browser-profile',profile,'--json','evaluate','--target-id',tab,'--fn',fn],{timeout:30000});
    const reply=JSON.parse(stdout);
    if(reply.ok!==true || typeof reply.result!=='boolean') throw Error('unexpected');
    present=reply.result;
    failures=0;
  } catch {
    if(++failures>=3) done('unreadable',3);
  }
  if(present===true) seen=true;
  if(present===false) done(seen ? 'cleared' : 'not-found',seen ? 0 : 4);
  if(Date.now()+every>deadline) done('timeout',2,{minutes:limit});
  await sleep(every);
}
