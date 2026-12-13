import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changesByVendor, loadOffers } from "../dist/data.js";
import { supersedingChange } from "../dist/superseded-description.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

const PAGE = "/gemini-api-pricing-2026";
const VENDOR_PAGE = "/vendor/google-gemini-api";

let server: ChildProcess;
let base = "";

function startServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", [path.join(root, "dist", "serve.js")], {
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

const asServed = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const readable = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

function listingBlock(html: string): string {
  const match = html.match(/<div class="context-box listing-in-full">[\s\S]*?\n  <\/div>/);
  return match ? match[0] : "";
}

function sourceLine(html: string): string {
  const match = html.match(/<p class="free-tier-source-line"[^>]*>[\s\S]*?<\/p>/);
  return match ? match[0] : "";
}

const listing = loadOffers().find((o) => o.vendor === "Google Gemini API")!;

let page = "";
let vendorPage = "";

before(async () => {
  server = await startServer();
  for (const [route, store] of [[PAGE, (html: string) => (page = html)], [VENDOR_PAGE, (html: string) => (vendorPage = html)]] as const) {
    const res = await fetch(base + route);
    assert.strictEqual(res.status, 200, route);
    store(await res.text());
  }
});

after(() => {
  server?.kill();
});

describe(`${PAGE} states the Google Gemini API listing`, () => {
  it("in full, with every free model, paid rate and credit condition the listing holds, unless a change record supersedes it", () => {
    assert.ok(listing, "the catalogue holds a Google Gemini API listing");
    const block = listingBlock(page);
    assert.notStrictEqual(block, "");
    const superseded = supersedingChange(listing, changesByVendor().get(listing.vendor.toLowerCase()) ?? []);
    if (superseded) {
      assert.ok(!block.includes(asServed(listing.description)));
      return;
    }
    assert.ok(block.includes(asServed(listing.description)), block);
  });

  it("with the read date and the pricing page link the vendor page gives for it", () => {
    assert.strictEqual(sourceLine(listingBlock(page)), sourceLine(vendorPage));
  });
});

describe(`${PAGE} on long prompts and prepaid credits`, () => {
  it("gives the Flash models' input token limit and does not call Gemini the largest free option", () => {
    const text = readable(page);
    assert.ok(!text.includes("largest free option"));
    assert.ok(text.includes("For long context: Gemini's Flash models accept up to 1,048,576 input tokens. Google no longer publishes free-tier token limits, so check your project's limits in AI Studio before relying on long prompts at no cost."));
  });

  it("says prepaid credits expire after 12 months and that a $0 balance stops every API key on the billing account", () => {
    const text = readable(page);
    assert.ok(text.includes("and stop being used when the Prepay balance reaches $0. Prepaid credits expire 12 months after purchase and are non-refundable. "));
    assert.ok(text.includes(" When the balance reaches $0, every API key on the billing account stops working until you add credits."));
  });

  it("links the move to Prepay to Google's billing page and the reported cutover date to the article that reports it", () => {
    const prepaid = page.slice(page.indexOf('<h2 id="prepaid">'));
    assert.ok(prepaid.includes('<a href="https://aistudio.google.com/docs/billing" target="_blank" rel="noopener">Google is moving existing paid accounts from Postpay to Prepay for Gemini API usage</a>: switch on the AI Studio Billing page'));
    assert.ok(prepaid.includes('in your account notice, <a href="https://www.watch.impress.co.jp/docs/news/2132505.html" target="_blank" rel="noopener">reported as October 12, 2026</a>, or the account'));
  });
});

function tierSection(html: string): string {
  const start = html.indexOf('<h2 id="new-tiers">');
  const end = html.indexOf('<h2 id="prepaid">');
  return start >= 0 && end > start ? html.slice(start, end) : "";
}

function keyConstraintByTier(html: string): Record<string, string> {
  const rows = [...tierSection(html).matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
    .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => readable(cell).trim()))
    .filter((cells) => cells.length > 0);
  return Object.fromEntries(rows.map((cells) => [cells[0], cells[cells.length - 1]]));
}

