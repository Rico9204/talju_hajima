import type { EvaluationPhase, EvaluationEntry, EvaluationData, AdminApplicationInput, JoinCode } from "../api/types";
import { createContext, useContext, useEffect, useState, useRef, useMemo, type ReactNode } from "react";
import { dataRepository } from "../api";
import type {
  Project,
  NewProjectInput,
  TeamData,
  Folder,
  WorkspaceFile,
  Task,
  NewTaskInput,
  TaskStatus,
  TaskPriority,
  ScheduleEvent,
  NewScheduleEventInput,
  ScheduleEventType,
  ScheduleEventVisibility,
  Member,
  MemberPresenceState,
  ProfileLink,
  ChatMessage,
  ChatGroup,
  ChatToolEvent,
} from "../api/types";
import type { NoticeItem, ScrappedNotice } from "../lib/crawler/types";
import { useAuth } from "./AuthContext";
import { useLocation, useNavigate } from "react-router-dom";
import CreateProjectModal from "../components/CreateProjectModal";
import AdminPanel from "../components/AdminPanel";
import AdminReports from "../components/AdminReports";
import NoProjectHome from "../components/NoProjectHome";
import AccountInfoModal from "../components/AccountInfoModal";
import OperatorConsole from "../components/OperatorConsole";
import UnreadNotifier from "../components/UnreadNotifier";
import { isMentionForMember } from "../lib/chatMentions";
import { retainSnapshot, shareInFlight } from "../lib/refreshOptimization";
import { TOOL_ACTION_PREFIX } from "../lib/chatTools";

export type {
  Project,
  NewProjectInput,
  Member,
  TeamData,
  FileVersion,
  FileComment,
  WorkspaceFile,
  Folder,
  Task,
  NewTaskInput,
  TaskStatus,
  TaskPriority,
  ChecklistItem,
  TaskComment,
  ScheduleEvent,
  NewScheduleEventInput,
  ScheduleEventType,
  ScheduleEventScope,
  ScheduleEventVisibility,
} from "../api/types";

const SHORT_TERM_THRESHOLD_DAYS = 14;

// The 1:1 channel id for two members, independent of who's asking — sorted
// so both sides compute the same key.
export function dmChannelId(memberIdA: string, memberIdB: string): string {
  const [a, b] = [memberIdA, memberIdB].sort();
  return `dm:${a}:${b}`;
}

export type ProfileSection = "info" | "photo" | "links" | "theme" | "effect" | "password";

export interface ChatMentionItem {
  messageId: number;
  channelId: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  senderAvatarUrl?: string | null;
  text: string;
  createdAt: string;
}

