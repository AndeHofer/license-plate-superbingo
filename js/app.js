import { BINGO_FIELDS, SPECIAL_FIELDS } from "./bingo-data.js";
import { auth, database } from "./firebase.js";
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  onValue,
  ref,
  remove,
  set,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";

const elements = {
  hero: document.getElementById("hero"),
  accountCard: document.getElementById("accountCard"),
  accountHeading: document.getElementById("account-heading"),
  accountMessage: document.getElementById("authMessage"),
  accountEmail: document.getElementById("accountEmail"),
  signInButton: document.getElementById("signInButton"),
  signOutButton: document.getElementById("signOutButton"),
  syncStatus: document.getElementById("syncStatus"),
  appError: document.getElementById("appError"),
  game: document.getElementById("game"),
  gameActions: document.getElementById("gameActions"),
  foundCount: document.getElementById("foundCount"),
  totalCount: document.getElementById("totalCount"),
  progressTrack: document.getElementById("progressTrack"),
  progressFill: document.getElementById("progressFill"),
  winMessage: document.getElementById("winMessage"),
  printButton: document.getElementById("printButton"),
  resetButton: document.getElementById("resetButton"),
  searchInput: document.getElementById("searchInput"),
  sectionTabs: document.getElementById("sectionTabs"),
  noResults: document.getElementById("noResults"),
  sections: document.getElementById("sections"),
};

const fieldById = new Map(BINGO_FIELDS.map((field) => [field.id, field]));
const REGION_NAMES = {
  B: "Burgenland",
  K: "Kärnten",
  "NÖ": "Niederösterreich",
  "OÖ": "Oberösterreich",
  S: "Salzburg",
  ST: "Steiermark",
  T: "Tirol",
  V: "Vorarlberg",
  W: "Wien",
};
const fieldButtons = new Map();
const categoryViews = [];
const tabViews = [];
let activeTabId = "districts";
let activeUser = null;
let foundIds = new Set();
let stopFoundListener = null;
let pendingWrites = 0;
let syncStatusTimeout = null;

function showError(message) {
  elements.appError.textContent = message;
  elements.appError.hidden = false;
}

function clearError() {
  elements.appError.textContent = "";
  elements.appError.hidden = true;
}

function setSyncStatus(message, state = "") {
  if (syncStatusTimeout) window.clearTimeout(syncStatusTimeout);
  syncStatusTimeout = null;

  elements.syncStatus.textContent = message;
  elements.syncStatus.dataset.state = state;
  elements.syncStatus.hidden = !message;

  if (message && state === "saved") {
    syncStatusTimeout = window.setTimeout(() => {
      if (elements.syncStatus.dataset.state === "saved") {
        elements.syncStatus.textContent = "";
        elements.syncStatus.dataset.state = "";
        elements.syncStatus.hidden = true;
      }
      syncStatusTimeout = null;
    }, 2200);
  }
}

function errorMessage(error) {
  switch (error?.code) {
    case "auth/popup-closed-by-user":
      return "Die Anmeldung wurde geschlossen, bevor sie abgeschlossen war.";
    case "auth/popup-blocked":
      return "Der Browser hat das Anmeldefenster blockiert. Erlaube Pop-ups für diese Website und versuche es erneut.";
    case "auth/unauthorized-domain":
      return "Diese Website-Domain ist in Firebase nicht freigegeben. Ergänze den Hostnamen unter Authentication → Settings → Authorized domains.";
    case "auth/network-request-failed":
      return "Keine Verbindung zu Firebase. Prüfe bitte deine Internetverbindung.";
    case "PERMISSION_DENIED":
      return "Firebase hat den Zugriff verweigert. Prüfe, ob die Datenbankregeln veröffentlicht sind und den Pfad users/<Nutzer-ID> erlauben.";
    default:
      return error?.message || "Ein unbekannter Fehler ist aufgetreten. Bitte versuche es erneut.";
  }
}

