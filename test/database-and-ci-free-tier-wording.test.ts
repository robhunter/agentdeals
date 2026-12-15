import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { FIGURE_SOURCE_CLASS } = await import("../dist/source-citation.js");
const { SOURCE_MARKER_IN_A_CELL } = await import("../dist/page-reviews.js");

const PLANETSCALE_ESTIMATE = `"slug":"planetscale","name":"PlanetScale","free":"No free tier","starter":5,"growth":30,"scale":83,"notes":"No free plan. Pricing by cluster size. Storage included only on Metal. Backup and egress billed separately."`;
const PLANETSCALE_ESTIMATE_AT_39 = /"slug":"planetscale"[^}]*"starter":39|Free Hobby plan removed April 2024; every plan is paid/;

const WITHDRAWN: Record<string, Record<string, RegExp>> = {
  "/database-pricing": {
    "Redis Cloud advanced capabilities as paid-only": /Supports Redis modules \(Search, JSON, TimeSeries, Graph, Bloom\) on paid tiers\.|Modules like RedisSearch and RedisJSON only on paid plans\./i,
    "Weaviate's free cluster as a trial sandbox": /only has a trial sandbox|Sandbox \(limited\)|Free sandbox cluster|Sandbox is trial-only/,
    "Weaviate's paid plans from $25": /\$25\/mo \(Serverless\)/,
    "PlanetScale's cheapest plan as Scaler at $39": /minimum plan is now Scaler|\$39\/mo \(Scaler\)|The \$39\/mo Scaler plan/,
    "free PlanetScale databases deleted after a grace period": /All free databases were deleted/,
  },
  "/vector-database-pricing": {
    "Qdrant's free disk as 1 GB": /~1M \(1 GB\)|Free forever cluster: 1 GB storage/,
    "Qdrant Cloud's paid starting price as $10": /~\$10\/mo|\$10–50|Qdrant Cloud \(\$10\/month\)/,
    "Zilliz Standard's paid floor as $65": /\$65(?:\/mo|\+|–200)/,
    "Pinecone Standard's minimum as $70": /\$70\+ \(Standard\)/,
    "MongoDB's first paid plan as M10 at $57": /\$57\/mo \(M10 Dedicated\)/,
    "Weaviate Cloud as a 14-day sandbox": /Sandbox only|Sandbox \(14-day\)|14-day free sandbox with full features/,
    "Weaviate Cloud's paid plans from $25": /\$25\/mo \(Shared\)|Shared cloud from \$25/,
    "Zilliz Cloud's free tier as about 5M vectors": /~5M/,
    "Turbopuffer with no minimum": /[Nn]o minimum commitment|S3-backed, pay-per-use, no minimum/,
    "Turbopuffer priced from $0.30 a month": /\$0\.30\/M vectors\/mo stored|\$0\.30–5|Turbopuffer's pay-per-use model/,
    "Pinecone vector estimate and obsolete Chroma or Cohere terms": /~1M \(2 GB\)|2 GB \(~1M vectors\)|2 GB, ~1M vectors|embed-v3|Cloud Starter: \$0\/mo \+ usage|Cloud Team \$250\/mo|Chroma Cloud's Starter plan/,
    "Chroma Cloud's pricing as TBA or in early access": /pricing TBA|cloud TBA|Chroma Cloud in early access/,
    "Qdrant's free cluster with backups included": /backups included/,
    "Turbopuffer billed per million vectors stored or queried": /per million vectors (?:stored|queried)/,
    "Turbopuffer's entry cost as extremely low": /extremely low entry cost/,
  },
  "/ci-cd-pricing": {
    "Semaphore Cloud with no free tier": /No free cloud-hosted tier|Community plan is self-hosted only/,
    "Semaphore priced per user": /\$25\/user/,
  },
  "/database-free-tier-comparison-2026": {
    "free PlanetScale databases shut down or deleted after a grace period": /shut down all free Hobby plan databases|databases were deleted|30-day grace period/,
  },
  "/cicd-free-tier-comparison-2026": {
    "Semaphore CI's free tier as the self-hosted Community plan alone": /Community plan \(self-hosted, unlimited\)/,
  },
  "/estimate": { "PlanetScale estimated at $39 a month": PLANETSCALE_ESTIMATE_AT_39 },
  "/budget-builder": { "PlanetScale estimated at $39 a month": PLANETSCALE_ESTIMATE_AT_39 },
};

