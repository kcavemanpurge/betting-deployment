import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const instances = new Map();
const assets = new Map([
  ["/", { file: "./ui.html", type: "text/html; charset=utf-8" }],
  ["/styles.css", { file: "./styles.css", type: "text/css; charset=utf-8" }],
  ["/client.js", { file: "./client.js", type: "text/javascript; charset=utf-8" }]
]);
const siteNames = ["MSport", "SportyBet", "Betway"];
const checklistItems = [
  "League hierarchy",
  "Live and upcoming states",
  "Odds and market density",
  "Mobile navigation"
];

function createEmptyState() {
  return {
    format: "betting-deployment-league-display-research",
    version: 1,
    sites: Object.fromEntries(siteNames.map((name) => [name, { checked: [], notes: "" }]))
  };
}

function isValidState(value) {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 3 &&
    value.format === "betting-deployment-league-display-research" &&
    value.version === 1 &&
    value.sites &&
    typeof value.sites === "object" &&
    !Array.isArray(value.sites) &&
    Object.keys(value.sites).length === siteNames.length &&
    siteNames.every((name) => {
      const site = value.sites[name];
      return site &&
        typeof site === "object" &&
        !Array.isArray(site) &&
        Object.keys(site).length === 2 &&
        Array.isArray(site.checked) &&
        new Set(site.checked).size === site.checked.length &&
        site.checked.every((item) => checklistItems.includes(item)) &&
        typeof site.notes === "string" &&
        site.notes.length <= 5000;
    });
}

async function readJsonBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16000) {
      throw new RangeError("Request body is too large.");
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function loadAsset(file) {
  return readFile(new URL(file, import.meta.url));
}

async function startServer() {
  const state = createEmptyState();
  const responses = new Map();
  for (const [pathname, asset] of assets) {
    responses.set(pathname, {
      body: await loadAsset(asset.file),
      type: asset.type
    });
  }

  const server = createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;

    if (pathname === "/state" && request.method === "GET") {
      if (!isValidState(state)) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Canvas state is invalid.");
        return;
      }
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      });
      response.end(JSON.stringify(state));
      return;
    }

    if (pathname === "/state" && request.method === "POST") {
      void (async () => {
        try {
          const nextState = await readJsonBody(request);
          if (!isValidState(nextState)) {
            response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
            response.end("Invalid canvas state.");
            return;
          }
          Object.assign(state, nextState);
          response.writeHead(204, { "Cache-Control": "no-store" });
          response.end();
        } catch (error) {
          response.writeHead(error instanceof RangeError ? 413 : 400, {
            "Content-Type": "text/plain; charset=utf-8"
          });
          response.end(error instanceof RangeError ? error.message : "Invalid JSON request body.");
        }
      })();
      return;
    }

    const asset = request.method === "GET" ? responses.get(pathname) : undefined;

    if (!asset) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    response.writeHead(200, {
      "Content-Type": asset.type,
      "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    });
    response.end(asset.body);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("The local canvas server did not receive a TCP address.");
  }

  return {
    server,
    url: `http://127.0.0.1:${address.port}/`,
    state
  };
}

export async function openInstance(instanceId) {
  if (typeof instanceId !== "string" || instanceId.length === 0) {
    throw new TypeError("A non-empty canvas instance ID is required.");
  }

  const existing = instances.get(instanceId);
  if (existing) {
    return (await existing).url;
  }

  const opening = startServer();
  instances.set(instanceId, opening);
  try {
    return (await opening).url;
  } catch (error) {
    if (instances.get(instanceId) === opening) {
      instances.delete(instanceId);
    }
    throw error;
  }
}

export async function closeInstance(instanceId) {
  const opening = instances.get(instanceId);
  if (!opening) {
    return;
  }

  instances.delete(instanceId);
  const { server } = await opening;
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}
