import { state } from './stateManager.js';
import { db, storage } from './firebase.js';
import { doc, getDoc, updateDoc, arrayRemove, deleteDoc, collection, getDocs } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { ref, listAll, deleteObject } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { getGameSettings, isScoreEnabled, formatWinConditionLabel, formatTimerLabel, getSettingsSummaryItems } from './gameSettings.js';

export const ui = {};

export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function assignUIElements() {
    const ids = [
        'app', 'auth-container', 'user-info', 'user-display-name', 'logout-btn', 'login-register-buttons', 
        'login-btn-nav', 'register-btn-nav', 'friend-requests-btn', 'friend-requests-count', 
        'phrases-input', 'phrase-count', 'error-message', 
        'create-game-btn', 'game-link-input', 'copy-link-btn', 'go-to-my-card-btn', 
        'bingo-card-container', 'player-name-display', 'player-score-display', 'bingo-btn', 
        'leaderboard', 'recent-games', 'live-players-container', 
        'rare-phrases-input', 'rare-phrase-count', 'rare-phrases-container',
        'shared-rares-section', 'shared-rares-heading', 'shared-rares-container', 'ultra-rares-heading',
        'shared-rares-input', 'shared-rare-count', 'shared-rares-input-container',
        'common-phrases-label', 'shared-rares-label', 'rare-phrases-label',
        'game-settings-panel', 'setting-grid-size', 'setting-win-condition',
        'setting-jury-group', 'setting-jury-enabled', 'setting-timer-row', 'setting-timer-enabled',
        'setting-timer-inputs-wrap', 'setting-timer-value', 'setting-timer-unit', 'setting-timer-hint',
        'setting-rares-group', 'setting-shared-rares-enabled', 'setting-shared-rare-count-wrap', 'setting-shared-rare-count',
        'setting-ultra-rares-enabled', 'setting-ultra-rare-count-wrap', 'setting-ultra-rare-count',
        'setting-points-group', 'setting-normal-points', 'setting-shared-points-wrap', 'setting-shared-rare-points',
        'setting-ultra-points-wrap', 'setting-ultra-rare-points', 'setting-bingo-bonus',
        'setting-prediction-group', 'setting-multi-condition-min', 'setting-veto-enabled',
        'draft-settings-summary', 'lobby-settings-summary', 'board-settings-pills', 'board-card-wrapper', 'open-rules-btn',
        'draft-grid-total', 'draft-veto-note', 'draft-multi-rule-box', 'draft-multi-min-text',
        'phrase-set-name-wrap', 'phrase-set-name-input', 'set-load-warning', 'recent-sets-heading', 'recent-sets-type-badge',
        'draft-recent-sets-toggle', 'draft-recent-sets-list', 'draft-set-load-warning',
        'board-workspace', 'chat-toggle-btn', 'chat-unread-badge', 'chat-header-unread-badge',
        'chat-drawer-backdrop', 'chat-panel', 'chat-close-btn', 'chat-messages-list',
        'chat-jump-bottom-btn', 'chat-mention-dropdown', 'chat-rate-error', 'chat-char-count',
        'chat-input', 'chat-send-btn', 'chat-muted-notice', 'chat-muted-list-btn',
        'mobile-header-menu-btn', 'mobile-header-notif-dot', 'header-user-controls',
        'mobile-vote-alert-banner', 'mobile-vote-alert-text', 'mobile-board-nav',
        'mobile-tab-btn-board', 'mobile-tab-btn-claims', 'mobile-nav-claims-badge',
        'mobile-tab-btn-rares', 'mobile-tab-rares-icon', 'mobile-tab-rares-label',
        'mobile-tab-btn-players', 'mobile-tab-btn-chat', 'mobile-nav-chat-badge',
        'mobile-join-invites-badge', 'mobile-create-phrases-label',
        'board-col-main', 'board-col-players',
        'active-games-container', 'active-games-list', 'join-by-id-input', 'join-by-id-btn', 'friends-list',
        'go-to-create-btn', 'go-to-join-btn', 'home-game-view', 'mode-game-view', 'select-phrase-bingo-btn', 'create-game-view', 'join-game-view', 
        'link-game-view', 'board-game-view', 'loading-spinner', 'game-id-display', 'copy-game-id-btn',
        'friend-search-input', 'friend-search-btn', 'friend-search-results', 'leaderboard-panel', 'friends-panel',
        'leaderboard-tab-btn', 'friends-tab-btn', 'game-invites-btn', 'game-invites-count',
        'page-title', 'back-to-home-btn', 'game-invites-container', 'game-invites-list',
        'select-classic-bingo-btn', 'select-social-bingo-btn', 'rare-phrases-input-container',
        'rare-phrases-section', 'caller-ui-section', 'current-draw-display', 'draw-next-btn', 'previous-draws-container',
        'score-display-wrapper', 'common-phrases-input-container', 'draft-game-view', 'draft-board-container',
        'submit-draft-btn', 'multi-condition-count', 'draft-error-msg', 'lobby-game-view', 'manager-controls',
        'force-start-btn', 'lobby-players-list', 'prev-board-btn', 'current-board-label', 'next-board-btn', 'veto-board-container',
        'evidence-modal', 'evidence-square-text', 'evidence-input', 'submit-evidence-btn', 'evidence-square-index', 'evidence-image-input', 'evidence-image-preview-container',
        'active-claims-section', 'active-claims-list', 'social-mode-explanation', 'board-grid-container', 'board-col-claims', 'board-col-rare', 'manage-bans-btn',
        'game-mode-hint', 'toggle-sound-btn', 'evidence-dropzone', 'evidence-upload-status', 'toast-container', 'vote-needed-pill', 'vote-needed-pill-text',
        'draft-game-id-display', 'draft-players-bar', 'lobby-game-id-display'
    ];

    ids.forEach(id => {
        const key = id.replace(/-(\w)/g, (_, c) => c.toUpperCase());
        ui[key] = document.getElementById(id);
    });
}

export function createModal(id, innerHTML) {
    let modal = document.getElementById(id);
    if (!modal) {
        modal = document.createElement('div');
        modal.id = id;
        modal.className = 'modal-backdrop bg-black bg-opacity-70';
        ui.app.appendChild(modal);
        const key = id.replace(/-(\w)/g, (_, c) => c.toUpperCase());
        ui[key] = modal;
    }
    if (innerHTML !== undefined) {
        modal.innerHTML = innerHTML;
    }
    modal.classList.remove('hidden');
    return modal;
}

export function showToast(message, type = 'info', durationMs = 4500) {
    if (!ui.toastContainer) return;
    const colorMap = {
        success: 'bg-green-700 border-green-400 text-white',
        error: 'bg-red-700 border-red-400 text-white',
        warning: 'bg-amber-600 border-amber-300 text-white',
        info: 'bg-gray-800 border-blue-400 text-gray-100'
    };
    const toast = document.createElement('div');
    toast.className = `toast-item pointer-events-auto px-4 py-3 rounded-lg border shadow-xl text-sm font-medium flex items-start justify-between gap-3 ${colorMap[type] || colorMap.info}`;
    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    const closeBtn = document.createElement('button');
    closeBtn.className = 'text-white/80 hover:text-white font-bold leading-none';
    closeBtn.innerHTML = '&times;';
    closeBtn.onclick = () => toast.remove();
    toast.appendChild(textSpan);
    toast.appendChild(closeBtn);
    ui.toastContainer.appendChild(toast);
    setTimeout(() => {
        toast.style.transition = 'opacity 0.3s ease';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 300);
    }, durationMs);
}

export function openImageLightbox(imgSrc) {
    const modal = createModal('image-lightbox-modal', `
        <div class="relative max-w-[95vw] max-h-[95vh] flex items-center justify-center p-2">
            <button data-action="close" class="fixed top-4 right-5 bg-gray-900/90 hover:bg-gray-800 text-white rounded-full w-10 h-10 text-2xl font-bold flex items-center justify-center border border-gray-600 z-10">&times;</button>
            <img src="${imgSrc}" class="max-w-[92vw] max-h-[88vh] object-contain rounded-lg shadow-2xl border border-gray-600 cursor-zoom-out">
        </div>
    `);
    const img = modal.querySelector('img');
    if (img) {
        img.onclick = () => modal.classList.add('hidden');
    }
}

let titleFlashInterval = null;
let lastFaviconKey = null;

function drawFavicon(badgeCount) {
    const key = badgeCount > 0 ? `badge_${Math.min(badgeCount, 99)}` : 'clean';
    if (lastFaviconKey === key) return;
    lastFaviconKey = key;

    try {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Blue rounded square background
        ctx.fillStyle = '#2563eb';
        ctx.beginPath();
        ctx.roundRect(0, 0, 64, 64, 14);
        ctx.fill();

        // Bold white B
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 40px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('B', 32, 35);

        // Red notification dot in top-right when action is needed
        if (badgeCount > 0) {
            ctx.beginPath();
            ctx.arc(49, 15, 14, 0, Math.PI * 2);
            ctx.fillStyle = '#ef4444';
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = '#111827';
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 17px Arial, sans-serif';
            ctx.fillText(badgeCount > 9 ? '9+' : String(badgeCount), 49, 16);
        }

        let link = document.getElementById('dynamic-favicon');
        if (!link) {
            link = document.createElement('link');
            link.id = 'dynamic-favicon';
            link.rel = 'icon';
            document.head.appendChild(link);
        }
        link.type = 'image/png';
        link.href = canvas.toDataURL('image/png');
    } catch (_) {}
}

export function playNotificationSound(kind = 'alert') {
    if (localStorage.getItem('bingo_sound_muted') === 'true') return;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') return; // Respect browser autoplay rules before user interaction
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        if (kind === 'tick') {
            osc.type = 'sine';
            osc.frequency.value = 880;
            gain.gain.setValueAtTime(0.06, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.09);
        } else {
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(660, ctx.currentTime);
            osc.frequency.setValueAtTime(880, ctx.currentTime + 0.09);
            gain.gain.setValueAtTime(0.11, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.29);
        }
    } catch (_) {}
}

export function updateTabNotification({ pendingVotes = 0, pendingInvites = state.pendingInviteCount || 0, urgentSeconds = null, unreadMentions = state.unreadChatMentions || 0 } = {}) {
    if (titleFlashInterval) {
        clearInterval(titleFlashInterval);
        titleFlashInterval = null;
    }

    const totalBadge = pendingVotes > 0
        ? pendingVotes
        : (unreadMentions > 0 ? unreadMentions : pendingInvites);
    drawFavicon(totalBadge);

    if (pendingVotes > 0) {
        const baseTitle = `(${pendingVotes}) Phrase Bingo - Vote needed!`;
        if (urgentSeconds !== null && urgentSeconds <= 15 && document.hidden) {
            let toggle = false;
            document.title = `⏰ VOTE NOW (${urgentSeconds}s)! - Phrase Bingo`;
            titleFlashInterval = setInterval(() => {
                if (!document.hidden) {
                    clearInterval(titleFlashInterval);
                    titleFlashInterval = null;
                    document.title = baseTitle;
                    return;
                }
                toggle = !toggle;
                document.title = toggle ? baseTitle : `⏰ VOTE NOW! - Phrase Bingo`;
            }, 900);
        } else {
            document.title = baseTitle;
        }
    } else if (unreadMentions > 0) {
        document.title = `(${unreadMentions}) @Mentioned - Phrase Bingo`;
    } else if (pendingInvites > 0) {
        document.title = `(${pendingInvites}) Phrase Bingo - Game invite!`;
    } else {
        document.title = 'Phrase Bingo';
    }

    // Update sticky desktop vote-needed pill + mobile non-overlapping banner & Claims tab badge
    const onBoard = ui.boardGameView && !ui.boardGameView.classList.contains('hidden');
    if (ui.voteNeededPill && ui.voteNeededPillText) {
        if (onBoard && pendingVotes > 0) {
            ui.voteNeededPillText.textContent = `${pendingVotes} claim${pendingVotes === 1 ? '' : 's'} need${pendingVotes === 1 ? 's' : ''} your vote`;
            ui.voteNeededPill.classList.remove('hidden');
            ui.voteNeededPill.classList.add('flex');
            ui.voteNeededPill.onclick = () => {
                if (window.matchMedia('(max-width: 1023px)').matches) {
                    setMobileBoardTab('claims');
                } else if (ui.activeClaimsSection) {
                    ui.activeClaimsSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    ui.activeClaimsSection.classList.add('ring-2', 'ring-yellow-400', 'rounded-lg');
                    setTimeout(() => ui.activeClaimsSection.classList.remove('ring-2', 'ring-yellow-400', 'rounded-lg'), 1500);
                }
            };
        } else {
            ui.voteNeededPill.classList.add('hidden');
            ui.voteNeededPill.classList.remove('flex');
        }
    }

    if (ui.mobileNavClaimsBadge) {
        ui.mobileNavClaimsBadge.textContent = pendingVotes > 99 ? '99+' : String(pendingVotes);
        ui.mobileNavClaimsBadge.classList.toggle('hidden', !onBoard || pendingVotes <= 0);
    }

    if (ui.mobileVoteAlertBanner && ui.mobileVoteAlertText) {
        const activeTab = ui.boardGameView?.dataset.mobileTab || 'board';
        const showMobileBanner = onBoard && pendingVotes > 0 && activeTab !== 'claims';
        ui.mobileVoteAlertText.textContent = `${pendingVotes} claim${pendingVotes === 1 ? '' : 's'} need${pendingVotes === 1 ? 's' : ''} your vote — Tap to review`;
        ui.mobileVoteAlertBanner.classList.toggle('hidden', !showMobileBanner);
        ui.mobileVoteAlertBanner.classList.toggle('flex', showMobileBanner);
    }
}

