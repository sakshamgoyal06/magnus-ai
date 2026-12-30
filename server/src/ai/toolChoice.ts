/**
 * Which tool_choice to send when a call must answer through one tool. Haiku can be forced to use it. Newer
 * Sonnet and Opus models answer a forced tool with a 400, so they get "auto" and are told to call it (toolNudge).
 */
const isHaiku = (model: string) => model.startsWith("claude-haiku");

export const toolChoice = (model: string, name: string) =>
  isHaiku(model) ? { type: "tool" as const, name } : { type: "auto" as const };

/** Goes at the end of the message when the tool can't be forced. */
export const toolNudge = (model: string, name: string) => (isHaiku(model) ? "" : `\n\nCall ${name} now.`);
