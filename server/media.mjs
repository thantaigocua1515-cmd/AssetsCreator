import fs from 'node:fs/promises';
import ffmpeg from 'ffmpeg-static';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { sliceRects, removeCornerColor } from '../src/slice.js';
import { writeAtlas } from './export.mjs';
import { dataDir } from './store.mjs';
import { hosted, readBlob, writeBlob, sourceLimit } from './blob.mjs';
import { AssetError } from './errors.mjs';
import { asepriteHeader, decodeAseprite } from './aseprite.mjs';
import { workspaceDirectory } from './workspace.mjs';
import { slug } from './filenames.mjs';

const run = promisify(execFile);
export const importDirectory = () => path.resolve(workspaceDirectory(dataDir),'imports');
const prefix = 'assetstudio/imports/';
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a','hex');
const MAX_PIXELS = 16_777_216;
const formats = {
  png:{ ext:'.png',mime:'image/png' },
  apng:{ ext:'.apng',mime:'image/apng',demuxer:'apng',animated:true },
  jpeg:{ ext:'.jpg',mime:'image/jpeg' },
  webp:{ ext:'.webp',mime:'image/webp' },
  gif:{ ext:'.gif',mime:'image/gif' },
  aseprite:{ ext:'.aseprite',mime:'application/x-aseprite' },
  mp4:{ ext:'.mp4',mime:'video/mp4',demuxer:'mov',video:true },
  mov:{ ext:'.mov',mime:'video/quicktime',demuxer:'mov',video:true },
  webm:{ ext:'.webm',mime:'video/webm',demuxer:'matroska',video:true },
  ogv:{ ext:'.ogv',mime:'video/ogg',demuxer:'ogg',video:true },
};
const extensions = {
  '.png':['png','apng'],'.apng':['apng'],'.jpg':['jpeg'],'.jpeg':['jpeg'],'.webp':['webp'],'.gif':['gif'],
  '.ase':['aseprite'],'.aseprite':['aseprite'],'.mp4':['mp4'],'.mov':['mov','mp4'],'.webm':['webm'],'.ogv':['ogv'],
};

function pngAnimation(bytes) {
  let pos=8, frames, delays=[];
  while (pos+12<=bytes.length) {
    const size=bytes.readUInt32BE(pos), type=bytes.toString('ascii',pos+4,pos+8);
    if (size>bytes.length-pos-12) break;
    if (type==='acTL' && size===8) frames=bytes.readUInt32BE(pos+8);
    if (type==='fcTL' && size===26) delays.push(Math.round(1000*bytes.readUInt16BE(pos+28)/(bytes.readUInt16BE(pos+30)||100)));
    if (type==='IEND') break;
    pos += size+12;
  }
  return { frames,delays };
}

function sniff(bytes) {
  const head = bytes.subarray(0,32);
  if (head.length>=24 && head.subarray(0,8).equals(PNG_SIGNATURE)) return pngAnimation(bytes).frames ? 'apng' : 'png';
  if (head[0]===255 && head[1]===216 && head[2]===255) return 'jpeg';
  if (head.toString('ascii',0,6).match(/^GIF8[79]a$/)) return 'gif';
  if (head.toString('ascii',0,4)==='RIFF' && head.toString('ascii',8,12)==='WEBP') return 'webp';
  if (bytes.length>=128 && bytes.readUInt16LE(4)===0xa5e0) return 'aseprite';
  if (head.length>=16 && head.toString('ascii',4,8)==='ftyp') return head.toString('ascii',8,12)==='qt  ' ? 'mov' : 'mp4';
  if (head.length>=12 && ['moov','mdat','free','wide'].includes(head.toString('ascii',4,8))) return 'mov';
  if (head.length>=4 && head.readUInt32BE(0)===0x1a45dfa3 && bytes.subarray(0,4096).includes('webm')) return 'webm';
  if (head.toString('ascii',0,4)==='OggS' && bytes.subarray(0,4096).includes('theora')) return 'ogv';
  throw new AssetError('INVALID_FILE','File content does not match a supported image or video signature.');
}

