import { createHash,randomUUID } from 'node:crypto';
import { closeSync,constants,fstatSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Owner preferences for one agent. Stores only return choices: no account
// identifiers, order history, transcripts or credentials.
// Only a no-fault reason can be a default. Size, Not as Expected and every
// fault claim come from the owner's own words for that return.
export const REASONS=['Changed Mind'];
export const DETAILS=['My needs changed','Found a better price','Found other item','This is a gift'];
export const DEFAULTS=Object.freeze({
  reason:{primary:'Changed Mind',detail:'My needs changed'},
  originalPackaging:true,
  dropoffs:[],
  fallbackToAnyFree:true,
  printer:false,
  preferBoxless:true,
  combine:true,
});
const KEYS=Object.keys(DEFAULTS);
const label=/^[\p{L}\p{N} .,'&()#-]{1,60}$/u;
const address=/^[\p{L}\p{N} .,'&()#/:+-]{1,140}$/u;
const text=(x,pattern)=>typeof x==='string' && x.trim()===x && pattern.test(x);
const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));

// Files saved by 0.5.0 have every current key except fallbackToAnyFree; they
// get its default. Anything else still has to match the schema exactly.
function upgrade(value) {
  const legacy=KEYS.filter(k=>k!=='fallbackToAnyFree');
  return exact(value,legacy) ? {...value,fallbackToAnyFree:DEFAULTS.fallbackToAnyFree} : value;
}

// Throws on anything outside the schema.
export function validate(value) {
  if(!exact(value,KEYS)) throw Error('preferences');
  const {reason,originalPackaging,dropoffs,fallbackToAnyFree,printer,preferBoxless,combine}=value;
  if(!exact(reason,['primary','detail']) || !REASONS.includes(reason.primary) ||
     !(reason.detail===null || DETAILS.includes(reason.detail))) throw Error('reason');
  if(![originalPackaging,fallbackToAnyFree,printer,preferBoxless,combine].every(x=>typeof x==='boolean')) throw Error('flags');
  if(!Array.isArray(dropoffs) || dropoffs.length>6 ||
     !dropoffs.every(d=>exact(d,['option','store']) && text(d.option,label) && (d.store===null || text(d.store,address))) ||
     new Set(dropoffs.map(d=>d.option.toLowerCase())).size!==dropoffs.length) throw Error('dropoffs');
  return {reason:{...reason},originalPackaging,dropoffs:dropoffs.map(d=>({...d})),fallbackToAnyFree,printer,preferBoxless,combine};
}

export function store(api) {
  const path=agentId=>{
    if(typeof agentId!=='string' || !agentId) throw Error('agent');
    const id=createHash('sha256').update(agentId).digest('hex');
    return join(api.runtime.state.resolveStateDir(),'lean-returns-prefs-'+id+'.json');
  };
  function read(agentId) {
    let fd;
    try { fd=openSync(path(agentId),constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW); }
    catch(e) { if(e.code==='ENOENT') return {saved:false,preferences:validate(structuredClone(DEFAULTS))}; throw e; }
    try {
      const stat=fstatSync(fd);
      if(!stat.isFile() || stat.size>8192 || (stat.mode&0o077) || stat.uid!==process.getuid()) throw Error('private');
      return {saved:true,preferences:validate(upgrade(JSON.parse(readFileSync(fd,'utf8'))))};
    } finally { closeSync(fd); }
  }
  // assertCurrent runs immediately before the effect, so a stale or
  // superseded tool call can't change settings.
  function write(agentId,value,assertCurrent=()=>{}) {
    const clean=validate(value), target=path(agentId), tmp=target+'.'+randomUUID();
    writeFileSync(tmp,JSON.stringify(clean),{flag:'wx',mode:0o600,flush:true});
    try { assertCurrent(); renameSync(tmp,target); } catch(e) { unlinkSync(tmp); throw e; }
    return clean;
  }
  function reset(agentId,assertCurrent=()=>{}) {
    assertCurrent();
    try { unlinkSync(path(agentId)); } catch(e) { if(e.code!=='ENOENT') throw e; }
  }
  return {read,write,reset};
}

// Planner view: the ordered drop-off options rank first. With fallbackToAnyFree
// off they are also the only options allowed.
export const planConfig=p=>({locations:p.dropoffs.map(d=>d.option),fallbackToAnyFree:p.fallbackToAnyFree,
  printer:p.printer,preferBoxless:p.preferBoxless});
