import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { newProject } from '../src/project.js';
import * as s from './schema.mjs';
import { AssetError, errorSchema, invalidInput, toolError } from './errors.mjs';
import { changeProject, createProject, defaultId, deleteProject, getProject, listProjects, moveHistory } from './store.mjs';
import { batch, operations, summary } from './project-ops.mjs';
import { exportAtlas, exportBundle, exportFormats } from './export.mjs';
import { extractAtlas, importDirectory, saveSource, uploadSource } from './media.mjs';
import { exportModel, getModel } from './model.mjs';
import { hosted, sourceLimit } from './blob.mjs';
import { diff, imageSchema, previewShape, readFrame, readRegion, regionShape, renderPreview, scaleSchema, validate } from './preview.mjs';
import { renderAnimation } from './animation.mjs';

import { fetchSource } from './url-source.mjs';
import { dither, paletteMapping, swapPalette } from './drawing.mjs';
import { fitRig } from './rigging.mjs';
import { importToProject, pixelateImage } from './import-project.mjs';
import { palettes } from './palette.mjs';

import { bitmapFont, checkSeamless, createTilemap, exportFont, exportTiled, generateVfx, makeAutotile, nineSlice, template, templates, tileset } from './game-assets.mjs';
import { paletteInput } from './drawing.mjs';
import { registerSurface } from './mcp-surface.mjs';

import { withWorkspace } from './workspace.mjs';
import { deleteArtifact, downloadSecret, listArtifacts } from './artifacts.mjs';

import { aiConfig, convertToArt, generateSprite, inpaint } from './ai-art.mjs';
import { synthesize } from './audio.mjs';
import { composeVfx, exportVfx, makeVfxLoop, parseEffectSpec, presetInfo, previewVfx, recolorVfx, simulateParticles, vfxThemes } from './vfx.mjs';
import { presetAliases, presetNames } from '../src/vfx/index.js';

const tools = new Map();
const version='1.2.0';
const idArg = { projectId:s.projectId.optional() };
const revArg = { ...idArg, revision:s.revision };
const clip = { clip:z.boolean().default(false) };
const fileOutput = z.object({ name:z.string(),url:z.string(),mime:z.string(),bytes:z.number(),sha256:z.string(),expiresAt:z.string().nullable(),publicUrl:z.string().optional() });
const artifact = z.object({ png:z.string(),json:z.string(),layout:z.looseObject({ width:z.number(),height:z.number(),frames:z.array(z.unknown()) }),files:z.array(fileOutput) });
const projectInput = { name:s.name,kind:s.kind,width:s.dimension,height:s.dimension,fps:s.fps.default(8),palette:s.paletteColors.optional() };
const read = async args => getProject(args.projectId);
const mutate = async (args,fn,legacy=false) => {
  let changed;
  const record = await changeProject(args.revision,project => {
    changed = fn(project,args);
    return project;
  },args.projectId);
  const value = { projectId:record.projectId,revision:record.revision,changed };
  return legacy && args.projectId === undefined ? { ...summary(record,true),...value } : value;
};
function assertResponseSize(text,extra=[]) {
  if (hosted && Buffer.byteLength(text)+Buffer.byteLength(JSON.stringify(text))+
      extra.reduce((total,item)=>total+(item.data?.length || 0),0)>4_200_000) {
    throw new AssetError('LIMIT_EXCEEDED','Tool result exceeds the hosted response limit. Use a smaller region or preview scale.');
  }
}
const decorate = (data,extra=[]) => {
  const text=JSON.stringify(data);
  assertResponseSize(text,extra);
  return { structuredContent:data,content:[{ type:'text',text },...extra] };
};

