const names=['Glow','Core','Sparks','Debris','Smoke'];
const defs={
  explosion:['impact','A ragged blast with ember debris and a cool smoke tail.','fire',false,12,64,64,'blast'],
  'explosion-large':['impact','A heavy blast with branching debris and secondary sparks.','fire',false,14,80,80,'large-blast'],
  'hit-spark':['impact','A compact star-shaped contact flash.','electric',false,8,40,40,'spark'],
  'critical-hit':['impact','A white-hot cross impact with a long spark burst.','gold',false,12,48,48,'critical'],
  'dust-impact':['impact','A low, broad dust ring with chunky clods.','nature',false,12,64,48,'dust'],
  'ground-slam':['impact','A ground-hugging radial shock and rising debris.','fire',false,14,64,48,'slam'],
  'meteor-impact':['impact','A descending meteor strike and crater flare.','fire',false,14,64,80,'meteor'],
  'death-poof':['impact','A soft, broken cloud that dissolves into motes.','arcane',false,12,48,48,'poof'],
  'blood-splatter':['impact','A directional, clustered spray with heavy droplets.','blood',false,10,56,48,'blood'],
  'slash-arc':['melee','A broad, imperfect curved blade trail.','ice',false,8,64,48,'slash'],
  'slash-cross':['melee','Two intersecting cuts with a bright center.','electric',false,9,64,64,'cross'],
  'stab-thrust':['melee','A focused thrust with a short recoil streak.','blood',false,8,64,32,'thrust'],
  'fire-loop':['elemental','A cycling flame with licking tongues and embers.','fire',true,16,48,64,'flame'],
  'torch-flame':['elemental','A narrow, steady torch with floating sparks.','fire',true,16,32,48,'torch'],
  'fireball-projectile':['elemental','A directional fireball with a broken trailing wake.','fire',true,16,64,40,'fireball'],
  'lightning-bolt':['elemental','A jagged forked bolt with a white-hot spine.','electric',false,8,40,64,'lightning'],
  'electric-aura':['elemental','A pulsing field of arcs around a charged core.','electric',true,16,56,56,'electric'],
  'frost-nova':['elemental','A crystalline radial burst of cold shards.','ice',false,12,64,64,'frost'],
  'ice-shatter':['elemental','Angular shards burst outward and fall away.','ice',false,12,56,56,'shatter'],
  'water-splash':['elemental','A lobed splash with detached droplets.','water',false,12,56,56,'water'],
  'poison-cloud':['elemental','A rolling toxic plume with suspended motes.','poison',true,16,56,56,'poison'],
  'leaf-swirl':['elemental','A looping swirl of clustered leaves.','nature',true,16,56,56,'leaf'],
  'magic-circle':['magic','A broken rune ring with orbiting sparks.','arcane',true,16,64,64,'glyph'],
  portal:['magic','A rotating, irregular portal with an inner glow.','arcane',true,16,64,64,'portal'],
  teleport:['magic','A rising silhouette collapse and re-form.','holy',false,12,48,64,'teleport'],
  'shield-bubble':['magic','A segmented protective shell with traveling glints.','ice',true,16,56,56,'shield'],
  'charge-up':['magic','A gathering core draws in spiraling motes.','electric',false,12,48,48,'charge'],
  heal:['magic','A gentle upward spiral of warm restorative light.','nature',true,16,48,56,'heal'],
  'buff-aura':['magic','A steady rune halo with drifting motes.','gold',true,16,56,56,'buff'],
  'level-up-pillar':['magic','A tall, broken pillar with rising star sparks.','holy',false,14,48,80,'pillar'],
  shockwave:['misc','A rough-edged expanding ground ring.','electric',false,10,64,48,'wave'],
  'smoke-puff':['misc','A layered smoke puff that breaks into wisps.','shadow',false,12,48,48,'smoke'],
  'muzzle-flash':['misc','A short directional burst with a hot center.','gold',false,5,48,32,'muzzle'],
  'laser-beam':['misc','A crisp beam with a pixelated energetic core.','electric',true,16,96,24,'laser'],
  'coin-sparkle':['misc','A looping collectible glint with orbiting stars.','gold',true,12,32,32,'coin'],
};

