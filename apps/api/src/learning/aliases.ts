import type { KnownAlias } from "@verixel/core";
import type { Db } from "../db/db";

/**
 * Every label Verixel has learned for a document type, one entry per label and field: trusted when
 * any layout that uses it is trusted, with how many layouts use it. Switched-off aliases are left out.
 */
export async function knownAliases(db: Db, documentType: string): Promise<KnownAlias[]> {
  return db.query<KnownAlias>(
    `select kind, field, label,
            case when bool_or(state = 'trusted') then 'trusted' else 'candidate' end as state,
            count(distinct profile_id)::int as layouts
     from aliases
     where document_type = $1 and state <> 'retired' and kind is not null
     group by kind, field, label
     order by kind, field, layouts desc`, [documentType]);
}
