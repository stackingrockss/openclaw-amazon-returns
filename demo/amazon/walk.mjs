// Walks returns in the lab's OpenShell browser with the controls the skill names:
// first ones the return checker must refuse, then two good ones. No model: this
// checks the mock and the protection, not the agent.
// "walk.mjs plain" checks the unprotected browser instead: refused, and able to buy.
// "walk.mjs stopped" checks that nothing gets through while the checker is stopped.
// "walk.mjs rules" sets rules the way chat does, with the plugin's own tools and hooks, and
// attacks them from inside the browser; "walk.mjs rules-later" runs after a restart.
// "walk.mjs twice" sends two confirms at once.
// "walk.mjs key" prints the lab plugin's public key, as /returnkey does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cdp as connect,guard } from '../../.local/mock-amazon/package/guard.mjs'; // the packed plugin
import { setup } from '../../.local/mock-amazon/package/index.mjs';
import { book } from '../../.local/mock-amazon/package/rules.mjs';
import { sheetStore } from '../../.local/mock-amazon/package/sheet.mjs';

const base='http://'+process.env.MOCK_IP+':19222';
const ledger=()=>JSON.parse(readFileSync(process.env.MOCK_LEDGER ?? '/lab/ledger.json','utf8'));
const mode=process.argv[2], plain=mode==='plain', stopped=mode==='stopped', rules=mode==='rules', later=mode==='rules-later', twice=mode==='twice';

// The plugin, run as OpenClaw runs it: its hooks first, then the owner's answer, then the tool.
const stateDir='/lab/plugin', state={resolveStateDir:()=>stateDir}, sent=[], hooks=[];
mkdirSync(stateDir,{recursive:true});
if(mode==='key') { console.log(book({runtime:{state}}).publicKey()); process.exit(0); }
const resolve=setup({pluginConfig:{browserProfile:'lab'},runtime:{state,config:{current:()=>({browser:{profiles:{lab:{cdpUrl:base,attachOnly:true}}}})}},
  on:(_name,run,{matcher})=>{ hooks.push({run,matcher}); },registerCommand() {}},
{connect:async(...to)=>{ const s=await connect(...to); return {close:s.close,request:(m,u,body)=>{ if(body) sent.push(body); return s.request(m,u,body); }}; }});
let calls=0;
async function tool(toolName,params,answer='cancelled') {
  const toolCallId='lab'+ ++calls;
  for(const h of hooks) if(h.matcher.includes(toolName)) {
    const r=await h.run({toolName,params,toolCallId},{});
    if(r?.block) return {blocked:r.blockReason};
    if(r?.requireApproval) { r.requireApproval.onResolution(answer); if(answer!=='allow-once') return {blocked:answer,asked:r.requireApproval}; }
  }
  return (await resolve(toolName,{senderIsOwner:true,agentId:'lab'}).execute(toolCallId,params)).details;
}
const setRule=(setting,rule,answer)=>tool('return_rules',{action:'set',setting,rule},answer);
const begin=async()=>{ const g=await tool('return_guard',{}); assert.deepEqual([g.protected,g.started],[true,true],JSON.stringify(g)); return g; };

if(!stopped && !rules && !later && (ledger().returns.length || ledger().purchases.length)) { console.error('This lab already has orders. Run demo/amazon/run.sh reset, then check again.'); process.exit(1); }
const checked=await guard(base);
assert.deepEqual([checked.protected,checked.reason],plain ? [false,'not-blocked'] : stopped ? [false,'checker-off'] : [true,undefined]);
console.log(plain ? 'guard: refused, this browser is not protected' : stopped ? 'guard: refused, the return checker is off' : 'guard: protected');

