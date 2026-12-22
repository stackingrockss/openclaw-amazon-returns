import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join } from 'node:path';
import { crc32,deflateSync,inflateSync } from 'node:zlib';
import qrcode from 'qrcode-generator';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { setup } from './index.mjs';
import { decodePng } from './png.mjs';
import { measure,plain,wrap } from './pdf.mjs';
import { LAYOUT,order,urgency } from './sheet.mjs';

const owner={senderIsOwner:true,agentId:'main'};
const TODAY='2026-12-21';

function kit(t) {
  const dir=mkdtempSync(join(tmpdir(),'rts-sheet-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const media=join(dir,'media','outbound');
  mkdirSync(media,{recursive:true});
  const resolve=setup({pluginConfig:{},runtime:{state:{resolveStateDir:()=>dir}}});
  const call=async (args,ctx=owner)=>(await resolve('return_sheet',ctx).execute('id',args)).details;
  let n=0;
  const save=(bytes,name)=>{ const f=join(media,(name ?? 'shot-'+(++n))+'.png'); writeFileSync(f,bytes); return f; };
  return {dir,media,call,save};
}

// Deterministic payload about as long as Amazon's (QR version 12, ~2 px/module).
function payload(seed) {
  let x=seed*2654435761>>>0, s='AFNL';
  const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  while(s.length<340) { x=(x*1103515245+12345)>>>0; s+=abc[x>>>27]; }
  return s;
}

// A QR image shaped like Amazon's label-image: 2 px per module, 8 px sides,
// a band above and below for the store name and packing text.
function codePng(data,colorType=2) {
  const qr=qrcode(0,'L');
  qr.addData(data);
  qr.make();
  const n=qr.getModuleCount(), s=2, side=8, band=30, width=n*s+side*2, height=n*s+band*2;
  const png=new PNG({width,height});
  png.data.fill(255);
  const dark=(x,y)=>{ const o=(y*width+x)*4; png.data[o]=png.data[o+1]=png.data[o+2]=0; };
  for(let y=6;y<20;y++) for(let x=30;x<width-30;x+=3) dark(x,y);
  for(let r=0;r<n;r++) for(let c=0;c<n;c++) if(qr.isDark(r,c))
    for(let dy=0;dy<s;dy++) for(let dx=0;dx<s;dx++) dark(side+c*s+dx,band+r*s+dy);
  return PNG.sync.write(png,{colorType});
}

function photoPng() {
  const png=new PNG({width:160,height:120});
  for(let y=0;y<120;y++) for(let x=0;x<160;x++) {
    const o=(y*160+x)*4;
    png.data[o]=x; png.data[o+1]=y*2; png.data[o+2]=200; png.data[o+3]=x<20 ? 0 : 255;
  }
  return PNG.sync.write(png,{colorType:6});
}

const entry=(id,extra={})=>({id,name:'Item '+id,returnBy:'2027-02-01',dropoff:'Any UPS Store',packing:'none',
  labelUrl:null,code:null,photo:null,...extra});

// Reads back the PDFs this plugin writes, without poppler: checks every xref
// offset, then returns each page's text, placed images and link URIs.
function readPdf(file) {
  const buf=readFileSync(file), s=buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4\n'));
  const start=Number(s.match(/startxref\n(\d+)\n%%EOF\n$/)[1]);
  const head=s.slice(start).match(/^xref\n0 (\d+)\n0000000000 65535 f \n/);
  assert.ok(head,'xref');
  const objects=new Map();
  for(let i=1;i<Number(head[1]);i++) {
    const row=s.slice(start+head[0].length+(i-1)*20,start+head[0].length+i*20);
    assert.match(row,/^\d{10} 00000 n \n$/);
    const at=Number(row.slice(0,10)), open=`${i} 0 obj\n`;
    assert.equal(s.slice(at,at+open.length),open,`object ${i} offset`);
    const body=at+open.length, length=s.slice(body,body+400).match(/^<< (.*?) \/Length (\d+) >>\nstream\n/);
    if(length) {
      const data=body+length[0].length;
      assert.equal(s.slice(data+Number(length[2]),data+Number(length[2])+17),'\nendstream\nendobj');
      objects.set(i,{dict:length[1],data:buf.subarray(data,data+Number(length[2]))});
    } else objects.set(i,{dict:s.slice(body,s.indexOf('\nendobj\n',body))});
  }
  const ref=(dict,key)=>Number(dict.match(new RegExp(key+' (\\d+) 0 R'))[1]);
  const root=objects.get(Number(s.match(/\/Root (\d+) 0 R/)[1])).dict;
  const kids=[...objects.get(ref(root,'/Pages')).dict.matchAll(/(\d+) 0 R/g)].map(m=>objects.get(Number(m[1])).dict);
  return kids.map(page=>{
    const ops=inflateSync(objects.get(ref(page,'/Contents')).data).toString('latin1');
    const unescape=t=>t.replace(/\\([\\()])/g,'$1');
    const text=[...ops.matchAll(/\((.*?)(?<!\\)\) Tj/g)].map(m=>unescape(m[1]));
    const images=[...ops.matchAll(/q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm \/Im(\d+) Do Q/g)].map(m=>{
      const [w,h,x,y]=m.slice(1,5).map(Number);
      const xobj=objects.get(ref(page,'/Im'+m[5]));
      assert.match(xobj.dict,/\/Interpolate false/);
      const width=Number(xobj.dict.match(/\/Width (\d+)/)[1]), height=Number(xobj.dict.match(/\/Height (\d+)/)[1]);
      const rgb=inflateSync(xobj.data), rgba=new Uint8ClampedArray(width*height*4);
      for(let p=0;p<width*height;p++) { rgba.set(rgb.subarray(p*3,p*3+3),p*4); rgba[p*4+3]=255; }
      return {x,top:792-y-h,w,h,code:jsQR(rgba,width,height)?.data ?? null};
    });
    const links=[...page.matchAll(/\/Annots \[([^\]]*)\]/g)].flatMap(m=>[...m[1].matchAll(/(\d+) 0 R/g)])
      .map(m=>unescape(objects.get(Number(m[1])).dict.match(/\/URI \((.*)\) >> >>$/)[1]));
    return {text,images,links};
  });
}

// Each card's code is the image placed inside that card's QR area.
function embeddedCodes(pdf,rows) {
  const pages=readPdf(pdf), codes=new Map();
  order(rows).forEach((r,i)=>{
    const slot=i%6, x=LAYOUT.MARGIN+(slot%LAYOUT.COLS)*(LAYOUT.CARD_W+LAYOUT.GAP_X)+LAYOUT.QR_X;
    const y=LAYOUT.TOP+Math.floor(slot/LAYOUT.COLS)*(LAYOUT.CARD_H+LAYOUT.GAP_Y)+LAYOUT.QR_Y;
    const inside=pages[Math.floor(i/6)].images.filter(m=>m.x>=x-0.01 && m.top>=y-0.01 &&
      m.x+m.w<=x+LAYOUT.QR_W+0.01 && m.top+m.h<=y+LAYOUT.QR_H+0.01);
    assert.ok(inside.length<=1);
    codes.set(r.id,inside[0]?.code ?? null);
  });
  return codes;
}

// Rasterizes each card's QR area like a print or screen would. Needs poppler;
// without it this part is skipped.
const poppler=(()=>{ try { execFileSync('pdftoppm',['-v'],{stdio:'ignore'}); return true; } catch { return false; } })();
function scannedCodes(t,pdf,rows) {
  if(!poppler) { t.diagnostic('pdftoppm not installed: rendered-scan check not run'); return null; }
  return decodeCards(pdf,rows);
}

function decodeCards(pdf,rows) {
  const scale=150/72, pad=6, codes=new Map();
  order(rows).forEach((r,i)=>{
    const page=Math.floor(i/6)+1, slot=i%6, col=slot%LAYOUT.COLS, row=Math.floor(slot/LAYOUT.COLS);
    const x=LAYOUT.MARGIN+col*(LAYOUT.CARD_W+LAYOUT.GAP_X)+LAYOUT.QR_X-pad;
    const y=LAYOUT.TOP+row*(LAYOUT.CARD_H+LAYOUT.GAP_Y)+LAYOUT.QR_Y-pad;
    const bytes=execFileSync('pdftoppm',['-png','-r','150','-singlefile','-f',String(page),'-l',String(page),
      '-x',String(Math.round(x*scale)),'-y',String(Math.round(y*scale)),
      '-W',String(Math.round((LAYOUT.QR_W+2*pad)*scale)),'-H',String(Math.round((LAYOUT.QR_H+2*pad)*scale)),pdf]);
    const png=PNG.sync.read(bytes);
    codes.set(r.id,jsQR(new Uint8ClampedArray(png.data),png.width,png.height)?.data ?? null);
  });
  return codes;
}
const pdfText=pdf=>readPdf(pdf).flatMap(p=>p.text).join('\n');

test('PNG decoder matches pngjs for every screenshot color type and rejects the rest',()=>{
  const src=PNG.sync.read(photoPng());
  for(const colorType of [0,2,4,6]) {
    const bytes=PNG.sync.write(src,{colorType});
    const ours=decodePng(bytes), ref=PNG.sync.read(bytes);
    assert.equal(ours.width,160);
    for(let p=0;p<160*120;p+=97) {
      const a=ref.data[p*4+3];
      for(let c=0;c<3;c++) assert.ok(Math.abs(ours.rgb[p*3+c]-Math.round((ref.data[p*4+c]*a+255*(255-a))/255))<=1,`type ${colorType} px ${p}`);
    }
  }
  // Palette image with transparency, built by hand.
  const chunk=(type,data)=>{ const b=Buffer.alloc(12+data.length); b.writeUInt32BE(data.length,0); b.write(type,4,'latin1');
    data.copy(b,8); b.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type,'latin1'),data])),8+data.length); return b; };
  const ihdr=(w,h,depth,color,interlace=0)=>{ const d=Buffer.alloc(13); d.writeUInt32BE(w,0); d.writeUInt32BE(h,4); d[8]=depth; d[9]=color; d[12]=interlace; return chunk('IHDR',d); };
  const sig=Buffer.from([137,80,78,71,13,10,26,10]);
  const paletted=Buffer.concat([sig,ihdr(2,1,8,3),chunk('PLTE',Buffer.from([255,0,0,0,0,255])),chunk('tRNS',Buffer.from([255,0])),
    chunk('IDAT',deflateSync(Buffer.from([0,0,1]))),chunk('IEND',Buffer.alloc(0))]);
  assert.deepEqual([...decodePng(paletted).rgb],[255,0,0,255,255,255]);
  const bad=[
    Buffer.from('not a png at all, just some text that is long enough'),
    Buffer.concat([sig,ihdr(2,1,16,2),chunk('IDAT',deflateSync(Buffer.alloc(13))),chunk('IEND',Buffer.alloc(0))]),
    Buffer.concat([sig,ihdr(2,1,8,2,1),chunk('IDAT',deflateSync(Buffer.alloc(7))),chunk('IEND',Buffer.alloc(0))]),
    Buffer.concat([sig,ihdr(1001,1,8,0),chunk('IDAT',deflateSync(Buffer.alloc(1002))),chunk('IEND',Buffer.alloc(0))]),
    Buffer.concat([sig,ihdr(2,1,8,2),chunk('IDAT',deflateSync(Buffer.alloc(3)))]),
    Buffer.concat([sig,ihdr(2,1,8,2),chunk('IDAT',deflateSync(Buffer.from([9,0,0,0,0,0,0]))),chunk('IEND',Buffer.alloc(0))]),
    paletted.subarray(0,paletted.length-20),
  ];
  for(const b of bad) assert.throws(()=>decodePng(b));
});

