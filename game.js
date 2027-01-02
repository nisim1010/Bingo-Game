import { doc, getDoc, setDoc, addDoc, collection, serverTimestamp, onSnapshot, updateDoc, runTransaction, query, orderBy, limit, arrayUnion, arrayRemove, getDocs, deleteDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { ref, listAll, deleteObject } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { db, storage, functions } from './firebase.js';
import { ui, showMessage, showToast, showView, openAuthModal, configureBoardLayout, resetGameUI, renderBingoCard, renderPlayerProgress, renderRarePhrases, renderSharedRares, renderActiveGamesList, renderWinnerModal, renderCallerUI, celebrateWin, setMobileViewTab } from './ui.js';
import { state, registerListener, clearListener, clearGameListeners, navigate } from './stateManager.js';
import { renderActiveClaims } from './jury.js';
import { getGameSettings, getDefaultSettingsForMode, getDefaultMultiConditionMin, getDefaultBingoBonus, isScoreEnabled, normalizeVotingTimerSec, isAsyncVotingTimer, formatTimerLabel } from './gameSettings.js';
import { migratePhraseSetsIfNeeded, saveRecentPhraseSet, renderCreateRecentPhraseSets, getLargestFittingGrid } from './phraseSets.js';

const TIMER_UNIT_MULTIPLIERS = {
    seconds: 1,
    minutes: 60,
    hours: 3600,
    days: 86400
};

/**
 * Unbiased Fisher-Yates shuffle returning a new shuffled copy.
 */
export function shuffleArray(items) {
    const arr = Array.isArray(items) ? [...items] : [];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

/**
 * Pick `count` items from `pool`, preferring items NOT in `previousTexts`
 * so consecutive rematches feel fresh whenever the pool has extras, and always reshuffled.
 */
function pickFreshRareSubset(pool, count, previousTexts = []) {
    const cleanPool = (pool || []).map(p => String(p || '').trim()).filter(Boolean);
    if (cleanPool.length === 0 || count <= 0) return [];
    const prevSet = new Set((previousTexts || []).map(t => String(t || '').trim().toLowerCase()));
    const fresh = shuffleArray(cleanPool.filter(p => !prevSet.has(p.toLowerCase())));
    const reused = shuffleArray(cleanPool.filter(p => prevSet.has(p.toLowerCase())));
    return [...fresh, ...reused].slice(0, count);
}

let pendingCellToggles = [];
let isFlushingToggles = false;
let localCardCache = null;
let localMarkedCache = null;
let multiConditionManuallyEdited = false;
let bingoBonusManuallyEdited = false;

export function getPhrasesFromInput() {
    if (!ui.phrasesInput) return [];
    return ui.phrasesInput.value.split(/\r?\n|\r/).map(p => p.trim()).filter(p => p.length > 0);
}

export function getSharedRaresFromInput() {
    if (!ui.sharedRaresInput) return [];
    return ui.sharedRaresInput.value.split(/\r?\n|\r/).map(p => p.trim()).filter(p => p.length > 0);
}

export function getRarePhrasesFromInput() {
    if (!ui.rarePhrasesInput) return [];
    return ui.rarePhrasesInput.value.split(/\r?\n|\r/).map(p => p.trim()).filter(p => p.length > 0);
}

export function initCreateSettingsUI() {
    const mode = state.gameMode || 'phrase';
    const defaults = getDefaultSettingsForMode(mode, 5);
    multiConditionManuallyEdited = false;
    bingoBonusManuallyEdited = false;

    if (ui.settingGridSize) ui.settingGridSize.value = String(defaults.gridSize);
    if (ui.settingWinCondition) ui.settingWinCondition.value = defaults.winCondition;
    if (ui.settingJuryEnabled) ui.settingJuryEnabled.checked = defaults.juryEnabled;
    if (ui.settingTimerEnabled) ui.settingTimerEnabled.checked = defaults.votingTimerSec > 0;
    if (ui.settingTimerValue) ui.settingTimerValue.value = String(defaults.votingTimerSec || 75);
    if (ui.settingTimerUnit) ui.settingTimerUnit.value = 'seconds';
    if (ui.settingSharedRaresEnabled) ui.settingSharedRaresEnabled.checked = defaults.sharedRaresEnabled;
    if (ui.settingSharedRareCount) ui.settingSharedRareCount.value = String(defaults.sharedRareCount);
    if (ui.settingUltraRaresEnabled) ui.settingUltraRaresEnabled.checked = defaults.ultraRaresEnabled;
    if (ui.settingUltraRareCount) ui.settingUltraRareCount.value = String(defaults.ultraRareCount);
    if (ui.settingNormalPoints) ui.settingNormalPoints.value = String(defaults.normalPoints);
    if (ui.settingSharedRarePoints) ui.settingSharedRarePoints.value = String(defaults.sharedRarePoints);
    if (ui.settingUltraRarePoints) ui.settingUltraRarePoints.value = String(defaults.ultraRarePoints);
    if (ui.settingBingoBonus) ui.settingBingoBonus.value = String(defaults.bingoBonusPoints);
    if (ui.settingMultiConditionMin) ui.settingMultiConditionMin.value = String(defaults.multiConditionMin);
    if (ui.settingVetoEnabled) ui.settingVetoEnabled.checked = defaults.vetoEnabled;
    if (ui.phraseSetNameInput) ui.phraseSetNameInput.value = '';
    if (ui.setLoadWarning) {
        ui.setLoadWarning.classList.add('hidden');
        ui.setLoadWarning.innerHTML = '';
    }

    syncCreateFormToSettings();
    renderCreateRecentPhraseSets({ onUseSet: loadPhraseSetIntoCreateForm });
}

export function onCreateSettingsChanged(sourceId) {
    const size = ui.settingGridSize ? (parseInt(ui.settingGridSize.value, 10) || 5) : 5;
    const rawNormal = ui.settingNormalPoints ? parseInt(ui.settingNormalPoints.value, 10) : 100;
    const normalPts = Number.isFinite(rawNormal) && rawNormal >= 0 ? rawNormal : 100;

    if (sourceId === 'setting-multi-condition-min') {
        multiConditionManuallyEdited = true;
    } else if (sourceId === 'setting-bingo-bonus') {
        bingoBonusManuallyEdited = true;
    } else if (sourceId === 'setting-grid-size') {
        if (!multiConditionManuallyEdited && ui.settingMultiConditionMin) {
            ui.settingMultiConditionMin.value = String(getDefaultMultiConditionMin(size));
        }
        if (!bingoBonusManuallyEdited && ui.settingBingoBonus) {
            ui.settingBingoBonus.value = String(getDefaultBingoBonus(size, normalPts));
        }
    } else if (sourceId === 'setting-normal-points') {
        if (!bingoBonusManuallyEdited && ui.settingBingoBonus) {
            ui.settingBingoBonus.value = String(getDefaultBingoBonus(size, normalPts));
        }
    }
    syncCreateFormToSettings();
}

export function readCreateSettings() {
    const mode = state.gameMode || 'phrase';
    const clampInt = (el, fallback, min, max) => {
        const n = el ? parseInt(el.value, 10) : NaN;
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, n));
    };

    const gridSize = clampInt(ui.settingGridSize, 5, 3, 7);
    const maxSquares = gridSize * gridSize;
    const winCondition = ui.settingWinCondition ? ui.settingWinCondition.value : (mode === 'classic' ? 'no_score' : 'first_bingo');
    const juryEnabled = mode === 'classic' ? false : Boolean(ui.settingJuryEnabled?.checked);

    let votingTimerSec = 0;
    const timerOn = ui.settingTimerEnabled ? ui.settingTimerEnabled.checked : true;
    if (timerOn) {
        const rawVal = ui.settingTimerValue ? Number(ui.settingTimerValue.value) : 75;
        const unit = ui.settingTimerUnit?.value || 'seconds';
        const mult = TIMER_UNIT_MULTIPLIERS[unit] || 1;
        const safeVal = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 1;
        votingTimerSec = normalizeVotingTimerSec(Math.round(safeVal * mult), 75);
    }
    const sharedRaresEnabled = mode === 'phrase' ? Boolean(ui.settingSharedRaresEnabled?.checked) : false;
    const sharedRareCount = clampInt(ui.settingSharedRareCount, 5, 1, 20);
    const ultraRaresEnabled = mode === 'phrase' ? Boolean(ui.settingUltraRaresEnabled?.checked) : false;
    const ultraRareCount = clampInt(ui.settingUltraRareCount, 5, 1, 20);
    const normalPoints = clampInt(ui.settingNormalPoints, 100, 0, 10000);
    const sharedRarePoints = clampInt(ui.settingSharedRarePoints, 200, 0, 10000);
    const ultraRarePoints = clampInt(ui.settingUltraRarePoints, 300, 0, 10000);
    const bingoBonusPoints = clampInt(ui.settingBingoBonus, getDefaultBingoBonus(gridSize, normalPoints), 0, 100000);
    const multiConditionMin = clampInt(ui.settingMultiConditionMin, getDefaultMultiConditionMin(gridSize), 0, maxSquares);
    const vetoEnabled = ui.settingVetoEnabled ? Boolean(ui.settingVetoEnabled.checked) : true;

    return {
        gridSize,
        sharedRaresEnabled,
        sharedRareCount,
        ultraRaresEnabled,
        ultraRareCount,
        juryEnabled,
        votingTimerSec,
        winCondition,
        normalPoints,
        sharedRarePoints,
        ultraRarePoints,
        bingoBonusPoints,
        multiConditionMin,
        vetoEnabled
    };
}

