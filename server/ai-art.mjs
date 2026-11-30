import sharp from 'sharp';
import { PNG } from 'pngjs';
import { newProject } from '../src/project.js';
import { AssetError } from './errors.mjs';
import { createProject, changeProject, Conflict, getProject } from './store.mjs';
import { frameIndex, layerIndex, summary } from './project-ops.mjs';
import { hex, raster } from './composite.mjs';
import { imagePalette, paletteFor, quantizeRaster } from './palette.mjs';
import { sourceBytes } from './media.mjs';

async function requestImage(route,body,json=false) {
  const key=process.env.ASSETSTUDIO_AI_API_KEY;
  if (!key) throw new AssetError('NOT_CONFIGURED','Set ASSETSTUDIO_AI_API_KEY to use optional AI image tools.',{missing:['ASSETSTUDIO_AI_API_KEY']});
  try {
    const response=await fetch('https://api.openai.com/v1/images/'+route,{
      method:'POST',headers:{ Authorization:'Bearer '+key,...(json && {'Content-Type':'application/json'}) },
      body:json ? JSON.stringify(body) : body,signal:AbortSignal.timeout(50_000),
    });
    if (response.status===429) throw new AssetError('RATE_LIMITED','The image provider rate limit was reached.');
    if (!response.ok) throw new AssetError('INTERNAL',`Image provider returned HTTP ${response.status}.`);
    const {data}=await response.json();
    if (typeof data?.[0]?.b64_json!=='string' || data[0].b64_json.length>40_000_000) {
      throw new AssetError('INVALID_FILE','The image provider did not return a usable PNG.');
    }
    return Buffer.from(data[0].b64_json,'base64');
  } catch(error) {
    if (error instanceof AssetError) throw error;
    throw new AssetError('INTERNAL','The image provider could not be reached.');
  }
}

const model=()=>process.env.ASSETSTUDIO_IMAGE_MODEL || 'gpt-image-1.5';
const artPrompt='Produce clean pixel art with readable silhouettes, distinct color clusters, and transparent background. ';
const MAX=16_777_216;

async function editImage(bytes,prompt,mask) {
  const form=new FormData();
  form.set('model',model());
  form.set('size','1024x1024');
  form.set('background','transparent');
  form.set('prompt',prompt);
  form.set('image',new Blob([bytes],{type:'image/png'}),'image.png');
  if(mask) form.set('mask',new Blob([mask],{type:'image/png'}),'mask.png');
  return requestImage('edits',form);
}

async function editable(bytes,args) {
  const {width,height}=args;
  const data=await sharp(bytes,{limitInputPixels:MAX}).resize(width,height,{fit:'fill',kernel:'nearest'}).ensureAlpha().raw().toBuffer();
  const palette=args.palette ? paletteFor(args.palette) : imagePalette({data},args.colors);
  const project=newProject(args.name || 'AI Sprite',width,height);
  if (palette.length) project.palette=palette;
  const pixels=Array.from({length:width*height},(_,i)=>hex(data.subarray(i*4,i*4+4)));
  project.frames[0].pixels.base=quantizeRaster(pixels,width,height,palette);
  return summary(await createProject(project));
}

export async function generateSprite(args) {
  const bytes=await requestImage('generations',{
    model:model(),prompt:artPrompt+args.prompt,n:1,size:'1024x1024',background:'transparent',output_format:'png',
  },true);
  return editable(bytes,args);
}

export async function convertToArt(args) {
  if (!process.env.ASSETSTUDIO_AI_API_KEY) {
    throw new AssetError('NOT_CONFIGURED','Set ASSETSTUDIO_AI_API_KEY to use optional AI image tools.',{missing:['ASSETSTUDIO_AI_API_KEY']});
  }
  const source=await sourceBytes(args.file);
  let image;
  try {
    image=await sharp(source,{limitInputPixels:MAX}).resize(1024,1024,{fit:'contain',background:'#00000000'}).png().toBuffer();
  } catch {
    throw new AssetError('INVALID_FILE','AI conversion requires a PNG, JPEG, GIF, or WebP source.');
  }
  return editable(await editImage(image,artPrompt+(args.prompt || 'Preserve the main subject and composition.')),args);
}

export async function inpaint(args) {
  const current=await getProject(args.projectId);
  if (current.revision!==args.revision) throw new Conflict(current.revision);
  const {project}=current,index=frameIndex(project,args.frame),layer=project.layers[layerIndex(project,args.layer)];
  const left=Math.max(0,args.x),top=Math.max(0,args.y),right=Math.min(project.width,args.x+args.w),bottom=Math.min(project.height,args.y+args.h);
  if (right<=left || bottom<=top || (!args.clip && (left!==args.x || top!==args.y || right!==args.x+args.w || bottom!==args.y+args.h))) {
    throw new AssetError('OUT_OF_BOUNDS','The edit region is outside the canvas.');
  }
  const source=await sharp(PNG.sync.write(raster(project,index))).resize(1024,1024,{fit:'fill',kernel:'nearest'}).ensureAlpha().png().toBuffer();
  const mask=new PNG({width:1024,height:1024});mask.data.fill(255);
  for(let y=Math.floor(top*1024/project.height);y<Math.ceil(bottom*1024/project.height);y++) {
    for(let x=Math.floor(left*1024/project.width);x<Math.ceil(right*1024/project.width);x++) mask.data[(y*1024+x)*4+3]=0;
  }
  const bytes=await editImage(source,artPrompt+args.prompt,PNG.sync.write(mask));
  const pixels=await sharp(bytes,{limitInputPixels:MAX}).resize(project.width,project.height,{fit:'fill',kernel:'nearest'}).ensureAlpha().raw().toBuffer();
  const result=await changeProject(args.revision,next=>{
    const target=next.frames[index].pixels[layer.id];
    for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) {
      const i=y*project.width+x;
      target[i]=hex(pixels.subarray(i*4,i*4+4));
    }
    return next;
  },args.projectId);
  return {projectId:result.projectId,revision:result.revision,changed:{frameId:project.frames[index].id,layerId:layer.id}};
}
