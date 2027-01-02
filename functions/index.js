const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten, onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
admin.initializeApp({
    storageBucket: "phrasebingo.firebasestorage.app"
});
const db = admin.firestore();
const storage = admin.storage();

/**
 * Send data-only FCM web push notifications to opted-in users for a specific notification type.
 * Cleans up expired/invalid FCM tokens automatically and never throws to callers.
 */
async function sendPushToUsers(recipientUids, settingKey, dataPayload) {
    try {
        const uniqueUids = [...new Set((recipientUids || []).filter(id => typeof id === 'string' && id.length > 0))];
        if (uniqueUids.length === 0) return;

        const userDocs = await Promise.all(uniqueUids.map(uid => db.collection('users').doc(uid).get()));
        const tokenOwners = []; // { uid, token }

        userDocs.forEach((docSnap) => {
            if (!docSnap.exists) return;
            const userData = docSnap.data() || {};
            const prefs = userData.notificationSettings || {};
            if (prefs.enabled !== true) return;
            if (settingKey && prefs[settingKey] === false) return;

            const tokens = Array.isArray(userData.fcmTokens) ? userData.fcmTokens.filter(t => typeof t === 'string' && t.length > 0) : [];
            tokens.forEach(token => tokenOwners.push({ uid: docSnap.id, token }));
        });

        if (tokenOwners.length === 0) return;

        // FCM data values must all be strings
        const stringData = {};
        for (const [k, v] of Object.entries(dataPayload || {})) {
            stringData[k] = v === undefined || v === null ? '' : String(v);
        }

        // Send in batches of 500 (FCM multicast limit)
        for (let i = 0; i < tokenOwners.length; i += 500) {
            const batch = tokenOwners.slice(i, i + 500);
            const tokens = batch.map(item => item.token);
            const response = await admin.messaging().sendEachForMulticast({
                tokens,
                data: stringData,
                webpush: {
                    headers: { Urgency: 'high' }
                }
            });

            if (response.failureCount > 0) {
                const invalidByUid = new Map();
                response.responses.forEach((res, idx) => {
                    if (!res.success && res.error) {
                        const code = res.error.code || '';
                        if (
                            code === 'messaging/registration-token-not-registered' ||
                            code === 'messaging/invalid-registration-token'
                        ) {
                            const { uid, token } = batch[idx];
                            if (!invalidByUid.has(uid)) invalidByUid.set(uid, []);
                            invalidByUid.get(uid).push(token);
                        }
                    }
                });
                for (const [uid, badTokens] of invalidByUid.entries()) {
                    await db.collection('users').doc(uid).update({
                        fcmTokens: FieldValue.arrayRemove(...badTokens)
                    }).catch(() => {});
                }
            }
        }
    } catch (err) {
        console.warn(`sendPushToUsers(${settingKey}) skipped/failed:`, err.message || err);
    }
}

const ALLOWED_GRID_SIZES = [3, 4, 5, 6, 7];
const BASE_BINGO_BONUS_BY_GRID = { 3: 300, 4: 500, 5: 700, 6: 900, 7: 1200 };
const MIN_VOTING_TIMER_SEC = 10;
const MAX_VOTING_TIMER_SEC = 365 * 86400; // Up to 365 days
const ASYNC_TIMER_THRESHOLD_SEC = 300; // >5 min = async game (offline players keep their vote)
const ALLOWED_WIN_CONDITIONS = ['first_bingo', 'highest_score', 'no_score'];

function getDefaultBingoBonus(gridSize = 5, normalPoints = 100) {
    const size = ALLOWED_GRID_SIZES.includes(Number(gridSize)) ? Number(gridSize) : 5;
    const base = BASE_BINGO_BONUS_BY_GRID[size] ?? 700;
    const pts = Number.isFinite(Number(normalPoints)) ? Math.max(0, Number(normalPoints)) : 100;
    return Math.round(base * (pts / 100));
}

// Parameterized rare-tier config so 'shared' can switch to 'exclusive_steal' cleanly if needed
const RARE_TIER_CONFIG = {
    shared: {
        field: 'sharedRares',
        claimMode: 'shared', // 'shared' (multi-claim, once per player) | 'exclusive_steal'
        pointsSettingKey: 'sharedRarePoints',
        label: 'Shared Rare'
    },
    ultra: {
        field: 'rarePhrases',
        claimMode: 'exclusive_steal',
        pointsSettingKey: 'ultraRarePoints',
        label: 'Ultra Rare'
    }
};

function getRareTierConfig(rareTier) {
    return rareTier === 'shared' ? RARE_TIER_CONFIG.shared : RARE_TIER_CONFIG.ultra;
}

function normalizeGameSettings(gameData) {
    const mode = gameData?.mode || 'phrase';
    const raw = gameData?.settings || {};
    const gridSize = ALLOWED_GRID_SIZES.includes(Number(raw.gridSize)) ? Number(raw.gridSize) : 5;
    const isClassic = mode === 'classic';
    const isSocial = mode === 'social';

    let juryEnabled;
    if (isClassic) {
        juryEnabled = false;
    } else if (typeof raw.juryEnabled === 'boolean') {
        juryEnabled = raw.juryEnabled;
    } else if (isSocial) {
        juryEnabled = true;
    } else {
        juryEnabled = gameData?.votingEnabled !== false;
    }

    let votingTimerSec = 75;
    if (raw.votingTimerSec !== undefined) {
        if (raw.votingTimerSec === null || raw.votingTimerSec === '' || Number(raw.votingTimerSec) === 0) {
            votingTimerSec = 0;
        } else {
            const parsed = Math.round(Number(raw.votingTimerSec));
            votingTimerSec = Number.isFinite(parsed) && parsed > 0
                ? Math.max(MIN_VOTING_TIMER_SEC, Math.min(MAX_VOTING_TIMER_SEC, parsed))
                : 75;
        }
    }

    const defaultWinCondition = isClassic ? 'no_score' : 'first_bingo';
    const winCondition = ALLOWED_WIN_CONDITIONS.includes(raw.winCondition) ? raw.winCondition : defaultWinCondition;

    const clampInt = (val, fallback, min, max) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
    };

    const normalPoints = clampInt(raw.normalPoints, 100, 0, 10000);
    const defaultBingoBonus = getDefaultBingoBonus(gridSize, normalPoints);

    return {
        gridSize,
        sharedRaresEnabled: mode === 'phrase'
            ? (typeof raw.sharedRaresEnabled === 'boolean' ? raw.sharedRaresEnabled : (Array.isArray(gameData?.sharedRares) && gameData.sharedRares.length > 0))
            : false,
        sharedRareCount: clampInt(raw.sharedRareCount, 5, 1, 20),
        ultraRaresEnabled: mode === 'phrase'
            ? (typeof raw.ultraRaresEnabled === 'boolean' ? raw.ultraRaresEnabled : (Array.isArray(gameData?.rarePhrases) && gameData.rarePhrases.length > 0))
            : false,
        ultraRareCount: clampInt(raw.ultraRareCount, 5, 1, 20),
        juryEnabled,
        votingTimerSec,
        winCondition,
        normalPoints,
        sharedRarePoints: clampInt(raw.sharedRarePoints, 200, 0, 10000),
        ultraRarePoints: clampInt(raw.ultraRarePoints, 300, 0, 10000),
        bingoBonusPoints: clampInt(raw.bingoBonusPoints, defaultBingoBonus, 0, 100000),
        multiConditionMin: clampInt(raw.multiConditionMin, Math.max(2, Math.round(gridSize * gridSize * 0.2)), 0, gridSize * gridSize),
        vetoEnabled: typeof raw.vetoEnabled === 'boolean' ? raw.vetoEnabled : true
    };
}

function computeBoardScore(markedCells, gridSize, normalPoints) {
    if (!Array.isArray(markedCells) || normalPoints <= 0) return 0;
    const adjBonus = Math.round(normalPoints * 0.5);
    let score = 0;
    for (let r = 0; r < gridSize; r++) {
        for (let c = 0; c < gridSize; c++) {
            if (markedCells[r] && markedCells[r][c] === 'T') {
                score += normalPoints;
                if (c < gridSize - 1 && markedCells[r][c + 1] === 'T') score += adjBonus;
                if (r < gridSize - 1 && markedCells[r + 1] && markedCells[r + 1][c] === 'T') score += adjBonus;
            }
        }
    }
    return score;
}

