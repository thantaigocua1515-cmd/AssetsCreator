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
  const server = createServer(handler).listen(0, '127.0.0.1');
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
});