export const PRESETS=Object.fromEntries(Object.entries(defs).map(([name,[category,description,theme,loop,frames,width,height,style]])=>
  [name,{name,category,description,theme,loop,frames,width,height,style,layers:[]} ]));
export const presetNames=Object.keys(PRESETS);
export const presetAliases={smoke:'smoke-puff',spark:'hit-spark',slash:'slash-arc','magic-ring':'magic-circle',hit:'hit-spark',explosion:'explosion'};

const field=(type,props={})=>({type,x:0.5,y:0.5,...props});
const emitter=(shape,props={})=>({
  shape:{type:shape,x:0.5,y:0.5},burst:[{count:24,at:0.25}],life:[3,6],speed:[2,5],
  direction:0,spread:360,radial:true,gravity:{x:0,y:0.12},drag:0.04,size:[2.5,1],
  sizeJitter:0.4,alpha:[1,0.05],heat:[0.98,0.22],particle:'spark',stretch:1.4,trail:1,
  ...props,shape:{type:shape,x:0.5,y:0.5,...props.shape},
});
const layer=(id,name,blend='normal',ramp='theme',fields=[],emitters=[])=>({id,name,blend,opacity:blend==='add'?0.72:1,ramp,fields,emitters});

function layerSet(style,direction=0) {
  const glow=layer('glow','Glow','add','glow',[field('flash',{window:[0.08,0.62],radius:0.34})]);
  const core=layer('core','Core','normal','theme');
  const sparks=layer('sparks','Sparks','add','glow',[],[emitter('ring',{direction,burst:[{count:34,at:0.28}],life:[3,7],speed:[1.1,3.2],size:[3,1],particle:'spark',gravity:{x:0,y:0.1},sub:{on:'death',count:2,emitter:{life:[2,4],speed:[0.8,2],size:[1,1],alpha:[0.7,0],heat:[0.8,0.25],particle:'pixel'}}})]);
  const debris=layer('debris','Debris','normal','theme',[],[emitter('circle',{direction:90,spread:145,burst:[{count:22,at:0.3}],life:[4,8],speed:[1.1,2.2],size:[3.5,1.3],particle:'diamond',gravity:{x:0,y:0.28},trail:0})]);
  const smoke=layer('smoke','Smoke','normal','smoke',[field('smoke',{window:[0.32,1],radius:0.31})],[emitter('point',{shape:{x:0.5,y:0.58},window:[0.32,0.85],rate:1.5,burst:[],life:[5,9],speed:[0.2,1.1],direction:270,spread:55,radial:false,gravity:{x:0,y:-0.04},drag:0.08,size:[3,5],alpha:[0.55,0],heat:[0.25,0.48],particle:'blob',trail:0})]);
  const orbit=layer('orbit','Orbit','add','glow',[field('aura',{window:[0,1],radius:0.36})],[emitter('ring',{burst:[],rate:1.1,life:[5,8],speed:[0.2,0.6],size:[2,1],particle:'star',radial:false,direction:direction+90,spread:15,gravity:{x:0,y:0},trail:0})]);

  const patterns={
    blast:[field('shockwave',{window:[0,1],radius:0.4}),field('flash',{window:[0.1,0.72],radius:0.33})],
    'large-blast':[field('shockwave',{window:[0,1],radius:0.37,thickness:0.07}),field('splash',{window:[0.18,0.92],radius:0.32,drops:9})],
    spark:[field('flash',{window:[0,0.92],radius:0.3}),field('lightning',{window:[0.08,0.82],angle:direction,width:0.03,branches:4})],
    critical:[field('flash',{window:[0,0.8],radius:0.42}),field('lightning',{window:[0.08,0.78],angle:direction,width:0.04,branches:5})],
    dust:[field('shockwave',{window:[0,1],radius:0.36,thickness:0.08}),field('smoke',{window:[0.2,1],radius:0.34})],
    slam:[field('shockwave',{x:0.5,y:0.67,window:[0,1],radius:0.25,thickness:0.07}),field('pillar',{x:0.5,y:0.48,window:[0.18,0.75],radius:0.13,height:0.45})],
    meteor:[field('flash',{x:0.5,y:0.62,window:[0,0.75],radius:0.36}),field('shockwave',{x:0.5,y:0.75,window:[0.22,1],radius:0.42})],
    poof:[field('smoke',{window:[0,1],radius:0.38}),field('vortex',{window:[0.12,0.88],radius:0.28,arms:4})],
    blood:[field('splash',{x:0.42,y:0.55,window:[0,1],radius:0.35,drops:8})],
    slash:[field('slash',{window:[0,1],angle:direction-70,sweep:135,radius:0.37})],
    cross:[field('slash',{window:[0,1],angle:direction-45,sweep:115}),field('slash',{window:[0.12,0.9],angle:direction+70,sweep:115,radius:0.3})],
    thrust:[field('beam',{x:0.58,y:0.5,window:[0,1],angle:direction,length:1.2,width:0.07}),field('flash',{x:0.28,y:0.5,window:[0.15,0.7],radius:0.16})],
    flame:[field('fire',{window:[0,1],radius:0.35,height:0.72})],
    torch:[field('fire',{x:0.5,y:0.58,window:[0,1],radius:0.2,height:0.65}),field('aura',{x:0.5,y:0.22,window:[0,1],radius:0.11,thickness:0.03})],
    fireball:[field('flash',{x:0.58,y:0.5,window:[0,1],radius:0.26}),field('beam',{x:0.35,y:0.5,window:[0,1],angle:direction,length:0.76,width:0.19})],
    lightning:[field('lightning',{window:[0,1],angle:direction||90,width:0.035,branches:5})],
    electric:[field('lightning',{window:[0,1],angle:direction,width:0.02,branches:4}),field('aura',{window:[0,1],radius:0.39})],
    frost:[field('shockwave',{window:[0,1],radius:0.36,thickness:0.05}),field('circle-glyph',{window:[0.12,0.94],radius:0.3,marks:8})],
    shatter:[field('splash',{window:[0,1],radius:0.38,drops:6})],
    water:[field('splash',{x:0.5,y:0.6,window:[0,1],radius:0.36,drops:9})],
    poison:[field('smoke',{window:[0,1],radius:0.38}),field('vortex',{window:[0,1],radius:0.27,arms:3})],
    leaf:[field('vortex',{window:[0,1],radius:0.4,arms:3}),field('aura',{window:[0,1],radius:0.24})],
    glyph:[field('circle-glyph',{window:[0,1],radius:0.37,marks:12}),field('vortex',{window:[0,1],radius:0.22,arms:5})],
    portal:[field('vortex',{window:[0,1],radius:0.43,arms:3}),field('shield',{window:[0,1],radius:0.36}),field('flash',{window:[0.2,0.82],radius:0.13})],
    teleport:[field('pillar',{window:[0,1],radius:0.14,height:0.72}),field('aura',{window:[0.08,0.9],radius:0.27})],
    shield:[field('shield',{window:[0,1],radius:0.38}),field('aura',{window:[0,1],radius:0.25,thickness:0.035})],
    charge:[field('vortex',{window:[0,1],radius:0.26,arms:4}),field('flash',{window:[0.18,0.95],radius:0.21})],
    heal:[field('aura',{window:[0,1],radius:0.33}),field('vortex',{window:[0,1],radius:0.18,arms:2})],
    buff:[field('circle-glyph',{window:[0,1],radius:0.36,marks:8}),field('aura',{window:[0,1],radius:0.24})],
    pillar:[field('pillar',{window:[0,1],radius:0.29,height:0.92}),field('circle-glyph',{x:0.5,y:0.76,window:[0.15,0.95],radius:0.23,marks:6})],
    wave:[field('shockwave',{x:0.5,y:0.6,window:[0,1],radius:0.34,thickness:0.055})],
    smoke:[field('smoke',{window:[0,1],radius:0.4}),field('vortex',{window:[0.12,0.88],radius:0.2,arms:2})],
    muzzle:[field('flash',{x:0.65,y:0.5,window:[0,1],radius:0.25}),field('beam',{x:0.45,y:0.5,window:[0,0.9],angle:direction,length:0.8,width:0.08})],
    laser:[field('beam',{window:[0,1],angle:direction,length:3.5,width:0.22,core:0.04})],
    coin:[field('flash',{window:[0,1],radius:0.2}),field('aura',{window:[0,1],radius:0.3,thickness:0.045})],
  };
  core.fields=patterns[style]||patterns.blast;
  const output=[glow,core,sparks];
  if(['blast','large-blast','dust','slam','meteor','poof','blood','shatter','water','smoke','poison'].includes(style)) output.push(debris);
  if(['blast','large-blast','dust','slam','meteor','poof','smoke','poison'].includes(style)) output.push(smoke);
  if(['glyph','portal','electric','shield','heal','buff','coin','leaf'].includes(style)) output.push(orbit);
  if(style==='large-blast') sparks.emitters[0].sub={on:'death',count:3,emitter:{life:[3,5],speed:[1.5,3.5],size:[1,1.5],alpha:[0.9,0],heat:[0.9,0.2],particle:'spark'}};
  if(style==='pillar') {
    Object.assign(sparks.emitters[0],{shape:{type:'point',x:0.5,y:0.78},direction:270,spread:24,
      burst:[{count:8,at:0.12},{count:9,at:0.4},{count:8,at:0.68}],life:[3,6],speed:[0.7,1.6],gravity:{x:0,y:0.04},particle:'star'});
  }
  if(style==='fireball'||style==='thrust'||style==='muzzle'||style==='laser') sparks.emitters[0].direction=direction;
  return output;
}

