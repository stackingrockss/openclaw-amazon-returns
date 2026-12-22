// Serves the mock over HTTPS inside the lab, with DNS that knows only its names.
import { readFileSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import dgram from 'node:dgram';
import { createShop } from './site.mjs';

const ip=process.env.MOCK_IP, dir=process.env.MOCK_CERTS, ledger=process.env.MOCK_LEDGER;
if(!ip || !dir || !ledger) throw Error('Run this through demo/amazon/run.sh');
const names=new Set(readFileSync(new URL('./hosts.txt',import.meta.url),'utf8').trim().split('\n'));

const dns=dgram.createSocket('udp4');
dns.on('message',(q,from)=>{
  if(q.length<17) return;
  const labels=[]; let i=12;
  while(q[i] && i<q.length) { labels.push(q.toString('latin1',i+1,i+1+q[i])); i+=q[i]+1; }
  if(i+5>q.length) return;
  const known=names.has(labels.join('.').toLowerCase());
  const answer=known && q.readUInt16BE(i+1)===1 ? Buffer.from([0xc0,12,0,1,0,1,0,0,0,60,0,4,...ip.split('.').map(Number)]) : Buffer.alloc(0);
  const head=Buffer.from(q.subarray(0,12));
  head[2]=0x84|(q[2]&1); head[3]=known ? 0x80 : 0x83; // anything else does not exist
  head.writeUInt16BE(1,4); head.writeUInt16BE(answer.length ? 1 : 0,6); head.writeUInt32BE(0,8);
  dns.send(Buffer.concat([head,q.subarray(12,i+5),answer]),from.port,from.address);
});
dns.bind(53,ip);

const shop=createShop();
const save=()=>writeFileSync(ledger,JSON.stringify(shop.ledger(),null,2)+'\n');
save();
createServer({key:readFileSync(dir+'/server.key'),cert:readFileSync(dir+'/server.crt')},async(req,res)=>{
  let text='';
  try {
    for await(const chunk of req) { text+=chunk; if(text.length>200000) throw Error('size'); }
    const r=req.headers.host==='www.amazon.com' ? shop.handle(req.method,req.url,text) : {status:204,type:'text/plain',body:''};
    save();
    // Amazon takes a moment to answer a confirm; what happens meanwhile has to be safe too.
    if(req.method==='POST' && req.url.startsWith('/spr/returns/contract/')) await new Promise(ok=>setTimeout(ok,1000));
    console.log(new Date().toISOString(),req.method,req.headers.host,req.url,r.status);
    res.writeHead(r.status,{'content-type':r.type,'cache-control':'no-store','x-mock-amazon':'1',...(r.location ? {location:r.location} : {})}).end(req.method==='HEAD' ? undefined : r.body);
  } catch { res.writeHead(400).end(); }
}).listen(443,ip);
