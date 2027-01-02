const KEYWORDS = new Set("def return for in if elif else while import from class try except with as pass break continue and or not True False None lambda yield async await".split(" "));
function parseInline(parent, text) {
  let i = 0;
  let buf = "";
  const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ""; } };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        flush();
        const code = document.createElement("code");
        code.appendChild(document.createTextNode(text.slice(i + 1, end)));
        parent.appendChild(code);
        i = end + 1;
        continue;
      }
    }
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end !== -1 && end > i + 2) {
        flush();
        const strong = document.createElement("strong");
        parseInline(strong, text.slice(i + 2, end));
        parent.appendChild(strong);
        i = end + 2;
        continue;
      }
    }
    if (ch === "*") {
      const end = text.indexOf("*", i + 1);
      if (end !== -1 && end > i + 1) {
        flush();
        const em = document.createElement("em");
        parseInline(em, text.slice(i + 1, end));
        parent.appendChild(em);
        i = end + 1;
        continue;
      }
    }
    if (ch === "[") {
      const close = text.indexOf("]", i + 1);
      if (close !== -1 && text[close + 1] === "(") {
        const closeParen = text.indexOf(")", close + 2);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, close);
          const url = text.slice(close + 2, closeParen).trim();
          flush();
          if (/^https?:\/\//i.test(url)) {
            const a = document.createElement("a");
            a.setAttribute("href", url);
            a.setAttribute("target", "_blank");
            a.setAttribute("rel", "noopener noreferrer");
            parseInline(a, label);
            parent.appendChild(a);
          } else {
            parent.appendChild(document.createTextNode(text.slice(i, closeParen + 1)));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
}
function splitRow(line) {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map((c) => c.trim());
}
function isSeparator(line) {
  if (!line.includes("|")) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}
function isTableStart(lines, idx) {
  return lines[idx].includes("|") && idx + 1 < lines.length && isSeparator(lines[idx + 1]);
}
function isBlockStart(lines, idx) {
  const l = lines[idx];
  return l.trimStart().startsWith("```") || /^\s{0,3}#{1,3}\s+/.test(l) || /^\s{0,3}[-*]\s+/.test(l) || /^\s{0,3}\d+\.\s+/.test(l) || isTableStart(lines, idx);
}
function highlightCode(code, text) {
  let i = 0;
  let buf = "";
  const flush = () => { if (buf) { code.appendChild(document.createTextNode(buf)); buf = ""; } };
  const span = (cls, txt) => { flush(); const s = document.createElement("span"); s.className = cls; s.appendChild(document.createTextNode(txt)); code.appendChild(s); };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "#") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      span("tok-comment", text.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (text.startsWith(ch.repeat(3), i)) {
        const quote = ch.repeat(3);
        const end = text.indexOf(quote, i + 3);
        const stop = end === -1 ? text.length : end + 3;
        span("tok-string", text.slice(i, stop));
        i = stop;
        continue;
      }
      let j = i + 1;
      while (j < text.length && text[j] !== "\n") {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === ch) { j++; break; }
        j++;
      }
      span("tok-string", text.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(text[i + 1] || ""))) {
      const m = text.slice(i).match(/^(?:0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/);
      if (m) { span("tok-number", m[0]); i += m[0].length; continue; }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = text.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      const word = m[0];
      if (KEYWORDS.has(word)) span("tok-keyword", word);
      else buf += word;
      i += word.length;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
}
function createCodeBlock(langRaw, codeText) {
  const figure = document.createElement("figure");
  figure.className = "code-block";
  const figcaption = document.createElement("figcaption");
  figcaption.className = "code-head";
  const langSpan = document.createElement("span");
  langSpan.className = "code-lang";
  const lang = (langRaw || "").trim();
  let label;
  if (!lang || lang.toLowerCase() === "text") label = "Text";
  else if (lang.toLowerCase() === "python") label = "Python";
  else label = lang.charAt(0).toUpperCase() + lang.slice(1);
  if (lang.toLowerCase() === "python") {
    const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    mark.setAttribute("viewBox", "0 0 24 24");
    mark.setAttribute("aria-hidden", "true");
    const a = document.createElementNS("http://www.w3.org/2000/svg", "path");
    a.setAttribute("fill", "#1084fe");
    a.setAttribute("d", "M12 2c-2.2 0-4 .6-4 2.2V 6h4.2v.6H6.2C4.4 6.6 3 8.2 3 10.4v2.2c0 2 1.3 3.4 3 3.4h1.4v-2c0-2 1.6-3.4 3.6-3.4h4.2c1.6 0 2.8-1.3 2.8-2.8V 4.2C18 2.6 15.6 2 12 2zm-2.2 1.6a1 1 0 1 1 0 2 1 1 0 0 1 0-2z");
    const b = document.createElementNS("http://www.w3.org/2000/svg", "path");
    b.setAttribute("fill", "#1084fe");
    b.setAttribute("d", "M12 22c2.2 0 4-.6 4-2.2V18h-4.2v-.6h6c1.8 0 3.2-1.6 3.2-3.8v-2.2c0-2-1.3-3.4-3-3.4h-1.4v2c0 2-1.6 3.4-3.6 3.4H8.8C7.2 13.4 6 14.7 6 16.2v3.6C6 21.4 8.4 22 12 22zm2.2-1.6a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6z");
    mark.append(a, b);
    langSpan.appendChild(mark);
  }
  langSpan.appendChild(document.createTextNode(label));
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-clipboard";
  button.setAttribute("aria-label", "Clipboard");
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  [["width", "14"], ["height", "14"], ["viewBox", "0 0 14 14"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.35"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]].forEach(([k, v]) => svg.setAttribute(k, v));
  const rect = document.createElementNS(NS, "rect");
  [["x", "3.7"], ["y", "0.7"], ["width", "9.6"], ["height", "9.6"], ["rx", "1.8"]].forEach(([k, v]) => rect.setAttribute(k, v));
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M8.7 12.9H1.6Q0.7 12.9 0.7 12V 4.4");
  svg.appendChild(rect);
  svg.appendChild(path);
  svg.classList.add("clip-mark");
  button.appendChild(svg);
  const check = document.createElementNS(NS, "svg");
  [["class", "check-mark"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]].forEach(([k, v]) => check.setAttribute(k, v));
  const checkPath = document.createElementNS(NS, "path");
  checkPath.setAttribute("d", "M5 12.5 9.5 17 19 7");
  check.appendChild(checkPath);
  button.appendChild(check);
  const round = document.createElementNS(NS, "svg");
  [["class", "check-round"], ["viewBox", "0 0 26 26"], ["fill", "none"], ["aria-hidden", "true"]].forEach(([k, v]) => round.setAttribute(k, v));
  const circle = document.createElementNS(NS, "circle");
  [["cx", "13"], ["cy", "13"], ["r", "12.5"], ["fill", "none"], ["stroke-width", "1"]].forEach(([k, v]) => circle.setAttribute(k, v));
  const circleAgain = circle.cloneNode();

  const roundPath = document.createElementNS(NS, "path");
  [["d", "M7.1 13.2 10.9 16.8 18.9 9.2"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.45"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]].forEach(([k, v]) => roundPath.setAttribute(k, v));
  round.append(circle, circleAgain, roundPath);
  button.appendChild(round);
  button.addEventListener("click", () => {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        const result = navigator.clipboard.writeText(codeText);
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {}
    }
    button.dataset.copied = "true";
    button.setAttribute("aria-label", "Copied");
    setTimeout(() => {
      delete button.dataset.copied;
      button.setAttribute("aria-label", "Clipboard");
    }, 1500);
  });
  figcaption.appendChild(langSpan);
  figcaption.appendChild(button);
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  highlightCode(code, codeText);
  pre.appendChild(code);
  figure.appendChild(figcaption);
  figure.appendChild(pre);
  return figure;
}
export function renderMarkdown(source) {
  const frag = document.createDocumentFragment();
  if (typeof source !== "string" || !source) return frag;
  const lines = source.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") { i++; continue; }
    const trimmedStart = line.trimStart();
    if (trimmedStart.startsWith("```")) {
      const lang = trimmedStart.slice(3).trim();
      i++;
      const codeLines = [];
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) { codeLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      frag.appendChild(createCodeBlock(lang, codeLines.join("\n")));
      continue;
    }
    const hm = line.match(/^\s{0,3}(#{1,3})\s+(.+)$/);
    if (hm) { const h = document.createElement("h" + hm[1].length); parseInline(h, hm[2].trim()); frag.appendChild(h); i++; continue; }
    if (isTableStart(lines, i)) {
      const headers = splitRow(line);
      i += 2;
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const tr = document.createElement("tr");
      for (const cell of headers) { const th = document.createElement("th"); th.setAttribute("scope", "col"); parseInline(th, cell); tr.appendChild(th); }
      thead.appendChild(tr);
      const tbody = document.createElement("tbody");
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        const cells = splitRow(lines[i]);
        const row = document.createElement("tr");
        for (const cell of cells) { const td = document.createElement("td"); parseInline(td, cell); row.appendChild(td); }
        tbody.appendChild(row);
        i++;
      }
      table.appendChild(thead);
      table.appendChild(tbody);
      wrap.appendChild(table);
      frag.appendChild(wrap);
      continue;
    }
    if (/^\s{0,3}[-*]\s+/.test(line)) {
      const ul = document.createElement("ul");
      while (i < lines.length) { const m = lines[i].match(/^\s{0,3}[-*]\s+(.+)$/); if (!m) break; const li = document.createElement("li"); parseInline(li, m[1].trim()); ul.appendChild(li); i++; }
      frag.appendChild(ul);
      continue;
    }
    if (/^\s{0,3}\d+\.\s+/.test(line)) {
      const ol = document.createElement("ol");
      while (i < lines.length) { const m = lines[i].match(/^\s{0,3}\d+\.\s+(.+)$/); if (!m) break; const li = document.createElement("li"); parseInline(li, m[1].trim()); ol.appendChild(li); i++; }
      frag.appendChild(ol);
      continue;
    }
    const paraLines = [];
    while (i < lines.length && lines[i].trim() !== "") {
      if (paraLines.length > 0 && isBlockStart(lines, i)) break;
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length) { const p = document.createElement("p"); parseInline(p, paraLines.join(" ")); frag.appendChild(p); }
  }
  return frag;
}
