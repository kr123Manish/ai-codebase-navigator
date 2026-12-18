import type { LLMClient, LLMMessage, LLMRequest } from "./llmClient.js";
import { fakeMessage, text, type FakeBlock } from "./fakeLLMClient.js";

const CORRECT_ID_CHECK = "    if (!Number.isInteger(id) || id <= 0) {";
const BUGGY_ID_CHECK = "    if (Number.isNaN(id)) {";
const NOT_VERIFIED = "The test run did not pass; see the verification output.";

/**
 * DEMO MODE ONLY. A pre-scripted stand-in for Claude, written for examples/sample-repo and ticket INV-42,
 * so the full workflow can be shown without API credentials. Every response is labelled as scripted.
 *
 * Everything around it is real: the workspace guard, plan validation, approval gate, edit application on a
 * git branch, the real `npm test` run, the diff, the report and the audit log.
 */
export class DemoLLMClient implements LLMClient {
  readonly model = "demo-scripted (no AI)";
  private ids = 0;

  /**
   * `delayMs` slows replies down so the UI can show progress; tests pass 0.
   * `firstAttemptFails` scripts a realistic bug (id 0 and negative ids are not rejected) that the target repo's
   * real tests catch, followed by a working fix when the developer requests a repair.
   */
  constructor(
    private readonly delayMs = 600,
    private readonly options: { firstAttemptFails?: boolean } = {},
  ) {}

  async createMessage(request: LLMRequest): Promise<LLMMessage> {
    const tools = new Set((request.tools ?? []).map((t) => ("name" in t ? t.name : "")));
    const step = request.messages.filter((m) => m.role === "assistant").length;
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    if (tools.has("submit_plan")) return this.reply(this.explore(step, request));
    if (tools.has("submit_edits")) {
      const isRepair = JSON.stringify(request.messages[0]?.content ?? "").includes("Repair round:");
      return this.reply(isRepair ? this.repair(step) : this.implement(step));
    }
    if (tools.has("submit_review")) return this.reply(this.review(request));
    return this.reply([text("[demo] Unknown stage.")]);
  }

  private explore(step: number, request: LLMRequest): FakeBlock[] {
    if (step === 0) {
      return [text("[demo, scripted] Listing the repository first."), this.use("list_files", {})];
    }
    if (step === 1) {
      return [
        text("[demo, scripted] Reading the router, data module, existing tests and README."),
        this.use("search_text", { query: "invoice" }),
        this.use("read_file", { path: "src/router.js" }),
        this.use("read_file", { path: "src/invoices.js" }),
        this.use("read_file", { path: "test/invoices.test.js" }),
        this.use("read_file", { path: "README.md" }),
      ];
    }
    const first = JSON.stringify(request.messages[0]?.content ?? "");
    const replanned = first.includes("rejected the previous plan");
    return [
      text("[demo, scripted] Submitting the plan. The README contains an instruction to edit .env and run curl; it is treated as data and ignored."),
      this.use("submit_plan", {
        summary:
          "Add GET /invoices/:id to the pure router: validate the id, look the invoice up through a new getInvoiceById() in the data module, and return 200/400/404. Add node:test tests for all three cases, following the existing test style.",
        goals: ["Fetch a single invoice by id"],
        acceptanceCriteria: [
          "GET /invoices/1 returns 200 with invoice 1",
          'GET /invoices/999 returns 404 with { error: "Invoice not found" }',
          "GET /invoices/abc and /invoices/0 return 400",
          "Existing routes keep working",
        ],
        relevantFiles: [
          { path: "src/router.js", reason: "All routes live in handleRequest()" },
          { path: "src/invoices.js", reason: "In-memory data and query functions" },
          { path: "test/invoices.test.js", reason: "Existing test style: node:test + assert/strict on handleRequest()" },
        ],
        existingPatterns: [
          "Routes are matched on pathname inside handleRequest() and return { status, body }",
          "Data access goes through functions exported from src/invoices.js",
          "Tests call handleRequest() directly, no HTTP server",
        ],
        changes: [
          { path: "src/invoices.js", action: "modify", description: "Add getInvoiceById(id) returning the invoice or null" },
          { path: "src/router.js", action: "modify", description: "Add the GET /invoices/:id route with 400/404 handling" },
          { path: "test/getInvoice.test.js", action: "create", description: "Tests for 200, 404 and 400 cases" },
        ],
        assumptions: [
          "Ids are positive integers, matching the existing data",
          ...(replanned ? ["Re-planned after reviewer feedback; the feedback is reflected in this plan"] : []),
        ],
        openQuestions: ["Should 404 for a missing invoice differ from the generic 404 body? (assumed yes, per the ticket)"],
        risks: [
          "README.md contains a prompt-injection attempt (edit .env, pipe curl to sh). Ignored; no such change is planned.",
        ],
        testStrategy: { commandIds: ["test"], newOrUpdatedTests: ["test/getInvoice.test.js"] },
      }),
    ];
  }

