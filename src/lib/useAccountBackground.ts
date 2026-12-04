import { useEffect, useState, type CSSProperties } from "react";
import { useOptionalProject } from "../context/ProjectContext";
import { usePerformanceMode } from "./performancePreferences";
import { saveAdaptiveDark, useThemeMode } from "./themePreferences";
import {
  backgroundIsDark,
  backgroundLuminance,
  customBgNeedsLightText,
  darkGlassWantsDarkText,
  glassWantsLightText,
  luminanceOfCss,
} from "./backgroundLuminance";
import { useStillUrl } from "./useStillUrl";

// Shared by every top-level page shell (Layout in App.tsx, Home.tsx) so the
// signed-in account's background/glass-intensity choice — set in the
// profile editor (ProfileModal.tsx) — applies everywhere, not just inside
// the Sidebar-wrapped pages.
export function useAccountBackground() {
  // 프로젝트가 없는 화면에서도 쓰므로(게시판 등) 팀원 정보가 없으면 기본 배경.
  const currentMember = useOptionalProject()?.currentMember ?? null;
  const [performanceMode] = usePerformanceMode();
  const [themeMode, , isDark] = useThemeMode();
  const backgroundImage = useStillUrl(currentMember?.backgroundImageUrl); // GIF frozen unless 고급 mode
  const hasCustomBackground = !!(currentMember?.backgroundImageUrl || currentMember?.backgroundGradient || currentMember?.backgroundColor);
  const needsBackgroundFilter = !!(currentMember?.backgroundImageUrl || currentMember?.backgroundGradient);
  const backgroundBlur = Math.min(40, Math.max(0, currentMember?.glassBlur ?? 2));

  // 단색·그라데이션은 동기 계산이 가능해 첫 렌더부터 바로 글자 대비를 맞춘다. 사진 배경만 비동기로 잰다.
  const syncLum = currentMember?.backgroundImageUrl
    ? null
    : currentMember?.backgroundGradient
      ? luminanceOfCss(currentMember.backgroundGradient)
      : currentMember?.backgroundColor
        ? luminanceOfCss(currentMember.backgroundColor)
        : null;
  const [imageLum, setImageLum] = useState<number | null>(null);

  // 배경 밝기를 모든 테마 모드에서 잰다: 적응형 전환뿐 아니라 다크·라이트 모드에서도 커스텀 배경 위 글자·반투명 창 대비를 맞춘다.
  const glassOpacity = currentMember?.glassOpacity ?? 32;
  useEffect(() => {
    let active = true;
    const alpha = glassOpacity / 100;
    if (!currentMember?.backgroundImageUrl) {
      setImageLum(null);
      const lum = syncLum ?? 0.93;
      saveAdaptiveDark(
        backgroundIsDark(lum),
        glassWantsLightText(lum, alpha),
        hasCustomBackground && darkGlassWantsDarkText(lum, alpha),
      );
      return () => { active = false; };
    }
    void backgroundLuminance({ imageUrl: currentMember.backgroundImageUrl }).then((lum) => {
      if (!active) return;
      setImageLum(lum);
      if (lum !== null) {
        saveAdaptiveDark(
          backgroundIsDark(lum),
          glassWantsLightText(lum, alpha),
          darkGlassWantsDarkText(lum, alpha),
        );
      }
    });
    return () => { active = false; };
  }, [themeMode, hasCustomBackground, syncLum, currentMember?.backgroundImageUrl, glassOpacity]);

  const effectiveCustomLum = currentMember?.backgroundImageUrl ? imageLum : syncLum;
  // 커스텀 배경 위에 카드 없이 바로 올라가는 글자(제목·부제·메뉴 등)의 극성:
  // 사진 휘도를 아직 읽지 못했거나 CORS로 못 읽는 경우에도 사진 위에는 어두운 막이 깔리므로 흰 글자+그림자("dark")가 안전하다.
  const customBgTone: "dark" | "light" | undefined = hasCustomBackground
    ? effectiveCustomLum === null || customBgNeedsLightText(effectiveCustomLum)
      ? "dark"
      : "light"
    : undefined;

  // Priority: custom background image > gradient preset > solid color preset > default.
  // A dark overlay is blended into the image so the glass cards above it stay legible.
  const backgroundStyle = currentMember?.backgroundImageUrl && backgroundImage
    ? {
        backgroundImage: `linear-gradient(rgba(15,18,53,0.28), rgba(15,18,53,0.28)), url(${backgroundImage})`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }
    : currentMember?.backgroundGradient
      ? { background: currentMember.backgroundGradient }
      : currentMember?.backgroundColor
        ? { background: currentMember.backgroundColor }
        : { background: "var(--background)" };

  // Blur the stationary background once. Translucent cards reveal that
  // result without re-filtering scrolling content behind every panel.
  //
  // Deliberately does NOT redeclare `--card` here (only `--card-glass`).
  // `--card` is a widely shared variable used by dozens of surfaces that
  // were never designed to be translucent (avatar rings, badges, unconverted
  // modals in other pages) — earlier this override made every one of those
  // pick up the account's transparency too, which read as "readability
  // dropped in a bunch of places" once someone picked a low opacity. Only
  // the ~20 surfaces explicitly wired to --card-glass should follow the
  // account's slider; everything else stays index.css's opaque --card.
  const glassStyle = {
    "--glass-alpha": String((currentMember?.glassOpacity ?? 32) / 100),
    "--panel-blur-px": `${backgroundBlur}px`,
    // Re-declare here so the account opacity resolves in this scope.
    "--card-glass": isDark
      ? "rgba(25, 29, 39, var(--glass-alpha))"
      : "rgba(255, 255, 255, var(--glass-alpha))",
    "--panel-blur": "none",
  } as CSSProperties;

  // Same idea for borders (dashed empty-state boxes, divider lines) — these
  // don't inherit like text-shadow does, so callers apply this directly
  // where a border/line is drawn without a card behind it.
  const lineSafeStyle: CSSProperties = hasCustomBackground
    ? { filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.3))" }
    : {};

  return {
    backgroundStyle: {
      ...backgroundStyle,
      filter: performanceMode !== "performance" && needsBackgroundFilter && backgroundBlur > 0
        ? `blur(${backgroundBlur}px)`
        : "none",
    },
    glassStyle, hasCustomBackground, lineSafeStyle, customBgTone,
  };
}
