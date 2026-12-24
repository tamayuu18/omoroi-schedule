-- 土日（土曜・日曜）用の受付時間。
-- NULL の場合は平日と同じ available_start_hour / available_end_hour を使う。
alter table booking_pages
  add column if not exists weekend_start_hour int,
  add column if not exists weekend_end_hour int;
