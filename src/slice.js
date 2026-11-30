function spans(start, end, active) {
  const spans = [];
  let first = null;
  for (let i = start; i <= end; i++) {
    if (i < end && active(i)) first ??= i;
    else if (first !== null) { spans.push([first, i]); first = null; }
  }
  return spans;
}

export function removeCornerColor({ data }, tolerance) {
  const [r, g, b] = data;
  for (let i = 0; i < data.length; i += 4) {
    if (Math.max(Math.abs(data[i] - r), Math.abs(data[i+1] - g), Math.abs(data[i+2] - b)) <= tolerance) data[i+3] = 0;
  }
}

export function sliceRects({ width, height, data }, method, columns, rows, maxFrames = 128) {
  const full = [{ x:0, y:0, w:width, h:height }];
  if (method === 'single') return full;
  if (method === 'grid') {
    const cols = Math.min(Math.max(1, Math.floor(columns)), width);
    const rowCount = Math.min(Math.max(1, Math.floor(rows)), height);
    if (cols * rowCount > maxFrames) throw new Error(`Reduce the grid to at most ${maxFrames} frames.`);
    return Array.from({ length: cols * rowCount }, (_, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const x = Math.floor(c * width / cols), y = Math.floor(r * height / rowCount);
      return { x, y, w:Math.floor((c+1)*width/cols)-x, h:Math.floor((r+1)*height/rowCount)-y };
    });
  }
  const visible = (x,y) => data[(y*width+x)*4+3] > 20;
  const bands = spans(0, height, y => {
    for (let x = 0; x < width; x++) if (visible(x,y)) return true;
    return false;
  });
  const rects = [];
  for (const [top,bottom] of bands) {
    const columns = spans(0, width, x => {
      for (let y = top; y < bottom; y++) if (visible(x,y)) return true;
      return false;
    });
    for (const [left,right] of columns) {
      if (rects.length === maxFrames) throw new Error(`Detected more than ${maxFrames} frames. Try grid slicing.`);
      rects.push({ x:left,y:top,w:right-left,h:bottom-top });
    }
  }
  return rects.length ? rects : full;
}
