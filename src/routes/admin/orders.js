// Orders for the Sales Manager: filtered lists, one order, and status moves.
import { Router } from 'express';
import { z } from 'zod';
import pool, { transaction } from '../../db.js';
import { HttpError, ok, paging, parse } from '../../lib/http.js';
import { addDays, dayKey, isDayKey, startOf } from '../../lib/dates.js';
import { STATUSES, loadOrder, orderNumber, returnStock, takeStock, withItems } from '../../lib/orders.js';
import { loadSettings } from '../../lib/settings.js';
import { lockSizes, sizeOf, takeStock as takeUnits } from '../../lib/stock.js';

const router = Router();

// Admin labels, for error messages.
const LABEL = { confirmed: 'New', in_progress: 'Confirmed', delivered: 'Delivered', cancelled: 'Cancelled' };

// Allowed status moves (see the admin README). An online order walks
// New → Confirmed → Delivered; a local or PR sale is entered after the
// handover, so it's complete from the start and can only be cancelled or
// restored — it never goes back into New Orders.
const MOVES = {
  online: {
    confirmed: ['in_progress', 'cancelled'],
    in_progress: ['delivered', 'cancelled', 'confirmed'],
    delivered: ['in_progress'],
    cancelled: ['confirmed'],
  },
  counter: {
    confirmed: ['delivered', 'cancelled'],
    in_progress: ['delivered', 'cancelled'],
    delivered: ['cancelled'],
    cancelled: ['delivered'],
  },
};

/** Local and PR sales skip the confirmation flow; everything else is an online order. */
const isCounter = (channel) => channel === 'local' || channel === 'pr';
const movesFor = (channel) => (isCounter(channel) ? MOVES.counter : MOVES.online);

// Orders here carry purchase prices; the storefront's never do.
const ADMIN = { admin: true };

// What a hand-entered sale was paid with, by channel. PR stock is gifted.
const PAYMENT = { local: 'Cash', online: 'Cash on Delivery', pr: 'PR (gifted)' };

const like = (value) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;

/** "d21-m03-y26-o1002 " → "D21M03Y26O1002" */
const normaliseNumber = (value) => String(value).replace(/[\s-]+/g, '').toUpperCase().slice(0, 30);

/** WHERE clause for the list filters (status, dates, product/audience/size, search). */
const filterSql = (query) => {
  const where = [];
  const params = [];

  const statuses = String(query.status ?? '')
    .split(',')
    .filter((s) => STATUSES.includes(s));
  if (statuses.length) {
    where.push('o.status IN (?)');
    params.push(statuses);
  }
  if (['online', 'local', 'pr'].includes(query.channel)) {
    where.push('o.channel = ?');
    params.push(query.channel);
  }
  if (['male', 'female'].includes(query.gender)) {
    where.push('o.customer_gender = ?');
    params.push(query.gender);
  }
  if (isDayKey(query.from ?? '')) {
    where.push('o.placed_at >= ?');
    params.push(startOf(query.from));
  }
  if (isDayKey(query.to ?? '')) {
    where.push('o.placed_at < ?');
    params.push(addDays(startOf(query.to), 1));
  }

  // One line of the order must match every item filter given.
  const item = [];
  if (query.product) {
    item.push('oi.slug = ?');
    params.push(String(query.product));
  }
  if (['men', 'women', 'unisex'].includes(query.audience)) {
    item.push('p.audience = ?');
    params.push(query.audience);
  }
  if (query.size) {
    item.push('oi.size_label = ?');
    params.push(String(query.size));
  }
  if (item.length) {
    where.push(`EXISTS (SELECT 1 FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id
                         WHERE oi.order_id = o.id AND ${item.join(' AND ')})`);
  }

  const q = String(query.q ?? '').trim().slice(0, 100);
  if (q) {
    const ors = ['o.order_number LIKE ?', 'o.customer_name LIKE ?'];
    params.push(like(normaliseNumber(q)), like(q));
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3) {
      ors.push("REPLACE(REPLACE(REPLACE(o.whatsapp, ' ', ''), '-', ''), '+', '') LIKE ?");
      params.push(like(digits.replace(/^0/, '')));
    }
    where.push(`(${ors.join(' OR ')})`);
  }

  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
};

