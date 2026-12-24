const setting = (column: string) => `current_setting('smokeslash.${column}', true)`;
export const columns = ["application", "tenant", "scope_kind", "workspace_id", "run_id"];

export function scopePolicy(table: string) {
  const name = table
    .split(".")
    .map((part) => '"' + part.replaceAll('"', '""') + '"')
    .join(".");
  const match = [
    "nullif(current_setting('smokeslash.scope_kind', true), '') IS NOT NULL",
    ...columns.map((c) => `${c} = ${setting(c)}`),
  ].join(" AND ");
  return `ALTER TABLE ${name}
 ${columns.map((c) => `ALTER COLUMN ${c} SET DEFAULT ${setting(c)}, ALTER COLUMN ${c} SET NOT NULL`).join(",\n")},
 ADD CHECK (application <> ''),
 ADD CHECK ((scope_kind='live' AND workspace_id='' AND run_id='')
 OR (scope_kind='uat' AND workspace_id<>'' AND run_id='')
 OR (scope_kind='smoke' AND workspace_id<>'' AND run_id<>'')),
 ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
 CREATE POLICY smokeslash_allow ON ${name} AS PERMISSIVE USING (${match}) WITH CHECK (${match});
 CREATE POLICY smokeslash_limit ON ${name} AS RESTRICTIVE USING (${match}) WITH CHECK (${match});`;
}
