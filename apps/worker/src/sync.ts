import { DEFINITIONS } from "@verixel/core";
import { q } from "./db.js";
import { loadProfileFiles } from "./profiles.js";

/** Definitions and hand-written profiles are data in the repository; mirror them into the database. */
export async function syncDefinitionsAndProfiles() {
  for (const def of Object.values(DEFINITIONS)) {
    await q(
      `insert into document_types (name, version, pattern, definition) values ($1,$2,$3,$4)
       on conflict (name, version) do nothing`,
      [def.name, def.version, def.pattern, JSON.stringify(def)],
    );
  }
  const profiles = loadProfileFiles();
  for (const p of profiles) {
    await q(
      `insert into layout_profiles (document_type, fingerprint, version, profile, scope, state, source)
       values ($1, '', $2, $3, $4, $5, $6)
       on conflict ((profile->>'id')) do update set profile = excluded.profile, version = excluded.version`,
      [p.documentType, p.layoutVersion, JSON.stringify(p), JSON.stringify({ issuer: p.issuer, layoutVersion: p.layoutVersion }), p.state, p.source],
    );
  }
  return profiles.length;
}
