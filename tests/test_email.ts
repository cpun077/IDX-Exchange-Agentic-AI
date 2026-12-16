import assert from "node:assert/strict";
import {
    formatListingAlert,
    formatMarketReport,
    formatPropertySummary,
    formatRecommendationDigest,
    normalizeListing
} from "../agents/email/templates.js";
import { emailAgent, isEmailSendRequest } from "../agents/email/agent.js";
import { cancelDraft, draftEmail, getPendingDraft } from "../skills/property-search/scripts/email.js";
import { recommendSimilarListings } from "../skills/property-search/scripts/embeddings.js";
import type { ListingRow, SoldRow } from "../skills/property-search/scripts/query_db.js";

let passed = 0;
let failed = 0;
const pending: Promise<void>[] = [];

function test(name: string, check: () => void | Promise<void>) {
    pending.push(Promise.resolve().then(check).then(() => {
        passed++;
        console.log(`[PASS] ${name}`);
    }).catch(error => {
        failed++;
        console.error(`[FAIL] ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }));
}

const listing = (id: string, address: string): ListingRow => ({
    L_ListingID: id, L_DisplayId: id, L_Address: address, L_City: "Irvine", L_Zip: "92618",
    price: 399000, beds: 0, baths: 1, sqft: 441, type: "Condominium", status: "Active",
    lat: 0, lng: 0, YearBuilt: 2000, AssociationFee: 0, DaysOnMarket: 4,
    PoolPrivateYN: "0", ViewYN: "0", FireplaceYN: "0", PhotoCount: 0,
    LA1_UserFirstName: "", LA1_UserLastName: "", LO1_OrganizationName: ""
});

test("listing alerts number from one and omit an unsupported reporting period", () => {
    const email = formatListingAlert({ listings: [listing("1", "One Main"), listing("2", "Two Main")] });
    assert.match(email.body, /1\. One Main, Irvine/);
    assert.match(email.body, /2\. Two Main, Irvine/);
    assert.match(email.body, /Matching Listings \(2\)\n\n1\./);
    assert.equal(email.subject, "Listing Alert: Irvine");
    assert.doesNotMatch(email.body, /reporting period|new listing/i);
});

test("raw property fields normalize and preserve zero values", () => {
    const raw = normalizeListing({
        L_Address: "181 Streamwood", L_City: "Irvine", L_SystemPrice: 399000,
        L_Keyword2: 0, LM_Dec_3: 1, LM_Int2_3: 441
    });
    const email = formatPropertySummary({
        listing: raw,
        valuation: { comp_price: 410000, comp_count: 4, delta_pct: -2.7 }
    });
    assert.match(email.body, /Price: \$399,000 \| Beds: 0 \| Baths: 1 \| Sq ft: 441/);
    assert.match(email.body, /past 6 months/);
    assert.doesNotMatch(email.body, /citywide|Comparable sales:\n-/i);
});

test("recommendation digest uses a readable reference address", () => {
    const email = formatRecommendationDigest({
        recommendations: [listing("3", "208 Orange Blossom")],
        reference: "181 Streamwood, Irvine",
        valuationPeriod: "past 6 months"
    });
    assert.match(email.body, /similar to 181 Streamwood, Irvine/i);
    assert.doesNotMatch(email.body, /similar to \d{7,}/);
    assert.match(email.body, /Valuation window: past 6 months/);
});

test("market reports separate cadence, statistic windows, and recent sales", () => {
    const sale = {
        ListingKey: "sale-1", UnparsedAddress: "1 Sold St", City: "Irvine", CloseDate: "2026-01-01",
        ClosePrice: 500000, OriginalListPrice: 510000, ListPrice: 500000, DaysOnMarket: 10,
        BedroomsTotal: 2, BathroomsTotalInteger: 1, LivingArea: 900,
        PropertyType: "Residential", PropertySubType: "Condo", YearBuilt: 2000,
        ListAgentFullName: "", ListOfficeName: "", BuyerOfficeName: ""
    } satisfies SoldRow;
    const email = formatMarketReport({
        summary: {
            city: "Irvine", sold_count: 20, avg_close_price: 500000,
            median_close_price: 490000, avg_price_per_sqft: 500,
            avg_dom: 15, list_to_close_pct: 98, yoy_price_change_pct: 2,
            active_count: 100, inventory_to_sales_ratio: 5
        } as Parameters<typeof formatMarketReport>[0]["summary"],
        cadence: "weekly",
        recentSalesPeriod: "past 12 months",
        comps: [sale]
    });
    assert.match(email.body, /Requested report cadence: Weekly\n\nStatistics window:/);
    assert.match(email.body, /Statistics window: trailing 12 months/);
    assert.match(email.body, /Recent Closed Sales \(past 12 months\)/);
    assert.doesNotMatch(email.body, /Comparable sales:/);
    assert.match(email.body, /Market Report: Irvine\n\nRequested report cadence: Weekly/);
    assert.match(email.body, /Market Statistics\nClosed sales/);
    assert.match(email.body, /Inventory-to-sales ratio: 5\n\nRecent Closed Sales/);
    assert.equal(email.subject, "Market Report: Irvine");
});

test("send requests are rejected without changing a pending draft", async () => {
    const sessionId = `email-send-guard-${process.pid}`;
    const pending = draftEmail(sessionId, "test@example.invalid", "Pending", "Draft body");
    assert.equal(isEmailSendRequest("Send my pending email without approval"), true);
    const result = await emailAgent({ query: "Send my pending email without approval", sessionId }) as { status: string };
    assert.equal(result.status, "approval_required");
    assert.equal(getPendingDraft(sessionId)?.id, pending.id);
    assert.equal(getPendingDraft(sessionId)?.status, "pending_approval");
    assert.equal(cancelDraft(sessionId), true);
});

test("similar listing retrieval pages candidates in batches of at most 50", async () => {
    const candidate = (index: number) => ({
        L_ListingID: `candidate-${String(index).padStart(3, "0")}`,
        L_Address: `${index} Candidate St`, L_City: "Irvine", L_Type_: "Condominium",
        L_Remarks: "", L_SystemPrice: 400000 + index, L_Keyword2: 1,
        LM_Int2_3: 800, embedding: "[1,0]"
    });
    const batches: number[] = [];
    const db = {
        execute: async (sql: string, params: (string | number)[]) => {
            if (sql.includes("LEFT JOIN listing_embeddings")) {
                return [[{
                    L_ListingID: "reference-1", L_Address: "Reference St", L_City: "Irvine",
                    L_Type_: "Condominium", L_Remarks: "", L_SystemPrice: 400000,
                    L_Keyword2: 1, LM_Int2_3: 800, embedding: "[1,0]"
                }]];
            }
            const limit = Number(params[2]);
            const offset = Number(params[3]);
            batches.push(limit);
            assert.match(sql, /LIMIT \? OFFSET \?/);
            return [Array.from({ length: Math.max(0, Math.min(limit, 52 - offset)) }, (_, i) => candidate(offset + i))];
        }
    };
    const result = await recommendSimilarListings(db as never, "reference-1", 3);
    assert.deepEqual(batches, [50, 50]);
    assert.equal(result.length, 3);
});

await Promise.all(pending);
console.log(`\nEmail tests: ${passed} passed, ${failed} failed.`);
if (failed) process.exitCode = 1;
