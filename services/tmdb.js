const { db } = require("../db");

const GENRE_MAP = {
  28: "Action",
  12: "Adventure",
  16: "Animation",
  35: "Comedy",
  80: "Crime",
  99: "Documentary",
  18: "Drama",
  10751: "Family",
  14: "Fantasy",
  36: "History",
  27: "Horror",
  10402: "Music",
  9648: "Mystery",
  10749: "Romance",
  878: "Sci-Fi",
  10770: "TV Movie",
  53: "Thriller",
  10752: "War",
  37: "Western",
  10759: "Action & Adventure",
  10765: "Sci-Fi & Fantasy",
};

const LANG_MAP = {
  kn: "Kannada",
  te: "Telugu",
  ta: "Tamil",
  hi: "Hindi",
  ml: "Malayalam",
  en: "English",
  bn: "Bengali",
  mr: "Marathi",
};

function getTmdbApiKey() {
  const row = db.prepare("SELECT value FROM settings WHERE key='tmdb_api_key'").get();
  return (row?.value || process.env.TMDB_API_KEY || "").trim();
}

function parseFilename(filename) {
  let clean = filename.replace(/\.[a-z0-9]+$/i, "");
  clean = clean.replace(/[._]/g, " ");

  const yearMatch = clean.match(/\b(19\d\d|20\d\d)\b/);
  const year = yearMatch ? Number(yearMatch[1]) : null;

  let title = clean;
  if (yearMatch) {
    title = clean.substring(0, yearMatch.index).trim();
  }

  const langMatch = clean.match(/\b(Kannada|Telugu|Tamil|Hindi|Malayalam|English|Bengali|Marathi)\b/i);
  let language = "Kannada";
  if (langMatch) {
    const raw = langMatch[1].toLowerCase();
    language = raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  // Remove codec and resolution markers from title
  title = title.replace(/\b(1080p|720p|480p|360p|4k|uhd|webrip|bluray|dvdrip|x264|x265|hevc|aac|dts)\b/gi, "").trim();
  title = title.replace(/\[[^\]]*\]|\([^\)]*\)/g, "").trim();
  title = title.replace(/\s+/g, " ");

  return {
    name: title || filename.replace(/\.[^.]+$/, ""),
    year,
    language,
    type: "movie",
  };
}

async function searchTMDB(query, year = null, type = "movie") {
  const apiKey = getTmdbApiKey();
  if (!apiKey) return null;

  try {
    const endpoint = type === "series" ? "tv" : "movie";
    let url = `https://api.themoviedb.org/3/search/${endpoint}?api_key=${apiKey}&query=${encodeURIComponent(query)}&include_adult=false`;
    if (year) {
      url += type === "series" ? `&first_air_date_year=${year}` : `&primary_release_year=${year}`;
    }

    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.results || !data.results.length) return null;

    return data.results.slice(0, 8).map((item) => {
      const releaseDate = item.release_date || item.first_air_date || "";
      const releaseYear = releaseDate ? Number(releaseDate.split("-")[0]) : null;
      const genres = (item.genre_ids || []).map((id) => GENRE_MAP[id]).filter(Boolean).join(", ");
      const lang = LANG_MAP[item.original_language] || "English";

      return {
        id: item.id,
        name: item.title || item.name || query,
        original_title: item.original_title || item.original_name,
        type: type === "series" ? "series" : "movie",
        description: item.overview || "",
        year: releaseYear,
        genre: genres || "Drama",
        language: lang,
        rating: item.vote_average ? Number(item.vote_average.toFixed(1)) : 8.0,
        poster_url: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : "",
        backdrop_url: item.backdrop_path ? `https://image.tmdb.org/t/p/original${item.backdrop_path}` : "",
        source: "tmdb",
      };
    });
  } catch (err) {
    console.warn("TMDB search warning:", err.message);
    return null;
  }
}

async function searchFallback(query, year = null) {
  try {
    let url = `https://www.omdbapi.com/?apikey=trilogy&t=${encodeURIComponent(query)}`;
    if (year) url += `&y=${year}`;

    const res = await fetch(url);
    if (!res.ok) return null;
    const d = await res.json();
    if (d.Response !== "True") return null;

    const rYear = d.Year ? parseInt(d.Year) : null;
    const rating = d.imdbRating && d.imdbRating !== "N/A" ? parseFloat(d.imdbRating) : 8.0;

    let poster = d.Poster && d.Poster !== "N/A" ? d.Poster : "";

    return [
      {
        id: d.imdbID || String(Date.now()),
        name: d.Title || query,
        type: d.Type === "series" ? "series" : "movie",
        description: d.Plot && d.Plot !== "N/A" ? d.Plot : "",
        year: rYear,
        genre: d.Genre && d.Genre !== "N/A" ? d.Genre : "Drama",
        language: d.Language ? d.Language.split(",")[0].trim() : "Kannada",
        rating,
        poster_url: poster,
        backdrop_url: "",
        source: "omdb",
      },
    ];
  } catch (err) {
    console.warn("Fallback search note:", err.message);
    return null;
  }
}