function register(key,title,description,inputShape,output,run,options={}) {
  const {
    readOnly=false, destructive=false, idempotent=readOnly, openWorld=false, image=false,
  } = options;
  const input = z.object(inputShape);
  tools.set(key,{ input,output,run,image,definition:{
    name:key,title,description,
    annotations:{ readOnlyHint:readOnly,destructiveHint:destructive,idempotentHint:idempotent,openWorldHint:openWorld },
    inputSchema:z.toJSONSchema(input,{ io:'input',target:'draft-7' }),
    outputSchema:{ type:'object',anyOf:[z.toJSONSchema(output,{ io:'input',target:'draft-7' }),z.toJSONSchema(errorSchema,{ io:'input',target:'draft-7',unrepresentable:'any' })].map(({ $schema,...branch })=>branch) },
  } });
}

register('get_capabilities','Get Capabilities','Read the server version, enabled features, export formats, and resource limits.',
  {},z.object({
    version:z.string(),hosted:z.boolean(),ai:z.boolean(),aiProvider:z.enum(['openai','flow']),vfxPresets:z.number().int(),publicExports:z.boolean(),exportFormats:z.array(z.string()),
    limits:z.object({maxCanvasDimension:z.number(),maxFrames:z.number(),maxLayers:z.number(),pixelBudget:z.number(),sourceBytes:z.number()}),
  }),() => {
    const config=aiConfig();
    return {
      version,hosted,ai:config.missing.length===0,aiProvider:config.provider,vfxPresets:presetNames.length,
      publicExports:Boolean(hosted && process.env.ASSETSTUDIO_PUBLIC_BLOB_TOKEN && downloadSecret()),exportFormats,
      limits:{maxCanvasDimension:s.MAX_DIMENSION,maxFrames:s.MAX_FRAMES,maxLayers:s.MAX_LAYERS,pixelBudget:s.CELLS,sourceBytes:sourceLimit},
    };
  },{readOnly:true});

register('list_projects','List Projects','List persistent workspace projects. Use nextCursor to retrieve the next page.',
  { limit:z.number().int().min(1).max(50).default(20),cursor:z.string().min(1).max(500).optional() },
  z.object({ projects:z.array(s.projectEntry),nextCursor:z.string().nullable() }),
  args => listProjects(args.limit,args.cursor),{ readOnly:true });
register('create_project','Create Project','Create a named project and retain every existing project.',
  { ...projectInput,...clip },s.projectSummary,args => createProject({
    ...newProject(args.name,args.width,args.height),kind:args.kind,fps:args.fps,...(args.palette && { palette:args.palette }),
  }).then(record=>summary(record)));
register('get_project','Read Project','Read project metadata and frame/layer IDs. Omit the ID for the legacy default project.',
  idArg,s.projectSummary,async args => summary(await read(args),args.projectId === undefined),{ readOnly:true });
register('duplicate_project','Duplicate Project','Create a variant with its own project ID and history.',
  { ...idArg,name:s.name,...clip },s.projectSummary,async args => {
    const { project } = await read(args);
    return summary(await createProject({ ...project,name:args.name }));
  });
register('delete_project','Delete Project','Delete a project after checking its exact name.',
  { ...idArg,revision:s.revision.optional(),confirmName:z.string().min(1).max(100),...clip },z.object({ deleted:z.literal(true) }),
  async args => { await deleteProject(args.projectId || defaultId,args.confirmName,args.revision); return { deleted:true }; },{ destructive:true });
for (const direction of ['undo','redo']) {
  register(direction,direction === 'undo' ? 'Undo Project Change' : 'Redo Project Change',
    'Move to a saved project snapshot and increment the revision.',
    { ...idArg,revision:s.revision.optional(),...clip },s.mutationResult,
    async args => {
      const record = await moveHistory(args.projectId || defaultId,direction,args.revision);
      return { projectId:record.projectId,revision:record.revision,changed:{ history:direction } };
    },{ destructive:true });
}
register('create_sprite','Create Default Sprite','Replace the legacy default sprite at the supplied revision. Use create_project to retain it.',
  { ...revArg,name:s.name,width:s.dimension,height:s.dimension,...clip },s.projectSummary.and(s.mutationResult),async args => {
    const record = await changeProject(args.revision,()=>newProject(args.name,args.width,args.height),args.projectId);
    return { ...summary(record,args.projectId === undefined),changed:{ created:true } };
  },{ destructive:true,idempotent:true });