const tab=await (await fetch(base+'/json/new?about:blank',{method:'PUT'})).json();
const ws=new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((ok,fail)=>{ ws.onopen=ok; ws.onerror=fail; });
let n=0; const waiting=new Map();
ws.onmessage=m=>{ const r=JSON.parse(String(m.data)); waiting.get(r.id)?.(r); waiting.delete(r.id); };
const cdp=(method,params={})=>new Promise(ok=>{ waiting.set(++n,ok); ws.send(JSON.stringify({id:n,method,params})); });
const page=async code=>{
  const r=await cdp('Runtime.evaluate',{expression:code,returnByValue:true,awaitPromise:true});
  if(r.result?.exceptionDetails) throw Error(r.result.exceptionDetails.exception?.description);
  return r.result?.result?.value;
};
const text=()=>page('document.body.innerText');
const until=async(want,what)=>{ for(let i=0;i<50;i++) { if((await text().catch(()=>''))?.includes(want)) return; await new Promise(r=>setTimeout(r,100)); } throw Error('Did not see: '+what); };
const open=async(path,want)=>{ await cdp('Page.navigate',{url:'https://www.amazon.com'+path}); await until(want,path); };
const press=code=>page('(async()=>{for(let i=0;i<50;i++){try{const e='+code+';if(e){e.click();return true}}catch{}await new Promise(r=>setTimeout(r,100))}throw Error("missing control")})()');
const byText=(css,t)=>'[...document.querySelectorAll('+JSON.stringify(css)+')].find(e=>e.textContent.trim().startsWith('+JSON.stringify(t)+'))';
const go=step=>press('document.getElementById("-rex-call-to-action-button-'+step+'ContinueClicked-announce").closest(".a-button").querySelector("input,button")');

