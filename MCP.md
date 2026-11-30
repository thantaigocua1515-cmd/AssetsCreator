# AssetStudio MCP 1.2

The hosted endpoint is `/mcp` over Streamable HTTP. A local client can run `npm run mcp` over stdio. Use `tools/list` for argument and result schemas, `resources/list` for project and export resources, and `prompts/list` for guided workflows.

## Capabilities and tile workflows

Gọi `get_capabilities` để xem phiên bản, trạng thái hosted/AI/public export, định dạng xuất và giới hạn canvas, frame, layer, pixel cùng dung lượng nguồn. Lỗi `NOT_CONFIGURED` cho biết biến môi trường còn thiếu trong `details.missing`; lỗi `UPSTREAM_ERROR` có mã HTTP nguồn trong `details.status`.

`check_seamless` kiểm tra cạnh wrap-around: cặp pixel ở hai phía đường nối hợp lệ nếu bằng nhau hoặc đã xuất hiện như một cặp liền kề cùng hướng bên trong tile. Khi tạo autotile, các cạnh và góc bị thiếu được tổng hợp từ tile center bằng các dải tối; góc trong cũng được tạo tự động nếu không cung cấp. Tilemap có `kind: "tilemap"` và kích thước tile trong `game.tilemap`.

## Projects and batches

1. Call `create_project` with a name, kind, width and height. Save the returned `projectId` and `revision`.
2. Call `apply_operations` to draw and organize frames in one write. Each operation uses its normal arguments with an `op` field and inherits the project's revision.
3. Inspect `render_preview` or `get_frame`, check `validate_project`, then export. A `REVISION_CONFLICT` includes `currentRevision`; reload before retrying.

An example batch for a new 32 × 32 project:

```json
{
  "projectId": "<created project ID>",
  "revision": 0,
  "operations": [
    { "op": "draw_pixel_rows", "frame": 0, "layer": "Artwork", "x": 12, "y": 18,
      "palette": { "a": "#27a", "b": "#8fe" }, "rows": ["aabba", "aaaaa"] },
    { "op": "add_frame", "duplicate": 0, "name": "idle-1", "duration": 120 },
    { "op": "set_tag", "name": "idle", "from": 0, "to": 1, "loop": "forward" }
  ]
}
```

Use `format: "rows"` with `get_frame` to return a palette and rows suitable for `draw_pixel_rows`. For a large canvas, read rectangular selections with `get_region`. Each canvas supports sides up to 2048 px, subject to an aggregate raster limit of 8,388,608 cells across frames and layers. Mutations record up to 50 undo steps. Batch operations act on a single project's state. Services that create another project or write files use their own tool calls.

Omitting `projectId` keeps the original default-project behavior. The browser editor still opens that project. Legacy MCP calls such as `add_frame` preserve their original fields when called without an ID. Explicit project edits return their revision and changes.

## Import, export, and previews

Upload a file with `upload_source`, then call `import_to_project` with the returned ID. For a sprite grid, pass `method: "grid"` with rows and columns or cell dimensions. Auto extraction preserves rectangle coordinates relative to the original source. Use a grid to establish a separate coordinate origin for each cell in a sheet.

`export_sprite_sheet` emits PNG, atlas metadata, and any extra files for the selected target format. Trimmed frames report their original canvas size and offset. Pivots are normalized in the original frame. Hitboxes and attachment points are in pixels. Aseprite hash and array exports use ordinal texture keys for Phaser's `createFromAseprite`, with readable frame names in the metadata. `export_bundle` packages multiple projects. GIF, APNG and WebP previews are generated with FFmpeg.

## Hosted workspaces and optional tools

The existing `ASSETSTUDIO_MCP_TOKEN` continues to open the original workspace. To add independent workspaces, set `ASSETSTUDIO_MCP_KEYS` on Vercel to a JSON object keyed by workspace name. For example, give the `artist` workspace an object containing `keys` (an array of secrets), `ratePerMinute`, and `dailyQuota`. Use keys of at least 16 characters. Add the replacement key to the same array during rotation, then remove the old key. Quotas apply to tool calls, resource reads, and prompt requests. A rejected request includes `RATE_LIMITED` and `Retry-After`.

Ordinary exports remain private and carry download URLs valid for 24 hours. `list_exports` issues fresh signed links. If you use named keys without the original workspace key, set `ASSETSTUDIO_ARTIFACT_SECRET` to sign downloads. To enable `public: true` on atlas and bundle exports, configure a **separate public** Vercel Blob store and set its write key in `ASSETSTUDIO_PUBLIC_BLOB_TOKEN`. The result includes a persistent `publicUrl`. Private project data stays in the original Blob store.

The image generation and inpainting tools use OpenAI by default and require `ASSETSTUDIO_AI_API_KEY`; `ASSETSTUDIO_IMAGE_MODEL` selects the OpenAI image model. Set `ASSETSTUDIO_AI_PROVIDER` to `openai` or `flow`; Flow requires `ASSETSTUDIO_FLOW_API_URL` and `ASSETSTUDIO_FLOW_API_KEY`. If the provider is unset, Flow is selected when its key is set. Optional Flow settings are `ASSETSTUDIO_FLOW_MODEL` (`nano-banana-2.1`), `ASSETSTUDIO_FLOW_MAX_CREDITS` (`0`), `ASSETSTUDIO_FLOW_TIMEOUT_MS` (`240000`), and `ASSETSTUDIO_FLOW_POLL_MS` (`2000`). Both providers write ordinary editable projects or revisions. Procedural pixel VFX and WAV effects run without a provider key.

Run `npm test` with FFmpeg available for the media and animation cases. The suite exercises local HTTP and stdio, a simulated Vercel Blob backend, conflicts, isolation, exports, and protocol schemas.
