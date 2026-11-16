// Stock moves shared by production batches and bottling: raw materials
// (oil, bottles, boxes…) going in and out, and finished bottles going onto
// a product size — each re-averaging the cost per unit as stock comes in.
import { HttpError } from './http.js';

const n = Number;
/** Rounds to 2 decimals (material quantities) / 4 decimals (costs per ml). */
export const round2 = (x) => Math.round(x * 100) / 100;
export const round4 = (x) => Math.round(x * 10000) / 10000;

/** Weighted average cost once `qty` arriving for `cost` joins `stock` at `unitCost`. */
const average = (stock, unitCost, qty, cost) =>
  unitCost > 0 && stock > 0 ? (stock * unitCost + cost) / (stock + qty) : qty > 0 ? cost / qty : unitCost;

/** Locks the materials by id → Map id → { id, name, unit, stock, unit_cost } (numbers). */
export const lockMaterials = async (conn, ids) => {
  if (ids.length === 0) return new Map();
  const [rows] = await conn.query('SELECT id, name, kind, unit, stock, unit_cost FROM materials WHERE id IN (?) FOR UPDATE', [
    ids,
  ]);
  return new Map(rows.map((r) => [r.id, { ...r, stock: n(r.stock), unit_cost: n(r.unit_cost) }]));
};

/** `qty` of a material arrives for `cost` rupees: stock up, average cost re-worked. */
export const addMaterial = async (conn, id, qty, cost) => {
  const row = (await lockMaterials(conn, [id])).get(id);
  if (!row) throw new HttpError(409, 'This material was deleted, so the batch has nowhere to go');
  const stock = round2(row.stock + qty);
  const unitCost = round4(average(row.stock, row.unit_cost, qty, cost));
  await conn.query('UPDATE materials SET stock = ?, unit_cost = ? WHERE id = ?', [stock, unitCost, id]);
  return { id, name: row.name, stock, unitCost };
};

/** Takes `qty` off a material's stock — 409 when there isn't that much. */
export const takeMaterial = async (conn, id, qty, { what = 'used' } = {}) => {
  const row = (await lockMaterials(conn, [id])).get(id);
  if (!row) throw new HttpError(409, 'This material was deleted');
  if (row.stock + 1e-9 < qty) {
    throw new HttpError(409, `Only ${row.stock} ${row.unit} of ${row.name} in stock, so ${qty} ${row.unit} can't be ${what}`);
  }
  await conn.query('UPDATE materials SET stock = ? WHERE id = ?', [round2(row.stock - qty), id]);
};

const lockSize = async (conn, productId, size) => {
  const [[row]] = await conn.query(
    `SELECT ps.id, ps.stock, ps.unit_cost, p.name FROM product_sizes ps JOIN products p ON p.id = ps.product_id
      WHERE ps.product_id = ? AND ps.label = ? FOR UPDATE`,
    [productId, size],
  );
  return row;
};
export { lockSize };

/** Puts `qty` finished units on a product size and re-averages its purchase price. */
export const addToSize = async (conn, productId, size, { qty, totalCost }) => {
  const row = await lockSize(conn, productId, size);
  if (!row) throw new HttpError(409, `This product no longer has a ${size} size, so the units have nowhere to go`);
  const units = row.stock + qty;
  const unitCost = Math.round(average(row.stock, row.unit_cost, qty, totalCost));
  await conn.query('UPDATE product_sizes SET stock = ?, unit_cost = ? WHERE id = ?', [units, unitCost, row.id]);
  return { size, stock: units, unitCost };
};
