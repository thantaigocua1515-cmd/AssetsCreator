import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bone, WandSparkles, MousePointer2, Plus, Trash2, Play, Pause, Download, RotateCcw } from 'lucide-react';
import { autoRig, posedBones, segmentDistance, skinPoint } from './rig';
import { download, downloadCanvas, frameCanvas, makeAtlas, uid } from './project';
import { IconButton, Range } from './ui';

function interpolated(keys, tick) {
  if (!keys.length) return {};
  const frame = tick % keys.length, index = Math.floor(frame), t = frame - index;
  const first = keys[index], second = keys[(index + 1) % keys.length];
  return Object.fromEntries([...new Set([...Object.keys(first), ...Object.keys(second)])].map(id => [
    id, (first[id] ?? 0) * (1-t) + (second[id] ?? 0) * t,
  ]));
}

function renderPose(image, bones, posed, canvas = document.createElement('canvas')) {
  const { width, height, data } = image;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  const output = ctx.createImageData(width, height);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const xy = skinPoint(i/4 % width + 0.5, Math.floor(i/4/width) + 0.5, bones, posed);
    const x = Math.floor(xy[0]), y = Math.floor(xy[1]);
    if (x >= 0 && x < width && y >= 0 && y < height) output.data.set(data.subarray(i, i + 4), (y * width + x) * 4);
  }
  ctx.putImageData(output, 0, 0);
  return canvas;
}

