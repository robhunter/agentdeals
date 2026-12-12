import { fetchGuide } from "./helpers/guide-response.ts";
import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createDocument } from "@mixmark-io/domino";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { FIGURE_SOURCE_CLASS } = await import("../dist/source-citation.js");
const { SOURCE_MARKER_IN_A_CELL } = await import("../dist/page-reviews.js");

const { loadDealChanges } = await import("../dist/data.js");
const { changeSummaryHtml } = await import("../dist/change-citation.js");
const { changeEntryLongDateLabel } = await import("../dist/change-dates.js");
const { changeImpactLabel } = await import("../dist/change-impact.js");

const RETIREMENTS = JSON.parse(readFileSync(path.join(REPO, "test/fixtures/azure-redis-retirements.json"), "utf8"));
const RECORD_PRODUCT_NAMES = new Set([
  "Azure Cache for Redis", "Phi-3", "GPT-4o mini", "Founders Hub", "Cognitive Search", "Azure AI Studio",
]);

const PAGE = "/azure-free-tier-2026";

const WITHDRAWN: Record<string, RegExp> = {
  "SQL Database on the S0 tier": /\bS0\b/,
  "B1S VMs, which new subscriptions cannot deploy": /\bB1[Ss]\b/,
  "Log Analytics' free ingestion counted per day": /5 GB\/day/,
  "inter-region transfer at $0.01-0.05/GB": /\$0\.01-0\.05\/GB/,
  "250K Azure Maps transactions": /250K/,
  "unlimited Notification Hubs namespaces": /unlimited namespaces/i,
  "Azure Cache for Redis as a free service": /Azure Cache for Redis/,
  "Phi-3, which is retired": /Phi-3/,
  "GPT-4o mini, which new customers cannot use": /GPT-4o mini/,
  "the Founders Hub name": /Founders Hub/,
  "the Cognitive Search name": /Cognitive Search/,
  "the Azure AI Studio name": /Azure AI Studio/,
  "a free account with no spend cap": /no automatic spend cap|no built-in spend cap|lack of automatic spend caps/i,
  "free tier services that bill a free account": /free tier services start billing|charged even with a free tier subscription/i,
  "a trial credit that works with every service": /works with every service|credit for any service|access to any Azure service/i,
  "12-month services that end without notice": /No automatic notification|silently convert/i,
  "a spending limit set in Cost Management": /set spending limits on your subscription/i,
  "a Log Analytics workspace that ingests logs by default": /Every Azure subscription gets a Log Analytics workspace/i,
  "5 GB of bandwidth in the first 12 months": /5 GB first 12 months/,
  "a P6 disk at $9.29 a month": /\$9\.29\b/,
  "a P6 disk at about $9.60 a month": /\$9\.60/,
  "Container Apps as a 12-month service": /Container Apps \(12-month\)/,
  "Blob Storage as an always-free service": /Azure Storage \(Blob\)/,
  "unlimited policy assignments, tags and resource groups": /Unlimited policy assignments|Unlimited template deployments, tags, resource groups/i,
  "a Basic Service Bus namespace": /750 hrs\/month Basic namespace/,
  "a free parallel pipeline with no subscription linked": /free parallel CI\/CD pipeline/,
  "a title that claims every Azure free service": /Azure Free Tier Complete Guide 2026 — Every Free Service/,
  "a heading that calls the guide complete": /Azure Free Tier Complete Guide/,
  "a description that claims every Azure free tier service": /guide to every Azure free tier service/,
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function canonicalHtml(markup: string): string {
  return createDocument(`<div>${markup}</div>`).querySelector("div")!.innerHTML;
}

function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function withoutRecordedChangeCells(markup: string, records: any[]): string {
  const document = createDocument(markup);
  const expected = new Set(records.map(record => JSON.stringify([
    normalizeSpace(changeEntryLongDateLabel(record)),
    canonicalHtml(escapeHtml(record.vendor)),
    canonicalHtml(changeSummaryHtml(record, escapeHtml)),
    changeImpactLabel(record.impact),
  ])));
  for (const id of ["changes", "upcoming-changes"]) {
    const heading = document.getElementById(id);
    if (heading?.tagName !== "H2") continue;
    for (let sibling = heading.nextElementSibling; sibling && sibling.tagName !== "H2"; sibling = sibling.nextElementSibling) {
      const tables = sibling.tagName === "TABLE" ? [sibling] : Array.from(sibling.querySelectorAll("table"));
      for (const table of tables) {
        const headers = Array.from(table.querySelectorAll("thead th")).map(cell => cell.textContent);
        if (JSON.stringify(headers) !== JSON.stringify(["Date", "Service", "Change", "Impact"])) continue;
        for (const row of Array.from(table.querySelectorAll("tbody > tr"))) {
          const cells = Array.from(row.children);
          if (cells.length !== 4 || cells.some(cell => cell.tagName !== "TD")) continue;
          const key = JSON.stringify([
            normalizeSpace(cells[0].textContent), cells[1].innerHTML,
            cells[2].innerHTML, normalizeSpace(cells[3].textContent),
          ]);
          if (!expected.has(key)) continue;
          cells[1].textContent = "";
          cells[2].textContent = "";
        }
      }
    }
  }
  return document.documentElement.outerHTML;
}

function withdrawnClaims(markup: string, records = loadDealChanges()): string[] {
  const editorial = withoutRecordedChangeCells(markup, records);
  return Object.entries(WITHDRAWN).flatMap(([claim, pattern]) => {
    const match = (RECORD_PRODUCT_NAMES.has(pattern.source) ? editorial : markup).match(pattern);
    return match ? [`${claim} ("${match[0]}")`] : [];
  });
}

const CONSUMPTION_PLAN_PAGE = "https://learn.microsoft.com/en-us/azure/azure-functions/consumption-plan";
const CONSUMPTION_PLAN_PAGE_LABEL = "learn.microsoft.com/en-us/azure/azure-functions/consumption-plan";
const LINUX_CONSUMPTION_RETIREMENT = "Microsoft retires the Consumption plan on Linux on 2028-09-30 and says to move Linux apps to Flex Consumption before then. Linux Consumption apps still on the v3 runtime stopped running after 2026-09-30; Microsoft's fix is to migrate them to the v4 runtime. Windows Consumption apps are not currently affected.";

const title = (label: string) => `Azure Free Tier ${label} — Always-Free and 12-Month Services, Limits, and Billing Rules`;
const heading = (label: string) => `Azure Free Tier ${label}`;
const META = "Microsoft lists 65+ always-free Azure services. This page covers the main ones, the 12-month offers, the $200 credit, and billing rules.";

const STATED_ON_THE_PAGE = [
  "To sign up for the Azure free account, you need a phone number, a non-prepaid credit or debit card (only credit cards in Hong Kong and Brazil), and a Microsoft or GitHub account. Your card verifies identity and is not charged, except for a temporary $1 authorization that is reversed. Only one account with free services and $200 credit is allowed per new customer.",
  "If you are a full-time university student aged 18 or older without a credit card, use Azure for Students: $100 in credits to use within 12 months plus free services, with no credit card required. Sign up with your school email. It is for students at accredited degree-granting institutions, one subscription per student, renewable yearly.",
  "Startups new to Azure without an investor get Microsoft for Startups credits: $200 for 90 days, then $4,800 more for 180 days after business verification. Until 2026-10-30 Microsoft's FAQ offered $1,000 for 90 days and $4,000 more. A credit card is required only for identity verification and usage beyond the credits.",
  "Microsoft for Startups requires an application on its website and gives up to $200 in credits immediately while eligibility is verified. Startups get up to $150K in credits over time as they demonstrate verified progress, service adoption and Azure usage. Startups backed by Microsoft's Investor Network may unlock up to $200K. To be eligible, the startup must own a software product, be privately held and for-profit, have no Series C funding or later, and no more than $350,000 in lifetime free Azure credits.",
  "Microsoft for Startups: up to $150K with no investor needed, or up to $200K for startups backed by its Investor Network.",

  "The free account has the spending limit turned on by default, so your card is not charged. At 30 days or when the credit runs out, your account and services are disabled unless you move to pay-as-you-go. Only pay-as-you-go has no spending cap: once you exceed free limits there, charges start immediately.",
  "Customers who try Azure free must move to pay as you go within 30 days to continue receiving 12 months free services.",
  "When the 12 months end, pay-as-you-go rates apply, and Microsoft will send you an email notifying you when it's time to upgrade.",
  "It does not cover Marketplace purchases or Spot VMs, and free trials start with zero GPU quota and aren't eligible for limit or quota increases.",
  "Once you move to pay-as-you-go, services bill the moment you exceed free limits: a spending limit isn't shown in the Azure portal and you can't enable one. Budgets send alerts, but your consumption isn't stopped.",
  "When the 12 months end, these services are billed at pay-as-you-go rates. Microsoft will send you an email notifying you when it's time to upgrade.",
  "The first 5 GB a month per billing account are free. After that, ingestion is billed per GB at a regional rate: $2.30/GB in East US. Resource logs are collected only once you create a diagnostic setting.",
  "$0.02/GB within North America or Europe, $0.05/GB from those continents to others, and up to $0.16/GB elsewhere.",
  "A 64 GB P6 SSD costs $9.28/month in East US 2 and $10.21/month in East US.",
  "$9.28/mo per P6 disk (East US 2)",
  "You get 750 hours a month of each, for Linux and again for Windows. New subscriptions can't deploy the earlier B-series v1 VMs.",
];

const ALWAYS_FREE_ROWS: [string, string][] = [
  ["Azure SQL Database", "Up to 10 General Purpose serverless databases, each with 100,000 vCore seconds and 32 GB/month, for the lifetime of your subscription"],
  ["Container Apps", "180,000 vCPU seconds, 360,000 GiB seconds and 2 million requests/month"],
  ["Azure Functions", `Flex Consumption: 250,000 executions and 100,000 GB-s/month. Legacy Consumption plan: 1M executions and 400,000 GB-s/month ${LINUX_CONSUMPTION_RETIREMENT} (From ${CONSUMPTION_PLAN_PAGE_LABEL}, read 2026-10-07.)`],
  ["Foundry Tools: Language", "5,000 text records/month"],
  ["Foundry Tools: Translator", "2 million characters/month"],
  ["Azure AI Search", "3 indexes, 50 MB storage per service (F tier)"],
  ["Bandwidth", "100 GB outbound data transfer/month (15 GB outbound for the first 12 months is separate)"],
  ["Azure Maps", "1,000 to 5,000 transactions/month for specific mapping and location insights features"],
  ["Notification Hubs", "1 million pushes, 100 free namespaces, 500 active devices per namespace"],
  ["Azure Policy", "Free, up to 200 policy assignments per scope"],
  ["Azure Resource Manager", "Free, up to 980 resource groups per subscription and 50 tags per resource"],
  ["Azure DevOps", "5 users, unlimited private Git repos, 1 Microsoft-hosted CI/CD job (60 min a run, 1,800 min/mo) once the organization is linked to an Azure subscription"],
  ["Azure Active Directory (Entra ID)", "50,000 stored objects (300,000 with a verified domain), SSO for all apps"],
];

const TWELVE_MONTH_ROWS: [string, string][] = [
  ["Azure Virtual Machines", "750 hours/month each of B2pts v2 (Arm-based) and B2ats v2 (AMD-based) burstable VMs, for Linux and again for Windows"],
  ["Azure Database for PostgreSQL", "750 hours/month of Flexible Server, Burstable B1MS instance, with 32 GB storage and 32 GB backup storage"],
  ["Azure Database for MySQL", "750 hours/month of Flexible Server, Burstable B1MS instance, with 32 GB storage and 32 GB backup storage"],
  ["Azure Blob Storage", "5 GB LRS hot storage, 20K read / 10K write operations"],
  ["Foundry Tools: Vision", "5,000 transactions/month for each S1, S2 and S3 tier"],
  ["Azure Service Bus", "750 hours and 13 million operations/month, Standard tier base unit"],
];

const TRIAL_ROWS: [string, string][] = [
  ["$200 Azure Credit", "$200 credit, valid for 30 days. Not for Marketplace purchases or Spot VMs"],
  ["Microsoft Foundry", "Access to GPT-4o and Llama models with credit"],
  ["Azure OpenAI Service", "GPT-4o, Whisper with trial credit"],
];

const CONTROL_ROWS: [string, string][] = [
  ["Azure Cosmos DB", "1,000 RU/s throughput + 25 GB storage (lifetime)"],
  ["App Service", "10 web/mobile/API apps (F1 tier), 1 GB storage, 60 min/day compute"],
];

let server: ChildProcess;
let base = "";
let html = "";
let labels: string[] = [];

function decode(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&rarr;/g, "→")
    .replace(/&nearr;/g, "")
    .replace(/&nbsp;/g, " ");
}

