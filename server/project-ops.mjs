import { z } from 'zod';
import { blank, uid } from '../src/project.js';
import { AssetError, invalidInput } from './errors.mjs';
import * as s from './schema.mjs';
import { composite, hex, rgba } from './composite.mjs';
import { enforceBudget } from './store.mjs';

export function frameIndex(project,reference) {
  const index = typeof reference === 'number' ? reference : project.frames.findIndex(frame => frame.id === reference);
  if (!project.frames[index]) throw new AssetError('UNKNOWN_FRAME',`Unknown frame: ${reference}`,{ frame:reference });
  return index;
}
export function layerIndex(project,reference) {
  const byId = project.layers.findIndex(layer => layer.id === reference);
  if (byId >= 0) return byId;
  const matches = project.layers.filter(layer => layer.name === reference);
  if (matches.length > 1) throw new AssetError('DUPLICATE_NAME',`Layer name is ambiguous: ${reference}`);
  if (!matches.length) throw new AssetError('UNKNOWN_LAYER',`Unknown layer: ${reference}`,{ layer:reference });
  return project.layers.indexOf(matches[0]);
}
export function getTag(project,name) {
  const tag = project.tags?.find(tag => tag.name === name);
  if (!tag) throw new AssetError('UNKNOWN_TAG',`Unknown tag: ${name}`,{ tag:name });
  return tag;
}
export const frameDetails = project => project.frames.map(({pixels,...frame},i) => ({
  ...frame, name:frame.name || `frame-${i}`, duration:frame.duration ?? Math.round(1000/project.fps),
}));
export const basePivot = { x:0.5, y:0.5 };
export function summary(record,legacy=false) {
  const { projectId,revision,project,updatedAt } = record;
  const { name,width,height,fps,layers } = project;
  const details = frameDetails(project);
  return { projectId,revision,name,width,height,fps,layers,updatedAt, kind:project.kind || 'sprite',
    frames:legacy ? details.map(frame => frame.id) : details, frameDetails:details,
    tags:project.tags || [], palette:project.palette || null, pivot:project.pivot || basePivot,
    ...(project.game && { game:project.game }), ...(project.rig && { rig:project.rig }) };
}

function uniqueLayer(project,name,except) {
  if (project.layers.some(layer => layer.name === name && layer.id !== except)) {
    throw new AssetError('DUPLICATE_NAME',`Layer already exists: ${name}`,{ name });
  }
}

export function checkPosition(at,length) {
  if (at < 0 || at >= length) throw new AssetError('OUT_OF_BOUNDS',`Position ${at} is outside the available range.`,{ position:at });
}

export function editFrames(project,edit) {
  const before = project.frames.map(frame => frame.id);
  edit(project.frames);
  if (!project.tags?.length) return;
  const after = new Map(project.frames.map((frame,i) => [frame.id,i]));
  project.tags = project.tags.flatMap(tag => {
    const indices = before.slice(tag.from,tag.to+1).filter(id => after.has(id)).map(id => after.get(id));
    return indices.length ? [{ ...tag,from:Math.min(...indices),to:Math.max(...indices) }] : [];
  });
}

export function insertFrame(project,args = {}) {
  if (project.frames.length >= s.MAX_FRAMES) throw new AssetError('LIMIT_EXCEEDED','Frame limit reached.');
  enforceBudget(project.width,project.height,project.frames.length+1,project.layers.length);
  const at = args.at ?? project.frames.length;
  checkPosition(at,project.frames.length+1);
  const source = args.duplicate === undefined ? null : project.frames[frameIndex(project,args.duplicate)];
  const pixels = source ? structuredClone(source.pixels) :
    Object.fromEntries(project.layers.map(layer => [layer.id,blank(project.width,project.height)]));
  const frame = { id:uid(),pixels,
    ...(source?.pivot && { pivot:structuredClone(source.pivot) }),
    ...(source?.hitboxes && { hitboxes:structuredClone(source.hitboxes) }),
    ...(source?.points && { points:structuredClone(source.points) }),
    ...(args.name !== undefined && { name:args.name }),
    ...(args.duration !== undefined || source?.duration !== undefined ? { duration:args.duration ?? source.duration } : {}),
  };
  editFrames(project,frames => frames.splice(at,0,frame));
  return { frameId:frame.id, index:at };
}

