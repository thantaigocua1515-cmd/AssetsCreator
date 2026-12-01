import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PRESETS, presetInfo, presetNames, presetSpec, renderEffect, themeRamp, THEMES } from '../src/vfx/index.js';
import { changeProject } from '../server/store.mjs';
import { previewVfx } from '../server/vfx.mjs';

const nonempty=frame=>Object.values(frame.pixels).some(pixels=>pixels.some(Boolean));
const colorsOf=result=>new Set(result.frames.flatMap(frame=>Object.values(frame.pixels).flat().filter(Boolean)));

test('VFX presets render deterministically, within their ramps, with periodic loops',()=>{
  assert.equal(presetNames.length,35);
  for(const info of presetInfo()) {
    const spec=presetSpec(info.name),result=renderEffect(spec);
    assert.equal(result.layers.length,info.layers.length,info.name);
    assert.deepEqual(result.layers.map(layer=>layer.name),info.layers,info.name);
    assert(nonempty(result.frames[0]),`${info.name} starts empty`);
    assert(result.frames.filter(nonempty).length>=Math.ceil(info.frames*0.7),`${info.name} is mostly empty`);
    const allowed=new Set([...themeRamp(info.theme),...THEMES[info.theme].glow,...THEMES[info.theme].smoke]);
    for(const color of colorsOf(result)) assert(allowed.has(color),`${info.name} used ${color} outside its ramp`);
    if(info.loop) {
      const next=renderEffect(spec,{from:spec.frames,to:spec.frames+1});
      assert.deepEqual(next.frames[0].pixels,result.frames[0].pixels,`${info.name} loop is not periodic`);
    }
  }
  const a=renderEffect(presetSpec('explosion',{seed:2}));
  const b=renderEffect(presetSpec('explosion',{seed:3}));
  assert.notDeepEqual(a.frames.map(frame=>frame.pixels),b.frames.map(frame=>frame.pixels));
  assert.deepEqual(a,renderEffect(presetSpec('explosion',{seed:2})));
});

test('VFX validation, outline, timing, and dither behavior',()=>{
  const outline=renderEffect(presetSpec('hit-spark',{frames:8,outline:'#00ff00'}));
  assert(colorsOf(outline).has('#00ff00ff'));
  const additiveSpec=blend=>({width:16,height:16,frames:1,seed:5,theme:'fire',cleanup:false,layers:[{
    id:'particles',name:'Particles',blend,emitters:Array.from({length:2},()=>({
      shape:{type:'point',x:0.5,y:0.5},burst:[{count:1,at:0}],life:[1,1],speed:[0,0],
      size:[1,1],alpha:[0.4,0.4],heat:[0.4,0.4],particle:'pixel',
    })),
  }]});
  const normal=renderEffect(additiveSpec('normal')).frames[0].pixels.particles;
  const additive=renderEffect(additiveSpec('add')).frames[0].pixels.particles;
  assert.notDeepEqual(additive,normal);
  const smooth=renderEffect(presetSpec('poison-cloud',{dither:'none'}));
  const dithered=renderEffect(presetSpec('poison-cloud',{dither:'bayer4'}));
  assert.notDeepEqual(smooth.frames.map(frame=>frame.pixels),dithered.frames.map(frame=>frame.pixels));
  const oversized={...presetSpec('explosion'),width:512,height:512,frames:120,layers:Array(8).fill(presetSpec('explosion').layers[0])};
  assert.throws(()=>renderEffect(oversized),error=>error.code==='LIMIT_EXCEEDED');
});

test('VFX sub-emitter children outlive parent burst events',()=>{
  for(const loop of [false,true]) {
    const result=renderEffect({width:16,height:16,frames:5,seed:7,theme:'fire',loop,dither:'none',cleanup:false,layers:[{
      id:'particles',name:'Particles',emitters:[{
        shape:{type:'point',x:0.5,y:0.5},burst:[{count:1,at:0}],life:[1,1],speed:[0,0],size:[1,1],
        sub:{count:3,emitter:{life:[4,4],speed:[0,0],size:[1,1],alpha:[1,1],heat:[1,1],particle:'pixel'}},
      }],
    }]});
    assert(nonempty(result.frames[1]),`children were dropped after a non-loop parent died (loop=${loop})`);
    assert(nonempty(result.frames[4]),`children did not persist for their lifetime (loop=${loop})`);
  }
});

