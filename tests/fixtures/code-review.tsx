import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import CodeReview from "../../src/components/CodeReview";
import "../../src/index.css";

// 워크스페이스 코드 리뷰 화면 미리보기(가짜 깃허브 데이터). 옵션은 code-review-api.ts 맨 위 참고.
const router = createBrowserRouter([
  { path: "/workspace", element: <div style={{ padding: 40 }}>(미리보기) 여기는 파일 탐색기 자리입니다. <a href="/tests/fixtures/code-review.html?view=review">코드 리뷰로 돌아가기</a></div> },
  { path: "*", element: <div style={{ minHeight: "100vh", background: "var(--background)" }}><CodeReview /></div> },
]);

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
