import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore, connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { getStorage, connectStorageEmulator } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { getFunctions, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";

const firebaseConfig = {
    apiKey: "AIzaSyDi4lqp8VnQK6OCWdTJ7nLg0MekDtuQqoY",
    authDomain: "phrasebingo.firebaseapp.com",
    projectId: "phrasebingo",
    storageBucket: "phrasebingo.firebasestorage.app",
    messagingSenderId: "67899629832",
    appId: "1:67899629832:web:bebc5dcb58dd89c0a90cbd",
    measurementId: "G-CGR9LQ8GJ3"
};

export const VAPID_KEY = "BDrJcZyypsu7FVVTTSXNkBwPObhjpx91Ze-0l8GbFH3HipcIj3rdZXXhCcJ1iOCI_2yzlD3tKv5AbuQMtqpNmYY";

export let app, auth, db, storage, functions;

export function initializeFirebase() {
    try {
        app = initializeApp(firebaseConfig);
        auth = getAuth(app);
        db = getFirestore(app);
        storage = getStorage(app);
        functions = getFunctions(app);

        // Automatically connect to the local emulators if developing locally
        if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
            const emulatorHost = window.location.hostname;
            console.log(`Local development detected (${emulatorHost}). Connecting to Firebase Emulators.`);
            connectFunctionsEmulator(functions, emulatorHost, 5001);
            connectAuthEmulator(auth, `http://${emulatorHost}:9099`, { disableWarnings: true });
            connectFirestoreEmulator(db, emulatorHost, 8080);
            connectStorageEmulator(storage, emulatorHost, 9199);
        }
    } catch (e) {
        console.error("Firebase init failed:", e);
        alert("Could not connect to the game server. Please check your Firebase configuration.");
    }
}