export function syncCreateFormToSettings() {
    const mode = state.gameMode || 'phrase';
    const isSocial = mode === 'social';
    const isClassic = mode === 'classic';
    const isPhrase = !isSocial && !isClassic;
    const s = readCreateSettings();
    const scoreOn = isScoreEnabled(s);
    const neededSquares = s.gridSize * s.gridSize;

    // Show/hide settings groups by mode
    ui.settingJuryGroup?.classList.toggle('hidden', isClassic);
    ui.settingTimerRow?.classList.toggle('hidden', !s.juryEnabled);
    const timerOn = ui.settingTimerEnabled ? ui.settingTimerEnabled.checked : true;
    if (ui.settingTimerInputsWrap) {
        ui.settingTimerInputsWrap.classList.toggle('opacity-40', !timerOn);
        ui.settingTimerInputsWrap.classList.toggle('pointer-events-none', !timerOn);
    }
    if (ui.settingTimerValue) {
        const unit = ui.settingTimerUnit?.value || 'seconds';
        ui.settingTimerValue.min = unit === 'seconds' ? '10' : '1';
        ui.settingTimerValue.max = unit === 'days' ? '365' : (unit === 'hours' ? '8760' : '9999');
    }
    if (ui.settingTimerHint) {
        if (!timerOn) {
            ui.settingTimerHint.textContent = 'No expiry — claims wait for jury votes.';
        } else if (isAsyncVotingTimer(s.votingTimerSec)) {
            ui.settingTimerHint.textContent = `Async (${formatTimerLabel(s.votingTimerSec)}) — offline players keep their vote until expiry.`;
        } else {
            ui.settingTimerHint.textContent = '';
        }
    }
    ui.settingRaresGroup?.classList.toggle('hidden', !isPhrase);
    ui.settingSharedRareCountWrap?.classList.toggle('hidden', !s.sharedRaresEnabled);
    ui.settingUltraRareCountWrap?.classList.toggle('hidden', !s.ultraRaresEnabled);
    ui.settingPointsGroup?.classList.toggle('hidden', !scoreOn);
    ui.settingSharedPointsWrap?.classList.toggle('hidden', !(isPhrase && s.sharedRaresEnabled));
    ui.settingUltraPointsWrap?.classList.toggle('hidden', !(isPhrase && s.ultraRaresEnabled));
    ui.settingPredictionGroup?.classList.toggle('hidden', !isSocial);

    if (ui.settingMultiConditionMin) {
        ui.settingMultiConditionMin.max = String(neededSquares);
        if (parseInt(ui.settingMultiConditionMin.value, 10) > neededSquares) {
            ui.settingMultiConditionMin.value = String(neededSquares);
        }
    }

    // Show/hide phrase input columns
    const setVisibleFlex = (el, visible) => {
        if (!el) return;
        el.classList.toggle('hidden', !visible);
        el.classList.toggle('flex', visible);
    };

    setVisibleFlex(ui.socialModeExplanation, isSocial);
    setVisibleFlex(ui.commonPhrasesInputContainer, !isSocial);
    setVisibleFlex(ui.sharedRaresInputContainer, isPhrase && s.sharedRaresEnabled);
    setVisibleFlex(ui.rarePhrasesInputContainer, isPhrase && s.ultraRaresEnabled);
    if (ui.phraseSetNameWrap) {
        ui.phraseSetNameWrap.classList.toggle('hidden', isSocial);
        ui.phraseSetNameWrap.classList.toggle('flex', !isSocial);
    }

    if (ui.commonPhrasesLabel) {
        ui.commonPhrasesLabel.textContent = `Common Phrases (at least ${neededSquares} for ${s.gridSize}×${s.gridSize})`;
    }
    if (ui.sharedRaresLabel) {
        ui.sharedRaresLabel.textContent = `Shared Rare Phrases (at least ${s.sharedRareCount})`;
    }
    if (ui.rarePhrasesLabel) {
        ui.rarePhrasesLabel.textContent = `Ultra Rare Phrases (at least ${s.ultraRareCount})`;
    }

    updatePhraseCount();
}

export function updatePhraseCount() {
    const mode = state.gameMode || 'phrase';
    if (mode === 'social') {
        if (ui.createGameBtn) ui.createGameBtn.disabled = false;
        if (ui.errorMessage) ui.errorMessage.textContent = '';
        return;
    }
    if (!ui.phrasesInput) return;

    const s = readCreateSettings();
    const neededCommon = s.gridSize * s.gridSize;
    const commonPhrases = getPhrasesFromInput();
    const sharedRares = getSharedRaresFromInput();
    const rarePhrases = getRarePhrasesFromInput();

    if (ui.phraseCount) ui.phraseCount.textContent = `${commonPhrases.length} / ${neededCommon} phrases`;
    if (ui.sharedRareCount) ui.sharedRareCount.textContent = `${sharedRares.length} / ${s.sharedRareCount} phrases`;
    if (ui.rarePhraseCount) ui.rarePhraseCount.textContent = `${rarePhrases.length} / ${s.ultraRareCount} phrases`;

    const errors = [];
    if (commonPhrases.length < neededCommon) {
        errors.push(`at least ${neededCommon} common phrases`);
    }
    if (mode === 'phrase' && s.sharedRaresEnabled && sharedRares.length < s.sharedRareCount) {
        errors.push(`at least ${s.sharedRareCount} shared rare phrases`);
    }
    if (mode === 'phrase' && s.ultraRaresEnabled && rarePhrases.length < s.ultraRareCount) {
        errors.push(`at least ${s.ultraRareCount} ultra rare phrases`);
    }

    if (ui.createGameBtn) ui.createGameBtn.disabled = errors.length > 0;
    if (ui.errorMessage) {
        ui.errorMessage.textContent = errors.length > 0 ? `Need ${errors.join(', ')}.` : '';
    }
    if (errors.length === 0 && ui.setLoadWarning && !ui.setLoadWarning.classList.contains('hidden')) {
        ui.setLoadWarning.classList.add('hidden');
        ui.setLoadWarning.innerHTML = '';
    }
}

