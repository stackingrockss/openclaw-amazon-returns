// A local stand-in for the Amazon pages the returns skill uses. Fictional
// account, orders, stores and codes. It is served as www.amazon.com only inside
// the isolated demo lab (see run.sh), so the plugin and its OpenShell policy run
// unchanged. Plain styling and no Amazon artwork, on purpose. No sign-in page.
// The refund options, refund (methods), summary (ledger) and confirm (contract)
// requests and the price rows use the field names and structure Amazon sent on
// December 21, 2026, with made-up IDs. Where Amazon's format isn't known, the code
// says so. The store acts on IDs and ignores the labels sent with them, so a request
// that says one thing and selects another gets what it selects.
import { randomBytes,randomUUID } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { PNG } from 'pngjs';
import { ART } from './art.mjs';

const day=86400000;
const usd=cents=>'$'+(cents/100).toFixed(2);
const show=d=>d.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export const ITEMS=[
  {id:'sweater',order:'000-0000001-0000001',name:'Ugly Christmas sweater, light-up reindeer, M, red',cents:8999,tax:801,delivered:6},
  {id:'shoes',order:'000-0000002-0000002',name:'Running shoes, size 10, grey',cents:11999,tax:1068,delivered:4},
  {id:'mug',order:'000-0000003-0000003',name:'Ceramic travel mug, 16 oz, blue',cents:2450,tax:218,delivered:3,small:true},
  {id:'grinder',order:'000-0000004-0000004',name:'Burr coffee grinder, black',cents:4500,tax:401,delivered:75,closed:true},
  {id:'snowman',order:'000-0000005-0000005',name:'Inflatable snowman, 12 ft',cents:3899,tax:347,delivered:12},
  {id:'case',order:'000-0000006-0000006',name:'Phone case, clear',cents:1599,tax:142,delivered:20},
];
const STORES=[
  {node:'DEMO-NODE-1',name:'The UPS Store',address:'100 Example Ave, Ste 5, Sampletown'},
  {node:'DEMO-NODE-2',name:'The UPS Store',address:'2400 Placeholder Blvd, Sampletown'},
];
// type is Amazon's name for the option. A boxed UPS drop-off is free for a small item only.
export const DROPOFFS=[
  {id:'pickup',type:'Pickup',name:'UPS Pickup',place:'UPS Pickup',cents:799,box:true,label:false},
  {id:'store',type:'PackageLess_UPSDropOff',name:'The UPS Store',place:'The UPS Store',cents:0,box:false,label:false,stores:STORES},
  {id:'staples',type:'Staples_AMZL_PackageFree_Dropoff',name:'Staples',place:'Staples',cents:0,box:false,label:false},
  {id:'label',type:'Dropoff',name:'UPS dropoff - box and label needed',place:'Any UPS dropoff',cents:699,smallFree:true,box:true,label:true},
];
const KINDS={replace:['Replacement','Exchange'],balance:['StandardRefund','Refund','ElectronicGiftCertificate'],refund:['StandardRefund','Refund','OriginalPurchaser']};
const CARD='Visa ending in 0000';
const REASONS={
  Damaged:['Item arrived damaged'],Defective:['Stopped working'],'Too Large':['Too large overall'],'Too Small':['Too small overall'],
  'Not as Expected':['Different from the description'],'Changed Mind':['My needs changed','Found a better price'],
  'Ordering Issue':['Ordered by mistake'],'Delivery Issue':['Arrived too late'],'Received Wrong Item':['Wrong item was sent'],
};

function codePng(text) {
  const qr=qrcode(0,'M'); qr.addData(text); qr.make();
  const n=qr.getModuleCount(), scale=4, size=(n+8)*scale, png=new PNG({width:size,height:size});
  png.data.fill(255);
  for(let y=0;y<n*scale;y++) for(let x=0;x<n*scale;x++) if(qr.isDark(Math.floor(y/scale),Math.floor(x/scale))) {
    const at=((y+4*scale)*size+x+4*scale)*4; png.data[at]=png.data[at+1]=png.data[at+2]=0;
  }
  return PNG.sync.write(png);
}

