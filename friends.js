import { collection, query, limit, getDocs, doc, updateDoc, arrayUnion, arrayRemove, onSnapshot, getDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { db, functions } from './firebase.js';
import { ui, showMessage, updateFriendRequestCount, renderFriendRequestsModal, renderFriendsList, updateGameInviteCount, renderGameInvitesModal, renderGameInvitesList, renderInGameInviteModal, updateTabNotification } from './ui.js';
import { state, registerListener } from './stateManager.js';
import * as game from './game.js';

let friendRequestSenders = [];
let gameInvites = [];
let cachedFriendsData = [];

export async function searchUsers(searchTerm) {
    if (!state.currentUser) {
        ui.friendSearchResults.innerHTML = '<p class="text-gray-500">Please log in to search for friends.</p>';
        return;
    }
    const cleanTerm = (searchTerm || '').trim();
    if (!cleanTerm) {
        ui.friendSearchResults.innerHTML = '<p class="text-gray-500">Enter a display name to search.</p>';
        return;
    }
    ui.friendSearchResults.innerHTML = '<p class="text-gray-400">Searching...</p>';
    try {
        const usersRef = collection(db, "users");
        const q = query(usersRef, limit(200));
        const querySnapshot = await getDocs(q);
        const lowerTerm = cleanTerm.toLowerCase();
        const existingFriends = state.friendsList || [];

        ui.friendSearchResults.innerHTML = '';
        let matchCount = 0;

        querySnapshot.forEach(docSnap => {
            const user = { id: docSnap.id, ...docSnap.data() };
            if (user.id === state.currentUser.uid) return;
            if (!user.displayName || !user.displayName.toLowerCase().includes(lowerTerm)) return;
            matchCount++;

            const resultDiv = document.createElement('div');
            resultDiv.className = 'flex items-center justify-between bg-gray-700 p-2 rounded';

            const nameEl = document.createElement('span');
            nameEl.textContent = user.displayName;
            resultDiv.appendChild(nameEl);

            if (existingFriends.includes(user.id)) {
                const badge = document.createElement('span');
                badge.className = 'text-xs text-green-400 font-semibold';
                badge.textContent = 'Friends ✓';
                resultDiv.appendChild(badge);
            } else {
                const addBtn = document.createElement('button');
                addBtn.dataset.action = 'add-friend';
                addBtn.dataset.id = user.id;
                addBtn.className = 'bg-green-600 text-white text-xs font-bold py-1 px-2 rounded hover:bg-green-700';
                addBtn.textContent = 'Add Friend';
                resultDiv.appendChild(addBtn);
            }

            ui.friendSearchResults.appendChild(resultDiv);
        });

        if (matchCount === 0) {
            ui.friendSearchResults.innerHTML = '<p class="text-gray-500">No users found matching that name.</p>';
        }
    } catch (error) {
        console.error("Error searching users:", error);
        ui.friendSearchResults.innerHTML = '<p class="text-red-400">Could not search right now. Please try again.</p>';
    }
}

export async function sendFriendRequest(recipientId) {
    if (!state.currentUser) return;
    try {
        const sendReq = httpsCallable(functions, 'sendFriendRequest');
        await sendReq({ recipientId: recipientId });
        showMessage("Success", "Friend request sent!");
        ui.friendSearchResults.innerHTML = '';
        ui.friendSearchInput.value = '';
    } catch (error) {
        console.error("Error sending friend request:", error);
        showMessage("Error", error.message || "Could not send friend request.");
    }
}

export function openFriendRequestsModal() {
    renderFriendRequestsModal(friendRequestSenders);
}

export async function acceptFriendRequest(senderId) {
    if (!state.currentUser) return;
    try {
        const acceptReq = httpsCallable(functions, 'acceptFriendRequest');
        await acceptReq({ senderId: senderId });
        showMessage("Success", "Friend request accepted!");
        ui.friendRequestsModal?.classList.add('hidden');
    } catch (error) {
        console.error("Error accepting friend request:", error);
        showMessage("Error", "Could not accept friend request.");
    }
}

export async function declineFriendRequest(senderId) {
    if (!state.currentUser) return;
    try {
        const declineReq = httpsCallable(functions, 'declineFriendRequest');
        await declineReq({ senderId: senderId });
        showMessage("Success", "Friend request declined.");
        ui.friendRequestsModal?.classList.add('hidden');
    } catch (error) {
        console.error("Error declining friend request:", error);
        showMessage("Error", "Could not decline friend request.");
    }
}

export function listenForFriendsAndRequests(uid) {
    const userDocRef = doc(db, "users", uid);
    registerListener('friendsUser', onSnapshot(userDocRef, async (userDoc) => {
        if (userDoc.exists()) {
            const userData = userDoc.data();

            // Handle Friend Requests
            const requests = userData.friendRequests || [];
            updateFriendRequestCount(requests.length);
            if(requests.length > 0) {
                const requestPromises = requests.map(id => getDoc(doc(db, "users", id)));
                const requestDocs = await Promise.all(requestPromises);
                friendRequestSenders = requestDocs.map(d => ({id: d.id, ...d.data()}));
            } else {
                friendRequestSenders = [];
            }
            
            // Handle Friends List
            const friends = userData.friends || [];
            state.friendsList = friends;
            if (friends.length > 0) {
                const friendPromises = friends.map(id => getDoc(doc(db, "users", id)).catch(() => null));
                const friendDocs = await Promise.all(friendPromises);
                cachedFriendsData = friendDocs.filter(d => d && d.exists()).map(d => ({ id: d.id, ...d.data() }));
                state.friendsData = cachedFriendsData;
                renderFriendsList(cachedFriendsData);
            } else {
                cachedFriendsData = [];
                state.friendsData = [];
                renderFriendsList([]);
            }
            
            game.renderLeaderboard();

            // Handle Game Invites
            gameInvites = userData.gameInvites || [];
            state.pendingInviteCount = gameInvites.length;
            updateGameInviteCount(gameInvites.length);
            renderGameInvitesList(gameInvites);
            updateTabNotification({ pendingVotes: getPendingVotesCount(), pendingInvites: gameInvites.length });
        }
    }));
}

function getPendingVotesCount() {
    if (!state.activeClaims || !state.playerId) return 0;
    return state.activeClaims.filter(claim => {
        if (claim.playerId === state.playerId) return false;
        if (claim.votes && claim.votes[state.playerId] !== undefined) return false;
        if (claim.isRare && (claim.rareTier || 'ultra') === 'ultra' && state.currentGameData?.rarePhrases?.[claim.squareIndex]?.state === 'claimed' &&
            state.currentGameData.rarePhrases[claim.squareIndex].claimedBy === state.playerId) {
            return false;
        }
        return true;
    }).length;
}

export async function refreshFriendsData() {
    if (!state.currentUser) {
        cachedFriendsData = [];
        state.friendsData = [];
        return [];
    }
    const friends = Array.isArray(state.friendsList) ? state.friendsList : [];
    if (friends.length === 0) {
        cachedFriendsData = [];
        state.friendsData = [];
        return [];
    }
    try {
        const friendDocs = await Promise.all(friends.map(id => getDoc(doc(db, "users", id)).catch(() => null)));
        cachedFriendsData = friendDocs.filter(d => d && d.exists()).map(d => ({ id: d.id, ...d.data() }));
        state.friendsData = cachedFriendsData;
        renderFriendsList(cachedFriendsData);
        return cachedFriendsData;
    } catch (err) {
        console.warn("Could not refresh friends data:", err.code || err.message);
        return cachedFriendsData;
    }
}

export async function openInGameInviteModal() {
    if (!state.currentUser || !state.gameId) return;
    let friendsData = cachedFriendsData;
    if ((!friendsData || friendsData.length === 0) && state.friendsList && state.friendsList.length > 0) {
        const friendDocs = await Promise.all(state.friendsList.map(id => getDoc(doc(db, "users", id))));
        friendsData = friendDocs.filter(d => d.exists()).map(d => ({ id: d.id, ...d.data() }));
        cachedFriendsData = friendsData;
    }
    const inGameIds = (state.currentPlayers || []).map(p => p.id);
    renderInGameInviteModal(friendsData || [], state.gameId, inGameIds);
}

export async function sendGameInvite(friendId, gameId, triggerBtn = null) {
    if (!state.currentUser || !gameId) return;

    try {
        const inviteReq = httpsCallable(functions, 'sendGameInvite');
        await inviteReq({ friendId, gameId });
        if (triggerBtn) {
            triggerBtn.disabled = true;
            triggerBtn.textContent = 'Sent!';
            triggerBtn.classList.remove('bg-green-600', 'hover:bg-green-700');
            triggerBtn.classList.add('bg-gray-600', 'cursor-default');
        } else {
            showMessage("Success", "Game invite sent!");
            ui.inviteModal?.classList.add('hidden');
        }
    } catch (error) {
        console.error("Error sending game invite:", error);
        showMessage("Error", error?.message || "Could not send invite.");
    }
}

export function openGameInvitesModal() {
    renderGameInvitesModal(gameInvites);
}

export async function acceptGameInvite(gameId) {
    if (!state.currentUser) return;
    const currentUserId = state.currentUser.uid;
    const currentUserRef = doc(db, "users", currentUserId);

    const inviteToRemove = gameInvites.find(inv => inv.gameId === gameId);

    try {
        if (inviteToRemove) {
            await updateDoc(currentUserRef, {
                gameInvites: arrayRemove(inviteToRemove)
            });
        }
        window.location.href = `${window.location.origin}${window.location.pathname}?game=${gameId}`;
    } catch (error) {
        console.error("Error accepting game invite:", error);
        showMessage("Error", "Could not accept invite.");
    }
}

export async function declineGameInvite(gameId) {
    if (!state.currentUser) return;
    const currentUserId = state.currentUser.uid;
    const currentUserRef = doc(db, "users", currentUserId);

    const inviteToRemove = gameInvites.find(inv => inv.gameId === gameId);

    try {
        if (inviteToRemove) {
            await updateDoc(currentUserRef, {
                gameInvites: arrayRemove(inviteToRemove)
            });
        }
        showMessage("Success", "Invite declined.");
        ui.gameInvitesModal?.classList.add('hidden');
    } catch (error) {
        console.error("Error declining game invite:", error);
        showMessage("Error", "Could not decline invite.");
    }
}

