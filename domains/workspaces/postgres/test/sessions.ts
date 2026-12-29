import { beforeAll, describe } from "vitest";
import type { SQL } from "bun";
import { sql } from "drizzle-orm";
import type { Context } from "@slashsuite/smokeslash-workspaces";
import { sessionContract } from "@slashsuite/smokeslash-workspaces/store-contract";
import { postgresStore } from "../src/index.ts";
const principal = (r: Pick<Context, "application" | "tenant" | "actor">) =>
  JSON.stringify([r.application, r.tenant, r.actor]);
export function testSessions(
  owner: SQL,
  app: string,
  { db: pool, admin, records }: Parameters<typeof postgresStore>[0],
) {
  describe("host sessions", () => {
    beforeAll(async () => {
      await owner
        .unsafe(` create table host_sessions(slot int primary key, credential text unique, principal text, scope text, expires bigint);
 grant select,update on host_sessions to ${app};
`)
        .simple();
    });
    sessionContract(async (now, requests, pause) => {
      await owner`delete from host_sessions`;
      await Promise.all(
        requests.map(async (r, i) => {
          await owner`insert into host_sessions values (${i},${r.sessionId},${principal(r)},${JSON.stringify(r.scope)},100000)`;
        }),
      );
      const store = postgresStore({
        db: pool,
        admin,
        now,
        records: {
          ...records,
          async insert(tx, c, value) {
            await records.insert(tx, c, value);
            if (value === "paused") await pause();
          },
        },
        async sessionFence(tx, expected, next) {
          const [row] = await tx.execute<{ expires: string }>(sql`
        select expires from host_sessions where credential=${expected.sessionId}
        and principal=${principal(expected)} and scope=${JSON.stringify(expected.scope)}
        for update`);
          if (!row || Number(row.expires) <= now()) return false;
          if (next) {
            if (principal(next) !== principal(expected) || next.scope.kind === "smoke")
              return false;
            const changed = await tx.execute(sql`update host_sessions
          set credential=${next.sessionId},scope=${JSON.stringify(next.scope)},expires=${next.expires}
          where credential=${expected.sessionId} returning slot`);
            return changed.length === 1;
          }
          return true;
        },
      });
      return {
        store,
        fixed: postgresStore({ db: pool, admin, records, now }),
        async recover() {
          const [row] = await owner<
            { credential: string; scope: string }[]
          >`select credential,scope from host_sessions where slot=0`;
          const [original] = requests;
          if (
            !row ||
            !original ||
            row.scope !== JSON.stringify({ kind: "uat", workspaceId: "review" })
          )
            throw new Error("unknown session");
          return {
            ...original,
            sessionId: row.credential,
            scope: { kind: "uat", workspaceId: "review" },
          };
        },
      };
    });
  });
}