function hasValidBingo(markedCells, gridSize = 5) {
    if (!Array.isArray(markedCells) || markedCells.length !== gridSize) return false;
    const fullRow = "T".repeat(gridSize);
    for (let i = 0; i < gridSize; i++) {
        if (markedCells[i] === fullRow || markedCells.every(row => row && row[i] === 'T')) {
            return true;
        }
    }
    if (markedCells.every((r, i) => r && r[i] === 'T') || markedCells.every((r, i) => r && r[(gridSize - 1) - i] === 'T')) {
        return true;
    }
    return false;
}
exports.claimBingo = onCall(async (request) => {
    // 1. Verify the user is authenticated (Bulletproof Security)
    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'You must be logged in to claim Bingo.');
    }

    const uid = request.auth.uid;
    const gameId = request.data.gameId;
    if (!gameId) {
        throw new HttpsError('invalid-argument', 'Game ID is required.');
    }
    const gameRef = db.collection('activeGames').doc(gameId);

    try {
        // Run a transaction to ensure we only declare one winner, even if two people click at the exact same millisecond
        const gameData = await db.runTransaction(async (transaction) => {
            const gameDoc = await transaction.get(gameRef);
            if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');

            const data = gameDoc.data();
            if (data.winner) throw new HttpsError('failed-precondition', 'Game already has a winner!');

            const settings = normalizeGameSettings(data);

            // Read all players in the game inside transaction
            const playersColRef = db.collection(`activeGames/${gameId}/players`);
            const playersSnap = await transaction.get(playersColRef);
            const playerDoc = playersSnap.docs.find(d => d.id === uid);
            if (!playerDoc) throw new HttpsError('not-found', 'You are not a player in this game.');

            if (!hasValidBingo(playerDoc.data().markedCells, settings.gridSize)) {
                throw new HttpsError('failed-precondition', `You do not have a valid ${settings.gridSize}-in-a-row Bingo.`);
            }

            const callerName = playerDoc.data().playerName;
            const callerCurrentScore = playerDoc.data().score || 0;
            const bingoBonus = settings.winCondition === 'no_score' ? 0 : settings.bingoBonusPoints;
            const updatedCallerScore = callerCurrentScore + bingoBonus;

            let winnerDisplay = callerName;
            let winnerIds = [uid];
            let isTie = false;
            let finalStandings = [];

            if (settings.winCondition === 'highest_score') {
                // Award configurable Bingo bonus to the caller, then highest score wins (tie = shared win)
                if (bingoBonus > 0) {
                    transaction.update(playerDoc.ref, { score: updatedCallerScore });
                }
                finalStandings = playersSnap.docs.map(d => ({
                    id: d.id,
                    playerName: d.data().playerName || 'Player',
                    score: d.id === uid ? updatedCallerScore : (d.data().score || 0)
                })).sort((a, b) => b.score - a.score);

                const maxScore = finalStandings.length > 0 ? finalStandings[0].score : 0;
                const topPlayers = finalStandings.filter(p => p.score === maxScore);
                winnerIds = topPlayers.map(p => p.id);
                winnerDisplay = topPlayers.map(p => p.playerName).join(' & ');
                isTie = winnerIds.length > 1;
            } else if (settings.winCondition === 'first_bingo') {
                if (bingoBonus > 0) {
                    transaction.update(playerDoc.ref, { score: updatedCallerScore });
                }
                finalStandings = playersSnap.docs.map(d => ({
                    id: d.id,
                    playerName: d.data().playerName || 'Player',
                    score: d.id === uid ? updatedCallerScore : (d.data().score || 0)
                })).sort((a, b) => b.score - a.score);
            } else {
                // no_score: pure race to Bingo, no points tracked/shown
                finalStandings = [];
            }

            const winUpdate = {
                winner: winnerDisplay,
                winnerIds,
                isTie,
                bingoCalledBy: callerName,
                finalStandings
            };
            transaction.update(gameRef, winUpdate);

            return { ...data, ...winUpdate, winnerId: winnerIds[0] };
        });
        // ==========================================
        // 2. SECURE WABBA INTEGRATION (Server-to-Server)
        // ==========================================
        // Here we send a secure request to Wabba's Partner API. 
        // Wabba NEVER gets the user's Firebase token. They just trust this server.
        try {
            // Uncomment and configure when Wabba gives you their Partner API URL and Secret Key
            /*
            await fetch('https://api.wabba-games.com/v1/partner/reward', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer YOUR_SUPER_SECRET_PARTNER_KEY' 
                },
                body: JSON.stringify({ gameId: gameId, winnerId: uid })
            });
            */
            console.log("Wabba notified securely.");
        } catch (wabbaError) {
            console.error("Wabba API failed, but game still won.", wabbaError);
        }
        // ==========================================
        // 3. SECURE CLEANUP (Runs in the background)
        // ==========================================

        // A. Delete the confidential evidence photos from Storage
        try {
            const bucket = storage.bucket();
            const prefix = `activeGames/${gameId}/claims/`;
            await bucket.deleteFiles({ prefix: prefix });
            console.log(`Deleted all confidential claims for game ${gameId}`);
        } catch (storageErr) {
            console.error("Storage cleanup failed:", storageErr);
        }
        // B. Archive to pastGames
        await db.collection('pastGames').doc(gameId).set({
            ...gameData,
            archivedAt: FieldValue.serverTimestamp()
        });
        // C. Update stats and activeGames for all players in the game
        const playersSnap = await db.collection(`activeGames/${gameId}/players`).get();
        const mode = gameData.mode || 'phrase';
        const winnerIds = Array.isArray(gameData.winnerIds) ? gameData.winnerIds : [uid];
        const gameSettings = normalizeGameSettings(gameData);
        const trackScore = gameSettings.winCondition !== 'no_score';
        for (const pDoc of playersSnap.docs) {
            const pId = pDoc.id;
            const pScore = trackScore ? (pDoc.data().score || 0) : 0;
            const userRef = db.collection('users').doc(pId);
            const userDoc = await userRef.get();
            if (userDoc.exists) {
                const userData = userDoc.data();
                const existingStats = userData.stats || {};
                const modesPlayed = { ...(existingStats.modesPlayed || {}) };
                modesPlayed[mode] = (modesPlayed[mode] || 0) + 1;
                const stats = {
                    gamesPlayed: (existingStats.gamesPlayed || 0) + 1,
                    gamesWon: (existingStats.gamesWon || 0) + (winnerIds.includes(pId) ? 1 : 0),
                    totalScore: (existingStats.totalScore || 0) + pScore,
                    modesPlayed
                };
                await userRef.update({
                    stats: stats,
                    activeGames: FieldValue.arrayRemove(gameId),
                    pastGames: FieldValue.arrayUnion(gameId)
                });
            }
        }
        // D. Delete the active game and its subcollections after a short pause so clients receive the winner snapshot
        await new Promise(resolve => setTimeout(resolve, 1500));
        await db.recursiveDelete(gameRef);
        return { success: true, message: "Bingo claimed successfully!" };
    } catch (error) {
        if (error instanceof HttpsError) throw error;
        console.error("Error claiming bingo:", error);
        throw new HttpsError('internal', error.message || 'An error occurred.');
    }
});

exports.sendFriendRequest = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const senderId = request.auth.uid;
    const recipientId = request.data.recipientId;
    if (!recipientId) throw new HttpsError('invalid-argument', 'Recipient ID is required.');
    if (senderId === recipientId) throw new HttpsError('invalid-argument', 'Cannot send a friend request to yourself.');

    const recipientRef = db.collection('users').doc(recipientId);
    const recipientDoc = await recipientRef.get();
    if (!recipientDoc.exists) throw new HttpsError('not-found', 'User not found.');
    const recipientData = recipientDoc.data();
    if ((recipientData.friends || []).includes(senderId)) {
        throw new HttpsError('already-exists', 'You are already friends with this user.');
    }

    await recipientRef.update({
        friendRequests: FieldValue.arrayUnion(senderId)
    });
    return { success: true };
});