const legacyOperations = new Set(['set_pixels','draw_pixel_rows','add_frame','add_layer']);
function registerOperations() {
  for (const [key,op] of operations) {
    if (tools.has(key)) continue;
    const legacy = legacyOperations.has(key);
    register(key,op.title,op.description,{ ...revArg,...op.schema.shape },
      legacy ? z.union([s.mutationResult,s.projectSummary.and(s.mutationResult)]) : s.mutationResult,
      args => mutate(args,op.run,legacy),{ destructive:op.destructive,idempotent:true });
  }
}
register('apply_operations','Apply Operations','Execute up to 500 project edits atomically with one revision increment.',
  { ...revArg,...clip,operations:z.array(z.looseObject({ op:z.string().min(1).max(80) })).min(1).max(500) },
  z.object({ projectId:s.projectId,revision:s.revision,results:z.array(z.object({ op:z.string(),changed:z.record(z.string(),z.unknown()) })) }),
  async args => {
    let results;
    const record = await changeProject(args.revision,project => {
      results = batch(project,args.operations.map(op => ({ clip:args.clip,...op })));
      if (hosted) assertResponseSize(JSON.stringify({projectId:args.projectId || defaultId,revision:args.revision+1,results}));
      return project;
    },args.projectId);
    return { projectId:record.projectId,revision:record.revision,results };
  },{ destructive:true,idempotent:true });

register('get_frame','Read Frame','Return a scaled PNG and optional editable layer pixels or symbolic rows.',
  { ...idArg, frame:s.ref, scale:scaleSchema.optional(),
    background:z.union([z.enum(['transparent','checker']),s.colorHex]).default('transparent'),
    grid:z.boolean().default(false), layers:z.array(s.layerRef).min(1).max(s.MAX_LAYERS).optional(),
    includePixels:z.boolean().default(false),format:z.enum(['rows','flat']).default('flat') },
  imageSchema.extend({ projectId:s.projectId,revision:s.revision,id:s.id,index:s.index,scale:scaleSchema,pixels:z.record(z.string(),z.unknown()).optional() }),
  async args => readFrame(await read(args),args),{ readOnly:true,image:true });
register('get_region','Read Pixel Region','Read symbolic palette rows for a rectangular region.',
  { ...idArg,...regionShape },s.rowPixels.extend({ width:s.dimension,height:s.dimension }),
  async args => readRegion((await read(args)).project,args),{ readOnly:true });
register('render_preview','Render Contact Sheet','Render numbered and tagged animation frames as a contact sheet.',
  { ...idArg,...previewShape },imageSchema.extend({ cells:z.array(z.object({ frame:s.index,tags:z.array(s.name),x:z.number(),y:z.number() })) }),
  async args => renderPreview((await read(args)).project,args),{ readOnly:true,image:true });
register('render_animation','Render Animation','Export a playback preview of the selected animation.',
  { ...idArg, tag:s.name.optional(),scale:scaleSchema.default(2),format:z.enum(['gif','apng','webp']).default('gif') },
  imageSchema.extend({ url:z.string(),frames:z.number() }),
  async (args,{origin}) => renderAnimation((await read(args)).project,args,origin),{ image:true });
register('diff_frames','Compare Frames','Count changed pixels and highlight additions, removals, and modifications.',
  { ...idArg,a:s.ref,b:s.ref },z.object({ changedPixels:z.number().int(),bbox:s.bounds.nullable() }),
  async args => diff((await read(args)).project,args),{ readOnly:true,image:true });
register('validate_project','Validate Project','Check animation coverage, alpha, palette, edges, pivot drift, and color count.',
  { ...idArg,rules:z.array(z.string()).max(16).optional(),maxColors:z.number().int().min(1).max(4096).default(64) },
  z.object({ warnings:z.array(z.object({ code:z.string(),frame:s.index,message:z.string() })) }),
  async args => validate((await read(args)).project,args),{ readOnly:true });

