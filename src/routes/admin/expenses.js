// Running costs (ads, shipping, packaging…). The dashboard subtracts them,
// with cost of goods, from revenue to get net profit.
import { Router } from 'express';
import { z } from 'zod';
import pool from '../../db.js';
import { HttpError, idParam, ok, paging, parse } from '../../lib/http.js';
import { dayKey, isDayKey } from '../../lib/dates.js';

const router = Router();

const schema = z.object({
  spentOn: z
    .string({ error: 'Pick the date' })
    .refine(isDayKey, 'Pick the date')
    .refine((d) => d <= dayKey(new Date()), "The date can't be in the future"),
  category: z.string({ error: 'Pick a category' }).trim().min(1, 'Pick a category').max(40),
  amount: z
    .number({ error: 'Enter how much was spent' })
    .int('The amount is whole rupees')
    .min(1, 'Enter how much was spent')
    .max(100_000_000, 'That amount is too large'),
  note: z.string().trim().max(200).default(''),
});

const shape = (e) => ({
  id: e.id,
  // "expense" = logged here; "pr" = a PR (gifted) sale, counted under Ads at
  // its purchase price. PR rows are read-only — edit the order instead.
  source: e.source ?? 'expense',
  orderNumber: e.order_number ?? null,
  spentOn: e.spent_on,
  category: e.category,
  amount: Number(e.amount),
  note: e.note,
});

/**
 * Every expense: the logged ones plus each PR sale (not cancelled) as an
 * "Ads" expense worth what the gifted stock cost. Used as a derived table.
 */
export const allExpenses = () => `
  SELECT 'expense' AS source, e.id, e.spent_on, e.category, e.amount, e.note, NULL AS order_number
    FROM expenses e
  UNION ALL
  SELECT 'pr' AS source, o.id, DATE(o.placed_at + INTERVAL ${-new Date().getTimezoneOffset()} MINUTE) AS spent_on, 'Ads' AS category, COALESCE(c.cost, 0) AS amount,
         CONCAT('PR · ', o.order_number, IF(o.customer_name IS NULL OR o.customer_name IN ('', 'nil'), '', CONCAT(' · ', o.customer_name))) AS note,
         o.order_number
    FROM orders o
    LEFT JOIN (SELECT order_id, SUM(qty * unit_cost) AS cost FROM order_items GROUP BY order_id) c ON c.order_id = o.id
   WHERE o.channel = 'pr' AND o.status <> 'cancelled'`;

/** ?from&to (YYYY-MM-DD, inclusive)&category → { expenses, total, page, pageSize, sum } */
router.get('/expenses', async (req, res) => {
  const { page, pageSize, offset } = paging(req.query);
  const where = [];
  const params = [];
  if (isDayKey(req.query.from ?? '')) {
    where.push('x.spent_on >= ?');
    params.push(req.query.from);
  }
  if (isDayKey(req.query.to ?? '')) {
    where.push('x.spent_on <= ?');
    params.push(req.query.to);
  }
  if (req.query.category) {
    where.push('x.category = ?');
    params.push(String(req.query.category).slice(0, 40));
  }
  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT x.* FROM (${allExpenses()}) x ${sql} ORDER BY x.spent_on DESC, x.source = 'pr', x.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );
  const [[summary]] = await pool.query(
    `SELECT COUNT(*) AS total, COALESCE(SUM(x.amount), 0) AS sum FROM (${allExpenses()}) x ${sql}`,
    params,
  );
  ok(res, { expenses: rows.map(shape), total: Number(summary.total), sum: Number(summary.sum), page, pageSize });
});

// Month-wise totals for the Expenses page, newest month first:
// [{ month: "2026-10", count, total, byCategory: { Ads: 5000, … } }].
router.get('/expenses/months', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT DATE_FORMAT(x.spent_on, '%Y-%m') AS month, x.category, COUNT(*) AS count, SUM(x.amount) AS total
       FROM (${allExpenses()}) x GROUP BY month, x.category ORDER BY month DESC, total DESC`,
  );
  const months = new Map();
  for (const r of rows) {
    const m = months.get(r.month) ?? { month: r.month, count: 0, total: 0, byCategory: {} };
    m.count += Number(r.count);
    m.total += Number(r.total);
    m.byCategory[r.category] = Number(r.total);
    months.set(r.month, m);
  }
  ok(res, { months: [...months.values()] });
});

router.post('/expenses', async (req, res) => {
  const body = parse(schema, req.body);
  const [inserted] = await pool.query('INSERT INTO expenses (spent_on, category, amount, note) VALUES (?, ?, ?, ?)', [
    body.spentOn,
    body.category,
    body.amount,
    body.note,
  ]);
  const [[row]] = await pool.query('SELECT * FROM expenses WHERE id = ?', [inserted.insertId]);
  ok(res, { expense: shape(row) }, 'Expense logged', 201);
});

router.patch('/expenses/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(schema, req.body);
  const [result] = await pool.query('UPDATE expenses SET spent_on = ?, category = ?, amount = ?, note = ? WHERE id = ?', [
    body.spentOn,
    body.category,
    body.amount,
    body.note,
    id,
  ]);
  if (result.affectedRows === 0) throw new HttpError(404, 'Expense not found');
  const [[row]] = await pool.query('SELECT * FROM expenses WHERE id = ?', [id]);
  ok(res, { expense: shape(row) }, 'Expense updated');
});

router.delete('/expenses/:id', async (req, res) => {
  const [result] = await pool.query('DELETE FROM expenses WHERE id = ?', [idParam(req.params.id)]);
  if (result.affectedRows === 0) throw new HttpError(404, 'Expense not found');
  ok(res, null, 'Expense deleted');
});

export default router;