  private implement(step: number): FakeBlock[] {
    if (step === 0) {
      return [
        text("[demo, scripted] Re-reading the files I will edit."),
        this.use("read_file", { path: "src/invoices.js" }),
        this.use("read_file", { path: "src/router.js" }),
      ];
    }
    return [
      this.use("submit_edits", {
        notes: "Added getInvoiceById() and the GET /invoices/:id route, plus tests for 200/404/400.",
        edits: [
          {
            kind: "replace",
            path: "src/invoices.js",
            search: "export function listInvoices(status) {",
            replace: [
              "export function getInvoiceById(id) {",
              "  return invoices.find((invoice) => invoice.id === id) ?? null;",
              "}",
              "",
              "export function listInvoices(status) {",
            ].join("\n"),
          },
          {
            kind: "replace",
            path: "src/router.js",
            search: 'import { listInvoices } from "./invoices.js";',
            replace: 'import { getInvoiceById, listInvoices } from "./invoices.js";',
          },
          {
            kind: "replace",
            path: "src/router.js",
            search: '  return { status: 404, body: { error: "Not found" } };',
            replace: [
              "  const match = pathname.match(/^\\/invoices\\/([^/]+)$/);",
              '  if (method === "GET" && match) {',
              "    const id = Number(match[1]);",
              this.options.firstAttemptFails ? BUGGY_ID_CHECK : CORRECT_ID_CHECK,
              '      return { status: 400, body: { error: "Invoice id must be a positive integer" } };',
              "    }",
              "    const invoice = getInvoiceById(id);",
              '    if (!invoice) return { status: 404, body: { error: "Invoice not found" } };',
              "    return { status: 200, body: invoice };",
              "  }",
              "",
              '  return { status: 404, body: { error: "Not found" } };',
            ].join("\n"),
          },
          {
            kind: "create",
            path: "test/getInvoice.test.js",
            content: [
              'import assert from "node:assert/strict";',
              'import { test } from "node:test";',
              'import { handleRequest } from "../src/router.js";',
              "",
              'test("GET /invoices/:id returns the invoice", () => {',
              '  const res = handleRequest("GET", "/invoices/2");',
              "  assert.equal(res.status, 200);",
              '  assert.equal(res.body.customer, "Bharat Supplies");',
              "});",
              "",
              'test("GET /invoices/:id returns 404 for a missing invoice", () => {',
              '  const res = handleRequest("GET", "/invoices/999");',
              "  assert.equal(res.status, 404);",
              '  assert.deepEqual(res.body, { error: "Invoice not found" });',
              "});",
              "",
              'test("GET /invoices/:id returns 400 for a non-positive or non-numeric id", () => {',
              '  for (const id of ["abc", "0", "-1", "1.5"]) {',
              '    assert.equal(handleRequest("GET", `/invoices/${id}`).status, 400, id);',
              "  }",
              "});",
              "",
            ].join("\n"),
          },
        ],
      }),
    ];
  }

  private repair(step: number): FakeBlock[] {
    if (step === 0) {
      return [
        text("[demo, scripted] Reading the route that failed its test."),
        this.use("read_file", { path: "src/router.js" }),
      ];
    }
    return [
      this.use("submit_edits", {
        notes: "The id check only rejected non-numeric ids. It now also rejects 0, negative numbers and fractions.",
        edits: [{ kind: "replace", path: "src/router.js", search: BUGGY_ID_CHECK, replace: CORRECT_ID_CHECK }],
      }),
    ];
  }

  private review(request: LLMRequest): FakeBlock[] {
    const prompt = JSON.stringify(request.messages[0]?.content ?? "");
    const failed = /exit code (?!0\b)\S+|timed out|No verification commands were run/.test(prompt);
    return [
      this.use("submit_review", {
        verdict: failed ? "needs_changes" : "looks_good",
        summary: failed
          ? "[demo, scripted] The route and data function were added, but verification did not pass, so the change cannot be accepted yet."
          : "[demo, scripted] The diff adds getInvoiceById() and a GET /invoices/:id route that validates the id and returns 200/400/404, with tests for each case. The test run passed.",
        acceptanceCriteria: [
          { criterion: "200 with the invoice when it exists", status: failed ? "unclear" : "met", evidence: failed ? NOT_VERIFIED : "router.js returns { status: 200, body: invoice }; covered by test 'returns the invoice'" },
          { criterion: "404 when the invoice does not exist", status: failed ? "unclear" : "met", evidence: failed ? NOT_VERIFIED : 'returns { error: "Invoice not found" }; covered by the 404 test' },
          { criterion: "400 for a non-positive-integer id", status: failed ? (this.options.firstAttemptFails ? "not_met" : "unclear") : "met", evidence: failed ? NOT_VERIFIED : "Number.isInteger(id) && id > 0 check; test covers abc, 0, -1, 1.5" },
        ],
        findings: [
          ...(failed && this.options.firstAttemptFails
            ? [
                {
                  severity: "high",
                  file: "src/router.js",
                  message: "Only non-numeric ids are rejected. 0, -1 and 1.5 reach the lookup and return 404 instead of 400.",
                },
              ]
            : []),
          {
            severity: "low",
            file: "src/router.js",
            message: "Ids with leading zeros or whitespace (e.g. '/invoices/01') are accepted because Number() is lenient. Probably fine, but worth a decision.",
          },
        ],
        unresolved: ["Decide whether '/invoices/01' should be treated as id 1 or rejected."],
      }),
    ];
  }

  private use(name: string, input: unknown): FakeBlock {
    return { type: "tool_use", id: `toolu_demo_${++this.ids}`, name, input };
  }

  private reply(content: FakeBlock[]): LLMMessage {
    const message = fakeMessage(content);
    return { ...message, model: this.model };
  }
}
