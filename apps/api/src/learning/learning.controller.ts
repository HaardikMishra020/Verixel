import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import { AdminOnly, type AuthedRequest } from "../auth/auth.guard";
import { LearningService } from "./learning.service";
import { RulesService } from "./rules.service";
import { AuditService } from "./audit.service";

/** The Learning page: every learned layout, where it came from, how it is doing, and a switch. */
@Controller("learning")
export class LearningController {
  constructor(private readonly learning: LearningService, private readonly rules: RulesService, private readonly audits: AuditService) {}

  /** Known-answer audits and reviewer holds (5.3). Admins only: reviewers must not tell audit copies apart. */
  @AdminOnly()
  @Get("audits")
  listAudits() { return this.audits.list(); }

  /** Put a copy of an approved document into the review queue as a known-answer item. */
  @AdminOnly()
  @Post("audits")
  createAudit(@Body() body: { document_id?: string }, @Req() req: AuthedRequest) {
    return this.audits.create(body?.document_id ?? "", req.user);
  }

  @AdminOnly()
  @Post("holds/:id/clear")
  clearHold(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.audits.clearHold(id, req.user); }

  @Get("profiles")
  list() { return this.learning.list(); }

  @Get("ai")
  ai() { return this.learning.aiSpend(); }

  @AdminOnly()
  @Post("profiles/:id/retire")
  retire(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.learning.retire(id, req.user); }

  @AdminOnly()
  @Post("profiles/:id/restore")
  restore(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.learning.restore(id, req.user); }

  @AdminOnly()
  @Post("profiles/:id/evaluate")
  evaluate(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.learning.evaluate(id, req.user.email); }

  @Get("aliases")
  aliases() { return this.learning.aliases(); }

  @AdminOnly()
  @Post("aliases/:id/:onOff")
  setAlias(@Param("id", ParseUUIDPipe) id: string, @Param("onOff") onOff: string, @Req() req: AuthedRequest) {
    return this.learning.setAlias(id, onOff === "on", req.user);
  }

  @Get("examples")
  examples() { return this.learning.examples(); }

  @AdminOnly()
  @Post("examples/:id/:onOff")
  setExample(@Param("id", ParseUUIDPipe) id: string, @Param("onOff") onOff: string, @Req() req: AuthedRequest) {
    return this.learning.setExample(id, onOff === "on", req.user);
  }

  @Get("profiles/:id/replay")
  replay(@Param("id", ParseUUIDPipe) id: string) { return this.learning.replay(id); }

  // ── Rules ───────────────────────────────────────────────────────────────

  @Get("rules")
  listRules() { return this.rules.list(); }

  @Get("rules/:id/replay")
  replayRule(@Param("id", ParseUUIDPipe) id: string) { return this.rules.replayById(id); }

  /** A second person agrees with a rule (its author cannot). */
  @Post("rules/:id/approve")
  approveRule(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.rules.approve(id, req.user); }

  /** Every layout of the bank: a second person and a clean replay on the wider scope. */
  @Post("rules/:id/widen")
  widenRule(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.rules.widen(id, req.user); }

  @AdminOnly()
  @Post("rules/:id/retire")
  retireRule(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.rules.retire(id, req.user); }

  @AdminOnly()
  @Post("rules/:id/restore")
  restoreRule(@Param("id", ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.rules.restore(id, req.user); }
}
