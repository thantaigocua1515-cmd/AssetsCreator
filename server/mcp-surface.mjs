import {
  ErrorCode, GetPromptRequestSchema, ListPromptsRequestSchema, ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema, McpError, ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { PNG } from 'pngjs';
import { getProject, listProjects } from './store.mjs';
import { frameIndex, summary } from './project-ops.mjs';
import { listArtifacts, readArtifact } from './artifacts.mjs';
import { paletteFor, palettes } from './palette.mjs';
import { raster } from './composite.mjs';
import { AssetError } from './errors.mjs';
import { presetInfo, themeNames, themeRamp, THEMES } from '../src/vfx/index.js';

const guide='Use 16–64 px sprites for most characters, and a named palette for consistent colors. Keep a stable normalized pivot in each animation range. Tag naming: idle, walk, run, attack, jump, fall, hurt, death. Create a project, batch edits in apply_operations, inspect render_preview, run validate_project, then export. For VFX, plan a preset and theme, generate_vfx or simulate_particles, inspect preview_vfx, adjust or recolor, then export_vfx.';
const guideUri='assetstudio://docs/guide';
const projectUri=id=>'assetstudio://projects/'+id;
const paletteUri=name=>'assetstudio://palettes/'+encodeURIComponent(name);
const exportUri=file=>'assetstudio://exports/'+encodeURIComponent(file);
const vfxPresetsUri='assetstudio://vfx/presets';
const prompts = {
  create_character:'Create a character sprite project. Plan dimensions, palette, pivot, and animation tags. Draw key poses with apply_operations. Render previews and fix validation warnings before export.',
  create_tileset:'Create a tileset with a fixed cell size. Draw source tiles, check seamless edges, generate transition tiles, and export the result for Tiled.',
  import_and_clean_spritesheet:'Upload the source sheet, then import fixed grid cells into an editable project. Remove background where appropriate, check matching pivots, set tags, preview the animations, and export.',
  make_variants:'Duplicate the source project before applying a palette swap. Verify matching tags, dimensions and pivots, then export every variant.',
  create_vfx:'Plan a pixel-art effect preset, theme ramp, dimensions, timing, and layers. Generate with generate_vfx or simulate_particles, inspect preview_vfx, adjust the EffectSpec or recolor_vfx_theme, then export_vfx for the target engine.',
};

export function registerSurface(server,origin,run=fn=>fn()) {
  server.setRequestHandler(ListResourcesRequestSchema,({params})=>run(async()=>{
    const {projects,nextCursor}=await listProjects(50,params?.cursor);
    const resources=projects.map(item=>({uri:projectUri(item.projectId),name:item.name,mimeType:'application/json'}));
    if (!params?.cursor) {
      resources.push({uri:guideUri,name:'AssetStudio workflow guide',mimeType:'text/plain'});
      resources.push({uri:vfxPresetsUri,name:'VFX presets and themes',mimeType:'application/json'});
      for (const palette of palettes) resources.push({uri:paletteUri(palette.name),name:palette.name,mimeType:'application/json'});
      const exports=await listArtifacts(50,undefined,origin);
      for (const file of exports.files) resources.push({uri:exportUri(file.name),name:file.name,mimeType:file.mime});
    }
    return {resources,...(nextCursor && {nextCursor})};
  }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema,()=>({resourceTemplates:[
    {uriTemplate:'assetstudio://projects/{id}',name:'Project metadata',mimeType:'application/json'},
    {uriTemplate:'assetstudio://projects/{id}/frames/{n}.png',name:'Frame image',mimeType:'image/png'},
    {uriTemplate:'assetstudio://exports/{file}',name:'Export artifact'},
    {uriTemplate:'assetstudio://palettes/{name}',name:'Pixel-art palette',mimeType:'application/json'},
    {uriTemplate:'assetstudio://vfx/presets',name:'VFX preset and theme list',mimeType:'application/json'},
  ]}));
  server.setRequestHandler(ReadResourceRequestSchema,({params})=>run(async()=>{
    const {uri}=params;
    try {
      if(uri===guideUri) return {contents:[{uri,mimeType:'text/plain',text:guide}]};
      if(uri===vfxPresetsUri) return {contents:[{uri,mimeType:'application/json',text:JSON.stringify({
        presets:presetInfo(),themes:themeNames.map(name=>({name,ramp:themeRamp(name),glow:THEMES[name].glow,smoke:THEMES[name].smoke})),
      })}]};
      const palette=uri.match(/^assetstudio:\/\/palettes\/([^/]+)$/);
      if(palette) {
        const name=decodeURIComponent(palette[1]);
        return {contents:[{uri,mimeType:'application/json',text:JSON.stringify({name,colors:paletteFor(name)})}]};
      }
      const project=uri.match(/^assetstudio:\/\/projects\/(default|p_[0-9a-f-]{36})(?:\/frames\/(\d+)\.png)?$/);
      if(project) {
        const record=await getProject(project[1]);
        if(project[2]===undefined) return {contents:[{uri,mimeType:'application/json',text:JSON.stringify(summary(record))}]};
        const data=PNG.sync.write(raster(record.project,frameIndex(record.project,Number(project[2]))));
        if(data.length>3*1024*1024) throw new AssetError('LIMIT_EXCEEDED','Export the frame to download this image.');
        return {contents:[{uri,mimeType:'image/png',blob:data.toString('base64')}]};
      }
      const file=uri.match(/^assetstudio:\/\/exports\/([^/]+)$/);
      if(file) {
        const {mime,data}=await readArtifact(decodeURIComponent(file[1]));
        return {contents:[{uri,mimeType:mime,...(mime==='application/json' || mime.startsWith('text/') ? {text:data.toString('utf8')} : {blob:data.toString('base64')})}]};
      }
      throw new AssetError('INVALID_ARGUMENT','Invalid AssetStudio resource URI.');
    } catch(error) {
      if(error instanceof AssetError || error instanceof URIError) throw new McpError(ErrorCode.InvalidParams,error.message);
      throw error;
    }
  }));
  server.setRequestHandler(ListPromptsRequestSchema,()=>({prompts:Object.entries(prompts).map(([name,description])=>({
    name,title:name.split('_').map(word=>word[0].toUpperCase()+word.slice(1)).join(' '),description,
    arguments:[{name:'brief',description:'Your asset requirements',required:false}],
  }))}));
  server.setRequestHandler(GetPromptRequestSchema,({params})=>{
    if(!Object.hasOwn(prompts,params.name)) throw new McpError(ErrorCode.InvalidParams,'Unknown AssetStudio prompt.');
    const text=prompts[params.name]+(params.arguments?.brief ? '\n\nBrief: '+params.arguments.brief : '');
    return {messages:[{role:'user',content:{type:'text',text}}]};
  });
}
