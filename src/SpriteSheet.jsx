import { useEffect, useMemo, useRef, useState } from 'react';
import { Film, ImagePlus, RefreshCw, Download, Images, FileJson } from 'lucide-react';
import { download, downloadCanvas, EDITOR_MAX_DIMENSION, frameCanvas, makeAtlas, MAX_CELLS, newProject, uid } from './project';
import { removeCornerColor, sliceRects } from './slice';

const frameOf = (canvas, duration) => ({ canvas, width: canvas.width, height: canvas.height, duration });
function crop(source, x, y, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(source, x, y, width, height, 0, 0, width, height);
  return canvas;
}

function splitImage(source, method, columns, rows, tolerance, removeBackground) {
  const { width, height } = source;
  if (method === 'single' && !removeBackground) return [frameOf(source,125)];
  const ctx = source.getContext('2d');
  const image = ctx.getImageData(0,0,width,height);
  if (removeBackground) {
    removeCornerColor(image,tolerance);
    ctx.putImageData(image,0,0);
  }
  return sliceRects(image,method,columns,rows).map(({ x,y,w,h }) => frameOf(crop(source,x,y,w,h),125));
}

function mediaEvent(video, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('Video decoding timed out. Try an MP4 or WebM file.')), 8000);
    const done = error => {
      clearTimeout(timer);
      video.removeEventListener(type, loaded);
      video.removeEventListener('error', failed);
      error ? reject(error) : resolve();
    };
    const loaded = () => done();
    const failed = () => done(new Error('This video format could not be decoded.'));
    video.addEventListener(type, loaded, { once: true });
    video.addEventListener('error', failed, { once: true });
  });
}

async function sampleVideo(file, settings) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  video.muted = true;
  video.preload = 'auto';
  try {
    const loaded = mediaEvent(video, 'loadeddata');
    video.src = url;
    await loaded;
    if (!Number.isFinite(video.duration) || !video.videoWidth || !video.videoHeight) throw new Error('Video duration or dimensions are unavailable.');
    const scale = Math.min(1, settings.maxSize / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(scale * video.videoWidth));
    const height = Math.max(1, Math.round(scale * video.videoHeight));
    const frames = [];
    const start = Math.min(settings.start, Math.max(0, video.duration - 0.01));
    for (let i = 0; i < settings.limit && start + i / settings.fps < video.duration; i++) {
      const time = Math.min(start + i / settings.fps, Math.max(0, video.duration - 0.01));
      if (Math.abs(time - video.currentTime) > 0.0001) {
        const seek = mediaEvent(video, 'seeked');
        video.currentTime = time;
        await seek;
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(video, 0,0,width,height);
      frames.push(frameOf(canvas, Math.round(1000 / settings.fps)));
    }
    return frames;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

const numeric = (value, min, max, fallback = min) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) && value !== '' ? Number(value) : fallback));

