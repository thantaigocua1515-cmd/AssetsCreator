import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { newProject, blank } from '../src/project.js';
import * as s from './schema.mjs';
import { AssetError } from './errors.mjs';
import { createProject, enforceBudget, getProject } from './store.mjs';
import { checkPosition, frameIndex, insertFrame, insertLayer, operation, operations, summary } from './project-ops.mjs';
import { persistFile, projectAtlas } from './export.mjs';
import { raster } from './composite.mjs';
import { allocate, pngContent } from './preview.mjs';
import { paletteFor } from './palette.mjs';
import { slug } from './filenames.mjs';
import { PNG } from 'pngjs';

export const templates = ['character-4dir','character-8dir','topdown-rpg-character','platformer-character','item-icons-16','ui-9slice','vfx-strip','bitmap-font'];

export async function tileset(args) {
  const width=args.columns*args.tileWidth, height=args.rows*args.tileHeight;
  s.dimension.parse(width);s.dimension.parse(height);
  const project=newProject(args.name || 'Tileset',width,height);
  project.kind='tileset';
  project.game={ tileset:{ tileWidth:args.tileWidth,tileHeight:args.tileHeight,columns:args.columns,rows:args.rows } };
  return summary(await createProject(project));
}

export async function template(args) {
  const name=args.name || args.template, size=args.size;
  if (args.template==='item-icons-16') return tileset({name,tileWidth:size,tileHeight:size,columns:4,rows:4});
  if (args.template==='bitmap-font') return bitmapFont({name,glyphWidth:size,glyphHeight:size,charset:'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'});
  const project=newProject(name,size,size);
  project.game={ template:args.template,guides:[{ type:'pivot',x:size/2,y:size-1 }] };
  if (args.template==='ui-9slice') {
    project.kind='ui';
    const margin=Math.floor(size/3);
    project.game.nineSlice={ left:margin,right:margin,top:margin,bottom:margin };
  } else {
    const directions=args.template==='character-8dir' ? ['down','down-left','left','up-left','up','up-right','right','down-right'] :
      ['down','left','right','up'];
    const clips = args.template==='platformer-character' ? ['idle','run','jump','fall','attack'] :
      args.template==='vfx-strip' ? ['effect'] : directions.flatMap(side=>[`idle-${side}`,`walk-${side}`]);
    if (args.template==='vfx-strip') project.kind='vfx';
    else insertLayer(project,{name:'Details'});
    project.frames=[];
    for (const clip of clips) {
      const from=project.frames.length;
      const count=clip.startsWith('idle') ? 2 : 4;
      for (let i=0;i<count;i++) insertFrame(project,{name:`${clip}-${i}`});
      operations.get('set_tag').run(project,{name:clip,from,to:project.frames.length-1,loop:project.kind==='vfx' ? 'once' : 'forward'});
    }
  }
  return summary(await createProject(project));
}

export function tilesetInfo(project) {
  if (!project.game?.tileset) throw new AssetError('INVALID_ARGUMENT','Project is not a tileset.');
  return project.game.tileset;
}

const tileIndex = z.number().int().min(0).max(16_777_215);
function tileRect(info,tile) {
  checkPosition(tile,info.columns*info.rows);
  return { x:tile%info.columns*info.tileWidth,y:Math.floor(tile/info.columns)*info.tileHeight,w:info.tileWidth,h:info.tileHeight };
}
function tilePixels(project,tile,frame) {
  const rect=tileRect(tilesetInfo(project),tile);
  const image=raster(project,frameIndex(project,frame));
  const result=allocate(rect.w,rect.h);
  PNG.bitblt(image,result,rect.x,rect.y,rect.w,rect.h,0,0);
  return result;
}

operation('set_tile','Paint Tile','Paint symbolic pixels inside a tileset cell.',
  { tile:tileIndex,frame:s.ref.default(0),layer:s.layerRef.default('base'),...s.rowPixels.shape },(project,args)=>{
    const cell=tileRect(tilesetInfo(project),args.tile);
    const outside=args.rows.length>cell.h || args.rows.some(row=>row.length>cell.w);
    if (outside && !args.clip) throw new AssetError('OUT_OF_BOUNDS','Pixel rows exceed the tile cell.');
    return { tile:args.tile,...operations.get('draw_pixel_rows').run(project,{...args,x:cell.x,y:cell.y,
      rows:args.rows.slice(0,cell.h).map(row=>row.slice(0,cell.w))}) };
  });

