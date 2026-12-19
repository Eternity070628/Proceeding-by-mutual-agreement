import { z } from 'zod';

export const provenanceSchema = z.object({
  source: z.enum([
    'deepseek',
    'qwen',
    'doubao',
    'tavily',
    'open-meteo',
    'amap',
    'rule-engine',
    'user',
  ]),
  updatedAt: z.string(),
  note: z.string().optional(),
});

export const privacySettingsSchema = z.object({
  shareScheduleWithGroup: z.boolean(),
  enableAiPreferenceLearning: z.boolean(),
  enableLocalNotifications: z.boolean(),
  enableSystemCalendarSync: z.boolean(),
});

export const scheduleBusySlotSchema = z.object({
  id: z.string(),
  title: z.string(),
  dateLabel: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  source: z.enum(['manual', 'system_calendar']),
});

export const userPreferenceTagSchema = z.object({
  id: z.string(),
  label: z.string(),
  category: z.enum(['food', 'pace', 'activity', 'budget', 'general']),
  source: z.enum(['manual', 'recap_extracted', 'intake']),
  createdAt: z.string(),
});

export const activityRecapSchema = z.object({
  id: z.string(),
  activityTitle: z.string(),
  dateLabel: z.string(),
  rating: z.number().min(1).max(5),
  budgetPerPerson: z.number().min(0),
  takeaway: z.string(),
  extractedPreference: z.string().optional(),
  createdAt: z.string(),
});

export const budgetLineItemSchema = z.object({
  category: z.enum(['food', 'ticket', 'transport']),
  label: z.string().min(1),
  amount: z.number().min(0),
  note: z.string().optional(),
});

export const transitSegmentSchema = z.object({
  time: z.string(),
  mode: z.enum(['subway', 'bus', 'walk', 'bike', 'taxi']),
  title: z.string(),
  directionHint: z.string(),
  description: z.string(),
  costPerPerson: z.number().min(0),
  badges: z.array(z.string()),
});

export const itineraryStopSchema = z.object({
  id: z.string().min(1),
  startTime: z.string(),
  tag: z.string(),
  title: z.string().min(1),
  description: z.string(),
  durationLabel: z.string(),
  costPerPerson: z.number().min(0),
  highlightTag: z.string().optional(),
  location: z.object({
    name: z.string(),
    address: z.string(),
    lat: z.number(),
    lng: z.number(),
  }),
  transitBefore: transitSegmentSchema.optional(),
});

export const planSnapshotSchema = z.object({
  title: z.string(),
  dateLabel: z.string(),
  memberCount: z.number().int().min(1),
  budgetCap: z.number().min(0),
  totalDistanceKm: z.number().min(0),
  intensityLabel: z.string(),
  weatherSummary: z.string(),
  stops: z.array(itineraryStopSchema),
  budgetLines: z.array(budgetLineItemSchema),
  customNotes: z.array(z.string()),
});

export const planSnapshotPatchSchema = planSnapshotSchema.partial();

export const diffLineSchema = z.object({
  kind: z.enum(['add', 'del', 'same']),
  text: z.string(),
});

export const intakeQuestionSchema = z.object({
  key: z.string().min(1),
  dimension: z.enum(['time', 'activity', 'food', 'budget', 'pace', 'other']),
  prompt: z.string().min(1),
  options: z.array(z.string().min(1)).min(1),
  multiSelect: z.boolean().default(true),
  allowCustomText: z.boolean().default(true),
  stepIndex: z.number().int().min(0),
  totalSteps: z.number().int().min(1),
});

export const memberPositionSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  answers: z.array(z.string()),
});

export const voteOptionDefSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
});

export const stringArraySchema = z.array(z.string());

export const activityCategorySchema = z.enum([
  'outing',
  'dining',
  'team_building',
  'short_trip',
  'study',
]);

export const planBranchNameSchema = z.enum(['main', 'plan-b']);
