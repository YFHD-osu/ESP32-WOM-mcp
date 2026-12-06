import mqtt from "mqtt";
import { logger } from "./logger.js";

export const DEFAULT_MQTT_PORT = "8084";
export const DEFAULT_MQTT_TOPIC = "esp32/wake";

/**
 * Resolve the WebSocket broker URL from MQTT_BROKER_WS, or build it from
 * MQTT_BROKER and MQTT_PORT.
 */
export function resolveMqttBrokerWs({ brokerWs, broker, port } = {}) {
  const trimmedWs = typeof brokerWs === "string" ? brokerWs.trim() : "";
  if (trimmedWs) {
    return trimmedWs;
  }
  const trimmedBroker = typeof broker === "string" ? broker.trim() : "";
  if (trimmedBroker) {
    const resolvedPort =
      (typeof port === "string" ? port.trim() : String(port ?? "")).trim() ||
      DEFAULT_MQTT_PORT;
    return `wss://${trimmedBroker}:${resolvedPort}/mqtt`;
  }
  return "";
}

// Note: It typically takes about 30 seconds after waking a computer before it reports as online.
export const WAKE_ONLINE_DELAY_SECONDS = 30;

function isAuthError(error) {
  const msg = String(error?.message || error || "");
  return (
    msg.includes("Not authorized") ||
    msg.includes("Bad username or password") ||
    msg.includes("Invalid username or password")
  );
}

function isSessionExpiredOrConnectionError(error) {
  const msg = String(error?.message || error || "").toLowerCase();
  return (
    msg.includes("session") ||
    msg.includes("expired") ||
    msg.includes("disconnect") ||
    msg.includes("connection closed") ||
    msg.includes("not connected") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("epipe") ||
    msg.includes("offline")
  );
}

/**
 * EMQX Cloud MQTT client handling automatic login, session expiration recovery,
 * device status queries, and Wake-on-LAN commands.
 * Login and protocol logic are based on script.js.
 */
export class EmqxWakeClient {
  /**
   * @param {object} options
   * @param {string} [options.brokerWs]
   * @param {string} [options.topic]
   * @param {string} [options.username]
   * @param {string} [options.password]
   * @param {number} [options.connectTimeoutMs]
   * @param {number} [options.queryTimeoutMs]
   */
  constructor(options = {}) {
    this.brokerWs = options.brokerWs || "";
    this.topic = options.topic || DEFAULT_MQTT_TOPIC;
    this.username = options.username || "";
    this.password = options.password || "";
    this.connectTimeoutMs = options.connectTimeoutMs ?? 10000;
    this.queryTimeoutMs = options.queryTimeoutMs ?? 8000;

    this.client = null;
    this.connectPromise = null;
    this.queryPromise = null;
    this.cachedDevices = [];
  }

  /**
   * Update credentials; if already connected and credentials changed, disconnect first.
   */
  setCredentials(username, password) {
    const changed = username !== this.username || password !== this.password;
    this.username = username;
    this.password = password;
    if (changed && this.client) {
      logger.info("Credentials updated; resetting existing MQTT session");
      this.disconnect();
    }
  }

  /**
   * Ensure an active, authenticated MQTT connection and topic subscription.
   */
  async ensureConnected(username, password) {
    if (!this.brokerWs) {
      throw new Error(
        "Missing MQTT broker configuration. Set MQTT_BROKER_WS, or set MQTT_BROKER (and optional MQTT_PORT) environment variables."
      );
    }

    const user = username ?? this.username;
    const pass = password ?? this.password;

    if (!user || !pass) {
      throw new Error(
        "Missing EMQX Cloud credentials. Set EMQX_USERNAME and EMQX_PASSWORD environment variables or pass them as parameters."
      );
    }

    if (user !== this.username || pass !== this.password) {
      this.setCredentials(user, pass);
    }

    if (this.client && this.client.connected && !this.client.disconnecting) {
      return;
    }

    // Clear stale disconnected client before opening a new session
    if (this.client && !this.client.connected) {
      this.cleanupClient();
    }

    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise((resolve, reject) => {
      const clientId = "mcp-client-" + Math.random().toString(16).slice(2, 10);
      logger.info(
        { broker: this.brokerWs, topic: this.topic, clientId },
        "Connecting to EMQX Cloud"
      );

      const client = mqtt.connect(this.brokerWs, {
        username: this.username,
        password: this.password,
        clientId,
        clean: true,
        connectTimeout: this.connectTimeoutMs,
        reconnectPeriod: 0, // Managed explicitly to avoid infinite loops on invalid credentials
      });

      this.client = client;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.cleanupClient();
          const err = new Error(
            `Timed out connecting to EMQX Cloud (${this.connectTimeoutMs}ms)`
          );
          logger.error({ err }, "EMQX Cloud connection timeout");
          reject(err);
        }
      }, this.connectTimeoutMs);

