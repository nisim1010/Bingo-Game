const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
admin.initializeApp({
    storageBucket: "phrasebingo.firebasestorage.app"
});
const db = admin.firestore();
const storage = admin.storage();

function hasValidBingo(markedCells) {
    if (!Array.isArray(markedCells) || markedCells.length !== 5) return false;
    for (let i = 0; i < 5; i++) {
        if (markedCells[i] === "TTTTT" || markedCells.every(row => row && row[i] === 'T')) {
            return true;
        }
    }
    if (markedCells.every((r, i) => r && r[i] === 'T') || markedCells.every((r, i) => r && r[4 - i] === 'T')) {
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
            // Find the player claiming bingo
            const playerDoc = await transaction.get(db.collection(`activeGames/${gameId}/players`).doc(uid));
            if (!playerDoc.exists) throw new HttpsError('not-found', 'You are not a player in this game.');
            if (!hasValidBingo(playerDoc.data().markedCells)) {
                throw new HttpsError('failed-precondition', 'You do not have a valid 5-in-a-row Bingo.');
            }
            const playerName = playerDoc.data().playerName;
            // Mark the winner (This updates everyone's UI instantly)
            transaction.update(gameRef, { winner: playerName });
            
            // Add 1000 bonus score to the winner
            const currentScore = playerDoc.data().score || 0;
            transaction.update(playerDoc.ref, { score: currentScore + 1000 });

            return { ...data, winner: playerName, winnerId: uid };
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
        for (const pDoc of playersSnap.docs) {
            const pId = pDoc.id;
            const pScore = pDoc.data().score || 0;
            const userRef = db.collection('users').doc(pId);
            const userDoc = await userRef.get();
            if (userDoc.exists) {
                const userData = userDoc.data();
                const existingStats = userData.stats || {};
                const modesPlayed = { ...(existingStats.modesPlayed || {}) };
                modesPlayed[mode] = (modesPlayed[mode] || 0) + 1;
                const stats = {
                    gamesPlayed: (existingStats.gamesPlayed || 0) + 1,
                    gamesWon: (existingStats.gamesWon || 0) + (pId === uid ? 1 : 0),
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
    const { gameId, index } = request.data;
    if (!gameId || index === undefined) throw new HttpsError('invalid-argument', 'Game ID and index are required.');

    const gameRef = db.collection('activeGames').doc(gameId);
    const playerRef = db.collection(`activeGames/${gameId}/players`).doc(playerId);

    await db.runTransaction(async (transaction) => {
        const gameDoc = await transaction.get(gameRef);
        const playerDoc = await transaction.get(playerRef);
        if (!gameDoc.exists || !playerDoc.exists) throw new HttpsError('not-found', 'Game or player not found.');

        const gameData = gameDoc.data();
        const playerData = playerDoc.data();

        if (gameData.rarePhrases[index].claimedBy === null) {
            const updatedRarePhrases = [...gameData.rarePhrases];
            updatedRarePhrases[index] = { ...updatedRarePhrases[index], claimedBy: playerId, claimedByName: playerData.playerName };
            const newScore = (playerData.score || 0) + 300;
            transaction.update(gameRef, { rarePhrases: updatedRarePhrases });
            transaction.update(playerRef, { score: newScore });
        } else {
            throw new HttpsError('failed-precondition', 'Phrase already claimed.');
        }
    });
    return { success: true };
});

exports.unclaimRarePhrase = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const playerId = request.auth.uid;
    const { gameId, index } = request.data;
    if (!gameId || index === undefined) throw new HttpsError('invalid-argument', 'Game ID and index are required.');

    const gameRef = db.collection('activeGames').doc(gameId);
    const playerRef = db.collection(`activeGames/${gameId}/players`).doc(playerId);

    await db.runTransaction(async (transaction) => {
        const gameDoc = await transaction.get(gameRef);
        const playerDoc = await transaction.get(playerRef);
        if (!gameDoc.exists || !playerDoc.exists) throw new HttpsError('not-found', 'Game or player not found.');

        const gameData = gameDoc.data();
        const playerData = playerDoc.data();

        if (gameData.rarePhrases[index].claimedBy === playerId) {
            const updatedRarePhrases = [...gameData.rarePhrases];
            updatedRarePhrases[index] = { ...updatedRarePhrases[index], claimedBy: null, claimedByName: null };
            const newScore = Math.max(0, (playerData.score || 0) - 300);
            transaction.update(gameRef, { rarePhrases: updatedRarePhrases });
            transaction.update(playerRef, { score: newScore });
        } else {
            throw new HttpsError('failed-precondition', 'You do not own this phrase.');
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
    if (claimData.isRare) {
        const rarePhrases = [...gDoc.data().rarePhrases];
        const rareSquare = rarePhrases[claimData.squareIndex];

        if (newStatus === 'approved') {
            const netApprovals = approvals - denials;

            if (rareSquare.state === 'claimed' && rareSquare.claimedBy && rareSquare.claimedBy !== claimData.playerId) {
                const prevOwnerRef = db.collection(`activeGames/${gameId}/players`).doc(rareSquare.claimedBy);
                const prevOwnerDoc = await transaction.get(prevOwnerRef);
                if (prevOwnerDoc.exists) {
                    transaction.update(prevOwnerRef, { score: Math.max(0, (prevOwnerDoc.data().score || 0) - 300) });
                }
            }

            rareSquare.state = 'claimed';
            rareSquare.claimedBy = claimData.playerId;
            rareSquare.claimedByName = claimData.playerName;
            rareSquare.netApprovals = netApprovals;
            if (pDoc.exists) {
                transaction.update(pRef, { score: (pDoc.data().score || 0) + 300 });
            }
            transaction.update(gameRef, { rarePhrases });
        } else if (newStatus === 'denied') {
            const pState = { ...(rareSquare.playerStates || {}) };
            pState[claimData.playerId] = (pState[claimData.playerId] || 0) + 1;
            rareSquare.playerStates = pState;

            if (rareSquare.state === 'pending_claim') {
                rareSquare.state = 'draft';
            }
            transaction.update(gameRef, { rarePhrases });
        } else if (newStatus === 'expired') {
            // Timeout draw / no votes: reset pending state without penalty
            if (rareSquare.state === 'pending_claim') {
                rareSquare.state = 'draft';
                transaction.update(gameRef, { rarePhrases });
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

                let oldScore = 0;
                let newScore = 0;
                const mCellsOld = pDoc.data().markedCells;
                for (let r = 0; r < 5; r++) {
                    for (let c = 0; c < 5; c++) {
                        if (mCellsOld[r][c] === 'T') {
                            oldScore += 100;
                            if (c < 4 && mCellsOld[r][c + 1] === 'T') oldScore += 50;
                            if (r < 4 && mCellsOld[r + 1][c] === 'T') oldScore += 50;
                        }
                        if (markedCells[r][c] === 'T') {
                            newScore += 100;
                            if (c < 4 && markedCells[r][c + 1] === 'T') newScore += 50;
                            if (r < 4 && markedCells[r + 1][c] === 'T') newScore += 50;
                        }
                    }
                }

                const scoreDelta = newScore - oldScore;
                updateData.markedCells = markedCells;
                updateData.score = (pDoc.data().score || 0) + scoreDelta;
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

    const isStealAttempt = claimData.isRare && gDoc.data().rarePhrases?.[claimData.squareIndex]?.state === 'claimed';
    const defendingOwnerId = isStealAttempt ? gDoc.data().rarePhrases[claimData.squareIndex].claimedBy : null;

    // Exclude offline/disconnected players (no heartbeat in last 60s) unless they already voted
    const nowMs = Date.now();
    let activeEligibleVoters = 0;
    playersSnapshot.docs.forEach(docSnap => {
        const pid = docSnap.id;
        if (pid === claimData.playerId || pid === defendingOwnerId) return;
        const pData = docSnap.data();
        const alreadyVoted = newVotes[pid] !== undefined;
        const lastSeenMs = pData.lastSeen && pData.lastSeen.toMillis ? pData.lastSeen.toMillis() : null;
        const isOnline = !lastSeenMs || (nowMs - lastSeenMs) <= OFFLINE_THRESHOLD_MS;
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

exports.voteOnClaim = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const voterId = request.auth.uid;
    const { gameId, claimId, isApprove } = request.data;
    
    if (!gameId || !claimId || isApprove === undefined) {
        throw new HttpsError('invalid-argument', 'gameId, claimId, and isApprove are required.');
    }

    const claimRef = db.collection(`activeGames/${gameId}/claims`).doc(claimId);

    await db.runTransaction(async (transaction) => {
        const claimDoc = await transaction.get(claimRef);
        if (!claimDoc.exists) throw new HttpsError('not-found', 'Claim not found');
        const claimData = claimDoc.data();
        if (claimData.status !== 'pending') throw new HttpsError('failed-precondition', 'Claim no longer pending');
        if (claimData.playerId === voterId) throw new HttpsError('permission-denied', 'You cannot vote on your own claim');

        if (claimData.isRare) {
            const gDoc = await transaction.get(db.collection('activeGames').doc(gameId));
            const rareSquare = gDoc.exists ? gDoc.data().rarePhrases?.[claimData.squareIndex] : null;
            if (rareSquare && rareSquare.state === 'claimed' && rareSquare.claimedBy === voterId) {
                throw new HttpsError('permission-denied', 'You cannot vote while defending your own Ultra Rare phrase');
            }
        }
        
        await evaluateClaimStatus(transaction, gameId, claimRef, claimData, voterId, isApprove);
    });
    return { success: true };
});

exports.vetoSquare = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const voterId = request.auth.uid;
    const { gameId, targetPlayerId, squareIndex } = request.data;

    if (!gameId || !targetPlayerId || squareIndex === undefined || squareIndex === null) {
        throw new HttpsError('invalid-argument', 'gameId, targetPlayerId, and squareIndex are required.');
    }
    if (targetPlayerId === voterId) {
        throw new HttpsError('permission-denied', 'You cannot veto your own square.');
    }

    const gameRef = db.collection('activeGames').doc(gameId);
    const targetPlayerRef = db.collection(`activeGames/${gameId}/players`).doc(targetPlayerId);

    await db.runTransaction(async (transaction) => {
        const gameDoc = await transaction.get(gameRef);
        if (!gameDoc.exists) throw new HttpsError('not-found', 'Game not found.');
        if (gameDoc.data().phase !== 'drafting') {
            throw new HttpsError('failed-precondition', 'Vetoes are only allowed during the drafting phase.');
        }

        const targetDoc = await transaction.get(targetPlayerRef);
        if (!targetDoc.exists) throw new HttpsError('not-found', 'Target player not found.');

        const targetData = targetDoc.data();
        if (!Array.isArray(targetData.customBoard) || !targetData.customBoard[squareIndex]) {
            throw new HttpsError('invalid-argument', 'Invalid square index.');
        }

        const updatedBoard = [...targetData.customBoard];
        const sq = { ...updatedBoard[squareIndex] };
        sq.vetoCount = (sq.vetoCount || 0) + 1;
        sq.state = 'vetoed';
        sq.vetoedText = sq.text;
        updatedBoard[squareIndex] = sq;

        transaction.update(targetPlayerRef, {
            customBoard: updatedBoard,
            isReady: false
        });
    });

    return { success: true };
});

exports.resolveExpiredClaim = onCall(async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be logged in.');
    const { gameId, claimId } = request.data;
    if (!gameId || !claimId) {
        throw new HttpsError('invalid-argument', 'gameId and claimId are required.');
    }

    const claimRef = db.collection(`activeGames/${gameId}/claims`).doc(claimId);
    const result = await db.runTransaction(async (transaction) => {
        const claimDoc = await transaction.get(claimRef);
        if (!claimDoc.exists) return { resolved: false, reason: 'not-found' };
        const claimData = claimDoc.data();
        if (claimData.status !== 'pending') return { resolved: false, reason: 'already-resolved', status: claimData.status };

        const durationMs = claimData.votingDurationMs || DEFAULT_VOTING_DURATION_MS;
        const createdMs = claimData.createdAt && claimData.createdAt.toMillis
            ? claimData.createdAt.toMillis()
            : (claimData.clientCreatedAt || 0);
        const nowMs = Date.now();
        // Allow 1.5s grace margin for small client/server clock skew
        if (createdMs > 0 && nowMs + 1500 < createdMs + durationMs) {
            return { resolved: false, reason: 'not-expired', remainingMs: (createdMs + durationMs) - nowMs };
        }

        const pRef = db.collection(`activeGames/${gameId}/players`).doc(claimData.playerId);
        const pDoc = await transaction.get(pRef);
        const gameRef = db.collection('activeGames').doc(gameId);
        const gDoc = await transaction.get(gameRef);
        if (!gDoc.exists) return { resolved: false, reason: 'game-not-found' };

        const votes = claimData.votes || {};
        let approvals = 0;
        let denials = 0;
        for (const pid in votes) {
            if (votes[pid]) approvals++;
            else denials++;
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