import sharp from 'sharp';
import { PNG } from 'pngjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { newProject } from '../src/project.js';
import { AssetError } from './errors.mjs';
import { createProject, changeProject, Conflict, getProject } from './store.mjs';
import { frameIndex, layerIndex, summary } from './project-ops.mjs';
import { hex, raster } from './composite.mjs';
import { imagePalette, paletteFor, quantizeRaster } from './palette.mjs';
import { sourceBytes } from './media.mjs';

const MAX=16_777_216;
const FLOW_MAX_BYTES=24*1024*1024;
const FLOW_REFERENCE_MAX=1024*1024;
const FLOW_BACKGROUND={r:255,g:0,b:255};
const FLOW_BACKGROUND_PROMPT='Center the subject on a perfectly flat solid pure magenta (#FF00FF) background with no shadows, gradients, text or border.';
const artPrompt='Produce clean pixel art with readable silhouettes, distinct color clusters, and transparent background. ';

const flowUrl=()=>String(process.env.ASSETSTUDIO_FLOW_API_URL || '').trim().replace(/\/+$/,'');
function validFlowUrl() {
  try {
    const {protocol,hostname}=new URL(flowUrl());
    return protocol==='https:' || (protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(hostname));
  } catch { return false; }
}

export function aiConfig() {
  const requested=process.env.ASSETSTUDIO_AI_PROVIDER;
  const provider=requested==='flow' || (!requested && process.env.ASSETSTUDIO_FLOW_API_KEY) ? 'flow' : 'openai';
  const missing=provider==='flow'
    ? [...(!validFlowUrl() ? ['ASSETSTUDIO_FLOW_API_URL'] : []),
      ...(!process.env.ASSETSTUDIO_FLOW_API_KEY?.trim() ? ['ASSETSTUDIO_FLOW_API_KEY'] : [])]
    : (process.env.ASSETSTUDIO_AI_API_KEY ? [] : ['ASSETSTUDIO_AI_API_KEY']);
  return {provider,missing};
}

function requireAI() {
  const config=aiConfig();
  if (config.missing.length) {
    const message=config.provider==='flow'
      ? 'Set ASSETSTUDIO_FLOW_API_URL and ASSETSTUDIO_FLOW_API_KEY to use optional AI image tools; HTTPS is required except for localhost.'
      : 'Set ASSETSTUDIO_AI_API_KEY to use optional AI image tools.';
    throw new AssetError('NOT_CONFIGURED',message,{missing:config.missing});
  }
  return config;
}

function integerEnv(name,fallback,min=0) {
  const raw=process.env[name];
  if (raw===undefined || raw==='') return fallback;
  const value=Number(raw);
  return Number.isSafeInteger(value) && value>=min ? value : fallback;
}

function flowSettings() {
  return {
    url:flowUrl(),key:process.env.ASSETSTUDIO_FLOW_API_KEY.trim(),
    model:process.env.ASSETSTUDIO_FLOW_MODEL?.trim() || 'nano-banana-2.1',
    maxCredits:integerEnv('ASSETSTUDIO_FLOW_MAX_CREDITS',0),
    timeoutMs:integerEnv('ASSETSTUDIO_FLOW_TIMEOUT_MS',240_000,1),
    pollMs:integerEnv('ASSETSTUDIO_FLOW_POLL_MS',2_000,1),
  };
}