function textOf(markup: string): string {
  return decode(
    markup
      .replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>/g, " ")
      .replace(/<style[\s\S]*?<\/style>/g, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").replace(/ ([,.:;])/g, "$1").trim();
}

const CITATION_ANCHOR = new RegExp(`<a [^>]*class="${FIGURE_SOURCE_CLASS}"[^>]*>[\\s\\S]*?<\\/a>`, "g");

function rowsOf(table: string): string[][] {
  return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) =>
      textOf(cell.replace(CITATION_ANCHOR, "").replace(new RegExp(SOURCE_MARKER_IN_A_CELL.source, "g"), "")).replace(/^★ /, "")))
    .filter((cells) => cells.length >= 2);
}

function tableAfter(anchor: string): string[][] {
  const section = html.slice(html.indexOf(anchor));
  return rowsOf(section.slice(0, section.indexOf("</table>")));
}

function rowsDifferingFrom(expected: [string, string][], rows: string[][], table: string): string[] {
  return expected.flatMap(([name, limits]) => {
    const row = rows.find(([cell]) => cell === name);
    if (!row) return [`no ${name} row in the ${table} table`];
    return row[1] === limits ? [] : [`${name}: ${row[1]}`];
  });
}

describe("the Azure free tier guide states Microsoft's terms as Microsoft's own pages state them", () => {
  before(async () => {
    server = spawn("node", [path.join(REPO, "dist", "serve.js")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC" },
    });
    base = await new Promise<string>((resolve, reject) => {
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
    ({ html, labels } = await fetchGuide(`${base}${PAGE}`));
  });
  after(() => {
    server?.kill();
  });

  it("serves none of the withdrawn claims in the guide's body, meta or structured data", () => {
    assert.deepStrictEqual(withdrawnClaims(html), []);
  });

  it("limits the old startup amounts to the dated FAQ history", () => {
    const history = "Until 2026-10-30 Microsoft's FAQ offered $1,000 for 90 days and $4,000 more.";
    assert.strictEqual(html.split(history).length - 1, 1);
    const current = html.replace(history, "");
    assert.deepStrictEqual(current.match(/\$1,000 for 90 days|\$1,000 in credits instantly|Azure startup credit offer|\$4,000 more|\$4,000 lasts/gi) ?? [], []);
  });

  it("states the free account's spending limit, the move to pay-as-you-go and the credit's exclusions as written", () => {
    const text = textOf(html);
    assert.deepStrictEqual(STATED_ON_THE_PAGE.filter((line) => !text.includes(line)), []);
  });

  it("places the sign-up and startup terms in their sections with Microsoft source links", () => {
    const paragraphs = [...html.matchAll(/<p\b[^>]*>[\s\S]*?<\/p>/g)].map(([paragraph]) => paragraph);
    const claims: [string, string][] = [
    [
        "To sign up for the Azure free account, you need a phone number, a non-prepaid credit or debit card (only credit cards in Hong Kong and Brazil), and a Microsoft or GitHub account. Your card verifies identity and is not charged, except for a temporary $1 authorization that is reversed. Only one account with free services and $200 credit is allowed per new customer.",
        "https://azure.microsoft.com/en-us/pricing/purchase-options/azure-account"
    ],
    [
        "If you are a full-time university student aged 18 or older without a credit card, use Azure for Students: $100 in credits to use within 12 months plus free services, with no credit card required. Sign up with your school email. It is for students at accredited degree-granting institutions, one subscription per student, renewable yearly.",
        "https://azure.microsoft.com/en-us/free/students"
    ],
    [
        "Startups new to Azure without an investor get Microsoft for Startups credits: $200 for 90 days, then $4,800 more for 180 days after business verification. Until 2026-10-30 Microsoft's FAQ offered $1,000 for 90 days and $4,000 more. A credit card is required only for identity verification and usage beyond the credits.",
        "https://learn.microsoft.com/en-us/startups/microsoft-for-startups/mfs-faqs"
    ],
    [
        "Microsoft for Startups requires an application on its website and gives up to $200 in credits immediately while eligibility is verified. Startups get up to $150K in credits over time as they demonstrate verified progress, service adoption and Azure usage. Startups backed by Microsoft's Investor Network may unlock up to $200K. To be eligible, the startup must own a software product, be privately held and for-profit, have no Series C funding or later, and no more than $350,000 in lifetime free Azure credits.",
        "https://learn.microsoft.com/en-us/startups/benefits"
    ],
    [
        "Microsoft for Startups: up to $150K with no investor needed, or up to $200K for startups backed by its Investor Network.",
        "https://learn.microsoft.com/en-us/startups/benefits"
    ]
];
    for (const [claim, url] of claims) {
      const paragraph = paragraphs.find(paragraph => textOf(paragraph).includes(claim));
      assert.ok(paragraph, claim);
      assert.ok(paragraph.includes(`href="${url}"`));
    }
    const trialAt = html.indexOf('id="trial"');
    const trialTable = html.indexOf('<table', trialAt);
    const signupAt = html.indexOf('To sign up for the ');
    const studentAt = html.indexOf('If you are a full-time university student');
    const startupAt = html.indexOf('Startups new to Azure without an investor');
    assert.ok(trialAt < signupAt && signupAt < studentAt && studentAt < trialTable);
    assert.ok(html.indexOf('id="startups"') < startupAt && startupAt < html.indexOf('<h3>Microsoft for Startups</h3>'));
  });

  it("lists SQL Database and Container Apps as always free, and Blob Storage only for 12 months", () => {
    const alwaysFree = tableAfter('id="always-free"').map(([name]) => name);
    const twelveMonth = tableAfter('id="twelve-month"').map(([name]) => name);
    assert.ok(alwaysFree.includes("Azure SQL Database"), "no SQL Database row in the Always Free table");
    assert.ok(alwaysFree.includes("Container Apps"), "no Container Apps row in the Always Free table");
    assert.ok(!twelveMonth.includes("Azure SQL Database"), "SQL Database is still in the 12-month table");
    assert.ok(!twelveMonth.includes("Container Apps"), "Container Apps is still in the 12-month table");
    assert.ok(twelveMonth.includes("Azure Blob Storage"), "no Blob Storage row in the 12-month table");
    assert.deepStrictEqual(alwaysFree.filter((name) => /Blob|Storage \(/.test(name)), []);
  });

  it("states each corrected row's name and limits", () => {
    assert.deepStrictEqual([
      ...rowsDifferingFrom(ALWAYS_FREE_ROWS, tableAfter('id="always-free"'), "Always Free"),
      ...rowsDifferingFrom(TWELVE_MONTH_ROWS, tableAfter('id="twelve-month"'), "12-month"),
      ...rowsDifferingFrom(TRIAL_ROWS, tableAfter('id="trial"'), "trial"),
    ], []);
  });

  it("gives Microsoft's own counts of always-free and 12-month services", () => {
    const stats = [...html.matchAll(/<div class="stat-number[^"]*">([^<]*)<\/div><div class="stat-label">([^<]*)<\/div>/g)]
      .map(([, number, label]) => `${number} ${label}`);
    assert.deepStrictEqual(stats.slice(0, 2), ["65+ Always-Free Services", "20+ Services Free for 12 Months"]);
  });

  it("titles the guide by what its tables cover in the title, social card and structured data", () => {
    const titles = [
      html.match(/<title>([^<]*) — AgentDeals<\/title>/)?.[1],
      html.match(/<meta property="og:title" content="([^"]*)">/)?.[1],
      html.match(/"@type":"Article","headline":"([^"]*)"/)?.[1],
    ].map((title) => (title === undefined ? title : decode(title)));
    assert.ok(labels.some((label) => titles.every((actual) => actual === title(label))));
  });

  it("is named by the same title where the other cloud guides link to it", async () => {
    const { html: linking, labels: linkLabels } = await fetchGuide(`${base}/aws-free-tier-2026`);
    const linkTitle = linking.match(/href="\/azure-free-tier-2026"[^>]*>\s*<div class="link-title">([^<]*)<\/div>/)?.[1];
    assert.ok(linkLabels.some((label) => linkTitle !== undefined && decode(linkTitle) === title(label)));
  });

  it("says it covers the main services in the meta description, social card, structured data and opening line", () => {
    const article = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(([, raw]) => JSON.parse(raw))
      .find((data) => data["@type"] === "Article");
    const descriptions = [
      html.match(/<meta name="description" content="([^"]*)">/)?.[1],
      html.match(/<meta property="og:description" content="([^"]*)">/)?.[1],
      article?.description,
      html.match(/<p class="page-claim">([^<]*)<\/p>/)?.[1],
    ].map((description) => (description === undefined ? description : decode(description)));
    assert.deepStrictEqual(descriptions, [META, META, META, META]);
  });

  it("is headed by its title's name, without calling itself complete", () => {
    const pageTitle = decode(html.match(/<title>([^<]*) — AgentDeals<\/title>/)?.[1] ?? "");
    const pageHeading = decode(html.match(/<h1>([^<]*)<\/h1>/)?.[1] ?? "");
    assert.ok(labels.some((label) => pageTitle === title(label) && pageHeading === heading(label)));
  });

  it("says in the Functions row that Linux Consumption hosting retires on 2028-09-30, that v3 apps on it stopped after 2026-09-30, and that Windows Consumption apps are not affected, citing Microsoft's page and the day it was read", () => {
    const section = html.slice(html.indexOf('id="always-free"'));
    const functionsRow = [...section.slice(0, section.indexOf("</table>")).matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)]
      .map(([row]) => row)
      .find((row) => textOf(row).includes("Azure Functions"));
    assert.ok(functionsRow, "no Azure Functions row in the Always Free table");
    const stated = textOf(functionsRow);
    for (const fact of ["on Linux on 2028-09-30", "to Flex Consumption before then", "v3 runtime stopped running after 2026-09-30", "migrate them to the v4 runtime", "Windows Consumption apps are not currently affected"]) {
      assert.ok(stated.includes(fact), `the Functions row does not say "${fact}": ${stated}`);
    }
    assert.ok(functionsRow.includes(`<a href="${CONSUMPTION_PLAN_PAGE}" rel="nofollow noopener">${CONSUMPTION_PLAN_PAGE_LABEL}</a>, read 2026-10-07.)`), "the row cites Microsoft's Consumption plan page with the day it was read");
  });

  it("keeps the Cosmos DB and App Service rows", () => {
    assert.deepStrictEqual(rowsDifferingFrom(CONTROL_ROWS, tableAfter('id="always-free"'), "Always Free"), []);
  });
});


