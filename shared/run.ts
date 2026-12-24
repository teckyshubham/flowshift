import type { OrderRequest, OrderResponseBody, Scenario, Trace } from './contract.js';
import type { ComparisonResult, ExpectedResult } from './expected.js';

/** One real call to the order API, with the prediction it was checked against. */
export interface RunResult {
  scenario: Scenario;
  request: OrderRequest;
  status: number;
  headers: Record<string, string>;
  /** Response body as the client sees it (without `_trace`). */
  body: OrderResponseBody;
  trace: Trace;
  expected: ExpectedResult;
  comparison: ComparisonResult;
  /** Wall-clock round trip measured in the browser, ms. */
  roundTripMs: number;
  ranAt: string;
}
