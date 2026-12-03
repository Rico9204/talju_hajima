import {
  BadGatewayException, BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException,
  HttpStatus, Logger, NotFoundException, Param, ParseIntPipe, Post, Query as QueryParam, Req, Res, ServiceUnavailableException, UseGuards,
} from "@nestjs/common";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, ValidateNested } from "class-validator";
import type { Express, Request, Response } from "express";
import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, randomBytes, timingSafeEqual, type KeyObject } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { AuthGuard, UserId } from "./auth.js";
import type { GithubSettings } from "./config.js";
import { Db, scalarJson, selectJson, selectOneJson } from "./db.js";
import { RealtimeHub } from "./realtime.js";

// ── 깃허브 연동(워크스페이스 코드 리뷰) ──
// 깃허브 앱 하나로 두 가지 토큰을 쓴다.
//  * 설치 토큰(앱이 저장소에 설치돼 있으면 서버가 만든다): PR 목록·변경 내용·코멘트 읽기. 깃허브 계정을 연결하지 않은 팀원도 볼 수 있다.
//  * 사용자 토큰(각자 "깃허브 계정 연결"로 받는다): 리뷰·답글 쓰기. 깃허브에 그 사람 이름으로 올라간다.
// 저장소 연결은 팀장·부팀장이 하고, 연결하는 사람의 깃허브 계정으로 그 저장소에 접근할 수 있어야 한다
// (앱이 설치된 남의 비공개 저장소를 이름만 알고 연결하지 못하게).
// PR·리뷰 내용은 DB에 저장하지 않는다(깃허브가 원본). 권한은 DB가 정한다(연결 목록 읽기 = 팀원, 연결·해제 = 팀장·부팀장).

const API = "https://api.github.com";
const WEB = "https://github.com";
const USER_AGENT = "talju-code-review"; // 깃허브는 User-Agent를 요구한다(개인 정보는 넣지 않는다)
const TIMEOUT_MS = 15_000;
const MAX_FILES = 300; // PR 하나에서 불러올 파일 수(깃허브 한 쪽에 100개씩)
// 본문을 깃허브가 그린 HTML(body_html)로도 받는다(마크다운·코드 블록·체크리스트). 화면은 허용 목록으로 걸러서 그린다(sanitizeGithubHtml).
const FULL_BODY = "application/vnd.github.full+json";
const htmlOf = (item: any): string | null => (typeof item?.body_html === "string" && item.body_html.trim() ? item.body_html : null);
export const GITHUB_TOPIC = (projectId: string) => `github:${projectId}`;

export class GithubApiError extends Error {
  constructor(readonly status: number, message: string, readonly rateLimited = false) { super(message); }
}

const notConnected = (message = "깃허브 계정을 먼저 연결해 주세요.") => new ConflictException({ message, code: "github_not_connected" });

// "owner/repo", "https://github.com/owner/repo(.git)(/...)" 모두 받는다.
export function parseRepoInput(input: string): { owner: string; repo: string } | null {
  const text = input.trim().replace(/^git@github\.com:/i, "https://github.com/");
  const match = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:[/?#].*)?$/i.exec(text);
  if (!match || match[2] === "." || match[2] === "..") return null;
  return { owner: match[1], repo: match[2] };
}

const MAX_FILE_BYTES = 1024 * 1024; // 펼쳐 볼 파일 크기 상한(깃허브 contents API가 본문을 함께 주는 한도와 같다)
const MAX_BRANCHES = 300;

// 저장소 안 파일 경로를 깃허브 API 주소 조각으로. 조각마다 인코딩하고, "."·".."·빈 조각·역슬래시·제어 문자는 거절한다.
// (".."가 주소에 남으면 fetch가 경로를 정리하면서 /repos/o/r/contents 밖의 다른 API를 설치 토큰으로 부르게 된다.)
export function encodeRepoPath(path: string): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > 1000) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(path)) return null;
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return parts.map(encodeURIComponent).join("/");
}

