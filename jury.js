import { db, storage, functions } from './firebase.js';
import { doc, getDoc, updateDoc, getDocs, collection, query, where, onSnapshot, deleteDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { ref, uploadBytes, getDownloadURL, deleteObject } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { state, registerListener, clearListener } from './stateManager.js';
import { ui, showMessage, showToast, openImageLightbox, updateTabNotification, playNotificationSound } from './ui.js';
import { getGameSettings, isScoreEnabled, formatTimerLabel, formatCountdownDuration, isAsyncVotingTimer } from './gameSettings.js';

export const VOTING_DURATION_MS = 75000;
const OFFLINE_THRESHOLD_MS = 60000;
const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB raw safety cap
const MAX_IMAGE_DIM = 1280;

export let selectedEvidenceFiles = [];

let pasteHandlerBound = false;
let dropzoneBound = false;
let evidenceModalSessionId = 0;
let pendingImageProcessing = Promise.resolve();
const resolvingClaimIds = new Set();
const alertedClaimIds = new Set();
const urgentAlertedClaimIds = new Set();
const knownOwnClaimStatuses = new Map();

function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function compressImageFile(file) {
    if (!file.type || !file.type.startsWith('image/')) {
        throw new Error(`"${file.name || 'File'}" is not an image.`);
    }
    if (file.size > MAX_RAW_IMAGE_BYTES) {
        throw new Error(`"${file.name || 'Image'}" is larger than 15 MB.`);
    }

    // Keep GIFs untouched so animations stay intact if small enough
    if (file.type === 'image/gif' && file.size <= 3 * 1024 * 1024) {
        return file;
    }

    return new Promise((resolve) => {
        const img = new Image();
        const objectUrl = URL.createObjectURL(file);
        img.onload = () => {
            URL.revokeObjectURL(objectUrl);
            let { width, height } = img;
            if (width <= MAX_IMAGE_DIM && height <= MAX_IMAGE_DIM && file.size <= 350 * 1024) {
                resolve(file);
                return;
            }
            const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(width, height));
            const targetW = Math.max(1, Math.round(width * scale));
            const targetH = Math.max(1, Math.round(height * scale));

            const canvas = document.createElement('canvas');
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                resolve(file);
                return;
            }
            ctx.drawImage(img, 0, 0, targetW, targetH);

            canvas.toBlob((blob) => {
                if (!blob) {
                    resolve(file);
                    return;
                }
                const baseName = (file.name || 'pasted_image').replace(/\.[^.]+$/, '');
                const compressed = new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
                resolve(compressed.size < file.size ? compressed : file);
            }, 'image/jpeg', 0.82);
        };
        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            resolve(file);
        };
        img.src = objectUrl;
    });
}

function setUploadStatus(text, isError = false) {
    if (!ui.evidenceUploadStatus) return;
    ui.evidenceUploadStatus.textContent = text;
    ui.evidenceUploadStatus.className = isError
        ? 'text-xs text-red-400 mt-2 empty:hidden'
        : 'text-xs text-blue-300 mt-2 empty:hidden';
}

async function addEvidenceFiles(rawFiles, sourceLabel = 'Image', sessionId = evidenceModalSessionId) {
    const arr = Array.from(rawFiles || []);
    if (arr.length === 0) return;

    const work = (async () => {
        setUploadStatus(`Processing ${arr.length} image${arr.length > 1 ? 's' : ''}...`);
        let added = 0;
        const errors = [];

        for (const file of arr) {
            try {
                const processed = await compressImageFile(file);
                if (sessionId !== evidenceModalSessionId) return;
                selectedEvidenceFiles.push(processed);
                added++;
            } catch (err) {
                errors.push(err.message);
            }
        }

        if (sessionId !== evidenceModalSessionId) return;
        renderEvidencePreviews();

        if (errors.length > 0) {
            setUploadStatus(errors.join(' '), true);
        } else if (added > 0) {
            setUploadStatus(`${sourceLabel} attached (${selectedEvidenceFiles.length} total). Ready to submit.`);
        } else {
            setUploadStatus('');
        }
    })();

    pendingImageProcessing = pendingImageProcessing.then(() => work, () => work);
    await work;
}

function ensureEvidencePasteAndDropListeners() {
    if (!pasteHandlerBound) {
        pasteHandlerBound = true;
        document.addEventListener('paste', async (event) => {
            if (!ui.evidenceModal || ui.evidenceModal.classList.contains('hidden')) return;
            const items = event.clipboardData?.items;
            if (!items) return;

            const pastedImages = [];
            for (const item of items) {
                if (item.kind === 'file' && item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) pastedImages.push(file);
                }
            }

            if (pastedImages.length > 0) {
                event.preventDefault();
                await addEvidenceFiles(pastedImages, 'Pasted image');
            }
        });
    }

    if (!dropzoneBound && ui.evidenceDropzone) {
        dropzoneBound = true;
        const zone = ui.evidenceDropzone;
        ['dragenter', 'dragover'].forEach(evtName => {
            zone.addEventListener(evtName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                zone.classList.add('border-purple-400', 'bg-purple-900/25');
            });
        });
        ['dragleave', 'drop'].forEach(evtName => {
            zone.addEventListener(evtName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                zone.classList.remove('border-purple-400', 'bg-purple-900/25');
            });
        });
        zone.addEventListener('drop', async (e) => {
            const droppedFiles = e.dataTransfer?.files;
            if (droppedFiles && droppedFiles.length > 0) {
                await addEvidenceFiles(droppedFiles, 'Dropped image');
            }
        });
    }
}

