import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import ffmpeg from 'ffmpeg-static';
import { PNG } from 'pngjs';
import { hosted } from './blob.mjs';
import { saveArtifact } from './artifacts.mjs';
import { AssetError } from './errors.mjs';
import { scaled, frameSelection } from './preview.mjs';
import { frameDetails, getTag } from './project-ops.mjs';
import { raster } from './composite.mjs';

const run = promisify(execFile);
const formats = {
  gif:{ type:'image/gif', args:['-loop','0'] },
  apng:{ type:'image/apng', args:['-f','apng','-plays','0','-pix_fmt','rgba'] },
  webp:{ type:'image/webp', args:['-c:v','libwebp_anim','-lossless','1','-loop','0'] },
};

export async function renderAnimation(project,args,origin) {
  const scale = args.scale;
  let frames = frameSelection(project,args);
  const mode = args.tag ? getTag(project,args.tag).loop : 'forward';
  if (mode === 'reverse') frames.reverse();
  if (mode === 'pingpong') frames = [...frames,...frames.slice(1,-1).reverse()];
  if (project.width*project.height*scale*scale*frames.length > 80_000_000) {
    throw new AssetError('LIMIT_EXCEEDED','Animation is too large. Reduce the scale or select a shorter tag.');
  }
  const details = frameDetails(project);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'assetstudio-animation-'));
  const format = formats[args.format];
  const file = 'animation.'+args.format;
  try {
    const manifest = [];
    let length = 0;
    for (let i=0;i<frames.length;i++) {
      const index = frames[i], name = `frame-${i}.png`;
      const duration = details[index].duration/1000;
      length += duration;
      await fs.writeFile(path.join(temp,name),PNG.sync.write(scaled(raster(project,index),scale)));
      manifest.push(`file '${name}'\noption framerate 1000\nduration ${duration}`);
    }
    manifest.push(`file 'frame-${frames.length-1}.png'\noption framerate 1000`);
    await fs.writeFile(path.join(temp,'frames.txt'),manifest.join('\n')+'\n');
    const output = mode === 'once' ? format.args.map((arg,i) =>
      ['-loop','-plays'].includes(format.args[i-1]) ? args.format === 'gif' ? '-1' : '1' : arg) : format.args;
    await run(hosted ? ffmpeg : 'ffmpeg',[
      '-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file','-f','concat','-safe','0','-i','frames.txt',
      '-fps_mode','vfr','-t',String(length),...output,file,
    ],{ cwd:temp,timeout:35_000,maxBuffer:128*1024 });
    const data = await fs.readFile(path.join(temp,file));
    const url = await saveArtifact('animation-'+randomUUID()+'.'+args.format,data,format.type,origin);
    const extra = data.length <= 1_000_000 ? [{ type:'image',mimeType:format.type,data:data.toString('base64') }] : [];
    return { value:{ url,mime:format.type,width:project.width*scale,height:project.height*scale,frames:frames.length },extra };
  } catch (error) {
    if (error.cmd || error.code === 'ENOENT') throw new AssetError('UNSUPPORTED_FORMAT','FFmpeg could not encode this animation.');
    throw error;
  } finally { await fs.rm(temp,{recursive:true,force:true}); }
}
