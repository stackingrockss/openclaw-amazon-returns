import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chmodSync,linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,unlinkSync,writeFileSync } from 'node:fs';
import { setup } from './index.mjs';
import { FILE,SETTINGS,book,conflicts,find } from './rules.mjs';
import { CHECK,POLICY } from './guard.mjs';
import { TOOLS } from './keyfile.mjs';
import { DEFAULTS } from './prefs.mjs';
import { IDLE_MS,createRules,inForce,noLooser } from './openshell/checker/rules.mjs';

const HOST=Object.fromEntries(readFileSync(new URL('./openshell/limits',import.meta.url),'utf8').split('\n').filter(l=>l && !l.startsWith('#')).map(l=>l.split('=')));
const STAPLES='dropoff:Staples_AMZL_PackageFree_Dropoff';

// The plugin's tools and hooks against the checker's own rules code, joined by a stand-in
// for the browser. The owner's answer to an approval prompt is set per call.
function kit(t,{limits=HOST}={}) {
  const dir=mkdtempSync(join(tmpdir(),'rts-rules-')), sent=[], hooks=[], prompts=[], commands={};
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const host={limits:{...limits},down:false,time:0,reply:null}, state={resolveStateDir:()=>dir};
  const mine=book({runtime:{state}}); let checker;
  const restart=(key=mine.publicKey())=>{ checker=createRules(key,{now:()=>host.time}); };
  const connect=async()=>{
    if(host.down) throw Error('down');
    const answer=(error,more)=>({status:403,body:JSON.stringify({error,policy:POLICY,...more})});
    return {async close() {},async request(method,url,body) {
      if(!url.endsWith(CHECK.path)) return answer('policy_denied');
      if(body) sent.push(body);
      return answer('middleware_denied',{middleware:'return-check',reason_code:body ? host.reply?.(body) ?? checker.message(body,host.limits) : 'return_check_active'});
    }};
  };
  const api={pluginConfig:{browserProfile:'p'},runtime:{state,agent:{resolveAgentWorkspaceDir:()=>join(dir,'workspace')},config:{current:()=>({browser:{profiles:{p:{cdpUrl:'http://127.0.0.1:19222',attachOnly:true}}}})}},
    on:(name,run,{matcher})=>{ assert.equal(name,'before_tool_call'); hooks.push({run,matcher}); },registerCommand:c=>{ commands[c.name]=c; }};
  const resolve=setup(api,{connect}), ctx={senderIsOwner:true,agentId:'main'}; let n=0;
  // The way OpenClaw runs a tool: hooks first, then the prompt, then the tool.
  const call=async(toolName,params,answer='none',id='call'+ ++n)=>{
    for(const h of hooks) if(h.matcher.includes(toolName)) {
      const r=await h.run({toolName,params,toolCallId:id},{agentId:'main'});
      if(r?.block) return {blocked:r.blockReason};
      if(r?.requireApproval) {
        prompts.push(r.requireApproval);
        if(answer==='meanwhile') { await call('return_guard',{}); answer='allow-once'; }
        r.requireApproval.onResolution(answer==='none' ? 'cancelled' : answer);
        if(answer!=='allow-once') return {blocked:answer};
      }
    }
    return (await resolve(toolName,ctx).execute(id,params)).details;
  };
  const set=(setting,rule,answer)=>call('return_rules',{action:'set',setting,rule},answer);
  const refused=async(toolName,params)=>{ for(const h of hooks) if(h.matcher.includes(toolName)) { const r=await h.run({toolName,params},{agentId:'main'}); if(r) return r.block; } return false; };
  const letter=limit=>/_[uwio]([a-z]*)$/.exec(checker.message(JSON.stringify({ask:[limit]}),host.limits))[1];
  restart();
  return {dir,host,sent,prompts,commands,mine,call,set,refused,restart,letter,checker:()=>checker,resolve,ctx,file:join(dir,FILE)};
}

