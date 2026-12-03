import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query as QueryParam, UseGuards } from "@nestjs/common";
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf, ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import { TODAY_SQL, myMember } from "./actor.js";
import { AuthGuard, UserId } from "./auth.js";
import { Db, selectJson, selectOneJson, type Query } from "./db.js";
import { mapChecklistItem, mapScheduleEvent, mapTask, mapTaskComment } from "./mappers.js";

const STATUSES = ["todo", "inprogress", "review", "done"];
const PRIORITIES = ["high", "mid", "low"];
const EVENT_TYPES = ["deadline", "meeting", "presentation", "other"];
const EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "✅"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class NewSubtaskDto {
  @IsString() @MaxLength(2000) text!: string;
  @IsOptional() @ValidateIf((dto: NewSubtaskDto) => dto.assigneeMemberId !== null) @IsUUID() assigneeMemberId?: string | null;
}

// 과제 만들기 창: 제목·담당자는 꼭, 우선순위·마감일·태그·세부 업무는 골랐을 때만. 한 번에(한 트랜잭션으로) 만든다.
class CreateTaskDto {
  @IsString() @MaxLength(200) title!: string;
  @IsArray() @ArrayMinSize(1, { message: "담당자를 한 명 이상 선택해주세요." }) @ArrayMaxSize(50) @IsUUID("all", { each: true }) assigneeIds!: string[];
  @IsIn(STATUSES) status!: string;
  @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @IsOptional() @Matches(/^(\d{4}-\d{2}-\d{2})?$/, { message: "마감일 형식이 올바르지 않습니다." }) due?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(30, { each: true }) tags?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => NewSubtaskDto) checklist?: NewSubtaskDto[];
  @IsOptional() @Matches(DATE) @IsISO8601({ strict: true }) startDate?: string; // WBS 타임라인의 시작일
}

class TaskStatusDto {
  @IsIn(STATUSES) status!: string;
}

class TaskPatchDto {
  @IsOptional() @IsString() @MaxLength(200) title?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: "담당자는 한 명 이상이어야 합니다." }) @ArrayMaxSize(50) @IsUUID("all", { each: true }) assigneeIds?: string[];
  @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @IsOptional() @IsString() @MaxLength(30) due?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(30, { each: true }) tags?: string[];
  @IsOptional() @Matches(DATE) @IsISO8601({ strict: true }) startDate?: string | null; // null이면 지운다
}

class TextDto {
  @IsString() @MaxLength(2000) text!: string;
}

class ChecklistDto extends TextDto {
  @IsOptional() @ValidateIf((dto: ChecklistDto) => dto.assigneeMemberId !== null) @IsUUID() assigneeMemberId?: string | null;
}

class ChecklistAssigneeDto {
  @ValidateIf((dto: ChecklistAssigneeDto) => dto.memberId !== null) @IsUUID() memberId!: string | null;
}

class DoneDto {
  @IsBoolean() done!: boolean;
}

class ActiveDto {
  @IsBoolean() active!: boolean;
}

class ReactionDto {
  @IsIn(EMOJIS) emoji!: string;
  @IsBoolean() active!: boolean;
}

const MASKED_TITLE_SQL = `(e.scope = 'personal' and e.hide_title and not exists (
  select 1 from public.members m where m.id = e.owner_member_id and m.user_id = auth.uid())) as masked`;
const mapVisibleEvent = (row: Record<string, unknown>) => ({ ...mapScheduleEvent(row), title: row.masked ? "바쁨" : row.title });

class ScheduleLinkDto {
  @IsIn(["team", "personal"]) field!: "team" | "personal";
  @ValidateIf((dto: ScheduleLinkDto) => dto.eventId !== null) @IsInt() eventId!: number | null;
}

