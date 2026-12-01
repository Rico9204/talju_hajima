import type { GithubPull, GithubReview } from "../api/types";

// 코드 리뷰 화면에서 쓰는 PR 상태 계산(깃허브 화면과 같은 규칙).

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// 지금 내게 리뷰가 요청돼 있는지(리뷰를 올리면 깃허브가 요청 목록에서 빼므로 "아직 안 한 리뷰"다)
export function isReviewRequestedFrom(pull: Pick<GithubPull, "requestedReviewers" | "state">, login: string | null): boolean {
  return pull.state === "open" && !!login && pull.requestedReviewers.some((r) => same(r, login));
}

export function isAuthoredBy(pull: Pick<GithubPull, "user">, login: string | null): boolean {
  return same(pull.user?.login, login);
}

export interface ReviewSummary { approved: string[]; changesRequested: string[]; commented: string[]; pending: string[] }

// 리뷰어별 최신 결정: 승인·변경 요청은 나중 것이 이기고, 코멘트만 남긴 사람은 결정이 없을 때만 "코멘트",
// 취소(DISMISSED)되면 그 사람의 결정은 사라진다. 다시 리뷰가 요청된 사람(requestedReviewers)은 "대기"로 본다.
// 작성자 본인의 리뷰(자기 PR에 단 코멘트)는 세지 않는다.
export function summarizeReviews(reviews: GithubReview[], requestedReviewers: string[], author: string | null): ReviewSummary {
  const latest = new Map<string, { login: string; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" }>();
  const ordered = [...reviews].sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
  for (const r of ordered) {
    const login = r.user?.login;
    if (!login || same(login, author)) continue;
    const key = login.toLowerCase();
    if (r.state === "DISMISSED") latest.delete(key);
    else if (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED") latest.set(key, { login, state: r.state });
    else if (r.state === "COMMENTED" && !latest.has(key)) latest.set(key, { login, state: "COMMENTED" });
  }
  const pending: string[] = [];
  for (const login of requestedReviewers) {
    latest.delete(login.toLowerCase());
    pending.push(login);
  }
  const pick = (state: string) => [...latest.values()].filter((v) => v.state === state).map((v) => v.login);
  return { approved: pick("APPROVED"), changesRequested: pick("CHANGES_REQUESTED"), commented: pick("COMMENTED"), pending };
}

export type MergeTone = "ok" | "warn" | "bad" | "muted";

// 깃허브 mergeable_state를 사람이 읽을 말로. 모르는 값·아직 계산 전이면 null(표시하지 않음).
export function mergeStateInfo(state: string | null, draft = false): { label: string; detail: string; tone: MergeTone } | null {
  switch (state) {
    case "clean": return { label: "병합 가능", detail: "충돌이 없고 필요한 조건을 모두 채웠어요.", tone: "ok" };
    case "has_hooks": return { label: "병합 가능", detail: "충돌이 없어요.", tone: "ok" };
    case "unstable": return { label: "검사 실패", detail: "충돌은 없지만 통과하지 못한 검사(CI)가 있어요.", tone: "warn" };
    case "blocked": return { label: "병합 대기", detail: "필요한 승인이나 검사가 아직 채워지지 않았어요.", tone: "warn" };
    case "behind": return { label: "기준 브랜치보다 뒤처짐", detail: "기준 브랜치의 새 커밋을 먼저 받아야 해요.", tone: "warn" };
    case "dirty": return { label: "충돌 있음", detail: "기준 브랜치와 충돌이 있어요. 작성자가 충돌을 해결해야 병합할 수 있어요.", tone: "bad" };
    case "draft": return { label: "초안", detail: "작성자가 아직 리뷰 준비가 안 됐다고 표시했어요.", tone: "muted" };
    default: return draft ? { label: "초안", detail: "작성자가 아직 리뷰 준비가 안 됐다고 표시했어요.", tone: "muted" } : null;
  }
}
