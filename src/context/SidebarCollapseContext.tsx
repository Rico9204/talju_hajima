import { createContext, useContext } from "react";

// 왼쪽 메뉴(Sidebar)를 잠시 접는 상태. Layout이 들고 있고, 코드 리뷰처럼 넓은 화면이 필요한 곳에서 버튼으로 바꾼다.
// 넓은 화면(md 이상)에서만 접힌다. 좁은 화면은 원래대로 햄버거 버튼으로 연다.
// Layout 밖(미리보기 등)에서는 접을 수 없는 기본값을 쓴다.
export interface SidebarCollapse {
  collapsed: boolean;
  available: boolean;
  setCollapsed: (collapsed: boolean) => void;
}

export const SidebarCollapseContext = createContext<SidebarCollapse>({ collapsed: false, available: false, setCollapsed: () => {} });

export function useSidebarCollapse(): SidebarCollapse {
  return useContext(SidebarCollapseContext);
}
