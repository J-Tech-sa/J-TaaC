/**
 * Track 6B Slice 2 — Task & Sprint Management Domain Types
 *
 * Domain-neutral PMO & engineering delivery slice outside packages/core (COV-02 & COV-03).
 */

export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';
export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE';
export type MilestoneStatus = 'OPEN' | 'SEALED';

export interface TaskCardRecord {
  readonly taskId: string;
  readonly title: string;
  readonly priority: TaskPriority;
  readonly storyPoints: number;
  readonly tags: readonly string[];
  sprintId: string | null;
  milestoneId: string | null;
  assigneeId: string | null;
  assigneeEmail: string | null;
  status: TaskStatus;
  readonly createdAtIso: string;
}

export interface SprintRecord {
  readonly sprintId: string;
  readonly name: string;
  readonly capacityPoints: number;
}

export interface MilestoneRecord {
  readonly milestoneId: string;
  readonly title: string;
  status: MilestoneStatus;
  sealedAtIso: string | null;
  attestationDigest: string | null;
}

export interface PriorTaskPlacement {
  readonly taskId: string;
  readonly previousSprintId: string | null;
  readonly previousStatus: TaskStatus;
}
