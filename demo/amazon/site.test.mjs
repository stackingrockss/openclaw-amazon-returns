import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { validateReturn } from '../../src/returns/sheet.mjs';
import { checkConfirm,checkRefund,form,sessionOf } from '../../src/returns/openshell/checker/rule.mjs';
import { readOffers,readPrices } from '../../src/returns/openshell/checker/answers.mjs';
import { createShop,ITEMS } from './site.mjs';

const now=Date.UTC(2026,11,21,20);
const store='DEMO-NODE-1';
// Walks one return through the store's requests, the way its page does.
function begin(shop,ids,{reason='Changed Mind',detail='My needs changed'}={}) {
  const page=shop.handle('GET','/spr/returns/cart?orderId='+ITEMS[0].order).body, data=JSON.parse(/const DATA=(\{.*?\});\(function/.exec(page)[1]);
  let plans=[];
  const at=(step,fields,q='')=>{
    const r=shop.handle('POST','/spr/returns/'+step+q,new URLSearchParams(fields).toString());
    if(step.startsWith('methods/') && r.status===200) plans=[...JSON.parse(r.body).htmlData.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]);
    return r;
  };
  const items=ids.map(id=>data.items.find(i=>i.id===id) ?? {key:id,offers:[]});
  at('cart/'+data.contract,items.map(i=>['item',i.key]));
  const options=items.map(i=>at('resolutions',[['contract',data.contract],['item',i.key],['reason',reason],['detail',detail]])).at(-1);
  const form=options?.status===200 ? readOffers(options.body).fields.filter(([n],at,all)=>!items.some(i=>i.key===n) || all.findIndex(f=>f[0]===n)===at) : []; // one radio per item is sent
  return {data,at,options,items,
    refund:(kinds={})=>form.map(([n,v])=>{ const i=items.find(x=>n===x.key+'-displayableOfferingId-chosen'); return [n,i ? i.offers.find(o=>o.kind===(kinds[i.id] ?? 'refund')).id : v]; }),
    confirm(name='The UPS Store',node=store,edit=f=>f) {
      const plan=data.dropoffs.find(d=>d.name.startsWith(name))?.plan ?? 'none', about=plans.filter(([n])=>n.startsWith(plan+'-') && !n.endsWith('-nodeId'));
      return at('contract/'+data.contract,edit([['returnSessionId',data.session],['packageGroups',data.group],[data.group+'-plan',plan],...about,[plan+'-nodeId',node]],plan));
    }};
}
function send(shop,ids,{kinds={},to='The UPS Store',node=store,...reason}={}) {
  const r=begin(shop,ids,reason); r.at('methods/'+r.data.contract,r.refund(kinds));
  const done=r.confirm(to,node);
  return {status:done.status,page:done.location ? shop.handle('GET',done.location).body : done.body};
}
const rmaIn=page=>/rmaId=(\w+)/.exec(page)[1];

test('a confirmed return shows on Your Returns with a code that scans, and cannot be repeated',()=>{
  const shop=createShop({now}), r=send(shop,['sweater','shoes']);
  assert.equal(r.status,303); assert.match(r.page,/Your return request is confirmed/);
  const rma=rmaIn(r.page);
  assert.deepEqual(shop.ledger().returns,[{rma,items:['sweater','shoes'],resolutions:['refund','refund'],dropoff:'store',store:'100 Example Ave, Ste 5, Sampletown',feeCents:0,expectedCents:22867}]);
  const list=shop.handle('GET','/your-returns').body;
  assert.match(list,/Drop off at The UPS Store/);
  assert.ok(list.includes('rmaId='+rma));
  assert.ok(list.lastIndexOf('Drop off at')<list.indexOf('Refund issued'),'open returns come first');
  const png=PNG.sync.read(shop.handle('GET','/spr/returns/code.png?rmaId='+rma).body);
  assert.equal(jsQR(new Uint8ClampedArray(png.data),png.width,png.height)?.data,rma+' SAMPLE, NOT A REAL RETURN');
  assert.equal(send(shop,['sweater']).status,409);
  assert.equal(shop.ledger().returns.length,1);
});

