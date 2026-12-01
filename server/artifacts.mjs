import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { deleteBlob, hosted, listBlobs, publishBlob, readBlob, writeBlob } from './blob.mjs';
import { dataDir } from './store.mjs';
import { secureEqual, workspaceDirectory, workspaceScope } from './workspace.mjs';
import { AssetError } from './errors.mjs';

const prefix = 'assetstudio/exports/';
export const artifactName = /^[a-zA-Z0-9_-]{1,120}\.(png(?:\.meta)?|(?:vfx|unity|phaser3)\.json|json|glb|gif|apng|webp|tres|tscn|meta|css|zip|tsj|tmj|fnt|wav)$/;

export { secureEqual };
const directory=()=>path.join(workspaceDirectory(dataDir),'exports');
export const downloadSecret=()=>process.env.ASSETSTUDIO_ARTIFACT_SECRET || process.env.ASSETSTUDIO_MCP_TOKEN || process.env.ASSETSTUDIO_WEB_TOKEN;

function sign(file,expires,scope) {
  const secret=downloadSecret();
  if (!secret) throw new AssetError('NOT_CONFIGURED','Set ASSETSTUDIO_ARTIFACT_SECRET to sign hosted downloads.',{missing:['ASSETSTUDIO_ARTIFACT_SECRET']});
  return createHmac('sha256',secret).update(`assetstudio-download\n${file}\n${expires}`+(scope ? '\n'+scope : '')).digest('base64url');
}

export function artifactUrl(file,origin) {
  if (!artifactName.test(file)) throw new Error('Invalid artifact filename.');
  if (!hosted) return path.join(directory(),file);
  const expires = Date.now() + 24*60*60*1000;
  const scope=workspaceScope();
  const query = new URLSearchParams({ file, expires:String(expires), signature:sign(file,expires,scope),...(scope && {scope}) });
  return new URL('/api/download?' + query,origin).href;
}

export async function saveArtifact(file,data,contentType,origin) {
  const url = artifactUrl(file,origin);
  if (hosted) await writeBlob(prefix+file,data,{ contentType, allowOverwrite:true });
  else {
    await fs.mkdir(directory(),{ recursive:true, mode:0o700 });
    await fs.writeFile(url,data,{ mode:0o600 });
  }
  return url;
}

export function isDownloadAuthorized(file, expires, signature, scope) {
  return typeof file === 'string' && artifactName.test(file) &&
    typeof expires === 'string' && /^\d{13}$/.test(expires) && Number(expires) >= Date.now() &&
    typeof signature === 'string' && secureEqual(signature,sign(file,expires,scope));
}

export const getArtifact = file => readBlob(prefix+file);

const mimeTypes = {
  png:'image/png',json:'application/json',glb:'model/gltf-binary',gif:'image/gif',apng:'image/apng',
  webp:'image/webp',wav:'audio/wav',zip:'application/zip',css:'text/css',tres:'text/plain',
  fnt:'text/plain',meta:'text/plain',tsj:'application/json',tmj:'application/json',
};
const mimeType = file => mimeTypes[path.extname(file).slice(1)] || 'application/octet-stream';

export async function listArtifacts(limit=50,cursor,origin) {
  const make = (name,bytes,createdAt,mime) => ({ name,bytes,createdAt,mime,url:artifactUrl(name,origin) });
  if (hosted) {
    const page = await listBlobs({ prefix,limit,cursor });
    return { files:page.blobs.map(blob=>make(blob.pathname.slice(prefix.length),blob.size,blob.uploadedAt.toISOString(),
      mimeType(blob.pathname))),nextCursor:page.hasMore ? page.cursor : null };
  }
  const names = (await fs.readdir(directory()).catch(error=>{
    if (error.code==='ENOENT') return [];
    throw error;
  })).filter(file=>artifactName.test(file)).sort().filter(file=>!cursor || file>cursor);
  const files = await Promise.all(names.slice(0,limit).map(async file=>{
    const stat=await fs.stat(path.join(directory(),file));
    return make(file,stat.size,stat.mtime.toISOString(),mimeType(file));
  }));
  return { files,nextCursor:names.length>limit ? files.at(-1).name : null };
}

export async function readArtifact(file) {
  if (!artifactName.test(file)) throw new AssetError('UNKNOWN_FILE','Invalid export filename.');
  if (hosted) {
    const blob=await getArtifact(file);
    if (!blob) throw new AssetError('UNKNOWN_FILE','Export was not found.');
    if (blob.blob.size>3*1024*1024) throw new AssetError('LIMIT_EXCEEDED','Use the export URL for artifacts over 3 MiB.');
    return { mime:blob.blob.contentType,data:Buffer.from(await new Response(blob.stream).arrayBuffer()) };
  }
  const target=path.join(directory(),file);
  try {
    if ((await fs.stat(target)).size>3*1024*1024) throw new AssetError('LIMIT_EXCEEDED','Use the export path for artifacts over 3 MiB.');
    return {mime:mimeType(file),data:await fs.readFile(target)};
  } catch (error) {
    if (error.code==='ENOENT') throw new AssetError('UNKNOWN_FILE','Export was not found.');
    throw error;
  }
}


export async function publicArtifact(file,data,contentType) {
  if (!process.env.ASSETSTUDIO_PUBLIC_BLOB_TOKEN) {
    throw new AssetError('NOT_CONFIGURED','Configure a separate public Blob store with ASSETSTUDIO_PUBLIC_BLOB_TOKEN.',{missing:['ASSETSTUDIO_PUBLIC_BLOB_TOKEN']});
  }
  if (!hosted) {
    throw new AssetError('INVALID_ARGUMENT','Configure a separate public Blob store with ASSETSTUDIO_PUBLIC_BLOB_TOKEN.');
  }
  return (await publishBlob(prefix+file,data,contentType)).url;
}

export async function deleteArtifact(file) {
  if (!artifactName.test(file)) throw new AssetError('UNKNOWN_FILE','Invalid export filename.');
  if (hosted) {
    await deleteBlob(prefix+file);
    if (process.env.ASSETSTUDIO_PUBLIC_BLOB_TOKEN) await deleteBlob(prefix+file,{ token:process.env.ASSETSTUDIO_PUBLIC_BLOB_TOKEN });
  } else {
    try { await fs.unlink(path.join(directory(),file)); }
    catch (error) {
      if (error.code==='ENOENT') throw new AssetError('UNKNOWN_FILE','Export was not found.');
      throw error;
    }
  }
  return { deleted:true };
}