class CreateEventDto {
  @IsString() @MaxLength(200) title!: string;
  @Matches(DATE) date!: string;
  @IsOptional() @ValidateIf((dto: CreateEventDto) => dto.endDate !== null && dto.endDate !== "") @Matches(DATE) endDate?: string | null;
  @IsIn(EVENT_TYPES) type!: string;
  @IsIn(["personal", "team"]) scope!: "personal" | "team";
  @IsOptional() @IsIn(["private", "shared"]) visibility?: "private" | "shared";
  @IsOptional() @IsBoolean() hideTitle?: boolean;
}

class EventPatchDto {
  @IsOptional() @IsString() @MaxLength(200) title?: string;
  @IsOptional() @Matches(DATE) date?: string;
  @IsOptional() @ValidateIf((dto: EventPatchDto) => dto.endDate !== null && dto.endDate !== "") @Matches(DATE) endDate?: string | null;
  @IsOptional() @IsIn(EVENT_TYPES) type?: string;
  @IsOptional() @IsIn(["private", "shared"]) visibility?: string;
  @IsOptional() @IsBoolean() hideTitle?: boolean;
}

// 과제 + 담당자 + 도우미 + 연결 파일 + 체크리스트 + 댓글(+반응). 읽기 권한(RLS)이 그대로 걸린다.
const TASKS_SQL = `
  select t.*,
    coalesce((select jsonb_agg(jsonb_build_object('member_id', a.member_id)) from public.task_assignees a where a.task_id = t.id), '[]'::jsonb) as task_assignees,
    coalesce((select jsonb_agg(h.member_id order by h.created_at) from public.task_helpers h where h.task_id = t.id), '[]'::jsonb) as task_helpers,
    coalesce((select jsonb_agg(f.file_id order by f.created_at) from public.task_files f where f.task_id = t.id), '[]'::jsonb) as task_files,
    coalesce((select jsonb_agg(to_jsonb(c) order by c.id) from public.task_checklist_items c where c.task_id = t.id), '[]'::jsonb) as task_checklist_items,
    coalesce((select jsonb_agg(to_jsonb(cm) || jsonb_build_object('task_comment_reactions',
      coalesce((select jsonb_agg(jsonb_build_object('member_id', r.member_id, 'emoji', r.emoji))
        from public.task_comment_reactions r where r.comment_id = cm.id), '[]'::jsonb)) order by cm.id)
      from public.task_comments cm where cm.task_id = t.id), '[]'::jsonb) as task_comments
  from public.tasks t where t.project_id = $1 order by t.id`;

async function projectOfTask(query: Query, taskId: number): Promise<string> {
  const row = await selectOneJson(query, "select project_id from public.tasks where id = $1", [taskId]);
  if (!row) throw new BadRequestException("과제를 찾을 수 없습니다.");
  return row.project_id;
}

// 첫 담당자의 이름·아바타·색을 과제 카드에 적는다(화면 쪽과 같은 규칙).
async function firstAssignee(query: Query, memberId: string) {
  const member = await selectOneJson(query, "select name, avatar, color from public.members where id = $1", [memberId]);
  if (!member) throw new BadRequestException("담당자를 찾을 수 없습니다.");
  return member;
}

// 누가 과제를 만들고 고칠 수 있는지(팀장·부팀장·담당자 등), 개인 일정을 누가 보는지는 권한 규칙(RLS)과 DB 함수가 정한다.
// 권한이 없으면 수정·삭제는 아무 행도 바꾸지 않는다(Supabase 직접 호출 때와 같음).
@Controller()
@UseGuards(AuthGuard)
export class TasksController {
  constructor(private readonly db: Db) {}

  @Get("projects/:projectId/tasks")
  listTasks(@UserId() userId: string, @Param("projectId") projectId: string) {
    return this.db.asUser(userId, async (query) => (await selectJson(query, TASKS_SQL, [projectId])).map(mapTask));
  }

