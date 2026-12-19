# Bộ công cụ giảm token cho AI coding agent: khuyến nghị và prompt cài đặt

Nghiên cứu ngày 11/12/2026. Nguồn: tài liệu chính thức Claude Code ("Manage costs effectively", code.claude.com/docs/en/costs), AutoScout24 Tech Blog ("3 techniques to reduce token consumption"), Milvus blog ("7 best open-source tools for Claude Code context management"), một benchmark độc lập trên r/ClaudeAI ("I benchmarked 5 token saving tools across Codex and Claude Code"), cùng số liệu GitHub của từng repo.

## Kết luận chính

1. **Con số "giảm 60–95%" thường là số tự công bố, không phải số đo độc lập.** Benchmark độc lập cho thấy Caveman quảng cáo 65% nhưng đo được **8,5%**, RTK quảng cáo 60–90% nhưng đo được tối đa **khoảng 32%**. Code graph là nhóm cho kết quả thật.
2. **Đòn bẩy lớn nhất miễn phí, không cần cài gì** (theo Anthropic): `/clear` giữa các việc, giữ `CLAUDE.md` dưới 200 dòng và chuyển phần quy trình sang skills, dùng model nhỏ hơn cho việc đơn giản (`/model`, `/effort`), giao việc nhiều output cho subagent, tắt MCP server không dùng, ưu tiên CLI hơn MCP.
3. **Cài theo ba nhóm**, mỗi nhóm xử lý một nguồn lãng phí khác nhau:
   - Nén output của lệnh (RTK).
   - Bản đồ code để không phải đọc cả file (LSP, code-review-graph).
   - Đo lường (ccusage).

## Bảng khuyến nghị

| # | Công cụ | Giảm token ở đâu | Bằng chứng | Rủi ro / lưu ý | Khuyến nghị |
|---|---|---|---|---|---|
| 0 | Thực hành chuẩn của Anthropic (không cần cài) | Mọi nơi | Tài liệu chính thức | Không có | **Bắt buộc** |
| 1 | **ccusage** (`ccusage/ccusage`, MIT, khoảng 20k sao) | Đo lường: không đo thì không biết tiết kiệm được bao nhiêu | Công cụ đo, chỉ đọc log cục bộ | Thấp | **Cài trước tiên** |
| 2 | **Code intelligence plugin (LSP)** cho TypeScript (backend) và Dart (frontend) | Một lệnh "go to definition" thay cho grep rồi đọc nhiều file | Tài liệu chính thức Claude Code | Thấp, chạy cục bộ | **Nên cài** |
| 3 | **RTK** (`rtk-ai/rtk`, Apache-2.0, khoảng 89k sao) | Nén output của git, test, build, ls trước khi vào context | Đo độc lập tối đa khoảng 32% (tự công bố 60–90%) | Hook bọc mọi lệnh Bash: có thể cắt mất dòng lỗi quan trọng. Cần đối chiếu khi test fail | **Nên cài**, theo dõi 1 tuần |
| 4 | **code-review-graph** (`tirth8205/code-review-graph`, MIT, khoảng 33k sao) | Graph cấu trúc code bằng Tree-sitter, chỉ đọc phần liên quan | Đo độc lập ghi nhận là "real"; AutoScout24 dùng hằng ngày | Chạy cục bộ, cần build index | **Nên cài** cho repo lớn |
| 5 | **Serena** (`oraios/serena`, khoảng 32k sao) | Truy xuất và sửa code theo symbol qua LSP | Phổ biến, được AutoScout24 dẫn | License ghi "Other", cần đọc trước. Trùng vai trò với #2 và #4 | Tuỳ chọn, chọn **một** trong #4 hoặc #5 |
| 6 | **Caveman** (`JuliusBrussee/caveman`, Apache-2.0, khoảng 126k sao) | Rút gọn câu trả lời của AI | Đo độc lập chỉ **8,5%** | Văn phong cụt, không hợp tài liệu gửi lãnh đạo. Trùng ý tưởng với Ponytail đã cài | Tuỳ chọn, chỉ bật khi cần |
| 7 | **Token Savior** (`Mibayy/token-savior`, MIT, khoảng 1,2k sao) | Điều hướng code theo cấu trúc, kèm bộ nhớ | Chỉ có benchmark tự công bố (-80%) | Repo nhỏ, ít người kiểm chứng | Thử nghiệm, **không** dùng mặc định |
| ✗ | Claude Context (`zilliztech`), Context7 (`upstash`) | Tìm kiếm ngữ nghĩa, tra tài liệu | Phổ biến | **Gửi code hoặc câu hỏi ra dịch vụ bên ngoài** (embedding API, vector DB cloud, máy chủ Upstash) | **Không dùng** với repo ngân hàng |
| ✗ | Repomix | Đóng gói cả repo thành một file | Phổ biến | Làm **tăng** token khi dùng với agent, chỉ hợp khi dán vào chat | Không cần |

Đã cài trước đó, tận dụng được: **Ponytail** (viết ít code hơn), **OmniRoute** / LiteLLM (định tuyến việc nhẹ sang model rẻ hoặc miễn phí), **SkillSpector** (quét bảo mật skill trước khi cài).

---

## PROMPT GIAO AI TỰ CÀI ĐẶT

Sao chép nguyên khối dưới đây gửi cho Claude Code hoặc agent tương đương, **trên máy cá nhân**, không chạy trên máy chủ sản xuất.