export async function createNewGame() {
    if (!state.currentUser) {
        state.isRegisterMode = false;
        openAuthModal(false, "You must be logged in to create a game.");
        return;
    }

    const isClassic = state.gameMode === 'classic';
    const isSocial = state.gameMode === 'social';
    const isPhrase = !isClassic && !isSocial;
    const settings = readCreateSettings();
    const neededCommon = settings.gridSize * settings.gridSize;

    let commonPhrases = [];
    let sharedRaresRaw = [];
    let rarePhrasesRaw = [];

    if (!isSocial) {
        commonPhrases = getPhrasesFromInput();
        sharedRaresRaw = getSharedRaresFromInput();
        rarePhrasesRaw = getRarePhrasesFromInput();

        const invalidCommon = commonPhrases.length < neededCommon;
        const invalidShared = isPhrase && settings.sharedRaresEnabled && sharedRaresRaw.length < settings.sharedRareCount;
        const invalidUltra = isPhrase && settings.ultraRaresEnabled && rarePhrasesRaw.length < settings.ultraRareCount;

        if (invalidCommon || invalidShared || invalidUltra) {
            updatePhraseCount();
            showMessage("Invalid Phrases", ui.errorMessage?.textContent || "Please check your phrase counts.");
            return;
        }
    }
    
    showView('loading');

    let rarePhrases = [];
    if (isPhrase && settings.ultraRaresEnabled) {
        const selectedRare = shuffleArray(rarePhrasesRaw).slice(0, settings.ultraRareCount);
        rarePhrases = selectedRare.map(phrase => ({
            text: phrase,
            claimedBy: null,
            claimedByName: null,
            state: 'draft',
            playerStates: {}
        }));
    }

    let sharedRares = [];
    if (isPhrase && settings.sharedRaresEnabled) {
        const selectedShared = shuffleArray(sharedRaresRaw).slice(0, settings.sharedRareCount);
        sharedRares = selectedShared.map(phrase => ({
            text: phrase,
            claimedBy: {},
            playerStates: {}
        }));
    }

    const creatorId = state.currentUser ? state.currentUser.uid : 'guest';
    
    const gameData = {
        creatorId: creatorId,
        createdAt: serverTimestamp(),
        mode: state.gameMode,
        settings: settings,
        winner: null,
        managers: [creatorId]
    };

    if (isSocial) {
        gameData.phase = 'drafting';
        gameData.votingEnabled = settings.juryEnabled;
    } else {
        gameData.allPhrases = commonPhrases;
        gameData.allRarePhrases = rarePhrasesRaw;
        gameData.allSharedRares = sharedRaresRaw;
        gameData.rarePhrases = rarePhrases;
        gameData.sharedRares = sharedRares;
        if (isPhrase) {
            gameData.votingEnabled = settings.juryEnabled;
            gameData.phase = 'active'; // Skip drafting for phrase mode, go straight to active!
        }
    }

    if (isClassic) {
        gameData.remainingItems = shuffleArray(commonPhrases);
        gameData.drawnItems = [];
    }

    try {
        const gameDocRef = await addDoc(collection(db, "activeGames"), gameData);

        // Save/refresh this phrase set independently in the user's Recent Sets
        if (!isSocial) {
            saveRecentPhraseSet({
                type: state.gameMode,
                phrases: commonPhrases,
                sharedRares: sharedRaresRaw,
                ultraRares: rarePhrasesRaw,
                gridSize: settings.gridSize,
                name: ui.phraseSetNameInput?.value || ''
            }).catch(() => {});
        }

        state.gameId = gameDocRef.id;
        const newUrl = `${window.location.origin}${window.location.pathname}?game=${state.gameId}`;
        window.history.pushState({ path: newUrl }, '', newUrl);
        
        ui.gameLinkInput.value = newUrl;
        showView('link');

    } catch (error) {
        console.error("Error creating game:", error);
        showMessage("Error", "There was an error creating your game.");
        showView('create');
    }
}

export function copyGameLink() {
    ui.gameLinkInput.select();
    document.execCommand('copy');
    ui.copyLinkBtn.textContent = 'Copied!';
    setTimeout(() => { ui.copyLinkBtn.textContent = 'Copy'; }, 2000);
}

export function copyGameId() {
    if (!state.gameId) return;
    navigator.clipboard.writeText(state.gameId).then(() => {
        if (ui.copyGameIdBtn) {
            ui.copyGameIdBtn.textContent = 'Copied!';
            setTimeout(() => { ui.copyGameIdBtn.textContent = 'Copy'; }, 2000);
        }
        showToast("Game ID copied to clipboard!", "info", 2000);
    });
}

export async function joinGame(pName, pId) {
    clearGameListeners();
    resetGameUI();
    pendingCellToggles = [];
    isFlushingToggles = false;
    localCardCache = null;
    localMarkedCache = null;
    state.activeClaims = [];
    state.currentPlayers = [];
    state.currentGameData = null;
    state.playerId = pId;
    showView('loading');
    
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        let gameDoc = await getDoc(gameRef);

        if (!gameDoc.exists()) {
            const pastGameRef = doc(db, "pastGames", state.gameId);
            gameDoc = await getDoc(pastGameRef);
            
            if (!gameDoc.exists()) {
                state.gameId = null;
                window.history.pushState({}, '', window.location.pathname);
                navigate('home');
                showMessage("Game Not Found", "The game link is broken or doesn't exist.");
                return;
            }
        }

        const gameData = gameDoc.data();
        state.currentGameData = gameData; // Ensure we store it

        // Check if the player is banned
        if (gameData.bannedPlayers && gameData.bannedPlayers[state.playerId]) {
            const banInfo = gameData.bannedPlayers[state.playerId];
            let isBanActive = true;
            
            if (!banInfo.isPermanent && banInfo.expiresAt) {
                // Support both Firestore Timestamps and raw ms timestamps
                const expiryDate = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
                if (new Date() > expiryDate) {
                    isBanActive = false; // Ban expired
                }
            }
            
            if (isBanActive) {
                let msg = banInfo.isPermanent 
                    ? "You have been permanently banned from this game."
                    : "You have been banned from this game.";
                
                if (banInfo.reason) {
                    msg += `<br><br><span class="text-sm font-semibold text-gray-400">Reason:</span><br><span class="text-base text-gray-200">${banInfo.reason}</span>`;
                }
                
                if (!banInfo.isPermanent && banInfo.expiresAt) {
                    const expiryDate = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
                    msg += `<br><br><span class="text-sm font-semibold text-gray-400">Expires:</span><br><span class="text-base text-gray-200">${expiryDate.toLocaleString()}</span>`;
                }
                
                showMessage("Access Denied", msg);
                
                if (state.currentUser) {
                    const userDocRef = doc(db, "users", state.currentUser.uid);
                    await updateDoc(userDocRef, {
                        activeGames: arrayRemove(state.gameId)
                    });
                }
                
                state.gameId = null;
                window.history.pushState({}, '', window.location.pathname);
                navigate('home');
                return;
            }
        }

        // Check if the game is already over
        if (gameData.winner) {
            showMessage("Game Over", `This game has already been won by ${gameData.winner}.`);
            
            // Clean up the active game from the user's list
            if (state.currentUser) {
                const userDocRef = doc(db, "users", state.currentUser.uid);
                await updateDoc(userDocRef, {
                    activeGames: arrayRemove(state.gameId)
                });
            }
            
            // Go back to the home screen
            state.gameId = null;
            window.history.pushState({}, '', window.location.pathname);
            navigate('home');
            return; // Stop the join process
        }

        configureBoardLayout(gameData);
        listenForGameUpdates(state.gameId);
        listenForPlayerUpdates(state.gameId);
        
        ui.playerNameDisplay.textContent = pName;
        ui.gameIdDisplay.textContent = state.gameId;

        const playerRef = doc(db, `activeGames/${state.gameId}/players`, state.playerId);
        const playerDoc = await getDoc(playerRef);
        const settings = getGameSettings(gameData);
        const gridSize = settings.gridSize;
        const initialMarkedCells = Array(gridSize).fill("F".repeat(gridSize));

        if (gameData.mode === 'social') {
            if (playerDoc.exists()) {
                await updateDoc(playerRef, { playerName: pName, lastSeen: serverTimestamp() });
            } else {
                await setDoc(playerRef, {
                    playerName: pName,
                    customBoard: null,
                    markedCells: initialMarkedCells,
                    isReady: false,
                    score: 0,
                    lastSeen: serverTimestamp()
                });
            }
            import('./social.js').then(s => s.initSocialGameFlow(gameData, playerDoc.exists() ? playerDoc.data() : null));
        } else {
            if (playerDoc.exists()) {
                await updateDoc(playerRef, { playerName: pName, lastSeen: serverTimestamp() });
                if (gameData.mode === 'phrase' && settings.juryEnabled) {
                    import('./social.js').then(s => s.initSocialGameFlow(gameData, playerDoc.data()));
                } else {
                    localCardCache = JSON.parse(playerDoc.data().card);
                    localMarkedCache = playerDoc.data().markedCells;
                    renderBingoCard(localCardCache, localMarkedCache, toggleCell, gameData);
                    showView('board');
                }
            } else {
                const newCard = generateBingoCard(gameData.allPhrases, gridSize);
                
                if (gameData.mode === 'phrase' && settings.juryEnabled) {
                    let index = 0;
                    const customBoard = [];
                    for (let row = 0; row < gridSize; row++) {
                        for (let col = 0; col < gridSize; col++) {
                            customBoard.push({
                                id: `sq_${index++}`,
                                text: newCard[row][col],
                                state: 'draft',
                                row,
                                col
                            });
                        }
                    }
                    const newPlayerData = {
                        playerName: pName,
                        customBoard: customBoard,
                        markedCells: initialMarkedCells,
                        isReady: true,
                        score: 0,
                        lastSeen: serverTimestamp()
                    };
                    await setDoc(playerRef, newPlayerData);
                    
                    import('./social.js').then(s => s.initSocialGameFlow(gameData, newPlayerData));
                } else {
                    await setDoc(playerRef, {
                        playerName: pName,
                        card: JSON.stringify(newCard),
                        markedCells: initialMarkedCells,
                        score: 0,
                        lastSeen: serverTimestamp()
                    });
                    localCardCache = newCard;
                    localMarkedCache = initialMarkedCells;
                    renderBingoCard(newCard, initialMarkedCells, toggleCell, gameData);
                    showView('board');
                }
            }
        }

        startPresenceHeartbeat(state.gameId, state.playerId);

        if (state.currentUser) {
            const userDocRef = doc(db, "users", state.currentUser.uid);
            await updateDoc(userDocRef, { activeGames: arrayUnion(state.gameId) });
        }
        
        } catch (error) {
        console.error("Error joining game:", error);
        state.gameId = null;
        window.history.pushState({}, '', window.location.pathname);
        navigate('home');
    }
}