const SPEND_BASED_RATE_LIMIT =
  "Spend-based rate limit: paid tiers can also be limited to a maximum spend over any rolling 10 minutes: $10 on Tier 1, $200 on Tier 2 and $200 on Tier 3. Above it, the API returns a 429 RESOURCE_EXHAUSTED error. Google says whether this limit applies depends on the account's billing history. The Tier 2 and Tier 3 payment thresholds count all Google Cloud spending on the billing account, not only the Gemini API.";

const PREPAY_HEADING = '<h3 style="color:#d29922">Prepaid billing for all paid accounts</h3>';

function prepayParagraph(html: string): string {
  const card = html.slice(html.indexOf(PREPAY_HEADING));
  const match = card.match(/<p class="impact-desc">[\s\S]*?<\/p>/);
  return match ? match[0] : "";
}

const withoutTags = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

const agentPlatformRetirements = () =>
  (changesByVendor().get(listing.vendor.toLowerCase()) ?? []).filter(
    (c) => c.change_type === "product_deprecated" && /on Gemini Enterprise Agent Platform/.test(c.what_ends ?? ""),
  );

const modelsIn = (text: string) => text.match(/gemini-\d+\.\d+-[a-z]+(?:-[a-z]+)*/g) ?? [];

const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function retirementRecordFor(model: string) {
  const records = agentPlatformRetirements().filter((c) => modelsIn(c.previous_state).includes(model));
  assert.strictEqual(records.length, 1);
  return records[0];
}

function retirementRecordDated(day: string) {
  const record = agentPlatformRetirements().find((c) => longDate(c.date) === day);
  assert.ok(record, `no Google Gemini API change record retires models on Agent Platform on ${day}`);
  return record;
}

function retirementsStated(html: string): { models: string[]; day: string }[] {
  const text = withoutTags(prepayParagraph(html));
  const retired = text.match(/Agent Platform retired ((?:gemini-[\d.]+-[a-z-]+(?:, | and )?)+) on ([A-Z][a-z]+ \d{1,2}, \d{4})\./);
  const upcoming = text.match(/Existing active projects can call (gemini-[\d.]+-[a-z-]+) on Agent Platform until ([A-Z][a-z]+ \d{1,2}, \d{4}), when Google retires it there; new and inactive projects have been blocked since November 19, 2026\./);
  return [retired, upcoming].filter((match) => match !== null).map(([, models, day]) => ({
    models: modelsIn(models),
    day,
  }));
}

