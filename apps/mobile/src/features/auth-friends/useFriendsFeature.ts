import { useCallback, useState } from 'react';
import type {
  FriendRequest,
  Friendship,
  PublicUserSummary,
} from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';

export interface FriendsFeatureState {
  friends: Friendship[];
  incomingRequests: FriendRequest[];
  outgoingRequests: FriendRequest[];
  searchResults: PublicUserSummary[];
  loading: boolean;
  searching: boolean;
  submittingId: string | null;
  error: string | null;
  feedbackMessage: string | null;
  refresh: () => Promise<void>;
  searchUsers: (query: string) => Promise<void>;
  sendRequest: (targetUserId: string, greeting?: string) => Promise<boolean>;
  respondRequest: (requestId: string, action: 'accept' | 'decline') => Promise<boolean>;
  inviteFriendToActiveActivity: (friendUserId: string) => Promise<boolean>;
}

export function useFriendsFeature(): FriendsFeatureState {
  const friendsOverview = useAppStore((s) => s.friends);
  const activeActivityId = useAppStore((s) => s.activeActivityId);

  const [searchResults, setSearchResults] = useState<PublicUserSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await appStore.refreshFriends();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '加载好友列表失败，请重试');
    } finally {
      setLoading(false);
    }
  }, []);

  const searchUsers = useCallback(async (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults([]);
      setError(null);
      return;
    }

    setSearching(true);
    setError(null);
    try {
      const { users } = await apiClient.searchUsers(trimmed);
      setSearchResults(users);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '搜索用户失败，请稍后重试');
    } finally {
      setSearching(false);
    }
  }, []);

  const sendRequest = useCallback(
    async (targetUserId: string, greeting?: string): Promise<boolean> => {
      setSubmittingId(targetUserId);
      setError(null);
      setFeedbackMessage(null);
      try {
        await apiClient.sendFriendRequest({ targetUserId, greeting });
        await appStore.refreshFriends();
        setFeedbackMessage('好友申请已发送');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '发送好友申请失败');
        return false;
      } finally {
        setSubmittingId(null);
      }
    },
    [],
  );

  const respondRequest = useCallback(
    async (requestId: string, action: 'accept' | 'decline'): Promise<boolean> => {
      setSubmittingId(requestId);
      setError(null);
      setFeedbackMessage(null);
      try {
        await apiClient.respondFriendRequest(requestId, action);
        await appStore.refreshFriends();
        setFeedbackMessage(action === 'accept' ? '已通过好友申请' : '已拒绝该申请');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '处理好友申请失败');
        return false;
      } finally {
        setSubmittingId(null);
      }
    },
    [],
  );

  const inviteFriendToActiveActivity = useCallback(
    async (friendUserId: string): Promise<boolean> => {
      if (!activeActivityId) {
        setError('请先选择或创建一个活动后再邀请好友');
        return false;
      }

      setSubmittingId(friendUserId);
      setError(null);
      setFeedbackMessage(null);
      try {
        await apiClient.inviteFriendToActivity(activeActivityId, friendUserId);
        await appStore.refreshActiveActivity();
        setFeedbackMessage('已邀请好友加入当前活动群组');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '邀请好友入群失败');
        return false;
      } finally {
        setSubmittingId(null);
      }
    },
    [activeActivityId],
  );

  return {
    friends: friendsOverview.friends,
    incomingRequests: friendsOverview.incomingRequests,
    outgoingRequests: friendsOverview.outgoingRequests,
    searchResults,
    loading,
    searching,
    submittingId,
    error,
    feedbackMessage,
    refresh,
    searchUsers,
    sendRequest,
    respondRequest,
    inviteFriendToActiveActivity,
  };
}
