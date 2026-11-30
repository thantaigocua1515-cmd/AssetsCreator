import { z } from 'zod';
import { line } from '../src/pixels.js';
import { blank } from '../src/project.js';
import { operation, frameIndex, getTag, layerIndex, writePixel, insertFrame, operations } from './project-ops.mjs';
import { AssetError } from './errors.mjs';
import * as s from './schema.mjs';
import { composite, hex, rgba, visible } from './composite.mjs';
import { enforceBudget } from './store.mjs';
import { paletteFor, quantizeRaster } from './palette.mjs';

export const frameSet=z.union([z.literal('all'),s.ref,z.object({tag:s.name})]);
const selection={frame:frameSet,layer:s.layerRef};
const coordinate={x:s.coord,y:s.coord}, optionalRect={x:s.coord.default(0),y:s.coord.default(0),w:s.dimension.optional(),h:s.dimension.optional()};
const color={color:s.pixelColor};
const tolerance=z.number().int().min(0).max(255).default(0);
const directions=z.enum(['top-left','top','top-right','left','right','bottom-left','bottom','bottom-right']);
const ellipseNeighbors=[[1,0],[-1,0],[0,1],[0,-1]];
export const dither=z.enum(['none','bayer','floyd']);
export const paletteInput=z.union([s.name,s.paletteColors]);

function frameIndices(project,frame) {
  if (frame==='all') return project.frames.map((_,i)=>i);
  if (typeof frame==='object') {
    const tag=getTag(project,frame.tag);
    return Array.from({length:tag.to-tag.from+1},(_,i)=>tag.from+i);
  }
  return [frameIndex(project,frame)];
}

function draw(key,title,description,input,run,destructive=true) {
  operation(key,title,description,{...selection,...input},(project,args)=>{
    const layer=project.layers[layerIndex(project,args.layer)];
    const frames=frameIndices(project,args.frame);
    const count=frames.reduce((total,i)=>total+run(project,project.frames[i].pixels[layer.id],args),0);
    return {frameIds:frames.map(i=>project.frames[i].id),layerId:layer.id,count};
  },destructive);
}

function rectOf(project,args) {
  return {x:args.x,y:args.y,w:args.w ?? project.width,h:args.h ?? project.height};
}

function bounds(project,{x,y,w,h},clip) {
  const minX=Math.max(0,x),minY=Math.max(0,y),maxX=Math.min(project.width,x+w),maxY=Math.min(project.height,y+h);
  if (!clip && (x!==minX || y!==minY || x+w!==maxX || y+h!==maxY)) {
    throw new AssetError('OUT_OF_BOUNDS','The region extends outside the canvas.',{ x,y,w,h });
  }
  return { minX,minY,maxX,maxY };
}

function each(project,rect,clip,fn) {
  const {minX,minY,maxX,maxY}=bounds(project,rect,clip);
  let count=0;
  for (let y=minY;y<maxY;y++) for (let x=minX;x<maxX;x++) {
    count+=Number(fn(x,y,y*project.width+x));
  }
  return count;
}

draw('draw_line','Draw Line','Draw a Bresenham line, optionally with a wider pixel brush.',
  {x0:s.coord,y0:s.coord,x1:s.coord,y1:s.coord,...color,width:z.number().int().min(1).max(64).default(1)},(project,data,args)=>{
    const points=line(args.x0,args.y0,args.x1,args.y1);
    const start=-Math.floor((args.width-1)/2);
    let count=0;
    for (const [x,y] of points) for (let dy=start;dy<start+args.width;dy++) for (let dx=start;dx<start+args.width;dx++) {
      count+=Number(writePixel(project,data,x+dx,y+dy,args.color,args.clip));
    }
    return count;
  });
draw('draw_rect','Draw Rectangle','Draw a pixel rectangle border and optional fill.',
  {...s.bounds.shape,...color,fill:s.pixelColor.optional()},(project,data,args)=>each(project,args,args.clip,(x,y,i)=>{
    const border=x===args.x || y===args.y || x===args.x+args.w-1 || y===args.y+args.h-1;
    if (!border && args.fill===undefined) return false;
    data[i]=border ? args.color : args.fill;
    return true;
  }));