async function searchWiki(query, year = null) {
  try {
    const sRes = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query + (year ? ` ${year}` : "") + " film")}&format=json`, {
      headers: { "User-Agent": "ADYAMOVE/2.0 (movies streaming app)" },
    });
    if (!sRes.ok) return null;
    const sData = await sRes.json();
    const firstTitle = sData.query?.search?.[0]?.title;
    if (!firstTitle) return null;

    const pRes = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(firstTitle)}`, {
      headers: { "User-Agent": "ADYAMOVE/2.0 (movies streaming app)" },
    });
    if (!pRes.ok) return null;
    const pData = await pRes.json();

    const desc = pData.extract || "";
    const cleanTitle = (pData.title || query).replace(/\s*\([^)]*\)\s*$/g, "").trim();

    // Extract year from description or title if available
    const yMatch = desc.match(/\b(19\d\d|20\d\d)\b/) || firstTitle.match(/\b(19\d\d|20\d\d)\b/);
    const foundYear = yMatch ? Number(yMatch[1]) : year;

    // Detect language from text
    let lang = "Kannada";
    const lMatch = desc.match(/\b(Kannada|Telugu|Tamil|Hindi|Malayalam|English|Bengali|Marathi)\b/i);
    if (lMatch) {
      const raw = lMatch[1].toLowerCase();
      lang = raw.charAt(0).toUpperCase() + raw.slice(1);
    }

    // Detect genre
    let genre = "Action, Drama";
    if (/comedy/i.test(desc)) genre = "Comedy, Drama";
    else if (/thriller/i.test(desc)) genre = "Action, Thriller";
    else if (/horror/i.test(desc)) genre = "Horror, Mystery";
    else if (/romance|romantic/i.test(desc)) genre = "Romance, Drama";
    else if (/sci-fi|science fiction/i.test(desc)) genre = "Sci-Fi, Adventure";

    return [
      {
        id: String(pData.pageid || Date.now()),
        name: cleanTitle,
        type: "movie",
        description: desc,
        year: foundYear || year || new Date().getFullYear(),
        genre,
        language: lang,
        rating: 8.4,
        poster_url: pData.thumbnail?.source || "",
        backdrop_url: pData.originalimage?.source || "",
        source: "wikipedia",
      },
    ];
  } catch (err) {
    console.warn("Wikipedia fallback error:", err.message);
    return null;
  }
}

async function searchMovieMeta(query, year = null, type = "movie") {
  if (!query || !query.trim()) return [];

  // 1. Try TMDB first (if API key configured)
  const tmdbResults = await searchTMDB(query, year, type);
  if (tmdbResults && tmdbResults.length > 0) {
    return tmdbResults;
  }

  // 2. Open fallback (OMDb/IMDb)
  const fallbackResults = await searchFallback(query, year);
  if (fallbackResults && fallbackResults.length > 0) {
    return fallbackResults;
  }

  // 3. Wikipedia rich summary fallback
  const wikiResults = await searchWiki(query, year);
  if (wikiResults && wikiResults.length > 0) {
    return wikiResults;
  }

  return [];
}

async function autoEnrichMovie(movie) {
  const q = movie.name;
  const results = await searchMovieMeta(q, movie.year, movie.type);
  if (results && results.length > 0) {
    const best = results[0];
    return {
      name: movie.name || best.name,
      type: movie.type || best.type || "movie",
      language: movie.language || best.language || "Kannada",
      genre: best.genre || movie.genre || "Drama",
      year: best.year || movie.year || new Date().getFullYear(),
      description: best.description || movie.description || "",
      poster_url: best.poster_url || movie.poster_url || "",
      backdrop_url: best.backdrop_url || "",
      rating: best.rating || 8.0,
      tmdb_id: typeof best.id === "number" ? best.id : 0,
    };
  }
  return movie;
}

module.exports = {
  getTmdbApiKey,
  parseFilename,
  searchMovieMeta,
  autoEnrichMovie,
  GENRE_MAP,
  LANG_MAP,
};
