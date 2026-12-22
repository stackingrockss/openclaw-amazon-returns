import { deflateSync } from 'node:zlib';

// A small PDF writer: US Letter pages, Helvetica text, RGB images and
// links. Enough for the drop-off sheet without bundling a PDF library.
// Coordinates are points from the page's top-left corner.

export const PAGE={width:612,height:792};

// Helvetica and Helvetica-Bold advance widths (1/1000 em) for ASCII 32-126.
const WIDTHS={
  regular:[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584],
  bold:[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584],
};

// The standard fonts are only safe for plain ASCII here: fold typographic
// punctuation and accents, drop the rest, and collapse whitespace.
export function plain(value) {
  return String(value).normalize('NFKC')
    .replace(/[‘’‚′]/g,"'").replace(/[“”„″]/g,'"')
    .replace(/[‐-―−]/g,'-').replace(/[•·]/g,'*').replace(/…/g,'...')
    .normalize('NFKD').replace(/[̀-ͯ]/g,'')
    .replace(/[^\x20-\x7E]+/g,' ').replace(/\s+/g,' ').trim();
}

export function measure(text,size,bold=false) {
  const table=bold ? WIDTHS.bold : WIDTHS.regular;
  let units=0;
  for(const ch of text) units+=table[ch.charCodeAt(0)-32] ?? 556;
  return units*size/1000;
}

// Greedy word wrap; the last allowed line ends in "..." when text is cut.
export function wrap(text,size,bold,maxWidth,maxLines) {
  const fits=s=>measure(s,size,bold)<=maxWidth;
  const lines=[];
  let line='', cut=false;
  for(const word of plain(text).split(' ').filter(Boolean)) {
    const next=line ? line+' '+word : word;
    if(fits(next)) { line=next; continue; }
    if(line) lines.push(line);
    line=word;
    if(lines.length===maxLines) { cut=true; break; }
    if(!fits(word)) { lines.push(word); line=''; cut=true; break; }
  }
  if(!cut) { if(line) lines.push(line); return lines; }
  let last=lines.pop() ?? '';
  while(last && !fits(last+'...')) last=last.slice(0,-1).trimEnd();
  lines.push(last+'...');
  return lines;
}

const num=n=>{ const s=(Math.round(n*100)/100).toString(); return s==='-0' ? '0' : s; };
const str=s=>'('+plain(s).replace(/[\\()]/g,m=>'\\'+m)+')';
const rgb=hex=>{
  const v=parseInt(hex.slice(1),16);
  return [(v>>16)&255,(v>>8)&255,v&255].map(c=>num(c/255)).join(' ');
};

export class Pdf {
  constructor(title) { this.title=title; this.pages=[]; this.images=[]; }

  page() { const page={ops:[],links:[]}; this.pages.push(page); return page; }

  // RGB pixels from decodePng; drawn without smoothing so codes stay sharp.
  image(img) { const id=this.images.length; this.images.push(img); return id; }

  text(page,x,y,value,{size=10,bold=false,color='#000000'}={}) {
    const baseline=PAGE.height-y-size*0.8;
    page.ops.push(`BT /${bold?'F2':'F1'} ${num(size)} Tf ${rgb(color)} rg ${num(x)} ${num(baseline)} Td ${str(value)} Tj ET`);
  }

  /** @param {{fill?:string,stroke?:string,width?:number,dash?:number[]}} [style] */
  rect(page,x,y,w,h,style={}) {
    const {fill,stroke,width=0.75,dash}=style, ops=['q'];
    if(dash) ops.push(`[${dash.map(num).join(' ')}] 0 d`);
    if(fill) ops.push(`${rgb(fill)} rg`);
    if(stroke) ops.push(`${rgb(stroke)} RG ${num(width)} w`);
    ops.push(`${num(x)} ${num(PAGE.height-y-h)} ${num(w)} ${num(h)} re ${fill&&stroke?'B':fill?'f':'S'} Q`);
    page.ops.push(ops.join(' '));
  }

  line(page,x1,y1,x2,y2,{stroke='#000000',width=0.75}={}) {
    page.ops.push(`q ${rgb(stroke)} RG ${num(width)} w ${num(x1)} ${num(PAGE.height-y1)} m ${num(x2)} ${num(PAGE.height-y2)} l S Q`);
  }

  draw(page,id,x,y,w,h) {
    page.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(PAGE.height-y-h)} cm /Im${id} Do Q`);
  }

  link(page,x,y,w,h,url) { page.links.push({rect:[x,PAGE.height-y-h,x+w,PAGE.height-y],url}); }

  toBuffer() {
    const objects=[];
    const add=body=>{ objects.push(body); return objects.length; };
    const stream=(dict,data)=>Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`,'latin1'),data,Buffer.from('\nendstream','latin1')]);
    const catalog=add(null), pages=add(null);
    const f1=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const images=this.images.map(img=>add(stream(
      `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate false /Filter /FlateDecode`,
      deflateSync(img.rgb))));
    const xobjects=images.map((ref,i)=>`/Im${i} ${ref} 0 R`).join(' ');
    const kids=this.pages.map(page=>{
      const content=add(stream('/Filter /FlateDecode',deflateSync(Buffer.from(page.ops.join('\n'),'latin1'))));
      const annots=page.links.map(({rect,url})=>add(
        `<< /Type /Annot /Subtype /Link /Rect [${rect.map(num).join(' ')}] /Border [0 0 0] /A << /S /URI /URI ${str(url)} >> >>`));
      return add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents ${content} 0 R `+
        `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xobjects?` /XObject << ${xobjects} >>`:''} >>`+
        `${annots.length?` /Annots [${annots.map(a=>a+' 0 R').join(' ')}]`:''} >>`);
    });
    objects[pages-1]=`<< /Type /Pages /Kids [${kids.map(k=>k+' 0 R').join(' ')}] /Count ${kids.length} >>`;
    objects[catalog-1]=`<< /Type /Catalog /Pages ${pages} 0 R >>`;
    const info=add(`<< /Title ${str(this.title)} /Producer (Amazon Returns for OpenClaw) >>`);

    const chunks=[Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n','latin1')];
    let offset=chunks[0].length;
    const offsets=objects.map((body,i)=>{
      const at=offset;
      const buf=Buffer.concat([Buffer.from(`${i+1} 0 obj\n`,'latin1'),Buffer.isBuffer(body)?body:Buffer.from(body,'latin1'),Buffer.from('\nendobj\n','latin1')]);
      chunks.push(buf); offset+=buf.length;
      return at;
    });
    const xref=[`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`,...offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n')].join('');
    chunks.push(Buffer.from(xref+`trailer\n<< /Size ${objects.length+1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`,'latin1'));
    return Buffer.concat(chunks);
  }
}