test('VFX engine clamps loop counts from unvalidated callers',()=>{
  const common={x:0.5,y:0.5,window:[0,1]};
  const boundedFields=[
    {...common,type:'lightning',segments:32,branches:32,length:1.55,width:0.025},
    {...common,type:'fire',mode:'tongues',tongues:16,height:0.7,radius:0.3},
    {...common,type:'vortex',arms:32,radius:0.38},
    {...common,type:'circle-glyph',marks:32,radius:0.34},
    {...common,type:'splash',mode:'blood',drops:32,radius:0.37},
  ];
  const oversizedFields=boundedFields.map(field=>({...field,
    ...(field.segments!==undefined?{segments:1000}:{}),
    ...(field.branches!==undefined?{branches:1000}:{}),
    ...(field.tongues!==undefined?{tongues:1000}:{}),
    ...(field.arms!==undefined?{arms:1000}:{}),
    ...(field.marks!==undefined?{marks:1000}:{}),
    ...(field.drops!==undefined?{drops:1000}:{}),
  }));
  const fieldSpec=fields=>({width:16,height:16,frames:1,seed:3,theme:'fire',dither:'none',cleanup:false,
    layers:[{id:'fields',name:'Fields',fields}]});
  assert.deepEqual(renderEffect(fieldSpec(oversizedFields)),renderEffect(fieldSpec(boundedFields)));

  const particleSpec=({count=1,rate=0,life=[1,1],subCount}={})=>({width:8,height:8,frames:2,seed:4,theme:'fire',loop:true,cleanup:false,
    layers:[{id:'particles',name:'Particles',emitters:[{
      shape:{type:'point',x:0.5,y:0.5},burst:[{count,at:0}],rate,life,speed:[0,0],size:[1,1],alpha:[1,1],heat:[1,1],
      ...(subCount===undefined?{}:{sub:{count:subCount,emitter:{life:[1,1],speed:[0,0],size:[1,1],alpha:[1,1],heat:[1,1]}}}),
    }]}]});
  assert.deepEqual(renderEffect(particleSpec({count:20000})),renderEffect(particleSpec({count:50000})));
  assert.deepEqual(renderEffect(particleSpec({rate:200})),renderEffect(particleSpec({rate:1000000})));
  assert.deepEqual(renderEffect(particleSpec({life:[120,120]})),renderEffect(particleSpec({life:[121,121]})));
  assert.deepEqual(renderEffect(particleSpec({subCount:20000})),renderEffect(particleSpec({subCount:50000})));
});

test('VFX preview applies the shared image allocation budget',()=>{
  const project={width:512,height:512,frames:Array.from({length:32},()=>({}))};
  assert.throws(()=>previewVfx(project,{scale:8,backgrounds:['dark','light','checker']}),
    error=>error.code==='LIMIT_EXCEEDED');
});

