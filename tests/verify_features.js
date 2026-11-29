const { db, checkDuplicateTitle } = require("../db");
const { searchMovieMeta, parseFilename, autoEnrichMovie } = require("../services/tmdb");
const { getStorageConfig, processVideoFile } = require("../services/storage");

async function runTests() {
  console.log("=== RUNNING ADYAMOVE COMPREHENSIVE VERIFICATION ===");
  let passed = 0;
  let failed = 0;

  function assert(desc, condition) {
    if (condition) {
      console.log(`[PASS] ${desc}`);
      passed++;
    } else {
      console.error(`[FAIL] ${desc}`);
      failed++;
    }
  }

  // 1. Test Filename Parser
  console.log("\n--- Testing Filename Parser ---");
  const parsed1 = parseFilename("Kantara.2022.Kannada.1080p.WEBRip.mp4");
  assert("Parsed Kantara name", parsed1.name === "Kantara");
  assert("Parsed Kantara year", parsed1.year === 2022);
  assert("Parsed Kantara language", parsed1.language === "Kannada");

  const parsed2 = parseFilename("Tears_of_Steel_2012_English_720p.mkv");
  assert("Parsed Tears of Steel name", parsed2.name.includes("Tears of Steel"));
  assert("Parsed Tears of Steel year", parsed2.year === 2012);
  assert("Parsed Tears of Steel language", parsed2.language === "English");

  // 2. Test TMDB / Open Meta Fetch
  console.log("\n--- Testing TMDB / Open Metadata Auto-Fetch ---");
  const meta = await searchMovieMeta("Kantara", 2022);
  assert("Metadata results returned", Array.isArray(meta) && meta.length > 0);
  assert("Movie title matches Kantara", meta[0]?.name.toLowerCase().includes("kantara"));
  assert("Poster URL populated", Boolean(meta[0]?.poster_url));
  assert("Genre populated", Boolean(meta[0]?.genre));

  const enriched = await autoEnrichMovie({ name: "KGF Chapter 2", year: 2022, language: "Kannada" });
  assert("Enriched movie has poster", Boolean(enriched.poster_url));
  assert("Enriched movie has genre", Boolean(enriched.genre));

  // 3. Test Duplicate Detection
  console.log("\n--- Testing Duplicate Detection ---");
  const dupCheck1 = checkDuplicateTitle("Sintel (Open Movie)", 2010);
  assert("Detected existing movie 'Sintel (Open Movie)'", Boolean(dupCheck1));

  const dupCheck2 = checkDuplicateTitle("NonExistentMovie99999", 2099);
  assert("Correctly reported non-existent movie", dupCheck2 === null);

  // 4. Test Multiple Languages in DB
  console.log("\n--- Testing Multiple Languages in DB ---");
  const testTitle = {
    name: "Test Malayalam Movie",
    type: "movie",
    language: "Malayalam",
    genre: "Drama",
    year: 2024,
    description: "Testing Malayalam language integration",
    video_url: "https://example.com/test.mp4",
  };

  const insertRes = db.prepare(`
    INSERT INTO titles (name, type, language, genre, year, description, video_url, published)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `).run(testTitle.name, testTitle.type, testTitle.language, testTitle.genre, testTitle.year, testTitle.description, testTitle.video_url);

  const insertedId = insertRes.lastInsertRowid;
  assert("Inserted Malayalam title successfully", insertedId > 0);

  const dupAfterInsert = checkDuplicateTitle("Test Malayalam Movie", 2024, "Malayalam");
  assert("Duplicate detection catches inserted Malayalam title", Boolean(dupAfterInsert));

  // 5. Test Update / Edit
  console.log("\n--- Testing Title Edit ---");
  db.prepare("UPDATE titles SET name = ?, genre = ? WHERE id = ?").run("Test Malayalam Movie (Edited)", "Comedy, Drama", insertedId);
  const updatedRow = db.prepare("SELECT name, genre FROM titles WHERE id = ?").get(insertedId);
  assert("Updated title name", updatedRow.name === "Test Malayalam Movie (Edited)");
  assert("Updated title genre", updatedRow.genre === "Comedy, Drama");

  // 6. Test Delete
  console.log("\n--- Testing Title Delete ---");
  db.prepare("DELETE FROM titles WHERE id = ?").run(insertedId);
  const deletedCheck = db.prepare("SELECT id FROM titles WHERE id = ?").get(insertedId);
  assert("Deleted title successfully", deletedCheck === undefined);

  // 7. Test Storage Configuration
  console.log("\n--- Testing Storage Config ---");
  const storageConfig = getStorageConfig();
  assert("Storage driver is defined", Boolean(storageConfig.driver));

  console.log(`\n=== RESULTS: ${passed} PASSED, ${failed} FAILED ===\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test error:", err);
  process.exit(1);
});
