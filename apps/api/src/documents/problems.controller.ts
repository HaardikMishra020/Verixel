import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UnprocessableEntityException } from "@nestjs/common";
import { Db } from "../db/db";
import { AdminOnly, type AuthedRequest } from "../auth/auth.guard";

/** "Report a problem" from the review screen: the note plus where the tester was looking. */
@Controller()
export class ProblemsController {
  constructor(private readonly db: Db) {}

  @Post("documents/:id/problems")
  async report(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest,
               @Body() body: { message?: string; page?: number; value_ref?: string; context?: unknown }) {
    if (!body?.message?.trim()) throw new UnprocessableEntityException("describe the problem");
    const [r] = await this.db.query(
      `insert into problem_reports (document_id, page, value_ref, message, context, reported_by)
       values ($1,$2,$3,$4,$5,$6) returning id, created_at`,
      [id, body.page ?? null, body.value_ref ?? null, body.message.trim().slice(0, 4000),
       body.context ? JSON.stringify(body.context).slice(0, 20000) : null, req.user.id]);
    return r;
  }

  @AdminOnly()
  @Get("problems")
  list() {
    return this.db.query(
      `select r.id, r.document_id, r.page, r.value_ref, r.message, r.state, r.created_at, u.email as reported_by,
              f.original_name
       from problem_reports r left join users u on u.id = r.reported_by
       left join documents d on d.id = r.document_id left join files f on f.id = d.file_id
       order by r.created_at desc limit 200`);
  }
}
