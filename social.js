import { db, functions } from './firebase.js';
import { doc, updateDoc, runTransaction } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { ui, showMessage, showToast, showView, configureBoardLayout, getWinningCells, renderSettingsSummary } from './ui.js';
import { state } from './stateManager.js';
import { getGameSettings, isScoreEnabled } from './gameSettings.js';
import { calculateScore } from './game.js';
import { saveRecentPhraseSet, renderDraftRecentPredictionSets } from './phraseSets.js';

let viewingBoardIndex = 0;
let readyPlayersForReview = [];

const DRAFT_GRID_COLS_CLASS = {
    3: 'grid grid-cols-1 sm:grid-cols-3 gap-2 w-full max-w-4xl mb-6',
    4: 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2 w-full max-w-5xl mb-6',
    5: 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2 w-full max-w-6xl mb-6',
    6: 'grid grid-cols-1 sm:grid-cols-3 md:grid-cols-6 gap-2 w-full max-w-7xl mb-6',
    7: 'grid grid-cols-1 sm:grid-cols-3 md:grid-cols-7 gap-1.5 w-full max-w-7xl mb-6'
};

const VETO_GRID_COLS_CLASS = {
    3: 'grid grid-cols-1 sm:grid-cols-3 gap-2 w-full flex-grow',
    4: 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2 w-full flex-grow',
    5: 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2 w-full flex-grow',
    6: 'grid grid-cols-1 sm:grid-cols-3 md:grid-cols-6 gap-2 w-full flex-grow',
    7: 'grid grid-cols-1 sm:grid-cols-3 md:grid-cols-7 gap-1.5 w-full flex-grow'
};

export function initSocialGameFlow(gameData, playerData) {
    const settings = getGameSettings(gameData);
    if (gameData.phase === 'drafting') {
        const hasDrafted = playerData && playerData.customBoard;
        
        if (hasDrafted) {
            const hasVetoes = playerData.customBoard.some(sq => sq.state === 'vetoed');
            if (hasVetoes || !playerData.isReady) {
                renderDraftBoard(playerData.customBoard);
            } else {
                updateLobbyUI();
            }
        } else {
            renderDraftBoard();
        }
    } else if (gameData.phase === 'active') {
        if (!playerData || !playerData.customBoard) {
            renderDraftBoard();
            return;
        }
        configureBoardLayout(gameData);
        showView('board');
        renderSocialBoard(playerData);
        if (settings.juryEnabled) {
            import('./jury.js').then(j => j.listenForClaims());
        }
    }
}

export function updateDraftLobbyBar() {
    if (ui.draftGameIdDisplay && state.gameId) {
        ui.draftGameIdDisplay.textContent = state.gameId;
    }
    if (!ui.draftPlayersBar) return;
    const players = state.currentPlayers || [];
    if (players.length === 0) {
        ui.draftPlayersBar.innerHTML = '<span class="text-xs text-gray-500">Waiting for players...</span>';
        return;
    }
    ui.draftPlayersBar.innerHTML = '';
    players.forEach(p => {
        const chip = document.createElement('span');
        const hasVetoes = p.customBoard && p.customBoard.some(sq => sq.state === 'vetoed');
        const badgeColor = p.isReady
            ? 'bg-green-900/60 border-green-500 text-green-300'
            : (hasVetoes ? 'bg-red-900/60 border-red-500 text-red-300' : 'bg-gray-700 border-gray-600 text-gray-200');
        const statusLabel = p.isReady ? 'Ready ✓' : (hasVetoes ? 'Revising Vetoes' : 'Drafting...');
        chip.className = `inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border ${badgeColor}`;
        chip.textContent = `${p.playerName} · ${statusLabel}`;
        ui.draftPlayersBar.appendChild(chip);
    });
}

export function updateLobbyUI() {
    if (state.currentGameData && state.currentGameData.phase === 'drafting') {
        showView('lobby');
        if (ui.lobbyGameIdDisplay && state.gameId) {
            ui.lobbyGameIdDisplay.textContent = state.gameId;
        }
        if (ui.lobbySettingsSummary) {
            renderSettingsSummary(ui.lobbySettingsSummary, state.currentGameData, 'Rules (read-only):');
        }
        
        const players = state.currentPlayers || [];
        readyPlayersForReview = players.filter(p => p.isReady && p.id !== state.playerId);
        
        renderLobbyPlayersList(players, state.currentGameData);
        renderAnonymousBoardReview();
    }
}