  @Post("projects/:projectId/tasks")
  createTask(@UserId() userId: string, @Param("projectId") projectId: string, @Body() body: CreateTaskDto) {
    return this.db.asUser(userId, async (query) => {
      // 팀장·부팀장은 누구에게나, 팀원은 본인이 담당자에 들어 있을 때만 만든다(검사는 DB 함수 create_task).
      // 새 과제는 늘 예정에서 시작한다(status는 예전 화면과의 호환을 위해 받기만 하고, 예정이 아니면 DB가 거부).
      if (body.status !== "todo") throw new BadRequestException("새 과제는 예정 단계에서 시작합니다.");
      const [row] = await query<{ id: number }>(
        "select public.create_task($1, $2, $3::uuid[], $4, $5, $6::text[]) as id",
        [projectId, body.title, body.assigneeIds, body.priority ?? "mid", body.due ?? "", body.tags ?? []]);
      // 만든 사람은 팀장·부팀장이거나 담당자이므로 tasks_update 정책으로 시작일을 넣을 수 있다.
      if (body.startDate) await query("update public.tasks set start_date = $2 where id = $1", [row.id, body.startDate]);
      const assignees = [...new Set(body.assigneeIds)];
      // 세부 업무 담당자는 이 과제의 담당자 중에서만(아니면 담당자 없음으로). 빈 줄은 건너뛴다.
      for (const item of body.checklist ?? []) {
        const text = item.text.trim();
        if (!text) continue;
        const who = item.assigneeMemberId && assignees.includes(item.assigneeMemberId) ? item.assigneeMemberId : null;
        await query("insert into public.task_checklist_items(task_id, text, assignee_member_id) values ($1, $2, $3)", [row.id, text, who]);
      }
      const task = (await selectJson(query, `select * from (${TASKS_SQL}) all_tasks where id = $2`, [projectId, row.id]))[0];
      return mapTask(task);
    });
  }

  @Put("tasks/:taskId/status")
  @HttpCode(204)
  async updateStatus(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Body() body: TaskStatusDto) {
    await this.db.asUser(userId, (query) => query("update public.tasks set status = $2 where id = $1", [taskId, body.status]));
  }

  @Patch("tasks/:taskId")
  @HttpCode(204)
  async updateDetails(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Body() patch: TaskPatchDto) {
    await this.db.asUser(userId, async (query) => {
      const updates: Record<string, unknown> = {};
      if (patch.title !== undefined) updates.title = patch.title.trim();
      if (patch.priority !== undefined) updates.priority = patch.priority;
      if (patch.due !== undefined) updates.due = patch.due;
      if (patch.tags !== undefined) updates.tags = patch.tags;
      if (patch.startDate !== undefined) updates.start_date = patch.startDate;
      if (patch.assigneeIds !== undefined) {
        const first = await firstAssignee(query, patch.assigneeIds[0]);
        updates.assignee = first.name;
        updates.avatar = first.avatar;
      }
      const columns = Object.keys(updates);
      if (columns.length > 0) {
        // 칸 이름은 위의 고정 목록에서만 온다(요청 값이 SQL에 들어가지 않음).
        const sets = columns.map((column, i) => `${column} = $${i + 2}${column === "tags" ? "::text[]" : ""}`).join(", ");
        await query(`update public.tasks set ${sets} where id = $1`, [taskId, ...columns.map((c) => updates[c])]);
      }
      if (patch.assigneeIds !== undefined) {
        await query("delete from public.task_assignees where task_id = $1", [taskId]);
        await query("insert into public.task_assignees(task_id, member_id) select $1, unnest($2::uuid[])", [taskId, patch.assigneeIds]);
        // 과제 담당자에서 빠진 사람이 맡던 세부 업무는 담당자 없음으로.
        await query("update public.task_checklist_items set assignee_member_id = null where task_id = $1 and assignee_member_id <> all($2::uuid[])", [taskId, patch.assigneeIds]);
      }
    });
  }