export function getDurationDays(p: Project): number | null {
  if (!p.startDate || !p.endDate) return null;
  const start = new Date(p.startDate);
  const end = new Date(p.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return Math.round((end.getTime() - start.getTime()) / 86400000);
}

export function isShortTermProject(p: Project): boolean {
  const days = getDurationDays(p);
  return days !== null && days < SHORT_TERM_THRESHOLD_DAYS;
}

interface ProjectContextValue {
  getMyEvaluationSummary: () => Promise<import("../lib/evaluationSummary").MyEvaluationSummary>;
  getEvaluationMode: () => Promise<boolean>;
  getEvaluationMethodPreview: () => Promise<boolean>;
  getEvaluationScoreCca: () => Promise<boolean>;
  getEvaluations: (phase: EvaluationPhase, method?: import("../api/types").EvaluationScoreMethod) => Promise<EvaluationData>;
  submitEvaluations: (phase: EvaluationPhase, entries: EvaluationEntry[]) => Promise<void>;
  completeProject: () => Promise<void>;
  projects: Project[];
  project: Project;
  setProjectId: (id: string) => void;
  addProject: (input: NewProjectInput, recruitMessage?: string) => Promise<string>;
  deleteProject: (projectId: string) => Promise<void>;
  lookupProject: (code: string) => Promise<Project | null>;
  joinProject: (projectId: string, code: string, input: { school: string; major: string; student: string }) => Promise<void>;
  getJoinCode: (projectId: string) => Promise<JoinCode>;
  rotateJoinCode: (projectId: string) => Promise<JoinCode>;
  markProjectDone: () => Promise<void>;
  kickMember: (memberId: string) => Promise<void>;
  setViceLeader: (memberId: string, enabled: boolean) => Promise<void>;
  team: TeamData;
  transferLeadership: (targetMemberId: string) => Promise<void>;
  updateMyProfile: (patch: {
    name?: string; major?: string; student?: string; school?: string; avatarFile?: File;
    contact?: string | null; org?: string | null; bannerColor?: string | null; bannerImageUrl?: string | null; bannerImageFile?: File;
    backgroundColor?: string | null; backgroundGradient?: string | null; backgroundImageUrl?: string | null; backgroundImageFile?: File;
    glassOpacity?: number | null; glassBlur?: number | null;
    links?: ProfileLink[];
  }) => Promise<void>;
  isShortTerm: boolean;
  folders: Folder[];
  files: WorkspaceFile[];
  deleteWorkspaceFile: (id: number) => Promise<void>;
  moveWorkspaceFile: (id: number, folderId: number | null) => Promise<void>;
  moveWorkspaceFiles: (ids: number[], folderId: number | null) => Promise<number>; // 옮기지 못한 개수
  moveWorkspaceFolder: (id: number, parentId: number | null) => Promise<void>;
  reorderWorkspaceItems: (kind: "folder" | "file", ids: number[]) => Promise<void>;
  deleteWorkspaceFolder: (id: number) => Promise<void>;
  pendingWorkspaceCleanup: () => Promise<string[]>;
  cleanupWorkspaceFiles: () => Promise<void>;
  addFolder: (name: string, parentId: number | null) => Promise<Folder>; // 만든 폴더
  uploadWorkspaceFile: (input: import("../api/types").FileUploadInput) => Promise<{ fileId: number; versionId: number; branched: boolean }>;
  promoteFileVersion: (fileId: number, versionId: number) => Promise<void>;
  // No longer called anywhere after the pdf-workspace-search merge — FileVersionPanel now
  // extracts text on-demand when a preview is opened instead of via a manual index button.
  indexFileVersion: (version: import("../api/types").FileVersion) => Promise<void>;
  setFileTags: (fileId: number, tags: string[]) => Promise<void>;
  pinFileVersion: (fileId: number, versionId: number, pinned: boolean) => Promise<void>;
  downloadFileVersion: (versionId: number) => Promise<Blob>;
  setFileCommentReaction: (commentId: number, emoji: string, active: boolean) => Promise<void>;
  addFileComment: (fileId: number, text: string, versionId?: number | null, lines?: { start: number; end: number } | null) => Promise<void>;
  setFileCommentResolved: (commentId: number, resolved: boolean) => Promise<void>;
  tasks: Task[];
  addTask: (input: NewTaskInput) => Promise<void>;
  moveTask: (taskId: number, status: TaskStatus) => Promise<void>;
  updateTaskDetails: (
    taskId: number,
    patch: Partial<{ title: string; assigneeIds: string[]; priority: TaskPriority; due: string; tags: string[]; startDate: string }>
  ) => Promise<void>;
  updateTaskFiles: (taskId: number, add: number[], remove: number[]) => Promise<void>;
  deleteTask: (taskId: number) => Promise<void>;
  addTaskChecklistItem: (taskId: number, text: string, assigneeMemberId?: string | null) => Promise<void>;
  toggleTaskChecklistItem: (taskId: number, itemId: number, done: boolean) => Promise<void>;
  setTaskChecklistAssignee: (taskId: number, itemId: number, memberId: string | null) => Promise<void>;
  setTaskHelper: (taskId: number, memberId: string, active: boolean) => Promise<void>;
  setTaskFile: (taskId: number, fileId: number, active: boolean) => Promise<void>;
  deleteTaskChecklistItem: (taskId: number, itemId: number) => Promise<void>;
  addTaskComment: (taskId: number, text: string) => Promise<void>;
  rejectTaskReview: (taskId: number, reason: string) => Promise<void>;
  toggleTaskCommentReaction: (commentId: number, emoji: string) => Promise<void>;
  toggleTaskTeamSchedule: (taskId: number, checked: boolean) => Promise<void>;
  toggleTaskPersonalSchedule: (taskId: number, checked: boolean) => Promise<void>;
  scheduleEvents: ScheduleEvent[];
  addScheduleEvent: (input: NewScheduleEventInput) => Promise<void>;
  updateScheduleEvent: (
    id: number,
    patch: Partial<{ title: string; date: string; endDate: string | null; type: ScheduleEventType; visibility: ScheduleEventVisibility; hideTitle: boolean }>
  ) => Promise<void>;
  removeScheduleEvent: (id: number) => Promise<void>;
  chatUnread: Record<string, number>;
  chatUnreadTotal: number;
  unreadMentions: ChatMentionItem[];
  chatHistoryLoaded: boolean; // 채널 기록을 처음 다 불러왔는지(그 전의 안 읽음 수 변화는 새 메시지가 아님)
  chatMessages: Record<string, ChatMessage[]>;
  sendChatMessage: (channelId: string, text: string, fileId?: number) => Promise<number | null>;
  chatGroups: ChatGroup[]; // 내가 참여한 단체 채팅방
  createChatGroup: (name: string, memberIds: string[]) => Promise<string>; // 새 방의 채널 id(grp:…)
  addChatGroupMembers: (groupId: string, memberIds: string[]) => Promise<void>;
  chatToolEvents: Record<number, ChatToolEvent[]>;
  createChatTool: (channelId: string, text: string, config: Record<string, unknown>) => Promise<void>;
  actChatTool: (messageId: number, action: string, args?: Record<string, unknown>) => Promise<ChatToolEvent>;
  toggleChatReaction: (messageId: number, emoji: string) => Promise<void>;
  markChannelMessagesRead: (channelId: string) => Promise<void>;
  tasksUnread: number;
  scheduleUnread: number;
  workspaceUnread: number;
  newTasks: Task[];
  newScheduleEvents: ScheduleEvent[];
  newFiles: WorkspaceFile[];
  markSectionViewed: (section: "tasks" | "schedule" | "workspace") => Promise<void>;
  currentMember: Member | null;
  isLeader: boolean;
  isViceLeader: boolean;
  isManager: boolean;
  loading: boolean;
  // 온라인 팀원별 접속 상태(활동 중/자리비움, 접속·마지막 활동 시각). Realtime Presence 기준.
  onlineMemberStates: Record<string, MemberPresenceState>;
  // Which member's profile card (Sidebar's bottom-left avatar modal) is
  // currently open, if any — set from anywhere a member's avatar is
  // clickable (chat, comments, task cards, team view) so the same modal
  // opens for them, not just for the signed-in user's own avatar.
  viewedMemberId: string | null;
  // 내 프로필을 열 때 바로 보여 줄 편집 항목(왼쪽 아래 내 카드 메뉴에서 고른 것). 없으면 보기 화면.
  profileSection: ProfileSection | null;
  openMemberProfile: (memberId: string, section?: ProfileSection) => void;
  closeMemberProfile: () => void;
  fetchCampusNotices: (params: { school?: string; category?: string }) => Promise<NoticeItem[]>;
  listScrappedNotices: () => Promise<ScrappedNotice[]>;
  toggleScrapNotice: (notice: NoticeItem) => Promise<boolean>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

function StatusScreen({ kind, message }: { kind: "loading" | "error"; message?: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center" style={{ background: "var(--background)" }}>
      <div
        className="max-w-sm px-6 py-5 text-center"
        style={{ background: "var(--card-glass)", borderRadius: "var(--radius)", boxShadow: "var(--shadow-card)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)" }}
      >
        {kind === "loading" && <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>불러오는 중…</div>}
        {kind === "error" && (
          <>
            <div className="text-sm font-700 mb-1" style={{ color: "#ef4444" }}>
              데이터를 불러오지 못했습니다
            </div>
            <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>
              {message}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Shown when the signed-in account has no projects yet (a genuinely common
// state now that every account starts with zero memberships) — this is the
// one place `ProjectProvider` needs to render project-creating UI itself,
// since it replaces `children` (and therefore the whole routed app,
// including Sidebar) before any project exists to select. For an admin
// account specifically, zero projects is the *expected* steady state (an
// admin who only ever reviews other people's projects never needs one of
// their own) — AdminPanel doesn't depend on any project being selected, so
// it's rendered directly here instead of being unreachable behind Layout.
function EmptyProjectsScreen({
  isAdmin, signOut, addProject, lookupProject, joinProject,
}: {
  isAdmin: boolean;
  signOut: () => void;
  addProject: (input: NewProjectInput, recruitMessage?: string) => Promise<string>;
  lookupProject: (code: string) => Promise<Project | null>;
  joinProject: (projectId: string, code: string, input: { school: string; major: string; student: string }) => Promise<void>;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const { isOperator } = useProjectManagement();

  if (isAdmin) {
    return (
      <div className="h-full w-full overflow-y-auto" style={{ background: "var(--background)" }}>
        <div className="flex items-center justify-between px-6 pt-6 max-w-5xl mx-auto">
          <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>
            아직 직접 만든 프로젝트가 없어요 — 관리자는 없어도 괜찮아요.
          </div>
          <div className="flex gap-2 shrink-0">
            <button
              onClick={() => setCreateOpen(true)}
              className="text-xs font-700 px-3.5 py-2"
              style={{ background: "var(--secondary)", color: "var(--primary-text)", borderRadius: "20px" }}
            >
              내 프로젝트 만들기
            </button>
            <button
              onClick={() => setAccountOpen(true)}
              className="text-xs font-600 px-3.5 py-2"
              style={{ background: "var(--muted)", color: "var(--muted-foreground)", borderRadius: "20px" }}
            >
              계정 정보
            </button>
            <button
              onClick={signOut}
              className="text-xs font-600 px-3.5 py-2"
              style={{ background: "var(--muted)", color: "var(--muted-foreground)", borderRadius: "20px" }}
            >
              로그아웃
            </button>
          </div>
        </div>
        {/* 프로젝트가 없는 운영자도 운영자 기능을 쓸 수 있도록 여기에서도 보여준다. */}
        {isOperator && (
          <div className="p-6 pb-0 max-w-5xl mx-auto space-y-6">
            <OperatorConsole />
            {/* 신고 관리도 운영자 기능이라 프로젝트가 없어도 볼 수 있어야 한다(예전엔 프로젝트가 있는 홈 화면에만 있었다). */}
            <section className="space-y-4">
              <h2 className="text-xl font-700">신고 관리</h2>
              <AdminReports />
            </section>
          </div>
        )}
        <AdminPanel />
        {createOpen && <CreateProjectModal onCancel={() => setCreateOpen(false)} onCreate={(input, recruit) => addProject(input, recruit)} />}
        {accountOpen && <AccountInfoModal onClose={() => setAccountOpen(false)} />}
      </div>
    );
  }

  // 일반 계정: 시작하기(만들기/참여) + 게시판·캠퍼스 소식·설정 + 로그아웃.
  return <NoProjectHome signOut={signOut} addProject={addProject} lookupProject={lookupProject} joinProject={joinProject} />;
}

const ProjectManagementContext = createContext<{
  isAdmin: boolean;
  cleanupProjectFiles: typeof dataRepository.cleanupWorkspaceFiles;
  listProjects: typeof dataRepository.listProjects;
  approveProject: typeof dataRepository.approveProject;
  rejectProject: typeof dataRepository.rejectProject;
  deleteProject: typeof dataRepository.deleteProject;
  getAdminTeam: (projectId: string) => Promise<TeamData>;
  kickMember: typeof dataRepository.kickMember;
  setViceLeader: typeof dataRepository.setViceLeader;
  isOperator: boolean;
  getMyAdminApplication: typeof dataRepository.getMyAdminApplication;
  submitAdminApplication: typeof dataRepository.submitAdminApplication;
  listAdminApplications: typeof dataRepository.listAdminApplications;
  getAdminApplicationDocumentUrl: typeof dataRepository.getAdminApplicationDocumentUrl;
  reviewAdminApplication: typeof dataRepository.reviewAdminApplication;
  cleanupAdminDocument: typeof dataRepository.cleanupAdminDocument;
  listAdminAccounts: typeof dataRepository.listAdminAccounts;
  revokeAdmin: typeof dataRepository.revokeAdmin;
  searchAdmins: typeof dataRepository.searchAdmins;
  getEvaluationMode: typeof dataRepository.getEvaluationMode;
  // 캠퍼스 소식: 프로젝트와 무관해서 프로젝트가 없는 화면(NoProjectHome)에서도 쓴다.
  fetchCampusNotices: typeof dataRepository.fetchCampusNotices;
  listScrappedNotices: typeof dataRepository.listScrappedNotices;
  toggleScrapNotice: typeof dataRepository.toggleScrapNotice;
  setEvaluationMode: typeof dataRepository.setEvaluationMode;
  getEvaluationMethodPreview: typeof dataRepository.getEvaluationMethodPreview;
  setEvaluationMethodPreview: typeof dataRepository.setEvaluationMethodPreview;
  getEvaluationScoreCca: typeof dataRepository.getEvaluationScoreCca;
  setEvaluationScoreCca: typeof dataRepository.setEvaluationScoreCca;
} | null>(null);
const managementActions = {
  cleanupProjectFiles: (id: string) => dataRepository.cleanupWorkspaceFiles(id),
  listProjects: () => dataRepository.listProjects(),
  approveProject: (id: string) => dataRepository.approveProject(id),
  rejectProject: (id: string) => dataRepository.rejectProject(id),
  deleteProject: (id: string) => dataRepository.deleteProject(id),
  getAdminTeam: (id: string) => dataRepository.getTeam(id, true),
  kickMember: (id: string) => dataRepository.kickMember(id),
  setViceLeader: (id: string, enabled: boolean) => dataRepository.setViceLeader(id, enabled),
  getMyAdminApplication: () => dataRepository.getMyAdminApplication(),
  submitAdminApplication: (input: AdminApplicationInput) => dataRepository.submitAdminApplication(input),
  listAdminApplications: () => dataRepository.listAdminApplications(),
  getAdminApplicationDocumentUrl: (path: string) => dataRepository.getAdminApplicationDocumentUrl(path),
  reviewAdminApplication: (id: string, approve: boolean, note: string) => dataRepository.reviewAdminApplication(id, approve, note),
  cleanupAdminDocument: (id: string, path: string) => dataRepository.cleanupAdminDocument(id, path),
  listAdminAccounts: () => dataRepository.listAdminAccounts(),
  revokeAdmin: (userId: string) => dataRepository.revokeAdmin(userId),
  searchAdmins: (query: string) => dataRepository.searchAdmins(query),
  getEvaluationMode: () => dataRepository.getEvaluationMode(),
  setEvaluationMode: (enabled: boolean) => dataRepository.setEvaluationMode(enabled),
  getEvaluationMethodPreview: () => dataRepository.getEvaluationMethodPreview(),
  setEvaluationMethodPreview: (enabled: boolean) => dataRepository.setEvaluationMethodPreview(enabled),
  getEvaluationScoreCca: () => dataRepository.getEvaluationScoreCca(),
  setEvaluationScoreCca: (enabled: boolean) => dataRepository.setEvaluationScoreCca(enabled),
  fetchCampusNotices: (params: { school?: string; category?: string }) => dataRepository.fetchCampusNotices(params),
  listScrappedNotices: () => dataRepository.listScrappedNotices(),
  toggleScrapNotice: (notice: NoticeItem) => dataRepository.toggleScrapNotice(notice),
};
export function useProjectManagement() {
  const context = useContext(ProjectManagementContext);
  if (!context) throw new Error("ProjectProvider is required");
  return context;
}
export function ProjectProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [identity, setIdentity] = useState<{ id: string; admin: boolean; operator: boolean } | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  useEffect(() => {
    let active = true; setRoleError(null);
    if (!session) { setIdentity(null); return; }
    const id = session.user.id;
    // 접속 직후 첫 요청은 터널·프록시를 거치며 일시적으로 실패할 수 있어 몇 번 다시 시도하고, 그래도 안 되면 원인을 함께 보여 준다.
    let timer: number | undefined;
    const check = (attempt: number) => {
      Promise.all([dataRepository.isCurrentUserAdmin(), dataRepository.isCurrentUserOperator()]).then(([admin, operator]) => { if (active) setIdentity({ id, admin, operator }); })
        .catch((error) => {
          if (!active) return;
          console.error("관리자 권한 확인 실패", error);
          if (attempt < 3) { timer = window.setTimeout(() => check(attempt + 1), 500 * 2 ** attempt); return; }
          setRoleError(`관리자 권한을 확인하지 못했습니다(${error instanceof Error ? error.message : String(error)}). DB 마이그레이션 적용 여부와 연결을 확인한 뒤 새로고침해 주세요.`);
        });
    };
    check(0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [session?.user.id]);
  if (session && roleError) return <StatusScreen kind="error" message={roleError} />;
  if (session && identity?.id !== session.user.id) return <StatusScreen kind="loading" />;
  const isAdmin = !!session && identity?.id === session.user.id && identity.admin;
  const isOperator = !!session && identity?.id === session.user.id && identity.operator;
  return <ProjectManagementContext.Provider value={{ ...managementActions, isAdmin, isOperator }}><ProjectDataProvider>{children}</ProjectDataProvider></ProjectManagementContext.Provider>;
}
function ProjectDataProvider({ children }: { children: ReactNode }) {
  // 관리자 신청서 화면은 프로젝트가 없어도 열려야 하므로 프로젝트 게이트를 거치지 않는다.
  const { pathname, search } = useLocation();
  const { session, signOut } = useAuth();
  const { isAdmin } = useProjectManagement();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  // 앱을 쓰는 중에 알림(예: 코드 리뷰)을 눌러 ?project=가 붙은 주소로 오면 그 프로젝트로 바꾼다(내 프로젝트일 때만).
  // 처음 불러올 때의 ?project=는 아래 목록 불러오기에서 처리한다.
  useEffect(() => {
    const requested = new URLSearchParams(search).get("project");
    if (requested && projects.some((p) => p.id === requested)) setProjectId((cur) => (cur === requested ? cur : requested));
  }, [search, projects]);
  const evaluationProjectRef = useRef(projectId);
  evaluationProjectRef.current = projectId;
  const [team, setTeam] = useState<TeamData>({ teamLabel: "", teamSub: "", members: [] });
  const [folders, setFolders] = useState<Folder[]>([]);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [scheduleEvents, setScheduleEvents] = useState<ScheduleEvent[]>([]);
  // Real chat messages, keyed by channel id, for the currently selected
  // project only. Eagerly loaded for every channel once the team is known
  // (see the effect below) and kept live via the realtime subscription.
  const [chatMessages, setChatMessages] = useState<Record<string, ChatMessage[]>>({});
  const [chatHistoryLoaded, setChatHistoryLoaded] = useState(false);
  // 프로젝트를 바꾼 직후 이전 프로젝트의 방이 보이지 않도록 어느 프로젝트의 목록인지 함께 둔다.
  const [chatGroupsState, setChatGroupsState] = useState<{ projectId: string | null; groups: ChatGroup[] }>({ projectId: null, groups: [] });
  const knownChatGroupIds = useRef(new Set<string>());
  const refreshChatGroupsRef = useRef<() => void>(() => {});
  const [chatToolEvents, setChatToolEvents] = useState<Record<number, ChatToolEvent[]>>({});
  const [viewedMemberId, setViewedMemberId] = useState<string | null>(null);
  const [profileSection, setProfileSection] = useState<ProfileSection | null>(null);
  // A project-scoped Realtime Presence channel supplies the member ids that
  // currently have this project open in one or more browser tabs.
  const [onlineMemberIds, setOnlineMemberIds] = useState<Set<string>>(new Set());
  const [onlineMemberStates, setOnlineMemberStates] = useState<Record<string, MemberPresenceState>>({});
  // 이 화면을 보는 동안 오프라인이 된 팀원의 퇴장 시각. 팀원 목록(last_seen_at)은 처음 불러올 때 값이라
  // 그 뒤 나간 팀원은 "접속 기록 없음"이나 옛 시각으로 보이므로, 온라인 목록에서 빠지는 순간을 기록한다.
  const [leftAt, setLeftAt] = useState<Record<string, string>>({});
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  // 프로젝트가 없으면 이 프로바이더가 화면(라우터) 대신 "시작하기" 화면을 그려서, 로그인 화면의 /home 이동이 실행되지 않는다.
  // 그러면 주소가 /login(또는 처음 연 주소)에 남아 새로 고침·뒤로 가기 때 헷갈리므로 주소만 /home으로 맞춘다.
  const navigate = useNavigate();
  const noProjects = !!session && projectsLoaded && projects.length === 0;
  useEffect(() => {
    if (noProjects && pathname !== "/home" && pathname !== "/admin-application") navigate("/home", { replace: true });
  }, [noProjects, pathname, navigate]);
  const [initialized, setInitialized] = useState(false);
  const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
  const activityRevision = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Computed early (duplicating the later `currentMember` derivation) so the
  // effects below — which must run unconditionally, before any early return
  // — can depend on it.
  const myMemberId = session ? team.members.find((m) => m.userId === session.user.id)?.id ?? null : null;

  // Sidebar, profile and achievements can mount together. Share their active
  // request, scoped to this account and data revision, without a stale TTL cache.
  const getMyEvaluationSummary = useMemo(
    () => shareInFlight(() => dataRepository.getMyEvaluationSummary()),
    [session?.user.id, projectId, team, projects],
  );

  // Load the project list whenever the signed-in user changes (login,
  // logout, or switching accounts) and select the first project.
  useEffect(() => {
    if (!import.meta.env.VITE_API_URL) {
      setError("VITE_API_URL에 자체 API 서버 주소를 설정해 주세요.");
      setProjectsLoaded(true);
      return;
    }
    if (!session) {
      // Not logged in — nothing to load. The router shows /login; render
      // children as-is below instead of an empty/loading screen.
      setProjectsLoaded(false);
      setProjects([]);
      setProjectId(null);
      setError(null);
      return;
    }
    let cancelled = false;
    Promise.all([dataRepository.listProjects(), dataRepository.listMyProjectIds()])
      .then(([list, myProjectIds]) => {
        if (cancelled) return;
        // `listProjects` returns every project in the database (RLS allows
        // any signed-in user to preview one by id before joining — see
        // `lookupProject`), so it must be filtered down to "my projects"
        // here before it's exposed as app state. Otherwise every account
        // would see every other account's projects in their own switcher.
        const mine = list.filter((p) => myProjectIds.includes(p.id));
        setProjects(mine);
        // 알림을 눌러 들어오면 주소의 ?project=로 그 프로젝트를 연다(내 프로젝트일 때만).
        const requested = new URLSearchParams(window.location.search).get("project");
        setProjectId(mine.find((p) => p.id === requested)?.id ?? mine[0]?.id ?? null);
        setProjectsLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "프로젝트 목록을 불러오지 못했습니다.");
        setProjectsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id]);

  // Load team/folders/files whenever the selected project changes.
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setLoading(true);
    activityRevision.current++;
    Promise.all([
      dataRepository.getTeam(projectId),
      dataRepository.listFolders(projectId),
      dataRepository.listFiles(projectId),
      dataRepository.listTasks(projectId),
      dataRepository.listScheduleEvents(projectId),
    ])
      .then(([teamData, folderList, fileList, taskList, scheduleList]) => {
        if (cancelled) return;
        setTeam(teamData);
        setFolders(folderList);
        setFiles(fileList);
        setTasks(taskList);
        setScheduleEvents(scheduleList);
        setError(null);
        setInitialized(true);
        setLoadedProjectId(projectId);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "프로젝트 데이터를 불러오지 못했습니다.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Refresh activity after returning to the app and while it remains open.
  // Project existence is checked before exposing files from that project.
  useEffect(() => {
    if (!session || !projectsLoaded) return;
    let cancelled = false;
    let pending = false;
    async function syncActivity() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      const revision = activityRevision.current;
      try {
        const [list, myIds] = await Promise.all([dataRepository.listProjects(), dataRepository.listMyProjectIds()]);
        if (cancelled || revision !== activityRevision.current) return;
        const mine = list.filter(p => myIds.includes(p.id));
        setProjects((previous) => retainSnapshot(previous, mine));
        if (!projectId || !mine.some(p => p.id === projectId)) {
          setFiles([]); setFolders([]); setScheduleEvents([]); setTasks([]); setChatMessages({});
          setLoadedProjectId(null); setError(null);
          setProjectId(mine[0]?.id ?? null);
          return;
        }
        if (loadedProjectId !== projectId) return;
        const [nextFiles, nextEvents] = await Promise.all([dataRepository.listFiles(projectId), dataRepository.listScheduleEvents(projectId)]);
        if (cancelled || revision !== activityRevision.current) return;
        setFiles((previous) => retainSnapshot(previous, nextFiles));
        setScheduleEvents((previous) => retainSnapshot(previous, nextEvents));
      } catch {
        // A transient network failure is not evidence that a project was deleted.
      } finally { pending = false; }
    }
    const refresh = () => { void syncActivity(); };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [session?.user.id, projectId, projectsLoaded, loadedProjectId]);

  // Live chat: subscribe to new messages/reads for the current project so
  // the sidebar badge and any open chat view update without polling.
  useEffect(() => {
    setChatMessages({});
    setChatToolEvents({});
    if (!projectId) return;
    let cancelled = false;
    const putToolEvents = (events: ChatToolEvent[]) => {
      if (cancelled || events.length === 0) return;
      setChatToolEvents((prev) => {
        const next = { ...prev };
        for (const e of events) {
          const list = next[e.messageId] ?? [];
          if (list.some((x) => x.id === e.id)) continue;
          next[e.messageId] = [...list, e].sort((a, b) => a.id - b.id);
        }
        return next;
      });
    };
    void dataRepository.listChatToolEvents(projectId).then(putToolEvents).catch(() => {});
    const unsubToolEvents = dataRepository.subscribeToChatToolEvents(projectId, (e) => putToolEvents([e]));
    // 내가 속한 방에 누가 들어왔다(내가 초대받은 경우 포함) → 방 목록·인원 수를 다시 받는다.
    const unsubGroupMembers = dataRepository.subscribeToChatGroupMembers(projectId, () => refreshChatGroupsRef.current());

    const unsubMessages = dataRepository.subscribeToMessages(
      projectId,
      (msg) => {
        // 모르는 단체방의 메시지 = 누가 나를 넣어 새 방을 만들었다. 방 목록을 다시 받는다.
        // 참여자 변경(초대)은 아래 subscribeToChatGroupMembers 가 알린다. 메시지 문구로는 판단하지 않는다(누구나 입력 가능).
        if (msg.channelId.startsWith("grp:") && !knownChatGroupIds.current.has(msg.channelId.slice(4))) refreshChatGroupsRef.current();
        setChatMessages((prev) => {
          const list = prev[msg.channelId] ?? [];
          if (list.some((m) => m.id === msg.id)) return prev;
          return { ...prev, [msg.channelId]: [...list, msg] };
        });
      },
      ({ active, reaction }) => {
        setChatMessages((prev) => {
          const next: Record<string, ChatMessage[]> = {};
          for (const [channelId, list] of Object.entries(prev)) {
            next[channelId] = list.map((message) => {
              if (message.id !== reaction.messageId) return message;
              const exists = message.reactions.some((item) => item.memberId === reaction.memberId && item.emoji === reaction.emoji);
              if (active && !exists) return { ...message, reactions: [...message.reactions, reaction] };
              if (!active && exists) return { ...message, reactions: message.reactions.filter((item) => item.memberId !== reaction.memberId || item.emoji !== reaction.emoji) };
              return message;
            });
          }
          return next;
        });
      }
    );
    const unsubReads = dataRepository.subscribeToReads(projectId, ({ messageId, memberId }) => {
      setChatMessages((prev) => {
        const next: Record<string, ChatMessage[]> = {};
        for (const [cid, list] of Object.entries(prev)) {
          next[cid] = list.map((m) => (m.id === messageId && !m.readBy.includes(memberId) ? { ...m, readBy: [...m.readBy, memberId] } : m));
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
      unsubMessages();
      unsubReads();
      unsubToolEvents();
      unsubGroupMembers();
    };
  }, [projectId]);

  // Unlike chat messages, task comments are loaded with their task detail.
  // Refresh the project task list when any team member adds or removes a
  // comment reaction so already-open task panels stay in sync.
  useEffect(() => {
    if (!projectId) return;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = dataRepository.subscribeToTaskCommentReactions(projectId, () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refreshTasks();
      }, 75);
    });
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      unsubscribe();
    };
    // refreshTasks is recreated as context state changes; resubscribing on
    // every render would drop short-lived Realtime events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Live task board / schedule / workspace updates — a teammate's change
  // (new task, moved deadline, uploaded file…) shows up immediately instead
  // of waiting for the next visit or the 30s activity poll below.
  useEffect(() => {
    if (!projectId) return;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = dataRepository.subscribeToTasks(projectId, () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refreshTasks();
      }, 75);
    });
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = dataRepository.subscribeToScheduleEvents(projectId, () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refreshScheduleEvents();
      }, 75);
    });
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = dataRepository.subscribeToFiles(projectId, () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refreshFiles();
      }, 75);
    });
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Keep the current user's Presence entry while a project is open. Supabase
  // broadcasts a sync event whenever a teammate joins, leaves, reconnects,
  // or opens an additional tab.
  useEffect(() => {
    setOnlineMemberIds(new Set());
    setOnlineMemberStates({});
    setLeftAt({});
    if (!projectId || !myMemberId) return;
    let previousIds = new Set<string>();
    return dataRepository.subscribeToPresence(projectId, myMemberId, (ids, states) => {
      const gone = [...previousIds].filter((id) => !ids.has(id));
      if (gone.length > 0) {
        const now = new Date().toISOString();
        setLeftAt((prev) => ({ ...prev, ...Object.fromEntries(gone.map((id) => [id, now])) }));
      }
      previousIds = ids;
      setOnlineMemberIds(ids);
      setOnlineMemberStates(states);
    });
  }, [projectId, myMemberId]);

  // 10분 동안 사용자 인터랙션(마우스, 키보드, 터치, 스크롤 등)이 없을 때 'idle' (자리비움)로 상태 전환.
  // 활동 재개 시 'active' (온라인) 복귀 및 DB touch_member_presence로 마지막 접속 시간 기록.
  useEffect(() => {
    if (!projectId || !myMemberId) return;

    const IDLE_TIMEOUT_MS = 10 * 60 * 1000; // 10분
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let isIdle = false;
    let lastTouchTime = 0;

    const touchDbPresence = () => {
      const now = Date.now();
      // DB touch는 최소 2분에 한 번 발생하도록 throttle
      if (now - lastTouchTime > 2 * 60 * 1000) {
        lastTouchTime = now;
        void dataRepository.touchMemberPresence(myMemberId);
      }
    };

    const setPresenceStatus = (status: "active" | "idle") => {
      isIdle = status === "idle";
      void dataRepository.updatePresenceStatus(projectId, myMemberId, status);
      if (status === "active") {
        touchDbPresence();
      }
    };

    const resetIdleTimer = () => {
      if (isIdle) {
        // 자리비움에서 활동 재개!
        setPresenceStatus("active");
      } else {
        touchDbPresence();
      }

      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        setPresenceStatus("idle");
      }, IDLE_TIMEOUT_MS);
    };

    // 초기 접속 시 DB 갱신 및 10분 타이머 가동
    void dataRepository.touchMemberPresence(myMemberId);
    lastTouchTime = Date.now();
    idleTimer = setTimeout(() => {
      setPresenceStatus("idle");
    }, IDLE_TIMEOUT_MS);

    // 사용자 조작 이벤트 (쓰로틀링 적용)
    let eventThrottleTimer: ReturnType<typeof setTimeout> | undefined;
    const handleActivity = () => {
      if (eventThrottleTimer) return;
      eventThrottleTimer = setTimeout(() => {
        eventThrottleTimer = undefined;
      }, 1000);
      resetIdleTimer();
    };

    const activityEvents = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "wheel"] as const;
    activityEvents.forEach((ev) => {
      window.addEventListener(ev, handleActivity, { passive: true });
    });

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        resetIdleTimer();
      } else {
        // 페이지가 백그라운드로 가거나 탭을 전환할 때 DB에 마지막 시각 기록
        void dataRepository.touchMemberPresence(myMemberId);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const handleBeforeUnload = () => {
      void dataRepository.touchMemberPresence(myMemberId);
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (eventThrottleTimer) clearTimeout(eventThrottleTimer);
      activityEvents.forEach((ev) => {
        window.removeEventListener(ev, handleActivity);
      });
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      void dataRepository.touchMemberPresence(myMemberId);
    };
  }, [projectId, myMemberId]);

  // Eagerly load every channel's message history (the group channel + one
  // DM per other member) once the team roster is known, so the sidebar
  // unread badge is accurate without first opening /chat.
  useEffect(() => {
    setChatHistoryLoaded(false);
    if (!projectId || !myMemberId) return;
    let cancelled = false;
    // 단체방 목록을 먼저 받아 같은 한 번의 불러오기에 넣는다(쌓여 있던 메시지를 새 알림으로 착각하지 않게).
    dataRepository.listChatGroups(projectId).catch(() => [] as ChatGroup[])
      .then((groups) => {
        if (cancelled) return null;
        knownChatGroupIds.current = new Set(groups.map((g) => g.id));
        setChatGroupsState({ projectId, groups });
        const channelIds = ["all", ...team.members.filter((m) => m.id !== myMemberId).map((m) => dmChannelId(myMemberId, m.id)), ...groups.map((g) => `grp:${g.id}`)];
        return Promise.all(channelIds.map((cid) => dataRepository.listMessages(projectId, cid))).then((results) => ({ channelIds, results }));
      })
      .then((loaded) => {
        if (cancelled || !loaded) return;
        const { channelIds, results } = loaded;
        setChatHistoryLoaded(true);
        setChatMessages((prev) => {
          const next = { ...prev };
          channelIds.forEach((cid, i) => {
            next[cid] = results[i];
          });
          return next;
        });
      })
      .catch(() => {
        // Best-effort — the realtime subscription still keeps things live
        // going forward even if this initial bulk load fails.
        if (!cancelled) setChatHistoryLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, myMemberId, team.members.length]);

  async function refreshFolders() {
    if (!projectId) return;
    const refreshedFolders = await dataRepository.listFolders(projectId);
    if (evaluationProjectRef.current === projectId) setFolders(refreshedFolders);
  }

  async function refreshFiles() {
    activityRevision.current++;
    if (!projectId) return;
    const refreshedFiles = await dataRepository.listFiles(projectId);
    if (evaluationProjectRef.current === projectId) setFiles(refreshedFiles);
  }

  // Used when there's no existing project membership to derive a name from
  // (creating or joining a project) — falls back to the account's own
  // display name instead of `currentMember`. Reads a fresh `getUser()`
  // rather than trusting the `session` from React state, so a display name
  // set at signup is never missed due to any staleness in when that state
  // last updated.
  async function accountIdentity(): Promise<{ name: string; avatar: string }> {
    const name = typeof session?.user.user_metadata?.display_name === "string" ? session.user.user_metadata.display_name.trim() : session?.user.email?.split("@")[0] || "사용자";
    return { name, avatar: name.slice(0, 1) || "U" };
  }

  async function addProject(input: NewProjectInput, recruitMessage?: string): Promise<string> {
    const { name, avatar } = await accountIdentity();
    const created = await dataRepository.createProject(input, name, avatar);
    setProjects((prev) => [...prev, created]);
    setProjectId(created.id);
    // 만들면서 게시판 팀원 모집 글도 올리기(선택). 글 올리기에 실패해도 프로젝트는 그대로 둔다.
    if (recruitMessage) {
      const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
      const body = recruitMessage.split(/\r?\n/).map((line) => `<p>${escape(line) || "<br>"}</p>`).join("");
      await dataRepository.createBoardPost({
        category: "recruit",
        title: `[팀원 모집] ${created.name}`.slice(0, 200),
        content: `${body}<p>${escape(`${created.org} · ${created.period}`)}</p>`,
        attachments: [],
      }).catch((error) => console.warn("팀원 모집 글을 올리지 못했습니다.", error));
    }
    return created.id;
  }

  async function deleteProject(targetId: string) {
    activityRevision.current++;
    await dataRepository.deleteProject(targetId);
    const remaining = projects.filter((p) => p.id !== targetId);
    setProjects(remaining);
    if (targetId === projectId) {
      activityRevision.current++;
      setFiles([]); setFolders([]); setScheduleEvents([]); setTasks([]); setChatMessages({});
      setLoadedProjectId(null);
      setProjectId(remaining[0]?.id ?? null);
    }
  }

  // 참여 코드로만 찾는다(프로젝트 id로는 찾지 않음).
  async function lookupProject(code: string) {
    return dataRepository.lookupProjectByJoinCode(code);
  }

  async function joinProject(targetId: string, code: string, input: { school: string; major: string; student: string }) {
    await dataRepository.joinProject(targetId, code, input);
    // `projects` is filtered to "my projects" (see the load effect above),
    // so the newly-joined project has to be added here explicitly.
    const joined = await dataRepository.getProjectById(targetId);
    if (joined) setProjects((prev) => (prev.some((p) => p.id === targetId) ? prev : [...prev, joined]));
    setProjectId(targetId);
  }

  async function transferLeadership(targetMemberId: string) {
    if (!projectId) return;
    await dataRepository.transferLeadership(projectId, targetMemberId);
    setTeam(await dataRepository.getTeam(projectId));
  }

  async function markProjectDone() {
    if (!projectId || !(isLeader || isAdmin)) return;
    await dataRepository.completeProject(projectId);
    const updated = await dataRepository.getProjectById(projectId);
    if (updated) setProjects((prev) => prev.map((p) => (p.id === projectId ? updated : p)));
  }

  async function setViceLeader(memberId: string, enabled: boolean) {
    if (!projectId || !(isLeader || isAdmin)) return;
    await dataRepository.setViceLeader(memberId, enabled);
    setTeam(await dataRepository.getTeam(projectId));
  }

  async function kickMember(memberId: string) {
    if (!projectId || !(isLeader || isAdmin)) return;
    await dataRepository.kickMember(memberId);
    setTeam(await dataRepository.getTeam(projectId));
  }

  async function updateMyProfile(patch: {
    name?: string; major?: string; student?: string; school?: string; avatarFile?: File;
    contact?: string | null; org?: string | null; bannerColor?: string | null; bannerImageUrl?: string | null; bannerImageFile?: File;
    backgroundColor?: string | null; backgroundGradient?: string | null; backgroundImageUrl?: string | null; backgroundImageFile?: File;
    glassOpacity?: number | null; glassBlur?: number | null;
    links?: ProfileLink[];
  }) {
    if (!projectId || !currentMember) return;
    const avatarUrl = patch.avatarFile ? await dataRepository.uploadAvatar(patch.avatarFile) : undefined;
    const bannerImageUrl = patch.bannerImageFile ? await dataRepository.uploadBannerImage(patch.bannerImageFile) : patch.bannerImageUrl;
    const backgroundImageUrl = patch.backgroundImageFile ? await dataRepository.uploadBackgroundImage(patch.backgroundImageFile) : patch.backgroundImageUrl;
    await dataRepository.updateMyProfile({
      name: patch.name, major: patch.major, student: patch.student, school: patch.school, avatarUrl,
      contact: patch.contact, org: patch.org, bannerColor: patch.bannerColor, bannerImageUrl,
      backgroundColor: patch.backgroundColor, backgroundGradient: patch.backgroundGradient, backgroundImageUrl,
      glassOpacity: patch.glassOpacity, glassBlur: patch.glassBlur, links: patch.links,
    });
    setTeam(await dataRepository.getTeam(projectId));
  }

  async function addFolder(name: string, parentId: number | null) {
    if (!projectId || !currentMember) throw new Error("프로젝트 참여자만 폴더를 만들 수 있습니다.");
    if (!name.trim()) throw new Error("폴더 이름을 입력해 주세요.");
    if (project.status === "done") throw new Error("종료된 프로젝트에는 폴더를 만들 수 없습니다.");
    const created = await dataRepository.createFolder(projectId, name, currentMember.name, parentId);
    if (evaluationProjectRef.current === projectId) setFolders((prev) => prev.some((folder) => folder.id === created.id) ? prev : [...prev, created]);
    return created;
  }

  async function uploadWorkspaceFile(input: import("../api/types").FileUploadInput) {
    if (!projectId || !currentMember) throw new Error("프로젝트 참여자만 업로드할 수 있습니다.");
    if (input.file.size > 50 * 1024 * 1024) throw new Error("파일은 50MB까지 업로드할 수 있습니다.");
    // 문서(.rtdoc)처럼 파일에서 글자를 뽑을 수 없는 형식은 호출하는 쪽이 검색용 글자를 넘긴다.
    const { extractWorkspaceText } = await import("../lib/extractWorkspaceText");
    const extractedText = input.extractedText ?? await extractWorkspaceText(input.file).catch(() => ({ text: "", status: "failed" as const }));
    const result = await dataRepository.uploadFile(projectId, { ...input, extractedText });
    await refreshFiles();
    // Uploading your own file shouldn't leave a "new content" badge for yourself.
    void markSectionViewed("workspace");
    return result;
  }

  async function promoteFileVersion(fileId: number, versionId: number) {
    await dataRepository.promoteFileVersion(fileId, versionId);
    await refreshFiles();
  }

  async function pinFileVersion(fileId: number, versionId: number, pinned: boolean) {
    await dataRepository.pinFileVersion(fileId, versionId, pinned);
    await refreshFiles();
  }

  async function addFileComment(fileId: number, text: string, versionId?: number | null, lines?: { start: number; end: number } | null) {
    if (!text.trim() || !currentMember) return;
    await dataRepository.addFileComment(fileId, currentMember.name, currentMember.avatar, text, versionId, lines);
    await refreshFiles();
  }

  async function setFileCommentResolved(commentId: number, resolved: boolean) {
    await dataRepository.setFileCommentResolved(commentId, resolved);
    await refreshFiles();
  }

  async function refreshTasks() {
    if (!projectId) return;
    setTasks(await dataRepository.listTasks(projectId));
  }

  async function refreshScheduleEvents() {
    activityRevision.current++;
    if (!projectId) return;
    setScheduleEvents(await dataRepository.listScheduleEvents(projectId));
  }

  async function addTask(input: NewTaskInput) {
    // 팀장·부팀장은 누구에게나, 팀원은 본인이 담당자에 들어간 과제만 만들 수 있다(DB 함수 create_task가 검사).
    if (!projectId || !currentMember) return;
    await dataRepository.createTask(projectId, input);
    await refreshTasks();
    // Creating your own task shouldn't leave a "new content" badge for yourself.
    void markSectionViewed("tasks");
  }

  async function moveTask(taskId: number, status: TaskStatus) {
    if (!projectId) return;
    await dataRepository.updateTaskStatus(taskId, status);
    setTasks(await dataRepository.listTasks(projectId));
  }

  async function updateTaskDetails(
    taskId: number,
    patch: Partial<{ title: string; assigneeIds: string[]; priority: TaskPriority; due: string; tags: string[]; startDate: string }>
  ) {
    if (!isManager) return;
    await dataRepository.updateTaskDetails(taskId, patch);
    await refreshTasks();
  }

  // 파일 선택 창에서 고른 결과(바뀐 것만)를 한 번에: 파일마다 set_task_file로 연결·끊기(권한은 DB 함수가 확인).
  async function updateTaskFiles(taskId: number, add: number[], remove: number[]) {
    try {
      for (const fileId of add) await dataRepository.setTaskFile(taskId, fileId, true);
      for (const fileId of remove) await dataRepository.setTaskFile(taskId, fileId, false);
    } finally {
      await refreshTasks();
    }
  }

  async function deleteTask(taskId: number) {
    if (!isManager) return;
    await dataRepository.deleteTask(taskId);
    await Promise.all([refreshTasks(), refreshScheduleEvents()]);
  }

  function isTaskAssignee(taskId: number): boolean {
    if (!currentMember) return false;
    return !!tasks.find((t) => t.id === taskId)?.assigneeIds.includes(currentMember.id);
  }

  // 세부 업무: 팀장·부팀장과 과제 담당자. 항목별 완료 권한(그 세부 업무의 담당자)은 DB가 확인한다.
  async function addTaskChecklistItem(taskId: number, text: string, assigneeMemberId: string | null = null) {
    if (!isManager && !isTaskAssignee(taskId)) return;
    await dataRepository.addTaskChecklistItem(taskId, text, assigneeMemberId);
    await refreshTasks();
  }

  async function toggleTaskChecklistItem(taskId: number, itemId: number, done: boolean) {
    if (!isManager && !isTaskAssignee(taskId)) return;
    await dataRepository.toggleTaskChecklistItem(itemId, done);
    await refreshTasks();
  }

  async function setTaskChecklistAssignee(taskId: number, itemId: number, memberId: string | null) {
    if (!isManager && !isTaskAssignee(taskId)) return;
    await dataRepository.setTaskChecklistAssignee(itemId, memberId);
    await refreshTasks();
  }

  // 권한(본인 신청·팀장·담당자·도우미)은 DB 함수가 확인한다. 실패하면 호출한 화면이 오류를 보여 준다.
  async function setTaskHelper(taskId: number, memberId: string, active: boolean) {
    await dataRepository.setTaskHelper(taskId, memberId, active);
    await refreshTasks();
  }

  async function setTaskFile(taskId: number, fileId: number, active: boolean) {
    await dataRepository.setTaskFile(taskId, fileId, active);
    await refreshTasks();
  }

  async function deleteTaskChecklistItem(taskId: number, itemId: number) {
    if (!isManager && !isTaskAssignee(taskId)) return;
    await dataRepository.deleteTaskChecklistItem(itemId);
    await refreshTasks();
  }

  async function addTaskComment(taskId: number, text: string) {
    if (!text.trim() || !currentMember) return;
    await dataRepository.addTaskComment(taskId, currentMember.id, currentMember.name, currentMember.avatar, text);
    await refreshTasks();
  }

  async function rejectTaskReview(taskId: number, reason: string) {
    if (!isManager || !reason.trim()) return;
    await dataRepository.rejectTaskReview(taskId, reason);
    await refreshTasks();
  }

  async function toggleTaskCommentReaction(commentId: number, emoji: string) {
    if (!currentMember) return;
    const comment = tasks.flatMap((task) => task.comments).find((item) => item.id === commentId);
    if (!comment) return;
    const active = !comment.reactions.some((reaction) => reaction.memberId === currentMember.id && reaction.emoji === emoji);
    await dataRepository.setTaskCommentReaction(commentId, currentMember.id, emoji, active);
    await refreshTasks();
  }

  async function addScheduleEvent(input: NewScheduleEventInput) {
    if (!projectId || !currentMember) return;
    if (input.scope === "team" && !isManager) return;
    await dataRepository.addScheduleEvent(projectId, currentMember.id, input);
    await refreshScheduleEvents();
    // Creating your own event shouldn't leave a "new content" badge for yourself.
    void markSectionViewed("schedule");
  }

  async function updateScheduleEvent(
    id: number,
    patch: Partial<{ title: string; date: string; endDate: string | null; type: ScheduleEventType; visibility: ScheduleEventVisibility; hideTitle: boolean }>
  ) {
    await dataRepository.updateScheduleEvent(id, patch);
    await refreshScheduleEvents();
  }

  async function removeScheduleEvent(id: number) {
    await dataRepository.removeScheduleEvent(id);
    await refreshScheduleEvents();
  }

  async function toggleTaskTeamSchedule(taskId: number, checked: boolean) {
    if (!isManager) return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (checked) {
      if (!task.due) return;
      const created = await dataRepository.addScheduleEvent(projectId!, currentMember!.id, {
        title: task.title,
        date: task.due,
        type: "deadline",
        scope: "team",
      });
      await dataRepository.setTaskScheduleLink(taskId, "team", created.id);
      void markSectionViewed("schedule");
    } else if (task.teamScheduleEventId) {
      await dataRepository.removeScheduleEvent(task.teamScheduleEventId);
    }
    await Promise.all([refreshTasks(), refreshScheduleEvents()]);
  }

  async function toggleTaskPersonalSchedule(taskId: number, checked: boolean) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task || !currentMember || !isTaskAssignee(taskId)) return;
    if (checked) {
      if (!task.due) return;
      const created = await dataRepository.addScheduleEvent(projectId!, currentMember.id, {
        title: task.title,
        date: task.due,
        type: "deadline",
        scope: "personal",
        visibility: "private",
      });
      await dataRepository.setTaskScheduleLink(taskId, "personal", created.id);
      void markSectionViewed("schedule");
    } else if (task.personalScheduleEventId) {
      await dataRepository.removeScheduleEvent(task.personalScheduleEventId);
    }
    await Promise.all([refreshTasks(), refreshScheduleEvents()]);
  }

  const chatGroups = chatGroupsState.projectId === projectId ? chatGroupsState.groups : [];
  async function refreshChatGroups() {
    if (!projectId) return;
    const pid = projectId;
    const groups = await dataRepository.listChatGroups(pid);
    if (evaluationProjectRef.current !== pid) return;
    const added = groups.filter((g) => !knownChatGroupIds.current.has(g.id));
    knownChatGroupIds.current = new Set(groups.map((g) => g.id));
    setChatGroupsState({ projectId: pid, groups });
    // 새 방에서 실시간으로 받기 전에 오간 메시지를 채운다.
    for (const g of added) {
      const cid = `grp:${g.id}`;
      const list = await dataRepository.listMessages(pid, cid);
      if (evaluationProjectRef.current !== pid) return;
      setChatMessages((prev) => {
        const have = new Set(list.map((m) => m.id));
        return { ...prev, [cid]: [...list, ...(prev[cid] ?? []).filter((m) => !have.has(m.id))] };
      });
    }
  }
  refreshChatGroupsRef.current = () => { void refreshChatGroups().catch(() => {}); };

  async function createChatGroup(name: string, memberIds: string[]): Promise<string> {
    if (!projectId || !isManager) throw new Error("팀장 또는 부팀장만 단체 채팅방을 만들 수 있습니다.");
    const id = await dataRepository.createChatGroup(projectId, name, memberIds);
    await refreshChatGroups();
    return `grp:${id}`;
  }

  async function addChatGroupMembers(groupId: string, memberIds: string[]) {
    if (!isManager) throw new Error("팀장 또는 부팀장만 초대할 수 있습니다.");
    await dataRepository.addChatGroupMembers(groupId, memberIds);
    await refreshChatGroups();
  }

  async function sendChatMessage(channelId: string, text: string, fileId?: number): Promise<number | null> {
    if (!projectId || !currentMember) return null;
    if (!text.trim() && !fileId) return null;
    const msg = await dataRepository.sendMessage(projectId, channelId, currentMember.id, { text: text.trim(), fileId });
    setChatMessages((prev) => {
      const list = prev[channelId] ?? [];
      if (list.some((m) => m.id === msg.id)) return prev;
      return { ...prev, [channelId]: [...list, msg] };
    });
    return msg.id;
  }

  // 서버가 결과를 정한 도구 이벤트. 실시간 구독보다 응답이 먼저 오는 경우를 위해 바로 반영한다.
  function recordToolEvent(e: ChatToolEvent) {
    setChatToolEvents((prev) => {
      const list = prev[e.messageId] ?? [];
      if (list.some((x) => x.id === e.id)) return prev;
      return { ...prev, [e.messageId]: [...list, e].sort((a, b) => a.id - b.id) };
    });
    return e;
  }
  async function createChatTool(channelId: string, text: string, config: Record<string, unknown>) {
    if (!projectId) return;
    const { message, event } = await dataRepository.chatToolCreate(projectId, channelId, text, config);
    setChatMessages((prev) => {
      const list = prev[channelId] ?? [];
      if (list.some((m) => m.id === message.id)) return prev;
      return { ...prev, [channelId]: [...list, message] };
    });
    recordToolEvent(event);
  }
  async function actChatTool(messageId: number, action: string, args: Record<string, unknown> = {}) {
    return recordToolEvent(await dataRepository.chatToolAct(messageId, action, args));
  }

  async function toggleChatReaction(messageId: number, emoji: string) {
    if (!projectId || !currentMember) return;
    const message = Object.values(chatMessages).flat().find((item) => item.id === messageId);
    if (!message) return;
    const active = !message.reactions.some((reaction) => reaction.memberId === currentMember.id && reaction.emoji === emoji);
    await dataRepository.setMessageReaction(projectId, messageId, currentMember.id, emoji, active);
    setChatMessages((prev) => {
      const next: Record<string, ChatMessage[]> = {};
      for (const [channelId, list] of Object.entries(prev)) {
        next[channelId] = list.map((item) => {
          if (item.id !== messageId) return item;
          const exists = item.reactions.some((reaction) => reaction.memberId === currentMember.id && reaction.emoji === emoji);
          if (active && !exists) return { ...item, reactions: [...item.reactions, { messageId, memberId: currentMember.id, emoji }] };
          if (!active && exists) return { ...item, reactions: item.reactions.filter((reaction) => reaction.memberId !== currentMember.id || reaction.emoji !== emoji) };
          return item;
        });
      }
      return next;
    });
  }

  async function markChannelMessagesRead(channelId: string) {
    if (!projectId || !currentMember) return;
    const list = chatMessages[channelId] ?? [];
    const unreadIds = list.filter((m) => m.senderId !== currentMember.id && !m.readBy.includes(currentMember.id)).map((m) => m.id);
    if (unreadIds.length === 0) return;
    await dataRepository.markChannelRead(projectId, channelId, currentMember.id, unreadIds);
    setChatMessages((prev) => ({
      ...prev,
      [channelId]: (prev[channelId] ?? []).map((m) => (unreadIds.includes(m.id) ? { ...m, readBy: [...m.readBy, currentMember.id] } : m)),
    }));
  }

  if (error) return <StatusScreen kind="error" message={error} />;
  // Not logged in — let the router render /login instead of a loading/empty
  // screen (RequireAuth handles the redirect; there's nothing to load here).
  if (!session) return <>{children}</>;
  if (pathname === "/admin-application") return <>{children}</>;
  if (!projectsLoaded) return <StatusScreen kind="loading" />;
  if (projects.length === 0)
    return <EmptyProjectsScreen isAdmin={isAdmin} signOut={signOut} addProject={addProject} lookupProject={lookupProject} joinProject={joinProject} />;
  if (!initialized || loadedProjectId !== projectId) return <StatusScreen kind="loading" />;

  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  const liveTeam: TeamData = {
    ...team,
    members: team.members.map((m) => {
      const isOnline = onlineMemberIds.has(m.id);
      const state = onlineMemberStates[m.id];
      return {
        ...m,
        online: isOnline,
        // 온라인이면 지금 상태, 아니면 퇴장 시각과 DB 기록 중 늦은 쪽
        lastSeenAt: state?.lastActiveAt || [leftAt[m.id], m.lastSeenAt].filter((v): v is string => !!v).sort((x, y) => Date.parse(x) - Date.parse(y)).pop() || null,
      };
    }),
  };
  const currentMember = liveTeam.members.find((m) => m.userId === session.user.id) ?? null;
  const isLeader = currentMember?.isLeader === true;
  const isViceLeader = currentMember?.isViceLeader === true;
  // 팀장 또는 부팀장: 과제·팀 일정·워크스페이스 정리 같은 일상 운영 권한. 팀원 제외·프로젝트 종료·위임은 isLeader만.
  const isManager = isLeader || isViceLeader;
  const chatUnread: Record<string, number> = {};
  for (const [cid, list] of Object.entries(chatMessages)) {
    chatUnread[cid] = currentMember
      // 채팅 도구(투표·뽑기 등)의 행동 메시지는 화면에 보이지 않으므로 읽지 않음·알림 개수에서 제외한다.
      ? list.filter((m) => m.senderId !== currentMember.id && !m.readBy.includes(currentMember.id) && !m.text?.startsWith(TOOL_ACTION_PREFIX)).length
      : 0;
  }
  const chatUnreadTotal = Object.values(chatUnread).reduce((sum, n) => sum + n, 0);

  const unreadMentions: ChatMentionItem[] = [];
  const teamMemberNames = team.members.map((tm) => tm.name);
  if (currentMember) {
    for (const [cid, list] of Object.entries(chatMessages)) {
      for (const m of list) {
        if (
          m.senderId !== currentMember.id &&
          !m.readBy.includes(currentMember.id) &&
          !m.text?.startsWith(TOOL_ACTION_PREFIX) &&
          isMentionForMember(m.text, currentMember.name, teamMemberNames)
        ) {
          const sender = team.members.find((tm) => tm.id === m.senderId);
          unreadMentions.push({
            messageId: m.id,
            channelId: cid,
            senderId: m.senderId,
            senderName: sender?.name ?? "알 수 없음",
            senderAvatar: sender?.avatar,
            senderAvatarUrl: sender?.avatarUrl,
            text: m.text,
            createdAt: m.createdAt,
          });
        }
      }
    }
  }
  unreadMentions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  function createdAfter<T extends { createdAt?: string | null }>(items: T[], viewedAt: string | null): T[] {
    if (!currentMember) return [];
    const since = viewedAt ? new Date(viewedAt).getTime() : 0;
    return items.filter((item) => item.createdAt && new Date(item.createdAt).getTime() > since);
  }
  const newTasks = createdAfter(tasks, currentMember?.tasksViewedAt ?? null);
  const newScheduleEvents = createdAfter(scheduleEvents, currentMember?.scheduleViewedAt ?? null);
  const newFiles = createdAfter(files, currentMember?.workspaceViewedAt ?? null);
  const tasksUnread = newTasks.length;
  const scheduleUnread = newScheduleEvents.length;
  const workspaceUnread = newFiles.length;
  async function markSectionViewed(section: "tasks" | "schedule" | "workspace") {
    if (!currentMember) return;
    await dataRepository.markSectionViewed(project.id, section);
    if (evaluationProjectRef.current === project.id) setTeam(await dataRepository.getTeam(project.id));
  }

  return (
    <ProjectContext.Provider
      value={{
        getMyEvaluationSummary,
        getEvaluationMode: () => dataRepository.getEvaluationMode(),
        getEvaluationMethodPreview: () => dataRepository.getEvaluationMethodPreview(),
        getEvaluationScoreCca: () => dataRepository.getEvaluationScoreCca(),
        getEvaluations: async (phase, method) => {
          const [result, refreshedTeam] = await Promise.all([
            dataRepository.getEvaluations(project.id, phase, method),
            dataRepository.getTeam(project.id),
          ]);
          if (evaluationProjectRef.current === project.id) setTeam(refreshedTeam);
          return result;
        },
        submitEvaluations: async (phase, entries) => {
          await dataRepository.submitEvaluations(project.id, phase, entries);
        },
        completeProject: async () => {
          const completed = await dataRepository.completeProject(project.id);
          setProjects((prev) => prev.map((p) => p.id === completed.id ? completed : p));
        },
        projects,
        project,
        setProjectId,
        addProject,
        deleteProject,
        lookupProject,
        joinProject,
        getJoinCode: (id) => dataRepository.getJoinCode(id),
        rotateJoinCode: (id) => dataRepository.rotateJoinCode(id),
        markProjectDone,
        kickMember,
        setViceLeader,
        team: liveTeam,
        transferLeadership,
        updateMyProfile,
        isShortTerm: isShortTermProject(project),
        folders,
        files,
        deleteWorkspaceFile: async (id) => { await dataRepository.deleteWorkspaceFile(id); await refreshFiles(); },
        moveWorkspaceFile: async (id, folderId) => { await dataRepository.moveWorkspaceFile(id, folderId); await refreshFiles(); },
        // 여러 파일을 한 번에: 하나씩 옮기고 목록은 마지막에 한 번만 다시 받는다.
        moveWorkspaceFiles: async (ids, folderId) => {
          let failed = 0;
          for (const id of ids) { try { await dataRepository.moveWorkspaceFile(id, folderId); } catch { failed++; } }
          await refreshFiles();
          return failed;
        },
        moveWorkspaceFolder: async (id, parentId) => { await dataRepository.moveWorkspaceFolder(id, parentId); await refreshFolders(); },
        // 끌어 놓자마자 화면 순서를 먼저 바꾸고(기다리지 않게), 저장에 실패하면 서버 순서로 되돌린다.
        reorderWorkspaceItems: async (kind, ids) => {
          const order = new Map(ids.map((id, i) => [id, i + 1]));
          if (kind === "folder") setFolders((prev) => prev.map((f) => (order.has(f.id) ? { ...f, sortOrder: order.get(f.id) } : f)));
          else setFiles((prev) => prev.map((f) => (order.has(f.id) ? { ...f, sortOrder: order.get(f.id) } : f)));
          try { await dataRepository.reorderWorkspaceItems(kind, ids); }
          finally { await (kind === "folder" ? refreshFolders() : refreshFiles()); }
        },
        deleteWorkspaceFolder: async (id) => { await dataRepository.deleteWorkspaceFolder(id); await refreshFolders(); },
        pendingWorkspaceCleanup: () => dataRepository.pendingWorkspaceCleanup(project.id),
        cleanupWorkspaceFiles: () => dataRepository.cleanupWorkspaceFiles(project.id),
        addFolder,
        uploadWorkspaceFile,
        promoteFileVersion,
        // Unused since the pdf-workspace-search merge — see the type declaration above.
        indexFileVersion: async (version) => {
          const blob = await dataRepository.downloadFileVersion(version.id);
          const { extractWorkspaceText } = await import("../lib/extractWorkspaceText");
          const result = await extractWorkspaceText(new File([blob], version.originalName ?? "file", { type: version.mimeType }));
          await dataRepository.setFileVersionText(version.id, result);
          await refreshFiles();
        },
        setFileTags: async (fileId, tags) => { await dataRepository.setFileTags(fileId, tags); await refreshFiles(); },
        pinFileVersion,
        downloadFileVersion: (versionId) => dataRepository.downloadFileVersion(versionId),
        setFileCommentReaction: async (commentId, emoji, active) => {
          if (!currentMember) throw new Error("프로젝트 참여자만 반응할 수 있습니다.");
          await dataRepository.setFileCommentReaction(commentId, currentMember.id, emoji, active);
          await refreshFiles();
        },
        addFileComment,
        setFileCommentResolved,
        tasks,
        addTask,
        moveTask,
        updateTaskDetails,
        updateTaskFiles,
        deleteTask,
        addTaskChecklistItem,
        toggleTaskChecklistItem,
        setTaskChecklistAssignee,
        setTaskHelper,
        setTaskFile,
        deleteTaskChecklistItem,
        addTaskComment,
        rejectTaskReview,
        toggleTaskCommentReaction,
        toggleTaskTeamSchedule,
        toggleTaskPersonalSchedule,
        scheduleEvents,
        addScheduleEvent,
        updateScheduleEvent,
        removeScheduleEvent,
        chatUnread,
        chatUnreadTotal,
        unreadMentions,
        chatHistoryLoaded,
        chatMessages,
        sendChatMessage,
        chatGroups,
        createChatGroup,
        addChatGroupMembers,
        chatToolEvents,
        createChatTool,
        actChatTool,
        toggleChatReaction,
        markChannelMessagesRead,
        tasksUnread,
        scheduleUnread,
        workspaceUnread,
        newTasks,
        newScheduleEvents,
        newFiles,
        markSectionViewed,
        currentMember,
        isLeader,
        isViceLeader,
        isManager,
        loading,
        onlineMemberStates,
        viewedMemberId,
        profileSection,
        openMemberProfile: (memberId, section) => { setProfileSection(section ?? null); setViewedMemberId(memberId); },
        closeMemberProfile: () => setViewedMemberId(null),
        fetchCampusNotices: (params) => dataRepository.fetchCampusNotices(params),
        listScrappedNotices: () => dataRepository.listScrappedNotices(),
        toggleScrapNotice: (notice) => dataRepository.toggleScrapNotice(notice),
      }}
    >
      {children}
      <UnreadNotifier />
    </ProjectContext.Provider>
  );
}

export function useProject() {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error("useProject must be used within a ProjectProvider");
  return ctx;
}

// 프로젝트가 없을 수도 있는 화면(프로젝트 없는 첫 화면의 게시판·캠퍼스 소식 등)용: 프로젝트 데이터가 없으면 null.
export function useOptionalProject() {
  return useContext(ProjectContext);
}
