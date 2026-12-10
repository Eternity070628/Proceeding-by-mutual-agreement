/**
 * Guided personal intake, AI studio chat, and multi-member group intake contracts.
 */

import type { DataProvenance } from './common';
import type {
  ActivityCategory,
  ConstraintSet,
  OrchestratorTraceStep,
  PlanSnapshot,
} from './itinerary';

export type IntakeDimension = 'time' | 'activity' | 'food' | 'budget' | 'pace' | 'other';

export interface IntakeQuestion {
  key: string;
  dimension: IntakeDimension;
  prompt: string;
  options: string[];
  multiSelect: boolean;
  allowCustomText: boolean;
  stepIndex: number;
  totalSteps: number;
}

export interface IntakeAnswerRecord {
  questionKey: string;
  dimension: IntakeDimension;
  selectedOptions: string[];
  customText: string;
  locked: boolean;
  answeredAt: string;
}

export interface IntakeState {
  sessionId: string;
  goalText: string;
  category: ActivityCategory;
  questions: IntakeQuestion[];
  answers: IntakeAnswerRecord[];
  currentStepIndex: number;
  completed: boolean;
  constraintSet?: ConstraintSet;
}

export interface GroupIntakeMemberAnswer {
  userId: string;
  displayName: string;
  avatarColor: string;
  questionKey: string;
  dimension: IntakeDimension;
  selectedOptions: string[];
  customText: string;
  locked: boolean;
  answeredAt: string;
}

export interface GroupIntakeQuestionState {
  question: IntakeQuestion;
  memberAnswers: GroupIntakeMemberAnswer[];
  answeredUserIds: string[];
  pendingUserIds: string[];
}

export interface GroupIntakeState {
  id: string;
  activityId: string;
  status: 'idle' | 'active' | 'completed';
  questions: GroupIntakeQuestionState[];
  completedMemberIds: string[];
  requiredMemberIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AiMessage {
  id: string;
  activityId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  trace?: OrchestratorTraceStep[];
  provenance?: DataProvenance;
  proposedSnapshot?: PlanSnapshot;
  createdAt: string;
}