test('text is folded to plain ASCII and wrapped inside its width with an ellipsis',()=>{
  assert.equal(plain('Picnic Basket for Two，Summer “Meadow” – café\n™'),'Picnic Basket for Two,Summer "Meadow" - cafe TM');
  const lines=wrap('Examplewear 3 Pack Relaxed Cotton Shirts for Adults Short Sleeve Everyday Tops Regular Fit Crew Neck',10.5,true,196,2);
  assert.equal(lines.length,2);
  assert.ok(lines[1].endsWith('...'));
  for(const l of lines) assert.ok(measure(l,10.5,true)<=196);
  assert.deepEqual(wrap('Short name',10,false,200,2),['Short name']);
  const long=wrap('A'.repeat(80),10,false,100,2);
  assert.equal(long.length,1);
  assert.ok(long[0].endsWith('...') && measure(long[0],10,false)<=100);
});

test('due dates are flagged when close or past',()=>{
  assert.equal(urgency(TODAY,'2026-12-20').text,'Past return-by date');
  assert.equal(urgency(TODAY,TODAY).text,'Due today');
  assert.equal(urgency(TODAY,'2026-12-22').text,'Due tomorrow');
  assert.equal(urgency(TODAY,'2026-12-24').text,'Due in 3 days');
  assert.equal(urgency(TODAY,'2026-12-25'),null);
});

