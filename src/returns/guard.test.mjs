import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { cdp,guard,target,CHECK,PROBES,POLICY } from './guard.mjs';

const file=f=>fileURLToPath(new URL('./openshell/'+f,import.meta.url));
const denial=(policy=POLICY)=>({status:403,body:JSON.stringify({error:'policy_denied',policy})});
const checked=(x={})=>({status:403,body:JSON.stringify({error:'middleware_denied',policy:POLICY,middleware:'return-check',reason_code:'return_check_active',...x})});
const good=()=>[...PROBES.map(()=>denial()),checked()];
const url='http://127.0.0.1:19222';
const fake=(answers,log=[])=>async()=>({
  async request(method,u){ log.push(method+' '+u); const a=answers[Math.min(log.length,answers.length)-1]; if(a instanceof Error) throw a; return a; },
  async close(){ log.push('close'); },
});

test('protected only when OpenShell denies every probe, including an unlisted submission',async()=>{
  const log=[];
  assert.deepEqual(await guard(url,{connect:fake(good(),log)}),{protected:true});
  assert.deepEqual(log,[...PROBES,CHECK].map(p=>p.method+' https://www.amazon.com'+p.path).concat('close'));
  assert.ok(PROBES.some(p=>p.method==='POST'));
});

test('any probe that gets through, a different denial or an error is unprotected, and the tab is closed',async()=>{
  for(let i=0;i<PROBES.length;i++) for(const bad of [{status:200,body:'<html>'},{status:404,body:'<html>'},{status:403,body:'<html>'},
    denial('other_policy'),{...denial(),status:503},{status:403,body:'null'}]) {
    const log=[], answers=good(); answers[i]=bad;
    const r=await guard(url,{connect:fake(answers,log)});
    assert.deepEqual([r.protected,r.reason,r.probe],[false,'not-blocked',PROBES[i].method+' '+PROBES[i].path]);
    assert.equal(log.at(-1),'close');
    assert.equal(log.length,i+2);
  }
  for(const bad of [denial(),{status:404,body:'<html>'},{...checked(),status:200},checked({error:'middleware_failed',reason_code:undefined}),checked({middleware:'other'}),checked({reason_code:'unexpected_returns_request'})])
    assert.deepEqual(await guard(url,{connect:fake([...PROBES.map(()=>denial()),bad])}),{protected:false,reason:'checker-off',probe:'POST /spr/returns/lean-returns-guard'});
  assert.equal((await guard(url,{connect:fake([Error('nav')])})).reason,'browser-unreachable');
  assert.equal((await guard(url,{connect:async()=>{ throw Error('refused'); }})).reason,'browser-unreachable');
});

test('only a remote, attach-only profile at a plain IPv4 address can be checked',async()=>{
  const at=entry=>target({browser:{profiles:{p:entry}}},'p');
  assert.deepEqual(at({cdpUrl:url,attachOnly:true}),{cdpUrl:url});
  assert.deepEqual(at({cdpUrl:url+'/',attachOnly:true}),{cdpUrl:url});
  assert.equal(target({},'p').reason,'profile-missing');
  assert.equal(at({cdpPort:1}).reason,'profile-not-remote');
  for(const u of ['https://127.0.0.1:19222','http://localhost:19222','ws://127.0.0.1:19222','http://127.0.0.1:19222@evil.example:80','http://127.0.0.1:19222/x']) {
    assert.equal(at({cdpUrl:u,attachOnly:true}).reason,'profile-not-remote');
    assert.equal((await guard(u,{connect:async()=>{ throw Error('must not connect'); }})).reason,'not-configured');
  }
  assert.equal(at({cdpUrl:url}).reason,'profile-not-attach-only');
});

