// The owner's chat rules and the one return they apply to. The plugin signs every
// message with a key this side can't use, only check, so nothing the returns browser
// sends can make, change or repeat a rule. All of it is in memory: after a restart
// every return is refused until the plugin sends the rules again.
import { createPublicKey,randomBytes,verify } from 'node:crypto';
import { LIMIT } from './rule.mjs';

export const SIGNED_AS='lean-returns chat rules v1\n';
export const IDLE_MS=30*60_000; // a return nobody touches for this long is over
const ED25519=Buffer.from('302a300506032b6570032100','hex'); // the standard wrapper of a raw public key
const readKey=raw=>{ try { return raw ? createPublicKey({key:Buffer.concat([ED25519,Buffer.from(raw,'base64url')]),format:'der',type:'spki'}) : null; } catch { return null; } };

// What applies. The host's limits are the fence: 'never' stays off, 'allow' is on unless a
// chat rule says never, 'ask' is off unless a chat rule allows it. A drop-off type the
// host doesn't list counts as 'ask'. A return in progress also keeps the limits it started
// with (held).
const hostOf=(limits,name)=>Object.hasOwn(limits,name) ? limits[name] : 'ask';
const allows=(host,rule)=>host==='allow' ? rule!=='never' : host==='ask' && rule==='allow';
export const inForce=(limits,rules,held)=>Object.fromEntries([...new Set([...Object.keys(limits),...Object.keys(rules)])].map(n=>
  [n,allows(hostOf(limits,n),rules[n]) && (!held || held[n]==='allow') ? 'allow' : 'never']));
// True when next lets through nothing that now holds back, whatever the host's limits are.
const rank=rule=>rule==='never' ? 0 : rule==='allow' ? 2 : 1;
export const noLooser=(next,now)=>[...Object.keys(next),...Object.keys(now)].every(n=>rank(next[n])<=rank(now[n]));

const names=x=>Array.isArray(x) && x.length<=27 && x.every(n=>typeof n==='string' && LIMIT.test(n)); // 27: what fits in one answer
const validRules=x=>x!==null && typeof x==='object' && !Array.isArray(x) && names(Object.keys(x)) && Object.values(x).every(v=>v==='never' || v==='allow');

export function createRules(key,{now=Date.now,onEnd=()=>{}}={}) {
  const publicKey=readKey(key), fresh=()=>randomBytes(16).toString('hex');
  let mine=null, open=null, nonce=fresh(); // mine: the owner's rules
  let sent=null; // the confirm that was let through and isn't answered yet: {id}
  let over=''; // why a confirm can't follow the return that ended
  const seen=new Set(); // drop-off types Amazon has offered since this started
  const end=()=>{ if(sent) over='confirm_not_answered'; open=sent=null; onEnd(); };
  const current=()=>{ if(open && now()-open.at>=IDLE_MS) end(); return open; };

  // The only thing OpenShell passes back is a short code, so the answer is packed into
  // one: the number for the next message, the state, and a letter for each name asked.
  function status(ask,limits) {
    const held=current()?.limits, on=mine && inForce(limits,mine,held);
    const letter=n=>{
      const host=hostOf(limits,n), rule=mine[n];
      if(!Object.hasOwn(limits,n) && !rule && !seen.has(n)) return 'u';
      return on[n]==='allow' ? 'a' : host==='never' ? 'h' : allows(host,rule) ? 'l' : host==='ask' ? 'o' : 'c';
    };
    return 's_'+nonce+'_'+(!publicKey ? 'u' : !mine ? 'w' : !held ? 'i' : sent ? 'p' : 'o')+(on ? ask.map(letter).join('') : '');
  }

  return {
    // A message to the test address: a question anyone may ask, or a signed instruction.
    message(text,limits) {
      let m, p; try { m=JSON.parse(text); } catch { /* refused below */ }
      if(names(m?.ask) && Object.keys(m).length===1) return status(m.ask,limits);
      if(typeof m?.signed!=='string' || typeof m.sig!=='string') return 'rules_message_unreadable';
      if(!publicKey) return 'rules_key_missing';
      if(!verify(null,Buffer.from(SIGNED_AS+m.signed),publicKey,Buffer.from(m.sig,'base64url'))) return 'rules_signature_invalid';
      try { p=JSON.parse(m.signed); } catch { /* refused below */ }
      if(p?.nonce!==nonce) return 'rules_message_used';
      nonce=fresh(); // each number works once, even when the message is refused
      if(!names(p.ask) || !validRules(p.rules) || !['set','start','cancel'].includes(p.op)) return 'rules_message_unreadable';
      if(p.op==='cancel') { end(); return status(p.ask,limits); }
      if(current() && !noLooser(p.rules,mine)) return 'rules_locked_during_return';
      mine=p.rules;
      if(p.op==='start') { if(open) { if(!sent) open.at=now(); } else { end(); over=''; open={at:now(),limits:inForce(limits,mine)}; } }
      return status(p.ask,limits);
    },
    // Why a return step can't go ahead, or null.
    gate:what=>current() ? sent && 'confirm_not_answered' : !mine ? 'rules_not_loaded' : what==='contract' && over || 'return_not_started',
    // Only a return that is still going, and not while Amazon owes an answer to its confirm.
    touch() { if(current() && !sent) open.at=now(); },
    limits:limits=>inForce(limits,mine,open.limits),
    saw(type) { if(seen.size<50) seen.add('dropoff:'+type); },
    // One confirm at a time: nothing else about this return passes until Amazon answers it.
    // A yes ends the return and a no reopens it. Anything else (a server error, or no answer)
    // may still have gone through, so only cancel or the idle limit ends the wait.
    confirming(id) { sent={id}; },
    answered(id,status) {
      if(!current() || !sent || id===undefined || sent.id!==id) return;
      if(status>=200 && status<400) { sent=null; end(); over='return_already_submitted'; }
      else if(status>=400 && status<500 && status!==408) sent=null;
    },
  };
}