function renderLobbyPlayersList(players, gameData) {
    if (!ui.lobbyPlayersList) return;
    ui.lobbyPlayersList.innerHTML = '';
    
    const isManager = gameData.managers && gameData.managers.includes(state.playerId);
    if (isManager) {
        ui.managerControls.classList.remove('hidden');
    } else {
        ui.managerControls.classList.add('hidden');
    }

    players.forEach(p => {
        const div = document.createElement('div');
        div.className = 'flex justify-between items-center bg-gray-700 p-2 rounded';
        
        const nameSpan = document.createElement('span');
        nameSpan.textContent = p.playerName;
        
        const statusSpan = document.createElement('span');
        if (p.isReady) {
            statusSpan.textContent = 'Ready';
            statusSpan.className = 'text-green-400 text-sm font-bold';
        } else {
            const hasVetoes = p.customBoard && p.customBoard.some(sq => sq.state === 'vetoed');
            statusSpan.textContent = hasVetoes ? 'Revising Vetoes' : 'Drafting...';
            statusSpan.className = 'text-yellow-400 text-sm';
        }

        const infoDiv = document.createElement('div');
        infoDiv.className = 'flex gap-2 items-center';
        infoDiv.appendChild(statusSpan);

        if (isManager && p.id !== state.playerId) {
            const kickBtn = document.createElement('button');
            kickBtn.textContent = 'Kick';
            kickBtn.className = 'text-xs bg-red-600 text-white px-2 py-1 rounded hover:bg-red-700';
            kickBtn.onclick = () => kickPlayer(p.id);
            infoDiv.appendChild(kickBtn);
        }

        div.appendChild(nameSpan);
        div.appendChild(infoDiv);
        ui.lobbyPlayersList.appendChild(div);
    });

    const allReady = players.every(p => p.isReady);
    if (ui.forceStartBtn) {
        if (allReady && players.length > 0) {
            ui.forceStartBtn.textContent = "Start Game";
            ui.forceStartBtn.classList.remove('bg-yellow-600');
            ui.forceStartBtn.classList.add('bg-green-600');
        } else {
            ui.forceStartBtn.textContent = "Force Start Game";
            ui.forceStartBtn.classList.remove('bg-green-600');
            ui.forceStartBtn.classList.add('bg-yellow-600');
        }
    }
}

function renderAnonymousBoardReview() {
    if (!ui.vetoBoardContainer) return;
    const settings = getGameSettings(state.currentGameData);
    ui.vetoBoardContainer.className = VETO_GRID_COLS_CLASS[settings.gridSize] || VETO_GRID_COLS_CLASS[5];

    if (!settings.vetoEnabled) {
        ui.vetoBoardContainer.innerHTML = '<p class="col-span-full text-center text-gray-400 bg-gray-800/80 border border-gray-700 rounded-lg p-6">Lobby vetoes are disabled in this game\'s settings. Waiting for players to finish drafting and the host to start.</p>';
        ui.currentBoardLabel.textContent = 'Vetoes Disabled';
        ui.prevBoardBtn.disabled = true;
        ui.nextBoardBtn.disabled = true;
        return;
    }
    
    if (readyPlayersForReview.length === 0) {
        ui.vetoBoardContainer.innerHTML = '<p class="col-span-full text-center text-gray-400">No other players are ready yet.</p>';
        ui.currentBoardLabel.textContent = 'Board 0 of 0';
        ui.prevBoardBtn.disabled = true;
        ui.nextBoardBtn.disabled = true;
        return;
    }

    if (viewingBoardIndex >= readyPlayersForReview.length) viewingBoardIndex = 0;
    if (viewingBoardIndex < 0) viewingBoardIndex = readyPlayersForReview.length - 1;

    const targetPlayer = readyPlayersForReview[viewingBoardIndex];
    ui.currentBoardLabel.textContent = `Board ${viewingBoardIndex + 1} of ${readyPlayersForReview.length}`;
    ui.prevBoardBtn.disabled = readyPlayersForReview.length <= 1;
    ui.nextBoardBtn.disabled = readyPlayersForReview.length <= 1;

    ui.vetoBoardContainer.innerHTML = '';
    
    targetPlayer.customBoard.forEach((sq, idx) => {
        const sqDiv = document.createElement('div');
        sqDiv.className = 'bg-gray-700 p-3 rounded flex flex-col justify-between min-h-[6rem] h-auto text-sm';
        
        const pEl = document.createElement('p');
        pEl.textContent = sq.text;
        pEl.dir = 'auto';
        pEl.className = 'text-gray-200 mb-2 break-words';
        sqDiv.appendChild(pEl);

        const btnContainer = document.createElement('div');
        btnContainer.className = 'mt-2 text-right';

        if (sq.state === 'vetoed') {
            const vSpan = document.createElement('span');
            vSpan.textContent = 'VETOED';
            vSpan.className = 'text-xs font-bold text-red-500';
            btnContainer.appendChild(vSpan);
            sqDiv.classList.add('border-2', 'border-red-500');
        } else {
            const vetoBtn = document.createElement('button');
            vetoBtn.textContent = 'Veto';
            vetoBtn.className = 'text-xs bg-red-600 hover:bg-red-700 text-white px-2 py-1 rounded';
            vetoBtn.onclick = () => submitVeto(targetPlayer.id, idx);
            btnContainer.appendChild(vetoBtn);
        }

        sqDiv.appendChild(btnContainer);
        ui.vetoBoardContainer.appendChild(sqDiv);
    });
}

