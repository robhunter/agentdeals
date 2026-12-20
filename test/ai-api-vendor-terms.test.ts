import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { assertPopulationFloor } from "./population-floor.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { retainedShutdownDetailsPage } from "./retained-shutdown-details.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, "..");

let server: ChildProcess;
let base = "";

function startServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", [path.join(REPO, "dist", "serve.js")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC" },
    });
    const timeout = setTimeout(() => {
      proc.kill();
      reject(new Error("Server startup timeout"));
    }, 20000);
    proc.stderr!.on("data", (data: Buffer) => {
      const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
      if (match) {
        base = `http://localhost:${match[1]}`;
        clearTimeout(timeout);
        resolve(proc);
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

const ENTITIES: Record<string, string> = {
  "&mdash;": "—", "&ndash;": "–", "&amp;": "&", "&quot;": '"', "&#39;": "'", "&#x27;": "'",
  "&rsquo;": "’", "&lsquo;": "‘", "&nbsp;": " ", "&darr;": "↓", "&rsaquo;": ">",
  "&lt;": "<", "&gt;": ">", "&middot;": "·", "&rarr;": "→", "&nearr;": "↗", "&hellip;": "…",
};

const INLINE_TAG = /<\/?(?:a|abbr|b|code|em|i|small|span|strong|sub|sup)\b[^>]*>/gi;

function decode(text: string): string {
  return text.replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e] ?? e);
}

function readableText(html: string): string {
  const body = html
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(INLINE_TAG, "")
    .replace(/<[^>]+>/g, " ");
  return decode(body).replace(/\s+/g, " ").trim();
}

function structuredStrings(html: string): string[] {
  const strings: string[] = [];
  for (const m of html.matchAll(/<meta[^>]+content="([^"]*)"/gi)) strings.push(decode(m[1]));
  for (const m of html.matchAll(/<title>([\s\S]*?)<\/title>/gi)) strings.push(decode(m[1]));
  for (const [, raw] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    };
    try {
      walk(JSON.parse(raw));
    } catch {
      continue;
    }
  }
  return strings.map((s) => s.replace(/\s+/g, " ").trim());
}

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

type Rule = { vendor: string; names: RegExp | null; within: number; notAfter?: RegExp; retired: RegExp[] };

