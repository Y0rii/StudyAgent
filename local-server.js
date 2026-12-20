const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

const chatHandler = require("./api/chat.js");
const mimeTypes = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
const maxBodySize = 4_500_000;

const server = http.createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname === "/api/chat") {
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST", "Content-Type": "application/json" });
      return response.end(JSON.stringify({ error: "Method not allowed." }));
    }
    try {
      let raw = "";
      for await (const chunk of request) {
        raw += chunk;
        if (Buffer.byteLength(raw) > maxBodySize) {
          response.writeHead(413, { "Content-Type": "application/json" });
          return response.end(JSON.stringify({ error: "Request is too large. Use a PDF under 3 MB." }));
        }
      }
      const body = JSON.parse(raw || "{}");
      const apiResponse = {
        statusCode: 200,
        setHeader(name, value) { response.setHeader(name, value); },
        status(code) { this.statusCode = code; return this; },
        json(data) {
          response.writeHead(this.statusCode, { "Content-Type": "application/json; charset=utf-8" });
          response.end(JSON.stringify(data));
          return this;
        },
      };
      await chatHandler({ method: request.method, body }, apiResponse);
    } catch (error) {
      console.error("Local API request failed:", error.message);
      if (!response.headersSent) {
        response.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "Invalid request. Check the file and try again." }));
      }
    }
    return;
  }

  const allowed = new Map([["/", "index.html"], ["/index.html", "index.html"], ["/results.html", "results.html"]]);
  const fileName = allowed.get(pathname);
  if (!fileName) {
    response.writeHead(404);
    return response.end("Not found");
  }
  const filePath = path.join(root, fileName);
  response.writeHead(200, { "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(response);
});

const port = Number(process.env.PORT || 3001);
server.listen(port, "127.0.0.1", () => {
  console.log(`Study Agent running at http://localhost:${port}`);
});