export function handlePrevBoard() {
    viewingBoardIndex--;
    renderAnonymousBoardReview();
}

export function handleNextBoard() {
    viewingBoardIndex++;
    renderAnonymousBoardReview();
}

export async function submitVeto(targetPlayerId, squareIndex) {
    try {
        const vetoReq = httpsCallable(functions, 'vetoSquare');
        await vetoReq({
            gameId: state.gameId,
            targetPlayerId,
            squareIndex
        });
        showToast("Veto cast! The player has been sent back to rewrite that square.", "warning");
    } catch (e) {
        console.error("Veto failed:", e);
        showMessage("Veto Failed", e.message || "Could not veto this square. Please try again.");
    }
}

export async function forceStartGame() {
    try {
        const gameRef = doc(db, "activeGames", state.gameId);
        await updateDoc(gameRef, { phase: 'active', startedBy: state.playerId });
    } catch(e) {
        console.error(e);
    }
}

async function kickPlayer(playerId) {
    const gameModule = await import('./game.js');
    await gameModule.kickPlayer(playerId);
}

export function refreshDraftSavedSets() {
    if (!ui.draftRecentSetsList) return;
    renderDraftRecentPredictionSets({
        containerEl: ui.draftRecentSetsList,
        onUseSet: loadPredictionSetIntoDraft
    });
}

function loadPredictionSetIntoDraft(set) {
    if (!set || !Array.isArray(set.phrases)) return;
    const settings = getGameSettings(state.currentGameData);
    const totalSquares = settings.gridSize * settings.gridSize;
    const inputs = document.querySelectorAll('.draft-input');
    const count = set.phrases.length;

    inputs.forEach((input, idx) => {
        input.value = idx < count ? set.phrases[idx] : '';
        input.dispatchEvent(new Event('input'));
    });

    if (ui.draftSetLoadWarning) {
        if (count < totalSquares) {
            ui.draftSetLoadWarning.innerHTML = `⚠️ Loaded <strong>${count}</strong> of <strong>${totalSquares}</strong> predictions (${settings.gridSize}×${settings.gridSize}). Please fill in the remaining <strong>${totalSquares - count}</strong> square${totalSquares - count === 1 ? '' : 's'}.`;
            ui.draftSetLoadWarning.classList.remove('hidden');
        } else if (count > totalSquares) {
            ui.draftSetLoadWarning.innerHTML = `⚠️ This saved set had <strong>${count}</strong> predictions and was trimmed to the first <strong>${totalSquares}</strong> for this ${settings.gridSize}×${settings.gridSize} grid.`;
            ui.draftSetLoadWarning.classList.remove('hidden');
        } else {
            ui.draftSetLoadWarning.classList.add('hidden');
            showToast(`Loaded ${count} saved predictions.`, 'success', 2500);
        }
    }
    if (ui.draftRecentSetsList) {
        ui.draftRecentSetsList.classList.add('hidden');
    }
    validateDrafting();
}

