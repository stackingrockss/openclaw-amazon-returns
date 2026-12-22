// Reads what Amazon offered from its own answers. Anything that looks different is
// left out, and what is left out is refused later.
import { parseFragment } from 'parse5';
import { kindOf,PLAN } from './rule.mjs';

const attr=(node,name)=>node.attrs?.find(a=>a.name===name)?.value ?? '';
const find=(root,test)=>{
  const out=[], todo=[root];
  while(todo.length) { const n=todo.pop(); if(test(n)) out.push(n); for(const c of (n.childNodes ?? []).toReversed()) todo.push(c); }
  return out;
};
const text=node=>find(node,n=>n.nodeName==='#text').map(n=>n.value).join(' ').replace(/\s+/g,' ').trim();
const html=(answer,key)=>{ try { const h=JSON.parse(answer)?.[key]; return typeof h==='string' ? parseFragment(h) : null; } catch { return null; } };
const inputs=node=>find(node,n=>n.nodeName==='input' && attr(n,'name')!=='').map(n=>[attr(n,'name'),attr(n,'value')]);

// The refund options (answer to /spr/returns/resolutions): the form the page will send,
// with the return and session it belongs to. Null unless there is exactly one.
export function readOffers(answer) {
  const page=html(answer,'resolutionSectionHtmlData'), found=[];
  for(const form of page ? find(page,n=>n.nodeName==='form') : []) {
    let url; try { url=new URL(attr(form,'action'),'https://www.amazon.com'); } catch { continue; }
    const path=/^\/spr\/returns\/methods\/[^/]+$/.test(url.pathname) && url.origin==='https://www.amazon.com' && url.pathname;
    if(path) found.push({path,query:url.search.slice(1),fields:inputs(form)});
  }
  if(found.length!==1) return null;
  const [{path,query,fields}]=found, items=fields.filter(([n])=>n==='item').map(([,v])=>v), offers=[];
  const one=name=>{ const v=fields.filter(([n])=>n===name); return v.length===1 ? v[0][1] : v.length ? null : undefined; };
  for(const item of items) for(const [name] of fields) if(name.startsWith(item+'-') && name.endsWith('-offering-chosen')) {
    const offer=name.slice(item.length+1,-'-offering-chosen'.length), at=item+'-'+offer+'-';
    offers.push({item,offer,kind:kindOf(one(name),one(at+'resolution-type-chosen'),one(at+'paymentInstrumentType-chosen')),
      parts:fields.filter(([n])=>n.startsWith(at)).map(([n])=>n.slice(at.length))});
  }
  return {path,query,items,fields,offers};
}

// The drop-offs (answer to the refund step): one row per option, each with its hidden
// fields and a "<plan>-chargeInfo" box reading FREE or $N.NN.
const PRICE=/^(?:FREE|\$(\d{1,4}\.\d\d))$/;
export function readPrices(answer) {
  const page=html(answer,'htmlData'), prices=new Map();
  for(const row of page ? find(page,n=>attr(n,'class').split(/\s+/).includes('method-option-section')).slice(0,50) : []) {
    const fields=inputs(row), types=fields.filter(([n])=>n.endsWith('-type'));
    for(const [name] of types) {
      const plan=name.slice(0,-5), about=PLAN.map(p=>fields.filter(([n])=>n===plan+'-'+p)).map(v=>v.length===1 && v[0][1]);
      const boxes=find(row,n=>attr(n,'id')===plan+'-chargeInfo'), price=PRICE.exec(boxes.length===1 ? text(boxes[0]) : '');
      const clear=price && types.length===1 && about.every(Boolean) && !prices.has(plan) && find(row,n=>n.nodeName==='#text' && PRICE.test(n.value.trim())).length===1;
      prices.set(plan,clear ? {plan,about,free:!Number(price[1] ?? 0)} : null);
    }
  }
  return [...prices.values()].filter(Boolean);
}
