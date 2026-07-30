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
-- BƯỚC 3: Đặt lịch ghé thăm web mỗi 10 phút — CHẠY 24/24
--
--   '*/10 * * * *'  =  cứ 10 phút một lần, suốt ngày đêm.
--   Web luôn tỉnh, khách vào bất kỳ giờ nào cũng không thấy màn hình chờ.
--
--   ⚠ Dùng ~720–744 giờ/tháng trong hạn mức 750 giờ của Render Free.
--     Xem phần cảnh báo ở cuối file.
--
--   Nếu sau này muốn tiết kiệm hạn mức (chỉ chạy 6h–23h giờ Việt Nam),
--   đổi dòng schedule thành:  '*/10 23,0-16 * * *'
--   (cron Supabase chạy theo giờ UTC; Việt Nam = UTC+7)
-- ---------------------------------------------------------------------------
select cron.schedule(
  'giu-web-thuc',
  '*/10 * * * *',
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
--  ⚠ CẢNH BÁO VỀ HẠN MỨC RENDER FREE  (đọc kỹ vì đang chạy 24/24)
-- ============================================================================
--  Render Free cho 750 giờ chạy/tháng, tính cho CẢ TÀI KHOẢN (mọi service).
--
--  Chạy 24/24 sẽ dùng:
--    • Tháng 30 ngày → 720 giờ  → còn dư 30 giờ
--    • Tháng 31 ngày → 744 giờ  → CHỈ CÒN DƯ 6 GIỜ
--
--  Hệ quả nếu vượt 750 giờ: Render DỪNG web tới đầu tháng sau.
--
--  Vì vậy khi chạy 24/24, TUYỆT ĐỐI:
--    1. Không tạo thêm web service Free thứ hai trên Render.
--    2. Theo dõi hạn mức mỗi 1–2 tuần tại:
--       https://dashboard.render.com/billing#free-usage
--
--  Nếu thấy sắp vượt, có 2 cách xử lý:
--    a) Đổi schedule về '*/10 23,0-16 * * *'  (6h–23h VN, ~540 giờ/tháng)
--    b) Nâng Render Starter $7/tháng — hết lo hạn mức, và không cần
--       script này nữa (chạy: select cron.unschedule('giu-web-thuc');)
-- ============================================================================