test('"no Staples" is on at once, and comes back after the checker restarts',async t=>{
  const k=kit(t);
  assert.equal(k.checker().gate('cart'),'rules_not_loaded');
  const r=await k.set('Staples','never');
  assert.deepEqual([r.saved,r.on,r.setting,r.appliesToReturnInProgress],[true,true,STAPLES,false]);
  assert.equal(k.letter(STAPLES),'c'); assert.deepEqual(k.prompts,[]);
  k.restart();
  assert.equal(k.checker().gate('cart'),'rules_not_loaded'); assert.equal(k.letter(STAPLES),'');
  const g=await k.call('return_guard',{});
  assert.deepEqual([g.protected,g.started],[true,true]); assert.equal(k.checker().gate('cart'),null);
  assert.deepEqual(g.rules.find(x=>x.setting===STAPLES),{setting:STAPLES,name:'Staples',covers:'Drop-off at Staples, no box needed.',now:'blocked',why:'blocked by a chat rule; the owner can allow it in chat'});
  assert.equal(g.rules.length,SETTINGS.length);
  assert.equal((await k.call('return_rules',{action:'get'})).returnInProgress,true);
});

test('a rule is only called on when the checker confirms it',async t=>{
  const k=kit(t);
  k.host.down=true;
  const r=await k.set('Staples','never');
  assert.deepEqual([r.saved,r.on,r.reason],[true,false,'browser-unreachable']); assert.match(r.next,/NOT confirmed/);
  k.host.down=false; k.restart(null);
  assert.equal((await k.set('FedEx','never')).reason,'rules-not-linked');
  assert.deepEqual([(await k.call('return_guard',{})).protected,k.checker().gate('cart')],[false,'rules_not_loaded']);
  for(const code of ['return_check_active','something_else','s_123_i']) {
    k.host.reply=()=>code; assert.equal((await k.set('Staples','never')).on,false,code);
  }
});

test('loosening needs a yes to that exact change; anything else changes nothing',async t=>{
  const k=kit(t); await k.set('Staples','never');
  const same=()=>{ assert.deepEqual(k.mine.rules(),{[STAPLES]:'never'}); assert.equal(k.letter(STAPLES),'c'); };
  for(const answer of ['deny','timeout','cancelled','none','allow-always']) { assert.ok((await k.set('Staples','allow',answer)).blocked); same(); }
  assert.deepEqual(k.prompts[0].allowedDecisions,['allow-once','deny']);
  assert.equal(k.prompts[0].title,'Allow Staples drop-off');
  assert.match(k.prompts[0].description,/^Your returns agent asks for this change\. It is blocked now\. It would be allowed from the next return on, until you say no again\. Buying stays blocked\. Approve only if you asked for this\.$/);
  assert.ok(k.prompts.every(p=>p.title.length<=80 && p.description.length<=512));
  // The tool on its own, as if the prompt never happened, and a yes meant for another call or name.
  const tool=k.resolve('return_rules',k.ctx), direct=async(id,setting)=>(await tool.execute(id,{action:'set',setting,rule:'allow'})).details;
  assert.match((await direct('x','Staples')).next,/no approval came/); same();
  k.host.down=true; assert.match((await k.set('Staples','allow','allow-once')).blocked,/No rule was changed/); k.host.down=false; same();
  const yes=await k.set('Staples','allow','allow-once');
  assert.deepEqual([yes.saved,yes.on],[true,true]); assert.deepEqual(k.mine.rules(),{[STAPLES]:'allow'}); assert.equal(k.letter(STAPLES),'a');
  assert.match((await k.set('Staples','allow','allow-once')).blocked,/already allowed/);
  await k.set('Staples','never'); assert.match((await direct('call9','Staples')).next,/no approval came/); same();
});

