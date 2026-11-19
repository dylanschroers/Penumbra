import { resolve } from "node:path";
import {
  AGENT_MAX_TOKENS_LOCAL,
  AGENT_MAX_TOKENS_MAX,
  AGENT_MAX_TOKENS_MIN,
  AGENT_MAX_TOKENS_SERVER,
  AGENT_MAX_TOOL_STEPS_SERVER,
  AGENT_PERSONA_DEFAULT,
  AGENT_PERSONA_MAX,
  AGENT_POLICY,
  AGENT_SYSTEM,
  agentTools,
  clientToolsInput,
  createTaskInput,
  filesPolicy,
  fileTools,
  issueDeviceInput,
  toToolSpec,
} from "@penumbra/shared";

export const CONTRACTS_PATH = resolve(
  import.meta.dirname,
  "../../../contracts/server.json",
);

export function renderContracts(): string {
  const contracts = {
    formatVersion: 1,
    prompts: {
      policy: AGENT_POLICY,
      personaDefault: AGENT_PERSONA_DEFAULT,
      system: AGENT_SYSTEM,
      filesPolicyTemplate: filesPolicy(["{roots}"]).replace(
        '"{roots}"',
        "{roots}",
      ),
    },
    limits: {
      taskTitleMin: createTaskInput.shape.title.minLength,
      taskTitleMax: createTaskInput.shape.title.maxLength,
      taskNotesMax: createTaskInput.shape.notes.unwrap().maxLength,
      deviceLabelMin: issueDeviceInput.shape.label.minLength,
      deviceLabelMax: issueDeviceInput.shape.label.maxLength,
      clientToolsMax: clientToolsInput.shape.tools._def.maxLength?.value,
      clientRootsMax: clientToolsInput.shape.roots._def.maxLength?.value,
      personaMax: AGENT_PERSONA_MAX,
      maxTokensLocal: AGENT_MAX_TOKENS_LOCAL,
      maxTokensServer: AGENT_MAX_TOKENS_SERVER,
      maxTokensMin: AGENT_MAX_TOKENS_MIN,
      maxTokensMax: AGENT_MAX_TOKENS_MAX,
      maxToolStepsServer: AGENT_MAX_TOOL_STEPS_SERVER,
    },
    tools: {
      server: agentTools.map(toToolSpec),
      client: fileTools.map(toToolSpec),
    },
  };
  return `${JSON.stringify(contracts, null, 2)}\n`;
}
