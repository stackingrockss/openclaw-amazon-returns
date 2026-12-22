import { createPrivateKey,createPublicKey,generateKeyPairSync,randomUUID,sign } from 'node:crypto';
import { closeSync,constants,fstatSync,linkSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The owner's chat rules. This file holds them with the key that signs them; the return
// checker holds the public half and enforces them. One set for the returns browser, so
// every agent that uses it has the same rules.
export const FILE='lean-returns-chat-rules.json';
const SIGNED_AS='lean-returns chat rules v1\n';

// What the agent can set: the limit it changes, its plain name, what it covers, how the
// approval card says it, and what allowing it risks. The agent does the language work; this
// only describes and checks. Amazon's names were read from real returns.
const TABLE=[
  ['dropoff:PackageLess_UPSDropOff','The UPS Store','Drop-off at a UPS Store, no box or label needed.','drop-off at The UPS Store',''],
  ['dropoff:Staples_AMZL_PackageFree_Dropoff','Staples','Drop-off at Staples, no box needed.','Staples drop-off',''],
  ['dropoff:RAC_PackageFree_Dropoff','Rent-A-Center','Drop-off with no box needed. Amazon only calls it RAC.','Rent-A-Center (RAC) drop-off',''],
  ['dropoff:Fedex_Packageless_Dropoff_AmazonUS','FedEx','Drop-off at FedEx, no box needed.','FedEx drop-off',''],
  ['dropoff:Dropoff','UPS drop-off in your own box','You box it and print a label. Free on some returns; when it costs money, paid_dropoff decides too.','UPS drop-off in your own box',''],
  ['dropoff:Pickup','UPS Pickup','UPS collects it from your home. Often costs money, and then paid_dropoff decides too.','UPS Pickup',''],
  ['paid_dropoff','Return options that cost money','Any drop-off or pickup Amazon shows with a price, whatever the price.','drop-offs and pickups that cost money','A return could cost you money.'],
  ['balance','Refund to Amazon balance','Store credit or gift card balance instead of your card.','refunds to Amazon balance','A refund could go to your Amazon balance instead of your card.'],
  ['replacement','Replacement','A replacement or exchange instead of a refund.','replacements','Amazon could send a replacement instead of a refund.'],
  ['card','Refund to your card','A refund to the original payment method.','refunds to your card',''],
].map(([setting,name,covers,card,risk])=>({setting,name,covers,card,risk}));
export const SETTINGS=TABLE.map(t=>t.setting);
const plain=s=>s.toLowerCase().replace(/^the /,'').trim();
// A setting by its exact name or plain name. A drop-off type Amazon added later has no entry
// here; it can still be set by Amazon's exact name, once the checker has seen it (fresh).
const NEW=/^dropoff:([A-Za-z][A-Za-z0-9_]{0,63})$/;
/** @returns {{setting:string,name:string,covers:string,card:string,risk:string,fresh?:boolean}|undefined} */
export function find(text) {
  const known=typeof text==='string' && TABLE.find(t=>t.setting===text || plain(t.name)===plain(text)), type=!known && typeof text==='string' && NEW.exec(text);
  return known || (type ? {setting:text,name:'Drop-off type '+type[1],covers:'New to this plugin. The name is Amazon\'s.',card:'a drop-off type that is new to this plugin',
    risk:'Amazon calls it '+type[1]+'.',fresh:true} : undefined);
}
export const menu=TABLE.map(t=>t.setting+' = '+t.name+' ('+t.covers+')').join('; ');

const MOST=27; // settings that fit in one answer
const asked=(rules,also)=>[...new Set([...SETTINGS,...Object.keys(rules),...(also ? [also] : [])])];
function check(value) {
  const {v,key,rules}=value ?? {};
  if(v!==1 || typeof key!=='string' || !rules || typeof rules!=='object' || Object.keys(value).length!==3 ||
     !Object.keys(rules).every(find) || !Object.values(rules).every(r=>r==='allow' || r==='never') || asked(rules).length>MOST) throw Error('chat rules');
  return {v,key,rules:{...rules}};
}

// Reads and writes the file. If it is lost, a new key is made, which the checker doesn't
// know: returns stay refused until the owner links it again, so lost rules are noticed.
export const keyPath=api=>join(api.runtime.state.resolveStateDir(),FILE);
export function book(api) {
  const path=()=>keyPath(api);
  const put=(value,place)=>{
    const tmp=path()+'.'+randomUUID();
    writeFileSync(tmp,JSON.stringify(check(value)),{flag:'wx',mode:0o600,flush:true});
    try { place(tmp); } catch(e) { unlinkSync(tmp); throw e; }
  };
  function read() {
    let fd;
    try { fd=openSync(path(),constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW); }
    catch(e) {
      if(e.code!=='ENOENT') throw e;
      const key=generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
      put({v:1,key,rules:{}},tmp=>{ try { linkSync(tmp,path()); } catch(x) { if(x.code!=='EEXIST') throw x; } unlinkSync(tmp); });
      return read();
    }
    try {
      const stat=fstatSync(fd);
      // A second name for the file would get around the check on its paths.
      if(!stat.isFile() || stat.nlink!==1 || stat.size>8192 || (stat.mode&0o077) || stat.uid!==process.getuid()) throw Error('private');
      return check(JSON.parse(readFileSync(fd,'utf8')));
    } finally { closeSync(fd); }
  }
  const privateKey=()=>createPrivateKey({key:Buffer.from(read().key,'base64'),format:'der',type:'pkcs8'});
  return {
    rules:()=>read().rules,
    save(rules,assertCurrent=()=>{}) { put({v:1,key:read().key,rules},tmp=>{ assertCurrent(); renameSync(tmp,path()); }); },
    publicKey:()=>createPublicKey(privateKey()).export({format:'der',type:'spki'}).subarray(-32).toString('base64url'),
    sign:text=>sign(null,Buffer.from(SIGNED_AS+text),privateKey()).toString('base64url'),
  };
}

// Talks to the checker over post(body) -> its answer code. Each signed message carries the
// one-time number from the checker's last answer. Resolves to {open,unanswered,now} (now:
// setting -> letter, see WHY; unanswered: Amazon owes an answer to a confirm) or {problem}.
// also: a setting to ask about that isn't saved.
const PROBLEM={rules_key_missing:'rules-not-linked',rules_signature_invalid:'rules-key-unknown',rules_locked_during_return:'return-in-progress',return_check_active:'checker-old'};
export function talk(post,mine,also) {
  let nonce;
  const read=(code,ask)=>{
    const m=/^s_([0-9a-f]{32})_([uwiop])([a-z]*)$/.exec(code);
    if(!m) return {problem:PROBLEM[code] ?? 'rules-refused'};
    if(m[2]==='u') return {problem:'rules-not-linked'};
    nonce=m[1];
    return {open:'op'.includes(m[2]),unanswered:m[2]==='p',now:Object.fromEntries(ask.map((n,i)=>[n,m[3][i]]))};
  };
  return async(op,rules)=>{
    if(!nonce) { const hello=read(await post(JSON.stringify({ask:SETTINGS})),SETTINGS); if(hello.problem) return hello; }
    const ask=asked(rules,also), signed=JSON.stringify({nonce,op,rules,ask});
    return read(await post(JSON.stringify({signed,sig:mine.sign(signed)})),ask);
  };
}

export const allowed=letter=>letter==='a';
const WHY={a:'allowed',c:'blocked by a chat rule; the owner can allow it in chat',o:'off until the owner allows it in chat',l:'allowed from the next return',
  h:'blocked by the limits on the host; chat can\'t change it',u:'Amazon has not shown this drop-off type since the checker started'};
export const describe=now=>Object.keys(now).map(find).map(t=>({setting:t.setting,name:t.name,covers:t.covers,now:allowed(now[t.setting]) ? 'allowed' : 'blocked',why:WHY[now[t.setting]]}));

// Saved drop-offs that the rules in force would refuse, and whether any way is left.
export function conflicts(preferences,now) {
  const saved=preferences.dropoffs.map(d=>({option:d.option,rule:find(d.option)}));
  const blocked=saved.filter(d=>d.rule && !allowed(now[d.rule.setting])).map(d=>({option:d.option,why:WHY[now[d.rule.setting]]}));
  const types=Object.keys(now).filter(n=>n.startsWith('dropoff:'));
  return {blocked,unknown:saved.filter(d=>!d.rule).map(d=>d.option),
    stuck:types.every(n=>!allowed(now[n])) || (!preferences.fallbackToAnyFree && saved.length>0 && blocked.length===saved.length)};
}