const literally = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const RULES: Rule[] = [
  {
    vendor: "xAI", names: /xAI|Grok/g, within: 200,
    retired: [/\$25 (?:in )?(?:free|signup)/, /\$25 free/, /\$150\/month/, /\$175\/month/, /data sharing program/, /(?<!retired )Grok 4\.1(?! Fast was retired)/, /cheapest frontier/],
  },
  {
    vendor: "Anthropic API", names: /Anthropic|Claude(?! Code)/g, notAfter: /Claude Code|Copilot|Cursor|Windsurf/g, within: 200,
    retired: [/Limited access via console/, /Console access/, /Rate-limited \(free\)/, /Opus 5(?![.\d])/, /Claude 4 Opus/, /\$7\.3B/, /current lineup decides/],
  },
  {
    vendor: "Anthropic API", names: /Anthropic|Claude(?! Code)/g, notAfter: /Claude Code|Gemini/g, within: 60,
    retired: [/No free tier/, /free tier with rate limits/, /Free tier available/, /Free API tier/],
  },
  {
    vendor: "OpenAI", names: /OpenAI(?! Codex)|DALL-E|dall-e|gpt-image|Realtime API/g, within: 200,
    retired: [/GPT-3\.5.{0,30}?(?:only|free|3 RPM)/, /\b3 RPM\b/, /free trial credits/, /trial credits/, /GPT-4 free access/, /no GPT-4/, /limits cut Jun 2025/, /use dall-e-3/, /dall-e-3 or gpt-image-1/],
  },
  { vendor: "OpenAI", names: /Realtime API Beta/g, within: 60, retired: [/May 7, 2026/, /2026-05-07/] },
  {
    vendor: "OpenAI", names: /OpenAI(?! Codex|-compatible)/g, notAfter: /Google|Gemini|Anthropic|Claude|Cloudflare/g, within: 200,
    retired: [/\b[Tt]ier[ -]?[1-5]\b/],
  },
  {
    vendor: "OpenRouter", names: /OpenRouter/g, within: 200,
    retired: [/~30 free models/, /30\+ models through one API/, /~20 RPM/, /20 RPM per model/, /DeepSeek R1, Llama 3\.3/, /100\+ models (?:aggregated|from multiple)/, /across 100\+ models/, /One API key for 200\+/, /Routes to cheapest/, /Universal gateway to 200/],
  },
  { vendor: "Together AI", names: /Together(?: AI|\.ai)/g, notAfter: /Fireworks|SiliconFlow/g, within: 200, retired: [/\$1 (?:free )?credits?/] },
  {
    vendor: "Hugging Face", names: /Hugging Face/g, within: 200,
    retired: [/unlimited (?:model )?hosting/, /800K\+/, /200\+ (?:inference )?providers/, /AWS, GCP/, /Inference Pro(?!viders)/, /\$0\.06\/hr/, /free inference API access/, /Free \(inference API\)/, /models locally with their inference API/, /\$0\.10(?:\/mo(?:nth)?\b| a month)/],
  },
  {
    vendor: "NVIDIA NIM", names: /NVIDIA NIM|\bNIM\b|build\.nvidia\.com/g, within: 200,
    retired: [/1,000 free (?:API )?credits/, /1K credits/, /Credit-based/, /Llama 3\.1, Mistral/, /[Ee]nterprise-grade/, /~40 RPM/, /No credit card required for development/],
  },
  { vendor: "NVIDIA NIM", names: /NVIDIA NIM/g, within: 40, retired: [/Llama 3\.1 70B/] },
  { vendor: "LLM7.io", names: /LLM7/g, within: 200, retired: [/UK-based/, /donor/, /No published (?:rate )?limits/, /30\+ models/, /DeepSeek R1, Qwen2\.5/, /Completely free/, /1M tokens\/24h/] },
  { vendor: "Mistral AI", names: /Mistral/g, within: 200, retired: [/\$10(?: a month|\/mo(?:nth)?) (?:in )?API credits/] },
  { vendor: "Claude Code", names: /Claude Code/g, within: 60, retired: [/Free during beta/] },
  { vendor: "Zhipu AI", names: /Zhipu|GLM-4/g, within: 200, retired: [/no rate limits/, /20 million tokens/, /GLM-4\.5-Flash/, /welcome package/] },
  { vendor: "Baseten", names: /Baseten/g, within: 200, retired: [/\$30 (?:in |free )/] },
  {
    vendor: "any vendor", names: null, within: 0,
    retired: [
      "most providers are pay-as-you-go with signup credits", "Inference Endpoints ($0.06/hr+)", "still starts at Tier 1 limits",
      "Routes to cheapest provider", "Optimized with TensorRT-LLM", "Supported by donors", "Universal gateway to 200",
      "Largest model hub (800K", "(200K) for highest quality", "Free option: Free tier with rate limits",
      "$25.00 for the preview tool on non-reasoning models, and retrieved content",
      "more predictable pricing without surprise pausing", "only OpenAI Responses API and Google Gemini offer direct equivalents",
      "Claude offers computer use for browser-based code execution", "removal of the Assistants API free tier",
      "Limits increased Feb 2026 and Mar 2026",
    ].map(literally),
  },
];

function everyString(file: string): string[] {
  const strings: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") strings.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(JSON.parse(readFileSync(path.join(REPO, "data", file), "utf8")));
  return strings;
}

const LISTING_TIERS: string[] = JSON.parse(readFileSync(path.join(REPO, "data", "index.json"), "utf8")).offers.map((o: { tier: string }) => o.tier);
const STORED_TEXT = [
  ...new Set([...everyString("deal_changes.json"), ...everyString("index.json")].flatMap(sentencesOf).filter((s) => s.length >= 20)),
  ...new Set(LISTING_TIERS),
];
const RETIRED = RULES.flatMap((rule) => rule.retired);
const STORED_WITH_A_RETIRED_TERM = STORED_TEXT.filter((text) => RETIRED.some((term) => term.test(text)));
const QUOTE_REACHES_BACK_AT_LEAST = 20;

