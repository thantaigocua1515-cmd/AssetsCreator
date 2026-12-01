import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PNG } from 'pngjs';
import { effectProject, presetInfo, presetNames, presetSpec, themeNames, themeRamp, THEMES, renderEffect } from '../src/vfx/index.js';
import { AssetError } from './errors.mjs';
import { changeProject, createProject, enforceBudget, getProject } from './store.mjs';
import { summary } from './project-ops.mjs';
import { composite, raster, rgba } from './composite.mjs';
import { persistFile, writeAtlas } from './export.mjs';
import { allocate } from './preview.mjs';
import { slug } from './filenames.mjs';
import { paletteFor } from './palette.mjs';
import * as s from './schema.mjs';

const color=s.colorHex.transform(s.normalizeColor);
const point=z.number().min(0).max(1);
const range=z.tuple([z.number().finite(),z.number().finite()]);
const positiveRange=z.tuple([z.number().positive().max(120),z.number().positive().max(120)]);
const positiveSize=z.tuple([z.number().positive().max(512),z.number().positive().max(512)]);
const shape=z.object({type:z.enum(['point','circle','ring','line','cone','box']),x:point.default(0.5),y:point.default(0.5),
  x2:point.optional(),y2:point.optional(),radius:z.number().min(0).max(1).optional(),width:point.optional(),height:point.optional(),
  angle:z.number().finite().optional(),spread:z.number().min(0).max(360).optional()});
const childEmitter=z.object({
  life:positiveRange.default([2,4]),speed:range.default([1,2]),direction:z.number().finite().default(0),
  spread:z.number().min(0).max(360).default(0),gravity:z.object({x:z.number().finite(),y:z.number().finite()}).optional(),
  drag:z.number().min(0).max(1).optional(),turbulence:z.object({strength:z.number().finite(),scale:z.number().positive()}).optional(),
  sizeJitter:z.number().min(0).max(1).optional(),size:positiveSize.default([1,1]),alpha:range.default([1,0]),
  heat:range.default([0.3,0.9]),particle:z.enum(['pixel','circle','square','diamond','star','streak','spark','ring','blob']).default('pixel'),
  stretch:z.number().min(0).max(20).optional(),trail:z.number().int().min(0).max(8).optional(),spin:z.number().finite().optional(),
});
const emitter=z.object({
  shape:shape.default({type:'point',x:0.5,y:0.5}),burst:z.array(z.object({count:z.number().int().min(1).max(20000),at:point})).max(120).optional(),
  rate:z.number().min(0).max(200).optional(),window:z.tuple([point,point]).optional(),life:positiveRange.default([3,6]),
  speed:range.default([1,3]), direction:z.number().finite().default(0),spread:z.number().min(0).max(360).default(0),radial:z.boolean().optional(),
  gravity:z.object({x:z.number().finite(),y:z.number().finite()}).optional(),drag:z.number().min(0).max(1).optional(),
  turbulence:z.object({strength:z.number().finite(),scale:z.number().positive()}).optional(),
  sizeJitter:z.number().min(0).max(1).optional(),size:positiveSize.default([1,2]),alpha:range.default([1,0]),heat:range.default([0.3,0.9]),particle:z.enum(['pixel','circle','square','diamond','star','streak','spark','ring','blob']).default('pixel'),
  sub:z.object({on:z.literal('death').default('death'),count:z.number().int().min(1).max(20000),emitter:childEmitter}).optional(),
  stretch:z.number().min(0).max(20).optional(),trail:z.number().int().min(0).max(8).optional(),spin:z.number().finite().optional(),
}).passthrough();
const field=z.object({type:z.enum(['shockwave','flash','lightning','beam','slash','fire','smoke','vortex','shield','aura','pillar','circle-glyph','splash']),
  x:point.default(0.5),y:point.default(0.5),window:z.tuple([point,point]).optional(),radius:z.number().min(0).max(4).optional(),
  thickness:z.number().min(0).max(4).optional(),width:z.number().min(0).max(4).optional(),height:z.number().min(0).max(4).optional(),
  length:z.number().min(0).max(8).optional(),segments:z.number().int().min(2).max(32).optional(),tongues:z.number().int().min(1).max(16).optional(),
  angle:z.number().finite().optional(),sweep:z.number().min(0).max(360).optional(),
  distort:z.number().min(0).max(1).optional(),opacity:point.optional(),heat:point.optional(),
  arms:z.number().int().min(1).max(32).optional(),marks:z.number().int().min(1).max(32).optional(),
  drops:z.number().int().min(1).max(32).optional(),branches:z.number().int().min(0).max(32).optional(),seed:z.number().int().optional(),
}).passthrough();
const layer=z.object({id:z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/),name:z.string().min(1),blend:z.enum(['normal','add']).default('normal'),
  opacity:z.number().min(0).max(1).default(1),ramp:z.union([z.enum(['theme','glow','smoke']),z.array(color).min(2).max(16)]).optional(),
  emitters:z.array(emitter).max(64).optional(),fields:z.array(field).max(64).optional()});
