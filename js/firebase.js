import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyC70ggCnNSC92rNkJaKKXjv3XRGgMIFwyA",
  authDomain: "license-plate-superbingo.firebaseapp.com",
  databaseURL: "https://license-plate-superbingo-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "license-plate-superbingo",
  storageBucket: "license-plate-superbingo.firebasestorage.app",
  messagingSenderId: "879294092517",
  appId: "1:879294092517:web:7d0a9a0035ba8299e3f00c",
};

export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
export const database = getDatabase(firebaseApp, firebaseConfig.databaseURL);
