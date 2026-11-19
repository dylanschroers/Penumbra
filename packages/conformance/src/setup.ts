import { afterAll } from "vitest";
import { stopAllServers } from "./harness";

afterAll(stopAllServers);
