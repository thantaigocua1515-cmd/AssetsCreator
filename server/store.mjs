import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BlobPreconditionFailedError } from '@vercel/blob';
import { hosted, listBlobs, readBlob, writeBlob } from './blob.mjs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { sampleProject } from '../src/project.js';
import { projectSchema, normalizeColor, CELLS } from './schema.mjs';
import { workspaceDirectory } from './workspace.mjs';
import { AssetError } from './errors.mjs';

export { projectSchema, pixelColor } from './schema.mjs';
export const dataDir = process.env.ASSETSTUDIO_DATA_DIR || fileURLToPath(new URL('../.assetstudio', import.meta.url));
export const defaultId = 'default';
const prefix = 'assetstudio/projects/';
const defaultKey = 'assetstudio/project.json.gz';
const projectKey = id => id === defaultId ? defaultKey : prefix + id + '.json.gz';
const localKey = key => key === defaultKey ? path.join(workspaceDirectory(dataDir),'project.json') : path.join(workspaceDirectory(dataDir),'objects',key);
const timestamp = () => new Date().toISOString();
const empty = () => ({ revision:0, projectId:defaultId, project:sampleProject(), updatedAt:'1970-01-01T00:00:00.000Z' });

export class Conflict extends AssetError {
  constructor(revision) {
    super('REVISION_CONFLICT', `Revision conflict. Read the project again at revision ${revision}.`, { currentRevision:revision });
    this.revision = revision;
  }
}

function normalizeRecord(value,id) {
  const record = { projectId:id, updatedAt:'1970-01-01T00:00:00.000Z', ...value };
  if (record.deleted) throw new AssetError('UNKNOWN_PROJECT', 'Project was deleted.');
  if (!record.canonical) {
    for (const frame of record.project.frames) for (const pixels of Object.values(frame.pixels)) {
      for (let i = 0; i < pixels.length; i++) pixels[i] = normalizeColor(pixels[i]);
    }
  }
  return record;
}

async function readRecord(key) {
  if (hosted) {
    const blob = await readBlob(key);
    if (!blob) return { value:null, etag:null };
    const data = Buffer.from(await new Response(blob.stream).arrayBuffer());
    const lastWrite=blob.blob.uploadedAt;
    return { value:JSON.parse(gunzipSync(data).toString('utf8')), etag:blob.blob.etag,
      updatedAt:lastWrite instanceof Date ? lastWrite.toISOString() : lastWrite };
  }
  try {
    const data = fs.readFileSync(localKey(key));
    return { value:JSON.parse(key === defaultKey ? data.toString('utf8') : gunzipSync(data).toString('utf8')),
      updatedAt:fs.statSync(localKey(key)).mtime.toISOString() };
  } catch (error) {
    if (error.code === 'ENOENT') return { value:null };
    throw error;
  }
}

async function saveRecord(key,value,etag) {
  const json = JSON.stringify(value);
  const data = gzipSync(json);
  if (hosted) {
    if (data.length > 16 * 1024 * 1024) throw new AssetError('LIMIT_EXCEEDED','Compressed project exceeds 16 MiB.');
    await writeBlob(key,data,{ contentType:'application/gzip', ...(etag ? { ifMatch:etag } : { allowOverwrite:false }) });
    return;
  }
  const file = localKey(key);
  fs.mkdirSync(path.dirname(file),{ recursive:true,mode:0o700 });
  const temporary = file + '-' + randomUUID() + '.tmp';
  fs.writeFileSync(temporary,key === defaultKey ? json : data,{ mode:0o600 });
  fs.renameSync(temporary,file);
}

async function lockLocal(key) {
  const file = localKey(key) + '.lock';
  fs.mkdirSync(path.dirname(file),{ recursive:true,mode:0o700 });
  for (let attempt = 0; ; attempt++) {
    try {
      const handle = fs.openSync(file,'wx');
      return () => { fs.closeSync(handle); fs.unlinkSync(file); };
    } catch (error) {
      if (error.code !== 'EEXIST' || attempt >= 200) throw error;
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 60_000) fs.unlinkSync(file);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await delay(15);
    }
  }
}

async function load(id) {
  const current = await readRecord(projectKey(id));
  const value = current.value ?? (id === defaultId ? empty() : null);
  if (!value) throw new AssetError('UNKNOWN_PROJECT', `Unknown project: ${id}`);
  const record=normalizeRecord(value,id);
  if (record.revision>0 && record.updatedAt==='1970-01-01T00:00:00.000Z' && current.updatedAt) {
    record.updatedAt=current.updatedAt;
  }
  return { ...current, value:record };
}

export async function getProject(id = defaultId) {
  return (await load(id)).value;
}

export function enforceBudget(width,height,frames,layers) {
  if (width*height*frames*layers > CELLS) throw new AssetError('LIMIT_EXCEEDED','Project exceeds the 8,388,608-cell raster budget.');
}

export async function createProject(project) {
  const id = 'p_' + randomUUID();
  const value = { projectId:id, revision:0, updatedAt:timestamp(), canonical:true, project:projectSchema.parse(project) };
  await saveRecord(projectKey(id),value);
  return value;
}

async function writeRevision(id,revision,edit) {
  const key = projectKey(id);
  const unlock = hosted ? undefined : await lockLocal(key);
  try {
    const current = await load(id);
    if (revision !== undefined && revision !== current.value.revision) throw new Conflict(current.value.revision);
    const next = await edit(current.value);
    next.revision = current.value.revision + 1;
    next.updatedAt = timestamp();
    next.canonical = true;
    try { await saveRecord(key,next,current.etag); }
    catch (error) {
      if (hosted && (error instanceof BlobPreconditionFailedError || !current.etag)) {
        const newer = await getProject(id);
        if (newer.revision !== current.value.revision) throw new Conflict(newer.revision);
      }
      throw error;
    }
    return next;
  } finally { unlock?.(); }
}

