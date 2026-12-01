import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Bone, Box, Cable, Check, ChevronDown, Copy, Download, Film, Grid2X2,
  Image, FileJson, Layers2, X, Command, Terminal, LockKeyhole, Sparkles,
} from 'lucide-react';
import '@fontsource-variable/geist';
import '@fontsource/ibm-plex-mono/400.css';
import './style.css';
import PixelStudio from './PixelStudio';
import { Modal, IconButton } from './ui';
import { download, downloadCanvas, frameCanvas, makeAtlas } from './project';
import { useProject } from './useProject';

const SpriteSheet = lazy(() => import('./SpriteSheet'));
const VfxStudio = lazy(() => import('./VfxStudio'));
const Rigging = lazy(() => import('./Rigging'));
const ModelStudio = lazy(() => import('./ModelStudio'));
const modes = [
  ['pixel', Grid2X2, 'Pixel Studio'],
  ['sheet', Film, 'Sprite Sheet'],
  ['vfx', Sparkles, 'VFX'],
  ['rig', Bone, 'Rigging'],
  ['model', Box, '3D Model'],
];

function App() {
  const [mode, setMode] = useState('pixel');
  const [used, setUsed] = useState(new Set(['pixel']));
  const [frame, setFrame] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [scale, setScale] = useState(1);
  const [notice, setNotice] = useState(null);
  const [hideLogin, setHideLogin] = useState(false);
  const [accessKey, setAccessKey] = useState('');
  const [loginError, setLoginError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const timer = useRef(null);
  const exporters = useRef({});
  const notify = useCallback(message => {
    setNotice(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), 5200);
  }, []);
  const store = useProject(notify);
  const { project, status } = store;

  function navigate(next) {
    setMode(next);
    if (!used.has(next)) setUsed(prev => new Set([...prev,next]));
  }
  async function exportAsset(kind) {
    const name = project.name.replace(/[^\p{L}\p{N}_-]+/gu,'_') || 'sprite';
    try {
      if (kind === 'frame') await downloadCanvas(frameCanvas(project, Math.min(frame,project.frames.length-1)), name + '.png', scale);
      if (kind === 'sheet') {
        const entries = project.frames.map((_, index) => ({ canvas:frameCanvas(project,index), width:project.width, height:project.height, duration: Math.round(1000/project.fps) }));
        const { canvas } = makeAtlas(entries,Math.min(entries.length,8),0);
        await downloadCanvas(canvas,name+'_sheet.png',scale);
      }
      if (kind === 'json') download(project,name+'.assetstudio.json');
      setDialog(null);
      notify('File exported.');
    } catch (error) { notify(error.message); }
  }
  function clickExport() {
    if (mode === 'pixel') setDialog('export');
    else if (exporters.current[mode]) Promise.resolve(exporters.current[mode]()).catch(error => notify(error.message));
  }
  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); notify('Copied to clipboard.'); }
    catch { notify('Select the text to copy it.'); }
  }
  const locked = status === 'Sign in required' || status === 'Cloud setup required';
  const connected = status === 'Saved locally' || status === 'Saved to cloud';
  const mcpEndpoint = store.hosted || location.hostname.endsWith('.vercel.app') ? location.origin + '/mcp' :
    `http://127.0.0.1:${location.port || 3000}/mcp`;

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Box size={22} strokeWidth={2.25} /></span>AssetStudio</div>
      <nav className="modes" aria-label="Workspaces">{modes.map(([id, Icon, label]) =>
        <button className={`mode ${mode === id ? 'active' : ''}`} aria-current={mode === id ? 'page' : undefined} key={id} onClick={() => navigate(id)}><Icon size={16} strokeWidth={1.8} /> {label}</button>)}</nav>
      <div className="header-right">
        {status === 'Sign in required' && <button className="primary-btn" onClick={() => { setDialog(null); setHideLogin(false); }}><LockKeyhole size={15} /> Sign in</button>}
        <button className="secondary-btn mcp-btn" disabled={locked} onClick={() => setDialog('mcp')}><Cable size={15} /> MCP <span className={`status-dot ${!connected ? 'offline' : ''}`} /></button>
        <button className="primary-btn export-btn" disabled={locked} onClick={clickExport}><Download size={16} /> Export <ChevronDown size={13} /></button>
      </div>
    </header>

    <div className="workspace-slot" inert={locked}>
      <div className="mode-pane" hidden={mode !== 'pixel'}>
        <PixelStudio store={store} frameIndex={frame} setFrameIndex={setFrame} notify={notify} active={mode === 'pixel'} />
      </div>
      <Suspense fallback={<div className="loading-mode">Loading workspace…</div>}>
        {used.has('sheet') && <div className="mode-pane" hidden={mode !== 'sheet'}>
          <SpriteSheet project={project} onEdit={value => {
            if (value && !store.update(value, project)) return;
            if (value) setFrame(0);
            navigate('pixel');
          }} onExport={fn => { exporters.current.sheet = fn; }} notify={notify} />
        </div>}
        {used.has('vfx') && <div className="mode-pane" hidden={mode !== 'vfx'}>
          <VfxStudio project={project} onEdit={value => {
            if (value && !store.update(value, project)) return false;
            if (value) setFrame(0);
            navigate('pixel');
            return true;
          }} onExport={fn => { exporters.current.vfx = fn; }} />
        </div>}
        {used.has('rig') && <div className="mode-pane" hidden={mode !== 'rig'}>
          <Rigging key={project.name + ':' + project.width + 'x' + project.height} project={project} index={frame} onExport={fn => { exporters.current.rig = fn; }} notify={notify} />
        </div>}
        {used.has('model') && <div className="mode-pane" hidden={mode !== 'model'}>
          <ModelStudio onExport={fn => { exporters.current.model = fn; }} notify={notify} />
        </div>}
      </Suspense>
    </div>

    <footer className="statusbar">
      <div><span><i className={`status-dot ${!connected ? 'offline' : ''}`} />{status}</span><span className="status-separator" /> <span>{project.width} × {project.height} px</span></div>
      <div><span><Layers2 size={12} /> {project.layers.length} layers</span><span>{project.frames.length} frames</span><span><Command size={11} /> AssetStudio</span></div>
    </footer>

    {notice && <div role="status" className="toast"><Check size={15} />{notice}<IconButton icon={X} label="Dismiss notification" size={14} onClick={() => setNotice(null)} /></div>}
    {dialog === 'export' && <Modal title="Export asset" onClose={() => setDialog(null)}>
      <div className="dialog-form">
        <label className="field">PNG scale<select value={scale} onChange={e => setScale(Number(e.target.value))}>{[1,2,4,8].map(n => <option key={n} value={n}>{n}× · nearest neighbor</option>)}</select></label>
        <div className="option-list">
          <button onClick={() => exportAsset('frame')}><Image size={19} /><span>Current frame <small>PNG with transparency</small></span></button>
          <button onClick={() => exportAsset('sheet')}><Film size={19} /><span>Sprite sheet <small>All {project.frames.length} frames laid out in a grid</small></span></button>
          <button onClick={() => exportAsset('json')}><FileJson size={19} /><span>Editable project <small>JSON with layers, colors and frames</small></span></button>
        </div>
      </div>
    </Modal>}
    {dialog === 'mcp' && <Modal title="MCP connection" onClose={() => setDialog(null)}>
      <div className="mcp-body">
        <p>Connect an MCP client to edit the shared pixel project, extract sprite sheets from source files, or generate 3D models and rigs.</p>
        <div className="code-line"><Cable size={15} /><code>{mcpEndpoint}</code><IconButton icon={Copy} label="Copy MCP URL" onClick={() => copyText(mcpEndpoint)} /></div>
        {store.hosted ? <p>Use Streamable HTTP and your MCP bearer token. A hosted agent can connect while your computer is offline.</p> : <>
          <div className="code-line"><Terminal size={15} /><code>node server/stdio.mjs</code><IconButton icon={Copy} label="Copy stdio command" onClick={() => copyText('node server/stdio.mjs')} /></div>
          <p>Use Streamable HTTP on the machine running AssetStudio, or launch the stdio command from the project directory.</p>
        </>}
        {status === 'Conflict' && <div className="studio-buttons">
          <button className="secondary-btn" onClick={() => { store.resolveConflict(true); setDialog(null); }}>Save local changes</button>
          <button className="secondary-btn" onClick={() => { store.resolveConflict(false); setDialog(null); }}>Reload server version</button>
        </div>}
      </div>
    </Modal>}
    {locked && !hideLogin && <Modal title={status === 'Sign in required' ? 'Open AssetStudio' : 'Cloud setup required'} onClose={() => { setHideLogin(true); setAccessKey(''); }}>
      {status === 'Sign in required' ? <form className="dialog-form" onSubmit={async event => {
        event.preventDefault();
        setSigningIn(true); setLoginError('');
        try { await store.signIn(accessKey); setAccessKey(''); }
        catch (error) { setLoginError(error.message); }
        finally { setSigningIn(false); }
      }}>
        <label>Workspace access key<input type="password" required autoFocus autoComplete="current-password" value={accessKey} onChange={e => setAccessKey(e.target.value)} /></label>
        {loginError && <p role="alert">{loginError}</p>}
        <button className="primary-btn" disabled={signingIn}>Sign in</button>
      </form> : <p>{store.setupProblem || 'Check the Production workspace key and private Vercel Blob connection, then redeploy.'}</p>}
    </Modal>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