function createFieldButton(field) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "field-card";
  button.dataset.fieldId = field.id;
  button.setAttribute("aria-pressed", "false");

  const korpsRole = field.category === "Diplomat"
    ? "Diplomat"
    : field.category === "Konsul"
      ? "Konsul"
      : "";
  let accessibleDetail = "";
  if (field.type === "district") accessibleDetail = REGION_NAMES[field.region] || field.region;
  else if (field.type === "former-district") accessibleDetail = field.region;
  else if (field.type === "former-special") {
    accessibleDetail = field.category === "Alt"
      ? "Auslaufendes Behördenkennzeichen"
      : "Auslaufende Taxi- oder Mietwagenserie";
  } else accessibleDetail = korpsRole || field.category || "";
  button.setAttribute("aria-label", `${field.code}: ${field.name}${accessibleDetail ? `; ${accessibleDetail}` : ""}`);

  const code = document.createElement("span");
  code.className = "field-code";
  code.textContent = field.code;

  const name = document.createElement("span");
  name.className = "field-name";
  name.textContent = field.name;

  const detail = document.createElement("span");
  detail.className = "field-region";
  if (field.type === "former-district") detail.classList.add("field-note");
  detail.hidden = field.type === "district" || field.type === "former-special" || (field.type === "special" && !korpsRole);
  detail.textContent = korpsRole || field.region || field.category || "";

  button.append(code, name, detail);
  button.addEventListener("click", () => toggleField(field.id));
  fieldButtons.set(field.id, button);
  return button;
}

function createTabView(id, label, fields) {
  const tab = document.createElement("button");
  tab.type = "button";
  tab.className = "section-tab";
  tab.id = `tab-${id}`;
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-controls", `panel-${id}`);
  tab.setAttribute("aria-selected", "false");
  tab.tabIndex = -1;

  const tabLabel = document.createElement("span");
  tabLabel.className = "section-tab-label";
  tabLabel.textContent = label;

  const count = document.createElement("span");
  count.className = "section-tab-count";
  tab.append(tabLabel, count);
  tab.addEventListener("click", () => {
    activeTabId = id;
    applySearch(false);
  });
  tab.addEventListener("keydown", (event) => {
    const currentIndex = tabViews.findIndex((view) => view.id === id);
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabViews.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabViews.length) % tabViews.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabViews.length - 1;
    else return;

    event.preventDefault();
    const nextTab = tabViews[nextIndex];
    activeTabId = nextTab.id;
    applySearch(false);
    nextTab.tab.focus();
  });
  elements.sectionTabs.append(tab);

  const panel = document.createElement("section");
  panel.className = "tab-panel";
  panel.id = `panel-${id}`;
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", tab.id);
  panel.hidden = true;
  elements.sections.append(panel);

  tabViews.push({ id, label, fields, tab, count, panel });
  return panel;
}

function createCategory(container, title, fields, initiallyOpen, tabId, extraContent = null) {
  const details = document.createElement("details");
  details.className = "category-section";
  details.open = initiallyOpen;
  details.dataset.defaultOpen = String(initiallyOpen);

  const summary = document.createElement("summary");
  summary.className = "category-summary";

  const heading = document.createElement("span");
  heading.className = "category-title";
  heading.textContent = title;

  const count = document.createElement("span");
  count.className = "category-count";
  count.textContent = `0/${fields.length}`;
  summary.append(heading, count);

  const grid = document.createElement("div");
  grid.className = "field-grid";
  for (const field of fields) grid.append(createFieldButton(field));

  details.append(summary);
  if (extraContent) details.append(extraContent);
  details.append(grid);
  container.append(details);
  categoryViews.push({ details, fields, count, tabId });
  return details;
}

function createFieldGrid(container, fields) {
  const grid = document.createElement("div");
  grid.className = "field-grid";
  for (const field of fields) grid.append(createFieldButton(field));
  container.append(grid);
  return grid;
}

