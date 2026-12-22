// No transactions. Compare only complete observed terms. A missing capability
// or a bad row cannot promote a different offer for that item.
const safeText=x=>typeof x==='string' && x.trim()===x && /^[\p{L}\p{N} .,'&()#-]{1,60}$/u.test(x);
const cents=x=>Number.isSafeInteger(x) && x>0 && x<=100000000;
const validDate=s=>typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s+'T');

// fallbackToAnyFree defaults off here so a bare call keeps the strict
// allowlist; the tool always passes the owner's saved value.
export function plan(items,config={},now=Date.now()) {
  const {locations=[],fallbackToAnyFree=false,printer=false,preferBoxless=true}=/** @type {any} */(config);
  if (!Array.isArray(locations) || locations.length>8 || !locations.every(safeText) ||
      new Set(locations).size!==locations.length || typeof fallbackToAnyFree!=='boolean' || typeof printer!=='boolean' ||
      typeof preferBoxless!=='boolean' || !Array.isArray(items) || items.length>10) throw Error('Invalid selection');
  const today=new Date(now).toISOString().slice(0,10);
  const held=[], available=[];
  let expectedCents=0;
  for(const [i,item] of items.entries()) {
    const hold=reason=>held.push({position:i+1,reason});
    if(!safeText(item?.label) || !cents(item.fullCents) || !Array.isArray(item.offers) ||
       item.offers.length>8) { hold('check item and full amount'); continue; }
    if(items.filter(other=>typeof other?.label==='string' && other.label.toLowerCase()===item.label.toLowerCase()).length!==1) {
      hold('clarify duplicate'); continue;
    }
    const options=item.offers.filter(o=>safeText(o?.location) && (!locations.length || fallbackToAnyFree || locations.includes(o.location))
      && o.feeCents===0 && o.refund==='original' && o.refundCents===item.fullCents
      && typeof o.boxless==='boolean' && typeof o.printer==='boolean' && (printer || !o.printer)
      && validDate(o.deadline) && o.deadline>=today);
    if(!options.length) { hold('no verified full free option'); continue; }
    available.push({label:item.label,options});
    expectedCents+=item.fullCents;
  }
  // Bounded set cover via bit masks over at most 10 selected items. Cost
  // order: fewest stops, then saved locations before unsaved fallbacks, fewest
  // boxes (if preferred), saved location order. An item ranks at most 1,100,
  // so one stop (100,000) outweighs any sum over 10 items: stop count always wins.
  const STOP=100000, UNSAVED=1000;
  const rank=o=>{
    const at=locations.indexOf(o.location);
    return (at<0 ? (locations.length ? UNSAVED : 0) : at)+(preferBoxless && !o.boxless ? 100 : 0);
  };
  const choices=available.map(({options})=>options.slice().sort((a,b)=>rank(a)-rank(b)));
  const stops=new Set(choices.flat().map(o=>o.location));
  const routes=new Map([[0,{cost:0,selected:[]}]]);
  for(const stop of stops) {
    const offers=choices.map(row=>row.find(o=>o.location===stop));
    const mask=offers.reduce((bits,o,i)=>o ? bits|(1<<i) : bits,0);
    for(const [bits,path] of [...routes]) {
      // Assign any still-free subset here. A further stop may offer a better
      // match for an item that can be dropped off at either.
      const free=mask & ~bits;
      for(let set=free;set;set=(set-1)&free) {
        const cost=path.cost+STOP+offers.reduce((sum,o,i)=>set&(1<<i) ? sum+rank(o) : sum,0);
        const prior=routes.get(bits|set);
        if(!prior || prior.cost>cost) routes.set(bits|set,{cost,
          selected:offers.map((o,i)=>set&(1<<i) ? o : path.selected[i])});
      }
    }
  }
  const targets=routes.get((1<<available.length)-1).selected;
  const packing=available.map(({label},i)=>{
    const {location,deadline,boxless,printer,refundCents}=targets[i];
    const fallback=locations.length>0 && !locations.includes(location);
    return {label,location,fallback,deadline,boxless,printer,expectedCents:refundCents};
  }).sort((a,b)=>a.deadline.localeCompare(b.deadline));
  return {submitted:false,preferencesSaved:config.preferencesSaved===true,preferences:{locations,fallbackToAnyFree,printer,preferBoxless,feeCents:0,refund:'original'},
    packing,held,expectedCents};
}
