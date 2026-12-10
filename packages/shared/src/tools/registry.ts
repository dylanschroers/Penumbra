import { taskTools } from "./tasks";
import { getWeatherTool } from "./weather";

export const agentTools = [...taskTools, getWeatherTool] as const;