test('one yes covers one call and one name',async t=>{
  const k=kit(t); await k.set('Staples','never'); await k.set('FedEx','never');
  // Answer yes to Staples, then run the tool with that call's ID for FedEx, and twice.
  const tool=k.resolve('return_rules',k.ctx);
  assert.equal((await k.call('return_rules',{action:'set',setting:'Staples',rule:'allow'},'allow-once','same')).on,true);
  await k.set('Staples','never');
  for(const setting of ['Staples','FedEx']) assert.equal((await tool.execute('same',{action:'set',setting,rule:'allow'})).details.saved,false);
  assert.equal(Object.values(k.mine.rules()).join(),'never,never');
  // A "no" that arrives while the checker is being asked to loosen something else is kept.
  const [yes,later]=await Promise.all([k.set('Staples','allow','allow-once'),k.set('UPS Pickup','never')]);
  assert.deepEqual([yes.on,later.on],[true,true]); assert.deepEqual(k.mine.rules(),{[STAPLES]:'allow','dropoff:Fedex_Packageless_Dropoff_AmazonUS':'never','dropoff:Pickup':'never'});
  assert.equal(k.letter('dropoff:Pickup'),'c');
});

test('replacements: off until approved; what the host never allows, chat cannot',async t=>{
  const k=kit(t);
  assert.equal(k.letter('replacement'),''); await k.call('return_rules',{action:'get'}); assert.equal(k.letter('replacement'),'o');
  assert.equal((await k.set('replacement','allow','allow-once')).on,true);
  assert.match(k.prompts[0].description,/could send a replacement instead of a refund/);
  assert.equal(k.letter('replacement'),'a');
  assert.match((await k.set('paid_dropoff','allow','allow-once')).blocked,/never in the limits on the host.*limits paid_dropoff=ask/);
  k.host.limits.replacement='never'; assert.equal(k.letter('replacement'),'h'); // the host's word wins at once
  assert.equal(k.prompts.length,1);
});

test('during a return rules only get stricter, and a looser one never reaches it',async t=>{
  const k=kit(t); await k.set('Staples','never'); await k.call('return_guard',{});
  assert.match((await k.set('Staples','allow','allow-once')).blocked,/A return is in progress/); assert.equal(k.prompts.length,0);
  assert.equal((await k.set('FedEx','never')).appliesToReturnInProgress,true);
  const live=()=>k.checker().limits(k.host.limits);
  assert.equal(live()['dropoff:Fedex_Packageless_Dropoff_AmazonUS'],'never');
  assert.equal((await k.call('return_guard',{})).started,true); // checking again doesn't start over
  // Loosened on the host meanwhile: from the next return.
  k.host.limits.replacement='allow'; assert.equal(live().replacement,'never'); assert.equal(k.letter('replacement'),'l');
  const c=await k.call('return_rules',{action:'cancel'}); assert.deepEqual([c.cancelled,c.returnInProgress],[true,false]);
  assert.equal(k.checker().gate('contract'),'return_not_started');
  assert.equal((await k.set('Staples','allow','allow-once')).on,true);
  assert.equal((await k.call('return_guard',{})).started,true); assert.equal(live()[STAPLES],'allow');
  // A return that starts while the owner is deciding.
  await k.call('return_rules',{action:'cancel'}); await k.set('Staples','never');
  assert.match((await k.set('Staples','allow','meanwhile')).next,/A return is in progress/); assert.deepEqual(k.mine.rules()[STAPLES],'never');
});

test('a return ends when confirmed, cancelled or idle for 30 minutes',t=>{
  const k=kit(t), ends=[]; let time=0, n;
  const c=createRules(k.mine.publicKey(),{now:()=>time,onEnd:()=>ends.push(time)});
  const say=(op,rules={})=>{ n=/^s_([0-9a-f]{32})/.exec(c.message('{"ask":[]}',HOST))[1]; const signed=JSON.stringify({nonce:n,op,rules,ask:[]}); return c.message(JSON.stringify({signed,sig:k.mine.sign(signed)}),HOST); };
  assert.match(say('start'),/_o$/); time=IDLE_MS-1; assert.equal(c.gate('methods'),null); c.touch();
  time+=IDLE_MS-1; assert.equal(c.gate('methods'),null); time+=1; assert.equal(c.gate('methods'),'return_not_started');
  assert.equal(ends.at(-1),time); assert.match(say('set',{replacement:'allow'}),/_i$/);
  say('start'); c.confirming('x'); c.answered('x',303); assert.equal(c.gate('contract'),'return_already_submitted'); assert.equal(c.gate('cart'),'return_not_started');
  say('start'); assert.equal(c.gate('contract'),null); say('cancel'); assert.equal(c.gate('contract'),'return_not_started');
});

