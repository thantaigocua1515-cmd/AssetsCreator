import { PNG } from 'pngjs';
import { normalizeColor } from './schema.mjs';

export const rgba = color => color ? Buffer.from(normalizeColor(color).slice(1),'hex') : Buffer.alloc(4);
export const visible = color => color !== null && color.slice(-2) !== '00';
export const hex = bytes => bytes[3] ? '#' + Buffer.from(bytes).toString('hex') : null;

export function composite(target,i,source,opacity=1,mode='normal') {
  const a = source[3]/255*opacity;
  if (!a) return;
  const b = target[i+3]/255;
  const alpha = a+b*(1-a);
  for (let c=0;c<3;c++) {
    const foreground = source[c], background = target[i+c];
    const blend = mode === 'multiply' ? foreground*background/255 :
      mode === 'add' ? Math.min(255,foreground+background) : foreground;
    target[i+c] = Math.round((a*(1-b)*foreground + a*b*blend + b*(1-a)*background)/alpha);
  }
  target[i+3] = Math.round(alpha*255);
}

export function raster(project,index,only) {
  const { width,height } = project;
  const image = new PNG({ width,height });
  for (const layer of [...project.layers].reverse()) {
    if ((!only && !layer.visible) || (only && !only.includes(layer.id)) || !layer.opacity) continue;
    project.frames[index].pixels[layer.id].forEach((color,i) => {
      if (color) composite(image.data,i*4,rgba(color),layer.opacity,layer.blend);
    });
  }
  return image;
}