describe(`${PAGE} on paying after use once Prepay starts`, () => {
  it("does not state an unconditional bar on moving back to Postpay and preserves the Cloud billing link", () => {
    assert.ok(!page.includes("accounts cannot switch from Prepay to Postpay"));
    assert.ok(prepayParagraph(page).includes('<a href="https://aistudio.google.com/docs/billing" target="_blank" rel="noopener">bills it on the standard Cloud charging cycle</a>, not Prepay.'));
  });

  it("states the qualified Postpay upgrade, then the route that bills after use, what gemini-3.5-flash calls cost there, the one model to move to, priced the same on both platforms, and when Agent Platform retires gemini-3.6-flash and the Gemini 2.5 models", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "Google's billing FAQ says switching from Prepay to Postpay is not supported. " +
      "The same doc says accounts meeting Google's unpublished criteria can manually upgrade to Postpay, with unused credits refunded. " +
      "Any account can pay after use instead of prepaying by using Gemini through Gemini Enterprise Agent Platform (formerly Vertex AI). " +
      "Google bills it on the standard Cloud charging cycle, not Prepay. " +
      "Calls to gemini-3.5-flash cost $1.50 input and $9.00 output per million tokens on Agent Platform, compared to $0.75 input and $3.75 output on the Gemini API, which routes to gemini-3.6-flash. " +
      "Change the model ID to gemini-3.8-flash before moving; it costs the same on both platforms. " +
      "Agent Platform retired gemini-2.5-pro, gemini-2.5-flash and gemini-2.5-flash-lite on October 20, 2026. " +
      `Existing active projects can call gemini-3.6-flash on Agent Platform until ${longDate(retirementRecordFor("gemini-3.6-flash").date)}, when Google retires it there; new and inactive projects have been blocked since November 19, 2026. ` +
      "On the Gemini API, gemini-2.5-pro and gemini-2.5-flash have a shutdown date of 2026-12-01. They are usable until then, then route to gemini-3.8-flash and gemini-3.5-flash-lite, respectively. gemini-2.5-flash-lite and gemini-3.6-flash have no shutdown date. " +
      "Agent Platform charges $0.75 input and $3.75 output per million tokens for Gemini 3.8 Flash and 3.6 Flash on the global endpoint through 2026-12-31, then $1.50 input and $7.50 output. " +
      "Non-global endpoints cost 10% more. " +
      "These match Gemini API paid-tier prices for gemini-3.6-flash and gemini-3.8-flash. " +
      "Accounts that use only the free tier need take no action.",
    ), text);
  });

  it("gives each Agent Platform retirement date as the date of the change record that retires those models there", () => {
    const stated = retirementsStated(page);
    assert.strictEqual(stated.length, 2, "the paragraph no longer gives two Agent Platform retirement dates");
    for (const { models, day } of stated) {
      for (const model of models) assert.strictEqual(longDate(retirementRecordFor(model).date), day);
    }
  });

  it("tells readers to move to no model an Agent Platform retirement record retires", () => {
    const moveTo = withoutTags(prepayParagraph(page)).match(/Change the model ID to (gemini-[\d.]+-[a-z-]+) before moving;/)?.[1];
    assert.ok(moveTo, "the paragraph no longer names the model to change the ID to before moving");
    const records = agentPlatformRetirements();
    assert.ok(records.length > 0, "the Google Gemini API change records hold no Agent Platform retirement");
    for (const c of records) assert.ok(!modelsIn(c.previous_state).includes(moveTo!), `Agent Platform retires ${moveTo} on ${c.date}`);
  });

  it("pairs Gemini API shutdown dates and undated models with the records for their Agent Platform retirements", () => {
    const text = withoutTags(prepayParagraph(page));
    const dated = text.match(/On the Gemini API, (.*?) have a shutdown date of (\d{4}-\d{2}-\d{2})\./);
    assert.ok(dated, "the guide must name the models with a Gemini API shutdown date");
    assert.deepStrictEqual(modelsIn(dated[1]), ["gemini-2.5-pro", "gemini-2.5-flash"]);
    const october = retirementRecordDated("October 20, 2026");
    const shutdown = october.summary.match(/On the Gemini API, Google shuts down (.*?) on ([A-Z][a-z]+ \d{1,2}, \d{4})\./);
    assert.ok(shutdown, "the record must state the Gemini API shutdown separately from Agent Platform");
    assert.deepStrictEqual(modelsIn(shutdown[1]), modelsIn(dated[1]));
    assert.strictEqual(shutdown[2], longDate(dated[2]));
    assert.match(october.summary, /gemini-2\.5-flash-lite has no shutdown date on the Gemini API\./);
    assert.ok(text.includes("gemini-2.5-flash-lite and gemini-3.6-flash have no shutdown date."));
    assert.match(retirementRecordFor("gemini-3.6-flash").summary, /^The Gemini API keeps serving gemini-3\.6-flash with no shutdown date\./);
    assert.doesNotMatch(text, /none of these four models has a shutdown date/);
  });

  it("gives both automatic replacements in the same order as the dated Gemini API models", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes("They are usable until then, then route to gemini-3.8-flash and gemini-3.5-flash-lite, respectively."));
  });

  it("preserves the October Agent Platform retirement while dating the later Gemini API announcement", async () => {
    const record = retirementRecordDated("October 20, 2026");
    const retirement = record.summary.match(/On Gemini Enterprise Agent Platform \(formerly Vertex AI\), Google retired (.*?) on ([A-Z][a-z]+ \d{1,2}, \d{4})\./);
    assert.ok(retirement, "the record must name the models retired on Agent Platform");
    const stated = retirementsStated(page).find(({ day }) => day === longDate(record.date));
    assert.ok(stated);
    assert.deepStrictEqual(modelsIn(retirement[1]), stated.models);
    assert.strictEqual(retirement[2], stated.day);
    const replacement = record.summary.match(/Google names (gemini-[\d.]+-[a-z-]+) as a replacement for all three\./)?.[1];
    assert.ok(replacement);
    assert.ok(withoutTags(prepayParagraph(page)).includes(`Change the model ID to ${replacement} before moving;`));
    assert.ok(record.current_state.endsWith("Google's Gemini API deprecations page (last updated 2026-10-12) gave the three models no shutdown date; on 2026-11-02 Google set December 1, 2026 for gemini-2.5-pro and gemini-2.5-flash."));
    const response = await fetch(base + "/shutdowns");
    assert.strictEqual(response.status, 200);
    assert.ok(readable(await response.text()).includes(record.summary));
  });

  it("no longer tells readers to move to gemini-3.6-flash", () => {
    assert.doesNotMatch(readable(page), /Change the model ID to gemini-3\.6-flash/);
  });

  it("gives gemini-3.5-flash's Agent Platform prices in one sentence on the page, beside the Gemini API price of the model the listing routes it to", () => {
    const description = String(listing.description);
    const routedTo = description.match(/Requests to gemini-3\.5-flash are routed automatically to (gemini-[\d.]+-flash)\./);
    assert.ok(routedTo, "the Google Gemini API listing no longer says which model gemini-3.5-flash requests are routed to");
    assert.strictEqual(routedTo![1], "gemini-3.6-flash");
    const flash = description.match(/Gemini 3\.8 Flash \$([\d.]+)\/\$([\d.]+) until [\d-]+, [^(]*\(3\.6 Flash: the same prices and dates\)/);
    assert.ok(flash, "the Google Gemini API listing no longer prices 3.6 Flash as 3.8 Flash");
    const statingIt = readable(page)
      .split(/(?<=\.)\s+/)
      .filter((s) => /gemini-3\.5-flash(?!-lite)|Gemini 3\.5 Flash(?!-Lite)/.test(s) && /Agent Platform|Vertex AI/.test(s) && /\$\d/.test(s));
    assert.deepStrictEqual(statingIt, [
      `Calls to gemini-3.5-flash cost $1.50 input and $9.00 output per million tokens on Agent Platform, compared to $${flash![1]} input and $${flash![2]} output on the Gemini API, which routes to ${routedTo![1]}.`,
    ]);
  });

  it("says 3.6 Flash and 3.8 Flash cost the same on both platforms only while the Agent Platform prices it gives are the listing's Gemini API prices", () => {
    const flash = String(listing.description).match(/Gemini 3\.8 Flash \$([\d.]+)\/\$([\d.]+) until ([\d-]+), then \$([\d.]+) input and \$([\d.]+) output from [\d-]+ \(3\.6 Flash: the same prices and dates\)/);
    assert.ok(flash, "the Google Gemini API listing no longer gives 3.8 Flash's two prices with 3.6 Flash priced the same");
    const [, input, output, through, laterInput, laterOutput] = flash!;
    assert.ok(
      withoutTags(prepayParagraph(page)).includes(
        `Agent Platform charges $${input} input and $${output} output per million tokens for Gemini 3.8 Flash and 3.6 Flash on the global endpoint through ${through}, then $${laterInput} input and $${laterOutput} output. `,
      ),
      "the Agent Platform prices for 3.8 Flash and 3.6 Flash no longer match the listing's Gemini API prices",
    );
  });

  it("links the charging cycle to Google's billing doc and both prices to the Agent Platform pricing page", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('Google <a href="https://aistudio.google.com/docs/billing" target="_blank" rel="noopener">bills it on the standard Cloud charging cycle</a>, not Prepay.'), paragraph);
    assert.ok(paragraph.includes('Agent Platform charges <a href="https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing" target="_blank" rel="noopener">$0.75 input and $3.75 output per million tokens for Gemini 3.8 Flash and 3.6 Flash on the global endpoint through 2026-12-31, then $1.50 input and $7.50 output</a>. Non-global endpoints cost 10% more.'), paragraph);
  });

  it("says usage can run past a $0 balance and that a negative balance comes off the next purchase", () => {
    assert.ok(withoutTags(prepayParagraph(page)).includes(
      "Usage can continue for approximately 10 minutes past a $0 balance due to billing latency. " +
      "Batch jobs and agents may consume credits beyond the balance. " +
      "A negative balance is deducted from the next credit purchase. ",
    ));
  });
});

