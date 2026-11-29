import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { Box, Bone, Copy, Download, Expand, FileUp, Move, Plus, RotateCw, Trash2, WandSparkles } from 'lucide-react';
import { download } from './project';
import { bindMesh, jointPositions, modelSample, primitive, primitives } from './model';
import { IconButton } from './ui';

function dispose(root) {
  const geometry = new Set(), materials = new Set(), textures = new Set();
  root.traverse(obj => {
    if (obj.geometry) geometry.add(obj.geometry);
    if (obj.material) [obj.material].flat().forEach(item => {
      materials.add(item);
      Object.values(item).forEach(value => { if (value?.isTexture) textures.add(value); });
    });
    if (obj.isSkinnedMesh) obj.skeleton.dispose();
  });
  geometry.forEach(item => item.dispose());
  materials.forEach(item => item.dispose());
  textures.forEach(item => item.dispose());
}
const projectKey = 'assetstudio:3d';
const radians = THREE.MathUtils.degToRad, degrees = THREE.MathUtils.radToDeg;
const displayNum = value => Math.round(value * 100)/100;

export default function ModelStudio({ onExport, notify }) {
  const viewport = useRef(null), filePicker = useRef(null), env = useRef(null);
  const [objects, setObjects] = useState([]);
  const [selected, setSelected] = useState(null);
  const [selectedBone, setSelectedBone] = useState(null);
  const [joints, setJoints] = useState(null);
  const [jointIndex, selectJoint] = useState(0);
  const [type, setType] = useState('Box');
  const [format, setFormat] = useState('glb');
  const [transform, setTransform] = useState('translate');
  const [error, setError] = useState(null);
  const [, render] = useState(0);
  const refresh = () => render(value => value + 1);
  const refreshList = () => setObjects([...env.current.root.children]);
  const save = () => {
    try { localStorage.setItem(projectKey, JSON.stringify(env.current.root.toJSON())); }
    catch { /* Large models can still be exported to disk. */ }
  };
  const choose = obj => { setSelected(obj); setSelectedBone(null); setJoints(null); };
  const frame = () => {
    const world = env.current;
    if (!world) return;
    const bounds = new THREE.Box3().setFromObject(world.root);
    const center = bounds.isEmpty() ? new THREE.Vector3(0,0.5,0) : bounds.getCenter(new THREE.Vector3());
    const size = bounds.isEmpty() ? 1 : Math.max(0.2, bounds.getSize(new THREE.Vector3()).length());
    world.orbit.target.copy(center);
    world.camera.position.copy(center).add(new THREE.Vector3(0.85,0.75,2.4).normalize().multiplyScalar(Math.max(2,size*1.65)));
    world.orbit.update();
  };

  useEffect(() => {
    const element = viewport.current;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#17171b');
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); }
    catch { setError('WebGL is unavailable in this browser. Enable hardware acceleration and reopen 3D Model.'); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    element.appendChild(renderer.domElement);
    const camera = new THREE.PerspectiveCamera(45,1,0.01,10000);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    const gizmo = new TransformControls(camera,renderer.domElement);
    const helper = gizmo.getHelper();
    const persistTransform = () => { refresh(); save(); };
    gizmo.addEventListener('dragging-changed', e => { orbit.enabled = !e.value; });
    gizmo.addEventListener('objectChange', refresh);
    gizmo.addEventListener('mouseUp', persistTransform);
    scene.add(helper);
    const ambient = new THREE.HemisphereLight('#fff3db','#383046',2.25);
    const sun = new THREE.DirectionalLight('#ffe6c3',2.5);
    sun.position.set(3,6,4);
    const fill = new THREE.DirectionalLight('#93b4ff',1.35);
    fill.position.set(-4,2,-4);
    const grid = new THREE.GridHelper(12,24,'#6b5033','#34343c');
    scene.add(ambient,sun,fill,grid);
    let root;
    try {
      const json = localStorage.getItem(projectKey);
      if (json) root = new THREE.ObjectLoader().parse(JSON.parse(json));
    } catch { /* A new scene is usable if the stored model is unreadable. */ }
    root ||= modelSample();
    scene.add(root);
    env.current = { scene, root, camera, orbit, gizmo, renderer, skeleton: null };
    refreshList();
    choose(root.children[0] || null);
    frame();
    const resize = new ResizeObserver(([entry]) => {
      const { width,height } = entry.contentRect;
      if (!width || !height) return;
      renderer.setSize(width,height,false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    resize.observe(element);
    let start;
    const down = event => { start = [event.clientX,event.clientY]; };
    const up = event => {
      if (event.button !== 0 || !start || gizmo.axis || Math.hypot(event.clientX-start[0],event.clientY-start[1]) > 4) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((event.clientX-rect.x)/rect.width*2-1,1-(event.clientY-rect.y)/rect.height*2),camera);
      const hit = ray.intersectObjects(root.children,true)[0]?.object;
      if (!hit) return;
      let obj = hit;
      while (obj.parent && obj.parent !== root) obj = obj.parent;
      if (obj.parent === root) choose(obj);
    };
    renderer.domElement.addEventListener('pointerdown',down);
    renderer.domElement.addEventListener('pointerup',up);
    renderer.setAnimationLoop(() => {
      if (!element.clientWidth || !element.clientHeight) return;
      orbit.update();
      renderer.render(scene,camera);
    });
    return () => {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      dispose(scene);
      gizmo.dispose();
      orbit.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      env.current = null;
    };
  }, []);

  useEffect(() => {
    const world = env.current;
    if (!world) return;
    world.gizmo.detach();
    if (world.skeleton) {
      world.skeleton.removeFromParent();
      world.skeleton.dispose();
      world.skeleton = null;
    }
    if (selected?.isSkinnedMesh) {
      world.skeleton = new THREE.SkeletonHelper(selected);
      world.scene.add(world.skeleton);
    }
    if (selectedBone || selected) {
      world.gizmo.setMode(selectedBone ? 'rotate' : transform);
      world.gizmo.attach(selectedBone || selected);
    }
  }, [selected, selectedBone, transform]);

  useEffect(() => {
    const world = env.current;
    if (!world || !joints || !selected?.isMesh) return;
    let positions;
    try { positions = jointPositions(selected, joints).map(position => selected.localToWorld(position)); }
    catch { return; }
    world.gizmo.detach();
    const display = new THREE.Group();
    const segments = joints.flatMap((joint,i) => joint.parent >= 0 ? [positions[i],positions[joint.parent]] : []);
    display.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segments),
      new THREE.LineBasicMaterial({ color:'#8cdefb', depthTest:false })));
    positions.forEach((position, i) => {
      const point = new THREE.Points(new THREE.BufferGeometry().setFromPoints([position]),
        new THREE.PointsMaterial({ color: i === jointIndex ? '#ffab47' : '#8cdefb', size:9, sizeAttenuation:false, depthTest:false }));
      point.renderOrder = 10;
      display.add(point);
    });
    world.scene.add(display);
    return () => {
      display.removeFromParent();
      dispose(display);
      if (env.current && selected.parent) world.gizmo.attach(selectedBone || selected);
    };
  }, [joints, jointIndex, selected, selectedBone, transform]);

  const exportModel = async () => {
    if (!env.current || !objects.length) return notify('Add an object before exporting.');
    const { root } = env.current;
    if (format === 'obj') {
      const text = new OBJExporter().parse(root);
      download(new Blob([text], { type: 'text/plain' }), 'assetstudio_model.obj');
    } else {
      const binary = await new GLTFExporter().parseAsync(root, { binary: true });
      download(new Blob([binary], { type: 'model/gltf-binary' }), 'assetstudio_model.glb');
    }
    notify(`${format.toUpperCase()} model exported.`);
  };
  useEffect(() => { onExport(exportModel); });

  const add = () => {
    const mesh = primitive(type);
    mesh.name = `${type} ${objects.length+1}`;
    mesh.position.x = objects.length ? 1.35 : 0;
    env.current.root.add(mesh);
    refreshList(); choose(mesh); save();
  };
  const duplicate = () => {
    if (!selected || selected.isSkinnedMesh) return;
    const copy = selected.clone(true);
    copy.name += ' copy';
    copy.traverse(object => {
      if (object.geometry) object.geometry = object.geometry.clone();
      if (object.material) object.material = Array.isArray(object.material) ? object.material.map(mat => mat.clone()) : object.material.clone();
    });
    copy.position.x += 0.65;
    env.current.root.add(copy);
    refreshList(); choose(copy); save();
  };
  const remove = () => {
    if (!selected) return;
    env.current.gizmo.detach();
    selected.removeFromParent();
    refreshList(); choose(env.current.root.children[0] || null); save();
  };
  const bind = joints => {
    try {
      const skinned = bindMesh(selected, joints);
      refreshList(); choose(skinned); save();
    } catch (error) { notify(error.message); }
  };
  const importFile = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !env.current) return;
    try {
      const parsed = file.name.toLowerCase().endsWith('.obj')
        ? new OBJLoader().parse(await file.text())
        : (await new GLTFLoader().parseAsync(await file.arrayBuffer(), '')).scene;
      const top = [...parsed.children];
      const item = top.length === 1 && !top[0].isSkinnedMesh ? top[0] : parsed;
      if (!item.name) item.name = file.name.replace(/\.[^.]+$/, '');
      env.current.root.add(item);
      refreshList(); choose(item); frame(); save();
    } catch (error) { notify('Could not import model. Use a self-contained GLB or an OBJ file.'); }
  };
  const property = selectedBone ? 'rotation' : { translate:'position', rotate:'rotation', scale:'scale' }[transform];
  const target = selectedBone || selected;
  const material = selected?.isMesh && !Array.isArray(selected.material) ? selected.material : null;
  const joint = joints?.[jointIndex];
  const changeJoint = changes => setJoints(items => items.map((item,i) => i === jointIndex ? { ...item, ...changes } : item));

  return <div className="studio-workspace">
    <section className="studio-center">
      <div className="studio-toolbar"><h1><Box size={17} /> 3D Model</h1><div className="studio-buttons">
        {[[Move,'translate','Move'],[RotateCw,'rotate','Rotate'],[Expand,'scale','Scale']].map(([icon,key,label]) => <IconButton key={key} icon={icon} label={label} active={transform === key} onClick={() => { setSelectedBone(null); setTransform(key); }} disabled={!!error} />)}
        <button className="secondary-btn" disabled={!!error} onClick={frame}>Frame all</button>
        <button className="secondary-btn" disabled={!!error} onClick={() => filePicker.current.click()}><FileUp size={15} /> Import model</button>
        <input hidden type="file" accept=".obj,.glb" ref={filePicker} onChange={importFile} />
      </div></div>
      <div className="model-viewport" ref={viewport}>
        <span className="model-hint">{error || 'Drag to orbit · Scroll to zoom · Right drag to pan'}</span>
      </div>
    </section>
    <aside className="studio-sidebar">
      <h2>Scene</h2>
      <div className="studio-buttons">
        <select className="select-editor" aria-label="Primitive type" style={{ width: 'auto' }} value={type} onChange={e => setType(e.target.value)}>{Object.keys(primitives).map(key => <option key={key}>{key}</option>)}</select>
        <button className="secondary-btn" disabled={!!error} onClick={add}><Plus size={15} /> Add</button>
        <IconButton icon={Copy} label="Duplicate object" onClick={duplicate} disabled={!selected || selected.isSkinnedMesh} />
        <IconButton icon={Trash2} label="Delete object" onClick={remove} disabled={!selected} />
      </div>
      <div className="node-list">{objects.map(obj => <button key={obj.uuid} className={selected === obj ? 'active' : ''} onClick={() => choose(obj)}>{obj.name || 'Object'}{obj.isSkinnedMesh ? <Bone size={14} /> : <Box size={14} />}</button>)}</div>
      {selected && <>
        <hr /><h2>Object properties</h2>
        <label className="field">Name<input value={selected.name} onChange={e => { selected.name = e.target.value; refresh(); save(); }} /></label>
        {material?.color && <label className="field">Material color<input type="color" value={'#'+material.color.getHexString()} onChange={e => { material.color.set(e.target.value); refresh(); save(); }} /></label>}
        <div className="form-row">{['x','y','z'].map(axis => <label key={axis} className="field">{property} {axis.toUpperCase()}
          <input type="number" step={property === 'rotation' ? 5 : 0.1} value={displayNum(property === 'rotation' ? degrees(target[property][axis]) : target[property][axis])} onChange={e => {
            const value = Number(e.target.value);
            target[property][axis] = property === 'rotation' ? radians(value) : value;
            refresh(); save();
          }} /></label>)}</div>
        {selected.isMesh && !selected.isSkinnedMesh && <div className="studio-buttons">
          <button className="secondary-btn" onClick={() => bind()}><WandSparkles size={15} /> Auto-bind skeleton</button>
          <button className="secondary-btn" onClick={() => {
            if (joints) setJoints(null);
            else { setJoints([{ name:'Root', parent:-1, position:[0,-0.3,0] }]); selectJoint(0); }
          }}><Bone size={15} /> {joints ? 'Cancel manual rig' : 'Manual rig'}</button>
        </div>}
        {joint && <>
          <h2>Rest joints</h2>
          <div className="node-list">{joints.map((item,i) => <button key={i} className={jointIndex === i ? 'active' : ''} onClick={() => selectJoint(i)}>{item.name}<Bone size={14} /></button>)}</div>
          <label className="field">Joint name<input value={joint.name} onChange={e => changeJoint({name:e.target.value})} /></label>
          {jointIndex > 0 && <label className="field">Parent joint<select value={joint.parent} onChange={e => changeJoint({ parent:Number(e.target.value) })}>
            {joints.slice(0,jointIndex).map((item,i) => <option value={i} key={i}>{item.name}</option>)}
          </select></label>}
          <div className="form-row">{['X','Y','Z'].map((axis,i) => <label className="field" key={axis}>Joint {axis} (%)
            <input type="number" min="-200" max="200" step="5" value={Math.round(joint.position[i]*100)} onChange={e => {
              const position = [...joint.position];
              position[i] = THREE.MathUtils.clamp(Number(e.target.value),-200,200)/100;
              changeJoint({position});
            }} /></label>)}</div>
          <div className="studio-buttons">
            <button className="secondary-btn" disabled={joints.length >= 32} onClick={() => {
              const position = [...joint.position];
              position[1] = Math.min(1,position[1]+0.25);
              setJoints([...joints,{name:`Joint ${joints.length+1}`,parent:jointIndex,position}]);
              selectJoint(joints.length);
            }}><Plus size={15} /> Add joint</button>
            <IconButton icon={Trash2} label="Remove joint" disabled={jointIndex === 0} onClick={() => {
              setJoints(joints.filter((_,i) => i !== jointIndex).map(item => {
                const parent = item.parent === jointIndex ? joint.parent : item.parent;
                return { ...item,parent:parent > jointIndex ? parent-1 : parent };
              }));
              selectJoint(joint.parent);
            }} />
          </div>
          <button className="primary-btn" disabled={joints.some(item => !item.name.trim())} onClick={() => bind(joints)}>Bind manual skeleton</button>
        </>}
        {selected.isSkinnedMesh && <><h2>Pose skeleton</h2><div className="node-list">{selected.skeleton.bones.map(bone =>
          <button key={bone.uuid} className={selectedBone === bone ? 'active' : ''} onClick={() => setSelectedBone(bone)}>{bone.name}<Bone size={14} /></button>)}</div></>}
      </>}
      <hr /><h2>Export model</h2>
      <label className="field">Format<select value={format} onChange={e => setFormat(e.target.value)}><option value="glb">GLB · model and skeleton</option><option value="obj">OBJ · geometry</option></select></label>
      <button className="primary-btn" disabled={!objects.length} onClick={() => exportModel().catch(error => notify(error.message))}><Download size={15} /> Export {format.toUpperCase()}</button>
    </aside>
  </div>;
}
