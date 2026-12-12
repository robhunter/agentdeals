import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pricingGuideDescription, pricingGuideTitle } from "../dist/pricing-guide-title.js";

const guides = [
  ["accounting-software-pricing-2026", "Accounting Software 2026: Free Plans and Price Increases", "Accounting Software YEAR: Free Plans and Recent Price Increases"],
  ["business-bank-account-fees-2026", "Business Bank Accounts 2026: Free Plans, Fees and Changes", "Business Bank Accounts YEAR: Free Plans, Fees and Recent Changes"],
  ["company-formation-pricing-2026", "Forming a US Company in 2026: Costs and Changes", "Forming a US Company in YEAR: Costs and Recent Changes"],
];

const alternatives = [
  "localstack-alternatives", "postman-alternatives", "freshping-alternatives",
  "firebase-alternatives", "github-actions-alternatives", "cursor-alternatives",
  "datadog-alternatives", "vercel-alternatives", "auth0-alternatives",
  "mongodb-alternatives", "redis-alternatives", "email-service-alternatives",
  "ai-free-tiers", "database-alternatives", "hosting-alternatives",
  "monitoring-alternatives", "ci-cd-alternatives", "security-alternatives",
  "storage-alternatives", "testing-alternatives", "analytics-alternatives",
  "ai-ml-alternatives", "design-alternatives", "email-alternatives",
  "project-management-alternatives", "ide-code-editors-alternatives",
  "free-llm-apis", "api-development-alternatives", "team-collaboration-alternatives",
  "free-startup-stack", "free-ai-stack", "free-devops-stack", "free-frontend-stack",
  "free-nextjs-stack", "free-django-stack", "free-fastapi-stack", "free-go-stack", "free-saas-stack",
];

const comparisonQuestions = [
  ["cloud-free-tier-comparison-2026", "cloud IaaS"],
  ["database-free-tier-comparison-2026", "database"],
  ["cicd-free-tier-comparison-2026", "CI/CD"],
  ["auth-comparison-2026", "auth"],
  ["email-comparison-2026", "email"],
  ["monitoring-comparison-2026", "monitoring"],
  ["storage-comparison-2026", "storage"],
  ["testing-free-tier-comparison-2026", "testing"],
  ["analytics-free-tier-comparison-2026", "analytics"],
  ["api-development-free-tier-comparison-2026", "API development"],
  ["security-free-tier-comparison-2026", "security"],
  ["hosting-free-tier-comparison-2026", "cloud hosting"],
];

const otherQuestions = [
  ["free-django-stack", "Can I host Django for free in YEAR?", false],
  ["free-fastapi-stack", "Can I host FastAPI for free in YEAR?", false],
  ["free-go-stack", "Can I host Go for free in YEAR?", false],
  ["free-saas-stack", "What's the cheapest way to launch a SaaS in YEAR?", false],
  ["free-tier-risk", "Which free tiers are safest to build on in YEAR?", true],
  ["ai-coding-tools-pricing", "Which AI coding tools are free in YEAR?", true],
  ["database-pricing", "Which database has the best free tier in YEAR?", true],
  ["hosting-pricing", "What is the best free cloud hosting platform in YEAR?", true],
  ["llm-api-pricing", "Which LLM API has the best free tier in YEAR?", true],
] as const;

describe("pricing guide titles", () => {
  it("preserves the App Runner closure date in guide descriptions", () => {
    const description = "AWS App Runner closed to new customers on April 30, 2026.";
    for (const instant of ["2026-12-10T00:00:00Z", "2027-01-01T00:00:00Z", "2027-12-15T00:00:00Z"]) {
      assert.equal(pricingGuideDescription("aws-app-runner-migration", description, new Date(instant)), description);
    }
  });
  it("rolls over on December 10 and adopts recent-change wording in 2027", () => {
    for (const [slug, original, future] of guides) {
      assert.equal(pricingGuideTitle(slug, original, new Date("2026-12-09T23:59:59Z")), original);
      assert.equal(pricingGuideTitle(slug, original, new Date("2026-12-10T00:00:00Z")), original.replace("2026", "2026–2027"));
      assert.equal(pricingGuideTitle(slug, original, new Date("2027-01-01T00:00:00Z")), future.replace("YEAR", "2027"));
      assert.equal(pricingGuideTitle(slug, original, new Date("2027-12-15T00:00:00Z")), future.replace("YEAR", "2027–2028"));
    }
  });
});

