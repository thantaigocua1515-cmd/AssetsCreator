import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Pencil, Eraser, PaintBucket, Pipette, SquareDashed, Slash, Square, Circle,
  Hand, Plus, Minus, Maximize, Grid3X3, FlipHorizontal2, Layers, Eye, EyeOff,
  Trash2, Copy, ChevronUp, ChevronDown, ImagePlus, FilePlus2, ChevronRight,
  FolderOpen, Image, Undo2, Redo2, Play, Pause, SkipBack, SkipForward, Ghost,
  SlidersHorizontal, Palette, Crosshair, MousePointer2, Ellipsis, Scan, PanelTop,
} from 'lucide-react';
import {
  blank, DEFAULT_COLOR, EDITOR_MAX_DIMENSION, frameCanvas, MAX_CELLS, newProject, PALETTE,
  projectCells, sendJson, uid,
} from './project';
import { fill, line, paint, shape } from './pixels';
import { IconButton, Modal, Range, Thumb } from './ui';

const tools = [
  ['pencil', Pencil, 'Pencil', 'B'], ['eraser', Eraser, 'Eraser', 'E'],
  ['fill', PaintBucket, 'Fill', 'G'], ['picker', Pipette, 'Eyedropper', 'I'],
  ['select', SquareDashed, 'Select / move', 'M'], ['line', Slash, 'Line', 'L'],
  ['rectangle', Square, 'Rectangle', 'R'], ['ellipse', Circle, 'Ellipse', 'O'],
  ['hand', Hand, 'Pan', 'H'],
];
const shapes = ['line', 'rectangle', 'ellipse'];
const bounded = (value, min, max) => Math.max(min, Math.min(max, value));
const pixelBudgetMessage = 'Project pixel budget reached (8,388,608 cells). Use a smaller canvas or fewer frames/layers.';
function copyEditedRaster(project, frameIndex, layerId) {
  const frames = project.frames.slice();
  const frame = frames[frameIndex];
  frames[frameIndex] = {
    ...frame,
    pixels: { ...frame.pixels, [layerId]: frame.pixels[layerId].slice() },
  };
  return { ...project, frames };
}