export function checkSeamless(project,args) {
  const png=tilePixels(project,args.tile,args.frame);
  const mismatches=[];
  const at=(x,y)=>png.data.readUInt32BE((y*png.width+x)*4);
  const vertical=new Set(),horizontal=new Set();
  for(let x=0;x<png.width;x++) for(let y=0;y<png.height-1;y++) {
    vertical.add(`${at(x,y)},${at(x,y+1)}`);
  }
  for(let y=0;y<png.height;y++) for(let x=0;x<png.width-1;x++) {
    horizontal.add(`${at(x,y)},${at(x+1,y)}`);
  }
  for(let x=0;x<png.width;x++) {
    const first=at(x,png.height-1),second=at(x,0);
    if(first!==second && !vertical.has(`${first},${second}`)) mismatches.push({edge:'vertical',index:x});
  }
  for(let y=0;y<png.height;y++) {
    const first=at(png.width-1,y),second=at(0,y);
    if(first!==second && !horizontal.has(`${first},${second}`)) mismatches.push({edge:'horizontal',index:y});
  }
  return { seamless:mismatches.length===0,mismatches };
}

const cardinal=[1,2,4,8], corners=[[1,8,16],[1,2,32],[4,8,64],[4,2,128]];
const blobMasks=Array.from({length:256},(_,i)=>i).filter(mask=>corners.every(([a,b,c])=> !(mask&c) || ((mask&a)&&(mask&b))));
const maskNames=['north','east','south','west','northWest','northEast','southWest','southEast'];
const innerCorners=['innerNorthWest','innerNorthEast','innerSouthWest','innerSouthEast'];

function darken(image,x,y,factor) {
  const i=(y*image.width+x)*4;
  for(let channel=0;channel<3;channel++) image.data[i+channel]=Math.round(image.data[i+channel]*factor);
}

function darkenSides(center,sides) {
  const image=allocate(center.width,center.height);
  center.data.copy(image.data);
  for(const side of sides) for(let depth=0;depth<2;depth++) {
    const shade=depth===0 ? 0.55 : 0.8;
    if(side==='north' || side==='south') {
      const y=side==='north' ? depth : center.height-1-depth;
      for(let x=0;x<center.width;x++) darken(image,x,y,shade);
    } else {
      const x=side==='west' ? depth : center.width-1-depth;
      for(let y=0;y<center.height;y++) darken(image,x,y,shade);
    }
  }
  return image;
}

function outerCorner(center,sides,x,y) {
  const image=darkenSides(center,sides);
  image.data[(y*image.width+x)*4+3]=0;
  return image;
}

function innerCorner(center,x,y) {
  const image=allocate(center.width,center.height);
  center.data.copy(image.data);
  for(let dy=0;dy<2;dy++) for(let dx=0;dx<2;dx++) {
    const px=x+dx,py=y+dy;
    const depth=Math.min(Math.min(px,center.width-1-px),Math.min(py,center.height-1-py));
    darken(image,px,py,depth===0 ? 0.55 : 0.8);
  }
  return image;
}

async function makeA2(project,args,center,pieces,inners) {
  const w=center.width,h=center.height;
  if (w%2 || h%2) throw new AssetError('INVALID_ARGUMENT','RPG Maker A2 needs even tile dimensions.');
  s.dimension.parse(w*2);s.dimension.parse(h*3);
  const cw=w/2,ch=h/2;
  const target=newProject(args.name || (project.name+' A2').slice(0,100),w*2,h*3);
  const masks=[...blobMasks,255];
  target.kind='tileset';
  target.game={tileset:{tileWidth:w,tileHeight:h,columns:2,rows:3,scheme:'rpgmaker-a2'}};
  const sheet=allocate(target.width,target.height);
  const outer=maskNames.slice(4).map(key=>pieces[key]);
  for (let i=0;i<4;i++) {
    const x=i%2*cw,y=Math.floor(i/2)*ch;
    PNG.bitblt(outer[i],sheet,x,y,cw,ch,x,y);
    PNG.bitblt(inners[i],sheet,x,y,cw,ch,w+x,y);
  }
  const quadrants=[
    [[outer[0],0],[pieces.north,1],[pieces.north,0],[outer[1],1]],
    [[pieces.west,2],[center,3],[center,2],[pieces.east,3]],
    [[pieces.west,0],[center,1],[center,0],[pieces.east,1]],
    [[outer[2],2],[pieces.south,3],[pieces.south,2],[outer[3],3]],
  ];
  quadrants.forEach((row,y)=>row.forEach(([source,quarter],x)=>{
    PNG.bitblt(source,sheet,quarter%2*cw,Math.floor(quarter/2)*ch,cw,ch,x*cw,(y+2)*ch);
  }));
  target.frames[0].pixels.base=target.frames[0].pixels.base.map((_,i)=>{
    const pixel=sheet.data.subarray(i*4,i*4+4);
    return pixel[3] ? '#'+pixel.toString('hex') : null;
  });
  return {...summary(await createProject(target)),masks};
}