export function renderDraftBoard(existingBoard = null) {
    const settings = getGameSettings(state.currentGameData);
    const gridSize = settings.gridSize;
    const totalSquares = gridSize * gridSize;
    const multiMin = settings.multiConditionMin;

    if (ui.draftSetLoadWarning) ui.draftSetLoadWarning.classList.add('hidden');
    if (ui.draftRecentSetsToggle && ui.draftRecentSetsList) {
        ui.draftRecentSetsToggle.onclick = () => {
            ui.draftRecentSetsList.classList.toggle('hidden');
            if (!ui.draftRecentSetsList.classList.contains('hidden')) {
                refreshDraftSavedSets();
            }
        };
        refreshDraftSavedSets();
    }

    ui.draftBoardContainer.className = DRAFT_GRID_COLS_CLASS[gridSize] || DRAFT_GRID_COLS_CLASS[5];
    ui.draftBoardContainer.innerHTML = '';
    updateDraftLobbyBar();

    if (ui.draftSettingsSummary && state.currentGameData) {
        renderSettingsSummary(ui.draftSettingsSummary, state.currentGameData, 'Rules (read-only):');
    }
    if (ui.draftGridTotal) ui.draftGridTotal.textContent = String(totalSquares);
    if (ui.draftVetoNote) {
        ui.draftVetoNote.textContent = settings.vetoEnabled
            ? 'The lobby will vote to veto generic ones!'
            : 'Lobby vetoes are off for this game.';
    }
    if (ui.draftMultiMinText) ui.draftMultiMinText.textContent = String(multiMin);
    if (ui.draftMultiRuleBox) ui.draftMultiRuleBox.classList.toggle('hidden', multiMin <= 0);
    
    let hasVetoes = false;
    let firstVetoInput = null;

    for (let i = 0; i < totalSquares; i++) {
        const existingSquare = existingBoard ? existingBoard[i] : null;
        const isVetoed = existingSquare && existingSquare.state === 'vetoed';
        if (isVetoed) hasVetoes = true;

        const inputWrapper = document.createElement('div');
        inputWrapper.className = gridSize >= 6 ? 'relative w-full h-28' : 'relative w-full h-32';

        const input = document.createElement('textarea');
        input.dir = 'auto';
        input.className = `w-full h-full p-2 border ${isVetoed ? 'border-red-500 bg-red-900/30 ring-2 ring-red-500/60' : 'border-gray-600 bg-gray-700'} rounded-md text-sm draft-input`;
        input.placeholder = `Square ${i + 1} prediction...`;
        input.dataset.index = i;
        if (existingSquare) input.value = existingSquare.text;
        if (isVetoed) {
            input.dataset.vetoedOriginal = (existingSquare.vetoedText || existingSquare.text || '').trim();
            if (!firstVetoInput) firstVetoInput = input;
        }
        
        input.addEventListener('input', validateDrafting);
        
        inputWrapper.appendChild(input);

        if (isVetoed) {
            const vetoBadge = document.createElement('span');
            vetoBadge.textContent = 'Vetoed — Rewrite Required';
            vetoBadge.className = 'veto-badge absolute -top-2 right-2 bg-red-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded shadow';
            inputWrapper.appendChild(vetoBadge);
            
            input.addEventListener('input', () => {
                const changed = input.value.trim().toLowerCase() !== (input.dataset.vetoedOriginal || '').toLowerCase();
                if (changed && input.value.trim().length > 0) {
                    input.classList.remove('border-red-500', 'bg-red-900/30', 'ring-2', 'ring-red-500/60');
                    input.classList.add('border-green-500', 'bg-gray-700');
                    vetoBadge.textContent = 'Rewritten ✓';
                    vetoBadge.classList.remove('bg-red-600');
                    vetoBadge.classList.add('bg-green-600');
                } else {
                    input.classList.add('border-red-500', 'bg-red-900/30', 'ring-2', 'ring-red-500/60');
                    input.classList.remove('border-green-500');
                    vetoBadge.textContent = 'Vetoed — Rewrite Required';
                    vetoBadge.classList.add('bg-red-600');
                    vetoBadge.classList.remove('bg-green-600');
                }
            });
        }

        ui.draftBoardContainer.appendChild(inputWrapper);
    }
    
    ui.submitDraftBtn.classList.remove('hidden');
    ui.submitDraftBtn.textContent = hasVetoes ? 'Resubmit Revised Board' : 'Submit Board & Ready Up';
    
    validateDrafting();
    showView('draft');

    if (firstVetoInput) {
        setTimeout(() => {
            firstVetoInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
            firstVetoInput.focus();
        }, 100);
    }
}

