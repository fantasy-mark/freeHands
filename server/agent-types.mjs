/**
 * Agent backend types for freeHands.
 *
 * Data shapes (contracts):
 *
 * StartRoundRequest:
 *   { roundId: string, projectId: string, branch: string,
 *     resumeNote: string|null, reqTitle: string, projectPath: string }
 *
 * AgentStreamEvent (discriminated union):
 *   { type: "line", role: "agent"|"tool", text: string }
 *   { type: "done", summary: ChangeSummary }
 *   { type: "error", message: string }
 *
 * ChangeSummary:
 *   { files: [{path, add, del}], additions: number, deletions: number }
 */

export {};
