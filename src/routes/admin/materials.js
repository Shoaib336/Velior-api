// Raw materials and bottling.
//
// Materials (oil, bottles, boxes, alcohol…) come in through production
// batches (stockPurchases.js) and sit in stock at an average cost per ml /
// g / piece. Bottling turns them into finished bottles of one product size:
// the materials used come off their stock, the bottles go onto the size's
// stock, and the size's purchase price (used for cost of goods) takes the
// cost of the materials that went into them.
import { Router } from 'express';
import { z } from 'zod';
import pool, { transaction } from '../../db.js';
import { HttpError, fieldError, idParam, isDuplicate, ok, paging, parse } from '../../lib/http.js';
import { dayKey, isDayKey } from '../../lib/dates.js';
import { addMaterial, addToSize, lockMaterials, lockSize, round2, round4, takeMaterial } from '../../lib/materials.js';

const router = Router();
const n = Number;

/* ── Materials ─────────────────────────────────────────────────────────── */

const materialFields = {
  name: z.string({ error: 'Name the material' }).trim().min(1, 'Name the material').max(80),
  kind: z.enum(['oil', 'bottle', 'box', 'other'], { error: 'Pick a type' }),
  unit: z.enum(['ml', 'g', 'pcs'], { error: 'Pick a unit' }),
  // Oil: the fragrance it makes. Bottle / box: the size it's for.
  slug: z.string().trim().max(60).nullable(),
  size: z.string().trim().max(30),
  note: z.string().trim().max(200),
};

const materialSchema = z.object({
  ...materialFields,
  slug: materialFields.slug.default(null),
  size: materialFields.size.default(''),
  note: materialFields.note.default(''),
});

// No defaults here: zod 4 would fill them in for fields left out of a PATCH.
const materialPatchSchema = z.object(materialFields).partial();

const recountSchema = z
  .number({ error: 'Enter the stock' })
  .min(0, "Stock can't be negative")
  .max(100_000_000, 'That is too much');

const shapeMaterial = (m) => {
  const stock = n(m.stock);
  const unitCost = n(m.unit_cost);
  return {
    id: m.id,
    name: m.name,
    kind: m.kind,
    unit: m.unit,
    slug: m.slug ?? null,
    productName: m.product_name ?? null,
    size: m.size_label || '',
    stock,
    unitCost,
    value: Math.round(stock * unitCost),
    note: m.note,
    // Batches still being made, so the page can show what's on the way.
    onOrder: n(m.on_order ?? 0),
  };
};

const MATERIAL_SELECT = `
  SELECT m.*, p.slug, p.name AS product_name,
         (SELECT COALESCE(SUM(qty), 0) FROM stock_purchases sp WHERE sp.material_id = m.id AND sp.status = 'ordered') AS on_order
    FROM materials m LEFT JOIN products p ON p.id = m.product_id`;

const KIND_ORDER = "FIELD(m.kind, 'oil', 'bottle', 'box', 'other'), m.name";

/** → { materials, summary: { count, value } } */
router.get('/materials', async (req, res) => {
  const [rows] = await pool.query(`${MATERIAL_SELECT} ORDER BY ${KIND_ORDER}`);
  const materials = rows.map(shapeMaterial);
  ok(res, { materials, summary: { count: materials.length, value: materials.reduce((s, m) => s + m.value, 0) } });
});

const productIdOf = async (conn, slug) => {
  if (!slug) return null;
  const [[p]] = await conn.query('SELECT id FROM products WHERE slug = ?', [slug]);
  if (!p) throw fieldError(404, 'slug', 'Product not found');
  return p.id;
};

const findMaterial = async (conn, id) => {
  const [[row]] = await conn.query(`${MATERIAL_SELECT} WHERE m.id = ?`, [id]);
  return row && shapeMaterial(row);
};

const duplicateName = (err) => {
  if (isDuplicate(err)) throw fieldError(409, 'name', 'A material with this name already exists');
  throw err;
};

router.post('/materials', async (req, res) => {
  const body = parse(materialSchema, req.body);
  const productId = await productIdOf(pool, body.slug);
  const [inserted] = await pool
    .query('INSERT INTO materials (name, kind, unit, product_id, size_label, note) VALUES (?, ?, ?, ?, ?, ?)', [
      body.name,
      body.kind,
      body.unit,
      productId,
      body.size,
      body.note,
    ])
    .catch(duplicateName);
  ok(res, { material: await findMaterial(pool, inserted.insertId) }, 'Material added', 201);
});

