import type { RunState } from "./pipeline.js";

export const STEP_KEYS = ["sanity", "plan", "implement", "test", "verify", "land"] as const;
export type StepKey = (typeof STEP_KEYS)[number];
export type StepState = "todo" | "active" | "wait" | "done" | "fail";

export interface Step {
  key: StepKey;
  state: StepState;
}

/** Derive the pipeline stepper from a run. Pure, shared by the web studio and the terminal. */
export function pipelineSteps(run: Pick<RunState, "stage" | "status" | "error" | "rejection"> | null | undefined): Step[] {
  const states: Record<StepKey, StepState> = { sanity: "todo", plan: "todo", implement: "todo", test: "todo", verify: "todo", land: "todo" };
  if (!run) return STEP_KEYS.map((key) => ({ key, state: "todo" }));
  const upTo = (index: number, current: StepState, parallel = 0) => {
    STEP_KEYS.forEach((key, i) => {
      if (i < index) states[key] = "done";
      else if (i === index || (parallel && i <= index + parallel)) states[key] = current;
    });
  };
  switch (run.stage) {
    case "need_sanity": upTo(0, "active"); break;
    case "need_plan": upTo(1, "active"); break;
    case "need_approval": upTo(1, "wait"); break;
    case "need_execute": upTo(2, "active", 1); break;
    case "need_verify": upTo(4, "active"); break;
    case "need_spec_merge": upTo(4, "fail"); break;
    case "done": STEP_KEYS.forEach((key) => (states[key] = "done")); break;
    case "failed": {
      const step = run.rejection?.step ?? failedStep(run.error?.code);
      const index = step === "sanity" ? 0 : step === "plan" ? 1 : step === "implement" ? 2 : step === "test" ? 3 : 4;
      upTo(index, "fail");
      break;
    }
  }
  return STEP_KEYS.map((key) => ({ key, state: states[key] }));
}

function failedStep(code: string | undefined): "sanity" | "plan" | "implement" | "test" | "verify" {
  if (!code) return "verify";
  if (code === "sanity_failed") return "sanity";
  if (code.includes("implementor")) return "implement";
  if (code.includes("tester")) return "test";
  if (code === "agent_empty" || code === "agent_failed" || code === "agent_result_missing") return "implement";
  return "verify";
}

export function isRejected(run: Pick<RunState, "stage" | "rejection">): boolean {
  return Boolean(run.rejection) && (run.stage === "need_spec_merge" || run.stage === "failed");
}
