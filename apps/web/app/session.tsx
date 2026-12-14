"use client";
import { useEffect, useState } from "react";
import { api, AuthError, postJson } from "./lib/api";

interface User { email: string; name: string; role: string }

export function SessionBadge() {
  const [user, setUser] = useState<User | null | "none">(null);
  useEffect(() => {
    api<User>("/auth/me").then(setUser).catch((e) => setUser(e instanceof AuthError ? "none" : null));
  }, []);
  if (user === null) return null;
  if (user === "none") return <span className="muted">Not signed in</span>;
  return (
    <span className="muted">
      {user.name} · <button className="link" onClick={() => postJson("/auth/logout", {}).then(() => location.reload())}>Sign out</button>
    </span>
  );
}

export function SignInNotice() {
  return (
    <div className="notice">
      <strong>Sign in with your invite link.</strong> Verixel is open to invited testers only. Ask an admin for a link;
      it works once and signs you in on this browser.
    </div>
  );
}
