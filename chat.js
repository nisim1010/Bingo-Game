// Reusable Chat Controller (Firestore subcollection backed).
// Mounted for in-game chat (`activeGames/{gameId}/messages`) and structured so
// future lobby / party / guild chat can reuse the exact same controller.

import { db, functions } from './firebase.js';
import { collection, addDoc, query, orderBy, limit, onSnapshot, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";
import { state, registerListener, clearListener } from './stateManager.js';
import { ui, createModal, showToast, updateTabNotification, playNotificationSound } from './ui.js';

export const CHAT_MAX_LENGTH = 500;
const CHAT_MIN_INTERVAL_MS = 1000;
const CHAT_WINDOW_MS = 10000;
const CHAT_WINDOW_MAX_MSGS = 5;
const CHAT_FETCH_LIMIT = 150;

let activeChatInstance = null;
let activeChatGameId = null;

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatChatTime(msg) {
    const ms = msg.createdAt && typeof msg.createdAt.toMillis === 'function'
        ? msg.createdAt.toMillis()
        : (msg.clientCreatedAt || Date.now());
    try {
        return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
        return '';
    }
}

function isDesktopViewport() {
    return window.matchMedia('(min-width: 1024px)').matches;
}

/**
 * Extract unique mentioned participant IDs & names from message text.
 */
export function extractMentions(text, participants) {
    if (!text || !Array.isArray(participants) || participants.length === 0) {
        return { mentions: [], mentionNames: [] };
    }
    // Sort longer names first so "@John Doe" matches before "@John"
    const sorted = [...participants]
        .filter(p => p && p.id && p.name)
        .sort((a, b) => b.name.length - a.name.length);

    const mentionedIds = new Set();
    const mentionedNames = [];

    sorted.forEach(p => {
        const pattern = new RegExp(`(^|\\s)@${escapeRegex(p.name)}(?=$|\\s|[.,!?:;\\)\\]])`, 'i');
        if (pattern.test(text) && !mentionedIds.has(p.id)) {
            mentionedIds.add(p.id);
            mentionedNames.push(p.name);
        }
    });

    return {
        mentions: Array.from(mentionedIds),
        mentionNames: mentionedNames
    };
}

/**
 * Render message text into a container with safe DOM nodes, highlighting @mentions.
 */
function appendFormattedMessageText(containerEl, text, mentionNames = [], currentUserName = '') {
    if (!mentionNames || mentionNames.length === 0) {
        containerEl.textContent = text;
        return;
    }

    const sortedNames = [...new Set(mentionNames.filter(Boolean))]
        .sort((a, b) => b.length - a.length);
    if (sortedNames.length === 0) {
        containerEl.textContent = text;
        return;
    }

    const regex = new RegExp(`(@(?:${sortedNames.map(escapeRegex).join('|')}))(?=$|\\s|[.,!?:;\\)\\]])`, 'gi');
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            containerEl.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        }
        const token = match[1];
        const span = document.createElement('span');
        const isMe = currentUserName && token.slice(1).toLowerCase() === currentUserName.toLowerCase();
        span.className = isMe
            ? 'bg-amber-500/30 text-amber-200 font-bold px-1 rounded'
            : 'text-blue-300 font-semibold';
        span.textContent = token;
        containerEl.appendChild(span);
        lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
        containerEl.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
}

export class ChatController {
    constructor(options) {
        this.listenerKey = options.listenerKey || 'chat';
        this.collectionPath = options.collectionPath;
        this.getParticipants = options.getParticipants;
        this.getCurrentUser = options.getCurrentUser;
        this.isCurrentUserAdmin = options.isCurrentUserAdmin || (() => false);
        this.getMutedPlayers = options.getMutedPlayers || (() => ({}));
        this.canMuteUser = options.canMuteUser || (() => false);
        this.onToggleMute = options.onToggleMute || null;
        this.onSendMessage = options.onSendMessage || null;
        this.canDeleteMessage = options.canDeleteMessage;
        this.onDeleteMessage = options.onDeleteMessage;
        this.onUnreadChange = options.onUnreadChange || (() => {});

        this.elements = options.elements;
        this.isOpen = options.initialOpen ?? isDesktopViewport();
        this.messages = [];
        this.seenMessageIds = new Set();
        this.initialLoadDone = false;
        this.unreadCount = 0;
        this.unreadMentionCount = 0;
        this.sentTimestamps = [];

        // Autocomplete state
        this.mentionCandidates = [];
        this.mentionActiveIndex = 0;
        this.mentionRange = null;

        this._boundHandlers = [];
        this._bindEvents();
        this._applyVisibility();
        this.refreshState();
        this._startListening();
    }

