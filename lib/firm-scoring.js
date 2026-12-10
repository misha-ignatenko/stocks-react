// Scores research firms on how correct their ratings were for one stock.
//
// A "call" is a stretch of consecutive trading days during which a firm held the
// same rating. Each call is judged by how the stock did against the benchmark
// (SPY) while that rating stood: a rating above neutral is right if the stock
// beat the benchmark, below neutral if it lagged; neutral ratings make no call
// on direction. A rating dated on a day takes effect from that day's close, so
// the announcement-day move is never counted.
//
// The follow return also weighs how big the moves were: each day the firm is
// long in proportion to how far its rating is above neutral (short below) and
// earns the stock's next-day return minus the benchmark's.

const TRADING_DAYS_PER_YEAR = 252;

const DEFAULT_OPTIONS = {
    minRatingValue: 0,
    neutralRatingValue: 60,
    // below either of these, a firm's score is flagged as low evidence
    minDirectionalCalls: 3,
    minDaysCovered: TRADING_DAYS_PER_YEAR,
};

const byDateString = (a, b) =>
    a.dateString < b.dateString ? -1 : a.dateString > b.dateString ? 1 : 0;

const toPct = (logReturn) => (Math.exp(logReturn) - 1) * 100;

// For every trading day and firm: the firm's rating that day, or null when it did
// not cover the stock (before initiation, after dropping or suspending coverage,
// or an unknown rating). Before a firm's first recorded change, its rating is the
// old rating of that change.
function buildDailyFirmRatings(dayStrings, ratingChanges, ratingValues) {
    const changesByFirm = new Map();
    [...ratingChanges].sort(byDateString).forEach((change) => {
        if (!changesByFirm.has(change.researchFirmId)) {
            changesByFirm.set(change.researchFirmId, []);
        }
        changesByFirm.get(change.researchFirmId).push(change);
    });
    const firmIds = [...changesByFirm.keys()];
    const valueOf = (ratingId) => {
        const value = ratingValues.get(ratingId);
        return typeof value === "number" && Number.isFinite(value)
            ? value
            : null;
    };

    const ratings = dayStrings.map(() => new Array(firmIds.length).fill(null));
    firmIds.forEach((firmId, j) => {
        const changes = changesByFirm.get(firmId);
        let last = -1;
        dayStrings.forEach((day, t) => {
            while (
                last + 1 < changes.length &&
                changes[last + 1].dateString <= day
            ) {
                last++;
            }
            ratings[t][j] =
                last >= 0
                    ? valueOf(changes[last].newRatingId)
                    : valueOf(changes[0].oldRatingId);
        });
    });
    return { firmIds, ratings };
}

// returns[t] = log return from day t to day t + 1, minus the benchmark's; null on the last day.
function nextDayExcessReturns(prices, benchmarkByDate) {
    return prices.map((price, t) => {
        if (t === prices.length - 1) {
            return null;
        }
        const next = prices[t + 1];
        let r = Math.log(next.adjClose / price.adjClose);
        if (benchmarkByDate) {
            const b0 = benchmarkByDate.get(price.dateString);
            const b1 = benchmarkByDate.get(next.dateString);
            if (b0 > 0 && b1 > 0) {
                r -= Math.log(b1 / b0);
            }
        }
        return r;
    });
}