export function toggleMobileHeaderMenu(forceClose = false) {
    if (!ui.headerUserControls) return;
    if (forceClose) {
        ui.headerUserControls.classList.remove('mobile-open');
    } else {
        ui.headerUserControls.classList.toggle('mobile-open');
    }
}

function updateMobileHeaderNotifDot() {
    if (!ui.mobileHeaderNotifDot) return;
    const reqCount = parseInt(ui.friendRequestsCount?.textContent || '0', 10) || 0;
    const invCount = parseInt(ui.gameInvitesCount?.textContent || '0', 10) || 0;
    ui.mobileHeaderNotifDot.classList.toggle('hidden', reqCount + invCount <= 0);
}

export function setMobileBoardTab(tab) {
    if (!ui.boardGameView) return;
    const validTabs = ['board', 'claims', 'rares', 'players'];
    const nextTab = validTabs.includes(tab) ? tab : 'board';
    ui.boardGameView.dataset.mobileTab = nextTab;

    const btnMap = {
        board: ui.mobileTabBtnBoard,
        claims: ui.mobileTabBtnClaims,
        rares: ui.mobileTabBtnRares,
        players: ui.mobileTabBtnPlayers
    };
    Object.entries(btnMap).forEach(([key, btn]) => {
        if (!btn) return;
        const isActive = key === nextTab;
        btn.classList.toggle('active', isActive);
        btn.classList.toggle('text-blue-400', isActive);
        btn.classList.toggle('text-gray-400', !isActive);
    });

    // Close phone chat drawer when switching to another panel so nothing overlaps
    if (window.matchMedia('(max-width: 1023px)').matches) {
        import('./chat.js').then(c => c.setGameChatOpen(false));
    }

    // Hide inline mobile vote banner while already looking at Claims
    if (ui.mobileVoteAlertBanner) {
        const badgeCount = parseInt(ui.mobileNavClaimsBadge?.textContent || '0', 10) || 0;
        const shouldShow = badgeCount > 0 && nextTab !== 'claims';
        ui.mobileVoteAlertBanner.classList.toggle('hidden', !shouldShow);
        ui.mobileVoteAlertBanner.classList.toggle('flex', shouldShow);
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
}

export function setMobileViewTab(view, tab) {
    const viewEl = document.getElementById(`${view}-game-view`);
    const navEl = document.getElementById(`mobile-${view}-nav`);
    if (!viewEl) return;

    viewEl.dataset.mobileTab = tab;

    if (navEl) {
        navEl.querySelectorAll('[data-action="mobile-view-tab"]').forEach(btn => {
            const isActive = btn.dataset.tab === tab;
            btn.classList.toggle('active', isActive);
            btn.classList.toggle('text-blue-400', isActive);
            btn.classList.toggle('text-gray-400', !isActive);
        });
    }

    if (view === 'home') {
        if (tab === 'ranks') switchTab('leaderboard');
        else if (tab === 'friends') switchTab('friends');
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
}

export function showMessage(title, text) {
    createModal('message-modal', `
        <div class="modal-content bg-gray-800 text-center">
            <h2 class="text-2xl font-bold text-gray-100 mb-4">${title}</h2>
            <p class="text-lg text-gray-300">${text}</p>
            <button data-action="close" class="mt-6 bg-blue-600 text-white font-bold py-2 px-4 rounded-lg hover:bg-blue-700">OK</button>
        </div>`);
}

export function showConfirm(title, text, confirmLabel = 'Confirm') {
    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.className = 'modal-backdrop bg-black bg-opacity-70';
        modal.innerHTML = `
            <div class="modal-content bg-gray-800 text-center w-11/12 max-w-md border border-gray-700">
                <h2 class="text-2xl font-bold text-gray-100 mb-4">${escapeHtml(title)}</h2>
                <p class="text-base text-gray-300 mb-6">${escapeHtml(text)}</p>
                <div class="flex justify-center space-x-4 mt-2">
                    <button id="confirm-yes" class="bg-red-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-red-700 transition">${escapeHtml(confirmLabel)}</button>
                    <button id="confirm-no" class="bg-gray-600 text-white font-bold py-2 px-6 rounded-lg hover:bg-gray-500 transition">Cancel</button>
                </div>
            </div>`;
        document.body.appendChild(modal);

        modal.querySelector('#confirm-yes').onclick = () => {
            modal.remove();
            resolve(true);
        };
        modal.querySelector('#confirm-no').onclick = () => {
            modal.remove();
            resolve(false);
        };
    });
}

export function updateAuthUI(isLoggedIn, currentUser) {
    if (ui.friendSearchResults) ui.friendSearchResults.innerHTML = '';
    if (ui.friendSearchInput) ui.friendSearchInput.value = '';
    if (isLoggedIn) {
        ui.userDisplayName.textContent = `${currentUser.displayName}`;
        ui.userInfo.classList.remove('hidden');
        ui.userInfo.classList.add('flex');
        ui.friendRequestsBtn.classList.remove('hidden');
        ui.gameInvitesBtn.classList.remove('hidden');
        ui.loginRegisterButtons.classList.add('hidden');
    } else {
        ui.userInfo.classList.add('hidden');
        ui.userInfo.classList.remove('flex');
        ui.friendRequestsBtn.classList.add('hidden');
        ui.gameInvitesBtn.classList.add('hidden');
        ui.loginRegisterButtons.classList.remove('hidden');
    }
}

export function resetGameUI() {
    if (ui.bingoCardContainer) ui.bingoCardContainer.innerHTML = '';
    if (ui.livePlayersContainer) ui.livePlayersContainer.innerHTML = '';
    if (ui.activeClaimsList) ui.activeClaimsList.innerHTML = '';
    if (ui.rarePhrasesContainer) ui.rarePhrasesContainer.innerHTML = '';
    if (ui.sharedRaresContainer) ui.sharedRaresContainer.innerHTML = '';
    if (ui.previousDrawsContainer) ui.previousDrawsContainer.innerHTML = '';
    if (ui.draftBoardContainer) ui.draftBoardContainer.innerHTML = '';
    if (ui.lobbyPlayersList) ui.lobbyPlayersList.innerHTML = '';
    if (ui.vetoBoardContainer) ui.vetoBoardContainer.innerHTML = '';
    if (ui.currentDrawDisplay) ui.currentDrawDisplay.textContent = '--';
    if (ui.playerScoreDisplay) ui.playerScoreDisplay.textContent = '0';
    if (ui.manageBansBtn) ui.manageBansBtn.classList.add('hidden');
    if (ui.drawNextBtn) ui.drawNextBtn.classList.add('hidden');
    if (ui.gameModeHint) ui.gameModeHint.textContent = '';
    if (ui.bingoBtn) {
        ui.bingoBtn.disabled = false;
        ui.bingoBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        ui.bingoBtn.textContent = 'BINGO!';
    }
    if (ui.evidenceModal) ui.evidenceModal.classList.add('hidden');
    if (ui.voteNeededPill) {
        ui.voteNeededPill.classList.add('hidden');
        ui.voteNeededPill.classList.remove('flex');
    }
    if (ui.mobileVoteAlertBanner) {
        ui.mobileVoteAlertBanner.classList.add('hidden');
        ui.mobileVoteAlertBanner.classList.remove('flex');
    }
    if (ui.mobileNavClaimsBadge) ui.mobileNavClaimsBadge.classList.add('hidden');
    setMobileBoardTab('board');
    updateTabNotification({ pendingVotes: 0, pendingInvites: state.pendingInviteCount || 0 });
}

export function renderSettingsSummary(containerEl, gameData, prefixLabel = null) {
    if (!containerEl || !gameData) return;
    const items = getSettingsSummaryItems(gameData);
    containerEl.innerHTML = '';
    if (prefixLabel) {
        const prefix = document.createElement('span');
        prefix.className = 'text-xs font-semibold text-gray-400 mr-1';
        prefix.textContent = prefixLabel;
        containerEl.appendChild(prefix);
    }
    items.forEach(item => {
        const pill = document.createElement('span');
        pill.className = `inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border ${item.color}`;
        pill.textContent = `${item.label}: ${item.value}`;
        containerEl.appendChild(pill);
    });
}

export function openRulesModal(gameData) {
    if (!gameData) return;
    const s = getGameSettings(gameData);
    const mode = gameData.mode || 'phrase';
    const modeLabel = mode === 'classic' ? 'Classic Bingo' : (mode === 'social' ? "Wasn't on my bingo this year" : 'Phrase Bingo');
    const scoreOn = isScoreEnabled(s);

    const rows = [
        ['Mode', modeLabel],
        ['Grid Size', `${s.gridSize}×${s.gridSize} (${s.gridSize * s.gridSize} squares, ${s.gridSize}-in-a-row to win)`],
        ['Win Condition', formatWinConditionLabel(s.winCondition)]
    ];

    if (mode !== 'classic') {
        rows.push(['Jury System', s.juryEnabled ? `Enabled (Evidence & Vote · ${formatTimerLabel(s.votingTimerSec)})` : 'Disabled (Honor System — instant claims)']);
    }

    if (mode === 'phrase') {
        rows.push(['Shared Rares', s.sharedRaresEnabled ? `On (${s.sharedRareCount} phrases${scoreOn ? `, ${s.sharedRarePoints} pts` : ''})` : 'Off']);
        rows.push(['Ultra Rares', s.ultraRaresEnabled ? `On (${s.ultraRareCount} phrases${scoreOn ? `, ${s.ultraRarePoints} pts` : ''})` : 'Off']);
    }

    if (mode === 'social') {
        rows.push(['Multi-Condition Min', `${s.multiConditionMin} squares`]);
        rows.push(['Lobby Veto', s.vetoEnabled ? 'Enabled' : 'Disabled']);
    }

    if (scoreOn) {
        const adjExtra = Math.round(s.normalPoints * 0.5);
        rows.push(['Normal Square Points', `${s.normalPoints} pts (+${adjExtra} extra per adjacent pair — clusters beat scattered squares)`]);
        rows.push(['BINGO Call Bonus', `+${s.bingoBonusPoints} pts`]);
    } else {
        rows.push(['Scoring', 'Hidden (Pure Race to Bingo)']);
    }

    const rowsHtml = rows.map(([k, v]) => `
        <div class="flex justify-between items-start gap-4 py-2 border-b border-gray-700/70 text-sm">
            <span class="text-gray-400 shrink-0">${k}</span>
            <span class="text-gray-100 font-semibold text-right">${v}</span>
        </div>
    `).join('');

    createModal('rules-modal', `
        <div class="modal-content bg-gray-800 w-full max-w-md text-left relative border border-gray-700">
            <button data-action="close" class="absolute top-3 right-3 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
            <h2 class="text-2xl font-bold text-blue-400 mb-1">⚙️ Game Rules</h2>
            <p class="text-xs text-gray-400 mb-4">Host settings are locked for the duration of this game.</p>
            <div class="divide-y divide-gray-700/40">${rowsHtml}</div>
            <div class="mt-5 text-right">
                <button data-action="close" class="bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold py-2 px-5 rounded-lg transition">Close</button>
            </div>
        </div>
    `);
}