export function generateBingoCard(phrases, gridSize = 5) {
    const total = gridSize * gridSize;
    const cardPhrases = shuffleArray(phrases).slice(0, total);
    const card = [];
    for (let i = 0; i < gridSize; i++) {
        card.push(cardPhrases.slice(i * gridSize, i * gridSize + gridSize));
    }
    return card;
}

export function calculateScore(markedCells, settings = null) {
    if (!Array.isArray(markedCells) || markedCells.length === 0) return 0;
    const gridSize = settings?.gridSize || markedCells.length;
    const normalPoints = settings && !isScoreEnabled(settings)
        ? 0
        : (settings?.normalPoints !== undefined ? settings.normalPoints : 100);
    if (normalPoints <= 0) return 0;
    const adjBonus = Math.round(normalPoints * 0.5);

    let markedCount = 0;
    let connectionCount = 0;
    for (let r = 0; r < gridSize; r++) {
        for (let c = 0; c < gridSize; c++) {
            if (markedCells[r] && markedCells[r][c] === 'T') {
                markedCount++;
                if (c < gridSize - 1 && markedCells[r][c + 1] === 'T') connectionCount++;
                if (r < gridSize - 1 && markedCells[r + 1] && markedCells[r + 1][c] === 'T') connectionCount++;
            }
        }
    }
    return (markedCount * normalPoints) + (connectionCount * adjBonus);
}

export async function toggleCell(row, col) {
    if (!state.gameId || !state.playerId) return;
    if (state.currentGameData && state.currentGameData.winner) {
        showMessage("Game Over", "This game has already ended.");
        return;
    }

    // Queue this toggle so rapid clicks never collide or get dropped
    const existingIdx = pendingCellToggles.findIndex(t => t.row === row && t.col === col);
    if (existingIdx !== -1) {
        // Clicking the same cell twice before flush cancels out
        pendingCellToggles.splice(existingIdx, 1);
    } else {
        pendingCellToggles.push({ row, col });
    }

    // Optimistic local cache update so rapid clicks reflect immediately
    if (localMarkedCache && localCardCache) {
        const updated = [...localMarkedCache];
        const rowArr = updated[row].split('');
        rowArr[col] = rowArr[col] === 'T' ? 'F' : 'T';
        updated[row] = rowArr.join('');
        localMarkedCache = updated;
        renderBingoCard(localCardCache, localMarkedCache, toggleCell, state.currentGameData);
    }

    if (isFlushingToggles) return;
    isFlushingToggles = true;
    const activeGameId = state.gameId;

    try {
        while (pendingCellToggles.length > 0 && state.gameId === activeGameId) {
            const batch = pendingCellToggles.splice(0, pendingCellToggles.length);
            const playerRef = doc(db, `activeGames/${activeGameId}/players`, state.playerId);
            const gameRef = doc(db, "activeGames", activeGameId);

            await runTransaction(db, async (transaction) => {
                const playerDoc = await transaction.get(playerRef);
                const gameDoc = await transaction.get(gameRef);
                if (!gameDoc.exists()) throw { title: "Game Over", message: "This game has already ended." };
                const gameData = gameDoc.data();
                if (gameData.winner) throw { title: "Game Over", message: "This game has already ended." };
                if (!playerDoc.exists()) throw { title: "Error", message: "You are no longer in this game." };

                const card = JSON.parse(playerDoc.data().card);
                const oldMarkedCells = playerDoc.data().markedCells;
                let markedCells = [...oldMarkedCells];

                for (const { row: r, col: c } of batch) {
                    const phrase = card[r][c];
                    const isCurrentlyMarked = markedCells[r][c] === 'T';
                    if (gameData.mode === 'classic' && !isCurrentlyMarked) {
                        if (!gameData.drawnItems || !gameData.drawnItems.includes(phrase)) {
                            throw { title: "Invalid Move", message: "Tile has not been drawn yet!" };
                        }
                    }
                    const rowArr = markedCells[r].split('');
                    rowArr[c] = isCurrentlyMarked ? 'F' : 'T';
                    markedCells[r] = rowArr.join('');
                }

                const gameSettings = getGameSettings(gameData);
                const oldBoardScore = calculateScore(oldMarkedCells, gameSettings);
                const newBoardScore = calculateScore(markedCells, gameSettings);
                const scoreDelta = newBoardScore - oldBoardScore;
                const currentTotalScore = playerDoc.data().score || 0;

                const updatePayload = { markedCells };
                if (isScoreEnabled(gameSettings)) {
                    updatePayload.score = Math.max(0, currentTotalScore + scoreDelta);
                }
                transaction.update(playerRef, updatePayload);
            });
        }
    } catch (error) {
        console.error("Error updating cell:", error);
        pendingCellToggles = [];
        if (error && error.title && error.message) {
            showMessage(error.title, error.message);
        } else if (typeof error === 'string') {
            showMessage("Invalid Move", error);
        } else {
            showMessage("Sync Error", "Could not save your last move.");
        }

        // Resync from server state
        if (state.playerId && state.gameId === activeGameId) {
            const playerRef = doc(db, `activeGames/${activeGameId}/players`, state.playerId);
            getDoc(playerRef).then(pDoc => {
                if (pDoc.exists() && pDoc.data().card) {
                    localCardCache = JSON.parse(pDoc.data().card);
                    localMarkedCache = pDoc.data().markedCells;
                    renderBingoCard(localCardCache, localMarkedCache, toggleCell, state.currentGameData);
                }
            }).catch(() => {});
        }
    } finally {
        isFlushingToggles = false;
    }
}

