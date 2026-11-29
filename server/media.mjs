import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import ffmpeg from 'ffmpeg-static';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import { sliceRects, removeCornerColor } from '../src/slice.js';
import { writeAtlas } from './export.mjs';
import { dataDir } from './store.mjs';
import { hosted, readBlob, writeBlob, sourceLimit } from './blob.mjs';

const run = promisify(execFile);
export const importDir = path.resolve(dataDir,'imports');

const demuxers = { '.mp4':'mov', '.mov':'mov', '.webm':'matroska', '.ogv':'ogg' };
const sourcePrefix = 'assetstudio/imports/';
const supported = ext => ext === '.png' || Object.hasOwn(demuxers,ext);

export async function uploadSource(name,base64) {
  const ext = path.extname(name).toLowerCase();
  if (!supported(ext)) throw new Error('Upload a PNG, MP4, WebM, MOV, or OGV.');
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('Use raw base64 for the source bytes.');
  const bytes = Buffer.from(base64,'base64');
  if (!bytes.length || bytes.length > sourceLimit) throw new Error('Source uploads are limited to 3 MiB.');
  const stem = path.basename(name,path.extname(name)).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,50) || 'source';
  const file = randomUUID() + '-' + stem + ext;
  if (hosted) await writeBlob(sourcePrefix+file,bytes,{ contentType:'application/octet-stream' });
  else {
    await fs.mkdir(importDir,{ recursive:true,mode:0o700 });
    await fs.writeFile(path.join(importDir,file),bytes,{ mode:0o600,flag:'wx' });
  }
  return { file, bytes:bytes.length };
}

async function sourcePath(file) {
  const name = file.normalize('NFC');
  if (name !== path.basename(name) || name === '.' || name === '..') throw new Error('Use a filename inside the imports directory.');
  const full = path.join(importDir,name);
  const stat = await fs.lstat(full).catch(error => {
    if (error.code === 'ENOENT') throw new Error(`Place the source file in ${importDir} first.`);
    throw error;
  });
  if (!stat.isFile() || stat.size > 128*1024*1024 || await fs.realpath(full) !== full) {
    throw new Error('The source must be a regular file of at most 128 MB in the imports directory.');
  }
  return full;
}

async function png(file) {
  const raw = await fs.readFile(file);
  const w = raw.length >= 24 ? raw.readUInt32BE(16) : 0, h = raw.length >= 24 ? raw.readUInt32BE(20) : 0;
  if (!w || !h || w*h > 16_777_216) throw new Error('Use a PNG under 16 megapixels.');
  return PNG.sync.read(raw);
}

async function videoFrames(file, options, demuxer) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'assetstudio-frames-'));
  try {
    await run(hosted ? ffmpeg : 'ffmpeg', [
      '-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file',
      '-ss',String(options.start),'-f',demuxer,'-i',file,'-map','0:v:0',
      '-vf',`fps=${options.fps}:round=up,scale=w='min(iw,${options.maxSize})':h='min(ih,${options.maxSize})':force_original_aspect_ratio=decrease`,
      '-frames:v',String(options.limit),'-threads','1',path.join(temp,'frame-%05d.png'),
    ], { timeout:30_000, maxBuffer:128*1024 });
    const names = (await fs.readdir(temp)).sort();
    if (!names.length) throw new Error('No video frames found at that time.');
    return await Promise.all(names.map(name => png(path.join(temp,name))));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install ffmpeg for MCP video extraction.');
    if (error.cmd) throw new Error('FFmpeg could not extract the video within 30 seconds. Check the file and start time.');
    throw error;
  } finally { await fs.rm(temp,{ recursive:true,force:true }); }
}

export async function extractAtlas(options,origin) {
  const ext = path.extname(options.file).toLowerCase();
  if (!supported(ext)) throw new Error('Import a PNG, MP4, WebM, MOV, or OGV source.');
  const extract = async file => {
    const frames = ext === '.png' ? await imageFrames(file,options) : await videoFrames(file,options,demuxers[ext]);
    const base = path.basename(options.file,path.extname(options.file)).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,60) + '-' + randomUUID().slice(0,8);
    return writeAtlas(frames,base,options.columns,options.padding,Math.round(1000/options.fps),origin);
  };
  if (!hosted) return extract(await sourcePath(options.file));
  if (!/^[0-9a-f-]{36}-[a-zA-Z0-9_-]{1,50}\.(png|mp4|webm|mov|ogv)$/.test(options.file)) {
    throw new Error('Use the file ID returned by upload_source.');
  }
  const input = await readBlob(sourcePrefix+options.file);
  if (!input) throw new Error('Source not found. Upload it with upload_source.');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'assetstudio-source-'));
  try {
    const file = path.join(temp,'source'+ext);
    await pipeline(Readable.fromWeb(input.stream),createWriteStream(file));
    return await extract(file);
  } finally { await fs.rm(temp,{recursive:true,force:true}); }
}

async function imageFrames(file,options) {
  const image = await png(file);
  if (options.removeBackground) removeCornerColor(image,options.tolerance);
  return sliceRects(image,options.method,options.sliceColumns,options.sliceRows).map(({x,y,w,h}) => {
    const output = new PNG({width:w,height:h});
    PNG.bitblt(image,output,x,y,w,h,0,0);
    return output;
  });
}
