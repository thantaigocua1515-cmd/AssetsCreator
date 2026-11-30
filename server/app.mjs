import express from 'express';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { getProject, changeProject, consumeQuota, projectSchema, Conflict } from './store.mjs';
import { createMcp } from './mcp.mjs';
import { hosted } from './blob.mjs';
import { artifactName, downloadSecret, getArtifact, isDownloadAuthorized, secureEqual } from './artifacts.mjs';

import { AssetError, toolError } from './errors.mjs';
import { findKey, keyBindings, validScope, withWorkspace } from './workspace.mjs';

export const app = express();
app.disable('x-powered-by');
const json = express.json({ limit:'24mb' });
const projectJson = express.json({ limit:'128mb' });
const projectRoutes = new Set(['/api/project','/api/validate']);
app.use((req,res,next) => projectRoutes.has(req.path) ? next() : json(req,res,next));

const webSecret = () => process.env.ASSETSTUDIO_WEB_TOKEN || process.env.ASSETSTUDIO_MCP_TOKEN;
const mcpSecret = () => process.env.ASSETSTUDIO_MCP_TOKEN;
const cookieName = 'assetstudio_session';
const sessionDuration = 7 * 24 * 60 * 60 * 1000;

function signSession(expires,secret) {
  return createHmac('sha256',secret).update('assetstudio-session:' + expires).digest('base64url');
}
function validWebSession(req,secret) {
  const value = req.headers.cookie?.split(/;\s*/).find(cookie => cookie.startsWith(cookieName + '='))?.slice(cookieName.length+1);
  const [expires, signature] = value?.split('.') ?? [];
  return Boolean(secret && /^\d{13}$/.test(expires) && Number(expires) >= Date.now() && signature &&
    secureEqual(signature,signSession(expires,secret)));
}
function authorizedWeb(req,res,next) {
  const secret = webSecret();
  if (!secret) {
    if (!hosted) return next();
    return res.status(503).json({ error:'Set ASSETSTUDIO_WEB_TOKEN or ASSETSTUDIO_MCP_TOKEN in the Vercel Production environment, then redeploy.' });
  }
  if (validWebSession(req,secret)) return next();
  res.status(401).json({ error:'Sign in to open the shared workspace.' });
}

app.post('/api/session', (req,res) => {
  res.set('Cache-Control','no-store');
  const secret = webSecret();
  if (!secret || typeof req.body?.token !== 'string' || !secureEqual(req.body.token,secret)) {
    return res.status(401).json({ error:'Invalid workspace access key.' });
  }
  const expires = Date.now() + sessionDuration;
  res.cookie(cookieName,expires + '.' + signSession(expires,secret), {
    httpOnly:true, sameSite:'strict', secure:hosted, path:'/', maxAge:sessionDuration,
  }).status(204).end();
});

function sendProject(req,res,value) {
  res.set('Cache-Control','no-store').vary('Accept-Encoding');
  const { project,revision } = value;
  const json = JSON.stringify({ project,revision,hosted });
  if (hosted && req.acceptsEncodings('gzip') && json.length > 4096) {
    return res.type('json').set('Content-Encoding','gzip').send(gzipSync(json));
  }
  return res.type('json').send(json);
}

app.get('/api/project', authorizedWeb, async (req,res) => {
  const value = await getProject();
  if (req.query.revision === String(value.revision)) {
    return res.set('Cache-Control','no-store').status(304).end();
  }
  sendProject(req,res,value);
});
app.post('/api/validate', authorizedWeb, projectJson, (req,res) => {
  const result = projectSchema.safeParse(req.body);
  res.status(result.success ? 200 : 400).json({ valid:result.success });
});
app.put('/api/project', authorizedWeb, projectJson, async (req,res,next) => {
  try {
    const { revision, project } = req.body || {};
    if (!Number.isSafeInteger(revision) || revision < 0) return res.status(400).json({ error:'Invalid revision' });
    const saved = await changeProject(revision, () => project);
    res.json({ revision:saved.revision });
  } catch (error) {
    if (error instanceof Conflict) return res.status(409).json({ revision:error.revision, error:error.message });
    if (error.name === 'ZodError') return res.status(400).json({ error:'Invalid project', details:error.issues });
    next(error);
  }
});

function allowedMcpOrigin(origin,token) {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const configured = process.env.ASSETSTUDIO_MCP_ORIGIN;
    return ['http:','https:'].includes(url.protocol) && url.origin === origin &&
      (['localhost','127.0.0.1','[::1]'].includes(url.hostname) || (configured ? origin === configured : Boolean(token)));
  } catch { return false; }
}

app.all('/mcp', async (req,res,next) => {
  const { origin,authorization } = req.headers;
  const token = mcpSecret();
  const bindings=keyBindings();
  const allowed = allowedMcpOrigin(origin,token || bindings.length);
  res.vary('Origin').set({
    'Access-Control-Allow-Headers':'authorization, content-type, mcp-protocol-version, mcp-session-id',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Access-Control-Expose-Headers':'WWW-Authenticate, Retry-After',
  });
  if (allowed) res.set('Access-Control-Allow-Origin',origin || '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).set('Allow','POST').end();
  if (!allowed) return res.status(403).json({ error:'MCP origin is not allowed.' });
  const peer = req.socket.remoteAddress;
  const local = !hosted && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '');
  const binding=findKey(authorization,token,bindings) || (!token && !bindings.length && local ? {scope:''} : null);
  if (!binding) {
    return res.status(401).set('WWW-Authenticate','Bearer realm="AssetStudio"')
      .json({ error:authorization ? 'Invalid MCP access key' : 'MCP access key required.' });
  }
  const host = req.get('host');
  if (hosted && !/^[a-zA-Z0-9.-]+(?::443)?$/.test(host ?? '')) {
    return res.status(400).json({ error:'Invalid deployment hostname.' });
  }
  if (binding.scope && ['tools/call','resources/read','prompts/get'].includes(req.body?.method)) {
    try { await withWorkspace(binding.scope,()=>consumeQuota(binding)); }
    catch(error) {
      if (!(error instanceof AssetError) || error.code!=='RATE_LIMITED') return next(error);
      const data=toolError(error);
      return res.status(429).set('Retry-After',String(error.details.retryAfter)).json({
        jsonrpc:'2.0',id:req.body.id ?? null,
        result:{isError:true,structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]},
      });
    }
  }
  const server = createMcp({ origin:hosted ? 'https://' + host : undefined,scope:binding.scope });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator:undefined, enableJsonResponse:req.body?.params?._meta?.progressToken === undefined });
  res.on('close', () => { void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  } catch (error) { next(error); }
});

app.get('/api/download', async (req,res) => {
  const { file, expires, signature, scope } = req.query;
  if (!hosted || !downloadSecret() || typeof file !== 'string' || !artifactName.test(file)) return res.sendStatus(403);
  if (scope!==undefined && !validScope(scope)) return res.sendStatus(403);
  if (!isDownloadAuthorized(file,expires,signature,scope) && (scope || !validWebSession(req,webSecret()))) return res.sendStatus(403);
  const result = await withWorkspace(scope,()=>getArtifact(file));
  if (!result) return res.sendStatus(404);
  res.set({
    'Content-Type':result.blob.contentType || 'application/octet-stream',
    'Content-Disposition':`attachment; filename="${file}"`,
    'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff',
  });
  await pipeline(Readable.fromWeb(result.stream),res);
});

app.use((error,_req,res,next) => {
  if (res.headersSent) return next(error);
  res.status(error.status ?? 500).json({ error:error.status ? error.message : 'AssetStudio request failed' });
  if (!error.status) console.error(error);
});