export async function playAgainRematch() {
    const oldGameId = state.lastCompletedGameId || state.gameId;
    const oldGameData = state.lastCompletedGameData || state.currentGameData;

    if (!oldGameId || !oldGameData || !state.currentUser) {
        ui.winnerModal?.classList.add('hidden');
        navigate('home');
        return;
    }

    const playAgainBtn = document.querySelector('[data-action="play-again"]');
    if (playAgainBtn) {
        playAgainBtn.disabled = true;
        playAgainBtn.textContent = 'Starting rematch...';
    }

    try {
        // Wait briefly for claimBingo backend to finish archiving to pastGames if clicked immediately
        const pastGameRef = doc(db, "pastGames", oldGameId);
        let pastSnap = await getDoc(pastGameRef);
        for (let attempt = 0; attempt < 6 && !pastSnap.exists(); attempt++) {
            await new Promise(r => setTimeout(r, 500));
            pastSnap = await getDoc(pastGameRef);
        }

        // Check if another player already created the rematch
        if (pastSnap.exists() && pastSnap.data().rematchGameId) {
            const rematchId = pastSnap.data().rematchGameId;
            ui.winnerModal?.classList.add('hidden');
            state.gameId = rematchId;
            const newUrl = `${window.location.origin}${window.location.pathname}?game=${rematchId}`;
            window.history.pushState({ path: newUrl }, '', newUrl);
            await joinGame(state.currentUser.displayName, state.currentUser.uid);
            return;
        }

        // Build fresh rematch game with the same mode, settings & phrase set
        const mode = oldGameData.mode || 'phrase';
        const oldSettings = getGameSettings(oldGameData);
        const rematchData = {
            creatorId: oldGameData.creatorId || state.currentUser.uid,
            createdAt: serverTimestamp(),
            mode,
            settings: oldSettings,
            winner: null,
            managers: (oldGameData.managers && oldGameData.managers.length > 0)
                ? oldGameData.managers
                : [state.currentUser.uid]
        };

        if (mode === 'social') {
            rematchData.phase = 'drafting';
            rematchData.votingEnabled = oldSettings.juryEnabled;
        } else {
            const phrases = oldGameData.allPhrases || [];
            rematchData.allPhrases = phrases;
            if (mode === 'classic') {
                rematchData.rarePhrases = [];
                rematchData.sharedRares = [];
                rematchData.remainingItems = shuffleArray(phrases);
                rematchData.drawnItems = [];
            } else {
                const prevUltraTexts = (oldGameData.rarePhrases || []).map(rp => rp.text);
                const ultraPool = Array.isArray(oldGameData.allRarePhrases) && oldGameData.allRarePhrases.length > 0
                    ? oldGameData.allRarePhrases
                    : prevUltraTexts;
                const nextUltraTexts = oldSettings.ultraRaresEnabled
                    ? pickFreshRareSubset(ultraPool, oldSettings.ultraRareCount, prevUltraTexts)
                    : [];

                const prevSharedTexts = (oldGameData.sharedRares || []).map(sr => sr.text);
                const sharedPool = Array.isArray(oldGameData.allSharedRares) && oldGameData.allSharedRares.length > 0
                    ? oldGameData.allSharedRares
                    : prevSharedTexts;
                const nextSharedTexts = oldSettings.sharedRaresEnabled
                    ? pickFreshRareSubset(sharedPool, oldSettings.sharedRareCount, prevSharedTexts)
                    : [];

                rematchData.allRarePhrases = ultraPool;
                rematchData.allSharedRares = sharedPool;
                rematchData.rarePhrases = nextUltraTexts.map(text => ({
                    text,
                    claimedBy: null,
                    claimedByName: null,
                    state: 'draft',
                    playerStates: {}
                }));
                rematchData.sharedRares = nextSharedTexts.map(text => ({
                    text,
                    claimedBy: {},
                    playerStates: {}
                }));
                rematchData.votingEnabled = oldSettings.juryEnabled;
                rematchData.phase = 'active';
            }
        }

        const newGameRef = doc(collection(db, "activeGames"));
        let targetRematchId = newGameRef.id;

        if (pastSnap.exists()) {
            // Coordinate via transaction on pastGames so two players clicking Play Again land in the same room
            targetRematchId = await runTransaction(db, async (transaction) => {
                const freshPast = await transaction.get(pastGameRef);
                if (freshPast.exists() && freshPast.data().rematchGameId) {
                    return freshPast.data().rematchGameId;
                }
                transaction.set(newGameRef, rematchData);
                transaction.update(pastGameRef, { rematchGameId: newGameRef.id });
                return newGameRef.id;
            });
        } else {
            await setDoc(newGameRef, rematchData);
        }

        ui.winnerModal?.classList.add('hidden');
        state.gameId = targetRematchId;
        const newUrl = `${window.location.origin}${window.location.pathname}?game=${targetRematchId}`;
        window.history.pushState({ path: newUrl }, '', newUrl);
        await joinGame(state.currentUser.displayName, state.currentUser.uid);
    } catch (error) {
        console.error("Error creating rematch:", error);
        ui.winnerModal?.classList.add('hidden');
        showMessage("Rematch Error", "Could not start a rematch automatically. Returning Home.");
        navigate('home');
    }
}

