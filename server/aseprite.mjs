import { inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { AssetError } from './errors.mjs';
import { composite } from './composite.mjs';

function check(condition,message='Malformed Aseprite document.') {
  if (!condition) throw new AssetError('INVALID_FILE',message);
}

export function asepriteHeader(data) {
  check(data.length >= 128 && data.readUInt16LE(4) === 0xa5e0 && data.readUInt32LE(0) === data.length);
  const frames = data.readUInt16LE(6), width = data.readUInt16LE(8), height = data.readUInt16LE(10);
  const depth = data.readUInt16LE(12);
  check(width > 0 && height > 0 && width*height <= 16_777_216 && frames > 0);
  if (![8,16,32].includes(depth)) throw new AssetError('UNSUPPORTED_FORMAT','Unsupported Aseprite color depth.');
  return { frames,width,height,depth };
}

export function decodeAseprite(data,limit) {
  const { frames,width,height,depth } = asepriteHeader(data);
  const count = Math.min(frames,limit);
  if (count*width*height>33_554_432) throw new AssetError('LIMIT_EXCEEDED','Aseprite animation exceeds the decode budget.');
  const channels = depth/8, transparent = data[28], layerOpacity = data.readUInt32LE(14)&1;
  const palette = Array.from({length:256},(_,i)=>[i,i,i,255]);
  const layers = [], output = [], cels = [];
  let offset = 128;
  for (let frame=0;frame<count;frame++) {
    check(offset+16 <= data.length && data.readUInt16LE(offset+4) === 0xf1fa);
    const end = offset+data.readUInt32LE(offset), oldCount = data.readUInt16LE(offset+6);
    const chunks = oldCount === 0xffff ? data.readUInt32LE(offset+12) : oldCount;
    const duration = data.readUInt16LE(offset+8) || data.readUInt16LE(16) || 125;
    check(end>=offset+16 && end<=data.length);
    let pos = offset+16;
    const current = new Map();
    cels.push(current);
    for (let chunk=0;chunk<chunks;chunk++) {
      check(pos+6<=end);
      const last = pos+data.readUInt32LE(pos), type = data.readUInt16LE(pos+4);
      check(last>=pos+6 && last<=end);
      const body = data.subarray(pos+6,last);
      pos = last;
      if (type === 0x2004) {
        check(body.length>=16);
        const kind = body.readUInt16LE(2), level = body.readUInt16LE(4);
        const flags = body.readUInt16LE(0), blend = body.readUInt16LE(10);
        if (kind > 1) throw new AssetError('UNSUPPORTED_FORMAT','Aseprite tilemap layers require a flattened image.');
        const parent = level ? [...layers].reverse().find(layer=>layer.level===level-1) : undefined;
        layers.push({ visible:Boolean(flags&1) && (parent?.visible ?? true), background:Boolean(flags&8),
          opacity:(parent?.opacity ?? 1)*(layerOpacity ? body[12]/255 : 1), level, blend });
      }
      if (type === 0x2005) {
        check(body.length>=16);
        const layer = body.readUInt16LE(0), kind = body.readUInt16LE(7);
        const x=body.readInt16LE(2), y=body.readInt16LE(4), opacity=body[6]/255, z=body.readInt16LE(9);
        if (kind === 1) {
          check(body.length>=18);
          const source = cels[body.readUInt16LE(16)]?.get(layer);
          check(source);
          current.set(layer,{ ...source,x,y,opacity,z });
        } else if (kind === 0 || kind === 2) {
          check(body.length>=20);
          const w = body.readUInt16LE(16), h = body.readUInt16LE(18), length = w*h*channels;
          check(length > 0 && w*h<=16_777_216);
          const raw = kind === 0 ? body.subarray(20) : inflateSync(body.subarray(20),{ maxOutputLength:length });
          check(raw.length === length);
          current.set(layer,{ x,y,opacity,z,w,h,raw });
        } else throw new AssetError('UNSUPPORTED_FORMAT','Aseprite tilemap cels require a flattened image.');
      }
      if (type === 0x2019) {
        check(body.length>=20);
        const first = body.readUInt32LE(4), last = body.readUInt32LE(8);
        check(last<256 && first<=last);
        let entry=20;
        for (let i=first;i<=last;i++) {
          check(entry+6<=body.length);
          const named = body.readUInt16LE(entry)&1;
          palette[i] = [...body.subarray(entry+2,entry+6)];
          entry += 6;
          if (named) { check(entry+2<=body.length); entry += 2+body.readUInt16LE(entry); }
        }
      }
      if (type === 4 || type === 0x11) {
        check(body.length>=2);
        const packets = body.readUInt16LE(0);
        let entry=2, color=0;
        for (let packet=0;packet<packets;packet++) {
          check(entry+2<=body.length);
          color += body[entry++];
          const cells=body[entry++] || 256;
          check(color+cells<=256 && entry+cells*3<=body.length);
          for (let i=0;i<cells;i++) {
            const rgb = [...body.subarray(entry,entry+3)].map(c=>type===0x11 ? Math.round(c*255/63) : c);
            palette[color++] = [...rgb,255];
            entry += 3;
          }
        }
      }
    }
    const image = new PNG({width,height});
    for (const [index,cel] of [...current].sort(([a,left],[b,right])=>(a+left.z)-(b+right.z))) {
      const layer = layers[index];
      check(layer);
      if (!layer.visible) continue;
      const mode = layer.blend === 1 ? 'multiply' : layer.blend === 16 ? 'add' : 'normal';
      for (let y=0;y<cel.h;y++) for (let x=0;x<cel.w;x++) {
        const dx=x+cel.x, dy=y+cel.y;
        if (dx<0 || dy<0 || dx>=width || dy>=height) continue;
        const i=(y*cel.w+x)*channels, value=cel.raw[i];
        const color = depth===32 ? cel.raw.subarray(i,i+4) : depth===16 ? [value,value,value,cel.raw[i+1]] :
          value===transparent && !layer.background ? [0,0,0,0] : palette[value];
        composite(image.data,(dy*width+dx)*4,color,cel.opacity*layer.opacity,mode);
      }
    }
    output.push({ image,duration });
    offset=end;
  }
  return output;
}
