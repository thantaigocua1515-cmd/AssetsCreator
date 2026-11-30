import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

const workspace = new AsyncLocalStorage();
export const workspaceScope = () => workspace.getStore() || '';
export const withWorkspace = (scope,fn) => workspace.run(scope || '',fn);
export const workspaceDirectory = root => {
  const scope=workspaceScope();
  return scope ? path.join(root,'workspaces',scope) : root;
};
export const workspacePrefix = () => {
  const scope=workspaceScope();
  return scope ? 'assetstudio/workspaces/'+scope+'/' : '';
};
export const scopedKey = key => workspacePrefix()+key;
export const validScope = scope => typeof scope==='string' && /^[a-f0-9]{24}$/.test(scope);

const keyConfig=z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),z.object({
  keys:z.array(z.string().min(16).max(256)).min(1).max(8),
  ratePerMinute:z.number().int().min(1).max(1000).default(60),
  dailyQuota:z.number().int().min(1).max(100_000).default(5000),
}));
let previous, cached=[];
export function keyBindings() {
  const config=process.env.ASSETSTUDIO_MCP_KEYS;
  if (config===previous) return cached;
  let next;
  try { next=config ? keyConfig.parse(JSON.parse(config)) : {}; }
  catch { throw Object.assign(new Error('ASSETSTUDIO_MCP_KEYS is invalid.'),{status:503}); }
  const seen=new Set();
  const users=Object.entries(next).map(([name,entry])=>{
    for(const token of entry.keys) {
      if(seen.has(token)) throw new Error('Duplicate key in ASSETSTUDIO_MCP_KEYS.');
      seen.add(token);
    }
    return {scope:createHash('sha256').update(name).digest('hex').slice(0,24),...entry};
  });
  previous=config;cached=users;
  return users;
}

export function secureEqual(a,b) {
  const left=Buffer.from(String(a)),right=Buffer.from(String(b));
  return left.length===right.length && timingSafeEqual(left,right);
}

export function findKey(authorization,main,bindings) {
  const match=typeof authorization==='string' && /^Bearer (.+)$/i.exec(authorization);
  if (!match) return null;
  if (main && secureEqual(match[1],main)) return {scope:''};
  return bindings.find(binding=>binding.keys.some(key=>secureEqual(match[1],key))) || null;
}
