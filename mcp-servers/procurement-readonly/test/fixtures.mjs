import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const procurement = new URL("../../../tests/fixtures/procurement/", import.meta.url);
const csv = await readFile(new URL("orders.csv", procurement), "utf8");
const [header, ...rows] = csv.trimEnd().split(/\r?\n/u);
assert.equal(header, "order_id,supplier,owner_scope,promised_date,open_quantity");
export const orders = rows.map((row) => {
  const values = row.split(",");
  assert.equal(values.length, 5, "This test fixture uses plain, unquoted CSV fields");
  const [id, supplier, scope, promisedDate, openQuantity] = values;
  return { id, supplier, scope, promisedDate, openQuantity: Number(openQuantity) };
});
export const expected = JSON.parse(await readFile(new URL("expected.json", procurement), "utf8"));