// Splits one firm's daily ratings into calls and scores them.
function scoreFirm(dailyRatings, returns, dayStrings, options) {
    const { minRatingValue, neutralRatingValue } = options;
    const position = (rating) =>
        (rating - neutralRatingValue) / (neutralRatingValue - minRatingValue);
    const last = dayStrings.length - 1;

    const calls = [];
    let current = null;
    let followSum = 0;
    let daysCovered = 0;
    const closeCall = () => {
        if (!current) return;
        const direction = Math.sign(current.rating - neutralRatingValue);
        calls.push({
            rating: current.rating,
            startDate: dayStrings[current.start],
            // the call's returns run through the close after its last day
            endDate: dayStrings[Math.min(current.end + 1, last)],
            tradingDays: current.end - current.start + 1,
            stockExcessPct: toPct(current.excessLog),
            direction,
            correct:
                direction === 0 || current.excessLog === 0
                    ? null
                    : direction * current.excessLog > 0,
            open: current.end === last,
            // index of the first day after the call, to find coverage gaps
            nextIndex: current.end + 1,
        });
        current = null;
    };

    dailyRatings.forEach((rating, t) => {
        if (rating === null) {
            closeCall();
            return;
        }
        if (!current || current.rating !== rating) {
            closeCall();
            current = { rating, start: t, end: t, excessLog: 0 };
        }
        current.end = t;
        if (returns[t] !== null) {
            current.excessLog += returns[t];
            followSum += position(rating) * returns[t];
            daysCovered++;
        }
    });
    closeCall();

    const directional = calls.filter((c) => c.correct !== null);
    const correct = directional.filter((c) => c.correct).length;

    // step-line points for the graph: each call's start, then a null at coverage gaps
    const series = [];
    calls.forEach((call, i) => {
        series.push([call.startDate, call.rating]);
        const next = calls[i + 1];
        const nextStart = next ? dayStrings.indexOf(next.startDate) : null;
        if (call.nextIndex <= last && call.nextIndex !== nextStart) {
            series.push([dayStrings[call.nextIndex], null]);
        }
    });
    const lastCall = calls[calls.length - 1];
    if (lastCall && lastCall.nextIndex > last) {
        series.push([dayStrings[last], lastCall.rating]);
    }

    return {
        calls: calls.map(({ nextIndex, ...call }) => call),
        series,
        callCount: calls.length,
        directionalCalls: directional.length,
        correctCalls: correct,
        hitRatePct:
            directional.length > 0
                ? (correct / directional.length) * 100
                : null,
        daysCovered,
        annualizedFollowPct:
            daysCovered > 0
                ? (followSum / daysCovered) * TRADING_DAYS_PER_YEAR * 100
                : null,
        currentRating: dailyRatings[last],
        lowEvidence:
            directional.length < options.minDirectionalCalls ||
            daysCovered < options.minDaysCovered,
    };
}

// prices and benchmarkPrices: [{ dateString, adjClose }] for consecutive trading days.
// ratingChanges: [{ researchFirmId, dateString, oldRatingId, newRatingId }].
// ratingValues: Map of rating scale id -> universal scale value (non-numbers mean no coverage).
function scoreFirmCalls({
    prices,
    benchmarkPrices,
    ratingChanges,
    ratingValues,
    options = {},
}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const sortedPrices = [...prices].sort(byDateString);
    if (sortedPrices.length < 2) {
        throw new Error("need at least two days of prices");
    }
    const dayStrings = sortedPrices.map((p) => p.dateString);
    const benchmarkByDate =
        benchmarkPrices && benchmarkPrices.length > 0
            ? new Map(benchmarkPrices.map((p) => [p.dateString, p.adjClose]))
            : null;
    const { firmIds, ratings } = buildDailyFirmRatings(
        dayStrings,
        ratingChanges,
        ratingValues,
    );
    const returns = nextDayExcessReturns(sortedPrices, benchmarkByDate);
    const totalExcessLog = returns.reduce((s, r) => s + (r ?? 0), 0);

    const firms = firmIds
        .map((researchFirmId, j) => ({
            researchFirmId,
            ...scoreFirm(
                ratings.map((row) => row[j]),
                returns,
                dayStrings,
                opts,
            ),
        }))
        .filter((firm) => firm.callCount > 0)
        .sort(
            (a, b) =>
                a.lowEvidence - b.lowEvidence ||
                (b.annualizedFollowPct ?? -Infinity) -
                    (a.annualizedFollowPct ?? -Infinity),
        );

    return {
        startDate: dayStrings[0],
        endDate: dayStrings[dayStrings.length - 1],
        usesBenchmark: benchmarkByDate !== null,
        stockExcessPct: toPct(totalExcessLog),
        firms,
    };
}

export const FirmScoring = {
    scoreFirmCalls,
    buildDailyFirmRatings,
    nextDayExcessReturns,
    DEFAULT_OPTIONS,
};