export function configureBoardLayout(gameData) {
    if (!gameData) return;
    const settings = getGameSettings(gameData);
    const isClassic = gameData.mode === 'classic';
    const isSocial = gameData.mode === 'social';
    const isPhrase = !isClassic && !isSocial;
    const showClaims = settings.juryEnabled && (isSocial || isPhrase);
    const showSharedRares = isPhrase && settings.sharedRaresEnabled && Array.isArray(gameData.sharedRares) && gameData.sharedRares.length > 0;
    const showUltraRares = isPhrase && settings.ultraRaresEnabled && Array.isArray(gameData.rarePhrases) && gameData.rarePhrases.length > 0;
    const showRareOrCaller = isClassic || showSharedRares || showUltraRares;
    const scoreEnabled = isScoreEnabled(settings);
    const isManager = gameData.managers && gameData.managers.includes(state.playerId);

    // Claims column
    if (showClaims) {
        ui.boardColClaims?.classList.remove('hidden');
        ui.boardColClaims?.classList.add('flex');
        ui.activeClaimsSection?.classList.remove('hidden');
        ui.activeClaimsSection?.classList.add('flex');
    } else {
        ui.boardColClaims?.classList.add('hidden');
        ui.boardColClaims?.classList.remove('flex');
        ui.activeClaimsSection?.classList.add('hidden');
        ui.activeClaimsSection?.classList.remove('flex');
    }

    // Rare / Caller column
    if (isClassic) {
        ui.boardColRare?.classList.remove('hidden');
        ui.boardColRare?.classList.add('flex');
        ui.sharedRaresSection?.classList.add('hidden');
        ui.sharedRaresSection?.classList.remove('flex');
        ui.rarePhrasesSection?.classList.add('hidden');
        ui.rarePhrasesSection?.classList.remove('flex');
        ui.callerUiSection?.classList.remove('hidden');
        ui.callerUiSection?.classList.add('flex');
    } else if (showSharedRares || showUltraRares) {
        ui.boardColRare?.classList.remove('hidden');
        ui.boardColRare?.classList.add('flex');
        ui.sharedRaresSection?.classList.toggle('hidden', !showSharedRares);
        ui.sharedRaresSection?.classList.toggle('flex', showSharedRares);
        ui.rarePhrasesSection?.classList.toggle('hidden', !showUltraRares);
        ui.rarePhrasesSection?.classList.toggle('flex', showUltraRares);
        ui.callerUiSection?.classList.add('hidden');
        ui.callerUiSection?.classList.remove('flex');
    } else {
        ui.boardColRare?.classList.add('hidden');
        ui.boardColRare?.classList.remove('flex');
        ui.sharedRaresSection?.classList.add('hidden');
        ui.sharedRaresSection?.classList.remove('flex');
        ui.rarePhrasesSection?.classList.add('hidden');
        ui.rarePhrasesSection?.classList.remove('flex');
        ui.callerUiSection?.classList.add('hidden');
        ui.callerUiSection?.classList.remove('flex');
    }

    // Dynamic headings with point badges when score is on
    if (ui.sharedRaresHeading) {
        ui.sharedRaresHeading.textContent = scoreEnabled
            ? `Shared Rare (+${settings.sharedRarePoints})`
            : 'Shared Rare';
    }
    if (ui.ultraRaresHeading) {
        ui.ultraRaresHeading.textContent = scoreEnabled
            ? `Ultra Rare (+${settings.ultraRarePoints})`
            : 'Ultra Rare';
    }

    // Score display
    if (ui.scoreDisplayWrapper) {
        ui.scoreDisplayWrapper.classList.toggle('hidden', !scoreEnabled);
    }

    // Board wrapper width adapts so 6x6 and 7x7 remain legible on desktop
    if (ui.boardCardWrapper) {
        ui.boardCardWrapper.classList.remove('max-w-lg', 'max-w-xl', 'max-w-2xl');
        if (settings.gridSize >= 7) {
            ui.boardCardWrapper.classList.add('max-w-2xl');
        } else if (settings.gridSize === 6) {
            ui.boardCardWrapper.classList.add('max-w-xl');
        } else {
            ui.boardCardWrapper.classList.add('max-w-lg');
        }
    }

    // Compact read-only settings pills
    if (ui.boardSettingsPills) {
        renderSettingsSummary(ui.boardSettingsPills, gameData);
    }

    const lineLen = settings.gridSize;
    const winHint = settings.winCondition === 'highest_score'
        ? `Calling BINGO (${lineLen} in a row) ends the game — highest score wins!`
        : `Complete any ${lineLen} in a row (no free center) to call BINGO!`;

    // Mode-specific in-game hint banner
    if (ui.gameModeHint) {
        if (isClassic) {
            ui.gameModeHint.textContent = isManager
                ? `Classic Bingo (Host): Click Draw Next to call items. Green-outlined squares on your card can be marked. ${winHint}`
                : `Classic Bingo: Wait for the host to draw items. Green-outlined squares can be marked. ${winHint}`;
        } else if (isSocial) {
            ui.gameModeHint.textContent = settings.juryEnabled
                ? `Prediction Bingo: Click a square to submit proof. The Jury votes Approve/Deny in Active Claims (${formatTimerLabel(settings.votingTimerSec)}). ${winHint}`
                : `Prediction Bingo (Honor System): Click squares to claim/unclaim immediately. ${winHint}`;
        } else if (settings.juryEnabled) {
            const rareParts = [];
            if (showSharedRares) rareParts.push(`Shared Rare${scoreEnabled ? ` (+${settings.sharedRarePoints} pts)` : ''}`);
            if (showUltraRares) rareParts.push(`Ultra Rare${scoreEnabled ? ` (+${settings.ultraRarePoints} pts)` : ''}`);
            const rareNote = rareParts.length > 0 ? ` or ${rareParts.join(' / ')}` : '';
            ui.gameModeHint.textContent = `Phrase Bingo: Click a square${rareNote} to submit evidence. Other players vote in Active Claims (${formatTimerLabel(settings.votingTimerSec)}). ${winHint}`;
        } else {
            const rareParts = [];
            if (showSharedRares) rareParts.push(`Shared Rares${scoreEnabled ? ` (+${settings.sharedRarePoints} pts)` : ''}`);
            if (showUltraRares) rareParts.push(`Ultra Rares${scoreEnabled ? ` (+${settings.ultraRarePoints} pts)` : ''}`);
            const rareNote = rareParts.length > 0 ? ` and claim ${rareParts.join(' / ')}` : '';
            ui.gameModeHint.textContent = `Phrase Bingo (Honor System): Click squares immediately as they happen${rareNote}. ${winHint}`;
        }
    }

    // Mobile bottom bar tabs visibility
    if (ui.mobileTabBtnClaims) {
        ui.mobileTabBtnClaims.classList.toggle('hidden', !showClaims);
    }
    if (ui.mobileTabBtnRares) {
        ui.mobileTabBtnRares.classList.toggle('hidden', !showRareOrCaller);
        if (ui.mobileTabRaresIcon) ui.mobileTabRaresIcon.textContent = isClassic ? '🎰' : '✨';
        if (ui.mobileTabRaresLabel) ui.mobileTabRaresLabel.textContent = isClassic ? 'Caller' : 'Rares';
    }
    const curMobileTab = ui.boardGameView?.dataset.mobileTab || 'board';
    if ((curMobileTab === 'claims' && !showClaims) || (curMobileTab === 'rares' && !showRareOrCaller)) {
        setMobileBoardTab('board');
    }

    // Grid columns based on which panels are visible
    if (ui.boardGridContainer) {
        if (showClaims && showRareOrCaller) {
            ui.boardGridContainer.className = "flex-1 min-w-0 w-full grid grid-cols-1 lg:grid-cols-[205px_185px_1fr_235px] gap-5 h-full";
        } else if (showClaims) {
            ui.boardGridContainer.className = "flex-1 min-w-0 w-full grid grid-cols-1 lg:grid-cols-[215px_1fr_245px] gap-5 h-full";
        } else if (showRareOrCaller) {
            ui.boardGridContainer.className = "flex-1 min-w-0 w-full grid grid-cols-1 lg:grid-cols-[195px_1fr_245px] gap-5 h-full";
        } else {
            ui.boardGridContainer.className = "flex-1 min-w-0 w-full grid grid-cols-1 lg:grid-cols-[1fr_256px] gap-5 h-full";
        }
    }
}

export function openAuthModal(isRegister, noticeText = null) {
    const noticeHtml = noticeText
        ? `<div class="bg-blue-900/50 border border-blue-500 text-blue-200 text-sm rounded-md p-3 mb-4">${noticeText}</div>`
        : '';
    createModal('auth-modal', `
        <div class="modal-content bg-gray-800 text-left w-full max-w-sm relative">
            <h2 id="auth-modal-title" class="text-2xl font-bold text-gray-100 mb-4">Login</h2>
            ${noticeHtml}
            <div class="space-y-4">
                <input id="auth-display-name" type="text" class="w-full p-3 border border-gray-600 rounded-md bg-gray-700" placeholder="Display Name">
                <input id="auth-email" type="email" class="w-full p-3 border border-gray-600 rounded-md bg-gray-700" placeholder="Email">
                <input id="auth-password" type="password" class="w-full p-3 border border-gray-600 rounded-md bg-gray-700" placeholder="Password">
            </div>
            <p id="auth-error" class="text-red-500 text-sm mt-2 h-5"></p>
            <button data-action="submit-auth" class="mt-4 w-full bg-blue-600 text-white font-bold py-2 px-4 rounded-lg hover:bg-blue-700">Login</button>
            <p class="text-xs text-gray-400 mt-4 text-center">
                <span id="auth-toggle-text">Don't have an account?</span>
                <button data-action="toggle-auth-mode" class="text-blue-400 hover:underline">Register</button>
            </p>
            <p class="text-xs text-gray-400 mt-2 text-center" id="forgot-password-container">
                <button data-action="open-reset-password" class="text-blue-400 hover:underline">Forgot my Password</button>
            </p>
            <button data-action="close" class="absolute top-2 right-2 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
        </div>`);
    setupAuthModal(isRegister);
}


export function setupAuthModal(isRegister) {
    const authDisplayName = document.getElementById('auth-display-name');
    const authModalTitle = document.getElementById('auth-modal-title');
    const authSubmitBtn = document.querySelector('[data-action="submit-auth"]');
    const authToggleText = document.getElementById('auth-toggle-text');
    const authToggleBtn = document.querySelector('[data-action="toggle-auth-mode"]');
    const forgotPasswordContainer = document.getElementById('forgot-password-container');
    
    authDisplayName.style.display = isRegister ? 'block' : 'none';
    authModalTitle.textContent = isRegister ? 'Register' : 'Login';
    authSubmitBtn.textContent = isRegister ? 'Register' : 'Login';
    authToggleText.textContent = isRegister ? 'Already have an account?' : "Don't have an account?";
    authToggleBtn.textContent = isRegister ? 'Login' : 'Register';
    
    if (forgotPasswordContainer) {
        forgotPasswordContainer.style.display = isRegister ? 'none' : 'block';
    }
}