export function openEvidenceModal(squareIndex, isRare = false, rareTier = 'ultra') {
    if (!state.currentGameData) return;
    if (state.currentGameData.winner) {
        showMessage("Game Over", "This game has already ended.");
        return;
    }
    let sq = null;
    if (isRare) {
        sq = rareTier === 'shared'
            ? state.currentGameData.sharedRares?.[squareIndex]
            : state.currentGameData.rarePhrases?.[squareIndex];
    } else {
        sq = state.currentPlayers.find(p => p.id === state.playerId)?.customBoard?.[squareIndex];
    }
    if (!sq) return;

    ensureEvidencePasteAndDropListeners();
    evidenceModalSessionId++;
    const currentSession = evidenceModalSessionId;

    const tierLabel = isRare ? (rareTier === 'shared' ? '[Shared Rare] ' : '[Ultra Rare] ') : '';
    ui.evidenceSquareText.textContent = `${tierLabel}${sq.text}`;
    const attemptsUsed = isRare
        ? ((sq.playerStates && sq.playerStates[state.playerId]) || 0)
        : (sq.appealCount || 0);
    if (attemptsUsed > 0) {
        const attemptsLeft = Math.max(0, 3 - attemptsUsed);
        ui.evidenceSquareText.innerHTML += `<br><span class="text-red-400 text-xs">Appeals remaining: ${attemptsLeft}</span>`;
    }

    ui.evidenceSquareIndex.value = squareIndex;
    ui.evidenceSquareIndex.dataset.isRare = isRare ? "true" : "false";
    ui.evidenceSquareIndex.dataset.rareTier = isRare ? rareTier : "";
    ui.evidenceInput.value = '';
    setUploadStatus('');

    selectedEvidenceFiles = [];
    if (ui.evidenceImageInput) {
        ui.evidenceImageInput.value = '';
        ui.evidenceImageInput.onchange = async (event) => {
            const picked = Array.from(event.target.files || []);
            event.target.value = '';
            if (picked.length > 0) {
                await addEvidenceFiles(picked, 'Image', currentSession);
            }
        };
    }
    renderEvidencePreviews();

    ui.evidenceModal.classList.remove('hidden');
}

export function renderEvidencePreviews() {
    if (!ui.evidenceImagePreviewContainer) return;
    ui.evidenceImagePreviewContainer.innerHTML = '';
    selectedEvidenceFiles.forEach((file, index) => {
        const wrap = document.createElement('div');
        wrap.className = 'relative group bg-gray-900 rounded border border-gray-600 overflow-hidden';

        const img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.className = 'w-full h-20 object-cover cursor-zoom-in';
        img.onclick = () => openImageLightbox(img.src);

        const sizeBadge = document.createElement('span');
        sizeBadge.className = 'absolute bottom-1 left-1 bg-black/75 text-gray-200 text-[10px] px-1 rounded';
        sizeBadge.textContent = formatFileSize(file.size);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.title = 'Remove image';
        removeBtn.className = 'absolute top-1 right-1 bg-red-600 hover:bg-red-700 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs font-bold shadow';
        removeBtn.innerHTML = '&times;';
        removeBtn.onclick = (e) => {
            e.stopPropagation();
            selectedEvidenceFiles.splice(index, 1);
            renderEvidencePreviews();
            if (selectedEvidenceFiles.length === 0) setUploadStatus('');
        };

        wrap.appendChild(img);
        wrap.appendChild(sizeBadge);
        wrap.appendChild(removeBtn);
        ui.evidenceImagePreviewContainer.appendChild(wrap);
    });
}

function getClaimTiming(claim) {
    const settings = getGameSettings(state.currentGameData);
    const durationMs = settings.votingTimerSec > 0
        ? settings.votingTimerSec * 1000
        : (claim.votingDurationMs > 0 ? claim.votingDurationMs : 0);
    if (!durationMs || durationMs <= 0) {
        return { noTimer: true, durationMs: 0, remainingMs: Infinity, remainingSec: null, pct: 100 };
    }
    const expiresMs = claim.expiresAt && typeof claim.expiresAt.toMillis === 'function'
        ? claim.expiresAt.toMillis()
        : null;
    const createdMs = claim.createdAt && claim.createdAt.toMillis
        ? claim.createdAt.toMillis()
        : (claim.clientCreatedAt || Date.now());
    const targetEndMs = expiresMs || (createdMs + durationMs);
    const remainingMs = Math.min(durationMs, Math.max(0, targetEndMs - Date.now()));
    const remainingSec = Math.ceil(remainingMs / 1000);
    const pct = Math.max(0, Math.min(100, (remainingMs / durationMs) * 100));
    return { noTimer: false, durationMs, remainingMs, remainingSec, pct };
}

function getDefendingOwnerId(claim) {
    if (!claim || !claim.isRare) return null;
    if ((claim.rareTier || 'ultra') !== 'ultra') return null;
    if (claim.defendingOwnerId) return claim.defendingOwnerId;
    const rareSq = state.currentGameData?.rarePhrases?.[claim.squareIndex];
    if (rareSq && rareSq.state === 'claimed' && rareSq.claimedBy && rareSq.claimedBy !== claim.playerId) {
        return rareSq.claimedBy;
    }
    return null;
}

