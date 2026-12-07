import http from "node:http";

const server = http.createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));
    return;
  }
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const input = typeof body.input === "string" ? body.input : "";
      if (String(body.instructions || "").includes("Return ONLY a valid JSON object")) {
        const startMarker = "--- CURRENT SOURCE ---";
        const endMarker = "--- END CURRENT SOURCE ---";
        const start = input.indexOf(startMarker);
        const end = input.indexOf(endMarker);
        const source = start >= 0 && end > start ? input.slice(start + startMarker.length, end).trim() : "";
        const editedSource = `${source}${source.endsWith("\n") ? "" : "\n"}% Mock AI edit\n`;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ output_text: JSON.stringify({ answer: "Mock edit proposal generated.", editedSource }) }));
        return;
      }
      const source = input.slice(input.lastIndexOf("Text to process:"));
      const tokens = [];
      const pattern = /__TEX_(?:MATH|STRUCT|CMD)_\d{4}__/g;
      let match;
      while ((match = pattern.exec(source)) !== null) tokens.push(match[0]);
      const text = `This method is described in clear academic language. ${tokens.join(" ")}`;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ output_text: text }));
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "invalid json" }));
    }
  });
});

server.listen(20052, "127.0.0.1", () => {
  console.log("mock Responses API listening at http://127.0.0.1:20052/v1");
});

process.on("SIGTERM", () => server.close(() => process.exit(0)));
process.on("SIGINT", () => server.close(() => process.exit(0)));
