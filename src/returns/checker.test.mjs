import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync,sign } from 'node:crypto';
import { readFileSync,readdirSync } from 'node:fs';
import grpc from '@grpc/grpc-js';
import { checkConfirm,checkRefund,form,sessionOf,step,validLimits } from './openshell/checker/rule.mjs';
import { readOffers,readPrices } from './openshell/checker/answers.mjs';
import { createServer,proto } from './openshell/checker/service.mjs';
import { IDLE_MS,SIGNED_AS } from './openshell/checker/rules.mjs';

const dir=new URL('./openshell/',import.meta.url), file=f=>readFileSync(new URL(f,dir),'utf8');
const LIMITS=Object.fromEntries(file('limits').split('\n').filter(l=>l && !l.startsWith('#')).map(l=>l.split('=')));
const EVERYTHING=Object.fromEntries(Object.keys(LIMITS).map(k=>[k,'allow']));
const ITEM='abcdefghijklmno-AbCdEfGh1', ITEM2='bbcdefghijklmno-AbCdEfGh2', GROUP='00000000-0000-4000-8000-000000000001', PLAN='00000000-0000-4000-8000-0000000000aa';
const MIQ='miq://document:1.0/Resolution/amazon:1.0/ResolutionOption:1.0/', OPTION='miq://document:1.0/ReturnTransportation/amazon:1.0/TransportationPlanGroupOption:1.0/';
const SESSION='11111111-0000-4000-8000-000000000009', QUERY='ref_=x&returnSessionId='+SESSION+'&recordData=true';
const encode=fields=>new URLSearchParams(fields).toString();
const change=(fields,name,value)=>fields.map(([k,v])=>[k,k===name ? value : v]);

// The recorded refund form: each option's fields in Amazon's order. Both refunds share one optionId.
const OFFERS={
  replacement:['bWlxAAA',[['offering-chosen','Replacement'],['optionId',MIQ+'exchange'],['resolution-type-chosen','Exchange'],['collateralRequired','true'],['collateralId','card-1']]],
  balance:['bWlxBBB',[['offering-chosen','StandardRefund'],['optionId',MIQ+'refund'],['resolution-type-chosen','Refund'],['refundPaymentInstrumentRequired','true'],
    ['refundPaymentInstrumentIdRequired','false'],['paymentInstrumentType-chosen','ElectronicGiftCertificate'],['paymentInstrumentId-chosen','']]],
  card:['bWlxCCC',[['offering-chosen','StandardRefund'],['optionId',MIQ+'refund'],['resolution-type-chosen','Refund'],['refundPaymentInstrumentRequired','true'],
    ['refundPaymentInstrumentIdRequired','false'],['paymentInstrumentType-chosen','OriginalPurchaser'],['paymentInstrumentId-chosen','card-1']]],
};
const itemFields=(item,chosen)=>[['item',item],[item+'-itemSelected','checked'],[item+'-displayableOfferingId-chosen',OFFERS[chosen][0]],[item+'-unitId','miq://unit#'+item.slice(0,3)],
  ...Object.values(OFFERS).flatMap(([id,fields])=>fields.map(([n,v])=>[item+'-'+id+'-'+n,v]))];
// What the page sends: that form with one option chosen per item, the radio, the token and its own asset list.
const refund=(...lines)=>[['anti-csrftoken-a2z','t'],...lines.flatMap(([item,kind])=>[...itemFields(item,kind),[item,'']]),['loadedAssets[]','a']];
// What Amazon answers to the reason step: the form, with the replacement preselected.
const formHtml=(items,{contract='one',session=SESSION,edit=/** @type {(f:any)=>any} */(f=>f)}={})=>
  '<div><form method="post" action="/spr/returns/methods/'+contract+'?ref_=x&amp;returnSessionId='+session+'&amp;recordData=true"><input type="hidden" name="anti-csrftoken-a2z" value="t">'
  +edit(items.flatMap(i=>itemFields(i,'replacement'))).map(([n,v])=>'<input type="hidden" name="'+n+'" value="'+v+'">').join('')+items.map(i=>'<input type="radio" name="'+i+'" value="">').join('')+'</form></div>';
const options=(items,more)=>JSON.stringify({resolutionSectionHtmlData:formHtml(items,more),summarySectionHtmlData:'',redirectUrl:'',pageUrl:'/spr/returns/contract/one',mistakenlyShippedModelAsJSON:'',shouldAutoSubmitResolution:false});
const offered=(items=[ITEM],more={})=>{
  const o=readOffers(options(items,more));
  return {items:o.items.length,has:(n,v)=>o.fields.some(f=>f[0]===n && (f[1]===v || n.endsWith('-collateralId'))),offer:(i,id)=>o.offers.find(x=>x.item===i && x.offer===id)};
};
const no=(fields,limits=LIMITS,from=offered())=>checkRefund(form(encode(fields)),limits,from).no;

