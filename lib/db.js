import Database from "better-sqlite3";

export function initializeDatabase(dbPath) {
  const db = new Database(dbPath);

  db.exec(`
  CREATE TABLE IF NOT EXISTS rental_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_url TEXT,
    source_site TEXT,
    raw_text TEXT,
    title TEXT,
    city TEXT,
    district TEXT,
    bizcircle TEXT,
    community TEXT,
    address TEXT,
    rent_monthly INTEGER,
    area_sqm REAL,
    layout TEXT,
    floor TEXT,
    orientation TEXT,
    deposit_rule TEXT,
    utilities_type TEXT,
    metro_station TEXT,
    metro_distance_text TEXT,
    has_elevator INTEGER,
    is_agency INTEGER,
    is_sublet INTEGER,
    risk_tags TEXT,
    good_tags TEXT,
    missing_info TEXT,
    score INTEGER,
    decision TEXT,
    analysis TEXT,
    source_type TEXT DEFAULT 'manual',
    status TEXT DEFAULT '待筛选',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS company_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  `);

  const candidateColumns = db.prepare("PRAGMA table_info(rental_candidates)").all();
  const candidateColumnNames = new Set(candidateColumns.map((item) => item.name));
  if (!candidateColumnNames.has("source_type")) {
    db.exec("ALTER TABLE rental_candidates ADD COLUMN source_type TEXT DEFAULT 'manual'");
  }
  if (!candidateColumnNames.has("source_site")) {
    db.exec("ALTER TABLE rental_candidates ADD COLUMN source_site TEXT");
  }

  return db;
}

export function insertCandidate(db, item) {
  const stmt = db.prepare(`
    INSERT INTO rental_candidates (
      source_url,
      source_site,
      raw_text,
      title,
      city,
      district,
      bizcircle,
      community,
      address,
      rent_monthly,
      area_sqm,
      layout,
      floor,
      orientation,
      deposit_rule,
      utilities_type,
      metro_station,
      metro_distance_text,
      has_elevator,
      is_agency,
      is_sublet,
      risk_tags,
      good_tags,
      missing_info,
      score,
      decision,
      analysis,
      source_type,
      status
    ) VALUES (
      @sourceUrl,
      @sourceSite,
      @rawText,
      @title,
      @city,
      @district,
      @bizcircle,
      @community,
      @address,
      @rentMonthly,
      @areaSqm,
      @layout,
      @floor,
      @orientation,
      @depositRule,
      @utilitiesType,
      @metroStation,
      @metroDistanceText,
      @hasElevator,
      @isAgency,
      @isSublet,
      @riskTags,
      @goodTags,
      @missingInfo,
      @score,
      @decision,
      @analysis,
      @sourceType,
      @status
    )
  `);

  const result = stmt.run({
    sourceUrl: item.sourceUrl || null,
    sourceSite: item.sourceSite || null,
    rawText: item.rawText || "",
    title: item.title || "未命名房源",
    city: item.city || "深圳",
    district: item.district || null,
    bizcircle: item.bizcircle || null,
    community: item.community || null,
    address: item.address || null,
    rentMonthly: item.rentMonthly ?? null,
    areaSqm: item.areaSqm ?? null,
    layout: item.layout || null,
    floor: item.floor || null,
    orientation: item.orientation || null,
    depositRule: item.depositRule || null,
    utilitiesType: item.utilitiesType || null,
    metroStation: item.metroStation || null,
    metroDistanceText: item.metroDistanceText || null,
    hasElevator: item.hasElevator == null ? null : Number(Boolean(item.hasElevator)),
    isAgency: item.isAgency == null ? null : Number(Boolean(item.isAgency)),
    isSublet: item.isSublet == null ? null : Number(Boolean(item.isSublet)),
    riskTags: JSON.stringify(item.riskTags || []),
    goodTags: JSON.stringify(item.goodTags || []),
    missingInfo: JSON.stringify(item.missingInfo || []),
    score: item.score ?? 0,
    decision: item.decision || "谨慎",
    analysis: item.analysis || "",
    sourceType: item.sourceType || "manual",
    status: item.status || "待筛选"
  });

  return result.lastInsertRowid;
}

export function normalizeCandidate(row) {
  return {
    id: row.id,
    sourceUrl: row.source_url,
    sourceSite: row.source_site || null,
    rawText: row.raw_text,
    title: row.title,
    city: row.city,
    district: row.district,
    bizcircle: row.bizcircle,
    community: row.community,
    address: row.address,
    rentMonthly: row.rent_monthly,
    areaSqm: row.area_sqm,
    layout: row.layout,
    floor: row.floor,
    orientation: row.orientation,
    depositRule: row.deposit_rule,
    utilitiesType: row.utilities_type,
    metroStation: row.metro_station,
    metroDistanceText: row.metro_distance_text,
    hasElevator: row.has_elevator == null ? null : Boolean(row.has_elevator),
    isAgency: row.is_agency == null ? null : Boolean(row.is_agency),
    isSublet: row.is_sublet == null ? null : Boolean(row.is_sublet),
    riskTags: JSON.parse(row.risk_tags || "[]"),
    goodTags: JSON.parse(row.good_tags || "[]"),
    missingInfo: JSON.parse(row.missing_info || "[]"),
    score: row.score,
    decision: row.decision,
    analysis: row.analysis,
    sourceType: row.source_type || "manual",
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function listRentalCandidates(db) {
  const rows = db.prepare("SELECT * FROM rental_candidates ORDER BY id DESC").all();
  return rows.map(normalizeCandidate);
}

export function listCompanyLocations(db) {
  return db
    .prepare("SELECT id, name, address, created_at FROM company_locations ORDER BY id DESC")
    .all();
}

export function insertCompanyLocation(db, name, address) {
  return db.prepare("INSERT INTO company_locations (name, address) VALUES (?, ?)").run(name, address);
}

export function deleteCompanyLocation(db, id) {
  return db.prepare("DELETE FROM company_locations WHERE id = ?").run(id);
}

export function updateRentalCandidateStatus(db, id, status) {
  return db.prepare(
    "UPDATE rental_candidates SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(status, id);
}

export function updateRentalCandidateSourceSite(db, id, sourceSite) {
  return db.prepare(
    "UPDATE rental_candidates SET source_site = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(sourceSite || null, id);
}

export function deleteRentalCandidate(db, id) {
  return db.prepare("DELETE FROM rental_candidates WHERE id = ?").run(id);
}

export function findRentalCandidateBySourceUrl(db, sourceUrl) {
  if (!sourceUrl) return null;
  const row = db
    .prepare("SELECT * FROM rental_candidates WHERE source_url = ? ORDER BY id DESC LIMIT 1")
    .get(sourceUrl);
  return row ? normalizeCandidate(row) : null;
}
