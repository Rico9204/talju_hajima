import type { AppNotification, GithubNotificationInfo } from "../api/types";

// 코드 리뷰 알림(kind "github")을 알림 종·운영체제 알림에 보여 줄 문장과, 누르면 갈 주소로.

export function githubHeadline(info: GithubNotificationInfo): string {
  const who = info.actor;
  switch (info.event) {
    case "review_requested": return `${who}님이 리뷰를 요청했어요`;
    case "review_submitted": return `${who}님이 내 PR에 리뷰를 남겼어요`;
    case "comment": return `${who}님이 리뷰 대화에 답글을 달았어요`;
    case "mention": return `${who}님이 나를 언급했어요`;
    default: return `${who}님의 코드 리뷰 소식`;
  }
}

// 그 PR의 리뷰 화면. 다른 프로젝트 알림이면 ?project=로 그 프로젝트로 바꾼다(ProjectContext).
export function githubNotificationPath(info: GithubNotificationInfo): string {
  const params = new URLSearchParams({ view: "review", repo: String(info.repoId), pr: String(info.prNumber), project: info.projectId });
  return `/workspace?${params}`;
}

export const isGithubNotification = (n: AppNotification): n is AppNotification & { github: GithubNotificationInfo } => n.kind === "github" && !!n.github;