function createSeriesPositionExample(descriptionText, examples) {
  const example = document.createElement("div");
  example.className = "category-example";

  const label = document.createElement("span");
  label.className = "category-example-label";
  label.textContent = "BEISPIEL";

  const description = document.createElement("p");
  description.className = "category-example-description";
  description.textContent = descriptionText;

  const samples = document.createElement("div");
  samples.className = "category-example-samples";
  for (const [prefix, suffixText] of examples) {
    const sample = document.createElement("span");
    sample.className = "category-example-sample";
    sample.append(document.createTextNode(`${prefix} `));

    const suffix = document.createElement("strong");
    suffix.textContent = suffixText;
    sample.append(suffix);
    samples.append(sample);
  }

  example.append(label, description, samples);
  return example;
}

function createSectionDivider(container, kicker, title) {
  const divider = document.createElement("div");
  divider.className = "section-divider";

  const label = document.createElement("p");
  label.className = "section-kicker";
  label.textContent = kicker;

  const heading = document.createElement("h2");
  heading.textContent = title;

  divider.append(label, heading);
  container.append(divider);
  return divider;
}

function buildBoard() {
  const districtFields = BINGO_FIELDS.filter((field) => field.type === "district");
  const formerDistrictFields = BINGO_FIELDS.filter((field) => field.type === "former-district");
  const formerSpecialFields = BINGO_FIELDS.filter((field) => field.type === "former-special");
  const specialFields = BINGO_FIELDS.filter((field) => field.type === "special");
  const historicalFields = [...formerDistrictFields, ...formerSpecialFields];

  const districtPanel = createTabView("districts", "Bezirke", districtFields);
  createSectionDivider(
    districtPanel,
    "AKTUELL",
    "Bezirks- und Stadtkennzeichen",
  );

  const regionOrder = [
    ["B", "Burgenland"],
    ["K", "Kärnten"],
    ["NÖ", "Niederösterreich"],
    ["OÖ", "Oberösterreich"],
    ["S", "Salzburg"],
    ["ST", "Steiermark"],
    ["T", "Tirol"],
    ["V", "Vorarlberg"],
    ["W", "Wien"],
  ];
  for (const [regionCode, regionName] of regionOrder) {
    const fields = districtFields.filter((field) => field.region === regionCode);
    createCategory(districtPanel, regionName, fields, false, "districts");
  }

  const specialPanel = createTabView("special", "Spezial", specialFields);
  createSectionDivider(
    specialPanel,
    "SONDERKENNZEICHEN",
    "Sonderkennzeichen & besondere Tafeln",
  );

  const groupTitles = {
    Staat: "Behörden- und Staatskennzeichen",
    Tafel: "Besondere Tafeltypen",
    "Taxi-Serien": "Aktuelle Taxi-Endungen",
  };
  const korpsRegionOrder = [
    "Burgenland",
    "Steiermark",
    "Kärnten",
    "Oberösterreich",
    "Niederösterreich",
    "Salzburg",
    "Tirol",
    "Vorarlberg",
    "Wien",
  ];
  const korpsRank = new Map(korpsRegionOrder.map((region, index) => [region, index]));
  const korpsFields = specialFields
    .filter((field) => ["Diplomat", "Konsul"].includes(field.category))
    .sort((left, right) => {
      const regionDifference = korpsRank.get(left.name) - korpsRank.get(right.name);
      if (regionDifference !== 0) return regionDifference;
      return left.category === "Diplomat" ? -1 : 1;
    });

  const groups = [...new Set(SPECIAL_FIELDS.map(([, , category]) => category))];
  for (const group of groups) {
    if (group === "Konsul" || group === "Alt" || group === "Auslaufende Taxi-Serien") continue;
    if (group === "Diplomat") {
      createCategory(specialPanel, "Diplomatische & konsularische Kennzeichen", korpsFields, false, "special");
      continue;
    }

    const fields = specialFields.filter((field) => field.category === group);
    const extraContent = group === "Taxi-Serien"
      ? createSeriesPositionExample(
          "Die Taxi-Serie steht am Ende des Vormerkzeichens:",
          [["W–123", "ATX"], ["SW–12", "ATX"]],
        )
      : null;
    if (fields.length > 0) createCategory(specialPanel, groupTitles[group] || group, fields, false, "special", extraContent);
  }

  const historicalPanel = createTabView("former", "Historisch", historicalFields);
  createSectionDivider(
    historicalPanel,
    "HISTORISCH",
    "Ehemalige und auslaufende Kennzeichen",
  );
  createCategory(historicalPanel, "Ehemalige Bezirkskennzeichen", formerDistrictFields, false, "former");
  createCategory(
    historicalPanel,
    "Auslaufende Behördenkennzeichen",
    formerSpecialFields.filter((field) => field.category === "Alt"),
    false,
    "former",
  );
  createCategory(
    historicalPanel,
    "Auslaufende Taxi-/Mietwagenserien",
    formerSpecialFields.filter((field) => field.category === "Auslaufende Taxi-Serien"),
    false,
    "former",
    createSeriesPositionExample(
      "Die Taxi- und Mietwagenserien stehen am Ende des Vormerkzeichens:",
      [["S–123", "T"], ["P–123", "MW"]],
    ),
  );

  activeTabId = "districts";
  renderBoard();
}

