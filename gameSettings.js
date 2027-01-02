// Shared game settings defaults, normalization, and formatting helpers.
// Ensures legacy games (without `settings`) load seamlessly with v2.2 defaults.

export const ALLOWED_GRID_SIZES = [3, 4, 5, 6, 7];
export const BASE_BINGO_BONUS_BY_GRID = { 3: 300, 4: 500, 5: 700, 6: 900, 7: 1200 };
export const MIN_VOTING_TIMER_SEC = 10;
export const MAX_VOTING_TIMER_SEC = 365 * 86400; // Up to 365 days for year-long games
export const ASYNC_TIMER_THRESHOLD_SEC = 300; // >5 min = async mode (offline players keep their vote)
export const ALLOWED_WIN_CONDITIONS = ['first_bingo', 'highest_score', 'no_score'];

export function getDefaultBingoBonus(gridSize = 5, normalPoints = 100) {
    const size = ALLOWED_GRID_SIZES.includes(Number(gridSize)) ? Number(gridSize) : 5;
    const base = BASE_BINGO_BONUS_BY_GRID[size] ?? 700;
    const pts = Number.isFinite(Number(normalPoints)) ? Math.max(0, Number(normalPoints)) : 100;
    return Math.round(base * (pts / 100));
}

export function normalizeVotingTimerSec(rawVal, fallback = 75) {
    if (rawVal === undefined) return fallback;
    if (rawVal === null || rawVal === '' || Number(rawVal) === 0) return 0;
    const n = Math.round(Number(rawVal));
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.max(MIN_VOTING_TIMER_SEC, Math.min(MAX_VOTING_TIMER_SEC, n));
}

export function isAsyncVotingTimer(votingTimerSec) {
    return Number(votingTimerSec) > ASYNC_TIMER_THRESHOLD_SEC;
}

export function getDefaultMultiConditionMin(gridSize = 5) {
    const squares = gridSize * gridSize;
    return Math.max(2, Math.round(squares * 0.2));
}

export function getDefaultSettingsForMode(mode = 'phrase', gridSize = 5) {
    const size = ALLOWED_GRID_SIZES.includes(Number(gridSize)) ? Number(gridSize) : 5;
    const isClassic = mode === 'classic';
    const isSocial = mode === 'social';
    const isPhrase = !isClassic && !isSocial;

    return {
        gridSize: size,
        sharedRaresEnabled: false,
        sharedRareCount: 5,
        ultraRaresEnabled: isPhrase,
        ultraRareCount: 5,
        juryEnabled: isPhrase || isSocial,
        votingTimerSec: 75,
        winCondition: isClassic ? 'no_score' : 'first_bingo',
        normalPoints: 100,
        sharedRarePoints: 200,
        ultraRarePoints: 300,
        bingoBonusPoints: getDefaultBingoBonus(size, 100),
        multiConditionMin: getDefaultMultiConditionMin(size),
        vetoEnabled: true
    };
}

/**
 * Normalize settings from a game document, applying backward-compatible defaults
 * for v2.x games that don't have a `settings` object.
 */
export function getGameSettings(gameData) {
    const mode = gameData?.mode || 'phrase';
    const raw = gameData?.settings || {};
    const defaults = getDefaultSettingsForMode(mode, raw.gridSize || 5);

    const gridSize = ALLOWED_GRID_SIZES.includes(Number(raw.gridSize))
        ? Number(raw.gridSize)
        : 5;

    // Legacy Phrase games had rarePhrases array & votingEnabled boolean directly on gameData
    const hasLegacyRare = Array.isArray(gameData?.rarePhrases) && gameData.rarePhrases.length > 0;
    const ultraRaresEnabled = typeof raw.ultraRaresEnabled === 'boolean'
        ? raw.ultraRaresEnabled
        : (mode === 'phrase' ? hasLegacyRare : false);

    const hasSharedRares = Array.isArray(gameData?.sharedRares) && gameData.sharedRares.length > 0;
    const sharedRaresEnabled = typeof raw.sharedRaresEnabled === 'boolean'
        ? raw.sharedRaresEnabled
        : hasSharedRares;

    let juryEnabled;
    if (mode === 'classic') {
        juryEnabled = false;
    } else if (typeof raw.juryEnabled === 'boolean') {
        juryEnabled = raw.juryEnabled;
    } else if (mode === 'social') {
        juryEnabled = true;
    } else {
        juryEnabled = gameData?.votingEnabled !== false;
    }

    const votingTimerSec = normalizeVotingTimerSec(raw.votingTimerSec, 75);

    const winCondition = ALLOWED_WIN_CONDITIONS.includes(raw.winCondition)
        ? raw.winCondition
        : defaults.winCondition;

    const clampInt = (val, fallback, min, max) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
    };

    const maxSquares = gridSize * gridSize;

    const normalPoints = clampInt(raw.normalPoints, 100, 0, 10000);
    const defaultBonus = getDefaultBingoBonus(gridSize, normalPoints);

    return {
        gridSize,
        sharedRaresEnabled: mode === 'phrase' ? sharedRaresEnabled : false,
        sharedRareCount: clampInt(raw.sharedRareCount, defaults.sharedRareCount, 1, 20),
        ultraRaresEnabled: mode === 'phrase' ? ultraRaresEnabled : false,
        ultraRareCount: clampInt(raw.ultraRareCount, gameData?.rarePhrases?.length || defaults.ultraRareCount, 1, 20),
        juryEnabled,
        votingTimerSec,
        winCondition,
        normalPoints,
        sharedRarePoints: clampInt(raw.sharedRarePoints, 200, 0, 10000),
        ultraRarePoints: clampInt(raw.ultraRarePoints, 300, 0, 10000),
        bingoBonusPoints: clampInt(raw.bingoBonusPoints, defaultBonus, 0, 100000),
        multiConditionMin: clampInt(raw.multiConditionMin, getDefaultMultiConditionMin(gridSize), 0, maxSquares),
        vetoEnabled: typeof raw.vetoEnabled === 'boolean' ? raw.vetoEnabled : true
    };
}

