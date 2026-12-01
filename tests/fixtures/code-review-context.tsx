// 코드 리뷰 미리보기용 useProject: 화면이 쓰는 프로젝트·팀장 여부만 준다. ?member=1 이면 팀원, ?done=1 이면 종료된 프로젝트.
const params = new URLSearchParams(location.search);
const value = {
  project: { id: "fixture-project", name: "캡스톤 디자인 3조", status: params.has("done") ? "done" : "active" },
  isManager: !params.has("member"),
};

export function useProject() {
  return value;
}
