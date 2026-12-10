// Audit one call achievement post by hand: npx tsx --env-file=.env scripts/call-audit.ts https://t.me/spydefi/1678200
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { parseAchievement } from "../src/calls/achievement.js";
import { auditCall } from "../src/calls/audit.js";
import { fetchChannelPost } from "../src/watch/channelPage.js";
import { MemoryBundleStore } from "../src/bundle/store.js";

const m = (process.argv[2] || "").match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/);
if (!m) throw new Error("usage: call-audit.ts <achievement post url>");
const post = await fetchChannelPost(m[1], Number(m[2]));
if (!post) throw new Error("post not found");
const ach = parseAchievement(post.text, post.links, post.url);
if (!ach) throw new Error("not a call achievement: " + post.text.slice(0, 120));
console.log("achievement", ach);
const cm = ach.callUrl?.match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/);
if (!cm) throw new Error("no call link");
const call = await fetchChannelPost(cm[1], Number(cm[2]));
if (!call) throw new Error("call post not found: " + ach.callUrl);
console.log("call", call.postedAt, call.text.slice(0, 200));
const mode = (process.env.COINGECKO_API_MODE || "pro").trim().toLowerCase() === "demo" ? "demo" : "pro";
const client = new CoinGeckoClient({ mode, apiKey: process.env.COINGECKO_API_KEY });
const r = await auditCall({ achievement: ach, achievementPost: post, call, client, nowMs: Date.now(), makeId: () => "rcpt_local", store: new MemoryBundleStore() });
if (typeof r === "string") console.log("FAILED", r);
else for (const v of r.verdicts) console.log(v.verdict, "|", v.claimedDisplay, "|", v.observedDisplay, "\n   ", v.reason);