exports.acceptFriendRequest = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const currentUserId = request.auth.uid;
    const senderId = request.data.senderId;
    if (!senderId) throw new HttpsError('invalid-argument', 'Sender ID is required.');

    const currentUserRef = db.collection('users').doc(currentUserId);
    const senderUserRef = db.collection('users').doc(senderId);

    await db.runTransaction(async (transaction) => {
        const currentUserDoc = await transaction.get(currentUserRef);
        const senderDoc = await transaction.get(senderUserRef);
        if (!currentUserDoc.exists || !senderDoc.exists) {
            throw new HttpsError('not-found', 'User not found.');
        }
        const pendingRequests = currentUserDoc.data().friendRequests || [];
        if (!pendingRequests.includes(senderId)) {
            throw new HttpsError('failed-precondition', 'No pending friend request from this user.');
        }
        transaction.update(currentUserRef, {
            friends: FieldValue.arrayUnion(senderId),
            friendRequests: FieldValue.arrayRemove(senderId)
        });
        transaction.update(senderUserRef, {
            friends: FieldValue.arrayUnion(currentUserId)
        });
    });
    return { success: true };
});

exports.declineFriendRequest = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const currentUserId = request.auth.uid;
    const senderId = request.data.senderId;
    if (!senderId) throw new HttpsError('invalid-argument', 'Sender ID is required.');

    await db.collection('users').doc(currentUserId).update({
        friendRequests: FieldValue.arrayRemove(senderId)
    });
    return { success: true };
});

exports.claimRarePhrase = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const playerId = request.auth.uid;
    const { gameId, index, rareTier = 'ultra' } = request.data;
    if (!gameId || index === undefined) throw new HttpsError('invalid-argument', 'Game ID and index are required.');

    const tier = getRareTierConfig(rareTier);
    const gameRef = db.collection('activeGames').doc(gameId);
    const playerRef = db.collection(`activeGames/${gameId}/players`).doc(playerId);

    await db.runTransaction(async (transaction) => {
        const gameDoc = await transaction.get(gameRef);
        const playerDoc = await transaction.get(playerRef);
        if (!gameDoc.exists || !playerDoc.exists) throw new HttpsError('not-found', 'Game or player not found.');

        const gameData = gameDoc.data();
        if (gameData.winner) throw new HttpsError('failed-precondition', 'Game has already ended.');
        const settings = normalizeGameSettings(gameData);
        if (settings.juryEnabled) {
            throw new HttpsError('failed-precondition', 'Jury voting is enabled; submit evidence instead.');
        }
        const tierEnabled = rareTier === 'shared' ? settings.sharedRaresEnabled : settings.ultraRaresEnabled;
        if (!tierEnabled) {
            throw new HttpsError('failed-precondition', `${tier.label} phrases are disabled for this game.`);
        }

        const playerData = playerDoc.data();
        const rareList = Array.isArray(gameData[tier.field]) ? [...gameData[tier.field]] : [];
        if (!rareList[index]) throw new HttpsError('invalid-argument', `Invalid ${tier.label} index.`);

        const pts = settings.winCondition === 'no_score' ? 0 : settings[tier.pointsSettingKey];

        if (tier.claimMode === 'shared') {
            const existingMap = (rareList[index].claimedBy && typeof rareList[index].claimedBy === 'object')
                ? { ...rareList[index].claimedBy }
                : {};
            if (existingMap[playerId]) {
                throw new HttpsError('already-exists', 'You already claimed this phrase.');
            }
            existingMap[playerId] = playerData.playerName;
            rareList[index] = {
                ...rareList[index],
                claimedBy: existingMap
            };
            transaction.update(gameRef, { [tier.field]: rareList });
            if (pts > 0) {
                transaction.update(playerRef, { score: (playerData.score || 0) + pts });
            }
        } else {
            const currentOwnerId = rareList[index].claimedBy;
            if (currentOwnerId === playerId) {
                throw new HttpsError('already-exists', 'You already own this phrase.');
            }
            // Support instant steal when Jury is off
            if (currentOwnerId && currentOwnerId !== playerId) {
                const prevOwnerRef = db.collection(`activeGames/${gameId}/players`).doc(currentOwnerId);
                const prevOwnerDoc = await transaction.get(prevOwnerRef);
                if (prevOwnerDoc.exists && pts > 0) {
                    transaction.update(prevOwnerRef, { score: Math.max(0, (prevOwnerDoc.data().score || 0) - pts) });
                }
            }
            rareList[index] = {
                ...rareList[index],
                state: 'claimed',
                claimedBy: playerId,
                claimedByName: playerData.playerName
            };
            transaction.update(gameRef, { [tier.field]: rareList });
            if (pts > 0) {
                transaction.update(playerRef, { score: (playerData.score || 0) + pts });
            }
        }
    });
    return { success: true };
});

exports.unclaimRarePhrase = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const playerId = request.auth.uid;
    const { gameId, index, rareTier = 'ultra' } = request.data;
    if (!gameId || index === undefined) throw new HttpsError('invalid-argument', 'Game ID and index are required.');

    const tier = getRareTierConfig(rareTier);
    const gameRef = db.collection('activeGames').doc(gameId);
    const playerRef = db.collection(`activeGames/${gameId}/players`).doc(playerId);

    await db.runTransaction(async (transaction) => {
        const gameDoc = await transaction.get(gameRef);
        const playerDoc = await transaction.get(playerRef);
        if (!gameDoc.exists || !playerDoc.exists) throw new HttpsError('not-found', 'Game or player not found.');

        const gameData = gameDoc.data();
        if (gameData.winner) throw new HttpsError('failed-precondition', 'Game has already ended.');
        const settings = normalizeGameSettings(gameData);
        if (settings.juryEnabled) {
            throw new HttpsError('failed-precondition', 'Cannot unclaim a jury-approved phrase.');
        }
        const tierEnabled = rareTier === 'shared' ? settings.sharedRaresEnabled : settings.ultraRaresEnabled;
        if (!tierEnabled) {
            throw new HttpsError('failed-precondition', `${tier.label} phrases are disabled for this game.`);
        }
        const playerData = playerDoc.data();
        const rareList = Array.isArray(gameData[tier.field]) ? [...gameData[tier.field]] : [];
        if (!rareList[index]) throw new HttpsError('invalid-argument', `Invalid ${tier.label} index.`);

        const pts = settings.winCondition === 'no_score' ? 0 : settings[tier.pointsSettingKey];

        if (tier.claimMode === 'shared') {
            const existingMap = (rareList[index].claimedBy && typeof rareList[index].claimedBy === 'object')
                ? { ...rareList[index].claimedBy }
                : {};
            if (!existingMap[playerId]) {
                throw new HttpsError('failed-precondition', 'You have not claimed this phrase.');
            }
            delete existingMap[playerId];
            rareList[index] = { ...rareList[index], claimedBy: existingMap };
            transaction.update(gameRef, { [tier.field]: rareList });
            if (pts > 0) {
                transaction.update(playerRef, { score: Math.max(0, (playerData.score || 0) - pts) });
            }
        } else {
            if (rareList[index].claimedBy === playerId) {
                rareList[index] = {
                    ...rareList[index],
                    state: 'draft',
                    claimedBy: null,
                    claimedByName: null
                };
                transaction.update(gameRef, { [tier.field]: rareList });
                if (pts > 0) {
                    const newScore = Math.max(0, (playerData.score || 0) - pts);
                    transaction.update(playerRef, { score: newScore });
                }
            } else {
                throw new HttpsError('failed-precondition', 'You do not own this phrase.');
            }
        }
    });
    return { success: true };
});

