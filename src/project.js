export const PALETTE = [
  '#101114', '#2b2e36', '#4a4e5a', '#777c89', '#a2a7b1', '#c8cbd1', '#e5e6ec', '#f7f6f2',
  '#431e28', '#78303b', '#ba4445', '#e7694c', '#ff9d2e', '#ffbb54', '#ffdc80', '#fff0ae',
  '#46304d', '#713e72', '#ac4a82', '#e47b9c', '#55314b', '#853f35', '#a85b37', '#d57d47',
  '#253b40', '#315f5a', '#458969', '#77b872', '#2c4560', '#386d8c', '#579ac2', '#88c9e1',
];
export const EDITOR_MAX_DIMENSION = 1024;
// Mirrors CELLS in server/schema.mjs.
export const MAX_CELLS = 8_388_608;
export const DEFAULT_COLOR = '#ff9d2e';
export const uid = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
export const blank = (width, height) => Array(width * height).fill(null);
export const projectCells = project => project.width * project.height * project.layers.length * project.frames.length;
const colorCache = new Map();
let rasterCanvas, rasterContext, rasterImage;

export async function sendJson(url,method,value) {
  const headers = { 'Content-Type':'application/json' };
  let body = JSON.stringify(value);
  if (body.length > 100_000 && typeof CompressionStream !== 'undefined') {
    const stream = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
    body = await new Response(stream).blob();
    headers['Content-Encoding'] = 'gzip';
  }
  return fetch(url,{ method,headers,body });
}

export function newProject(name = 'Untitled', width = 32, height = 32) {
  return {
    name, width, height, fps: 8,
    layers: [{ id: 'base', name: 'Artwork', visible: true, opacity: 1 }],
    frames: [{ id: uid(), pixels: { base: blank(width, height) } }],
  };
}

export function sampleProject() {
  const width = 32;
  const height = 32;
  const layers = [
    { id: 'shine', name: 'Highlights', visible: true, opacity: 1 },
    { id: 'slime', name: 'Slime body', visible: true, opacity: 1 },
    { id: 'shadow', name: 'Ground shadow', visible: true, opacity: 1 },
  ];
  const sides = [[13,18],[10,21],[8,23],[7,24],[6,25],[6,25],[5,26],[5,26],[4,27],[4,27],[4,27],[4,27],[4,27],[5,26],[5,26],[6,25],[7,24],[9,22]];
  function frame(index, lift, squash) {
    const slime = blank(width, height);
    const shine = blank(width, height);
    const shadow = blank(width, height);
    const put = (target, x, y, value) => {
      if (x >= 0 && x < width && y >= 0 && y < height) target[y * width + x] = value;
    };
    const pixel = (target, x, y, value) => put(target, x, y + Math.round(lift + squash * (25 - y) / 17), value);
    for (let y = 25; y <= 28; y++) {
      const offset = [2, 0, 1, 4][y - 25];
      for (let x = 6 + offset; x <= 25 - offset; x++) put(shadow, x, y, y === 26 ? '#211c24' : '#271f27');
    }
    sides.forEach(([left, right], row) => {
      const y = row + 8;
      const prev = sides[row - 1] || [32, -1];
      const next = sides[row + 1] || [32, -1];
      for (let x = left; x <= right; x++) {
        const outline = x === left || x === right || x < prev[0] || x > prev[1] || x < next[0] || x > next[1];
        let color = '#ff9d2e';
        if (y >= 23 || x > 23) color = y >= 24 ? '#d66722' : '#ec7d24';
        if (y < 15 && x < 22 || y < 19 && x < 8) color = '#ffbb54';
        if (y <= 11 && x >= 10 && x < 21) color = '#ffd276';
        if (y === 22 && x < 9 || y === 23 && x < 10) color = '#ed8027';
        pixel(slime, x, y, outline ? '#3d2028' : color);
      }
    });
    const add = (positions, color, target = slime) => positions.forEach(([x,y]) => pixel(target, x, y, color));
    add([[13,10],[14,10],[15,10],[16,10],[11,11],[12,11],[13,11],[10,12],[9,13],[9,14]], '#fff0ae', shine);
    add([[11,12],[12,12],[8,15],[22,11],[23,12]], '#ffd579', shine);
    add([[8,19],[9,19],[8,20],[9,20],[22,19],[23,19],[22,20],[23,20]], '#ef7547');
    const blink = index === 3;
    for (const x of [11, 19]) {
      for (let y = blink ? 18 : 16; y <= (blink ? 18 : 19); y++) {
        add([[x,y],[x + 1,y]], '#40242b');
      }
      if (!blink) add([[x,16]], '#ffdf9c');
    }
    add([[14,20],[17,20],[15,21],[16,21]], '#66302e');
    add([[15,20],[16,20]], '#ffcd68');
    add([[11,24],[12,24],[20,24]], '#ee852d');
    return { id: 'idle-' + index, pixels: { shine, slime, shadow } };
  }
  return { name: 'slime_idle', width, height, fps: 8, layers, frames: [
    frame(0,0,0), frame(1,0,1), frame(2,-1,0), frame(3,0,0),
  ] };
}