it("renders the same title in the page and guide list across the boundary", async () => {
  const { spawn } = await import("node:child_process");
  for (const [instant, label, recent] of [
    ["2026-12-09T12:00:00Z", "2026", false],
    ["2026-12-10T12:00:00Z", "2026–2027", false],
    ["2027-01-01T12:00:00Z", "2027", true],
    ["2027-12-15T12:00:00Z", "2027–2028", true],
  ] as const) {
    const server = spawn("node", ["--import", "./scripts/shifted-clock.mjs", "dist/serve.js"], {
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", AGENTDEALS_CLOCK_SHIFT_MS: String(Date.parse(instant) - Date.now()) },
      stdio: ["ignore", "ignore", "pipe"],
    });
    try {
      const base = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Server startup timeout")), 20000);
        server.stderr!.on("data", (data: Buffer) => {
          const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
          if (match) { clearTimeout(timer); resolve(`http://localhost:${match[1]}`); }
        });
        server.on("error", reject);
        server.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
      });
      const llms = await (await fetch(`${base}/llms.txt`)).text();
      const digitalOcean = await (await fetch(`${base}/digitalocean-free-tier-2026`)).text();
      assert.ok(digitalOcean.includes(`<h2 id="pricing">${label} Pricing Highlights</h2>`), `${instant}: DigitalOcean pricing heading`);
      for (const [slug, original, future] of guides) {
        const expected = recent ? future.replace("YEAR", label) : original.replace("2026", label);
        const page = await (await fetch(`${base}/${slug}`)).text();
        assert.ok(page.includes(`<h1>${expected}</h1>`), `${instant}: ${slug} heading`);
        assert.ok(page.includes(`<title>${expected} — AgentDeals</title>`), `${instant}: ${slug} title`);
        assert.ok(page.includes(`"headline":"${expected}"`), `${instant}: ${slug} structured data`);
        assert.ok(llms.includes(`[${expected}](`), `${instant}: ${slug} guide list`);
      }
    } finally {
      server.kill();
    }
  }
});

