import { loadConfig } from "./config.ts";
import { log } from "./log.ts";
import { startGatewayServers, type AppServer } from "./server.ts";

const config = loadConfig(process.env);
let server: AppServer | null = null;

void startGatewayServers(config).then(
  (started) => {
    server = started;
    log("info", "gateway escuchando", {
      host: config.host,
      port: config.port,
      publicHost: config.publicPort !== null ? config.publicHost : null,
      publicPort: config.publicPort,
      ace: new URL(config.aceBase).host,
    });
    if (config.publicPort !== null && config.trustedProxyIps.isEmpty && config.nodeEnv === "production") {
      log("warn", "listener público activo sin TRUSTED_PROXY_IPS: se ignorará X-Forwarded-For", {
        publicPort: config.publicPort,
      });
    }
  },
  (error: unknown) => {
    log("error", "no se pudo iniciar el gateway", {
      message: error instanceof Error ? error.message : "error",
    });
    process.exit(1);
  },
);

let closing = false;
function stop(signal: NodeJS.Signals) {
  if (closing) return;
  closing = true;
  log("info", "cerrando gateway", { signal });
  if (!server) {
    process.exit(0);
    return;
  }
  void server.shutdown().then(
    () => process.exit(0),
    (error: unknown) => {
      log("error", "error al cerrar gateway", {
        message: error instanceof Error ? error.message : "error",
      });
      process.exit(1);
    },
  );
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
