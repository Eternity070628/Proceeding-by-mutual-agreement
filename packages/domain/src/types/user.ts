export interface PrivacySettings {
  shareScheduleWithGroup: boolean;
  enableAiPreferenceLearning: boolean;
  enableLocalNotifications: boolean;
  enableSystemCalendarSync: boolean;
}

export interface ScheduleBusySlot {
  id: string;
  title: string;
  dateLabel: string;
  startTime: string;
  endTime: string;
  source: 'manual' | 'system_calendar';
}

export interface UserPreferenceTag {
  id: string;
  label: string;
  category: 'food' | 'pace' | 'activity' | 'budget' | 'general';
  source: 'manual' | 'recap_extracted' | 'intake';
  createdAt: string;
}

export interface ActivityRecap {
  id: string;
  activityTitle: string;
  dateLabel: string;
  rating: number;
  budgetPerPerson: number;
  takeaway: string;
  extractedPreference?: string;
  createdAt: string;
}

export interface PublicUserSummary {
  id: string;
  nickname: string;
  avatarColor: string;
  bio: string;
}

export interface UserProfile extends PublicUserSummary {
  phone: string | null;
  email: string | null;
  privacySettings: PrivacySettings;
  /** Advances on each accepted privacy write, including a repeated choice. */
  privacyRevision: number;
  /** Account revision at which each setting was last written, including repeated choices. */
  privacyRevisions: Record<keyof PrivacySettings, number>;
  schedule: ScheduleBusySlot[];
  preferences: UserPreferenceTag[];
  recaps: ActivityRecap[];
  createdAt: string;
}

export type FriendRequestStatus = 'pending' | 'accepted' | 'declined';

export interface FriendRequest {
  id: string;
  fromUserId: string;
  toUserId: string;
  fromUser: PublicUserSummary;
  toUser: PublicUserSummary;
  greeting: string;
  status: FriendRequestStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Friendship {
  id: string;
  friend: PublicUserSummary;
  createdAt: string;
}

export interface FriendsOverview {
  friends: Friendship[];
  incomingRequests: FriendRequest[];
  outgoingRequests: FriendRequest[];
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  shareScheduleWithGroup: true,
  enableAiPreferenceLearning: true,
  enableLocalNotifications: true,
  enableSystemCalendarSync: false,
};
