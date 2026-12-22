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
  accountHeading: document.getElementById("account-heading"),
  accountMessage: document.getElementById("authMessage"),
  accountEmail: document.getElementById("accountEmail"),
  signInButton: document.getElementById("signInButton"),
  signOutButton: document.getElementById("signOutButton"),
  syncStatus: document.getElementById("syncStatus"),
  appError: document.getElementById("appError"),
  game: document.getElementById("game"),
  foundCount: document.getElementById("foundCount"),
  totalCount: document.getElementById("totalCount"),
  progressTrack: document.getElementById("progressTrack"),
  progressFill: document.getElementById("progressFill"),
  winMessage: document.getElementById("winMessage"),
  printButton: document.getElementById("printButton"),
  resetButton: document.getElementById("resetButton"),
  searchInput: document.getElementById("searchInput"),
  noResults: document.getElementById("noResults"),
  sections: document.getElementById("sections"),
};

const fieldById = new Map(BINGO_FIELDS.map((field) => [field.id, field]));
const fieldButtons = new Map();
const categoryViews = [];
let activeUser = null;
let foundIds = new Set();
let stopFoundListener = null;
let pendingWrites = 0;

function showError(message) {
  elements.appError.textContent = message;
  elements.appError.hidden = false;
}

function clearError() {
  elements.appError.textContent = "";
  elements.appError.hidden = true;
}

function setSyncStatus(message, state = "") {
  elements.syncStatus.textContent = message;
  elements.syncStatus.dataset.state = state;
  elements.syncStatus.hidden = !message;
}