exports.onPlayerCountChanged = onDocumentWritten("activeGames/{gameId}/players/{playerId}", async (event) => {
    // Only run on creation or deletion
    if (event.data.before.exists && event.data.after.exists) return;
    
    const gameId = event.params.gameId;
    const playerId = event.params.playerId;
    const isDeletion = event.data.before.exists && !event.data.after.exists;

    // Skip if the game has already ended or been deleted
    const initialGameDoc = await db.collection('activeGames').doc(gameId).get();
    if (!initialGameDoc.exists || initialGameDoc.data().winner) return;

    if (isDeletion) {
        // Delete all claims initiated by the departing player
        const myClaimsSnapshot = await db.collection(`activeGames/${gameId}/claims`).where('playerId', '==', playerId).get();
        for (const cDoc of myClaimsSnapshot.docs) {
            await cDoc.ref.delete();
        }

        // Clean up rare phrases and game managers on the game document
        await db.runTransaction(async (transaction) => {
            const gameRef = db.collection('activeGames').doc(gameId);
            const gameDoc = await transaction.get(gameRef);
            if (gameDoc.exists) {
                let updateData = {};
                
                if (gameDoc.data().rarePhrases) {
                    const rarePhrases = [...gameDoc.data().rarePhrases];
                    let phrasesModified = false;
                    
                    for (let i = 0; i < rarePhrases.length; i++) {
                        const rp = rarePhrases[i];
                        let phraseModified = false;
                        
                        if (rp.claimedBy === playerId) {
                            rarePhrases[i] = {
                                ...rp,
                                claimedBy: null,
                                claimedByName: null,
                                state: 'draft',
                                playerStates: {}
                            };
                            phraseModified = true;
                        } else if (rp.playerStates && rp.playerStates[playerId] !== undefined) {
                            const newStates = { ...rp.playerStates };
                            delete newStates[playerId];
                            rarePhrases[i] = {
                                ...rp,
                                playerStates: newStates
                            };
                            phraseModified = true;
                        }
                        
                        if (phraseModified) phrasesModified = true;
                    }
                    
                    for (let i = 0; i < rarePhrases.length; i++) {
                        if (rarePhrases[i].state === 'pending_claim') {
                            const q = db.collection(`activeGames/${gameId}/claims`)
                                .where('squareIndex', '==', i)
                                .where('isRare', '==', true)
                                .where('status', '==', 'pending');
                            const snap = await transaction.get(q);
                            if (snap.empty) {
                                rarePhrases[i] = {
                                    ...rarePhrases[i],
                                    state: 'draft'
                                };
                                phrasesModified = true;
                            }
                        }
                    }
                    
                    if (phrasesModified) {
                        updateData.rarePhrases = rarePhrases;
                    }
                }

                // Also clean up departing player from sharedRares
                if (Array.isArray(gameDoc.data().sharedRares) && gameDoc.data().sharedRares.length > 0) {
                    const sharedRares = [...gameDoc.data().sharedRares];
                    let sharedModified = false;
                    for (let i = 0; i < sharedRares.length; i++) {
                        const sr = sharedRares[i];
                        let itemMod = false;
                        const nextClaimed = (sr.claimedBy && typeof sr.claimedBy === 'object') ? { ...sr.claimedBy } : {};
                        const nextStates = (sr.playerStates && typeof sr.playerStates === 'object') ? { ...sr.playerStates } : {};
                        if (nextClaimed[playerId] !== undefined) {
                            delete nextClaimed[playerId];
                            itemMod = true;
                        }
                        if (nextStates[playerId] !== undefined) {
                            delete nextStates[playerId];
                            itemMod = true;
                        }
                        if (itemMod) {
                            sharedRares[i] = { ...sr, claimedBy: nextClaimed, playerStates: nextStates };
                            sharedModified = true;
                        }
                    }
                    if (sharedModified) {
                        updateData.sharedRares = sharedRares;
                    }
                }

                // Handle Game Manager logic
                let managers = gameDoc.data().managers || [];
                if (managers.includes(playerId)) {
                    managers = managers.filter(id => id !== playerId);
                    
                    // If no managers left, try to promote someone else
                    if (managers.length === 0) {
                        const playersSnapshot = await transaction.get(db.collection(`activeGames/${gameId}/players`).limit(1));
                        if (!playersSnapshot.empty) {
                            managers.push(playersSnapshot.docs[0].id);
                        }
                    }
                    
                    // Only update if there are still managers (or if we intentionally want to leave it empty if the game is dead)
                    // If playersSnapshot was empty, managers is [], which is fine since the game will be deleted anyway.
                    updateData.managers = managers;
                }
                
                if (Object.keys(updateData).length > 0) {
                    transaction.update(gameRef, updateData);
                }
            }
        });
    }

    const claimsSnapshot = await db.collection(`activeGames/${gameId}/claims`).where('status', '==', 'pending').get();
    if (claimsSnapshot.empty) return;

    for (const claimDoc of claimsSnapshot.docs) {
        try {
            await db.runTransaction(async (transaction) => {
                const claimRef = claimDoc.ref;
                const currentClaim = await transaction.get(claimRef);
                if (!currentClaim.exists || currentClaim.data().status !== 'pending') return;
                
                await evaluateClaimStatus(
                    transaction, 
                    gameId, 
                    claimRef, 
                    currentClaim.data(), 
                    isDeletion ? playerId : null, 
                    isDeletion ? 'REMOVE' : null
                );
            });
        } catch (e) {
            console.error(`Error evaluating claim ${claimDoc.id}:`, e);
        }
    }
});

const OFFLINE_THRESHOLD_MS = 60000;
const DEFAULT_VOTING_DURATION_MS = 75000;

async function applyClaimResolution(transaction, gameId, gameRef, gDoc, pRef, pDoc, claimRef, claimData, newVotes, newStatus, approvals, denials) {
    const settings = normalizeGameSettings(gDoc.data());
    const scoreEnabled = settings.winCondition !== 'no_score';
    const normalPts = scoreEnabled ? settings.normalPoints : 0;

    if (claimData.isRare) {
        const tier = getRareTierConfig(claimData.rareTier || 'ultra');
        const tierEnabled = (claimData.rareTier || 'ultra') === 'shared'
            ? settings.sharedRaresEnabled
            : settings.ultraRaresEnabled;
        const tierPts = (scoreEnabled && tierEnabled) ? settings[tier.pointsSettingKey] : 0;
        const rareList = Array.isArray(gDoc.data()[tier.field]) ? [...gDoc.data()[tier.field]] : [];
        const rareSquare = tierEnabled && rareList[claimData.squareIndex] ? { ...rareList[claimData.squareIndex] } : null;

        if (rareSquare) {
            if (tier.claimMode === 'shared') {
                if (newStatus === 'approved') {
                    const claimedMap = (rareSquare.claimedBy && typeof rareSquare.claimedBy === 'object')
                        ? { ...rareSquare.claimedBy }
                        : {};
                    const alreadyClaimed = Boolean(claimedMap[claimData.playerId]);
                    if (!alreadyClaimed) {
                        claimedMap[claimData.playerId] = claimData.playerName;
                        rareSquare.claimedBy = claimedMap;
                        rareList[claimData.squareIndex] = rareSquare;
                        transaction.update(gameRef, { [tier.field]: rareList });
                        if (pDoc.exists && tierPts > 0) {
                            transaction.update(pRef, { score: (pDoc.data().score || 0) + tierPts });
                        }
                    }
                } else if (newStatus === 'denied') {
                    const pState = { ...(rareSquare.playerStates || {}) };
                    pState[claimData.playerId] = (pState[claimData.playerId] || 0) + 1;
                    rareSquare.playerStates = pState;
                    rareList[claimData.squareIndex] = rareSquare;
                    transaction.update(gameRef, { [tier.field]: rareList });
                }
                // 'expired': zero penalty; sharedRares doc stays untouched
            } else {
                // 'exclusive_steal' (Ultra Rare)
                if (newStatus === 'approved') {
                    const netApprovals = approvals - denials;

                    if (rareSquare.state === 'claimed' && rareSquare.claimedBy && rareSquare.claimedBy !== claimData.playerId) {
                        const prevOwnerRef = db.collection(`activeGames/${gameId}/players`).doc(rareSquare.claimedBy);
                        const prevOwnerDoc = await transaction.get(prevOwnerRef);
                        if (prevOwnerDoc.exists && tierPts > 0) {
                            transaction.update(prevOwnerRef, { score: Math.max(0, (prevOwnerDoc.data().score || 0) - tierPts) });
                        }
                    }

                    rareSquare.state = 'claimed';
                    rareSquare.claimedBy = claimData.playerId;
                    rareSquare.claimedByName = claimData.playerName;
                    rareSquare.netApprovals = netApprovals;
                    rareList[claimData.squareIndex] = rareSquare;
                    if (pDoc.exists && tierPts > 0) {
                        transaction.update(pRef, { score: (pDoc.data().score || 0) + tierPts });
                    }
                    transaction.update(gameRef, { [tier.field]: rareList });
                } else if (newStatus === 'denied') {
                    const pState = { ...(rareSquare.playerStates || {}) };
                    pState[claimData.playerId] = (pState[claimData.playerId] || 0) + 1;
                    rareSquare.playerStates = pState;

                    if (rareSquare.state === 'pending_claim') {
                        rareSquare.state = 'draft';
                    }
                    rareList[claimData.squareIndex] = rareSquare;
                    transaction.update(gameRef, { [tier.field]: rareList });
                } else if (newStatus === 'expired') {
                    if (rareSquare.state === 'pending_claim') {
                        rareSquare.state = 'draft';
                        rareList[claimData.squareIndex] = rareSquare;
                        transaction.update(gameRef, { [tier.field]: rareList });
                    }
                }
            }
        }
    } else if (newStatus !== 'pending' && pDoc.exists) {
        const cBoard = [...pDoc.data().customBoard];
        const sq = { ...cBoard[claimData.squareIndex] };

        if (newStatus === 'expired') {
            // Timeout draw / no votes: restore square without adding an appeal strike
            sq.state = (sq.appealCount || 0) > 0 ? 'denied' : 'draft';
            cBoard[claimData.squareIndex] = sq;
            transaction.update(pRef, { customBoard: cBoard });
        } else {
            sq.state = newStatus === 'approved' ? 'claimed' : 'denied';
            if (newStatus === 'denied') {
                sq.appealCount = (sq.appealCount || 0) + 1;
                if (sq.appealCount >= 3) {
                    sq.state = 'locked_failed';
                }
            }
            cBoard[claimData.squareIndex] = sq;

            let updateData = { customBoard: cBoard };

            if (newStatus === 'approved') {
                let markedCells = [...pDoc.data().markedCells];
                const row = sq.row;
                const col = sq.col;
                const rowArr = markedCells[row].split('');
                rowArr[col] = 'T';
                markedCells[row] = rowArr.join('');

                const mCellsOld = pDoc.data().markedCells;
                const oldScore = computeBoardScore(mCellsOld, settings.gridSize, normalPts);
                const newScore = computeBoardScore(markedCells, settings.gridSize, normalPts);

                const scoreDelta = newScore - oldScore;
                updateData.markedCells = markedCells;
                if (scoreEnabled) {
                    updateData.score = (pDoc.data().score || 0) + scoreDelta;
                }
            }

            transaction.update(pRef, updateData);
        }
    }

    const claimUpdate = { votes: newVotes, status: newStatus };
    if (newStatus !== 'pending') {
        claimUpdate.resolvedAt = FieldValue.serverTimestamp();
    }
    transaction.update(claimRef, claimUpdate);
}