describe(`${PAGE} on accounts charged monthly`, () => {
  it("follows the split between Prepay and Postpay with: being charged monthly exempts no account, self-serve accounts move, what an invoiced account is and who its holder asks about a cutover notice, and the route that bills after use on any account", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "Only Gemini API usage moves to Prepay; other Google Cloud services on the same billing account stay on Postpay. " +
      "Being charged monthly does not exempt an account. " +
      "Self-serve accounts, charged automatically to a card or bank account, move to Prepay. " +
      "Prepay is not available for invoiced (offline) accounts, which a business applies for (requirements include one year registered and $40,000 a year of expected spend) and pays by check or wire transfer; " +
      "Google does not say how the cutover treats them, so holders of one who received a cutover notice should ask Cloud Billing Support. " +
      "On any account, Gemini Enterprise Agent Platform (formerly Vertex AI) bills after use on the standard Cloud charging cycle. " +
      "If your Cloud Billing account has a Gemini API Prepay credit balance",
    ), text);
  });

  it("links Google's statement on invoiced accounts to its billing doc", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('move to Prepay. <a href="https://aistudio.google.com/docs/billing" target="_blank" rel="noopener">Prepay is not available for invoiced (offline) accounts</a>, which a business applies for'), paragraph);
  });

  it("states it once on the page", () => {
    assert.strictEqual(readable(page).match(/not available for invoiced/gi)?.length ?? 0, 1);
  });

  it("no longer opens it with a clause that every company paying monthly reads as its own case", () => {
    assert.ok(readable(page).includes("Being charged monthly does not exempt an account."), "the page no longer holds the sentence that replaced the clause");
    assert.doesNotMatch(page, /pays Google Cloud by monthly invoice/i);
    assert.doesNotMatch(readable(page), /pays Google Cloud by monthly invoice/i);
  });
});