export async function checkBingo() {
    const gameRef = doc(db, "activeGames", state.gameId);
    
    // Check if the game is already over before proceeding
    const initialGameDoc = await getDoc(gameRef);
    if (!initialGameDoc.exists() || initialGameDoc.data().winner) {
        showMessage("Game Over", "This game has already ended!");
        return;
    }

    // Disable the button to prevent double-clicks/spamming
    if (ui.bingoBtn) {
        ui.bingoBtn.disabled = true;
        ui.bingoBtn.classList.add('opacity-50', 'cursor-not-allowed');
    }

    const playerRef = doc(db, `activeGames/${state.gameId}/players`, state.playerId);
    const playerDoc = await getDoc(playerRef);
    
    if (!playerDoc.exists()) {
        if (ui.bingoBtn) {
            ui.bingoBtn.disabled = false;
            ui.bingoBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
        return;
    }

    const playerData = playerDoc.data();
    const markedCells = playerData.markedCells;
    const settings = getGameSettings(initialGameDoc.data());
    const gridSize = settings.gridSize;
    const fullRow = "T".repeat(gridSize);
    let hasBingo = false;

    if (Array.isArray(markedCells) && markedCells.length === gridSize) {
        for (let i = 0; i < gridSize; i++) {
            if (markedCells[i] === fullRow || markedCells.every(row => row && row[i] === 'T')) {
                hasBingo = true;
                break;
            }
        }
        if (!hasBingo) {
            if (markedCells.every((r, i) => r && r[i] === 'T') || markedCells.every((r, i) => r && r[(gridSize - 1) - i] === 'T')) {
                 hasBingo = true;
            }
        }
    }
    
    if (hasBingo) {
        // ===================================
        // NEW SECURE BACKEND CALL
        // ===================================
        try {
            if (ui.bingoBtn) ui.bingoBtn.textContent = "Verifying...";
            
            const claimBingo = httpsCallable(functions, 'claimBingo');
            await claimBingo({ gameId: state.gameId });
            
            // Note: The UI will automatically update via the onSnapshot listener 
            // when the backend sets the winner!
        } catch (error) {
            console.error("Backend error declaring winner:", error);
            showMessage("Error", error.message || "Could not record your Bingo securely.");
            if (ui.bingoBtn) {
                ui.bingoBtn.disabled = false;
                ui.bingoBtn.classList.remove('opacity-50', 'cursor-not-allowed');
                ui.bingoBtn.textContent = "BINGO!";
            }
        }
    } else {
        // Re-enable the button if it wasn't a valid bingo
        if (ui.bingoBtn) {
            ui.bingoBtn.disabled = false;
            ui.bingoBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
        showMessage("Not a Bingo!", `You don't have a valid ${gridSize}-in-a-row.`);
    }
}

export function startPresenceHeartbeat(gameId, playerId) {
    const sendBeat = () => {
        if (state.gameId !== gameId || state.playerId !== playerId || state.currentGameData?.winner) return;
        const playerRef = doc(db, `activeGames/${gameId}/players`, playerId);
        updateDoc(playerRef, { lastSeen: serverTimestamp() }).catch(() => {});
    };

    const intervalId = setInterval(sendBeat, 20000);
    const onVisChange = () => {
        if (!document.hidden) sendBeat();
    };
    document.addEventListener('visibilitychange', onVisChange);

    registerListener('heartbeat', () => {
        clearInterval(intervalId);
        document.removeEventListener('visibilitychange', onVisChange);
    });
}

export function listenForLeaderboardUpdates() {
    clearListener('leaderboard');
    if (!ui.leaderboard) return;
    if (!state.currentUser) {
        state.friendsData = [];
        renderLeaderboard();
        return;
    }
    renderLeaderboard();
    import('./friends.js').then(f => {
        f.refreshFriendsData().then(() => renderLeaderboard());
    });
}

export function renderLeaderboard() {
    if (!ui.leaderboard) return;
    ui.leaderboard.innerHTML = '';

    if (!state.currentUser) {
        ui.leaderboard.innerHTML = '<p class="text-gray-400 text-center py-6">Log in to view the leaderboard.</p>';
        return;
    }

    const currentUserId = state.currentUser.uid;
    const myStats = state.currentUser.stats || {};
    const playerMap = new Map();

    playerMap.set(currentUserId, {
        id: currentUserId,
        displayName: state.currentUser.displayName || 'You',
        wins: Number(myStats.gamesWon) || 0,
        gamesPlayed: Number(myStats.gamesPlayed) || 0
    });

    (state.friendsData || []).forEach(friend => {
        if (!friend || !friend.id || playerMap.has(friend.id)) return;
        const fStats = friend.stats || {};
        playerMap.set(friend.id, {
            id: friend.id,
            displayName: friend.displayName || 'Player',
            wins: Number(fStats.gamesWon) || 0,
            gamesPlayed: Number(fStats.gamesPlayed) || 0
        });
    });

    const players = Array.from(playerMap.values());
    const friendsList = Array.isArray(state.friendsList) ? state.friendsList : [];

    // Tie-break: most wins -> most games played -> alphabetical
    players.sort((a, b) => {
        if (b.wins !== a.wins) return b.wins - a.wins;
        if (b.gamesPlayed !== a.gamesPlayed) return b.gamesPlayed - a.gamesPlayed;
        return (a.displayName || '').localeCompare(b.displayName || '', undefined, { sensitivity: 'base' });
    });

    const fragment = document.createDocumentFragment();
    players.forEach((player, idx) => {
        const isMe = player.id === currentUserId;
        const entry = document.createElement('div');
        entry.className = isMe
            ? 'leaderboard-entry items-center bg-blue-900/50 border border-blue-500/70 cursor-pointer hover:bg-blue-900/70'
            : 'leaderboard-entry items-center cursor-pointer hover:bg-gray-700/70';

        entry.onclick = () => {
            import('./profile.js').then(m => m.openProfileModal(player.id));
        };

        const left = document.createElement('div');
        left.className = 'flex items-center gap-2 min-w-0';

        const rankEl = document.createElement('span');
        rankEl.className = 'text-xs font-mono text-gray-400 w-6 shrink-0';
        const medals = ['🥇', '🥈', '🥉'];
        rankEl.textContent = (idx < 3 && player.wins > 0) ? medals[idx] : `#${idx + 1}`;
        left.appendChild(rankEl);

        const nameEl = document.createElement('span');
        nameEl.dir = 'auto';
        nameEl.className = isMe ? 'font-bold text-white truncate' : 'text-gray-200 truncate';
        nameEl.textContent = player.displayName;
        left.appendChild(nameEl);

        if (isMe) {
            const youBadge = document.createElement('span');
            youBadge.className = 'text-[10px] bg-blue-600 text-white font-bold px-1.5 py-0.5 rounded shrink-0';
            youBadge.textContent = 'You';
            left.appendChild(youBadge);
        }

        const right = document.createElement('div');
        right.className = 'text-right shrink-0 ml-2';

        const winsEl = document.createElement('span');
        winsEl.className = isMe ? 'font-bold text-amber-300 font-mono text-sm' : 'font-semibold text-blue-300 font-mono text-sm';
        winsEl.textContent = `${player.wins} ${player.wins === 1 ? 'win' : 'wins'}`;
        right.appendChild(winsEl);

        const playedEl = document.createElement('span');
        playedEl.className = 'block text-[10px] text-gray-400';
        playedEl.textContent = `${player.gamesPlayed} played`;
        right.appendChild(playedEl);

        entry.appendChild(left);
        entry.appendChild(right);
        fragment.appendChild(entry);
    });

    if (friendsList.length === 0) {
        const hint = document.createElement('p');
        hint.className = 'text-xs text-gray-400 text-center pt-3';
        hint.textContent = 'Add friends in the Friends tab to compete on the leaderboard!';
        fragment.appendChild(hint);
    }

    ui.leaderboard.appendChild(fragment);
}

export function loadPhraseSetIntoCreateForm(set) {
    if (!set || !ui.phrasesInput) return;
    const settings = readCreateSettings();
    const needed = settings.gridSize * settings.gridSize;
    const phrases = Array.isArray(set.phrases) ? set.phrases : [];
    const shared = Array.isArray(set.sharedRares) ? set.sharedRares : [];
    const ultra = Array.isArray(set.ultraRares) ? set.ultraRares : [];

    ui.phrasesInput.value = phrases.join('\n');
    if (ui.phraseSetNameInput) {
        ui.phraseSetNameInput.value = set.name || '';
    }
    if (ui.sharedRaresInput) {
        ui.sharedRaresInput.value = shared.join('\n');
    }
    if (ui.rarePhrasesInput) {
        ui.rarePhrasesInput.value = ultra.join('\n');
    }

    updatePhraseCount();

    const warnings = [];
    const count = phrases.length;
    const bestFit = getLargestFittingGrid(count);

    if (count < needed) {
        warnings.push(`This set has <strong>${count}</strong> phrases, but <strong>${settings.gridSize}×${settings.gridSize}</strong> requires at least <strong>${needed}</strong>. Add <strong>${needed - count}</strong> more phrase${needed - count === 1 ? '' : 's'} or switch grid size.`);
    }

    if (state.gameMode === 'phrase') {
        if (settings.sharedRaresEnabled && shared.length < settings.sharedRareCount) {
            warnings.push(`Shared Rares loaded: ${shared.length}/${settings.sharedRareCount} (add ${settings.sharedRareCount - shared.length} more).`);
        }
        if (settings.ultraRaresEnabled && ultra.length < settings.ultraRareCount) {
            warnings.push(`Ultra Rares loaded: ${ultra.length}/${settings.ultraRareCount} (add ${settings.ultraRareCount - ultra.length} more).`);
        }
    }

    if (ui.setLoadWarning) {
        if (warnings.length === 0) {
            ui.setLoadWarning.classList.add('hidden');
            ui.setLoadWarning.innerHTML = '';
            showToast(`Loaded set (${count} phrases).`, 'success', 2500);
        } else {
            ui.setLoadWarning.innerHTML = '';
            const msgDiv = document.createElement('div');
            msgDiv.className = 'space-y-1';
            msgDiv.innerHTML = warnings.map(w => `<p>⚠️ ${w}</p>`).join('');
            ui.setLoadWarning.appendChild(msgDiv);

            const btnRow = document.createElement('div');
            btnRow.className = 'flex flex-wrap items-center gap-2 mt-2.5';

            if (count < needed && bestFit && bestFit !== settings.gridSize) {
                const resizeBtn = document.createElement('button');
                resizeBtn.type = 'button';
                resizeBtn.className = 'bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold py-1 px-3 rounded transition';
                resizeBtn.textContent = `Switch Grid to ${bestFit}×${bestFit}`;
                resizeBtn.onclick = () => {
                    if (ui.settingGridSize) {
                        ui.settingGridSize.value = String(bestFit);
                        onCreateSettingsChanged('setting-grid-size');
                    }
                    ui.setLoadWarning.classList.add('hidden');
                    showToast(`Grid resized to ${bestFit}×${bestFit}.`, 'info', 2500);
                };
                btnRow.appendChild(resizeBtn);
            }

            const dismissBtn = document.createElement('button');
            dismissBtn.type = 'button';
            dismissBtn.className = 'bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs font-semibold py-1 px-3 rounded transition';
            dismissBtn.textContent = 'Dismiss (I\'ll add more)';
            dismissBtn.onclick = () => {
                ui.setLoadWarning.classList.add('hidden');
            };
            btnRow.appendChild(dismissBtn);

            ui.setLoadWarning.appendChild(btnRow);
            ui.setLoadWarning.classList.remove('hidden');
        }
    }

    // On mobile, switch from Recent Sets tab straight back to Phrases so loaded phrases & warnings are visible immediately
    if (window.matchMedia('(max-width: 1023px)').matches) {
        setMobileViewTab('create', 'phrases');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function listenForRecentGames() {
    renderCreateRecentPhraseSets({ onUseSet: loadPhraseSetIntoCreateForm });
}

export function listenForGameUpdates(id) {
    registerListener('game', onSnapshot(doc(db, "activeGames", id), (gameSnapshot) => {
        if (state.gameId !== id) return; // Ignore updates if we have left this game
        
        const gameData = gameSnapshot.data();
        if (!gameData) return;
        state.currentGameData = gameData;
        
        // Mid-game ban enforcement (for kicks disguised as bans, or live bans)
        if (!gameSnapshot.metadata.fromCache && gameData.bannedPlayers && gameData.bannedPlayers[state.playerId]) {
            const banInfo = gameData.bannedPlayers[state.playerId];
            let isBanActive = true;
            if (!banInfo.isPermanent && banInfo.expiresAt) {
                const expiryDate = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
                if (new Date() > expiryDate) isBanActive = false;
            }
            
            if (isBanActive) {
                let customMessage = banInfo.isPermanent 
                    ? "You have been permanently banned from this game."
                    : "You have been banned from this game.";
                
                if (banInfo.reason) {
                    customMessage += `<br><br><span class="text-sm font-semibold text-gray-400">Reason:</span><br><span class="text-base text-gray-200">${banInfo.reason}</span>`;
                }
                
                if (!banInfo.isPermanent && banInfo.expiresAt) {
                    const expiryDate = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
                    customMessage += `<br><br><span class="text-sm font-semibold text-gray-400">Expires:</span><br><span class="text-base text-gray-200">${expiryDate.toLocaleString()}</span>`;
                }
                handlePlayerRemoval('banned', customMessage);
                return;
            }
        }
        if (gameData.winner) {
            state.lastCompletedGameId = id;
            state.lastCompletedGameData = { ...gameData };
            if (!ui.winnerModal || ui.winnerModal.classList.contains('hidden')) {
                if (localCardCache && localMarkedCache) {
                    renderBingoCard(localCardCache, localMarkedCache, toggleCell, gameData);
                } else {
                    const me = state.currentPlayers?.find(p => p.id === state.playerId);
                    if (me && me.customBoard) {
                        import('./social.js').then(s => s.renderSocialBoard(me));
                    }
                }
                celebrateWin();
                renderWinnerModal(gameData);
            }
            if (state.unsubscribe.players) {
                state.unsubscribe.players();
                state.unsubscribe.players = null;
            }
        }
        
        const gameSettings = getGameSettings(gameData);
        if (gameData.mode === 'social') {
            const playerRef = doc(db, `activeGames/${id}/players`, state.playerId);
            getDoc(playerRef).then(pDoc => {
                if (pDoc.exists()) {
                    import('./social.js').then(s => s.initSocialGameFlow(gameData, pDoc.data()));
                }
            });
        } else if (gameData.mode === 'classic') {
            configureBoardLayout(gameData);
            renderCallerUI(gameData, state.playerId);
            // Re-render bingo card to reflect potentially newly drawn items
            if (localCardCache && localMarkedCache) {
                renderBingoCard(localCardCache, localMarkedCache, toggleCell, gameData);
            } else {
                const playerRef = doc(db, `activeGames/${id}/players`, state.playerId);
                getDoc(playerRef).then(pDoc => {
                    if (pDoc.exists() && pDoc.data().card) {
                        localCardCache = JSON.parse(pDoc.data().card);
                        localMarkedCache = pDoc.data().markedCells;
                        renderBingoCard(localCardCache, localMarkedCache, toggleCell, gameData);
                    }
                });
            }
        } else if (gameData.mode === 'phrase') {
            import('./jury.js').then(j => {
                if (gameSettings.sharedRaresEnabled && Array.isArray(gameData.sharedRares)) {
                    const onClaimShared = gameSettings.juryEnabled
                        ? (idx) => j.openEvidenceModal(idx, true, 'shared')
                        : (idx) => claimRarePhrase(idx, 'shared');
                    const onUnclaimShared = gameSettings.juryEnabled
                        ? null
                        : (idx) => unclaimRarePhrase(idx, 'shared');
                    renderSharedRares(gameData.sharedRares, state.playerId, onClaimShared, onUnclaimShared, gameSettings.juryEnabled);
                }
                if (gameSettings.ultraRaresEnabled && Array.isArray(gameData.rarePhrases)) {
                    const onClaimUltra = gameSettings.juryEnabled
                        ? (idx) => j.openEvidenceModal(idx, true, 'ultra')
                        : (idx) => claimRarePhrase(idx, 'ultra');
                    const onUnclaimUltra = gameSettings.juryEnabled
                        ? null
                        : (idx) => unclaimRarePhrase(idx, 'ultra');
                    renderRarePhrases(gameData.rarePhrases, state.playerId, onClaimUltra, onUnclaimUltra, gameSettings.juryEnabled);
                }
            });
        }
        
        // Re-render player progress & active claims to reflect potential manager promotions / rare updates / chat mutes
        if (state.currentPlayers && state.currentPlayers.length > 0) {
            renderPlayerProgress(state.currentPlayers, state.playerId, gameData);
        }
        if (state.activeClaims && state.activeClaims.length > 0) {
            renderActiveClaims([...state.activeClaims]);
        }
        import('./chat.js').then(c => c.refreshGameChatState());
    }));
}

export function handlePlayerRemoval(reason, customMessage = null) {
    import('./ui.js').then(uiModule => {
        const msg = customMessage || `You have been ${reason} from this game.`;
        const title = reason === 'banned' ? "Access Denied" : "Removed";
        uiModule.showMessage(title, msg);
        const backBtn = document.getElementById('back-to-home-btn');
        if (backBtn) {
            backBtn.click();
        } else {
            window.location.href = window.location.pathname;
        }
    });
}

export function listenForPlayerUpdates(id) {
    let lastMarkedCellsStr = null;
    let wasInGame = false;
    
    registerListener('players', onSnapshot(query(collection(db, `activeGames/${id}/players`)), (snapshot) => {
        if (state.gameId !== id) return; // Ignore updates if we have left this game
        
        const players = [];
        snapshot.forEach((playerDoc) => {
            players.push({ id: playerDoc.id, ...playerDoc.data() });
        });

        state.currentPlayers = players;
        renderPlayerProgress(players, state.playerId, state.currentGameData);
        
        // Re-render claims & rares to reflect updated jury sizes / 3-player steal eligibility
        if (state.activeClaims) {
            renderActiveClaims([...state.activeClaims]);
        }
        if (state.currentGameData && state.currentGameData.mode === 'phrase') {
            const gSettings = getGameSettings(state.currentGameData);
            if (gSettings.ultraRaresEnabled && Array.isArray(state.currentGameData.rarePhrases)) {
                import('./jury.js').then(j => {
                    const onClaimUltra = gSettings.juryEnabled
                        ? (idx) => j.openEvidenceModal(idx, true, 'ultra')
                        : (idx) => claimRarePhrase(idx, 'ultra');
                    const onUnclaimUltra = gSettings.juryEnabled
                        ? null
                        : (idx) => unclaimRarePhrase(idx, 'ultra');
                    renderRarePhrases(state.currentGameData.rarePhrases, state.playerId, onClaimUltra, onUnclaimUltra, gSettings.juryEnabled);
                });
            }
        }

        const currentPlayer = players.find(p => p.id === state.playerId);
        
        if (currentPlayer) {
            wasInGame = true;
        } else if (wasInGame && state.gameId === id) {
            if (snapshot.metadata.fromCache) return; // Prevent spurious kicks due to local cache

            let reason = 'kicked';
            let customMessage = null;
            
            if (state.currentGameData && state.currentGameData.bannedPlayers && state.currentGameData.bannedPlayers[state.playerId]) {
                const banInfo = state.currentGameData.bannedPlayers[state.playerId];
                let isBanActive = true;
                
                if (!banInfo.isPermanent && banInfo.expiresAt) {
                    const expiryDate = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
                    if (new Date() > expiryDate) isBanActive = false;
                }
                
                if (isBanActive) {
                    reason = 'banned';
                    customMessage = banInfo.isPermanent 
                        ? "You have been permanently banned from this game."
                        : "You have been banned from this game.";
                    
                    if (banInfo.reason) {
                        customMessage += `<br><br><span class="text-sm font-semibold text-gray-400">Reason:</span><br><span class="text-base text-gray-200">${banInfo.reason}</span>`;
                    }
                    
                    if (!banInfo.isPermanent && banInfo.expiresAt) {
                        const expiryDate = banInfo.expiresAt.toDate ? banInfo.expiresAt.toDate() : new Date(banInfo.expiresAt);
                        customMessage += `<br><br><span class="text-sm font-semibold text-gray-400">Expires:</span><br><span class="text-base text-gray-200">${expiryDate.toLocaleString()}</span>`;
                    }
                }
            }
            
            handlePlayerRemoval(reason, customMessage);
            return;
        }

        if (currentPlayer && state.currentGameData) {
            const curSettings = getGameSettings(state.currentGameData);
            const isCustomBoardMode = state.currentGameData.mode === 'social' || (state.currentGameData.mode === 'phrase' && curSettings.juryEnabled);
            
            if (!isCustomBoardMode) {
                const markedCellsData = currentPlayer.markedCells;
                if (markedCellsData && !isFlushingToggles && pendingCellToggles.length === 0) {
                    const currentMarkedCellsStr = markedCellsData.join('');
                    if (lastMarkedCellsStr !== currentMarkedCellsStr || !localCardCache) {
                        lastMarkedCellsStr = currentMarkedCellsStr;
                        localCardCache = JSON.parse(currentPlayer.card);
                        localMarkedCache = markedCellsData;
                        renderBingoCard(localCardCache, localMarkedCache, toggleCell, state.currentGameData);
                    }
                }
            } else if (state.currentGameData.phase === 'active') {
                import('./social.js').then(s => s.renderSocialBoard(currentPlayer));
                // Update lobby if in drafting phase
            } else if (state.currentGameData.phase === 'drafting') {
                const hasVetoes = currentPlayer.customBoard && currentPlayer.customBoard.some(sq => sq.state === 'vetoed');
                if (currentPlayer.isReady && !hasVetoes) {
                    import('./social.js').then(s => s.updateLobbyUI());
                } else {
                    import('./social.js').then(s => {
                        s.updateDraftLobbyBar();
                        if (hasVetoes && ui.draftGameView?.classList.contains('hidden')) {
                            s.renderDraftBoard(currentPlayer.customBoard);
                            showToast("⚠️ One of your squares was vetoed! Please rewrite the red-outlined square and resubmit.", "warning", 6500);
                        }
                    });
                }
            }
        }
    }));
}

export async function claimRarePhrase(index, rareTier = 'ultra') {
    try {
        const claimReq = httpsCallable(functions, 'claimRarePhrase');
        await claimReq({ gameId: state.gameId, index: index, rareTier });
    } catch (error) {
        console.error("Failed to claim rare phrase:", error);
        if (error.message && error.message.includes('already claimed')) {
             showMessage("Already Claimed", "You have already claimed this phrase.");
        } else {
             showMessage("Error", error.message || "Could not claim the phrase. Please try again.");
        }
    }
}

export async function unclaimRarePhrase(index, rareTier = 'ultra') {
    try {
        const unclaimReq = httpsCallable(functions, 'unclaimRarePhrase');
        await unclaimReq({ gameId: state.gameId, index: index, rareTier });
    } catch (error) {
        console.error("Failed to unclaim rare phrase:", error);
        showMessage("Error", error.message || "Could not unclaim the phrase. Please try again.");
    }
}

export function listenForUserUpdates(uid) {
    const userDocRef = doc(db, "users", uid);
    registerListener('gameUser', onSnapshot(userDocRef, (userDoc) => {
        if (userDoc.exists()) {
            const data = userDoc.data();
            if (state.currentUser) {
                state.currentUser = { ...state.currentUser, ...data };
                if (ui.userDisplayName && data.displayName) {
                    ui.userDisplayName.textContent = data.displayName;
                }
            }
            state.userPhraseSets = Array.isArray(data.phraseSets) ? data.phraseSets : [];
            migratePhraseSetsIfNeeded(uid, data);
            renderCreateRecentPhraseSets({ onUseSet: loadPhraseSetIntoCreateForm });
            renderLeaderboard();
            if (ui.draftGameView && !ui.draftGameView.classList.contains('hidden')) {
                import('./social.js').then(s => s.refreshDraftSavedSets());
            }
            renderActiveGamesList(data.activeGames || []);
        }
    }));
}

export async function drawNextItem() {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        await runTransaction(db, async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            if (!gameDoc.exists()) throw "Game not found";
            
            const gameData = gameDoc.data();
            if (!gameData.managers || !gameData.managers.includes(state.playerId)) throw "Not authorized";
            
            let remainingItems = gameData.remainingItems || [];
            let drawnItems = gameData.drawnItems || [];
            
            if (remainingItems.length === 0) throw "No more items to draw!";
            
            const nextItem = remainingItems.pop();
            drawnItems.push(nextItem);
            
            transaction.update(gameRef, {
                remainingItems,
                drawnItems
            });
        });
    } catch (error) {
        console.error("Error drawing item:", error);
        if (typeof error === 'string') showMessage("Error", error);
    }
}

export async function unbanPlayer(targetPlayerId) {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        
        await runTransaction(db, async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            if (!gameDoc.exists()) throw "Game not found";
            
            const gameData = gameDoc.data();
            if (!gameData.managers || !gameData.managers.includes(state.playerId)) throw "Not authorized";
            
            const bannedPlayers = gameData.bannedPlayers || {};
            if (bannedPlayers[targetPlayerId]) {
                delete bannedPlayers[targetPlayerId];
                transaction.update(gameRef, { bannedPlayers });
            }
        });
        
        showMessage("Success", "Player ban has been lifted.");
        import('./ui.js').then(m => {
            const modal = document.getElementById('manage-bans-modal');
            if (modal) modal.classList.add('hidden');
        });
    } catch (error) {
        console.error("Error lifting ban:", error);
        showMessage("Error", "Failed to lift ban.");
    }
}