function renderBoard() {
  for (const [id, button] of fieldButtons) {
    button.setAttribute("aria-pressed", String(foundIds.has(id)));
  }

  const total = BINGO_FIELDS.length;
  const found = Math.min(foundIds.size, total);
  const percent = total === 0 ? 0 : Math.round((found / total) * 100);
  elements.foundCount.textContent = String(found);
  elements.totalCount.textContent = `/ ${total} gefunden`;
  elements.progressTrack.setAttribute("aria-valuemax", String(total));
  elements.progressTrack.setAttribute("aria-valuenow", String(found));
  elements.progressFill.style.width = `${percent}%`;
  elements.winMessage.hidden = found !== total;
  elements.resetButton.disabled = found === 0;

  for (const category of categoryViews) {
    const categoryFound = category.fields.reduce(
      (count, field) => count + Number(foundIds.has(field.id)),
      0,
    );
    const complete = category.fields.length > 0 && categoryFound === category.fields.length;
    category.count.textContent = `${categoryFound}/${category.fields.length}`;
    category.count.classList.toggle("is-complete", complete);
    category.details.dataset.complete = String(complete);
    const title = category.details.querySelector(".category-title").textContent;
    category.details.querySelector(".category-summary").setAttribute(
      "aria-label",
      `${title}: ${categoryFound} von ${category.fields.length} gefunden${complete ? ", Bereich abgeschlossen" : ""}`,
    );
  }

  applySearch(false);
}

