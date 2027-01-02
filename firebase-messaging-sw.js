// Firebase Cloud Messaging Service Worker for Phrase Bingo
// Handles background Web Push delivery (even when tabs/browser are closed),
// suppresses redundant OS popups when the relevant game tab is already focused,
// and focuses/opens the exact game + panel (chat / claims) on click.

importScripts('https://www.gstatic.com/firebasejs/11.6.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.6.1/firebase-messaging-compat.js');

firebase.initializeApp({
    apiKey: "AIzaSyDi4lqp8VnQK6OCWdTJ7nLg0MekDtuQqoY",
    authDomain: "phrasebingo.firebaseapp.com",
    projectId: "phrasebingo",
    storageBucket: "phrasebingo.firebasestorage.app",
    messagingSenderId: "67899629832",
    appId: "1:67899629832:web:bebc5dcb58dd89c0a90cbd",
    measurementId: "G-CGR9LQ8GJ3"
});

const messaging = firebase.messaging();

const ICON_DATA_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%232563eb'/%3E%3Ctext x='50%25' y='54%25' dominant-baseline='middle' text-anchor='middle' fill='white' font-family='Arial,sans-serif' font-size='40' font-weight='bold'%3EB%3C/text%3E%3C/svg%3E";

function getClientGameId(client) {
    if (!client || !client.url) return null;
    try {
        return new URL(client.url).searchParams.get('game');
    } catch (_) {
        return null;
    }
}

async function isRelevantTabFocused(gameId, type) {
    const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
    });
    for (const client of windowClients) {
        if (!client.focused) continue;
        if (type === 'gameInvite') {
            // Any focused app tab already shows the live invite badge/toast
            return true;
        }
        if (gameId && getClientGameId(client) === gameId) {
            return true;
        }
    }
    return false;
}

messaging.onBackgroundMessage(async (payload) => {
    const data = payload?.data || {};
    const title = data.title || payload?.notification?.title || 'Phrase Bingo';
    const body = data.body || payload?.notification?.body || '';
    const gameId = data.gameId || '';
    const panel = data.panel || '';
    const type = data.type || 'general';
    const tag = data.tag || (gameId ? `bingo-${type}-${gameId}` : `bingo-${type}`);

    // Don't pop an OS notification if the user is already focused on the relevant game tab
    if (await isRelevantTabFocused(gameId, type)) {
        return;
    }

    await self.registration.showNotification(title, {
        body,
        icon: ICON_DATA_URL,
        badge: ICON_DATA_URL,
        tag,
        renotify: true,
        dir: 'auto',
        data: { gameId, panel, type }
    });
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification?.data || {};
    const gameId = data.gameId || '';
    const panel = data.panel || '';

    const scopeUrl = new URL('./', self.registration.scope).href;
    let targetUrl = scopeUrl;
    if (gameId) {
        const params = new URLSearchParams({ game: gameId });
        if (panel) params.set('panel', panel);
        targetUrl = `${scopeUrl}?${params.toString()}`;
    }

    event.waitUntil((async () => {
        const windowClients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true
        });

        // 1. If a tab is already open on the exact game, focus it and open the relevant panel
        if (gameId) {
            for (const client of windowClients) {
                if (getClientGameId(client) === gameId) {
                    await client.focus();
                    client.postMessage({
                        type: 'OPEN_NOTIFICATION_PANEL',
                        gameId,
                        panel
                    });
                    return;
                }
            }
        }

        // 2. Otherwise open a new window (or navigate an existing home tab)
        if (self.clients.openWindow) {
            await self.clients.openWindow(targetUrl);
        }
    })());
});
