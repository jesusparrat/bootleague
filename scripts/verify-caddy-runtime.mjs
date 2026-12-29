import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http2 from "node:http2";
import net from "node:net";
import tls from "node:tls";

const IMAGE = process.env.CADDY_IMAGE ?? "bootleague-caddy-duckdns-ci";
const CONTAINER = `bootleague-caddy-runtime-${process.pid}`;
const PORT = 18443;

const CADDYFILE = `{
  auto_https disable_redirects
  admin off
  servers {
    protocols h1 h2
    timeouts {
      read_header 1s
      read_body 2s
      idle 2m
    }
  }
}

https://localhost:${PORT} {
  tls internal
  respond /ok "ok" 200
}
`;

function runDocker(args, input) {
  const res = spawnSync("docker", args, {
    encoding: "utf8",
    input,
    timeout: 30_000,
  });
  if (res.status !== 0) {
    throw new Error(`docker ${args.join(" ")} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

async function waitForTlsPort(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const sock = tls.connect(
          { host: "127.0.0.1", port, servername: "localhost", rejectUnauthorized: false, ALPNProtocols: ["http/1.1"] },
          () => {
            sock.end();
            resolve();
          },
        );
        sock.once("error", reject);
        sock.setTimeout(1_000, () => {
          sock.destroy(new Error("timeout"));
        });
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`Caddy did not start listening on TLS port ${port}`);
}

function sendRawTls(port, payload, waitMs = 4_000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const chunks = [];
    let settled = false;
    const done = (reason) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        reason,
        elapsedMs: Date.now() - start,
        raw: Buffer.concat(chunks).toString("utf8"),
      });
    };
    const sock = tls.connect(
      { host: "127.0.0.1", port, servername: "localhost", rejectUnauthorized: false, ALPNProtocols: ["http/1.1"] },
      () => {
        sock.write(payload);
      },
    );
    const timer = setTimeout(() => {
      sock.destroy();
      done("client_timeout");
    }, waitMs);
    sock.on("data", (c) => chunks.push(c));
    sock.once("close", () => done("closed"));
    sock.once("end", () => done("ended"));
    sock.once("error", (err) => {
      if (chunks.length > 0 || settled) {
        done("error_after_data");
      } else {
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

function testHttp2NoAltSvc(port) {
  return new Promise((resolve, reject) => {
    const client = http2.connect(`https://localhost:${port}`, {
      rejectUnauthorized: false,
      servername: "localhost",
    });
    client.once("error", reject);
    const req = client.request({ ":path": "/ok", ":method": "GET" });
    let headers = {};
    let body = "";
    req.on("response", (h) => {
      headers = h;
    });
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      client.close();
      resolve({ headers, body });
    });
    req.end();
  });
}

function testHttp2SlowBody(port, waitMs = 5_000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const client = http2.connect(`https://localhost:${port}`, {
      rejectUnauthorized: false,
      servername: "localhost",
    });
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve({ outcome, elapsedMs: Date.now() - start });
    };
    const timer = setTimeout(() => finish("client_timeout"), waitMs);
    client.once("error", () => finish("client_error"));
    const req = client.request(
      { ":path": "/ok", ":method": "POST", "content-length": "1024", "content-type": "application/json" },
      { endStream: false },
    );
    req.write('{"partial":');
    req.on("response", (h) => finish(`status_${h[":status"]}`));
    req.on("close", () => finish("stream_closed"));
    req.on("error", () => finish("stream_error"));
  });
}

async function main() {
  try {
    runDocker([
      "run",
      "-d",
      "--rm",
      "--name",
      CONTAINER,
      "-p",
      `127.0.0.1:${PORT}:${PORT}/tcp`,
      IMAGE,
      "sh",
      "-c",
      `cat <<'EOF' > /tmp/Caddyfile\n${CADDYFILE}EOF\ncaddy run --config /tmp/Caddyfile --adapter caddyfile`,
    ]);

    await waitForTlsPort(PORT);

    // 1. HTTP/1.1 normal request: 200 and no Alt-Svc advertising h3
    const h1 = await sendRawTls(
      PORT,
      `GET /ok HTTP/1.1\r\nHost: localhost:${PORT}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(h1.raw, /^HTTP\/1\.1 200 OK/i, `Expected HTTP/1.1 200, got: ${h1.raw}`);
    assert.doesNotMatch(h1.raw, /^alt-svc:.*h3/im, `HTTP/3 must not be advertised in Alt-Svc: ${h1.raw}`);

    // 2. HTTP/2 normal request: 200 and no Alt-Svc advertising h3
    const h2 = await testHttp2NoAltSvc(PORT);
    assert.equal(h2.headers[":status"], 200);
    assert.equal(h2.body, "ok");
    const altSvc = String(h2.headers["alt-svc"] ?? "");
    assert.equal(/h3/i.test(altSvc), false, `HTTP/2 must not advertise h3: ${altSvc}`);

    // 3. Verify UDP socket is NOT bound inside container (HTTP/3 disabled)
    const udpSockets = runDocker(["exec", CONTAINER, "sh", "-c", "cat /proc/net/udp /proc/net/udp6"]);
    const hexPort = PORT.toString(16).toUpperCase().padStart(4, "0");
    assert.equal(
      udpSockets.includes(`:${hexPort} `),
      false,
      `Caddy must not listen on UDP :${PORT} when protocols h1 h2 is set`,
    );

    // 4. HTTP/1.1 slow headers (read_header 1s)
    const slowHeader = await sendRawTls(
      PORT,
      `GET /ok HTTP/1.1\r\nHost: localhost:${PORT}\r\nX-Slow: `,
      3_500,
    );
    assert.notEqual(slowHeader.reason, "client_timeout", "Slow HTTP/1.1 headers should be closed by Caddy");
    assert.ok(slowHeader.elapsedMs < 3_500, `Slow headers took too long: ${slowHeader.elapsedMs}ms`);

    // 5. HTTP/1.1 slow body (read_body 2s)
    const slowBodyH1 = await sendRawTls(
      PORT,
      `POST /ok HTTP/1.1\r\nHost: localhost:${PORT}\r\nContent-Length: 500\r\n\r\n{"partial":`,
      4_500,
    );
    assert.notEqual(slowBodyH1.reason, "client_timeout", "Slow HTTP/1.1 body should be closed by Caddy");
    assert.ok(slowBodyH1.elapsedMs < 4_500, `Slow HTTP/1.1 body took too long: ${slowBodyH1.elapsedMs}ms`);

    // 6. HTTP/2 slow body (read_body 2s)
    const slowBodyH2 = await testHttp2SlowBody(PORT, 4_500);
    assert.notEqual(slowBodyH2.outcome, "client_timeout", "Slow HTTP/2 body should be closed by Caddy");
    assert.ok(slowBodyH2.elapsedMs < 4_500, `Slow HTTP/2 body took too long: ${slowBodyH2.elapsedMs}ms`);

    // Keep net imported check unused-free
    assert.equal(typeof net.createConnection, "function");
    console.log("Caddy 2.9.1 runtime verification PASSED (h1/h2 only, no h3/UDP, slow headers & bodies closed).");
  } finally {
    spawnSync("docker", ["rm", "-f", CONTAINER], { stdio: "ignore" });
  }
}

await main();