function normalizeText(value) {
  return value
    .toLocaleLowerCase("de")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function fieldMatches(field, query) {
  if (!query) return true;
  const regionName = field.type === "district" ? REGION_NAMES[field.region] || "" : "";
  const searchable = normalizeText(
    `${field.code} ${field.name} ${field.region || ""} ${regionName} ${field.category || ""}`,
  );
  return searchable.includes(query);
}

function updateTabControls(matchCounts, query) {
  for (const tab of tabViews) {
    const found = tab.fields.reduce((count, field) => count + Number(foundIds.has(field.id)), 0);
    const matches = matchCounts.get(tab.id) || 0;
    const selected = tab.id === activeTabId;
    const complete = tab.fields.length > 0 && found === tab.fields.length;

    tab.count.textContent = query ? `${matches} Treffer` : `${found}/${tab.fields.length}`;
    tab.count.classList.toggle("is-complete", complete);
    tab.tab.setAttribute(
      "aria-label",
      query
        ? `${tab.label}: ${matches} Treffer${complete ? ", Bereich vollständig erledigt" : ""}`
        : `${tab.label}: ${found} von ${tab.fields.length} gefunden${complete ? ", Bereich vollständig erledigt" : ""}`,
    );
    tab.tab.setAttribute("aria-selected", String(selected));
    tab.tab.tabIndex = selected ? 0 : -1;
    tab.panel.hidden = !selected;
  }
}

function applySearch(autoSelectMatchingTab = true) {
  const query = normalizeText(elements.searchInput.value.trim());
  const matchCounts = new Map();

  for (const tab of tabViews) {
    let matches = 0;
    for (const field of tab.fields) {
      const button = fieldButtons.get(field.id);
      const matchesQuery = fieldMatches(field, query);
      button.hidden = !matchesQuery;
      if (matchesQuery) matches += 1;
    }
    matchCounts.set(tab.id, matches);
  }

  for (const category of categoryViews) {
    const categoryVisible = category.fields.filter((field) => fieldMatches(field, query)).length;
    category.details.hidden = categoryVisible === 0;
    if (query && categoryVisible > 0) category.details.open = true;
  }

  if (query && autoSelectMatchingTab && matchCounts.get(activeTabId) === 0) {
    const firstTabWithMatches = tabViews.find((tab) => matchCounts.get(tab.id) > 0);
    if (firstTabWithMatches) activeTabId = firstTabWithMatches.id;
  }

  updateTabControls(matchCounts, query);
  const activeMatches = matchCounts.get(activeTabId) || 0;
  elements.noResults.textContent = query && tabViews.some((tab) => matchCounts.get(tab.id) > 0)
    ? "Keine Treffer in diesem Bereich. Andere Bereiche mit Treffern sind oben markiert."
    : "Keine passenden Kennzeichen gefunden.";
  elements.noResults.hidden = !query || activeMatches > 0;
}

function databaseFoundRef(user = activeUser) {
  return ref(database, `users/${user.uid}/found`);
}

async function toggleField(fieldId) {
  if (!activeUser || !fieldById.has(fieldId)) return;
  const user = activeUser;

  const shouldMark = !foundIds.has(fieldId);
  if (shouldMark) foundIds.add(fieldId);
  else foundIds.delete(fieldId);
  renderBoard();

  pendingWrites += 1;
  setSyncStatus("Änderung wird synchronisiert …", "saving");
  try {
    const fieldRef = ref(database, `users/${user.uid}/found/${fieldId}`);
    if (shouldMark) await set(fieldRef, true);
    else await remove(fieldRef);
    if (activeUser !== user) return;
    pendingWrites -= 1;
    if (pendingWrites === 0) setSyncStatus("Gespeichert und synchronisiert", "saved");
  } catch (error) {
    if (activeUser !== user) return;
    pendingWrites = Math.max(0, pendingWrites - 1);
    setSyncStatus("Synchronisierung fehlgeschlagen", "error");
    showError(errorMessage(error));
  }
}

async function resetBoard() {
  if (!activeUser || foundIds.size === 0) return;
  if (!window.confirm("Wirklich alle deine Markierungen löschen?")) return;
  const user = activeUser;

  foundIds.clear();
  renderBoard();
  pendingWrites += 1;
  setSyncStatus("Spielstand wird zurückgesetzt …", "saving");
  try {
    await remove(databaseFoundRef(user));
    if (activeUser !== user) return;
    pendingWrites -= 1;
    if (pendingWrites === 0) setSyncStatus("Spielstand zurückgesetzt", "saved");
  } catch (error) {
    if (activeUser !== user) return;
    pendingWrites = Math.max(0, pendingWrites - 1);
    setSyncStatus("Zurücksetzen fehlgeschlagen", "error");
    showError(errorMessage(error));
  }
}

function clearUserState() {
  if (stopFoundListener) stopFoundListener();
  stopFoundListener = null;
  activeUser = null;
  foundIds = new Set();
  pendingWrites = 0;
  elements.game.hidden = true;
  elements.gameActions.hidden = true;
  elements.accountEmail.hidden = true;
  elements.accountEmail.textContent = "";
  elements.accountCard.classList.remove("account-card--signed-in");
  setSyncStatus("");
  renderBoard();
}

function placeAccountCard(signedIn) {
  if (signedIn) {
    elements.game.insertAdjacentElement("afterend", elements.gameActions);
    elements.gameActions.insertAdjacentElement("afterend", elements.accountCard);
    elements.accountCard.insertAdjacentElement("afterend", elements.syncStatus);
    elements.accountCard.classList.add("account-card--signed-in");
    return;
  }

  elements.hero.insertAdjacentElement("afterend", elements.accountCard);
  elements.accountCard.insertAdjacentElement("afterend", elements.syncStatus);
  elements.accountCard.classList.remove("account-card--signed-in");
}

function watchUserState(user) {
  clearUserState();
  activeUser = user;
  placeAccountCard(true);
  elements.accountHeading.textContent = "";
  elements.accountHeading.hidden = true;
  elements.accountMessage.textContent = "Dein persönlicher Spielstand wird geladen und mit deinen Geräten synchronisiert.";
  elements.accountEmail.textContent = user.email || "Mit Google-Konto angemeldet";
  elements.accountEmail.hidden = false;
  elements.signInButton.hidden = true;
  elements.signOutButton.hidden = false;
  clearError();
  setSyncStatus("Spielstand wird geladen …");

  stopFoundListener = onValue(
    databaseFoundRef(user),
    (snapshot) => {
      const stored = snapshot.val();
      const values = stored && typeof stored === "object" ? Object.entries(stored) : [];
      foundIds = new Set(
        values
          .filter(([id, marked]) => marked === true && fieldById.has(id))
          .map(([id]) => id),
      );
      renderBoard();
      elements.game.hidden = false;
      elements.gameActions.hidden = false;
      setSyncStatus("Gespeichert und synchronisiert", "saved");
      applySearch();
    },
    (error) => {
      elements.game.hidden = true;
      elements.gameActions.hidden = true;
      setSyncStatus("Spielstand konnte nicht geladen werden", "error");
      showError(errorMessage(error));
    },
  );
}

async function handleSignIn() {
  clearError();
  elements.signInButton.disabled = true;
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    await signInWithPopup(auth, provider);
  } catch (error) {
    showError(errorMessage(error));
  } finally {
    elements.signInButton.disabled = false;
  }
}