/**
 * WHERE clause for partner invoices in Sale History, or null when they're
 * not wanted or the filters rule them out. An invoice counts as a delivered
 * wholesale sale; stores have no gender, so a gender filter leaves them out.
 */
const invoiceFilterSql = (query) => {
  if (query.wholesale !== '1') return null;
  if (query.channel && query.channel !== 'wholesale') return null;
  if (['male', 'female'].includes(query.gender)) return null;
  const statuses = String(query.status ?? '')
    .split(',')
    .filter((s) => STATUSES.includes(s));
  if (statuses.length && !statuses.includes('delivered')) return null;

  const where = [];
  const params = [];
  if (isDayKey(query.from ?? '')) {
    where.push('pi.issued_on >= ?');
    params.push(query.from);
  }
  if (isDayKey(query.to ?? '')) {
    where.push('pi.issued_on <= ?');
    params.push(query.to);
  }

  const item = [];
  if (query.product) {
    item.push('pii.slug = ?');
    params.push(String(query.product));
  }
  if (['men', 'women', 'unisex'].includes(query.audience)) {
    item.push('p.audience = ?');
    params.push(query.audience);
  }
  if (query.size) {
    item.push('pii.size_label = ?');
    params.push(String(query.size));
  }
  if (item.length) {
    where.push(`EXISTS (SELECT 1 FROM partner_invoice_items pii LEFT JOIN products p ON p.id = pii.product_id
                         WHERE pii.invoice_id = pi.id AND ${item.join(' AND ')})`);
  }

  // Store name, or the invoice number ("INV-003", "3").
  const q = String(query.q ?? '').trim().slice(0, 100);
  if (q) {
    const ors = ['ps.name LIKE ?'];
    params.push(like(q));
    const no = q.match(/^(?:inv[\s-]*)?0*(\d+)$/i);
    if (no) {
      ors.push('pi.invoice_no = ?');
      params.push(Number(no[1]));
    }
    where.push(`(${ors.join(' OR ')})`);
  }

  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
};

const INVOICES = 'FROM partner_invoices pi JOIN partner_stores ps ON ps.id = pi.store_id';

/** Partner invoices by id → the order shape, so Sale History lists them as wholesale sales. */
const invoicesAsOrders = async (ids) => {
  if (ids.length === 0) return [];
  const [rows] = await pool.query(
    `SELECT pi.*, ps.name AS store_name, ps.phone, ps.address, ps.city ${INVOICES} WHERE pi.id IN (?)`,
    [ids],
  );
  const [items] = await pool.query(
    `SELECT pii.*, p.audience FROM partner_invoice_items pii LEFT JOIN products p ON p.id = pii.product_id
      WHERE pii.invoice_id IN (?) ORDER BY pii.id`,
    [ids],
  );
  return rows.map((inv) => {
    const own = items.filter((i) => i.invoice_id === inv.id);
    const placedAt = new Date(`${inv.issued_on}T12:00:00`).toISOString();
    return {
      key: `invoice-${inv.id}`,
      storeId: inv.store_id,
      invoiceId: inv.id,
      number: `INV-${String(inv.invoice_no).padStart(3, '0')}`,
      status: 'delivered',
      placedAt,
      deliveredAt: placedAt,
      customer: {
        fullName: inv.store_name,
        gender: null,
        whatsapp: inv.phone,
        address: [inv.address, inv.city].filter(Boolean).join(', '),
      },
      paymentMethod: 'Partner invoice',
      channel: 'wholesale',
      promoCode: null,
      totals: {
        items: inv.items_count,
        subtotal: inv.total,
        discountRate: 0,
        discount: 0,
        delivery: 0,
        total: inv.total,
        cost: own.reduce((n, i) => n + i.qty * i.unit_cost, 0),
      },
      items: own.map((i) => ({
        slug: i.slug,
        name: i.product_name,
        size: i.size_label,
        qty: i.qty,
        unitPrice: i.unit_price,
        unitCost: i.unit_cost,
        audience: i.audience ?? 'unisex',
      })),
    };
  });
};