export const effectSpecSchema=z.object({
  width:z.number().int().min(8).max(512),height:z.number().int().min(8).max(512),frames:z.number().int().min(1).max(120),
  fps:z.number().int().min(1).max(60).default(12),seed:z.number().int().default(1),loop:z.boolean().default(false),
  theme:z.enum(themeNames).optional(),palette:z.array(color).min(2).max(16).optional(),
  timing:z.union([z.enum(['linear','impact']),z.array(z.number().int().min(10).max(10000))]).optional(),
  dither:z.enum(['none','bayer4']).default('none'),outline:color.nullable().default(null),cleanup:z.boolean().default(true),
  pivot:z.object({x:point,y:point}).default({x:0.5,y:0.5}),layers:z.array(layer).min(1).max(8),
}).superRefine((spec,ctx)=>{
  if(spec.width*spec.height*spec.frames*spec.layers.length>8_388_608) ctx.addIssue({code:'custom',message:'EffectSpec exceeds the 8,388,608-cell raster budget.'});
  if(Array.isArray(spec.timing)&&spec.timing.length!==spec.frames) ctx.addIssue({code:'custom',message:'timing must contain one duration per frame.'});
  if(new Set(spec.layers.map(layer=>layer.id)).size!==spec.layers.length) ctx.addIssue({code:'custom',path:['layers'],message:'EffectSpec layer ids must be unique.'});
});

export function parseEffectSpec(value) {
  const parsed=effectSpecSchema.safeParse(value);
  if(!parsed.success) {
    const oversized=parsed.error.issues.some(issue=>issue.message.includes('8,388,608-cell'));
    throw new AssetError(oversized?'LIMIT_EXCEEDED':'INVALID_INPUT',parsed.error.issues[0].message,
      {issues:parsed.error.issues.slice(0,12).map(issue=>({path:issue.path.map(String),message:issue.message}))});
  }
  return parsed.data;
}

const save=async(project)=>summary(await createProject(project));
function engineCall(action) {
  try { return action(); }
  catch(error) {
    if(error?.code==='LIMIT_EXCEEDED'||error?.code==='INVALID_INPUT') throw new AssetError(error.code,error.message);
    throw error;
  }
}
export async function generateVfx(args) {
  const spec=presetSpec(args.preset,{...args,palette:args.palette===undefined?undefined:paletteFor(args.palette)});
  return save(engineCall(()=>effectProject(spec,args.name||args.preset)));
}
export async function simulateParticles(args) {
  const spec=parseEffectSpec(args.spec);
  return save(engineCall(()=>effectProject(spec,args.name||'Simulated VFX')));
}

