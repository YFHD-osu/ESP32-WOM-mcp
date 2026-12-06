#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  DEFAULT_MQTT_PORT,
  DEFAULT_MQTT_TOPIC,
  EmqxWakeClient,
  WAKE_ONLINE_DELAY_SECONDS,
  resolveMqttBrokerWs,
} from "./emqxClient.js";
import { logger } from "./logger.js";

function printHelp() {
  console.log(`wom-mcp v1.0.0 - Wake-on-MQTT MCP server for EMQX Cloud

Usage:
  wom-mcp [options]

Options:
  -u, --username <user>      EMQX Cloud MQTT username (or EMQX_USERNAME env)
  -p, --password <pass>      EMQX Cloud MQTT password (or EMQX_PASSWORD env)
  -t, --transport <mode>     Transport mode: stdio | http (default: stdio, or MCP_TRANSPORT env)
  -H, --host <host>          HTTP bind host (default: 127.0.0.1, or HOST env)
  -P, --port <port>          HTTP bind port (default: 3000, or PORT env)
  -v, --version              Show version number
  -h, --help                 Show this help message

Environment Variables:
  EMQX_USERNAME              EMQX Cloud MQTT username
  EMQX_PASSWORD              EMQX Cloud MQTT password
  MQTT_BROKER_WS             WebSocket broker URL (required unless MQTT_BROKER is set)
  MQTT_BROKER                MQTT broker hostname (used when MQTT_BROKER_WS is not set)
  MQTT_PORT                  MQTT WebSocket port (default: ${DEFAULT_MQTT_PORT}, used with MQTT_BROKER)
  EMQX_TOPIC                 MQTT topic (default: ${DEFAULT_MQTT_TOPIC})
  MCP_TRANSPORT              stdio | http (default: stdio)
  HOST                       HTTP bind host (default: 127.0.0.1)
  PORT                       HTTP bind port (default: 3000)
  MCP_SESSION_TTL_MS         Idle HTTP session TTL in ms (default: 1800000)
  LOG_LEVEL                  Pino log level (default: info)

Examples:
  EMQX_USERNAME=user EMQX_PASSWORD=pass wom-mcp
  wom-mcp --transport http --port 3000`);
}

function parseCliArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      result.help = true;
    } else if (arg === "-v" || arg === "--version") {
      result.version = true;
    } else if ((arg === "-u" || arg === "--username") && argv[i + 1]) {
      result.username = argv[++i];
    } else if ((arg === "-p" || arg === "--password") && argv[i + 1]) {
      result.password = argv[++i];
    } else if ((arg === "-t" || arg === "--transport") && argv[i + 1]) {
      result.transport = argv[++i];
    } else if ((arg === "-P" || arg === "--port") && argv[i + 1]) {
      result.port = Number(argv[++i]);
    } else if ((arg === "-H" || arg === "--host") && argv[i + 1]) {
      result.host = argv[++i];
    }
  }
  return result;
}

const cliArgs = parseCliArgs(process.argv.slice(2));
if (cliArgs.help) {
  printHelp();
  process.exit(0);
}
if (cliArgs.version) {
  console.log("1.0.0");
  process.exit(0);
}
const initialUsername = cliArgs.username || process.env.EMQX_USERNAME || "";
const initialPassword = cliArgs.password || process.env.EMQX_PASSWORD || "";
const brokerWs = resolveMqttBrokerWs({
  brokerWs: process.env.MQTT_BROKER_WS,
  broker: process.env.MQTT_BROKER,
  port: process.env.MQTT_PORT,
});
const topic = process.env.EMQX_TOPIC || DEFAULT_MQTT_TOPIC;
const transportMode = (
  cliArgs.transport ||
  process.env.MCP_TRANSPORT ||
  "stdio"
).toLowerCase();
const httpHost = cliArgs.host || process.env.HOST || "127.0.0.1";
const httpPort = cliArgs.port || Number(process.env.PORT || 3000);
const sessionTtlMs = Number(process.env.MCP_SESSION_TTL_MS || 30 * 60 * 1000);