function rgbaForColor(color) {
  const value = String(color).trim().toLowerCase();
  if (colorCache.has(value)) return colorCache.get(value);
  let rgba = null;
  if (/^#[0-9a-f]{3}$/.test(value)) {
    rgba = [...value.slice(1)].map(channel => parseInt(channel + channel,16));
    rgba.push(255);
  } else if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(value)) {
    rgba = [1,3,5].map(offset => parseInt(value.slice(offset,offset+2),16));
    rgba.push(value.length === 9 ? parseInt(value.slice(7,9),16) : 255);
  }
  colorCache.set(value,rgba);
  return rgba;
}

export function frameCanvas(project, index, base) {
  const canvas = base || document.createElement('canvas');
  canvas.width = project.width;
  canvas.height = project.height;
  const ctx = canvas.getContext('2d');
  const frame = project.frames[index];
  if (!frame) {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    return canvas;
  }
  if (!rasterCanvas) {
    rasterCanvas = document.createElement('canvas');
    rasterContext = rasterCanvas.getContext('2d');
  }
  if (rasterCanvas.width !== project.width || rasterCanvas.height !== project.height) {
    rasterCanvas.width = project.width;
    rasterCanvas.height = project.height;
    rasterImage = rasterContext.createImageData(project.width,project.height);
  }
  const data = rasterImage.data;
  [...project.layers].reverse().forEach(layer => {
    if (!layer.visible) return;
    const raster = frame.pixels[layer.id];
    if (!raster) return;
    data.fill(0);
    for (let i=0;i<raster.length;i++) {
      const color = raster[i];
      if (!color) continue;
      const rgba = rgbaForColor(color);
      if (!rgba) continue;
      const offset = i * 4;
      data[offset] = rgba[0];
      data[offset+1] = rgba[1];
      data[offset+2] = rgba[2];
      data[offset+3] = rgba[3];
    }
    rasterContext.putImageData(rasterImage,0,0);
    ctx.globalAlpha = layer.opacity;
    ctx.globalCompositeOperation = layer.blend === 'multiply' ? 'multiply' : layer.blend === 'add' ? 'lighter' : 'source-over';
    ctx.drawImage(rasterCanvas,0,0);
  });
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  return canvas;
}

export function atlasLayout(frames, columns, gap) {
  const count = Math.min(Math.max(columns, 1), frames.length);
  const cellWidth = Math.max(...frames.map(frame => frame.width));
  const cellHeight = Math.max(...frames.map(frame => frame.height));
  const width = count * cellWidth + (count - 1) * gap;
  const rows = Math.ceil(frames.length / count);
  return {
    width, height: rows * cellHeight + (rows - 1) * gap,
    frames: frames.map((frame, i) => ({
      x: (i % count) * (cellWidth + gap), y: Math.floor(i / count) * (cellHeight + gap),
      w: frame.width, h: frame.height, duration: frame.duration || 0,
    })),
  };
}

export function makeAtlas(frames, columns, gap) {
  const layout = atlasLayout(frames, columns, gap);
  if (layout.width > 16384 || layout.height > 16384 || layout.width * layout.height > 33554432) {
    throw new Error('This sheet is too large. Reduce the frame count or frame size.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  frames.forEach((frame, i) => ctx.drawImage(frame.canvas, layout.frames[i].x, layout.frames[i].y));
  return { canvas, layout };
}

export function download(value, filename) {
  const blob = value instanceof Blob ? value : new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadCanvas(canvas, filename, scale = 1) {
  return new Promise((resolve, reject) => {
    if (canvas.width * scale > 16384 || canvas.height * scale > 16384 ||
      canvas.width * canvas.height * scale * scale > 33554432) {
      reject(new Error('The PNG is too large. Choose a smaller export scale.'));
      return;
    }
    const result = document.createElement('canvas');
    result.width = canvas.width * scale;
    result.height = canvas.height * scale;
    const ctx = result.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, 0, 0, result.width, result.height);
    result.toBlob(blob => {
      if (!blob) return reject(new Error('PNG encoding failed.'));
      download(blob, filename);
      resolve();
    }, 'image/png');
  });
}