    _listen(el, event, handler) {
        if (!el) return;
        el.addEventListener(event, handler);
        this._boundHandlers.push({ el, event, handler });
    }

    _bindEvents() {
        const { inputEl, sendBtnEl, closeBtnEl, backdropEl, messagesEl, jumpBtnEl, mentionDropdownEl } = this.elements;

        this._listen(sendBtnEl, 'click', () => this.sendCurrentInput());

        this._listen(inputEl, 'input', () => {
            this._updateCharCount();
            this._updateMentionAutocomplete();
        });

        this._listen(inputEl, 'keydown', (e) => {
            if (mentionDropdownEl && !mentionDropdownEl.classList.contains('hidden') && this.mentionCandidates.length > 0) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    this.mentionActiveIndex = (this.mentionActiveIndex + 1) % this.mentionCandidates.length;
                    this._renderMentionDropdown();
                    return;
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    this.mentionActiveIndex = (this.mentionActiveIndex - 1 + this.mentionCandidates.length) % this.mentionCandidates.length;
                    this._renderMentionDropdown();
                    return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    this._selectMentionCandidate(this.mentionCandidates[this.mentionActiveIndex]);
                    return;
                }
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this._hideMentionDropdown();
                    return;
                }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                this.sendCurrentInput();
            }
        });

        this._listen(closeBtnEl, 'click', () => this.setOpen(false));
        this._listen(backdropEl, 'click', () => this.setOpen(false));
        this._listen(this.elements.mutedListBtnEl, 'click', () => this._openMutedUsersModal());

        this._listen(messagesEl, 'scroll', () => {
            if (this._isScrolledToBottom()) {
                this.elements.jumpBtnEl?.classList.add('hidden');
            }
        });

        this._listen(jumpBtnEl, 'click', () => {
            this._scrollToBottom(true);
            jumpBtnEl.classList.add('hidden');
        });

        this._listen(window, 'focus', () => {
            if (this.isOpen && !document.hidden) {
                this.clearUnread();
            }
        });
        this._listen(document, 'visibilitychange', () => {
            if (this.isOpen && !document.hidden) {
                this.clearUnread();
            }
        });
        this._listen(window, 'resize', () => {
            this._applyVisibility();
        });
    }

    setOpen(open) {
        this.isOpen = Boolean(open);
        this._applyVisibility();
        if (this.isOpen) {
            this.clearUnread();
            this._scrollToBottom(false);
            if (!isDesktopViewport()) {
                // Keep focus gentle on mobile so keyboard doesn't immediately pop up unexpectedly
            } else {
                this.elements.inputEl?.focus();
            }
        } else {
            this._hideMentionDropdown();
        }
    }

    toggleOpen() {
        this.setOpen(!this.isOpen);
    }

    clearUnread() {
        if (this.unreadCount === 0 && this.unreadMentionCount === 0) return;
        this.unreadCount = 0;
        this.unreadMentionCount = 0;
        this.onUnreadChange({ unreadCount: 0, unreadMentionCount: 0 });
    }

    _applyVisibility() {
        const { panelEl, backdropEl } = this.elements;
        if (!panelEl) return;

        if (this.isOpen) {
            panelEl.classList.remove('hidden');
            panelEl.classList.add('flex');
            if (backdropEl) {
                backdropEl.classList.toggle('hidden', isDesktopViewport());
            }
        } else {
            panelEl.classList.add('hidden');
            panelEl.classList.remove('flex');
            if (backdropEl) {
                backdropEl.classList.add('hidden');
            }
        }

        if (ui.mobileTabBtnChat) {
            const highlightMobileChat = this.isOpen && !isDesktopViewport();
            ui.mobileTabBtnChat.classList.toggle('active', highlightMobileChat);
            ui.mobileTabBtnChat.classList.toggle('text-blue-400', highlightMobileChat);
            ui.mobileTabBtnChat.classList.toggle('text-gray-400', !highlightMobileChat);
        }
    }

    _isScrolledToBottom() {
        const el = this.elements.messagesEl;
        if (!el) return true;
        return (el.scrollHeight - el.scrollTop - el.clientHeight) <= 48;
    }

    _scrollToBottom(smooth = false) {
        const el = this.elements.messagesEl;
        if (!el) return;
        if (smooth && typeof el.scrollTo === 'function') {
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        } else {
            el.scrollTop = el.scrollHeight;
        }
    }

    _updateCharCount() {
        const { inputEl, charCountEl } = this.elements;
        if (!inputEl || !charCountEl) return;
        const len = inputEl.value.length;
        if (len >= 380) {
            charCountEl.textContent = `${len}/${CHAT_MAX_LENGTH}`;
            charCountEl.className = len >= CHAT_MAX_LENGTH
                ? 'text-[10px] font-bold text-red-400'
                : 'text-[10px] text-amber-300';
            charCountEl.classList.remove('hidden');
        } else {
            charCountEl.classList.add('hidden');
        }
    }

    _setRateError(text) {
        const el = this.elements.errorEl;
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('hidden', !text);
    }

    _updateMentionAutocomplete() {
        const { inputEl } = this.elements;
        if (!inputEl) return;
        const cursor = inputEl.selectionStart ?? inputEl.value.length;
        const beforeCursor = inputEl.value.slice(0, cursor);
        const match = beforeCursor.match(/(?:^|\s)@([^\s@]*)$/);

        if (!match) {
            this._hideMentionDropdown();
            return;
        }

        const queryStr = match[1].toLowerCase();
        const atPos = beforeCursor.lastIndexOf('@');
        const me = this.getCurrentUser();
        const participants = (this.getParticipants() || []).filter(p => p && p.name);

        // Prefer other players first, still allow matching any participant
        const filtered = participants
            .filter(p => p.id !== me?.id && p.name.toLowerCase().includes(queryStr))
            .slice(0, 6);

        if (filtered.length === 0) {
            this._hideMentionDropdown();
            return;
        }

        this.mentionCandidates = filtered;
        this.mentionActiveIndex = 0;
        this.mentionRange = { start: atPos, end: cursor };
        this._renderMentionDropdown();
    }

    _renderMentionDropdown() {
        const { mentionDropdownEl } = this.elements;
        if (!mentionDropdownEl) return;
        mentionDropdownEl.innerHTML = '';

        this.mentionCandidates.forEach((p, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            const isActive = idx === this.mentionActiveIndex;
            btn.className = `w-full text-left px-3 py-1.5 text-xs flex items-center justify-between gap-2 transition ${isActive ? 'bg-blue-600 text-white font-bold' : 'text-gray-200 hover:bg-gray-700'}`;
            const nameSpan = document.createElement('span');
            nameSpan.dir = 'auto';
            nameSpan.className = 'truncate';
            nameSpan.textContent = `@${p.name}`;
            btn.appendChild(nameSpan);
            btn.onmousedown = (e) => {
                e.preventDefault();
                this._selectMentionCandidate(p);
            };
            mentionDropdownEl.appendChild(btn);
        });

        mentionDropdownEl.classList.remove('hidden');
    }

    _selectMentionCandidate(player) {
        const { inputEl } = this.elements;
        if (!inputEl || !player || !this.mentionRange) return;
        const val = inputEl.value;
        const before = val.slice(0, this.mentionRange.start);
        const after = val.slice(this.mentionRange.end);
        const insertion = `@${player.name} `;
        const nextVal = (before + insertion + after).slice(0, CHAT_MAX_LENGTH);
        inputEl.value = nextVal;
        const newCursor = Math.min(nextVal.length, before.length + insertion.length);
        inputEl.focus();
        inputEl.setSelectionRange(newCursor, newCursor);
        this._hideMentionDropdown();
        this._updateCharCount();
    }

    _hideMentionDropdown() {
        this.mentionCandidates = [];
        this.mentionRange = null;
        this.elements.mentionDropdownEl?.classList.add('hidden');
    }

    isUserMuted(uid) {
        if (!uid) return false;
        const map = this.getMutedPlayers() || {};
        return Boolean(map[uid]);
    }

    refreshState() {
        const me = this.getCurrentUser();
        const amMuted = this.isUserMuted(me?.id);
        const amAdmin = Boolean(this.isCurrentUserAdmin());
        const { inputEl, sendBtnEl, mutedNoticeEl, mutedListBtnEl } = this.elements;

        if (mutedNoticeEl) {
            mutedNoticeEl.classList.toggle('hidden', !amMuted);
        }
        if (inputEl) {
            inputEl.disabled = amMuted;
            inputEl.placeholder = amMuted ? 'You are muted in chat' : 'Type a message or @mention...';
            inputEl.classList.toggle('opacity-50', amMuted);
            inputEl.classList.toggle('cursor-not-allowed', amMuted);
        }
        if (sendBtnEl) {
            sendBtnEl.disabled = amMuted;
        }
        if (amMuted) {
            this._hideMentionDropdown();
        }

        if (mutedListBtnEl) {
            const mutedIds = Object.keys(this.getMutedPlayers() || {});
            const showBtn = amAdmin && mutedIds.length > 0;
            mutedListBtnEl.classList.toggle('hidden', !showBtn);
            if (showBtn) {
                mutedListBtnEl.textContent = `🔇 Muted (${mutedIds.length})`;
            }
        }

        this._renderMessages();
    }

    _openMutedUsersModal() {
        if (!this.isCurrentUserAdmin()) return;
        const mutedMap = this.getMutedPlayers() || {};
        const entries = Object.entries(mutedMap);
        if (entries.length === 0) return;

        const modal = createModal('muted-chat-users-modal', `
            <div class="modal-content bg-gray-800 w-full max-w-md text-left relative border border-gray-700">
                <button data-action="close" class="absolute top-3 right-3 text-gray-400 hover:text-white text-2xl font-bold">&times;</button>
                <h2 class="text-xl font-bold text-red-400 mb-1">🔇 Muted Players</h2>
                <p class="text-xs text-gray-400 mb-4">Muted players cannot send messages and their previous messages are hidden from non-admins.</p>
                <div id="muted-chat-users-list" class="space-y-2 max-h-72 overflow-y-auto"></div>
            </div>
        `);

        const listEl = modal.querySelector('#muted-chat-users-list');
        if (!listEl) return;

        entries.forEach(([uid, info]) => {
            const livePlayer = (this.getParticipants() || []).find(p => p.id === uid);
            const name = livePlayer?.name || info?.playerName || uid;

            const row = document.createElement('div');
            row.className = 'flex items-center justify-between bg-gray-700 p-2.5 rounded-md gap-2';

            const nameSpan = document.createElement('span');
            nameSpan.dir = 'auto';
            nameSpan.className = 'text-sm text-gray-100 truncate font-medium';
            nameSpan.textContent = name;

            const unmuteBtn = document.createElement('button');
            unmuteBtn.type = 'button';
            unmuteBtn.className = 'bg-green-600 hover:bg-green-700 text-white text-xs font-bold py-1 px-3 rounded transition shrink-0';
            unmuteBtn.textContent = 'Unmute';
            unmuteBtn.onclick = async () => {
                unmuteBtn.disabled = true;
                unmuteBtn.textContent = '...';
                if (typeof this.onToggleMute === 'function') {
                    await this.onToggleMute(uid, false, name);
                }
                modal.classList.add('hidden');
            };

            row.appendChild(nameSpan);
            row.appendChild(unmuteBtn);
            listEl.appendChild(row);
        });
    }

    async sendCurrentInput() {
        const { inputEl, sendBtnEl } = this.elements;
        if (!inputEl) return;

        const me = this.getCurrentUser();
        if (!me || !me.id) return;
        if (this.isUserMuted(me.id)) {
            this._setRateError('You are muted by an admin and cannot send messages.');
            return;
        }

        const rawText = inputEl.value.trim();
        if (!rawText) return;

        if (rawText.length > CHAT_MAX_LENGTH) {
            this._setRateError(`Message exceeds ${CHAT_MAX_LENGTH} characters.`);
            return;
        }

        // Simple rate limit: min 1s between messages & max 5 messages per 10s
        const now = Date.now();
        this.sentTimestamps = this.sentTimestamps.filter(ts => now - ts < CHAT_WINDOW_MS);
        const lastSent = this.sentTimestamps[this.sentTimestamps.length - 1] || 0;
        if (now - lastSent < CHAT_MIN_INTERVAL_MS || this.sentTimestamps.length >= CHAT_WINDOW_MAX_MSGS) {
            this._setRateError('Slow down! Wait a moment before sending another message.');
            setTimeout(() => this._setRateError(''), 2500);
            return;
        }

        const participants = this.getParticipants() || [];
        const { mentions, mentionNames } = extractMentions(rawText, participants);

        this.sentTimestamps.push(now);
        this._setRateError('');
        this._hideMentionDropdown();
        inputEl.value = '';
        this._updateCharCount();

        if (sendBtnEl) sendBtnEl.disabled = true;
        try {
            if (typeof this.onSendMessage === 'function') {
                await this.onSendMessage({ text: rawText, mentions, mentionNames });
            } else {
                await addDoc(collection(db, this.collectionPath), {
                    senderId: me.id,
                    senderName: me.name || 'Player',
                    text: rawText,
                    mentions,
                    mentionNames,
                    clientCreatedAt: now,
                    createdAt: serverTimestamp()
                });
            }
            this._scrollToBottom(true);
        } catch (err) {
            console.error('Failed to send chat message:', err);
            inputEl.value = rawText;
            this._updateCharCount();
            this._setRateError(err?.message || 'Could not send message. Please try again.');
        } finally {
            if (sendBtnEl) sendBtnEl.disabled = this.isUserMuted(me.id);
        }
    }

    _startListening() {
        const q = query(
            collection(db, this.collectionPath),
            orderBy('createdAt', 'desc'),
            limit(CHAT_FETCH_LIMIT)
        );

        registerListener(this.listenerKey, onSnapshot(q, (snapshot) => {
            const wasAtBottom = this._isScrolledToBottom();
            const me = this.getCurrentUser();
            const incoming = [];

            snapshot.forEach(docSnap => {
                incoming.push({ id: docSnap.id, ...docSnap.data() });
            });

            // Sort oldest -> newest using server timestamp with client fallback
            incoming.sort((a, b) => {
                const aMs = a.createdAt?.toMillis ? a.createdAt.toMillis() : (a.clientCreatedAt || 0);
                const bMs = b.createdAt?.toMillis ? b.createdAt.toMillis() : (b.clientCreatedAt || 0);
                return aMs - bMs;
            });

            let newOtherCount = 0;
            let newMentionCount = 0;
            let latestMentionSender = null;

            if (this.initialLoadDone) {
                const amAdmin = Boolean(this.isCurrentUserAdmin());
                incoming.forEach(msg => {
                    if (this.seenMessageIds.has(msg.id)) return;
                    if (msg.senderId !== me?.id) {
                        if (this.isUserMuted(msg.senderId) && !amAdmin) return;
                        newOtherCount++;
                        const isTagged = Array.isArray(msg.mentions) && msg.mentions.includes(me?.id);
                        if (isTagged) {
                            newMentionCount++;
                            latestMentionSender = msg.senderName;
                        }
                    }
                });
            }

            incoming.forEach(msg => this.seenMessageIds.add(msg.id));
            this.messages = incoming;
            this._renderMessages();

            if (!this.initialLoadDone) {
                this.initialLoadDone = true;
                this._scrollToBottom(false);
                return;
            }

            const chatVisibleToUser = this.isOpen && !document.hidden && document.hasFocus();
            if (newOtherCount > 0) {
                if (!chatVisibleToUser) {
                    this.unreadCount += newOtherCount;
                    this.unreadMentionCount += newMentionCount;
                    this.onUnreadChange({
                        unreadCount: this.unreadCount,
                        unreadMentionCount: this.unreadMentionCount
                    });
                }
                if (newMentionCount > 0) {
                    playNotificationSound('alert');
                    if (!this.isOpen && !document.hidden) {
                        showToast(`💬 ${latestMentionSender || 'Someone'} mentioned you in chat!`, 'info', 4000);
                    }
                }
            }

            const latestIsMine = incoming.length > 0 && incoming[incoming.length - 1].senderId === me?.id;
            if (wasAtBottom || latestIsMine) {
                this._scrollToBottom(false);
                this.elements.jumpBtnEl?.classList.add('hidden');
            } else if (newOtherCount > 0) {
                this.elements.jumpBtnEl?.classList.remove('hidden');
            }
        }, (error) => {
            console.warn('Chat listener error:', error.code || error.message);
        }));
    }

    _renderMessages() {
        const { messagesEl } = this.elements;
        if (!messagesEl) return;
        const me = this.getCurrentUser();
        const amAdmin = Boolean(this.isCurrentUserAdmin());

        const visibleMessages = this.messages.filter(msg => {
            const senderMuted = this.isUserMuted(msg.senderId);
            if (!senderMuted) return true;
            // Muted player's previous messages are only visible to the muted user and admins
            return msg.senderId === me?.id || amAdmin;
        });

        if (visibleMessages.length === 0) {
            messagesEl.innerHTML = '<p class="text-xs text-gray-500 italic text-center py-6">No messages yet. Type @ to mention a player!</p>';
            return;
        }

        const fragment = document.createDocumentFragment();
        visibleMessages.forEach(msg => {
            const isMine = msg.senderId === me?.id;
            const senderMuted = this.isUserMuted(msg.senderId);
            const isTaggedMe = !isMine && !senderMuted && Array.isArray(msg.mentions) && msg.mentions.includes(me?.id);
            const canDelete = typeof this.canDeleteMessage === 'function' ? this.canDeleteMessage(msg) : false;
            const canMute = typeof this.canMuteUser === 'function' ? this.canMuteUser(msg.senderId) : false;

            const item = document.createElement('div');
            item.className = `group rounded-lg p-2 text-xs transition ${
                senderMuted
                    ? 'bg-gray-800/80 border border-dashed border-red-500/50 opacity-75'
                    : (isTaggedMe
                        ? 'bg-amber-900/40 border-l-4 border-amber-400'
                        : (isMine ? 'bg-blue-900/30 border border-blue-700/40' : 'bg-gray-700/70'))
            }`;

            const header = document.createElement('div');
            header.className = 'flex items-center justify-between gap-2 mb-0.5';

            const leftMeta = document.createElement('div');
            leftMeta.className = 'flex items-center gap-1.5 min-w-0';

            const senderEl = document.createElement('span');
            senderEl.dir = 'auto';
            senderEl.className = `font-bold truncate ${senderMuted ? 'text-red-300' : (isMine ? 'text-blue-300' : (isTaggedMe ? 'text-amber-300' : 'text-gray-200'))}`;
            senderEl.textContent = msg.senderName || 'Player';
            leftMeta.appendChild(senderEl);

            if (senderMuted) {
                const mutedPill = document.createElement('span');
                mutedPill.className = 'text-[9px] bg-red-900/80 border border-red-500/60 text-red-200 font-semibold px-1 rounded shrink-0';
                mutedPill.title = 'Hidden from other players (visible only to muted user & admins)';
                mutedPill.textContent = '🔇 Hidden';
                leftMeta.appendChild(mutedPill);
            } else if (isTaggedMe) {
                const tagPill = document.createElement('span');
                tagPill.className = 'text-[9px] bg-amber-500 text-gray-900 font-bold px-1 rounded shrink-0';
                tagPill.textContent = 'MENTION';
                leftMeta.appendChild(tagPill);
            }

            const rightMeta = document.createElement('div');
            rightMeta.className = 'flex items-center gap-1 shrink-0';

            const timeEl = document.createElement('span');
            timeEl.className = 'text-[10px] text-gray-400';
            timeEl.textContent = formatChatTime(msg);
            rightMeta.appendChild(timeEl);

            if (canMute && typeof this.onToggleMute === 'function') {
                const muteBtn = document.createElement('button');
                muteBtn.type = 'button';
                muteBtn.title = senderMuted ? `Unmute ${msg.senderName}` : `Mute ${msg.senderName}`;
                muteBtn.className = `${senderMuted ? 'text-green-400 hover:text-green-300 opacity-100' : 'text-gray-400 hover:text-amber-400 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100'} transition text-xs leading-none px-1`;
                muteBtn.textContent = senderMuted ? '🔊' : '🔇';
                muteBtn.onclick = async () => {
                    muteBtn.disabled = true;
                    await this.onToggleMute(msg.senderId, !senderMuted, msg.senderName);
                    muteBtn.disabled = false;
                };
                rightMeta.appendChild(muteBtn);
            }

            if (canDelete && typeof this.onDeleteMessage === 'function') {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.title = 'Delete message';
                delBtn.className = 'text-gray-400 hover:text-red-400 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition text-xs leading-none px-1';
                delBtn.textContent = '🗑';
                delBtn.onclick = async () => {
                    delBtn.disabled = true;
                    try {
                        await this.onDeleteMessage(msg.id);
                    } catch (err) {
                        console.error('Failed to delete message:', err);
                        showToast('Could not delete message.', 'error');
                        delBtn.disabled = false;
                    }
                };
                rightMeta.appendChild(delBtn);
            }

            header.appendChild(leftMeta);
            header.appendChild(rightMeta);
            item.appendChild(header);

            const body = document.createElement('p');
            body.dir = 'auto';
            body.className = 'chat-message-text text-gray-100 whitespace-pre-wrap break-words leading-snug';
            appendFormattedMessageText(body, msg.text || '', msg.mentionNames || [], me?.name || '');
            item.appendChild(body);

            fragment.appendChild(item);
        });

        messagesEl.innerHTML = '';
        messagesEl.appendChild(fragment);
    }

    destroy() {
        clearListener(this.listenerKey);
        this._boundHandlers.forEach(({ el, event, handler }) => {
            el.removeEventListener(event, handler);
        });
        this._boundHandlers = [];
        this._hideMentionDropdown();
        if (this.elements.messagesEl) this.elements.messagesEl.innerHTML = '';
        if (this.elements.inputEl) {
            this.elements.inputEl.value = '';
            this.elements.inputEl.disabled = false;
            this.elements.inputEl.classList.remove('opacity-50', 'cursor-not-allowed');
            this.elements.inputEl.placeholder = 'Type a message or @mention...';
        }
        if (this.elements.sendBtnEl) this.elements.sendBtnEl.disabled = false;
        this.elements.mutedNoticeEl?.classList.add('hidden');
        this.elements.mutedListBtnEl?.classList.add('hidden');
        this._setRateError('');
        this.elements.jumpBtnEl?.classList.add('hidden');
        this.elements.panelEl?.classList.add('hidden');
        this.elements.backdropEl?.classList.add('hidden');
    }
}

