import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CONTRACTS_PATH, renderContracts } from "./contracts";
import { FIXTURES_PATH, renderFixtures } from "./fixtures";

mkdirSync(dirname(CONTRACTS_PATH), { recursive: true });
writeFileSync(CONTRACTS_PATH, renderContracts());
writeFileSync(FIXTURES_PATH, renderFixtures());
