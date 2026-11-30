import { PNG } from 'pngjs';
import { newProject } from '../src/project.js';
import { AssetError } from './errors.mjs';
import { createProject, changeProject, enforceBudget } from './store.mjs';
import { frameIndex, insertFrame, insertLayer, operations, summary } from './project-ops.mjs';
import { sourceFrames, originalFrame } from './media.mjs';
import { imagePalette, paletteFor, quantizeRaster } from './palette.mjs';
import { hex } from './composite.mjs';
import { slug } from './filenames.mjs';

function resized(image,width,height) {
  if (image.width===width && image.height===height) return image;
  const output=new PNG({width,height});
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const i=(Math.floor(y*image.height/height)*image.width+Math.floor(x*image.width/width))*4;
    output.data.set(image.data.subarray(i,i+4),(y*width+x)*4);
  }
  return output;
}

function pixelsFor(image,width,height,quantize) {
  const pixels=new Array(width*height).fill(null);
  for (let y=0;y<image.height;y++) for (let x=0;x<image.width;x++) {
    const i=(y*image.width+x)*4;
    pixels[y*width+x]=hex(image.data.subarray(i,i+4));
  }
  if (!quantize) return pixels;
  const palette=quantize.palette ? paletteFor(quantize.palette) : imagePalette(image,quantize.colors ?? 32);
  return quantizeRaster(pixels,width,height,palette,quantize.dither);
}

export async function importToProject(args) {
  if (args.projectId && args.revision===undefined) throw new AssetError('INVALID_ARGUMENT','Adding frames to a project requires revision.');
  const entries=await sourceFrames(args);
  const maxW=Math.max(...entries.map(item=>item.sourceSize.w)), maxH=Math.max(...entries.map(item=>item.sourceSize.h));
  const scale=Math.min(1,args.maxSize/Math.max(maxW,maxH));
  const width=Math.max(1,Math.round(maxW*scale)), height=Math.max(1,Math.round(maxH*scale));
  const fit = item => resized(originalFrame(item),Math.max(1,Math.round(item.sourceSize.w*scale)),Math.max(1,Math.round(item.sourceSize.h*scale)));
  const setTags = (project,start)=> {
    for (const tag of args.tags || []) {
      if (tag.from> tag.to || tag.to>=entries.length) throw new AssetError('UNKNOWN_FRAME','Imported tag is outside the imported frame range.');
      operations.get('set_tag').run(project,{...tag,from:start+tag.from,to:start+tag.to});
    }
  };
  const copyFrame=(image,w,h)=>pixelsFor(image,w,h,args.quantize);
  if (!args.projectId) {
    enforceBudget(width,height,entries.length,1);
    const project=newProject(args.name || slug(args.file.replace(/\.[^.]+$/,''),'imported'),width,height);
    project.frames=[];
    if (args.asLayer) project.layers[0].name=args.asLayer;
    for (const [i,entry] of entries.entries()) {
      const frame=insertFrame(project,{ name:`frame-${i}`,duration:Math.max(10,Math.min(10000,entry.duration)) });
      project.frames[frame.index].pixels.base=copyFrame(fit(entry),width,height);
    }
    setTags(project,0);
    return summary(await createProject(project));
  }
  let changed;
  const record=await changeProject(args.revision,project=>{
    if (width>project.width || height>project.height) throw new AssetError('OUT_OF_BOUNDS','Imported frames do not fit the existing canvas.');
    const layer=args.asLayer ? project.layers.find(layer=>layer.name===args.asLayer)?.id ??
      insertLayer(project,{ name:args.asLayer }).layerId : project.layers.at(-1).id;
    const start=project.frames.length;
    enforceBudget(project.width,project.height,start+entries.length,project.layers.length);
    changed={ layerId:layer,frames:[] };
    for (const entry of entries) {
      const frame=insertFrame(project,{duration:Math.max(10,Math.min(10000,entry.duration))});
      project.frames[frame.index].pixels[layer]=copyFrame(fit(entry),project.width,project.height);
      changed.frames.push(frame.frameId);
    }
    setTags(project,start);
    return project;
  },args.projectId);
  return { projectId:record.projectId,revision:record.revision,changed };
}

export async function pixelateImage(args) {
  const [entry]=await sourceFrames({
    file:args.file,method:'single',sliceColumns:1,sliceRows:1,fps:8,start:0,limit:1,maxSize:512,
  });
  const image=resized(originalFrame(entry),args.width,args.height);
  const palette=args.palette ? paletteFor(args.palette) : imagePalette(image,args.colors);
  const project=newProject(args.name || 'Pixelated Artwork',args.width,args.height);
  if (palette.length) project.palette=palette;
  const pixels=pixelsFor(image,args.width,args.height);
  project.frames[0].pixels.base=quantizeRaster(pixels,args.width,args.height,palette,args.dither);
  if (args.outline) operations.get('outline').run(project,{ frame:0,layer:'base',color:args.outline,mode:'outer',corners:true,clip:true });
  return summary(await createProject(project));
}