async function temporary(bytes,ext,callback) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'assetstudio-source-'));
  try {
    const file = path.join(dir,'source'+ext);
    await fs.writeFile(file,bytes);
    return await callback(file,dir);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}

const ffmpegPath = () => hosted ? ffmpeg : 'ffmpeg';
async function videoDimensions(file,demuxer) {
  const {stderr}=await run(ffmpegPath(),[
    '-nostdin','-hide_banner','-protocol_whitelist','file','-f',demuxer,'-i',file,'-map','0:v:0',
    '-frames:v','0','-f','null','-',
  ],{timeout:10000,maxBuffer:256*1024});
  const match=stderr.match(/Video:[^\n]*?\b(\d{1,5})x(\d{1,5})\b/);
  if(!match) throw new AssetError('INVALID_FILE','The video has no supported image stream.');
  return {width:Number(match[1]),height:Number(match[2])};
}

async function inspect(bytes,key) {
  const format = formats[key];
  try {
    if (key === 'aseprite') return asepriteHeader(bytes);
    if (format.video) return temporary(bytes,format.ext,file=>videoDimensions(file,format.demuxer));
    const info = await sharp(bytes,{limitInputPixels:MAX_PIXELS}).metadata();
    return { width:info.width,height:info.pageHeight || info.height,frames:key==='apng' ? pngAnimation(bytes).frames : info.pages };
  } catch (error) {
    if (error instanceof AssetError) throw error;
    throw new AssetError('INVALID_FILE','The source is corrupt or cannot be decoded.');
  }
}

export async function saveSource(name,bytes,checkExtension=true) {
  if (!bytes.length) throw new AssetError('INVALID_FILE','The source is empty.');
  if (bytes.length > sourceLimit) throw new AssetError('FILE_TOO_LARGE','Source uploads are limited to 3 MiB.');
  const key = sniff(bytes), format = formats[key];
  const extension = path.extname(name).toLowerCase();
  if (checkExtension && !extensions[extension]) throw new AssetError('UNSUPPORTED_FORMAT','The filename extension is not a supported source format.');
  if (checkExtension && !extensions[extension].includes(key)) throw new AssetError('INVALID_FILE','The file signature does not match its extension.');
  const { width,height,frames } = await inspect(bytes,key);
  if (!width || !height || width*height>MAX_PIXELS) throw new AssetError('LIMIT_EXCEEDED','Source dimensions exceed 16 megapixels.');
  const file = randomUUID()+'-'+slug(path.basename(name,path.extname(name)),'source',50)+format.ext;
  if (hosted) await writeBlob(prefix+file,bytes,{contentType:format.mime});
  else {
    await fs.mkdir(importDirectory(),{recursive:true,mode:0o700});
    await fs.writeFile(path.join(importDirectory(),file),bytes,{mode:0o600,flag:'wx'});
  }
  return {file,bytes:bytes.length,mime:format.mime,width,height,...(frames && {frames})};
}

export function uploadSource(name,base64) {
  if (base64.length > 4*Math.ceil(sourceLimit/3)) throw new AssetError('FILE_TOO_LARGE','Source uploads are limited to 3 MiB.');
  if (base64.length%4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new AssetError('INVALID_FILE','Use raw base64 for the source bytes.');
  }
  return saveSource(name,Buffer.from(base64,'base64'));
}

