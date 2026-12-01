# AssetStudio

Webapp chỉnh sửa asset game, ưu tiên pixel art. Dự án mẫu là một sprite slime 32 × 32 có bốn frame.

## Khởi chạy

Yêu cầu Node.js 20.19+ hoặc 22.12+ theo yêu cầu của Vite. Chạy từ thư mục dự án.

```sh
npm ci
npm run dev
```

Mở ứng dụng ở cổng 3000. Dùng `npm run build` và `npm start` để chạy bản production. Trên Codex Cloud, có thể mở ứng dụng qua HTTP Preview đã cấu hình cho cổng 3000.

## Công cụ

- **Pixel Studio** có bút, tẩy, đổ màu, lấy màu, chọn và di chuyển vùng, vẽ đường/hình, đối xứng ngang, lưới và quản lý layer. Timeline hỗ trợ tạo, nhân bản, xóa và phát frame, chỉnh FPS và bật onion skin. Nhập ảnh hoặc JSON dự án. Xuất PNG trong suốt, sprite sheet PNG hoặc JSON để chỉnh sửa lại.
- **Sprite Sheet** cắt ảnh theo khoảng trong suốt hoặc lưới, hoặc lấy mẫu frame từ video theo FPS và thời điểm bắt đầu. Định dạng video phụ thuộc trình duyệt. Xuất PNG kèm dữ liệu atlas JSON hoặc mở các frame trong Pixel Studio.
- **Rigging** cho phép vẽ, kéo và nối xương 2D theo quan hệ cha–con hoặc tạo xương từ mẫu thân và mẫu người. Xoay xương, lưu và phát keyframe, xuất rig JSON hoặc bake PNG. Mẫu tự động dựa trên vùng ảnh có nội dung và có thể cần chỉnh khớp.
- **3D Model** ghép các khối, di chuyển, xoay, đổi tỷ lệ và chỉnh màu vật liệu. Nhập GLB độc lập hoặc OBJ. Với mesh đơn có thể thiết lập khớp thủ công hoặc tự gắn xương rồi tạo dáng. GLB mang theo mesh, vật liệu và skeleton. OBJ chứa hình học.

Pixel Studio trên web hỗ trợ canvas tối đa 1024 × 1024 pixel, 128 frame, 24 layer và tổng ngân sách 8,388,608 ô pixel trên mỗi dự án (gộp qua các frame và layer); MCP hỗ trợ kích thước đến 2048 × 2048 pixel. Pixel project tự lưu trên máy chủ. Rig 2D và scene 3D dùng lưu trữ của trình duyệt. Nút Export tải file trực tiếp.

## MCP

Agent có thể kết nối qua **stdio** hoặc **Streamable HTTP** để thao tác trên cùng dự án pixel. Cấu hình stdio mẫu cho client MCP.

```json
{
  "mcpServers": {
    "assetstudio": {
      "command": "node",
      "args": ["/absolute/path/AssetsCreator/server/stdio.mjs"]
    }
  }
}
```

Địa chỉ HTTP cho client chạy cùng máy là `http://127.0.0.1:3000/mcp`. Mặc định HTTP MCP chỉ nhận kết nối loopback. Khi cần một client từ xa, qua HTTPS và một cấu hình truy cập riêng, đặt `ASSETSTUDIO_MCP_TOKEN` trên server và gửi header `Authorization: Bearer …`. Nếu client gửi Origin khác localhost, cấu hình `ASSETSTUDIO_MCP_ORIGIN` bằng origin chính xác. Webapp HTTP dành cho môi trường riêng tư.

- `get_project` đọc kích thước, frame, layer và revision. `get_frame` trả PNG và có thể trả pixel của từng layer.
- `create_sprite`, `set_pixels`, `add_layer` và `add_frame` sửa dự án. Lấy revision mới trước khi sửa. Khi có xung đột, đọc lại dự án trước khi thử tiếp.
- `auto_rig_sprite` trả cấu trúc xương 2D gợi ý cho một frame. `export_sprite_sheet` ghi PNG và atlas JSON vào thư mục dữ liệu.
- `get_import_directory` trả thư mục để đặt ảnh PNG hoặc video. `extract_sprite_sheet` cắt ảnh hoặc lấy mẫu video rồi ghi PNG và atlas JSON. Tác vụ video qua MCP cần `ffmpeg` trên máy chạy agent.
- `create_model` ghép các khối 3D có màu, vị trí, góc xoay và tỷ lệ. Mỗi khối có thể tự gắn xương. File GLB trả về có thể nhập vào 3D Model.

Tạo ảnh AI dùng OpenAI mặc định (`ASSETSTUDIO_AI_API_KEY`) hoặc chọn `ASSETSTUDIO_AI_PROVIDER=openai|flow`; Flow cần `ASSETSTUDIO_FLOW_API_URL` và `ASSETSTUDIO_FLOW_API_KEY`. Nếu không đặt provider, Flow được chọn khi Flow API key tồn tại. Cấu hình Flow tùy chọn: `ASSETSTUDIO_FLOW_MODEL` (`nano-banana-2.1`), `ASSETSTUDIO_FLOW_MAX_CREDITS` (`0`), `ASSETSTUDIO_FLOW_TIMEOUT_MS` (`240000`) và `ASSETSTUDIO_FLOW_POLL_MS` (`2000`).

Mặc định dữ liệu nằm trong `.assetstudio/`. Đặt cùng một `ASSETSTUDIO_DATA_DIR` cho web server và MCP stdio nếu muốn lưu ở vị trí khác. `npm test` kiểm tra hai client MCP cập nhật đồng thời và xuất atlas từ dự án đã lưu.

## Deploy và chạy agent khi máy cá nhân tắt

Xem [hướng dẫn deploy Vercel và thiết lập GitHub Actions](DEPLOY.md).

Xem [hướng dẫn MCP 1.1](MCP.md) để sử dụng nhiều project, batch, xuất asset cho game engine và cấu hình workspace riêng theo key.

## VFX Toolkit

`generate_vfx` creates editable effects from 35 presets; `simulate_particles` validates and renders an `EffectSpec`, and `compose_vfx` layers up to six effects. `list_vfx_presets` lists the presets and their ramps. Use `preview_vfx`, `recolor_vfx_theme`, and `make_vfx_loop` to inspect and revise an effect, then `export_vfx` for Godot, Phaser 3, Unity, or generic atlases. Legacy preset names (`smoke`, `spark`, `slash`, `magic-ring`, and `hit`) remain accepted.

Themes: fire, ice, poison, holy, shadow, arcane, electric, nature, blood, water, and gold. Each has a hue-shifted ramp plus glow and smoke ramps.

```json
{
  "width": 64,
  "height": 64,
  "frames": 12,
  "fps": 12,
  "seed": 7,
  "loop": false,
  "theme": "fire",
  "dither": "bayer4",
  "layers": [
    {
      "id": "embers",
      "name": "Embers",
      "blend": "add",
      "ramp": "glow",
      "emitters": [{
        "shape": { "type": "ring", "x": 0.5, "y": 0.5, "radius": 0.12 },
        "burst": [{ "count": 24, "at": 0.25 }],
        "life": [3, 6],
        "speed": [2, 5],
        "size": [2, 1],
        "alpha": [1, 0],
        "heat": [0.95, 0.25],
        "particle": "spark"
      }]
    }
  ]
}
```
