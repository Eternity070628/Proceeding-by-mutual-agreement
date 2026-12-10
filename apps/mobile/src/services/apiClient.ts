import type {
  Activity,
  ActivityCategory,
  ActivityListItem,
  ActivityMember,
  ActivityOverview,
  AiMessage,
  ApiResponse,
  BudgetSummary,
  ConflictItem,
  ConsensusOverview,
  DataProvenance,
  ErrorCode,
  FriendRequest,
  Friendship,
  FriendsOverview,
  GroupIntakeState,
  GroupMessage,
  GroupOverview,
  HealthStatus,
  IntakeQuestion,
  IntakeState,
  OrchestratorTraceStep,
  PendingProposal,
  PlanBranchName,
  PlanCommit,
  PlanSnapshot,
  PlanSnapshotPatch,
  PrivacyExportArchive,
  PrivacySettings,
  PublicUserSummary,
  ScheduleBusySlot,
  TodoItem,
  TodoSummary,
  UserPreferenceTag,
  UserProfile,
  VersionsOverview,
  VoteGroup,
  WeatherForecast,
} from '@agree-then-go/domain';
import { getApiBaseUrl } from './config';

export class ApiClientError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly field?: string;
  public readonly retryable: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    status: number,
    options: { field?: string; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.field = options.field;
    this.retryable = options.retryable ?? false;
  }
}

export interface ApiCallResult<T> {
  data: T;
  provenance?: DataProvenance;
}

const DEFAULT_TIMEOUT_MS = 18_000;

export class ApiClient {
  private token: string | null = null;

  public setToken(token: string | null): void {
    this.token = token;
  }

  public getToken(): string | null {
    return this.token;
  }