const boneSchema = z.object({
  id:s.id,name:s.name,parent:s.id.nullable(),start:z.tuple([z.number(),z.number()]),end:z.tuple([z.number(),z.number()]),
});
register('auto_rig_sprite','Fit Sprite Rig','Fit a skeleton to visible pixels and optionally save it in the project.',
  { ...idArg,revision:s.revision.optional(),frame:s.ref.default(0),preset:z.enum(['body','humanoid']).default('body'),save:z.boolean().default(false),...clip },
  z.object({ width:s.dimension,height:s.dimension,bones:z.array(boneSchema),projectId:s.projectId.optional(),revision:s.revision.optional(),changed:z.record(z.string(),z.unknown()).optional() }),
  async args => {
    const fit = project => fitRig(project,args.frame,args.preset);
    if (!args.save) return fit((await read(args)).project);
    if (args.revision === undefined) throw new AssetError('INVALID_ARGUMENT','Saving a rig requires revision.');
    let fitResult;
    const updated = await mutate(args,project => {
      fitResult = operations.get('auto_rig_sprite').run(project,args);
      return { rig:project.rig };
    });
    return { ...fitResult,...updated };
  },{ destructive:false });

const range = (min,max) => z.number().min(min).max(max);
const xyz = (min,max) => z.tuple([range(min,max),range(min,max),range(min,max)]);
const exportShape = {
  format:z.enum(exportFormats).optional(),tags:z.array(s.name).max(128).optional(),
  layout:z.enum(['grid','packed','row-per-tag']).default('grid'),columns:z.number().int().min(1).max(128).default(8),
  padding:z.number().int().min(0).max(32).default(0),extrude:z.number().int().min(0).max(16).default(0),
  scale:scaleSchema.default(1),trim:z.boolean().default(false),powerOfTwo:z.boolean().default(false),splitLayers:z.boolean().default(false),
  public:z.boolean().default(false),
};
register('export_sprite_sheet','Export Sprite Sheet','Export an engine-ready sprite sheet and its metadata.',
  { ...idArg,...exportShape },artifact,async (args,{origin})=>exportAtlas(await read(args),args,origin));
register('export_bundle','Export Asset Bundle','Package projects into a ZIP with a manifest.',
  { projectIds:z.array(s.projectId).min(1).max(20),...exportShape },
  z.object({files:z.array(fileOutput)}),async (args,{origin})=>exportBundle(await Promise.all(args.projectIds.map(getProject)),args,origin));
const sliceInput = {
  file:z.string().min(1).max(250),method:z.enum(['auto','grid','single']).default('auto'),
  sliceColumns:z.number().int().min(1).max(128).default(4),sliceRows:z.number().int().min(1).max(128).default(1),
  cellWidth:s.dimension.optional(),cellHeight:s.dimension.optional(),margin:z.number().int().min(0).max(2048).optional(),
  spacing:z.number().int().min(0).max(2048).optional(),
  removeBackground:z.boolean().default(false),tolerance:z.number().int().min(0).max(255).default(12),
  fps:z.number().int().min(1).max(30).default(8),start:range(0,86400).default(0),
  limit:z.number().int().min(1).max(500).default(24),maxSize:z.number().int().min(1).max(512).default(128),
};
register('extract_sprite_sheet','Extract Sprite Sheet','Extract an atlas with source-frame offsets from an uploaded image or video.',
  { ...sliceInput,trim:z.boolean().default(true),columns:z.number().int().min(1).max(128).default(4),padding:z.number().int().min(0).max(32).default(0) },
  artifact,(args,{origin})=>extractAtlas(args,origin));
register('get_import_directory','Find Source Directory','Find the local source folder or hosted upload tool.',
  {},z.union([z.object({directory:z.string()}),z.object({uploadTool:z.string(),maxBytes:z.number()})]),
  ()=>hosted ? {uploadTool:'upload_source',maxBytes:sourceLimit} : {directory:importDirectory()},{readOnly:true});
