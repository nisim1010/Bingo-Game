// Client-side Push Notifications manager (Firebase Cloud Messaging + Service Worker).
// Strictly opt-in: browser permission is ONLY requested when the user enables the toggle.
// Syncs per-user notification settings & FCM registration tokens on `users/{uid}`.

import { getMessaging, getToken, deleteToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-messaging.js";
import { doc, updateDoc, arrayUnion, arrayRemove } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { app, db, VAPID_KEY } from './firebase.js';
import { state } from './stateManager.js';
import { ui, showToast, setMobileBoardTab } from './ui.js';

export const DEFAULT_NOTIFICATION_SETTINGS = {
    enabled: false,
    chatMention: true,
    claimVote: true,
    gameInvite: true,
    gameStarted: true,
    squareVetoed: true
};

export const NOTIFICATION_TYPES = [
    { key: 'chatMention', label: 'Tagged in in-game chat (@mentions)', icon: '💬' },
    { key: 'claimVote', label: 'New claim needs my vote (evidence uploaded)', icon: '⚖️' },
    { key: 'gameInvite', label: 'Game invite received', icon: '📩' },
    { key: 'gameStarted', label: 'Game started', icon: '🚀' },
    { key: 'squareVetoed', label: 'My prediction square was vetoed', icon: '🚫' }
];

const LOCAL_TOKEN_KEY = 'bingo_fcm_token';
const ICON_DATA_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%232563eb'/%3E%3Ctext x='50%25' y='54%25' dominant-baseline='middle' text-anchor='middle' fill='white' font-family='Arial,sans-serif' font-size='40' font-weight='bold'%3EB%3C/text%3E%3C/svg%3E";

let messagingInstance = null;
let swRegistration = null;
let foregroundBound = false;
let swMessageBound = false;
let pendingDeepLinkPanel = null;

export function getNormalizedNotificationSettings(userData = state.currentUser) {
    const raw = userData?.notificationSettings || {};
    return {
        enabled: Boolean(raw.enabled),
        chatMention: raw.chatMention !== false,
        claimVote: raw.claimVote !== false,
        gameInvite: raw.gameInvite !== false,
        gameStarted: raw.gameStarted !== false,
        squareVetoed: raw.squareVetoed !== false
    };
}

export async function isPushSupported() {
    if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
        return false;
    }
    try {
        return await isSupported();
    } catch (_) {
        return false;
    }
}

async function ensureServiceWorker() {
    if (swRegistration) return swRegistration;
    if (!('serviceWorker' in navigator)) return null;
    try {
        swRegistration = await navigator.serviceWorker.register('./firebase-messaging-sw.js');
        await navigator.serviceWorker.ready;
        return swRegistration;
    } catch (err) {
        console.warn('Service worker registration failed:', err);
        return null;
    }
}

async function ensureMessaging() {
    if (messagingInstance) return messagingInstance;
    const supported = await isPushSupported();
    if (!supported || !app) return null;
    messagingInstance = getMessaging(app);
    if (!foregroundBound) {
        foregroundBound = true;
        onMessage(messagingInstance, async (payload) => {
            await handleForegroundPush(payload);
        });
    }
    return messagingInstance;
}

/**
 * Open the relevant in-game panel (chat or claims) requested by a notification click.
 */
export function openNotificationPanel(panel) {
    if (!panel) return;
    const isMobile = window.matchMedia('(max-width: 1023px)').matches;
    if (panel === 'chat') {
        import('./chat.js').then(c => c.setGameChatOpen(true));
    } else if (panel === 'claims') {
        if (isMobile) {
            setMobileBoardTab('claims');
        } else if (ui.activeClaimsSection) {
            ui.activeClaimsSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
            ui.activeClaimsSection.classList.add('ring-2', 'ring-yellow-400', 'rounded-lg');
            setTimeout(() => ui.activeClaimsSection.classList.remove('ring-2', 'ring-yellow-400', 'rounded-lg'), 1800);
        }
    }
}

export function setPendingDeepLinkPanel(panel) {
    pendingDeepLinkPanel = panel || null;
}

