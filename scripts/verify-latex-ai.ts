import { deepEqual, match, notEqual, ok } from "node:assert/strict";
import { createServer } from "node:http";
import { protectLatex, restoreLatex } from "../src/shared/latexAi.js";
import { runLatexAi } from "../src/server/latexAi.js";

async function main(): Promise<void> {
  const source = "This method uses $E=mc^2$ and cites \\cite{smith2024}. See Fig.~\\ref{fig:overview}.\n\\begin{equation}\n  y = f(x)\n\\end{equation}";
  const protectedLatex = protectLatex(source);
  notEqual(protectedLatex.masked, source);
  match(protectedLatex.masked, /__TEX_MATH_/);
  match(protectedLatex.masked, /__TEX_STRUCT_/);

  let received = "";
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/responses") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { input: string; model: string };
      received = body.input;
      const tokens: string[] = [];
      const tokenPattern = /__TEX_(?:MATH|STRUCT|CMD)_\d{4}__/g;
      const textToProcess = body.input.slice(body.input.lastIndexOf("Text to process:"));
      let token: RegExpExecArray | null;
      while ((token = tokenPattern.exec(textToProcess)) !== null) tokens.push(token[0]);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ output_text: `Polished academic prose. ${tokens.join(" ")}` }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  ok(address && typeof address === "object");
  const result = await runLatexAi({
    latexAiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
    latexAiApiKey: "test-key",
    latexAiModel: "test-model",
    latexAiTimeoutMs: 5_000
  } as never, {
    action: "polish",
    source: protectedLatex.masked,
    instruction: "",
    context: ""
  });
  server.close();
  match(received, /__TEX_MATH_/);
  match(received, /__TEX_STRUCT_/);
  const restored = restoreLatex(result, protectedLatex);
  console.log(JSON.stringify({ received, result, restored }, null, 2));
  deepEqual(restored.missing, []);
  match(restored.text, /\\cite\{smith2024\}/);
  match(restored.text, /\\ref\{fig:overview\}/);
  match(restored.text, /E=mc\^2/);
  match(restored.text, /\\begin\{equation\}/);
  console.log(JSON.stringify({ ok: true, protectedTokens: protectedLatex.placeholders.size, restoredLength: restored.text.length }));
}

void main();