const sourceOutput=z.object({ file:z.string(),bytes:z.number(),mime:z.string(),width:z.number(),height:z.number(),frames:z.number().optional() });
register('upload_source','Upload Source','Validate and save a supported image or video for import.',
  { name:z.string().min(1).max(200),base64:z.string().min(1) },
  sourceOutput,args=>uploadSource(args.name,args.base64));
register('import_from_url','Import Source From URL','Download a supported source from public HTTPS.',
  { url:z.string().min(1).max(2048) },sourceOutput,async args=>{
    const {name,bytes}=await fetchSource(args.url);
    return saveSource(name,bytes,false);
  },{openWorld:true});
register('import_to_project','Import Editable Frames','Create a project or append editable frames from an uploaded source.',
  { ...sliceInput,...idArg,revision:s.revision.optional(),...clip,
    maxSize:s.dimension.default(2048),limit:z.number().int().min(1).max(500).default(128),name:s.name.optional(),
    quantize:z.object({colors:z.number().int().min(2).max(256).optional(),palette:s.name.optional(),dither:dither.default('none')}).optional(),
    asLayer:s.name.optional(),tags:z.array(z.object({name:s.name,from:s.index,to:s.index,loop:s.loop.default('forward')})).max(500).optional(),
  },z.union([s.projectSummary,s.mutationResult]),importToProject);
register('pixelate_image','Pixelate Image','Scale a source down and quantize it to a pixel-art palette in a new project.',
  { file:z.string().min(1).max(250),width:s.dimension,height:s.dimension,name:s.name.optional(),
    colors:z.number().int().min(2).max(256).default(32),palette:s.name.optional(),dither:dither.default('none'),outline:s.pixelColor.optional(),
  },s.projectSummary,pixelateImage);
register('list_palettes','List Palettes','List the built-in pixel-art palettes.',
  {},z.object({ palettes:z.array(z.object({name:s.name,colors:z.array(z.string())})) }),()=>({palettes}),{readOnly:true});
register('swap_palette','Swap Palette','Swap colors in place or create a color variant.',
  { ...revArg,...clip,mapping:paletteMapping,asNewProject:s.name.optional() },
  z.union([s.mutationResult,s.projectSummary]),async args=>{
    if (!args.asNewProject) return mutate(args,swapPalette);
    const record=await read(args);
    if (args.revision!==record.revision) throw new AssetError('REVISION_CONFLICT','Read the project again before creating the variant.',{currentRevision:record.revision});
    swapPalette(record.project,args);
    return summary(await createProject({...record.project,name:args.asNewProject}));
  },{destructive:true,idempotent:true});
const modelId=z.string().regex(/^m_[a-f0-9-]{36}$/);
const modelPart=z.object({
  type:z.enum(['Box','Sphere','Cylinder','Cone','Capsule']),name:s.name,
  color:s.colorHex.transform(s.normalizeColor).default('#ff9d2eff'),
  position:xyz(-1000,1000).default([0,0.65,0]),rotation:xyz(-360,360).default([0,0,0]),
  scale:xyz(0.01,100).default([1,1,1]),rig:z.boolean().default(false),
  parent:s.name.optional(),segments:z.number().int().min(3).max(48).optional(),
  texture:z.object({projectId:s.projectId,frame:s.ref.default(0)}).optional(),
});
const modelParts=z.array(modelPart).min(1).max(64);
const animationClips=z.array(z.enum(['idle','walk'])).max(2);
const modelOutput=z.object({ modelId,revision:s.revision,file:z.string(),thumbnail:z.string(),parts:z.number(),skinnedParts:z.number() });
register('create_model','Generate Model','Create an editable primitive model with a shared skeleton and optional clips or textures.',
  {name:s.name,parts:modelParts,animations:animationClips.default([]),...clip},modelOutput,
  (args,{origin})=>exportModel(args,origin),{image:true});
register('get_model','Read Model','Read the persistent model and receive a fresh download URL.',
  {modelId},z.object({modelId,revision:s.revision,name:s.name,parts:modelParts,animations:animationClips,
    fileName:z.string(),thumbnailName:z.string(),file:z.string(),thumbnail:z.string(),updatedAt:z.string()}),
  (args,{origin})=>getModel(args.modelId,origin),{readOnly:true});
