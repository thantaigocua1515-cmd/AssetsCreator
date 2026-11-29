import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PNG } from 'pngjs';
import { z } from 'zod';
import { blank, newProject, uid } from '../src/project.js';
import { autoRig } from '../src/rig.js';
import { changeProject, getProject, pixelColor } from './store.mjs';
import { exportAtlas, raster } from './export.mjs';
import { extractAtlas, importDir, uploadSource } from './media.mjs';
import { exportModel } from './model.mjs';
import { hosted, sourceLimit } from './blob.mjs';

const text = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const coord = z.number().int().min(0).max(127);
const dimension = z.number().int().min(1).max(128);
const revision = z.number().int().nonnegative();
const range = (min,max) => z.number().min(min).max(max);
const xyz = (min,max) => z.tuple([range(min,max),range(min,max),range(min,max)]);

function summary({ project, revision }) {
  const { name, width, height, fps, layers, frames } = project;
  return { revision, name, width, height, fps, layers, frames: frames.map(frame => frame.id) };
}

export function createMcp({ origin } = {}) {
  const server = new McpServer({ name:'assetstudio', version:'1.0.0' });
  server.registerTool('get_project', {
    description: 'Read the shared pixel project dimensions, layers, frame IDs and revision.',
    annotations: { readOnlyHint: true },
  }, async () => text(summary(await getProject())));
  server.registerTool('get_frame', {
    description: 'Read one frame as a composited PNG image; include layer pixels only when requested.',
    inputSchema: { frame:coord, includePixels:z.boolean().optional() },
    annotations: { readOnlyHint: true },
  }, async ({ frame, includePixels }) => {
    const {project, revision} = await getProject();
    if (!project.frames[frame]) throw new Error('Frame index is out of range');
    const png = raster(project,frame);
    const info = { revision, width:project.width, height:project.height, id:project.frames[frame].id };
    if (includePixels) info.pixels = project.frames[frame].pixels;
    return { content: [...text(info).content, { type:'image', mimeType:'image/png', data:PNG.sync.write(png).toString('base64') }] };
  });
  server.registerTool('create_sprite', {
    description: 'Replace the shared project with a blank pixel sprite. Fetch the current revision and confirm replacement before calling.',
    inputSchema: { revision, name:z.string().trim().min(1).max(100), width:dimension, height:dimension },
    annotations: { destructiveHint: true },
  }, async input => text(summary(await changeProject(input.revision, () => newProject(input.name,input.width,input.height)))));
  server.registerTool('set_pixels', {
    description: 'Paint or erase pixels on a frame and layer. Use null to erase. Coordinates and frame indexes are zero-based. Requires current revision.',
    inputSchema: {
      revision, frame:coord, layer:z.string(), pixels:z.array(z.object({ x:coord, y:coord, color:pixelColor })).min(1).max(16384),
    },
    annotations: { destructiveHint: true },
  }, async ({ revision, frame, layer, pixels }) => text(summary(await changeProject(revision, project => {
    if (!project.frames[frame] || !project.layers.some(item => item.id === layer)) throw new Error('Unknown frame or layer');
    const data = project.frames[frame].pixels[layer];
    for (const {x,y,color} of pixels) {
      if (x >= project.width || y >= project.height) throw new Error('Pixel outside project bounds');
      data[y*project.width+x] = color;
    }
    return project;
  }))));
  server.registerTool('draw_pixel_rows', {
    description: 'Paint pixel art from compact rows of palette symbols. A period clears a pixel and a space leaves it unchanged. Coordinates and frame index are zero-based. Requires current revision.',
    inputSchema: {
      revision, frame:coord, layer:z.string(), x:coord.default(0), y:coord.default(0),
      palette:z.record(z.string().regex(/^[A-Za-z0-9@#%+*-]$/),pixelColor),
      rows:z.array(z.string().min(1).max(128)).min(1).max(128),
    },
    annotations: { destructiveHint:true },
  }, async ({revision,frame,layer,x,y,palette,rows}) => text(summary(await changeProject(revision, project => {
    if (!project.frames[frame] || !project.layers.some(item => item.id === layer)) throw new Error('Unknown frame or layer');
    if (y + rows.length > project.height || rows.some(row => x + row.length > project.width)) {
      throw new Error('Pixel rows exceed the canvas bounds.');
    }
    const data = project.frames[frame].pixels[layer];
    rows.forEach((row,dy) => {
      for (let dx = 0; dx < row.length; dx++) {
        const symbol = row[dx];
        if (symbol === ' ') continue;
        if (symbol !== '.' && !Object.hasOwn(palette,symbol)) throw new Error(`Unknown palette symbol: ${symbol}`);
        data[(y+dy)*project.width+x+dx] = symbol === '.' ? null : palette[symbol];
      }
    });
    return project;
  }))));
  server.registerTool('add_layer', {
    description: 'Insert a new transparent layer at the top of the layer stack.',
    inputSchema: { revision, name:z.string().trim().min(1).max(100) },
  }, async ({ revision, name }) => text(summary(await changeProject(revision, project => {
    const id = uid();
    project.layers.unshift({ id, name, visible:true, opacity:1 });
    project.frames.forEach(frame => { frame.pixels[id] = blank(project.width,project.height); });
    return project;
  }))));
  server.registerTool('add_frame', {
    description: 'Append a blank frame or a copy of an existing frame.',
    inputSchema: { revision, duplicate:coord.optional() },
  }, async ({ revision, duplicate }) => text(summary(await changeProject(revision, project => {
    if (duplicate !== undefined && !project.frames[duplicate]) throw new Error('Frame index is out of range');
    const pixels = duplicate === undefined
      ? Object.fromEntries(project.layers.map(layer => [layer.id,blank(project.width,project.height)]))
      : structuredClone(project.frames[duplicate].pixels);
    project.frames.push({ id:uid(), pixels });
    return project;
  }))));
  server.registerTool('auto_rig_sprite', {
    description: 'Fit a 2D skeleton template to opaque pixels in the selected frame and return its bone definitions.',
    inputSchema: { frame:coord.default(0), preset:z.enum(['body','humanoid']).default('body') },
    annotations: { readOnlyHint: true },
  }, async ({ frame, preset }) => {
    const {project} = await getProject();
    if (!project.frames[frame]) throw new Error('Frame index is out of range');
    const png = raster(project,frame);
    return text({ width:png.width, height:png.height, bones:autoRig(png.width,png.height,(x,y) => png.data[(y*png.width+x)*4+3]>20,preset) });
  });
  server.registerTool('export_sprite_sheet', {
    description: 'Export the current project to PNG and atlas JSON in the AssetStudio data directory.',
    inputSchema: { columns:dimension.default(8), padding:z.number().int().min(0).max(32).default(0) },
  }, async ({ columns, padding }) => {
    const {project, revision} = await getProject();
    return text(await exportAtlas(project,revision,columns,padding,origin));
  });
  server.registerTool('extract_sprite_sheet', {
    description: 'Extract a sprite atlas (PNG and JSON) from a PNG image or supported video. Provide the filename of a source placed in the workspace imports folder.',
    inputSchema: {
      file:z.string().min(1).max(250),
      method:z.enum(['auto','grid','single']).default('auto'),
      sliceColumns:dimension.default(4), sliceRows:dimension.default(1),
      removeBackground:z.boolean().default(false), tolerance:z.number().int().min(0).max(255).default(12),
      fps:z.number().int().min(1).max(30).default(8), start:range(0,86400).default(0),
      limit:dimension.default(24), maxSize:z.number().int().min(8).max(512).default(128),
      columns:dimension.default(4), padding:z.number().int().min(0).max(32).default(0),
    },
  }, async options => text(await extractAtlas(options,origin)));
  server.registerTool('get_import_directory', {
    description: 'Find the local folder for PNG and video sources to pass to extract_sprite_sheet.',
    annotations: { readOnlyHint:true },
  }, () => text(hosted ? { uploadTool:'upload_source', maxBytes:sourceLimit } : { directory:importDir }));
  server.registerTool('upload_source', {
    description: 'Upload a small PNG or video to the shared import directory. Use the returned file value with extract_sprite_sheet.',
    inputSchema: { name:z.string().min(1).max(200), base64:z.string().min(4).max(sourceLimit * 4 / 3) },
  }, async ({ name, base64 }) => text(await uploadSource(name,base64)));
  server.registerTool('create_model', {
    description: 'Assemble a game asset from colored 3D primitives, optionally skin each mesh with a fitted skeleton, and export a GLB that can be opened in 3D Model.',
    inputSchema: {
      name:z.string().trim().min(1).max(100),
      parts:z.array(z.object({
        type:z.enum(['Box','Sphere','Cylinder','Cone','Capsule']),
        name:z.string().trim().min(1).max(100),
        color:z.string().regex(/^#[0-9a-f]{6}$/i).default('#ff9d2e'),
        position:xyz(-1000,1000).default([0,0.65,0]), rotation:xyz(-360,360).default([0,0,0]),
        scale:xyz(0.01,100).default([1,1,1]), rig:z.boolean().default(false),
      })).min(1).max(64),
    },
  }, async ({ name, parts }) => text(await exportModel(name,parts,origin)));
  return server;
}
