export function line(x0, y0, x1, y1) {
  const points = [];
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  while (true) {
    points.push([x0, y0]);
    if (x0 === x1 && y0 === y1) return points;
    const twice = 2 * error;
    if (twice >= dy) { error += dy; x0 += sx; }
    if (twice <= dx) { error += dx; y0 += sy; }
  }
}

export function shape(kind, start, end) {
  if (kind === 'line') return line(...start, ...end);
  const [left, right] = [start[0], end[0]].sort((a,b) => a-b);
  const [top, bottom] = [start[1], end[1]].sort((a,b) => a-b);
  if (left === right || top === bottom) return line(...start, ...end);
  if (kind === 'rectangle') return [
    ...line(left, top, right, top), ...line(right, top, right, bottom),
    ...line(right, bottom, left, bottom), ...line(left, bottom, left, top),
  ];
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  const rx = (right - left) / 2, ry = (bottom - top) / 2;
  const steps = Math.ceil(Math.PI * Math.max(rx, ry) * 4);
  return Array.from({ length: steps }, (_, i) => {
    const angle = Math.PI * 2 * i / steps;
    return [Math.round(cx + rx * Math.cos(angle)), Math.round(cy + ry * Math.sin(angle))];
  });
}

export function paint(pixels, width, height, points, color, size = 1, mirror = false) {
  const start = -Math.floor((size - 1) / 2);
  for (const [x, y] of points) {
    for (let dy = start; dy < start + size; dy++) {
      for (let dx = start; dx < start + size; dx++) {
        const px = x + dx, py = y + dy;
        if (px < 0 || px >= width || py < 0 || py >= height) continue;
        pixels[py * width + px] = color;
        if (mirror) pixels[py * width + width - 1 - px] = color;
      }
    }
  }
}

export function fill(pixels, width, height, x, y, color) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const start = y * width + x;
  const target = pixels[start];
  if (target === color) return;
  const queue = [start];
  pixels[start] = color;
  for (let i = 0; i < queue.length; i++) {
    const pos = queue[i];
    const column = pos % width;
    const neighbors = [];
    if (column > 0) neighbors.push(pos - 1);
    if (column < width - 1) neighbors.push(pos + 1);
    if (pos >= width) neighbors.push(pos - width);
    if (pos + width < pixels.length) neighbors.push(pos + width);
    for (const cell of neighbors) {
      if (pixels[cell] !== target) continue;
      pixels[cell] = color;
      queue.push(cell);
    }
  }
}
