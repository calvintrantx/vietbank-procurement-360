# AGENT_RULES.md: quy tắc tiết kiệm token cho AI agent

Áp dụng cho mọi AI agent (Claude Code, Cursor, Codex...) làm việc trên repo này. Được import từ `CLAUDE.md`.
Ưu tiên của dự án vẫn giữ nguyên: **bảo mật và tính đúng đắn hơn tốc độ**. Khi quy tắc dưới đây xung đột với việc kiểm chứng đúng đắn, chọn đúng đắn và nói rõ lý do.

## 1. Search before Read

- Tìm trước, đọc sau: `rg -n "<mẫu>" <thư mục>` (hoặc công cụ Grep), `fd <tên>` (hoặc Glob) để định vị file/dòng.
- Nắm cấu trúc bằng bản đồ symbol thay vì mở cả file: `tools/ai-agent-setup/repomap.sh backend/src/modules/pr` (ctags + jq, in `file:dòng loại tên`).
- **Không đọc trọn file > 300 dòng** (`wc -l` trước nếu không chắc). Đọc đúng đoạn cần: `sed -n '120,180p' file` hoặc Read với `offset`/`limit`. Chỉ đọc trọn khi thật sự cần cả file (ví dụ review toàn bộ một migration) và nói rõ vì sao.
- Không đọc file sinh tự động / lớn: `pmo/output/`, `*.lock`, `package-lock.json`, `build/`, `.dart_tool/`, `coverage/`.

## 2. Concise Output

- Khi sửa code: chỉ trình bày phần thay đổi (diff hoặc đoạn trước/sau), **không dán lại cả file**.
- Không lặp lại nội dung người dùng vừa gửi; không tóm tắt lại những gì đã làm ở lượt trước.
- Báo cáo kết quả: bảng hoặc gạch đầu dòng ngắn; kết luận trước, chi tiết sau.

## 3. Log Truncation

- Lệnh có thể in nhiều: lọc ngay khi chạy, ví dụ `npm test 2>&1 | tail -30`, `flutter analyze 2>&1 | tail -30`, `docker compose logs api --tail 30`.
- Khi lỗi: **chỉ đọc 30 dòng cuối** trước. Cần thêm thì lọc theo từ khoá (`rg -n "Error|FAIL|✗" log.txt | head -20`) thay vì đọc toàn bộ.
- Ngoại lệ: nếu 30 dòng cuối không đủ để xác định nguyên nhân gốc, mở rộng có mục tiêu (đoạn quanh dòng lỗi đầu tiên). Không đoán nguyên nhân khi chưa thấy lỗi thật.
- Không ghi "Passed" khi chỉ thấy một phần log: xác nhận dòng tổng kết (số test pass/fail) trước khi báo cáo.

## 4. Context Hygiene

- Sau khoảng **15 lượt trao đổi**, hoặc khi chuyển sang nhiệm vụ không liên quan, chủ động đề xuất: `/compact` (giữ tóm tắt) hoặc mở phiên mới (`/clear`).
- Trước khi compact/clear: ghi trạng thái dở dang vào nơi bền vững (commit, `PROJECT_STATUS.md`, hoặc memory MCP nếu có), không để chỉ nằm trong hội thoại.
- Dùng subagent cho tìm kiếm rộng để kết quả trung gian không chiếm context chính.

## 5. Cài skill / plugin / MCP server mới

- **Không tự cài khi người dùng chưa duyệt.** Chỉ đề xuất (tên, nguồn, lượt cài, lý do); không chạy `npx skills add ... -y` hay lệnh cài tương tự trước khi có đồng ý rõ ràng.
- **Quét trước khi cài:** tải về thư mục tạm, đọc nội dung, chạy `skillspector scan <thư mục> --no-llm`; báo cáo điểm rủi ro và các phát hiện cho người dùng. Phát hiện HIGH/CRITICAL phải được giải thích và người dùng chấp nhận lại.
- **Ghim phiên bản:** cài theo commit hoặc phiên bản cụ thể đã quét, không cài nhánh mặc định đang thay đổi.
- **Không cài** skill gửi mã nguồn / dữ liệu ra dịch vụ bên ngoài, hoặc tự bật hook can thiệp mọi phiên, nếu người dùng chưa chấp nhận rủi ro đó.

## 6. Công cụ có sẵn (khi môi trường đã cài)

| Việc | Dùng |
|---|---|
| Tìm nội dung | `rg` / Grep |
| Tìm file | `fd` / Glob |
| Bản đồ symbol | `tools/ai-agent-setup/repomap.sh <dir>`, `ctags -x` |
| Tìm skill (chỉ để đề xuất, xem mục 5) | skill `find-skills` / `npx skills find <từ khoá>` |
| Xử lý JSON | `jq` (lọc trước khi in) |
| Tác vụ phụ / embedding cục bộ (không gửi dữ liệu ra ngoài) | Ollama `127.0.0.1:11434`: `llama3.2:3b` (tóm tắt, phân loại nhanh; CPU ~30 token/s), `nomic-embed-text` (vector 768 chiều). Không dùng để ra quyết định nghiệp vụ hay sinh mã cuối cùng. |
| Ghi nhớ dài hạn giữa các phiên | MCP `memory` (knowledge graph, file cục bộ). **Không lưu secret, dữ liệu khách hàng, nhà cung cấp, giá thầu.** |
