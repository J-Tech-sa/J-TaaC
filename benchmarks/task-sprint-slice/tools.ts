/**
 * Track 6B Slice 2 — Task & Sprint Management Domain Tools (5 Governed Tools)
 *
 * Tools:
 * 1. task.create        (plane-3, mutates: true,  minRole: 'user')
 * 2. task.assign        (plane-2, mutates: true,  minRole: 'team')
 * 3. sprint.bulkMove    (plane-2, mutates: true,  minRole: 'team')
 * 4. milestone.close    (plane-2, mutates: true,  minRole: 'admin')
 * 5. board.auditSummary (plane-3, mutates: false, minRole: 'auditor')
 *
 * Every compact catalog entry is strictly <= 15 tokens (GATE-6.1).
 * Every mutating tool passes boot-time verifyUndo: true state-hash symmetry (GATE-6.7).
 */

import {
  z,
  defineTool,
  pii,
  canonicalizeJson,
  TaacError,
  TAAC_ERROR_CODES,
  type ToolContext,
  type DryRunReceipt,
} from '../shared/deps.ts';
import { sha256Hex } from '../shared/metrics.ts';
import {
  createGoldenMockTaskPorts,
  type TaskSprintPorts,
} from './ports.ts';
import type { PriorTaskPlacement } from './types.ts';

/* ========================================================================= */
/* 1. task.create                                                            */
/* ========================================================================= */

export const TaskCreateInputSchema = z.object({
  taskId: z.string().min(3).max(64).describe('Unique task card identifier'),
  title: z.string().min(3).max(180).describe('Task deliverable title'),
  priority: z.enum(['low', 'medium', 'high', 'critical']).describe('Operational priority'),
  storyPoints: z.number().int().min(1).max(21).describe('Fibonacci story point estimate (1..21)'),
  tags: z.array(z.string().min(1).max(32)).max(8).describe('Classification tags'),
  milestoneId: z.string().min(2).max(64).optional().describe('Optional parent milestone ID'),
});

export const TaskCreateOutputSchema = z.object({
  taskId: z.string(),
  title: z.string(),
  priority: z.enum(['low', 'medium', 'high', 'critical']),
  storyPoints: z.number().int(),
  sprintId: z.string().nullable(),
  status: z.enum(['TODO', 'IN_PROGRESS', 'DONE']),
  createdAtIso: z.string(),
});

export type TaskCreateInput = z.infer<typeof TaskCreateInputSchema>;
export type TaskCreateOutput = z.infer<typeof TaskCreateOutputSchema>;

