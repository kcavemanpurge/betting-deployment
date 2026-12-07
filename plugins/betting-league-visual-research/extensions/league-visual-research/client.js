const status = document.querySelector("#status");
let stateLoaded = false;
let saveTimer;
let saveQueue = Promise.resolve();

function readFormState() {
  const sites = {};
  for (const card of document.querySelectorAll(".site-card")) {
    sites[card.dataset.site] = {
      checked: [...card.querySelectorAll('input[type="checkbox"]:checked')]
        .map((input) => input.value),
      notes: card.querySelector("textarea").value
    };
  }
  return {
    format: "betting-deployment-league-display-research",
    version: 1,
    sites
  };
}

function renderState(state) {
  for (const card of document.querySelectorAll(".site-card")) {
    const site = state.sites[card.dataset.site];
    if (!site) {
      continue;
    }
    card.querySelector("textarea").value = site.notes;
    for (const input of card.querySelectorAll('input[type="checkbox"]')) {
      input.checked = site.checked.includes(input.value);
    }
  }
}

async function loadState() {
  const response = await fetch("/state", { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`State request failed with HTTP ${response.status}.`);
  }
  const state = await response.json();
  renderState(state);
  stateLoaded = true;
}

function saveState() {
  if (!stateLoaded) {
    return;
  }
  clearTimeout(saveTimer);
  status.textContent = "Saving notes for this open canvas instance…";
  saveTimer = setTimeout(() => {
    const body = JSON.stringify(readFormState());
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const response = await fetch("/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body
      });
      if (!response.ok) {
        throw new Error(`State save failed with HTTP ${response.status}.`);
      }
      status.textContent = "Notes saved for this open canvas instance.";
    }).catch(() => {
      status.textContent = "Could not save notes. Export them before closing this canvas.";
    });
  }, 250);
}

function getComparison() {
  return [...document.querySelectorAll(".site-card")].map((card) => {
    const site = card.dataset.site;
    const checked = [...card.querySelectorAll('input[type="checkbox"]:checked')]
      .map((input) => `- [x] ${input.value}`)
      .join("\n");
    const notes = card.querySelector("textarea").value.trim();
    return `## ${site}\n${checked || "- [ ] No checklist items marked"}\n\n${notes || "_No observations recorded._"}`;
  }).join("\n\n");
}

for (const field of document.querySelectorAll('.site-card input[type="checkbox"], .site-card textarea')) {
  field.addEventListener("input", saveState);
  field.addEventListener("change", saveState);
}

loadState().catch(() => {
  status.textContent = "Could not load this canvas instance's notes.";
});

document.querySelector("#export").addEventListener("click", () => {
  const blob = new Blob([`# League display comparison\n\n${getComparison()}\n`], {
    type: "text/markdown;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "league-display-comparison.md";
  link.click();
  URL.revokeObjectURL(url);
  status.textContent = "Comparison notes downloaded.";
});

document.querySelector("#clear").addEventListener("click", () => {
  for (const card of document.querySelectorAll(".site-card")) {
    card.querySelector("textarea").value = "";
    for (const input of card.querySelectorAll('input[type="checkbox"]')) {
      input.checked = false;
    }
  }
  status.textContent = "Notes and checklist selections cleared.";
  saveState();
});