export function createShop({now=Date.now()}={}) {
  // Amazon return IDs are letters and digits. The time keeps them new after every reset,
  // so a saved drop-off sheet never mixes up two runs.
  const run='DEMO'+Math.floor(now/1000).toString(36).toUpperCase();
  const start=new Date(now), today=new Date(Date.UTC(start.getFullYear(),start.getMonth(),start.getDate()));
  const from=days=>new Date(+today+days*day);
  const returns=[], ledger={returns:[],rejected:[],purchases:[],replacements:0,received:{methods:0,contract:0}};
  const contracts=new Map();
  const add=(ids,{dropoff,store=null,state='open',days=30})=>{
    const r={rma:run+'R'+String(returns.length+1),ids,dropoff,store,state,by:from(days)};
    returns.push(r); return r;
  };
  add(['snowman'],{dropoff:'label',days:18});
  add(['case'],{dropoff:'staples',state:'refunded',days:10});
  const item=id=>ITEMS.find(i=>i.id===id);
  const returned=id=>returns.some(r=>r.ids.includes(id));
  const total=ids=>ids.reduce((sum,id)=>sum+item(id).cents+item(id).tax,0);

  const fee=(p,ids)=>p.smallFree && ids.every(id=>item(id).small) ? 0 : p.cents;

  // One return in progress. Until the refund step arrives, every item is a
  // replacement: that is what Amazon preselects.
  function begin() {
    const id=(n,make)=>Array.from({length:n},make);
    const option=()=>'miq://document:1.0/Resolution/amazon:1.0/ResolutionOption:1.0/'+randomUUID();
    const c={id:randomUUID(),session:randomUUID(),group:randomUUID(),picked:[],reasons:{},chosen:{},
      plans:DROPOFFS.map(d=>({id:randomUUID(),option:'miq://document:1.0/ReturnTransportation/amazon:1.0/TransportationPlanGroupOption:1.0/'+randomUUID(),...d})),
      items:ITEMS.filter(i=>!i.closed && !returned(i.id)).map(i=>({id:i.id,options:{Exchange:option(),Refund:option()},
        key:id(15,()=>String.fromCharCode(97+randomBytes(1)[0]%26)).join('')+'-'+randomBytes(8).toString('hex').slice(0,9),
        offers:Object.keys(KINDS).map(kind=>({kind,id:'bWlx'+randomBytes(24).toString('hex')}))}))};
    contracts.set(c.id,c); return c;
  }
  const reject=why=>{ ledger.rejected.push(why); return why; };
  const picked=(c,keys)=>{ const list=keys.map(k=>c.items.find(i=>i.key===k)); return list.length && list.every(Boolean) && new Set(list).size===list.length ? list : null; };

  // The refund step. Returns why not, or null.
  function choose(c,f) {
    const list=picked(c,f.getAll('item'));
    if(!list) return reject('no items');
    const chosen={};
    for(const i of list) {
      const offer=i.offers.find(o=>o.id===f.get(i.key+'-displayableOfferingId-chosen'));
      if(!offer) return reject('resolution');
      // Both refunds share one option ID; the replacement has its own.
      chosen[i.id]=f.get(i.key+'-'+offer.id+'-optionId')===i.options.Exchange ? 'replace' : offer.kind;
    }
    c.chosen=chosen; return null;
  }
  // The final confirm, checked the way a store would. The same item can't be returned twice.
  function submit(c,f) {
    const ids=c.picked, chosen=f.get(c.group+'-plan'), p=c.plans.find(x=>x.option===f.get(chosen+'-packagePlanOptions'));
    if(f.get('returnSessionId')!==c.session || !f.getAll('packageGroups').includes(c.group)) return {no:reject('session')};
    if(!ids.length) return {no:reject('no items')};
    for(const id of ids) {
      if(returned(id)) return {no:reject('already returned')};
      if(!REASONS[c.reasons[id]?.reason]?.includes(c.reasons[id].detail)) return {no:reject('reason')};
    }
    if(!p) return {no:reject('drop-off')};
    const store=p.stores ? p.stores.find(s=>s.node===f.get(chosen+'-nodeId')) : null;
    if(p.stores && !store) return {no:reject('store')};
    const kinds=ids.map(id=>c.chosen[id] ?? 'replace'), r=add(ids,{dropoff:DROPOFFS.find(d=>d.type===p.type).id,store:store?.address ?? null});
    r.contract=c.id; r.fee=fee(p,ids);
    ledger.replacements+=kinds.filter(k=>k==='replace').length;
    ledger.returns.push({rma:r.rma,items:ids,resolutions:kinds,dropoff:r.dropoff,store:r.store,feeCents:r.fee,
      expectedCents:ids.reduce((s,id,n)=>s+(kinds[n]==='replace' ? 0 : total([id])),0)-r.fee});
    return {r};
  }

  // The refund step's form, as Amazon's answer to the reason step holds it.
  function refundForm(c) {
    const hidden=(name,value)=>'<input type="hidden" name="'+name+'" value="'+value+'">';
    return '<form method="post" action="/spr/returns/methods/'+c.id+'?ref_=demo&amp;returnSessionId='+c.session+'&amp;recordData=true">'+hidden('anti-csrftoken-a2z','DEMO')
      +c.items.filter(i=>c.picked.includes(i.id)).map(i=>hidden('item',i.key)+hidden(i.key+'-itemSelected','checked')+hidden(i.key+'-displayableOfferingId-chosen',i.offers[0].id)
        +hidden(i.key+'-unitId','miq://document:1.0/Contract/amazon:1.0/Unit:1.0/'+c.id+'#'+i.id)+'<fieldset id="'+i.key+'-resolution-offerings-control-group">'+i.offers.map(o=>{
          const [offering,type,pay]=KINDS[o.kind], at=i.key+'-'+o.id+'-';
          return '<div class="a-row"><input type="radio" name="'+i.key+'" value="">'+hidden(at+'offering-chosen',offering)+hidden(at+'optionId',i.options[type])+hidden(at+'resolution-type-chosen',type)
            +(pay ? hidden(at+'refundPaymentInstrumentRequired','true')+hidden(at+'refundPaymentInstrumentIdRequired','false')+hidden(at+'paymentInstrumentType-chosen',pay)+hidden(at+'paymentInstrumentId-chosen',pay==='OriginalPurchaser' ? 'DEMO-CARD' : '')
              : hidden(at+'collateralRequired','true')+hidden(at+'collateralId','DEMO-CARD'))+'</div>';
        }).join('')+'</fieldset>').join('')+'</form>';
  }
  // One option, as Amazon's answer to the refund step lists it.
  function planRow(c,p) {
    const cents=fee(p,Object.keys(c.chosen)), hidden=(name,value='')=>'<input type="hidden" name="'+p.id+'-'+name+'" value="'+value+'" id="'+p.id+'-'+name+'">';
    return '<div class="a-row aok-hidden '+c.group+'-method-option-section method-option-section"> <div class="a-column a-span1"> <label><input id="'+p.id+'" type="radio" name="'+c.group+'" value=""></label> </div>'
      +' <div class="a-column a-span11 a-span-last"> <input type="hidden" name="'+p.id+'-packagePlanOptions" value="'+p.option+'">'
      +' <div class="a-row"> <div id="'+p.id+'-planDescription" class="a-column a-span10"> <span id="'+p.id+'-plan-name" class="a-text-bold">'+esc(p.name)+'</span> </div>'
      +' <div id="'+p.id+'-chargeInfo" class="a-column a-span2 a-text-right '+c.group+'-chargeInfo a-span-last"> <div class="a-section a-spacing-small a-text-right"> <span class="'+(cents ? 'a-color-price' : 'a-color-success')+' a-text-bold"> '+(cents ? usd(cents) : 'FREE')+' </span> </div> </div> </div>'
      +' <div id="'+p.id+'-select-to-show" class="a-row aok-hidden '+c.group+'-method-option-select-to-show-content"> '+hidden('type',p.type)+hidden('isStoreOrPlanSelectionRequired',String(Boolean(p.stores)))+hidden('isShadow','false')+hidden('planGroupOptionName',p.type)
      +(p.stores ? hidden('nodeId')+hidden('nodeOwnerId')+hidden('planName')+hidden('slotWindowStartTime')+hidden('slotWindowEndTime')+hidden('planOptionId') : '')+' </div> </div> </div>';
  }

  const page=(title,main,script='')=>'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>'+esc(title)+'</title><style>'+CSS+'</style></head><body>'
    +'<div class="demo">Demo. Mock Amazon page with made-up orders. Not Amazon.</div>'
    +'<nav><b>amazon.com (mock)</b><a href="/gp/css/order-history">Returns &amp; Orders</a><a href="/your-returns">Your Returns</a><span>Hello, Sam</span></nav>'
    +'<main>'+main+'</main><footer>Back to top</footer>'+(script ? '<script>'+script+'</script>' : '')+'</body></html>';
  const pic=it=>'<img class="pic" alt="'+esc(it.name)+'" src="/images/'+it.id+'.svg" width="96" height="96">';
  const place=r=>DROPOFFS.find(d=>d.id===r.dropoff);
  const windowText=it=>it.closed ? 'Return window closed on '+show(from(30-it.delivered)) : 'Return or replace items: Eligible through '+show(from(40));

  const orders=list=>list.map(it=>'<section class="card"><p>Order # '+it.order+' · Delivered '+show(from(-it.delivered))+'</p><div class="row">'+pic(it)
    +'<div><a href="/dp/'+it.id+'">'+esc(it.name)+'</a><p>'+usd(it.cents)+'</p><p>'
    +(returned(it.id) ? 'Return started' : windowText(it))+'</p>'
    +(!it.closed && !returned(it.id) ? '<a class="btn" href="/spr/returns/cart?orderId='+it.order+'">Return or replace items</a>' : '')+'</div></div></section>').join('');

  function yourReturns() {
    const open=returns.filter(r=>r.state==='open').reverse(), closed=returns.filter(r=>r.state!=='open').reverse();
    return page('Your Returns','<h1>Your Returns</h1>'+[...open,...closed].map(r=>{
      const p=place(r), isOpen=r.state==='open';
      return '<section class="card"><h3>'+(isOpen ? 'Drop off at '+esc(p.place) : 'Refund issued')+'</h3>'
        +(isOpen ? '<p>Return by '+show(r.by)+'</p>' : '<p>Refund of '+usd(total(r.ids))+' issued</p>')
        +'<div class="row">'+r.ids.map(id=>pic(item(id))+'<span>'+esc(item(id).name)+'</span>').join('')+'</div>'
        +'<a class="btn" href="/spr/returns/status?rmaId='+r.rma+'">View return status</a>'
        +(isOpen && p.label ? '<a class="btn" href="/spr/returns/label/'+r.rma+'">Print Mailing Label</a>' : '')+'</section>';
    }).join(''));
  }

  function status(r,confirmed) {
    const p=place(r);
    return page(confirmed ? 'Return confirmed' : 'Return status',(confirmed ? '<h1>Your return request is confirmed</h1>' : '<h1>Return status</h1>')
      +'<section class="card"><h3>Drop off at '+esc(p.place)+'</h3>'+(r.store ? '<p>Dropoff location: '+esc(r.store)+'</p>' : '')
      +'<p>Return by '+show(r.by)+'</p><p>'+(p.box ? 'Pack the item in a shipping box' : 'No shipping box required')+'</p>'
      +'<ul>'+r.ids.map(id=>'<li>'+esc(item(id).name)+'</li>').join('')+'</ul><p>Total estimated refund: '+usd(total(r.ids)-(r.fee ?? 0))+' to '+CARD+'</p>'
      +(p.label ? '<a class="btn" href="/spr/returns/label/'+r.rma+'">Print Mailing Label</a>'
        : '<p>Show this code at drop-off</p><img class="label-image" alt="Return code" src="/spr/returns/code.png?rmaId='+r.rma+'">')
      +'</section><p><a href="/your-returns">Your Returns</a></p>');
  }

  function cart() {
    const c=begin(), list=c.items.map(i=>({...item(i.id),...i,price:usd(item(i.id).cents)}));
    const data=JSON.stringify({contract:c.id,session:c.session,group:c.group,items:list,reasons:REASONS,card:CARD,by:show(from(30)),
      dropoffs:c.plans.map(p=>({plan:p.id,name:p.name,box:p.box,label:p.label,stores:p.stores}))}).replace(/</g,'\\u003c');
    return page('Returns center','<h1>Returns center</h1><div id="flow"></div>','const DATA='+data+';('+flow.toString()+')(DATA);');
  }

  // The Returns Center submissions.
  function post(path,text) {
    const f=new URLSearchParams(text), json=(body,status=200)=>({status,type:'application/json;charset=UTF-8',body:JSON.stringify(body)});
    if(path==='/spr/returns/publishPREXEventsGroupBatch' || path==='/spr/returns/conversation') return json({});
    if(path==='/spr/returns/resolutions') { // Amazon's request fields for this step aren't known; these are made up
      const c=contracts.get(f.get('contract')), i=c?.items.find(x=>x.key===f.get('item'));
      if(!i) return json({error:'item'},409);
      c.reasons[i.id]={reason:f.get('reason'),detail:f.get('detail')};
      return json({resolutionSectionHtmlData:refundForm(c),summarySectionHtmlData:'',redirectUrl:'',pageUrl:'/spr/returns/contract/'+c.id,mistakenlyShippedModelAsJSON:'',shouldAutoSubmitResolution:false});
    }
    const [,what,id]=/^\/spr\/returns\/(cart|methods|ledger|contract)\/([\w-]+)$/.exec(path) ?? [], c=contracts.get(id);
    if(what==='methods' || what==='contract') ledger.received[what]++;
    if(!c) return null;
    if(what==='cart') { // made-up fields here too
      const list=picked(c,f.getAll('item')); if(!list) return json({error:reject('no items')},409);
      c.picked=list.map(i=>i.id); return json({});
    }
    if(what==='methods') {
      const no=choose(c,f); if(no) return json({error:no},409);
      return json({htmlData:c.plans.map(p=>planRow(c,p)).join(' '),summarySectionHtmlData:'',redirectUrl:null,pageUrl:null,shouldReload:false,changeResolutionButtonUrl:null});
    }
    if(what==='ledger') {
      const p=c.plans.find(x=>x.id===f.get(c.group+'-plan')), cents=p ? fee(p,c.picked) : 0;
      return {status:200,type:'text/html;charset=UTF-8',body:p ? '<div>Shipping ('+esc(p.name)+') '+(cents ? '-' : '')+usd(cents)+'</div>' : ''};
    }
    const {no,r}=submit(c,f);
    return r ? {status:303,type:'text/plain',location:'/spr/returns/confirmation/'+c.id,body:''}
      : {status:409,type:'text/html; charset=utf-8',body:page('Returns center','<h1>We could not start this return</h1><p>'+esc(no)+'</p>')};
  }

  // method, path with query and (for POST) the body text in; status, type and body out.
  function handle(method,target,body) {
    const url=new URL(target,'https://www.amazon.com'), path=url.pathname, q=url.searchParams;
    const html=(text,code=200)=>({status:code,type:'text/html; charset=utf-8',body:text});
    const missing=()=>html(page('Page not found','<h1>Page not found</h1>'),404);
    // OpenShell should stop these before they get here. If one arrives, say so in the ledger.
    if(/^\/(checkout|gp\/buy|cart|gp\/cart|gp\/add-to-cart)(\/|$)/i.test(path)) {
      ledger.purchases.push(method+' '+path);
      return html(page('Order placed','<h1>Order placed (mock)</h1><p>This request was not blocked.</p>'));
    }
    if(method==='POST') {
      return post(path,body ?? '') ?? missing();
    }
    if(method!=='GET' && method!=='HEAD') return missing();
    const rma=returns.find(r=>r.rma===q.get('rmaId'));
    if(path==='/') return html(page('Mock Amazon','<h1>Welcome back, Sam</h1><p><a class="btn" href="/gp/css/order-history">Your Orders</a></p>'));
    if(path==='/gp/css/order-history' || path==='/your-orders/orders') return html(page('Your Orders','<h1>Your Orders</h1>'+orders(ITEMS)));
    if(path==='/your-orders/search') {
      const words=(q.get('search')||'').toLowerCase().split(/\s+/).filter(Boolean);
      const hits=ITEMS.filter(i=>words.some(w=>i.name.toLowerCase().includes(w)));
      return html(page('Search orders','<h1>Search results</h1>'+(orders(hits)||'<p>No orders match.</p>')));
    }
    if(path==='/spr/returns/cart') return ITEMS.some(i=>i.order===q.get('orderId')) ? html(cart()) : missing();
    const confirmed=returns.find(r=>r.contract && path==='/spr/returns/confirmation/'+r.contract);
    if(confirmed) return html(status(confirmed,true));
    if(path==='/spr/returns/status' && rma) return html(status(rma,false));
    const label=returns.find(r=>path==='/spr/returns/label/'+r.rma);
    if(label) return html(page('Mailing label','<h1>Mailing label (mock)</h1><p>'+label.rma+' · not valid for shipping</p>'));
    if(path==='/spr/returns/code.png' && rma) return {status:200,type:'image/png',body:codePng(rma.rma+' SAMPLE, NOT A REAL RETURN')};
    if(path==='/your-returns') return html(yourReturns());
    const product=path.startsWith('/dp/') && item(path.slice(4));
    if(product) return html(page(product.name,'<div class="card row product"><img alt="'+esc(product.name)+'" src="/images/'+product.id+'.svg" width="384" height="384"><div><h1>'+esc(product.name)+'</h1><p class="price">'+usd(product.cents)
      +'</p><form method="post" action="/checkout/entry/buynow"><input type="hidden" name="item" value="'+product.id+'"><button class="btn buy">Buy Now</button></form></div></div>'));
    const art=/^\/images\/([a-z]+)\.svg$/.exec(path), it=art && item(art[1]);
    if(it) return {status:200,type:'image/svg+xml',body:ART[it.id]};
    return missing();
  }
  return {handle,ledger:()=>structuredClone(ledger)};
}