register('update_model','Update Model','Revise an editable model and regenerate its GLB.',
  {modelId,revision:s.revision,name:s.name.optional(),parts:modelParts.optional(),animations:animationClips.optional(),...clip},
  modelOutput,async (args,{origin})=>{
    const previous=await getModel(args.modelId,origin);
    if(args.revision!==previous.revision) throw new AssetError('REVISION_CONFLICT','Read the model again before editing.',{currentRevision:previous.revision});
    return exportModel({...previous,...Object.fromEntries(Object.entries(args).filter(([,value])=>value!==undefined))},origin,previous);
  },{image:true,destructive:true,idempotent:true});

register('create_from_template','Create from Template','Create a preset pixel-art project with frames, layers, tags, and guides.',
  {template:z.enum(templates),size:z.number().int().min(1).max(256).default(32),name:s.name.optional(),...clip},s.projectSummary,template);
register('create_tileset','Create Tileset','Create an editable tile grid.',
  {tileWidth:s.dimension,tileHeight:s.dimension,columns:s.dimension,rows:s.dimension,name:s.name.optional(),...clip},
  s.projectSummary,tileset);
const tile=z.number().int().min(0).max(16_777_215);
register('check_seamless','Check Seamless Tile','Check wrap-around continuity of a tile.',
  {...idArg,tile,frame:s.ref.default(0)},z.object({seamless:z.boolean(),mismatches:z.array(z.object({edge:z.string(),index:z.number()}))}),
  async args=>checkSeamless((await read(args)).project,args),{readOnly:true});
register('generate_autotile','Generate Autotile','Create a transition tileset from center, cardinal and corner source tiles. Missing edge and corner tiles are synthesized from the center.',
  {...idArg,name:s.name.optional(),frame:s.ref.default(0),scheme:z.enum(['blob47','wang16','rpgmaker-a2']),
    source:z.object({center:tile,north:tile.optional(),east:tile.optional(),south:tile.optional(),west:tile.optional(),
      northWest:tile.optional(),northEast:tile.optional(),southWest:tile.optional(),southEast:tile.optional(),
      innerNorthWest:tile.optional(),innerNorthEast:tile.optional(),innerSouthWest:tile.optional(),innerSouthEast:tile.optional()}),...clip},
  s.projectSummary.extend({masks:z.array(z.number())}),makeAutotile);
register('create_tilemap','Create Tilemap','Create a persistent orthogonal map using a tileset.',
  {tilesetId:s.projectId,width:s.dimension,height:s.dimension,name:s.name.optional(),...clip},s.projectSummary,createTilemap);
const filesOutput=z.object({files:z.array(fileOutput)});
register('export_tiled','Export Tiled Files','Export a Tiled tileset and any linked map.',
  idArg,filesOutput,(args,{origin})=>exportTiled(args,origin));
register('render_nine_slice_preview','Preview Nine-Slice','Stretch a UI sprite while preserving its border regions.',
  {...idArg,frame:s.ref.default(0),width:s.dimension,height:s.dimension},imageSchema,
  async args=>nineSlice((await read(args)).project,args),{readOnly:true,image:true});
register('create_bitmap_font','Create Bitmap Font','Create one editable frame per character.',
  {glyphWidth:s.dimension,glyphHeight:s.dimension,charset:z.string().min(1).max(1000),name:s.name.optional(),...clip},s.projectSummary,bitmapFont);
register('export_bitmap_font','Export Bitmap Font','Write a BMFont descriptor and PNG atlas.',
  {...idArg,columns:z.number().int().min(1).max(128).default(16),padding:z.number().int().min(0).max(32).default(1)},
  filesOutput,async (args,{origin})=>exportFont(await read(args),args,origin));
