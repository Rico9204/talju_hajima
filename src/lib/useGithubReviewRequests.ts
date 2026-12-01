import { useEffect, useState } from "react";
import { dataRepository } from "../api";
import { isReviewRequestedFrom } from "./githubReview";

// 이 프로젝트에 연결한 저장소들의 열린 PR 중 "내게 리뷰가 요청된" 수. 워크스페이스의 "🔀 코드 리뷰" 버튼 배지에 쓴다.
// 깃허브 연동이 꺼져 있거나 계정을 연결하지 않았으면 0. 실패해도 조용히 0(배지는 보조 정보).
// 웹훅이 오면 다시 센다. 저장소는 프로젝트당 5개까지라 요청은 많아야 몇 개다.
export function useGithubReviewRequests(projectId: string | null | undefined): number {
  const [count, setCount] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    (async () => {
      const status = await dataRepository.getGithubStatus();
      const login = status.account?.login ?? null;
      if (!status.enabled || !login) return 0;
      const repos = await dataRepository.listGithubRepos(projectId);
      const lists = await Promise.all(repos.map((r) => dataRepository.listGithubPulls(projectId, r.id, "open").catch(() => [])));
      return lists.flat().filter((p) => isReviewRequestedFrom(p, login)).length;
    })().then((n) => { if (active) setCount(n); }).catch(() => { if (active) setCount(0); });
    return () => { active = false; };
  }, [projectId, tick]);

  useEffect(() => {
    if (!projectId) return;
    return dataRepository.subscribeToGithub(projectId, () => setTick((t) => t + 1));
  }, [projectId]);

  return count;
}
