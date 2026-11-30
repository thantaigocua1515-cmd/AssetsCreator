import { randomUUID } from 'node:crypto';
import { persistFile } from './export.mjs';

export async function synthesize(args,origin) {
  const rate=22050;
  const samples=Math.round(rate*args.duration/1000);
  const wav=Buffer.alloc(44+samples*2);
  wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(samples*2,40);
  let phase=0, seed=args.seed;
  for(let i=0;i<samples;i++) {
    const t=i/samples;
    const frequency=args.preset==='jump' ? 260+640*t : args.preset==='coin' ? (t<0.36 ? 780 : 1175) : 180*(1-t)+60;
    phase+=frequency*2*Math.PI/rate;
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const noise=seed/0x80000000-1;
    const signal=args.preset==='hit' ? 0.45*Math.sin(phase)+0.55*noise : 0.8*Math.sin(phase)+0.2*Math.sin(phase*2);
    const envelope=Math.min(1,i/(rate*0.004))*((1-t)**(args.preset==='hit' ? 3 : 1.4));
    wav.writeInt16LE(Math.round(signal*envelope*28000),44+i*2);
  }
  const file=await persistFile(args.preset+'-'+randomUUID().slice(0,8)+'.wav',wav,'audio/wav',origin);
  return {value:{file,duration:args.duration,sampleRate:rate},extra:[{type:'audio',mimeType:'audio/wav',data:wav.toString('base64')}]};
}