// A browser that accepts the connection and then never answers.
test('the real client gives up on time and closes its tab when the browser hangs',async t=>{
  const seen=[], sockets=new Set();
  const server=createServer((req,res)=>{
    seen.push(req.method+' '+req.url);
    if(req.url.startsWith('/json/new')) return res.end(JSON.stringify({id:'T1',webSocketDebuggerUrl:`ws://127.0.0.1:${server.address().port}/devtools/page/T1`}));
    res.end('ok');
  });
  server.on('connection',s=>{ sockets.add(s); s.on('close',()=>sockets.delete(s)); });
  let accept=true;
  server.on('upgrade',(req,socket)=>{
    socket.on('error',()=>{});
    if(!accept) return socket.destroy();
    const key=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+key+'\r\n\r\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{ for(const s of sockets) s.destroy(); server.close(); });
  const base='http://127.0.0.1:'+/** @type {any} */(server.address()).port;
  const started=Date.now();
  assert.deepEqual(await guard(base,{timeoutMs:400}),{protected:false,reason:'browser-unreachable'});
  assert.ok(Date.now()-started<4000);
  assert.ok(seen.includes('GET /json/close/T1'));
  seen.length=0; accept=false;
  await assert.rejects(cdp(base,AbortSignal.timeout(2000)));
  assert.ok(seen.includes('GET /json/close/T1'));
});

// The policy is compared whole, so loosening any rule or adding a host, an
// uninspected endpoint or a submission path fails here first.
test('OpenShell policy: submissions only to sign-in, the human check and the Returns Center',()=>{
  const y=readFileSync(file('policy.yaml'),'utf8').split('\n').filter(l=>l.trim() && !l.trim().startsWith('#')).join('\n');
  const head=y.slice(0,y.indexOf('network_policies:'));
  assert.ok(head.endsWith('network_middlewares:\n  return-check:\n    middleware: return-check\n    on_error: fail_closed\n    endpoints:\n      include: ["www.amazon.com"]\n    config: {}\n'));
  assert.match(head,/landlock:\n  compatibility: hard_requirement\n/);
  assert.match(head,/run_as_user: sandbox\n  run_as_group: sandbox\n/);
  assert.match(head,/read_write: \["\/tmp", "\/sandbox", "\/dev\/shm"\]\n/);
  const [hosts,binaries]=y.slice(y.indexOf('network_policies:')).split('    binaries:\n');
  assert.equal(binaries,'      - path: /usr/lib/chromium/chromium\n      - path: /usr/bin/curl');
  const [top,...blocks]=hosts.split('      - host: ');
  assert.equal(top,'network_policies:\n  amazon_returns:\n    endpoints:\n');
  const parsed=blocks.map(b=>{
    const lines=b.trimEnd().split('\n');
    assert.deepEqual(lines.slice(1,5),['        port: 443','        protocol: rest','        enforcement: enforce','        rules:']);
    const allow=[], deny=[]; let denying=false;
    for(const line of lines.slice(5)) {
      if(line==='        deny_rules:') { denying=true; continue; }
      const m=denying ? /^ {10}- \{method: "\*", path: "([^"]+)"\}$/.exec(line) : /^ {10}- allow: \{method: (\w+), path: "([^"]+)"\}$/.exec(line);
      assert.ok(m,'unexpected policy line: '+line);
      if(denying) deny.push(m[1]); else allow.push(m[1]+' '+m[2]);
    }
    return {host:JSON.parse(lines[0]),allow,deny};
  });
  assert.deepEqual(parsed.map(p=>[p.host,p.allow]),[
    ['www.amazon.com',['GET /**','HEAD /**','POST /spr/returns/**','POST /your-returns/load-more','POST /checkpoint/validate','POST /ax/claim','POST /ap/signin','POST /ap/signin/**','POST /ap/cvf/**','POST /ap/mfa']],
    ['m.media-amazon.com',['GET /**']],
    ['images-na.ssl-images-amazon.com',['GET /**']],
    ['sdk.virtualearth.net',['GET /**']],
    ['d161vkckch5xxj.cloudfront.net',['GET /**']],
    ['daw4yijymbrf.cloudfront.net',['GET /**']],
    ['trans-qrcode-images-na.s3.us-east-1.amazonaws.com',['GET /**']],
    ['unagi.amazon.com',['POST /1/events/**']],
    ['fls-na.amazon.com',['GET /**','POST /**']],
    ['**.token.awswaf.com',['GET /**','POST /**']],
  ]);
  for(const p of ['/lean-returns-guard/**','/checkout/**','/gp/buy/**','/gp/cart/**','/gp/aws/cart/**','/cart/add-to-cart/**','/gp/add-to-cart/**',
    '/gp/item-dispatch/**','/cpe/**','/gp/wallet/**','/a/**','/ap/cnep','/gp/css/account/**','/auto-deliveries/**','/gp/subscribe-and-save/**',
    '/amazonprime','/prime/**','/gp/prime/**','/gp/primecentral/**','/gp/video/**','/kindle-dbs/**','/hz/mycd/**','/gc/**','/gp/gc/**','/alm/**','/hz/contact-us/**'])
    assert.ok(parsed[0].deny.includes(p),p);
  assert.ok(!parsed[0].deny.some(p=>/spr|your-returns|your-orders|order-history|signin/.test(p)));
});

test('browser image and launcher: pinned base, loopback debugging, no public address',()=>{
  execFileSync('bash',['-n',file('returns-browser.sh')]);
  execFileSync('sh',['-n',file('browser.sh')]);
  assert.match(readFileSync(file('Dockerfile'),'utf8'),/^FROM node:24-bookworm-slim@sha256:[0-9a-f]{64}$/m);
  const b=readFileSync(file('browser.sh'),'utf8');
  assert.match(b,/--remote-debugging-address=127\.0\.0\.1/);
  assert.match(b,/--disable-quic/);
  for(const bind of ['0.0.0.0:19222','localhost:19222','127.0.0.1'])
    assert.equal(spawnSync('bash',[file('returns-browser.sh'),'status'],{env:{...process.env,RTS_BROWSER_BIND:bind,RTS_BROWSER_HOME:'/nonexistent'}}).status,64);
});

// Fake docker, openshell and curl; scenario files decide what they answer.
function host(t) {
  const dir=mkdtempSync(join(tmpdir(),'rts-host-')), bin=join(dir,'bin'), home=join(dir,'home');
  t.after(()=>{ spawnSync('pkill',['-f',bin]); rmSync(dir,{recursive:true,force:true}); });
  mkdirSync(bin); mkdirSync(home);
  const put=(n,body)=>{ writeFileSync(join(bin,n),'#!/bin/bash\n'+body); chmodSync(join(bin,n),0o755); };
  put('openshell',`echo "$*" >>"${dir}/calls"
case "$*" in
  --version) echo 'openshell 0.1.12';;
  'sandbox get'*) [[ -f "${dir}/exists" ]];;
  'sandbox create'*) touch "${dir}/exists";;
  'policy lint'*) [[ ! -f "${dir}/lint-fails" ]];;
  'policy set'*) [[ "$6" = lean-returns ]] || { echo 'sandbox not found'; exit 1; }; cp "$4" "${dir}/applied"; [[ ! -f "${dir}/policy-fails" ]];;
  'sandbox exec'*spr/returns/lean-returns-guard) printf '{"reason_code":"%s"}\\n403' "$([[ -f "${dir}/checker" ]] && echo return_check_active)";;
  'sandbox exec'*curl*) if [[ -f "${dir}/open" ]]; then printf 'page\\n404'; else printf '{"error":"policy_denied"}\\n403'; fi;;
  'forward service'*) sleep 30;;
esac`);
  put('openshell-gateway','[[ "$1" = generate-certs ]] || sleep 30');
  put('openshell-driver-docker','');
  put('curl',`[[ ! -f "${dir}/dead" ]]`);
  put('sleep','exec /bin/sleep "$([[ "$1" = 1 ]] && echo 0.02 || echo "$1")"');
  put('docker',`case "$1" in
  inspect) if [[ "$2" = claw ]]; then echo '172.30.0.2 172.30.0.1'; elif [[ "$2" = -f ]]; then cat "${dir}/checker"; else exit 1; fi;;
  exec) [[ ! -f "${dir}/firewalled" ]];;
  run) [[ ! -f "${dir}/no-checker" ]] && echo "true \${*: -1} $(sed 's/.*--label rules-key=\\([^ ]*\\).*/\\1/' <<<"$*")" >"${dir}/checker"; echo "$*" >>"${dir}/docker";;
  logs) [[ -f "${dir}/checker" ]] && echo ready;;
  image) if [[ "$2" = ls ]]; then echo lean-returns-checker:old; cut -d' ' -f2 "${dir}/checker"; elif [[ "$2" = rm ]]; then echo "$*" >>"${dir}/docker"; else [[ ! -f "${dir}/build-fails" ]]; fi;;
  build) exit 1;;
  rm) rm -f "${dir}/checker";;
esac`);
  const flag=(n,on=true)=>on ? writeFileSync(join(dir,n),'') : rmSync(join(dir,n),{force:true});
  const using=(env,...args)=>{ const r=spawnSync('bash',[file('returns-browser.sh'),...args],{encoding:'utf8',timeout:60000,
    env:{...process.env,PATH:bin+':'+process.env.PATH,RTS_BROWSER_HOME:home,RTS_BROWSER_BIND:'',...env}}); return {code:r.status,out:r.stdout+r.stderr}; };
  const run=Object.assign((...args)=>using({},...args),{with:using});
  const hide=(n,off=true)=>off ? renameSync(join(bin,n),join(bin,n+'.off')) : renameSync(join(bin,n+'.off'),join(bin,n));
  const pid=()=>existsSync(join(home,'forward.pid')) ? Number(readFileSync(join(home,'forward.pid'),'utf8')) : 0;
  const running=p=>{ try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${p}/status`,'utf8')); } catch { return false; } };
  // Runs a command that must fail, and proves the published address is closed.
  const closes=(code,...args)=>{
    const before=pid(); assert.ok(before && running(before),'forward should be up first');
    const r=run(...args); assert.equal(r.code,code,r.out);
    assert.equal(pid(),0); for(let i=0;i<50 && running(before);i++) spawnSync('sleep',['0.1']);
    assert.ok(!running(before),'forward still running'); return r;
  };
  return {run,hide,flag,bin,home,closes,calls:()=>readFileSync(join(dir,'calls'),'utf8'),docker:()=>readFileSync(join(dir,'docker'),'utf8'),applied:()=>readFileSync(join(dir,'applied'),'utf8')};
}

test('connect: prints the settings when reachable, and one narrow firewall rule when not',{skip:process.platform!=='linux'},t=>{
  const h=host(t);
  h.flag('firewalled');
  let r=h.run('connect','claw');
  assert.equal(r.code,4,r.out);
  assert.match(r.out,/sudo ufw allow from 172\.30\.0\.2 to 172\.30\.0\.1 port 19222 proto tcp/);
  assert.doesNotMatch(r.out,/openclaw config set/);
  h.flag('firewalled',false);
  r=h.run('connect','claw');
  assert.equal(r.code,0,r.out);
  assert.match(r.out,/browser\.profiles\.amazon-returns '\{"cdpUrl":"http:\/\/172\.30\.0\.1:19222","attachOnly":true\}'/);
  assert.match(r.out,/plugins\.entries\.lean-returns\.config '\{"browserProfile":"amazon-returns"\}'/);
  assert.match(r.out,/browser\.ssrfPolicy\.allowedHostnames '\["172\.30\.0\.1"\]'/);
  assert.match(r.out,/keeping any entries already there/);
  assert.match(r.out,/openclaw config get browser\.ssrfPolicy\.allowedHostnames/);
  assert.match(r.out,/every agent's browser/);
  assert.match(r.out,/ends OpenClaw's automatic access to localhost/);
  assert.match(r.out.trimEnd().split('\n').at(-1),/sign in to Amazon\.$/); // signing in is the last step
  assert.equal(readFileSync(join(h.home,'bind'),'utf8').trim(),'172.30.0.1:19222');
  assert.equal(h.run('connect','missing').code,1);
  r=h.run('connect'); // same machine: loopback needs no exception
  assert.equal(r.code,0,r.out);
  assert.doesNotMatch(r.out,/ssrfPolicy/);
  assert.equal(h.run('connect','claw').code,0);
  h.flag('open');
  r=h.closes(1,'connect','claw');
  assert.match(r.out,/NOT protected/);
  assert.doesNotMatch(r.out,/openclaw config set/);
});

test('up re-applies the policy, and never exposes a browser it could not update',{skip:process.platform!=='linux'},t=>{
  const h=host(t);
  assert.equal(h.run('up').code,0);
  assert.doesNotMatch(h.calls(),/policy set/);
  assert.equal(h.run('up').code,0);
  assert.match(h.calls(),/policy set --policy \S+home\/policy\.yaml --wait lean-returns/);
  h.flag('policy-fails');
  const r=h.closes(5,'up');
  assert.match(r.out,/Could not apply the current policy/);
  assert.match(r.out,/Run down, then up: that keeps your Amazon sign-in/);
  h.flag('policy-fails',false);
  assert.equal(h.run('up').code,0);
  h.flag('lint-fails'); h.closes(1,'up'); h.flag('lint-fails',false);
  assert.equal(h.run('up').code,0);
  h.flag('dead'); assert.match(h.closes(1,'up').out,/did not come up[\s\S]*Run down, then up/); h.flag('dead',false);
  assert.equal(h.run('up').code,0);
  writeFileSync(join(h.home,'image'),'lean-returns-browser:old');
  h.closes(5,'up');
});

test('the return checker runs before OpenShell, on loopback, and an older OpenShell restarts with it',{skip:process.platform!=='linux'},t=>{
  const h=host(t), at=f=>readFileSync(join(h.home,f),'utf8');
  h.flag('no-checker');
  let r=h.run('up'); assert.equal(r.code,1,r.out);
  assert.ok(!existsSync(join(h.home,'gateway.pid')));
  h.flag('no-checker',false);
  assert.equal(h.run('up').code,0);
  assert.match(h.docker(),/--network host --read-only --cap-drop ALL --security-opt no-new-privileges .*-e PORT=\d+ -e RULES_KEY= --label rules-key= lean-returns-checker:[0-9a-f]{12}$/m);
  assert.match(at('gateway.toml'),new RegExp('grpc_endpoint = "http://127\\.0\\.0\\.1:'+at('checker.port').trim()+'"'));
  assert.match(h.run('status').out,/checker: running/);
  assert.equal(h.run('check').code,0);
  const first=at('gateway.pid');
  assert.equal(h.run('up').code,0); assert.equal(at('gateway.pid'),first);
  writeFileSync(join(h.home,'gateway.toml'),'older'); // as left by a version with another checker, or none
  h.flag('build-fails'); r=h.run('up'); assert.equal(r.code,1); assert.match(r.out,/Could not build the return checker[\s\S]*Nothing was changed/);
  assert.equal(at('gateway.pid'),first); assert.match(h.run('status').out,/checker: running[\s\S]*forward: 127[\s\S]*browser: reachable/); // still up
  h.flag('build-fails',false);
  assert.equal(h.run('up').code,0); assert.notEqual(at('gateway.pid'),first);
  assert.match(h.docker(),/^image rm lean-returns-checker:old$/m); assert.doesNotMatch(h.docker(),/^image rm .*lean-returns-checker:[0-9a-f]{12}/m);
  assert.equal(h.run('down').code,0);
  assert.match(h.run('status').out,/checker: stopped/);
  r=h.run('check'); assert.equal(r.code,1); assert.match(r.out,/return checker did not answer/);
});

test('trust: links chat rules by restarting only the checker, and says what is left to do',{skip:process.platform!=='linux'},t=>{
  const h=host(t), key='A'.repeat(42)+'_', at=f=>readFileSync(join(h.home,f),'utf8');
  let r=h.run('up'); assert.equal(r.code,0,r.out); assert.match(r.out,/send \/returnkey/); assert.match(h.run('status').out,/chat rules: not linked/);
  for(const bad of [[],['short'],[key+'A'],[key.slice(1)+'"']]) assert.equal(h.run('trust',...bad).code,64);
  const gateway=at('gateway.pid'), forward=at('forward.pid');
  r=h.run('trust',key); assert.equal(r.code,0,r.out); assert.match(r.out,/^Linked/); assert.doesNotMatch(r.out,/limits/);
  assert.match(h.docker(),new RegExp('-e RULES_KEY='+key+' --label rules-key='+key+' lean-returns-checker:')); assert.equal(at('rules.key').trim(),key);
  assert.deepEqual([at('gateway.pid'),at('forward.pid')],[gateway,forward]);
  assert.match(h.run('status').out,/checker: running\nchat rules: linked/); r=h.run('up'); assert.equal(r.code,0,r.out); assert.doesNotMatch(r.out,/returnkey/);
  // Limits saved by an older version say never where the shipped ones now say ask.
  assert.equal(h.run('limits','balance=never','replacement=never').code,0);
  assert.match(h.run('trust',key).out,/To let it ask you first: \S+returns-browser\.sh limits balance=ask replacement=ask\n/);
});

test('limits: shown, changed on a running browser, and never applied when unclear',{skip:process.platform!=='linux'},t=>{
  const h=host(t), limits=join(h.home,'limits');
  let r=h.run('limits'); assert.equal(r.code,0,r.out);
  assert.match(r.out,/^card=allow\nbalance=ask\nreplacement=ask\npaid_dropoff=never\n/);
  assert.match(h.run('limits','dropoff:Pickup=never').out,/NOT applied yet[\s\S]*apply at the next up[\s\S]*dropoff:Pickup=never/);
  assert.equal(h.run('up').code,0); assert.equal(h.run('up').code,0);
  assert.match(h.applied(),/^ {4}config: \{"card": "allow","balance": "ask",.*"dropoff:Pickup": "never"\}$/m);
  r=h.run('limits','--new','balance=allow','dropoff:New_Type=allow'); assert.equal(r.code,0,r.out);
  assert.match(r.out,/Applied to the running browser/); assert.match(r.out,/Not a drop-off type this version knows[^\n]*\n {2}New_Type\n$/);
  assert.match(h.applied(),/"balance": "allow".*"dropoff:New_Type": "allow"/);
  const before=readFileSync(limits,'utf8'); assert.match(before,/^# What the returns browser/);
  for(const bad of ['card=free','refund=allow','dropoff:a b=allow','dropoff:x"=allow','card']) { r=h.run('limits',bad); assert.equal(r.code,64,r.out); }
  // A name Amazon doesn't use would look applied and block nothing.
  for(const bad of [['dropoff:Staples=never'],['dropoff:pickup=never'],['card=never','dropoff:New_Type=never'],['--new']]) { r=h.run('limits',...bad); assert.equal(r.code,64,r.out); }
  r=h.run('limits','dropoff:Staples=never');
  assert.match(r.out,/Nothing was changed: Staples isn't[^\n]*\n {2}PackageLess_UPSDropOff\n {2}Staples_AMZL_PackageFree_Dropoff\n[\s\S]*limits --new dropoff:Staples=never/);
  h.hide('openshell'); r=h.run.with({PATH:h.bin+':/usr/bin:/bin'},'limits','card=never'); assert.equal(r.code,3,r.out); // whatever this machine has installed
  assert.match(r.out,/Missing openshell on PATH/);
  assert.doesNotMatch(h.run('limits').out,/card=never/); h.hide('openshell',false);
  assert.equal(readFileSync(limits,'utf8'),before);
  for(const bad of [before+'card=allow\n',before+'dropoff:Pickup: free\n',before+'dropoff:New2=maybe\n',before.replace(/^card=.*\n/m,'')]) {
    writeFileSync(limits,bad); h.closes(2,'up'); assert.equal(h.run('limits').code,2);
    writeFileSync(limits,before); assert.equal(h.run('up').code,0);
  }
  h.flag('policy-fails'); r=h.closes(5,'limits','balance=never');
  assert.match(r.out,/saved but NOT applied[\s\S]*Run down, then up/); assert.doesNotMatch(r.out,/^Applied/m);
});

test('the checker version is the same in every language setting',{skip:process.platform!=='linux'},t=>{
  const h=host(t); assert.equal(h.run('up').code,0);
  for(const LC_ALL of ['C','C.UTF-8','en_US.UTF-8']) assert.match(h.run.with({LC_ALL},'status').out,/checker: running/,LC_ALL);
  for(const f of [file('returns-browser.sh'),fileURLToPath(new URL('../../demo/amazon/lab.sh',import.meta.url))])
    assert.match(readFileSync(f,'utf8'),/\$\(LC_ALL=C; cat "\$\w+"\/checker\/\* \| sha256sum/);
});
