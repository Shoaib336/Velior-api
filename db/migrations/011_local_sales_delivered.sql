-- Velior: local and PR sales skip admin confirmation (2026-11-25). New ones are
-- saved as delivered; this moves the ones already waiting there too.
-- Run once, after 010:
--   mysql -u <user> -p velior_fragrances < db/migrations/011_local_sales_delivered.sql

UPDATE orders
   SET status = 'delivered',
       in_progress_at = COALESCE(in_progress_at, placed_at),
       delivered_at = placed_at
 WHERE channel IN ('local', 'pr')
   AND status IN ('confirmed', 'in_progress');