for(const [name,config] of Object.entries(PRESETS)) config.layers=layerSet(config.style).map(item=>item.name);

export function presetInfo() {
  return presetNames.map(name=>{
    const {category,description,loop,frames,width,height,theme,layers}=PRESETS[name];
    return {name,category,description,loop,frames,width,height,theme,layers:[...layers]};
  });
}

export function presetSpec(name,params={}) {
  const canonical=presetAliases[name]||name,config=PRESETS[canonical];
  if(!config) throw new Error(`Unknown VFX preset: ${name}`);
  const size=params.size;
  const width=params.width??size??config.width,height=params.height??size??config.height;
  const intensity=params.intensity??1, direction=params.direction??0;
  const layers=layerSet(config.style,direction).map(item=>({
    ...item,fields:item.fields.map(value=>({...value,radius:Math.min(0.38,(value.radius??0.3)*Math.sqrt(intensity)),
      thickness:(value.thickness??0.06)*Math.sqrt(intensity),width:(value.width??0.05)*Math.sqrt(intensity)})),
    emitters:item.emitters.map(value=>({...value,speed:value.speed.map(v=>v*intensity),
      size:value.size.map(v=>v*Math.sqrt(intensity)),burst:value.burst.map(b=>({...b,count:Math.max(1,Math.round(b.count*intensity))}))})),
  }));
  return {
    width,height,frames:params.frames??config.frames,fps:params.fps??12,seed:params.seed??1,
    loop:params.loop??config.loop,theme:params.theme??config.theme,palette:params.palette,
    timing:params.timing??(config.loop?'linear':'impact'),dither:params.dither??'none',
    outline:params.outline??null,cleanup:true,pivot:canonical==='ground-slam'?{x:0.5,y:0.9}:{x:0.5,y:0.5},layers,
  };
}