const historyKey = id => `assetstudio/history/${id}/${randomUUID()}.json.gz`;

export async function changeProject(revision, fn, id = defaultId) {
  return writeRevision(id,revision,async current => {
    const previous = current.project;
    const next = projectSchema.parse(fn(structuredClone(previous)));
    const snapshot = historyKey(id);
    await saveRecord(snapshot,previous);
    return { ...current, project:next, undo:[...(current.undo || []),snapshot].slice(-50), redo:[] };
  });
}

export async function moveHistory(id,direction,revision) {
  return writeRevision(id,revision,async current => {
    const stack = current[direction] || [];
    if (!stack.length) throw new AssetError('INVALID_ARGUMENT', `No project changes to ${direction}.`);
    const { value } = await readRecord(stack.at(-1));
    if (!value) throw new AssetError('INTERNAL','The history snapshot is unavailable.');
    const snapshot = historyKey(id);
    await saveRecord(snapshot,current.project);
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    return { ...current, project:value, [direction]:stack.slice(0,-1), [opposite]:[...(current[opposite] || []),snapshot].slice(-50) };
  });
}

export async function deleteProject(id,confirmName,revision) {
  await writeRevision(id,revision,current => {
    if (current.project.name !== confirmName) throw new AssetError('INVALID_ARGUMENT','confirmName must match the project name.');
    return id === defaultId ? { ...empty(), project:sampleProject() } : { projectId:id, deleted:true };
  });
}

function entry(record) {
  const { projectId, revision, updatedAt, project } = record;
  return { projectId, name:project.name, kind:project.kind || 'sprite', width:project.width,
    height:project.height, frameCount:project.frames.length, revision, updatedAt };
}

export async function listProjects(limit,cursor) {
  const projects = cursor ? [] : [entry(await getProject())];
  let nextCursor = cursor;
  do {
    const count = limit - projects.length;
    if (!count) return { projects, nextCursor:nextCursor || 'start' };
    let keys;
    if (hosted) {
      const page = await listBlobs({ prefix, limit:count, cursor:nextCursor === 'start' ? undefined : nextCursor });
      keys = page.blobs.map(item => item.pathname);
      nextCursor = page.hasMore ? page.cursor : undefined;
    } else {
      const directory = localKey(prefix);
      const ordered = fs.existsSync(directory) ? fs.readdirSync(directory).filter(file => file.endsWith('.json.gz')).sort() : [];
      const rest = nextCursor && nextCursor !== 'start' ? ordered.filter(file => file > nextCursor) : ordered;
      keys = rest.slice(0,count).map(file => prefix+file);
      nextCursor = rest.length > count ? rest[count-1] : undefined;
    }
    for (let i=0;i<keys.length;i+=6) {
      const entries=await Promise.all(keys.slice(i,i+6).map(async key=>{
        const {value}=await readRecord(key);
        return value && !value.deleted ? entry(value) : null;
      }));
      projects.push(...entries.filter(Boolean));
    }
  } while (nextCursor && projects.length < limit);
  return { projects, nextCursor:nextCursor || null };
}

const modelKey = id => 'assetstudio/models/'+id+'.json.gz';

export async function getModelRecord(id) {
  const {value}=await readRecord(modelKey(id));
  if (!value) throw new AssetError('UNKNOWN_PROJECT','Model was not found.',{modelId:id});
  return value;
}

export async function saveModelRecord(id,revision,manifest) {
  const key=modelKey(id), unlock=hosted ? undefined : await lockLocal(key);
  try {
    const {value,etag}=await readRecord(key);
    if (revision!==undefined && !value) throw new AssetError('UNKNOWN_PROJECT','Model was not found.',{modelId:id});
    if (value && revision!==value.revision) throw new Conflict(value.revision);
    const next={ ...manifest,modelId:id,revision:(value?.revision ?? -1)+1,updatedAt:timestamp() };
    try { await saveRecord(key,next,etag); }
    catch (error) {
      if (error instanceof BlobPreconditionFailedError) throw new Conflict((await getModelRecord(id)).revision);
      throw error;
    }
    return next;
  } finally { unlock?.(); }
}


export async function consumeQuota(binding) {
  const key='assetstudio/quota.json.gz', now=Date.now();
  const minute=Math.floor(now/60000), day=Math.floor(now/86400000);
  const unlock=hosted ? undefined : await lockLocal(key);
  try {
    for(let i=0;i<8;i++) {
      const {value,etag}=await readRecord(key);
      const usedMinute=value?.minute===minute ? value.minuteCount : 0;
      const usedDay=value?.day===day ? value.dayCount : 0;
      const delayUntil=usedDay>=binding.dailyQuota ? (day+1)*86400000 : usedMinute>=binding.ratePerMinute ? (minute+1)*60000 : 0;
      if (delayUntil) throw new AssetError('RATE_LIMITED','Workspace usage limit reached.',{ retryAfter:Math.max(1,Math.ceil((delayUntil-now)/1000)) });
      try {
        await saveRecord(key,{minute,day,minuteCount:usedMinute+1,dayCount:usedDay+1},etag);
        return;
      } catch(error) {
        if (!hosted || (etag && !(error instanceof BlobPreconditionFailedError))) throw error;
        if (!etag && !(await readRecord(key)).value) throw error;
        await delay(10*(i+1));
      }
    }
    throw new AssetError('RATE_LIMITED','Workspace is busy. Try again shortly.',{retryAfter:1});
  } finally { unlock?.(); }
}