export async function sourceBytes(file) {
  const name = file.normalize('NFC');
  if (name !== path.basename(name) || name === '.' || name === '..') throw new AssetError('UNKNOWN_FILE','Use a source file name.');
  if (hosted) {
    if (!/^[0-9a-f-]{36}-[a-zA-Z0-9_-]{1,50}\.[a-z]+$/.test(name)) throw new AssetError('UNKNOWN_FILE','Use the file ID returned by upload_source.');
    const input = await readBlob(prefix+file);
    if (!input) throw new AssetError('UNKNOWN_FILE','The source file was not found.');
    return Buffer.from(await new Response(input.stream).arrayBuffer());
  }
  const full = path.join(importDirectory(),name);
  const stat = await fs.lstat(full).catch(error=>{
    if (error.code==='ENOENT') throw new AssetError('UNKNOWN_FILE','The source file was not found.');
    throw error;
  });
  if (!stat.isFile() || await fs.realpath(full)!==full) throw new AssetError('UNKNOWN_FILE','The source must be a regular file in the import directory.');
  if (stat.size>128*1024*1024) throw new AssetError('FILE_TOO_LARGE','Local source exceeds 128 MiB.');
  return fs.readFile(full);
}

async function decodeFfmpeg(bytes,key,args) {
  const format=formats[key], video=format.video;
  return temporary(bytes,format.ext,async (file,dir)=>{
    const fps = video ? [`fps=${args.fps}:round=up`] : [];
    const scale = `scale=w='min(iw,${args.maxSize})':h='min(ih,${args.maxSize})':force_original_aspect_ratio=decrease:flags=neighbor`;
    const size=video ? await videoDimensions(file,format.demuxer) : {width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
    const ratio=Math.min(1,args.maxSize/Math.max(size.width,size.height));
    const budget=Math.floor(33_554_432 / (Math.ceil(size.width*ratio)*Math.ceil(size.height*ratio)));
    const limit=Math.min(args.limit,budget);
    if(limit<1) throw new AssetError('LIMIT_EXCEEDED','Video frame exceeds the decode budget.');
    try {
      await run(ffmpegPath(),[
        '-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file',
        ...(video ? ['-ss',String(args.start)] : ['-ignore_loop','1']),
        '-f',format.demuxer,'-i',file,'-map','0:v:0','-vf',[...fps,scale].join(','),
        '-fps_mode','passthrough','-frames:v',String(limit),'-threads','1',path.join(dir,'frame-%05d.png'),
      ],{ timeout:30000,maxBuffer:128*1024 });
    } catch {
      throw new AssetError('INVALID_FILE','FFmpeg could not decode the source frames.');
    }
    const names=(await fs.readdir(dir)).filter(name=>name.startsWith('frame-')).sort();
    if (!names.length) throw new AssetError('EMPTY_FRAME','The source contains no frames at the requested start time.');
    const delays=key==='apng' ? pngAnimation(bytes).delays : [];
    return Promise.all(names.map(async (name,index)=>({
      image:PNG.sync.read(await fs.readFile(path.join(dir,name))),duration:delays[index] || Math.round(1000/args.fps),
    })));
  });
}

async function decodeImages(bytes,key,args) {
  if (key==='aseprite') return decodeAseprite(bytes,args.limit);
  const info = await sharp(bytes,{limitInputPixels:MAX_PIXELS}).metadata();
  const pages=Math.min(info.pages || 1,args.limit);
  const area=info.width*(info.pageHeight || info.height)*pages;
  if (area>33_554_432) throw new AssetError('LIMIT_EXCEEDED','Decoded source exceeds the frame pixel budget.');
  const {data,info:raw} = await sharp(bytes,{pages,limitInputPixels:33_554_432}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const height=raw.height/pages;
  if (!Number.isInteger(height) || raw.channels!==4) throw new AssetError('INVALID_FILE','The source pixel layout is invalid.');
  return Array.from({length:pages},(_,i)=>{
    const image = new PNG({width:raw.width,height});
    image.data = data.subarray(i*image.data.length,(i+1)*image.data.length);
    return {image,duration:info.delay?.[i] || Math.round(1000/args.fps)};
  });
}

export async function decodeSource(file,args) {
  const bytes=await sourceBytes(file);
  const key=sniff(bytes), format=formats[key];
  try {
    return { key, frames:format.demuxer ? await decodeFfmpeg(bytes,key,args) : await decodeImages(bytes,key,args) };
  } catch (error) {
    if (error instanceof AssetError) throw error;
    throw new AssetError('INVALID_FILE','The source is corrupt or cannot be decoded.');
  }
}

function grid(image,args) {
  if (!args.cellWidth && !args.cellHeight && !args.margin && !args.spacing) {
    return sliceRects(image,'grid',args.sliceColumns,args.sliceRows,500);
  }
  const m=args.margin || 0, gap=args.spacing || 0;
  const w=args.cellWidth || Math.floor((image.width-2*m-gap*(args.sliceColumns-1))/args.sliceColumns);
  const h=args.cellHeight || Math.floor((image.height-2*m-gap*(args.sliceRows-1))/args.sliceRows);
  if (w<1 || h<1) throw new AssetError('OUT_OF_BOUNDS','Grid cells do not fit inside the source.');
  const columns=Math.floor((image.width-2*m+gap)/(w+gap)), rows=Math.floor((image.height-2*m+gap)/(h+gap));
  if (columns<1 || rows<1) throw new AssetError('OUT_OF_BOUNDS','Grid cells do not fit inside the source.');
  if (columns*rows>500) throw new AssetError('LIMIT_EXCEEDED','Grid contains more than 500 frames.');
  return Array.from({length:columns*rows},(_,i)=>({ x:m+(i%columns)*(w+gap),y:m+Math.floor(i/columns)*(h+gap),w,h }));
}

export async function sourceFrames(args) {
  const {frames,key}=await decodeSource(args.file,args);
  const result=[];
  for (const {image,duration} of frames) {
    if (args.removeBackground) removeCornerColor(image,args.tolerance);
    const method=frames.length>1 || formats[key].video ? 'single' : args.method;
    let rects;
    try { rects=method==='grid' ? grid(image,args) : sliceRects(image,method,args.sliceColumns,args.sliceRows,500); }
    catch (error) { throw error instanceof AssetError ? error : new AssetError('LIMIT_EXCEEDED',error.message); }
    for (const {x,y,w,h} of rects) {
      const art=new PNG({width:w,height:h});
      PNG.bitblt(image,art,x,y,w,h,0,0);
      result.push({ image:art,duration,
        sourceSize:method==='auto' ? {w:image.width,h:image.height} : {w,h},
        spriteSourceSize:method==='auto' ? {x,y,w,h} : {x:0,y:0,w,h},
      });
    }
  }
  if (result.length>500) throw new AssetError('LIMIT_EXCEEDED','The source produced too many frames.');
  return result;
}

export function originalFrame(entry) {
  const {image,sourceSize,spriteSourceSize}=entry;
  if (!spriteSourceSize.x && !spriteSourceSize.y && image.width===sourceSize.w && image.height===sourceSize.h) return image;
  const result=new PNG({width:sourceSize.w,height:sourceSize.h});
  PNG.bitblt(image,result,0,0,image.width,image.height,spriteSourceSize.x,spriteSourceSize.y);
  return result;
}

export async function extractAtlas(args,origin) {
  const frames=await sourceFrames(args);
  if (args.trim===false && frames.reduce((total,item)=>total+item.sourceSize.w*item.sourceSize.h,0)>33_554_432) {
    throw new AssetError('LIMIT_EXCEEDED','Untrimmed source frames exceed the export pixel budget.');
  }
  const base=slug(path.basename(args.file,path.extname(args.file)),'source',60)+'-'+randomUUID().slice(0,8);
  return writeAtlas(frames.map(entry=>args.trim===false ? {...entry,image:originalFrame(entry),
    spriteSourceSize:{x:0,y:0,...entry.sourceSize}} : entry),base,args.columns,args.padding,origin);
}
