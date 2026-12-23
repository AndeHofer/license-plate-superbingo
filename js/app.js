import { AUSTRIA_MAP_LINKS, BINGO_FIELDS, SPECIAL_FIELDS } from "./bingo-data.js";
import { GERMANY_FIELDS, GERMANY_MAP_LINKS } from "./germany-data.js";
import { auth, database } from "./firebase.js";
import {
  GoogleAuthProvider,
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  onValue,
  ref,
  remove,
  set,
  update,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";

const elements = {
  hero: document.getElementById("hero"),
  editionAt: document.getElementById("editionAt"),
  editionDe: document.getElementById("editionDe"),
  editionName: document.getElementById("editionName"),
  editionMark: document.getElementById("editionMark"),
  footerAt: document.getElementById("footerAt"),
  footerDe: document.getElementById("footerDe"),
  footerSourceLabel: document.getElementById("footerSourceLabel"),
  accountCard: document.getElementById("accountCard"),
  accountHeading: document.getElementById("account-heading"),
  accountMessage: document.getElementById("authMessage"),
  accountEmail: document.getElementById("accountEmail"),
  signInButton: document.getElementById("signInButton"),
  emailInput: document.getElementById("emailInput"),
  sendEmailLinkButton: document.getElementById("sendEmailLinkButton"),
  emailLinkMessage: document.getElementById("emailLinkMessage"),
  emailLogin: document.getElementById("emailLogin"),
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
  mapLinkDialog: document.getElementById("mapLinkDialog"),
  mapLinkTitle: document.getElementById("mapLinkTitle"),
  mapLinkOpen: document.getElementById("mapLinkOpen"),
  mapLinkClose: document.getElementById("mapLinkClose"),
};

const EDITIONS = {
  at: { label: "Österreich", heading: "AUSTRIA EDITION", fields: BINGO_FIELDS, foundPath: "found" },
  de: { label: "Deutschland", heading: "GERMANY EDITION", fields: GERMANY_FIELDS, foundPath: "germany/found" },
};
let activeEdition = new URL(window.location.href).searchParams.get("edition") === "de" ? "de" : "at";
let editionFields = EDITIONS[activeEdition].fields;
let fieldById = new Map(editionFields.map((field) => [field.id, field]));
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
let listenerGeneration = 0;
let writeStates = { at: { pending: 0 }, de: { pending: 0 } };
let syncStatusTimeout = null;
let mapPressTimer = null;
let suppressNextFieldClick = false;

function showError(message) {
  elements.appError.textContent = message;
  elements.appError.hidden = false;
}

function clearError() {
  elements.appError.textContent = "";
  elements.appError.hidden = true;
}

function clearMapPressTimer() {
  if (mapPressTimer) window.clearTimeout(mapPressTimer);
  mapPressTimer = null;
}

function showMapLinkDialog(field, mapLink, suppressClick = false) {
  if (suppressClick) suppressNextFieldClick = true;
  elements.mapLinkTitle.textContent = `Gebiet für ${field.code}: ${mapLink.label}`;
  const mapsUrl = new URL("https://www.google.com/maps/search/");
  mapsUrl.searchParams.set("api", "1");
  mapsUrl.searchParams.set("query", mapLink.mapsQuery);
  elements.mapLinkOpen.href = mapsUrl.href;
  if (!elements.mapLinkDialog.open) elements.mapLinkDialog.showModal();
}

function attachMapLinkInteractions(button, field, mapLink) {
  button.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || (event.pointerType !== "touch" && event.pointerType !== "pen")) return;
    clearMapPressTimer();
    const originX = event.clientX;
    const originY = event.clientY;
    mapPressTimer = window.setTimeout(() => {
      mapPressTimer = null;
      showMapLinkDialog(field, mapLink, true);
    }, 600);
    button.dataset.mapPressX = String(originX);
    button.dataset.mapPressY = String(originY);
  });

  button.addEventListener("pointermove", (event) => {
    if (!mapPressTimer) return;
    const originX = Number(button.dataset.mapPressX);
    const originY = Number(button.dataset.mapPressY);
    if (Math.hypot(event.clientX - originX, event.clientY - originY) > 12) clearMapPressTimer();
  });

  button.addEventListener("pointerup", clearMapPressTimer);
  button.addEventListener("pointercancel", () => {
    clearMapPressTimer();
    suppressNextFieldClick = false;
  });
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    clearMapPressTimer();
    showMapLinkDialog(field, mapLink, true);
  });
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    showMapLinkDialog(field, mapLink);
  });
}

