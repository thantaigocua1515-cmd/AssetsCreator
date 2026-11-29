import { get, put } from '@vercel/blob';

export const hosted = process.env.VERCEL === '1';
export const sourceLimit = 3 * 1024 * 1024;

function verifyStore() {
  if (!(process.env.BLOB_READ_WRITE_TOKEN || (process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN))) {
    const error = new Error('Connect a private Vercel Blob store to this project.');
    error.status = 503;
    throw error;
  }
}

export function readBlob(key, options = {}) {
  verifyStore();
  return get(key, { ...options, access:'private', useCache:false });
}

export function writeBlob(key, data, options = {}) {
  verifyStore();
  return put(key, data, { ...options, access:'private', addRandomSuffix:false });
}
