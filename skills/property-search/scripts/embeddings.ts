import OpenAI from "openai";
import { createHash } from "node:crypto";
import type { Pool, Connection, RowDataPacket } from "mysql2/promise";

const client = new OpenAI();
const MODEL = "text-embedding-3-small", BATCH = 500;
type Database = Pool | Connection;

interface Listing extends RowDataPacket {
    L_ListingID: string;
    L_City: string;
    L_Type_: string;
    L_Remarks: string | null;
    L_SystemPrice: number;
    L_Keyword2: number;
    LM_Int2_3: number;
}

const listingText = (l: Listing) => [l.L_Type_, l.L_City, l.L_Remarks].filter(Boolean).join(" ");
const parseEmbedding = (v: any): number[] => typeof v === "string" ? JSON.parse(v) : v;
const normalize = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 8000);

export function cosineSimilarity(a: number[], b: number[]) {
    if (!a.length || a.length !== b.length) throw new Error("Embedding dimension mismatch");
    const dot = a.reduce((s, x, i) => s + x * b[i], 0);
    const norm = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    const denominator = norm(a) * norm(b);
    if (!denominator) throw new Error("Zero-norm embedding");
    return dot / denominator;
}

export async function embed(text: string) {
    const res = await client.embeddings.create({ model: MODEL, input: normalize(text) });
    return res.data[0].embedding;
}

export async function embedListing(listing: Listing) {
    const text = listingText(listing);
    return { id: listing.L_ListingID, text, vector: await embed(text) };
}

export async function embedAllListings(db: Database) {
    await db.execute(`CREATE TABLE IF NOT EXISTS listing_embeddings (
    listing_id VARCHAR(255) PRIMARY KEY, embedding JSON NOT NULL, content_hash CHAR(64) NOT NULL
  )`);

    let lastId = "", embedded = 0, skipped = 0;
    while (true) {
        const [rows] = await db.execute<Listing[]>(`
      SELECT L_ListingID, L_City, L_Type_, L_Remarks FROM rets_property
      WHERE L_ListingID > ? AND L_Status = 'Active'
      ORDER BY L_ListingID LIMIT ${BATCH}`, [lastId]);
        if (!rows.length) break;
        lastId = rows.at(-1)!.L_ListingID;

        const pending: { id: string; text: string; hash: string }[] = [];
        for (const l of rows) {
            const text = listingText(l);
            if (!text.trim()) continue;
            const hash = createHash("sha256").update(text).digest("hex");
            const [existing] = await db.execute<RowDataPacket[]>(
                "SELECT content_hash FROM listing_embeddings WHERE listing_id = ?", [l.L_ListingID]);
            if (existing[0]?.content_hash === hash) { skipped++; continue; }
            pending.push({ id: l.L_ListingID, text: normalize(text), hash });
        }

        if (pending.length) {
            const res = await client.embeddings.create({ model: MODEL, input: pending.map(p => p.text) });
            for (const item of res.data) {
                const p = pending[item.index];
                await db.execute(`INSERT INTO listing_embeddings (listing_id, embedding, content_hash)
          VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE
          embedding = VALUES(embedding), content_hash = VALUES(content_hash)`,
                    [p.id, JSON.stringify(item.embedding), p.hash]);
                embedded++;
            }
        }
        console.log(`Through ${lastId} | Embedded: ${embedded} | Skipped: ${skipped}`);
    }
    console.log(`Done! Embedded ${embedded}, skipped ${skipped}`);
}

export async function semanticSearch(
    db: Database,
    query: string,
    city?: string,
    topK = 10,
    queryVector?: number[]
) {
    const vector = queryVector ?? await embed(query);
    const [rows] = await db.execute<RowDataPacket[]>(`
    SELECT r.L_ListingID, r.L_Address, r.L_City, r.L_SystemPrice,
      r.L_Keyword2 AS beds, r.LM_Dec_3 AS baths, r.LM_Int2_3 AS sqft,
      r.L_Type_, r.View, r.PoolPrivateYN,
      LEFT(r.L_Remarks, 300) AS remarks, e.embedding
    FROM rets_property r JOIN listing_embeddings e ON r.L_ListingID = e.listing_id
    WHERE r.L_Status = 'Active' AND (? IS NULL OR r.L_City = ?)`,
        [city ?? null, city ?? null]);

    return rows.map(({ embedding, ...listing }) => ({
        ...listing, score: cosineSimilarity(vector, parseEmbedding(embedding))
    })).sort((a, b) => b.score - a.score).slice(0, topK);
}

