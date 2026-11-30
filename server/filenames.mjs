import { transliterate } from 'transliteration';

export function slug(name,fallback='asset',limit=65) {
  return transliterate(name).toLowerCase().replace(/[^a-z0-9_-]+/g,'-')
    .replace(/^[-_]+|[-_]+$/g,'').slice(0,limit) || fallback;
}