      client.on("connect", () => {
        client.subscribe(this.topic, (err) => {
          if (settled) return;
          clearTimeout(timer);
          settled = true;
          if (err) {
            this.cleanupClient();
            const subErr = new Error(
              `Failed to subscribe to topic ${this.topic}: ${err.message}`
            );
            logger.error({ err: subErr }, "MQTT subscription failed");
            reject(subErr);
            return;
          }
          logger.info(
            { topic: this.topic, clientId },
            "Connected and subscribed to EMQX Cloud"
          );
          resolve();
        });
      });

      client.on("error", (error) => {
        const authErr = isAuthError(error);
        const formatted = authErr
          ? new Error("Invalid username or password")
          : new Error(`MQTT connection error: ${error.message || String(error)}`);

        logger.error({ err: error, authErr }, "MQTT client error");

        if (!settled) {
          clearTimeout(timer);
          settled = true;
          this.cleanupClient();
          reject(formatted);
        } else if (this.client === client) {
          // Post-connect error (e.g. session expired or broker error)
          this.cleanupClient();
        }
      });

      client.on("disconnect", (packet) => {
        logger.warn(
          { reasonCode: packet?.reasonCode },
          "Received MQTT disconnect packet (session may have expired)"
        );
        if (this.client === client) {
          this.cleanupClient();
        }
      });

      client.on("offline", () => {
        logger.warn("MQTT client went offline");
        if (this.client === client) {
          this.cleanupClient();
        }
      });