function getEligibleVoterInfo(claim) {
    const players = state.currentPlayers || [];
    const votes = claim.votes || {};
    const settings = getGameSettings(state.currentGameData);
    const asyncMode = isAsyncVotingTimer(settings.votingTimerSec);
    const defendingOwnerId = getDefendingOwnerId(claim);
    const nowMs = Date.now();

    const eligible = [];
    const waitingOn = [];
    const offlineExcluded = [];

    players.forEach(p => {
        if (p.id === claim.playerId || p.id === defendingOwnerId) return;
        const alreadyVoted = votes[p.id] !== undefined;
        const lastSeenMs = p.lastSeen && p.lastSeen.toMillis ? p.lastSeen.toMillis() : null;
        const isOnline = asyncMode || !lastSeenMs || (nowMs - lastSeenMs) <= OFFLINE_THRESHOLD_MS;

        if (alreadyVoted || isOnline) {
            eligible.push(p);
            if (!alreadyVoted) waitingOn.push(p.playerName);
        } else {
            offlineExcluded.push(p.playerName);
        }
    });

    return {
        jurySize: Math.max(1, eligible.length),
        waitingOn,
        offlineExcluded,
        defendingOwnerId
    };
}

function canCurrentUserVote(claim) {
    if (!state.playerId || claim.playerId === state.playerId) return false;
    if (claim.votes && claim.votes[state.playerId] !== undefined) return false;
    const defendingOwnerId = getDefendingOwnerId(claim);
    if (defendingOwnerId && defendingOwnerId === state.playerId) {
        return false;
    }
    return true;
}

export async function showClaimStats(squareIndex, sq, isRare = false, forcePending = false, rareTier = 'ultra') {
    try {
        const targetStatus = forcePending ? 'pending' : (sq.state === 'claimed' ? 'approved' : 'pending');
        const claimsRef = collection(db, `activeGames/${state.gameId}/claims`);
        let q;
        if (isRare) {
            if (rareTier === 'shared') {
                q = query(claimsRef, where("playerId", "==", state.playerId), where("squareIndex", "==", squareIndex), where("isRare", "==", true), where("status", "==", targetStatus));
            } else if (targetStatus === 'pending') {
                q = query(claimsRef, where("playerId", "==", state.playerId), where("squareIndex", "==", squareIndex), where("isRare", "==", true), where("status", "==", "pending"));
            } else {
                q = query(claimsRef, where("squareIndex", "==", squareIndex), where("isRare", "==", true), where("status", "==", "approved"));
            }
        } else {
            q = query(claimsRef, where("playerId", "==", state.playerId), where("squareIndex", "==", squareIndex), where("isRare", "==", false), where("status", "==", targetStatus));
        }

        const snapshot = await getDocs(q);
        const matchedDoc = isRare
            ? snapshot.docs.find(d => (d.data().rareTier || 'ultra') === rareTier)
            : snapshot.docs[0];

        if (!matchedDoc) {
            showMessage("Claim Stats", "No claim record found for this square.");
            return;
        }

        const claim = matchedDoc.data();
        const votes = claim.votes || {};

        let approvals = 0;
        let denials = 0;
        for (const voterId in votes) {
            if (votes[voterId] === true) approvals++;
            else if (votes[voterId] === false) denials++;
        }

        let thirdBoxHtml = '';
        let withdrawHtml = '';
        let timerHtml = '';
        if (targetStatus === 'pending') {
            const voterInfo = getEligibleVoterInfo(claim);
            const remainingVotes = Math.max(0, voterInfo.jurySize - (approvals + denials));
            const { noTimer, remainingMs } = getClaimTiming(claim);
            const timeLabel = noTimer ? 'No timer (waits for votes)' : `<strong>${formatCountdownDuration(remainingMs)}</strong>`;
            timerHtml = `<p class="text-sm text-amber-300 mb-3">⏱️ Time remaining: ${timeLabel}${voterInfo.waitingOn.length ? ` · Waiting on: ${voterInfo.waitingOn.join(', ')}` : ''}</p>`;
            thirdBoxHtml = `
                <div class="bg-gray-700 p-2 rounded text-gray-300">
                    <span class="block text-2xl font-bold">${remainingVotes}</span> Remaining
                </div>
            `;
            if (claim.playerId === state.playerId) {
                withdrawHtml = `
                    <div class="mt-4">
                        <button id="withdraw-claim-btn" class="bg-red-700 hover:bg-red-600 text-white font-bold py-2 px-4 rounded w-full transition">Withdraw Claim (Avoid Penalty)</button>
                    </div>
                `;
            }
        } else {
            const appealCount = sq.appealCount || 0;
            thirdBoxHtml = `
                <div class="bg-blue-900/50 p-2 rounded text-blue-400">
                    <span class="block text-2xl font-bold">${appealCount}</span> Appeals
                </div>
            `;
        }

        const statsHtml = `
            <div class="text-center mt-4">
                <p class="text-xl font-bold text-gray-200 mb-2">Evidence Submitted</p>
                ${timerHtml}
                <div class="grid grid-cols-3 gap-2 sm:gap-4 text-sm sm:text-lg">
                    <div class="bg-green-900/50 p-2 rounded text-green-400">
                        <span class="block text-2xl font-bold">${approvals}</span> Approvals
                    </div>
                    <div class="bg-red-900/50 p-2 rounded text-red-400">
                        <span class="block text-2xl font-bold">${denials}</span> Denials
                    </div>
                    ${thirdBoxHtml}
                </div>
                ${withdrawHtml}
            </div>
        `;

        const title = targetStatus === 'pending' ? "Claim Review Status" : "Approved Claim Stats";
        showMessage(title, statsHtml);

        if (withdrawHtml) {
            const withdrawBtn = document.getElementById('withdraw-claim-btn');
            if (withdrawBtn) {
                withdrawBtn.onclick = () => {
                    withdrawBtn.disabled = true;
                    withdrawBtn.textContent = 'Withdrawing...';
                    withdrawClaim(matchedDoc.id, squareIndex, isRare, rareTier);
                };
            }
        }
    } catch (e) {
        console.error("Error fetching claim stats:", e);
        showMessage("Error", "Could not load claim stats.");
    }
}