export async function makeAutotile(args) {
  const {project}=await getProject(args.projectId);
  const info=tilesetInfo(project), w=info.tileWidth,h=info.tileHeight;
  if (w<2 || h<2) throw new AssetError('INVALID_ARGUMENT','An autotile needs tiles at least 2 × 2.');
  const center=tilePixels(project,args.source.center,args.frame);
  const edgeSides=['north','east','south','west'];
  const pieces=Object.fromEntries(maskNames.slice(0,4).map((key,index)=>[
    key,args.source[key]===undefined ? darkenSides(center,[edgeSides[index]]) : tilePixels(project,args.source[key],args.frame),
  ]));
  const cornerSides=[['north','west'],['north','east'],['south','west'],['south','east']];
  const cornerPixels=[[0,0],[w-1,0],[0,h-1],[w-1,h-1]];
  const innerPixels=[[0,0],[w-2,0],[0,h-2],[w-2,h-2]];
  maskNames.slice(4).forEach((key,index)=>{
    pieces[key]=args.source[key]===undefined
      ? outerCorner(center,cornerSides[index],...cornerPixels[index])
      : tilePixels(project,args.source[key],args.frame);
  });
  const inners=Object.fromEntries(innerCorners.map((key,index)=>[
    key,args.source[key]===undefined ? innerCorner(center,...innerPixels[index]) : tilePixels(project,args.source[key],args.frame),
  ]));
  if (args.scheme==='rpgmaker-a2') return makeA2(project,args,center,pieces,innerCorners.map(key=>inners[key]));
  const masks=args.scheme==='wang16' ? Array.from({length:16},(_,i)=>i) : blobMasks;
  const columns=args.scheme==='wang16' ? 4 : 8, rows=Math.ceil(masks.length/columns);
  s.dimension.parse(w*columns);s.dimension.parse(h*rows);
  const target=newProject(args.name || (project.name+' '+args.scheme).slice(0,100),w*columns,h*rows);
  target.kind='tileset';
  target.game={ tileset:{ tileWidth:w,tileHeight:h,columns,rows,scheme:args.scheme,masks } };
  const data=target.frames[0].pixels.base;
  masks.forEach((mask,i)=>{
    const left=i%columns*w,top=Math.floor(i/columns)*h;
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const vertical=y<h/2 ? 0 : 2, horizontal=x<w/2 ? 3 : 1;
      const corner=(y<h/2 ? 0 : 2)+(x<w/2 ? 0 : 1);
      const hasV=Boolean(mask&cardinal[vertical]), hasH=Boolean(mask&cardinal[horizontal]);
      const piece=!hasV && !hasH ? pieces[maskNames[corner+4]] : !hasV ? pieces[maskNames[vertical]] :
        !hasH ? pieces[maskNames[horizontal]] : args.scheme==='blob47' && !(mask&corners[corner][2]) ? inners[innerCorners[corner]] : center;
      const at=(y*w+x)*4, pixel=piece.data.subarray(at,at+4);
      data[(top+y)*target.width+left+x]=pixel[3] ? '#'+pixel.toString('hex') : null;
    }
  });
  const record=await createProject(target);
  return {...summary(record),masks};
}

export async function createTilemap(args) {
  const tiles=await getProject(args.tilesetId);
  const set=tilesetInfo(tiles.project);
  if (args.width*args.height>262144) throw new AssetError('LIMIT_EXCEEDED','Tilemap exceeds 262,144 cells.');
  const project=newProject(args.name || 'Tilemap',1,1);
  project.kind='tilemap';
  project.game={ tilemap:{ tilesetId:tiles.projectId,width:args.width,height:args.height,
    tileWidth:set.tileWidth,tileHeight:set.tileHeight,tileCount:set.columns*set.rows,cells:Array(args.width*args.height).fill(0) } };
  return summary(await createProject(project));
}

