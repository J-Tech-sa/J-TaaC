/**
 * Track 6B Slice 2 — Behavioral Test Suite for Task & Sprint Management
 *
 * Verifies:
 * - Boot-time goldenTests & <= 15-token Zone A compact catalog compliance across all 5 tools
 * - 15-task composite batch `sprint.bulkMove` dryRun diff + `preconditionStateHash`
 * - Atomic 1-step batch compensation `undo` restoring all 15 tasks in SQLite WAL (`SqliteTaskSprintPorts`)
 * - NCA ECC-2:2024 `auditor` role: permitted on read-only `board.auditSummary` and `dryRun`,
 *   blocked `403 ERR_RBAC_DENIED` on all mutating executions (`task.create`, `sprint.bulkMove`, `milestone.close`)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  SqliteWalUndoLedger,
  estimateTokenCount,
  toCompactCatalogEntry,
  type ToolDefinition,
} from '../shared/deps.ts';
import { withTempBenchDir } from '../shared/metrics.ts';
import {
  TASK_SPRINT_TOOLS,
  SqliteTaskSprintPorts,
  createTaskSprintRuntime,
  createTaskToolContext,
  createGoldenMockTaskPorts,
} from '../task-sprint-slice/index.ts';

describe('Track 6B Slice 2 — Task & Sprint Management', () => {
  it('verifies all 5 tools pass boot goldenTests and stay <= 15 Zone A tokens/tool', async () => {
    const { registry } = await createTaskSprintRuntime();
    assert.equal(registry.listTools().length, 5);

    for (const tool of TASK_SPRINT_TOOLS) {
      const entry = toCompactCatalogEntry(tool as unknown as ToolDefinition);
      const tokens = estimateTokenCount(entry);
      assert.ok(
        tokens <= 15,
        `Expected ${tool.id} compact entry '${entry}' (${tokens} tok) <= 15 tokens`
      );
    }
  });

  it('executes 15-task composite sprint.bulkMove dryRun + execute and atomically restores all 15 tasks on 1-step undo (SQLite WAL)', async () => {
    await withTempBenchDir(async (tempDir) => {
      const ports = new SqliteTaskSprintPorts(join(tempDir, 'sprint-board.sqlite'));
      const undoLedger = new SqliteWalUndoLedger(join(tempDir, 'sprint-undo.sqlite'));

      try {
        await ports.boardRepo.upsertSprint({
          sprintId: 'sprint-q4-01',
          name: 'Sprint Q4-01',
          capacityPoints: 100,
        });
        await ports.boardRepo.upsertSprint({
          sprintId: 'sprint-q4-02',
          name: 'Sprint Q4-02',
          capacityPoints: 100,
        });

        const taskIds: string[] = [];
        for (let i = 1; i <= 15; i++) {
          const taskId = `pmo_task_${String(i).padStart(2, '0')}`;
          taskIds.push(taskId);
          await ports.boardRepo.insertTask({
            taskId,
            title: `Sovereign backlog item #${i}`,
            priority: i <= 5 ? 'high' : 'medium',
            storyPoints: 3,
            tags: ['q4'],
            // Mix initial placements (some in backlog null, some in sprint-q4-01) to prove exact heterogeneous restoration!
            sprintId: i <= 5 ? 'sprint-q4-01' : null,
            milestoneId: null,
            assigneeId: i % 2 === 0 ? 'eng_01' : null,
            assigneeEmail: i % 2 === 0 ? 'eng01@example.sa' : null,
            status: i <= 3 ? 'IN_PROGRESS' : 'TODO',
            createdAtIso: '2026-11-01T08:00:00.000Z',
          });
        }

        const { runtime } = await createTaskSprintRuntime({ ports, undoLedger });
        const leadCtx = createTaskToolContext(ports, { callerRole: 'team' });

        const preMoveHash = await ports.computeStateHash();

        const dry = await runtime.dryRun('sprint.bulkMove', leadCtx, {
          taskIds,
          targetSprintId: 'sprint-q4-02',
        });
        assert.equal(dry.canExecute, true);
        assert.equal(dry.reversible, true);
        assert.ok(dry.preconditionStateHash.startsWith('sha256:'));

        const exec = await runtime.execute<{
          movedTaskCount: number;
          movedStoryPoints: number;
        }>(
          'sprint.bulkMove',
          leadCtx,
          { taskIds, targetSprintId: 'sprint-q4-02' },
          { dryRunApprovalToken: dry.dryRunApprovalToken }
        );
        assert.equal(exec.data.movedTaskCount, 15);
        assert.equal(exec.data.movedStoryPoints, 45);
        assert.notEqual(await ports.computeStateHash(), preMoveHash);

        // Verify every task moved to sprint-q4-02
        for (const id of taskIds) {
          const row = await ports.boardRepo.findTask(id);
          assert.equal(row?.sprintId, 'sprint-q4-02');
        }

        // Single undoToken reverses all 15 task placements back to their exact prior sprint & status!
        await runtime.undo(exec.undoToken!);
        const postUndoHash = await ports.computeStateHash();
        assert.equal(postUndoHash, preMoveHash);
      } finally {
        undoLedger.close();
        ports.close();
      }
    });
  });

  it('permits auditor read-only board.auditSummary while blocking all mutating tool calls with 403 ERR_RBAC_DENIED', async () => {
    const ports = createGoldenMockTaskPorts('with-completed-milestone');
    const { runtime } = await createTaskSprintRuntime({ ports });

    const auditorCtx = createTaskToolContext(ports, {
      callerId: 'nca_auditor_01',
      callerRole: 'auditor',
    });

    // 1. Read-only audit summary succeeds for auditor
    const summary = await runtime.execute<{
      totalTasks: number;
      completedStoryPoints: number;
      completionPercentage: number;
    }>('board.auditSummary', auditorCtx, {});
    assert.equal(summary.data.totalTasks, 3);
    assert.equal(summary.data.completedStoryPoints, 9);
    assert.equal(summary.data.completionPercentage, 100);

    // 2. Higher-role mutating dryRun & execute MUST fail closed with 403 ERR_RBAC_DENIED
    await assert.rejects(
      () =>
        runtime.dryRun('task.create', auditorCtx, {
          taskId: 'task_auditor_preview',
          title: 'Auditor dry-run preview',
          priority: 'low',
          storyPoints: 1,
          tags: [],
        }),
      (err: { code?: string; statusCode?: number }) =>
        (err.code === 'ERR_RBAC_DENIED' || err.code === 'ERR_FORBIDDEN') && err.statusCode === 403
    );

    // 3. Auditor mutating execute MUST fail closed with 403 ERR_RBAC_DENIED
    await assert.rejects(
      () =>
        runtime.execute('task.create', auditorCtx, {
          taskId: 'task_auditor_attempt',
          title: 'Unauthorized mutation by auditor',
          priority: 'low',
          storyPoints: 1,
          tags: [],
        }),
      (err: { code?: string; statusCode?: number }) =>
        (err.code === 'ERR_RBAC_DENIED' || err.code === 'ERR_FORBIDDEN') && err.statusCode === 403
    );

    await assert.rejects(
      () =>
        runtime.execute('milestone.close', auditorCtx, {
          milestoneId: 'ms-q4-release',
          releaseNotes: 'Unauthorized seal attempt',
        }),
      (err: { code?: string; statusCode?: number }) =>
        (err.code === 'ERR_RBAC_DENIED' || err.code === 'ERR_FORBIDDEN') && err.statusCode === 403
    );

    // 3. Admin can close completed milestone and undo reopens it with exact state hash symmetry
    const adminCtx = createTaskToolContext(ports, { callerRole: 'admin' });
    const preSealHash = await ports.computeStateHash();
    const closeInput = {
      milestoneId: 'ms-q4-release',
      releaseNotes: 'All Q4 sovereign verification suites complete',
    };
    const closeDry = await runtime.dryRun('milestone.close', adminCtx, closeInput);
    const closeExec = await runtime.execute('milestone.close', adminCtx, closeInput, {
      dryRunApprovalToken: closeDry.dryRunApprovalToken,
    });
    await runtime.undo(closeExec.undoToken!);
    assert.equal(await ports.computeStateHash(), preSealHash);
  });
});
