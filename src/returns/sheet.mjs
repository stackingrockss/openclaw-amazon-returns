import { createHash,randomUUID } from 'node:crypto';
import { closeSync,constants,fstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,unlinkSync,writeFileSync } from 'node:fs';
import { isAbsolute,join,sep } from 'node:path';
import { decodePng } from './png.mjs';
import { Pdf,PAGE,measure,plain,wrap } from './pdf.mjs';

// The drop-off sheet: every open return on Amazon's Your Returns page, with
// its drop-off QR code, on one printable PDF. The agent reads Your Returns in
// the browser and syncs the full open list here; returns that are no longer
// open drop off the sheet.
//
// Stored per agent in the Gateway's private state directory: return IDs, short
// item names, return-by dates, drop-off places and the QR and item screenshots.
// No order numbers, prices, payment or account details.

export const PACKING=['none','box','box-label'];
const PACKING_TEXT={none:'No box or label needed','box':'Pack in a box','box-label':'Box + printed label'};
const MAX_RETURNS=40, MAX_IMAGE=4*1024*1024, KEEP_CLOSED_DAYS=30, MAX_DAYS_FROM_TODAY=200;
const UNREADABLE='The saved drop-off sheet can\'t be read. Call return_sheet with action "reset", then rebuild it from Your Returns.';
const ID=/^[A-Za-z0-9]{6,24}$/, DAY=/^\d{4}-\d{2}-\d{2}$/;

const fail=message=>{ throw Error(message); };
const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));

export function day(value,what='date') {
  if(typeof value!=='string' || !DAY.test(value) || new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)
    fail(`${what} must be a real date as YYYY-MM-DD`);
  return value;
}
const daysBetween=(from,to)=>Math.round((Date.parse(to)-Date.parse(from))/86400000);

function words(value,what,max) {
  if(typeof value!=='string') fail(`${what} must be text`);
  const clean=plain(value);
  if(!clean || clean.length>max) fail(`${what} must be 1-${max} plain Latin letters, digits or punctuation (describe it in English if needed)`);
  return clean;
}

export function labelUrl(value) {
  if(value===null) return null;
  if(typeof value!=='string') fail('labelUrl must be an Amazon print-label link');
  // The link's href attribute can be site-relative.
  if(value.startsWith('/spr/returns/label/')) value='https://www.amazon.com'+value;
  let url;
  try { url=new URL(value); } catch { fail('labelUrl must be an Amazon print-label link'); }
  if(value.length>600 || url.protocol!=='https:' || url.hostname!=='www.amazon.com' || url.username || url.password ||
     url.port || !url.pathname.startsWith('/spr/returns/label/')) fail('labelUrl must be an Amazon print-label link');
  return url.href;
}

const RETURN_KEYS=['id','name','returnBy','dropoff','packing','labelUrl','code','photo'];
export function validateReturn(value) {
  if(!exact(value,RETURN_KEYS)) fail('Each return needs exactly: '+RETURN_KEYS.join(', '));
  if(typeof value.id!=='string' || !ID.test(value.id)) fail('id must be the Amazon return ID (rmaId)');
  if(!PACKING.includes(value.packing)) fail('packing must be one of '+PACKING.join(', '));
  for(const k of ['code','photo'])
    if(value[k]!==null && (typeof value[k]!=='string' || !isAbsolute(value[k]) || value[k].length>1024)) fail(`${k} must be a screenshot path or null`);
  return {id:value.id,name:words(value.name,'name',120),returnBy:day(value.returnBy,'returnBy'),
    dropoff:words(value.dropoff,'dropoff',140),packing:value.packing,labelUrl:labelUrl(value.labelUrl),code:value.code,photo:value.photo};
}

