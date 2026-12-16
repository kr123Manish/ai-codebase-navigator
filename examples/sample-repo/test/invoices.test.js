import assert from "node:assert/strict";
import { test } from "node:test";
import { handleRequest } from "../src/router.js";

test("GET /invoices returns all invoices", () => {
  const res = handleRequest("GET", "/invoices");
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 3);
});

test("GET /invoices?status=paid filters by status", () => {
  const res = handleRequest("GET", "/invoices?status=paid");
  assert.deepEqual(
    res.body.map((invoice) => invoice.id),
    [1],
  );
});

test("unknown routes return 404", () => {
  assert.equal(handleRequest("GET", "/nope").status, 404);
});