export function validateDrafting() {
    const settings = getGameSettings(state.currentGameData);
    const totalSquares = settings.gridSize * settings.gridSize;
    const multiMin = settings.multiConditionMin;

    const inputs = document.querySelectorAll('.draft-input');
    let filledCount = 0;
    let multiConditionCount = 0;
    let unchangedVetoes = 0;
    
    const multiConditionRegex = /\band\b|(?:^|\s)ו/i;

    inputs.forEach(input => {
        const val = input.value.trim();
        if (val.length > 0) {
            filledCount++;
            if (multiConditionRegex.test(val)) {
                multiConditionCount++;
            }
        }
        if (input.dataset.vetoedOriginal !== undefined) {
            if (!val || val.toLowerCase() === input.dataset.vetoedOriginal.toLowerCase()) {
                unchangedVetoes++;
            }
        }
    });

    if (ui.multiConditionCount) {
        ui.multiConditionCount.textContent = `${multiConditionCount} / ${multiMin}`;
        if (multiConditionCount >= multiMin) {
            ui.multiConditionCount.classList.remove('text-red-500');
            ui.multiConditionCount.classList.add('text-green-500');
        } else {
            ui.multiConditionCount.classList.add('text-red-500');
            ui.multiConditionCount.classList.remove('text-green-500');
        }
    }

    if (filledCount === totalSquares && multiConditionCount >= multiMin && unchangedVetoes === 0) {
        ui.submitDraftBtn.disabled = false;
        ui.submitDraftBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        ui.draftErrorMsg.textContent = '';
    } else {
        ui.submitDraftBtn.disabled = true;
        ui.submitDraftBtn.classList.add('opacity-50', 'cursor-not-allowed');
        if (unchangedVetoes > 0) {
            ui.draftErrorMsg.textContent = `Please rewrite ${unchangedVetoes} vetoed square${unchangedVetoes > 1 ? 's' : ''} (highlighted in red) before resubmitting.`;
        } else if (filledCount < totalSquares) {
            ui.draftErrorMsg.textContent = `Please fill all ${totalSquares} squares (${filledCount}/${totalSquares}).`;
        } else {
            ui.draftErrorMsg.textContent = `Need at least ${multiMin} multi-condition squares (using "and" or "ו").`;
        }
    }
}
export async function submitDraftBoard() {
    const settings = getGameSettings(state.currentGameData);
    const gridSize = settings.gridSize;
    const inputs = document.querySelectorAll('.draft-input');
    const customBoard = [];
    
    const multiConditionRegex = /\band\b|(?:^|\s)ו/i;

    inputs.forEach((input, index) => {
        const val = input.value.trim();
        const row = Math.floor(index / gridSize);
        const col = index % gridSize;
        customBoard.push({
            id: `sq_${index}`,
            row: row,
            col: col,
            text: val,
            state: 'draft',
            vetoCount: 0,
            appealCount: 0,
            isMultiCondition: multiConditionRegex.test(val)
        });
    });

    ui.submitDraftBtn.disabled = true;
    ui.submitDraftBtn.innerHTML = `<div class="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-white mx-auto"></div>`;

    try {
        const playerRef = doc(db, `activeGames/${state.gameId}/players`, state.playerId);
        await updateDoc(playerRef, {
            customBoard: customBoard,
            isReady: true
        });
        saveRecentPhraseSet({
            type: 'social',
            phrases: customBoard.map(sq => sq.text),
            gridSize
        }).catch(() => {});
        
    } catch (e) {
        console.error("Error submitting draft:", e);
        showMessage("Error", "Could not submit your draft. Try again.");
        ui.submitDraftBtn.disabled = false;
        ui.submitDraftBtn.textContent = "Submit Board & Ready Up";
    }
}

