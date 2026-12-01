import { fbm2, valueNoise2 } from './random.js';

const clamp = value => Math.max(0,Math.min(1,value));
const smooth = (a,b,value) => {
  const t=clamp((value-a)/(b-a));
  return t*t*(3-2*t);
};
const inside = (edge,soft,value) => 1-smooth(edge-soft,edge+soft,value);

export const fieldTypes = ['shockwave','flash','lightning','beam','slash','fire','smoke','vortex','shield','aura','pillar','circle-glyph','splash'];
export const fieldDefaults = {
  shockwave:{radius:0.48,thickness:0.065,distort:0.12},
  flash:{radius:0.34,distort:0.08},
  lightning:{angle:90,length:0.82,width:0.025,branches:3},
  beam:{angle:0,length:0.85,width:0.09,core:0.025},
  slash:{radius:0.36,thickness:0.075,angle:-55,sweep:125,distort:0.1},
  fire:{radius:0.3,height:0.7,distort:0.18},
  smoke:{radius:0.31,height:0.68,distort:0.14},
  vortex:{radius:0.38,arms:3,distort:0.12},
  shield:{radius:0.39,thickness:0.065,distort:0.08},
  aura:{radius:0.38,thickness:0.06,distort:0.08},
  pillar:{radius:0.23,height:0.88,distort:0.14},
  'circle-glyph':{radius:0.34,thickness:0.045,marks:8,distort:0.04},
  splash:{radius:0.37,drops:7,distort:0.14},
};

