import { CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException, ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { AuthService, readCookie, SESSION_COOKIE, type User } from "./auth.service";

export const PUBLIC = "vx:public";
export const ADMIN = "vx:admin";
/** Routes anyone may call: health and redeeming an invite. */
export const Public = () => SetMetadata(PUBLIC, true);
export const AdminOnly = () => SetMetadata(ADMIN, true);

export type AuthedRequest = Request & { user: User };

/** Every route needs a session unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const user = await this.auth.userForSession(readCookie(req.headers.cookie, SESSION_COOKIE));
    if (!user) throw new UnauthorizedException("sign in with your invite link");
    if (this.reflector.getAllAndOverride<boolean>(ADMIN, targets) && user.role !== "admin") {
      throw new ForbiddenException("admins only");
    }
    req.user = user;
    return true;
  }
}
