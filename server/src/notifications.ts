import { Body, Controller, Get, HttpCode, Post, UseGuards } from "@nestjs/common";
import { ArrayMaxSize, IsArray, IsIn, IsInt, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { TODAY_SQL } from "./actor.js";
import { AuthGuard, UserId } from "./auth.js";
import { Db, selectJson } from "./db.js";

// 전체 알림 목록: 관리자 공지(공지 기간 동안 계속)와 게시판 공지사항(최근 30일), 코드 리뷰 알림(최근 30일)을 한 목록으로.
// 관리자 공지는 "다시 보지 않기"로 팝업을 숨겨도 기간 동안 여기에 남는다. 읽음은 사용자별: 관리자 공지는 announcement_reads("확인했어요"와 같은 기록), 게시판 공지사항은 notification_reads.
// 게시판 공지사항은 관리자만 쓸 수 있고(DB 권한 규칙), 쓰는 순간 접속 중인 모두에게 알림이 간다(board.ts → RealtimeHub).
export const BOARD_NOTICE_DAYS = 30;
export const GITHUB_NOTICE_DAYS = 30; // 코드 리뷰 알림(깃허브 웹훅 → github_notifications)은 최근 30일만 보여 준다

class ReadItemDto {
  @IsIn(["announcement", "board_notice", "github"]) kind!: "announcement" | "board_notice" | "github";
  @IsInt() refId!: number;
}

class ReadDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReadItemDto) items!: ReadItemDto[];
}

@Controller("notifications")
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(private readonly db: Db) {}

  @Get()
  list(@UserId() userId: string) {
    return this.db.asUser(userId, async (query) => {
      const rows = await selectJson(query, `
        (select 'announcement' as kind, a.id as ref_id, a.title, a.body, a.start_date::text as start_date, a.end_date::text as end_date,
                a.created_at, (r.user_id is not null) as read
         from public.announcements a
         left join public.announcement_reads r on r.user_id = auth.uid() and r.announcement_id = a.id
         where a.start_date <= ${TODAY_SQL} and a.end_date >= ${TODAY_SQL}
           and (a.target_all or exists (select 1 from public.members m where m.user_id = auth.uid() and m.project_id = any (a.project_ids))))
        union all
        (select 'board_notice', p.id, p.title, null, null, null, p.created_at, (r.user_id is not null)
         from public.board_posts p
         left join public.notification_reads r on r.user_id = auth.uid() and r.kind = 'board_notice' and r.ref_id = p.id
         where p.category = 'notice' and p.created_at > now() - make_interval(days => ${BOARD_NOTICE_DAYS}))
        order by created_at desc
        limit 60`);
      // 코드 리뷰 알림: 본인 것만(DB 권한 규칙: 그 프로젝트 팀원일 때만 보인다). 누르면 그 PR의 리뷰 화면으로 간다.
      const github = await selectJson(query, `
        select n.id, n.project_id, p.name as project_name, n.repo_id, r.owner || '/' || r.repo as repo, n.pr_number, n.event, n.actor_login,
               n.title, n.detail, n.created_at, (n.read_at is not null) as read
        from public.github_notifications n
        join public.project_github_repos r on r.id = n.repo_id
        join public.projects p on p.id = n.project_id
        where n.user_id = auth.uid() and n.created_at > now() - make_interval(days => ${GITHUB_NOTICE_DAYS})
        order by n.created_at desc
        limit 60`);
      const items = [
        ...rows.map((r) => ({
          kind: r.kind, refId: Number(r.ref_id), title: r.title, body: r.body ?? null,
          startDate: r.start_date ?? null, endDate: r.end_date ?? null, createdAt: r.created_at, read: r.read === true, github: null,
        })),
        ...github.map((g) => ({
          kind: "github", refId: Number(g.id), title: g.title, body: g.detail ?? null, startDate: null, endDate: null, createdAt: g.created_at, read: g.read === true,
          github: { event: g.event, actor: g.actor_login, projectId: g.project_id, projectName: g.project_name, repoId: Number(g.repo_id), repo: g.repo, prNumber: Number(g.pr_number) },
        })),
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 80);
      return { items };
    });
  }

  @Post("read")
  @HttpCode(204)
  async read(@UserId() userId: string, @Body() body: ReadDto) {
    if (body.items.length === 0) return;
    await this.db.asUser(userId, (query) => query("select public.mark_notifications_read($1::text[], $2::bigint[])",
      [body.items.map((i) => i.kind), body.items.map((i) => i.refId)]));
  }
}