function validateLedger(value) {
  if(!exact(value,['version','synced','open','closed']) || value.version!==1 || !Array.isArray(value.open) || !Array.isArray(value.closed) ||
     (value.synced!==null && day(value.synced)!==value.synced)) fail('saved sheet');
  const open=value.open.map(r=>{
    if(!exact(r,['id','name','returnBy','dropoff','packing','labelUrl','code','photo','added']) ||
       typeof r.code!=='boolean' || typeof r.photo!=='boolean') fail('saved sheet');
    const v=validateReturn({id:r.id,name:r.name,returnBy:r.returnBy,dropoff:r.dropoff,packing:r.packing,labelUrl:r.labelUrl,code:null,photo:null});
    return {...v,code:r.code,photo:r.photo,added:day(r.added)};
  });
  const closed=value.closed.map(r=>{
    if(!exact(r,['id','name','closed']) || typeof r.id!=='string' || !ID.test(r.id)) fail('saved sheet');
    return {id:r.id,name:words(r.name,'name',120),closed:day(r.closed)};
  });
  if(open.length>MAX_RETURNS*2 || new Set(open.map(r=>r.id)).size!==open.length) fail('saved sheet');
  return {version:1,synced:value.synced,open,closed};
}

const EMPTY=()=>({version:1,synced:null,open:[],closed:[]});

