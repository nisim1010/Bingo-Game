import { showView, resetGameUI } from './ui.js';

export const state = {
    currentUser: null,
    gameId: null,
    playerId: null,
    gameMode: 'phrase',
    isRegisterMode: false,
    unsubscribe: {},
    leaderboardMode: 'global',
    leaderboardData: [],
    leaderboardPermissionDenied: false,
    friendsList: [],
    activeClaims: [],
    pendingInviteCount: 0,
    currentPlayers: [],
    currentGameData: null,
    lastCompletedGameId: null,
    lastCompletedGameData: null,
    pendingPostAuthAction: null,
    currentStage: 'home' // Tracks where the user is
};

export function registerListener(key, unsubscribeFn) {
    if (state.unsubscribe[key]) {
        state.unsubscribe[key]();
    }
    state.unsubscribe[key] = unsubscribeFn;
}

export function clearListener(key) {
    if (state.unsubscribe[key]) {
        state.unsubscribe[key]();
        delete state.unsubscribe[key];
    }
}

export function clearGameListeners() {
    clearListener('game');
    clearListener('players');
    clearListener('claims');
    clearListener('myClaims');
    clearListener('heartbeat');
    clearListener('claimTimer');
}

export function navigate(stage) {
    console.log(`[Router] Navigating to: ${stage}`);
    state.currentStage = stage;
    
    // Clean up if we are going to any out-of-game menu
    if (stage === 'home' || stage === 'mode' || stage === 'create' || stage === 'join' || stage === 'link') {
        clearGameListeners();
        resetGameUI();
        state.gameId = null;
        state.currentGameData = null;
        state.currentPlayers = [];
        state.activeClaims = [];
        
        if (stage === 'home') {
            window.history.pushState({}, '', window.location.pathname);
            import('./game.js').then(g => {
                if (state.currentUser && !state.unsubscribe.leaderboard) {
                    g.listenForLeaderboardUpdates();
                } else {
                    g.renderLeaderboard();
                }
            });
        }
    }
    
    showView(stage);
}
