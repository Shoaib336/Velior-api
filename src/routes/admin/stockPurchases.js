// Production batches ("stock purchases"). Since 2026-11-16 a batch line is a
// raw material (oil, bottles, boxes…): received, it goes onto that
// material's stock (bottling, in materials.js, turns materials into
// bottles). Older batches name a finished product size instead —
// units of one product size Velior
// has made or bought in, where, and what they cost — as one cost per unit or
// as a breakdown (oil, bottles, packaging…) that adds up to the batch total.
// A batch is either still being made ("ordered": budget committed, no stock
// yet) or "received": its units are on that size's shelf and its cost is
// folded into the size's average purchase price, which new sales copy for
// cost of goods.
import { Router } from 'express';
import { z } from 'zod';
import pool, { transaction } from '../../db.js';
import { HttpError, fieldError, idParam, ok, paging, parse } from '../../lib/http.js';
import { dayKey, isDayKey } from '../../lib/dates.js';
import { addMaterial, addToSize, lockSize, takeMaterial } from '../../lib/materials.js';

const router = Router();

const rupees = z
  .number({ error: 'Enter the amount' })
  .int('Amounts are whole rupees')
  .min(0, "Amounts can't be negative")
  .max(100_000_000, 'That amount is too large');

const day = (message) =>
  z
    .string()
    .refine(isDayKey, message)
    .refine((d) => d <= dayKey(new Date()), "The date can't be in the future");

const fields = {
  qty: z
    .number({ error: 'Enter how many units' })
    .int('Units must be whole numbers')
    .min(1, 'Enter how many units')
    .max(1_000_000, 'That is too many units'),
  unitCost: rupees.max(10_000_000, 'That cost is too large').optional(),
  costs: z
    .array(
      z.object({
        label: z.string().trim().min(1, 'Name this cost, e.g. Bottles').max(60),
        amount: rupees,
      }),
    )
    .max(12, 'Up to 12 cost lines')
    .optional(),
  supplier: z.string().trim().max(120),
  note: z.string().trim().max(200),
  purchasedOn: day('Pick the date'),
};

// Either a breakdown or a cost per unit gives the batch its cost.
const needsCost = (b) => b.unitCost !== undefined || b.costs?.length > 0;

const createSchema = z
  .object({
    slug: z.string({ error: 'Pick a product' }).trim().min(1, 'Pick a product').max(60),
    size: z.string({ error: 'Pick a size' }).trim().min(1, 'Pick a size').max(30),
    ...fields,
    supplier: fields.supplier.default(''),
    note: fields.note.default(''),
    purchasedOn: fields.purchasedOn.default(() => dayKey(new Date())),
    status: z.enum(['ordered', 'received']).default('received'),
  })
  .refine(needsCost, { message: 'Enter the cost per unit', path: ['unitCost'] });

const patchSchema = z.object(fields).partial();

const receiveSchema = z.object({ receivedOn: day('Pick the date it arrived').default(() => dayKey(new Date())) });

/** → { unitCost, totalCost, costs } — the breakdown wins when there is one. */
const pricing = ({ qty, unitCost, costs }) => {
  if (costs?.length) {
    const totalCost = costs.reduce((sum, c) => sum + c.amount, 0);
    return { unitCost: Math.round(totalCost / qty), totalCost, costs };
  }
  return { unitCost, totalCost: qty * unitCost, costs: null };
};

const parseCosts = (value) => (typeof value === 'string' ? JSON.parse(value) : value) ?? [];

const shape = (r) => ({
  id: r.id,
  kind: r.material_id || (!r.product_id && r.unit) ? 'material' : 'product',
  materialId: r.material_id ?? null,
  materialKind: r.material_kind ?? null,
  unit: r.unit || null,
  slug: r.slug,
  productName: r.product_name,
  size: r.size_label,
  qty: r.qty,
  unitCost: r.unit_cost,
  totalCost: r.total_cost,
  costs: parseCosts(r.costs),
  supplier: r.supplier,
  note: r.note,
  status: r.status,
  purchasedOn: r.purchased_on,
  receivedOn: r.received_on,
  createdAt: r.created_at,
});