test('one sheet lists every open return, grouped by place, and every QR code scans from the PDF',async t=>{
  const {call,save,dir}=kit(t);
  const ids=['SampleRma001','SampleRma002','SampleRma003','SampleRma004','SampleRma005','SampleRma006','SampleRma007'];
  const returns=ids.map((id,i)=>entry(id,{code:save(codePng(payload(i+1),i%2?6:2)),photo:i<5?save(photoPng()):null,
    returnBy:i===6?TODAY:i===4?'2027-01-25':'2027-02-01'}));
  returns[0].name='4pcs Cotton tea towels – striped';
  const label='https://www.amazon.com/spr/returns/label/00000000-0000-4000-8000-000000000000?rmaId=SampleRma008';
  returns.push(entry('SampleRma008',{name:'Garden lantern, 2 pack',dropoff:'Any UPS dropoff',packing:'box-label',labelUrl:label}));

  assert.deepEqual((await call({action:'get'})).open,[]);
  const result=await call({action:'sync',today:TODAY,complete:true,returns});
  assert.equal(result.open,8);
  assert.deepEqual(result.stops,[{dropoff:'Any UPS Store',count:7},{dropoff:'Any UPS dropoff',count:1}]);
  assert.equal(result.added.length,8);
  assert.deepEqual(result.needsCode,[]);
  assert.deepEqual(result.needsLabel,[]);
  assert.deepEqual(result.dueSoon,[{name:'Item SampleRma007',returnBy:TODAY,daysLeft:0}]);
  assert.match(result.next,/MEDIA:/);
  assert.ok(result.pdf.startsWith(join(dir,'media','lean-returns')+'/'));
  assert.ok(result.pdf.endsWith('drop-off-sheet-'+TODAY+'.pdf'));
  const rows=returns, read=readPdf(result.pdf);
  assert.equal(read.length,2);
  // 7 codes + 5 photos; the other three cards show "No photo".
  assert.equal(read.flatMap(p=>p.images).length,12);
  for(const codes of [embeddedCodes(result.pdf,rows),scannedCodes(t,result.pdf,rows)]) {
    if(!codes) continue;
    ids.forEach((id,i)=>assert.equal(codes.get(id),payload(i+1),id));
    assert.equal(codes.get('SampleRma008'),null);
  }

  const text=pdfText(result.pdf);
  for(const s of ['Drop-off sheet','8 returns, 2 drop-off places: Any UPS Store (7); Any UPS dropoff (1)','4pcs Cotton tea towels',
    'Due today','Mon, Feb 1','Box + printed label','Print the label','Print label','No photo','Page 1 of 2','Page 2 of 2','SampleRma001'])
    assert.ok(text.includes(s),s);
  // The soonest place comes first and the label return lands last.
  assert.deepEqual(order(rows).map(r=>r.id).slice(0,1),['SampleRma007']);
  assert.equal(order(rows).at(-1).id,'SampleRma008');
  assert.deepEqual(read.flatMap(p=>p.links),[label]);
});

