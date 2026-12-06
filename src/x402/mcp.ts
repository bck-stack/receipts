import {
  X402_AMOUNT_USD,
  X402_EXAMPLE_INPUT,
  X402_MAX_POST_CHARS,
  X402_SOLANA_NETWORK,
} from "./seller.js";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const PAYMENT_META = "x402/payment";
const PAYMENT_RESPONSE_META = "x402/payment-response";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function decodeBase64Json(raw: string): unknown {
  const bin = atob(raw);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function encodeBase64Json(obj: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function textResult(obj: unknown, isError = false, meta?: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }],
    ...(obj && typeof obj === "object" && !Array.isArray(obj) ? { structuredContent: obj } : {}),
    ...(isError ? { isError: true } : {}),
    ...(meta ? { _meta: meta } : {}),
  };
}

export const MCP_CHECK_TOOL = {
  name: "check_claims",
  title: "Fact-check a Solana token post",
  description: `Fact-check a Solana token post or X link against live CoinGecko data and seal the receipt on Solana. Price: $${X402_AMOUNT_USD.toFixed(2)} USDC on Solana (${X402_SOLANA_NETWORK}) via x402; failed checks are not charged.`,
  inputSchema: {
    type: "object",
    properties: {
      post: {
        type: "string",
        maxLength: X402_MAX_POST_CHARS,
        description: "Solana token post text or X post link.",
      },
    },
    required: ["post"],
  },
  annotations: {
    readOnlyHint: true,
    openWorldHint: true,
  },
  _meta: {
    "x402/price": `$${X402_AMOUNT_USD.toFixed(2)}`,
    "x402/route": "POST /api/x402/check",
    "x402/example": X402_EXAMPLE_INPUT,
  },
};

export async function handleMcpRequest(
  request: Request,
  origin: string,
  dispatchCheck: (checkRequest: Request) => Promise<Response>
): Promise<Response> {
  let msg: JsonRpcRequest;
  try {
    msg = (await request.json()) as JsonRpcRequest;
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 }
    );
  }

  const id = msg?.id;
  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) =>
    Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return fail(-32600, "Invalid Request");
  }
  if (id === undefined) {
    return new Response(null, { status: 202 });
  }

  switch (msg.method) {
    case "initialize": {
      const asked = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: "receipts",
          title: "Receipts (x402 Solana fact-checker)",
          version: "0.1.0",
          websiteUrl: origin,
        },
        instructions: `Call check_claims({post}) without payment to receive x402 v2 payment requirements ($${X402_AMOUNT_USD.toFixed(2)} USDC on Solana), then repeat the call with the signed PaymentPayload in params._meta["${PAYMENT_META}"]. Failed checks are not charged.`,
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: [MCP_CHECK_TOOL] });
    case "tools/call": {
      const name = msg.params?.name;
      if (name !== "check_claims") {
        return fail(-32602, `Unknown tool: ${String(name ?? "")}`);
      }
      const args =
        msg.params?.arguments && typeof msg.params.arguments === "object"
          ? (msg.params.arguments as Record<string, unknown>)
          : {};
      const meta =
        msg.params?._meta && typeof msg.params._meta === "object"
          ? (msg.params._meta as Record<string, unknown>)
          : {};
      const payment = meta[PAYMENT_META];

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (payment) {
        headers["PAYMENT-SIGNATURE"] =
          typeof payment === "string" ? payment : encodeBase64Json(payment);
      }

      const checkReq = new Request(`${origin}/api/x402/check`, {
        method: "POST",
        headers,
        body: JSON.stringify({ post: args.post ?? "" }),
      });
      const res = await dispatchCheck(checkReq);

      if (res.status === 402) {
        const hdr = res.headers.get("payment-required");
        let paymentRequired: unknown = null;
        try {
          paymentRequired = hdr ? decodeBase64Json(hdr) : await res.json();
        } catch {
          paymentRequired = null;
        }
        if (!paymentRequired) {
          return reply(
            textResult({ error: "Payment required, but payment requirements could not be read." }, true)
          );
        }
        return reply(textResult(paymentRequired, true));
      }

      let out: Record<string, unknown>;
      try {
        out = (await res.json()) as Record<string, unknown>;
      } catch {
        out = { error: `HTTP ${res.status}` };
      }
      if (res.status >= 400) {
        return reply(textResult({ ...out, status: res.status, charged: false }, true));
      }

      const settledHeader = res.headers.get("payment-response");
      let receipt: unknown;
      try {
        receipt = settledHeader ? decodeBase64Json(settledHeader) : undefined;
      } catch {
        receipt = undefined;
      }
      return reply(
        textResult(out, false, receipt ? { [PAYMENT_RESPONSE_META]: receipt } : undefined)
      );
    }
    case "resources/list":
      return reply({ resources: [] });
    case "resources/templates/list":
      return reply({ resourceTemplates: [] });
    case "prompts/list":
      return reply({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}