export default function Rigging({ project, index, onExport, notify }) {
  const [saved] = useState(() => {
    try { return JSON.parse(localStorage.getItem('assetstudio:rig:' + project.name)) || {}; }
    catch { return {}; }
  });
  const [bones, setBones] = useState(saved.bones || []);
  const [keys, setKeys] = useState(saved.keys || []);
  const [angles, setAngles] = useState(saved.angles || {});
  const [selected, select] = useState(null);
  const [tool, setTool] = useState('select');
  const [preset, setPreset] = useState('body');
  const [tick, setTick] = useState(null);
  const [pending, setPending] = useState(null);
  const canvas = useRef(null), drag = useRef(null);
  const { width, height } = project;
  const raster = useMemo(() => frameCanvas(project, Math.min(index, project.frames.length-1)).getContext('2d').getImageData(0, 0, width,height), [project,index,width,height]);
  const poses = tick === null ? tool === 'pose' ? angles : {} : interpolated(keys, tick);
  const posed = posedBones(bones, poses);
  const selectedBone = bones.find(bone => bone.id === selected);
  const canParent = bone => {
    for (let current = bone; current; current = bones.find(item => item.id === current.parent)) {
      if (current.id === selected) return false;
    }
    return true;
  };
  const setup = () => {
    const next = autoRig(width, height, (x,y) => raster.data[(y*width+x)*4+3] > 20, preset);
    setBones(next); select(next[0].id); setAngles({}); setKeys([]); setTick(null); setPending(null); setTool('select');
  };
  const exportRig = () => {
    if (!bones.length) return notify('Add a bone before exporting.');
    download({ version: 1, width, height, bones, pose: angles, keyframes: keys, fps: 8 }, project.name + '_rig.json');
    notify('Rig JSON exported.');
  };
  useEffect(() => { onExport(exportRig); });
  useEffect(() => {
    try { localStorage.setItem('assetstudio:rig:' + project.name, JSON.stringify({ bones, keys, angles })); }
    catch { /* Export remains available if storage is full. */ }
  }, [project.name, bones, keys, angles]);
  useLayoutEffect(() => { renderPose(raster, bones, posed, canvas.current); });
  useEffect(() => {
    if (tick === null) return;
    const timer = setInterval(() => setTick(t => (t + 0.25) % keys.length), 31.25);
    return () => clearInterval(timer);
  }, [tick === null, keys.length]);
  const getPoint = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [Math.max(0, Math.min(width, (event.clientX - rect.left) * width / rect.width)), Math.max(0, Math.min(height, (event.clientY - rect.top) * height / rect.height))];
  };
  const handleDown = event => {
    if (event.button !== 0) return;
    setTick(null);
    const point = getPoint(event);
    if (tool === 'add') {
      if (bones.length >= 64) return notify('A 2D rig can hold up to 64 bones.');
      if (!pending) { setPending(point); return; }
      if (Math.hypot(point[0] - pending[0], point[1] - pending[1]) < 0.3) return;
      const id = uid();
      setBones([...bones, { id, name: `Bone ${bones.length + 1}`, parent: selectedBone?.id || null, start: pending, end: point }]);
      select(id);
      setPending(null);
      return;
    }
    const hit = [...posed].reverse().map(bone => ({ bone, distance: segmentDistance(...point,bone) }))
      .sort((a,b) => a.distance - b.distance)[0];
    if (!hit || hit.distance > Math.max(width,height)/16) return;
    select(hit.bone.id);
    const { bone } = hit;
    const dist = endpoint => Math.hypot(point[0] - bone[endpoint][0], point[1] - bone[endpoint][1]);
    const joint = dist('start') < dist('end') ? 'start' : 'end';
    drag.current = {
      bone: bone.id, joint, start: bone.start, rotation: angles[bone.id] || 0,
      bearing: Math.atan2(point[1]-bone.start[1],point[0]-bone.start[0])*180/Math.PI,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handleMove = event => {
    if (!drag.current) return;
    const { bone, joint, start, bearing, rotation } = drag.current;
    const point = getPoint(event);
    if (tool === 'pose') {
      const angle = Math.atan2(point[1]-start[1], point[0]-start[0])*180/Math.PI - bearing + rotation;
      setAngles(value => ({ ...value, [bone]: ((angle + 720 + 180) % 360) - 180 }));
    } else setBones(list => list.map(item => item.id === bone ? { ...item, [joint]: point } : item));
  };
  const remove = () => {
    if (!selectedBone) return;
    setBones(bones.filter(bone => bone.id !== selected).map(bone => bone.parent === selected ? { ...bone, parent: selectedBone.parent } : bone));
    select(null);
  };
  const bake = async () => {
    try {
      const frames = keys.length ? keys : [angles];
      const images = frames.map(angles => ({ width, height, duration: 125, canvas: renderPose(raster, bones, posedBones(bones,angles)) }));
      const { canvas } = makeAtlas(images, Math.min(images.length,8), 0);
      await downloadCanvas(canvas, project.name + '_poses.png');
      notify('Pose sheet exported.');
    } catch (error) { notify(error.message); }
  };
  return <div className="studio-workspace">
    <section className="studio-center">
      <div className="studio-toolbar"><h1><Bone size={17} /> 2D Rigging</h1>
        <div className="studio-buttons">
          <button className="secondary-btn" onClick={setup}><WandSparkles size={15} /> Auto rig</button>
          <IconButton icon={MousePointer2} label="Edit joints" active={tool === 'select'} onClick={() => { setTool('select'); setPending(null); setTick(null); }} />
          <IconButton icon={Plus} label="Draw bone" active={tool === 'add'} onClick={() => { setTool('add'); setTick(null); }} />
          <IconButton icon={RotateCcw} label="Pose bones" active={tool === 'pose'} onClick={() => { setTool('pose'); setPending(null); }} />
        </div>
      </div>
      <div className="media-stage">
        <div className="rig-board checker" style={{ aspectRatio: width / height }} onPointerDown={handleDown} onPointerMove={handleMove} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
          <canvas ref={canvas} aria-label="Rigging sprite preview" />
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-label="Skeleton">
            {posed.map(bone => <g key={bone.id} stroke={bone.id === selected ? '#ffab47' : '#7bd6fd'} strokeWidth={Math.max(width,height)/185}>
              <line x1={bone.start[0]} y1={bone.start[1]} x2={bone.end[0]} y2={bone.end[1]} />
              <circle cx={bone.start[0]} cy={bone.start[1]} r={Math.max(width,height)/70} fill="#181519" />
              <circle cx={bone.end[0]} cy={bone.end[1]} r={Math.max(width,height)/82} fill="#181519" />
            </g>)}
            {pending && <circle cx={pending[0]} cy={pending[1]} r={Math.max(width,height)/67} fill="#ffab47" />}
          </svg>
        </div>
        <p className="rig-help">{tool === 'add' ? pending ? 'Click to place the end joint.' : 'Click to place the start joint. The selected bone becomes its parent.' :
          tool === 'pose' ? 'Drag a bone or adjust its rotation.' : bones.length ? 'Select a bone and drag either joint.' : 'Draw bones manually or fit a preset to the sprite.'}</p>
      </div>
    </section>
    <aside className="studio-sidebar">
      <h2>Skeleton</h2>
      <label className="field">Auto rig preset<select value={preset} onChange={e => setPreset(e.target.value)}><option value="body">Body + sides</option><option value="humanoid">Humanoid</option></select></label>
      <div className="node-list">{bones.map(bone => <button className={selected === bone.id ? 'active' : ''} key={bone.id} onClick={() => select(bone.id)}>{bone.name}<Bone size={14} /></button>)}</div>
      {selectedBone && <>
        <label className="field">Bone name<input value={selectedBone.name} onChange={e => setBones(list => list.map(item => item.id === selected ? { ...item, name: e.target.value } : item))} /></label>
        <label className="field">Parent bone<select value={selectedBone.parent ?? ''} onChange={e => {
          const parent = e.target.value || null;
          setBones(list => list.map(item => item.id === selected ? { ...item, parent } : item));
        }}><option value="">None</option>{bones.filter(canParent).map(bone => <option value={bone.id} key={bone.id}>{bone.name}</option>)}</select></label>
        <Range label="Rotation" value={Math.round(angles[selected] || 0)} min={-180} max={180} format={n => `${n}°`} onChange={n => { setTool('pose'); setTick(null); setAngles(value => ({ ...value, [selected]: n })); }} />
        <button className="secondary-btn" onClick={remove}><Trash2 size={15} /> Delete bone</button>
      </>}
      <hr /><h2>Pose keyframes</h2>
      <div className="studio-buttons">
        <button className="secondary-btn" disabled={!bones.length || keys.length >= 64} onClick={() => { setKeys(list => [...list, { ...angles }]); setTick(null); }}><Plus size={14} /> Add pose</button>
        <IconButton icon={tick === null ? Play : Pause} label={tick === null ? 'Play poses' : 'Pause poses'} disabled={keys.length < 2} onClick={() => setTick(t => t === null ? 0 : null)} />
      </div>
      <div className="node-list">{keys.map((pose,i) => <div className="studio-buttons" key={i}><button className="push" onClick={() => { setAngles(pose); setTick(null); setTool('pose'); }}>Pose {i+1}</button>
        <IconButton icon={Trash2} label={`Remove pose ${i+1}`} onClick={() => { setTick(null); setKeys(list => list.filter((_,index) => index !== i)); }} /></div>)}</div>
      <button className="secondary-btn" onClick={bake}><Download size={15} /> Bake pose sheet</button>
      <button className="primary-btn" disabled={!bones.length} onClick={exportRig}><Download size={15} /> Export rig JSON</button>
    </aside>
  </div>;
}