export async function composeVfx(args) {
  enforceBudget(args.width,args.height,args.frames,1);
  const items=args.items.map((item,index)=>{
    const spec=item.spec?parseEffectSpec(item.spec):presetSpec(item.preset,{...item.params,width:args.width,height:args.height,frames:Math.max(1,args.frames-item.offset)});
    const adjusted={...spec,width:args.width,height:args.height,frames:Math.max(1,Math.min(spec.frames,args.frames-item.offset||1))};
    const rendered=engineCall(()=>renderEffect(adjusted));
    return {item,index,spec:adjusted,rendered,layers:rendered.layers.map(layer=>({...layer,id:`i${index}-${layer.id}`,name:`${index+1} ${layer.name}`}))};
  });
  const layers=items.flatMap(entry=>entry.layers);
  if(layers.length>24) throw new AssetError('LIMIT_EXCEEDED','Compositions may contain at most 24 project layers.');
  enforceBudget(args.width,args.height,args.frames,layers.length);
  const frames=Array.from({length:args.frames},(_,i)=>{
    const pixels={};
    for(const entry of items) for(let li=0;li<entry.layers.length;li++) {
      const layer=entry.layers[li],raster=Array(args.width*args.height).fill(null),local=i-entry.item.offset;
      if(local>=0&&local<entry.rendered.frames.length) {
        const source=entry.rendered.frames[local].pixels[entry.rendered.layers[li].id];
        const ox=entry.item.x??0,oy=entry.item.y??0;
        for(let y=0;y<args.height;y++) for(let x=0;x<args.width;x++) {
          const sx=x-ox,sy=y-oy;
          if(sx>=0&&sx<args.width&&sy>=0&&sy<args.height) raster[y*args.width+x]=source[sy*args.width+sx];
        }
      }
      pixels[layer.id]=raster;
    }
    return {id:`compose-${i}`,name:`frame-${i}`,duration:Math.round(1000/(args.fps??12)),pixels};
  });
  const singleUnshifted=items.length===1&&items[0].item.offset===0&&!items[0].item.x&&!items[0].item.y;
  const singleSpec=singleUnshifted?{...items[0].spec,layers:items[0].spec.layers.map(layer=>({...layer,id:`i0-${layer.id}`}))}:undefined;
  return save({name:args.name||'Composed VFX',width:args.width,height:args.height,fps:args.fps??12,kind:'vfx',layers,frames,
    tags:[{name:'effect',from:0,to:args.frames-1,loop:'once'},
    ],game:{vfx:{...(singleSpec?{spec:singleSpec}:{}),compose:{items:args.items}}}});
}

function specRamp(spec,layer) {
  if(Array.isArray(layer.ramp)) return layer.ramp.map(s.normalizeColor);
  const theme=THEMES[spec.theme]||THEMES.fire;
  if(layer.ramp==='glow') return theme.glow;
  if(layer.ramp==='smoke') return theme.smoke;
  return themeRamp(spec.theme,spec.palette);
}

function layerColorMap(oldRamp,newRamp,outline) {
  const map=new Map(),outlineRgb=outline?s.normalizeColor(outline).slice(0,7):null;
  for(let index=0;index<oldRamp.length;index++) {
    const source=s.normalizeColor(oldRamp[index]),from=source.slice(0,7);
    if(from===outlineRgb) continue;
    const targetIndex=oldRamp.length<2?0:Math.round(index*(newRamp.length-1)/(oldRamp.length-1));
    map.set(from,{color:s.normalizeColor(newRamp[targetIndex]),sourceAlpha:parseInt(source.slice(7,9),16)||255});
  }
  return map;
}