const about=(plan,type='PackageLess_UPSDropOff',name=type)=>[[plan+'-packagePlanOptions',OPTION+plan],[plan+'-type',type],[plan+'-isShadow','false'],[plan+'-planGroupOptionName',name]];
const confirm=(type='PackageLess_UPSDropOff',plan=PLAN,group=GROUP)=>[['anti-csrftoken-a2z','t'],['returnSessionId',SESSION],['selectedPackageGroup',group],['packageGroups',group],[OPTION+plan+'-package','miq://package'],
  [group+'-plan',plan],[group+'-defaultMethodOption','a'],[group+'-defaultMethodOption','b'],[group,''],...about(plan,type),[plan+'-nodeId','store'],...about('other','Pickup','UPSPickupRS1'),['drop-off-widget-id','w'],['drop-off-widget-id','v']];
const row=(plan,type,price,extra='',fields=about(plan,type))=>'<div class="a-row aok-hidden g-method-option-section method-option-section"><label><input id="'+plan+'" type="radio" name="g" value=""></label>'
  +'<div id="'+plan+'-chargeInfo" class="a-column g-chargeInfo"><div class="a-section"> <span class="a-color-success a-text-bold"> '+price+' </span> </div></div>'
  +'<div id="'+plan+'-select-to-show"><span>Costs may vary</span>'+fields.map(([n,v])=>'<input type="hidden" name="'+n+'" value="'+v+'" id="'+n+'">').join('')+'<input type="hidden" name="'+plan+'-nodeId" id="'+plan+'-nodeId">'+extra+'</div></div>';
const answer=html=>JSON.stringify({htmlData:html,summarySectionHtmlData:'<p>FREE</p>',redirectUrl:null});

test('refund step: only the chosen option counts, and the default is a card refund only',()=>{
  const both=offered([ITEM,ITEM2]);
  assert.deepEqual(checkRefund(form(encode(refund([ITEM,'card'],[ITEM2,'card']))),LIMITS,both),{kinds:['card','card']});
  assert.equal(no(refund([ITEM,'replacement'])),'replacement_not_allowed');
  assert.equal(no(refund([ITEM,'balance'])),'amazon_balance_not_allowed');
  assert.equal(no(refund([ITEM,'card'],[ITEM2,'replacement']),LIMITS,both),'replacement_not_allowed');
  assert.equal(no(refund([ITEM,'card']),{...LIMITS,card:'never'}),'card_refund_not_allowed');
  assert.equal(no(refund([ITEM,'replacement']),{...LIMITS,replacement:'allow'}),undefined);
  assert.equal(checkRefund(form(encode(refund([ITEM,'card']))),LIMITS,undefined).no,'refund_options_not_seen');
});

test('refund step: a request that says one thing and selects another is refused',()=>{
  const at=k=>ITEM+'-'+OFFERS[k][0]+'-', changed=(f,limits)=>assert.equal(no(f,limits),'refund_form_changed');
  // The replacement, labelled as a card refund.
  let fake=refund([ITEM,'replacement']);
  for(const n of ['offering-chosen','resolution-type-chosen']) fake=change(fake,at('replacement')+n,Object.fromEntries(OFFERS.card[1])[n]);
  fake.push([at('replacement')+'paymentInstrumentType-chosen','OriginalPurchaser']);
  changed(fake); changed(fake,EVERYTHING);
  changed(change(refund([ITEM,'card']),at('card')+'optionId',MIQ+'exchange')); // the card refund, carrying the replacement's ID
  changed(change(refund([ITEM,'card']),ITEM+'-displayableOfferingId-chosen','bWlxZZZ'));
  changed(change(refund([ITEM,'card']),at('card')+'paymentInstrumentId-chosen','card-2')); // a different refund destination
  changed(change(refund([ITEM,'card']),at('replacement')+'offering-chosen','StandardRefund')); // even on an option not chosen
  changed([...refund([ITEM,'card']),['x-offering-chosen','Replacement']]);
  changed(refund([ITEM2,'card']));
  // Which card guarantees a replacement is the owner's to change.
  assert.equal(no(change(refund([ITEM,'replacement']),at('replacement')+'collateralId','card-2'),EVERYTHING),undefined);
});

test('refund step: missing or repeated fields are refused, and so are names Amazon was never seen using',()=>{
  const good=refund([ITEM,'card']), key=ITEM+'-displayableOfferingId-chosen', at=ITEM+'-bWlxCCC-';
  for(const bad of [good.filter(([k])=>k!=='item'),good.filter(([k])=>k!==key),change(good,key,''),[...good,[key,'bWlxCCC']],[...good,[key,'bWlxAAA']],[...good,['item',ITEM]],[...good,['item',ITEM2]],
    [...good,[at+'resolution-type-chosen','Exchange']],...OFFERS.card[1].map(([n])=>good.filter(([k])=>k!==at+n))]) assert.equal(no(bad),'unclear_refund_choice');
  assert.equal(no(good,LIMITS,offered([ITEM,ITEM2])),'unclear_refund_choice'); // the other item would stay a replacement
  const named=(n,v)=>{ const edit=f=>change(f,at+n,v); return no(edit(good),EVERYTHING,offered([ITEM],{edit})); };
  for(const name of ['AdvancedRefund','PartialRefund','Refund','standardrefund']) assert.equal(named('offering-chosen',name),'refund_name_not_recognized');
  assert.equal(named('resolution-type-chosen','Credit'),'unknown_refund_type');
  assert.equal(named('paymentInstrumentType-chosen','constructor'),'unknown_refund_type');
});

