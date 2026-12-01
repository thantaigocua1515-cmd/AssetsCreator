import { uid } from '../project.js';
export { THEMES, themeNames, themeRamp } from './themes.js';
export { PRESETS, presetNames, presetAliases, presetInfo, presetSpec } from './presets.js';
export { renderEffect } from './render.js';
export { hash, hash2, hash3, mulberry32, valueNoise2, valueNoise3, fbm2, fbm3, curlNoise } from './random.js';

import { renderEffect } from './render.js';

export function effectProject(spec,name='VFX') {
  const rendered=renderEffect(spec);
  return {
    name,width:rendered.width,height:rendered.height,fps:rendered.fps,kind:'vfx',
    layers:rendered.layers,
    frames:rendered.frames.map(frame=>({id:uid(),...frame})),
    tags:rendered.tags,pivot:rendered.pivot,palette:rendered.palette,
    game:{vfx:{spec:structuredClone(spec)}},
  };
}
