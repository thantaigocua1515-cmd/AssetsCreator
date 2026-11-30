import { z } from 'zod';
import { autoRig, posedBones, segmentDistance } from '../src/rig.js';
import { blank } from '../src/project.js';
import { AssetError } from './errors.mjs';
import { frameIndex, insertFrame, operation, operations } from './project-ops.mjs';
import { raster } from './composite.mjs';
import { enforceBudget } from './store.mjs';
import * as s from './schema.mjs';

export function fitRig(project,frame,preset='body') {
  const index=frameIndex(project,frame), image=raster(project,index);
  const opaque=(x,y)=>image.data[(y*image.width+x)*4+3]>0;
  if (!image.data.some((value,i)=>(i&3)===3 && value>0)) throw new AssetError('EMPTY_FRAME','Cannot rig an empty frame.');
  return { width:image.width,height:image.height,bones:autoRig(image.width,image.height,opaque,preset) };
}

operation('auto_rig_sprite','Save Sprite Rig','Fit and save a bone layout in a project batch.',
  {frame:s.ref.default(0),preset:z.enum(['body','humanoid']).default('body'),save:z.literal(true).default(true)},(project,args)=>{
    const fit=fitRig(project,args.frame,args.preset);
    project.rig={sourceFrame:project.frames[frameIndex(project,args.frame)].id,bones:fit.bones};
    return fit;
  },false);

const boneTransform=z.object({
  rotate:z.number().min(-360).max(360).default(0),
  translate:z.union([s.point,z.tuple([z.number(),z.number()])]).optional(),
});
function pose(project,source,rest,transforms) {
  if (project.width*project.height*project.layers.length>1_048_576) throw new AssetError('LIMIT_EXCEEDED','Pose a smaller project or resize the source frame.');
  const angles={}, translations={};
  for (const [id,options] of Object.entries(transforms)) {
    if (!rest.some(bone=>bone.id===id)) throw new AssetError('INVALID_ARGUMENT',`Unknown bone: ${id}`);
    angles[id]=options.rotate || 0;
    if (options.translate) translations[id]=Array.isArray(options.translate) ? options.translate : [options.translate.x,options.translate.y];
  }
  const skeleton=posedBones(rest,angles,translations);
  const owners=new Int32Array(project.width*project.height);
  for (let i=0;i<owners.length;i++) {
    const x=i%project.width+0.5,y=Math.floor(i/project.width)+0.5;
    let nearest=0,distance=Infinity;
    for (let b=0;b<rest.length;b++) {
      const candidate=segmentDistance(x,y,rest[b]);
      if (candidate<distance) { nearest=b;distance=candidate; }
    }
    owners[i]=nearest;
  }
  const parentIndices=rest.map(bone=>rest.findIndex(candidate=>candidate.id===bone.parent));
  const jointRadius=Math.max(1.5,Math.round(project.height*0.08));
  const sourceIndex=(x,y,b)=>{
    const posed=skeleton[b],dx=x+0.5-posed.start[0],dy=y+0.5-posed.start[1];
    const cos=Math.cos(posed.rotation),sin=Math.sin(posed.rotation);
    const sx=Math.floor(rest[b].start[0]+dx*cos+dy*sin);
    const sy=Math.floor(rest[b].start[1]-dx*sin+dy*cos);
    return sx<0 || sy<0 || sx>=project.width || sy>=project.height ? -1 : sy*project.width+sx;
  };
  const targets=Object.fromEntries(project.layers.map(layer=>[layer.id,blank(project.width,project.height)]));
  for (const layer of project.layers) {
    const target=targets[layer.id];
    const pixels=source.pixels[layer.id];
    for (let ty=0;ty<project.height;ty++) for (let tx=0;tx<project.width;tx++) {
      const targetIndex=ty*project.width+tx;
      for (let b=0;b<rest.length;b++) {
        const source=sourceIndex(tx,ty,b);
        if (source>=0 && pixels[source]!==null && owners[source]===b) target[targetIndex]=pixels[source];
      }
    }
  }
  const bridgeable=new Uint8Array(project.width*project.height);
  for (let i=0;i<bridgeable.length;i++) {
    bridgeable[i]=Number(project.layers.every(layer=>targets[layer.id][i]===null));
  }
  for (const layer of project.layers) {
    const target=targets[layer.id];
    const pixels=source.pixels[layer.id];
    for (let ty=0;ty<project.height;ty++) for (let tx=0;tx<project.width;tx++) {
      const targetIndex=ty*project.width+tx;
      if (!bridgeable[targetIndex]) continue;
      for (let b=0;b<rest.length;b++) {
        const parent=parentIndices[b];
        if (parent<0) continue;
        const posed=skeleton[b];
        const posedParent=skeleton[parent];
        const restParent=rest[parent],offsetX=rest[b].start[0]-restParent.end[0],offsetY=rest[b].start[1]-restParent.end[1];
        const parentCos=Math.cos(posedParent.rotation),parentSin=Math.sin(posedParent.rotation);
        const attachedX=posedParent.end[0]+offsetX*parentCos-offsetY*parentSin;
        const attachedY=posedParent.end[1]+offsetX*parentSin+offsetY*parentCos;
        if (Math.hypot(posed.start[0]-attachedX,posed.start[1]-attachedY)>1) continue;
        if (Math.hypot(tx+0.5-posed.start[0],ty+0.5-posed.start[1])>jointRadius) continue;
        const source=sourceIndex(tx,ty,b);
        if (source<0 || pixels[source]===null || (owners[source]!==b && owners[source]!==parent)) continue;
        target[targetIndex]=pixels[source];
        break;
      }
    }
  }
  return targets;
}

