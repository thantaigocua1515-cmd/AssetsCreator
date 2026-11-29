import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { hosted, readBlob, writeBlob } from './blob.mjs';
import { outputDir } from './store.mjs';

const prefix = 'assetstudio/exports/';
export const artifactName = /^[a-zA-Z0-9_-]{1,120}\.(png|json|glb)$/;

export function secureEqual(a,b) {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left,right);
}

function sign(file, expires) {
  const secret = process.env.ASSETSTUDIO_MCP_TOKEN;
  if (!secret) throw new Error('Set ASSETSTUDIO_MCP_TOKEN before enabling hosted MCP.');
  return createHmac('sha256',secret).update(`assetstudio-download\n${file}\n${expires}`).digest('base64url');
}

export async function saveArtifact(file,data,contentType,origin) {
  if (!artifactName.test(file)) throw new Error('Invalid artifact filename.');
  if (!hosted) {
    await fs.mkdir(outputDir,{ recursive:true, mode:0o700 });
    const local = path.join(outputDir,file);
    await fs.writeFile(local,data,{ mode:0o600 });
    return local;
  }
  await writeBlob(prefix+file,data,{ contentType, allowOverwrite:true });
  const expires = Date.now() + 24*60*60*1000;
  const query = new URLSearchParams({ file, expires:String(expires), signature:sign(file,expires) });
  return new URL('/api/download?' + query,origin).href;
}

export function isDownloadAuthorized(file, expires, signature) {
  return typeof file === 'string' && artifactName.test(file) &&
    typeof expires === 'string' && /^\d{13}$/.test(expires) && Number(expires) >= Date.now() &&
    typeof signature === 'string' && secureEqual(signature,sign(file,expires));
}

export const getArtifact = file => readBlob(prefix+file);