export function consumePendingDeepLinkPanel() {
    if (!pendingDeepLinkPanel) return;
    const panel = pendingDeepLinkPanel;
    pendingDeepLinkPanel = null;
    setTimeout(() => openNotificationPanel(panel), 250);
}

/**
 * Listen for postMessage from the Service Worker when the user clicks a notification
 * while a game tab is already open. Never requests notification permission.
 */
export function initNotificationListeners() {
    if (swMessageBound || !('serviceWorker' in navigator)) return;
    swMessageBound = true;

    navigator.serviceWorker.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || msg.type !== 'OPEN_NOTIFICATION_PANEL') return;
        if (msg.gameId && state.gameId === msg.gameId && msg.panel) {
            openNotificationPanel(msg.panel);
        }
    });
}

async function handleForegroundPush(payload) {
    const data = payload?.data || {};
    const title = data.title || payload?.notification?.title || 'Phrase Bingo';
    const body = data.body || payload?.notification?.body || '';
    const gameId = data.gameId || '';
    const panel = data.panel || '';
    const type = data.type || 'general';

    const settings = getNormalizedNotificationSettings();
    if (!settings.enabled || settings[type] === false) return;

    const tabFocused = !document.hidden && document.hasFocus();
    const onSameGame = Boolean(gameId && state.gameId === gameId);

    // Never show an OS notification while the user is actively focused on the relevant game tab
    if (tabFocused && (onSameGame || type === 'gameInvite')) {
        return;
    }

    if (Notification.permission === 'granted') {
        const reg = await ensureServiceWorker();
        if (reg && typeof reg.showNotification === 'function') {
            await reg.showNotification(title, {
                body,
                icon: ICON_DATA_URL,
                badge: ICON_DATA_URL,
                tag: data.tag || `bingo-${type}-${gameId || 'all'}`,
                renotify: true,
                dir: 'auto',
                data: { gameId, panel, type }
            });
            return;
        }
    }

    // Gentle in-app toast fallback when viewing another screen inside the app
    showToast(`${title}${body ? `: ${body}` : ''}`, 'info', 4500);
}

/**
 * Called silently after login ONLY if the user has ALREADY opted in AND browser permission
 * is already 'granted'. Never prompts the user on page load.
 */
export async function syncPushTokenIfOptedIn(uid, userData) {
    if (!uid || !userData) return;
    const settings = getNormalizedNotificationSettings(userData);
    if (!settings.enabled) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

    try {
        const messaging = await ensureMessaging();
        const reg = await ensureServiceWorker();
        if (!messaging || !reg || !VAPID_KEY) return;

        const token = await getToken(messaging, {
            vapidKey: VAPID_KEY,
            serviceWorkerRegistration: reg
        });
        if (!token) return;

        localStorage.setItem(LOCAL_TOKEN_KEY, token);
        const existingTokens = Array.isArray(userData.fcmTokens) ? userData.fcmTokens : [];
        if (!existingTokens.includes(token)) {
            await updateDoc(doc(db, 'users', uid), {
                fcmTokens: arrayUnion(token)
            });
        }
    } catch (err) {
        console.warn('Silent FCM token sync skipped:', err.message || err);
    }
}

/**
 * Called ONLY when the user explicitly toggles Master Push Notifications ON/OFF in Profile.
 */
