import { createHash } from "node:crypto";
import type { Pool, Connection, RowDataPacket } from "mysql2/promise";
import { cosineSimilarity, embed } from "./embeddings.js";
import fs from "node:fs/promises";

type Database = Pool | Connection;
type Chunk = { id: string; text: string; source: string; page: number; section?: string; field?: string };
type SessionUsage = { chunks: number; tokens: number };

const MAX_TOP_K = 20, MAX_SESSION_CHUNKS = 50, MAX_SESSION_TOKENS = 12_000;
const sessionUsage = new Map<string, SessionUsage>();

const parseEmbedding = (value: unknown): number[] => typeof value === "string" ? JSON.parse(value) : value as number[];
const limitTopK = (n: number) => Math.max(1, Math.min(Number.isFinite(n) ? Math.trunc(n) : 4, MAX_TOP_K));
const estimateTokens = (text: string) => Math.ceil(text.length / 4);
const queryWords = (text: string) => text.toLowerCase().match(/[a-z][a-z0-9_]+/g) ?? [];

/** Reset the cumulative retrieval budget for one conversation. */
export function resetRagSession(sessionId = "default") { sessionUsage.delete(sessionId); }

/** Offline indexing: embed extracted chunks and reuse unchanged rows. */
export async function indexDocumentEmbeddings(db: Database, cachePath = "rag/cache/chunks.json") {
  const cache = JSON.parse(await fs.readFile(cachePath, "utf8")) as { chunks: Chunk[] };

  // Document embeddings use their own table so they cannot mix with listing embeddings.
  await db.execute(`CREATE TABLE IF NOT EXISTS document_embeddings (
    chunk_id VARCHAR(64) PRIMARY KEY, text TEXT NOT NULL, source VARCHAR(255) NOT NULL,
    page INT NOT NULL, section_name VARCHAR(255), field_name VARCHAR(255),
    embedding JSON NOT NULL, content_hash CHAR(64) NOT NULL
  )`);
  for (const chunk of cache.chunks) {
    // Hashing the chunk text avoids an API call when the extracted content is unchanged.
    const hash = createHash("sha256").update(chunk.text).digest("hex");
    const [rows] = await db.execute<RowDataPacket[]>("SELECT content_hash FROM document_embeddings WHERE chunk_id = ?", [chunk.id]);
    if (rows[0]?.content_hash === hash) continue;
    const vector = await embed(chunk.text);
    await db.execute(`INSERT INTO document_embeddings
      (chunk_id,text,source,page,section_name,field_name,embedding,content_hash) VALUES (?,?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE text=VALUES(text),source=VALUES(source),page=VALUES(page),section_name=VALUES(section_name),field_name=VALUES(field_name),embedding=VALUES(embedding),content_hash=VALUES(content_hash)`,
      [chunk.id, chunk.text, chunk.source, chunk.page, chunk.section ?? null, chunk.field ?? null, JSON.stringify(vector), hash]);
  }
}

/** Retrieve grounded evidence; answer generation remains with the calling agent. */
export async function ragSearch(db: Database, query: string, topK = 4, sessionId = "default") {
  if (!query.trim()) throw new Error("Query is required");

  const budget = sessionUsage.get(sessionId) ?? { chunks: 0, tokens: 0 };
  if (budget.chunks >= MAX_SESSION_CHUNKS || budget.tokens >= MAX_SESSION_TOKENS) return [];

  // The query is embedded only after the session budget check.
  const vector = await embed(query);
  // Stable SQL ordering preserves predictable output before ranking or enumeration.
  const [rows] = await db.execute<RowDataPacket[]>("SELECT chunk_id, text, source, page, section_name, field_name, embedding FROM document_embeddings ORDER BY source, page, chunk_id");
  const fieldTerms = query.match(/\b[A-Za-z][A-Za-z0-9_]{2,}\b/g) ?? [];
  const queryWordSet = new Set(queryWords(query));

  // Exact section requests return the complete documented table, not topK.
  const sections = new Set(rows.map(row => String(row.section_name ?? "")).filter(Boolean));
  const requestedSection = [...sections].find(section =>
    queryWordSet.has(section.toLowerCase()) || query.toLowerCase().includes(section.toLowerCase()));
  const enumerate = /\b(columns?|fields?)\b/i.test(query) && Boolean(requestedSection);

  if (enumerate) {
    const results = rows.filter(row => row.section_name === requestedSection).map(({ embedding, ...row }) => ({ ...row, score: 1 }));
    const selected = results.slice(0, Math.min(results.length, MAX_SESSION_CHUNKS - budget.chunks));
    const selectedTokens = selected.reduce((sum, row) => sum + estimateTokens(String((row as RowDataPacket).text)), 0);

    sessionUsage.set(sessionId, { chunks: budget.chunks + selected.length, tokens: budget.tokens + selectedTokens });
    return selected;
  }

  // Semantic similarity is supplemented by exact field and lexical matches for MLS questions.
  const ranked = rows.map(({ embedding, ...row }) => {
    const field = String(row.field_name ?? "");
    const exact = fieldTerms.some(term => term.toLowerCase() === field.toLowerCase());
    const lexical = queryWords(String(row.text)).filter(word => queryWordSet.has(word)).length;
    return { ...row, score: cosineSimilarity(vector, parseEmbedding(embedding)) + (exact ? 2 : 0) + lexical * 0.05 };
  }).sort((a, b) => b.score - a.score).slice(0, Math.min(limitTopK(topK), MAX_SESSION_CHUNKS - budget.chunks));

  // Keep the response within the remaining approximate token budget.
  let remaining = MAX_SESSION_TOKENS - budget.tokens;
  const results = ranked.filter(row => {
    const tokens = estimateTokens(String((row as RowDataPacket).text));
    if (tokens > remaining) return false;
    remaining -= tokens;
    return true;
  });

  const selectedTokens = results.reduce((sum, row) => sum + estimateTokens(String((row as RowDataPacket).text)), 0);
  sessionUsage.set(sessionId, { chunks: budget.chunks + results.length, tokens: budget.tokens + selectedTokens });

  return results;
}
