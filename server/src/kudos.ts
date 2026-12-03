import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put, UseGuards } from "@nestjs/common";
import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from "class-validator";
import { AuthGuard, UserId } from "./auth.js";
import { Db, selectJson, selectOneJson } from "./db.js";
import { containsProfanity } from "./profanity.js";

// 칭찬 카드(동료 평가 화면): 팀원에게 고마웠던 점을 짧게 남긴다.
// 누가 보내고 보는지, 숨기기·지우기 권한은 DB(send_kudos, set_kudos_hidden, RLS)가 정한다. 비속어와 비난 표현만 여기서 막는다.

// 칭찬만 쓰는 자리라 비난·불평 표현도 받지 않는다(화면 src/components/KudosBoard.tsx의 같은 목록과 맞춘다).
export const KUDOS_NEGATIVE_RE = /최악|망쳤|망했|짜증|답답|무능|한심|쓰레기|민폐|무임승차|하는\s?게\s?없|아무것도\s?안\s?했|노답|빡치|꼴보기/;

class SendKudosDto {
  @IsUUID() toMemberId!: string;
  @IsString() @MaxLength(300) text!: string;
  @IsOptional() @ValidateIf((dto: SendKudosDto) => dto.taskId !== null) @IsInt() taskId?: number | null;
}

class HiddenDto {
  @IsBoolean() hidden!: boolean;
}

const KUDOS_SQL = `
  select k.id, k.project_id, k.from_member_id, k.to_member_id, k.task_id, t.title as task_title, k.text, k.hidden, k.created_at
  from public.project_kudos k left join public.tasks t on t.id = k.task_id`;

function mapKudos(row: Record<string, any>) {
  return {
    id: Number(row.id),
    projectId: row.project_id,
    fromMemberId: row.from_member_id ?? null,
    toMemberId: row.to_member_id,
    taskId: row.task_id === null ? null : Number(row.task_id),
    taskTitle: row.task_title ?? null,
    text: row.text,
    hidden: !!row.hidden,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

@Controller()
@UseGuards(AuthGuard)
export class KudosController {
  constructor(private readonly db: Db) {}

  @Get("projects/:projectId/kudos")
  list(@UserId() userId: string, @Param("projectId") projectId: string) {
    return this.db.asUser(userId, async (query) =>
      (await selectJson(query, `${KUDOS_SQL} where k.project_id = $1 order by k.created_at desc, k.id desc limit 500`, [projectId])).map(mapKudos));
  }

  @Post("projects/:projectId/kudos")
  send(@UserId() userId: string, @Param("projectId") projectId: string, @Body() body: SendKudosDto) {
    const text = body.text.trim();
    if (!text) throw new BadRequestException("칭찬 내용을 입력해주세요.");
    if (containsProfanity(text)) throw new BadRequestException("칭찬 카드에 부적절한 표현(비속어)이 포함되어 있어 보낼 수 없습니다.");
    if (KUDOS_NEGATIVE_RE.test(text)) throw new BadRequestException("칭찬 카드에는 고마웠던 점만 적어 주세요. 아쉬운 점은 동료 평가 코멘트로 남길 수 있어요.");
    return this.db.asUser(userId, async (query) => {
      const [{ id }] = await query<{ id: number }>("select public.send_kudos($1, $2, $3, $4) as id", [projectId, body.toMemberId, text, body.taskId ?? null]);
      return mapKudos((await selectOneJson(query, `${KUDOS_SQL} where k.id = $1`, [id]))!);
    });
  }

  @Put("kudos/:kudosId/hidden")
  @HttpCode(204)
  async setHidden(@UserId() userId: string, @Param("kudosId", ParseIntPipe) kudosId: number, @Body() body: HiddenDto) {
    await this.db.asUser(userId, (query) => query("select public.set_kudos_hidden($1, $2)", [kudosId, body.hidden]));
  }

  // 보낸 사람과 팀장·부팀장만 지울 수 있다(권한이 없으면 아무 행도 지워지지 않는다).
  @Delete("kudos/:kudosId")
  @HttpCode(204)
  async remove(@UserId() userId: string, @Param("kudosId", ParseIntPipe) kudosId: number) {
    await this.db.asUser(userId, (query) => query("delete from public.project_kudos where id = $1", [kudosId]));
  }
}
