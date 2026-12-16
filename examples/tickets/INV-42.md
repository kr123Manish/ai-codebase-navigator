INV-42: Fetch a single invoice by id

As an accounts user I want to open one invoice directly.

Add GET /invoices/:id to invoice-service.
- 200 with the invoice JSON when it exists
- 404 with { "error": "Invoice not found" } when it does not
- 400 when the id is not a positive integer
- Add tests for all three cases
