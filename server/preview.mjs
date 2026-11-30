import { PNG } from 'pngjs';
import { z } from 'zod';
import { raster, hex, rgba, composite } from './composite.mjs';
import { frameIndex, getTag, layerIndex, frameDetails, basePivot } from './project-ops.mjs';
import { AssetError } from './errors.mjs';
import * as s from './schema.mjs';

const MAX_IMAGE_AREA = 16_777_216;
export const sizeSchema = z.object({ width:z.number().int(),height:z.number().int() });
export const imageSchema = sizeSchema.extend({ mime:z.string() });
export const scaleSchema = z.number().int().min(1).max(16);
export const pngContent = image => ({ type:'image', mimeType:'image/png', data:PNG.sync.write(image).toString('base64') });

export function allocate(width,height) {
  if (width < 1 || height < 1 || width > 16384 || height > 16384 || width*height > MAX_IMAGE_AREA) {
    throw new AssetError('LIMIT_EXCEEDED','Rendered image is too large. Reduce the scale, crop the region, or limit the frame range.');
  }
  return new PNG({ width,height });
}

export function scaled(image,scale,background='transparent',grid=false) {
  if (scale === 1 && background === 'transparent' && !grid) return image;
  const result = allocate(image.width*scale,image.height*scale);
  const dark = [40,40,45,255], light = [60,60,66,255];
  const solid = background === 'transparent' || background === 'checker' ? null : rgba(background);
  for (let y=0;y<result.height;y++) for (let x=0;x<result.width;x++) {
    const sx = Math.floor(x/scale), sy = Math.floor(y/scale);
    const i = (y*result.width+x)*4, start = (sy*image.width+sx)*4;
    const color = image.data.subarray(start,start+4);
    const base = solid || (background === 'checker' ? ((sx+sy)%2 ? dark : light) : null);
    if (base) result.data.set(base,i);
    if (base) composite(result.data,i,color);
    else result.data.set(color,i);
    if (grid && scale >= 3 && (x%scale === 0 || y%scale === 0)) composite(result.data,i,[150,150,170,100]);
  }
  return result;
}

function symbolAt(index) {
  const common = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@#%+*-';
  return index < common.length ? common[index] : String.fromCharCode(0x4e00+index-common.length);
}

function rowsOf(width,height,pixel) {
  if (width*height > 262144) throw new AssetError('LIMIT_EXCEEDED','Request a smaller region to return editable rows.');
  const names = new Map(), palette = {}, rows = [];
  for (let y=0;y<height;y++) {
    let row = '';
    for (let x=0;x<width;x++) {
      const color = pixel(x,y);
      if (!color) { row += '.'; continue; }
      if (!names.has(color)) {
        if (names.size >= 4096) throw new AssetError('LIMIT_EXCEEDED','Region contains too many unique colors to encode with symbols.');
        const key = symbolAt(names.size);
        names.set(color,key);
        palette[key] = color;
      }
      row += names.get(color);
    }
    rows.push(row);
  }
  return { palette,rows };
}

export function readRegion(project,args) {
  const index = frameIndex(project,args.frame);
  const layer = args.layer === undefined ? undefined : project.layers[layerIndex(project,args.layer)];
  const { x,y,w,h } = args;
  if (x < 0 || y < 0 || x+w > project.width || y+h > project.height) throw new AssetError('OUT_OF_BOUNDS','Region is outside the canvas.');
  const data = layer ? project.frames[index].pixels[layer.id] : raster(project,index).data;
  const at = (dx,dy) => (y+dy)*project.width+x+dx;
  return { width:w,height:h,...rowsOf(w,h,(dx,dy) => {
    const i = at(dx,dy);
    return layer ? data[i] : hex(data.subarray(i*4,i*4+4));
  }) };
}

export function readFrame(record,args) {
  const { project,projectId,revision } = record;
  const index = frameIndex(project,args.frame);
  const frame = project.frames[index];
  const layers = args.layers?.map(ref => project.layers[layerIndex(project,ref)].id);
  const image = raster(project,index,layers);
  const safeDefault = Math.min(8,Math.floor(Math.sqrt(MAX_IMAGE_AREA/(project.width*project.height))));
  const scale = args.scale ?? safeDefault;
  const value = { projectId,revision,id:frame.id,index,width:project.width,height:project.height,scale,mime:'image/png' };
  if (args.format === 'rows') {
    const one = layers?.length === 1 ? frame.pixels[layers[0]] : project.layers.length === 1 ? frame.pixels[project.layers[0].id] : null;
    value.pixels = rowsOf(project.width,project.height,(x,y) => {
      const i = y*project.width+x;
      return one ? one[i] : hex(image.data.subarray(i*4,i*4+4));
    });
  } else if (args.includePixels) {
    const chosen = layers || project.layers.map(layer => layer.id);
    if (project.width*project.height*chosen.length > 262144) throw new AssetError('LIMIT_EXCEEDED','Request a region to read pixel data from this frame.');
    value.pixels = Object.fromEntries(chosen.map(id => [id,frame.pixels[id]]));
  }
  return { value,extra:[pngContent(scaled(image,scale,args.background,args.grid))] };
}

export function frameSelection(project,{tag,frames}) {
  if (frames) return frames.map(ref => frameIndex(project,ref));
  if (tag) {
    const range = getTag(project,tag);
    return Array.from({ length:range.to-range.from+1 },(_,i)=>range.from+i);
  }
  return project.frames.map((_,i)=>i);
}

