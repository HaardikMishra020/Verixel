import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { Db } from "../db/db";
import { PipelineQueue } from "../queue/pipeline-queue";
import type { AuthedRequest } from "../auth/auth.guard";
import { DocumentsService } from "./documents.service";
import { toCsv, toXlsx } from "./export";
import { LayoutService } from "./layout.service";
import { LearningService } from "../learning/learning.service";
import { RulesService } from "../learning/rules.service";
import { AuditService } from "../learning/audit.service";
import type { LayoutMapping, RuleProposal } from "@verixel/core";

@Controller("documents")
export class DocumentsController {
  constructor(
    private readonly db: Db, private readonly queue: PipelineQueue,
    private readonly docs: DocumentsService, private readonly layout: LayoutService,
    private readonly learning: LearningService, private readonly rules: RulesService, private readonly audits: AuditService,
  ) {}

  /** Say it in words, structured: what a proposed rule would change here and on approved documents. */
  @Post(":id/rules/preview")
  previewRule(@Param("id", ParseUUIDPipe) id: string, @Body() body: RuleProposal) { return this.rules.preview(id, body); }

  /** Words → a draft rule by the instruction interpreter (AI, when it is on). Returns the draft; saves nothing. */
  @Post(":id/rules/interpret")
  interpretRule(@Param("id", ParseUUIDPipe) id: string, @Body() body: { instruction?: string }) {
    return this.rules.interpret(id, body?.instruction ?? "");
  }

  /** Save a proposed rule as a candidate (only after a clean preview), and read the document again with it. */
  @Post(":id/rules")
  createRule(@Param("id", ParseUUIDPipe) id: string, @Body() body: RuleProposal, @Req() req: AuthedRequest) {
    return this.rules.create(id, body, req.user);
  }

  @Get()
  list() {
    return this.db.query(
      `select d.id, d.status, d.decline_reason, d.summary, d.created_at, d.updated_at, f.original_name, f.kind,
              p.profile->>'id' as profile
       from documents d join files f on f.id = d.file_id left join layout_profiles p on p.id = d.matched_profile_id
       order by d.created_at desc limit 200`);
  }

  @Get(":id")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.docs.view(id);
  }

  /** The original file, unchanged, for the page pane. */
  @Get(":id/file")
  async file(@Param("id", ParseUUIDPipe) id: string, @Res() res: Response) {
    const f = await this.docs.file(id);
    res.setHeader("Content-Type", f.mime);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.name)}"`);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(f.bytes);
  }

  @Get(":id/pages/:page/elements")
  elements(@Param("id", ParseUUIDPipe) id: string, @Param("page", ParseIntPipe) page: number) {
    return this.docs.elements(id, page);
  }

  /** Edit a value. It must be found on the page, or be marked not on the page with a reason. */
  @Post(":id/corrections")
  async correct(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest,
          @Body() body: { value_ref?: string; raw?: string; not_on_page?: boolean; reason?: string }) {
    const r = await this.docs.correct(id, req.user, body ?? {});
    // A correction counts against the layout that read the value, and is kept as an example.
    await this.learnFrom(id, body?.value_ref, req.user);
    return r;
  }

  /** Accept or dismiss a repair suggestion. Accepting is a correction against the layout, like an edit. */
  @Post(":id/repairs/:repairId/:decision")
  async repair(@Param("id", ParseUUIDPipe) id: string, @Param("repairId", ParseUUIDPipe) repairId: string,
               @Param("decision") decision: string, @Req() req: AuthedRequest) {
    if (decision !== "accept" && decision !== "dismiss") throw new BadRequestException("accept or dismiss");
    const r = await this.docs.decideRepair(id, repairId, req.user, decision === "accept");
    // One repair is one correction against the layout, however many cells it touched.
    if ("corrected" in r && r.corrected[0]) await this.learnFrom(id, r.corrected[0], req.user);
    return r;
  }

  /**
   * After a correction: a known-answer copy checks it against its answer; otherwise it teaches,
   * unless the reviewer's corrections are held back after an audit mistake (5.3).
   */
  private async learnFrom(id: string, valueRef: string | undefined, user: AuthedRequest["user"]) {
    if (await this.audits.isAudit(id)) return this.audits.onCorrected(id, valueRef, user);
    if (await this.audits.isHeld(user.email)) return this.audits.markHeld(id, user.email);
    await this.learning.onCorrected(id, valueRef);
  }

  @Post(":id/approve")
  async approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest,
          @Body() body: { accepted?: { value_ref: string; reason: string }[] }) {
    const r = await this.docs.approve(id, req.user, body?.accepted ?? []);
    // A known-answer copy is scored against its answers and teaches nothing; the reviewer is not told.
    if (await this.audits.isAudit(id)) {
      await this.audits.onApproved(id, req.user);
      return { ...r, learning: { promoted: false, reason: null } };
    }
    // An approval counts for the layout, and may earn a candidate its trust (after replay).
    const learning = await this.learning.onApproved(id, req.user.email);
    return { ...r, learning };
  }

  /** Map on the page: the current mapping, a preview of a new one, or save it and re-read. */
  @Get(":id/layout")
  getLayout(@Param("id", ParseUUIDPipe) id: string) {
    return this.layout.get(id);
  }

  @Post(":id/layout/preview")
  previewLayout(@Param("id", ParseUUIDPipe) id: string, @Body() body: LayoutMapping) {
    return this.layout.preview(id, body);
  }

  @Post(":id/layout")
  saveLayout(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest, @Body() body: LayoutMapping) {
    return this.layout.save(id, req.user, body);
  }

  @Get(":id/export.csv")
  async csv(@Param("id", ParseUUIDPipe) id: string, @Res() res: Response) {
    const { doc, extracted, columns } = await this.docs.exportData(id);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${exportName(doc.original_name)}.csv"`);
    res.end("﻿" + toCsv(extracted, columns)); // BOM so Excel reads UTF-8
  }

  @Get(":id/export.xlsx")
  async xlsx(@Param("id", ParseUUIDPipe) id: string, @Res() res: Response) {
    const { doc, extracted, columns, fields } = await this.docs.exportData(id);
    const buf = await toXlsx(extracted, fields, columns, {
      "Source file": doc.original_name, "Read with": String(doc.profile ?? ""), "Document id": doc.id,
    });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${exportName(doc.original_name)}.xlsx"`);
    res.end(buf);
  }

  /** Run the pipeline again, e.g. after a password is supplied or a profile changed. */
  @Post(":id/reprocess")
  async reprocess(@Param("id", ParseUUIDPipe) id: string, @Body() body: { password?: string } = {}) {
    const [doc] = await this.db.query<{ status: string }>("select status from documents where id = $1", [id]);
    if (!doc) throw new NotFoundException();
    if (doc.status === "approved") return { queued: false, reason: "approved documents are locked" };
    await this.db.query("update documents set status = 'received', updated_at = now() where id = $1", [id]);
    await this.queue.enqueue(id, body?.password);
    return { queued: true };
  }
}

const exportName = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_") + "-verixel";