operation('paint_tilemap','Paint Tilemap','Write zero-based tile IDs or clear cells using null.',
  { cells:z.array(z.object({x:s.coord,y:s.coord,tile:tileIndex.nullable()})).min(1).max(16384) },(project,args)=>{
    const map=project.game?.tilemap;
    if (!map) throw new AssetError('INVALID_ARGUMENT','Project is not a tilemap.');
    let count=0;
    for (const {x,y,tile} of args.cells) {
      if (x<0 || y<0 || x>=map.width || y>=map.height || (tile!==null && tile>=map.tileCount)) {
        if (args.clip) continue;
        throw new AssetError('OUT_OF_BOUNDS','Tile or position is outside the map.',{x,y,tile});
      }
      map.cells[y*map.width+x]=tile===null ? 0 : tile+1;
      count++;
    }
    return { count };
  });

export async function exportTiled(args,origin) {
  const source=await getProject(args.projectId);
  const map=source.project.game?.tilemap;
  const record=map ? await getProject(map.tilesetId) : source;
  const set=tilesetInfo(record.project);
  const base=slug(source.project.name,source.projectId)+'-'+randomUUID().slice(0,8);
  const art=PNG.sync.write(raster(record.project,0));
  const png=await persistFile(base+'.png',art,'image/png',origin);
  const tileset={type:'tileset',version:'1.10',tiledversion:'1.10.2',name:record.project.name,
    tilewidth:set.tileWidth,tileheight:set.tileHeight,tilecount:set.columns*set.rows,columns:set.columns,
    image:png.name,imagewidth:record.project.width,imageheight:record.project.height,spacing:0,margin:0 };
  if (set.masks?.length) tileset.wangsets=[{name:set.scheme,type:set.scheme==='wang16' ? 'edge' : 'mixed',tile:-1,
    colors:[{name:'Connected',color:'#ffffff',tile:-1,probability:1}],
    wangtiles:set.masks.map((mask,tileid)=>({tileid,wangid:[1,32,2,128,4,64,8,16].map(bit=>Number(Boolean(mask&bit)))})),
  }];
  const tsj=await persistFile(base+'.tsj',JSON.stringify(tileset,null,2),'application/json',origin);
  const files=[png,tsj];
  if (map) {
    const payload={type:'map',version:'1.10',tiledversion:'1.10.2',orientation:'orthogonal',renderorder:'right-down',
      infinite:false,width:map.width,height:map.height,tilewidth:set.tileWidth,tileheight:set.tileHeight,nextlayerid:2,nextobjectid:1,
      tilesets:[{firstgid:1,source:tsj.name}],layers:[{type:'tilelayer',id:1,name:'Tiles',visible:true,opacity:1,x:0,y:0,width:map.width,height:map.height,data:map.cells}]};
    files.push(await persistFile(base+'.tmj',JSON.stringify(payload,null,2),'application/json',origin));
  }
  return { files };
}

const margin=z.number().int().min(0).max(2048);
operation('set_nine_slice','Set Nine-Slice','Save fixed border dimensions for scalable UI sprites.',
  {left:margin,right:margin,top:margin,bottom:margin},(project,args)=>{
    if (args.left+args.right>=project.width || args.top+args.bottom>=project.height) {
      throw new AssetError('OUT_OF_BOUNDS','Nine-slice borders must leave a center region.');
    }
    const value={left:args.left,right:args.right,top:args.top,bottom:args.bottom};
    (project.game ||= {}).nineSlice=value;
    return value;
  },false);

export function nineSlice(project,args) {
  const guide=project.game?.nineSlice;
  if (!guide) throw new AssetError('INVALID_ARGUMENT','Configure nine-slice borders first.');
  const {left,right,top,bottom}=guide;
  const source=raster(project,frameIndex(project,args.frame));
  const result=allocate(args.width,args.height);
  if (left+right>=source.width || top+bottom>=source.height || args.width<=left+right || args.height<=top+bottom) {
    throw new AssetError('OUT_OF_BOUNDS','Nine-slice borders must leave a center region.');
  }
  const axis=(at,size,old,a,b)=>at<a ? at : at>=size-b ? old-(size-at) : a+Math.floor((at-a)*(old-a-b)/(size-a-b));
  for(let y=0;y<result.height;y++) for(let x=0;x<result.width;x++) {
    const sx=axis(x,result.width,source.width,left,right),sy=axis(y,result.height,source.height,top,bottom);
    const at=(sy*source.width+sx)*4;
    result.data.set(source.data.subarray(at,at+4),(y*result.width+x)*4);
  }
  return {value:{width:result.width,height:result.height,mime:'image/png'},extra:[pngContent(result)]};
}

