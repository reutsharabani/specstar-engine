/**
 * Agent workspaces are git-less exports. See worktree.ts.
 * This module remains so older imports keep resolving.
 */
export { exportAgentTree, diffAgainstCommit, commitWorktree } from "./worktree.js";
export type { AgentTree, TreeChange } from "./worktree.js";
