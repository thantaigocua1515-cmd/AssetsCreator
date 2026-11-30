import { createHash, randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import { strToU8, zipSync } from 'fflate';
import { publicArtifact, saveArtifact } from './artifacts.mjs';
import { raster } from './composite.mjs';
import { scaled } from './preview.mjs';
import { AssetError } from './errors.mjs';
import { basePivot, frameDetails, getTag } from './project-ops.mjs';
import { slug } from './filenames.mjs';

export { raster };
export const exportFormats = ['aseprite-hash','aseprite-array','texturepacker','phaser3','godot-spriteframes','unity','css','raw-frames-zip'];
const checksum = data => createHash('sha256').update(data).digest('hex');
const json = value => JSON.stringify(value,null,2);
const maxArea = 33_554_432;

export async function persistFile(name,data,mime,origin,publish=false) {
  if (publish && !process.env.ASSETSTUDIO_PUBLIC_BLOB_TOKEN) {
    throw new AssetError('NOT_CONFIGURED','Configure a separate public Blob store with ASSETSTUDIO_PUBLIC_BLOB_TOKEN.',{missing:['ASSETSTUDIO_PUBLIC_BLOB_TOKEN']});
  }
  if (publish && !origin) {
    throw new AssetError('INVALID_ARGUMENT','Configure a separate public Blob store with ASSETSTUDIO_PUBLIC_BLOB_TOKEN.');
  }
  const url = await saveArtifact(name,data,mime,origin);
  const expiresAt = url.startsWith('https://') ? Number(new URL(url).searchParams.get('expires')) || null : null;
  const publicUrl=publish ? await publicArtifact(name,data,mime) : undefined;
  return { name,url,mime,bytes:Buffer.byteLength(data),sha256:checksum(data),
    expiresAt:expiresAt ? new Date(expiresAt).toISOString() : null,...(publicUrl && {publicUrl}) };
}

function crop(image) {
  let left=image.width, top=image.height, right=-1, bottom=-1;
  for (let y=0;y<image.height;y++) for (let x=0;x<image.width;x++) {
    if (!image.data[(y*image.width+x)*4+3]) continue;
    left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  const box = right<0 ? {x:0,y:0,w:1,h:1} : {x:left,y:top,w:right-left+1,h:bottom-top+1};
  if (box.w===image.width && box.h===image.height) return {image,box};
  const trimmed=new PNG({width:box.w,height:box.h});
  if (right>=0) PNG.bitblt(image,trimmed,box.x,box.y,box.w,box.h,0,0);
  return {image:trimmed,box};
}

function measure(entries,args) {
  const {padding,extrude}=args, edge=extrude*2, placements=[];
  const count=Math.min(args.columns,entries.length);
  if (args.layout === 'grid') {
    const width=Math.max(...entries.map(({image})=>image.width))+edge;
    const height=Math.max(...entries.map(({image})=>image.height))+edge;
    return { width:count*(width+padding)-padding,height:Math.ceil(entries.length/count)*(height+padding)-padding,
      placements:entries.map((_,i)=>({x:i%count*(width+padding)+extrude,y:Math.floor(i/count)*(height+padding)+extrude})) };
  }
  const sizes = entries.map(({image})=>({w:image.width+edge,h:image.height+edge}));
  const maxW = args.layout==='packed' ? Math.max(...sizes.map(size=>size.w),
    Math.ceil(Math.sqrt(sizes.reduce((total,{w,h})=>total+(w+padding)*(h+padding),0)))) : Infinity;
  let x=0,y=0,width=0,high=0,row=0,tag=entries[0].tag;
  for (let i=0;i<entries.length;i++) {
    const {w,h} = sizes[i], next=entries[i].tag;
    if (row && (x+w>maxW || (args.layout==='row-per-tag' && (tag!==next || row>=count)))) {
      y+=high+padding; x=0; high=0; row=0;
    }
    placements.push({x:x+extrude,y:y+extrude});
    width=Math.max(width,x+w); high=Math.max(high,h);
    x+=w+padding; row++; tag=next;
  }
  return { width,height:y+high,placements };
}

function extrudeImage(atlas,entry,position,amount) {
  const {image}=entry;
  const {x,y}=position;
  PNG.bitblt(image,atlas,0,0,image.width,image.height,x,y);
  for (let dy=-amount;dy<image.height+amount;dy++) for (let dx=-amount;dx<image.width+amount;dx++) {
    if (dx>=0 && dy>=0 && dx<image.width && dy<image.height) continue;
    const sx=Math.max(0,Math.min(image.width-1,dx)), sy=Math.max(0,Math.min(image.height-1,dy));
    const src=(sy*image.width+sx)*4, dst=((y+dy)*atlas.width+x+dx)*4;
    atlas.data.set(image.data.subarray(src,src+4),dst);
  }
}

function buildAtlas(entries,args,imageName,frameTags=[],slices=[]) {
  const dimensions=measure(entries,args);
  let {width,height}=dimensions;
  if (args.powerOfTwo) {
    width=2**Math.ceil(Math.log2(width)); height=2**Math.ceil(Math.log2(height));
  }
  if (width>16384 || height>16384 || width*height>maxArea) {
    throw new AssetError('LIMIT_EXCEEDED','Atlas is too large. Select fewer frames or reduce the scale or padding.');
  }
  const image=new PNG({width,height});
  const frames=entries.map((entry,i)=>{
    const {x,y}=dimensions.placements[i];
    const w=entry.image.width, h=entry.image.height;
    const sourceSize=entry.sourceSize ?? {w,h};
    const spriteSourceSize=entry.spriteSourceSize ?? {x:0,y:0,w,h};
    extrudeImage(image,entry,{x,y},args.extrude);
    return { name:entry.name ?? `frame-${i}`, x,y,w,h,frame:{x,y,w,h},sourceSize,spriteSourceSize,
      rotated:false,trimmed:sourceSize.w!==w || sourceSize.h!==h || spriteSourceSize.x!==0 || spriteSourceSize.y!==0,
      duration:entry.duration,pivot:entry.pivot ?? basePivot };
  });
  const bytes=PNG.sync.write(image);
  return { bytes, layout:{ width,height,frames,meta:{ app:'AssetStudio',version:'1.2.0',image:imageName,
    size:{w:width,h:height},scale:String(args.scale),frameTags,slices,contentHash:checksum(bytes) } } };
}

export async function writeAtlas(entries,base,columns,padding,origin) {
  const output=buildAtlas(entries,{columns,padding,extrude:0,layout:'grid',scale:1},base+'.png');
  return deliver(base,output,undefined,origin);
}

function atlasMetadata(layout,format) {
  const {frames,meta}=layout;
  if (!format) return layout;
  const names=new Set();
  const hash=Object.fromEntries(frames.map((item,i)=>{
    let name=item.name;
    if (format==='aseprite-hash' && names.has(name)) {
      name=`${item.name}-${i}`;
      let suffix=1;
      while (names.has(name)) name=`${item.name}-${i}-${suffix++}`;
    }
    names.add(name);
    return [name,item];
  }));
  if (format==='aseprite-array') return { frames:frames.map((item,i)=>({...item,filename:String(i)})),meta };
  if (format==='phaser3') return { textures:[{ image:meta.image,format:'RGBA8888',size:meta.size,scale:Number(meta.scale),
    frames:frames.map(item=>({...item,filename:item.name})) }],meta };
  return { frames:hash,meta };
}

function godot(layout) {
  const {frames,meta}=layout;
  const tags=meta.frameTags.length ? meta.frameTags : [{ name:'default',from:0,to:frames.length-1,direction:'forward' }];
  const groups=tags.map(tag=>{
    let selected=Array.from({length:tag.to-tag.from+1},(_,i)=>tag.from+i);
    if (tag.direction==='reverse') selected.reverse();
    if (tag.direction==='pingpong') selected=[...selected,...selected.slice(1,-1).reverse()];
    return `{"frames": [${selected.map(i=>`{"duration": ${frames[i].duration/100}, "texture": SubResource("Frame_${i}")}`).join(', ')}], "loop": ${tag.direction!=='once'}, "name": &${JSON.stringify(tag.name)}, "speed": 10.0}`;
  });
  const header=`[gd_resource type="SpriteFrames" load_steps=${frames.length+2} format=3]\n\n[ext_resource type="Texture2D" path="res://${meta.image}" id="1"]`;
  const textures=frames.map((item,i)=>`[sub_resource type="AtlasTexture" id="Frame_${i}"]\natlas = ExtResource("1")\nregion = Rect2(${item.x}, ${item.y}, ${item.w}, ${item.h})\nmargin = Rect2(${item.spriteSourceSize.x}, ${item.spriteSourceSize.y}, ${item.sourceSize.w-item.w}, ${item.sourceSize.h-item.h})`);
  return [header,...textures,'[resource]\nanimations = ['+groups.join(',\n')+']'].join('\n\n')+'\n';
}

function unity({frames,meta,height},id) {
  const sprites=frames.map((item,i)=>{
    const ox=(item.sourceSize.w*item.pivot.x-item.spriteSourceSize.x)/item.w;
    const oy=1-(item.sourceSize.h*item.pivot.y-item.spriteSourceSize.y)/item.h;
    return `    - serializedVersion: 2\n      name: ${JSON.stringify(item.name)}\n      rect: {x: ${item.x}, y: ${height-item.y-item.h}, width: ${item.w}, height: ${item.h}}\n      alignment: 9\n      pivot: {x: ${ox}, y: ${oy}}\n      border: {x: 0, y: 0, z: 0, w: 0}\n      spriteID: ${checksum(id+':'+i).slice(0,32)}\n      internalID: ${21300000+i}`;
  }).join('\n');
  return `fileFormatVersion: 2\nguid: ${checksum(id+':'+meta.image).slice(0,32)}\nTextureImporter:\n  serializedVersion: 13\n  mipmaps:\n    enableMipMap: 0\n  textureSettings:\n    filterMode: 0\n  spriteMode: 2\n  spritePixelsToUnits: 100\n  alphaIsTransparency: 1\n  textureType: 8\n  spriteSheet:\n    serializedVersion: 2\n    sprites:\n${sprites}\n    nameFileIdTable:\n${frames.map((item,i)=>`      ${JSON.stringify(item.name)}: ${21300000+i}`).join('\n')}\n`;
}

function css(layout) {
  return layout.frames.map((item,i)=>{
    const source=item.spriteSourceSize;
    return `.sprite-${i} { width: ${item.sourceSize.w}px; height: ${item.sourceSize.h}px; position: relative; }\n.sprite-${i}::after { content: ""; position: absolute; left: ${source.x}px; top: ${source.y}px; width: ${item.w}px; height: ${item.h}px; background: url("${layout.meta.image}") -${item.x}px -${item.y}px; image-rendering: pixelated; }`;
  }).join('\n')+'\n';
}

function rawZip(layout,bytes) {
  const image=PNG.sync.read(bytes);
  const files={'manifest.json':strToU8(json(layout))};
  layout.frames.forEach((item,i)=>{
    const padded=new PNG({width:item.sourceSize.w,height:item.sourceSize.h});
    PNG.bitblt(image,padded,item.x,item.y,item.w,item.h,item.spriteSourceSize.x,item.spriteSourceSize.y);
    files[`frames/${String(i).padStart(3,'0')}-${slug(item.name)}.png`]=PNG.sync.write(padded);
  });
  return zipSync(files,{level:1});
}

async function deliver(base,output,format,origin,id=base,publish=false) {
  const {bytes,layout}=output;
  const specs=[
    [base+'.png',bytes,'image/png'],
    [base+'.json',json(atlasMetadata(layout,format)),'application/json'],
  ];
  if (format==='godot-spriteframes') specs.push([base+'.tres',godot(layout),'text/plain']);
  if (format==='unity') specs.push([base+'.png.meta',unity(layout,id),'text/plain']);
  if (format==='css') specs.push([base+'.css',css(layout),'text/css']);
  if (format==='raw-frames-zip') specs.push([base+'.zip',rawZip(layout,bytes),'application/zip']);
  const files=await Promise.all(specs.map(spec=>persistFile(...spec,origin,publish)));
  return { png:files[0].url,json:files[1].url,layout,files };
}

function selection(project,args) {
  const tags=(project.tags || []);
  const picked=args.tags?.length ? args.tags.map(name=>getTag(project,name)) : tags;
  const wanted = args.tags?.length ? new Set(picked.flatMap(tag=>Array.from({length:tag.to-tag.from+1},(_,i)=>tag.from+i))) : null;
  const defaultOrder=project.frames.map((_,i)=>i).filter(i=>!wanted || wanted.has(i));
  const grouped=args.layout==='row-per-tag' ? new Set(picked.flatMap(tag=>defaultOrder.filter(i=>i>=tag.from && i<=tag.to))) : new Set();
  const indices=[...grouped,...defaultOrder.filter(i=>!grouped.has(i))];
  const frameTags=picked.flatMap(tag=>{
    const used=indices.flatMap((i,index)=>i>=tag.from && i<=tag.to ? [index] : []);
    if (!used.length) return [];
    if (used.at(-1)-used[0]+1!==used.length) {
      throw new AssetError('INVALID_ARGUMENT','Cannot export overlapping tags in this row order. Use grid or packed layout.');
    }
    return [{ name:tag.name,from:used[0],to:used.at(-1),direction:tag.loop }];
  });
  return {indices,frameTags};
}

export function projectAtlas(record,args,imageName,selectedLayer) {
  const {project}=record,details=frameDetails(project);
  const {indices,frameTags}=selection(project,args);
  if (project.width*project.height*args.scale**2*indices.length>maxArea*2) {
    throw new AssetError('LIMIT_EXCEEDED','Selected frames exceed the export pixel budget.');
  }
  const names=new Set(), slices=new Map();
  const entries=indices.map((input,index)=>{
    const detail=details[input], hit=frameTags.find(tag=>index>=tag.from && index<=tag.to);
    const raw=raster(project,input,selectedLayer ? [selectedLayer] : undefined);
    const trimmed=args.trim ? crop(raw) : {image:raw,box:{x:0,y:0,w:raw.width,h:raw.height}};
    const { scale }=args;
    const frameName=project.frames[input].name || (hit ? `${hit.name}-${index-hit.from}` : detail.name);
    let name=frameName;
    while (names.has(name)) name += '-'+index;
    names.add(name);
    for (const marker of [...(detail.hitboxes || []),...(detail.points || [])]) {
      if (!slices.has(marker.name)) slices.set(marker.name,{name:marker.name,keys:[]});
      slices.get(marker.name).keys.push({frame:index,bounds:{x:marker.x*scale,y:marker.y*scale,w:(marker.w || 0)*scale,h:(marker.h || 0)*scale}});
    }
    return {image:scaled(trimmed.image,scale),name,tag:hit?.name,duration:detail.duration,pivot:detail.pivot || project.pivot || basePivot,
      sourceSize:{w:raw.width*scale,h:raw.height*scale},
      spriteSourceSize:Object.fromEntries(Object.entries(trimmed.box).map(([key,value])=>[key,value*scale])) };
  });
  return buildAtlas(entries,args,imageName,frameTags,[...slices.values()]);
}

export async function exportAtlas(record,args,origin) {
  const {projectId,revision,project}=record;
  const base=slug(project.name,projectId)+'-r'+revision+'-'+randomUUID().slice(0,8);
  const primary=await deliver(base,projectAtlas(record,args,base+'.png'),args.format,origin,projectId,args.public);
  if (args.splitLayers) for (const layer of project.layers) {
    const layerBase=base+'-'+slug(layer.name,'layer',22)+'-'+layer.id.substring(0,8);
    const output=await deliver(layerBase,projectAtlas(record,args,layerBase+'.png',layer.id),args.format,origin,projectId,args.public);
    primary.files.push(...output.files);
  }
  return primary;
}

export async function exportBundle(records,args,origin) {
  const files={}, projects=[];
  const base='bundle-'+randomUUID();
  let bytes=0;
  for (const record of records) {
    const name=slug(record.project.name,record.projectId)+'-'+record.projectId;
    const output=projectAtlas(record,args,name+'.png');
    bytes+=output.bytes.length;
    if (bytes>32*1024*1024) throw new AssetError('LIMIT_EXCEEDED','Bundle exceeds 32 MiB.');
    files[name+'.png']=output.bytes;
    files[name+'.json']=strToU8(json(atlasMetadata(output.layout,args.format)));
    if (args.format==='godot-spriteframes') files[name+'.tres']=strToU8(godot(output.layout));
    if (args.format==='unity') files[name+'.png.meta']=strToU8(unity(output.layout,record.projectId));
    if (args.format==='css') files[name+'.css']=strToU8(css(output.layout));
    if (args.format==='raw-frames-zip') files[name+'.zip']=rawZip(output.layout,output.bytes);
    projects.push({projectId:record.projectId,revision:record.revision,image:name+'.png',manifest:name+'.json',sha256:output.layout.meta.contentHash});
  }
  const manifest=json({app:'AssetStudio',projects});
  files['manifest.json']=strToU8(manifest);
  return { files:await Promise.all([
    persistFile(base+'.zip',zipSync(files,{level:1}),'application/zip',origin,args.public),
    persistFile(base+'.json',manifest,'application/json',origin,args.public),
  ]) };
}