test('each sync reconciles with Your Returns: missing returns close, saved codes are reused',async t=>{
  const {call,save,dir}=kit(t);
  const a=entry('AAAAAAA1',{code:save(codePng(payload(11))),photo:save(photoPng())});
  const b=entry('BBBBBBB2',{code:save(codePng(payload(12)))});
  const c=entry('CCCCCCC3',{code:save(codePng(payload(13)))});
  const first=await call({action:'sync',today:'2026-12-14',complete:true,returns:[a,b,c]});

  // b was dropped off; a and c come back with no new screenshots.
  const second=await call({action:'sync',today:TODAY,complete:true,returns:[{...a,code:null,photo:null},{...c,code:null}]});
  assert.deepEqual(second.closed,['Item BBBBBBB2']);
  assert.deepEqual(second.added,[]);
  assert.equal(second.open,2);
  assert.ok(!existsSync(first.pdf));
  assert.deepEqual(readdirSync(dirname(second.pdf)),['drop-off-sheet-'+TODAY+'.pdf']);
  for(const codes of [embeddedCodes(second.pdf,[a,c]),scannedCodes(t,second.pdf,[a,c])]) {
    if(!codes) continue;
    assert.equal(codes.get(a.id),payload(11));
    assert.equal(codes.get(c.id),payload(13));
  }
  const saved=await call({action:'get'});
  assert.equal(saved.synced,TODAY);
  assert.deepEqual(saved.open.map(r=>[r.id,r.codeSaved,r.photoSaved]),[[a.id,true,true],[c.id,true,false]]);
  assert.deepEqual(saved.closed,[{id:b.id,name:'Item BBBBBBB2',closed:TODAY}]);
  const images=readdirSync(join(dir,readdirSync(dir).find(f=>f.startsWith('lean-returns-sheet-')),'img')).sort();
  assert.deepEqual(images,[a.id+'-code.png',a.id+'-photo.png',c.id+'-code.png']);

  // A partial read removes nothing.
  const partial=await call({action:'sync',today:'2026-12-22',complete:false,returns:[{...c,code:null}]});
  assert.deepEqual(partial.closed,[]);
  assert.deepEqual(partial.notChecked,['Item AAAAAAA1']);
  assert.equal(partial.open,2);
  assert.equal((await call({action:'get'})).synced,TODAY);

  // A closed return that shows up open again is back on the sheet; one without a code is flagged.
  const back=await call({action:'sync',today:'2026-12-22',complete:true,returns:[{...b,code:null},{...c,code:null}]});
  assert.deepEqual(back.closed,['Item AAAAAAA1']);
  assert.deepEqual(back.needsCode,['Item BBBBBBB2']);
  assert.deepEqual((await call({action:'get'})).closed.map(r=>r.id),[a.id]);
  assert.match(pdfText(back.pdf),/QR code not/);

  // Nothing open: no sheet, and the old one is removed.
  const none=await call({action:'sync',today:'2026-12-23',complete:true,returns:[]});
  assert.equal(none.pdf,null);
  assert.match(none.next,/no open returns/);
  assert.deepEqual(readdirSync(dirname(back.pdf)),[]);
  // Closed returns are forgotten after 30 days.
  await call({action:'sync',today:'2027-02-01',complete:true,returns:[]});
  assert.deepEqual((await call({action:'get'})).closed,[]);
});