const STATED: Record<string, string[]> = {
  "/database-pricing": [
    "PlanetScale retired its free Hobby plan on 2024-04-08. Hobby databases that were not upgraded were put to sleep with their data kept. The cheapest plan is now $5 a month.",
    'Weaviate Cloud offers a "Free Forever" cluster with 100,000 objects, 1 GB memory, and 10 GB disk.',
    "Free Forever cluster with 100,000 objects, 1 GB memory, and 10 GB disk. No credit card required.",
  ],
  "/vector-database-pricing": [
    "Free forever cluster: 0.5 vCPU, 1 GB RAM and 4 GB disk on AWS/GCP/Azure.",
    'Weaviate Cloud offers a "Free Forever" cluster with 100,000 objects, 1 GB memory, and 10 GB disk. Weaviate is also open source and free to self-host.',
    "Pinecone offers 2 GB (about 650K 768-dimension vectors) free and Zilliz Cloud (5 GB, about 1M 768-dimension vectors).",
    "Pinecone (2 GB, about 650K 768-dimension vectors) or Zilliz Cloud (5 GB, about 1M 768-dimension vectors).",
    "No free tier. S3-native architecture — vectors stored on S3 with warm cache layer. Every plan has a monthly minimum: $16 on Launch and $256 on Scale (turbopuffer.com/pricing, read 2026-10-07).",
    "Turbopuffer bills usage with a $16 monthly minimum on its Launch plan.",
    "Cohere Embed 5 Fast: $0.08/M tokens; Embed 5 Pro: $0.12/M tokens.",
    "OpenAI text-embedding-3-small: $0.02/M tokens",
    "(S3-backed, pay-per-use, $16 monthly minimum on Launch)",
  ],
  "/ci-cd-pricing": [
    "Semaphore Cloud gives every account a $15 credit each month, about 2,000 Ubuntu x64 2-vCPU minutes, and 20 concurrent jobs by default. Self-hosted Community Edition is free.",
  ],
  "/database-free-tier-comparison-2026": [
    'PlanetScale retired its Hobby plan on April 8, 2024. Its FAQ: "Databases which are not upgraded by April 8th will be put into sleep mode. If you need to retrieve your data after April 8th, you will be able to temporarily wake your database for 24 hours."',
  ],
};

const ROWS: Record<string, string[][]> = {
  "/database-pricing": [
    ["Weaviate", "Vector", "10 GB disk, 1 GB memory", "Unlimited", "$45/mo (Flex)"],
    ["Weaviate", "Always free (Free Forever)", "10 GB disk", "At 100,000 objects or 1 collection"],
    ["Weaviate", "$0 (Free Forever)", "$45+ (Flex)", 'Weaviate Cloud has a "Free Forever" plan. Flex plans start at $45 a month, pay as you go.'],
    ["PlanetScale", "Postgres and MySQL (Vitess)", "REMOVED", "N/A", "$5/mo (Postgres single node)"],
    ["PlanetScale", "$5", "$30+", "PlanetScale has no free plan. The cheapest plan is PlanetScale Postgres, single node, from $5 a month."],
  ],
  "/vector-database-pricing": [
    ["Weaviate Cloud", "Managed (Multi-model)", "100,000 objects", "10 GB disk, 1 GB memory", "Up to 65,535", "$45/mo (Flex)"],
    ["Weaviate Cloud", "$0 (Free Forever)", "$45+ (Flex)"],
    ["Zilliz Cloud", "Managed Milvus", "~1M at 768 dimensions (5 GB)", "5 GB"],
    ["Chroma", "Embedded / Cloud", "Cloud: read-only from Dec 7, 2026; closes Dec 22"],
    ["Chroma", "$0 (self-hosted)", "$0 self-hosted; Cloud closes Dec 22, 2026"],
    ["Turbopuffer", "Serverless (S3-backed)", "$16/mo minimum (Launch)", "Usage-based, with a monthly minimum"],
    ["Turbopuffer", "$16 (Launch minimum)", "$16–50", "Usage-based, with a monthly minimum"],
  ],
  "/ci-cd-pricing": [
    ["Semaphore CI", "$15 credit (≈2,000 Ubuntu x64 2-vCPU min)", "20 jobs", "Community Edition free; agents $0.0025/min", "$0.003/min (Ubuntu ARM, 2 vCPU)", "Per-minute usage"],
    ["Semaphore CI", "Monthly credit", "≈2,000 (Ubuntu x64, 2 vCPU)", "When the $15 monthly credit is used"],
    ["Semaphore CI", "$0 within the $15 credit", "Usage-based", "Semaphore Cloud provides a $15 monthly credit. Compute is billed per minute after the credit is used."],
  ],
  "/cicd-free-tier-comparison-2026": [
    ["Semaphore CI", "Cloud: $15 monthly credit. Self-hosted Community Edition: free", "Unlimited (Community Edition); $0.0025/min on Cloud"],
  ],
};

