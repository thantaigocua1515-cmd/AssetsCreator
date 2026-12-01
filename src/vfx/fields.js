import { fbm2, valueNoise2 } from './random.js';

const clamp = value => Math.max(0,Math.min(1,value));
const boundedCount=(value,fallback,min,max)=>Math.max(min,Math.min(max,Number.isFinite(value)?Math.floor(value):fallback));
const smooth = (a,b,value) => {
  const t=clamp((value-a)/(b-a));
  return t*t*(3-2*t);
};
const inside = (edge,soft,value) => 1-smooth(edge-soft,edge+soft,value);
const wrapAngle = angle => ((angle+Math.PI*3)%(Math.PI*2))-Math.PI;
function segmentDistance(x,y,x0,y0,x1,y1) {
  const dx=x1-x0,dy=y1-y0;
  const t=clamp(((x-x0)*dx+(y-y0)*dy)/Math.max(1e-6,dx*dx+dy*dy));
  return Math.hypot(x-(x0+dx*t),y-(y0+dy*t));
}

export const fieldTypes = ['shockwave','flash','lightning','beam','slash','fire','smoke','vortex','shield','aura','pillar','circle-glyph','splash'];
export const fieldDefaults = {
  shockwave:{radius:0.42,thickness:0.035,distort:0.16},
  flash:{radius:0.2,distort:0.16},
  lightning:{angle:90,length:1.55,width:0.018,branches:4},
  beam:{angle:0,length:0.9,width:0.05,core:0.018},
  slash:{radius:0.36,thickness:0.035,angle:-55,sweep:125,distort:0.13},
  fire:{radius:0.3,height:0.7,distort:0.2},
  smoke:{radius:0.31,height:0.68,distort:0.2},
  vortex:{radius:0.38,arms:3,distort:0.1},
  shield:{radius:0.39,thickness:0.024,distort:0.1},
  aura:{radius:0.32,thickness:0.025,distort:0.12},
  pillar:{radius:0.08,height:0.88,distort:0.18},
  'circle-glyph':{radius:0.34,thickness:0.022,marks:8,distort:0.08},
  splash:{radius:0.37,drops:7,distort:0.18},
};