it("updates guide metadata when a running server crosses the year boundaries", async () => {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "guide-clock-"));
  const clock = join(dir, "clock");
  const setClock = (instant: string) => writeFileSync(clock, String(Date.parse(instant)));
  setClock("2026-12-09T23:59:59Z");
  const server = spawn("node", ["--import", "./test/fixtures/file-clock.mjs", "dist/serve.js"], {
    env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", TEST_CLOCK_FILE: clock },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server startup timeout")), 20000);
      server.stderr!.on("data", (data: Buffer) => {
        const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
        if (match) { clearTimeout(timer); resolve(`http://localhost:${match[1]}`); }
      });
      server.on("error", reject);
      server.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
    });
    for (const [instant, label, recent] of [
      ["2026-12-09T23:59:59Z", "2026", false],
      ["2026-12-10T00:00:00Z", "2026–2027", false],
      ["2027-01-01T00:00:00Z", "2027", true],
      ["2027-12-15T00:00:00Z", "2027–2028", true],
    ] as const) {
      setClock(instant);
      const list = await (await fetch(`${base}/guides`)).text();
      const digitalOcean = await (await fetch(`${base}/digitalocean-free-tier-2026`)).text();
      assert.ok(digitalOcean.includes(`<a href="#pricing">${label} Pricing Highlights</a>`));
      assert.ok(digitalOcean.includes(`<h2 id="pricing">${label} Pricing Highlights</h2>`));
      for (const [source, destination] of [
        ["hosting-alternatives", "hosting-free-tier-comparison-2026"],
        ["database-alternatives", "database-free-tier-comparison-2026"],
      ]) {
        const sourcePage = await (await fetch(`${base}/${source}`)).text();
        const destinationPage = await (await fetch(`${base}/${destination}`)).text();
        const title = destinationPage.match(/<title>(.*?) — AgentDeals<\/title>/)?.[1];
        assert.ok(title?.includes(label), `${instant}: ${destination} title`);
        assert.ok(sourcePage.includes(`<a href="/${destination}">${title}</a>`), `${instant}: ${source} link`);
      }
      for (const [source, targets] of [
        ["database-free-tier-comparison-2026", ["database-alternatives", "neon-vs-supabase", "supabase-vs-firebase"]],
        ["cicd-free-tier-comparison-2026", ["ci-cd-alternatives", "free-devops-stack", "free-tier-risk"]],
        ["serverless-free-tier-comparison-2026", ["hosting-alternatives", "free-devops-stack", "free-tier-risk"]],
        ["auth-comparison-2026", ["supabase-vs-firebase", "security-alternatives", "free-startup-stack", "free-tier-risk"]],
      ] as const) {
        const sourcePage = await (await fetch(`${base}/${source}`)).text();
        const section = sourcePage.match(/<strong>Related guides:<\/strong>(.*?)<br>/)?.[1];
        assert.ok(section, `${instant}: ${source} related guides`);
        for (const target of targets) {
          const targetPage = await (await fetch(`${base}/${target}`)).text();
          const title = targetPage.match(/<title>(.*?) — AgentDeals<\/title>/)?.[1];
          assert.ok(title, `${instant}: ${target} title`);
          assert.ok(section.includes(`<a href="/${target}">${title}</a>`), `${instant}: ${source} link to ${target}`);
        }
      }
      for (const [slug, name, suffix] of [
        ["aws-free-tier-2026", "AWS", "Free Plan Credits, Always-Free Services, Limits, and Hidden Costs"],
        ["azure-free-tier-2026", "Azure", "Always-Free and 12-Month Services, Limits, and Billing Rules"],
      ]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const heading = `${name} Free Tier ${label}`;
        const title = `${heading} — ${suffix}`;
        assert.ok(page.includes(`<h1>${heading}</h1>`), `${instant}: ${slug} heading`);
        assert.ok(page.includes(`<title>${title} — AgentDeals</title>`), `${instant}: ${slug} title`);
        assert.ok(page.includes(`property="og:title" content="${title}"`), `${instant}: ${slug} social title`);
        assert.ok(page.includes(`"@type":"Article","headline":"${title}"`), `${instant}: ${slug} headline`);
      }
      const aws = await (await fetch(`${base}/aws-free-tier-2026`)).text();
      assert.ok(aws.includes(`<div class="link-title">Azure Free Tier ${label} — Always-Free and 12-Month Services, Limits, and Billing Rules</div>`), `${instant}: AWS link to Azure`);
      const cloudComparison = await (await fetch(`${base}/cloud-free-tier-comparison-2026`)).text();
      const deepDives = cloudComparison.match(/<strong>Deep-dive guides:<\/strong>(.*?)<br>/)?.[1];
      assert.ok(deepDives, `${instant}: cloud deep-dive guides`);
      for (const target of ["aws-free-tier-2026", "gcp-free-tier-2026", "azure-free-tier-2026", "digitalocean-free-tier-2026", "database-free-tier-comparison-2026"]) {
        const targetPage = await (await fetch(`${base}/${target}`)).text();
        const title = targetPage.match(/<title>(.*?) — AgentDeals<\/title>/)?.[1];
        assert.ok(title, `${instant}: ${target} title`);
        assert.ok(deepDives.includes(`<a href="/${target}">${title}</a>`), `${instant}: cloud link to ${target}`);
      }
      const cloudTitle = cloudComparison.match(/<title>(.*?) — AgentDeals<\/title>/)?.[1];
      assert.ok(cloudTitle?.includes(label), `${instant}: cloud comparison title`);
      for (const source of ["aws-free-tier-2026", "gcp-free-tier-2026", "azure-free-tier-2026", "digitalocean-free-tier-2026", "database-free-tier-comparison-2026", "cicd-free-tier-comparison-2026", "serverless-free-tier-comparison-2026"]) {
        const page = await (await fetch(`${base}/${source}`)).text();
        assert.ok(page.includes(`<a href="/cloud-free-tier-comparison-2026">${cloudTitle}</a>`), `${instant}: ${source} cloud comparison link`);
      }
      for (const [source] of [...comparisonQuestions, ["serverless-free-tier-comparison-2026", "serverless"]]) {
        const page = await (await fetch(`${base}/${source}`)).text();
        const section = page.split("<h2>Related Comparisons</h2>")[1]?.split("<h2")[0];
        assert.ok(section, `${instant}: ${source} related comparisons`);
        const links = [...section.matchAll(/<a href="\/([^"]+)" class="related-page-link">\s*<div class="link-title">(.*?)<\/div>\s*<div class="link-desc">(.*?)<\/div>/g)];
        assert.equal(links.length, 3, `${instant}: ${source} related comparison count`);
        for (const [, target, text, description] of links) {
          const targetPage = await (await fetch(`${base}/${target}`)).text();
          const title = targetPage.match(/<title>(.*?)<\/title>/)?.[1]?.replace(/ (?:—|&mdash;|\|) AgentDeals$/, "");
          assert.ok(title, `${instant}: ${target} title`);
          assert.equal(text, title, `${instant}: ${source} link to ${target}`);
          const targetDescription = targetPage.match(/<meta name="description" content="([^"]*)"/)?.[1];
          assert.ok(targetDescription, `${instant}: ${target} description`);
          assert.equal(description, targetDescription, `${instant}: ${source} description for ${target}`);
        }
      }
      const vector = await (await fetch(`${base}/vector-database-pricing`)).text();
      const vectorSection = vector.split("<h2>Related Guides</h2>")[1]?.split("<h2")[0];
      assert.ok(vectorSection, `${instant}: vector related guides`);
      const vectorLinks = [...vectorSection.matchAll(/<a href="\/([^"]+)" class="related-page-link">\s*<div class="link-title">(.*?)<\/div>/g)];
      assert.equal(vectorLinks.length, 4, `${instant}: vector related guide count`);
      assert.equal(new Set(vectorLinks.map(link => link[1])).size, 4, `${instant}: vector related guides are unique`);
      for (const [, target, text] of vectorLinks) {
        const targetPage = await (await fetch(`${base}/${target}`)).text();
        const title = targetPage.match(/<title>(.*?) (?:—|&mdash;|\|) AgentDeals<\/title>/)?.[1];
        assert.ok(title, `${instant}: ${target} title`);
        assert.equal(text, title, `${instant}: vector link to ${target}`);
      }
      const shutdowns = await (await fetch(`${base}/shutdowns`)).text();
      assert.ok(list.includes(`deprecation deadlines in ${label} — with migration paths`), `${instant}: shutdown guide blurb`);
      const state = await (await fetch(`${base}/state-of-free-tiers`)).text();
      const comparisonSection = state.split('<div class="cross-links">')[1]?.split('</div>')[0];
      assert.ok(comparisonSection, `${instant}: comparison links`);
      const comparisonLinks = [...comparisonSection.matchAll(/<a href="\/([^"]+)"[^>]*>(.*?)<\/a>/g)];
      assert.equal(comparisonLinks.length, 12, `${instant}: comparison link count`);
      for (const [, slug, text] of comparisonLinks) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const title = page.match(/<title>(.*?) — AgentDeals<\/title>/)?.[1];
        assert.ok(title, `${instant}: ${slug} title`);
        assert.equal(text, title, `${instant}: ${slug} comparison link`);
      }
      assert.ok(shutdowns.includes(`<h1>Developer Tool Shutdown Tracker ${label}</h1>`), `${instant}: shutdown heading`);
      assert.ok(shutdowns.includes(`service shutdown in ${label}.`), `${instant}: shutdown description`);
      assert.ok(shutdowns.includes(`"headline":"Developer Tool Shutdown Tracker ${label}"`), `${instant}: shutdown structured title`);
      const hetzner = await (await fetch(`${base}/hetzner-pricing-2026`)).text();
      const hetznerTitle = `Hetzner Cloud Pricing ${label}: After the April and June 2026 Adjustments`;
      assert.ok(hetzner.includes(`<h1>${hetznerTitle}</h1>`), `${instant}: Hetzner heading`);
      assert.ok(hetzner.includes(`<title>${hetznerTitle} — AgentDeals</title>`), `${instant}: Hetzner title`);
      assert.ok(hetzner.includes(`"headline":"${hetznerTitle}"`), `${instant}: Hetzner structured title`);
      assert.ok(list.includes(hetznerTitle), `${instant}: Hetzner guide title`);
      const mistral = await (await fetch(`${base}/mistral-api-pricing-2026`)).text();
      const mistralTitle = `Mistral API Pricing ${label}: Free Tier, Costs and Limits`;
      assert.ok(mistral.includes(`<h1>${mistralTitle}</h1>`), `${instant}: Mistral heading`);
      assert.ok(mistral.includes(`"headline":"${mistralTitle}"`), `${instant}: Mistral structured title`);
      assert.ok(mistral.includes("since about 2026-11-05"), `${instant}: Mistral historical date`);
      assert.ok(list.includes(mistralTitle), `${instant}: Mistral guide title`);
      const stacks = await (await fetch(`${base}/stacks`)).text();
      assert.ok(stacks.includes(`Curated Stack Templates — Best Free Developer Stacks for ${label}`), `${instant}: stacks title`);
      assert.ok(stacks.includes(`"name":"Curated Stack Templates — Best Free Developer Stacks for ${label}"`), `${instant}: stacks structured title`);
      for (const slug of ["saas-mvp", "side-project", "api-first", "ai-startup", "open-source"]) {
        const page = await (await fetch(`${base}/stacks/${slug}`)).text();
        const title = page.match(/<title>(.*?) \| AgentDeals<\/title>/)?.[1];
        assert.ok(title?.includes(label), `${instant}: ${slug} stack title`);
        const article = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
          .map(match => JSON.parse(match[1])).find(value => value["@type"] === "Article");
        assert.equal(article?.headline, title, `${instant}: ${slug} structured title`);
        assert.ok(stacks.includes(`"name":${JSON.stringify(title)}`), `${instant}: ${slug} stack index title`);
      }
      const deadlines = await (await fetch(`${base}/deadlines`)).text();
      assert.ok(deadlines.includes(`Developer Tool Deadlines ${label} — API Shutdowns`), `${instant}: deadlines title`);
      assert.ok(deadlines.includes(`What developer APIs are shutting down in ${label}?`), `${instant}: deadlines question`);
      assert.equal(deadlines.includes("Major shutdowns include Google Tenor API (June 2026)"), !recent, `${instant}: historical examples`);
      for (const [slug, original, future] of guides) {
        const expected = recent ? future.replace("YEAR", label) : original.replace("2026", label);
        const page = await (await fetch(`${base}/${slug}`)).text();
        assert.ok(page.includes(`<h1>${expected}</h1>`), `${instant}: ${slug} heading`);
        assert.ok(list.includes(expected), `${instant}: ${slug} guide metadata`);
      }
      for (const slug of alternatives) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const title = page.match(/<title>(.*?) — AgentDeals<\/title>/)?.[1];
        assert.ok(title?.includes(label), `${instant}: ${slug} page title`);
        assert.ok(list.includes(title.replaceAll("&amp;", "&")), `${instant}: ${slug} guide metadata`);
      }
      for (const [slug, prefix] of [
        ["aws-app-runner-migration", "AWS App Runner Migration Guide: Alternatives with Free Tiers & Pricing"],
        ["free-tier-facts-ai-models-get-wrong", "Free-Tier Facts AI Models Get Wrong"],
      ]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const title = `${prefix} (${label})`;
        assert.ok(page.includes(`<title>${title.replaceAll("&", "&amp;")} — AgentDeals</title>`), `${instant}: ${slug} title`);
        assert.ok(page.includes(`"headline":"${title}"`), `${instant}: ${slug} structured title`);
        assert.ok(list.includes(title), `${instant}: ${slug} guide metadata`);
      }
      const tracker = await (await fetch(`${base}/free-tier-tracker`)).text();
      const emailComparison = await (await fetch(`${base}/email-comparison-2026`)).text();
      const trackerBlurb = recent ? "removed or cut in the last 12 months" : "removed or cut in 2026";
      assert.ok(emailComparison.includes(trackerBlurb), `${instant}: tracker guide blurb`);
      const mistralPage = await (await fetch(`${base}/mistral-api-pricing-2026`)).text();
      assert.ok(mistralPage.includes('href="/llm-api-pricing">LLM API Free Tiers &amp; Free Credits</a>'), `${instant}: LLM pricing link`);
      const whatsappTitle = `WhatsApp Business API Pricing ${label}: Service Messages No Longer Free`;
      const whatsapp = await (await fetch(`${base}/whatsapp-business-api-pricing-2026`)).text();
      assert.ok(whatsapp.includes(`<title>${whatsappTitle} — AgentDeals</title>`), `${instant}: WhatsApp title`);
      assert.ok(whatsapp.includes(`<h1>${whatsappTitle}</h1>`), `${instant}: WhatsApp heading`);
      assert.ok(whatsapp.includes(`"headline":"${whatsappTitle}"`), `${instant}: WhatsApp structured title`);
      assert.ok(whatsapp.includes("Since 2026-10-01 each business phone number"), `${instant}: WhatsApp historical description`);
      assert.ok(list.includes(whatsappTitle), `${instant}: WhatsApp guide title`);
      const llms = await (await fetch(`${base}/llms.txt`)).text();
      assert.ok(llms.includes(`[${mistralTitle}]`), `${instant}: Mistral llms title`);
      assert.ok(llms.includes(`[${whatsappTitle}]`), `${instant}: WhatsApp llms title`);
      for (const [slug, prefix] of [["agent-payments", "Developer Services That Accept Agent Payments"], ["x402-services", "x402 Payment Protocol Services Directory"]]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        assert.ok(page.includes(`<title>${prefix} (${label})`), `${instant}: ${slug} title`);
        const field = slug === "agent-payments" ? "headline" : "name";
        assert.ok(page.includes(`"${field}":"${prefix} (${label})`), `${instant}: ${slug} structured title`);
        if (slug === "agent-payments") assert.ok(list.includes(`${prefix} (${label})`), `${instant}: ${slug} guide metadata`);
      }
      assert.ok(tracker.includes(`<title>Free Tier Tracker ${label} — Developer Tool Changes — AgentDeals</title>`), `${instant}: tracker title`);
      assert.ok(tracker.includes(`<h1>Free Tier Tracker ${label}</h1>`), `${instant}: tracker heading`);
      assert.ok(list.includes(`Free Tier Tracker ${label}`), `${instant}: tracker guide title`);
      const coverage = recent ? "the last 12 months" : label;
      assert.ok(tracker.includes(`removed or cut in ${coverage}, grouped by quarter`), `${instant}: tracker description`);
      const saas = await (await fetch(`${base}/free-saas-stack`)).text();
      assert.ok(saas.includes(`<h1>The Complete Free SaaS Starter Stack for ${label}</h1>`), `${instant}: SaaS heading`);
      for (const [slug, template, visible] of otherQuestions) {
        const response = await fetch(`${base}/${slug}`);
        assert.equal(response.status, 200, `${instant}: ${slug} status`);
        const page = await response.text();
        const question = template.replace("YEAR", label);
        assert.ok(page.includes(`"name":${JSON.stringify(question)}`), `${instant}: ${slug} structured question`);
        if (visible) {
          const body = page.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
          assert.ok(body.includes(question), `${instant}: ${slug} visible question`);
        }
      }
      for (const slug of ["ai-coding-tools-pricing", "ci-cd-pricing", "database-pricing", "vector-database-pricing", "hosting-pricing"]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const title = page.match(/<title>(.*?)<\/title>/)?.[1].replace(/ (?:—|&mdash;) AgentDeals$/, "");
        assert.ok(title?.includes(label), `${instant}: ${slug} title`);
        assert.ok(page.match(/<h1>(.*?)<\/h1>/)?.[1].includes(label), `${instant}: ${slug} heading`);
        assert.ok(list.includes(title.replaceAll("&amp;", "&")), `${instant}: ${slug} guide title`);
        const article = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
          .map(match => JSON.parse(match[1])).find(value => value["@type"] === "Article");
        assert.ok(article?.headline.includes(label), `${instant}: ${slug} structured title`);
      }
      for (const slug of ["google-developer-program-2026", "aws-free-tier-2026", "gcp-free-tier-2026", "azure-free-tier-2026", "digitalocean-free-tier-2026"]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const title = page.match(/<title>(.*?)<\/title>/)?.[1].replace(/ (?:—|&mdash;) AgentDeals$/, "");
        assert.ok(title?.includes(label), `${instant}: ${slug} title`);
        assert.ok(list.includes(title.replaceAll("&amp;", "&")), `${instant}: ${slug} guide title`);
        if (slug !== "google-developer-program-2026") {
          assert.ok(page.match(/<h1>(.*?)<\/h1>/)?.[1].includes(label), `${instant}: ${slug} heading`);
        }
        if (slug === "gcp-free-tier-2026" || slug === "digitalocean-free-tier-2026") {
          assert.ok(page.match(/<meta name="description" content="([^"]*)"/)?.[1].includes(label), `${instant}: ${slug} description`);
        }
        const article = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
          .map(match => JSON.parse(match[1])).find(value => value["@type"] === "Article");
        assert.ok(article?.headline.includes(label), `${instant}: ${slug} structured title`);
      }
      for (const slug of ["gemini-api-pricing-2026", "startup-credits", "state-of-free-tiers"]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        assert.ok(page.match(/<title>(.*?)<\/title>/)?.[1].includes(label), `${instant}: ${slug} title`);
        assert.ok(page.match(/<h1>(.*?)<\/h1>/)?.[1].includes(label), `${instant}: ${slug} heading`);
        const structured = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
          .map(match => JSON.parse(match[1])).find(value => value["@type"] === "Article" || value["@type"] === "Report");
        assert.ok(structured?.headline.includes(label), `${instant}: ${slug} structured title`);
        const entries = [...list.matchAll(new RegExp(String.raw`<a[^>]+href="/${slug}"[\s\S]*?</a>`, "g"))];
        assert.ok(entries.some(entry => entry[0].includes(label)), `${instant}: ${slug} guide title`);
        if (slug === "gemini-api-pricing-2026") {
          assert.ok(page.includes("billing changes in March and April 2026"), `${instant}: historical Gemini dates`);
        }
      }
      for (const slug of ["supabase-vs-firebase", "vercel-vs-netlify", "neon-vs-supabase", "railway-vs-render", "datadog-vs-new-relic"]) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        const title = page.match(/<title>(.*?)<\/title>/)?.[1].replace(/ — AgentDeals$/, "");
        assert.ok(title?.includes(label), `${instant}: ${slug} title`);
        const article = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
          .map(match => JSON.parse(match[1])).find(value => value["@type"] === "Article");
        assert.equal(article?.headline, title, `${instant}: ${slug} structured title`);
        assert.ok(list.includes(title.replaceAll("&amp;", "&")), `${instant}: ${slug} guide title`);
      }
      for (const [source, targets] of [
        ["stacks/saas-mvp", ["supabase-vs-firebase", "vercel-vs-netlify", "free-saas-stack", "free-nextjs-stack", "auth-comparison-2026"]],
        ["stacks/side-project", ["railway-vs-render", "neon-vs-supabase", "hosting-alternatives", "database-alternatives", "free-frontend-stack"]],
        ["stacks/ai-startup", ["datadog-vs-new-relic", "neon-vs-supabase", "free-ai-stack", "ai-ml-alternatives", "monitoring-comparison-2026"]],
        ["stacks/open-source", ["vercel-vs-netlify", "hosting-alternatives", "ci-cd-alternatives", "auth-comparison-2026"]],
        ["stacks/api-first", ["datadog-vs-new-relic", "railway-vs-render", "free-fastapi-stack", "free-go-stack", "api-development-alternatives"]],
        ["pricing-changes", ["state-of-free-tiers"]],
      ] as const) {
        const page = await (await fetch(`${base}/${source}`)).text();
        for (const target of targets) {
          const destination = await (await fetch(`${base}/${target}`)).text();
          const title = destination.match(/<title>(.*?)<\/title>/)?.[1].replace(/ (?:—|&mdash;|\|) AgentDeals$/, "");
          assert.ok(title, `${instant}: ${target} destination title`);
          assert.ok(page.includes(`href="/${target}"${source === "pricing-changes" ? "" : ' class="related-link"'}>${title}</a>`), `${instant}: ${source} link to ${target}`);
        }
      }
      for (const source of ["vercel-vs-netlify", "railway-vs-render"]) {
        const page = await (await fetch(`${base}/${source}`)).text();
        for (const target of ["hosting-free-tier-comparison-2026", "hosting-alternatives"]) {
          const destination = await (await fetch(`${base}/${target}`)).text();
          const title = destination.match(/<title>(.*?)<\/title>/)?.[1].replace(/ (?:—|&mdash;|\|) AgentDeals$/, "");
          assert.ok(title, `${instant}: ${target} destination title`);
          assert.ok(page.includes(`href="/${target}">${title}</a>`), `${instant}: ${source} link to ${target}`);
        }
      }
      const llm = await (await fetch(`${base}/llm-api-pricing`)).text();
      assert.ok(llm.match(/<title>(.*?)<\/title>/)?.[1].includes(label), `${instant}: LLM title`);
      assert.ok(llm.match(/<h1>(.*?)<\/h1>/)?.[1].includes(label), `${instant}: LLM heading`);
      assert.ok(llm.match(/<meta name="description" content="([^"]*)"/)?.[1].includes(label), `${instant}: LLM description`);
      assert.ok(list.includes(`LLM API Free Tiers & Free Credits ${label}`), `${instant}: LLM guide title`);
      const serverless = await (await fetch(`${base}/serverless-free-tier-comparison-2026`)).text();
      assert.ok(serverless.match(/<title>(.*?)<\/title>/)?.[1].includes(label), `${instant}: serverless title`);
      assert.ok(serverless.match(/<h1>(.*?)<\/h1>/)?.[1].includes(label), `${instant}: serverless heading`);
      assert.ok(serverless.match(/<meta name="description" content="([^"]*)"/)?.[1].includes(label), `${instant}: serverless description`);
      for (const [slug, noun] of comparisonQuestions) {
        const page = await (await fetch(`${base}/${slug}`)).text();
        {
          const title = page.match(/<title>(.*?)<\/title>/)?.[1].replace(/ (?:—|&mdash;) AgentDeals$/, "");
          const heading = page.match(/<h1>(.*?)<\/h1>/)?.[1];
          const description = page.match(/<meta name="description" content="([^"]*)"/)?.[1];
          assert.ok(title?.includes(label), `${instant}: ${slug} title`);
          assert.ok(heading?.includes(label), `${instant}: ${slug} heading`);
          assert.ok(description?.includes(label), `${instant}: ${slug} description`);
          const article = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
            .map(match => JSON.parse(match[1])).find(value => value["@type"] === "Article");
          assert.ok(article?.headline.includes(label), `${instant}: ${slug} structured title`);
          assert.ok(article?.description.includes(label), `${instant}: ${slug} structured description`);
          assert.ok(list.includes(title.replaceAll("&amp;", "&")), `${instant}: ${slug} guide title`);
        }
        const question = `What is the best free ${noun} service in ${label}?`;
        assert.ok(page.includes(`<h3 style="margin:0 0 .5rem;font-size:1rem;color:var(--text)">${question}</h3>`), `${instant}: ${slug} visible question`);
        assert.ok(page.includes(`"name":"${question}"`), `${instant}: ${slug} structured question`);
      }
    }
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
