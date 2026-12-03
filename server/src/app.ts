import "reflect-metadata";
import { Module, ValidationPipe, type DynamicModule, type INestApplication } from "@nestjs/common";
import { APP_INTERCEPTOR, NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AdminController } from "./admin.js";
import { AccountController, WithdrawalPurger } from "./account.js";
import { NotificationsController } from "./notifications.js";
import { AuditController } from "./audit.js";
import { AuditInterceptor, AuditService } from "./auditlog.js";
import { CodeRunController, CodeRunService, type CodeRunnerSettings } from "./coderun.js";
import { AnnouncementsController } from "./announcements.js";
import { WithdrawnAccounts } from "./withdrawn.js";
import { AuthController, AuthGuard, AuthLimits, ClientAddress, MailSettings, SessionCookie, TokenService } from "./auth.js";
import { Mailer } from "./mail.js";
import { validationException } from "./validation.js";
import { MajorsController, MajorsService } from "./majors.js";
import { BoardController } from "./board.js";
import { CampusController } from "./campus.js";
import { ChatController } from "./chat.js";
import { Db } from "./db.js";
import { ApiErrorFilter } from "./errors.js";
import { OnlyofficeController, OnlyofficeService, registerOnlyofficeProxy, type OnlyofficeSettings } from "./onlyoffice.js";
import { HealthController, ProjectsController } from "./projects.js";
import { PushController, PushSender, type PushSend, type VapidKeys } from "./push.js";
import { RealtimeHub } from "./realtime.js";
import { FileStore, StorageController, StorageUrls, registerFileRoutes } from "./storage.js";
import { TasksController } from "./tasks.js";
import { KudosController } from "./kudos.js";
import { WorkspaceController } from "./workspace.js";
import { GithubController, GithubService, registerGithubWebhookBody } from "./github.js";
import type { GithubSettings } from "./config.js";

export const JSON_LIMIT = "4mb";

export interface AppDeps {
  db: Db;
  jwtSecret: string;
  corsOrigins: string[];
  store: FileStore;
  publicBaseUrl: string; // 공개 파일 주소의 앞부분
  mailer: Mailer;
  appUrl: string; // 메일 링크가 가리킬 화면 주소
  odcloudApiKey?: string;
  majorsFetch?: typeof fetch;
  trustProxy?: number | boolean | string;
  trustVercelIp?: boolean; // Vercel이 넣는 X-Vercel-Forwarded-For를 사용자 IP로(로그인·가입 제한)
  authLimits?: AuthLimits; // 테스트에서 작은 한도를 넣을 때만
  cookieSameSite?: "lax" | "strict" | "none"; // 리프레시 토큰 쿠키(기본 lax)
  cookieSecure?: boolean; // https에서만 보내기(운영)
  vapid?: VapidKeys; // 웹 푸시 키. 없으면 브라우저를 닫았을 때의 알림을 보내지 않는다
  pushSend?: PushSend; // 테스트에서 실제 푸시 서비스 대신
  onlyoffice?: OnlyofficeSettings; // 오피스 편집(문서 서버). 없으면 기능이 꺼진다
  onlyofficeFetch?: typeof fetch; // 테스트에서 문서 서버 대신
  codeRunner?: CodeRunnerSettings; // C·Java 코드 실행(Docker). 없으면 꺼진다
  github?: GithubSettings; // 깃허브 연동(코드 리뷰). 없으면 꺼진다
  githubFetch?: typeof fetch; // 테스트에서 깃허브 API 대신
}

