// check-turn.mjs
import "dotenv/config";

const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
const apiToken = process.env.CLOUDFLARE_TURN_KEY_SECRET;

const mask = (v) =>
  v ? `${v.slice(0, 4)}...${v.slice(-4)} (length ${v.length})` : "MISSING";

console.log("CLOUDFLARE_TURN_KEY:", mask(keyId));
console.log("CLOUDFLARE_TURN_KEY_SECRET:", mask(apiToken));

if (!keyId || !apiToken) {
  console.error(
    "\nFAIL: one or both variables are not loaded. Check your .env file and its location.",
  );
  process.exit(1);
}
if (keyId !== keyId.trim() || apiToken !== apiToken.trim()) {
  console.error(
    "\nFAIL: value has leading or trailing spaces. Remove them in .env.",
  );
  process.exit(1);
}

const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`;

const res = await fetch(url, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ ttl: 3600 }),
});

const body = await res.text();
console.log("\nHTTP status:", res.status);

if (!res.ok) {
  console.error("Response body:", body);
  console.error(
    "\nFAIL: Cloudflare rejected the request. A 401 means the API token or key ID is wrong, or the token lacks Realtime/Calls permission.",
  );
  process.exit(1);
}

const data = JSON.parse(body);
const servers = data.iceServers ?? [];
console.log(
  "iceServers returned:",
  Array.isArray(servers) ? servers.length : 1,
);
console.log(
  "URLs:",
  JSON.stringify(
    servers.flatMap((s) => s.urls ?? []),
    null,
    2,
  ),
);
console.log("\nOK: TURN credentials generated. Credentials are not printed.");