export function openResetPasswordModal() {
    if (ui.authModal) {
        ui.authModal.classList.add('hidden');
    }
    
    createModal('reset-password-modal', `
        <div class="modal-content bg-gray-800 text-left w-full max-w-sm relative">
            <h2 class="text-2xl font-bold text-gray-100 mb-4">Reset Password</h2>
            <p class="text-gray-400 text-sm mb-4">Enter your email address and we will send you a link to reset your password.</p>
            <div class="space-y-4">
                <input id="reset-password-email" type="email" class="w-full p-3 border border-gray-600 rounded-md bg-gray-700" placeholder="Email Address">
            </div>
            <p id="reset-password-message" class="text-sm mt-2 h-5"></p>
            <button data-action="submit-reset-password" class="mt-4 w-full bg-blue-600 text-white font-bold py-2 px-4 rounded-lg hover:bg-blue-700">Send Reset Link</button>
            <p class="text-xs text-gray-400 mt-4 text-center">
                <button data-action="back-to-login" class="text-blue-400 hover:underline">&larr; Back to Login</button>
            </p>
            <button data-action="close" class="absolute top-2 right-2 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
        </div>`);
}

export function showView(view) {
    const targetEl = view === 'loading' ? ui.loadingSpinner : document.getElementById(`${view}-game-view`);
    const enteringNewView = Boolean(targetEl && targetEl.classList.contains('hidden'));

    const viewIds = ['home-game-view', 'mode-game-view', 'create-game-view', 'link-game-view', 'join-game-view', 'board-game-view', 'draft-game-view', 'lobby-game-view', 'loading-spinner'];
    viewIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    });

    ui.backToHomeBtn.classList.toggle('hidden', view === 'home');
    
    switch(view) {
        case 'home':
            ui.pageTitle.textContent = "Bingo Game";
            if (enteringNewView) setMobileViewTab('home', 'play');
            break;
        case 'mode':
            ui.pageTitle.textContent = "Select Game Mode";
            break;
        case 'create':
             ui.pageTitle.textContent = "Create a Game";
             if (ui.mobileCreatePhrasesLabel) {
                 ui.mobileCreatePhrasesLabel.textContent = state.gameMode === 'social' ? 'Ready' : 'Phrases';
             }
             if (enteringNewView) setMobileViewTab('create', 'phrases');
             import('./game.js').then(g => g.initCreateSettingsUI());
             break;
        case 'join':
            ui.pageTitle.textContent = "Join a Game";
            if (enteringNewView) setMobileViewTab('join', 'active');
            if (state.currentUser) {
                if(ui.activeGamesContainer) ui.activeGamesContainer.classList.remove('hidden');
                if(ui.gameInvitesContainer) ui.gameInvitesContainer.classList.remove('hidden');
            }
            break;
        case 'board':
             ui.pageTitle.textContent = "Your Bingo Card";
            break;
        case 'draft':
            ui.pageTitle.textContent = "Draft Your Board";
            break;
        case 'lobby':
            ui.pageTitle.textContent = "Game Lobby";
            if (enteringNewView) setMobileViewTab('lobby', 'players');
            break;
    }

    if (view === 'loading') {
        ui.loadingSpinner.classList.remove('hidden');
    } else {
        const viewElement = document.getElementById(`${view}-game-view`);
        if (viewElement) {
            viewElement.classList.remove('hidden');
        }
        if (view === 'board' && state.gameId) {
            import('./chat.js').then(c => c.ensureGameChat(state.gameId));
            import('./notifications.js').then(n => n.consumePendingDeepLinkPanel());
        } else {
            import('./chat.js').then(c => c.destroyGameChat());
        }
    }
}

export function switchTab(activeTab) {
    if (activeTab === 'friends') {
        ui.friendsPanel.classList.remove('hidden');
        ui.leaderboardPanel.classList.add('hidden');
        
        ui.friendsTabBtn.classList.add('bg-gray-800', 'border-b-2', 'border-blue-500');
        ui.friendsTabBtn.classList.remove('text-gray-400');
        
        ui.leaderboardTabBtn.classList.add('text-gray-400');
        ui.leaderboardTabBtn.classList.remove('bg-gray-800', 'border-b-2', 'border-blue-500');
    } else { // Default to leaderboard
        ui.leaderboardPanel.classList.remove('hidden');
        ui.friendsPanel.classList.add('hidden');

        ui.leaderboardTabBtn.classList.add('bg-gray-800', 'border-b-2', 'border-blue-500');
        ui.leaderboardTabBtn.classList.remove('text-gray-400');

        ui.friendsTabBtn.classList.add('text-gray-400');
        ui.friendsTabBtn.classList.remove('bg-gray-800', 'border-b-2', 'border-blue-500');
    }
}

export function getWinningCells(markedCells, gridSize = null) {
    const winning = new Set();
    if (!Array.isArray(markedCells) || markedCells.length === 0) return winning;
    const size = gridSize || markedCells.length;
    if (markedCells.length !== size) return winning;
    const fullRow = 'T'.repeat(size);
    for (let r = 0; r < size; r++) {
        if (markedCells[r] === fullRow) {
            for (let c = 0; c < size; c++) winning.add(`${r},${c}`);
        }
    }
    for (let c = 0; c < size; c++) {
        if (markedCells.every(row => row && row[c] === 'T')) {
            for (let r = 0; r < size; r++) winning.add(`${r},${c}`);
        }
    }
    if (markedCells.every((row, i) => row && row[i] === 'T')) {
        for (let i = 0; i < size; i++) winning.add(`${i},${i}`);
    }
    if (markedCells.every((row, i) => row && row[(size - 1) - i] === 'T')) {
        for (let i = 0; i < size; i++) winning.add(`${i},${(size - 1) - i}`);
    }
    return winning;
}

function isPlayerOneAway(markedCells, gridSize = null) {
    if (!Array.isArray(markedCells) || markedCells.length === 0) return false;
    const size = gridSize || markedCells.length;
    if (markedCells.length !== size) return false;
    if (getWinningCells(markedCells, size).size > 0) return false;
    const target = size - 1;
    for (let r = 0; r < size; r++) {
        let count = 0;
        for (let c = 0; c < size; c++) if (markedCells[r]?.[c] === 'T') count++;
        if (count === target) return true;
    }
    for (let c = 0; c < size; c++) {
        let count = 0;
        for (let r = 0; r < size; r++) if (markedCells[r]?.[c] === 'T') count++;
        if (count === target) return true;
    }
    let d1 = 0, d2 = 0;
    for (let i = 0; i < size; i++) {
        if (markedCells[i]?.[i] === 'T') d1++;
        if (markedCells[i]?.[(size - 1) - i] === 'T') d2++;
    }
    return d1 === target || d2 === target;
}

export function initSoundToggle() {
    const muted = localStorage.getItem('bingo_sound_muted') === 'true';
    if (ui.toggleSoundBtn) {
        ui.toggleSoundBtn.textContent = muted ? '🔇' : '🔊';
        ui.toggleSoundBtn.title = muted ? 'Sound muted (click to unmute)' : 'Sound on (click to mute)';
    }
}

export function toggleSound() {
    const currentlyMuted = localStorage.getItem('bingo_sound_muted') === 'true';
    localStorage.setItem('bingo_sound_muted', (!currentlyMuted).toString());
    initSoundToggle();
}

export function celebrateWin() {
    // Lightweight confetti burst
    const container = document.createElement('div');
    container.className = 'confetti-container';
    const colors = ['#f59e0b', '#3b82f6', '#10b981', '#ec4899', '#a855f7', '#eab308'];
    for (let i = 0; i < 60; i++) {
        const piece = document.createElement('div');
        piece.className = 'confetti-piece';
        piece.style.left = `${Math.random() * 100}%`;
        piece.style.backgroundColor = colors[i % colors.length];
        piece.style.animationDelay = `${Math.random() * 0.6}s`;
        piece.style.animationDuration = `${2 + Math.random() * 1.5}s`;
        container.appendChild(piece);
    }
    document.body.appendChild(container);
    setTimeout(() => container.remove(), 4000);

    // Optional celebration chime via Web Audio API
    if (localStorage.getItem('bingo_sound_muted') === 'true') return;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((freq, idx) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.value = freq;
            const start = ctx.currentTime + idx * 0.11;
            gain.gain.setValueAtTime(0.15, start);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(start);
            osc.stop(start + 0.36);
        });
    } catch (_) {}
}

export function renderWinnerModal(gameDataOrName) {
    const isObj = gameDataOrName && typeof gameDataOrName === 'object';
    const gameData = isObj ? gameDataOrName : null;
    const winnerName = isObj ? gameData.winner : gameDataOrName;
    const settings = gameData ? getGameSettings(gameData) : null;
    const scoreEnabled = settings ? isScoreEnabled(settings) : true;
    const isHighestScore = settings?.winCondition === 'highest_score';
    const isTie = Boolean(gameData?.isTie);
    const standings = Array.isArray(gameData?.finalStandings) ? gameData.finalStandings : [];

    const heading = isHighestScore
        ? (isTie ? "IT'S A TIE!" : "HIGHEST SCORE WINS!")
        : "BINGO CALLED!";

    const safeWinnerName = escapeHtml(winnerName);
    const safeCalledBy = escapeHtml(gameData?.bingoCalledBy || '');

    const subtitleHtml = isHighestScore && gameData?.bingoCalledBy
        ? `<p class="text-sm text-gray-300 mt-1">${safeCalledBy} called BINGO to end the game.</p>`
        : '';

    const winnerLine = isTie
        ? `<p class="mt-2 text-2xl">Shared victory: <strong class="text-blue-400">${safeWinnerName}</strong>!</p>`
        : `<p class="mt-2 text-2xl">The winner is <strong class="text-blue-400">${safeWinnerName}</strong>!</p>`;

    let standingsHtml = '';
    if (scoreEnabled && standings.length > 0) {
        const winnerIds = Array.isArray(gameData?.winnerIds) ? gameData.winnerIds : [];
        const rows = standings.map((entry, i) => {
            const isWin = winnerIds.includes(entry.id);
            return `
                <div class="flex justify-between items-center px-3 py-1.5 rounded ${isWin ? 'bg-amber-500/20 border border-amber-400/50 text-amber-200 font-bold' : 'bg-gray-700/60 text-gray-200'} text-sm">
                    <span class="truncate">${i + 1}. ${escapeHtml(entry.playerName)}${isWin ? ' 🏆' : ''}</span>
                    <span class="font-mono ml-3 shrink-0">${entry.score} pts</span>
                </div>
            `;
        }).join('');
        standingsHtml = `
            <div class="mt-4 text-left">
                <p class="text-xs uppercase tracking-wider text-gray-400 font-semibold mb-1.5">Final Scores</p>
                <div class="space-y-1 max-h-48 overflow-y-auto">${rows}</div>
            </div>
        `;
    }

    createModal('winner-modal', `
        <div class="modal-content bg-gray-800 text-center max-w-md w-full border border-amber-500/40 max-h-[90vh] overflow-y-auto">
            <h2 class="text-3xl sm:text-4xl font-bold text-amber-500 mb-2">${heading}</h2>
            ${subtitleHtml}
            ${winnerLine}
            ${standingsHtml}
            <p class="text-sm text-gray-400 mt-3">Click Play Again to start a rematch with the same settings.</p>
            <div class="mt-6 flex flex-col sm:flex-row justify-center gap-3">
                <button data-action="play-again" class="bg-green-600 text-white font-bold py-2.5 px-5 rounded-lg hover:bg-green-700 transition">Play Again (Rematch)</button>
                <button data-action="winner-go-home" class="bg-gray-600 text-white font-bold py-2.5 px-5 rounded-lg hover:bg-gray-500 transition">Back to Home</button>
            </div>
        </div>`);
}