async function requestImage(route,body,json=false) {
  const config=requireAI();
  if (config.provider!=='openai') throw new AssetError('INTERNAL','The OpenAI image path was selected for another provider.');
  const key=process.env.ASSETSTUDIO_AI_API_KEY;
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

function flowErrorMessage(body,fallback) {
  if (typeof body?.error==='string' && body.error.trim()) return body.error;
  if (typeof body?.error?.message==='string' && body.error.message.trim()) return body.error.message;
  if (typeof body?.message==='string' && body.message.trim()) return body.message;
  return fallback;
}

function flowStatusError(response,body) {
  if (response.status===401 || response.status===403) return new AssetError('UPSTREAM_ERROR','flow-api rejected the API key');
  if (response.status===429) return new AssetError('RATE_LIMITED','The Flow image provider rate limit was reached.');
  if (response.status===422) return new AssetError('UPSTREAM_ERROR',flowErrorMessage(body,'flow-api rejected the image request.'));
  if (!response.ok) return new AssetError('UPSTREAM_ERROR',`flow-api returned HTTP ${response.status}.`);
}

async function responseJson(response) {
  try { return await response.json(); } catch { return null; }
}

async function flowFetch(url,options,deadline) {
  const remaining=deadline-Date.now();
  if (remaining<=0) throw new AssetError('UPSTREAM_ERROR','The flow-api request exceeded its configured timeout.');
  try {
    return await fetch(url,{...options,signal:AbortSignal.timeout(Math.min(60_000,remaining))});
  } catch {
    throw new AssetError('UPSTREAM_ERROR','The flow-api request could not be completed.');
  }
}

function stillRunning(jobId) {
  return new AssetError('UPSTREAM_ERROR','The Flow job is still running; do not resubmit it.',{jobId});
}

async function downloadFlowImage(url,settings,deadline) {
  let target;
  try {
    target=new URL(url,settings.url+'/');
    if (target.protocol!=='http:' && target.protocol!=='https:') throw new Error('Unexpected protocol');
  } catch {
    throw new AssetError('UPSTREAM_ERROR','flow-api returned an invalid image URL.');
  }
  const response=await flowFetch(target.href,{method:'GET',headers:{Authorization:'Bearer '+settings.key}},deadline);
  if (!response.ok) {
    const error=flowStatusError(response,await responseJson(response));
    throw error || new AssetError('UPSTREAM_ERROR',`flow-api returned HTTP ${response.status}.`);
  }
  const contentType=(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/png','image/jpeg','image/webp'].includes(contentType)) {
    throw new AssetError('INVALID_FILE','flow-api returned an unsupported image format.');
  }
  const length=Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length>FLOW_MAX_BYTES) {
    throw new AssetError('FILE_TOO_LARGE','flow-api returned an image larger than 24 MiB.');
  }
  let bytes;
  try { bytes=Buffer.from(await response.arrayBuffer()); }
  catch { throw new AssetError('UPSTREAM_ERROR','The flow-api image download could not be completed.'); }
  if (bytes.length>FLOW_MAX_BYTES) throw new AssetError('FILE_TOO_LARGE','flow-api returned an image larger than 24 MiB.');
  return bytes;
}

async function flowImage(prompt,referenceImage,startedAt) {
  const settings=flowSettings(),deadline=startedAt+settings.timeoutMs;
  const response=await flowFetch(`${settings.url}/v1/images/generations`,{
    method:'POST',headers:{Authorization:'Bearer '+settings.key,'Content-Type':'application/json'},
    body:JSON.stringify({
      model:settings.model,prompt:prompt.replace(', and transparent background.','.').trimEnd()+' '+FLOW_BACKGROUND_PROMPT,n:1,aspect_ratio:'1:1',
      max_credits:settings.maxCredits,wait:false,...(referenceImage && {reference_images:[referenceImage]}),
    }),
  },deadline);
  let body=await responseJson(response);
  const responseError=flowStatusError(response,body);
  if (responseError) throw responseError;
  if (response.status===200) {
    if (typeof body?.data?.[0]?.url!=='string') throw new AssetError('UPSTREAM_ERROR','flow-api did not return an image URL.');
    return downloadFlowImage(body.data[0].url,settings,deadline);
  }
  if (response.status!==202 || typeof body?.id!=='string' || !body.id) {
    throw new AssetError('UPSTREAM_ERROR','flow-api returned an unexpected image generation response.');
  }
  const jobId=body.id;
  while (Date.now()<deadline) {
    let jobResponse;
    try {
      jobResponse=await flowFetch(`${settings.url}/v1/jobs/${encodeURIComponent(jobId)}`,{
        method:'GET',headers:{Authorization:'Bearer '+settings.key},
      },deadline);
    } catch (error) {
      if (Date.now()>=deadline) throw stillRunning(jobId);
      throw error;
    }
    body=await responseJson(jobResponse);
    const jobError=flowStatusError(jobResponse,body);
    if (jobError) throw jobError;
    if (body?.status==='failed') {
      throw new AssetError('UPSTREAM_ERROR',flowErrorMessage(body,'The Flow image job failed.'));
    }
    if (body?.status==='succeeded') {
      if (typeof body?.outputs?.[0]?.url!=='string') throw new AssetError('UPSTREAM_ERROR','flow-api completed without an image URL.');
      return downloadFlowImage(body.outputs[0].url,settings,deadline);
    }
    const remaining=deadline-Date.now();
    if (remaining<=0) break;
    await sleep(Math.min(settings.pollMs,remaining));
  }
  throw stillRunning(jobId);
}

