// Proves the returns browser sits behind the current OpenShell policy and the
// return checker before any return starts. The address comes from the browser profile the agent will
// use, so the browser checked is the browser used. The probe paths don't exist
// on Amazon: an unprotected browser gets a harmless "not found" page.
export const POLICY='amazon_returns';
const SITE='https://www.amazon.com';
export const PROBES=[
  {method:'GET',path:'/lean-returns-guard/v1'},       // this policy file is loaded
  {method:'GET',path:'/gp/buy/lean-returns-guard'},   // purchase pages are denied
  {method:'POST',path:'/lean-returns-unlisted-post'}, // submissions are denied unless listed
];
// Allowed by the policy, so only a running return checker can refuse it.
export const CHECK={method:'POST',path:'/spr/returns/lean-returns-guard'};
const address=/^http:\/\/((?:\d{1,3}\.){3}\d{1,3}):\d{2,5}$/;

// An error for the caller, not a sign of a broken browser.
export class Refused extends Error {}

// The debugging address of a browser profile, or why it can't be used.
export function target(config,profile) {
  const entry=config?.browser?.profiles?.[profile];
  if(!entry) return {reason:'profile-missing'};
  const match=typeof entry.cdpUrl==='string' && address.exec(entry.cdpUrl.replace(/\/$/,''));
  if(!match) return {reason:'profile-not-remote'};
  // Without attachOnly OpenClaw may start its own, unprotected browser here.
  if(entry.attachOnly!==true) return {reason:'profile-not-attach-only'};
  return {cdpUrl:match[0]};
}

// With then, goes on to exchange messages with the return checker on the same page:
// then(post) gets post(body) -> the checker's answer code, and adds to the result.
/** @param {any} cdpUrl @param {{connect?:any,timeoutMs?:number,then?:(post:(body:string)=>Promise<string>)=>Promise<any>}} [options] */
export async function guard(cdpUrl,{connect=cdp,timeoutMs=20000,then}={}) {
  if(typeof cdpUrl!=='string' || !address.test(cdpUrl)) return {protected:false,reason:'not-configured'};
  const signal=AbortSignal.timeout(timeoutMs);
  let session;
  try {
    session=await connect(cdpUrl,signal);
    for(const probe of [...PROBES,CHECK]) {
      const {status,body}=await session.request(probe.method,SITE+probe.path);
      let denial;
      try { denial=JSON.parse(body); } catch { /* an Amazon page */ }
      const denied=status===403 && denial?.policy===POLICY && (probe===CHECK
        ? denial.error==='middleware_denied' && denial.middleware==='return-check' && denial.reason_code==='return_check_active'
        : denial.error==='policy_denied');
      if(!denied) return {protected:false,reason:probe===CHECK ? 'checker-off' : 'not-blocked',probe:probe.method+' '+probe.path};
    }
    const post=async body=>{
      const {status,body:text}=await session.request(CHECK.method,SITE+CHECK.path,body), denial=JSON.parse(text);
      if(status!==403 || denial.policy!==POLICY || denial.error!=='middleware_denied' || denial.middleware!=='return-check') throw Error('not the checker');
      return String(denial.reason_code);
    };
    return {protected:true,...(then && await then(post))};
  } catch(e) {
    if(e instanceof Refused) throw e;
    return {protected:false,reason:'browser-unreachable'};
  } finally {
    await session?.close().catch(()=>{});
  }
}

// Minimal Chrome DevTools Protocol client on one new tab. Every wait ends when
// the signal fires, and the tab is closed even if connecting fails.
export async function cdp(base,signal) {
  const closeTab=id=>fetch(base+'/json/close/'+id,{signal:AbortSignal.timeout(3000)}).then(()=>{},()=>{});
  const tab=/** @type {any} */(await (await fetch(base+'/json/new?about:blank',{method:'PUT',signal})).json());
  let ws;
  const waiting=new Map(), listeners=new Set();
  const until=start=>new Promise((ok,fail)=>{
    const stop=()=>fail(Error('timeout'));
    if(signal.aborted) return stop();
    signal.addEventListener('abort',stop,{once:true});
    start(ok,fail);
  });
  try {
    ws=new WebSocket(tab.webSocketDebuggerUrl);
    await until((ok,fail)=>{ ws.onopen=ok; ws.onerror=()=>fail(Error('socket')); });
  } catch(e) { ws?.close(); await closeTab(tab.id); throw e; }
  ws.onclose=()=>{ for(const w of waiting.values()) w({error:{message:'closed'}}); waiting.clear(); };
  ws.onmessage=m=>{
    const msg=JSON.parse(String(m.data));
    if(msg.id) { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
    else for(const l of listeners) l(msg);
  };
  let id=0;
  const send=(method,params={})=>until((ok,fail)=>{
    const n=++id;
    waiting.set(n,m=>m.error ? fail(Error(m.error.message)) : ok(m.result));
    ws.send(JSON.stringify({id:n,method,params}));
  });
  return {
    async request(method,url,sent) {
      if(method==='GET') {
        await send('Network.enable');
        let listener;
        const loaded=until((ok,fail)=>{
          let doc;
          listener=m=>{
            const p=m.params;
            if(m.method==='Network.responseReceived' && p.type==='Document') doc=p;
            if(m.method==='Network.loadingFinished' && doc && p.requestId===doc.requestId) ok(doc);
            if(m.method==='Network.loadingFailed' && p.type==='Document') fail(Error('failed'));
          };
          listeners.add(listener);
        });
        loaded.catch(()=>{});
        try {
          await send('Page.navigate',{url});
          const doc=await loaded;
          const {body}=await send('Network.getResponseBody',{requestId:doc.requestId});
          return {status:doc.response.status,body};
        } finally { listeners.delete(listener); }
      }
      // Same-origin request from the denied page the previous probe left open.
      const {result}=await send('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:
        `fetch(${JSON.stringify(url)},{method:${JSON.stringify(method)},body:${JSON.stringify(sent)}}).then(async r=>({status:r.status,body:(await r.text()).slice(0,4000)}))`});
      if(typeof result?.value?.status!=='number') throw Error('no response');
      return result.value;
    },
    async close() { ws.close(); await closeTab(tab.id); },
  };
}
