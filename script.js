import { initializeFirebase, auth, db } from './firebase.js';
import { assignUIElements, ui, updateAuthUI, openAuthModal, setupAuthModal, showMessage, switchTab, renderInviteModal, openResetPasswordModal, openManageBansModal, openRulesModal, setMobileBoardTab, setMobileViewTab, toggleMobileHeaderMenu, initSoundToggle, toggleSound } from './ui.js';
import * as game from './game.js';
import * as profile from './profile.js';
import * as friends from './friends.js';
import { onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, sendPasswordResetEmail, updateProfile } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { state, navigate, clearListener } from './stateManager.js';
import { resetPhraseSetMigrationFlag } from './phraseSets.js';
import { initNotificationListeners, syncPushTokenIfOptedIn, setPendingDeepLinkPanel, cleanupPushTokenOnLogout } from './notifications.js';

let pendingDisplayName = null;

// --- Entry Point ---
function init() {
    assignUIElements();
    initSoundToggle();
    setupEventListeners();
    initializeFirebase();
    initNotificationListeners();

    onAuthStateChanged(auth, async (user) => {
        if (user) {
            const userRef = doc(db, "users", user.uid);
            const userDoc = await getDoc(userRef);
            let userData;
            if (!userDoc.exists()) {
                userData = {
                    displayName: pendingDisplayName || user.displayName || user.email.split('@')[0],
                    email: user.email,
                    activeGames: [],
                    pastGames: [],
                    friends: [],
                    friendRequests: [],
                    gameInvites: [],
                    stats: { gamesPlayed: 0, gamesWon: 0, totalScore: 0, modesPlayed: {} }
                };
                await setDoc(userRef, userData, { merge: true });
            } else {
                userData = userDoc.data();
                if (pendingDisplayName && userData.displayName !== pendingDisplayName) {
                    userData.displayName = pendingDisplayName;
                    await setDoc(userRef, { displayName: pendingDisplayName }, { merge: true });
                }
            }
            state.currentUser = { uid: user.uid, email: user.email, ...userData };
            state.playerId = user.uid;
            updateAuthUI(true, state.currentUser);
            if (state.pendingPostAuthAction === 'create') {
                state.pendingPostAuthAction = null;
                navigate('mode');
            } else {
                handleRouting();
            }
            friends.listenForFriendsAndRequests(user.uid);
            game.listenForUserUpdates(user.uid);
            // Always re-attach leaderboard & recent games listeners once authenticated
            game.listenForLeaderboardUpdates();
            game.listenForRecentGames();
            // Silently refresh FCM token ONLY if user already opted in & granted permission
            syncPushTokenIfOptedIn(user.uid, userData);
        } else {
            state.currentUser = null;
            state.playerId = null;
            state.pendingInviteCount = 0;
            state.friendsList = [];
            state.friendsData = [];
            state.userPhraseSets = [];
            resetPhraseSetMigrationFlag();
            updateAuthUI(false, null);
            
            clearListener('friendsUser');
            clearListener('gameUser');
            clearListener('leaderboard');
            clearListener('recentGames');
            
            navigate('home');
            game.listenForLeaderboardUpdates();
            game.listenForRecentGames();
        }
    });
}

