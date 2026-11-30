# Chạy AssetStudio và agent trên cloud

Kiến trúc gồm Vercel cho web và MCP qua HTTPS, Vercel Blob cho project pixel và tệp xuất, GitHub Actions cho tiến trình agent. Sau thiết lập ban đầu, cả ba chạy mà máy cá nhân có thể tắt.

## Deploy trên Vercel

1. Đăng nhập Vercel, chọn **Add New → Project**, rồi import repository **thantaigocua1515-cmd/AssetsCreator** từ GitHub. Dùng nhánh production `main` và thư mục gốc. Vercel đọc build và routing từ `vercel.json`.
2. Trong **Settings → Environment Variables**, thêm `ASSETSTUDIO_MCP_TOKEN` cho **Production**. Tạo khóa mạnh bằng trình quản lý mật khẩu hoặc `openssl rand -hex 32`. Để dùng khóa đăng nhập web riêng, thêm `ASSETSTUDIO_WEB_TOKEN`.
3. Trong **Storage**, tạo Vercel Blob với quyền **Private** và kết nối với project ở môi trường **Production**. Vercel cung cấp thông tin truy cập Blob vào biến môi trường của project.
4. Deploy hoặc redeploy sau khi kết nối Blob và thêm khóa. Dùng URL production. Nếu Deployment Protection chặn client MCP, cho phép truy cập URL production ở lớp Vercel để client gọi được endpoint. Webapp yêu cầu khóa để mở workspace và MCP yêu cầu bearer token.
5. Mở URL production và nhập khóa web nếu có. Nếu chỉ tạo khóa MCP, dùng khóa đó để đăng nhập editor.

Web và MCP cùng đọc và ghi project pixel trên Blob. Các file agent tạo nằm trên Blob riêng tư và link tải trong kết quả có hiệu lực 24 giờ. Rig 2D và scene 3D chỉnh trực tiếp trong trình duyệt vẫn lưu ở trình duyệt. Agent có thể tạo GLB và rig template để nhập hoặc tích hợp vào game.

## Cho agent chạy khi máy tắt

1. Trên GitHub, vào **Settings → Secrets and variables → Actions**, tạo secret `OPENAI_API_KEY` và `ASSETSTUDIO_MCP_TOKEN` trùng với khóa trên Vercel. Tạo repository variable `ASSETSTUDIO_URL` bằng URL production, ví dụ `https://ten-du-an.vercel.app`. Nếu tài khoản API cần model khác, đặt variable `ASSETSTUDIO_AGENT_MODEL`.
2. Mở **Actions → AssetStudio Agent → Run workflow**. Điền yêu cầu đầu ra đủ cụ thể để agent kiểm tra kết quả. Ví dụ `Tạo sprite 32×32 cho quái slime xanh, 4 frame idle, rồi xuất sprite sheet PNG và atlas JSON.` Để xử lý ảnh hoặc video có sẵn, commit file vào `assets/` rồi điền đường dẫn vào mục **source**. File nguồn upload qua MCP giới hạn 3 MiB.
3. Đăng nhập editor Vercel rồi mở **Summary** của lần chạy để nhận kết quả và link tải. Runner dùng OpenAI Responses API với MCP từ xa nên không có bước duyệt từng tool call. Mỗi lần chạy dùng quota API và xử lý chung trên một project pixel. Nếu muốn sửa hoặc thay thế project hiện có, ghi rõ điều đó trong yêu cầu.

Để agent tự chạy mỗi ngày lúc 10:00 giờ Việt Nam, đặt repository variable `ASSETSTUDIO_SCHEDULED_BRIEF` với yêu cầu định kỳ. Có thể đặt thêm `ASSETSTUDIO_SCHEDULED_SOURCE` nếu brief dùng một file trong `assets/`. Xóa brief để dừng các lần chạy theo lịch.

## Kết nối từ client MCP khác

Với client hỗ trợ **Streamable HTTP**, đặt URL là `https://<domain-production>/mcp` và gửi `Authorization: Bearer <khóa>`. Ví dụ cấu hình Codex CLI cho máy chạy Codex, kể cả máy cloud:

```toml
[mcp_servers.assetstudio]
url = "https://<domain-production>/mcp"
bearer_token_env_var = "ASSETSTUDIO_MCP_TOKEN"
tool_timeout_sec = 300
```

Công cụ AI qua Flow có thể mất vài phút, nên hãy tăng timeout của tool phía client lên 300 giây.

Đặt khóa trong secret hoặc biến môi trường của runner. Với OpenAI Responses API, dùng remote MCP tool có `server_url`, header `Authorization` và `require_approval` theo quyền bạn muốn cấp. Runner tại `scripts/run-agent.mjs` là ví dụ hoàn chỉnh.

Agent nên đọc `get_project` trước mỗi lần ghi, rồi dùng revision mới trả về. Dùng `draw_pixel_rows` để vẽ cả mảng pixel bằng ký hiệu màu, `upload_source` và `extract_sprite_sheet` cho nguồn có sẵn, `create_model` cho GLB từ khối 3D, và `export_sprite_sheet` để tải PNG cùng atlas JSON.