export function calcSimilarityScore(target: Listing, candidate: Listing, a: number[], b: number[]) {
    let score = 0;
    const price = Math.abs(Number(target.L_SystemPrice) - Number(candidate.L_SystemPrice));
    const sqft = Math.abs(Number(target.LM_Int2_3) - Number(candidate.LM_Int2_3));
    score += price < 50_000 ? 20 : price < 150_000 ? 12 : price < 300_000 ? 5 : 0;
    score += Number(target.L_Keyword2) === Number(candidate.L_Keyword2) ? 15 : 0;
    score += target.L_City === candidate.L_City ? 15 : 0;
    score += sqft < 300 ? 10 : sqft < 700 ? 5 : 0;
    return Math.round((score + cosineSimilarity(a, b) * 40) * 100) / 100;
}

export async function validateWithComps(db: Database, city: string, sqft: number, price: number) {
    if (!city.trim() || sqft <= 0 || price <= 0 || !Number.isFinite(sqft + price))
        throw new Error("Invalid city, sqft or price");

    const [rows] = await db.execute<RowDataPacket[]>(`
    SELECT AVG(ClosePrice / NULLIF(LivingArea, 0)) AS avg_ppsf, COUNT(*) AS comp_count
    FROM california_sold WHERE City = ? AND PropertyType = 'Residential'
      AND LivingArea BETWEEN ? AND ?
      AND CloseDate >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)
      AND ClosePrice > 0 AND LivingArea > 0`, [city, sqft * 0.8, sqft * 1.2]);

    const count = Number(rows[0].comp_count), ppsf = Number(rows[0].avg_ppsf);
    const compPrice = count && ppsf > 0 ? ppsf * sqft : null;
    return {
        comp_price: compPrice === null ? null : Math.round(compPrice),
        list_price: price, comp_count: count,
        delta_pct: compPrice === null ? null : Math.round(((price - compPrice) / compPrice) * 1000) / 10
    };
}

export async function referenceLookup(db: Database, reference: string) {
    const [targets] = await db.execute<(Listing & { embedding: unknown })[]>(`
        SELECT r.*, e.embedding
        FROM rets_property r
        LEFT JOIN listing_embeddings e ON e.listing_id = r.L_ListingID
        WHERE r.L_ListingID = ?
            OR LOWER(REPLACE(REPLACE(r.L_Address, '.', ''), ',', '')) LIKE ?
        ORDER BY (r.L_ListingID = ?) DESC
        LIMIT 2
    `, [
        reference,
        `%${reference.toLowerCase().replace(/[.,]/g, "").trim().replace(/\s+/g, "%")}%`,
        reference
    ]);

    if (!targets.length) throw new Error("Listing not found");

    if (String(targets[0].L_ListingID) === reference) {
        return targets[0];
    }

    if (targets.length > 1) throw new Error("Ambiguous listing");

    return targets[0];
}

export async function recommendSimilarListings(
    db: Database,
    reference: string,
    limit = 5,
    resolvedTarget?: Awaited<ReturnType<typeof referenceLookup>>
) {
    const target = resolvedTarget ?? await referenceLookup(db, reference);
    const candidates: (Listing & { embedding: unknown })[] = [];
    let offset = 0;
    while (true) {
        const [batch] = await db.execute<(Listing & { embedding: unknown })[]>(`
        SELECT r.*, e.embedding FROM rets_property r
        JOIN listing_embeddings e ON e.listing_id = r.L_ListingID
        WHERE r.L_Status = 'Active' AND r.L_City = ? AND r.L_ListingID <> ?
        ORDER BY r.L_ListingID
        LIMIT ? OFFSET ?
        `, [target.L_City, target.L_ListingID, 50, offset]);
        candidates.push(...batch);
        if (batch.length < 50) break;
        offset += batch.length;
    }

    return candidates.map(c => ({
        L_ListingID: c.L_ListingID,
        L_Address: c.L_Address,
        L_City: c.L_City,
        L_SystemPrice: c.L_SystemPrice,
        beds: c.L_Keyword2,
        sqft: c.LM_Int2_3,
        score: calcSimilarityScore(target, c, parseEmbedding(target.embedding), parseEmbedding(c.embedding))
    })).sort((a, b) => b.score - a.score).slice(0, limit);
}

