export function beginInlineRename(sessionsEl, session, trigger, mutateSession) {
    const row = sessionsEl?.querySelector('.session-row[data-id="' + CSS.escape(session.id) + '"]');
    if (!row || row.querySelector(".session-rename")) return;
    const button = row.querySelector(".session");
    const input = document.createElement("input");
    input.className = "session-rename";
    input.value = session.label;
    input.setAttribute("aria-label", "Rename chat");
    input.maxLength = 200;
    if (button) button.hidden = true;
    row.insertBefore(input, row.querySelector(".session-more"));
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      input.remove();
      if (button) button.hidden = false;
      if (save && next && next !== session.label) await mutateSession(session.id, { title: next }, "Chat renamed");
      else if (trigger && trigger.isConnected) trigger.focus();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
  }