```text
Vai trò: Kỹ sư DevOps / AI Infrastructure. Nhiệm vụ: cài bộ công cụ giảm token cho AI coding agent trên máy này, đo hiệu quả trước và sau, rồi báo cáo. Môi trường ngân hàng: bảo mật và tính đúng đắn ưu tiên hơn tốc độ.

NGUYÊN TẮC BẮT BUỘC
1. Không bịa tên repo, package hay lệnh cài. Với mỗi công cụ: mở README chính thức của đúng repo nêu dưới đây, làm theo hướng dẫn cài trong đó. Kiểm tra owner/repo khớp chính xác (cảnh giác typosquat: gói trùng tên trên PyPI/npm có thể không phải dự án gốc).
2. Trước khi cài: đọc script cài đặt (install.sh, postinstall, hooks). Nếu thấy gửi dữ liệu ra ngoài, đọc ~/.ssh, ~/.aws hoặc biến môi trường chứa secret thì DỪNG và báo.
3. Skill và plugin: quét bằng NVIDIA SkillSpector trước khi cài (`skillspector scan <dir> --no-llm`). Kết quả CRITICAL thì đọc bằng chứng, phân loại thật hay báo nhầm, rồi báo lại. Chưa được duyệt thì không tự cài.
4. Cài ở mức user (~/.claude, uv tool, npm -g), KHÔNG commit vào repo dự án. Ghim phiên bản hoặc commit đã cài vào ~/.claude/token-tools-installed.txt.
5. Không cài công cụ gửi mã nguồn hoặc câu hỏi ra dịch vụ bên ngoài (embedding API, vector DB cloud, docs-as-a-service). Mọi thứ phải chạy cục bộ.
6. Không bật tính năng thay đổi hành vi toàn cục (hook SessionStart ép chế độ, statusline của bên thứ ba) khi chưa hỏi tôi.
7. Mỗi bước phải có xác minh thật (--version, --help, lệnh thử). Không ghi "OK" khi chưa chạy.

BƯỚC 0: ĐO BASELINE
- Cài ccusage (repo: github.com/ccusage/ccusage). Chạy báo cáo usage hiện tại, lưu ra ~/.claude/token-baseline.md.
- Trong một phiên Claude Code ở repo dự án, chạy /context và ghi lại: dung lượng system prompt, CLAUDE.md, MCP tools, skills.

BƯỚC 1: CẤU HÌNH MIỄN PHÍ (không cài gì)
- Liệt kê MCP server đang bật. Đề xuất tắt những server không dùng trong 2 tuần qua, chờ tôi duyệt rồi mới tắt.
- Đo số dòng CLAUDE.md của dự án. Nếu trên 200 dòng, đề xuất phần nào chuyển sang skill (chỉ đề xuất, không tự sửa).
- Đề xuất cấu hình model mặc định và effort cho việc nhẹ, và model nhỏ cho subagent.

BƯỚC 2: CODE INTELLIGENCE (LSP)
- Theo tài liệu code.claude.com/docs/en/plugins/code-intelligence, cài plugin language server cho TypeScript và Dart từ marketplace chính thức. Xác minh bằng /plugin và một lệnh go-to-definition thử.

BƯỚC 3: RTK, nén output lệnh
- Repo: github.com/rtk-ai/rtk. Cài theo README, chạy `rtk --version`.
- Bật tích hợp Claude Code theo README. Sau đó chạy thử test backend (npm test) qua RTK, đối chiếu output gốc: dòng lỗi và stack trace phải còn đủ. Nếu RTK làm mất thông tin lỗi, tắt cho lệnh test và báo lại.

BƯỚC 4: BẢN ĐỒ CODE (chọn MỘT)
- Mặc định: code-review-graph (github.com/tirth8205/code-review-graph). Cài theo README, build graph cho repo dự án, xác minh bằng một truy vấn "ai gọi hàm X".
- Chỉ cài Serena (github.com/oraios/serena) nếu code-review-graph không chạy được. Đọc LICENSE trước và báo tôi loại license.

BƯỚC 5: TUỲ CHỌN, CHƯA BẬT MẶC ĐỊNH
- Caveman (github.com/JuliusBrussee/caveman): chỉ tải về và quét SkillSpector, chưa bật. Báo lại cách bật hoặc tắt theo từng phiên.

BƯỚC 6: ĐO LẠI VÀ BÁO CÁO
- Làm lại đúng một tác vụ mẫu như lúc baseline (ví dụ: "giải thích luồng phê duyệt PR trong backend/src/modules/pr"), so sánh token bằng ccusage và /context.
- Báo cáo dạng bảng: Công cụ | Phiên bản/commit | Trạng thái (Đã cài / Bỏ qua / Cần duyệt) | Lệnh xác minh và kết quả | Token trước/sau | Rủi ro còn lại.
- Ghi rõ chỗ nào là số đo thật, chỗ nào là số nhà phát triển tự công bố.
- Cuối báo cáo: lệnh gỡ cài đặt cho từng công cụ.

KHÔNG ĐƯỢC CÀI: Claude Context (zilliztech), Context7 (upstash), hoặc bất kỳ công cụ nào gửi mã nguồn ra ngoài. Không cài gói trùng tên trên PyPI/npm nếu README chính thức không chỉ định.
```

## Kỳ vọng thực tế

- Mức giảm hợp lý khi kết hợp thực hành chuẩn, LSP/graph và RTK: **khoảng 20–40% token mỗi phiên**. Đây là ước tính, cần đo bằng Bước 0 và Bước 6. Không nên kỳ vọng 90%.
- Phần tiết kiệm lớn nhất thường đến từ thói quen dùng (`/clear`, prompt cụ thể, chọn đúng model) chứ không phải từ công cụ.
