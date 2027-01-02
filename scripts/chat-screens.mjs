// Sample conversations used only by scripts/visual-compare.mjs. Not shipped to the browser.
const reverseDesktop = [
  "Write a short Python function that reverses a string, with a one-paragraph explanation.",
  "```python\ndef reverse_string(s: str) -> str:\n    return s[::-1]\n```\n\nThis function reverses a string by using Python's slice notation with a step of -1 (`s[::-1]`). The slice starts at the end of the string (the default when the start index is omitted) and moves backward one character at a time until the beginning, producing a new string with the characters in reverse order. It works for any string, including empty strings and those with Unicode characters, and runs in linear time relative to the string's length.",
];

const reversePhone = [
  "Write a short Python function that reverses a string, with a one-paragraph explanation.",
  "```python\ndef reverse_string(s: str) -> str:\n    return s[::-1]\n```\n\nThis function reverses a string using Python's slice notation. The expression `s[::-1]` starts at the beginning of the string, goes all the way to the end, and steps backward by 1, which produces the reversed characters. It is concise, efficient, and works for any string (including empty strings and Unicode).",
];

const table = [
  "show a 4x5 markdown table of planets",
  "| Planet | Type | Distance from Sun (AU) | Diameter (km) | Number of Moons |\n| --- | --- | --- | --- | --- |\n| Mercury | Terrestrial | 0.39 | 4,879 | 0 |\n| Venus | Terrestrial | 0.72 | 12,104 | 0 |\n| Earth | Terrestrial | 1.00 | 12,742 | 1 |\n| Mars | Terrestrial | 1.52 | 6,779 | 2 |",
];

const markdown = [
  "Show headings, a list, a link, and inline code.",
  "## Formatting\n\nA paragraph with **bold** text, *italic* text, `inline code`, and a [link](https://example.com/docs).\n\n- First item\n- Second item\n- Third item\n\n1. One\n2. Two\n3. Three",
];

function turns(pair, repeats = 1) {
  const data = [];
  for (let i = 0; i < repeats; i++) {
    data.push({ role: "user", content: pair[0] });
    data.push({ role: "assistant", content: pair[1] });
  }
  return data;
}

export const chatFixtures = {
  "code-desktop": { title: "Python String Reverse Function", messages: turns(reverseDesktop) },
  "code-phone": { title: "Python String Reversal Function", messages: turns(reversePhone) },
  table: { title: "Roman Empire History Essay", messages: turns(table) },
  markdown: { title: "Formatting Examples", messages: turns(markdown) },
  long: { title: "Python String Reverse Function", messages: turns(reverseDesktop, 6) },
};

export function stubChatResponse(url, screen) {
  const fixture = screen ? chatFixtures[screen] : null;
  if (!fixture) return null;
  if (url.startsWith("/api/sessions?")) {
    return { object: "list", data: [{ id: "chat-screen", title: fixture.title, message_count: fixture.messages.length }] };
  }
  if (/^\/api\/sessions\/chat-screen\/messages/.test(url)) {
    return { object: "list", data: fixture.messages };
  }
  if (url === "/api/sessions/chat-screen") {
    return { session: { id: "chat-screen", title: fixture.title } };
  }
  return null;
}
