import type { ListingRow, SoldRow } from "../../skills/property-search/scripts/query_db.js";
import type { getCityMarketSummary } from "../../skills/property-search/scripts/market_stats.js";

type Email = { subject: string; body: string };
type Listing = Omit<Partial<ListingRow>, "price" | "beds" | "baths" | "sqft" | "type"> & {
  price?: number | null;
  beds?: number | null;
  baths?: number | null;
  sqft?: number | null;
  type?: string | null;
  L_SystemPrice?: number | null;
  L_Keyword2?: number | null;
  LM_Dec_3?: number | null;
  LM_Int2_3?: number | null;
  L_Type_?: string | null;
  remarks?: string | null;
  score?: number | null;
  photoUrls?: string[] | null;
  photos?: string[] | null;
  valuation?: { comp_price?: number | null; comp_count?: number | null; delta_pct?: number | null } | null;
};
type Valuation = { comp_price: number | null; comp_count: number; delta_pct: number | null };
type MarketSummary = Awaited<ReturnType<typeof getCityMarketSummary>> & {
  sold_count?: number | null;
  avg_close_price?: number | null;
  avg_price_per_sqft?: number | null;
  avg_dom?: number | null;
  list_to_close_pct?: number | null;
};

const value = (input: unknown, suffix = "") => input == null || input === "" ? "Not available" : `${input}${suffix}`;
const money = (input: unknown) => typeof input === "number" && Number.isFinite(input)
  ? input.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
  : "Not available";
const listingName = (listing: Listing) => [listing.L_Address, listing.L_City].filter(Boolean).join(", ") || "Property";
const numeric = (input: unknown): number | null => input == null || input === "" || !Number.isFinite(Number(input)) ? null : Number(input);

// maps raw MLS property fields to the listing fields used by email formatting
export function normalizeListing(listing: Listing): Listing {
  return {
    ...listing,
    price: numeric(listing.price ?? listing.L_SystemPrice),
    beds: numeric(listing.beds ?? listing.L_Keyword2),
    baths: numeric(listing.baths ?? listing.LM_Dec_3),
    sqft: numeric(listing.sqft ?? listing.LM_Int2_3),
    type: listing.type ?? listing.L_Type_,
  };
}

// formats listing details and photo links as plain text
function listingLines(listing: Listing, index: number): string[] {
  const price = listing.price ?? listing.L_SystemPrice;
  const type = listing.type ?? listing.L_Type_;
  const lines = [
    `${index}. ${listingName(listing)}`,
    `   Price: ${money(price)} | Beds: ${value(listing.beds)} | Baths: ${value(listing.baths)} | Sq ft: ${value(listing.sqft)}`,
  ];
  if (type) lines.push(`   Type: ${type}`);
  if (listing.status) lines.push(`   Status: ${listing.status}`);
  if (listing.DaysOnMarket != null) lines.push(`   Days on market: ${listing.DaysOnMarket}`);
  if (listing.AssociationFee != null) lines.push(`   Association fee: ${money(listing.AssociationFee)}`);
  if (listing.remarks) lines.push(`   Details: ${listing.remarks}`);
  const photos = listing.photoUrls ?? listing.photos ?? [];
  if (photos.length) lines.push(`   Photos: ${photos.join(", ")}`);
  return lines;
}

// formats up to 50 comparable sales or reports when none were supplied
function compLines(comps: SoldRow[], heading = "Comparable sales"): string[] {
  if (!comps.length) return [`${heading}: No sale records were provided.`];
  return [`${heading}:`, ...comps.slice(0, 50).map(comp =>
    `- ${value(comp.UnparsedAddress)} (${value(comp.City)}), closed ${value(comp.CloseDate)} at ${money(comp.ClosePrice)}; ${value(comp.BedroomsTotal)} beds, ${value(comp.BathroomsTotalInteger)} baths, ${value(comp.LivingArea)} sq ft.`)];
}

// formats matching listings as an email alert
export function formatListingAlert(input: {
  listings: ListingRow[];
  city?: string | null;
  filters?: Record<string, unknown>;
}): Email {
  const listings = input.listings.slice(0, 50);
  const scope = input.city || listings.find(item => item.L_City)?.L_City || "requested area";
  const blocks = [
    `Listing Alert for ${scope}`,
    listings.length ? `Matching Listings (${listings.length}${input.listings.length > 50 ? " of more than 50" : ""})` : "No matching listings were provided.",
    ...listings.map((listing, index) => listingLines(listing, index + 1).join("\n")),
  ];
  return { subject: `Listing Alert: ${scope}`, body: blocks.join("\n\n") };
}

