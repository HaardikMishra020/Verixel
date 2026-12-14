import { Injectable } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { Db } from "../db/db";

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "reviewer";
}

export const SESSION_COOKIE = "vx_session";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

@Injectable()
export class AuthService {
  constructor(private readonly db: Db) {}

  private async setting(key: string, fallback: number): Promise<number> {
    const [r] = await this.db.query<{ value: unknown }>(
      "select value from settings where key = $1 order by version desc limit 1", [key]);
    return Number(r?.value ?? fallback);
  }

  /** Create (or reuse) a user and a one-time invite token. Returns the raw token: show it once. */
  async invite(email: string, name: string, role: User["role"], createdBy: string | null) {
    const [user] = await this.db.query<User>(
      `insert into users (email, name, role) values (lower($1), $2, $3)
       on conflict (email) do update set name = excluded.name, role = excluded.role, disabled = false
       returning id, email, name, role`, [email, name, role]);
    const token = newToken();
    const days = await this.setting("auth.invite_days", 7);
    await this.db.query(
      `insert into invites (token_hash, user_id, created_by, expires_at) values ($1, $2, $3, now() + make_interval(days => $4))`,
      [hash(token), user!.id, createdBy, days]);
    return { user: user!, token };
  }

  /** Exchange an unused, unexpired invite for a session. */
  async redeem(token: string) {
    const [inv] = await this.db.query<{ user_id: string }>(
      `update invites set used_at = now()
       where token_hash = $1 and used_at is null and expires_at > now()
       returning user_id`, [hash(token)]);
    if (!inv) return null;
    const [user] = await this.db.query<User>(
      "select id, email, name, role from users where id = $1 and not disabled", [inv.user_id]);
    if (!user) return null;
    const session = newToken();
    const days = await this.setting("auth.session_days", 30);
    await this.db.query(
      `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`,
      [hash(session), user.id, days]);
    return { user, session, maxAgeSeconds: days * 86400 };
  }

  async userForSession(session: string | undefined): Promise<User | null> {
    if (!session) return null;
    const [user] = await this.db.query<User>(
      `update sessions s set last_seen = now() from users u
       where s.token_hash = $1 and s.expires_at > now() and u.id = s.user_id and not u.disabled
       returning u.id, u.email, u.name, u.role`, [hash(session)]);
    return user ?? null;
  }

  async logout(session: string | undefined) {
    if (session) await this.db.query("delete from sessions where token_hash = $1", [hash(session)]);
  }

  listUsers() {
    return this.db.query("select id, email, name, role, disabled, created_at from users order by created_at");
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}