async function evaluateClaimStatus(transaction, gameId, claimRef, claimData, voterId = null, isApprove = null) {
    const pRef = db.collection(`activeGames/${gameId}/players`).doc(claimData.playerId);
    const pDoc = await transaction.get(pRef);
    const gameRef = db.collection('activeGames').doc(gameId);
    const gDoc = await transaction.get(gameRef);
    if (!gDoc.exists) return;

    const playersSnapshot = await transaction.get(db.collection(`activeGames/${gameId}/players`));

    const newVotes = { ...(claimData.votes || {}) };
    if (voterId !== null) {
        if (isApprove === 'REMOVE') {
            delete newVotes[voterId];
        } else {
            newVotes[voterId] = isApprove;
        }
    }

    let approvals = 0;
    let denials = 0;
    for (const pid in newVotes) {
        if (newVotes[pid]) approvals++;
        else denials++;
    }

    const rareTier = claimData.isRare ? getRareTierConfig(claimData.rareTier || 'ultra') : null;
    const isStealAttempt = Boolean(
        rareTier && rareTier.claimMode === 'exclusive_steal' &&
        gDoc.data()[rareTier.field]?.[claimData.squareIndex]?.state === 'claimed'
    );
    const defendingOwnerId = isStealAttempt ? gDoc.data()[rareTier.field][claimData.squareIndex].claimedBy : null;

    // For live-session timers (<=5 min or off), skip offline players (>60s) unless they already voted.
    // For async multi-hour/multi-day timers (>5 min), all players keep their vote until expiry!
    const settings = normalizeGameSettings(gDoc.data());
    const isAsyncTimer = settings.votingTimerSec > ASYNC_TIMER_THRESHOLD_SEC;
    const nowMs = Date.now();
    let activeEligibleVoters = 0;
    playersSnapshot.docs.forEach(docSnap => {
        const pid = docSnap.id;
        if (pid === claimData.playerId || pid === defendingOwnerId) return;
        const pData = docSnap.data();
        const alreadyVoted = newVotes[pid] !== undefined;
        const lastSeenMs = pData.lastSeen && pData.lastSeen.toMillis ? pData.lastSeen.toMillis() : null;
        const isOnline = isAsyncTimer || !lastSeenMs || (nowMs - lastSeenMs) <= OFFLINE_THRESHOLD_MS;
        if (alreadyVoted || isOnline) {
            activeEligibleVoters++;
        }
    });

    const totalVoters = Math.max(1, activeEligibleVoters);
    const remainingVotes = Math.max(0, totalVoters - (approvals + denials));
    const targetApprovals = Math.floor(totalVoters / 2) + 1;

    let newStatus = 'pending';
    if (approvals >= targetApprovals) {
        newStatus = 'approved';
    } else if (approvals + remainingVotes < targetApprovals) {
        newStatus = 'denied';
    }

    await applyClaimResolution(transaction, gameId, gameRef, gDoc, pRef, pDoc, claimRef, claimData, newVotes, newStatus, approvals, denials);
}

