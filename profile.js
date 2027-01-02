import { state } from './stateManager.js';
import { ui, createModal, showToast, escapeHtml } from './ui.js';
import {
    NOTIFICATION_TYPES,
    getNormalizedNotificationSettings,
    setMasterPushEnabled,
    updateNotificationTypeToggle,
    sendLocalTestNotification
} from './notifications.js';

export async function openProfileModal(targetUserId = null) {
    if (!state.currentUser && !targetUserId) return;
    
    let userData = state.currentUser;
    
    if (targetUserId && (!state.currentUser || targetUserId !== state.currentUser.uid)) {
        const { getDoc, doc } = await import("https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js");
        const { db } = await import('./firebase.js');
        const userDoc = await getDoc(doc(db, "users", targetUserId));
        if (userDoc.exists()) {
            userData = { uid: targetUserId, ...userDoc.data() };
        } else {
            console.error("User not found");
            return;
        }
    }
    
    if (!userData) return;
    renderProfileStats(userData);
}

export function renderProfileStats(userData) {
    const stats = userData.stats || {
        gamesPlayed: 0,
        gamesWon: 0,
        totalScore: 0,
        modesPlayed: {}
    };

    const winRate = stats.gamesPlayed > 0 
        ? Math.round((stats.gamesWon / stats.gamesPlayed) * 100) 
        : 0;

    const avgScore = stats.gamesPlayed > 0 
        ? Math.round(stats.totalScore / stats.gamesPlayed) 
        : 0;

    let favoriteMode = 'None';
    if (stats.modesPlayed && Object.keys(stats.modesPlayed).length > 0) {
        favoriteMode = Object.keys(stats.modesPlayed).reduce((a, b) => stats.modesPlayed[a] > stats.modesPlayed[b] ? a : b);
        favoriteMode = favoriteMode.charAt(0).toUpperCase() + favoriteMode.slice(1);
    }

    const isOwnProfile = Boolean(state.currentUser && userData.uid === state.currentUser.uid);
    const notifPrefs = isOwnProfile ? getNormalizedNotificationSettings(userData) : null;
    const browserPerm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';

    let notifSectionHtml = '';
    if (isOwnProfile && notifPrefs) {
        const permBadge = browserPerm === 'denied'
            ? '<span class="text-[11px] bg-red-900/70 border border-red-500/60 text-red-200 px-2 py-0.5 rounded-full">Blocked in Browser</span>'
            : (notifPrefs.enabled && browserPerm === 'granted'
                ? '<span class="text-[11px] bg-green-900/70 border border-green-500/60 text-green-200 px-2 py-0.5 rounded-full">Active ✓</span>'
                : '<span class="text-[11px] bg-gray-700 border border-gray-600 text-gray-300 px-2 py-0.5 rounded-full">Off</span>');

        const togglesHtml = NOTIFICATION_TYPES.map(t => `
            <label class="flex items-center justify-between gap-3 py-2 border-t border-gray-700/70 text-sm cursor-pointer">
                <span class="text-gray-200 flex items-center gap-2"><span>${t.icon}</span><span>${t.label}</span></span>
                <input type="checkbox" data-notif-type="${t.key}" class="notif-type-checkbox w-4 h-4 accent-blue-500 cursor-pointer" ${notifPrefs[t.key] ? 'checked' : ''} ${notifPrefs.enabled ? '' : 'disabled'}>
            </label>
        `).join('');

        notifSectionHtml = `
            <div class="px-6 pb-6 relative z-10">
                <div class="bg-gray-800 border border-gray-700 rounded-xl p-4">
                    <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <div>
                            <h3 class="text-base font-bold text-blue-400 flex items-center gap-2">
                                <span>🔔 Push Notifications</span>
                                <span id="notif-perm-badge">${permBadge}</span>
                            </h3>
                            <p class="text-xs text-gray-400 mt-0.5">Receive alerts even when this tab is closed. Suppressed while you are focused on that game.</p>
                        </div>
                        <label class="flex items-center gap-2 cursor-pointer bg-gray-900/70 border border-gray-600 px-3 py-1.5 rounded-lg">
                            <span class="text-xs font-bold text-gray-200">Enable</span>
                            <input type="checkbox" id="notif-master-toggle" class="w-4 h-4 accent-blue-500 cursor-pointer" ${notifPrefs.enabled ? 'checked' : ''}>
                        </label>
                    </div>
                    <p id="notif-status-msg" class="text-xs text-amber-300 mb-2 empty:hidden"></p>
                    <div id="notif-types-list" class="mt-2 ${notifPrefs.enabled ? '' : 'opacity-50'}">
                        ${togglesHtml}
                    </div>
                    <div id="notif-test-row" class="${notifPrefs.enabled && browserPerm === 'granted' ? 'flex' : 'hidden'} justify-end mt-3 pt-2 border-t border-gray-700/70">
                        <button id="notif-test-btn" type="button" class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold py-1.5 px-3 rounded transition">Send Test Notification</button>
                    </div>
                </div>
            </div>
        `;
    }

    const modal = createModal('profile-modal', `
        <div class="modal-content bg-gray-900 w-full max-w-2xl text-left relative border border-gray-700 shadow-2xl p-0">
            <button type="button" data-action="close" aria-label="Close profile" class="sticky sm:absolute top-3 right-3 float-right sm:float-none w-10 h-10 flex items-center justify-center rounded-full bg-gray-800/90 hover:bg-gray-700 border border-gray-600 text-gray-200 hover:text-white text-2xl font-bold z-30 transition">&times;</button>
            <div class="relative overflow-hidden rounded-t-lg">
                <div class="absolute top-0 left-0 w-full h-32 bg-gradient-to-r from-purple-600 to-blue-600 opacity-20 pointer-events-none"></div>
                <div class="relative z-10 flex flex-col items-center pt-8 pb-6 px-4">
                    <div class="w-20 h-20 sm:w-24 sm:h-24 bg-gradient-to-br from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-3xl sm:text-4xl font-bold shadow-lg mb-3 border-4 border-gray-800">
                        ${escapeHtml(userData.displayName ? userData.displayName.charAt(0).toUpperCase() : '?')}
                    </div>
                    <h2 class="text-2xl sm:text-3xl font-bold text-white tracking-wide">${escapeHtml(userData.displayName || 'Player')}</h2>
                    <p class="text-gray-400 text-sm mt-1">Bingo Veteran</p>
                </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4 p-4 sm:p-6 pt-0 relative z-10">
                <div class="bg-gray-800 rounded-xl p-4 sm:p-5 flex items-center shadow-md border border-gray-700">
                    <div class="text-3xl sm:text-4xl mr-4 text-blue-400">🎲</div>
                    <div>
                        <p class="text-gray-400 text-xs sm:text-sm font-semibold uppercase tracking-wider">Games Played</p>
                        <p class="text-2xl sm:text-3xl font-bold text-white">${stats.gamesPlayed}</p>
                    </div>
                </div>

                <div class="bg-gray-800 rounded-xl p-4 sm:p-5 flex items-center shadow-md border border-gray-700">
                    <div class="text-3xl sm:text-4xl mr-4 text-green-400">🏆</div>
                    <div>
                        <p class="text-gray-400 text-xs sm:text-sm font-semibold uppercase tracking-wider">Games Won</p>
                        <p class="text-2xl sm:text-3xl font-bold text-white">${stats.gamesWon}</p>
                    </div>
                </div>

                <div class="bg-gray-800 rounded-xl p-4 sm:p-5 flex items-center shadow-md border border-gray-700">
                    <div class="text-3xl sm:text-4xl mr-4 text-yellow-400">⚡</div>
                    <div>
                        <p class="text-gray-400 text-xs sm:text-sm font-semibold uppercase tracking-wider">Win Rate</p>
                        <p class="text-2xl sm:text-3xl font-bold text-white">${winRate}%</p>
                    </div>
                </div>

                <div class="bg-gray-800 rounded-xl p-4 sm:p-5 flex items-center shadow-md border border-gray-700">
                    <div class="text-3xl sm:text-4xl mr-4 text-purple-400">❤️</div>
                    <div>
                        <p class="text-gray-400 text-xs sm:text-sm font-semibold uppercase tracking-wider">Favorite Mode</p>
                        <p class="text-2xl sm:text-3xl font-bold text-white">${favoriteMode}</p>
                    </div>
                </div>

                <div class="bg-gray-800 rounded-xl p-4 sm:p-5 flex items-center shadow-md border border-gray-700">
                    <div class="text-3xl sm:text-4xl mr-4 text-pink-400">🌟</div>
                    <div>
                        <p class="text-gray-400 text-xs sm:text-sm font-semibold uppercase tracking-wider">Total Score</p>
                        <p class="text-2xl sm:text-3xl font-bold text-white">${stats.totalScore.toLocaleString()}</p>
                    </div>
                </div>

                <div class="bg-gray-800 rounded-xl p-4 sm:p-5 flex items-center shadow-md border border-gray-700">
                    <div class="text-3xl sm:text-4xl mr-4 text-cyan-400">📈</div>
                    <div>
                        <p class="text-gray-400 text-xs sm:text-sm font-semibold uppercase tracking-wider">Avg Score</p>
                        <p class="text-2xl sm:text-3xl font-bold text-white">${avgScore.toLocaleString()}</p>
                    </div>
                </div>
            </div>
            ${notifSectionHtml}
        </div>
    `);

    if (isOwnProfile) {
        bindNotificationSettingsHandlers(modal);
    }
}