const SELECT = `SELECT sp.*, p.slug, m.kind AS material_kind FROM stock_purchases sp
  LEFT JOIN products p ON p.id = sp.product_id LEFT JOIN materials m ON m.id = sp.material_id`;

const findOne = async (conn, id) => {
  const [[row]] = await conn.query(`${SELECT} WHERE sp.id = ?`, [id]);
  return shape(row);
};

const receive = addToSize;

/** A received batch goes onto its material's stock, or (older batches) its product size's. */
const receiveRow = async (conn, row) =>
  row.material_id
    ? { material: await addMaterial(conn, row.material_id, row.qty, row.total_cost) }
    : {
        product: {
          slug: row.slug,
          ...(await receive(conn, row.product_id, row.size_label, { qty: row.qty, totalCost: row.total_cost })),
        },
      };

// Filters: q (product, supplier or note), status, slug, from/to (batch date).
// The summary covers every matching batch, not just the page.
router.get('/stock-purchases', async (req, res) => {
  const { page, pageSize, offset } = paging(req.query);
  const where = [];
  const params = [];
  const q = String(req.query.q ?? '').trim();
  if (q) {
    where.push('(sp.product_name LIKE ? OR sp.supplier LIKE ? OR sp.note LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (['ordered', 'received'].includes(req.query.status)) {
    where.push('sp.status = ?');
    params.push(req.query.status);
  }
  if (req.query.slug) {
    where.push('p.slug = ?');
    params.push(String(req.query.slug));
  }
  if (req.query.material) {
    where.push('sp.material_id = ?');
    params.push(Number(req.query.material) || 0);
  }
  if (req.query.type === 'materials') where.push('sp.material_id IS NOT NULL');
  if (req.query.type === 'products') where.push('sp.material_id IS NULL');
  if (isDayKey(req.query.from ?? '')) {
    where.push('sp.purchased_on >= ?');
    params.push(req.query.from);
  }
  if (isDayKey(req.query.to ?? '')) {
    where.push('sp.purchased_on <= ?');
    params.push(req.query.to);
  }
  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [rows] = await pool.query(`${SELECT} ${sql} ORDER BY sp.purchased_on DESC, sp.id DESC LIMIT ? OFFSET ?`, [
    ...params,
    pageSize,
    offset,
  ]);
  const [[summary]] = await pool.query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(sp.total_cost), 0) AS spent,
            COALESCE(SUM(CASE WHEN sp.status = 'received' THEN sp.qty ELSE 0 END), 0) AS unitsReceived,
            COALESCE(SUM(CASE WHEN sp.status = 'received' THEN sp.total_cost ELSE 0 END), 0) AS receivedCost,
            COALESCE(SUM(CASE WHEN sp.status = 'ordered' THEN 1 ELSE 0 END), 0) AS inProduction,
            COALESCE(SUM(CASE WHEN sp.status = 'ordered' THEN sp.qty ELSE 0 END), 0) AS unitsInProduction,
            COALESCE(SUM(CASE WHEN sp.status = 'ordered' THEN sp.total_cost ELSE 0 END), 0) AS inProductionCost
       FROM stock_purchases sp LEFT JOIN products p ON p.id = sp.product_id ${sql}`,
    params,
  );
  const n = Number;
  ok(res, {
    purchases: rows.map(shape),
    total: n(summary.total),
    page,
    pageSize,
    summary: {
      spent: n(summary.spent),
      unitsReceived: n(summary.unitsReceived),
      receivedCost: n(summary.receivedCost),
      inProduction: n(summary.inProduction),
      unitsInProduction: n(summary.unitsInProduction),
      inProductionCost: n(summary.inProductionCost),
    },
  });
});

router.post('/stock-purchases', async (req, res) => {
  const body = parse(createSchema, req.body);
  const cost = pricing(body);
  const result = await transaction(async (conn) => {
    const [[product]] = await conn.query('SELECT id, name FROM products WHERE slug = ? FOR UPDATE', [body.slug]);
    if (!product) throw fieldError(404, 'slug', 'Product not found');
    if (!(await lockSize(conn, product.id, body.size))) throw fieldError(400, 'size', `${product.name} has no ${body.size} size`);

    const received = body.status === 'received';
    const [inserted] = await conn.query(
      `INSERT INTO stock_purchases
         (product_id, product_name, size_label, qty, unit_cost, total_cost, costs, supplier, note, purchased_on, status, received_on)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        product.id,
        product.name,
        body.size,
        body.qty,
        cost.unitCost,
        cost.totalCost,
        cost.costs && JSON.stringify(cost.costs),
        body.supplier,
        body.note,
        body.purchasedOn,
        body.status,
        received ? body.purchasedOn : null,
      ],
    );
    const stock = received ? await receive(conn, product.id, body.size, { qty: body.qty, totalCost: cost.totalCost }) : null;
    return { purchase: await findOne(conn, inserted.insertId), product: stock && { slug: body.slug, ...stock } };
  });
  ok(res, result, body.status === 'received' ? 'Added to stock' : 'Batch saved', 201);
});