// 같은 저장소의 브랜치 이름(git check-ref-format 규칙). ":"(다른 사람의 포크 브랜치 "owner:branch")는 받지 않는다.
export function isBranchName(name: unknown): name is string {
  if (typeof name !== "string" || name.length === 0 || name.length > 255) return false;
  if (/[\u0000- \u007f~^:?*[\\]/.test(name)) return false;
  if (name.startsWith("/") || name.startsWith("-") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{") || name === "@") return false;
  return !name.split("/").some((part) => part.startsWith("."));
}

const isLogin = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(value);

interface TokenGrant { access_token: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number }
interface AccountRow { github_user_id: number; login: string; access_token_enc: string; access_expires_at: string | null; refresh_token_enc: string | null; refresh_expires_at: string | null }
interface RepoRow { id: number; project_id: string; owner: string; repo: string; installation_id: number }

/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (u: any) => (u ? { login: String(u.login), avatarUrl: String(u.avatar_url ?? ""), htmlUrl: String(u.html_url ?? "") } : null);
const mapPull = (p: any) => ({
  number: p.number, title: p.title, state: p.state, draft: !!p.draft, merged: !!(p.merged || p.merged_at), user: user(p.user),
  createdAt: p.created_at, updatedAt: p.updated_at, htmlUrl: p.html_url, headRef: p.head?.ref ?? "", baseRef: p.base?.ref ?? "",
  requestedReviewers: (p.requested_reviewers ?? []).map((r: any) => String(r.login)),
});

export class GithubService {
  private readonly appKey: KeyObject | null;
  private readonly stateKey: Uint8Array;
  private readonly installationTokens = new Map<number, { token: string; expiresAt: number }>();
  private readonly logger = new Logger("Github");

  constructor(private readonly db: Db, readonly settings: GithubSettings | undefined, jwtSecret: string, private readonly appUrl: string,
    private readonly allowedOrigins: string[], private readonly hub: RealtimeHub | null, private readonly fetchFn: typeof fetch = fetch) {
    this.appKey = settings ? createPrivateKey(settings.privateKey) : null;
    this.stateKey = new TextEncoder().encode(`github-connect:${jwtSecret}`);
  }

  private require(): GithubSettings {
    if (!this.settings) throw new ServiceUnavailableException("깃허브 연동이 아직 설정되지 않았습니다. 운영자에게 문의해 주세요.");
    return this.settings;
  }

  get installUrl(): string | null { return this.settings ? `${WEB}/apps/${this.settings.appSlug}/installations/new` : null; }

  // ── 토큰 암호화(AES-256-GCM). "v1:" + base64(iv 12바이트 | 태그 16바이트 | 암호문) ──
  encrypt(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.require().tokenKey, iv);
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
  }

  decrypt(value: string): string {
    if (!value.startsWith("v1:")) throw new Error("알 수 없는 토큰 형식");
    const raw = Buffer.from(value.slice(3), "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.require().tokenKey, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  }

  // ── 깃허브 API 호출 ──
  private async call<T = any>(auth: string | null, method: string, path: string, body?: unknown, accept = "application/vnd.github+json"): Promise<T> {
    let response: globalThis.Response;
    try {
      response = await this.fetchFn(path.startsWith("http") ? path : `${API}${path}`, {
        method,
        headers: {
          accept, "x-github-api-version": "2022-11-28", "user-agent": USER_AGENT,
          ...(auth ? { authorization: auth } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn(`깃허브 연결 실패: ${error instanceof Error ? error.message : error}`);
      throw new BadGatewayException("깃허브에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
    const text = await response.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
      const rateLimited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
      // errors 항목은 문장(message)이 없고 { field, code }만 올 때도 있다(예: PR 만들기의 잘못된 head) → "field: head invalid"로 남긴다.
      const detail = [data?.message, ...(Array.isArray(data?.errors) ? data.errors.map((e: any) => (typeof e === "string" ? e : e?.message ?? (e?.field ? `field: ${e.field} ${e.code ?? ""}`.trim() : null))) : [])].filter(Boolean).join(" / ");
      throw new GithubApiError(response.status, detail, rateLimited);
    }
    return data as T;
  }

  // 깃허브 오류를 화면에 보여 줄 한국어 안내로.
  private translate(error: unknown, context: "read" | "write" = "read"): never {
    if (error instanceof HttpException) throw error;
    if (!(error instanceof GithubApiError)) throw error;
    if (error.rateLimited) throw new HttpException("깃허브 요청 한도를 넘었습니다. 잠시 후 다시 시도해 주세요.", HttpStatus.TOO_MANY_REQUESTS);
    if (error.status === 404) throw new NotFoundException("깃허브에서 찾을 수 없습니다. 저장소나 PR이 지워졌거나, 깃허브 앱의 접근 권한이 없을 수 있습니다.");
    if (error.status === 403) throw new ForbiddenException(context === "write" ? "깃허브에서 이 작업을 할 권한이 없습니다. 저장소 접근 권한을 확인해 주세요." : "깃허브 앱이 이 저장소를 읽을 권한이 없습니다.");
    if (error.status === 422) {
      const message = error.message.toLowerCase();
      if (message.includes("own pull request")) throw new BadRequestException("자기 PR은 승인하거나 변경을 요청할 수 없습니다. 코멘트로 남겨 주세요.");
      if (message.includes("part of the diff") || message.includes("could not be resolved")) throw new BadRequestException("코멘트를 단 줄이 지금의 PR 변경 내용에 없습니다. 새로 고친 뒤 다시 시도해 주세요.");
      if (message.includes("pending review")) throw new BadRequestException("깃허브에 제출하지 않은 리뷰(Pending)가 남아 있습니다. 깃허브에서 먼저 제출하거나 지워 주세요.");
      if (message.includes("pull request already exists")) throw new BadRequestException({ message: "이 브랜치로 만든 열린 PR이 이미 있습니다.", code: "github_pull_exists" });
      if (message.includes("no commits between")) throw new BadRequestException("두 브랜치 사이에 바뀐 커밋이 없습니다. 브랜치를 확인해 주세요.");
      if (message.includes("field: head") || message.includes("invalid head") || message.includes("head sha can't be blank")) throw new BadRequestException("비교할 브랜치를 찾을 수 없습니다. 깃허브에 브랜치를 푸시했는지 확인해 주세요.");
      if (message.includes("field: base") || message.includes("invalid base")) throw new BadRequestException("기준 브랜치를 찾을 수 없습니다.");
      if (message.includes("review cannot be requested from pull request author")) throw new BadRequestException("PR을 만든 사람에게는 리뷰를 요청할 수 없습니다.");
      if (message.includes("collaborators")) throw new BadRequestException("저장소 협업자(Collaborator)에게만 리뷰를 요청할 수 있습니다. 깃허브 저장소 설정에서 팀원을 협업자로 추가해 주세요.");
      throw new BadRequestException(`깃허브가 요청을 거절했습니다: ${error.message || "알 수 없는 이유"}`);
    }
    this.logger.warn(`깃허브 오류 ${error.status}: ${error.message}`);
    throw new BadGatewayException("깃허브 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }

  private async appJwt(): Promise<string> {
    const settings = this.require();
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setIssuedAt(now - 60).setExpirationTime(now + 540).setIssuer(settings.appId).sign(this.appKey!);
  }

  private async installationToken(installationId: number): Promise<string> {
    const cached = this.installationTokens.get(installationId);
    if (cached && cached.expiresAt - Date.now() > 120_000) return cached.token;
    try {
      const grant = await this.call<{ token: string; expires_at: string }>(`Bearer ${await this.appJwt()}`, "POST", `/app/installations/${installationId}/access_tokens`);
      this.installationTokens.set(installationId, { token: grant.token, expiresAt: Date.parse(grant.expires_at) || Date.now() + 3_000_000 });
      return grant.token;
    } catch (error) {
      if (error instanceof GithubApiError && (error.status === 404 || error.status === 401 || error.status === 403)) {
        throw new BadRequestException({ message: "저장소에서 깃허브 앱이 제거되었습니다. 앱을 다시 설치하거나 저장소를 다시 연결해 주세요.", code: "github_app_not_installed" });
      }
      return this.translate(error);
    }
  }

  // ── 계정 연결(OAuth) ──
  async connectUrl(userId: string, returnTo: string | undefined): Promise<string> {
    const settings = this.require();
    const target = this.safeReturnTo(returnTo);
    const state = await new SignJWT({ rt: target }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime("10m").sign(this.stateKey);
    const url = new URL(`${WEB}/login/oauth/authorize`);
    url.searchParams.set("client_id", settings.clientId);
    url.searchParams.set("state", state);
    return url.toString();
  }

  // 연결을 마치고 돌아갈 화면. 허용한 화면 출처(CORS_ORIGIN)만, 아니면 기본 화면.
  private safeReturnTo(returnTo: string | undefined): string {
    const fallback = `${this.appUrl}/workspace?view=review`;
    if (!returnTo) return fallback;
    try {
      const url = new URL(returnTo);
      const allowed = [...this.allowedOrigins, new URL(this.appUrl).origin];
      return allowed.includes(url.origin) ? url.toString() : fallback;
    } catch {
      return fallback;
    }
  }

  // state: 연결을 시작한 사용자(sub)와 돌아갈 화면(rt). 10분 동안만 유효하다.
  private async readState(state: string | undefined): Promise<{ userId: string; returnTo: string }> {
    const { payload } = await jwtVerify(state ?? "", this.stateKey, { algorithms: ["HS256"] });
    if (typeof payload.sub !== "string" || typeof payload.rt !== "string") throw new Error("state");
    return { userId: payload.sub, returnTo: this.safeReturnTo(payload.rt) };
  }

  // 깃허브가 브라우저를 돌려보낸 뒤: 여기서는 저장하지 않고 코드와 state를 화면으로 넘긴다(돌아갈 화면 주소를 돌려준다).
  // 저장은 화면이 로그인한 상태로 finishConnect를 부를 때 한다. state는 "누가 시작했는지"만 알고 누구 브라우저로 돌아왔는지는
  // 모르므로, 여기서 바로 저장하면 남이 시작한 연결 링크를 누른 사람의 깃허브 계정이 링크를 만든 사람 계정에 붙는다.
  async completeConnect(code: string | undefined, state: string | undefined, denied: string | undefined): Promise<string> {
    let returnTo: string;
    try {
      ({ returnTo } = await this.readState(state));
    } catch {
      return withQuery(`${this.appUrl}/workspace?view=review`, { github: "error", reason: "expired" });
    }
    if (denied || !code) return withQuery(returnTo, { github: "error", reason: "denied" });
    return withQuery(returnTo, { github: "confirm", code, state: state! });
  }

  // 화면이 로그인한 상태로 부른다: 연결을 시작한 사람과 지금 로그인한 사람이 같을 때만 코드를 토큰으로 바꿔 저장한다.
  async finishConnect(userId: string, code: string, state: string): Promise<{ login: string }> {
    this.require();
    let starter: string;
    try {
      starter = (await this.readState(state)).userId;
    } catch {
      throw new BadRequestException({ message: "연결 시간이 지났습니다. 다시 시도해 주세요.", code: "github_connect_expired" });
    }
    if (starter !== userId) {
      this.logger.warn(`다른 계정이 시작한 깃허브 연결을 거부했습니다(시작 ${starter}, 완료 시도 ${userId}).`);
      throw new ForbiddenException({ message: "다른 계정에서 시작한 깃허브 연결이라 저장하지 않았습니다. 이 계정에서 다시 연결해 주세요.", code: "github_connect_mismatch" });
    }
    try {
      const grant = await this.exchange({ code });
      const me = await this.call<{ id: number; login: string }>(`Bearer ${grant.access_token}`, "GET", "/user");
      await this.saveAccount(userId, me.id, me.login, grant);
      return { login: me.login };
    } catch (error) {
      this.logger.warn(`깃허브 계정 연결 실패: ${error instanceof Error ? error.message : error}`);
      throw new BadGatewayException({ message: "깃허브 계정을 연결하지 못했습니다. 다시 시도해 주세요.", code: "github_connect_failed" });
    }
  }

  private async exchange(params: Record<string, string>): Promise<TokenGrant> {
    const settings = this.require();
    const grant = await this.call<TokenGrant & { error?: string }>(null, "POST", `${WEB}/login/oauth/access_token`, { client_id: settings.clientId, client_secret: settings.clientSecret, ...params });
    if (!grant?.access_token) throw new GithubApiError(401, grant?.error ?? "토큰을 받지 못했습니다.");
    return grant;
  }

  private async saveAccount(userId: string, githubUserId: number, login: string, grant: TokenGrant): Promise<void> {
    const at = (seconds?: number) => (seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null);
    await this.db.asUser(userId, (query) => query("select public.save_my_github_account($1, $2, $3, $4::timestamptz, $5, $6::timestamptz)", [
      githubUserId, login, this.encrypt(grant.access_token), at(grant.expires_in),
      grant.refresh_token ? this.encrypt(grant.refresh_token) : null, at(grant.refresh_token_expires_in),
    ]));
  }

  async account(userId: string): Promise<{ login: string } | null> {
    const row = await this.db.asUser(userId, (query) => selectOneJson<AccountRow>(query, "select * from public.my_github_account()"));
    return row ? { login: row.login } : null;
  }

  async disconnect(userId: string): Promise<void> {
    const settings = this.require();
    const row = await this.db.asUser(userId, (query) => selectOneJson<AccountRow>(query, "select * from public.my_github_account()"));
    await this.db.asUser(userId, (query) => query("select public.delete_my_github_account()"));
    if (!row) return;
    // 깃허브 쪽 권한도 지운다(실패해도 이 앱에서는 이미 지웠다).
    try {
      const basic = Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString("base64");
      await this.call(`Basic ${basic}`, "DELETE", `/applications/${settings.clientId}/token`, { access_token: this.decrypt(row.access_token_enc) });
    } catch { /* 이미 만료됐거나 깃허브가 응답하지 않음 */ }
  }

  // 리뷰를 쓸 사용자 토큰. 곧 만료되면 갱신하고, 갱신할 수 없으면 연결을 지우고 다시 연결하라고 안내한다.
  private async userToken(userId: string): Promise<string> {
    const row = await this.db.asUser(userId, (query) => selectOneJson<AccountRow>(query, "select * from public.my_github_account()"));
    if (!row) throw notConnected();
    const expiresAt = row.access_expires_at ? Date.parse(row.access_expires_at) : null;
    if (expiresAt === null || expiresAt - Date.now() > 120_000) return this.decrypt(row.access_token_enc);
    const refreshUsable = row.refresh_token_enc && (!row.refresh_expires_at || Date.parse(row.refresh_expires_at) > Date.now());
    if (refreshUsable) {
      try {
        const grant = await this.exchange({ grant_type: "refresh_token", refresh_token: this.decrypt(row.refresh_token_enc!) });
        await this.saveAccount(userId, row.github_user_id, row.login, grant);
        return grant.access_token;
      } catch (error) {
        if (!(error instanceof GithubApiError)) throw error;
      }
    }
    await this.db.asUser(userId, (query) => query("select public.delete_my_github_account()"));
    throw notConnected("깃허브 연결이 만료되었습니다. 다시 연결해 주세요.");
  }

  // 사용자 토큰으로 호출. 깃허브가 토큰을 거부하면(권한 회수 등) 연결을 지우고 다시 연결하라고 안내한다.
  private async asGithubUser<T>(userId: string, fn: (auth: string) => Promise<T>): Promise<T> {
    const token = await this.userToken(userId);
    try {
      return await fn(`Bearer ${token}`);
    } catch (error) {
      if (error instanceof GithubApiError && error.status === 401) {
        await this.db.asUser(userId, (query) => query("select public.delete_my_github_account()"));
        throw notConnected("깃허브 연결이 끊어졌습니다. 다시 연결해 주세요.");
      }
      return this.translate(error, "write");
    }
  }

  // ── 프로젝트의 저장소 ──
  async listRepos(userId: string, projectId: string) {
    const rows = await this.db.asUser(userId, (query) => selectJson<RepoRow & { created_at: string }>(query,
      "select id, project_id, owner, repo, installation_id, created_at from public.project_github_repos where project_id = $1 order by id", [projectId]));
    return rows.map((r) => ({ id: r.id, owner: r.owner, repo: r.repo, fullName: `${r.owner}/${r.repo}`, htmlUrl: `${WEB}/${r.owner}/${r.repo}`, createdAt: r.created_at }));
  }

  // 팀원과 그 사람이 연결한 깃허브 아이디(없으면 null). @멘션 고르기·"아직 연결하지 않은 팀원" 표시에 쓴다. 팀원만 볼 수 있다(DB 함수).
  async listMembers(userId: string, projectId: string) {
    const rows = await this.db.asUser(userId, (query) => selectJson<{ member_id: string; name: string; avatar: string; avatar_url: string | null; login: string | null }>(query,
      "select member_id, name, avatar, avatar_url, login from public.project_github_members($1)", [projectId]));
    return rows.map((r) => ({ memberId: r.member_id, name: r.name, avatar: r.avatar, avatarUrl: r.avatar_url, login: r.login }));
  }

  async linkRepo(userId: string, projectId: string, input: string) {
    this.require();
    const parsed = parseRepoInput(input);
    if (!parsed) throw new BadRequestException("저장소를 owner/이름 또는 깃허브 주소로 입력해 주세요.");
    // 연결하는 사람이 그 저장소에 접근할 수 있는지(사용자 토큰 = 그 사람의 권한과 앱 설치 범위가 겹치는 곳만)
    let canonical: { owner: string; repo: string };
    try {
      const info = await this.asGithubUser(userId, (auth) => this.call<{ name: string; owner: { login: string } }>(auth, "GET", `/repos/${parsed.owner}/${parsed.repo}`));
      canonical = { owner: info.owner.login, repo: info.name };
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ForbiddenException) {
        throw new BadRequestException({ message: "저장소를 찾지 못했습니다. 이름을 확인하고, 그 저장소에 깃허브 앱이 설치돼 있는지 확인해 주세요.", code: "github_app_not_installed", installUrl: this.installUrl });
      }
      throw error;
    }
    let installationId: number;
    try {
      installationId = (await this.call<{ id: number }>(`Bearer ${await this.appJwt()}`, "GET", `/repos/${canonical.owner}/${canonical.repo}/installation`)).id;
    } catch (error) {
      if (error instanceof GithubApiError && error.status === 404) {
        throw new BadRequestException({ message: "이 저장소에 깃허브 앱이 설치돼 있지 않습니다. 앱을 설치한 뒤 다시 연결해 주세요.", code: "github_app_not_installed", installUrl: this.installUrl });
      }
      return this.translate(error);
    }
    const id = await this.db.asUser(userId, (query) => scalarJson<number>(query, "public.link_project_github_repo($1, $2, $3, $4)", [projectId, canonical.owner, canonical.repo, installationId]));
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
    return { id };
  }

  async unlinkRepo(userId: string, projectId: string, repoId: number): Promise<void> {
    const repo = await this.repo(userId, projectId, repoId);
    await this.db.asUser(userId, (query) => query("select public.unlink_project_github_repo($1)", [repo.id]));
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
  }

  // 팀원만 읽을 수 있다(DB 권한). 다른 프로젝트의 번호를 넣어도 찾을 수 없음.
  private async repo(userId: string, projectId: string, repoId: number): Promise<RepoRow> {
    const row = await this.db.asUser(userId, (query) => selectOneJson<RepoRow>(query,
      "select id, project_id, owner, repo, installation_id from public.project_github_repos where id = $1 and project_id = $2", [repoId, projectId]));
    if (!row) throw new NotFoundException("연결된 저장소를 찾을 수 없습니다.");
    return row;
  }

  private async readAsApp<T>(repo: RepoRow, path: string, accept?: string): Promise<T> {
    const token = await this.installationToken(repo.installation_id);
    try {
      return await this.call<T>(`Bearer ${token}`, "GET", `/repos/${repo.owner}/${repo.repo}${path}`, undefined, accept);
    } catch (error) {
      return this.translate(error);
    }
  }

  // 같은 목록을 여러 쪽(100개씩)으로 나눠 받는다.
  private async readPages<T>(repo: RepoRow, path: string, max: number, accept?: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; items.length < max; page++) {
      const batch = await this.readAsApp<T[]>(repo, `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, accept);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items.slice(0, max);
  }

  async listPulls(userId: string, projectId: string, repoId: number, state: "open" | "closed" | "all") {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    const pulls = await this.readAsApp<any[]>(repo, `/pulls?state=${state}&sort=updated&direction=desc&per_page=50`);
    return pulls.map(mapPull);
  }

  async pullDetail(userId: string, projectId: string, repoId: number, number: number) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    const [pull, files, comments, reviews] = await Promise.all([
      this.readAsApp<any>(repo, `/pulls/${number}`, FULL_BODY),
      this.readPages<any>(repo, `/pulls/${number}/files`, MAX_FILES),
      this.readPages<any>(repo, `/pulls/${number}/comments`, 500, FULL_BODY),
      this.readPages<any>(repo, `/pulls/${number}/reviews`, 300, FULL_BODY),
    ]);
    const [checks, threads] = await Promise.all([
      pull.head?.sha ? this.readChecks(repo, pull.head.sha) : Promise.resolve(null),
      this.readThreads(repo, number),
    ]);
    return {
      checks,
      pull: {
        ...mapPull(pull), body: pull.body ?? "", bodyHtml: htmlOf(pull), headSha: pull.head?.sha ?? "", additions: pull.additions ?? 0, deletions: pull.deletions ?? 0,
        changedFiles: pull.changed_files ?? files.length, commits: pull.commits ?? 0, mergeableState: pull.mergeable_state ?? null,
      },
      files: files.map(mapFile),
      filesTruncated: (pull.changed_files ?? 0) > files.length,
      comments: comments.map((c) => ({
        id: c.id, path: c.path, line: c.line ?? null, side: c.side ?? "RIGHT", startLine: c.start_line ?? null, originalLine: c.original_line ?? null,
        body: c.body ?? "", bodyHtml: htmlOf(c), user: user(c.user), createdAt: c.created_at, inReplyToId: c.in_reply_to_id ?? null, htmlUrl: c.html_url, reviewId: c.pull_request_review_id ?? null,
        thread: threads?.get(c.id) ?? null, // 대화의 첫 코멘트에만: 해결 여부(GraphQL을 못 읽으면 null)
      })),
      reviews: reviews.filter((r) => r.state !== "PENDING").map((r) => ({ id: r.id, state: r.state, body: r.body ?? "", bodyHtml: htmlOf(r), commitId: r.commit_id ?? null, user: user(r.user), submittedAt: r.submitted_at ?? null, htmlUrl: r.html_url })),
    };
  }

  // 깃허브 GraphQL(설치 토큰으로 읽기). 오류는 응답 본문의 errors로 온다.
  private async graphql<T>(auth: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const result = await this.call<{ data?: T; errors?: { message?: string; type?: string }[] }>(auth, "POST", "/graphql", { query, variables });
    if (result?.errors?.length) {
      const first = result.errors[0];
      throw new GithubApiError(first?.type === "FORBIDDEN" ? 403 : first?.type === "NOT_FOUND" ? 404 : 422, first?.message ?? "GraphQL 오류");
    }
    return result.data as T;
  }

  // 리뷰 대화(스레드)의 해결 여부: 대화의 첫 코멘트 번호 → { 스레드 id, 해결됨, 해결한 사람 }. 읽지 못하면 null(화면은 해결 기능을 숨긴다).
  private async readThreads(repo: RepoRow, number: number): Promise<Map<number, { id: string; resolved: boolean; resolvedBy: string | null }> | null> {
    try {
      const token = await this.installationToken(repo.installation_id);
      const map = new Map<number, { id: string; resolved: boolean; resolvedBy: string | null }>();
      let after: string | null = null;
      for (let page = 0; page < 5; page++) {
        const data: any = await this.graphql(`Bearer ${token}`, `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
          repository(owner: $owner, name: $repo) { pullRequest(number: $number) { reviewThreads(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes { id isResolved resolvedBy { login } comments(first: 1) { nodes { databaseId } } }
          } } } }`, { owner: repo.owner, repo: repo.repo, number, after });
        const threads = data?.repository?.pullRequest?.reviewThreads;
        for (const t of threads?.nodes ?? []) {
          const rootId = t?.comments?.nodes?.[0]?.databaseId;
          if (typeof rootId === "number" && typeof t.id === "string") map.set(rootId, { id: t.id, resolved: t.isResolved === true, resolvedBy: t.resolvedBy?.login ?? null });
        }
        if (!threads?.pageInfo?.hasNextPage) break;
        after = threads.pageInfo.endCursor;
      }
      return map;
    } catch (error) {
      this.logger.warn(`리뷰 대화 해결 여부를 읽지 못했습니다: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  // 대화 해결·다시 열기(깃허브에 내 이름으로). 먼저 그 대화가 이 저장소의 이 PR 것인지 설치 토큰으로 확인한다.
  async resolveThread(userId: string, projectId: string, repoId: number, number: number, threadId: string, resolved: boolean) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    const token = await this.installationToken(repo.installation_id);
    const owner: any = await this.graphql(`Bearer ${token}`, `query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } } } }`, { id: threadId })
      .catch((error) => this.translate(error));
    const pr = owner?.node?.pullRequest;
    if (!pr || pr.number !== number || String(pr.repository?.nameWithOwner).toLowerCase() !== `${repo.owner}/${repo.repo}`.toLowerCase()) {
      throw new NotFoundException("이 PR의 리뷰 대화를 찾을 수 없습니다.");
    }
    const mutation = resolved
      ? `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`
      : `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`;
    await this.asGithubUser(userId, (auth) => this.graphql(auth, mutation, { id: threadId }));
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
  }

  // 두 커밋 사이에 바뀐 내용(예: 내가 마지막으로 리뷰한 커밋 → 지금). 강제 푸시로 이전 커밋이 사라졌으면 찾을 수 없다고 알린다.
  async compare(userId: string, projectId: string, repoId: number, number: number, base: string) {
    this.require();
    if (!/^[0-9a-f]{7,40}$/i.test(base)) throw new BadRequestException("비교할 커밋이 올바르지 않습니다.");
    const repo = await this.repo(userId, projectId, repoId);
    const pull = await this.readAsApp<any>(repo, `/pulls/${number}`);
    const head = pull.head?.sha;
    if (!head) throw new NotFoundException("PR을 찾을 수 없습니다.");
    let result: any;
    try {
      result = await this.call<any>(`Bearer ${await this.installationToken(repo.installation_id)}`, "GET", `/repos/${repo.owner}/${repo.repo}/compare/${base}...${head}`);
    } catch (error) {
      if (error instanceof GithubApiError && error.status === 404) throw new NotFoundException("지난 리뷰 때의 커밋을 찾을 수 없습니다(강제 푸시 등으로 기록이 바뀌었을 수 있어요). 전체 변경 내용을 봐 주세요.");
      return this.translate(error);
    }
    return {
      base, head, status: String(result?.status ?? ""), // ahead: 이어서 커밋함, diverged: 기록이 바뀜(강제 푸시)
      commits: (result?.commits ?? []).map((c: any) => ({ sha: String(c.sha ?? ""), message: String(c.commit?.message ?? "").split("\n")[0], author: c.author?.login ?? c.commit?.author?.name ?? null })),
      files: (result?.files ?? []).slice(0, MAX_FILES).map(mapFile),
    };
  }

  // 마지막 커밋의 검사(CI) 결과: 깃허브 Actions 등의 check run과 예전 방식의 commit status를 합친다.
  // 앱에 Checks·Commit statuses 읽기 권한이 없거나 실패하면 null(화면에 표시하지 않음). PR 화면 자체는 막지 않는다.
  private async readChecks(repo: RepoRow, sha: string) {
    const [runs, status] = await Promise.all([
      this.readAsApp<{ check_runs?: any[] }>(repo, `/commits/${sha}/check-runs?per_page=100`).catch(() => null),
      this.readAsApp<{ statuses?: any[] }>(repo, `/commits/${sha}/status`).catch(() => null),
    ]);
    if (!runs && !status) return null;
    return summarizeChecks(runs?.check_runs ?? [], status?.statuses ?? []);
  }

  async submitReview(userId: string, projectId: string, repoId: number, number: number, input: ReviewDto) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    const comments = input.comments ?? [];
    const body = (input.body ?? "").trim();
    if (input.event === "REQUEST_CHANGES" && !body) throw new BadRequestException("변경 요청에는 리뷰 내용을 적어 주세요.");
    if (input.event === "COMMENT" && !body && comments.length === 0) throw new BadRequestException("리뷰 내용이나 줄 코멘트를 하나 이상 남겨 주세요.");
    const result = await this.asGithubUser(userId, (auth) => this.call<{ id: number; html_url: string }>(auth, "POST", `/repos/${repo.owner}/${repo.repo}/pulls/${number}/reviews`, {
      commit_id: input.commitId, event: input.event, body,
      comments: comments.map((c) => ({
        path: c.path, body: c.body, line: c.line, side: c.side,
        ...(c.startLine && c.startLine < c.line ? { start_line: c.startLine, start_side: c.startSide ?? c.side } : {}),
      })),
    }));
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
    return { id: result.id, htmlUrl: result.html_url };
  }

  async reply(userId: string, projectId: string, repoId: number, number: number, commentId: number, body: string) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    const text = body.trim();
    if (!text) throw new BadRequestException("답글 내용을 입력해 주세요.");
    const result = await this.asGithubUser(userId, (auth) => this.call<{ id: number }>(auth, "POST", `/repos/${repo.owner}/${repo.repo}/pulls/${number}/comments/${commentId}/replies`, { body: text }));
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
    return { id: result.id };
  }

  // ── 주변 코드 펼치기: PR에서 바뀐 파일의 최신(head) 내용 ──
  // diff의 덩어리 사이는 바뀌지 않은 줄이라 옛·새 파일이 같으므로 새 파일 하나로 펼친다(옛 줄 번호는 화면이 계산한다).
  // 경로는 이 PR의 변경 파일 목록에 있는 것만, 버전(ref)은 사용자가 아니라 서버가 PR에서 정한다.
  async fileContent(userId: string, projectId: string, repoId: number, number: number, path: string) {
    this.require();
    if (encodeRepoPath(path) === null) throw new BadRequestException("파일 경로가 올바르지 않습니다.");
    const repo = await this.repo(userId, projectId, repoId);
    const [pull, files] = await Promise.all([
      this.readAsApp<any>(repo, `/pulls/${number}`),
      this.readPages<any>(repo, `/pulls/${number}/files`, MAX_FILES),
    ]);
    const file = files.find((f) => f?.filename === path);
    if (!file) throw new NotFoundException("이 PR에서 바뀐 파일이 아닙니다.");
    if (file.status === "removed") throw new BadRequestException("삭제된 파일은 펼칠 내용이 없습니다.");
    const sha = String(pull.head?.sha ?? "");
    if (!/^[0-9a-f]{4,40}$/i.test(sha)) throw new NotFoundException("PR을 찾을 수 없습니다."); // 16진수만(주소에 그대로 들어간다)
    const encoded = encodeRepoPath(String(file.filename));
    if (encoded === null) throw new BadRequestException("파일 경로가 올바르지 않습니다.");
    const data = await this.readAsApp<any>(repo, `/contents/${encoded}?ref=${sha}`);
    if (Array.isArray(data) || data?.type !== "file") throw new BadRequestException("파일이 아니어서 펼칠 수 없습니다.");
    const tooLarge = () => new BadRequestException({ message: "파일이 너무 커서 펼칠 수 없습니다(1MB까지). 깃허브에서 확인해 주세요.", code: "github_file_too_large" });
    if (typeof data.size === "number" && data.size > MAX_FILE_BYTES) throw tooLarge();
    if (data.encoding !== "base64" || typeof data.content !== "string") throw tooLarge(); // 1MB가 넘으면 깃허브가 본문을 비워 준다
    const bytes = Buffer.from(data.content, "base64");
    if (bytes.length > MAX_FILE_BYTES) throw tooLarge();
    if (bytes.includes(0)) throw new BadRequestException({ message: "바이너리 파일은 펼칠 수 없습니다.", code: "github_file_binary" });
    return { path: String(file.filename), sha, text: bytes.toString("utf8") };
  }

  // ── PR 만들기 ──
  // 브랜치 목록은 설치 토큰으로 읽는다(기본 브랜치를 맨 앞에).
  async branches(userId: string, projectId: string, repoId: number) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    const [info, list] = await Promise.all([
      this.readAsApp<{ default_branch?: string }>(repo, ""),
      this.readPages<{ name: string; protected?: boolean }>(repo, "/branches", MAX_BRANCHES),
    ]);
    const defaultBranch = typeof info?.default_branch === "string" ? info.default_branch : null;
    const names = list.filter((b) => typeof b?.name === "string").map((b) => ({ name: b.name, protected: !!b.protected }));
    names.sort((a, b) => (a.name === defaultBranch ? -1 : b.name === defaultBranch ? 1 : a.name.localeCompare(b.name)));
    return { defaultBranch, branches: names, truncated: list.length >= MAX_BRANCHES };
  }

  // 만들기는 사용자 토큰으로(깃허브가 그 사람의 저장소 권한을 확인하고, 그 사람 이름으로 만든다). 이 앱의 규칙(진행 중인 프로젝트의 팀원)은 DB가 확인한다.
  // 리뷰어는 만든 뒤에 요청하고, 그것만 실패하면 PR은 그대로 두고 이유를 함께 돌려준다.
  async createPull(userId: string, projectId: string, repoId: number, input: CreatePullDto) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    await this.db.asUser(userId, (query) => query("select public.assert_project_github_writable($1)", [projectId]));
    const title = input.title.trim();
    if (!title) throw new BadRequestException("PR 제목을 입력해 주세요.");
    if (!isBranchName(input.head) || !isBranchName(input.base)) throw new BadRequestException("브랜치 이름이 올바르지 않습니다.");
    if (input.head === input.base) throw new BadRequestException("비교할 브랜치와 기준 브랜치가 같습니다.");
    const reviewers = await this.teamReviewers(userId, projectId, input.reviewers ?? []);
    const created = await this.asGithubUser(userId, (auth) => this.call<any>(auth, "POST", `/repos/${repo.owner}/${repo.repo}/pulls`, {
      title, body: input.body ?? "", head: input.head, base: input.base, draft: !!input.draft,
    }));
    let reviewerError: string | null = null;
    if (reviewers.length > 0) {
      try {
        await this.asGithubUser(userId, (auth) => this.call(auth, "POST", `/repos/${repo.owner}/${repo.repo}/pulls/${created.number}/requested_reviewers`, { reviewers }));
      } catch (error) {
        reviewerError = error instanceof HttpException ? String((error.getResponse() as any)?.message ?? error.message) : "리뷰어를 지정하지 못했습니다.";
      }
    }
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
    return { number: Number(created.number), htmlUrl: String(created.html_url ?? ""), reviewerError };
  }

  // ── 리뷰어 바꾸기(사용자 토큰). 추가는 이 프로젝트 팀원 중 깃허브 계정을 연결한 사람만(밖의 깃허브 사용자에게 알림이 가지 않게) ──
  async setReviewers(userId: string, projectId: string, repoId: number, number: number, add: string[], remove: string[]) {
    this.require();
    const repo = await this.repo(userId, projectId, repoId);
    await this.db.asUser(userId, (query) => query("select public.assert_project_github_writable($1)", [projectId]));
    const toAdd = await this.teamReviewers(userId, projectId, add);
    if (!remove.every(isLogin)) throw new BadRequestException("깃허브 아이디가 올바르지 않습니다.");
    const toRemove = [...new Set(remove.map((l) => l.toLowerCase()))].filter((l) => !toAdd.some((a) => a.toLowerCase() === l));
    if (toAdd.length === 0 && toRemove.length === 0) throw new BadRequestException("바꿀 리뷰어를 골라 주세요.");
    const path = `/repos/${repo.owner}/${repo.repo}/pulls/${number}/requested_reviewers`;
    if (toRemove.length > 0) await this.asGithubUser(userId, (auth) => this.call(auth, "DELETE", path, { reviewers: toRemove }));
    if (toAdd.length > 0) await this.asGithubUser(userId, (auth) => this.call(auth, "POST", path, { reviewers: toAdd }));
    this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
  }

  // 요청한 아이디들이 모두 이 프로젝트 팀원(깃허브 계정 연결)인지 확인하고, 팀원 목록에 적힌 표기 그대로 돌려준다.
  private async teamReviewers(userId: string, projectId: string, logins: string[]): Promise<string[]> {
    if (logins.length === 0) return [];
    if (!logins.every(isLogin)) throw new BadRequestException("깃허브 아이디가 올바르지 않습니다.");
    const team = new Map((await this.listMembers(userId, projectId)).filter((m) => m.login).map((m) => [m.login!.toLowerCase(), m.login!]));
    const picked = [...new Set(logins.map((l) => l.toLowerCase()))].map((l) => team.get(l));
    if (picked.some((l) => !l)) throw new BadRequestException("이 프로젝트 팀원 중 깃허브 계정을 연결한 사람만 리뷰어로 지정할 수 있습니다.");
    return picked as string[];
  }

  // ── 웹훅: PR·리뷰가 바뀌면 그 저장소를 연결한 프로젝트의 화면에 "다시 읽어라"를 보낸다 ──
  verifySignature(raw: Buffer, signature: string | undefined): boolean {
    const secret = this.settings?.webhookSecret;
    if (!secret || !signature?.startsWith("sha256=")) return false;
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  async handleWebhook(event: string | undefined, payload: any): Promise<void> {
    const owner = payload?.repository?.owner?.login;
    const name = payload?.repository?.name;
    if (!event || typeof owner !== "string" || typeof name !== "string") return;
    if (!/^(pull_request|pull_request_review|pull_request_review_comment|pull_request_review_thread|push|check_run|check_suite|status)$/.test(event)) return;
    // 로그인한 사용자가 없는 요청이라 서버 권한으로 "이 저장소를 연결한 프로젝트"만 찾는다(서버 전용 DB 함수).
    const projectIds = await this.db.asSystem((query) => scalarJson<string[]>(query, "public.github_repo_project_ids($1, $2)", [owner, name]));
    if (!projectIds?.length) return;
    for (const projectId of projectIds) this.hub?.notifyChanged(GITHUB_TOPIC(projectId));
    await this.notifyPeople(owner, name, event, payload).catch((error) => this.logger.warn(`코드 리뷰 알림 실패: ${error instanceof Error ? error.message : error}`));
  }

  // 리뷰 요청·리뷰·답글·멘션을 알림 종에 넣고, 받은 사람 화면에 "바뀌었다"를 보낸다. 받는 사람은 DB 함수가 정한다(팀원 + 깃허브 계정 연결).
  private async notifyPeople(owner: string, name: string, event: string, payload: any): Promise<void> {
    const specs = githubNotificationsFor(event, payload);
    if (specs.length === 0) return;
    // 답글이면 원래 코멘트를 쓴 사람에게도 알린다(웹훅에는 그 사람이 없어서 깃허브에서 읽어 온다).
    const parentId = specs.find((s) => s.parentCommentId)?.parentCommentId;
    if (parentId) {
      const repo = await this.db.asSystem((query) => selectOneJson<RepoRow>(query,
        "select id, project_id, owner, repo, installation_id from public.project_github_repos where lower(owner) = lower($1) and lower(repo) = lower($2) limit 1", [owner, name]));
      const parent = repo ? await this.readAsApp<{ user?: { login?: string } }>(repo, `/pulls/comments/${parentId}`).catch(() => null) : null;
      const login = parent?.user?.login;
      if (login) for (const s of specs) if (s.parentCommentId && !s.logins.some((l) => l.toLowerCase() === login.toLowerCase())) s.logins.push(login);
    }
    const users = new Set<string>();
    for (const s of specs) {
      if (s.logins.length === 0) continue;
      const ids = await this.db.asSystem((query) => scalarJson<string[]>(query, "public.add_github_notifications($1, $2, $3, $4, $5, $6, $7, $8)",
        [owner, name, s.pr, s.event, s.actor, s.title, s.detail, s.logins]));
      for (const id of ids ?? []) users.add(id);
    }
    if (users.size > 0) this.hub?.notifyUsers([...users]);
  }
}

const mapFile = (f: any) => ({ filename: f.filename, previousFilename: f.previous_filename ?? null, status: f.status, additions: f.additions, deletions: f.deletions, patch: typeof f.patch === "string" ? f.patch : null, htmlUrl: f.blob_url ?? null });

export interface CheckItem { name: string; url: string | null }
export interface ChecksSummary { state: "success" | "failure" | "pending"; total: number; passed: number; failed: CheckItem[]; pending: CheckItem[] }

// 검사 결과 합치기. 같은 이름은 마지막 것만(다시 돌린 검사). 건너뜀·중립은 통과로 센다(깃허브 화면과 같다). 검사가 하나도 없으면 null.
export function summarizeChecks(checkRuns: any[], statuses: any[]): ChecksSummary | null {
  const byName = new Map<string, { result: "pass" | "fail" | "wait"; item: CheckItem }>();
  for (const run of checkRuns) {
    const name = String(run?.name ?? "검사");
    const conclusion = String(run?.conclusion ?? "");
    const result = run?.status !== "completed" ? "wait" : ["success", "neutral", "skipped"].includes(conclusion) ? "pass" : "fail";
    byName.set(`run:${name}`, { result, item: { name, url: typeof run?.html_url === "string" ? run.html_url : null } });
  }
  // 상태 목록은 최신순으로 오므로, 같은 이름(context)은 처음 것만 쓴다.
  for (const st of statuses) {
    const name = String(st?.context ?? "검사");
    if (byName.has(`status:${name}`)) continue;
    const result = st?.state === "success" ? "pass" : st?.state === "pending" ? "wait" : "fail";
    byName.set(`status:${name}`, { result, item: { name, url: typeof st?.target_url === "string" ? st.target_url : null } });
  }
  const all = [...byName.values()];
  if (all.length === 0) return null;
  const failed = all.filter((x) => x.result === "fail").map((x) => x.item);
  const pending = all.filter((x) => x.result === "wait").map((x) => x.item);
  return { state: failed.length ? "failure" : pending.length ? "pending" : "success", total: all.length, passed: all.length - failed.length - pending.length, failed, pending };
}

export interface GithubNotificationSpec {
  event: "review_requested" | "review_submitted" | "comment" | "mention";
  actor: string;
  pr: number;
  title: string;
  detail: string | null;
  logins: string[]; // 알릴 깃허브 아이디(행동한 본인은 DB 함수가 뺀다)
  parentCommentId?: number; // 답글이면 원래 코멘트 번호(그 작성자도 알린다)
}

const reviewStateText: Record<string, string> = { approved: "승인", changes_requested: "변경 요청", commented: "코멘트" };
const excerpt = (text: unknown, max = 200) => {
  const flat = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
// 본문의 @멘션(코드 블록·이메일 주소 안의 @는 대충 거른다)
export function mentionedLogins(body: unknown): string[] {
  if (typeof body !== "string") return [];
  const text = body.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
  const found = new Map<string, string>();
  for (const m of text.matchAll(/(^|[^A-Za-z0-9_.`/-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?![A-Za-z0-9-])/g)) found.set(m[2].toLowerCase(), m[2]);
  return [...found.values()];
}

// 웹훅 하나 → 알림들. 한 사람이 같은 일로 두 번 받지 않게, 멘션은 이미 다른 알림을 받는 사람을 뺀다.
// 리뷰에 딸린 줄 코멘트는 "리뷰를 남겼어요" 한 번으로 충분해서 따로 알리지 않고, 답글(in_reply_to_id)만 알린다.
export function githubNotificationsFor(event: string, payload: any): GithubNotificationSpec[] {
  const pull = payload?.pull_request;
  const actor = payload?.sender?.login;
  if (!pull || typeof actor !== "string" || typeof pull.number !== "number") return [];
  const base = { actor, pr: pull.number, title: excerpt(pull.title, 300) };
  const author: string | undefined = pull.user?.login;
  const withMentions = (main: GithubNotificationSpec, body: unknown): GithubNotificationSpec[] => {
    const taken = new Set(main.logins.map((l) => l.toLowerCase()));
    const mentions = mentionedLogins(body).filter((l) => !taken.has(l.toLowerCase()));
    return [main, ...(mentions.length ? [{ ...base, event: "mention" as const, detail: excerpt(body), logins: mentions }] : [])].filter((s) => s.logins.length > 0);
  };
  if (event === "pull_request" && payload.action === "review_requested") {
    const login = payload.requested_reviewer?.login;
    return typeof login === "string" ? [{ ...base, event: "review_requested", detail: null, logins: [login] }] : [];
  }
  if (event === "pull_request_review" && payload.action === "submitted") {
    const review = payload.review ?? {};
    const state = reviewStateText[String(review.state ?? "").toLowerCase()] ?? "리뷰";
    const body = excerpt(review.body);
    return withMentions({ ...base, event: "review_submitted", detail: body ? `${state} · ${body}` : state, logins: author ? [author] : [] }, review.body);
  }
  if (event === "pull_request_review_comment" && payload.action === "created") {
    const comment = payload.comment ?? {};
    const parent = typeof comment.in_reply_to_id === "number" ? comment.in_reply_to_id : undefined;
    const main: GithubNotificationSpec = parent
      ? { ...base, event: "comment", detail: excerpt(comment.body), logins: author ? [author] : [], parentCommentId: parent }
      : { ...base, event: "comment", detail: excerpt(comment.body), logins: [] };
    return withMentions(main, comment.body);
  }
  return [];
}

function withQuery(url: string, params: Record<string, string>): string {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.toString();
}

// 웹훅은 서명 확인에 원래 바이트가 필요하다. JSON 파서보다 먼저 이 경로의 본문을 그대로 모아 둔다(최대 2MB).
export function registerGithubWebhookBody(http: Express): void {
  http.use("/api/github/webhook", (req, res, next) => {
    if (req.method !== "POST") return next();
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) { res.status(413).json({ message: "보낸 내용이 너무 큽니다." }); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => { (req as Request & { rawBody?: Buffer }).rawBody = Buffer.concat(chunks); next(); });
    req.on("error", next);
  });
}

class ConnectDto {
  @IsOptional() @IsString() @MaxLength(2000) returnTo?: string;
}

class FinishConnectDto {
  @IsString() @MaxLength(200) code!: string;
  @IsString() @MaxLength(4000) state!: string;
}

class LinkRepoDto {
  @IsString() @MaxLength(300) repo!: string;
}

class ReviewCommentDto {
  @IsString() @MaxLength(1000) path!: string;
  @IsInt() @Min(1) line!: number;
  @IsIn(["LEFT", "RIGHT"]) side!: "LEFT" | "RIGHT";
  @IsOptional() @IsInt() @Min(1) startLine?: number;
  @IsOptional() @IsIn(["LEFT", "RIGHT"]) startSide?: "LEFT" | "RIGHT";
  @IsString() @MaxLength(20000) body!: string;
}

export class ReviewDto {
  @IsIn(["COMMENT", "APPROVE", "REQUEST_CHANGES"]) event!: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
  @IsOptional() @IsString() @MaxLength(60000) body?: string;
  @IsString() @MaxLength(64) commitId!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ReviewCommentDto) comments?: ReviewCommentDto[];
}

class ResolveDto {
  @IsBoolean() resolved!: boolean;
}

class ReplyDto {
  @IsString() @MaxLength(20000) body!: string;
}

export class CreatePullDto {
  @IsString() @MaxLength(256) title!: string;
  @IsOptional() @IsString() @MaxLength(60000) body?: string;
  @IsString() @MaxLength(255) head!: string;
  @IsString() @MaxLength(255) base!: string;
  @IsOptional() @IsBoolean() draft?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @MaxLength(39, { each: true }) reviewers?: string[];
}

class ReviewersDto {
  @IsOptional() @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @MaxLength(39, { each: true }) add?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @MaxLength(39, { each: true }) remove?: string[];
}

@Controller()
export class GithubController {
  constructor(private readonly github: GithubService) {}

  @Get("github/status")
  @UseGuards(AuthGuard)
  async status(@UserId() userId: string) {
    if (!this.github.settings) return { enabled: false, installUrl: null, account: null };
    return { enabled: true, installUrl: this.github.installUrl, account: await this.github.account(userId) };
  }

  @Post("github/connect")
  @UseGuards(AuthGuard)
  async connect(@UserId() userId: string, @Body() body: ConnectDto) {
    return { url: await this.github.connectUrl(userId, body.returnTo) };
  }

  // 깃허브가 브라우저를 돌려보내는 주소(깃허브 앱의 Callback URL). 로그인 토큰이 없으므로 저장하지 않고 화면으로 넘긴다.
  @Get("github/callback")
  async callback(@QueryParam("code") code: string | undefined, @QueryParam("state") state: string | undefined, @QueryParam("error") error: string | undefined, @Res() res: Response) {
    res.redirect(302, await this.github.completeConnect(code, state, error));
  }

  // 화면이 callback에서 받은 코드·state로 연결을 마친다(로그인한 본인이 시작한 연결만).
  @Post("github/connect/complete")
  @UseGuards(AuthGuard)
  @HttpCode(200)
  finishConnect(@UserId() userId: string, @Body() body: FinishConnectDto) {
    return this.github.finishConnect(userId, body.code, body.state);
  }

  @Delete("github/account")
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async disconnect(@UserId() userId: string) {
    await this.github.disconnect(userId);
  }

  @Get("projects/:projectId/github/repos")
  @UseGuards(AuthGuard)
  repos(@UserId() userId: string, @Param("projectId") projectId: string) {
    return this.github.listRepos(userId, projectId);
  }

  @Get("projects/:projectId/github/members")
  @UseGuards(AuthGuard)
  members(@UserId() userId: string, @Param("projectId") projectId: string) {
    return this.github.listMembers(userId, projectId);
  }

  @Post("projects/:projectId/github/repos")
  @UseGuards(AuthGuard)
  link(@UserId() userId: string, @Param("projectId") projectId: string, @Body() body: LinkRepoDto) {
    return this.github.linkRepo(userId, projectId, body.repo);
  }

  @Delete("projects/:projectId/github/repos/:repoId")
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async unlink(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number) {
    await this.github.unlinkRepo(userId, projectId, repoId);
  }

  @Get("projects/:projectId/github/repos/:repoId/pulls")
  @UseGuards(AuthGuard)
  pulls(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @QueryParam("state") state?: string) {
    const which = state === "closed" || state === "all" ? state : "open";
    return this.github.listPulls(userId, projectId, repoId, which);
  }

  @Get("projects/:projectId/github/repos/:repoId/pulls/:number")
  @UseGuards(AuthGuard)
  pull(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number) {
    return this.github.pullDetail(userId, projectId, repoId, number);
  }

  @Post("projects/:projectId/github/repos/:repoId/pulls/:number/reviews")
  @UseGuards(AuthGuard)
  review(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number, @Body() body: ReviewDto) {
    return this.github.submitReview(userId, projectId, repoId, number, body);
  }

  @Post("projects/:projectId/github/repos/:repoId/pulls/:number/comments/:commentId/replies")
  @UseGuards(AuthGuard)
  reply(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number,
    @Param("commentId", ParseIntPipe) commentId: number, @Body() body: ReplyDto) {
    return this.github.reply(userId, projectId, repoId, number, commentId, body.body);
  }

  @Get("projects/:projectId/github/repos/:repoId/pulls/:number/compare")
  @UseGuards(AuthGuard)
  comparePull(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number, @QueryParam("base") base?: string) {
    return this.github.compare(userId, projectId, repoId, number, String(base ?? ""));
  }

  @Get("projects/:projectId/github/repos/:repoId/branches")
  @UseGuards(AuthGuard)
  branches(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number) {
    return this.github.branches(userId, projectId, repoId);
  }

  @Post("projects/:projectId/github/repos/:repoId/pulls")
  @UseGuards(AuthGuard)
  createPull(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Body() body: CreatePullDto) {
    return this.github.createPull(userId, projectId, repoId, body);
  }

  @Get("projects/:projectId/github/repos/:repoId/pulls/:number/file")
  @UseGuards(AuthGuard)
  file(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number, @QueryParam("path") path?: string) {
    return this.github.fileContent(userId, projectId, repoId, number, typeof path === "string" ? path : "");
  }

  @Post("projects/:projectId/github/repos/:repoId/pulls/:number/reviewers")
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async reviewers(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number, @Body() body: ReviewersDto) {
    await this.github.setReviewers(userId, projectId, repoId, number, body.add ?? [], body.remove ?? []);
  }

  @Post("projects/:projectId/github/repos/:repoId/pulls/:number/threads/:threadId/resolve")
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async resolve(@UserId() userId: string, @Param("projectId") projectId: string, @Param("repoId", ParseIntPipe) repoId: number, @Param("number", ParseIntPipe) number: number,
    @Param("threadId") threadId: string, @Body() body: ResolveDto) {
    if (!/^[A-Za-z0-9_=-]{1,200}$/.test(threadId)) throw new BadRequestException("대화 번호가 올바르지 않습니다.");
    await this.github.resolveThread(userId, projectId, repoId, number, threadId, body.resolved);
  }

  @Post("github/webhook")
  @HttpCode(204)
  async webhook(@Req() req: Request & { rawBody?: Buffer }) {
    const raw = req.rawBody;
    if (!raw || !this.github.verifySignature(raw, req.header("x-hub-signature-256"))) throw new ForbiddenException("서명이 올바르지 않습니다.");
    let payload: unknown;
    try { payload = JSON.parse(raw.toString("utf8")); } catch { throw new BadRequestException("요청 형식이 올바르지 않습니다."); }
    await this.github.handleWebhook(req.header("x-github-event"), payload);
  }
}