function setupEventListeners() {
    const appContainer = document.getElementById('app');

    appContainer.addEventListener('click', (event) => {
        if (event.target.classList.contains('modal-backdrop')) {
            event.target.classList.add('hidden');
            return;
        }

        const target = event.target.closest('button, [data-action]');
        if (!target) {
            if (!event.target.closest('#auth-container')) {
                toggleMobileHeaderMenu(true);
            }
            return;
        }

        const action = target.dataset.action || target.id;
        if (action !== 'toggle-mobile-header-menu' && !target.closest('#mobile-header-menu-btn')) {
            toggleMobileHeaderMenu(true);
        }

        const handleBackToHome = () => {
            navigate('home');
        };

        switch (action) {
            case 'toggle-mobile-header-menu':
                toggleMobileHeaderMenu();
                break;
            case 'mobile-tab-board': setMobileBoardTab('board'); break;
            case 'mobile-tab-claims': setMobileBoardTab('claims'); break;
            case 'mobile-tab-rares': setMobileBoardTab('rares'); break;
            case 'mobile-tab-players': setMobileBoardTab('players'); break;
            case 'mobile-view-tab':
                if (target.dataset.view && target.dataset.tab) {
                    setMobileViewTab(target.dataset.view, target.dataset.tab);
                }
                break;
            // Main Navigation
            case 'go-to-create-btn':
                if (!state.currentUser) {
                    state.isRegisterMode = false;
                    state.pendingPostAuthAction = 'create';
                    openAuthModal(false, "You must be logged in to create a game.");
                } else {
                    navigate('mode');
                }
                break;
            case 'toggle-sound-btn': toggleSound(); break;
            case 'select-phrase-bingo': 
                state.gameMode = 'phrase';
                navigate('create'); 
                break;
            case 'select-classic-bingo':
                state.gameMode = 'classic';
                navigate('create');
                break;
            case 'select-social-bingo':
                state.gameMode = 'social';
                navigate('create');
                break;
            case 'go-to-join-btn': navigate('join'); break;
            case 'back-to-home-btn': handleBackToHome(); break;
            
            case 'leaderboard-tab-btn': switchTab('leaderboard'); break;
            case 'friends-tab-btn': switchTab('friends'); break;

            // Auth Navigation & Modals
            case 'login-btn-nav': 
                state.isRegisterMode = false;
                openAuthModal(false); 
                break;
            case 'register-btn-nav': 
                state.isRegisterMode = true;
                openAuthModal(true); 
                break;
            case 'logout-btn': handleLogout(); break;
            case 'friend-requests-btn': friends.openFriendRequestsModal(); break;
            case 'game-invites-btn': friends.openGameInvitesModal(); break;
            case 'open-profile': profile.openProfileModal(); break;
            
            // Join/Create Flow
            case 'create-game-btn': game.createNewGame(); break;
            case 'copy-link-btn': game.copyGameLink(); break;
            case 'go-to-my-card-btn': handleRouting(); break;
            case 'join-by-id-btn': {
                const input = ui.joinByIdInput.value.trim();
                if (!input) {
                    showMessage("Invalid Input", "Please enter a Game ID or invite link.");
                    break;
                }
                try {
                    const url = new URL(input);
                    state.gameId = url.searchParams.get("game");
                } catch (_) { state.gameId = input; }
                if (!state.gameId) {
                    showMessage("Invalid Link", "That URL does not contain a valid game ID.");
                    break;
                }
                handleRouting();
                break;
            }
            
            // In-Game Actions
            case 'copy-game-id-btn': game.copyGameId(); break;
            case 'open-rules-modal': openRulesModal(state.currentGameData); break;
            case 'toggle-chat': import('./chat.js').then(c => c.toggleGameChat()); break;
            case 'bingo-btn': game.checkBingo(); break;
            case 'draw-next': game.drawNextItem(); break;
            case 'manage-bans-btn': openManageBansModal(); break;

            // Friends & Delegated Actions
            case 'friend-search-btn':
                friends.searchUsers(ui.friendSearchInput.value.trim());
                break;
            case 'add-friend':
                friends.sendFriendRequest(target.dataset.id);
                break;
            case 'invite-friend':
                renderInviteModal(target.dataset.id, target.dataset.name, state.currentUser?.activeGames || []);
                break;
            case 'open-in-game-invite':
                friends.openInGameInviteModal();
                break;
            case 'send-in-game-invite':
                friends.sendGameInvite(target.dataset.friendId, target.dataset.gameId, target);
                break;
            case 'send-game-invite': 
                friends.sendGameInvite(target.dataset.friendId, target.dataset.gameId); 
                document.getElementById('invite-modal')?.classList.add('hidden');
                break;
            case 'accept-friend':
            case 'accept-friend-request':
                friends.acceptFriendRequest(target.dataset.id);
                break;
            case 'decline-friend':
            case 'decline-friend-request':
                friends.declineFriendRequest(target.dataset.id);
                break;
            case 'accept-game-invite':
                friends.acceptGameInvite(target.dataset.gameId);
                break;
            case 'decline-game-invite':
                friends.declineGameInvite(target.dataset.gameId);
                break;
            case 'close': {
                const modal = target.closest('.modal-backdrop');
                if (modal) modal.classList.add('hidden');
                break;
            }
            
            case 'forgot-password-btn':
                ui.authModal.classList.add('hidden');
                openResetPasswordModal();
                break;
            case 'back-to-login':
                document.getElementById('reset-password-modal').classList.add('hidden');
                state.isRegisterMode = false;
                openAuthModal(false);
                break;
            case 'submit-reset-password':
                handleResetPassword();
                break;
            case 'play-again':
                game.playAgainRematch();
                break;
            case 'winner-go-home':
                ui.winnerModal?.classList.add('hidden');
                handleBackToHome();
                break;
            
            // Social Actions
            case 'submit-draft-btn':
                import('./social.js').then(s => s.submitDraftBoard());
                break;
            case 'prev-board-btn':
                import('./social.js').then(s => s.handlePrevBoard());
                break;
            case 'next-board-btn':
                import('./social.js').then(s => s.handleNextBoard());
                break;
            case 'force-start-btn':
                import('./social.js').then(s => s.forceStartGame());
                break;
            case 'submit-evidence-btn':
                import('./jury.js').then(j => j.submitEvidence());
                break;
            
            // Generic Modal Actions
            case 'toggle-auth-mode':
                state.isRegisterMode = !state.isRegisterMode;
                setupAuthModal(state.isRegisterMode);
                break;
            case 'submit-auth': handleAuthSubmit(state.isRegisterMode); break;
            case 'open-reset-password':
                openResetPasswordModal();
                break;
        }
    });

    appContainer.addEventListener('input', (event) => {
        const targetId = event.target.id;
        if (targetId === 'phrases-input' || targetId === 'rare-phrases-input' || targetId === 'shared-rares-input') {
            game.updatePhraseCount();
        } else if (targetId && targetId.startsWith('setting-')) {
            game.onCreateSettingsChanged(targetId);
        }
    });

    appContainer.addEventListener('change', (event) => {
        const targetId = event.target.id;
        if (targetId && targetId.startsWith('setting-')) {
            game.onCreateSettingsChanged(targetId);
        }
    });

    appContainer.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        const targetId = event.target.id;
        if (targetId === 'auth-email' || targetId === 'auth-password' || targetId === 'auth-display-name') {
            handleAuthSubmit(state.isRegisterMode);
        } else if (targetId === 'friend-search-input') {
            friends.searchUsers(ui.friendSearchInput.value.trim());
        } else if (targetId === 'join-by-id-input') {
            ui.joinByIdBtn?.click();
        }
    });
}