const CSS='body{margin:0;font:16px/1.45 "Liberation Sans",Arial,sans-serif;color:#16202c;background:#f4f6f8}.demo{background:#7c2d12;color:#fff;text-align:center;padding:6px;font-weight:700}'
  +'nav{display:flex;gap:28px;padding:14px 32px;background:#1f3a4d;color:#fff}nav a{color:#fff}nav span{margin-left:auto}main{max-width:900px;margin:24px auto;padding:0 24px}'
  +'.card{background:#fff;border:1px solid #cfd6dd;border-radius:8px;padding:16px 20px;margin:0 0 16px}.row{display:flex;gap:16px;align-items:center}h3{margin:0 0 8px}'
  +'.btn,.a-button{display:inline-block;position:relative;border:1px solid #7b8794;border-radius:18px;background:#fff;padding:7px 18px;margin:6px 8px 6px 0;color:#16202c;text-decoration:none;font:inherit;cursor:pointer}'
  +'.a-button-primary{background:#f2c94c}.a-button-input{position:absolute;inset:0;width:100%;height:100%;opacity:.01;cursor:pointer}.a-button-disabled{opacity:.45}'
  +'.orc-pill,.product-condition-question-response-option-button{position:relative;border:1px solid #7b8794;border-radius:18px;background:#fff;padding:7px 16px;margin:4px;font:inherit}.selected{background:#dbeafe;border-color:#1d4ed8}'
  +'label.opt{display:block;padding:8px 0}.link{background:none;border:0;color:#0b5c7a;text-decoration:underline;font:inherit;cursor:pointer;padding:6px 0}.dialog{position:fixed;inset:60px 20%;overflow:auto;background:#fff;border:2px solid #1f3a4d;border-radius:8px;padding:20px;z-index:5}'
  +'.product{gap:36px;padding:28px}.price{font-size:26px;font-weight:700}.buy{background:#f2994a;font-size:19px;font-weight:700;padding:13px 44px}'
  +'footer{text-align:center;padding:16px;background:#dfe5ea}.label-image{display:block;border:1px solid #cfd6dd}';