export async function recolorVfx(args) {
  let changed;
  const record=await changeProject(args.revision,project=>{
    const oldSpec=project.game?.vfx?.spec;
    const palette=args.palette?.map(s.normalizeColor)??(args.theme?themeRamp(args.theme):themeRamp(oldSpec?.theme,oldSpec?.palette));
    if(oldSpec) {
      const spec={
        ...oldSpec,
        ...(args.theme?{theme:args.theme,palette:undefined}:{}),
        ...(args.palette?{palette}:{}),
        layers:oldSpec.layers.map(layer=>Array.isArray(layer.ramp)?{...layer,ramp:palette}:layer),
      };
      const newTheme=THEMES[spec.theme]||THEMES.fire;
      for(const oldLayer of oldSpec.layers) {
        if(!project.layers.some(layer=>layer.id===oldLayer.id)) continue;
        const oldRamp=specRamp(oldSpec,oldLayer);
        const newRamp=oldLayer.ramp==='glow'?newTheme.glow:oldLayer.ramp==='smoke'?newTheme.smoke:palette;
        const map=layerColorMap(oldRamp,newRamp,oldSpec.outline);
        for(const frame of project.frames) {
          const pixels=frame.pixels[oldLayer.id];
          if(!pixels) continue;
          for(let index=0;index<pixels.length;index++) {
            const color=pixels[index];
            if(!color) continue;
            const target=map.get(color.slice(0,7).toLowerCase());
            if(target) {
              const oldAlpha=color.length===9?parseInt(color.slice(7,9),16):255;
              const targetAlpha=parseInt(target.color.slice(7,9),16);
              const alpha=Math.min(255,Math.round(oldAlpha*targetAlpha/target.sourceAlpha)).toString(16).padStart(2,'0');
              pixels[index]=target.color.slice(0,7)+alpha;
            }
          }
        }
      }
      project.game.vfx.spec=spec;
      project.palette=themeRamp(spec.theme,spec.palette);
    } else {
      const palette=args.palette?.map(s.normalizeColor)??themeRamp(args.theme);
      for(const frame of project.frames) for(const pixels of Object.values(frame.pixels)) for(let i=0;i<pixels.length;i++) {
        const color=pixels[i];
        if(!color) continue;
        const rgb=color.slice(1,7).match(/../g).map(v=>parseInt(v,16));
        const rank=(rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722)/255;
        const index=Math.min(palette.length-1,Math.floor(rank*palette.length));
        pixels[i]=palette[index].slice(0,7)+color.slice(7,9);
      }
      project.palette=palette;
    }
    changed={theme:args.theme??null,palette:args.palette??null};
    return project;
  },args.projectId);
  return {projectId:record.projectId,revision:record.revision,changed};
}

export async function makeVfxLoop(args) {
  let changed;
  const record=await changeProject(args.revision,project=>{
    const n=args.crossfade,frameCount=project.frames.length,last=frameCount-n-1;
    if(n<1||n>Math.floor(frameCount/2)||frameCount-n<2)
      throw new AssetError('INVALID_ARGUMENT','crossfade must be between 1 and half the frame count and leave at least two frames.');
    const bayer=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
    for(let i=0;i<n;i++) {
      const t=(i+1)/(n+1),head=project.frames[i].pixels,tail=project.frames[frameCount-n+i].pixels;
      for(const layer of project.layers) {
        const a=head[layer.id],b=tail[layer.id];
        for(let p=0;p<a.length;p++) {
          const threshold=(bayer[((Math.floor(p/project.width)%4)*4+p%project.width)%16]+0.5)/16;
          a[p]=threshold<t?a[p]:b[p];
        }
      }
    }
    project.frames.splice(frameCount-n,n);
    project.tags=(project.tags??[]).flatMap(tag=>{
      if(tag.name==='effect') return {...tag,from:0,to:last,loop:'forward'};
      if((tag.from??0)>last) return [];
      return (tag.to??last)>last?[{...tag,to:last}]:[tag];
    });
    if(!project.tags.some(tag=>tag.name==='effect')) project.tags.push({name:'effect',from:0,to:last,loop:'forward'});
    if(project.game?.vfx?.spec) {
      project.game.vfx.spec.loop=true;
      project.game.vfx.spec.frames=project.frames.length;
      if(Array.isArray(project.game.vfx.spec.timing))
        project.game.vfx.spec.timing=project.frames.map(frame=>frame.duration??Math.round(1000/project.fps));
    }
    changed={crossfade:n,frames:project.frames.length};
    return project;
  },args.projectId);
  return {projectId:record.projectId,revision:record.revision,changed};
}

export function previewVfx(project,args) {
  const backgrounds=args.backgrounds??['dark','light'];
  const scale=args.scale??3,columns=Math.ceil(Math.sqrt(project.frames.length)),rows=Math.ceil(project.frames.length/columns);
  const width=project.width*scale*columns,height=project.height*scale*rows;
  const sheet=allocate(width,height*backgrounds.length);
  const bg={dark:'#101114',light:'#e5e6ec',checker:'#737782'};
  for(let row=0;row<backgrounds.length;row++) {
    const color=rgba(bg[backgrounds[row]]);
    for(let fi=0;fi<project.frames.length;fi++) {
      const frame=raster(project,fi),ox=(fi%columns)*project.width*scale,oy=(row*rows+Math.floor(fi/columns))*project.height*scale;
      for(let y=0;y<project.height;y++) for(let x=0;x<project.width;x++) {
        const src=(y*project.width+x)*4;
        for(let sy=0;sy<scale;sy++) for(let sx=0;sx<scale;sx++) {
          const dest=((oy+y*scale+sy)*width+ox+x*scale+sx)*4;
          const background=backgrounds[row]==='checker'&&((Math.floor(x/4)+Math.floor(y/4))%2)?rgba('#555860'):color;
          sheet.data.set(background,dest);
          composite(sheet.data,dest,frame.data.subarray(src,src+4));
        }
      }
    }
  }
  return {value:{width:sheet.width,height:sheet.height,mime:'image/png'},extra:[{type:'image',mimeType:'image/png',data:PNG.sync.write(sheet).toString('base64')}]};
}

