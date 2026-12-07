import { scopedStorageKey } from "./basePath";

export type EditorFont = "jetbrains" | "source-code" | "ibm-plex" | "fira-code" | "iosevka";
export type EditorChineseFont = "system" | "noto-sans-cjk" | "source-han-sans" | "microsoft-yahei" | "pingfang";
export type TranslationMode = "ai" | "custom" | "openai";
export type TranslationTarget = "zh" | "en";

export interface EditorPreferences {
  font: EditorFont;
  chineseFont: EditorChineseFont;
  fontSize: number;
  lineHeight: number;
  lineWrapping: boolean;
  spellCheck: boolean;
  mathPreviewOnHover: boolean;
  vimMode: boolean;
  formatOnCompile: boolean;
  /** TOML options passed to the browser-side tex-fmt WASM formatter. */
  texFmtConfig: string;
  /**
   * Lets us migrate the old empty default to the new no-wrap default without
   * changing an explicit empty configuration saved by a current client.
   */
  texFmtConfigInitialized: boolean;
  openFilesInTabs: boolean;
  selectionPopoverEnabled: boolean;
  autoTranslateSelection: boolean;
  aiCompletionEnabled: boolean;
  translationMode: TranslationMode;
  translationTarget: TranslationTarget;
  translationEndpoint: string;
  translationModel: string;
  translationApiKey: string;
}

export const defaultTexFmtConfig = "wrap = false";

export const editorFonts: Array<{ id: EditorFont; labelKey: string; stack: string }> = [
  { id: "jetbrains", labelKey: "projectSettings.fontJetBrains", stack: '"JetBrains Mono"' },
  { id: "source-code", labelKey: "projectSettings.fontSourceCode", stack: '"Source Code Pro"' },
  { id: "ibm-plex", labelKey: "projectSettings.fontIbmPlex", stack: '"IBM Plex Mono"' },
  { id: "fira-code", labelKey: "projectSettings.fontFiraCode", stack: '"Fira Code"' },
  { id: "iosevka", labelKey: "projectSettings.fontIosevka", stack: '"Iosevka"' }
];

export const editorChineseFonts: Array<{ id: EditorChineseFont; labelKey: string; stack: string }> = [
  {
    id: "system",
    labelKey: "projectSettings.fontChineseSystem",
    stack: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans CJK", sans-serif'
  },
  {
    id: "noto-sans-cjk",
    labelKey: "projectSettings.fontNotoSansCjk",
    stack: '"Noto Sans CJK SC", "Noto Sans CJK", "Source Han Sans SC", "Microsoft YaHei", sans-serif'
  },
  {
    id: "source-han-sans",
    labelKey: "projectSettings.fontSourceHanSans",
    stack: '"Source Han Sans SC", "Source Han Sans", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
  },
  {
    id: "microsoft-yahei",
    labelKey: "projectSettings.fontMicrosoftYahei",
    stack: '"Microsoft YaHei", "Microsoft YaHei UI", "Noto Sans CJK SC", "PingFang SC", sans-serif'
  },
  {
    id: "pingfang",
    labelKey: "projectSettings.fontPingfang",
    stack: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
  }
];

export const defaultEditorPreferences: EditorPreferences = {
  font: "jetbrains",
  chineseFont: "system",
  fontSize: 14,
  lineHeight: 1.65,
  lineWrapping: true,
  spellCheck: true,
  mathPreviewOnHover: false,
  vimMode: false,
  formatOnCompile: false,
  texFmtConfig: defaultTexFmtConfig,
  texFmtConfigInitialized: true,
  openFilesInTabs: false,
  selectionPopoverEnabled: true,
  autoTranslateSelection: false,
  aiCompletionEnabled: false,
  translationMode: "ai",
  translationTarget: "zh",
  translationEndpoint: "",
  translationModel: "",
  translationApiKey: ""
};

const storageKeyPrefix = "texlite-editor-preferences";

function storageKey(userId: string, projectId: string): string {
  return scopedStorageKey(`${storageKeyPrefix}:${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}`);
}

export function editorFontStack(font: EditorFont): string {
  return editorFonts.find((option) => option.id === font)?.stack ?? editorFonts[0].stack;
}

