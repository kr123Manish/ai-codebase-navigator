import { listInvoices } from "./invoices.js";

/**
 * Pure request handler: (method, url) -> { status, body }.
 * Kept free of http objects so routes are easy to unit test.
 */
export function handleRequest(method, url) {
  const { pathname, searchParams } = new URL(url, "http://localhost");

  if (method === "GET" && pathname === "/invoices") {
    const status = searchParams.get("status") ?? undefined;
    return { status: 200, body: listInvoices(status) };
  }

  return { status: 404, body: { error: "Not found" } };
}
