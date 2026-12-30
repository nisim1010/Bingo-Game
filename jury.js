import { db, storage, functions } from './firebase.js';
import { doc, getDoc, updateDoc, getDocs, collection, query, where, onSnapshot, deleteDoc, runTransaction } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { ref, uploadBytes, getDownloadURL, deleteObject } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { state, registerListener } from './stateManager.js';
import { ui, showMessage, showView } from './ui.js';

export let selectedEvidenceFiles = [];

export function openEvidenceModal(squareIndex, isRare = false) {
    if (!state.currentGameData) return;
    if (state.currentGameData.winner) {
        showMessage("Game Over", "This game has already ended.");
        return;
    }
    const sq = isRare 
        ? state.currentGameData.rarePhrases[squareIndex] 
        : state.currentPlayers.find(p => p.id === state.playerId)?.customBoard[squareIndex];
    if (!sq) return;
    
    ui.evidenceSquareText.textContent = sq.text;
    if (sq.appealCount > 0) {
        const attemptsLeft = 3 - sq.appealCount;
        ui.evidenceSquareText.innerHTML += `<br><span class="text-red-400 text-xs">Appeals remaining: ${attemptsLeft}</span>`;
    }
    
    ui.evidenceSquareIndex.value = squareIndex;
    ui.evidenceSquareIndex.dataset.isRare = isRare ? "true" : "false";
    ui.evidenceInput.value = '';
    
    // Clear files
    selectedEvidenceFiles = [];
    if (ui.evidenceImageInput) {
        ui.evidenceImageInput.value = '';
        // Attach listener here to guarantee it runs even if script.js is cached
        ui.evidenceImageInput.onchange = (event) => {
            if (event.target.files.length > 0) {
                selectedEvidenceFiles.push(...Array.from(event.target.files));
                renderEvidencePreviews();
                event.target.value = ''; // Reset input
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
        wrap.className = 'relative group';
        
        const img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.className = 'w-full h-20 object-cover rounded border border-gray-600';
        
        const removeBtn = document.createElement('button');
        removeBtn.className = 'absolute top-1 right-1 bg-red-600 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition';
        removeBtn.innerHTML = '&times;';
        removeBtn.onclick = () => {
            selectedEvidenceFiles.splice(index, 1);
            renderEvidencePreviews();
        };
        
        wrap.appendChild(img);
        wrap.appendChild(removeBtn);
        ui.evidenceImagePreviewContainer.appendChild(wrap);
    });
}

export async function showClaimStats(squareIndex, sq, isRare = false, forcePending = false) {
    try {
        const targetStatus = forcePending ? 'pending' : (sq.state === 'claimed' ? 'approved' : 'pending');
        const claimsRef = collection(db, `activeGames/${state.gameId}/claims`);
        let q;
        if (isRare) {
            if (targetStatus === 'pending') {
                q = query(claimsRef, where("playerId", "==", state.playerId), where("squareIndex", "==", squareIndex), where("isRare", "==", true), where("status", "==", "pending"));
            } else {
                q = query(claimsRef, where("squareIndex", "==", squareIndex), where("isRare", "==", true), where("status", "==", "approved"));
            }
        } else {
            q = query(claimsRef, where("playerId", "==", state.playerId), where("squareIndex", "==", squareIndex), where("isRare", "==", false), where("status", "==", targetStatus));
        }
        
        const snapshot = await getDocs(q);
        
        if (snapshot.empty) {
            showMessage("Claim Stats", "No claim record found for this square.");
            return;
        }

        const claim = snapshot.docs[0].data();
        const votes = claim.votes || {};
        
        let approvals = 0;
        let denials = 0;
        for (const voterId in votes) {
            if (votes[voterId] === true) approvals++;
            else if (votes[voterId] === false) denials++;
        }
        
        let thirdBoxHtml = '';
        let withdrawHtml = '';
        if (targetStatus === 'pending') {
            const isStealAttempt = isRare && sq.state === 'claimed';
            const totalVoters = Math.max(1, state.currentPlayers.length - (isStealAttempt ? 2 : 1));
            const remainingVotes = totalVoters - (approvals + denials);
            thirdBoxHtml = `
                <div class="bg-gray-700 p-2 rounded text-gray-300">
                    <span class="block text-2xl font-bold">${remainingVotes < 0 ? 0 : remainingVotes}</span> Remaining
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
                <p class="text-xl font-bold text-gray-200 mb-4">Evidence Submitted</p>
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
                    withdrawClaim(snapshot.docs[0].id, squareIndex, isRare);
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
    const evidence = ui.evidenceInput.value.trim();
    const squareIndex = parseInt(ui.evidenceSquareIndex.value, 10);
    const isRare = ui.evidenceSquareIndex.dataset.isRare === "true";
    let files = selectedEvidenceFiles;
    
    // Fallback in case event listener failed
    if (files.length === 0 && ui.evidenceImageInput && ui.evidenceImageInput.files.length > 0) {
        files = Array.from(ui.evidenceImageInput.files);
    }
    
    if (!evidence && files.length === 0) {
        showMessage("Error", "Please provide a link, explanation, or an image.");
        return;
    }
    
    ui.submitEvidenceBtn.disabled = true;
    ui.submitEvidenceBtn.textContent = 'Submitting...';
    
    try {
        const { setDoc, serverTimestamp } = await import("https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js");
        const claimRef = doc(collection(db, `activeGames/${state.gameId}/claims`));
        
        let evidenceImages = [];
        if (files.length > 0 && storage) {
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                const fileExt = file.name.split('.').pop();
                const fileName = `proof_${Date.now()}_${i}.${fileExt}`;
                const fileRef = ref(storage, `activeGames/${state.gameId}/claims/${claimRef.id}/${fileName}`);
                await uploadBytes(fileRef, file);
                const url = await getDownloadURL(fileRef);
                evidenceImages.push(url);
            }
        }

        await setDoc(claimRef, {
            playerId: state.playerId,
            playerName: state.currentPlayers.find(p => p.id === state.playerId)?.playerName || 'Unknown',
            squareIndex: squareIndex,
            isRare: isRare,
            evidence: evidence,
            evidenceImages: evidenceImages,
            status: 'pending',
            votes: {},
            createdAt: serverTimestamp()
        });
        
        if (!isRare) {
            const playerRef = doc(db, `activeGames/${state.gameId}/players`, state.playerId);
            const pDoc = state.currentPlayers.find(p => p.id === state.playerId);
            const customBoard = [...pDoc.customBoard];
            customBoard[squareIndex].state = 'pending_claim';
            customBoard[squareIndex].claimId = claimRef.id;
            await updateDoc(playerRef, { customBoard });
        } else {
            // It's rare, mark it pending if it isn't already claimed.
            // A race condition could exist here if we don't use transaction, but this is just visual state.
            // We use transaction in voteOnClaim to resolve it.
            const gameRef = doc(db, `activeGames`, state.gameId);
            const gDoc = await getDoc(gameRef);
            if (gDoc.exists()) {
                const rarePhrases = [...gDoc.data().rarePhrases];
                // Only mark as pending if it is completely unclaimed
                if (rarePhrases[squareIndex].state !== 'claimed') {
                    rarePhrases[squareIndex].state = 'pending_claim';
                    await updateDoc(gameRef, { rarePhrases });
                }
            }
        }
        
        ui.evidenceModal.classList.add('hidden');
        if (ui.evidenceImageInput) ui.evidenceImageInput.value = ''; // clear input
        showMessage("Claim Submitted", "The jury will now review your evidence.");
    } catch(e) {
        console.error(e);
        showMessage("Error", "Failed to submit claim.");
    } finally {
        ui.submitEvidenceBtn.disabled = false;
        ui.submitEvidenceBtn.textContent = 'Submit Claim for Review';
    }
}

export function listenForClaims() {
    if (!state.gameId) return;
    const currentGameId = state.gameId;
    const q = query(collection(db, `activeGames/${currentGameId}/claims`), where("status", "==", "pending"));
    
    registerListener('claims', onSnapshot(q, (snapshot) => {
        if (state.gameId !== currentGameId) return;
        const claims = [];
        snapshot.forEach(doc => {
            claims.push({ id: doc.id, ...doc.data() });
        });
        state.activeClaims = claims;
        renderActiveClaims(claims);
        
        if (state.currentGameData && state.currentGameData.rarePhrases) {
            import('./ui.js').then(uiModule => {
                const onClaim = state.currentGameData.votingEnabled ? (idx) => openEvidenceModal(idx, true) : null;
                uiModule.renderRarePhrases(state.currentGameData.rarePhrases, state.playerId, onClaim, null, state.currentGameData.votingEnabled);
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
        return;
    }

    // Sort claims: action required first (unvoted), then action not required (voted, own claims, stolen square owners)
    claims.sort((a, b) => {
        const getPriority = (claim) => {
            let isOwnerOfStolenSquare = false;
            if (claim.isRare && state.currentGameData) {
                const rareSquare = state.currentGameData.rarePhrases[claim.squareIndex];
                if (rareSquare && rareSquare.state === 'claimed' && rareSquare.claimedBy === state.playerId) {
                    isOwnerOfStolenSquare = true;
                }
            }
            const myVote = claim.votes && claim.votes[state.playerId];
            const canVote = myVote === undefined && claim.playerId !== state.playerId && !isOwnerOfStolenSquare;
            return canVote ? 0 : 1; // 0 (top) for action required, 1 (bottom) otherwise
        };
        return getPriority(a) - getPriority(b);
    });

    claims.forEach(claim => {
        const div = document.createElement('div');
        div.className = 'bg-gray-700 p-3 rounded-lg flex flex-col gap-2 text-sm';
        
        const header = document.createElement('div');
        header.className = 'flex justify-between items-center';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'font-bold text-blue-400';
        nameSpan.textContent = claim.playerName;
        
        let isOwnerOfStolenSquare = false;
        let sqText = "Loading...";
        if (claim.isRare && state.currentGameData) {
            const rareSquare = state.currentGameData.rarePhrases[claim.squareIndex];
            if (rareSquare) {
                sqText = rareSquare.text;
                if (rareSquare.state === 'claimed' && rareSquare.claimedBy === state.playerId) {
                    isOwnerOfStolenSquare = true;
                }
            }
        } else {
            const targetPlayer = state.currentPlayers?.find(p => p.id === claim.playerId);
            if (targetPlayer && targetPlayer.customBoard) {
                sqText = targetPlayer.customBoard[claim.squareIndex].text;
            }
        }

        const myVote = (claim.votes || {})[state.playerId];
        const statusBadge = document.createElement('span');
        if (myVote !== undefined) {
            statusBadge.textContent = myVote ? 'You Approved' : 'You Denied';
            statusBadge.className = `text-xs px-2 py-1 rounded ${myVote ? 'bg-green-600' : 'bg-red-600'}`;
        } else if (claim.playerId === state.playerId) {
            statusBadge.textContent = 'Your Claim';
            statusBadge.className = 'text-xs bg-yellow-600 px-2 py-1 rounded text-white';
        } else if (isOwnerOfStolenSquare) {
            statusBadge.textContent = 'Defending Phrase';
            statusBadge.className = 'text-xs bg-blue-600 px-2 py-1 rounded text-white';
        }
        
        header.appendChild(nameSpan);
        if (statusBadge.textContent) header.appendChild(statusBadge);
        
        const claimText = document.createElement('p');
        claimText.className = 'text-gray-200 italic mb-2';
        claimText.textContent = `"${sqText}"`;
        
        div.appendChild(header);
        div.appendChild(claimText);
        
        const hasTextEvidence = !!claim.evidence;
        const hasImages = !!claim.evidenceImage || (claim.evidenceImages && claim.evidenceImages.length > 0);

        if (hasTextEvidence || hasImages) {
            const viewBtn = document.createElement('button');
            viewBtn.className = 'w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded mt-2 transition';
            viewBtn.textContent = 'View Full Evidence';
            viewBtn.onclick = () => {
                let htmlContent = `<div class="space-y-4 max-h-[70vh] overflow-y-auto pr-2">`;
                
                if (hasTextEvidence) {
                    const isLink = claim.evidence.startsWith('http');
                    if (isLink) {
                        htmlContent += `<p class="text-gray-300"><strong>Link:</strong> <br><a href="${claim.evidence}" target="_blank" class="text-blue-400 underline break-all">${claim.evidence}</a></p>`;
                    } else {
                        htmlContent += `<div class="bg-gray-700 p-3 rounded text-gray-200 whitespace-pre-wrap">${claim.evidence}</div>`;
                    }
                }
                
                const images = claim.evidenceImages || (claim.evidenceImage ? [claim.evidenceImage] : []);
                if (images.length > 0) {
                    if (hasTextEvidence) {
                        htmlContent += `<hr class="border-gray-600">`;
                    }
                    htmlContent += `<div class="grid grid-cols-1 gap-4">`;
                    images.forEach(imgSrc => {
                        htmlContent += `<img src="${imgSrc}" class="w-full h-auto rounded border border-gray-600 object-contain max-h-[60vh] mx-auto">`;
                    });
                    htmlContent += `</div>`;
                }
                
                htmlContent += `</div>`;
                showMessage("Submitted Evidence", htmlContent);
            };
            div.appendChild(viewBtn);
        }

        // Calculate progress
        const lobbySize = state.currentPlayers ? state.currentPlayers.length : 1;
        let jurySize = Math.max(1, lobbySize - 1);
        if (claim.isRare && state.currentGameData && state.currentGameData.rarePhrases[claim.squareIndex]?.state === 'claimed') {
            jurySize = Math.max(1, lobbySize - 2);
        }
        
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
        voteCountEl.className = 'text-xs text-gray-300 mt-1 flex justify-between';
        voteCountEl.innerHTML = `<span>Votes: <strong>${totalVotesCast}</strong> / ${jurySize}</span><span><span class="text-green-400">${approvals}✓</span> · <span class="text-red-400">${denials}✕</span></span>`;
        div.appendChild(voteCountEl);

        const approvePct = (approvals / jurySize) * 100;
        const denyPct = (denials / jurySize) * 100;
        
        const progressDiv = document.createElement('div');
        progressDiv.className = 'w-full bg-gray-900 rounded-full h-2 mt-1 flex overflow-hidden opacity-80';
        progressDiv.innerHTML = `
            <div class="bg-green-500 h-2 transition-all duration-300" style="width: ${approvePct}%"></div>
            <div class="bg-red-500 h-2 transition-all duration-300" style="width: ${denyPct}%"></div>
        `;
        div.appendChild(progressDiv);

        // Voting buttons
        if (myVote === undefined && claim.playerId !== state.playerId && !isOwnerOfStolenSquare) {
            const btnDiv = document.createElement('div');
            btnDiv.className = 'flex gap-2 mt-2';
            
            const approveBtn = document.createElement('button');
            approveBtn.textContent = 'Approve';
            approveBtn.className = 'flex-1 bg-green-600 hover:bg-green-700 text-white font-bold py-1 rounded transition';
            
            const denyBtn = document.createElement('button');
            denyBtn.textContent = 'Deny';
            denyBtn.className = 'flex-1 bg-red-600 hover:bg-red-700 text-white font-bold py-1 rounded transition';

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

export async function withdrawClaim(claimId, squareIndex, isRare) {
    try {
        const claimRef = doc(db, `activeGames/${state.gameId}/claims`, claimId);
        
        // Retrieve claim to check for attached images
        const claimDoc = await getDoc(claimRef);
        if (claimDoc.exists()) {
            const data = claimDoc.data();
            const images = data.evidenceImages || (data.evidenceImage ? [data.evidenceImage] : []);
            
            // Delete images from Storage if they exist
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
            const gameRef = doc(db, `activeGames`, state.gameId);
            const gDoc = await getDoc(gameRef);
            if (gDoc.exists()) {
                const rarePhrases = [...gDoc.data().rarePhrases];
                if (rarePhrases[squareIndex].state === 'pending_claim') {
                    rarePhrases[squareIndex].state = 'draft';
                    await updateDoc(gameRef, { rarePhrases });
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
        showMessage("Withdrawn", "Your claim has been successfully withdrawn. No penalty was applied.");
    } catch (e) {
        console.error("Error withdrawing:", e);
        showMessage("Error", "Could not withdraw claim.");
    }
}