const vfxPresets=[...new Set([...presetNames,...Object.keys(presetAliases)])];
const vfxColor=s.colorHex;
const vfxPalette=z.array(vfxColor).min(2).max(16);
register('generate_vfx','Generate VFX','Create an editable, layered pixel-art effect from a named preset.',
  {preset:z.enum(vfxPresets),frames:z.number().int().min(1).max(120).optional(),size:z.number().int().min(8).max(512).optional(),
    width:z.number().int().min(8).max(512).optional(),height:z.number().int().min(8).max(512).optional(),
    fps:z.number().int().min(1).max(60).optional(),theme:z.enum(['fire','ice','poison','holy','shadow','arcane','electric','nature','blood','water','gold']).optional(),
    palette:paletteInput.optional(),intensity:z.number().positive().max(3).optional(),direction:z.number().finite().optional(),
    seed:z.number().int().optional(),loop:z.boolean().optional(),dither:z.enum(['none','bayer4']).optional(),outline:vfxColor.nullable().optional(),
    name:s.name.optional(),...clip},s.projectSummary,generateVfx);
register('list_vfx_presets','List VFX Presets','List VFX presets and available theme ramps.',
  {},z.object({presets:z.array(z.object({name:z.string(),category:z.string(),description:z.string(),loop:z.boolean(),frames:z.number(),width:z.number(),height:z.number(),theme:z.string(),layers:z.array(z.string())})),
    themes:z.array(z.object({name:z.string(),ramp:z.array(z.string()),glow:z.array(z.string()),smoke:z.array(z.string())}))}),
  ()=>({presets:presetInfo(),themes:vfxThemes}),{readOnly:true});
const rawSpec=z.object({}).passthrough();
register('simulate_particles','Render an EffectSpec as an editable project.','Validate and simulate a deterministic VFX EffectSpec.',
  {spec:rawSpec,name:s.name.optional(),...clip},s.projectSummary,simulateParticles);
const composeItem=z.object({preset:z.enum(vfxPresets).optional(),spec:rawSpec.optional(),params:z.record(z.string(),z.unknown()).optional(),
  offset:z.number().int().nonnegative().default(0),x:s.coord.default(0),y:s.coord.default(0)}).refine(item=>item.preset||item.spec);
register('compose_vfx','Compose VFX','Layer up to six effects with frame and pixel offsets.',
  {width:z.number().int().min(8).max(512),height:z.number().int().min(8).max(512),frames:z.number().int().min(1).max(120),
    fps:z.number().int().min(1).max(60).default(12),items:z.array(composeItem).min(1).max(6),name:s.name.optional(),...clip},
  s.projectSummary,composeVfx);
register('recolor_vfx_theme','Recolor VFX Theme','Recolor a VFX project and rerender its stored specification deterministically.',
  {...revArg,theme:z.enum(['fire','ice','poison','holy','shadow','arcane','electric','nature','blood','water','gold']).optional(),
    palette:vfxPalette.optional(),...clip},s.mutationResult,recolorVfx,{destructive:true});
register('make_vfx_loop','Make VFX Loop','Blend the tail into the head with ordered-dither and shorten the clip by crossfade frames.',
  {...revArg,crossfade:z.number().int().min(1).max(60),...clip},s.mutationResult,makeVfxLoop,{destructive:true});
register('preview_vfx','Preview VFX','Render a PNG contact sheet over dark, light, or checker backgrounds.',
  {...idArg,scale:z.number().int().min(1).max(8).default(3),backgrounds:z.array(z.enum(['dark','light','checker'])).min(1).max(3).default(['dark','light'])},
  imageSchema,async args=>previewVfx((await read(args)).project,args),{readOnly:true,image:true});
register('export_vfx','Export VFX','Export blend-group atlases and engine runtime metadata.',
  {...idArg,engine:z.enum(['godot','phaser3','unity','generic']).default('generic'),...clip},
  filesOutput,async (args,{origin})=>{
    const record=await read(args);
    return exportVfx(record.project,args,origin,record.projectId,record.revision);
  });