function quotesStoredText(text: string, at: number, matched: string): boolean {
  return STORED_WITH_A_RETIRED_TERM.some((stored) => {
    for (let within = stored.indexOf(matched); within >= 0; within = stored.indexOf(matched, within + 1)) {
      const start = at - within;
      if (start < 0) continue;
      if (text.startsWith(stored, start) || text.startsWith(stored.replace(/[.!?]$/, ""), start)) return true;
      if (within >= QUOTE_REACHES_BACK_AT_LEAST && text.startsWith(stored.slice(0, within + matched.length), start)) return true;
    }
    return false;
  });
}

function namesTheVendorNear(text: string, at: number, end: number, rule: Rule): boolean {
  if (!rule.names) return true;
  const from = Math.max(0, at - rule.within);
  const around = text.slice(from, Math.min(text.length, end + rule.within));
  const mentions: { at: number; end: number; vendor: boolean }[] = [];
  for (const m of around.matchAll(rule.names)) mentions.push({ at: from + m.index!, end: from + m.index! + m[0].length, vendor: true });
  for (const m of rule.notAfter ? around.matchAll(rule.notAfter) : []) mentions.push({ at: from + m.index!, end: from + m.index! + m[0].length, vendor: false });
  const before = mentions.filter((m) => m.end <= at).sort((a, b) => b.end - a.end);
  if (before.length > 0) return before[0].vendor;
  return mentions.some((m) => m.vendor && m.at >= end);
}

function retiredTermsIn(route: string, surface: string, text: string): string[] {
  const found: string[] = [];
  for (const rule of RULES) {
    for (const term of rule.retired) {
      for (const m of text.matchAll(new RegExp(term.source, `${term.flags}g`))) {
        const at = m.index!;
        const end = at + m[0].length;
        if (!namesTheVendorNear(text, at, end, rule) || quotesStoredText(text, at, m[0])) continue;
        found.push(`${route} (${surface}) ${rule.vendor} "${m[0]}": ${text.slice(Math.max(0, at - 70), end + 40)}`);
      }
    }
  }
  return found;
}

const RETIRED_PAGES = ["/dall-e-shutdown", "/openai-realtime-migration"];

const UNLISTED_SURFACES = ["/feed.xml"];