const CARD_LABELS: Record<string, [string, string][]> = {
  "/database-pricing": [["weaviate", "Vector · Always free"]],
  "/ci-cd-pricing": [["semaphore-ci", "Monthly credit"]],
};

const COST_TABLES_WITH_STATED_KEY_COST_FACTORS: Record<string, string[]> = {
  "/ci-cd-pricing": ["Semaphore CI", "Azure DevOps", "Woodpecker CI"],
};

const PAGES = [...new Set([...Object.keys(WITHDRAWN), ...Object.keys(STATED), ...Object.keys(ROWS)])].sort();

let server: ChildProcess;
const html = new Map<string, string>();

function decode(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&mdash;/g, "—")
    .replace(/&times;/g, "×")
    .replace(/&nearr;/g, "")
    .replace(/&nbsp;/g, " ");
}

function textOf(markup: string): string {
  return decode(
    markup
      .replace(/<script[\s\S]*?<\/script>/g, " ")
      .replace(/<style[\s\S]*?<\/style>/g, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").replace(/ ([,.:;])/g, "$1").trim();
}

const CITATION_ANCHOR = new RegExp(`<a [^>]*class="${FIGURE_SOURCE_CLASS}"[^>]*>[\\s\\S]*?<\\/a>`, "g");

function namedFor(firstCell: string, name: string): boolean {
  return firstCell === name || firstCell.startsWith(`${name} `);
}

function rowsOf(markup: string): string[][] {
  return [...markup.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) =>
      textOf(cell.replace(CITATION_ANCHOR, "").replace(new RegExp(SOURCE_MARKER_IN_A_CELL.source, "g"), ""))))
    .filter((cells) => cells.length >= 2);
}

function costTableRows(page: string): string[][] {
  const markup = html.get(page)!;
  const section = markup.slice(markup.indexOf('id="cost-analysis"'));
  return rowsOf(section.slice(0, section.indexOf("</table>")));
}