export function isScoreEnabled(settings) {
    return settings.winCondition !== 'no_score';
}

export function formatWinConditionLabel(winCondition) {
    switch (winCondition) {
        case 'highest_score': return 'Highest Score';
        case 'no_score': return 'No Score (Race)';
        case 'first_bingo':
        default: return 'First Bingo';
    }
}

export function formatTimerLabel(votingTimerSec) {
    const sec = Number(votingTimerSec) || 0;
    if (sec <= 0) return 'No Timer';
    if (sec % 86400 === 0) {
        const d = sec / 86400;
        return d === 1 ? '1 day' : `${d} days`;
    }
    if (sec % 3600 === 0) {
        const h = sec / 3600;
        return h === 1 ? '1 hour' : `${h} hours`;
    }
    if (sec >= 60 && sec % 60 === 0) {
        const m = sec / 60;
        return m === 1 ? '1 min' : `${m} min`;
    }
    if (sec > 120) {
        const m = Math.floor(sec / 60);
        const remS = sec % 60;
        return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
    }
    return `${sec}s`;
}

export function formatCountdownDuration(remainingMs) {
    if (remainingMs <= 0) return 'Resolving...';
    const totalSec = Math.ceil(remainingMs / 1000);
    if (totalSec >= 86400) {
        const d = Math.floor(totalSec / 86400);
        const h = Math.floor((totalSec % 86400) / 3600);
        const m = Math.floor((totalSec % 3600) / 60);
        return h > 0 ? `${d}d ${h}h ${m}m` : (m > 0 ? `${d}d ${m}m` : `${d}d`);
    }
    if (totalSec >= 3600) {
        const h = Math.floor(totalSec / 3600);
        const m = Math.floor((totalSec % 3600) / 60);
        const s = totalSec % 60;
        return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
    }
    if (totalSec >= 60) {
        const m = Math.floor(totalSec / 60);
        const s = totalSec % 60;
        return `${m}m ${String(s).padStart(2, '0')}s`;
    }
    return `${totalSec}s`;
}

/**
 * Returns compact badge descriptors for rendering a read-only rules summary
 * in Lobby, Draft, or Game header/popover.
 */
export function getSettingsSummaryItems(gameData) {
    const mode = gameData?.mode || 'phrase';
    const s = getGameSettings(gameData);
    const items = [
        { label: 'Grid', value: `${s.gridSize}×${s.gridSize}`, color: 'bg-blue-900/60 border-blue-500/60 text-blue-200' },
        { label: 'Win', value: formatWinConditionLabel(s.winCondition), color: 'bg-amber-900/50 border-amber-500/60 text-amber-200' }
    ];

    if (mode !== 'classic') {
        items.push({
            label: 'Jury',
            value: s.juryEnabled ? `On (${formatTimerLabel(s.votingTimerSec)})` : 'Off (Honor)',
            color: s.juryEnabled
                ? 'bg-emerald-900/50 border-emerald-500/60 text-emerald-200'
                : 'bg-gray-700 border-gray-500 text-gray-200'
        });
    }

    if (mode === 'phrase') {
        if (s.sharedRaresEnabled) {
            items.push({
                label: 'Shared Rares',
                value: `${s.sharedRareCount}${isScoreEnabled(s) ? ` · ${s.sharedRarePoints}pts` : ''}`,
                color: 'bg-teal-900/50 border-teal-500/60 text-teal-200'
            });
        }
        if (s.ultraRaresEnabled) {
            items.push({
                label: 'Ultra Rares',
                value: `${s.ultraRareCount}${isScoreEnabled(s) ? ` · ${s.ultraRarePoints}pts` : ''}`,
                color: 'bg-purple-900/50 border-purple-500/60 text-purple-200'
            });
        }
    }

    if (mode === 'social') {
        items.push({
            label: 'Multi-Cond',
            value: `≥${s.multiConditionMin}`,
            color: 'bg-indigo-900/50 border-indigo-500/60 text-indigo-200'
        });
        items.push({
            label: 'Veto',
            value: s.vetoEnabled ? 'On' : 'Off',
            color: s.vetoEnabled
                ? 'bg-rose-900/50 border-rose-500/60 text-rose-200'
                : 'bg-gray-700 border-gray-500 text-gray-300'
        });
    }

    if (isScoreEnabled(s)) {
        items.push({
            label: 'Square',
            value: `${s.normalPoints}pts`,
            color: 'bg-gray-700 border-gray-500 text-gray-200'
        });
        items.push({
            label: 'BINGO Bonus',
            value: `+${s.bingoBonusPoints}pts`,
            color: 'bg-amber-900/40 border-amber-500/50 text-amber-200'
        });
    }

    return items;
}
