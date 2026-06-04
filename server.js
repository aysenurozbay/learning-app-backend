const express = require("express");
const multer = require("multer");
const pdf = require("pdf-parse");

const app = express();

const upload = multer({
  storage: multer.memoryStorage(),
});

/**
 * =========================
 * CLEAN TEXT
 * =========================
 */
function cleanText(text) {
  return text
    .replace(/\r/g, "")
    .replace(/[•]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * =========================
 * SPLIT LINES
 * =========================
 */
function getLines(text) {
  return text.split("\n").map(cleanText).filter(Boolean);
}

/**
 * =========================
 * ENTRY SCORE (CORE INTELLIGENCE)
 * =========================
 */
function getEntryScore(line) {
  let score = 0;

  if (line.includes("=")) score += 4;
  if (line.includes(":")) score += 2;

  if (/^\d+\./.test(line)) score += 1;

  if (line.includes("http") || line.includes("www")) score -= 6;

  const left = line.split(/[=:]/)[0] || "";

  const wordCount = left.trim().split(" ").length;

  if (wordCount <= 6) score += 2;
  else if (wordCount > 10) score -= 3;

  if (left.length > 60) score -= 2;
  if (left.length < 2) score -= 3;

  // dictionary noise detection
  if (
    line.toLowerCase().includes("sözlükte") ||
    line.toLowerCase().includes("kelimelerin") ||
    line.toLowerCase().includes("tanımlama") ||
    line.toLowerCase().includes("www.")
  ) {
    score -= 5;
  }

  return score;
}

/**
 * =========================
 * VALID ENTRY CHECK
 * =========================
 */
function isValidEntry(line) {
  return getEntryScore(line) >= 4;
}

/**
 * =========================
 * MERGE BROKEN LINES
 * =========================
 */
function mergeBrokenLines(lines) {
  const result = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    if (!isValidEntry(line)) continue;

    let combined = line;

    let j = i + 1;

    while (
      j < lines.length &&
      !isValidEntry(lines[j]) &&
      lines[j].length < 80
    ) {
      combined += " " + lines[j];
      j++;
    }

    result.push(combined);
    i = j - 1;
  }

  return result;
}

/**
 * =========================
 * PARSE ENTRY
 * =========================
 */
function parseEntry(line) {
  const delimiter = line.includes("=") ? "=" : line.includes(":") ? ":" : null;

  if (!delimiter) return null;

  const [left, right] = line.split(delimiter);

  if (!left || !right) return null;

  const word = left
    .replace(/^\d+\./, "")
    .trim()
    .toLowerCase();

  if (!word) return null;

  let meanings = [];
  let antonyms = [];

  const antonymMatch = right.match(/zıt\s*anl\.?\s*=?\s*(.*)/i);

  let cleanRight = right;

  if (antonymMatch) {
    antonyms = antonymMatch[1]
      .split(/[;,/]/)
      .map((x) => x.trim())
      .filter(Boolean);

    cleanRight = right.replace(antonymMatch[0], "");
  }

  meanings = cleanRight
    .split(/[;,/]/)
    .map((x) => x.trim())
    .filter(Boolean);

  return {
    id: word.replace(/\s+/g, "_"),
    word,
    type: word.includes(" ") ? "phrase" : "word",
    meanings,
    antonyms,
  };
}

/**
 * =========================
 * CONFIDENCE SCORING (VERY IMPORTANT)
 * =========================
 */
function calculateConfidence(entry, rawLine) {
  let score = 0.5; // base

  if (entry.word.length > 2) score += 0.1;
  if (entry.meanings.length >= 1) score += 0.2;
  if (entry.meanings.length > 3) score -= 0.1;

  if (rawLine.includes("=")) score += 0.1;

  if (entry.word.split(" ").length <= 6) score += 0.1;

  // noise penalty
  if (rawLine.length > 120) score -= 0.2;

  if (entry.word.match(/^\d/)) score -= 0.1;

  return Math.max(0, Math.min(1, score));
}

/**
 * =========================
 * NORMALIZER + QA LAYER
 * =========================
 */
function normalize(entries) {
  const map = new Map();

  for (const e of entries) {
    if (!e || !e.word) continue;

    const confidence = e._confidence || 0;

    if (!map.has(e.word)) {
      map.set(e.word, {
        id: e.id,
        word: e.word,
        type: e.type,
        meanings: [],
        antonyms: new Set(),
        tags: [],
        level: null,
        confidence: confidence,
        valid: confidence >= 0.6,
      });
    }

    const item = map.get(e.word);

    e.meanings.forEach((m) => {
      item.meanings.push({
        definition: m,
        synonyms: [],
        examples: [],
      });
    });

    e.antonyms.forEach((a) => item.antonyms.add(a));

    // confidence merge
    item.confidence = (item.confidence + confidence) / 2;
  }

  return Array.from(map.values()).map((w) => ({
    ...w,
    antonyms: Array.from(w.antonyms),
  }));
}

/**
 * =========================
 * MAIN PIPELINE
 * =========================
 */
async function parsePDF(buffer) {
  const data = await pdf(buffer);

  const lines = getLines(data.text);

  const merged = mergeBrokenLines(lines);

  const parsed = [];

  for (const line of merged) {
    const entry = parseEntry(line);

    if (!entry) continue;

    entry._confidence = calculateConfidence(entry, line);

    parsed.push(entry);
  }

  const words = normalize(parsed);

  return {
    version: 2,
    total: words.length,
    stats: {
      valid: words.filter((w) => w.valid).length,
      lowConfidence: words.filter((w) => w.confidence < 0.6).length,
    },
    words,
  };
}

/**
 * =========================
 * API
 * =========================
 */
app.post("/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "PDF required" });
    }

    const result = await parsePDF(req.file.buffer);

    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: "parse_failed",
      message: err.message,
    });
  }
});

app.listen(3000, () => {
  console.log("V7 PRO Parser running 🚀");
});
