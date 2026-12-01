import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download, Pause, Play, Search, Sparkles, Upload, WandSparkles,
} from 'lucide-react';
import { effectProject } from './vfx';
import { presetInfo, presetSpec } from './vfx/presets';
import { renderEffect } from './vfx/render';
import { themeNames, themeRamp } from './vfx/themes';
import { MAX_CELLS } from './project';

const PRESETS = presetInfo();
const CATEGORIES = ['impact', 'melee', 'elemental', 'magic', 'misc'];
const initialSpec = presetSpec('explosion');
const initialControls = {
  width:initialSpec.width,height:initialSpec.height,frames:initialSpec.frames,fps:initialSpec.fps,
  intensity:1,direction:0,theme:initialSpec.theme,seed:initialSpec.seed,loop:initialSpec.loop,
  dither:initialSpec.dither,outline:initialSpec.outline,
};
const controlLimits = {
  width:[8,512],height:[8,512],frames:[1,120],fps:[1,60],intensity:[0.25,2],direction:[-180,180],
};
const clampNumber = (value,min,max) => Math.max(min,Math.min(max,Number(value)||min));
const label = value => value.replaceAll('-', ' ').replace(/\b\w/g,letter => letter.toUpperCase());

function colorBytes(value) {
  const hex=String(value||'').replace('#','');
  const full=hex.length===6?`${hex}ff`:hex;
  if(!/^[0-9a-f]{8}$/i.test(full)) return [0,0,0,0];
  return [0,2,4,6].map(offset=>parseInt(full.slice(offset,offset+2),16));
}

function compositeFrame(context,rendered,frame,x=0,y=0) {
  for(const layer of [...rendered.layers].reverse()) {
    const pixels=frame.pixels[layer.id];
    if(!layer.visible||!pixels) continue;
    const canvas=document.createElement('canvas');
    canvas.width=rendered.width;
    canvas.height=rendered.height;
    const layerContext=canvas.getContext('2d');
    const image=layerContext.createImageData(rendered.width,rendered.height);
    pixels.forEach((color,index)=>{
      if(!color) return;
      image.data.set(colorBytes(color),index*4);
    });
    layerContext.putImageData(image,0,0);
    context.save();
    context.globalCompositeOperation=layer.blend==='add'?'lighter':'source-over';
    context.globalAlpha=layer.opacity??1;
    context.drawImage(canvas,x,y);
    context.restore();
  }
}

function downloadSheet(rendered,name) {
  const canvas=document.createElement('canvas');
  canvas.width=rendered.width*rendered.frames.length;
  canvas.height=rendered.height;
  const context=canvas.getContext('2d');
  rendered.frames.forEach((frame,index)=>compositeFrame(context,rendered,frame,index*rendered.width));
  canvas.toBlob(blob=>{
    if(!blob) return;
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;
    link.download=`${name}-sheet.png`;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
  });
}

function updateCustomIntensity(spec,previous,next) {
  const ratio=next/Math.max(0.01,previous),sizeRatio=Math.sqrt(ratio);
  return {
    ...spec,
    layers:spec.layers.map(layer=>({
      ...layer,
      fields:(layer.fields||[]).map(field=>({
        ...field,
        radius:field.radius===undefined?undefined:field.radius*sizeRatio,
        thickness:field.thickness===undefined?undefined:field.thickness*sizeRatio,
        width:field.width===undefined?undefined:field.width*sizeRatio,
      })),
      emitters:(layer.emitters||[]).map(emitter=>({
        ...emitter,
        speed:(emitter.speed||[1,1]).map(value=>value*ratio),
        size:(emitter.size||[2,2]).map(value=>value*sizeRatio),
      })),
    })),
  };
}

function updateCustomDirection(spec,delta,direction) {
  return {
    ...spec,direction,
    layers:spec.layers.map(layer=>({
      ...layer,
      fields:(layer.fields||[]).map(field=>Number.isFinite(field.angle)?{...field,angle:field.angle+delta}:field),
      emitters:(layer.emitters||[]).map(emitter=>Number.isFinite(emitter.direction)?{...emitter,direction:emitter.direction+delta}:emitter),
    })),
  };
}