export async function submitEvidence() {
    if (state.currentGameData && state.currentGameData.winner) {
        ui.evidenceModal?.classList.add('hidden');
        showMessage("Game Over", "This game has already ended.");
        return;
    }

    // Wait for any in-flight clipboard/drop/file image compression to finish first
    await pendingImageProcessing;

    const evidence = ui.evidenceInput.value.trim();
    const squareIndex = parseInt(ui.evidenceSquareIndex.value, 10);
    const isRare = ui.evidenceSquareIndex.dataset.isRare === "true";
    const rareTier = isRare ? (ui.evidenceSquareIndex.dataset.rareTier || 'ultra') : null;
    let files = [...selectedEvidenceFiles];

    if (isRare && rareTier === 'shared') {
        const sr = state.currentGameData?.sharedRares?.[squareIndex];
        if (sr?.claimedBy && sr.claimedBy[state.playerId]) {
            setUploadStatus("You have already claimed this Shared Rare.", true);
            return;
        }
        const alreadyPending = (state.activeClaims || []).some(c =>
            c.playerId === state.playerId && c.squareIndex === squareIndex && c.isRare && c.rareTier === 'shared'
        );
        if (alreadyPending) {
            setUploadStatus("You already have a pending claim for this Shared Rare.", true);
            return;
        }
    }

    if (files.length === 0 && ui.evidenceImageInput && ui.evidenceImageInput.files.length > 0) {
        const picked = Array.from(ui.evidenceImageInput.files);
        ui.evidenceImageInput.value = '';
        await addEvidenceFiles(picked, 'Image', evidenceModalSessionId);
        files = [...selectedEvidenceFiles];
    }

    if (!evidence && files.length === 0) {
        setUploadStatus("Please provide a link, explanation, or an image.", true);
        return;
    }

    ui.submitEvidenceBtn.disabled = true;
    ui.submitEvidenceBtn.textContent = 'Submitting...';

    try {
        const claimRef = doc(collection(db, `activeGames/${state.gameId}/claims`));

        let evidenceImages = [];
        if (files.length > 0 && storage) {
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                setUploadStatus(`Uploading image ${i + 1} of ${files.length}...`);
                ui.submitEvidenceBtn.textContent = `Uploading image ${i + 1}/${files.length}...`;
                try {
                    const fileExt = (file.name && file.name.includes('.')) ? file.name.split('.').pop() : 'jpg';
                    const fileName = `proof_${Date.now()}_${i}.${fileExt}`;
                    const fileRef = ref(storage, `activeGames/${state.gameId}/claims/${claimRef.id}/${fileName}`);
                    await uploadBytes(fileRef, file);
                    const url = await getDownloadURL(fileRef);
                    evidenceImages.push(url);
                } catch (uploadErr) {
                    console.error("Image upload failed:", uploadErr);
                    if (!evidence) {
                        setUploadStatus("Image upload failed. Check connection or add text evidence to submit.", true);
                        return;
                    }
                    showToast("Image upload failed — submitting with your text evidence instead.", "warning");
                }
            }
        }

        setUploadStatus('Saving claim...');
        ui.submitEvidenceBtn.textContent = 'Submitting...';

        const gameSettings = getGameSettings(state.currentGameData);
        const submitClaimFn = httpsCallable(functions, 'submitClaim');
        await submitClaimFn({
            gameId: state.gameId,
            claimId: claimRef.id,
            squareIndex,
            isRare,
            rareTier,
            evidence,
            evidenceImages
        });

        ui.evidenceModal.classList.add('hidden');
        evidenceModalSessionId++;
        selectedEvidenceFiles = [];
        setUploadStatus('');
        if (ui.evidenceImageInput) ui.evidenceImageInput.value = '';
        renderEvidencePreviews();
        showToast(
            gameSettings.votingTimerSec > 0
                ? `Claim submitted! The jury has ${formatTimerLabel(gameSettings.votingTimerSec)} to vote.`
                : "Claim submitted! Waiting for jury votes (no timer).",
            "info"
        );
    } catch (e) {
        console.error(e);
        setUploadStatus("Failed to submit claim. Please try again.", true);
    } finally {
        ui.submitEvidenceBtn.disabled = false;
        ui.submitEvidenceBtn.textContent = 'Submit Claim for Review';
    }
}

