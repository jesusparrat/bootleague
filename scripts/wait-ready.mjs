const base = process.env.GATEWAY_URL ?? "http://127.0.0.1:8080";
const token = process.env.BOOTLEAGUE_TOKEN;
const authHeaders = token ? { authorization: `Bearer ${token}` } : undefined;

async function waitReady() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${base}/health/ready`, authHeaders ? { headers: authHeaders } : undefined);
      if (response.ok) return;
    } catch {
      // el gateway todavía arranca
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("el gateway no está listo");
}

await waitReady();
console.log("gateway listo");
