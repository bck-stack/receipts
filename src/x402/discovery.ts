import {
  X402_AMOUNT_ATOMIC,
  X402_AMOUNT_USD,
  X402_EXAMPLE_INPUT,
  X402_MAX_POST_CHARS,
  X402_SOLANA_NETWORK,
  X402_USDC_MINT,
} from "./seller.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE",
};

export function renderWellKnownX402(origin: string): Response {
  const url = `${origin}/api/x402/check`;
  return Response.json(
    {
      // x402 directories (x402scan and others) read `version` and the plain list of resource URLs.
      version: 1,
      x402Version: 2,
      name: "Receipts",
      description:
        "Fact-check a Solana token post or X link against live CoinGecko market data and seal the receipt on Solana.",
      resources: [url],
      endpoints: [
        {
          url,
          method: "POST",
          price: `$${X402_AMOUNT_USD.toFixed(2)}`,
          amount: X402_AMOUNT_ATOMIC,
          asset: X402_USDC_MINT,
          network: X402_SOLANA_NETWORK,
          example: X402_EXAMPLE_INPUT,
        },
      ],
      openapi: `${origin}/openapi.json`,
      mcp: `${origin}/mcp`,
    },
    { status: 200, headers: CORS_HEADERS }
  );
}

export function renderOpenApiSpec(origin: string): Response {
  return Response.json(
    {
      openapi: "3.1.0",
      info: {
        title: "Receipts x402 API",
        version: "0.1.0",
        description: "Pay-per-check Solana token fact-checker with Solana Memo sealing.",
        contact: { email: "sitechecktools@gmail.com" },
      },
      servers: [{ url: origin }],
      paths: {
        "/api/x402/check": {
          post: {
            summary: "Fact-check a Solana token post",
            description:
              "Requires an x402 v2 payment ($0.03 USDC on Solana mainnet). Payment is verified before work and settled only after the check succeeds.",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["post"],
                    properties: {
                      post: {
                        type: "string",
                        maxLength: X402_MAX_POST_CHARS,
                        description: "Solana token post text or X post link.",
                      },
                    },
                  },
                  example: X402_EXAMPLE_INPUT,
                },
              },
            },
            responses: {
              "200": {
                description: "Checked verdicts and Solana-sealed receipt.",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        verdicts: { type: "array" },
                        receiptUrl: { type: "string" },
                        seal: { type: "object" },
                        paidBy: { type: "object" },
                      },
                    },
                  },
                },
              },
              "402": {
                description: "Payment required (x402 v2 PAYMENT-REQUIRED header and JSON body).",
              },
            },
          },
        },
      },
    },
    { status: 200, headers: CORS_HEADERS }
  );
}

export function renderLlmsTxt(origin: string): Response {
  const lines = [
    "# Receipts",
    "Fact-checker for Solana token posts against live CoinGecko market data, with a Solana Memo seal.",
    `Endpoint: POST ${origin}/api/x402/check`,
    `Price: $${X402_AMOUNT_USD.toFixed(2)} USDC on Solana (${X402_SOLANA_NETWORK}) via x402 v2`,
    `MCP: POST ${origin}/mcp (tool: check_claims)`,
    `Example body: ${JSON.stringify(X402_EXAMPLE_INPUT)}`,
    `Discovery: ${origin}/.well-known/x402 · ${origin}/openapi.json`,
  ];
  return new Response(lines.join("\n") + "\n", {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}
