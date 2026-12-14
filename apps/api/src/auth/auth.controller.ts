import { BadRequestException, Body, Controller, Get, Post, Req, Res, UnauthorizedException } from "@nestjs/common";
import type { Response } from "express";
import { AdminOnly, Public, type AuthedRequest } from "./auth.guard";
import { AuthService, readCookie, SESSION_COOKIE } from "./auth.service";

const secure = () => process.env.COOKIE_SECURE === "true";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post("redeem")
  async redeem(@Body() body: { token?: string }, @Res({ passthrough: true }) res: Response) {
    if (!body?.token) throw new BadRequestException("token required");
    const r = await this.auth.redeem(body.token);
    if (!r) throw new UnauthorizedException("this invite link is used, expired or wrong; ask for a new one");
    res.cookie(SESSION_COOKIE, r.session, {
      httpOnly: true, sameSite: "lax", secure: secure(), maxAge: r.maxAgeSeconds * 1000, path: "/",
    });
    return r.user;
  }

  @Get("me")
  me(@Req() req: AuthedRequest) {
    return req.user;
  }

  @Post("logout")
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readCookie(req.headers.cookie, SESSION_COOKIE));
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  }

  @AdminOnly()
  @Post("invites")
  async invite(@Req() req: AuthedRequest, @Body() body: { email?: string; name?: string; role?: "admin" | "reviewer" }) {
    if (!body?.email || !body.name) throw new BadRequestException("email and name required");
    const role = body.role === "admin" ? "admin" : "reviewer";
    const { user, token } = await this.auth.invite(body.email, body.name, role, req.user.id);
    return { user, path: `/invite/${token}` };
  }

  @AdminOnly()
  @Get("users")
  users() {
    return this.auth.listUsers();
  }
}