draw('draw_ellipse','Draw Ellipse','Draw an ellipse from its center and integer radii.',
  {cx:s.coord,cy:s.coord,rx:z.number().int().min(0).max(2048),ry:z.number().int().min(0).max(2048),...color,fill:s.pixelColor.optional()},
  (project,data,args)=>{
    const {cx,cy,rx,ry}=args, box={x:cx-rx,y:cy-ry,w:rx*2+1,h:ry*2+1};
    const {minX,minY,maxX,maxY}=bounds(project,box,args.clip);
    const inside=(dx,dy)=>dx*dx/(rx+0.5)**2+dy*dy/(ry+0.5)**2<=1;
    let count=0;
    for (let y=minY;y<maxY;y++) for (let x=minX;x<maxX;x++) {
      const dx=x-cx,dy=y-cy;
      if (!inside(dx,dy)) continue;
      const index=y*project.width+x;
      if (args.fill!==undefined) { data[index]=args.fill;count++; }
      if (ellipseNeighbors.some(([ox,oy])=>!inside(dx+ox,dy+oy))) {
        data[index]=args.color;count++;
      }
    }
    return count;
  });

function matches(target,limit) {
  if (!target || !limit) return color=>color===target;
  const base=rgba(target);
  return color=>color && rgba(color).every((value,i)=>Math.abs(value-base[i])<=limit);
}

draw('replace_color','Replace Color','Replace matching pixels throughout each selected layer.',
  {from:s.pixelColor,to:s.pixelColor,tolerance},(project,data,args)=>{
    const match=matches(args.from,args.tolerance);
    let count=0;
    data.forEach((color,i)=>{ if (match(color)) { data[i]=args.to; count++; } });
    return count;
  });
draw('flood_fill','Flood Fill','Fill the connected region at a pixel, or all matching colors.',
  {...coordinate,...color,tolerance,contiguous:z.boolean().default(true)},(project,data,args)=>{
    const {x,y}=args, {width:w,height:h}=project;
    if (x<0 || y<0 || x>=w || y>=h) {
      if (args.clip) return 0;
      throw new AssetError('OUT_OF_BOUNDS','Fill origin is outside the canvas.');
    }
    const start=y*w+x, target=data[start], match=matches(target,args.tolerance);
    if (!args.contiguous) return data.reduce((count,color,i)=>{
      if (!match(color)) return count;
      data[i]=args.color; return count+1;
    },0);
    if (target===args.color && args.tolerance===0) return 0;
    const visited=new Uint8Array(data.length), queue=new Int32Array(data.length);
    visited[start]=1; queue[0]=start;
    let count=0, end=1;
    for (let i=0;i<end;i++) {
      const pos=queue[i], col=pos%w;
      if (!match(data[pos])) continue;
      data[pos]=args.color;count++;
      const neighbors=[];
      if (col>0) neighbors.push(pos-1);
      if (col<w-1) neighbors.push(pos+1);
      if (pos>=w) neighbors.push(pos-w);
      if (pos+w<data.length) neighbors.push(pos+w);
      for (const neighbor of neighbors) if (!visited[neighbor]) { visited[neighbor]=1;queue[end++]=neighbor; }
    }
    return count;
  });

const edges=[[1,0],[-1,0],[0,1],[0,-1]];
const corners=[...edges,[1,1],[1,-1],[-1,1],[-1,-1]];
const onCanvas=(project,x,y)=>x>=0&&y>=0&&x<project.width&&y<project.height;
const get=(data,project,x,y)=>onCanvas(project,x,y) ? data[y*project.width+x] : null;

draw('outline','Outline','Draw an inner or outer outline around visible pixels.',
  {...color,mode:z.enum(['outer','inner']).default('outer'),corners:z.boolean().default(true)},(project,data,args)=>{
    const before=data.slice(), inner=args.mode==='inner';
    const chosen=args.corners ? corners : edges;
    let count=0;
    for (let y=0;y<project.height;y++) for (let x=0;x<project.width;x++) {
      const i=y*project.width+x;
      if (visible(before[i])!==inner) continue;
      if (chosen.some(([dx,dy])=>visible(get(before,project,x+dx,y+dy))!==inner)) {
        data[i]=args.color; count++;
      }
    }
    return count;
  });
draw('shade','Shade Artwork','Shade edges according to a directional light.',
  {light:directions.default('top-left'),steps:z.number().int().min(1).max(3).default(1)},(project,data,args)=>{
    const before=data.slice(), dx=args.light.includes('right') ? 1 : args.light.includes('left') ? -1 : 0;
    const dy=args.light.includes('top') ? -1 : args.light.includes('bottom') ? 1 : 0;
    let count=0;
    for (let y=0;y<project.height;y++) for (let x=0;x<project.width;x++) {
      const index=y*project.width+x;
      if (!visible(before[index])) continue;
      const highlight=!visible(get(before,project,x+dx,y+dy)), shadow=!visible(get(before,project,x-dx,y-dy));
      if (highlight===shadow) continue;
      const color=rgba(before[index]), increase=(highlight ? 1 : -1)*args.steps*19;
      data[index]=hex([...[0,1,2].map(i=>Math.max(0,Math.min(255,color[i]+increase))),color[3]]);
      count++;
    }
    return count;
  });