test('forged, altered, repeated and disguised messages change nothing',async t=>{
  const k=kit(t); await k.set('Staples','never');
  const other=mkdtempSync(join(tmpdir(),'rts-other-')); t.after(()=>rmSync(other,{recursive:true,force:true}));
  const forger=book({runtime:{state:{resolveStateDir:()=>other}}}), c=k.checker(), tell=m=>c.message(typeof m==='string' ? m : JSON.stringify(m),k.host.limits);
  const nonce=()=>/^s_([0-9a-f]{32})/.exec(tell({ask:[]}))[1];
  const make=(p,by=k.mine)=>{ const signed=JSON.stringify({nonce:nonce(),op:'set',rules:{},ask:[],...p}); return {signed,sig:by.sign(signed)}; };
  const same=()=>assert.equal(k.letter(STAPLES),'c');
  assert.equal(tell(make({},forger)),'rules_signature_invalid'); same();
  for(const m of k.sent) { assert.match(tell(m),/^(s_|rules_message_used)/); same(); }
  const real=make({rules:{[STAPLES]:'never',card:'never'}});
  assert.equal(tell({...real,signed:real.signed.replace('never','allow')}),'rules_signature_invalid');
  assert.equal(tell({...real,sig:''}),'rules_signature_invalid');
  assert.match(tell(real),/^s_/); assert.equal(k.letter('card'),'c'); assert.equal(tell(real),'rules_message_used');
  // A signed message that was refused can't be used later either.
  await k.call('return_guard',{}); const loose=make({rules:{card:'never'}});
  assert.equal(tell(make({rules:{[STAPLES]:'never',balance:'allow'}})),'rules_locked_during_return');
  assert.equal(tell(loose),'rules_message_used'); const loose2=make({rules:{card:'never'}}); assert.equal(tell(loose2),'rules_locked_during_return'); await k.call('return_rules',{action:'cancel'}); assert.equal(tell(loose2),'rules_message_used'); same();
  for(const p of [{rules:{purchases:'allow'}},{rules:{[STAPLES]:'ask'}},{rules:[]},{rules:null},{op:'loosen'},{ask:'x'}]) { assert.equal(tell(make(p)),'rules_message_unreadable',JSON.stringify(p)); same(); }
  for(const m of ['{','null','[]','5','{"ask":["x"]}','{"ask":[],"signed":1}'.replace('[]','5'),{rules:{},op:'set'},{ask:[],rules:{},op:'set'},{signed:'{}'}]) assert.equal(tell(m),'rules_message_unreadable',String(m));
  assert.equal(createRules(undefined).message(JSON.stringify(real),k.host.limits),'rules_key_missing');
  assert.equal(createRules('nonsense').message(JSON.stringify(real),k.host.limits),'rules_key_missing');
});

test('stricter means stricter whatever the host limits are',()=>{
  const all=[{},{card:'never'},{card:'allow'}]; let pairs=0;
  for(const a of all) for(const b of all) if(noLooser(a,b)) for(const limits of [{card:'allow'},{card:'ask'},{card:'never'},{}]) {
    pairs++; assert.ok(!(inForce(limits,a).card==='allow' && inForce(limits,b).card!=='allow'),JSON.stringify([a,b,limits]));
  }
  assert.equal(pairs,24);
  assert.ok(noLooser({card:'never'},{})); assert.ok(!noLooser({},{card:'never'})); assert.ok(!noLooser({card:'never',balance:'allow'},{card:'never'}));
  assert.deepEqual(inForce({card:'allow',balance:'ask',replacement:'never'},{balance:'allow',replacement:'allow'}),{card:'allow',balance:'allow',replacement:'never'});
});