  // 과제에 연결된 팀·개인 일정도 함께 지운다(연결은 ON DELETE SET NULL이라 과제만 지우면 일정이 남는다).
  @Delete("tasks/:taskId")
  @HttpCode(204)
  async deleteTask(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number) {
    await this.db.asUser(userId, async (query) => {
      const task = await selectOneJson(query, "select team_schedule_event_id, personal_schedule_event_id from public.tasks where id = $1", [taskId]);
      if (!task) throw new BadRequestException("과제를 찾을 수 없습니다.");
      await query("delete from public.tasks where id = $1", [taskId]);
      const eventIds = [task.team_schedule_event_id, task.personal_schedule_event_id].filter((id) => id !== null);
      if (eventIds.length) await query("delete from public.schedule_events where id = any($1::bigint[])", [eventIds]);
    });
  }

  // 도우미 넣기·빼기와 워크스페이스 파일 연결·끊기. 누가 할 수 있는지는 DB 함수(set_task_helper, set_task_file)가 정한다.
  @Put("tasks/:taskId/helpers/:memberId")
  @HttpCode(204)
  async setHelper(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Param("memberId", new ParseUUIDPipe()) memberId: string, @Body() body: ActiveDto) {
    await this.db.asUser(userId, (query) => query("select public.set_task_helper($1, $2, $3)", [taskId, memberId, body.active]));
  }

  @Put("tasks/:taskId/files/:fileId")
  @HttpCode(204)
  async setFile(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Param("fileId", ParseIntPipe) fileId: number, @Body() body: ActiveDto) {
    await this.db.asUser(userId, (query) => query("select public.set_task_file($1, $2, $3)", [taskId, fileId, body.active]));
  }

  @Put("tasks/:taskId/schedule-link")
  @HttpCode(204)
  async setScheduleLink(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Body() body: ScheduleLinkDto) {
    const column = body.field === "team" ? "team_schedule_event_id" : "personal_schedule_event_id";
    await this.db.asUser(userId, (query) => query(`update public.tasks set ${column} = $2 where id = $1`, [taskId, body.eventId]));
  }

  @Post("tasks/:taskId/checklist")
  addChecklistItem(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Body() body: ChecklistDto) {
    const text = body.text.trim();
    if (!text) throw new BadRequestException("세부 업무 내용을 입력해주세요.");
    return this.db.asUser(userId, async (query) => {
      const [row] = await query<{ id: number }>("insert into public.task_checklist_items(task_id, text, assignee_member_id) values ($1, $2, $3) returning id",
        [taskId, text, body.assigneeMemberId ?? null]);
      return mapChecklistItem(await selectOneJson(query, "select * from public.task_checklist_items where id = $1", [row.id]));
    });
  }

  @Put("checklist/:itemId")
  @HttpCode(204)
  async toggleChecklistItem(@UserId() userId: string, @Param("itemId", ParseIntPipe) itemId: number, @Body() body: DoneDto) {
    await this.db.asUser(userId, (query) => query("update public.task_checklist_items set done = $2 where id = $1", [itemId, body.done]));
  }

  // 세부 업무 담당자 바꾸기(그 과제의 담당자 중에서만, DB 트리거가 확인)와 삭제. 권한이 없으면 아무 행도 바뀌지 않는다.
  @Put("checklist/:itemId/assignee")
  @HttpCode(204)
  async setChecklistAssignee(@UserId() userId: string, @Param("itemId", ParseIntPipe) itemId: number, @Body() body: ChecklistAssigneeDto) {
    await this.db.asUser(userId, (query) => query("update public.task_checklist_items set assignee_member_id = $2 where id = $1", [itemId, body.memberId]));
  }

  @Delete("checklist/:itemId")
  @HttpCode(204)
  async deleteChecklistItem(@UserId() userId: string, @Param("itemId", ParseIntPipe) itemId: number) {
    await this.db.asUser(userId, (query) => query("delete from public.task_checklist_items where id = $1", [itemId]));
  }

