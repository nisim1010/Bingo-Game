// Recent Phrase Sets manager: per-user persistence on users/{uid}.phraseSets,
// migration from legacy activeGames/pastGames, game-type separation, metadata,
// safe deletion (never touches games), and grid-size mismatch handling.

import { db } from './firebase.js';
import { doc, getDoc, updateDoc, collection, query, where, limit, getDocs } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { state } from './stateManager.js';
import { ui, showConfirm, showToast } from './ui.js';
import { ALLOWED_GRID_SIZES } from './gameSettings.js';

const MAX_SAVED_SETS = 30;
const VALID_SET_TYPES = ['phrase', 'classic', 'social'];

let migrationAttemptedForUid = null;

export function normalizeSetType(rawType) {
    if (VALID_SET_TYPES.includes(rawType)) return rawType;
    return 'phrase'; // Migrate unknown/legacy sets to Phrase by default
}

export function getSetTypeMeta(type) {
    switch (normalizeSetType(type)) {
        case 'classic':
            return { label: 'Classic', badgeClass: 'bg-green-700 text-green-100', heading: '📜 Recent Classic Sets' };
        case 'social':
            return { label: 'Prediction', badgeClass: 'bg-purple-700 text-purple-100', heading: '📜 Recent Prediction Sets' };
        case 'phrase':
        default:
            return { label: 'Phrase', badgeClass: 'bg-blue-700 text-blue-100', heading: '📜 Recent Phrase Sets' };
    }
}

export function getLargestFittingGrid(phraseCount) {
    let best = null;
    for (const size of ALLOWED_GRID_SIZES) {
        if (phraseCount >= size * size) {
            best = size;
        }
    }
    return best;
}

export function formatFitGridLabel(phraseCount) {
    const best = getLargestFittingGrid(phraseCount);
    if (!best) return '<3×3';
    const exact = best * best === phraseCount;
    return exact ? `${best}×${best}` : `Up to ${best}×${best}`;
}

export function detectLanguageBadge(phrases) {
    const sampleText = (phrases || []).slice(0, 6).join(' ');
    const hasHebrew = /[\u0590-\u05FF]/.test(sampleText);
    const hasLatin = /[A-Za-z]/.test(sampleText);
    if (hasHebrew && hasLatin) return { label: 'HE/EN', color: 'bg-indigo-600' };
    if (hasHebrew) return { label: 'HE', color: 'bg-purple-600' };
    return { label: 'EN', color: 'bg-emerald-600' };
}

function buildContentSignature(type, phrases) {
    const norm = (phrases || []).map(p => String(p || '').trim().toLowerCase()).filter(Boolean);
    return `${normalizeSetType(type)}::${norm.join('\n')}`;
}

