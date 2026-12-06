<div align="center">

# 🔌 wom-mcp

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-SDK%201.12-000000?style=for-the-badge)
![MQTT](https://img.shields.io/badge/MQTT-EMQX%20Cloud-660099?style=for-the-badge&logo=eclipsemosquitto&logoColor=white)
![Pino](https://img.shields.io/badge/Logger-Pino-687634?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-lightgrey?style=for-the-badge)

**Wake-on-MQTT MCP server for EMQX Cloud — let AI check your PC status and wake computers remotely.**

[Quick Start](#-quick-start) · [Features](#-features) · [Tech Stack](#%EF%B8%8F-tech-stack) · [Roadmap](#%EF%B8%8F-roadmap)

<!-- Preview: add a screenshot or terminal recording GIF here -->

</div>

---

## 💡 Concept

> Bridge AI assistants to your ESP32 Wake-on-LAN controller over EMQX Cloud MQTT without exposing your home network.

`wom-mcp` implements the EMQX Cloud WebSocket MQTT login and `esp32/wake` command protocol as a Model Context Protocol (MCP) server. It authenticates automatically using your credentials, recovers transparently if an MQTT or HTTP session expires, and exposes device query and wake tools over both **stdio** and **Streamable HTTP**.

> [!NOTE]
> It typically takes about **30 seconds** after waking a computer before it finishes booting and reports as `online`.

## ✨ Features

| Feature | Description |
| :--- | :--- |
| **Auto-Login to EMQX Cloud** | Connects via `wss://.../mqtt` using `EMQX_USERNAME` and `EMQX_PASSWORD` on startup or on demand |
| **Session Expiry Recovery** | Detects MQTT disconnects / expired sessions and automatically re-authenticates and retries once |
| **Dual Transport Support** | Runs in **stdio** mode (default) or stateful **Streamable HTTP** mode (`/mcp` + `/health`) |
| **Structured Timestamped Logs** | Uses `pino` + `pino-pretty` to write human-readable, ISO-timestamped logs to `stderr` |
| **`npx` Ready** | Executable bin entry (`wom-mcp`) for zero-friction local or MCP client invocation |

### Exposed MCP Tools

| Tool | Parameters | Description |
| :--- | :--- | :--- |
| `get_devices_status` | `username?`, `password?` | Queries all devices and returns `deviceId`, `name`, `ip`, `icon`, `online`, and `status` (`online` / `offline`) |
| `wake_device` | `device_id?`, `device_name?`, `username?`, `password?` | Sends a Wake-on-LAN command (`{"cmd":"wake","dev":<id>}`) by index or name |
| `login_emqx` | `username`, `password` | Manually logs in or switches EMQX Cloud credentials at runtime |

## 🚀 Quick Start

```bash
npm install
MQTT_BROKER_WS=wss://your-broker.emqxsl.com:8084/mqtt EMQX_USERNAME=your_username EMQX_PASSWORD=your_password npx --yes .
```

To run in **Streamable HTTP** mode:

```bash
MQTT_BROKER_WS=wss://your-broker.emqxsl.com:8084/mqtt EMQX_USERNAME=your_username EMQX_PASSWORD=your_password npx --yes . --transport http --port 3000
```

> [!TIP]
> Instead of `MQTT_BROKER_WS`, you can also set `MQTT_BROKER` (and optionally `MQTT_PORT`, default `8084`) to construct `wss://<MQTT_BROKER>:<MQTT_PORT>/mqtt` automatically.

<details>
<summary>⚙️ MCP Client Configuration (stdio &amp; npx)</summary>

```json
{
  "mcpServers": {
    "wom-mcp": {
      "command": "npx",
      "args": ["--yes", "/path/to/wom-mcp"],
      "env": {
        "MQTT_BROKER_WS": "wss://your-broker.emqxsl.com:8084/mqtt",
        "EMQX_USERNAME": "your_username",
        "EMQX_PASSWORD": "your_password"
      }
    }
  }
}
```

</details>

<details>
<summary>🔧 Environment Variables &amp; CLI Flags</summary>

| Variable | CLI Flag | Default | Description |
| :--- | :--- | :--- | :--- |
| `EMQX_USERNAME` | `--username` | `""` | EMQX Cloud MQTT username |
| `EMQX_PASSWORD` | `--password` | `""` | EMQX Cloud MQTT password |
| `MQTT_BROKER_WS` | — | *(required unless `MQTT_BROKER` is set)* | EMQX Cloud WebSocket broker URL (e.g. `wss://your-broker.emqxsl.com:8084/mqtt`) |
| `MQTT_BROKER` | — | `""` | MQTT broker hostname (used to build `wss://<MQTT_BROKER>:<MQTT_PORT>/mqtt` when `MQTT_BROKER_WS` is not set) |
| `MQTT_PORT` | — | `8084` | MQTT WebSocket port (used with `MQTT_BROKER`) |
| `EMQX_TOPIC` | — | `esp32/wake` | MQTT topic for query and wake commands |
| `MCP_TRANSPORT` | `--transport` | `stdio` | Transport mode: `stdio` or `http` |
| `HOST` | `--host` | `127.0.0.1` | Bind address in HTTP mode |
| `PORT` | `--port` | `3000` | Listen port in HTTP mode |
| `MCP_SESSION_TTL_MS` | — | `1800000` | Idle HTTP MCP session TTL in ms (30 min) |
| `LOG_LEVEL` | — | `info` | Pino log level (`debug`, `info`, `warn`, `error`) |

</details>

<details>
<summary>🌐 Streamable HTTP Endpoints</summary>

- `POST /mcp` — Initialize (`initialize`) or send JSON-RPC requests using the `mcp-session-id` header (returns `404` JSON-RPC `-32001` if a session is expired or unknown)
- `GET /mcp` — Open SSE stream for an active `mcp-session-id`
- `DELETE /mcp` — Close an active `mcp-session-id`
- `GET /health` — Health check returning `{ "status": "ok", "transport": "streamable-http", "activeSessions": <n> }`

</details>

## 🏗️ Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Runtime** | Node.js (ESM) |
| **MCP Framework** | `@modelcontextprotocol/sdk` (`McpServer`, `StdioServerTransport`, `StreamableHTTPServerTransport`) |
| **MQTT Client** | `mqtt` v5 over WSS |
| **Schema Validation** | `zod` |
| **Logging** | `pino` + `pino-pretty` |

<details>
<summary>📁 Project Structure</summary>

```text
wom-mcp/
├── src/
│   ├── index.js          # MCP server entry point (stdio & Streamable HTTP)
│   ├── emqxClient.js     # EMQX Cloud MQTT client & session expiry recovery
│   └── logger.js         # Pino + pino-pretty stderr logger with timestamps
├── package.json
├── README.md
├── llms.txt
└── llms-full.txt
```

</details>

## 🗺️ Roadmap

- [x] EMQX Cloud WSS login & `esp32/wake` query/wake protocol
- [x] `stdio` MCP transport & `npx` executable support
- [x] Stateful Streamable HTTP transport (`/mcp`, `/health`)
- [x] Automatic MQTT session expiry recovery & HTTP session TTL cleanup
- [x] Timestamped human-readable logging (`pino-pretty`)
- [ ] Optional Bearer token auth for Streamable HTTP mode

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Commit your changes and open a Pull Request

## 📄 License

MIT
