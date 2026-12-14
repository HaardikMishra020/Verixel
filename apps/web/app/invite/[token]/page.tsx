"use client";
import { use, useEffect, useState } from "react";
import { postJson } from "../../lib/api";

export default function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    postJson("/auth/redeem", { token })
      .then(() => window.location.replace("/"))
      .catch((e: Error) => setError(e.message));
  }, [token]);
  return (
    <div className="narrow">
      <h1>Signing you in…</h1>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