function toMs(ts) {
    if (!ts) return 0;
    if (typeof ts === 'number') return ts;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizePhraseSet(raw, fallbackIndex = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const phrases = Array.isArray(raw.phrases)
        ? raw.phrases.map(p => String(p || '').trim()).filter(Boolean)
        : [];
    if (phrases.length === 0) return null;

    const type = normalizeSetType(raw.type || raw.mode);
    const sharedRares = Array.isArray(raw.sharedRares)
        ? raw.sharedRares.map(p => (typeof p === 'string' ? p : p?.text || '').trim()).filter(Boolean)
        : [];
    const ultraRares = Array.isArray(raw.ultraRares)
        ? raw.ultraRares.map(p => (typeof p === 'string' ? p : p?.text || '').trim()).filter(Boolean)
        : [];

    const now = Date.now();
    const createdAt = toMs(raw.createdAt) || now - fallbackIndex * 1000;
    const lastUsedAt = toMs(raw.lastUsedAt) || createdAt;
    const gridSize = ALLOWED_GRID_SIZES.includes(Number(raw.gridSize))
        ? Number(raw.gridSize)
        : (getLargestFittingGrid(phrases.length) || 5);

    return {
        id: raw.id || `set_${createdAt}_${fallbackIndex}_${Math.random().toString(36).slice(2, 7)}`,
        name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '',
        type,
        phrases,
        sharedRares,
        ultraRares,
        gridSize,
        createdAt,
        lastUsedAt
    };
}

export function getNormalizedUserPhraseSets(rawSets = state.userPhraseSets) {
    const list = Array.isArray(rawSets) ? rawSets : [];
    const normalized = [];
    const seenIds = new Set();
    list.forEach((item, idx) => {
        const clean = normalizePhraseSet(item, idx);
        if (clean && !seenIds.has(clean.id)) {
            seenIds.add(clean.id);
            normalized.push(clean);
        }
    });
    normalized.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
    return normalized;
}

/**
 * One-time idempotent migration per user:
 * 1. Ensures any existing user.phraseSets entries have a valid `type` (default 'phrase').
 * 2. If `phraseSetsMigrated` is not yet true, imports unique sets from recent activeGames & pastGames.
 */
export async function migratePhraseSetsIfNeeded(uid, userData) {
    if (!uid || !userData) return;
    if (migrationAttemptedForUid === uid) return;
    migrationAttemptedForUid = uid;

    const rawExisting = Array.isArray(userData.phraseSets) ? userData.phraseSets : [];
    let needsWrite = false;

    // Check if any existing saved set is missing `type` or `id` or `lastUsedAt`
    for (const item of rawExisting) {
        if (!item || !VALID_SET_TYPES.includes(item.type) || !item.id || !item.lastUsedAt) {
            needsWrite = true;
            break;
        }
    }

    const merged = getNormalizedUserPhraseSets(rawExisting);
    const seenSigs = new Set(merged.map(s => buildContentSignature(s.type, s.phrases)));

    let scanFailed = false;
    if (!userData.phraseSetsMigrated) {
        needsWrite = true;
        const legacyDocs = [];

        // Pull ONLY games created by this user (never import other players' sets)
        try {
            const q = query(collection(db, "activeGames"), where("creatorId", "==", uid), limit(15));
            const snap = await getDocs(q);
            snap.forEach(d => legacyDocs.push({ id: d.id, ...d.data() }));
        } catch (err) {
            scanFailed = true;
            console.warn("Could not scan own activeGames during phrase set migration:", err.code || err.message);
        }

        // Also check user's pastGames created by this user (up to 10 most recent)
        const pastIds = Array.isArray(userData.pastGames) ? userData.pastGames.slice(-10) : [];
        if (pastIds.length > 0) {
            const pastSnaps = await Promise.all(
                pastIds.map(id => getDoc(doc(db, "pastGames", id)).catch(() => null))
            );
            pastSnaps.forEach(snap => {
                if (snap && snap.exists() && snap.data().creatorId === uid) {
                    legacyDocs.push({ id: snap.id, ...snap.data() });
                }
            });
        }

        legacyDocs.forEach((g, idx) => {
            if (!Array.isArray(g.allPhrases) || g.allPhrases.length === 0) return;
            const type = normalizeSetType(g.mode);
            const sig = buildContentSignature(type, g.allPhrases);
            if (seenSigs.has(sig)) return;
            seenSigs.add(sig);

            const ts = toMs(g.createdAt) || (Date.now() - (idx + 1) * 60000);
            const ultra = Array.isArray(g.rarePhrases)
                ? g.rarePhrases.map(r => (typeof r === 'string' ? r : r?.text || '').trim()).filter(Boolean)
                : [];
            const shared = Array.isArray(g.sharedRares)
                ? g.sharedRares.map(r => (typeof r === 'string' ? r : r?.text || '').trim()).filter(Boolean)
                : [];
            const normalized = normalizePhraseSet({
                id: `migrated_${g.id}`,
                name: '',
                type,
                phrases: g.allPhrases,
                sharedRares: shared,
                ultraRares: ultra,
                gridSize: g.settings?.gridSize || getLargestFittingGrid(g.allPhrases.length) || 5,
                createdAt: ts,
                lastUsedAt: ts
            }, idx);
            if (normalized) merged.push(normalized);
        });
    }

    if (needsWrite) {
        merged.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
        const trimmed = merged.slice(0, MAX_SAVED_SETS);
        const updatePayload = { phraseSets: trimmed };
        if (!scanFailed) {
            updatePayload.phraseSetsMigrated = true;
        }
        try {
            await updateDoc(doc(db, "users", uid), updatePayload);
            state.userPhraseSets = trimmed;
        } catch (err) {
            console.warn("Could not persist migrated phrase sets:", err.code || err.message);
            migrationAttemptedForUid = null;
        }
    }
}

export function resetPhraseSetMigrationFlag() {
    migrationAttemptedForUid = null;
}

/**
 * Save or update (bump lastUsedAt) a phrase set on the current user's document.
 * Completely independent from activeGames/pastGames.
 */
export async function saveRecentPhraseSet({ type, phrases, sharedRares = [], ultraRares = [], gridSize = 5, name = '' }) {
    if (!state.currentUser?.uid) return;
    const cleanPhrases = (phrases || []).map(p => String(p || '').trim()).filter(Boolean);
    if (cleanPhrases.length === 0) return;

    const cleanType = normalizeSetType(type);
    const cleanShared = (sharedRares || []).map(p => String(p || '').trim()).filter(Boolean);
    const cleanUltra = (ultraRares || []).map(p => String(p || '').trim()).filter(Boolean);
    const cleanName = String(name || '').trim().slice(0, 80);
    const now = Date.now();

    const currentSets = getNormalizedUserPhraseSets(state.userPhraseSets);
    const sig = buildContentSignature(cleanType, cleanPhrases);

    const existingIdx = currentSets.findIndex(s => buildContentSignature(s.type, s.phrases) === sig);
    if (existingIdx !== -1) {
        const existing = currentSets[existingIdx];
        currentSets[existingIdx] = {
            ...existing,
            name: cleanName || existing.name || '',
            sharedRares: cleanShared.length > 0 ? cleanShared : existing.sharedRares,
            ultraRares: cleanUltra.length > 0 ? cleanUltra : existing.ultraRares,
            gridSize: ALLOWED_GRID_SIZES.includes(Number(gridSize)) ? Number(gridSize) : existing.gridSize,
            lastUsedAt: now
        };
    } else {
        currentSets.unshift({
            id: `set_${now}_${Math.random().toString(36).slice(2, 7)}`,
            name: cleanName,
            type: cleanType,
            phrases: cleanPhrases,
            sharedRares: cleanShared,
            ultraRares: cleanUltra,
            gridSize: ALLOWED_GRID_SIZES.includes(Number(gridSize)) ? Number(gridSize) : (getLargestFittingGrid(cleanPhrases.length) || 5),
            createdAt: now,
            lastUsedAt: now
        });
    }

    currentSets.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
    const trimmed = currentSets.slice(0, MAX_SAVED_SETS);
    state.userPhraseSets = trimmed;

    try {
        await updateDoc(doc(db, "users", state.currentUser.uid), {
            phraseSets: trimmed,
            phraseSetsMigrated: true
        });
    } catch (err) {
        console.warn("Could not save recent phrase set:", err.code || err.message);
    }
}

export async function touchPhraseSetLastUsed(setId) {
    if (!state.currentUser?.uid || !setId) return;
    const currentSets = getNormalizedUserPhraseSets(state.userPhraseSets);
    const idx = currentSets.findIndex(s => s.id === setId);
    if (idx === -1) return;
    currentSets[idx] = { ...currentSets[idx], lastUsedAt: Date.now() };
    currentSets.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
    state.userPhraseSets = currentSets;
    try {
        await updateDoc(doc(db, "users", state.currentUser.uid), { phraseSets: currentSets });
    } catch (err) {
        console.warn("Could not update lastUsedAt:", err.code || err.message);
    }
}

export async function deletePhraseSet(setId) {
    if (!state.currentUser?.uid || !setId) return false;
    const currentSets = getNormalizedUserPhraseSets(state.userPhraseSets);
    const target = currentSets.find(s => s.id === setId);
    if (!target) return false;

    const label = target.name || target.phrases.slice(0, 2).join(', ');
    const confirmed = await showConfirm(
        'Delete Phrase Set',
        `Delete "${label}" (${target.phrases.length} phrases)? This will NOT affect any games already created from it.`,
        'Yes, Delete'
    );
    if (!confirmed) return false;

    const nextSets = currentSets.filter(s => s.id !== setId);
    try {
        await updateDoc(doc(db, "users", state.currentUser.uid), { phraseSets: nextSets });
        state.userPhraseSets = nextSets;
        showToast('Phrase set deleted.', 'info', 2500);
        return true;
    } catch (err) {
        console.error("Failed to delete phrase set:", err);
        showToast('Could not delete phrase set.', 'error');
        return false;
    }
}

function formatDateShort(ms) {
    if (!ms) return 'Unknown date';
    try {
        return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    } catch (_) {
        return 'Recent';
    }
}

/**
 * Render the Create-screen Recent Phrase Sets panel filtered to the active game mode.
 */
export function renderCreateRecentPhraseSets({ onUseSet } = {}) {
    if (!ui.recentGames) return;
    const activeType = normalizeSetType(state.gameMode);
    const typeMeta = getSetTypeMeta(activeType);

    if (ui.recentSetsHeading) {
        ui.recentSetsHeading.textContent = typeMeta.heading;
    }
    if (ui.recentSetsTypeBadge) {
        ui.recentSetsTypeBadge.textContent = typeMeta.label;
        ui.recentSetsTypeBadge.className = `text-[11px] font-bold px-2 py-0.5 rounded-full ${typeMeta.badgeClass}`;
    }

    ui.recentGames.innerHTML = '';

    if (!state.currentUser) {
        ui.recentGames.innerHTML = '<p class="text-gray-500 text-center py-6 text-sm">Log in to view and manage your saved phrase sets.</p>';
        return;
    }

    const sets = getNormalizedUserPhraseSets(state.userPhraseSets)
        .filter(s => s.type === activeType);

    if (sets.length === 0) {
        const emptyHint = activeType === 'social'
            ? 'No saved Prediction sets yet. Submitted prediction boards are saved automatically so you can reuse them when drafting.'
            : `No saved ${typeMeta.label} sets yet. Games you create will appear here.`;
        ui.recentGames.innerHTML = `<p class="text-gray-500 text-center py-6 text-sm">${emptyHint}</p>`;
        return;
    }

    const fragment = document.createDocumentFragment();
    sets.forEach(set => {
        const card = document.createElement('div');
        card.className = 'bg-gray-700/90 border border-gray-600/70 p-3 rounded-lg mb-2.5 flex flex-col gap-2';

        const topRow = document.createElement('div');
        topRow.className = 'flex items-center justify-between gap-2';

        const badgesWrap = document.createElement('div');
        badgesWrap.className = 'flex items-center gap-1.5 flex-wrap';

        const typeBadge = document.createElement('span');
        typeBadge.className = `${typeMeta.badgeClass} text-[10px] font-bold px-1.5 py-0.5 rounded`;
        typeBadge.textContent = typeMeta.label;
        badgesWrap.appendChild(typeBadge);

        const lang = detectLanguageBadge(set.phrases);
        const langBadge = document.createElement('span');
        langBadge.className = `${lang.color} text-white text-[10px] font-bold px-1.5 py-0.5 rounded`;
        langBadge.textContent = lang.label;
        badgesWrap.appendChild(langBadge);

        const fitBadge = document.createElement('span');
        fitBadge.className = 'bg-gray-800 border border-gray-500 text-gray-200 text-[10px] font-semibold px-1.5 py-0.5 rounded';
        fitBadge.textContent = formatFitGridLabel(set.phrases.length);
        badgesWrap.appendChild(fitBadge);

        topRow.appendChild(badgesWrap);

        const dateEl = document.createElement('span');
        dateEl.className = 'text-[11px] text-gray-400 shrink-0';
        dateEl.title = `Last used: ${new Date(set.lastUsedAt).toLocaleString()}`;
        dateEl.textContent = formatDateShort(set.lastUsedAt);
        topRow.appendChild(dateEl);

        card.appendChild(topRow);

        if (set.name) {
            const nameEl = document.createElement('p');
            nameEl.dir = 'auto';
            nameEl.className = 'text-sm font-bold text-white truncate';
            nameEl.textContent = set.name;
            card.appendChild(nameEl);
        }

        const previewEl = document.createElement('p');
        previewEl.dir = 'auto';
        previewEl.className = 'text-xs text-gray-200 line-clamp-2 break-words';
        previewEl.textContent = set.phrases.slice(0, 3).join(' · ');
        card.appendChild(previewEl);

        const metaParts = [`${set.phrases.length} phrases`];
        if (set.sharedRares.length > 0) metaParts.push(`${set.sharedRares.length} shared`);
        if (set.ultraRares.length > 0) metaParts.push(`${set.ultraRares.length} ultra`);

        const footerRow = document.createElement('div');
        footerRow.className = 'flex items-center justify-between gap-2 pt-1 border-t border-gray-600/60';

        const metaEl = document.createElement('span');
        metaEl.className = 'text-[11px] text-gray-400 truncate';
        metaEl.textContent = metaParts.join(' · ');
        footerRow.appendChild(metaEl);

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'flex items-center gap-1.5 shrink-0';

        if (activeType !== 'social' && typeof onUseSet === 'function') {
            const useBtn = document.createElement('button');
            useBtn.type = 'button';
            useBtn.className = 'bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold py-1 px-2.5 rounded transition';
            useBtn.textContent = 'Use';
            useBtn.onclick = () => {
                onUseSet(set);
                touchPhraseSetLastUsed(set.id);
            };
            actionsWrap.appendChild(useBtn);
        } else if (activeType === 'social') {
            const noteBadge = document.createElement('span');
            noteBadge.className = 'text-[10px] text-purple-300';
            noteBadge.textContent = 'Load in Draft';
            actionsWrap.appendChild(noteBadge);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.title = 'Delete saved set';
        delBtn.className = 'bg-red-700/80 hover:bg-red-600 text-white text-xs font-bold py-1 px-2 rounded transition';
        delBtn.textContent = '🗑';
        delBtn.onclick = async () => {
            const deleted = await deletePhraseSet(set.id);
            if (deleted) {
                renderCreateRecentPhraseSets({ onUseSet });
            }
        };
        actionsWrap.appendChild(delBtn);

        footerRow.appendChild(actionsWrap);
        card.appendChild(footerRow);
        fragment.appendChild(card);
    });

    ui.recentGames.appendChild(fragment);
}

/**
 * Render saved Prediction sets on the Draft view so players can load or delete them.
 */
export function renderDraftRecentPredictionSets({ containerEl, onUseSet } = {}) {
    if (!containerEl) return;
    containerEl.innerHTML = '';

    if (!state.currentUser) {
        containerEl.innerHTML = '<p class="text-xs text-gray-500 text-center py-2">Log in to access saved prediction sets.</p>';
        return;
    }

    const sets = getNormalizedUserPhraseSets(state.userPhraseSets)
        .filter(s => s.type === 'social');

    if (sets.length === 0) {
        containerEl.innerHTML = '<p class="text-xs text-gray-500 text-center py-2">No saved Prediction sets yet — submitting your board saves it automatically.</p>';
        return;
    }

    const fragment = document.createDocumentFragment();
    sets.forEach(set => {
        const row = document.createElement('div');
        row.className = 'bg-gray-700/80 border border-gray-600/70 rounded-md p-2.5 flex items-center justify-between gap-2 text-xs';

        const info = document.createElement('div');
        info.className = 'min-w-0 flex-1';

        const top = document.createElement('div');
        top.className = 'flex items-center gap-1.5 flex-wrap mb-0.5';
        const fitBadge = document.createElement('span');
        fitBadge.className = 'bg-purple-700 text-purple-100 text-[10px] font-bold px-1.5 py-0.5 rounded';
        fitBadge.textContent = `${set.phrases.length} sq · ${formatFitGridLabel(set.phrases.length)}`;
        top.appendChild(fitBadge);

        const dateEl = document.createElement('span');
        dateEl.className = 'text-[10px] text-gray-400';
        dateEl.textContent = formatDateShort(set.lastUsedAt);
        top.appendChild(dateEl);
        info.appendChild(top);

        const preview = document.createElement('p');
        preview.dir = 'auto';
        preview.className = 'text-gray-200 truncate';
        preview.textContent = set.name ? `${set.name}: ${set.phrases.slice(0, 2).join(' · ')}` : set.phrases.slice(0, 3).join(' · ');
        info.appendChild(preview);

        const actions = document.createElement('div');
        actions.className = 'flex items-center gap-1.5 shrink-0';

        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'bg-purple-600 hover:bg-purple-700 text-white font-bold py-1 px-2.5 rounded transition';
        useBtn.textContent = 'Load';
        useBtn.onclick = () => {
            if (typeof onUseSet === 'function') onUseSet(set);
            touchPhraseSetLastUsed(set.id);
        };
        actions.appendChild(useBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.title = 'Delete saved set';
        delBtn.className = 'bg-red-700/80 hover:bg-red-600 text-white font-bold py-1 px-2 rounded transition';
        delBtn.textContent = '🗑';
        delBtn.onclick = async () => {
            const deleted = await deletePhraseSet(set.id);
            if (deleted) {
                renderDraftRecentPredictionSets({ containerEl, onUseSet });
            }
        };
        actions.appendChild(delBtn);

        row.appendChild(info);
        row.appendChild(actions);
        fragment.appendChild(row);
    });

    containerEl.appendChild(fragment);
}