export function sampleField(field,px,py,time,context) {
  const {width,height,seed,loop}=context;
  const base=Math.min(width,height), x=px-field.x*width, y=py-field.y*height;
  const dx=x/base, dy=y/base, t=loop ? ((time%1)+1)%1 : clamp(time);
  const [start,end]=field.window || [0,1];
  if (t<start || t>end) return null;
  const local=clamp((t-start)/Math.max(0.001,end-start));
  const env=clamp(Math.min(local*8+0.35,(1-local)*5+0.4));
  const id=field.seed ?? seed;
  const phase=loop ? Math.sin(t*Math.PI*2) : t;
  const n=fbm2(dx*4+id*0.0001,dy*4-phase*0.8,id);
  const distort=field.distort ?? fieldDefaults[field.type]?.distort ?? 0.1;
  const rough=1+n*distort;
  const radius=field.radius ?? 0.35;
  let mask=0,heat=field.heat ?? 0.78;
  switch(field.type) {
    case 'shockwave': {
      const r=radius*(0.09+0.91*local);
      const d=Math.hypot(dx,dy);
      const band=Math.abs(d-r*rough);
      mask=inside((field.thickness ?? 0.065)*(1-local*0.38),0.025,band)*env;
      heat=clamp(0.48+0.32*(1-band/Math.max(0.01,(field.thickness ?? 0.065)*(1-local*0.38)))+0.2*(1-local)); break;
    }
    case 'flash': {
      const r=radius*(0.12+0.88*local);
      const d=Math.hypot(dx*1.03,dy*0.94);
      const rays=Math.abs(Math.sin(Math.atan2(dy,dx)*9+n*1.7))*0.1;
      mask=inside(r*rough+rays,0.05,d)*(1-smooth(0.2,1,local)*0.72)*env;
      heat=clamp((0.48+0.52*(1-d/Math.max(0.01,r*rough+rays)))*(0.88+0.12*(1-local))); break;
    }
    case 'lightning': {
      const angle=(field.angle ?? 90)*Math.PI/180;
      const u=dx*Math.cos(angle)+dy*Math.sin(angle), v=-dx*Math.sin(angle)+dy*Math.cos(angle);
      const length=field.length ?? 0.82, width=field.width ?? 0.025;
      const jag=valueNoise2(u*15+id*0.01,phase*4,id)*0.18;
      const core=inside(width,0.012,Math.abs(v-jag))*inside(length/2,0.08,Math.abs(u));
      let branches=0;
      const count=field.branches ?? 3;
      for(let i=0;i<count;i++) {
        const at=-length*0.34+(i+1)*length/(count+1), side=(i%2?1:-1)*(0.1+(i%3)*0.035);
        const branch=inside(0.012,0.018,Math.hypot(u-at,v-side))*inside(0.16,0.08,Math.hypot(u-at,v-side));
        branches=Math.max(branches,branch);
      }
      mask=Math.max(core,branches*0.8)*env; heat=0.96; break;
    }
    case 'beam': {
      const angle=(field.angle ?? 0)*Math.PI/180;
      const u=dx*Math.cos(angle)+dy*Math.sin(angle), v=-dx*Math.sin(angle)+dy*Math.cos(angle);
      const len=(field.length ?? 0.85)*(0.45+0.55*local);
      const wobble=n*0.025+Math.sin(u*17+phase*4)*0.015;
      const body=inside(field.width ?? 0.09,0.035,Math.abs(v-wobble))*inside(len/2,0.08,Math.abs(u));
      const heart=inside(field.core ?? 0.025,0.018,Math.abs(v-wobble))*inside(len/2,0.08,Math.abs(u));
      mask=Math.max(body*0.78,heart)*env; heat=heart?1:0.68; break;
    }
    case 'slash': {
      const angle=Math.atan2(dy,dx)*180/Math.PI;
      const sweep=field.sweep ?? 125, startAngle=(field.angle ?? -55)+(loop?phase*360:local*35);
      let delta=((angle-startAngle+540)%360)-180;
      const d=Math.hypot(dx,dy), r=radius*(0.7+0.3*local);
      mask=inside((field.thickness ?? 0.075),0.03,Math.abs(d-r*rough))*inside(sweep/2,12,Math.abs(delta))*env;
      heat=0.62+0.35*(1-local); break;
    }
    case 'fire': {
      const h=field.height ?? 0.7, rise=dy+local*0.08, along=clamp((rise+h*0.5)/h);
      const sway=(valueNoise2(dx*8+phase*2,dy*5,id)-0.5)*distort;
      const tongue=Math.sin(dx*18+phase*3+n*3)*0.065+Math.sin(dx*9-phase*2)*0.035;
      const width=Math.min(0.44,radius*(0.16+0.84*along)+tongue*along+sway);
      mask=inside(width,0.04,Math.abs(dx))*inside(h/2,0.08,Math.abs(rise))*env;
      heat=0.44+0.54*along; break;
    }
    case 'smoke': {
      const rise=dy+(field.height ?? 0.68)*(0.42-local*0.4);
      let puff=0;
      for(let i=0;i<4;i++) {
        const cy=0.22-i*0.14, cx=Math.sin(phase*2+i*1.8+id)*0.12;
        const d=Math.hypot(dx-cx,rise-cy);
        puff=Math.max(puff,inside(radius*(0.44+i*0.08)*(1+n*distort),0.045,d)*(1-i*0.1));
      }
      mask=puff*env; heat=0.28+0.24*(1-local); break;
    }
    case 'vortex': {
      const r=Math.hypot(dx,dy), angle=Math.atan2(dy,dx);
      const arms=field.arms ?? 3, twist=angle*arms-r*20+phase*2;
      const band=Math.abs(Math.sin(twist+n*1.5));
      mask=inside(0.31,0.17,band)*inside(radius,0.09,r)*env;
      heat=0.45+0.4*(1-r/Math.max(radius,0.01)); break;
    }
    case 'shield': {
      const r=Math.hypot(dx*0.9,dy), angle=Math.atan2(dy,dx);
      const open=Math.abs(((angle*180/Math.PI+90+540)%360)-180);
      mask=inside(0.065,0.026,Math.abs(r-radius*rough))*inside(160,18,open)*env;
      heat=0.7+0.22*(1-local); break;
    }
    case 'aura': {
      const r=Math.hypot(dx*0.82,dy), band=Math.abs(r-radius*rough);
      const runes=Math.abs(Math.sin(Math.atan2(dy,dx)*10+phase*2));
      mask=Math.max(inside(0.055,0.025,band),inside(0.16,0.05,r)*inside(0.35,0.14,runes))*env;
      heat=0.66+0.23*(1-local); break;
    }
    case 'pillar': {
      const h=(field.height ?? 0.88)*(0.36+0.64*local), yTop=-h*0.5;
      const taper=radius*(0.45+0.55*(dy-yTop+h)/(h+0.01));
      const jag=(Math.sin(dy*24+n*8+phase*2)*0.025+Math.sin(dy*11-id)*0.02);
      const edge=(n-0.5)*distort+(valueNoise2(dx*10,dy*3,id)-0.5)*0.08+jag;
      const cap=h/2+(valueNoise2(dx*9,id,phase)-0.5)*0.12;
      mask=inside(taper+edge,0.045,Math.abs(dx))*inside(cap,0.08,Math.abs(dy-yTop-h/2))*env;
      heat=clamp(0.52+0.33*(1-Math.abs(dx)/Math.max(0.01,taper))+0.15*(1-local)); break;
    }
    case 'circle-glyph': {
      const r=Math.hypot(dx,dy), angle=Math.atan2(dy,dx);
      const marks=field.marks ?? 8, tick=Math.abs(Math.sin(angle*marks/2));
      const ring=inside(field.thickness ?? 0.045,0.025,Math.abs(r-radius*rough));
      const ticks=inside(0.11,0.045,tick)*inside(0.11,0.05,Math.abs(r-radius));
      mask=Math.max(ring*(tick>0.55?0.45:1),ticks)*env; heat=0.76+0.2*(1-local); break;
    }
    case 'splash': {
      const r=Math.hypot(dx,dy), angle=Math.atan2(dy,dx);
      const spokes=Math.sin(angle*(field.drops ?? 7)+n*2+phase*0.8);
      const edge=radius*(0.55+0.3*spokes+0.1*n)*(0.75+0.25*local);
      mask=inside(edge,0.045,r)*env;
      for(let i=0;i<(field.drops ?? 7);i++) {
        const a=i*Math.PI*2/(field.drops ?? 7)+0.25;
        const d=Math.hypot(dx-Math.cos(a)*radius*0.82,dy-Math.sin(a)*radius*0.82);
        mask=Math.max(mask,inside(0.045,0.025,d)*env);
      }
      heat=clamp(0.48+0.42*(1-r/Math.max(0.01,edge))); break;
    }
  }
  if (mask<=0.02) return null;
  return {heat:clamp(heat),coverage:clamp(mask*(field.opacity ?? 1))};
}