  public async requestWithMeta<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<ApiCallResult<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    }
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    try {
      const response = await fetch(`${getApiBaseUrl()}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const parsed = (await response.json().catch(() => null)) as ApiResponse<T> | null;
      if (!parsed) {
        throw new ApiClientError(
          'VALIDATION_ERROR',
          '服务返回格式异常，请稍后重试',
          response.status,
          { retryable: response.status >= 500 },
        );
      }

      if (!parsed.ok) {
        throw new ApiClientError(parsed.error.code, parsed.error.message, response.status, {
          field: parsed.error.field,
          retryable: parsed.error.retryable,
        });
      }

      return { data: parsed.data, provenance: parsed.provenance };
    } catch (error) {
      if (error instanceof ApiClientError) {
        throw error;
      }
      const isAbort = error instanceof Error && error.name === 'AbortError';
      throw new ApiClientError(
        'VALIDATION_ERROR',
        isAbort ? '请求超时，请检查网络连接后重试' : '网络连接失败，请确认服务端已启动且网络畅通',
        0,
        { retryable: true },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const result = await this.requestWithMeta<T>(method, path, body);
    return result.data;
  }

  // --- Health & Auth ---
  public getHealth(): Promise<HealthStatus> {
    return this.request<HealthStatus>('GET', '/health');
  }

  public register(input: {
    account: string;
    password: string;
    nickname: string;
  }): Promise<{ token: string; user: UserProfile }> {
    return this.request('POST', '/auth/register', input);
  }

  public login(input: {
    account: string;
    password: string;
  }): Promise<{ token: string; user: UserProfile }> {
    return this.request('POST', '/auth/login', input);
  }

  public getMe(): Promise<{ user: UserProfile }> {
    return this.request('GET', '/auth/me');
  }

  public updateMe(input: {
    nickname?: string;
    bio?: string;
    schedule?: ScheduleBusySlot[];
    preferences?: UserPreferenceTag[];
    privacySettings?: Partial<PrivacySettings>;
  }): Promise<{ user: UserProfile }> {
    return this.request('PATCH', '/auth/me', input);
  }

  public createRecap(input: {
    activityTitle: string;
    dateLabel: string;
    rating: number;
    budgetPerPerson: number;
    takeaway: string;
    extractPreference?: boolean;
  }): Promise<{ user: UserProfile }> {
    return this.request('POST', '/auth/me/recaps', input);
  }

  // --- Friends & Invites ---
  public getFriends(): Promise<FriendsOverview> {
    return this.request('GET', '/friends');
  }

  public searchUsers(q: string): Promise<{ users: PublicUserSummary[] }> {
    return this.request('GET', `/friends/search?q=${encodeURIComponent(q)}`);
  }

  public sendFriendRequest(input: {
    targetUserId: string;
    greeting?: string;
  }): Promise<{ request: FriendRequest }> {
    return this.request('POST', '/friends/requests', input);
  }

  public respondFriendRequest(
    requestId: string,
    action: 'accept' | 'decline',
  ): Promise<{ request: FriendRequest; friendship?: Friendship }> {
    return this.request('POST', `/friends/requests/${encodeURIComponent(requestId)}/respond`, {
      action,
    });
  }

  public inviteFriendToActivity(
    activityId: string,
    friendUserId: string,
  ): Promise<{ member: ActivityMember }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/invite-friend`, {
      friendUserId,
    });
  }

  public joinActivityByCode(
    inviteCode: string,
  ): Promise<{ activity: Activity; member: ActivityMember }> {
    return this.request('POST', '/activities/join', { inviteCode });
  }

  // --- Activities ---
  public listActivities(): Promise<{ activities: ActivityListItem[] }> {
    return this.request('GET', '/activities');
  }

  public createActivity(input: {
    title: string;
    category: ActivityCategory;
    dateLabel: string;
    city: string;
    budgetCap: number;
    goalText?: string;
  }): Promise<{ activity: Activity; initialCommit: PlanCommit }> {
    return this.request('POST', '/activities', input);
  }

  public getActivityOverview(activityId: string): Promise<ActivityOverview> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/overview`);
  }

  public deleteActivity(activityId: string): Promise<{ deletedId: string }> {
    return this.request('DELETE', `/activities/${encodeURIComponent(activityId)}`);
  }

  // --- Group Chat & Collaborative Intake ---
  public getGroup(activityId: string): Promise<GroupOverview> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/group`);
  }

  public sendGroupMessage(
    activityId: string,
    content: string,
  ): Promise<{ message: GroupMessage }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/group/messages`, {
      content,
    });
  }

  public startGroupIntake(
    activityId: string,
    questions?: IntakeQuestion[],
  ): Promise<{ groupIntake: GroupIntakeState }> {
    return this.request(
      'POST',
      `/activities/${encodeURIComponent(activityId)}/group/intake/start`,
      questions ? { questions } : {},
    );
  }

  public answerGroupIntake(
    activityId: string,
    input: { questionKey: string; selectedOptions: string[]; customText?: string },
  ): Promise<{ groupIntake: GroupIntakeState; conflicts?: ConflictItem[] }> {
    return this.request(
      'POST',
      `/activities/${encodeURIComponent(activityId)}/group/intake/answer`,
      input,
    );
  }

  // --- Consensus, Atomic Voting & Contingency ---
  public getConsensus(activityId: string): Promise<ConsensusOverview> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/consensus`);
  }

  public castVote(
    activityId: string,
    voteGroupId: string,
    optionId: string,
  ): Promise<{ voteGroup: VoteGroup }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/consensus/vote`, {
      voteGroupId,
      optionId,
    });
  }

  public createProposal(
    activityId: string,
    input: { title: string; summary: string; snapshotPatch: PlanSnapshotPatch },
  ): Promise<{ proposal: PendingProposal }> {
    return this.request(
      'POST',
      `/activities/${encodeURIComponent(activityId)}/consensus/proposals`,
      input,
    );
  }

  public respondProposal(
    activityId: string,
    proposalId: string,
    decision: 'approve' | 'reject',
  ): Promise<{
    proposal: PendingProposal;
    mergedCommit?: PlanCommit;
    budgetSummary?: BudgetSummary;
  }> {
    return this.request(
      'POST',
      `/activities/${encodeURIComponent(activityId)}/consensus/proposals/${encodeURIComponent(proposalId)}/respond`,
      { decision },
    );
  }

  public toggleContingency(
    activityId: string,
    enable: boolean,
  ): Promise<{
    activeBranch: PlanBranchName;
    activeCommit: PlanCommit;
    budgetSummary: BudgetSummary;
  }> {
    return this.request(
      'POST',
      `/activities/${encodeURIComponent(activityId)}/consensus/contingency`,
      { enable },
    );
  }

  // --- Todos & Privacy ---
  public getTodos(activityId: string): Promise<{ todos: TodoItem[]; summary: TodoSummary }> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/todos`);
  }

  public createTodo(
    activityId: string,
    input: {
      title: string;
      detail?: string;
      dueLabel: string;
      dueAtIso?: string | null;
      remindOffset?: string;
      assigneeName: string;
    },
  ): Promise<{ todo: TodoItem; summary: TodoSummary }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/todos`, input);
  }

  public updateTodo(
    activityId: string,
    todoId: string,
    input: {
      done?: boolean;
      snooze?: boolean;
      title?: string;
      detail?: string;
      dueLabel?: string;
      dueAtIso?: string | null;
      remindOffset?: string;
      assigneeName?: string;
    },
  ): Promise<{ todo: TodoItem; summary: TodoSummary }> {
    return this.request(
      'PATCH',
      `/activities/${encodeURIComponent(activityId)}/todos/${encodeURIComponent(todoId)}`,
      input,
    );
  }

  public deleteTodo(
    activityId: string,
    todoId: string,
  ): Promise<{ deletedId: string; summary: TodoSummary }> {
    return this.request(
      'DELETE',
      `/activities/${encodeURIComponent(activityId)}/todos/${encodeURIComponent(todoId)}`,
    );
  }

  public exportPrivacyArchive(): Promise<PrivacyExportArchive> {
    return this.request('GET', '/privacy/export');
  }

  // --- Sibling Lane Typed Endpoints (Lane B AI & Lane C Weather/Versions) ---
  public getAiSession(
    activityId: string,
  ): Promise<{ messages: AiMessage[]; intakeState: IntakeState | null }> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/ai/session`);
  }

  public startAiIntake(
    activityId: string,
    input: { goalText: string; category?: ActivityCategory },
  ): Promise<{ intakeState: IntakeState; currentQuestion: IntakeQuestion }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/ai/intake/start`, input);
  }

  public answerAiIntake(
    activityId: string,
    input: { questionKey: string; selectedOptions: string[]; customText?: string },
  ): Promise<{ intakeState: IntakeState; nextQuestion?: IntakeQuestion; completed: boolean }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/ai/intake/answer`, input);
  }

  public completeAiIntake(
    activityId: string,
    input: { commitToBranch?: PlanBranchName } = {},
  ): Promise<{
    summaryMessage: AiMessage;
    replyMessage: AiMessage;
    snapshot: PlanSnapshot;
    budgetSummary: BudgetSummary;
    trace: OrchestratorTraceStep[];
    commit?: PlanCommit;
  }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/ai/intake/complete`, input);
  }

  public getWeather(activityId: string): Promise<{ weather: WeatherForecast }> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/weather`);
  }

  public getVersions(activityId: string): Promise<VersionsOverview> {
    return this.request('GET', `/activities/${encodeURIComponent(activityId)}/versions`);
  }

  public rollbackVersion(
    activityId: string,
    targetCommitId: string,
  ): Promise<{ activeCommit: PlanCommit; budgetSummary: BudgetSummary; isRolledBack: boolean }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/versions/rollback`, {
      targetCommitId,
    });
  }

  public restoreLatestVersion(
    activityId: string,
  ): Promise<{ activeCommit: PlanCommit; budgetSummary: BudgetSummary; isRolledBack: false }> {
    return this.request('POST', `/activities/${encodeURIComponent(activityId)}/versions/restore`, {});
  }

  public switchVersionBranch(
    activityId: string,
    branchName: PlanBranchName,
  ): Promise<{
    activeBranch: PlanBranchName;
    activeCommit: PlanCommit;
    budgetSummary: BudgetSummary;
  }> {
    return this.request(
      'POST',
      `/activities/${encodeURIComponent(activityId)}/versions/switch-branch`,
      { branchName },
    );
  }
}

export const apiClient = new ApiClient();