describe(`${PAGE} on credits that still read as depleted after buying them`, () => {
  it("follows the negative balance with the depleted-credits error, that no manual billing sync exists, the checks to make, and where to report it", () => {
    assert.ok(withoutTags(prepayParagraph(page)).includes(
      "A negative balance is deducted from the next credit purchase. " +
      'After buying credits, calls may still fail with "Your prepayment credits are depleted". ' +
      "Google staff say there is no manual billing sync to request. " +
      "Check that the credits are a Prepay balance on the AI Studio Billing page, not a spend cap or funds in the Google Cloud billing account, and that the API key belongs to a project on that billing account. " +
      "Retry the calls; if the error continues, post the exact error message and request time on Google's AI developer forum. ",
    ));
  });

  it("links what Google staff say to their reply and the forum to Google's AI developer forum", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('<a href="https://discuss.ai.google.dev/t/manual-sync-request-prepayment-credits-depleted-429-despite-funded-account/172183" target="_blank" rel="noopener">Google staff say</a> there is no manual billing sync'), paragraph);
    assert.ok(paragraph.includes('request time on <a href="https://discuss.ai.google.dev/" target="_blank" rel="noopener">Google\'s AI developer forum</a>.'), paragraph);
  });
});

describe(`${PAGE} on a billing account AI Studio calls inactive or unsupported`, () => {
  it("ends the paragraph with the message, what Google's billing FAQ says it means, where to check, what to do for a Free Trial or a Closed account, and that there is no sync to request", () => {
    assert.ok(withoutTags(prepayParagraph(page)).endsWith(
      "request time on Google's AI developer forum. " +
      'The AI Studio Billing page may show "The billing account type is inactive or unsupported". ' +
      "Google's billing FAQ says this means the billing account's type or status is not eligible for the Paid Tier. " +
      "Check the Cloud Console for the account's status. " +
      "For a Free Trial account, activate billing in AI Studio. " +
      "For a Closed account, reopen it. " +
      "There is no manual billing sync to request.",
    ));
  });

  it("links Google's billing FAQ to its answer on eligible accounts", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('<a href="https://aistudio.google.com/docs/billing#eligible-accounts" target="_blank" rel="noopener">Google\'s billing FAQ</a> says this means the billing account\'s type or status is not eligible for the Paid Tier.'), paragraph);
  });
});