function bindNotificationSettingsHandlers(modal) {
    const masterToggle = modal.querySelector('#notif-master-toggle');
    const statusMsg = modal.querySelector('#notif-status-msg');
    const permBadge = modal.querySelector('#notif-perm-badge');
    const typesList = modal.querySelector('#notif-types-list');
    const testRow = modal.querySelector('#notif-test-row');
    const testBtn = modal.querySelector('#notif-test-btn');
    const typeCheckboxes = modal.querySelectorAll('.notif-type-checkbox');

    if (masterToggle) {
        masterToggle.onchange = async () => {
            const wantEnable = masterToggle.checked;
            masterToggle.disabled = true;
            if (statusMsg) statusMsg.textContent = wantEnable ? 'Requesting permission & registering push...' : 'Disabling push notifications...';

            const res = await setMasterPushEnabled(wantEnable);
            masterToggle.disabled = false;

            if (!res.ok) {
                masterToggle.checked = !wantEnable;
                if (statusMsg) statusMsg.textContent = res.message || 'Could not update push notifications.';
                if (res.reason === 'denied' && permBadge) {
                    permBadge.innerHTML = '<span class="text-[11px] bg-red-900/70 border border-red-500/60 text-red-200 px-2 py-0.5 rounded-full">Blocked in Browser</span>';
                }
                return;
            }

            const active = Boolean(res.enabled);
            if (statusMsg) statusMsg.textContent = '';
            if (typesList) typesList.classList.toggle('opacity-50', !active);
            typeCheckboxes.forEach(cb => { cb.disabled = !active; });
            if (testRow) {
                testRow.classList.toggle('hidden', !active);
                testRow.classList.toggle('flex', active);
            }
            if (permBadge) {
                permBadge.innerHTML = active
                    ? '<span class="text-[11px] bg-green-900/70 border border-green-500/60 text-green-200 px-2 py-0.5 rounded-full">Active ✓</span>'
                    : '<span class="text-[11px] bg-gray-700 border border-gray-600 text-gray-300 px-2 py-0.5 rounded-full">Off</span>';
            }
            showToast(active ? '🔔 Push notifications enabled!' : '🔕 Push notifications disabled.', 'info', 2800);
        };
    }

    typeCheckboxes.forEach(cb => {
        cb.onchange = async () => {
            const key = cb.dataset.notifType;
            cb.disabled = true;
            const ok = await updateNotificationTypeToggle(key, cb.checked);
            cb.disabled = !(masterToggle && masterToggle.checked);
            if (!ok) cb.checked = !cb.checked;
        };
    });

    if (testBtn) {
        testBtn.onclick = () => sendLocalTestNotification();
    }
}
