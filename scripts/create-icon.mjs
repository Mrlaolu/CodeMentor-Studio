// Deterministic vector-like application mark; no image library or downloaded artwork.
import { deflateSync } from 'node:zlib';
import { promises as fs } from 'node:fs';
const size = 256, scale = 3, samples = size * scale;
const pixels = new Uint8Array(size * size * 4);
const distance = (x,y,ax,ay,bx,by) => { const t=Math.max(0,Math.min(1,((x-ax)*(bx-ax)+(y-ay)*(by-ay))/((bx-ax)**2+(by-ay)**2)));return Math.hypot(x-ax-t*(bx-ax),y-ay-t*(by-ay)); };
const segments = [[95,82,58,128],[58,128,95,174],[161,82,198,128],[198,128,161,174],[142,73,113,183]];
for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
  const totals=[0,0,0,0];
  for(let j=0;j<scale;j++)for(let i=0;i<scale;i++){
    const px=x+(i+.5)/scale,py=y+(j+.5)/scale;
    const dx=Math.max(44-px,0,px-212),dy=Math.max(44-py,0,py-212);
    const inside=px>=12&&px<=244&&py>=12&&py<=244&&(dx*dx+dy*dy<=32*32);
    const ink=inside&&segments.some(s=>distance(px,py,...s)<8);
    const color=inside?(ink?[23,54,43,255]:[158,223,200,255]):[0,0,0,0];
    for(let c=0;c<4;c++)totals[c]+=color[c];
  }
  for(let c=0;c<4;c++)pixels[(y*size+x)*4+c]=Math.round(totals[c]/(scale*scale));
}
const crc32=buffer=>{let crc=0xffffffff;for(const byte of buffer){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return(crc^0xffffffff)>>>0;};
const chunk=(type,data)=>{const name=Buffer.from(type),length=Buffer.alloc(4),crc=Buffer.alloc(4);length.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([length,name,data,crc]);};
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(size,0);ihdr.writeUInt32BE(size,4);ihdr[8]=8;ihdr[9]=6;
const scan=Buffer.alloc(size*(size*4+1));for(let y=0;y<size;y++)Buffer.from(pixels.buffer,y*size*4,size*4).copy(scan,y*(size*4+1)+1);
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
const ico=Buffer.alloc(22);ico.writeUInt16LE(1,2);ico.writeUInt16LE(1,4);ico.writeUInt16LE(1,10);ico.writeUInt16LE(32,12);ico.writeUInt32LE(png.length,14);ico.writeUInt32LE(22,18);
await fs.mkdir('assets',{recursive:true});await fs.writeFile('assets/icon.png',png);await fs.writeFile('assets/icon.ico',Buffer.concat([ico,png]));
console.log(`Created ${samples} × ${samples} supersampled application mark.`);
