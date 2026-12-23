export const latestReplyHtml = `<p>Hi James,</p>
<p>Thanks very much for sharing your concerns. We understand the importance of having clear pricing before presenting the proposal to your supervisor.</p>
<p>To confirm, the pricing for your requirements is as follows:</p>
<ul>
  <li>WCAG 2.1 AA Desktop + Mobile Audit: $4,250</li>
  <li>Technical Support / Validation (Lite Plan, up to 5 hours): $700</li>
  <li>VPAT Service (WCAG Edition, 2 final ACRs): $700</li>
</ul>
<p><strong>Total Agreement Cost: $5,650.</strong></p>
<p>Accessibility Tracker is purchased separately, starting at $19/month.</p>
<p>You'll receive a detailed audit report with remediation recommendations. If additional validation hours are required, we'll let you know in advance.</p>
<p>The above reflects our current pricing for the defined scope. If you have a specific budget in mind, we'd be happy to revisit the scope to see where costs could be reduced.</p>
<p>Thanks very much.</p>
<p>Client Support, <a href="https://accessible.org/">Accessible.org</a>, LLC</p>`;

export const replyWithHistoryHtml = `<div><div>${latestReplyHtml}
<div>On Wednesday, 23 December 2026 at 3:23 AM, James &lt;james@example.com&gt; wrote:</div>
<blockquote><div>Previous client question.</div>
  <blockquote><div>Even older reply.</div></blockquote>
</blockquote></div></div>`;

// The previous importer saved this fragment without closing its two wrappers.
export const previouslySavedReplyHtml = `<div><div>${latestReplyHtml}`;