export const taskCreateTool = defineTool<TaskCreateInput, TaskCreateOutput, TaskSprintPorts>({
  id: 'task.create',
  version: '1.0.0',
  summary: 'Create sprint task card',
  mutates: true,
  policy: {
    minRole: 'user',
    requireDryRunBeforeExecute: true,
    auditClassification: 'TASK_AUTHORING',
    plane: 'plane-3',
  },
  input: TaskCreateInputSchema,
  output: TaskCreateOutputSchema,

  async dryRun(input: TaskCreateInput, ctx: ToolContext<TaskSprintPorts>): Promise<DryRunReceipt> {
    const existing = await ctx.ports.boardRepo.findTask(input.taskId);
    if (existing) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Task '${input.taskId}' already exists`,
        409
      );
    }
    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Create task '${input.title}' (${input.storyPoints} pts, ${input.priority}) in Backlog`,
      diff: {
        before: null,
        after: {
          taskId: input.taskId,
          title: input.title,
          priority: input.priority,
          storyPoints: input.storyPoints,
          sprintId: null,
          status: 'TODO',
        },
      },
    };
  },

  async execute(input: TaskCreateInput, ctx: ToolContext<TaskSprintPorts>) {
    const createdAtIso = ctx.nowIso();
    await ctx.ports.boardRepo.insertTask({
      taskId: input.taskId,
      title: input.title,
      priority: input.priority,
      storyPoints: input.storyPoints,
      tags: input.tags,
      sprintId: null,
      milestoneId: input.milestoneId ?? null,
      assigneeId: null,
      assigneeEmail: null,
      status: 'TODO',
      createdAtIso,
    });

    return {
      data: {
        taskId: input.taskId,
        title: input.title,
        priority: input.priority,
        storyPoints: input.storyPoints,
        sprintId: null,
        status: 'TODO',
        createdAtIso,
      },
      undoPayload: { taskId: input.taskId },
    };
  },

  async undo(undoPayload: { taskId: string }, ctx: ToolContext<TaskSprintPorts>) {
    await ctx.ports.boardRepo.deleteTask(undoPayload.taskId);
  },

  goldenTests: [
    {
      name: 'creates-backlog-task-and-deletes-on-undo',
      mockPorts: () => createGoldenMockTaskPorts('empty'),
      input: {
        taskId: 'task_golden_new_01',
        title: 'Implement audit velocity chart',
        priority: 'high',
        storyPoints: 5,
        tags: ['pmo', 'analytics'],
      },
      expectOutput: (out) =>
        out.taskId === 'task_golden_new_01' && out.sprintId === null && out.status === 'TODO',
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 2. task.assign                                                            */
/* ========================================================================= */

export const TaskAssignInputSchema = z.object({
  taskId: z.string().min(3).max(64).describe('Task card ID to assign'),
  assigneeId: z.string().min(2).max(64).describe('Team member ID'),
  assigneeEmail: pii(z.string().email().describe('Team member contact email'), { category: 'email' }),
  maxMemberWorkloadPoints: z.number().int().positive().optional().describe('Workload ceiling (default 25 pts)'),
});

export const TaskAssignOutputSchema = z.object({
  taskId: z.string(),
  assigneeId: z.string(),
  assigneeEmail: pii(z.string(), { category: 'email' }),
  projectedWorkloadPoints: z.number().int(),
});

export type TaskAssignInput = z.infer<typeof TaskAssignInputSchema>;
export type TaskAssignOutput = z.infer<typeof TaskAssignOutputSchema>;

interface TaskAssignUndoPayload {
  taskId: string;
  previousAssigneeId: string | null;
  previousAssigneeEmail: string | null;
}

export const taskAssignTool = defineTool<TaskAssignInput, TaskAssignOutput, TaskSprintPorts>({
  id: 'task.assign',
  version: '1.0.0',
  summary: 'Assign task to member',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'WORKLOAD_ASSIGNMENT',
    plane: 'plane-2',
  },
  input: TaskAssignInputSchema,
  output: TaskAssignOutputSchema,

  async dryRun(input: TaskAssignInput, ctx: ToolContext<TaskSprintPorts>): Promise<DryRunReceipt> {
    const task = await ctx.ports.boardRepo.findTask(input.taskId);
    if (!task) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Task '${input.taskId}' not found`,
        404
      );
    }
    const currentPoints = await ctx.ports.boardRepo.getAssigneeLoadPoints(input.assigneeId);
    const maxPoints = input.maxMemberWorkloadPoints ?? 25;
    const projected =
      task.assigneeId === input.assigneeId ? currentPoints : currentPoints + task.storyPoints;
    if (projected > maxPoints) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Assignee '${input.assigneeId}' workload ${projected} pts exceeds ceiling ${maxPoints} pts`,
        400
      );
    }

    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'low',
      reversible: true,
      preconditionStateHash,
      summary: `Assign ${input.taskId} to ${input.assigneeId} (projected load: ${projected} pts)`,
      diff: {
        before: { taskId: task.taskId, assigneeId: task.assigneeId },
        after: { taskId: task.taskId, assigneeId: input.assigneeId, projectedWorkloadPoints: projected },
      },
    };
  },

  async execute(input: TaskAssignInput, ctx: ToolContext<TaskSprintPorts>) {
    const before = await ctx.ports.boardRepo.findTask(input.taskId);
    if (!before) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Task '${input.taskId}' not found`,
        404
      );
    }
    const currentPoints = await ctx.ports.boardRepo.getAssigneeLoadPoints(input.assigneeId);
    const maxPoints = input.maxMemberWorkloadPoints ?? 25;
    const projected =
      before.assigneeId === input.assigneeId ? currentPoints : currentPoints + before.storyPoints;
    if (projected > maxPoints) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Assignee '${input.assigneeId}' workload ${projected} pts exceeds ceiling ${maxPoints} pts`,
        400
      );
    }

    await ctx.ports.boardRepo.assignTask(input.taskId, input.assigneeId, input.assigneeEmail);

    const undoPayload: TaskAssignUndoPayload = {
      taskId: before.taskId,
      previousAssigneeId: before.assigneeId,
      previousAssigneeEmail: before.assigneeEmail,
    };

    return {
      data: {
        taskId: before.taskId,
        assigneeId: input.assigneeId,
        assigneeEmail: input.assigneeEmail,
        projectedWorkloadPoints: projected,
      },
      undoPayload,
    };
  },

  async undo(undoPayload: TaskAssignUndoPayload, ctx: ToolContext<TaskSprintPorts>) {
    await ctx.ports.boardRepo.assignTask(
      undoPayload.taskId,
      undoPayload.previousAssigneeId,
      undoPayload.previousAssigneeEmail
    );
  },

  goldenTests: [
    {
      name: 'assigns-task-with-workload-check-and-restores-on-undo',
      mockPorts: () => createGoldenMockTaskPorts('with-backlog-15'),
      input: {
        taskId: 'task_01',
        assigneeId: 'eng_sample_02',
        assigneeEmail: 'assignee.golden@example.sa',
        maxMemberWorkloadPoints: 20,
      },
      expectOutput: (out) => out.assigneeId === 'eng_sample_02' && out.projectedWorkloadPoints === 3,
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 3. sprint.bulkMove (Composite Multi-Record Batch dryRun + Atomic Undo)    */
/* ========================================================================= */

export const SprintBulkMoveInputSchema = z.object({
  taskIds: z.array(z.string().min(2).max(64)).min(1).max(50).describe('Batch of task IDs to move'),
  targetSprintId: z.string().min(2).max(64).describe('Target active sprint identifier'),
});

export const SprintBulkMoveOutputSchema = z.object({
  targetSprintId: z.string(),
  movedTaskCount: z.number().int(),
  movedStoryPoints: z.number().int(),
  movedTaskIds: z.array(z.string()),
});

export type SprintBulkMoveInput = z.infer<typeof SprintBulkMoveInputSchema>;
export type SprintBulkMoveOutput = z.infer<typeof SprintBulkMoveOutputSchema>;

interface SprintBulkMoveUndoPayload {
  priorPlacements: PriorTaskPlacement[];
}

export const sprintBulkMoveTool = defineTool<
  SprintBulkMoveInput,
  SprintBulkMoveOutput,
  TaskSprintPorts
>({
  id: 'sprint.bulkMove',
  version: '1.0.0',
  summary: 'Move task batch to sprint',
  mutates: true,
  policy: {
    minRole: 'team',
    requireDryRunBeforeExecute: true,
    auditClassification: 'SPRINT_BATCH_MUTATION',
    plane: 'plane-2',
  },
  input: SprintBulkMoveInputSchema,
  output: SprintBulkMoveOutputSchema,

  async dryRun(input: SprintBulkMoveInput, ctx: ToolContext<TaskSprintPorts>): Promise<DryRunReceipt> {
    const sprint = await ctx.ports.boardRepo.findSprint(input.targetSprintId);
    if (!sprint) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Sprint '${input.targetSprintId}' not found`,
        404
      );
    }

    let batchPoints = 0;
    const sourceSprintSet = new Set<string | null>();
    for (const id of input.taskIds) {
      const t = await ctx.ports.boardRepo.findTask(id);
      if (!t) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `Task '${id}' not found`,
          404
        );
      }
      sourceSprintSet.add(t.sprintId);
      if (t.sprintId !== input.targetSprintId) {
        batchPoints += t.storyPoints;
      }
    }

    const currentSprintPoints = await ctx.ports.boardRepo.getSprintLoadPoints(input.targetSprintId);
    if (currentSprintPoints + batchPoints > sprint.capacityPoints) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Moving ${batchPoints} pts into '${input.targetSprintId}' exceeds sprint capacity ${sprint.capacityPoints} pts`,
        400
      );
    }

    const preconditionStateHash = await ctx.computeStateHash(input);
    const uniformBeforeSprint =
      sourceSprintSet.size === 1 ? Array.from(sourceSprintSet)[0]! : 'mixed';

    return {
      canExecute: true,
      riskLevel: 'medium',
      reversible: true,
      preconditionStateHash,
      summary: `Move ${input.taskIds.length} tasks (${batchPoints} pts) into ${input.targetSprintId}`,
      diff: {
        before: {
          sprintId: uniformBeforeSprint,
          taskCount: input.taskIds.length,
          storyPoints: batchPoints,
        },
        after: {
          sprintId: input.targetSprintId,
          taskCount: input.taskIds.length,
          storyPoints: batchPoints,
        },
      },
    };
  },

  async execute(input: SprintBulkMoveInput, ctx: ToolContext<TaskSprintPorts>) {
    const sprint = await ctx.ports.boardRepo.findSprint(input.targetSprintId);
    if (!sprint) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Sprint '${input.targetSprintId}' not found`,
        404
      );
    }

    const { movedTasks, priorPlacements } = await ctx.ports.boardRepo.bulkMoveTasksToSprint(
      input.taskIds,
      input.targetSprintId
    );
    const movedStoryPoints = movedTasks.reduce((acc, t) => acc + t.storyPoints, 0);

    const undoPayload: SprintBulkMoveUndoPayload = { priorPlacements };

    return {
      data: {
        targetSprintId: input.targetSprintId,
        movedTaskCount: movedTasks.length,
        movedStoryPoints,
        movedTaskIds: movedTasks.map((t) => t.taskId),
      },
      undoPayload,
    };
  },

  async undo(undoPayload: SprintBulkMoveUndoPayload, ctx: ToolContext<TaskSprintPorts>) {
    await ctx.ports.boardRepo.restoreBulkMove(undoPayload.priorPlacements);
  },

  goldenTests: [
    {
      name: 'moves-15-backlog-tasks-atomically-and-reverts-all-15-on-undo',
      mockPorts: () => createGoldenMockTaskPorts('with-backlog-15'),
      input: {
        taskIds: Array.from({ length: 15 }, (_, idx) => `task_${String(idx + 1).padStart(2, '0')}`),
        targetSprintId: 'sprint-14',
      },
      expectOutput: (out) =>
        out.movedTaskCount === 15 &&
        out.movedStoryPoints === 45 &&
        out.targetSprintId === 'sprint-14',
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 4. milestone.close                                                        */
/* ========================================================================= */

export const MilestoneCloseInputSchema = z.object({
  milestoneId: z.string().min(2).max(64).describe('Milestone ID to seal'),
  releaseNotes: z.string().min(5).max(300).describe('Delivery attestation summary'),
});

export const MilestoneCloseOutputSchema = z.object({
  milestoneId: z.string(),
  title: z.string(),
  status: z.enum(['SEALED']),
  completedTaskCount: z.number().int(),
  sealedAtIso: z.string(),
  attestationDigest: z.string(),
});

export type MilestoneCloseInput = z.infer<typeof MilestoneCloseInputSchema>;
export type MilestoneCloseOutput = z.infer<typeof MilestoneCloseOutputSchema>;

export const milestoneCloseTool = defineTool<
  MilestoneCloseInput,
  MilestoneCloseOutput,
  TaskSprintPorts
>({
  id: 'milestone.close',
  version: '1.0.0',
  summary: 'Seal sprint milestone',
  mutates: true,
  policy: {
    minRole: 'admin',
    requireDryRunBeforeExecute: true,
    auditClassification: 'MILESTONE_SEAL',
    plane: 'plane-2',
  },
  input: MilestoneCloseInputSchema,
  output: MilestoneCloseOutputSchema,

  async dryRun(input: MilestoneCloseInput, ctx: ToolContext<TaskSprintPorts>): Promise<DryRunReceipt> {
    const milestone = await ctx.ports.boardRepo.findMilestone(input.milestoneId);
    if (!milestone) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
        `Milestone '${input.milestoneId}' not found`,
        404
      );
    }
    if (milestone.status === 'SEALED') {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
        `Milestone '${input.milestoneId}' is already sealed`,
        409
      );
    }

    const tasks = (await ctx.ports.boardRepo.listTasks()).filter(
      (t) => t.milestoneId === input.milestoneId
    );
    const incomplete = tasks.filter((t) => t.status !== 'DONE');
    if (incomplete.length > 0) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Cannot seal milestone '${input.milestoneId}': ${incomplete.length} task(s) are not DONE`,
        400
      );
    }

    const preconditionStateHash = await ctx.computeStateHash(input);
    return {
      canExecute: true,
      riskLevel: 'high',
      reversible: true,
      preconditionStateHash,
      summary: `Seal milestone '${milestone.title}' (${tasks.length} completed tasks)`,
      diff: {
        before: { milestoneId: milestone.milestoneId, status: milestone.status },
        after: { milestoneId: milestone.milestoneId, status: 'SEALED', completedTaskCount: tasks.length },
      },
    };
  },

  async execute(input: MilestoneCloseInput, ctx: ToolContext<TaskSprintPorts>) {
    const tasks = (await ctx.ports.boardRepo.listTasks()).filter(
      (t) => t.milestoneId === input.milestoneId
    );
    const incomplete = tasks.filter((t) => t.status !== 'DONE');
    if (incomplete.length > 0) {
      throw new TaacError(
        TAAC_ERROR_CODES.ERR_INPUT_VALIDATION_FAILED,
        `Cannot seal milestone '${input.milestoneId}': ${incomplete.length} task(s) are not DONE`,
        400
      );
    }

    const sealedAtIso = ctx.nowIso();
    const attestationDigest = `sha256:${sha256Hex(
      canonicalizeJson({
        milestoneId: input.milestoneId,
        releaseNotes: input.releaseNotes,
        completedTaskIds: tasks.map((t) => t.taskId),
        sealedAtIso,
      })
    )}`;

    const updated = await ctx.ports.boardRepo.sealMilestone(
      input.milestoneId,
      sealedAtIso,
      attestationDigest
    );

    return {
      data: {
        milestoneId: updated.milestoneId,
        title: updated.title,
        status: 'SEALED',
        completedTaskCount: tasks.length,
        sealedAtIso,
        attestationDigest,
      },
      undoPayload: { milestoneId: updated.milestoneId },
    };
  },

  async undo(undoPayload: { milestoneId: string }, ctx: ToolContext<TaskSprintPorts>) {
    await ctx.ports.boardRepo.reopenMilestone(undoPayload.milestoneId);
  },

  goldenTests: [
    {
      name: 'seals-completed-milestone-and-reopens-on-undo',
      mockPorts: () => createGoldenMockTaskPorts('with-completed-milestone'),
      input: {
        milestoneId: 'ms-q4-release',
        releaseNotes: 'All Q4 sovereign verification suites complete',
      },
      expectOutput: (out) =>
        out.status === 'SEALED' &&
        out.completedTaskCount === 3 &&
        out.attestationDigest.startsWith('sha256:'),
      verifyUndo: true,
    },
  ],
});

