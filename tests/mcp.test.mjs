import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const entry = fileURLToPath(new URL('../server/stdio.mjs', import.meta.url));
const json = result => {
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  return JSON.parse(result.content[0].text);
};

test('MCP shares revisioned edits between clients and exports the current atlas', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assetstudio-mcp-'));
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await fs.rm(dir, { recursive:true, force:true });
  });

  for (const name of ['editor','agent']) {
    const client = new Client({ name, version:'1.0.0' });
    clients.push(client);
    await client.connect(new StdioClientTransport({
      command:process.execPath, args:[entry], env:{ ASSETSTUDIO_DATA_DIR:dir },
    }));
  }

  const [editor,agent] = clients;
  const call = (client, name, args = {}) => client.callTool({ name, arguments:args });
  assert((await agent.listTools()).tools.some(tool => tool.name === 'set_pixels'));
  const sample = json(await call(editor,'get_project'));
  const sprite = json(await call(editor,'create_sprite',{ revision:sample.revision, name:'test', width:8, height:8 }));
  const changes = color => ({ revision:sprite.revision, frame:0, layer:'base', pixels:[{ x:2,y:3,color }] });
  const competing = await Promise.all([
    call(editor,'set_pixels',changes('#124578')),
    call(agent,'set_pixels',changes('#abcdef')),
  ]);
  assert.equal(competing.filter(result => result.isError).length,1);
  assert.equal(competing.filter(result => !result.isError).length,1);
  const frame = await call(agent,'get_frame',{ frame:0, includePixels:true });
  const state = json(frame);
  assert.equal(state.revision,sprite.revision+1);
  assert(['#124578ff','#abcdefff'].includes(state.pixels.base[26]));
  assert.equal(frame.content[1].mimeType,'image/png');

  const patterned = json(await call(agent,'draw_pixel_rows',{
    revision:state.revision, frame:0, layer:'base', x:3, y:3, palette:{ a:'#e75d2c' }, rows:[' aa','a..'],
  }));
  const pixels = json(await call(agent,'get_frame',{ frame:0, includePixels:true })).pixels.base;
  assert.equal(pixels[28],'#e75d2cff');
  assert.equal(pixels[36],null);
  const next = json(await call(agent,'add_frame',{ revision:patterned.revision, duplicate:0 }));
  assert.equal(next.frames.length,2);
  const output = json(await call(editor,'export_sprite_sheet',{ columns:2,padding:2 }));
  const png = PNG.sync.read(await fs.readFile(output.png));
  assert.equal(png.width,18);
  assert.equal(png.height,8);
  assert.equal(png.data[(3*png.width+2)*4+3],255);
  assert.equal(png.data[(3*png.width+12)*4+3],255);
  assert.deepEqual(JSON.parse(await fs.readFile(output.json,'utf8')).frames.map(f => f.x),[0,10]);
});
