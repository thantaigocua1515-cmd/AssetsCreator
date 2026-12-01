const ramp = colors => colors.map(color => color.toLowerCase() + 'ff');
const theme = (colors, glow, smoke) => ({ ramp:ramp(colors), glow:ramp(glow), smoke:ramp(smoke) });

export const THEMES = {
  fire:theme(['#321c3f','#69304a','#b94342','#e66a3d','#ff9d35','#ffd166','#fff0c0'],
    ['#ff7b36','#ffd15b','#fff4d6'],['#283045','#49465b','#716578','#a18a82']),
  ice:theme(['#182d52','#315b86','#438ba8','#6bc6d0','#a8e9ec','#e5ffff'],
    ['#60cfe7','#c1f4ff','#ffffff'],['#344e6d','#58788d','#8aa7b5','#c2d3d8']),
  poison:theme(['#252448','#4d3f70','#76578b','#9e6d91','#83a84f','#c2d968','#eff78d'],
    ['#9be75b','#d6f780','#f7ffd0'],['#2e3848','#4d5660','#737d77','#a9b09a']),
  holy:theme(['#37305a','#64508b','#9275b1','#c49bc5','#f1d18e','#fff0bf','#ffffff'],
    ['#f2c96d','#fff0b7','#ffffff'],['#5a5776','#827f98','#aba8b1','#ded7cf']),
  shadow:theme(['#171a2b','#28253e','#49344f','#673b5a','#8c4662','#c1656d'],
    ['#8952a6','#c76e91','#f2b2a1'],['#1e2231','#353548','#555365','#817986']),
  arcane:theme(['#24204c','#3e3678','#654a9b','#905eb4','#bd78cb','#e2a5dc','#f5d2ef'],
    ['#8b73e8','#d99af2','#fff0ff'],['#30304e','#4d4967','#746b88','#a59bad']),
  electric:theme(['#20284e','#344c81','#397db1','#46b8d4','#8ae7e6','#e2fff4'],
    ['#66e6ff','#b5f8ff','#ffffff'],['#29324b','#43536b','#697b8d','#9caebb']),
  nature:theme(['#263944','#3e5d4b','#527c48','#6ea14b','#9bc35c','#d9dc82'],
    ['#90d66a','#d7f28a','#fff3bc'],['#303e3e','#4c5a4c','#6f765d','#9a9878']),
  blood:theme(['#281b34','#4a243e','#75283e','#a5323e','#d44c47','#f18a68','#ffd0a6'],
    ['#d9504e','#ff8b71','#ffe0bd'],['#302333','#4e343c','#725153','#a47a78']),
  water:theme(['#182c4b','#254e77','#3179a0','#38a6bb','#68d6d3','#b0f0dc'],
    ['#54cfe0','#a9f4ed','#f2fff1'],['#273b54','#3c5a6c','#5f7984','#91a8a4']),
  gold:theme(['#34213e','#69344e','#a34c4a','#d57a43','#edac4d','#f9d275','#fff1b3'],
    ['#f7b84e','#ffe28a','#fff8d6'],['#34303e','#5a4b4b','#82705f','#b39b79']),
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