export async function promoteManager(targetPlayerId) {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        await runTransaction(db, async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            if (!gameDoc.exists()) throw "Game not found";
            
            const gameData = gameDoc.data();
            if (!gameData.managers || !gameData.managers.includes(state.playerId)) throw "Not authorized";
            
            let managers = gameData.managers || [];
            if (!managers.includes(targetPlayerId)) {
                managers.push(targetPlayerId);
                transaction.update(gameRef, { managers });
            }
        });
    } catch (error) {
        console.error("Error promoting manager:", error);
        if (typeof error === 'string') showMessage("Error", error);
    }
}

export async function demoteManager(targetPlayerId) {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        await runTransaction(db, async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            if (!gameDoc.exists()) throw "Game not found";
            
            const gameData = gameDoc.data();
            if (!gameData.managers || !gameData.managers.includes(state.playerId)) throw "Not authorized";
            if (targetPlayerId === gameData.creatorId) throw "Cannot demote the game creator";
            
            let managers = gameData.managers || [];
            if (managers.includes(targetPlayerId)) {
                managers = managers.filter(id => id !== targetPlayerId);
                transaction.update(gameRef, { managers });
            }
        });
    } catch (error) {
        console.error("Error demoting manager:", error);
        if (typeof error === 'string') showMessage("Error", error);
    }
}