test('refund options come only from one clear Amazon form',()=>{
  const o=readOffers(options([ITEM]));
  assert.deepEqual([o.path,sessionOf(o.query),o.items,o.offers.map(x=>x.kind)],['/spr/returns/methods/one',SESSION,[ITEM],['replacement','balance','card']]);
  assert.equal(readOffers(options([ITEM],{edit:f=>[...f,[ITEM+'-bWlxCCC-paymentInstrumentType-chosen','ElectronicGiftCertificate']]})).offers.find(x=>x.offer==='bWlxCCC').kind,'unknown');
  const html=h=>readOffers(JSON.stringify({resolutionSectionHtmlData:h})), good=formHtml([ITEM]);
  assert.ok(html(good)); assert.equal(html(good+good),null);
  for(const action of ['https://evil.example/spr/returns/methods/one','/spr/returns/ledger/one','/spr/returns/methods/one/x','']) assert.equal(html(good.replace(/action="[^"]*"/,'action="'+action+'"')),null,action);
  for(const text of ['','<html>','null','{}','{"resolutionSectionHtmlData":5}']) assert.equal(readOffers(text),null);
});

test('a form or address that can be read two ways is not read at all',()=>{
  for(const text of ['','a=1;b=2','=1','a=%zz','a=%ff','a=1&&b=2','a=caf\u00e9','a=1\nb=2']) assert.equal(form(text),null,text);
  assert.deepEqual([...form('a=1+2&b=%26&a=&c')],[['a',['1 2','']],['b',['&']],['c',['']]]);
  for(const q of ['returnSessionId=s1&recordData=true','ref_&returnSessionId=s1&recordData']) assert.equal(sessionOf(q),'s1');
  for(const q of ['',undefined,'recordData=true','returnSessionId=','returnSessionId=1&returnSessionId=2','returnSessionId=1;item=x','returnSessionId=1&item=x','returnSessionId=1&'+GROUP+'-plan='+PLAN,'returnSessionId=1&%69tem=x']) assert.equal(sessionOf(q),null,q);
});

test('confirm: needs an allowed refund choice, a listed drop-off type and a known free price',()=>{
  const known=[PLAN,'PackageLess_UPSDropOff',OPTION+PLAN,'PackageLess_UPSDropOff'].join(), paid={...LIMITS,paid_dropoff:'allow'};
  const seen=(free,kinds=['card'])=>({kinds,free:(...option)=>option.join()===known && free!=='unknown' ? free : undefined});
  const check=(fields,limits,entry)=>checkConfirm(form(encode(fields)),limits,entry,SESSION);
  const at=(fields,free=/** @type {any} */(true),limits=LIMITS)=>check(fields,limits,seen(free));
  assert.equal(at(confirm()),null);
  assert.equal(check(confirm(),LIMITS,undefined),'refund_choice_not_checked');
  assert.equal(check(confirm(),LIMITS,seen(true,null)),'refund_choice_not_checked');
  assert.equal(check(confirm(),LIMITS,seen(true,['card','balance'])),'amazon_balance_not_allowed'); // limits tightened since
  assert.equal(at(confirm(),false),'paid_dropoff_not_allowed');
  assert.equal(at(confirm(),false,paid),null);
  assert.equal(at(confirm(),'unknown'),'dropoff_price_unknown');
  assert.equal(at(confirm(),'unknown',paid),'dropoff_price_unknown');
  // The free plan, carrying another option's type, ID or name.
  for(const limits of [LIMITS,paid]) for(const [field,value] of [['type','Staples_AMZL_PackageFree_Dropoff'],['packagePlanOptions',OPTION+'other'],['planGroupOptionName','UPSPickupRS1']])
    assert.equal(at(change(confirm(),PLAN+'-'+field,value),true,limits),'dropoff_price_unknown',field);
  assert.equal(at(confirm('NewThing')),'dropoff_type_not_allowed');
  assert.equal(at(confirm(),true,{...LIMITS,'dropoff:PackageLess_UPSDropOff':'never'}),'dropoff_type_not_allowed');
  for(const session of ['other','']) assert.equal(at(change(confirm(),'returnSessionId',session)),'unclear_return_session');
  assert.equal(at([...confirm(),['returnSessionId',SESSION]]),'unclear_return_session');
  const other='00000000-0000-4000-8000-000000000002';
  assert.equal(at([...confirm(),['packageGroups',other],[other+'-plan','p2'],...about('p2')]),'dropoff_price_unknown');
  for(const bad of [[...confirm(),['packageGroups',other]],[...confirm(),[other+'-plan',PLAN]],[...confirm(),[GROUP+'-plan','p2']],[...confirm(),['packageGroups',GROUP]],confirm().filter(([k])=>k!=='packageGroups'),confirm(undefined,''),
    ...['type','packagePlanOptions','planGroupOptionName'].flatMap(f=>[confirm().filter(([k])=>k!==PLAN+'-'+f),[...confirm(),[PLAN+'-'+f,'x']]])])
    assert.equal(at(bad),'unclear_dropoff_choice');
  for(const extra of [['item',ITEM],[ITEM+'-displayableOfferingId-chosen','bWlxAAA']]) assert.equal(at([...confirm(),extra]),'unclear_refund_choice');
});

test('prices come only from rows that are clear about them',()=>{
  const read=html=>readPrices(answer(html)), known=(plan,type,free)=>({plan,about:[type,OPTION+plan,type],free});
  assert.deepEqual(read(row('a','Dropoff','FREE')+row('b','Dropoff','$6.99')+row('c','Pickup','$0.00')),[known('a','Dropoff',true),known('b','Dropoff',false),known('c','Pickup',true)]);
  assert.deepEqual(read("<DIV class='x method-option-section'><input name='a-type' value='T'><input name='a-packagePlanOptions' value='O'><input name='a-planGroupOptionName' value='N'><b id='a-chargeInfo'>&#36;7.99</b></DIV>"),[{plan:'a',about:['T','O','N'],free:false}]);
  for(const price of ['','Free today','FREE $6.99','-$6.99','$6','6.99','</span><span>$6.99</span><span>FREE','<!-- FREE -->']) assert.deepEqual(read(row('a','Dropoff',price)),[],price);
  assert.deepEqual(read(row('a','Dropoff','FREE','<b>$6.99</b>')),[]);
  assert.deepEqual(read(row('a','Dropoff','FREE','<input name="b-type" value="Pickup">')),[]);
  for(const drop of [0,1,3]) assert.deepEqual(read(row('a','Dropoff','FREE','',about('a','Dropoff').toSpliced(drop,1))),[]);
  assert.deepEqual(read(row('a','Dropoff','FREE','<input name="a-packagePlanOptions" value="x">')),[]);
  assert.deepEqual(read(row('a','Dropoff','$6.99')+row('a','Dropoff','FREE')),[]);
  assert.deepEqual(read('<input name="a-type" value="T"><b id="a-chargeInfo">FREE</b>'),[]);
  for(const text of ['','<html>','null','[]','{"htmlData":5}','{}']) assert.deepEqual(readPrices(text),[]);
  assert.deepEqual(read('<div>'.repeat(5000)+'x'),[]); // very deep pages don't break it
});

test('every other submission under the Returns Center is named or refused',()=>{
  const post=p=>step('POST',p);
  for(const [path,what] of [['methods/a-1','methods'],['contract/a-1','contract'],['ledger/a-1','ledger'],['cart/a-1','cart'],['resolutions','resolutions'],['conversation','conversation'],
    ['publishPREXEventsGroupBatch','publishPREXEventsGroupBatch'],['lean-returns-guard','lean-returns-guard']]) assert.equal(post('/spr/returns/'+path),what);
  for(const path of ['','confirm','contract','contract/','contract/a/b','contract/a;x=1','Contract/a','contract//a','%63ontract/a','cancel/a','methods/../contract/a','ledger/%2e%2e','ledger/..']) assert.equal(post('/spr/returns/'+path),'unknown',path);
  for(const path of ['/SPR/returns/contract/a','//spr/returns/contract/a','/spr//returns/contract/a','/ap/signin/../../spr/returns/contract/a','/spr%2Freturns/contract/a']) assert.equal(post(path),'unknown',path);
  for(const path of ['/ap/signin','/checkpoint/validate','/your-returns/load-more']) assert.equal(post(path),null);
  for(const path of ['cart','confirmation/a','dropOffWidget/getStores','label/a','prep']) assert.equal(step('GET','/spr/returns/'+path),null);
  for(const path of ['/spr/returns/contract/a','/spr/returns/methods/a','/spr/returns/%63ontract/a']) assert.equal(step('GET',path),'unknown');
});

test('shipped limits: safe defaults that the policy config accepts',()=>{
  assert.ok(validLimits(LIMITS));
  assert.deepEqual([LIMITS.card,LIMITS.balance,LIMITS.replacement,LIMITS.paid_dropoff],['allow','ask','ask','never']);
  for(const bad of [{},{...LIMITS,card:'maybe'},{...LIMITS,'dropoff:a b':'allow'},{...LIMITS,refund:'allow'},{...LIMITS,balance:undefined}]) assert.ok(!validLimits(bad));
});

test('checker image: pinned base and dependencies, the same versions these tests use',()=>{
  assert.match(file('checker/Dockerfile'),/^FROM node:24-bookworm-slim@sha256:[0-9a-f]{64}$/m);
  assert.match(file('checker/Dockerfile'),/npm ci --ignore-scripts/);
  // The packed files are owner-only, and the service doesn't run as their owner.
  assert.match(file('checker/Dockerfile'),/^COPY \*\.mjs \*\.proto \.\/\n(?:#.*\n)?RUN chmod a\+r package\.json \*\.mjs \*\.proto\nUSER node$/m);
  const lock=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8')).packages, mine=lock('./openshell/checker/package-lock.json'), repo=lock('../../package-lock.json');
  for(const [name,p] of Object.entries(mine)) if(name) {
    assert.match(p.integrity,/^sha512-/);
    if(!/types/.test(name)) assert.equal(p.version,repo[name]?.version,name);
  }
  assert.deepEqual(readdirSync(new URL('checker/',dir)).sort(),['Dockerfile','answers.mjs','extension.proto','package-lock.json','package.json','rule.mjs','rules.mjs','service.mjs','supervisor_middleware.proto']);
});

const M='/spr/returns/methods/', C='/spr/returns/contract/';
// The real service over gRPC, driven the way OpenShell drives it.
async function service(t) {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'), clock={now:0};
  const lines=[], server=createServer(l=>lines.push(l),{key:publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64url'),now:()=>clock.now});
  const port=await new Promise((ok,fail)=>server.bindAsync('127.0.0.1:0',grpc.ServerCredentials.createInsecure(),(e,p)=>e ? fail(e) : ok(p)));
  const at='127.0.0.1:'+port, plain=grpc.credentials.createInsecure(), hooks=new proto.HttpHooks(at,plain), main=new proto.SupervisorMiddleware(at,plain);
  t.after(()=>{ hooks.close(); main.close(); server.forceShutdown(); });
  const struct=o=>({fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,{stringValue:v}]))});
  const modes=['HTTP_BODY_MODE_WHOLE_BODY'], form=[{name:'content-type',value:'application/x-www-form-urlencoded; charset=UTF-8'}];
  let n=0;
  const talk=(method,preflight,body)=>new Promise((ok,fail)=>{
    const call=hooks[method](); let last;
    call.on('data',r=>{ last=r; if(r.preflight_result?.inspect) { call.write({begin:{}}); call.write({whole_body:{data:Buffer.from(body)}}); } });
    call.on('end',()=>ok(last)); call.on('error',fail);
    call.write({preflight:{permitted_body_modes:modes,limits:{max_whole_body_bytes:1048576},...preflight}});
  });
  const context=id=>({request_id:id,sandbox_id:'box'});
  const send=async(path,fields='',{limits=LIMITS,id='r'+ ++n,headers=form,query=QUERY,...more}={})=>{
    const r=await talk('EvaluateHttpRequestHook',{request:{target:{method:'POST',path,query},headers},config:struct(limits),context:context(id),...more},typeof fields==='string' ? fields : encode(fields));
    return r.deny?.diagnostics.reason_code ?? 'allow';
  };
  const reply=(path,id,body,more={})=>talk('EvaluateHttpResponseHook',{response:{target:{method:'POST',path},status_code:200},context:context(id),...more},body);
  const validate=limits=>new Promise((ok,fail)=>main.ValidateConfig({config:struct(limits)},(e,r)=>e ? fail(e) : ok(r.valid)));
  // Chat rules, signed as the plugin does.
  const tell=(body,more={})=>send('/spr/returns/lean-returns-guard',JSON.stringify(body),{declared_body_bytes:9,...more});
  const rules=async(op,rules={},more={})=>{
    const signed=JSON.stringify({nonce:(await tell({ask:[]},more)).split('_')[1],op,rules,ask:[]});
    return (await tell({signed,sig:sign(null,Buffer.from(SIGNED_AS+signed),privateKey).toString('base64url')},more)).replace(/^s_[0-9a-f]{32}_/,'');
  };
  // Up to the refund step in the recorded order: cart, cart, conversation, resolutions, and Amazon's options.
  const start=async(contract='one',items=[ITEM])=>{
    const id='o'+ ++n;
    for(const step of ['cart/'+contract,'cart/'+contract,'conversation','resolutions']) assert.equal(await send('/spr/returns/'+step,'x=1',{id,query:''}),'allow');
    assert.ok((await reply('/spr/returns/resolutions',id,options(items,{contract}))).whole_body_result.unchanged);
  };
  assert.equal(await send('/spr/returns/cart/one'),'rules_not_loaded');
  assert.equal(await rules('set'),'i'); assert.equal(await send(M+'one'),'return_not_started');
  assert.equal(await rules('start'),'o'); lines.length=0; // as return_guard does
  // A confirm that, if it gets through, Amazon turns down, so the return stays open.
  const tried=async(path,fields,more={})=>{ const id='t'+ ++n, r=await send(path,fields,{id,...more}); if(r==='allow') await reply(path,id,'',{response:{target:{method:'POST',path},status_code:409}}); return r; };
  return {send,tried,reply,start,validate,lines,hooks,rules,tell,clock};
}
const PRICES=answer(row(PLAN,'PackageLess_UPSDropOff','FREE')+row('paid','Dropoff','$6.99')+row('other','Pickup','$7.99','',about('other','Pickup','UPSPickupRS1')));

test('service: the recorded order passes, and a confirm needs this return\'s last refund choice and price',async t=>{
  const {send,tried,reply,start,validate,lines}=await service(t), card=refund([ITEM,'card']);
  assert.equal(await validate(LIMITS),true); assert.equal(await validate({}),false);
  assert.equal(await send(M+'one',card),'refund_options_not_seen');
  await start();
  assert.equal(await tried(C+'one',confirm()),'refund_choice_not_checked');
  assert.equal(await send(M+'one',card,{id:'a'}),'allow');
  assert.equal(await tried(C+'one',confirm()),'dropoff_price_unknown'); // Amazon hasn't answered
  assert.ok((await reply(M+'one','a',PRICES)).whole_body_result.unchanged);
  for(let i=0;i<3;i++) assert.equal(await send('/spr/returns/ledger/one',confirm()),'allow');
  assert.equal(await tried(C+'one',confirm()),'allow');
  assert.equal(await tried(C+'two',confirm()),'refund_choice_not_checked');
  assert.equal(await tried(C+'one',confirm('Dropoff','paid')),'paid_dropoff_not_allowed');
  assert.equal(await tried(C+'one',change(confirm(),PLAN+'-packagePlanOptions',OPTION+'other')),'dropoff_price_unknown');
  assert.equal(await tried(C+'one',confirm(),{limits:{...LIMITS,card:'never'}}),'card_refund_not_allowed');
  // CHANGE: the refund step again with the same options. A refused choice voids the last one; a late answer can't revive it.
  assert.equal(await send(M+'one',refund([ITEM,'replacement'])),'replacement_not_allowed');
  await reply(M+'one','a',PRICES);
  assert.equal(await tried(C+'one',confirm()),'refund_choice_not_checked');
  assert.equal(await send(M+'one',card,{id:'b'}),'allow'); await reply(M+'one','b',PRICES);
  assert.equal(await tried(C+'one',confirm()),'allow');
  // Anything that may change the items needs Amazon's options again, and an answer from before doesn't count.
  for(const path of ['cart/one','conversation','resolutions']) {
    assert.equal(await send('/spr/returns/'+path,'x=1',{id:'late'}),'allow');
    assert.equal(await tried(C+'one',confirm()),'refund_choice_not_checked'); assert.equal(await send(M+'one',card),'refund_options_not_seen');
    if(path==='resolutions') await send('/spr/returns/cart/one');
    await reply('/spr/returns/resolutions','late',options([ITEM])); assert.equal(await send(M+'one',card),'refund_options_not_seen');
    await start(); await send(M+'one',card,{id:'c'}); await reply(M+'one','c',PRICES); assert.equal(await tried(C+'one',confirm()),'allow');
  }
  // An answer that is an error, unreadable or for another request teaches nothing.
  await send(M+'one',card,{id:'d'});
  await reply(M+'one','a',PRICES); await reply(M+'one','d','<html>'); await reply(M+'one','d',PRICES,{permitted_body_modes:[]});
  await reply(M+'one','d',PRICES,{response:{target:{method:'POST',path:M+'one'},status_code:500}});
  assert.equal(await tried(C+'one',confirm()),'dropoff_price_unknown');
  assert.equal(await send('/spr/returns/lean-returns-guard'),'return_check_active');
  assert.equal(await send('/spr/returns/cancel/one'),'unexpected_returns_request');
  assert.equal(await send('/ap/signin','x'),'allow');
  assert.doesNotMatch(lines.join('\n'),/abcdefgh|bWlx|0000|miq|card-1|\bone\b|\/spr/);
});

test('service: a return ends when Amazon accepts its confirm, and the next one needs return_guard',async t=>{
  const {send,reply,start,rules}=await service(t), card=refund([ITEM,'card']), ready=async()=>{ await start(); await send(M+'one',card,{id:'a'}); await reply(M+'one','a',PRICES); };
  const accepted=(id,status_code)=>reply(C+'one',id,'',{response:{target:{method:'POST',path:C+'one'},status_code}});
  await ready();
  assert.equal(await send(C+'one',confirm(),{id:'x'}),'allow'); await accepted('other',303); await accepted('x',409); // Amazon said no: still the same return
  assert.equal(await send(C+'one',confirm(),{id:'y'}),'allow'); await accepted('y',303);
  assert.equal(await send(C+'one',confirm()),'return_already_submitted'); // a second click can't make a duplicate
  assert.equal(await send('/spr/returns/cart/one'),'return_not_started');
  assert.equal(await rules('start'),'o'); assert.equal(await send(M+'one',card),'refund_options_not_seen');
  await ready(); assert.equal(await send(C+'one',confirm()),'allow');
});

test('service: two confirms in flight can\'t stretch one return into two',async t=>{
  const {send,reply,start,rules}=await service(t), credit=refund([ITEM,'balance']);
  const ready=async()=>{ await start(); const r=await send(M+'one',credit,{id:'a'}); await reply(M+'one','a',PRICES); return r; };
  const answered=(id,status_code)=>reply(C+'one',id,'',{response:{target:{method:'POST',path:C+'one'},status_code}});
  const everything=async no=>{ for(const [path,fields] of [[C+'one',confirm()],[M+'one',credit],['/spr/returns/cart/one','x=1'],['/spr/returns/conversation','x=1'],['/spr/returns/resolutions','x=1']]) assert.equal(await send(path,fields),no,path); };
  const begin=async()=>{ await rules('cancel'); assert.equal(await rules('start',{balance:'allow'}),'o'); assert.equal(await ready(),'allow'); };
  await begin();
  const both=await Promise.all(['x','y'].map(id=>send(C+'one',confirm(),{id}))); assert.deepEqual(both.toSorted(),['allow','confirm_not_answered']);
  await everything('confirm_not_answered'); assert.equal(await rules('set',{balance:'allow'}),'p'); assert.equal(await rules('set',{balance:'allow',replacement:'allow'}),'rules_locked_during_return');
  const [won,lost]=both[0]==='allow' ? ['x','y'] : ['y','x']; await answered(won,303); await answered(lost,409);
  assert.equal(await send(C+'one',confirm()),'return_already_submitted'); assert.equal(await send('/spr/returns/cart/one'),'return_not_started');
  assert.equal(await rules('start',{balance:'never'}),'o'); assert.equal(await ready(),'amazon_balance_not_allowed');
  // Amazon refuses the confirm: the same return may try again, one confirm at a time.
  await begin(); assert.equal(await send(C+'one',confirm(),{id:'x'}),'allow'); await answered('x',409); assert.equal(await send(C+'one',confirm(),{id:'y'}),'allow'); await everything('confirm_not_answered');
});

test('service: a confirm with no clear answer blocks the return until it is cancelled or idle',async t=>{
  const {send,reply,start,rules,clock}=await service(t), credit=refund([ITEM,'balance']);
  const sent=async()=>{ await rules('cancel'); await rules('start',{balance:'allow'}); await start(); await send(M+'one',credit,{id:'a'}); await reply(M+'one','a',PRICES); assert.equal(await send(C+'one',confirm(),{id:'x'}),'allow'); };
  const answered=(id,status_code)=>reply(C+'one',id,'',{response:{target:{method:'POST',path:C+'one'},status_code}});
  await sent(); for(const status of [500,503,408,0]) await answered('x',status); assert.equal(await send(C+'one',confirm()),'confirm_not_answered');
  assert.equal(await rules('cancel'),'i'); await answered('x',409); // too late to reopen anything
  assert.equal(await send(C+'one',confirm()),'confirm_not_answered'); assert.equal(await send('/spr/returns/cart/one'),'return_not_started');
  // Neither the page's own previews nor return_guard keep the wait going past the limit.
  await sent(); clock.now+=IDLE_MS-1; await send('/spr/returns/ledger/one','x=1'); assert.equal(await rules('start',{balance:'allow'}),'p'); clock.now+=1;
  assert.equal(await send(C+'one',confirm()),'confirm_not_answered'); assert.equal(await rules('set'),'i');
  assert.equal(await rules('start'),'o'); assert.equal(await send(M+'one',credit),'refund_options_not_seen');
});

test('service: nothing revives a return after the idle limit',async t=>{
  const {send,reply,start,rules,clock}=await service(t);
  await rules('cancel'); await rules('start',{balance:'allow'}); await start(); await send(M+'one',refund([ITEM,'balance']),{id:'a'}); await reply(M+'one','a',PRICES);
  clock.now+=IDLE_MS-1; assert.equal(await send('/spr/returns/ledger/one','x=1'),'allow'); clock.now+=IDLE_MS-1; // a preview counts as activity while it lasts
  assert.equal(await rules('start',{balance:'allow'}),'o'); clock.now+=IDLE_MS;
  assert.equal(await send('/spr/returns/ledger/one','x=1'),'allow'); assert.equal(await send(C+'one',confirm()),'return_not_started'); assert.equal(await rules('set'),'i');
});

test('service: chat rules reach refunds and drop-offs, and a loosened one never reaches a return in progress',async t=>{
  const {send,tried,reply,start,rules,clock}=await service(t), card=refund([ITEM,'card']), swap=refund([ITEM,'replacement']), ups={'dropoff:PackageLess_UPSDropOff':'never'};
  const ready=async(fields=card)=>{ await start(); const r=await send(M+'one',fields,{id:'a'}); await reply(M+'one','a',PRICES); return r; };
  assert.equal(await ready(swap),'replacement_not_allowed'); await ready();
  assert.equal(await rules('set',ups),'o'); assert.equal(await tried(C+'one',confirm()),'dropoff_type_not_allowed'); // at once
  assert.equal(await rules('set',{}),'rules_locked_during_return'); assert.equal(await tried(C+'one',confirm()),'dropoff_type_not_allowed');
  assert.equal(await send(M+'one',swap,{limits:{...LIMITS,replacement:'allow'}}),'replacement_not_allowed'); // loosened on the host: from the next return
  assert.equal(await rules('cancel'),'i'); assert.equal(await rules('set',{replacement:'allow'}),'i'); assert.equal(await rules('start',{replacement:'allow'}),'o');
  // The old return's page can't carry on under the new rules: it has to choose its items again.
  const id='late'; for(const path of ['conversation','resolutions']) assert.equal(await send('/spr/returns/'+path,'x=1',{id}),'allow');
  await reply('/spr/returns/resolutions',id,options([ITEM])); assert.equal(await send(M+'one',swap),'refund_options_not_seen');
  assert.equal(await ready(swap),'allow'); assert.equal(await tried(C+'one',confirm()),'allow');
  assert.equal(await tried(C+'one',confirm(),{limits:{...LIMITS,replacement:'never'}}),'replacement_not_allowed');
  clock.now+=IDLE_MS; assert.equal(await tried(C+'one',confirm()),'return_not_started');
});

test('service: a type Amazon adds later can be allowed once it was seen',async t=>{
  const {send,reply,start,rules,tell}=await service(t), type='dropoff:Whole_Foods_New';
  const ready=async(fields,prices=PRICES)=>{ await start(); const r=await send(M+'one',fields,{id:'a'}); await reply(M+'one','a',prices); return r; };
  const letter=async()=>(await tell({ask:[type]})).at(-1);
  assert.equal(await letter(),'u'); await ready(refund([ITEM,'card']),answer(row(PLAN,'Whole_Foods_New','FREE'))); assert.equal(await letter(),'o');
  assert.equal(await send(C+'one',confirm('Whole_Foods_New')),'dropoff_type_not_allowed');
  assert.equal(await rules('set',{[type]:'allow'}),'rules_locked_during_return');
  await rules('cancel'); assert.equal(await rules('start',{[type]:'allow'}),'o'); await ready(refund([ITEM,'card']),answer(row(PLAN,'Whole_Foods_New','FREE')));
  assert.equal(await send(C+'one',confirm('Whole_Foods_New'),{limits:{...LIMITS,[type]:'never'}}),'dropoff_type_not_allowed'); // the host can still forbid it
  assert.equal(await send(C+'one',confirm('Whole_Foods_New')),'allow');
});

test('service: purchases and unknown names are nothing a rule can touch',async t=>{
  const {rules,tell}=await service(t);
  for(const name of ['purchases','checkout','/gp/buy','dropoff:']) assert.equal(await rules('set',{[name]:'allow'}),'rules_message_unreadable');
  assert.equal(await tell({ask:[]},{limits:{}}),'return_check_active'); assert.equal(await tell({ask:[]},{permitted_body_modes:[]}),'return_check_active');
});

test('service: two sessions of one return never share a choice',async t=>{
  const {send,reply,start}=await service(t), other='22222222-0000-4000-8000-000000000009', query='returnSessionId='+other+'&recordData=true';
  await start(); await send(M+'one',refund([ITEM,'card']),{id:'a'}); await reply(M+'one','a',PRICES);
  assert.equal(await send(M+'one',refund([ITEM,'card']),{query}),'refund_options_not_seen');
  assert.equal(await send(C+'one',confirm(),{query}),'unclear_return_session');
  assert.equal(await send(C+'one',change(confirm(),'returnSessionId',other),{query}),'refund_choice_not_checked');
  assert.equal(await send(C+'one',confirm()),'allow');
});

test('service: starting a second return voids the first',async t=>{
  const {send,reply,start}=await service(t);
  await start(); await send(M+'one',refund([ITEM,'card']),{id:'a'}); await reply(M+'one','a',PRICES);
  await start('two');
  assert.equal(await send(C+'one',confirm()),'refund_choice_not_checked');
  assert.equal(await send(M+'one',refund([ITEM,'card'])),'refund_options_not_seen');
  assert.equal(await send(M+'two',refund([ITEM,'card'])),'allow');
});

test('service: a choice voided while a confirm is still arriving stops that confirm',async t=>{
  const {send,reply,start,hooks}=await service(t);
  await start(); await send(M+'one',refund([ITEM,'card']),{id:'a'}); await reply(M+'one','a',PRICES);
  const call=hooks.EvaluateHttpRequestHook(), next=()=>new Promise((ok,fail)=>{ call.once('data',ok); call.once('error',fail); });
  call.write({preflight:{permitted_body_modes:['HTTP_BODY_MODE_WHOLE_BODY'],limits:{max_whole_body_bytes:1048576},context:{request_id:'x',sandbox_id:'box'},
    config:{fields:Object.fromEntries(Object.entries(LIMITS).map(([k,v])=>[k,{stringValue:v}]))},
    request:{target:{method:'POST',path:C+'one',query:QUERY},headers:[{name:'content-type',value:'application/x-www-form-urlencoded'}]}}});
  assert.ok((await next()).preflight_result.inspect);
  await send('/spr/returns/cart/one');
  call.write({whole_body:{data:Buffer.from(encode(confirm()))}});
  assert.equal((await next()).deny.diagnostics.reason_code,'refund_choice_not_checked');
});

test('service: a message it cannot handle is refused at once',async t=>{
  const {hooks,lines}=await service(t);
  for(const [method,denied] of [['EvaluateHttpRequestHook','deny'],['EvaluateHttpResponseHook','block_delivery']]) {
    const call=hooks[method](), started=Date.now(), first=await new Promise((ok,fail)=>{ call.on('data',ok); call.on('error',fail); call.write({whole_body:{data:Buffer.from('x')}}); });
    assert.equal(first[denied].diagnostics.reason_code,'checker_error'); assert.ok(Date.now()-started<1000);
  }
  assert.deepEqual(lines,['DENY checker_error message','DENY checker_error message']);
});

test('service: compressed, oddly typed or extra-field submissions are refused unread',async t=>{
  const {send,start}=await service(t), card=refund([ITEM,'card']);
  await start();
  for(const more of [{permitted_body_modes:[]},{headers:[]},{headers:[{name:'content-type',value:'application/json'}]},{headers:[{name:'content-type',value:'multipart/form-data; boundary=x'}]},
    {headers:[{name:'content-type',value:'application/x-www-form-urlencoded'},{name:'content-type',value:'text/plain'}]},{query:QUERY+'&item=x'},{query:QUERY+';item=x'},{query:''}])
    for(const path of [M,C]) assert.equal(await send(path+'one',card,more),'cannot_read_submission');
  assert.equal(await send(M+'one',''),'cannot_read_submission');
  assert.equal(await send(M+'one',card,{limits:{}}),'limits_unreadable');
  assert.equal(await send(M+'one',card),'allow');
});