function listenForMyClaimResolutions(gameId) {
    if (!state.playerId) return;
    knownOwnClaimStatuses.clear();
    let initialLoad = true;
    const myClaimsQ = query(
        collection(db, `activeGames/${gameId}/claims`),
        where("playerId", "==", state.playerId)
    );

    registerListener('myClaims', onSnapshot(myClaimsQ, (snapshot) => {
        if (state.gameId !== gameId) return;
        snapshot.forEach(docSnap => {
            const data = docSnap.data();
            const prevStatus = knownOwnClaimStatuses.get(docSnap.id);
            knownOwnClaimStatuses.set(docSnap.id, data.status);

            if (!initialLoad && prevStatus === 'pending' && data.status !== 'pending') {
                let sqText = 'your square';
                const tier = data.isRare ? (data.rareTier || 'ultra') : null;
                if (tier === 'shared' && state.currentGameData?.sharedRares?.[data.squareIndex]) {
                    sqText = `"${state.currentGameData.sharedRares[data.squareIndex].text}"`;
                } else if (tier === 'ultra' && state.currentGameData?.rarePhrases?.[data.squareIndex]) {
                    sqText = `"${state.currentGameData.rarePhrases[data.squareIndex].text}"`;
                } else {
                    const me = state.currentPlayers?.find(p => p.id === state.playerId);
                    if (me?.customBoard?.[data.squareIndex]) {
                        sqText = `"${me.customBoard[data.squareIndex].text}"`;
                    }
                }

                const curSettings = getGameSettings(state.currentGameData);
                const tierPts = tier === 'shared' ? curSettings.sharedRarePoints : curSettings.ultraRarePoints;
                const ptsSuffix = (data.isRare && isScoreEnabled(curSettings)) ? ` (+${tierPts} pts)` : '';
                if (data.status === 'approved') {
                    showToast(`✅ Claim approved for ${sqText}!${ptsSuffix}`, 'success');
                    playNotificationSound('alert');
                } else if (data.status === 'denied') {
                    showToast(`❌ Claim denied for ${sqText}.`, 'error');
                } else if (data.status === 'expired') {
                    showToast(`⏱️ Voting timed out with no verdict on ${sqText} — no penalty, you can claim again.`, 'warning');
                }
            }
        });
        initialLoad = false;
    }, (error) => {
        console.warn("My claims listener error:", error.code || error.message);
    }));
}

async function triggerExpiredClaimResolution(claimId) {
    if (!state.gameId || resolvingClaimIds.has(claimId)) return;
    resolvingClaimIds.add(claimId);
    try {
        const resolveReq = httpsCallable(functions, 'resolveExpiredClaim');
        const res = await resolveReq({ gameId: state.gameId, claimId });
        if (res?.data && !res.data.resolved && res.data.reason === 'not-expired') {
            // Allow retry after server remaining time
            const waitMs = Math.min(5000, Math.max(1000, res.data.remainingMs || 1500));
            setTimeout(() => resolvingClaimIds.delete(claimId), waitMs);
        }
    } catch (err) {
        console.warn("Could not resolve expired claim:", err);
        setTimeout(() => resolvingClaimIds.delete(claimId), 3000);
    }
}

function updateClaimTimersAndTabAlerts() {
    const claims = state.activeClaims || [];
    if (claims.length === 0) {
        updateTabNotification({ pendingVotes: 0, pendingInvites: state.pendingInviteCount || 0 });
        return;
    }

    let pendingVotes = 0;
    let lowestUrgentSeconds = null;

    claims.forEach(claim => {
        const { noTimer, remainingMs, remainingSec, pct } = getClaimTiming(claim);
        const needsMyVote = canCurrentUserVote(claim);

        if (needsMyVote) {
            pendingVotes++;
            if (!noTimer && remainingSec <= 15) {
                if (lowestUrgentSeconds === null || remainingSec < lowestUrgentSeconds) {
                    lowestUrgentSeconds = remainingSec;
                }
                if (!urgentAlertedClaimIds.has(claim.id)) {
                    urgentAlertedClaimIds.add(claim.id);
                    playNotificationSound('alert');
                }
            }
            if (!noTimer && remainingSec > 0 && remainingSec <= 10 && [10, 5, 3, 2, 1].includes(remainingSec)) {
                playNotificationSound('tick');
            }
        }

        if (noTimer) return;

        // Update live countdown bar & text in DOM
        const labelEl = document.querySelector(`[data-timer-text="${claim.id}"]`);
        const barEl = document.querySelector(`[data-timer-bar="${claim.id}"]`);
        const cardEl = document.querySelector(`[data-claim-card="${claim.id}"]`);

        if (labelEl) {
            labelEl.textContent = formatCountdownDuration(remainingMs);
            labelEl.className = remainingSec <= 10
                ? 'text-xs font-bold text-red-400'
                : (remainingSec <= 20 ? 'text-xs font-bold text-amber-300' : 'text-xs font-mono text-gray-300');
        }
        if (barEl) {
            barEl.style.width = `${pct}%`;
            barEl.className = remainingSec <= 10
                ? 'h-1.5 bg-red-500 transition-all duration-500'
                : (remainingSec <= 20 ? 'h-1.5 bg-amber-400 transition-all duration-500' : 'h-1.5 bg-blue-400 transition-all duration-500');
        }
        if (cardEl) {
            if (remainingSec <= 10 && remainingSec > 0 && needsMyVote) {
                cardEl.classList.add('claim-urgent-pulse');
            } else {
                cardEl.classList.remove('claim-urgent-pulse');
            }
        }

        if (remainingMs <= 0 && !state.currentGameData?.winner) {
            triggerExpiredClaimResolution(claim.id);
        }
    });

    updateTabNotification({
        pendingVotes,
        pendingInvites: state.pendingInviteCount || 0,
        urgentSeconds: lowestUrgentSeconds
    });
}

function ensureClaimTimerLoop() {
    if (state.unsubscribe.claimTimer) return;
    const intervalId = setInterval(() => {
        if (!state.gameId || !state.activeClaims || state.activeClaims.length === 0) {
            clearListener('claimTimer');
            updateTabNotification({ pendingVotes: 0, pendingInvites: state.pendingInviteCount || 0 });
            return;
        }
        updateClaimTimersAndTabAlerts();
    }, 1000);
    registerListener('claimTimer', () => clearInterval(intervalId));
}