function updateChatBadges(unreadCount, unreadMentionCount) {
    state.unreadChatCount = unreadCount;
    state.unreadChatMentions = unreadMentionCount;

    [ui.chatUnreadBadge, ui.chatHeaderUnreadBadge, ui.mobileNavChatBadge].forEach(badge => {
        if (!badge) return;
        badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
        badge.classList.toggle('hidden', unreadCount <= 0);
        if (unreadMentionCount > 0) {
            badge.classList.remove('bg-blue-500');
            badge.classList.add('bg-red-500');
        } else {
            badge.classList.remove('bg-red-500');
            badge.classList.add('bg-blue-500');
        }
    });

    // Title alert ONLY for @mentions (not normal messages); preserves vote/invite alerts
    const pendingVotes = (state.activeClaims || []).filter(c => {
        if (!state.playerId || c.playerId === state.playerId) return false;
        if (c.votes && c.votes[state.playerId] !== undefined) return false;
        if (c.isRare && (c.rareTier || 'ultra') === 'ultra' && state.currentGameData?.rarePhrases?.[c.squareIndex]?.claimedBy === state.playerId) return false;
        return true;
    }).length;

    updateTabNotification({
        pendingVotes,
        pendingInvites: state.pendingInviteCount || 0,
        unreadMentions: unreadMentionCount
    });
}