export function insertLayer(project,args) {
  uniqueLayer(project,args.name);
  if (project.layers.length >= s.MAX_LAYERS) throw new AssetError('LIMIT_EXCEEDED','Layer limit reached.');
  enforceBudget(project.width,project.height,project.frames.length,project.layers.length+1);
  const at = args.at ?? 0;
  checkPosition(at,project.layers.length+1);
  const layer = { id:uid(), name:args.name, opacity:args.opacity ?? 1, visible:args.visible ?? true, blend:args.blend ?? 'normal' };
  project.layers.splice(at,0,layer);
  project.frames.forEach(frame => { frame.pixels[layer.id] = blank(project.width,project.height); });
  return { layerId:layer.id, index:at };
}

export function writePixel(project,data,x,y,color,clip) {
  if (x < 0 || y < 0 || x >= project.width || y >= project.height) {
    if (clip) return false;
    throw new AssetError('OUT_OF_BOUNDS','Pixel is outside the canvas.',{ x,y });
  }
  data[y*project.width+x] = color;
  return true;
}

function canvasResize(project,args) {
  const oldWidth = project.width, oldHeight = project.height;
  const { width,height } = args;
  enforceBudget(width,height,project.frames.length,project.layers.length);
  const [vertical,horizontal] = args.anchor === 'center' ? ['center','center'] : args.anchor.split('-');
  const offset = (diff,anchor) => anchor === 'center' ? Math.floor(diff/2) : ['right','bottom'].includes(anchor) ? diff : 0;
  const ox = offset(width-oldWidth,horizontal), oy = offset(height-oldHeight,vertical);
  const scale = args.mode === 'scale-nearest';
  for (const frame of project.frames) for (const layer of project.layers) {
    const input = frame.pixels[layer.id], output = blank(width,height);
    for (let y=0;y<height;y++) {
      const sy = scale ? Math.floor(y*oldHeight/height) : y-oy;
      if (sy < 0 || sy >= oldHeight) continue;
      for (let x=0;x<width;x++) {
        const sx = scale ? Math.floor(x*oldWidth/width) : x-ox;
        if (sx >= 0 && sx < oldWidth) output[y*width+x] = input[sy*oldWidth+sx];
      }
    }
    frame.pixels[layer.id] = output;
  }
  const transform = (x,y) => scale ? [x*width/oldWidth,y*height/oldHeight] : [x+ox,y+oy];
  for (const object of [project,...project.frames]) {
    if (object.pivot) {
      const [x,y] = transform(object.pivot.x*oldWidth,object.pivot.y*oldHeight);
      object.pivot = { x:x/width,y:y/height };
    }
    for (const target of [...(object.hitboxes || []),...(object.points || [])]) {
      const [x,y] = transform(target.x,target.y);
      target.x = 'w' in target ? Math.round(x) : x;
      target.y = 'h' in target ? Math.round(y) : y;
      if (scale && 'w' in target) {
        target.w = Math.max(1,Math.round(target.w*width/oldWidth));
        target.h = Math.max(1,Math.round(target.h*height/oldHeight));
      }
    }
  }
  if (project.rig) for (const bone of project.rig.bones) {
    bone.start = transform(...bone.start);
    bone.end = transform(...bone.end);
  }
  project.width = width;
  project.height = height;
  return { width,height };
}

const fieldChanges = (target,values,keys) => {
  const changed = {};
  for (const key of keys) if (values[key] !== undefined) target[key] = changed[key] = values[key];
  return changed;
};
const forLayer = { layer:s.layerRef };
const forFrameLayer = { frame:s.ref,...forLayer };
export const operations = new Map();
export function operation(key,title,description,shape,run,destructive=true) {
  operations.set(key,{ title,description, schema:z.object({ ...shape,clip:z.boolean().default(false) }).strict(),run,destructive });
}