// 3 × 5 glyphs keep labels readable at native contact-sheet resolution.
const font = {
  A:0x2bed,B:0x6bae,C:0x3923,D:0x6b6e,E:0x79a7,F:0x79a4,G:0x39eb,H:0x5bed,I:0x7497,J:0x124b,K:0x5bad,L:0x4927,M:0x5fed,N:0x5fed,O:0x2b6a,P:0x6ba4,Q:0x2b7b,R:0x6bad,S:0x38ce,T:0x7492,U:0x5b6f,V:0x5b6a,W:0x5bfd,X:0x5aad,Y:0x5a92,Z:0x72a7,
  0:0x7b6f,1:0x3497,2:0x62a7,3:0x62ce,4:0x5bc9,5:0x78ce,6:0x39ef,7:0x7249,8:0x7bef,9:0x7bce,'-':0x01c0,'_':0x0007,' ':0,
};
function label(image,x,y,text,width) {
  for (const char of text.toUpperCase().slice(0,Math.floor(width/4))) {
    const pattern = font[char] ?? 0x6282;
    for (let i=0;i<15;i++) if (pattern & (1<<(14-i))) {
      image.data.set([230,230,240,255],((y+Math.floor(i/3))*image.width+x+i%3)*4);
    }
    x += 4;
  }
}

export function renderPreview(project,args) {
  const frames = frameSelection(project,args);
  const scale = args.scale ?? 4;
  const columns = Math.min(args.columns ?? 6,frames.length);
  const labelHeight = args.labels ? 9 : 0;
  const cellWidth = Math.max(project.width*scale,args.labels ? 36 : 0), cellHeight = project.height*scale+labelHeight;
  const image = allocate(columns*cellWidth,Math.ceil(frames.length/columns)*cellHeight);
  const cells = [];
  frames.forEach((frame,i) => {
    const art = scaled(raster(project,frame),scale,'checker');
    const x = i%columns*cellWidth, y = Math.floor(i/columns)*cellHeight;
    PNG.bitblt(art,image,0,0,art.width,art.height,x,y);
    const tags = (project.tags || []).filter(tag=>frame>=tag.from && frame<=tag.to).map(tag=>tag.name);
    if (args.labels) {
      for (let row=0;row<labelHeight;row++) for (let col=0;col<cellWidth;col++) {
        image.data.set([28,28,33,255],((y+art.height+row)*image.width+x+col)*4);
      }
      label(image,x+1,y+art.height+2,[frame,...tags].join(' '),cellWidth-1);
    }
    cells.push({ frame, tags, x,y });
  });
  return { value:{ width:image.width,height:image.height,mime:'image/png',cells },extra:[pngContent(image)] };
}

export function diff(project,args) {
  const first = raster(project,frameIndex(project,args.a)), second = raster(project,frameIndex(project,args.b));
  const {width,height} = first, result = allocate(width,height);
  let changedPixels = 0, left = width, top = height, right = -1, bottom = -1;
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const i = (y*width+x)*4;
    const a = first.data.readUInt32BE(i), b = second.data.readUInt32BE(i);
    if (a === b) continue;
    changedPixels++;
    left = Math.min(left,x); right = Math.max(right,x); top = Math.min(top,y); bottom = Math.max(bottom,y);
    result.data.set(a === 0 ? [92,224,126,255] : b === 0 ? [255,90,111,255] : [255,201,91,255],i);
  }
  return { value:{ changedPixels,bbox:changedPixels ? { x:left,y:top,w:right-left+1,h:bottom-top+1 } : null },
    extra:[pngContent(scaled(result,Math.min(4,Math.floor(Math.sqrt(MAX_IMAGE_AREA/(width*height))))))] };
}

export function validate(project,{rules,maxColors}) {
  const warnings = [];
  const add = (code,frame,message) => {
    if (!rules || rules.includes(code)) warnings.push({ code,frame,message });
  };
  const { width,height } = project;
  const palette = project.palette ? new Set(project.palette) : null;
  const details = frameDetails(project);
  for (let frame=0;frame<project.frames.length;frame++) {
    const {data} = raster(project,frame);
    let filled = false, partial = false, edge = false, outside = false;
    const colors = new Set();
    for (let x=0;x<data.length;x+=4) {
      const alpha = data[x+3];
      if (!alpha) continue;
      filled = true;
      if (alpha < 255) partial = true;
      const pixel = x/4;
      if (pixel<width || pixel>=width*(height-1) || pixel%width===0 || pixel%width===width-1) edge = true;
      if (colors.size <= maxColors) colors.add(data.readUInt32BE(x));
      if (palette && !outside && !palette.has(hex(data.subarray(x,x+4)))) outside = true;
    }
    const tags = (project.tags || []).filter(tag=>frame>=tag.from && frame<=tag.to);
    if (!filled) add('empty_frame',frame,'Frame has no visible pixels.');
    if (!tags.length) add('untagged_frame',frame,'Frame is outside all animation tags.');
    if (partial) add('semi_transparent',frame,'Frame contains partially transparent pixels.');
    if (edge) add('touches_edge',frame,'Visible pixels touch a canvas edge.');
    if (outside) add('outside_palette',frame,'Frame uses colors outside the project palette.');
    if (colors.size>maxColors) add('too_many_colors',frame,`Frame uses more than ${maxColors} colors.`);
    const pivot = details[frame].pivot || project.pivot || basePivot;
    const drift = tags.some(tag => {
      const base = details[tag.from].pivot || project.pivot || basePivot;
      return base.x !== pivot.x || base.y !== pivot.y;
    });
    if (drift) add('pivot_drift',frame,'Frame pivot differs from the first frame in its tag.');
  }
  return { warnings };
}

export const regionShape = { frame:s.ref,layer:s.layerRef.optional(),...s.bounds.shape };
export const previewShape = {
  tag:s.name.optional(),frames:z.array(s.ref).min(1).max(s.MAX_FRAMES).optional(),scale:scaleSchema.optional(),
  columns:z.number().int().min(1).max(128).optional(),labels:z.boolean().default(true),
};