elements.mapLinkClose.addEventListener("click", () => elements.mapLinkDialog.close());
elements.mapLinkOpen.addEventListener("click", () => elements.mapLinkDialog.close());
elements.mapLinkDialog.addEventListener("close", () => {
  clearMapPressTimer();
  suppressNextFieldClick = false;
});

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
    case "auth/invalid-action-code":
      return "Der Anmeldelink ist ungültig oder wurde bereits verwendet.";
    case "auth/expired-action-code":
      return "Der Anmeldelink ist abgelaufen. Fordere bitte einen neuen Link an.";
    case "auth/invalid-email":
      return "Diese E-Mail-Adresse ist nicht gültig.";
    case "auth/too-many-requests":
      return "Zu viele Anfragen. Warte bitte kurz und versuche es später erneut.";
    case "auth/operation-not-allowed":
      return "Die E-Mail-Link-Anmeldung ist in Firebase noch nicht vollständig aktiviert.";
    case "auth/email-already-in-use":
      return "Diese E-Mail-Adresse ist bereits mit einer anderen Anmeldemethode verknüpft.";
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
  const mapLink = activeEdition === "at"
    ? AUSTRIA_MAP_LINKS[field.id]
    : GERMANY_MAP_LINKS[field.id];
  if (mapLink) {
    button.dataset.hasMapLink = "true";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-controls", "mapLinkDialog");
    button.setAttribute("aria-describedby", "mapLongPressHint");
    button.setAttribute("aria-keyshortcuts", "Shift+F10");
    button.title = "Rechtsklick oder langes Drücken für Google Maps";
  }

  const korpsRole = field.category === "Diplomat"
    ? "Diplomat"
    : field.category === "Konsul"
      ? "Konsul"
      : "";
  const multiRegion = activeEdition === "de" && field.type === "district" && field.region.includes(", ");
  let accessibleDetail = "";
  if (field.type === "district") {
    accessibleDetail = REGION_NAMES[field.region] || field.region;
    if (multiRegion) accessibleDetail += `; Feld unter ${field.region.split(", ")[0]}`;
  }
  else if (field.type === "former-district") accessibleDetail = activeEdition === "de"
    ? `Auslaufend; ${field.region}; heute ${field.successor}`
    : field.region;
  else if (field.type === "former-special") {
    accessibleDetail = field.category === "Alt"
      ? "Auslaufendes Behördenkennzeichen"
      : field.category === "Auslaufend"
        ? "Auslaufendes Sonderkennzeichen"
        : "Auslaufende Taxi- oder Mietwagenserie";
  } else accessibleDetail = korpsRole || field.category || "";
  const fieldDetail = field.detail || "";
  if (fieldDetail) accessibleDetail = [accessibleDetail, fieldDetail].filter(Boolean).join("; ");
  button.setAttribute("aria-label", `${field.code}: ${field.name}${accessibleDetail ? `; ${accessibleDetail}` : ""}`);

  const code = document.createElement("span");
  code.className = "field-code";
  code.textContent = field.code;

  const name = document.createElement("span");
  name.className = "field-name";
  name.textContent = field.name;

  const detail = document.createElement("span");
  detail.className = "field-region";
  if (field.type === "former-district" || multiRegion) detail.classList.add("field-note");
  detail.hidden = (field.type === "district" && !multiRegion)
    || (field.type === "former-special" && !field.detail) || (field.type === "special" && !korpsRole && !field.detail);
  if (multiRegion) detail.textContent = `${field.region} · Feld unter ${field.region.split(", ")[0]}`;
  else if (activeEdition === "de" && field.type === "former-district") detail.textContent = `Auslaufend · heute ${field.successor}`;
  else if (field.detail) detail.textContent = field.detail;
  else detail.textContent = korpsRole || field.region || field.category || "";

  button.append(code, name, detail);
  if (mapLink) {
    const mapIcon = document.createElement("span");
    mapIcon.className = "field-map-icon";
    mapIcon.setAttribute("aria-hidden", "true");

    const iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    iconSvg.setAttribute("viewBox", "0 0 24 24");
    iconSvg.setAttribute("focusable", "false");
    const pinShape = document.createElementNS("http://www.w3.org/2000/svg", "path");
    pinShape.setAttribute("d", "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z");
    const pinCenter = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    pinCenter.setAttribute("cx", "12");
    pinCenter.setAttribute("cy", "10");
    pinCenter.setAttribute("r", "2.5");
    iconSvg.append(pinShape, pinCenter);
    mapIcon.append(iconSvg);
    button.append(mapIcon);
    attachMapLinkInteractions(button, field, mapLink);
  }
  button.addEventListener("click", (event) => {
    if (suppressNextFieldClick) {
      event.preventDefault();
      suppressNextFieldClick = false;
      return;
    }
    toggleField(field.id);
  });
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

