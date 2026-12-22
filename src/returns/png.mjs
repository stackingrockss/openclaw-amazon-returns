import { inflateSync } from 'node:zlib';

const SIGNATURE=Buffer.from([137,80,78,71,13,10,26,10]);
const CHANNELS={0:1,2:3,3:1,4:2,6:4};
export const MAX_SIDE=1000;

// Decodes a non-interlaced 8-bit PNG (browser screenshots) to RGB pixels,
// with any transparency composited onto white. Throws on anything else.
export function decodePng(buf) {
  if(!Buffer.isBuffer(buf) || buf.length<45 || !buf.subarray(0,8).equals(SIGNATURE)) throw Error('Not a PNG image');
  let pos=8, ihdr, palette, alphas;
  const idat=[];
  for(;;) {
    if(pos+12>buf.length) throw Error('Truncated PNG');
    const len=buf.readUInt32BE(pos), type=buf.toString('latin1',pos+4,pos+8);
    if(pos+12+len>buf.length) throw Error('Truncated PNG');
    const data=buf.subarray(pos+8,pos+8+len);
    if(type==='IHDR') ihdr=data;
    else if(type==='PLTE') palette=data;
    else if(type==='tRNS') alphas=data;
    else if(type==='IDAT') idat.push(data);
    pos+=12+len;
    if(type==='IEND') break;
  }
  if(!ihdr || ihdr.length!==13 || !idat.length) throw Error('Incomplete PNG');
  const width=ihdr.readUInt32BE(0), height=ihdr.readUInt32BE(4), color=ihdr[9];
  const channels=CHANNELS[color];
  if(!width || !height || width>MAX_SIDE || height>MAX_SIDE) throw Error('PNG is too large');
  if(!channels || ihdr[8]!==8 || ihdr[10]!==0 || ihdr[11]!==0 || ihdr[12]!==0) throw Error('Unsupported PNG format');
  if(color===3 && (!palette || palette.length%3)) throw Error('PNG palette');
  const stride=width*channels, expected=(stride+1)*height;
  const raw=inflateSync(Buffer.concat(idat),{maxOutputLength:expected});
  if(raw.length!==expected) throw Error('PNG data');

  const px=Buffer.alloc(stride*height);
  for(let y=0;y<height;y++) {
    const filter=raw[y*(stride+1)], src=y*(stride+1)+1, row=y*stride, up=row-stride;
    for(let i=0;i<stride;i++) {
      const a=i>=channels ? px[row+i-channels] : 0, b=y ? px[up+i] : 0, c=y && i>=channels ? px[up+i-channels] : 0;
      let v=raw[src+i];
      if(filter===1) v+=a;
      else if(filter===2) v+=b;
      else if(filter===3) v+=(a+b)>>1;
      else if(filter===4) {
        const p=a+b-c, pa=Math.abs(p-a), pb=Math.abs(p-b), pc=Math.abs(p-c);
        v+=pa<=pb && pa<=pc ? a : pb<=pc ? b : c;
      } else if(filter!==0) throw Error('PNG filter');
      px[row+i]=v&255;
    }
  }

  const rgb=Buffer.alloc(width*height*3);
  for(let p=0;p<width*height;p++) {
    const o=p*channels;
    let r,g,b,alpha=255;
    if(color===0) r=g=b=px[o];
    else if(color===4) { r=g=b=px[o]; alpha=px[o+1]; }
    else if(color===2) { r=px[o]; g=px[o+1]; b=px[o+2]; }
    else if(color===6) { r=px[o]; g=px[o+1]; b=px[o+2]; alpha=px[o+3]; }
    else {
      const k=px[o];
      if(k*3+2>=palette.length) throw Error('PNG palette');
      r=palette[k*3]; g=palette[k*3+1]; b=palette[k*3+2];
      if(alphas && k<alphas.length) alpha=alphas[k];
    }
    const blend=v=>Math.round((v*alpha+255*(255-alpha))/255);
    rgb[p*3]=blend(r); rgb[p*3+1]=blend(g); rgb[p*3+2]=blend(b);
  }
  return {width,height,rgb};
}
