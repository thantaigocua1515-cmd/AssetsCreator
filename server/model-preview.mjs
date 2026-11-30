import * as THREE from 'three';
import { PNG } from 'pngjs';

// CPU triangle rasterization avoids a browser or GPU on serverless runners.
export function modelPreview(meshes) {
  const width=160,height=160;
  const png=new PNG({width,height}), depth=new Float32Array(width*height).fill(Infinity);
  const bounds=new THREE.Box3();
  for (const mesh of meshes) {
    mesh.geometry.computeBoundingBox();
    bounds.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
  }
  const center=bounds.getCenter(new THREE.Vector3());
  const radius=Math.max(0.1,bounds.getSize(new THREE.Vector3()).length());
  const camera=new THREE.PerspectiveCamera(36,1,radius/500,radius*20);
  camera.position.copy(center).add(new THREE.Vector3(2,1.3,3).normalize().multiplyScalar(radius*1.45));
  camera.lookAt(center);camera.updateMatrixWorld();camera.updateProjectionMatrix();
  const light=new THREE.Vector3(0.4,0.9,1).normalize();
  const projection=new THREE.Vector3();
  const edge=(a,b,x,y)=>(x-a[0])*(b[1]-a[1])-(y-a[1])*(b[0]-a[0]);
  for (const mesh of meshes) {
    const geometry=mesh.geometry, points=geometry.getAttribute('position'), uv=geometry.getAttribute('uv');
    const vertices=Array.from({length:points.count},(_,i)=>{
      const world=new THREE.Vector3().fromBufferAttribute(points,i).applyMatrix4(mesh.matrixWorld);
      projection.copy(world).project(camera);
      return { world,p:[(projection.x*0.5+0.5)*width,(0.5-projection.y*0.5)*height,projection.z] };
    });
    const index=geometry.index;
    const color=mesh.material.color.getHex().toString(16).padStart(6,'0');
    const [red,green,blue]=Buffer.from(color,'hex');
    const texture=mesh.material.map?.image;
    for (let i=0;i<(index?.count ?? points.count);i+=3) {
      const ids=index ? [index.getX(i),index.getX(i+1),index.getX(i+2)] : [i,i+1,i+2];
      const [first,second,third]=ids.map(i=>vertices[i]);
      const a=first.p,b=second.p,c=third.p, area=edge(a,b,c[0],c[1]);
      if (Math.abs(area)<0.01) continue;
      const normal=second.world.clone().sub(first.world).cross(third.world.clone().sub(first.world)).normalize();
      const shade=Math.max(0.38,0.59+normal.dot(light)*0.51);
      for(let y=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1])));y<Math.min(height,Math.ceil(Math.max(a[1],b[1],c[1])));y++) {
        for(let x=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0])));x<Math.min(width,Math.ceil(Math.max(a[0],b[0],c[0])));x++) {
          const u=edge(b,c,x+0.5,y+0.5)/area,v=edge(c,a,x+0.5,y+0.5)/area,w=1-u-v;
          if (u<0 || v<0 || w<0) continue;
          const z=u*a[2]+v*b[2]+w*c[2], target=y*width+x;
          if (z>=depth[target]) continue;
          let rgb=[red,green,blue];
          if(texture && uv) {
            const tx=Math.min(texture.width-1,Math.max(0,Math.floor((u*uv.getX(ids[0])+v*uv.getX(ids[1])+w*uv.getX(ids[2]))*texture.width)));
            const ty=Math.min(texture.height-1,Math.max(0,Math.floor((1-(u*uv.getY(ids[0])+v*uv.getY(ids[1])+w*uv.getY(ids[2])))*texture.height)));
            const at=(ty*texture.width+tx)*4;
            if(texture.data[at+3]<128) continue;
            rgb=rgb.map((color,i)=>color*texture.data[at+i]/255);
          }
          depth[target]=z;
          png.data.set([...rgb.map(value=>Math.min(255,Math.round(value*shade))),255],target*4);
        }
      }
    }
  }
  return png;
}