const emqxClient = new EmqxWakeClient({
  brokerWs,
  topic,
  username: initialUsername,
  password: initialPassword,
});

function createMcpServer() {
  const server = new McpServer({
    name: "wom-mcp",
    version: "1.0.0",
  });

  server.tool(
    "login_emqx",
    "Log in to EMQX Cloud using a username and password. If EMQX_USERNAME and EMQX_PASSWORD environment variables are set, the server logs in automatically.",
    {
      username: z.string().describe("EMQX Cloud MQTT username"),
      password: z.string().describe("EMQX Cloud MQTT password"),
    },
    async ({ username, password }) => {
      try {
        await emqxClient.ensureConnected(username, password);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  message: "Successfully logged in and connected to EMQX Cloud.",
                  broker: brokerWs,
                  topic,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        logger.error({ err: error.message }, "login_emqx tool failed");
        return {
          isError: true,
          content: [{ type: "text", text: `Login failed: ${error.message}` }],
        };
      }
    }
  );

  server.tool(
    "get_devices_status",
    "Query the current online/offline status, IP address, and device_id of all registered computers. Automatically logs in to EMQX Cloud and recovers from expired sessions if needed.",
    {
      username: z
        .string()
        .optional()
        .describe(
          "Optional EMQX Cloud username (defaults to EMQX_USERNAME env var)"
        ),
      password: z
        .string()
        .optional()
        .describe(
          "Optional EMQX Cloud password (defaults to EMQX_PASSWORD env var)"
        ),
    },
    async ({ username, password }) => {
      try {
        const devices = await emqxClient.queryDevices(username, password);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  count: devices.length,
                  devices,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        logger.error({ err: error.message }, "get_devices_status tool failed");
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to query device status: ${error.message}`,
            },
          ],
        };
      }
    }
  );

  server.tool(
    "wake_device",
    `Wake a target computer via EMQX Cloud using either device_id (zero-based) or device_name. Note: It typically takes about ${WAKE_ONLINE_DELAY_SECONDS} seconds after waking a computer before it reports as online.`,
    {
      device_id: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          "Zero-based device ID (obtainable from get_devices_status)"
        ),
      device_name: z
        .string()
        .optional()
        .describe(
          "Device name from the device list (automatically resolves to device_id)"
        ),
      username: z
        .string()
        .optional()
        .describe(
          "Optional EMQX Cloud username (defaults to EMQX_USERNAME env var)"
        ),
      password: z
        .string()
        .optional()
        .describe(
          "Optional EMQX Cloud password (defaults to EMQX_PASSWORD env var)"
        ),
    },
    async ({ device_id, device_name, username, password }) => {
      try {
        // Note: It typically takes about 30 seconds after waking a computer before it reports as online.
        const result = await emqxClient.wakeDevice({
          deviceId: device_id,
          deviceName: device_name,
          username,
          password,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        logger.error({ err: error.message }, "wake_device tool failed");
        return {
          isError: true,
          content: [
            { type: "text", text: `Failed to wake device: ${error.message}` },
          ],
        };
      }
    }
  );

  return server;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sendJsonError(res, statusCode, code, message, id = null) {
  if (res.headersSent) return;
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code, message },
      id,
    })
  );
}

async function startStdioServer() {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("MCP server started in stdio mode");
}

async function startHttpServer() {
  /** @type {Map<string, { transport: StreamableHTTPServerTransport, server: McpServer, lastActive: number }>} */
  const sessions = new Map();

  // Periodically clean up expired idle MCP HTTP sessions
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [sid, entry] of sessions.entries()) {
      if (now - entry.lastActive > sessionTtlMs) {
        logger.info({ sessionId: sid }, "Closing expired idle MCP HTTP session");
        sessions.delete(sid);
        entry.transport.close().catch(() => {});
      }
    }
  }, Math.min(sessionTtlMs, 60_000));
  cleanupTimer.unref();

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          transport: "streamable-http",
          activeSessions: sessions.size,
        })
      );
      return;
    }

    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
      return;
    }

    const sessionIdHeader = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(sessionIdHeader)
      ? sessionIdHeader[0]
      : sessionIdHeader;

    try {
      if (req.method === "POST") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJsonError(res, 400, -32700, err.message);
          return;
        }

        if (sessionId) {
          const existing = sessions.get(sessionId);
          if (!existing) {
            logger.warn(
              { sessionId },
              "Rejected request for unknown or expired MCP session"
            );
            sendJsonError(
              res,
              404,
              -32001,
              "Session not found or expired. Please re-initialize.",
              body?.id ?? null
            );
            return;
          }
          existing.lastActive = Date.now();
          await existing.transport.handleRequest(req, res, body);
          return;
        }

        if (!isInitializeRequest(body)) {
          sendJsonError(
            res,
            400,
            -32000,
            "Bad Request: Missing mcp-session-id for non-initialize request.",
            body?.id ?? null
          );
          return;
        }

        const server = createMcpServer();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (newSessionId) => {
            sessions.set(newSessionId, {
              transport,
              server,
              lastActive: Date.now(),
            });
            logger.info(
              { sessionId: newSessionId },
              "Initialized new MCP Streamable HTTP session"
            );
          },
        });

        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid && sessions.has(sid)) {
            sessions.delete(sid);
            logger.info({ sessionId: sid }, "Closed MCP Streamable HTTP session");
          }
        };

        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      if (req.method === "GET" || req.method === "DELETE") {
        if (!sessionId) {
          sendJsonError(
            res,
            400,
            -32000,
            "Bad Request: Missing mcp-session-id header."
          );
          return;
        }

        const existing = sessions.get(sessionId);
        if (!existing) {
          logger.warn(
            { sessionId, method: req.method },
            "Session not found or expired"
          );
          sendJsonError(
            res,
            404,
            -32001,
            "Session not found or expired. Please re-initialize."
          );
          return;
        }

        existing.lastActive = Date.now();
        await existing.transport.handleRequest(req, res);
        return;
      }

      res.writeHead(405, { Allow: "GET, POST, DELETE" });
      res.end("Method Not Allowed");
    } catch (error) {
      logger.error({ err: error.message }, "Error handling MCP HTTP request");
      sendJsonError(res, 500, -32603, "Internal server error");
    }
  });

  await new Promise((resolve) => {
    httpServer.listen(httpPort, httpHost, resolve);
  });

  logger.info(
    { host: httpHost, port: httpPort, endpoint: "/mcp" },
    "MCP server started in Streamable HTTP mode"
  );
}

async function main() {
  if (!brokerWs) {
    throw new Error(
      "Missing MQTT broker configuration. Set MQTT_BROKER_WS, or set MQTT_BROKER (and optional MQTT_PORT) environment variables."
    );
  }

  if (initialUsername && initialPassword) {
    emqxClient
      .ensureConnected(initialUsername, initialPassword)
      .then(() => {
        logger.info("Automatically logged in to EMQX Cloud on startup");
      })
      .catch((err) => {
        logger.warn(
          { err: err.message },
          "Startup auto-login to EMQX Cloud failed; will retry on tool call"
        );
      });
  }

  if (transportMode === "http" || transportMode === "streamable-http") {
    await startHttpServer();
  } else if (transportMode === "stdio") {
    await startStdioServer();
  } else {
    throw new Error(
      `Unsupported transport mode "${transportMode}". Use "stdio" or "http".`
    );
  }
}

main().catch((err) => {
  logger.fatal({ err: err.message }, "Fatal error starting MCP server");
  process.exit(1);
});
