import assert from "node:assert/strict";
import test from "node:test";
import { agentTimeoutMs } from "../dist/sandbox.js";

test("SPECSTAR_AGENT_TIMEOUT_MS overrides the 300s agent limit", () => {
  const saved = process.env.SPECSTAR_AGENT_TIMEOUT_MS;
  try {
    delete process.env.SPECSTAR_AGENT_TIMEOUT_MS;
    assert.equal(agentTimeoutMs(), 300000);
    process.env.SPECSTAR_AGENT_TIMEOUT_MS = "900000";
    assert.equal(agentTimeoutMs(), 900000);
    process.env.SPECSTAR_AGENT_TIMEOUT_MS = "5";
    assert.equal(agentTimeoutMs(), 300000);
  } finally {
    if (saved === undefined) delete process.env.SPECSTAR_AGENT_TIMEOUT_MS;
    else process.env.SPECSTAR_AGENT_TIMEOUT_MS = saved;
  }
});
