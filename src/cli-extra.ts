import { approveRun, dismissSpecPr, type RunState } from "./pipeline.js";
import { listRuns } from "./pipeline.js";
import { loadBehaviours, runSuiteNow } from "./behaviours.js";
import { renderBehaviours } from "./dashboard.js";
import { rewriteView } from "./studio.js";
import { SpecstarError } from "./util.js";

/** Commands added after milestone 1. Returns true when it handled the command. */
export async function extraCommand(
  command: string,
  args: string[],
  repo: string,
  flags: { json: boolean; run?: boolean },
  write: (value: unknown, human: string) => void,
): Promise<boolean> {
  if (command === "behaviours" || command === "behaviors") {
    if (flags.run) await runSuiteNow(repo);
    const report = await loadBehaviours(repo);
    write(report, await renderBehaviours(repo, report, args[0] ? args[0].padStart(4, "0") : undefined));
    return true;
  }
  if (command === "spec-pr") {
    const action = args[0];
    const feature = args[1];
    if ((action !== "reject" && action !== "merge") || !feature) {
      throw new SpecstarError("usage: specstar spec-pr reject|merge <feature-id>", "usage");
    }
    const id = feature.padStart(4, "0");
    let run: RunState;
    if (action === "reject") {
      run = await dismissSpecPr(repo, { featureId: id });
    } else {
      const waiting = (await listRuns(repo)).find((item) => item.featureId === id && item.stage === "need_spec_merge");
      if (!waiting) throw new SpecstarError(`no open spec PR for feature ${id}`, "spec_pr_missing");
      run = await approveRun(repo, waiting.id);
    }
    write({ run }, `✗ spec PR ${id} ${action === "reject" ? "dismissed" : "merged"} · run ${run.status}`.replace("✗", action === "reject" ? "✗" : "✓"));
    return true;
  }
  if (command === "spec" && args[0] === "diff") {
    const id = (args[1] ?? "").padStart(4, "0");
    const view = await rewriteView(repo, id);
    write(view, view.rewritten ? view.diff : "not rewritten (raw spec in use)");
    return true;
  }
  return false;
}
