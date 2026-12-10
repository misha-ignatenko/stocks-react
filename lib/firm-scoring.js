// Scores research firms on how correct their rating levels were for one stock.
//
// Each trading day, a firm's current rating is turned into a position:
// (rating - neutral) / (neutral - min), so a top rating is fully long, neutral is
// flat and a bottom rating is fully short. The firm earns that position times the
// stock's next-day return, minus the benchmark's (when benchmark prices are given).
// A firm whose ratings were right earns a positive return; a firm that is always
// neutral earns nothing. Ratings take effect from the close of the day they are
// dated, so the announcement-day move is never counted.
//
// Firm weights are max(0, t-stat) of that return, so firms with more consistent
// evidence count more, and firms with no or negative evidence get no weight.

const TRADING_DAYS_PER_YEAR = 252;

const DEFAULT_OPTIONS = {
    minRatingValue: 0,
    maxRatingValue: 120,
    neutralRatingValue: 60,
    // how far back firm scores look (about 3 years of trading days)
    lookbackDays: 756,
    // walk-forward: first test needs this much history; then re-score every stepDays
    minTrainingDays: 252,
    stepDays: 21,
};

function compareDateStrings(a, b) {
    return a.dateString < b.dateString
        ? -1
        : a.dateString > b.dateString
          ? 1
          : 0;
}