test('bad input is rejected and changes nothing',async t=>{
  const {call,save,dir}=kit(t);
  const good=entry('GOOD0001',{code:save(codePng(payload(21)))});
  await call({action:'sync',today:TODAY,complete:true,returns:[good]});
  const ledger=()=>readFileSync(join(dir,readdirSync(dir).find(f=>f.startsWith('lean-returns-sheet-')),'ledger.json'),'utf8');
  const before=ledger();

  const outside=join(dir,'elsewhere.png');
  writeFileSync(outside,codePng(payload(22)));
  const link=join(dir,'media','outbound','link.png');
  symlinkSync(outside,link);
  const text=save(Buffer.from('#!/bin/sh\necho not an image, padded to be long enough\n'),'text');
  const tiny=save(PNG.sync.write(new PNG({width:8,height:8}),{colorType:2}),'tiny');
  const inbound=join(dir,'media','inbound','sent.png');
  mkdirSync(dirname(inbound),{recursive:true});
  writeFileSync(inbound,codePng(payload(23)));
  const bad=[
    {code:outside},{code:link},{code:text},{code:tiny},{code:inbound},{returnBy:'2028-02-01'},{returnBy:'2026-05-01'},{photo:'relative/path.png'},{code:join(dir,'media','outbound','missing.png')},
    {id:'bad id!'},{id:'abc'},{name:''},{name:'x'.repeat(121)},{name:42},{returnBy:'2027-02-30'},{returnBy:'Feb 1'},
    {dropoff:''},{packing:'envelope'},
    {labelUrl:'http://www.amazon.com/spr/returns/label/x'},{labelUrl:'https://evil.example/spr/returns/label/x'},
    {labelUrl:'https://www.amazon.com/gp/redirect?u=https://evil.example'},{labelUrl:'https://user:pw@www.amazon.com/spr/returns/label/x'},
    {labelUrl:'javascript:alert(1)'},{labelUrl:'/gp/redirect?u=x'},{labelUrl:42},{extra:true},
  ];
  for(const change of bad)
    await assert.rejects(call({action:'sync',today:TODAY,complete:true,returns:[{...good,code:null,...change}]}),JSON.stringify(change));
  const missingKey=Object.fromEntries(Object.entries(good).filter(([k])=>k!=='code'));
  for(const args of [
    {action:'sync',today:TODAY,complete:true,returns:[missingKey]},
    {action:'sync',today:TODAY,complete:true,returns:[good,good]},
    {action:'sync',today:TODAY,complete:true,returns:Array.from({length:41},(_,i)=>entry('MANY'+String(i).padStart(4,'0')))},
    {action:'sync',today:'12/21/2026',complete:true,returns:[good]},
    {action:'sync',today:TODAY,complete:'yes',returns:[good]},
    {action:'sync',today:TODAY,complete:true},
  ]) await assert.rejects(call(args));
  assert.equal(ledger(),before);
});