const mod=(number,size)=>((number%size)+size)%size;
draw('shift','Shift Pixels','Translate a layer with optional wrap.',
  {dx:s.coord,dy:s.coord,wrap:z.boolean().default(false)},(project,data,args)=>{
    const before=data.slice(), {width:w,height:h}=project;
    data.fill(null);
    let count=0;
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const color=before[y*w+x];
      if (color===null) continue;
      const nx=args.wrap ? mod(x+args.dx,w) : x+args.dx,ny=args.wrap ? mod(y+args.dy,h) : y+args.dy;
      if (onCanvas(project,nx,ny)) { data[ny*w+nx]=color;count++; }
    }
    return count;
  });
draw('flip','Flip Pixels','Flip the selected layer horizontally or vertically.',
  {axis:z.enum(['x','y'])},(project,data,args)=>{
    const before=data.slice(), {width:w,height:h}=project;
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      data[y*w+x]=before[(args.axis==='y' ? h-1-y : y)*w+(args.axis==='x' ? w-1-x : x)];
    }
    return data.length;
  });

function scale2x(input,width,height) {
  const output=blank(width*2,height*2);
  const at=(x,y)=>input[Math.max(0,Math.min(height-1,y))*width+Math.max(0,Math.min(width-1,x))];
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const b=at(x,y-1),d=at(x-1,y),e=at(x,y),f=at(x+1,y),h=at(x,y+1);
    const i=y*4*width+x*2, edge=b!==h && d!==f;
    output[i]=edge && d===b ? d : e;
    output[i+1]=edge && b===f ? f : e;
    output[i+width*2]=edge && d===h ? d : e;
    output[i+width*2+1]=edge && h===f ? f : e;
  }
  return output;
}

draw('rotate','Rotate Pixels','Rotate around the canvas center with nearest or RotSprite sampling.',
  {angle:z.number().min(-360).max(360),algorithm:z.enum(['nearest','rotsprite']).default('nearest')},(project,data,args)=>{
    const {width:w,height:h}=project;
    let before=data.slice();
    const angle=args.angle*Math.PI/180, cos=Math.cos(angle),sin=Math.sin(angle);
    let factor=1;
    if (args.algorithm==='rotsprite' && args.angle%90) {
      if (w*h*64>8_388_608) throw new AssetError('LIMIT_EXCEEDED','Region is too large for RotSprite.');
      while (factor<8) { before=scale2x(before,w*factor,h*factor); factor*=2; }
    }
    if (!args.clip && args.angle%360) {
      for (let y=0;y<h;y++) for (let x=0;x<w;x++) if (data[y*w+x]!==null) {
        const sx=x-(w-1)/2, sy=y-(h-1)/2;
        if (!onCanvas(project,Math.round(sx*cos-sy*sin+(w-1)/2),Math.round(sx*sin+sy*cos+(h-1)/2))) {
          throw new AssetError('OUT_OF_BOUNDS','Rotated artwork extends outside the canvas.');
        }
      }
    }
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const dx=x+0.5-w/2, dy=y+0.5-h/2;
      const sx=Math.floor((dx*cos+dy*sin+w/2)*factor+1e-9), sy=Math.floor((-dx*sin+dy*cos+h/2)*factor+1e-9);
      data[y*w+x]=sx>=0&&sy>=0&&sx<w*factor&&sy<h*factor ? before[sy*w*factor+sx] : null;
    }
    return data.length;
  });

draw('scale_region','Scale Region','Resize a pixel region at its original top-left corner.',
  {...optionalRect,factor:z.number().min(0.0625).max(16),algorithm:z.enum(['nearest','scale2x']).default('nearest')},(project,data,args)=>{
    const rect=rectOf(project,args), {x,y,w,h}=rect;
    bounds(project,rect,args.clip);
    const width=Math.max(1,Math.round(w*args.factor)),height=Math.max(1,Math.round(h*args.factor));
    if (args.algorithm==='scale2x' && args.factor!==2) throw new AssetError('INVALID_ARGUMENT','Scale2x requires factor 2.');
    const target={x,y,w:width,h:height};
    bounds(project,target,args.clip);
    const source=Array.from({length:w*h},(_,i)=>get(data,project,x+i%w,y+Math.floor(i/w)));
    const smooth=args.algorithm==='scale2x' ? scale2x(source,w,h) : null;
    each(project,rect,true,(_x,_y,i)=>{data[i]=null;return true;});
    return each(project,target,true,(px,py,i)=>{
      const dx=px-x,dy=py-y;
      data[i]=smooth ? smooth[dy*width+dx] : source[Math.floor(dy*h/height)*w+Math.floor(dx*w/width)];
      return true;
    });
  });

