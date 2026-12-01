import { curlNoise, hash, mulberry32 } from './random.js';

const clamp=(value,min=0,max=1)=>Math.max(min,Math.min(max,value));
const mix=(a,b,t)=>a+(b-a)*t;
const positiveMod=(value,modulus)=>((value%modulus)+modulus)%modulus;
const range=(values,rng)=>mix(values[0],values[1],rng());
const boundedNumber=(value,fallback,min,max)=>Number.isFinite(value)?clamp(value,min,max):fallback;
const boundedCount=(value,fallback,min,max)=>Math.max(min,Math.min(max,Number.isFinite(value)?Math.floor(value):fallback));
const boundedLife=value=>[
  boundedNumber(value?.[0],3,1,120),
  boundedNumber(value?.[1],5,1,120),
];

function originFor(shape,width,height,rng) {
  const min=Math.min(width,height), cx=(shape.x??0.5)*width, cy=(shape.y??0.5)*height;
  const angle=rng()*Math.PI*2, radius=(shape.radius??0.1)*min;
  switch(shape.type) {
    case 'circle': return {x:cx+Math.cos(angle)*radius*Math.sqrt(rng()),y:cy+Math.sin(angle)*radius*Math.sqrt(rng()),cx,cy};
    case 'ring': return {x:cx+Math.cos(angle)*radius*(0.86+rng()*0.14),y:cy+Math.sin(angle)*radius*(0.86+rng()*0.14),cx,cy};
    case 'line': {
      const t=rng();
      return {x:mix(cx,(shape.x2??shape.x)*width,t),y:mix(cy,(shape.y2??shape.y)*height,t),cx,cy};
    }
    case 'box': return {x:cx+(rng()-0.5)*(shape.width??0.2)*width,y:cy+(rng()-0.5)*(shape.height??0.2)*height,cx,cy};
    case 'cone': return {x:cx,y:cy,cx,cy,cone:true};
    default: return {x:cx,y:cy,cx,cy};
  }
}

function shapeHit(type,dx,dy,size,angle,stretch) {
  const cosine=Math.cos(angle),sine=Math.sin(angle),x=dx*cosine+dy*sine,y=-dx*sine+dy*cosine;
  const r=Math.max(0.45,size/2);
  if(type==='circle') return Math.hypot(x/r,y/r)<1;
  if(type==='blob') {
    const theta=Math.atan2(y,x),edge=0.88+0.12*Math.sin(theta*3+0.7)+0.06*Math.sin(theta*5-1.3);
    return Math.hypot(x/r,y/r)<edge;
  }
  if(type==='diamond') {
    const aspect=Math.max(0.65,Math.min(1.6,stretch/Math.max(size,0.75)));
    return Math.abs(x)/(r*aspect)+Math.abs(y)/(r/aspect)<1.65;
  }
  if(type==='star') return Math.abs(x)<r*0.32&&Math.abs(y)<r*1.65 || Math.abs(y)<r*0.32&&Math.abs(x)<r*1.65 || Math.abs(x-y)<r*0.36&&Math.abs(x)<r || Math.abs(x+y)<r*0.36&&Math.abs(x)<r;
  if(type==='ring') return Math.abs(Math.hypot(x,y)-r*0.8)<0.8;
  if(type==='streak'||type==='spark') {
    const length=Math.max(size*1.5,stretch);
    return Math.abs(y)<Math.max(0.6,size*0.42)&&x>-length&&x<r*0.25;
  }
  return Math.abs(x)<=r&&Math.abs(y)<=r;
}

function paintParticle(heat,coverage,width,height,particle,blend='normal') {
  const {x,y,size,angle,stretch,alpha,heatValue,trailFade=1,type='pixel'}=particle;
  const extent=type==='spark'||type==='streak'?Math.max(size*1.5,stretch):Math.max(size,stretch)/2;
  const radius=Math.max(1,Math.ceil(extent+1));
  if(x-radius<0||y-radius<0||x+radius>=width||y+radius>=height) return;
  for(let py=Math.max(0,Math.floor(y-radius));py<Math.min(height,Math.ceil(y+radius+1));py++) {
    for(let px=Math.max(0,Math.floor(x-radius));px<Math.min(width,Math.ceil(x+radius+1));px++) {
      if(!shapeHit(type,px+0.5-x,py+0.5-y,size,angle,stretch)) continue;
      const i=py*width+px, a=clamp(alpha*trailFade);
      coverage[i]=blend==='add'?Math.min(1,coverage[i]+a):Math.max(coverage[i],a);
      heat[i]=blend==='add'?Math.min(1,heat[i]+heatValue*a):Math.max(heat[i],heatValue*a);
    }
  }
}

function* spawnEvents(emitter,frames,seed,currentFrame,loop) {
  const window=emitter.window??[0,1];
  const life=boundedLife(emitter.life),parentMaxLife=Math.max(...life);
  const childMaxLife=emitter.sub?Math.max(...boundedLife(emitter.sub.emitter?.life??[2,4])):0;
  const maxLife=parentMaxLife+childMaxLife;
  const activeAt=eventFrame=>{
    const age=loop?positiveMod(currentFrame-eventFrame,frames):currentFrame-eventFrame;
    return age>=0&&age<maxLife;
  };
  for(let frame=0;frame<frames;frame++) {
    const time=frames===1?0:frame/(frames-1);
    if(time<window[0]||time>window[1]) continue;
    if(!activeAt(frame)) continue;
    const rng=mulberry32(hash(seed,'rate',frame));
    const amount=boundedNumber(emitter.rate,0,0,200),count=Math.floor(amount)+(rng()<amount%1?1:0);
    for(let j=0;j<count;j++) yield {frame,index:j};
  }
  const bursts=Array.isArray(emitter.burst)?emitter.burst.slice(0,120):[];
  for(const [burstIndex,burst] of bursts.entries()) {
    if(!burst||typeof burst!=='object') continue;
    const at=boundedNumber(burst.at,0,0,1),frame=Math.round(at*(frames-1));
    if(!activeAt(frame)) continue;
    const count=boundedCount(burst.count,1,1,20000);
    for(let j=0;j<count;j++) yield {frame,index:j,burstIndex};
  }
}