export default function SpriteSheet({ project, onEdit, onExport, notify }) {
  const [file, setFile] = useState(null);
  const [extracted, setExtracted] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [columns, setColumns] = useState(4);
  const [gap, setGap] = useState(0);
  const [method, setMethod] = useState('auto');
  const [sliceCols, setSliceCols] = useState(4), [sliceRows, setSliceRows] = useState(1);
  const [removeBackground, setRemoveBackground] = useState(false), [tolerance, setTolerance] = useState(12);
  const [fps, setFps] = useState(8), [start, setStart] = useState(0), [limit, setLimit] = useState(24), [maxSize, setMaxSize] = useState(128);
  const input = useRef(null), preview = useRef(null), run = useRef(0);
  const isVideo = Boolean(file && (file.type.startsWith('video/') || /\.(mp4|webm|mov|ogv)$/i.test(file.name)));
  const unavailable = loading || Boolean(file && !extracted);
  const frames = useMemo(() => extracted ?? project.frames.map((_, i) => frameOf(frameCanvas(project,i), Math.round(1000 / project.fps))), [extracted, project]);
  const atlas = useMemo(() => {
    try { return makeAtlas(frames, Math.floor(numeric(columns,1,128)), Math.floor(numeric(gap,0,32))); }
    catch (error) { return { error: error.message }; }
  }, [frames, columns, gap]);
  const fileName = file?.name.replace(/\.[^.]+$/, '') || project.name;
  async function exportSheet() {
    if (unavailable) return notify(loading ? 'Wait for frame extraction to finish.' : 'Extract frames from the source before exporting.');
    if (atlas.error) return notify(atlas.error);
    await downloadCanvas(atlas.canvas, fileName + '_sheet.png');
    notify('Sprite sheet exported.');
  }
  useEffect(() => { onExport(exportSheet); });
  useEffect(() => {
    if (!atlas.canvas || !preview.current) return;
    preview.current.width = atlas.layout.width;
    preview.current.height = atlas.layout.height;
    preview.current.getContext('2d').drawImage(atlas.canvas, 0, 0);
  }, [atlas, loading]);

  async function extract(sourceFile = file) {
    if (!sourceFile) return;
    const id = ++run.current;
    setLoading(true);
    setError(null);
    try {
      const video = sourceFile.type.startsWith('video/') || /\.(mp4|webm|mov|ogv)$/i.test(sourceFile.name);
      let next;
      if (video) next = await sampleVideo(sourceFile, {
        fps: numeric(fps, 1, 30), start: numeric(start, 0, 86400),
        limit: Math.floor(numeric(limit, 1, 128)), maxSize: Math.floor(numeric(maxSize, 8, 512)),
      });
      else {
        const image = await createImageBitmap(sourceFile);
        if (image.width * image.height > 16777216) { image.close(); throw new Error('Image exceeds 16 megapixels. Resize it and try again.'); }
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        canvas.getContext('2d').drawImage(image,0,0);
        image.close();
        next = splitImage(canvas, method, numeric(sliceCols,1,128), numeric(sliceRows,1,128), numeric(tolerance,0,255), removeBackground);
      }
      if (id === run.current) setExtracted(next);
    } catch (error) {
      if (id === run.current) {
        setError(error.message);
        notify(error.message);
      }
    }
    finally { if (id === run.current) setLoading(false); }
  }
  function importFile(source) {
    if (!source) return;
    setFile(source);
    setExtracted(null);
    extract(source);
  }
  function editFrames() {
    if (!extracted) return onEdit(null);
    const w = Math.max(...frames.map(frame => frame.width)), h = Math.max(...frames.map(frame => frame.height));
    const scale = Math.min(1, EDITOR_MAX_DIMENSION / Math.max(w,h), Math.sqrt(MAX_CELLS / (w*h*frames.length)));
    const result = newProject(fileName.slice(0, 100) || 'Imported frames', Math.max(1, Math.round(w*scale)), Math.max(1, Math.round(h*scale)));
    result.fps = Math.max(1, Math.min(60, Math.round(1000/(frames[0].duration || 125))));
    result.frames = frames.map(frame => {
      const scratch = document.createElement('canvas');
      scratch.width = result.width; scratch.height = result.height;
      const ctx = scratch.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(frame.canvas,0,0,Math.max(1,Math.round(frame.width * scale)),Math.max(1,Math.round(frame.height * scale)));
      const { data } = ctx.getImageData(0,0,result.width,result.height);
      return { id: uid(), pixels: { base: Array.from({ length: result.width * result.height }, (_, i) =>
        data[i*4+3] ? '#' + Array.from(data.subarray(i*4,i*4+4)).map(v => v.toString(16).padStart(2,'0')).join('') : null) } };
    });
    onEdit(result);
  }
  const numberField = (label, value, set, min, max, step = 1) => <label className="field">{label}<input type="number" min={min} max={max} step={step} value={value} onChange={e => set(e.target.value)} /></label>;

  return <div className="studio-workspace">
    <section className="studio-center">
      <div className="studio-toolbar"><h1><Film size={17} /> Sprite Sheet</h1><div className="studio-buttons">
        <button className="secondary-btn" onClick={editFrames} disabled={unavailable}>Open in Pixel Studio</button>
        <button className="secondary-btn" disabled={!!atlas.error || unavailable} onClick={() => download(atlas.layout, fileName + '_sheet.json')}><FileJson size={15} /> Atlas JSON</button>
        <button className="primary-btn" disabled={!!atlas.error || unavailable} onClick={() => exportSheet().catch(error => notify(error.message))}><Download size={15} /> PNG</button>
      </div></div>
      <div className="media-stage" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); importFile(e.dataTransfer.files[0]); }}>
        {loading ? <p className="media-meta" role="status">Extracting frames…</p> : unavailable || atlas.error ? <p className="media-meta">{error || atlas.error || 'Select a source to extract frames.'}</p> :
          <><canvas ref={preview} className="sheet-preview checker" style={{ width: Math.max(atlas.layout.width, Math.min(640, atlas.layout.width * 4)), aspectRatio: atlas.layout.width / atlas.layout.height }} aria-label="Packed sprite sheet preview" key={atlas.layout.width + 'x' + atlas.layout.height} />
          <p className="media-meta">{frames.length} frames · {atlas.layout.width} × {atlas.layout.height} px · {extracted ? fileName : 'Current project'}</p></>}
      </div>
    </section>
    <aside className="studio-sidebar">
      <h2>Source</h2>
      <input type="file" ref={input} accept="image/*,video/*" hidden onChange={e => { importFile(e.target.files[0]); e.target.value = ''; }} />
      <button className="drop-zone" onClick={() => input.current.click()}><ImagePlus size={17} /> Import image or video</button>
      {file && <><p className="work-note">{file.name}</p>
        {isVideo ? <>
          <div className="form-row">{numberField('Sample FPS',fps,setFps,1,30)}{numberField('Start (s)',start,setStart,0,86400,0.1)}</div>
          <div className="form-row">{numberField('Frame limit',limit,setLimit,1,128)}{numberField('Max size',maxSize,setMaxSize,8,512)}</div>
        </> : <>
          <label className="field">Slice method<select value={method} onChange={e => setMethod(e.target.value)}><option value="auto">Detect transparent gaps</option><option value="grid">Uniform grid</option><option value="single">Single image</option></select></label>
          {method === 'grid' && <div className="form-row">{numberField('Slice columns',sliceCols,setSliceCols,1,128)}{numberField('Slice rows',sliceRows,setSliceRows,1,128)}</div>}
          <label className="work-note"><input type="checkbox" checked={removeBackground} onChange={e => setRemoveBackground(e.target.checked)} /> Remove top-left color</label>
          {removeBackground && numberField('Color tolerance',tolerance,setTolerance,0,255)}
        </>}
        <button className="secondary-btn" disabled={loading} onClick={() => extract()}><RefreshCw size={15} /> Extract frames</button>
        <button className="secondary-btn" onClick={() => { ++run.current; setFile(null); setExtracted(null); setLoading(false); }}><Images size={15} /> Use project frames</button>
      </>}
      <hr /><h2>Packing</h2>
      <div className="form-row">{numberField('Columns',columns,setColumns,1,128)}{numberField('Padding',gap,setGap,0,32)}</div>
    </aside>
  </div>;
}