// Every order of messages, answers and waits up to three steps long, then longer random ones.
test('no order of messages, answers and waits loosens a return in progress',t=>{
  const k=kit(t), key=k.mine.publicKey(), seen={open:0,looser:0};
  const steps=[...['set','start'].flatMap(op=>[{},{balance:'never'},{balance:'allow'}].map(r=>[op,r])),['cancel',{}],['confirm'],['yes'],['no'],['ledger'],['idle']];
  const play=order=>{
    let time=0, which=0, last=null, id=0;
    const c=createRules(key,{now:()=>time,onEnd:()=>{ which++; }}), ask=m=>c.message(JSON.stringify(m),HOST);
    for(const [op,r] of order) {
      if(op==='confirm') { if(c.gate('contract')===null) c.confirming(++id); } else if(op==='yes') c.answered(id,303); else if(op==='no') c.answered(id,409);
      else if(op==='ledger') c.touch(); else if(op==='idle') time+=IDLE_MS;
      else { const signed=JSON.stringify({nonce:ask({ask:[]}).split('_')[1],op,rules:r,ask:[]}); ask({signed,sig:k.mine.sign(signed)}); }
      const [,,state]=ask({ask:['balance']}).split('_'), on=/^[op]/.test(state) ? c.limits(HOST).balance==='allow' : null;
      if(on===null) { last=null; continue; }
      seen.open++; if(last?.which===which) assert.ok(!on || last.on,JSON.stringify(order)); else if(on) seen.looser++;
      last={which,on};
    }
  };
  const every=(order,left)=>{ if(!left) return play(order); for(const s of steps) every([...order,s],left-1); };
  every([],3); let x=7; const pick=()=>steps[(x=x*48271%2147483647)%steps.length];
  for(let i=0;i<400;i++) play(Array.from({length:25},pick));
  assert.ok(seen.open>2000 && seen.looser>100,JSON.stringify(seen)); // the test did reach returns under a loosened rule
});

test('settings are described and checked; what is not one is never saved',async t=>{
  const k=kit(t), {rules}=await k.call('return_rules',{action:'get'});
  assert.deepEqual(rules.map(r=>r.setting),SETTINGS); assert.ok(rules.every(r=>r.name && r.covers && r.why));
  assert.deepEqual(rules.filter(r=>r.now==='blocked').map(r=>r.setting),['paid_dropoff','balance','replacement']);
  for(const setting of SETTINGS) assert.ok(Object.hasOwn(HOST,setting),setting);
  assert.deepEqual(['The UPS Store','staples',STAPLES].map(n=>find(n).setting),['dropoff:PackageLess_UPSDropOff',STAPLES,STAPLES]);
  for(const setting of ['UPS','Whole Foods','','constructor','Buy Now','purchases','Staples on Main St','dropoff:a b',undefined]) for(const rule of ['never','allow']) {
    const r=await k.set(setting,rule,'allow-once'); assert.deepEqual([r.saved,r.on],[false,false]); assert.match(r.next,/is not a setting/);
  }
  // Looks like Amazon's name, but Amazon never used it.
  for(const rule of ['never','allow']) { const r=await k.set('dropoff:Staples',rule,'allow-once'); assert.match(r.blocked ?? r.next,/No rule was changed.*has not shown a drop-off type called Staples/s); }
  assert.deepEqual([k.mine.rules(),k.prompts],[{},[]]);
});

test('a drop-off type Amazon adds later needs no new version, only the owner\'s yes',async t=>{
  const k=kit(t), type='dropoff:Whole_Foods_PackageFree'; await k.call('return_guard',{});
  k.checker().saw('Whole_Foods_PackageFree'); await k.call('return_rules',{action:'cancel'});
  assert.equal((await k.set(type,'allow','deny')).blocked,'deny'); assert.equal(k.letter(type),'o');
  assert.equal(k.prompts[0].title,'Allow a drop-off type that is new to this plugin'); assert.match(k.prompts[0].description,/Amazon calls it Whole_Foods_PackageFree/);
  assert.equal((await k.set(type,'allow','allow-once')).on,true); assert.equal(k.letter(type),'a');
  k.restart(); const g=await k.call('return_guard',{}); assert.equal(g.rules.find(r=>r.setting===type).now,'allowed');
  assert.equal((await k.set(type,'never')).on,true); assert.equal(k.checker().limits(k.host.limits)[type],'never');
});

