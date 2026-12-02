import fs from "node:fs";
import path from "node:path";

function loadDotEnv(filePath = path.resolve(process.cwd(), ".env")): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key) out[key] = val;
  }
  return out;
}

export function normalizeWebhookUrl(baseOrWebhookUrl: string): string {
  const trimmed = baseOrWebhookUrl.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("WEBHOOK_URL is required (e.g. https://receipts.example.com).");
  return trimmed.endsWith("/api/telegram/webhook") ? trimmed : `${trimmed}/api/telegram/webhook`;
}

export async function registerTelegramWebhook(params: {
  botToken: string;
  webhookUrl: string;
  secretToken?: string;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; description?: string; webhookUrl: string }> {
  const botToken = params.botToken.trim();
  if (!botToken) {
    throw new Error("TELEGRAM_BOT_TOKEN is not set.");
  }
  const webhookUrl = normalizeWebhookUrl(params.webhookUrl);
  const fetchFn = params.fetchFn || fetch;
  const payload: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ["message"],
  };
  if (params.secretToken?.trim()) {
    payload.secret_token = params.secretToken.trim();
  }
  const res = await fetchFn(`https://api.telegram.org/bot${botToken}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await res.json()) as { ok?: boolean; description?: string };
  if (!res.ok || !body.ok) {
    throw new Error(`Telegram setWebhook failed (${res.status}): ${body.description || "unknown error"}`);
  }
  return { ok: true, description: body.description, webhookUrl };
}

async function main() {
  const envFile = loadDotEnv();
  const argUrl = process.argv.find((a) => a.startsWith("--url="))?.slice(6);
  const webhookUrl =
    argUrl ||
    process.env.WEBHOOK_URL ||
    envFile.WEBHOOK_URL ||
    process.env.PUBLIC_URL ||
    envFile.PUBLIC_URL ||
    "";
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || envFile.TELEGRAM_BOT_TOKEN || "").trim();
  const secretToken = (process.env.TELEGRAM_WEBHOOK_SECRET || envFile.TELEGRAM_WEBHOOK_SECRET || "").trim();

  if (!botToken) {
    console.error(
      "Missing TELEGRAM_BOT_TOKEN. Set TELEGRAM_BOT_TOKEN and WEBHOOK_URL in .env or environment, then rerun."
    );
    process.exitCode = 1;
    return;
  }
  if (!webhookUrl) {
    console.error(
      "Missing WEBHOOK_URL (or --url=https://your-worker-url). Pass your deployed Worker base URL and rerun."
    );
    process.exitCode = 1;
    return;
  }

  const result = await registerTelegramWebhook({ botToken, webhookUrl, secretToken });
  console.log(JSON.stringify({ ok: result.ok, webhookUrl: result.webhookUrl, description: result.description }));
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