function createCategoryNote(text) {
  const note = document.createElement("p");
  note.className = "category-note";
  note.textContent = text;
  return note;
}

function createSectionDivider(container, kicker, title, noteText = "") {
  const divider = document.createElement("div");
  divider.className = "section-divider";

  const label = document.createElement("p");
  label.className = "section-kicker";
  label.textContent = kicker;

  const heading = document.createElement("h2");
  heading.textContent = title;

  divider.append(label, heading);
  if (noteText) {
    const note = document.createElement("p");
    note.className = "section-note";
    note.textContent = noteText;
    divider.append(note);
  }
  container.append(divider);
  return divider;
}

function buildAustriaBoard() {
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
    "Ein Fahrzeug kann mehrere passende Felder erfüllen, etwa Bezirk und Sondertafel.",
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
      createCategory(
        specialPanel,
        "Diplomatische & konsularische Kennzeichen",
        korpsFields,
        false,
        "special",
        createCategoryNote("Ein Bindestrich ersetzt das Wappen: GD– steht für Diplomaten in der Steiermark, GD mit Wappen für Gmünd."),
      );
      continue;
    }

    const fields = specialFields.filter((field) => field.category === group);
    const extraContent = group === "Taxi-Serien"
      ? createSeriesPositionExample(
          "Der ganze Buchstabenblock zählt: TX und ATX sind verschiedene Serien.",
          [["W–1234", "TX"], ["W–123", "ATX"]],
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
      "T zählt hier nur als Salzburger Taxi-Serie, MW als ehemalige Mietwagenserie. Die Endung allein belegt den Zweck nicht überall.",
      [["S–123", "T"], ["P–123", "MW"]],
    ),
  );

}