test('a stale call changes nothing, other agents are separate and tampered storage is refused',async t=>{
  const {call,save,dir}=kit(t);
  const one=entry('ONE00001',{code:save(codePng(payload(31)))});
  const stale={...owner,assertInvocationCurrent(){ throw Error('stale'); }};
  await assert.rejects(call({action:'sync',today:TODAY,complete:true,returns:[one]},stale),/stale/);
  assert.ok(!readdirSync(dir).some(f=>f.startsWith('lean-returns-sheet-')));
  await call({action:'sync',today:TODAY,complete:true,returns:[one]});
  assert.deepEqual((await call({action:'get'},{senderIsOwner:true,agentId:'other-agent'})).open,[]);
  const home=join(dir,readdirSync(dir).find(f=>f.startsWith('lean-returns-sheet-')));
  assert.doesNotMatch(home,/main/);
  const file=join(home,'ledger.json');
  chmodSync(file,0o644);
  await assert.rejects(call({action:'get'}));
  chmodSync(file,0o600);
  const saved=JSON.parse(readFileSync(file,'utf8'));
  for(const broken of [{...saved,extra:1},{...saved,open:[{...saved.open[0],labelUrl:'https://evil.example/'}]},{...saved,version:2},'{not json']) {
    writeFileSync(file,typeof broken==='string' ? broken : JSON.stringify(broken));
    await assert.rejects(call({action:'get'}),/action "reset"/);
    await assert.rejects(call({action:'sync',today:TODAY,complete:true,returns:[]}),/action "reset"/);
  }
  // Reset recovers: everything is rebuilt from Your Returns on the next sync.
  await assert.rejects(call({action:'reset'},stale),/stale/);
  assert.ok(existsSync(file));
  assert.equal((await call({action:'reset'})).reset,true);
  assert.ok(!existsSync(home));
  assert.deepEqual((await call({action:'get'})).open,[]);
  const again=await call({action:'sync',today:TODAY,complete:true,returns:[{...one,code:save(codePng(payload(32)))}]});
  assert.equal(embeddedCodes(again.pdf,[one]).get(one.id),payload(32));
  assert.equal((await call({action:'reset'})).reset,true);
  assert.ok(!existsSync(again.pdf));
});

