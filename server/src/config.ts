import { readFileSync } from "node:fs";

// 환경변수 검사. 필수 값이 빠지거나 약하면 서버가 아예 뜨지 않는다 — 기본 비밀키·전체 허용 CORS로 조용히 도는 일이 없도록.
export interface ServerConfig {
  port: number;
  databaseUrl: string;
  jwtSecret: string; // 로그인 토큰 서명 키(서버만 안다)
  corsOrigins: string[];
  // 업로드한 파일을 두는 디렉터리(서버 디스크). 여러 대로 늘리면 S3 호환 저장소 구현으로 바꾼다(FileStore).
  storageDir: string;
  // 공개 파일(프로필 사진·게시판 첨부) 주소의 앞부분. 브라우저가 이 서버에 닿는 주소(예: https://api.example.com).
  // 게시판 첨부는 DB 검사(jsonb_urls_ok)가 https와 app_text_settings.storage_host 도메인을 요구한다.
  publicBaseUrl: string;
  // 메일(가입 확인·비밀번호 재설정). console = 서버 로그에 링크를 찍음(개발용), smtp = 실제 발송.
  mail: { transport: "console" } | { transport: "smtp"; smtpUrl: string; from: string };
  // 메일 링크가 가리킬 화면(프론트) 주소.
  appUrl: string;
  odcloudApiKey?: string;
  // 리버스 프록시 뒤에서 실제 접속 IP를 쓰기 위한 Express "trust proxy" 값(예: 1, "loopback").
  // 안 쓰면 모든 요청이 프록시 IP로 보여 로그인 실패 제한이 모든 사용자에게 한꺼번에 걸린다.
  trustProxy?: number | boolean | string;
  // Vercel 중계(vercel.json의 /api 전달) 뒤에서 X-Vercel-Forwarded-For를 사용자 IP로 쓴다. 안 쓰면 모든 사용자가 Vercel 주소
  // 몇 개로 보여 가입·로그인 제한이 사용자 전체에 합산된다. 위조 대비로 실제 연결 주소별 상한도 함께 건다(auth.ts AuthLimits).
  trustVercelIp: boolean;
  // 리프레시 토큰 쿠키. 화면과 서버가 다른 사이트면 none(자동으로 secure).
  cookieSameSite: "lax" | "strict" | "none";
  cookieSecure: boolean;
  // 웹 푸시(브라우저를 닫아도 알림) 키. 없으면 그 알림만 꺼진다. 공개키는 프런트의 VITE_VAPID_PUBLIC_KEY와 같은 값.
  vapid?: { publicKey: string; privateKey: string; subject: string };
  // 오피스 편집(OnlyOffice 문서 서버). ONLYOFFICE_URL과 ONLYOFFICE_JWT_SECRET이 있으면 켜진다.
  onlyoffice?: { url: string; jwtSecret: string; callbackBaseUrl: string };
  // C·C++·Java 코드 실행(일회용 Docker 컨테이너). CODE_RUNNER=docker 일 때만 켜진다(기본은 꺼짐).
  codeRunner: { enabled: boolean; images: { c?: string; cpp?: string; java?: string } };
  // 깃허브 연동(워크스페이스 코드 리뷰). GITHUB_APP_ID가 있으면 나머지 값도 모두 있어야 한다. 없으면 기능이 꺼진다.
  github?: GithubSettings;
}

export interface GithubSettings {
  appId: string;
  appSlug: string; // 설치 주소 https://github.com/apps/<slug>/installations/new
  clientId: string;
  clientSecret: string;
  privateKey: string; // 깃허브 앱의 개인 키(PEM)
  webhookSecret?: string; // 없으면 웹훅을 받지 않는다(화면은 1분마다 다시 읽는다)
  tokenKey: Buffer; // 사용자 토큰 암호화 키(32바이트)
}

