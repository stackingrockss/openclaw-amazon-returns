// What may leave the returns browser. Pure functions: fields in, a reason code out.
// Amazon's field names were read from real returns on December 21, 2026. Anything
// missing, repeated or unfamiliar is refused. The host's limits also know 'ask': off
// until the owner allows it in chat, as is a drop-off type they don't list (rules.mjs).
// The checks below see allow or never.
const NAMES=['card','balance','replacement','paid_dropoff'];
export const LIMIT=/^(?:card|balance|replacement|paid_dropoff|dropoff:[A-Za-z][A-Za-z0-9_]{0,63})$/;
export const validLimits=limits=>NAMES.every(n=>n in limits) &&
  Object.entries(limits).every(([name,value])=>LIMIT.test(name) && ['allow','ask','never'].includes(value));

const KNOWN=/^\/spr\/returns\/(?:(methods|contract|ledger|cart)\/[A-Za-z0-9][A-Za-z0-9._~-]*|(resolutions|conversation|publishPREXEventsGroupBatch|lean-returns-guard))$/;
// Which Returns Center step a request is: 'unknown' is refused, null is not ours to check.
export function step(method,path) {
  let plain=path; try { plain=decodeURIComponent(path); } catch { /* compared as sent */ }
  // Reading a page can't carry a choice past the check on these two addresses.
  if(method==='GET' || method==='HEAD') return /spr[^a-z0-9]+returns[^a-z0-9]+(methods|contract)(?![a-z0-9])/i.test(plain) ? 'unknown' : null;
  const m=KNOWN.exec(path);
  return m ? m[1] ?? m[2] : /spr[^a-z0-9]+returns/i.test(plain) ? 'unknown' : null;
}

// Strict decoding of a form or an address query: name -> every value sent, or null.
export function form(text) {
  if(!/^[\x21-\x7e]+$/.test(text) || text.includes(';')) return null;
  const fields=new Map();
  try {
    for(const pair of text.split('&')) {
      const at=pair.includes('=') ? pair.indexOf('=') : pair.length;
      if(!at) return null;
      const [name,value]=[pair.slice(0,at),pair.slice(at+1)].map(s=>decodeURIComponent(s.replaceAll('+',' ')));
      if(fields.has(name)) fields.get(name).push(value); else fields.set(name,[value]);
    }
  } catch { return null; }
  return fields;
}
const one=(fields,name)=>{ const v=fields.get(name); return v?.length===1 && v[0] ? v[0] : null; };
// Both checked submissions name the return's session in their address, with nothing
// there that could repeat a form field. Returns the session, or null.
export function sessionOf(query) {
  const names=form(query ?? '');
  return names && [...names].every(([n,v])=>v.length===1 && ['ref_','returnSessionId','recordData'].includes(n)) ? one(names,'returnSessionId') : null;
}

const NO={card:'card_refund_not_allowed',balance:'amazon_balance_not_allowed',replacement:'replacement_not_allowed'};
const forbidden=(kinds,limits)=>{ const kind=kinds.find(k=>limits[k]!=='allow'); return kind ? NO[kind] : null; };
// What an offer is, from the labels Amazon itself put on it.
export function kindOf(offering,type,to) {
  if(type==='Exchange') return offering==='Replacement' && to===undefined ? 'replacement' : 'unknown';
  const kind=type==='Refund' && new Map([['OriginalPurchaser','card'],['ElectronicGiftCertificate','balance']]).get(to);
  return !kind ? 'unknown' : offering==='StandardRefund' ? kind : 'new_name';
}

// Refund step: returns {no} or {kinds}, what each item asks for. The labels a request
// carries prove nothing, so every field must be one Amazon put in this return's form:
// offered.has(name,value), offered.items, and offered.offer(item,offer) -> {kind,parts}.
const PAGE=['anti-csrftoken-a2z','loadedAssets[]']; // added by the page; name no item or offer
const CHOSEN='-displayableOfferingId-chosen';
export function checkRefund(fields,limits,offered) {
  if(!offered) return {no:'refund_options_not_seen'};
  const items=fields.get('item') ?? [], kinds=[];
  // An item left out would keep Amazon's preselected replacement.
  if(new Set(items).size!==items.length || items.length!==offered.items) return {no:'unclear_refund_choice'};
  if(!items.every(i=>offered.has('item',i))) return {no:'refund_form_changed'};
  for(const [name,values] of fields) {
    if(name==='item' || PAGE.includes(name)) continue;
    if(values.length!==1) return {no:'unclear_refund_choice'};
    if(!items.some(i=>name===i+CHOSEN) && !offered.has(name,values[0])) return {no:'refund_form_changed'};
  }
  for(const item of items) {
    const chosen=one(fields,item+CHOSEN), offer=chosen && offered.offer(item,chosen);
    if(!chosen) return {no:'unclear_refund_choice'};
    if(!offer) return {no:'refund_form_changed'};
    if(!offer.parts.every(p=>fields.has(item+'-'+chosen+'-'+p))) return {no:'unclear_refund_choice'};
    if(offer.kind==='new_name') return {no:'refund_name_not_recognized'};
    if(offer.kind==='unknown') return {no:'unknown_refund_type'};
    kinds.push(offer.kind);
  }
  const no=forbidden(kinds,limits);
  return no ? {no} : {kinds};
}

// Final confirm. The request doesn't repeat the refund choice or any price, so both
// come from `seen`: the choice this service last allowed for the same return, and
// free(plan,type,option,group) -> true, false or undefined from Amazon's answer to it.
// All four must be the ones Amazon listed together, or there is no price.
export const PLAN=['type','packagePlanOptions','planGroupOptionName'];
export function checkConfirm(fields,limits,seen,session) {
  if(one(fields,'returnSessionId')!==session) return 'unclear_return_session';
  if(!seen?.kinds) return 'refund_choice_not_checked';
  if(fields.has('item') || [...fields.keys()].some(k=>k.endsWith('-chosen'))) return 'unclear_refund_choice';
  const no=forbidden(seen.kinds,limits);
  if(no) return no;
  // Every package has one drop-off, and no drop-off is for an unlisted package.
  const groups=fields.get('packageGroups') ?? [];
  if(!groups.length || new Set(groups).size!==groups.length || [...fields.keys()].filter(k=>k.endsWith('-plan')).length!==groups.length) return 'unclear_dropoff_choice';
  for(const group of groups) {
    const plan=one(fields,group+'-plan'), about=PLAN.map(p=>one(fields,plan+'-'+p));
    if(!plan || about.includes(null)) return 'unclear_dropoff_choice';
    if(limits['dropoff:'+about[0]]!=='allow') return 'dropoff_type_not_allowed';
    const free=seen.free(plan,...about);
    if(free===undefined) return 'dropoff_price_unknown';
    if(!free && limits.paid_dropoff!=='allow') return 'paid_dropoff_not_allowed';
  }
  return null;
}
