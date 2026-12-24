import { MemoryStore } from "../src/index.ts";
import { storeContract } from "./store-contract.ts";
storeContract(async (now) => new MemoryStore(now));