function buildGermanyBoard() {
  const regionOrder = [
    "Baden-Württemberg", "Bayern", "Berlin", "Brandenburg", "Bremen", "Hamburg", "Hessen",
    "Mecklenburg-Vorpommern", "Niedersachsen", "Nordrhein-Westfalen", "Rheinland-Pfalz",
    "Saarland", "Sachsen", "Sachsen-Anhalt", "Schleswig-Holstein", "Thüringen",
  ];
  const districts = editionFields.filter((field) => field.type === "district");
  const former = editionFields.filter((field) => field.type === "former-district");
  const formerSpecial = editionFields.filter((field) => field.type === "former-special");
  const special = editionFields.filter((field) => field.type === "special");
  const districtPanel = createTabView("districts", "Ortskürzel", districts);
  createSectionDivider(districtPanel, "AKTUELL", "Stadt- und Landkreiskennzeichen");
  const formerPanel = createTabView("former", "Auslaufend", [...former, ...formerSpecial]);
  createSectionDivider(formerPanel, "AUSLAUFEND", "Frühere Ortskennzeichen");
  const specialPanel = createTabView("special", "Spezial", special);
  createSectionDivider(
    specialPanel,
    "SONDERKENNZEICHEN",
    "Besondere deutsche Kennzeichen",
    "Ein Fahrzeug kann mehrere passende Felder erfüllen, etwa Ortskürzel und H-Kennzeichen.",
  );
  const specialGroupOrder = [
    ["Sondertafeln", "Besondere Tafeln und Zusätze"],
    ["Bund, Behörden & Militär", "Bund, Behörden und Militär"],
    ["Länderkennzeichen", "Landeskennzeichen"],
    ["Diplomat", "Diplomatie und internationale Organisationen"],
    ["Konsul", "Konsul-Zusatzschild"],
  ];
  for (const [category, title] of specialGroupOrder) {
    const fields = special.filter((field) => field.category === category);
    if (fields.length) createCategory(specialPanel, title, fields, false, "special");
  }

  for (const region of regionOrder) {
    // BK belongs to two states but is one observable code and therefore one field.
    const inRegion = (field) => field.region.split(", ")[0] === region;
    const currentFields = districts.filter(inRegion);
    const formerFields = former.filter(inRegion);
    if (currentFields.length) createCategory(districtPanel, region, currentFields, false, "districts");
    if (formerFields.length) createCategory(formerPanel, region, formerFields, false, "former");
  }

  if (formerSpecial.length) {
    createCategory(formerPanel, "Auslaufende Sonderkennzeichen", formerSpecial, false, "former");
  }
}

function buildBoard() {
  fieldButtons.clear();
  categoryViews.length = 0;
  tabViews.length = 0;
  elements.sectionTabs.replaceChildren();
  elements.sections.replaceChildren();
  activeTabId = "districts";
  if (activeEdition === "de") buildGermanyBoard();
  else buildAustriaBoard();
  elements.sectionTabs.style.gridTemplateColumns = `repeat(${tabViews.length}, minmax(0, 1fr))`;
  renderBoard();
}

