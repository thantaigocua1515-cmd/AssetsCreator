import { randomUUID } from 'node:crypto';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { PNG } from 'pngjs';
import { primitive } from '../src/model.js';
import { artifactUrl } from './artifacts.mjs';
import { persistFile } from './export.mjs';
import { AssetError } from './errors.mjs';
import { frameIndex } from './project-ops.mjs';
import { raster } from './composite.mjs';
import { getModelRecord, getProject, saveModelRecord } from './store.mjs';
import { slug } from './filenames.mjs';
import { modelPreview } from './model-preview.mjs';
import { pngContent } from './preview.mjs';

class BlobReader {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then(result=>{this.result=result;this.onloadend?.();});
  }
}
class TextureCanvas {
  getContext() { return { putImageData: image=>{this.image=image;} }; }
  async convertToBlob() {
    const png=new PNG({width:this.width,height:this.height});
    png.data=Buffer.from(this.image.data);
    return new Blob([PNG.sync.write(png)],{type:'image/png'});
  }
}

const modelColor=color=>color.slice(0,7);
function meshFor(part) {
  const mesh=primitive(part.type,modelColor(part.color));
  if (part.segments) {
    const n=part.segments;
    const geometries={
      Box:()=>new THREE.BoxGeometry(1,1,1,n,n,n),
      Sphere:()=>new THREE.SphereGeometry(0.65,n,Math.max(2,Math.round(n/2))),
      Cylinder:()=>new THREE.CylinderGeometry(0.5,0.5,1.3,n),
      Cone:()=>new THREE.ConeGeometry(0.65,1.3,n),
      Capsule:()=>new THREE.CapsuleGeometry(0.4,0.55,Math.max(2,Math.round(n/2)),n),
    };
    mesh.geometry.dispose();
    mesh.geometry=geometries[part.type]();
  }
  mesh.name=part.name;
  mesh.position.fromArray(part.position);
  mesh.rotation.set(...part.rotation.map(THREE.MathUtils.degToRad));
  mesh.scale.fromArray(part.scale);
  if (part.color.length===9 && !part.color.endsWith('ff')) {
    mesh.material.opacity=parseInt(part.color.slice(-2),16)/255;
    mesh.material.transparent=true;
  }
  return mesh;
}

async function textureFor(reference) {
  const {project}=await getProject(reference.projectId);
  if (project.width*project.height>1_048_576) throw new AssetError('LIMIT_EXCEEDED','Use a sprite of at most 1 megapixel for a model texture.');
  const image=raster(project,frameIndex(project,reference.frame));
  const texture=new THREE.DataTexture(image.data,image.width,image.height,THREE.RGBAFormat);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.magFilter=THREE.NearestFilter;
  texture.minFilter=THREE.NearestFilter;
  texture.userData.mimeType='image/png';
  return texture;
}