test('there is no "just this once": an approved rule stays, and once is not accepted',async t=>{
  const k=kit(t); const props=k.resolve('return_rules',k.ctx).parameters.properties; assert.ok(!('once' in props));
  await k.set('Staples','never'); assert.equal((await k.set('Staples','allow','allow-once')).on,true); assert.match(k.prompts[0].description,/until you say no again/);
  for(let i=0;i<2;i++) { await k.call('return_guard',{}); assert.equal(k.checker().limits(k.host.limits)[STAPLES],'allow'); k.checker().confirming('x'); k.checker().answered('x',303); }
  // A file from a build that had exceptions isn't trusted.
  const old=JSON.parse(readFileSync(k.file,'utf8')); writeFileSync(k.file,JSON.stringify({...old,once:['balance'],used:false})); assert.equal((await k.call('return_guard',{})).reason,'rules-unreadable');
});

test('return_guard reports preferences that conflict before the return starts',async t=>{
  const k=kit(t), save=(dropoffs,fallbackToAnyFree)=>k.call('return_prefs',{action:'set',preferences:{...DEFAULTS,dropoffs:dropoffs.map(option=>({option,store:null})),fallbackToAnyFree}});
  await save(['Staples','The UPS Store','Whole Foods'],true);
  assert.match((await k.set('Staples','never')).next,/saved preferences still list Staples/);
  let g=await k.call('return_guard',{});
  assert.deepEqual([g.started,g.conflicts],[true,{blocked:[{option:'Staples',why:'blocked by a chat rule; the owner can allow it in chat'}],notCompared:['Whole Foods']}]); assert.match(g.next,/Tell the owner now.*Compare these saved drop-offs with the rules yourself.*Whole Foods/);
  await k.call('return_rules',{action:'cancel'}); await save(['Staples'],false);
  g=await k.call('return_guard',{});
  assert.deepEqual([g.protected,g.started],[true,false]); assert.match(g.next,/Do not open Amazon yet/); assert.equal(k.checker().gate('cart'),'return_not_started');
  assert.equal((await k.set('Staples','allow','allow-once')).on,true); // nothing in progress, so this can be fixed right away
  assert.equal((await k.call('return_guard',{})).started,true);
  await k.call('return_rules',{action:'cancel'});
  const sheet=await k.call('return_guard',{for:'sheet'}); assert.ok(sheet.protected && !('started' in sheet)); assert.equal(k.checker().gate('cart'),'return_not_started');
  assert.equal(conflicts({dropoffs:[],fallbackToAnyFree:true},Object.fromEntries(SETTINGS.map(l=>[l,'c']))).stuck,true);
});

test('a confirm without an answer: return_guard starts nothing and sends the agent to Your Returns',async t=>{
  const k=kit(t); await k.set('Staples','never'); await k.call('return_guard',{}); k.checker().confirming('x');
  const g=await k.call('return_guard',{}); assert.deepEqual([g.protected,g.started,g.confirmUnanswered],[true,false,true]); assert.match(g.next,/may have gone through.*Your Returns/);
  assert.equal((await k.call('return_guard',{for:'sheet'})).protected,true); assert.match((await k.set('Staples','allow','allow-once')).blocked,/A return is in progress/);
  const c=await k.call('return_rules',{action:'cancel'}); assert.deepEqual([c.cancelled,c.returnInProgress],[true,false]); assert.match(c.next,/before starting this item again/);
  assert.equal((await k.call('return_guard',{})).started,true); assert.doesNotMatch((await k.call('return_rules',{action:'cancel'})).next,/never answered/);
});

test('every reason return_guard can stop for has words',async t=>{
  const k=kit(t); await k.set('Staples','never'); await k.call('return_guard',{});
  k.mine.save({}); // as if the file were replaced with a looser one during a return
  const g=await k.call('return_guard',{}); assert.deepEqual([g.protected,g.reason],[false,'return-in-progress']); assert.match(g.next,/^Stop\. The saved chat rules are looser/); assert.equal(k.letter(STAPLES),'c');
  for(const code of ['rules_key_missing','rules_signature_invalid','rules_locked_during_return','return_check_active','anything_else']) { k.host.reply=()=>code; assert.doesNotMatch((await k.call('return_guard',{})).next,/undefined|^Stop\. [a-z]/,code); }
});

