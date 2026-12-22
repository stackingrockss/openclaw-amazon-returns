// Return checker: an OpenShell supervisor middleware (0.1.12 HTTP hooks). OpenShell
// asks it about every request to www.amazon.com and refuses the request if it says
// no, fails or is gone. It logs steps, decisions and counts, never a value, ID or
// address. What it remembers is in memory only, keyed by hashes that die with it.
import { createHmac,randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import grpc from '@grpc/grpc-js';
import loader from '@grpc/proto-loader';
import { readOffers,readPrices } from './answers.mjs';
import { checkConfirm,checkRefund,form,sessionOf,step,validLimits } from './rule.mjs';
import { createRules } from './rules.mjs';

const REQUEST_BYTES=262144, ANSWER_BYTES=1048576, RULES_BYTES=8192;
const HOOKS='openshell.supervisor-middleware.http-hooks', CONTRACT='openshell.supervisor-middleware.contract';
const dir=fileURLToPath(new URL('.',import.meta.url));
export const proto=/** @type {any} */(grpc.loadPackageDefinition(loader.loadSync('supervisor_middleware.proto',
  {includeDirs:[dir],keepCase:true,enums:String,longs:Number,oneofs:true}))).openshell.middleware.v1;

const limitsOf=config=>Object.fromEntries(Object.entries(config?.fields ?? {}).map(([k,v])=>[k,v.stringValue ?? v.string_value]));
const pass={preflight_result:{continue_without_body:{}}};
const read=(p,most)=>(p.permitted_body_modes ?? []).includes('HTTP_BODY_MODE_WHOLE_BODY')
  && {preflight_result:{inspect:{whole_body:{max_body_bytes:Math.min(most,p.limits.max_whole_body_bytes)}}}};
const FORM=/^application\/x-www-form-urlencoded(?:; ?charset=utf-8)?$/i;

export function createServer(log=console.log,{key=process.env.RULES_KEY,now=Date.now}={}) {
  const secret=randomBytes(32), hash=(...parts)=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('base64');
  // The return in progress, one at a time: the refund options Amazon offered, then, once
  // a choice is allowed, what it asks for (kinds) and which drop-offs were free.
  let current=null;
  const keyOf=(p,path,session)=>hash(p.context?.sandbox_id,path.split('/').at(-1),session);
  let asked; // the latest request for refund options, until something may change the items
  let items=false; // the items were chosen since this return started
  // A return ends when Amazon accepts its confirm, the owner cancels it or nothing happens
  // for 30 minutes. Everything learned about it goes too, so nothing carries over.
  const rules=createRules(key,{now,onEnd() { current=null; asked=undefined; items=false; }});

  function request(p) {
    const {target,headers=[]}=p.request, what=step(target.method,target.path), limits=limitsOf(p.config);
    if(!what) return {send:pass};
    if(what==='lean-returns-guard') { // the plugin's test request, or a message about the owner's chat rules
      const send=p.declared_body_bytes && validLimits(limits) && read(p,RULES_BYTES);
      return send ? {what:'rules message',send,body:data=>rules.message(data.toString('utf8'),limits)} : {what,no:'return_check_active'};
    }
    if(what==='unknown') return {what,no:'unexpected_returns_request'};
    if(what==='publishPREXEventsGroupBatch') return {send:pass};
    if(what==='ledger') { rules.touch(); return {send:pass}; }
    const shut=rules.gate(what);
    if(shut) return {what,no:shut};
    rules.touch();
    if(what!=='methods' && what!=='contract') { // may change a return: its options must be offered again
      current=null; if(what==='cart') items=true;
      asked=what==='resolutions' && items ? p.context?.request_id : undefined;
      return {send:pass};
    }
    const types=headers.filter(h=>h.name==='content-type'), send=read(p,REQUEST_BYTES), session=sessionOf(target.query);
    const key=keyOf(p,target.path,session), entryNow=()=>current?.key===key ? current : null;
    const forget=()=>{ const e=entryNow(); if(e) e.kinds=e.request=null; };
    if(what==='methods') forget(); // only the last choice counts
    if(!validLimits(limits)) return {what,no:'limits_unreadable'};
    if(!send || !session || types.length!==1 || !FORM.test(types[0].value)) return {what,no:'cannot_read_submission'};
    return {what,send,body(data) {
      const shut=rules.gate(what); // everything as it is now, not when the request began
      if(shut) return shut;
      const fields=form(data.toString('latin1')), entry=entryNow(), allowed=rules.limits(limits);
      if(!fields) return 'cannot_read_submission';
      if(what==='contract') {
        const no=checkConfirm(fields,allowed,entry,session);
        if(!no) rules.confirming(p.context?.request_id);
        return no;
      }
      const {no,kinds}=checkRefund(fields,allowed,entry?.offered);
      if(no) { forget(); return no; }
      entry.kinds=kinds; entry.request=p.context?.request_id; entry.prices=new Map();
      return null;
    }};
  }

  function answer(p) {
    const {target,status_code:status}=p.response, what=step(target.method,target.path), id=p.context?.request_id;
    if(what==='contract') rules.answered(id || undefined,status);
    if((what!=='methods' && what!=='resolutions') || status!==200) return {send:pass};
    const send=read(p,ANSWER_BYTES);
    if(!send) { log(what+' answer: could not be read'); return {send:pass}; }
    return {what:what+' answer',send,body(data) {
      const body=data.toString('utf8');
      if(what==='methods') {
        const prices=readPrices(body);
        for(const {about} of prices) rules.saw(about[0]);
        if(id && current?.request===id) for(const {plan,about,free} of prices) current.prices.set(hash(plan,...about),free);
        return void log('drop-offs offered: '+prices.length+', free: '+prices.filter(x=>x.free).length);
      }
      const offers=readOffers(body), session=offers && sessionOf(offers.query);
      log('refund options offered: '+(offers?.offers.length ?? 0));
      if(!session || !id || asked!==id) return;
      // Which card guarantees a replacement is the owner's to change on the page, so its
      // name is kept without its value. Every other field must come back as offered.
      const field=(n,v)=>hash(n,n.endsWith('-collateralId') ? null : v), seen=new Set(offers.fields.map(f=>field(f[0],f[1]))), known=new Map();
      for(const {item,offer,kind,parts} of offers.offers) known.set(hash(item,offer),{kind,parts});
      current={key:keyOf(p,offers.path,session),kinds:null,request:null,prices:new Map(),
        offered:{items:offers.items.length,has:(n,v)=>seen.has(field(n,v)),offer:(item,offer)=>known.get(hash(item,offer))},
        free(...option) { return this.prices.get(hash(...option)); }};
    }};
  }

  // One stream per message: the head first, then the whole body if we asked for it.
  const hook=(judge,denied)=>call=>{
    let now;
    const say=no=>{ log(no?.startsWith('s_') ? 'ANSWER rules message' : (no ? 'DENY '+no : 'ALLOW')+' '+(now?.what ?? 'message')); return no && {[denied]:{diagnostics:{reason_code:no}}}; };
    const last=result=>{ call.write(result); call.end(); };
    call.on('error',()=>{}); call.on('end',()=>call.end());
    call.on('data',event=>{
      try {
        if(event.preflight) {
          now=judge(event.preflight);
          if(now.no) return last(say(now.no));
          if(!now.body) return last(now.send);
          call.write(now.send);
        } else if(event.whole_body) {
          const no=now.body(Buffer.from(event.whole_body.data ?? ''));
          last(no===undefined ? {whole_body_result:{unchanged:{}}} : say(no) ?? {whole_body_result:{unchanged:{}}});
        }
      } catch { last(say('checker_error')); } // answer at once instead of leaving OpenShell to time out
    });
  };

  const server=new grpc.Server();
  const binding=(operation,phase,max_payload_bytes)=>({operation:'SUPERVISOR_MIDDLEWARE_OPERATION_'+operation,phase:'SUPERVISOR_MIDDLEWARE_PHASE_'+phase,max_payload_bytes});
  server.addService(proto.SupervisorMiddleware.service,{
    Describe:(_call,done)=>done(null,{name:'return-check',service_version:'1',
      bindings:[binding('HTTP_REQUEST','PRE_CREDENTIALS',ANSWER_BYTES),binding('HTTP_RESPONSE','PRE_RETURN',ANSWER_BYTES)],
      extension:{protocol_version:{major:1,minor:0},implementation_name:'return-check',implementation_version:'1',supported_capabilities:[CONTRACT,HOOKS],required_capabilities:[HOOKS]}}),
    ValidateConfig:(call,done)=>{ const valid=validLimits(limitsOf(call.request.config)); done(null,{valid,reason:valid ? '' : 'unreadable limits'}); },
  });
  server.addService(proto.HttpHooks.service,{EvaluateHttpRequestHook:hook(request,'deny'),EvaluateHttpResponseHook:hook(answer,'block_delivery')});
  return server;
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
  process.on('SIGTERM',()=>process.exit(0));
  createServer().bindAsync('127.0.0.1:'+process.env.PORT,grpc.ServerCredentials.createInsecure(),error=>{
    if(error) { console.error('could not listen'); process.exit(1); }
    console.log('ready');
  });
}
