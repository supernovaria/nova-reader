// Content script: extracts main article text from the page

(function () {
  // Listen for messages from the popup
  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.action === "extractText") {
      const result = extractMainContent();
      sendResponse(result);
    }
    return true; // keep channel open for async
  });

  function extractMainContent() {
    // Strategy 1: Look for <article> element
    const article = document.querySelector("article");
    if (article) {
      return cleanText(article);
    }

    // Strategy 2: Look for common main-content selectors
    const selectors = [
      '[role="main"]',
      "main",
      ".post-content",
      ".article-content",
      ".entry-content",
      ".story-body",
      ".article-body",
      "#article-body",
      ".post-body",
      ".content-body",
      ".article__body",
      ".story-content",
      ".main-content",
      "#main-content",
      ".page-content",
    ];

    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const result = cleanText(el);
        if (result.text && result.text.split(/\s+/).length > 30) {
          return result;
        }
      }
    }

    // Strategy 3: Find the element with the most <p> children (heuristic)
    const allContainers = document.querySelectorAll(
      "div, section, article, main"
    );
    let bestEl = null;
    let bestScore = 0;

    for (const container of allContainers) {
      const paragraphs = container.querySelectorAll("p");
      let score = 0;
      for (const p of paragraphs) {
        const words = p.textContent.trim().split(/\s+/).length;
        if (words > 5) score += words;
      }
      if (score > bestScore) {
        bestScore = score;
        bestEl = container;
      }
    }

    if (bestEl && bestScore > 50) {
      return cleanText(bestEl);
    }

    // Fallback: body text
    return cleanText(document.body);
  }

  // Resolve the best image URL from an <img> element, handling lazy-loading and srcset
  function resolveImgSrc(img) {
    // 1. Try lazy-loading data attributes (most common lazy-load patterns)
    const lazyAttrs = ["data-src", "data-lazy-src", "data-original", "data-full-src",
                        "data-hi-res-src", "data-lazy", "data-source"];
    for (const attr of lazyAttrs) {
      const val = img.getAttribute(attr);
      if (val && !val.startsWith("data:")) {
        try { return new URL(val, document.baseURI).href; } catch {}
      }
    }

    // 2. Try srcset — pick the largest candidate
    const srcset = img.getAttribute("srcset") || img.getAttribute("data-srcset");
    if (srcset) {
      const best = parseSrcsetBest(srcset);
      if (best) {
        try { return new URL(best, document.baseURI).href; } catch {}
      }
    }

    // 3. Check parent <picture> for <source> srcset
    const picture = img.closest("picture");
    if (picture) {
      const sources = picture.querySelectorAll("source");
      for (const source of sources) {
        const ss = source.getAttribute("srcset") || source.getAttribute("data-srcset");
        if (ss) {
          const best = parseSrcsetBest(ss);
          if (best) {
            try { return new URL(best, document.baseURI).href; } catch {}
          }
        }
      }
    }

    // 4. Fall back to src (skip tiny data-URI placeholders)
    const src = img.getAttribute("src") || "";
    if (!src || (src.startsWith("data:") && src.length < 200)) return "";
    try { return new URL(src, document.baseURI).href; } catch {}
    return "";
  }

  // Parse a srcset string and return the URL of the largest candidate
  function parseSrcsetBest(srcset) {
    let best = "";
    let bestSize = 0;
    for (const part of srcset.split(",")) {
      const tokens = part.trim().split(/\s+/);
      if (tokens.length === 0) continue;
      const url = tokens[0];
      if (!url) continue;
      let size = 1;
      if (tokens[1]) {
        const desc = tokens[1];
        if (desc.endsWith("w")) size = parseInt(desc) || 1;
        else if (desc.endsWith("x")) size = (parseFloat(desc) || 1) * 1000;
      }
      if (size > bestSize) {
        bestSize = size;
        best = url;
      }
    }
    return best;
  }

  function cleanText(element) {
    // Clone to avoid modifying the page
    const clone = element.cloneNode(true);

    // Before removing noscript, inline any <img> tags inside them
    // (many lazy-loading implementations hide the real img in noscript)
    clone.querySelectorAll("noscript").forEach((ns) => {
      const tmp = document.createElement("div");
      tmp.innerHTML = ns.textContent || ns.innerHTML;
      const imgs = tmp.querySelectorAll("img");
      for (const img of imgs) {
        ns.parentNode.insertBefore(img, ns);
      }
    });

    // Remove elements that aren't part of the article.
    // Note: selectors run against the cloned subtree, so anchors like "body > X"
    // never match — use tag-level or class-level selectors instead.
    const removeSelectors = [
      "script", "style", "noscript", "iframe",
      "nav", "footer",
      "header[role='banner']", "#header", ".site-header", "#site-header",
      ".sidebar", ".nav", ".menu", ".ad", ".advertisement",
      ".social-share", ".share-buttons", ".comments",
      ".related", ".recommended", ".newsletter",
      "[aria-hidden='true']",
    ];
    for (const sel of removeSelectors) {
      clone.querySelectorAll(sel).forEach((el) => el.remove());
    }

    // Replace <br> with newline text nodes so textContent preserves line breaks
    clone.querySelectorAll("br").forEach((br) => {
      br.replaceWith(document.createTextNode("\n"));
    });

    // Mark superscript/subscript with Unicode markers so they render properly
    // Using private-use-area characters as delimiters
    clone.querySelectorAll("sup").forEach((el) => {
      el.before(document.createTextNode("\uE000")); // SUP_START
      el.after(document.createTextNode("\uE001"));  // SUP_END
    });
    clone.querySelectorAll("sub").forEach((el) => {
      el.before(document.createTextNode("\uE002")); // SUB_START
      el.after(document.createTextNode("\uE003"));  // SUB_END
    });

    // Mark <a href> spans with PUA markers so the reader can identify link words.
    // URLs are collected in document order and returned alongside the text.
    const linkUrls = [];
    clone.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href");
      if (!href || href.startsWith("javascript:")) return;
      if (!a.textContent.trim()) return;
      let url = href;
      try { url = new URL(href, document.baseURI).href; } catch {}
      linkUrls.push(url);
      a.prepend(document.createTextNode(""));
      a.append(document.createTextNode(""));
    });

    // Get text content, preserving paragraph breaks, heading info, and images.
    // Filter to *leaf* blocks — skip containers (e.g. <blockquote>, <li>, <td>)
    // whose descendants are also blocks, since their textContent smushes children
    // together with no whitespace (producing bugs like "down.It" at <p> boundaries).
    const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, dd, dt, figcaption, img";
    const allBlocks = Array.from(clone.querySelectorAll(BLOCK_SELECTOR));
    const blockSet = new Set(allBlocks);
    const blocks = allBlocks.filter((b) => {
      if (b.tagName.toLowerCase() === "img") return true;
      for (const desc of b.querySelectorAll(BLOCK_SELECTOR)) {
        if (blockSet.has(desc)) return false;
      }
      return true;
    });

    if (blocks.length > 0) {
      const parts = [];
      const structuredBlocks = [];
      const seenImgSrc = new Set(); // deduplicate (lazy + noscript can yield same URL)
      for (const block of blocks) {
        const tag = block.tagName.toLowerCase();

        // Handle images
        if (tag === "img") {
          const src = resolveImgSrc(block);
          if (!src || seenImgSrc.has(src)) continue;
          // Skip tiny images (icons, spacers, tracking pixels)
          const w = parseInt(block.getAttribute("width")) || 0;
          const h = parseInt(block.getAttribute("height")) || 0;
          if ((w > 0 && w < 80) || (h > 0 && h < 80)) continue;
          // Skip common non-content patterns
          if (/tracking|pixel|spacer|badge|avatar|logo|icon/i.test(src)) continue;
          // Skip data-URI placeholders (tiny base64 blobs used for lazy loading)
          if (src.startsWith("data:") && src.length < 200) continue;
          seenImgSrc.add(src);
          structuredBlocks.push({ type: "image", src, alt: block.alt || "" });
          continue;
        }

        const rawText = block.textContent.trim();
        if (!rawText) continue;
        const headingMatch = tag.match(/^h([1-6])$/);

        // Split on newlines (from <br> tags) to create separate blocks
        const subTexts = rawText.split(/\n/).map(s => s.trim()).filter(Boolean);
        for (const text of subTexts) {
          parts.push(text);
          if (headingMatch) {
            structuredBlocks.push({ type: "heading", level: parseInt(headingMatch[1]), text });
          } else {
            structuredBlocks.push({ type: "paragraph", text });
          }
        }
      }
      return { text: parts.join("\n\n"), blocks: structuredBlocks, linkUrls };
    }

    // If no block elements found, just use textContent
    const text = clone.textContent
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return { text, blocks: null, linkUrls };
  }
})();