describe("database, vector and CI/CD pricing pages state each vendor's plan as the vendor's own page does", () => {
  before(async () => {
    server = spawn("node", [path.join(REPO, "dist", "serve.js")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC" },
    });
    const base = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Server startup timeout")), 30000);
      server.stderr!.on("data", (data: Buffer) => {
        const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(`http://localhost:${match[1]}`);
        }
      });
      server.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
    for (const page of PAGES) {
      const response = await fetch(`${base}${page}`);
      assert.strictEqual(response.status, 200, page);
      html.set(page, await response.text());
    }
  });
  after(() => {
    server?.kill();
  });

  it("serves none of the withdrawn plans on the pages that carried them", () => {
    const found = Object.entries(WITHDRAWN).flatMap(([page, claims]) =>
      Object.entries(claims)
        .filter(([, pattern]) => pattern.test(html.get(page)!))
        .map(([claim, pattern]) => `${page}: ${claim} ("${html.get(page)!.match(pattern)![0].slice(0, 80)}")`));
    assert.deepStrictEqual(found, []);
  });

  it("states each vendor's plan in the sentences and labels given for it", () => {
    const missing = Object.entries(STATED).flatMap(([page, lines]) => {
      const text = textOf(html.get(page)!);
      return lines.filter((line) => !text.includes(line)).map((line) => `${page}: ${line}`);
    });
    assert.deepStrictEqual(missing, []);
  });

  it("puts each vendor's figures in its table rows", () => {
    const missing = Object.entries(ROWS).flatMap(([page, expected]) => {
      const rows = rowsOf(html.get(page)!);
      return expected
        .filter(([name, ...cells]) => !rows.some((row) => namedFor(row[0], name) && cells.every((cell) => row.includes(cell))))
        .map((cells) => `${page}: ${cells.join(" | ")}`);
    });
    assert.deepStrictEqual(missing, []);
  });

  it("puts vector resources and paid prices in their named columns", () => {
    const markup = html.get("/vector-database-pricing")!;
    const cases = [
      ["pricing-table", "Pinecone", "Free Vectors", "~650K at 768 dimensions (2 GB)"],
      ["pricing-table", "Weaviate Cloud", "Dimensions", "Up to 65,535"],
      ["pricing-table", "Turbopuffer", "Dimensions", "Up to 10,752"],
      ["pricing-table", "Qdrant Cloud", "Free Vectors", "~1M at 768 dimensions"],
      ["pricing-table", "Qdrant Cloud", "Dimensions", "Up to 65,535"],
      ["pricing-table", "MongoDB Atlas Vector Search", "Dimensions", "Up to 8,192"],
      ["pricing-table", "Qdrant Cloud", "Free Storage", "0.5 vCPU, 1 GB RAM, 4 GB disk"],
      ["pricing-table", "Qdrant Cloud", "Paid From", "Usage-based (CPU, memory, disk); no published starting price"],
      ["pricing-table", "Zilliz Cloud", "Paid From", "$0/mo + usage (Standard, Serverless)"],
      ["pricing-table", "MongoDB Atlas Vector Search", "Paid From", "Flex: $8–30/mo (prototyping); Dedicated from $56.94/mo (M10)"],
      ["cost-analysis", "Pinecone", "Team / Production /mo", "$50+ (Standard, $50/month minimum)"],
      ["cost-analysis", "Qdrant Cloud", "Team / Production /mo", "Usage-based"],
      ["cost-analysis", "Zilliz Cloud", "Team / Production /mo", "Usage-based (Serverless)"],
      ["self-hosted", "Zilliz Cloud (managed)", "Cost (10M vectors)", "Usage-based (Serverless)"],
    ];
    for (const [section, vendor, column, expected] of cases) {
      const at = markup.indexOf(`id="${section}"`);
      assert.ok(at >= 0, section);
      const table = markup.slice(at).match(/<table\b[^>]*>([\s\S]*?)<\/table>/);
      assert.ok(table, section);
      const headers = [...table[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(([, cell]) => textOf(cell));
      const columnIndex = headers.indexOf(column);
      assert.ok(columnIndex >= 0, `${section}: ${column}`);
      const rows = rowsOf(table[1]).filter(([name]) => name === vendor);
      assert.strictEqual(rows.length, 1, `${section}: ${vendor}`);
      assert.strictEqual(rows[0][columnIndex], expected, `${section}: ${vendor}: ${column}`);
    }
  });

  it("retains vector self-hosting estimates and the adjacent managed grants", () => {
    const markup = html.get("/vector-database-pricing")!;
    const rows = rowsOf(markup);
    for (const expected of [
      ["Qdrant self-hosted", "$5–10/mo (VPS)", "$20–50/mo"],
      ["Pinecone (managed)", "$0 (free tier)", "$70–200/mo"],
      ["Qdrant Cloud (managed)", "$0 (free tier)", "$30–100/mo"],
      ["Pinecone", "Managed (Serverless)", "~650K at 768 dimensions (2 GB)", "2 GB"],
      ["Weaviate Cloud", "Managed (Multi-model)", "100,000 objects", "10 GB disk, 1 GB memory"],
    ]) {
      assert.ok(rows.some((row) => expected.every((value, index) => row[index] === value)), expected.join(" | "));
    }
    assert.ok(textOf(markup).includes("Self-hosting Qdrant or Chroma on a $10/mo VPS can handle 1–5M vectors comfortably."));
    const question = "What is the cheapest vector database for production RAG?";
    const faq = [...markup.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .flatMap(([, json]) => {
        const parsed = JSON.parse(json);
        return Array.isArray(parsed) ? parsed : [parsed];
      }).find((entry) => entry["@type"] === "FAQPage");
    const answer = faq?.mainEntity.find((entry: any) => entry.name === question)?.acceptedAnswer.text;
    assert.ok(answer, question);
    for (const text of [textOf(markup), answer]) {
      assert.ok(text.includes("Self-hosted Qdrant on a $5-10/month VPS is the cheapest for small-to-medium scale; self-hosted Milvus costs about $15-30 a month because it also runs etcd, MinIO and Pulsar."));
      assert.ok(text.includes("Upstash Vector (10K queries/day free) is also cost-effective."));
      assert.doesNotMatch(text, /Qdrant Cloud \(\$10\/month\)/);
    }
  });

  it("labels each vendor's card with its kind of free tier", () => {
    const wrong = Object.entries(CARD_LABELS).flatMap(([page, cards]) => cards.flatMap(([slug, label]) => {
      const found = html.get(page)!.match(new RegExp(`<div class="diff-card"[^>]*><h3><a href="/vendor/${slug}"[^>]*>[^<]*</a> <span[^>]*>([^<]*)</span>`))?.[1];
      return found === label ? [] : [`${page} ${slug}: ${found}`];
    }));
    assert.deepStrictEqual(wrong, []);
  });

  it("gives the estimators PlanetScale's cheapest plans and the note on what they price", () => {
    assert.deepStrictEqual(["/estimate", "/budget-builder"].filter((page) => !html.get(page)!.includes(PLANETSCALE_ESTIMATE)), []);
  });

  it("prints every database key cost factor in full", () => {
    const rows = costTableRows("/database-pricing");
    assert.ok(rows.length > 20);
    assert.deepStrictEqual(rows.filter((row) => row[3].endsWith("...")).map((row) => row[0]), []);
    const kv = rows.filter(([name]) => name === "Cloudflare KV");
    assert.strictEqual(kv.length, 1);
    assert.strictEqual(kv[0][3], "Eventually consistent — writes take up to 60 seconds to propagate globally. 1,000 writes/day is very limited for write-heavy use cases. Values limited to 25 MiB. Requires Cloudflare Workers runtime.");
  });

  it("states the corrected database free terms on each vendor card", () => {
    const markup = html.get("/database-pricing")!;
    const expected: Record<string, string[]> = {
      "redis-cloud": ["Search and query, JSON, time series and probabilistic data types are available on the Free plan too.", "30 MB dataset size, 30 connections on free tier."],
      convex: ["0.5 GB database storage, 1 GB file storage and 1M function calls a month, for 1–6 developers"],
      upstash: ["Redis: 250 MB", "Kafka is no longer offered: it is not on upstash.com/pricing (read 2026-10-31)."],
      "prisma-accelerate": ["60,000 cache operations a month"],
      "influxdb-cloud": ["Cloud Serverless runs on the InfluxDB 3 storage engine."],
      "couchbase-capella": ["One free operational cluster per organization: one node with 8 GB, with SQL, key-value, vector and full-text search, and App Services. No credit card."],
    };
    for (const [slug, lines] of Object.entries(expected)) {
      const cards = [...markup.matchAll(/<div class="diff-card"[^>]*>([\s\S]*?)<\/div>/g)].filter(([, card]) => card.includes(`href="/vendor/${slug}"`));
      assert.strictEqual(cards.length, 1, slug);
      const card = textOf(cards[0][1]);
      for (const line of lines) assert.ok(card.includes(line), `${slug}: ${line}`);
    }
  });

  it("puts the corrected database allowances and instance price in their columns", () => {
    const markup = html.get("/database-pricing")!;
    for (const [section, vendor, column, expected] of [
      ["pricing-table", "Convex", "Free Storage", "0.5 GB database, 1 GB files"],
      ["free-tiers", "Convex", "Free Storage", "0.5 GB database, 1 GB files"],
      ["pricing-table", "Upstash", "Type", "Redis + QStash"],
      ["pricing-table", "Upstash", "Free Storage", "250 MB (Redis)"],
      ["free-tiers", "Upstash", "Free Storage", "250 MB (Redis)"],
      ["pricing-table", "Prisma Accelerate", "Free Connections", "60,000 operations/month"],
      ["pricing-table", "Couchbase Capella", "Free Storage", "8 GB (1 node)"],
      ["free-tiers", "Couchbase Capella", "Free Storage", "8 GB (1 node)"],
      ["cost-analysis", "SurrealDB Cloud", "Team /mo", "From $0.021/hr per extra instance"],
    ]) {
      const at = markup.indexOf(`id="${section}"`);
      assert.ok(at >= 0, section);
      const table = markup.slice(at).match(/<table\b[^>]*>([\s\S]*?)<\/table>/);
      assert.ok(table, section);
      const headers = [...table[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(([, cell]) => textOf(cell));
      const index = headers.indexOf(column);
      assert.ok(index >= 0, `${section}: ${column}: ${headers}`);
      const rows = rowsOf(table[1]).filter(([name]) => name === vendor);
      assert.strictEqual(rows.length, 1, `${section}: ${vendor}`);
      assert.strictEqual(rows[0][index], expected, `${section}: ${vendor}: ${column}`);
    }
  });

  it("prints the corrected complete cost notes without the withdrawn sentences", () => {
    const rows = costTableRows("/database-pricing");
    const stated: Record<string, string> = {
      Neon: "On Free, running out of CU-hours or the 5 GB egress allowance suspends compute until the next billing period, and exceeding 1 GB of storage blocks writes. Paid plans bill compute and storage by use, with no flat monthly price.",
      Convex: "Proprietary query language (not SQL). Vendor lock-in — no standard protocol for data export. Limited community compared to PostgreSQL ecosystem.",
      Upstash: "500K commands/month is tight for production use. Per-command pricing can spike with chatty applications. REST-based means higher latency than native Redis protocol.",
      "Prisma Accelerate": "60,000 cache operations a month on every plan, with no overage rate on Free; the cache retires on 2026-12-01. Requires Prisma ORM — doesn't work with other query builders. Cache invalidation complexity.",
      "Couchbase Capella": "The free cluster is one 8 GB node. Basic clusters start at 1 node. Multi-model is powerful but adds complexity. Smaller community than MongoDB.",
      "Redis Cloud": "30 MB is extremely small — barely enough for caching. Redis moved to SSPL/RSALv2 in March 2024; Redis 8 and later can also be used under AGPLv3, an open source license. Consider Upstash or Valkey/KeyDB as alternatives.",
      "Amazon DynamoDB": "Capacity unit pricing is confusing — WCUs and RCUs differ based on item size and consistency. On-demand pricing is simpler but costs more than provisioned capacity at steady load; AWS halved on-demand prices on 2024-11-01. Global tables double the WCU cost. DynamoDB Streams charges separately.",
    };
    for (const [vendor, expected] of Object.entries(stated)) {
      const found = rows.filter(([name]) => name === vendor);
      assert.strictEqual(found.length, 1, vendor);
      assert.strictEqual(found[0][3], expected, vendor);
    }
    const text = textOf(html.get("/database-pricing")!);
    assert.ok(text.includes("choose a service without pausing (DynamoDB or Nile)."));
    for (const old of ["512 MB database + file storage, 2 free projects", "Redis + Kafka + QStash", "Redis: 256 MB", "Kafka: removed from free tier.", "1,000 cached queries/day", "InfluxDB 3.0 (new engine) in preview.", "Free tier cluster with shared resources.", "(CockroachDB, DynamoDB)"]) assert.ok(!text.includes(old), old);
  });

  it("still cuts every other row's key cost factor at 80 characters", () => {
    const uncut = Object.entries(COST_TABLES_WITH_STATED_KEY_COST_FACTORS).flatMap(([page, stated]) => {
      const others = costTableRows(page).filter(([name]) => !stated.some((vendor) => namedFor(name, vendor)));
      assert.ok(others.length > 10, `${page}: only ${others.length} other cost rows`);
      return others.filter((row) => row[3].length > 83).map((row) => `${page}: ${row[0]}`);
    });
    assert.deepStrictEqual(uncut, []);
  });
});