function loadGithub(env: NodeJS.ProcessEnv): GithubSettings | undefined {
  const appId = env.GITHUB_APP_ID?.trim();
  if (!appId) return undefined;
  const keyPath = env.GITHUB_PRIVATE_KEY_PATH?.trim();
  const privateKey = keyPath ? readFileSync(keyPath, "utf8") : env.GITHUB_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  const settings = {
    appId, appSlug: env.GITHUB_APP_SLUG?.trim(), clientId: env.GITHUB_CLIENT_ID?.trim(), clientSecret: env.GITHUB_CLIENT_SECRET?.trim(), privateKey,
  };
  const missing = Object.entries({ GITHUB_APP_SLUG: settings.appSlug, GITHUB_CLIENT_ID: settings.clientId, GITHUB_CLIENT_SECRET: settings.clientSecret, "GITHUB_PRIVATE_KEY_PATH 또는 GITHUB_PRIVATE_KEY": privateKey, GITHUB_TOKEN_KEY: env.GITHUB_TOKEN_KEY?.trim() })
    .filter(([, value]) => !value).map(([key]) => key);
  if (missing.length > 0) throw new Error(`깃허브 연동에 필요한 환경변수가 없습니다: ${missing.join(", ")}`);
  const tokenKey = Buffer.from(env.GITHUB_TOKEN_KEY!.trim(), "base64");
  if (tokenKey.length !== 32) throw new Error("GITHUB_TOKEN_KEY는 32바이트를 base64로 적은 값이어야 합니다(예: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\").");
  return { appId, appSlug: settings.appSlug!, clientId: settings.clientId!, clientSecret: settings.clientSecret!, privateKey: privateKey!, webhookSecret: env.GITHUB_WEBHOOK_SECRET?.trim() || undefined, tokenKey };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const missing = ["DATABASE_URL", "JWT_SECRET"].filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`필수 환경변수가 없습니다: ${missing.join(", ")}`);
  if (env.JWT_SECRET!.length < 32) throw new Error("JWT_SECRET은 32자 이상의 임의 문자열이어야 합니다.");
  const corsOrigins = (env.CORS_ORIGIN ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
  if (env.NODE_ENV === "production" && corsOrigins.length === 0) {
    throw new Error("운영 환경에서는 CORS_ORIGIN(허용할 프론트 주소)을 반드시 지정해야 합니다.");
  }
  const production = env.NODE_ENV === "production";
  const transport = env.MAIL_TRANSPORT || (production ? "smtp" : "console");
  if (transport !== "console" && transport !== "smtp") throw new Error("MAIL_TRANSPORT는 console 또는 smtp 입니다.");
  if (production && transport !== "smtp") throw new Error("운영 환경에서는 MAIL_TRANSPORT=smtp 여야 합니다(가입 확인 메일).");
  if (transport === "smtp" && (!env.SMTP_URL || !env.MAIL_FROM)) throw new Error("smtp 메일에는 SMTP_URL과 MAIL_FROM이 필요합니다.");
  if (production && !env.APP_URL) throw new Error("운영 환경에서는 APP_URL(메일 링크가 가리킬 화면 주소)이 필요합니다.");
  const cookieSameSite = env.COOKIE_SAMESITE || "lax";
  if (cookieSameSite !== "lax" && cookieSameSite !== "strict" && cookieSameSite !== "none") throw new Error("COOKIE_SAMESITE는 lax, strict, none 중 하나입니다.");
  // 대시보드·.env에 붙여 넣으며 섞인 앞뒤 공백·줄바꿈 때문에 키가 달라지는 일이 흔해서 잘라 낸다.
  const vapidPublic = env.VAPID_PUBLIC_KEY?.trim();
  const vapidPrivate = env.VAPID_PRIVATE_KEY?.trim();
  if (!!vapidPublic !== !!vapidPrivate) throw new Error("웹 푸시에는 VAPID_PUBLIC_KEY와 VAPID_PRIVATE_KEY가 함께 필요합니다.");
  const onlyofficeUrl = env.ONLYOFFICE_URL?.trim().replace(/\/+$/, "");
  const onlyofficeSecret = env.ONLYOFFICE_JWT_SECRET?.trim();
  if (onlyofficeUrl && (!onlyofficeSecret || onlyofficeSecret.length < 32)) throw new Error("오피스 편집에는 32자 이상의 ONLYOFFICE_JWT_SECRET이 필요합니다(문서 서버의 JWT_SECRET과 같은 값).");
  const port = Number(env.PORT ?? 3000);
  return {
    port,
    storageDir: env.STORAGE_DIR || "./storage-data",
    publicBaseUrl: (env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ""),
    databaseUrl: env.DATABASE_URL!,
    jwtSecret: env.JWT_SECRET!,
    corsOrigins: corsOrigins.length > 0 ? corsOrigins : ["http://localhost:5173"],
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    trustVercelIp: env.TRUST_VERCEL_IP === "1" || env.TRUST_VERCEL_IP === "true",
    cookieSameSite,
    cookieSecure: production,
    mail: transport === "smtp" ? { transport, smtpUrl: env.SMTP_URL!, from: env.MAIL_FROM! } : { transport },
    appUrl: (env.APP_URL || "http://localhost:5173").replace(/\/+$/, ""),
    odcloudApiKey: env.ODCLOUD_API_KEY,
    onlyoffice: onlyofficeUrl && onlyofficeSecret ? {
      url: onlyofficeUrl, jwtSecret: onlyofficeSecret,
      callbackBaseUrl: (env.ONLYOFFICE_CALLBACK_BASE_URL?.trim() || env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ""),
    } : undefined,
    codeRunner: { enabled: env.CODE_RUNNER?.trim().toLowerCase() === "docker", images: { c: env.CODE_RUNNER_IMAGE_C?.trim() || undefined, cpp: env.CODE_RUNNER_IMAGE_CPP?.trim() || undefined, java: env.CODE_RUNNER_IMAGE_JAVA?.trim() || undefined } },
    github: loadGithub(env),
    vapid: vapidPublic && vapidPrivate ? { publicKey: vapidPublic, privateKey: vapidPrivate, subject: env.VAPID_SUBJECT?.trim() || "mailto:admin@example.com" } : undefined,
  };
}

function parseTrustProxy(value: string | undefined): number | boolean | string | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value); // 앞에 있는 프록시 수
  if (value === "true" || value === "false") return value === "true";
  return value; // "loopback", "10.0.0.0/8" 같은 신뢰할 주소
}
