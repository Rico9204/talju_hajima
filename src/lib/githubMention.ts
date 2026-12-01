// 리뷰·답글 입력창의 @멘션 자동완성(깃허브 아이디). 커서 바로 앞의 "@글자"를 찾고, 고른 아이디로 바꾼다.

export interface MentionQuery { start: number; query: string } // start: "@"의 위치

// 커서 앞이 "@아이디일부"이고, @ 앞이 줄 처음이거나 공백·여는 괄호일 때만(이메일 주소 등은 제외).
export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(])@([A-Za-z0-9-]{0,39})$/.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

// "@일부"를 "@아이디 "로 바꾸고 새 커서 위치를 돌려준다.
export function applyMention(text: string, query: MentionQuery, caret: number, login: string): { text: string; caret: number } {
  const insert = `@${login} `;
  const after = text.slice(caret).replace(/^[A-Za-z0-9-]*/, ""); // 커서 뒤에 이어 붙은 글자도 아이디의 일부로 보고 바꾼다
  const next = text.slice(0, query.start) + insert + after.replace(/^ /, "");
  return { text: next, caret: query.start + insert.length };
}

export interface MentionCandidate { login: string; name?: string | null }

// 앞부분이 맞는 것 먼저, 그다음 아이디·이름 어디든 들어 있는 것. 같은 아이디는 한 번만.
export function filterMentionCandidates(candidates: MentionCandidate[], query: string, limit = 6): MentionCandidate[] {
  const q = query.toLowerCase();
  const seen = new Set<string>();
  const unique = candidates.filter((c) => { const k = c.login.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  const starts = unique.filter((c) => c.login.toLowerCase().startsWith(q) || (c.name ?? "").toLowerCase().startsWith(q));
  const contains = unique.filter((c) => !starts.includes(c) && (c.login.toLowerCase().includes(q) || (c.name ?? "").toLowerCase().includes(q)));
  return [...starts, ...contains].slice(0, limit);
}

// 줄 코멘트의 "제안 코드"(깃허브 suggestion 블록): 고른 줄의 지금 내용을 넣어 두면 고쳐 쓰기만 하면 된다.
export function suggestionBlock(lines: string[]): string {
  const fence = lines.some((l) => l.includes("```")) ? "````" : "```";
  return `${fence}suggestion\n${lines.join("\n")}\n${fence}`;
}