export default function VfxStudio({ onEdit, onExport }) {
  const [preset,setPreset]=useState('explosion');
  const [spec,setSpec]=useState(initialSpec);
  const [controls,setControls]=useState(initialControls);
  const [custom,setCustom]=useState(false);
  const [search,setSearch]=useState('');
  const [jsonText,setJsonText]=useState(JSON.stringify(initialSpec,null,2));
  const [jsonError,setJsonError]=useState('');
  const [renderError,setRenderError]=useState('');
  const [rendered,setRendered]=useState(null);
  const [frameIndex,setFrameIndex]=useState(0);
  const [playing,setPlaying]=useState(true);
  const [background,setBackground]=useState('dark');
  const [zoom,setZoom]=useState('fit');
  const [stageSize,setStageSize]=useState([0,0]);
  const stage=useRef(null);
  const canvas=useRef(null);

  const filtered=useMemo(()=>{
    const query=search.trim().toLowerCase();
    return CATEGORIES.map(category=>({
      category,
      presets:PRESETS.filter(item=>item.category===category&&(!query||
        item.name.includes(query)||item.description.toLowerCase().includes(query))),
    })).filter(group=>group.presets.length);
  },[search]);
  const selected=PRESETS.find(item=>item.name===preset);
  const frame=rendered?.frames[frameIndex];
  const fitScale=stageSize[0]&&stageSize[1]
    ?Math.min((stageSize[0]-48)/Math.max(1,spec.width),(stageSize[1]-48)/Math.max(1,spec.height)):1;
  const previewScale=zoom==='fit'?Math.max(0.25,fitScale):Number(zoom);
  const projectCells=spec.width*spec.height*spec.layers.length*spec.frames;
  const overBudget=projectCells>MAX_CELLS;

  useEffect(()=>{
    const element=stage.current;
    if(!element) return undefined;
    const observer=new ResizeObserver(entries=>{
      const box=entries[0]?.contentRect;
      if(box) setStageSize([box.width,box.height]);
    });
    observer.observe(element);
    return ()=>observer.disconnect();
  },[]);

  useEffect(()=>{
    const timer=setTimeout(()=>{
      try {
        setRendered(renderEffect(spec));
        setFrameIndex(0);
        setRenderError('');
      } catch(error) {
        setRenderError(error.message);
      }
    },150);
    return ()=>clearTimeout(timer);
  },[spec]);

  useEffect(()=>{
    setJsonText(JSON.stringify(spec,null,2));
  },[spec]);

  useEffect(()=>{
    if(!frame||!canvas.current) return;
    const target=canvas.current;
    target.width=rendered.width;
    target.height=rendered.height;
    const context=target.getContext('2d');
    if(background==='checker') {
      context.fillStyle='#e2e2e5';
      context.fillRect(0,0,target.width,target.height);
      context.fillStyle='#b9b9bf';
      for(let y=0;y<target.height;y+=8) for(let x=(Math.floor(y/8)%2)*8;x<target.width;x+=16)
        context.fillRect(x,y,8,8);
    } else {
      context.fillStyle=background==='light'?'#f1f1f3':'#101114';
      context.fillRect(0,0,target.width,target.height);
    }
    compositeFrame(context,rendered,frame);
  },[background,frame,rendered]);

  useEffect(()=>{
    if(typeof onExport==='function') onExport(()=>rendered&&downloadSheet(rendered,preset));
  },[onExport,preset,rendered]);

  useEffect(()=>{
    if(!playing||!rendered?.frames.length) return undefined;
    const duration=rendered.frames[frameIndex]?.duration||100;
    const timer=setTimeout(()=>{
      if(frameIndex+1<rendered.frames.length) setFrameIndex(index=>index+1);
      else if(spec.loop) setFrameIndex(0);
      else setPlaying(false);
    },duration);
    return ()=>clearTimeout(timer);
  },[frameIndex,playing,rendered,spec.loop]);

  function selectPreset(name) {
    const base=presetSpec(name,{
      theme:controls.theme,seed:controls.seed,direction:controls.direction,
    });
    const nextControls={...controls,width:base.width,height:base.height,frames:base.frames,fps:base.fps,
      loop:base.loop,dither:base.dither,outline:base.outline};
    setPreset(name);
    setCustom(false);
    setControls(nextControls);
    setSpec(presetSpec(name,nextControls));
    setJsonError('');
    setFrameIndex(0);
    setPlaying(true);
  }

  function changeControl(key,value) {
    const limits=controlLimits[key];
    let nextValue=limits?clampNumber(value,...limits):value;
    if(key==='seed') nextValue=Math.floor(clampNumber(value,0,2_147_483_647));
    else if(limits&&key!=='intensity'&&key!=='direction') nextValue=Math.round(nextValue);
    const nextControls={...controls,[key]:nextValue};
    setControls(nextControls);
    if(custom) {
      setSpec(previous=>{
        if(key==='intensity') return updateCustomIntensity(previous,controls.intensity,nextValue);
        if(key==='direction') return updateCustomDirection(previous,nextValue-controls.direction,nextValue);
        if(key==='theme') return {...previous,theme:nextValue,palette:undefined};
        return {...previous,[key]:nextValue};
      });
    } else {
      setSpec(presetSpec(preset,nextControls));
    }
  }

  function randomizeSeed() {
    const seed=Math.floor(Math.random()*2_147_483_647);
    changeControl('seed',seed);
  }

  function applySpec() {
    try {
      const next=JSON.parse(jsonText);
      renderEffect(next);
      setSpec(next);
      setPreset('custom');
      setCustom(true);
      setControls(previous=>({...previous,width:next.width,height:next.height,frames:next.frames,fps:next.fps,
        theme:next.theme||previous.theme,seed:next.seed??previous.seed,loop:next.loop??false,
        dither:next.dither||'bayer4',outline:next.outline??null}));
      setJsonError('');
    } catch(error) {
      setJsonError(error.message);
    }
  }

  function openInPixelStudio() {
    if(overBudget) {
      setRenderError('This effect exceeds the 8,388,608-cell project budget.');
      return;
    }
    try {
      const next=effectProject(spec,preset==='custom'?'VFX custom':`VFX ${preset}`);
      if(onEdit(next)===false) setRenderError('This effect exceeds the 8,388,608-cell project budget.');
      else setRenderError('');
    } catch(error) {
      setRenderError(error.message);
    }
  }

  return <div className="studio-workspace vfx-workspace">
    <aside className="vfx-presets">
      <div className="vfx-preset-heading"><h2>Effect presets</h2><span>{PRESETS.length}</span></div>
      <label className="vfx-search"><Search size={14} /><input aria-label="Search presets" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Search effects" /></label>
      <div className="vfx-preset-list">
        {filtered.map(group=><section className="vfx-preset-group" key={group.category}>
          <h3>{group.category}</h3>
          {group.presets.map(item=><button key={item.name} aria-label={item.name} data-preset={item.name} className={`vfx-preset ${preset===item.name?'selected':''}`}
            onClick={()=>selectPreset(item.name)} title={item.description}>
            <span>{label(item.name)}</span><small>{item.width}×{item.height} · {item.frames}f</small>
          </button>)}
        </section>)}
        {!filtered.length&&<p className="vfx-empty">No matching effects.</p>}
      </div>
    </aside>

    <main className="studio-center vfx-center">
      <div className="studio-toolbar vfx-toolbar">
        <div className="vfx-heading"><h1><Sparkles size={16} /> VFX Studio</h1><span>{selected?.description||'Custom EffectSpec'}</span></div>
        <div className="studio-buttons">
          <label className="vfx-select-label">Background<select aria-label="Preview background" value={background} onChange={event=>setBackground(event.target.value)}>
            <option value="dark">Dark</option><option value="light">Light</option><option value="checker">Checker</option>
          </select></label>
          <label className="vfx-select-label">Zoom<select aria-label="Preview zoom" value={zoom} onChange={event=>setZoom(event.target.value)}>
            <option value="fit">Fit</option><option value="2">2×</option><option value="4">4×</option><option value="8">8×</option>
          </select></label>
          <button className="icon-btn vfx-play" aria-label={playing?'Pause':'Play'} onClick={()=>setPlaying(value=>!value)}>{playing?<Pause size={15}/>:<Play size={15}/>}</button>
          <button className="secondary-btn vfx-download" onClick={()=>rendered&&downloadSheet(rendered,preset)}><Download size={14} /> PNG sheet</button>
        </div>
      </div>
      <div className={`vfx-stage vfx-bg-${background}`} ref={stage}>
        {frame?<canvas ref={canvas} className="vfx-preview-canvas" style={{width:rendered.width*previewScale,height:rendered.height*previewScale}} aria-label={`${label(preset)} frame ${frameIndex+1} preview`} />:
          <div className="vfx-loading">{renderError?'Render unavailable':'Rendering effect…'}</div>}
        {renderError&&<div className="vfx-render-error" role="alert">{renderError}</div>}
        <div className="vfx-stage-meta">{spec.width}×{spec.height} px <span>•</span> {spec.frames} frames <span>•</span> {spec.fps} fps</div>
      </div>
      <div className="vfx-timeline">
        <button className="icon-btn" aria-label={playing?'Pause playback':'Play playback'} onClick={()=>setPlaying(value=>!value)}>{playing?<Pause size={14}/>:<Play size={14}/>}</button>
        <input aria-label="Preview frame" type="range" min="0" max={Math.max(0,(rendered?.frames.length||1)-1)} value={frameIndex}
          onChange={event=>{setFrameIndex(Number(event.target.value));setPlaying(false);}} />
        <output>{String(frameIndex+1).padStart(2,'0')} / {String(rendered?.frames.length||0).padStart(2,'0')}</output>
      </div>
    </main>

    <aside className="studio-sidebar vfx-sidebar">
      <h2>Effect settings</h2>
      <label className="field">Theme<select aria-label="Theme" value={controls.theme} onChange={event=>changeControl('theme',event.target.value)}>
        {themeNames.map(name=><option key={name} value={name}>{label(name)}</option>)}
      </select></label>
      <div className="vfx-swatches" aria-label={`${controls.theme} palette`}>
        {themeRamp(controls.theme).map(color=><span key={color} style={{backgroundColor:color}} title={color} />)}
      </div>
      <div className="vfx-dimensions">
        <label className="field">Width<input aria-label="Effect width" type="number" min="8" max="512" value={controls.width} onChange={event=>changeControl('width',event.target.value)} /></label>
        <label className="field">Height<input aria-label="Effect height" type="number" min="8" max="512" value={controls.height} onChange={event=>changeControl('height',event.target.value)} /></label>
      </div>
      <label className="field">Frames<input aria-label="Effect frames" type="number" min="1" max="120" value={controls.frames} onChange={event=>changeControl('frames',event.target.value)} /></label>
      <label className="field">FPS<input aria-label="Effect fps" type="number" min="1" max="60" value={controls.fps} onChange={event=>changeControl('fps',event.target.value)} /></label>
      <label className="range-control"><span>Intensity <output>{controls.intensity.toFixed(2)}×</output></span>
        <input aria-label="Intensity" type="range" min="0.25" max="2" step="0.05" value={controls.intensity} onChange={event=>changeControl('intensity',event.target.value)} />
      </label>
      <div className="vfx-dimensions">
        <label className="field">Direction<input aria-label="Direction" type="number" min="-180" max="180" value={controls.direction} onChange={event=>changeControl('direction',event.target.value)} /></label>
        <label className="field">Seed<input aria-label="Seed" type="number" value={controls.seed} onChange={event=>changeControl('seed',event.target.value)} /></label>
      </div>
      <button className="secondary-btn vfx-randomize" onClick={randomizeSeed}><WandSparkles size={14} /> Randomize seed</button>
      <label className="vfx-check"><input type="checkbox" checked={Boolean(controls.loop)} onChange={event=>changeControl('loop',event.target.checked)} /> Loop</label>
      <label className="field">Dither<select aria-label="Dither" value={controls.dither} onChange={event=>changeControl('dither',event.target.value)}>
        <option value="bayer4">Bayer 4×4</option><option value="none">None</option>
      </select></label>
      <label className="vfx-check"><input type="checkbox" checked={Boolean(controls.outline)} onChange={event=>changeControl('outline',event.target.checked?(controls.outline||'#16151c'):null)} /> Outline</label>
      {controls.outline&&<label className="field">Outline color<input type="color" aria-label="Outline color" value={controls.outline.slice(0,7)} onChange={event=>changeControl('outline',event.target.value)} /></label>}
      <div className="vfx-spec-editor">
        <details>
          <summary>EffectSpec JSON</summary>
          <textarea aria-label="EffectSpec JSON" spellCheck="false" value={jsonText} onChange={event=>setJsonText(event.target.value)} />
          <button className="secondary-btn" onClick={applySpec}><Upload size={14} /> Apply JSON</button>
          {jsonError&&<p className="vfx-json-error" role="alert">{jsonError}</p>}
        </details>
      </div>
      <div className="vfx-open">
        <p>{projectCells.toLocaleString()} / {MAX_CELLS.toLocaleString()} project cells</p>
        <button className="primary-btn" disabled={overBudget} onClick={openInPixelStudio}><Sparkles size={14} /> Open in Pixel Studio</button>
        {overBudget&&<small>Reduce dimensions, frames, or layers to fit the project pixel budget.</small>}
      </div>
    </aside>
  </div>;
}
