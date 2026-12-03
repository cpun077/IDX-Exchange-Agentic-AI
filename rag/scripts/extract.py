#!/usr/bin/env python3
"""Deterministic offline PDF chunk extraction using PyMuPDF."""
from __future__ import annotations
import argparse, hashlib, json, re
from pathlib import Path
import pymupdf

EXTRACTOR_VERSION = "2026-11-19-table-v4"
# These patterns validate table columns; field names are deliberately stricter than descriptions.
FIELD = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
TYPE = re.compile(r"^[A-Za-z][A-Za-z0-9 _(),/.+-]*(?: Enum)?$")
NUMERIC_META = re.compile(r"^\d+(?:\.\d+)?$")
# PyMuPDF may expose a type cell as a candidate field when a table row has blank leading cells.
KNOWN_TYPES = ("String", "Boolean", "Decimal", "Double", "Int32", "Int64", "Integer", "Date", "DateTime", "DateTimeOffset", "Time", "Enum", "VARCHAR", "INT", "BIGINT", "DOUBLE", "TEXT", "LONGTEXT", "MEDIUMTEXT")
SOLD_FIELDS = {"ListingKey", "ClosePrice", "CloseDate", "OriginalListPrice", "ListPrice", "DaysOnMarket", "PropertyType", "PropertySubType", "LivingArea", "LotSizeAcres", "LotSizeSquareFeet", "BedroomsTotal", "BathroomsTotalInteger", "YearBuilt", "City", "PostalCode", "Latitude", "Longitude", "UnparsedAddress", "ListAgentFirstName", "ListAgentLastName", "ListAgentFullName", "BuyerAgentFirstName", "BuyerAgentLastName", "ListOfficeName", "BuyerOfficeName", "PoolPrivateYN", "ViewYN", "FireplaceYN", "NewConstructionYN", "GarageSpaces", "AssociationFee", "SubdivisionName", "HighSchoolDistrict", "ListingContractDate", "PurchaseContractDate"}

def tidy(value: object) -> str:
    return re.sub(r"\s+", " ", str(value or "").replace("\u00a0", " ")).strip()

def description(value: str) -> str:
    return re.sub(r"rets\s+property\s*\.\s*L\s+ListingID\s+_+\s*_*", "rets_property.L_ListingID", tidy(value), flags=re.I)

def primer_text(section: str, text: str) -> str:
    text = tidy(text)
    if section.startswith("3. List Price vs. Close Price"):
        text = text.replace(
            "ListPrice What the seller wants Marketing price; reflects seller expectations and agent strategy The true transaction value; use this for price trend analysis ClosePrice What the market will pay",
            "ListPrice What the seller wants Marketing price; reflects seller expectations and agent strategy ClosePrice What the market will pay The true transaction value; use this for price trend analysis")
    if section.startswith("6. Listings Dataset vs. Sold Dataset") and "completed a transaction" not in text:
        text = text.replace("Sold dataset Properties that completed a", "Sold dataset Properties that completed a transaction")
    return text

def field_name(value: str) -> str:
    # These repairs are for source-PDF line wrapping, not semantic renaming.
    original = tidy(value)
    value = original.replace("_ _", "")
    compact = re.sub(r"[\s_]", "", value)
    return {"LMDMPLatitude": "LMD_MP_Latitude", "LMDMPLongitude": "LMD_MP_Longitude",
            "LRemarks": "L_Remarks", "LPhotos": "L_Photos", "ListAgentDirectPho": "ListAgentDirectPhone",
            "LO1OrganizationNa": "LO1_OrganizationName", "LO1OrganizationName": "LO1_OrganizationName",
            "XGeocodeSource": "X_GeocodeSource", "XLocation": "X_Location", "BathroomsTotalInte": "BathroomsTotalInteger",
            "AssociationAmeniti": "AssociationAmenities",
            "ModificationTimest": "ModificationTimestamp", "ModificationTimestamp": "ModificationTimestamp", "ModificationTimestampamp": "ModificationTimestamp",
            "BuyerAgentFirstNam": "BuyerAgentFirstName", "ListingContractDat": "ListingContractDate",
            "PurchaseContractDa": "PurchaseContractDate"}.get(compact, original)

