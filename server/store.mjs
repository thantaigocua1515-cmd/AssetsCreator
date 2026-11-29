import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BlobPreconditionFailedError } from '@vercel/blob';
import { hosted, readBlob, writeBlob } from './blob.mjs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { sampleProject } from '../src/project.js';

export const dataDir = process.env.ASSETSTUDIO_DATA_DIR || fileURLToPath(new URL('../.assetstudio', import.meta.url));
export const outputDir = path.join(dataDir, 'exports');
const projectPath = path.join(dataDir, 'project.json');
const lockPath = path.join(dataDir, 'project.lock');
const id = z.string().regex(/^(?!__proto__$|constructor$|prototype$)[a-zA-Z0-9_-]{1,90}$/);
export const pixelColor = z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i).nullable();

export const projectSchema = z.object({
  name: z.string().trim().min(1).max(100),
  width: z.number().int().min(1).max(128),
  height: z.number().int().min(1).max(128),
  fps: z.number().int().min(1).max(60),
  layers: z.array(z.object({ id, name: z.string().min(1).max(100), visible: z.boolean(), opacity: z.number().min(0).max(1) })).min(1).max(24),
  frames: z.array(z.object({ id, pixels: z.record(id,z.array(pixelColor).max(128*128)) })).min(1).max(128),
}).refine(project => {
  const layerIds = new Set(project.layers.map(layer => layer.id));
  return layerIds.size === project.layers.length &&
    new Set(project.frames.map(frame => frame.id)).size === project.frames.length &&
    project.width * project.height * project.layers.length * project.frames.length <= 2_000_000 &&
    project.frames.every(frame => Object.keys(frame.pixels).length === layerIds.size &&
      Object.keys(frame.pixels).every(id => layerIds.has(id) && frame.pixels[id].length === project.width * project.height));
}, 'Layer and frame IDs must be unique and raster dimensions must match. Project limit is 2 million cells.');

function readLocalProject() {
  try { return JSON.parse(fs.readFileSync(projectPath, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { revision: 0, project: sampleProject() };
  }
}

const blobKey = 'assetstudio/project.json.gz';
const empty = () => ({ revision:0, project:sampleProject() });

async function readHostedProject() {
  const blob = await readBlob(blobKey);
  if (!blob) return { value:empty(), etag:null };
  const compressed = Buffer.from(await new Response(blob.stream).arrayBuffer());
  return { value:JSON.parse(gunzipSync(compressed).toString('utf8')), etag:blob.blob.etag };
}

export async function getProject() {
  return hosted ? (await readHostedProject()).value : readLocalProject();
}

async function updateHostedProject(revision, update) {
  const current = await readHostedProject();
  if (current.value.revision !== revision) throw new Conflict(current.value.revision);
  const project = projectSchema.parse(update(current.value.project));
  const next = { revision:revision+1, project };
  const data = gzipSync(JSON.stringify(next));
  if (data.length > 4 * 1024 * 1024) {
    const error = new Error('Project exceeds the hosted save limit. Reduce its size or export the editable JSON.');
    error.status = 413;
    throw error;
  }
  try {
    await writeBlob(blobKey,data,{ contentType:'application/gzip',
      ...(current.etag ? { ifMatch:current.etag } : { allowOverwrite:false }) });
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError || !current.etag) {
      const latest = await readHostedProject();
      if (latest.value.revision !== revision) throw new Conflict(latest.value.revision);
    }
    throw error;
  }
  return next;
}

export class Conflict extends Error {
  constructor(revision) {
    super(`Revision conflict. Read the project again at revision ${revision}.`);
    this.revision = revision;
  }
}

export async function changeProject(revision, fn) {
  if (hosted) return updateHostedProject(revision, fn);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  let lock;
  for (let i = 0; !lock; i++) {
    try { lock = fs.openSync(lockPath, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST' || i >= 80) throw error;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > 20_000) fs.unlinkSync(lockPath);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await delay(25);
    }
  }
  try {
    const current = readLocalProject();
    if (revision !== current.revision) throw new Conflict(current.revision);
    const project = projectSchema.parse(fn(current.project));
    const next = { revision: revision + 1, project };
    const temporary = path.join(dataDir, `project-${randomUUID()}.tmp`);
    fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temporary, projectPath);
    return next;
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}