describe("the withdrawn-claim guard distinguishes recorded changes from service claims", () => {
  function recordTable(record: any): string {
    return `<div><table><thead><tr><th>Date</th><th>Service</th><th>Change</th><th>Impact</th></tr></thead><tbody><tr><td>${escapeHtml(changeEntryLongDateLabel(record))}</td><td>${escapeHtml(record.vendor)}</td><td>${changeSummaryHtml(record, escapeHtml)}</td><td>${changeImpactLabel(record.impact)}</td></tr></tbody></table></div>`;
  }

  for (const name of ["Azure Cache for Redis", "Phi-3", "GPT-4o mini", "Founders Hub", "Cognitive Search", "Azure AI Studio"]) {
    const record = { ...RETIREMENTS[0], vendor: name, summary: RETIREMENTS[0].summary.replaceAll("Azure Cache for Redis", name) };
    for (const id of ["changes", "upcoming-changes"]) {
      it(`allows a stored ${name} record under ${id}`, () => {
        assert.deepStrictEqual(withdrawnClaims(`<h2 id="${id}"></h2>${recordTable(record)}`, [record]), []);
      });
    }
    for (const [surface, markup] of [
      ["body", `<p>${name}</p>`],
      ["meta", `<meta name="description" content="${name}">`],
      ["structured data", `<script type="application/ld+json">${JSON.stringify({ description: name })}</script>`],
    ]) {
      it(`rejects an editorial ${name} mention in ${surface}`, () => {
        const page = `<h2 id="changes"></h2>${recordTable(record)}<h2></h2>${markup}`;
        assert.strictEqual(withdrawnClaims(page, [record]).length, 1);
      });
    }
  }

  for (const [surface, markup] of [
    ["body", "<p>Azure Cache for Redis is a free service.</p>"],
    ["meta", '<meta name="description" content="Azure Cache for Redis is a free service.">'],
    ["structured data", '<script type="application/ld+json">{"description":"Azure Cache for Redis is a free service."}</script>'],
  ]) {
    it(`rejects a free Redis service claim in ${surface}`, () => {
      assert.strictEqual(withdrawnClaims(markup, RETIREMENTS).length, 1);
    });
  }

  for (const [label, transform] of [
    ["unknown record", (table: string) => table.replace("Microsoft retires", "Microsoft now retires")],
    ["wrong date", (table: string) => table.replace("2027", "2029")],
    ["wrong vendor", (table: string) => table.replace("<td>Azure</td>", "<td>Microsoft</td>")],
    ["wrong source", (table: string) => table.replace("retirement-faq", "other-page")],
    ["missing date", (table: string) => table.replace(/<td>[^<]+<\/td>/, "<td></td>")],
    ["wrong headers", (table: string) => table.replace("<th>Date</th>", "<th>Service</th>")],
    ["added claim", (table: string) => table.replace("</td></tr>", "Azure Cache for Redis is a free service.</td></tr>")],
  ] as const) {
    it(`retains a product-name failure for a ${label}`, () => {
      assert.strictEqual(withdrawnClaims(`<h2 id="changes"></h2>${transform(recordTable(RETIREMENTS[0]))}`, RETIREMENTS).length, 1);
    });
  }

  it("does not exempt a matching record outside either change table section", () => {
    assert.strictEqual(withdrawnClaims(`<h2 id="always-free"></h2>${recordTable(RETIREMENTS[0])}`, RETIREMENTS).length, 1);
  });

  it("does not exempt another withdrawn figure inside an otherwise matching record", () => {
    const record = { ...RETIREMENTS[0], summary: `${RETIREMENTS[0].summary} 250K` };
    assert.strictEqual(withdrawnClaims(`<h2 id="changes"></h2>${recordTable(record)}`, [record]).length, 1);
  });

  it("serves both original retirement records and passes the same claim guard", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "azure-retirements-"));
    const file = path.join(scratch, "changes.json");
    const records = [...loadDealChanges().filter(record => !RETIREMENTS.some((retirement: any) => retirement.vendor === record.vendor && retirement.date === record.date && retirement.summary === record.summary)), ...RETIREMENTS];
    writeFileSync(file, JSON.stringify({ changes: records }));
    const child = spawn("node", [path.join(REPO, "dist", "serve.js")], {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", AGENTDEALS_CHANGES_PATH: file },
    });
    try {
      const address = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Server startup timeout")), 30000);
        child.stderr!.on("data", (data: Buffer) => {
          const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
          if (match) { clearTimeout(timer); resolve(`http://localhost:${match[1]}`); }
        });
        child.on("error", error => { clearTimeout(timer); reject(error); });
        child.on("exit", code => { clearTimeout(timer); reject(new Error(`Server exited with ${code}`)); });
      });
      const response = await fetch(`${address}${PAGE}`);
      assert.strictEqual(response.status, 200);
      const served = await response.text();
      const document = createDocument(served);
      for (const record of RETIREMENTS) {
        const rows = Array.from(document.querySelectorAll("tbody > tr"));
        assert.ok(rows.some(row => row.children.length === 4 && row.children[2].innerHTML === canonicalHtml(changeSummaryHtml(record, escapeHtml)) && normalizeSpace(row.children[0].textContent) === normalizeSpace(changeEntryLongDateLabel(record))));
      }
      assert.deepStrictEqual(withdrawnClaims(served, records), []);
      for (const injected of [
        served.replace("</body>", "<p>Azure Cache for Redis is a free service.</p></body>"),
        served.replace("</head>", '<meta name="description" content="Azure Cache for Redis is a free service."></head>'),
        served.replace("</head>", '<script type="application/ld+json">{"description":"Azure Cache for Redis is a free service."}</script></head>'),
      ]) assert.strictEqual(withdrawnClaims(injected, records).length, 1);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>(resolve => { child.once("exit", () => resolve()); child.kill(); });
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