const PREPAY_BALANCE_THREAD = "https://discuss.ai.google.dev/t/trapped-prepay-balance-14-73-api-blocked-and-gcp-billing-account-split-disconnect/182319";

describe(`${PAGE} on Prepay credits when a project moves or the billing account closes`, () => {
  it("follows the 12-month expiry with the credits staying on the account they were bought on, no transfer between accounts and the forfeit on closing, before the $0 stop", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "Prepaid credits expire 12 months after purchase and are non-refundable. " +
      "Prepay credits remain with the Cloud Billing account they were purchased on, so a project moving to another account will not use them. " +
      "Google staff state funds cannot be transferred between billing accounts, and closing the account forfeits any remaining credits. " +
      "When the balance reaches $0, every API key on the billing account stops working until you add credits.",
    ), text);
  });

  it("links what Google staff state to their reply", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes(`<a href="${PREPAY_BALANCE_THREAD}" target="_blank" rel="noopener">Google staff state</a> funds cannot be transferred between billing accounts`), paragraph);
  });
});

describe(`${PAGE} on a missed payment for another Google Cloud service`, () => {
  it("follows the route that bills after use on any account with the suspension a declined payment can cause whatever the Prepay balance, before the qualified Postpay upgrade", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "On any account, Gemini Enterprise Agent Platform (formerly Vertex AI) bills after use on the standard Cloud charging cycle. " +
      "If your Cloud Billing account has a Gemini API Prepay credit balance but your card expired or a payment for another Google Cloud service was declined, the Gemini API can still be suspended. " +
      "This happens with an overdue balance, a declined payment, or an invalid payment method. " +
      "Resolve the issue in the Google Cloud Billing console to restore service. " +
      "Google's billing FAQ says switching from Prepay to Postpay is not supported.",
    ), text);
  });

  it("links the suspension to the billing FAQ's answer on missed payments", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('the Gemini API <a href="https://aistudio.google.com/docs/billing#missed-payment" target="_blank" rel="noopener">can still be suspended</a>.'), paragraph);
  });
});

const DENIED_ACCESS_THREAD = "https://discuss.ai.google.dev/t/get-v1beta-models-returns-200-ok-but-generatecontent-returns-http-403-your-project-has-been-denied-access/187288";