export function editorChineseFontStack(font: EditorChineseFont): string {
  return editorChineseFonts.find((option) => option.id === font)?.stack ?? editorChineseFonts[0].stack;
}

export function loadEditorPreferences(userId: string, projectId: string): EditorPreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(userId, projectId)) ?? "{}") as Partial<EditorPreferences>;
    const storedTexFmtConfig = typeof stored.texFmtConfig === "string" && stored.texFmtConfig.length <= 16 * 1024
      ? stored.texFmtConfig
      : null;
    // Before TexLite defaulted to no wrapping, an empty string represented the
    // implicit tex-fmt default. Upgrade that legacy default, while preserving
    // a non-empty custom TOML value. Newer saves use the marker so users can
    // still intentionally clear the field and opt back into tex-fmt defaults.
    const texFmtConfig = storedTexFmtConfig !== null
      && (stored.texFmtConfigInitialized === true || storedTexFmtConfig.trim().length > 0)
      ? storedTexFmtConfig
      : defaultEditorPreferences.texFmtConfig;
    return {
      font: editorFonts.some((option) => option.id === stored.font) ? stored.font! : defaultEditorPreferences.font,
      chineseFont: editorChineseFonts.some((option) => option.id === stored.chineseFont) ? stored.chineseFont! : defaultEditorPreferences.chineseFont,
      fontSize: [12, 13, 14, 15, 16, 18, 20].includes(Number(stored.fontSize)) ? Number(stored.fontSize) : defaultEditorPreferences.fontSize,
      lineHeight: [1.45, 1.65, 1.85].includes(Number(stored.lineHeight)) ? Number(stored.lineHeight) : defaultEditorPreferences.lineHeight,
      lineWrapping: typeof stored.lineWrapping === "boolean" ? stored.lineWrapping : defaultEditorPreferences.lineWrapping,
      spellCheck: typeof stored.spellCheck === "boolean" ? stored.spellCheck : defaultEditorPreferences.spellCheck,
      mathPreviewOnHover: typeof stored.mathPreviewOnHover === "boolean" ? stored.mathPreviewOnHover : defaultEditorPreferences.mathPreviewOnHover,
      vimMode: typeof stored.vimMode === "boolean" ? stored.vimMode : defaultEditorPreferences.vimMode,
      formatOnCompile: typeof stored.formatOnCompile === "boolean" ? stored.formatOnCompile : defaultEditorPreferences.formatOnCompile,
      texFmtConfig,
      texFmtConfigInitialized: true,
      openFilesInTabs: typeof stored.openFilesInTabs === "boolean" ? stored.openFilesInTabs : defaultEditorPreferences.openFilesInTabs,
      selectionPopoverEnabled: typeof stored.selectionPopoverEnabled === "boolean" ? stored.selectionPopoverEnabled : defaultEditorPreferences.selectionPopoverEnabled,
      autoTranslateSelection: typeof stored.autoTranslateSelection === "boolean" ? stored.autoTranslateSelection : defaultEditorPreferences.autoTranslateSelection,
      aiCompletionEnabled: typeof stored.aiCompletionEnabled === "boolean" ? stored.aiCompletionEnabled : defaultEditorPreferences.aiCompletionEnabled,
      translationMode: stored.translationMode === "custom" || stored.translationMode === "openai" ? stored.translationMode : defaultEditorPreferences.translationMode,
      translationTarget: stored.translationTarget === "en" ? "en" : defaultEditorPreferences.translationTarget,
      translationEndpoint: typeof stored.translationEndpoint === "string" && stored.translationEndpoint.length <= 2_048 ? stored.translationEndpoint : defaultEditorPreferences.translationEndpoint,
      translationModel: typeof stored.translationModel === "string" && stored.translationModel.length <= 256 ? stored.translationModel : defaultEditorPreferences.translationModel,
      translationApiKey: typeof stored.translationApiKey === "string" && stored.translationApiKey.length <= 4_096 ? stored.translationApiKey : defaultEditorPreferences.translationApiKey
    };
  } catch {
    return defaultEditorPreferences;
  }
}

export function saveEditorPreferences(userId: string, projectId: string, preferences: EditorPreferences): void {
  localStorage.setItem(storageKey(userId, projectId), JSON.stringify(preferences));
}