export function listenForClaims() {
    if (!state.gameId) return;
    const currentGameId = state.gameId;
    const q = query(collection(db, `activeGames/${currentGameId}/claims`), where("status", "==", "pending"));

    listenForMyClaimResolutions(currentGameId);

    registerListener('claims', onSnapshot(q, (snapshot) => {
        if (state.gameId !== currentGameId) return;
        const claims = [];
        snapshot.forEach(docSnap => {
            claims.push({ id: docSnap.id, ...docSnap.data() });
        });
        state.activeClaims = claims;

        // Play a gentle alert chime once when a brand new claim needing our vote arrives
        let newVoteNeeded = false;
        claims.forEach(c => {
            if (canCurrentUserVote(c) && !alertedClaimIds.has(c.id)) {
                alertedClaimIds.add(c.id);
                newVoteNeeded = true;
            }
        });
        if (newVoteNeeded) {
            playNotificationSound('alert');
        }

        renderActiveClaims(claims);

        if (claims.length > 0) {
            ensureClaimTimerLoop();
            updateClaimTimersAndTabAlerts();
        } else {
            clearListener('claimTimer');
            updateTabNotification({ pendingVotes: 0, pendingInvites: state.pendingInviteCount || 0 });
        }

        if (state.currentGameData) {
            const curSettings = getGameSettings(state.currentGameData);
            import('./ui.js').then(uiModule => {
                if (curSettings.sharedRaresEnabled && Array.isArray(state.currentGameData.sharedRares)) {
                    const onClaimShared = curSettings.juryEnabled ? (idx) => openEvidenceModal(idx, true, 'shared') : null;
                    uiModule.renderSharedRares(state.currentGameData.sharedRares, state.playerId, onClaimShared, null, curSettings.juryEnabled);
                }
                if (curSettings.ultraRaresEnabled && Array.isArray(state.currentGameData.rarePhrases)) {
                    const onClaimUltra = curSettings.juryEnabled ? (idx) => openEvidenceModal(idx, true, 'ultra') : null;
                    uiModule.renderRarePhrases(state.currentGameData.rarePhrases, state.playerId, onClaimUltra, null, curSettings.juryEnabled);
                }
                if (state.currentPlayers) {
                    uiModule.renderPlayerProgress(state.currentPlayers, state.playerId, state.currentGameData);
                }
            });
        }
    }, (error) => {
        console.error("Error listening for claims:", error);
    }));
}