export function renderBingoCard(card, markedCells, onCellClick, gameData = null) {
    ui.bingoCardContainer.innerHTML = "";
    const gridSize = Array.isArray(card) && card.length > 0 ? card.length : getGameSettings(gameData).gridSize;
    ui.bingoCardContainer.style.setProperty('--grid-size', String(gridSize));
    ui.bingoCardContainer.classList.remove('grid-size-3', 'grid-size-4', 'grid-size-5', 'grid-size-6', 'grid-size-7');
    ui.bingoCardContainer.classList.add(`grid-size-${gridSize}`);

    const winningCells = gameData && gameData.winner ? getWinningCells(markedCells, gridSize) : new Set();

    card.forEach((row, r) => {
        row.forEach((phrase, c) => {
            const cell = document.createElement("div");
            cell.className = "bingo-cell bg-gray-700 text-gray-200";
            cell.dir = "auto";
            
            const isMarked = markedCells[r] && markedCells[r][c] === 'T';
            const isWinningCell = winningCells.has(`${r},${c}`);
            let isDisabled = false;
            let isDrawnClassic = false;

            if (gameData && gameData.mode === 'classic' && !isMarked) {
                if (!gameData.drawnItems || !gameData.drawnItems.includes(phrase)) {
                    isDisabled = true;
                    cell.classList.add('opacity-50', 'cursor-not-allowed');
                } else {
                    isDrawnClassic = true;
                    cell.classList.add('border-2', 'border-emerald-400', 'hover:bg-gray-600');
                }
            }

            if (isMarked) {
                if (isWinningCell) {
                    cell.classList.add('marked', 'bg-amber-500', 'text-gray-900', 'font-bold', 'ring-4', 'ring-amber-300', 'winning-cell');
                } else {
                    cell.classList.add('marked', 'bg-blue-500', 'text-white');
                }
            } else if (!isDisabled && !isDrawnClassic) {
                cell.classList.add('hover:bg-gray-600');
            }

            cell.textContent = phrase;
            cell.title = phrase;
            cell.dataset.row = r;
            cell.dataset.col = c;
            
            cell.addEventListener("click", () => {
                if (isDisabled) return;
                onCellClick(r, c);
            });
            ui.bingoCardContainer.appendChild(cell);
        });
    });
}


export function renderPlayerProgress(players, currentPlayerId, gameData = null) {
    if(!ui.livePlayersContainer) return;
    ui.livePlayersContainer.innerHTML = '';
    
    const settings = getGameSettings(gameData);
    const scoreEnabled = isScoreEnabled(settings);
    const gridSize = settings.gridSize;
    const isManager = gameData && gameData.managers && gameData.managers.includes(currentPlayerId);
    if (ui.manageBansBtn) {
        if (isManager) {
            ui.manageBansBtn.classList.remove('hidden');
        } else {
            ui.manageBansBtn.classList.add('hidden');
        }
    }

    if (players.length === 0) {
        ui.livePlayersContainer.innerHTML = '<p class="text-gray-500 text-center py-4">Waiting for players...</p>';
        return;
    }

    const countMarked = (mc) => Array.isArray(mc) ? mc.join('').split('').filter(ch => ch === 'T').length : 0;
    if (scoreEnabled) {
        players.sort((a, b) => (b.score || 0) - (a.score || 0));
    } else {
        players.sort((a, b) => countMarked(b.markedCells) - countMarked(a.markedCells));
    }
    

    const fragment = document.createDocumentFragment();
    players.forEach(player => {
        if (player.id === currentPlayerId && ui.playerScoreDisplay) {
            ui.playerScoreDisplay.textContent = player.score || 0;
        }
        const playerCard = document.createElement('div');
        playerCard.className = 'bg-gray-700 p-3 rounded-md';
        const header = document.createElement('div');
        header.className = 'flex justify-between items-center text-sm mb-2 relative';
        
        const nameContainer = document.createElement('div');
        nameContainer.className = 'flex items-center space-x-1.5 truncate';
        const nameEl = document.createElement('p');
        nameEl.className = 'font-bold truncate';
        nameEl.textContent = player.playerName;
        nameContainer.appendChild(nameEl);

        const isThisManager = gameData && gameData.managers && gameData.managers.includes(player.id);
        if (isThisManager) {
            const badge = document.createElement('span');
            badge.className = 'bg-blue-600 text-white text-[10px] px-1 rounded flex-shrink-0';
            badge.textContent = 'MGR';
            nameContainer.appendChild(badge);
        }

        const isThisMuted = Boolean(gameData?.mutedPlayers && gameData.mutedPlayers[player.id]);
        if (isThisMuted && (isManager || player.id === currentPlayerId)) {
            const muteBadge = document.createElement('span');
            muteBadge.className = 'text-[10px] text-red-400 flex-shrink-0';
            muteBadge.title = 'Muted in chat (messages hidden from non-admins)';
            muteBadge.textContent = '🔇';
            nameContainer.appendChild(muteBadge);
        }

        const lastSeenMs = player.lastSeen && player.lastSeen.toMillis ? player.lastSeen.toMillis() : null;
        if (player.id !== currentPlayerId && lastSeenMs && (Date.now() - lastSeenMs) > 60000) {
            const offlineDot = document.createElement('span');
            offlineDot.className = 'text-[10px] text-gray-400 flex-shrink-0';
            offlineDot.title = 'Inactive / offline (excluded from blocking votes)';
            offlineDot.textContent = '(offline)';
            nameContainer.appendChild(offlineDot);
        }

        if (!gameData?.winner && isPlayerOneAway(player.markedCells, gridSize)) {
            const oneAwayBadge = document.createElement('span');
            oneAwayBadge.className = 'bg-amber-500 text-gray-900 font-bold text-[10px] px-1.5 py-0.5 rounded animate-pulse flex-shrink-0';
            oneAwayBadge.textContent = '1 AWAY!';
            nameContainer.appendChild(oneAwayBadge);
        }

        header.appendChild(nameContainer);

        const rightContainer = document.createElement('div');
        rightContainer.className = 'flex items-center space-x-2 shrink-0';

        if (scoreEnabled) {
            const scoreEl = document.createElement('p');
            scoreEl.className = 'text-blue-400 font-mono';
            scoreEl.textContent = player.score || 0;
            rightContainer.appendChild(scoreEl);
        }

        const menuWrapper = document.createElement('div');
        menuWrapper.className = 'relative flex items-center';

        const menuBtn = document.createElement('button');
        menuBtn.className = 'text-gray-400 hover:text-white transition px-1';
        menuBtn.innerHTML = '&#8942;'; // vertical ellipsis (3 dots)

        const menuDropdown = document.createElement('div');
        menuDropdown.className = 'hidden player-dropdown absolute right-0 top-6 w-40 bg-gray-800 border border-gray-700 rounded-md shadow-lg z-50 flex flex-col overflow-hidden';
        
        const addMenuItem = (text, onClick, isDanger = false) => {
            const btn = document.createElement('button');
            btn.className = `text-left px-4 py-2 text-xs font-semibold hover:bg-gray-700 transition ${isDanger ? 'text-red-500 hover:text-red-400' : 'text-gray-200 hover:text-white'}`;
            btn.textContent = text;
            btn.onclick = (e) => {
                e.stopPropagation();
                menuDropdown.classList.add('hidden');
                onClick();
            };
            menuDropdown.appendChild(btn);
        };

        if (player.id !== currentPlayerId) {
            addMenuItem('Send Friend Request', () => {
                import('./friends.js').then(module => module.sendFriendRequest(player.id));
            });
        }
        
        addMenuItem('View Profile', () => {
            import('./profile.js').then(module => module.openProfileModal(player.id));
        });
        
        if (isManager) {
            if (isThisManager && player.id !== gameData.creatorId && player.id !== currentPlayerId) {
                addMenuItem('Demote', () => {
                    import('./game.js').then(module => module.demoteManager(player.id));
                });
            } else if (!isThisManager && player.id !== currentPlayerId) {
                addMenuItem('Promote', () => {
                    import('./game.js').then(module => module.promoteManager(player.id));
                });
            }
            
            if (player.id !== currentPlayerId && player.id !== gameData.creatorId) {
                const canMuteThisPlayer = (currentPlayerId === gameData.creatorId) || !isThisManager;
                if (canMuteThisPlayer) {
                    const isMutedNow = Boolean(gameData?.mutedPlayers && gameData.mutedPlayers[player.id]);
                    addMenuItem(isMutedNow ? 'Unmute in Chat' : 'Mute in Chat', () => {
                        import('./chat.js').then(module => module.setPlayerChatMuted(player.id, !isMutedNow, player.playerName));
                    }, !isMutedNow);
                }

                addMenuItem('Kick', () => {
                    import('./game.js').then(module => module.kickPlayer(player.id));
                }, true);
                
                addMenuItem('Ban', () => {
                    import('./ui.js').then(module => module.openBanModal(player.id, player.playerName));
                }, true);
            }
        }

        menuBtn.onclick = (e) => {
            e.stopPropagation();
            const isHidden = menuDropdown.classList.contains('hidden');
            document.querySelectorAll('.player-dropdown').forEach(el => el.classList.add('hidden'));
            if (isHidden) {
                menuDropdown.classList.remove('hidden');
                const closeDropdown = (e2) => {
                    if (!menuWrapper.contains(e2.target)) {
                        menuDropdown.classList.add('hidden');
                        document.removeEventListener('click', closeDropdown);
                    }
                };
                setTimeout(() => document.addEventListener('click', closeDropdown), 0);
            }
        };

        menuWrapper.appendChild(menuBtn);
        menuWrapper.appendChild(menuDropdown);
        rightContainer.appendChild(menuWrapper);
        
        header.appendChild(rightContainer);
        playerCard.appendChild(header);
        const gridsContainer = document.createElement('div');
        gridsContainer.className = 'flex flex-row items-start gap-2';

        if (settings.sharedRaresEnabled && gameData && Array.isArray(gameData.sharedRares) && gameData.sharedRares.length > 0) {
            const sharedCol = document.createElement('div');
            sharedCol.className = 'flex flex-col gap-[2px] w-4 shrink-0';

            gameData.sharedRares.forEach((phrase, idx) => {
                const sharedCell = document.createElement('div');
                sharedCell.className = 'w-full aspect-square rounded-[2px]';
                sharedCell.title = `Shared Rare: ${phrase.text}`;

                const isClaimedByPlayer = Boolean(phrase.claimedBy && typeof phrase.claimedBy === 'object' && phrase.claimedBy[player.id]);
                const hasPendingClaim = settings.juryEnabled && state.activeClaims && state.activeClaims.some(c =>
                    c.playerId === player.id && c.squareIndex === idx && c.isRare && c.rareTier === 'shared'
                );

                let bgColor = 'bg-teal-700/80';
                if (hasPendingClaim) bgColor = 'bg-orange-500';
                else if (isClaimedByPlayer) bgColor = 'bg-emerald-400';

                sharedCell.classList.add(bgColor);
                sharedCol.appendChild(sharedCell);
            });
            gridsContainer.appendChild(sharedCol);
        }

        if (settings.ultraRaresEnabled && gameData && gameData.rarePhrases && gameData.rarePhrases.length > 0) {
            const rareCol = document.createElement('div');
            rareCol.className = 'flex flex-col gap-[2px] w-4 shrink-0';
            
            gameData.rarePhrases.forEach((phrase, idx) => {
                const rareCell = document.createElement('div');
                rareCell.className = 'w-full aspect-square rounded-[2px]';
                rareCell.title = `Ultra Rare: ${phrase.text}`;
                
                let bgColor = 'bg-purple-600';
                const isClaimedByPlayer = (phrase.state === 'claimed' || !settings.juryEnabled) && phrase.claimedBy === player.id;
                
                const hasPendingInitial = settings.juryEnabled && state.activeClaims && state.activeClaims.some(c => 
                    c.playerId === player.id && c.squareIndex === idx && c.isRare && (c.rareTier || 'ultra') === 'ultra' && phrase.state !== 'claimed'
                );
                
                const hasPendingSteal = settings.juryEnabled && state.activeClaims && state.activeClaims.some(c => 
                    c.squareIndex === idx && c.isRare && (c.rareTier || 'ultra') === 'ultra' && phrase.state === 'claimed' && 
                    (c.playerId === player.id || phrase.claimedBy === player.id)
                );
                
                if (hasPendingSteal) {
                    bgColor = 'bg-blue-600';
                } else if (hasPendingInitial) {
                    bgColor = 'bg-orange-500';
                } else if (isClaimedByPlayer) {
                    bgColor = 'bg-green-500';
                }
                
                rareCell.classList.add(bgColor);
                rareCol.appendChild(rareCell);
            });
            gridsContainer.appendChild(rareCol);
        }

        const miniGrid = document.createElement('div');
        miniGrid.className = 'mini-card-grid flex-grow';
        miniGrid.style.setProperty('--grid-size', String(gridSize));
        const markedCells = player.markedCells;
        const customBoard = player.customBoard;
        for (let r = 0; r < gridSize; r++) {
            for (let c = 0; c < gridSize; c++) {
                const miniCell = document.createElement('div');
                const idx = r * gridSize + c;
                let bgColor = 'bg-gray-600';
                
                if (settings.juryEnabled && customBoard && customBoard[idx]) {
                    const cState = customBoard[idx].state || 'draft';
                    if (cState === 'claimed') bgColor = 'bg-green-500';
                    else if (cState === 'pending_claim') bgColor = 'bg-yellow-500';
                    else if (cState === 'locked_failed') bgColor = 'bg-black';
                    else if (cState === 'denied') bgColor = 'bg-red-900';
                } else {
                    const isMarked = markedCells && markedCells[r] && markedCells[r][c] === 'T';
                    if (isMarked) bgColor = 'bg-blue-500';
                }
                
                miniCell.className = `mini-cell ${bgColor}`;
                miniGrid.appendChild(miniCell);
            }
        }
        gridsContainer.appendChild(miniGrid);
        playerCard.appendChild(gridsContainer);
        fragment.appendChild(playerCard);
    });
    ui.livePlayersContainer.appendChild(fragment);
}

