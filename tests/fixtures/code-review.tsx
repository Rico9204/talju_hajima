import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import CodeReview from "../../src/components/CodeReview";
import { SidebarCollapseContext } from "../../src/context/SidebarCollapseContext";
import "../../src/index.css";

// 워크스페이스 코드 리뷰 화면 미리보기(가짜 깃허브 데이터). 옵션은 code-review-api.ts 맨 위 참고.
// 왼쪽 회색 칸은 앱의 메뉴(Sidebar) 자리다. "메뉴 접기" 버튼으로 접히는지 볼 수 있다(넓은 화면에서만).
function WithSidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const value = useMemo(() => ({ collapsed, available: true, setCollapsed }), [collapsed]);
  return (
    <div style={{ minHeight: "100vh", background: "var(--background)" }} className="flex">
      <aside className={`${collapsed ? "md:hidden" : "md:flex"} hidden w-60 shrink-0 p-4 text-sm items-start`} style={{ color: "var(--muted-foreground)", borderRight: "1px dashed var(--border)" }}>
        (미리보기) 앱 메뉴 자리
      </aside>
      <main className="flex-1 min-w-0">
        <SidebarCollapseContext.Provider value={value}><CodeReview /></SidebarCollapseContext.Provider>
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  { path: "/workspace", element: <div style={{ padding: 40 }}>(미리보기) 여기는 파일 탐색기 자리입니다. <a href="/tests/fixtures/code-review.html?view=review">코드 리뷰로 돌아가기</a></div> },
  { path: "*", element: <WithSidebar /> },
]);

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