export function sheetStore(api) {
  const stateDir=()=>api.runtime.state.resolveStateDir();
  const hash=agentId=>{
    if(typeof agentId!=='string' || !agentId) fail('agent');
    return createHash('sha256').update(agentId).digest('hex');
  };
  const home=agentId=>join(stateDir(),'lean-returns-sheet-'+hash(agentId));
  const mediaRoot=()=>join(stateDir(),'media');
  const outDir=agentId=>join(mediaRoot(),'lean-returns',hash(agentId).slice(0,32));
  const imagePath=(agentId,id,kind)=>join(home(agentId),'img',`${id}-${kind}.png`);

  function privateRead(path,max) {
    let fd;
    try { fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW); }
    catch(e) { if(e.code==='ENOENT') return null; throw e; }
    try {
      const stat=fstatSync(fd);
      if(!stat.isFile() || stat.size>max || (stat.mode&0o077) || stat.uid!==process.getuid()) fail('private');
      return readFileSync(fd);
    } finally { closeSync(fd); }
  }

  function read(agentId) {
    try {
      const raw=privateRead(join(home(agentId),'ledger.json'),512*1024);
      return raw===null ? EMPTY() : validateLedger(JSON.parse(raw.toString('utf8')));
    } catch { fail(UNREADABLE); }
  }

  // Screenshots must be PNGs from the folder where the browser tool saves them, or
  // the one where OpenClaw puts copies for replies; the agent may be given either
  // path. Inbound attachments from other senders live elsewhere under media.
  function screenshot(path,what) {
    let real;
    try { real=realpathSync(path); }
    catch { fail(`${what} screenshot not found: save it with the browser screenshot action`); }
    const saved=['browser','outbound'].some(folder=>{
      try { return real.startsWith(realpathSync(join(mediaRoot(),folder))+sep); } catch { return false; } // folder not made yet
    });
    if(!saved) fail(`${what} screenshot must be a browser screenshot saved in the Gateway's media/browser or media/outbound folder`);
    let fd;
    try { fd=openSync(real,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW); }
    catch { fail(`${what} screenshot could not be opened`); }
    try {
      const stat=fstatSync(fd);
      if(!stat.isFile() || stat.size>MAX_IMAGE) fail(`${what} screenshot must be a PNG file under 4 MB`);
      const bytes=readFileSync(fd);
      let img;
      try { img=decodePng(bytes); } catch { fail(`${what} screenshot must be a PNG image (use type "png")`); }
      if(img.width<24 || img.height<24) fail(`${what} screenshot is too small`);
      return bytes;
    } finally { closeSync(fd); }
  }

  function writePrivate(path,data) {
    const tmp=path+'.'+randomUUID();
    writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true});
    try { renameSync(tmp,path); } catch(e) { unlinkSync(tmp); throw e; }
  }
  const remove=path=>{ try { unlinkSync(path); } catch(e) { if(e.code!=='ENOENT') throw e; } };

  function sync(agentId,{today,complete,returns},assertCurrent=()=>{}) {
    day(today,'today');
    if(typeof complete!=='boolean') fail('complete must be true or false');
    if(!Array.isArray(returns) || returns.length>MAX_RETURNS) fail(`returns must be a list of up to ${MAX_RETURNS}`);
    const incoming=returns.map(validateReturn);
    if(new Set(incoming.map(r=>r.id)).size!==incoming.length) fail('Each return ID may appear once; merge items that share a return');
    for(const r of incoming) if(Math.abs(daysBetween(today,r.returnBy))>MAX_DAYS_FROM_TODAY)
      fail(`${r.name}: return-by date ${r.returnBy} is more than ${MAX_DAYS_FROM_TODAY} days from today; check the year`);
    const shots=new Map();
    for(const r of incoming) for(const kind of ['code','photo'])
      if(r[kind]) shots.set(`${r.id}-${kind}`,screenshot(r[kind],`${r.name} ${kind==='code'?'QR code':'photo'}`));

    const before=read(agentId), previous=new Map(before.open.map(r=>[r.id,r]));
    const open=incoming.map(r=>{
      const prior=previous.get(r.id);
      return {...r,code:Boolean(r.code) || Boolean(prior?.code),photo:Boolean(r.photo) || Boolean(prior?.photo),added:prior?.added ?? today};
    });
    const seen=new Set(open.map(r=>r.id));
    const unseen=before.open.filter(r=>!seen.has(r.id));
    const closedNow=complete ? unseen : [];
    const kept=complete ? [] : unseen;
    open.push(...kept);
    if(open.length>MAX_RETURNS*2) fail('Too many open returns; sync the complete list from Your Returns');
    const closed=[...closedNow.map(r=>({id:r.id,name:r.name,closed:today})),...before.closed]
      .filter(r=>!seen.has(r.id) && daysBetween(r.closed,today)<=KEEP_CLOSED_DAYS).slice(0,100);
    // Saved screenshots that can no longer be read count as missing, so the
    // agent captures them again instead of every sync failing.
    const images=new Map([...shots].map(([key,bytes])=>[key,decodePng(bytes)]));
    for(const r of open) for(const kind of ['code','photo']) {
      const key=`${r.id}-${kind}`;
      if(!r[kind] || images.has(key)) continue;
      try {
        const bytes=privateRead(imagePath(agentId,r.id,kind),MAX_IMAGE);
        if(bytes===null) throw Error('missing');
        images.set(key,decodePng(bytes));
      } catch { r[kind]=false; }
    }
    const ledger={version:1,synced:complete ? today : before.synced,open,closed};

    assertCurrent();
    mkdirSync(join(home(agentId),'img'),{recursive:true,mode:0o700});
    for(const [key,bytes] of shots) writePrivate(join(home(agentId),'img',key+'.png'),bytes);
    for(const r of closedNow) for(const kind of ['code','photo']) remove(imagePath(agentId,r.id,kind));
    writePrivate(join(home(agentId),'ledger.json'),JSON.stringify(ledger));

    const out=outDir(agentId);
    mkdirSync(out,{recursive:true,mode:0o700});
    for(const f of readdirSync(out)) if(/^drop-off-sheet-.*\.pdf$/.test(f)) remove(join(out,f));
    let pdf=null;
    if(open.length) {
      const rows=open.map(r=>({...r,codeImage:images.get(r.id+'-code') ?? null,photoImage:images.get(r.id+'-photo') ?? null}));
      pdf=join(out,`drop-off-sheet-${today}.pdf`);
      writePrivate(pdf,render(rows,today));
    }
    const names=list=>list.map(r=>r.name);
    return {
      pdf,open:open.length,stops:stops(open),
      added:names(open.filter(r=>!previous.has(r.id))),
      closed:names(closedNow),
      notChecked:names(kept),
      needsCode:names(open.filter(r=>!r.code && r.packing!=='box-label')),
      needsLabel:names(open.filter(r=>r.packing==='box-label' && !r.code && !r.labelUrl)),
      dueSoon:open.filter(r=>daysBetween(today,r.returnBy)<=3).map(r=>({name:r.name,returnBy:r.returnBy,daysLeft:daysBetween(today,r.returnBy)})),
    };
  }

  function summary(agentId) {
    const {synced,open,closed}=read(agentId);
    return {synced,closed,open:open.map(r=>({id:r.id,name:r.name,returnBy:r.returnBy,dropoff:r.dropoff,packing:r.packing,
      labelUrl:r.labelUrl,codeSaved:r.code,photoSaved:r.photo}))};
  }

  // Your Returns is the source of truth, so a reset loses only screenshots
  // the next sync captures again.
  function reset(agentId,assertCurrent=()=>{}) {
    assertCurrent();
    rmSync(home(agentId),{recursive:true,force:true});
    let files=[];
    try { files=readdirSync(outDir(agentId)); } catch(e) { if(e.code!=='ENOENT') throw e; }
    for(const f of files) if(/^drop-off-sheet-.*\.pdf$/.test(f)) remove(join(outDir(agentId),f));
  }

  return {read,sync,summary,reset};
}