// A whole production run in one go: every perfume/size that came in with its
// own cost per unit, plus the run's extra expenses (shipping, customs…). The
// extras are spread over all the units equally, so each item's purchase price
// is its own cost plus its share. Each item is saved as its own batch, with
// the breakdown (purchase + each extra's share) as its cost lines.
const runSchema = z.object({
  items: z
    .array(
      z.object({
        slug: z.string({ error: 'Pick a product' }).trim().min(1, 'Pick a product').max(60),
        size: z.string({ error: 'Pick a size' }).trim().min(1, 'Pick a size').max(30),
        qty: fields.qty,
        unitCost: rupees.max(10_000_000, 'That cost is too large'),
      }),
    )
    .min(1, 'Add at least one product')
    .max(50, 'Up to 50 products in one batch'),
  extras: z
    .array(
      z.object({
        label: z.string().trim().min(1, 'Name this expense, e.g. Shipping').max(60),
        amount: rupees,
      }),
    )
    .max(11, 'Up to 11 extra expenses')
    .default([]),
  supplier: fields.supplier.default(''),
  note: fields.note.default(''),
  purchasedOn: fields.purchasedOn.default(() => dayKey(new Date())),
  status: z.enum(['ordered', 'received']).default('received'),
});

/** Splits `amount` over the items by units, in whole rupees that add back up to it. */
const spread = (amount, qtys) => {
  const units = qtys.reduce((a, b) => a + b, 0);
  const exact = qtys.map((q) => (amount * q) / units);
  const parts = exact.map(Math.floor);
  let left = amount - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    parts[i] += 1;
    left -= 1;
  }
  return parts;
};

