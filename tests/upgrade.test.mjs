import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import Ajv from 'ajv';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { posedBones, segmentDistance } from '../src/rig.js';

const aiEnvironmentNames=[
  'ASSETSTUDIO_AI_PROVIDER','ASSETSTUDIO_AI_API_KEY','ASSETSTUDIO_FLOW_API_URL','ASSETSTUDIO_FLOW_API_KEY',
  'ASSETSTUDIO_FLOW_MODEL','ASSETSTUDIO_FLOW_MAX_CREDITS','ASSETSTUDIO_FLOW_TIMEOUT_MS','ASSETSTUDIO_FLOW_POLL_MS',
];
const saveAIEnvironment=()=>new Map(aiEnvironmentNames.map(name=>[name,process.env[name]]));
function restoreAIEnvironment(saved) {
  for (const [name,value] of saved) {
    if (value===undefined) delete process.env[name];
    else process.env[name]=value;
  }
}

test('MCP upgrade through HTTP', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'assetstudio-upgrade-'));
  process.env.ASSETSTUDIO_DATA_DIR = dir;
  process.env.ASSETSTUDIO_MCP_TOKEN = 'test-only-http-token';
  const { app } = await import('../server/app.mjs');
  const server = http.createServer(app).listen(0,'127.0.0.1');
  await once(server,'listening');
  const endpoint = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  const client = new Client({name:'upgrade-test',version:'1'});
  t.after(async () => { await client.close(); server.close(); await fs.rm(dir,{recursive:true,force:true}); });
  const auth = { Authorization:'Bearer test-only-http-token' };
  await client.connect(new StreamableHTTPClientTransport(endpoint,{ requestInit:{ headers:auth } }));
  const {tools} = await client.listTools();
  const schemas = new Map();
  const ajv = new Ajv({ strict:false });
  for (const descriptor of tools) {
    assert(descriptor.title);
    for (const key of ['readOnlyHint','destructiveHint','idempotentHint','openWorldHint']) {
      assert.equal(typeof descriptor.annotations[key],'boolean',descriptor.name+' '+key);
    }
    schemas.set(descriptor.name,ajv.compile(descriptor.outputSchema));
  }
  const call = async (name,args = {}) => {
    const result = await client.callTool({ name,arguments:args });
    assert.deepEqual(result.structuredContent,JSON.parse(result.content[0].text),name);
    const validator = schemas.get(name);
    assert(validator(result.structuredContent),name+': '+JSON.stringify(validator.errors));
    return result;
  };
  const ok = async (name,args) => {
    const result = await call(name,args);
    assert(!result.isError,JSON.stringify(result.structuredContent));
    return result.structuredContent;
  };
  const fail = async (name,args,code) => {
    const result = await call(name,args);
    assert(result.isError);
    assert.equal(result.structuredContent.error.code,code);
    return result.structuredContent.error;
  };
  const newProject = (name,width=32,height=32) => ok('create_project',{ name,kind:'sprite',width,height });
  const legacy = await ok('get_project');
  const first = await newProject('First');
  const second = await newProject('Second');
  const A = first.projectId;
  const B = second.projectId;
  assert.deepEqual(await ok('get_project'),legacy);
  assert.notEqual(A,B);

  await t.test('HTTP CORS, key errors and unsupported methods', async () => {
    const origin = 'https://client.example';
    const preflight = await fetch(endpoint,{method:'OPTIONS',headers:{Origin:origin}});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
    assert.match(preflight.headers.get('access-control-allow-headers'),/mcp-protocol-version/);
    for (const method of ['GET','DELETE']) {
      const response = await fetch(endpoint,{method,headers:auth});
      assert.equal(response.status,405);
      assert.equal(response.headers.get('allow'),'POST');
    }
    const response = await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer wrong'}});
    assert.equal(response.status,401);
    assert.match(response.headers.get('www-authenticate'),/^Bearer/);
    assert.equal((await response.json()).error,'Invalid MCP access key');
  });

  await t.test('Web auth runs before large project body parsing', async () => {
    const previousWebToken = process.env.ASSETSTUDIO_WEB_TOKEN;
    process.env.ASSETSTUDIO_WEB_TOKEN = 'test-only-web-token';
    try {
      const body = Buffer.alloc(24 * 1024 * 1024 + 1, 0x20);
      const unauthorized = await fetch(new URL('/api/project',endpoint),{
        method:'PUT',headers:{'Content-Type':'application/json'},body,
      });
      assert.equal(unauthorized.status,401);
      assert.equal((await unauthorized.json()).error,'Sign in to open the shared workspace.');

      const tooLarge = await fetch(new URL('/api/session',endpoint),{
        method:'POST',headers:{'Content-Type':'application/json'},body,
      });
      assert.equal(tooLarge.status,413);
      assert.equal(typeof (await tooLarge.json()).error,'string');
    } finally {
      if (previousWebToken === undefined) delete process.env.ASSETSTUDIO_WEB_TOKEN;
      else process.env.ASSETSTUDIO_WEB_TOKEN = previousWebToken;
    }
  });

  await t.test('Atomic 24-frame batch, frame IDs, layer names and color normalization', async () => {
    const operations = Array.from({length:24},(_,i)=>[
      {op:'add_frame',name:`run-${i}`,duration:100},
      {op:'draw_pixel_rows',frame:i+1,layer:'Artwork',palette:{a:'#FF0000'},rows:['aaaa','a..a']},
    ]).flat();
    for (let i=0;i<6;i++) operations.push({op:'set_tag',name:`tag-${i}`,from:1+i*4,to:4+i*4,loop:'forward'});
    const start = performance.now();
    const result = await ok('apply_operations',{projectId:A,revision:0,operations});
    assert(performance.now()-start<3000,'single HTTP call took longer than 3 s');
    assert.equal(result.revision,1);
    assert.equal(result.results.length,54);
    const view = await ok('get_project',{projectId:A});
    assert.equal(view.frames[1].name,'run-0');
    assert.equal(view.tags.length,6);
    assert.deepEqual(await ok('get_project',{projectId:B}),second);
    const invalid = operations.slice(0,10);
    invalid[9] = { op:'set_pixels',frame:1,layer:'Artwork',pixels:[{ x:32,y:0,color:'#000' }] };
    const error = await fail('apply_operations',{projectId:A,revision:1,operations:invalid},'OUT_OF_BOUNDS');
    assert.equal(error.details.operationIndex,9);
    assert.deepEqual(await ok('get_project',{projectId:A}),view);
    await fail('add_layer',{projectId:A,revision:1,name:'Artwork'},'DUPLICATE_NAME');
    await fail('set_pixels',{projectId:A,revision:1,frame:99,layer:'Artwork',pixels:[{x:0,y:0,color:'#000'}]},'UNKNOWN_FRAME');
    await fail('set_pixels',{projectId:A,revision:1,frame:0,layer:'absent',pixels:[{x:0,y:0,color:'#000'}]},'UNKNOWN_LAYER');
    await fail('set_pixels',{projectId:A,revision:1,frame:0,layer:'Artwork',pixels:[{x:0,y:0,color:'red'}]},'INVALID_ARGUMENT');
    const frame = await call('get_frame',{projectId:A,frame:view.frames[1].id,format:'rows'});
    const png = PNG.sync.read(Buffer.from(frame.content[1].data,'base64'));
    assert.equal(png.width,256);
    assert.equal(frame.structuredContent.pixels.palette.a,'#ff0000ff');
    const clipped = await ok('set_pixels',{projectId:A,revision:1,frame:0,layer:'base',clip:true,pixels:[{x:-1,y:1,color:'#fff'}]});
    assert.equal(clipped.changed.count,0);
    const saved = await ok('draw_pixel_rows',{ projectId:A,revision:clipped.revision,frame:0,layer:'base',...frame.structuredContent.pixels });
    assert.equal((await ok('diff_frames',{projectId:A,a:0,b:1})).changedPixels,0);
    await ok('undo',{projectId:A,revision:saved.revision});
    assert.equal((await ok('diff_frames',{projectId:A,a:0,b:1})).changedPixels,6);
    await ok('redo',{projectId:A});
    assert.equal((await ok('diff_frames',{projectId:A,a:0,b:1})).changedPixels,0);
  });

  await t.test('Project pagination and large canvas', async () => {
    const large = await newProject('Large',2048,2048);
    const resized = await ok('resize_canvas',{projectId:large.projectId,revision:0,width:128,height:96,anchor:'center',mode:'crop'});
    assert.deepEqual(resized.changed,{width:128,height:96});
    const ids = [];
    let cursor;
    do {
      const page = await ok('list_projects',{limit:1,...(cursor && {cursor})});
      ids.push(...page.projects.map(p=>p.projectId));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(new Set(ids).size,4);
    await fail('auto_rig_sprite',{projectId:B,frame:0},'EMPTY_FRAME');
  });

  await t.test('Default project updatedAt follows writes',async()=>{
    const before=(await ok('list_projects',{limit:50})).projects.find(project=>project.projectId==='default');
    await ok('set_pixels',{revision:before.revision,frame:0,layer:'slime',pixels:[{x:0,y:0,color:'#abc'}]});
    const after=(await ok('list_projects',{limit:50})).projects.find(project=>project.projectId==='default');
    assert.notEqual(after.updatedAt,before.updatedAt);
  });

  await t.test('Upload sniffing and pixel-identical editable grid import', async () => {
    await fail('upload_source',{name:'x.png',base64:Buffer.from('plain text').toString('base64')},'INVALID_FILE');
    await fail('import_from_url',{url:'https://127.0.0.1/x.png'},'INVALID_ARGUMENT');
    const sheet = new PNG({width:192,height:128});
    for (let cell=0;cell<24;cell++) {
      const x=cell%6*32+3, y=Math.floor(cell/6)*32+5;
      sheet.data.set([cell,44,255-cell,255],(y*192+x)*4);
    }
    const source = await ok('upload_source',{name:'sheet.png',base64:PNG.sync.write(sheet).toString('base64')});
    assert.deepEqual([source.mime,source.width,source.height],['image/png',192,128]);
    const imported = await ok('import_to_project',{file:source.file,method:'grid',sliceColumns:6,sliceRows:4,tags:[
      {name:'idle',from:0,to:3},{name:'run',from:4,to:23},
    ]});
    assert.deepEqual([imported.width,imported.height,imported.frames.length],[32,32,24]);
    const frame = await call('get_frame',{projectId:imported.projectId,frame:23,scale:1});
    const art = PNG.sync.read(Buffer.from(frame.content[1].data,'base64'));
    const expected = new PNG({width:32,height:32});
    PNG.bitblt(sheet,expected,160,96,32,32,0,0);
    assert.deepEqual(art.data,expected.data);
    const extracted = await ok('extract_sprite_sheet',{file:source.file,method:'grid',sliceColumns:6,sliceRows:4});
    assert.equal(extracted.layout.frames.length,24);

    const trimmed = await ok('export_sprite_sheet',{projectId:imported.projectId,format:'aseprite-hash',trim:true,extrude:1});
    const full = await ok('export_sprite_sheet',{projectId:imported.projectId,format:'aseprite-hash'});
    const cropImage = PNG.sync.read(await fs.readFile(trimmed.png));
    const fullImage = PNG.sync.read(await fs.readFile(full.png));
    const engine = JSON.parse(await fs.readFile(trimmed.json,'utf8'));
    assert.deepEqual(engine.meta.frameTags.map(tag=>tag.name),['idle','run']);
    assert.equal(engine.frames['0'].name,'frame-0');
    for (const [i,frame] of trimmed.layout.frames.entries()) {
      const rebuilt = new PNG({width:frame.sourceSize.w,height:frame.sourceSize.h});
      const original = new PNG({width:frame.sourceSize.w,height:frame.sourceSize.h});
      const {x,y,w,h}=frame.frame;
      PNG.bitblt(cropImage,rebuilt,x,y,w,h,frame.spriteSourceSize.x,frame.spriteSourceSize.y);
      const region=full.layout.frames[i].frame;
      PNG.bitblt(fullImage,original,region.x,region.y,region.w,region.h,0,0);
      assert.deepEqual(rebuilt.data,original.data);
      const expectedCell=new PNG({width:32,height:32});
      PNG.bitblt(sheet,expectedCell,i%6*32,Math.floor(i/6)*32,32,32,0,0);
      assert.deepEqual(original.data,expectedCell.data);
    }
    const { files } = await ok('export_bundle',{projectIds:[imported.projectId,A],format:'aseprite-array'});
    assert.equal(files[0].mime,'application/zip');
  });

  await t.test('Drawing, rig persistence and pose', async () => {
    const project = await newProject('Rig');
    const id = project.projectId;
    const painted = await ok('draw_rect',{projectId:id,revision:0,frame:0,layer:'base',x:9,y:10,w:6,h:8,color:'#ff0',fill:'#fff'});
    const rig = await ok('auto_rig_sprite',{projectId:id,revision:painted.revision,frame:0,save:true});
    assert(rig.bones.length);
    const pose = await ok('pose_from_rig',{projectId:id,revision:rig.revision,sourceFrame:0,toFrame:'new',bones:{root:{translate:[3,0]}}});
    assert((await ok('diff_frames',{projectId:id,a:0,b:pose.changed.frameId})).changedPixels>0);
    for (const [format,mime] of [['gif','image/gif'],['apng','image/apng'],['webp','image/webp']]) {
      const rendered=await call('render_animation',{projectId:id,scale:1,format});
      assert(!rendered.isError,JSON.stringify(rendered.structuredContent));
      assert.equal(rendered.content[1].mimeType,mime);
      const bytes=await fs.readFile(rendered.structuredContent.url);
      const uploaded=await ok('upload_source',{name:'animation.'+format,base64:bytes.toString('base64')});
      assert.deepEqual([uploaded.width,uploaded.height],[32,32]);
      const frames=await ok('import_to_project',{file:uploaded.file,method:'single',limit:10});
      assert.equal(frames.frames.length,2);
    }
  });

  await t.test('Rig posing, animation presets, shift and ellipse rasterization',async()=>{
    const pixels=[];
    const addRect=(left,top,right,bottom)=>{
      for(let y=top;y<=bottom;y++) for(let x=left;x<=right;x++) pixels.push({x,y,color:'#f44'});
    };
    addRect(13,0,20,7);
    addRect(14,8,19,16);
    addRect(8,9,31,11);
    addRect(13,17,15,26);
    addRect(18,17,20,26);
    const counts=async(projectId,frame)=>{
      const result=await call('get_frame',{projectId,frame,scale:1,includePixels:true,layers:['base']});
      assert(!result.isError,JSON.stringify(result.structuredContent));
      return result.structuredContent.pixels.base.filter(color=>color!==null).length;
    };
    const componentCount=async(projectId,frame)=>{
      const result=await call('get_frame',{projectId,frame,scale:1,includePixels:true,layers:['base']});
      assert(!result.isError,JSON.stringify(result.structuredContent));
      const pixels=result.structuredContent.pixels.base,visited=new Uint8Array(pixels.length);
      let components=0;
      for(let i=0;i<pixels.length;i++) {
        if(pixels[i]===null || visited[i]) continue;
        components++;
        const queue=[i];
        visited[i]=1;
        for(let at=0;at<queue.length;at++) {
          const current=queue[at],x=current%32,y=Math.floor(current/32);
          for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) {
            const nx=x+dx,ny=y+dy;
            if(nx<0 || ny<0 || nx>=32 || ny>=32) continue;
            const next=ny*32+nx;
            if(pixels[next]!==null && !visited[next]) { visited[next]=1;queue.push(next); }
          }
        }
      }
      return components;
    };
    const rigidPose=(pixels,bones)=>{
      const skeleton=posedBones(bones,{'arm-r':90}),owners=new Int32Array(32*32);
      for(let i=0;i<owners.length;i++) {
        const x=i%32+0.5,y=Math.floor(i/32)+0.5;
        let nearest=0,distance=Infinity;
        for(let b=0;b<bones.length;b++) {
          const candidate=segmentDistance(x,y,bones[b]);
          if(candidate<distance) { nearest=b;distance=candidate; }
        }
        owners[i]=nearest;
      }
      const target=Array(32*32).fill(null);
      for(let ty=0;ty<32;ty++) for(let tx=0;tx<32;tx++) {
        const targetIndex=ty*32+tx;
        for(let b=0;b<bones.length;b++) {
          const posed=skeleton[b],dx=tx+0.5-posed.start[0],dy=ty+0.5-posed.start[1];
          const cos=Math.cos(posed.rotation),sin=Math.sin(posed.rotation);
          const sx=Math.floor(bones[b].start[0]+dx*cos+dy*sin);
          const sy=Math.floor(bones[b].start[1]-dx*sin+dy*cos);
          if(sx<0 || sy<0 || sx>=32 || sy>=32) continue;
          const source=sy*32+sx;
          if(pixels[source]!==null && owners[source]===b) target[targetIndex]=pixels[source];
        }
      }
      return target;
    };
    const diff=async(projectId,a,b)=>(await ok('diff_frames',{projectId,a,b})).changedPixels;
    for(const preset of ['idle-bob','walk','run','attack-slash','hurt-flash','death-fall','jump']) {
      const project=await newProject(`Animation ${preset}`);
      await ok('set_pixels',{projectId:project.projectId,revision:0,frame:0,layer:'base',pixels});
      const generated=await ok('generate_animation',{projectId:project.projectId,revision:1,sourceFrame:0,preset,frames:4,tag:preset});
      assert.equal(generated.changed.frameIds.length,4);
      for(let i=0;i<3;i++) assert((await diff(project.projectId,generated.changed.frameIds[i],generated.changed.frameIds[i+1]))>0,preset);
      if(['idle-bob','walk','run'].includes(preset)) {
        const source=await counts(project.projectId,0);
        for(const frame of generated.changed.frameIds) {
          const count=await counts(project.projectId,frame);
          assert(Math.abs(count-source)<=source*0.15,`${preset} opaque count ${count} differs from ${source}`);
        }
      }
      if(preset==='walk') {
        assert((await diff(project.projectId,0,generated.changed.frameIds[0]))>0);
        assert((await diff(project.projectId,0,generated.changed.frameIds[2]))>0);
      }
    }

    const poseProject=await newProject('Rotated Rig');
    await ok('set_pixels',{projectId:poseProject.projectId,revision:0,frame:0,layer:'base',pixels});
    const rig=await ok('auto_rig_sprite',{projectId:poseProject.projectId,revision:1,frame:0,save:true,preset:'humanoid'});
    const posed=await ok('pose_from_rig',{projectId:poseProject.projectId,revision:rig.revision,sourceFrame:0,toFrame:'new',bones:{'arm-r':{rotate:90}}});
    const originalCount=await counts(poseProject.projectId,0);
    assert(Math.abs(await counts(poseProject.projectId,posed.changed.frameId)-originalCount)<=originalCount*0.15);
    assert.equal(await componentCount(poseProject.projectId,posed.changed.frameId),1);
    const detached=await ok('pose_from_rig',{projectId:poseProject.projectId,revision:posed.revision,sourceFrame:0,toFrame:'new',bones:{'forearm-r':{translate:{x:6,y:0}}}});
    assert(await counts(poseProject.projectId,detached.changed.frameId)<=originalCount*1.05);

    const layered=await newProject('Layered Joint Fill');
    const isRightArm=({x,y})=>y>=9 && y<=11 && x>=21;
    const body=await ok('set_pixels',{projectId:layered.projectId,revision:0,frame:0,layer:'base',pixels:pixels.filter(pixel=>!isRightArm(pixel))});
    const added=await ok('add_layer',{projectId:layered.projectId,revision:body.revision,name:'Right Arm'});
    const armLayer=added.changed.layerId;
    const arm=await ok('set_pixels',{projectId:layered.projectId,revision:added.revision,frame:0,layer:armLayer,pixels:pixels.filter(isRightArm)});
    const layeredRig=await ok('auto_rig_sprite',{projectId:layered.projectId,revision:arm.revision,frame:0,save:true,preset:'humanoid'});
    const layeredPose=await ok('pose_from_rig',{projectId:layered.projectId,revision:layeredRig.revision,sourceFrame:0,toFrame:'new',bones:{'arm-r':{rotate:90}}});
    const layeredSource=await call('get_frame',{projectId:layered.projectId,frame:0,scale:1,includePixels:true,layers:['base',armLayer]});
    const layeredOutput=await call('get_frame',{projectId:layered.projectId,frame:layeredPose.changed.frameId,scale:1,includePixels:true,layers:['base',armLayer]});
    const sourcePixels=layeredSource.structuredContent.pixels,outputPixels=layeredOutput.structuredContent.pixels;
    const baseRigid=rigidPose(sourcePixels.base,layeredRig.bones);
    const armRigid=rigidPose(sourcePixels[armLayer],layeredRig.bones);
    const baseBridges=outputPixels.base.flatMap((pixel,index)=>baseRigid[index]===null && pixel!==null ? [index] : []);
    assert(baseBridges.length>0);
    assert(baseBridges.every(index=>armRigid[index]===null));

    const shifted=await newProject('Shift Clipping',8,8);
    await ok('set_pixels',{projectId:shifted.projectId,revision:0,frame:0,layer:'base',pixels:[{x:7,y:4,color:'#fff'}]});
    const shift=await ok('shift',{projectId:shifted.projectId,revision:1,frame:0,layer:'base',dx:2,dy:0});
    assert.equal(shift.changed.count,0);
    assert.equal(await counts(shifted.projectId,0),0);

    const ellipse=await newProject('Ellipse Symmetry',16,16);
    await ok('draw_ellipse',{projectId:ellipse.projectId,revision:0,frame:0,layer:'base',cx:8,cy:8,rx:5,ry:3,color:'#fff'});
    const image=await call('get_frame',{projectId:ellipse.projectId,frame:0,scale:1,includePixels:true,layers:['base']});
    const raster=image.structuredContent.pixels.base;
    for(let y=0;y<16;y++) {
      for(let offset=0;offset<=7;offset++) {
        assert.equal(raster[y*16+8-offset],raster[y*16+8+offset]);
      }
    }
    for(let offset=0;offset<=7;offset++) {
      assert.deepEqual(raster.slice((8-offset)*16,(9-offset)*16),raster.slice((8+offset)*16,(9+offset)*16));
    }
  });


  await t.test('Shared GLB skeleton, animation and editable model',async()=>{
    const parts=[
      {type:'Box',name:'Chest',rig:true,color:'#A0D',position:[0,1,0]},
      {type:'Sphere',name:'Head',rig:true,parent:'Chest',position:[0,0.9,0],texture:{projectId:A,frame:1}},
      {type:'Cylinder',name:'Arm',rig:true,parent:'Chest',position:[0.8,0,0]},
    ];
    const model=await call('create_model',{name:'Walking Robot',parts,animations:['walk']});
    assert(!model.isError,JSON.stringify(model.structuredContent));
    const payload=model.structuredContent;
    const glb=await fs.readFile(payload.file);
    assert.equal(glb.readUInt32LE(0),0x46546c67);
    const structure=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString());
    assert.equal(structure.skins.length,1);
    const bones=structure.skins[0].joints.map(i=>structure.nodes[i].name);
    assert.equal(new Set(bones).size,bones.length);
    assert.equal(structure.animations[0].name,'walk');
    assert.equal(structure.images[0].mimeType,'image/png');
    const thumbnail=PNG.sync.read(Buffer.from(model.content[1].data,'base64'));
    assert(thumbnail.data.some((value,i)=>i%4===3 && value>0));
    const saved=await ok('get_model',{modelId:payload.modelId});
    assert.equal(saved.parts[0].color,'#aa00ddff');
    assert.equal(saved.parts[1].parent,'Chest');
    const newer=await ok('update_model',{modelId:payload.modelId,revision:0,name:'Renamed Robot'});
    assert.equal(newer.revision,1);
  });

  await t.test('Resources, prompts, tiles, UI and sound',async()=>{
    const available=await client.listResources();
    assert(available.resources.some(item=>item.uri===`assetstudio://projects/${A}`));
    assert((await client.listPrompts()).prompts.some(item=>item.name==='create_character'));
    const resource=await client.readResource({uri:`assetstudio://projects/${A}/frames/0.png`});
    assert.equal(resource.contents[0].mimeType,'image/png');
    const tileSet=await ok('create_tileset',{tileWidth:8,tileHeight:8,columns:2,rows:2});
    const tilesetId=tileSet.projectId;
    await ok('set_tile',{projectId:tilesetId,revision:0,tile:1,palette:{a:'#123'},rows:['aaaa']});
    assert.equal((await ok('check_seamless',{projectId:tilesetId,tile:1})).seamless,false);
    const autoSource=await ok('create_tileset',{tileWidth:8,tileHeight:8,columns:1,rows:1});
    await ok('set_tile',{projectId:autoSource.projectId,revision:0,tile:0,palette:{a:'#123456'},rows:Array(8).fill('aaaaaaaa')});
    const auto=await ok('generate_autotile',{projectId:autoSource.projectId,scheme:'blob47',source:{center:0}});
    assert.equal(auto.masks.length,47);
    const autotileFrame=await call('get_frame',{projectId:auto.projectId,frame:0,scale:1});
    const autotileImage=PNG.sync.read(Buffer.from(autotileFrame.content[1].data,'base64'));
    const innerIndex=auto.masks.indexOf(9),innerX=innerIndex%8*8,innerY=Math.floor(innerIndex/8)*8;
    const rgb=(x,y)=>[...autotileImage.data.subarray(((innerY+y)*autotileImage.width+innerX+x)*4,((innerY+y)*autotileImage.width+innerX+x)*4+3)];
    assert.deepEqual(rgb(0,0),[10,29,47]);
    assert.deepEqual(rgb(1,0),[10,29,47]);
    assert.deepEqual(rgb(0,1),[10,29,47]);
    assert.deepEqual(rgb(1,1),[14,42,69]);
    const autotileTiles=new Set();
    for(let tile=0;tile<47;tile++) {
      const x=tile%8*8,y=Math.floor(tile/8)*8,piece=new PNG({width:8,height:8});
      PNG.bitblt(autotileImage,piece,x,y,8,8,0,0);
      autotileTiles.add(piece.data.toString('hex'));
    }
    assert(autotileTiles.size>=10);
    const a2=await ok('generate_autotile',{projectId:tilesetId,scheme:'rpgmaker-a2',source:{center:1}});
    assert.deepEqual([a2.width,a2.height],[16,24]);
    const map=await ok('create_tilemap',{tilesetId,width:4,height:4});
    assert.equal(map.kind,'tilemap');
    assert.deepEqual([map.game.tilemap.width,map.game.tilemap.height,map.game.tilemap.tileWidth,map.game.tilemap.tileHeight],[4,4,8,8]);
    await ok('paint_tilemap',{projectId:map.projectId,revision:0,cells:[{x:2,y:1,tile:1}]});
    const tiled=await ok('export_tiled',{projectId:map.projectId});
    const tmj=JSON.parse(await fs.readFile(tiled.files.find(file=>file.name.endsWith('.tmj')).url,'utf8'));
    assert.equal(tmj.layers[0].data[6],2);
    const seam=await ok('create_tileset',{tileWidth:16,tileHeight:16,columns:1,rows:1});
    const seamlessRows=Array.from({length:16},(_,y)=>y%4===0 ? 'gGgg'.repeat(4) : 'g'.repeat(16));
    await ok('set_tile',{projectId:seam.projectId,revision:0,tile:0,frame:0,layer:'base',palette:{g:'#00ff00',G:'#008000'},rows:seamlessRows});
    assert.equal((await ok('check_seamless',{projectId:seam.projectId,tile:0})).seamless,true);
    const ui=await ok('create_from_template',{template:'ui-9slice',size:12});
    await ok('render_nine_slice_preview',{projectId:ui.projectId,width:27,height:19});
    const font=await ok('create_bitmap_font',{glyphWidth:8,glyphHeight:8,charset:'ABC'});
    const bmFont=await ok('export_bitmap_font',{projectId:font.projectId});
    assert.match(await fs.readFile(bmFont.files.find(file=>file.name.endsWith('.fnt')).url,'utf8'),/chars count=3/);
    const vfx=await ok('generate_vfx',{preset:'explosion',frames:4,size:16});
    assert.equal(vfx.frames.length,4);
    const sfx=await ok('generate_sfx',{preset:'coin'});
    assert.equal((await fs.readFile(sfx.file.url)).subarray(0,4).toString(),'RIFF');
  });

  await t.test('Video, JPEG, WebP and background extraction regressions',async()=>{
    const run=promisify(execFile);
    for (const [ext,encoder] of [['mp4','libx264'],['webm','libvpx-vp9']]) {
      const filename=path.join(dir,'sample.'+ext);
      await run('ffmpeg',['-f','lavfi','-i','testsrc2=size=64x48:rate=8:duration=1','-c:v',encoder,'-threads','1',filename]);
      const source=await ok('upload_source',{name:'sample.'+ext,base64:(await fs.readFile(filename)).toString('base64')});
      assert.deepEqual([source.width,source.height],[64,48]);
      const atlas=await ok('extract_sprite_sheet',{file:source.file,fps:8,limit:8});
      assert.equal(atlas.layout.frames.length,8);
    }
    for (const [format,extension] of [['jpeg','jpg'],['webp','webp']]) {
      const source=await sharp({create:{width:6,height:4,channels:3,background:'#ff00ff'}}).toFormat(format).toBuffer();
      const uploaded=await ok('upload_source',{name:'source.'+extension,base64:source.toString('base64')});
      const atlas=await ok('extract_sprite_sheet',{file:uploaded.file,method:'single',removeBackground:true,tolerance:16});
      const image=PNG.sync.read(await fs.readFile(atlas.png));
      assert(!image.data.some((value,i)=>i%4===3 && value>0));
    }
  });

  await t.test('Rotated workspace keys, quota and isolated defaults',async()=>{
    process.env.ASSETSTUDIO_MCP_KEYS=JSON.stringify({
      artist:{keys:['test-artist-key-current','test-artist-key-previous'],ratePerMinute:2,dailyQuota:10},
      reviewer:{keys:['test-reviewer-key-current'],ratePerMinute:20,dailyQuota:100},
    });
    async function request(key,name,args={}) {
      return fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+key,
        Accept:'application/json, text/event-stream','Content-Type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    }
    const created=await request('test-artist-key-current','create_project',{name:'Scoped',kind:'sprite',width:8,height:8});
    assert.equal(created.status,200);
    const record=(await created.json()).result.structuredContent;
    const own=await request('test-artist-key-previous','get_project',{projectId:record.projectId});
    assert.equal((await own.json()).result.structuredContent.name,'Scoped');
    const missing=await request('test-reviewer-key-current','get_project',{projectId:record.projectId});
    assert.equal((await missing.json()).result.structuredContent.error.code,'UNKNOWN_PROJECT');
    const limited=await request('test-artist-key-current','get_project',{projectId:record.projectId});
    assert.equal(limited.status,429);
    assert(Number(limited.headers.get('retry-after'))>0);
    assert.equal((await limited.json()).result.structuredContent.error.code,'RATE_LIMITED');
  });


  await t.test('Five concurrent writers and process restart',async()=>{
    const project=await newProject('Restart Test',8,8);
    const args={projectId:project.projectId,revision:0,frame:0,layer:'base'};
    const concurrent=await Promise.all(Array.from({length:5},(_,x)=>call('set_pixels',{...args,pixels:[{x,y:0,color:'#fff'}]})));
    assert.equal(concurrent.filter(item=>!item.isError).length,1);
    assert(concurrent.filter(item=>item.isError).every(item=>item.structuredContent.error.code==='REVISION_CONFLICT'));
    for (let restart=0;restart<2;restart++) {
      const child=new Client({name:'restart-check',version:'1'});
      try {
        await child.connect(new StdioClientTransport({command:process.execPath,args:['server/stdio.mjs'],
          env:{ASSETSTUDIO_DATA_DIR:dir}}));
        const loaded=await child.callTool({name:'get_project',arguments:{projectId:project.projectId}});
        assert.equal(loaded.structuredContent.revision,1);
        assert.equal(loaded.structuredContent.name,'Restart Test');
      } finally {await child.close();}
    }
  });


  await t.test('Large legacy write, progress messages and Aseprite import',async()=>{
    const big=await newProject('Legacy Capacity',128,128);
    const pixels=Array.from({length:16384},(_,i)=>({x:i%128,y:Math.floor(i/128),color:'#ABC'}));
    const saved=await ok('set_pixels',{projectId:big.projectId,revision:0,frame:0,layer:'base',pixels});
    assert.equal(saved.changed.count,16384);
    const progress=[];
    const bundle=await client.callTool({name:'export_bundle',arguments:{projectIds:[big.projectId]}},undefined,{
      onprogress:notification=>progress.push(notification.progress),
    });
    assert(!bundle.isError,JSON.stringify(bundle.structuredContent));
    assert.deepEqual(progress,[0,1]);

    const chunk=(type,data)=>{
      const header=Buffer.alloc(6);
      header.writeUInt32LE(data.length+6,0);header.writeUInt16LE(type,4);
      return Buffer.concat([header,data]);
    };
    const layer=Buffer.alloc(18);
    layer.writeUInt16LE(1,0);layer[12]=255;
    const cel=Buffer.alloc(20);
    cel[6]=255;cel.writeUInt16LE(2,7);cel.writeUInt16LE(2,16);cel.writeUInt16LE(2,18);
    const art=Buffer.from([17,42,80,255,0,0,0,0,0,0,0,0,0,0,0,0]);
    const sections=[chunk(0x2004,layer),chunk(0x2005,Buffer.concat([cel,deflateSync(art)]))];
    const frame=Buffer.alloc(16);
    frame.writeUInt32LE(16+sections.reduce((size,chunk)=>size+chunk.length,0),0);frame.writeUInt16LE(0xf1fa,4);
    frame.writeUInt16LE(2,6);frame.writeUInt16LE(150,8);
    const header=Buffer.alloc(128);
    header.writeUInt32LE(128+frame.readUInt32LE(0),0);header.writeUInt16LE(0xa5e0,4);
    header.writeUInt16LE(1,6);header.writeUInt16LE(2,8);header.writeUInt16LE(2,10);header.writeUInt16LE(32,12);header.writeUInt32LE(1,14);
    const base64=Buffer.concat([header,frame,...sections]).toString('base64');
    const source=await ok('upload_source',{name:'test.ase',base64});
    const imported=await ok('import_to_project',{file:source.file,method:'single'});
    assert.equal(imported.frames[0].duration,150);
    const image=await call('get_frame',{projectId:imported.projectId,frame:0,scale:1});
    assert.deepEqual(PNG.sync.read(Buffer.from(image.content[1].data,'base64')).data,art);
  });

  await t.test('Optional AI tools produce ordinary project data with a mocked provider',async()=>{
    const saved=saveAIEnvironment(),original=globalThis.fetch;
    try {
      for (const name of aiEnvironmentNames) delete process.env[name];
      process.env.ASSETSTUDIO_AI_PROVIDER='openai';
      assert.equal((await ok('get_capabilities')).ai,false);
      const missing=await fail('generate_sprite_from_text',{prompt:'A sprite'},'NOT_CONFIGURED');
      assert.deepEqual(missing.details.missing,['ASSETSTUDIO_AI_API_KEY']);
      process.env.ASSETSTUDIO_AI_API_KEY='test-image-provider-key';
      const image=new PNG({width:8,height:8});
      image.data.fill(255);
      const base64=PNG.sync.write(image).toString('base64');
      globalThis.fetch=(url,options)=>new URL(url).hostname==='api.openai.com'
        ? Promise.resolve(Response.json({data:[{b64_json:base64}]})) : original(url,options);
      const generated=await ok('generate_sprite_from_text',{prompt:'White sprite',width:8,height:8});
      assert.equal(generated.frames.length,1);
      const edited=await ok('inpaint_region',{projectId:B,revision:0,frame:0,layer:'base',x:0,y:0,w:1,h:1,prompt:'White dot'});
      assert.equal(edited.revision,1);
      const region=await ok('get_region',{projectId:B,frame:0,layer:'base',x:0,y:0,w:2,h:2});
      assert.deepEqual(region.rows,['a.','..']);
    } finally {
      globalThis.fetch=original;
      restoreAIEnvironment(saved);
    }
  });

  await t.test('Flow AI provider jobs, image keying and references',async()=>{
    const saved=saveAIEnvironment(),original=globalThis.fetch;
    try {
      for (const name of aiEnvironmentNames) delete process.env[name];
      process.env.ASSETSTUDIO_FLOW_API_URL='https://flow.test';
      process.env.ASSETSTUDIO_FLOW_API_KEY='k';
      process.env.ASSETSTUDIO_FLOW_POLL_MS='1';
      const capabilities=await ok('get_capabilities');
      assert.equal(capabilities.ai,true);
      assert.equal(capabilities.aiProvider,'flow');

      const image=new PNG({width:16,height:16});
      for (let y=0;y<16;y++) for (let x=0;x<16;x++) {
        const offset=(y*16+x)*4;
        image.data.set(x>=4 && x<12 && y>=4 && y<12 ? [255,255,255,255] : [255,0,255,255],offset);
      }
      const imageBytes=PNG.sync.write(image),requests=[],bodies=[];
      const greenImage=new PNG({width:16,height:16});
      for (let y=0;y<16;y++) for (let x=0;x<16;x++) {
        const offset=(y*16+x)*4;
        greenImage.data.set(x>=4 && x<12 && y>=4 && y<12 ? [255,255,255,255] : [0,255,0,255],offset);
      }
      const greenImageBytes=PNG.sync.write(greenImage);
      let generatedJobs=0;
      const pollCounts=new Map();
      globalThis.fetch=async(url,options={})=>{
        const target=String(url),authorization=new Headers(options.headers).get('authorization');
        requests.push({url:target,authorization});
        if (target==='https://flow.test/v1/images/generations') {
          bodies.push(JSON.parse(options.body));
          const id=`job${++generatedJobs}`;
          return Response.json({id,status:'queued'},{status:202});
        }
        const job=target.match(/^https:\/\/flow\.test\/v1\/jobs\/(job\d+)$/)?.[1];
        if (job) {
          if (job==='job3') return Response.json({id:job,status:'failed',error:'Mock Flow failure'});
          const count=(pollCounts.get(job) || 0)+1;
          pollCounts.set(job,count);
          if (count===1) return Response.json({id:job,status:'running'});
          return Response.json({id:job,status:'succeeded',outputs:[{url:`https://flow.test/v1/jobs/${job}/content?index=0`}]});
        }
        const contentJob=target.match(/^https:\/\/flow\.test\/v1\/jobs\/(job\d+)\/content\?index=0$/)?.[1];
        if (contentJob) {
          return new Response(contentJob==='job4' ? greenImageBytes : imageBytes,{headers:{'content-type':'image/png'}});
        }
        if (!target.startsWith('https://flow.test/')) return original(url,options);
        throw new Error('Unexpected Flow provider request');
      };

      const generated=await ok('generate_sprite_from_text',{prompt:'White sprite',width:8,height:8});
      const generatedFrame=await call('get_frame',{projectId:generated.projectId,frame:0,scale:1});
      const generatedImage=PNG.sync.read(Buffer.from(generatedFrame.content[1].data,'base64'));
      assert.equal(generatedImage.data[3],0);
      assert.deepEqual([...generatedImage.data.subarray((4*8+4)*4,(4*8+4)*4+4)],[255,255,255,255]);

      const project=await newProject('Flow Inpaint',8,8);
      const painted=await ok('set_pixels',{projectId:project.projectId,revision:0,frame:0,layer:'base',pixels:[{x:7,y:7,color:'#00ff00'}]});
      const beforeFrame=await call('get_frame',{projectId:project.projectId,frame:0,scale:1});
      const before=PNG.sync.read(Buffer.from(beforeFrame.content[1].data,'base64'));
      const edited=await ok('inpaint_region',{projectId:project.projectId,revision:painted.revision,frame:0,layer:'base',x:1,y:1,w:2,h:2,prompt:'White center'});
      const afterFrame=await call('get_frame',{projectId:project.projectId,frame:0,scale:1});
      const after=PNG.sync.read(Buffer.from(afterFrame.content[1].data,'base64'));
      for (let y=0;y<8;y++) for (let x=0;x<8;x++) {
        if (x>=1 && x<3 && y>=1 && y<3) continue;
        const offset=(y*8+x)*4;
        assert.deepEqual(after.data.subarray(offset,offset+4),before.data.subarray(offset,offset+4));
      }

      const failed=await fail('generate_sprite_from_text',{prompt:'Fail this job'},'UPSTREAM_ERROR');
      assert.equal(failed.message,'Mock Flow failure');
      const greenEdit=await ok('inpaint_region',{projectId:project.projectId,revision:edited.revision,frame:0,layer:'base',x:0,y:0,w:1,h:1,prompt:'Preserve the green border'});
      assert.equal(greenEdit.revision,edited.revision+1);
      const greenFrame=await call('get_frame',{projectId:project.projectId,frame:0,scale:1});
      const greenPixels=PNG.sync.read(Buffer.from(greenFrame.content[1].data,'base64'));
      assert.equal(greenPixels.data[3],255);
      const greenRegion=await ok('get_region',{projectId:project.projectId,frame:0,layer:'base',x:0,y:0,w:1,h:1});
      assert.notEqual(greenRegion.rows[0],'.');
      assert.equal(bodies.length,4);
      for (const body of bodies) {
        assert.equal(body.aspect_ratio,'1:1');
        assert.equal(body.max_credits,0);
        assert.equal(body.model,'nano-banana-2.1');
        assert.equal(body.n,1);
        assert.equal(body.wait,false);
        assert(body.prompt.includes('Center the subject on a perfectly flat solid pure magenta (#FF00FF) background'));
      }
      assert(bodies[1].reference_images[0].startsWith('data:image/'));
      const flowRequests=requests.filter(request=>request.url.startsWith('https://flow.test/'));
      assert(flowRequests.length>0);
      assert(flowRequests.every(request=>request.authorization==='Bearer k'));

      delete process.env.ASSETSTUDIO_FLOW_API_URL;
      process.env.ASSETSTUDIO_AI_PROVIDER='flow';
      const missing=await fail('generate_sprite_from_text',{prompt:'Missing URL'},'NOT_CONFIGURED');
      assert(missing.details.missing.includes('ASSETSTUDIO_FLOW_API_URL'));
      process.env.ASSETSTUDIO_FLOW_API_URL='http://flow.example';
      const insecure=await fail('generate_sprite_from_text',{prompt:'Insecure URL'},'NOT_CONFIGURED');
      assert(insecure.details.missing.includes('ASSETSTUDIO_FLOW_API_URL'));
      assert.match(insecure.message,/HTTPS is required/);
    } finally {
      globalThis.fetch=original;
      restoreAIEnvironment(saved);
    }
  });

});
