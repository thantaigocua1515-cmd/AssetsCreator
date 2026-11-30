import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const {
  OPENAI_API_KEY:apiKey, ASSETSTUDIO_MCP_TOKEN:token,
  ASSETSTUDIO_URL:workspace, ASSETSTUDIO_AGENT_MODEL:model = 'gpt-5.4-mini',
  ASSETSTUDIO_JOB:brief, ASSETSTUDIO_SOURCE:source,
} = process.env;
if (!apiKey || !token || !workspace || !brief?.trim()) {
  throw new Error('Set OPENAI_API_KEY, ASSETSTUDIO_MCP_TOKEN, ASSETSTUDIO_URL, and a job brief.');
}
const endpoint = new URL('/mcp',workspace);
if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
  throw new Error('Use the HTTPS URL of your AssetStudio deployment.');
}

const client = new Client({ name:'assetstudio-runner',version:'1.0.0' });
let importFile;
try {
  await client.connect(new StreamableHTTPClientTransport(endpoint,{ requestInit:{ headers:{ Authorization:'Bearer ' + token } } }));
  const { tools } = await client.listTools();
  if (!tools.some(item => item.name === 'get_project')) throw new Error('Endpoint is missing AssetStudio tools.');
  if (source) {
    const assets = path.resolve('assets');
    const file = await fs.realpath(path.resolve(source));
    if (!file.startsWith(assets + path.sep)) throw new Error('Source files must be inside the repository assets/ folder.');
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 3 * 1024 * 1024) throw new Error('Select a PNG or video of at most 3 MiB.');
    const data = await fs.readFile(file);
    const upload = await client.callTool({ name:'upload_source', arguments:{ name:path.basename(file), base64:data.toString('base64') } });
    if (upload.isError) throw new Error('MCP source upload failed.');
    importFile = JSON.parse(upload.content[0].text).file;
  }
} finally { await client.close(); }

const response = await fetch('https://api.openai.com/v1/responses',{
  method:'POST',
  headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + apiKey },
  signal:AbortSignal.timeout(12*60_000),
  body:JSON.stringify({
    model,
    store:false,
    instructions:[
      'You are an AssetStudio production artist. Carry out the authorized brief using the provided AssetStudio MCP tools.',
      'Create a named project for new work. For edits, identify the project, read its latest revision, and batch changes in apply_operations.',
      'For image or video extraction use the provided file ID. Verify that requested outputs were created, then report their links and any failures. If a tool is unavailable, do not invent a result.',
      'Use draw_pixel_rows for whole sprites or shapes and duplicate for animation variations. Render a preview before exporting.',
    ].join(' '),
    input:brief + (importFile ? '\nUploaded source file ID: ' + importFile : ''),
    tools:[{
      type:'mcp',server_label:'assetstudio',server_url:endpoint.href,
      headers:{ Authorization:'Bearer ' + token },require_approval:'never',
    }],
    max_output_tokens:12000,
  }),
});
if (!response.ok) {
  const body = await response.json().catch(() => null);
  throw new Error(`OpenAI API returned HTTP ${response.status} (${body?.error?.code || 'unknown_error'}).`);
}
const result = await response.json();
const output = result.output ?? [];
const calls = output.filter(item => item.type === 'mcp_call');
if (result.status !== 'completed' || !calls.length || output.some(item => item.type === 'mcp_approval_request')) {
  throw new Error('The agent stopped before completing MCP work.');
}
const messages = output.flatMap(item => item.type === 'message' ? item.content.filter(part => part.type === 'output_text').map(part => part.text) : []);
const report = [`MCP calls: ${calls.map(item => item.name).join(', ')}`, ...messages].join('\n\n')
  .replaceAll(token,'[REDACTED]').replaceAll(apiKey,'[REDACTED]')
  .replace(/([?&])expires=\d{13}&signature=[A-Za-z0-9_-]+/g,'');
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,report + '\n');
const mutations = new Set(['create_project','create_sprite','apply_operations','set_pixels','draw_pixel_rows','add_layer','add_frame',
  'import_to_project','auto_rig_sprite','extract_sprite_sheet','export_sprite_sheet','export_bundle','create_model','update_model',
  'generate_vfx','generate_sfx','create_from_template','generate_sprite_from_text','image_to_pixel_art_ai','inpaint_region']);
if (!calls.some(item => mutations.has(item.name) && !item.error)) {
  throw new Error('The agent made no successful asset operation. See the job summary.');
}
console.log('AssetStudio agent completed. Output links are in the job summary.');