export function ensureGameChat(gameId) {
    if (!gameId) return;
    if (activeChatInstance && activeChatGameId === gameId) return;
    initGameChat(gameId);
}

function isCurrentUserGameAdmin() {
    const uid = state.playerId || state.currentUser?.uid;
    const g = state.currentGameData;
    if (!uid || !g) return false;
    return g.creatorId === uid || (Array.isArray(g.managers) && g.managers.includes(uid));
}

export async function setPlayerChatMuted(targetPlayerId, muted, targetPlayerName = 'Player') {
    if (!state.gameId || !targetPlayerId) return false;
    try {
        const muteReq = httpsCallable(functions, 'muteChatPlayer');
        await muteReq({
            gameId: state.gameId,
            targetPlayerId,
            muted: Boolean(muted),
            targetPlayerName
        });
        showToast(
            muted
                ? `🔇 Muted ${targetPlayerName} in chat (their messages are now hidden from non-admins).`
                : `🔊 Unmuted ${targetPlayerName} in chat.`,
            'info',
            3500
        );
        return true;
    } catch (err) {
        console.error('Failed to update mute state:', err);
        showToast(err?.message || 'Could not update mute state.', 'error');
        return false;
    }
}

export function refreshGameChatState() {
    if (activeChatInstance) {
        activeChatInstance.refreshState();
    }
}

