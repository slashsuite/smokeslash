import type { SQL } from "bun";
import { scopePolicy } from "@slashsuite/smokeslash-workspaces-postgres";

function role(name: string) {
  if (typeof name !== "string" || !/^[a-z_][a-z0-9_]{0,62}$/.test(name))
    throw new Error("invalid role");
  return '"' + name + '"';
}

// Run once as migration owner. Provision the two logins separately.
export async function installCaptureTable(owner: SQL, runtime: string, cleanup: string) {
  const app = role(runtime);
  const cleaner = role(cleanup);
  await owner.begin(async (tx) => {
    const roles = await tx<{ rolname: string }[]>`
      select rolname from pg_roles r
      where not rolsuper and not rolcreaterole and rolname <> current_user
        and not exists (select from pg_auth_members where member = r.oid)
        and ((rolname = ${runtime} and not rolbypassrls)
          or (rolname = ${cleanup} and rolbypassrls and not rolinherit))`;
    if (roles.length !== 2) throw new Error("invalid capture roles");
    await tx
      .unsafe(`
      create table public.smokeslash_capture (
        position bigint generated always as identity primary key,
        application text collate "C", tenant text collate "C",
        scope_kind text collate "C" check (scope_kind in ('uat','smoke')),
        workspace_id text collate "C", run_id text collate "C",
        expires_at bigint not null, payload json not null
      );
      create index on public.smokeslash_capture
        (application,tenant,scope_kind,workspace_id,run_id,position);
      create index on public.smokeslash_capture (expires_at,position);
      ${scopePolicy("public.smokeslash_capture")}
      revoke all on public.smokeslash_capture from public, ${app}, ${cleaner};
      grant select, insert (expires_at,payload) on public.smokeslash_capture to ${app};
      grant delete, select (application,tenant,scope_kind,workspace_id,run_id,position,expires_at)
        on public.smokeslash_capture to ${cleaner};
    `)
      .simple();
  });
}