export default function PixelStudio({ store, frameIndex, setFrameIndex, notify, active }) {
  const { project, commit, update, history, restore } = store;
  const [layerId, selectLayer] = useState('slime');
  const layer = project.layers.find(layer => layer.id === layerId) || project.layers[0];
  const [tool, setTool] = useState('pencil');
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [swatches, setSwatches] = useState(PALETTE);
  const [size, setSize] = useState(1);
  const [opacity, setOpacity] = useState(100);
  const [grid, setGrid] = useState(true);
  const [mirror, setMirror] = useState(false);
  const [onion, setOnion] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState([0,0]);
  const [cursor, setCursor] = useState(null);
  const [selection, setSelection] = useState(null);
  const [preview, setPreview] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [viewport, setViewport] = useState([600,520]);
  const canvas = useRef(null), stage = useRef(null), gesture = useRef(null), clipboard = useRef(null);
  const importInput = useRef(null);
  const zoomRef = useRef(zoom), panRef = useRef(pan), pxSizeRef = useRef(1);
  const index = Math.min(frameIndex, project.frames.length - 1);
  const pxSize = Math.max(1, Math.floor(Math.min((viewport[0] - 106) / project.width, (viewport[1] - 76) / project.height)));
  const maxZoom = Math.max(4,64 / pxSize);
  const viewportReady = viewport[0] > 106 && viewport[1] > 76;
  zoomRef.current = zoom;
  panRef.current = pan;
  pxSizeRef.current = pxSize;
  const width = Math.round(project.width * pxSize * zoom);
  const height = Math.round(project.height * pxSize * zoom);
  const toolName = tools.find(entry => entry[0] === tool)[2];

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setViewport([entry.contentRect.width, entry.contentRect.height]));
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const target = stage.current;
    const onWheel = event => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const bounds = target.getBoundingClientRect();
        const center = [event.clientX - bounds.left - bounds.width / 2, event.clientY - bounds.top - bounds.height / 2];
        const oldZoom = zoomRef.current;
        const nextZoom = bounded(oldZoom * Math.exp(-event.deltaY * 0.002),0.25,Math.max(4,64 / pxSizeRef.current));
        const ratio = nextZoom / oldZoom;
        const nextPan = [
          center[0] - (center[0] - panRef.current[0]) * ratio,
          center[1] - (center[1] - panRef.current[1]) * ratio,
        ];
        zoomRef.current = nextZoom;
        panRef.current = nextPan;
        setZoom(nextZoom);
        setPan(nextPan);
      } else {
        const nextPan = [
          panRef.current[0] - (event.shiftKey ? event.deltaY : event.deltaX),
          panRef.current[1] - (event.shiftKey ? 0 : event.deltaY),
        ];
        panRef.current = nextPan;
        setPan(nextPan);
      }
    };
    target.addEventListener('wheel',onWheel,{ passive:false });
    return () => target.removeEventListener('wheel',onWheel);
  }, []);

  const zoomBy = factor => {
    const nextZoom = bounded(zoomRef.current * factor,0.25,maxZoom);
    zoomRef.current = nextZoom;
    setZoom(nextZoom);
  };
  const resetView = () => {
    if (!viewportReady) return;
    const fitZoom = Math.min(1,(viewport[0] - 106) / (project.width * pxSize),(viewport[1] - 76) / (project.height * pxSize));
    const nextZoom = bounded(fitZoom,0.25,maxZoom);
    const nextPan = [0,0];
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  };
  useEffect(() => { resetView(); }, [project.width, project.height, viewportReady]);
  useEffect(() => { setZoom(value => bounded(value,0.25,maxZoom)); }, [maxZoom]);

  useLayoutEffect(() => {
    const target = canvas.current;
    target.width = project.width;
    target.height = project.height;
    const ctx = target.getContext('2d');
    if (onion && !playing && index > 0) {
      ctx.globalAlpha = 0.3;
      ctx.drawImage(frameCanvas(project, index - 1), 0, 0);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(frameCanvas(preview ?? project, index), 0, 0);
  }, [project, preview, onion, index, playing]);

  useEffect(() => {
    if (!playing || !active) return;
    const timer = setInterval(() => setFrameIndex(i => (i + 1) % project.frames.length), 1000 / project.fps);
    return () => clearInterval(timer);
  }, [playing, active, project.frames.length, project.fps, setFrameIndex]);

  useEffect(() => { setSelection(null); }, [project.width, project.height, index]);

  const pixels = copy => copy.frames[index].pixels[layer.id];
  const inSelection = (x, y) => !selection || x >= selection.x && x < selection.x + selection.w && y >= selection.y && y < selection.y + selection.h;
  const box = ([x0,y0], [x1,y1]) => ({ x: Math.min(x0,x1), y: Math.min(y0,y1), w: Math.abs(x0-x1) + 1, h: Math.abs(y0-y1) + 1 });
  const readSelection = copy => {
    if (!selection) return null;
    const raster = pixels(copy);
    return { ...selection, colors: Array.from({ length: selection.w * selection.h }, (_, i) => (
      raster[(selection.y + Math.floor(i / selection.w)) * copy.width + selection.x + i % selection.w]
    )) };
  };
  const writeSelection = (copy, source, x, y) => source.colors.forEach((value,i) => {
    const dx = x + i % source.w, dy = y + Math.floor(i / source.w);
    if (dx >= 0 && dx < copy.width && dy >= 0 && dy < copy.height) pixels(copy)[dy * copy.width + dx] = value;
  });
  const clearSelection = (copy, source) => writeSelection(copy, { ...source, colors: source.colors.map(() => null) }, source.x, source.y);
  const getPoint = event => {
    const bounds = canvas.current.getBoundingClientRect();
    return [
      bounded(Math.floor((event.clientX - bounds.x) / bounds.width * project.width), 0, project.width - 1),
      bounded(Math.floor((event.clientY - bounds.y) / bounds.height * project.height), 0, project.height - 1),
    ];
  };
  const stroke = (copy, points, erase) => {
    const value = erase ? null : color + (opacity === 100 ? '' : Math.round(opacity * 2.55).toString(16).padStart(2,'0'));
    const raster = pixels(copy);
    if (!selection) return paint(raster, copy.width, copy.height, points, value, size, mirror);
    const result = raster.slice();
    paint(result, copy.width, copy.height, points, value, size, mirror);
    result.forEach((value, i) => { if (inSelection(i % copy.width, Math.floor(i / copy.width))) raster[i] = value; });
  };
  const startDraw = event => {
    if (event.button !== 0 && event.button !== 1) return;
    if (playing) setPlaying(false);
    const position = getPoint(event);
    if (tool === 'picker') {
      const ctx = frameCanvas(project, index).getContext('2d');
      const [r, g, b, a] = ctx.getImageData(...position, 1, 1).data;
      if (a) setColor('#' + [r,g,b].map(v => v.toString(16).padStart(2, '0')).join(''));
      return;
    }
    if (tool === 'hand' || event.button === 1) {
      gesture.current = { kind: 'pan', screen: [event.clientX, event.clientY], pan };
    } else if (tool === 'select') {
      const source = selection && inSelection(...position) ? readSelection(project) : null;
      gesture.current = { kind: source ? 'move' : 'select', start: position, source };
      if (!source) setSelection(box(position, position));
    } else {
      if (!layer.visible) return notify('Show the selected layer before drawing.');
      const copy = copyEditedRaster(project,index,layer.id);
      gesture.current = { kind: tool, start: position, last: position, copy };
      if (tool === 'fill') {
        const value = color + (opacity === 100 ? '' : Math.round(opacity * 2.55).toString(16).padStart(2, '0'));
        const raster = pixels(copy);
        const result = raster.slice();
        fill(result, copy.width, copy.height, ...position, value);
        if (mirror) fill(result, copy.width, copy.height, copy.width - 1 - position[0], position[1], value);
        result.forEach((value, i) => { if (inSelection(i % copy.width, Math.floor(i / copy.width))) raster[i] = value; });
      } else stroke(copy, [position], tool === 'eraser');
      setPreview(copy);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDraw = event => {
    const point = getPoint(event);
    setCursor(point);
    const active = gesture.current;
    if (!active) return;
    if (active.kind === 'pan') {
      const nextPan = [active.pan[0] + event.clientX - active.screen[0], active.pan[1] + event.clientY - active.screen[1]];
      panRef.current = nextPan;
      setPan(nextPan);
    } else if (active.kind === 'select') {
      setSelection(box(active.start, point));
    } else if (active.kind === 'move') {
      const copy = copyEditedRaster(project,index,layer.id);
      const { source } = active;
      const x = bounded(source.x + point[0] - active.start[0], 0, project.width - source.w);
      const y = bounded(source.y + point[1] - active.start[1], 0, project.height - source.h);
      clearSelection(copy, source);
      writeSelection(copy, source, x, y);
      setSelection({ x, y, w: source.w, h: source.h });
      active.copy = copy;
      setPreview(copy);
    } else if (active.kind !== 'fill') {
      if (shapes.includes(active.kind)) {
        active.copy = copyEditedRaster(project,index,layer.id);
        stroke(active.copy, shape(active.kind, active.start, point), false);
      } else stroke(active.copy, line(...active.last, ...point), active.kind === 'eraser');
      active.last = point;
      setPreview({ ...active.copy });
    }
  };
  const finishDraw = event => {
    if (gesture.current?.copy && event.type !== 'pointercancel') update(gesture.current.copy, project);
    gesture.current = null;
    setPreview(null);
  };
  const changeFrame = i => {
    setFrameIndex((i + project.frames.length) % project.frames.length);
    setSelection(null);
  };
  const addFrame = (duplicate = false) => {
    if (project.frames.length >= 128) return notify('A project can hold up to 128 frames.');
    if (projectCells(project) + project.width * project.height * project.layers.length > MAX_CELLS) return notify(pixelBudgetMessage);
    const committed = commit(copy => copy.frames.splice(index + 1, 0, {
      id: uid(), pixels: duplicate ? structuredClone(copy.frames[index].pixels) :
        Object.fromEntries(copy.layers.map(layer => [layer.id, blank(copy.width, copy.height)])),
    }));
    if (committed) setFrameIndex(index + 1);
  };
  const removeFrame = () => {
    if (project.frames.length < 2) return;
    commit(copy => copy.frames.splice(index, 1));
    setFrameIndex(Math.max(0, index - 1));
  };
  const addLayer = () => {
    if (project.layers.length >= 24) return notify('A project can hold up to 24 layers.');
    if (projectCells(project) + project.width * project.height * project.frames.length > MAX_CELLS) return notify(pixelBudgetMessage);
    const id = uid();
    const committed = commit(copy => {
      copy.layers.unshift({ id, name: `Layer ${copy.layers.length + 1}`, opacity: 1, visible: true });
      copy.frames.forEach(frame => { frame.pixels[id] = blank(copy.width, copy.height); });
    });
    if (committed) selectLayer(id);
  };
  const removeLayer = () => {
    if (project.layers.length < 2) return;
    commit(copy => {
      copy.layers = copy.layers.filter(item => item.id !== layer.id);
      copy.frames.forEach(frame => { delete frame.pixels[layer.id]; });
    });
  };
  const moveLayer = delta => {
    const at = project.layers.indexOf(layer);
    if (!project.layers[at + delta]) return;
    commit(copy => {
      const [moved] = copy.layers.splice(at, 1);
      copy.layers.splice(at + delta, 0, moved);
    });
  };

  useEffect(() => {
    if (!active) return;
    function keydown(event) {
      if (event.target.closest('input, textarea, select, dialog, [contenteditable]') || dialog) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (key === 'z' || key === 'y') { event.preventDefault(); restore(event.shiftKey || key === 'y' ? 'redo' : 'undo'); }
        if (key === 'c' && selection) { event.preventDefault(); clipboard.current = readSelection(project); notify('Selection copied.'); }
        if (key === 'v' && clipboard.current) {
          event.preventDefault();
          const source = clipboard.current;
          commit(copy => writeSelection(copy, source, selection?.x ?? source.x, selection?.y ?? source.y));
        }
        return;
      }
      if (key === '+' || key === '=') { event.preventDefault(); zoomBy(1.25); }
      if (key === '-') { event.preventDefault(); zoomBy(1 / 1.25); }
      if (key === '0') { event.preventDefault(); resetView(); }
      if (key === 'escape') setSelection(null);
      if (key === 'delete' && selection) commit(copy => clearSelection(copy, readSelection(copy)));
      if (key === ' ' && !event.target.closest('button')) { event.preventDefault(); setPlaying(value => !value); }
      if (key === 'arrowleft') changeFrame(index - 1);
      if (key === 'arrowright') changeFrame(index + 1);
      const match = tools.find(entry => entry[3].toLowerCase() === key);
      if (match) setTool(match[0]);
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  async function importAsset(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      let imported;
      if (file.name.endsWith('.json')) {
        imported = JSON.parse(await file.text());
        const response = await sendJson('/api/validate','POST',imported);
        if (!response.ok) throw new Error('Select a valid AssetStudio project JSON.');
      } else {
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(1, EDITOR_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
        const image = document.createElement('canvas');
        image.width = width; image.height = height;
        const ctx = image.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
        const { data } = ctx.getImageData(0, 0, width, height);
        imported = newProject(file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'Imported image', width, height);
        imported.frames[0].pixels.base = Array.from({ length: width * height }, (_, i) =>
          data[i * 4 + 3] ? '#' + Array.from(data.subarray(i*4, i*4+4)).map(v => v.toString(16).padStart(2,'0')).join('') : null);
        if (scale !== 1) notify(`Image resized to ${width} × ${height} for Pixel Studio.`);
      }
      update(imported, project);
      setFrameIndex(0); resetView(); setSelection(null);
    } catch (error) { notify(error.message); }
  }

  const ruler = (length, axis) => {
    const step = [8,16,32,64,128,256,512].find(value => value * width / project.width >= 32) || 512;
    return Array.from({ length: Math.ceil(length / step) }, (_, i) =>
      <span key={i} style={{ [axis]: `${i * step / length * 100}%` }}>{i * step}</span>);
  };

  return <>
    <div className="pixel-layout">
      <aside className="tool-rail" aria-label="Drawing tools">
        {tools.map(([key, Icon, label, shortcut], i) => <div key={key} className={i === 4 || i === 8 ? 'tool-separated' : ''}>
          <IconButton icon={Icon} label={`${label} (${shortcut})`} active={tool === key} size={19} onClick={() => setTool(key)} />
        </div>)}
        <div className="tool-color">
          <div className="color-back"></div>
          <input type="color" aria-label="Foreground color" value={color} onChange={e => setColor(e.target.value)} />
        </div>
      </aside>
      <aside className="left-panel">
        <div className="panel-title"><span><Layers size={14} /> Layers</span><IconButton icon={Plus} label="Add layer" onClick={addLayer} /></div>
        <div className="layer-list">
          {project.layers.map(item => <div className={`layer ${item.id === layer.id ? 'selected' : ''}`} key={item.id}>
            <IconButton icon={item.visible ? Eye : EyeOff} label={`${item.visible ? 'Hide' : 'Show'} ${item.name}`} size={15} onClick={() => commit(copy => { const layer = copy.layers.find(layer => layer.id === item.id); layer.visible = !layer.visible; })} />
            <button className="layer-name" onClick={() => selectLayer(item.id)} onDoubleClick={() => setDialog({ type: 'layer', value: item.name, id: item.id, opacity: item.opacity })}>
              <span className="layer-thumb checker"><Thumb project={{ ...project, layers: [{ ...item, visible: true }] }} index={index} /></span>
              <span>{item.name}</span>
            </button>
          </div>)}
        </div>
        <div className="layer-actions">
          <IconButton icon={ChevronUp} label="Move layer up" onClick={() => moveLayer(-1)} />
          <IconButton icon={ChevronDown} label="Move layer down" onClick={() => moveLayer(1)} />
          <IconButton icon={Ellipsis} label="Layer properties" onClick={() => setDialog({ type: 'layer', value: layer.name, id: layer.id, opacity: layer.opacity })} />
          <IconButton className="push" icon={Trash2} label="Delete layer" onClick={removeLayer} disabled={project.layers.length === 1} />
        </div>
        <div className="panel-title assets-title"><span><FolderOpen size={15} /> Project</span><IconButton icon={FilePlus2} label="New sprite" onClick={() => setDialog({ type: 'new', value: 'Untitled', width: 32, height: 32 })} /></div>
        <button className="project-row" onClick={() => setDialog({ type: 'rename', value: project.name })}><ChevronRight size={13} /><Image size={15} /><span>{project.name}</span></button>
        <button className="import-link" onClick={() => importInput.current.click()}><ImagePlus size={15}/> Import asset</button>
        <input hidden type="file" ref={importInput} accept="image/*,.json" onChange={importAsset} />
      </aside>
      <div className="center-panel">
        <div className="canvas-toolbar">
          <div className="file-label"><Image size={16} /><strong>{project.name}</strong><span className="dimension">{project.width} × {project.height}</span></div>
          <div className="canvas-actions">
            <IconButton icon={Undo2} label="Undo (Ctrl+Z)" onClick={() => restore('undo')} disabled={!history.undo.length} />
            <IconButton icon={Redo2} label="Redo (Ctrl+Shift+Z)" onClick={() => restore('redo')} disabled={!history.redo.length} />
            <i />
            <IconButton icon={Grid3X3} label="Pixel grid" active={grid} onClick={() => setGrid(value => !value)} />
            <IconButton icon={FlipHorizontal2} label="Horizontal symmetry" active={mirror} onClick={() => setMirror(value => !value)} />
            <i />
            <IconButton icon={Minus} label="Zoom out" onClick={() => zoomBy(1 / 1.25)} />
            <span className="zoom-value">{Math.round(zoom * 100)}%</span>
            <IconButton icon={Plus} label="Zoom in" onClick={() => zoomBy(1.25)} />
            <IconButton icon={Maximize} label="Fit canvas" onClick={resetView} />
          </div>
        </div>
        <div className="stage" ref={stage}>
          <div className="artboard" style={{ width, height, transform: `translate(calc(-50% + ${pan[0]}px), calc(-50% + ${pan[1]}px))` }}>
            <div className="ruler ruler-x">{ruler(project.width, 'left')}</div>
            <div className="ruler ruler-y">{ruler(project.height, 'top')}</div>
            <div className="origin-marker" />
            <canvas ref={canvas} className={`pixel-canvas tool-${tool}`} aria-label="Pixel drawing canvas" onPointerDown={startDraw} onPointerMove={moveDraw} onPointerUp={finishDraw} onPointerCancel={finishDraw} onPointerLeave={() => setCursor(null)} />
            {grid && width / project.width >= 4 && <div className="pixel-grid" style={{ backgroundSize: `${width / project.width}px ${height / project.height}px` }} />}
            {mirror && <div className="symmetry-guide" />}
            {selection && <div className="selection-box" style={{ left: `${selection.x / project.width * 100}%`, top: `${selection.y / project.height * 100}%`, width: `${selection.w / project.width * 100}%`, height: `${selection.h / project.height * 100}%` }} />}
          </div>
          <span className="stage-tool"><MousePointer2 size={12} /> {toolName}{cursor ? `  ·  ${cursor[0]}, ${cursor[1]}` : ''}</span>
          <button className="stage-fit icon-btn" title="Fit canvas" aria-label="Center canvas" onClick={resetView}><Scan size={16} /></button>
        </div>
        <section className="timeline" aria-label="Animation timeline">
          <div className="timeline-tools">
            <div className="panel-title"><span><PanelTop size={15} /> Timeline</span></div>
            <div className="play-controls">
              <IconButton icon={SkipBack} label="Previous frame" onClick={() => changeFrame(index - 1)} />
              <IconButton icon={playing ? Pause : Play} label={playing ? 'Pause animation' : 'Play animation'} className="play-btn" onClick={() => setPlaying(value => !value)} />
              <IconButton icon={SkipForward} label="Next frame" onClick={() => changeFrame(index + 1)} />
            </div>
            <div className="timeline-right">
              <IconButton icon={Ghost} label="Onion skin" active={onion} onClick={() => setOnion(value => !value)} />
              <IconButton icon={Copy} label="Duplicate frame" onClick={() => addFrame(true)} />
              <IconButton icon={Trash2} label="Delete frame" disabled={project.frames.length < 2} onClick={removeFrame} />
              <label className="fps"><select aria-label="Animation FPS" value={project.fps} onChange={e => commit(copy => { copy.fps = Number(e.target.value); })}>
                {[...new Set([4,6,8,12,16,24,30,project.fps])].sort((a,b) => a-b).map(fps => <option key={fps} value={fps}>{fps} FPS</option>)}
              </select></label>
            </div>
          </div>
          <div className="frames">
            {project.frames.map((frame, i) => <button key={frame.id} className={`frame ${i === index ? 'selected' : ''}`} onClick={() => changeFrame(i)} aria-label={`Frame ${i+1}`}>
              <span className="frame-art checker"><Thumb project={project} index={i} /></span>
              <span className="frame-label">{String(i+1).padStart(2,'0')} <span>{Math.round(1000 / project.fps)} ms</span></span>
            </button>)}
            <button className="new-frame" title="Add frame" aria-label="Add frame" onClick={() => addFrame()}><Plus size={20} /></button>
          </div>
        </section>
      </div>
      <aside className="right-panel">
        <div className="inspector-section">
          <div className="panel-title"><span><Palette size={15} /> Palette</span><IconButton icon={Plus} label="Add current color to palette" onClick={() => {
            if (swatches.includes(color)) return notify('This color is already in the palette.');
            setSwatches(v => [...v, color]);
          }} /></div>
          <div className="palette">
            <div className="swatches">{swatches.map(value => <button key={value} className={`swatch ${value === color ? 'selected' : ''}`} style={{ '--swatch': value }} aria-label={`Select color ${value}`} onClick={() => setColor(value)} />)}</div>
            <div className="current-color"><input aria-label="Custom color" type="color" value={color} onChange={e => setColor(e.target.value)} /><span>{color.toUpperCase()}</span><IconButton icon={Pipette} label="Pick color" onClick={() => setTool('picker')} /></div>
          </div>
        </div>
        <div className="inspector-section">
          <div className="panel-title"><span><SlidersHorizontal size={15} /> Brush settings</span></div>
          <div className="brush-settings">
            <Range label="Size" min={1} max={16} value={size} format={v => `${v} px`} onChange={setSize} />
            <Range label="Opacity" min={1} max={100} value={opacity} format={v => `${v}%`} onChange={setOpacity} />
          </div>
        </div>
        <div className="inspector-section preview-section">
          <div className="panel-title"><span><Crosshair size={15} /> Preview</span><span className="preview-scale">2×</span></div>
          <div className="sprite-preview checker"><Thumb project={project} index={index} /></div>
        </div>
      </aside>
    </div>
    {dialog && <Modal title={dialog.type === 'new' ? 'New sprite' : dialog.type === 'layer' ? 'Layer properties' : 'Rename project'} onClose={() => setDialog(null)}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        const name = dialog.value.trim();
        if (!name) return;
        if (dialog.type === 'new') {
          update(newProject(name, dialog.width, dialog.height), project);
          setFrameIndex(0); resetView(); setSelection(null);
        } else if (dialog.type === 'rename') commit(copy => { copy.name = name; });
        else commit(copy => {
          const item = copy.layers.find(layer => layer.id === dialog.id);
          item.name = name;
          if (dialog.opacity !== undefined) item.opacity = dialog.opacity;
        });
        setDialog(null);
      }}>
        <label>Name<input autoFocus required maxLength={70} value={dialog.value} onChange={e => setDialog(d => ({ ...d, value: e.target.value }))} /></label>
        {dialog.type === 'new' && <div className="form-row">{['width','height'].map(key => <label key={key}>{key}<input required type="number" min="1" max={EDITOR_MAX_DIMENSION} value={dialog[key]} onChange={e => setDialog(d => ({ ...d, [key]: Number(e.target.value) }))} /></label>)}</div>}
        {dialog.opacity !== undefined && <Range label="Layer opacity" min={0} max={100} value={Math.round(dialog.opacity*100)} format={v => `${v}%`} onChange={v => setDialog(d => ({ ...d, opacity:v/100 }))} />}
        <button className="primary-btn" type="submit">{dialog.type === 'new' ? 'Create sprite' : 'Save changes'}</button>
      </form>
    </Modal>}
  </>;
}