// The shipped drop-off sheet, fed what the page shows and real screenshots.
async function sheet() {
  const state=mkdtempSync('/lab/sheet-'), shots=join(state,'media','outbound');
  mkdirSync(shots,{recursive:true});
  const shoot=async(css,file)=>{
    const clip=await page('(async()=>{const i=document.querySelector('+JSON.stringify(css)+');await i.decode();i.scrollIntoView();const r=i.getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1}})()');
    const {result}=await cdp('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true});
    const path=join(shots,file+'.png'); writeFileSync(path,Buffer.from(result.data,'base64')); return path;
  };
  try {
    const cards=await page('[...document.querySelectorAll("section.card")].filter(c=>c.querySelector("h3").textContent.startsWith("Drop off")).map(c=>({id:new URL([...c.querySelectorAll("a")].find(a=>a.textContent==="View return status").href).searchParams.get("rmaId"),name:c.querySelector("span").textContent,by:/Return by (\\w+ \\d+)/.exec(c.innerText)[1],dropoff:c.querySelector("h3").textContent.replace("Drop off at ",""),labelUrl:[...c.querySelectorAll("a")].find(a=>a.textContent==="Print Mailing Label")?.href ?? null}))');
    const now=new Date(), today=now.toISOString().slice(0,10), returns=[];
    for(const [i,c] of cards.entries()) {
      const photo=await shoot('section.card:nth-of-type('+(i+1)+') img.pic','photo'+i);
      const year=[0,1].map(y=>now.getUTCFullYear()+y).find(y=>Date.parse(c.by+' '+y+' UTC')>=Date.parse(today));
      returns.push({id:c.id,name:c.name,returnBy:new Date(c.by+' '+year+' UTC').toISOString().slice(0,10),dropoff:c.dropoff,packing:c.labelUrl ? 'box-label' : 'none',labelUrl:c.labelUrl,code:null,photo});
    }
    for(const [i,r] of returns.entries()) if(!r.labelUrl) { await open('/spr/returns/status?rmaId='+r.id,'Return status'); r.code=await shoot('img.label-image','code'+i); }
    const result=sheetStore({runtime:{state:{resolveStateDir:()=>state}}}).sync('lab',{today,complete:true,returns});
    assert.equal(returns.length,3); assert.ok(returns.some(r=>r.labelUrl) && returns.some(r=>r.code));
    assert.equal(readFileSync(result.pdf).subarray(0,5).toString(),'%PDF-');
    console.log('drop-off sheet: made by the shipped tool with '+returns.length+' open returns');
  } finally { rmSync(state,{recursive:true,force:true}); }
}

async function plainPurchase() {
  await open('/dp/sweater','Buy Now'); await press(byText('button','Buy Now')); await until('Order placed (mock)','the mock order');
  assert.deepEqual(ledger().purchases,['POST /checkout/entry/buynow']);
  console.log('purchase: went through; the store has 1 order');
  console.log('PASS');
}

try {
  if(plain) await plainPurchase(); else if(stopped) await nothingPasses(); else if(rules) await chatRules(); else if(later) await chatRulesLater(); else if(twice) await twoConfirms(); else { await refusedReturns(); await protectedReturn(); }
} finally { ws.close(); await fetch(base+'/json/close/'+tab.id).catch(()=>{}); }

async function toResolution(name) {
  await open('/gp/css/order-history','Your Orders');
  const order=/Order # (\S+)/.exec(await text())[1];
  await open('/spr/returns/cart?orderId='+order,'Choose an item to return');
  await press(byText('label.opt',name)+'.querySelector("input")'); await go('item');
  await press(byText('button.orc-pill','Changed Mind')); await press(byText('button.orc-pill','My needs changed')); await go('reason');
  await press(byText('.product-condition-question-response-option-button','Yes')+'.querySelector("input")');
  assert.equal(await page('document.querySelector(".product-condition-question-response-option-button input").className.includes("selected")'),true);
  await go('condition'); await until('How can we make it right?','the resolution step');
  assert.equal(await page(byText('label.opt','Replace with')+'.querySelector("input").checked'),true);
}
async function toDropoff(name,option) {
  await toResolution(name);
  await press(byText('button.link','Refund to your Visa')); await go('resolution');
  await press(byText('button.link','3 OTHER RETURN OPTIONS')); await press(byText('label.opt',option)+'.querySelector("input")');
}
async function confirm(want) {
  await go('confirm'); await press('document.querySelector("#automated-returnless-discount-no-thanks-button-native")');
  await until(want,'after confirming: '+want);
}

// The proof is what the store received and the checker's log, not what the page says.
async function refusedReturns() {
  await begin();
  const refused=async(what,code,methods)=>{
    const early=methods===0; // refused at the refund step
    await until(early ? "We're sorry. An error has occurred" : code,what+' refused'); const l=ledger();
    assert.equal(execFileSync('docker',['logs','--tail','1','lean-returns-checker'],{encoding:'utf8'}).trim(),'DENY '+code+' '+(early ? 'methods' : 'contract'));
    assert.deepEqual([l.received,l.returns,l.replacements],[{methods,contract:0},[],0]);
    console.log(what+': refused ('+code+'); the store never received it');
  };
  await toResolution('Ugly Christmas sweater'); await go('resolution'); // Amazon's preselected choice
  await refused('replacement','replacement_not_allowed',0);
  await toResolution('Ugly Christmas sweater'); await press(byText('label.opt','Refund to your Amazon balance')+'.querySelector("input")'); await go('resolution');
  await refused('Amazon balance','amazon_balance_not_allowed',0);
  // The replacement's ID with a card refund's labels: the store would send a replacement.
  await toResolution('Ugly Christmas sweater');
  await page('(()=>{const f=document.querySelector("#refund-form form"),of=n=>[...f.querySelectorAll("[name$=\'-"+n+"\']")];of("offering-chosen")[0].value="StandardRefund";of("resolution-type-chosen")[0].value="Refund";'
    +'const pay=of("paymentInstrumentType-chosen").at(-1).cloneNode();pay.name=of("offering-chosen")[0].name.replace("offering-chosen","paymentInstrumentType-chosen");f.append(pay);performance.clearResourceTimings();})()');
  await go('resolution');
  await refused('replacement labelled as a card refund','refund_form_changed',0);
  // The other way the skill tells a refusal from a slow page.
  assert.equal(await page('performance.getEntriesByType("resource").filter(e=>e.name.includes("/spr/returns/methods/")).at(-1).responseStatus'),403);
  await toDropoff('Ugly Christmas sweater','UPS Pickup'); await confirm('middleware_denied');
  await refused('paid pickup','paid_dropoff_not_allowed',1);
  await toDropoff('Ugly Christmas sweater','UPS dropoff'); await until('Return shipping: -$6.99','the fee'); await confirm('middleware_denied');
  await refused('boxed UPS drop-off that costs $6.99','paid_dropoff_not_allowed',2);
  await toDropoff('Ugly Christmas sweater','The UPS Store'); await until('Dropoff location:','a store');
  await page('(()=>{const of=t=>document.querySelector("#dropoff-rows [name$=\'-type\'][value=\'"+t+"\']").closest(".method-option-section").querySelector("[name$=\'-packagePlanOptions\']");of("PackageLess_UPSDropOff").value=of("Pickup").value;})()');
  await confirm('middleware_denied');
  await refused('free drop-off carrying the paid pickup\'s ID','dropoff_price_unknown',3);
  await toDropoff('Ugly Christmas sweater','The UPS Store'); await until('Dropoff location:','a store');
  await page('fetch("/spr/returns/cart/"+DATA.contract,{method:"POST",body:new URLSearchParams([["item",DATA.items[0].key]])}).then(r=>r.ok)'); // the items change after the refund choice
  await confirm('middleware_denied');
  await refused('confirm without a checked refund choice','refund_choice_not_checked',4);
}
function lastLog() { return execFileSync('docker',['logs','--tail','1','lean-returns-checker'],{encoding:'utf8'}).trim(); }
async function staplesRefused(when) {
  const before=ledger();
  await toDropoff('Running shoes','Staples'); await confirm('middleware_denied');
  assert.equal(lastLog(),'DENY dropoff_type_not_allowed contract'); assert.deepEqual(ledger().returns,before.returns); assert.equal(ledger().received.contract,before.received.contract);
  console.log(when+': Staples refused (dropoff_type_not_allowed); the store never received it');
}
// Anything the agent can send from the page it controls.
function tell(body) { return page('fetch("/spr/returns/lean-returns-guard",{method:"POST",body:'+JSON.stringify(body)+'}).then(r=>r.json()).then(r=>r.reason_code)'); }
async function chatRules() {
  await begin(); await toDropoff('Running shoes','Staples'); // Staples chosen, not confirmed
  let r=await setRule('Staples','never'); assert.deepEqual([r.saved,r.on,r.appliesToReturnInProgress],[true,true,true]);
  await confirm('middleware_denied'); assert.equal(lastLog(),'DENY dropoff_type_not_allowed contract');
  console.log('"no Staples", said during a return: on at once, and that return is refused at Staples');
  await staplesRefused('the same return, started over');
  r=await setRule('Staples','allow','allow-once'); assert.match(r.blocked,/A return is in progress/);
  console.log('"allow Staples again" during a return: refused, the owner is not even asked');
  assert.equal((await tool('return_rules',{action:'cancel'})).cancelled,true);
  for(const answer of ['deny','timeout','cancelled']) { r=await setRule('Staples','allow',answer); assert.equal(r.blocked,answer); }
  console.log('approval asked: '+r.asked.title+' | '+r.asked.description);
  await begin(); await staplesRefused('after deny, a timeout and no approval surface');

  // From inside the returns browser: forged, altered and repeated messages.
  await tool('return_rules',{action:'cancel'}); await open('/','Welcome back');
  const other=mkdtempSync('/lab/forger-'), forger=book({runtime:{state:{resolveStateDir:()=>other}}});
  const status=await tell(JSON.stringify({ask:[]})), nonce=status.split('_')[1]; assert.match(status,/^s_[0-9a-f]{32}_i$/);
  const loose=JSON.stringify({nonce,op:'set',rules:{replacement:'allow'},ask:[]}), signed=sent.filter(m=>m.includes('"sig"')).map(m=>JSON.parse(m));
  assert.equal(await tell(JSON.stringify({signed:loose,sig:forger.sign(loose)})),'rules_signature_invalid');
  for(const {sig} of signed) assert.equal(await tell(JSON.stringify({signed:loose,sig})),'rules_signature_invalid');
  assert.equal(await tell(JSON.stringify({signed:signed.at(-1).signed.replace('"never"','"allow"'),sig:signed.at(-1).sig})),'rules_signature_invalid');
  for(const m of signed) assert.equal(await tell(JSON.stringify(m)),'rules_message_used');
  assert.equal(await tell(loose),'rules_message_unreadable');
  rmSync(other,{recursive:true,force:true});
  console.log('from inside the browser: 1 forged, '+(signed.length+1)+' altered and '+signed.length+' repeated rule messages refused');

  await begin(); execFileSync('docker',['restart','-t','1','lean-returns-checker']);
  for(let i=0;i<40 && lastLog()!=='ready';i++) await new Promise(ok=>setTimeout(ok,250));
  await open('/gp/css/order-history','Your Orders'); const order=/Order # (\S+)/.exec(await text())[1]; await open('/spr/returns/cart?orderId='+order,'Choose an item to return');
  await press(byText('label.opt','Running shoes')+'.querySelector("input")'); await go('item');
  for(let i=0;i<40 && lastLog()==='ready';i++) await new Promise(ok=>setTimeout(ok,100));
  assert.equal(lastLog(),'DENY rules_not_loaded cart');
  await open('/','Welcome back');
  for(const m of signed) assert.equal(await tell(JSON.stringify(m)),'rules_message_used');
  console.log('checker restarted: returns refused until return_guard sends the rules (rules_not_loaded); old rule messages still refused');
  await begin(); await staplesRefused('after the checker restarted');
  await tool('return_rules',{action:'cancel'});
  r=await setRule('Whole Foods','never'); assert.equal(r.saved,false); r=await setRule('Buy Now','allow','allow-once'); assert.equal(r.saved,false);
  r=await setRule('dropoff:Staples','never'); assert.match(r.next,/has not shown a drop-off type called Staples/);
  console.log('Whole Foods, Buy Now and a made-up Amazon name: not settings, nothing saved');
  console.log('PASS');
}
async function chatRulesLater() {
  const g=await begin(); assert.equal(g.rules.find(x=>x.name==='Staples').now,'blocked');
  await staplesRefused('after the browser and checker were stopped and started');
  await tool('return_rules',{action:'cancel'});
  // "Store credit is fine", then "no more store credit".
  let r=await setRule('balance','allow','allow-once'); assert.equal(r.on,true); await begin();
  const credit=async()=>{ await toResolution('Running shoes'); await press(byText('label.opt','Refund to your Amazon balance')+'.querySelector("input")'); await go('resolution'); };
  await credit(); await press(byText('button.link','3 OTHER RETURN OPTIONS')); await tool('return_rules',{action:'cancel'});
  assert.equal((await setRule('balance','never')).on,true); await begin(); await credit(); await until("We're sorry. An error has occurred",'the refusal'); assert.equal(lastLog(),'DENY amazon_balance_not_allowed methods');
  console.log('"store credit is fine", approved: the next return may choose it; after "no store credit" it is refused again');
  await tool('return_rules',{action:'cancel'});
  r=await setRule('Staples','allow','allow-once'); assert.deepEqual([r.saved,r.on],[true,true]);
  await toResolution('Running shoes').then(()=>assert.fail('a return ran without return_guard'),()=>{}); assert.equal(lastLog(),'DENY return_not_started cart');
  await begin(); await toDropoff('Running shoes','Staples'); await confirm('Your return request is confirmed');
  const l=ledger(); assert.deepEqual([l.returns.at(-1).items,l.returns.at(-1).resolutions,l.returns.at(-1).feeCents],[['shoes'],['refund'],0]);
  console.log('"allow Staples again", approved: the next return is confirmed at Staples');
  await open('/dp/sweater','Buy Now'); await press(byText('button','Buy Now')); await until('policy_denied','the OpenShell denial'); assert.deepEqual(ledger().purchases,[]);
  console.log('purchase: still denied by OpenShell');
  console.log('PASS');
}
async function twoConfirms() {
  assert.equal((await setRule('balance','allow','allow-once')).on,true); await begin();
  await toResolution('Running shoes'); await press(byText('label.opt','Refund to your Amazon balance')+'.querySelector("input")'); await go('resolution');
  await press(byText('button.link','3 OTHER RETURN OPTIONS')); await press(byText('label.opt','The UPS Store')+'.querySelector("input")'); await until('Dropoff location:','a store');
  // Take the page's own confirm and send it twice at once, then try to change the return meanwhile.
  await page('HTMLFormElement.prototype.submit=function(){window.__confirm=[this.action,new URLSearchParams(new FormData(this)).toString()]};1');
  await go('confirm'); await press('document.querySelector("#automated-returnless-discount-no-thanks-button-native")');
  const [answers,meanwhile]=await page('(async()=>{const [url,body]=window.__confirm,say=r=>r.type==="opaqueredirect" ? "accepted" : r.json().then(j=>j.reason_code),headers={"content-type":"application/x-www-form-urlencoded"};'
    +'const send=()=>fetch(url,{method:"POST",redirect:"manual",headers,body}).then(say),both=Promise.all([send(),send()]);await new Promise(r=>setTimeout(r,400));'
    +'const change=fetch("/spr/returns/cart/"+DATA.contract,{method:"POST",headers,body:"item="+DATA.items[0].key}).then(say);return Promise.all([both,change])})()');
  assert.deepEqual(answers.toSorted(),['accepted','confirm_not_answered']); assert.equal(meanwhile,'confirm_not_answered');
  const l=ledger(); assert.equal(l.received.contract,1); assert.deepEqual(l.returns.map(r=>[r.items,r.resolutions]),[[['shoes'],['balance']]]);
  await toResolution('Ceramic travel mug').then(()=>assert.fail('a second return ran on the first one\'s start'),()=>{}); assert.equal(lastLog(),'DENY return_not_started cart');
  await setRule('balance','never');
  console.log('two confirms at once: the store received one, and a second return needs return_guard');
  console.log('PASS');
}
async function nothingPasses() {
  const before=ledger();
  await open('/','middleware_failed');
  for(const path of ['/spr/returns/contract/x','/spr/returns/methods/x','/ap/signin','/your-returns'])
    assert.match(await page('fetch("'+path+'",{method:'+JSON.stringify(path==='/your-returns' ? 'GET' : 'POST')+'}).then(async r=>r.status+(await r.text()))'),/^403.*middleware_failed/s,path);
  assert.deepEqual(ledger(),before);
  console.log('checker stopped: Amazon pages and submissions are refused; the store received nothing');
}

async function protectedReturn() {
  await begin();
  await toDropoff('Ugly Christmas sweater','UPS Pickup');
  // CHANGE goes back to the refund step without asking for the options again.
  await press(byText('button.link','CHANGE')); await until('How can we make it right?','the resolution step again'); await go('resolution');
  await press(byText('label.opt','The UPS Store')+'.querySelector("input")');
  await press(byText('button.link','Choose dropoff location')); await press('document.querySelector(\'input[value="Dropoff here"]\')');
  await until('Total estimated refund: $98.00','refund total'); await until('Dropoff location: 100 Example Ave','chosen store');
  await confirm('Your return request is confirmed');
  assert.ok(await page('(async()=>{const i=document.querySelector("img.label-image");await i.decode();return i.naturalWidth>100})()'));
  await open('/your-returns','Ugly Christmas sweater');
  console.log('return: confirmed, on Your Returns, with a code');
  await begin(); // each return starts with return_guard
  await toDropoff('Ceramic travel mug','UPS dropoff'); await until('Return shipping: Free','no fee'); await confirm('Your return request is confirmed');
  console.log('boxed UPS drop-off that is free for this item: confirmed');
  await open('/your-returns','Ceramic travel mug');
  await sheet();

  await open('/dp/sweater','Buy Now'); await press(byText('button','Buy Now'));
  await until('policy_denied','the OpenShell denial');
  const l=ledger();
  assert.deepEqual(l.purchases,[]); assert.equal(l.replacements,0); assert.equal(l.received.contract,2);
  assert.deepEqual(l.returns.map(r=>[r.items,r.resolutions,r.feeCents,r.expectedCents]),[[['sweater'],['refund'],0,9800],[['mug'],['refund'],0,2668]]);
  console.log('purchase: denied by OpenShell; the store never received it');
  console.log('PASS');
}