export function renderRarePhrases(phrases, currentPlayerId, onClaim, onUnclaim, votingEnabled = false) {
    if(!ui.rarePhrasesContainer) return;
    ui.rarePhrasesContainer.innerHTML = '';
    const fragment = document.createDocumentFragment();
    phrases.forEach((phrase, index) => {
        const cell = document.createElement('div');
        cell.className = 'rare-phrase-cell';
        cell.dir = 'auto';
        
        const phraseState = phrase.state || 'draft';
        const strikes = (phrase.playerStates && phrase.playerStates[currentPlayerId]) || 0;
        const isLockedOut = votingEnabled && strikes >= 3;

        const safePhraseText = escapeHtml(phrase.text);
        const safeClaimedByName = escapeHtml(phrase.claimedByName || '');

        if (votingEnabled) {
            if (isLockedOut) {
                cell.classList.add('bg-red-900', 'cursor-not-allowed', 'opacity-75');
                cell.innerHTML = `
                    <p class="text-gray-300 line-through">${safePhraseText}</p>
                    <p class="text-xs text-red-400 mt-1">Locked (3 Failed Attempts)</p>
                `;
            } else if (phraseState === 'pending_claim') {
                cell.classList.add('bg-yellow-600', 'hover:bg-yellow-700', 'cursor-pointer');
                cell.innerHTML = `
                    <p class="text-white">${safePhraseText}</p>
                    <p class="text-xs text-yellow-200 mt-1 animate-pulse">Pending Review...</p>
                `;
                cell.addEventListener('click', () => {
                    import('./jury.js').then(j => j.showClaimStats(index, phrase, true));
                });
            } else if (phraseState === 'claimed') {
                const myPendingSteal = state.activeClaims && state.activeClaims.some(c => 
                    c.playerId === currentPlayerId && 
                    c.squareIndex === index && 
                    c.isRare && (c.rareTier || 'ultra') === 'ultra'
                );
                
                const isContested = state.activeClaims && state.activeClaims.some(c =>
                    c.squareIndex === index && c.isRare && (c.rareTier || 'ultra') === 'ultra' && phrase.claimedBy === currentPlayerId
                );

                if (isContested) {
                    cell.classList.add('bg-blue-800', 'hover:bg-blue-700', 'cursor-pointer');
                    cell.innerHTML = `
                        <p class="text-white">${safePhraseText}</p>
                        <p class="text-xs text-blue-200 mt-1 animate-pulse">Defending against steal!</p>
                    `;
                    cell.addEventListener('click', () => {
                        import('./jury.js').then(j => j.showClaimStats(index, phrase, true));
                    });
                } else if (phrase.claimedBy === currentPlayerId) {
                    cell.classList.add('bg-green-600', 'hover:bg-green-700', 'cursor-pointer');
                    cell.innerHTML = `
                        <p class="text-white">${safePhraseText}</p>
                        <p class="text-xs text-green-200 mt-1">(Claimed by you)</p>
                    `;
                    cell.addEventListener('click', () => {
                        import('./jury.js').then(j => j.showClaimStats(index, phrase, true));
                    });
                } else if (myPendingSteal) {
                    cell.classList.add('bg-yellow-600', 'hover:bg-yellow-700', 'cursor-pointer');
                    cell.innerHTML = `
                        <p class="text-white">${safePhraseText}</p>
                        <p class="text-xs text-yellow-200 mt-1 animate-pulse">Steal Pending Review...</p>
                    `;
                    cell.addEventListener('click', () => {
                        import('./jury.js').then(j => j.showClaimStats(index, phrase, true, true));
                    });
                } else if ((state.currentPlayers || []).length < 3) {
                    // Fewer than 3 players -> no neutral juror exists to adjudicate a steal
                    cell.classList.add('bg-gray-700', 'border', 'border-gray-600', 'cursor-not-allowed', 'opacity-80');
                    cell.innerHTML = `
                        <p class="text-gray-300">${safePhraseText}</p>
                        <p class="text-xs text-gray-400 mt-1">Claimed by ${safeClaimedByName} (3+ players needed to steal)</p>
                    `;
                } else {
                    // Someone else claimed it, and >=3 players exist so a neutral juror can vote on a steal!
                    cell.classList.add('bg-blue-800', 'hover:bg-blue-700', 'cursor-pointer');
                    cell.innerHTML = `
                        <p class="text-white">${safePhraseText}</p>
                        <p class="text-xs text-blue-300 mt-1">Claimed by ${safeClaimedByName} - Click to Steal!</p>
                        ${strikes > 0 ? `<p class="text-xs text-red-400">Strikes: ${strikes}/3</p>` : ''}
                    `;
                    cell.addEventListener('click', () => onClaim(index));
                }
            } else {
                // Draft state
                cell.classList.add('bg-purple-600', 'hover:bg-purple-700', 'cursor-pointer');
                cell.innerHTML = `
                    <p class="text-white">${safePhraseText}</p>
                    ${strikes > 0 ? `<p class="text-xs text-red-400 mt-1">Strikes: ${strikes}/3</p>` : ''}
                `;
                cell.addEventListener('click', () => onClaim(index));
            }
        } else {
            // Non-Voting (Honor System) Mode: instant claim, unclaim, and instant steal
            cell.dir = 'auto';
            if (phrase.claimedBy) {
                if (phrase.claimedBy === currentPlayerId) {
                    cell.classList.add('bg-green-600', 'hover:bg-green-700', 'cursor-pointer');
                    const textEl = document.createElement('p');
                    textEl.textContent = phrase.text;
                    const claimerEl = document.createElement('p');
                    claimerEl.className = 'text-xs text-green-200 mt-1';
                    claimerEl.textContent = `(Claimed by you — click to unclaim)`;
                    cell.appendChild(textEl);
                    cell.appendChild(claimerEl);
                    cell.addEventListener('click', () => {
                        cell.innerHTML = `<div class="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-white mx-auto"></div>`;
                        onUnclaim(index);
                    }, { once: true });
                } else {
                    cell.classList.add('bg-blue-800', 'hover:bg-blue-700', 'cursor-pointer');
                    const textEl = document.createElement('p');
                    textEl.className = 'text-white';
                    textEl.textContent = phrase.text;
                    const claimerEl = document.createElement('p');
                    claimerEl.className = 'text-xs text-blue-200 mt-1';
                    claimerEl.textContent = `Claimed by ${phrase.claimedByName} — Click to Steal!`;
                    cell.appendChild(textEl);
                    cell.appendChild(claimerEl);
                    cell.addEventListener('click', () => {
                        cell.innerHTML = `<div class="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-white mx-auto"></div>`;
                        onClaim(index);
                    }, { once: true });
                }
            } else {
                cell.classList.add('bg-purple-600', 'hover:bg-purple-700', 'cursor-pointer');
                cell.textContent = phrase.text;
                cell.addEventListener('click', () => {
                    cell.innerHTML = `<div class="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-white mx-auto"></div>`;
                    onClaim(index);
                }, { once: true });
            }
        }
        fragment.appendChild(cell);
    });
    ui.rarePhrasesContainer.appendChild(fragment);
}

export function renderSharedRares(phrases, currentPlayerId, onClaim, onUnclaim, votingEnabled = false) {
    if (!ui.sharedRaresContainer) return;
    ui.sharedRaresContainer.innerHTML = '';
    if (!Array.isArray(phrases) || phrases.length === 0) return;

    const fragment = document.createDocumentFragment();
    phrases.forEach((phrase, index) => {
        const cell = document.createElement('div');
        cell.className = 'rare-phrase-cell border transition';
        cell.dir = 'auto';

        const claimedMap = (phrase.claimedBy && typeof phrase.claimedBy === 'object') ? phrase.claimedBy : {};
        const claimerNames = Object.values(claimedMap).filter(Boolean);
        const claimedByMe = Boolean(claimedMap[currentPlayerId]);
        const strikes = (phrase.playerStates && phrase.playerStates[currentPlayerId]) || 0;
        const isLockedOut = votingEnabled && strikes >= 3 && !claimedByMe;

        const myPendingClaim = votingEnabled && state.activeClaims && state.activeClaims.some(c =>
            c.playerId === currentPlayerId && c.squareIndex === index && c.isRare && c.rareTier === 'shared'
        );

        const textEl = document.createElement('p');
        textEl.className = isLockedOut ? 'text-gray-300 line-through text-sm' : 'text-white text-sm font-semibold';
        textEl.textContent = phrase.text;
        cell.appendChild(textEl);

        const statusEl = document.createElement('p');
        statusEl.className = 'text-xs mt-1';

        if (votingEnabled) {
            if (isLockedOut) {
                cell.classList.add('bg-red-900', 'border-red-700', 'cursor-not-allowed', 'opacity-75');
                statusEl.className = 'text-xs text-red-300 mt-1';
                statusEl.textContent = 'Locked (3 Failed Attempts)';
            } else if (claimedByMe) {
                cell.classList.add('bg-emerald-700', 'border-teal-300', 'hover:bg-emerald-600', 'cursor-pointer');
                statusEl.className = 'text-xs text-emerald-100 mt-1';
                statusEl.textContent = '✓ Claimed by you';
                cell.addEventListener('click', () => {
                    import('./jury.js').then(j => j.showClaimStats(index, { ...phrase, state: 'claimed' }, true, false, 'shared'));
                });
            } else if (myPendingClaim) {
                cell.classList.add('bg-yellow-600', 'border-yellow-400', 'hover:bg-yellow-700', 'cursor-pointer');
                statusEl.className = 'text-xs text-yellow-100 mt-1 animate-pulse';
                statusEl.textContent = 'Pending Review...';
                cell.addEventListener('click', () => {
                    import('./jury.js').then(j => j.showClaimStats(index, phrase, true, true, 'shared'));
                });
            } else {
                cell.classList.add('bg-teal-700', 'border-teal-500/60', 'hover:bg-teal-600', 'cursor-pointer');
                statusEl.className = 'text-xs text-teal-200 mt-1';
                statusEl.textContent = strikes > 0 ? `Click to claim · Strikes: ${strikes}/3` : 'Click to claim (Shared)';
                cell.addEventListener('click', () => onClaim && onClaim(index));
            }
        } else {
            // Honor System (Jury Off): instant claim/unclaim, multiple players can each claim independently
            if (claimedByMe) {
                cell.classList.add('bg-emerald-700', 'border-teal-300', 'hover:bg-emerald-600', 'cursor-pointer');
                statusEl.className = 'text-xs text-emerald-100 mt-1';
                statusEl.textContent = '✓ Claimed by you — click to unclaim';
                cell.addEventListener('click', () => {
                    cell.innerHTML = `<div class="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-white mx-auto"></div>`;
                    onUnclaim && onUnclaim(index);
                }, { once: true });
            } else {
                cell.classList.add('bg-teal-700', 'border-teal-500/60', 'hover:bg-teal-600', 'cursor-pointer');
                statusEl.className = 'text-xs text-teal-200 mt-1';
                statusEl.textContent = 'Click to claim (Shared)';
                cell.addEventListener('click', () => {
                    cell.innerHTML = `<div class="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-white mx-auto"></div>`;
                    onClaim && onClaim(index);
                }, { once: true });
            }
        }

        cell.appendChild(statusEl);

        // Show which players have claimed this Shared Rare
        if (claimerNames.length > 0) {
            const chipsWrap = document.createElement('div');
            chipsWrap.className = 'flex flex-wrap items-center justify-center gap-1 mt-2 pt-1.5 border-t border-white/15';
            claimerNames.forEach(name => {
                const chip = document.createElement('span');
                chip.className = 'text-[10px] bg-black/30 text-teal-100 px-1.5 py-0.5 rounded-full truncate max-w-[110px]';
                chip.textContent = `✓ ${name}`;
                chipsWrap.appendChild(chip);
            });
            cell.appendChild(chipsWrap);
        }

        fragment.appendChild(cell);
    });
    ui.sharedRaresContainer.appendChild(fragment);
}