  @Post("tasks/:taskId/comments")
  addComment(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Body() body: TextDto) {
    const text = body.text.trim();
    if (!text) throw new BadRequestException("댓글 내용을 입력해주세요.");
    return this.db.asUser(userId, async (query) => {
      const me = await myMember(query, await projectOfTask(query, taskId));
      const [row] = await query<{ id: number }>(
        `insert into public.task_comments(task_id, member_id, author, avatar, date, text) values ($1, $2, $3, $4, ${TODAY_SQL}, $5) returning id`,
        [taskId, me.id, me.name, me.avatar, text]);
      return mapTaskComment(await selectOneJson(query, "select * from public.task_comments where id = $1", [row.id]));
    });
  }

  // 검토 반려: 검토 중 → 진행 중 + 반려 사유를 "반려 피드백" 댓글로(권한·상태 확인은 DB 함수가 한다).
  @Post("tasks/:taskId/reject")
  rejectReview(@UserId() userId: string, @Param("taskId", ParseIntPipe) taskId: number, @Body() body: TextDto) {
    return this.db.asUser(userId, async (query) => {
      const [{ id }] = await query<{ id: number }>("select public.reject_task_review($1, $2) as id", [taskId, body.text]);
      return mapTaskComment(await selectOneJson(query, "select * from public.task_comments where id = $1", [id]));
    });
  }

  @Put("task-comments/:commentId/reaction")
  @HttpCode(204)
  async setCommentReaction(@UserId() userId: string, @Param("commentId", ParseIntPipe) commentId: number, @Body() body: ReactionDto) {
    await this.db.asUser(userId, async (query) => {
      const comment = await selectOneJson(query, "select t.project_id from public.task_comments c join public.tasks t on t.id = c.task_id where c.id = $1", [commentId]);
      if (!comment) throw new BadRequestException("댓글을 찾을 수 없습니다.");
      const me = await myMember(query, comment.project_id);
      if (body.active) {
        await query("insert into public.task_comment_reactions(comment_id, member_id, emoji) values ($1, $2, $3) on conflict do nothing", [commentId, me.id, body.emoji]);
      } else {
        await query("delete from public.task_comment_reactions where comment_id = $1 and member_id = $2 and emoji = $3", [commentId, me.id, body.emoji]);
      }
    });
  }

  // ── 일정 ──
  // 남의 "제목 숨김" 개인 일정은 응답에서부터 제목을 "바쁨"으로 바꿔 보낸다(화면에서만 가리면 네트워크 응답·툴팁·알림으로 샌다).
  @Get("projects/:projectId/schedule")
  listEvents(@UserId() userId: string, @Param("projectId") projectId: string) {
    return this.db.asUser(userId, async (query) =>
      (await selectJson(query, `select e.*, ${MASKED_TITLE_SQL} from public.schedule_events e where e.project_id = $1 order by e.date, e.id`, [projectId])).map(mapVisibleEvent));
  }

  // 메인 화면 프로젝트 카드용: 내가 참여한 모든 프로젝트의 오늘(한국 시간) 이후 일정. 볼 수 있는 일정은 권한 규칙이 정하고,
  // 남의 "제목 숨김" 개인 일정은 제목을 "바쁨"으로 바꿔 보낸다(프로젝트 일정 화면과 같은 표시).
  @Get("me/upcoming-events")
  upcomingEvents(@UserId() userId: string) {
    return this.db.asUser(userId, async (query) =>
      (await selectJson(query, `
        select e.*, p.name as project_name, ${MASKED_TITLE_SQL}
        from public.schedule_events e
        join public.projects p on p.id = e.project_id
        where e.project_id in (select project_id from public.members where user_id = auth.uid())
          and coalesce(e.end_date, e.date) >= ${TODAY_SQL}
        order by e.date, e.id
        limit 300`)).map((row) => ({
        ...mapVisibleEvent(row),
        projectId: row.project_id,
        projectName: row.project_name,
      })));
  }

