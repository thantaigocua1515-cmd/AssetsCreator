import { z } from 'zod';

export const codes = z.enum([
  'INVALID_ARGUMENT', 'INVALID_INPUT', 'UNKNOWN_PROJECT', 'UNKNOWN_FRAME', 'UNKNOWN_LAYER', 'UNKNOWN_TAG', 'UNKNOWN_FILE',
  'REVISION_CONFLICT', 'OUT_OF_BOUNDS', 'EMPTY_FRAME', 'INVALID_FILE', 'FILE_TOO_LARGE', 'LIMIT_EXCEEDED',
  'DUPLICATE_NAME', 'UNSUPPORTED_FORMAT', 'RATE_LIMITED', 'NOT_CONFIGURED', 'UPSTREAM_ERROR', 'INTERNAL',
]);

export const errorSchema = z.object({
  error: z.object({ code:codes, message:z.string(), details:z.record(z.string(),z.unknown()).optional() }),
});

export class AssetError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function invalidInput(error) {
  return new AssetError('INVALID_ARGUMENT', 'Tool arguments failed validation.', {
    issues:error.issues.slice(0,32).map(({ path, message }) => ({ path:path.map(String), message })),
    issueCount:error.issues.length,
  });
}

export function toolError(error) {
  const safe = error instanceof AssetError ? error :
    error instanceof z.ZodError ? invalidInput(error) :
    new AssetError('INTERNAL', 'AssetStudio could not complete this operation.');
  if (!(error instanceof AssetError || error instanceof z.ZodError)) console.error(error);
  return { error:{ code:safe.code, message:safe.message, ...(safe.details && { details:safe.details }) } };
}
