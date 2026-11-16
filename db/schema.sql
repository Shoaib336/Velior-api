-- Velior: full schema for a fresh database (includes the admin tables).
--   mysql -u <user> -p -e "CREATE DATABASE velior_fragrances CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
--   mysql -u <user> -p velior_fragrances < db/schema.sql
--   mysql -u <user> -p velior_fragrances < db/seed.sql

CREATE TABLE IF NOT EXISTS products (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  slug VARCHAR(60) NOT NULL,
  name VARCHAR(120) NOT NULL,
  audience ENUM('unisex','men','women') NOT NULL DEFAULT 'unisex',
  is_set TINYINT(1) NOT NULL DEFAULT 0,
  excerpt VARCHAR(300) NOT NULL DEFAULT '',
  notes JSON NULL,
  images JSON NULL,
  detail JSON NULL,
  stock INT UNSIGNED NOT NULL DEFAULT 0,      -- unused since 008: stock is per size
  unit_cost INT UNSIGNED NOT NULL DEFAULT 0,  -- unused since 008: cost is per size
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS product_sizes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  label VARCHAR(30) NOT NULL,
  price INT UNSIGNED NOT NULL,
  sale_price INT UNSIGNED DEFAULT NULL,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  unit_cost INT UNSIGNED NOT NULL DEFAULT 0,  -- average purchase cost per unit
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_size (product_id, label),
  CONSTRAINT fk_size_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS promo_codes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(40) NOT NULL,
  discount_rate DECIMAL(4,3) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_promo_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS orders (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_number VARCHAR(24) DEFAULT NULL,
  customer_name VARCHAR(120) NOT NULL,
  customer_gender ENUM('male','female') NULL DEFAULT NULL,
  whatsapp VARCHAR(20) NOT NULL,
  address TEXT NOT NULL,
  payment_method VARCHAR(40) NOT NULL DEFAULT 'Cash on Delivery',
  channel ENUM('online','local','pr') NOT NULL DEFAULT 'online',
  status ENUM('confirmed','in_progress','delivered','cancelled') NOT NULL DEFAULT 'confirmed',
  estimated_delivery VARCHAR(60) NOT NULL DEFAULT '3-5 Days',
  promo_code VARCHAR(40) DEFAULT NULL,
  items_count INT UNSIGNED NOT NULL,
  subtotal INT UNSIGNED NOT NULL,
  discount_rate DECIMAL(4,3) NOT NULL DEFAULT 0.000,
  discount INT UNSIGNED NOT NULL DEFAULT 0,
  delivery_fee INT UNSIGNED NOT NULL DEFAULT 0,
  total INT UNSIGNED NOT NULL,
  placed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at TIMESTAMP NULL DEFAULT NULL,
  in_progress_at TIMESTAMP NULL DEFAULT NULL,
  delivered_at TIMESTAMP NULL DEFAULT NULL,
  cancelled_at TIMESTAMP NULL DEFAULT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_order_number (order_number),
  KEY idx_orders_status (status),
  KEY idx_orders_placed (placed_at),
  KEY idx_orders_promo (promo_code),
  KEY idx_orders_gender (customer_gender),
  KEY idx_orders_channel (channel)
) ENGINE=InnoDB AUTO_INCREMENT=1001 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS order_items (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id INT UNSIGNED NOT NULL,
  product_id INT UNSIGNED DEFAULT NULL,
  slug VARCHAR(60) NOT NULL,
  product_name VARCHAR(120) NOT NULL,
  size_label VARCHAR(30) NOT NULL,
  qty INT UNSIGNED NOT NULL,
  unit_price INT UNSIGNED NOT NULL,
  unit_cost INT UNSIGNED NOT NULL DEFAULT 0,  -- purchase price per unit when sold
  PRIMARY KEY (id),
  KEY idx_items_order (order_id),
  KEY idx_items_slug (slug),
  CONSTRAINT fk_item_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_item_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS contact_messages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL,
  phone VARCHAR(20) DEFAULT NULL,
  message TEXT NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_contact_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS admins (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(80) NOT NULL,
  email VARCHAR(160) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  token_version INT UNSIGNED NOT NULL DEFAULT 0,
  reset_token_hash CHAR(64) NULL DEFAULT NULL,
  reset_expires_at TIMESTAMP NULL DEFAULT NULL,
  last_login_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_admin_email (email),
  KEY idx_admin_reset (reset_token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS testimonials (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(80) NOT NULL,
  text VARCHAR(400) NOT NULL,
  reviewed_at DATE NOT NULL,
  featured TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_testimonials_reviewed (reviewed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS faqs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  category ENUM('Product','Discovery','Shipping','Payments') NOT NULL,
  question VARCHAR(200) NOT NULL,
  answer VARCHAR(1000) NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_faqs_order (sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One JSON row per section (store, announcement, contact, socials, stats).
-- Missing rows use the API's built-in defaults.
CREATE TABLE IF NOT EXISTS settings (
  section VARCHAR(30) NOT NULL,
  data JSON NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Raw materials (oil, bottles, boxes…) bought in production and used in bottling.
CREATE TABLE IF NOT EXISTS materials (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(80) NOT NULL,
  kind ENUM('oil','bottle','box','other') NOT NULL DEFAULT 'other',
  unit ENUM('ml','g','pcs') NOT NULL DEFAULT 'pcs',
  product_id INT UNSIGNED DEFAULT NULL,        -- oil: the fragrance it makes
  size_label VARCHAR(30) NOT NULL DEFAULT '',  -- bottle / box: the size it's for ('' = any)
  stock DECIMAL(14,2) NOT NULL DEFAULT 0,
  unit_cost DECIMAL(14,4) NOT NULL DEFAULT 0,  -- average cost per ml / g / piece
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_materials_name (name),
  CONSTRAINT fk_material_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS stock_purchases (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED DEFAULT NULL,
  material_id INT UNSIGNED DEFAULT NULL,       -- set on material batches; old ones name a product size
  product_name VARCHAR(120) NOT NULL,          -- product or material name
  size_label VARCHAR(30) NOT NULL DEFAULT '',
  unit VARCHAR(10) NOT NULL DEFAULT '',
  qty INT UNSIGNED NOT NULL,
  unit_cost INT UNSIGNED NOT NULL,
  total_cost INT UNSIGNED NOT NULL DEFAULT 0,
  costs JSON NULL,                             -- optional breakdown: [{ label, amount }]
  supplier VARCHAR(120) NOT NULL DEFAULT '',
  note VARCHAR(200) NOT NULL DEFAULT '',
  purchased_on DATE NOT NULL,
  status ENUM('ordered','received') NOT NULL DEFAULT 'received',
  received_on DATE NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_purchases_on (purchased_on),
  KEY idx_purchases_status (status),
  CONSTRAINT fk_purchase_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL,
  CONSTRAINT fk_purchase_material FOREIGN KEY (material_id) REFERENCES materials (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS expenses (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  spent_on DATE NOT NULL,
  category VARCHAR(40) NOT NULL,
  amount INT UNSIGNED NOT NULL,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_expenses_on (spent_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS partner_stores (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  city VARCHAR(80) NOT NULL DEFAULT '',
  contact_name VARCHAR(120) NOT NULL DEFAULT '',
  phone VARCHAR(20) NOT NULL DEFAULT '',
  address VARCHAR(300) NOT NULL DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS partner_invoices (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  store_id INT UNSIGNED NOT NULL,
  invoice_no INT UNSIGNED NOT NULL,            -- 1, 2, 3… per store
  issued_on DATE NOT NULL,
  items_count INT UNSIGNED NOT NULL DEFAULT 0,
  total INT UNSIGNED NOT NULL DEFAULT 0,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_partner_invoice_no (store_id, invoice_no),
  KEY idx_partner_invoices_issued (issued_on),
  CONSTRAINT fk_partner_invoice_store FOREIGN KEY (store_id) REFERENCES partner_stores (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS partner_invoice_items (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id INT UNSIGNED NOT NULL,
  product_id INT UNSIGNED DEFAULT NULL,
  slug VARCHAR(60) NOT NULL,
  product_name VARCHAR(120) NOT NULL,
  size_label VARCHAR(30) NOT NULL,
  qty INT UNSIGNED NOT NULL,
  unit_price INT UNSIGNED NOT NULL,
  unit_cost INT UNSIGNED NOT NULL DEFAULT 0,   -- purchase price per unit when supplied
  PRIMARY KEY (id),
  KEY idx_partner_items_invoice (invoice_id),
  CONSTRAINT fk_partner_item_invoice FOREIGN KEY (invoice_id) REFERENCES partner_invoices (id) ON DELETE CASCADE,
  CONSTRAINT fk_partner_item_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS partner_payments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id INT UNSIGNED NOT NULL,
  amount INT UNSIGNED NOT NULL,
  paid_on DATE NOT NULL,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_partner_payments_invoice (invoice_id),
  CONSTRAINT fk_partner_payment_invoice FOREIGN KEY (invoice_id) REFERENCES partner_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Investors: money in/out and monthly profit payouts (see migration 009).
CREATE TABLE IF NOT EXISTS investors (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL DEFAULT '',
  profit_rate DECIMAL(5,2) NOT NULL DEFAULT 0.00,  -- % of net investment paid each month
  note VARCHAR(300) NOT NULL DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Money the investor put in ('invest') or took back ('withdraw').
CREATE TABLE IF NOT EXISTS investor_investments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  investor_id INT UNSIGNED NOT NULL,
  kind ENUM('invest','withdraw') NOT NULL DEFAULT 'invest',
  amount INT UNSIGNED NOT NULL,
  made_on DATE NOT NULL,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_investments_investor (investor_id, made_on),
  CONSTRAINT fk_investment_investor FOREIGN KEY (investor_id) REFERENCES investors (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Profit paid to the investor for a month ("2026-10"); several part-payments allowed.
CREATE TABLE IF NOT EXISTS investor_payouts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  investor_id INT UNSIGNED NOT NULL,
  month CHAR(7) NOT NULL,
  amount INT UNSIGNED NOT NULL,
  paid_on DATE NOT NULL,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_payouts_investor (investor_id, month),
  CONSTRAINT fk_payout_investor FOREIGN KEY (investor_id) REFERENCES investors (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Bottling: materials turned into bottles of a product size.
CREATE TABLE IF NOT EXISTS bottlings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED DEFAULT NULL,
  product_name VARCHAR(120) NOT NULL,
  size_label VARCHAR(30) NOT NULL,
  qty INT UNSIGNED NOT NULL,
  unit_cost INT UNSIGNED NOT NULL,
  total_cost INT UNSIGNED NOT NULL,
  made_on DATE NOT NULL,
  note VARCHAR(200) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_bottlings_on (made_on),
  CONSTRAINT fk_bottling_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What one bottling used, at the material's cost on the day.
CREATE TABLE IF NOT EXISTS bottling_materials (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  bottling_id INT UNSIGNED NOT NULL,
  material_id INT UNSIGNED DEFAULT NULL,
  material_name VARCHAR(80) NOT NULL,
  unit VARCHAR(10) NOT NULL,
  qty DECIMAL(14,2) NOT NULL,
  unit_cost DECIMAL(14,4) NOT NULL,
  cost DECIMAL(14,2) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_bm_bottling (bottling_id),
  CONSTRAINT fk_bm_bottling FOREIGN KEY (bottling_id) REFERENCES bottlings (id) ON DELETE CASCADE,
  CONSTRAINT fk_bm_material FOREIGN KEY (material_id) REFERENCES materials (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
