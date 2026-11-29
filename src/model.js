import * as THREE from 'three';

export const primitives = {
  Box: () => new THREE.BoxGeometry(1,1,1,6,6,6),
  Sphere: () => new THREE.SphereGeometry(0.65,24,16),
  Cylinder: () => new THREE.CylinderGeometry(0.5,0.5,1.3,24,8),
  Cone: () => new THREE.ConeGeometry(0.65,1.3,24,8),
  Capsule: () => new THREE.CapsuleGeometry(0.4,0.55,8,16),
};
export function primitive(type, color = '#ff9d2e') {
  const mesh = new THREE.Mesh(primitives[type](), new THREE.MeshStandardMaterial({ color, roughness: 0.72 }));
  mesh.name = type;
  mesh.position.y = 0.65;
  return mesh;
}

export function modelSample() {
  const group = new THREE.Group();
  const body = primitive('Sphere');
  body.name = 'Slime body';
  body.scale.set(1.37,0.95,1.15);
  body.position.set(0,0.65,0);
  group.add(body);
  const highlight = primitive('Sphere', '#ffe39b');
  highlight.name = 'Highlight';
  highlight.scale.set(0.25,0.1,0.24);
  highlight.position.set(-0.34,1.16,0.19);
  group.add(highlight);
  for (const side of [-1, 1]) {
    const eye = primitive('Sphere', '#47262f');
    eye.name = side === -1 ? 'Left eye' : 'Right eye';
    eye.scale.set(0.1,0.16,0.10);
    eye.position.set(side * 0.27,0.73,0.72);
    group.add(eye);
  }
  return group;
}

const automaticJoints = [
  { name: 'Root', parent: -1, position: [0,-0.36,0] },
  { name: 'Body', parent: 0, position: [0,0,0] },
  { name: 'Head', parent: 1, position: [0,0.38,0] },
  { name: 'Left side', parent: 1, position: [-0.36,0.04,0] },
  { name: 'Right side', parent: 1, position: [0.36,0.04,0] },
];

export function jointPositions(mesh, joints) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const box = mesh.geometry.boundingBox;
  const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  if (!size.y) throw new Error('The mesh needs height to fit a skeleton.');
  return joints.map(({position:[x,y,z]}) =>
    new THREE.Vector3(center.x+x*size.x,center.y+y*size.y,center.z+z*size.z));
}

export function bindMesh(mesh, joints = automaticJoints) {
  const positions = jointPositions(mesh, joints);
  const geometry = mesh.geometry.clone();
  const hierarchy = joints.map(joint => joint.parent);
  const bones = positions.map((position,i) => {
    const bone = new THREE.Bone();
    bone.name = joints[i].name;
    bone.position.copy(position);
    if (hierarchy[i] >= 0) bone.position.sub(positions[hierarchy[i]]);
    return bone;
  });
  hierarchy.forEach((parent,i) => { if (parent >= 0) bones[parent].add(bones[i]); });
  const vertices = geometry.getAttribute('position');
  const indices = [], weights = [], point = new THREE.Vector3();
  for (let i = 0; i < vertices.count; i++) {
    point.fromBufferAttribute(vertices,i);
    const influences = positions.map((p, index) => ({ index, w: 1 / Math.pow(p.distanceTo(point) + 0.03, 2) }))
      .sort((a,b) => b.w - a.w).slice(0,4);
    const sum = influences.reduce((total,item) => total+item.w,0);
    influences.forEach(({ index,w }) => { indices.push(index); weights.push(w/sum); });
    for (let j = influences.length; j < 4; j++) { indices.push(0); weights.push(0); }
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices,4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights,4));
  const skinned = new THREE.SkinnedMesh(geometry, mesh.material);
  skinned.name = mesh.name;
  skinned.position.copy(mesh.position);
  skinned.quaternion.copy(mesh.quaternion);
  skinned.scale.copy(mesh.scale);
  skinned.add(bones[0]);
  mesh.parent.add(skinned);
  skinned.updateWorldMatrix(true, true);
  skinned.bind(new THREE.Skeleton(bones));
  skinned.frustumCulled = false;
  mesh.removeFromParent();
  mesh.geometry.dispose();
  return skinned;
}
