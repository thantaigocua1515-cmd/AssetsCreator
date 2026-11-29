import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from './app.mjs';

const root = fileURLToPath(new URL('..',import.meta.url));
if (process.argv.includes('--dev')) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server:{ middlewareMode:true, allowedHosts: ['localhost','.openai.com','.chatgpt.com','.oaiusercontent.com'] }, appType:'spa' });
  app.use(vite.middlewares);
} else {
  app.use(express.static(path.join(root,'dist')));
  app.get('/', (_req,res) => res.sendFile(path.join(root,'dist','index.html')));
}
const port = Number(process.env.PORT ?? 3000);
app.listen(port, process.env.ASSETSTUDIO_HOST ?? '0.0.0.0', () => console.log(`AssetStudio listening on port ${port}`));
