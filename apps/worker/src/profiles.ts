import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { layoutProfileSchema, type LayoutProfile } from "@verixel/core";

/** Hand-written profiles live in profiles/*.json: data, versioned in the repository. */
export function profilesDir(): string {
  return [process.env.PROFILES_DIR, resolve(import.meta.dirname, "../../../profiles"), "/repo/profiles"]
    .filter((d): d is string => !!d)
    .find((d) => existsSync(d)) ?? "profiles";
}

export function loadProfileFiles(dir = profilesDir()): LayoutProfile[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => layoutProfileSchema.parse(JSON.parse(readFileSync(join(dir, f), "utf8"))));
}
