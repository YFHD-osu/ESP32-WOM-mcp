import pino from "pino";
import pinoPretty from "pino-pretty";

const prettyStream = pinoPretty({
  destination: 2, // Write to stderr so stdout remains clean for MCP stdio transport
  colorize: process.stderr.isTTY ?? false,
  translateTime: "SYS:yyyy-mm-dd'T'HH:MM:ss.lo",
  ignore: "pid,hostname",
});

/**
 * Application logger using pino + pino-pretty with human-readable timestamps.
 */
export const logger = pino(
  {
    name: "wom-mcp",
    level: process.env.LOG_LEVEL || "info",
  },
  prettyStream
);