exports.submitClaim = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const uid = request.auth.uid;
    const { gameId, claimId, squareIndex, isRare = false, rareTier = null, evidence = '', evidenceImages = [] } = request.data || {};

    if (!gameId || !Number.isInteger(squareIndex) || squareIndex < 0) {
        throw new HttpsError('invalid-argument', 'Valid gameId and squareIndex are required.');
    }
    const cleanEvidence = typeof evidence === 'string' ? evidence.trim().slice(0, 2000) : '';
    const cleanImages = Array.isArray(evidenceImages)
        ? evidenceImages.filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)).slice(0, 10)
        : [];
    if (!cleanEvidence && cleanImages.length === 0) {
        throw new HttpsError('invalid-argument', 'Please provide text evidence or at least one image.');
    }

    const gameRef = db.collection('activeGames').doc(gameId);
    const playerRef = db.collection(`activeGames/${gameId}/players`).doc(uid);
    const claimsCol = db.collection(`activeGames/${gameId}/claims`);
    const safeClaimId = (typeof claimId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(claimId)) ? claimId : null;
    const claimRef = safeClaimId ? claimsCol.doc(safeClaimId) : claimsCol.doc();

    const normalizedIsRare = Boolean(isRare);
    const normalizedTier = normalizedIsRare ? (rareTier === 'shared' ? 'shared' : 'ultra') : null;

    await db.runTransaction(async (transaction) => {
        const [gameDoc, playerDoc, existingClaimDoc] = await Promise.all([
            transaction.get(gameRef),
            transaction.get(playerRef),
            transaction.get(claimRef)
        ]);
        if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');
        if (!playerDoc.exists) throw new HttpsError('permission-denied', 'You are not a player in this game.');
        if (existingClaimDoc.exists) throw new HttpsError('already-exists', 'Claim already submitted.');

        const gameData = gameDoc.data();
        if (gameData.winner) throw new HttpsError('failed-precondition', 'This game has already ended.');

        const settings = normalizeGameSettings(gameData);
        if (!settings.juryEnabled) {
            throw new HttpsError('failed-precondition', 'Jury voting is disabled for this game.');
        }

        const pData = playerDoc.data();
        const playerName = pData.playerName || 'Player';
        const pendingByMeSnap = await transaction.get(
            claimsCol.where('playerId', '==', uid).where('status', '==', 'pending')
        );
        const duplicatePending = pendingByMeSnap.docs.some(d => {
            const c = d.data();
            return c.squareIndex === squareIndex && Boolean(c.isRare) === normalizedIsRare && (c.rareTier || (c.isRare ? 'ultra' : null)) === normalizedTier;
        });
        if (duplicatePending) {
            throw new HttpsError('already-exists', 'You already have a pending claim for this square.');
        }

        let defendingOwnerId = null;
        if (normalizedIsRare) {
            const tier = getRareTierConfig(normalizedTier);
            const tierEnabled = normalizedTier === 'shared' ? settings.sharedRaresEnabled : settings.ultraRaresEnabled;
            if (!tierEnabled) {
                throw new HttpsError('failed-precondition', `${tier.label} phrases are disabled for this game.`);
            }
            const rareList = Array.isArray(gameData[tier.field]) ? [...gameData[tier.field]] : [];
            const sq = rareList[squareIndex];
            if (!sq) throw new HttpsError('invalid-argument', `Invalid ${tier.label} square index.`);
            const strikes = (sq.playerStates && sq.playerStates[uid]) || 0;
            if (strikes >= 3) {
                throw new HttpsError('failed-precondition', 'You have exhausted your 3 attempts for this phrase.');
            }
            if (tier.claimMode === 'shared') {
                if (sq.claimedBy && typeof sq.claimedBy === 'object' && sq.claimedBy[uid]) {
                    throw new HttpsError('already-exists', 'You have already claimed this Shared Rare.');
                }
            } else {
                if (sq.state === 'claimed' && sq.claimedBy === uid) {
                    throw new HttpsError('already-exists', 'You already own this Ultra Rare phrase.');
                }
                if (sq.state === 'claimed' && sq.claimedBy && sq.claimedBy !== uid) {
                    const allPlayersSnap = await transaction.get(db.collection(`activeGames/${gameId}/players`));
                    if (allPlayersSnap.size < 3) {
                        throw new HttpsError('failed-precondition', 'Stealing an Ultra Rare requires at least 3 players so a neutral juror can vote.');
                    }
                    defendingOwnerId = sq.claimedBy;
                }
                if (sq.state !== 'claimed') {
                    rareList[squareIndex] = { ...sq, state: 'pending_claim' };
                    transaction.update(gameRef, { [tier.field]: rareList });
                }
            }
        } else {
            const customBoard = Array.isArray(pData.customBoard) ? [...pData.customBoard] : [];
            const sq = customBoard[squareIndex];
            if (!sq) throw new HttpsError('invalid-argument', 'Invalid square index.');
            if (sq.state === 'claimed') throw new HttpsError('already-exists', 'Square is already claimed.');
            if (sq.state === 'pending_claim') throw new HttpsError('already-exists', 'Square already has a pending claim.');
            if (sq.state === 'locked_failed' || (sq.appealCount || 0) >= 3) {
                throw new HttpsError('failed-precondition', 'Square is locked after 3 failed appeals.');
            }
            customBoard[squareIndex] = { ...sq, state: 'pending_claim', claimId: claimRef.id };
            transaction.update(playerRef, { customBoard });
        }

        const votingDurationMs = settings.votingTimerSec > 0 ? settings.votingTimerSec * 1000 : 0;
        const nowMs = Date.now();
        transaction.set(claimRef, {
            playerId: uid,
            playerName,
            squareIndex,
            isRare: normalizedIsRare,
            rareTier: normalizedTier,
            defendingOwnerId,
            evidence: cleanEvidence,
            evidenceImages: cleanImages,
            status: 'pending',
            votes: {},
            votingDurationMs,
            expiresAt: votingDurationMs > 0 ? Timestamp.fromMillis(nowMs + votingDurationMs) : null,
            clientCreatedAt: nowMs,
            createdAt: FieldValue.serverTimestamp()
        });
    });

    return { success: true, claimId: claimRef.id };
});

exports.voteOnClaim = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const voterId = request.auth.uid;
    const { gameId, claimId, isApprove } = request.data || {};
    
    if (!gameId || !claimId || typeof isApprove !== 'boolean') {
        throw new HttpsError('invalid-argument', 'gameId, claimId, and boolean isApprove are required.');
    }

    const claimRef = db.collection(`activeGames/${gameId}/claims`).doc(claimId);
    const voterRef = db.collection(`activeGames/${gameId}/players`).doc(voterId);

    await db.runTransaction(async (transaction) => {
        const [claimDoc, voterDoc] = await Promise.all([
            transaction.get(claimRef),
            transaction.get(voterRef)
        ]);
        if (!voterDoc.exists) throw new HttpsError('permission-denied', 'You are not a player in this game.');
        if (!claimDoc.exists) throw new HttpsError('not-found', 'Claim not found');
        const claimData = claimDoc.data();
        if (claimData.status !== 'pending') throw new HttpsError('failed-precondition', 'Claim no longer pending');
        if (claimData.playerId === voterId) throw new HttpsError('permission-denied', 'You cannot vote on your own claim');
        if (claimData.votes && claimData.votes[voterId] !== undefined) {
            throw new HttpsError('already-exists', 'You have already voted on this claim');
        }

        if (claimData.isRare) {
            const rareTier = getRareTierConfig(claimData.rareTier || 'ultra');
            if (rareTier.claimMode === 'exclusive_steal') {
                const gDoc = await transaction.get(db.collection('activeGames').doc(gameId));
                const rareSquare = gDoc.exists ? gDoc.data()[rareTier.field]?.[claimData.squareIndex] : null;
                if (rareSquare && rareSquare.state === 'claimed' && rareSquare.claimedBy === voterId) {
                    throw new HttpsError('permission-denied', `You cannot vote while defending your own ${rareTier.label} phrase`);
                }
            }
        }
        
        await evaluateClaimStatus(transaction, gameId, claimRef, claimData, voterId, isApprove);
    });
    return { success: true };
});

exports.vetoSquare = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const voterId = request.auth.uid;
    const { gameId, targetPlayerId, squareIndex } = request.data || {};

    if (!gameId || !targetPlayerId || !Number.isInteger(squareIndex) || squareIndex < 0) {
        throw new HttpsError('invalid-argument', 'gameId, targetPlayerId, and valid squareIndex are required.');
    }
    if (targetPlayerId === voterId) {
        throw new HttpsError('permission-denied', 'You cannot veto your own square.');
    }

    const gameRef = db.collection('activeGames').doc(gameId);
    const voterPlayerRef = db.collection(`activeGames/${gameId}/players`).doc(voterId);
    const targetPlayerRef = db.collection(`activeGames/${gameId}/players`).doc(targetPlayerId);

    let vetoedTextForPush = '';
    await db.runTransaction(async (transaction) => {
        const [gameDoc, voterDoc, targetDoc] = await Promise.all([
            transaction.get(gameRef),
            transaction.get(voterPlayerRef),
            transaction.get(targetPlayerRef)
        ]);
        if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');
        if (!voterDoc.exists) throw new HttpsError('permission-denied', 'You are not a player in this game.');
        if (gameDoc.data().phase !== 'drafting') {
            throw new HttpsError('failed-precondition', 'Vetoes are only allowed during the drafting phase.');
        }
        const settings = normalizeGameSettings(gameDoc.data());
        if (!settings.vetoEnabled) {
            throw new HttpsError('failed-precondition', 'Vetoes are disabled in this game\'s settings.');
        }

        if (!targetDoc.exists) throw new HttpsError('not-found', 'Target player not found.');

        const targetData = targetDoc.data();
        if (!targetData.isReady) {
            throw new HttpsError('failed-precondition', 'This player is currently drafting or revising their board.');
        }
        if (!Array.isArray(targetData.customBoard) || !targetData.customBoard[squareIndex]) {
            throw new HttpsError('invalid-argument', 'Invalid square index.');
        }

        const updatedBoard = [...targetData.customBoard];
        const sq = { ...updatedBoard[squareIndex] };
        if (sq.state === 'vetoed') {
            throw new HttpsError('already-exists', 'This square has already been vetoed.');
        }
        sq.vetoCount = (sq.vetoCount || 0) + 1;
        sq.state = 'vetoed';
        sq.vetoedText = sq.text;
        vetoedTextForPush = sq.text || '';
        updatedBoard[squareIndex] = sq;

        transaction.update(targetPlayerRef, {
            customBoard: updatedBoard,
            isReady: false
        });
    });

    await sendPushToUsers([targetPlayerId], 'squareVetoed', {
        type: 'squareVetoed',
        title: 'Prediction Square Vetoed',
        body: vetoedTextForPush
            ? `"${vetoedTextForPush.slice(0, 100)}" was vetoed — rewrite it to ready up!`
            : 'One of your prediction squares was vetoed — rewrite it to ready up!',
        gameId,
        panel: '',
        tag: `bingo-veto-${gameId}`
    });

    return { success: true };
});