const STATED: Record<string, string[]> = {
  "/google-developer-program-2026": [
    "500+ models aggregated",
  ],
  "/shutdowns": [
    "dall-e-2 and dall-e-3 removed from the API — OpenAI lists gpt-image-2, gpt-image-1 or gpt-image-1-mini as substitutes, and gpt-image-1 itself shuts down on 2026-10-23 (gpt-image-1-mini on 2026-12-01)",
    "Image generation apps calling dall-e-2 or dall-e-3",
    "Developers calling dall-e-2 or dall-e-3, including image generation calls (POST /v1/images/generations) that leave out the model parameter, which OpenAI's reference says default to dall-e-2 unless a parameter specific to the GPT image models is used, and any use of the image variations endpoint, which supports only dall-e-2.",
    "OpenAI's substitutes are gpt-image-2, gpt-image-1 or gpt-image-1-mini, and its DALL·E model pages now recommend GPT-Image-2.5 Sunburst.",
  ],
  "/llm-api-pricing": [
    "Claude Fable 5.2 is $8/$40. Claude Fable 5.1 is $10/$50.",
    "Claude Fable 5.2, launched November 9, 2026, is $8/$40. OpenAI GPT-6.2 Astra, launched November 17, 2026, costs the same. Claude Fable 5.1 is $10/$50.",
    "Claude Fable 5.2 ($8/$40/M) for long-horizon agentic work.",
    "25+ free models",
    "Up to 40 requests per minute; limits may vary by model, and traffic from other users may cause throttling. NVIDIA's API Trial Terms allow free use for testing and evaluation only, not production.",
    "New workspaces receive credits for testing and deployment; Baseten does not state the amount. Basic plan: $0 per month, pay as you go. Dedicated deployments bill per minute. Model APIs bill per 1M tokens: GLM-5.3 $1.40/$4.40. GLM-5.3-Flash $0.15/$0.50.",
    "Free for light use: LLM7.io — 3 turbo-tier models, limits unpublished",
    "xAI retired Grok 4.1 Fast on 2026-05-15; requests to its model names now go to grok-4.3 at $1.25/M input and $2.50/M output (under 200k prompt tokens).",
    "The price floor: For open models,",
    "($20/M on Opus 5.5, $40/M on Fable 5.2, $50/M on Fable 5.1)",
    "Fable 5.2, Fable 5.1, Opus 5.5, Sonnet 5.5 and Sonnet 5 decide their own thinking budget (adaptive thinking) rather than taking one from the request",
    "OpenAI and Anthropic set rate limits by usage tier. OpenAI has three paid tiers since 2026-10-06 and moves an organization up as its total credit purchases reach $5 (Build), $100 (Launch) and $500 (Grow). Anthropic places organizations on a tier based on usage history and account standing, and new organizations may start in an Evaluation tier with lower limits.",
    "(25+ free models, try different providers)",
    "Claude Opus 5.5 ($4/$20/M), or",
    "Claude Fable 5.2, Fable 5.1, Opus 5.5, Sonnet 5.5 or Sonnet 5 (1M context each).",
    "Anthropic Thinking: Output Tokens Add Up",
    "Rate Limits Follow Usage Tiers",
  ],
  "/free-llm-apis": [
    "OpenRouter aggregates 25+ free models through one OpenAI-compatible API.",
    "OpenRouter gives one API key for 25+ free models.",
    "Of the proprietary frontier APIs, xAI and Anthropic are pay-as-you-go (Anthropic's Claude Max, Ultra and Team plans include monthly credits for the Claude API), and OpenAI prices no GPT model free.",
    "OpenRouter — 25+ free models through one OpenAI-compatible API; free models are capped at 20 requests a minute and 50 a day, or 1,000 a day once you have bought at least $10 of credits.",
    "Want to test hosted models before paying?",
    "NVIDIA retires hosted models on dates it posts on each model's page, and NVIDIA's API Trial Terms allow testing and evaluation only, not production. Baseten — new workspaces receive credits for testing and deployment; Baseten does not state the amount.",
    "Or download Hugging Face models and run them locally; Hugging Face's hosted Inference Providers API serves 200+ models; since 2026-10-07, free accounts buy credits to call it, or upgrade to PRO ($9/month, $2.00 a month of credits).",
  ],
  "/gemini-api-pricing-2026": [
    "OpenRouter (25+ free models).",
    "OpenRouter — 25+ free models through one OpenAI-compatible API.",
    "4. For production workloads: Anthropic and OpenAI also cap monthly spend by usage tier. Anthropic pauses API usage at its tier's cap ($500 a month on Start) until the next month, and OpenAI sets each organization a monthly usage limit ($500 on Build, reached at $5 in total credit purchases).",
  ],
  "/ai-free-tiers": [
    "OpenAI removed the Assistants API on 2026-08-26.",
    "omni-moderation-latest",
    "OpenAI prices one model Free, the moderation model omni-moderation-latest; no GPT model is priced free.",
  ],
  "/ai-ml-alternatives": [
    "25+ free models, 20 RPM, 50 req/day",
    "100GB private storage; no included inference credits (buy credits or PRO, $9/month)",
    "Model hub; 200+ models via Inference Providers",
    "OpenRouter for access to 25+ free models through one API.",
    "Hugging Face — free accounts get 100GB of private storage and best-effort public storage; Inference Providers serves 200+ models, and since 2026-10-07 free accounts buy credits to call it, or upgrade to PRO ($9/month, $2.00 a month of credits). Replicate for free runs on curated models. Baseten — new workspaces receive credits for testing and deployment; Baseten does not state the amount.",
  ],
  "/groq-vs-hugging-face": [
    "Since 2026-10-07, Hugging Face's free accounts include no inference credits: free users buy credits to call its 200+ models through Inference Providers, or upgrade to PRO ($9/month, $2.00 a month of credits).",
  ],
  "/free-ai-stack": [
    "OpenRouter (25+ free models) extends the free runway.",
    "The largest open-source model hub, free with 100GB of private storage — deploy models, share datasets, and collaborate on ML projects. Its Inference Providers API serves 200+ models; since 2026-10-07, free accounts buy credits to call it, or upgrade to PRO ($9/month, $2.00 a month of credits).",
    "When you need dedicated endpoints or higher throughput: production apps can use Inference Endpoints (dedicated, from $0.033/hour).",
  ],
  "/openai-assistants-migration-2026": [
    "Web search is $10.00 per 1,000 calls, with retrieved content billed as input tokens at the model’s own rate, or $25.00 per 1,000 calls for the preview tool on non-reasoning models, whose search content tokens are free.",
    "read on 2026-09-27",
  ],
  "/free-tier-risk": [
    "The API is pay-as-you-go; Claude Max, Ultra and Team plans include monthly API credits.",
    "Its API prices one model free (omni-moderation-latest); no GPT model is priced free.",
  ],
  "/openai-assistants-alternatives": [
    "OpenRouter — unified API across 500+ models from 80+ providers.",
    "If you relied on Code Interpreter, OpenAI's Responses API, Google Gemini and Anthropic's code execution tool offer direct equivalents.",
  ],
  "/cursor-alternatives": [
    "Claude Code None (paid plans or API key) Terminal agent",
  ],
  "/feed.xml": [
    "One change in that week has a known effective date: OpenAI’s removal of the Assistants API, on 2026-08-26.",
  ],
  "/openai-assistants-migration": [
    "No GPT model is priced free",
    "Monthly credits for Max, Ultra and Team plans",
    "Current models: Claude Fable 5.2, Fable 5.1, Opus 5.5, Sonnet 5.5, Sonnet 5, Haiku 5.5 and Haiku 4.5.",
    "Claude Max, Ultra and Team plans include monthly Claude API credits ($100, $200, up to $500 pooled). They do not cover Claude Code. Anthropic's pages state no free credit amount for new API users.",
    "No GPT model priced free",
    "omni-moderation-latest is the only Free model",
    "$100 (Max), $200 (Ultra), up to $500 (Team)",
    "Anthropic Claude — Claude Fable 5.2 for demanding reasoning and long-horizon agentic work.",
  ],
};