operation('update_project','Update Project','Change the project name, frame rate or normalized pivot.',
  { name:s.name.optional(), fps:s.fps.optional(), pivot:s.point.optional() },
  (project,args) => fieldChanges(project,args,['name','fps','pivot']),false);
operation('resize_canvas','Resize Canvas','Crop or resample all layers and frames.',
  { width:s.dimension,height:s.dimension,
    anchor:z.enum(['top-left','top-center','top-right','center-left','center','center-right','bottom-left','bottom-center','bottom-right']).default('center'),
    mode:z.enum(['crop','scale-nearest']).default('crop') },canvasResize);
operation('add_frame','Add Frame','Insert a blank frame or duplicate an existing frame.',
  { duplicate:s.ref.optional(),at:s.index.optional(),name:s.name.optional(),duration:s.duration.optional() },insertFrame,false);
operation('update_frame','Update Frame','Set a frame name or duration.',
  { frame:s.ref,name:s.name.optional(),duration:s.duration.optional() },(project,args) => {
    const frame = project.frames[frameIndex(project,args.frame)];
    return { frameId:frame.id,...fieldChanges(frame,args,['name','duration']) };
  },false);
operation('delete_frames','Delete Frames','Delete frames while retaining at least one.',
  { frames:z.array(s.ref).min(1).max(s.MAX_FRAMES) },(project,args) => {
    const ids = new Set(args.frames.map(ref => project.frames[frameIndex(project,ref)].id));
    if (ids.size === project.frames.length) throw new AssetError('INVALID_ARGUMENT','At least one frame must remain.');
    editFrames(project,frames => {
      for (let i=frames.length-1;i>=0;i--) if (ids.has(frames[i].id)) frames.splice(i,1);
    });
    return { deleted:[...ids] };
  });
operation('move_frame','Move Frame','Move a frame to a zero-based index.',
  { frame:s.ref,to:s.index },(project,args) => {
    const from = frameIndex(project,args.frame);
    const frame = project.frames[from];
    checkPosition(args.to,project.frames.length);
    editFrames(project,frames=>frames.splice(args.to,0,...frames.splice(from,1)));
    return { frameId:frame.id,index:args.to };
  },false);
operation('add_layer','Add Layer','Insert a transparent layer.',
  { name:s.name,at:s.index.optional(),opacity:z.number().min(0).max(1).optional(),visible:z.boolean().optional(),blend:s.blend.optional() },insertLayer,false);
operation('update_layer','Update Layer','Change the name, visibility, opacity, or blend of a layer.',
  { ...forLayer,name:s.name.optional(),opacity:z.number().min(0).max(1).optional(),visible:z.boolean().optional(),blend:s.blend.optional() },
  (project,args) => {
    const layer = project.layers[layerIndex(project,args.layer)];
    if (args.name !== undefined) uniqueLayer(project,args.name,layer.id);
    return { layerId:layer.id,...fieldChanges(layer,args,['name','opacity','visible','blend']) };
  },false);
operation('delete_layer','Delete Layer','Remove a layer and its pixels from every frame.',forLayer,(project,args) => {
  const index = layerIndex(project,args.layer);
  if (project.layers.length === 1) throw new AssetError('INVALID_ARGUMENT','At least one layer must remain.');
  const [layer] = project.layers.splice(index,1);
  project.frames.forEach(frame => { delete frame.pixels[layer.id]; });
  return { deleted:layer.id };
});
operation('move_layer','Move Layer','Move a layer to a zero-based stack position.',
  { ...forLayer,to:s.index },(project,args) => {
    const index = layerIndex(project,args.layer);
    checkPosition(args.to,project.layers.length);
    const [layer] = project.layers.splice(index,1);
    project.layers.splice(args.to,0,layer);
    return { layerId:layer.id,index:args.to };
  },false);