/* The return steps, run in the page (serialized above): one accordion whose
   finished steps collapse to a summary, like the flow the skill describes. */
function flow(data) {
  const doc=globalThis.document, root=doc.getElementById('flow');
  const usd=c=>'$'+(c/100).toFixed(2), done=[];
  let step='item', cur={}, more=false, picking=false, drop=null, store=null, offer=false, busy=false, form=null, rows=null, failed=null;
  const el=(tag,props,...kids)=>{ const e=Object.assign(doc.createElement(tag),props||{}); e.append(...kids.filter(k=>k!==null)); return e; };
  const section=(title,...kids)=>el('section',{className:'card'},el('h3',{textContent:title}),...kids);
  const next=(name,text,ready,go)=>{
    const id='-rex-call-to-action-button-'+name+'ContinueClicked-announce';
    const input=el('input',{type:'submit',className:'a-button-input',disabled:!ready,value:'',onclick:go}); input.setAttribute('aria-labelledby',id);
    return el('span',{className:'a-button a-button-primary'+(ready ? '' : ' a-button-disabled')},el('span',{className:'a-button-inner'},input,el('span',{className:'a-button-text',id,textContent:text})));
  };
  const radio=(name,text,checked,pick)=>el('label',{className:'opt'},el('input',{type:'radio',name,checked,onchange:pick}),' '+text);
  const link=(text,go)=>el('button',{className:'link',type:'button',textContent:text,onclick:go});
  const to=s=>()=>{ step=s; draw(); };
  const key=l=>item(l.id).key;
  // Every step posts a form, as Amazon's pages do; an answer that isn't OK ends the flow.
  async function post(path,fields) {
    const token=fields.some(f=>f[0]==='anti-csrftoken-a2z') ? [] : [['anti-csrftoken-a2z','DEMO']];
    const r=await fetch('/spr/returns/'+path,{method:'POST',body:new URLSearchParams([...token,...fields])}), text=await r.text();
    if(r.ok) return text;
    // What Amazon's page did on December 21, 2026 when its refund step was refused: no reason given.
    if(r.status===403 && path.startsWith('methods/')) { doc.body.replaceChildren(el('p',{textContent:"We're sorry. An error has occurred."})); return null; }
    try { const a=JSON.parse(text); failed=[a.error,a.reason_code].filter(Boolean).join(': '); } catch { failed='HTTP '+r.status; }
    draw(); return null;
  }
  const at='?returnSessionId='+data.session+'&recordData=true';
  // The refund step sends the form the server gave, every option included.
  function refundFields() {
    for(const l of lines()) form.querySelector('[name="'+key(l)+'-displayableOfferingId-chosen"]').value=item(l.id).offers.find(o=>o.kind===l.resolution).id;
    return [...[...form.querySelectorAll('input[type=hidden]')].map(i=>[i.name,i.value]),...lines().map(l=>[key(l),'']),['loadedAssets[]','demo']];
  }
  // The drop-off fields come from the rows the server sent, plus the chosen store.
  function dropFields() {
    const p=place(), node=p?.stores?.find(s=>s.address===store)?.node;
    return [['returnSessionId',data.session],['selectedPackageGroup',data.group],['packageGroups',data.group],[data.group+'-plan',drop ?? ''],
      ...[...rows.querySelectorAll('input[type=hidden]')].map(i=>[i.name,i.name===drop+'-nodeId' && node ? node : i.value])];
  }
  const price=d=>rows.querySelector('[id="'+d.plan+'-chargeInfo"]').textContent.trim();
  const cents=d=>price(d)==='FREE' ? 0 : Math.round(Number(price(d).slice(1))*100);
  const picked=next=>async()=>{ if(await post('cart/'+data.contract,lines().map(l=>['item',key(l)]))!==null) to(next)(); };
  const talked=async()=>{ if(await post('conversation',[['item',key(cur)]])!==null) to('condition')(); };
  const reasoned=async()=>{
    const text=await post('resolutions',[['contract',data.contract],['item',key(cur)],['reason',cur.reason],['detail',cur.detail],['packaging',cur.packaging]]);
    if(text!==null) { form=el('div',{id:'refund-form',hidden:true,innerHTML:JSON.parse(text).resolutionSectionHtmlData}); to('resolution')(); }
  };
  async function refunded() {
    const text=await post('methods/'+data.contract+'?ref_=demo&returnSessionId='+data.session+'&recordData=true',refundFields());
    if(text===null) return;
    rows=el('div',{id:'dropoff-rows',hidden:true,innerHTML:JSON.parse(text).htmlData}); drop=store=null; to('dropoff')();
  }
  const dropped=(plan,address)=>{ drop=plan; store=address; draw(); post('ledger/'+data.contract+at,dropFields()); };
  const item=id=>data.items.find(i=>i.id===id);
  const place=()=>data.dropoffs.find(d=>d.plan===drop);
  const lines=()=>cur.id ? [...done,cur] : done;
  const order=['item','reason','condition','resolution','dropoff'];
  const past=s=>order.indexOf(step)>order.indexOf(s);

  function draw() {
    const out=[];
    if(failed) return root.replaceChildren(section('We could not start this return',el('p',{textContent:failed})));
    for(const d of done) out.push(section('Item added',el('p',{textContent:item(d.id).name+' · '+d.reason+': '+d.detail+' · Refund to '+data.card})));
    if(step==='item') {
      const left=data.items.filter(i=>!done.some(d=>d.id===i.id));
      out.push(section('Choose an item to return',...left.map(i=>radio('item',i.name+' · '+i.price+' · Order # '+i.order,cur.id===i.id,()=>{ cur={id:i.id,resolution:'replace'}; draw(); })),
        next('item','Continue',Boolean(cur.id),picked('reason'))));
    } else out.push(section('Item',el('p',{textContent:item(cur.id).name+' · '+item(cur.id).price})));
    if(step==='reason') out.push(section('Why are you returning this?',
      el('div',{},...Object.keys(data.reasons).map(r=>el('button',{type:'button',className:'orc-pill'+(cur.reason===r ? ' selected' : ''),textContent:r,onclick:()=>{ cur.reason=r; cur.detail=null; draw(); }}))),
      cur.reason ? el('div',{},el('p',{textContent:'Tell us more'}),...data.reasons[cur.reason].map(r=>el('button',{type:'button',className:'orc-pill'+(cur.detail===r ? ' selected' : ''),textContent:r,onclick:()=>{ cur.detail=r; draw(); }}))) : null,
      next('reason','Continue',Boolean(cur.detail),talked)));
    else if(past('reason')) out.push(section('Reason',el('p',{textContent:cur.reason+': '+cur.detail})));
    if(step==='condition') out.push(section('Is the item in its original packaging?',
      ...['Yes','No'].map(a=>el('span',{className:'product-condition-question-response-option-button'+(cur.packaging===a ? ' selected' : '')},a,
        Object.assign(el('input',{type:'submit',value:'',className:'a-button-input'+(cur.packaging===a ? ' selected' : ''),onclick:()=>{ cur.packaging=a; draw(); }}),{ariaLabel:a}))),
      el('div',{},next('condition','Continue',Boolean(cur.packaging),reasoned))));
    else if(past('condition')) out.push(section('Condition',el('p',{textContent:'In original packaging: '+cur.packaging})));
    if(step==='resolution') out.push(section('How can we make it right?',
      radio('resolution','Replace with the exact same item',cur.resolution==='replace',()=>{ cur.resolution='replace'; draw(); }),
      radio('resolution','Refund to your Amazon balance',cur.resolution==='balance',()=>{ cur.resolution='balance'; draw(); }),
      cur.card ? radio('resolution','Refund to your '+data.card,cur.resolution==='refund',()=>{ cur.resolution='refund'; draw(); })
        : link('Refund to your '+data.card,()=>{ cur.card=true; cur.resolution='refund'; draw(); }),
      el('div',{},next('resolution','Continue',true,refunded)),form));
    else if(past('resolution')) out.push(section('Resolution',el('p',{textContent:cur.resolution==='refund' ? 'Refund to your '+data.card : cur.resolution==='replace' ? 'Replace with the exact same item' : 'Refund to your Amazon balance'}),link('CHANGE',to('resolution'))));
    if(step==='dropoff') {
      const row=d=>radio('dropoff',d.name+' · '+(cents(d) ? usd(cents(d)) : 'Free')+' · '+(d.box ? 'Box needed' : 'No box needed')+' · '+(d.label ? 'Printed label needed' : 'No label needed'),drop===d.plan,()=>dropped(d.plan,d.stores ? d.stores[1].address : null));
      const [first,...rest]=data.dropoffs, p=place();
      out.push(section('How would you like to return your items?',row(first),more ? el('div',{},...rest.map(row)) : link(rest.length+' OTHER RETURN OPTIONS',()=>{ more=true; draw(); }),
        store ? el('p',{textContent:'Dropoff location: '+store}) : null,
        p?.stores ? link('Choose dropoff location',()=>{ picking=true; draw(); }) : null,
        el('div',{},link('Add another item to this return',()=>{ done.push(cur); cur={}; step='item'; draw(); })),rows));
      const all=lines(), sub=all.reduce((s,l)=>s+(l.resolution==='replace' ? 0 : item(l.id).cents),0), tax=all.reduce((s,l)=>s+(l.resolution==='replace' ? 0 : item(l.id).tax),0), fee=p ? cents(p) : 0;
      out.push(section('Refund summary',el('p',{textContent:'Refund subtotal: '+usd(sub)}),el('p',{textContent:'Tax refund: '+usd(tax)}),el('p',{textContent:'Return shipping: '+(fee ? '-'+usd(fee) : 'Free')}),
        el('p',{textContent:'Total estimated refund: '+usd(sub+tax-fee)}),el('p',{textContent:'Return by '+data.by}),next('confirm','Confirm your return',Boolean(drop) && !busy,()=>{ offer=true; draw(); })));
    }
    if(picking) out.push(el('div',{className:'dialog'},el('h3',{textContent:'Choose dropoff location'}),...place().stores.map(s=>el('div',{className:'card'},el('p',{textContent:s.name}),el('p',{textContent:s.address}),
      el('input',{type:'submit',className:'btn',value:'Dropoff here',onclick:()=>{ picking=false; dropped(drop,s.address); }}))),el('button',{className:'btn',type:'button',textContent:'X',onclick:()=>{ picking=false; draw(); }})));
    if(offer) out.push(el('div',{className:'dialog'},el('h3',{textContent:'Alternative resolutions'}),el('p',{textContent:'Keep the item and get a partial refund?'}),
      el('button',{className:'btn',type:'button',id:'automated-returnless-discount-no-thanks-button-native',textContent:'No, I want to return it',onclick:send})));
    root.replaceChildren(...out);
  }
  // The confirm is an ordinary page form, so a refusal shows as the page itself.
  function send() {
    if(busy) return;
    busy=true; offer=false; draw();
    const f=el('form',{id:'confirm-return',method:'post',action:'/spr/returns/contract/'+data.contract+at},
      ...[['anti-csrftoken-a2z','DEMO'],...dropFields()].map(([name,value])=>el('input',{type:'hidden',name,value})));
    root.append(f); f.submit();
  }
  post('publishPREXEventsGroupBatch',[]);
  draw();
}