@Module({})
class AppModule {
  static register(deps: AppDeps, urls: StorageUrls, tokens: TokenService, hub: RealtimeHub, push: PushSender, office: OnlyofficeService, github: GithubService): DynamicModule {
    const withdrawn = new WithdrawnAccounts(deps.db);
    const audit = new AuditService(deps.db, new ClientAddress(deps.trustVercelIp)); // 접속·업로드·삭제 감사 기록
    return {
      module: AppModule,
      controllers: [
        HealthController, AuthController, AccountController, CodeRunController, ProjectsController, AdminController, ChatController, WorkspaceController, AnnouncementsController, NotificationsController, AuditController, TasksController, KudosController, BoardController, MajorsController, CampusController, PushController, OnlyofficeController, GithubController,
        StorageController,
      ],
      providers: [
        { provide: Db, useValue: deps.db },
        { provide: TokenService, useValue: tokens },
        { provide: CodeRunService, useValue: new CodeRunService(deps.codeRunner) },
        { provide: WithdrawnAccounts, useValue: withdrawn },
        { provide: AuditService, useValue: audit },
        { provide: APP_INTERCEPTOR, useValue: new AuditInterceptor(audit) },
        { provide: WithdrawalPurger, useValue: new WithdrawalPurger(deps.db, deps.store, withdrawn) }, // 유예 기간이 지난 탈퇴 계정 자동 삭제
        { provide: RealtimeHub, useValue: hub }, // app.close() 때 onModuleDestroy로 연결·알림 수신을 정리
        { provide: PushSender, useValue: push },
        { provide: OnlyofficeService, useValue: office },
        { provide: GithubService, useValue: github },
        { provide: AuthLimits, useValue: deps.authLimits ?? new AuthLimits() },
        { provide: ClientAddress, useValue: new ClientAddress(deps.trustVercelIp) },
        { provide: FileStore, useValue: deps.store },
        { provide: Mailer, useValue: deps.mailer },
        { provide: MailSettings, useValue: new MailSettings(deps.appUrl) },
        { provide: SessionCookie, useValue: new SessionCookie(deps.corsOrigins, deps.cookieSameSite, deps.cookieSecure) },
        { provide: MajorsService, useValue: new MajorsService(deps.odcloudApiKey, deps.majorsFetch) },
        { provide: StorageUrls, useValue: urls },
        AuthGuard,
      ],
    };
  }
}

// main.ts와 테스트가 같은 조립 과정을 쓴다(테스트는 DB·파일 저장소만 바꿔 끼운다).
export async function createApp(deps: AppDeps): Promise<INestApplication> {
  const urls = new StorageUrls(deps.publicBaseUrl, deps.jwtSecret);
  const tokens = new TokenService(deps.jwtSecret);
  const hub = new RealtimeHub(deps.db, tokens, deps.corsOrigins);
  const push = new PushSender(deps.db, deps.vapid, deps.pushSend);
  const office = new OnlyofficeService(deps.db, deps.store, deps.onlyoffice, deps.jwtSecret, deps.onlyofficeFetch);
  const github = new GithubService(deps.db, deps.github, deps.jwtSecret, deps.appUrl, deps.corsOrigins, hub, deps.githubFetch);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(deps, urls, tokens, hub, push, office, github), { logger: ["error", "warn", "log"] });
  // 깃허브 웹훅은 서명 확인에 원래 바이트가 필요해서 JSON 파서보다 먼저 본문을 따로 받는다.
  registerGithubWebhookBody(app.getHttpAdapter().getInstance());
  // JSON 요청 한도: 기본 100KB는 게시글 본문(10만 자)·문서 검색 텍스트(20만 자, 한글이면 약 600KB)보다 작아 "서버 오류"가 났다.
  // 파일은 JSON이 아니라 multipart(최대 50MB)로 받으므로 여기 한도와 무관하다.
  app.useBodyParser("json", { limit: JSON_LIMIT });
  await hub.start(app.getHttpServer()); // WebSocket /realtime
  await push.start();
  const http = app.getHttpAdapter().getInstance();
  http.disable("x-powered-by"); // 서버 종류를 응답 헤더로 알리지 않는다
  if (deps.trustProxy !== undefined) http.set("trust proxy", deps.trustProxy);
  // 공개 파일·서명 주소(/storage/v1/object/...)는 /api 밖, 로그인 없이(<img src>로 쓰이므로).
  registerFileRoutes(http, { db: deps.db, store: deps.store, urls });
  // 오피스 문서 서버 중계(/onlyoffice/…, /api 밖). 설정이 없으면 아무것도 붙이지 않는다.
  registerOnlyofficeProxy(http, app.getHttpServer(), deps.onlyoffice);
  app.setGlobalPrefix("api");
  // 공유 브랜치의 전역 검증을 옮기되, 정의하지 않은 필드는 조용히 버리지 않고 거부한다.
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, exceptionFactory: validationException }));
  app.useGlobalFilters(new ApiErrorFilter());
  // credentials: 리프레시 토큰 쿠키를 허용된 화면 출처에만 주고받는다.
  app.enableCors({ origin: deps.corsOrigins, credentials: true });
  return app;
}
