import { doc, getDoc, setDoc, addDoc, collection, serverTimestamp, onSnapshot, updateDoc, runTransaction, query, orderBy, limit, arrayUnion, arrayRemove, getDocs, deleteDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { ref, listAll, deleteObject } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { db, storage, functions } from './firebase.js';
import { ui, showMessage, showToast, showView, openAuthModal, configureBoardLayout, resetGameUI, renderBingoCard, renderPlayerProgress, renderRarePhrases, renderActiveGamesList, renderWinnerModal, renderCallerUI, celebrateWin } from './ui.js';
import { state, registerListener, clearListener, clearGameListeners, navigate } from './stateManager.js';
import { renderActiveClaims } from './jury.js';

let pendingCellToggles = [];
let isFlushingToggles = false;
let localCardCache = null;
let localMarkedCache = null;

export function getPhrasesFromInput() {
    if (!ui.phrasesInput) return [];
    return ui.phrasesInput.value.split('\n').map(p => p.trim()).filter(p => p.length > 0);
}

export function getRarePhrasesFromInput() {
    if (!ui.rarePhrasesInput) return [];
    return ui.rarePhrasesInput.value.split('\n').map(p => p.trim()).filter(p => p.length > 0);
}

export function updatePhraseCount() {
    if (state.gameMode === 'social') return;
    if (!ui.phrasesInput || !ui.rarePhrasesInput) return;
    const commonPhrases = getPhrasesFromInput();
    const rarePhrases = getRarePhrasesFromInput();
    ui.phraseCount.textContent = `${commonPhrases.length} phrases`;
    ui.rarePhraseCount.textContent = `${rarePhrases.length} phrases`;

    const isCommonValid = commonPhrases.length >= 25;
    const isRareValid = state.gameMode === 'classic' ? true : rarePhrases.length >= 5;
    
    ui.createGameBtn.disabled = !(isCommonValid && isRareValid);

    if (!isCommonValid && !isRareValid) {
        ui.errorMessage.textContent = 'Need at least 25 common phrases and at least 5 rare phrases.';
    } else if (!isCommonValid) {
        ui.errorMessage.textContent = 'You need at least 25 common phrases.';
    } else if (!isRareValid) {
        ui.errorMessage.textContent = 'You need at least 5 rare phrases.';
    } else {
        ui.errorMessage.textContent = '';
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

    let commonPhrases = [];
    let rarePhrasesRaw = [];

    if (!isSocial) {
        commonPhrases = getPhrasesFromInput();
        rarePhrasesRaw = getRarePhrasesFromInput();

        if (commonPhrases.length < 25 || (!isClassic && rarePhrasesRaw.length < 5)) {
            showMessage("Invalid Phrases", "Please ensure you have at least 25 common phrases" + (isClassic ? "." : " and at least 5 rare phrases."));
            return;
        }
    }
    
    showView('loading');

    let rarePhrases = [];
    if (!isClassic && !isSocial) {
        const shuffledRare = [...rarePhrasesRaw].sort(() => 0.5 - Math.random());
        const selectedRare = shuffledRare.slice(0, 5);
        rarePhrases = selectedRare.map(phrase => ({
            text: phrase,
            claimedBy: null,
            claimedByName: null
        }));
    }

    const creatorId = state.currentUser ? state.currentUser.uid : 'guest';
    
    const gameData = {
        creatorId: creatorId,
        createdAt: serverTimestamp(),
        mode: state.gameMode,
        winner: null,
        managers: [creatorId]
    };

    if (isSocial) {
        gameData.phase = 'drafting';
    } else {
        gameData.allPhrases = commonPhrases;
        gameData.rarePhrases = rarePhrases;
        if (state.gameMode === 'phrase') {
            gameData.votingEnabled = true;
            gameData.phase = 'active'; // Skip drafting for phrase mode, go straight to active!
        }
    }

    if (isClassic) {
        gameData.remainingItems = [...commonPhrases].sort(() => 0.5 - Math.random());
        gameData.drawnItems = [];
    }

    try {
        const gameDocRef = await addDoc(collection(db, "activeGames"), gameData);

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

        if (gameData.mode === 'social') {
            if (playerDoc.exists()) {
                await updateDoc(playerRef, { playerName: pName, lastSeen: serverTimestamp() });
            } else {
                const initialMarkedCells = Array(5).fill("FFFFF");
                await setDoc(playerRef, {
                    playerName: pName,
                    customBoard: null,
                    markedCells: initialMarkedCells,
                    isReady: false,
                    score: 0,
                    lastSeen: serverTimestamp()
                });
            }
            ui.boardGridContainer.className = "grid grid-cols-1 lg:grid-cols-[200px_1fr_256px] gap-8 h-full";
            import('./social.js').then(s => s.initSocialGameFlow(gameData, playerDoc.exists() ? playerDoc.data() : null));
        } else {
            if (playerDoc.exists()) {
                await updateDoc(playerRef, { playerName: pName, lastSeen: serverTimestamp() });
                if (gameData.mode === 'phrase' && gameData.votingEnabled) {
                    ui.boardGridContainer.className = "grid grid-cols-1 lg:grid-cols-[220px_200px_1fr_256px] gap-8 h-full";
                    import('./social.js').then(s => s.initSocialGameFlow(gameData, playerDoc.data()));
                } else {
                    localCardCache = JSON.parse(playerDoc.data().card);
                    localMarkedCache = playerDoc.data().markedCells;
                    renderBingoCard(localCardCache, localMarkedCache, toggleCell, gameData);
                    showView('board');
                }
            } else {
                const newCard = generateBingoCard(gameData.allPhrases);
                const initialMarkedCells = Array(5).fill("FFFFF");
                
                if (gameData.mode === 'phrase' && gameData.votingEnabled) {
                    let index = 0;
                    const customBoard = [];
                    for (let row = 0; row < 5; row++) {
                        for (let col = 0; col < 5; col++) {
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

export function generateBingoCard(phrases) {
    const shuffled = [...phrases].sort(() => 0.5 - Math.random());
    const cardPhrases = shuffled.slice(0, 25);
    const card = [];
    for (let i = 0; i < 5; i++) {
        card.push(cardPhrases.slice(i * 5, i * 5 + 5));
    }
    return card;
}

export function calculateScore(markedCells) {
    let markedCount = 0;
    let connectionCount = 0;
    for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
            if (markedCells[r][c] === 'T') {
                markedCount++;
                if (c < 4 && markedCells[r][c + 1] === 'T') connectionCount++;
                if (r < 4 && markedCells[r + 1][c] === 'T') connectionCount++;
            }
        }
    }
    return (markedCount * 100) + (connectionCount * 50);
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

                const oldBoardScore = calculateScore(oldMarkedCells);
                const newBoardScore = calculateScore(markedCells);
                const scoreDelta = newBoardScore - oldBoardScore;
                const currentTotalScore = playerDoc.data().score || 0;

                transaction.update(playerRef, {
                    markedCells,
                    score: currentTotalScore + scoreDelta
                });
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

        // Build fresh rematch game with the same mode & phrase set
        const mode = oldGameData.mode || 'phrase';
        const rematchData = {
            creatorId: oldGameData.creatorId || state.currentUser.uid,
            createdAt: serverTimestamp(),
            mode,
            winner: null,
            managers: (oldGameData.managers && oldGameData.managers.length > 0)
                ? oldGameData.managers
                : [state.currentUser.uid]
        };

        if (mode === 'social') {
            rematchData.phase = 'drafting';
        } else {
            const phrases = oldGameData.allPhrases || [];
            rematchData.allPhrases = phrases;
            if (mode === 'classic') {
                rematchData.rarePhrases = [];
                rematchData.remainingItems = [...phrases].sort(() => 0.5 - Math.random());
                rematchData.drawnItems = [];
            } else {
                rematchData.rarePhrases = (oldGameData.rarePhrases || []).map(rp => ({
                    text: rp.text,
                    claimedBy: null,
                    claimedByName: null
                }));
                rematchData.votingEnabled = oldGameData.votingEnabled !== false;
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
    let hasBingo = false;

    for (let i = 0; i < 5; i++) {
        if (markedCells[i] === "TTTTT" || markedCells.every(row => row[i] === 'T')) {
            hasBingo = true;
            break;
        }
    }
    if (!hasBingo) {
        if (markedCells.every((r, i) => r[i] === 'T') || markedCells.every((r, i) => r[4 - i] === 'T')) {
             hasBingo = true;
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
            showMessage("Error", "Could not record your Bingo securely.");
            if (ui.bingoBtn) {
                ui.bingoBtn.disabled = false;
                ui.bingoBtn.classList.remove('opacity-50', 'cursor-not-allowed');
                ui.bingoBtn.textContent = "Bingo!";
            }
        }
    } else {
        // Re-enable the button if it wasn't a valid bingo
        if (ui.bingoBtn) {
            ui.bingoBtn.disabled = false;
            ui.bingoBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
        showMessage("Not a Bingo!", "You don't have a valid 5-in-a-row.");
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
    if (!ui.leaderboard) return;
    state.leaderboardPermissionDenied = false;
    const q = query(collection(db, "users"), orderBy("stats.gamesWon", "desc"));
    registerListener('leaderboard', onSnapshot(q, (querySnapshot) => {
        if (!ui.leaderboard) return;
        state.leaderboardPermissionDenied = false;
        const players = [];
        querySnapshot.forEach((userDoc) => {
            const data = userDoc.data();
            if (data.stats && data.stats.gamesWon > 0) {
                players.push({ id: userDoc.id, displayName: data.displayName, wins: data.stats.gamesWon });
            }
        });
        state.leaderboardData = players;
        renderLeaderboard();
    }, (error) => {
        console.warn("Leaderboard listener error:", error.code || error.message);
        state.leaderboardData = [];
        state.leaderboardPermissionDenied = true;
        clearListener('leaderboard');
        renderLeaderboard();
    }));
}

export function renderLeaderboard() {
    if (!ui.leaderboard) return;
    ui.leaderboard.innerHTML = '';

    if (state.leaderboardPermissionDenied && !state.currentUser) {
        ui.leaderboard.innerHTML = '<p class="text-gray-400 text-center py-4">Log in to view the leaderboard.</p>';
        return;
    }
    
    let players = state.leaderboardData || [];
    
    if (state.leaderboardMode === 'friends') {
        const friendsList = state.friendsList || [];
        const currentUserId = state.currentUser ? state.currentUser.uid : null;
        players = players.filter(p => friendsList.includes(p.id) || p.id === currentUserId);
    }
    
    if (players.length === 0) {
        const emptyText = state.leaderboardMode === 'friends'
            ? (state.currentUser ? 'No winners among your friends yet!' : 'Log in to see your friends leaderboard!')
            : 'No winners yet!';
        ui.leaderboard.innerHTML = `<p class="text-gray-500 text-center py-4">${emptyText}</p>`;
        return;
    }

    const fragment = document.createDocumentFragment();
    players.forEach(player => {
        const entry = document.createElement('div');
        entry.className = 'leaderboard-entry';
        const nameEl = document.createElement('span');
        nameEl.className = 'leaderboard-name';
        nameEl.textContent = player.displayName;
        const scoreEl = document.createElement('span');
        scoreEl.className = 'leaderboard-score';
        scoreEl.textContent = player.wins;
        entry.appendChild(nameEl);
        entry.appendChild(scoreEl);
        fragment.appendChild(entry);
    });
    ui.leaderboard.appendChild(fragment);
}

export function listenForRecentGames() {
    if (!ui.recentGames) return; 
    const q = query(collection(db, "activeGames"), orderBy("createdAt", "desc"), limit(5));
    registerListener('recentGames', onSnapshot(q, (snapshot) => {
        if (!ui.recentGames) return;
        ui.recentGames.innerHTML = '';
        if (snapshot.empty) {
            ui.recentGames.innerHTML = '<p class="text-gray-500 text-center py-4">No recent games found.</p>';
            return;
        }
        const fragment = document.createDocumentFragment();
        let validCount = 0;
        snapshot.forEach((gameDoc) => {
            const gameData = gameDoc.data();
            if (!Array.isArray(gameData.allPhrases) || gameData.allPhrases.length === 0) return;
            validCount++;
            const entry = document.createElement('div');
            entry.className = 'bg-gray-700 p-3 rounded-md mb-2 flex justify-between items-center gap-2';

            const sampleText = gameData.allPhrases.slice(0, 5).join(' ');
            const hasHebrew = /[\u0590-\u05FF]/.test(sampleText);
            const hasLatin = /[A-Za-z]/.test(sampleText);
            const langLabel = hasHebrew && hasLatin ? 'HE/EN' : (hasHebrew ? 'HE' : 'EN');
            const langColor = hasHebrew ? 'bg-purple-600' : 'bg-emerald-600';

            const infoDiv = document.createElement('div');
            infoDiv.className = 'min-w-0 flex-1';

            const topRow = document.createElement('div');
            topRow.className = 'flex items-center gap-2';
            const badge = document.createElement('span');
            badge.className = `${langColor} text-white text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0`;
            badge.textContent = langLabel;
            const dateEl = document.createElement('span');
            dateEl.className = 'text-xs text-gray-400 truncate';
            dateEl.textContent = gameData.createdAt?.toDate().toLocaleDateString() || 'Recent Game';
            topRow.appendChild(badge);
            topRow.appendChild(dateEl);

            const previewEl = document.createElement('p');
            previewEl.className = 'text-xs text-gray-200 truncate mt-1';
            previewEl.textContent = gameData.allPhrases.slice(0, 3).join(', ');

            infoDiv.appendChild(topRow);
            infoDiv.appendChild(previewEl);

            const useBtn = document.createElement('button');
            useBtn.className = 'bg-blue-600 text-white text-xs font-bold py-1 px-3 rounded hover:bg-blue-700 shrink-0';
            useBtn.textContent = 'Use';
            useBtn.onclick = () => {
                ui.phrasesInput.value = gameData.allPhrases.join('\n');
                if(gameData.rarePhrases) {
                    ui.rarePhrasesInput.value = gameData.rarePhrases.map(p => p.text).join('\n');
                }
                updatePhraseCount();
                window.scrollTo(0, 0); 
            };
            entry.appendChild(infoDiv);
            entry.appendChild(useBtn);
            fragment.appendChild(entry);
        });
        if (validCount === 0) {
            ui.recentGames.innerHTML = '<p class="text-gray-500 text-center py-4">No recent phrase sets found.</p>';
        } else {
            ui.recentGames.appendChild(fragment);
        }
    }, (error) => {
        console.warn("Error fetching recent games:", error.code || error.message);
        if (ui.recentGames) {
            ui.recentGames.innerHTML = state.currentUser
                ? '<p class="text-red-500 text-center py-4">Could not load games.</p>'
                : '<p class="text-gray-500 text-center py-4">Log in to load recent phrase sets.</p>';
        }
    }));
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
                }
                celebrateWin();
                renderWinnerModal(gameData.winner);
            }
            if (state.unsubscribe.players) {
                state.unsubscribe.players();
                state.unsubscribe.players = null;
            }
        }
        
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
        } else if (gameData.rarePhrases) {
            import('./jury.js').then(j => {
                const onClaim = gameData.votingEnabled ? (idx) => j.openEvidenceModal(idx, true) : claimRarePhrase;
                const onUnclaim = gameData.votingEnabled ? null : unclaimRarePhrase;
                renderRarePhrases(gameData.rarePhrases, state.playerId, onClaim, onUnclaim, gameData.votingEnabled);
            });
        }
        
        // Re-render player progress to reflect potential manager promotions
        if (state.currentPlayers && state.currentPlayers.length > 0) {
            renderPlayerProgress(state.currentPlayers, state.playerId, gameData);
        }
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
        
        // Re-render claims to reflect updated jury sizes
        if (state.activeClaims) {
            renderActiveClaims([...state.activeClaims]);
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
            const isSocialLogic = state.currentGameData.mode === 'social' || (state.currentGameData.mode === 'phrase' && state.currentGameData.votingEnabled);
            
            if (!isSocialLogic) {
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

export async function claimRarePhrase(index) {
    try {
        const claimReq = httpsCallable(functions, 'claimRarePhrase');
        await claimReq({ gameId: state.gameId, index: index });
    } catch (error) {
        console.error("Failed to claim rare phrase:", error);
        if (error.message.includes('already claimed')) {
             showMessage("Too Late!", "Someone else just claimed that rare phrase.");
        } else {
             showMessage("Error", "Could not claim the phrase. Please try again.");
        }
    }
}

export async function unclaimRarePhrase(index) {
    try {
        const unclaimReq = httpsCallable(functions, 'unclaimRarePhrase');
        await unclaimReq({ gameId: state.gameId, index: index });
    } catch (error) {
        console.error("Failed to unclaim rare phrase:", error);
        showMessage("Error", "Could not unclaim the phrase. Please try again.");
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
