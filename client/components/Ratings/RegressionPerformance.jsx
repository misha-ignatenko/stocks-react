import React, { useState, useEffect } from "react";
import { useTracker } from "meteor/react-meteor-data";
import moment from "moment-timezone";
import { Meteor } from "meteor/meteor";
import { Settings } from "../../../lib/collections.js";
import { Utils } from "../../../lib/utils.js";

import StocksGraph from "../StocksGraph.jsx";

const fmt = (value, digits = 2) =>
    value === null || value === undefined ? "–" : value.toFixed(digits);

function RegressionPerformance({ symbol }) {
    const [regressionPerformance, setRegressionPerformance] =
        useState(undefined);
    const [error, setError] = useState(undefined);

    const { settings } = useTracker(() => {
        return {
            settings: Settings.findOne(),
        };
    }, []);

    useEffect(() => {
        if (!settings || !symbol) return;

        const loadRegressionPerformance = async () => {
            setRegressionPerformance(undefined);
            setError(undefined);

            const maxDateForRatingChanges =
                await Utils.getClosestPreviousWeekDayDateByCutoffTime(
                    moment().tz("America/New_York").subtract(70, "days"),
                );
            const lastPriceDate =
                await Utils.getClosestPreviousWeekDayDateByCutoffTime();

            Meteor.call(
                "getRegressionPerformance",
                symbol,
                maxDateForRatingChanges,
                lastPriceDate,
                (err, res) => {
                    if (err) {
                        console.log(err);
                        setError(err.reason || err.message);
                    } else {
                        setRegressionPerformance(res);
                    }
                },
            );
        };

        loadRegressionPerformance();
    }, [symbol, settings]);

    if (error) {
        return <div className="row">Firm rating scores: {error}</div>;
    }
    if (!regressionPerformance) {
        return <div className="row">Firm rating scores loading...</div>;
    }

    const data = regressionPerformance;
    const versus = data.benchmarkSymbol
        ? `above ${data.benchmarkSymbol}`
        : "(no benchmark prices, so raw returns)";
    const walkForward = data.walkForward;
    const holdout = data.holdout;

    const graphData = [
        {
            symbol,
            historicalData: data.px,
            avgAnalystRatingsEveryDay: data.daily.filter((d) => d.avg !== null),
            weightedAnalystRatingsEveryDay: data.daily.filter(
                (d) => d.weightedRating !== null,
            ),
        },
    ];

    return (
        <div className="row">
            <h4>Firm rating scores for {symbol}</h4>
            <p>
                Each firm is scored by the return {versus} from following its
                rating: long in proportion to how far the rating is above
                neutral (60), short when below. Scores use{" "}
                <b>{data.scoredFrom}</b> to <b>{data.trainEndDate}</b>. Weight
                is the firm&apos;s share of positive t-stats.
            </p>
            <table className="table table-condensed">
                <thead>
                    <tr>
                        <th>firm</th>
                        <th>rating on {data.trainEndDate}</th>
                        <th>rating now</th>
                        <th>days covered</th>
                        <th>rating changes</th>
                        <th>annualized return from following (%)</th>
                        <th>t-stat</th>
                        <th>weight</th>
                    </tr>
                </thead>
                <tbody>
                    {data.firms.map((firm) => (
                        <tr key={firm.researchFirmId}>
                            <td>{firm.name}</td>
                            <td>{fmt(firm.ratingAtTrainEnd, 0)}</td>
                            <td>{fmt(firm.ratingNow, 0)}</td>
                            <td>{firm.daysCovered}</td>
                            <td>{firm.ratingChanges}</td>
                            <td>{fmt(firm.annualizedExcessReturn * 100)}</td>
                            <td>{fmt(firm.tStat)}</td>
                            <td>
                                <b>{fmt(firm.weight * 100, 1)}%</b>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>

            <h5>Walk-forward test</h5>
            {walkForward ? (
                <p>
                    From <b>{walkForward.startDate}</b> to{" "}
                    <b>{walkForward.endDate}</b>, firms were re-scored every
                    month using only earlier data, and the weighted rating was
                    followed until the next re-score ({walkForward.periods}{" "}
                    periods). Annualized return {versus}: weighted{" "}
                    <b>{fmt(walkForward.weightedAnnualizedPct)}%</b> vs average{" "}
                    <b>{fmt(walkForward.averageAnnualizedPct)}%</b>. Weighted
                    beat average in{" "}
                    <b>{fmt(walkForward.weightedBeatAveragePct, 0)}%</b> of
                    periods where they differed (t-stat of the difference:{" "}
                    {fmt(walkForward.differenceTStat)}).
                </p>
            ) : (
                <p>Not enough history before {data.trainEndDate}.</p>
            )}

            <h5>Held-out period</h5>
            {holdout && (
                <table className="table table-condensed">
                    <thead>
                        <tr>
                            <th>
                                {holdout.startDate} to {holdout.endDate}
                            </th>
                            <th>return (%)</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td>following weighted rating, {versus}</td>
                            <td>
                                <b>{fmt(holdout.weightedPct)}</b>
                            </td>
                        </tr>
                        <tr>
                            <td>following average rating, {versus}</td>
                            <td>
                                <b>{fmt(holdout.averagePct)}</b>
                            </td>
                        </tr>
                        <tr>
                            <td>
                                holding {symbol}, {versus}
                            </td>
                            <td>{fmt(holdout.stockExcessPct)}</td>
                        </tr>
                        <tr>
                            <td>holding {symbol}</td>
                            <td>{fmt(holdout.stockPct)}</td>
                        </tr>
                    </tbody>
                </table>
            )}
            <div className="col-md-12 individualStockGraph">
                <StocksGraph stocksToGraphObjects={graphData} />
            </div>
        </div>
    );
}

export default RegressionPerformance;
