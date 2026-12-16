// In-memory invoice store. Amounts are in paise (integers) to avoid floating-point rounding.
export const invoices = [
  { id: 1, customer: "Asha Traders", amount: 125000, status: "paid" },
  { id: 2, customer: "Bharat Supplies", amount: 89900, status: "pending" },
  { id: 3, customer: "Chennai Foods", amount: 45050, status: "overdue" },
];

export function listInvoices(status) {
  if (status === undefined) return invoices;
  return invoices.filter((invoice) => invoice.status === status);
}