  // 메인 화면 "전체 일정" 달력용: 내가 참여한 모든 프로젝트의 일정 중 from~to(양끝 포함)와 겹치는 것. 지난 일정도 포함한다.
  // 볼 수 있는 일정·제목 가리기는 위의 오늘 이후 목록과 같다. 한 번에 최대 100일까지만 조회한다.
  @Get("me/schedule-events")
  allMyEvents(@UserId() userId: string, @QueryParam("from") from?: string, @QueryParam("to") to?: string) {
    if (!from || !to || !DATE.test(from) || !DATE.test(to) || from > to) throw new BadRequestException("조회할 기간(from, to: YYYY-MM-DD)을 올바르게 입력해주세요.");
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 100) throw new BadRequestException("한 번에 100일까지만 조회할 수 있습니다.");
    return this.db.asUser(userId, async (query) =>
      (await selectJson(query, `
        select e.*, p.name as project_name, ${MASKED_TITLE_SQL}
        from public.schedule_events e
        join public.projects p on p.id = e.project_id
        where e.project_id in (select project_id from public.members where user_id = auth.uid())
          and e.date <= $2::date and coalesce(e.end_date, e.date) >= $1::date
        order by e.date, e.id
        limit 1000`, [from, to])).map((row) => ({
        ...mapVisibleEvent(row),
        projectId: row.project_id,
        projectName: row.project_name,
      })));
  }

  // 개인 일정의 주인은 로그인한 사용자의 팀원 행(화면이 보낸 값이 아님). 공개 범위 기본값은 나만 보기.
  @Post("projects/:projectId/schedule")
  addEvent(@UserId() userId: string, @Param("projectId") projectId: string, @Body() body: CreateEventDto) {
    return this.db.asUser(userId, async (query) => {
      const personal = body.scope === "personal";
      const ownerId = personal ? (await myMember(query, projectId)).id : null;
      const visibility = personal ? body.visibility ?? "private" : null;
      const [row] = await query<{ id: number }>(
        `insert into public.schedule_events(project_id, title, date, end_date, type, scope, owner_member_id, visibility, hide_title)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [projectId, body.title.trim(), body.date, body.endDate || null, body.type, body.scope, ownerId, visibility,
          personal && visibility === "shared" ? !!body.hideTitle : false]);
      return mapScheduleEvent(await selectOneJson(query, "select * from public.schedule_events where id = $1", [row.id]));
    });
  }

  @Patch("schedule/:eventId")
  @HttpCode(204)
  async updateEvent(@UserId() userId: string, @Param("eventId", ParseIntPipe) eventId: number, @Body() patch: EventPatchDto) {
    const updates: Record<string, unknown> = {};
    if (patch.title !== undefined) updates.title = patch.title.trim();
    if (patch.date !== undefined) updates.date = patch.date;
    if (patch.endDate !== undefined) updates.end_date = patch.endDate || null;
    if (patch.type !== undefined) updates.type = patch.type;
    if (patch.visibility !== undefined) updates.visibility = patch.visibility;
    if (patch.hideTitle !== undefined) updates.hide_title = patch.hideTitle;
    const columns = Object.keys(updates);
    if (columns.length === 0) return;
    const sets = columns.map((column, i) => `${column} = $${i + 2}`).join(", ");
    await this.db.asUser(userId, (query) => query(`update public.schedule_events set ${sets} where id = $1`, [eventId, ...columns.map((c) => updates[c])]));
  }

  @Delete("schedule/:eventId")
  @HttpCode(204)
  async removeEvent(@UserId() userId: string, @Param("eventId", ParseIntPipe) eventId: number) {
    await this.db.asUser(userId, (query) => query("delete from public.schedule_events where id = $1", [eventId]));
  }
}