// Drop-off places with how many returns each, soonest deadline first.
export function stops(open) {
  const groups=new Map();
  for(const r of open) {
    const key=r.dropoff.toLowerCase();
    const g=groups.get(key) ?? {dropoff:r.dropoff,count:0,first:r.returnBy};
    g.count++; if(r.returnBy<g.first) g.first=r.returnBy;
    groups.set(key,g);
  }
  return [...groups.values()].sort((a,b)=>a.first.localeCompare(b.first) || a.dropoff.localeCompare(b.dropoff))
    .map(({dropoff,count})=>({dropoff,count}));
}

// Sheet order: grouped by drop-off place (soonest place first), then by
// return-by date and name.
export function order(open) {
  const rank=new Map(stops(open).map((s,i)=>[s.dropoff.toLowerCase(),i]));
  return [...open].sort((a,b)=>rank.get(a.dropoff.toLowerCase())-rank.get(b.dropoff.toLowerCase()) ||
    a.returnBy.localeCompare(b.returnBy) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const DAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const date=d=>{ const t=new Date(d+'T00:00:00Z'); return `${DAYS[t.getUTCDay()]}, ${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`; };
const longDate=d=>{ const t=new Date(d+'T00:00:00Z'); return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}`; };
export function urgency(today,returnBy) {
  const left=daysBetween(today,returnBy);
  if(left<0) return {text:'Past return-by date',color:'#b3261e'};
  if(left===0) return {text:'Due today',color:'#b3261e'};
  if(left===1) return {text:'Due tomorrow',color:'#b3261e'};
  if(left<=3) return {text:`Due in ${left} days`,color:'#9a5b00'};
  return null;
}

const INK='#14212b', GRAY='#5b6873', LINE='#b8c2cc', BLUE='#0b57d0';
const MARGIN=30, COLS=2, ROWS=3, CARD_W=270, CARD_H=218, GAP_X=12, GAP_Y=8, TOP=78;
export const LAYOUT={MARGIN,COLS,ROWS,CARD_W,CARD_H,GAP_X,GAP_Y,TOP,QR_X:10,QR_Y:60,QR_W:120,QR_H:148};

// rows: open returns with decoded codeImage / photoImage (or null).
export function render(rows,today) {
  const sorted=order(rows), perPage=COLS*ROWS, pageCount=Math.max(1,Math.ceil(sorted.length/perPage));
  const doc=new Pdf('Drop-off sheet '+today);
  const places=stops(sorted);
  const summaryText=`${sorted.length} ${sorted.length===1?'return':'returns'}, ${places.length} drop-off ${places.length===1?'place':'places'}: `+
    places.map(p=>`${p.dropoff} (${p.count})`).join('; ');
  for(let p=0;p<pageCount;p++) {
    const page=doc.page();
    doc.text(page,MARGIN,30,'Drop-off sheet',{size:18,bold:true,color:INK});
    const stamp=longDate(today);
    doc.text(page,PAGE.width-MARGIN-measure(stamp,10),35,stamp,{size:10,color:GRAY});
    doc.text(page,MARGIN,54,wrap(summaryText,9.5,false,PAGE.width-2*MARGIN,1)[0],{size:9.5,color:GRAY});
    doc.line(page,MARGIN,70,PAGE.width-MARGIN,70,{stroke:LINE});
    sorted.slice(p*perPage,(p+1)*perPage).forEach((r,i)=>{
      const x=MARGIN+(i%COLS)*(CARD_W+GAP_X), y=TOP+Math.floor(i/COLS)*(CARD_H+GAP_Y);
      card(doc,page,x,y,r,today);
    });
    const foot=`Show each code separately. Synced with Amazon Your Returns, ${longDate(today)}.`;
    doc.text(page,MARGIN,PAGE.height-MARGIN-10,foot,{size:8,color:GRAY});
    const num=`Page ${p+1} of ${pageCount}`;
    doc.text(page,PAGE.width-MARGIN-measure(num,8),PAGE.height-MARGIN-10,num,{size:8,color:GRAY});
  }
  return doc.toBuffer();
}

function fitImage(img,maxW,maxH) {
  const s=Math.min(maxW/img.width,maxH/img.height);
  return {w:img.width*s,h:img.height*s};
}

function card(doc,page,x,y,r,today) {
  const due=urgency(today,r.returnBy);
  doc.rect(page,x,y,CARD_W,CARD_H,{stroke:due?.color==='#b3261e'?due.color:LINE,width:due?.color==='#b3261e'?1.5:0.75});
  // Item photo
  if(r.photoImage) {
    const {w,h}=fitImage(r.photoImage,44,44);
    doc.draw(page,doc.image(r.photoImage),x+10+(44-w)/2,y+10+(44-h)/2,w,h);
  } else {
    doc.rect(page,x+10,y+10,44,44,{fill:'#eef1f4'});
    doc.text(page,x+10+(44-measure('No photo',6.5))/2,y+29,'No photo',{size:6.5,color:GRAY});
  }
  wrap(r.name,10.5,true,CARD_W-74,2).forEach((line,i)=>doc.text(page,x+64,y+10+i*13,line,{size:10.5,bold:true,color:INK}));
  doc.text(page,x+64,y+40,wrap('Drop off: '+r.dropoff,8.5,false,CARD_W-74,1)[0],{size:8.5,color:GRAY});

  // Code, or what to do instead
  const qx=x+LAYOUT.QR_X, qy=y+LAYOUT.QR_Y;
  if(r.codeImage) {
    const {w,h}=fitImage(r.codeImage,LAYOUT.QR_W,LAYOUT.QR_H);
    doc.draw(page,doc.image(r.codeImage),qx+(LAYOUT.QR_W-w)/2,qy,w,h);
  } else {
    doc.rect(page,qx,qy,LAYOUT.QR_W,LAYOUT.QR_H,{stroke:LINE,dash:[3,3]});
    const message=r.packing==='box-label' ? 'Print the label and tape it to the box.' :
      'QR code not saved. Open Your Returns and choose View return status.';
    wrap(message,8.5,false,LAYOUT.QR_W-16,6).forEach((line,i)=>doc.text(page,qx+8,qy+12+i*11,line,{size:8.5,color:INK}));
  }

  // Details
  const cx=x+142, cw=CARD_W-152;
  doc.text(page,cx,y+62,'RETURN BY',{size:7.5,bold:true,color:GRAY});
  doc.text(page,cx,y+73,date(r.returnBy),{size:13,bold:true,color:INK});
  if(due) doc.text(page,cx,y+91,due.text,{size:8.5,bold:true,color:due.color});
  wrap(PACKING_TEXT[r.packing],9,true,cw,2).forEach((line,i)=>doc.text(page,cx,y+108+i*11,line,{size:9,bold:true,color:INK}));
  doc.text(page,cx,y+138,'Return ID',{size:7.5,color:GRAY});
  doc.text(page,cx,y+148,r.id,{size:9,color:INK});
  if(r.labelUrl) {
    const text='Print label', w=measure(text,9.5,true);
    doc.text(page,cx,y+170,text,{size:9.5,bold:true,color:BLUE});
    doc.line(page,cx,y+181,cx+w,y+181,{stroke:BLUE,width:0.6});
    doc.link(page,cx-2,y+167,w+4,17,r.labelUrl);
  }
}
