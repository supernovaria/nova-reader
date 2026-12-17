/**
 * Clean-ups for arXiv / LaTeXML HTML (and the skip links many sites carry), applied
 * before Defuddle sees the page. Selectors are LaTeXML's own classes, so they match
 * any LaTeXML document, not one paper. Every LaTeXML clean-up runs only on a LaTeXML
 * document (`isLatexmlDocument`), so ordinary pages that happen to share a class or id
 * fragment keep their content.
 */

const LATEXML_ROOT = '.ltx_page_main, .ltx_document';

/** True when `root` is, sits in, or contains a LaTeXML page (`.ltx_page_main` / `.ltx_document`). */
export function isLatexmlDocument(root: Element): boolean {
  return Boolean(root.closest(LATEXML_ROOT) || root.querySelector(LATEXML_ROOT));
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const SKIP_LINK_RE = /^skip\s+(?:to|navigation)\b/i;

/**
 * Page furniture above the article: skip links ("Skip to main content"; once our
 * in-page-link protection strips their class, Defuddle no longer recognises them; any page),
 * and on LaTeXML pages only: arXiv's "arXiv:2407.04622v2 [cs.LG] 12 Jul 2024" watermark
 * (`#watermark-tr` in the infobox) and LaTeXML's leftovers of unknown macros (`\reportnumber`
 * with its argument "001").
 */
export function removePageFurniture(root: Element): void {
  for (const a of Array.from(root.querySelectorAll('a[href^="#"]'))) {
    if (SKIP_LINK_RE.test(normalizeWhitespace(a.textContent ?? ''))) a.remove();
  }
  if (!isLatexmlDocument(root)) return;
  for (const el of Array.from(root.querySelectorAll('div#watermark-tr'))) {
    el.remove();
  }
  // An unknown macro is printed as `.ltx_ERROR` followed by its argument. A paragraph
  // holding nothing else but a short argument ("001") is junk; otherwise drop the macro name.
  for (const err of Array.from(root.querySelectorAll('.ltx_ERROR, .ltx_error'))) {
    if (!err.isConnected) continue;
    const para = err.closest('.ltx_para, p');
    err.remove();
    if (para && normalizeWhitespace(para.textContent ?? '').length <= 12 && !para.querySelector('img, math, nova-math, table')) {
      para.remove();
    }
  }
}

const NOTE_AFFILIATION_RE =
  /^(?:equal(?:ly)?\s+contribut|corresponding|correspondence|work\s+(?:done|performed)|contributed\s+equally|[*†‡§¶]+$)/i;

/**
 * LaTeXML author blocks read as "Zachary Kenton Affiliation: Equal contributions
 * Affiliation: Google DeepMind Noah Y. Siegel Affiliation: …". Replace them with one
 * line: the names, then each affiliation once ("A, B, C (Google DeepMind; OpenAI)").
 * Thanks notes, footnote marks and e-mail addresses are left out.
 */
export function compactAuthors(root: Element): void {
  if (!isLatexmlDocument(root)) return;
  const doc = root.ownerDocument;
  for (const block of Array.from(root.querySelectorAll('.ltx_authors'))) {
    const names: string[] = [];
    const affiliations: string[] = [];
    const addAffiliation = (raw: string) => {
      const text = normalizeWhitespace(raw).replace(/^affiliation:\s*/i, '').replace(/[,;]\s*$/, '');
      if (!text || NOTE_AFFILIATION_RE.test(text) || /@/.test(text)) return;
      if (!affiliations.includes(text)) affiliations.push(text);
    };

    for (const creator of Array.from(block.querySelectorAll('.ltx_creator'))) {
      const person = creator.querySelector('.ltx_personname');
      if (!person) continue;
      const clone = person.cloneNode(true) as Element;
      for (const junk of Array.from(clone.querySelectorAll('.ltx_note, sup, .ltx_author_notes'))) junk.remove();
      // Lines after the name (<br>) are usually the affiliation
      const lines: string[] = [];
      let current = '';
      for (const node of Array.from(clone.childNodes)) {
        if (node.nodeType === 1 && (node as Element).tagName.toLowerCase() === 'br') {
          lines.push(current);
          current = '';
        } else {
          current += node.textContent ?? '';
        }
      }
      lines.push(current);
      const [name, ...rest] = lines.map(normalizeWhitespace).filter(Boolean);
      if (!name) continue;
      for (const part of name.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean)) {
        if (!names.includes(part)) names.push(part);
      }
      rest.forEach(addAffiliation);
      for (const contact of Array.from(creator.querySelectorAll('.ltx_contact.ltx_role_affiliation, .ltx_contact.ltx_role_address'))) {
        const c = contact.cloneNode(true) as Element;
        for (const junk of Array.from(c.querySelectorAll('.ltx_contact_name, .ltx_note, sup'))) junk.remove();
        addAffiliation(c.textContent ?? '');
      }
    }
    if (names.length === 0) continue;

    const p = doc.createElement('p');
    p.textContent = names.join(', ') + (affiliations.length ? ` (${affiliations.join('; ')})` : '');
    const wrapper = doc.createElement('div');
    wrapper.appendChild(p);
    block.replaceWith(wrapper);
  }
}

