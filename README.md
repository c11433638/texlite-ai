# TexLite AI

TexLite AI is an independent fork of [TexLite](https://github.com/SWUFE-DB-Group/TexLite/tree/v0.9.2) for small research teams. It keeps the self-hosted LaTeX editor, real-time collaboration, PDF preview and SyncTeX, and adds optional AI-assisted editing and an embedded SVG editor.

## Run locally

Use Node.js 24 or newer, npm, and Git. The SQLite dependency needs a native build toolchain (Python, make, and a C++ compiler on Linux). To compile documents, install TeX Live with `latexmk`, `xelatex`, and `synctex` on your PATH.

```bash
git clone https://github.com/c11433638/texlite-ai.git
cd texlite-ai
npm ci
npm run build
npm run init
npm start
```

Open <http://127.0.0.1:3000>. The initialization command creates the first administrator and a private local configuration file. See [the example configuration](texlite.config.example.json) for the available settings. The defaults store configuration under `~/.config/texlite` and projects and the database under `~/.local/share/texlite` (or their XDG equivalents). Keep those files and any AI credentials out of version control.

AI is optional. An administrator can configure a Responses-compatible endpoint and model, or select a locally installed Codex CLI. AI requests may send selected text and project context to the configured provider; review that provider's data policy before using AI on confidential work. The editor also loads web fonts from Google Fonts. The LaTeX compiler is not a sandbox: this application is intended for trusted users, not for untrusted public uploads.

Run `npm test` and `npm run typecheck` to check changes. For the SVG editor source and build instructions, see [the Suika vendor notes](vendor/suika/TEXLITE.md).

## 中文说明

TexLite AI 是 [TexLite](https://github.com/SWUFE-DB-Group/TexLite/tree/v0.9.2) 的独立衍生版，保留浏览器 LaTeX 编辑、多人协作、PDF 预览及 SyncTeX，并增加了可选的 AI 辅助和内嵌 SVG 编辑器。

安装 Node.js 24 或更高版本、npm、Git，以及带 `latexmk`、`xelatex` 和 `synctex` 的 TeX Live，执行上面的命令即可在本机运行。首次初始化会创建管理员。真实配置、数据库、稿件和 AI 密钥都应留在本机，不应提交到公开仓库。使用 AI 前请确认配置的服务如何处理稿件内容；LaTeX 编译只适合受信任的用户。

## License and attribution

Based on [SWUFE-DB-Group/TexLite v0.9.2](https://github.com/SWUFE-DB-Group/TexLite/tree/v0.9.2). This modified version was first made available on 2026-12-07 and is released under the [GNU Affero General Public License v3.0 only](LICENSE). The principal changes are LaTeX-aware AI assistance and the Suika SVG editor integration. Bundled third-party components retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).