export function initGameChat(gameId) {
    destroyGameChat();
    if (!gameId || !ui.chatPanel) return;
    activeChatGameId = gameId;

    activeChatInstance = new ChatController({
        listenerKey: 'chat',
        collectionPath: `activeGames/${gameId}/messages`,
        initialOpen: isDesktopViewport(),
        getParticipants: () => (state.currentPlayers || []).map(p => ({ id: p.id, name: p.playerName })),
        getCurrentUser: () => {
            const me = (state.currentPlayers || []).find(p => p.id === state.playerId);
            return {
                id: state.playerId || state.currentUser?.uid,
                name: me?.playerName || state.currentUser?.displayName || 'Player'
            };
        },
        isCurrentUserAdmin: isCurrentUserGameAdmin,
        getMutedPlayers: () => state.currentGameData?.mutedPlayers || {},
        canMuteUser: (targetUid) => {
            const myUid = state.playerId || state.currentUser?.uid;
            const g = state.currentGameData;
            if (!targetUid || !myUid || !g) return false;
            if (!isCurrentUserGameAdmin()) return false;
            if (targetUid === myUid || targetUid === g.creatorId) return false;
            const isCreator = g.creatorId === myUid;
            if (!isCreator && Array.isArray(g.managers) && g.managers.includes(targetUid)) return false;
            return true;
        },
        onToggleMute: (targetUid, muted, targetName) => setPlayerChatMuted(targetUid, muted, targetName),
        onSendMessage: async ({ text, mentions, mentionNames }) => {
            const sendReq = httpsCallable(functions, 'sendChatMessage');
            await sendReq({ gameId, text, mentions, mentionNames });
        },
        canDeleteMessage: (msg) => {
            const uid = state.playerId || state.currentUser?.uid;
            if (!uid) return false;
            return isCurrentUserGameAdmin() || msg.senderId === uid;
        },
        onDeleteMessage: async (messageId) => {
            const deleteReq = httpsCallable(functions, 'deleteChatMessage');
            await deleteReq({ gameId, messageId });
        },
        onUnreadChange: ({ unreadCount, unreadMentionCount }) => {
            updateChatBadges(unreadCount, unreadMentionCount);
        },
        elements: {
            panelEl: ui.chatPanel,
            backdropEl: ui.chatDrawerBackdrop,
            messagesEl: ui.chatMessagesList,
            inputEl: ui.chatInput,
            sendBtnEl: ui.chatSendBtn,
            closeBtnEl: ui.chatCloseBtn,
            mentionDropdownEl: ui.chatMentionDropdown,
            charCountEl: ui.chatCharCount,
            errorEl: ui.chatRateError,
            jumpBtnEl: ui.chatJumpBottomBtn,
            mutedNoticeEl: ui.chatMutedNotice,
            mutedListBtnEl: ui.chatMutedListBtn
        }
    });
}

export function toggleGameChat() {
    if (activeChatInstance) {
        activeChatInstance.toggleOpen();
    }
}

export function setGameChatOpen(open) {
    if (activeChatInstance) {
        activeChatInstance.setOpen(open);
    }
}

export function isGameChatOpen() {
    return Boolean(activeChatInstance && activeChatInstance.isOpen);
}

export function destroyGameChat() {
    if (activeChatInstance) {
        activeChatInstance.destroy();
        activeChatInstance = null;
    }
    activeChatGameId = null;
    state.unreadChatCount = 0;
    state.unreadChatMentions = 0;
    if (ui.chatUnreadBadge) ui.chatUnreadBadge.classList.add('hidden');
    if (ui.chatHeaderUnreadBadge) ui.chatHeaderUnreadBadge.classList.add('hidden');
    if (ui.mobileNavChatBadge) ui.mobileNavChatBadge.classList.add('hidden');
    updateTabNotification({
        pendingVotes: 0,
        pendingInvites: state.pendingInviteCount || 0,
        unreadMentions: 0
    });
}