exports.resolveExpiredClaim = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const { gameId, claimId } = request.data || {};
    if (!gameId || !claimId) {
        throw new HttpsError('invalid-argument', 'gameId and claimId are required.');
    }

    const claimRef = db.collection(`activeGames/${gameId}/claims`).doc(claimId);
    const result = await db.runTransaction(async (transaction) => {
        const claimDoc = await transaction.get(claimRef);
        if (!claimDoc.exists) return { resolved: false, reason: 'not-found' };
        const claimData = claimDoc.data();
        if (claimData.status !== 'pending') return { resolved: false, reason: 'already-resolved', status: claimData.status };

        const gameRef = db.collection('activeGames').doc(gameId);
        const gDoc = await transaction.get(gameRef);
        if (!gDoc.exists) return { resolved: false, reason: 'game-not-found' };

        // Always derive voting timer duration from authoritative game settings (never trust client claim fields)
        const settings = normalizeGameSettings(gDoc.data());
        const durationMs = settings.votingTimerSec > 0 ? settings.votingTimerSec * 1000 : 0;
        if (!durationMs) {
            return { resolved: false, reason: 'timer-disabled' };
        }

        // Require authoritative server timestamp (expiresAt or createdAt) before allowing expiry
        const expiresMs = claimData.expiresAt && claimData.expiresAt.toMillis
            ? claimData.expiresAt.toMillis()
            : null;
        const createdMs = claimData.createdAt && claimData.createdAt.toMillis
            ? claimData.createdAt.toMillis()
            : 0;
        const targetEndMs = expiresMs || (createdMs ? createdMs + durationMs : 0);
        if (!targetEndMs) {
            return { resolved: false, reason: 'pending-timestamp', remainingMs: 2000 };
        }

        const nowMs = Date.now();
        // Allow 1.5s grace margin for small client/server clock skew
        if (nowMs + 1500 < targetEndMs) {
            return { resolved: false, reason: 'not-expired', remainingMs: targetEndMs - nowMs };
        }

        const pRef = db.collection(`activeGames/${gameId}/players`).doc(claimData.playerId);
        const pDoc = await transaction.get(pRef);

        const votes = claimData.votes || {};
        let approvals = 0;
        let denials = 0;
        for (const pid in votes) {
            if (votes[pid] === true) approvals++;
            else if (votes[pid] === false) denials++;
        }

        let newStatus = 'expired';
        if (approvals > denials) {
            newStatus = 'approved';
        } else if (denials > approvals) {
            newStatus = 'denied';
        }

        await applyClaimResolution(transaction, gameId, gameRef, gDoc, pRef, pDoc, claimRef, claimData, votes, newStatus, approvals, denials);
        return { resolved: true, status: newStatus };
    });

    return result;
});

exports.deleteChatMessage = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const uid = request.auth.uid;
    const { gameId, messageId } = request.data || {};
    if (!gameId || !messageId) {
        throw new HttpsError('invalid-argument', 'gameId and messageId are required.');
    }

    const gameRef = db.collection('activeGames').doc(gameId);
    const msgRef = db.collection(`activeGames/${gameId}/messages`).doc(messageId);

    const [gameDoc, msgDoc] = await Promise.all([gameRef.get(), msgRef.get()]);
    if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');
    if (!msgDoc.exists) return { success: true, alreadyDeleted: true };

    const gameData = gameDoc.data();
    const msgData = msgDoc.data();
    const isHostOrManager = gameData.creatorId === uid || (Array.isArray(gameData.managers) && gameData.managers.includes(uid));
    const isSender = msgData.senderId === uid;

    if (!isHostOrManager && !isSender) {
        throw new HttpsError('permission-denied', 'Only the host or message author can delete this message.');
    }

    await msgRef.delete();
    return { success: true };
});

function escapeRegexServer(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractMentionsServer(text, playerDocs) {
    const participants = (playerDocs || [])
        .map(d => ({ id: d.id, name: String(d.data().playerName || '').trim() }))
        .filter(p => p.id && p.name)
        .sort((a, b) => b.name.length - a.name.length);

    const mentionedIds = new Set();
    const mentionedNames = [];
    for (const p of participants) {
        const pattern = new RegExp(`(^|\\s)@${escapeRegexServer(p.name)}(?=$|\\s|[.,!?:;\\)\\]])`, 'i');
        if (pattern.test(text) && !mentionedIds.has(p.id)) {
            mentionedIds.add(p.id);
            mentionedNames.push(p.name);
        }
    }
    return {
        mentions: Array.from(mentionedIds).slice(0, 20),
        mentionNames: mentionedNames.slice(0, 20)
    };
}

exports.sendChatMessage = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const uid = request.auth.uid;
    const { gameId, text } = request.data || {};
    if (!gameId || typeof text !== 'string') {
        throw new HttpsError('invalid-argument', 'gameId and text are required.');
    }
    const cleanText = text.trim();
    if (!cleanText || cleanText.length > 500) {
        throw new HttpsError('invalid-argument', 'Message must be between 1 and 500 characters.');
    }

    const gameRef = db.collection('activeGames').doc(gameId);
    const playerRef = db.collection(`activeGames/${gameId}/players`).doc(uid);
    const playersCol = db.collection(`activeGames/${gameId}/players`);
    const [gameDoc, playerDoc, playersSnap] = await Promise.all([gameRef.get(), playerRef.get(), playersCol.get()]);

    if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');
    if (!playerDoc.exists) throw new HttpsError('permission-denied', 'You are not a player in this game.');

    const gameData = gameDoc.data();
    if (gameData.mutedPlayers && gameData.mutedPlayers[uid]) {
        throw new HttpsError('permission-denied', 'You are muted in this game chat.');
    }

    // Simple server-side cooldown (800ms)
    const now = Date.now();
    const lastSentAt = playerDoc.data().lastChatSentAt || 0;
    if (now - lastSentAt < 800) {
        throw new HttpsError('resource-exhausted', 'Slow down! Wait a moment before sending another message.');
    }

    const senderName = String(playerDoc.data().playerName || 'Player').slice(0, 60);
    // Recompute mentions strictly server-side from actual players in the game
    const { mentions: safeMentions, mentionNames: safeMentionNames } = extractMentionsServer(cleanText, playersSnap.docs);

    const [msgRef] = await Promise.all([
        db.collection(`activeGames/${gameId}/messages`).add({
            senderId: uid,
            senderName,
            text: cleanText,
            mentions: safeMentions,
            mentionNames: safeMentionNames,
            clientCreatedAt: now,
            createdAt: FieldValue.serverTimestamp()
        }),
        playerRef.update({ lastChatSentAt: now }).catch(() => {})
    ]);

    // Notify tagged players (never notify self)
    const mentionRecipients = safeMentions.filter(id => id !== uid);
    if (mentionRecipients.length > 0) {
        await sendPushToUsers(mentionRecipients, 'chatMention', {
            type: 'chatMention',
            title: `${senderName} mentioned you`,
            body: cleanText.slice(0, 140),
            gameId,
            panel: 'chat',
            tag: `bingo-mention-${gameId}`
        });
    }

    return { success: true, id: msgRef.id };
});