async function assemble(name,parts,animations) {
  const root=new THREE.Group();
  root.name=name;
  const nodes=new Map();
  let triangles=0;
  for (const part of parts) {
    if (nodes.has(part.name)) throw new AssetError('DUPLICATE_NAME',`Model part already exists: ${part.name}`);
    const mesh=meshFor(part);
    triangles+=(mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count)/3;
    if(triangles>200_000) throw new AssetError('LIMIT_EXCEEDED','Reduce the segment counts or number of model parts.');
    if(part.texture) {
      mesh.material.map=await textureFor(part.texture);
      mesh.material.alphaTest=0.5;
    }
    nodes.set(part.name,{part,mesh});
  }
  for (const {part,mesh} of nodes.values()) {
    let parent=part.parent;
    const chain=new Set([part.name]);
    while (parent) {
      if (chain.has(parent)) throw new AssetError('INVALID_ARGUMENT','Model parts contain a parenting cycle.');
      chain.add(parent);
      const item=nodes.get(parent);
      if (!item) throw new AssetError('INVALID_ARGUMENT',`Unknown model parent: ${parent}`);
      parent=item.part.parent;
    }
    (part.parent ? nodes.get(part.parent).mesh : root).add(mesh);
  }
  root.updateMatrixWorld(true);
  const preview=modelPreview([...nodes.values()].map(item=>item.mesh));
  const rigged=[...nodes.values()].filter(item=>item.part.rig);
  let clips=[];
  if (rigged.length) {
    const boneRoot=new THREE.Bone();boneRoot.name='Rig_Root';root.add(boneRoot);
    const positions=new Map(), jointMap=new Map();
    rigged.forEach(({part,mesh},i)=>{
      const joint=new THREE.Bone();
      joint.name=`Joint_${i+1}_${slug(part.name,'part')}`;
      positions.set(part.name,mesh.getWorldPosition(new THREE.Vector3()));
      jointMap.set(part.name,joint);
    });
    rigged.forEach(({part})=>{
      let parent=part.parent;
      while(parent && !jointMap.has(parent)) parent=nodes.get(parent).part.parent;
      const joint=jointMap.get(part.name);
      joint.position.copy(positions.get(part.name));
      if(parent) joint.position.sub(positions.get(parent));
      (parent ? jointMap.get(parent) : boneRoot).add(joint);
    });
    root.updateMatrixWorld(true);
    const bones=[boneRoot,...jointMap.values()];
    const skeleton=new THREE.Skeleton(bones);
    for (const [i,{part,mesh}] of rigged.entries()) {
      const geometry=mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      const count=geometry.getAttribute('position').count, joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
      for(let j=0;j<count;j++) { joints[j*4]=i+1;weights[j*4]=1; }
      geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(joints,4));
      geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
      const skinned=new THREE.SkinnedMesh(geometry,mesh.material);
      skinned.name=mesh.name;
      root.add(skinned);
      skinned.bind(skeleton,new THREE.Matrix4());
      for (const child of [...mesh.children]) {
        if (!jointMap.has(child.name)) jointMap.get(part.name).attach(child);
      }
    }
    rigged.forEach(({mesh})=>mesh.removeFromParent());
    clips=animations.map(clip=>{
      const period=clip==='walk' ? 0.8 : 1.6;
      const keys=[0,period/4,period/2,period*3/4,period];
      const tracks=bones.slice(1).map((bone,i)=>{
        const values=keys.flatMap((_,frame)=>{
          const angle=Math.sin(frame*Math.PI/2)*(clip==='walk' ? 0.32 : 0.065)*(i%2 ? -1 : 1);
          return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),angle).toArray();
        });
        return new THREE.QuaternionKeyframeTrack(bone.name+'.quaternion',keys,values);
      });
      return new THREE.AnimationClip(clip,period,tracks);
    });
  } else if (animations.length) {
    clips=animations.map(clip=>new THREE.AnimationClip(clip,1.6,[
      new THREE.VectorKeyframeTrack(root.uuid+'.position',[0,0.8,1.6],[0,0,0,0,0.08,0,0,0,0]),
    ]));
  }
  return {root,preview,clips};
}

async function renderModel(name,parts,animations,origin) {
  globalThis.FileReader ??= BlobReader;
  globalThis.OffscreenCanvas ??= TextureCanvas;
  globalThis.ImageData ??= class { constructor(data) { this.data=data; } };
  const {root,preview,clips}=await assemble(name,parts,animations);
  const exporter=new GLTFExporter();
  exporter.register(writer=>({afterParse(){
    // Baked mesh transforms give each skin identical joint and inverse-bind indices.
    if (writer.json.skins?.length>1) {
      writer.json.skins.length=1;
      for (const node of writer.json.nodes) if (node.skin!==undefined) node.skin=0;
    }
  }}));
  const bytes=await exporter.parseAsync(root,{binary:true,animations:clips});
  const base=slug(name,'model')+'-'+randomUUID().slice(0,8);
  const [file,thumbnail]=await Promise.all([
    persistFile(base+'.glb',Buffer.from(bytes),'model/gltf-binary',origin),
    persistFile(base+'.png',PNG.sync.write(preview),'image/png',origin),
  ]);
  return {file,thumbnail,preview};
}

export async function exportModel(args,origin,previous) {
  const {name,parts,animations}=args;
  const modelId=previous?.modelId || 'm_'+randomUUID();
  const model=await renderModel(name,parts,animations,origin);
  const saved=await saveModelRecord(modelId,previous?.revision,{
    name,parts,animations,fileName:model.file.name,thumbnailName:model.thumbnail.name,
  });
  return {value:{
    modelId,revision:saved.revision,file:model.file.url,thumbnail:model.thumbnail.url,parts:parts.length,skinnedParts:parts.filter(part=>part.rig).length,
  },extra:[pngContent(model.preview)]};
}

export async function getModel(id,origin) {
  const record=await getModelRecord(id);
  return { ...record,file:artifactUrl(record.fileName,origin),thumbnail:artifactUrl(record.thumbnailName,origin) };
}
