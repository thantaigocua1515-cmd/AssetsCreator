import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const requireBlobDependency = createRequire(import.meta.resolve('@vercel/blob'));
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = requireBlobDependency('undici');

test('hosted editor distinguishes missing settings and accepts Vercel request-context OIDC', async t => {
  process.env.VERCEL = '1';
  for (const name of ['ASSETSTUDIO_WEB_TOKEN', 'ASSETSTUDIO_MCP_TOKEN', 'BLOB_READ_WRITE_TOKEN', 'BLOB_STORE_ID', 'VERCEL_OIDC_TOKEN']) {
    delete process.env[name];
  }

  const mockNetwork = new MockAgent();
  mockNetwork.disableNetConnect();
  const originalDispatcher = getGlobalDispatcher();
  setGlobalDispatcher(mockNetwork);
  t.after(async () => {
    setGlobalDispatcher(originalDispatcher);
    await mockNetwork.close();
    delete globalThis[Symbol.for('@vercel/request-context')];
  });

  const { default: handler } = await import('../api/index.js');
  const server = createServer((req,res)=>{
    req.headers.host='assetscreator.test';
    return handler(req,res);
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  mockNetwork.enableNetConnect(`127.0.0.1:${server.address().port}`);
  const request = (route, options) => fetch(`http://127.0.0.1:${server.address().port}/api/index?_route=${route}`, options);

  const missingWorkspaceKey = await request('project');
  assert.equal(missingWorkspaceKey.status, 503);
  assert.match((await missingWorkspaceKey.json()).error, /ASSETSTUDIO_WEB_TOKEN or ASSETSTUDIO_MCP_TOKEN/);

  process.env.ASSETSTUDIO_WEB_TOKEN = 'test-workspace-key';
  const login = await request('session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'test-workspace-key' }),
  });
  assert.equal(login.status, 204);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const signedIn = { headers: { Cookie: cookie } };
  const missingBlob = await request('project', signedIn);
  assert.equal(missingBlob.status, 503);
  assert.match((await missingBlob.json()).error, /private Vercel Blob store/);

  process.env.BLOB_STORE_ID = 'store_test';
  const claims = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 1200 })).toString('base64url');
  const token = `eyJhbGciOiJIUzI1NiJ9.${claims}.local-test`;
  globalThis[Symbol.for('@vercel/request-context')] = {
    get: () => ({ headers: { 'x-vercel-oidc-token': token } }),
  };
  const blob = mockNetwork.get('https://test.private.blob.vercel-storage.com');
  const requestForProject = {
    method: 'GET', path: '/assetstudio/project.json.gz?cache=0',
    headers: { authorization: 'Bearer ' + token },
  };
  blob.intercept(requestForProject).reply(403);
  const refused = await request('project', signedIn);
  assert.equal(refused.status, 503);
  assert.match((await refused.json()).error, /Vercel Blob refused access/);

  blob.intercept(requestForProject).reply(404);
  const response = await request('project', signedIn);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).hosted, true);
  mockNetwork.assertNoPendingInterceptors();

  process.env.ASSETSTUDIO_MCP_TOKEN='test-agent-key';
  const records=new Map();
  let etag=0;
  blob.intercept({method:'GET',path:/^\/assetstudio\//}).reply(({path})=>{
    const key=new URL(path,'https://assetscreator.test').pathname.slice(1);
    const current=records.get(key);
    return current ? {statusCode:200,data:current.body,responseOptions:{headers:{
      etag:current.etag,'content-type':current.contentType,'content-length':String(current.body.length),
    }}} : {statusCode:404,data:''};
  }).persist();
  const provider=mockNetwork.get('https://vercel.com');
  provider.intercept({method:'PUT',path:/^\/api\/blob\/\?pathname=/}).reply(({path,body,headers})=>{
    const key=new URL(path,'https://vercel.com').searchParams.get('pathname');
    const current=records.get(key);
    const values=new Headers(headers);
    const match=values.get('x-if-match');
    if((match && match!==current?.etag) || (current && !match && values.get('x-allow-overwrite')!=='1')) {
      return {statusCode:412,data:{error:{code:'precondition_failed',message:'revision changed'}}};
    }
    const value={body:Buffer.from(body),etag:'"mock-'+(++etag)+'"',contentType:values.get('x-content-type')};
    records.set(key,value);
    const url='https://test.private.blob.vercel-storage.com/'+key;
    return {statusCode:200,data:{url,downloadUrl:url,pathname:key,etag:value.etag,contentType:value.contentType}};
  }).persist();

  const rpc=async(name,args)=>{
    const raw=await request('mcp',{
      method:'POST',headers:{Authorization:'Bearer test-agent-key','Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}),
    });
    assert.equal(raw.status,200);
    return (await raw.json()).result;
  };
  const created=await rpc('create_project',{name:'Hosted project',kind:'sprite',width:8,height:8});
  assert(!created.isError,JSON.stringify(created.structuredContent));
  const projectId=created.structuredContent.projectId;
  const concurrent=await Promise.all(Array.from({length:5},(_,x)=>rpc('set_pixels',{
    projectId,revision:0,frame:0,layer:'base',pixels:[{x,y:0,color:'#fff'}],
  })));
  assert.equal(concurrent.filter(result=>!result.isError).length,1);
  assert(concurrent.filter(result=>result.isError).every(result=>result.structuredContent.error.code==='REVISION_CONFLICT'));
  const exported=await rpc('export_sprite_sheet',{projectId});
  assert(!exported.isError,JSON.stringify(exported.structuredContent));
  const query=new URL(exported.structuredContent.png).searchParams;
  const good=await request('download&'+query);
  assert.equal(good.status,200);
  assert.equal(Buffer.from(await good.arrayBuffer()).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  query.set('signature','tampered');
  assert.equal((await request('download&'+query)).status,403);
  query.delete('signature');
  assert.equal((await request('download&'+query)).status,403);

});