// Details any time. `stock` is a recount (spillage, a miscount): the units
// change, the average cost per unit stays.
router.patch('/materials/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(materialPatchSchema.extend({ stock: recountSchema.optional() }), req.body);
  const cols = {};
  if (body.name !== undefined) cols.name = body.name;
  if (body.kind !== undefined) cols.kind = body.kind;
  if (body.unit !== undefined) cols.unit = body.unit;
  if (body.slug !== undefined) cols.product_id = await productIdOf(pool, body.slug);
  if (body.size !== undefined) cols.size_label = body.size;
  if (body.note !== undefined) cols.note = body.note;
  if (body.stock !== undefined) cols.stock = round2(body.stock);
  if (Object.keys(cols).length) {
    const [result] = await pool.query('UPDATE materials SET ? WHERE id = ?', [cols, id]).catch(duplicateName);
    if (result.affectedRows === 0) throw new HttpError(404, 'Material not found');
  }
  const material = await findMaterial(pool, id);
  if (!material) throw new HttpError(404, 'Material not found');
  ok(res, { material }, 'Material saved');
});

// Only an empty material can go; past batches and bottlings keep its name.
router.delete('/materials/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const material = await findMaterial(pool, id);
  if (!material) throw new HttpError(404, 'Material not found');
  if (material.stock > 0) {
    throw new HttpError(409, `${material.name} still has ${material.stock} ${material.unit} in stock — recount it to 0 first`);
  }
  if (material.onOrder > 0) throw new HttpError(409, `${material.name} has a batch still in production`);
  await pool.query('DELETE FROM materials WHERE id = ?', [id]);
  ok(res, null, 'Material removed');
});

/* ── Bottling ──────────────────────────────────────────────────────────── */

const bottlingSchema = z.object({
  slug: z.string({ error: 'Pick a product' }).trim().min(1, 'Pick a product').max(60),
  size: z.string({ error: 'Pick a size' }).trim().min(1, 'Pick a size').max(30),
  qty: z
    .number({ error: 'Enter how many bottles' })
    .int('Bottles are whole numbers')
    .min(1, 'Enter how many bottles')
    .max(1_000_000, 'That is too many bottles'),
  madeOn: z
    .string()
    .refine(isDayKey, 'Pick the date')
    .refine((d) => d <= dayKey(new Date()), "The date can't be in the future")
    .default(() => dayKey(new Date())),
  note: z.string().trim().max(200).default(''),
  materials: z
    .array(
      z.object({
        materialId: z.number({ error: 'Pick a material' }).int().min(1, 'Pick a material'),
        qty: z
          .number({ error: 'Enter how much was used' })
          .positive('Enter how much was used')
          .max(100_000_000, 'That is too much'),
      }),
    )
    .min(1, 'Add the materials used')
    .max(20, 'Up to 20 materials'),
});

const shapeBottling = (b, lines = []) => ({
  id: b.id,
  slug: b.slug ?? null,
  productName: b.product_name,
  size: b.size_label,
  qty: b.qty,
  unitCost: b.unit_cost,
  totalCost: b.total_cost,
  madeOn: b.made_on,
  note: b.note,
  materials: lines.map((l) => ({
    materialId: l.material_id,
    name: l.material_name,
    unit: l.unit,
    qty: n(l.qty),
    unitCost: n(l.unit_cost),
    cost: n(l.cost),
  })),
});

const BOTTLING_SELECT = 'SELECT b.*, p.slug FROM bottlings b LEFT JOIN products p ON p.id = b.product_id';

const withLines = async (conn, rows) => {
  if (rows.length === 0) return [];
  const [lines] = await conn.query('SELECT * FROM bottling_materials WHERE bottling_id IN (?) ORDER BY id', [
    rows.map((r) => r.id),
  ]);
  return rows.map((r) =>
    shapeBottling(
      r,
      lines.filter((l) => l.bottling_id === r.id),
    ),
  );
};

/** ?slug&from&to&page&pageSize → { bottlings, total, page, pageSize, summary: { units, cost } } */
router.get('/bottlings', async (req, res) => {
  const { page, pageSize, offset } = paging(req.query);
  const where = [];
  const params = [];
  if (req.query.slug) {
    where.push('p.slug = ?');
    params.push(String(req.query.slug));
  }
  if (isDayKey(req.query.from ?? '')) {
    where.push('b.made_on >= ?');
    params.push(req.query.from);
  }
  if (isDayKey(req.query.to ?? '')) {
    where.push('b.made_on <= ?');
    params.push(req.query.to);
  }
  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await pool.query(`${BOTTLING_SELECT} ${sql} ORDER BY b.made_on DESC, b.id DESC LIMIT ? OFFSET ?`, [
    ...params,
    pageSize,
    offset,
  ]);
  const [[summary]] = await pool.query(
    `SELECT COUNT(*) AS total, COALESCE(SUM(b.qty), 0) AS units, COALESCE(SUM(b.total_cost), 0) AS cost
       FROM bottlings b LEFT JOIN products p ON p.id = b.product_id ${sql}`,
    params,
  );
  ok(res, {
    bottlings: await withLines(pool, rows),
    total: n(summary.total),
    page,
    pageSize,
    summary: { units: n(summary.units), cost: n(summary.cost) },
  });
});