export async function renderActiveGamesList(gameIds) {
    if (!ui.activeGamesList) return;
    ui.activeGamesList.innerHTML = '';
    if (!gameIds || gameIds.length === 0) {
        ui.activeGamesList.innerHTML = '<p class="text-gray-500 text-center py-4">No active games found.</p>';
        return;
    }
    const gamePromises = gameIds.map(id => getDoc(doc(db, "activeGames", id)));
    const gameDocs = await Promise.all(gamePromises);
    
    ui.activeGamesList.innerHTML = '';

    const fragment = document.createDocumentFragment();

    gameDocs.forEach(gameDoc => {
        if (gameDoc.exists()) {
            const gameData = gameDoc.data();
            const currentGameId = gameDoc.id;
            const entry = document.createElement('div');
            entry.className = 'bg-gray-700 p-3 rounded-md mb-2 flex justify-between items-center';
            const dateEl = document.createElement('span');
            dateEl.className = 'text-sm text-gray-400';
            dateEl.textContent = `Game from ${gameData.createdAt?.toDate().toLocaleDateString() || 'Recent'}`;
            const rejoinBtn = document.createElement('button');
            rejoinBtn.className = 'bg-green-600 text-white text-xs font-bold py-1 px-3 rounded hover:bg-green-700';
            rejoinBtn.textContent = 'Rejoin';
            
            rejoinBtn.onclick = () => {
                window.location.href = `${window.location.origin}${window.location.pathname}?game=${currentGameId}`;
            };
            
            const abandonBtn = document.createElement('button');
            abandonBtn.className = 'bg-red-600 text-white text-xs font-bold py-1 px-3 rounded hover:bg-red-700 ml-2';
            abandonBtn.textContent = 'Abandon';
            abandonBtn.onclick = async () => {
                const isConfirmed = await showConfirm(
                    'Abandon Game', 
                    'Are you sure you want to abandon this game? Any progress you made in this game will be permanently deleted.',
                    'Yes, Abandon'
                );
                if (isConfirmed) {
                    abandonBtn.disabled = true;
                    abandonBtn.textContent = '...';
                    try {
                        const playerDocRef = doc(db, `activeGames/${currentGameId}/players`, state.currentUser.uid);
                        await deleteDoc(playerDocRef);

                        // Check if the game is completely abandoned
                        const playersCollectionRef = collection(db, `activeGames/${currentGameId}/players`);
                        const playersSnapshot = await getDocs(playersCollectionRef);
                        
                        if (playersSnapshot.empty) {
                            const gameDocRef = doc(db, "activeGames", currentGameId);
                            await deleteDoc(gameDocRef);
                            
                            if (typeof storage !== 'undefined' && storage) {
                                try {
                                    const claimsFolderRef = ref(storage, `activeGames/${currentGameId}/claims`);
                                    const fileList = await listAll(claimsFolderRef);
                                    const deletePromises = fileList.items.map(fileRef => deleteObject(fileRef));
                                    for (const prefixRef of fileList.prefixes) {
                                        const subList = await listAll(prefixRef);
                                        subList.items.forEach(fileRef => deletePromises.push(deleteObject(fileRef)));
                                    }
                                    await Promise.all(deletePromises);
                                } catch (e) {
                                    console.warn("Storage cleanup failed or no files to delete:", e);
                                }
                            }
                        }

                        const userDocRef = doc(db, "users", state.currentUser.uid);
                        await updateDoc(userDocRef, {
                            activeGames: arrayRemove(currentGameId)
                        });

                        entry.remove();
                        if (ui.activeGamesList.children.length === 0) {
                             ui.activeGamesList.innerHTML = '<p class="text-gray-500 text-center py-4">No active games found.</p>';
                        }
                    } catch (err) {
                        console.error('Failed to abandon game', err);
                        showMessage('Error', 'Could not abandon game. Please try again.');
                        abandonBtn.disabled = false;
                        abandonBtn.textContent = 'Abandon';
                    }
                }
            };

            const actionsDiv = document.createElement('div');
            actionsDiv.appendChild(rejoinBtn);
            actionsDiv.appendChild(abandonBtn);

            entry.appendChild(dateEl);
            entry.appendChild(actionsDiv);
            fragment.appendChild(entry);
        }
    });
    ui.activeGamesList.appendChild(fragment);
}

export function updateFriendRequestCount(count) {
    if(!ui.friendRequestsCount) return;
    ui.friendRequestsCount.textContent = count;
    ui.friendRequestsCount.classList.toggle('hidden', count === 0);
    updateMobileHeaderNotifDot();
}

export function renderFriendRequestsModal(requests) {
    let requestsHtml = requests.map(req => `
        <div class="flex items-center justify-between bg-gray-700 p-2 rounded mb-2">
            <span>${escapeHtml(req.displayName)}</span>
            <div>
                <button data-action="accept-friend" data-id="${escapeHtml(req.id)}" class="bg-green-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-green-700">Accept</button>
                <button data-action="decline-friend" data-id="${escapeHtml(req.id)}" class="bg-red-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-red-700 ml-2">Decline</button>
            </div>
        </div>
    `).join('');

    if (requests.length === 0) {
        requestsHtml = '<p class="text-gray-500 text-center">No new friend requests.</p>';
    }

    createModal('friend-requests-modal', `
        <div class="modal-content bg-gray-800 w-full max-w-md text-left relative">
            <h2 class="text-2xl font-bold text-gray-100 mb-4">Friend Requests</h2>
            <div class="space-y-2">${requestsHtml}</div>
            <button data-action="close" class="absolute top-2 right-2 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
        </div>`);
}

export function renderFriendsList(friends) {
    if(!ui.friendsList) return;
    ui.friendsList.innerHTML = '';
    if (friends.length === 0) {
        ui.friendsList.innerHTML = '<p class="text-gray-500 text-center py-4">Your friends will appear here.</p>';
        return;
    }
    
    const fragment = document.createDocumentFragment();
    friends.forEach(friend => {
        const friendDiv = document.createElement('div');
        friendDiv.className = 'flex items-center justify-between bg-gray-700 p-2 rounded mb-2';
        friendDiv.textContent = friend.displayName;
        const inviteBtn = document.createElement('button');
        inviteBtn.className = 'bg-blue-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-blue-700';
        inviteBtn.textContent = 'Invite';
        inviteBtn.dataset.action = 'invite-friend';
        inviteBtn.dataset.id = friend.id;
        inviteBtn.dataset.name = friend.displayName;
        friendDiv.appendChild(inviteBtn);
        fragment.appendChild(friendDiv);
    });
    ui.friendsList.appendChild(fragment);
}

export function renderInGameInviteModal(friends, gameId, inGamePlayerIds = []) {
    let friendsHtml = '<p class="text-gray-500 text-center py-4">You don\'t have any friends added yet. Search for players on the Home page to add friends!</p>';
    const safeGameId = escapeHtml(gameId);
    if (friends && friends.length > 0) {
        friendsHtml = friends.map(friend => {
            const alreadyIn = inGamePlayerIds.includes(friend.id);
            const actionHtml = alreadyIn
                ? `<span class="text-xs text-green-400 font-semibold">In Game</span>`
                : `<button data-action="send-in-game-invite" data-game-id="${safeGameId}" data-friend-id="${escapeHtml(friend.id)}" class="bg-green-600 text-white text-xs font-bold py-1 px-3 rounded hover:bg-green-700 transition">Send Invite</button>`;
            return `
                <div class="flex items-center justify-between bg-gray-700 p-2.5 rounded mb-2">
                    <span class="truncate font-medium">${escapeHtml(friend.displayName)}</span>
                    ${actionHtml}
                </div>
            `;
        }).join('');
    }

    createModal('in-game-invite-modal', `
        <div class="modal-content bg-gray-800 w-full max-w-md text-left relative">
            <h2 class="text-2xl font-bold text-gray-100 mb-2">Invite Friends</h2>
            <p class="text-gray-400 text-sm mb-4">Send a direct invite to join Game <span class="font-mono text-gray-200">${safeGameId}</span>:</p>
            <div class="max-h-72 overflow-y-auto space-y-1">${friendsHtml}</div>
            <button data-action="close" class="absolute top-2 right-2 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
        </div>`);
}

export async function renderInviteModal(friendId, friendName, gameIds) {
    let gamesHtml = '<p class="text-gray-500 text-center">You have no active games to invite them to.</p>';
    const safeFriendId = escapeHtml(friendId);
    const safeFriendName = escapeHtml(friendName);
    
    if (gameIds && gameIds.length > 0) {
        const gamePromises = gameIds.map(id => getDoc(doc(db, "activeGames", id)));
        const gameDocs = await Promise.all(gamePromises);

        const trulyActiveGames = gameDocs.filter(doc => doc.exists() && !doc.data().winner);

        if (trulyActiveGames.length > 0) {
            gamesHtml = trulyActiveGames.map(gameDoc => {
                const safeGid = escapeHtml(gameDoc.id);
                return `
                <div class="flex items-center justify-between bg-gray-700 p-2 rounded mb-2">
                    <span class="truncate">Game: ${safeGid}</span>
                    <button data-action="send-game-invite" data-game-id="${safeGid}" data-friend-id="${safeFriendId}" class="bg-green-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-green-700">Send Invite</button>
                </div>
            `}).join('');
        }
    }

    createModal('invite-modal', `
        <div class="modal-content bg-gray-800 w-full max-w-md text-left relative">
            <h2 class="text-2xl font-bold text-gray-100 mb-4">Invite ${safeFriendName}</h2>
            <p class="text-gray-400 mb-4">Choose an active game to invite them to:</p>
            <div class="space-y-2">${gamesHtml}</div>
            <button data-action="close" class="absolute top-2 right-2 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
        </div>`);
}

export function updateGameInviteCount(count) {
    if (!ui.gameInvitesCount) return;
    ui.gameInvitesCount.textContent = count;
    ui.gameInvitesCount.classList.toggle('hidden', count === 0);
    if (ui.mobileJoinInvitesBadge) {
        ui.mobileJoinInvitesBadge.textContent = count > 99 ? '99+' : String(count);
        ui.mobileJoinInvitesBadge.classList.toggle('hidden', count === 0);
    }
    updateMobileHeaderNotifDot();
}

export function renderGameInvitesModal(invites) {
    let invitesHtml = invites.map(inv => `
        <div class="flex items-center justify-between bg-gray-700 p-2 rounded mb-2">
            <div>
                <p>From: <span class="font-bold">${escapeHtml(inv.from)}</span></p>
                <p class="text-xs text-gray-400 truncate">Game ID: ${escapeHtml(inv.gameId)}</p>
            </div>
            <div>
                <button data-action="accept-game-invite" data-game-id="${escapeHtml(inv.gameId)}" class="bg-green-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-green-700">Accept</button>
                <button data-action="decline-game-invite" data-game-id="${escapeHtml(inv.gameId)}" class="bg-red-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-red-700 ml-2">Decline</button>
            </div>
        </div>
    `).join('');

    if (invites.length === 0) {
        invitesHtml = '<p class="text-gray-500 text-center">No new game invites.</p>';
    }

    createModal('game-invites-modal', `
        <div class="modal-content bg-gray-800 w-full max-w-md text-left relative">
            <h2 class="text-2xl font-bold text-gray-100 mb-4">Game Invites</h2>
            <div class="space-y-2">${invitesHtml}</div>
            <button data-action="close" class="absolute top-2 right-2 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
        </div>`);
}

