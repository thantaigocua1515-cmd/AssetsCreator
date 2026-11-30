import { z } from 'zod';

export const MAX_DIMENSION = 2048;
export const dimension = z.number().int().min(1).max(MAX_DIMENSION);
export const coord = z.number().int().min(-4096).max(4096);
export const index = z.number().int().min(0).max(499);
export const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const name = z.string().trim().min(1).max(100);
export const id = z.string().regex(/^(?!__proto__$|constructor$|prototype$)[a-zA-Z0-9_-]{1,90}$/);
export const projectId = z.string().regex(/^(default|p_[0-9a-f-]{36})$/);
export const ref = z.union([index,id]);
export const layerRef = z.string().min(1).max(100);
export const bounds = z.object({ x:coord, y:coord, w:dimension, h:dimension });
export const point = z.object({ x:z.number().finite(), y:z.number().finite() });
export const duration = z.number().int().min(10).max(10000);
export const fps = z.number().int().min(1).max(60);
export const kind = z.enum(['sprite','tileset','tilemap','ui','vfx']);
export const blend = z.enum(['normal','multiply','add']);
export const loop = z.enum(['forward','reverse','pingpong','once']);

export const colorHex = z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
export const normalizeColor = color => {
  if (color === null) return null;
  const value = color.toLowerCase();
  if (value.length === 4) return '#' + [...value.slice(1)].map(c => c+c).join('') + 'ff';
  return value.length === 7 ? value + 'ff' : value;
};
export const pixelColor = colorHex.nullable().transform(normalizeColor);
export const paletteColors = z.array(colorHex.transform(normalizeColor)).min(1).max(256);
export const symbol = z.string().length(1).regex(/^[^ .\s\u0000-\u001f\ud800-\udfff]$/u);
export const rowPixels = z.object({ palette:z.record(symbol,pixelColor), rows:z.array(z.string().min(1).max(2048)).min(1).max(2048) });
export const tag = z.object({ name, from:index, to:index, loop, color:pixelColor.optional() });
export const layer = z.object({ id, name, visible:z.boolean(), opacity:z.number().min(0).max(1), blend:blend.optional() });
export const frameMeta = z.object({
  pivot:point.optional(),
  hitboxes:z.array(bounds.extend({ name })).max(64).optional(),
  points:z.array(point.extend({ name })).max(64).optional(),
});
export const frame = frameMeta.extend({
  id, name:name.optional(), duration:duration.optional(), pixels:z.record(id,z.array(pixelColor).max(2048*2048)),
});
export const frameInfo = frameMeta.extend({ id, name, duration });
export const CELLS = 8_388_608;
export const MAX_FRAMES = 500;
export const MAX_LAYERS = 24;

const rig = z.object({
  sourceFrame:id, bones:z.array(z.object({
    id, name, parent:id.nullable(), start:z.tuple([z.number(),z.number()]), end:z.tuple([z.number(),z.number()]),
  })).max(100),
});

export const projectSchema = z.object({
  name, width:dimension, height:dimension, fps, kind:kind.optional(), layers:z.array(layer).min(1).max(MAX_LAYERS),
  frames:z.array(frame).min(1).max(MAX_FRAMES), tags:z.array(tag).max(500).optional(),
  pivot:point.optional(), palette:paletteColors.optional(), rig:rig.optional(),
  game:z.record(z.string(),z.unknown()).optional(),
}).refine(project => {
  const layers = new Set(project.layers.map(item => item.id));
  return layers.size === project.layers.length &&
    new Set(project.frames.map(item => item.id)).size === project.frames.length &&
    project.width * project.height * project.layers.length * project.frames.length <= CELLS &&
    project.frames.every(item => Object.keys(item.pixels).length === layers.size &&
      Object.keys(item.pixels).every(id => layers.has(id) && item.pixels[id].length === project.width * project.height)) &&
    (project.tags || []).every(tag => tag.from <= tag.to && tag.to < project.frames.length);
}, 'Frame, layer, tag, and raster dimensions must agree and fit the project limits.');

export const projectSummary = z.object({
  projectId, revision, name, kind, width:dimension, height:dimension, fps, layers:z.array(layer),
  frames:z.array(z.union([frameInfo,id])), frameDetails:z.array(frameInfo),
  tags:z.array(tag), palette:z.array(z.string()).nullable(), pivot:point, updatedAt:z.string(),
  game:z.record(z.string(),z.unknown()).optional(), rig:rig.optional(),
});
export const projectEntry = projectSummary.pick({ projectId:true, name:true, kind:true, width:true, height:true, revision:true, updatedAt:true }).extend({
  frameCount:z.number().int(),
});
export const mutationResult = z.object({ projectId, revision, changed:z.record(z.string(),z.unknown()) });
