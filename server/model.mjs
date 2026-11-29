import { randomUUID } from 'node:crypto';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { bindMesh, primitive } from '../src/model.js';
import { saveArtifact } from './artifacts.mjs';

// GLTFExporter uses FileReader even when the scene has no textures.
class BlobReader {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then(result => {
      this.result = result;
      this.onloadend?.();
    });
  }
}

export async function exportModel(name, parts, origin) {
  globalThis.FileReader ??= BlobReader;
  const group = new THREE.Group();
  group.name = name;
  for (const part of parts) {
    const mesh = primitive(part.type,part.color);
    mesh.name = part.name;
    mesh.position.fromArray(part.position);
    mesh.rotation.set(...part.rotation.map(THREE.MathUtils.degToRad));
    mesh.scale.fromArray(part.scale);
    group.add(mesh);
    if (part.rig) bindMesh(mesh);
  }
  const bytes = await new GLTFExporter().parseAsync(group,{ binary:true });
  const filename = name.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,65) + '-' + randomUUID().slice(0,8) + '.glb';
  const file = await saveArtifact(filename,Buffer.from(bytes),'model/gltf-binary',origin);
  return { file, parts:parts.length, skinnedParts:parts.filter(part => part.rig).length };
}