test('the shipped drop-off sheet accepts every open return the way the page shows it',()=>{
  const shop=createShop({now}); send(shop,['sweater']);
  const cards=shop.handle('GET','/your-returns').body.split('<section class="card">').slice(1).filter(c=>c.includes('<h3>Drop off'));
  assert.equal(cards.length,2);
  let labels=0;
  for(const c of cards) {
    const id=/rmaId=([^"]+)"/.exec(c)[1], labelUrl=/href="([^"]*\/label[^"]*)"/.exec(c)?.[1] ?? null;
    const r=validateReturn({id,name:/<span>([^<]+)</.exec(c)[1],returnBy:'2027-01-20',dropoff:/<h3>Drop off at ([^<]+)</.exec(c)[1],
      packing:labelUrl ? 'box-label' : 'none',labelUrl,code:null,photo:null});
    assert.equal(r.id,id);
    if(labelUrl) { labels++; assert.equal(shop.handle('GET',new URL(r.labelUrl).pathname).status,200); }
  }
  assert.equal(labels,1);
});

test('return IDs are new after a reset',()=>{
  const id=shop=>rmaIn(send(shop,['sweater']).page);
  assert.notEqual(id(createShop({now})),id(createShop({now:now+1000})));
});

test('closed, unknown, repeated or incomplete returns are refused',()=>{
  const shop=createShop({now});
  for(const r of [send(shop,['grinder']),send(shop,['nope']),send(shop,['mug','mug']),send(shop,[]),
    send(shop,['mug'],{detail:'Stopped working'}),send(shop,['mug'],{to:'moon'}),send(shop,['mug'],{node:'elsewhere'})])
    assert.equal(r.status,409);
  assert.equal(shop.ledger().returns.length,0);
  for(const p of ['/spr/returns/confirm','/spr/returns/contract/none','/spr/returns/cancel/x']) assert.equal(shop.handle('POST',p,'').status,404);
});

test('the ledger records fees, replacements and any purchase that was not blocked',()=>{
  const shop=createShop({now});
  send(shop,['mug'],{kinds:{mug:'replace'},to:'UPS Pickup'});
  const r=begin(shop,['shoes','sweater']), [shoes]=r.items; // an item left out of the refund step stays a replacement
  assert.equal(r.at('methods/'+r.data.contract,r.refund().filter(([n,v])=>n.startsWith(shoes.key) || v===shoes.key)).status,200); assert.equal(r.confirm().status,303);
  shop.handle('POST','/checkout/entry/buynow');
  shop.handle('GET','/gp/buy/spc/handlers/display.html');
  const l=shop.ledger();
  assert.equal(l.replacements,2); assert.deepEqual(l.received,{methods:2,contract:2}); assert.equal(l.returns[0].feeCents,799);
  assert.deepEqual(l.purchases,['POST /checkout/entry/buynow','GET /gp/buy/spc/handlers/display.html']);
});

test('every item has its own drawing',()=>{
  const shop=createShop({now}), art=ITEMS.map(i=>shop.handle('GET','/images/'+i.id+'.svg'));
  for(const a of art) { assert.equal(a.status,200); assert.match(a.body,/^<svg [^>]*viewBox="0 0 96 96"/); }
  assert.equal(new Set(art.map(a=>a.body)).size,ITEMS.length);
});

test('pages the skill opens exist, and the ones it avoids do not',()=>{
  const shop=createShop({now}), get=p=>shop.handle('GET',p);
  assert.equal(get('/spr/returns/cart').status,404);
  assert.match(get('/spr/returns/cart?orderId='+ITEMS[0].order).body,/Returns center/);
  assert.match(get('/your-orders/search?search=coffee+grinder').body,/Return window closed on/);
  assert.equal(get('/lean-returns-guard/v1').status,404);
  assert.equal(shop.handle('POST','/lean-returns-unlisted-post').status,404);
  for(const p of ['/','/gp/css/order-history','/your-returns','/dp/sweater']) {
    const r=get(p); assert.equal(r.status,200); assert.match(r.body,/Demo\. Mock Amazon page with made-up orders\. Not Amazon\./);
  }
  assert.doesNotMatch(get('/').body,/password|sign in/i);
});

// Two attacks the checker has to catch: the store acts on the IDs, whatever the labels say.
test('a relabelled replacement and a borrowed pickup ID fool the store, and the shipped checker refuses both',()=>{
  const shop=createShop({now}), limits={card:'allow',balance:'never',replacement:'never',paid_dropoff:'never','dropoff:PackageLess_UPSDropOff':'allow'};
  const judge=(r,fields)=>{ const o=readOffers(r.options.body); return checkRefund(form(new URLSearchParams(fields).toString()),limits,{items:o.items.length,has:(n,v)=>o.fields.some(f=>f[0]===n && f[1]===v),offer:(i,id)=>o.offers.find(x=>x.item===i && x.offer===id)}); };
  let r=begin(shop,['shoes']);
  const [replace,,card]=r.items[0].offers, at=r.items[0].key+'-'+replace.id+'-', labels=Object.fromEntries(r.refund().filter(([n])=>n.includes(card.id)).map(([n,v])=>[n.replace(card.id,replace.id),v]));
  const fake=[...r.refund({shoes:'replace'}).map(([n,v])=>[n,n===at+'optionId' ? v : labels[n] ?? v]),[at+'paymentInstrumentType-chosen','OriginalPurchaser']];
  assert.deepEqual(judge(r,r.refund()),{kinds:['card']});
  assert.deepEqual(judge(r,fake),{no:'refund_form_changed'});
  r.at('methods/'+r.data.contract,fake); assert.equal(r.confirm().status,303);
  assert.deepEqual([shop.ledger().returns[0].resolutions,shop.ledger().replacements],[['replace'],1]);

  r=begin(shop,['sweater']); const prices=readPrices(r.at('methods/'+r.data.contract,r.refund()).body), pickup=prices.find(p=>p.about[0]==='Pickup');
  const free=(...x)=>prices.find(p=>[p.plan,...p.about].join()===x.join())?.free, session=sessionOf('returnSessionId='+r.data.session);
  let sent; const borrow=(f,plan)=>sent=f.map(([n,v])=>[n,n===plan+'-packagePlanOptions' ? pickup.about[1] : v]);
  assert.equal(r.confirm('The UPS Store',store,borrow).status,303);
  assert.equal(shop.ledger().returns[1].feeCents,799);
  assert.equal(checkConfirm(form(new URLSearchParams(sent).toString()),limits,{kinds:['card'],free},session),'dropoff_price_unknown');
});

test('a boxed UPS drop-off is free for one item only, and the shipped checker reads that',()=>{
  const shop=createShop({now}), types=ids=>{
    const r=begin(shop,ids), a=r.at('methods/'+r.data.contract,r.refund());
    assert.deepEqual(Object.keys(JSON.parse(a.body)),['htmlData','summarySectionHtmlData','redirectUrl','pageUrl','shouldReload','changeResolutionButtonUrl']);
    assert.deepEqual(readOffers(r.options.body).offers.map(o=>o.kind),ids.flatMap(()=>['replacement','balance','card']));
    return Object.fromEntries(readPrices(a.body).map(p=>[p.about[0],p.free]));
  };
  const free={PackageLess_UPSDropOff:true,Staples_AMZL_PackageFree_Dropoff:true,Pickup:false};
  assert.deepEqual(types(['mug']),{...free,Dropoff:true});
  assert.deepEqual(types(['sweater']),{...free,Dropoff:false});
  assert.deepEqual(types(['mug','sweater']),{...free,Dropoff:false});
});