export function renderActiveClaims(claims) {
    if (!ui.activeClaimsList) return;
    ui.activeClaimsList.innerHTML = '';

    if (claims.length === 0) {
        ui.activeClaimsList.innerHTML = '<p class="text-gray-500 italic text-sm">No active claims to review.</p>';
        updateTabNotification({ pendingVotes: 0, pendingInvites: state.pendingInviteCount || 0 });
        return;
    }

    // Sort claims: action required first (unvoted), then voted/own/defending
    claims.sort((a, b) => {
        const aScore = canCurrentUserVote(a) ? 0 : 1;
        const bScore = canCurrentUserVote(b) ? 0 : 1;
        return aScore - bScore;
    });

    claims.forEach(claim => {
        const div = document.createElement('div');
        div.dataset.claimCard = claim.id;
        div.className = 'bg-gray-700 p-3 rounded-lg flex flex-col gap-2 text-sm';

        const header = document.createElement('div');
        header.className = 'flex justify-between items-center gap-1';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'font-bold text-blue-400 truncate';
        nameSpan.textContent = claim.playerName;

        const defendingOwnerId = getDefendingOwnerId(claim);
        const isOwnerOfStolenSquare = Boolean(defendingOwnerId && defendingOwnerId === state.playerId);
        let sqText = "Loading...";
        const rareTier = claim.isRare ? (claim.rareTier || 'ultra') : null;
        if (rareTier === 'shared' && state.currentGameData) {
            const sharedSq = state.currentGameData.sharedRares?.[claim.squareIndex];
            if (sharedSq) sqText = sharedSq.text;
        } else if (rareTier === 'ultra' && state.currentGameData) {
            const rareSquare = state.currentGameData.rarePhrases?.[claim.squareIndex];
            if (rareSquare) {
                sqText = rareSquare.text;
            }
        } else {
            const targetPlayer = state.currentPlayers?.find(p => p.id === claim.playerId);
            if (targetPlayer && targetPlayer.customBoard && targetPlayer.customBoard[claim.squareIndex]) {
                sqText = targetPlayer.customBoard[claim.squareIndex].text;
            }
        }

        const myVote = (claim.votes || {})[state.playerId];
        const statusBadge = document.createElement('span');
        if (myVote !== undefined) {
            statusBadge.textContent = myVote ? 'You Approved' : 'You Denied';
            statusBadge.className = `text-xs px-2 py-0.5 rounded shrink-0 ${myVote ? 'bg-green-600' : 'bg-red-600'}`;
        } else if (claim.playerId === state.playerId) {
            statusBadge.textContent = 'Your Claim';
            statusBadge.className = 'text-xs bg-yellow-600 px-2 py-0.5 rounded text-white shrink-0';
        } else if (isOwnerOfStolenSquare) {
            statusBadge.textContent = 'Defending';
            statusBadge.className = 'text-xs bg-blue-600 px-2 py-0.5 rounded text-white shrink-0';
        }

        header.appendChild(nameSpan);
        if (rareTier) {
            const tierBadge = document.createElement('span');
            tierBadge.className = rareTier === 'shared'
                ? 'text-[10px] bg-teal-700 text-teal-100 font-bold px-1.5 py-0.5 rounded shrink-0'
                : 'text-[10px] bg-purple-700 text-purple-100 font-bold px-1.5 py-0.5 rounded shrink-0';
            tierBadge.textContent = rareTier === 'shared' ? 'Shared' : 'Ultra';
            header.appendChild(tierBadge);
        }
        if (statusBadge.textContent) header.appendChild(statusBadge);

        const claimText = document.createElement('p');
        claimText.dir = 'auto';
        claimText.className = 'text-gray-200 italic';
        claimText.textContent = `"${sqText}"`;

        div.appendChild(header);
        div.appendChild(claimText);

        // Countdown timer row + shrinking bar (or No Timer badge)
        const { noTimer, remainingMs, remainingSec, pct } = getClaimTiming(claim);
        const timerWrap = document.createElement('div');
        timerWrap.className = 'space-y-1';
        if (noTimer) {
            timerWrap.innerHTML = `<div class="flex justify-between items-center text-xs text-gray-400"><span>⏱️ Timer</span><span class="text-xs font-medium text-blue-300">No expiry</span></div>`;
        } else {
            const timerRow = document.createElement('div');
            timerRow.className = 'flex justify-between items-center text-xs text-gray-400';
            timerRow.innerHTML = `<span>⏱️ Time left</span><span data-timer-text="${claim.id}" class="${remainingSec <= 10 ? 'text-xs font-bold text-red-400' : 'text-xs font-mono text-gray-300'}">${formatCountdownDuration(remainingMs)}</span>`;
            const timerBarTrack = document.createElement('div');
            timerBarTrack.className = 'w-full bg-gray-900 rounded-full h-1.5 overflow-hidden';
            timerBarTrack.innerHTML = `<div data-timer-bar="${claim.id}" class="h-1.5 ${remainingSec <= 10 ? 'bg-red-500' : 'bg-blue-400'} transition-all duration-500" style="width: ${pct}%"></div>`;
            timerWrap.appendChild(timerRow);
            timerWrap.appendChild(timerBarTrack);
        }
        div.appendChild(timerWrap);

        const hasTextEvidence = !!(claim.evidence && claim.evidence.trim());
        const images = Array.isArray(claim.evidenceImages)
            ? claim.evidenceImages.filter(Boolean)
            : (claim.evidenceImage ? [claim.evidenceImage] : []);
        const hasImages = images.length > 0;

        if (hasTextEvidence || hasImages) {
            const viewBtn = document.createElement('button');
            viewBtn.className = 'w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-1.5 px-3 rounded transition text-xs';
            viewBtn.textContent = hasImages ? `View Evidence (${images.length} img)` : 'View Full Evidence';
            viewBtn.onclick = () => {
                let htmlContent = `<div id="evidence-viewer-body" class="space-y-4 max-h-[70vh] overflow-y-auto pr-2 text-left">`;

                if (hasTextEvidence) {
                    const trimmed = claim.evidence.trim();
                    const isLink = /^https?:\/\//i.test(trimmed);
                    if (isLink) {
                        htmlContent += `<div><p class="text-xs font-semibold uppercase text-gray-400 mb-1">Link</p><a href="${trimmed}" target="_blank" rel="noopener noreferrer" class="text-blue-400 underline break-all">${trimmed}</a></div>`;
                    } else {
                        const escaped = trimmed.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                        htmlContent += `<div><p class="text-xs font-semibold uppercase text-gray-400 mb-1">Explanation</p><div class="bg-gray-700 p-3 rounded text-gray-200 whitespace-pre-wrap">${escaped}</div></div>`;
                    }
                }

                if (hasImages) {
                    if (hasTextEvidence) {
                        htmlContent += `<hr class="border-gray-600">`;
                    }
                    htmlContent += `<div><p class="text-xs font-semibold uppercase text-gray-400 mb-2">Image Proof (click to zoom)</p>`;
                    htmlContent += `<div class="grid grid-cols-1 gap-3">`;
                    images.forEach(imgSrc => {
                        htmlContent += `<img data-zoom-src="${imgSrc}" src="${imgSrc}" class="w-full h-auto rounded border border-gray-600 object-contain max-h-[55vh] mx-auto cursor-zoom-in hover:opacity-95 transition">`;
                    });
                    htmlContent += `</div></div>`;
                }

                htmlContent += `</div>`;
                showMessage("Submitted Evidence", htmlContent);

                document.querySelectorAll('#evidence-viewer-body img[data-zoom-src]').forEach(imgEl => {
                    imgEl.onclick = () => openImageLightbox(imgEl.dataset.zoomSrc);
                });
            };
            div.appendChild(viewBtn);
        }

        // Presence-aware voter tally & "Waiting on" list
        const voterInfo = getEligibleVoterInfo(claim);
        let approvals = 0;
        let denials = 0;
        if (claim.votes) {
            Object.values(claim.votes).forEach(vote => {
                if (vote === true) approvals++;
                else if (vote === false) denials++;
            });
        }

        const totalVotesCast = approvals + denials;
        const voteCountEl = document.createElement('p');
        voteCountEl.className = 'text-xs text-gray-300 flex justify-between';
        voteCountEl.innerHTML = `<span>Votes: <strong>${totalVotesCast}</strong> / ${voterInfo.jurySize}</span><span><span class="text-green-400">${approvals}✓</span> · <span class="text-red-400">${denials}✕</span></span>`;
        div.appendChild(voteCountEl);

        if (voterInfo.waitingOn.length > 0) {
            const waitingEl = document.createElement('p');
            waitingEl.className = 'text-[11px] text-gray-400 truncate';
            waitingEl.title = `Waiting on: ${voterInfo.waitingOn.join(', ')}`;
            waitingEl.textContent = `Waiting on: ${voterInfo.waitingOn.join(', ')}`;
            div.appendChild(waitingEl);
        }

        if (voterInfo.offlineExcluded.length > 0) {
            const offlineEl = document.createElement('p');
            offlineEl.className = 'text-[10px] text-gray-500 italic truncate';
            offlineEl.textContent = `Offline (skipped): ${voterInfo.offlineExcluded.join(', ')}`;
            div.appendChild(offlineEl);
        }

        const approvePct = (approvals / voterInfo.jurySize) * 100;
        const denyPct = (denials / voterInfo.jurySize) * 100;

        const progressDiv = document.createElement('div');
        progressDiv.className = 'w-full bg-gray-900 rounded-full h-2 flex overflow-hidden opacity-80';
        progressDiv.innerHTML = `
            <div class="bg-green-500 h-2 transition-all duration-300" style="width: ${approvePct}%"></div>
            <div class="bg-red-500 h-2 transition-all duration-300" style="width: ${denyPct}%"></div>
        `;
        div.appendChild(progressDiv);

        // Voting buttons
        if (canCurrentUserVote(claim)) {
            const btnDiv = document.createElement('div');
            btnDiv.className = 'flex gap-2 mt-1';

            const approveBtn = document.createElement('button');
            approveBtn.textContent = 'Approve';
            approveBtn.className = 'flex-1 bg-green-600 hover:bg-green-700 text-white font-bold py-1.5 rounded transition';

            const denyBtn = document.createElement('button');
            denyBtn.textContent = 'Deny';
            denyBtn.className = 'flex-1 bg-red-600 hover:bg-red-700 text-white font-bold py-1.5 rounded transition';

            const castVote = async (isApprove) => {
                approveBtn.disabled = true;
                denyBtn.disabled = true;
                approveBtn.classList.add('opacity-50');
                denyBtn.classList.add('opacity-50');
                const ok = await voteOnClaim(claim.id, isApprove);
                if (!ok) {
                    approveBtn.disabled = false;
                    denyBtn.disabled = false;
                    approveBtn.classList.remove('opacity-50');
                    denyBtn.classList.remove('opacity-50');
                }
            };

            approveBtn.onclick = () => castVote(true);
            denyBtn.onclick = () => castVote(false);

            btnDiv.appendChild(approveBtn);
            btnDiv.appendChild(denyBtn);
            div.appendChild(btnDiv);
        }

        ui.activeClaimsList.appendChild(div);
    });

    updateClaimTimersAndTabAlerts();
}