export async function setMasterPushEnabled(enable) {
    if (!state.currentUser?.uid) {
        return { ok: false, reason: 'not-logged-in', message: 'Please log in first.' };
    }
    const uid = state.currentUser.uid;
    const currentSettings = getNormalizedNotificationSettings();

    if (!enable) {
        const nextSettings = { ...currentSettings, enabled: false };
        const storedToken = localStorage.getItem(LOCAL_TOKEN_KEY);
        const updatePayload = { notificationSettings: nextSettings };
        if (storedToken) {
            updatePayload.fcmTokens = arrayRemove(storedToken);
        }
        try {
            await updateDoc(doc(db, 'users', uid), updatePayload);
            if (storedToken) {
                localStorage.removeItem(LOCAL_TOKEN_KEY);
            }
            if (messagingInstance) {
                await deleteToken(messagingInstance).catch(() => {});
            }
            state.currentUser.notificationSettings = nextSettings;
            return { ok: true, enabled: false };
        } catch (err) {
            console.error('Failed disabling push notifications:', err);
            return { ok: false, reason: 'save-error', message: 'Could not save notification settings.' };
        }
    }

    // Enabling: check browser support & request permission ONLY now
    const supported = await isPushSupported();
    if (!supported) {
        return {
            ok: false,
            reason: 'unsupported',
            message: 'Push notifications are not supported in this browser (on iOS Safari, add the site to your Home Screen first).'
        };
    }

    if (Notification.permission === 'denied') {
        return {
            ok: false,
            reason: 'denied',
            message: 'Notifications are blocked in your browser settings. Please allow notifications for this site and try again.'
        };
    }

    const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();

    if (permission !== 'granted') {
        return {
            ok: false,
            reason: 'permission-declined',
            message: 'Notification permission was not granted.'
        };
    }

    const reg = await ensureServiceWorker();
    const messaging = await ensureMessaging();
    if (!reg || !messaging) {
        return {
            ok: false,
            reason: 'sw-failed',
            message: 'Could not register the notification service worker.'
        };
    }

    let token = null;
    try {
        token = await getToken(messaging, {
            vapidKey: VAPID_KEY,
            serviceWorkerRegistration: reg
        });
    } catch (err) {
        console.error('Failed to obtain FCM token:', err);
        return {
            ok: false,
            reason: 'token-failed',
            message: `Could not register push token (${err.code || err.message || 'unknown error'}).`
        };
    }

    if (!token) {
        return {
            ok: false,
            reason: 'no-token',
            message: 'Browser did not return a push token.'
        };
    }

    localStorage.setItem(LOCAL_TOKEN_KEY, token);
    const nextSettings = { ...currentSettings, enabled: true };
    try {
        await updateDoc(doc(db, 'users', uid), {
            notificationSettings: nextSettings,
            fcmTokens: arrayUnion(token)
        });
        state.currentUser.notificationSettings = nextSettings;
        return { ok: true, enabled: true };
    } catch (err) {
        console.error('Failed saving push token:', err);
        return { ok: false, reason: 'save-error', message: 'Could not save push subscription.' };
    }
}

export async function updateNotificationTypeToggle(typeKey, value) {
    if (!state.currentUser?.uid) return false;
    const currentSettings = getNormalizedNotificationSettings();
    const nextSettings = { ...currentSettings, [typeKey]: Boolean(value) };
    try {
        await updateDoc(doc(db, 'users', state.currentUser.uid), {
            notificationSettings: nextSettings
        });
        state.currentUser.notificationSettings = nextSettings;
        return true;
    } catch (err) {
        console.error('Failed updating notification toggle:', err);
        showToast('Could not save notification preference.', 'error');
        return false;
    }
}

export async function cleanupPushTokenOnLogout(uid) {
    const storedToken = localStorage.getItem(LOCAL_TOKEN_KEY);
    if (!uid || !storedToken) return;
    try {
        await updateDoc(doc(db, 'users', uid), {
            fcmTokens: arrayRemove(storedToken)
        });
        localStorage.removeItem(LOCAL_TOKEN_KEY);
        if (messagingInstance) {
            await deleteToken(messagingInstance).catch(() => {});
        }
    } catch (err) {
        console.warn('Could not clean up FCM token on logout:', err.message || err);
    }
}

export async function sendLocalTestNotification() {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
        showToast('Enable push notifications first to test.', 'warning');
        return;
    }
    const reg = await ensureServiceWorker();
    if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification('Phrase Bingo — Test Notification 🔔', {
            body: 'Push notifications are active! Clicking a game alert will focus that game.',
            icon: ICON_DATA_URL,
            badge: ICON_DATA_URL,
            tag: 'bingo-test-notif',
            renotify: true,
            dir: 'auto',
            data: { gameId: state.gameId || '', panel: 'chat', type: 'test' }
        });
    } else {
        new Notification('Phrase Bingo — Test Notification 🔔', {
            body: 'Notifications are active!'
        });
    }
}