export async function exportVfx(project,args,origin,projectId,revision) {
  const base=slug(project.name,projectId)+'-r'+revision+'-'+randomUUID().slice(0,8);
  const groups=[...new Set(project.layers.map(layer=>layer.blend||'normal'))],atlases={},files=[];
  const columns=Math.max(1,Math.ceil(Math.sqrt(project.frames.length)));
  for(const blend of groups) {
    const id=groups.length===1?base:`${base}_${blend}`;
    const ids=project.layers.filter(layer=>(layer.blend||'normal')===blend).map(layer=>layer.id);
    const result=await writeAtlas(project.frames.map((frame,index)=>({
      image:raster(project,index,ids),name:frame.name||`frame-${index}`,duration:frame.duration,
    })),id,columns,0,origin);
    atlases[blend]={id,png:result.png,layout:result.layout};
    files.push(...result.files);
  }
  const spec=project.game?.vfx?.spec;
  const manifest={name:project.name,width:project.width,height:project.height,fps:project.fps,loop:(project.tags||[]).some(tag=>tag.loop==='forward'),
    pivot:project.pivot||{x:0.5,y:0.5},tags:project.tags||[],layers:project.layers.map(layer=>({id:layer.id,name:layer.name,blend:layer.blend||'normal',opacity:layer.opacity,atlas:atlases[layer.blend||'normal']?.id})),
    atlases:Object.fromEntries(Object.entries(atlases).map(([blend,value])=>[blend,{name:value.id+'.png',frames:value.layout.frames}])),
    frames:project.frames.map((frame,index)=>({index,name:frame.name||`frame-${index}`,duration:frame.duration||Math.round(1000/project.fps)})),
    ...(spec?{spec}:{}),compose:project.game?.vfx?.compose};
  const jsonFile=await persistFile(`${base}.vfx.json`,JSON.stringify(manifest,null,2),'application/json',origin);
  files.push(jsonFile);
  if(args.engine==='godot') {
    const frameCount=groups.reduce((sum,blend)=>sum+atlases[blend].layout.frames.length,0);
    const scene=[`[gd_scene load_steps=${groups.length*2+frameCount+2} format=3]`];
    groups.forEach((blend,index)=>scene.push(`[ext_resource type="Texture2D" path="res://${atlases[blend].id}.png" id="${index+1}"]`));
    if(groups.includes('add')) scene.push('[sub_resource type="CanvasItemMaterial" id="AddMaterial"]','blend_mode = 1');
      groups.forEach((blend,index)=>{
      const frames=atlases[blend].layout.frames;
      frames.forEach((frame,frameIndex)=>scene.push(`[sub_resource type="AtlasTexture" id="${blend}_${frameIndex}"]`,
        `atlas = ExtResource("${index+1}")`,`region = Rect2(${frame.x}, ${frame.y}, ${frame.w}, ${frame.h})`));
      const animated=frames.map((frame,frameIndex)=>{
        const frameMs=frame.duration??1000/project.fps;
        const duration=Number((frameMs*project.fps/1000).toFixed(3));
        const durationText=duration.toFixed(3).replace(/0+$/,'').replace(/\.$/,'.0');
        return `{"duration": ${durationText}, "texture": SubResource("${blend}_${frameIndex}")}`;
      }).join(', ');
      scene.push(`[sub_resource type="SpriteFrames" id="Frames_${blend}"]`,
        `animations = [{ "frames": [${animated}], "loop": ${manifest.loop}, "name": &"default", "speed": ${project.fps}.0 }]`);
    });
    scene.push('[node name="VFX" type="Node2D"]');
    groups.forEach((blend,index)=>{
      scene.push(`[node name="${blend}" type="AnimatedSprite2D" parent="."]`,`sprite_frames = SubResource("Frames_${blend}")`,`animation = &"default"`,`playing = true`);
      if(blend==='add') scene.push('material = SubResource("AddMaterial")');
    });
    files.push(await persistFile(`${base}.tscn`,scene.join('\n'),'text/plain',origin));
    if(spec?.layers?.some(layer=>layer.emitters?.length)) {
      const particles=['[gd_scene load_steps=1 format=3]','[node name="VFXParticles" type="Node2D"]'];
      spec.layers.flatMap(layer=>(layer.emitters||[]).map((item,index)=>({layer,item,index}))).forEach(({layer,item,index})=>{
        particles.push(`[node name="${layer.id}_particle_${index}" type="CPUParticles2D" parent="."]`,
          `amount = ${item.rate||item.burst?.reduce((sum,b)=>sum+b.count,0)||16}`,`lifetime = ${Math.max(...(item.life||[4,4]))/spec.fps}`,
          `direction = Vector2(${Math.cos((item.direction||0)*Math.PI/180).toFixed(3)}, ${Math.sin((item.direction||0)*Math.PI/180).toFixed(3)})`,
          `initial_velocity_min = ${(item.speed?.[0]||0)*spec.fps}`,`initial_velocity_max = ${(item.speed?.[1]||0)*spec.fps}`);
      });
      files.push(await persistFile(`${base}_particles.tscn`,particles.join('\n'),'text/plain',origin));
    }
  } else if(args.engine==='phaser3') {
    const emitters=(spec?.layers||[]).flatMap(layer=>(layer.emitters||[]).map(item=>({
      layer:layer.name,blendMode:layer.blend==='add'?'ADD':'NORMAL',quantity:item.burst?.reduce((sum,b)=>sum+b.count,0)||item.rate||0,
      lifespan:{min:(item.life?.[0]||1)*1000/(spec.fps||12),max:(item.life?.[1]||1)*1000/(spec.fps||12)},
      speed:{min:(item.speed?.[0]||0)*(spec.fps||12),max:(item.speed?.[1]||0)*(spec.fps||12)},
      scale:{start:item.size?.[0]||1,end:item.size?.[1]||0},
    })));
    const anims=Object.fromEntries(groups.map(blend=>{
      const atlas=atlases[blend];
      return [blend,{key:atlas.id,frames:atlas.layout.frames.map((frame,index)=>({key:atlas.id,frame:frame.name||`frame-${index}`})),
        frameRate:project.fps,repeat:manifest.loop?-1:0}];
    }));
    files.push(await persistFile(`${base}.phaser3.json`,JSON.stringify({atlases,anims,blendMode:groups.includes('add')?'ADD':'NORMAL',emitters},null,2),'application/json',origin));
  } else if(args.engine==='unity') {
    const atlasMetadata=Object.fromEntries(Object.entries(atlases).map(([blend,value])=>[blend,{
      texture:value.id+'.png',slices:value.layout.frames.map((frame,index)=>({name:frame.name||`frame-${index}`,index,
        rect:{x:frame.x,y:frame.y,width:frame.w,height:frame.h}})),
    }]));
    const emitters=(spec?.layers||[]).flatMap(layer=>(layer.emitters||[]).map((item,index)=>({layer:layer.id,index,blend:layer.blend||'normal',...item})));
    files.push(await persistFile(`${base}.unity.json`,JSON.stringify({texture:Object.values(atlasMetadata)[0]?.texture??base+'.png',
      atlases:atlasMetadata,pixelsPerUnit:project.width,pivot:manifest.pivot,
      slices:Object.values(atlasMetadata)[0]?.slices||[],blendHint:groups.includes('add')?'Additive':'Alpha',emitters},null,2),'application/json',origin));
  }
  return {files};
}

export const vfxThemes=themeNames.map(name=>({name,ramp:themeRamp(name),glow:THEMES[name].glow,smoke:THEMES[name].smoke}));
export { presetInfo };