test('an unreadable saved screenshot counts as missing so it is captured again',async t=>{
  const {call,save,dir}=kit(t);
  const one=entry('ONE00001',{code:save(codePng(payload(41))),photo:save(photoPng())});
  await call({action:'sync',today:TODAY,complete:true,returns:[one]});
  const img=join(dir,readdirSync(dir).find(f=>f.startsWith('lean-returns-sheet-')),'img');
  writeFileSync(join(img,one.id+'-code.png'),'damaged');
  rmSync(join(img,one.id+'-photo.png'));
  const next=await call({action:'sync',today:TODAY,complete:true,returns:[{...one,code:null,photo:null}]});
  assert.deepEqual(next.needsCode,['Item ONE00001']);
  assert.match(pdfText(next.pdf),/QR code not/);
  assert.deepEqual((await call({action:'get'})).open.map(r=>[r.codeSaved,r.photoSaved]),[[false,false]]);
  const fixed=await call({action:'sync',today:TODAY,complete:true,returns:[{...one,code:save(codePng(payload(42))),photo:null}]});
  assert.deepEqual(fixed.needsCode,[]);
  assert.equal(embeddedCodes(fixed.pdf,[one]).get(one.id),payload(42));
});

test('a print-label link copied as a site path is stored as the full Amazon link',async t=>{
  const {call}=kit(t);
  const path='/spr/returns/label/00000000-0000-4000-8000-000000000000?rmaId=LABEL001&ingress=your_returns_page';
  const result=await call({action:'sync',today:TODAY,complete:true,returns:[entry('LABEL001',{packing:'box-label',labelUrl:path})]});
  assert.equal((await call({action:'get'})).open[0].labelUrl,'https://www.amazon.com'+path);
  assert.deepEqual(readPdf(result.pdf).flatMap(p=>p.links),['https://www.amazon.com'+path]);
  assert.deepEqual(result.needsLabel,[]);
});

test('screenshots are accepted from the folder the browser tool reports, even before OpenClaw makes its copies',async t=>{
  const k=kit(t), folder=join(k.dir,'media','browser');
  mkdirSync(folder); rmSync(k.media,{recursive:true});
  const code=join(folder,'code.png'), photo=join(folder,'photo.png');
  writeFileSync(code,codePng(payload(7))); writeFileSync(photo,photoPng());
  const r=await k.call({action:'sync',today:TODAY,complete:true,returns:[{id:'ABC123DEF',name:'Red jacket',returnBy:'2027-01-20',
    dropoff:'The UPS Store',packing:'none',labelUrl:null,code,photo}]});
  assert.deepEqual(r.needsCode,[]);
  assert.ok(existsSync(r.pdf));
  const inbound=join(k.dir,'media','inbound'); mkdirSync(inbound); writeFileSync(join(inbound,'code.png'),codePng(payload(8)));
  await assert.rejects(()=>k.call({action:'sync',today:TODAY,complete:false,returns:[{id:'ABC123DEG',name:'Shoes',returnBy:'2027-01-20',
    dropoff:'The UPS Store',packing:'none',labelUrl:null,code:join(inbound,'code.png'),photo:null}]}),/media\/browser or media\/outbound/);
});
