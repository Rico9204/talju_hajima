import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
// 워크스페이스 코드 리뷰 화면 미리보기: 깃허브 앱·API 서버 없이 가짜 데이터(fixtures/code-review-api.ts)로 띄운다.
const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const server = await createServer({
  configFile: false, plugins: [react(), tailwindcss()],
  resolve: { alias: [
    { find: /^\.\.\/api$/, replacement: fixture("code-review-api.ts") },
    { find: /^\.\.\/context\/ProjectContext$/, replacement: fixture("code-review-context.tsx") },
  ] },
  server: { host: "127.0.0.1", port: 5185, strictPort: true },
});
await server.listen();
const base = "http://127.0.0.1:5185/tests/fixtures/code-review.html";
console.log(`코드 리뷰(팀장): ${base}?view=review`);
console.log(`팀원으로: ${base}?view=review&member=1 · 저장소 없음: &empty=1 · 깃허브 설정 없음: &off=1 · 종료된 프로젝트: &done=1 · 새 커밋 도착: &newcommit=1`);
console.log("계정 연결은 \"깃허브 계정 연결\" 버튼(가짜로 바로 연결됨), 저장소 이름을 */noapp 으로 적으면 앱 미설치 오류를 볼 수 있어요.");
