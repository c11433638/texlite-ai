import { CONFIG_DEFAULTS } from "../../src/server/config.js";

export const disabledLatexAi = {
  latexAiProvider: CONFIG_DEFAULTS.latexAiProvider,
  latexAiBaseUrl: "",
  latexAiApiKey: "",
  latexAiModel: "",
  latexAiTimeoutMs: CONFIG_DEFAULTS.latexAiTimeoutSeconds * 1000,
  latexAiCodexCommand: CONFIG_DEFAULTS.latexAiCodexCommand
};
