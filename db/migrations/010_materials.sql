-- Velior: raw materials and bottling (2026-11-16). Production no longer
-- brings in finished 30 / 50 ML perfume: it buys materials (oil, bottles,
-- boxes, alcohol…), which have their own stock and average cost. Bottling
-- then turns materials into bottles of a product size: the materials used
-- come off their stock and the bottles go onto the size's stock, priced at
-- what those materials cost.
-- Run once, after 009:
--   mysql -u <user> -p velior_fragrances < db/migrations/010_materials.sql
-- Old perfume batches stay as they are (product_id set, material_id NULL).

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

-- A batch line is either a material (new) or a product size (old batches).
ALTER TABLE stock_purchases
  ADD COLUMN material_id INT UNSIGNED DEFAULT NULL AFTER product_id,
  ADD COLUMN unit VARCHAR(10) NOT NULL DEFAULT '' AFTER size_label,
  ADD CONSTRAINT fk_purchase_material FOREIGN KEY (material_id) REFERENCES materials (id) ON DELETE SET NULL;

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