test('VFX MCP generation, composition, mutations, preview, and export',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'assetstudio-vfx-'));
  const previous={data:process.env.ASSETSTUDIO_DATA_DIR,token:process.env.ASSETSTUDIO_MCP_TOKEN};
  process.env.ASSETSTUDIO_DATA_DIR=dir;
  process.env.ASSETSTUDIO_MCP_TOKEN='test-vfx-mcp-token';
  const {app}=await import('../server/app.mjs');
  const server=http.createServer(app).listen(0,'127.0.0.1');
  await once(server,'listening');
  const client=new Client({name:'vfx-test',version:'1'});
  const endpoint=new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  t.after(async()=>{
    await client.close();server.close();await fs.rm(dir,{recursive:true,force:true});
    if(previous.data===undefined) delete process.env.ASSETSTUDIO_DATA_DIR; else process.env.ASSETSTUDIO_DATA_DIR=previous.data;
    if(previous.token===undefined) delete process.env.ASSETSTUDIO_MCP_TOKEN; else process.env.ASSETSTUDIO_MCP_TOKEN=previous.token;
  });
  await client.connect(new StreamableHTTPClientTransport(endpoint,{requestInit:{headers:{Authorization:'Bearer test-vfx-mcp-token'}}}));
  const call=async(name,args={})=>client.callTool({name,arguments:args});
  const ok=async(name,args={})=>{
    const response=await call(name,args);
    assert(!response.isError,JSON.stringify(response.structuredContent));
    return response.structuredContent;
  };
  const fail=async(name,args,code)=>{
    const response=await call(name,args);
    assert.equal(response.isError,true);
    assert.equal(response.structuredContent.error.code,code);
    return response.structuredContent.error;
  };
  const caps=await ok('get_capabilities');
  assert.equal(caps.vfxPresets,35);
  const list=await ok('list_vfx_presets');
  assert.equal(list.presets.length,35);
  assert((await client.listPrompts()).prompts.some(item=>item.name==='create_vfx'));
  const presetsResource=await client.readResource({uri:'assetstudio://vfx/presets'});
  assert.equal(JSON.parse(presetsResource.contents[0].text).presets.length,35);
  const legacy=await ok('generate_vfx',{preset:'explosion',frames:4,size:16});
  assert.deepEqual([legacy.width,legacy.height,legacy.frames.length],[16,16,4]);
  const paletted=await ok('generate_vfx',{preset:'smoke',frames:1,size:8,palette:'PICO-8'});
  assert.equal(paletted.palette.length,16);
  for(const preset of ['smoke','spark','slash','magic-ring','hit','explosion']) {
    const alias=await ok('generate_vfx',{preset,frames:1,size:8});
    assert.equal(alias.frames.length,1,preset);
  }
  const generated=await ok('generate_vfx',{preset:'magic-ring',width:24,height:32,frames:6,theme:'ice',seed:4,dither:'none'});
  assert.deepEqual([generated.width,generated.height,generated.frames.length],[24,32,6]);
  await fail('simulate_particles',{spec:{width:7,height:32,frames:1,layers:[]}},'INVALID_INPUT');
  await fail('simulate_particles',{spec:{width:8,height:8,frames:1,layers:[{
    id:'bad',name:'Bad',fields:[{type:'flash',radius:'large'}],
  }]}},'INVALID_INPUT');
  await fail('simulate_particles',{spec:{width:8,height:8,frames:1,layers:[{
    id:'bad-count',name:'Bad count',fields:[{type:'fire',tongues:17}],
  }]}},'INVALID_INPUT');
  const particleLimit=presetSpec('hit-spark',{width:24,height:24,frames:4});
  particleLimit.layers=[{id:'crowd',name:'Crowd',emitters:[0,1].map(()=>({
    burst:[{count:11000,at:0}],life:[2,2],speed:[0,0],size:[1,1],particle:'pixel',
  }))}];
  await fail('simulate_particles',{spec:particleLimit},'LIMIT_EXCEEDED');
  const simulated=await ok('simulate_particles',{name:'Burst',spec:presetSpec('hit-spark',{width:24,height:24,frames:4})});
  assert.equal(simulated.kind,'vfx');
  const composed=await ok('compose_vfx',{width:24,height:24,frames:4,items:[{preset:'hit-spark',offset:2}]});
  const before=await ok('get_frame',{projectId:composed.projectId,frame:0,includePixels:true});
  assert(Object.values(before.pixels).every(pixels=>pixels.every(pixel=>pixel===null)));
  const unshifted=await ok('compose_vfx',{width:24,height:24,frames:4,items:[{preset:'hit-spark'}]});
  const shifted=await ok('compose_vfx',{width:24,height:24,frames:4,items:[{preset:'hit-spark',x:5,y:3}]});
  const sourceFrame=await ok('get_frame',{projectId:unshifted.projectId,frame:1,includePixels:true});
  const shiftedFrame=await ok('get_frame',{projectId:shifted.projectId,frame:1,includePixels:true});
  for(const layerId of Object.keys(sourceFrame.pixels)) for(let y=0;y<24;y++) for(let x=0;x<24;x++) {
    const sx=x-5,sy=y-3,expected=sx>=0&&sx<24&&sy>=0&&sy<24?sourceFrame.pixels[layerId][sy*24+sx]:null;
    assert.equal(shiftedFrame.pixels[layerId][y*24+x],expected);
  }
  const singleComposition=await ok('compose_vfx',{width:24,height:24,frames:6,items:[{preset:'explosion'}]});
  const compositionFrames=[];
  for(let frame=0;frame<6;frame++)
    compositionFrames.push(await ok('get_frame',{projectId:singleComposition.projectId,frame,includePixels:true,scale:1}));
  const visibleCompositionFrame=compositionFrames.findIndex(frame=>Object.values(frame.pixels).some(pixels=>pixels.some(Boolean)));
  assert.notEqual(visibleCompositionFrame,-1);
  await ok('recolor_vfx_theme',{projectId:singleComposition.projectId,revision:0,theme:'ice'});
  const compositionAfter=await ok('get_frame',{projectId:singleComposition.projectId,frame:visibleCompositionFrame,includePixels:true,scale:1});
  const compositionInfo=await ok('get_project',{projectId:singleComposition.projectId});
  assert.deepEqual(compositionInfo.game.vfx.spec.layers.map(layer=>layer.id),compositionInfo.layers.map(layer=>layer.id));
  assert.notDeepEqual(compositionAfter.pixels,compositionFrames[visibleCompositionFrame].pixels);
  const recolored=await ok('recolor_vfx_theme',{projectId:legacy.projectId,revision:0,theme:'ice'});
  assert.equal(recolored.revision,1);
  const recolorSpec={width:16,height:16,frames:4,fps:12,seed:8,theme:'fire',dither:'none',cleanup:false,layers:[
    {id:'base',name:'Base',ramp:'theme',fields:[{type:'flash',radius:0.35}]},
    {id:'glow',name:'Glow',blend:'add',ramp:'glow',fields:[{type:'shockwave',radius:0.4}]},
    {id:'smoke',name:'Smoke',ramp:'smoke',fields:[{type:'smoke',radius:0.3}]},
    {id:'custom',name:'Custom',ramp:['#223344','#bb5533'],fields:[{type:'flash',radius:0.3}]},
  ]};
  const recolorProject=await ok('simulate_particles',{name:'Preserve Edits',spec:recolorSpec});
  const painted=await ok('apply_operations',{projectId:recolorProject.projectId,revision:0,operations:[{
    op:'set_pixels',frame:0,layer:'base',pixels:[{x:0,y:0,color:'#123456'}],
  }]});
  const deleted=await ok('delete_frames',{projectId:recolorProject.projectId,revision:painted.revision,frames:[3]});
  const beforeRecolor=await ok('get_project',{projectId:recolorProject.projectId});
  const frameIds=beforeRecolor.frames.map(frame=>frame.id);
  const recoloredEdited=await ok('recolor_vfx_theme',{projectId:recolorProject.projectId,revision:deleted.revision,theme:'ice'});
  const afterRecolor=await ok('get_project',{projectId:recolorProject.projectId});
  const afterFrame=await ok('get_frame',{projectId:recolorProject.projectId,frame:0,includePixels:true,scale:1});
  assert.equal(afterRecolor.frames.length,3);
  assert.deepEqual(afterRecolor.frames.map(frame=>frame.id),frameIds);
  assert.equal(afterFrame.pixels.base[0],'#123456ff');
  assert.deepEqual(afterRecolor.palette,themeRamp('ice'));
  const allowedByLayer={base:new Set(themeRamp('ice')),glow:new Set(THEMES.ice.glow),
    smoke:new Set(THEMES.ice.smoke),custom:new Set(themeRamp('ice'))};
  for(const [id,pixels] of Object.entries(afterFrame.pixels)) {
    for(const color of pixels) if(color&&!(id==='base'&&color==='#123456ff')) assert(allowedByLayer[id].has(color),`${id} retained old ramp color ${color}`);
  }
  assert.equal(afterRecolor.game.vfx.spec.layers.find(layer=>layer.id==='custom').ramp.length,themeRamp('ice').length);
  assert.equal(recoloredEdited.revision,deleted.revision+1);
  const alphaProject=await ok('simulate_particles',{name:'Recolor Alpha',spec:{
    width:8,height:8,frames:1,fps:12,seed:5,theme:'fire',palette:['#111111ff','#eeeeeeff'],dither:'none',cleanup:false,
    layers:[{id:'base',name:'Base',fields:[{type:'flash',radius:0.5}]}],
  }});
  const alphaPainted=await ok('apply_operations',{projectId:alphaProject.projectId,revision:0,operations:[{
    op:'set_pixels',frame:0,layer:'base',pixels:[{x:0,y:0,color:'#11111180'}],
  }]});
  await ok('recolor_vfx_theme',{projectId:alphaProject.projectId,revision:alphaPainted.revision,palette:['#12345680','#abcdef40']});
  const alphaFrame=await ok('get_frame',{projectId:alphaProject.projectId,frame:0,includePixels:true,scale:1});
  assert.equal(alphaFrame.pixels.base[0],'#12345640');
  const looped=await ok('make_vfx_loop',{projectId:generated.projectId,revision:0,crossfade:2});
  assert.equal(looped.revision,1);
  const loopSource=await ok('generate_vfx',{preset:'spark',width:8,height:8,frames:8,seed:12});
  await ok('apply_operations',{projectId:loopSource.projectId,revision:0,operations:[
    {op:'set_tag',name:'tail-only',from:7,to:7},
    {op:'set_tag',name:'straddling',from:5,to:7},
    {op:'set_tag',name:'interior',from:2,to:4},
  ]});
  const timingRevision=await changeProject(1,project=>{
    project.frames[0].duration=undefined;
    project.game.vfx.spec.timing=Array(project.frames.length).fill(null);
    return project;
  },loopSource.projectId);
  const oldHead=await ok('get_frame',{projectId:loopSource.projectId,frame:0,includePixels:true,scale:1});
  const oldTail=await ok('get_frame',{projectId:loopSource.projectId,frame:7,includePixels:true,scale:1});
  await ok('make_vfx_loop',{projectId:loopSource.projectId,revision:timingRevision.revision,crossfade:1});
  const loopProject=await ok('get_project',{projectId:loopSource.projectId});
  const blendedHead=await ok('get_frame',{projectId:loopSource.projectId,frame:0,includePixels:true,scale:1});
  assert.equal(loopProject.frames.length,7);
  assert.deepEqual(loopProject.tags.find(tag=>tag.name==='effect'),{name:'effect',from:0,to:6,loop:'forward'});
  assert(!loopProject.tags.some(tag=>tag.name==='tail-only'));
  assert.deepEqual(loopProject.tags.find(tag=>tag.name==='straddling'),{name:'straddling',from:5,to:6,loop:'forward'});
  assert.deepEqual(loopProject.tags.find(tag=>tag.name==='interior'),{name:'interior',from:2,to:4,loop:'forward'});
  assert.equal(loopProject.game.vfx.spec.frames,7);
  assert.equal(loopProject.game.vfx.spec.timing.length,7);
  assert.equal(loopProject.game.vfx.spec.timing[0],Math.round(1000/loopProject.fps));
  for(const layer of loopProject.layers) for(let index=0;index<8*8;index++) {
    const color=blendedHead.pixels[layer.id][index];
    assert(color===oldHead.pixels[layer.id][index]||color===oldTail.pixels[layer.id][index]);
  }
  const shortClip=await ok('generate_vfx',{preset:'spark',width:8,height:8,frames:2});
  await fail('make_vfx_loop',{projectId:shortClip.projectId,revision:0,crossfade:1},'INVALID_ARGUMENT');
  const generic=await ok('export_vfx',{projectId:generated.projectId});
  const manifestFile=generic.files.find(file=>file.name.endsWith('.vfx.json'));
  const manifest=JSON.parse(await fs.readFile(manifestFile.url,'utf8'));
  const genericAgain=await ok('export_vfx',{projectId:generated.projectId});
  assert(!generic.files.some(file=>genericAgain.files.some(other=>other.name===file.name)));
  const writtenNames=new Set(generic.files.map(file=>file.name));
  assert(writtenNames.has(manifestFile.name));
  for(const atlas of Object.values(manifest.atlases)) assert(writtenNames.has(atlas.name));
  assert.deepEqual(Object.keys(manifest.atlases).sort(),['add','normal']);
  assert.equal(manifest.loop,true);
  assert.equal(manifest.spec.loop,true);
  const unity=await ok('export_vfx',{projectId:generated.projectId,engine:'unity'});
  const unityData=JSON.parse(await fs.readFile(unity.files.find(file=>file.name.endsWith('.unity.json')).url,'utf8'));
  assert.deepEqual(Object.keys(unityData.atlases).sort(),['add','normal']);
  assert(unityData.emitters.length>0);
  const preview=await call('preview_vfx',{projectId:legacy.projectId,scale:2});
  assert(!preview.isError,JSON.stringify(preview.structuredContent));
  assert(preview.content.some(item=>item.type==='image'));
  const exported=await ok('export_vfx',{projectId:generated.projectId,engine:'godot'});
  const scene=await fs.readFile(exported.files.find(file=>file.name.endsWith('.tscn')).url,'utf8');
  assert.match(scene,/blend_mode = 1/);
  const mixedGodot=await ok('simulate_particles',{name:'Mixed Godot Layers',spec:{
    width:8,height:8,frames:2,fps:12,theme:'fire',layers:[
      {id:'emit',name:'Emitter',emitters:[{burst:[{count:1,at:0}],life:[1,1],speed:[0,0],size:[1,1]}]},
      {id:'field',name:'Field',fields:[{type:'flash'}]},
    ],
  }});
  const mixedGodotExport=await ok('export_vfx',{projectId:mixedGodot.projectId,engine:'godot'});
  const particlesSceneFile=mixedGodotExport.files.find(file=>file.name.endsWith('_particles.tscn'));
  assert(particlesSceneFile);
  assert.match(await fs.readFile(particlesSceneFile.url,'utf8'),/emit_particle_0/);
  const linearGodot=await ok('simulate_particles',{name:'Linear Godot Timing',spec:{
    width:8,height:8,frames:2,fps:12,theme:'fire',timing:'linear',layers:[{id:'field',name:'Field',fields:[{type:'flash'}]}],
  }});
  const linearGodotExport=await ok('export_vfx',{projectId:linearGodot.projectId,engine:'godot'});
  const linearScene=await fs.readFile(linearGodotExport.files.find(file=>file.name.endsWith('.tscn')).url,'utf8');
  const linearDuration=Number(linearScene.match(/"duration": ([0-9.]+)/)?.[1]);
  assert(Math.abs(linearDuration-1)<0.01);
  await ok('apply_operations',{projectId:linearGodot.projectId,revision:0,operations:[{
    op:'update_frame',frame:0,duration:125,
  }]});
  const editedLinearExport=await ok('export_vfx',{projectId:linearGodot.projectId,engine:'godot'});
  const editedLinearScene=await fs.readFile(editedLinearExport.files.find(file=>file.name.endsWith('.tscn')).url,'utf8');
  assert.equal(Number(editedLinearScene.match(/"duration": ([0-9.]+)/)?.[1]),1.5);
  const large=await ok('generate_vfx',{preset:'explosion-large',frames:6,size:24});
  const phaser=await ok('export_vfx',{projectId:large.projectId,engine:'phaser3'});
  const emitterFile=phaser.files.find(file=>file.name.endsWith('.phaser3.json'));
  assert(emitterFile);
  assert((JSON.parse(await fs.readFile(emitterFile.url,'utf8')).emitters.length)>0);
  const mixedPhaser=await ok('export_vfx',{projectId:generated.projectId,engine:'phaser3'});
  const mixedPhaserFile=mixedPhaser.files.find(file=>file.name.endsWith('.phaser3.json'));
  const mixedPhaserData=JSON.parse(await fs.readFile(mixedPhaserFile.url,'utf8'));
  const animations=Object.values(mixedPhaserData.anims);
  assert.equal(animations.length,2);
  for(const [blend,animation] of Object.entries(mixedPhaserData.anims)) {
    const atlasId=mixedPhaserData.atlases[blend].id;
    assert.equal(animation.key,atlasId);
    for(const frame of animation.frames) assert.equal(frame.key,atlasId);
  }
  const singlePhaser=await ok('export_vfx',{projectId:mixedGodot.projectId,engine:'phaser3'});
  const singlePhaserData=JSON.parse(await fs.readFile(singlePhaser.files.find(file=>file.name.endsWith('.phaser3.json')).url,'utf8'));
  assert.equal(Object.keys(singlePhaserData.anims).length,1);
});
