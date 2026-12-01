import { sampleField } from './fields.js';
import { rasterizeEmitter } from './particles.js';
import { themeRamp, THEMES, normalizeRampColor } from './themes.js';

const MAX_CELLS=8_388_608;
const clamp=(value,min=0,max=1)=>Math.max(min,Math.min(max,value));
const bayer=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
const fail=(message,code='INVALID_INPUT')=>Object.assign(new Error(message),{code});
const rgbHex=color=>normalizeRampColor(color);

function validate(spec) {
  if(!spec||typeof spec!=='object') throw fail('EffectSpec must be an object.');
  for(const [key,min,max] of [['width',8,512],['height',8,512],['frames',1,120],['fps',1,60]]) {
    if(!Number.isInteger(spec[key])||spec[key]<min||spec[key]>max) throw fail(`${key} must be an integer from ${min} to ${max}.`);
  }
  if(!Array.isArray(spec.layers)||!spec.layers.length||spec.layers.length>8) throw fail('EffectSpec requires 1 to 8 layers.');
  if(spec.width*spec.height*spec.frames*spec.layers.length>MAX_CELLS) throw fail('EffectSpec exceeds the 8,388,608-cell budget.','LIMIT_EXCEEDED');
  if(spec.timing!=='impact'&&spec.timing!=='linear'&&spec.timing!==undefined&&
      (!Array.isArray(spec.timing)||spec.timing.length!==spec.frames||spec.timing.some(n=>!Number.isFinite(n)||n<10))) throw fail('timing must be linear, impact, or one duration per frame.');
  for(const layer of spec.layers) {
    if(!layer||typeof layer.id!=='string'||typeof layer.name!=='string') throw fail('Every VFX layer needs an id and name.');
    if(!['normal','add'].includes(layer.blend??'normal')) throw fail('VFX layers must use normal or add blend.');
    if(layer.opacity!==undefined&&(!Number.isFinite(layer.opacity)||layer.opacity<0||layer.opacity>1)) throw fail('Layer opacity must be between 0 and 1.');
    if((layer.fields?.length??0)>64||(layer.emitters?.length??0)>64) throw fail('A VFX layer may contain at most 64 fields and 64 emitters.');
  }
}

function rampFor(spec,layer) {
  if(Array.isArray(layer.ramp)) return layer.ramp.map(rgbHex);
  const theme=THEMES[spec.theme]||THEMES.fire;
  if(layer.ramp==='glow') return theme.glow;
  if(layer.ramp==='smoke') return theme.smoke;
  return themeRamp(spec.theme,spec.palette);
}

function durationFor(spec,index) {
  if(Array.isArray(spec.timing)) return Math.max(10,Math.round(spec.timing[index%spec.frames]));
  const base=1000/(spec.fps||12);
  if(spec.timing!=='impact') return Math.max(10,Math.round(base));
  const t=index/Math.max(1,spec.frames-1),peak=Math.round((spec.frames-1)*0.25);
  let factor=1;
  if(t<0.15) factor=0.75;
  if(index===peak) factor=2;
  if(t>0.85) factor=1.5;
  return Math.max(10,Math.round(base*factor));
}

function quantize(spec,layer,heat,coverage) {
  const ramp=rampFor(spec,layer), pixels=Array(heat.length).fill(null), outline=spec.outline?rgbHex(spec.outline):null;
  for(let i=0;i<heat.length;i++) {
    const threshold=spec.dither==='bayer4'?(bayer[(Math.floor(i/spec.width)%4)*4+(i%spec.width)%4]+0.5)/16*0.48:0.12;
    if(coverage[i]<threshold) continue;
    const dither=spec.dither==='bayer4'?((bayer[(Math.floor(i/spec.width)%4)*4+(i%spec.width)%4]/16)-0.5)*0.75:0;
    const brightest=ramp.length-1,highlight=heat[i]>=(spec.loop?0.995:0.97);
    const colorIndex=highlight?brightest:Math.max(0,Math.min(brightest-1,Math.floor(heat[i]*brightest+dither)));
    pixels[i]=ramp[colorIndex];
  }
  if(spec.cleanup) {
    const source=pixels.slice();
    for(let y=0;y<spec.height;y++) for(let x=0;x<spec.width;x++) {
      const i=y*spec.width+x;
      if(!source[i]) continue;
      let neighbors=0;
      for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) if(dx||dy) {
        const nx=x+dx,ny=y+dy;
        if(nx>=0&&nx<spec.width&&ny>=0&&ny<spec.height&&source[ny*spec.width+nx]) neighbors++;
      }
      if(!neighbors) pixels[i]=null;
    }
  }
  if(outline&&layer.blend!=='add') {
    const source=pixels.slice();
    for(let y=0;y<spec.height;y++) for(let x=0;x<spec.width;x++) {
      const i=y*spec.width+x;
      if(source[i]) continue;
      if((x>0&&source[i-1])||(x+1<spec.width&&source[i+1])||(y>0&&source[i-spec.width])||(y+1<spec.height&&source[i+spec.width])) pixels[i]=outline;
    }
  }
  return pixels;
}

export function renderEffect(input,{from=0,to=input?.frames}={}) {
  const spec={fps:12,seed:1,loop:false,dither:'bayer4',cleanup:true,...input};
  validate(spec);
  const layers=spec.layers.map(layer=>({id:layer.id,name:layer.name,visible:true,opacity:layer.opacity??1,blend:layer.blend??'normal'}));
  const frames=[];
  for(let frameIndex=from;frameIndex<to;frameIndex++) {
    const pixels={};
    spec.layers.forEach((layer,layerIndex)=>{
      const heat=new Float32Array(spec.width*spec.height),coverage=new Float32Array(spec.width*spec.height);
      const t=spec.loop?((frameIndex%spec.frames)+spec.frames)%spec.frames/spec.frames:
        frameIndex/Math.max(1,spec.frames-1);
      for(const field of layer.fields??[]) for(let y=0;y<spec.height;y++) for(let x=0;x<spec.width;x++) {
        const sample=sampleField(field,x+0.5,y+0.5,t,{width:spec.width,height:spec.height,seed:spec.seed+layerIndex,loop:spec.loop});
        if(!sample) continue;
        const i=y*spec.width+x,blend=layer.blend==='add'?'add':'normal';
        heat[i]=blend==='add'?Math.min(1,heat[i]+sample.heat*sample.coverage):Math.max(heat[i],sample.heat);
        coverage[i]=blend==='add'?Math.min(1,coverage[i]+sample.coverage):Math.max(coverage[i],sample.coverage);
      }
      let liveParticles=0;
      for(const [emitterIndex,emitter] of (layer.emitters??[]).entries())
        liveParticles=rasterizeEmitter(heat,coverage,spec.width,spec.height,spec,emitter,frameIndex,layerIndex,emitterIndex,layer.blend??'normal',liveParticles);
      pixels[layer.id]=quantize(spec,layer,heat,coverage);
    });
    frames.push({name:`frame-${frameIndex}`,duration:durationFor(spec,frameIndex),pixels});
  }
  return {width:spec.width,height:spec.height,fps:spec.fps,layers,frames,
    tags:[{name:'effect',from:0,to:spec.frames-1,loop:spec.loop?'forward':'once'}],
    pivot:spec.pivot??{x:0.5,y:0.5},palette:themeRamp(spec.theme,spec.palette)};
}
