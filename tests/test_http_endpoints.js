const express = require("express");
const path = require("path");
const viewerRouter = require("../routes/viewer");
const adminRouter = require("../routes/admin");

const app = express();
app.use(express.json());
app.use(viewerRouter);
app.use(adminRouter);

const PORT = 3399;
const server = app.listen(PORT, async () => {
  console.log(`Test server running on port ${PORT}`);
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

  try {
    // 1. Health check
    const r1 = await fetch(`http://localhost:${PORT}/api/health`);
    const d1 = await r1.json();
    assert("Health check returns ok", d1.ok === true);

    // 2. Admin Login
    const r2 = await fetch(`http://localhost:${PORT}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "adyamove9845" }),
    });
    const d2 = await r2.json();
    assert("Admin login returns valid JWT token", Boolean(d2.token));
    const token = d2.token;

    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // 3. Check Duplicate Endpoint
    const r3 = await fetch(`http://localhost:${PORT}/api/admin/titles/check-duplicate?name=Sintel%20(Open%20Movie)&year=2010`, {
      headers: authHeaders,
    });
    const d3 = await r3.json();
    assert("Duplicate check catches Sintel", d3.isDuplicate === true);

    // 4. TMDB / Meta Search Endpoint
    const r4 = await fetch(`http://localhost:${PORT}/api/admin/tmdb/search?query=Kantara&year=2022`, {
      headers: authHeaders,
    });
    const d4 = await r4.json();
    assert("TMDB search returns Kantara results", Array.isArray(d4.results) && d4.results.length > 0);

    // 5. Single Title Creation (with Malayalam language)
    const r5 = await fetch(`http://localhost:${PORT}/api/admin/titles`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Manjummel Boys",
        type: "movie",
        language: "Malayalam",
        year: 2024,
        genre: "Survival, Thriller",
        video_url: "https://example.com/stream.mp4",
        poster_url: "https://example.com/poster.jpg",
        description: "Survival thriller film based on a real rescue mission.",
        rating: 8.6,
      }),
    });
    const d5 = await r5.json();
    assert("Created Malayalam title successfully", d5.ok === true && d5.id > 0);
    const createdId = d5.id;

    // 6. Duplicate Detection on re-insert
    const r6 = await fetch(`http://localhost:${PORT}/api/admin/titles`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Manjummel Boys",
        type: "movie",
        language: "Malayalam",
        year: 2024,
        video_url: "https://example.com/stream.mp4",
      }),
    });
    assert("Duplicate insert correctly blocked with 409 Conflict", r6.status === 409);

    // 7. Bulk Import Endpoint
    const r7 = await fetch(`http://localhost:${PORT}/api/admin/titles/bulk-import`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        titles: [
          {
            name: "Tears of Steel",
            type: "movie",
            language: "English",
            year: 2012,
            genre: "Sci-Fi",
            video_url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
            poster_url: "https://example.com/tears.jpg",
          },
          {
            name: "Cosmos Laundromat",
            type: "movie",
            language: "Multi-Audio",
            year: 2015,
            genre: "Animation",
            video_url: "https://example.com/cosmos.mp4",
            poster_url: "https://example.com/cosmos.jpg",
          },
        ],
        auto_tmdb: false,
      }),
    });
    const d7 = await r7.json();
    assert("Bulk import inserted multiple titles", d7.importedCount >= 1);

    // 8. Edit Title Endpoint
    const r8 = await fetch(`http://localhost:${PORT}/api/admin/titles/${createdId}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Manjummel Boys (Superhit)",
        rating: 8.9,
      }),
    });
    const d8 = await r8.json();
    assert("Edited title successfully", d8.ok === true && d8.title.name.includes("Superhit"));

    // 9. Admin Settings Endpoint
    const r9 = await fetch(`http://localhost:${PORT}/api/admin/settings`, {
      headers: authHeaders,
    });
    const d9 = await r9.json();
    assert("Settings endpoint returned supported languages", d9.supported_languages.includes("Malayalam"));

    // 10. Delete Title Endpoint
    const r10 = await fetch(`http://localhost:${PORT}/api/admin/titles/${createdId}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    const d10 = await r10.json();
    assert("Deleted title successfully", d10.ok === true);

    // Clean up bulk imported test titles
    const tearTitle = d7.titles?.find((t) => t.name === "Tears of Steel");
    if (tearTitle?.id) {
      await fetch(`http://localhost:${PORT}/api/admin/titles/${tearTitle.id}`, { method: "DELETE", headers: authHeaders });
    }
    const cosmosTitle = d7.titles?.find((t) => t.name === "Cosmos Laundromat");
    if (cosmosTitle?.id) {
      await fetch(`http://localhost:${PORT}/api/admin/titles/${cosmosTitle.id}`, { method: "DELETE", headers: authHeaders });
    }

    console.log(`\n=== HTTP TEST SUITE RESULTS: ${passed} PASSED, ${failed} FAILED ===\n`);
  } catch (err) {
    console.error("Test execution error:", err);
    failed++;
  } finally {
    server.close(() => {
      console.log("Test server closed.");
      process.exit(failed > 0 ? 1 : 0);
    });
  }
});