// formats market statistics and comparable sales for a stated period and area
export function formatMarketReport(input: {
  summary: MarketSummary;
  cadence?: string | null;
  recentSalesPeriod: string;
  comps?: SoldRow[];
}): Email {
  const summary = input.summary;
  const city = summary.city || "Unspecified area";
  const recentSales = input.comps?.length
    ? compLines(input.comps, "Recent closed sales").slice(1)
    : ["No recent closed sales were provided."];
  const sections = [
    `Market Report: ${city}`,
    input.cadence && `Requested report cadence: ${input.cadence[0].toUpperCase()}${input.cadence.slice(1)}`,
    `Statistics window: trailing 12 months for closed-sale metrics; year-over-year compares the latest 12 months with the prior 12 months. Active inventory is current. Geographic scope: ${city}.`,
    [
      "Market Statistics",
      `Closed sales: ${value(summary.sold_count)}`,
      `Average close price: ${money(summary.avg_close_price)}`,
      `Median close price: ${money(summary.median_close_price)}`,
      `Average price per sq ft: ${money(summary.avg_price_per_sqft)}`,
      `Average days on market: ${value(summary.avg_dom)}`,
      `List-to-close ratio: ${value(summary.list_to_close_pct, "%")}`,
      `Year-over-year price change: ${value(summary.yoy_price_change_pct, "%")}`,
    ].join("\n"),
    [
      "Current Inventory",
      `Active listings: ${value(summary.active_count)}`,
      `Inventory-to-sales ratio: ${value(summary.inventory_to_sales_ratio)}`,
    ].join("\n"),
    [
      `Recent Closed Sales (${input.recentSalesPeriod})`,
      ...recentSales,
    ].join("\n"),
  ].filter((section): section is string => Boolean(section));
  return { subject: `Market Report: ${city}`, body: sections.join("\n\n") };
}

// formats one property's details and comparable sale evidence
export function formatPropertySummary(input: {
  listing: Listing;
  valuation?: Valuation | null;
}): Email {
  const listing = input.listing;
  const city = listing.L_City || "Unspecified area";
  const body = [
    `Property Summary: ${listingName(listing)}`,
    `Geographic scope: ${city}.`,
    listingLines(listing, 1).join("\n"),
    valuationLines(input.valuation, "Property valuation uses comparable sales from the past 6 months.").join("\n"),
  ].join("\n\n");
  return { subject: `Property Summary: ${listingName(listing)}`, body };
}

// formats recommended properties with similarity and valuation details
export function formatRecommendationDigest(input: {
  recommendations: Listing[];
  reference?: string | null;
  valuationPeriod?: string | null;
}): Email {
  const recommendations = input.recommendations.slice(0, 50);
  const scope = recommendations[0]?.L_City || "Not specified";
  const sections = [
    `Property Recommendations${input.reference ? ` Similar to ${input.reference}` : ""}`,
    `Valuation window: ${input.valuationPeriod || "Not provided"}. Geographic scope: ${scope}.`,
    recommendations.length ? `Recommended Properties (${recommendations.length}${input.recommendations.length > 50 ? " of more than 50" : ""})` : "No recommendations were provided.",
    ...recommendations.map((listing, index) => [
      ...listingLines(listing, index + 1),
      ...(listing.score == null ? [] : [`   Similarity score: ${listing.score}`]),
      ...(listing.valuation ? [`   Comparable estimate: ${money(listing.valuation.comp_price)}; comp count: ${value(listing.valuation.comp_count)}; asking-price difference: ${value(listing.valuation.delta_pct, "%")}`] : []),
    ].join("\n")),
  ];
  return { subject: `Property Recommendations: ${scope}`, body: sections.join("\n\n") };
}

// formats one property's comp-based estimate or states when there is not enough evidence
function valuationLines(valuation: Valuation | null | undefined, description: string): string[] {
  if (!valuation || valuation.comp_count === 0 || valuation.comp_price == null) {
    return [description, "Comparable valuation: Not available; there is insufficient matching sale evidence."];
  }
  return [
    description,
    `Comparable estimate: ${money(valuation.comp_price)} from ${valuation.comp_count} matching sales; asking-price difference: ${value(valuation.delta_pct, "%")}.`,
  ];
}
