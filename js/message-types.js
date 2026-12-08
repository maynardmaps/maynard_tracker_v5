(function (global) {
  "use strict";

  const known = new Set(["ok", "assist", "urgent", "text", "sos", "sos-cancelled"]);

  function classify(type, text) {
    const label = String(type || "").trim().toLowerCase();
    if (known.has(label)) return label;
    const isPuck = /^puck(?:\s*[-:]|$)/.test(label);
    const value = (isPuck && label !== "puck" ? label : String(text || "").trim().toLowerCase())
      .replace(/^puck\s*[-:]\s*/, "").replace(/\s+/g, " ");
    if (value === "all ok") return "ok";
    if (value === "urgent assistance required") return "urgent";
    if (value === "we're ok, but assistance needed") return "assist";
    return isPuck ? "assist" : "text";
  }

  function needsAttention(type) {
    return type === "assist" || type === "urgent" || type === "text" || type === "sos";
  }

  global.MaynardMessageTypes = { classify, needsAttention };
})(globalThis);