async function toggleSocialSquareInstant(squareIndex) {
    if (!state.gameId || !state.playerId) return;
    if (state.currentGameData?.winner) {
        showMessage("Game Over", "This game has already ended.");
        return;
    }
    const playerRef = doc(db, `activeGames/${state.gameId}/players`, state.playerId);
    const gameRef = doc(db, "activeGames", state.gameId);

    try {
        await runTransaction(db, async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            const playerDoc = await transaction.get(playerRef);
            if (!gameDoc.exists() || gameDoc.data().winner) return;
            if (!playerDoc.exists()) return;

            const gameData = gameDoc.data();
            const settings = getGameSettings(gameData);
            const gridSize = settings.gridSize;
            const pData = playerDoc.data();
            const customBoard = [...(pData.customBoard || [])];
            if (!customBoard[squareIndex]) return;

            const sq = { ...customBoard[squareIndex] };
            const isClaiming = sq.state !== 'claimed';
            sq.state = isClaiming ? 'claimed' : 'draft';
            customBoard[squareIndex] = sq;

            const row = sq.row !== undefined ? sq.row : Math.floor(squareIndex / gridSize);
            const col = sq.col !== undefined ? sq.col : squareIndex % gridSize;
            const oldMarked = pData.markedCells || Array(gridSize).fill('F'.repeat(gridSize));
            const newMarked = [...oldMarked];
            const rowArr = newMarked[row].split('');
            rowArr[col] = isClaiming ? 'T' : 'F';
            newMarked[row] = rowArr.join('');

            const updatePayload = { customBoard, markedCells: newMarked };
            if (isScoreEnabled(settings)) {
                const oldBoardScore = calculateScore(oldMarked, settings);
                const newBoardScore = calculateScore(newMarked, settings);
                updatePayload.score = Math.max(0, (pData.score || 0) + (newBoardScore - oldBoardScore));
            }
            transaction.update(playerRef, updatePayload);
        });
    } catch (e) {
        console.error("Instant claim toggle failed:", e);
        showToast("Could not update square. Please try again.", "error");
    }
}

export function renderSocialBoard(playerData) {
    if (!playerData || !playerData.customBoard) return;

    const settings = getGameSettings(state.currentGameData);
    const gridSize = settings.gridSize;
    ui.bingoCardContainer.innerHTML = "";
    ui.bingoCardContainer.style.setProperty('--grid-size', String(gridSize));
    ui.bingoCardContainer.classList.remove('grid-size-3', 'grid-size-4', 'grid-size-5', 'grid-size-6', 'grid-size-7');
    ui.bingoCardContainer.classList.add(`grid-size-${gridSize}`);

    const winningCells = state.currentGameData?.winner ? getWinningCells(playerData.markedCells, gridSize) : new Set();
    
    playerData.customBoard.forEach((sq, idx) => {
        const cell = document.createElement("div");
        const row = sq.row !== undefined ? sq.row : Math.floor(idx / gridSize);
        const col = sq.col !== undefined ? sq.col : idx % gridSize;
        const isWinningCell = winningCells.has(`${row},${col}`);
        
        let bgColor = "bg-gray-700 text-gray-200";
        if (sq.state === 'claimed') bgColor = isWinningCell ? "bg-amber-500 text-gray-900 font-bold ring-4 ring-amber-300 winning-cell" : "bg-green-600 text-white";
        if (sq.state === 'pending_claim') bgColor = "bg-yellow-600 text-white";
        if (sq.state === 'denied') bgColor = "bg-red-900 text-white opacity-80";
        if (sq.state === 'locked_failed') bgColor = "bg-black text-gray-500 line-through opacity-50 cursor-not-allowed";

        cell.className = `bingo-cell social-cell ${bgColor} hover:opacity-80 transition`;
        cell.dir = "auto";
        cell.textContent = sq.text;
        cell.title = sq.text;
        
        cell.onclick = () => {
            if (state.currentGameData?.winner) {
                showMessage("Game Over", "This game has already ended.");
                return;
            }
            if (!settings.juryEnabled) {
                toggleSocialSquareInstant(idx);
                return;
            }
            if (sq.state === 'draft' || sq.state === 'denied') {
                import('./jury.js').then(j => j.openEvidenceModal(idx));
            } else if (sq.state === 'locked_failed') {
                showMessage("Locked", "You have exhausted your 3 appeals for this square.");
            } else if (sq.state === 'pending_claim' || sq.state === 'claimed') {
                import('./jury.js').then(j => j.showClaimStats(idx, sq));
            }
        };

        ui.bingoCardContainer.appendChild(cell);
    });
}
