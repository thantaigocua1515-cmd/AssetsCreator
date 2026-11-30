import { BlobAccessError, BlobError, get, put } from '@vercel/blob';

export const hosted = process.env.VERCEL === '1';
export const sourceLimit = 3 * 1024 * 1024;

async function withBlob(operation) {
  try {
    // The SDK also reads Vercel's OIDC token from the function's request context.
    return await operation();
  } catch (error) {
    if (error instanceof BlobError && error.message.startsWith('Vercel Blob: No blob credentials found.')) {
      throw Object.assign(new Error('Connect a private Vercel Blob store to this project for Production. Use the default BLOB prefix and redeploy.'), { status:503 });
    }
    if (error instanceof BlobAccessError ||
        (error instanceof BlobError && /^Vercel Blob: Failed to fetch blob: (401|403)\b/.test(error.message))) {
      throw Object.assign(new Error('Vercel Blob refused access. Check that the private store is connected to this project for Production, then redeploy.'), { status:503 });
    }
    throw error;
  }
}

export function readBlob(key, options = {}) {
  return withBlob(() => get(key, { ...options, access:'private', useCache:false }));
}

export function writeBlob(key, data, options = {}) {
  return withBlob(() => put(key, data, { ...options, access:'private', addRandomSuffix:false }));
}
