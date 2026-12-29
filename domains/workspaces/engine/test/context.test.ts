import { MemoryStore } from "../src/index.ts";
import { storeContract, sessionContract } from "./store-contract.ts";
storeContract(async (now) => new MemoryStore(now));

sessionContract(async (now, requests, pause) => {
  const rows = requests.map((r) => ({ ...r, expires: 100000 }));
  const store = new MemoryStore(now, (expected, next) => {
    const row = rows.find((r) => r.sessionId === expected.sessionId);
    if (
      !row ||
      row.expires <= now() ||
      row.actor !== expected.actor ||
      row.application !== expected.application ||
      row.tenant !== expected.tenant ||
      JSON.stringify(row.scope) !== JSON.stringify(expected.scope)
    )
      return false;
    if (next) Object.assign(row, next);
    return true;
  });
  const write = store.write.bind(store);
  Object.assign(store, {
    async write(...args: Parameters<typeof write>) {
      if (args[1] === "paused") await pause();
      write(...args);
    },
  });
  return {
    store,
    fixed: new MemoryStore(now),
    async recover() {
      const [row] = rows;
      if (!row) throw new Error("missing");
      return row;
    },
  };
});