register('list_exports','List Exports','List persistent exports and issue fresh download links.',
  {limit:z.number().int().min(1).max(100).default(30),cursor:z.string().max(500).optional()},
  z.object({files:z.array(z.object({name:z.string(),bytes:z.number(),createdAt:z.string(),mime:z.string(),url:z.string()})),nextCursor:z.string().nullable()}),
  (args,{origin})=>listArtifacts(args.limit,args.cursor,origin),{readOnly:true});
register('delete_export','Delete Export','Delete a stored export by filename.',
  {name:z.string().min(1).max(140),...clip},z.object({deleted:z.literal(true)}),
  args=>deleteArtifact(args.name),{destructive:true});

const aiImageShape={
  name:s.name.optional(),width:z.number().int().min(1).max(512).default(32),height:z.number().int().min(1).max(512).default(32),
  colors:z.number().int().min(2).max(256).default(32),palette:s.name.optional(),
};
const prompt=z.string().trim().min(1).max(4000);
register('generate_sprite_from_text','Generate Sprite with AI','Generate an editable sprite using the configured image provider. Requires a configured AI provider (see get_capabilities).',
  {...aiImageShape,prompt,...clip},s.projectSummary,generateSprite,{openWorld:true});
register('image_to_pixel_art_ai','Convert Image with AI','Convert an uploaded image into a new editable pixel-art project. Requires a configured AI provider (see get_capabilities).',
  {...aiImageShape,file:z.string().min(1).max(250),prompt:prompt.optional(),...clip},s.projectSummary,convertToArt,{openWorld:true});
register('inpaint_region','Inpaint with AI','Generate new pixels in a selected region and apply them at the current revision. Requires a configured AI provider (see get_capabilities).',
  {...revArg,...clip,...s.bounds.shape,frame:s.ref,layer:s.layerRef,prompt},s.mutationResult,inpaint,{openWorld:true,destructive:true});
register('generate_sfx','Synthesize Sound Effect','Generate a WAV hit, jump, or coin sound.',
  {preset:z.enum(['hit','jump','coin']),duration:z.number().int().min(40).max(1600).default(280),seed:z.number().int().min(0).max(4294967295).default(37),...clip},
  z.object({file:fileOutput,duration:z.number(),sampleRate:z.number()}),(args,{origin})=>synthesize(args,origin),{image:true});

registerOperations();
export function createMcp({ origin,scope } = {}) {
  const server = new Server({ name:'assetstudio',version },{
    capabilities:{ tools:{},resources:{},prompts:{} },
    instructions:'Call get_capabilities for the server version, features, and limits. Create a project, apply_operations in one revision, render_preview, validate_project, then export_sprite_sheet. Explicit project IDs isolate assets; omitted IDs access the default sprite.',
  });
  registerSurface(server,origin,fn=>withWorkspace(scope,fn));
  server.setRequestHandler(ListToolsRequestSchema,()=>({ tools:[...tools.values()].map(tool=>tool.definition) }));
  server.setRequestHandler(CallToolRequestSchema,async ({params},extra) => {
    try {
      const tool = tools.get(params.name);
      if (!tool) throw new AssetError('INVALID_ARGUMENT',`Unknown tool: ${params.name}`);
      const input = tool.input.safeParse(params.arguments || {});
      if (!input.success) throw invalidInput(input.error);
      const token = params._meta?.progressToken;
      const notify = (progress,total) => extra.sendNotification({method:'notifications/progress',params:{progressToken:token,progress,total}});
      const long = token!==undefined && ['extract_sprite_sheet','import_to_project','export_bundle','render_animation','create_model'].includes(params.name);
      if (long) await notify(0,1);
      const output = await withWorkspace(scope,()=>tool.run(input.data,{ origin }));
      if (long) await notify(1,1);
      const value = tool.image ? output.value : output;
      if (!tool.output.safeParse(value).success) throw new Error(`Invalid output from ${params.name}.`);
      return decorate(value,tool.image ? output.extra : undefined);
    } catch (error) {
      return { ...decorate(toolError(error)),isError:true };
    }
  });
  return server;
}