function errorMessage(error) {
  switch (error?.code) {
    case "auth/popup-closed-by-user":
      return "Die Anmeldung wurde geschlossen, bevor sie abgeschlossen war.";
    case "auth/popup-blocked":
      return "Der Browser hat das Anmeldefenster blockiert. Erlaube Pop-ups für diese Website und versuche es erneut.";
    case "auth/unauthorized-domain":
      return "Diese Website-Adresse ist in Firebase noch nicht für die Anmeldung freigegeben. Die endgültige GitHub-Adresse richten wir nach dem Hosting ein.";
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
  const categoryLabel = field.category === "Diplomat"
    ? "Diplomat"
    : field.category === "Konsul"
      ? "Konsul"
      : field.category;
  const accessibleDetail = field.region
    ? `; ${field.region}`
    : categoryLabel
      ? `; ${categoryLabel}`
      : "";
  button.setAttribute("aria-label", `${field.code}: ${field.name}${accessibleDetail}`);

  const code = document.createElement("span");
  code.className = "field-code";
  code.textContent = field.code;

  const name = document.createElement("span");
  name.className = "field-name";
  name.textContent = field.name;

  const detail = document.createElement("span");
  detail.className = "field-region";
  if (field.type === "former-district") detail.classList.add("field-note");
  detail.textContent = field.type === "special" ? categoryLabel : field.region || field.category;

  button.append(code, name, detail);
  button.addEventListener("click", () => toggleField(field.id));
  fieldButtons.set(field.id, button);
  return button;
}

function createCategory(title, fields, initiallyOpen) {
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
  count.textContent = `0 / ${fields.length}`;
  summary.append(heading, count);

  const grid = document.createElement("div");
  grid.className = "field-grid";
  for (const field of fields) grid.append(createFieldButton(field));

  details.append(summary, grid);
  elements.sections.append(details);
  categoryViews.push({ details, fields, count });
  return details;
}

function createSectionDivider(kicker, title, description) {
  const divider = document.createElement("div");
  divider.className = "section-divider";

  const label = document.createElement("p");
  label.className = "section-kicker";
  label.textContent = kicker;

  const heading = document.createElement("h2");
  heading.textContent = title;

  const copy = document.createElement("p");
  copy.className = "section-description";
  copy.textContent = description;

  divider.append(label, heading, copy);
  elements.sections.append(divider);
  return divider;
}

function buildBoard() {
  createCategory(
    "Bezirks- und Stadtkennzeichen",
    BINGO_FIELDS.filter((field) => field.type === "district"),
    true,
  );

  const formerHeading = createSectionDivider(
    "HISTORISCH",
    "Ehemalige Bezirkskennzeichen",
    "Diese Kürzel werden nicht mehr regulär vergeben. Sie sind getrennt von den aktuellen Bezirkskennzeichen aufgeführt.",
  );
  createCategory(
    "Auslaufende Bezirkskennzeichen",
    BINGO_FIELDS.filter((field) => field.type === "former-district"),
    false,
  );

  const specialHeading = createSectionDivider(
    "SONDERKENNZEICHEN",
    "Sonderkennzeichen & besondere Tafeln",
    "Nach Zweck gruppiert; historische Behörden- und Taxi-Serien stehen getrennt von heutigen Kennzeichen.",
  );

  const groupTitles = {
    Staat: "Behörden- und Staatskennzeichen",
    Alt: "Auslaufende Behördenkennzeichen",
    Tafel: "Besondere Tafeltypen",
    "Taxi-Serien": "Aktuelle Taxi-Serien",
    "Auslaufende Taxi-Serien": "Auslaufende Taxi-Serien",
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
  const korpsFields = BINGO_FIELDS
    .filter((field) => field.type === "special" && ["Diplomat", "Konsul"].includes(field.category))
    .sort((left, right) => {
      const regionDifference = korpsRank.get(left.name) - korpsRank.get(right.name);
      if (regionDifference !== 0) return regionDifference;
      return left.category === "Diplomat" ? -1 : 1;
    });

  const groups = [...new Set(SPECIAL_FIELDS.map(([, , category]) => category))];
  for (const group of groups) {
    if (group === "Konsul") continue;
    if (group === "Diplomat") {
      createCategory("Diplomatische & konsularische Kennzeichen", korpsFields, false);
      continue;
    }

    const fields = BINGO_FIELDS.filter((field) => field.type === "special" && field.category === group);
    createCategory(groupTitles[group] || group, fields, false);
  }

  elements.formerHeading = formerHeading;
  elements.specialHeading = specialHeading;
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
    category.count.textContent = `${categoryFound} / ${category.fields.length}`;
  }
}

function normalizeText(value) {
  return value
    .toLocaleLowerCase("de")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function applySearch() {
  const query = normalizeText(elements.searchInput.value.trim());
  let visibleCount = 0;

  for (const category of categoryViews) {
    let categoryVisible = 0;
    for (const field of category.fields) {
      const button = fieldButtons.get(field.id);
      const searchable = normalizeText(
        `${field.code} ${field.name} ${field.region || ""} ${field.category || ""}`,
      );
      const matches = !query || searchable.includes(query);
      button.hidden = !matches;
      if (matches) categoryVisible += 1;
    }

    category.details.hidden = categoryVisible === 0;
    if (query && categoryVisible > 0) category.details.open = true;
    if (!query) category.details.open = category.details.dataset.defaultOpen === "true";
    visibleCount += categoryVisible;
  }

  const hasVisibleType = (type) => categoryViews.some(
    (category) => !category.details.hidden && category.fields[0]?.type === type,
  );
  elements.formerHeading.hidden = !hasVisibleType("former-district");
  elements.specialHeading.hidden = !hasVisibleType("special");
  elements.noResults.hidden = visibleCount > 0;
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
  elements.accountEmail.hidden = true;
  elements.accountEmail.textContent = "";
  setSyncStatus("");
  renderBoard();
}

function watchUserState(user) {
  clearUserState();
  activeUser = user;
  elements.accountHeading.textContent = `Hallo, ${user.displayName || "Bingo-Spieler:in"}!`;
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
      setSyncStatus("Gespeichert und synchronisiert", "saved");
      applySearch();
    },
    (error) => {
      elements.game.hidden = true;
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
elements.searchInput.addEventListener("input", applySearch);

let printSnapshot = null;
window.addEventListener("beforeprint", () => {
  printSnapshot = {
    query: elements.searchInput.value,
    openStates: categoryViews.map(({ details }) => details.open),
  };
  elements.searchInput.value = "";
  applySearch();
  for (const { details } of categoryViews) details.open = true;
});
window.addEventListener("afterprint", () => {
  if (!printSnapshot) return;
  elements.searchInput.value = printSnapshot.query;
  applySearch();
  if (!printSnapshot.query) {
    categoryViews.forEach(({ details }, index) => {
      details.open = printSnapshot.openStates[index];
    });
  }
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
