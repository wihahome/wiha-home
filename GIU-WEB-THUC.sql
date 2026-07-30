-- ============================================================================
--  GIỮ WEB WIHA HOME KHÔNG BỊ NGỦ  (chạy trong Supabase → SQL Editor)
-- ============================================================================
--
--  Vì sao cần: gói Free của Render cho web "ngủ" sau 15 phút không ai truy cập.
--  Người vào đầu tiên sau đó phải chờ 30–60 giây.
--
--  Cách làm: nhờ chính Supabase tự ghé thăm web mỗi 10 phút, nên web không bao
--  giờ rảnh đủ 15 phút để ngủ. Không cần đăng ký thêm dịch vụ nào.
--
--  CÁCH DÙNG: mở Supabase → SQL Editor → dán TOÀN BỘ file này → bấm Run.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- BƯỚC 1: Bật 2 tiện ích cần thiết
--   pg_cron = đặt lịch chạy tự động
--   pg_net  = gọi vào địa chỉ web
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net;


-- ---------------------------------------------------------------------------
-- BƯỚC 2: Xoá lịch cũ (để chạy lại file này nhiều lần không bị trùng)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from cron.job where jobname = 'giu-web-thuc') then
    perform cron.unschedule('giu-web-thuc');
  end if;
end $$;


-- ---------------------------------------------------------------------------
-- BƯỚC 3: Đặt lịch ghé thăm web mỗi 10 phút
--
--   Đang dùng: CHỈ TRONG GIỜ KHÁCH MUA HÀNG (6h–23h giờ Việt Nam)
--   → tiết kiệm hạn mức 750 giờ/tháng của Render, vẫn không ngủ lúc có khách.
--
--   Ghi chú: cron của Supabase chạy theo giờ UTC. Việt Nam = UTC+7.
--   6h–23h VN  =  23h hôm trước đến 16h UTC  →  viết là "23,0-16"
--
--   Muốn chạy 24/24 thì đổi '*/10 23,0-16 * * *' thành '*/10 * * * *'
--   (nhưng sẽ dùng gần hết 750 giờ/tháng — xem cảnh báo ở cuối file)
-- ---------------------------------------------------------------------------
select cron.schedule(
  'giu-web-thuc',
  '*/10 23,0-16 * * *',
  $$ select net.http_get('https://wiha-home.onrender.com/api/health') $$
);


-- ---------------------------------------------------------------------------
-- BƯỚC 4: Kiểm tra đã đặt lịch thành công
-- ---------------------------------------------------------------------------
select jobid, jobname, schedule, active
from cron.job
where jobname = 'giu-web-thuc';
--  Kết quả mong đợi: 1 dòng, cột active = true


-- ============================================================================
--  XEM LỊCH SỬ CHẠY (chạy riêng lệnh này sau ~15 phút để xác nhận)
-- ============================================================================
--  select status, start_time, return_message
--  from cron.job_run_details
--  where jobid = (select jobid from cron.job where jobname = 'giu-web-thuc')
--  order by start_time desc
--  limit 10;
--
--  Cột status = 'succeeded' là đang chạy tốt.


-- ============================================================================
--  MUỐN TẮT ĐI (ví dụ khi đã nâng gói Render Starter thì không cần nữa)
-- ============================================================================
--  select cron.unschedule('giu-web-thuc');


-- ============================================================================
--  ⚠ CẢNH BÁO VỀ HẠN MỨC RENDER FREE
-- ============================================================================
--  Render Free cho 750 giờ chạy/tháng, tính cho CẢ TÀI KHOẢN.
--
--  • Chạy 6h–23h (như file này)  → ~540 giờ/tháng  → an toàn ✅
--  • Chạy 24/24                  → ~740 giờ/tháng  → sát mức, dễ vượt ⚠
--
--  Dù chọn cách nào: ĐỪNG tạo thêm web service Free thứ hai trên Render,
--  vì hai service cộng lại sẽ vượt 750 giờ và cả hai bị dừng tới đầu tháng sau.
-- ============================================================================
