import { PNG } from 'pngjs';
import { atlasLayout } from '../src/project.js';
import { saveArtifact } from './artifacts.mjs';

export function raster(project, index) {
  const { width, height, layers, frames } = project;
  const image = new PNG({ width, height });
  for (const layer of [...layers].reverse()) {
    if (!layer.visible || !layer.opacity) continue;
    frames[index].pixels[layer.id].forEach((color, i) => {
      if (!color) return;
      const bytes = Buffer.from(color.slice(1), 'hex');
      const pos = i * 4;
      const srcAlpha = (bytes[3] ?? 255) / 255 * layer.opacity;
      const dstAlpha = image.data[pos+3] / 255 * (1 - srcAlpha);
      const alpha = srcAlpha + dstAlpha;
      if (!alpha) return;
      for (let c = 0; c < 3; c++) image.data[pos+c] = Math.round((bytes[c]*srcAlpha + image.data[pos+c]*dstAlpha)/alpha);
      image.data[pos+3] = Math.round(alpha * 255);
    });
  }
  return image;
}

export async function writeAtlas(images, base, columns, gap, duration, origin) {
  const layout = atlasLayout(images.map(image => ({ width:image.width, height:image.height, duration })),columns,gap);
  if (layout.width > 16384 || layout.height > 16384 || layout.width * layout.height > 33554432) throw new Error('The atlas is too large.');
  const image = new PNG({ width:layout.width, height:layout.height });
  layout.frames.forEach((frame,i) => PNG.bitblt(images[i],image,0,0,frame.w,frame.h,frame.x,frame.y));
  const [png,json] = await Promise.all([
    saveArtifact(base + '.png',PNG.sync.write(image),'image/png',origin),
    saveArtifact(base + '.json',JSON.stringify(layout,null,2),'application/json',origin),
  ]);
  return { png, json, layout };
}

export function exportAtlas(project, revision, columns, gap, origin) {
  const base = (project.name.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,65) || 'sprite') + '-r' + revision + '-' + columns + 'c-' + gap + 'p';
  return writeAtlas(project.frames.map((_,i) => raster(project,i)),base,columns,gap,Math.round(1000/project.fps),origin);
}