/* ========================================================================= */
/* 5. board.auditSummary                                                     */
/* ========================================================================= */

export const BoardAuditSummaryInputSchema = z.object({
  sprintId: z.string().min(2).max(64).optional().describe('Optional sprint ID filter'),
});

export const BoardAuditSummaryOutputSchema = z.object({
  totalTasks: z.number().int(),
  backlogTaskCount: z.number().int(),
  sprintTaskCount: z.number().int(),
  completedStoryPoints: z.number().int(),
  remainingStoryPoints: z.number().int(),
  completionPercentage: z.number(),
});

export type BoardAuditSummaryInput = z.infer<typeof BoardAuditSummaryInputSchema>;
export type BoardAuditSummaryOutput = z.infer<typeof BoardAuditSummaryOutputSchema>;

export const boardAuditSummaryTool = defineTool<
  BoardAuditSummaryInput,
  BoardAuditSummaryOutput,
  TaskSprintPorts
>({
  id: 'board.auditSummary',
  version: '1.0.0',
  summary: 'Compute sprint board metrics',
  mutates: false,
  policy: {
    minRole: 'auditor',
    auditClassification: 'PMO_BOARD_AUDIT',
    plane: 'plane-3',
  },
  input: BoardAuditSummaryInputSchema,
  output: BoardAuditSummaryOutputSchema,

  async execute(input: BoardAuditSummaryInput, ctx: ToolContext<TaskSprintPorts>) {
    const allTasks = await ctx.ports.boardRepo.listTasks();
    const backlogTaskCount = allTasks.filter((t) => t.sprintId === null).length;
    const filtered = input.sprintId
      ? allTasks.filter((t) => t.sprintId === input.sprintId)
      : allTasks;

    const completedStoryPoints = filtered
      .filter((t) => t.status === 'DONE')
      .reduce((acc, t) => acc + t.storyPoints, 0);
    const remainingStoryPoints = filtered
      .filter((t) => t.status !== 'DONE')
      .reduce((acc, t) => acc + t.storyPoints, 0);
    const totalPoints = completedStoryPoints + remainingStoryPoints;
    const completionPercentage =
      totalPoints === 0 ? 100 : Number(((completedStoryPoints / totalPoints) * 100).toFixed(2));

    return {
      data: {
        totalTasks: allTasks.length,
        backlogTaskCount,
        sprintTaskCount: filtered.filter((t) => t.sprintId !== null).length,
        completedStoryPoints,
        remainingStoryPoints,
        completionPercentage,
      },
    };
  },

  goldenTests: [
    {
      name: 'computes-board-velocity-and-backlog-counts',
      mockPorts: () => createGoldenMockTaskPorts('with-completed-milestone'),
      input: { sprintId: 'sprint-14' },
      expectOutput: (out) =>
        out.totalTasks === 3 &&
        out.completedStoryPoints === 9 &&
        out.completionPercentage === 100,
    },
  ],
});
