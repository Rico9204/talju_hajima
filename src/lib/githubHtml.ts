import { sanitizeBoardHtml } from "./boardHtml";

// 깃허브가 그린 본문 HTML(body_html: 리뷰·코멘트·PR 설명)을 화면에 그리기 전에 거른다.
// 깃허브 HTML이라도 사용자가 쓴 내용이므로 게시판과 같은 허용 목록(sanitizeBoardHtml)을 그대로 쓴다.
// 체크리스트의 <input type="checkbox">는 허용 목록에서 지워지므로, 먼저 ☑/☐ 글자로 바꿔 둔다.
export function sanitizeGithubHtml(raw: string): string {
  const doc = new DOMParser().parseFromString(raw, "text/html");
  for (const box of Array.from(doc.querySelectorAll('input[type="checkbox"]'))) {
    box.replaceWith(doc.createTextNode((box as HTMLInputElement).hasAttribute("checked") ? "☑ " : "☐ "));
  }
  return sanitizeBoardHtml(doc.body.innerHTML);
}
