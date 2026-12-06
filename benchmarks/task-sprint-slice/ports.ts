/**
 * Track 6B Slice 2 — Task & Sprint Management Typed Ports (In-Memory & SQLite WAL)
 *
 * Strict Port Injection: Zero global database or filesystem singletons inside tools.
 */

import { DatabaseSync } from 'node:sqlite';
import { canonicalizeJson, TaacError, TAAC_ERROR_CODES } from '../shared/deps.ts';
import { sha256Hex } from '../shared/metrics.ts';
import type {
  TaskCardRecord,
  SprintRecord,
  MilestoneRecord,
  PriorTaskPlacement,
} from './types.ts';

export interface TaskBoardPort {
  upsertSprint(sprint: SprintRecord): Promise<void>;
  findSprint(sprintId: string): Promise<SprintRecord | null>;
  upsertMilestone(milestone: MilestoneRecord): Promise<void>;
  findMilestone(milestoneId: string): Promise<MilestoneRecord | null>;
  insertTask(task: TaskCardRecord): Promise<void>;
  findTask(taskId: string): Promise<TaskCardRecord | null>;
  listTasks(): Promise<TaskCardRecord[]>;
  deleteTask(taskId: string): Promise<void>;
  assignTask(
    taskId: string,
    assigneeId: string | null,
    assigneeEmail: string | null
  ): Promise<TaskCardRecord>;
  getAssigneeLoadPoints(assigneeId: string): Promise<number>;
  getSprintLoadPoints(sprintId: string): Promise<number>;
  bulkMoveTasksToSprint(
    taskIds: readonly string[],
    targetSprintId: string
  ): Promise<{ movedTasks: TaskCardRecord[]; priorPlacements: PriorTaskPlacement[] }>;
  restoreBulkMove(priorPlacements: readonly PriorTaskPlacement[]): Promise<void>;
  sealMilestone(
    milestoneId: string,
    sealedAtIso: string,
    attestationDigest: string
  ): Promise<MilestoneRecord>;
  reopenMilestone(milestoneId: string): Promise<void>;
}

export interface TaskSprintPorts {
  readonly boardRepo: TaskBoardPort;
  computeStateHash(input?: unknown): Promise<string>;
}

export class InMemoryTaskSprintPorts implements TaskSprintPorts {
  private readonly sprints = new Map<string, SprintRecord>();
  private readonly milestones = new Map<string, MilestoneRecord>();
  private readonly tasks = new Map<string, TaskCardRecord>();