function handleRouting() {
    const params = new URLSearchParams(window.location.search);
    const urlGameId = params.get('game');
    const urlPanel = params.get('panel');
    
    if (urlGameId && !state.gameId) {
        state.gameId = urlGameId;
    }
    if (urlPanel) {
        setPendingDeepLinkPanel(urlPanel);
        if (urlGameId) {
            const cleanUrl = `${window.location.origin}${window.location.pathname}?game=${encodeURIComponent(urlGameId)}`;
            window.history.replaceState({}, '', cleanUrl);
        }
    }
    
    if (state.gameId) {
        if (state.currentUser) {
            game.joinGame(state.currentUser.displayName, state.currentUser.uid);
        } else {
            state.isRegisterMode = false;
            openAuthModal(false, "You must be logged in to join this game.");
        }
    } else {
        navigate('home');
    }
}

async function handleAuthSubmit(isRegister) {
    const emailInput = document.getElementById('auth-email');
    const passwordInput = document.getElementById('auth-password');
    const authMessage = document.getElementById('auth-error');
    
    if (!emailInput || !passwordInput || !authMessage) return;
    
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    authMessage.textContent = "";

    if (!email || !password) {
        authMessage.textContent = "Email and password are required.";
        return;
    }

    try {
        if (isRegister) {
            const displayNameInput = document.getElementById('auth-display-name');
            const displayName = displayNameInput.value.trim() || email.split('@')[0];
            pendingDisplayName = displayName;
            const userCredential = await createUserWithEmailAndPassword(auth, email, password);
            await updateProfile(userCredential.user, { displayName });
            await setDoc(doc(db, "users", userCredential.user.uid), {
                displayName: displayName,
                email: email,
                activeGames: [],
                pastGames: [],
                friends: [],
                friendRequests: [],
                gameInvites: [],
                stats: { gamesPlayed: 0, gamesWon: 0, totalScore: 0, modesPlayed: {} }
            }, { merge: true });
            ui.authModal?.classList.add('hidden');
        } else {
            await signInWithEmailAndPassword(auth, email, password);
            ui.authModal?.classList.add('hidden');
        }
    } catch (error) {
        authMessage.textContent = error.message;
    } finally {
        pendingDisplayName = null;
    }
}

async function handleResetPassword() {
    const emailInput = document.getElementById('reset-password-email').value.trim();
    const messageEl = document.getElementById('reset-password-message');
    
    if (!emailInput) {
        messageEl.textContent = "Please enter an email address.";
        messageEl.className = "text-sm mt-2 text-red-500 h-5";
        return;
    }

    try {
        await sendPasswordResetEmail(auth, emailInput);
        messageEl.textContent = "Password reset email sent!";
        messageEl.className = "text-sm mt-2 text-green-500 h-5";
    } catch (error) {
        messageEl.textContent = error.message;
        messageEl.className = "text-sm mt-2 text-red-500 h-5";
    }
}

async function handleLogout() {
    if (state.currentUser?.uid) {
        await cleanupPushTokenOnLogout(state.currentUser.uid);
    }
    signOut(auth).then(() => {
        navigate('home');
    });
}

document.addEventListener('DOMContentLoaded', init);