export function sampleField(field,px,py,time,context) {
  const {width,height,seed,loop}=context;
  const base=Math.min(width,height), x=px-field.x*width, y=py-field.y*height;
  const dx=x/base, dy=y/base, t=loop ? ((time%1)+1)%1 : clamp(time);
  const [start,end]=field.window || [0,1];
  if (t<start || t>end) return null;
  const local=clamp((t-start)/Math.max(0.001,end-start));
  const env=loop?1:(local<0.08?0.32+0.68*smooth(0,0.2,local):1-smooth(0.78,1,local));
  const id=field.seed ?? seed;
  const phase=loop?t*Math.PI*2:local*Math.PI*2;
  const flow=loop?phase:local*2.4;
  const n=fbm2(dx*5+Math.sin(phase)*0.3,dy*5+Math.cos(phase)*0.3,id);
  const distort=field.distort ?? fieldDefaults[field.type]?.distort ?? 0.1;
  const radius=field.radius ?? 0.35;
  let mask=0,heat=field.heat ?? 0.78;
  switch(field.type) {
    case 'shockwave': {
      const r=radius*(0.08+0.92*smooth(0,0.72,local));
      const d=Math.hypot(dx,dy),angle=Math.atan2(dy,dx);
      const rough=1+fbm2(Math.cos(angle)*3+Math.sin(phase)*0.3,Math.sin(angle)*3+Math.cos(phase)*0.3,id)*distort;
      const late=smooth(0.68,1,local),thickness=(field.thickness??0.035)*(1-late*0.72);
      const band=Math.abs(d-r*rough-Math.sin(angle*5+id)*0.008);
      const gaps=valueNoise2(Math.cos(angle)*4+phase*0.08,Math.sin(angle)*4,id);
      const broken=1-smooth(0.36-late*0.42,0.72-late*0.42,gaps);
      mask=inside(thickness,0.007,band)*env*(1-broken*late*0.85);
      heat=clamp(0.48+0.22*(1-band/Math.max(0.01,thickness))+0.1*(1-local)); break;
    }
    case 'flash': {
      const charge=field.mode==='charge',r=radius*(charge?0.08+0.92*smooth(0,0.78,local):0.35+0.65*smooth(0,0.38,local));
      const d=Math.hypot(dx*1.08,dy*0.94),angle=Math.atan2(dy,dx);
      const edge=r*(0.9+fbm2(dx*12+flow,dy*11-flow,id)*distort);
      const impact=1-smooth(0.03,0.2,Math.abs(local-0.16));
      if(field.mode==='star') {
        const ray=1-smooth(0.13,0.34,Math.abs(Math.sin(angle*4+Math.PI/4)));
        const burstEnv=local<0.1?1:env;
        mask=Math.max(inside(edge*0.34,0.025,d),inside(edge,0.025,d)*ray)*burstEnv*(1-smooth(0.06,0.2,local)*0.75);
        heat=clamp(d<edge*0.36?1:0.76+0.2*ray);
      } else {
        mask=inside(edge,0.035,d)*env*(1-smooth(0.34,charge?1:0.8,local)*(charge?0.38:0.58));
        heat=clamp(0.43+0.42*(1-d/Math.max(0.01,edge))+0.16*impact+(charge&&local>0.78?0.18:0));
      }
      break;
    }
    case 'lightning': {
      const angle=(field.angle ?? 90)*Math.PI/180;
      const u=dx*Math.cos(angle)+dy*Math.sin(angle), v=-dx*Math.sin(angle)+dy*Math.cos(angle);
      const length=field.length??1.55,width=field.width??0.025,segments=boundedCount(field.segments,12,2,32);
      const along=clamp((u+length/2)/length),slot=along*segments,segment=Math.min(segments-1,Math.floor(slot));
      const at=slot-segment;
      const jitter=index=>valueNoise2(index*0.73,id*0.001,id+17)*0.13;
      const center=jitter(segment)+(jitter(segment+1)-jitter(segment))*at+Math.sin(flow*2+segment)*0.004;
      let bolt=inside(width,0.006,Math.abs(v-center))*inside(length/2,0.04,Math.abs(u));
      let branches=0;
      const count=boundedCount(field.branches,4,0,32);
      for(let i=0;i<count;i++) {
        const branchU=-length*0.32+(i+1)*length/(count+1);
        const branchSlot=clamp((branchU+length/2)/length)*segments,branchSegment=Math.min(segments-1,Math.floor(branchSlot));
        const branchT=branchSlot-branchSegment;
        const branchV=jitter(branchSegment)+(jitter(branchSegment+1)-jitter(branchSegment))*branchT;
        const side=i%2?1:-1,branchLength=length*(0.12+(i%3)*0.035);
        const distance=segmentDistance(u,v,branchU,branchV,branchU+side*branchLength,branchV+side*(0.08+(i%2)*0.025));
        branches=Math.max(branches,inside(width*0.72,0.006,distance));
      }
      const afterglow=0.52+0.28*Math.max(0,Math.sin(local*31+id)*Math.sin(local*9+1));
      mask=Math.max(bolt,branches*0.8)*env*afterglow;
      heat=clamp(bolt>0.45?0.96:0.7); break;
    }
    case 'beam': {
      const angle=(field.angle ?? 0)*Math.PI/180;
      const u=dx*Math.cos(angle)+dy*Math.sin(angle), v=-dx*Math.sin(angle)+dy*Math.cos(angle);
      const len=(field.length??0.9)*(0.88+0.12*smooth(0,0.3,local));
      const wobble=fbm2(u*5+flow,phase+id*0.001,id)*0.018;
      const taper=0.35+0.65*Math.sin(Math.PI*clamp((u+len/2)/len));
      const body=inside((field.width??0.05)*taper,0.012,Math.abs(v-wobble))*inside(len/2,0.035,Math.abs(u));
      const core=inside(field.core??0.018,0.007,Math.abs(v-wobble))*inside(len/2,0.035,Math.abs(u));
      const fleck=valueNoise2(u*38+flow,v*38,id)>0.78?0.35:1;
      mask=Math.max(body*0.72,core)*env*fleck;
      heat=core>0.4?0.92:0.64; break;
    }
    case 'slash': {
      const angle=Math.atan2(dy,dx)*180/Math.PI;
      const sweep=field.sweep??125,startAngle=(field.angle??-55)+(loop?phase*40:local*35);
      const delta=wrapAngle((angle-startAngle)*Math.PI/180)*180/Math.PI;
      const d=Math.hypot(dx,dy),r=radius*(0.72+0.28*smooth(0,0.5,local));
      const rough=1+fbm2(dx*12+flow,dy*12-flow,id)*distort;
      const centerLine=inside(field.thickness??0.035,0.009,Math.abs(d-r*rough));
      const angular=inside(sweep/2,8,Math.abs(delta));
      const notches=valueNoise2(angle*2+flow,id*0.001,id)>0.9?0.35:1;
      mask=centerLine*angular*env*notches;
      heat=0.58+0.28*(1-local); break;
    }
    case 'fire': {
      if(field.mode==='blast'||field.mode==='orb') {
        const growth=field.mode==='orb'?0.82+0.08*Math.sin(phase):smooth(0,0.42,local);
        const decay=field.mode==='orb'?0:smooth(0.58,1,local);
        const r=radius*(field.mode==='orb'?growth:0.08+0.92*growth)*(1-decay*0.34);
        const d=Math.hypot(dx,dy),noise=fbm2(dx*9+Math.sin(phase)*0.25,dy*9+Math.cos(phase)*0.25,id);
        const edge=r*(0.86+noise*0.24),impact=field.mode==='orb'?0:1-smooth(0.02,0.14,Math.abs(local-0.16));
        const fragments=valueNoise2(dx*21+flow,dy*21-flow,id);
        const breakup=smooth(0.55,0.92,local)*smooth(-0.05,0.5,fragments);
        mask=inside(edge,0.045,d)*env*(1-breakup*0.78);
        heat=clamp(0.34+0.42*(1-d/Math.max(0.01,edge))+impact*0.13);
      } else {
        const h=field.height??0.7,along=clamp((dy+h*0.5)/h),count=boundedCount(field.tongues,5,1,16);
        let flame=0,hotCore=0;
        for(let i=0;i<count;i++) {
          const rank=count===1?0:i/(count-1)-0.5,localNoise=valueNoise2(i*1.7,dy*7-flow,id+i);
          const top=0.06+0.2*(0.5+0.5*valueNoise2(i*2,id,id+31));
          if(along<top) continue;
          const center=rank*radius*0.8*(0.35+0.65*along)+localNoise*radius*0.08*(1-along);
          const tongueWidth=radius*(0.015+0.31*along)*(0.72+0.28*valueNoise2(i*2,flow,id+11));
          const taper=inside(tongueWidth,0.012,Math.abs(dx-center));
          const lobe=inside(h*0.5,0.025,Math.abs(dy))*smooth(top,top+0.13,along);
          flame=Math.max(flame,taper*lobe);
        }
        const core=inside(radius*0.14,0.012,Math.abs(dx))*inside(h*0.12,0.02,Math.abs(dy-h*0.37));
        hotCore=core*(along>0.76?1:0);
        mask=Math.max(flame,hotCore)*env;
        heat=clamp(0.34+0.43*along+0.17*(hotCore>0.35?1:0)+n*0.025);
      }
      break;
    }
    case 'smoke': {
      const h=field.height??0.68;
      let best=0,shading=0;
      for(let i=0;i<5;i++) {
        const birth=i*0.1;
        if(!loop&&local<birth) continue;
        const age=loop?(local+i*0.18)%1:clamp((local-birth)/0.72);
        const cx=Math.sin(phase*0.8+i*2.1+id)*radius*0.22+(i-2)*radius*0.08;
        const cy=h*0.22-age*h*0.5-i*h*0.018;
        const puffRadius=radius*(0.22+i*0.025+0.13*age);
        const puffNoise=fbm2((dx-cx)*12+flow*0.22,(dy-cy)*12-flow*0.18,id+i);
        const d=Math.hypot((dx-cx)*0.94,(dy-cy)*1.05);
        const puff=inside(puffRadius*(0.82+puffNoise*0.26),0.035,d);
        const pores=clamp(0.78+valueNoise2(dx*22+flow,dy*22-flow,id+i)*0.52);
        const fade=loop?1:1-smooth(0.76,1,age);
        const value=puff*pores*fade;
        if(value>best) {
          best=value;
          const litTop=clamp((cy+puffRadius-dy)/(2*puffRadius));
          shading=0.2+0.56*litTop;
        }
      }
      mask=best*env; heat=shading||0.34; break;
    }
    case 'vortex': {
      const r=Math.hypot(dx,dy),angle=Math.atan2(dy,dx),arms=boundedCount(field.arms,3,1,32);
      const twist=angle*arms-Math.log(r+0.04)*3.6+phase*0.55;
      const arm=inside(0.08,0.045,Math.abs(Math.sin(twist+n*0.15)));
      const edge=inside(radius,0.045,r),center=smooth(field.innerRadius??0.09,(field.innerRadius??0.09)+0.04,r);
      const gaps=valueNoise2(Math.cos(angle)*5+flow,Math.sin(angle)*5-flow,id)>0.78?0.35:1;
      mask=arm*edge*center*gaps*env;
      heat=0.5+0.28*(1-r/Math.max(radius,0.01)); break;
    }
    case 'shield': {
      const r=Math.hypot(dx*0.92,dy),angle=Math.atan2(dy,dx);
      const rough=1+fbm2(dx*8+flow,dy*8-flow,id)*distort;
      const band=Math.abs(r-radius*rough),thickness=field.thickness??0.024;
      const bottom= Math.abs(wrapAngle(angle-Math.PI/2));
      const gap=smooth(0.24,0.37,bottom);
      const rim=inside(thickness,0.008,band)*gap;
      const highlight=1-smooth(0.42,0.58,Math.abs(wrapAngle(angle+Math.PI/2)));
      const dots=valueNoise2(dx*48+id,dy*48-flow,id)>0.79&&r<radius-thickness*1.4?0.28:0;
      mask=Math.max(rim,dots)*env;
      heat=rim>0.7?0.58+0.27*highlight:0.36; break;
    }
    case 'aura': {
      const h=field.height??0.76,streamWidth=field.thickness??0.025;
      if(field.mode==='tongues') {
        const along=clamp((dy+h*0.5)/h);
        for(const side of [-1,1]) for(let i=-1;i<=1;i++) {
          const rank=i/1.7,noise=valueNoise2(i*1.7,dy*9-flow,id+side);
          const center=side*radius*0.68+rank*radius*0.2*along+noise*radius*0.08*(1-along);
          const width=streamWidth*(0.12+0.88*along)*(0.78+0.22*valueNoise2(i,flow,id));
          const top=0.12+0.12*valueNoise2(i,side,id+8);
          const tongue=inside(width,0.008,Math.abs(dx-center))*inside(h*0.5,0.025,Math.abs(dy))*smooth(top,top+0.12,along);
          mask=Math.max(mask,tongue);
        }
        heat=clamp(0.38+0.48*along+n*0.035);
      } else {
        for(const side of [-1,1]) {
          const noise=valueNoise2(dy*8+flow,side*2,id);
          const center=side*radius*0.68+Math.sin(dy*17+phase*0.7+side)*radius*0.1+noise*radius*0.08;
          const width=streamWidth*(0.56+0.44*(0.5+0.5*Math.sin(dy*23+phase*1.3+side)));
          const strands=inside(width,0.009,Math.abs(dx-center))*inside(h*0.5,0.03,Math.abs(dy));
          const flicker=0.42+0.58*(0.5+0.5*Math.sin(dy*27+phase*1.1+side*2));
          mask=Math.max(mask,strands*flicker);
        }
        heat=clamp(0.38+0.28*(0.5+dy)+n*0.04);
      }
      const topFleck=valueNoise2(dx*24+flow,dy*24-flow,id)>0.86&&dy<-h*0.3?0.25:0;
      mask=Math.max(mask,topFleck)*env;
      break;
    }
    case 'pillar': {
      const h=(field.height??0.88)*(field.mode==='teleport'?0.42+0.58*smooth(0,0.5,local):1);
      const vertical=inside(h/2,0.025,Math.abs(dy));
      const along=clamp((dy+h/2)/h);
      const pinch=field.mode==='teleport'?1-0.92*Math.exp(-Math.pow((local-0.52)/0.11,2)):1;
      const sway=fbm2(dy*7+flow,phase+id,id)*radius*0.22;
      const bodyWidth=radius*(0.16+0.84*along)*pinch;
      const body=inside(bodyWidth,0.012,Math.abs(dx-sway))*vertical;
      const sideDither=valueNoise2(dx*40+flow,dy*32-flow,id)>0.88?0.24:0;
      const core=inside(radius*0.22*pinch,0.006,Math.abs(dx-sway))*vertical;
      mask=Math.max(body,sideDither*inside(radius*1.55,0.08,Math.abs(dx-sway)))*env;
      if(field.mode==='teleport'&&local>0.78) mask=Math.max(mask,inside(radius*0.34,0.02,Math.hypot(dx,dy))*smooth(0.78,0.9,local)*env);
      heat=clamp(0.42+0.25*along+0.28*(core>0.5?1:0)); break;
    }
    case 'circle-glyph': {
      const r=Math.hypot(dx,dy),angle=Math.atan2(dy,dx),marks=boundedCount(field.marks,8,1,32);
      const rough=1+fbm2(dx*10+flow,dy*10-flow,id)*distort;
      const dr=Math.abs(r-radius*rough),thickness=field.thickness??0.022;
      const rim=inside(thickness,0.007,dr);
      const inner=inside(thickness*0.64,0.006,Math.abs(r-(radius*rough-thickness*1.25)));
      if(field.mode==='highlight') {
        const arc=1-smooth(0.2,0.42,Math.abs(wrapAngle(angle-phase+id*0.001)));
        mask=inside(thickness*1.8,0.012,dr)*arc*env;
        heat=1;
        break;
      }
      if(field.mode==='ripple') {
        const waveRadius=radius*(0.12+0.78*local),fade=Math.sin(Math.PI*local);
        mask=inside(thickness*(1-local*0.5),0.008,Math.abs(r-waveRadius))*fade*env;
        heat=0.76+0.18*fade;
        break;
      }
      if(field.mode==='haze') {
        const sparse=valueNoise2(dx*44+id,dy*44-flow,id)>0.88?0.19:0;
        mask=sparse*inside(radius*0.88,0.06,r)*env;
        heat=0.52;
        break;
      }
      const slot=angle*marks/(Math.PI*2)+phase*0.07,nearest=Math.round(slot);
      const angular=Math.abs(slot-nearest),tick=inside(0.11,0.055,angular)*inside(0.055,0.012,Math.abs(r-radius));
      const runeNoise=valueNoise2(nearest*1.3,flow,id);
      const rune=(nearest%2===0&&runeNoise>0.05)?tick:tick*0.35;
      const tickAngle=(nearest-phase*0.07)*Math.PI*2/marks;
      const hotTick=inside(0.014,0.006,Math.hypot(dx-Math.cos(tickAngle)*radius,dy-Math.sin(tickAngle)*radius))*rune;
      mask=Math.max(rim,inner*0.85,rune)*env;
      heat=inner>0.5?0.42:hotTick>0.5?1:rune>0.5?0.72:0.82; break;
    }
    case 'splash': {
      if(field.mode==='crystal'||field.mode==='shards') {
        const count=field.mode==='crystal'?6:8,reach=radius*(field.mode==='crystal'?0.52:0.12+0.42*smooth(0,0.7,local));
        for(let i=0;i<count;i++) {
          const angle=i*Math.PI*2/count+(field.mode==='shards'?i*0.07:0);
          const cx=Math.cos(angle)*reach*(field.mode==='crystal'?0.84:0.62),cy=Math.sin(angle)*reach*(field.mode==='crystal'?0.84:0.62);
          const shardAngle=angle+(field.mode==='crystal'?(i%2?0.75:-0.75):0);
          const rx=dx-cx,ry=dy-cy,u=rx*Math.cos(shardAngle)+ry*Math.sin(shardAngle),v=-rx*Math.sin(shardAngle)+ry*Math.cos(shardAngle);
          const length=radius*(field.mode==='crystal'?0.15:0.2),width=length*0.34;
          const shard=inside(1,0.08,Math.abs(u)/length+Math.abs(v)/width);
          const facet=inside(width*0.16,0.006,Math.abs(v-u*0.2));
          mask=Math.max(mask,shard*(facet>0.1?0.72:1));
        }
        const center=inside(radius*0.12,0.02,Math.hypot(dx,dy));
        mask=Math.max(mask,center*0.6)*env;
        heat=0.58+0.21*(1-Math.min(1,Math.hypot(dx,dy)/Math.max(radius,0.01)));
      } else if(field.mode==='blood') {
        const floor=field.floor??radius*0.16;
        for(let i=-2;i<=2;i++) {
          const cx=i*radius*0.26+valueNoise2(i,flow,id)*radius*0.08;
          const rx=radius*(0.13+0.02*(i%2)),ry=radius*(0.08+(i%2)*0.01);
          const d=Math.hypot((dx-cx)/rx,(dy-floor)/ry);
          const puddle=inside(1,0.18,d);
          mask=Math.max(mask,puddle);
        }
        const drops=boundedCount(field.drops,7,1,32),fall=smooth(0.12,0.9,local);
        for(let i=0;i<drops;i++) {
          const seedX=valueNoise2(i*1.7,id,id+13);
          const x0=(seedX-0.5)*radius*1.7,y0=-radius*(0.32+0.13*(i%3));
          const dropY=y0+fall*(floor-y0)-Math.sin(Math.PI*fall)*radius*(0.1+(i%3)*0.03);
          const dropX=x0+valueNoise2(i,flow,id+21)*radius*0.08;
          const dropRadius=radius*(0.045+0.02*(i%2));
          mask=Math.max(mask,inside(dropRadius,0.01,Math.hypot(dx-dropX,dy-dropY)));
        }
        mask*=env;
        heat=clamp(0.42+0.27*(0.5-dy)+0.08*(1-local));
      } else {
        const rise=smooth(0,0.38,local),fall=smooth(0.55,1,local),h=field.height??radius*1.15;
        const body=inside(radius*0.34,0.04,Math.abs(dx))*inside(h*0.14,0.025,Math.abs(dy-h*0.1));
        let arcs=0,droplets=0;
        for(const side of [-1,1]) {
          const u=Math.abs(dx)/Math.max(radius,0.01);
          if(u<=1) {
            const curve=-h*0.82*Math.sin(Math.PI*u)*rise+h*0.38*fall;
            const noise=fbm2(dx*13+flow,dy*13-flow,id);
            const crown=inside(h*0.035,0.012,Math.abs(dy-curve-noise*h*0.035))*inside(radius,0.04,Math.abs(dx));
            arcs=Math.max(arcs,crown);
            const beadX=side*radius*(0.24+0.58*u),beadY=curve-h*0.06;
            droplets=Math.max(droplets,inside(radius*0.035,0.012,Math.hypot(dx-beadX,dy-beadY))*smooth(0.12,0.28,local));
          }
        }
        mask=Math.max(body,arcs,droplets)*env*(1-smooth(0.76,1,local)*0.8);
        heat=clamp(0.42+0.3*(1-Math.abs(dy)/Math.max(h,0.01))+0.05*n);
      }
      break;
    }
  }
  if (mask<=0.02) return null;
  return {heat:clamp(heat),coverage:clamp(mask*(field.opacity ?? 1))};
}