async function locs(sitemap: string): Promise<string[]> {
  const body = await (await fetch(`${base}${sitemap}`)).text();
  return [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/^https?:\/\/[^/]+/, "") || "/");
}

async function everyPublishedRoute(): Promise<string[]> {
  const routes = new Set<string>(["/"]);
  for (const child of await locs("/sitemap.xml")) {
    for (const p of await locs(child)) routes.add(p);
  }
  return [...routes].filter((p) => !p.endsWith(".xml"));
}

type Crawl = { read: number; retired: string[]; linksToRetiredPages: string[]; vendorsNamed: Set<string> };

async function crawl(routes: string[]): Promise<Crawl> {
  const result: Crawl = { read: 0, retired: [], linksToRetiredPages: [], vendorsNamed: new Set() };
  const queue = [...routes];
  const worker = async () => {
    for (let route = queue.pop(); route !== undefined; route = queue.pop()) {
      const response = await fetch(`${base}${route}`);
      if (!response.ok) continue;
      const html = await response.text();
      result.read++;
      if (/small amount of free credits|small free credits/i.test(html)) result.retired.push(`${route}: unsupported signup-credit claim`);
      const text = readableText(html);
      for (const rule of RULES) if (rule.names && new RegExp(rule.names.source).test(text)) result.vendorsNamed.add(rule.vendor);
      result.retired.push(
        ...retiredTermsIn(route, "page", text),
        ...retiredTermsIn(route, "metadata", structuredStrings(html).join(" ")),
      );
      for (const page of RETIRED_PAGES) if (html.includes(`href="${page}"`)) result.linksToRetiredPages.push(`${route} -> ${page}`);
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  return result;
}

function shutdownCards(html: string): string[] {
  return html.split('<div class="shutdown-card"').slice(1).map((card) => readableText(`<div${card}`));
}

describe("AI API vendors' free terms on the guides", () => {
  let routes: string[] = [];
  let found: Crawl = { read: 0, retired: [], linksToRetiredPages: [], vendorsNamed: new Set() };
  const served = new Map<string, string>();

  before(async () => {
    server = await startServer();
    routes = await everyPublishedRoute();
    found = await crawl([...routes, ...UNLISTED_SURFACES]);
    for (const page of Object.keys(STATED)) served.set(page, await (await fetch(`${base}${page}`)).text());
  });
  after(() => {
    server?.kill();
  });

  it("reads every published page, and finds each vendor the check names on at least one", () => {
    assertPopulationFloor(found.read, 1000, "published pages read");
    const named = RULES.filter((rule) => rule.names).map((rule) => rule.vendor);
    assert.deepStrictEqual([...new Set(named)].filter((vendor) => !found.vendorsNamed.has(vendor)), []);
  });

  it("states none of the vendors' retired terms near the vendor's name, outside text quoting a stored record or listing", () => {
    assertPopulationFloor(STORED_WITH_A_RETIRED_TERM.length, 1, "stored texts that carry a retired term");
    assert.deepStrictEqual([...new Set(found.retired)].sort(), []);
  });

  it("renders each vendor's current terms on the page that states them", async () => {
    const retained = readableText(await retainedShutdownDetailsPage(REPO));
    const detailLines = new Set([STATED["/shutdowns"][1], STATED["/shutdowns"][2]]);
    const missing = Object.entries(STATED).flatMap(([page, lines]) => {
      const html = served.get(page)!;
      const text = `${readableText(html)} ${structuredStrings(html).join(" ")}`;
      return lines.filter((line) => !(page === "/shutdowns" && detailLines.has(line) ? retained : text).includes(line)).map((line) => `${page}: ${line}`);
    });
    assert.deepStrictEqual(missing, []);
  });

  it("does not state the retired LLM7 free-token quota on the pricing guide", () => {
    assert.doesNotMatch(readableText(served.get("/llm-api-pricing")!), /100,000 tokens\/24h/i);
  });

  it("keeps NVIDIA free endpoint examples consistent with the listing", () => {
    const index = JSON.parse(readFileSync(path.join(REPO, "data/index.json"), "utf8"));
    const listing = index.offers.find((offer: { vendor: string }) => offer.vendor === "NVIDIA NIM").description as string;
    const free = listing.match(/^Free inference endpoints on build\.nvidia\.com: models marked Free Endpoint, including (.+?), can be called at no cost\./);
    assert.ok(free);
    assert.ok(readableText(served.get("/llm-api-pricing")!).includes(free[0]));
    const text = readableText(served.get("/free-llm-apis")!);
    const examples = text.match(/NVIDIA NIM — free endpoints on build\.nvidia\.com for models marked Free Endpoint, such as (.+?), at up to 40 requests per minute;/);
    assert.ok(examples);
    assert.strictEqual(examples[1], free[1]);
  });

  it("names all three subscription plans across the credit guides", () => {
    for (const route of ["/openai-assistants-migration", "/llm-api-pricing", "/free-llm-apis", "/free-tier-risk"]) {
      const html = served.get(route)!;
      assert.doesNotMatch(html, /Max and Team plans/i, route);
      assert.doesNotMatch(readableText(html), /Max and Team plans/i, route);
    }
  });

  it("states the subscription credits once in the frontier API summary", () => {
    const summary = "Of the proprietary frontier APIs, xAI and Anthropic are pay-as-you-go (Anthropic's Claude Max, Ultra and Team plans include monthly credits for the Claude API), and OpenAI prices no GPT model free.";
    const paragraphs = [...served.get("/free-llm-apis")!.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => readableText(m[1]));
    assert.strictEqual(paragraphs.filter((p) => p.includes(summary)).length, 1);
    assert.strictEqual(readableText(served.get("/free-llm-apis")!).split(summary).length - 1, 1);
  });

  it("states the subscription credit amounts in the Anthropic migration row", () => {
    const html = served.get("/openai-assistants-migration")!;
    assert.doesNotMatch(html, /Max (?:5x|20x)/);
    assert.doesNotMatch(readableText(html), /Max (?:5x|20x)/);
    const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)]
      .map((m) => [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((c) => readableText(c[1])))
      .filter((cells) => cells[0] === "Anthropic Claude");
    assert.deepStrictEqual(rows, [["Anthropic Claude", "Monthly credits for Max, Ultra and Team plans", "$100 (Max), $200 (Ultra), up to $500 (Team)", "Tool use, 200K–1M context"]]);
  });

  it("states the subscription credits once in the Anthropic migration card", () => {
    const cards = [...served.get("/openai-assistants-migration")!.matchAll(/<div class="diff-card"[^>]*>([\s\S]*?)<\/div>/g)]
      .map((m) => readableText(m[1])).filter((c) => c.startsWith("Anthropic Claude API "));
    assert.strictEqual(cards.length, 1);
    assert.strictEqual(cards[0].split("Free option: Monthly credits for Max, Ultra and Team plans").length - 1, 1);
  });

  it("states the Claude Code exclusion and new-user credit uncertainty in both migration answers", () => {
    const html = served.get("/openai-assistants-migration")!;
    const suffix = "Claude Max, Ultra and Team plans include monthly Claude API credits ($100, $200, up to $500 pooled). They do not cover Claude Code. Anthropic's pages state no free credit amount for new API users.";
    const question = "What is the cheapest alternative to the OpenAI Assistants API?";
    const answers = [...html.matchAll(/<div class="faq-q">([\s\S]*?)<\/div>\s*<div class="faq-a">([\s\S]*?)<\/div>/g)]
      .filter((m) => readableText(m[1]) === question).map((m) => readableText(m[2]));
    const structured = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1])).filter((data) => data["@type"] === "FAQPage")
      .flatMap((data) => data.mainEntity).filter((entry) => entry.name === question)
      .map((entry) => entry.acceptedAnswer.text);
    assert.strictEqual(answers.length, 1);
    assert.strictEqual(structured.length, 1);
    for (const answer of [...answers, ...structured]) {
      assert.ok(answer.includes(suffix), answer);
      assert.strictEqual(answer.split(suffix).length - 1, 1);
    }
  });

  it("states the subscription credits once in each Anthropic risk reasoning cell", () => {
    const rows = [...served.get("/free-tier-risk")!.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)]
      .map((m) => [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((c) => readableText(c[1])))
      .filter((cells) => cells[0] === "Anthropic");
    assert.strictEqual(rows.length, 2);
    for (const cells of rows) assert.strictEqual(cells[3], "The API is pay-as-you-go; Claude Max, Ultra and Team plans include monthly API credits.");
  });

  it("lists OpenAI's model shutdowns of October 23, 2026 on /shutdowns", () => {
    const card = shutdownCards(served.get("/shutdowns")!).find((text) => text.startsWith("OpenAI legacy model snapshots "));
    assert.ok(card, "/shutdowns has no card for OpenAI's legacy model snapshots");
    for (const expected of ["October 23, 2026", "gpt-3.5-turbo", "gpt-image-1", "gpt-5.6-terra for gpt-3.5-turbo and o4-mini", "gpt-image-2.5-sunburst or gpt-image-2.5-flare for gpt-image-1"]) {
      assert.ok(card.includes(expected), `the card does not say "${expected}": ${card}`);
    }
  });

  it("dates the Realtime API beta's removal May 12, 2026, and links it to no retired guide", () => {
    const html = served.get("/shutdowns")!;
    const card = shutdownCards(html).find((text) => text.startsWith("OpenAI Realtime API Beta "));
    assert.ok(card?.includes("May 12, 2026"), `the Realtime API Beta card is not dated May 12, 2026: ${card}`);
    for (const page of RETIRED_PAGES) assert.ok(!html.includes(`href="${page}"`), `/shutdowns links ${page}`);
  });

  it("redirects the two expired OpenAI guides to /shutdowns, lists neither in a sitemap, and no page links them", async () => {
    for (const page of RETIRED_PAGES) {
      assert.ok(!routes.includes(page), `${page} is in a sitemap`);
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(`${base}${page}`, { method, redirect: "manual" });
        assert.strictEqual(response.status, 301, `${method} ${page}`);
        assert.strictEqual(response.headers.get("location"), "/shutdowns", `${method} ${page}`);
      }
    }
    assert.deepStrictEqual(found.linksToRetiredPages, []);
  });
});