// What the last bottling of this size used per bottle, to pre-fill the next:
// → { recipe: [{ materialId, perUnit }] } (empty the first time).
router.get('/bottlings/recipe', async (req, res) => {
  const [[last]] = await pool.query(
    `SELECT b.id, b.qty FROM bottlings b JOIN products p ON p.id = b.product_id
      WHERE p.slug = ? AND b.size_label = ? ORDER BY b.made_on DESC, b.id DESC LIMIT 1`,
    [String(req.query.slug ?? ''), String(req.query.size ?? '')],
  );
  if (!last) return ok(res, { recipe: [] });
  const [lines] = await pool.query(
    'SELECT material_id, qty FROM bottling_materials WHERE bottling_id = ? AND material_id IS NOT NULL ORDER BY id',
    [last.id],
  );
  ok(res, { recipe: lines.map((l) => ({ materialId: l.material_id, perUnit: round4(n(l.qty) / last.qty) })) });
});

router.post('/bottlings', async (req, res) => {
  const body = parse(bottlingSchema, req.body);
  const ids = body.materials.map((m) => m.materialId);
  const dupe = ids.findIndex((id, i) => ids.indexOf(id) !== i);
  if (dupe >= 0) throw fieldError(400, `materials.${dupe}.materialId`, 'This material is already listed');

  const result = await transaction(async (conn) => {
    const [[product]] = await conn.query('SELECT id, name FROM products WHERE slug = ?', [body.slug]);
    if (!product) throw fieldError(404, 'slug', 'Product not found');
    if (!(await lockSize(conn, product.id, body.size))) throw fieldError(400, 'size', `${product.name} has no ${body.size} size`);

    const mats = await lockMaterials(conn, ids);
    const lines = body.materials.map((line, i) => {
      const m = mats.get(line.materialId);
      if (!m) throw fieldError(404, `materials.${i}.materialId`, 'Material not found');
      const qty = round2(line.qty);
      if (m.stock + 1e-9 < qty) {
        throw fieldError(409, `materials.${i}.qty`, `Only ${m.stock} ${m.unit} of ${m.name} in stock`);
      }
      return { m, qty, cost: round2(qty * m.unit_cost) };
    });
    const totalCost = Math.round(lines.reduce((s, l) => s + l.cost, 0));
    const unitCost = Math.round(totalCost / body.qty);

    const [inserted] = await conn.query(
      `INSERT INTO bottlings (product_id, product_name, size_label, qty, unit_cost, total_cost, made_on, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [product.id, product.name, body.size, body.qty, unitCost, totalCost, body.madeOn, body.note],
    );
    for (const l of lines) {
      await takeMaterial(conn, l.m.id, l.qty);
      await conn.query(
        `INSERT INTO bottling_materials (bottling_id, material_id, material_name, unit, qty, unit_cost, cost)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [inserted.insertId, l.m.id, l.m.name, l.m.unit, l.qty, l.m.unit_cost, l.cost],
      );
    }
    const stock = await addToSize(conn, product.id, body.size, { qty: body.qty, totalCost });
    const [rows] = await conn.query(`${BOTTLING_SELECT} WHERE b.id = ?`, [inserted.insertId]);
    return { bottling: (await withLines(conn, rows))[0], product: { slug: body.slug, ...stock } };
  });
  ok(res, result, 'Bottles added to stock', 201);
});

// Undo a bottling entered by mistake: its bottles come off the size (409 if
// some were already sold) and the materials go back at what they cost.
router.delete('/bottlings/:id', async (req, res) => {
  const id = idParam(req.params.id);
  await transaction(async (conn) => {
    const [[row]] = await conn.query('SELECT * FROM bottlings WHERE id = ? FOR UPDATE', [id]);
    if (!row) throw new HttpError(404, 'Bottling not found');
    const size = row.product_id ? await lockSize(conn, row.product_id, row.size_label) : null;
    if (size) {
      if (size.stock < row.qty) {
        throw new HttpError(409, `Only ${size.stock} of ${size.name} ${row.size_label} left — some of these bottles were already sold`);
      }
      await conn.query('UPDATE product_sizes SET stock = stock - ? WHERE id = ?', [row.qty, size.id]);
    }
    const [lines] = await conn.query('SELECT * FROM bottling_materials WHERE bottling_id = ? AND material_id IS NOT NULL', [id]);
    for (const l of lines) await addMaterial(conn, l.material_id, n(l.qty), n(l.cost));
    await conn.query('DELETE FROM bottlings WHERE id = ?', [id]);
  });
  ok(res, null, 'Bottling removed');
});

export default router;