operation('copy_region','Copy Pixel Region','Copy between layers or frames with replace or source-over compositing.',{
  from:z.object({frame:s.ref,layer:s.layerRef,...s.bounds.shape}),
  to:z.object({frame:s.ref,layer:s.layerRef,...coordinate}),
  mode:z.enum(['replace','over']).default('replace'),
},(project,args)=>{
  const {from,to}=args;
  const source=project.frames[frameIndex(project,from.frame)].pixels[project.layers[layerIndex(project,from.layer)].id];
  const dest=project.frames[frameIndex(project,to.frame)].pixels[project.layers[layerIndex(project,to.layer)].id];
  bounds(project,from,args.clip);
  const snapshot=source===dest ? source.slice() : source;
  const count=each(project,{...to,w:from.w,h:from.h},args.clip,(x,y,i)=>{
    const sx=from.x+x-to.x, sy=from.y+y-to.y;
    if (!onCanvas(project,sx,sy)) return false;
    const color=get(snapshot,project,sx,sy);
    if (args.mode==='over') {
      if (!color) return false;
      const result=rgba(dest[i]);
      composite(result,0,rgba(color));
      dest[i]=hex(result);
    } else dest[i]=color;
    return true;
  });
  return { count };
});

operation('mirror_frame','Mirror Frames','Append horizontal copies of frames or a selected animation range.',
  {frame:frameSet.optional(),tag:s.name.optional(),name:s.name.optional()},(project,args)=>{
    const selected=frameIndices(project,args.tag ? {tag:args.tag} : args.frame ?? 0), start=project.frames.length;
    enforceBudget(project.width,project.height,start+selected.length,project.layers.length);
    const ids=[];
    for (const index of selected) {
      const copy=insertFrame(project,{duplicate:index});
      for (const layer of project.layers) operations.get('flip').run(project,{ frame:copy.index,layer:layer.id,axis:'x' });
      const frame=project.frames[copy.index];
      if (frame.pivot) frame.pivot.x=1-frame.pivot.x;
      if (frame.hitboxes) for (const box of frame.hitboxes) box.x=project.width-box.x-box.w;
      if (frame.points) for (const point of frame.points) point.x=project.width-point.x;
      ids.push(copy.frameId);
    }
    if (args.name || args.tag) operations.get('set_tag').run(project,{name:args.name || args.tag+'-left',from:start,to:project.frames.length-1,loop:'forward'});
    return { frameIds:ids };
  },false);
draw('clear','Clear Pixels','Clear a rectangular selection or an entire layer.',
  optionalRect,(project,data,args)=>each(project,rectOf(project,args),args.clip,(_x,_y,i)=>{ data[i]=null; return true; }));

operation('set_palette','Set Project Palette','Save a built-in or custom palette on the project.',
  {palette:paletteInput},(project,args)=>{ project.palette=paletteFor(args.palette);return {palette:project.palette}; },false);
operation('quantize_to_palette','Quantize to Palette','Remap selected layers and frames to the project palette.',
  {palette:paletteInput.optional(),frame:frameSet.default('all'),layer:s.layerRef.optional(),dither:dither.default('none')},(project,args)=>{
    const palette=args.palette ? paletteFor(args.palette) : project.palette;
    if (!palette) throw new AssetError('INVALID_ARGUMENT','Choose or set a palette first.');
    const frames=frameIndices(project,args.frame), layers=args.layer ? [project.layers[layerIndex(project,args.layer)]] : project.layers;
    for (const i of frames) for (const layer of layers) {
      const frame=project.frames[i];
      frame.pixels[layer.id]=quantizeRaster(frame.pixels[layer.id],project.width,project.height,palette,args.dither);
    }
    project.palette=palette;
    return { frames:frames.length,layers:layers.length,palette };
  });

export const paletteMapping=z.record(s.colorHex,s.pixelColor);
export function swapPalette(project,args) {
  const map=new Map(Object.entries(args.mapping).map(([from,to])=>[s.normalizeColor(from),to]));
  let count=0;
  for (const frame of project.frames) for (const data of Object.values(frame.pixels)) {
    data.forEach((color,i)=>{ if (map.has(color)) { data[i]=map.get(color); count++; } });
  }
  if (project.palette) project.palette=[...new Set(project.palette.map(color=>map.has(color) ? map.get(color) : color).filter(Boolean))];
  if (!project.palette?.length) delete project.palette;
  return { count };
}
operation('swap_palette','Swap Palette','Replace exact palette colors across the project.',
  { mapping:paletteMapping },swapPalette);
