import assert from "node:assert/strict";
import { test } from "node:test";
import { customerDocLink, quoPdfText } from "../src/lib/quoPdf.ts";

test("a Quo PDF text sends the secure document link and does not claim the file is attached", () => {
  const link = "https://quorradispatch.com/app/quote.html?t=abc123";
  const text = quoPdfText({ kind: "quote", title: "AC tune-up", amount: "$285.00", link });
  assert.equal(text, "Your quote for AC tune-up ($285.00): https://quorradispatch.com/app/quote.html?t=abc123");
  assert.equal(text.includes(link), true);
  assert.equal(/attach/i.test(text), false);

  const invoice = quoPdfText({ kind: "invoice", title: "Repair", amount: "$90.00", link: "https://quorradispatch.com/app/portal.html?t=tok" });
  assert.equal(invoice.startsWith("Your invoice for Repair"), true);
  assert.equal(invoice.endsWith("https://quorradispatch.com/app/portal.html?t=tok"), true);
});

test("sample preview links are not treated as the customer's document", () => {
  assert.equal(customerDocLink("https://quorradispatch.com/app/quote.html?t=abc"), "https://quorradispatch.com/app/quote.html?t=abc");
  assert.equal(customerDocLink("https://quorradispatch.com/app/portal.html?demo=1"), null);
  assert.equal(customerDocLink("https://quorradispatch.com/app/portal.html?demo=1&x=1"), null);
  assert.equal(customerDocLink(""), null);
  assert.equal(customerDocLink(null), null);
});
