const ALLOWED_BLOCK_TAGS = new Set(["p", "div", "h2", "h3", "blockquote"]);
const ALLOWED_INLINE_TAGS = new Set(["strong", "b", "em", "i", "u", "br"]);

function safeHref(value) {
  const href = String(value || "").trim();
  if (/^(https?:|mailto:)/i.test(href)) return href;
  return "";
}

/**
 * Keep the small HTML vocabulary produced by the message editor. This is
 * intentionally strict because message HTML is displayed in the dashboard
 * and sent to email recipients.
 */
export function sanitizeRichTextHtml(value) {
  const openTags = [];
  let html = String(value || "")
    .replace(/<!--([\s\S]*?)-->/g, "")
    .replace(/<\s*(script|style|iframe|object|embed|form|svg|math)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, "");

  html = html.replace(/<\/?([a-z][\w-]*)([^>]*)>/gi, (match, rawTag, rawAttributes = "") => {
    const tag = String(rawTag).toLowerCase();
    const isClosing = /^<\//.test(match);
    if (isClosing) {
      const index = openTags.lastIndexOf(tag);
      if (index < 0) return "";
      return openTags.splice(index).reverse().map((openTag) => `</${openTag}>`).join("");
    }

    if (tag === "ul" || tag === "ol" || tag === "li" || ALLOWED_BLOCK_TAGS.has(tag) || ALLOWED_INLINE_TAGS.has(tag)) {
      if (tag !== "br") openTags.push(tag);
      return `<${tag}>`;
    }
    if (tag === "a") {
      const hrefMatch = String(rawAttributes).match(/\bhref\s*=\s*["']([^"']+)["']/i);
      const href = safeHref(hrefMatch?.[1]);
      if (href) openTags.push(tag);
      return href
        ? `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer">`
        : "";
    }
    return "";
  });

  // Quote removal can cut through nested email wrappers. Close every retained
  // element so expansion controls and the composer stay outside the message.
  // This also repairs already-saved fragments from earlier imports.
  html += openTags.reverse().map((tag) => `</${tag}>`).join("");
  return linkifyPlainUrls(html).trim();
}

/**
 * Remove the quoted history that mail clients append to replies while
 * preserving the formatting of the new message. This is deliberately
 * conservative: only explicit mail quote containers or a reply attribution
 * mark the start of history. Ordinary blockquotes may be part of the reply.
 * Pass the result through sanitizeRichTextHtml to close any cut wrappers.
 */
export function stripQuotedReplyHtml(value) {
  let html = String(value || "");
  if (!html.trim()) return "";

  const quoteContainer = html.match(/<(?:div|blockquote)\b[^>]*(?:class|id)\s*=\s*["'][^"']*\b(?:gmail_quote|yahoo_quoted|protonmail_quote|moz-cite-prefix)\b[^"']*["'][^>]*>|<blockquote\b[^>]*\btype\s*=\s*["']cite["'][^>]*>/i);
  // Do not let "On ... wrote:" span unrelated paragraphs in the new message.
  const marker = html.match(/(?:<div\b[^>]*>|<p\b[^>]*>|<br\s*\/?\s*>|^)\s*(?:-{2,}\s*Original Message\s*-{2,}|On\b(?:(?!<\/?(?:div|p|blockquote|ul|ol|li|h[1-6])\b)[\s\S]){0,700}?\bwrote\s*:)/i);
  const quoteStarts = [quoteContainer?.index, marker?.index].filter((index) => index !== undefined);
  if (quoteStarts.length) html = html.slice(0, Math.min(...quoteStarts));
  return html.trim();
}

function linkifyPlainUrls(html) {
  let insideAnchor = false;
  return String(html || "").split(/(<[^>]+>)/g).map((part) => {
    if (!part) return part;
    if (/^<a\b/i.test(part)) {
      insideAnchor = true;
      return part;
    }
    if (/^<\/a>/i.test(part)) {
      insideAnchor = false;
      return part;
    }
    if (part.startsWith("<") || insideAnchor) return part;
    return part.replace(/(https?:\/\/[^\s<]+)/gi, (url) => {
      const trailingMatch = url.match(/[.,!?;:'")\]}]+$/);
      const punctuation = trailingMatch?.[0] || "";
      const cleanUrl = punctuation ? url.slice(0, -punctuation.length) : url;
      return `<a href="${escapeAttribute(cleanUrl)}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>${punctuation}`;
    });
  }).join("");
}

function escapeAttribute(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("\"", "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeText(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#039;");
}

export function richTextHtmlFromPlainText(value) {
  const normalized = String(value || "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";
  return normalized.split("\n").map((line) => {
    const escaped = escapeText(line);
    const linked = escaped.replace(/(https?:\/\/[^\s<]+)/gi, (url) => (
      `<a href="${escapeAttribute(url)}" target="_blank" rel="noopener noreferrer">${url}</a>`
    ));
    return `<p>${linked || "<br>"}</p>`;
  }).join("");
}