operation('pose_from_rig','Pose Saved Rig','Transform saved bones and paint the posed result into a frame.',
  {sourceFrame:s.ref,bones:z.record(s.id,boneTransform),toFrame:z.union([s.ref,z.literal('new')]).default('new')},(project,args)=>{
    if (!project.rig) throw new AssetError('INVALID_ARGUMENT','Save a rig with auto_rig_sprite first.');
    const source=project.frames[frameIndex(project,args.sourceFrame)];
    const pixels=pose(project,source,project.rig.bones,args.bones,args.clip);
    const index=args.toFrame==='new' ? insertFrame(project,{duplicate:source.id}).index : frameIndex(project,args.toFrame);
    project.frames[index].pixels=pixels;
    return { frameId:project.frames[index].id,index };
  });

function animationPose(preset,i,count,head) {
  const phase=i/count*2*Math.PI, wave=Math.sin(phase), cosine=Math.cos(phase), amount=count===1 ? 0 : i/(count-1);
  if (preset==='idle-bob') return { root:{translate:[0,-Math.round((1+wave)*0.03*head)]},head:{rotate:wave*3} };
  if (preset==='jump') return { root:{translate:[0,-Math.round(Math.sin(amount*Math.PI)*head*0.22)]},head:{rotate:wave*8} };
  if (preset==='death-fall') return { root:{rotate:amount*75,translate:[0,amount*head*0.1]} };
  if (preset==='attack-slash') return { root:{rotate:wave*12},'arm-r':{rotate:-65*wave},'forearm-r':{rotate:20*wave} };
  const angle=cosine*(preset==='run' ? 42 : 24);
  return { root:{translate:[0,-Math.round((1-Math.abs(cosine))*head*0.06)]},'leg-l':{rotate:angle},'leg-r':{rotate:-angle},
    'arm-l':{rotate:-angle*0.6},'arm-r':{rotate:angle*0.6},'shin-r':{rotate:Math.max(0,angle)},'shin-l':{rotate:Math.max(0,-angle)} };
}

operation('generate_animation','Generate Sprite Animation','Append a procedural animation derived from a source sprite.',
  {sourceFrame:s.ref,preset:z.enum(['idle-bob','walk','run','attack-slash','hurt-flash','death-fall','jump']),frames:z.number().int().min(1).max(60),tag:s.name},(project,args)=>{
    const index=frameIndex(project,args.sourceFrame), source=project.frames[index];
    const rest=project.rig?.bones || fitRig(project,args.sourceFrame,'humanoid').bones;
    const start=project.frames.length;
    enforceBudget(project.width,project.height,start+args.frames,project.layers.length);
    const keys=new Set(rest.map(bone=>bone.id)), frameIds=[];
    for (let i=0;i<args.frames;i++) {
      const frame=insertFrame(project,{duplicate:source.id,name:`${args.tag}-${i}`});
      if (args.preset==='hurt-flash') {
        if (i%2) for (const pixels of Object.values(project.frames[frame.index].pixels)) {
          pixels.forEach((color,i)=>{if(color) pixels[i]='#ffffff'+color.slice(-2);});
        }
      } else {
        const parts=animationPose(args.preset,i,args.frames,project.height);
        const transforms=Object.fromEntries(Object.entries(parts).filter(([id])=>keys.has(id)));
        project.frames[frame.index].pixels=pose(project,source,rest,transforms);
      }
      frameIds.push(frame.frameId);
    }
    operations.get('set_tag').run(project,{name:args.tag,from:start,to:project.frames.length-1,
      loop:['jump','attack-slash','hurt-flash','death-fall'].includes(args.preset) ? 'once' : 'forward'});
    return { frameIds,tag:args.tag };
  },false);

operation('set_frame_metadata','Set Frame Metadata','Save a normalized pivot, collision boxes, and attachment points.',
  {frame:s.ref,...s.frameMeta.shape},(project,args)=>{
    const frame=project.frames[frameIndex(project,args.frame)];
    const changed={frameId:frame.id};
    for (const key of ['pivot','hitboxes','points']) if (args[key]!==undefined) frame[key]=changed[key]=args[key];
    return changed;
  },false);
