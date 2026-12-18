import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { cardOfLink, linkCard, linkProfile } from "../lib/knowledge-links.js";

// The places a card names, made into links the page can follow.

describe("a card's turns and pages", () => {
  test("each turn there is becomes a link; the first carries the word", () => {
    assert.equal(linkCard("- IND-CPA [turn 1, 2]", [1, 2, 3]), "- IND-CPA [turn 1](turn:1), [2](turn:2)");
    assert.equal(linkCard("asked [turn 12]。", [12]), "asked [turn 12](turn:12)。");
    assert.equal(linkCard("[turns 3–5, 9]", [3, 4, 5, 9]), "[turn 3–5](turn:3), [9](turn:9)");
  });

  test("a number that is no turn of this paper stays words, and nothing else is touched", () => {
    assert.equal(linkCard("[turn 7, 8]", [8]), "turn 7, [8](turn:8)");
    assert.equal(linkCard("[turn 99]", [1]), "[turn 99]");
    assert.equal(linkCard("[turn soon]", [1]), "[turn soon]");
    assert.equal(linkCard("see [27] and [the paper](https://example.com)", [27]), "see [27] and [the paper](https://example.com)");
    // Already a link
    assert.equal(linkCard("[turn 1](turn:1)", [1]), "[turn 1](turn:1)");
  });

  test("pages, each to the first it names", () => {
    assert.equal(linkCard("It encrypts [p. 2].", []), "It encrypts [p. 2](paper:2).");
    assert.equal(linkCard("[p. 2, p. 4–5]", []), "[p. 2](paper:2), [p. 4–5](paper:4)");
    assert.equal(linkCard("[p. 5-8]", []), "[p. 5-8](paper:5)");
    assert.equal(linkCard("[pp. 9–13]", []), "[pp. 9–13](paper:9)");
    assert.equal(linkCard("[p. 10, Figure 6]", []), "[p. 10, Figure 6]");
  });
});

describe("the papers a profile names", () => {
  test("linked to their cards; one without a card is its name alone", () => {
    const text = "读得最多的是 [FINCH](card:FINCH002) 和 [Wren](card:WREN0003)，还有 [某篇](card:GONE)。";
    assert.equal(linkProfile(text, ["FINCH002", "WREN0003"]), "读得最多的是 [FINCH](#card-FINCH002) 和 [Wren](#card-WREN0003)，还有 某篇。");
  });

  test("a card's link read back, whatever its id is written in", () => {
    const id = "一篇-博客-文章-pdf";
    const linked = linkProfile(`[DSEC](card:${id})`, [id]);
    assert.equal(cardOfLink(/\((.*)\)/.exec(linked)![1]), id);
    assert.equal(cardOfLink("https://example.com"), null);
    assert.equal(cardOfLink(undefined), null);
  });
});