// `wholesale=1` (Sale History) mixes partner invoices in as wholesale sales,
// newest first with the orders; `channel=wholesale` lists only them.
router.get('/orders', async (req, res) => {
  const { page, pageSize, offset } = paging(req.query);
  const filter = req.query.channel === 'wholesale' ? null : filterSql(req.query);
  const inv = invoiceFilterSql(req.query);

  const parts = [];
  const params = [];
  if (filter) {
    parts.push(`SELECT 'order' AS kind, o.id, o.placed_at AS at FROM orders o ${filter.sql}`);
    params.push(...filter.params);
  }
  if (inv) {
    parts.push(`SELECT 'invoice' AS kind, pi.id, TIMESTAMP(pi.issued_on, '12:00:00') AS at ${INVOICES} ${inv.sql}`);
    params.push(...inv.params);
  }
  const [picked] = parts.length
    ? await pool.query(`${parts.join(' UNION ALL ')} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [
        ...params,
        pageSize,
        offset,
      ])
    : [[]];

  const orderIds = picked.filter((r) => r.kind === 'order').map((r) => r.id);
  const [orderRows] = orderIds.length ? await pool.query('SELECT * FROM orders WHERE id IN (?)', [orderIds]) : [[]];
  const shaped = await withItems(orderRows, pool, ADMIN);
  const invoices = await invoicesAsOrders(picked.filter((r) => r.kind === 'invoice').map((r) => r.id));
  const byKey = new Map([
    ...orderRows.map((o, i) => [`order-${o.id}`, shaped[i]]),
    ...invoices.map((x) => [x.key, x]),
  ]);
  const orders = picked.map((r) => byKey.get(`${r.kind}-${r.id}`));

  const summary = { total: 0, value: 0, sale: 0, cost: 0 };
  if (filter) {
    const [[s]] = await pool.query(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN o.total ELSE 0 END), 0) AS value,
              COALESCE(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total ELSE 0 END), 0) AS sale,
              COALESCE(SUM(CASE WHEN o.status <> 'cancelled' THEN c.cost ELSE 0 END), 0) AS cost
         FROM orders o
         LEFT JOIN (SELECT order_id, SUM(qty * unit_cost) AS cost FROM order_items GROUP BY order_id) c ON c.order_id = o.id
         ${filter.sql}`,
      filter.params,
    );
    for (const k of Object.keys(summary)) summary[k] += Number(s[k]);
  }
  if (inv) {
    const [[s]] = await pool.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(pi.total), 0) AS sale, COALESCE(SUM(c.cost), 0) AS cost
         ${INVOICES}
         LEFT JOIN (SELECT invoice_id, SUM(qty * unit_cost) AS cost FROM partner_invoice_items GROUP BY invoice_id) c
           ON c.invoice_id = pi.id
         ${inv.sql}`,
      inv.params,
    );
    summary.total += Number(s.total);
    summary.value += Number(s.sale);
    summary.sale += Number(s.sale);
    summary.cost += Number(s.cost);
  }

  // Stat cards ignore the filters.
  const [byStatus] = await pool.query(
    'SELECT status, COUNT(*) AS n, COALESCE(SUM(total), 0) AS value FROM orders GROUP BY status',
  );
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let delivered = 0;
  for (const r of byStatus) {
    counts[r.status] = r.n;
    if (r.status === 'delivered') delivered = Number(r.value);
  }
  counts.all = byStatus.reduce((n, r) => n + r.n, 0);

  ok(res, {
    orders,
    total: summary.total,
    page,
    pageSize,
    counts,
    revenue: { delivered },
    // sale / cost / margin leave cancelled orders out.
    summary: {
      count: summary.total,
      value: summary.value,
      sale: summary.sale,
      cost: summary.cost,
      margin: summary.sale - summary.cost,
    },
  });
});

// "Add New Sale": an order entered by hand — a walk-in (local) sale, one
// taken over the phone/WhatsApp (online), or stock gifted for PR. Prices are
// what the admin typed, not the catalogue's, so discounts given in person are
// kept. A line's purchase price defaults to its size's average cost.
const saleSchema = z.object({
  placedAt: z
    .string({ error: 'Pick the sale date' })
    .refine(isDayKey, 'Pick the sale date')
    .refine((d) => d <= dayKey(new Date()), "The sale date can't be in the future"),
  channel: z.enum(['local', 'online', 'pr'], { error: 'Pick the order type' }).default('local'),
  // Local and PR sales are entered after the bottles have been handed over,
  // so they skip the confirm/deliver steps; online orders still go through them.
  status: z.enum(['in_progress', 'delivered'], { error: 'Unknown status' }).optional(),
  customer: z.object({
    // Name and number are optional for walk-in sales; left empty they're saved as "nil".
    fullName: z
      .string()
      .trim()
      .max(120)
      .nullish()
      .transform((v) => v || 'nil'),
    gender: z.enum(['male', 'female']).nullish().transform((v) => v ?? null),
    whatsapp: z
      .string()
      .trim()
      .regex(/^$|^[0-9+\s-]{10,15}$/, 'Enter a valid WhatsApp number')
      .nullish()
      .transform((v) => v || 'nil'),
    address: z.string({ error: 'Enter the address' }).trim().min(3, 'Enter the address').max(500),
  }),
  items: z
    .array(
      z.object({
        slug: z.string().trim().min(1).max(60),
        size: z.string().trim().min(1).max(30),
        qty: z.number().int('Quantity must be whole units').min(1, 'Quantity must be 1 or more').max(1000),
        unitPrice: z.number().int('Prices are whole rupees').min(0, "A price can't be negative").max(10_000_000),
        unitCost: z
          .number()
          .int('Purchase prices are whole rupees')
          .min(0, "A purchase price can't be negative")
          .max(10_000_000)
          .nullish(),
      }),
    )
    .min(1, 'Add at least one product')
    .max(50),
  discountRate: z.number().min(0).max(1, 'The discount can be at most 100%').default(0),
  delivery: z.number().int('The delivery fee is whole rupees').min(0).max(100_000).default(0),
});

router.post('/orders', async (req, res) => {
  const body = parse(saleSchema, req.body);
  body.status ??= body.channel === 'online' ? 'in_progress' : 'delivered';

  const id = await transaction(async (conn) => {
    const slugs = [...new Set(body.items.map((i) => i.slug))];
    const [products] = await conn.query('SELECT id, slug, name FROM products WHERE slug IN (?) FOR UPDATE', [slugs]);
    const sizes = await lockSizes(conn, products.map((p) => p.id));
    const bySlug = new Map(products.map((p) => [p.slug, p]));

    body.items.forEach((line, i) => {
      const product = bySlug.get(line.slug);
      if (!product) throw new HttpError(400, `"${line.slug}" isn't in the catalogue`, { [`items.${i}.slug`]: 'Unknown product' });
      if (!sizeOf(sizes, product.id, line.size)) {
        throw new HttpError(400, `${product.name} has no ${line.size} size`, { [`items.${i}.size`]: 'Unknown size' });
      }
    });

    // Stock is per size; 409 when one is short.
    await takeUnits(conn, body.items.map((l) => ({ productId: bySlug.get(l.slug).id, size: l.size, qty: l.qty })));

    const items = body.items.reduce((n, l) => n + l.qty, 0);
    const subtotal = body.items.reduce((n, l) => n + l.qty * l.unitPrice, 0);
    const discountRate = Math.round(body.discountRate * 1000) / 1000;
    const discount = Math.round(subtotal * discountRate);
    const total = subtotal - discount + body.delivery;
    // Today's sales keep the real time; back-dated ones sit at midday.
    const placedAt = body.placedAt === dayKey(new Date()) ? new Date() : new Date(`${body.placedAt}T12:00:00`);
    const { store } = await loadSettings(conn);
    const delivered = body.status === 'delivered';

    const [inserted] = await conn.query(
      `INSERT INTO orders (customer_name, customer_gender, whatsapp, address, payment_method, channel, status,
         items_count, subtotal, discount_rate, discount, delivery_fee, total, estimated_delivery,
         placed_at, confirmed_at, in_progress_at, delivered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        body.customer.fullName,
        body.customer.gender,
        body.customer.whatsapp,
        body.customer.address,
        PAYMENT[body.channel],
        body.channel,
        body.status,
        items,
        subtotal,
        discountRate,
        discount,
        body.delivery,
        total,
        store.estimatedDelivery,
        placedAt,
        placedAt,
        placedAt,
        delivered ? placedAt : null,
      ],
    );
    await conn.query('UPDATE orders SET order_number = ? WHERE id = ?', [orderNumber(placedAt, inserted.insertId), inserted.insertId]);

    await conn.query(
      'INSERT INTO order_items (order_id, product_id, slug, product_name, size_label, qty, unit_price, unit_cost) VALUES ?',
      [
        body.items.map((l) => {
          const p = bySlug.get(l.slug);
          const unitCost = l.unitCost ?? sizeOf(sizes, p.id, l.size).unit_cost;
          return [inserted.insertId, p.id, p.slug, p.name, l.size, l.qty, l.unitPrice, unitCost];
        }),
      ],
    );
    return inserted.insertId;
  });

  ok(res, { order: await loadOrder('id = ?', [id], pool, ADMIN) }, 'Sale added', 201);
});

router.get('/orders/:number', async (req, res) => {
  const order = await loadOrder('order_number = ?', [normaliseNumber(req.params.number)], pool, ADMIN);
  if (!order) throw new HttpError(404, 'Order not found');
  ok(res, { order });
});

const patchSchema = z
  .object({
    status: z.enum(STATUSES, { error: 'Unknown status' }).optional(),
    estimatedDelivery: z.string().trim().min(1, 'Enter a delivery estimate').max(60).optional(),
  })
  .refine((p) => p.status || p.estimatedDelivery, 'Nothing to update');

router.patch('/orders/:number', async (req, res) => {
  const body = parse(patchSchema, req.body);
  const number = normaliseNumber(req.params.number);

  const order = await transaction(async (conn) => {
    const [[row]] = await conn.query('SELECT * FROM orders WHERE order_number = ? FOR UPDATE', [number]);
    if (!row) throw new HttpError(404, 'Order not found');

    const sets = [];
    const params = [];
    if (body.estimatedDelivery) {
      sets.push('estimated_delivery = ?');
      params.push(body.estimatedDelivery);
    }

    const from = row.status;
    const to = body.status;
    if (to && to !== from) {
      const allowed = movesFor(row.channel)[from] ?? [];
      if (!allowed.includes(to)) {
        throw new HttpError(409, `A ${LABEL[from].toLowerCase()} order can't be moved to ${LABEL[to].toLowerCase()}`);
      }
      const counter = isCounter(row.channel);
      sets.push('status = ?');
      params.push(to);
      if (to === 'in_progress') sets.push(from === 'confirmed' ? 'in_progress_at = NOW()' : 'delivered_at = NULL');
      // A restored local/PR sale keeps the day it was handed over, not today.
      if (to === 'delivered') {
        sets.push('in_progress_at = COALESCE(in_progress_at, placed_at)');
        sets.push(counter ? 'delivered_at = placed_at' : 'delivered_at = NOW()');
      }
      if (to === 'confirmed') sets.push('in_progress_at = NULL', 'delivered_at = NULL');
      if (to === 'cancelled') {
        sets.push('cancelled_at = NOW()');
        await returnStock(conn, row.id);
      }
      if (from === 'cancelled') {
        sets.push('cancelled_at = NULL');
        await takeStock(conn, row.id);
      }
    }

    if (sets.length) await conn.query(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`, [...params, row.id]);
    return loadOrder('id = ?', [row.id], conn, ADMIN);
  });

  ok(res, { order }, 'Order updated');
});

export default router;
