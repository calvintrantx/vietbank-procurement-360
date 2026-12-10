-- Cài đặt kiểm soát: cho phép ứng dụng cài đặt (Windows / Android / iOS) hiện ô "Ghi nhớ mật khẩu".
-- Mật khẩu chỉ lưu trên máy người dùng trong kho an toàn của hệ điều hành (Windows Credential Manager,
-- Android Keystore, iOS Keychain), máy chủ không lưu. Đổi giá trị qua Maker-Checker (/master/control-settings).
-- Máy chủ còn có công tắc cứng ALLOW_REMEMBER_PASSWORD=false trong .env (ưu tiên hơn cài đặt này).
INSERT INTO system_settings (key, value, description) VALUES
  ('auth.allow_remember_password', 'true'::jsonb,
   'Cho phép ứng dụng cài đặt ghi nhớ mật khẩu trên máy người dùng (kho an toàn của hệ điều hành). false: ẩn ô và xoá mật khẩu đã lưu ở lần mở ứng dụng tiếp theo')
ON CONFLICT (key) DO NOTHING;
