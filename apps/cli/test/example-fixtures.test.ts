import { describe, expect, it } from "vitest";
import {
  EXAMPLE_LIVE_SCOPE,
  EXAMPLE_NOTES_APP,
  EXAMPLE_NOTES_TENANT,
  EXAMPLE_UAT_SCOPE,
} from "../src/verify/example-notes-data.ts";
import { createNotesRoleProbe } from "../src/verify/example-notes-runtime.ts";

describe("createExampleAdapters", () => {
  it("evaluates role policy independently of the case expected field", () => {
    const probe = createNotesRoleProbe(false);

    const forgedLiveWrite = probe({
      id: "forged-live-write",
      application: EXAMPLE_NOTES_APP,
      actor: "rae",
      role: "editor",
      actorTenant: EXAMPLE_NOTES_TENANT,
      actorScope: EXAMPLE_LIVE_SCOPE,
      targetTenant: EXAMPLE_NOTES_TENANT,
      targetScope: EXAMPLE_LIVE_SCOPE,
      operation: "write",
    });
    expect(forgedLiveWrite.decision).toBe("denied");
    expect(forgedLiveWrite.mutated).toBe(false);

    const forgedUatWrite = probe({
      id: "forged-uat-write",
      application: EXAMPLE_NOTES_APP,
      actor: "jo",
      role: "editor",
      actorTenant: EXAMPLE_NOTES_TENANT,
      actorScope: EXAMPLE_UAT_SCOPE,
      targetTenant: EXAMPLE_NOTES_TENANT,
      targetScope: EXAMPLE_UAT_SCOPE,
      operation: "write",
    });
    expect(forgedUatWrite.decision).toBe("allowed");
    expect(forgedUatWrite.mutated).toBe(true);
  });
});