  public readonly boardRepo: TaskBoardPort = {
    upsertSprint: async (sprint) => {
      this.sprints.set(sprint.sprintId, { ...sprint });
    },

    findSprint: async (sprintId) => {
      const s = this.sprints.get(sprintId);
      return s ? { ...s } : null;
    },

    upsertMilestone: async (milestone) => {
      this.milestones.set(milestone.milestoneId, { ...milestone });
    },

    findMilestone: async (milestoneId) => {
      const m = this.milestones.get(milestoneId);
      return m ? { ...m } : null;
    },

    insertTask: async (task) => {
      if (this.tasks.has(task.taskId)) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Task '${task.taskId}' already exists`,
          409
        );
      }
      this.tasks.set(task.taskId, { ...task, tags: [...task.tags] });
    },

    findTask: async (taskId) => {
      const t = this.tasks.get(taskId);
      return t ? { ...t, tags: [...t.tags] } : null;
    },

    listTasks: async () => {
      return Array.from(this.tasks.values())
        .map((t) => ({ ...t, tags: [...t.tags] }))
        .sort((a, b) => a.taskId.localeCompare(b.taskId));
    },

    deleteTask: async (taskId) => {
      this.tasks.delete(taskId);
    },

    assignTask: async (taskId, assigneeId, assigneeEmail) => {
      const t = this.tasks.get(taskId);
      if (!t) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Task '${taskId}' not found`, 404);
      }
      t.assigneeId = assigneeId;
      t.assigneeEmail = assigneeEmail;
      return { ...t, tags: [...t.tags] };
    },

    getAssigneeLoadPoints: async (assigneeId) => {
      let points = 0;
      for (const t of this.tasks.values()) {
        if (t.assigneeId === assigneeId && t.status !== 'DONE') {
          points += t.storyPoints;
        }
      }
      return points;
    },

    getSprintLoadPoints: async (sprintId) => {
      let points = 0;
      for (const t of this.tasks.values()) {
        if (t.sprintId === sprintId) {
          points += t.storyPoints;
        }
      }
      return points;
    },

    bulkMoveTasksToSprint: async (taskIds, targetSprintId) => {
      if (!this.sprints.has(targetSprintId)) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `Sprint '${targetSprintId}' not found`,
          404
        );
      }
      // Validate all tasks before mutating any state (atomic batch check)
      const targets: TaskCardRecord[] = [];
      for (const id of taskIds) {
        const t = this.tasks.get(id);
        if (!t) {
          throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Task '${id}' not found`, 404);
        }
        targets.push(t);
      }

      const priorPlacements: PriorTaskPlacement[] = [];
      const movedTasks: TaskCardRecord[] = [];
      for (const t of targets) {
        priorPlacements.push({
          taskId: t.taskId,
          previousSprintId: t.sprintId,
          previousStatus: t.status,
        });
        t.sprintId = targetSprintId;
        if (t.status === 'TODO') {
          t.status = 'IN_PROGRESS';
        }
        movedTasks.push({ ...t, tags: [...t.tags] });
      }
      return { movedTasks, priorPlacements };
    },

    restoreBulkMove: async (priorPlacements) => {
      // Validate all target tasks exist first
      for (const p of priorPlacements) {
        if (!this.tasks.has(p.taskId)) {
          throw new TaacError(
            TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED,
            `Task '${p.taskId}' missing during batch compensation`,
            500
          );
        }
      }
      for (const p of priorPlacements) {
        const t = this.tasks.get(p.taskId)!;
        t.sprintId = p.previousSprintId;
        t.status = p.previousStatus;
      }
    },

    sealMilestone: async (milestoneId, sealedAtIso, attestationDigest) => {
      const m = this.milestones.get(milestoneId);
      if (!m) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `Milestone '${milestoneId}' not found`,
          404
        );
      }
      if (m.status === 'SEALED') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Milestone '${milestoneId}' is already sealed`,
          409
        );
      }
      m.status = 'SEALED';
      m.sealedAtIso = sealedAtIso;
      m.attestationDigest = attestationDigest;
      return { ...m };
    },

    reopenMilestone: async (milestoneId) => {
      const m = this.milestones.get(milestoneId);
      if (!m) return;
      m.status = 'OPEN';
      m.sealedAtIso = null;
      m.attestationDigest = null;
    },
  };

  async computeStateHash(_input?: unknown): Promise<string> {
    const snapshot = {
      sprints: Array.from(this.sprints.values()).sort((a, b) => a.sprintId.localeCompare(b.sprintId)),
      milestones: Array.from(this.milestones.values()).sort((a, b) =>
        a.milestoneId.localeCompare(b.milestoneId)
      ),
      tasks: Array.from(this.tasks.values())
        .map((t) => ({ ...t, tags: [...t.tags] }))
        .sort((a, b) => a.taskId.localeCompare(b.taskId)),
    };
    return `sha256:${sha256Hex(canonicalizeJson(snapshot))}`;
  }
}