export function renderGameInvitesList(invites) {
    if (!ui.gameInvitesList) return;
    ui.gameInvitesList.innerHTML = '';
    if (invites.length === 0) {
        ui.gameInvitesList.innerHTML = '<p class="text-gray-500 text-center py-4">No new game invites.</p>';
        return;
    }

    let invitesHtml = invites.map(inv => `
        <div class="flex items-center justify-between bg-gray-700 p-2 rounded mb-2">
            <div>
                <p>From: <span class="font-bold">${escapeHtml(inv.from)}</span></p>
                <p class="text-xs text-gray-400 truncate">Game ID: ${escapeHtml(inv.gameId)}</p>
            </div>
            <div>
                <button data-action="accept-game-invite" data-game-id="${escapeHtml(inv.gameId)}" class="bg-green-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-green-700">Accept</button>
                <button data-action="decline-game-invite" data-game-id="${escapeHtml(inv.gameId)}" class="bg-red-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-red-700 ml-2">Decline</button>
            </div>
        </div>
    `).join('');
    ui.gameInvitesList.innerHTML = invitesHtml;
}


export function renderCallerUI(gameData, currentPlayerId) {
    if (!ui.callerUiSection || !ui.rarePhrasesSection) return;
    
    if (ui.boardColRare) ui.boardColRare.classList.remove('hidden');
    ui.rarePhrasesSection.classList.add('hidden');
    ui.rarePhrasesSection.classList.remove('flex');
    ui.callerUiSection.classList.remove('hidden');
    ui.callerUiSection.classList.add('flex');
    if (ui.scoreDisplayWrapper) {
        ui.scoreDisplayWrapper.classList.toggle('hidden', !isScoreEnabled(getGameSettings(gameData)));
    }

    const drawnItems = gameData.drawnItems || [];
    const currentDraw = drawnItems.length > 0 ? drawnItems[drawnItems.length - 1] : "--";
    ui.currentDrawDisplay.textContent = currentDraw;

    ui.previousDrawsContainer.innerHTML = '';
    const prevItems = drawnItems.slice(0, -1).reverse();
    if (prevItems.length === 0) {
        ui.previousDrawsContainer.innerHTML = '<p class="text-gray-500 py-4">No previous draws.</p>';
    } else {
        prevItems.forEach(item => {
            const el = document.createElement('div');
            el.className = 'bg-gray-700 p-2 rounded truncate';
            el.textContent = item;
            ui.previousDrawsContainer.appendChild(el);
        });
    }

    if (gameData.managers && gameData.managers.includes(currentPlayerId)) {
        ui.drawNextBtn.classList.remove('hidden');
        ui.drawNextBtn.disabled = gameData.remainingItems && gameData.remainingItems.length === 0;
        if (ui.drawNextBtn.disabled) {
            ui.drawNextBtn.classList.add('opacity-50', 'cursor-not-allowed');
        } else {
            ui.drawNextBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
    } else {
        ui.drawNextBtn.classList.add('hidden');
    }
}

export function openBanModal(targetPlayerId, targetPlayerName, existingBan = null) {
    const modalHtml = `
        <div class="modal-content bg-gray-900 w-full max-w-md text-left relative border border-gray-700 shadow-2xl p-6 rounded-lg mx-auto">
            <button data-action="close" class="absolute top-4 right-4 text-gray-400 hover:text-white text-2xl font-bold z-10 transition">&times;</button>
            
            <div class="relative z-10">
                <h2 class="text-2xl font-bold text-red-500 mb-2">Ban Player</h2>
                <p class="text-gray-300 mb-6 text-sm">You are about to ban <span class="font-bold text-white">${escapeHtml(targetPlayerName)}</span>. Please provide the ban details below.</p>
                
                <div class="mb-4">
                    <label class="block text-gray-400 text-xs font-bold mb-2">REASON FOR BAN</label>
                    <textarea id="ban-reason" class="w-full bg-gray-800 text-white border border-gray-700 rounded p-3 focus:outline-none focus:border-red-500 h-24 resize-none transition" placeholder="Enter reason (optional)"></textarea>
                </div>
                
                <div class="mb-6">
                    <label class="flex items-center space-x-3 cursor-pointer group">
                        <input type="checkbox" id="ban-delete-data" class="w-5 h-5 accent-red-500 bg-gray-800 border-gray-700 rounded cursor-pointer">
                        <span class="text-gray-300 text-sm font-semibold group-hover:text-white transition">Delete all player data</span>
                    </label>
                </div>

                <div class="mb-8">
                    <label class="block text-gray-400 text-xs font-bold mb-3">BAN DURATION</label>
                    <div class="flex gap-6 mb-4">
                        <label class="flex items-center space-x-2 cursor-pointer group">
                            <input type="radio" name="ban-duration-type" value="temporary" class="accent-red-500 w-4 h-4 cursor-pointer" checked>
                            <span class="text-gray-300 text-sm group-hover:text-white transition">Temporary</span>
                        </label>
                        <label class="flex items-center space-x-2 cursor-pointer group">
                            <input type="radio" name="ban-duration-type" value="permanent" class="accent-red-500 w-4 h-4 cursor-pointer">
                            <span class="text-gray-300 text-sm group-hover:text-white transition">Permanent</span>
                        </label>
                    </div>
                    
                    <div id="ban-duration-input-container" class="flex items-center space-x-3 transition-opacity duration-200">
                        <input type="number" id="ban-duration-amount" class="w-24 bg-gray-800 text-white border border-gray-700 rounded p-2 focus:outline-none focus:border-red-500 transition [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" min="1" value="1">
                        <select id="ban-duration-unit" class="bg-gray-800 text-white border border-gray-700 rounded p-2 focus:outline-none focus:border-red-500 transition flex-1">
                            <option value="hours">Hours</option>
                            <option value="days" selected>Days</option>
                            <option value="weeks">Weeks</option>
                        </select>
                    </div>
                </div>

                <div class="flex justify-end space-x-3 mt-4">
                    <button data-action="close" class="bg-gray-700 hover:bg-gray-600 text-white px-5 py-2 rounded transition text-sm font-bold">Cancel</button>
                    <button id="ban-confirm-btn" class="bg-red-600 hover:bg-red-700 text-white px-6 py-2 rounded transition text-sm font-bold shadow-lg">Confirm Ban</button>
                </div>
            </div>
        </div>    `;

    const modal = createModal('ban-modal', modalHtml);

    const radioTemp = modal.querySelector('input[value="temporary"]');
    const radioPerm = modal.querySelector('input[value="permanent"]');
    const durationInputContainer = modal.querySelector('#ban-duration-input-container');
    const confirmBtn = modal.querySelector('#ban-confirm-btn');

    const toggleDurationInput = () => {
        if (radioPerm.checked) {
            durationInputContainer.classList.add('opacity-50', 'pointer-events-none');
        } else {
            durationInputContainer.classList.remove('opacity-50', 'pointer-events-none');
        }
    };

    radioTemp.addEventListener('change', toggleDurationInput);
    radioPerm.addEventListener('change', toggleDurationInput);
    
    // Support existingBan prepopulation
    if (existingBan) {
        modal.querySelector('#ban-reason').value = existingBan.reason || '';
        // Uncheck delete data so we don't delete again
        modal.querySelector('#ban-delete-data').checked = false;
        
        if (!existingBan.isPermanent) {
            radioTemp.checked = true;
            toggleDurationInput();
            modal.querySelector('#ban-duration-amount').value = '1';
            modal.querySelector('#ban-duration-unit').value = 'days';
        }
    }

    confirmBtn.onclick = () => {
        const reason = modal.querySelector('#ban-reason').value.trim();
        const deleteData = modal.querySelector('#ban-delete-data').checked;
        const isPermanent = radioPerm.checked;
        
        let expiresAt = null;
        if (!isPermanent) {
            const amount = parseInt(modal.querySelector('#ban-duration-amount').value, 10) || 1;
            const unit = modal.querySelector('#ban-duration-unit').value;
            let multiplier = 24 * 60 * 60 * 1000; // default days
            if (unit === 'hours') multiplier = 60 * 60 * 1000;
            if (unit === 'weeks') multiplier = 7 * 24 * 60 * 60 * 1000;
            expiresAt = Date.now() + (amount * multiplier);
        }
        
        import('./game.js').then(module => {
            module.banPlayer(targetPlayerId, { reason, isPermanent, expiresAt, deleteData });
        });
        
        modal.classList.add('hidden');
    };
}

export function openManageBansModal() {
    const { currentGameData } = state;
    if (!currentGameData || !currentGameData.managers || !currentGameData.managers.includes(state.playerId)) return;
    
    const bannedPlayers = currentGameData.bannedPlayers || {};
    const banKeys = Object.keys(bannedPlayers);
    
    const modalHtml = `
        <div class="modal-content bg-gray-900 w-full max-w-lg text-left relative border border-gray-700 shadow-2xl p-6 rounded-lg mx-auto">
            <button data-action="close" class="absolute top-4 right-4 text-gray-400 hover:text-white text-2xl font-bold z-10 transition">&times;</button>
            <h2 class="text-2xl font-bold text-red-500 mb-4">Manage Bans</h2>
            <div id="manage-bans-list" class="max-h-96 overflow-y-auto pr-2"></div>
            <div class="mt-6 flex justify-end">
                <button data-action="close" class="bg-gray-700 hover:bg-gray-600 text-white px-5 py-2 rounded transition text-sm font-bold">Close</button>
            </div>
        </div>
    `;

    const modal = createModal('manage-bans-modal', modalHtml);
    const listContainer = modal.querySelector('#manage-bans-list');

    if (banKeys.length === 0) {
        listContainer.innerHTML = '<p class="text-gray-500 text-center py-4">No players are currently banned.</p>';
        return;
    }

    banKeys.forEach(id => {
        const banInfo = bannedPlayers[id];
        let expireText = banInfo.isPermanent ? "Permanent" : "Unknown";
        if (!banInfo.isPermanent && banInfo.expiresAt) {
            const expiry = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
            expireText = `Expires: ${expiry.toLocaleString()}`;
        }

        const normalizedBan = {
            reason: banInfo.reason || '',
            isPermanent: banInfo.isPermanent,
            expiresAt: banInfo.expiresAt ? (banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate().getTime() : banInfo.expiresAt) : null
        };

        const row = document.createElement('div');
        row.className = 'bg-gray-800 border border-gray-700 p-3 rounded-md mb-2 flex justify-between items-center';

        const infoDiv = document.createElement('div');
        infoDiv.className = 'overflow-hidden';

        const idP = document.createElement('p');
        idP.className = 'text-sm font-bold text-white truncate w-full';
        idP.title = id;
        idP.textContent = `Player ID: ${id}`;

        const reasonP = document.createElement('p');
        reasonP.className = 'text-xs text-gray-400 mt-1 truncate';
        reasonP.textContent = `Reason: ${banInfo.reason || 'None'}`;

        const expireP = document.createElement('p');
        expireP.className = 'text-xs text-red-400 mt-1';
        expireP.textContent = expireText;

        infoDiv.appendChild(idP);
        infoDiv.appendChild(reasonP);
        infoDiv.appendChild(expireP);

        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'flex flex-col gap-2 ml-4';

        const editBtn = document.createElement('button');
        editBtn.className = 'bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold py-1 px-3 rounded transition';
        editBtn.textContent = 'Edit';
        editBtn.onclick = () => {
            modal.classList.add('hidden');
            openBanModal(id, 'Player (Update)', normalizedBan);
        };

        const liftBtn = document.createElement('button');
        liftBtn.className = 'bg-gray-600 hover:bg-gray-500 text-white text-xs font-bold py-1 px-3 rounded transition';
        liftBtn.textContent = 'Lift Ban';
        liftBtn.onclick = () => {
            import('./game.js').then(m => m.unbanPlayer(id));
        };

        actionsDiv.appendChild(editBtn);
        actionsDiv.appendChild(liftBtn);

        row.appendChild(infoDiv);
        row.appendChild(actionsDiv);
        listContainer.appendChild(row);
    });
}