router.post('/stock-purchases/run', async (req, res) => {
  const body = parse(runSchema, req.body);
  const seen = new Set();
  body.items.forEach((it, i) => {
    const k = `${it.slug}|${it.size}`;
    if (seen.has(k)) throw fieldError(400, `items.${i}.size`, 'This product and size is already in the batch');
    seen.add(k);
  });
  const qtys = body.items.map((it) => it.qty);
  const shares = body.extras.map((e) => spread(e.amount, qtys));
  const received = body.status === 'received';

  const result = await transaction(async (conn) => {
    const slugs = [...new Set(body.items.map((it) => it.slug))];
    const [products] = await conn.query('SELECT id, slug, name FROM products WHERE slug IN (?) FOR UPDATE', [slugs]);
    const bySlug = Object.fromEntries(products.map((p) => [p.slug, p]));
    const purchases = [];
    const stock = [];
    for (const [i, it] of body.items.entries()) {
      const product = bySlug[it.slug];
      if (!product) throw fieldError(404, `items.${i}.slug`, 'Product not found');
      if (!(await lockSize(conn, product.id, it.size))) {
        throw fieldError(400, `items.${i}.size`, `${product.name} has no ${it.size} size`);
      }
      const costs = [
        { label: 'Purchase', amount: it.qty * it.unitCost },
        ...body.extras.map((e, j) => ({ label: e.label, amount: shares[j][i] })),
      ];
      const cost = pricing({ qty: it.qty, costs });
      const [inserted] = await conn.query(
        `INSERT INTO stock_purchases
           (product_id, product_name, size_label, qty, unit_cost, total_cost, costs, supplier, note, purchased_on, status, received_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          product.id,
          product.name,
          it.size,
          it.qty,
          cost.unitCost,
          cost.totalCost,
          JSON.stringify(cost.costs),
          body.supplier,
          body.note,
          body.purchasedOn,
          body.status,
          received ? body.purchasedOn : null,
        ],
      );
      if (received) {
        stock.push({ slug: it.slug, ...(await receive(conn, product.id, it.size, { qty: it.qty, totalCost: cost.totalCost })) });
      }
      purchases.push(await findOne(conn, inserted.insertId));
    }
    return { purchases, products: stock };
  });
  ok(res, result, received ? 'Added to stock' : 'Batch saved', 201);
});

// A production run of raw materials: each line is a material, how much came
// (ml / g / pieces) and what that line cost in total; extras (shipping,
// customs…) are split over the lines by value. Each line is saved as its own
// batch; received, it goes onto the material's stock at that cost.
const materialRunSchema = z.object({
  items: z
    .array(
      z.object({
        materialId: z.number({ error: 'Pick a material' }).int().min(1, 'Pick a material'),
        qty: z
          .number({ error: 'Enter how much came' })
          .int('Enter whole ml / g / pieces')
          .min(1, 'Enter how much came')
          .max(100_000_000, 'That is too much'),
        amount: rupees,
      }),
    )
    .min(1, 'Add at least one material')
    .max(50, 'Up to 50 materials in one batch'),
  extras: runSchema.shape.extras,
  supplier: fields.supplier.default(''),
  note: fields.note.default(''),
  purchasedOn: fields.purchasedOn.default(() => dayKey(new Date())),
  status: z.enum(['ordered', 'received']).default('received'),
});

router.post('/stock-purchases/materials', async (req, res) => {
  const body = parse(materialRunSchema, req.body);
  const seen = new Set();
  body.items.forEach((it, i) => {
    if (seen.has(it.materialId)) throw fieldError(400, `items.${i}.materialId`, 'This material is already in the batch');
    seen.add(it.materialId);
  });
  const amounts = body.items.map((it) => it.amount);
  // Split by value; with every line at 0, evenly by line.
  const weights = amounts.some((a) => a > 0) ? amounts : amounts.map(() => 1);
  const shares = body.extras.map((e) => spread(e.amount, weights));
  const received = body.status === 'received';

  const result = await transaction(async (conn) => {
    const [mats] = await conn.query('SELECT id, name, unit FROM materials WHERE id IN (?) FOR UPDATE', [[...seen]]);
    const byId = Object.fromEntries(mats.map((m) => [m.id, m]));
    const purchases = [];
    const materials = [];
    for (const [i, it] of body.items.entries()) {
      const mat = byId[it.materialId];
      if (!mat) throw fieldError(404, `items.${i}.materialId`, 'Material not found');
      const costs = [
        { label: 'Purchase', amount: it.amount },
        ...body.extras.map((e, j) => ({ label: e.label, amount: shares[j][i] })),
      ];
      const cost = pricing({ qty: it.qty, costs });
      const [inserted] = await conn.query(
        `INSERT INTO stock_purchases
           (material_id, product_name, unit, qty, unit_cost, total_cost, costs, supplier, note, purchased_on, status, received_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          mat.id,
          mat.name,
          mat.unit,
          it.qty,
          cost.unitCost,
          cost.totalCost,
          JSON.stringify(cost.costs),
          body.supplier,
          body.note,
          body.purchasedOn,
          body.status,
          received ? body.purchasedOn : null,
        ],
      );
      if (received) materials.push(await addMaterial(conn, mat.id, it.qty, cost.totalCost));
      purchases.push(await findOne(conn, inserted.insertId));
    }
    return { purchases, materials };
  });
  ok(res, result, received ? 'Added to materials' : 'Batch saved', 201);
});