exports.muteChatPlayer = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const adminUid = request.auth.uid;
    const { gameId, targetPlayerId, muted } = request.data || {};
    if (!gameId || !targetPlayerId || typeof muted !== 'boolean') {
        throw new HttpsError('invalid-argument', 'gameId, targetPlayerId, and muted (boolean) are required.');
    }

    const gameRef = db.collection('activeGames').doc(gameId);
    const targetPlayerRef = db.collection(`activeGames/${gameId}/players`).doc(targetPlayerId);
    await db.runTransaction(async (transaction) => {
        const [gameDoc, targetPlayerDoc] = await Promise.all([
            transaction.get(gameRef),
            transaction.get(targetPlayerRef)
        ]);
        if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');

        const gameData = gameDoc.data();
        const isCreator = gameData.creatorId === adminUid;
        const managers = Array.isArray(gameData.managers) ? gameData.managers : [];
        const isAdmin = isCreator || managers.includes(adminUid);
        if (!isAdmin) {
            throw new HttpsError('permission-denied', 'Only game admins can mute or unmute players.');
        }
        if (targetPlayerId === gameData.creatorId) {
            throw new HttpsError('permission-denied', 'Cannot mute the game creator.');
        }
        if (targetPlayerId === adminUid) {
            throw new HttpsError('invalid-argument', 'You cannot mute yourself.');
        }
        if (!isCreator && managers.includes(targetPlayerId)) {
            throw new HttpsError('permission-denied', 'Only the game creator can mute another manager.');
        }

        const mutedPlayers = { ...(gameData.mutedPlayers || {}) };
        if (muted) {
            if (!targetPlayerDoc.exists) {
                throw new HttpsError('not-found', 'Target player is not in this game.');
            }
            const verifiedName = String(targetPlayerDoc.data().playerName || 'Player').trim().slice(0, 60) || 'Player';
            mutedPlayers[targetPlayerId] = {
                mutedAt: Date.now(),
                mutedBy: adminUid,
                playerName: verifiedName
            };
        } else {
            delete mutedPlayers[targetPlayerId];
        }

        transaction.update(gameRef, { mutedPlayers });
    });

    return { success: true, muted };
});

exports.sendGameInvite = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const senderId = request.auth.uid;
    const { friendId, gameId } = request.data || {};
    if (!friendId || !gameId) {
        throw new HttpsError('invalid-argument', 'friendId and gameId are required.');
    }
    if (friendId === senderId) {
        throw new HttpsError('invalid-argument', 'You cannot invite yourself.');
    }

    const [senderDoc, friendDoc, gameDoc, senderPlayerDoc] = await Promise.all([
        db.collection('users').doc(senderId).get(),
        db.collection('users').doc(friendId).get(),
        db.collection('activeGames').doc(gameId).get(),
        db.collection(`activeGames/${gameId}/players`).doc(senderId).get()
    ]);
    if (!friendDoc.exists) throw new HttpsError('not-found', 'Recipient user not found.');
    if (!gameDoc.exists || gameDoc.data().winner) {
        throw new HttpsError('failed-precondition', 'This game is no longer active.');
    }
    if (gameDoc.data().creatorId !== senderId && !senderPlayerDoc.exists) {
        throw new HttpsError('permission-denied', 'You must be part of the game to invite players.');
    }

    const existingInvites = Array.isArray(friendDoc.data().gameInvites) ? friendDoc.data().gameInvites : [];
    if (existingInvites.some(inv => inv && inv.gameId === gameId)) {
        return { success: true, alreadyInvited: true };
    }

    const senderName = String((senderDoc.exists && senderDoc.data().displayName) || 'A friend').slice(0, 60);
    await db.collection('users').doc(friendId).update({
        gameInvites: FieldValue.arrayUnion({
            gameId,
            from: senderName,
            timestamp: Date.now()
        })
    });

    await sendPushToUsers([friendId], 'gameInvite', {
        type: 'gameInvite',
        title: 'Bingo Game Invite',
        body: `${senderName} invited you to join a Bingo game!`,
        gameId,
        panel: '',
        tag: `bingo-invite-${gameId}`
    });

    return { success: true };
});

exports.onClaimCreated = onDocumentCreated("activeGames/{gameId}/claims/{claimId}", async (event) => {
    const claimData = event.data?.data();
    if (!claimData || claimData.status !== 'pending') return;

    const gameId = event.params.gameId;
    const gameDoc = await db.collection('activeGames').doc(gameId).get();
    if (!gameDoc.exists || gameDoc.data().winner) return;
    const gameData = gameDoc.data();

    const rareTier = claimData.isRare ? getRareTierConfig(claimData.rareTier || 'ultra') : null;
    const isStealAttempt = Boolean(
        rareTier && rareTier.claimMode === 'exclusive_steal' &&
        gameData[rareTier.field]?.[claimData.squareIndex]?.state === 'claimed'
    );
    const defendingOwnerId = isStealAttempt ? gameData[rareTier.field][claimData.squareIndex].claimedBy : null;

    let sqText = '';
    if (claimData.isRare && rareTier) {
        sqText = gameData[rareTier.field]?.[claimData.squareIndex]?.text || `a ${rareTier.label} phrase`;
    } else {
        const claimantDoc = await db.collection(`activeGames/${gameId}/players`).doc(claimData.playerId).get();
        sqText = claimantDoc.exists
            ? (claimantDoc.data().customBoard?.[claimData.squareIndex]?.text || 'a square')
            : 'a square';
    }

    const playersSnap = await db.collection(`activeGames/${gameId}/players`).get();
    const recipients = playersSnap.docs
        .map(d => d.id)
        .filter(pid => pid !== claimData.playerId && pid !== defendingOwnerId);

    if (recipients.length === 0) return;

    await sendPushToUsers(recipients, 'claimVote', {
        type: 'claimVote',
        title: 'New Claim Needs Your Vote',
        body: `${claimData.playerName || 'A player'} submitted evidence for "${sqText.slice(0, 90)}"`,
        gameId,
        panel: 'claims',
        tag: `bingo-claim-${gameId}`
    });
});

exports.onGameStarted = onDocumentUpdated("activeGames/{gameId}", async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    if (!before || !after) return;

    // Only trigger when transitioning from drafting -> active
    if (before.phase !== 'drafting' || after.phase !== 'active') return;

    const gameId = event.params.gameId;
    const starterUid = after.startedBy || after.creatorId || null;
    const playersSnap = await db.collection(`activeGames/${gameId}/players`).get();
    const recipients = playersSnap.docs
        .map(d => d.id)
        .filter(pid => pid !== starterUid);

    if (recipients.length === 0) return;

    await sendPushToUsers(recipients, 'gameStarted', {
        type: 'gameStarted',
        title: 'Bingo Game Started!',
        body: 'Drafting is complete — jump in and play!',
        gameId,
        panel: '',
        tag: `bingo-started-${gameId}`
    });
});

/**
 * Scheduled server-side sweeper: resolves expired pending claims even when
 * zero players have the browser open (supports multi-hour / multi-day async games).
 */
exports.sweepExpiredClaims = onSchedule("every 5 minutes", async () => {
    const nowMs = Date.now();
    const gamesSnap = await db.collection('activeGames').where('winner', '==', null).get();
    if (gamesSnap.empty) return;

    for (const gameDoc of gamesSnap.docs) {
        const gameData = gameDoc.data();
        const settings = normalizeGameSettings(gameData);
        const durationMs = settings.votingTimerSec > 0 ? settings.votingTimerSec * 1000 : 0;
        if (!durationMs) continue;

        const gameId = gameDoc.id;
        const claimsSnap = await db.collection(`activeGames/${gameId}/claims`).where('status', '==', 'pending').get();
        if (claimsSnap.empty) continue;

        for (const cDoc of claimsSnap.docs) {
            const cData = cDoc.data();
            const expiresMs = cData.expiresAt && cData.expiresAt.toMillis
                ? cData.expiresAt.toMillis()
                : (cData.createdAt && cData.createdAt.toMillis ? cData.createdAt.toMillis() + durationMs : 0);
            if (!expiresMs || nowMs < expiresMs) continue;

            try {
                await db.runTransaction(async (transaction) => {
                    const freshClaim = await transaction.get(cDoc.ref);
                    if (!freshClaim.exists || freshClaim.data().status !== 'pending') return;
                    const freshGame = await transaction.get(gameDoc.ref);
                    if (!freshGame.exists || freshGame.data().winner) return;

                    const claimData = freshClaim.data();
                    const pRef = db.collection(`activeGames/${gameId}/players`).doc(claimData.playerId);
                    const pDoc = await transaction.get(pRef);

                    const votes = claimData.votes || {};
                    let approvals = 0;
                    let denials = 0;
                    for (const pid in votes) {
                        if (votes[pid] === true) approvals++;
                        else if (votes[pid] === false) denials++;
                    }
                    let newStatus = 'expired';
                    if (approvals > denials) newStatus = 'approved';
                    else if (denials > approvals) newStatus = 'denied';

                    await applyClaimResolution(transaction, gameId, gameDoc.ref, freshGame, pRef, pDoc, cDoc.ref, claimData, votes, newStatus, approvals, denials);
                });
            } catch (err) {
                console.warn(`sweepExpiredClaims failed on ${gameId}/${cDoc.id}:`, err.message || err);
            }
        }
    }
});