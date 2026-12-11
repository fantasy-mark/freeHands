"use strict";
// JSDoc contract only; no runtime code. Every other file reads these types first.

/** @typedef {"manual"|"external"} Source */
/** @typedef {"queued"|"requirements"|"implementation"|"acceptance"|"summary"} Stage */
/** @typedef {"completed"|"aborted"} Outcome */
/** @typedef {"agent"|"tool"|"user"} Role */

/** @typedef {{seq:number, role:Role, text:string, at:number}} LogEntry */
/** @typedef {{path:string, add:number, del:number}} FileStat */
/** @typedef {{files:FileStat[], additions:number, deletions:number}} ChangeSummary */
/** @typedef {{command:string, exitCode:number, tail:string}} CheckResult */

/**
 * Acceptance rides on the round; `phase` is the stored sub-state the composite
 * stage key is built from ("acceptance:checking" | "acceptance:awaiting").
 * @typedef {{phase:"checking"|"awaiting", unconfigured:boolean, results:CheckResult[]|null,
 *            runAt:number|null, verdict:"pass"|"reject"|null, verdictNote:string,
 *            decidedAt:number|null}} Acceptance
 */

/**
 * One implementation round. Closed rounds are never mutated again, which is
 * what makes the read-only history view a pure projection (Readme story 11).
 * @typedef {{id:string, index:number, branch:string, status:"pending"|"running"|"ended",
 *            resumedFrom:string|null, startedAt:number, endedAt:number|null,
 *            log:LogEntry[], changes:ChangeSummary|null, acceptance:Acceptance|null}} Round
 */

/**
 * @typedef {{id:string, seq:number, title:string, body:string, criteria:string,
 *            source:Source, sourceNote:string, projectId:string, worktree:string|null,
 *            stage:Stage|null, outcome:Outcome|null, rounds:Round[],
 *            summary:{body:string}|null,
 *            createdAt:number, releasedAt:number|null, archivedAt:number|null}} Requirement
 */

/**
 * `root` is the absolute local directory a real project was added from; demo
 * seeds have null. `git` is the server's recognition result — false means the
 * directory is not a git repository, so `worktrees` is empty and the view
 * hides the select and shows the 非 git badge.
 * @typedef {{id:string, name:string, path:string, root:string|null, git:boolean,
 *            checks:string[], worktrees:string[]}} Project
 */

/** An empty `worktrees` list means the project offers no choice and the view
 * hides the select. */

/**
 * Three buckets, not one array: the 队列/当前/历史 tabs and the state machine
 * all read this same shape, so duplicate membership is unrepresentable.
 * @typedef {{queue:Requirement[], current:Requirement|null, archived:Requirement[],
 *            projects:Project[], nextSeq:number}} DomainState
 */

/** @typedef {{selectedStage:"requirements"|"implementation"|"acceptance"|"summary",
 *            listOpen:boolean, listTab:"queue"|"current"|"history",
 *            openHistoryId:string|null, editingQueueId:string|null,
 *            addProjectOpen:boolean, addProjectMessage:string|null}} UiState */

/** @typedef {{domain:DomainState, ui:UiState, version:number, streamVersion:number}} AppState */

/**
 * Pure data emitted by reducers; executed by the effect runner in ports.js.
 * @typedef {{type:"startRound", roundId:string, projectId:string, branch:string,
 *            resumeNote:string|null, reqTitle:string}
 *         |{type:"runChecks", roundId:string, projectId:string, branch:string}
 *         |{type:"writeSummary", reqId:string}
 *         |{type:"abortRound", roundId:string}
 *         |{type:"createProject", root:string}} Effect
 */

/**
 * @typedef {{startRound:(spec:{roundId:string, projectId:string, branch:string,
 *                           resumeNote:string|null, reqTitle:string}) =>
 *                           {send:(text:string)=>void, abort:()=>void, done:Promise<ChangeSummary|null>},
 *           runChecks:(spec:{projectId:string, branch:string})=>Promise<CheckResult[]>,
 *           draftSummary:(req:Requirement)=>Promise<string>,
 *           createProject:(root:string)=>Promise<Project>}} Ports
 */