// Supplier, note and date can always change. Units and cost only while the
// batch is still being made — once received they're in stock and costs.
router.patch('/stock-purchases/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(patchSchema, req.body);
  const purchase = await transaction(async (conn) => {
    const [[row]] = await conn.query('SELECT * FROM stock_purchases WHERE id = ? FOR UPDATE', [id]);
    if (!row) throw new HttpError(404, 'Batch not found');
    const cols = {};
    if (body.supplier !== undefined) cols.supplier = body.supplier;
    if (body.note !== undefined) cols.note = body.note;
    if (body.purchasedOn !== undefined) cols.purchased_on = body.purchasedOn;
    if (body.qty !== undefined || needsCost(body)) {
      if (row.status === 'received') {
        throw new HttpError(409, "This batch is already in stock, so its units and cost can't change");
      }
      const qty = body.qty ?? row.qty;
      const saved = parseCosts(row.costs);
      const cost = pricing(
        needsCost(body)
          ? { qty, unitCost: body.unitCost, costs: body.costs }
          : saved.length
            ? { qty, costs: saved }
            : { qty, unitCost: row.unit_cost },
      );
      Object.assign(cols, {
        qty,
        unit_cost: cost.unitCost,
        total_cost: cost.totalCost,
        costs: cost.costs && JSON.stringify(cost.costs),
      });
    }
    if (Object.keys(cols).length) await conn.query('UPDATE stock_purchases SET ? WHERE id = ?', [cols, id]);
    return findOne(conn, id);
  });
  ok(res, { purchase }, 'Batch saved');
});

// A batch in production has arrived: its units go on the shelf.
router.post('/stock-purchases/:id/receive', async (req, res) => {
  const id = idParam(req.params.id);
  const { receivedOn } = parse(receiveSchema, req.body ?? {});
  const result = await transaction(async (conn) => {
    const [[row]] = await conn.query(`${SELECT} WHERE sp.id = ? FOR UPDATE`, [id]);
    if (!row) throw new HttpError(404, 'Batch not found');
    if (row.status === 'received') throw new HttpError(409, 'This batch is already in stock');
    if (!row.product_id && !row.material_id) throw new HttpError(409, 'This item was deleted, so the batch has nowhere to go');
    if (receivedOn < row.purchased_on) throw fieldError(400, 'receivedOn', "It can't arrive before it was ordered");
    await conn.query("UPDATE stock_purchases SET status = 'received', received_on = ? WHERE id = ?", [receivedOn, id]);
    const moved = await receiveRow(conn, row);
    return { purchase: await findOne(conn, id), ...moved };
  });
  ok(res, result, 'Added to stock');
});

// Undo a batch entered by mistake. A received one takes its units back off
// the shelf (409 if some were already sold); the average cost is left as it is.
router.delete('/stock-purchases/:id', async (req, res) => {
  const id = idParam(req.params.id);
  await transaction(async (conn) => {
    const [[row]] = await conn.query('SELECT * FROM stock_purchases WHERE id = ? FOR UPDATE', [id]);
    if (!row) throw new HttpError(404, 'Batch not found');
    if (row.material_id && row.status === 'received') {
      await takeMaterial(conn, row.material_id, row.qty, { what: 'taken back — some was already used in bottling' });
    }
    const size =
      !row.material_id && row.product_id && row.status === 'received' ? await lockSize(conn, row.product_id, row.size_label) : null;
    if (size) {
      if (size.stock < row.qty) {
        throw new HttpError(
          409,
          `Only ${size.stock} of ${size.name} ${row.size_label} left — some of this batch was already sold`,
        );
      }
      await conn.query('UPDATE product_sizes SET stock = stock - ? WHERE id = ?', [row.qty, size.id]);
    }
    await conn.query('DELETE FROM stock_purchases WHERE id = ?', [id]);
  });
  ok(res, null, 'Batch removed');
});

export default router;
