import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CONTRACTS_PATH, renderContracts } from "./contracts";

mkdirSync(dirname(CONTRACTS_PATH), { recursive: true });
writeFileSync(CONTRACTS_PATH, renderContracts());