export async function voteOnClaim(claimId, isApprove) {
    try {
        const voteReq = httpsCallable(functions, 'voteOnClaim');
        await voteReq({ gameId: state.gameId, claimId: claimId, isApprove: isApprove });
        return true;
    } catch (error) {
        console.error("Error voting on claim:", error);
        showMessage("Error", error.message || "Could not cast vote.");
        return false;
    }
}

export async function withdrawClaim(claimId, squareIndex, isRare, rareTier = 'ultra') {
    try {
        const claimRef = doc(db, `activeGames/${state.gameId}/claims`, claimId);

        const claimDoc = await getDoc(claimRef);
        if (claimDoc.exists()) {
            const data = claimDoc.data();
            const images = data.evidenceImages || (data.evidenceImage ? [data.evidenceImage] : []);

            if (images.length > 0 && storage) {
                for (const imgUrl of images) {
                    try {
                        const fileRef = ref(storage, imgUrl);
                        await deleteObject(fileRef);
                    } catch (storageErr) {
                        console.warn("Could not delete image from storage:", storageErr);
                    }
                }
            }
        }

        await deleteDoc(claimRef);

        if (isRare) {
            if (rareTier !== 'shared') {
                const gameRef = doc(db, `activeGames`, state.gameId);
                const gDoc = await getDoc(gameRef);
                if (gDoc.exists()) {
                    const rarePhrases = [...gDoc.data().rarePhrases];
                    if (rarePhrases[squareIndex].state === 'pending_claim') {
                        rarePhrases[squareIndex].state = 'draft';
                        await updateDoc(gameRef, { rarePhrases });
                    }
                }
            }
        } else {
            const pRef = doc(db, `activeGames/${state.gameId}/players`, state.playerId);
            const pDoc = await getDoc(pRef);
            if (pDoc.exists()) {
                const customBoard = [...pDoc.data().customBoard];
                if (customBoard[squareIndex].state === 'pending_claim') {
                    if (customBoard[squareIndex].appealCount > 0) {
                        customBoard[squareIndex].state = 'denied';
                    } else {
                        customBoard[squareIndex].state = 'draft';
                    }
                    await updateDoc(pRef, { customBoard });
                }
            }
        }

        ui.messageModal?.classList.add('hidden');
        showToast("Claim withdrawn with no penalty.", "info");
    } catch (e) {
        console.error("Error withdrawing:", e);
        showMessage("Error", "Could not withdraw claim.");
    }
}
