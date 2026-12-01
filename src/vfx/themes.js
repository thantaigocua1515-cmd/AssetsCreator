const ramp = colors => colors.map(color => color.toLowerCase() + 'ff');
const theme = (colors, glow, smoke) => ({ ramp:ramp(colors), glow:ramp(glow), smoke:ramp(smoke) });

export const THEMES = {
  fire:theme(['#321c3f','#69304a','#b94342','#e66a3d','#ff9d35','#ffd166','#fff0c0'],
    ['#ff7b36','#ffd15b','#fff4d6'],['#202738','#394050','#686875','#a29c9a']),
  ice:theme(['#182d52','#315b86','#438ba8','#6bc6d0','#a8e9ec','#e5ffff'],
    ['#60cfe7','#c1f4ff','#ffffff'],['#26374d','#425a70','#718598','#b4c5cd']),
  poison:theme(['#252448','#4d3f70','#76578b','#9e6d91','#83a84f','#c2d968','#eff78d'],
    ['#9be75b','#d6f780','#f7ffd0'],['#292838','#494453','#675d68','#a1a28f']),
  holy:theme(['#37305a','#64508b','#9275b1','#c49bc5','#f1d18e','#fff0bf','#ffffff'],
    ['#f2c96d','#fff0b7','#ffffff'],['#373347','#58526a','#817b8c','#c5bdae']),
  shadow:theme(['#171a2b','#28253e','#49344f','#673b5a','#8c4662','#c1656d'],
    ['#8952a6','#c76e91','#f2b2a1'],['#191d2b','#343344','#55515f','#8b818b']),
  arcane:theme(['#24204c','#3e3678','#654a9b','#905eb4','#bd78cb','#e2a5dc','#f5d2ef'],
    ['#8b73e8','#d99af2','#fff0ff'],['#25253f','#45445f','#706982','#b2a3bb']),
  electric:theme(['#20284e','#344c81','#397db1','#46b8d4','#8ae7e6','#e2fff4'],
    ['#66e6ff','#b5f8ff','#ffffff'],['#202b40','#3a4d62','#65788a','#a9bac3']),
  nature:theme(['#263944','#3e5d4b','#527c48','#6ea14b','#9bc35c','#d9dc82'],
    ['#90d66a','#d7f28a','#fff3bc'],['#27363c','#43534a','#657261','#a7a48a']),
  blood:theme(['#281b34','#4a243e','#75283e','#a5323e','#d44c47','#f18a68','#ffd0a6'],
    ['#d9504e','#ff8b71','#ffe0bd'],['#281f32','#49343e','#725152','#a78b84']),
  water:theme(['#182c4b','#254e77','#3179a0','#38a6bb','#68d6d3','#b0f0dc'],
    ['#54cfe0','#a9f4ed','#f2fff1'],['#1e3149','#3b5367','#607984','#9bb4b5']),
  gold:theme(['#34213e','#69344e','#a34c4a','#d57a43','#edac4d','#f9d275','#fff1b3'],
    ['#f7b84e','#ffe28a','#fff8d6'],['#2c2938','#4c4346','#756458','#aa9579']),
};

export const themeNames = Object.keys(THEMES);

export function normalizeRampColor(color) {
  const value = String(color).trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(value)) return '#' + [...value.slice(1)].map(c => c + c).join('') + 'ff';
  if (/^#[0-9a-f]{6}$/.test(value)) return value + 'ff';
  if (/^#[0-9a-f]{8}$/.test(value)) return value;
  throw new Error(`Invalid VFX color: ${color}`);
}

export function themeRamp(name = 'fire', paletteOverride) {
  if (paletteOverride?.length) return paletteOverride.map(normalizeRampColor);
  return THEMES[name]?.ramp || THEMES.fire.ramp;
}
