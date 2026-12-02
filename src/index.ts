export interface Env {
  RECEIPTS_KV?: KVNamespace;
  COINGECKO_API_KEY?: string;
  COINGECKO_API_MODE?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  SOLANA_RPC_URL?: string;
  SOLANA_MAINNET_RPC_URL?: string;
  SOLANA_WALLET_SECRET?: string;
  X402_PER_CHECK_BUDGET_USD?: string;
  X402_DAILY_BUDGET_USD?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ADMIN_IDS?: string;
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/health") {
    return Response.json({
      ok: true,
      service: "receipts",
      mode: env.COINGECKO_API_MODE || "public",
    });
  }
  return new Response("Receipts Worker ready", { status: 200 });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
