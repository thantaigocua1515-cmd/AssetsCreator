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
  shape:{type:shape,x:0.5,y:0.5,radius:0.14},burst:[{count:16,at:0.25}],life:[3,6],speed:[1.5,3.5],
  direction:0,spread:360,radial:true,gravity:{x:0,y:0.14},drag:0.04,size:[2,1],
  sizeJitter:0.25,alpha:[0.88,0.02],heat:[0.84,0.2],particle:'spark',stretch:1.2,trail:0,
  ...props,shape:{type:shape,x:0.5,y:0.5,radius:0.14,...props.shape},
});
const layer=(id,name,blend='normal',ramp='theme',fields=[],emitters=[])=>({id,name,blend,opacity:blend==='add'?0.62:1,ramp,fields,emitters});

function layerSet(style,direction=0) {
  const particleTypes=new Set(['point','circle','ring','line','box','cone']);
  const particles=(shape,props={})=>{
    const typed=particleTypes.has(shape);
    return layer('particles',typed?'Sparks':shape,'add','glow',[],[emitter(typed?shape:'point',props)]);
  };
  const smoke=layer('smoke','Smoke','normal','smoke',[field('smoke',{y:0.52,window:[0.28,1],radius:0.36,height:0.76})]);
  switch(style) {
    case 'blast':
    case 'large-blast':
      return [
        layer('glow','Glow','add','glow',[field('flash',{window:[0.08,0.38],radius:0.13})]),
        layer('core','Core','normal','theme',[field('fire',{mode:'blast',window:[0,0.78],radius:0.42,distort:0.42})]),
        particles('ring',{shape:{radius:0.12},direction,burst:[{count:24,at:0.24}],life:[3,7],speed:[1.8,4.8],size:[2.2,1],
          heat:[0.88,0.18],gravity:{x:0,y:0.18},sub:style==='large-blast'?{on:'death',count:3,emitter:{life:[2,4],speed:[0.8,2.2],size:[1,1],alpha:[0.65,0],heat:[0.76,0.18],particle:'pixel'}}:undefined}),
        layer('debris','Debris','normal','theme',[],[emitter('circle',{shape:{radius:0.12},burst:[{count:14,at:0.28}],life:[4,8],speed:[1.4,3],size:[2.5,1],
          direction:90,spread:160,gravity:{x:0,y:0.32},heat:[0.74,0.2],particle:'diamond',spin:18})]),
        layer('smoke','Smoke','normal','smoke',[field('smoke',{y:0.5,window:[0.3,1],radius:0.42,height:0.84})]),
      ];
    case 'spark':
      return [
        particles('ring',{shape:{radius:0.07},burst:[{count:8,at:0.14}],life:[3,5],speed:[2.4,4.6],size:[2.2,1],
          heat:[1,0.2],gravity:{x:0,y:0.12},particle:'spark',stretch:1.9}),
        layer('afterglow','Afterglow','add','glow',[field('flash',{window:[0,1],radius:0.075})]),
        layer('glow','Hot Core','add','glow',[field('flash',{mode:'star',window:[0,0.08],radius:0.14})]),
        layer('flash','Star Flash','normal','glow',[field('flash',{mode:'star',window:[0,0.08],radius:0.26})]),
      ];
    case 'critical':
      return [
        particles('ring',{shape:{radius:0.08},burst:[{count:14,at:0.12}],life:[3,6],speed:[2.7,5.5],size:[2.4,1],
          heat:[1,0.18],gravity:{x:0,y:0.14},particle:'spark',stretch:2}),
        layer('burst','Jagged Ring','add','glow',[field('shockwave',{window:[0.14,0.82],radius:0.36,thickness:0.025})]),
        layer('core','Gold Streak','normal','glow',[field('slash',{window:[0.08,0.72],angle:direction-45,sweep:95,radius:0.27,thickness:0.032})]),
        layer('flash','Star Flash','normal','glow',[field('flash',{mode:'star',window:[0,0.16],radius:0.32})]),
      ];
    case 'dust':
      return [
        layer('ring','Shockwave','normal','theme',[field('shockwave',{y:0.68,window:[0,1],radius:0.4,thickness:0.03})]),
        layer('debris','Clods','normal','theme',[],[emitter('circle',{shape:{y:0.68,radius:0.12},burst:[{count:18,at:0.2}],life:[3,8],speed:[0.8,2.3],
          direction:270,spread:155,gravity:{x:0,y:0.28},size:[3,1],heat:[0.68,0.2],particle:'diamond',spin:20})]),
        layer('smoke','Dust','normal','smoke',[field('smoke',{y:0.64,window:[0.08,1],radius:0.34,height:0.48})]),
      ];
    case 'slam':
      return [
        layer('ring','Shockwave','normal','theme',[field('shockwave',{y:0.72,window:[0,1],radius:0.34,thickness:0.032})]),
        layer('impact','Impact','add','glow',[field('flash',{y:0.7,window:[0.06,0.42],radius:0.2})]),
        layer('debris','Debris','normal','theme',[],[emitter('circle',{shape:{x:0.5,y:0.7,radius:0.09},burst:[{count:16,at:0.18}],life:[3,7],speed:[1.1,2.8],
          direction:270,spread:130,gravity:{x:0,y:0.3},size:[2.8,1],heat:[0.82,0.2],particle:'diamond',spin:15})]),
        layer('smoke','Dust','normal','smoke',[field('smoke',{y:0.68,window:[0.2,1],radius:0.32,height:0.55})]),
      ];
    case 'meteor':
      return [
        layer('trail','Trail','normal','smoke',[field('smoke',{x:0.5,y:0.28,window:[0,0.82],radius:0.2,height:0.7})]),
        layer('core','Core','normal','theme',[field('fire',{x:0.5,y:0.66,mode:'blast',window:[0.12,0.9],radius:0.34,distort:0.3})]),
        layer('ring','Shockwave','normal','theme',[field('shockwave',{x:0.5,y:0.8,window:[0.28,1],radius:0.38,thickness:0.028})]),
        particles('ring',{shape:{x:0.5,y:0.66,radius:0.08},burst:[{count:16,at:0.35}],life:[3,6],speed:[1.8,4],
          gravity:{x:0,y:0.25},size:[2,1],heat:[0.9,0.18],particle:'spark'}),
      ];
    case 'poof':
    case 'smoke':
      return [
        layer('wisps','Spirit Wisps','add','glow',[],[
          emitter('ring',{shape:{radius:0.14},burst:[{count:18,at:0.22}],life:[4,8],speed:[0.7,1.8],
            direction:270,spread:95,radial:true,gravity:{x:0,y:-0.05},size:[2.1,1],heat:[0.98,0.28],alpha:[0.9,0],particle:'spark',stretch:1.5}),
          emitter('point',{burst:[{count:7,at:0.48}],life:[4,7],speed:[0.45,1.1],direction:270,spread:34,radial:false,
            gravity:{x:0,y:-0.02},size:[2,1],heat:[1,0.25],alpha:[0.9,0],particle:'star'}),
        ]),
        layer('smoke','Smoke','normal','smoke',[field('smoke',{window:[0,1],radius:0.39,height:0.78})]),
      ];
    case 'blood':
      return [
        layer('drops','Droplets','normal','theme',[],[emitter('point',{burst:[{count:28,at:0.12}],life:[5,9],speed:[2,4.2],direction:270,spread:102,
          radial:false,gravity:{x:0,y:0.34},size:[4.5,2.4],heat:[0.86,0.3],particle:'diamond',spin:10})]),
        layer('splatter','Splatter','normal','theme',[field('splash',{mode:'blood',x:0.5,y:0.58,window:[0,1],radius:0.42,drops:18,floor:0.12})]),
      ];
    case 'slash':
      return [layer('blade','Blade','normal','theme',[field('slash',{window:[0,1],angle:direction-70,sweep:135,radius:0.37,thickness:0.035})])];
    case 'cross':
      return [layer('blade','Cross Slash','normal','theme',[
        field('slash',{window:[0,0.88],angle:direction-45,sweep:105,radius:0.34,thickness:0.033}),
        field('slash',{window:[0.12,1],angle:direction+70,sweep:105,radius:0.3,thickness:0.03}),
      ])];
    case 'thrust':
      return [
        layer('trail','Trail','normal','theme',[field('beam',{x:0.43,y:0.5,window:[0,1],angle:direction,length:1.3,width:0.055,core:0.016})]),
        layer('impact','Impact','add','glow',[field('flash',{x:0.72,y:0.5,window:[0.32,0.76],radius:0.11})]),
      ];
    case 'flame':
      return [layer('flame','Flame','normal','theme',[field('fire',{window:[0,1],radius:0.34,height:0.82,tongues:6})]),
        particles('embers',{shape:{y:0.75,radius:0.16},rate:1.5,burst:[],window:[0,1],life:[4,7],speed:[0.35,1.1],
          direction:270,spread:35,radial:false,gravity:{x:0,y:-0.04},size:[1.6,1],heat:[0.72,0.2],particle:'pixel'})];
    case 'torch':
      return [layer('flame','Flame','normal','theme',[field('fire',{y:0.58,window:[0,1],radius:0.2,height:0.65,tongues:4})]),
        particles('embers',{shape:{y:0.68,radius:0.08},rate:0.8,burst:[],window:[0,1],life:[3,6],speed:[0.25,0.8],
          direction:270,spread:28,radial:false,gravity:{x:0,y:-0.03},size:[1.4,1],heat:[0.76,0.2],particle:'pixel'})];
    case 'fireball':
      return [
        layer('flame','Fireball','normal','theme',[field('fire',{mode:'orb',x:0.64,y:0.5,window:[0,1],radius:0.24,distort:0.22})]),
        layer('wake','Wake','normal','smoke',[field('smoke',{x:0.3,y:0.5,window:[0,1],radius:0.14,height:0.2})]),
        particles('embers',{shape:{x:0.65,y:0.5,radius:0.1},rate:1.4,burst:[],window:[0,1],life:[3,5],speed:[0.4,1.2],
          direction:direction+180,spread:35,radial:false,gravity:{x:0,y:0.08},size:[1.6,1],heat:[0.85,0.18],particle:'spark'}),
      ];
    case 'lightning':
      return [
        layer('bolt','Bolt','normal','theme',[field('lightning',{window:[0,1],angle:direction||90,length:1.58,width:0.018,branches:5,segments:13})]),
        layer('afterglow','Afterglow','add','glow',[field('lightning',{window:[0.12,0.78],angle:direction||90,length:1.48,width:0.009,branches:2,segments:11})]),
      ];
    case 'electric':
      return [
        layer('aura','Aura','normal','theme',[field('aura',{window:[0,1],radius:0.34,height:0.76,thickness:0.026})]),
        layer('arcs','Arcs','add','glow',[
          field('lightning',{x:0.19,y:0.5,window:[0,1],angle:70,length:0.45,width:0.012,branches:2,segments:6}),
          field('lightning',{x:0.81,y:0.5,window:[0,1],angle:110,length:0.45,width:0.012,branches:2,segments:6}),
        ]),
        particles('sparks',{shape:{radius:0.3},rate:1.2,burst:[],window:[0,1],life:[2,4],speed:[0.4,1],
          size:[1.4,1],heat:[0.78,0.22],particle:'pixel'}),
      ];
    case 'frost':
      return [
        layer('crystals','Crystals','normal','theme',[field('splash',{mode:'crystal',window:[0,0.95],radius:0.36})]),
        layer('rim','Frost Rim','add','glow',[field('shockwave',{window:[0.08,1],radius:0.4,thickness:0.022})]),
      ];
    case 'shatter':
      return [
        layer('shards','Shards','normal','theme',[field('splash',{mode:'shards',window:[0,0.9],radius:0.33})]),
        layer('flying','Flying Ice','add','glow',[],[emitter('point',{burst:[{count:20,at:0.16}],life:[4,8],speed:[1.8,3.7],direction,spread:180,
          radial:true,gravity:{x:0,y:0.12},size:[3.2,1.5],heat:[0.84,0.18],particle:'diamond',spin:22})]),
      ];
    case 'water':
      return [
        layer('crown','Crown Splash','normal','theme',[field('splash',{mode:'crown',x:0.5,y:0.67,window:[0,0.94],radius:0.38,height:0.38,drops:7})]),
        layer('droplets','Droplets','add','glow',[],[emitter('point',{shape:{x:0.5,y:0.64},burst:[{count:14,at:0.18}],life:[4,7],speed:[1.1,2.6],
          direction:270,spread:125,radial:false,gravity:{x:0,y:0.28},size:[2,1],heat:[0.72,0.14],particle:'diamond',spin:12})]),
      ];
    case 'poison':
      return [
        layer('mist','Mist','normal','smoke',[field('smoke',{y:0.62,window:[0,1],radius:0.39,height:0.62})]),
        layer('bubbles','Bubbles','add','glow',[],[emitter('box',{shape:{x:0.5,y:0.7,width:0.4,height:0.12},rate:3,burst:[],window:[0,1],
          life:[6,9],speed:[0.45,1],direction:270,spread:22,radial:false,gravity:{x:0,y:-0.015},size:[3.2,1.8],
          heat:[0.68,0.3],particle:'ring',sub:{on:'death',count:3,emitter:{life:[1,2],speed:[0.5,1.1],size:[1,1],alpha:[0.5,0],heat:[0.82,0.32],particle:'pixel'}}})]),
      ];
    case 'leaf':
      return [
        layer('swirl','Leaf Swirl','normal','theme',[field('vortex',{window:[0,1],radius:0.38,arms:2,innerRadius:0.16})]),
        layer('leaves','Leaves','add','glow',[],[emitter('ring',{shape:{radius:0.24},rate:1.8,burst:[],window:[0,1],life:[5,8],
          speed:[0.25,0.7],direction:direction+90,spread:18,radial:false,gravity:{x:0,y:0.01},size:[2.6,1.5],
          heat:[0.68,0.18],particle:'diamond',spin:36})]),
      ];
    case 'glyph':
      return [
        particles('Orbiting Sparks',{shape:{radius:0.32},rate:1,burst:[],window:[0,1],life:[4,7],speed:[0.2,0.55],
          direction:direction+90,spread:12,radial:false,gravity:{x:0,y:0},size:[1.6,1],heat:[0.74,0.16],particle:'star'}),
        layer('glow','Traveling Rune Glint','add','glow',[field('circle-glyph',{mode:'highlight',window:[0,1],radius:0.37,thickness:0.025})]),
        layer('haze','Inner Haze','add','glow',[field('circle-glyph',{mode:'haze',window:[0,1],radius:0.3})]),
        layer('runes','Runes','normal','theme',[field('circle-glyph',{window:[0,1],radius:0.37,thickness:0.021,marks:12})]),
        layer('inner','Inner Ring','add','glow',[field('circle-glyph',{window:[0,1],radius:0.23,thickness:0.018,marks:8})]),
      ];
    case 'portal':
      return [
        particles('Inward Spiral Sparks',{shape:{radius:0.34},rate:1.8,burst:[],window:[0,1],life:[5,8],speed:[-1.3,-0.5],
          direction:direction+90,spread:28,radial:true,gravity:{x:0,y:0},turbulence:{scale:7,strength:1.4},
          size:[2,1],heat:[0.95,0.22],particle:'spark',stretch:1.6}),
        layer('glow','Portal Glint','add','glow',[field('circle-glyph',{mode:'highlight',window:[0,1],radius:0.4,thickness:0.027}),
          field('circle-glyph',{mode:'haze',window:[0,1],radius:0.24})]),
        layer('spiral','Spiral Arms','normal','theme',[field('vortex',{window:[0,1],radius:0.42,innerRadius:0.14,arms:3})]),
        layer('rim','Portal Rim','normal','theme',[field('circle-glyph',{window:[0,1],radius:0.4,thickness:0.022,marks:8})]),
      ];
    case 'teleport':
      return [
        layer('streaks','Rising Streaks','add','glow',[],[
          emitter('point',{shape:{x:0.5,y:0.82,radius:0.1},burst:[{count:18,at:0.18},{count:8,at:0.72}],life:[4,7],speed:[0.6,1.5],
            direction:270,spread:30,radial:false,gravity:{x:0,y:-0.02},size:[2,1],heat:[0.9,0.18],particle:'streak',stretch:1.7}),
        ]),
        layer('ground','Ground Flash','add','glow',[field('shockwave',{x:0.5,y:0.91,window:[0.64,1],radius:0.2,thickness:0.025}),
          field('flash',{mode:'star',x:0.5,y:0.52,window:[0.42,0.58],radius:0.2})]),
        layer('phase','Phase Column','normal','theme',[field('pillar',{mode:'teleport',window:[0,1],radius:0.11,height:0.86})]),
      ];
    case 'shield':
      return [
        particles('Hex Shimmer',{shape:{radius:0.36},rate:1.2,burst:[{count:4,at:0.28}],window:[0,1],life:[3,5],speed:[0,0.35],
          direction:270,spread:360,radial:false,size:[2,1],heat:[1,0.24],particle:'star'}),
        layer('glow','Rim Shimmer','add','glow',[field('circle-glyph',{mode:'highlight',window:[0,1],radius:0.38,thickness:0.03}),
          field('circle-glyph',{mode:'ripple',window:[0,1],radius:0.38,thickness:0.026})]),
        layer('shield','Shield Rim','normal','theme',[field('shield',{window:[0,1],radius:0.38,thickness:0.024})]),
      ];
    case 'charge':
      return [
        layer('burst','Charge Burst','add','glow',[field('flash',{mode:'star',window:[0.84,1],radius:0.3})]),
        particles('Inward Sparks',{shape:{radius:0.34},rate:2.8,burst:[{count:10,at:0.68}],window:[0,1],life:[4,7],
          speed:[-2.2,-0.6],direction:direction+180,spread:28,radial:true,gravity:{x:0,y:0},size:[2.5,1],
          turbulence:{scale:7,strength:1.2},heat:[1,0.22],particle:'spark',stretch:1.5}),
        layer('core','Growing Core','normal','theme',[field('flash',{mode:'charge',window:[0,1],radius:0.28})]),
        layer('spiral','Gathering Spiral','normal','theme',[field('vortex',{window:[0,1],radius:0.34,innerRadius:0.055,arms:4})]),
      ];
    case 'heal':
      return [
        layer('particles','Healing Signs and Sparkles','add','glow',[],[
          emitter('box',{shape:{x:0.5,y:0.6,width:0.28,height:0.08},burst:[{count:12,at:0.12},{count:9,at:0.58}],life:[5,8],
            speed:[0.55,1.15],direction:270,spread:32,radial:false,gravity:{x:0,y:-0.02},size:[4,2.8],
            heat:[1,0.38],alpha:[1,0],particle:'star'}),
          emitter('box',{shape:{x:0.5,y:0.66,width:0.32,height:0.12},burst:[{count:7,at:0.24},{count:6,at:0.68}],life:[3,6],
            speed:[0.4,1.05],direction:270,spread:58,radial:false,gravity:{x:0,y:-0.025},size:[2,1],
            heat:[1,0.3],alpha:[0.95,0],particle:'spark',stretch:1.5}),
        ]),
        layer('glow','Ground Glint','add','glow',[field('circle-glyph',{mode:'highlight',x:0.5,y:0.76,window:[0,1],radius:0.24,thickness:0.025})]),
        layer('ground','Ground Ring','normal','theme',[field('circle-glyph',{x:0.5,y:0.76,window:[0,1],radius:0.24,thickness:0.018,marks:8})]),
      ];
    case 'buff':
      return [
        particles('Motes',{shape:{radius:0.31},rate:0.8,burst:[],window:[0,1],life:[5,8],speed:[0.2,0.55],
          direction:270,spread:70,radial:false,gravity:{x:0,y:-0.02},size:[1.6,1],heat:[0.68,0.2],particle:'star'}),
        layer('glow','Aura Glint','add','glow',[field('circle-glyph',{mode:'highlight',x:0.5,y:0.72,window:[0,1],radius:0.22,thickness:0.024})]),
        layer('sigils','Sigils','add','glow',[field('circle-glyph',{x:0.5,y:0.72,window:[0,1],radius:0.22,thickness:0.018,marks:6})]),
        layer('aura','Flame Tongues','normal','theme',[field('aura',{mode:'tongues',window:[0,1],radius:0.34,height:0.82,thickness:0.045})]),
      ];
    case 'pillar':
      return [
        layer('stars','Rising Stars','add','glow',[],[emitter('point',{shape:{x:0.5,y:0.86,radius:0.09},burst:[{count:22,at:0.16},{count:8,at:0.52}],life:[5,8],
          speed:[0.45,1.1],direction:270,spread:26,radial:false,gravity:{x:0,y:-0.02},size:[1.8,1],heat:[0.9,0.16],particle:'streak',stretch:1.7})]),
        layer('ground','Ground Flash','add','glow',[field('shockwave',{x:0.5,y:0.92,window:[0.52,1],radius:0.22,thickness:0.025})]),
        layer('core','Column Core','add','glow',[field('beam',{angle:90,length:1.15,width:0.045,core:0.018})]),
        layer('column','Light Column','normal','theme',[field('pillar',{window:[0,1],radius:0.1,height:0.96})]),
      ];
    case 'wave':
      return [layer('wave','Shockwave','normal','theme',[field('shockwave',{y:0.64,window:[0,1],radius:0.36,thickness:0.03})])];
    case 'muzzle':
      return [
        layer('flash','Muzzle Flash','add','glow',[field('flash',{x:0.63,y:0.5,window:[0,0.9],radius:0.2})]),
        layer('beam','Blast Cone','normal','theme',[field('beam',{x:0.45,y:0.5,window:[0,0.85],angle:direction,length:0.82,width:0.06,core:0.018})]),
      ];
    case 'laser':
      return [layer('beam','Laser Beam','normal','theme',[field('beam',{window:[0,1],angle:direction,length:3.5,width:0.052,core:0.016})])];
    case 'coin':
      return [
        layer('rune','Coin Glint','normal','theme',[field('circle-glyph',{window:[0,1],radius:0.28,thickness:0.026,marks:4})]),
        particles('Sparkles',{shape:{radius:0.22},rate:0.8,burst:[],window:[0,1],life:[3,6],speed:[0.1,0.35],
          direction:direction+90,spread:360,radial:false,size:[2,1],heat:[0.84,0.2],particle:'star'}),
      ];
    default:
      return [layer('core','Core','normal','theme',[field('flash',{radius:0.18})])];
  }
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
    timing:params.timing??(config.loop?'linear':'impact'),dither:params.dither??'bayer4',
    outline:params.outline??null,cleanup:true,pivot:canonical==='ground-slam'?{x:0.5,y:0.9}:{x:0.5,y:0.5},layers,
  };
}