export async function banPlayer(targetPlayerId, banOptions) {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        
        await runTransaction(db, async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            if (!gameDoc.exists()) throw "Game not found";
            
            const gameData = gameDoc.data();
            if (!gameData.managers || !gameData.managers.includes(state.playerId)) throw "Not authorized";
            if (targetPlayerId === gameData.creatorId) throw "Cannot ban the game creator";
            
            const bannedPlayers = gameData.bannedPlayers || {};
            bannedPlayers[targetPlayerId] = {
                reason: banOptions.reason || null,
                isPermanent: banOptions.isPermanent,
                expiresAt: banOptions.expiresAt || null,
                bannedAt: Date.now()
            };
            
            // Also remove them from managers if they were one
            let managers = gameData.managers || [];
            if (managers.includes(targetPlayerId)) {
                managers = managers.filter(id => id !== targetPlayerId);
                // We let the backend onPlayerCountChanged handle promoting a new manager if it drops to 0?
                // Wait! If deleteData is false, the backend WON'T run onPlayerCountChanged!
                // So if managers drops to 0, we must promote a new one here if possible, but actually we are a manager!
                // We are doing the banning, so we are a manager. Managers won't drop to 0!
            }
            
            transaction.update(gameRef, { bannedPlayers, managers });
        });
        
        if (banOptions.deleteData) {
            const playerDocRef = doc(db, `activeGames/${state.gameId}/players`, targetPlayerId);
            await deleteDoc(playerDocRef);
        }
        
        // Also remove the game from their activeGames list so they don't see it on home
        const userDocRef = doc(db, "users", targetPlayerId);
        await updateDoc(userDocRef, {
            activeGames: arrayRemove(state.gameId)
        });
        
        showMessage("Success", "Player has been banned.");
    } catch (error) {
        console.error("Error banning player:", error);
        showMessage("Error", "Failed to ban player.");
    }
}

export async function kickPlayer(targetPlayerId) {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        const gameDoc = await getDoc(gameRef);
        if (!gameDoc.exists()) return;
        const gameData = gameDoc.data();
        
        if (!gameData.managers || !gameData.managers.includes(state.playerId)) {
            showMessage("Error", "Not authorized to kick players.");
            return;
        }
        if (targetPlayerId === gameData.creatorId) {
            showMessage("Error", "Cannot kick the game creator.");
            return;
        }
        
        const playerDocRef = doc(db, `activeGames/${state.gameId}/players`, targetPlayerId);
        await deleteDoc(playerDocRef);
        
        const userDocRef = doc(db, "users", targetPlayerId);
        await updateDoc(userDocRef, {
            activeGames: arrayRemove(state.gameId)
        });
        
    } catch (error) {
        console.error("Error kicking player:", error);
        showMessage("Error", "Failed to kick player.");
    }
}