      client.on("close", () => {
        if (this.client === client) {
          logger.info("MQTT session closed");
          this.client = null;
        }
      });
    }).finally(() => {
      this.connectPromise = null;
    });

    return this.connectPromise;
  }

  cleanupClient() {
    if (this.client) {
      const oldClient = this.client;
      this.client = null;
      try {
        oldClient.removeAllListeners();
        oldClient.end(true);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  disconnect() {
    this.cleanupClient();
    this.connectPromise = null;
  }

  /**
   * Execute an MQTT operation with automatic re-login if the session expired or disconnected.
   */
  async withSessionRetry(operationName, username, password, fn) {
    await this.ensureConnected(username, password);
    try {
      return await fn();
    } catch (error) {
      if (!isAuthError(error) && isSessionExpiredOrConnectionError(error)) {
        logger.warn(
          { operation: operationName, err: error.message },
          "MQTT session expired or disconnected; re-authenticating and retrying"
        );
        this.cleanupClient();
        await this.ensureConnected(username, password);
        return await fn();
      }
      throw error;
    }
  }

  /**
   * Query all registered devices and their online status.
   * Mirrors script.js: publish("esp32/wake", '{"cmd": "query"}') and parse responses.
   */
  async queryDevices(username, password) {
    return this.withSessionRetry("queryDevices", username, password, () =>
      this._executeQueryDevices()
    );
  }

  async _executeQueryDevices() {
    if (this.queryPromise) {
      return this.queryPromise;
    }

    const client = this.client;
    if (!client || !client.connected) {
      throw new Error("MQTT session is not connected");
    }

    this.queryPromise = new Promise((resolve, reject) => {
      let expectedCount = null;
      const devices = [];
      let settled = false;

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.removeListener("message", onMessage);
        client.removeListener("close", onDisconnect);
        client.removeListener("error", onDisconnect);
        if (err) {
          reject(err);
        } else {
          this.cachedDevices = devices;
          logger.info({ count: devices.length }, "Queried device statuses");
          resolve(devices);
        }
      };

      const onDisconnect = (err) => {
        finish(
          new Error(
            `MQTT session closed during query: ${err?.message || "disconnected"}`
          )
        );
      };

      const onMessage = (topic, payloadBuffer) => {
        if (topic !== this.topic) return;
        const message = payloadBuffer.toString().trim();

        if (message === "OK") {
          return;
        }

        // A numeric payload indicates the total device count
        if (!Number.isNaN(Number(message)) && message !== "") {
          expectedCount = parseInt(message, 10);
          if (expectedCount === 0) {
            finish(null);
          }
          return;
        }

        let data;
        try {
          data = JSON.parse(message);
        } catch {
          return;
        }

        const name = data.na;
        const description = data.ip;
        const icon = data.im;
        const online = data.st === "1";

        if (
          name == null ||
          description == null ||
          icon == null ||
          data.st == null
        ) {
          return;
        }

        const deviceId = devices.length;
        devices.push({
          deviceId,
          name,
          ip: description,
          icon,
          online,
          status: online ? "online" : "offline",
        });

        if (expectedCount !== null && devices.length >= expectedCount) {
          finish(null);
        }
      };

      const timer = setTimeout(() => {
        if (devices.length > 0) {
          finish(null);
        } else if (expectedCount === 0) {
          finish(null);
        } else {
          finish(
            new Error(
              `Timed out querying device status (${this.queryTimeoutMs}ms); no response from ESP32.`
            )
          );
        }
      }, this.queryTimeoutMs);

      client.on("message", onMessage);
      client.once("close", onDisconnect);
      client.once("error", onDisconnect);

      client.publish(this.topic, JSON.stringify({ cmd: "query" }), (err) => {
        if (err) {
          finish(new Error(`Failed to publish query command: ${err.message}`));
        }
      });
    }).finally(() => {
      this.queryPromise = null;
    });

    return this.queryPromise;
  }

  /**
   * Wake a target device by deviceId or deviceName.
   * Note: It typically takes about 30 seconds after waking a computer before it reports as online.
   *
   * @param {object} target
   * @param {number} [target.deviceId] Zero-based device index
   * @param {string} [target.deviceName] Device name (na)
   * @param {string} [target.username]
   * @param {string} [target.password]
   */
  async wakeDevice({ deviceId, deviceName, username, password } = {}) {
    return this.withSessionRetry("wakeDevice", username, password, async () => {
      let resolvedId = deviceId;
      let resolvedName = deviceName;

      if (resolvedId == null) {
        if (!deviceName) {
          throw new Error(
            "Please provide either device_id or device_name to identify the computer to wake."
          );
        }
        const devices = await this._executeQueryDevices();
        const matched = devices.find(
          (d) => d.name.toLowerCase() === deviceName.trim().toLowerCase()
        );
        if (!matched) {
          const available = devices
            .map((d) => `${d.deviceId}: ${d.name}`)
            .join(", ");
          throw new Error(
            `Device "${deviceName}" not found. Available devices: ${available || "none"}`
          );
        }
        resolvedId = matched.deviceId;
        resolvedName = matched.name;
      } else if (!resolvedName) {
        const cached = this.cachedDevices.find((d) => d.deviceId === resolvedId);
        if (cached) {
          resolvedName = cached.name;
        }
      }

      if (!this.client || !this.client.connected) {
        throw new Error("MQTT session is not connected");
      }

      // Publish wake command: {"cmd": "wake", "dev": <deviceID>}
      // Note: It typically takes about 30 seconds after waking a computer before it reports as online.
      const payload = JSON.stringify({ cmd: "wake", dev: resolvedId });

      await new Promise((resolve, reject) => {
        this.client.publish(this.topic, payload, (err) => {
          if (err) {
            reject(new Error(`Failed to publish wake command: ${err.message}`));
            return;
          }
          resolve();
        });
      });

      logger.info(
        { deviceId: resolvedId, deviceName: resolvedName },
        "Sent wake command"
      );

      return {
        deviceId: resolvedId,
        deviceName: resolvedName ?? `device-${resolvedId}`,
        commandSent: payload,
        // Note: It typically takes about 30 seconds after waking a computer before it reports as online.
        note: `Wake command sent. It typically takes about ${WAKE_ONLINE_DELAY_SECONDS} seconds for the computer to come online before checking status again.`,
      };
    });
  }
}
