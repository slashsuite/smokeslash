import { beforeEach, vi } from "vitest";

beforeEach(() => {
  let attempted = false;
  vi.stubGlobal("fetch", () => {
    attempted = true;
    throw new Error("outbound fetch forbidden");
  });
  return () => {
    vi.unstubAllGlobals();
    if (attempted) throw new Error("test attempted outbound fetch");
  };
});