function particleAt(emitter,origin,seed,age,life,width,height) {
  const rng=mulberry32(seed),baseSize=range(emitter.size??[2,2],rng);
  const size=baseSize*(1+(rng()*2-1)*(emitter.sizeJitter??0));
  let angle=(emitter.direction??0)+(rng()*2-1)*(emitter.spread??0);
  if(emitter.radial) angle=Math.atan2(origin.y-origin.cy,origin.x-origin.cx)*180/Math.PI+(rng()*2-1)*(emitter.spread??180);
  if(origin.cone) angle=(emitter.shape.angle??emitter.direction??0)+(rng()*2-1)*(emitter.shape.spread??emitter.spread??24);
  angle=(angle+(emitter.spin??0)*age)*Math.PI/180;
  const speed=range(emitter.speed??[1,1],mulberry32(hash(seed,'speed')));
  const drag=emitter.drag??0,travel=drag>0.0001?(1-Math.pow(1-drag,age))/drag:age;
  let x=origin.x+Math.cos(angle)*speed*travel+(emitter.gravity?.x??0)*age*age*0.5;
  let y=origin.y+Math.sin(angle)*speed*travel+(emitter.gravity?.y??0)*age*age*0.5;
  if(emitter.turbulence?.strength) {
    const c=curlNoise(x/(emitter.turbulence.scale??8),y/(emitter.turbulence.scale??8),hash(seed,'curl'),1);
    x+=c.x*emitter.turbulence.strength*age*0.35;
    y+=c.y*emitter.turbulence.strength*age*0.35;
  }
  const t=clamp(age/Math.max(1,life-1)),alpha=range(emitter.alpha??[1,0],()=>t),heatValue=range(emitter.heat??[0.45,0.9],()=>t);
  return {x,y,size:Math.max(1,size*(1+t*(emitter.size?.[1]/Math.max(0.1,emitter.size?.[0])-1||0))),angle,stretch:(emitter.stretch??1)*speed,alpha,heatValue,type:emitter.particle??'pixel'};
}

function renderChild(heat,coverage,width,height,emitter,parent,seed,age,life,blend) {
  const count=boundedCount(emitter.sub?.count,1,0,20000);
  let rendered=0;
  for(let j=0;j<count;j++) {
    const sub=emitter.sub.emitter,rng=mulberry32(hash(seed,'sub',j));
    const childLife=range(boundedLife(sub.life??[2,4]),rng);
    if(age>=childLife) continue;
    const origin={x:parent.x,y:parent.y,cx:parent.x,cy:parent.y};
    const particle=particleAt({...sub,shape:{type:'point',x:0.5,y:0.5}},origin,hash(seed,j),age,childLife,width,height);
    paintParticle(heat,coverage,width,height,particle,blend);
    rendered++;
  }
  return rendered;
}

export function rasterizeEmitter(heat,coverage,width,height,spec,emitter,frame,layerIndex,emitterIndex,blend='normal',startingCount=0) {
  const events=spawnEvents(emitter,spec.frames,hash(spec.seed,layerIndex,emitterIndex),frame,spec.loop);
  let live=startingCount;
  for(const event of events) {
    const seed=hash(spec.seed,layerIndex,emitterIndex,event.frame,event.index,event.burstIndex??-1);
    const rng=mulberry32(seed),life=range(boundedLife(emitter.life),rng);
    const origin=originFor(emitter.shape??{type:'point',x:0.5,y:0.5},width,height,rng);
    const loop=spec.loop;
    let age=loop?positiveMod(frame-event.frame,spec.frames):frame-event.frame;
    if(!loop&&age<0) continue;
    for(;age<life;age+=loop?spec.frames:life+1) {
      if(++live>20000) { const error=new Error('VFX layer exceeds 20,000 live particles in a frame.');error.code='LIMIT_EXCEEDED';throw error; }
      const particle=particleAt(emitter,origin,seed,age,life,width,height);
      const trail=Math.max(0,Math.min(8,emitter.trail??0));
      for(let j=trail;j>=0;j--) {
        const past=Math.max(0,age-j*0.65),p=particleAt(emitter,origin,seed,past,life,width,height);
        paintParticle(heat,coverage,width,height,{...p,trailFade:1-j/(trail+1)},blend);
      }
    }
    if(emitter.sub) {
      const deathFrame=event.frame+Math.floor(life),parent=particleAt(emitter,origin,seed,Math.floor(life),life,width,height);
      const childLife=Math.max(...boundedLife(emitter.sub.emitter.life??[2,4]));
      let childAge=spec.loop?positiveMod(frame-deathFrame,spec.frames):frame-deathFrame;
      if(childAge>=0) for(;childAge<childLife;childAge+=spec.loop?spec.frames:childLife+1) {
        live+=renderChild(heat,coverage,width,height,emitter,parent,seed,childAge,life,blend);
        if(live>20000) { const error=new Error('VFX layer exceeds 20,000 live particles in a frame.');error.code='LIMIT_EXCEEDED';throw error; }
      }
    }
  }
  return live;
}
