-- Cài đặt kiểm soát: cho phép máy chủ trả lời nút "Tìm máy chủ" của ứng dụng (UDP broadcast trong mạng LAN).
-- Máy chủ chỉ trả lời tên máy chủ và phiên bản, không trả dữ liệu nghiệp vụ. Đổi giá trị qua Maker-Checker (/master/control-settings).
-- Máy chủ còn có công tắc cứng DISCOVERY_ENABLED=false trong .env (không mở cổng UDP, ưu tiên hơn cài đặt này).
INSERT INTO system_settings (key, value, description) VALUES
  ('network.discovery_enabled', 'true'::jsonb,
   'Cho phép ứng dụng tự tìm máy chủ này trong mạng LAN (nút "Tìm máy chủ"). Máy chủ chỉ cho biết tên và phiên bản. false: máy chủ không trả lời')
ON CONFLICT (key) DO NOTHING;
