import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeRichTextHtml, stripQuotedReplyHtml } from "../src/messageFormatting.js";
import { latestReplyHtml, replyWithHistoryHtml, previouslySavedReplyHtml } from "./fixtures/message-reply.js";

const displayHtml = (value) => sanitizeRichTextHtml(stripQuotedReplyHtml(value));

test("a nested Proton reply retains every paragraph and service and closes its wrappers", () => {
  const result = displayHtml(replyWithHistoryHtml);
  assert.equal(result, `<div><div>${sanitizeRichTextHtml(latestReplyHtml)}</div></div>`);
  assert.doesNotMatch(result, /Previous client question|Even older reply|wrote:/);
  assert.match(result, /Technical Support \/ Validation/);
  assert.match(result, /VPAT Service/);
  assert.match(result, /Total Agreement Cost/);
  assert.match(result, /Client Support/);
});

test("existing imports with unclosed wrappers are repaired at display time", () => {
  const result = displayHtml(previouslySavedReplyHtml);
  assert.equal(result, `<div><div>${sanitizeRichTextHtml(latestReplyHtml)}</div></div>`);
});

test("nested and partially closed tags cannot swallow the surrounding message controls", () => {
  assert.equal(sanitizeRichTextHtml("</div><div><p>Hello <strong>client</div>"),
    "<div><p>Hello <strong>client</strong></p></div>");
  assert.equal(sanitizeRichTextHtml("<div><p>Hello<br>world"), "<div><p>Hello<br>world</p></div>");
});

test("a standalone quotation in the sender's message is retained", () => {
  const html = "<p>You asked:</p><blockquote>Can validation be included?</blockquote><p>Yes, it is included.</p>";
  assert.equal(displayHtml(html), html);
});

test("an On paragraph is not mistaken for an attribution in a later paragraph", () => {
  const html = "<div><p>On pricing, these are all the details.</p><p>The question you wrote:</p><blockquote>Is validation included?</blockquote><p>Yes, it is included.</p></div>";
  assert.equal(displayHtml(html), html);
});

for (const className of ["protonmail_quote", "gmail_quote", "yahoo_quoted", "moz-cite-prefix"]) {
  test(`${className} history is excluded without removing the new reply`, () => {
    const html = `<div><p>Complete latest reply.</p><div class="${className}"><div>Previous email.</div><blockquote>Older email.</blockquote></div></div>`;
    assert.equal(displayHtml(html), "<div><p>Complete latest reply.</p></div>");
  });
}

test("explicit cited history and original-message separators are excluded", () => {
  assert.equal(displayHtml('<div><p>Latest reply.</p><blockquote type="cite"><p>Previous email.</p></blockquote></div>'),
    "<div><p>Latest reply.</p></div>");
  assert.equal(displayHtml("<div><p>Latest reply.</p><p>-----Original Message-----</p><p>Previous email.</p></div>"),
    "<div><p>Latest reply.</p></div>");
});

test("an attribution with an inline sender link and a line break is recognized", () => {
  const html = '<div><p>Latest reply.</p><div>On Wednesday, 23 December 2026,<br><a href="mailto:james@example.com">James</a> wrote:</div><blockquote>Previous email.</blockquote></div>';
  assert.equal(displayHtml(html), "<div><p>Latest reply.</p></div>");
});

test("HTML-only messages retain lists, emphasis and safe links", () => {
  const html = '<div><h2>Summary</h2><ol><li><strong>First</strong></li><li><em>Second</em></li></ol><a href="https://example.com/">Read more</a></div>';
  const result = displayHtml(html);
  assert.match(result, /<h2>Summary<\/h2><ol><li><strong>First<\/strong><\/li><li><em>Second<\/em><\/li><\/ol>/);
  assert.match(result, /href="https:\/\/example.com\/" target="_blank" rel="noopener noreferrer"/);
});

test("HTML sanitizing still removes active content and unsafe links", () => {
  const html = '<div onclick="alert(1)"><script>alert(1)</script><p><a href="javascript:alert(1)">Read</a></p></div>';
  assert.equal(sanitizeRichTextHtml(html), "<div><p>Read</p></div>");
});