// For every trading day and firm: the firm's rating on that day, or null when the
// firm did not cover the stock (before initiation, after dropping or suspending
// coverage, or an unknown rating). Before a firm's first recorded change, its
// rating is the old rating of that change.
function buildDailyFirmRatings(dayStrings, ratingChanges, ratingValues) {
    const changesByFirm = new Map();
    [...ratingChanges].sort(compareDateStrings).forEach((change) => {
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
    return { firmIds, ratings, changesByFirm };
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

function createScorer(
    dayStrings,
    ratings,
    returns,
    firmIds,
    changesByFirm,
    options,
) {
    const { minRatingValue, neutralRatingValue } = options;
    const position = (rating) =>
        (rating - neutralRatingValue) / (neutralRatingValue - minRatingValue);

    function averageRating(row) {
        let sum = 0;
        let count = 0;
        row.forEach((x) => {
            if (x !== null) {
                sum += x;
                count++;
            }
        });
        return count > 0 ? sum / count : null;
    }

    // weighted average of the covering firms with weight; plain average when
    // no weighted firm covers the stock that day (or there are no weights)
    function weightedRating(row, weights) {
        if (!weights) {
            return averageRating(row);
        }
        let sum = 0;
        let weightSum = 0;
        row.forEach((x, j) => {
            if (x !== null && weights[j] > 0) {
                sum += weights[j] * x;
                weightSum += weights[j];
            }
        });
        return weightSum > 0 ? sum / weightSum : averageRating(row);
    }

    // score every firm on days [from, to); the last return used ends on day `to`
    function scoreFirms(from, to) {
        const firms = firmIds.map((firmId, j) => {
            let n = 0;
            let sum = 0;
            let sumSq = 0;
            for (let t = from; t < to; t++) {
                const x = ratings[t][j];
                if (x === null || returns[t] === null) {
                    continue;
                }
                const pnl = position(x) * returns[t];
                n++;
                sum += pnl;
                sumSq += pnl * pnl;
            }
            const mean = n > 0 ? sum / n : 0;
            const variance = n > 1 ? (sumSq - n * mean * mean) / (n - 1) : 0;
            const sd = Math.sqrt(Math.max(0, variance));
            const tStat = n > 1 && sd > 0 ? mean / (sd / Math.sqrt(n)) : 0;
            const fromDay = dayStrings[from];
            const toDay = dayStrings[to];
            return {
                researchFirmId: firmId,
                daysCovered: n,
                ratingChanges: changesByFirm
                    .get(firmId)
                    .filter(
                        (c) => c.dateString > fromDay && c.dateString <= toDay,
                    ).length,
                annualizedExcessReturn: mean * TRADING_DAYS_PER_YEAR,
                tStat,
            };
        });
        const raw = firms.map((f) => Math.max(0, f.tStat));
        const total = raw.reduce((a, b) => a + b, 0);
        const weights = total > 0 ? raw.map((w) => w / total) : null;
        firms.forEach((f, j) => {
            f.weight = weights ? weights[j] : 0;
        });
        return { firms, weights };
    }

    // log excess return of following a rating series on days [from, to)
    function followReturn(from, to, weights) {
        let total = 0;
        for (let t = from; t < to; t++) {
            const rating = weightedRating(ratings[t], weights);
            if (rating !== null && returns[t] !== null) {
                total += position(rating) * returns[t];
            }
        }
        return total;
    }

    function stockReturn(from, to) {
        let total = 0;
        for (let t = from; t < to; t++) {
            if (returns[t] !== null) {
                total += returns[t];
            }
        }
        return total;
    }

    return {
        averageRating,
        weightedRating,
        scoreFirms,
        followReturn,
        stockReturn,
    };
}

const toPct = (logReturn) => (Math.exp(logReturn) - 1) * 100;

function summarizeWalkForward(periods) {
    if (periods.length === 0) {
        return null;
    }
    const days = periods.reduce((s, p) => s + p.days, 0);
    const sumOf = (key) => periods.reduce((s, p) => s + p[key], 0);
    const diffs = periods.map((p) => p.weightedLog - p.averageLog);
    const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const sdDiff =
        diffs.length > 1
            ? Math.sqrt(
                  diffs.reduce((s, d) => s + (d - meanDiff) ** 2, 0) /
                      (diffs.length - 1),
              )
            : 0;
    const decided = diffs.filter((d) => Math.abs(d) > 1e-12);
    return {
        periods: periods.length,
        startDate: periods[0].startDate,
        endDate: periods[periods.length - 1].endDate,
        weightedAnnualizedPct:
            (sumOf("weightedLog") / days) * TRADING_DAYS_PER_YEAR * 100,
        averageAnnualizedPct:
            (sumOf("averageLog") / days) * TRADING_DAYS_PER_YEAR * 100,
        weightedBeatAveragePct:
            decided.length > 0
                ? (decided.filter((d) => d > 0).length / decided.length) * 100
                : null,
        differenceTStat:
            diffs.length > 1 && sdDiff > 0
                ? meanDiff / (sdDiff / Math.sqrt(diffs.length))
                : null,
    };
}

// prices and benchmarkPrices: [{ dateString, adjClose, date }] for consecutive trading days.
// ratingChanges: [{ researchFirmId, dateString, oldRatingId, newRatingId }].
// ratingValues: Map of rating scale id -> universal scale value (non-numbers mean no coverage).
// trainEndDate: last day whose prices may be used to score firms.
function analyzeFirmRatings({
    prices,
    benchmarkPrices,
    ratingChanges,
    ratingValues,
    trainEndDate,
    options = {},
}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const sortedPrices = [...prices].sort(compareDateStrings);
    const dayStrings = sortedPrices.map((p) => p.dateString);
    const trainEnd = dayStrings.indexOf(trainEndDate);
    if (trainEnd < 1) {
        throw new Error(`no price on ${trainEndDate}, or no prices before it`);
    }
    const last = dayStrings.length - 1;

    const benchmarkByDate =
        benchmarkPrices && benchmarkPrices.length > 0
            ? new Map(benchmarkPrices.map((p) => [p.dateString, p.adjClose]))
            : null;
    const { firmIds, ratings, changesByFirm } = buildDailyFirmRatings(
        dayStrings,
        ratingChanges,
        ratingValues,
    );
    const returns = nextDayExcessReturns(sortedPrices, benchmarkByDate);
    const scorer = createScorer(
        dayStrings,
        ratings,
        returns,
        firmIds,
        changesByFirm,
        opts,
    );

    // walk-forward test inside the training period: at each cutoff, score firms on
    // data before it, then follow the weighted and average ratings until the next cutoff
    const walkForward = [];
    for (
        let cutoff = opts.minTrainingDays;
        cutoff < trainEnd;
        cutoff += opts.stepDays
    ) {
        const end = Math.min(cutoff + opts.stepDays, trainEnd);
        const { weights } = scorer.scoreFirms(
            Math.max(0, cutoff - opts.lookbackDays),
            cutoff,
        );
        walkForward.push({
            startDate: dayStrings[cutoff],
            endDate: dayStrings[end],
            days: end - cutoff,
            weightedLog: scorer.followReturn(cutoff, end, weights),
            averageLog: scorer.followReturn(cutoff, end, null),
            stockLog: scorer.stockReturn(cutoff, end),
            usedWeights: weights !== null,
        });
    }

    // final scores use everything up to trainEndDate; the rest is a held-out test
    const scoreFrom = Math.max(0, trainEnd - opts.lookbackDays);
    const { firms, weights } = scorer.scoreFirms(scoreFrom, trainEnd);
    firms.forEach((firm, j) => {
        firm.ratingAtTrainEnd = ratings[trainEnd][j];
        firm.ratingNow = ratings[last][j];
    });
    firms.sort((a, b) => b.weight - a.weight || b.tStat - a.tStat);

    const holdout =
        last > trainEnd
            ? {
                  startDate: dayStrings[trainEnd],
                  endDate: dayStrings[last],
                  weightedPct: toPct(
                      scorer.followReturn(trainEnd, last, weights),
                  ),
                  averagePct: toPct(scorer.followReturn(trainEnd, last, null)),
                  stockExcessPct: toPct(scorer.stockReturn(trainEnd, last)),
                  stockPct:
                      (sortedPrices[last].adjClose /
                          sortedPrices[trainEnd].adjClose -
                          1) *
                      100,
              }
            : null;

    const daily = sortedPrices.map((p, t) => ({
        date: p.date,
        dateString: p.dateString,
        avg: scorer.averageRating(ratings[t]),
        weightedRating: scorer.weightedRating(ratings[t], weights),
    }));

    return {
        firms,
        scoredFrom: dayStrings[scoreFrom],
        trainEndDate,
        usesBenchmark: benchmarkByDate !== null,
        walkForward: summarizeWalkForward(walkForward),
        holdout,
        daily,
    };
}

export const FirmScoring = {
    analyzeFirmRatings,
    buildDailyFirmRatings,
    nextDayExcessReturns,
    DEFAULT_OPTIONS,
};