function stripClasses(el: Element): void {
  el.removeAttribute('class');
  el.removeAttribute('id');
  for (const child of Array.from(el.querySelectorAll('[class], [id]'))) {
    child.removeAttribute('class');
    child.removeAttribute('id');
  }
}

/**
 * Defuddle turns `ul.ltx_biblist` into its own footnote list and moves it to the very
 * end of the page (after the appendices), and deletes every entry's label
 * (`.ltx_tag_bibitem`), so the References section reads as one word. Rebuild the list
 * from class-less elements first, one item per entry:
 * - numbered labels 1, 2, 3 … become an ordered list (the reader prints the numbers);
 * - author-year labels ("Agarwal et al. (2024a)") stay in front of the entry, in bold
 *   and without the parentheses, so citation cards can match "(Agarwal et al., 2024a)"
 *   and the label is not mistaken for a citation itself;
 * - anything else (alpha keys such as "[VSP+17]") is kept as printed.
 */
export function normalizeBibliography(root: Element): void {
  if (!isLatexmlDocument(root)) return;
  const doc = root.ownerDocument;
  for (const list of Array.from(root.querySelectorAll('.ltx_biblist'))) {
    const items = Array.from(list.querySelectorAll(':scope > .ltx_bibitem, :scope > li'));
    if (items.length === 0) continue;
    const tags = items.map((li) => normalizeWhitespace(li.querySelector('.ltx_tag_bibitem, .ltx_tag')?.textContent ?? ''));
    const numbers = tags.map((t) => /^\[?(\d{1,4})[\].]?$/.exec(t)?.[1]);
    const sequential = numbers.every((n, i) => n !== undefined && Number(n) === i + 1);
    const out = doc.createElement(sequential ? 'ol' : 'ul');

    items.forEach((li, i) => {
      const item = doc.createElement('li');
      const tag = tags[i];
      if (tag && !sequential) {
        const authorYear = /\s/.test(tag) && /\b(?:1[5-9]\d\d|20\d\d)[a-z]?\b/.test(tag);
        if (authorYear) {
          const label = tag.replace(/^\[|\]$/g, '').replace(/\(\s*((?:1[5-9]\d\d|20\d\d)[a-z]?)\s*\)/, '$1').replace(/[.,;:]+$/, '');
          const strong = doc.createElement('strong');
          strong.textContent = `${label}.`;
          item.append(strong, ' ');
        } else {
          item.append(`${tag} `);
        }
      }
      const blocks = Array.from(li.querySelectorAll(':scope > .ltx_bibblock'));
      const parts: Node[] = blocks.length
        ? blocks
        : Array.from(li.childNodes).filter((n) => !(n.nodeType === 1 && (n as Element).matches('.ltx_tag, .ltx_tag_bibitem')));
      // Flattened into the item: Defuddle drops whitespace-only nodes between inline
      // elements, which would glue "2024." to "R. Agarwal" and one block to the next
      parts.forEach((part) => {
        const moved = part.nodeType === 1 ? Array.from(part.childNodes) : [part.cloneNode(true)];
        for (const node of moved) item.appendChild(node);
        item.append(' ');
      });
      item.normalize();
      stripClasses(item);
      if (normalizeWhitespace(item.textContent ?? '')) out.appendChild(item);
    });
    list.replaceWith(out);
  }
}
