import { AssetError } from './errors.mjs';
import { rgba, hex } from './composite.mjs';

const definitions = {
  'PICO-8':'000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa',
  DB16:'140c1c 442434 30346d 4e4a4e 854c30 346524 d04648 757161 597dce d27d2c 8595a1 6daa2c d2aa99 6dc2ca dad45e deeed6',
  DB32:'000000 222034 45283c 663931 8f563b df7126 d9a066 eec39a fbf236 99e550 6abe30 37946e 4b692f 524b24 323c39 3f3f74 306082 5b6ee1 639bff 5fcde4 cbdbfc ffffff 9badb7 847e87 696a6a 595652 76428a ac3232 d95763 d77bba 8f974a 8a6f30',
  'Endesga 32':'be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0099db 2ce8f4 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569',
  'AAP-64':'060608 141013 3b1725 73172d b4202a df3e23 fa6a0a f9a31b ffd541 fffc40 d6f264 9cdb43 59c135 14a02e 1a7a3e 24523b 122f2b 143464 285cc4 249fde 20d6c7 a6fcdb ffffff fef3c0 fad6b8 f5a097 e86a73 bc4a9b 793a80 403353 242234 1c1a1d 322b28 71413b bb7547 dba463 f4d29c dae0ea b3b9d1 8b93af 6d758d 4a5462 333941 422433 5b3138 8e5252 ba756a e9b5a3 e3e6ff b9bffb 849be4 588dbe 477d85 23674e 328464 5daf8d 92dcba cdf7e2 e4d2aa c7b08b a08662 796755 5a4e44 423934',
};
export const palettes=Object.entries(definitions).map(([name,values])=>({ name,colors:values.split(' ').map(value=>'#'+value+'ff') }));
const paletteKey = name => name.toLowerCase().replace(/[^a-z0-9]/g,'');
export function paletteFor(input) {
  if (Array.isArray(input)) return [...new Set(input)];
  const match=palettes.find(palette=>paletteKey(palette.name)===paletteKey(input));
  if (!match) throw new AssetError('INVALID_ARGUMENT',`Unknown palette: ${input}`);
  return match.colors;
}

export function imagePalette(image,count) {
  const bins=new Map();
  for (let i=0;i<image.data.length;i+=4) {
    if (!image.data[i+3]) continue;
    const [r,g,b]=image.data.subarray(i,i+3);
    const key=(r>>3)<<10 | (g>>3)<<5 | b>>3;
    const bin=bins.get(key) || [0,0,0,0];
    bin[0]+=r;bin[1]+=g;bin[2]+=b;bin[3]++;
    bins.set(key,bin);
  }
  const buckets=[[...bins.values()].map(([r,g,b,n])=>[Math.round(r/n),Math.round(g/n),Math.round(b/n),n])];
  function spread(bucket) {
    return [0,1,2].map(c=>Math.max(...bucket.map(point=>point[c]))-Math.min(...bucket.map(point=>point[c])));
  }
  while (buckets.length<count) {
    const scores=buckets.map(bucket=>Math.max(...spread(bucket)));
    const largest=scores.indexOf(Math.max(...scores)), bucket=buckets[largest];
    if (!bucket?.length || !scores[largest]) break;
    const c=spread(bucket).indexOf(scores[largest]);
    bucket.sort((a,b)=>a[c]-b[c]);
    const halfway=bucket.reduce((total,point)=>total+point[3],0)/2;
    let weight=0, head=0;
    while (head<bucket.length-1 && weight<halfway) weight+=bucket[head++][3];
    buckets.splice(largest,1,bucket.slice(0,head),bucket.slice(head));
  }
  return buckets.filter(bucket=>bucket.length).map(bucket=>{
    const n=bucket.reduce((total,point)=>total+point[3],0);
    return hex([...([0,1,2].map(c=>Math.round(bucket.reduce((total,point)=>total+point[c]*point[3],0)/n))),255]);
  });
}

const bayer=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
export function quantizeRaster(pixels,width,height,colors,method='none') {
  const palette=colors.map(rgba);
  const memo=new Map();
  if (!palette.length) return pixels;
  const errors=method==='floyd' ? new Float32Array(width*height*3) : null;
  return pixels.map((color,i)=>{
    if (!color) return null;
    const previous = !errors && method==='none' && memo.get(color);
    if (previous) return previous;
    const value=rgba(color), x=i%width, y=Math.floor(i/width);
    if (!value[3]) return null;
    const adjusted=[0,1,2].map(c=>Math.max(0,Math.min(255,value[c]+(errors?.[i*3+c] || 0)+
      (method==='bayer' ? (bayer[y%4*4+x%4]-7.5)*3 : 0))));
    let best=palette[0], score=Infinity;
    for (const candidate of palette) {
      const distance=(candidate[0]-adjusted[0])**2*0.3+(candidate[1]-adjusted[1])**2*0.59+(candidate[2]-adjusted[2])**2*0.11;
      if (distance<score) { best=candidate;score=distance; }
    }
    if (errors) {
      const neighbors=[[x+1,y,7],[x-1,y+1,3],[x,y+1,5],[x+1,y+1,1]];
      for (const [nx,ny,fraction] of neighbors) if (nx>=0 && nx<width && ny<height) {
        for (let c=0;c<3;c++) errors[(ny*width+nx)*3+c]+=(adjusted[c]-best[c])*fraction/16;
      }
    }
    const output=hex([best[0],best[1],best[2],value[3]]);
    if (!errors && method==='none') memo.set(color,output);
    return output;
  });
}