function renderBoard() {
  for (const [id, button] of fieldButtons) {
    button.setAttribute("aria-pressed", String(foundIds.has(id)));
  }

  const total = editionFields.length;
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
    `${field.code} ${field.name} ${field.region || ""} ${regionName} ${field.category || ""} ${field.detail || ""} ${field.origin || ""} ${field.successor || ""}`,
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

function databaseFoundRef(user = activeUser, edition = activeEdition) {
  return ref(database, `users/${user.uid}/${EDITIONS[edition].foundPath}`);
}

async function saveChange(user, edition, operation, successMessage) {
  const state = writeStates[edition];
  if (state.pending === 0) state.failed = false;
  state.pending += 1;
  if (activeEdition === edition) setSyncStatus("Änderung wird synchronisiert …", "saving");
  try {
    await operation();
    if (activeUser !== user || writeStates[edition] !== state) return;
    state.pending -= 1;
    if (activeEdition === edition && state.pending === 0) {
      if (state.failed) setSyncStatus("Synchronisierung fehlgeschlagen", "error");
      else setSyncStatus(successMessage, "saved");
    }
  } catch (error) {
    if (activeUser !== user || writeStates[edition] !== state) return;
    state.pending = Math.max(0, state.pending - 1);
    state.failed = true;
    if (activeEdition === edition) setSyncStatus("Synchronisierung fehlgeschlagen", "error");
    showError(`${EDITIONS[edition].label}: ${errorMessage(error)}`);
  }
}

async function toggleField(fieldId) {
  if (!activeUser || !fieldById.has(fieldId)) return;
  const user = activeUser;
  const edition = activeEdition;
  const shouldMark = !foundIds.has(fieldId);
  if (shouldMark) foundIds.add(fieldId);
  else foundIds.delete(fieldId);
  renderBoard();

  const fieldRef = ref(database, `users/${user.uid}/${EDITIONS[edition].foundPath}/${fieldId}`);
  await saveChange(user, edition, () => shouldMark ? set(fieldRef, true) : remove(fieldRef), "Gespeichert und synchronisiert");
}

async function resetBoard() {
  if (!activeUser || foundIds.size === 0) return;
  const user = activeUser;
  const edition = activeEdition;
  if (!window.confirm(`Wirklich alle Markierungen für ${EDITIONS[edition].label} löschen?`)) return;
  const removals = Object.fromEntries([...foundIds].map((id) => [id, null]));
  foundIds.clear();
  renderBoard();
  // Only known fields are removed; unrecognized legacy values remain untouched.
  await saveChange(user, edition, () => update(databaseFoundRef(user, edition), removals), "Spielstand zurückgesetzt");
}

function clearUserState() {
  listenerGeneration += 1;
  if (stopFoundListener) stopFoundListener();
  stopFoundListener = null;
  activeUser = null;
  foundIds = new Set();
  writeStates = { at: { pending: 0 }, de: { pending: 0 } };
  elements.game.hidden = true;
  elements.gameActions.hidden = true;
  elements.accountEmail.hidden = true;
  elements.accountEmail.textContent = "";
  elements.accountCard.classList.remove("account-card--signed-in");
  setSyncStatus("");
  renderBoard();
}

function placeAccountCard(signedIn) {
  elements.emailLogin.hidden = signedIn;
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

function watchEditionState(user) {
  listenerGeneration += 1;
  const generation = listenerGeneration;
  const edition = activeEdition;
  if (stopFoundListener) stopFoundListener();
  stopFoundListener = null;
  foundIds = new Set();
  elements.game.hidden = true;
  elements.gameActions.hidden = true;
  renderBoard();
  setSyncStatus("Spielstand wird geladen …");

  stopFoundListener = onValue(
    databaseFoundRef(user, edition),
    (snapshot) => {
      if (generation !== listenerGeneration || activeUser !== user || activeEdition !== edition) return;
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
      if (writeStates[edition].pending > 0) setSyncStatus("Änderung wird synchronisiert …", "saving");
      else if (writeStates[edition].failed) setSyncStatus("Synchronisierung fehlgeschlagen", "error");
      else setSyncStatus("Gespeichert und synchronisiert", "saved");
      applySearch();
    },
    (error) => {
      if (generation !== listenerGeneration || activeUser !== user || activeEdition !== edition) return;
      elements.game.hidden = true;
      elements.gameActions.hidden = true;
      setSyncStatus("Spielstand konnte nicht geladen werden", "error");
      showError(errorMessage(error));
    },
  );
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
  watchEditionState(user);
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

async function sendEmailLink() {
  clearError();
  const email = elements.emailInput.value.trim();
  if (!email) {
    elements.emailLinkMessage.textContent = "Gib bitte zuerst deine E-Mail-Adresse ein.";
    elements.emailInput.focus();
    return;
  }

  elements.sendEmailLinkButton.disabled = true;
  elements.emailLinkMessage.textContent = "Anmeldelink wird gesendet …";
  try {
    const actionCodeSettings = {
      url: window.location.origin + window.location.pathname + window.location.search,
      handleCodeInApp: true,
    };
    await sendSignInLinkToEmail(auth, email, actionCodeSettings);
    window.sessionStorage.setItem("emailForSignIn", email);
    elements.emailLinkMessage.textContent = "Der Link wurde gesendet. Prüfe bitte dein E-Mail-Postfach.";
  } catch (error) {
    elements.emailLinkMessage.textContent = "";
    showError(errorMessage(error));
  } finally {
    elements.sendEmailLinkButton.disabled = false;
  }
}

async function completeEmailLinkSignIn() {
  if (!isSignInWithEmailLink(auth, window.location.href)) return;

  let email = window.sessionStorage.getItem("emailForSignIn");
  if (!email) {
    email = window.prompt("Gib bitte die E-Mail-Adresse ein, an die der Link gesendet wurde:");
  }
  if (!email) {
    showError("Ohne die E-Mail-Adresse kann die Anmeldung nicht abgeschlossen werden.");
    return;
  }

  try {
    await signInWithEmailLink(auth, email, window.location.href);
    window.sessionStorage.removeItem("emailForSignIn");
    const cleanUrl = new URL(window.location.href);
    cleanUrl.search = cleanUrl.searchParams.get("edition") === "de" ? "?edition=de" : "";
    window.history.replaceState(null, "", cleanUrl);
  } catch (error) {
    showError(errorMessage(error));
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

function updateEditionPresentation() {
  document.documentElement.dataset.edition = activeEdition;
  elements.editionAt.setAttribute("aria-pressed", String(activeEdition === "at"));
  elements.editionDe.setAttribute("aria-pressed", String(activeEdition === "de"));
  elements.editionName.textContent = EDITIONS[activeEdition].heading;
  elements.editionMark.className = `edition-mark edition-mark--${activeEdition}`;
  elements.footerAt.hidden = activeEdition !== "at";
  elements.footerDe.hidden = activeEdition !== "de";
  elements.footerSourceLabel.textContent = activeEdition === "de"
    ? "KBA & Wikipedia · Kfz-Kennzeichen (Deutschland)"
    : "Wikipedia · Kfz-Kennzeichen (Österreich)";
}

function switchEdition(edition, updateUrl = true) {
  if (!EDITIONS[edition] || edition === activeEdition) return;
  activeEdition = edition;
  editionFields = EDITIONS[edition].fields;
  fieldById = new Map(editionFields.map((field) => [field.id, field]));
  foundIds = new Set();
  elements.searchInput.value = "";
  clearError();
  updateEditionPresentation();
  buildBoard();
  if (updateUrl) {
    const url = new URL(window.location.href);
    if (edition === "de") url.searchParams.set("edition", "de");
    else url.searchParams.delete("edition");
    window.history.pushState(null, "", url);
  }
  if (activeUser) watchEditionState(activeUser);
}

elements.editionAt.addEventListener("click", () => switchEdition("at"));
elements.editionDe.addEventListener("click", () => switchEdition("de"));
window.addEventListener("popstate", () => {
  const edition = new URL(window.location.href).searchParams.get("edition") === "de" ? "de" : "at";
  switchEdition(edition, false);
});
elements.signInButton.addEventListener("click", handleSignIn);
elements.sendEmailLinkButton.addEventListener("click", sendEmailLink);
elements.emailInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    sendEmailLink();
  }
});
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

updateEditionPresentation();
buildBoard();
completeEmailLinkSignIn();
elements.signInButton.disabled = true;
elements.sendEmailLinkButton.disabled = true;
elements.accountMessage.textContent = "Anmeldestatus wird geprüft …";
onAuthStateChanged(
  auth,
  (user) => {
    elements.signInButton.disabled = false;
    elements.sendEmailLinkButton.disabled = false;
    if (user) {
      watchUserState(user);
      return;
    }

    clearUserState();
    placeAccountCard(false);
    elements.accountHeading.hidden = false;
    elements.accountHeading.textContent = "Spielstand synchronisieren";
    elements.accountMessage.textContent = "Melde dich mit Google oder per E-Mail-Link an, damit dein Fortschritt sicher gespeichert und synchronisiert wird.";
    elements.emailLinkMessage.textContent = "";
    elements.emailInput.value = "";
    elements.signInButton.hidden = false;
    elements.signOutButton.hidden = true;
  },
  (error) => {
    elements.signInButton.disabled = false;
    elements.sendEmailLinkButton.disabled = false;
    showError(errorMessage(error));
  },
);