async function handleSignOut() {
  clearError();
  elements.signOutButton.disabled = true;
  try {
    await signOut(auth);
  } catch (error) {
    showError(errorMessage(error));
  } finally {
    elements.signOutButton.disabled = false;
  }
}

elements.signInButton.addEventListener("click", handleSignIn);
elements.signOutButton.addEventListener("click", handleSignOut);
elements.resetButton.addEventListener("click", resetBoard);
elements.printButton.addEventListener("click", () => window.print());
elements.searchInput.addEventListener("input", () => applySearch(true));

let printSnapshot = null;
window.addEventListener("beforeprint", () => {
  printSnapshot = {
    query: elements.searchInput.value,
    activeTabId,
    openStates: categoryViews.map(({ details }) => details.open),
  };
  elements.searchInput.value = "";
  applySearch(false);
  for (const tab of tabViews) tab.panel.hidden = false;
  for (const { details } of categoryViews) details.open = true;
});
window.addEventListener("afterprint", () => {
  if (!printSnapshot) return;
  elements.searchInput.value = printSnapshot.query;
  activeTabId = printSnapshot.activeTabId;
  applySearch(false);
  categoryViews.forEach(({ details }, index) => {
    details.open = printSnapshot.openStates[index];
  });
  printSnapshot = null;
});

buildBoard();
elements.signInButton.disabled = true;
elements.accountMessage.textContent = "Anmeldestatus wird geprüft …";
onAuthStateChanged(
  auth,
  (user) => {
    elements.signInButton.disabled = false;
    if (user) {
      watchUserState(user);
      return;
    }

    clearUserState();
    placeAccountCard(false);
    elements.accountHeading.hidden = false;
    elements.accountHeading.textContent = "Mit Google anmelden";
    elements.accountMessage.textContent = "Melde dich an, damit dein Fortschritt sicher gespeichert und synchronisiert wird.";
    elements.signInButton.hidden = false;
    elements.signOutButton.hidden = true;
  },
  (error) => {
    elements.signInButton.disabled = false;
    showError(errorMessage(error));
  },
);