operation('merge_layer_down','Merge Layer Down','Flatten a layer into the layer directly below it.',
  forLayer,(project,args) => {
    const index = layerIndex(project,args.layer);
    const up = project.layers[index], down = project.layers[index+1];
    if (!down) throw new AssetError('INVALID_ARGUMENT','There is no layer below the selected layer.');
    for (const frame of project.frames) {
      const lower = frame.pixels[down.id], upper = frame.pixels[up.id], result = Buffer.alloc(4);
      for (let i=0;i<lower.length;i++) {
        result.fill(0);
        if (down.visible && lower[i]) composite(result,0,rgba(lower[i]),down.opacity,down.blend);
        if (up.visible && upper[i]) composite(result,0,rgba(upper[i]),up.opacity,up.blend);
        lower[i] = hex(result);
      }
      delete frame.pixels[up.id];
    }
    Object.assign(down,{ visible:up.visible || down.visible, opacity:1,blend:'normal' });
    project.layers.splice(index,1);
    return { layerId:down.id,deleted:up.id };
  });
operation('set_tag','Set Animation Tag','Create or replace a named animation range.',
  { name:s.name,from:s.ref,to:s.ref,loop:s.loop.default('forward'),color:s.pixelColor.optional() },(project,args) => {
    const from = frameIndex(project,args.from), to = frameIndex(project,args.to);
    if (from > to) throw new AssetError('INVALID_ARGUMENT','Tag start must precede its end.');
    const tag = { name:args.name,from,to,loop:args.loop,...(args.color !== undefined && { color:args.color }) };
    const tags = project.tags ||= [];
    const index = tags.findIndex(tag => tag.name === args.name);
    if (index < 0) tags.push(tag);
    else tags[index] = tag;
    return { tag };
  },false);
operation('delete_tag','Delete Animation Tag','Delete a tag while retaining its frames.',{ name:s.name },(project,args) => {
  getTag(project,args.name);
  project.tags = project.tags.filter(tag => tag.name !== args.name);
  return { deleted:args.name };
});
operation('set_pixels','Set Pixels','Paint or clear a list of pixels in one frame and layer.',
  { ...forFrameLayer,pixels:z.array(z.object({ x:s.coord,y:s.coord,color:s.pixelColor })).min(1).max(16384) },(project,args) => {
    const frame = project.frames[frameIndex(project,args.frame)], layer = project.layers[layerIndex(project,args.layer)];
    let count = 0;
    for (const {x,y,color} of args.pixels) count += Number(writePixel(project,frame.pixels[layer.id],x,y,color,args.clip));
    return { frameId:frame.id,layerId:layer.id,count };
  });
operation('draw_pixel_rows','Draw Pixel Rows','Paint symbolic rows. A period clears a pixel and a space preserves it.',
  { ...forFrameLayer,x:s.coord.default(0),y:s.coord.default(0),...s.rowPixels.shape },(project,args) => {
    const frame = project.frames[frameIndex(project,args.frame)], layer = project.layers[layerIndex(project,args.layer)];
    const data = frame.pixels[layer.id];
    let count = 0;
    for (let dy=0;dy<args.rows.length;dy++) {
      const row = args.rows[dy];
      for (let dx=0;dx<row.length;dx++) {
        const symbol = row[dx];
        if (symbol === ' ') continue;
        if (symbol !== '.' && !Object.hasOwn(args.palette,symbol)) throw new AssetError('INVALID_ARGUMENT',`Unknown palette symbol: ${symbol}`);
        count += Number(writePixel(project,data,args.x+dx,args.y+dy,symbol === '.' ? null : args.palette[symbol],args.clip));
      }
    }
    return { frameId:frame.id,layerId:layer.id,count };
  });

export function batch(project,inputs) {
  return inputs.map(({op,...args},operationIndex) => {
    try {
      const descriptor = operations.get(op);
      if (!descriptor) throw new AssetError('INVALID_ARGUMENT',`Operation is not batchable: ${op}`);
      const parsed = descriptor.schema.safeParse(args);
      if (!parsed.success) throw invalidInput(parsed.error);
      return { op,changed:descriptor.run(project,parsed.data) };
    } catch (error) {
      if (error instanceof AssetError) throw new AssetError(error.code,error.message,{ ...error.details,operationIndex });
      console.error(error);
      throw new AssetError('INTERNAL','Operation failed.',{ operationIndex });
    }
  });
}