export class SqliteTaskSprintPorts implements TaskSprintPorts {
  public readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath = ':memory:') {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sprints (
        sprint_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        capacity_points INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS milestones (
        milestone_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        sealed_at_iso TEXT,
        attestation_digest TEXT
      );

      CREATE TABLE IF NOT EXISTS tasks (
        task_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        priority TEXT NOT NULL,
        story_points INTEGER NOT NULL,
        tags_json TEXT NOT NULL,
        sprint_id TEXT,
        milestone_id TEXT,
        assignee_id TEXT,
        assignee_email TEXT,
        status TEXT NOT NULL,
        created_at_iso TEXT NOT NULL
      );
    `);
  }

  public readonly boardRepo: TaskBoardPort = {
    upsertSprint: async (sprint) => {
      this.db
        .prepare(
          `INSERT INTO sprints (sprint_id, name, capacity_points) VALUES (?, ?, ?)
           ON CONFLICT(sprint_id) DO UPDATE SET name = excluded.name, capacity_points = excluded.capacity_points`
        )
        .run(sprint.sprintId, sprint.name, sprint.capacityPoints);
    },

    findSprint: async (sprintId) => {
      const r = this.db
        .prepare('SELECT * FROM sprints WHERE sprint_id = ?')
        .get(sprintId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        sprintId: String(r.sprint_id),
        name: String(r.name),
        capacityPoints: Number(r.capacity_points),
      };
    },

    upsertMilestone: async (milestone) => {
      this.db
        .prepare(
          `INSERT INTO milestones (milestone_id, title, status, sealed_at_iso, attestation_digest)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(milestone_id) DO UPDATE SET
             title = excluded.title,
             status = excluded.status,
             sealed_at_iso = excluded.sealed_at_iso,
             attestation_digest = excluded.attestation_digest`
        )
        .run(
          milestone.milestoneId,
          milestone.title,
          milestone.status,
          milestone.sealedAtIso,
          milestone.attestationDigest
        );
    },

    findMilestone: async (milestoneId) => {
      const r = this.db
        .prepare('SELECT * FROM milestones WHERE milestone_id = ?')
        .get(milestoneId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        milestoneId: String(r.milestone_id),
        title: String(r.title),
        status: r.status as MilestoneRecord['status'],
        sealedAtIso: r.sealed_at_iso != null ? String(r.sealed_at_iso) : null,
        attestationDigest: r.attestation_digest != null ? String(r.attestation_digest) : null,
      };
    },

    insertTask: async (task) => {
      const existing = this.db
        .prepare('SELECT task_id FROM tasks WHERE task_id = ?')
        .get(task.taskId);
      if (existing) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Task '${task.taskId}' already exists`,
          409
        );
      }
      this.db
        .prepare(
          `INSERT INTO tasks (
             task_id, title, priority, story_points, tags_json, sprint_id, milestone_id,
             assignee_id, assignee_email, status, created_at_iso
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          task.taskId,
          task.title,
          task.priority,
          task.storyPoints,
          JSON.stringify(task.tags),
          task.sprintId,
          task.milestoneId,
          task.assigneeId,
          task.assigneeEmail,
          task.status,
          task.createdAtIso
        );
    },

    findTask: async (taskId) => {
      const r = this.db
        .prepare('SELECT * FROM tasks WHERE task_id = ?')
        .get(taskId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return mapTaskRow(r);
    },

    listTasks: async () => {
      const rows = this.db
        .prepare('SELECT * FROM tasks ORDER BY task_id ASC')
        .all() as Array<Record<string, unknown>>;
      return rows.map(mapTaskRow);
    },

    deleteTask: async (taskId) => {
      this.db.prepare('DELETE FROM tasks WHERE task_id = ?').run(taskId);
    },

    assignTask: async (taskId, assigneeId, assigneeEmail) => {
      const existing = await this.boardRepo.findTask(taskId);
      if (!existing) {
        throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Task '${taskId}' not found`, 404);
      }
      this.db
        .prepare('UPDATE tasks SET assignee_id = ?, assignee_email = ? WHERE task_id = ?')
        .run(assigneeId, assigneeEmail, taskId);
      return (await this.boardRepo.findTask(taskId))!;
    },

    getAssigneeLoadPoints: async (assigneeId) => {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(story_points), 0) as total
           FROM tasks WHERE assignee_id = ? AND status != 'DONE'`
        )
        .get(assigneeId) as { total: number };
      return Number(row.total);
    },

    getSprintLoadPoints: async (sprintId) => {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(story_points), 0) as total
           FROM tasks WHERE sprint_id = ?`
        )
        .get(sprintId) as { total: number };
      return Number(row.total);
    },

    bulkMoveTasksToSprint: async (taskIds, targetSprintId) => {
      const sprint = await this.boardRepo.findSprint(targetSprintId);
      if (!sprint) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `Sprint '${targetSprintId}' not found`,
          404
        );
      }

      const priorPlacements: PriorTaskPlacement[] = [];
      const movedTasks: TaskCardRecord[] = [];

      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const getStmt = this.db.prepare('SELECT * FROM tasks WHERE task_id = ?');
        const updStmt = this.db.prepare(
          `UPDATE tasks SET sprint_id = ?, status = ? WHERE task_id = ?`
        );

        for (const id of taskIds) {
          const row = getStmt.get(id) as Record<string, unknown> | undefined;
          if (!row) {
            throw new TaacError(TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND, `Task '${id}' not found`, 404);
          }
          const task = mapTaskRow(row);
          priorPlacements.push({
            taskId: task.taskId,
            previousSprintId: task.sprintId,
            previousStatus: task.status,
          });
          const nextStatus = task.status === 'TODO' ? 'IN_PROGRESS' : task.status;
          updStmt.run(targetSprintId, nextStatus, task.taskId);
          movedTasks.push({
            ...task,
            sprintId: targetSprintId,
            status: nextStatus,
          });
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }

      return { movedTasks, priorPlacements };
    },

    restoreBulkMove: async (priorPlacements) => {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const updStmt = this.db.prepare(
          `UPDATE tasks SET sprint_id = ?, status = ? WHERE task_id = ?`
        );
        for (const p of priorPlacements) {
          const res = updStmt.run(p.previousSprintId, p.previousStatus, p.taskId);
          if (Number(res.changes) !== 1) {
            throw new TaacError(
              TAAC_ERROR_CODES.ERR_COMPENSATION_FAILED,
              `Failed restoring task '${p.taskId}' during batch undo`,
              500
            );
          }
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    },

    sealMilestone: async (milestoneId, sealedAtIso, attestationDigest) => {
      const m = await this.boardRepo.findMilestone(milestoneId);
      if (!m) {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_TOOL_NOT_FOUND,
          `Milestone '${milestoneId}' not found`,
          404
        );
      }
      if (m.status === 'SEALED') {
        throw new TaacError(
          TAAC_ERROR_CODES.ERR_IDEMPOTENCY_CONFLICT,
          `Milestone '${milestoneId}' is already sealed`,
          409
        );
      }
      this.db
        .prepare(
          `UPDATE milestones SET status = 'SEALED', sealed_at_iso = ?, attestation_digest = ?
           WHERE milestone_id = ?`
        )
        .run(sealedAtIso, attestationDigest, milestoneId);
      return (await this.boardRepo.findMilestone(milestoneId))!;
    },

    reopenMilestone: async (milestoneId) => {
      this.db
        .prepare(
          `UPDATE milestones SET status = 'OPEN', sealed_at_iso = NULL, attestation_digest = NULL
           WHERE milestone_id = ?`
        )
        .run(milestoneId);
    },
  };

  async computeStateHash(_input?: unknown): Promise<string> {
    const sprints = this.db.prepare('SELECT * FROM sprints ORDER BY sprint_id ASC').all();
    const milestones = this.db.prepare('SELECT * FROM milestones ORDER BY milestone_id ASC').all();
    const tasks = this.db.prepare('SELECT * FROM tasks ORDER BY task_id ASC').all();
    return `sha256:${sha256Hex(canonicalizeJson({ sprints, milestones, tasks }))}`;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

function mapTaskRow(r: Record<string, unknown>): TaskCardRecord {
  return {
    taskId: String(r.task_id),
    title: String(r.title),
    priority: r.priority as TaskCardRecord['priority'],
    storyPoints: Number(r.story_points),
    tags: JSON.parse(String(r.tags_json)) as string[],
    sprintId: r.sprint_id != null ? String(r.sprint_id) : null,
    milestoneId: r.milestone_id != null ? String(r.milestone_id) : null,
    assigneeId: r.assignee_id != null ? String(r.assignee_id) : null,
    assigneeEmail: r.assignee_email != null ? String(r.assignee_email) : null,
    status: r.status as TaskCardRecord['status'],
    createdAtIso: String(r.created_at_iso),
  };
}

/**
 * Factory creating seeded ports for boot-time goldenTests verification.
 */
export function createGoldenMockTaskPorts(
  mode: 'empty' | 'with-backlog-15' | 'with-completed-milestone'
): InMemoryTaskSprintPorts {
  const ports = new InMemoryTaskSprintPorts();
  if (mode === 'empty') {
    return ports;
  }

  void ports.boardRepo.upsertSprint({
    sprintId: 'sprint-14',
    name: 'Sprint 14 — Sovereign Platform Delivery',
    capacityPoints: 120,
  });

  void ports.boardRepo.upsertMilestone({
    milestoneId: 'ms-q4-release',
    title: 'Q4 Production Release',
    status: 'OPEN',
    sealedAtIso: null,
    attestationDigest: null,
  });

  const taskCount = mode === 'with-backlog-15' ? 15 : 3;
  for (let i = 1; i <= taskCount; i++) {
    const id = `task_${String(i).padStart(2, '0')}`;
    void ports.boardRepo.insertTask({
      taskId: id,
      title: `Deliverable work item #${i}`,
      priority: i <= 3 ? 'high' : 'medium',
      storyPoints: 3,
      tags: ['platform', 'sprint-candidate'],
      sprintId: mode === 'with-completed-milestone' ? 'sprint-14' : null,
      milestoneId: 'ms-q4-release',
      assigneeId: mode === 'with-completed-milestone' ? 'eng_sample' : null,
      assigneeEmail: mode === 'with-completed-milestone' ? 'sample@example.sa' : null,
      status: mode === 'with-completed-milestone' ? 'DONE' : 'TODO',
      createdAtIso: '2026-11-01T08:00:00.000Z',
    });
  }

  return ports;
}
