import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Pool, type QueryResultRow } from "pg";

@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool = new Pool({ connectionString: process.env.DATABASE_URL });

  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.pool.query<T>(sql, params);
    return r.rows;
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