def schema_description(field: str, value: str) -> str:
    value = description(value)
    if field == "L_Type_" and value.endswith("—"):
        value += " indexed"
    if field == "PurchaseContractDate" and "Key Join Pattern" in value:
        value = value.split("Key Join Pattern", 1)[0].rstrip()
    if field == "L_ListingID" and value.endswith("joins to"):
        value += " california_sold.ListingKey"
    return value

def fail(path: Path, page: int, message: str) -> None:
    raise ValueError(f"{path.name}: page {page}: {message}")

def stable_id(source: str, page: int, section: str, field: str | None, text: str) -> str:
    raw = json.dumps([source, page, section, field, text], ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()[:24]

def table_rows(page: pymupdf.Page, path: Path) -> list[list[str]]:
    # The default detector handles ruled tables; text strategy handles the irregular Trestle pages.
    tables = []
    for kwargs in ({}, {"strategy": "text"}):
        try:
            finder = page.find_tables(**kwargs)
            tables = getattr(finder, "tables", finder)
        except TypeError:
            continue
        if tables:
            break
    if not tables:
        fail(path, page.number + 1, "no table detected")
    rows = []
    for table in tables:
        rows.extend([[tidy(cell) for cell in row] for row in table.extract()])
    return rows

def field_row(row: list[str]) -> tuple[str, str, str] | None:
    cells = [field_name(cell) if i == 0 else tidy(cell) for i, cell in enumerate(row)]
    # Some PDF tables begin each row with empty layout cells, so remove only leading blanks.
    while cells and not cells[0]:
        cells.pop(0)
    if not cells:
        return None
    cells[0] = field_name(cells[0])
    if " InKey" in cells[0]:
        cells[0] = cells[0].split(" InKey", 1)[0]
    if len(cells) < 3 or not FIELD.fullmatch(cells[0]) or cells[0] in KNOWN_TYPES or cells[0] in {"indexed", "ne", "me", "e", "te", "ger", "es", "amp", "X"}:
        return None
    if not TYPE.fullmatch(cells[1]) or cells[1] in {"Field", "Type", "Description"}:
        return None
    # Column 3 is an optional size/precision value; it is metadata, not part of the description.
    tail = cells[2:]
    while tail and NUMERIC_META.fullmatch(tail[0]):
        tail.pop(0)
    return (cells[0], cells[1], tidy(" ".join(tail))) if tail else None

def text_rows(page: pymupdf.Page) -> list[tuple[str, str, str]]:
    # This fallback recovers rows that table detection misses, but only with a nearby known type.
    lines = [tidy(line) for line in page.get_text("text").splitlines() if tidy(line)]
    rows = []
    for index, field in enumerate(lines):
        field = field_name(field)
        if not FIELD.fullmatch(field) or field in KNOWN_TYPES or field in {"Property", "Field", "Fields", "Description", "Type", "indexed", "ne", "me", "e", "te", "ger", "es", "amp"}:
            continue
        type_index = next((i for i in range(index + 1, min(index + 4, len(lines)))
                           if any(lines[i].lower().startswith(t.lower()) for t in KNOWN_TYPES)), None)
        if type_index is None:
            continue
        tail = lines[type_index + 1:]
        while tail and NUMERIC_META.fullmatch(tail[0]):
            tail.pop(0)
        description_text = []
        for value in tail:
            if FIELD.fullmatch(value) and any(any(v.lower().startswith(t.lower()) for t in KNOWN_TYPES) for v in tail[len(description_text) + 1:len(description_text) + 4]):
                break
            description_text.append(value)
        if description_text:
            rows.append((field, lines[type_index], tidy(" ".join(description_text))))
    return rows

def schema_chunks(path: Path) -> list[dict]:
    doc = pymupdf.open(path)
    chunks = []
    section = "rets_property"
    page_counts = {}
    for page in doc:
        page_count = 0
        for row in table_rows(page, path):
            if len(row) < 3 or row[0].lower() in {"column", "field"}: continue
            parsed = field_row(row)
            if not parsed: continue
            field, data_type, desc = parsed
            # ListingKey is the unambiguous boundary between the two schema tables.
            if field == "ListingKey" or field.lower().startswith("california_sold"):
                section = "california_sold"
            chunks.append({"source": path.name, "page": page.number + 1, "section": section,
                           "field": field, "dataType": data_type,
                           "text": f"{field} ({data_type}): {schema_description(field, desc)}"})
            page_count += 1
        page_counts[page.number + 1] = page_count
        existing = {c["field"] for c in chunks if c["page"] == page.number + 1}
        for field, data_type, desc in text_rows(page):
            if field in existing:
                continue
            section_name = "california_sold" if field == "ListingKey" or section == "california_sold" else section
            chunks.append({"source": path.name, "page": page.number + 1, "section": section_name,
                           "field": field, "dataType": data_type,
                           "text": f"{field} ({data_type}): {schema_description(field, desc)}"})
            existing.add(field)
            page_counts[page.number + 1] += 1
    required = {"L_ListingID", "L_Keyword2", "L_City"}
    present = {c["field"] for c in chunks}
    for page in doc:
        lines = [tidy(x) for x in page.get_text("text").splitlines()]
        for index, line in enumerate(lines):
            match = re.match(r"^(L_ListingID|L_Keyword2|L_City)\s*$", line)
            if not match or match.group(1) in present:
                continue
            following = [value for value in lines[index + 1:index + 5] if value]
            if len(following) < 2 or not TYPE.fullmatch(following[0]):
                continue
            field, data_type, desc = match.group(1), following[0], following[1]
            chunks.append({"source": path.name, "page": page.number + 1, "section": "rets_property",
                           "field": field, "dataType": data_type,
                           "text": f"{field} ({data_type}): {schema_description(field, desc)}"})
            present.add(field)
    missing = required - present
    if missing:
        raise ValueError(f"{path.name}: missing required fields: {', '.join(sorted(missing))}")
    if any(count == 0 for count in page_counts.values()):
        missing = [str(page) for page, count in page_counts.items() if count == 0]
        raise ValueError(f"{path.name}: content-bearing pages without fields: {', '.join(missing)}")
    return chunks

def trestle_chunks(path: Path) -> list[dict]:
    chunks = []
    page_counts = {}
    for page in pymupdf.open(path):
        # Page 36 is join guidance/footer material, not a field table.
        if page.number == 35:
            continue
        page_count = 0
        for row in table_rows(page, path):
            if len(row) < 2 or row[0].lower() in {"field", "name"}: continue
            parsed = field_row(row)
            if not parsed: continue
            field, data_type, desc = parsed
            if field in {"X_GeocodeSource", "X_Location"}:
                desc = field
            chunks.append({"source": path.name, "page": page.number + 1, "section": "Property",
                           "field": field, "dataType": data_type,
                           "text": f"{field} ({data_type}): {description(desc)}"})
            page_count += 1
        page_counts[page.number + 1] = page_count
        existing = {c["field"] for c in chunks if c["page"] == page.number + 1}
        for field, data_type, desc in text_rows(page):
            if field in existing:
                continue
            chunks.append({"source": path.name, "page": page.number + 1, "section": "Property",
                           "field": field, "dataType": data_type,
                           "text": f"{field} ({data_type}): {description(desc)}"})
            existing.add(field)
            page_counts[page.number + 1] += 1
    missing = [str(page) for page, count in page_counts.items() if count == 0]
    if missing:
        raise ValueError(f"{path.name}: content-bearing pages without fields: {', '.join(missing)}")
    return chunks

def primer_chunks(path: Path) -> list[dict]:
    chunks, current, section, start_page = [], [], "Primer", 1
    workflow = "10. The Analytics Workflow"
    workflow_steps = {"1. Raw API Data", "2. Python Cleaning", "3. Structured Datasets", "4. Tableau Dashboards"}
    heading = re.compile(r"^(?:\d+\.\s+.+|What Is .+\?|Stage \d+ .+|Key Data Fields .+|Analyst Note|Why This Matters for Analysis)$")
    for page in pymupdf.open(path):
        blocks = page.get_text("blocks", sort=True)
        for raw in "\n".join(block[4] for block in blocks).splitlines():
            line = tidy(raw)
            if not line or line.startswith(("Confidential", "IDX Exchange |", "Summer 2026")) or re.match(r"^(Page \d+ of \d+|\d+/\d+/\d+)", line): continue
            workflow_tail = None
            if section == workflow or section.startswith(workflow + " /") or section in workflow_steps:
                match = re.match(r"^([1-4]\.\s+(?:Raw API Data|Python Cleaning|Structured Datasets|Tableau Dashboards))(?:\s+)(.*)$", line)
                if match:
                    line, workflow_tail = match.groups()
            if heading.match(line):
                if current: chunks.append({"source": path.name, "page": start_page, "section": section, "text": primer_text(section, " ".join(current))})
                if re.match(r"^[1-4]\.\s+(?:Raw API Data|Python Cleaning|Structured Datasets|Tableau Dashboards)", line) and (section == workflow or section.startswith(workflow + " /") or section in workflow_steps):
                    section = line
                elif re.match(r"^\d+\.\s+", line):
                    section = line
                else:
                    parent = section.split(" / ", 1)[0]
                    section = f"{parent} / {line}" if parent != "Primer" else line
                start_page, current = page.number + 1, [line]
                if workflow_tail:
                    current.append(workflow_tail)
            elif current or section != "Primer" or line.startswith(("Real Estate Data Analyst Primer", "Understanding MLS Data", "For analysts with data experience")):
                current.append(line)
        # Flush at page boundaries so a continuation never inherits the previous page number.
        if current:
            chunks.append({"source": path.name, "page": start_page, "section": section, "text": primer_text(section, " ".join(current))})
            current, start_page = [], page.number + 2
    if current: chunks.append({"source": path.name, "page": start_page, "section": section, "text": primer_text(section, " ".join(current))})
    return [c for c in chunks if len(c["text"]) >= 35]

def extract(path: Path) -> list[dict]:
    if "primer" in path.name: return primer_chunks(path)
    if "trestle" in path.name: return trestle_chunks(path)
    return schema_chunks(path)

def validate(chunks: list[dict]) -> None:
    # Fail loudly: silently dropping or deduplicating malformed source rows hides extraction errors.
    ids = [c.get("id") for c in chunks]
    if len(ids) != len(set(ids)): raise ValueError("duplicate chunk IDs")
    fields = [(c["source"], c["section"], c.get("field")) for c in chunks if c.get("field")]
    duplicates = sorted({key for key in fields if fields.count(key) > 1})
    if duplicates:
        detail = [{"key": key, "pages": [c["page"] for c in chunks if (c["source"], c["section"], c.get("field")) == key]} for key in duplicates]
        raise ValueError(f"duplicate fields within sections: {detail}")
    for c in chunks:
        if not c.get("source") or not c.get("page") or not c.get("text"): raise ValueError(f"missing metadata: {c}")
        if c["source"] != "real_estate_primer.pdf" and not (FIELD.fullmatch(c.get("field", "")) and c.get("dataType")):
            raise ValueError(f"malformed field chunk: {c}")

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--docs", type=Path, default=Path("rag/docs")); parser.add_argument("--output", type=Path, default=Path("rag/cache/chunks.json")); parser.add_argument("--force", action="store_true")
    args = parser.parse_args(); old = json.loads(args.output.read_text()) if args.output.exists() else {}
    # Cache reuse requires both the same extractor logic and unchanged source bytes.
    reusable = old.get("extractorVersion") == EXTRACTOR_VERSION and not args.force
    result = {"extractorVersion": EXTRACTOR_VERSION, "documents": {}, "chunks": []}
    for path in sorted(args.docs.glob("*.pdf")):
        digest = hashlib.sha256(path.read_bytes()).hexdigest(); result["documents"][path.name] = {"sha256": digest}
        extracted = [c for c in old.get("chunks", []) if c["source"] == path.name] if reusable and old.get("documents", {}).get(path.name, {}).get("sha256") == digest else extract(path)
        for c in extracted: c["id"] = stable_id(c["source"], c["page"], c["section"], c.get("field"), c["text"])
        result["chunks"].extend(extracted)

    validate(result["chunks"]); args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    counts, pages = {}, {}
    for c in result["chunks"]:
        counts[c["source"]] = counts.get(c["source"], 0) + 1
        pages.setdefault(c["source"], {})[str(c["page"])] = pages.setdefault(c["source"], {}).get(str(c["page"]), 0) + 1
    print(json.dumps({"chunks": len(result["chunks"]), "byDocument": counts,
                      "byPage": pages, "cacheReused": reusable}, indent=2))

if __name__ == "__main__": main()