async function keyedFlowImage(bytes) {
  let image;
  try {
    image=await sharp(bytes,{limitInputPixels:MAX}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  } catch {
    throw new AssetError('INVALID_FILE','flow-api returned an invalid image.');
  }
  const {data,info}=image;
  const buckets=new Map();
  for (let y=0;y<info.height;y++) for (let x=0;x<info.width;x++) {
    if (x!==0 && y!==0 && x!==info.width-1 && y!==info.height-1) continue;
    const offset=(y*info.width+x)*4,r=data[offset],g=data[offset+1],b=data[offset+2];
    const key=`${r>>4},${g>>4},${b>>4}`;
    const bucket=buckets.get(key) || {count:0,r:0,g:0,b:0};
    bucket.count++;bucket.r+=r;bucket.g+=g;bucket.b+=b;
    buckets.set(key,bucket);
  }
  const background=[...buckets.values()].sort((a,b)=>b.count-a.count)[0];
  const color=[Math.round(background.r/background.count),Math.round(background.g/background.count),Math.round(background.b/background.count)];
  if (Math.hypot(color[0]-255,color[1],color[2]-255)>100) return bytes;
  for (let i=0;i<data.length;i+=4) {
    const distance=Math.hypot(data[i]-color[0],data[i+1]-color[1],data[i+2]-color[2]);
    if (distance<=60) data[i+3]=0;
  }
  return sharp(data,{raw:{width:info.width,height:info.height,channels:4}}).png().toBuffer();
}

async function flowReference(bytes,{fit='contain',kernel}={}) {
  try {
    let image=sharp(bytes,{limitInputPixels:MAX}).flatten({background:FLOW_BACKGROUND});
    image=image.resize(512,512,{fit,background:FLOW_BACKGROUND,...(kernel && {kernel})});
    let encoded=await image.png().toBuffer(),mime='image/png';
    if (encoded.length>FLOW_REFERENCE_MAX) {
      encoded=await sharp(encoded).webp({quality:90}).toBuffer();
      mime='image/webp';
    }
    if (encoded.length>FLOW_REFERENCE_MAX || encoded.length>2*1024*1024) {
      throw new AssetError('FILE_TOO_LARGE','Flow reference images must be no larger than 1 MiB each.');
    }
    return `data:${mime};base64,${encoded.toString('base64')}`;
  } catch (error) {
    if (error instanceof AssetError) throw error;
    throw new AssetError('INVALID_FILE','The Flow reference image could not be encoded.');
  }
}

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
  const startedAt=Date.now(),config=requireAI();
  const bytes=config.provider==='flow'
    ? await keyedFlowImage(await flowImage(artPrompt+args.prompt,undefined,startedAt))
    : await requestImage('generations',{
      model:model(),prompt:artPrompt+args.prompt,n:1,size:'1024x1024',background:'transparent',output_format:'png',
    },true);
  return editable(bytes,args);
}

export async function convertToArt(args) {
  const startedAt=Date.now(),config=requireAI();
  const source=await sourceBytes(args.file);
  if (config.provider==='flow') {
    const reference=await flowReference(source);
    const prompt=artPrompt+(args.prompt || 'Preserve the main subject and composition.')+' Redraw the reference image as pixel art.';
    return editable(await keyedFlowImage(await flowImage(prompt,reference,startedAt)),args);
  }
  let image;
  try {
    image=await sharp(source,{limitInputPixels:MAX}).resize(1024,1024,{fit:'contain',background:'#00000000'}).png().toBuffer();
  } catch {
    throw new AssetError('INVALID_FILE','AI conversion requires a PNG, JPEG, GIF, or WebP source.');
  }
  return editable(await editImage(image,artPrompt+(args.prompt || 'Preserve the main subject and composition.')),args);
}

export async function inpaint(args) {
  const startedAt=Date.now(),config=requireAI();
  const current=await getProject(args.projectId);
  if (current.revision!==args.revision) throw new Conflict(current.revision);
  const {project}=current,index=frameIndex(project,args.frame),layer=project.layers[layerIndex(project,args.layer)];
  const left=Math.max(0,args.x),top=Math.max(0,args.y),right=Math.min(project.width,args.x+args.w),bottom=Math.min(project.height,args.y+args.h);
  if (right<=left || bottom<=top || (!args.clip && (left!==args.x || top!==args.y || right!==args.x+args.w || bottom!==args.y+args.h))) {
    throw new AssetError('OUT_OF_BOUNDS','The edit region is outside the canvas.');
  }
  let bytes;
  if (config.provider==='flow') {
    const reference=await flowReference(PNG.sync.write(raster(project,index)),{fit:'fill',kernel:'nearest'});
    const percent=(value,total)=>Number((value*100/total).toFixed(2));
    const prompt=artPrompt+`Edit only the rectangle from (${percent(left,project.width)}%, ${percent(top,project.height)}%) to (${percent(right,project.width)}%, ${percent(bottom,project.height)}%) of the reference image (percent of width/height from the top-left): ${args.prompt}. Keep everything outside that rectangle identical.`;
    bytes=await keyedFlowImage(await flowImage(prompt,reference,startedAt));
  } else {
    const source=await sharp(PNG.sync.write(raster(project,index))).resize(1024,1024,{fit:'fill',kernel:'nearest'}).ensureAlpha().png().toBuffer();
    const mask=new PNG({width:1024,height:1024});mask.data.fill(255);
    for(let y=Math.floor(top*1024/project.height);y<Math.ceil(bottom*1024/project.height);y++) {
      for(let x=Math.floor(left*1024/project.width);x<Math.ceil(right*1024/project.width);x++) mask.data[(y*1024+x)*4+3]=0;
    }
    bytes=await editImage(source,artPrompt+args.prompt,PNG.sync.write(mask));
  }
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