describe(`${PAGE} on an account that missed its cutover date`, () => {
  it("follows the interruption with the switch that stays open, the billing FAQ that says so, and when paid service resumes, before the split between Prepay and Postpay", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "or the account's paid Gemini API service is interrupted. " +
      "An account that missed its cutover date can still switch. " +
      "Google's billing FAQ says an existing Postpay account can transition to Prepay on the AI Studio Billing page. " +
      "The doc gives no deadline for the switch. " +
      "Paid Gemini API service resumes only after the credit purchase is confirmed. " +
      "Only Gemini API usage moves to Prepay;",
    ), text);
  });

  it("links the transition to Google's billing doc", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('<a href="https://aistudio.google.com/docs/billing" target="_blank" rel="noopener">Google\'s billing FAQ says an existing Postpay account can transition to Prepay</a> on the AI Studio Billing page.'), paragraph);
  });
});

describe(`${PAGE} on a free-tier project denied access`, () => {
  it("follows the $0 stop with what a 403 is not, what Google staff say it means, and their steps for a free-tier project", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "When the balance reaches $0, every API key on the billing account stops working until you add credits. " +
      'Calls failing with HTTP 403 "Your project has been denied access" are not from a $0 Prepay balance, which returns 402. ' +
      'Google staff say 403 or "Unavailable" in AI Studio means a flag is on the account. ' +
      "For free-tier projects, complete age verification in your Google Account, then retry or create a new API key. " +
      "If access is still denied, staff suggest adding Prepay credits, which ends your free tier quota. " +
      "If you pay by bank transfer,",
    ), text);
  });

  it("links what Google staff say to their reply", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes(`<a href="${DENIED_ACCESS_THREAD}" target="_blank" rel="noopener">Google staff say</a> 403 or "Unavailable" in AI Studio`), paragraph);
  });
});

describe(`${PAGE} on buying credits by bank transfer`, () => {
  it("follows the steps for a project denied access with how long a bank transfer can take to clear and when service resumes, before the usage that runs past $0", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.includes(
      "If access is still denied, staff suggest adding Prepay credits, which ends your free tier quota. " +
      "If you pay by bank transfer, some payments take several days to clear. " +
      "Most card payments are instant. " +
      "Gemini API service resumes only after the purchase is confirmed. " +
      "Usage can continue for approximately 10 minutes past a $0 balance",
    ), text);
  });

  it("links the clearing time to the billing doc's answer on processing times", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('some payments take <a href="https://aistudio.google.com/docs/billing#processing-times" target="_blank" rel="noopener">several days to clear</a>.'), paragraph);
  });
});

describe(`${PAGE} on regional Prepay minimums`, () => {
  it("qualifies the summary minimum with the local equivalent", () => {
    const summary = page.match(/<p>Google began enforcing monthly spend caps[\s\S]*?<\/p>/)?.[0] ?? "";
    assert.match(withoutTags(summary), /New users default to Prepay \(minimum \$5 or local equivalent\),/);
  });

  it("qualifies the billing-model table cell with the local equivalent", () => {
    const row = page.match(/<tr><td[^>]*>Billing model<\/td>[\s\S]*?<\/tr>/)?.[0] ?? "";
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => withoutTags(m[1]));
    assert.strictEqual(cells[3], "Minimum $5 or local equivalent prepayment");
  });

  it("gives the currency equivalent and directs readers to the minimum for their region and tier", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.startsWith("New users default to Prepay and buy at least $5 of credits (or the equivalent in their currency) to set up billing. Google's billing FAQ says the purchase page shows the minimum amount required for your region and tier."), text);
    assert.doesNotMatch(readable(page), /minimum \$5\)|Minimum \$5 prepayment|at least \$5 of credits to set up billing/i);
  });
});