export async function bitmapFont(args) {
  const glyphs=[...new Set([...args.charset])];
  if (!glyphs.length || glyphs.length>500) throw new AssetError('LIMIT_EXCEEDED','Font must contain 1–500 distinct characters.');
  enforceBudget(args.glyphWidth,args.glyphHeight,glyphs.length,1);
  const project=newProject(args.name || 'Bitmap Font',args.glyphWidth,args.glyphHeight);
  project.kind='ui';
  project.game={ font:{ glyphs:glyphs.map(glyph=>glyph.codePointAt(0)) } };
  project.frames=[];
  glyphs.forEach(glyph=>insertFrame(project,{name:'U+'+glyph.codePointAt(0).toString(16).toUpperCase()}));
  return summary(await createProject(project));
}

export async function exportFont(record,args,origin) {
  const font=record.project.game?.font;
  if (!font) throw new AssetError('INVALID_ARGUMENT','Project is not a bitmap font.');
  const base=slug(record.project.name,record.projectId)+'-'+randomUUID().slice(0,8);
  const {bytes,layout}=projectAtlas(record,{layout:'grid',columns:args.columns,padding:args.padding,extrude:0,scale:1,trim:false},base+'.png');
  if(layout.frames.length!==font.glyphs.length) throw new AssetError('INVALID_ARGUMENT','The project frame count no longer matches its glyph set.');
  const {width,height,frames}=layout;
  const lines=[`info face=${JSON.stringify(record.project.name)} size=${record.project.height} bold=0 italic=0 charset="" unicode=1 stretchH=100 smooth=0 aa=1 padding=0,0,0,0 spacing=0,0`,
    `common lineHeight=${record.project.height} base=${record.project.height} scaleW=${width} scaleH=${height} pages=1 packed=0`,
    `page id=0 file="${base}.png"`,`chars count=${frames.length}`];
  frames.forEach((frame,i)=>lines.push(`char id=${font.glyphs[i]} x=${frame.x} y=${frame.y} width=${frame.w} height=${frame.h} xoffset=0 yoffset=0 xadvance=${frame.w} page=0 chnl=15`));
  return {files:await Promise.all([persistFile(base+'.png',bytes,'image/png',origin),
    persistFile(base+'.fnt',lines.join('\n')+'\n','text/plain',origin)])};
}

function effect(preset,x,y,progress,i) {
  const radius=Math.hypot(x,y), angle=Math.atan2(y,x);
  const noise=(Math.sin(13.1*x+23.7*y+12.4*i)*8999.31)%1;
  switch(preset) {
    case 'explosion': return radius+noise*0.16<0.25+Math.sin(progress*Math.PI)*0.68 ? 1-radius : 0;
    case 'smoke': return Math.hypot(x,y+progress*0.5)+noise*0.14<0.25+progress*0.48 ? (1-progress)*0.6+noise*0.3 : 0;
    case 'spark': return radius<0.18+progress*0.7 && Math.min(Math.abs(x),Math.abs(y))<0.085*(1-progress) ? 1-radius*0.45 : 0;
    case 'slash': return Math.abs(radius-0.65)<0.18*(1-progress) && Math.abs(angle-progress*4+2)<1.12 ? 1-Math.abs(radius-0.65) : 0;
    case 'magic-ring': return Math.abs(radius-0.25-progress*0.63)<0.1 ? 0.75+noise*0.2 : 0;
    case 'hit': return radius<0.55*(1-progress) && (Math.abs(x)+Math.abs(y)<0.3 || Math.abs(Math.abs(x)-Math.abs(y))<0.08) ? 1 : 0;
  }
}
export async function generateVfx(args) {
  const palette=args.palette ? paletteFor(args.palette) : ['#92365eff','#e95f55ff','#ff9d2eff','#ffdc80ff','#fff7d3ff'];
  const {size,frames,preset}=args;
  enforceBudget(size,size,frames,1);
  const project=newProject(args.name || preset,size,size);
  project.kind='vfx';project.palette=palette;project.frames=[];
  for (let i=0;i<frames;i++) {
    const frame=insertFrame(project,{name:`${preset}-${i}`});
    const data=project.frames[frame.index].pixels.base, progress=i/frames;
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
      const strength=effect(preset,(x+0.5)/size*2-1,(y+0.5)/size*2-1,progress,i);
      if(strength>0) data[y*size+x]=palette[Math.min(palette.length-1,Math.floor(strength*palette.length))];
    }
  }
  operations.get('set_tag').run(project,{name:preset,from:0,to:frames-1,loop:'once'});
  return summary(await createProject(project));
}
