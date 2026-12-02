import assert from "node:assert/strict";
import test from "node:test";
import {
  rememberSessionReturn,
  takeSessionReturn,
} from "../client/session-return.ts";

test("native sidebar returns once to the exact origin on the same host", () => {
  const origin = {
    repository: "one/repo",
    issue: "244",
    detail: "focused",
    from: "issue",
  };
  rememberSessionReturn("a", origin, "focused-session");
  assert.equal(takeSessionReturn("b"), undefined);
  const restored = takeSessionReturn("a");
  const { returnVisit, ...route } = restored;
  assert.match(returnVisit, /^\d+$/);
  assert.deepEqual(route, { ...origin, returnFocus: "focused-session" });
  assert.equal(takeSessionReturn("a"), undefined);
});