describe(`${PAGE} on how much a high-spend account can prepay`, () => {
  it("follows the $5 minimum with the $5,000 ceiling, what a monthly auto-reload limit does, and what stopping a switch halfway can cut off, before the move to Prepay", () => {
    const text = withoutTags(prepayParagraph(page));
    assert.ok(text.startsWith(
      "New users default to Prepay and buy at least $5 of credits (or the equivalent in their currency) to set up billing. Google's billing FAQ says the purchase page shows the minimum amount required for your region and tier. " +
      "To keep a high-spend account running, you can prepay up to $5,000 in credits. " +
      "For amounts larger than $5,000 a month, use auto-reload to automatically add credits. " +
      "If you set a monthly auto-reload limit, auto-reload stops when reached. " +
      "Manual purchases still work. " +
      "Auto-reload resumes at the next billing cycle start. " +
      "If you start the switch to Prepay and stop before paying, other projects may lose service. " +
      "To restore service, complete the setup, or contact Cloud Billing Support to set the account back to Postpay. " +
      "Google is moving existing paid accounts from Postpay to Prepay for Gemini API usage:",
    ), text);
  });

  it("links the $5,000 ceiling to Google's billing doc", () => {
    const paragraph = prepayParagraph(page);
    assert.ok(paragraph.includes('To keep a high-spend account running, you can <a href="https://aistudio.google.com/docs/billing" target="_blank" rel="noopener">prepay up to $5,000 in credits</a>.'), paragraph);
  });
});

describe(`${PAGE} on how a paid project moves up a tier`, () => {
  it("gives Google's rule for reaching each paid tier, and never says a project is upgraded at a spend threshold", () => {
    assert.deepStrictEqual(keyConstraintByTier(page), {
      "Free": "No free Pro model for new projects.",
      "Tier 1 (Pay-as-you-go)": "Starts when you link an active billing account. Requests pause at $250 aggregate spend",
      "Tier 2": "Automatic once $100 has been paid and 3 days have passed since the first successful payment",
      "Tier 3+": "Automatic once $1,000 has been paid and 30 days have passed since the first successful payment",
    });
    assert.doesNotMatch(readable(page), /Auto-upgraded at spend threshold/i);
  });

  it("states the spend-based rate limit of $10, $200 and $200 per rolling 10 minutes right after the spend-cap paragraph", () => {
    const section = readable(tierSection(page));
    const spendCap = section.indexOf('What "spend cap" means in practice:');
    const spendRate = section.indexOf(SPEND_BASED_RATE_LIMIT);
    assert.ok(spendCap >= 0, "the spend-cap paragraph is in section 4");
    assert.ok(spendRate > spendCap, "the spend-based rate limit follows the spend-cap paragraph in section 4");
    assert.match(
      tierSection(page),
      /What "spend cap" means in practice:<\/strong>(?:(?!<\/div>)[\s\S])*<\/div>\s*<div class="context-box">\s*<strong>Spend-based rate limit:<\/strong> paid tiers/,
    );
  });
});


describe("Gemini documentation links on guides", () => {
  it("links pricing, billing and methodology directly to AI Studio while preserving billing anchors", async () => {
    for (const [url, label] of [
      ["pricing", "Google's Gemini API pricing page"],
      ["billing", "billing documentation"],
      ["billing#eligible-accounts", "Google's billing FAQ"],
      ["billing#missed-payment", "can still be suspended"],
      ["billing#processing-times", "several days to clear"],
    ]) {
      assert.ok(page.includes(`<a href="https://aistudio.google.com/docs/${url}" target="_blank" rel="noopener">${label}</a>`), url);
    }
    const response = await fetch(base + "/google-developer-program-2026");
    assert.strictEqual(response.status, 200);
    assert.ok((await response.text()).includes('<a href="https://aistudio.google.com/docs/pricing" target="_blank" rel="noopener">Google AI pricing page</a>'));
  });

  it("links the Gemini 2.0 shutdown source directly to AI Studio deprecations", async () => {
    const response = await fetch(base + "/shutdowns");
    assert.strictEqual(response.status, 200);
    const html = await response.text();
    const start = html.indexOf('>Gemini 2.0 Flash</a></h3>');
    assert.ok(start >= 0);
    const header = html.slice(start, html.indexOf('<p class="shutdown-what"', start));
    assert.ok(header.includes('<span>June 1, 2026</span> <a href="https://aistudio.google.com/docs/deprecations"'));
    assert.doesNotMatch(header, /https:\/\/ai\.google\.dev\//);
  });
});
