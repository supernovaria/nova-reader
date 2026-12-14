(async function () {
  // ── State ──
  let words = [];
  let paragraphStarts = []; // indices into words[] where paragraphs begin
  let currentIndex = 0;
  let playing = false;
  let timer = null;
  let settings = {};
  let rampWordsRemaining = 0; // countdown for ramp-up after unpause
  let progressAnimFrame = null; // for smooth progress bar
  let parenStack = [];          // stack of open paren/bracket/brace characters
  let paragraphTypes = [];      // "heading-N", "paragraph", "blockquote", "list-ul", "list-ol", "hr" per paragraph
  let headings = [];            // { paraIndex, wordIndex, level, text } for ToC
  let wordFormats = [];         // { bold, italic, code, strike } per word
  let imageAtWord = {};         // wordIndex → { src, alt } for image placeholders
  let hyphenContinuation = [];  // "-" or "/" if word continues a split compound, false otherwise
  let wordIsCitation = [];      // true if token is part of a skippable citation
  let wordStrippedCitation = []; // cleaned token text if an attached citation was stripped, else null
  let wordIsPairedDash = [];    // true if an em/en-dash has a matching partner in the same sentence
  let pausedAtTime = 0;        // timestamp of last pause (for dynamic ramp-up)
  let currentRampFraction = 0.5; // dynamically set on each resume

  // Target speed ramp (logistic S-curve)
  let targetRampActive = false;   // toggled with W key
  let targetRampStartWpm = 0;     // WPM when ramp started/resumed
  let targetRampWordsPlayed = 0;  // words played since ramp (re)started
  let targetRampTotalWords = 0;   // total words over which to ramp

  // ── Load ──
  settings = await loadSettings();
  applyTheme();

  const stored = await new Promise((resolve) => {
    chrome.storage.local.get(["rsvpText", "rsvpBlocks", "rsvpLinkUrls"], (r) => resolve(r));
  });
  const text = stored.rsvpText || "";
  const blocks = stored.rsvpBlocks || null;
  const linkUrls = Array.isArray(stored.rsvpLinkUrls) ? stored.rsvpLinkUrls : [];
  let linkCursor = 0; // advances across blocks as  markers are consumed

  if (!text) {
    document.getElementById("start-overlay").querySelector("h2").textContent =
      "No text loaded";
    return;
  }

  // ── Citation detection patterns (declared before parseText) ──
  const NON_AUTHOR_WORDS = new Set([
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december",
    "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
    "spring", "summer", "fall", "autumn", "winter",
    "q1", "q2", "q3", "q4", "fy", "cy", "h1", "h2",
    "since", "until", "before", "after", "during", "around", "circa", "about",
    "from", "through", "between", "within", "over", "under", "by", "in", "on",
    "at", "of", "to", "for", "with", "as", "or", "and", "but", "not", "no",
    "the", "a", "an", "this", "that", "these", "those", "it", "its", "they",
    "their", "we", "our", "he", "she", "his", "her", "you", "your",
    "updated", "revised", "published", "accessed", "retrieved", "copyright",
    "version", "ver", "v", "edition", "ed", "release", "draft", "dated",
    "figure", "fig", "figs", "table", "tab", "tabs", "section", "sec", "secs",
    "chapter", "ch", "chap", "part", "step", "equation", "eq", "eqs",
    "theorem", "thm", "lemma", "proposition", "prop", "definition", "def",
    "corollary", "box", "appendix", "app", "listing", "algorithm", "alg",
    "example", "ex", "item", "case", "rule", "model", "phase", "stage",
    "level", "grade", "type", "group", "class", "volume", "vol", "issue",
    "number", "num", "page", "pages", "p", "pp", "line", "lines", "slide",
    "day", "days", "week", "weeks", "month", "months", "year", "years",
    "age", "size", "rank", "tier", "round", "trial", "experiment", "exp",
    "study", "test", "task", "prompt", "sample", "run", "epoch", "layer",
    "head", "block", "unit", "node", "room", "floor", "building", "route",
    "highway", "exit", "gate", "track", "platform", "channel", "episode",
    "season", "act", "scene", "book", "verse", "psalm", "panel", "chart",
    "graph", "map", "plate", "note", "footnote", "fn", "ref", "refs",
    "series", "set", "batch", "cohort", "wave", "cycle", "period", "era",
  ]);

  const AUTHOR_PARTICLES = new Set([
    "and", "&", "et", "al", "al.",
    "de", "del", "della", "di", "da", "du", "des", "la", "le", "les",
    "van", "von", "der", "den", "ter", "ten", "te", "zu", "zur", "af", "av",
    "of", "the", "for",
  ]);

  const SIGNAL_PREFIX_RE = /^(?:(?:for\s+(?:a\s+)?(?:review|overview|example|discussion|instance|details|more),?\s*)?(?:see\s+also|see|cf\.|e\.g\.?,?|i\.e\.?,?|compare|following|adapted\s+from|cited\s+in|reviewed\s+in|discussed\s+in|as\s+in|esp\.|notably|inter\s+alia|but\s+see|contra|after)\s+)+/i;

  const YEAR_PART_RE = /^(?:(?:1[5-9]\d{2}|20\d{2})[a-z]?(?:\s*[-–—]\s*(?:1[5-9]\d{2}|20\d{2})[a-z]?)?(?:\s*,\s*(?:(?:1[5-9]\d{2}|20\d{2})[a-z]?|[a-z]))*|n\.d\.|in\s+press|forthcoming|to\s+appear|submitted|unpublished)(?:\s*[,:]\s*(?:(?:pp?\.?|pages?|ch(?:ap)?\.?|sec(?:t)?\.?|§+|fig\.?|table|eq\.?|vol\.?|no\.?|para\.?|fn\.?)\s*)?[\dA-Za-z–—\-.,\s]{1,20})?$/i;

  const ABBREV_END_RE = /(?:^|[\s(])(?:e\.g|i\.e|et\s+al|al|dr|mr|mrs|ms|prof|vs|etc|fig|figs|eq|eqs|sec|ch|chap|pp?|no|vol|st|jr|sr|inc|ltd|co|approx|cf|viz|ca)\.?$/i;

  parseText(text, blocks);

  // ── UI refs ──
  const wordBefore = document.getElementById("word-before");
  const wordOrp = document.getElementById("word-orp");
  const wordAfter = document.getElementById("word-after");
  const focusLineTop = document.getElementById("focus-line-top");
  const focusLineBottom = document.getElementById("focus-line-bottom");
  const wordContainer = document.getElementById("word-container");
  const wpmDisplay = document.getElementById("wpm-display");
  const wordCounter = document.getElementById("word-counter");
  const progressBar = document.getElementById("progress-bar");
  const pauseIndicator = document.getElementById("pause-indicator");
  const contextBefore = document.getElementById("context-before");
  const contextAfter = document.getElementById("context-after");
  const startOverlay = document.getElementById("start-overlay");
  const btnPause = document.getElementById("btn-pause");
  const btnSkipCitations = document.getElementById("btn-skip-citations");
  const tocOverlay = document.getElementById("toc-overlay");
  const tocList = document.getElementById("toc-list");
  const imageOverlay = document.getElementById("image-overlay");
  const imageDisplay = document.getElementById("image-display");
  const imageCaption = document.getElementById("image-caption");

  function updateWordCountInfo() {
    let count = words.length;
    if (settings.skipCitations) {
      count = 0;
      for (let i = 0; i < words.length; i++) {
        if (!wordIsCitation[i]) count++;
      }
    }
    const skipped = words.length - count;
    const extra = settings.skipCitations && skipped > 0 ? ` (${skipped} citation words skipped)` : "";
    document.getElementById("word-count-info").textContent =
      `${count} words \u2022 ~${Math.round(count / (settings.wpm || 300))} min at ${settings.wpm} WPM${extra}`;
  }

  function updateSkipCitationsUI() {
    const on = !!settings.skipCitations;
    if (btnSkipCitations) {
      btnSkipCitations.classList.toggle("active", on);
      btnSkipCitations.setAttribute("aria-pressed", String(on));
      btnSkipCitations.title = on ? "Skip citations: ON (C)" : "Skip citations: OFF (C)";
    }
    if (fulltextPanel) {
      fulltextPanel.classList.toggle("skip-citations-on", on);
    }
    updateWordCountInfo();
  }

  function getDisplayedWord(index) {
    if (settings.skipCitations && wordStrippedCitation[index] !== null && wordStrippedCitation[index] !== undefined) {
      return wordStrippedCitation[index];
    }
    return words[index] || "";
  }

  function nextReadableIndex(from) {
    let idx = from;
    if (settings.skipCitations) {
      while (idx < words.length && wordIsCitation[idx]) idx++;
    }
    return idx;
  }

  function prevReadableIndex(from) {
    let idx = from;
    if (settings.skipCitations) {
      while (idx > 0 && wordIsCitation[idx]) idx--;
    }
    return idx;
  }

  updateWpmDisplay();
  updateWordCountInfo();

  // ── Text parsing ──
  function parseText(raw, structuredBlocks) {
    words = [];
    paragraphStarts = [];
    paragraphTypes = [];
    headings = [];
    wordFormats = [];
    hyphenContinuation = [];
    wordIsCitation = [];
    wordStrippedCitation = [];
    linkCursor = 0;

    imageAtWord = {};

    const pushTokenized = (tokText) => {
      const { tokens, formats, continuations, isCitation, strippedText } = tokenizeMarkdown(tokText);
      words.push(...tokens);
      wordFormats.push(...formats);
      hyphenContinuation.push(...continuations);
      wordIsCitation.push(...isCitation);
      wordStrippedCitation.push(...strippedText);
    };

    if (structuredBlocks && structuredBlocks.length > 0) {
      // Use structured block data from page extraction
      for (const block of structuredBlocks) {
        // Handle image blocks
        if (block.type === "image") {
          paragraphStarts.push(words.length);
          paragraphTypes.push("image");
          imageAtWord[words.length] = { src: block.src, alt: block.alt || "" };
          words.push("\u{1F5BC}"); // 🖼 placeholder
          wordFormats.push({ bold: false, italic: false, code: false, strike: false });
          hyphenContinuation.push(false);
          wordIsCitation.push(false);
          wordStrippedCitation.push(null);
          continue;
        }

        const trimmed = block.text.trim();
        if (!trimmed) continue;
        paragraphStarts.push(words.length);
        if (block.type === "heading") {
          paragraphTypes.push("heading-" + block.level);
          headings.push({ paraIndex: paragraphStarts.length - 1, wordIndex: words.length, level: block.level, text: trimmed });
        } else {
          paragraphTypes.push("paragraph");
        }
        pushTokenized(trimmed);
      }
    } else {
      // Plain text / markdown — split into lines, group into paragraphs
      const lines = raw.split(/\n/);
      let group = [];

      const flushGroup = () => {
        if (group.length === 0) return;
        const text = group.join(" ").trim();
        if (!text) { group = []; return; }
        paragraphStarts.push(words.length);
        const isHead = isLikelyHeading(text);
        paragraphTypes.push(isHead ? "heading-2" : "paragraph");
        if (isHead) {
          headings.push({ paraIndex: paragraphStarts.length - 1, wordIndex: words.length, level: 2, text });
        }
        pushTokenized(text);
        group = [];
      };

      for (const rawLine of lines) {
        const line = rawLine.trimEnd();

        // Blank line → flush
        if (!line.trim()) { flushGroup(); continue; }

        // Horizontal rule
        if (/^(\s*[-*_]\s*){3,}$/.test(line.trim())) {
          flushGroup();
          // skip — just acts as a separator
          continue;
        }

        // Markdown heading
        const hMatch = line.match(/^(#{1,6})\s+(.*)/);
        if (hMatch) {
          flushGroup();
          const level = hMatch[1].length;
          const text = hMatch[2].replace(/\s+#+\s*$/, "").trim(); // strip trailing #s
          if (!text) continue;
          paragraphStarts.push(words.length);
          paragraphTypes.push("heading-" + level);
          headings.push({ paraIndex: paragraphStarts.length - 1, wordIndex: words.length, level, text });
          pushTokenized(text);
          continue;
        }

        // Blockquote
        if (line.match(/^\s*>\s*/)) {
          flushGroup();
          const text = line.replace(/^\s*>\s*/, "").trim();
          if (!text) continue;
          paragraphStarts.push(words.length);
          paragraphTypes.push("blockquote");
          pushTokenized(text);
          continue;
        }

        // Unordered list
        if (line.match(/^\s*[-*+]\s+/)) {
          flushGroup();
          const text = line.replace(/^\s*[-*+]\s+/, "").trim();
          if (!text) continue;
          paragraphStarts.push(words.length);
          paragraphTypes.push("list-ul");
          pushTokenized(text);
          continue;
        }

        // Ordered list
        if (line.match(/^\s*\d+[.)]\s+/)) {
          flushGroup();
          const text = line.replace(/^\s*\d+[.)]\s+/, "").trim();
          if (!text) continue;
          paragraphStarts.push(words.length);
          paragraphTypes.push("list-ol");
          pushTokenized(text);
          continue;
        }

        // Regular line — accumulate into group
        group.push(line.trim());
      }
      flushGroup();
    }
    // Sentinel: mark end as paragraph start for navigation
    paragraphStarts.push(words.length);
    computePairedDashes();
  }

  function endsSentence(word) {
    const clean = stripMarkers(word || "");
    if (!/[.!?]["'”’)\]]*$/.test(clean)) return false;
    const bare = clean.replace(/["'”’)\]]+$/, "");
    if (bare.endsWith("!") || bare.endsWith("?")) return true;
    // Don't treat abbreviations or single-letter initials (e.g. "J.", "U.S.", "e.g.") as sentence ends
    if (ABBREV_END_RE.test(bare)) return false;
    if (/^(?:[A-Za-z]\.)+$/.test(bare)) return false;
    return true;
  }

  function computePairedDashes() {
    wordIsPairedDash = new Array(words.length).fill(false);
    for (let p = 0; p < paragraphStarts.length - 1; p++) {
      const pStart = paragraphStarts[p];
      const pEnd = paragraphStarts[p + 1];
      let emDashes = [];
      let enDashes = [];

      const flushSentence = () => {
        const emPairs = Math.floor(emDashes.length / 2) * 2;
        for (let k = 0; k < emPairs; k++) wordIsPairedDash[emDashes[k]] = true;
        const enPairs = Math.floor(enDashes.length / 2) * 2;
        for (let k = 0; k < enPairs; k++) wordIsPairedDash[enDashes[k]] = true;
        emDashes = [];
        enDashes = [];
      };

      for (let i = pStart; i < pEnd; i++) {
        if (!wordIsCitation[i]) {
          const w = words[i];
          if (w === "\u2014") {
            emDashes.push(i);
          } else if (w === "\u2013") {
            // Skip numeric ranges like "2020–2024" or "1–3"
            const prev = i > pStart ? stripMarkers(words[i - 1]) : "";
            const next = i + 1 < pEnd ? stripMarkers(words[i + 1]) : "";
            const isNumericRange = /\d$/.test(prev) && /^\d/.test(next);
            if (!isNumericRange) enDashes.push(i);
          }
        }
        if (endsSentence(words[i])) {
          flushSentence();
        }
      }
      flushSentence();
    }
  }

  function isLikelyHeading(text) {
    // Very conservative: only ALL CAPS short lines (like "INTRODUCTION", "CONCLUSION")
    const wordCount = text.split(/\s+/).length;
    if (wordCount > 8) return false;
    if (text.endsWith(".") || text.endsWith(",") || text.endsWith(";")) return false;
    // Must have letters and be ALL CAPS
    if (/[a-zA-Z]/.test(text) && text === text.toUpperCase()) return true;
    return false;
  }

  // Tokenize text while stripping markdown inline formatting and tracking state
  function tokenizeMarkdown(text) {
    // Pre-pass: strip HTML link markers (/) from content.js and markdown
    // link syntax [text](url), while building a per-character link URL map.
    const LINK_START = "";
    const LINK_END = "";
    let stripped = "";
    const linkPerChar = []; // URL (or null) for each char in `stripped`
    let currentLink = null;
    {
      let k = 0;
      while (k < text.length) {
        const ch = text[k];
        if (ch === LINK_START) {
          currentLink = linkUrls[linkCursor++] || null;
          k++; continue;
        }
        if (ch === LINK_END) {
          currentLink = null;
          k++; continue;
        }
        // Markdown link: [text](url) or image ![alt](url)
        if (ch === "[" || (ch === "!" && text[k + 1] === "[")) {
          const textStart = ch === "!" ? k + 2 : k + 1;
          const closeBracket = text.indexOf("]", textStart);
          if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
            const closeParen = text.indexOf(")", closeBracket + 2);
            if (closeParen !== -1) {
              const linkText = text.slice(textStart, closeBracket);
              const linkUrl = text.slice(closeBracket + 2, closeParen).trim();
              const useUrl = linkUrl && !linkUrl.startsWith("javascript:") ? linkUrl : null;
              const wasLink = currentLink;
              if (useUrl) currentLink = useUrl;
              for (const lch of linkText) {
                if (lch === LINK_START || lch === LINK_END) continue;
                stripped += lch;
                linkPerChar.push(currentLink);
              }
              currentLink = wasLink;
              k = closeParen + 1;
              continue;
            }
          }
        }
        stripped += ch;
        linkPerChar.push(currentLink);
        k++;
      }
    }
    let processed = stripped;

    // Build clean text and per-character format map
    let clean = "";
    const charFmt = [];
    let bold = false, italic = false, code = false, strike = false;
    let i = 0;

    while (i < processed.length) {
      // Code backtick (no nesting inside code)
      if (processed[i] === "`") {
        code = !code; i++; continue;
      }
      // Inside code — no other formatting applies
      if (code) {
        clean += processed[i];
        charFmt.push({ bold, italic, code: true, strike, link: linkPerChar[i] || null });
        i++; continue;
      }
      // Strikethrough ~~
      if (processed[i] === "~" && processed[i + 1] === "~") {
        strike = !strike; i += 2; continue;
      }
      // Bold ** or __
      if ((processed[i] === "*" && processed[i + 1] === "*") ||
          (processed[i] === "_" && processed[i + 1] === "_")) {
        bold = !bold; i += 2; continue;
      }
      // Italic * or _ (but not mid-word underscores like some_var_name)
      if (processed[i] === "*") {
        italic = !italic; i++; continue;
      }
      if (processed[i] === "_") {
        // Only treat as italic if at word boundary
        const before = i > 0 ? processed[i - 1] : " ";
        const after = i + 1 < processed.length ? processed[i + 1] : " ";
        if (/\s/.test(before) || /\s/.test(after) || i === 0 || i === processed.length - 1) {
          italic = !italic; i++; continue;
        }
      }
      clean += processed[i];
      charFmt.push({ bold, italic, code, strike, link: linkPerChar[i] || null });
      i++;
    }

    // Tokenize clean text
    const tokens = [];
    const formats = [];
    const continuations = []; // true if word is continuation of a hyphen-split compound
    const HYPHEN_SPLIT_THRESHOLD = 14; // split hyphenated words longer than this
    const regex = /[$\u20AC\u00A3]?[\d]+(?:[,.][\d]+)*%?[.),:;!?]*|[^\s]+/g;
    let match;
    while ((match = regex.exec(clean)) !== null) {
      const tok = match[0];
      const fmt = charFmt[match.index] || { bold: false, italic: false, code: false, strike: false, link: null };
      // Split on em-dashes: "predictions—but" → ["predictions", "—", "but"]
      if (tok.includes("\u2014") || tok.includes("\u2013")) {
        const parts = tok.split(/(\u2014|\u2013)/);
        for (const part of parts) {
          if (part) { tokens.push(part); formats.push(fmt); continuations.push(false); }
        }
      // Split long hyphenated words: "performance-and-evaluation" → "performance-", "and-", "evaluation"
      } else if (tok.length > HYPHEN_SPLIT_THRESHOLD && tok.includes("-") && /[a-zA-Z]/.test(tok) && !/^(https?:\/\/|www\.)/i.test(tok)) {
        const parts = tok.split(/(?<=-)/); // split after each hyphen, keeping hyphen on left part
        let first = true;
        for (const part of parts) {
          if (part) {
            tokens.push(part);
            formats.push(fmt);
            continuations.push(first ? false : "-");
            first = false;
          }
        }
      } else if (tok.length > HYPHEN_SPLIT_THRESHOLD && tok.includes("/") && /[a-zA-Z]/.test(tok) && !/^(https?:\/\/|www\.)/i.test(tok)) {
        const parts = tok.split(/(?<=\/)/); // split after each slash, keeping slash on left part
        let first = true;
        for (const part of parts) {
          if (part) {
            tokens.push(part);
            formats.push(fmt);
            continuations.push(first ? false : "/");
            first = false;
          }
        }
      } else {
        tokens.push(tok);
        formats.push(fmt);
        continuations.push(false);
      }
    }

    // Post-process: collapse bare URLs that would overflow the RSVP frame.
    // The full URL is kept in fmt.link (clickable in the fulltext panel) and
    // the displayed token is replaced with a compact "🔗 host" form.
    const URL_LIKE = /^(https?:\/\/|www\.)\S+$/i;
    for (let j = 0; j < tokens.length; j++) {
      const tok = tokens[j];
      const fmt = formats[j];
      if (fmt && fmt.code) continue;
      if (tok.length < 22) continue;
      if (!URL_LIKE.test(tok)) continue;
      const tail = tok.match(/[.,;:!?)\]"']+$/);
      const bare = tail ? tok.slice(0, -tail[0].length) : tok;
      try {
        const asUrl = bare.startsWith("http") ? bare : "https://" + bare;
        const parsed = new URL(asUrl);
        const host = parsed.hostname.replace(/^www\./, "");
        const hasPath = parsed.pathname && parsed.pathname !== "/";
        tokens[j] = "🔗 " + host + (hasPath ? "…" : "") + (tail ? tail[0] : "");
        if (!fmt.link) formats[j] = { ...fmt, link: asUrl };
      } catch {}
    }

    const { isCitation, strippedText } = markParagraphCitations(tokens);
    return { tokens, formats, continuations, isCitation, strippedText };
  }

  // ── Citation detection ──
  function isAuthorList(str) {
    const trimmed = str.replace(/,\s*$/, "").trim();
    if (!trimmed || trimmed.length > 90) return false;
    const parts = trimmed.split(/\s+/);
    if (parts.length === 0 || parts.length > 12) return false;

    let hasCapAuthor = false;
    const firstBare = parts[0].replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    if (parts.length === 1 && NON_AUTHOR_WORDS.has(firstBare)) return false;

    for (let i = 0; i < parts.length; i++) {
      const w = parts[i];
      const bare = w.replace(/^['"‘“]+|[.,;:'"’”]+$/g, "");
      if (!bare) continue;
      const lower = bare.toLowerCase();
      if (AUTHOR_PARTICLES.has(lower) || AUTHOR_PARTICLES.has(w.toLowerCase())) {
        if (i === 0 && (lower === "of" || lower === "the" || lower === "for" || lower === "and" || lower === "&")) {
          return false;
        }
        continue;
      }
      if (/^(?:[A-Z\u00C0-\u00DE]|(?:d'|l'|al-|el-)[A-Z\u00C0-\u00DE])/.test(bare)) {
        if (parts.length === 1 && NON_AUTHOR_WORDS.has(lower)) return false;
        hasCapAuthor = true;
        continue;
      }
      return false;
    }
    return hasCapAuthor;
  }

  function isAuthorYearSegment(seg) {
    const s = seg.trim().replace(SIGNAL_PREFIX_RE, "").trim();
    if (!s) return false;
    const m = s.match(/^(.*?)(?:,\s*|\s+)((?:(?:1[5-9]\d{2}|20\d{2})[a-z]?|n\.d\.|in\s+press|forthcoming|to\s+appear|submitted|unpublished)(?=\s|[,:;)]|$).*)$/i);
    if (!m) return false;
    const authorPart = m[1].trim();
    const yearPart = m[2].trim();
    if (!YEAR_PART_RE.test(yearPart)) return false;
    return isAuthorList(authorPart);
  }

  function isMlaAuthorPageSegment(seg) {
    const s = seg.trim().replace(SIGNAL_PREFIX_RE, "").trim();
    if (!s) return false;
    const m = s.match(/^(.*?)\s+(\d{1,4}(?:\s*[-–—]\s*\d{1,4})?)$/);
    if (!m) return false;
    const authorPart = m[1].trim();
    const pageNum = parseInt(m[2], 10);
    if (pageNum >= 1500 && pageNum <= 2099) return false;
    const firstBare = authorPart.split(/\s+/)[0].replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    if (NON_AUTHOR_WORDS.has(firstBare)) return false;
    return isAuthorList(authorPart);
  }

  function isPrevTokenAuthor(prevToken) {
    if (!prevToken) return false;
    const bare = stripMarkers(prevToken).replace(/^[^a-zA-Z\u00C0-\u024F]+|[^a-zA-Z\u00C0-\u024F.]+$/g, "");
    if (!bare) return false;
    if (/^al\.?$/i.test(bare)) return true;
    if (!/^[A-Z\u00C0-\u00DE]/.test(bare)) return false;
    const clean = bare.replace(/['’]s$/i, "").replace(/\.$/, "").toLowerCase();
    if (NON_AUTHOR_WORDS.has(clean)) return false;
    return true;
  }

  function isCitationSpan(openChar, innerText, prevToken) {
    const inner = innerText.trim();
    if (!inner || inner.length > 260) return false;

    if (openChar === "[") {
      // IEEE / Vancouver / Wikipedia numeric: [1], [1, 2], [1–3]
      if (/^\d{1,4}(?:\s*[-–—,;/]\s*\d{1,4})*$/.test(inner)) return true;
      // BibTeX / alpha keys: [Chr24], [VSP+17, BMR+20]
      if (/^[A-Za-z][A-Za-z+]{1,18}(?:(?:19|20)\d{2}|\d{2})[a-z]?(?:\s*[,;]\s*[A-Za-z][A-Za-z+]{1,18}(?:(?:19|20)\d{2}|\d{2})[a-z]?)*$/.test(inner)) return true;
      // Author-year inside brackets: [Christiano, 2024; Wu et al., 2021]
      const segs = inner.split(/\s*;\s*/).filter(Boolean);
      if (segs.length > 0 && segs.every((seg) => isAuthorYearSegment(seg))) return true;
      return false;
    }

    if (openChar === "(") {
      // Multi-number / range parenthetical numeric (Vancouver): (1, 2), (1–3)
      if (/^\d{1,3}(?:\s*[-–—,]\s*\d{1,3})+$/.test(inner)) return true;
      // Narrative year-only citation after an author: Christiano (2024), Wu et al. (2021)
      if (YEAR_PART_RE.test(inner) && isPrevTokenAuthor(prevToken)) return true;
      // Author-year or MLA author-page (single or semicolon-separated)
      const segs = inner.split(/\s*;\s*/).filter(Boolean);
      if (segs.length > 0 && segs.every((seg) => isAuthorYearSegment(seg) || isMlaAuthorPageSegment(seg))) {
        return true;
      }
      return false;
    }

    return false;
  }

  function joinSpanTokens(tokens, start, end) {
    let out = "";
    for (let k = start; k <= end; k++) {
      const t = stripMarkers(tokens[k]);
      if (k > start && t !== "\u2013" && t !== "\u2014" && stripMarkers(tokens[k - 1]) !== "\u2013" && stripMarkers(tokens[k - 1]) !== "\u2014") {
        out += " ";
      }
      out += t;
    }
    return out;
  }

  function stripSuperscriptCitations(tok) {
    if (!tok.includes("\uE000")) return tok;
    return tok.replace(/(^|.)\uE000([^\uE001]+)\uE001/g, (full, prevCh, supContent) => {
      const inner = supContent.trim();
      if (/^\[(?:\d{1,4}(?:\s*[-–—,;/]\s*\d{1,4})*|[A-Za-z][A-Za-z+]{1,18}(?:(?:19|20)\d{2}|\d{2})[a-z]?)\]$/.test(inner)) {
        return prevCh;
      }
      if (/^\d{1,3}(?:\s*[-–—,]\s*\d{1,3})+$/.test(inner)) {
        return prevCh;
      }
      if (/^\d{1,3}$/.test(inner) && /[.,;:!?"”’)]/.test(prevCh)) {
        return prevCh;
      }
      return full;
    });
  }

  function markParagraphCitations(tokens) {
    const n = tokens.length;
    const isCitation = new Array(n).fill(false);
    const strippedText = new Array(n).fill(null);

    // Pass 1: Single-token superscript citations (\uE000...\uE001)
    for (let k = 0; k < n; k++) {
      if (!tokens[k].includes("\uE000")) continue;
      const cleaned = stripSuperscriptCitations(tokens[k]);
      if (cleaned !== tokens[k]) {
        if (!stripMarkers(cleaned).trim()) {
          isCitation[k] = true;
        } else {
          strippedText[k] = cleaned;
        }
      }
    }

    // Pass 2: Parenthetical (...) and bracketed [...] citation spans (standalone & attached)
    const MAX_SPAN = 30;
    let i = 0;
    while (i < n) {
      if (isCitation[i]) { i++; continue; }
      const curTok = strippedText[i] !== null ? strippedText[i] : tokens[i];
      const raw = stripMarkers(curTok);
      const openMatch = raw.match(/^([^(\[]*)([(\[])/);
      if (!openMatch) { i++; continue; }

      const prefix = openMatch[1];
      const openChar = openMatch[2];
      const closeChar = openChar === "(" ? ")" : "]";
      const isAttached = prefix.length > 0;

      if (isAttached && openChar !== "[") { i++; continue; }

      let depth = 0;
      let closeTokIdx = -1;
      let closeCharIdx = -1;
      const limit = Math.min(n - 1, i + MAX_SPAN);
      for (let j = i; j <= limit; j++) {
        const tokJ = strippedText[j] !== null ? strippedText[j] : tokens[j];
        const s = stripMarkers(tokJ);
        const startPos = j === i ? prefix.length : 0;
        for (let c = startPos; c < s.length; c++) {
          if (s[c] === openChar) depth++;
          else if (s[c] === closeChar) {
            depth--;
            if (depth === 0) {
              closeTokIdx = j;
              closeCharIdx = c;
              break;
            }
          }
        }
        if (closeTokIdx !== -1) break;
      }

      if (closeTokIdx === -1) { i++; continue; }

      let inner = "";
      if (closeTokIdx === i) {
        inner = raw.slice(prefix.length + 1, closeCharIdx);
      } else {
        const firstPart = raw.slice(prefix.length + 1);
        const lastTok = strippedText[closeTokIdx] !== null ? strippedText[closeTokIdx] : tokens[closeTokIdx];
        const lastRaw = stripMarkers(lastTok);
        const lastPart = lastRaw.slice(0, closeCharIdx);
        const midPart = closeTokIdx > i + 1 ? joinSpanTokens(tokens, i + 1, closeTokIdx - 1) : "";
        const parts = [firstPart];
        if (midPart) parts.push(midPart);
        if (lastPart) parts.push(lastPart);
        inner = parts.join(" ").replace(/\s*([\u2013\u2014])\s*/g, "$1");
      }

      const prevTok = isAttached ? prefix : (i > 0 ? tokens[i - 1] : null);
      if (isCitationSpan(openChar, inner, prevTok)) {
        if (isAttached) {
          const lastTok = strippedText[closeTokIdx] !== null ? strippedText[closeTokIdx] : tokens[closeTokIdx];
          const lastRaw = stripMarkers(lastTok);
          const suffix = lastRaw.slice(closeCharIdx + 1);
          const origOpenPos = curTok.indexOf(openChar);
          let origPrefix = origOpenPos >= 0 ? curTok.slice(0, origOpenPos) : prefix;
          if (origPrefix.endsWith("\uE000") && lastTok.includes("\uE001")) {
            origPrefix = origPrefix.slice(0, -1);
          }
          strippedText[i] = origPrefix + suffix;
          for (let k = i + 1; k <= closeTokIdx; k++) isCitation[k] = true;
        } else {
          for (let k = i; k <= closeTokIdx; k++) isCitation[k] = true;
        }
        i = closeTokIdx + 1;
        continue;
      }
      i++;
    }

    return { isCitation, strippedText };
  }

  // ── ORP calculation ──
  // The Optimal Recognition Point is roughly at 25-35% of the word length
  function getOrpIndex(word) {
    // Strip punctuation for length calculation
    const clean = word.replace(/[^a-zA-Z0-9\u00C0-\u024F]/g, "");
    const len = clean.length;
    if (len <= 1) return 0;
    if (len <= 3) return 1;
    if (len <= 5) return 1;
    if (len <= 9) return 2;
    if (len <= 13) return 3;
    return 4;
  }

  // Map ORP index from clean word to actual word (accounting for leading punctuation)
  function getActualOrpIndex(word) {
    const orpInClean = getOrpIndex(word);
    let cleanCount = 0;
    for (let i = 0; i < word.length; i++) {
      if (/[a-zA-Z0-9\u00C0-\u024F]/.test(word[i])) {
        if (cleanCount === orpInClean) return i;
        cleanCount++;
      }
    }
    return Math.min(orpInClean, word.length - 1);
  }

  // ── Parenthetical tracking ──
  const OPEN_PARENS = { "(": ")", "[": "]", "{": "}" };
  const CLOSE_PARENS = { ")": "(", "]": "[", "}": "{" };

  function pushParenOpens(word) {
    for (const ch of word) {
      if (ch in OPEN_PARENS) parenStack.push(ch);
    }
  }

  function popParenCloses(word) {
    for (const ch of word) {
      if (ch in CLOSE_PARENS) {
        for (let i = parenStack.length - 1; i >= 0; i--) {
          if (parenStack[i] === CLOSE_PARENS[ch]) {
            parenStack.splice(i, 1);
            break;
          }
        }
      }
    }
  }

  // Rebuild paren stack from scratch up to a given index (used after navigation)
  function isDashToken(word) {
    return word === "\u2014" || word === "\u2013";
  }

  function rebuildParenStack(upToIndex) {
    parenStack = [];
    for (let i = 0; i <= upToIndex; i++) {
      if (settings.skipCitations && wordIsCitation[i]) {
        // Keep outer paren balance intact without letting citation dashes pollute parenStack
        pushParenOpens(words[i]);
        popParenCloses(words[i]);
        continue;
      }
      const w = getDisplayedWord(i);
      if (wordIsPairedDash[i]) {
        const dashIdx = parenStack.indexOf("\u2013");
        if (dashIdx >= 0) parenStack.splice(dashIdx, 1);
        else parenStack.push("\u2013");
      }
      pushParenOpens(w);
      popParenCloses(w);
    }
  }

  function renderParenIndicator() {
    if (parenStack.length === 0) {
      parenIndicatorEl.textContent = "";
      parenIndicatorEl.style.opacity = "0";
      return;
    }
    parenIndicatorEl.textContent = parenStack.join(" ");
    parenIndicatorEl.style.opacity = "0.25";
  }

  // ── Display ──
  const headingIndicatorEl = document.getElementById("heading-indicator");
  const HEADING_WEIGHTS = { 1: "600", 2: "500", 3: "450", 4: "420", 5: "420", 6: "420" };

  function getParaForWord(index) {
    for (let p = paragraphStarts.length - 2; p >= 0; p--) {
      if (paragraphStarts[p] <= index) return p;
    }
    return 0;
  }

  function renderHeadingIndicator(index) {
    const p = getParaForWord(index);
    const type = paragraphTypes[p] || "paragraph";
    const hMatch = type.match(/^heading-(\d)$/);
    if (hMatch) {
      const level = parseInt(hMatch[1], 10);
      headingIndicatorEl.textContent = "#".repeat(level);
      headingIndicatorEl.style.opacity = "0.35";
      headingIndicatorEl.style.fontWeight = HEADING_WEIGHTS[level] || "420";
      // Apply heading weight to word display (unless bold overrides)
      const fmt = wordFormats[index];
      if (!(fmt && fmt.bold)) {
        wordDisplayEl.style.fontWeight = HEADING_WEIGHTS[level] || "420";
      }
    } else {
      headingIndicatorEl.textContent = "";
      headingIndicatorEl.style.opacity = "0";
    }
  }

  // Convert PUA sup/sub markers to HTML (text-safe: escapes everything else)
  const HAS_SUP_SUB = /[\uE000-\uE003]/;
  function renderSupSub(str) {
    if (!HAS_SUP_SUB.test(str)) return null; // signal: use textContent instead
    // Escape HTML entities first, then replace markers
    let html = str
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/\uE000/g, "<sup>").replace(/\uE001/g, "</sup>")
      .replace(/\uE002/g, "<sub>").replace(/\uE003/g, "</sub>");
    return html;
  }

  // Strip PUA markers for ORP calculation
  function stripMarkers(str) {
    return str.replace(/[\uE000-\uE003]/g, "");
  }

  function displayWord(index) {
    if (index < 0 || index >= words.length) return;
    currentIndex = index;
    const word = getDisplayedWord(index);
    const cleanWord = stripMarkers(word);
    const orpIdx = getActualOrpIndex(cleanWord);

    // Split the original word (with markers) at the ORP position of the clean word
    let beforeStr, orpStr, afterStr;
    if (HAS_SUP_SUB.test(word)) {
      // Map clean-char index to original-string index
      let cleanI = 0, splitBefore = 0, splitAfter = word.length;
      for (let j = 0; j < word.length; j++) {
        if (/[\uE000-\uE003]/.test(word[j])) continue;
        if (cleanI === orpIdx) { splitBefore = j; break; }
        cleanI++;
      }
      // Find end of ORP char
      splitAfter = splitBefore + 1;
      while (splitAfter < word.length && /[\uE000-\uE003]/.test(word[splitAfter])) splitAfter++;

      beforeStr = word.substring(0, splitBefore);
      orpStr = word.substring(splitBefore, splitAfter);
      afterStr = word.substring(splitAfter);

      const bHtml = renderSupSub(beforeStr);
      const oHtml = renderSupSub(orpStr);
      const aHtml = renderSupSub(afterStr);
      if (bHtml !== null) wordBefore.innerHTML = bHtml; else wordBefore.textContent = beforeStr;
      if (oHtml !== null) wordOrp.innerHTML = oHtml; else wordOrp.textContent = orpStr;
      if (aHtml !== null) wordAfter.innerHTML = aHtml; else wordAfter.textContent = afterStr;
    } else {
      wordBefore.textContent = word.substring(0, orpIdx);
      wordOrp.textContent = word[orpIdx] || "";
      wordAfter.textContent = word.substring(orpIdx + 1);
    }

    // Apply inline formatting
    const fmt = wordFormats[index];
    wordDisplayEl.style.fontWeight = (fmt && fmt.bold) ? "600" : "";
    wordDisplayEl.style.fontStyle = (fmt && fmt.italic) ? "italic" : "";
    if (fmt && fmt.code) {
      wordDisplayEl.style.fontFamily = "'SF Mono', 'Consolas', 'Monaco', monospace";
    } else {
      wordDisplayEl.style.fontFamily = "";
    }
    // Strike wins over link underline if both present
    if (fmt && fmt.strike) {
      wordDisplayEl.style.textDecoration = "line-through";
    } else if (fmt && fmt.link) {
      wordDisplayEl.style.textDecoration = "underline";
      wordDisplayEl.style.textUnderlineOffset = "4px";
    } else {
      wordDisplayEl.style.textDecoration = "";
      wordDisplayEl.style.textUnderlineOffset = "";
    }

    // Render paren indicator BEFORE updating the stack for this word.
    // The opening-paren word already shows "(" in its text, so the indicator
    // starts on the NEXT word.
    renderParenIndicator();

    // Handle paired dash parenthetical (only when a matching dash exists in the same sentence)
    if (wordIsPairedDash[index]) {
      const dashIdx = parenStack.indexOf("\u2013");
      if (dashIdx >= 0) parenStack.splice(dashIdx, 1); // closing dash
      else parenStack.push("\u2013"); // opening dash
    }

    // Update paren stack with this word's parens
    pushParenOpens(word);
    const parenDepth = parenStack.length;
    popParenCloses(word);

    // Dim words inside parentheses/dashes by nesting level
    // Don't dim the dash delimiter tokens themselves
    if (parenDepth > 0 && !isDashToken(word)) {
      const reduction = [0, 0.30, 0.45, 0.50][Math.min(parenDepth, 3)] || 0.55;
      wordDisplayEl.style.opacity = String(1 - reduction);
    } else {
      wordDisplayEl.style.opacity = "";
    }

    // Hyphen continuation indicator
    if (hyphenContinuation[index]) {
      hyphenIndicatorEl.textContent = hyphenContinuation[index];
      hyphenIndicatorEl.style.opacity = "0.25";
    } else {
      hyphenIndicatorEl.textContent = "";
      hyphenIndicatorEl.style.opacity = "0";
    }

    // Heading indicator MUST run before positionWord so the indicator text
    // and any fontWeight override are part of the measured layout — otherwise
    // the word shifts left/right after centering (e.g. when leaving a heading).
    renderHeadingIndicator(index);

    // Position the word so ORP aligns with center focus line
    positionWord();

    // Update progress (smooth animation to target)
    wordCounter.textContent = `${index + 1} / ${words.length}`;
    animateProgress(index);
  }


  // ── Focus lines: fixed at container center, positioned once ──
  let focusLinesPlaced = false;
  const wordDisplayEl = document.getElementById("word-display");
  const parenIndicatorEl = document.getElementById("paren-indicator");
  const hyphenIndicatorEl = document.getElementById("hyphen-indicator");

  function placeFocusLines() {
    if (focusLinesPlaced) return;
    const measureEl = wordOrp.textContent ? wordOrp : wordDisplayEl;
    const measureRect = measureEl.getBoundingClientRect();
    // Don't lock focus lines before a word is actually rendered (e.g. if resize fires on start overlay)
    if (measureRect.height < 8) return;
    const containerRect = wordContainer.getBoundingClientRect();
    const textTop = measureRect.top - containerRect.top;
    const textBottom = measureRect.bottom - containerRect.top;
    const lineH = settings.focusLineHeight;
    const gap = 4;

    focusLineTop.style.top = (textTop - gap - lineH) + "px";
    focusLineTop.style.height = lineH + "px";

    focusLineBottom.style.top = (textBottom + gap) + "px";
    focusLineBottom.style.height = lineH + "px";

    focusLinesPlaced = true;
  }

  function positionWord() {
    // Reset to measure from clean state
    wordDisplayEl.style.left = "0px";
    // Force synchronous reflow so the reset takes effect
    void wordDisplayEl.offsetWidth;

    const containerRect = wordContainer.getBoundingClientRect();
    const centerX = containerRect.width / 2;
    const orpRect = wordOrp.getBoundingClientRect();
    const orpCenterX = orpRect.left - containerRect.left + orpRect.width / 2;
    wordDisplayEl.style.left = (centerX - orpCenterX) + "px";

    placeFocusLines();
  }

  // Smooth progress bar: interpolate from current width to target over the word's display duration
  let progressFrom = 0;
  let progressTo = 0;
  let progressStart = 0;
  let progressDuration = 200;
  let pendingDelay = 0; // set by tick() before displayWord() so animateProgress reuses it

  function animateProgress(index) {
    const currentWidth = parseFloat(progressBar.style.width) || 0;
    progressFrom = currentWidth;
    progressTo = ((index + 1) / words.length) * 100;
    // Use the delay already computed by tick() (avoids calling getDelay twice,
    // which would double-decrement rampWordsRemaining and halve the ramp window).
    progressDuration = playing && pendingDelay > 0 ? pendingDelay : 200;
    progressStart = performance.now();
    if (!progressAnimFrame) rafProgress();
  }

  function rafProgress() {
    const elapsed = performance.now() - progressStart;
    const t = Math.min(elapsed / progressDuration, 1);
    const value = progressFrom + (progressTo - progressFrom) * t;
    progressBar.style.width = value + "%";
    if (t < 1) {
      progressAnimFrame = requestAnimationFrame(rafProgress);
    } else {
      progressAnimFrame = null;
    }
  }

  // ── Full-text panel ──
  const fulltextPanel = document.getElementById("fulltext-panel");
  const fulltextScroll = document.getElementById("fulltext-scroll");
  let fulltextBuilt = false;
  let wordSpans = []; // flat array mapping word index → span element

  function buildFulltext() {
    if (fulltextBuilt) return;
    fulltextScroll.innerHTML = "";
    wordSpans = new Array(words.length);

    for (let p = 0; p < paragraphStarts.length - 1; p++) {
      const start = paragraphStarts[p];
      const end = paragraphStarts[p + 1];
      const type = paragraphTypes[p] || "paragraph";

      // Image paragraphs
      if (type === "image" && imageAtWord[start]) {
        const el = document.createElement("div");
        el.className = "ft-para ft-image";
        const img = document.createElement("img");
        img.src = imageAtWord[start].src;
        img.alt = imageAtWord[start].alt || "";
        img.className = "ft-img";
        el.appendChild(img);
        if (imageAtWord[start].alt) {
          const cap = document.createElement("div");
          cap.className = "ft-img-caption";
          cap.textContent = imageAtWord[start].alt;
          el.appendChild(cap);
        }
        // Invisible word span for navigation tracking
        const span = document.createElement("span");
        span.className = "ft-word";
        span.dataset.index = start;
        span.style.display = "none";
        wordSpans[start] = span;
        el.appendChild(span);
        fulltextScroll.appendChild(el);
        continue;
      }

      const el = document.createElement("div");
      const headingMatch = type.match(/^heading-(\d)$/);
      if (headingMatch) {
        el.className = "ft-para ft-heading ft-heading-" + headingMatch[1];
      } else if (type === "blockquote") {
        el.className = "ft-para ft-blockquote";
      } else if (type === "list-ul") {
        el.className = "ft-para ft-list-ul";
      } else if (type === "list-ol") {
        el.className = "ft-para ft-list-ol";
      } else {
        el.className = "ft-para";
      }

      // Group consecutive same-URL link words into a single <a> so the user
      // can click anywhere in a multi-word link.
      let currentAnchor = null;
      let currentAnchorUrl = null;
      for (let i = start; i < end; i++) {
        const fmt = wordFormats[i];
        const linkUrl = fmt && fmt.link ? fmt.link : null;

        if (linkUrl !== currentAnchorUrl) {
          currentAnchor = null;
          currentAnchorUrl = null;
        }

        if (i > start) {
          const sepParent = currentAnchor || el;
          // If switching from inside an anchor to outside (or to a different link),
          // the space belongs between the anchor and the next node — outside the anchor.
          const prevFmt = wordFormats[i - 1];
          const prevUrl = prevFmt && prevFmt.link ? prevFmt.link : null;
          const separatorTarget = (prevUrl && prevUrl === linkUrl) ? currentAnchor : el;
          (separatorTarget || el).appendChild(document.createTextNode(" "));
        }

        const span = document.createElement("span");
        let cls = "ft-word";
        if (fmt) {
          if (fmt.bold) cls += " ft-bold";
          if (fmt.italic) cls += " ft-italic";
          if (fmt.code) cls += " ft-code";
          if (fmt.strike) cls += " ft-strike";
          if (fmt.link) cls += " ft-link";
        }
        if (wordIsCitation[i]) cls += " ft-citation";
        span.className = cls;
        const supSubHtml = renderSupSub(words[i]);
        if (supSubHtml !== null) span.innerHTML = supSubHtml;
        else span.textContent = words[i];
        span.dataset.index = i;
        wordSpans[i] = span;

        if (linkUrl) {
          if (!currentAnchor) {
            currentAnchor = document.createElement("a");
            currentAnchor.href = linkUrl;
            currentAnchor.target = "_blank";
            currentAnchor.rel = "noopener noreferrer";
            currentAnchor.className = "ft-anchor";
            currentAnchor.title = linkUrl;
            currentAnchorUrl = linkUrl;
            el.appendChild(currentAnchor);
          }
          currentAnchor.appendChild(span);
        } else {
          el.appendChild(span);
        }
      }

      fulltextScroll.appendChild(el);
    }

    // Capture clicks that are part of a multi-click so an <a> inside a word
    // doesn't fire twice when the user double-clicks to navigate.
    fulltextScroll.addEventListener("click", (e) => {
      if (e.detail > 1 && e.target.closest("a")) {
        e.preventDefault();
      }
    }, true);

    // Double-click handler on the full-text panel
    fulltextScroll.addEventListener("dblclick", (e) => {
      const wordEl = e.target.closest(".ft-word");
      if (!wordEl) return;
      e.preventDefault();
      // Clear the browser's automatic double-click word selection
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      const idx = parseInt(wordEl.dataset.index, 10);
      if (isNaN(idx)) return;
      navigateTo(idx);
      highlightCurrentInFulltext();
    });

    fulltextPanel.classList.toggle("skip-citations-on", !!settings.skipCitations);
    fulltextBuilt = true;
  }

  function highlightCurrentInFulltext() {
    const prev = fulltextScroll.querySelector(".ft-word.current");
    if (prev) prev.classList.remove("current");
    if (wordSpans[currentIndex]) {
      wordSpans[currentIndex].classList.add("current");
      // Scroll so the current word sits at ~2/3 down the visible area
      const panel = fulltextPanel;
      const spanRect = wordSpans[currentIndex].getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const targetOffset = panelRect.height * 0.66;
      const spanTop = spanRect.top - panelRect.top + panel.scrollTop;
      panel.scrollTo({ top: spanTop - targetOffset, behavior: "smooth" });
    }
  }

  function showContext() {
    buildFulltext();
    fulltextPanel.classList.remove("hidden");
    // Scroll after the panel is visible so getBoundingClientRect works
    requestAnimationFrame(() => highlightCurrentInFulltext());
  }

  function hideContext() {
    fulltextPanel.classList.add("hidden");
  }

  // ── Timing ──
  function getDelay(index) {
    const baseDelay = 60000 / settings.wpm;
    const word = stripMarkers(getDisplayedWord(index));
    let multiplier = 1;

    // When skipping citations, inherit terminal punctuation / paragraph break from
    // an immediately-following skipped citation run (e.g. "hard (Christiano, 2024).")
    let effectiveEndIdx = index;
    let effectiveLastChar = word[word.length - 1];
    if (settings.skipCitations) {
      let k = index + 1;
      while (k < words.length && wordIsCitation[k]) {
        effectiveEndIdx = k;
        k++;
      }
      if (effectiveEndIdx > index) {
        const lastSkipped = stripMarkers(words[effectiveEndIdx] || "");
        const skippedTail = lastSkipped[lastSkipped.length - 1];
        if (skippedTail && ".!?;,:".includes(skippedTail) && !(effectiveLastChar && ".!?;,:".includes(effectiveLastChar))) {
          effectiveLastChar = skippedTail;
        }
      }
    }

    // Check what this word (or skipped trailing citation) ends with
    const lastChar = effectiveLastChar;
    if (lastChar === "." || lastChar === "!" || lastChar === "?") {
      multiplier = settings.periodDelayMultiplier;
    } else if (lastChar === ";") {
      multiplier = settings.semicolonDelayMultiplier;
    } else if (lastChar === ",") {
      // But NOT if it's a number like "10,000" — check if next word starts with digit
      const nextWord = words[effectiveEndIdx + 1];
      if (nextWord && /^\d/.test(nextWord)) {
        // This shouldn't happen with our tokenizer, but just in case
        multiplier = 1;
      } else {
        multiplier = settings.commaDelayMultiplier;
      }
    } else if (lastChar === ":") {
      multiplier = settings.colonDelayMultiplier;
    } else if (word === "\u2014") {
      // Standalone em-dash acts like a comma/parenthetical
      multiplier = settings.commaDelayMultiplier;
    }

    // Check if this is the last word of a paragraph
    if (paragraphStarts.includes(effectiveEndIdx + 1) && multiplier < settings.paragraphDelayMultiplier) {
      multiplier = settings.paragraphDelayMultiplier;
    }

    // Long word extra delay
    const cleanLen = word.replace(/[^a-zA-Z0-9]/g, "").length;
    let extra = 0;
    if (cleanLen > settings.longWordThreshold) {
      extra = (cleanLen - settings.longWordThreshold) * settings.longWordExtraMs;
    }

    // Long numbers (>4 digits total, e.g. "12345", "2024-2026") get extra time
    const digitCount = (word.match(/\d/g) || []).length;
    if (digitCount > 4) {
      extra += (digitCount - 4) * 30;
    }

    // Compound words with / or dashes treat as multiple words worth of time
    const slashes = (word.match(/[\/]/g) || []).length;
    const enDashes = (word.match(/[\u2013]/g) || []).length;
    const emDashes = (word.match(/[\u2014]/g) || []).length;
    const compoundExtra = slashes * 0.8 + enDashes * 0.8 + emDashes * 0.53;
    if (compoundExtra > 0) {
      multiplier = Math.max(multiplier, 1 + compoundExtra);
    }

    // Emphasis (bold/italic) delay
    const fmt = wordFormats[index];
    if (fmt && (fmt.bold || fmt.italic)) {
      multiplier = Math.max(multiplier, settings.emphasisDelayMultiplier);
    }

    // Heading words: slightly slower
    const para = getParaForWord(index);
    const paraType = paragraphTypes[para] || "paragraph";
    if (paraType.startsWith("heading-")) {
      multiplier = Math.max(multiplier, settings.headingDelayMultiplier);
    }

    let delay = baseDelay * multiplier + extra;

    // Pause before a heading starts (added to the last word of the preceding paragraph)
    const nextIdx = effectiveEndIdx + 1;
    if (nextIdx < words.length && paragraphStarts.includes(nextIdx)) {
      const nextPara = getParaForWord(nextIdx);
      const nextType = paragraphTypes[nextPara] || "paragraph";
      if (nextType.startsWith("heading-")) {
        delay += settings.headingPauseMs;
      }
    }

    // Pause after a heading ends (added to the last word of the heading paragraph)
    if (paraType.startsWith("heading-") && nextIdx < words.length && paragraphStarts.includes(nextIdx)) {
      delay += settings.headingPauseMs;
    }

    // Ramp-up: slow down the first N words after unpausing
    if (rampWordsRemaining > 0) {
      // Ease from currentRampFraction toward 1.0
      const progress = 1 - rampWordsRemaining / settings.rampUpWords;
      const speedFraction = currentRampFraction +
        (1 - currentRampFraction) * progress;
      delay = delay / speedFraction;
      rampWordsRemaining--;
    }

    return delay;
  }

  // ── Image overlay ──
  // Zoom state for the currently-displayed image. Reset whenever the overlay
  // is hidden or a new image is shown, so resuming regular text never leaves
  // a transform on the display element.
  let imageScale = 1;
  let imageX = 0;
  let imageY = 0;
  let imageDragging = false;
  let imageDragStart = { x: 0, y: 0, ix: 0, iy: 0 };

  function applyImageTransform() {
    imageDisplay.style.transform =
      `translate(${imageX}px, ${imageY}px) scale(${imageScale})`;
    imageDisplay.style.cursor = imageScale > 1 ? (imageDragging ? "grabbing" : "grab") : "";
  }

  function resetImageTransform() {
    imageScale = 1;
    imageX = 0;
    imageY = 0;
    imageDragging = false;
    imageDisplay.style.transform = "";
    imageDisplay.style.cursor = "";
  }

  function showImageOverlay(imgData) {
    resetImageTransform();
    imageDisplay.src = imgData.src;
    imageDisplay.alt = imgData.alt;
    imageCaption.textContent = imgData.alt || "";
    imageOverlay.classList.remove("hidden");
    // Handle load errors gracefully
    imageDisplay.onerror = () => {
      hideImageOverlay();
      // Skip past the failed image and resume
      if (!playing) play();
    };
    pause();
  }

  function hideImageOverlay() {
    imageOverlay.classList.add("hidden");
    imageDisplay.src = "";
    imageDisplay.onerror = null;
    resetImageTransform();
  }

  // Touchpad pinch-to-zoom: browsers send these as wheel events with ctrlKey=true.
  // Also supports regular ctrl+scroll on a mouse.
  imageOverlay.addEventListener("wheel", (e) => {
    if (imageOverlay.classList.contains("hidden")) return;
    if (!e.ctrlKey) return;
    e.preventDefault();
    const rect = imageDisplay.getBoundingClientRect();
    // Cursor position relative to the image's visual center
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    const prev = imageScale;
    const target = Math.max(1, Math.min(6, prev * Math.exp(-e.deltaY * 0.01)));
    // Keep the point under the cursor fixed as scale changes
    const ratio = target / prev;
    imageX = cx - (cx - imageX) * ratio;
    imageY = cy - (cy - imageY) * ratio;
    imageScale = target;
    if (imageScale === 1) { imageX = 0; imageY = 0; }
    applyImageTransform();
  }, { passive: false });

  // Pan by dragging when zoomed in
  imageDisplay.addEventListener("mousedown", (e) => {
    if (imageScale <= 1) return;
    imageDragging = true;
    imageDragStart = { x: e.clientX, y: e.clientY, ix: imageX, iy: imageY };
    applyImageTransform();
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!imageDragging) return;
    imageX = imageDragStart.ix + (e.clientX - imageDragStart.x);
    imageY = imageDragStart.iy + (e.clientY - imageDragStart.y);
    applyImageTransform();
  });
  window.addEventListener("mouseup", () => {
    if (!imageDragging) return;
    imageDragging = false;
    applyImageTransform();
  });
  // Double-click to reset zoom
  imageDisplay.addEventListener("dblclick", (e) => {
    e.preventDefault();
    resetImageTransform();
  });

  // ── Playback ──
  function play() {
    if (currentIndex >= words.length) {
      currentIndex = 0;
    }
    // Hide image overlay if showing
    hideImageOverlay();

    // Dynamic ramp-up: speed reduction depends on how long the pause was
    const pauseMs = pausedAtTime > 0 ? (Date.now() - pausedAtTime) : Infinity;
    if (pauseMs <= settings.resumeQuickMs) {
      currentRampFraction = settings.resumeQuickFraction;
    } else if (pauseMs <= settings.resumeMediumMs) {
      currentRampFraction = settings.resumeMediumFraction;
    } else {
      currentRampFraction = settings.rampUpStartFraction;
    }

    // Rebuild paren stack so we have the correct state for the word about to be
    // displayed by tick(). This prevents double-counting opens when the same word
    // was already shown by navigateTo() or start() before resuming.
    rebuildParenStack(currentIndex - 1);
    playing = true;
    rampWordsRemaining = settings.rampUpWords;
    clearTimeout(pauseContextTimer);
    hideContext();
    pauseIndicator.classList.add("hidden");
    btnPause.innerHTML = "&#x23F8;"; // pause icon
    tick();
  }

  let pauseContextTimer = null;
  function pause() {
    playing = false;
    clearTimeout(timer);
    pausedAtTime = Date.now();
    pauseIndicator.classList.remove("hidden");
    btnPause.innerHTML = "&#x23F5;"; // play icon
    clearTimeout(pauseContextTimer);
    pauseContextTimer = setTimeout(showContext, 150);
  }

  function togglePause() {
    if (playing) pause();
    else play();
  }

  function tick() {
    if (!playing) return;
    if (settings.skipCitations) {
      while (currentIndex < words.length && wordIsCitation[currentIndex]) {
        pushParenOpens(words[currentIndex]);
        popParenCloses(words[currentIndex]);
        currentIndex++;
      }
    }
    if (currentIndex >= words.length) {
      pause();
      return;
    }

    // Auto-pause for images
    if (imageAtWord[currentIndex]) {
      showImageOverlay(imageAtWord[currentIndex]);
      currentIndex++;
      return; // showImageOverlay calls pause()
    }

    // Compute delay BEFORE displayWord so animateProgress can reuse it.
    // (getDelay mutates rampWordsRemaining, so calling it twice would halve ramp.)
    pendingDelay = getDelay(currentIndex);
    displayWord(currentIndex);
    applyTargetRamp();
    currentIndex++;
    timer = setTimeout(tick, pendingDelay);
  }

  // ── Navigation ──
  function navigateTo(index) {
    rebuildParenStack(index - 1);
    // Show image overlay if navigating to an image word
    if (imageAtWord[index]) {
      showImageOverlay(imageAtWord[index]);
      currentIndex = index + 1; // advance past image for when user resumes
      return;
    }
    hideImageOverlay();
    displayWord(index);
    showContext();
  }

  function wordBack() {
    if (playing) pause();
    currentIndex = prevReadableIndex(Math.max(0, currentIndex - 1));
    navigateTo(currentIndex);
  }

  function wordForward() {
    if (playing) pause();
    const next = nextReadableIndex(Math.min(words.length - 1, currentIndex + 1));
    currentIndex = Math.min(words.length - 1, next);
    navigateTo(currentIndex);
  }

  function paragraphBack() {
    if (playing) pause();

    // Find the paragraph that contains current word
    let paraIdx = 0;
    for (let i = 0; i < paragraphStarts.length - 1; i++) {
      if (paragraphStarts[i] <= currentIndex) paraIdx = i;
      else break;
    }

    // If we're at the start of current paragraph, go to previous one
    if (currentIndex === nextReadableIndex(paragraphStarts[paraIdx]) && paraIdx > 0) {
      paraIdx--;
    }

    currentIndex = Math.min(words.length - 1, nextReadableIndex(paragraphStarts[paraIdx]));
    navigateTo(currentIndex);
  }

  function paragraphForward() {
    if (playing) pause();

    // Find next paragraph start
    for (let i = 0; i < paragraphStarts.length - 1; i++) {
      if (paragraphStarts[i] > currentIndex) {
        currentIndex = Math.min(words.length - 1, nextReadableIndex(paragraphStarts[i]));
        navigateTo(currentIndex);
        return;
      }
    }
    // Already at last paragraph
    currentIndex = prevReadableIndex(words.length - 1);
    navigateTo(currentIndex);
    showContext();
  }

  function adjustSpeed(delta) {
    settings.wpm = Math.max(10, settings.wpm + delta);
    recalcTargetRampRate();
    updateWpmDisplay();
    // If playing, reschedule next tick at new speed without skipping the current word
    if (playing) {
      clearTimeout(timer);
      const delay = getDelay(Math.max(0, currentIndex - 1));
      timer = setTimeout(tick, delay);
    }
  }

  // ── Target speed ramp ──
  // Logistic S-curve: slow start, fast middle, slow finish
  function logisticEase(t) {
    const k = 10;
    const mid = 0.5;
    const raw = 1 / (1 + Math.exp(-k * (t - mid)));
    const low = 1 / (1 + Math.exp(-k * (0 - mid)));
    const high = 1 / (1 + Math.exp(-k * (1 - mid)));
    return (raw - low) / (high - low);
  }

  function initTargetRamp() {
    targetRampStartWpm = settings.wpm;
    targetRampWordsPlayed = 0;
    const avgWpm = (settings.wpm + settings.targetWpm) / 2;
    targetRampTotalWords = Math.max(1, avgWpm * settings.targetWpmRampMinutes);
  }

  function recalcTargetRampRate() {
    if (!targetRampActive || !settings.targetWpm || settings.wpm >= settings.targetWpm) return;
    initTargetRamp();
  }

  function toggleTargetRamp() {
    if (!settings.targetWpm || settings.targetWpm <= 0) return;
    targetRampActive = !targetRampActive;
    if (targetRampActive) initTargetRamp();
    updateWpmDisplay();
  }

  function applyTargetRamp() {
    if (!targetRampActive || !settings.targetWpm || settings.targetWpm <= 0) return;
    if (settings.wpm >= settings.targetWpm) {
      settings.wpm = settings.targetWpm;
      updateWpmDisplay();
      return;
    }
    targetRampWordsPlayed++;
    const t = Math.min(targetRampWordsPlayed / targetRampTotalWords, 1);
    const eased = logisticEase(t);
    const newWpm = Math.round(targetRampStartWpm + (settings.targetWpm - targetRampStartWpm) * eased);
    settings.wpm = Math.min(newWpm, settings.targetWpm);
    updateWpmDisplay();
  }

  function updateWpmDisplay() {
    if (targetRampActive && settings.targetWpm > 0) {
      wpmDisplay.innerHTML = "<span style=\"color:var(--orp)\">" + settings.wpm + "</span> \u2192 <em>" + settings.targetWpm + "</em> WPM";
    } else {
      wpmDisplay.textContent = settings.wpm + " WPM";
    }
  }

  // ── Theme ──
  function isDark() {
    if (settings.darkMode === "dark") return true;
    if (settings.darkMode === "light") return false;
    // "system" or legacy boolean fallback
    if (settings.darkMode === true) return true;
    if (settings.darkMode === false) return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function applyTheme() {
    const root = document.documentElement;
    const dark = isDark();
    root.style.setProperty("--bg", dark ? settings.darkBackgroundColor : settings.backgroundColor);
    root.style.setProperty("--text", dark ? settings.darkTextColor : settings.textColor);
    root.style.setProperty("--orp", dark ? settings.darkOrpColor : settings.orpColor);
    root.style.setProperty("--focus-line", dark ? settings.darkFocusLineColor : settings.focusLineColor);
    root.style.setProperty("--focus-line-w", settings.focusLineWidth + "px");
    root.style.setProperty("--focus-line-h", settings.focusLineHeight + "px");
    root.style.setProperty("--font-size", settings.fontSize + "px");
    root.style.setProperty("--context-opacity", settings.contextOpacity);
    document.body.style.fontFamily = settings.fontFamily;
  }


  // ── Event handlers ──
  document.addEventListener("keydown", (e) => {
    // Don't capture if overlay is visible (except space to start)
    if (!startOverlay.classList.contains("hidden")) {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        start();
      }
      return;
    }

    const key = e.key;

    if (key === settings.keyPause) {
      e.preventDefault();
      togglePause();
    } else if (key === settings.keySlower) {
      e.preventDefault();
      adjustSpeed(-settings.wpmStep);
    } else if (key === settings.keyFaster) {
      e.preventDefault();
      adjustSpeed(settings.wpmStep);
    } else if (key === settings.keyWordBack) {
      e.preventDefault();
      wordBack();
    } else if (key === settings.keyWordForward) {
      e.preventDefault();
      wordForward();
    } else if (key === settings.keyParagraphBack) {
      e.preventDefault();
      paragraphBack();
    } else if (key === settings.keyParagraphForward) {
      e.preventDefault();
      paragraphForward();
    } else if (key === "w" || key === "W") {
      e.preventDefault();
      toggleTargetRamp();
    } else if (key === "c" || key === "C") {
      e.preventDefault();
      toggleSkipCitations();
    } else if (key === "Escape") {
      if (!tocOverlay.classList.contains("hidden")) {
        tocOverlay.classList.add("hidden");
      }
    }
  });

  function toggleSkipCitations() {
    settings.skipCitations = !settings.skipCitations;
    saveSettings(settings);
    updateSkipCitationsUI();
    if (!playing && startOverlay.classList.contains("hidden") && currentIndex >= 0 && currentIndex < words.length) {
      displayWord(currentIndex);
    }
  }

  // Button controls
  btnPause.addEventListener("click", togglePause);
  document.getElementById("btn-word-back").addEventListener("click", wordBack);
  document.getElementById("btn-word-fwd").addEventListener("click", wordForward);
  document.getElementById("btn-para-back").addEventListener("click", paragraphBack);
  document.getElementById("btn-para-fwd").addEventListener("click", paragraphForward);
  document.getElementById("btn-slower").addEventListener("click", () => adjustSpeed(-settings.wpmStep));
  document.getElementById("btn-faster").addEventListener("click", () => adjustSpeed(settings.wpmStep));
  if (btnSkipCitations) btnSkipCitations.addEventListener("click", toggleSkipCitations);
  updateSkipCitationsUI();

  // ── ToC ──

  function buildToc() {
    tocList.innerHTML = "";
    if (headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = "No headings found in this text.";
      tocList.appendChild(empty);
      return;
    }
    for (const h of headings) {
      const btn = document.createElement("button");
      btn.className = "toc-item toc-h" + h.level;
      btn.textContent = h.text;
      btn.addEventListener("click", () => {
        tocOverlay.classList.add("hidden");
        if (playing) pause();
        navigateTo(h.wordIndex);
        if (!playing) {
          highlightCurrentInFulltext();
        }
      });
      tocList.appendChild(btn);
    }
  }

  document.getElementById("btn-toc").addEventListener("click", () => {
    buildToc();
    tocOverlay.classList.toggle("hidden");
  });
  document.getElementById("toc-close").addEventListener("click", () => {
    tocOverlay.classList.add("hidden");
  });
  tocOverlay.addEventListener("click", (e) => {
    if (e.target === tocOverlay) tocOverlay.classList.add("hidden");
  });

  // Start overlay
  function start() {
    startOverlay.classList.add("hidden");
    const first = nextReadableIndex(0);
    currentIndex = first < words.length ? first : 0;
    displayWord(currentIndex);
    play();
  }

  startOverlay.addEventListener("click", start);

  // Window resize: reposition
  window.addEventListener("resize", () => {
    focusLinesPlaced = false;
    if (startOverlay.classList.contains("hidden") && currentIndex >= 0 && currentIndex < words.length) {
      positionWord();
    }
  });

  // Reposition once webfont finishes loading so focus lines match real metrics
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      focusLinesPlaced = false;
      if (startOverlay.classList.contains("hidden") && currentIndex >= 0 && currentIndex < words.length) {
        positionWord();
      }
    });
  }
})();
