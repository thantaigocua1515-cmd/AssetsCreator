import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { AssetError } from './errors.mjs';
import { sourceLimit } from './blob.mjs';

function publicAddress(address) {
  const ip = ipaddr.process(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'),3));
}

export async function fetchSource(location, redirects=0, signal=AbortSignal.timeout(12000)) {
  let url;
  try { url = new URL(location); }
  catch { throw new AssetError('INVALID_ARGUMENT','Source URL is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new AssetError('INVALID_ARGUMENT','Use a public HTTPS URL on the standard HTTPS port.');
  }
  if (redirects > 4) throw new AssetError('INVALID_FILE','The source redirects too many times.');
  const host = url.hostname.replace(/^\[|\]$/g,'');
  const addresses = isIP(host) ? [{ address:host,family:isIP(host) }] : await lookup(host,{all:true}).catch(()=>[]);
  if (!addresses.length || addresses.some(item=>!publicAddress(item.address))) {
    throw new AssetError('INVALID_ARGUMENT','Source URL must resolve only to public addresses.');
  }
  const [address] = addresses;
  return new Promise((resolve,reject) => {
    const req = request(url,{
      signal,
      headers:{
        'User-Agent':'AssetStudio/1.2 (+https://assetscreator.vercel.app)',
        'Accept':'image/*,video/*;q=0.9,*/*;q=0.5',
      },
      lookup:(_host,options,callback)=>options.all ? callback(null,[address]) : callback(null,address.address,address.family),
    },res=>{
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.destroy();
        let destination;
        try { destination = new URL(res.headers.location,url).href; }
        catch { reject(new AssetError('INVALID_FILE','The source contains an invalid redirect.')); return; }
        resolve(fetchSource(destination,redirects+1,signal));
        return;
      }
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new AssetError('UPSTREAM_ERROR','The source did not return a downloadable file.',{ status:res.statusCode }));
        return;
      }
      if (Number(res.headers['content-length']) > sourceLimit) {
        res.destroy(); reject(new AssetError('FILE_TOO_LARGE','Source downloads are limited to 3 MiB.')); return;
      }
      const parts = [];
      let bytes = 0;
      res.on('error',()=>reject(new AssetError('INVALID_FILE','The source connection was interrupted.')));
      res.on('data',part=>{
        bytes += part.length;
        if (bytes > sourceLimit) {
          reject(new AssetError('FILE_TOO_LARGE','Source downloads are limited to 3 MiB.'));
          res.destroy();
        } else parts.push(part);
      });
      res.on('end',()=>resolve({ bytes:Buffer.concat(parts),name:url.pathname.split('/').at(-1) || 'source' }));
    });
    req.on('error',()=>reject(new AssetError('INVALID_FILE','The source could not be downloaded over HTTPS.')));
    req.end();
  });
}