test('the key stays private: owner-only file, never in a message, public half in /returnkey',async t=>{
  const k=kit(t), {key}=JSON.parse(readFileSync(k.file,'utf8'));
  assert.equal(statSync(k.file).mode&0o777,0o600);
  const {text}=await k.commands.returnkey.handler({});
  assert.match(text,new RegExp('returns-browser\\.sh trust '+k.mine.publicKey()+'\\n')); assert.match(k.mine.publicKey(),/^[A-Za-z0-9_-]{43}$/);
  await k.set('Staples','never'); await k.call('return_guard',{});
  assert.ok(![text,...k.sent].some(s=>s.includes(key)));
});

test('no OpenClaw tool gets a path that opens the key file, however it is spelled',{skip:process.platform!=='linux'},async t=>{
  const k=kit(t), at=k.dir, ws=join(at,'workspace'); mkdirSync(ws); symlinkSync(k.file,join(ws,'soft.json')); symlinkSync(at,join(ws,'up')); symlinkSync(join(ws,'soft.json'),join(ws,'softer.json'));
  const url='file://'+at+'/', cut=x=>FILE.replace('chat','ch'+x+'at');
  const paths={plain:k.file,upper:k.file.toUpperCase(),dots:at+'/x/../'+FILE,slashes:at+'//'+FILE,trailing:k.file+'/.',at:'@'+k.file,relative:'../'+FILE,name:FILE,tilde:'~/.openclaw/'+FILE,xml:k.file+'</arg_value>>',
    tab:url+cut('\t'),newline:url+cut('\n'),return:url+cut('\r'),both:url+cut('\r\n\t'),'tab in the scheme':'fi\tle://'+k.file,'newline at the end':k.file+'\n','null':k.file+'\0.png','line separator':at+'/'+cut('\u2028'),
    url:url+FILE,query:url+FILE+'?x#y',localhost:'file://localhost'+k.file,'another host':'file://elsewhere'+k.file,percent:url+cut('').replace('c','%63'),twice:url+FILE.replace('c','%2563'),'percent newline':url+cut('%0A'),'percent and tab':url+FILE.replace('chat','%63h\tat'),'percent slash':'file:///'+encodeURIComponent(k.file.slice(1)),
    symlink:join(ws,'soft.json'),'symlink to a symlink':'softer.json','symlinked folder':'up/'+FILE,'symlinked folder, relative dots':'up/workspace/../'+FILE,'proc root':'/proc/self/root'+k.file,'proc cwd':'/proc/self/cwd/'+'../'.repeat(20)+k.file.slice(1),'proc root by pid':'/proc/'+process.pid+'/root'+k.file,'looks like a web address':'https://../../'+FILE};
  for(const [what,path] of Object.entries(paths)) assert.equal(await k.refused('read',{path}),true,what);
  for(const tool of ['write','edit','ls','view_image','file_fetch','browser']) assert.equal(await k.refused(tool,{path:paths.newline,content:'x'}),true,tool);
  for(const [tool,params] of [['view_image',{paths:['a.png',paths.tab]}],['pdf',{pdf:paths.symlink}],['pdf',{pdfs:[paths.url]}],['message',{action:'send',media:paths.newline}],['message',{message:'x',attachments:[{media:paths['proc root']}]}],['message',{filePath:k.file}],
    ['image_generate',{prompt:'x',image:k.file}],['browser',{action:'upload',paths:[paths.symlink]}],['browser',{action:'open',targetUrl:url+FILE}],['dir_fetch',{path:at}],['dir_fetch',{path:'/'}],
    ['apply_patch',{input:'*** Begin Patch\n  *** Delete File: '+paths.tab+'\n*** End Patch'}],['apply_patch',{input:'*** Begin Patch\n*** Update File: a\n*** Move to: up/'+FILE}],['apply_patch',{input:'*** Update File: x\rup/'+FILE}]]) assert.equal(await k.refused(tool,params),true,tool+JSON.stringify(params));
  // A path with a control character in it is refused whatever it opens: OpenClaw may drop it, a disk won't.
  for(const path of ['no\ttes.md','no\ntes.md','no\rtes.md','no\x7ftes.md']) assert.equal(await k.refused('read',{path}),true,JSON.stringify(path));
  // Through a linked folder, ".." goes somewhere else than it reads.
  mkdirSync(join(at,'other','sub'),{recursive:true}); symlinkSync(join(at,'other','sub'),join(ws,'far')); symlinkSync(k.file,join(at,'other','alias.json'));
  assert.equal(await k.refused('read',{path:'far/../alias.json'}),true);
  // Everyday calls are left alone, also ones that only talk about the file.
  writeFileSync(join(ws,'a.txt'),'x');
  for(const [tool,params] of [['read',{path:'a.txt'}],['read',{path:join(ws,'a.txt')}],['read',{path:'missing/file.md'}],['read',{path:'file://'+ws+'/a.txt'}],['read',{path:'100% done.md'}],['read',{path:'/proc/self/status'}],['write',{path:'notes.md',content:'about '+k.file}],['ls',{path:at}],
    ['edit',{path:'src/rules.mjs',edits:[{oldText:FILE,newText:k.file}]}],['apply_patch',{input:'*** Begin Patch\n*** Update File: src/rules.mjs\n+'+k.file+'\n*** End Patch'}],['message',{message:'see '+k.file+'\nok',media:'https://example.com/a.png?b=%0A'}],
    ['image_generate',{prompt:k.file,image:'data:image/png;base64,'+'A'.repeat(9000)}],['browser',{action:'act',profile:'amazon-returns',request:{kind:'type',text:k.file}}],['browser',{url:'https://www.amazon.com/your-returns'}],['dir_fetch',{path:ws+'/none'}]]) assert.equal(await k.refused(tool,params),false,tool+JSON.stringify(params).slice(0,90));
  // A hard link opens the same file, and rules don't load while one exists.
  linkSync(k.file,join(ws,'hard.json')); for(const path of ['hard.json',join(ws,'hard.json'),'file://'+ws+'/ha\trd.json','up/workspace/hard.json']) assert.equal(await k.refused('read',{path}),true,path);
  assert.equal((await k.call('return_guard',{})).reason,'rules-unreadable'); await assert.rejects(k.set('Staples','never')); unlinkSync(join(ws,'hard.json')); assert.equal((await k.call('return_guard',{})).protected,true);
  // Before the file exists, nobody else may make it.
  unlinkSync(k.file); for(const path of [k.file,'up/'+FILE,paths.newline]) assert.equal(await k.refused('write',{path,content:'{}'}),true,path);
  assert.ok(!TOOLS.includes('exec')); // a shell can't be covered this way; the README says so
});

test('lost or damaged rules stop returns instead of loosening them',async t=>{
  const k=kit(t); await k.set('Staples','never'); const good=readFileSync(k.file,'utf8');
  for(const bad of ['','{}',good.replace('never','maybe'),good.replace(/}$/,',"x":1}')]) {
    writeFileSync(k.file,bad); const g=await k.call('return_guard',{}); assert.deepEqual([g.protected,g.reason],[false,'rules-unreadable'],bad);
    await assert.rejects(k.set('FedEx','never')); assert.equal(readFileSync(k.file,'utf8'),bad);
  }
  writeFileSync(k.file,good); chmodSync(k.file,0o644); assert.equal((await k.call('return_guard',{})).reason,'rules-unreadable');
  unlinkSync(k.file); k.restart();
  assert.equal((await k.call('return_guard',{})).protected,true); // a new key that was linked
  const old=k.mine.publicKey(); unlinkSync(k.file); k.restart(old);
  const g=await k.call('return_guard',{}); assert.deepEqual([g.protected,g.reason],[false,'rules-key-unknown']); assert.match(g.next,/says their rules again/);
});
